// Backing track: the MIDI file's other instruments play along with the chart.
'use strict';
const { load, test, check, near } = require('../lib/harness');
const { ev, file } = require('../lib/smf');

const w = load();
const C = w.PocketChart;
const D = 480, BAR = D * 4;   // 120 BPM: a beat is 0.5 s, a bar 2 s

// Bar 1: bass and guitar only. Bars 2-3: drums too. Bar 4: an outro with no drums.
function song() {
  const tempo = [ev.tempo(0, 120), ev.timeSig(0, 4, 4)];
  const drums = [];
  for (let b = 1; b <= 2; b++) for (let k = 0; k < 4; k++) { const t = b * BAR + k * D; drums.push(ev.on(t, k % 2 ? 38 : 36), ev.off(t + 60, k % 2 ? 38 : 36)); }
  const bass = [ev.program(0, 33, 1), ev.cc(0, 7, 80, 1)];
  for (let b = 0; b < 4; b++) bass.push(ev.on(b * BAR, 40, 100, 1), ev.off(b * BAR + BAR, 40, 1));
  const gtr = [ev.program(0, 30, 2), ev.on(BAR, 64, 90, 2), ev.onZero(BAR + D, 64, 2), ev.program(2 * BAR, 0, 2), ev.on(2 * BAR, 60, 90, 2), ev.off(2 * BAR + D, 60, 2)];
  return new Uint8Array(file({ tracks: [tempo, drums, bass, gtr] }));
}

test('Backing: other instruments come with their lengths, instruments and volumes; drums stay out', () => {
  const { chart } = C.fromMidiBytes(song(), 'song', null);
  const B = chart.backing;
  check(chart.notes.length === 8, `8 drum notes, got ${chart.notes.length}`);
  check(B.length === 6, `6 backing notes, got ${B.length}`);
  check(B.every(n => n.ch !== 9), 'no drum-channel notes in the backing');
  const bass = B.filter(n => n.ch === 1);
  near(bass[0].end - bass[0].t, 2, 1e-6, 'bass note lasts a bar');
  check(bass.every(n => n.prog === 33 && n.vol === 80), 'bass keeps program 33 and volume 80');
  const g = B.filter(n => n.ch === 2);
  near(g[0].end - g[0].t, 0.5, 1e-6, 'note-on with velocity 0 ends the guitar note');
  check(g[0].prog === 30 && g[1].prog === 0, 'a program change mid-song applies to later notes');
});

test('Backing: bars and length cover an outro after the drums stop; skipping the intro moves the backing too', () => {
  const { chart } = C.fromMidiBytes(song(), 'song', null);
  check(chart.bars.length >= 4, `4 bars kept, got ${chart.bars.length}`);
  near(chart.duration, 8, 0.01, 'song length runs to the end of the outro');
  C.trimLeadIn(chart);
  near(chart.trimmed.sec, 2, 1e-6, 'one bar trimmed');
  const bass = chart.backing.filter(n => n.ch === 1);
  near(bass[0].t, -2, 1e-6, 'intro bass moved before bar 1');
  near(bass[1].t, 0, 1e-6, 'bar 2 bass is now at 0');
});

function engineFor(chart, opts = {}) {
  const e = new w.PocketAudio.Engine();
  e.chart = chart; Object.assign(e.opts, { metronome: false, countInBars: 0, drums: false }, opts);
  e.ensure();
  const voices = [];
  const orig = e._voice.bind(e);
  e._voice = (when, dur, n, held) => { voices.push({ when, dur, n, held: !!held }); orig(when, dur, n, held); };
  return { e, voices };
}
function run(e, until) { const ctx = e.ctx; while (ctx.currentTime < until) { ctx.currentTime += 0.025; e._schedule(); } }

test('Backing: plays in time, at the practice speed, and can be turned off', () => {
  const { chart } = C.fromMidiBytes(song(), 'song', null);
  let { e, voices } = engineFor(chart);
  e.play(0); run(e, 5);
  const t0 = voices[0].when;
  check(voices.length === 5, `5 notes in the first 5 s, got ${voices.length}`);
  near(voices[1].when - t0, 2, 1e-6, 'second bass note one bar later');
  near(voices[0].dur, 2, 1e-6, 'held for its full length');
  ({ e, voices } = engineFor(chart)); e.setRate(0.5); e.play(0); run(e, 5);
  near(voices[1].when - voices[0].when, 4, 1e-6, 'at 50% speed the bar takes 4 s');
  near(voices[0].dur, 4, 1e-6, 'and notes last twice as long');
  ({ e, voices } = engineFor(chart, { backing: false })); e.play(0); run(e, 5);
  check(voices.length === 0, 'off: nothing plays');
  ({ e, voices } = engineFor(chart)); e.setBackingHold(true); e.play(0); run(e, 5);
  check(voices.length === 0, 'with a recording attached: nothing plays');
  check(e.backBus.gain.value === 0, 'backing bus muted while held');
});

test('Backing: a seek brings back notes already sounding, and loops cut notes at the loop end', () => {
  const { chart } = C.fromMidiBytes(song(), 'song', null);
  let { e, voices } = engineFor(chart);
  e.play(3); run(e, 0.5);
  const held = voices.filter(v => v.held);
  check(held.length === 1 && held[0].n.ch === 1, 'the bass note from bar 2 comes back in after starting mid-bar');
  near(held[0].dur, 1, 1e-6, 'for the rest of its length');
  ({ e, voices } = engineFor(chart, { loop: true, loopStart: 0, loopEnd: 3 }));
  e.play(0); run(e, 6);
  const bar2 = voices.find(v => v.n.ch === 1 && Math.abs(v.n.t - 2) < 1e-6);
  near(bar2.dur, 1, 1e-6, 'the bar 2 bass note stops at the loop end');
  check(voices.filter(v => v.n.ch === 1 && v.n.t === 0).length >= 2, 'the loop plays bar 1 again');
});

test('Backing: Guitar Pro files bring their other tracks too', () => {
  const wa = load({ alphaTab: true });
  const { fixture } = require('../lib/harness');
  const r = wa.PocketChart.fromScoreBytes(new Uint8Array(fixture('gp', 'basic.gp')), 'basic', null);
  check(r.chart.backing.length > 0, 'the non-drum track is in the backing');
  check(r.chart.backing.every(n => n.ch !== 9), 'no percussion in the backing');
  near(r.chart.backing[0].t, 0, 1e-6, 'lines up with the drums');
});
