/* AmpliSon — moteur audio (Web Audio).
 * Aucune API chrome.* ici : ce fichier se charge aussi dans une page de test.
 *
 * Chaîne de traitement (par vidéo / audio) :
 *   source → entrée stéréo → matrice des canaux (mono, gauche, droite, inversé + balance)
 *          → égaliseur 3 bandes → compresseur « mode nuit » → gain (boost jusqu'à 600 %)
 *          → limiteur → écrêteur doux → sortie (+ sondes de niveau G/D)
 */
(() => {
  'use strict';
  const NS = (globalThis.AmpliSon = globalThis.AmpliSon || {});

  const K = Math.SQRT1_2; // mono « puissance égale » : le son d'un seul côté reste bien audible

  // Gains de la matrice : « XY » = part du canal X envoyée vers la sortie Y.
  const MATRIX = {
    stereo: { LL: 1, LR: 0, RL: 0, RR: 1 },
    mono:   { LL: K, LR: K, RL: K, RR: K },
    left:   { LL: 1, LR: 1, RL: 0, RR: 0 },
    right:  { LL: 0, LR: 0, RL: 1, RR: 1 },
    swap:   { LL: 0, LR: 1, RL: 1, RR: 0 }
  };

  // Compresseur dynamique « mode nuit ». Le compresseur natif ajoute un gain automatique : `trim` le
  // compense pour que le niveau d'un dialogue normal (≈ -24 dBFS) reste inchangé ; les sons faibles
  // sont relevés, les explosions abaissées (valeurs mesurées avec un signal test).
  const DYNAMICS = {
    off:    { threshold: 0,   knee: 0,  ratio: 1,  attack: 0.003, release: 0.25, trim: 1 },
    light:  { threshold: -24, knee: 24, ratio: 3,  attack: 0.010, release: 0.25, trim: 0.658 },
    medium: { threshold: -32, knee: 20, ratio: 6,  attack: 0.008, release: 0.20, trim: 0.331 },
    strong: { threshold: -40, knee: 12, ratio: 12, attack: 0.005, release: 0.15, trim: 0.335 }
  };

  // Limiteur anti-saturation (compresseur rapide + écrêteur doux). `trim` annule son gain automatique
  // (+0,86 dB mesuré) : sous le seuil, le volume reste exactement celui du curseur.
  const LIMITER = { threshold: -1.5, knee: 0, ratio: 20, attack: 0.001, release: 0.1, trim: 0.906 };

  // L'écrêteur doux traite des valeurs jusqu'à ±CLIP_RANGE ; linéaire jusqu'à CLIP_KNEE, puis arrondi vers 1.
  const CLIP_RANGE = 2;
  const CLIP_KNEE = 0.8;

  function softClip(x) {
    const a = Math.abs(x);
    if (a <= CLIP_KNEE) return x;
    const y = CLIP_KNEE + (1 - CLIP_KNEE) * Math.tanh((a - CLIP_KNEE) / (1 - CLIP_KNEE));
    return x < 0 ? -y : y;
  }

  function makeSoftClipCurve(n = 4097) {
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = softClip((i / (n - 1) * 2 - 1) * CLIP_RANGE);
    return curve;
  }
  const CURVE = makeSoftClipCurve();

  class AudioChain {
    constructor(ctx, source) {
      const c = (this.ctx = ctx);
      this.source = source;
      this._limOn = null;

      // Entrée forcée en stéréo (un film 5.1 est correctement rabattu en 2 canaux).
      this.input = c.createGain();
      this.input.channelCount = 2;
      this.input.channelCountMode = 'explicit';
      this.input.channelInterpretation = 'speakers';
      source.connect(this.input);

      // Matrice des canaux
      this.split = c.createChannelSplitter(2);
      this.merge = c.createChannelMerger(2);
      this.m = { LL: c.createGain(), LR: c.createGain(), RL: c.createGain(), RR: c.createGain() };
      this.input.connect(this.split);
      this.split.connect(this.m.LL, 0); this.split.connect(this.m.LR, 0);
      this.split.connect(this.m.RL, 1); this.split.connect(this.m.RR, 1);
      this.m.LL.connect(this.merge, 0, 0); this.m.RL.connect(this.merge, 0, 0);
      this.m.LR.connect(this.merge, 0, 1); this.m.RR.connect(this.merge, 0, 1);

      // Égaliseur
      this.bass = c.createBiquadFilter();
      this.bass.type = 'lowshelf'; this.bass.frequency.value = 150;
      this.voice = c.createBiquadFilter();
      this.voice.type = 'peaking'; this.voice.frequency.value = 2500; this.voice.Q.value = 0.9;
      this.treble = c.createBiquadFilter();
      this.treble.type = 'highshelf'; this.treble.frequency.value = 6000;

      // Dynamique + boost + limiteur
      this.dyn = c.createDynamicsCompressor();
      this.dynTrim = c.createGain();
      this.boost = c.createGain();
      this.lim = c.createDynamicsCompressor();
      this.limTrim = c.createGain();
      this.clipPre = c.createGain();
      this.clip = c.createWaveShaper();

      this.merge.connect(this.bass);
      this.bass.connect(this.voice);
      this.voice.connect(this.treble);
      this.treble.connect(this.dyn);
      this.dyn.connect(this.dynTrim);
      this.dynTrim.connect(this.boost);
      this.boost.connect(this.lim);
      this.lim.connect(this.limTrim);
      this.limTrim.connect(this.clipPre);
      this.clipPre.connect(this.clip);
      this.clip.connect(c.destination);

      // Sondes de niveau (gauche / droite) — n'altèrent pas le signal
      this.meterSplit = c.createChannelSplitter(2);
      this.anL = c.createAnalyser();
      this.anR = c.createAnalyser();
      this.anL.fftSize = this.anR.fftSize = 2048;
      this.clip.connect(this.meterSplit);
      this.meterSplit.connect(this.anL, 0);
      this.meterSplit.connect(this.anR, 1);
      this.bufL = new Float32Array(this.anL.fftSize);
      this.bufR = new Float32Array(this.anR.fftSize);
    }

    _set(param, value, immediate) {
      const t = this.ctx.currentTime;
      if (immediate) param.setValueAtTime(value, t);
      else param.setTargetAtTime(value, t, 0.02);
    }

    apply(settings, immediate = false) {
      const D = NS.DEFAULTS;
      const e = settings && settings.enabled ? settings : Object.assign({}, D, { enabled: false });
      const neutral = NS.isNeutral(e);
      const set = (p, v) => this._set(p, v, immediate);

      // Canaux + balance
      const m = MATRIX[e.channel] || MATRIX.stereo;
      const b = Math.max(-1, Math.min(1, e.balance / 100));
      const gl = b > 0 ? 1 - b : 1;
      const gr = b < 0 ? 1 + b : 1;
      set(this.m.LL.gain, m.LL * gl); set(this.m.RL.gain, m.RL * gl);
      set(this.m.LR.gain, m.LR * gr); set(this.m.RR.gain, m.RR * gr);

      // Égaliseur
      set(this.bass.gain, e.bass);
      set(this.voice.gain, e.voice);
      set(this.treble.gain, e.treble);

      // Compresseur dynamique
      const d = DYNAMICS[e.dynamics] || DYNAMICS.off;
      set(this.dyn.threshold, d.threshold);
      set(this.dyn.knee, d.knee);
      set(this.dyn.ratio, d.ratio);
      set(this.dyn.attack, d.attack);
      set(this.dyn.release, d.release);
      set(this.dynTrim.gain, d.trim);

      // Boost
      set(this.boost.gain, Math.max(0, e.boost) / 100);

      // Limiteur (inactif tant que les réglages sont neutres → son 100 % identique à l'original)
      const limOn = !!e.limiter && !neutral;
      set(this.lim.threshold, limOn ? LIMITER.threshold : 0);
      set(this.lim.knee, limOn ? LIMITER.knee : 0);
      set(this.lim.ratio, limOn ? LIMITER.ratio : 1);
      set(this.lim.attack, LIMITER.attack);
      set(this.lim.release, LIMITER.release);
      set(this.limTrim.gain, limOn ? LIMITER.trim : 1);
      if (limOn !== this._limOn) {
        // Gain d'entrée et courbe doivent changer en même temps (pas de lissage ici).
        this.clipPre.gain.setValueAtTime(limOn ? 1 / CLIP_RANGE : 1, this.ctx.currentTime);
        this.clip.curve = limOn ? CURVE : null;
        this.clip.oversample = limOn ? '2x' : 'none';
        this._limOn = limOn;
      }
    }

    /** Niveaux instantanés (valeurs linéaires 0–1) de la sortie. */
    levels() {
      this.anL.getFloatTimeDomainData(this.bufL);
      this.anR.getFloatTimeDomainData(this.bufR);
      const stat = (buf) => {
        let sum = 0, peak = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = buf[i];
          sum += v * v;
          const a = v < 0 ? -v : v;
          if (a > peak) peak = a;
        }
        return { rms: Math.sqrt(sum / buf.length), peak };
      };
      const l = stat(this.bufL), r = stat(this.bufR);
      return { rmsL: l.rms, rmsR: r.rms, peakL: l.peak, peakR: r.peak };
    }

    destroy() {
      const nodes = [
        this.source, this.input, this.split, this.merge, ...Object.values(this.m),
        this.bass, this.voice, this.treble, this.dyn, this.dynTrim, this.boost,
        this.lim, this.limTrim, this.clipPre, this.clip, this.meterSplit, this.anL, this.anR
      ];
      for (const n of nodes) { try { n.disconnect(); } catch (e) { /* déjà déconnecté */ } }
    }
  }

  NS.AudioChain = AudioChain;
  NS.Engine = { AudioChain, MATRIX, DYNAMICS, LIMITER, CLIP_RANGE, CLIP_KNEE, softClip, makeSoftClipCurve };
})();
