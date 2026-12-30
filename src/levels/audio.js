// Hybrid Stable Audio 3 + Procedural Web Audio engine for SHAPE//DESCENT.
// Plays trimmed, studio-normalized Stable Audio 3 sample pools from assets/sfx/
// with organic pitch jitter, distance attenuation, stereo panning, procedural
// space reverb/slapback, dynamic ducking, and instant procedural fallback.

export const MUSIC_TRACKS = {
  hub:      'assets/music/Neon Hub.mp3',
  drains:   'assets/music/Drowned Undercity.mp3',
  market:   'assets/music/Lantern Bazaar.mp3',
  vault:    'assets/music/The Data Crypt.mp3',
  foundry:  'assets/music/Chrome Foundry.mp3',
  arcology: 'assets/music/Arcology Atrium.mp3',
  chapel:   'assets/music/Chapel of the Signal.mp3',
  slums:    'assets/music/The Rust Warren.mp3',
  refinery: 'assets/music/Chrome Foundry.mp3',
  class_ronin:      'assets/music/Ronin.mp3',
  class_netrunner:  'assets/music/Netrunner.mp3',
  class_gunslinger: 'assets/music/Gunslinger.mp3',
  class_netsec:     'assets/music/NETSEC.mp3',
};

// Pick up any edited/regenerated music track filenames saved via SHAPE//STUDIO
if (typeof fetch !== 'undefined') {
  fetch('assets/manifest.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((m) => {
      if (!m || !Array.isArray(m.items)) return;
      for (const it of m.items) {
        if (it.type === 'music' && it.id && it.file) MUSIC_TRACKS[it.id] = it.file;
      }
    })
    .catch(() => {});
}

// Sample pool definitions: { files, gain, rev (reverb send 0..1), jit (pitch jitter), duck (0..0.7), punch }
const SFX_POOLS = {
  // Basic weapons
  blade:            { files: ['blade_1', 'blade_2'], gain: 0.72, rev: 0.16, jit: 0.08, punch: true },
  blunt:            { files: ['blunt'],              gain: 0.78, rev: 0.20, jit: 0.07, punch: true },
  grav_maul:        { files: ['grav_maul'],          gain: 0.90, rev: 0.30, jit: 0.06, punch: true },
  gun:              { files: ['gun_1', 'gun_2'],     gain: 0.74, rev: 0.22, jit: 0.07, punch: true },
  shotgun:          { files: ['shotgun'],            gain: 0.92, rev: 0.28, jit: 0.06, punch: true },
  scatter:          { files: ['scatter'],            gain: 0.96, rev: 0.30, jit: 0.05, punch: true },
  plasma:           { files: ['plasma'],             gain: 0.80, rev: 0.22, jit: 0.07, punch: true },
  deck:             { files: ['deck'],               gain: 0.68, rev: 0.18, jit: 0.08, punch: false },
  arc_chain:        { files: ['arc_chain'],          gain: 0.80, rev: 0.22, jit: 0.07, punch: true },
  scan:             { files: ['scan'],               gain: 0.66, rev: 0.18, jit: 0.07, punch: false },
  wideband:         { files: ['wideband'],           gain: 0.72, rev: 0.20, jit: 0.06, punch: false },

  // Impacts, crits, shields, kills
  hit_blade:        { files: ['hit_blade'],          gain: 0.78, rev: 0.14, jit: 0.10, punch: true },
  hit_gun:          { files: ['hit_gun'],            gain: 0.72, rev: 0.14, jit: 0.10, punch: true },
  hit_energy:       { files: ['hit_energy'],         gain: 0.68, rev: 0.16, jit: 0.10, punch: true },
  hit_crit:         { files: ['hit_crit'],           gain: 0.94, rev: 0.26, jit: 0.06, punch: true },
  shield_clang:     { files: ['shield_clang'],       gain: 0.82, rev: 0.26, jit: 0.08, punch: true },
  block:            { files: ['shield_clang'],       gain: 0.78, rev: 0.24, jit: 0.08, punch: true },
  shield_break:     { files: ['shield_break'],       gain: 0.88, rev: 0.30, jit: 0.05, punch: true },
  kill:             { files: ['kill'],               gain: 0.74, rev: 0.22, jit: 0.10, punch: true },
  squad_broken:     { files: ['squad_broken'],       gain: 0.96, rev: 0.38, jit: 0.03, duck: 0.35, punch: true },
  boss_kill:        { files: ['boss_kill'],          gain: 1.00, rev: 0.45, jit: 0.02, duck: 0.55, punch: true },
  hurt:             { files: ['hurt'],               gain: 0.80, rev: 0.12, jit: 0.08, punch: true },
  prop_break:       { files: ['prop_break'],         gain: 0.74, rev: 0.24, jit: 0.10, punch: true },

  // Class skills
  wave:             { files: ['wave'],               gain: 0.86, rev: 0.28, jit: 0.06, punch: true },
  whirlwind:        { files: ['whirlwind'],          gain: 0.88, rev: 0.28, jit: 0.05, punch: true },
  shuriken:         { files: ['shuriken'],           gain: 0.76, rev: 0.18, jit: 0.07, punch: false },
  execute:          { files: ['execute'],            gain: 0.96, rev: 0.32, jit: 0.04, duck: 0.25, punch: true },
  slam:             { files: ['slam'],               gain: 0.98, rev: 0.38, jit: 0.05, duck: 0.35, punch: true },
  blink:            { files: ['blink'],              gain: 0.76, rev: 0.22, jit: 0.07, punch: false },
  tempest:          { files: ['tempest'],            gain: 0.90, rev: 0.34, jit: 0.05, duck: 0.22, punch: true },
  circuit:          { files: ['circuit'],            gain: 0.82, rev: 0.22, jit: 0.07, punch: true },
  malware:          { files: ['malware'],            gain: 0.80, rev: 0.26, jit: 0.06, punch: false },
  crash:            { files: ['crash'],              gain: 0.94, rev: 0.36, jit: 0.04, duck: 0.35, punch: true },
  blackwall:        { files: ['blackwall'],          gain: 0.98, rev: 0.42, jit: 0.03, duck: 0.45, punch: true },
  orbital:          { files: ['orbital'],            gain: 0.98, rev: 0.44, jit: 0.03, duck: 0.45, punch: true },
  lockdown:         { files: ['lockdown'],           gain: 0.84, rev: 0.30, jit: 0.06, punch: true },
  ice:              { files: ['lockdown'],           gain: 0.82, rev: 0.28, jit: 0.06, punch: true },
  rail:             { files: ['railslug'],           gain: 0.94, rev: 0.34, jit: 0.04, duck: 0.22, punch: true },
  railslug:         { files: ['railslug'],           gain: 0.94, rev: 0.34, jit: 0.04, duck: 0.22, punch: true },
  missiles:         { files: ['missiles'],           gain: 0.86, rev: 0.26, jit: 0.05, punch: true },
  frag:             { files: ['frag'],               gain: 1.00, rev: 0.40, jit: 0.06, duck: 0.38, punch: true },
  explode:          { files: ['frag'],               gain: 0.92, rev: 0.36, jit: 0.07, duck: 0.25, punch: true },
  napalm:           { files: ['napalm'],             gain: 0.92, rev: 0.34, jit: 0.06, duck: 0.25, punch: true },
  bullettime:       { files: ['bullettime'],         gain: 0.90, rev: 0.38, jit: 0.03, duck: 0.40, punch: false },
  turret:           { files: ['turret'],             gain: 0.82, rev: 0.22, jit: 0.05, punch: false },
  virusscan:        { files: ['virusscan'],          gain: 0.78, rev: 0.26, jit: 0.06, punch: false },
  quarantine:       { files: ['quarantine'],         gain: 0.86, rev: 0.32, jit: 0.04, punch: true },
  emppurge:         { files: ['emppurge'],           gain: 0.96, rev: 0.38, jit: 0.04, duck: 0.35, punch: true },
  heal:             { files: ['heal'],               gain: 0.78, rev: 0.26, jit: 0.05, punch: false },
  lan:              { files: ['lan_on'],             gain: 0.76, rev: 0.26, jit: 0.04, punch: false },

  // Enemies, Arcade, Royale, Loot
  enemy_sniper:     { files: ['enemy_sniper'],       gain: 0.72, rev: 0.24, jit: 0.05, punch: false },
  enemy_beep:       { files: ['enemy_beep'],         gain: 0.68, rev: 0.18, jit: 0.05, punch: false },
  spawner_break:    { files: ['spawner_break'],      gain: 0.92, rev: 0.34, jit: 0.06, duck: 0.25, punch: true },
  arcade_overdrive: { files: ['arcade_overdrive'],   gain: 0.92, rev: 0.32, jit: 0.03, duck: 0.25, punch: false },
  arcade_bomb:      { files: ['arcade_bomb'],        gain: 1.00, rev: 0.44, jit: 0.02, duck: 0.55, punch: true },
  royale_siren:     { files: ['royale_siren'],       gain: 0.90, rev: 0.45, jit: 0.02, duck: 0.30, punch: false },
  loot_rare:        { files: ['loot_rare'],          gain: 0.82, rev: 0.36, jit: 0.03, punch: false },
};

