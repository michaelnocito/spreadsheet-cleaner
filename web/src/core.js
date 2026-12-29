/* The app's working state and every heavy operation. Runs in a Web Worker when
   the browser allows one, so a big file never freezes the page. */
const Core = (() => {
  'use strict';
  let raw = null, before = null, done = null, prep = null, target = null, bytes = null, fileName = '';
  const lists = new Map(); let listNo = 0; // other files a field is checked against

  const columnValues = (t, name) => { const j = t.cols.indexOf(name); return j < 0 ? [] : t.rows.map(r => r[j]); };
  const meta = () => ({ name: fileName, sheet: raw.sheet, sheets: raw.sheets, header: raw.header, rows: raw.rows.length, cols: raw.cols, blank: raw.blank });

  /* Which rows a finding is about, so "Show rows" can filter the table. */
  function rowsFor(t, issue) {
    const T = SC._t, j = issue.column ? t.cols.indexOf(issue.column) : -1, vals = j < 0 ? [] : t.rows.map(r => r[j]);
    const where = f => t.rows.map((r, i) => i).filter(i => vals[i] !== '' && f(vals[i], i));
    const repeated = keys => { const c = SC.count(keys.filter(Boolean)); return keys.map((k, i) => i).filter(i => keys[i] && c.get(keys[i]) > 1); };
    const type = () => T.infer(vals.map(SC.strip).filter(v => v && !SC.isExcelError(v)));
    switch (issue.code) {
      case 'missing': return t.rows.map((_, i) => i).filter(i => vals[i] === '');
      case 'placeholder': { const s = new Set(['na', 'n/a', 'null', 'none', 'nil', '-', '--', '?', '.']); return t.rows.map((r, i) => i).filter(i => t.rows[i].some(v => s.has(SC.strip(v).toLowerCase()))); }
      case 'excel_errors': return t.rows.map((_, i) => i).filter(i => t.rows[i].some(SC.isExcelError));
      case 'extra_rows': case 'lone_values': { const want = issue.code === 'extra_rows'; return SC.extraRows(t.cols, t.rows).filter(r => r.sure === want).map(r => r.i); }
      case 'row_colors': return t.nums.map((_, i) => i).filter(i => t.colors.has(t.nums[i]));
      case 'short_amounts': return where(SC.isThousands);
      case 'mixed_currency': return where(v => SC.currencyOf(v) !== '');
      case 'wrong_type': { const bad = new Set(type().violations.filter(v => !['integer', 'decimal'].includes(type().type) || !SC.isThousands(v))); return where(v => bad.has(SC.strip(v))); }
      case 'casing': { const g = SC.count([...new Set(vals.map(SC.strip))].map(v => v.toLowerCase())); return where(v => g.get(SC.strip(v).toLowerCase()) > 1); }
      case 'similar_values': { const all = new Set([...Object.keys(issue.fix.map), ...Object.values(issue.fix.map)]); return where(v => all.has(SC.strip(v))); }
      case 'whitespace': return where(v => v !== SC.strip(v) || v.includes('  '));
      case 'broken_encoding': return where(v => T.repairEncoding(v) !== v);
      case 'ambiguous_dates': return where(T.isAmbiguousDate);
      case 'rounded_numbers': return where(v => /^-?\d(\.\d+)?e\+\d+$/i.test(SC.strip(v)));
      case 'lost_zeros': return where(v => /^\d+$/.test(v) && v.length < issue.fix.width);
      case 'duplicate_key': return repeated(vals.map(v => SC.strip(v).toLowerCase()));
      case 'duplicate_rows': return repeated(t.rows.map(r => r.join('\u0001')));
      default: return j < 0 ? [] : where(() => true);
    }
  }

  function fillAuto(cols, tg = target) {
    const open = tg.fields.filter(f => f.auto !== false), taken = new Set(tg.fields.filter(f => f.auto === false).map(f => f.source));
    const m = SC.suggestMapping(open.map(f => f.name), cols.filter(c => !taken.has(c)));
    open.forEach((f, i) => { f.source = m[i].source; f.reason = m[i].source ? m[i].reason : ''; });
  }

  const listsFor = tg => {
    const out = {};
    for (const f of tg.fields) {
      const L = f.lookup && lists.get(f.lookup.ref); if (!L || !L.cols.includes(f.lookup.column)) continue;
      const j = L.cols.indexOf(f.lookup.column); out[f.name] = new Set(L.rows.map(r => SC.strip(r[j])).filter(Boolean));
    }
    return out;
  };

  const ops = {
    async open({ data, name, sheet, headerRow }) {
      if (data) { bytes = new Uint8Array(data); fileName = name; }
      const t = await SC.load(bytes, fileName, { sheet, headerRow });
      if (!t.rows.length) throw new SC.LoadError('No rows were found under the column names. Check the sheet and the header row.');
      raw = t; before = SC.profile(raw); done = prep = null;
      return { file: meta(), before, safe: SC.defaultSteps(before) };
    },
    async fields({ data, name }) {
      const t = await SC.load(new Uint8Array(data), name);
      return t.cols.filter(c => !c.startsWith('(unnamed column'));
    },
    async crosswalk({ data, name }) {
      const t = await SC.load(new Uint8Array(data), name), low = t.cols.map(c => c.toLowerCase());
      if (t.cols.length < 2) throw new SC.LoadError('A value list needs two columns: from and to.');
      const a = Math.max(0, low.indexOf('from')), b = low.includes('to') ? low.indexOf('to') : 1;
      return t.rows.filter(r => r[a] && r[b]).map(r => [SC.unguard(r[a]), SC.unguard(r[b])]);
    },
    /* A second file to check a field against, such as the company list a deal points to. */
    async list({ data, name, field, source }) {
      const t = await SC.load(new Uint8Array(data), name); const ref = ++listNo; lists.set(ref, t);
      const m = SC.suggestMapping([field, source].filter(Boolean), t.cols).find(x => x.source);
      return { ref, cols: t.cols, column: m ? m.source : t.cols[0] };
    },
    run({ steps, target: tg }) {
      done = SC.clean(raw, steps); target = tg; prep = null;
      const after = SC.profile(done.table), out = {
        after, records: done.records.map(({ removed, ...r }) => r), changes: done.changes, cellCount: done.cells.length, removed: done.removed.filter(r => !r.reason).length, extra: done.removed.filter(r => r.reason).length, cols: done.table.cols, rows: done.table.rows.length,
      };
      if (target) {
        fillAuto(done.table.cols);
        prep = SC.prepare(done.table, target, listsFor(target));
        out.target = {
          fields: target.fields.map((f, k) => {
            const j = done.table.cols.indexOf(f.source), bad = prep.badFields.filter(b => b.includes(k)).length; let loose = [];
            if (j >= 0 && f.allowed && f.allowed.length) loose = [...SC.count(done.table.rows.map(r => SC.strip(r[j])).filter(Boolean))].filter(([v]) => !f.allowed.includes(v)).sort((a, b) => b[1] - a[1]).slice(0, 60);
            const L = f.lookup && lists.get(f.lookup.ref);
            return { source: f.source, reason: f.reason, bad, loose, listCols: L ? L.cols : null };
          }),
          ready: prep.ready.length, fix: prep.fix.length, reasons: prep.reasons, unused: prep.unused, empty: prep.empty,
        };
      }
      return out;
    },
    /* What a setup would do, without doing it: Make It My Own shows this before anything changes. */
    trial({ steps, target: tg }) {
      const c = SC.clean(raw, steps); tg = JSON.parse(JSON.stringify(tg)); fillAuto(c.table.cols, tg);
      const p = SC.prepare(c.table, tg, listsFor(tg));
      return { ready: p.ready.length, fix: p.fix.length, reasons: p.reasons.slice(0, 4), changed: c.records.map(r => [r.at, r.changed]),
        fields: tg.fields.map(f => { const have = new Set(columnValues(c.table, f.source).map(SC.strip)); return { source: c.table.cols.includes(f.source) ? f.source : '', unknown: Object.keys(f.map || {}).filter(k => !have.has(SC.strip(k))) }; }) };
    },
    page({ view, offset, limit, issue, reason }) {
      let cols, rows, nums, marks = [], keep = null;
      if (view === 'original') { ({ cols, rows, nums } = raw); }
      else if (view === 'ready' && prep) { cols = prep.fields; rows = prep.ready; nums = prep.readyNums; }
      else if (view === 'fix' && prep) { cols = prep.fields; rows = prep.fix; nums = prep.fixNums; if (reason) keep = rows.map((_, i) => i).filter(i => prep.problems[i].some(p => p.split(':')[0] === reason)); }
      else { ({ cols, rows, nums } = done.table); if (issue) keep = rowsFor(done.table, issue); }
      const total = keep ? keep.length : rows.length, at = (keep || rows.map((_, i) => i)).slice(offset, offset + limit);
      if (view === 'cleaned') {
        const near = new Set(at.map(i => nums[i])), first = new Map();
        for (const [r, c, b] of done.cells) if (near.has(r)) { const k = r + '\u0001' + c; if (!first.has(k)) first.set(k, b); }
        marks = at.map(i => cols.map((c, j) => { const b = first.get(nums[i] + '\u0001' + c); return b !== undefined && b !== rows[i][j] ? b : null; }));
      }
      return { cols, rows: at.map(i => rows[i]), nums: at.map(i => nums[i]), marks, total, offset,
        bad: view === 'fix' ? at.map(i => prep.badFields[i]) : null, notes: view === 'fix' ? at.map(i => prep.problems[i]) : null };
    },
    column({ name }) {
      const vals = columnValues(done.table, name), present = vals.map(SC.strip).filter(Boolean), counts = SC.count(present), same = {};
      for (const g of SC.groupSimilar(present)) for (const v of g.values) same[v] = g.canonical;
      return { total: vals.length, blank: vals.length - present.length, distinct: counts.size,
        values: [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 500).map(([v, n]) => [v, n, same[v] || v]) };
    },
    near() { return SC.nearDuplicates(done.table); },
    export({ what, format, steps, near }) {
      const stem = fileName.replace(/\.[^.]+$/, ''), t = done.table, book = (name, head, rows, mark) => ({ name: `${stem}_${name}.${format}`, data: format === 'xlsx' ? XLSXLite.write([{ name: name.replace(/_/g, ' '), head, rows, mark }]) : SC.toCsv(head, rows, name !== 'load_ready' && name !== 'cleaned') });
      if (what === 'ready') return book('load_ready', prep.fields, prep.ready);
      if (what === 'cleaned') return book('cleaned', t.cols, t.rows);
      if (what === 'fix') { const mark = new Set(); prep.badFields.forEach((b, i) => b.forEach(k => mark.add(`${i}:${k + 2}`))); return book('rows_to_fix', ['source_row', 'problems', ...prep.fields], prep.fix.map((r, i) => [prep.fixNums[i], prep.problems[i].join('; '), ...r]), mark); }
      if (what === 'log') return book('change_log', ['source_row', 'column_name', 'before', 'after', 'step'], [...done.cells, ...done.removed.map(r => [r.row, '(whole row)', r.values.join(' | '), r.reason ? `removed, ${r.reason}` : `removed, duplicate of row ${r.kept}`, r.reason ? 'remove_extra_rows' : 'dedupe_rows'])]);
      if (what === 'setup') return { name: `${stem}_setup.json`, data: JSON.stringify(setup(steps), null, 2) + '\n' };
      if (what === 'report') return { name: `${stem}_report.html`, data: buildReport({ file: meta(), before, after: SC.profile(t), clean: done, prep, target, near, checked: target ? Object.keys(listsFor(target)) : [] }) };
      throw new Error('Unknown export.');
    },
  };
  /* One file that the Python app reads as both its recipe and its target schema. */
  function setup(steps) {
    const out = { version: 1, app: `Spreadsheet Cleaner ${SC.VERSION}`, steps };
    if (target) {
      out.target = target.target || 'Target system';
      out.fields = target.fields.map(f => {
        const o = { name: f.name, source: f.source || '' };
        for (const k of ['type', 'required', 'unique', 'max_length', 'min', 'max', 'allowed', 'pattern', 'default', 'map']) { const v = f[k]; if (v === undefined || v === null || v === '' || v === false || (k === 'type' && v === 'text') || (typeof v === 'object' && !Object.keys(v).length)) continue; o[k] = ['max_length', 'min', 'max'].includes(k) ? +v : v; }
        if (f.lookup) o.lookup = { file: f.lookup.file, column: f.lookup.column };
        return o;
      });
      out.settings = { extra_columns: 'ignore' };
    }
    return out;
  }
  return { call: async (op, args) => ops[op](args || {}) };
})();
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async e => {
    const { id, op, args } = e.data;
    try { self.postMessage({ id, ok: await Core.call(op, args) }); } catch (err) { self.postMessage({ id, err: err && err.message ? err.message : String(err), known: err instanceof SC.LoadError }); }
  };
}
