import {workFields} from './work-report.js';
import {renderPdf} from './report-pdf.js';
import {mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {complaintStatus,formatDate} from './pure.js';
import {groupOf,isCurrentOverdue,statusGroups,dateBases,feedbackIndicators,timeIndicators,reportGroups,monthlyExplanation,monthlyIndicators} from './queries.js';
import {toCsv} from './export.js';
import {feedbackLabel} from './case-blocks.js';
import {placeTypes} from './places.js';
import {attachmentCaption,attachmentSource,attachmentTypes,pdfPartLimit,preparePhotos} from './report-media.js';

const date=value=>value?formatDate(value):'—';
const outcome=row=>{
 if(['redo','dispute','explanation'].includes(row.work?.stage))return 'Результат оспорен';
 if(row.work?.interimAt&&!row.answered_at)return 'Предоставлен промежуточный ответ';
 if(row.status==='rejected')return 'Отклонено модератором';
 if(row.delivered||row.answered_at||row.status==='answered')return row.late?'Ответ предоставлен с нарушением срока':'Ответ предоставлен';
 return complaintStatus(row);
};
const durationMs=row=>{const first=row.first_answer||row.answered_at;return first&&first>=row.created_at?first-row.created_at:null;};
const decimal=value=>value===null||value===undefined?'':String(value).replace('.',',');
const yesNo=flag=>flag?'Да':'Нет';
const countBySource=(row,source)=>(row.attachments||[]).filter(file=>attachmentSource(file)===source).length;
function record(row,detail){
 const basic={
  'Номер обращения':row.reg_number,'Группа':statusGroups[groupOf(row.status,row.work)].label,'Статус':complaintStatus(row),
  'Категория':row.category,'Подкатегория':row.subcategory,'Населённый пункт':row.settlement_label||'',
  'Поступило':date(row.created_at),'Срок ответа':date(row.due_at),'Исполнитель':row.executor||'Не назначен',
  'Дата ответа':date(row.answered_at),'Результат':outcome(row),'Текущая просрочка':yesNo(isCurrentOverdue(row)),'Просрочен первый ответ':yesNo(row.overdue),
  'Ответ с нарушением срока':(row.first_answer||row.answered_at)?yesNo(row.late):'','Оценка':feedbackLabel(row),
  'Вложения гражданина':countBySource(row,'citizen'),'Вложения уточнений':countBySource(row,'clarification'),
  'Вложения исполнителя':countBySource(row,'executor'),'Вложения неизвестного источника':countBySource(row,'unknown'),
  'Вложения всего':row.files??row.attachments?.length??0
 };
 if(detail)Object.assign(basic,{'Тип места':placeTypes[row.place_type]?.label||'','Адрес происшествия':row.incident_address,
  'Объект происшествия':row.place_object||'','Дополнительный ориентир':row.place_hint||'',
  'Масштаб проблемы':row.place_scope==='whole'?placeTypes[row.place_type]?.whole||'Вся территория':'',
  'Точное место неизвестно':row.place_scope?yesNo(row.place_scope==='uncertain'):'',
  'Описание':row.description,'Уточнения':(row.clarifications||[]).map(note=>date(note.date)+' · '+note.text).join('\n'),
  'Дата происшествия':date(row.incident_at),'Дата назначения':date(row.assigned_at),'Дата закрытия':date(row.closed_at),
  'Специализация исполнителя':row.executor_specialty||'','Предоставленный ответ':row.answer||'',
  'Причина отклонения':row.reason||'','Комментарий к оценке':row.rating_comment||'',
  'Дата оценки':date(row.rated_at),'Рассмотрение, мин.':durationMs(row)===null?'':decimal(Math.round(durationMs(row)/600)/100),
  'Задержка ответа, мин.':row.late?decimal(Math.round(((row.first_answer||row.answered_at)-row.due_at)/600)/100):'',
  'Имена, типы и источники вложений':(row.attachments||[]).map(file=>[
   attachmentTypes[file.kind]||'Файл',file.name||'Имя файла не сохранено',attachmentCaption(file)].join(' · ')).join('\n')});
 return {...basic,...workFields(row,detail),'Вложения прошлых ответов':countBySource(row,'interim'),'Вложения проверки':countBySource(row,'control')};
}
function csvContext({period='За всё время',basis='received',selection=[],source='Все обращения',formedAt,reportId}={}){
 return {'Источник выборки':source,'Период отчёта':period,'Основание периода':dateBases[basis],
  'Дата формирования':formedAt?date(formedAt):'','Идентификатор формирования':reportId||'',
  'Фильтры':selection.join(' | ')||'Все обращения'};
}
export function complaintsCsv(report,detail,settings){
 const context=csvContext(settings);
 return toCsv(Object.values(report.buckets).flat().map(row=>({...record(row,detail),...context})),
  [...Object.keys(record({status:'new'},detail)),...Object.keys(context)],';');
}
export function statisticsCsv(report,settings){
 const rows=[],context=csvContext(settings);
 const append=(section,name,value,unit='')=>rows.push({
  'Раздел':section,'Показатель':name,'Значение':value,'Единица измерения':unit
 });
 for(const [key,value] of Object.entries(context))append('Параметры отчёта',key,value);
 for(const [label,value] of report.headerMetrics)append('Общая статистика',label,value,'шт.');
 const appendTime=(section,prefix,metrics)=>{
  for(const [label,key] of timeIndicators){
   const value=metrics[key];
   append(section,prefix+label,key==='count'?value:value===null?'Недостаточно данных':decimal(Math.round(value/600)/100),key==='count'?'шт.':'мин.');
  }
 };
 for(const [name,value] of report.workMetrics||[])append('Контроль работ',name,value,'шт.');
 appendTime('Сроки','',report.timing);
 append(reportGroups.monthly,'Правила расчёта',monthlyExplanation);
 for(const [label,key,unit] of feedbackIndicators)append('Оценки',label,decimal(report.feedback[key]),unit);
 for(const [key,items] of Object.entries(report.groups)){
  for(const [label,value,feedback] of items){
   if(key.startsWith('work_')){for(const [name,v] of feedback)append(reportGroups[key],label+' · '+name,v,'шт.');}
   else if(key==='monthly'){
    for(const [indicator,id,unit] of monthlyIndicators){
     const metric=feedback[id];
     append(reportGroups[key],label+' · '+indicator,metric===null?'Недостаточно данных':
      decimal(unit==='мин.'?Math.round(metric/600)/100:metric),unit);
    }
   }else if(feedback&&key.startsWith('time_'))appendTime(reportGroups[key],label+' · ',feedback);
   else if(feedback){
    for(const [indicator,id,unit] of feedbackIndicators)append(reportGroups[key],label+' · '+indicator,decimal(feedback[id]),unit);
   }else append(reportGroups[key],label,value,'шт.');
  }
 }
 return toCsv(rows,Object.keys(rows[0]),';');
}
const groupedRows=rows=>Object.fromEntries(Object.keys(statusGroups).map(k=>[k,rows.filter(row=>groupOf(row.status,row.work)===k)]));
function splitRecord(row){
 const files=row.attachments||[];
 if(files.length<2)throw new Error('Одна запись превышает размер файла. Уточните отбор или отключите фотографии.');
 const counters={};
 const numbered=files.map(file=>{
  if(file.kind!=='image'||file.photoNumber)return file;
  const source=attachmentSource(file);
  counters[source]=(counters[source]||0)+1;
  return {...file,photoNumber:counters[source]};
 });
 const half=Math.floor(numbered.length/2);
 return [{...row,attachments:numbered.slice(0,half)},
  {...row,attachments:numbered.slice(half),continuation:true}];
}
export async function complaintsPdfParts(report,options={}){
 const withPhotos=options.detail===true&&options.photos!==false;
 const limit=options.limit||pdfPartLimit;
 const rows=Object.values(report.buckets).flat();
 const formedAt=options.formedAt||new Date();
 const reportId=options.reportId||randomUUID().split('-')[0];
 const photos=new Map(),temporary=[];
 const count=rows.reduce((sum,row)=>sum+(row.attachments||[]).filter(file=>file.kind==='image').length,0);
 const directory=withPhotos&&count>25?await mkdtemp(join(tmpdir(),'slyshim-pdf-')):null;
 async function render(items,part){
  const images=withPhotos?new Map():null;
  if(images)for(const row of items)for(const file of row.attachments||[]){
   const image=photos.get(file.id);
   if(image)images.set(file.id,image.path?{...image,buffer:await readFile(image.path)}:image);
  }
  return renderPdf({...report,buckets:groupedRows(items)},{...options,formedAt,reportId,images,part});
 }
 const batches=[];
 async function fit(items){
  const measured=await render(items,{index:9999,total:9999,rows:items.length});
  if(measured.length<=limit){batches.push(items);return;}
  if(items.length>1){
   const half=Math.floor(items.length/2);
   await fit(items.slice(0,half));
   await fit(items.slice(half));
  }else{
   if(!items.length)throw new Error('Параметры отчёта превышают размер файла.');
   for(const fragment of splitRecord(items[0]))await fit([fragment]);
  }
 }
 try{
  const candidates=[];
  let current=[],bytes=0;
  for(const row of rows){
   let size=2048+Buffer.byteLength([row.description,row.answer,...(row.clarifications||[]).map(item=>item.text)].filter(Boolean).join(' '));
   if(withPhotos){
    const prepared=await preparePhotos({rows:[row]},options);
    for(const [id,image] of prepared){
     if(!image)continue;
     size+=image.buffer.length;
     if(!directory){photos.set(id,image);continue;}
     const path=join(directory,String(temporary.length)+'.jpeg');
     temporary.push(path);
     await writeFile(path,image.buffer);
     photos.set(id,{path,width:image.width,height:image.height});
    }
   }
   if(current.length&&bytes+size>limit-32768){candidates.push(current);current=[];bytes=0;}
   current.push(row);
   bytes+=size;
  }
  if(current.length||!candidates.length)candidates.push(current);
  if(candidates.length===1){
   const full=await render(candidates[0],null);
   if(full.length<=limit)return [full];
  }
  for(const items of candidates)await fit(items);
  const parts=[];
  for(const [index,items] of batches.entries()){
   const buffer=await render(items,{index:index+1,total:batches.length,rows:items.length});
   if(buffer.length>limit)throw new Error('Часть отчёта превышает размер файла.');
   parts.push(buffer);
  }
  return parts;
 }finally{
  await Promise.allSettled(temporary.map(path=>unlink(path)));
  if(directory)await rmdir(directory).catch(error=>console.warn('Не удалён временный каталог PDF:',error.code));
 }
}
export async function complaintsPdf(report,options={}){
 const [first,...rest]=await complaintsPdfParts(report,options);
 if(rest.length)throw new Error('Результат состоит из нескольких PDF-файлов.');
 return first;
}
