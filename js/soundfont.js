// SoundFont 2 (.sf2) reader and voice lookup, for playing the backing track and the chart's drums with
// recorded instrument samples instead of the built-in synth.
// parseSf2(bytes) -> SoundFont: { name, presets, kits, zonesFor(bank, prog, key, vel), buffer(ctx, sample) }
(function () {
  'use strict';

  // Generator numbers we use (SF2 spec section 8.1.2).
  const G = {
    startOffs: 0, endOffs: 1, startLoopOffs: 2, endLoopOffs: 3, startCoarse: 4, initialFc: 8, filterQ: 9, endCoarse: 12,
    pan: 17, delayVol: 33, attackVol: 34, holdVol: 35, decayVol: 36, sustainVol: 37, releaseVol: 38,
    instrument: 41, keyRange: 43, velRange: 44, startLoopCoarse: 45, attenuation: 48, endLoopCoarse: 50,
    coarseTune: 51, fineTune: 52, sampleID: 53, sampleModes: 54, scaleTuning: 56, exclusiveClass: 57, rootKey: 58,
  };
  // Generators that are ranges, not amounts (kept as [lo, hi]).
  const RANGE = new Set([G.keyRange, G.velRange]);
  // Preset-level generators that don't add to the instrument's value.
  const NOT_ADDITIVE = new Set([G.startOffs, G.endOffs, G.startLoopOffs, G.endLoopOffs, G.startCoarse, G.endCoarse,
    G.startLoopCoarse, G.endLoopCoarse, G.keyRange, G.velRange, G.sampleModes, G.exclusiveClass, G.rootKey, G.sampleID, G.instrument]);
  const DEFAULTS = { [G.initialFc]: 13500, [G.delayVol]: -12000, [G.attackVol]: -12000, [G.holdVol]: -12000,
    [G.decayVol]: -12000, [G.releaseVol]: -12000, [G.scaleTuning]: 100, [G.rootKey]: -1 };

  function parseSf2(input) {
    const d = input instanceof Uint8Array ? input : new Uint8Array(input);
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const id = (p) => String.fromCharCode(d[p], d[p + 1], d[p + 2], d[p + 3]);
    if (d.length < 12 || id(0) !== 'RIFF' || id(8) !== 'sfbk') throw new Error("it isn't a SoundFont (.sf2) file.");
    const chunks = {};
    let name = '';
    // Walk RIFF > LIST(INFO | sdta | pdta) > chunks.
    const walk = (p, end) => {
      while (p + 8 <= end) {
        const cid = id(p), len = dv.getUint32(p + 4, true), body = p + 8;
        const stop = Math.min(body + len, end);
        if (cid === 'LIST') walk(body + 4, stop);
        else {
          chunks[cid] = { p: body, len: stop - body };
          if (cid === 'INAM') name = text(d, body, stop - body);
        }
        p = body + len + (len & 1);
      }
    };
    walk(12, d.length);
    for (const need of ['phdr', 'pbag', 'pgen', 'inst', 'ibag', 'igen', 'shdr', 'smpl']) {
      if (!chunks[need]) throw new Error(need === 'smpl' ? 'this SoundFont has no sample data (compressed .sf3 files are not supported).' : 'this SoundFont is damaged.');
    }
    const recs = (cid, size, fn) => { const c = chunks[cid], out = []; for (let p = c.p; p + size <= c.p + c.len; p += size) out.push(fn(p)); return out; };
    const phdr = recs('phdr', 38, (p) => ({ name: text(d, p, 20), prog: dv.getUint16(p + 20, true), bank: dv.getUint16(p + 22, true), bag: dv.getUint16(p + 24, true) }));
    const pbag = recs('pbag', 4, (p) => dv.getUint16(p, true));
    const pgen = recs('pgen', 4, (p) => gen(dv, p));
    const inst = recs('inst', 22, (p) => ({ name: text(d, p, 20), bag: dv.getUint16(p + 20, true) }));
    const ibag = recs('ibag', 4, (p) => dv.getUint16(p, true));
    const igen = recs('igen', 4, (p) => gen(dv, p));
    const shdr = recs('shdr', 46, (p) => ({
      name: text(d, p, 20), start: dv.getUint32(p + 20, true), end: dv.getUint32(p + 24, true),
      loopStart: dv.getUint32(p + 28, true), loopEnd: dv.getUint32(p + 32, true), rate: dv.getUint32(p + 36, true),
      root: d[p + 40], corr: dv.getInt8(p + 41), type: dv.getUint16(p + 44, true),
    }));
    const smpl = chunks.smpl;
    const nSamples = smpl.len >> 1;

    // Zones of a preset or instrument: [{ gens: Map }], the first one global if it has no instrument / sample.
    const zonesOf = (bags, gens, from, to, terminal) => {
      const zones = [];
      let global = null;
      for (let b = from; b < to && b + 1 < bags.length; b++) {
        const z = new Map();
        for (let g = bags[b]; g < bags[b + 1] && g < gens.length; g++) z.set(gens[g].op, gens[g]);
        if (!z.has(terminal)) { if (b === from) global = z; continue; }
        zones.push(z);
      }
      return { global, zones };
    };
    const instruments = inst.slice(0, -1).map((x, i) => Object.assign(zonesOf(ibag, igen, x.bag, inst[i + 1].bag, G.sampleID), { name: x.name }));
    const presets = phdr.slice(0, -1).map((x, i) => Object.assign(zonesOf(pbag, pgen, x.bag, phdr[i + 1].bag, G.instrument), { name: x.name, bank: x.bank, prog: x.prog }));
    const byId = new Map(presets.map(p => [p.bank * 128 + p.prog, p]));

    const inRange = (z, op, v) => { const r = z && z.get(op); return !r || (v >= r.lo && v <= r.hi); };
    const amount = (z, op) => { const r = z && z.get(op); return r ? r.amount : undefined; };

    function findPreset(bank, prog) {
      return byId.get(bank * 128 + prog) || (bank === 128 ? byId.get(128 * 128) : byId.get(prog)) || null;
    }
    // Everything needed to play one key: [{ sample, gens: { op: value } }], one entry per layer.
    const cache = new Map();
    function zonesFor(bank, prog, key, vel) {
      const ck = ((bank * 128 + prog) * 128 + key) * 128 + vel;
      if (cache.has(ck)) return cache.get(ck);
      const out = [];
      const pr = findPreset(bank, prog);
      if (pr) for (const pz of pr.zones) {
        if (!inRange(pz, G.keyRange, key) || !inRange(pz, G.velRange, vel)) continue;
        const ins = instruments[amount(pz, G.instrument)];
        if (!ins) continue;
        if (!inRange(pr.global, G.keyRange, key)) continue;
        for (const iz of ins.zones) {
          if (!inRange(iz, G.keyRange, key) || !inRange(iz, G.velRange, vel)) continue;
          const sample = shdr[amount(iz, G.sampleID)];
          if (!sample || sample.end <= sample.start || sample.end > nSamples || (sample.type & 0x8000)) continue;
          const gens = Object.assign({}, DEFAULTS);
          for (const z of [ins.global, iz]) if (z) for (const [op, g] of z) gens[op] = RANGE.has(op) ? [g.lo, g.hi] : g.amount;
          for (const z of [pr.global, pz]) if (z) for (const [op, g] of z) {
            if (NOT_ADDITIVE.has(op)) continue;
            gens[op] = (gens[op] || 0) + g.amount;
          }
          out.push({ sample, gens });
        }
      }
      if (cache.size > 20000) cache.clear();
      cache.set(ck, out);
      return out;
    }

    // One AudioBuffer per sample, made the first time it plays.
    const buffers = new Map();
    function buffer(ctx, s) {
      let b = buffers.get(s);
      if (b && b.ctx === ctx) return b.buf;
      const rate = Math.max(3000, Math.min(192000, s.rate || 44100));
      const buf = ctx.createBuffer(1, s.end - s.start, rate);
      const out = buf.getChannelData(0);
      for (let i = 0, p = smpl.p + s.start * 2; i < out.length; i++, p += 2) out[i] = dv.getInt16(p, true) / 32768;
      buffers.set(s, { ctx, buf });
      return buf;
    }

    const kits = presets.filter(p => p.bank === 128).map(p => ({ prog: p.prog, name: p.name })).sort((a, b) => a.prog - b.prog);
    return { name: name || 'SoundFont', presets: presets.length, kits, zonesFor, buffer, hasPreset: (bank, prog) => byId.has(bank * 128 + prog), G };
  }

  function gen(dv, p) {
    return { op: dv.getUint16(p, true), amount: dv.getInt16(p + 2, true), lo: dv.getUint8(p + 2), hi: dv.getUint8(p + 3) };
  }
  function text(d, p, n) {
    let s = '';
    for (let i = 0; i < n && d[p + i]; i++) s += String.fromCharCode(d[p + i]);
    return s.trim();
  }

  // Seconds from SF2 timecents.
  const tc = (v) => (v <= -12000 ? 0 : Math.pow(2, v / 1200));

  window.PocketSoundFont = { parseSf2, G, tc };
})();
