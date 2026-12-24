import test from 'node:test';
import assert from 'node:assert/strict';
import {incidentError,incidentBoundary,parseMoscowDateTime} from '../bot/pure.js';
import {workState,workMetrics} from '../bot/work-report.js';
import {summarize} from '../bot/queries.js';
import {complaintsCsv,statisticsCsv} from '../bot/reports.js';
test('Происшествие за последний календарный год по Москве, включая граничный день',()=>{
 const now=parseMoscowDateTime('23.12.2026 12:20');
 for(const d of ['23.12.2016 18:16','22.12.2025 23:59','23.12.2026 12:21'])assert.ok(incidentError(parseMoscowDateTime(d),now));
 for(const d of ['23.12.2025 00:00','23.12.2026 12:20'])assert.equal(incidentError(parseMoscowDateTime(d),now),'');
 assert.equal(+incidentBoundary(parseMoscowDateTime('29.02.2024 12:00')),+parseMoscowDateTime('28.02.2023 00:00'));
 assert.ok(incidentError('missing',now));
});
test('В день окончания срока просрочки нет. Перенос не дублирует обращение',()=>{
 const work={kind:'planned',stage:'planned',initial:'2026-12-19',due:'2026-12-23',moves:1};
 assert.equal(workState(work,'2026-12-23'),'pending');
 assert.equal(workState(work,'2026-12-24'),'overdue');
 assert.equal(workState({...work,done:work.due}),'ontime');
 assert.equal(workState({...work,done:'2026-12-25'}),'late');
 const r=summarize([{status:'in_work',work,reg_number:'2026-0042',created_at:new Date(),first_answer:new Date()}]);
 assert.equal(r.buckets.active.length,1);assert.equal(r.buckets.completed.length,0);
 assert.equal(new Map(workMetrics(r.rows)).get('Заявлено о выполнении'),0);
 assert.match(statisticsCsv(r),/"Согласованные переносы";"1"/);
 for(const detail of [true,false]){
  const csv=complaintsCsv(r,detail);assert.equal(csv.match(/2026-0042/g).length,1);assert.match(csv,/19.12.2026/);assert.match(csv,/23.12.2026/);
 }
});
test('Ожидание подтверждения учитывается как активное обращение без повторного назначения',()=>{
 const r=summarize([{status:'answered',created_at:new Date(),answered_at:new Date(),executor:'Исполнитель',work:{kind:'done',stage:'verify',done:'2026-12-23'}}]);
 assert.equal(r.buckets.active.length,1);assert.equal(r.buckets.completed.length,0);
 assert.equal(r.groups.load.length,0);assert.equal(new Map(r.workMetrics).get('Подтверждено жителем'),0);
});
