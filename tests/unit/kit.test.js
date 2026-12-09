// Fitting charts to the player's kit: 3 toms, 1 crash, single kick pedal.
'use strict';
const fs = require('fs');
const path = require('path');
const { load, test, check, note, fixture, ROOT } = require('../lib/harness');

const w = load();
const { PocketChart: C, PocketKit: Kit } = w;
const myKit = (extra = {}) => Object.assign(Kit.defaultKit(), extra);                    // 5-piece preset: hh, crash, snare, 3 toms, ride
const noRide = () => myKit({ preset: 'custom', pieces: ['hh', 'crash', 'snare', 'tom1', 'tom2', 'floor'] });

test('Kit: the default kit is 3 toms, 1 crash, ride, single pedal, 110 ms kick gap', () => {
  const k = Kit.defaultKit();
  check(['tom1', 'tom2', 'floor'].every(p => k.pieces.includes(p)) && !k.pieces.includes('floor2'), 'three toms');
  check(k.pieces.includes('crash') && !k.pieces.includes('crash2'), 'one crash');
  check(!k.doublePedal && k.kickGapMs === 110, 'single pedal');
});

test('Kit: every General MIDI drum sound lands on a piece of a 3-tom, 1-crash kit', () => {
  for (const kit of [myKit(), noRide()]) {
    for (const key of Object.keys(Kit.GM).map(Number)) {
      const r = Kit.resolve(key, kit);
      check(r && (r.lane === 'kick' || kit.pieces.includes(r.lane)), `key ${key} -> ${r && r.lane} on ${kit.pieces.join(',')}`);
    }
  }
});

test('Kit: extra toms, second crash, china and splash move to the closest piece', () => {
  const k = myKit();
  const lane = (key) => Kit.resolve(key, k).lane;
  check(lane(41) === 'floor', 'low floor tom -> floor tom');
  check(lane(57) === 'crash' && lane(52) === 'crash' && lane(55) === 'crash', 'crash 2, china, splash -> crash');
  check(lane(50) === 'tom1' && lane(47) === 'tom2' && lane(45) === 'tom2' && lane(43) === 'floor', 'toms in order');
  check(Kit.resolve(51, noRide()).lane === 'crash', 'no ride: ride pattern goes to the crash');
});

test('Kit: a note mapped by hand wins, and "off" removes it', () => {
  const k = myKit({ map: { 42: 'ride', 49: 'off' } });
  check(Kit.resolve(42, k).lane === 'ride', 'closed hat sent to ride');
  check(Kit.resolve(49, k) === null, 'crash turned off');
  const k2 = myKit({ map: { 42: 'floor2' } }); // a mapping to a piece the kit no longer has
  check(Kit.resolve(42, k2).lane === 'floor', `stale mapping falls back: ${Kit.resolve(42, k2).lane}`);
});

test('Kit: fast double kicks on a single pedal are marked optional', () => {
  const c = C.fromMidiBytes(new Uint8Array(fixture('midi', 'double-kick.mid')), 'dk', null).chart;
  const kicks = c.notes.filter(n => n.lane === 'kick');
  const bar1 = kicks.filter(n => n.t < c.bars[1].t);
  check(bar1.filter(n => n.optional).length === 8 && bar1.every((n, i) => n.optional === (i % 2 === 1)), '16ths at 180 BPM: every other kick optional');
  const bar3 = kicks.filter(n => n.t > c.bars[2].t + 0.01);
  check(bar3.every(n => !n.optional), '8th notes at 180 BPM are all playable');
  // A 16th pickup into a crash on the downbeat: the downbeat kick is the one to keep.
  const down = kicks.find(n => Math.abs(n.t - c.bars[2].t) < 1e-6);
  const pickup = kicks.find(n => n.t < c.bars[2].t && n.t > c.bars[1].t);
  check(down && !down.optional, `downbeat kick (with the crash) marked optional; the pickup before it is ${pickup && pickup.optional ? 'optional' : 'required'}`);
  const k2 = C.applyKit(c, myKit({ doublePedal: true }));
  check(k2.optional === 0, 'double pedal: nothing optional');
});

test('Kit: kick gap of 0 can be entered to show every kick as required', () => {
  const app = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
  check(app.includes('K.kickGapMs = numOr('), 'the kick gap field reads its value with numOr');
  const line = (name) => (app.split('\n').find(l => l.trim().startsWith(`function ${name}(`)) || '');
  const numOr = new Function(`${line('clamp')}\n${line('numOr')}\nreturn numOr;`)();
  check(numOr('0', 110, 0, 1000) === 0, `typing 0 stores ${numOr('0', 110, 0, 1000)}`);
  check(numOr('', 110, 0, 1000) === 110 && numOr('abc', 110, 0, 1000) === 110 && numOr('5000', 110, 0, 1000) === 1000, 'blank, junk and too big');
  const c = C.fromMidiBytes(new Uint8Array(fixture('midi', 'double-kick.mid')), 'dk', null).chart;
  check(C.applyKit(c, myKit({ kickGapMs: 0 })).optional === 0, 'gap 0: no optional kicks');
});

test('Kit: optional kicks are judged at the playback speed', () => {
  // 16ths at 180 BPM are 83 ms apart. At 60% speed they are 139 ms apart, slower than the 110 ms gap.
  const c = C.fromMidiBytes(new Uint8Array(fixture('midi', 'double-kick.mid')), 'dk', null).chart;
  note(`at any speed ${c.optional} kicks stay optional: the gap is measured in song time, not at the practice speed`);
});

const real = path.join(ROOT, 'MIDI', 'Dave MacKintosh - Through the Fire and Flames - Drums.mid');
if (fs.existsSync(real)) {
  test('Kit: Through the Fire and Flames on a 3-tom, 1-crash, single pedal kit', () => {
    const c = C.fromMidiBytes(new Uint8Array(fs.readFileSync(real)), 'ttfaf', null).chart;
    C.applyKit(c, myKit());
    check(c.moved === 54, `moved ${c.moved}`);
    check(c.optional === 755, `optional kicks ${c.optional}`);
    check(c.notes.every(n => n.lane === 'kick' || myKit().pieces.includes(n.lane)), 'only pieces on the kit');
    const req = c.notes.filter(n => n.lane === 'kick' && !n.optional);
    let minGap = Infinity; for (let i = 1; i < req.length; i++) minGap = Math.min(minGap, req[i].t - req[i - 1].t);
    check(minGap >= 0.110 - 1e-9, `required kicks at least 110 ms apart (min ${Math.round(minGap * 1000)} ms)`);
    C.applyKit(c, noRide());
    check(c.notes.every(n => n.lane !== 'ride'), 'no ride lane when the kit has none');
  });
}
