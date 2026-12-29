{
'use strict';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n).toLocaleString('en-US'), many = (n, one, more) => `${num(n)} ${n === 1 ? one : more || one + 's'}`;
const say = t => { $('#live').textContent = ''; setTimeout(() => { $('#live').textContent = t; }, 60); };
/* "1 value(s) in 'Zip' were" reads better as "1 value in 'Zip' was". */
const plainly = t => { const one = /^1 /.test(t); t = t.replace(/\b([\d,]+) ([^()\d']*?)\((s|es)\)/g, (m, n, w, s) => `${n} ${w}${n === '1' ? '' : s}`).replace(/\(s\)/g, 's'); return one ? t.replace(/ (are|were|have|hold|reuse) /, (m, v) => ` ${{ are: 'is', were: 'was', have: 'has', hold: 'holds', reuse: 'reuses' }[v]} `).replace('lost their', 'lost its') : t; };
const PAGE = 100;

// ---- engine calls: a worker when allowed, the page itself when not ----------
let worker = null, seq = 0; const waiting = new Map();
try {
  worker = new Worker(URL.createObjectURL(new Blob([$('#engine').textContent], { type: 'text/javascript' })));
  worker.onmessage = e => { const w = waiting.get(e.data.id); waiting.delete(e.data.id); if (!w) return; if ('ok' in e.data) w.ok(e.data.ok); else w.no(new Error(e.data.err)); };
  worker.onerror = e => { e.preventDefault(); worker = null; for (const w of waiting.values()) Core.call(w.op, w.args).then(w.ok, w.no); waiting.clear(); };
} catch (e) { worker = null; }
const call = (op, args) => worker ? new Promise((ok, no) => { waiting.set(++seq, { ok, no, op, args }); worker.postMessage({ id: seq, op, args }); }) : Core.call(op, args);

// ---- state -------------------------------------------------------------------
const S = { file: null, before: null, safe: [], steps: [], target: null, res: null, tab: 'fix', view: 'cleaned', offset: 0, filter: null, page: null, near: null, format: 'csv', error: '', skipped: new Set(), open: new Set(), mine: { system: '', kind: 'contacts', notes: '', cols: true, vals: [], reply: '' }, before_mine: null };
let sid = 0; const withId = s => ({ id: ++sid, s });
const plain = () => S.steps.map(x => x.s);
const SAMPLE = JSON.parse($('#sample').textContent);

// ---- what each step is called ------------------------------------------------
const list = a => a === 'all' || !a ? 'every column' : a.length > 3 ? `${a.slice(0, 2).join(', ')} and ${a.length - 2} more` : a.join(', ');
const STEP = {
  split_column: ['Split a column', 'Full names, "City, ST ZIP", or any text around a comma or dash', s => `Split ${list(s.columns)}`],
  merge_columns: ['Join columns', 'Put two or more columns into one', s => `Join ${list(s.columns)}`],
  map_values: ['Match values', 'Turn old codes and spellings into the new ones', s => `Match ${many(Object.keys(s.map || {}).length, 'value')} in ${list(s.columns)}`],
  dedupe_rows: ['Merge repeated records', 'Same email or ID more than once: keep the best row', s => s.keys && s.keys.length ? `Merge rows that share ${s.keys.join(' + ')}` : 'Remove exact copies of rows'],
  find_replace: ['Find and replace', 'In one column or all of them', s => `Replace "${s.find}" with "${s.replace || ''}" in ${list(s.columns)}`],
  normalize_dates: ['Fix dates', 'One format, and settle month first or day first', s => `One date format in ${list(s.columns)}${s.day_first ? ', day first' : ''}`],
  normalize_phone: ['Fix phone numbers', 'One format, extensions kept', s => `One phone format in ${list(s.columns)}`],
  normalize_state: ['Fix US states', 'New Jersey, N.J. and nj all become NJ', s => `US states as ${s.format === 'name' ? 'names' : 'two letters'} in ${list(s.columns)}`],
  normalize_case: ['Fix capital letters', 'Title Case, UPPER, lower, or the style the column uses', s => ({ consistent: 'Match capital letters', upper: 'UPPER CASE', lower: 'Lower case', title: 'Title Case' }[s.mode] || 'Match capital letters') + ` in ${list(s.columns)}`],
  normalize_numbers: ['Fix numbers', 'Take out $ signs and commas, and turn 48k into 48000', s => `Plain numbers in ${list(s.columns)}`],
  pad_zeros: ['Put back leading zeros', 'ZIP codes and IDs that lost their 0s', s => `${s.width}-digit codes in ${list(s.columns)}`],
  fill_down: ['Fill down', 'Blank cells take the value above', s => `Fill down ${list(s.columns)}`],
  fill_missing: ['Fill blanks', 'With one value you choose', s => `Fill blanks in ${list(s.columns)} with "${s.value}"`],
  blank_excel_errors: ['Clear Excel errors', 'Turn failed formulas such as #REF! into blanks', s => `Clear Excel errors in ${list(s.columns)}`],
  blank_placeholders: ['Clear N/A and dashes', 'Turn text that means "nothing" into real blanks', s => `Clear placeholder text in ${list(s.columns)}`],
  drop_columns: ['Remove columns', 'Take out what the new system does not need', s => `Remove ${list(s.columns)}`],
  trim_whitespace: ['Trim spaces', 'Extra spaces at the ends and in the middle', s => `Trim spaces in ${list(s.columns)}`],
  remove_hidden_characters: ['Remove hidden characters', '', () => 'Remove hidden characters'],
  fix_encoding: ['Repair broken accents', '', () => 'Repair broken accents and quotes'],
  remove_extra_rows: ['Remove rows that are not records', 'Repeated headers, totals, section headings, and notes', s => s.lone ? 'Remove rows that hold one value' : 'Remove headings, totals, and notes'],
  add_row_colors: ['Keep row colors', 'Write each colored row\'s color in a column', s => `Row colors in ${s.into || 'row_color'}`],
  drop_empty_columns: ['Remove empty columns', '', () => 'Remove empty columns'],
};
const MENU = ['split_column', 'merge_columns', 'map_values', 'dedupe_rows', 'find_replace', 'normalize_dates', 'normalize_phone', 'normalize_state', 'normalize_case', 'normalize_numbers', 'pad_zeros', 'fill_down', 'fill_missing', 'blank_placeholders', 'drop_columns'];
const FIX_LABEL = { extra_rows: 'Remove them', lone_values: 'Remove them', row_colors: 'Keep in a column', short_amounts: 'Write them out', placeholder: 'Make them blank', excel_errors: 'Make them blank', whitespace: 'Trim spaces', casing: 'Match capitals', duplicate_key: 'Merge them', duplicate_rows: 'Remove copies', empty_column: 'Remove it', similar_values: 'Review and match', hidden_characters: 'Remove them', broken_encoding: 'Repair', lost_zeros: 'Put zeros back', phone_formats: 'Use one format', full_names: 'Split names', date_formats: 'Use one format', ambiguous_dates: 'Set the order' };
const TYPE = { text: 'Text', integer: 'Whole number', decimal: 'Number', date: 'Date', email: 'Email', phone: 'Phone', boolean: 'Yes or no', categorical: 'Set of values', empty: 'Empty' };

// ---- running -------------------------------------------------------------------
let turn = 0;
async function run(note) {
  const mine = ++turn; document.body.classList.add('busy');
  try {
    const res = await call('run', { steps: plain(), target: S.target });
    if (mine !== turn) return;
    S.res = res; S.near = null; S.error = '';
    if (S.target) res.target.fields.forEach((f, i) => { const t = S.target.fields[i]; if (t && t.auto !== false) t.source = f.source; });
    if (S.filter && S.filter.issue) { const i = res.after.issues.find(x => x.code === S.filter.issue.code && x.column === S.filter.issue.column); S.filter = i ? { ...S.filter, issue: i } : null; }
    if (S.filter && S.filter.reason && !(res.target && res.target.reasons.some(r => r[0] === S.filter.reason))) S.filter = null;
    if (!S.target && (S.view === 'ready' || S.view === 'fix')) S.view = 'cleaned';
    await loadPage(true);
    if (note) say(note);
  } catch (e) { if (mine === turn) { S.error = e.message; draw(); } return false; } finally { if (mine === turn) document.body.classList.remove('busy'); }
  return true;
}
async function loadPage(all) {
  const f = S.filter || {}; S.page = await call('page', { view: S.view, offset: S.offset, limit: PAGE, issue: S.view === 'cleaned' ? f.issue : null, reason: S.view === 'fix' ? f.reason : null });
  if (S.offset && S.offset >= S.page.total) { S.offset = 0; return loadPage(all); }
  if (all) draw(); else drawData();
}
async function addStep(step, note) {
  S.steps.push(withId(step)); const ok = await run(note);
  if (ok === false) { const why = S.error; S.steps.pop(); await run(); S.error = why; draw(); }
  return ok !== false;
}

async function openFile(data, name, opts = {}) {
  S.error = ''; S.mine.vals = []; document.body.classList.add('busy'); // values are shared only when picked for this file
  try {
    const r = await call('open', { data, name, ...opts });
    Object.assign(S, { file: r.file, before: r.before, safe: r.safe, offset: 0, filter: null, view: 'cleaned', skipped: new Set(), tab: 'fix', open: new Set() });
    if (!opts.keep) { S.steps = []; S.target = null; S.before_mine = null; }
    if (S.pending) { applySetup(S.pending); S.pending = null; }
    document.body.classList.add('on'); await run(); $('#main').focus({ preventScroll: true }); scrollTo(0, 0);
    say(`${name} is open. ${many(r.file.rows, 'row')}, ${many(r.before.errors + r.before.warnings, 'finding')}.`);
  } catch (e) { S.error = e.message; if (!S.file) drawStart(); else draw(); } finally { document.body.classList.remove('busy'); }
}
async function takeFile(f) {
  if (/\.json$/i.test(f.name)) { try { const d = JSON.parse(await f.text()); if (!Array.isArray(d.steps)) throw 0; if (S.file) { applySetup(d); return run('Setup loaded.'); } S.pending = d; S.error = ''; return drawStart(); } catch (e) { S.error = 'That is not a setup file from this app.'; return S.file ? draw() : drawStart(); } }
  return openFile(await f.arrayBuffer(), f.name);
}
function applySetup(d) {
  S.steps = d.steps.filter(s => SC.STEPS[s.type]).map(withId);
  S.target = Array.isArray(d.fields) ? { target: d.target || 'Target system', fields: d.fields.map(f => { const o = { ...f, source: f.source ?? (d.mine ? '' : f.name), auto: d.mine && !f.source ? undefined : false }; if (o.lookup) o.lookup = { file: o.lookup.file, column: o.lookup.column }; if (d.key && f.name === d.key) o.unique = o.required = true; delete o.map_file; return o; }) } : null;
}
function chooseFile(accept, then) { const i = $('#file'); i.value = ''; i.accept = accept; i.onchange = () => { if (i.files[0]) then(i.files[0]); }; i.click(); }

// ---- start screen --------------------------------------------------------------
function drawStart() {
  document.body.classList.remove('on');
  $('#main').innerHTML = `<div class="start">
  ${S.error ? `<p class="err" role="alert">${esc(S.error)}</p>` : ''}
  <div class="intro"><h1>Get a messy spreadsheet ready to load</h1><p class="sub">Open a file and see what would break the import. Fix it, match it to the new system, and download the result. Nothing is uploaded.</p></div>
  <div class="drop" id="drop"><img src="/*LOGO*/" alt="">
    <button type="button" class="btn go big" data-act="choose">Choose a spreadsheet</button>
    <p>or drop a CSV or Excel file here</p>
    <button type="button" class="btn quiet" data-act="sample">Try it with a sample file</button>
    ${S.pending ? '<p class="tag ok">Setup loaded. Now open the spreadsheet it is for.</p>' : '<button type="button" class="btn quiet" data-act="setup">Open a saved setup</button>'}
  </div>
  <div class="card mine"><button type="button" class="btn" id="mine" data-act="mine">Make It My Own</button><p>Fit it to the system you are loading into, with the AI chat you already use.</p></div>
  <ul class="gets"><li><b>A file that is ready to load</b><span>With the new system's column names, in its order.</span></li><li><b>A list of rows to fix</b><span>Each with its row number and the reason, so you can send it back.</span></li><li><b>A record of every change</b><span>What each cell was, what it became, and a report to sign.</span></li></ul></div>`;
}

// ---- work screen -----------------------------------------------------------------
function draw() {
  if (!S.file) return drawStart();
  const a = document.activeElement, id = a && a.id, top = $('.side') ? $('.side').scrollTop : 0, r = S.res, b = S.before;
  const tabs = [['fix', 'Fix'], ['match', 'Match'], ['get', 'Download'], ['data', 'Data']];
  $('#main').innerHTML = `<div class="work" data-tab="${S.tab}">
  <div class="head"><h1>${esc(S.file.name)}</h1><span class="meta">${many(S.file.rows, 'row')}, ${many(S.file.cols.length, 'column')}</span>
  ${S.file.sheets.length > 1 ? `<label class="row"><span class="sr">Sheet</span><select id="sheet" data-ch="sheet" style="width:auto">${S.file.sheets.map(s => `<option${s === S.file.sheet ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></label>` : ''}
  <span class="grade" title="Quality score, before and after"><span>Quality</span> ${b.grade} ${Math.round(b.score)}${r && Math.round(r.after.score) !== Math.round(b.score) ? ` <span>to</span> ${r.after.grade} ${Math.round(r.after.score)}` : ''}</span>
  <button type="button" class="btn quiet" data-act="home" style="margin-left:auto">Open another file</button></div>
  <div class="tabs" role="tablist" aria-label="Steps">${tabs.map(([k, l]) => `<button type="button" role="tab" id="tab-${k}" data-tab="${k}" aria-selected="${S.tab === k}" aria-controls="${k === 'data' ? 'data' : 'side'}" tabindex="${S.tab === k ? 0 : -1}">${l}</button>`).join('')}</div>
  <section class="side" id="side" aria-label="${tabs.find(t => t[0] === S.tab)[1]}">${S.error ? `<p class="err" role="alert"><span>${esc(S.error)}</span></p>` : ''}${r ? { fix: fixTab, match: matchTab, get: getTab, data: () => '' }[S.tab]() : ''}</section>
  <section class="data" id="data" aria-label="Your data"></section></div>`;
  drawData(); $('.side').scrollTop = top;
  if (id && id !== 'file') { const e = document.getElementById(id); if (e) e.focus({ preventScroll: true }); }
}

const OPEN_CODES = ['header_row', 'blank_rows'];
function fixTab() {
  const r = S.res, all = r.after.issues.map((x, i) => ({ ...x, i }));
  const safe = all.filter(i => i.safe), look = all.filter(i => !i.safe && !OPEN_CODES.includes(i.code) && !S.skipped.has(i.code + '|' + i.column)), info = all.filter(i => OPEN_CODES.includes(i.code)), hidden = all.filter(i => S.skipped.has(i.code + '|' + i.column)).length;
  const counts = {}; r.records.forEach(x => { (counts[x.at] = counts[x.at] || []).push(x); });
  return `${safe.length ? `<div><h2>${many(safe.length, 'problem')} with a safe fix</h2></div>
    <button type="button" class="btn go big wide" id="safe" data-act="safe">Fix ${safe.length === 1 ? 'it' : `all ${safe.length}`}</button>
    <p class="help">Such as spaces, date formats, repeated headers, and exact copies. You can undo any of them.</p>
    <details class="fold" data-keep="safe"${S.open.has('safe') ? ' open' : ''}><summary>See what they are</summary><div><ul class="steps">${safe.map(i => `<li><span>${esc(plainly(i.title))}</span><button type="button" class="btn quiet" data-act="show" data-i="${i.i}">Show rows</button></li>`).join('')}</ul></div></details>` : ''}
  ${look.length ? `<h2>${safe.length ? 'Then decide' : 'Your call'} (${look.length})</h2>${look.map(issueCard).join('')}` : safe.length ? '' : `<div class="card"><span class="tag ok">Clean</span><h3>Nothing left to decide here</h3><p>Next, match the columns to the new system, or download the cleaned file.</p><div class="row"><button type="button" class="btn go" data-tab="match">Match columns</button><button type="button" class="btn" data-tab="get">Download</button></div></div>`}
  ${hidden ? `<button type="button" class="btn quiet" data-act="unskip">Bring back ${many(hidden, 'skipped finding')}</button>` : ''}
  <button type="button" class="btn wide" id="add" data-act="menu">Add a cleaning step</button>
  ${S.steps.length ? `<details class="fold" data-keep="steps"${S.open.has('steps') ? ' open' : ''}><summary>Steps so far (${S.steps.length}), ${many(r.changes, 'change')}</summary><div><ul class="steps">${S.steps.map((x, k) => { const c = counts[k] || [], n = c.reduce((a, b) => a + b.changed, 0); return `<li><span>${esc(STEP[x.s.type][2](x.s))}<small>${n ? many(n, 'change') : 'Nothing to change'}${c.map(y => y.detail).filter(d => /could not|two ways|no match|differing|did not look/.test(d)).map(d => '. ' + esc(plainly(d.replace(/^[^.]*\. /, '')))).join('')}</small></span><button type="button" class="btn quiet" data-act="undo" data-id="${x.id}" aria-label="Undo: ${esc(STEP[x.s.type][2](x.s))}">Undo</button></li>`; }).join('')}</ul></div></details>` : ''}
  <details class="fold" data-keep="score"${S.open.has('score') ? ' open' : ''}><summary>Quality score: ${r.after.grade} ${Math.round(r.after.score)}</summary><div class="score">${SC.DIMS.map(d => `<div><span>${SC.DIM_LABEL[d]}</span><i style="--w:${r.after.scores[d]}%"></i><b>${Math.round(r.after.scores[d])}</b></div>`).join('')}</div></details>
  <details class="fold" data-keep="file"${S.open.has('file') ? ' open' : ''}><summary>How the file was read</summary><div>${info.map(i => `<p class="help">${esc(plainly(i.title))}. ${esc(plainly(i.detail))}</p>`).join('')}<label class="f">Row with the column names<input type="number" id="hdr" data-ch="header" min="1" value="${S.file.header}" inputmode="numeric"></label></div></details>`;
}
function issueCard(i) {
  const btn = (act, label, cls = '') => `<button type="button" class="btn ${cls}" data-act="${act}" data-i="${i.i}">${label}</button>`;
  const main = i.code === 'ambiguous_dates' && i.fix ? btn('monthfirst', 'Month first') + btn('fix', 'Day first') : i.fix ? btn(['similar_values', 'duplicate_key', 'full_names'].includes(i.code) ? 'edit' : 'fix', FIX_LABEL[i.code] || 'Fix', 'go') : '';
  return `<article class="card"><span class="tag ${i.severity === 'error' ? 'bad' : i.severity === 'info' ? 'plain' : ''}">${i.severity === 'error' ? 'Would break the load' : i.severity === 'info' ? 'Good to know' : 'Check'}</span><h3>${esc(plainly(i.title))}</h3><p>${esc(i.detail)}</p>${i.samples.length ? `<p class="ex">${i.samples.slice(0, 4).map(esc).join('<br>')}</p>` : ''}<div class="row">${main}${i.column || ['placeholder', 'excel_errors', 'lone_values', 'row_colors'].includes(i.code) ? btn('show', 'Show rows') : ''}${btn('skip', 'Skip', 'quiet')}</div></article>`;
}

const ruleWords = f => [f.required && 'required', f.unique && 'no repeats', f.type && f.type !== 'text' && TYPE[f.type].toLowerCase(), f.max_length && `up to ${f.max_length} characters`, f.allowed && f.allowed.length && many(f.allowed.length, 'allowed value'), f.pattern && 'pattern', f.lookup && `in ${f.lookup.file}`, f.default && 'default'].filter(Boolean);
function matchTab() {
  const T = S.target, r = S.res.target;
  if (!T) return `<h2>What does the new system expect?</h2><p class="lede">Your columns get matched to its fields.</p>
    <div class="pick"><button type="button" data-act="template"><b>Open its import template</b><span>A CSV or Excel file with its column names on the first row</span></button><button type="button" data-act="typefields"><b>Type or paste the field names</b><span>One on each line</span></button><button type="button" data-act="samefields"><b>Keep my column names</b><span>Then add rules, such as which ones are required</span></button><button type="button" id="mine" data-act="mine"><b>Make It My Own</b><span>Have your own AI chat write the fields and rules, then check them here</span></button><button type="button" data-act="setup"><b>Open a saved setup</b><span>From an earlier delivery of the same file</span></button></div>`;
  const found = r.fields.filter(f => f.source).length, cols = S.res.cols;
  return `<div><h2>${found} of ${T.fields.length} fields matched</h2></div><p class="lede">${r.fix ? `${many(r.fix, 'row')} would be refused. Open a field's rules to see why.` : 'Check each match, then add the rules the new system has.'}</p>
  <label class="f">New system<input id="tname" data-ch="tname" value="${esc(T.target)}" maxlength="80"></label>
  <div class="map">${T.fields.map((f, i) => { const x = r.fields[i], rules = ruleWords(f);
    return `<div class="fieldrow"><div class="top"><h3>${esc(f.name)}</h3>${x.bad ? `<span class="tag bad">${many(x.bad, 'row')} to fix</span>` : x.source || f.default ? `<span class="tag ok">Ready</span>` : '<span class="tag plain">Empty</span>'}</div>
    <label class="f"><span class="sr">Column for ${esc(f.name)}</span><select id="src-${i}" data-ch="source" data-k="${i}"><option value="">Leave empty</option>${cols.map(c => `<option${c === x.source ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>${x.reason && f.auto !== false ? `<small>${x.reason === 'same name' ? 'Same name.' : `Suggested, ${esc(x.reason)}. Check it.`}</small>` : ''}</label>
    <details data-keep="f${i}"${S.open.has('f' + i) ? ' open' : ''}><summary>Rules${rules.length ? ': ' + esc(rules.join(', ')) : ''}</summary><div>${ruleForm(f, i, x)}</div></details></div>`; }).join('')}</div>
  <div class="row"><button type="button" class="btn" data-act="addfield">Add a field</button><button type="button" class="btn quiet" data-act="cleartarget">Start over</button><button type="button" class="btn quiet" id="mine" data-act="mine">Make It My Own</button></div>
  ${S.before_mine ? '<button type="button" class="btn quiet" data-act="unmine">Go back to how it was before Make It My Own</button>' : ''}
  ${r.unused.length ? `<div class="card"><h3>Columns that will not be loaded</h3><p>${r.unused.map(esc).join(', ')}</p></div>` : ''}
  <button type="button" class="btn go big wide" data-tab="get">See what is ready</button>`;
}
function ruleForm(f, i, x) {
  const box = (k, l) => `<label class="check"><input type="checkbox" id="${k}-${i}" data-ch="rule" data-k="${i}" data-r="${k}"${f[k] ? ' checked' : ''}>${l}</label>`;
  const inp = (k, l, t = 'text', extra = '') => `<label class="f">${l}<input type="${t}" id="${k}-${i}" data-ch="rule" data-k="${i}" data-r="${k}" value="${esc(f[k] ?? '')}" ${extra}></label>`;
  const map = f.map || {}, loose = x.loose, shown = new Set(loose.map(v => v[0]));
  return `<div>${box('required', 'Required')}${box('unique', 'No repeats')}</div>
  <div class="grid2"><label class="f">Kind<select id="type-${i}" data-ch="rule" data-k="${i}" data-r="type">${SC.TYPES.map(t => `<option value="${t}"${(f.type || 'text') === t ? ' selected' : ''}>${TYPE[t]}</option>`).join('')}</select></label>${inp('max_length', 'Longest length', 'number', 'min="1" inputmode="numeric"')}</div>
  <label class="f">Allowed values<small>Separate with commas</small><input id="allowed-${i}" data-ch="rule" data-k="${i}" data-r="allowed" value="${esc((f.allowed || []).join(', '))}"></label>
  ${loose.length ? `<fieldset class="f"><legend>Match your values to theirs</legend><div class="vals">${loose.map(([v, n], j) => `<div><span>${esc(v)} <small>${many(n, 'row')}</small></span><select id="m-${i}-${j}" aria-label="New value for ${esc(v)}" data-ch="mapval" data-k="${i}" data-v="${esc(v)}"><option value="">No match yet</option>${f.allowed.map(a => `<option${map[v] === a ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select></div>`).join('')}</div>${loose.some(([v]) => !map[v] && guess(v, f.allowed)) ? `<button type="button" class="btn" data-act="guess" data-k="${i}">Fill in the likely matches</button>` : ''}</fieldset>` : ''}
  <div class="f"><b>Must be in another list</b><small>Such as a company ID that has to exist in the company file</small>${f.lookup ? x.listCols ? `<label class="row"><span>In ${esc(f.lookup.file)}, column</span><select id="look-${i}" data-ch="lookcol" data-k="${i}">${x.listCols.includes(f.lookup.column) ? '' : '<option value="" selected>Choose a column</option>'}${x.listCols.map(c => `<option${c === f.lookup.column ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>` : `<p class="help">Open ${esc(f.lookup.file)} again to run this check.</p>` : ''}<div class="row"><button type="button" class="btn" id="lookup-${i}" data-act="lookup" data-k="${i}">${f.lookup ? x.listCols ? 'Use another file' : 'Open it' : 'Choose the file'}</button>${f.lookup ? `<button type="button" class="btn quiet" data-act="nolookup" data-k="${i}">Stop checking</button>` : ''}</div></div>
  <details data-keep="more${i}"${S.open.has('more' + i) ? ' open' : ''}><summary>More rules</summary><div><div class="grid2">${inp('min', 'Smallest number', 'number', 'step="any"')}${inp('max', 'Largest number', 'number', 'step="any"')}</div>${inp('default', 'Use this when blank')}${inp('pattern', 'Pattern (regular expression)', 'text', 'autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="C-[0-9]{4}"')}</div></details>
  <button type="button" class="btn quiet" data-act="dropfield" data-k="${i}">Remove this field</button>`;
}
function guess(v, allowed) { const a = v.toLowerCase(), same = allowed.filter(x => x.toLowerCase() === a); if (same.length) return same[0]; const start = allowed.filter(x => x.toLowerCase().startsWith(a)); return start.length === 1 ? start[0] : ''; }

function getTab() {
  const r = S.res, t = r.target, seg = `<div class="row"><span id="fmt">File type</span><span class="seg" role="group" aria-labelledby="fmt">${['csv', 'xlsx'].map(f => `<button type="button" id="fmt-${f}" data-act="format" data-f="${f}" aria-pressed="${S.format === f}">${f === 'csv' ? 'CSV' : 'Excel'}</button>`).join('')}</span></div>`;
  const dl = (what, name, sub, ext) => `<button type="button" id="dl-${what}" data-act="save" data-w="${what}"><span><b>${name}</b><span>${sub}</span></span><i>${ext}</i></button>`, ext = S.format === 'csv' ? 'CSV' : 'Excel';
  const sum = t ? t.ready + t.fix : r.rows, ok = sum + r.removed + r.extra === S.file.rows, open = t ? S.target.fields.filter((f, i) => f.lookup && !(t.fields[i].listCols || []).includes(f.lookup.column)) : [];
  const near = S.near ? (S.near.skipped ? '<p class="help">This check stops at 5,000 rows. Filter the file and check it in parts.</p>' : S.near.pairs.length ? `<ul class="steps">${S.near.pairs.slice(0, 30).map(p => `<li style="grid-template-columns:1fr"><span><b>Row ${p.a} and row ${p.b}</b>, ${Math.round(p.score * 100)}% alike<small>${esc(p.ta)}</small><small>${esc(p.tb)}</small></span></li>`).join('')}</ul>` : '<p class="help">No rows look almost the same.</p>') : '<button type="button" class="btn" id="near" data-act="near">Look for them</button>';
  return `${t ? `<h2>${open.length ? 'One check is still open' : t.fix ? `${num(t.ready)} of ${many(sum, 'row')} ready` : t.ready ? 'Every row is ready to load' : 'No rows to load'}</h2>
    <div class="tally${r.extra ? ' four' : ''}"><div><b>${num(t.ready)}</b><span>ready to load</span></div><div><b>${num(t.fix)}</b><span>to fix</span></div><div><b>${num(r.removed)}</b><span>copies removed</span></div>${r.extra ? `<div><b>${num(r.extra)}</b><span>not records</span></div>` : ''}</div>${open.length ? `<p class="err" role="alert">Not checked: ${open.map(f => `${esc(f.name)} needs ${esc(f.lookup.file)}`).join(', ')}. Open it in that field's rules on the Match tab, or stop checking there.</p>` : ''}`
    : `<h2>Your cleaned file</h2><p class="lede">${many(r.changes, 'change')} made. <button type="button" class="btn quiet" style="padding:0" data-tab="match">Match it to a new system</button> to also split out the rows it would refuse.</p>`}
  <p class="help">Row check: ${num(S.file.rows)} in the file = ${t ? `${num(t.ready)} ready + ${num(t.fix)} to fix` : `${num(r.rows)} cleaned`} + ${num(r.removed)} copies removed${r.extra ? ` + ${num(r.extra)} rows that are not records` : ''}. ${ok ? 'It adds up.' : 'It does not add up. Please report this.'}</p>
  ${seg}<div class="dl">${t ? `<button type="button" class="btn go big wide" id="dl-ready" data-act="save" data-w="ready"${t.ready && !open.length ? '' : ' disabled'}>Download the load-ready file</button>${t.fix ? dl('fix', 'Rows to fix', 'Row numbers and reasons, to send back', ext) : ''}` : `<button type="button" class="btn go big wide" id="dl-cleaned" data-act="save" data-w="cleaned">Download the cleaned file</button>`}
  ${dl('report', 'Report to sign off', 'Before and after, changes, and open problems', 'HTML')}${r.cellCount || r.removed || r.extra ? dl('log', 'Change log', `${many(r.cellCount, 'cell')} before and after`, ext) : ''}${dl('setup', 'Setup for next time', 'Repeats these choices here or in the Python app', 'JSON')}${t ? dl('cleaned', 'Cleaned file', 'With your own column names', ext) : ''}</div>
  ${t && t.reasons.length ? `<div class="card"><h3>Why rows need a fix</h3><ul class="steps">${t.reasons.slice(0, 12).map(x => `<li><span>${esc(x[0])}<small>${many(x[1], 'row')}</small></span><button type="button" class="btn quiet" data-act="reason" data-r="${esc(x[0])}">Show</button></li>`).join('')}</ul></div>` : ''}
  <div class="card"><h3>Rows that look almost the same</h3>${S.near ? '' : '<p>The same person typed in twice, with a small difference.</p>'}${near}</div>`;
}

function drawData() {
  const el = $('#data'), p = S.page; if (!el || !p) return;
  const keep = $('.grid', el), left = keep ? keep.scrollLeft : 0, t = S.target, types = {}; S.res.after.columns.forEach(c => { types[c.name] = c; });
  const views = [['cleaned', 'Cleaned'], ['original', 'Original'], ...(t ? [['ready', 'Ready'], ['fix', 'To fix']] : [])], f = S.filter, active = f && ((S.view === 'cleaned' && f.issue) || (S.view === 'fix' && f.reason));
  const edited = S.view === 'cleaned' && p.marks.some(r => r.some(x => x !== null)), end = Math.min(p.offset + p.rows.length, p.total);
  el.innerHTML = `<div class="tools"><span class="seg" role="group" aria-label="Which rows">${views.map(([k, l]) => `<button type="button" id="v-${k}" data-act="view" data-v="${k}" aria-pressed="${S.view === k}">${l}</button>`).join('')}</span>
  ${active ? `<span class="what">Showing ${many(p.total, 'row')}: ${esc(f.reason || plainly(f.issue.title))}</span><button type="button" class="btn quiet" data-act="clearfilter">Show all</button>` : edited ? '<span class="legend">Changed. Point at a cell to see what it was.</span>' : S.view === 'fix' && p.total ? '<span class="legend bad">What to fix</span>' : ''}</div>
  <div class="grid" tabindex="0" role="region" aria-label="Table, ${many(p.total, 'row')}">${p.total ? `<table><thead><tr><th scope="col" class="no"><span>Row</span></th>${p.notes ? '<th scope="col"><span>What to fix</span></th>' : ''}${p.cols.map((c, j) => S.view === 'cleaned' ? `<th scope="col"><button type="button" data-act="col" data-c="${esc(c)}" title="Work on this column">${esc(c)}<small>${types[c] ? `${TYPE[types[c].type]}${types[c].missing ? `, ${num(types[c].missing)} blank` : ''}` : ''}</small></button></th>` : `<th scope="col"><span>${esc(c)}</span></th>`).join('')}</tr></thead><tbody>
  ${p.rows.map((r, i) => `<tr><th scope="row" class="no">${p.nums[i]}</th>${p.notes ? `<td class="why">${p.notes[i].map(esc).join('<br>')}</td>` : ''}${r.map((v, j) => { const m = p.marks[i] ? p.marks[i][j] : null, bad = p.bad && p.bad[i].includes(j); return m !== null && m !== undefined ? `<td class="ch" title="Was: ${esc(m === '' ? '(blank)' : m)}">${esc(v)}</td>` : `<td${bad ? ' class="bd"' : ''}${v.length > 34 ? ` title="${esc(v)}"` : ''}>${esc(v)}</td>`; }).join('')}</tr>`).join('')}</tbody></table>` : `<p style="padding:24px 16px" class="help">${S.view === 'fix' ? 'No rows need a fix.' : S.view === 'ready' ? 'No rows are ready yet. Look under To fix for the reasons.' : 'No rows to show.'}</p>`}</div>
  <div class="pager">${p.total > PAGE ? `<button type="button" class="btn" id="prev" data-act="prev"${p.offset ? '' : ' disabled'}>Back</button><button type="button" class="btn" id="next" data-act="next"${end < p.total ? '' : ' disabled'}>Next</button>` : ''}<span>${p.total ? `Rows ${num(p.offset + 1)} to ${num(end)} of ${num(p.total)}. Row numbers match your original file.` : ''}</span></div>`;
  if (left) $('.grid', el).scrollLeft = left;
}

// ---- dialogs ---------------------------------------------------------------------
function dialog(title, body, ok, onOk) {
  $$('dialog').forEach(d => d.remove());
  const d = document.createElement('dialog'), back = document.activeElement && document.activeElement.id; d.setAttribute('aria-labelledby', 'dh');
  d.innerHTML = `<form class="dlg" method="dialog"><header><h2 id="dh">${esc(title)}</h2><button type="button" class="icon" data-close aria-label="Close"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13"/></svg></button></header><div class="body">${body}</div>${ok ? `<footer><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn go">${ok}</button></footer>` : ''}</form>`;
  document.body.append(d); d.showModal();
  d.addEventListener('close', () => { d.remove(); const e = back && document.getElementById(back); if (e) e.focus({ preventScroll: true }); });
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
  $('form', d).addEventListener('submit', async e => { e.preventDefault(); const why = await onOk($('form', d)); if (why) { let p = $('.err', d); if (!p) { p = document.createElement('p'); p.className = 'err'; p.setAttribute('role', 'alert'); $('.body', d).prepend(p); } p.textContent = why; p.scrollIntoView({ block: 'nearest' }); } else d.close(); });
  return d;
}
const opt = (v, l, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(l)}</option>`;
const colPick = (name, label, on, cols = S.res.cols) => `<label class="f">${label}<select name="${name}">${cols.map(c => opt(c, c, c === on)).join('')}</select></label>`;
const colMany = (label, on = []) => `<fieldset class="f"><legend>${label}</legend><div class="cols">${S.res.cols.map(c => `<label class="check"><input type="checkbox" name="cols" value="${esc(c)}"${on.includes(c) ? ' checked' : ''}>${esc(c)}</label>`).join('')}</div></fieldset>`;
const sel = (name, label, opts, on) => `<label class="f">${label}<select name="${name}">${opts.map(([v, l]) => opt(v, l, v === on)).join('')}</select></label>`;
const txt = (name, label, v = '', help = '', extra = '') => `<label class="f">${label}${help ? `<small>${help}</small>` : ''}<input name="${name}" value="${esc(v)}" autocapitalize="off" autocomplete="off" ${extra}></label>`;
const box = (name, label, on) => `<label class="check"><input type="checkbox" name="${name}"${on ? ' checked' : ''}>${label}</label>`;
const many1 = f => [...f].filter(i => i.name === 'cols' && i.checked).map(i => i.value);
const byType = (...t) => S.res.after.columns.filter(c => t.includes(c.type)).map(c => c.name);

const FORMS = {
  split_column: { body: (c, s = {}) => `${colPick('col', 'Column', c)}${sel('mode', 'What is in it', [['full_name', 'A full name: first, middle, last, suffix'], ['city_state_zip', 'City, state and ZIP'], ['delimiter', 'Parts with something between them']], s.mode || 'full_name')}<div data-when="delimiter" class="f">${txt('delimiter', 'Split at', ',', 'A comma, dash, space, or any text')}${txt('into', 'Names for the new columns', '', 'Separate with commas. The last one gets everything left over.')}</div>${box('keep', 'Keep the original column', true)}`,
    read: f => { const mode = f.mode.value, step = { type: 'split_column', columns: [f.col.value], mode, keep_original: f.keep.checked }; if (mode === 'delimiter') { step.delimiter = f.delimiter.value; step.into = f.into.value.split(',').map(x => x.trim()).filter(Boolean); if (!step.delimiter) return 'Say what to split at.'; if (step.into.length < 2) return 'Name at least two new columns.'; } return step; } },
  merge_columns: { body: c => `${colMany('Columns to join, in table order', c ? [c] : [])}${txt('sep', 'Put between them', ' ', 'A space, a comma and space, or nothing')}${txt('into', 'Name for the new column', '')}${box('keep', 'Keep the original columns', true)}`,
    read: f => { const columns = many1(f); if (columns.length < 2) return 'Pick at least two columns.'; if (!f.into.value.trim()) return 'Name the new column.'; return { type: 'merge_columns', columns, separator: f.sep.value, into: f.into.value.trim(), keep_original: f.keep.checked }; } },
  dedupe_rows: { body: (c, s = {}) => `${colMany('Rows are the same record when these match', s.keys || (c ? [c] : byType('email').slice(0, 1)))}<p class="help">Pick none to remove only exact copies.</p>${sel('keep', 'Keep', [['most_complete', 'The row with the most filled in'], ['first', 'The first one'], ['last', 'The last one']], s.keep || 'most_complete')}${box('merge', 'Fill its blanks from the rows being removed', s.merge !== false)}<p class="help">Removed rows are listed in the change log.</p>`,
    read: f => { const keys = many1(f); return keys.length ? { type: 'dedupe_rows', columns: 'all', keys, keep: f.keep.value, merge: f.merge.checked } : { type: 'dedupe_rows', columns: 'all' }; } },
  find_replace: { body: c => `${sel('col', 'Where', [['', 'Every column'], ...S.res.cols.map(x => [x, x])], c || '')}${txt('find', 'Find')}${txt('to', 'Replace with', '', 'Leave empty to delete it')}${box('whole', 'Only when it is the whole cell')}${box('mc', 'Match capital letters')}${box('re', 'Find is a pattern (regular expression)')}`,
    read: f => f.find.value ? { type: 'find_replace', columns: f.col.value ? [f.col.value] : 'all', find: f.find.value, replace: f.to.value, whole_cell: f.whole.checked, match_case: f.mc.checked, regex: f.re.checked } : 'Say what to find.' },
  normalize_dates: { body: c => `${colMany('Columns', c ? [c] : byType('date'))}${sel('fmt', 'Write dates as', [['%Y-%m-%d', '2024-03-31'], ['%m/%d/%Y', '03/31/2024'], ['%d/%m/%Y', '31/03/2024'], ['%d-%b-%Y', '31-Mar-2024'], ['%Y%m%d', '20240331']], '%Y-%m-%d')}${sel('order', '03/04/2024 means', [['', 'March 4 (month first)'], ['d', 'April 3 (day first)'], ['k', 'Not sure, leave those alone']], '')}`,
    read: f => { const columns = many1(f); if (!columns.length) return 'Pick a column.'; const s = { type: 'normalize_dates', columns, format: f.fmt.value }; if (f.order.value === 'd') s.day_first = true; if (f.order.value === 'k') s.ambiguous = 'keep'; return s; } },
  normalize_phone: { body: c => `${colMany('Columns', c ? [c] : byType('phone'))}${sel('fmt', 'Write numbers as', [['e164', '+18565550101'], ['national', '(856) 555-0101'], ['digits', '8565550101']], 'e164')}${txt('cc', 'Country code when none is given', '1', '1 is the US and Canada', 'inputmode="numeric"')}`,
    read: f => { const columns = many1(f); return columns.length ? { type: 'normalize_phone', columns, format: f.fmt.value, country_code: f.cc.value.replace(/\D/g, '') || '1' } : 'Pick a column.'; } },
  normalize_state: { body: c => `${colPick('col', 'Column', c || S.res.cols.find(x => /state/i.test(x)))}${sel('fmt', 'Write states as', [['code', 'NJ'], ['name', 'New Jersey']], 'code')}`, read: f => ({ type: 'normalize_state', columns: [f.col.value], format: f.fmt.value }) },
  normalize_case: { body: c => `${colMany('Columns', c ? [c] : [])}${sel('mode', 'Capital letters', [['title', 'Title Case'], ['upper', 'UPPER CASE'], ['lower', 'lower case'], ['consistent', 'The most common spelling of each value']], 'title')}`, read: f => { const columns = many1(f); return columns.length ? { type: 'normalize_case', columns, mode: f.mode.value } : 'Pick a column.'; } },
  normalize_numbers: { body: c => colMany('Columns', c ? [c] : byType('integer', 'decimal')), read: f => { const columns = many1(f); return columns.length ? { type: 'normalize_numbers', columns } : 'Pick a column.'; } },
  pad_zeros: { body: c => `${colPick('col', 'Column', c || S.res.cols.find(x => /zip|postal/i.test(x)))}${txt('w', 'How many digits in all', '5', '', 'type="number" min="2" max="30" inputmode="numeric"')}`, read: f => +f.w.value >= 2 && +f.w.value <= 30 ? { type: 'pad_zeros', columns: [f.col.value], width: +f.w.value } : 'Use a number from 2 to 30.' },
  fill_down: { body: c => `${colMany('Columns', c ? [c] : [])}<p class="help">Use this when a value is written once and the rows below it are blank.</p>`, read: f => { const columns = many1(f); return columns.length ? { type: 'fill_down', columns } : 'Pick a column.'; } },
  fill_missing: { body: c => `${colPick('col', 'Column', c)}${txt('v', 'Fill blanks with')}`, read: f => f.v.value ? { type: 'fill_missing', columns: [f.col.value], value: f.v.value } : 'Type a value.' },
  blank_placeholders: { body: c => `${sel('col', 'Where', [['', 'Every column'], ...S.res.cols.map(x => [x, x])], c || '')}<p class="help">Clears N/A, null, none, nil, ?, dashes and dots.</p>${txt('v', 'Clear these too', '', 'Separate with commas, such as TBD, unknown')}`, read: f => { const values = f.v.value.split(',').map(x => x.trim()).filter(Boolean), s = { type: 'blank_placeholders', columns: f.col.value ? [f.col.value] : 'all' }; if (values.length) s.values = values; return s; } },
  drop_columns: { body: c => colMany('Columns to remove', c ? [c] : []), read: f => { const columns = many1(f); return !columns.length ? 'Pick a column.' : columns.length === S.res.cols.length ? 'Keep at least one column.' : { type: 'drop_columns', columns }; } },
};
function stepForm(type, col, preset) {
  if (type === 'map_values') return valueForm(col || (S.res.after.columns.find(c => c.type === 'categorical') || {}).name || S.res.cols[0], preset);
  const F = FORMS[type], d = dialog(STEP[type][0], F.body(col, preset), 'Apply', async f => { const s = F.read(f.elements); return typeof s === 'string' ? s : await addStep(s, 'Done.') ? '' : S.error; });
  const m = $('select[name=mode]', d), w = $('[data-when]', d); if (m && w) { const t = () => { w.hidden = m.value !== w.dataset.when; }; m.onchange = t; t(); }
}
async function valueForm(col, preset) {
  const info = await call('column', { name: col }), map = preset && preset.map || {};
  const rows = info.values.map(([v, n, same], i) => `<div><span>${esc(v)} <small>${many(n, 'row')}</small></span><input aria-label="New value for ${esc(v)}" data-v="${esc(v)}" value="${esc(map[v] ?? (preset ? same : v))}" autocapitalize="off" autocomplete="off"></div>`).join('');
  const d = dialog(`Match values in ${col}`, `${preset ? '<p class="help">Values that look alike are filled in with the most common spelling. Change any that are really different.</p>' : `${colPick('col', 'Column', col)}`}<div class="row"><button type="button" class="btn" data-w="in">Open a value list</button><button type="button" class="btn quiet" data-w="out">Save this list</button></div><p class="help">A value list has two columns: from and to. Save this one, send it to whoever knows the codes, and open their answers here.</p><div class="vals" style="max-height:none"><div><b>Now</b><b>Change to</b></div>${rows}</div>${info.distinct > 500 ? `<p class="help">Showing the 500 most common of ${num(info.distinct)}. Use a value list for the rest.</p>` : ''}`, 'Apply', async f => {
    const m = { ...extra }; $$('[data-v]', f).forEach(i => { if (i.value !== i.dataset.v) m[i.dataset.v] = i.value; else delete m[i.dataset.v]; });
    if (!Object.keys(m).length) return 'Nothing is different yet. Change a value first.';
    return await addStep({ type: 'map_values', columns: [col], map: m }, 'Values matched.') ? '' : S.error;
  });
  let extra = {};
  const pick = $('select[name=col]', d); if (pick) pick.onchange = () => valueForm(pick.value);
  $('[data-w=out]', d).onclick = () => save(`${col.replace(/[^\w-]+/g, '_')}_values.csv`, SC.toCsv(['from', 'to', 'rows'], $$('[data-v]', d).map((i, k) => [i.dataset.v, i.value, info.values[k][1]]), true));
  $('[data-w=in]', d).onclick = () => chooseFile('.csv,.xlsx,.txt,.tsv', async file => { try { const pairs = await call('crosswalk', { data: await file.arrayBuffer(), name: file.name }); extra = Object.fromEntries(pairs.filter(([a, b]) => a !== b)); const m = new Map(pairs); $$('[data-v]', d).forEach(i => { if (m.has(i.dataset.v)) i.value = m.get(i.dataset.v); }); say(`${pairs.length} values read.`); } catch (e) { say(e.message); } });
}
async function columnMenu(col) {
  const c = S.res.after.columns.find(x => x.name === col), i = await call('column', { name: col });
  const d = dialog(col, `<p class="help">${TYPE[c.type]}. ${many(i.distinct, 'different value')}, ${num(i.blank)} blank.</p><p class="ex" style="font-size:15px;background:var(--field);border-radius:10px;padding:8px 12px;overflow-wrap:anywhere">${i.values.slice(0, 6).map(([v, n]) => `${esc(v)} (${num(n)})`).join('<br>') || 'No values'}</p><div class="pick">${['map_values', 'split_column', 'find_replace', c.type === 'date' ? 'normalize_dates' : c.type === 'phone' ? 'normalize_phone' : 'normalize_case', 'fill_missing', 'fill_down', 'dedupe_rows', 'drop_columns'].map(t => `<button type="button" data-t="${t}"><b>${STEP[t][0]}</b><span>${STEP[t][1]}</span></button>`).join('')}</div>`);
  d.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) stepForm(b.dataset.t, col); });
}

// ---- Make It My Own --------------------------------------------------------------------
/* Ask, copy, paste back, check. The app sends nothing: the person carries the text to a chat and back. */
async function mineForm() {
  const M = S.mine, cols = S.file ? S.res.after.columns : null, sets = (cols || []).filter(c => c.type === 'categorical' && c.distinct <= 20), values = {};
  for (const c of sets) values[c.name] = (await call('column', { name: c.name })).values.slice(0, 20).map(v => v[0]);
  const d = dialog('Make It My Own', `<p class="help">Your own AI chat writes the setup. The app checks it, and nothing changes until you say so.</p>
    <h3>1. Say what you need</h3>${txt('system', 'New system', M.system, 'Such as HubSpot, Salesforce, or your own database', 'maxlength="80"')}${sel('kind', 'What you are moving', Mine.KINDS, M.kind)}
    <label class="f">What it expects, if you know<small>Paste its field list or import rules. Leave it empty to start from the usual fields.</small><textarea name="notes" rows="4" maxlength="20000">${esc(M.notes)}</textarea></label>
    ${cols ? box('cols', `Include my ${many(cols.length, 'column name')}`, M.cols) + (sets.length ? `<fieldset class="f"><legend>Include the values used in</legend><small>Helps match codes such as A to Active. Skip any that hold names.</small><div class="cols">${sets.map(c => `<label class="check"><input type="checkbox" name="vals" value="${esc(c.name)}"${M.vals.includes(c.name) ? ' checked' : ''}>${esc(c.name)}</label>`).join('')}</div></fieldset>` : '') : '<p class="help">Open your spreadsheet first if you want your columns matched too.</p>'}
    <h3>2. Copy the request to your AI chat</h3><p class="help" id="holds"></p>
    <button type="button" class="btn go wide" data-m="copy">Copy the request</button><p class="help" id="copied" role="status"></p>
    <details data-m="read"><summary>Read it first</summary><textarea id="ask" class="mono" rows="10" readonly aria-label="The request"></textarea></details>
    <h3>3. Paste the whole reply</h3><label class="f"><span class="sr">The reply</span><textarea name="reply" class="mono" rows="6" spellcheck="false" autocapitalize="off" placeholder="Extra words around the answer are fine">${esc(M.reply)}</textarea></label>`, 'Check the reply', async f => {
    keep(); const got = Mine.read(M.reply); if (got.error) return got.error;
    const c = Mine.check(got.setup, S.file ? S.res.cols : null); if (c.error) return [c.error, ...c.left.slice(0, 3)].join(' ');
    try { await minePreview(c); } catch (e) { return 'That setup could not be tried on your file. Nothing was changed.'; }
    return '';
  });
  d.classList.add('mine-dlg');
  const f = $('form', d).elements, picks = () => $$('[name=vals]:checked', d), keep = () => { M.system = f.system.value.trim(); M.kind = f.kind.value; M.notes = f.notes.value.trim(); if (f.cols) M.cols = f.cols.checked; if (f.cols) M.vals = picks().map(i => i.value); M.reply = f.reply.value; };
  const write = () => {
    keep(); const withCols = cols && M.cols, used = withCols ? M.vals.filter(v => values[v]) : []; $$('[name=vals]', d).forEach(i => { i.disabled = !f.cols.checked; });
    $('#ask', d).value = Mine.request({ system: M.system, kind: M.kind, notes: M.notes, columns: withCols ? cols.map(c => ({ name: c.name, type: TYPE[c.type].toLowerCase(), values: used.includes(c.name) ? values[c.name] : null })) : null }, $('#format').textContent);
    $('#holds', d).textContent = `It holds what you typed above${withCols ? used.length ? `, your column names, and the values used in ${list(used)}` : ' and your column names' : ''}. It never holds your rows. The AI service you choose handles what you paste there, so leave out private details.`;
  };
  $('form', d).addEventListener('input', e => { if (e.target.id !== 'ask') { write(); $('#copied', d).textContent = ''; } }); write();
  $('[data-m=copy]', d).onclick = async () => {
    const a = $('#ask', d); let ok = false;
    try { await navigator.clipboard.writeText(a.value); ok = true; } catch (e) { $('[data-m=read]', d).open = true; a.focus(); a.select(); try { ok = document.execCommand('copy'); } catch (x) { /* shown below */ } }
    $('#copied', d).textContent = ok ? 'Copied. Paste it into your AI chat, then bring the whole reply back here.' : 'Your browser did not allow copying. The request is selected below, so copy it from there.';
  };
}
/* The same target for the preview and for real use, so what was shown is what is used. */
const mineTarget = s => ({ target: s.target, fields: s.fields.map(f => f.source ? { ...f, auto: false } : { ...f, source: '' }) });
async function minePreview({ setup, notes, left }) {
  const open = !!S.file, steps = [...plain(), ...setup.steps];
  let t = open ? await call('trial', { steps, target: mineTarget(setup) }) : null;
  if (t) {
    let lost = 0; setup.fields.forEach((f, i) => { const u = new Set(t.fields[i].unknown); if (u.size) { lost += u.size; const m = Object.entries(f.map).filter(([k]) => !u.has(k)); if (m.length) f.map = Object.fromEntries(m); else delete f.map; } });
    if (lost) left.push(`${many(lost, 'value match', 'value matches')} left out, because your file has no such value.`);
    setup.fields.forEach((f, i) => { if (f.source && !t.fields[i].source) { left.push(`${f.name}: nothing in your file fills ${f.source}.`); delete f.source; } });
  }
  const from = setup.fields.map((f, i) => t ? t.fields[i].source : ''), hits = i => t.changed.filter(c => c[0] === plain().length + i).reduce((a, c) => a + c[1], 0), fills = setup.fields.filter(f => f.default);
  const d = dialog('Check it before you use it', `<p><b>${esc(setup.target)}</b>: ${many(setup.fields.length, 'field')}${t ? `, ${from.filter(Boolean).length} matched to your columns` : ''}.${t ? ` On your file, ${many(t.ready, 'row')} would be ready and ${num(t.fix)} would need a fix.` : ' Your columns get matched when you open a file.'}</p>
    ${fills.length ? `<p class="warnbox"><b>It fills in blank cells.</b> ${fills.map(f => `${esc(f.name)} becomes "${esc(f.default)}"`).join(', ')}.</p>` : ''}
    <h3>Fields</h3><ul class="steps">${setup.fields.map((f, i) => `<li><span>${esc(f.name)}<small>${from[i] ? `From ${esc(from[i])}${f.source ? '' : ', the app\'s own guess'}` : t ? 'No column yet' : ''}${ruleWords(f).length ? `${from[i] || t ? '. ' : ''}Rules: ${esc(ruleWords(f).join(', '))}` : ''}</small>${f.allowed ? `<small>Allowed: ${f.allowed.map(esc).join(', ')}</small>` : ''}${f.pattern ? `<small>Pattern: ${esc(f.pattern)}</small>` : ''}${f.map ? `<small>Matches: ${Object.entries(f.map).map(([a, b]) => `${esc(a)} to ${esc(b)}`).join(', ')}</small>` : ''}</span></li>`).join('')}</ul>
    ${setup.steps.length ? `<h3>Cleaning steps</h3><ul class="steps">${setup.steps.map((s, i) => `<li><span>${esc(STEP[s.type][2](s))}<small>${hits(i) ? many(hits(i), 'change') : 'Nothing to change'}${s.into ? `. Makes ${esc([].concat(s.into).join(', '))}` : ''}</small></span></li>`).join('')}</ul>` : ''}
    ${notes.length ? `<h3>Notes from your AI chat</h3><ul class="plainlist">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    ${left.length ? `<h3>Not used (${left.length})</h3><ul class="plainlist">${left.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <p class="help">An AI chat can be wrong about a system's rules, so check them against its import guide.${S.target ? ' Your current fields are kept, and you can go back to them.' : ''}</p><button type="button" class="btn quiet" data-m="back">Back to the request and reply</button>`, 'Use it', async () => {
    if (!open) { S.pending = { mine: true, steps: [], target: setup.target, fields: setup.fields }; S.error = ''; drawStart(); say('Setup ready. Now open your spreadsheet.'); return ''; }
    const was = { steps: [...S.steps], target: S.target };
    S.before_mine = was; S.steps = [...S.steps, ...setup.steps.map(withId)]; S.target = mineTarget(setup); S.tab = 'match'; S.view = 'cleaned'; S.offset = 0; S.filter = null; S.open.clear();
    if (await run(`${many(setup.fields.length, 'field')} added.`) === false) { const why = S.error; S.steps = was.steps; S.target = was.target; S.before_mine = null; await run(); return why || 'That setup could not be used.'; }
    return '';
  });
  $('[data-m=back]', d).onclick = () => mineForm();
}

// ---- saving files ------------------------------------------------------------------
let vault = null; const inClaude = !!(window.claude && window.claude.use);
if (inClaude) window.claude.use('downloads').then(d => { vault = d; }).catch(() => {});
async function save(name, data) {
  if (inClaude) {
    if (!vault) vault = await window.claude.use('downloads').catch(() => null);
    if (!vault) { S.error = 'Saving files is not available in this view. Open the page in a browser on a computer.'; return draw(); }
    try { await vault.save({ filename: name, data }); say(`${name} saved.`); } catch (e) { if (e && e.code === 'declined') return say('Not saved.'); S.error = 'The file could not be saved. Please try again.'; draw(); }
    return;
  }
  const u = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' })), a = document.createElement('a'); a.href = u; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 30000); say(`${name} saved to your downloads.`);
}

// ---- actions -------------------------------------------------------------------------
const setTarget = (name, fields) => { S.target = { target: name, fields: [...new Set(fields.map(f => f.trim()).filter(Boolean))].map(n => ({ name: n, source: '' })) }; S.view = 'cleaned'; return run(`${many(S.target.fields.length, 'field')} added.`); };
const go = tab => { if (tab !== S.tab && $('.side')) $('.side').scrollTop = 0; S.tab = tab; if (tab === 'get' && S.target && S.res.target.fix && S.view === 'cleaned') { S.view = 'fix'; S.offset = 0; S.filter = null; return loadPage(true); } draw(); if (innerWidth < 1024) scrollTo(0, 0); };
const showData = () => { if (innerWidth < 1024) { S.tab = 'data'; scrollTo(0, 0); } S.offset = 0; return loadPage(true).then(() => { if (innerWidth < 1024) $('#tab-data').focus({ preventScroll: true }); }); };
const issue = b => S.res.after.issues[+b.dataset.i];
const ACT = {
  choose: () => chooseFile('.csv,.tsv,.txt,.xlsx,.xlsm,.json', takeFile),
  setup: () => chooseFile('.json', takeFile),
  home: () => { if (!S.file) return; if (!S.steps.length && !S.target) return leave(); dialog('Open another file?', `<p>Your steps and matches for ${esc(S.file.name)} close with it. Save the setup first if you want them again.</p><button type="button" class="btn" data-act="save" data-w="setup">Save the setup</button>`, 'Open another file', () => { leave(); }); },
  sample: () => { const T = SAMPLE.schema; return openFile(new TextEncoder().encode(SAMPLE.csv).buffer, 'client_contacts.csv').then(() => { S.target = { target: T.target, fields: T.fields.map(f => { const o = { ...f, source: '' }; delete o.map; if (f.name === T.key) o.required = o.unique = true; return o; }) }; return run(); }); },
  safe: () => { S.steps.unshift(...S.safe.filter(s => !S.steps.some(x => JSON.stringify(x.s) === JSON.stringify(s))).map(withId)); return run('Safe fixes applied.'); },
  fix: b => addStep(issue(b).fix, 'Fixed.'),
  monthfirst: b => { const f = { ...issue(b).fix }; delete f.day_first; return addStep(f, 'Read month first.').then(() => { S.skipped.add('ambiguous_dates|' + f.columns[0]); draw(); }); },
  edit: b => { const i = issue(b); stepForm(i.fix.type, i.column, i.fix); },
  show: b => { S.filter = { issue: issue(b) }; S.view = 'cleaned'; return showData(); },
  reason: b => { S.filter = { reason: b.dataset.r }; S.view = 'fix'; return showData(); },
  skip: b => { const i = issue(b); S.skipped.add(i.code + '|' + i.column); draw(); say('Skipped.'); },
  unskip: () => { S.skipped.clear(); draw(); },
  undo: b => { S.steps = S.steps.filter(x => x.id !== +b.dataset.id); return run('Undone.'); },
  menu: () => { const d = dialog('Add a cleaning step', `<div class="pick">${MENU.map(t => `<button type="button" data-t="${t}"><b>${STEP[t][0]}</b><span>${STEP[t][1]}</span></button>`).join('')}</div>`); d.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) stepForm(b.dataset.t); }); },
  col: b => columnMenu(b.dataset.c),
  view: b => { S.view = b.dataset.v; S.offset = 0; return loadPage(); },
  clearfilter: () => { S.filter = null; S.offset = 0; return loadPage(); },
  prev: () => { S.offset = Math.max(0, S.offset - PAGE); return loadPage().then(() => { $('.grid').scrollTop = 0; }); },
  next: () => { S.offset += PAGE; return loadPage().then(() => { $('.grid').scrollTop = 0; }); },
  template: () => chooseFile('.csv,.tsv,.txt,.xlsx,.xlsm', async f => { try { await setTarget(f.name.replace(/\.[^.]+$/, ''), await call('fields', { data: await f.arrayBuffer(), name: f.name })); } catch (e) { S.error = e.message; draw(); } }),
  typefields: () => dialog('Field names in the new system', '<label class="f">One on each line<textarea name="t" rows="9" autocapitalize="off" spellcheck="false"></textarea></label>', 'Match my columns', async f => { const n = f.elements.t.value.split(/[\n\t]+/).map(x => x.trim()).filter(Boolean); if (!n.length) return 'Add at least one field name.'; await setTarget('New system', n); }),
  samefields: () => setTarget('New system', S.res.cols),
  addfield: () => dialog('Add a field', txt('n', 'Field name'), 'Add', async f => { const n = f.elements.n.value.trim(); if (!n) return 'Type a name.'; if (S.target.fields.some(x => x.name === n)) return 'That field is already there.'; S.target.fields.push({ name: n, source: '' }); await run('Field added.'); }),
  dropfield: b => { S.target.fields.splice(+b.dataset.k, 1); S.open.clear(); if (!S.target.fields.length) S.target = null; return run('Field removed.'); },
  mine: () => mineForm(),
  unmine: () => { const b = S.before_mine; if (!b) return; S.steps = b.steps; S.target = b.target; S.before_mine = null; S.open.clear(); return run('Back to how it was.'); },
  cleartarget: () => { S.target = null; S.before_mine = null; S.open.clear(); return run(); },
  lookup: b => chooseFile('.csv,.tsv,.txt,.xlsx,.xlsm', async f => {
    const t = S.target && S.target.fields[+b.dataset.k]; if (!t) return;
    try { const was = t.lookup, r = await call('list', { data: await f.arrayBuffer(), name: f.name, field: t.name, source: t.source }); t.lookup = { file: f.name, ref: r.ref, column: was && r.cols.includes(was.column) ? was.column : r.column };
      for (const o of S.target.fields) if (o.lookup && !o.lookup.ref && o.lookup.file === f.name) o.lookup.ref = r.ref; // one file can serve several fields of a saved setup
     } catch (e) { S.error = e.message; return draw(); }
    await run(); const n = S.res.target.fields[+b.dataset.k].bad; say(n ? `${many(n, 'row')} to fix in ${t.name}.` : `Every ${t.name} is in ${f.name}.`);
  }),
  nolookup: b => { delete S.target.fields[+b.dataset.k].lookup; return run('No longer checked.'); },
  guess: b => { const k = +b.dataset.k, f = S.target.fields[k]; f.map = { ...f.map }; S.res.target.fields[k].loose.forEach(([v]) => { const g = guess(v, f.allowed); if (g && !f.map[v]) f.map[v] = g; }); return run('Likely matches filled in.'); },
  format: b => { S.format = b.dataset.f; draw(); },
  near: async b => { b.disabled = true; b.textContent = 'Looking...'; S.near = await call('near'); draw(); say(S.near.skipped ? 'Too many rows for this check.' : many(S.near.pairs.length, 'pair') + ' found.'); },
  save: async b => { const f = await call('export', { what: b.dataset.w, format: S.format, steps: plain(), near: S.near }); return save(f.name, f.data); },
};
function leave() { Object.assign(S, { file: null, res: null, steps: [], target: null, page: null, error: '', filter: null }); drawStart(); $('#main').focus({ preventScroll: true }); }
const CH = {
  sheet: e => openFile(null, S.file.name, { sheet: e.value, keep: true }),
  header: e => openFile(null, S.file.name, { sheet: S.file.sheet || undefined, headerRow: Math.max(1, +e.value || 1), keep: true }),
  tname: e => { S.target.target = e.value.trim() || 'New system'; },
  source: e => { const f = S.target.fields[+e.dataset.k]; f.source = e.value; f.auto = false; return run(); },
  rule: e => { const f = S.target.fields[+e.dataset.k], k = e.dataset.r, v = e.type === 'checkbox' ? e.checked : e.value; f[k] = k === 'allowed' ? v.split(',').map(x => x.trim()).filter(Boolean) : v; if (k === 'pattern' && v) { try { SC.pyRegex(`^(?:${v})$`); } catch (x) { f[k] = ''; S.error = 'That pattern is not valid. Check the brackets.'; return draw(); } } return run(); },
  lookcol: e => { S.target.fields[+e.dataset.k].lookup.column = e.value; return run(); },
  mapval: e => { const f = S.target.fields[+e.dataset.k]; f.map = { ...f.map }; if (e.value) f.map[e.dataset.v] = e.value; else delete f.map[e.dataset.v]; return run(); },
};
document.addEventListener('click', e => {
  const t = e.target.closest('[data-tab]'); if (t && t.tagName === 'BUTTON') return go(t.dataset.tab);
  const b = e.target.closest('[data-act]'); if (b && ACT[b.dataset.act] && !b.disabled) ACT[b.dataset.act](b);
});
document.addEventListener('change', e => { const k = e.target.dataset && e.target.dataset.ch; if (k) CH[k](e.target); });
document.addEventListener('toggle', e => { const k = e.target.dataset && e.target.dataset.keep; if (k) S.open[e.target.open ? 'add' : 'delete'](k); }, true);
document.addEventListener('keydown', e => { const t = e.target.closest && e.target.closest('[role=tab]'); if (!t || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return; const all = $$('[role=tab]').filter(x => x.offsetParent), n = all[(all.indexOf(t) + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length]; n.focus(); n.click(); });
let over = 0;
addEventListener('dragover', e => { e.preventDefault(); clearTimeout(over); const d = $('#drop'); if (d) { d.classList.add('over'); over = setTimeout(() => d.classList.remove('over'), 160); } });
addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f && !$('dialog')) takeFile(f); });
addEventListener('beforeunload', e => { if (!inClaude && S.file && (S.steps.length || S.target)) e.preventDefault(); });

// ---- colors, shared with Mike's other pages ------------------------------------------
{
  const F = [['aqua', 'Aqua', '#6fd3ee', '#1aa3c7', '#0f86a8', '#fff', '#dff3fa', '#0a5f78'], ['tangerine', 'Tangerine', '#ffc27a', '#ff9a2e', '#e57d10', '#4a2400', '#ffefdc', '#8a4200'], ['grape', 'Grape', '#c3a4ea', '#8b5cc4', '#6d3fa8', '#fff', '#efe6fa', '#4d2a80'], ['lime', 'Lime', '#b5e58a', '#7cc242', '#5ea52a', '#1f3d0c', '#eaf7dc', '#2f6b0f'], ['strawberry', 'Strawberry', '#f7a0b3', '#e44a6c', '#c8304f', '#fff', '#fde6ec', '#8f1d36'], ['blueberry', 'Blueberry', '#94b8f5', '#3f7be0', '#2a5fc0', '#fff', '#e3ecfc', '#1d4590'], ['black', 'Black', '#5c5c66', '#2b2b31', '#111114', '#fff', '#ececef', '#18181b'], ['slate', 'Slate', '#a3b1bf', '#5f6f80', '#435160', '#fff', '#e8edf2', '#2f3b48'], ['matrix', 'Matrix', '#4dff88', '#00c853', '#00872f', '#001a08', '#0b2414', '#4dff88']];
  let t = {}; try { t = JSON.parse(localStorage.getItem('candy.theme.v1')) || {}; } catch (e) { /* no storage */ }
  let fl = F.some(f => f[0] === t.flavor) ? t.flavor : 'aqua', chosen = ['light', 'dark'].includes(t.mode) ? t.mode : null; const mq = matchMedia('(prefers-color-scheme: dark)');
  const mode = () => fl === 'matrix' ? 'dark' : chosen || document.documentElement.dataset.host || (mq.matches ? 'dark' : 'light');
  const paint = () => { const r = document.documentElement, f = F.find(x => x[0] === fl); r.dataset.theme = mode(); r.dataset.flavor = fl; ['--fa', '--fb', '--fc', '--fink', '--fsoft', '--fdeep'].forEach((k, i) => r.style.setProperty(k, f[i + 2])); $$('.dot').forEach(d => d.setAttribute('aria-pressed', d.dataset.f === fl)); $('#lights').textContent = mode() === 'dark' ? 'Light mode' : 'Dark mode'; };
  $('#palette').innerHTML = F.map(f => `<button type="button" class="dot" data-f="${f[0]}" aria-label="${f[1]}"><i style="background:linear-gradient(160deg,${f[2]},${f[3]})"></i></button>`).join('') + '<button type="button" class="btn quiet" id="lights"></button>';
  $('#pal').onclick = () => { const p = $('#palette'); p.hidden = !p.hidden; $('#pal').setAttribute('aria-expanded', !p.hidden); };
  $('#palette').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.id === 'lights') chosen = mode() === 'dark' ? 'light' : 'dark'; else fl = b.dataset.f; try { localStorage.setItem('candy.theme.v1', JSON.stringify(chosen ? { flavor: fl, mode: chosen } : { flavor: fl })); } catch (x) { /* no storage */ } paint(); };
  mq.addEventListener('change', paint); paint();
}

// A new version of a Claude page reloads it. Keep the choices, never the data.
const hot = window.claude && window.claude.hot;
if (hot && hot.snapshot) hot.snapshot(() => ({ steps: plain(), target: S.target }));
const boot = d => { if (d && ((d.steps && d.steps.length) || d.target)) S.pending = { steps: d.steps || [], target: d.target && d.target.target, fields: d.target ? d.target.fields : undefined }; drawStart(); };
if (hot && hot.ready) hot.ready(boot); else boot();
}
