// MIDI import: the edge-case fixtures and the two real songs in MIDI/.
'use strict';
const fs = require('fs');
const path = require('path');
const { load, test, check, near, note, fixture, ROOT } = require('../lib/harness');
const { spawnSync } = require('child_process');

const w = load();
const C = w.PocketChart;
const open = (name, ch) => C.fromMidiBytes(new Uint8Array(fixture('midi', name)), name, ch);
const throwsMsg = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };

test('MIDI: broken and empty files give a clear message instead of crashing', () => {
  check(/Not a MIDI file/.test(throwsMsg(() => open('empty.mid'))), 'empty file');
  check(/Not a MIDI file/.test(throwsMsg(() => open('not-midi.mid'))), 'text file renamed .mid');
  check(/no notes/.test(throwsMsg(() => open('header-only.mid'))), 'header only');
  check(/no notes/.test(throwsMsg(() => open('no-notes.mid'))), 'tempo track only');
  check(/SMPTE/.test(throwsMsg(() => open('smpte.mid'))), 'SMPTE timing');
});

test('MIDI: a half-downloaded file opens with the notes it has', () => {
  const r = open('truncated.mid');
  check(r.chart.notes.length > 20 && r.chart.notes.length < 96, `kept ${r.chart.notes.length} notes`);
  check(r.chart.notes.every(n => Number.isFinite(n.t) && n.key >= 0 && n.key <= 127), 'all notes valid');
});

test('MIDI: a corrupt track length does not freeze the page', () => {
  // Run in a child process so a hang can be timed out.
  const src = `const H=require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'harness.js'))});const w=H.load();
    const b=new Uint8Array(H.fixture('midi','huge-chunk-length.mid'));const t=Date.now();
    try{w.PocketChart.fromMidiBytes(b,'x',null)}catch(e){} console.log(Date.now()-t);`;
  const r = spawnSync(process.execPath, ['-e', src], { timeout: 30000, encoding: 'utf8' });
  const ms = +String(r.stdout).trim();
  check(r.status === 0 && ms < 1000, `took ${ms || 'over 30000'} ms (page would be frozen that long)`);
});

test('MIDI: corrupt timing values are rejected or kept sane', () => {
  for (const f of ['zero-division.mid', 'timesig-zero.mid', 'tempo-zero.mid']) {
    let msg = null, chart = null;
    try { chart = open(f).chart; } catch (e) { msg = e.message; }
    if (msg) continue; // a clear error is fine
    const ok = Number.isFinite(chart.duration) && chart.duration > 0.5 && chart.bars.length < 1000 && new Set(chart.notes.map(n => n.t)).size > 3;
    check(ok, `${f}: opened with ${chart.bars.length} bars, duration ${chart.duration}, ${chart.notes.length} notes`);
  }
});

test('MIDI: format 0 and format 1 versions of a song give the same chart', () => {
  const a = open('format0.mid').chart, b = open('format1.mid').chart;
  check(a.notes.length === 48 && b.notes.length === 48, `${a.notes.length} vs ${b.notes.length} notes`);
  check(a.notes.every((n, i) => Math.abs(n.t - b.notes[i].t) < 1e-9 && n.lane === b.notes[i].lane), 'same timing and lanes');
  check(a.bars.length === b.bars.length, 'same bars');
});

test('MIDI: drums come from channel 10, other channels are listed', () => {
  const r = open('format1.mid');
  check(r.selected === 9, 'channel 10 picked');
  check(r.sources.length === 2, 'both channels offered');
});

test('MIDI: with no channel 10 the drum part is picked, not the busier bass part', () => {
  const r = open('no-ch10.mid');
  check(r.selected === 0, `picked channel ${r.selected + 1} (${r.sources.map(s => s.label).join(', ')})`);
  const r2 = open('no-ch10.mid', 0);
  check(r2.chart.notes.length === 48, 'switching to channel 1 gives the drums');
});

test('MIDI: drums split over two tracks on channel 10 are merged', () => {
  check(open('drums-two-tracks.mid').chart.notes.length === 48, 'all 48 hits');
});

test('MIDI: tempo set in the drum track (not track 1) is used', () => {
  const c = open('tempo-in-drum-track.mid').chart;
  near(c.startBpm, 90, 0.01, 'start BPM');
  near(c.bars[1].t, 60 / 90 * 4, 1e-5, 'bar 2 time');
});

test('MIDI: unknown chunks, sysex, aftertouch, pitch bend and running status are read', () => {
  check(open('extra-chunk.mid').chart.notes.length === 24, 'extra chunk');
  check(open('misc-events.mid').chart.notes.length === 24, 'misc events');
  check(open('running-status.mid').chart.notes.length === 48, 'running status');
});

test('MIDI: running status kept across a marker does not lose the rest of the track', () => {
  const c = open('running-status-across-meta.mid').chart;
  check(c.notes.length === 48, `${c.notes.length} of 48 notes`);
  check(c.sections.map(s => s.name).join() === 'Verse,Chorus', 'sections');
});

