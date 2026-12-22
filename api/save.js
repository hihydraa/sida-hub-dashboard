/* POST /api/save — รับ "เฉพาะส่วนที่เปลี่ยน" จาก Dashboard แล้วเขียนลง Google Sheet
   - ชีท Gantt: เขียนเฉพาะช่องที่ไม่ใช่สูตร; เพิ่ม/ลบแถวพร้อมแก้สูตรสรุปของกลุ่ม
   - HUB_Task_Control, 2 Week Target, HUB_Weekly_Log: upsert ตามรหัส
   - HUB_Project_Settings, HUB_App_State: key/value
   - HUB_Payments: เขียนทั้งตาราง (แท็บของแอปเอง)
   - HUB_Meetings: upsert ตามรหัสการประชุม (JSON ต่อแถว) */
import {
  TAB, G, CONTROL_HEAD, LOG_HEAD, PAY_HEAD, MEET_HEAD, MEET_CHUNKS, MEET_CHUNK_LEN, splitJson, meta, ensureTabs, getValues, batchUpdate, writeValues, clearValues,
  rangeOf, cell, colLetter, isoToSerial, isFormula, str, isGroupId, readJsonBody, send, httpError
} from './_lib/sheets.js';

/* ---------- ตัวช่วยแก้โครงสร้างแถวแบบติดตาม index เอง ---------- */
class Grid {
  constructor(title, props, rows) {
    this.title = title; this.sheetId = props.sheetId; this.cols = Math.max(props.gridProperties?.columnCount || 26, 12);
    this.rows = rows.map(r => ({ v: r, isNew: false }));
    this.req = []; this.changed = false;
  }
  idOf(i) { return str(this.rows[i]?.v?.[0]); }
  find(id) { return this.rows.findIndex((r, i) => i > 0 && this.idOf(i) === id); }
  remove(i) {
    this.req.push({ deleteDimension: { range: { sheetId: this.sheetId, dimension: 'ROWS', startIndex: i, endIndex: i + 1 } } });
    this.rows.splice(i, 1); this.changed = true;
  }
  /* แทรกแถวที่ idx แล้วคัดลอกสูตร/รูปแบบจากแถว src */
  insert(idx, src, pasteType = 'PASTE_NORMAL') {
    this.req.push({ insertDimension: { range: { sheetId: this.sheetId, dimension: 'ROWS', startIndex: idx, endIndex: idx + 1 }, inheritFromBefore: idx > 0 } });
    const s = src >= idx ? src + 1 : src;
    if (src != null && src >= 0 && s < this.rows.length + 1) {
      this.req.push({ copyPaste: {
        source: { sheetId: this.sheetId, startRowIndex: s, endRowIndex: s + 1, startColumnIndex: 0, endColumnIndex: this.cols },
        destination: { sheetId: this.sheetId, startRowIndex: idx, endRowIndex: idx + 1, startColumnIndex: 0, endColumnIndex: this.cols },
        pasteType } });
    }
    const copy = src != null && src >= 0 && pasteType === 'PASTE_NORMAL' ? [...(this.rows[src]?.v || [])] : [];
    this.rows.splice(idx, 0, { v: copy, isNew: true }); this.changed = true;
    return idx;
  }
  /* ช่วงของกลุ่ม: แถวหัวกลุ่ม + แถวงานถัดไปจนถึงหัวกลุ่มถัดไป */
  groupSpan(gid) {
    const h = this.rows.findIndex((r, i) => i > 0 && isGroupId(this.idOf(i)) && this.idOf(i) === gid);
    if (h < 0) return null;
    let last = h;
    for (let i = h + 1; i < this.rows.length; i++) { const id = this.idOf(i); if (isGroupId(id)) break; if (id) last = i; }
    return { h, last };
  }
  lastDataRow() { for (let i = this.rows.length - 1; i >= 0; i--) if (this.rows[i].v.some(x => str(x))) return i; return 0; }
  firstHeaderRow() { return this.rows.findIndex((r, i) => i > 0 && isGroupId(this.idOf(i))); }
  firstItemRow() { return this.rows.findIndex((r, i) => i > 0 && this.idOf(i) && !isGroupId(this.idOf(i))); }
  async flush() { if (this.req.length) await batchUpdate(this.req); this.req = []; }
}

const putCell = (out, tab, row, col, value) => out.push({ range: cell(tab, row, col), values: [[value]] });

