/*
 * Samosa Party sound bank.
 *
 * Every sound here is ORIGINAL: it is synthesised from a physical model of how the real
 * sound is produced, rendered once into a PCM sample buffer at the device's own sample rate,
 * then played back like a normal sampler (no copyrighted audio is used).
 *
 * Sampling practice followed:
 *  - render at the AudioContext's native rate (44.1/48 kHz) so there is no resampling on play
 *  - 2-4 "round-robin" variations per sound + small random pitch on every play, so repeated
 *    sounds never sound robotic (the "machine-gun" effect)
 *  - DC removed, short fade-in/out (no clicks), every sample peak-normalised to -1 dBFS;
 *    loudness is then balanced per sound at playback time
 *  - all sounds go through separate SFX / music buses into a gentle compressor-limiter so
 *    a burp + music + speech together never clips the phone speaker
 *  - instruments are multi-sampled with a known root pitch and re-pitched via playbackRate
 *  - music is scheduled on the audio clock (look-ahead scheduler), not with setTimeout jitter
 */
(function (root) {
'use strict';

const TAU = Math.PI * 2;

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// RBJ cookbook biquad, processed sample by sample so the frequency can be swept.
class Biquad {
  constructor(type, sr) { this.type = type; this.sr = sr; this.x1 = this.x2 = this.y1 = this.y2 = 0; }
  set(f, q) {
    f = Math.max(10, Math.min(f, this.sr * 0.45));
    const w = TAU * f / this.sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
    let b0, b1, b2;
    const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
    if (this.type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; }
    else if (this.type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
    else { b0 = al; b1 = 0; b2 = -al; } // band-pass, 0 dB peak
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }
  run(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}
const filt = (type, sr, f, q = 0.707) => new Biquad(type, sr).set(f, q);
const buf = (sr, dur) => new Float32Array(Math.ceil(sr * dur));

// Smooth random wobble (low-passed noise), values roughly -1..1
function wobble(sr, n, rate, R) {
  const out = new Float32Array(n), lp = filt('lp', sr, rate, 0.5);
  let peak = 1e-9;
  for (let i = 0; i < n; i++) { out[i] = lp.run(R() * 2 - 1); peak = Math.max(peak, Math.abs(out[i])); }
  for (let i = 0; i < n; i++) out[i] /= peak;
  return out;
}

// Final mastering of every sample: DC block, de-click fades, peak normalise to -1 dBFS.
function finish(d, sr) {
  const hp = filt('hp', sr, 25);
  let peak = 0;
  for (let i = 0; i < d.length; i++) {
    let v = hp.run(d[i]);
    if (!isFinite(v)) v = 0;
    d[i] = v; peak = Math.max(peak, Math.abs(v));
  }
  const fi = Math.floor(sr * 0.002), fo = Math.floor(sr * 0.012), g = peak > 0 ? 0.89 / peak : 0;
  for (let i = 0; i < d.length; i++) {
    let e = g;
    if (i < fi) e *= i / fi;
    if (i > d.length - fo) e *= (d.length - i) / fo;
    d[i] *= e;
  }
  return d;
}

// ------------------------------------------------------------------ building blocks

// Low "jaw" thump of a bite / footstep
function thump(d, sr, at, f0, f1, decay, amp) {
  const o = Math.floor(at * sr), n = Math.min(d.length - o, Math.floor(sr * 6 / decay));
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, f = f1 + (f0 - f1) * Math.exp(-t * decay * 0.6);
    ph += TAU * f / sr;
    d[o + i] += amp * Math.sin(ph) * Math.exp(-t * decay);
  }
}

// Crispy grains: many tiny noise bursts through a resonant band = pastry / crust cracking
function grains(d, sr, R, at, len, count, centre, q, amp) {
  const o = Math.floor(at * sr), n = Math.min(d.length - o, Math.floor(len * sr));
  const ex = new Float32Array(n);
  for (let g = 0; g < count; g++) {
    const p = Math.floor(Math.pow(R(), 1.7) * n * 0.92);
    const gl = Math.floor((0.0008 + R() * 0.004) * sr), a = (0.25 + R() * 0.75) * (1 - p / n * 0.6);
    for (let j = 0; j < gl && p + j < n; j++) ex[p + j] += (R() * 2 - 1) * a * Math.exp(-j / (gl * 0.35));
  }
  const bp = filt('bp', sr, centre, q), hp = filt('hp', sr, 700);
  for (let i = 0; i < n; i++) { const x = hp.run(ex[i]); d[o + i] += amp * (bp.run(x) * 1.6 + x * 0.35); }
}

// Human-like voice source: Rosenberg glottal pulses with jitter/shimmer, through formant
// band-passes. Used for the burp (a burp is the oesophagus vibrating like vocal folds).
function voiced(d, sr, R, at, dur, f0fn, envfn, formantFn, o) {
  const off = Math.floor(at * sr), n = Math.min(d.length - off, Math.floor(dur * sr));
  const fs = [0, 1, 2].map(() => new Biquad('bp', sr));
  const chest = filt('lp', sr, 320);
  let ph = 0, prev = 0, fc = f0fn(0), ca = 1, skip = false;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (i % 64 === 0) { const F = formantFn(t / dur); for (let k = 0; k < 3; k++) fs[k].set(F[k][0], F[k][1]); fs.gains = F.map(x => x[2]); }
    ph += fc / sr;
    if (ph >= 1) {
      ph -= 1;
      fc = f0fn(t / dur) * (1 + (R() * 2 - 1) * o.jitter);
      ca = 1 + (R() * 2 - 1) * o.shimmer;
      skip = R() < (o.fry || 0) * (t / dur); // vocal-fry style missing pulses near the end
    }
    const p = ph;
    const g = skip ? 0 : p < 0.4 ? 0.5 * (1 - Math.cos(Math.PI * p / 0.4)) : p < 0.56 ? Math.cos(Math.PI * (p - 0.4) / 0.32) : 0;
    const src = (g - prev) * sr / (fc * 6); prev = g;
    const x = (src * ca + (R() * 2 - 1) * o.breath) * envfn(t / dur, t);
    let y = chest.run(x) * o.chest;
    for (let k = 0; k < 3; k++) y += fs[k].run(x) * fs.gains[k];
    d[off + i] += y;
  }
}

// Struck metal bar (glockenspiel) - inharmonic partials of a free bar
const BAR = [[1, 1, 1.4], [2.756, 0.45, 0.55], [5.404, 0.22, 0.25], [8.933, 0.1, 0.12]];
function bell(d, sr, R, at, f, amp, len = 1.4) {
  const o = Math.floor(at * sr), n = Math.min(d.length - o, Math.floor(len * sr));
  for (const [ratio, a, dec] of BAR) {
    const fr = f * ratio * (1 + (R() - 0.5) * 0.002);
    if (fr > sr * 0.45) continue;
    for (let i = 0; i < n; i++) { const t = i / sr; d[o + i] += amp * a * Math.sin(TAU * fr * t) * Math.exp(-t / dec); }
  }
  const hp = filt('hp', sr, 4000), cl = Math.floor(sr * 0.004);
  for (let i = 0; i < cl && o + i < d.length; i++) d[o + i] += amp * 0.4 * hp.run(R() * 2 - 1) * (1 - i / cl);
}

// ------------------------------------------------------------------ the sounds

const SOUNDS = {
  // Samosa: crispy pastry, two bites with jaw thumps
  crunch(sr, R) {
    const d = buf(sr, 0.36), b2 = 0.12 + R() * 0.04;
    thump(d, sr, 0, 130, 55, 55, 0.5); thump(d, sr, b2, 120, 50, 60, 0.4);
    grains(d, sr, R, 0.003, 0.08, 34, 2600 + R() * 1400, 0.9, 0.9);
    grains(d, sr, R, b2 + 0.003, 0.09, 26, 2300 + R() * 1200, 0.9, 0.7);
    grains(d, sr, R, b2 + 0.1, 0.1, 8, 1800, 1.2, 0.25); // crumbs
    return d;
  },
  // Jalebi: sticky, syrupy squelch
  squish(sr, R) {
    const d = buf(sr, 0.34), lp = filt('lp', sr, 2500), bp = new Biquad('bp', sr), wb = wobble(sr, d.length, 40, R);
    for (let b = 0; b < 2; b++) {
      const o = Math.floor((b * 0.14 + R() * 0.02) * sr), n = Math.floor(0.16 * sr);
      for (let i = 0; i < n && o + i < d.length; i++) {
        const t = i / sr;
        if (i % 32 === 0) bp.set(450 + 1300 * Math.pow(t / 0.16, 0.7), 4);
        const env = (t < 0.015 ? t / 0.015 : Math.exp(-(t - 0.015) * 14)) * (0.6 + 0.4 * wb[o + i]);
        d[o + i] += bp.run(lp.run(R() * 2 - 1)) * env * 2.2;
      }
      thump(d, sr, b * 0.14, 110, 60, 50, 0.3);
    }
    grains(d, sr, R, 0.05, 0.2, 6, 1200, 3, 0.25); // little wet pops
    return d;
  },
  // Laddoo: soft, crumbly munch
  munch(sr, R) {
    const d = buf(sr, 0.3);
    thump(d, sr, 0, 110, 50, 45, 0.6); thump(d, sr, 0.13, 100, 50, 45, 0.45);
    grains(d, sr, R, 0.004, 0.09, 16, 1300 + R() * 500, 1.1, 0.6);
    grains(d, sr, R, 0.135, 0.09, 12, 1200 + R() * 500, 1.1, 0.45);
    return d;
  },
  // Gulp after eating
  gulp(sr, R) {
    const d = buf(sr, 0.22), bp = new Biquad('bp', sr);
    for (let i = 0; i < d.length; i++) {
      const t = i / sr;
      if (i % 32 === 0) bp.set(700 - 1800 * t, 6);
      d[i] += bp.run(R() * 2 - 1) * Math.exp(-Math.pow((t - 0.04) / 0.03, 2)) * 1.5;
    }
    thump(d, sr, 0.06, 220, 90, 30, 0.6);
    return d;
  },
  // Big BURRRP: pulses at 65-100 Hz, rough and irregular, shaped by an "aw-uh" throat
  burp(sr, R) {
    const dur = 0.85 + R() * 0.35, d = buf(sr, dur + 0.05), rough = wobble(sr, d.length, 22, R);
    const start = 95 + R() * 15;
    voiced(d, sr, R, 0, dur,
      u => (start - 32 * u) * (1 + 0.03 * Math.sin(TAU * 6 * u * dur)),
      (u, t) => {
        const a = t < 0.025 ? t / 0.025 : u > 0.82 ? Math.pow((1 - u) / 0.18, 1.5) : 1 - u * 0.2;
        return a * (0.75 + 0.25 * rough[Math.floor(t * sr)]);
      },
      u => [[680 - 140 * u, 5, 1], [1100 - 180 * u, 7, 0.55], [2500, 9, 0.18]],
      { jitter: 0.07, shimmer: 0.3, breath: 0.12, chest: 0.5, fry: 0.25 });
    return d;
  },
  // Cartoon toot: flappy irregular pulses through a low resonance, ends in sputters
  fart(sr, R) {
    const dur = 0.55 + R() * 0.35, d = buf(sr, dur + 0.15), wb = wobble(sr, d.length, 6, R);
    const bp = filt('bp', sr, 190 + R() * 60, 2.2), lp = filt('lp', sr, 750), br = filt('lp', sr, 500);
    let ph = 0, amp = 1, skip = false;
    for (let i = 0; i < d.length; i++) {
      const t = i / sr, u = t / dur;
      const f = (80 + 35 * wb[i] + (u > 0.7 ? -40 * (u - 0.7) : 0)) * (1 + (R() - 0.5) * 0.1);
      ph += f / sr;
      if (ph >= 1) { ph -= 1; amp = 0.6 + R() * 0.6; skip = R() < (u > 0.65 ? 0.35 : 0.06); }
      const env = u < 0.04 ? u / 0.04 : u < 1 ? 1 - 0.3 * u : Math.max(0, 1 - (t - dur) / 0.12) * 0.5;
      const x = (skip ? 0 : Math.exp(-ph * 9) * amp) * env;
      d[i] += bp.run(x) * 1.4 + lp.run(x) * 0.6 + br.run(R() * 2 - 1) * 0.08 * env;
    }
    return d;
  },
  // Banana: rubber squeak -> slide whistle down -> THUD -> little dizzy birds
  slip(sr, R) {
    const d = buf(sr, 1.6);
    let ph = 0;
    for (let i = 0; i < 0.18 * sr; i++) {
      const t = i / sr, f = 1700 + 900 * (t / 0.18) + 140 * Math.sin(TAU * 28 * t);
      ph += TAU * f / sr;
      d[i] += Math.tanh(2.5 * Math.sin(ph)) * Math.pow(Math.sin(Math.PI * t / 0.18), 0.5) * 0.5;
    }
    const o = Math.floor(0.16 * sr), n = Math.floor(0.6 * sr), bn = new Biquad('bp', sr);
    ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, u = t / 0.6, f = 1500 * Math.pow(230 / 1500, u) * (1 + 0.02 * Math.sin(TAU * 6 * t));
      ph += TAU * f / sr;
      if (i % 32 === 0) bn.set(f, 10);
      const env = Math.min(1, t / 0.03) * Math.min(1, (0.6 - t) / 0.05);
      d[o + i] += (Math.sin(ph) + 0.12 * Math.sin(2 * ph) + bn.run(R() * 2 - 1) * 0.6) * env * 0.55;
    }
    thump(d, sr, 0.78, 95, 38, 9, 1.0);
    const lp = filt('lp', sr, 260), to = Math.floor(0.78 * sr);
    for (let i = 0; i < 0.12 * sr; i++) d[to + i] += lp.run(R() * 2 - 1) * Math.exp(-i / sr * 30) * 1.4;
    thump(d, sr, 0.98, 80, 40, 14, 0.4);
    for (let k = 0; k < 3; k++) { // tweet tweet
      const co = Math.floor((1.12 + k * 0.13) * sr), cn = Math.floor(0.07 * sr);
      ph = 0;
      for (let i = 0; i < cn; i++) {
        const t = i / sr, f = 3300 + 1100 * Math.sin(Math.PI * t / 0.07);
        ph += TAU * f / sr;
        d[co + i] += Math.sin(ph) * Math.sin(Math.PI * t / 0.07) * 0.18;
      }
    }
    return d;
  },
  // Chilli: fire WHOOSH + crackles + steam-from-ears kettle whistle
  chilli(sr, R) {
    const d = buf(sr, 1.6), bp = new Biquad('bp', sr), lp = filt('lp', sr, 420), hp = filt('hp', sr, 2800);
    for (let i = 0; i < d.length; i++) {
      const t = i / sr;
      if (i % 32 === 0) bp.set(300 + 1900 * Math.sin(Math.PI * Math.min(1, t / 0.75)), 1.2);
      const env = t < 0.12 ? t / 0.12 : Math.max(0, 1 - (t - 0.12) / 0.95);
      const nz = R() * 2 - 1;
      d[i] += (bp.run(nz) * 1.3 + lp.run(nz) * 0.9) * env;
      if (t < 1.3 && R() < 40 / sr) d[i] += (R() * 2 - 1) * 1.5; // wood pops
    }
    // crackles get their brightness from a high-pass pass over the whole thing
    const cr = new Float32Array(d.length);
    for (let i = 0; i < d.length; i++) if (R() < 90 / sr && i / sr < 1.3) cr[i] = (R() * 2 - 1);
    for (let i = 0; i < d.length; i++) d[i] += hp.run(cr[i]) * 2.5;
    const o = Math.floor(0.5 * sr), bn = new Biquad('bp', sr);
    let ph = 0;
    for (let i = 0; o + i < d.length; i++) {
      const t = i / sr, f = (1300 + 450 * Math.min(1, t / 0.25)) * (1 + 0.012 * Math.sin(TAU * 5 * t));
      ph += TAU * f / sr;
      if (i % 32 === 0) bn.set(f, 14);
      const env = Math.min(1, t / 0.08) * Math.max(0, 1 - Math.max(0, t - 0.75) / 0.3);
      d[o + i] += (Math.sin(ph) * 0.5 + 0.12 * Math.sin(2 * ph) + bn.run(R() * 2 - 1) * 0.9) * env * 0.7;
    }
    return d;
  },
  // Golden samosa: glockenspiel arpeggio with sparkles
  golden(sr, R) {
    const d = buf(sr, 1.8);
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => bell(d, sr, R, i * 0.075, f, 0.8 - i * 0.1));
    for (let k = 0; k < 10; k++) bell(d, sr, R, 0.2 + R() * 0.8, 3000 + R() * 3000, 0.12, 0.3);
    return d;
  },
  heart(sr, R) {
    const d = buf(sr, 1.4);
    bell(d, sr, R, 0, 1568, 0.9); bell(d, sr, R, 0.11, 2093, 0.8);
    return d;
  },
  combo(sr, R) {
    const d = buf(sr, 1.4);
    [784, 988, 1175, 1568, 1976].forEach((f, i) => bell(d, sr, R, i * 0.055, f, 0.7));
    return d;
  },
  // Bubble pop (buttons)
  pop(sr, R) {
    const d = buf(sr, 0.1);
    let ph = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / sr, f = 350 + 1500 * (1 - Math.exp(-t * 70));
      ph += TAU * f / sr;
      d[i] = Math.sin(ph) * Math.exp(-t * 45) + (i < 40 ? (R() * 2 - 1) * 0.5 : 0);
    }
    return d;
  },
  // Jaw-harp "boing" for start
  boing(sr, R) {
    const d = buf(sr, 0.75), bp = new Biquad('bp', sr), f0 = 98;
    let ph = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / sr;
      ph += f0 / sr; if (ph >= 1) ph -= 1;
      if (i % 16 === 0) bp.set(1000 + 750 * Math.sin(TAU * 9 * t) * Math.exp(-t * 2), 7);
      const x = (ph < 0.08 ? 1 : 0) * 2 - 0.16;
      d[i] = bp.run(x) * Math.exp(-t * 4.5);
    }
    return d;
  },
  // Heavy footstep for chubby hero
  step(sr, R) {
    const d = buf(sr, 0.16), lp = filt('lp', sr, 280);
    thump(d, sr, 0, 95 + R() * 15, 45, 32, 1);
    for (let i = 0; i < d.length; i++) d[i] += lp.run(R() * 2 - 1) * Math.exp(-i / sr * 45) * 0.9;
    return d;
  },
  // Food lands on the grass
  plop(sr, R) {
    const d = buf(sr, 0.22);
    thump(d, sr, 0, 180, 80, 30, 0.8);
    grains(d, sr, R, 0.004, 0.12, 10, 1500, 1.4, 0.5);
    return d;
  },
  // Game over: "wah wah wah waaah" muted trombone
  over(sr, R) {
    const notes = [[233.08, 0.42], [220, 0.42], [207.65, 0.42], [196, 1.5]];
    const d = buf(sr, 3.0), lp = new Biquad('lp', sr);
    let at = 0, ph = 0;
    notes.forEach(([f, len], k) => {
      const o = Math.floor(at * sr), n = Math.floor(len * sr), last = k === notes.length - 1;
      for (let i = 0; i < n && o + i < d.length; i++) {
        const t = i / sr;
        const scoop = 1 - 0.025 * Math.exp(-t * 25);
        const vib = last ? 1 + 0.025 * Math.min(1, t / 0.4) * Math.sin(TAU * 5.5 * t) : 1;
        ph += f * scoop * vib / sr; if (ph >= 1) ph -= 1;
        const env = Math.min(1, t / 0.04) * Math.min(1, (len - t) / 0.06) * (last ? Math.max(0, 1 - t / len * 0.6) : 1);
        const wah = last ? 0.5 + 0.5 * Math.sin(Math.min(1, t / 0.3) * Math.PI / 2) : Math.sin(Math.PI * Math.min(1, t / len));
        if (i % 16 === 0) lp.set(250 + 2200 * env * wah, 2.5);
        d[o + i] += lp.run((2 * ph - 1) * env);
      }
      at += len + 0.04;
    });
    return d;
  },
  // ---- instrument samples (with a known root pitch) for the music
  // Karplus-Strong plucked string - root is the true pitch of the delay line
  pluck(sr, R) {
    const target = 523.25, N = Math.round(sr / target - 0.5), d = buf(sr, 1.1);
    const line = new Float32Array(N), lp = filt('lp', sr, 4000);
    for (let i = 0; i < N; i++) line[i] = lp.run(R() * 2 - 1);
    let idx = 0;
    for (let i = 0; i < d.length; i++) {
      const a = line[idx], b = line[(idx + 1) % N];
      line[idx] = (a + b) * 0.5 * 0.9965;
      d[i] = a; idx = (idx + 1) % N;
    }
    d.root = sr / (N + 0.5);
    return d;
  },
  bass(sr, R) {
    const f = 130.81, d = buf(sr, 0.6);
    for (let i = 0; i < d.length; i++) {
      const t = i / sr, e = Math.min(1, t / 0.008) * Math.exp(-t * 6);
      d[i] = (Math.sin(TAU * f * t) + 0.3 * Math.sin(TAU * 2 * f * t) * Math.exp(-t * 10)) * e;
    }
    d.root = f;
    return d;
  },
  // Tabla: dayan "na" (harmonic, ringing) and bayan "ge" (bass with upward pitch bend)
  na(sr, R) {
    const d = buf(sr, 0.5), f = 510;
    [[1, 1, 0.3], [2, 0.6, 0.2], [3, 0.4, 0.12], [4, 0.25, 0.08], [5, 0.15, 0.05]].forEach(([h, a, dec]) => {
      for (let i = 0; i < d.length; i++) { const t = i / sr; d[i] += a * Math.sin(TAU * f * h * t) * Math.exp(-t / dec); }
    });
    const hp = filt('hp', sr, 2000);
    for (let i = 0; i < 0.006 * sr; i++) d[i] += hp.run(R() * 2 - 1) * 0.8;
    return d;
  },
  ge(sr, R) {
    const d = buf(sr, 0.6);
    let ph = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / sr, f = 80 + 35 * Math.min(1, t / 0.18);
      ph += TAU * f / sr;
      d[i] = Math.sin(ph) * Math.min(1, t / 0.003) * Math.exp(-t * 6);
    }
    thump(d, sr, 0, 160, 70, 50, 0.4);
    return d;
  },
  tin(sr, R) {
    const d = buf(sr, 0.12), bp = filt('bp', sr, 3200, 2);
    for (let i = 0; i < d.length; i++) { const t = i / sr; d[i] = bp.run(R() * 2 - 1) * Math.exp(-t * 60) + Math.sin(TAU * 700 * t) * Math.exp(-t * 40) * 0.4; }
    return d;
  }
};

