import {formatDate,complaintStatus} from './pure.js';
import {isCurrentOverdue,durationLabel} from './queries.js';
import {workFields,day} from './work-report.js';
import {feedbackLabel} from './case-blocks.js';
import {placeNotes} from './places.js';
import {attachmentSource,attachmentTypes,sourceLabels} from './report-media.js';

const date=v=>v?formatDate(v):'';
const join=items=>items.filter(Boolean).join('   ·   ');
const clean=s=>String(s??'').trim();
const unique=items=>[...new Set(items.filter(Boolean))];

// Break long free-form answers at word boundaries. Measure using the same font,
// size and leading as the final paragraphs, including unbroken strings.
function paragraphs(p,text,width,size){
 const lines=[];
 let value=clean(text);
 while(value){
  let cut=value.length;
  if(p.height(value.slice(0,2000),width,size)>190||value.length>2000){
   let a=1,b=Math.min(value.length,2000);
   while(b-a>1){
    const n=(a+b)>>1;
    if(p.height(value.slice(0,n),width,size)<=190)a=n;
    else b=n;
   }
   cut=a;
   const sep=Math.max(value.lastIndexOf(' ',cut),value.lastIndexOf('\n',cut));
   if(sep>cut*.63)cut=sep;
   if(/[\uD800-\uDBFF]$/u.test(value.slice(0,cut)))cut--;
  }
  lines.push(value.slice(0,cut).trimEnd());
  value=value.slice(cut).trimStart();
 }
 return lines;
}

function formatMatches(value,regNumber){
 const lines=new Map();
 for(const line of value.split('\n')){
  const match=line.match(/^Фото (\d+) · (точное совпадение|похожее изображение) · №([\d-]+) · (житель|исполнитель)$/);
  if(!match){lines.set(line,null);continue;}
  const [,i,kind,number,role]=match;
  const label='Фото '+i+' · '+kind+' · '+(number===regNumber?'это обращение':'обращение №'+number);
  if(!lines.has(label))lines.set(label,new Set());
  lines.get(label).add(role);
 }
 return [...lines].map(([label,roles])=>roles?label+' ('+[...roles].join(' и ')+')':label).join('\n');
}

function photoRows(p,r,images,rows,field){
 const {x,width,block,one,box,colors:{muted,teal,light,ink,amber}}=p;
 const files=r.attachments||[];
 const count={};
 const bySource=new Map();
 for(const file of files){
  const source=attachmentSource(file);
  const title=({citizen:'Житель',executor:'Исполнитель',interim:'Предыдущий ответ',control:'Повторная проверка',clarification:'Уточнение жителя'})[source]||sourceLabels[source];
  const name=file.name||'Имя файла не сохранено';
  if(!images||file.kind!=='image'){
   field(attachmentTypes[file.kind]||'Файл',join([title,file.executor,name,date(file.created_at)]));
   continue;
  }
  count[source]=(count[source]||0)+1;
  if(!bySource.has(source))bySource.set(source,[]);
  bySource.get(source).push({file,title,n:file.photoNumber||count[source]});
 }
 const citizen=bySource.get('citizen')||[],executor=bySource.get('executor')||[];
 const order=[];
 for(let i=0;i<Math.max(citizen.length,executor.length);i++){
  if(citizen[i])order.push(citizen[i]);
  if(executor[i])order.push(executor[i]);
 }
 for(const [key,items] of bySource)if(!['citizen','executor'].includes(key))order.push(...items);
 const cell=(width-12)/2;
 for(let i=0;i<order.length;i+=2){
  const pair=order.slice(i,i+2);
  const frames=pair.map(({file,title,n})=>({
   image:images.get(file.id),title:title+'  ·  Фото '+n,date:date(file.created_at)
  }));
  const h=Math.max(56,...frames.map(f=>f.image?Math.min(127,cell*f.image.height/f.image.width):0));
  const cap=Math.max(...frames.map(f=>p.height(f.title,cell-4,9,true)));
  rows.push({h:h+cap+29,draw(y){
   for(const [j,f] of frames.entries()){
    const left=x+j*(cell+12);
    block(f.title,left,y+4,cell-4,9,j?teal:ink,true);
    const top=y+cap+7;
    box(left,top,cell,h,light);
    if(f.image)p.doc.image(f.image.buffer,left+3,top+3,{fit:[cell-6,h-6],align:'center',valign:'center'});
    else one('Фото недоступно',left,top+h/2-5,cell,9,amber,true,'center');
    one(f.date,left,top+h+3,cell,8.5,muted);
   }
  }});
 }
}