/* ---------- Gantt ---------- */
async function syncGantt(p, m, ctx) {
  const tasks = p.tasks || {}, groups = p.groups || {};
  const up = tasks.upsert || [], rm = tasks.remove || [], gUp = groups.upsert || [], gRm = groups.remove || [];
  if (!up.length && !rm.length && !gUp.length && !gRm.length) return;
  const [rows] = await getValues([rangeOf(TAB.gantt, 'A:' + colLetter(Math.max(11, (m[TAB.gantt].gridProperties?.columnCount || 12) - 1)))], 'FORMULA');
  const g = new Grid(TAB.gantt, m[TAB.gantt], rows);

  // 1) ลบแถวงาน (และหัวกลุ่มที่ว่าง) จากล่างขึ้นบน
  const del = [...rm.map(id => g.find(id)), ...gRm.map(id => g.groupSpan(id)).filter(s => s && s.last === s.h).map(s => s.h)]
    .filter(i => i > 0).sort((a, b) => b - a);
  [...new Set(del)].forEach(i => g.remove(i));

  // 2) กลุ่มใหม่ → ต่อท้ายชีท โดยคัดลอกรูปแบบจากหัวกลุ่มแรก
  const vals = [], fx = [];
  for (const gr of gUp) {
    let s = g.groupSpan(gr.id);
    if (!s) {
      const at = g.lastDataRow() + 1, fh = g.firstHeaderRow();
      g.insert(at, fh, 'PASTE_FORMAT'); g.rows[at].v = [gr.id, gr.name];
      putCell(vals, TAB.gantt, at, G.id, gr.id);
    }
  }
  // 3) งานใหม่ → แทรกท้ายกลุ่มของตัวเอง
  for (const t of up.filter(t => t.isNew && g.find(t.id) < 0)) {
    const s = g.groupSpan(t.pkg);
    if (!s) throw httpError(400, `ไม่พบกลุ่ม ${t.pkg} ในชีท Gantt`);
    const src = s.last > s.h ? s.last : g.firstItemRow();
    const at = g.insert(s.last + 1, src, 'PASTE_NORMAL');
    g.rows[at].v[G.id] = t.id;
  }
  await g.flush();

  // 4) แก้สูตรสรุปของหัวกลุ่มเมื่อโครงสร้างเปลี่ยน
  if (g.changed) {
    for (let i = 1; i < g.rows.length; i++) {
      const id = g.idOf(i); if (!isGroupId(id)) continue;
      const s = g.groupSpan(id); const R = i + 1, a = s.h + 2, b = s.last + 1;
      if (s.last === s.h) continue;
      const cur = g.rows[i].v;
      const want = { [G.start]: `=MIN(F${a}:F${b})`, [G.dur]: `=H${R}-F${R}+1`, [G.end]: `=MAX(H${a}:H${b})`, [G.pct]: `=SUMPRODUCT(G${a}:G${b},I${a}:I${b})/SUM(G${a}:G${b})` };
      for (const [c, f] of Object.entries(want)) if (g.rows[i].isNew || isFormula(cur[c]) || !str(cur[c])) if (cur[c] !== f) putCell(fx, TAB.gantt, i, +c, f);
    }
  }

  // 5) ชื่อกลุ่ม
  for (const gr of gUp) { const s = g.groupSpan(gr.id); if (s && str(g.rows[s.h].v[G.name]) !== gr.name) putCell(vals, TAB.gantt, s.h, G.name, gr.name); }

  // 6) ค่าของงาน — ข้ามช่องที่เป็นสูตร ยกเว้นแถวใหม่
  for (const t of up) {
    const i = g.find(t.id); if (i < 0) continue;
    const row = g.rows[i], f = t.fields || {}, fresh = row.isNew;
    const w = (col, value, allowOverFormula = false) => {
      if (!fresh && !allowOverFormula && isFormula(row.v[col])) return false;
      putCell(vals, TAB.gantt, i, col, value); return true;
    };
    if (fresh) putCell(vals, TAB.gantt, i, G.id, t.id);
    if ('name' in f || fresh) w(G.name, f.name ?? '');
    if ('owner' in f || fresh) w(G.owner, f.owner ?? '');
    if ('budget' in f || fresh) w(G.budget, Number(f.budget) ? Number(f.budget) : '');
    if ('refPred' in f || fresh) w(G.refPred, f.refPred || '–');
    if ('dur' in f || fresh) w(G.dur, Math.max(1, Math.round(Number(f.dur)) || 1));
    if ('pct' in f || fresh) w(G.pct, Math.round(Number(f.pct || 0) * 100) / 10000);
    if ('crit' in f || fresh) w(G.crit, f.crit ? 'Y' : '');
    if ('detail' in f || fresh) w(G.detail, f.detail ?? '');
    if ('note' in f || fresh) w(G.note, f.note ?? '');
    if ('fix' in f || 'start' in f || fresh) {
      const iso = f.fix || f.start || '';
      if (fresh || !isFormula(row.v[G.start])) { if (iso) w(G.start, isoToSerial(iso), true); ctx.fixToControl.delete(t.id); }
      else ctx.fixToControl.set(t.id, f.fix || '');          // วันเริ่มเป็นสูตร → เก็บวันกำหนดเองไว้ใน Task_Control
    }
    if (fresh) putCell(fx, TAB.gantt, i, G.end, `=F${i + 1}+G${i + 1}-1`);
  }
  await writeValues(vals, 'RAW');
  await writeValues(fx, 'USER_ENTERED');
  ctx.summary.push(`Gantt: ${up.length} งานแก้ไข, ${rm.length} ลบ`);
}

