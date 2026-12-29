/* A small .xlsx reader and writer with no dependencies.
   Reads values the way the Python loader does: dates as YYYY-MM-DD, padded IDs
   ("00000" formats) with their zeros, everything else as text. */
const XLSXLite = (() => {
  'use strict';
  const td = new TextDecoder(), te = new TextEncoder();
  const unesc = s => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (m, h, d, n) => h ? String.fromCodePoint(parseInt(h, 16)) : d ? String.fromCodePoint(+d) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n.toLowerCase()]).replace(/_x([0-9A-F]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');
  const attr = (tag, name) => { const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag); return m ? unesc(m[1] ?? m[2]) : null; };
  const fail = () => new SC.LoadError('This Excel file could not be read. Open it in Excel, save it again as .xlsx, and try that copy.');

  async function unzip(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); let e = bytes.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw fail();
    const files = new Map(); let at = dv.getUint32(e + 16, true);
    for (let i = dv.getUint16(e + 10, true); i > 0; i--) {
      if (dv.getUint32(at, true) !== 0x02014b50) throw fail();
      const n = dv.getUint16(at + 28, true), name = td.decode(bytes.subarray(at + 46, at + 46 + n));
      files.set(name.replace(/^\//, ''), { method: dv.getUint16(at + 10, true), size: dv.getUint32(at + 20, true), off: dv.getUint32(at + 42, true) });
      at += 46 + n + dv.getUint16(at + 30, true) + dv.getUint16(at + 32, true);
    }
    return async name => {
      const f = files.get(name); if (!f) return null;
      const start = f.off + 30 + dv.getUint16(f.off + 26, true) + dv.getUint16(f.off + 28, true), data = bytes.subarray(start, start + f.size);
      if (f.method === 0) return td.decode(data);
      const s = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return td.decode(await new Response(s).arrayBuffer());
    };
  }
  const isDateFormat = (id, code) => (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58) || (!!code && /[ymdhs]/i.test(code.split(';')[0].replace(/"[^"]*"|\\.|_.|\[(?!h|m|s)[^\]]*\]/gi, '')) && !/general/i.test(code));
  function serial(n, d1904) {
    const p = x => String(x).padStart(2, '0'); let days = Math.floor(n), sec = Math.round((n - days) * 86400); if (sec === 86400) { days++; sec = 0; }
    const time = `${p(Math.floor(sec / 3600))}:${p(Math.floor(sec / 60) % 60)}:${p(sec % 60)}`;
    if (n >= 0 && n < 1 && !d1904) return time;
    const t = new Date(d1904 ? Date.UTC(1904, 0, 1 + days) : Date.UTC(1899, 11, (days < 60 ? 31 : 30) + days));
    const date = `${String(t.getUTCFullYear()).padStart(4, '0')}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
    return sec ? `${date} ${time}` : date;
  }
  function numberText(n) {
    if (Number.isInteger(n)) return Math.abs(n) < 1e21 ? BigInt(n).toString() : String(n);
    const a = Math.abs(n); if (a >= 1e-4) return String(n);
    const [m, e] = n.toExponential().split('e'); return `${m}e-${String(Math.abs(+e)).padStart(2, '0')}`;
  }
  const colIndex = ref => { let n = 0; for (const c of ref) { const k = c.charCodeAt(0); if (k < 65 || k > 90) break; n = n * 26 + k - 64; } return n - 1; };
  const texts = xml => [...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)].map(m => unesc(m[1] || '')).join('');

  const PALETTE = '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333'.split(' ');
  /* The word for a cell's fill color, or '' for none and white. */
  function fillName(xml, theme, palette) {
    if (attr((/<(?:\w+:)?patternFill[^>]*>/.exec(xml) || [''])[0], 'patternType') !== 'solid') return '';
    const c = (/<(?:\w+:)?fgColor[^>]*>/.exec(xml) || [''])[0].replace(/\/?>$/, ' '), rgb = attr(c, 'rgb'), no = attr(c, 'theme');
    const at = attr(c, 'indexed'); if (at !== null) return +at < Math.min(64, palette.length) ? SC.colorName(palette[+at]) : ''; // 64 and 65 are the system's own
    if (no !== null) return SC.colorName(theme[+no] || '') || (+(attr(c, 'tint') || 0) < 0 ? 'gray' : '');
    return attr(c, 'auto') !== null ? 'colored' : SC.colorName((rgb || '00000000').slice(-6));
  }

  async function read(bytes, wanted) {
    let get; try { get = await unzip(bytes); } catch (e) { throw e instanceof SC.LoadError ? e : fail(); }
    const book = await get('xl/workbook.xml'), rels = await get('xl/_rels/workbook.xml.rels'); if (!book || !rels) throw fail();
    const target = {}; for (const m of rels.matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)) target[attr(m[0], 'Id')] = attr(m[0], 'Target');
    const list = [...book.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].map(m => ({ name: attr(m[0], 'name'), id: attr(m[0], '(?:\\w+:)?id') })).filter(s => /worksheets\//.test(target[s.id] || ''));
    const sheets = list.map(s => s.name), pick = wanted ? list.find(s => s.name === wanted) : list[0];
    if (!pick) throw new SC.LoadError(`Sheet '${wanted || ''}' not found. Available sheets: ${sheets.join(', ')}.`);
    const d1904 = /^(1|true)$/.test(attr((/<(?:\w+:)?workbookPr\s[^>]*>/.exec(book) || [''])[0], 'date1904') || '');
    const shared = []; const ss = await get('xl/sharedStrings.xml'); if (ss) for (const m of ss.matchAll(/<(?:\w+:)?si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)) shared.push(texts(m[1] || ''));
    const st = await get('xl/styles.xml') || '', codes = {}; for (const m of st.matchAll(/<(?:\w+:)?numFmt\s[^>]*>/g)) codes[attr(m[0], 'numFmtId')] = attr(m[0], 'formatCode');
    const th = st ? await get('xl/theme/theme1.xml') || '' : '', theme = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].map(k => (new RegExp(`<a:${k}>\\s*<a:(?:srgbClr val|sysClr [^>]*lastClr)="([0-9A-Fa-f]{6})"`).exec(th) || ['', ''])[1]);
    const own = ((/<(?:\w+:)?indexedColors>[\s\S]*?<\/(?:\w+:)?indexedColors>/.exec(st) || [''])[0].match(/<(?:\w+:)?rgbColor\s[^>]*>/g) || []).map(x => (attr(x, 'rgb') || '').slice(-6)), palette = own.length ? own : PALETTE;
    const fills = ((/<(?:\w+:)?fills[\s>][\s\S]*?<\/(?:\w+:)?fills>/.exec(st) || [''])[0].match(/<(?:\w+:)?fill>[\s\S]*?<\/(?:\w+:)?fill>|<(?:\w+:)?fill\/>/g) || []).map(f => fillName(f, theme, palette));
    const xfs = ((/<(?:\w+:)?cellXfs[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(st) || [''])[0].match(/<(?:\w+:)?xf[\s/>][^>]*/g) || []).map(x => { const id = +(attr(x, 'numFmtId') || 0), code = codes[id]; return { date: isDateFormat(id, code), pad: code && /^0{2,}$/.test(code) ? code.length : 0, fill: fills[+(attr(x, 'fillId') || 0)] || '' }; });
    let path = target[pick.id].replace(/^\//, ''); if (!path.startsWith('xl/')) path = 'xl/' + path;
    const xml = await get(path); if (xml === null) throw fail();
    const rows = [], colors = new Map();
    for (const r of xml.matchAll(/<(?:\w+:)?row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
      const no = +(attr(r[1] || '', 'r') || rows.length + 1); while (rows.length < no - 1) rows.push([]);
      const row = [];
      for (const c of (r[2] || '').matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const a = c[1] || '', ref = attr(a, 'r'), j = ref ? colIndex(ref) : row.length, type = attr(a, 't') || 'n', inner = c[2] || '';
        while (row.length < j) row.push('');
        const fill = (xfs[+(attr(a, 's') || 0)] || {}).fill; if (fill) { if (!colors.has(no)) colors.set(no, new Map()); colors.get(no).set(j, fill); }
        const v = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner), raw = v ? unesc(v[1]) : ''; let out = '';
        if (type === 's') out = shared[+raw] ?? ''; else if (type === 'inlineStr') out = texts(inner); else if (type === 'str' || type === 'd') out = raw; else if (type === 'b') out = raw === '' ? '' : raw === '1' ? 'True' : 'False'; else if (type === 'e') out = raw;
        else if (raw !== '') { const n = +raw, f = xfs[+(attr(a, 's') || 0)] || {}; out = isNaN(n) ? raw : !f.date && !f.pad && /^-?\d+$/.test(raw) ? BigInt(raw).toString() : f.date ? serial(n, d1904) : f.pad && n >= 0 && Number.isInteger(n) ? (/^\d+$/.test(raw) ? BigInt(raw).toString() : numberText(n)).padStart(f.pad, '0') : numberText(n); }
        row[j] = out;
      }
      rows.push(row);
    }
    return { rows, sheets, sheet: pick.name, colors };
  }

  const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
  const crc = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(entries) {
    const parts = [], dir = []; let off = 0;
    for (const [name, text] of entries) {
      const n = te.encode(name), d = te.encode(text), c = crc(d), head = (sig, len) => { const b = new Uint8Array(len + n.length), v = new DataView(b.buffer), k = sig === 0x04034b50 ? 4 : 6; v.setUint32(0, sig, true); if (k === 6) v.setUint16(4, 20, true); v.setUint16(k, 20, true); v.setUint16(k + 2, 0x0800, true); v.setUint16(k + 8, 0x21, true); v.setUint32(k + 10, c, true); v.setUint32(k + 14, d.length, true); v.setUint32(k + 18, d.length, true); v.setUint16(k + 22, n.length, true); if (k === 6) v.setUint32(42, off, true); b.set(n, len); return b; };
      const h = head(0x04034b50, 30); parts.push(h, d); dir.push(head(0x02014b50, 46)); off += h.length + d.length;
    }
    const size = dir.reduce((s, b) => s + b.length, 0), end = new Uint8Array(22), v = new DataView(end.buffer);
    v.setUint32(0, 0x06054b50, true); v.setUint16(8, entries.length, true); v.setUint16(10, entries.length, true); v.setUint32(12, size, true); v.setUint32(16, off, true);
    const out = new Uint8Array(off + size + 22); let p = 0; for (const b of [...parts, ...dir, end]) { out.set(b, p); p += b.length; } return out;
  }
  const colName = j => { let s = ''; for (j++; j > 0; j = Math.floor((j - 1) / 26)) s = String.fromCharCode(65 + (j - 1) % 26) + s; return s; };
  /* sheets: [{name, head, rows, mark?: Set of "row:col" to shade}]. Every cell is text, so zeros and long IDs survive. */
  function write(sheets) {
    const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006/';
    const cell = (v, r, j, s) => v === '' && !s ? '' : `<c r="${colName(j)}${r}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(String(v)).slice(0, 32767)}</t></is></c>`;
    const body = s => { const w = s.head.map((h, j) => Math.min(48, Math.max(9, String(h).length, ...s.rows.slice(0, 200).map(r => String(r[j] ?? '').length)) + 2)); return `${X}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${w.map((x, j) => `<col min="${j + 1}" max="${j + 1}" width="${x}" customWidth="1"/>`).join('')}</cols><sheetData>${[s.head, ...s.rows].map((row, i) => `<row r="${i + 1}">${row.map((v, j) => cell(v, i + 1, j, i === 0 ? 1 : s.mark && s.mark.has(`${i - 1}:${j}`) ? 2 : 0)).join('')}</row>`).join('')}</sheetData></worksheet>`; };
    return zip([
      ['[Content_Types].xml', `${X}<Types xmlns="${P}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `${X}<Relationships xmlns="${P}relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `${X}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `${X}<Relationships xmlns="${P}relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', `${X}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFDE6EC"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="49" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
      ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, body(s)]),
    ]);
  }
  return { read, write };
})();
