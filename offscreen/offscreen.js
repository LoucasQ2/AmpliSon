/* AmpliSon — document hors écran : traite l'audio capturé d'un onglet.
 * Sert pour les vidéos que le navigateur interdit de traiter directement (DRM, autre domaine sans CORS).
 * Seules les API runtime sont disponibles ici : les réglages arrivent par messages du service worker. */
(() => {
  'use strict';
  const AS = globalThis.AmpliSon;
  const captures = new Map(); // tabId → { ctx, stream, chain }
  globalThis.__asCaptures = captures; // aide au diagnostic (console du document hors écran)

  function stop(tabId) {
    const c = captures.get(tabId);
    if (!c) return;
    captures.delete(tabId);
    try { c.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
    try { c.chain.destroy(); } catch (e) { /* ignore */ }
    try { c.ctx.close(); } catch (e) { /* ignore */ }
  }

  async function start({ tabId, streamId, settings }) {
    stop(tabId);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false
    });
    const ctx = new AudioContext();
    if (ctx.state !== 'running') await ctx.resume();
    // La capture coupe le son normal de l'onglet : on le rejoue ici, après traitement.
    const source = ctx.createMediaStreamSource(stream);
    const chain = new AS.AudioChain(ctx, source);
    chain.apply(AS.normalize(settings), true);
    const entry = { ctx, stream, chain };
    captures.set(tabId, entry);
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (captures.get(tabId) !== entry) return;
        stop(tabId);
        chrome.runtime.sendMessage({ type: 'capture-ended', tabId }).catch(() => {});
      });
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen') return;
    (async () => {
      try {
        if (msg.type === 'start') await start(msg);
        else if (msg.type === 'apply') {
          const c = captures.get(msg.tabId);
          if (c) c.chain.apply(AS.normalize(msg.settings));
        } else if (msg.type === 'stop') stop(msg.tabId);
        else if (msg.type === 'ping') { /* sert à savoir si le document est prêt */ }
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      }
    })();
    return true;
  });

  // Niveaux G/D pour le popup (uniquement tant qu'il est ouvert).
  chrome.runtime.onConnect.addListener((port) => {
    const m = /^amplison-capture-meter:(\d+)$/.exec(port.name);
    if (!m) return;
    const tabId = Number(m[1]);
    const timer = setInterval(() => {
      const c = captures.get(tabId);
      try { port.postMessage(c ? { type: 'levels', ...c.chain.levels() } : { type: 'none' }); }
      catch (e) { clearInterval(timer); }
    }, 70);
    port.onDisconnect.addListener(() => clearInterval(timer));
  });
})();
