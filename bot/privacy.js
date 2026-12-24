import {randomUUID} from 'node:crypto';
import db from '../db/index.js';
import {audit,notification,setting,transaction} from './service.js';

export function privacyAdmin(user){
 if(!user?.is_active||user.role!=='admin')return false;
 const ids=(process.env.PRIVACY_ADMIN_MAX_IDS||'').split(',').map(id=>id.trim()).filter(Boolean);
 return ids.length?ids.includes(user.max_id):process.env.APP_ENV!=='production';
}
function authorize(user){
 if(!privacyAdmin(user))throw new Error('Рассмотрение доступно уполномоченному администратору.');
}
async function informReviewers(client,kind,message){
 const {rows}=await client.query("SELECT id,max_id,role,is_active FROM users WHERE role='admin' AND is_active");
 for(const user of rows.filter(privacyAdmin))await notification(user,kind,message,null,client);
}
export const ownPrivacyRequests=user=>db.many(
 'SELECT id,status,created_at,review_due_at FROM privacy_requests WHERE citizen_id=$1 ORDER BY id DESC LIMIT 5',[user.id]);

export function submitPrivacyRequest(user){
 if(!user?.is_active||user.role!=='citizen'||!user.consent_at)throw new Error('Запрос доступен гражданину с заполненной анкетой.');
 return transaction(async client=>{
  const days=Number(await setting('privacy_review_days','30'));
  const {rows:[request]}=await client.query(
   "INSERT INTO privacy_requests(citizen_id,review_due_at) VALUES($1,now()+($2::int*interval '1 day')) "+
   "ON CONFLICT(citizen_id) WHERE status IN ('pending','approved') DO NOTHING RETURNING id",[user.id,days]);
  if(!request)return null;
  await audit(user,'privacy_requested','privacy_requests',request.id,{},client);
  await informReviewers(client,'privacy_request','Поступил запрос на удаление ПД №'+request.id+'.');
  return request;
 });
}
export async function privacyRequests(admin,offset){
 authorize(admin);
 return db.many('SELECT id,status,review_due_at FROM privacy_requests ORDER BY id DESC LIMIT 6 OFFSET $1',[offset]);
}
export async function privacyPreview(admin,id,connection=db){
 authorize(admin);
 const {rows:[request]}=await connection.query(
  "SELECT r.*,u.role,u.is_active, "+
  "(SELECT count(*)::int FROM complaints c WHERE c.citizen_id=u.id) AS cases, "+
  "(SELECT count(*)::int FROM complaints c WHERE c.citizen_id=u.id AND c.status NOT IN ('closed','rejected')) AS active, "+
  "(SELECT count(*)::int FROM attachments a JOIN complaints c ON c.id=a.complaint_id WHERE c.citizen_id=u.id) AS files, "+
  "(SELECT count(*)::int FROM clarifications f JOIN complaints c ON c.id=f.complaint_id WHERE c.citizen_id=u.id) AS notes, "+
  "(SELECT count(*)::int FROM conversation_drafts d WHERE d.user_id=u.id) AS drafts, "+
  "(SELECT count(*)::int FROM notifications n WHERE n.recipient_id=u.id) AS notifications "+
  "FROM privacy_requests r JOIN users u ON u.id=r.citizen_id WHERE r.id=$1",[id]);
 return request;
}
export async function privacySettings(admin,values){
 authorize(admin);
 if(values){
  const [review,retention]=values;
  if(!Number.isInteger(review)||review<1||review>3650||!Number.isInteger(retention)||retention<0||retention>36500)
   throw new Error('Недопустимый срок хранения или рассмотрения.');
  await transaction(async client=>{
   await client.query("UPDATE settings SET value=CASE key WHEN 'privacy_review_days' THEN $1 ELSE $2 END "+
    "WHERE key IN ('privacy_review_days','privacy_case_retention_days')",[String(review),String(retention)]);
   await audit(admin,'privacy_policy_updated','settings',null,{review,retention},client);
  });
 }
 return db.one(
  "WITH settings_now AS (SELECT max(value::int) FILTER(WHERE key='privacy_review_days') AS review,"+
  " max(value::int) FILTER(WHERE key='privacy_case_retention_days') AS retention FROM settings) "+
  "SELECT *, (SELECT count(*)::int FROM privacy_requests WHERE status='pending' AND review_due_at<=now()) AS overdue, "+
  " (SELECT count(*)::int FROM complaints WHERE retention>0 AND status IN ('closed','rejected') "+
  " AND coalesce(closed_at,updated_at)<=now()-(retention*interval '1 day')) AS retention_due FROM settings_now");
}
export async function retentionPreview(admin,page){
 authorize(admin);
 return db.many(
  "SELECT c.reg_number,coalesce(c.closed_at,c.updated_at) AS ended, "+
  "(SELECT count(*)::int FROM attachments a WHERE a.complaint_id=c.id) AS files "+
  "FROM complaints c JOIN settings s ON s.key='privacy_case_retention_days' "+
  "WHERE s.value::int>0 AND c.status IN ('closed','rejected') "+
  "AND coalesce(c.closed_at,c.updated_at)<=now()-(s.value::int*interval '1 day') "+
  "ORDER BY ended,c.id LIMIT 6 OFFSET $1",[page*5]);
}
export function unlinkEnabled(){
 return process.env.LOCAL_SIMULATOR!=='1'&&process.env.PRIVACY_PROFILE_UNLINK_ENABLED==='1';
}
export async function decidePrivacy(admin,id,decision,reference){
 authorize(admin);
 if(!['retained','refused','approved'].includes(decision)||!/^[A-Za-zА-Яа-яЁё0-9._/-]{3,48}$/u.test(reference))
  throw new Error('Укажите регистрационный номер решения из утверждённого реестра.');
 return transaction(async client=>{
  const {rows:[row]}=await client.query(
   "UPDATE privacy_requests SET status=$2,reviewed_by=$3,reviewed_at=now(),decision_ref=$4 "+
   "WHERE id=$1 AND status IN ('pending','approved') AND status<>$2 RETURNING citizen_id",[id,decision,admin.id,reference]);
  if(!row)return false;
  await audit(admin,'privacy_decided','privacy_requests',id,{decision,reference},client);
  await notification({id:row.citizen_id},'privacy_decided','По запросу ПД №'+id+' принято решение. Подробности в разделе «Запросы на удаление данных».',null,client);
  return true;
 });
}
export async function unlinkProfile(admin,id){
 authorize(admin);
 if(!unlinkEnabled())throw new Error('Отвязка анкеты отключена настройками.');
 return transaction(async client=>{
  const {rows:[locked]}=await client.query(
   "SELECT r.id FROM privacy_requests r JOIN users u ON u.id=r.citizen_id WHERE r.id=$1 AND r.status='approved' FOR UPDATE OF r,u",[id]);
  if(!locked)return false;
  const preview=await privacyPreview(admin,id,client);
  if(preview.role!=='citizen'||!preview.is_active||preview.active||preview.drafts)
   throw new Error('Для отвязки нужен активный гражданин без открытых обращений и сохранённых черновиков.');
  const result=await client.query(
   'UPDATE users SET max_id=$1,username=NULL,display_name=NULL,full_name=NULL,address=NULL,phone=NULL,email=NULL,consent_at=NULL,is_active=false '+
   "WHERE id=$2 AND role='citizen' AND NOT EXISTS (SELECT 1 FROM conversations WHERE user_id=$2 AND step LIKE 'c\\_%')",
   ['privacy:'+randomUUID(),preview.citizen_id]);
  if(!result.rowCount)throw new Error('У гражданина есть незавершённое обращение.');
  await client.query('DELETE FROM conversation_panels WHERE user_id=$1',[preview.citizen_id]);
  await client.query('DELETE FROM conversations WHERE user_id=$1',[preview.citizen_id]);
  await client.query("UPDATE privacy_requests SET status='profile_unlinked',executed_at=now() WHERE id=$1",[id]);
  await audit(admin,'privacy_profile_unlinked','privacy_requests',id,{scope:'profile'},client);
  return true;
 });
}
export function checkPrivacyDeadlines(){
 return transaction(async client=>{
  const {rows}=await client.query(
   "UPDATE privacy_requests SET overdue_notified_at=now() WHERE id IN (SELECT id FROM privacy_requests "+
   "WHERE status='pending' AND review_due_at<=now() AND overdue_notified_at IS NULL ORDER BY review_due_at LIMIT 50 FOR UPDATE SKIP LOCKED) RETURNING id");
  if(rows.length)await informReviewers(client,'privacy_review_due','Истёк срок рассмотрения запросов по ПД. Количество: '+rows.length+'.');
  for(const row of rows)await audit(null,'privacy_review_overdue','privacy_requests',row.id,{},client);
 });
}