/* ---------- HUB_Task_Control ---------- */
async function syncControl(p, m, ctx) {
  const up = p.tasks?.upsert || [], rm = p.tasks?.remove || [];
  const touch = up.filter(t => t.isNew || ['pkg', 'pkgName', 'pred', 'longLead', 'fix'].some(k => k in (t.fields || {})));
  if (!touch.length && !rm.length && !ctx.fixToControl.size) return;
  const [rows] = await getValues([rangeOf(TAB.control, 'A:Z')], 'FORMULA');
  const g = new Grid(TAB.control, m[TAB.control], rows.length ? rows : [CONTROL_HEAD]);
  const head = (g.rows[0].v || []).map(str), vals = [];
  CONTROL_HEAD.forEach(h => { if (!head.includes(h)) { head.push(h); putCell(vals, TAB.control, 0, head.length - 1, h); } });
  const col = h => head.indexOf(h);
  rm.map(id => g.find(id)).filter(i => i > 0).sort((a, b) => b - a).forEach(i => g.remove(i));
  await g.flush();
  let end = g.lastDataRow() + 1;
  for (const t of touch) {
    let i = g.find(t.id);
    if (i < 0) { i = end++; g.rows[i] = { v: [t.id] }; putCell(vals, TAB.control, i, col('taskId'), t.id); }
    const f = t.fields || {};
    if ('pkgName' in f || t.isNew) putCell(vals, TAB.control, i, col('package'), f.pkgName || '');
    if ('pred' in f || t.isNew) putCell(vals, TAB.control, i, col('cpmPred'), f.pred || '-');
    if ('longLead' in f || t.isNew) putCell(vals, TAB.control, i, col('longLead'), f.longLead ? 'TRUE' : 'FALSE');
  }
  for (const [id, fix] of ctx.fixToControl) {
    let i = g.find(id);
    if (i < 0) { i = end++; g.rows[i] = { v: [id] }; putCell(vals, TAB.control, i, col('taskId'), id); }
    putCell(vals, TAB.control, i, col('fixStart'), fix || '');
  }
  await writeValues(vals, 'RAW');
}

/* ---------- 2 Week Target ---------- */
async function syncTwo(p, m, ctx) {
  const up = p.two?.upsert || [], rm = p.two?.remove || [];
  if (!up.length && !rm.length) return;
  const [rows] = await getValues([rangeOf(TAB.two, 'A:G')], 'FORMULA');
  const g = new Grid(TAB.two, m[TAB.two], rows);
  g.find = id => g.rows.findIndex((r, i) => g.idOf(i) === id && !isGroupId(id));
  rm.map(id => g.find(id)).filter(i => i >= 0).sort((a, b) => b - a).forEach(i => g.remove(i));
  const vals = [];
  for (const x of up.filter(x => g.find(x.task) < 0)) {
    let s = g.groupSpan(x.pkg);
    if (!s && x.pkg) { const at = g.lastDataRow() + 1; g.insert(at, g.firstHeaderRow(), 'PASTE_FORMAT'); g.rows[at].v = [x.pkg, x.pkgName || '']; putCell(vals, TAB.two, at, 0, x.pkg); putCell(vals, TAB.two, at, 1, x.pkgName || ''); s = g.groupSpan(x.pkg); }
    const at = s ? s.last + 1 : g.lastDataRow() + 1;
    const src = s && s.last > s.h ? s.last : g.firstItemRow();
    g.insert(at, src, 'PASTE_FORMAT'); g.rows[at].v = [x.task];
  }
  await g.flush();
  for (const x of up) {
    const i = g.find(x.task); if (i < 0) continue;
    [[0, x.task], [1, x.name], [2, x.owner], [4, x.status], [5, x.prev], [6, x.goal]].forEach(([c, v]) => putCell(vals, TAB.two, i, c, v ?? ''));
  }
  await writeValues(vals, 'RAW');
  ctx.summary.push(`2 Week Target: ${up.length} แก้ไข, ${rm.length} ลบ`);
}

