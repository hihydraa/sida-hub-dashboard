/* Local dev server: serves index.html + /api/* against a mock Google Sheet built from the
   data embedded in index.html. Usage: npm run dev  → http://localhost:3000
   Set USE_REAL_SHEET=1 (with GOOGLE_* env vars) to hit the real sheet instead of the mock. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMock } from './mock-sheets.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildFixture() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const D = JSON.parse(/const DATA=(\{.*?\});\n/.exec(html)[1]);
  const serial = iso => { const [y, m, d] = iso.split('-').map(Number); return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5); };
  const rows = [['รหัส', 'งาน', 'ผู้รับผิดชอบ', 'งบประมาณ', 'ลำดับก่อนหน้า', 'เริ่ม', 'วัน', 'สิ้นสุด', '% คืบหน้า', 'Critical', 'รายละเอียด', 'หมายเหตุ / เหตุผล', 46293, '=M1+7']];
  const cache = {}, rowOf = {};
  for (const g of D.groups) {
    const tasks = D.tasks.filter(t => t.pkg === g.id);
    const h = rows.length, a = h + 2, b = h + 1 + tasks.length, R = h + 1;
    rows.push([g.id, g.name, '', '', '', `=MIN(F${a}:F${b})`, `=H${R}-F${R}+1`, `=MAX(H${a}:H${b})`, `=SUMPRODUCT(G${a}:G${b},I${a}:I${b})/SUM(G${a}:G${b})`]);
    for (const t of tasks) {
      const r = rows.length; rowOf[t.id] = r;
      let F = t.fix ? serial(t.fix) : `=MAX(H${(rowOf[(t.pred.match(/^[A-Z]+\d+(-\d+)?/) || [])[0]] ?? h) + 1}+1+0)`;
      if (t.id === 'D2') F = serial(t.fix) + 198327;           // ปี พ.ศ. ที่พิมพ์ลงเซลล์ (เหมือนชีทจริง)
      rows.push([t.id, t.name, t.owner, '', t.refPred || '–', F, t.dur, `=F${r + 1}+G${r + 1}-1`, t.pct / 100, t.crit ? 'Y' : '', t.detail, t.note, '', '=IF(M1>0,"",)']);
    }
  }
  const two = [];
  for (const g of D.groups) {
    const items = D.two.filter(x => D.tasks.find(t => t.id === x.task)?.pkg === g.id);
    if (!items.length) continue;
    two.push(two.length ? [g.id, g.name] : [g.id, g.name, '', 'งบประมาณ', 'สถานะปัจจุบัน', 'งานก่อนหน้า', 'เป้าหมาย']);
    items.forEach(x => two.push([x.task, x.name, x.owner, D.tasks.find(t => t.id === x.task)?.budget || '', x.status, x.prev, x.goal]));
  }
  const LOGH = ['requestId', 'revision', 'week', 'taskId', 'goal', 'planned', 'actual', 'output', 'blocker', 'decision', 'nextAction', 'nextDue', 'evidence', 'approved', 'updatedAt', 'updatedBy'];
  const logRows = [LOGH, ...D.log.map((l, i) => ['req-' + i, 1, l.week, l.task, l.goal, l.planned, l.actual, l.output, l.blocker, l.decision, l.next, l.due, l.link, 'FALSE', '2026-12-02 16:26:44', 'kccorp003@gmail.com'])];
  const settings = [['key', 'value', 'note'], ['projectName', 'SIDA HUB', 'ชื่อโครงการ'], ['totalBudget', '', ''], ['vatPercent', '', ''], ['advancePercent', '', ''], ['retentionPercent', '', ''], ['revision', 0, 'ห้ามแก้เอง']];
  const control = [['taskId', 'package', 'weight', 'budget', 'budgetBasis'], ...D.tasks.map(t => [t.id, D.groups.find(g => g.id === t.pkg).name])];
  let id = 1;
  const T = (rows, cols = 26, c = {}) => ({ id: id++, cols, rows, cache: c });
  return { tabs: {
    HUB_Weekly_Log: T(logRows), HUB_Project_Settings: T(settings), HUB_Task_Control: T(control), HUB_Cashflow: T([['date', 'kind', 'taskId', 'amount', 'basis', 'reference', 'note']]),
    HUB_Users: T([['email', 'role', 'taskIds', 'active'], ['kccorp003@gmail.com', 'admin', '*', 'TRUE']]), Gantt: T(rows, 44, cache), '2 Week Target': T(two, 7)
  } };
}

export async function start({ port = 3000, mockPort = 9100 } = {}) {
  let mock = null;
  if (!process.env.USE_REAL_SHEET) {
    mock = createMock(buildFixture());
    await new Promise(r => mock.server.listen(mockPort, r));
    process.env.SHEETS_API_BASE = 'http://localhost:' + mockPort;
    process.env.SHEETS_MOCK_TOKEN = 'mock-token';
  }
  const api = {
    data: (await import(pathToFileURL(path.join(ROOT, 'api/data.js')))).default,
    save: (await import(pathToFileURL(path.join(ROOT, 'api/save.js')))).default
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/data') return api.data(req, res);
    if (u.pathname === '/api/save') return api.save(req, res);
    if (u.pathname === '/__mock' && mock) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ book: mock.book, log: mock.log })); }
    const f = path.join(ROOT, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => server.listen(port, r));
  return { server, mock, url: 'http://localhost:' + port, close: () => { server.close(); mock?.server.close(); } };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().then(s => console.log(`Dashboard: ${s.url}  (${s.mock ? 'mock sheet' : 'REAL Google Sheet'})`));
}
