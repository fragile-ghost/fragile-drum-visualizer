// Runs every test in tests/unit. Usage: node tests/run.js [filter]
// Fixtures are rebuilt first if they are missing (node tests/gen-fixtures.js rebuilds them on purpose).
'use strict';
const fs = require('fs');
const path = require('path');

if (!fs.existsSync(path.join(__dirname, 'fixtures', 'midi', 'format1.mid'))) require('./gen-fixtures');
const { results } = require('./lib/harness');
const filter = process.argv[2] ? new RegExp(process.argv[2], 'i') : null;

for (const f of fs.readdirSync(path.join(__dirname, 'unit')).filter(f => f.endsWith('.test.js')).sort()) {
  if (filter && !filter.test(f)) continue;
  require(path.join(__dirname, 'unit', f));
}

let fail = 0;
for (const r of results) {
  if (!r.ok) fail++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`);
  for (const n of r.notes) console.log(`        ${n}`);
}
console.log(`\n${results.length - fail} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
