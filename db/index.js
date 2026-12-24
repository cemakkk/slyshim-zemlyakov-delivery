import 'dotenv/config';
import pg from 'pg';
import {readFileSync} from 'node:fs';
import {checkServerIdentity} from 'node:tls';
const host=process.env.PG_HOST||'localhost';
const ssl=process.env.PG_SSL==='1'?{
 rejectUnauthorized:true,
 checkServerIdentity:(_hostname,cert)=>checkServerIdentity(host,cert),
 ...(process.env.PG_SSL_CA_FILE?{ca:readFileSync(process.env.PG_SSL_CA_FILE,'utf8')}:{})
}:undefined;
const db = new pg.Pool({
 host,port:Number(process.env.PG_PORT || 5432),
 user:process.env.PG_USER || 'citizens',password:process.env.PG_PASSWORD || '',
 database:process.env.PG_DB || 'citizens',ssl,
 max:15, connectionTimeoutMillis:10000,query_timeout:60000
});
db.one=(sql,args=[])=>db.query(sql,args).then(r=>r.rows[0]||null);
db.many=(sql,args=[])=>db.query(sql,args).then(r=>r.rows);
db.run=(sql,args=[])=>db.query(sql,args);
export default db;
