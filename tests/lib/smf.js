// Tiny Standard MIDI File writer for building test fixtures, including deliberately odd ones.
'use strict';

function vlq(n) {
  const out = [n & 0x7f];
  while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80);
  return out;
}
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n) => [(n >> 8) & 255, n & 255];
const ascii = (s) => Array.from(Buffer.from(s, 'latin1'));

// Event helpers. Each returns { tick, bytes } where bytes is the event without its delta time.
const ev = {
  on: (tick, key, vel = 100, ch = 9) => ({ tick, bytes: [0x90 | ch, key, vel] }),
  off: (tick, key, ch = 9) => ({ tick, bytes: [0x80 | ch, key, 0] }),
  onZero: (tick, key, ch = 9) => ({ tick, bytes: [0x90 | ch, key, 0] }), // note-off written as note-on vel 0
  program: (tick, prog, ch = 0) => ({ tick, bytes: [0xc0 | ch, prog] }),
  cc: (tick, num, val, ch = 0) => ({ tick, bytes: [0xb0 | ch, num, val] }),
  tempo: (tick, bpm) => { const us = Math.round(60e6 / bpm); return { tick, bytes: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] }; },
  timeSig: (tick, num, den) => ({ tick, bytes: [0xff, 0x58, 4, num, Math.log2(den), 24, 8] }),
  marker: (tick, text) => { const b = ascii(text); return { tick, bytes: [0xff, 0x06, ...vlq(b.length), ...b] }; },
  name: (tick, text) => { const b = ascii(text); return { tick, bytes: [0xff, 0x03, ...vlq(b.length), ...b] }; },
  sysex: (tick, data) => ({ tick, bytes: [0xf0, ...vlq(data.length + 1), ...data, 0xf7] }),
  raw: (tick, bytes) => ({ tick, bytes }),
};

// Encode one track. opts.runningStatus drops repeated channel status bytes.
// opts.runningAcrossMeta keeps running status alive across meta/sysex events (as some sequencers do).
function track(events, opts = {}) {
  const sorted = events.map((e, i) => ({ ...e, i })).sort((a, b) => a.tick - b.tick || a.i - b.i);
  const out = [];
  let last = 0, status = 0;
  for (const e of sorted) {
    out.push(...vlq(e.tick - last)); last = e.tick;
    const b = e.bytes.slice();
    const isChannel = b[0] >= 0x80 && b[0] < 0xf0;
    if (isChannel) {
      if (opts.runningStatus && b[0] === status) b.shift();
      else status = b[0];
    } else if (!opts.runningAcrossMeta) status = 0;
    out.push(...b);
  }
  if (!opts.noEnd) out.push(0, 0xff, 0x2f, 0);
  return out;
}

function chunk(id, body, lenOverride) {
  return [...ascii(id), ...u32(lenOverride != null ? lenOverride : body.length), ...body];
}

// tracks: array of event lists (or already-encoded byte arrays via { bytes }).
function file({ format = 1, division = 480, tracks, trackOpts = {}, extraChunks = [] }) {
  const out = chunk('MThd', [...u16(format), ...u16(tracks.length), ...u16(division)]);
  for (const c of extraChunks) out.push(...chunk(c.id, c.body));
  for (const t of tracks) out.push(...chunk('MTrk', Array.isArray(t) ? track(t, trackOpts) : t.bytes));
  return Buffer.from(out);
}

module.exports = { vlq, u32, u16, ascii, ev, track, chunk, file };
