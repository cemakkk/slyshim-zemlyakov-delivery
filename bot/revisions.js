import {day,kinds} from './work-report.js';

export const reasons={
 missing:'Не хватает фотографии результата',wrong:'Фотографии не подтверждают результат',
 duplicate:'Дублирующиеся фотографии',text:'Недостаточно подробный ответ',
 kind:'Неверный результат рассмотрения',date:'Неверная дата',delay:'Не обоснован срок работ',other:'Другое'
};
export function validPhotoReason(value){
 return typeof value==='string'&&value.trim().length>=5&&value.trim().length<=500;
}

export function compareRevision(previous,oldFiles,current,newFiles){
 const before=previous.work,after=current.work;
 const changes=[],issues=[];
 const key=f=>f.file_sha||f.object_key;
 const rest=[...oldFiles],added=[];
 for(const file of newFiles){
  const i=rest.findIndex(f=>f.kind===file.kind&&key(f)===key(file));
  if(i<0)added.push(file);
  else rest.splice(i,1);
 }
 const clean=v=>v.trim().replace(/\s+/gu,' ');
 const edited=clean(previous.body)!==clean(current.body);
 const outcome=before.kind!==after.kind;
 const date=w=>w.done||w.due;
 const changedDate=date(before)!==date(after)||!!before.done!==!!after.done;
 const reasonChanged=clean(before.photoReason||'')!==clean(after.photoReason||'');
 const explained=reasonChanged&&validPhotoReason(after.photoReason)&&!newFiles.some(f=>f.kind==='image');
 if(reasonChanged)changes.push(after.photoReason?'Уточнена причина отсутствия фото':'Убрана причина отсутствия фото');
 if(edited)changes.push('Изменён текст ответа');
 if(outcome)changes.push('Результат · '+(kinds[before.kind]||'без результата')+' → '+kinds[after.kind]);
 if(changedDate)changes.push('Дата · '+(day(date(before))||'—')+' → '+(day(date(after))||'—'));
 if(rest.length)changes.push('Удалено вложений · '+rest.length);
 if(added.length)changes.push('Добавлено вложений · '+added.length);
 const fresh=added.some(f=>f.kind==='image'&&!oldFiles.some(o=>key(o)===key(f)));
 const removed=rest.some(f=>f.kind==='image');
 const required=previous.work.reasons||[];
 if(!changes.length)issues.push('Ответ не изменён. Исправьте замечания модератора.');
 if(required.some(r=>['text','delay'].includes(r))&&!edited)issues.push('Уточните текст ответа.');
 if(required.includes('kind')&&!outcome)issues.push('Измените результат рассмотрения.');
 if(required.includes('date')&&!changedDate)issues.push('Исправьте дату.');
 if(required.includes('missing')&&!fresh&&!explained)issues.push('Добавьте новую фотографию результата или поясните её отсутствие.');
 if(required.includes('wrong')&&!(removed&&(fresh||explained)))issues.push('Замените неподходящую фотографию.');
 if(required.includes('duplicate')&&!(removed&&(explained||newFiles.some(f=>f.kind==='image'))))issues.push('Удалите дубликат и оставьте фото результата.');
 return {changes,issues};
}
