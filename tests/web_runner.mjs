// Runs the browser engine in Node for tests/test_web_parity.py.
// usage: node web_runner.mjs request.json  ->  JSON on stdout
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'src');
const code = readFileSync(join(src, 'xlsx.js'), 'utf8') + readFileSync(join(src, 'engine.js'), 'utf8');
const { SC, XLSXLite } = new Function(code + '\nreturn { SC, XLSXLite };')();

const out = [];
for (const job of JSON.parse(readFileSync(process.argv[2], 'utf8'))) {
  const t = await SC.load(new Uint8Array(readFileSync(job.file)), job.file, { sheet: job.sheet });
  const p = SC.profile(t), steps = job.steps || SC.defaultSteps(p), c = SC.clean(t, steps);
  const r = { colors: Object.fromEntries(t.colors), header: t.header, cols: t.cols, rows: t.rows, nums: t.nums, blank: t.blank, score: p.score, grade: p.grade,
    types: p.columns.map(x => x.type), issues: p.issues.map(i => [i.code, i.severity, i.column, i.title, i.count, i.fix]),
    steps, clean: { cols: c.table.cols, rows: c.table.rows, nums: c.table.nums, cells: c.cells, records: c.records.map(x => [x.step, x.column, x.changed, x.detail]), removed: c.removed.map(x => [x.row, x.kept, x.reason || '']) },
    near: SC.nearDuplicates(t).pairs.map(x => [x.a, x.b, x.score]) };
  if (job.schema) { const q = SC.prepare(c.table, job.schema, Object.fromEntries(Object.entries(job.lists || {}).map(([k, v]) => [k, new Set(v)]))); r.prepare = { ready: q.ready, fix: q.fix, fixNums: q.fixNums, problems: q.problems.map(x => x.join('; ')), reasons: q.reasons, unused: q.unused, empty: q.empty }; }
  if (job.fields) r.mapping = SC.suggestMapping(job.fields, c.table.cols).map(m => [m.field, m.source, m.reason]);
  if (job.xlsx_out) { const { writeFileSync } = await import('node:fs'); writeFileSync(job.xlsx_out, XLSXLite.write([{ name: 'Data', head: t.cols, rows: t.rows }])); }
  out.push(r);
}
process.stdout.write(JSON.stringify(out));
