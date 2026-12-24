import 'dotenv/config';
export const MAX_API_BASE='https://platform-api2.max.ru';
export const BOT_TOKEN=(process.env.BOT_TOKEN || '').trim();
export const ADMIN_MAX_IDS=(process.env.ADMIN_MAX_IDS || '').split(',').map(x=>x.trim()).filter(Boolean);
export const POLL_RESTART_MS=2000;
export const APP_NAME='Слышим земляков';

export function validateProduction(){
 if(process.env.APP_ENV!=='production')return;
 if(process.env.LOCAL_SIMULATOR==='1'||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||
    process.env.PG_SSL!=='1'||process.env.PG_SSL_INSECURE==='1')throw new Error('Для промышленного режима требуется проверяемый TLS');
 const required=['PG_HOST','PG_DB','PG_USER','PG_PASSWORD','S3_BUCKET','S3_ACCESS_KEY','S3_SECRET_KEY'];
 if(required.some(key=>!process.env[key]?.trim()))throw new Error('Не заданы параметры PostgreSQL или S3');
 for(const key of ['S3_ENDPOINT','S3_PUBLIC_ENDPOINT']){
  const url=new URL(process.env[key]||'');
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw new Error('Требуется HTTPS endpoint S3');
 }
}
