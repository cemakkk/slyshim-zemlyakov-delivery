import {createHash} from 'node:crypto';
import db from '../db/index.js';

const descriptions={
 database:'Ошибка PostgreSQL',max:'Ошибка взаимодействия с MAX',storage:'Ошибка файлового хранилища',
 reports:'Ошибка формирования или доставки отчёта',jobs:'Ошибка фоновой задачи',
 notifications:'Ошибка доставки уведомления',backup:'Ошибка резервного копирования',
 application:'Ошибка приложения'
};
// Console and database receive the same allowlisted metadata. Exception messages, SQL,
// URLs, request bodies and absolute paths can contain secrets and personal data.
export function diagnosticFields(error){
 const type=['Error','TypeError','RangeError','TimeoutError','AbortError','AggregateError']
  .includes(error?.name)?error.name:'Error';
 const codes=[error?.code,error?.cause?.code].filter(code=>typeof code==='string'&&
  (/^[0-9][A-Z0-9]{4}$/.test(code)||/^(?:E[A-Z_]{2,28}|UND_ERR_[A-Z_]{2,28}|CERT_[A-Z_]{2,28}|DEPTH_ZERO_SELF_SIGNED_CERT)$/.test(code)));
 const status=Number(error?.status??error?.statusCode);
 const frames=Array.from(String(error?.stack||'').matchAll(/(?:^|\n)\s+at [^\n]*?[/\\]((?:ops|bot|db|local|storage)[/\\][\w-]+\.js):(\d+):(\d+)/g),
  ([,file,line,column])=>file.replaceAll('\\','/')+':'+line+':'+column).slice(0,5);
 return {type,codes,frames,...(status>=400&&status<=599?{httpStatus:status}:{})};
}

const recent=new Map();
const bucketMs=60*60*1000;
const fallback=(component,summary,severity,diagnostics)=>console.error(JSON.stringify({
 time:new Date().toISOString(),severity,component,summary,diagnostics
}));
export async function recordError(component,error,{severity='error',database=true,alert=true}={}){
 if(!Object.hasOwn(descriptions,component))component='application';
 const summary=descriptions[component],diagnostics=diagnosticFields(error);
 const fingerprint=createHash('sha256').update(JSON.stringify([component,severity,diagnostics])).digest('hex');
 const bucket=Math.floor(Date.now()/bucketMs);
 if(recent.get(fingerprint)!==bucket){
  fallback(component,summary,severity,diagnostics);
  if(recent.size>=256)recent.delete(recent.keys().next().value);
  recent.set(fingerprint,bucket);
 }
 if(!database)return;
 try{
  await db.query(
   'WITH event AS (INSERT INTO system_errors(fingerprint,severity,component,summary,diagnostics,bucket) VALUES($1,$2,$3,$4,$5,$6) '+
   'ON CONFLICT(fingerprint,bucket) DO UPDATE SET last_seen=now(),occurrences=system_errors.occurrences+1 RETURNING id,occurrences) '+
   "INSERT INTO notifications(recipient_id,kind,message) SELECT u.id,'system_error',$4||' · событие №'||event.id "+
   "FROM users u CROSS JOIN event WHERE $7 AND $2='critical' AND event.occurrences=1 AND u.role='admin' AND u.is_active",
   [fingerprint,severity,component,summary,diagnostics,bucket,alert&&component!=='notifications']);
 }catch(writeError){
  if(recent.get('system-log')!==bucket){
   recent.set('system-log',bucket);
   fallback('database','Системный журнал доступен в stderr','error',diagnosticFields(writeError));
  }
 }
}
export function attachErrorHandlers(){
 db.on('error',error=>void recordError('database',error,{severity:'critical',database:false}));
 process.on('unhandledRejection',error=>void recordError('application',error,{severity:'critical'}));
 process.on('uncaughtException',error=>{
  fallback('application',descriptions.application,'critical',diagnosticFields(error));
  process.exit(1);
 });
}
export function errorRetentionDays(){
 const days=Number(process.env.SYSTEM_LOG_RETENTION_DAYS);
 return Number.isInteger(days)&&days>=365?days:365;
}
