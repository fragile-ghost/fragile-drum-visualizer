// Seeking anywhere after the tempo has been matched keeps the video and the chart together.
'use strict';
const { load, test, check, near } = require('../lib/harness');
const w = load();
const { makeWarp, fitBeats, tempoFromTaps, Engine } = w.PocketAudio;
const C = w.PocketChart, X = w.PocketExternal;

function chart(bpm, bars) {
  const notes = []; for (let i = 0; i < bars * 4; i++) notes.push({ tick: i * 480, key: 36, vel: 100 });
  return C.buildChart({ title: 't', division: 480, tempos: [{ tick: 0, uspq: Math.round(60e6 / bpm) }], timeSigs: [{ tick: 0, num: 4, den: 4 }], markers: [], notes });
}
function fakeVideo() {
  const p = { state: 5, t: 0, rate: 1, now: 0, stallUntil: 0 };
  Object.assign(p, {
    getPlayerState: () => p.state, getDuration: () => 600, getPlaybackRate: () => p.rate, setPlaybackRate: (r) => { p.rate = r; },
    getAvailablePlaybackRates: () => [0.5, 0.75, 1, 1.25], setVolume() {}, unMute() {}, mute() {},
    seekTo: (t) => { p.t = t; p.stallUntil = p.now + 0.15; }, playVideo: () => { p.state = 1; }, pauseVideo: () => { p.state = 2; },
    getCurrentTime: () => Math.floor(p.t * 17) / 17,
    advance(dt) { const f = p.now; p.now += dt; if (p.state === 1) p.t += Math.max(0, p.now - Math.max(f, p.stallUntil)) * p.rate; },
  });
  return p;
}

test('Seek: 20 random bars after a tempo match, video and chart agree within 20 ms', () => {
  const c = chart(117, 140);
  const e = new Engine(); e.chart = c; e.ensure(); e.opts.countInBars = 1;
  // drums start 6.2 s into the video; the band plays 1.2% slower than the chart; then 3 more points
  e.warp = makeWarp([{ c: 0, s: 6.2 }, { c: c.bars[60].t, s: 6.2 + c.bars[60].t * 1.012 }, { c: c.bars[110].t, s: 6.2 + c.bars[60].t * 1.012 + (c.bars[110].t - c.bars[60].t) * 1.004 }], 0.03);
  const yt = new X.YouTubeSource(null), p = fakeVideo(); yt.player = p; yt.ready = true;
  let T = 0;
  const run = (secs) => { for (const end = T + secs; T < end; T += 1 / 60) { e.ctx.currentTime = T; w.setPerfNow(T * 1000); p.advance(1 / 60); yt.sync(e); e._schedule(); } };
  w.setPerfNow(0); e.play(0); yt.start(e.warp.toSong(e.anchors[0].chart), 1); run(3);
  let rnd = 7; const next = () => (rnd = (rnd * 48271) % 2147483647) / 2147483647;
  const worst = [];
  for (let k = 0; k < 20; k++) {
    const bar = Math.floor(next() * 130);
    e.seek(c.bars[bar].t);
    run(4);   // count-in bar plus settling
    const err = Math.abs(e.warp.toSong(e.chartTimeAtCtx(T)) - p.t);
    worst.push([bar, Math.round(err * 1000)]);
  }
  const bad = worst.filter(x => x[1] > 20);
  check(!bad.length, 'bars over 20 ms (bar, ms): ' + JSON.stringify(bad));
});

test('Tap the beat far from other points does not throw the far end of the song off', () => {
  // The real song is 1% slower than the chart all the way. Drums start at 6 s; you tap 10 beats around bar 12, a bit sloppily.
  const c = chart(117, 140), beat = 60 / 117, slope = 1.01;
  const truth = (ch) => 6 + ch * slope;
  let rnd = 3; const jit = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647 - 0.5) * 0.04;
  const base = makeWarp([{ c: 0, s: 6 }], 0);
  const taps = []; for (let k = 0; k < 10; k++) taps.push(truth(c.bars[12].t + k * beat) + jit());
  const r = tempoFromTaps(fitBeats(taps), c, base);
  check(!!r.lock, 'gives a lock point');
  const warp = makeWarp([{ c: 0, s: 6 }, r.lock], 0);
  const far = c.bars[130].t;
  const err = Math.abs(warp.toSong(far) - truth(far));
  check(err < 0.12, `error at bar 131: ${Math.round(err * 1000)} ms (a bar is ${Math.round(beat * 4000)} ms)`);
});