const ALL_SFX_FILES = Array.from(new Set(Object.values(SFX_POOLS).flatMap((p) => p.files)));

export function createAudio() {
  let ctx = null;
  let master = null;
  let sfxBus = null;
  let driveBus = null;
  let reverbBus = null;
  let reverbNode = null;
  let ambBus = null;
  let noiseBuf = null;
  let bladeStep = 0;
  let poolStep = 0;
  let sfxVol = 0.78;
  let ambVol = 0.35;
  let musicVol = 0.55;
  let ambMode = 'off'; // off | hub | royale | drains | market | vault | foundry | arcology | chapel | level
  let ambRain = true;
  let ambNodes = null;
  let duckLevel = 1.0;
  let duckTimer = 0;
  const lastAt = new Map();

  // Decoded AudioBuffer cache for assets/sfx/*.wav
  const sampleCache = new Map();
  const sampleLoading = new Set();
  let preloaded = false;

  // Crossfading HTML5 Audio music player (one active + one fading out)
  let wantedTrack = null;
  let activeMusic = null; // { id, el, level }
  let fadingMusic = [];   // [{ el, level }]
  let fadeRaf = 0;
  let fadeLast = 0;

  function effectiveAmbVol() {
    const musicActive = !!(activeMusic && !activeMusic.el.paused && musicVol > 0.001);
    return (musicActive ? ambVol * 0.34 : ambVol) * duckLevel;
  }

  function applyMusicVolumes() {
    if (activeMusic) activeMusic.el.volume = Math.max(0, Math.min(1, activeMusic.level * musicVol * duckLevel));
    for (const f of fadingMusic) f.el.volume = Math.max(0, Math.min(1, f.level * musicVol * duckLevel));
    if (ctx && ambBus) ambBus.gain.setTargetAtTime(effectiveAmbVol(), ctx.currentTime, 0.08);
  }

  function duck(amount, holdMs = 220) {
    if (!amount || amount <= 0) return;
    duckLevel = Math.min(duckLevel, Math.max(0.35, 1 - amount));
    applyMusicVolumes();
    if (duckTimer) clearTimeout(duckTimer);
    duckTimer = setTimeout(() => {
      duckLevel = 1.0;
      duckTimer = 0;
      applyMusicVolumes();
    }, holdMs);
  }

  function tickFade(now) {
    fadeRaf = 0;
    const dt = fadeLast ? Math.min(0.1, (now - fadeLast) / 1000) : 0.016;
    fadeLast = now;
    let more = false;
    if (activeMusic && activeMusic.level < 1) {
      activeMusic.level = Math.min(1, activeMusic.level + dt / 1.2);
      if (activeMusic.level < 1) more = true;
    }
    for (let i = fadingMusic.length - 1; i >= 0; i--) {
      const f = fadingMusic[i];
      f.level = Math.max(0, f.level - dt / 1.1);
      if (f.level <= 0.001) {
        try { f.el.pause(); f.el.src = ''; } catch (_) { /* */ }
        fadingMusic.splice(i, 1);
      } else {
        more = true;
      }
    }
    applyMusicVolumes();
    if (more && typeof requestAnimationFrame !== 'undefined') {
      fadeRaf = requestAnimationFrame(tickFade);
    } else {
      fadeLast = 0;
    }
  }

  function startFadeLoop() {
    if (!fadeRaf && typeof requestAnimationFrame !== 'undefined') {
      fadeLast = performance.now();
      fadeRaf = requestAnimationFrame(tickFade);
    }
  }

  function tryPlayMusic() {
    if (!activeMusic || musicVol <= 0.001) return;
    if (activeMusic.el.paused) {
      const p = activeMusic.el.play();
      if (p && p.then) {
        p.then(() => { applyMusicVolumes(); startFadeLoop(); }).catch(() => { /* waiting for user gesture */ });
      }
    }
  }

  function setMusic(trackId) {
    if (typeof Audio === 'undefined') return;
    wantedTrack = trackId || null;
    if (!wantedTrack || !MUSIC_TRACKS[wantedTrack]) {
      if (activeMusic) { fadingMusic.push({ el: activeMusic.el, level: activeMusic.level }); activeMusic = null; startFadeLoop(); }
      return;
    }
    if (activeMusic && activeMusic.id === wantedTrack) {
      if (musicVol > 0.001) tryPlayMusic();
      return;
    }
    if (activeMusic) {
      fadingMusic.push({ el: activeMusic.el, level: activeMusic.level });
      activeMusic = null;
    }
    const el = new Audio(encodeURI(MUSIC_TRACKS[wantedTrack]));
    el.loop = true;
    el.preload = 'auto';
    el.volume = 0;
    activeMusic = { id: wantedTrack, el, level: 0 };
    if (musicVol > 0.001) {
      tryPlayMusic();
      startFadeLoop();
    }
  }

  function buildReverbIR(c, canyon = false) {
    const dur = canyon ? 1.15 : 0.62;
    const len = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(2, len, c.sampleRate);
    const decay = canyon ? 3.2 : 5.6;
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      const alpha = canyon ? 0.22 : 0.30;
      for (let i = 0; i < len; i++) {
        const t = i / c.sampleRate;
        const n = (Math.random() * 2 - 1);
        lp += (n - lp) * alpha;
        // Early reflection taps + smooth exponential tail
        let env = Math.exp(-t * decay);
        if (i < c.sampleRate * 0.014) env *= (i / (c.sampleRate * 0.014));
        d[i] = lp * env * 0.65;
      }
      // Subtle discrete early-reflection slapback taps
      const taps = canyon ? [[0.062, 0.34], [0.135, 0.22], [0.22, 0.14]] : [[0.022, 0.30], [0.048, 0.18], [0.082, 0.10]];
      for (const [sec, amp] of taps) {
        const idx = Math.floor((sec + ch * 0.004) * c.sampleRate);
        if (idx > 0 && idx < len - 1) d[idx] += (ch ? -amp : amp) * 0.5;
      }
    }
    return buf;
  }

  function loadSample(id) {
    if (!ctx || sampleCache.has(id) || sampleLoading.has(id) || typeof fetch === 'undefined') return;
    sampleLoading.add(id);
    fetch(`assets/sfx/${id}.wav`)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((ab) => (ab && ctx ? ctx.decodeAudioData(ab) : null))
      .then((buf) => { if (buf) sampleCache.set(id, buf); })
      .catch(() => { /* fallback to procedural */ })
      .finally(() => { sampleLoading.delete(id); });
  }

  function preloadAll() {
    if (preloaded || !ctx) return;
    preloaded = true;
    // Staggered batches so initial load never stalls frame rate
    let idx = 0;
    const pump = () => {
      if (!ctx) return;
      const end = Math.min(ALL_SFX_FILES.length, idx + 8);
      for (; idx < end; idx++) loadSample(ALL_SFX_FILES[idx]);
      if (idx < ALL_SFX_FILES.length) setTimeout(pump, 140);
    };
    pump();
  }

  function ensure() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }
    const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return null;
    try {
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 14;
      comp.ratio.value = 8;
      comp.attack.value = 0.002;
      comp.release.value = 0.11;

      master = ctx.createGain();
      master.gain.value = 0.96;

      sfxBus = ctx.createGain();
      sfxBus.gain.value = sfxVol;

      // Subtle warm soft-clipper bus for punchy melee/ballistic/explosion transients
      driveBus = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = (i * 2) / 255 - 1;
        curve[i] = Math.tanh(x * 2.2) / Math.tanh(2.2);
      }
      driveBus.curve = curve;
      driveBus.oversample = '2x';
      const driveOut = ctx.createGain();
      driveOut.gain.value = 0.92;
      driveBus.connect(driveOut);
      driveOut.connect(sfxBus);

      // Procedural space reverb / early-reflection slapback bus
      if (ctx.createConvolver) {
        reverbBus = ctx.createGain();
        reverbBus.gain.value = 0.42;
        reverbNode = ctx.createConvolver();
        reverbNode.buffer = buildReverbIR(ctx, false);
        reverbBus.connect(reverbNode);
        reverbNode.connect(sfxBus);
      }

      ambBus = ctx.createGain();
      ambBus.gain.value = effectiveAmbVol();

      sfxBus.connect(comp);
      ambBus.connect(comp);
      comp.connect(master);
      master.connect(ctx.destination);

      // Shared 2-second white noise buffer
      const len = ctx.sampleRate * 2;
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

      if (ambMode !== 'off') rebuildAmbience();
      preloadAll();
    } catch (_) {
      ctx = null;
    }
    return ctx;
  }

  function unlock() {
    const c = ensure();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
    if (wantedTrack && (!activeMusic || activeMusic.id !== wantedTrack)) setMusic(wantedTrack);
    else tryPlayMusic();
  }

  function setVolumes(sfx, amb, music) {
    if (typeof sfx === 'number') sfxVol = Math.max(0, Math.min(1.2, sfx));
    if (typeof amb === 'number') ambVol = Math.max(0, Math.min(1.2, amb));
    if (typeof music === 'number') {
      musicVol = Math.max(0, Math.min(1.0, music));
      if (activeMusic) {
        if (musicVol <= 0.001) {
          try { activeMusic.el.pause(); } catch (_) { /* */ }
        } else {
          tryPlayMusic();
        }
      } else if (wantedTrack && musicVol > 0.001) {
        setMusic(wantedTrack);
      }
      applyMusicVolumes();
    }
    if (ctx && sfxBus) sfxBus.gain.setTargetAtTime(sfxVol, ctx.currentTime, 0.04);
    if (ctx && ambBus) ambBus.gain.setTargetAtTime(effectiveAmbVol(), ctx.currentTime, 0.08);
  }

  function stopAmbience() {
    if (!ambNodes) return;
    try {
      for (const id of ambNodes.timers) clearInterval(id);
      for (const n of ambNodes.stops) n.stop();
      ambNodes.out.disconnect();
    } catch (_) { /* */ }
    ambNodes = null;
  }

  function rebuildAmbience() {
    stopAmbience();
    if (!ctx || !ambBus || ambMode === 'off') return;
    const t = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(1.0, t + 1.0);
    out.connect(ambBus);

    const isCanyon = ambMode === 'hub' || ambMode === 'royale';
    if (reverbNode) {
      try { reverbNode.buffer = buildReverbIR(ctx, isCanyon); } catch (_) { /* */ }
    }

    const stops = [];
    const timers = [];

    const addDrone = (freqs, lpfHz, gainVal) => {
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = lpfHz;
      lpf.Q.value = 1.0;
      const g = ctx.createGain();
      g.gain.value = gainVal;
      lpf.connect(g);
      g.connect(out);
      for (const [hz, type, det] of freqs) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = hz;
        o.detune.value = det;
        o.connect(lpf);
        o.start(t);
        stops.push(o);
      }
    };

    const pannedOut = () => {
      if (!ctx.createStereoPanner) return out;
      const p = ctx.createStereoPanner();
      p.pan.value = (Math.random() - 0.5) * 1.4;
      p.connect(out);
      return p;
    };

    if (ambMode === 'hub' || ambMode === 'royale') {
      // Rain patter only (no static hiss!) + occasional very distant soft thunder rumble
      if (ambRain && noiseBuf) {
        timers.push(setInterval(() => {
          if (!ctx || ctx.state !== 'running' || ambVol <= 0.001) return;
          const drops = 2 + (Math.random() < 0.5 ? 1 : 0);
          for (let i = 0; i < drops; i++) {
            const dt = ctx.currentTime + Math.random() * 0.14;
            const s = ctx.createBufferSource();
            s.buffer = noiseBuf;
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.value = 900 + Math.random() * 1400;
            bp.Q.value = 2.6 + Math.random() * 1.8;
            const g = ctx.createGain();
            const v = 0.025 + Math.random() * 0.035;
            g.gain.setValueAtTime(0.0001, dt);
            g.gain.linearRampToValueAtTime(v, dt + 0.004);
            g.gain.exponentialRampToValueAtTime(0.0001, dt + 0.022 + Math.random() * 0.028);
            s.connect(bp); bp.connect(g); g.connect(pannedOut());
            s.start(dt, Math.random() * 1.5, 0.06);
          }
        }, 140));
        timers.push(setInterval(() => {
          if (!ctx || ctx.state !== 'running' || ambVol <= 0.001 || Math.random() > 0.35) return;
          const dest = pannedOut();
          noise(dest, 'lowpass', 120, 48, 1.2, 2.2, 0.055, 0, 0.4);
          tone(dest, 'sine', 52, 34, 1.8, 0.04, 0.05, 0.3);
        }, 9000));
      }
    } else if (ambMode === 'drains') {
      // Drowned Undercity: deep hollow pipe resonance + echoing water drips
      addDrone([[44, 'triangle', -4], [66, 'sine', 3]], 110, 0.12);
      timers.push(setInterval(() => {
        if (!ctx || ctx.state !== 'running' || ambVol <= 0.001 || Math.random() > 0.55) return;
        const dest = pannedOut();
        const f = 920 + Math.random() * 680;
        tone(dest, 'sine', f, f * 1.45, 0.055, 0.045, 0, 0.002);
        tone(dest, 'sine', f * 1.02, f * 1.48, 0.06, 0.018, 0.14, 0.003);
      }, 1600));
    } else if (ambMode === 'market') {
      // Lantern Bazaar: warm 60Hz neon transformer hum + faint high-tech wind chimes
      addDrone([[60, 'sine', -2], [120, 'triangle', 2]], 150, 0.09);
      timers.push(setInterval(() => {
        if (!ctx || ctx.state !== 'running' || ambVol <= 0.001 || Math.random() > 0.4) return;
        const dest = pannedOut();
        const notes = [523.3, 659.3, 784, 987.8];
        const f = notes[Math.floor(Math.random() * notes.length)];
        tone(dest, 'sine', f, f * 1.003, 0.65, 0.024, 0, 0.03);
      }, 2800));
    } else if (ambMode === 'vault') {
      // The Data Crypt: clean server cooling hum + tiny crystalline telemetry clicks
      addDrone([[55, 'sine', 0], [110, 'sine', 4]], 140, 0.10);
      timers.push(setInterval(() => {
        if (!ctx || ctx.state !== 'running' || ambVol <= 0.001 || Math.random() > 0.5) return;
        const dest = pannedOut();
        const f = 1800 + Math.random() * 1400;
        tone(dest, 'triangle', f, f * 0.9, 0.025, 0.022, 0, 0.001);
        if (Math.random() < 0.5) tone(dest, 'triangle', f * 1.25, f * 1.15, 0.022, 0.018, 0.045, 0.001);
      }, 1500));
    } else if (ambMode === 'foundry') {
      // Chrome Foundry: heavy industrial rumble + distant hydraulic piston thumps & steam hiss
      addDrone([[41.2, 'triangle', -5], [82.4, 'sine', 4]], 115, 0.13);
      timers.push(setInterval(() => {
        if (!ctx || ctx.state !== 'running' || ambVol <= 0.001 || Math.random() > 0.45) return;
        const dest = pannedOut();
        tone(dest, 'sine', 84, 28, 0.42, 0.075, 0, 0.01);
        noise(dest, 'bandpass', 2200, 900, 2.0, 0.45, 0.028, 0.16, 0.05);
      }, 4200));
    } else if (ambMode === 'arcology') {
      // Arcology Atrium: airy high-altitude harmonic shimmer
      addDrone([[65.4, 'sine', -3], [98.0, 'sine', 3], [196.0, 'sine', -2]], 220, 0.08);
    } else if (ambMode === 'chapel') {
      // Chapel of the Signal: deep resonant fifth cathedral signal drone
      addDrone([[48.99, 'triangle', -3], [73.42, 'sine', 2], [146.83, 'sine', -4]], 180, 0.11);
    } else if (ambMode === 'slums') {
      // The Rust Warren: buzzing faulty 60Hz sodium lamp + crackling barrel fires & distant alley clanks
      addDrone([[58.5, 'sawtooth', -6], [119.2, 'triangle', 4]], 135, 0.095);
      timers.push(setInterval(() => {
        if (!ctx || ctx.state !== 'running' || ambVol <= 0.001 || Math.random() > 0.52) return;
        const dest = pannedOut();
        if (Math.random() < 0.65) {
          // Flickering neon ballast buzz-tick
          noise(dest, 'bandpass', 3200, 1800, 3.0, 0.06, 0.03, 0, 0.004);
          tone(dest, 'sawtooth', 120, 116, 0.11, 0.022, 0.01, 0.005);
        } else {
          // Distant metallic dumpster/pipe clank
          tone(dest, 'triangle', 340 + Math.random() * 180, 180, 0.22, 0.032, 0, 0.002);
        }
      }, 2100));
    } else if (ambMode === 'refinery') {
      // Sector 9 Refinery Grid: deep 60Hz HV transformer hum + pressurized steam vents & electrical arc crackles
      addDrone([[60.0, 'sawtooth', -2], [120.0, 'triangle', 3], [45.0, 'sine', 0]], 140, 0.125);
      timers.push(setInterval(() => {
        if (!ctx || ctx.state !== 'running' || ambVol <= 0.001 || Math.random() > 0.55) return;
        const dest = pannedOut();
        if (Math.random() < 0.55) {
          // Pressurized steam pipe relief hiss
          noise(dest, 'bandpass', 2600, 1200, 1.8, 0.55, 0.034, 0.12, 0.06);
        } else {
          // High-voltage transformer arc crackle
          noise(dest, 'highpass', 3600, 1400, 2.5, 0.09, 0.032, 0, 0.005);
          tone(dest, 'sawtooth', 180, 120, 0.14, 0.028, 0.01, 0.005);
        }
      }, 2600));
    } else {
      addDrone([[46.25, 'triangle', -3], [69.37, 'sine', 3]], 120, 0.11);
    }

    ambNodes = { out, stops, timers };
  }

  function setAmbience(mode, rain = true) {
    if (mode === ambMode && rain === ambRain && ambNodes) return;
    ambMode = mode;
    ambRain = !!rain;
    if (ctx) rebuildAmbience();
  }

  function outNode(pan = 0, punch = false, vol = 1.0) {
    const bus = (punch && driveBus) ? driveBus : sfxBus;
    let node = bus;
    if (vol < 0.99 || vol > 1.01) {
      const g = ctx.createGain();
      g.gain.value = Math.max(0.05, Math.min(1.3, vol));
      g.connect(node);
      node = g;
    }
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-0.85, Math.min(0.85, pan));
      p.connect(node);
      node = p;
    }
    return node;
  }

  // Try playing a Stable Audio 3 decoded sample pool; returns true if played, false to fall back
  function playSample(poolKey, o = {}) {
    const spec = SFX_POOLS[poolKey];
    if (!spec || !ctx) return false;
    const files = spec.files;
    let buf = null;
    const startIdx = (poolKey === 'blade' ? (bladeStep++ % files.length) : (poolStep++ % files.length));
    for (let k = 0; k < files.length; k++) {
      const fid = files[(startIdx + k) % files.length];
      const b = sampleCache.get(fid);
      if (b) { buf = b; break; }
      loadSample(fid);
    }
    if (!buf) return false;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    const jit = spec.jit || 0.05;
    const rate = (o.rate || 1.0) * (1 - jit + Math.random() * jit * 2);
    src.playbackRate.value = Math.max(0.65, Math.min(1.5, rate));

    const distVol = typeof o.vol === 'number' ? o.vol : 1.0;
    const gainVal = spec.gain * distVol;
    if (gainVal <= 0.01) return true;

    const dry = outNode(o.pan || 0, !!spec.punch, gainVal);
    src.connect(dry);

    if (reverbBus && spec.rev > 0.01) {
      const send = ctx.createGain();
      send.gain.value = spec.rev * gainVal;
      src.connect(send);
      send.connect(reverbBus);
    }

    if (spec.duck && distVol > 0.45) duck(spec.duck * distVol, 260);
    const dly = o.delay || 0;
    src.start(ctx.currentTime + dly);
    return true;
  }

  function tone(dest, type, f0, f1, dur, vol, delay = 0, atk = null) {
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(Math.max(20, f0), t);
    if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const a = atk !== null ? atk : Math.min(0.006, dur * 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + Math.max(0.001, a));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + dur + 0.025);
  }

  function noise(dest, filterType, freq0, freq1, q, dur, vol, delay = 0, atk = null) {
    if (!noiseBuf) return;
    const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.setValueAtTime(Math.max(40, freq0), t);
    if (freq1 && freq1 !== freq0) f.frequency.exponentialRampToValueAtTime(Math.max(40, freq1), t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    const a = atk !== null ? atk : Math.min(0.005, dur * 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + Math.max(0.001, a));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f);
    f.connect(g);
    g.connect(dest);
    s.start(t, Math.random() * 0.8);
    s.stop(t + dur + 0.025);
  }

  function whoosh(dest, freq0, freqPeak, freqEnd, q, dur, vol, delay = 0) {
    if (!noiseBuf) return;
    const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(Math.max(60, freq0), t);
    f.frequency.exponentialRampToValueAtTime(Math.max(60, freqPeak), t + dur * 0.28);
    f.frequency.exponentialRampToValueAtTime(Math.max(60, freqEnd), t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + dur * 0.26);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f);
    f.connect(g);
    g.connect(dest);
    s.start(t, Math.random() * 0.9);
    s.stop(t + dur + 0.03);
  }

  function metalRing(dest, baseFreq, dur, vol, delay = 0) {
    tone(dest, 'sine', baseFreq, baseFreq * 0.92, dur, vol, delay, 0.002);
    tone(dest, 'triangle', baseFreq * 1.48, baseFreq * 1.36, dur * 0.78, vol * 0.55, delay, 0.002);
    tone(dest, 'sine', baseFreq * 2.13, baseFreq * 1.98, dur * 0.55, vol * 0.35, delay, 0.001);
  }

  function throttle(key, minMs) {
    const now = performance.now();
    const prev = lastAt.get(key) || 0;
    if (now - prev < minMs) return true;
    lastAt.set(key, now);
    return false;
  }

  function play(kind, o = {}) {
    if (sfxVol <= 0.001 || !ctx) return;
    if (ctx.state === 'suspended') { ctx.resume().catch(() => {}); return; }
    if (ctx.state !== 'running') return;

    const minGap = {
      hit: 38, gun: 38, blade: 45, blunt: 45, deck: 45, scan: 45, wideband: 45,
      shotgun: 55, plasma: 55, arc_chain: 55, prop_break: 45,
      kill: 45, credits: 35, ui_click: 25, enemy_fire: 75, enemy_beep: 160, enemy_sniper: 180,
    }[kind] || 18;
    if (throttle(kind, minGap)) return;

    const vol = typeof o.vol === 'number' ? o.vol : 1.0;
    if (vol <= 0.02) return;

    // 1) Route compound/contextual events directly to their sample pool when available!
    if (kind === 'hit') {
      const pool = o.shield ? 'shield_clang'
        : o.crit ? 'hit_crit'
          : o.wt === 'blade' ? 'hit_blade'
            : (o.wt === 'gun') ? 'hit_gun'
              : 'hit_energy';
      const dly = o.wt === 'blade' ? 0.015 : 0;
      if (playSample(pool, { ...o, delay: dly })) return;
    } else if (kind === 'loot' && (o.rarity || 0) >= 2) {
      if (playSample('loot_rare', { ...o, rate: (o.rarity || 0) >= 3 ? 1.06 : 0.96 })) return;
    } else if (kind === 'enemy_fire') {
      const pool = o.sniper ? 'railslug' : o.hacker ? 'malware' : 'gun';
      if (playSample(pool, { ...o, vol: vol * 0.42, rate: o.sniper ? 0.92 : 0.86 })) return;
    } else if (kind === 'lan' && o.off) {
      // Short descending release tone when turning a reserved LAN off
      const d = outNode(o.pan || 0, false, vol);
      tone(d, 'triangle', 760, 420, 0.13, 0.16);
      tone(d, 'sine', 520, 310, 0.15, 0.12, 0.03);
      return;
    } else if (SFX_POOLS[kind]) {
      if (playSample(kind, o)) return;
    }

    // 2) Seamless procedural fallback (used for UI chimes, levelup, credits, or while a WAV loads)
    const dest = outNode(o.pan || 0, false, vol);
    const punch = outNode(o.pan || 0, true, vol);
    const j = 0.93 + Math.random() * 0.14;

    switch (kind) {
      case 'blade': {
        const comboPitch = [1.0, 1.12, 0.88][bladeStep++ % 3] * j;
        whoosh(punch, 1100 * comboPitch, 4400 * comboPitch, 520 * comboPitch, 1.9, 0.155, 0.48);
        whoosh(dest, 2600 * comboPitch, 6800 * comboPitch, 1600 * comboPitch, 3.6, 0.115, 0.24, 0.006);
        metalRing(dest, 2450 * comboPitch, 0.11, 0.11, 0.01);
        tone(punch, 'triangle', 310 * comboPitch, 86 * comboPitch, 0.11, 0.26, 0.004, 0.012);
        break;
      }

      case 'blunt':
      case 'grav_maul':
        whoosh(punch, 480 * j, 1600 * j, 220 * j, 1.4, 0.18, 0.52);
        tone(punch, 'sine', 165 * j, 36, 0.22, 0.62, 0, 0.003);
        break;

      case 'gun':
      case 'enemy_fire':
        noise(punch, 'highpass', 1800 * j, 620, 0.7, 0.065, kind === 'enemy_fire' ? 0.25 : 0.52, 0, 0.001);
        tone(punch, 'triangle', 260 * j, 42, 0.095, kind === 'enemy_fire' ? 0.28 : 0.56, 0, 0.001);
        tone(punch, 'sine', 135 * j, 36, 0.085, kind === 'enemy_fire' ? 0.22 : 0.42, 0, 0.001);
        noise(dest, 'bandpass', 1250 * j, 380, 1.0, 0.13, 0.24, 0.012);
        break;

      case 'deck':
      case 'arc_chain':
      case 'scan':
      case 'wideband':
        tone(punch, 'sawtooth', 980 * j, 290 * j, 0.11, 0.22, 0, 0.002);
        tone(dest, 'sine', 1780 * j, 640 * j, 0.10, 0.16, 0.008, 0.002);
        noise(dest, 'bandpass', 3600 * j, 1100 * j, 2.8, 0.08, 0.18, 0, 0.002);
        break;

      case 'plasma':
        tone(punch, 'sine', 240 * j, 58, 0.16, 0.48, 0, 0.002);
        tone(dest, 'sawtooth', 820 * j, 320 * j, 0.14, 0.22, 0.01, 0.004);
        break;

      case 'wave':
      case 'whirlwind':
      case 'execute':
        whoosh(punch, 900 * j, 4600 * j, 280, 1.5, 0.28, 0.62);
        whoosh(dest, 2400 * j, 6200 * j, 980, 3.2, 0.22, 0.30, 0.01);
        metalRing(dest, 1950 * j, 0.22, 0.18, 0.012);
        tone(punch, 'sawtooth', 320 * j, 64, 0.24, 0.38, 0, 0.004);
        tone(punch, 'sine', 150 * j, 38, 0.22, 0.42, 0, 0.004);
        break;

      case 'shuriken':
        for (let i = 0; i < 3; i++) {
          whoosh(dest, 2400 * j, 6400 * j, 1800, 3.0, 0.07, 0.24, i * 0.045);
          metalRing(dest, 3200 * j, 0.06, 0.10, i * 0.045);
        }
        break;

      case 'slam':
      case 'quarantine':
        tone(punch, 'sine', 150 * j, 24, 0.42, 0.72, 0, 0.002);
        tone(punch, 'triangle', 260 * j, 36, 0.30, 0.46, 0, 0.002);
        noise(punch, 'lowpass', 1400, 140, 0.85, 0.36, 0.56, 0, 0.002);
        metalRing(dest, 820 * j, 0.24, 0.14, 0.01);
        break;

      case 'blink':
        whoosh(punch, 1600 * j, 5400 * j, 1200, 2.2, 0.13, 0.36);
        tone(dest, 'sine', 380 * j, 1480 * j, 0.13, 0.22, 0, 0.003);
        metalRing(dest, 2800 * j, 0.10, 0.09, 0.01);
        break;

      case 'circuit':
      case 'malware':
      case 'tempest':
        tone(punch, 'square', 1180 * j, 360 * j, 0.14, 0.22, 0, 0.002);
        tone(punch, 'sawtooth', 1760 * j, 480 * j, 0.16, 0.18, 0.015, 0.002);
        noise(punch, 'bandpass', 3800, 1200, 2.6, 0.14, 0.28, 0, 0.002);
        tone(punch, 'sine', 180 * j, 58, 0.11, 0.26, 0, 0.002);
        break;

      case 'crash':
      case 'blackwall':
      case 'emppurge':
      case 'arcade_bomb':
        tone(punch, 'sine', 130, 24, 0.52, 0.68, 0, 0.002);
        tone(punch, 'sawtooth', 290, 38, 0.42, 0.38, 0, 0.002);
        noise(punch, 'bandpass', 1600, 200, 1.2, 0.34, 0.42, 0, 0.003);
        break;

      case 'ghost':
      case 'bullettime':
        noise(dest, 'bandpass', 3200, 520, 2.4, 0.28, 0.26);
        tone(punch, 'sine', 240 * j, 48 * j, 0.36, 0.42);
        break;

      case 'scatter':
      case 'shotgun':
        tone(punch, 'sine', 165 * j, 32, 0.20, 0.68, 0, 0.001);
        tone(punch, 'triangle', 240 * j, 42, 0.17, 0.48, 0, 0.001);
        noise(punch, 'lowpass', 3200, 320, 0.7, 0.21, 0.62, 0, 0.001);
        noise(dest, 'highpass', 2100, 850, 0.8, 0.12, 0.34, 0.004, 0.001);
        break;

      case 'missiles':
        for (let i = 0; i < 4; i++) {
          whoosh(dest, 900 * j, 2800 * j, 600, 2.0, 0.12, 0.28, i * 0.055);
          tone(punch, 'triangle', 220 * j, 75, 0.09, 0.25, i * 0.055);
        }
        break;

      case 'frag_throw':
        whoosh(dest, 800 * j, 2200 * j, 900, 2.0, 0.09, 0.22);
        tone(dest, 'triangle', 680 * j, 960 * j, 0.07, 0.15);
        break;

      case 'frag':
      case 'napalm':
      case 'explode':
      case 'spawner_break':
        tone(punch, 'sine', 135 * j, 22, 0.56, 0.78, 0, 0.002);
        tone(punch, 'sawtooth', 98 * j, 24, 0.42, 0.42, 0, 0.002);
        noise(punch, 'lowpass', 1800, 110, 0.7, 0.50, 0.68, 0, 0.002);
        noise(dest, 'bandpass', 2400, 420, 1.1, 0.26, 0.32, 0.03);
        break;

      case 'roll':
        whoosh(dest, 500, 1400, 320, 1.2, 0.15, 0.28);
        tone(dest, 'triangle', 1200, 1580, 0.045, 0.12, 0.09);
        break;

      case 'lan':
        tone(dest, 'sine', 520, 780, 0.16, 0.2);
        tone(dest, 'triangle', 780, 1170, 0.22, 0.18, 0.045);
        tone(dest, 'sine', 1040, 1560, 0.26, 0.15, 0.09);
        break;

      case 'heal':
      case 'virusscan':
      case 'turret':
        tone(dest, 'sine', 440, 880, 0.18, 0.2);
        tone(dest, 'triangle', 660, 990, 0.22, 0.16, 0.055);
        break;

      case 'ice':
      case 'lockdown':
        noise(punch, 'highpass', 3000, 1100, 1.3, 0.18, 0.28, 0, 0.002);
        metalRing(dest, 1650 * j, 0.26, 0.20, 0);
        tone(punch, 'sine', 160, 44, 0.20, 0.36, 0, 0.003);
        break;

      case 'rail':
      case 'railslug':
      case 'orbital':
        tone(punch, 'sine', 190 * j, 34, 0.24, 0.62, 0, 0.001);
        tone(punch, 'sawtooth', 1480 * j, 150, 0.22, 0.38, 0, 0.001);
        noise(punch, 'bandpass', 2600, 520, 1.6, 0.19, 0.42, 0, 0.001);
        break;

      case 'squad_broken':
        metalRing(punch, 1180, 0.35, 0.32, 0);
        tone(punch, 'sawtooth', 146.8, 110, 0.42, 0.36, 0.02);
        tone(dest, 'triangle', 293.6, 220, 0.38, 0.24, 0.03);
        break;

      case 'shield_break':
        metalRing(punch, 1800, 0.28, 0.26, 0);
        tone(dest, 'sawtooth', 620, 110, 0.32, 0.22, 0.02);
        break;

      case 'enemy_sniper':
        tone(dest, 'sine', 420, 1780, 0.42, 0.18, 0, 0.02);
        break;

      case 'enemy_beep':
        tone(dest, 'square', 1280, 1340, 0.05, 0.12, 0);
        tone(dest, 'square', 1480, 1540, 0.05, 0.14, 0.08);
        tone(dest, 'square', 1760, 1840, 0.06, 0.16, 0.16);
        break;

      case 'arcade_overdrive':
        [440, 554.4, 659.3, 880, 1108.7].forEach((f, i) => tone(dest, 'sawtooth', f, f * 1.04, 0.25, 0.14, i * 0.04));
        break;

      case 'arcade_combo': {
        const mult = Math.max(2, Math.min(8, o.mult || 2));
        const base = 440 * Math.pow(1.08, mult - 2);
        tone(dest, 'triangle', base, base * 1.25, 0.14, 0.16);
        tone(dest, 'sine', base * 1.5, base * 1.52, 0.18, 0.12, 0.04);
        break;
      }

      case 'royale_siren':
        tone(punch, 'sawtooth', 180, 260, 0.75, 0.28, 0, 0.1);
        tone(punch, 'sawtooth', 260, 160, 0.75, 0.26, 0.72, 0.05);
        break;

      case 'hit': {
        const crit = !!o.crit;
        const blade = o.wt === 'blade';
        const gun = o.wt === 'gun';
        const shield = !!o.shield;
        const dly = blade ? 0.016 : 0;
        if (shield) {
          metalRing(punch, 960 * j, 0.20, 0.34, dly);
          noise(punch, 'bandpass', 3200 * j, 1100, 2.2, 0.07, 0.36, dly, 0.001);
          tone(punch, 'triangle', 220 * j, 65, 0.08, 0.38, dly, 0.001);
          break;
        }
        tone(punch, 'sine', (crit ? 200 : blade ? 175 : 155) * j, crit ? 34 : 42, crit ? 0.13 : 0.095, crit ? 0.70 : 0.52, dly, 0.001);
        noise(punch, 'bandpass', (crit ? 2600 : blade ? 1900 : 1450) * j, 320, 1.0, crit ? 0.105 : 0.072, crit ? 0.56 : 0.40, dly, 0.001);
        if (blade) {
          noise(punch, 'highpass', 3400 * j, 1100 * j, 1.6, 0.085, crit ? 0.44 : 0.32, dly + 0.004, 0.001);
          metalRing(dest, (crit ? 2150 : 1850) * j, crit ? 0.17 : 0.10, crit ? 0.22 : 0.13, dly + 0.003);
        } else if (gun) {
          tone(punch, 'triangle', 320 * j, 68, 0.065, 0.36, dly, 0.001);
          noise(dest, 'highpass', 2200 * j, 700, 1.2, 0.055, 0.26, dly, 0.001);
        } else {
          tone(punch, 'sawtooth', 420 * j, 95, 0.08, 0.26, dly, 0.001);
        }
        if (crit) {
          tone(punch, 'sawtooth', 260 * j, 52, 0.12, 0.34, dly, 0.001);
          metalRing(dest, 1480 * j, 0.22, 0.24, dly + 0.004);
        }
        break;
      }

      case 'kill': {
        const big = o.boss || o.elite;
        tone(punch, 'sine', (big ? 145 : 165) * j, 32, big ? 0.30 : 0.16, big ? 0.64 : 0.44, 0, 0.002);
        tone(punch, 'sawtooth', (big ? 280 : 340) * j, 48, big ? 0.28 : 0.15, big ? 0.34 : 0.22, 0, 0.002);
        noise(punch, 'bandpass', 1800, 240, 1.2, big ? 0.26 : 0.14, big ? 0.42 : 0.28, 0, 0.002);
        if (o.elite) metalRing(dest, 880 * j, 0.26, 0.20, 0.03);
        break;
      }

      case 'boss_kill':
        tone(punch, 'sine', 110, 22, 0.85, 0.78, 0, 0.003);
        noise(punch, 'lowpass', 1800, 110, 0.7, 0.70, 0.56, 0, 0.003);
        [261.6, 329.6, 392.0, 523.3, 659.3].forEach((f, i) => {
          tone(dest, 'triangle', f, f * 1.01, 0.50, 0.20, 0.08 + i * 0.07);
        });
        break;

      case 'hurt':
        tone(punch, 'sine', 140 * j, 36, 0.16, 0.56, 0, 0.001);
        tone(punch, 'sawtooth', 165 * j, 48, 0.15, 0.38, 0, 0.001);
        noise(punch, 'lowpass', 920, 160, 1.0, 0.14, 0.40, 0, 0.001);
        break;

      case 'block':
        metalRing(punch, 1080 * j, 0.22, 0.34, 0);
        tone(punch, 'triangle', 260 * j, 80, 0.08, 0.32, 0, 0.001);
        noise(dest, 'highpass', 2800, 1200, 1.8, 0.06, 0.24, 0, 0.001);
        break;

      case 'dodge':
        whoosh(dest, 1200, 3800, 900, 1.6, 0.11, 0.22);
        tone(dest, 'sine', 520, 1040, 0.08, 0.12);
        break;

      case 'stim':
        noise(dest, 'highpass', 2400, 5000, 1.5, 0.16, 0.18);
        tone(dest, 'sine', 440, 660, 0.18, 0.18, 0.04);
        tone(dest, 'sine', 660, 880, 0.22, 0.18, 0.12);
        break;

      case 'prop_break':
        noise(punch, 'bandpass', 2100 * j, 280, 1.0, 0.15, 0.36, 0, 0.001);
        tone(punch, 'triangle', 240 * j, 58, 0.11, 0.32, 0, 0.001);
        noise(dest, 'highpass', 2600 * j, 900, 1.4, 0.10, 0.18, 0.02);
        break;

      case 'credits':
        tone(dest, 'sine', 1380 * j, 1420 * j, 0.06, 0.1);
        tone(dest, 'sine', 1860 * j, 1920 * j, 0.08, 0.1, 0.045);
        break;

      case 'pickup_stim':
        tone(dest, 'sine', 587, 880, 0.12, 0.14);
        break;

      case 'loot': {
        const r = o.rarity || 0;
        const notes = r >= 3 ? [523.3, 659.3, 784.0, 1046.5]
          : r === 2 ? [523.3, 659.3, 784.0]
            : r === 1 ? [523.3, 659.3]
              : [660];
        notes.forEach((f, i) => tone(dest, 'triangle', f, f * 1.005, 0.18 + r * 0.06, 0.14, i * 0.055));
        break;
      }

      case 'cache':
        [392, 523.3, 659.3, 784].forEach((f, i) => tone(dest, 'triangle', f, f, 0.22, 0.15, i * 0.05));
        break;

      case 'levelup':
        [392, 493.9, 587.3, 784, 987.8].forEach((f, i) => {
          tone(dest, 'triangle', f, f * 1.004, 0.36, 0.16, i * 0.065);
          tone(dest, 'sine', f * 2, f * 2, 0.25, 0.06, i * 0.065);
        });
        break;

      case 'downed':
        tone(dest, 'sawtooth', 420, 220, 0.22, 0.22, 0);
        tone(dest, 'sawtooth', 260, 110, 0.32, 0.24, 0.18);
        break;

      case 'revive':
        [440, 554.4, 659.3, 880].forEach((f, i) => tone(dest, 'sine', f, f * 1.01, 0.26, 0.16, i * 0.05));
        break;

      case 'death':
        tone(dest, 'sawtooth', 240, 52, 0.75, 0.28);
        tone(dest, 'sine', 120, 32, 0.85, 0.32);
        break;

      case 'warp':
        tone(dest, 'sine', 300, 1100, 0.14, 0.13);
        break;

      case 'descend':
        tone(dest, 'sine', 160, 62, 0.45, 0.22);
        tone(dest, 'triangle', 523.3, 659.3, 0.22, 0.12, 0.08);
        break;

      case 'ui_click':
        tone(dest, 'triangle', 920 * j, 620 * j, 0.035, 0.08);
        break;

      case 'ui_equip':
        tone(dest, 'triangle', 480, 740, 0.06, 0.12);
        tone(dest, 'sine', 960, 1120, 0.05, 0.08, 0.03);
        break;

      case 'ui_buy':
        tone(dest, 'sine', 784, 1046.5, 0.09, 0.12);
        tone(dest, 'sine', 1046.5, 1318.5, 0.12, 0.12, 0.05);
        break;

      case 'ui_err':
        tone(dest, 'square', 180, 140, 0.07, 0.1);
        tone(dest, 'square', 150, 115, 0.09, 0.1, 0.075);
        break;
    }
  }

  return {
    unlock,
    play,
    setVolumes,
    setAmbience,
    setMusic,
    currentTrack: () => (activeMusic ? activeMusic.id : wantedTrack),
    isMusicPlaying: () => !!(activeMusic && !activeMusic.el.paused && musicVol > 0.001),
    isRunning: () => !!(ctx && ctx.state === 'running'),
    loadedSamples: () => sampleCache.size,
    totalSamples: ALL_SFX_FILES.length,
  };
}
