// YouTube error handling and the refresh-proof storage layer.
'use strict';
const { load, test, check } = require('../lib/harness');

const w = load();
const X = w.PocketExternal;

test('YouTube: links pasted with HTML-escaped ampersands still parse', () => {
  check(X.parseYouTube('https://www.youtube.com/watch?feature=share&amp;v=dQw4w9WgXcQ&amp;t=30') === 'dQw4w9WgXcQ', '&amp; before v=');
  check(X.parseYouTube('https://www.youtube.com/watch?v=dQw4w9WgXcQ&amp;list=RD') === 'dQw4w9WgXcQ', '&amp;list after v=');
});

test('YouTube: every error says what went wrong and what to try', () => {
  for (const code of [2, 5, 100, 101, 150, 152, 153, 'network', 'timeout', 999]) {
    const m = X.errorText(code);
    check(typeof m === 'string' && m.length > 30, `message for ${code}`);
  }
  check(/another upload/i.test(X.errorText(150)) && /External player/.test(X.errorText(150)), '150 suggests another upload or External player');
  check(/start\.bat/.test(X.errorText(153)), '153 points to start.bat');
  check(/blocker/i.test(X.errorText('timeout')), 'timeout mentions blockers');
});

function fake() {
  const p = { state: 5, t: 0, muted: false, plays: 0 };
  Object.assign(p, {
    getPlayerState: () => p.state, getDuration: () => 300, getPlaybackRate: () => 1, setPlaybackRate() {},
    getAvailablePlaybackRates: () => [0.5, 1, 1.5], setVolume() {}, unMute() { p.muted = false; }, mute() { p.muted = true; },
    seekTo: (t) => { p.t = t; }, playVideo: () => { p.state = 3; p.plays++; }, pauseVideo: () => { p.state = 2; }, getCurrentTime: () => p.t,
  });
  return p;
}

test('YouTube: a loaded video is test-played silently, so a blocked one fails before you press play', () => {
  const yt = new X.YouTubeSource(null); const p = fake(); yt.player = p; yt.ready = true;
  yt._afterReady();
  check(p.plays === 1 && p.muted, 'probe plays muted');
  p.state = 1; p.t = 0.4; yt._probed(1);
  check(p.state === 2 && p.t === 0 && !p.muted, 'probe stops, rewinds and unmutes once it plays');
  // A blocked video reports its error during the probe
  const yt2 = new X.YouTubeSource(null); const p2 = fake(); yt2.player = p2; yt2.ready = true;
  let got = null; yt2.onError = (m, c) => { got = c; };
  yt2._afterReady(); yt2._fail(150);
  check(got === 150 && yt2.error && yt2.error.code === 150, 'error kept on the source');
  check(!yt2._probing, 'probe ends on error');
  const e = { playing: true, ctx: { currentTime: 5 }, opts: { songOffset: 0 }, chartTimeAtCtx: (t) => t, currentRate: () => 1 };
  const before = p2.plays; yt2.sync(e);
  check(p2.plays === before, 'no retry loop on a video that cannot play');
});

test('YouTube: pressing play during the probe keeps the video playing', () => {
  const yt = new X.YouTubeSource(null); const p = fake(); yt.player = p; yt.ready = true;
  yt._afterReady();
  yt.start(2, 1);
  p.state = 1; yt._probed(1);
  check(p.state === 1, 'not paused by the probe');
  check(!p.muted, 'sound on');
});

test('Storage: with no IndexedDB, calls return promises instead of throwing', () => {
  const S = w.PocketStore;
  let threw = false, ps = [];
  try { ps = [S.get('chart'), S.put('chart', { name: 'x' }), S.del('chart')]; } catch (e) { threw = true; }
  check(!threw, 'no exception');
  check(ps.length === 3 && ps.every(p => p && typeof p.then === 'function'), 'promises returned');
  // They resolve null / false; checked when the run finishes.
  Promise.all(ps).then((r) => { if (!(r[0] === null && r[1] === false && r[2] === false)) { console.log('FAIL  Storage: unavailable storage resolved', JSON.stringify(r)); process.exitCode = 1; } });
});
