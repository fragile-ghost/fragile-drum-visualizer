// Minimal Standard MIDI File (SMF type 0/1) reader.
// Returns raw events we care about: notes, tempo, time signatures, markers.
(function () {
  'use strict';

  function readMidi(bytes) {
    const d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let p = 0;
    const str = (n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(d[p + i]); p += n; return s; };
    const u32 = () => { const v = (d[p] << 24 | d[p + 1] << 16 | d[p + 2] << 8 | d[p + 3]) >>> 0; p += 4; return v; };
    const u16 = () => { const v = d[p] << 8 | d[p + 1]; p += 2; return v; };
    const vlq = () => { let v = 0, b; do { b = d[p++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };

    if (str(4) !== 'MThd') throw new Error('Not a MIDI file');
    const hlen = u32();
    const format = u16(), ntrks = u16(), division = u16();
    p += hlen - 6;
    if (division & 0x8000) throw new Error('SMPTE-timed MIDI files are not supported');
    if (!division) throw new Error('This MIDI file is damaged (its timing is missing).');

    // programs / volumes: per-channel instrument and volume changes, for playing the other parts as a backing track.
    const out = { format, division, notes: [], tempos: [], timeSigs: [], markers: [], trackNames: [], programs: [], volumes: [] };

    for (let t = 0; t < ntrks && p < d.length; t++) {
      // Skip unknown chunks
      let id = str(4), len = u32();
      while (id !== 'MTrk' && p < d.length) { p += len; id = str(4); len = u32(); }
      // A damaged length can claim more data than the file has; never read past the end.
      const end = Math.min(p + len, d.length);
      let tick = 0, status = 0, runStatus = 0;
      const held = new Map();   // ch*128+key -> notes still sounding (for note lengths)
      const noteOff = (ch, key) => {
        const q = held.get(ch * 128 + key);
        if (q && q.length) { const n = q.shift(); n.dur = Math.max(0, tick - n.tick); }
      };
      while (p < end) {
        tick += vlq();
        let b = d[p];
        if (b & 0x80) { status = b; p++; if (b < 0xf0) runStatus = b; } // else running status
        const type = status & 0xf0, ch = status & 0x0f;
        if (status === 0xff) {
          const mt = d[p++]; const ml = vlq(); const mstart = p; p += ml;
          if (mt === 0x51 && ml === 3) {
            const uspq = d[mstart] << 16 | d[mstart + 1] << 8 | d[mstart + 2];
            if (uspq >= 10000) out.tempos.push({ tick, uspq }); // ignore broken tempos (over 6000 BPM)
          } else if (mt === 0x58 && ml >= 2) {
            const num = d[mstart], dp = d[mstart + 1];
            if (num >= 1 && dp <= 6) out.timeSigs.push({ tick, num, den: Math.pow(2, dp) }); // ignore broken time signatures
          }
          else if (mt === 0x06) out.markers.push({ tick, text: decodeText(d.subarray(mstart, mstart + ml)) });
          else if (mt === 0x03) out.trackNames.push({ track: t, text: decodeText(d.subarray(mstart, mstart + ml)) });
          status = runStatus; // some writers keep running status across meta events
        } else if (status === 0xf0 || status === 0xf7) {
          const sl = vlq(); p += sl; status = runStatus;
        } else if (type === 0x90) {
          const key = d[p++], vel = d[p++];
          if (vel > 0) {
            const n = { tick, ch, key, vel, track: t, dur: null };
            out.notes.push(n);
            const k = ch * 128 + key;
            if (!held.has(k)) held.set(k, []);
            held.get(k).push(n);
          } else noteOff(ch, key);
        } else if (type === 0x80) {
          const key = d[p++]; p++;
          noteOff(ch, key);
        } else if (type === 0xb0) {
          const cc = d[p++], val = d[p++];
          if (cc === 7) out.volumes.push({ tick, ch, val });
        } else if (type === 0xa0 || type === 0xe0) {
          p += 2;
        } else if (type === 0xc0) {
          out.programs.push({ tick, ch, prog: d[p++] & 0x7f });
        } else if (type === 0xd0) {
          p += 1;
        } else {
          // Corrupt data: bail out of this track
          p = end;
        }
      }
      // Notes never released play to the end of their track.
      for (const q of held.values()) for (const n of q) n.dur = Math.max(0, tick - n.tick);
      p = end;
    }
    out.notes.sort((a, b) => a.tick - b.tick || a.key - b.key);
    out.tempos.sort((a, b) => a.tick - b.tick);
    out.timeSigs.sort((a, b) => a.tick - b.tick);
    out.markers.sort((a, b) => a.tick - b.tick);
    out.programs.sort((a, b) => a.tick - b.tick);
    out.volumes.sort((a, b) => a.tick - b.tick);
    return out;
  }

  function decodeText(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim(); }
    catch (e) { return new TextDecoder('latin1').decode(bytes).trim(); }
  }

  window.PocketMidi = { readMidi };
})();
