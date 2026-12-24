import PDFDocument from 'pdfkit';
import {createRequire} from 'node:module';
import {join,dirname} from 'node:path';
import {formatDate,complaintStatus} from './pure.js';
import {dateBases,durationLabel,groupOf,isCurrentOverdue} from './queries.js';
import {feedbackLabel} from './case-blocks.js';
import {checks,day,deadlines,deadlineOf,stages,stageOf} from './work-report.js';
import {drawCards} from './report-cards.js';

const fonts=join(dirname(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/package.json')),'ttf');
const ink='#142F46',body='#243F54',muted='#506779',teal='#006E66',red='#B32C39',amber='#935407';
const paper='#FFFFFF',line='#D3DFE4',light='#F0F5F7',danger='#FDEDEF';
const colors={ink,body,muted,teal,red,amber,paper,line,light,danger};
const palette=[
 ['#185D93','#E7F1FB'],['#047565','#DEF3ED'],['#684998','#F0EAFB'],
 ['#8E560D','#FDF0D9'],['#006C86','#DFF3F8'],['#97416B','#F9E8F0']
];
const category=r=>r.category||'Не указана';
const theme=(label,i)=>{
 const types=[/дорог|транспорт/i,/благоустрой/i,/жкх|коммунал/i,/эколог/i];
 const index=types.findIndex(re=>re.test(label.toLowerCase()));
 return palette[index===-1?(i+4)%palette.length:index];
};
const date=d=>d?formatDate(d):'—';
const short=d=>d?date(d).slice(0,10):'—';
const pct=v=>v==null?'—':String(v).replace('.',',')+'%';
const time=v=>v==null?'—':durationLabel(v).replace('Менее минуты','< 1 мин.');
const parts=items=>items.filter(Boolean).join('  ·  ');
const pageTop=55,bottom=790,x=36,width=523;
const groupName=r=>r.work?.stage==='verify'?'Ожидает подтверждения':complaintStatus(r);
const overdueLabels=r=>[r.overdue&&'ответ до '+short(r.due_at),deadlineOf(r)==='overdue'&&'работы до '+day(r.work?.due)].filter(Boolean);
const overdueText=r=>overdueLabels(r).join(', ');

// All coordinates are in A4 points. The registry links and page references are
// resolved after the last card, so long comments and photos can flow freely.
function pageLayout(doc,options,sections){
 const {formedAt,reportId,part,detail}=options;
 const pages=[],destinations=new Map(),references=[];
 const font=(size,bold)=>doc.font(bold?'bold':'normal').fontSize(size);
 function rule(left,y,w,color=line,weight=.65){
  doc.save().lineWidth(weight).moveTo(left,y).lineTo(left+w,y).strokeColor(color).stroke().restore();
 }
 function box(left,y,w,h,color){doc.rect(left,y,w,h).fill(color);}
 function one(text,left,y,w,size=10,color=body,bold=false,align='left'){
  let value=String(text??'').replace(/\s+/gu,' ').trim();
  font(size,bold);
  if(doc.widthOfString(value)>w){
   let a=0,b=value.length;
   while(b-a>1){
    const n=(a+b)>>1;
    if(doc.widthOfString(value.slice(0,n)+'…')<=w)a=n;
    else b=n;
   }
   value=value.slice(0,a).replace(/[\uD800-\uDBFF]$/u,'')+'…';
  }
  const pad=w-doc.widthOfString(value);
  doc.fillColor(color).text(value,left+(align==='right'?pad:align==='center'?pad/2:0),y,{lineBreak:false});
 }
 function height(text,w,size=10,bold=false,gap=1.6){
  return Math.ceil(font(size,bold).heightOfString(String(text),{width:w,lineGap:gap}));
 }
 function block(text,left,y,w,size=10,color=body,bold=false,gap=1.6){
  font(size,bold).fillColor(color).text(String(text),left,y,{width:w,lineGap:gap});
  return Math.ceil(doc.y);
 }
 function mark(name,y=0){
  doc.addNamedDestination(name,'XYZ',0,Math.max(0,y-8),null);
  destinations.set(name,pages.length);
 }
 function ref(name,left,y,w,color=teal){
  references.push({page:pages.length-1,name,left,y,w,color});
 }
 function link(name,left,y,w,h){doc.goTo(left,y,w,h,name);}
 function page(section){
  doc.addPage();
  pages.push(section);
  box(x,22,4,14,teal);box(x+7,25,4,11,'#3DAB98');box(x+14,19,4,17,ink);
  one('СЛЫШИМ ЗЕМЛЯКОВ',x+26,22,165,10,ink,true);
  let right=x+width;
  for(const [id,title] of [...sections].reverse()){
   const w=font(9,true).widthOfString(title)+1;
   right-=w;
   one(title,right,23,w,9,id===section?teal:muted,true);
   if(id===section)rule(right,43,w,teal,2.4);
   link(id,right-3,16,w+6,25);
   right-=19;
  }
  rule(x,44,width);
  if(!destinations.has(section)){
   mark(section);
   doc.outline.addItem(sections.get(section),{fit:true});
  }
  return pageTop;
 }
 function finish(){
  for(const [i,section] of pages.entries()){
   doc.switchToPage(i);
   rule(x,803,width);
   one(parts([detail?'Подробный отчёт':'Сводный отчёт',date(formedAt)+' МСК',reportId,part&&'Часть '+part.index+' из '+part.total]),x,811,402,8.2,muted);
   one(sections.get(section)+'    '+(i+1)+' / '+pages.length,x+400,810,123,8.8,ink,true,'right');
  }
  for(const r of references){
   doc.switchToPage(r.page);
   one(destinations.get(r.name),r.left,r.y,r.w,9.5,r.color,true,'right');
  }
 }
 return {doc,page,mark,ref,link,finish,rule,box,one,height,block,x,width,pageTop,bottom,colors,groupName,overdueText};
}

function prepareEntries(report,selection=[]){
 const names=new Map(report.groups.category.map(([label],i)=>[label,{label,theme:theme(label,i),items:[]}]));
 let index=0;
 for(const row of Object.values(report.buckets).flat()){
  const label=category(row);
  if(!names.has(label))names.set(label,{label,theme:theme(label,names.size),items:[]});
  const group=names.get(label);
  group.items.push({row,theme:group.theme,index,anchor:'record-'+index++});
 }
 const groups=[...names.values()].filter(g=>g.items.length);
 groups.forEach((g,i)=>{g.anchor='category-'+i;});
 // Group by subject. Show overdue and open cases first, then concise and
 // extended records. A user-selected sort takes precedence over record size.
 const sorted=selection.some(item=>item.startsWith('Сортировка:'));
 function priority({row}){
  if(isCurrentOverdue(row))return 0;
  if(groupOf(row.status,row.work)!=='completed')return 1;
  return !sorted&&(row.work_events?.length||row.attachments?.length)?3:2;
 }
 for(const g of groups)g.items.sort((a,b)=>priority(a)-priority(b));
 return groups;
}

function overview(p,report,groups,options){
 const {one,box,rule,block,page,link,ref,height}=p;
 const {period,basis='received',selection=[],source='Все обращения',part,detail}=options;
 const {total,feedback:f,timing:t}=report;
 const heads=new Map(report.headerMetrics);
 const count=label=>heads.get(label)??0;
 const overdue=count('Текущие просроченные');
 let y=page('overview');
 one('Обращения граждан',x,y,width-110,24,ink,true);
 one('КОСТРОМСКАЯ ОБЛАСТЬ',x+323,y+10,200,9,teal,true,'right');
 y+=37;
 const context=[period||'За всё время',dateBases[basis],source];
 y=block(parts(context),x,y,width,10,muted)+10;
 if(part)y=block('Часть '+part.index+' из '+part.total+'   /   В части '+part.rows+' записей и фрагментов. Показатели по всей выборке.',x,y,width,9,muted)+6;
 if(selection.length)y=block(selection.join('   •   '),x,y,width,9.5,teal,true)+8;
 const stats=[['Всего',total],['Новые',count('Необработанные')],['Актуальные',count('Актуальные')],['Завершены',count('Завершённые')],['Просрочены',overdue]];
 const col=width/5;
 box(x,y,width,66,ink);
 for(const [i,[title,n]] of stats.entries()){
  const left=x+i*col;
  if(i===4)box(left,y,col,66,overdue?red:teal);
  else if(i)box(left,y+13,0.65,40,'#426076');
  one(n,left+12,y+7,col-18,n>99999?17:22,paper,true);
  one(title,left+12,y+40,col-14,9,i===4?paper:'#D9E7F3',true);
 }
 y+=76;
 if(!total){
  block('По выбранным параметрам обращений нет. Измените период или фильтры.',x,y+20,width,13,ink,true);
  return;
 }
 y=block('Просроченные входят в общее число обращений. Учитывается срок первого ответа или выполнения работ.',x,y,width,8.7,muted)+14;
 const items=groups.flatMap(g=>g.items);
 const late=items.filter(o=>isCurrentOverdue(o.row));
 const urgent=late.length?late:items.filter(o=>o.row.waiting);
 const maxAlerts=3;
 if(urgent.length){
  const shown=urgent.slice(0,maxAlerts);
  const color=late.length?red:amber;
  one(late.length?'Просроченные обращения':'Ожидают назначения',x,y,335,13,color,true);
  one(urgent.length>maxAlerts?'Показано '+shown.length+' из '+urgent.length:'Открыть в '+(detail?'карточках':'реестре')+'  →',x+325,y+3,198,9,muted,false,'right');
  link(shown[0].anchor,x+325,y,198,20);
  y+=22;
  for(const {row,anchor} of shown){
   const labels=late.length?overdueLabels(row):['Нет исполнителя'];
   const h=28+(labels.length-1)*13;
   box(x,y,width,h,late.length?danger:'#FDF4E5');box(x,y,3,h,color);
   const center=y+h/2-6;
   one('№'+row.reg_number,x+10,center,88,9.4,color,true);
   one(row.settlement_label||row.category,x+103,center,117,9.3,ink);
   one(row.executor||'Не назначен',x+224,center,119,9.3,ink);
   labels.forEach((v,i)=>one(v,x+345,y+8+13*i,167,9.1,color,true,'right'));
   link(anchor,x,y,width,h);y+=h+2;
  }
  y+=12;
 }
 const next=()=>{y=page('overview');};
 const cap=6;
 const buckets=report.groups.category;
 const categories=buckets.length<=cap?buckets:[...buckets.slice(0,cap-1),['Прочие категории',buckets.slice(cap-1).reduce((a,r)=>a+r[1],0)]];
 if(y+categories.length*24+52>bottom)next();
 one('По категориям',x,y,260,14,ink,true);
 one('Всего',x+385,y+5,47,8.7,muted,true,'right');
 one('Открыто',x+435,y+5,50,8.7,muted,true,'right');
 one('Доля',x+485,y+5,38,8.7,muted,true,'right');
 y+=24;
 const openByCategory=new Map();
 for(const r of report.rows)if(groupOf(r.status,r.work)!=='completed'){
  openByCategory.set(category(r),(openByCategory.get(category(r))||0)+1);
 }
 const anchors=new Map(groups.map(g=>[g.label,g.anchor]));
 for(const [i,[label,n]] of categories.entries()){
  const [color]=theme(label,i);
  const h=Math.max(24,height(label,247,9.4,true)+8);
  block(label,x,y+4,247,9.4,color,true);
  box(x+256,y+h/2-4,128,7,light);
  box(x+256,y+h/2-4,128*n/total,7,color);
  one(n,x+388,y+h/2-7,44,10,ink,true,'right');
  const open=i===cap-1&&buckets.length>cap?buckets.slice(i).reduce((a,[name])=>a+(openByCategory.get(name)||0),0):openByCategory.get(label)||0;
  one(open,x+435,y+h/2-7,50,9.5,ink,false,'right');
  one(pct(Math.round(1000*n/total)/10),x+486,y+h/2-7,37,9.5,muted,false,'right');
  if(anchors.has(label))link(anchors.get(label),x,y,width,h);
  y+=h;rule(x,y-1,width);
 }
 y+=18;
 const lateCount=count('Ответы с нарушением срока');
 const wait=count('Ожидают назначения / переназначения');
 const replies=[
  ['В расчёте',t.count],['Среднее время',time(t.average)],['Медиана',time(t.median)],['Быстрее всего',time(t.minimum)],
  ['Дольше всего',time(t.maximum)],['Ответили с опозданием',lateCount,lateCount?red:null],
  ['Ожидают назначения',wait,wait?amber:null],['Отклонено',count('Отклонено')]
 ];
 const ratings=[
  ['Удовлетворены',pct(f.satisfaction),teal],['Доля оценённых ответов',pct(f.coverage)],
  ['Оценено из полученных',f.rated+' из '+f.delivered],['Положительных оценок',f.positive],['Отрицательных оценок',f.negative,f.negative?red:null],
  ['Ожидают оценки',f.waiting],['Отказались оценивать',f.declined],['Срок оценки истёк',f.expired],
  ...(f.unknown?[['Без оценки, причина неизвестна',f.unknown]]:[])
 ];
 if(y+Math.max(ratings.length,replies.length)*19+76>bottom)next();
 for(const [i,title] of ['Первый ответ','Оценки жителей'].entries()){
  const left=x+270*i;
  one(title,left,y,250,13,ink,true);
  rule(left,y+21,253,teal,1.3);
  const metrics=i?ratings:replies;
  for(const [k,[label,value,color]] of metrics.entries()){
   const top=y+25+k*19;
   if(k%2===0)box(left,top,253,19,light);
   one(label,left+6,top+3,168,9.2,body);
   one(value,left+163,top+3,83,9.4,color||ink,true,'right');
  }
 }
 y+=Math.max(ratings.length,replies.length)*19+33;
 y=block('Время отсчитывается от регистрации до первого ответа, включая промежуточный. Удовлетворённость рассчитана только по полученным оценкам.',x,y,width,8.6,muted)+9;
 if(y+34<=bottom){
  const top=Math.max(y,bottom-41);
  rule(x,top,width);
  one('Реестр по категориям   →',x,top+10,205,10.5,teal,true);
  one(detail?'Нажмите на номер для перехода к карточке.':'Статусы, исполнители и сроки обращений.',x+163,top+12,268,8.7,muted,false,'right');
  one('стр.',x+448,top+12,56,9,teal,true,'right');
  ref('register',x+487,top+11,34);
  link('register',x,top,width,31);
 }
}

function control(p,report){
 const {page,one,block,box,rule}=p;
 let y=page('control');
 one('Контроль выполнения работ',x,y,width,21,ink,true);
 y+=34;
 const metrics=new Map(report.workMetrics);
 const section=(title,labels)=>[title,labels.map(key=>[key,metrics.get(key)??0])];
 const cards=[
  section('Организация работ',['Работы запланированы','Работы начаты','Частичное выполнение','Ожидают согласования','Открытые работы со сроком','Просроченные работы','Согласованные переносы','Перенос ожидает решения']),
  section('Результат',['Заявлено о выполнении','Из них без плановой даты','Из них в срок','Из них с опозданием','Подтверждено жителем','Ожидают подтверждения','Без подтверждения','Устранение невозможно']),
  section('Доработка и повторная проверка',['Возвраты ответов на доработку','Повторно отправленные ответы','Повторные проверки открыты','Всего повторных проверок','Назначено повторных работ','Проверки решены модератором']),
  section('Проверка фото и пояснения',['Оспорены фотографии','Были совпадения фото','Неполная проверка фото','Дано разъяснение'])
 ];
 for(let i=0;i<cards.length;i+=2){
  for(const [j,[title,rows]] of cards.slice(i,i+2).entries()){
   const left=x+j*270;
   const [tone,bg]=palette[i+j];
   box(left,y,253,23,bg);
   one(title,left+7,y+5,240,10.4,tone,true);
   for(const [k,[label,value]] of rows.entries()){
    const top=y+24+k*17;
    const alert=value&&['Просроченные работы','Из них с опозданием','Повторные проверки открыты'].includes(label);
    one(label,left+7,top+2,208,9.2,alert?red:body);
    one(value,left+210,top+2,36,9.5,alert?red:ink,true,'right');
    rule(left,top+16,253,line,.4);
   }
  }
  y+=36+Math.max(cards[i][1].length,cards[i+1][1].length)*17;
 }
 y=block('Дата выполнения указана исполнителем. Переносы и проверки считаются по событиям. У одного обращения может быть несколько проверок.',x,y,width,8.6,muted)+16;
 const monthly=report.groups.monthly||[];
 const headers=['Месяц','Поступило','Завершено','Просрочено','Среднее','Медиана','Довольны'];
 const widths=[76,64,69,76,80,76,82];
 function cells(values,top,head=false){
  let left=x;
  values.forEach((v,i)=>{
   one(v,left+5,top+6,widths[i]-10,head?8.3:9,head?paper:i===3&&+v>0?red:ink,head||!i||i===3,i?'right':'left');
   left+=widths[i];
  });
 }
 function monthHead(){
  one('Динамика по месяцам',x,y,width,13,ink,true);y+=22;
  box(x,y,width,23,ink);cells(headers,y,true);y+=23;
 }
 if(monthly.length){
  monthHead();
  for(const [i,[month,,m]] of monthly.entries()){
   if(y+23+(i===monthly.length-1?48:0)>bottom){y=page('control');monthHead();}
   if(i%2===0)box(x,y,width,23,light);
   const [year,num]=month.split('-');
   const name=['Янв','Фев','Мар','Апр','Май','Июн','Июл','Авг','Сен','Окт','Ноя','Дек'][Number(num)-1];
   cells([name+' '+year,m.received,m.completed,m.overdue,time(m.average),time(m.median),pct(m.satisfaction)],y);
   y+=23;
  }
  y=block('Просрочено — нет первого ответа на конец периода. Среднее и медиана показывают время до первого ответа. «Довольны» — доля положительных оценок. Прочерк означает, что данных нет.',x,y+6,width,8.5,muted)+16;
 }
 const load=report.groups.load||[];
 if(load.length){
  const title=()=>{one('Активные поручения по исполнителям',x,y,width,13,ink,true);y+=23;};
  for(let i=0;i<load.length;i+=2){
   if(y+44>bottom){y=page('control');title();}
   else if(i===0)title();
   for(const [j,[name,n]] of load.slice(i,i+2).entries()){
    const left=x+270*j;
    rule(left,y+20,253);
    one(name,left,y+3,212,9.4,body);one(n,left+211,y+3,36,10,teal,true,'right');
   }
   y+=21;
  }
 }
}

function summaryWork(r){
 const w=r.work||{};
 const stage=stages[stageOf(r)];
 const feedback=w.stage==='confirmed'&&w.feedback==='yes'?'':checks[w.feedback];
 return parts([stage,w.due&&'Срок работ '+day(w.due),w.done&&'Выполнено '+day(w.done),
  w.done&&deadlines[r.work_deadline],feedback]);
}

function register(p,groups,detail){
 const {page,mark,one,block,height,box,rule,link,ref,doc}=p;
 let y;
 function head(){
  y=page('register');
  one('Реестр обращений',x,y,width,21,ink,true);
  y+=33;
  one(detail?'Нажмите на строку, чтобы перейти к карточке. Просроченные обращения выделены красным.':
   'В каждой категории сначала указаны просроченные и открытые обращения.',x,y,width,9.3,muted);
  y+=23;
  for(const [label,start,w] of [['НОМЕР / ДАТА',9,86],['МЕСТО И ТЕМА',101,145],['ИСПОЛНИТЕЛЬ',259,101],[detail?'СТАТУС И СРОКИ':'СТАТУС И ОЦЕНКА',365,128]]){
   one(label,x+start,y,w,8,muted,true);
  }
  if(detail)one('СТР.',x+487,y,31,8,muted,true,'right');
  y+=15;
 }
 head();
 for(const group of groups){
  const [color,tint]=group.theme;
  const band=continued=>{
   if(!continued){
    mark(group.anchor,y);
    group.bookmark=doc.outline.addItem(group.label,{top:y,left:doc.page.width});
   }
   const label=group.label+(continued?'  /  продолжение':'');
   const h=Math.max(26,height(label,width-76,10.6,true)+10);
   box(x,y,width,h,tint);box(x,y,3,h,color);
   block(label,x+9,y+5,width-76,10.6,color,true);
   one(group.items.length,x+width-57,y+5,45,10.5,color,true,'right');
   y+=h;
  };
  for(const [i,{row:r,anchor}] of group.items.entries()){
   const urgent=isCurrentOverdue(r);
   const completed=groupOf(r.status,r.work)==='completed';
   const status=groupName(r);
   const alert=urgent?'Просрочено':r.late?'Поздний ответ':'';
   const statusColor=urgent?red:r.late||r.status==='rejected'?amber:completed?teal:ink;
   const due=urgent?overdueText(r):r.status==='rejected'?short(r.rejected_at):
    r.answered_at?'Ответ '+short(r.answered_at):r.work?.due?'Работы до '+day(r.work.due):r.due_at?'Ответ до '+short(r.due_at):'';
   const executor=r.executor||'Не назначен';
   const topic=r.subcategory||'';
   const statusWidth=detail?119:149;
   const location=r.settlement_label||'Не указан';
   const feedback=(r.delivered||r.answered_at)&&feedbackLabel(r);
   const dueLine=detail||urgent?due:feedback||(r.rejected_at?'Отклонено '+short(r.rejected_at):'');
   const dueBy=!detail&&(r.answered_at?'Ответ '+short(r.answered_at):!urgent&&r.due_at?'Срок '+short(r.due_at):'');
   const extra=detail?'':parts([
    r.late&&'Срок ответа '+short(r.due_at),summaryWork(r),
    r.revisions?.length&&'Возвратов '+r.revisions.length,r.files&&'Вложений '+r.files,r.work?.flagged&&'Были совпадения фото'
   ]);
   const common=Math.max(34,(detail?10:9)+Math.max(
    height(location,150,9.2,true)+height(topic,150,8.5),
    height(executor,100,9.1)+(dueBy?height(dueBy,100,8.6):0),height(status,statusWidth,8.7,true)+(dueLine?height(dueLine,statusWidth,8.6):0)
   ));
   const h=common+(extra?height(extra,width-18,8.6)+3:0);
   if(y+h+(i?0:Math.max(26,height(group.label,width-76,10.6,true)+10)+8)>bottom){
    head();
    if(i)band(true);
   }
   if(!i){if(y>134)y+=7;band(false);}
   if(!detail)mark(anchor,y);
   if(urgent){box(x,y,width,h,danger);box(x,y,3,h,red);}
   else if(i%2)box(x,y,width,h,'#F7F9FA');
   one(r.reg_number+(r.continuation?' ↳':''),x+9,y+5,88,10,urgent?red:color,true);
   one(alert||short(r.created_at),x+9,y+19,90,8.2,alert?statusColor:muted,!!alert);
   const y2=block(location,x+101,y+5,150,9.2,ink,true);
   if(topic)block(topic,x+101,y2,150,8.5,muted);
   const execY=block(executor,x+259,y+5,100,9.1,r.executor?body:muted);
   if(dueBy)block(dueBy,x+259,execY,100,8.6,muted);
   const y3=block(status,x+365,y+5,statusWidth,8.7,statusColor,true);
   if(dueLine)block(dueLine,x+365,y3,statusWidth,8.6,urgent||!detail&&r.rating==='unsatisfied'?red:muted);
   if(extra)block(extra,x+9,y+common-2,width-18,8.6,muted);
   if(detail){
    ref(anchor,x+484,y+common/2-7,30,color);
    link(anchor,x,y,width,h);
   }
   y+=h;rule(x,y,width,line,.45);
  }
 }
}

export function renderPdf(report,options){
 return new Promise((resolve,reject)=>{
  const doc=new PDFDocument({size:'A4',margin:0,autoFirstPage:false,bufferPages:true,lang:'ru-RU',
   info:{Title:'Обращения граждан | '+(options.detail?'Подробный отчёт':'Сводный отчёт'),Author:'Слышим земляков'}});
  const chunks=[];
  doc.on('data',chunk=>chunks.push(chunk));
  doc.on('error',reject);
  doc.on('end',()=>resolve(Buffer.concat(chunks)));
  doc.registerFont('normal',join(fonts,'DejaVuSans.ttf'));
  doc.registerFont('bold',join(fonts,'DejaVuSans-Bold.ttf'));
  const groups=prepareEntries(report,options.selection);
  const sections=new Map([['overview','Обзор']]);
  if(groups.length){
   if(!options.part||options.part.index===1)sections.set('control','Контроль');
   sections.set('register','Реестр');
   if(options.detail)sections.set('cards','Карточки');
  }
  const p=pageLayout(doc,options,sections);
  overview(p,report,groups,options);
  if(sections.has('control'))control(p,report);
  if(sections.has('register'))register(p,groups,options.detail);
  if(sections.has('cards'))drawCards(p,groups,options.images);
  p.finish();
  doc.end();
 });
}
