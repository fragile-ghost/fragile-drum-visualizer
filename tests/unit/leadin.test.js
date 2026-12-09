// A song's intro before bar 1, the countdown over it, and the tap-the-beat tool.
'use strict';
const { load, test, check, near } = require('../lib/harness');
const w = load();
const { Engine, makeWarp, fitBeats, tempoFromTaps } = w.PocketAudio;
const C = w.PocketChart;

function chart120(bars = 40) {
  const notes = []; for (let i = 0; i < bars * 4; i++) notes.push({ tick: i * 480, key: i % 2 ? 38 : 36, vel: 100 });
  return C.buildChart({ title: 't', division: 480, tempos: [{ tick: 0, uspq: 500000 }], timeSigs: [{ tick: 0, num: 4, den: 4 }], markers: [], notes });
}
function engineWithSong(introSec) {
  const e = new Engine(); e.chart = chart120(); e.ensure(); e.opts.countInBars = 1;
  e.warp = makeWarp([{ c: 0, s: introSec }], 0);
  e.songLead = true;
  return e;
}

test('Lead-in: with a 6 s intro, the start is chart time -6 and seeking to 0:00 is allowed', () => {
  const e = engineWithSong(6);
  near(e.minT(), -6, 1e-9, 'minT');
  e.seek(-100); near(e.pausedAt, -6, 1e-9, 'seek clamps to the song start, not to bar 1');
  e.songLead = false; e.seek(-3); check(e.pausedAt === 0, 'without a song, 0 is the start');
});

test('Lead-in: nothing plays before bar 1, no count-in; countdown, then 4 3 2 1 on the beat', () => {
  const e = engineWithSong(6); e.opts.metronome = true;
  const drums = [], clicks = [];
  const od = e._drum.bind(e); e._drum = (when, n) => { drums.push(when); od(when, n); };
  const oc = e._click.bind(e); e._click = (when, acc, ci) => { clicks.push({ when, ci }); oc(when, acc, ci); };
  e.play(-6);
  check(!e.anchors[0].countIn, 'the song intro replaces the count-in');
  const t0 = e.anchors[0].ctx, seen = [];
  for (let t = 0; t < 7; t += 1 / 60) {
    e.ctx.currentTime = t; e._schedule();
    const ci = e.countIn(); seen.push(ci ? (ci.wait != null ? 'wait' : ci.remaining) : null);
  }
  const firstDrum = Math.min(...drums);
  near(firstDrum - t0, 6, 0.01, 'first drum exactly at bar 1');
  const lead = clicks.filter(c => c.when < t0 + 6 - 1e-6);
  check(lead.length === 4, `4 lead-in clicks, got ${lead.length}`);
  near(lead[0].when - t0, 4, 0.01, 'last bar of the intro starts 2 s before bar 1 at 120 BPM');
  check(seen.includes('wait') && [4, 3, 2, 1].every(n => seen.includes(n)), 'shows the wait, then 4 3 2 1: ' + Array.from(new Set(seen)).join(','));
  check(seen.indexOf(4) > seen.lastIndexOf('wait'), 'count after the wait');
});

test('Lead-in: pausing in the intro stays in the intro', () => {
  const e = engineWithSong(6);
  e.play(-6);
  e.ctx.currentTime = 1.5; e._schedule(); e.pause();
  check(e.pausedAt < -4, `paused at ${e.pausedAt.toFixed(2)}`);
  e.play(); e.ctx.currentTime = 6.0; e._schedule(); e.pause();
  check(e.pausedAt < 0 && e.pausedAt > -2.1, `paused in the 4 3 2 1 bar at ${e.pausedAt.toFixed(2)}`);
});

test('Lead-in: starting at bar 1 or later still uses the count-in', () => {
  const e = engineWithSong(6);
  e.play(0); check(!!e.anchors[0].countIn, 'count-in at bar 1');
  e.play(10); check(!!e.anchors[0].countIn, 'count-in mid-song');
});

test('Tap the beat: a song at 116 BPM, a little late, with a skipped beat and sloppy taps', () => {
  const c = chart120();
  const warp = makeWarp([{ c: 0, s: 6 }], 0);
  const per = 60 / 116, late = 0.04;
  // Taps starting on bar 3's downbeat (chart 4 s), song tempo 116 vs chart 120
  const taps = [];
  let rnd = 1; const jitter = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02;
  for (let k = 0; k < 14; k++) if (k !== 5) taps.push(6 + 4 + late + k * per + jitter());
  const fit = fitBeats(taps);
  near(60 / fit.b, 116, 1, 'tempo'); check(fit.sd < 0.012, 'spread');
  const r = tempoFromTaps(fit, c, warp);
  near(r.songBpm, 116, 1, 'song BPM'); near(r.chartBpm, 120, 1e-6, 'chart BPM');
  near(r.phase, late + 7 * (per - 0.5), 0.015, 'phase at the middle of the taps');
  check(r.points && r.points.length === 2, 'two points');
  near(r.points[0].c, 4, 1e-6, 'first point on bar 3');
  near(r.points[0].s, 10 + late, 0.015, 'at the tapped time');
  near((r.points[1].s - r.points[0].s) / (r.points[1].c - r.points[0].c), 120 / 116, 0.01, 'stretch matches the tempo');
});

test('Tap the beat: taps on every other beat give the right tempo', () => {
  const c = chart120(), warp = makeWarp([], 0);
  const taps = []; for (let k = 0; k < 10; k++) taps.push(2 + k * 1.0);
  const r = tempoFromTaps(fitBeats(taps), c, warp);
  near(r.songBpm, 120, 0.5, 'half-time taps read as 120');
  near(Math.abs(r.phase), 0, 0.005, 'in phase');
});
