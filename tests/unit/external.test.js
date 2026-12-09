// Song sync helpers: time parsing, YouTube links, and the YouTube player clock follower.
'use strict';
const { load, test, check, near } = require('../lib/harness');

const w = load();
const X = w.PocketExternal;
const { PocketChart: C, PocketAudio: A } = w;

test('Time fields: m:ss, seconds, h:mm:ss and bad input', () => {
  const cases = { '1:23.456': 83.456, '83.4': 83.4, '1:02:03': 3723, '0:05': 5, '': null, 'abc': null, '1:2:3:4': null, '-5': null, ' 2:00 ': 120 };
  for (const [s, v] of Object.entries(cases)) {
    const got = X.parseTime(s);
    check(v == null ? got == null : Math.abs(got - v) < 1e-9, `"${s}" -> ${got}`);
  }
  check(X.fmtTime(59.9996, true) === '1:00.000', X.fmtTime(59.9996, true));
  check(X.fmtTime(-2.5, true) === '-0:02.500', X.fmtTime(-2.5, true));
  check(X.fmtTime(125.9) === '2:05', X.fmtTime(125.9));
});

test('YouTube links in all the usual shapes', () => {
  const id = 'dQw4w9WgXcQ';
  const urls = [id, `https://www.youtube.com/watch?v=${id}`, `https://youtu.be/${id}?si=abc`, `https://m.youtube.com/watch?app=desktop&v=${id}&t=30`,
    `https://music.youtube.com/watch?v=${id}&list=RD`, `https://www.youtube.com/shorts/${id}`, `https://www.youtube-nocookie.com/embed/${id}`, `https://www.youtube.com/live/${id}`];
  for (const u of urls) check(X.parseYouTube(u) === id, u);
  check(X.parseYouTube('https://vimeo.com/123') === null, 'not YouTube');
});

// Fake IFrame player whose clock moves while playing; seeks land `lag` seconds late.
function fakePlayer(lag) {
  const p = { state: 5, t: 0, rate: 1, dur: 300, seeks: 0, plays: 0, now: 0, stallUntil: 0 };
  Object.assign(p, {
    getPlayerState: () => p.state, getDuration: () => p.dur, getPlaybackRate: () => p.rate, setPlaybackRate: (r) => { p.rate = r; },
    getAvailablePlaybackRates: () => [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2], setVolume() {}, unMute() { p.muted = false; }, mute() { p.muted = true; },
    seekTo: (t) => { p.t = t; p.seeks++; p.stallUntil = p.now + lag; }, playVideo: () => { p.state = 1; p.plays++; p.stallUntil = Math.max(p.stallUntil, p.now + lag); },
    pauseVideo: () => { p.state = 2; },
    getCurrentTime: () => Math.floor(p.t * 4) / 4, // the API reports time in coarse steps
    advance(dt) { const from = p.now; p.now += dt; if (p.state === 1) p.t += Math.max(0, p.now - Math.max(from, p.stallUntil)) * p.rate; },
  });
  return p;
}
function ytRun({ countInBars = 0, seconds = 20, lag = 0.1, settle = 3 }) {
  const notes = []; for (let i = 0; i < 400; i++) notes.push({ tick: i * 480, key: 36, vel: 100 });
  const chart = C.buildChart({ title: 't', division: 480, tempos: [{ tick: 0, uspq: 500000 }], timeSigs: [{ tick: 0, num: 4, den: 4 }], markers: [], notes });
  const e = new A.Engine(); e.chart = chart; e.ensure(); e.opts.countInBars = countInBars;
  const yt = new X.YouTubeSource(null); const p = fakePlayer(lag); yt.player = p; yt.ready = true;
  w.setPerfNow(0); e.play(0);
  yt.start(e.anchors[0].chart + e.opts.songOffset, e.rate); // what the Play button does
  const startedInClick = p.plays > 0 || p.seeks > 0; // played, or cued up, inside the click
  const errs = [];
  for (let t = 0; t < seconds; t += 1 / 60) {
    e.ctx.currentTime = t; w.setPerfNow(t * 1000); p.advance(1 / 60);
    yt.sync(e);
    if (p.state === 1 && t > settle) errs.push(p.t - e.chartTimeAtCtx(t));
  }
  return { startedInClick, muted: !!p.muted, seeks: p.seeks, worst: Math.max(...errs.map(Math.abs)), mean: errs.reduce((s, x) => s + x, 0) / errs.length };
}

test('YouTube: starts inside the Play click and settles in sync', () => {
  const r = ytRun({});
  check(r.startedInClick, 'video started from the click');
  check(r.worst < 0.2, `worst drift once settled ${Math.round(r.worst * 1000)} ms, ${r.seeks} seeks`);
});

test('YouTube: with a count-in the video still starts inside the Play click', () => {
  // Browsers only allow a video to start with sound from a click or key press.
  const r = ytRun({ countInBars: 1 });
  check(r.startedInClick, 'with a count-in the video is started later from the animation loop, not the click (may be blocked or muted)');
  check(!r.muted, 'sound back on once the song starts');
  check(r.worst < 0.2, `worst drift ${Math.round(r.worst * 1000)} ms`);
});

test('YouTube: slow seeks (300 ms) settle instead of re-seeking every second', () => {
  const r = ytRun({ lag: 0.3, seconds: 30, settle: 10 });
  check(r.seeks <= 4, `${r.seeks} seeks in 30 s`);
  check(r.worst < 0.2, `worst drift once settled ${Math.round(r.worst * 1000)} ms`);
});
