const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
const rename = s => s
  // the two escaped spellings upstream's installer tests use
  .replace(/codegr(\\+u0061)ph/g, 'graphc$1ll').replace(/code(\$\{BS\}u0067)raph/g, () => 'graph${BS}u0063all')
  .replace(/CodeGraph/g, 'GraphCall').replace(/Codegraph/g, 'Graphcall')
  .replace(/codeGraph/g, 'graphCall').replace(/codegraph/g, 'graphcall')
  .replace(/CODEGRAPH/g, 'GRAPHCALL').replace(/CODE_GRAPH/g, 'GRAPH_CALL');
const text = s => {
  const kept = [];                       // upstream issue/PR links must keep pointing upstream
  s = s.replace(/colbymchenry\/codegraph(\/(issues|pull)\/\d+|#\d+)/g, m => `\u0001${kept.push(m) - 1}\u0001`);
  s = s.replace('https://telemetry.getcodegraph.com/v1/events', 'https://telemetry.invalid/v1/events')
       .replace(/@colbymchenry\/codegraph/g, 'graphcall')
       .replace(/colbymchenry\/codegraph/g, 'hossein-webdev/graphcall');
  return rename(s).replace(/\u0001(\d+)\u0001/g, (_, i) => kept[i]);
};
const files = git('ls-files', '-z').split('\0').filter(Boolean);
for (const f of files) {
  if (/^(CHANGELOG\.md|LICENSE|README\.md)$/.test(f) || !fs.existsSync(f) || !fs.statSync(f).isFile()) continue;
  const buf = fs.readFileSync(f);
  if (buf.includes(0) && /\.(wasm|png|jpg|gif|woff2?|ico|node|gz|zip)$/i.test(f)) continue;
  const old = buf.toString('utf8');
  if (!Buffer.from(old, 'utf8').equals(buf)) { if (/codegraph/i.test(old)) console.log('skipped non-utf8:', f); continue; }
  const next = text(old);
  if (next !== old) fs.writeFileSync(f, next);
}
let moved = 0;
for (const f of files) {
  const to = rename(f);
  if (to === f || !fs.existsSync(f)) continue;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  git('mv', f, to); moved++;
}
console.log('paths renamed:', moved);
