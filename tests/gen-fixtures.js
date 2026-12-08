// Writes the edge-case MIDI and Guitar Pro files used by the tests into tests/fixtures/.
// Run: node tests/gen-fixtures.js
'use strict';
const fs = require('fs');
const path = require('path');
const { ev, file, chunk, u16, track } = require('./lib/smf');

const OUT = path.join(__dirname, 'fixtures');
const MID = path.join(OUT, 'midi'), GP = path.join(OUT, 'gp');
fs.mkdirSync(MID, { recursive: true }); fs.mkdirSync(GP, { recursive: true });
const D = 480, BAR = D * 4;
const put = (name, buf) => fs.writeFileSync(path.join(MID, name), buf);

// A plain rock beat: hats on 8ths, kick 1 & 3, snare 2 & 4. Returns events for `bars` bars from `start`.
function rock(bars, { start = 0, ch = 9, withOff = true } = {}) {
  const e = [];
  for (let b = 0; b < bars; b++) {
    const o = start + b * BAR;
    const hit = (t, k, v = 100) => { e.push(ev.on(t, k, v, ch)); if (withOff) e.push(ev.off(t + 60, k, ch)); };
    for (let k = 0; k < 8; k++) hit(o + k * D / 2, 42, k % 2 ? 70 : 100);
    hit(o, 36); hit(o + 2 * D, 36); hit(o + D, 38, 110); hit(o + 3 * D, 38, 110);
  }
  return e;
}
const conductor = (bpm = 120, extra = []) => [ev.name(0, 'Conductor'), ev.tempo(0, bpm), ev.timeSig(0, 4, 4), ...extra];

// ---------- broken or empty files ----------
put('empty.mid', Buffer.alloc(0));
put('not-midi.mid', Buffer.from('This is a text file renamed to .mid\n'));
put('header-only.mid', Buffer.from([...Buffer.from('MThd'), 0, 0, 0, 6, 0, 1, 0, 0, 1, 0xe0]));
put('no-notes.mid', file({ tracks: [conductor()] }));
{
  const good = file({ tracks: [conductor(), rock(8)] });
  put('truncated.mid', good.subarray(0, Math.floor(good.length * 0.6))); // a half-finished download
}
{
  // Second track claims to be 2 GB long but the file ends right after its first events.
  const head = file({ tracks: [conductor()] });
  const body = track(rock(1), { noEnd: true });
  const hdr = Buffer.from(head); hdr[11] = 2; // ntrks = 2
  put('huge-chunk-length.mid', Buffer.concat([hdr, Buffer.from(chunk('MTrk', body, 0x7fffffff))]));
}
put('smpte.mid', file({ division: 0xe728, tracks: [conductor(), rock(2)] })); // -25 fps, 40 ticks/frame
put('zero-division.mid', file({ division: 0, tracks: [conductor(), rock(2)] }));
put('timesig-zero.mid', file({ tracks: [[ev.tempo(0, 120), ev.timeSig(0, 0, 4)], rock(2)] }));
put('tempo-zero.mid', file({ tracks: [[ev.raw(0, [0xff, 0x51, 3, 0, 0, 0]), ev.timeSig(0, 4, 4)], rock(2)] }));

// ---------- format and channel layouts ----------
put('format0.mid', file({ format: 0, tracks: [[...conductor(), ...rock(4), ev.program(0, 33, 1), ev.on(0, 40, 90, 1)]] }));
put('format1.mid', file({ format: 1, tracks: [conductor(), rock(4), [ev.program(0, 33, 1), ev.on(0, 40, 90, 1)]] }));
{
  // No channel 10. Drums written on channel 1, bass on channel 2 with more notes.
  const bass = []; for (let i = 0; i < 64; i++) bass.push(ev.on(i * D / 2, 40 + (i % 5), 90, 1), ev.off(i * D / 2 + 200, 40 + (i % 5), 1));
  put('no-ch10.mid', file({ tracks: [conductor(), rock(4, { ch: 0 }), bass] }));
}
put('drums-two-tracks.mid', file({ tracks: [conductor(), rock(4).filter(e => e.bytes[1] !== 36), rock(4).filter(e => e.bytes[1] === 36)] }));
put('tempo-in-drum-track.mid', file({ tracks: [[ev.name(0, 'Empty conductor')], [ev.tempo(0, 90), ev.timeSig(0, 4, 4), ...rock(4)]] }));
put('extra-chunk.mid', file({ tracks: [conductor(), rock(2)], extraChunks: [{ id: 'XFIH', body: [1, 2, 3, 4, 5, 6, 7] }] }));

