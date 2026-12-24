import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {loadOriginal} from './report-media.js';
import db from '../db/index.js';

export async function fingerprint(file){
 try{
  const bytes=await loadOriginal(file);
  const pixels=await sharp(bytes,{limitInputPixels:60000000}).rotate().resize(9,8,{fit:'fill'}).greyscale().removeAlpha().raw().toBuffer();
  let hash='';
  for(let i=0;i<72;i++)if(i%9!==8)hash+=Number(pixels[i]>pixels[i+1]);
  return [createHash('sha256').update(bytes).digest('hex'),hash];
 }catch{return [null,null];}
}
export async function indexPhoto(client,file,id){
 const [sha,hash]=await fingerprint(file);
 await client.query('UPDATE attachments SET file_sha=$2,visual_hash=$3,checked_at=now() WHERE id=$1',[id,sha,hash]);
}
export async function indexLegacy(limit=20){
 const rows=await db.many("SELECT id,object_key AS key FROM attachments WHERE kind='image' AND checked_at IS NULL ORDER BY id LIMIT $1",[limit]);
 for(const row of rows)await indexPhoto(db,row,row.id);
 return rows.length;
}
export async function inspectPhotos(client,response){
 const photos=(await client.query("SELECT * FROM attachments WHERE response_id=$1 AND kind='image' ORDER BY id",[response])).rows;
 if(!photos.length)return {photo:'none'};
 const incomplete=photos.some(p=>!p.file_sha)||(await client.query("SELECT 1 FROM attachments WHERE kind='image' AND file_sha IS NULL LIMIT 1")).rowCount>0;
 const matches=[];
 let exact=false;
 for(const [i,p] of photos.entries()){
  if(!p.file_sha)continue;
  const rows=(await client.query(`SELECT c.reg_number,a.source,a.file_sha=$1 AS exact,a.created_at
   FROM attachments a JOIN complaints c ON c.id=a.complaint_id
   WHERE a.kind='image' AND a.id<$3 AND NOT (a.complaint_id=$4 AND a.object_key=$5 AND a.source='executor' AND a.response_id<>$6) AND (a.file_sha=$1 OR bit_count(a.visual_hash # $2::bit(64))<=5)
   ORDER BY (a.file_sha=$1) DESC NULLS LAST,a.id DESC LIMIT 3`,[p.file_sha,p.visual_hash,p.id,p.complaint_id,p.object_key,response])).rows;
  for(const row of rows){
   exact||=row.exact;
   matches.push('Фото '+(i+1)+' · '+(row.exact?'точное совпадение':'похожее изображение')+' · №'+row.reg_number+' · '+(row.source==='executor'?'исполнитель':'житель'));
  }
 }
 return {photo:exact?'exact':matches.length?'similar':incomplete?'missing':'clear',incomplete,matches:matches.join('\n')};
}
