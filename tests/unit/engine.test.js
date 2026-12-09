// Playback engine: metronome, count-in, looping, speed changes, speed trainer, nudging and song-file sync.
'use strict';
const { load, record, test, check, near, note } = require('../lib/harness');

const w = load();
const { PocketChart: C, PocketAudio: A } = w;

// 8 bars of 4/4 at 120 BPM: kick on every beat, so note n is at n * 0.5 s.
function grooveChart({ num = 4, den = 4, bpm = 120, bars = 8 } = {}) {
  const D = 480, beat = D * 4 / den, notes = [];
  for (let i = 0; i < bars * num; i++) notes.push({ tick: i * beat, key: 36, vel: 100 });
  return C.buildChart({ title: 't', division: D, tempos: [{ tick: 0, uspq: Math.round(60e6 / bpm) }], timeSigs: [{ tick: 0, num, den }], markers: [], notes });
}
function engine(chart, opts = {}) {
  const e = new A.Engine();
  e.chart = chart; e.ensure();
  Object.assign(e.opts, { countInBars: 0, metronome: true, drums: true }, opts);
  return e;
}
// chart time of a scheduled ctx time, using the anchor that was active then
const uniq = (arr) => arr.filter((x, i) => i === 0 || Math.abs(x - arr[i - 1]) > 1e-6);
const gaps = (ts) => ts.slice(1).map((t, i) => +(t - ts[i]).toFixed(6));

test('Metronome: quarter-note clicks on every beat, accent on beat 1', () => {
  const c = grooveChart(), e = engine(c);
  const r = record(e, { until: 4.05, start: () => e.play(0) });
  const t0 = e.anchors[0].ctx;
  const main = r.clicks.filter(x => !x.countIn && !x.sub);
  check(main.length === 8, `clicks ${main.length}`);
  check(main.every((x, i) => Math.abs(x.when - (t0 + i * 0.5)) < 1e-9), 'on the beat');
  check(main.every((x, i) => x.accent === (i % 4 === 0)), 'accent on 1');
});

for (const [sub, label] of [[2, '8th'], [4, '16th']]) {
  test(`Metronome: ${label}-note subdivisions all sound`, () => {
    const c = grooveChart(), e = engine(c, { metroSub: sub });
    const r = record(e, { until: 4.05, start: () => e.play(0) });
    const subs = r.clicks.filter(x => x.sub).length;
    check(subs === 8 * (sub - 1), `${subs} of ${8 * (sub - 1)} subdivision clicks over 2 bars`);
  });
}

test('Count-in: 1 bar of 4 clicks, then the chart starts on time', () => {
  const c = grooveChart(), e = engine(c, { countInBars: 1, metronome: false });
  const r = record(e, { until: 3.1, start: () => e.play(0) });
  const t0 = e.anchors[0].ctx;
  const ci = r.clicks.filter(x => x.countIn);
  check(ci.length === 4, `count-in clicks ${ci.length}`);
  check(JSON.stringify(gaps(ci.map(x => x.when))) === '[0.5,0.5,0.5]', `spacing ${gaps(ci.map(x => x.when))}`);
  check(ci[0].accent && !ci[1].accent, 'accent on 1');
  near(r.drums[0].when - t0, 2.0, 1e-9, 'first note after one bar');
  check(r.clicks.length === 4, 'count-in plays even with the metronome off, and nothing else clicks');
});

test('Count-in: 2 bars, and a 6/8 bar counts six eighths', () => {
  let c = grooveChart(), e = engine(c, { countInBars: 2 });
  let r = record(e, { until: 4.1, start: () => e.play(0) });
  check(r.clicks.filter(x => x.countIn).length === 8, '2 bars of 4');
  c = grooveChart({ num: 6, den: 8 }); e = engine(c, { countInBars: 1 });
  r = record(e, { until: 2, start: () => e.play(0) });
  const ci = r.clicks.filter(x => x.countIn);
  check(ci.length === 6 && gaps(ci.map(x => x.when)).every(g => Math.abs(g - 0.25) < 1e-6), `6/8: ${ci.length} clicks, gaps ${gaps(ci.map(x => x.when))}`);
});

