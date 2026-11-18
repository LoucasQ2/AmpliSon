/* AmpliSon — service worker : pastille de l'icône, raccourcis clavier, injection à l'installation.
 * Aucun état en mémoire : tout est dans chrome.storage. */
importScripts('../shared/settings.js');

const AS = globalThis.AmpliSon;
const CONTENT_FILES = ['shared/settings.js', 'content/engine.js', 'content/content.js'];

/* ---- Pastille (badge) de l'icône, envoyée par le script de contenu de la page principale ---- */
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== 'badge' || !sender.tab || sender.tab.id == null) return;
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
});

/* ---- Raccourcis clavier ---- */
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
    chrome.tabs.sendMessage(tab.id, { type: 'toast', text: message }).catch(() => {});
  } catch (e) {
    console.warn('AmpliSon : commande impossible', e);
  }
});

/* ---- À l'installation / mise à jour : brancher les onglets déjà ouverts (sans devoir les recharger) ---- */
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
