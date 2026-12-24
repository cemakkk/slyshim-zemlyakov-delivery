import {displayEntry} from '../bot/photo-notice.js';
import db from '../db/index.js';
import {versionLabel,workChoices,ratingChoices} from '../bot/case-blocks.js';

// Старые карточки содержат глобальный ID. Обновляем только отображение служебной строки.
async function displayMessages(rows){
 const messages=rows.map(({id,entry})=>({...displayEntry(entry),id:Number(id)}));
 const legacy=[];
 for(const message of messages){
  if(message.mine)continue;
  // Обновляем подписи старых кнопок без изменения сохранённых команд.
  for(const button of [...(message.buttons||[]),...(message.buttonRows||[]).flat()]){
   const [root,cmd,,value]=button.payload.split('~')[0].split(':');
   if(root==='work'&&Object.hasOwn(workChoices,cmd))button.text=workChoices[cmd];
   if(root==='cit'&&cmd==='rate'&&Object.hasOwn(ratingChoices,value))button.text=ratingChoices[value];
  }
  const number=message.text?.match(/^\*\*(?:🔄 Ответ повторно направлен|Ответ исполнителя по обращению|↩️ Ответ возвращён|↩️ Модератор вернул)[^\n]*?№([\d-]+)/u)?.[1];
  const match=number&&message.text.match(/\nВерсия ответа: (\d+)(?=\nСтатус ответа: )/);
  if(match)legacy.push({message,number,match});
 }
 if(!legacy.length)return messages;
 const versions=await db.many('SELECT r.id,c.reg_number,row_number() OVER (PARTITION BY r.complaint_id ORDER BY r.id)::int AS n FROM responses r JOIN complaints c ON c.id=r.complaint_id WHERE c.reg_number=ANY($1)',[[...new Set(legacy.map(item=>item.number))]]);
 for(const {message,number,match} of legacy){
  const found=versions.find(v=>v.reg_number===number&&String(v.id)===match[1]);
  if(found)message.text=message.text.replace(match[0],'\n'+versionLabel(found.n));
 }
 return messages;
}

export async function ensureHistory(){
 await db.query(`CREATE TABLE IF NOT EXISTS demo_messages (
  id BIGSERIAL PRIMARY KEY,
  max_id TEXT NOT NULL REFERENCES users(max_id) ON DELETE CASCADE,
  entry JSONB NOT NULL
 ); CREATE INDEX IF NOT EXISTS demo_messages_chat ON demo_messages(max_id,id DESC);
 CREATE SEQUENCE IF NOT EXISTS demo_message_edits;
 ALTER TABLE demo_messages ADD COLUMN IF NOT EXISTS edit_seq BIGINT;
 CREATE INDEX IF NOT EXISTS demo_messages_edits ON demo_messages(max_id,edit_seq) WHERE edit_seq IS NOT NULL`);
}

export const history={
 async save(id,entry){
  const saved=await db.one('INSERT INTO demo_messages(max_id,entry) VALUES($1,$2) RETURNING id',[id,entry]);
  return {...entry,id:Number(saved.id)};
 },
 async read(id,after,before){
  const rows=await db.many(`SELECT id,entry FROM demo_messages
   WHERE max_id=$1 AND id>$2 AND ($3::bigint IS NULL OR id<$3)
   ORDER BY id ${after?'ASC':'DESC'} LIMIT 120`,[id,after,before]);
  if(!after)rows.reverse();
  return displayMessages(rows);
 },
 async get(id,messageId){
  const row=await db.one('SELECT entry FROM demo_messages WHERE max_id=$1 AND id=$2',[id,messageId]);
  return row?.entry;
 },
 async edit(id,messageId,entry){
  const row=await db.one(`UPDATE demo_messages
   SET entry=jsonb_set($3::jsonb,'{time}',entry->'time'),edit_seq=nextval('demo_message_edits')
   WHERE max_id=$1 AND id=$2 AND NOT (entry->>'mine')::boolean RETURNING id`,[id,messageId,entry]);
  return row?.id||null;
 },
 async edits(id,after,from){
  const rows=await db.many(`SELECT id,entry,edit_seq FROM demo_messages
   WHERE max_id=$1 AND edit_seq>$2 AND id>=$3 ORDER BY edit_seq LIMIT 120`,[id,after,from]);
  return {edits:rows.map(row=>({...row.entry,id:Number(row.id)})),editCursor:Number(rows.at(-1)?.edit_seq||after)};
 },
 async attachment(id,key){
  const row=await db.one(`SELECT a.value AS data FROM demo_messages m
   CROSS JOIN LATERAL jsonb_array_elements(m.entry->'attachments') a
   WHERE m.max_id=$1 AND a.value->'payload'->>'key'=$2 LIMIT 1`,[id,key]);
  return row?.data;
 }
};
