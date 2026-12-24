import test from 'node:test';
import assert from 'node:assert/strict';
import {incidentResidence} from '../bot/citizen-draft.js';
import {dayStart,monthlyStatistics,summarize} from '../bot/queries.js';
import {statisticsCsv} from '../bot/reports.js';
import {diagnosticFields,errorRetentionDays} from '../ops/errors.js';

test('подстановка адреса использует точный населённый пункт и сохраняет тип места',()=>{
 const address='Костромская область, г. Кострома, ул. Ленина, дом 7 корпус 2';
 assert.equal(incidentResidence(address,'utility_building').type,'building');
 assert.match(incidentResidence(address,'street').object,/Ленина, д\. 7 корпус 2/u);
 assert.equal(incidentResidence(address,'park'),null);
 assert.equal(incidentResidence('Ярославская область, г. Кострома, ул. Ленина 7','street'),null);
 assert.equal(incidentResidence('Костромская область, д. Ефимово, ул. Ленина 7','street'),null);
 assert.equal(incidentResidence('Костромская область, г. Кострома','street'),null);
});

test('месячные метрики учитывают события по Москве, пустые месяцы и границы периода',()=>{
 const hours=3600000;
 const rows=[
  {id:'1',status:'closed',created_at:'2026-01-31T20:00:00Z',answered_at:'2026-01-31T21:00:00Z',
   due_at:'2026-01-31T20:30:00Z',closed_at:'2026-02-02T12:00:00Z',
   rated_at:'2026-02-02T12:00:00Z',rating:'satisfied'},
  {id:'2',status:'answered',created_at:'2026-01-31T20:00:00Z',answered_at:'2026-02-01T01:00:00Z',
   due_at:'2026-02-15T00:00:00Z'},
  {id:'3',status:'in_work',created_at:'2026-01-01T00:00:00Z',due_at:'2026-01-15T00:00:00Z'},
  {id:'4',status:'rejected',created_at:'2026-02-01T00:00:00Z',rejected_at:'2026-02-04T00:00:00Z',
   due_at:'2026-02-03T00:00:00Z'}
 ];
 const options={filters:{from:dayStart('01.01.2026'),until:dayStart('01.04.2026')},now:new Date('2026-04-04')};
 const months=monthlyStatistics(rows,options);
 assert.deepEqual(months.map(([month,count,x])=>[month,count,x.completed,x.overdue,x.median,x.average,x.satisfaction]),[
  ['2026-01',3,0,2,null,null,null],['2026-02',1,3,1,3*hours,3*hours,100],['2026-03',0,0,1,null,null,null]
 ]);
 const csv=statisticsCsv(summarize(rows,options),{basis:'received'});
 assert.match(csv,/2026-02 · Медианное время ответа";"180";"мин\./u);
 assert.match(csv,/2026-03 · Поступило";"0";"шт\./u);
});

test('диагностика исключает произвольные сообщения, секреты и абсолютные пути',()=>{
 const error=Object.assign(new Error('password=private@personal.test'),{cause:{code:'ECONNREFUSED'}});
 const details=JSON.stringify(diagnosticFields(error));
 assert.match(details,/ECONNREFUSED/u);
 assert.doesNotMatch(details,/password|private|personal|Users|file:\/\//u);
 assert.ok(errorRetentionDays()>=365);
});
