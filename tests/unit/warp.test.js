// Sync map (chart time <-> song time warp), the engine's follow(), and YouTube as the master clock.
'use strict';
const { load, test, check, near } = require('../lib/harness');

const w = load();
const { makeWarp, warpOk, Engine } = w.PocketAudio;
const C = w.PocketChart, X = w.PocketExternal;

test('Warp: no points is chart time plus the offset', () => {
  const m = makeWarp([], 0.25);
  near(m.toSong(10), 10.25, 1e-9, 'toSong'); near(m.toChart(10.25), 10, 1e-9, 'toChart'); near(m.slopeAt(3), 1, 1e-9, 'slope');
});

test('Warp: one point is a plain shift (song intro before bar 1)', () => {
  const m = makeWarp([{ c: 2, s: 14.5 }], 0);
  near(m.toSong(2), 14.5, 1e-9, 'at the point'); near(m.toSong(100), 112.5, 1e-9, 'far later'); near(m.toChart(14.5), 2, 1e-9, 'inverse');
  check(m.ratio === 1, 'no tempo change');
});

test('Warp: two points stretch, and the stretch carries on past both ends', () => {
  // The recording takes 1.6% longer than the chart between the points.
  const m = makeWarp([{ c: 2, s: 10 }, { c: 202, s: 213.2 }], 0);
  near(m.slopeAt(50), 1.016, 1e-9, 'slope');
  near(m.toSong(102), 10 + 100 * 1.016, 1e-9, 'between');
  near(m.toSong(0), 10 - 2 * 1.016, 1e-9, 'before the first point');
  near(m.toSong(250), 213.2 + 48 * 1.016, 1e-9, 'after the last point');
  for (const c of [-5, 0, 2, 77.7, 202, 300]) near(m.toChart(m.toSong(c)), c, 1e-9, `round trip at ${c}`);
});

test('Warp: three points give each stretch its own tempo', () => {
  const m = makeWarp([{ c: 0, s: 5 }, { c: 100, s: 103 }, { c: 200, s: 205 }], 0.02);
  near(m.slopeAt(50), 0.98, 1e-9, 'first stretch'); near(m.slopeAt(150), 1.02, 1e-9, 'second stretch');
  near(m.toSong(100), 103.02, 1e-9, 'joins at the middle point (plus offset)');
  for (const s of [0, 5, 60, 103, 150, 205, 260]) near(m.toSong(m.toChart(s)), s, 1e-9, `inverse at ${s}`);
  // order of the input doesn't matter
  near(makeWarp([{ c: 200, s: 205 }, { c: 0, s: 5 }, { c: 100, s: 103 }], 0.02).toSong(150), m.toSong(150), 1e-9, 'unsorted input');
});

test('Warp: points that run backwards or at a silly tempo are refused', () => {
  check(warpOk([{ c: 0, s: 5 }, { c: 10, s: 15.2 }]), 'a normal pair');
  check(!warpOk([{ c: 0, s: 5 }, { c: 10, s: 4 }]), 'song going backwards');
  check(!warpOk([{ c: 0, s: 5 }, { c: 10, s: 40 }]), '3x slower');
  check(!warpOk([{ c: 0, s: 5 }, { c: 0.01, s: 5.5 }]), 'two points on top of each other');
});

function chart120() {
  const notes = []; for (let i = 0; i < 800; i++) notes.push({ tick: i * 480, key: 36, vel: 100 });
  return C.buildChart({ title: 't', division: 480, tempos: [{ tick: 0, uspq: 500000 }], timeSigs: [{ tick: 0, num: 4, den: 4 }], markers: [], notes });
}

test('Engine.follow: small errors ease out, big ones jump, no note plays twice', () => {
  const e = new Engine(); e.chart = chart120(); e.ensure(); e.opts.countInBars = 0;
  const hits = []; const od = e._drum.bind(e); e._drum = (when, n) => { hits.push(n.t); od(when, n); };
  e.play(10);
  let target = 10;
  for (let t = 0; t < 4; t += 1 / 60) { e.ctx.currentTime = t; target = 10 + t - 0.02; e.follow(target, 1); e._schedule(); }
  near(e.chartTimeAtCtx(e.ctx.currentTime), target, 0.003, 'a 20 ms error eased out within 4 s');
  // A 60 ms step back: jump, without doubles
  const before = hits.length;
  const t0 = e.ctx.currentTime;
  e.follow(e.chartTimeAtCtx(t0) - 0.06, 1, 0.05);
  for (let t = t0; t < t0 + 2; t += 1 / 60) { e.ctx.currentTime = t; e._schedule(); }
  const dup = hits.filter((x, i) => hits.indexOf(x) !== i);
  check(dup.length === 0, `notes scheduled twice: ${dup.length}`);
  check(hits.length > before, 'kept playing');
  // Rate 0 holds the chart (YouTube buffering)
  const held = e.chartTimeAtCtx(e.ctx.currentTime);
  e.follow(held, 0, 1e9);
  e.ctx.currentTime += 1; e._schedule();
  near(e.chartTimeAtCtx(e.ctx.currentTime), held, 1e-6, 'held while buffering');
});

