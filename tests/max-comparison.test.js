import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {sendComparisons,selectPairs} from '../bot/max-comparison.js';

const rows=[{citizen:'a',executor:'x',score:0},{citizen:'b',executor:'x',score:2}];
test('MAX выбирает точное совпадение и отправляет обе фотографии одним JPEG',async t=>{
 assert.equal(selectPairs(rows)[0].left,2);
 const api={raw:{uploads:{getUploadUrl:async({type})=>{
  assert.equal(type,'image');
  return {url:'https://example.invalid'};
 }}}};
 t.mock.method(globalThis,'fetch',async(url,{body})=>{
  const file=body.get('data');
  assert.equal(file.type,'image/jpeg');
  const img=sharp(Buffer.from(await file.arrayBuffer()));
  const {width,height}=await img.metadata();
  assert.equal(width,1600);assert.equal(height,810);
  const pixels=await img.raw().toBuffer();
  const pixel=(x,y)=>pixels[(width*y+x)*3];
  assert.ok(pixel(400,440)>240&&pixel(1200,440)<10);
  assert.ok(pixel(37,23)>150);
  return Response.json({photos:{sample:{token:'test'}}});
 });
 const sent=[];
 const load=({key})=>sharp({create:{width:50,height:50,channels:3,background:key==='b'?'red':'blue'}}).png().toBuffer();
 const failed=await sendComparisons(api,(...args)=>sent.push(args),{number:'2026-0009'},assert.fail,async()=>rows,load);
 assert.equal(failed,false);
 assert.equal(sent.length,1);
 assert.match(sent[0][0],/жителя №2.*исполнителя №1/);
 assert.equal(sent[0][2][0].type,'image');
});
