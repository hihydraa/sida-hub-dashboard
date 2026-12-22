/* API-level tests against the mock sheet:  npm test */
import assert from 'node:assert/strict';
import { start } from './dev-server.js';

const s = await start({ port: 3021, mockPort: 9121 });
const tab = t => s.mock.book.tabs[t].rows;
const rowOf = (rows, id) => rows.findIndex(r => r && String(r[0]) === id);
const save = async body => { const r = await fetch(s.url + '/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const j = await r.json(); assert.equal(r.status, 200, j.error); return j; };
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('✓', name); };

try {
  await t('reads all tabs', async () => {
    const j = await (await fetch(s.url + '/api/data')).json();
    assert.equal(j.tasks.length, 82); assert.equal(j.groups.length, 12);
    assert.equal(j.tasks.find(x => x.id === 'D2').start, '2026-10-31', 'Buddhist-year serial converted');
    assert.equal(j.tasks.find(x => x.id === 'B3').startFormula, true);
    assert.equal(j.tasks.find(x => x.id === 'A5').budget, 1480000, 'budget taken from 2 Week Target');
    assert.equal(j.tasks.reduce((a, x) => a + x.budget, 0), 1773000);
  });
  await t('writes % only to non-formula cells', async () => {
    await save({ tasks: { upsert: [{ id: 'A5', pkg: 'A', fields: { pct: 40, dur: 30 } }] } });
    const r = tab('Gantt')[rowOf(tab('Gantt'), 'A5')];
    assert.equal(r[8], 0.4); assert.equal(r[6], 30); assert.match(String(r[7]), /^=/);
  });
  await t('inserts a task at the end of its group and fixes group formulas', async () => {
    await save({ tasks: { upsert: [{ id: 'C9', pkg: 'C', isNew: true, fields: { name: 'ใหม่', dur: 5, pct: 0, start: '2027-01-10', pred: 'C1', pkgName: 'ออกแบบและวิศวกรรม' } }] } });
    const g = tab('Gantt'), i = rowOf(g, 'C9'), h = rowOf(g, 'C');
    assert.equal(i, rowOf(g, 'C7') + 1);
    assert.equal(g[h][5], `=MIN(F${h + 2}:F${i + 1})`);
    assert.equal(g[i][7], `=F${i + 1}+G${i + 1}-1`);
  });
  await t('budget edit also updates 2 Week Target', async () => {
    await save({ tasks: { upsert: [{ id: 'B4', pkg: 'B', fields: { budget: 250000 } }] } });
    const two = tab('2 Week Target'), g = tab('Gantt');
    assert.equal(two[rowOf(two, 'B4')][3], 250000); assert.equal(g[rowOf(g, 'B4')][3], 250000);
  });
  await t('deletes a task row', async () => {
    await save({ tasks: { remove: ['C9'] } });
    assert.equal(rowOf(tab('Gantt'), 'C9'), -1);
  });
  await t('upserts weekly log by requestId', async () => {
    await save({ log: { upsert: [{ rid: 'req-0', week: '2026-11-30', task: 'D1', goal: 'ส่งมอบงาน', planned: 100, actual: 90 }] } });
    const L = tab('HUB_Weekly_Log'); assert.equal(L[1][6], 90); assert.equal(L[1][1], 2);
  });
  await t('settings + app state key/value', async () => {
    const j = await save({ settings: { vat: 7 }, appState: { golive: 'K10' } });
    assert.ok(j.revision >= 1);
    assert.ok(tab('HUB_App_State').some(r => r[0] === 'golive' && r[1] === 'K10'));
  });
  await t('meetings: upsert, read back (incl. chunked big JSON), remove', async () => {
    const big = { id: 'm1', no: 1, date: '2026-12-22', items: [{ title: 'วาระ', body: 'ก'.repeat(100000) + '😀' }], final: false };
    await save({ meetings: { upsert: [big, { id: 'm2', no: 2, date: '2027-01-05', items: [] }] } });
    let j = await (await fetch(s.url + '/api/data')).json();
    assert.equal(j.hasMeetings, true); assert.equal(j.meetings.length, 2);
    assert.deepEqual(j.meetings.find(x => x.id === 'm1'), big, 'chunked JSON round-trips');
    await save({ meetings: { upsert: [{ id: 'm2', no: 2, date: '2027-01-05', items: [], final: true }] } });
    j = await (await fetch(s.url + '/api/data')).json();
    assert.equal(j.meetings.length, 2, 'upsert by id does not duplicate'); assert.equal(j.meetings.find(x => x.id === 'm2').final, true);
    await save({ meetings: { remove: ['m1'] } });
    j = await (await fetch(s.url + '/api/data')).json();
    assert.deepEqual(j.meetings.map(x => x.id), ['m2']);
    const r = await fetch(s.url + '/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ meetings: { upsert: [{ id: 'm9', no: 9, date: '2027-02-01', x: 'ข'.repeat(300000) }] } }) });
    assert.equal(r.status, 413);
  });
  console.log(`\n${n} tests passed`);
} finally { s.close(); }
