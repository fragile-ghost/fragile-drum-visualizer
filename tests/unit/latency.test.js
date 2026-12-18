// Audio delay (Bluetooth): the setting moves what you see, and tap-along calibration measures it.
'use strict';
const { load, test, check } = require('../lib/harness');

const w = load();
const { Engine, fitTapDelay } = w.PocketAudio;

// Taps on clicks every I seconds from t0, heard `delay` late, with a little jitter (repeatable).
function taps(delay, { I = 0.8, t0 = 1, n = 14, jitter = 0.015, skip = 0, stray = [] } = {}) {
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const out = [];
  for (let k = skip; k < skip + n; k++) out.push(t0 + k * I + delay + rnd() * jitter);
  return out.concat(stray);
}
const near = (a, b, tol = 0.006) => Math.abs(a - b) <= tol;

test('Latency: tap-along finds the delay, small or Bluetooth-sized', () => {
  for (const d of [0, 0.03, 0.18, 0.32, 0.55, 0.69]) {
    const f = fitTapDelay(taps(d), 1, 0.8);
    check(f && near(f.delay, d), `${d * 1000} ms → ${f && Math.round(f.delay * 1000)} ms`);
  }
});

test('Latency: taps a touch early read as a small negative delay, not a whole click late', () => {
  const f = fitTapDelay(taps(-0.04), 1, 0.8);
  check(f && near(f.delay, -0.04), `got ${f && f.delay}`);
});

test('Latency: it does not matter which click you start tapping on', () => {
  const f = fitTapDelay(taps(0.25, { skip: 5 }), 1, 0.8);
  check(f && near(f.delay, 0.25), `got ${f && f.delay}`);
});

test('Latency: a stray tap is ignored, too few taps give no answer, uneven taps report their spread', () => {
  const f = fitTapDelay(taps(0.2, { stray: [1 + 3 * 0.8 + 0.55] }), 1, 0.8);
  check(f && near(f.delay, 0.2) && f.n === 14, `stray dropped: ${f && f.delay} n=${f && f.n}`);
  check(fitTapDelay(taps(0.2, { n: 4 }), 1, 0.8, 8) === null, 'too few taps');
  const u = fitTapDelay(taps(0.2, { jitter: 0.09 }), 1, 0.8);
  check(u && u.sd > 0.035, `uneven sd ${u && u.sd}`);
});

test('Latency: the extra delay moves what you see, on top of what the browser reports', () => {
  const e = new Engine(); e.ensure();
  e.ctx.outputLatency = 0.02;
  check(near(e.outLatency(), 0.02, 1e-9), 'browser only');
  e.opts.avLatency = 0.25;
  check(near(e.outLatency(), 0.27, 1e-9), 'browser + extra');
  check(near(e.reportedLatency(), 0.02, 1e-9), 'reported stays separate');
  e.anchors = [{ ctx: 0, chart: 0, rate: 1 }]; e.playing = true; e.ctx.currentTime = 5;
  check(near(e.now(), 5 - 0.27, 1e-9), `drawn at ${e.now()}`);
});
