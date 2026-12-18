// Sound sets: the SoundFont reader and playing the backing track and drums with it.
'use strict';
const fs = require('fs');
const path = require('path');
const { load, test, check, near, ROOT } = require('../lib/harness');

const w = load();
const SF = w.PocketSoundFont;
const font = (f) => SF.parseSf2(new Uint8Array(fs.readFileSync(path.join(ROOT, 'soundfonts', f))));

test('SoundFont: both bundled sound sets open, with GM instruments and drum kits', () => {
  for (const f of ['TimGM6mb.sf2', 'sonivox.sf2']) {
    const sf = font(f);
    check(sf.presets >= 128, `${f}: ${sf.presets} presets`);
    check(sf.kits.some(k => k.prog === 0), `${f}: has a standard kit`);
    for (const [bank, prog, key] of [[0, 0, 60], [0, 29, 52], [0, 30, 40], [0, 34, 33], [128, 0, 36], [128, 0, 38], [128, 0, 42], [128, 0, 49]]) {
      const z = sf.zonesFor(bank, prog, key, 100);
      check(z.length > 0, `${f}: bank ${bank} program ${prog} key ${key} has a sample`);
    }
  }
  check(font('TimGM6mb.sf2').kits.some(k => k.prog === 16), 'TimGM6mb has the Power (rock) kit');
});

test('SoundFont: a file that is not a SoundFont gives a clear message', () => {
  let msg = '';
  try { SF.parseSf2(new Uint8Array(Buffer.from('not a soundfont at all'))); } catch (e) { msg = e.message; }
  check(/isn't a SoundFont/.test(msg), `message: ${msg}`);
});

test('SoundFont: hi-hats share an exclusive class, so a closed hat cuts off an open one', () => {
  const sf = font('TimGM6mb.sf2');
  const ex = (k) => sf.zonesFor(128, 0, k, 100)[0].gens[SF.G.exclusiveClass] || 0;
  check(ex(42) && ex(42) === ex(46), `closed ${ex(42)} open ${ex(46)}`);
});

function engineWith(sf, style) {
  const e = new w.PocketAudio.Engine();
  e.ensure();
  e.setSoundFont(sf, style);
  const played = [];
  const orig = e._sfNote.bind(e);
  e._sfNote = (...a) => { played.push(a); return orig(...a); };
  return { e, played };
}

test('SoundFont: drums and backing play through it; rock overdrives clean guitars and picks the bass', () => {
  const sf = font('TimGM6mb.sf2');
  const { e, played } = engineWith(sf, { rock: true, kit: 16 });
  e._drum(1, { key: 38, vel: 100, lane: 'snare' });
  check(played.length === 1 && played[0][2] === 128 && played[0][3] === 16 && played[0][4] === 38, 'snare from the Power kit');
  check(played[0][7] === e.drumBus, 'drums go to the drum bus');
  e._voice(1, 0.5, { key: 52, vel: 100, prog: 27, ch: 1 });
  check(played[1][3] === 29, `clean electric guitar played as overdrive (got program ${played[1][3]})`);
  check(played[1][7] === e.ampIn, 'and through the amp');
  e._voice(1, 0.5, { key: 40, vel: 100, prog: 33, ch: 2 });
  check(played[2][3] === 34 && played[2][7] === e.backBus, 'fingered bass played as picked bass');
  check(e.drumComp.ratio.value > 1, 'rock drums are compressed');
  const before = e.ctx.started.length;
  e._voice(1, 0.5, { key: 60, vel: 100, prog: 120, ch: 3 });
  check(e.ctx.started.length === before, 'sound effects are skipped');
});

test('SoundFont: General MIDI plays programs as written; drums can stay on the built-in synth', () => {
  const sf = font('sonivox.sf2');
  const { e, played } = engineWith(sf, { rock: false, kit: 0, drums: false });
  e._voice(1, 0.5, { key: 52, vel: 100, prog: 27, ch: 1 });
  check(played[0][3] === 27, 'program kept');
  check(e.drumComp.ratio.value === 1, 'no drum compression');
  e._drum(1, { key: 36, vel: 100, lane: 'kick' });
  check(played.length === 1, 'drums use the synth');
  e.setSoundFont(null);
  e._voice(2, 0.5, { key: 52, vel: 100, prog: 27, ch: 1 });
  check(played.length === 1, 'built-in synth: no SoundFont notes');
});

test('SoundFont: a note sounds at the right pitch and starts on time', () => {
  const sf = font('TimGM6mb.sf2');
  const { e } = engineWith(sf, { rock: false, kit: 0 });
  const n0 = e.ctx.started.length;
  e._voice(2, 1, { key: 69, vel: 100, prog: 0, ch: 0 });
  const src = e.ctx.started.slice(n0).find(x => x.buffer);
  check(!!src, 'a sample started');
  near(src.startedAt, 2, 1e-9, 'start time');
  const z = sf.zonesFor(0, 0, 69, 100)[0], g = z.gens, root = g[SF.G.rootKey] >= 0 ? g[SF.G.rootKey] : z.sample.root;
  const cents = (69 - root) * g[SF.G.scaleTuning] + (g[SF.G.coarseTune] || 0) * 100 + (g[SF.G.fineTune] || 0) + z.sample.corr;
  near(src.playbackRate.value, Math.pow(2, cents / 1200), 1e-9, 'playback rate for A440');
  check(src.buffer.sampleRate === z.sample.rate, 'buffer at the sample\'s own rate');
});
