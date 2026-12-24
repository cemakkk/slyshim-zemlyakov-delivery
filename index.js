import 'dotenv/config';
import {runSeed} from './db/seed.js';
import db from './db/index.js';
import {attachErrorHandlers,recordError} from './ops/errors.js';
import {monitorServer,startMonitor} from './ops/monitor.js';
import {BOT_TOKEN,validateProduction} from './config.js';

attachErrorHandlers();
let monitor,server,bot;
try{
 validateProduction();
 if(!BOT_TOKEN)throw new Error('BOT_TOKEN не задан');
 ({default:bot}=await import('./bot/bot.js'));
 await runSeed();
 const {flushNotifications}=await import('./bot/bot.js');
 monitor=bot.monitor=startMonitor({flushNotifications});
 server=monitorServer(monitor);
}catch(error){
 await recordError('application',error,{severity:'critical'});
 process.exit(1);
}

let stopping=false;
async function runBot(){
 let delay=2000;
 while(!stopping){
  const start=Date.now();
  try{await bot.start();if(!stopping)await recordError('max',new Error(),{severity:'warning'});}
  catch(error){await recordError('max',error,{severity:'critical'});}
  bot.stop();
  if(Date.now()-start>60000)delay=2000;
  if(!stopping)await new Promise(resolve=>setTimeout(resolve,delay));
  delay=Math.min(60000,delay*2);
 }
}
void runBot();
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{
 stopping=true;
 monitor.stop();
 bot.stop();
 server.close(()=>db.end().finally(()=>process.exit(0)));
});
console.log('Слышим земляков: запущен процесс MAX');
