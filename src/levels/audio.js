// Procedural Web Audio sound & ambience engine for SHAPE//DESCENT.
// Synthesizes cyberpunk weapons, class skills, hits, explosions, loot chimes,
// co-op downed/revive cues, UI clicks, and atmospheric hub rain / subterranean hum.
// Zero external audio files; voice-throttled and dynamics-compressed for 4P co-op.

export const MUSIC_TRACKS = {
  hub:      'assets/music/Neon Hub.mp3',
  drains:   'assets/music/Drowned Undercity.mp3',
  market:   'assets/music/Lantern Bazaar.mp3',
  vault:    'assets/music/The Data Crypt.mp3',
  foundry:  'assets/music/Chrome Foundry.mp3',
  arcology: 'assets/music/Arcology Atrium.mp3',
  chapel:   'assets/music/Chapel of the Signal.mp3',
};

export function createAudio() {
  let ctx = null;
  let master = null;
  let sfxBus = null;
  let driveBus = null;
  let ambBus = null;
  let noiseBuf = null;
  let bladeStep = 0;
  let sfxVol = 0.75;
  let ambVol = 0.35;
  let musicVol = 0.55;
  let ambMode = 'off'; // off | hub | level
  let ambRain = true;
  let ambNodes = null;
  const lastAt = new Map();

  // Crossfading HTML5 Audio music player (one active + one fading out)
  let wantedTrack = null;
  let activeMusic = null; // { id, el, level }
  let fadingMusic = [];   // [{ el, level }]
  let fadeRaf = 0;
  let fadeLast = 0;

  function effectiveAmbVol() {
    const musicActive = !!(activeMusic && !activeMusic.el.paused && musicVol > 0.001);
    return musicActive ? ambVol * 0.32 : ambVol;
  }

  function applyMusicVolumes() {
    if (activeMusic) activeMusic.el.volume = Math.max(0, Math.min(1, activeMusic.level * musicVol));
    for (const f of fadingMusic) f.el.volume = Math.max(0, Math.min(1, f.level * musicVol));
    if (ctx && ambBus) ambBus.gain.setTargetAtTime(effectiveAmbVol(), ctx.currentTime, 0.12);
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
    // Keep playing seamlessly if already on the same zone theme!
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
        curve[i] = Math.tanh(x * 2.6) / Math.tanh(2.6);
      }
      driveBus.curve = curve;
      driveBus.oversample = '2x';
      const driveOut = ctx.createGain();
      driveOut.gain.value = 0.92;
      driveBus.connect(driveOut);
      driveOut.connect(sfxBus);

      ambBus = ctx.createGain();
      ambBus.gain.value = ambVol;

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
      if (ambNodes.rainTimer) clearInterval(ambNodes.rainTimer);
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

    const stops = [];
    let rainTimer = 0;

    if (ambMode === 'hub') {
      // Main menu & Neon Hub: NO static noise hiss or sawtooth buzz — gentle rain patter only!
      if (ambRain && noiseBuf) {
        rainTimer = setInterval(() => {
          if (!ctx || ctx.state !== 'running' || ambVol <= 0.001) return;
          // 2-3 soft randomized raindrop patters per tick (soft low-mid water taps, zero white-noise static)
          const drops = 2 + (Math.random() < 0.5 ? 1 : 0);
          for (let i = 0; i < drops; i++) {
            const delay = Math.random() * 0.14;
            const dt = ctx.currentTime + delay;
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
            s.connect(bp);
            bp.connect(g);
            if (ctx.createStereoPanner) {
              const pan = ctx.createStereoPanner();
              pan.pan.value = (Math.random() - 0.5) * 1.3;
              g.connect(pan);
              pan.connect(out);
            } else {
              g.connect(out);
            }
            s.start(dt, Math.random() * 1.5, 0.06);
          }
        }, 140);
      }
    } else {
      // Subterranean depths: soft clean sub-hum (sine/triangle only, no harsh buzz)
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 120;
      lpf.Q.value = 1.0;
      const droneGain = ctx.createGain();
      droneGain.gain.value = 0.12;
      lpf.connect(droneGain);
      droneGain.connect(out);
      for (const [mult, type, det] of [[1, 'triangle', -3], [1.5, 'sine', 3]]) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = 46.25 * mult;
        o.detune.value = det;
        o.connect(lpf);
        o.start(t);
        stops.push(o);
      }
    }

    ambNodes = { out, stops, rainTimer };
  }

  function setAmbience(mode, rain = true) {
    if (mode === ambMode && rain === ambRain && ambNodes) return;
    ambMode = mode;
    ambRain = !!rain;
    if (ctx) rebuildAmbience();
  }

  // Output destination with optional stereo pan (-1..1) and optional soft-clip punch bus
  function outNode(pan = 0, punch = false) {
    const bus = (punch && driveBus) ? driveBus : sfxBus;
    if (!pan || !ctx.createStereoPanner) return bus;
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-0.85, Math.min(0.85, pan));
    p.connect(bus);
    return p;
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

  // Swept whoosh with peaked mid-arc swell (for katana / melee blade swings)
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

  // Metallic harmonic ring (katana edge shimmer, armor clangs, crits)
  function metalRing(dest, baseFreq, dur, vol, delay = 0) {
    // Inharmonic steel partials (1.0, 1.48, 2.13)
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
      hit: 38, gun: 35, blade: 45, deck: 45, prop_break: 45,
      kill: 45, credits: 35, ui_click: 25,
    }[kind] || 15;
    if (throttle(kind, minGap)) return;

    const dest = outNode(o.pan || 0, false);
    const punch = outNode(o.pan || 0, true);
    const j = 0.93 + Math.random() * 0.14; // organic pitch variation

    switch (kind) {
      case 'blade': {
        // Cyber-katana swing: alternating combo pitch + razor air-cut whoosh + steel "shing" shimmer + heavy wrist body
        const comboPitch = [1.0, 1.12, 0.88][bladeStep++ % 3] * j;
        // 1) Sharp blade air-slice whoosh (swells rapidly to apex then whips down)
        whoosh(punch, 1100 * comboPitch, 4400 * comboPitch, 520 * comboPitch, 1.9, 0.155, 0.48);
        // 2) High razor-edge whistling air cut
        whoosh(dest, 2600 * comboPitch, 6800 * comboPitch, 1600 * comboPitch, 3.6, 0.115, 0.24, 0.006);
        // 3) Metallic katana steel harmonic shimmer ("shing")
        metalRing(dest, 2450 * comboPitch, 0.11, 0.11, 0.01);
        // 4) Low-mid kinetic swing weight (displacement body)
        tone(punch, 'triangle', 310 * comboPitch, 86 * comboPitch, 0.11, 0.26, 0.004, 0.012);
        break;
      }

      case 'gun':
        // Punchy cyberpunk ballistic crack: 2ms transient snap + saturated barrel kick + high muzzle bark
        noise(punch, 'highpass', 1800 * j, 620, 0.7, 0.065, 0.52, 0, 0.001);
        tone(punch, 'triangle', 260 * j, 42, 0.095, 0.56, 0, 0.001);
        tone(punch, 'sine', 135 * j, 36, 0.085, 0.42, 0, 0.001);
        noise(dest, 'bandpass', 1250 * j, 380, 1.0, 0.13, 0.26, 0.012);
        break;

      case 'deck':
        tone(punch, 'sawtooth', 980 * j, 290 * j, 0.11, 0.22, 0, 0.002);
        tone(dest, 'sine', 1780 * j, 640 * j, 0.10, 0.16, 0.008, 0.002);
        noise(dest, 'bandpass', 3600 * j, 1100 * j, 2.8, 0.08, 0.18, 0, 0.002);
        break;

      case 'wave': // Rending Wave / Whirlwind / Execute — massive heavy cyber-blade energy cleave
        whoosh(punch, 900 * j, 4600 * j, 280, 1.5, 0.28, 0.62);
        whoosh(dest, 2400 * j, 6200 * j, 980, 3.2, 0.22, 0.30, 0.01);
        metalRing(dest, 1950 * j, 0.22, 0.18, 0.012);
        tone(punch, 'sawtooth', 320 * j, 64, 0.24, 0.38, 0, 0.004);
        tone(punch, 'sine', 150 * j, 38, 0.22, 0.42, 0, 0.004);
        break;

      case 'slam': // Seismic Slam — deep chest-rattling shockwave drop + concrete shatter
        tone(punch, 'sine', 150 * j, 24, 0.42, 0.72, 0, 0.002);
        tone(punch, 'triangle', 260 * j, 36, 0.30, 0.46, 0, 0.002);
        noise(punch, 'lowpass', 1400, 140, 0.85, 0.36, 0.56, 0, 0.002);
        noise(dest, 'bandpass', 2400, 520, 1.4, 0.18, 0.26, 0.015);
        metalRing(dest, 820 * j, 0.24, 0.14, 0.01);
        break;

      case 'blink': // Blink Step — sharp blade-dash zip
        whoosh(punch, 1600 * j, 5400 * j, 1200, 2.2, 0.13, 0.36);
        tone(dest, 'sine', 380 * j, 1480 * j, 0.13, 0.22, 0, 0.003);
        metalRing(dest, 2800 * j, 0.10, 0.09, 0.01);
        break;

      case 'circuit': // Short Circuit
        tone(punch, 'square', 1180 * j, 360 * j, 0.14, 0.22, 0, 0.002);
        tone(punch, 'sawtooth', 1760 * j, 480 * j, 0.16, 0.18, 0.015, 0.002);
        noise(punch, 'bandpass', 3800, 1200, 2.6, 0.14, 0.28, 0, 0.002);
        tone(punch, 'sine', 180 * j, 58, 0.11, 0.26, 0, 0.002);
        break;

      case 'crash': // System Crash
        tone(punch, 'sine', 130, 28, 0.42, 0.62, 0, 0.002);
        tone(punch, 'sawtooth', 290, 42, 0.36, 0.36, 0, 0.002);
        tone(dest, 'square', 920, 210, 0.11, 0.16, 0.02);
        tone(dest, 'square', 660, 130, 0.13, 0.16, 0.08);
        noise(punch, 'bandpass', 1600, 220, 1.2, 0.30, 0.36, 0, 0.003);
        break;

      case 'ghost': // Ghost Protocol
        noise(dest, 'bandpass', 3200, 820, 2.4, 0.24, 0.26);
        tone(dest, 'sine', 760 * j, 340 * j, 0.22, 0.18);
        break;

      case 'scatter': // Scattershot — booming shotgun blast
        tone(punch, 'sine', 165 * j, 32, 0.20, 0.68, 0, 0.001);
        tone(punch, 'triangle', 240 * j, 42, 0.17, 0.48, 0, 0.001);
        noise(punch, 'lowpass', 3200, 320, 0.7, 0.21, 0.62, 0, 0.001);
        noise(dest, 'highpass', 2100, 850, 0.8, 0.12, 0.34, 0.004, 0.001);
        break;

      case 'frag_throw':
        whoosh(dest, 800 * j, 2200 * j, 900, 2.0, 0.09, 0.22);
        tone(dest, 'triangle', 680 * j, 960 * j, 0.07, 0.15);
        break;

      case 'frag':
      case 'explode':
        tone(punch, 'sine', 135 * j, 22, 0.56, 0.78, 0, 0.002);
        tone(punch, 'sawtooth', 98 * j, 24, 0.42, 0.42, 0, 0.002);
        noise(punch, 'lowpass', 1800, 110, 0.7, 0.50, 0.68, 0, 0.002);
        noise(dest, 'bandpass', 2400, 420, 1.1, 0.26, 0.32, 0.03);
        break;

      case 'roll':
        whoosh(dest, 500, 1400, 320, 1.2, 0.15, 0.28);
        tone(dest, 'triangle', 1200, 1580, 0.045, 0.12, 0.09);
        break;

      case 'lan': // Squad LAN packet telemetry chord
        tone(dest, 'sine', 520, 780, 0.16, 0.2);
        tone(dest, 'triangle', 780, 1170, 0.22, 0.18, 0.045);
        tone(dest, 'sine', 1040, 1560, 0.26, 0.15, 0.09);
        break;

      case 'heal': // NetSec nanite patch / virus scan pulse
        tone(dest, 'sine', 440, 880, 0.18, 0.2);
        tone(dest, 'triangle', 660, 990, 0.22, 0.16, 0.055);
        break;

      case 'ice': // Cryo Lockdown / Stasis
        noise(punch, 'highpass', 3000, 1100, 1.3, 0.18, 0.28, 0, 0.002);
        metalRing(dest, 1650 * j, 0.26, 0.20, 0);
        tone(punch, 'sine', 160, 44, 0.20, 0.36, 0, 0.003);
        break;

      case 'rail': // Rail Slug / Target Painter / Orbital Ping
        tone(punch, 'sine', 190 * j, 34, 0.24, 0.62, 0, 0.001);
        tone(punch, 'sawtooth', 1480 * j, 150, 0.22, 0.38, 0, 0.001);
        noise(punch, 'bandpass', 2600, 520, 1.6, 0.19, 0.42, 0, 0.001);
        break;

      case 'hit': {
        const crit = !!o.crit;
        const blade = o.wt === 'blade';
        const gun = o.wt === 'gun';
        const shield = !!o.shield;
        // Slight 16ms offset on blade impacts so swing whoosh leads straight into visceral cleave!
        const dly = blade ? 0.016 : 0;
        if (shield) {
          // Hard metallic riot-shield deflection clang
          metalRing(punch, 960 * j, 0.20, 0.34, dly);
          noise(punch, 'bandpass', 3200 * j, 1100, 2.2, 0.07, 0.36, dly, 0.001);
          tone(punch, 'triangle', 220 * j, 65, 0.08, 0.38, dly, 0.001);
          break;
        }
        // 1) Heavy chest-thump low-end impact kick (felt in the gut!)
        tone(punch, 'sine', (crit ? 200 : blade ? 175 : 155) * j, crit ? 34 : 42, crit ? 0.13 : 0.095, crit ? 0.70 : 0.52, dly, 0.001);
        // 2) Instant 1ms transient smack / crunch
        noise(punch, 'bandpass', (crit ? 2600 : blade ? 1900 : 1450) * j, 320, 1.0, crit ? 0.105 : 0.072, crit ? 0.56 : 0.40, dly, 0.001);
        // 3) Weapon-tailored impact bite
        if (blade) {
          // Razor blade cleave into flesh/chrome + metallic steel bite
          noise(punch, 'highpass', 3400 * j, 1100 * j, 1.6, 0.085, crit ? 0.44 : 0.32, dly + 0.004, 0.001);
          metalRing(dest, (crit ? 2150 : 1850) * j, crit ? 0.17 : 0.10, crit ? 0.22 : 0.13, dly + 0.003);
        } else if (gun) {
          // Crisp ballistic armor thwack
          tone(punch, 'triangle', 320 * j, 68, 0.065, 0.36, dly, 0.001);
          noise(dest, 'highpass', 2200 * j, 700, 1.2, 0.055, 0.26, dly, 0.001);
        } else {
          // Cybernetic plasma/skill impact snap
          tone(punch, 'sawtooth', 420 * j, 95, 0.08, 0.26, dly, 0.001);
        }
        // 4) Critical hit harmonic ring & extra crunch
        if (crit) {
          tone(punch, 'sawtooth', 260 * j, 52, 0.12, 0.34, dly, 0.001);
          metalRing(dest, 1480 * j, 0.22, 0.24, dly + 0.004);
        }
        break;
      }

      case 'kill': {
        const big = o.boss || o.elite;
        // Weighty enemy finish: sub-drop + crunch pop + cyber shutdown burst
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
  };
}