test('Count-in: resuming from the middle of a bar counts in on the beat', () => {
  const c = grooveChart(), e = engine(c, { countInBars: 1 });
  const r = record(e, { until: 4, start: () => e.play(1.25) }); // paused on the "and" of beat 3
  const a = e.anchors[0];
  const times = uniq(r.clicks.map(x => a.chart + (x.when - a.ctx) * a.rate));
  const offGrid = times.filter(t => Math.abs(t / 0.5 - Math.round(t / 0.5)) > 1e-6);
  check(offGrid.length === 0, `clicks at chart times ${times.map(t => t.toFixed(2)).join(' ')}: count-in is off the beat`);
});

test('Loop: bars 2-3 repeat with no gap, nothing outside the loop plays', () => {
  const c = grooveChart(), e = engine(c, { loop: true, loopStart: c.bars[1].t, loopEnd: c.bars[2].end });
  let passes = 0; e.onLoop = (n) => { passes = n; return null; };
  const r = record(e, { until: 12.0, start: () => e.play(c.bars[1].t) });
  const ts = r.drums.map(d => d.when);
  check(r.drums.length === 24, `kicks ${r.drums.length} over 3 passes`);
  check(gaps(ts).every(g => Math.abs(g - 0.5) < 1e-6), 'steady 0.5 s across the wrap');
  check(passes >= 2, `wrapped ${passes} times`); // the next wrap is scheduled up to 150 ms ahead
  check(r.drums.every(d => d.n.t >= c.bars[1].t - 1e-9 && d.n.t < c.bars[2].end - 1e-9), 'only loop notes');
});

test('Loop: count-in before every pass', () => {
  const c = grooveChart(), e = engine(c, { loop: true, loopStart: c.bars[1].t, loopEnd: c.bars[1].end, countInBars: 1, countInEachLoop: true, metronome: false });
  const r = record(e, { until: 2 + 2 + 2 + 2, start: () => e.play(c.bars[1].t) });
  check(r.clicks.filter(x => x.countIn).length === 8, `count-in clicks ${r.clicks.filter(x => x.countIn).length} (2 passes)`);
  check(r.drums.length === 8, `kicks ${r.drums.length}`);
});

test('Speed: 50% and 150% stretch the notes, and a change while playing does not jump', () => {
  for (const rate of [0.5, 1.5]) {
    const c = grooveChart(), e = engine(c); e.rate = rate;
    const r = record(e, { until: 4, start: () => e.play(0) });
    check(gaps(r.drums.map(d => d.when)).every(g => Math.abs(g - 0.5 / rate) < 1e-6), `${rate * 100}%: gaps ${gaps(r.drums.map(d => d.when)).slice(0, 3)}`);
  }
  const c = grooveChart(), e = engine(c);
  const r = record(e, { until: 6, start: () => e.play(0), onStep: (t) => { if (Math.abs(t - 2.01) < 0.0125) e.setRate(0.5); } });
  // A speed change re-schedules what was queued (the old sounds are stopped), so keep each note's last schedule.
  const last = new Map(); for (const d of r.drums) last.set(d.n.t, d.when);
  const ts = [...last.values()].sort((x, y) => x - y);
  const before = e.chartTimeAtCtx(2.0);
  check(Math.abs(before - (2.0 - 0.06)) < 0.01, 'chart time continuous at the change');
  const g = gaps(ts);
  check(g.filter(x => Math.abs(x - 0.5) > 1e-6 && Math.abs(x - 1.0) > 1e-6).length <= 1, `gaps ${g}`);
  check(ts.length === 8, `notes ${ts.length}`);
});

