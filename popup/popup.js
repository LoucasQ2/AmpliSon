/* AmpliSon — popup. Écrit les réglages dans chrome.storage (les pages les appliquent seules)
 * et affiche l'état + les niveaux G/D envoyés par les scripts de contenu. */
(() => {
  'use strict';
  const AS = globalThis.AmpliSon;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const CONTENT_FILES = ['shared/settings.js', 'content/engine.js', 'content/content.js'];

  const state = {
    tab: null,
    host: null,
    scope: 'site',
    global: AS.normalize(),
    site: null,
    current: AS.normalize(),
    dragging: false
  };

  const currentForScope = () => (state.scope === 'site' ? state.site || state.global : state.global);

  /* ---------- Enregistrement ---------- */

  let saveTimer = 0;
  function queueSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(flush, 40);
  }
  async function flush() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    const next = state.current;
    try {
      if (state.scope === 'site' && state.host) {
        state.site = next;
        await AS.saveSite(state.host, next);
      } else {
        state.global = next;
        await AS.saveGlobal(next);
      }
    } catch (e) { console.warn('AmpliSon : enregistrement impossible', e); }
  }
  addEventListener('pagehide', () => { if (saveTimer) flush(); });

  function update(patch) {
    state.current = AS.normalize({ ...state.current, ...patch });
    render();
    queueSave();
  }

  /* ---------- Affichage ---------- */

  const el = {
    app: $('#app'), host: $('#host'), power: $('#power'), scopeNote: $('#scopeNote'),
    boost: $('#boost'), boostVal: $('#boostVal'), readout: $('#readout'), boostHint: $('#boostHint'),
    balance: $('#balance'), balanceVal: $('#balanceVal'),
    bass: $('#bass'), voice: $('#voice'), treble: $('#treble'),
    limiter: $('#limiter'), reset: $('#reset'), inherit: $('#inherit'),
    status: $('#status'), clip: $('#clip'), marks: $('#marks'),
    captureBtn: $('#captureBtn'), captureLink: $('#captureLink'), captureHint: $('#captureHint')
  };

  function paintRange(input) {
    const min = Number(input.min), max = Number(input.max), v = Number(input.value);
    const pct = (x) => ((x - min) / (max - min)) * 100;
    if (input.dataset.center !== undefined) {
      const c = pct(Number(input.dataset.center)), p = pct(v);
      input.style.setProperty('--a', Math.min(c, p) + '%');
      input.style.setProperty('--b', Math.max(c, p) + '%');
    } else {
      input.style.setProperty('--p', pct(v) + '%');
    }
  }

  function boostHint(s) {
    if (s.boost === 100) return { text: 'Volume d’origine de la vidéo (100 % = normal)', cls: '' };
    if (s.boost < 100) return { text: 'Volume réduit sous le niveau d’origine', cls: '' };
    if (s.boost > 400) return { text: '⚠ Très fort : protégez vos oreilles !', cls: 'hot' };
    return s.limiter
      ? { text: 'Amplification active · le limiteur évite la saturation', cls: '' }
      : { text: 'Limiteur coupé : risque de distorsion', cls: 'warn' };
  }

  function renderScope() {
    const hasHost = !!state.host;
    $$('[data-scope]').forEach((b) => {
      b.classList.toggle('on', b.dataset.scope === state.scope);
      if (b.dataset.scope === 'site') {
        b.disabled = !hasHost;
        b.classList.toggle('has', hasHost && !!state.site);
      }
    });
    el.host.textContent = hasHost
      ? state.host
      : 'Page non prise en charge';
    let note;
    if (!hasHost) note = 'Pages internes du navigateur : seuls les réglages « Partout » sont modifiables.';
    else if (state.scope === 'global') note = 'S’applique à tous les sites sans réglage propre.';
    else if (state.site) note = 'Réglages enregistrés pour ce site.';
    else note = AS.isNeutral(state.global) ? 'Aucun réglage enregistré pour ce site.' : 'Utilise les réglages « Partout ».';
    el.scopeNote.textContent = note;
    el.inherit.hidden = !(state.scope === 'site' && state.site);
  }

  function render() {
    const s = state.current;
    el.app.classList.toggle('is-off', !s.enabled);
    el.power.setAttribute('aria-checked', String(s.enabled));

    el.boost.value = s.boost;
    paintRange(el.boost);
    el.boostVal.textContent = s.boost;
    el.readout.dataset.zone = s.boost > 300 ? 'hot' : s.boost > 100 ? 'mid' : 'low';
    $$('[data-boost]').forEach((b) => b.classList.toggle('on', Number(b.dataset.boost) === s.boost));
    const hint = boostHint(s);
    el.boostHint.textContent = hint.text;
    el.boostHint.className = 'hint ' + hint.cls;

    $$('[data-channel]').forEach((b) => b.classList.toggle('on', b.dataset.channel === s.channel));
    el.balance.value = s.balance;
    paintRange(el.balance);
    el.balanceVal.textContent = s.balance === 0 ? 'Centre' : `${s.balance < 0 ? 'G' : 'D'} ${Math.abs(s.balance)}`;

    const active = AS.matchPreset(s);
    $$('[data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === active));
    for (const k of ['bass', 'voice', 'treble']) {
      el[k].value = s[k];
      paintRange(el[k]);
      $('#' + k + 'Val').textContent = `${s[k] > 0 ? '+' : ''}${s[k]} dB`;
    }

    $$('[data-dynamics]').forEach((b) => b.classList.toggle('on', b.dataset.dynamics === s.dynamics));
    el.limiter.checked = s.limiter;
    renderScope();
  }

  /* ---------- Interactions ---------- */

  function bind() {
    // Marques sous le curseur de volume
    for (let v = 0; v <= 600; v += 100) {
      const m = document.createElement('span');
      m.textContent = v;
      m.style.setProperty('--at', v / 600);
      if (v === 100) m.className = 'base';
      el.marks.appendChild(m);
    }

    el.power.addEventListener('click', () => update({ enabled: !state.current.enabled }));

    $$('[data-scope]').forEach((b) => b.addEventListener('click', async () => {
      if (saveTimer) await flush();
      state.scope = b.dataset.scope;
      state.current = currentForScope();
      render();
    }));

    el.boost.addEventListener('input', () => update({ boost: Number(el.boost.value) }));
    $('#boostMinus').addEventListener('click', () => update({ boost: Math.max(0, state.current.boost - 10) }));
    $('#boostPlus').addEventListener('click', () => update({ boost: Math.min(600, state.current.boost + 10) }));
    $$('[data-boost]').forEach((b) => b.addEventListener('click', () => update({ boost: Number(b.dataset.boost) })));

    $$('[data-channel]').forEach((b) => b.addEventListener('click', () => update({ channel: b.dataset.channel })));
    el.balance.addEventListener('input', () => {
      let v = Number(el.balance.value);
      if (Math.abs(v) <= 5) v = 0; // aimant au centre
      update({ balance: v });
    });
    el.balance.addEventListener('dblclick', () => update({ balance: 0 }));

    $$('[data-preset]').forEach((b) => b.addEventListener('click', () => {
      state.current = AS.applyPreset(state.current, b.dataset.preset);
      render();
      queueSave();
    }));
    for (const k of ['bass', 'voice', 'treble']) {
      el[k].addEventListener('input', () => update({ [k]: Number(el[k].value) }));
      el[k].addEventListener('dblclick', () => update({ [k]: 0 }));
    }

    $$('[data-dynamics]').forEach((b) => b.addEventListener('click', () => update({ dynamics: b.dataset.dynamics })));
    el.limiter.addEventListener('change', () => update({ limiter: el.limiter.checked }));

    el.captureBtn.addEventListener('click', toggleCapture);
    el.captureLink.addEventListener('click', toggleCapture);

    el.reset.addEventListener('click', () => update({ ...AS.DEFAULTS }));
    el.inherit.addEventListener('click', async () => {
      if (!state.host) return;
      clearTimeout(saveTimer); saveTimer = 0;
      await AS.forgetSite(state.host);
      state.site = null;
      state.current = currentForScope();
      render();
    });

    // Onglets (mémorisés)
    $$('[data-tab]').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab, true)));

    for (const input of $$('.range')) {
      input.addEventListener('pointerdown', () => { state.dragging = true; });
    }
    addEventListener('pointerup', () => { state.dragging = false; });
  }

  function selectTab(name, remember) {
    $$('[data-tab]').forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== name; });
    if (remember) chrome.storage.local.set({ [AS.KEY_UI]: { tab: name } }).catch(() => {});
  }

  // Changements venant d'ailleurs (raccourcis clavier…) pendant que le popup est ouvert
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local' || saveTimer || state.dragging) return;
    if (!(AS.KEY_GLOBAL in changes) && !(state.host && AS.siteKey(state.host) in changes)) return;
    const l = await AS.load(state.host);
    state.global = l.global;
    state.site = l.site;
    const cur = currentForScope();
    if (JSON.stringify(cur) !== JSON.stringify(state.current)) state.current = cur;
    render();
  });

  /* ---------- Niveaux et état (script de contenu) ---------- */

  const frames = new Map();
  let injected = false;

  function connectMeters() {
    if (!state.tab || !state.host) return;
    let port;
    try { port = chrome.tabs.connect(state.tab.id, { name: 'amplison-meter' }); } catch (e) { return injectThenRetry(); }
    port.onMessage.addListener((m) => { if (m && m.type === 'status') frames.set(m.id, { ...m, t: performance.now() }); });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (!frames.size) injectThenRetry();
    });
    // Page ouverte avant l'installation : aucun script de contenu ne répond → on l'injecte.
    setTimeout(() => { if (!frames.size) injectThenRetry(); }, 800);
  }

  async function injectThenRetry() {
    if (injected) return;
    injected = true;
    try {
      await chrome.scripting.executeScript({ target: { tabId: state.tab.id, allFrames: true }, files: CONTENT_FILES });
      connectMeters();
    } catch (e) {
      state.blocked = true; // page protégée (boutique d'extensions, PDF…)
    }
  }

  /* ---------- Mode capture d'onglet ---------- */

  // Pour les vidéos que le navigateur interdit de traiter directement (DRM comme Netflix, autre domaine) :
  // on capture tout le son de l'onglet, on le traite, puis on le rejoue.
  const capture = { on: false, pending: false, error: '' };
  const capLevels = { port: null, lastTry: 0, t: 0, rmsL: 0, rmsR: 0, peakL: 0, peakR: 0 };

  async function pollCaptured() {
    if (!state.tab || !state.host || capture.pending) return;
    try {
      const r = await chrome.runtime.sendMessage({ type: 'is-captured', tabId: state.tab.id });
      capture.on = !!(r && r.captured);
    } catch (e) { /* service worker en cours de réveil */ }
  }

  function ensureCapturePort(now) {
    if (capLevels.port || now - capLevels.lastTry < 500 || !state.tab) return;
    capLevels.lastTry = now;
    const port = chrome.runtime.connect({ name: `amplison-capture-meter:${state.tab.id}` });
    capLevels.port = port;
    port.onMessage.addListener((m) => {
      if (m && m.type === 'levels') Object.assign(capLevels, { rmsL: m.rmsL, rmsR: m.rmsR, peakL: m.peakL, peakR: m.peakR, t: performance.now() });
    });
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; capLevels.port = null; });
  }

  async function toggleCapture() {
    if (capture.pending || !state.tab || !state.host) return;
    capture.pending = true;
    capture.error = '';
    try {
      if (capture.on) {
        const r = await chrome.runtime.sendMessage({ type: 'capture-stop', tabId: state.tab.id });
        if (!r || !r.ok) throw new Error(r && r.error);
        capture.on = false;
      } else {
        // Doit être appelé ici (popup ouvert = extension « invoquée » sur cet onglet).
        const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: state.tab.id });
        const r = await chrome.runtime.sendMessage({ type: 'capture-start', tabId: state.tab.id, host: state.host, streamId });
        if (!r || !r.ok) throw new Error(r && r.error);
        capture.on = true;
      }
    } catch (e) {
      capture.error = String((e && e.message) || e || 'Capture impossible').replace(/^Error: /, '');
    }
    capture.pending = false;
    renderCapture(lastAgg);
  }

  let lastAgg = { blockedCors: 0, blockedDrm: 0, blockedBusy: 0 };
  function renderCapture(a) {
    const blocked = a.blockedCors + a.blockedDrm + a.blockedBusy > 0;
    const show = !!state.host && (capture.on || blocked || !!capture.error);
    el.captureBtn.hidden = !show;
    el.captureBtn.disabled = capture.pending;
    el.captureBtn.classList.toggle('on', capture.on);
    el.captureBtn.textContent = capture.pending ? '…' : capture.on ? 'Arrêter la capture d’onglet' : 'Activer le mode capture';
    el.captureLink.textContent = capture.on ? 'Arrêter la capture' : 'Capture d’onglet';
    el.captureLink.disabled = capture.pending || !state.host;
    el.captureHint.hidden = !show;
    el.captureHint.textContent = capture.error
      ? `Impossible : ${capture.error}`
      : capture.on
        ? 'Tout le son de l’onglet passe par AmpliSon.'
        : 'Traite tout le son de l’onglet. Un léger décalage son/image est possible.';
  }

  const toPct = (v) => {
    const db = 20 * Math.log10(Math.max(v, 1e-5));
    return Math.min(100, Math.max(0, ((db + 60) / 60) * 100));
  };
  const dbText = (v) => (v < 0.001 ? '−∞' : String(Math.round(20 * Math.log10(v))));

  const disp = { l: 0, r: 0, pl: 0, pr: 0 };
  let clipUntil = 0, lastLabels = 0, lastStatus = '';

  function frame(now) {
    const a = { found: 0, hooked: 0, blockedCors: 0, blockedBusy: 0, blockedDrm: 0, playing: 0, needGesture: false, rmsL: 0, rmsR: 0, peakL: 0, peakR: 0 };
    for (const [id, f] of frames) {
      if (now - f.t > 1500) { frames.delete(id); continue; }
      a.found += f.found; a.hooked += f.hooked; a.blockedCors += f.blockedCors; a.blockedBusy += f.blockedBusy; a.blockedDrm += f.blockedDrm;
      a.playing += f.playing; a.needGesture = a.needGesture || f.needGesture;
      a.rmsL = Math.max(a.rmsL, f.rmsL); a.rmsR = Math.max(a.rmsR, f.rmsR);
      a.peakL = Math.max(a.peakL, f.peakL); a.peakR = Math.max(a.peakR, f.peakR);
    }
    // En mode capture, les niveaux viennent du document hors écran (tout l'onglet).
    if (capture.on) {
      ensureCapturePort(now);
      if (now - capLevels.t < 800) { a.rmsL = capLevels.rmsL; a.rmsR = capLevels.rmsR; a.peakL = capLevels.peakL; a.peakR = capLevels.peakR; }
      else { a.rmsL = a.rmsR = a.peakL = a.peakR = 0; }
    }

    const tl = toPct(a.rmsL), tr = toPct(a.rmsR);
    disp.l = tl > disp.l ? tl : disp.l * 0.9 + tl * 0.1;
    disp.r = tr > disp.r ? tr : disp.r * 0.9 + tr * 0.1;
    const pl = toPct(a.peakL), pr = toPct(a.peakR);
    disp.pl = pl > disp.pl ? pl : Math.max(pl, disp.pl - 0.7);
    disp.pr = pr > disp.pr ? pr : Math.max(pr, disp.pr - 0.7);
    $('#fillL').style.clipPath = `inset(0 ${100 - disp.l}% 0 0)`;
    $('#fillR').style.clipPath = `inset(0 ${100 - disp.r}% 0 0)`;
    $('#pkL').style.left = `calc(${disp.pl}% - 2px)`;
    $('#pkR').style.left = `calc(${disp.pr}% - 2px)`;

    if (Math.max(a.peakL, a.peakR) >= 0.985) clipUntil = now + 500;
    el.clip.classList.toggle('on', now < clipUntil);

    if (now - lastLabels > 120) {
      lastLabels = now;
      $('#dbL').textContent = dbText(a.rmsL);
      $('#dbR').textContent = dbText(a.rmsR);
      setStatus(a);
    }
    requestAnimationFrame(frame);
  }

  function setStatus(a) {
    let text, cls = '';
    lastAgg = a;
    renderCapture(a);
    const n = (k, one, many) => `${k} ${k > 1 ? many : one}`;
    if (!state.host) { text = 'Ouvrez une page web pour utiliser AmpliSon.'; }
    else if (capture.on) { text = '● Mode capture actif · tout l’onglet est traité'; cls = 'ok'; }
    else if (state.blocked) { text = 'Cette page interdit les extensions : AmpliSon ne peut pas agir ici.'; cls = 'warn'; }
    else if (!frames.size) { text = 'Branchement sur la page…'; }
    else if (a.hooked > 0) {
      text = `● Actif sur ${n(a.hooked, 'média', 'médias')} · ${a.playing ? 'lecture en cours' : 'en pause'}`;
      const nb = a.blockedCors + a.blockedDrm;
      if (nb) text += ` · ${nb} bloqué${nb > 1 ? 's' : ''}`;
      cls = 'ok';
    }
    else if (a.blockedDrm > 0) { text = 'Vidéo protégée (DRM) : le navigateur interdit toute amplification sur cette vidéo.'; cls = 'warn'; }
    else if (a.blockedCors > 0) { text = 'Source bloquée : la vidéo vient d’un autre domaine, le boost est impossible dessus.'; cls = 'warn'; }
    else if (a.blockedBusy > 0) { text = 'Ce lecteur utilise déjà son propre traitement audio : AmpliSon ne peut pas s’y brancher.'; cls = 'warn'; }
    else if (a.needGesture) { text = 'Cliquez une fois sur la page ou la vidéo pour activer l’amplification.'; cls = 'warn'; }
    else if (a.found > 0) { text = `${n(a.found, 'média détecté', 'médias détectés')} · ${AS.isNeutral(state.current) ? 'modifiez un réglage pour l’activer' : 'en attente de lecture'}`; }
    else { text = 'Aucun média détecté sur cette page.'; }
    if (text !== lastStatus) {
      lastStatus = text;
      el.status.textContent = text;
      el.status.className = 'status ' + cls;
    }
  }

  /* ---------- Démarrage ---------- */

  async function targetTab() {
    const forced = Number(new URLSearchParams(location.search).get('tabId'));
    if (forced) { try { return await chrome.tabs.get(forced); } catch (e) { /* ignore */ } }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  }

  async function init() {
    bind();
    const tab = await targetTab();
    state.tab = tab;
    state.host = tab ? AS.hostFromUrl(tab.url) : null;
    state.scope = state.host ? 'site' : 'global';

    const [loaded, ui] = await Promise.all([AS.load(state.host), chrome.storage.local.get(AS.KEY_UI)]);
    state.global = loaded.global;
    state.site = loaded.site;
    state.current = currentForScope();
    selectTab((ui[AS.KEY_UI] && ui[AS.KEY_UI].tab) || 'channels', false);
    render();
    connectMeters();
    pollCaptured();
    setInterval(pollCaptured, 700);
    requestAnimationFrame(frame);
  }

  init().catch((e) => console.error('AmpliSon popup', e));
})();