test('MIDI: many tempo changes keep notes on the beat', () => {
  const c = open('tempo-ramp.mid').chart;
  // Every quarter note in the file has its own tempo; beats must match the snare/kick grid exactly.
  const kicksAndSnares = c.notes.filter(n => n.lane !== 'hh');
  const beatTimes = new Set(c.beats.map(b => b.t.toFixed(6)));
  check(kicksAndSnares.every(n => beatTimes.has(n.t.toFixed(6))), 'kick and snare land on beat lines');
  near(c.bars[0].bpm, 80, 0.01, 'first bar BPM');
  check(c.bars[15].bpm > 180, `last bar BPM ${c.bars[15].bpm}`);
});

test('MIDI: duplicate tempo events at one tick use the last one', () => {
  const c = open('tempo-duplicates.mid').chart;
  near(c.startBpm, 140, 0.01, 'start BPM');
  near(c.bars[1].bpm, 120, 0.01, 'bar 2 BPM');
});

test('MIDI: time signature changes make the right bars and beats', () => {
  const c = open('timesig-tour.mid').chart;
  const sigs = c.bars.slice(0, 8).map(b => `${b.num}/${b.den}`).join(' ');
  check(sigs === '4/4 7/8 3/4 5/4 6/8 12/8 2/2 4/4', sigs);
  const crashes = c.notes.filter(n => n.lane === 'crash').map(n => n.t);
  check(crashes.every((t, i) => Math.abs(t - c.bars[i].t) < 1e-9), 'crash on every downbeat');
  check(c.beats.filter(b => b.bar === 1).length === 7, '7 beats in the 7/8 bar');
});

test('MIDI: a time signature change in the middle of a bar starts a new bar there', () => {
  const c = open('timesig-midbar.mid').chart;
  // The 3/4 event is at 5.5 s. Bar lines after it should follow it.
  const b = c.bars.find(x => x.num === 3);
  near(b ? b.t : -1, 5.5, 1e-6, 'first 3/4 bar starts at the event');
});

test('MIDI: notes at time 0 are kept', () => {
  const c = open('notes-at-zero.mid').chart;
  check(c.notes.filter(n => n.t === 0).length === 4, 'four hits at 0');
});

test('MIDI: overlapping, zero-length and note-off-first notes', () => {
  const c = open('overlap-zero-length.mid').chart;
  check(c.raw.length === 7, `raw ${c.raw.length}`);
  check(c.notes.filter(n => n.lane === 'crash').length === 1, 'two crashes at once on a one-crash kit become one hit');
  const sn = c.notes.filter(n => n.lane === 'snare');
  check(sn.length === 2, `snare hits ${sn.length} (a re-hit 10 ticks later is merged as a doubled-up note)`);
});

test('MIDI: unusual drum note numbers are counted, not crashed on', () => {
  const c = open('unusual-notes.mid').chart;
  check(c.unmapped === 22, `unmapped ${c.unmapped}`);
  const ghost = c.notes.find(n => n.vel === 1), loud = c.notes.find(n => n.vel === 127);
  check(ghost && ghost.ghost && loud && !loud.ghost, 'velocity 1 is a ghost note, 127 is not');
  note('Keys 22 and 26 (hi-hat edge in EZdrummer/Superior-style exports) and GM2 27-34 are dropped as "not in the drum map"');
});

test('MIDI: a long dense file opens quickly', () => {
  const t = Date.now();
  const c = open('long-dense.mid').chart;
  const ms = Date.now() - t;
  check(c.raw.length === 30000, `notes ${c.raw.length}`);
  check(ms < 500, `took ${ms} ms`);
  near(c.duration, 600, 1, 'duration');
});

test('MIDI: drums that start late keep their place in the song', () => {
  const c = open('late-start.mid').chart;
  near(c.notes[0].t, 600, 1e-6, 'first note at 10:00');
});

test('MIDI: markers become sections', () => {
  const c = open('markers.mid').chart;
  check(c.sections.map(s => s.name).join('|') === 'Intro|Verse|Chorus|Verse|Refrão ünïcødé', c.sections.map(s => s.name).join('|'));
  check(c.sections.every(s => s.endBar >= s.bar), 'every section ends at or after it starts');
  check(open('markers-latin1.mid').chart.sections[0].name === 'Codaé', 'Latin-1 text');
});

// ---------- the person's real files ----------
const REAL = [
  { file: 'Dave MacKintosh - Through the Fire and Flames - Drums.mid', bars: 361, raw: 5773, notes: 5526, bpm: 200, dur: 439.98 },
  { file: 'Nirvana - smells like teen spirit.mid', bars: 141, raw: 1929, notes: 1929, bpm: 117, dur: 289.23 },
];
for (const r of REAL) {
  const p = path.join(ROOT, 'MIDI', r.file);
  if (!fs.existsSync(p)) continue;
  test(`Real song: ${r.file}`, () => {
    const res = C.fromMidiBytes(new Uint8Array(fs.readFileSync(p)), r.file, null);
    const c = res.chart;
    check(res.selected === 9, 'channel 10');
    check(c.bars.length === r.bars, `bars ${c.bars.length}`);
    check(c.raw.length === r.raw, `raw notes ${c.raw.length}`);
    check(c.notes.length === r.notes, `notes on the default kit ${c.notes.length}`);
    near(Math.round(c.startBpm), r.bpm, 0, 'start BPM');
    near(c.duration, r.dur, 0.05, 'duration');
    check(c.unmapped === 0, `unmapped ${c.unmapped}`);
    check(c.notes.every((n, i) => i === 0 || n.t >= c.notes[i - 1].t), 'notes in time order');
  });
}
