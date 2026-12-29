// Runs the Make It My Own checks in Node. stdin: [{text, cols}] or [{request}] -> JSON on stdout
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'src'), read = f => readFileSync(join(src, f), 'utf8');
const { SC, Mine } = new Function(read('engine.js') + read('mine.js') + '\nreturn { SC, Mine };')();
const out = JSON.parse(readFileSync(0, 'utf8')).map(job => {
  if (job.request) return Mine.request(job.request, read('mine_format.txt'));
  const got = Mine.read(job.text); if (got.error) return got;
  const c = Mine.check(got.setup, job.cols); if (c.error) return c;
  if (job.csv) { const [cols, ...rows] = job.csv, t = SC.clean({ cols, rows, nums: rows.map((_, i) => i + 2), colors: new Map() }, c.setup.steps).table; c.ready = SC.prepare(t, { fields: c.setup.fields.map(f => ({ ...f, source: f.source || '' })) }).ready; }
  return c;
});
process.stdout.write(JSON.stringify(out));