function cardRows(p,r,images){
 const {x,width,block,box,height,one,rule,colors:{body,ink,muted,red,teal,amber,light,danger}}=p;
 const rows=[],w=r.work||{},fields=workFields(r);
 const left=x+120,span=width-120;
 const section=(title,color=teal)=>{
  rows.push({h:22,keep:true,draw(y){
   rule(x,y+5,width);
   one(title,x,y+9,width,9,color,true);
  }});
 };
 function field(label,value,color=body,size=9.7){
  if(!clean(value)||value==='—')return;
  const wide=clean(value).length>310;
  if(wide)section(label.toUpperCase());
  for(const [i,part] of paragraphs(p,value,wide?width:span,size).entries()){
   if(wide){
    rows.push({h:height(part,width,size)+3,draw(y){block(part,x,y+1,width,size,color);}});
    continue;
   }
   const name=i?'Продолжение':label;
   const h=Math.max(height(name,111,8.7,true),height(part,span,size))+4;
   rows.push({h,draw(y){
    block(name,x,y+3,111,8.7,muted,true);
    block(part,left,y+2,span,size,color);
   }});
  }
 }
 const first=r.first_answer||w.firstAt||r.answered_at;
 const elapsed=first&&r.created_at?new Date(first)-new Date(r.created_at):null;
 const late=r.late&&first&&r.due_at;
 const deadline=join([isCurrentOverdue(r)&&'Просрочено: '+p.overdueText(r),late&&'Первый ответ задержан на '+durationLabel(new Date(first)-new Date(r.due_at)),r.work_deadline==='late'&&'Работы выполнены с опозданием']);
 if(deadline){
  const h=height(deadline,width-18,9.3,true)+10;
  rows.push({h,draw(y){
   box(x,y,width,h-2,isCurrentOverdue(r)?danger:'#FFF2DD');
   block(deadline,x+9,y+3,width-18,9.3,isCurrentOverdue(r)?red:amber,true);
  }});
 }
 const dates=[['Поступило',date(r.created_at)],['Срок ответа',date(r.due_at)],
  ['Первый ответ',date(first)||'Нет ответа'],['Закрыто',date(r.closed_at)]];
 if(!r.closed_at)dates[3]=r.rejected_at?['Отклонено',date(r.rejected_at)]:r.answered_at&&date(first)!==date(r.answered_at)?['Итоговый ответ',date(r.answered_at)]:['Назначено',date(r.assigned_at)];
 rows.push({h:43,draw(y){
  box(x,y+1,width,37,light);
  for(const [i,[name,v]] of dates.entries()){
   const l=x+i*width/4;
   if(i)box(l,y+6,.6,25,'#CEDDE5');
   one(name,l+8,y+5,118,8.1,muted);
   one(v||'—',l+8,y+17,118,9.1,i===1&&r.overdue?red:ink,true);
  }
 }});
 field('Проблема',r.description,ink,10.4);
 const address=r.incident_address||'';
 field('Место',join([r.settlement_label&&!address.includes(r.settlement_label)&&r.settlement_label,address,
  r.place_hint&&!address.includes(r.place_hint)&&r.place_hint]));
 const notes=placeNotes(r).filter(note=>!address.includes('Точное место не указано')||!note.startsWith('Точное местоположение'));
 field('Происшествие',join([date(r.incident_at),...notes]));
 for(const note of r.clarifications||[]){
  field(note.citizen?'Уточнение жителя':'Запрос уточнения',join([date(note.date),note.text.replace(/^Запрос: /u,'')]));
 }
 field('Исполнитель',join([r.executor||'Не назначен',r.executor_specialty!==r.category&&r.executor_specialty,
  dates[3][0]!=='Назначено'&&r.assigned_at&&'назначен '+date(r.assigned_at)]));
 if(r.reason)field('Причина отказа',r.reason,amber);
 if(w.interim&&w.interim!==r.answer)field('Промежуточный',join([date(w.interimAt)!==date(first)&&date(w.interimAt),w.interim]));
 if(r.answer)field(w.interim?'Итоговый ответ':'Ответ',r.answer,ink,10.4);
 else if(r.delivered&&!w.interim)field('Ответ','Текст не сохранился в истории.');
 const delivered=join([elapsed!==null&&elapsed>=0&&'До первого ответа: '+durationLabel(elapsed).toLowerCase(),
  r.answered_at&&date(first)!==date(r.answered_at)&&dates[3][0]!=='Итоговый ответ'&&'итоговый ответ '+date(r.answered_at)]);
 field('Рассмотрение',delivered);
 const result=unique([fields['Результат рассмотрения'],fields['Контроль работ'],
  w.feedback&&!(w.feedback==='yes'&&w.stage==='confirmed')&&fields['Подтверждение жителя']]);
 if(result.length||w.due||w.requested||w.reason||w.decision||r.revisions?.length){
  section('РАБОТЫ И ПРОВЕРКА');
  field('Результат',join(result),teal);
  field(w.due?'Срок работ':'Выполнение',join([w.initial&&w.initial!==w.due&&'изначально '+day(w.initial),w.due&&'до '+day(w.due),
    w.startedAt&&'начаты '+date(w.startedAt),w.done&&(w.due?'выполнены ':'')+day(w.done),fields['Соблюдение срока работ'],
    w.moves&&'переносов: '+w.moves]));
  field('Перенос срока',join([w.requested&&'запрошен до '+day(w.requested),w.requestNote,w.moveReason]));
  field('Повторная проверка',join([w.cases>1&&'Проверок: '+w.cases,w.redos&&'Назначено повторных работ: '+w.redos,
   w.reason&&!result.includes(w.reason)&&w.reason,w.comment]));
  field('Запрос модератора',w.question);
  field('Пояснение',w.explanation);
  field('Решение модератора',w.decision);
  if(!r.work_events?.length)field('Даты проверки',join([w.feedbackAt&&'Ответ жителя '+date(w.feedbackAt),w.decisionAt&&'решение '+date(w.decisionAt)]));
  for(const [i,rev] of (r.revisions||[]).entries()){
   field('Доработка '+(i+1),join([date(rev.at),clean(rev.note).replace(/^• /,''),rev.sent&&'Повторно '+date(rev.sent),...(rev.changes||[])]));
  }
 }
 if(r.answered_at||r.rating||r.rating_declined_at||r.rating_expired_at){
  field('Оценка жителя',join([feedbackLabel(r),date(r.rated_at||r.rating_declined_at||r.rating_expired_at),r.rating_comment]),
   r.rating==='unsatisfied'?red:r.rating==='satisfied'?teal:body);
 }
 if(r.attachments?.length||w.matches||w.flagged||w.incomplete){
  section('ВЛОЖЕНИЯ И ПРОВЕРКА ФОТО');
  photoRows(p,r,images,rows,field);
  if(w.matches)field('Совпадения',formatMatches(w.matches,r.reg_number),amber,9.2);
  else if(w.photo&&w.photo!=='none')field('Проверка фото',fields['Проверка фотографий']);
  if(w.flagged&&!w.matches)field('Ранее','Были совпадения фотографий.',amber);
  if(w.incomplete&&w.photo!=='missing')field('Проверка фото','Не все снимки доступны для сравнения.',amber);
  field('Обоснование',w.justification);
 }
 if(r.work_events?.length){
  section('ИСТОРИЯ ДЕЙСТВИЙ');
  const repeated=new Set([r.answer,w.matches,w.decision,w.interim,w.question,w.explanation,w.comment,w.requestNote].filter(Boolean).map(clean));
  for(const event of r.work_events){
   const note=clean(event.note).split(' · ').filter(item=>item!==w.justification).join(' · ');
   field(date(event.at),join([event.actor,event.action,!repeated.has(clean(event.note))&&note]),body,9);
  }
 }
 return rows;
}

