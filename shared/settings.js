/* AmpliSon — réglages partagés.
 * Script classique (pas de module) : chargé par le script de contenu, le service worker
 * (importScripts) et le popup. Expose tout sur globalThis.AmpliSon. */
(() => {
  'use strict';
  const NS = (globalThis.AmpliSon = globalThis.AmpliSon || {});

  const DEFAULTS = Object.freeze({
    enabled: true,
    boost: 100,          // volume en % (0 – 600). 100 = volume natif de la vidéo
    channel: 'stereo',   // stereo | mono | left | right | swap
    balance: 0,          // -100 (gauche) … +100 (droite)
    bass: 0,             // dB, -12 … +12
    voice: 0,            // dB, -12 … +12 (zone des voix, ~2,5 kHz)
    treble: 0,           // dB, -12 … +12
    dynamics: 'off',     // off | light | medium | strong (compresseur « mode nuit »)
    limiter: true,       // limiteur anti-saturation
    capture: null        // capture d'onglet : null = auto (si la vidéo est protégée), true = toujours, false = jamais
  });

  const CHANNELS = Object.freeze(['stereo', 'mono', 'left', 'right', 'swap']);
  const DYNAMICS = Object.freeze(['off', 'light', 'medium', 'strong']);

  const PRESETS = Object.freeze({
    flat:   Object.freeze({ bass: 0,  voice: 0, treble: 0,  dynamics: 'off' }),
    voice:  Object.freeze({ bass: -3, voice: 6, treble: 2 }),
    cinema: Object.freeze({ bass: 4,  voice: 2, treble: 3 }),
    bass:   Object.freeze({ bass: 8,  voice: 0, treble: -1 }),
    night:  Object.freeze({ bass: -4, voice: 4, treble: 0,  dynamics: 'strong' })
  });

  const KEY_GLOBAL = 'as:global';
  const KEY_UI = 'as:ui';
  const siteKey = (host) => `as:site:${host}`;

  function clamp(v, lo, hi, fallback) {
    v = Number(v);
    if (!Number.isFinite(v)) return fallback;
    return Math.min(hi, Math.max(lo, v));
  }

  /** Nettoie un objet de réglages (valeurs inconnues / hors limites → défauts). */
  function normalize(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const d = DEFAULTS;
    return {
      enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
      boost: Math.round(clamp(r.boost, 0, 600, d.boost)),
      channel: CHANNELS.includes(r.channel) ? r.channel : d.channel,
      balance: Math.round(clamp(r.balance, -100, 100, d.balance)),
      bass: Math.round(clamp(r.bass, -12, 12, d.bass)),
      voice: Math.round(clamp(r.voice, -12, 12, d.voice)),
      treble: Math.round(clamp(r.treble, -12, 12, d.treble)),
      dynamics: DYNAMICS.includes(r.dynamics) ? r.dynamics : d.dynamics,
      limiter: typeof r.limiter === 'boolean' ? r.limiter : d.limiter,
      capture: typeof r.capture === 'boolean' ? r.capture : d.capture
    };
  }

  /** Vrai si les réglages ne modifient rien (inutile d'accrocher le moteur audio). */
  function isNeutral(s) {
    return !s.enabled || (
      s.boost === 100 && s.channel === 'stereo' && s.balance === 0 &&
      s.bass === 0 && s.voice === 0 && s.treble === 0 && s.dynamics === 'off'
    );
  }

  /**
   * L'onglet doit-il être traité par capture ?
   * blocked : le navigateur interdit de traiter l'audio directement (DRM, autre domaine…) ; on : capture déjà active.
   * Une capture déjà active ne s'arrête pas toute seule quand les réglages redeviennent neutres
   * (sinon elle couperait/relancerait en plein glissement du curseur de volume) : seuls « Non » et le bouton
   * marche/arrêt l'arrêtent.
   */
  function wantsCapture(s, blocked, on) {
    if (!s.enabled || s.capture === false) return false;
    if (s.capture === true || on) return true;
    return !!blocked && !isNeutral(s);
  }

  function matchPreset(s) {
    for (const [key, p] of Object.entries(PRESETS)) {
      if (p.bass === s.bass && p.voice === s.voice && p.treble === s.treble &&
          (p.dynamics === undefined || p.dynamics === s.dynamics)) return key;
    }
    return null;
  }

  function applyPreset(s, key) {
    const p = PRESETS[key];
    if (!p) return s;
    return normalize({ ...s, bass: p.bass, voice: p.voice, treble: p.treble, dynamics: p.dynamics ?? s.dynamics });
  }

  /** « https://www.exemple.com/x » → « exemple.com » ; null si la page n'est pas gérée. */
  function hostFromUrl(url) {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.hostname.replace(/^www\./, '');
      if (u.protocol === 'file:') return 'fichiers-locaux';
    } catch (e) { /* URL invalide */ }
    return null;
  }

  /** Hôte de l'onglet (page de plus haut niveau), même depuis un iframe. */
  function topHostname() {
    let origin;
    try {
      const ao = location.ancestorOrigins;
      origin = ao && ao.length ? ao[ao.length - 1] : location.origin;
    } catch (e) { origin = location.origin; }
    return hostFromUrl(origin) || hostFromUrl(location.href) || null;
  }

  async function load(host) {
    const keys = host ? [KEY_GLOBAL, siteKey(host)] : [KEY_GLOBAL];
    const r = await chrome.storage.local.get(keys);
    const global = normalize(r[KEY_GLOBAL]);
    const site = host && r[siteKey(host)] ? normalize(r[siteKey(host)]) : null;
    return { global, site, effective: site || global };
  }

  const saveGlobal = (s) => chrome.storage.local.set({ [KEY_GLOBAL]: normalize(s) });
  const saveSite = (host, s) => chrome.storage.local.set({ [siteKey(host)]: normalize(s) });
  const forgetSite = (host) => chrome.storage.local.remove(siteKey(host));

  Object.assign(NS, {
    DEFAULTS, CHANNELS, DYNAMICS, PRESETS, KEY_GLOBAL, KEY_UI, siteKey,
    normalize, isNeutral, wantsCapture, matchPreset, applyPreset, hostFromUrl, topHostname,
    load, saveGlobal, saveSite, forgetSite
  });
})();