function fakeVideo() {
  const p = { state: 5, t: 0, rate: 1, dur: 600, seeks: 0, plays: 0, now: 0, stallUntil: 0 };
  Object.assign(p, {
    getPlayerState: () => p.state, getDuration: () => p.dur, getPlaybackRate: () => p.rate, setPlaybackRate: (r) => { p.rate = r; },
    getAvailablePlaybackRates: () => [0.25, 0.5, 0.75, 1, 1.25, 1.5], setVolume() {}, unMute() {}, mute() {},
    seekTo: (t) => { p.t = t; p.seeks++; p.stallUntil = p.now + 0.12; }, playVideo: () => { p.state = 1; p.plays++; p.stallUntil = Math.max(p.stallUntil, p.now + 0.12); },
    pauseVideo: () => { p.state = 2; },
    getCurrentTime: () => Math.floor(p.t * 17) / 17,   // reported in steps, as measured in Brave
    advance(dt) { const from = p.now; p.now += dt; if (p.state === 1) p.t += Math.max(0, p.now - Math.max(from, p.stallUntil)) * p.rate; },
  });
  return p;
}

test('YouTube as the clock: a recording 1.6% slower than the chart, with an intro, stays within 30 ms', () => {
  const e = new Engine(); e.chart = chart120(); e.ensure(); e.opts.countInBars = 0;
  // Song bar 1 is at 12 s in the video, and the band plays 1.6% slower than the chart.
  e.warp = makeWarp([{ c: 0, s: 12 }, { c: 300, s: 12 + 300 * 1.016 }], 0);
  const yt = new X.YouTubeSource(null); const p = fakeVideo(); yt.player = p; yt.ready = true;
  w.setPerfNow(0); e.play(0); yt.start(e.warp.toSong(0), 1);
  const errs = []; let seeksAfter = 0;
  for (let t = 0; t < 90; t += 1 / 60) {
    e.ctx.currentTime = t; w.setPerfNow(t * 1000); p.advance(1 / 60);
    yt.sync(e); e._schedule();
    if (t > 3) { errs.push(Math.abs(e.warp.toSong(e.chartTimeAtCtx(t)) - p.t)); if (t < 3.02) seeksAfter = p.seeks; }
  }
  const worst = Math.max(...errs);
  check(worst < 0.03, `worst gap between video and chart ${Math.round(worst * 1000)} ms`);
  check(p.seeks === seeksAfter, `video seeked ${p.seeks - seeksAfter} more times while playing (it should lead, not be chased)`);
});

test('YouTube as the clock: scrubbing the video moves the chart; a chart loop moves the video', () => {
  const e = new Engine(); e.chart = chart120(); e.ensure(); e.opts.countInBars = 0;
  const yt = new X.YouTubeSource(null); const p = fakeVideo(); yt.player = p; yt.ready = true;
  w.setPerfNow(0); e.play(0); yt.start(0, 1);
  const run = (a, b) => { for (let t = a; t < b; t += 1 / 60) { e.ctx.currentTime = t; w.setPerfNow(t * 1000); p.advance(1 / 60); yt.sync(e); e._schedule(); } };
  run(0, 5);
  p.t += 30;   // you drag the video's own progress bar forward 30 s
  run(5, 8);
  near(e.chartTimeAtCtx(e.ctx.currentTime), p.t, 0.03, 'chart followed the video');
  // Loop bars 20-21: the chart wraps, the video is sent back with it.
  e.opts.loop = true; e.opts.loopStart = e.chart.bars[19].t; e.opts.loopEnd = e.chart.bars[21].t;
  e.seek(e.chart.bars[19].t);
  run(8, 20);
  const c = e.chartTimeAtCtx(e.ctx.currentTime);
  check(c >= e.opts.loopStart - 0.05 && c < e.opts.loopEnd + 0.05, `chart inside the loop (${c.toFixed(2)})`);
  near(p.t, c, 0.06, 'video with it');
});
