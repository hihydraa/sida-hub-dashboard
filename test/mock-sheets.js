/* In-memory imitation of the Google Sheets REST API (only the calls this app uses).
   Used by the local dev server and tests — never talks to Google. */
import http from 'node:http';

const colIdx = s => [...s].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
function parseRange(r) {
  const m = /^'((?:[^']|'')+)'!([A-Z]+)?(\d+)?(?::([A-Z]+)?(\d+)?)?$/.exec(r) || /^([^!]+)!([A-Z]+)?(\d+)?(?::([A-Z]+)?(\d+)?)?$/.exec(r);
  if (!m) throw new Error('bad range ' + r);
  return { tab: m[1].replace(/''/g, "'"), c1: m[2] ? colIdx(m[2]) : 0, r1: m[3] ? +m[3] - 1 : 0, c2: m[4] ? colIdx(m[4]) : (m[2] && !m[3] ? colIdx(m[2]) : 25), r2: m[5] ? +m[5] - 1 : Infinity };
}
/* shift A1 row references in a formula by d for rows >= from (very small subset, enough for tests) */
const shiftRefs = (f, from, d) => f.replace(/([A-Z]+)(\d+)/g, (all, c, r) => (+r - 1 >= from ? c + (+r + d) : all));

export function createMock(fixture) {
  const book = fixture; // { tabs: { title: { id, cols, rows:[[cell]] , cache:{'r,c':v} } } }
  let nextId = 900;
  const log = [];
  const tab = t => { if (!book.tabs[t]) throw Object.assign(new Error('Unable to parse range: ' + t), { status: 400 }); return book.tabs[t]; };
  const get = (t, r, c) => t.rows[r]?.[c];
  const set = (t, r, c, v) => { while (t.rows.length <= r) t.rows.push([]); t.rows[r][c] = v; delete t.cache[r + ',' + c]; };

  function readRange(range, render) {
    const { tab: name, r1, r2, c1, c2 } = parseRange(range); const t = tab(name);
    const out = [];
    for (let r = r1; r < Math.min(t.rows.length, r2 + 1); r++) {
      const row = [];
      for (let c = c1; c <= c2; c++) {
        let v = get(t, r, c);
        if (render !== 'FORMULA' && typeof v === 'string' && v.startsWith('=')) v = t.cache[r + ',' + c] ?? '';
        row.push(v ?? '');
      }
      while (row.length && row[row.length - 1] === '') row.pop();
      out.push(row);
    }
    while (out.length && !out[out.length - 1].length) out.pop();
    return out;
  }
  function shiftCache(t, from, d) {
    const nc = {};
    for (const [k, v] of Object.entries(t.cache)) { const [r, c] = k.split(',').map(Number); if (r >= from && d < 0 && r < from - d) continue; nc[(r >= from ? r + d : r) + ',' + c] = v; }
    t.cache = nc;
  }
  function applyRequest(q) {
    if (q.addSheet) { const title = q.addSheet.properties.title; book.tabs[title] = { id: nextId++, cols: 26, rows: [], cache: {} }; return; }
    const findById = id => Object.values(book.tabs).find(t => t.id === id);
    if (q.insertDimension) {
      const { sheetId, startIndex: s, endIndex: e } = q.insertDimension.range, t = findById(sheetId), n = e - s;
      t.rows.forEach((row, i) => row.forEach((v, c) => { if (typeof v === 'string' && v.startsWith('=')) row[c] = shiftRefs(v, s, n); }));
      t.rows.splice(s, 0, ...Array.from({ length: n }, () => []));
      shiftCache(t, s, n); return;
    }
    if (q.deleteDimension) {
      const { sheetId, startIndex: s, endIndex: e } = q.deleteDimension.range, t = findById(sheetId), n = e - s;
      t.rows.splice(s, n);
      t.rows.forEach(row => row.forEach((v, c) => { if (typeof v === 'string' && v.startsWith('=')) row[c] = shiftRefs(v, e, -n); }));
      shiftCache(t, s, -n); return;
    }
    if (q.copyPaste) {
      const { source: S, destination: D, pasteType } = q.copyPaste, t = findById(S.sheetId);
      if (pasteType === 'PASTE_FORMAT') return;
      const d = D.startRowIndex - S.startRowIndex;
      for (let c = S.startColumnIndex; c < S.endColumnIndex; c++) {
        const v = get(t, S.startRowIndex, c);
        if (v === undefined) continue;
        set(t, D.startRowIndex, c, typeof v === 'string' && v.startsWith('=') ? v.replace(/([A-Z]+)(\d+)/g, (a, cc, r) => cc + (+r + d)) : v);
      }
      return;
    }
    throw new Error('mock: unsupported request ' + Object.keys(q)[0]);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const body = await new Promise(r => { const bufs = []; req.on('data', c => bufs.push(c)); req.on('end', () => { const b = Buffer.concat(bufs).toString('utf8'); r(b ? JSON.parse(b) : {}); }); });   // รวม Buffer ก่อนแปลง ไม่ให้อักษรไทยขาดกลางไบต์
    const ok = j => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    try {
      if (req.headers.authorization !== 'Bearer mock-token') { res.writeHead(401); return res.end('{"error":{"message":"no auth"}}'); }
      const path = url.pathname.replace(/^\/v4\/spreadsheets\/[^/:]+/, '');
      log.push(req.method + ' ' + path + (body.requests ? ' ' + body.requests.map(r => Object.keys(r)[0]).join(',') : ''));
      if (req.method === 'GET' && path === '') return ok({ sheets: Object.entries(book.tabs).map(([title, t]) => ({ properties: { sheetId: t.id, title, gridProperties: { rowCount: 1000, columnCount: t.cols } } })) });
      if (req.method === 'GET' && path === '/values:batchGet') {
        const render = url.searchParams.get('valueRenderOption');
        return ok({ valueRanges: url.searchParams.getAll('ranges').map(r => ({ range: r, values: readRange(r, render) })) });
      }
      if (path === ':batchUpdate') { body.requests.forEach(applyRequest); return ok({ replies: [] }); }
      if (path === '/values:batchUpdate') {
        for (const d of body.data) {
          const { tab: name, r1, c1 } = parseRange(d.range), t = tab(name);
          d.values.forEach((row, i) => row.forEach((v, j) => set(t, r1 + i, c1 + j, body.valueInputOption === 'RAW' && typeof v === 'string' && v.startsWith('=') ? "'" + v : v)));
        }
        return ok({});
      }
      if (path === '/values:batchClear') {
        for (const r of body.ranges) { const { tab: name, r1, r2, c1, c2 } = parseRange(r), t = tab(name);
          for (let i = r1; i < Math.min(t.rows.length, r2 + 1); i++) for (let c = c1; c <= c2; c++) if (t.rows[i]) t.rows[i][c] = ''; }
        return ok({});
      }
      res.writeHead(404); res.end('{"error":{"message":"mock: not found ' + path + '"}}');
    } catch (e) { res.writeHead(e.status || 500); res.end(JSON.stringify({ error: { message: e.message } })); }
  });
  return { server, book, log };
}
