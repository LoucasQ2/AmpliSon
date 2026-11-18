/* AmpliSon — service worker : pastille de l'icône, raccourcis clavier, mode capture d'onglet,
 * injection à l'installation. Aucun état en mémoire : tout est dans chrome.storage. */
importScripts('../shared/settings.js');

const AS = globalThis.AmpliSon;
const CONTENT_FILES = ['shared/settings.js', 'content/engine.js', 'content/content.js'];
const OFFSCREEN_URL = 'offscreen/offscreen.html';
const KEY_CAPTURES = 'as:captures'; // chrome.storage.session : { [tabId]: hôte }

/* ---------- Onglets en mode capture ---------- */

async function getCaptures() {
  const r = await chrome.storage.session.get(KEY_CAPTURES);
  return r[KEY_CAPTURES] || {};
}
async function setCaptures(caps) {
  await chrome.storage.session.set({ [KEY_CAPTURES]: caps });
}
async function notifyTab(tabId, active) {
  try { await chrome.tabs.sendMessage(tabId, { type: 'capture-state', active }); } catch (e) { /* pas de script dans l'onglet */ }
}

let creatingOffscreen = null;
async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['USER_MEDIA'],
      justification: "Traiter l'audio capturé d'un onglet (amplification, mono, égaliseur) puis le rejouer."
    }).finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}

// Le document hors écran vient d'être créé : on attend qu'il écoute les messages.
async function toOffscreen(message) {
  let lastError;
  for (let i = 0; i < 15; i++) {
    try { return await chrome.runtime.sendMessage({ target: 'offscreen', ...message }); }
    catch (e) { lastError = e; await new Promise((r) => setTimeout(r, 100)); }
  }
  throw lastError;
}

async function closeOffscreenIfIdle() {
  const caps = await getCaptures();
  if (Object.keys(caps).length) return;
  try { await chrome.offscreen.closeDocument(); } catch (e) { /* déjà fermé */ }
}

async function startCapture({ tabId, host, streamId }) {
  await ensureOffscreen();
  const { effective } = await AS.load(host);
  const r = await toOffscreen({ type: 'start', tabId, streamId, settings: effective });
  if (!r || !r.ok) throw new Error((r && r.error) || 'Capture impossible');
  const caps = await getCaptures();
  caps[tabId] = host;
  await setCaptures(caps);
  await notifyTab(tabId, true);
}

async function stopCapture(tabId) {
  const caps = await getCaptures();
  if (!(tabId in caps)) return;
  delete caps[tabId];
  await setCaptures(caps);
  try { await toOffscreen({ type: 'stop', tabId }); } catch (e) { /* document déjà fermé */ }
  await notifyTab(tabId, false);
  await closeOffscreenIfIdle();
}

/* ---------- Capture automatique depuis un raccourci clavier ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Une page est « bloquée » quand le navigateur interdit de traiter son audio directement (DRM, autre domaine…).
// Le script de contenu (même monde isolé que executeScript) tient ce compte.
async function pageBlocked(tabId) {
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const inst = globalThis.__amplisonInstance;
        if (!inst || !inst.alive()) return 0;
        const s = inst.debug.status();
        return s.blockedCors + s.blockedDrm + s.blockedBusy;
      }
    });
    return res.some((r) => r.result > 0);
  } catch (e) { return false; }
}

// Met la capture de l'onglet en accord avec les réglages du site (Auto / Oui / Non). Un raccourci clavier compte
// comme « invocation » de l'extension : getMediaStreamId est donc autorisé ici. Renvoie 'started' | 'stopped' | null.
const syncing = new Map(); // tabId → file d'attente : jamais deux démarrages en même temps sur un onglet
function syncCapture(tabId, host) {
  const run = async () => {
    let { effective } = await AS.load(host);
    let on = String(tabId) in (await getCaptures());
    let blocked = false;
    if (!on && effective.capture === null && !AS.isNeutral(effective)) {
      // En mode Auto : on laisse à la page le temps d'appliquer le réglage et de constater le blocage.
      for (const wait of [450, 700]) {
        await sleep(wait);
        blocked = await pageBlocked(tabId);
        if (blocked) break;
      }
      ({ effective } = await AS.load(host));
      on = String(tabId) in (await getCaptures());
    }
    const want = AS.wantsCapture(effective, blocked, on);
    if (want === on) return null;
    if (want) {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
      await startCapture({ tabId, host, streamId });
      return 'started';
    }
    await stopCapture(tabId);
    return 'stopped';
  };
  const next = (syncing.get(tabId) || Promise.resolve()).catch(() => {}).then(run);
  syncing.set(tabId, next);
  next.catch(() => {}).then(() => { if (syncing.get(tabId) === next) syncing.delete(tabId); });
  return next;
}
globalThis.__asSyncCapture = syncCapture; // aide au diagnostic

/* ---------- Messages (pastille, capture) ---------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return;

  if (msg.type === 'badge') {
    if (!sender.tab || sender.tab.id == null) return;
    (async () => {
      const tabId = sender.tab.id;
      try {
        await chrome.action.setBadgeText({ tabId, text: msg.text || '' });
        if (msg.text) {
          await chrome.action.setBadgeBackgroundColor({ tabId, color: msg.tone === 'hot' ? '#ff2a5f' : '#3b4260' });
          if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
        }
      } catch (e) { /* onglet fermé entre-temps */ }
    })();
    return;
  }

  if (msg.type === 'window-fullscreen') {
    // Onglet capturé : la page est « plein écran dans l'onglet » seulement. On met la fenêtre en plein écran,
    // puis on la remet dans son état d'avant (normal / agrandie) à la sortie.
    const windowId = sender.tab && sender.tab.windowId;
    if (windowId == null) return;
    (async () => {
      const key = `as:fs:${windowId}`;
      try {
        if (msg.on) {
          const win = await chrome.windows.get(windowId);
          if (win.state === 'fullscreen') return; // déjà en plein écran (ou F11) : rien à faire
          await chrome.storage.session.set({ [key]: win.state || 'normal' });
          await chrome.windows.update(windowId, { state: 'fullscreen' });
        } else {
          const r = await chrome.storage.session.get(key);
          if (!(key in r)) return;
          await chrome.storage.session.remove(key);
          await chrome.windows.update(windowId, { state: r[key] });
        }
      } catch (e) { /* fenêtre fermée entre-temps */ }
    })();
    return;
  }

  if (msg.type === 'is-captured') {
    (async () => {
      const tabId = msg.tabId != null ? msg.tabId : sender.tab && sender.tab.id; // le popup précise l'onglet
      const caps = await getCaptures();
      sendResponse({ captured: tabId != null && String(tabId) in caps });
    })();
    return true;
  }

  if (msg.type === 'capture-start') {
    (async () => {
      try { await startCapture(msg); sendResponse({ ok: true }); }
      catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    })();
    return true;
  }

  if (msg.type === 'capture-stop') {
    (async () => {
      try { await stopCapture(msg.tabId); sendResponse({ ok: true }); }
      catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    })();
    return true;
  }

  if (msg.type === 'capture-ended') { // l'onglet a cessé d'être capturé (fermé, flux coupé)
    (async () => {
      const caps = await getCaptures();
      if (msg.tabId in caps) {
        delete caps[msg.tabId];
        await setCaptures(caps);
        await notifyTab(msg.tabId, false);
      }
      await closeOffscreenIfIdle();
    })();
  }
});