/* งบที่แก้บนเว็บ → อัปเดตคอลัมน์ "งบประมาณ" ใน 2 Week Target ด้วย (ถ้างานนั้นมีแถวอยู่) */
async function syncTwoBudget(p, m) {
  const up = (p.tasks?.upsert || []).filter(t => 'budget' in (t.fields || {}));
  if (!up.length || !m[TAB.two]) return;
  const [rows] = await getValues([rangeOf(TAB.two, 'A:D')], 'FORMULA');
  const vals = [];
  for (const t of up) {
    const i = rows.findIndex(r => str(r?.[0]) === t.id);
    if (i >= 0 && !isFormula(rows[i][3])) putCell(vals, TAB.two, i, 3, Number(t.fields.budget) || '');
  }
  await writeValues(vals, 'RAW');
}

/* ---------- HUB_Weekly_Log ---------- */
async function syncLog(p, m, ctx) {
  const up = p.log?.upsert || [], rm = p.log?.remove || [];
  if (!up.length && !rm.length) return;
  const [rows] = await getValues([rangeOf(TAB.log, 'A:Z')], 'FORMULA');
  const g = new Grid(TAB.log, m[TAB.log], rows.length ? rows : [LOG_HEAD]);
  const head = g.rows[0].v.map(str), col = h => head.indexOf(h), vals = [];
  LOG_HEAD.forEach(h => { if (!head.includes(h)) { head.push(h); putCell(vals, TAB.log, 0, head.length - 1, h); } });
  rm.map(id => g.find(id)).filter(i => i > 0).sort((a, b) => b - a).forEach(i => g.remove(i));
  await g.flush();
  let end = g.lastDataRow() + 1;
  const now = new Date(Date.now() + 7 * 36e5).toISOString().replace('T', ' ').slice(0, 19); // เวลาไทย
  for (const x of up) {
    let i = g.find(x.rid), rev = 1;
    if (i < 0) { i = end++; g.rows[i] = { v: [] }; putCell(vals, TAB.log, i, col('approved'), 'FALSE'); }
    else rev = (Number(g.rows[i].v[col('revision')]) || 1) + 1;
    const map = { requestId: x.rid, revision: rev, week: x.week, taskId: x.task, goal: x.goal, planned: Number(x.planned) || 0, actual: Number(x.actual) || 0,
      output: x.output, blocker: x.blocker, decision: x.decision, nextAction: x.next, nextDue: x.due, evidence: x.link, updatedAt: now, updatedBy: ctx.user };
    for (const [k, v] of Object.entries(map)) putCell(vals, TAB.log, i, col(k), v ?? '');
  }
  await writeValues(vals, 'RAW');
  ctx.summary.push(`Weekly Log: ${up.length} แก้ไข, ${rm.length} ลบ`);
}

/* ---------- key/value: Settings, App State ---------- */
async function syncKeyValue(tab, m, obj, extra = {}) {
  const entries = Object.entries(obj || {});
  const [rows] = await getValues([rangeOf(tab, 'A:C')], 'FORMULA');
  const vals = [], idx = new Map(rows.map((r, i) => [str(r[0]), i]));
  let end = Math.max(rows.length, 1);
  if (!rows.length) putCell(vals, tab, 0, 0, 'key'), putCell(vals, tab, 0, 1, 'value'), putCell(vals, tab, 0, 2, 'note');
  for (const [k, v] of entries) {
    let i = idx.get(k); if (i == null) { i = end++; idx.set(k, i); putCell(vals, tab, i, 0, k); }
    putCell(vals, tab, i, 1, typeof v === 'string' || typeof v === 'number' ? v : JSON.stringify(v));
  }
  if (extra.bumpRevision) {
    let i = idx.get('revision'); const cur = i == null ? 0 : Number(rows[i]?.[1]) || 0;
    if (i == null) { i = end++; putCell(vals, tab, i, 0, 'revision'); }
    putCell(vals, tab, i, 1, cur + 1); extra.out.revision = cur + 1;
  }
  await writeValues(vals, 'RAW');
}
const SETTING_KEYS = { name: 'projectName', total: 'totalBudget', vat: 'vatPercent', adv: 'advancePercent', ret: 'retentionPercent' };