// ---------- tempo and time signatures ----------
{
  // Accelerando: a new tempo every beat from 80 to 200 BPM over 16 bars, and a time signature tour.
  const evs = [ev.timeSig(0, 4, 4)];
  for (let i = 0; i < 64; i++) evs.push(ev.tempo(i * D, 80 + i * 120 / 63));
  put('tempo-ramp.mid', file({ tracks: [evs, rock(16)] }));
  const sigs = [[4, 4], [7, 8], [3, 4], [5, 4], [6, 8], [12, 8], [2, 2], [4, 4]];
  const te = [ev.tempo(0, 120)], de = [];
  let tick = 0;
  for (const [n, dd] of sigs) {
    te.push(ev.timeSig(tick, n, dd));
    const len = n * D * 4 / dd;
    de.push(ev.on(tick, 49, 110), ev.off(tick + 60, 49)); // crash on every downbeat
    for (let k = 1; k < n; k++) de.push(ev.on(tick + k * D * 4 / dd, 42, 90), ev.off(tick + k * D * 4 / dd + 60, 42));
    tick += len;
  }
  de.push(ev.on(tick, 36, 100), ev.off(tick + 60, 36));
  put('timesig-tour.mid', file({ tracks: [te, de] }));
}
{
  // 2/4 pickup bar, then 4/4, and a later time signature event that lands mid-bar (a sloppy export).
  const te = [ev.tempo(0, 120), ev.timeSig(0, 2, 4), ev.timeSig(D * 2, 4, 4), ev.timeSig(D * 2 + BAR * 2 + D, 3, 4)];
  const de = [ev.on(0, 38, 100), ev.on(D, 38, 100)];
  for (let b = 0; b < 6; b++) de.push(ev.on(D * 2 + b * BAR, 49, 110)); // a crash every 4/4 downbeat
  put('timesig-midbar.mid', file({ tracks: [te, de] }));
}
put('tempo-duplicates.mid', file({ tracks: [[ev.tempo(0, 100), ev.tempo(0, 140), ev.tempo(BAR, 90), ev.tempo(BAR, 120), ev.timeSig(0, 4, 4)], rock(3)] }));

