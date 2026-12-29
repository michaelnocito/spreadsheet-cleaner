/* Make It My Own: the request a person copies to their own AI chat, and the checks on what comes back.
   The app never contacts an AI. A reply is text from a stranger: only known fields, types, sizes and columns get through. */
const Mine = (() => {
  'use strict';
  const EXAMPLE = 'EXAMPLE SYSTEM', FLAG = 'spreadsheet_cleaner_setup';
  const KINDS = [['contacts', 'People or contacts'], ['companies', 'Companies or accounts'], ['deals', 'Deals or orders'], ['products', 'Products or stock'], ['employees', 'Employees'], ['records', 'Something else']];
  const DATES = ['%Y-%m-%d', '%m/%d/%Y', '%d/%m/%Y', '%d-%b-%Y', '%Y%m%d'];
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const show = v => { const s = typeof v === 'string' ? v : JSON.stringify(v) ?? String(v); return `"${s.length > 40 ? s.slice(0, 40) + '...' : s}"`; };

  /* o: {system, kind, notes, columns: [{name, type, values?}] or null}. Never holds rows. */
  function request(o, format) {
    const cols = o.columns, lists = (cols || []).filter(c => c.values && c.values.length);
    return `I am moving ${o.kind || 'records'} into ${o.system || 'a new system'}. Please write a setup for Spreadsheet Cleaner, an app that checks and reshapes my spreadsheet on my own device. You will not see my data, only what is written here.

WHAT THE NEW SYSTEM EXPECTS
${o.notes || `I have no notes on it. Use the usual import fields${o.system ? ' for ' + o.system : ' for these records'}, and say in "notes" which ones I should check.`}

MY SPREADSHEET
${cols ? `Column names:\n${cols.map(c => `- ${JSON.stringify(c.name)}${c.type ? ` (${c.type})` : ''}`).join('\n')}` : 'I have not opened it yet. Leave out "source", "map" and "steps".'}${lists.length ? `\nValues used in some columns:\n${lists.map(c => `- ${JSON.stringify(c.name)}: ${c.values.map(v => JSON.stringify(v)).join(', ')}`).join('\n')}` : ''}

${format.trim()}
`;
  }

  // ---- reading the reply -------------------------------------------------------
  /* Every complete {...} in the text, skipping braces inside quotes. */
  function objects(text) {
    const out = []; let at = 0, open = false;
    for (let tries = 0; tries < 300; tries++) {
      const start = text.indexOf('{', at); if (start < 0) break;
      let depth = 0, quoted = false, end = -1;
      for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; } else if (c === '"') quoted = true; else if (c === '{') depth++; else if (c === '}' && !--depth) { end = i; break; }
      }
      if (end < 0) { open = true; at = start + 1; continue; }
      out.push(text.slice(start, end + 1)); at = end + 1;
    }
    return { out, open };
  }
  const parse = s => { try { return JSON.parse(s); } catch (e) { return null; } };
  /* Some chats turn quotes curly or leave a comma before a bracket. */
  const mend = s => s.replace(/[\u201c\u201d\u201e]/g, '"').replace(/,(\s*[}\]])/g, '$1');
  /* -> {setup} or {error}. The last setup wins, because a chat may correct itself. */
  function read(text) {
    text = String(text || '');
    if (!text.trim()) return { error: 'Paste the reply first.' };
    if (text.length > 400000) return { error: 'That is too long to be a setup. Paste only the chat\'s reply.' };
    let sawExample = false, sawBroken = false, sawOpen = false;
    for (const t of [text, mend(text)]) {
      const { out, open } = objects(t); sawOpen = sawOpen || open; let best = null;
      for (const piece of out) {
        const v = parse(piece); if (!isObj(v)) { sawBroken = sawBroken || /"fields"|cleaner_setup/.test(piece); continue; }
        if (!(FLAG in v) && !Array.isArray(v.fields)) continue;
        if (v.target === EXAMPLE) { sawExample = true; continue; }
        best = v;
      }
      if (best) return { setup: best };
    }
    if (sawExample && !sawBroken) return { error: 'That looks like the request, or its example. Paste the chat\'s own reply.' };
    if (sawOpen && /"fields"|cleaner_setup/.test(text)) return { error: 'The reply looks cut off. Ask the chat to send the whole setup again, then paste all of it.' };
    if (sawBroken) return { error: 'The setup in that reply has a typing mistake the app cannot read. Ask the chat: "Send it again as valid JSON."' };
    return { error: 'No setup was found in that text. Paste the chat\'s whole reply, with the part between { and }.' };
  }

  // ---- checking it ---------------------------------------------------------------
  /* A pattern must finish quickly on any cell: no repeated group, and few parts that can be longer or shorter. */
  function patternProblem(p) {
    if (p.length > 120) return 'too long';
    if (/\\[1-9kpP]|\(\?/.test(p)) return 'too complex';
    const bare = p.replace(/\\./g, 'x').replace(/\[[^\]]*\]/g, 'x');
    if (/\)\s*[*+{]/.test(bare) || (bare.match(/[*+]|\{\d*,\d*\}/g) || []).length > 2 || (bare.match(/\?/g) || []).length > 3 || (bare.match(/\d+(?=[,\d]*\})/g) || []).some(n => +n > 200)) return 'too complex';
    try { SC.pyRegex(`^(?:${p})$`); } catch (e) { return 'not valid'; }
    return '';
  }
  /* cols: the table's columns now, or null with no file open.
     -> {setup: {target, fields, steps}, notes, left: [what was not used and why]} or {error} */
  function check(raw, cols) {
    const left = [], seen = new Set(), skip = m => { if (!seen.has(m) && left.length < 60) { seen.add(m); left.push(m); } };
    /* Plain text of a sensible size, or null. Refuses formulas, tags and hidden characters. */
    const text = (v, max, what) => {
      if (typeof v === 'number' && isFinite(v)) v = String(v);
      if (typeof v !== 'string') { skip(`${what} was not text.`); return null; }
      const s = v.trim();
      if (!s || s.length > max) { skip(`${what} was ${s ? `longer than ${max} characters` : 'empty'}.`); return null; }
      if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/.test(s)) { skip(`${what} held hidden characters.`); return null; }
      if (SC.guard(s) !== s || /<\s*[a-z!/]|javascript:/i.test(s)) { skip(`${what} looked like a formula or code: ${show(s)}.`); return null; }
      return s;
    };
    const known = cols ? [...cols] : [], key = s => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const column = v => { if (typeof v !== 'string') return ''; if (known.includes(v)) return v; const m = known.filter(c => key(c) === key(v)); return m.length === 1 ? m[0] : ''; };
    const whole = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;

    // steps
    const steps = [], asked = Array.isArray(raw.steps) ? raw.steps : [];
    if (!cols && asked.length) skip('Cleaning steps need your file open first, so none were used.');
    const pick = (list, v) => v === undefined || list.includes(v), REMOVES = ['dedupe_rows', 'drop_columns', 'drop_empty_columns', 'remove_extra_rows', 'find_replace', 'fill_missing', 'fill_down', 'map_values', 'blank_placeholders', 'blank_excel_errors'];
    for (const s of cols ? asked.slice(0, 30) : []) {
      if (!isObj(s) || typeof s.type !== 'string') { skip('A cleaning step had no type.'); continue; }
      if (REMOVES.includes(s.type)) { skip(`The step ${show(s.type)} removes, fills in or replaces data, so it stays your choice. You can add it under Fix.`); continue; }
      const at = (Array.isArray(s.columns) ? s.columns : [s.columns]).map(c => [c, column(c)]), bad = at.filter(x => !x[1]), names = [...new Set(at.map(x => x[1]).filter(Boolean))], what = `The step ${show(s.type)}`;
      if (bad.length) { skip(`${what} names a column that is not in your file: ${show(bad[0][0])}.`); continue; }
      const fresh = (list, n) => { const out = (Array.isArray(list) ? list : []).map(x => text(x, 80, 'A new column name')); return out.length >= n && out.length <= 10 && !out.includes(null) && new Set(out.map(key)).size === out.length && !out.some(x => known.some(k => key(k) === key(x))) ? out : null; };
      let o = null;
      if (s.type === 'split_column' && names.length === 1) {
        const need = { full_name: 4, city_state_zip: 3, delimiter: 2 }[s.mode], into = need && fresh(s.into, need);
        if (into && (s.mode === 'delimiter' ? typeof s.delimiter === 'string' && s.delimiter && s.delimiter.length <= 5 : into.length === need)) { o = { type: s.type, columns: names, mode: s.mode, into, keep_original: true }; if (s.mode === 'delimiter') o.delimiter = s.delimiter; }
      } else if (s.type === 'merge_columns' && names.length >= 2) {
        const into = fresh([s.into], 1), sep = s.separator === undefined ? ' ' : s.separator;
        if (into && typeof sep === 'string' && sep.length <= 5 && !/[<>\n\r]/.test(sep)) o = { type: s.type, columns: names, separator: sep, into: into[0], keep_original: true };
      } else if (s.type === 'normalize_dates') {
        if (pick(DATES, s.format)) { o = { type: s.type, columns: names, format: s.format || DATES[0] }; if (s.day_first === true) o.day_first = true; }
      } else if (s.type === 'normalize_phone') {
        const cc = String(s.country_code ?? '1').replace(/^\+/, ''); if (pick(['e164', 'national', 'digits'], s.format) && /^[1-9]\d{0,2}$/.test(cc)) o = { type: s.type, columns: names, format: s.format || 'e164', country_code: cc };
      } else if (s.type === 'normalize_state') { if (pick(['code', 'name'], s.format)) o = { type: s.type, columns: names, format: s.format || 'code' };
      } else if (s.type === 'normalize_case') { if (['title', 'upper', 'lower'].includes(s.mode)) o = { type: s.type, columns: names, mode: s.mode };
      } else if (s.type === 'pad_zeros') { if (names.length === 1 && whole(s.width, 2, 30)) o = { type: s.type, columns: names, width: s.width };
      } else if (!['split_column', 'merge_columns'].includes(s.type)) { skip(`${what} is not one the app takes from a reply.`); continue; }
      if (!o || !names.length) { skip(`${what} was missing something it needs, or its settings were not ones the app has.`); continue; }
      steps.push(o); for (const n of o.type === 'split_column' ? o.into : o.type === 'merge_columns' ? [o.into] : []) known.push(n);
    }
    if (cols && asked.length > 30) skip(`Only the first 30 of ${asked.length} steps were read.`);

    // fields
    const fields = [], list = Array.isArray(raw.fields) ? raw.fields : [], KEYS = ['name', 'source', 'type', 'required', 'unique', 'max_length', 'min', 'max', 'allowed', 'map', 'pattern', 'default'];
    if (list.length > 200) skip(`Only the first 200 of ${list.length} fields were read.`);
    for (const f of list.slice(0, 200)) {
      if (!isObj(f)) { skip('A field was not written as a field.'); continue; }
      const name = text(f.name, 80, 'A field name'); if (!name) continue;
      if (fields.some(x => x.name === name)) { skip(`${name} was listed twice. The first one is used.`); continue; }
      const o = { name }, no = (k, why) => skip(`${name}: ${k} was left out, because ${why}.`), has = k => f[k] !== undefined && f[k] !== null && f[k] !== '';
      for (const k of Object.keys(f)) if (!KEYS.includes(k)) no(show(k), 'the app has no such rule');
      if (has('source') && cols) { const c = column(f.source); if (c) o.source = c; else no('its column', `${show(f.source)} is not in your file`); }
      if (has('type')) { if (SC.TYPES.includes(f.type)) o.type = f.type; else no('type', `${show(f.type)} is not one the app knows`); }
      for (const k of ['required', 'unique']) if (has(k)) { if (typeof f[k] === 'boolean') { if (f[k]) o[k] = true; } else no(k, 'it must be true or false'); }
      if (has('max_length')) { if (whole(f.max_length, 1, 32767)) o.max_length = f.max_length; else no('the longest length', 'it is not a sensible number'); }
      for (const k of ['min', 'max']) if (has(k)) { if (typeof f[k] === 'number' && isFinite(f[k])) o[k] = f[k]; else no(k === 'min' ? 'the smallest number' : 'the largest number', 'it is not a number'); }
      if (o.min !== undefined && o.max !== undefined && o.min > o.max) { delete o.min; delete o.max; no('the number range', 'the smallest is above the largest'); }
      if (has('allowed')) { if (Array.isArray(f.allowed)) { const a = [...new Set(f.allowed.slice(0, 200).map(v => text(v, 100, `${name}: an allowed value`)).filter(Boolean))]; if (a.length) o.allowed = a; if (f.allowed.length > 200) no('part of the allowed list', 'it holds more than 200 values'); } else no('the allowed list', 'it is not a list'); }
      if (has('pattern')) { const why = typeof f.pattern === 'string' ? patternProblem(f.pattern) : 'not text'; if (why) no('the pattern', `it is ${why}`); else o.pattern = f.pattern; }
      if (has('default')) { const d = text(f.default, 200, `${name}: the value for blanks`); if (d && o.allowed && !o.allowed.includes(d)) no('the value for blanks', `${show(d)} is not in the allowed list`); else if (d) o.default = d; }
      if (has('map') && !cols) skip('Value matches need your file open first, so none were used.');
      if (has('map') && cols) {
        if (!isObj(f.map)) no('the value matches', 'they are not written as pairs');
        else {
          if (Object.keys(f.map).some(a => !SC.strip(a))) no('the match for blank cells', 'blanks are only filled by a value for blanks');
          const pairs = Object.entries(f.map).slice(0, 200).filter(([a]) => a !== '__proto__' && SC.strip(a) && a.length <= 200).map(([a, b]) => [a, text(b, 100, `${name}: a value match`)]).filter(x => x[1]);
          const ok = o.allowed ? pairs.filter(([a, b]) => o.allowed.includes(b) || (skip(`${name}: the match ${show(a)} to ${show(b)} was left out, because that value is not allowed.`), false)) : pairs;
          if (ok.length) o.map = Object.fromEntries(ok);
        }
      }
      fields.push(o);
    }
    if (!fields.length) return { error: 'That reply has no fields the app can use. Ask the chat to follow the "How to reply" part of the request.', left };
    for (const k of Object.keys(raw)) if (![FLAG, 'target', 'steps', 'fields', 'notes'].includes(k)) skip(`${show(k)} is not something the app takes from a reply.`);
    const target = (typeof raw.target === 'string' && text(raw.target, 80, 'The system name')) || 'New system';
    const notes = (Array.isArray(raw.notes) ? raw.notes : []).slice(0, 6).filter(n => typeof n === 'string' && n.trim() && !/https?:|www\.|<\s*[a-z!/]/i.test(n)).map(n => n.replace(/\s+/g, ' ').trim().slice(0, 240));
    return { setup: { target, fields, steps }, notes, left };
  }
  return { KINDS, request, read, check };
})();