export function drawCards(p,groups,images){
 const {x,width,block,one,box,height,colors:{ink,red}}=p;
 let y=p.page('cards');
 for(const g of groups){
  const [color,tint]=g.theme;
  for(const {row:r,anchor} of g.items){
   const rows=cardRows(p,r,images);
   const name=g.label+'   /   '+(r.subcategory||'Без подкатегории');
   const headerHeight=height(name,width-22,10,true)+42;
   const header=continued=>{
    box(x,y,width,headerHeight-4,tint);
    box(x,y,4,headerHeight-4,color);
    one('№'+r.reg_number+(continued||r.continuation?'   /   продолжение':''),x+11,y+5,256,13.3,ink,true);
    one(complaintStatus(r),x+241,y+7,width-252,9.6,isCurrentOverdue(r)?red:color,true,'right');
    block(name,x+11,y+27,width-22,10,color,true);
    y+=headerHeight;
   };
   const full=headerHeight+rows.reduce((n,r)=>n+r.h,0);
   const available=p.bottom-p.pageTop;
   const reserve=full<=available?full:Math.max(available*0.56,headerHeight+rows.slice(0,4).reduce((n,r)=>n+r.h,0));
   if(y!==p.pageTop&&y+reserve>p.bottom)y=p.page('cards');
   p.mark(anchor,y);
   g.bookmark.addItem('№'+r.reg_number+'  ·  '+(r.settlement_label||r.subcategory||''),{top:y-8,left:p.doc.page.width});
   header(false);
   for(const [i,part] of rows.entries()){
    let need=part.h;
    for(let j=i;rows[j]?.keep&&rows[j+1];j++)need+=rows[j+1].h;
    if(y+need>p.bottom){
     y=p.page('cards');
     header(true);
    }
    part.draw(y);
    y+=part.h;
   }
   y+=17;
  }
 }
}
