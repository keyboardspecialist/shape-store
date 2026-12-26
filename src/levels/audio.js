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
  let ambBus = null;
  let noiseBuf = null;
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
      comp.threshold.value = -12;
      comp.knee.value = 18;
      comp.ratio.value = 6;
      comp.attack.value = 0.004;
      comp.release.value = 0.14;

      master = ctx.createGain();
      master.gain.value = 0.9;

      sfxBus = ctx.createGain();
      sfxBus.gain.value = sfxVol;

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

  // Output destination with optional stereo pan (-1..1)
  function outNode(pan = 0) {
    if (!pan || !ctx.createStereoPanner) return sfxBus;
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-0.85, Math.min(0.85, pan));
    p.connect(sfxBus);
    return p;
  }

  function tone(dest, type, f0, f1, dur, vol, delay = 0) {
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(Math.max(20, f0), t);
    if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + Math.min(0.012, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  function noise(dest, filterType, freq0, freq1, q, dur, vol, delay = 0) {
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
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + Math.min(0.008, dur * 0.15));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f);
    f.connect(g);
    g.connect(dest);
    s.start(t, Math.random() * 0.8);
    s.stop(t + dur + 0.02);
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

    const dest = outNode(o.pan || 0);
    const j = 0.94 + Math.random() * 0.12; // subtle organic pitch variation

    switch (kind) {
      case 'blade':
        noise(dest, 'bandpass', 2400 * j, 620 * j, 2.2, 0.12, 0.22);
        tone(dest, 'triangle', 520 * j, 170 * j, 0.1, 0.12);
        tone(dest, 'sine', 1600 * j, 900 * j, 0.06, 0.05);
        break;

      case 'gun':
        tone(dest, 'triangle', 190 * j, 48, 0.08, 0.3);
        noise(dest, 'highpass', 1400 * j, 520, 0.8, 0.09, 0.26);
        tone(dest, 'square', 680 * j, 120, 0.04, 0.08);
        break;

      case 'deck':
        tone(dest, 'sawtooth', 920 * j, 340 * j, 0.11, 0.12);
        tone(dest, 'sine', 1640 * j, 680 * j, 0.09, 0.1, 0.01);
        break;

      case 'wave': // Rending Wave
        noise(dest, 'bandpass', 1900 * j, 360, 1.8, 0.24, 0.26);
        tone(dest, 'sawtooth', 380 * j, 110, 0.22, 0.2);
        tone(dest, 'sine', 760 * j, 220, 0.2, 0.14);
        break;

      case 'slam': // Seismic Slam
        tone(dest, 'sine', 125 * j, 32, 0.36, 0.45);
        tone(dest, 'triangle', 220 * j, 42, 0.26, 0.25);
        noise(dest, 'lowpass', 900, 160, 0.9, 0.32, 0.3);
        break;

      case 'blink': // Blink Step
        tone(dest, 'sine', 340 * j, 1280 * j, 0.14, 0.16);
        noise(dest, 'highpass', 2200, 4800, 1.2, 0.11, 0.15);
        break;

      case 'circuit': // Short Circuit
        tone(dest, 'square', 1120 * j, 420 * j, 0.13, 0.13);
        tone(dest, 'sawtooth', 1680 * j, 540 * j, 0.15, 0.11, 0.02);
        noise(dest, 'bandpass', 3400, 1400, 3.0, 0.12, 0.14);
        break;

      case 'crash': // System Crash
        tone(dest, 'sawtooth', 260, 48, 0.34, 0.24);
        tone(dest, 'square', 840, 210, 0.1, 0.11, 0.02);
        tone(dest, 'square', 620, 140, 0.12, 0.1, 0.08);
        noise(dest, 'bandpass', 1200, 260, 1.4, 0.25, 0.18);
        break;

      case 'ghost': // Ghost Protocol
        noise(dest, 'bandpass', 3000, 900, 2.5, 0.22, 0.18);
        tone(dest, 'sine', 720 * j, 360 * j, 0.2, 0.12);
        break;

      case 'scatter': // Scattershot
        tone(dest, 'triangle', 150 * j, 38, 0.16, 0.38);
        noise(dest, 'lowpass', 2600, 380, 0.7, 0.18, 0.34);
        noise(dest, 'highpass', 1800, 900, 0.8, 0.11, 0.22);
        break;

      case 'frag_throw':
        tone(dest, 'triangle', 680 * j, 920 * j, 0.07, 0.12);
        noise(dest, 'bandpass', 2400, 1200, 2, 0.06, 0.08);
        break;

      case 'frag':
      case 'explode':
        tone(dest, 'sine', 110 * j, 26, 0.48, 0.5);
        tone(dest, 'sawtooth', 85 * j, 28, 0.36, 0.24);
        noise(dest, 'lowpass', 1300, 120, 0.75, 0.45, 0.42);
        noise(dest, 'bandpass', 1800, 420, 1.2, 0.22, 0.18, 0.04);
        break;

      case 'roll':
        noise(dest, 'bandpass', 900, 350, 1.2, 0.14, 0.18);
        tone(dest, 'triangle', 1200, 1500, 0.04, 0.08, 0.09);
        break;

      case 'lan': // Squad LAN packet telemetry chord
        tone(dest, 'sine', 520, 780, 0.15, 0.16);
        tone(dest, 'triangle', 780, 1170, 0.2, 0.14, 0.05);
        tone(dest, 'sine', 1040, 1560, 0.25, 0.11, 0.1);
        break;

      case 'heal': // NetSec nanite patch / virus scan pulse
        tone(dest, 'sine', 440, 880, 0.18, 0.16);
        tone(dest, 'triangle', 660, 990, 0.2, 0.12, 0.06);
        break;

      case 'ice': // Cryo Lockdown / Stasis
        noise(dest, 'highpass', 2800, 1200, 1.4, 0.16, 0.16);
        tone(dest, 'sine', 1400, 520, 0.22, 0.18);
        break;

      case 'rail': // Rail Slug / Target Painter / Orbital Ping
        tone(dest, 'sawtooth', 1200, 180, 0.2, 0.22);
        noise(dest, 'bandpass', 1800, 600, 2.0, 0.16, 0.2);
        break;

      case 'hit': {
        const crit = !!o.crit;
        tone(dest, 'triangle', (crit ? 320 : 180) * j, 62, 0.07, crit ? 0.24 : 0.17);
        noise(dest, 'bandpass', crit ? 2200 : 1100, 380, 1.4, 0.06, crit ? 0.18 : 0.12);
        if (crit) tone(dest, 'sine', 1320 * j, 1760 * j, 0.09, 0.14);
        break;
      }

      case 'kill': {
        const big = o.boss || o.elite;
        tone(dest, 'sawtooth', (big ? 280 : 380) * j, 58, big ? 0.28 : 0.15, big ? 0.24 : 0.14);
        noise(dest, 'bandpass', 1500, 280, 1.4, big ? 0.24 : 0.12, big ? 0.2 : 0.11);
        if (o.elite) tone(dest, 'triangle', 660, 990, 0.18, 0.14, 0.05);
        break;
      }

      case 'boss_kill':
        tone(dest, 'sine', 95, 28, 0.7, 0.5);
        noise(dest, 'lowpass', 1400, 140, 0.7, 0.6, 0.35);
        [261.6, 329.6, 392.0, 523.3, 659.3].forEach((f, i) => {
          tone(dest, 'triangle', f, f * 1.01, 0.45, 0.16, 0.08 + i * 0.07);
        });
        break;

      case 'hurt':
        tone(dest, 'sawtooth', 145 * j, 55, 0.14, 0.26);
        noise(dest, 'lowpass', 720, 180, 1.1, 0.12, 0.2);
        break;

      case 'block':
        tone(dest, 'triangle', 880 * j, 520 * j, 0.11, 0.2);
        tone(dest, 'sine', 1760 * j, 1180 * j, 0.08, 0.12);
        break;

      case 'dodge':
        noise(dest, 'highpass', 1600, 3800, 1.4, 0.09, 0.12);
        tone(dest, 'sine', 520, 980, 0.08, 0.08);
        break;

      case 'stim':
        noise(dest, 'highpass', 2400, 5000, 1.5, 0.16, 0.14);
        tone(dest, 'sine', 440, 660, 0.18, 0.14, 0.04);
        tone(dest, 'sine', 660, 880, 0.22, 0.14, 0.12);
        break;

      case 'prop_break':
        noise(dest, 'bandpass', 1600 * j, 320, 1.2, 0.12, 0.16);
        tone(dest, 'triangle', 220 * j, 75, 0.09, 0.12);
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
