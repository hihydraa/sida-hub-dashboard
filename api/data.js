/* GET /api/data — อ่านข้อมูลทั้งหมดจาก Google Sheet ส่งให้ Dashboard */
import { TAB, G, MEET_CHUNKS, meta, getValues, rangeOf, serialToIso, isFormula, str, num, isGroupId, truthy, pctFromCell, send } from './_lib/sheets.js';

export async function readAll() {
  const m = await meta();
  const has = t => !!m[t];
  const tabs = [TAB.gantt, TAB.two, TAB.log, TAB.settings, TAB.control, TAB.payments, TAB.appState, TAB.meetings].filter(has);
  const [vals, fx] = await Promise.all([
    getValues(tabs.map(t => rangeOf(t, 'A:Z'))),
    getValues([rangeOf(TAB.gantt, 'A:L')], 'FORMULA')
  ]);
  const V = Object.fromEntries(tabs.map((t, i) => [t, vals[i]]));
  const F = fx[0] || [];

  /* ---- Gantt ---- */
  const groups = [], tasks = [];
  let cur = null;
  (V[TAB.gantt] || []).forEach((r, i) => {
    if (i === 0) return;                                   // หัวตาราง
    const id = str(r[G.id]);
    if (!id) return;
    if (isGroupId(id)) { cur = id; groups.push({ id, name: str(r[G.name]), row: i }); return; }
    const f = F[i] || [];
    tasks.push({
      row: i, id, pkg: cur || '', name: str(r[G.name]), owner: str(r[G.owner]), budget: num(r[G.budget]),
      refPred: str(r[G.refPred]),
      start: serialToIso(r[G.start]), startFormula: isFormula(f[G.start]),
      dur: Math.max(1, Math.round(num(r[G.dur])) || 1), durFormula: isFormula(f[G.dur]),
      pct: pctFromCell(r[G.pct]), crit: truthy(r[G.crit]), detail: str(r[G.detail]), note: str(r[G.note])
    });
  });

  /* ---- 2 Week Target (มีแถวหัวกลุ่มปนอยู่) ---- */
  const two = [];
  (V[TAB.two] || []).forEach((r, i) => {
    const id = str(r[0]);
    if (!id || isGroupId(id)) return;
    two.push({ row: i, task: id, name: str(r[1]), owner: str(r[2]), budget: num(r[3]), status: str(r[4]), prev: str(r[5]), goal: str(r[6]) });
  });

  /* งบรายกิจกรรม: ชีท Gantt คอลัมน์ D ว่าง → ใช้คอลัมน์ "งบประมาณ" ใน 2 Week Target แทน */
  const twoBudget = Object.fromEntries(two.filter(x => x.budget).map(x => [x.task, x.budget]));
  tasks.forEach(t => { if (!t.budget && twoBudget[t.id]) { t.budget = twoBudget[t.id]; t.budgetFrom = 'two'; } });

  /* ---- ตารางที่มีหัวคอลัมน์ ---- */
  const table = t => {
    const rows = V[t] || [];
    const head = (rows[0] || []).map(str);
    return rows.slice(1).map((r, i) => ({ _row: i + 1, ...Object.fromEntries(head.map((h, j) => [h, r[j] ?? ''])) })).filter(o => head.some(h => str(o[h])));
  };
  const log = table(TAB.log).map(x => ({
    rid: str(x.requestId), week: serialToIso(x.week) || str(x.week), task: str(x.taskId), goal: str(x.goal),
    planned: num(x.planned), actual: num(x.actual), output: str(x.output), blocker: str(x.blocker), decision: str(x.decision),
    next: str(x.nextAction), due: serialToIso(x.nextDue) || str(x.nextDue), link: str(x.evidence), approved: truthy(x.approved)
  })).filter(x => x.rid || x.task);
  const settings = Object.fromEntries(table(TAB.settings).map(x => [str(x.key), x.value]).filter(([k]) => k));
  const control = table(TAB.control).map(x => ({
    taskId: str(x.taskId), package: str(x.package), weight: x.weight === '' ? '' : num(x.weight), budget: x.budget === '' ? '' : num(x.budget),
    cpmPred: str(x.cpmPred), longLead: str(x.longLead), fixStart: serialToIso(x.fixStart) || str(x.fixStart)
  })).filter(x => x.taskId);
  const payments = table(TAB.payments).map(x => ({
    uid: str(x.uid), doc: str(x.doc), type: str(x.type), pkg: str(x.pkg), no: num(x.no), month: str(x.month),
    value: num(x.value), advPct: num(x.advPct), retPct: num(x.retPct), vat: num(x.vat), status: str(x.status)
  })).filter(x => x.uid);
  /* บันทึกประชุม: รวม json1..jsonN กลับเป็นข้อมูล 1 ครั้งต่อแถว (ข้ามแถวที่อ่านไม่ได้) */
  const meetings = table(TAB.meetings).map(x => {
    const text = Array.from({ length: MEET_CHUNKS }, (_, i) => x['json' + (i + 1)]).map(v => (v == null ? '' : String(v))).join('');
    try { const o = JSON.parse(text); return o && typeof o === 'object' && str(o.id) ? o : null; } catch { return null; }
  }).filter(Boolean);
  const appState = {};
  table(TAB.appState).forEach(x => { const k = str(x.key); if (!k) return; try { appState[k] = JSON.parse(x.value); } catch { appState[k] = x.value; } });

  return { groups, tasks, two, log, settings, control, payments, appState, meetings, hasPayments: has(TAB.payments), hasMeetings: has(TAB.meetings), fetchedAt: new Date().toISOString() };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try { send(res, 200, await readAll()); }
  catch (e) { console.error(e); send(res, e.status || 500, { error: e.message }); }
}