// ---------- notes ----------
put('notes-at-zero.mid', file({ tracks: [conductor(), [ev.on(0, 49, 120), ev.on(0, 36, 120), ev.on(0, 38, 120), ev.on(0, 42, 90), ...rock(2, { start: BAR })]] }));
put('overlap-zero-length.mid', file({ tracks: [conductor(), [
  ev.on(0, 38, 100), ev.off(0, 38),                 // zero length
  ev.on(D, 38, 100), ev.on(D + 10, 38, 90),           // overlapping same key, 10 ticks apart
  ev.off(D + 20, 38), ev.off(D + 30, 38),
  ev.off(2 * D, 42), ev.on(2 * D, 42, 80),            // off before on
  ev.onZero(3 * D, 36), ev.on(3 * D, 36, 100),        // vel-0 note-on (= note-off) then a real hit
  ev.on(4 * D, 49, 110), ev.on(4 * D, 57, 110),       // two crashes at once (merge onto one crash)
]] }));
{
  const keys = [0, 21, 22, 26, 27, 31, 33, 34, 58, 60, 61, 62, 69, 70, 75, 76, 77, 80, 81, 82, 91, 127];
  const de = keys.map((k, i) => ev.on(i * D, k, 100));
  de.push(ev.on(keys.length * D, 38, 1), ev.on(keys.length * D + D, 38, 127));
  put('unusual-notes.mid', file({ tracks: [conductor(), de] }));
}
{
  // 10 minutes at 240 BPM: 32nd-note hats, 16th double kicks, snare backbeat. About 20k notes.
  const de = []; const bars = 600;
  for (let b = 0; b < bars; b++) {
    const o = b * BAR;
    for (let k = 0; k < 32; k++) de.push(ev.on(o + k * D / 8, 42, 80 + (k % 4) * 10));
    for (let k = 0; k < 16; k++) de.push(ev.on(o + k * D / 4, 36, 100));
    de.push(ev.on(o + D, 38, 115), ev.on(o + 3 * D, 38, 115));
  }
  put('long-dense.mid', file({ tracks: [conductor(240), de] }));
}
put('running-status.mid', file({ tracks: [conductor(), rock(4, { withOff: true })], trackOpts: { runningStatus: true } }));
{
  // Running status kept alive across marker events: legal-ish files that lenient readers accept.
  const de = [ev.marker(0, 'Verse'), ...rock(2, { withOff: false }), ev.marker(BAR * 2, 'Chorus'), ...rock(2, { start: BAR * 2, withOff: false })];
  put('running-status-across-meta.mid', file({ tracks: [conductor(), de], trackOpts: { runningStatus: true, runningAcrossMeta: true } }));
}
put('misc-events.mid', file({ tracks: [conductor(), [
  ev.sysex(0, [0x7e, 0x7f, 0x09, 0x01]), ev.raw(0, [0xa9, 38, 40]), ev.raw(0, [0xd9, 50]), ev.raw(0, [0xe9, 0, 64]),
  ev.cc(0, 7, 100, 9), ev.program(0, 0, 9), ...rock(2),
  ev.raw(BAR, [0xf7, 2, 1, 2]),
]] }));
put('late-start.mid', file({ tracks: [conductor(), rock(2, { start: BAR * 300 })] })); // drums enter after 10 minutes

// ---------- sections ----------
put('markers.mid', file({ tracks: [conductor(120, [
  ev.marker(0, 'Intro'), ev.marker(BAR * 2, 'Verse'), ev.marker(BAR * 2 + D, 'Mid-bar marker'),
  ev.marker(BAR * 4, ''), ev.marker(BAR * 4, 'Chorus'), ev.marker(BAR * 6, 'Verse'), ev.marker(BAR * 7, 'Refrão ünïcødé'),
  ev.marker(BAR * 50, 'After the end'),
]), rock(8)] }));
{
  // Latin-1 marker text (not valid UTF-8)
  const bytes = [0xff, 0x06, 5, 0x43, 0x6f, 0x64, 0x61, 0xe9];
  put('markers-latin1.mid', file({ tracks: [[ev.tempo(0, 120), ev.timeSig(0, 4, 4), ev.raw(0, bytes)], rock(2)] }));
}

// ---------- single kick pedal: fast doubles ----------
{
  const te = conductor(180), de = [];
  // Bar 1: 16th kicks at 180 BPM (83 ms apart): every other one should be optional.
  for (let k = 0; k < 16; k++) de.push(ev.on(k * D / 4, 36, 100));
  // Bar 2: a 16th pickup kick on the "a" of 4 leading into the downbeat of bar 3.
  de.push(ev.on(BAR, 38, 110), ev.on(BAR + 3 * D + 3 * D / 4, 36, 100));
  de.push(ev.on(BAR * 2, 36, 120), ev.on(BAR * 2, 49, 120));
  // Bar 3: 8th kicks (167 ms): all playable
  for (let k = 0; k < 8; k++) de.push(ev.on(BAR * 2 + D / 2 + k * D / 2, 36, 100));
  put('double-kick.mid', file({ tracks: [te, de] }));
}

