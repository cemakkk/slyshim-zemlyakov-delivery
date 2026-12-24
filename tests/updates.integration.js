import test from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import db from '../db/index.js';
import * as service from '../bot/service.js';
import * as privacy from '../bot/privacy.js';
import {recordError} from '../ops/errors.js';
import {moscowDateTime} from '../bot/pure.js';
import {findSettlements} from '../bot/settlements.js';

const enabled=process.env.UPDATES_QA==='isolated';
const origin=process.env.UPDATES_QA_URL;
const citizen='10003',admin='90001',executor='30001',moderator='20001';
async function request(path,data){
 const response=await fetch(origin+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:undefined);
 assert.ok(response.ok,path+' '+response.status);
 return response.json();
}
const history=id=>request('/api/messages?id='+id);
async function send(id,data){
 const last=(await history(id)).messages.at(-1)?.id||0;
 await request('/api/send',{id,...data});
 return (await request('/api/messages?id='+id+'&after='+last)).messages.filter(row=>!row.mine);
}
const text=(id,value)=>send(id,{action:'text',text:value});
const click=(id,value)=>send(id,{action:'button',payload:value});
async function choose(id,messages,pattern){
 const button=messages.flatMap(row=>row.buttons).find(item=>pattern.test(item.text));
 assert.ok(button,'Не найдена кнопка '+pattern+' — '+messages.map(row=>row.text).join(' | '));
 return click(id,button.payload);
}
const assertMessage=(rows,pattern)=>assert.ok(rows.some(row=>pattern.test(row.text)),rows.map(row=>row.text).join(' | '));
function verifyLab(){
 assert.match(process.env.PG_DB||'',/^slyshim_ops_qa(?:_|$)/);
 assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/u);
}
test('гражданин подтверждает и меняет анкету, использует адрес и время сервера', {skip:!enabled},async t=>{
 verifyLab();
 const actor=await service.findUser(citizen);
 await service.updatePersonal(actor,{address:'Костромская область, г. Кострома, ул. Ленина, д. 7'});
 const greeting=await text('10001','/start');
 assertMessage(greeting,/Здравствуйте, Тестовый пользователь/u);
 assertMessage(await click('10001','consent:no'),/Без согласия/u);
 assert.equal((await service.findUser('10001')).consent_at,null);
 const menus=[];
 for(let index=0;index<10;index++){
  const start=performance.now();
  await text(citizen,'/menu');
  menus.push(performance.now()-start);
 }
 menus.sort((a,b)=>a-b);
 const started=performance.now();
 let rows=await click(citizen,'new');
 assertMessage(rows,/Костромская область, г\. Кострома, ул\. Ленина, д\. 7/u);
 rows=await choose(citizen,rows,/Изменить данные/u);
 rows=await choose(citizen,rows,/Электронная почта/u);
 rows=await text(citizen,'test-updated@example.invalid');
 assertMessage(rows,/test-updated@example\.invalid/u);
 rows=await choose(citizen,rows,/Всё верно, продолжить/u);
 rows=await choose(citizen,rows,/Дороги и транспорт/u);
 rows=await choose(citizen,rows,/Ямы, выбоины/u);
 rows=await text(citizen,'Проверка подстановки адреса и времени на тестовой базе.');
 assertMessage(rows,/ул\. Ленина, д\. 7/u);
 rows=await choose(citizen,rows,/Использовать адрес проживания/u);
 assertMessage(rows,/Проверьте место происшествия/u);
 rows=await choose(citizen,rows,/Да, всё верно/u);
 const before=Date.now();
 rows=await choose(citizen,rows,/Использовать текущую дату и время/u);
 rows=await choose(citizen,rows,/^Готово$/u);
 rows=await choose(citizen,rows,/Отправить обращение/u);
 assertMessage(rows,/Обращение №\d{4}-\d+ принято/u);
 const record=await db.one("SELECT * FROM complaints WHERE citizen_id=$1 AND description LIKE 'Проверка подстановки%' ORDER BY id DESC LIMIT 1",[actor.id]);
 // Separate Node processes on Windows can round wall clock samples differently.
 assert.ok(+record.incident_at>=before-250&&+record.incident_at<=Date.now()+250);
 assert.ok(Math.abs(+record.created_at-+record.incident_at)<1500);
 assert.equal(record.reg_number.split('-')[0],moscowDateTime(new Date()).slice(0,4));
 assert.match(record.incident_address,/Ленина, д\. 7/u);
 t.diagnostic('Меню p50/p95 из 10 вызовов с чтением переписки: '+((menus[4]+menus[5])/2).toFixed(1)+'/'+menus[9].toFixed(1)+' мс.');
 t.diagnostic('Подача с редактированием анкеты и заполнением шагов через API: '+(performance.now()-started).toFixed(1)+' мс.');
});
test('порог нагрузки, журнал ошибок, очередь запросов и доступ по ролям',{skip:!enabled},async()=>{
 verifyLab();
 assert.equal((await request('/healthz')).ok,true);
 const owner=await service.findUser(citizen),reviewer=await service.findUser(admin);
 const worker=await service.findUser(executor),mod=await service.findUser(moderator);
 const rows=await text(executor,'/menu');
 assertMessage(rows,/Ожидают принятия/u);
 await assert.rejects(privacy.privacyRequests(mod,0),/уполномоченному/u);
 await assert.rejects(privacy.privacyRequests(owner,0),/уполномоченному/u);
 assertMessage(await click(citizen,'adm:errors:0'),/Доступ только администратору|Доступ запрещён/u);
 await service.setExecutorThreshold(reviewer,1);
 await service.setExecutorThreshold(reviewer,1);
 const load=(await service.executorLoads(worker.id))[0];
 assert.equal(load.overloaded,true);
 const alerts=await db.one("SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND action='executor_overloaded'",[worker.id]);
 assert.equal(alerts.n,1);
 const sample=new Error('DIAGNOSTIC_SECRET_123');
 await recordError('reports',sample,{severity:'critical'});
 await recordError('reports',sample,{severity:'critical'});
 assertMessage(await click(admin,'adm:errors:0'),/повторов: 2/u);
 const logged=await db.one("SELECT occurrences,diagnostics FROM system_errors WHERE component='reports' ORDER BY id DESC LIMIT 1");
 assert.equal(logged.occurrences,2);
 assert.doesNotMatch(JSON.stringify(logged),/DIAGNOSTIC_SECRET/u);
 await text(citizen,'/menu');
 let screen=await click(citizen,'privacy:own');
 screen=await choose(citizen,screen,/Подать запрос/u);
 screen=await choose(citizen,screen,/Да, подать запрос/u);
 assertMessage(screen,/зарегистрирован/u);
 const [row]=await privacy.ownPrivacyRequests(owner);
 assert.ok(row);
 assert.equal(await privacy.submitPrivacyRequest(owner),null);
 assertMessage(await click(admin,'privacy:view:'+row.id),/Перед решением проверьте основания хранения/u);
 await privacy.decidePrivacy(reviewer,row.id,'retained','REG-42');
 assert.equal((await privacy.ownPrivacyRequests(owner))[0].status,'retained');
 assert.ok((await privacy.privacyPreview(reviewer,row.id)).cases>0);
});
test('очередь повторяет неудавшуюся доставку и параллельная регистрация сохраняет номера',{skip:!enabled},async()=>{
 verifyLab();
 const user=await service.findUser(citizen);
 const road=(await service.categories()).find(row=>row.name==='Дороги и транспорт');
 const sub=(await service.categories(road.id))[0];
 const place=findSettlements('Кострома')[0];
 const draft={category_id:road.id,subcategory_id:sub.id,description:'Параллельная регистрация в проверочной базе.',
  incident_at:new Date(),settlement_id:place.id,landmark:'ул. Ленина, д. 7'};
 const cases=await Promise.all(Array.from({length:6},()=>service.createComplaint(user,draft)));
 assert.equal(new Set(cases.map(item=>item.reg_number)).size,6);
 await assert.rejects(service.createComplaint(user,{...draft,incident_at:new Date(Date.now()+3600000)}));
 await db.query(
  "CREATE FUNCTION qa_fail_delivery() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN "+
  "IF NEW.entry->>'text'='Тест повторной доставки через PostgreSQL' THEN "+
  "RAISE EXCEPTION USING ERRCODE='58000',MESSAGE='QA redaction sample'; END IF; RETURN NEW; END $$");
 try{
  await db.query('CREATE TRIGGER qa_fail_delivery BEFORE INSERT ON demo_messages FOR EACH ROW EXECUTE FUNCTION qa_fail_delivery()');
  await service.notification(user,'qa_retry','Тест повторной доставки через PostgreSQL');
  await text(admin,'/menu');
  const failed=await db.one("SELECT * FROM notifications WHERE kind='qa_retry'");
  assert.equal(failed.delivery_status,'failed');
  assert.equal(failed.attempts,1);
  assert.ok(+failed.next_attempt_at>Date.now());
 }finally{
  await db.query('DROP TRIGGER IF EXISTS qa_fail_delivery ON demo_messages');
  await db.query('DROP FUNCTION qa_fail_delivery()');
 }
 await db.query("UPDATE notifications SET next_attempt_at=now() WHERE kind='qa_retry'");
 await text(admin,'/menu');
 assertMessage((await history(citizen)).messages,/Тест повторной доставки через PostgreSQL/u);
 assert.deepEqual(await db.one("SELECT delivery_status,attempts FROM notifications WHERE kind='qa_retry'"),
  {delivery_status:'sent',attempts:2});
});
test('московский переход года и исполнение утверждённого запроса на отвязку анкеты',{skip:!enabled},async t=>{
 verifyLab();
 const actor=await service.ensureUser('8110000002140','Учебный гражданин','privacy_qa_2140');
 await service.updatePersonal(actor,{full_name:'Учебный Гражданин',phone:'+79999991234',email:'qa@example.invalid',
  address:'Костромская область, г. Кострома',consent_at:new Date()});
 const registered=await service.findUser(actor.max_id);
 const adminUser=await service.findUser(admin),mod=await service.findUser(moderator);
 const road=(await service.categories()).find(row=>row.name==='Дороги и транспорт');
 const sub=(await service.categories(road.id))[0];
 const place=findSettlements('Кострома')[0];
 const draft={category_id:road.id,subcategory_id:sub.id,description:'Проверка смены года в московском часовом поясе.',
  settlement_id:place.id,landmark:'ул. Ленина, д. 7'};
 const cases=[];
 try{
  t.mock.timers.enable({apis:['Date'],now:new Date('2097-12-31T20:59:59Z')});
  cases.push(await service.createComplaint(registered,{...draft,incident_at:new Date()}));
  t.mock.timers.setTime(+new Date('2097-12-31T21:00:00Z'));
  cases.push(await service.createComplaint(registered,{...draft,incident_at:new Date()}));
 }finally{t.mock.timers.reset();}
 assert.deepEqual(cases.map(item=>item.reg_number),['2097-0001','2098-0001']);
 const request=await privacy.submitPrivacyRequest(registered);
 await privacy.decidePrivacy(adminUser,request.id,'approved','QA-2140');
 await assert.rejects(privacy.unlinkProfile(adminUser,request.id),/отключена/u);
 process.env.PRIVACY_PROFILE_UNLINK_ENABLED='1';
 try{
  await assert.rejects(privacy.unlinkProfile(adminUser,request.id),/открытых обращений/u);
  for(const item of cases)await service.rejectComplaint(item.id,mod,'Учебный результат.');
  assert.equal(await privacy.unlinkProfile(adminUser,request.id),true);
  assert.equal(await service.findUser(actor.max_id),null);
  const old=await db.one('SELECT * FROM users WHERE id=$1',[actor.id]);
  assert.equal(old.is_active,false);
  assert.equal(old.consent_at,null);
  assert.equal(old.email,null);
  assert.equal(old.full_name,null);
  assert.equal(old.address,null);
  assert.equal(old.phone,null);
  assert.equal((await privacy.privacyPreview(adminUser,request.id)).cases,2);
  assert.equal((await privacy.ownPrivacyRequests(registered))[0].status,'profile_unlinked');
  assert.equal(await privacy.unlinkProfile(adminUser,request.id),false);
 }finally{delete process.env.PRIVACY_PROFILE_UNLINK_ENABLED;}
});
test.after(async()=>{if(enabled)await db.end();});