test('Speed trainer: each loop pass gets faster', () => {
  const c = grooveChart(), e = engine(c, { loop: true, loopStart: 0, loopEnd: c.bars[0].end });
  e.rate = 0.6; e.onLoop = (n) => 0.6 + n * 0.1;
  const r = record(e, { until: 2 / 0.6 + 2 / 0.7 + 2 / 0.8 - 0.05, start: () => e.play(0) });
  const g = gaps(r.drums.map(d => d.when));
  const want = [0.5 / 0.6, 0.5 / 0.7, 0.5 / 0.8];
  check(g.length >= 10 && [0, 4, 8].every((i, k) => Math.abs(g[i] - want[k]) < 1e-6), `gaps ${g.map(x => x.toFixed(3)).join(' ')}`);
});

test('Scheduler: every note plays exactly once even with an uneven timer', () => {
  const c = grooveChart({ bars: 32 }), e = engine(c);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  e.ensure();
  const drums = []; const orig = e._drum.bind(e); e._drum = (when, n) => { drums.push(n.t); orig(when, n); };
  e.play(0);
  while (e.ctx.currentTime < 64.5) { e.ctx.currentTime += 0.005 + rnd() * 0.12; e._schedule(); } // a busy page can delay timers
  check(drums.length === 128 && new Set(drums).size === 128, `played ${drums.length}, unique ${new Set(drums).size}`);
});

test('Nudge: shifting a running chart moves it by exactly that amount', () => {
  const c = grooveChart(), e = engine(c);
  e.play(0); e.ctx.currentTime = 1; e._schedule();
  const before = e.chartTimeAtCtx(1);
  e.shift(0.05);
  near(e.chartTimeAtCtx(1), before - 0.05, 1e-9, 'moved back 50 ms');
});

test('Changing speed during the count-in keeps counting in', () => {
  const c = grooveChart(), e = engine(c, { countInBars: 1, metronome: false });
  const r = record(e, { until: 4, start: () => e.play(0), onStep: (t) => { if (Math.abs(t - 0.7) < 0.0125) e.setRate(0.5); } });
  check(r.clicks.filter(x => x.countIn).length === 4, `count-in clicks ${r.clicks.filter(x => x.countIn).length}`);
});

// ---------- song file sync ----------
// A fake <audio>: seeking stalls playback for `lag` seconds, like a real decoder.
function fakeAudio(lag) {
  const a = { paused: true, duration: 300, playbackRate: 1, _t: 0, seeks: 0, stallUntil: 0, now: 0 };
  Object.defineProperty(a, 'currentTime', { get() { return a._t; }, set(v) { a._t = v; a.seeks++; a.stallUntil = a.now + lag; } });
  a.play = () => { a.paused = false; a.stallUntil = Math.max(a.stallUntil, a.now + lag); return Promise.resolve(); };
  a.pause = () => { a.paused = true; };
  a.advance = (dt) => { const from = a.now; a.now += dt; if (!a.paused) a._t += Math.max(0, a.now - Math.max(from, a.stallUntil)) * a.playbackRate; };
  return a;
}
function runSong({ lag, offset = 0, rate = 1, countInBars = 0, seconds = 20, loop = null }) {
  const c = grooveChart({ bars: 100 }), e = engine(c, { countInBars, songOffset: offset });
  if (loop) Object.assign(e.opts, loop);
  const a = fakeAudio(lag); e.song = a; e.rate = rate;
  e.play(0);
  const errs = [];
  for (let t = 0; t < seconds; t += 1 / 60) {
    e.ctx.currentTime = t; w.setPerfNow(t * 1000); a.advance(1 / 60);
    e._schedule(); e.syncSong(true);
    const want = e.chartTimeAtCtx(t) + offset;
    if (!a.paused && t > 1) errs.push(a.currentTime - want);
  }
  const worst = Math.max(...errs.slice(-600).map(Math.abs));
  return { seeks: a.seeks, worst, a, e };
}

