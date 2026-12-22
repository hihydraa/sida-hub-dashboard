/* Thin Google Sheets REST client + helpers shared by /api/data and /api/save. */
import { JWT } from 'google-auth-library';

export const SHEET_ID = process.env.SHEET_ID || '1YfD_HAigONBR2cI8IsxSRkr_mzJJ9wSCM2ow0wHLJ08';
const BASE = (process.env.SHEETS_API_BASE || 'https://sheets.googleapis.com') + '/v4/spreadsheets/';

/* ชื่อแท็บในชีท */
export const TAB = {
  gantt: 'Gantt',
  two: '2 Week Target',
  log: 'HUB_Weekly_Log',
  settings: 'HUB_Project_Settings',
  control: 'HUB_Task_Control',
  payments: 'HUB_Payments',   // สร้างอัตโนมัติถ้ายังไม่มี
  appState: 'HUB_App_State',  // สร้างอัตโนมัติถ้ายังไม่มี
  meetings: 'HUB_Meetings'    // บันทึกการประชุม — 1 แถวต่อ 1 ครั้ง (สร้างอัตโนมัติถ้ายังไม่มี)
};
/* คอลัมน์ชีท Gantt (index เริ่ม 0) */
export const G = { id: 0, name: 1, owner: 2, budget: 3, refPred: 4, start: 5, dur: 6, end: 7, pct: 8, crit: 9, detail: 10, note: 11 };
export const CONTROL_HEAD = ['taskId', 'package', 'weight', 'budget', 'budgetBasis', 'cpmPred', 'longLead', 'fixStart'];
export const LOG_HEAD = ['requestId', 'revision', 'week', 'taskId', 'goal', 'planned', 'actual', 'output', 'blocker', 'decision', 'nextAction', 'nextDue', 'evidence', 'approved', 'updatedAt', 'updatedBy'];
/* บันทึกการประชุมเก็บเป็น JSON ต่อแถว; เซลล์รับได้ ≤ 50,000 ตัวอักษร จึงแบ่งเป็นหลายคอลัมน์ */
export const MEET_CHUNKS = 6, MEET_CHUNK_LEN = 45000;
export const MEET_HEAD = ['id', 'no', 'date', 'updatedAt', ...Array.from({ length: MEET_CHUNKS }, (_, i) => 'json' + (i + 1))];
export function splitJson(text) {
  const out = []; let i = 0;
  while (i < text.length) {
    let e = Math.min(i + MEET_CHUNK_LEN, text.length);
    if (e < text.length) { const c = text.charCodeAt(e - 1); if (c >= 0xD800 && c <= 0xDBFF) e--; }   // ไม่ตัดกลางอักษร surrogate
    out.push(text.slice(i, e)); i = e;
  }
  return out;
}
export const PAY_HEAD = ['uid', 'doc', 'type', 'pkg', 'no', 'month', 'value', 'advPct', 'retPct', 'vat', 'status'];

let jwt;
async function token() {
  if (process.env.SHEETS_MOCK_TOKEN) return process.env.SHEETS_MOCK_TOKEN;
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = (process.env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!email || !key) throw httpError(500, 'ยังไม่ได้ตั้งค่า GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_PRIVATE_KEY ใน Vercel');
  jwt ||= new JWT({ email, key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const { token: t } = await jwt.getAccessToken();
  return t;
}
export function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

async function call(path, { method = 'GET', body } = {}) {
  const res = await fetch(BASE + SHEET_ID + path, {
    method,
    headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const txt = await res.text();
  const json = txt ? JSON.parse(txt) : {};
  if (!res.ok) {
    const msg = json?.error?.message || txt;
    if (res.status === 403) throw httpError(403, 'Service Account ไม่มีสิทธิ์แก้ไขชีท — แชร์ชีทให้อีเมล Service Account เป็น Editor (' + msg + ')');
    if (res.status === 404) throw httpError(404, 'ไม่พบชีท ตรวจสอบ SHEET_ID (' + msg + ')');
    throw httpError(res.status, 'Google Sheets API: ' + msg);
  }
  return json;
}

const q = s => "'" + s.replace(/'/g, "''") + "'";
export const rangeOf = (tab, a1 = 'A:Z') => q(tab) + '!' + a1;
export const colLetter = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = (i - m - 1) / 26; } return s; };
export const cell = (tab, row, col) => rangeOf(tab, colLetter(col) + (row + 1)); // row/col 0-based

export async function meta() {
  const j = await call('?fields=sheets.properties(sheetId,title,gridProperties.rowCount,gridProperties.columnCount)');
  return Object.fromEntries((j.sheets || []).map(s => [s.properties.title, s.properties]));
}
/* อ่านหลายแท็บพร้อมกัน; render = 'FORMULA' (เห็นสูตร) หรือ 'UNFORMATTED_VALUE' */
export async function getValues(ranges, render = 'UNFORMATTED_VALUE') {
  if (!ranges.length) return [];
  const p = new URLSearchParams({ valueRenderOption: render, dateTimeRenderOption: 'SERIAL_NUMBER', majorDimension: 'ROWS' });
  ranges.forEach(r => p.append('ranges', r));
  const j = await call('/values:batchGet?' + p.toString());
  return (j.valueRanges || []).map(v => v.values || []);
}
export async function batchUpdate(requests) {
  if (!requests.length) return {};
  return call(':batchUpdate', { method: 'POST', body: { requests } });
}
export async function writeValues(data, input = 'RAW') {
  if (!data.length) return {};
  return call('/values:batchUpdate', { method: 'POST', body: { valueInputOption: input, data } });
}
export async function clearValues(ranges) {
  if (!ranges.length) return {};
  return call('/values:batchClear', { method: 'POST', body: { ranges } });
}
/* สร้างแท็บที่ยังไม่มี พร้อมหัวตาราง */
export async function ensureTabs(m, specs) {
  const missing = specs.filter(s => !m[s.title]);
  if (!missing.length) return m;
  await batchUpdate(missing.map(s => ({ addSheet: { properties: { title: s.title, gridProperties: { frozenRowCount: 1 } } } })));
  await writeValues(missing.map(s => ({ range: rangeOf(s.title, 'A1'), values: [s.head] })));
  return meta();
}

/* ---------- แปลงค่า ---------- */
const EPOCH = Date.UTC(1899, 11, 30);
export function serialToIso(v) {
  if (typeof v !== 'number' || !isFinite(v) || v <= 0) return '';
  const d = new Date(EPOCH + Math.round(v) * 864e5);
  let y = d.getUTCFullYear();
  if (y > 2400) y -= 543;                     // ปี พ.ศ. ที่พิมพ์ลงเซลล์
  return `${y}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
export function isoToSerial(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  return Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - EPOCH) / 864e5);
}
export const isFormula = v => typeof v === 'string' && v.startsWith('=');
export const str = v => (v == null ? '' : String(v)).trim();
export const num = v => { if (typeof v === 'number') return v; const n = Number(String(v ?? '').replace(/[,%฿\s]/g, '')); return isFinite(n) ? n : 0; };
export const isGroupId = v => /^[A-Za-z]{1,3}$/.test(str(v));
export const truthy = v => { const s = str(v).toUpperCase(); return !!s && !['FALSE', 'N', 'NO', '0', '-', '–'].includes(s); };
export const pctFromCell = v => { const n = num(v); return n > 1.0001 ? n : Math.round(n * 10000) / 100; };

export async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  const chunks = []; for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
export function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
