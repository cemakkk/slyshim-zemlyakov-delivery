import test from 'node:test';
import assert from 'node:assert/strict';
import {responseBlock,splitBlock} from '../bot/case-blocks.js';
import {displayEntry} from '../bot/photo-notice.js';

const c={reg_number:'2026-0009'};
const work={photo:'exact',matches:'Фото 1 · точное совпадение · №2026-0009 · житель'};
const render=(mode,w=work)=>splitBlock(responseBlock(c,{id:5,status:'review',body:'Готово',work:w},[],mode))[0];

test('Дубликат виден перед реквизитами только сотрудникам',()=>{
 const text=render('staff');
 assert.match(text.split('\n')[1],/🔴 Обнаружен дубликат фото/);
 assert.match(text,/Фото 1 полностью совпадает.*житель.*№2026-0009/);
 for(const mode of ['citizen','delivery'])assert.doesNotMatch(render(mode),/дубликат|совпадает|житель/);
});
test('Сходство не означает точное совпадение',()=>{
 const text=render('staff',{photo:'similar',matches:'Фото 2 · похожее изображение · №2026-0009 · исполнитель'});
 assert.match(text,/⚠️ Найдено похожее фото/);
 assert.match(text,/Фото 2 похоже.*исполнитель.*№2026-0009/);
 assert.doesNotMatch(text,/дубликат|полностью совпадает/);
});
test('Старое сообщение отображается с предупреждением без перезаписи',()=>{
 const entry={text:'**🔄 Ответ повторно направлен на согласование по обращению №2026-0009**\nТочное совпадение\n'+work.matches+'\nВерсия ответа: 5'};
 assert.match(displayEntry(entry).text,/🔴 Обнаружен дубликат фото/);
 assert.match(entry.text,/Точное совпадение/);
 assert.equal(displayEntry({...entry,mine:true}).text,entry.text);
});
test('Повтор из другого обращения не помечает видимую пару одинаковой',()=>{
 const text=render('staff',{photo:'exact',matches:'Фото 1 · точное совпадение · №2026-0008 · житель\nФото 1 · точное совпадение · №2026-0008 · исполнитель'});
 assert.match(text,/ℹ️ Совпадение с другим обращением/);
 assert.match(text,/№2026-0008 \(житель и исполнитель\)/);
 assert.doesNotMatch(text,/🔴/);
 const saved=render('staff').replace('прислал житель по обращению №2026-0009','прислал житель по обращению №2026-0008');
 assert.match(displayEntry({text:saved}).text,/ℹ️ Совпадение с другим обращением/);
});
