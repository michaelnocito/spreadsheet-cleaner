/* Spreadsheet Cleaner engine for the browser.
   A port of the Python engine in spreadsheet_cleaner/. Same checks, same steps,
   same setup file. tests/test_web_parity.py runs both on the same files and
   fails if they disagree. No network, no storage, no DOM: it can run in a
   Web Worker or in Node. */
const SC = (() => {
  'use strict';
  const VERSION = '0.6.0';

  // ---- text ------------------------------------------------------------------
  const WS = '[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
  const WS_RUN = new RegExp(WS + '+', 'g');
  const WS_ENDS = new RegExp('^' + WS + '+|' + WS + '+$', 'g');
  const strip = s => s.replace(WS_ENDS, '');
  const collapse = s => strip(s.replace(WS_RUN, ' '));
  const cf = s => s.toLowerCase().replace(/ß/g, 'ss');
  const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u0084\u0086-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/;
  const HIDDEN_G = new RegExp(HIDDEN.source, 'g');
  const MOJI = /[\u00c2-\u00c5\u00e2][\u0080-\u00bf\u0152-\u0192\u02c6-\u02dc\u2013-\u2122]/;
  const hasHidden = s => HIDDEN.test(s);
  const stripHidden = s => s.replace(HIDDEN_G, '');
  const CP1252 = (() => {
    const hi = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';
    const m = new Map();
    for (let i = 0; i < 256; i++) m.set(i >= 128 && i < 160 ? hi[i - 128] : String.fromCharCode(i), i);
    return m;
  })();
  function repairEncoding(s) {
    if (!MOJI.test(s)) return s;
    const bytes = [];
    for (const c of s) { const b = CP1252.get(c); if (b === undefined) return s; bytes.push(b); }
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(new Uint8Array(bytes)); } catch (e) { return s; }
  }
  const fold = s => cf(s.normalize('NFKD').replace(/\p{M}/gu, ''));
  const fingerprint = s => [...new Set(fold(s).replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean))].sort().join(' ');
  const cap = s => s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s;
  const titleCase = s => s.replace(/\p{L}+(?:['\u2019]\p{L}+)*/gu, m => {
    const w = m.toLowerCase();
    if (w.length > 2 && (w[1] === "'" || w[1] === '\u2019')) return w[0].toUpperCase() + w[1] + cap(w.slice(2));
    if (w.length > 3 && w.startsWith('mc')) return 'Mc' + cap(w.slice(2));
    return w[0].toUpperCase() + w.slice(1);
  });
  const nameWords = n => n.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const isPhoneName = n => /\b(phone|mobile|cell|fax|tel|telephone)\b/.test(nameWords(n));
  const count = arr => { const m = new Map(); for (const v of arr) m.set(v, (m.get(v) || 0) + 1); return m; };
  const by = (...fns) => (a, b) => { for (const f of fns) { const x = f(a), y = f(b); if (x < y) return -1; if (x > y) return 1; } return 0; };
  const zfill = (s, n) => s.padStart(n, '0');

  /* difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() */
  function ratio(a, b) {
    a = [...a]; b = [...b];
    const total = a.length + b.length;
    if (!total) return 1;
    const b2j = new Map();
    b.forEach((c, j) => { const l = b2j.get(c); if (l) l.push(j); else b2j.set(c, [j]); });
    let hits = 0;
    const queue = [[0, a.length, 0, b.length]];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop();
      let bi = alo, bj = blo, size = 0, prev = new Map();
      for (let i = alo; i < ahi; i++) {
        const next = new Map();
        for (const j of b2j.get(a[i]) || []) {
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (prev.get(j - 1) || 0) + 1;
          next.set(j, k);
          if (k > size) { bi = i - k + 1; bj = j - k + 1; size = k; }
        }
        prev = next;
      }
      if (size) {
        hits += size;
        if (alo < bi && blo < bj) queue.push([alo, bi, blo, bj]);
        if (bi + size < ahi && bj + size < bhi) queue.push([bi + size, ahi, bj + size, bhi]);
      }
    }
    return 2 * hits / total;
  }
  function couldReach(a, b, limit) {
    const total = a.length + b.length;
    if (!total) return true;
    if (2 * Math.min(a.length, b.length) / total < limit) return false;
    const left = count(b); let same = 0;
    for (const c of a) { const n = left.get(c) || 0; if (n > 0) { same++; left.set(c, n - 1); } }
    return 2 * same / total >= limit;
  }

  // ---- types -----------------------------------------------------------------
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MONTH_NO = { sept: 9 };
  MONTHS.forEach((m, i) => { MONTH_NO[m.toLowerCase()] = i + 1; MONTH_NO[m.slice(0, 3).toLowerCase()] = i + 1; });
  const TIME = '(?<H>\\d{1,2}):(?<M>\\d{2})(?::(?<S>\\d{2})(?:\\.\\d+)?)?';
  const SHAPES = [
    ['(?<Y>\\d{4})-(?<m>\\d{1,2})-(?<d>\\d{1,2})', 'YYYY-MM-DD', ''],
    ['(?<Y>\\d{4})/(?<m>\\d{1,2})/(?<d>\\d{1,2})', 'YYYY/MM/DD', ''],
    ['(?<a>\\d{1,2})/(?<b>\\d{1,2})/(?<Y>\\d{4})', 'MM/DD/YYYY', 'DD/MM/YYYY'],
    ['(?<a>\\d{1,2})-(?<b>\\d{1,2})-(?<Y>\\d{4})', 'MM-DD-YYYY', 'DD-MM-YYYY'],
    ['(?<a>\\d{1,2})/(?<b>\\d{1,2})/(?<y>\\d{2})', 'MM/DD/YY', 'DD/MM/YY'],
    ['(?<d>\\d{1,2})\\.(?<m>\\d{1,2})\\.(?<Y>\\d{4})', 'DD.MM.YYYY', ''],
    ['(?<mon>[A-Za-z]{3,9})\\.? +(?<d>\\d{1,2}), *(?<Y>\\d{4})', 'Month DD, YYYY', ''],
    ['(?<mon>[A-Za-z]{3,9})\\.? +(?<d>\\d{1,2}) +(?<Y>\\d{4})', 'Month DD YYYY', ''],
    ['(?<d>\\d{1,2}) +(?<mon>[A-Za-z]{3,9})\\.?,? +(?<Y>\\d{4})', 'DD Month YYYY', ''],
    ['(?<d>\\d{1,2})-(?<mon>[A-Za-z]{3,9})-(?<Y>\\d{4})', 'DD-Mon-YYYY', ''],
    ['(?<d>\\d{1,2})-(?<mon>[A-Za-z]{3,9})-(?<y>\\d{2})', 'DD-Mon-YY', ''],
    ['(?<mon>[A-Za-z]{3,9})\\.? +(?<Y>\\d{4})', 'Month YYYY', ''],
    ['(?<Y>\\d{4})-(?<m>\\d{1,2})-(?<d>\\d{1,2})[ T]' + TIME + 'Z?', 'YYYY-MM-DD HH:MM:SS', ''],
    ['(?<a>\\d{1,2})/(?<b>\\d{1,2})/(?<Y>\\d{4}) +' + TIME, 'MM/DD/YYYY HH:MM', 'DD/MM/YYYY HH:MM'],
  ].map(([p, m, d]) => [new RegExp('^(?:' + p + ')$'), m, d]);

  function buildDate(g, mo, d) {
    const y = g.Y ? +g.Y : (+g.y < 69 ? 2000 + +g.y : 1900 + +g.y);
    const H = +(g.H || 0), M = +(g.M || 0), S = +(g.S || 0);
    if (y < 1 || mo < 1 || mo > 12 || d < 1 || H > 23 || M > 59 || S > 59) return null;
    const t = new Date(Date.UTC(2000, mo, 0)); t.setUTCFullYear(y, mo, 0);
    return d > t.getUTCDate() ? null : { y, mo, d, H, M, S };
  }
  function readDate(value, dayFirst) {
    const v = strip(value);
    if (v.length < 6 || v.length > 30 || !/\d/.test(v.slice(-8))) return null;
    for (const [re, ml, dl] of SHAPES) {
      const m = re.exec(v); if (!m) continue;
      const g = m.groups; let ways;
      if (g.a !== undefined) {
        ways = [[+g.a, +g.b, ml], [+g.b, +g.a, dl]];
        if (dayFirst) ways.reverse();
      } else ways = [[g.mon ? MONTH_NO[g.mon.toLowerCase()] || 0 : +g.m, +(g.d || 1), ml]];
      for (const [mo, d, label] of ways) { const t = buildDate(g, mo, d); if (t) return [t, label]; }
    }
    return null;
  }
  const dateFormat = v => { const r = readDate(v, false); return r ? r[1] : null; };
  function strftime(t, fmt) {
    const p = n => zfill(String(n), 2);
    const map = { Y: zfill(String(t.y), 4), y: p(t.y % 100), m: p(t.mo), d: p(t.d), H: p(t.H), M: p(t.M), S: p(t.S), B: MONTHS[t.mo - 1], b: MONTHS[t.mo - 1].slice(0, 3), I: p(t.H % 12 || 12), p: t.H < 12 ? 'AM' : 'PM', '%': '%' };
    return fmt.replace(/%([A-Za-z%])/g, (m, c) => c in map ? map[c] : m);
  }
  const NUMERIC_DATE = /^(\d{1,2})([/-])(\d{1,2})\2(?:\d{4}|\d{2})(?:\s+\d{1,2}:\d{2})?$/;
  function isAmbiguousDate(v) { const m = NUMERIC_DATE.exec(strip(v)); if (!m) return false; const a = +m[1], b = +m[3]; return a >= 1 && a <= 12 && b >= 1 && b <= 12 && a !== b; }
  function dateOrder(values) {
    let mf = false, df = false;
    for (const v of values) { const m = NUMERIC_DATE.exec(strip(v)); if (!m) continue; const a = +m[1], b = +m[3]; if (a <= 12 && b > 12 && b <= 31) mf = true; else if (b <= 12 && a > 12 && a <= 31) df = true; }
    return mf && df ? 'mixed' : mf ? 'month_first' : df ? 'day_first' : 'unknown';
  }
  const isScientific = v => /^-?\d(?:\.\d+)?[eE]\+\d{1,3}$/.test(strip(v));
  /* "USD 75" and "US$75" are amounts. "US-1001", "US 66" and "CAD200" are more likely codes. */
  const CODES = 'USD|CAD|AUD|NZD|EUR|GBP|JPY|CHF|INR|MXN|SEK|NOK|DKK|SGD|HKD|ZAR|BRL|PLN';
  const CODE_RE = new RegExp(`^(-?\\(?)(?:(?:${CODES})(?:\\s+(?=[-$\\u20ac\\u00a3\\u00a5\\d.(])|(?=[$\\u20ac\\u00a3\\u00a5]))|US(?=\\$))|(?<=[\\d.)])[\\s]*(?:${CODES})(?=\\)?$)`, 'gi');
  const dropCode = v => v.replace(CODE_RE, (m, a) => a || '');
  /* An amount written short, like 48k or $1.5K. */
  const SHORT = '[0-9][0-9,]*(?:\\.[0-9]+)?[ \\u00a0]*[kK]', SIGN = '[$\\u20ac\\u00a3\\u00a5]';
  const THOUSANDS = new RegExp(`^(?:(?:-?${SIGN}?|${SIGN} ?-) ?${SHORT}|\\(${SIGN}? ?${SHORT}\\))$`), isThousands = v => THOUSANDS.test(dropCode(strip(v)));
  function expandThousands(value) {
    const v = cleanNumber(dropCode(strip(value)).replace(/k/gi, '')), neg = v.startsWith('-'), [a, b = ''] = v.replace('-', '').split('.');
    const whole = (a + b.padEnd(3, '0').slice(0, 3)).replace(/^0+(?=\d)/, ''), rest = b.slice(3).replace(/0+$/, '');
    return (neg ? '-' : '') + whole + (rest ? '.' + rest : '');
  }
  const SYMBOL = [['$', 'USD'], ['\u20ac', 'EUR'], ['\u00a3', 'GBP'], ['\u00a5', 'JPY']];
  const currencyOf = v => { const m = new RegExp(`(?<![A-Za-z])(${CODES})(?![A-Za-z])`, 'i').exec(v); return m ? m[1].toUpperCase() : (SYMBOL.find(s => v.includes(s[0])) || ['', ''])[1]; };
  function cleanNumber(value) {
    let v = strip(dropCode(strip(value)));
    const neg = v.startsWith('(') && v.endsWith(')');
    if (neg) v = v.slice(1, -1);
    v = v.replace(/[$\u20ac\u00a3\u00a5% \u00a0\u202f]/g, '');
    v = /^-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{1,2}$/.test(v) ? v.replace(/\./g, '').replace(/,/g, '.') : v.replace(/,/g, '');
    return neg && !v.startsWith('-') ? '-' + v : v;
  }
  const isInteger = v => /^-?\d+$/.test(cleanNumber(v));
  const isDecimal = v => /^-?\d*\.\d+$/.test(cleanNumber(v));
  const isNumber = v => isDecimal(v) || isInteger(v);
  const ERRORS = new Set(['#N/A', '#DIV/0!', '#REF!', '#VALUE!', '#NAME?', '#NULL!', '#NUM!', '#SPILL!', '#CALC!']);
  const isExcelError = v => ERRORS.has(strip(v).toUpperCase());
  /* A date's clock past whole seconds, as written: ".789", "Z", or both. */
  function timeTail(v) { const m = /:\d{2}(?:\.(\d+))?(Z)?$/.exec(strip(v)); return m ? (/[1-9]/.test(m[1] || '') ? '.' + m[1] : '') + (m[2] || '') : ''; }
  /* Python reads \w, \d and \b as Unicode, so "Jos\u00e9" matches \w+. Make a pattern do the same here. */
  function pyRegex(src, flags = '') {
    const W = '\\p{L}\\p{N}_', B = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`; let out = '', cls = false;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c === '\\' && i + 1 < src.length) {
        const n = src[++i];
        if (n === 'w') out += cls ? W : `[${W}]`; else if (n === 'W' && !cls) out += `[^${W}]`; else if (n === 'd') out += '\\p{Nd}'; else if (n === 'D') out += '\\P{Nd}'; else if (n === 'b' && !cls) out += B;
        else out += /[A-Za-z0-9^$\\.*+?()[\]{}|/]/.test(n) || (n === '-' && cls) ? '\\' + n : n;
      } else if (c === '(' && !cls && src.startsWith('(?P<', i)) { out += '(?<'; i += 3; }
      else { if (c === '[' && !cls) { cls = true; } else if (c === ']') cls = false; out += c; }
    }
    return new RegExp(out, flags.replace('u', '') + 'u');
  }
  const isBoolean = v => ['true', 'false', 'yes', 'no', 't', 'f', 'y', 'n'].includes(cf(strip(v)));
  const isEmail = v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(strip(v));
  const PHONE_EXT = /[\s,;]*(?:extension|ext|x|#)[\s.:#]*[0-9]{1,6}$/i;
  function isPhone(value) { const v = strip(value).replace(PHONE_EXT, ''); const n = v.replace(/\D/g, '').length; return n >= 7 && n <= 15 && /^[\d\s()+\-.]+$/.test(strip(v)); }
  const isDate = v => readDate(v, false) !== null;
  const TESTS = [['boolean', isBoolean], ['integer', isInteger], ['decimal', isNumber], ['date', isDate], ['email', isEmail], ['phone', isPhone]];
  const TYPE_TEST = { integer: isInteger, decimal: isNumber, date: isDate, email: isEmail, phone: isPhone, boolean: isBoolean, text: () => true };
  const TYPES = ['text', 'integer', 'decimal', 'date', 'email', 'phone', 'boolean'];
  const isDigits = v => /^[0-9]+$/.test(v);

  function infer(present) {
    const n = present.length;
    if (!n) return { type: 'empty', confidence: 0, violations: [], formats: [] };
    const counts = count(present);
    let best = '', hits = 0, misses = new Set();
    for (const [name, test] of TESTS) {
      const failed = new Set(); let bad = 0;
      for (const [v, c] of counts) if (!test(v)) { failed.add(v); bad += c; }
      if (n - bad > hits) { hits = n - bad; best = name; misses = failed; }
    }
    const confidence = hits / n;
    if (best && confidence >= 0.6) {
      const formats = new Map();
      if (best === 'date') for (const [v, c] of counts) { const l = dateFormat(v); if (l) formats.set(l, (formats.get(l) || 0) + c); }
      return { type: best, confidence, violations: present.filter(v => misses.has(v)), formats: [...formats].sort((a, b) => b[1] - a[1]) };
    }
    const distinct = counts.size, rate = distinct / n;
    if (distinct <= 40 && distinct < n && (rate <= 0.6 || distinct <= 6)) return { type: 'categorical', confidence: 1 - rate, violations: [], formats: [] };
    return { type: 'text', confidence: rate, violations: [], formats: [] };
  }

  // ---- reading files ---------------------------------------------------------
  class LoadError extends Error {}
  const PLACEHOLDERS = new Set(['na', 'n/a', 'null', 'none', 'nil', '-', '--', '?', '.']);
  const isMissing = v => { if (v === null || v === undefined) return true; const t = String(v); return strip(t) === '' || t.toLowerCase() === 'nan'; };
  const isPlaceholder = v => !isMissing(v) && PLACEHOLDERS.has(cf(strip(v)));

  function parseCsv(text, delimiter, limit = Infinity) {
    const rows = []; let row = [], cell = '', quoted = false, any = false;
    const push = () => { row.push(cell); cell = ''; };
    const end = () => { if (any || row.length) { push(); rows.push(row); } else rows.push([]); row = []; any = false; };
    for (let i = 0; i < text.length && rows.length < limit; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
      } else if (c === '"' && cell === '') { quoted = true; any = true; }
      else if (c === delimiter) { push(); any = true; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; end(); }
      else { cell += c; any = true; }
    }
    if (rows.length < limit && (any || row.length || cell)) end();
    return rows;
  }
  function pickDelimiter(text) {
    const head = text.slice(0, 65536).split(/\r\n|\r|\n/).slice(0, 60).join('\n');
    let best = ',', top = 0;
    for (const d of [',', ';', '\t', '|']) {
      const c = count(parseCsv(head, d).map(r => r.length).filter(n => n > 1));
      if (!c.size) continue;
      const [width, hits] = [...c].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
      const score = hits * 1000 + Math.min(width, 999);
      if (score > top) { best = d; top = score; }
    }
    return best;
  }
  function decode(bytes) {
    for (const e of ['utf-8', 'windows-1252']) { try { return new TextDecoder(e, { fatal: true }).decode(bytes); } catch (x) { /* next */ } }
    return new TextDecoder('latin1').decode(bytes);
  }
  const usedWidth = r => { for (let i = r.length; i > 0; i--) if (!isMissing(r[i - 1])) return i; return 0; };
  function detectHeader(rows) {
    const filled = rows.slice(0, 20).map(r => r.filter(v => !isMissing(v)).length);
    const width = Math.max(0, ...filled);
    if (width < 3) { const i = filled.findIndex(n => n); return i < 0 ? 0 : i; }
    const at = Math.max(0, filled.findIndex(n => n > (width >= 5 ? 2 : 1)));
    let above = at - 1; while (above >= 0 && !filled[above]) above--;
    return above >= 0 && readsAsData(rows, at) ? above : at;
  }
  /* True when a row holds values, not names. Years and dates can be headings, so a date counts only when the row below has one in the same column. */
  function readsAsData(rows, at) {
    if (rows[at].some(v => !isMissing(v) && (isEmail(v) || (isNumber(v) && !/^(?:19|20)[0-9]{2}$/.test(strip(v)))))) return true;
    const below = rows.slice(at + 1).find(r => r.some(v => !isMissing(v))) || [];
    return rows[at].some((v, j) => isDate(String(v)) && isDate(String(below[j] ?? '')));
  }
  function shape(rows, at) {
    const header = rows[at] || []; let body = rows.slice(at + 1);
    while (body.length && !body[body.length - 1].length) body.pop();
    const width = body.reduce((w, r) => Math.max(w, usedWidth(r)), usedWidth(header));
    const cols = [], seen = {};
    for (let i = 0; i < width; i++) {
      const base = (i < header.length ? collapse(String(header[i] ?? '')) : '') || `(unnamed column ${i + 1})`;
      let name = base;
      while (cols.includes(name)) { seen[base] = (seen[base] || 0) + 1; name = `${base}.${seen[base]}`; }
      cols.push(name);
    }
    const out = [], nums = []; let blank = 0;
    body.forEach((r, k) => {
      const cells = [];
      for (let i = 0; i < width; i++) cells.push(isMissing(r[i]) ? '' : String(r[i]));
      if (cells.some(Boolean)) { out.push(cells); nums.push(at + k + 2); } else blank++;
    });
    return { cols, rows: out, nums, blank, header: at + 1 };
  }

  /* bytes -> table. opts: {sheet, headerRow} */
  async function load(bytes, name, opts = {}) {
    const ext = (/\.[^.]+$/.exec(name.toLowerCase()) || [''])[0];
    let rows, sheets = [], sheet = null, colors = null;
    if (['.csv', '.tsv', '.txt'].includes(ext)) {
      const text = decode(bytes);
      if (strip(text) === '') throw new LoadError(`The file appears to be empty: ${name}`);
      rows = parseCsv(text, pickDelimiter(text));
    } else if (['.xlsx', '.xlsm', '.xls'].includes(ext)) {
      if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new LoadError(`${name} is password protected or saved in the old .xls format. Open it in Excel, remove the password, and save it as .xlsx.`);
      ({ rows, sheets, sheet, colors } = await XLSXLite.read(bytes, opts.sheet));
    } else throw new LoadError(`This file type (${ext || 'none'}) is not supported. Use a .csv, .tsv, .txt, or .xlsx file.`);
    if (opts.headerRow && opts.headerRow > Math.max(rows.length, 1)) throw new LoadError(`Header row ${opts.headerRow} is outside the file (${rows.length} rows).`);
    const t = shape(rows, opts.headerRow ? opts.headerRow - 1 : detectHeader(rows));
    const extra = new Set(colors && colors.size ? extraRows(t.cols, t.rows).filter(r => r.sure).map(r => r.i) : []);
    return Object.assign(t, { name, sheet, sheets, colors: colors ? meaningfulColors(colors, t.nums.filter((_, i) => !extra.has(i))) : new Map() });
  }

  // ---- rows that are not records ---------------------------------------------
  const TOTAL_RE = /^(?:(?:(?:grand|sub|running|report|overall)[\s-]*)?totals?(?:\s*:[^]*|\s+(?:for|of)(?![\p{L}\p{N}_])[^]*)?|[^]*(?<![\p{L}\p{N}_])(?:sub-?)?totals?\s*:?)$/iu;
  const shapeOf = v => v.replace(/[0-9]+/g, '9').replace(/\p{L}+/gu, 'A');
  /* Repeated headers, totals, headings and notes. Only the sure ones are removed by the safe fixes. */
  function extraRows(cols, rows) {
    const names = cols.map(c => cf(strip(c.replace(/\.\d+$/, '')))), cells = rows.map(r => r.map(strip)), filled = cells.map(r => r.filter(Boolean).length);
    const usual = [...filled].sort((a, b) => a - b)[Math.floor(filled.length / 2)] || 0, found = [], usualShape = new Map();
    const shapeAt = j => {
      if (!usualShape.has(j)) {
        const c = count(cells.filter((r, i) => filled[i] * 2 >= usual && r[j]).map(r => shapeOf(r[j]))); let top = ['', 0], all = 0;
        for (const e of c) { all += e[1]; if (e[1] > top[1] || (e[1] === top[1] && e[0] > top[0])) top = e; }
        usualShape.set(j, top[0].includes('9') && top[1] * 10 >= 7 * all ? top[0] : null);
      }
      return usualShape.get(j);
    };
    let group = new Map(); const whole = new Map(); // each column's sum since the last heading or total, and in all
    const amount = v => !v ? null : isThousands(v) ? +expandThousands(v) : isNumber(v) ? +cleanNumber(v) : null;
    const add = row => row.forEach((v, j) => { const x = amount(v); if (x !== null) for (const s of [group, whole]) s.set(j, (s.get(j) || 0) + x); });
    const addsUp = row => row.some((v, j) => { const x = amount(v); return x !== null && [group, whole].some(s => s.has(j) && Math.abs(s.get(j) - x) < 0.01); });
    let last = -1; filled.forEach((n, i) => { if (n * 2 >= usual) last = i; });
    cells.forEach((row, i) => {
      const n = filled[i], same = row.filter((v, j) => v && cf(v) === names[j]).length;
      if (same >= 2 && same * 5 >= n * 4) { found.push({ i, kind: 'repeated header', sure: true }); group = new Map(); return; }
      if (!n) return; // a step can empty a row
      if (usual < 3 || n >= usual) return add(row);
      if (n >= 2) {
        const others = row.filter(v => v && !TOTAL_RE.test(v)), numeric = others.filter(isNumber);
        // A value that fits an ID column means a real record that says "Total" somewhere.
        if (row.some((v, j) => v && shapeAt(j) === shapeOf(v) && (j === 0 || shapeOf(v).includes('A')))) return add(row);
        if (!(others.length < n && numeric.length && (n <= Math.max(2, Math.floor(usual / 2)) || numeric.length === others.length))) return add(row);
        // "Total" alone can be a real value, so it needs an amount that adds up.
        const sure = row.some(v => v && TOTAL_RE.test(v) && !/^totals?\s*:?$/i.test(v)) || addsUp(row);
        found.push({ i, kind: 'total', sure }); if (sure) group = new Map(); else add(row); return;
      }
      const j = row.findIndex(Boolean), v = row[j], s = shapeAt(j);
      found.push({ i, kind: i < last ? 'section heading' : 'note', sure: s !== null && shapeOf(v) !== s && (/\s/.test(v) || !/\p{Nd}/u.test(v)) }); group = new Map();
    });
    return found;
  }
  const describeRows = found => ['repeated header', 'total', 'section heading', 'note'].map(k => [k, found.filter(r => r.kind === k).length]).filter(x => x[1]).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ');

  // ---- cell colors -------------------------------------------------------------
  function colorName(rgb) {
    if (!/^[0-9A-Fa-f]{6}$/.test(rgb)) return 'colored';
    const [r, g, b] = [0, 2, 4].map(i => parseInt(rgb.slice(i, i + 2), 16)), top = Math.max(r, g, b), low = Math.min(r, g, b), span = top - low;
    if (low >= 250) return '';
    if (span < 18) return top >= 40 ? 'gray' : 'black';
    const hue = top === r ? (60 * (g - b) / span + 360) % 360 : top === g ? 60 * (b - r) / span + 120 : 60 * (r - g) / span + 240;
    return ([[15, 'red'], [42, 'orange'], [70, 'yellow'], [165, 'green'], [200, 'teal'], [255, 'blue'], [290, 'purple'], [345, 'pink']].find(x => hue < x[0]) || [0, 'red'])[1];
  }
  /* cells: row -> Map(column -> color). Colors on most of a column, most rows, or every other row only decorate. */
  function meaningfulColors(cells, nums) {
    const total = nums.length, inCol = new Map(), named = new Map(), spots = new Map(); if (!total) return named;
    for (const r of nums) for (const [c, name] of cells.get(r) || []) { const k = c + '|' + name; inCol.set(k, (inCol.get(k) || 0) + 1); }
    for (const r of nums) {
      const c = count([...(cells.get(r) || [])].filter(([c, name]) => inCol.get(c + '|' + name) * 2 <= total).map(x => x[1]));
      if (c.size) named.set(r, [...c].sort(by(x => -x[1], x => x[0]))[0][0]);
    }
    nums.forEach((r, i) => { if (named.has(r)) spots.set(named.get(r), [...(spots.get(named.get(r)) || []), i]); });
    for (const at of spots.values()) {
      const gaps = at.slice(1).map((b, i) => b - at[i]);
      if (at.length * 2 > total || (at.length >= 4 && gaps.filter(g => g === 2).length * 10 >= 7 * gaps.length)) at.forEach(i => named.delete(nums[i]));
    }
    return named;
  }

  // ---- similar values --------------------------------------------------------
  const SMALL_WORDS = new Set(['of', 'the', 'and', 'for', 'a', 'an']);
  function shortWords(value) {
    const out = []; let run = '';
    for (const w of [...(fold(value.replace(/^\p{Nd}+\s*[-.)]\s*(?=\P{Nd})/u, '').replace(/[.'\u2019]/g, '')).match(/[a-z0-9]+/g) || []), '']) {
      if (w.length === 1) { run += w; continue; }
      if (run) out.push(run); run = ''; if (w) out.push(w);
    }
    return out;
  }
  function shortens(s, w) {
    if (s === w) return true;
    if (s.length >= w.length || s[0] !== w[0]) return false;
    if (s.length === 1 || (s.length >= 3 && w.startsWith(s))) return true;
    if (s.length < 3 || s[s.length - 1] !== w[w.length - 1]) return false;
    let at = 0; for (const c of s) { at = w.indexOf(c, at) + 1; if (!at) return false; } return true;
  }
  function fits(s, l) {
    if (!s.length) return true; if (!l.length) return false;
    const h = s[0], n = h.length; if (shortens(h, l[0]) && fits(s.slice(1), l.slice(1))) return true;
    const big = l.map((w, i) => i).filter(i => !SMALL_WORDS.has(l[i]));
    if (n >= 2 && n <= 5 && big.length >= n && h === big.slice(0, n).map(i => l[i][0]).join('')) return fits(s.slice(1), l.slice(big[n - 1] + 1));
    return SMALL_WORDS.has(l[0]) && fits(s, l.slice(1));
  }
  function isShortForm(short, long) {
    const a = shortWords(short), b = shortWords(long), A = a.join(''), B = b.join(''), d = s => s.replace(/[^0-9]/g, '');
    if (!A || !B || d(A) !== d(B)) return false;
    return A === B || (A.length < B.length && !a.every(w => w.length === 1) && fits(a, b));
  }
  /* "Customer" and "Customer Success": whole words, so often two real values. */
  const isPlainStart = (s, l) => { const a = shortWords(s), b = shortWords(l); return a.length < b.length && a.every((w, i) => w === b[i]); };
  function linkShortForms(groups, counts, order) {
    const size = groups.map(g => g.reduce((s, v) => s + counts.get(v), 0)), parent = groups.map((_, i) => i), out = new Map();
    groups.forEach((g, i) => {
      const f = groups.map((_, j) => j).filter(j => size[j] > size[i] && g.some(s => groups[j].some(w => isShortForm(s, w) && (size[i] * 4 <= size[j] || !isPlainStart(s, w)))));
      if (f.length === 1) parent[i] = f[0];
    });
    const root = i => { while (parent[i] !== i) i = parent[i]; return i; };
    groups.forEach((_, i) => { if (!out.has(root(i))) out.set(root(i), []); });
    groups.map((_, i) => i).sort((a, b) => size[b] - size[a] || a - b).forEach(i => out.get(root(i)).push(...[...groups[i]].sort(order)));
    return [...out.values()];
  }
  function groupSimilar(values, typos = true) {
    const counts = count(values.map(strip).filter(Boolean));
    if (counts.size < 2 || counts.size > 600) return [];
    const byKey = new Map();
    for (const v of counts.keys()) { const k = fingerprint(v); if (k) byKey.set(k, [...(byKey.get(k) || []), v]); }
    const size = k => byKey.get(k).reduce((s, v) => s + counts.get(v), 0);
    const keys = [...byKey.keys()].sort(by(k => -size(k), k => k));
    const digits = s => s.replace(/[^0-9]/g, '');
    const home = new Map();
    keys.forEach((k, i) => {
      if (home.has(k)) return;
      home.set(k, k);
      if (!typos) return;
      for (const o of keys.slice(i + 1)) {
        if (home.has(o) || Math.min(k.length, o.length) < 5 || digits(k) !== digits(o)) continue;
        if (2 * Math.min(k.length, o.length) / (k.length + o.length) < 0.88) continue;
        if (ratio(k, o) >= 0.88) home.set(o, k);
      }
    });
    const merged = new Map();
    for (const k of keys) merged.set(home.get(k), [...(merged.get(home.get(k)) || []), ...byKey.get(k)]);
    const groups = [], order = by(v => /[!?*#]/.test(v), v => -counts.get(v), v => v), link = typos && counts.size <= 80;
    for (const members of link ? linkShortForms([...merged.values()], counts, order) : merged.values()) {
      if (new Set(members.map(cf)).size < 2) continue;
      const ordered = link ? members : [...members].sort(order);
      groups.push({ canonical: ordered[0], values: ordered, rows: ordered.reduce((s, v) => s + counts.get(v), 0) });
    }
    return groups.sort(by(g => -g.rows, g => g.canonical));
  }

  // ---- profile ---------------------------------------------------------------
  const DIMS = ['completeness', 'validity', 'conformity', 'consistency', 'uniqueness', 'structure'];
  const DIM_LABEL = { completeness: 'Completeness', validity: 'Validity', conformity: 'Conformity', consistency: 'Consistency', uniqueness: 'Uniqueness', structure: 'Structure', integrity: 'Integrity' };
  const RANK = { error: 0, warning: 1, info: 2 };
  const KEY_WORDS = new Set(['id', 'ids', 'key', 'code', 'uuid', 'guid', 'pk', 'ssn']);
  const KEY_NAME = /\b(?:account|acct|record|rec|customer|client|employee|member|invoice|order|case|deal|contact|vendor) (?:no|num|number)$|^(?:account|acct)$/;
  const NOT_ID = /(?:paid|valid|void|grid|bid|mid|raid|said|solid|liquid|hybrid|covid|kid|lid|rapid|android|aid|fluid)$/;
  const looksLikeKey = n => { const w = nameWords(n); return w.split(' ').some(t => KEY_WORDS.has(t)) || KEY_NAME.test(w) || (w.endsWith('id') && !NOT_ID.test(w)); };
  const NAME_PART = "(?:(?![a-z])\\p{L}\\p{L}*(?:['\u2019-]\\p{L}+)*\\.?|(?:de|la|le|van|von|der|den|di|da|del|dos|bin|al|el|y|ten|ter)(?![\\p{L}\\p{N}_]))";
  const PERSON = new RegExp(`^${NAME_PART}(?:,?\\s+${NAME_PART}){1,4}$`, 'u'), COMPANY = /(?<![\p{L}\p{N}_])(?:llc|inc|corp|co|ltd|llp|plc|gmbh|company|group)(?![\p{L}\p{N}_])/iu;
  const isPerson = v => PERSON.test(v.toUpperCase() === v || v.toLowerCase() === v ? v.replace(/\p{L}+/gu, cap) : v) && !COMPANY.test(v);
  const PERSON_COLUMN = /\b(?:first|last|middle|given|family) ?names?\b|\b(?:fname|lname|surname|forename)\b/;
  const pct = x => `${Math.round(x * 100)}%`;
  const strayWs = v => v !== strip(v) || v.includes('  ');
  const show = v => '"' + v.replace(HIDDEN_G, c => `[U+${zfill(c.charCodeAt(0).toString(16).toUpperCase(), 4)}]`) + '"';

  function profile(whole) {
    const issues = [], stats = {}, extra = extraRows(whole.cols, whole.rows), gone = new Set(extra.filter(r => r.sure).map(r => r.i));
    // Repeated headers and totals are reported, then left out, so they do not count as blanks or duplicates.
    const t = gone.size ? { ...whole, rows: whole.rows.filter((_, i) => !gone.has(i)), nums: whole.nums.filter((_, i) => !gone.has(i)) } : whole;
    for (const d of DIMS) stats[d] = [0, 0];
    const add = (dimension, severity, code, title, detail, o = {}) => issues.push(Object.assign({ dimension, severity, code, title, detail, column: null, count: 0, samples: [], fix: null, safe: false }, o));
    for (const sure of [true, false]) {
      const f = extra.filter(r => r.sure === sure); if (!f.length) continue;
      const samples = f.slice(0, 6).map(r => `Row ${whole.nums[r.i]}: ${[...whole.rows[r.i].filter(Boolean).join(' | ')].slice(0, 60).join('')}`);
      if (sure) add('structure', 'error', 'extra_rows', `${f.length} row(s) are not records`, `Found ${describeRows(f)}. Counted as records, they would load as junk.`, { count: f.length, samples, fix: { type: 'remove_extra_rows', columns: 'all' }, safe: true });
      else add('structure', 'warning', 'lone_values', `${f.length} row(s) may not be records`, 'They hold one value, or say Total. They may be headings, notes, or records that are missing the rest.', { count: f.length, samples, fix: { type: 'remove_extra_rows', columns: 'all', lone: true } });
    }
    const n = t.rows.length;
    const raw = t.cols.map((_, j) => t.rows.map(r => r[j]).filter(v => !isMissing(v)));
    const columns = t.cols.map((name, j) => {
      const present = raw[j].map(strip), counts = count(present), inf = infer(present.filter(v => !isExcelError(v)));
      return { name, type: inf.type, confidence: inf.confidence, total: n, present: present.length, missing: n - present.length, distinct: counts.size, unique: present.length === n && counts.size === n && n > 0, top: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5), formats: inf.formats, order: inf.type === 'date' ? dateOrder(present) : '', stripped: present, inf };
    });

    // completeness
    stats.completeness = [columns.reduce((s, c) => s + c.missing, 0), n * t.cols.length];
    for (const c of columns) {
      if (!c.missing || !c.total || !c.present) continue;
      const key = looksLikeKey(c.name) || c.type === 'email';
      add('completeness', key ? 'error' : 'warning', 'missing', `${c.missing} missing value(s) in '${c.name}'`, `${pct(c.missing / c.total)} of this column is blank.` + (key ? ' It looks like a required identifier.' : ''), { column: c.name, count: c.missing });
    }
    let held = 0; const heldSamples = [];
    raw.forEach(vals => vals.forEach(v => { if (isPlaceholder(v)) { held++; const s = strip(v); if (!heldSamples.includes(s) && heldSamples.length < 6) heldSamples.push(s); } }));
    if (held) {
      stats.completeness[0] += held;
      add('completeness', 'warning', 'placeholder', `${held} cell(s) hold placeholder text that likely means missing`, 'Values like these read as present but are almost certainly blanks.', { count: held, samples: heldSamples, fix: { type: 'blank_placeholders', columns: 'all' } });
    }
    const errs = raw.flat().filter(isExcelError).map(strip);
    if (errs.length) {
      stats.validity[0] += errs.length; stats.validity[1] += errs.length;
      add('validity', 'error', 'excel_errors', `${errs.length} cell(s) hold an Excel error, not a value`, 'A formula failed in the original file. Ask for the real values, or make them blank.', { count: errs.length, samples: [...new Set(errs)].slice(0, 6), fix: { type: 'blank_excel_errors', columns: 'all' } });
    }

    let ownKey = null;
    columns.forEach((c, j) => {
      const s = c.stripped, r = raw[j], one = (o = {}) => Object.assign({ column: c.name }, o);
      // validity
      if (['integer', 'decimal', 'date', 'email', 'phone', 'boolean'].includes(c.type)) {
        stats.validity[1] += s.length;
        const amounts = c.type === 'integer' || c.type === 'decimal', bad = amounts ? c.inf.violations.filter(v => !isThousands(v)) : c.inf.violations;
        if (amounts) {
          const short = s.filter(isThousands), named = s.map(currencyOf), kinds = [...new Set(named.filter(Boolean))].sort();
          if (short.length) { stats.conformity[0] += short.length; add('conformity', 'warning', 'short_amounts', `${short.length} amount(s) in '${c.name}' are written short`, '48k means 48000. A number field refuses it as written.', one({ count: short.length, samples: short.slice(0, 6), ...(kinds.length > 1 ? {} : { fix: { type: 'normalize_numbers', columns: [c.name] }, safe: true }) })); }
          if (kinds.length > 1) add('consistency', 'error', 'mixed_currency', `'${c.name}' mixes ${kinds.length} currencies`, `Found ${kinds.join(', ')}. Taking the signs out would make them look the same, so this column is left as it is.`, one({ count: named.filter(Boolean).length, samples: s.filter((_, i) => named[i]).slice(0, 6) }));
        }
        if (bad.length) {
          stats.validity[0] += bad.length;
          add('validity', c.confidence >= 0.8 ? 'error' : 'warning', 'wrong_type', `${bad.length} value(s) in '${c.name}' are not a valid ${c.type}`, `The column reads as ${c.type} (${pct(c.confidence)} of values), but these do not fit.`, one({ count: bad.length, samples: bad.slice(0, 6) }));
        }
      }
      // conformity
      stats.conformity[1] += s.length; let off = 0;
      if (c.type === 'date' && c.formats.length > 1) {
        const drift = c.formats.slice(1).reduce((x, f) => x + f[1], 0); off += drift;
        add('conformity', 'warning', 'date_formats', `'${c.name}' mixes ${c.formats.length} date formats`, `Formats found: ${c.formats.map(f => `${f[0]} (${f[1]})`).join(', ')}. Pick one target format to standardize on.`, one({ count: drift, samples: s.filter(isDate).slice(0, 6), fix: dateStep(c), safe: true }));
      }
      const ws = r.filter(strayWs);
      if (ws.length) { off += ws.length; add('conformity', 'warning', 'whitespace', `${ws.length} value(s) in '${c.name}' have stray whitespace`, 'Leading, trailing, or doubled spaces break joins, filters, and lookups.', one({ count: ws.length, samples: ws.slice(0, 6).map(show), fix: { type: 'trim_whitespace', columns: 'all' }, safe: true })); }
      stats.conformity[0] += Math.min(off, s.length);
      // consistency
      if (s.length && !['integer', 'decimal', 'date'].includes(c.type)) {
        if ((c.type === 'categorical' || c.type === 'text') && !looksLikeKey(c.name)) {
          const groups = groupSimilar(s, c.type === 'categorical' && !PERSON_COLUMN.test(nameWords(c.name)));
          if (groups.length) {
            const counts = count(s), map = {}; let rows = 0;
            for (const g of groups) for (const v of g.values) if (v !== g.canonical) { map[v] = g.canonical; rows += counts.get(v); }
            add('consistency', 'warning', 'similar_values', `'${c.name}' has ${groups.length} group(s) of values that look like the same thing`, 'Check each group, then merge the ones that really match.', one({ count: rows, samples: groups.slice(0, 6).map(g => g.values.join(' / ')), fix: { type: 'map_values', columns: [c.name], map } }));
          }
        }
        if (c.distinct <= 60) {
          stats.consistency[1] += s.length;
          const g = new Map(); for (const v of s) { const k = cf(v); if (!g.has(k)) g.set(k, new Map()); const m = g.get(k); m.set(v, (m.get(v) || 0) + 1); }
          let rows = 0; const ex = [];
          for (const m of g.values()) if (m.size > 1) { rows += [...m.values()].reduce((x, y) => x + y, 0); if (ex.length < 6) ex.push([...m.keys()].sort().join(' / ')); }
          if (rows) { stats.consistency[0] += rows; add('consistency', 'warning', 'casing', `'${c.name}' spells the same value more than one way`, 'A computer treats these as different categories, so counts and pivots split.', one({ count: rows, samples: ex, fix: { type: 'normalize_case', columns: [c.name], mode: c.type === 'email' ? 'lower' : 'consistent' }, safe: true })); }
        }
      }
      // hidden characters, encoding
      const hid = r.filter(v => hasHidden(repairEncoding(v)));
      if (hid.length) add('conformity', 'warning', 'hidden_characters', `${hid.length} value(s) in '${c.name}' hold hidden characters`, 'They look right on screen but fail lookups, joins, and key matches.', one({ count: hid.length, samples: hid.slice(0, 6).map(show), fix: { type: 'remove_hidden_characters', columns: 'all' }, safe: true }));
      const broken = r.filter(v => repairEncoding(v) !== v);
      if (broken.length) add('validity', 'warning', 'broken_encoding', `${broken.length} value(s) in '${c.name}' have broken accents or quotes`, 'The file was saved in one encoding and opened in another.', one({ count: broken.length, samples: broken.slice(0, 6).map(v => `${v} -> ${repairEncoding(v)}`), fix: { type: 'fix_encoding', columns: 'all' }, safe: true }));
      // dates that read two ways
      if (c.type === 'date' && (c.order === 'mixed' || c.order === 'unknown')) {
        const un = s.filter(isAmbiguousDate), mixed = c.order === 'mixed';
        if (un.length) add('conformity', 'warning', 'ambiguous_dates', `${un.length} date(s) in '${c.name}' could be read two ways`, mixed ? 'This column holds both month-first and day-first dates, so these are left as they are. Ask whoever sent the file.' : 'Nothing in the column proves the order. They are read month first unless you say day first.', one({ count: un.length, samples: un.slice(0, 6), fix: mixed ? null : { type: 'normalize_dates', columns: [c.name], format: '%Y-%m-%d', day_first: true } }));
      }
      // lost digits
      const sci = s.filter(isScientific);
      if (sci.length) add('validity', 'error', 'rounded_numbers', `${sci.length} long number(s) in '${c.name}' were rounded by Excel`, 'Values like 1.23457E+11 have lost their last digits. Ask for a new export with this column formatted as text.', one({ count: sci.length, samples: sci.slice(0, 6) }));
      const dig = s.filter(isDigits);
      if (dig.length && dig.length >= s.length * 0.5) {
        const longest = dig.reduce((m, v) => Math.max(m, v.length), 0); let width = 0, short = [];
        if (/\b(zip|zipcode|postal|postcode)\b/.test(nameWords(c.name))) { width = 5; short = dig.filter(v => v.length === 3 || v.length === 4); }
        else if (longest > 1 && dig.some(v => v[0] === '0' && v.length === longest)) { width = longest; short = dig.filter(v => v.length < longest); }
        if (short.length) add('conformity', 'warning', 'lost_zeros', `${short.length} value(s) in '${c.name}' lost their leading zeros`, `The full codes here are ${width} digits long, so 0s were dropped from the front.`, one({ count: short.length, samples: short.slice(0, 6), fix: { type: 'pad_zeros', columns: [c.name], width } }));
      }
      // phones
      if (c.type === 'phone' || isPhoneName(c.name)) {
        const shapes = new Set(s.filter(isPhone).map(v => v.replace(/\d/g, '9')));
        if (shapes.size > 1) add('conformity', 'warning', 'phone_formats', `'${c.name}' writes phone numbers ${shapes.size} different ways`, 'Most systems want one format, such as +15551234567.', one({ count: s.length, samples: s.slice(0, 6), fix: { type: 'normalize_phone', columns: [c.name], format: 'e164', country_code: '1' } }));
      }
      // full names
      const w = nameWords(c.name);
      if (/\b(fullname|name)\b/.test(w) && !/\b(first|last|middle|company|account|product|user|file)\b/.test(w) && !t.cols.some(o => /\b(last ?name|surname|lname)\b/.test(nameWords(o)))) {
        const people = s.filter(isPerson);
        if (people.length >= Math.max(2, s.length * 0.8) && c.distinct / c.present >= 0.5) {
          const pre = ['name', 'full name', 'fullname'].includes(w) ? '' : c.name + ' ';
          add('structure', 'info', 'full_names', `'${c.name}' holds first and last names together`, 'Most target systems store them in separate fields.', one({ count: people.length, samples: people.slice(0, 6), fix: { type: 'split_column', columns: [c.name], mode: 'full_name', into: ['first_name', 'middle_name', 'last_name', 'suffix'].map(p => pre + p) } }));
        }
      }
      // key uniqueness
      const mail = c.type === 'email';
      if (s.length && (looksLikeKey(c.name) || mail)) {
        // A column that repeats a lot is a link to another list, such as a company ID on every deal.
        const k = mail ? s.map(cf) : s, counts = count(k), dup = k.length - counts.size, isKey = counts.size >= (nameWords(c.name) === 'id' ? 0 : mail ? 0.85 : ownKey ? 0.97 : j === 0 ? 0.5 : 0.9) * k.length;
        if (isKey) { if (!mail) ownKey = ownKey || c.name; stats.uniqueness[0] += dup; stats.uniqueness[1] += k.length; }
        if (dup && isKey) add('uniqueness', 'error', 'duplicate_key', mail ? `${dup} row(s) reuse an address already in '${c.name}'` : `'${c.name}' looks like an identifier but has ${dup} duplicate value(s)`, 'A key must be unique before it can load. Check that these are the same record before merging.', one({ count: dup, samples: [...counts].filter(x => x[1] > 1).map(x => x[0]).slice(0, 6), fix: { type: 'dedupe_rows', columns: 'all', keys: [c.name], keep: 'most_complete', merge: true } }));
      }
    });

    if (n) {
      const dup = n - new Set(t.rows.map(r => r.join('\u0001'))).size;
      stats.uniqueness[0] += dup; stats.uniqueness[1] += n;
      if (dup) add('uniqueness', 'warning', 'duplicate_rows', `${dup} fully duplicate row(s)`, 'These rows repeat another row exactly and should be reviewed for merge.', { count: dup, fix: { type: 'dedupe_rows', columns: 'all' }, safe: true });
    }
    const empty = columns.filter(c => !c.present).map(c => c.name), unnamed = t.cols.filter(c => c.startsWith('(unnamed column'));
    stats.structure = [t.blank + empty.length, n + t.cols.length + t.blank];
    if (t.header > 1) add('structure', 'info', 'header_row', `Column names start on row ${t.header}`, 'The line(s) above the table were read as a title and skipped.', { count: t.header - 1 });
    if (t.blank) add('structure', 'info', 'blank_rows', `${t.blank} fully blank row(s) ignored`, 'Blank rows were skipped so they do not distort the profile.', { count: t.blank });
    for (const c of empty) add('structure', 'warning', 'empty_column', `Column '${c}' is completely empty`, 'Drop it, or confirm it is expected to arrive empty.', { column: c, count: n, fix: { type: 'drop_empty_columns', columns: 'all' }, safe: true });
    if (unnamed.length) add('structure', 'info', 'no_header', `${unnamed.length} column(s) have no header`, 'Unlabeled columns are hard to map to a target field.', { count: unnamed.length, samples: unnamed.slice(0, 6) });

    const hued = t.nums.filter(n => t.colors && t.colors.has(n));
    if (hued.length && !t.cols.some((_, j) => t.rows.every((r, i) => r[j] === (t.colors.get(t.nums[i]) || '')))) {
      const g = new Map(); for (const n of hued) g.set(t.colors.get(n), [...(g.get(t.colors.get(n)) || []), n]);
      add('structure', 'warning', 'row_colors', `${hued.length} row(s) are colored and no column says why`, 'A load file has no colors, so that meaning would be lost. Ask what it stands for, or keep the color in a column.', { count: hued.length, samples: [...g].slice(0, 6).map(([c, r]) => `${c}: row ${r.slice(0, 8).join(', ')}${r.length > 8 ? ' ...' : ''}`), fix: { type: 'add_row_colors', columns: 'all', into: 'row_color' } });
    }
    if (gone.size) { stats.structure[0] += gone.size; stats.structure[1] += gone.size; }

    const scores = {}; for (const d of DIMS) scores[d] = stats[d][1] <= 0 ? 100 : Math.round(1000 * (1 - Math.min(1, stats[d][0] / stats[d][1]))) / 10;
    const score = Math.round(10 * DIMS.reduce((x, d) => x + scores[d], 0) / DIMS.length) / 10;
    const grade = score >= 95 ? 'A' : score >= 85 ? 'B' : score >= 70 ? 'C' : score >= 50 ? 'D' : 'F';
    for (const c of columns) { delete c.stripped; delete c.inf; }
    issues.sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.count - a.count);
    return { rows: whole.rows.length, cols: t.cols.length, columns, issues, scores, score, grade, errors: issues.filter(i => i.severity === 'error').length, warnings: issues.filter(i => i.severity === 'warning').length };
  }

  // ---- recipes ---------------------------------------------------------------
  function dateStep(c) {
    const s = { type: 'normalize_dates', columns: [c.name], format: '%Y-%m-%d' };
    if (c.order === 'day_first') s.day_first = true;
    if (c.order === 'mixed') s.ambiguous = 'keep';
    return s;
  }
  function defaultSteps(report) {
    const found = new Set(report.issues.map(i => i.code)), names = f => report.columns.filter(f).map(c => c.name), steps = [], mixed = new Set(report.issues.filter(i => i.code === 'mixed_currency').map(i => i.column));
    if (found.has('extra_rows')) steps.push({ type: 'remove_extra_rows', columns: 'all' });
    if (found.has('broken_encoding')) steps.push({ type: 'fix_encoding', columns: 'all' });
    if (found.has('hidden_characters')) steps.push({ type: 'remove_hidden_characters', columns: 'all' });
    steps.push({ type: 'trim_whitespace', columns: 'all' });
    for (const order of ['month_first', 'day_first', 'mixed']) {
      const cols = report.columns.filter(c => c.type === 'date' && (c.order === 'unknown' ? 'month_first' : c.order) === order);
      if (cols.length) steps.push(Object.assign(dateStep(cols[0]), { columns: cols.map(c => c.name) }));
    }
    const nums = names(c => ['integer', 'decimal'].includes(c.type) && !isPhoneName(c.name) && !mixed.has(c.name));
    if (nums.length) steps.push({ type: 'normalize_numbers', columns: nums });
    const mail = names(c => c.type === 'email');
    if (mail.length) steps.push({ type: 'normalize_case', columns: mail, mode: 'lower' });
    const cased = new Set([...names(c => ['categorical', 'boolean'].includes(c.type)), ...report.issues.filter(i => i.code === 'casing' && i.column).map(i => i.column)]);
    mail.forEach(m => cased.delete(m));
    if (cased.size) steps.push({ type: 'normalize_case', columns: [...cased].sort(), mode: 'consistent' });
    steps.push({ type: 'dedupe_rows', columns: 'all' }, { type: 'drop_empty_columns', columns: 'all' });
    return steps;
  }

  // ---- contact fields --------------------------------------------------------
  const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico', GU: 'Guam', VI: 'US Virgin Islands', AS: 'American Samoa', MP: 'Northern Mariana Islands' };
  const STATE_KEY = new Map();
  for (const [c, n] of Object.entries(STATES)) { STATE_KEY.set(c.toLowerCase(), c); STATE_KEY.set(n.toLowerCase(), c); }
  Object.entries({ calif: 'CA', cali: 'CA', colo: 'CO', conn: 'CT', fla: 'FL', ill: 'IL', ind: 'IN', mass: 'MA', mich: 'MI', minn: 'MN', penn: 'PA', penna: 'PA', tenn: 'TN', tex: 'TX', wash: 'WA', wis: 'WI', wisc: 'WI', ariz: 'AZ', 'washington dc': 'DC', 'virgin islands': 'VI', 'n jersey': 'NJ', 'n carolina': 'NC', 's carolina': 'SC', 'n dakota': 'ND', 's dakota': 'SD', 'w virginia': 'WV' }).forEach(([k, v]) => STATE_KEY.set(k, v));
  function formatState(v, style = 'code') {
    const code = STATE_KEY.get(cf(v).replace(/\./g, '').replace(/[^a-z ]+/g, '').replace(/ +/g, ' ').trim());
    return code ? (style === 'code' ? code : STATES[code]) : null;
  }
  function formatPhone(value, style = 'e164', country = '1') {
    let raw = strip(value), ext = '';
    const m = /[\s,;]*(?:extension|ext|x|#)[\s.:#]*([0-9]{1,6})$/i.exec(raw);
    if (m) { ext = m[1]; raw = raw.slice(0, m.index); }
    if (!/^[0-9\s()+\-./]+$/.test(raw)) return null;
    let d = raw.replace(/[^0-9]/g, ''); const plus = strip(raw).startsWith('+'), intl = plus || d.startsWith('00');
    if (d.startsWith('00')) d = d.slice(2);
    let code, local;
    if (country === '1') {
      if (d.length === 10 && !plus) { code = '1'; local = d; }
      else if (d.length === 11 && d[0] === '1') { code = '1'; local = d.slice(1); }
      else if (intl && d.length >= 8 && d.length <= 15) { code = ''; local = d; }
      else return null;
      if (code === '1' && '01'.includes(local[0])) return null;
    } else if (intl && d.length >= 8 && d.length <= 15) {
      const same = d.startsWith(country); code = same ? country : ''; local = same ? d.slice(country.length) : d;
    } else if (d.length >= 6 && d.length <= 13) { code = country; local = d.replace(/^0+/, ''); }
    else return null;
    const out = style === 'digits' ? (code === country ? local : code + local) : style === 'national' && code === '1' ? `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}` : `+${code}${local}`;
    return ext ? `${out} x${ext}` : out;
  }
  const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v', 'md', 'phd', 'esq', 'dds', 'rn', 'cpa']);
  const TITLE = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'prof', 'rev', 'mx']);
  const PARTICLE = new Set(['de', 'da', 'del', 'della', 'der', 'den', 'di', 'du', 'la', 'le', 'van', 'von', 'st', 'bin', 'al', 'el', 'dos', 'das']);
  const bare = w => cf(w.replace(/[.,]/g, ''));
  function splitName(value) {
    const pieces = collapse(value).split(',').map(strip).filter(Boolean); let suffix = '';
    if (pieces.length > 1 && SUFFIX.has(bare(pieces[pieces.length - 1]))) suffix = pieces.pop();
    if (pieces.length > 1) {
      let last = pieces[0]; const given = pieces.slice(1).join(' ').split(' '), words = last.split(' ');
      if (!suffix && words.length > 1 && SUFFIX.has(bare(words[words.length - 1]))) { suffix = words[words.length - 1]; last = words.slice(0, -1).join(' '); }
      if (given.length > 1 && TITLE.has(bare(given[0]))) given.shift();
      const g = bare(given[given.length - 1]); if (!suffix && given.length > 1 && SUFFIX.has(g) && g !== 'v') suffix = given.pop();
      return [given[0], given.slice(1).join(' '), last, suffix];
    }
    const words = pieces.length ? pieces[0].split(' ') : [];
    if (words.length > 1 && TITLE.has(bare(words[0]))) words.shift();
    if (!suffix && words.length > 2 && SUFFIX.has(bare(words[words.length - 1]))) suffix = words.pop();
    if (words.length < 2) return [words[0] || '', '', '', suffix];
    let at = words.length - 1; while (at > 1 && PARTICLE.has(bare(words[at - 1]))) at--;
    return [words[0], words.slice(1, at).join(' '), words.slice(at).join(' '), suffix];
  }
  function splitCity(value) {
    const text = collapse(value), m = /^(.+?),?\s+([A-Za-z][A-Za-z. ]*?),?\s*([0-9]{5}(?:-[0-9]{4})?)?$/.exec(text);
    if (m) {
      const zip = m[3] || '', front = zip ? text.slice(0, text.length - zip.length).replace(/[ ,]+$/, '') : text;
      const words = front.replace(/,/g, ' , ').split(' ').filter(Boolean);
      for (let take = 1; take <= 4; take++) {
        const tail = words.slice(-take); if (words.length <= take || tail.includes(',')) break;
        let code = formatState(tail.join(' ')); if (!code) continue;
        const longer = words.slice(-take - 1, -take);
        const wider = longer.length && longer[0] !== ',' ? formatState([...longer, ...tail].join(' ')) : null;
        if (wider && wider !== code && words.length > take + 1) { code = wider; take++; }
        return [words.slice(0, -take).join(' ').replace(/ ,/g, ',').replace(/[ ,]+$/, ''), code, zip];
      }
    }
    return [text, '', ''];
  }

  // ---- steps -----------------------------------------------------------------
  const mapCol = (t, j, f, rec) => { let changed = 0; const samples = []; for (const r of t.rows) { const v = r[j]; if (v === '') continue; const w = f(v); if (w !== v) { changed++; if (samples.length < 5) samples.push([v, w]); r[j] = w; } } if (changed) rec.push({ changed, samples }); return changed; };
  const simple = (f, detail) => (t, cols, p, log) => { const g = f(p); for (const j of cols) { const rec = []; mapCol(t, j, g, rec); if (rec.length) log({ column: t.cols[j], detail: typeof detail === 'function' ? detail(p) : detail, ...rec[0] }); } };
  const freeName = (t, name) => { let c = name, n = 2; while (t.cols.includes(c)) c = `${name}_${n++}`; return c; };
  const insertCol = (t, at, name, vals) => { t.cols.splice(at, 0, name); t.rows.forEach((r, i) => r.splice(at, 0, vals[i])); };
  const dropCols = (t, js) => { for (const j of [...js].sort((a, b) => b - a)) { t.cols.splice(j, 1); for (const r of t.rows) r.splice(j, 1); } };
  const choose = (step, key, value, allowed) => { if (!allowed.includes(value)) throw new Error(`${step}: unknown ${key} '${value}'.`); return value; };

  const caseStyle = v => v.toUpperCase() === v.toLowerCase() ? '' : v === v.toUpperCase() ? 'upper' : v === v.toLowerCase() ? 'lower' : 'mixed';
  /* Each value votes once for how the column is written, so NEGOTIATION typed often cannot outvote names like "Closed Won". */
  function caseMap(counts) {
    const groups = new Map(), votes = { mixed: new Map(), upper: new Map(), lower: new Map() }, best = new Map();
    for (const [v, n] of counts) { const k = cf(v), g = groups.get(k); if (g) g.push([v, n]); else groups.set(k, [[v, n]]); }
    for (const g of groups.values()) { const total = g.reduce((s, x) => s + x[1], 0); for (const [v, n] of g) { const m = votes[caseStyle(v)]; if (m) m.set(total, (m.get(total) || 0) + n); } }
    const share = {}; let house = 'mixed'; for (const s of Object.keys(votes)) { share[s] = [...votes[s].keys()].sort((a, b) => a - b).reduce((x, k) => x + votes[s].get(k) / k, 0); if (share[s] > share[house]) house = s; }
    if (house === 'lower' && share.lower <= share.mixed + share.upper) house = share.mixed >= share.upper ? 'mixed' : 'upper';
    for (const [k, g] of groups) {
      let pool = g.filter(x => caseStyle(x[0]) === house);
      if (house === 'mixed' && (g[0][0].match(/\p{L}/gu) || []).length <= 3 && !isBoolean(g[0][0])) pool = g.filter(x => caseStyle(x[0]) !== 'lower');
      if (!pool.length) pool = g;
      best.set(k, [...pool].sort(by(x => -x[1], x => x[0]))[0][0]);
    }
    return best;
  }

  const STEPS = {
    remove_extra_rows(t, cols, p, log) {
      const extra = extraRows(t.cols, t.rows).filter(r => r.sure || p.lone); if (!extra.length) return;
      const removed = extra.map(r => ({ row: t.nums[r.i], kept: null, reason: r.kind, i: r.i, values: [...t.rows[r.i]], cols: [...t.cols] })), gone = new Set(extra.map(r => r.i));
      t.rows = t.rows.filter((_, i) => !gone.has(i)); t.nums = t.nums.filter((_, i) => !gone.has(i));
      log({ column: null, changed: extra.length, samples: [], removed, detail: `Removed ${extra.length} row(s) that are not records: ${describeRows(extra)}.` });
    },
    add_row_colors(t, cols, p, log) {
      const vals = t.nums.map(n => t.colors && t.colors.get(n) || ''), set = vals.filter(Boolean); if (!set.length) return;
      const name = freeName(t, String(p.into || 'row_color')); insertCol(t, t.cols.length, name, vals);
      log({ column: name, changed: set.length, detail: `Wrote each colored row's color into ${name}.`, samples: set.slice(0, 5).map(v => ['', v]) });
    },
    trim_whitespace: simple(() => collapse, 'Trimmed and collapsed whitespace.'),
    remove_hidden_characters: simple(() => stripHidden, 'Removed zero-width and control characters.'),
    fix_encoding: simple(() => repairEncoding, 'Repaired accents and quotes broken by a wrong file encoding.'),
    blank_excel_errors: simple(() => v => isExcelError(v) ? '' : v, 'Cleared failed formulas such as #N/A.'),
    blank_placeholders: simple(p => { const x = new Set((p.values || []).map(v => cf(strip(String(v))))); return v => isPlaceholder(v) || x.has(cf(strip(v))) ? '' : v; }, 'Turned placeholder text such as N/A into real blanks.'),
    pad_zeros: simple(p => v => isDigits(v) ? zfill(v, +(p.width ?? 5)) : v, p => `Restored leading zeros to ${p.width ?? 5} digits.`),
    normalize_state: simple(p => { const s = choose('normalize_state', 'format', p.format || 'code', ['code', 'name']); return v => formatState(v, s) || v; }, p => `Standardized US states to the ${p.format || 'code'}.`),
    normalize_numbers: simple(() => v => isThousands(v) ? expandThousands(v) : isNumber(v) ? cleanNumber(v) : v, 'Plain numbers: no currency signs or commas, and 48k as 48000.'),
    normalize_case(t, cols, p, log) {
      const mode = choose('normalize_case', 'mode', p.mode || 'consistent', ['consistent', 'upper', 'lower', 'title']);
      for (const j of cols) {
        let f = { upper: v => v.toUpperCase(), lower: v => v.toLowerCase(), title: titleCase }[mode];
        if (!f) {
          const best = caseMap(count(t.rows.map(r => r[j]).filter(Boolean)));
          f = v => best.get(cf(v));
        }
        const rec = []; mapCol(t, j, f, rec);
        if (rec.length) log({ column: t.cols[j], detail: mode === 'consistent' ? 'Matched capital letters to the style the column uses.' : `Set case to ${mode}.`, ...rec[0] });
      }
    },
    normalize_dates(t, cols, p, log) {
      const fmt = p.format || '%Y-%m-%d', timed = fmt.includes('%H') || fmt.includes('%I');
      for (const j of cols) {
        let unparsed = 0, left = 0; const rec = [];
        mapCol(t, j, v => {
          if (p.ambiguous === 'keep' && isAmbiguousDate(v)) { left++; return v; }
          const r = dateFormat(v) === 'Month YYYY' ? null : readDate(v, !!p.day_first);
          if (!r) { unparsed++; return v; }
          const tail = timeTail(v), out = strftime(r[0], fmt);
          if (timed) return fmt.endsWith('%S') ? out + tail : out;
          return r[0].H || r[0].M || r[0].S || tail.includes('.') ? out + strftime(r[0], ' %H:%M:%S') + tail : out;
        }, rec);
        if (rec.length || unparsed || left) log({ column: t.cols[j], changed: 0, samples: [], ...rec[0], detail: `Standardized dates to ${fmt}.` + (unparsed ? ` ${unparsed} value(s) could not be parsed and were left as-is.` : '') + (left ? ` ${left} date(s) that read two ways were left as-is.` : '') });
      }
    },
    normalize_phone(t, cols, p, log) {
      const style = choose('normalize_phone', 'format', p.format || 'e164', ['e164', 'national', 'digits']), cc = String(p.country_code ?? '1').replace(/\D/g, '') || '1';
      for (const j of cols) {
        let failed = 0; const rec = [];
        mapCol(t, j, v => { const o = formatPhone(v, style, cc); if (o === null) failed++; return o || v; }, rec);
        if (rec.length || failed) log({ column: t.cols[j], changed: 0, samples: [], ...rec[0], detail: `Standardized phone numbers (${style}).` + (failed ? ` ${failed} value(s) did not look like a full number and were left as-is.` : '') });
      }
    },
    map_values(t, cols, p, log) {
      const map = new Map(Object.entries(p.map || {}).map(([k, v]) => [k, String(v)])), unmapped = choose('map_values', 'unmapped', p.unmapped || 'keep', ['keep', 'blank']);
      if (!map.size) return;
      const folded = p.ignore_case ? new Map([...map].map(([k, v]) => [cf(strip(k)), v])) : null, find = v => folded ? folded.get(cf(strip(v))) : map.get(v), targets = new Map([...map.values()].map(v => [v, v])); if (folded) for (const v of map.values()) { const k = cf(strip(v)); if (!targets.has(k)) targets.set(k, v); }
      const settle = v => find(v) ?? targets.get(v) ?? (folded ? targets.get(cf(strip(v))) : undefined);
      for (const j of cols) {
        let missed = 0; const rec = [];
        mapCol(t, j, v => { const h = settle(v); if (h !== undefined) return h; missed++; return unmapped === 'keep' ? v : ''; }, rec);
        if (rec.length) log({ column: t.cols[j], ...rec[0], detail: 'Applied value mapping.' + (missed ? ` ${missed} value(s) had no match and were ${unmapped === 'keep' ? 'kept' : 'blanked'}.` : '') });
      }
    },
    find_replace(t, cols, p, log) {
      const find = String(p.find ?? ''), to = String(p.replace ?? ''); if (!find) return;
      let re; const esc = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const flags = (p.whole_cell ? '' : 'g') + (p.match_case ? '' : 'i') + 'u', body = p.regex ? find : esc, src = p.whole_cell ? `^(?:${body})$` : body;
      try { re = p.regex ? pyRegex(src, flags) : new RegExp(src, flags); } catch (e) { throw new Error('That pattern is not valid. Check the brackets and slashes.'); }
      const tpl = to.replace(/\$/g, '$$$$'), use = p.regex ? tpl.replace(/\\(\d)/g, '$$$1') : tpl;
      for (const j of cols) { const rec = []; mapCol(t, j, v => v.replace(re, use), rec); if (rec.length) log({ column: t.cols[j], detail: `Replaced '${find}' with '${to}'.`, ...rec[0] }); }
    },
    fill_missing(t, cols, p, log) {
      const v = String(p.value ?? ''); if (!v) return;
      for (const j of cols) { let n = 0; for (const r of t.rows) if (r[j] === '') { r[j] = v; n++; } if (n) log({ column: t.cols[j], changed: n, detail: `Filled blanks with '${v}'.`, samples: [['', v]] }); }
    },
    fill_down(t, cols, p, log) {
      for (const j of cols) { let last = '', n = 0; const samples = []; for (const r of t.rows) { if (r[j] === '' && last) { r[j] = last; n++; if (samples.length < 5) samples.push(['', last]); } else last = r[j] || last; } if (n) log({ column: t.cols[j], changed: n, detail: 'Filled blanks with the value above.', samples }); }
    },
    split_column(t, cols, p, log) {
      const names = { full_name: ['first_name', 'middle_name', 'last_name', 'suffix'], city_state_zip: ['city', 'state', 'postal_code'] };
      const mode = choose('split_column', 'mode', p.mode || 'delimiter', ['delimiter', 'full_name', 'city_state_zip']), into = p.into && p.into.length ? p.into : names[mode] || [], d = String(p.delimiter ?? ',');
      if (into.length < 2) throw new Error('Name at least two new columns to split into.');
      if (!d) throw new Error('Say what to split on, such as a comma or a dash.');
      const parts = v => { if (mode === 'full_name') return splitName(v); if (mode === 'city_state_zip') return splitCity(v); const a = v.split(d); return (a.length > into.length ? [...a.slice(0, into.length - 1), a.slice(into.length - 1).join(d)] : a).map(strip); };
      for (const col of cols.map(j => t.cols[j])) {
        const j = t.cols.indexOf(col), old = t.rows.map(r => r[j]), rows = old.map(v => { const x = v === '' ? [] : parts(v); return into.map((_, i) => x[i] || ''); }), made = [];
        const samples = []; old.forEach((v, i) => { if (v !== '' && samples.length < 5) samples.push([v, rows[i].join(' | ')]); });
        into.forEach((name, i) => { const vals = rows.map(r => r[i]); if (mode !== 'delimiter' && !vals.some(Boolean)) return; const free = freeName(t, name); insertCol(t, j + 1 + made.length, free, vals); made.push(free); });
        if (p.keep_original === false) dropCols(t, [j]);
        log({ column: col, changed: rows.filter(r => r.filter(Boolean).length > 1).length, detail: `Split into ${made.join(', ')}.`, samples });
      }
    },
    merge_columns(t, cols, p, log) {
      if (cols.length < 2) return;
      const sep = String(p.separator ?? ' '), names = cols.map(j => t.cols[j]), src = t.rows.map(r => cols.map(j => r[j])), vals = src.map(r => r.filter(Boolean).join(sep));
      let at = Math.min(...cols); if (p.keep_original === false) dropCols(t, cols); else at = Math.max(...cols) + 1;
      const name = freeName(t, String(p.into || names.join('_'))); insertCol(t, at, name, vals);
      const samples = []; src.forEach((r, i) => { if (vals[i] && samples.length < 5) samples.push([r.join(' | '), vals[i]]); });
      log({ column: name, changed: vals.filter(Boolean).length, detail: `Joined ${names.join(', ')} into ${name}.`, samples });
    },
    drop_columns(t, cols, p, log) { if (!cols.length) return; const names = cols.map(j => t.cols[j]); dropCols(t, cols); log({ column: null, changed: names.length, detail: `Dropped column(s): ${names.join(', ')}.`, samples: [] }); },
    drop_empty_columns(t, cols, p, log) { const js = t.cols.map((_, j) => j).filter(j => t.rows.every(r => r[j] === '')); if (!js.length) return; const names = js.map(j => t.cols[j]); dropCols(t, js); log({ column: null, changed: names.length, detail: `Dropped empty column(s): ${names.join(', ')}.`, samples: [] }); },
    dedupe_rows(t, cols, p, log) {
      const keys = p.keys || [], miss = keys.filter(k => !t.cols.includes(k)); if (miss.length) throw new Error(`dedupe_rows: key column(s) not found: ${miss.join(', ')}.`);
      const keep = choose('dedupe_rows', 'keep', p.keep || 'first', ['first', 'last', 'most_complete']), at = keys.map(k => t.cols.indexOf(k)), groups = new Map(), old = t.rows.map(r => [...r]);
      old.forEach((r, i) => { const k = keys.length ? at.map(j => cf(collapse(r[j]))) : r; if (keys.length && !k.some(Boolean)) return; const s = k.join('\u0001'); const g = groups.get(s); if (g) g.push(i); else groups.set(s, [i]); });
      const removed = []; let filled = 0, conflicts = 0; const size = i => old[i].filter(Boolean).length;
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        const win = keep === 'last' ? g[g.length - 1] : keep === 'most_complete' ? g.reduce((b, i) => size(i) > size(b) ? i : b) : g[0], W = t.rows[win];
        for (const i of g) {
          if (i === win) continue;
          old[i].forEach((v, j) => { if (v === '' || v === W[j]) return; if (W[j] === '' && p.merge) { W[j] = v; filled++; } else if (keys.length && cf(strip(v)) !== cf(strip(W[j]))) conflicts++; });
          removed.push({ row: t.nums[i], kept: t.nums[win], i, values: old[i], cols: [...t.cols] });
        }
      }
      if (!removed.length) return;
      removed.sort((a, b) => a.i - b.i); const gone = new Set(removed.map(r => r.i));
      t.rows = t.rows.filter((_, i) => !gone.has(i)); t.nums = t.nums.filter((_, i) => !gone.has(i));
      const kept = `kept the ${keep.replace('_', ' ')} of each.`;
      log({ column: null, changed: removed.length, samples: [], removed, detail: keys.length ? `Removed ${removed.length} row(s) sharing ${keys.join(', ')}, ${kept}` + (filled ? ` Filled ${filled} blank(s) from the removed rows.` : '') + (conflicts ? ` ${conflicts} differing value(s) in the removed rows were not used.` : '') : `Removed ${removed.length} exact duplicate row(s), ${kept}` });
    },
  };

  /* Apply steps to a table. Never changes the table passed in. */
  function clean(table, steps) {
    let t = { ...table, cols: [...table.cols], rows: table.rows.map(r => [...r]), nums: [...table.nums] };
    const records = [], cells = [], removed = [];
    steps.forEach((s, at) => {
      const fn = STEPS[s.type]; if (!fn) throw new Error(`Unknown cleaning step '${s.type}'.`);
      const before = { cols: [...t.cols], rows: new Map(t.rows.map((r, i) => [t.nums[i], [...r]])) };
      const cols = s.columns === 'all' || s.columns === undefined ? t.cols.map((_, j) => j) : s.columns.map(c => t.cols.indexOf(c)).filter(j => j >= 0);
      fn(t, cols, s, r => { records.push({ step: s.type, at, ...r }); if (r.removed) removed.push(...r.removed); });
      t.cols.forEach((c, j) => { const o = before.cols.indexOf(c); t.rows.forEach((r, i) => { const b = o < 0 ? '' : before.rows.get(t.nums[i])[o]; if (b !== r[j]) cells.push([t.nums[i], c, b, r[j], s.type]); }); });
    });
    return { table: t, records, cells, removed, changes: records.reduce((x, r) => x + r.changed, 0) };
  }

  // ---- target ----------------------------------------------------------------
  const SYN = ['first name|firstname|fname|given name|forename|first', 'last name|lastname|lname|surname|family name|last', 'middle name|middlename|mname|middle initial|mi|middle', 'full name|fullname|name|contact name|display name', 'email|e mail|email address|emailaddress|e mail address|mail', 'phone|phone number|phonenumber|telephone|telephone number|tel|phone no', 'mobile|mobile phone|mobile number|cell|cell phone|cell number|cellphone', 'address|street|street address|address 1|address line 1|address1|addr|addr1|mailing address', 'address 2|address line 2|address2|addr2|suite|unit|apt', 'city|town', 'state|state province|province|region|st|state code', 'postal code|postalcode|zip|zip code|zipcode|postcode|zip postal code', 'country|country code|nation', 'birth date|birthdate|date of birth|dob|birthday', 'start date|startdate|hire date|hiredate|date hired|effective date|date started|signup|signup date|sign up date|join date|joined|created date|date created|customer since', 'end date|enddate|termination date|term date|expiration date|expiry date|date ended', 'company|company name|organization|organisation|account name|employer|business name|vendor name', 'job title|title|position|role', 'department|dept|department name', 'status|account status|record status|active status', 'amount|total|total amount|value|contract value|price', 'notes|note|comments|comment|description|remarks', 'id|record id|external id|legacy id|unique id', 'gender|sex', 'manager|supervisor|reports to|manager name'];
  const CANON = new Map(); SYN.forEach(l => { const a = l.split('|'); a.forEach(n => CANON.set(n, a[0])); });
  const FILLER = new Set(['the', 'of', 'a', 'no', 'num', 'number', 'field', 'col', 'column', 'value']);
  function matchScore(field, source) {
    const a = nameWords(field), b = nameWords(source); if (!a || !b) return [0, ''];
    if (a === b || a.replace(/ /g, '') === b.replace(/ /g, '')) return [1, 'same name'];
    const ca = CANON.get(a), cb = CANON.get(b);
    if (ca !== undefined && ca === cb) return [0.95, 'same meaning'];
    if ((ca === 'id' && /\bid$/.test(b)) || (cb === 'id' && /\bid$/.test(a))) return [0.8, 'both are IDs'];
    const words = s => { const w = s.split(' '), f = w.filter(x => !FILLER.has(x)); return (f.length ? f : w).sort(); }, ta = words(a), tb = words(b);
    if (ta.join(' ') === tb.join(' ')) return [0.9, 'same words'];
    const sa = new Set(ta), sb = new Set(tb), [small, big] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
    if ([...small].every(x => big.has(x)) && big.size - small.size === 1 && Math.max(...[...small].map(x => x.length)) > 2) return [0.78, 'shared words'];
    const r = ratio(ta.join(' '), tb.join(' ')); return r >= 0.8 ? [Math.round(r * 900) / 1000, 'similar name'] : [0, ''];
  }
  function suggestMapping(fields, columns) {
    const all = []; fields.forEach((f, i) => columns.forEach((c, j) => { const [s, why] = matchScore(f, c); if (s >= 0.7) all.push([-s, i, j, why]); }));
    all.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
    const used = new Set(), out = fields.map(f => ({ field: f, source: '', score: 0, reason: 'no match' })), done = new Set();
    for (const [s, i, j, why] of all) if (!done.has(i) && !used.has(j)) { out[i] = { field: fields[i], source: columns[j], score: -s, reason: why }; done.add(i); used.add(j); }
    return out;
  }
  const num = x => x === '' || x === null || x === undefined || isNaN(+x) ? null : +x;
  function valueProblems(value, f) {
    const v = strip(value); if (v === '') return f.required ? [`${f.name} is required but blank`] : [];
    if (isExcelError(v)) return [`${f.name} holds an Excel error: ${v}`];
    const out = [];
    if (f.type && f.type !== 'text' && !TYPE_TEST[f.type](v)) out.push(`${f.name} is not a valid ${f.type}: ${v}`);
    if (num(f.max_length) !== null && [...v].length > +f.max_length) out.push(`${f.name} is over the limit of ${+f.max_length} characters: ${v}`);
    if (f.allowed && f.allowed.length && !f.allowed.includes(v)) out.push(`${f.name} is not an allowed value: ${v}`);
    if (f.pattern) { let re; try { re = pyRegex(`^(?:${f.pattern})$`); } catch (e) { throw new Error(`The pattern for ${f.name} is not valid.`); } if (!re.test(v)) out.push(`${f.name} does not match the pattern: ${v}`); }
    const lo = num(f.min), hi = num(f.max);
    if (lo !== null || hi !== null) { const x = cleanNumber(v); if (x !== '' && !isNaN(+x)) { if (lo !== null && +x < lo) out.push(`${f.name} is below the minimum of ${lo}: ${v}`); if (hi !== null && +x > hi) out.push(`${f.name} is over the maximum of ${hi}: ${v}`); } }
    return out;
  }
  /* lists: field name -> Set of allowed values, for fields that must be in another file. */
  function prepare(t, schema, lists = {}) {
    const F = schema.fields.map(f => schema.key && f.name === schema.key ? { ...f, required: true, unique: true } : f), empty = [];
    const cols = F.map(f => {
      const j = t.cols.indexOf(f.source ?? f.name), d = f.default === undefined || f.default === null ? '' : String(f.default), m = f.map || {}, own = k => Object.prototype.hasOwnProperty.call(m, k);
      if (j < 0 && d === '') { empty.push(f.name); return t.rows.map(() => ''); }
      return t.rows.map(r => { let v = j < 0 ? '' : r[j]; if (own(v)) v = String(m[v]); else if (own(strip(v))) v = String(m[strip(v)]); return strip(v) === '' ? d : strip(v); });
    });
    const where = F.map((f, k) => { if (!f.unique) return null; const m = new Map(); cols[k].forEach((v, i) => { if (v) m.set(v, [...(m.get(v) || []), t.nums[i]]); }); return m; });
    const ready = [], readyNums = [], fix = [], fixNums = [], problems = [], reasons = new Map(), badFields = [];
    t.rows.forEach((_, i) => {
      const found = [], bad = new Set();
      F.forEach((f, k) => {
        const v = cols[k][i], here = valueProblems(v, f), list = Object.prototype.hasOwnProperty.call(lists, f.name) ? lists[f.name] : null;
        if (list && v && !isExcelError(v) && !list.has(v)) here.push(`${f.name} is not in ${f.lookup.file}: ${v}`);
        if (where[k] && v && where[k].get(v).length > 1) here.push(`${f.name} is used more than once: ${v} (rows ${where[k].get(v).slice(0, 5).join(', ')})`);
        if (here.length) bad.add(k);
        for (const h of here) { found.push(h); const kind = h.split(':')[0]; reasons.set(kind, (reasons.get(kind) || 0) + 1); }
      });
      const row = cols.map(c => c[i]);
      if (found.length) { fix.push(row); fixNums.push(t.nums[i]); problems.push(found); badFields.push([...bad]); } else { ready.push(row); readyNums.push(t.nums[i]); }
    });
    const used = new Set(F.map(f => f.source ?? f.name));
    return { fields: F.map(f => f.name), ready, readyNums, fix, fixNums, problems, badFields, reasons: [...reasons].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)), unused: t.cols.filter(c => !used.has(c)), empty };
  }

  function nearDuplicates(t, threshold = 0.9, maxRows = 5000) {
    if (t.rows.length > maxRows) return { pairs: [], skipped: true };
    const texts = t.rows.map(r => r.map(v => cf(v).replace(/[^a-z0-9]+/g, ' ').trim()).join(' | ')), buckets = new Map(), pairs = [];
    texts.forEach((x, i) => { const k = [...new Set(x.split(/\s+/).filter(Boolean).map(w => w[0]))].sort().join(''); const b = buckets.get(k); if (b) b.push(i); else buckets.set(k, [i]); });
    for (const b of buckets.values()) for (let x = 0; x < b.length; x++) for (let y = x + 1; y < b.length; y++) {
      const A = texts[b[x]], B = texts[b[y]], r = A === B ? 1 : couldReach(A, B, threshold) ? ratio(A, B) : 0;
      if (r >= threshold) pairs.push({ a: t.nums[b[x]], b: t.nums[b[y]], score: Math.round(r * 1000) / 1000, ta: t.rows[b[x]].filter(Boolean).join(' | '), tb: t.rows[b[y]].filter(Boolean).join(' | ') });
    }
    return { pairs: pairs.sort((p, q) => q.score - p.score || p.a - q.a), skipped: false };
  }
  const csvCell = v => /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  /* Client text that Excel would run as a formula gets a leading apostrophe, in files a person opens to review. */
  const guard = v => /^(?:'*[=@\t\r]|'+[+-]|(?![+-](?:[0-9.,:$%()]*|-*|[0-9]{1,3}\s+\(?[0-9][0-9\s().-]*)$)[+-])/.test(v) ? "'" + v : v;
  const unguard = v => /^'+[=@+\t\r-]/.test(v) ? v.slice(1) : v;
  const toCsv = (head, rows, review = false) => (review ? '\ufeff' : '') + [head, ...rows].map(r => r.length === 1 && String(r[0]) === '' ? '""' : r.map(v => csvCell(review ? guard(String(v)) : String(v))).join(',')).join('\n') + '\n';

  return { VERSION, load, profile, defaultSteps, clean, STEPS, TYPES, DIMS, DIM_LABEL, suggestMapping, prepare, extraRows, isThousands, currencyOf, colorName, nearDuplicates, groupSimilar, count, toCsv, guard, unguard, pyRegex, isExcelError, strip, LoadError,
    _t: { cleanNumber, readDate, strftime, dateOrder, repairEncoding, fingerprint, titleCase, splitName, splitCity, formatPhone, formatState, ratio, infer, isAmbiguousDate } };
})();
