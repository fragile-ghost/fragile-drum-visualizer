// Guitar Pro import through alphaTab.
'use strict';
const { load, test, check, near, fixture } = require('../lib/harness');

const w = load({ alphaTab: true });
const C = w.PocketChart;
const open = (name, track) => C.fromScoreBytes(new Uint8Array(fixture('gp', name)), name, track);
const quiet = (fn) => { const e = console.error; console.error = () => {}; try { return fn(); } finally { console.error = e; } };

test('GP: a basic file opens with title, bars, sections and only the drum track', () => {
  const r = open('basic.gp');
  const c = r.chart;
  check(c.title === 'Pocket Tests – Basic Beat', c.title);
  check(c.bars.length === 4, `bars ${c.bars.length}`);
  check(c.sections.map(s => s.name).join() === 'Intro,Verse', 'sections');
  check(c.raw.length === 41, `raw ${c.raw.length} (guitar notes would add more)`);
  check(r.sources.length === 1 && r.sources[0].label === 'Drums', 'only the drum track offered');
  const lanes = new Set(c.notes.map(n => n.lane));
  check(['kick', 'snare', 'hh', 'crash', 'tom1', 'floor'].every(l => lanes.has(l)), [...lanes].join());
});

test('GP: repeats are played out, repeated sections are numbered, tempo and time signature changes hold', () => {
  const c = open('repeats.gp').chart;
  check(c.bars.length === 9, `bars ${c.bars.length}`);
  check(c.sections.map(s => s.name).join('|') === 'Verse|Verse (2)|Verse (3)|Chorus|Chorus (2)', c.sections.map(s => s.name).join('|'));
  near(c.bars[6].bpm, 140, 0.01, 'chorus tempo');
  check(c.bars[7].num === 3 && c.bars[7].den === 4, '3/4 bar');
  near(c.bars[1].t, 2.4, 1e-6, 'bar 2 at 100 BPM');
  // First note of every bar lands on its bar line.
  const firsts = c.bars.map(b => c.notes.find(n => n.t >= b.t - 1e-6));
  check(firsts.every((n, i) => n && Math.abs(n.t - c.bars[i].t) < 1e-6), 'notes start on bar lines');
});

test('GP: two drum tracks can be switched', () => {
  const r = open('two-drum-tracks.gp');
  check(r.sources.length === 2, 'both offered');
  const r2 = open('two-drum-tracks.gp', r.sources[1].value);
  check(r2.selected === r.sources[1].value && r2.chart.notes.every(n => n.lane === 'tom1' || n.lane === 'floor'), 'second track has the toms only');
});

test('GP: files with no drums or broken files give a clear error', () => {
  const err = (f) => quiet(() => { try { open(f); return null; } catch (e) { return e.message; } });
  check(/No drum track/.test(err('no-drums.gp')), 'no drums');
  const t = err('truncated.gp'), n = err('not-gp.gp');
  check(t && n, 'broken files throw');
  check(!/Unexpected end of data within reader/.test(t + n), `message shown to the player: "${t}"`);
});

test('GP: Guitar Pro drum articulations (ride edge, half hat, rimshot, chokes) map onto the kit', () => {
  const c = open('gp-articulations.gp').chart;
  check(c.unmapped === 0, `unmapped ${c.unmapped}`);
  check(c.raw.length === 24, `raw ${c.raw.length}`);
});

test('GP: fast doubles at 200 BPM are marked optional for a single pedal', () => {
  const c = open('fast-doubles.gp').chart;
  check(c.optional === 4, `optional ${c.optional}`);
});