// How many round-robin variations to render for each sound
const VARIANTS = { crunch: 4, squish: 3, munch: 3, gulp: 2, burp: 3, fart: 3, step: 4, plop: 3 };

// Pure render (no Web Audio needed) - also used by the offline test script
function renderAll(sr, seed = 1234) {
  const R = mulberry32(seed), bank = {};
  for (const name in SOUNDS) {
    const n = VARIANTS[name] || 1;
    bank[name] = [];
    for (let v = 0; v < n; v++) {
      const d = SOUNDS[name](sr, R), rootF = d.root;
      finish(d, sr); d.root = rootF;
      bank[name].push(d);
    }
  }
  return bank;
}

// Default loudness of each sound relative to the others (gain at playback)
const LEVEL = {
  crunch: 0.8, squish: 0.75, munch: 0.75, gulp: 0.5, burp: 1, fart: 0.85, slip: 0.75, chilli: 0.7,
  golden: 0.55, heart: 0.55, combo: 0.5, pop: 0.45, boing: 0.7, step: 0.28, plop: 0.35, over: 0.75,
  pluck: 0.22, bass: 0.3, na: 0.16, ge: 0.24, tin: 0.12
};

// ------------------------------------------------------------------ Web Audio sampler
function createEngine(ac) {
  const master = ac.createGain(), comp = ac.createDynamicsCompressor();
  comp.threshold.value = -10; comp.knee.value = 8; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.2;
  master.connect(comp).connect(ac.destination);
  const sfxBus = ac.createGain(), musicBus = ac.createGain();
  const musicVol = ac.createGain(); // the player's music volume setting
  sfxBus.connect(master); musicBus.connect(musicVol).connect(master);
  musicBus.gain.value = 1; musicVol.gain.value = 0.4;

  const buffers = {}, rr = {};
  let ready = false;
  // Render one sound per tick so the first tap never freezes the game
  const names = Object.keys(SOUNDS), R = mulberry32(98765);
  (function renderNext() {
    const name = names.shift();
    if (!name) { ready = true; return; }
    buffers[name] = [];
    for (let v = 0; v < (VARIANTS[name] || 1); v++) {
      const d = SOUNDS[name](ac.sampleRate, R), rootF = d.root;
      finish(d, ac.sampleRate);
      const b = ac.createBuffer(1, d.length, ac.sampleRate);
      b.getChannelData(0).set(d); b.root = rootF;
      buffers[name].push(b);
    }
    rr[name] = 0;
    setTimeout(renderNext, 0);
  })();

  // ---- your own clips: files in assets/sounds/ replace the generated sound of the same name
  // e.g. burp.mp3, crunch_1.ogg + crunch_2.ogg (variations), say_yum_1.mp3 (a voice line), music.mp3
  const custom = {};
  function loadFile(url) {
    return new Promise(res => {
      try {
        const x = new XMLHttpRequest();
        x.open('GET', url); x.responseType = 'arraybuffer';
        x.onload = () => {
          if (!x.response || !x.response.byteLength) return res(null);
          ac.decodeAudioData(x.response, b => res(b), () => res(null));
        };
        x.onerror = () => res(null);
        x.send();
      } catch (e) { res(null); }
    });
  }
  function loadCustom(files, base = 'sounds/') {
    return Promise.all(files.filter(f => /\.(mp3|ogg|wav|m4a|aac|opus)$/i.test(f)).map(async f => {
      const name = f.replace(/\.[^.]+$/, '').replace(/_\d+$/, '');
      const b = await loadFile(base + f);
      if (b) (custom[name] = custom[name] || []).push(b);
    })).then(() => Object.keys(custom));
  }
  const has = name => !!(custom[name] && custom[name].length);

  function play(name, o = {}) {
    const mine = custom[name] && custom[name].length ? custom[name] : null;
    if (mine) { o = { ...o, freq: 0, vary: o.vary === 0 ? 0 : Math.min(o.vary || 0.02, 0.02) }; }
    const list = mine || buffers[name];
    rr[name] = rr[name] || 0;
    if (!list || !list.length) return null;
    // round robin, never the same variation twice in a row
    const b = list[rr[name] = (rr[name] + 1 + (list.length > 2 ? Math.floor(Math.random() * (list.length - 1)) : 0)) % list.length];
    const t = (o.when != null ? o.when : ac.currentTime) + (o.delay || 0);
    const s = ac.createBufferSource(); s.buffer = b;
    let rate = o.rate || 1;
    if (o.freq && b.root) rate = o.freq / b.root;
    if (o.vary !== 0) rate *= 1 + (Math.random() * 2 - 1) * (o.vary || 0.04);
    s.playbackRate.value = rate;
    const g = ac.createGain(); g.gain.value = (o.vol != null ? o.vol : 1) * (mine ? 1 : (LEVEL[name] || 0.5));
    let node = s.connect(g);
    if (o.pan && ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, o.pan)); node = node.connect(p); }
    node.connect(o.music ? musicBus : sfxBus);
    s.start(t);
    return s;
  }

  // Look-ahead music sequencer on the audio clock
  const MELODY = [523,0,659,0,784,659,523,0, 587,0,698,0,880,698,587,0, 523,0,659,784,1047,0,784,659, 698,659,587,523,587,0,0,0];
  const BASS = [131,196,147,220,131,196,175,196];
  const TABLA = ['ge',0,'na','tin', 'na',0,'ge','na', 'ge','ge','na','tin', 'na','tin','na',0];
  const STEP = 0.16;
  let mTimer = null, nextT = 0, mStep = 0, playing = () => true;
  let loopSrc = null, loopGain = null;
  function tick() {
    if (has('music')) { // your own music track loops instead of the generated tune
      if (!loopSrc) {
        loopGain = ac.createGain(); loopGain.gain.value = 0; loopGain.connect(musicBus);
        loopSrc = ac.createBufferSource(); loopSrc.buffer = custom.music[0]; loopSrc.loop = true;
        loopSrc.connect(loopGain); loopSrc.start();
      }
      loopGain.gain.setTargetAtTime(playing() ? 0.5 : 0, ac.currentTime, 0.1);
      return;
    }
    while (nextT < ac.currentTime + 0.2) {
      if (playing()) {
        const n = MELODY[mStep % MELODY.length];
        if (n) play('pluck', { freq: n, when: nextT, vary: 0, music: true, vol: 0.9 + Math.random() * 0.2 });
        if (mStep % 4 === 0) play('bass', { freq: BASS[(mStep / 4) % BASS.length], when: nextT, vary: 0, music: true });
        const tb = TABLA[mStep % TABLA.length];
        if (tb) play(tb, { when: nextT, vary: 0.015, music: true, vol: 0.85 + Math.random() * 0.3 });
      }
      nextT += STEP; mStep++;
    }
  }

  return {
    play,
    has,
    loadCustom,
    clipLength: name => has(name) ? Math.max(...custom[name].map(b => b.duration)) : 0,
    isReady: () => ready,
    setMuted(m) { master.gain.setTargetAtTime(m ? 0 : 1, ac.currentTime, 0.02); },
    // music drops to a fifth while someone talks so the voices are easy to hear
    duck(on) { musicBus.gain.setTargetAtTime(on ? 0.2 : 1, ac.currentTime, on ? 0.04 : 0.4); },
    setMusicVolume(v) { musicVol.gain.setTargetAtTime(v, ac.currentTime, 0.05); },
    startMusic(isPlaying) {
      if (mTimer) return;
      playing = isPlaying || playing;
      nextT = ac.currentTime + 0.1;
      mTimer = setInterval(tick, 50);
    },
    stopMusic() { clearInterval(mTimer); mTimer = null; }
  };
}

const api = { createEngine, renderAll, SOUNDS, LEVEL };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.SamosaAudio = api;
})(typeof window !== 'undefined' ? window : this);
