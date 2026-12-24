import test from 'node:test';
import assert from 'node:assert/strict';
import {responseBlock,splitBlock} from '../bot/case-blocks.js';

test('В карточке виден номер внутри обращения, а не идентификатор ответа',()=>{
 for(const [version_number,label] of [[1,'Первичная версия'],[2,'Версия 2'],[3,'Версия 3']]){
  const response={id:718,status:'review',version_number,body:'Готово'};
  const card=mode=>splitBlock(responseBlock({reg_number:'2026-0010'},response,[],mode)).join('\n');
  assert.ok(card('staff').split('\n').includes(label));
  assert.doesNotMatch(card('staff'),/718/);
  for(const mode of ['citizen','delivery'])assert.ok(!card(mode).includes(label));
 }
});
