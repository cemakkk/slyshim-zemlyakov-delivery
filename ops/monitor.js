import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {BOT_TOKEN,MAX_API_BASE} from '../config.js';
import db from '../db/index.js';
import {executorLoads,runPeriodic} from '../bot/service.js';
import {checkPrivacyDeadlines} from '../bot/privacy.js';
import {checkLocalStorage} from '../local/files.js';
import {checkObjectStorage} from '../storage/s3.js';
import {errorRetentionDays,recordError} from './errors.js';

async function checkMax(){
 const response=await fetch(MAX_API_BASE+'/me',{
  headers:{Authorization:BOT_TOKEN},redirect:'error',signal:AbortSignal.timeout(6000)
 });
 if(!response.ok)throw Object.assign(new Error(),{status:response.status});
 const info=await response.json();
 if(!Number.isSafeInteger(info.user_id))throw new Error('Некорректный ответ MAX');
}
async function checkBackup(){
 const status=JSON.parse(await readFile(process.env.BACKUP_STATUS_FILE,'utf8'));
 if(status.status!=='ok'||!Number.isFinite(Date.parse(status.time))||Date.now()-Date.parse(status.time)>26*3600000)
  throw new Error('Требуется проверка резервного копирования');
}

export function startMonitor({local=false,flushNotifications}){
 const interval=local?30000:Math.max(30000,Number(process.env.JOB_INTERVAL_MS)||300000);
 let lastTick=0, running=false, lastCleanup=0;
 let snapshot={application:'ok',database:'starting',storage:'starting',jobs:'starting',max:local?'local':'starting',
  backup:process.env.BACKUP_STATUS_FILE?'starting':'disabled'};
 const checked=async(component,check,options)=>{
  try{await check();return 'ok';}catch(error){
   await recordError(component,error,{severity:'critical',...options});
   return 'error';
  }
 };
 async function tick(){
  if(running)return;
  running=true;
  const next={application:'ok',notifications:null,overdue:null,overloaded:null};
  try{
   next.database=await checked('database',()=>db.query('SELECT 1'),{database:false});
   const probes=[
    checked('storage',local?checkLocalStorage:checkObjectStorage,{database:next.database==='ok'}),
    local?'local':checked('max',checkMax,{database:next.database==='ok'}),
    process.env.BACKUP_STATUS_FILE?checked('backup',checkBackup,{database:next.database==='ok'}):'disabled'
   ];
   [next.storage,next.max,next.backup]=await Promise.all(probes);
   if(next.database==='ok'){
    next.jobs=await checked('jobs',async()=>{
     await runPeriodic();
     await checkPrivacyDeadlines();
     if(Date.now()-lastCleanup>=86400000){
      await db.query("DELETE FROM system_errors WHERE last_seen<now()-($1::int*interval '1 day')",[errorRetentionDays()]);
      lastCleanup=Date.now();
     }
     const [counts,loads]=await Promise.all([db.one(
      "SELECT (SELECT count(*)::int FROM notifications WHERE delivery_status IN ('pending','failed')) AS notifications,"+
      " (SELECT count(*)::int FROM complaints WHERE ((work->>'firstAt' IS NULL AND due_at<now()) OR (work->>'due')::date<(now() AT TIME ZONE 'Europe/Moscow')::date) AND status NOT IN ('answered','closed','rejected')) AS overdue"),
      executorLoads()]);
     Object.assign(next,counts,{overloaded:loads.filter(item=>item.overloaded).length});
    });
    if(local||next.max==='ok')await checked('notifications',flushNotifications,{alert:false});
   }else next.jobs='blocked';
  }catch(error){
   next.jobs='error';
   await recordError('jobs',error,{severity:'critical'});
  }finally{snapshot=next;lastTick=Date.now();running=false;}
 }
 void tick();
 const timer=setInterval(tick,interval);
 timer.unref();
 return {
  status(){
   const status={...snapshot,lastCheck:lastTick?new Date(lastTick).toISOString():null};
   if(lastTick&&Date.now()-lastTick>Math.max(120000,3*interval))status.jobs='stale';
   status.ready=status.database==='ok'&&status.storage==='ok'&&status.jobs==='ok'&&['ok','local'].includes(status.max);
   return status;
  },
  stop(){clearInterval(timer);}
 };
}

export function serveHealth(req,res,monitor){
 if(req.method!=='GET'||!['/healthz','/livez'].includes(req.url))return false;
 const ready=req.url==='/livez'||monitor.status().ready;
 res.writeHead(ready?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});
 res.end(JSON.stringify({ok:ready}));
 return true;
}
export function monitorServer(monitor){
 return createServer((req,res)=>{
  if(!serveHealth(req,res,monitor)){res.writeHead(404);res.end();}
 }).listen(Number(process.env.HEALTH_PORT||3081),process.env.HEALTH_HOST||'127.0.0.1');
}
