// Cutting empty bars before the first drum note, so bar 1 lines up with a recording's drums.
'use strict';
const { load, test, check, near } = require('../lib/harness');
const w = load();
const C = w.PocketChart;

const D = 480, BAR = 4 * D;
function src(extra) {
  const notes = [];
  for (let b = 3; b < 8; b++) for (let k = 0; k < 4; k++) notes.push({ tick: b * BAR + k * D, key: k % 2 ? 38 : 36, vel: 100 });
  return Object.assign({ title: 't', division: D, timeSigs: [{ tick: 0, num: 4, den: 4 }], markers: [], notes,
    tempos: [{ tick: 0, uspq: 500000 }] }, extra);
}

test('Trim: 3 empty bars are cut, the first drum bar becomes bar 1 at 0 s', () => {
  const c = C.buildChart(src());
  check(C.leadInBars(c) === 3, 'found 3 lead-in bars');
  const n = c.bars.length, first = c.notes[0].t;
  C.trimLeadIn(c);
  check(c.trimmed.bars === 3, 'reports 3'); near(c.trimmed.sec, 6, 1e-9, '3 bars at 120 BPM');
  check(c.bars.length === n - 3, 'bar count'); check(c.bars[0].i === 0 && c.bars[0].t === 0, 'bar 1 at 0');
  near(c.notes[0].t, first - 6, 1e-9, 'notes moved'); near(c.notes[0].t, 0, 1e-9, 'first note at 0');
  check(c.beats[0].t === 0 && c.beats[0].bar === 0 && c.beats.every(b => b.t >= 0), 'beats moved and renumbered');
  check(c.barAt(0.1).i === 0, 'barAt uses the new bars');
});

test('Trim: a tempo change inside the cut bars still sets the tempo of the new bar 1', () => {
  // 120 BPM for bar 1, then 90 BPM from bar 2 (inside the cut region).
  const c = C.buildChart(src({ tempos: [{ tick: 0, uspq: 500000 }, { tick: BAR, uspq: 666667 }] }));
  C.trimLeadIn(c);
  near(c.trimmed.sec, 2 + 2 * 4 * 60 / 90, 1e-3, 'cut length uses both tempos');
  near(c.startBpm, 90, 0.01, 'start BPM'); near(c.bpmAt(0), 90, 0.01, 'bar 1 BPM');
  near(c.notes[1].t, 60 / 90, 1e-3, 'beat spacing at 90 BPM');
});

test('Trim: a section that starts in the cut bars carries on into bar 1', () => {
  const c = C.buildChart(src({ markers: [{ tick: 0, text: 'Intro' }, { tick: 5 * BAR, text: 'Verse' }] }));
  C.trimLeadIn(c);
  check(c.sections.length === 2 && c.sections[0].name === 'Intro' && c.sections[0].bar === 0, 'intro at bar 1');
  check(c.sections[1].bar === 2 && c.sections[0].endBar === 1, 'verse at bar 3');
});

test('Trim: nothing to cut leaves the chart alone; the demo and a pickup bar are kept', () => {
  const c = C.buildChart(src({ notes: [{ tick: D * 3, key: 36, vel: 100 }, { tick: BAR, key: 38, vel: 100 }] }));
  const t0 = c.notes[0].t; C.trimLeadIn(c);
  check(c.trimmed.bars === 0 && c.notes[0].t === t0, 'a note in bar 1 means no cut');
  const d = C.makeDemo(); C.trimLeadIn(d); check(d.trimmed.bars === 0, 'demo untouched');
});