// Un réglage change : on le transmet aux onglets capturés.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  const caps = await getCaptures();
  for (const [tabId, host] of Object.entries(caps)) {
    if (!(AS.KEY_GLOBAL in changes) && !(AS.siteKey(host) in changes)) continue;
    const { effective } = await AS.load(host);
    // « Non » (ou AmpliSon désactivé) : on rend le son natif à l'onglet.
    if (!AS.wantsCapture(effective, true, true)) { await stopCapture(Number(tabId)).catch(() => {}); continue; }
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'apply', tabId: Number(tabId), settings: effective }).catch(() => {});
  }
});

// L'onglet capturé change de site : on applique les réglages du nouveau site.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (!changeInfo.url) return;
  const caps = await getCaptures();
  if (!(tabId in caps)) return;
  const host = AS.hostFromUrl(changeInfo.url);
  if (!host || host === caps[tabId]) return;
  caps[tabId] = host;
  await setCaptures(caps);
  const { effective } = await AS.load(host);
  // Le nouveau site n'a pas besoin de capture (réglages neutres, ou « Non ») : on arrête.
  if (!AS.wantsCapture(effective, true, false)) { await stopCapture(tabId).catch(() => {}); return; }
  chrome.runtime.sendMessage({ target: 'offscreen', type: 'apply', tabId, settings: effective }).catch(() => {});
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const caps = await getCaptures();
  if (tabId in caps) await stopCapture(tabId);
});

/* ---------- Raccourcis clavier ---------- */
chrome.commands.onCommand.addListener(async (command) => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const host = tab && AS.hostFromUrl(tab.url);
    if (!host) return;

    const { effective } = await AS.load(host);
    const next = { ...effective };
    let message = '';

    switch (command) {
      case 'boost-up':
        next.enabled = true;
        next.boost = Math.min(600, Math.floor(effective.boost / 25) * 25 + 25);
        message = `Volume ${next.boost} %`;
        break;
      case 'boost-down':
        next.enabled = true;
        next.boost = Math.max(0, Math.ceil(effective.boost / 25) * 25 - 25);
        message = `Volume ${next.boost} %`;
        break;
      case 'toggle-mono':
        next.enabled = true;
        next.channel = effective.channel === 'mono' ? 'stereo' : 'mono';
        message = next.channel === 'mono' ? 'Mono' : 'Stéréo';
        break;
      case 'toggle-power':
        next.enabled = !effective.enabled;
        message = next.enabled ? 'activé' : 'désactivé';
        break;
      default:
        return;
    }

    await AS.saveSite(host, next);
    const toast = (text) => chrome.tabs.sendMessage(tab.id, { type: 'toast', text }).catch(() => {});
    toast(message);

    // Capture d'onglet native : démarre seule si la vidéo est protégée (Auto) ou « Oui » ; s'arrête si « Non ».
    try {
      const r = await syncCapture(tab.id, host);
      if (r === 'started') toast('capture d’onglet activée');
      else if (r === 'stopped') toast('capture d’onglet arrêtée');
    } catch (e) {
      toast('capture d’onglet impossible');
      console.warn('AmpliSon : capture impossible', e);
    }
  } catch (e) {
    console.warn('AmpliSon : commande impossible', e);
  }
});

/* ---------- À l'installation / mise à jour : brancher les onglets déjà ouverts (sans devoir les recharger) ---------- */
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] });
    for (const tab of tabs) {
      chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: CONTENT_FILES
      }).catch(() => { /* page protégée (store, pdf…) */ });
    }
  } catch (e) { /* ignore */ }
});