test('Song file: stays in sync without constant re-seeking (fast decoder, 20 ms seek)', () => {
  const r = runSong({ lag: 0.02 });
  check(r.seeks <= 2, `${r.seeks} seeks in 20 s`);
  check(r.worst < 0.03, `worst drift ${Math.round(r.worst * 1000)} ms`);
});

test('Song file: a slower decoder (100 ms seek) does not stutter forever', () => {
  const r = runSong({ lag: 0.1 });
  check(r.seeks <= 3, `${r.seeks} seeks in 20 s: each seek lands ~80 ms late, so it seeks again every 0.4 s and the song stutters`);
});

test('Song file: at 50% speed it stays in sync', () => {
  const r = runSong({ lag: 0.02, rate: 0.5 });
  check(r.a.playbackRate === 0.5, 'song slowed');
  check(r.seeks <= 2 && r.worst < 0.03, `${r.seeks} seeks, worst ${Math.round(r.worst * 1000)} ms`);
});

test('Song file: offset and count-in, the song starts when the chart reaches its first beat', () => {
  const r = runSong({ lag: 0.02, offset: 1.5, countInBars: 1, seconds: 6 });
  check(r.seeks <= 2 && r.worst < 0.03, `${r.seeks} seeks, worst ${Math.round(r.worst * 1000)} ms`);
});

test('Song file: loop wraps take the song back too', () => {
  const c = grooveChart();
  const r = runSong({ lag: 0.02, seconds: 12, loop: { loop: true, loopStart: c.bars[1].t, loopEnd: c.bars[2].end } });
  check(r.worst < 0.05, `worst drift after wraps ${Math.round(r.worst * 1000)} ms`);
  note(`${r.seeks} seeks over 12 s with ${Math.floor((12 - 0.06) / 4)} loop wraps`);
});

test('Metronome: subdivisions stay even with an uneven timer, across tempo and time signature changes', () => {
  const D = 480, notes = [{ tick: 0, key: 36, vel: 100 }, { tick: D * 4 * 6, key: 36, vel: 100 }];
  const c = C.buildChart({ title: 't', division: D, tempos: [{ tick: 0, uspq: 500000 }, { tick: D * 8, uspq: 400000 }], timeSigs: [{ tick: 0, num: 4, den: 4 }, { tick: D * 4 * 3, num: 6, den: 8 }], markers: [], notes });
  const e = engine(c, { metroSub: 2, drums: false });
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const clicks = []; e.ensure(); const orig = e._click.bind(e); e._click = (when, accent, ci, sub) => { clicks.push(e.chartTimeAtCtx(when)); orig(when, accent, ci, sub); };
  e.play(0);
  while (e.ctx.currentTime < c.duration) { e.ctx.currentTime += 0.005 + rnd() * 0.1; e._schedule(); }
  const ts = clicks.filter(t => t < c.bars[c.bars.length - 1].t - 1e-6).sort((a, b) => a - b);
  check(new Set(ts.map(t => t.toFixed(6))).size === ts.length, 'no click twice');
  const want = c.beats.filter(b => b.t < c.bars[c.bars.length - 1].t - 1e-6).length * 2;
  check(ts.length === want, `${ts.length} clicks, expected ${want}`);
});

test('Count-in display keeps counting down after a speed change', () => {
  const c = grooveChart(), e = engine(c, { countInBars: 1 });
  e.play(0); e.ctx.currentTime = 0.06 + 0.6; e._schedule();   // 1 beat and a bit in
  e.setRate(0.5);
  e.ctx.currentTime += 0.5; e._schedule();                       // half a beat later at half speed
  const ci = e.countIn();
  check(ci && ci.remaining === 3, `remaining ${ci && ci.remaining}`);
});

test('Pausing during the count-in keeps the start point', () => {
  const c = grooveChart(), e = engine(c, { countInBars: 1 });
  e.play(c.bars[4].t); e.ctx.currentTime = 1.0; e._schedule();
  e.pause();
  near(e.pausedAt, c.bars[4].t, 1e-9, 'start point after pausing in the count-in');
});