// ---------- Guitar Pro (built with alphaTab's own alphaTex reader and GP7 writer) ----------
const at = require(path.join(__dirname, '..', 'vendor', 'alphaTab.min.js'));
function gpFromTex(name, tex) {
  try { gpFromTexInner(name, tex); } catch (e) {
    const msgs = []; for (let x = e; x; x = x.cause) { msgs.push(x.message); const d = x.diagnostics; if (d) for (const m of (d.items || d)) msgs.push(m.message); }
    console.error('Could not build', name + ':', msgs.join(' / ').slice(0, 600));
  }
}
function gpFromTexInner(name, tex) {
  const settings = new at.Settings();
  const imp = new at.importer.AlphaTexImporter();
  imp.initFromString(tex, settings);
  const score = imp.readScore();
  const bytes = new at.exporter.Gp7Exporter().export(score, settings);
  fs.writeFileSync(path.join(GP, name), Buffer.from(bytes));
}
const DRUMS = '\\track "Drums" \\instrument percussion \\articulation K 36 \\articulation S 38 \\articulation H 42 \\articulation C 49 \\articulation T 48 \\articulation F 43';
const GTR = '\\track "Guitar" \\instrument 30';
const beat = '(K H).8 H.8 (S H).8 H.8 (K H).8 H.8 (S H).8 H.8';
const gtrBar = '0.6.2 3.6.2';
gpFromTex('basic.gp', `\\title "Basic Beat" \\artist "Pocket Tests" \\tempo 120
${GTR} ${gtrBar} | ${gtrBar} | ${gtrBar} | ${gtrBar} |
${DRUMS} \\section "Intro" ${beat} | ${beat} | \\section "Verse" ${beat} | (C K).4 T.4 F.4 S.4 |`);
gpFromTex('repeats.gp', `\\title "Repeats" \\tempo 100
${DRUMS} \\section "Verse" \\ro ${beat} | \\rc 3 ${beat} | \\section "Chorus" \\tempo 140 ${beat} | \\ts 3 4 (C K).4 S.4 S.4 | \\ts 4 4 \\section "Chorus" ${beat} |`);
gpFromTex('two-drum-tracks.gp', `\\title "Two Kits" \\tempo 120
${DRUMS} ${beat} | ${beat} |
\\track "Percussion" \\instrument percussion \\articulation T 48 \\articulation F 43 T.4 F.4 T.4 F.4 | T.4 F.4 T.4 F.4 |`);
gpFromTex('no-drums.gp', `\\title "Guitar Only" \\tempo 120 ${GTR} ${gtrBar} | ${gtrBar} |`);
gpFromTex('fast-doubles.gp', `\\title "Doubles" \\tempo 200
${DRUMS} K.16 K.16 S.8 K.16 K.16 S.8 K.16 K.16 S.8 K.16 K.16 S.8 |`);
{
  const good = fs.readFileSync(path.join(GP, 'basic.gp'));
  fs.writeFileSync(path.join(GP, 'truncated.gp'), good.subarray(0, Math.floor(good.length / 2)));
  fs.writeFileSync(path.join(GP, 'not-gp.gp'), Buffer.from('not a guitar pro file'));
}

// Guitar Pro's standard drum kit articulations (as a GP7/GP8 file written by Guitar Pro itself would use them).
gpFromTex('gp-articulations.gp', String.raw`\title "Articulations" \tempo 120
\track "Drums" \instrument percussion \articulation defaults
"Ride (edge)".8 "Ride (edge)".8 "Ride (middle)".8 "Ride (bell)".8 "Hi-Hat (half)".8 "Hi-Hat (closed)".8 "Hi-Hat (open)".8 "Pedal Hi-Hat (hit)".8 |
"Snare (rim shot)".8 "Snare (hit)".8 "Snare (side stick)".8 "Kick (hit)".8 "Kick (hit) 2".8 "Crash high (choke)".8 "China (hit)".8 "Splash (hit)".8 |
"High Floor Tom (hit)".8 "High Tom (hit)".8 "Mid Tom (hit)".8 "Low Tom (hit)".8 "Very Low Tom (hit)".8 "Low Floor Tom (hit)".8 "Ride (middle) 2".8 "Ride (bell) 2".8 |`);

console.log('Fixtures written to', OUT);