/* ---------- HUB_Payments ---------- */
async function syncPayments(list) {
  if (!Array.isArray(list)) return;
  await clearValues([rangeOf(TAB.payments, 'A2:K')]);
  await writeValues([{ range: rangeOf(TAB.payments, 'A1'), values: [PAY_HEAD, ...list.map(x => PAY_HEAD.map(h => x[h] ?? ''))] }], 'RAW');
}

/* ---------- HUB_Meetings (1 แถว = 1 ครั้ง, JSON ทั้งก้อนแบ่งเป็นคอลัมน์ json1..jsonN) ---------- */
async function syncMeetings(p, m, ctx) {
  const up = p.meetings?.upsert || [], rm = p.meetings?.remove || [];
  if (!up.length && !rm.length) return;
  const [rows] = await getValues([rangeOf(TAB.meetings, 'A:Z')], 'FORMULA');
  const g = new Grid(TAB.meetings, m[TAB.meetings], rows.length ? rows : [MEET_HEAD]);
  rm.map(id => g.find(id)).filter(i => i > 0).sort((a, b) => b - a).forEach(i => g.remove(i));
  await g.flush();
  const vals = [];
  let end = g.lastDataRow() + 1;
  const now = new Date(Date.now() + 7 * 36e5).toISOString().replace('T', ' ').slice(0, 19); // เวลาไทย
  for (const x of up) {
    const id = str(x?.id); if (!id) continue;
    const parts = splitJson(JSON.stringify(x));
    if (parts.length > MEET_CHUNKS) throw httpError(413, `บันทึกประชุมครั้งที่ ${x.no} ใหญ่เกินไป (เกิน ${MEET_CHUNKS * MEET_CHUNK_LEN} ตัวอักษร) — ลดข้อความหรือแยกเป็นอีกครั้ง`);
    let i = g.find(id);
    if (i < 0) { i = end++; g.rows[i] = { v: [id] }; }
    const row = [id, Number(x.no) || '', str(x.date), now, ...Array.from({ length: MEET_CHUNKS }, (_, k) => parts[k] ?? '')];
    row.forEach((v, c) => putCell(vals, TAB.meetings, i, c, v));
  }
  await writeValues(vals, 'RAW');
  ctx.summary.push(`Meetings: ${up.length} แก้ไข, ${rm.length} ลบ`);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  try {
    const p = await readJsonBody(req);
    const key = process.env.EDIT_KEY;
    if (key && req.headers['x-edit-key'] !== key) throw httpError(401, 'ต้องใส่รหัสแก้ไข (EDIT_KEY) ก่อนบันทึก');
    let m = await meta();
    if (!m[TAB.gantt]) throw httpError(400, 'ไม่พบแท็บ Gantt ในชีท');
    m = await ensureTabs(m, [
      { title: TAB.control, head: CONTROL_HEAD }, { title: TAB.log, head: LOG_HEAD }, { title: TAB.settings, head: ['key', 'value', 'note'] },
      { title: TAB.appState, head: ['key', 'value', 'note'] }, { title: TAB.payments, head: PAY_HEAD }, { title: TAB.meetings, head: MEET_HEAD }
    ]);
    const ctx = { summary: [], fixToControl: new Map(), user: str(p.user) || 'dashboard' };
    await syncGantt(p, m, ctx);
    await syncControl(p, m, ctx);
    if (m[TAB.two]) { await syncTwo(p, m, ctx); await syncTwoBudget(p, m); }
    await syncLog(p, m, ctx);
    await syncMeetings(p, m, ctx);
    const out = {};
    const settings = Object.fromEntries(Object.entries(p.settings || {}).map(([k, v]) => [SETTING_KEYS[k] || k, v]));
    await syncKeyValue(TAB.settings, m, settings, { bumpRevision: true, out });
    if (p.appState && Object.keys(p.appState).length) await syncKeyValue(TAB.appState, m, p.appState);
    await syncPayments(p.payments);
    send(res, 200, { ok: true, revision: out.revision, summary: ctx.summary, savedAt: new Date().toISOString() });
  } catch (e) {
    console.error(e);
    send(res, e.status || 500, { error: e.message });
  }
}
