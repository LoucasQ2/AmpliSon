/* AmpliSon — script de contenu (une instance par frame : page principale + iframes).
 * Repère les <video>/<audio>, les branche sur le moteur audio quand des réglages actifs existent,
 * et répond au popup (niveaux G/D, état). */
(() => {
  'use strict';
  const g = globalThis;
  const AS = g.AmpliSon;
  if (!AS || !AS.AudioChain) return;

  const alive = () => { try { return !!chrome.runtime && !!chrome.runtime.id; } catch (e) { return false; } };
  if (g.__amplisonInstance && g.__amplisonInstance.alive()) return; // déjà chargé (injection en double)

  const IS_TOP = window === window.top;
  const HOST = AS.topHostname();
  const FRAME_ID = Math.random().toString(36).slice(2, 10);
  const GESTURE_EVENTS = ['pointerdown', 'keydown', 'touchend', 'click'];

  let settings = AS.DEFAULTS;
  let active = false;           // réglages non neutres → on observe et on accroche les médias
  let ctx = null;
  let needGesture = false;
  let observer = null;
  let scanTimer = 0, sweepTimer = 0;
  let gestureArmed = false;
  let badgeSent = '';
  let captured = false;         // l'onglet est traité par le mode capture
  let captureKnown = false;

  const known = new Set();      // médias vus dans ce frame
  const chains = new Map();     // média → AudioChain
  const blocked = new Map();    // média → 'cors' | 'busy'
  const hooking = new Set();    // médias en cours d'accrochage
  const lastSeen = new Map();   // média → dernier instant où il était dans le document

  /* ---------- Découverte des médias ---------- */

  function register(el) {
    if (!(el instanceof HTMLMediaElement)) return;
    known.add(el);
    if (!active || chains.has(el) || blocked.has(el) || hooking.has(el)) return;
    hook(el);
  }

  function walk(root) {
    root.querySelectorAll('video, audio').forEach(register);
  }

  // Les médias dans un shadow DOM ne sont pas vus par querySelectorAll : parcours espacé et adaptatif.
  function deepScan() {
    const t0 = performance.now();
    walk(document);
    const stack = [document];
    while (stack.length) {
      const root = stack.pop();
      const all = root.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const sr = all[i].shadowRoot;
        if (sr) { walk(sr); stack.push(sr); }
      }
    }
    return performance.now() - t0;
  }

  let scanDelay = 2000;
  function scheduleDeepScan() {
    clearTimeout(scanTimer);
    if (!active) return;
    scanTimer = setTimeout(() => {
      const took = deepScan();
      scanDelay = Math.min(60000, Math.max(5000, took * 400));
      scheduleDeepScan();
    }, scanDelay);
  }

  function onMediaEvent(e) {
    if (e.target instanceof HTMLMediaElement) register(e.target);
  }

  function observe() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n instanceof HTMLMediaElement) register(n);
          else if (n.firstElementChild) walk(n);
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  }

  const MEDIA_EVENTS = ['loadstart', 'loadeddata', 'play', 'playing'];

  function start() {
    walk(document);
    observe();
    for (const t of MEDIA_EVENTS) document.addEventListener(t, onMediaEvent, true);
    scanDelay = 2000;
    scheduleDeepScan();
    sweepTimer = setInterval(sweep, 10000);
  }

  function stop() {
    if (observer) { observer.disconnect(); observer = null; }
    for (const t of MEDIA_EVENTS) document.removeEventListener(t, onMediaEvent, true);
    clearTimeout(scanTimer);
    clearInterval(sweepTimer);
  }

  // Libère les chaînes des médias retirés de la page depuis plus de 15 s.
  function sweep() {
    const now = Date.now();
    for (const [el, chain] of chains) {
      if (el.isConnected) { lastSeen.set(el, now); continue; }
      if (now - (lastSeen.get(el) || now) > 15000) {
        chain.destroy();
        chains.delete(el);
        known.delete(el);
        lastSeen.delete(el);
      }
    }
  }

  /* ---------- Accrochage au moteur audio ---------- */

  // Brancher une vidéo sur Web Audio la rend MUETTE si sa source est protégée (DRM) ou vient d'un autre
  // domaine sans CORS. Dans ces cas on ne touche à rien : la vidéo garde son son normal.
  function compatibility(el) {
    if (el.mediaKeys) return 'drm';
    if (el.srcObject) return 'ok';
    const src = el.currentSrc || el.src;
    if (!src) return 'wait';
    let u;
    try { u = new URL(src, location.href); } catch (e) { return 'ok'; }
    // Flux MSE (blob:) : on attend que les données, et l'éventuel DRM, soient en place.
    if (u.protocol === 'blob:') return el.readyState >= 2 ? 'ok' : 'wait';
    if (u.protocol === 'data:' || u.protocol === 'file:') return 'ok';
    if (u.origin === location.origin) return 'ok';
    return el.crossOrigin !== null ? 'ok' : 'cors';
  }

  function armGesture() {
    needGesture = true;
    if (gestureArmed) return;
    gestureArmed = true;
    const handler = () => {
      gestureArmed = false;
      for (const t of GESTURE_EVENTS) window.removeEventListener(t, handler, true);
      if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
      known.forEach(register);
    };
    for (const t of GESTURE_EVENTS) window.addEventListener(t, handler, { capture: true, passive: true });
  }

  // Ne branche jamais une vidéo sur un contexte audio suspendu (elle deviendrait muette).
  async function runningContext(el) {
    try {
      const activated = !navigator.userActivation || navigator.userActivation.hasBeenActive;
      const playingNow = el && !el.paused && !el.muted && el.volume > 0;
      if (!ctx && !activated && !playingNow) { armGesture(); return null; }
      if (!ctx || ctx.state === 'closed') ctx = new (g.AudioContext || g.webkitAudioContext)();
      if (ctx.state !== 'running') {
        await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 250))]);
      }
      if (ctx.state === 'running') {
        needGesture = false;
        if (!ctx.__asWatched) {
          ctx.__asWatched = true;
          // Si le contexte est suspendu après coup, on le relance (sinon les vidéos accrochées seraient muettes).
          ctx.addEventListener('statechange', () => {
            if (ctx.state === 'running' || !chains.size) return;
            ctx.resume().catch(() => {});
            armGesture();
          });
        }
        return ctx;
      }
    } catch (e) { /* on retentera */ }
    armGesture();
    return null;
  }

  async function hook(el) {
    hooking.add(el);
    try {
      const compat = compatibility(el);
      if (compat === 'wait') return; // les événements loadstart / loadeddata / playing relanceront l'essai
      if (compat !== 'ok') { blocked.set(el, compat); return; }
      const c = await runningContext(el);
      if (!c || !active || chains.has(el)) return;
      let src;
      try { src = c.createMediaElementSource(el); }
      catch (e) { blocked.set(el, 'busy'); return; } // déjà capté par la page elle-même
      const chain = new AS.AudioChain(c, src);
      chain.apply(pageSettings(), true);
      chains.set(el, chain);
      lastSeen.set(el, Date.now());
    } catch (e) {
      blocked.set(el, 'busy');
    } finally {
      hooking.delete(el);
    }
  }

  /* ---------- Réglages ---------- */

  // En mode capture d'onglet, le traitement est fait pour tout l'onglet : la page ne doit rien ajouter.
  const pageSettings = () => (captured ? Object.assign({}, settings, { enabled: false }) : settings);

  function setSettings(next) {
    settings = next;
    const eff = pageSettings();
    const nowActive = !AS.isNeutral(eff);
    for (const chain of chains.values()) chain.apply(eff);
    if (nowActive && !active) { active = true; start(); }
    else if (!nowActive && active) { active = false; stop(); }
    reportBadge();
  }

  async function queryCaptured() {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'is-captured' });
      captured = !!(r && r.captured);
    } catch (e) { /* service worker injoignable : on suppose non capturé */ }
    captureKnown = true;
  }

  async function refresh() {
    try {
      const { effective } = await AS.load(HOST);
      if (!captureKnown && !AS.isNeutral(effective)) await queryCaptured();
      setSettings(effective);
    } catch (e) { /* contexte invalidé (extension rechargée) */ }
  }

  function reportBadge() {
    if (!IS_TOP) return;
    let text = '', tone = 'cool';
    if (!AS.isNeutral(settings)) {
      text = settings.boost !== 100 ? String(settings.boost) : 'FX';
      tone = settings.boost > 100 ? 'hot' : 'cool';
    }
    const key = text + '|' + tone;
    if (!text && !badgeSent) return;
    if (key === badgeSent) return;
    badgeSent = text ? key : '';
    try { chrome.runtime.sendMessage({ type: 'badge', text, tone }).catch(() => {}); } catch (e) { /* ignore */ }
  }

  /* ---------- État + niveaux pour le popup ---------- */

  function status() {
    let blockedCors = 0, blockedBusy = 0, blockedDrm = 0;
    for (const el of known) {
      if (!el.isConnected) { known.delete(el); continue; }
      const b = blocked.get(el);
      if (b === 'cors') blockedCors++;
      else if (b === 'busy') blockedBusy++;
      else if (b === 'drm') blockedDrm++;
    }
    let playing = 0, rmsL = 0, rmsR = 0, peakL = 0, peakR = 0;
    for (const [el, chain] of chains) {
      if (!el.paused && !el.ended) playing++;
      const v = chain.levels();
      rmsL = Math.max(rmsL, v.rmsL); rmsR = Math.max(rmsR, v.rmsR);
      peakL = Math.max(peakL, v.peakL); peakR = Math.max(peakR, v.peakR);
    }
    return {
      type: 'status', id: FRAME_ID, top: IS_TOP, host: HOST,
      found: known.size, hooked: chains.size, blockedCors, blockedBusy, blockedDrm, playing,
      needGesture: needGesture && known.size > 0, ctx: ctx ? ctx.state : 'none', captured,
      rmsL, rmsR, peakL, peakR
    };
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'amplison-meter') return;
    deepScan();
    let tick = 0;
    const send = () => {
      try {
        const s = status();
        // Frame sans média : on parle moins souvent.
        if (s.found === 0 && s.hooked === 0 && tick++ % 8 !== 0) return;
        port.postMessage(s);
      } catch (e) { clearInterval(timer); }
    };
    const timer = setInterval(send, 70);
    port.onDisconnect.addListener(() => clearInterval(timer));
    send();
  });

  /* ---------- Message à l'écran (raccourcis clavier) ---------- */

  let toastHost = null, toastTimer = 0;
  function showToast(text) {
    const fs = document.fullscreenElement;
    if (IS_TOP) {
      if (fs && (fs.tagName === 'IFRAME' || fs.tagName === 'VIDEO')) return;
    } else if (!fs || fs.tagName === 'VIDEO' || fs.tagName === 'IFRAME') return;
    const parent = fs || document.documentElement;
    if (!parent) return;
    if (!toastHost || toastHost.parentNode !== parent) {
      toastHost?.remove();
      toastHost = document.createElement('amplison-toast');
      const root = toastHost.attachShadow({ mode: 'closed' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        ':host{all:initial;position:fixed;top:28px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none}' +
        '.t{font:600 15px/1 system-ui,"Segoe UI",sans-serif;color:#fff;background:rgba(14,14,20,.92);' +
        'border:1px solid #ff2a5f;border-radius:10px;padding:10px 16px;box-shadow:0 6px 24px rgba(255,42,95,.35);' +
        'opacity:0;transition:opacity .15s}.t.on{opacity:1}'
      );
      root.adoptedStyleSheets = [sheet];
      const box = document.createElement('div');
      box.className = 't';
      root.appendChild(box);
      toastHost._box = box;
      parent.appendChild(toastHost);
    }
    toastHost._box.textContent = 'AmpliSon · ' + text;
    toastHost._box.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastHost && toastHost._box.classList.remove('on'), 1300);
  }

  /* ---------- Plein écran en mode capture ---------- */

  // Chromium traite un onglet capturé à part : le plein écran de la page reste « dans l'onglet » et la fenêtre du
  // navigateur ne passe pas en plein écran. Le service worker met donc la fenêtre en plein écran à notre place,
  // puis la remet dans son état d'avant quand la page quitte le plein écran.
  let fullscreenSent = false;
  function syncFullscreen() {
    if (!IS_TOP) return; // un lecteur dans un iframe met l'iframe en plein écran : le document du haut le voit aussi
    const on = !!document.fullscreenElement;
    if (on && !captured) return; // traitement direct : le plein écran normal du navigateur fonctionne
    if (on === fullscreenSent) return;
    fullscreenSent = on;
    try { chrome.runtime.sendMessage({ type: 'window-fullscreen', on }).catch(() => {}); } catch (e) { /* ignore */ }
  }
  document.addEventListener('fullscreenchange', syncFullscreen);

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'toast') showToast(String(msg.text || ''));
    else if (msg.type === 'capture-state') {
      captured = !!msg.active;
      captureKnown = true;
      setSettings(settings); // réévalue : en mode capture on neutralise, sinon on reprend l'accrochage direct
      syncFullscreen();      // la capture démarre peut-être alors que la page est déjà en plein écran
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (AS.KEY_GLOBAL in changes || (HOST && AS.siteKey(HOST) in changes)) refresh();
  });

  g.__amplisonInstance = {
    alive,
    // Aides de debug / tests (monde isolé du script de contenu : invisible pour la page).
    debug: { chains, known, blocked, status, get ctx() { return ctx; }, get settings() { return settings; } }
  };

  refresh();
})();
