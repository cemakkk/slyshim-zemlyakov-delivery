import {completedStatuses,formatDate,moscowDateTime} from './pure.js';
export const kinds={planned:'Работы запланированы',partial:'Устранено частично',done:'Работы выполнены',info:'Разъяснение',impossible:'Устранение невозможно'};
export const stages={planned:'Запланировано',partial:'Частично выполнено',started:'Работы начаты',transfer:'Запрос переноса',verify:'Ожидает подтверждения',confirmed:'Подтверждено жителем',unchecked:'Без подтверждения',explanation:'Запрошено пояснение',dispute:'Повторная проверка',redo:'Повторное выполнение',resolved:'Проверка завершена',other:'Работы не предусмотрены',review:'Результат на согласовании'};
export const checks={yes:'Подтверждено',part:'Выполнено частично',no:'Не выполнено',wrong:'Оспорены фотографии',unknown:'Не могу проверить',skip:'Пропущено',expired:'Нет ответа в срок'};
export const photoFlags={exact:'Точное совпадение',similar:'Похожее фото',missing:'Проверка неполная',clear:'Совпадений не найдено',none:'Нет фотографий'};
export const deadlines={overdue:'Просрочено сейчас',late:'Выполнено с опозданием',ontime:'Выполнено в срок',pending:'Срок не истёк',moved:'Были переносы'};
export const day=value=>value?String(value).slice(0,10).split('-').reverse().join('.'):'';
export const today=()=>moscowDateTime(new Date()).slice(0,10);
export const stamp=value=>value?formatDate(value):'';
export const intermediate=w=>['planned','partial'].includes(w?.kind);
export function workState(w={},asOf=today()){
 if(!w.due||w.stage==='other')return '';
 return w.done?(w.done>w.due?'late':'ontime'):(asOf>w.due?'overdue':'pending');
}
export function deadlineOf(row){
 const state=row.work_deadline??(row.work?.due?workState(row.work):'');
 return (state==='overdue'||state==='pending')&&completedStatuses.includes(row.status)?'':state;
}
export const stageOf=r=>r.status==='answer_preparing'&&r.work?.stage!=='dispute'?'review':r.work?.stage;
export const workLabel=r=>[stages[stageOf(r)],r.work?.due&&'Срок работ '+day(r.work.due),r.work?.done&&'Выполнено '+day(r.work.done),
 deadlines[deadlineOf(r)],checks[r.work?.feedback]].filter(Boolean).join(' · ');
export function workFields(r,detail=false){
 const w=r.work||{};
 const data={
  'Возвратов ответа на доработку':r.revisions?.length||0,
  'Результат рассмотрения':kinds[w.kind]||'', 'Контроль работ':stages[stageOf(r)]||'',
  'Первый ответ':stamp(w.firstAt||r.answered_at),'Промежуточный ответ':stamp(w.interimAt),
  'Итоговый ответ':stamp(w.finalAt||r.answered_at),'Первоначальный срок работ':day(w.initial),'Согласованный срок работ':day(w.due),
  'Фактическая дата работ':day(w.done),'Соблюдение срока работ':deadlines[deadlineOf(r)]||'',
  'Согласованных переносов':w.moves||0,'Подтверждение жителя':checks[w.feedback]||'',
  'Повторных проверок':w.cases||0,'Повторных выполнений назначено':w.redos||0,
  'Проверка фотографий':photoFlags[w.photo]||'','Были совпадения фото':w.flagged?'Да':w.photo==='clear'?'Нет':''
 };
 if(detail)Object.assign(data,{
  'История доработок ответа':(r.revisions||[]).map((v,i)=>[
   'Возврат №'+(i+1),stamp(v.at),v.note,v.sent&&'Повторная отправка '+stamp(v.sent),
   v.sent&&v.at&&'Время доработки · '+Math.max(0,Math.round((Date.parse(v.sent)-Date.parse(v.at))/1000))+' с',
   ...(v.changes||[])].filter(Boolean).join(' · ')).join('\n'),
  'Предложенный срок':day(w.requested),'Основание запроса переноса':w.requestNote||'',
  'Последний промежуточный ответ':w.interim||'','Причина последнего переноса':w.moveReason||'',
  'Отклонение от срока, дней':w.done&&w.due?(Date.parse(w.done)-Date.parse(w.due))/86400000:'','Дата начала работ':stamp(w.startedAt),'Запрос модератора':w.question||'','Пояснение исполнителя':w.explanation||'',
  'Дата проверки жителем':stamp(w.feedbackAt),'Причина спора':w.reason||'','Комментарий к проверке':w.comment||'',
  'Решение модератора':w.decision||'','Дата решения':stamp(w.decisionAt),
  'Сведения о совпадениях':w.matches||'','Обоснование принятия фото':w.justification||'',
  'История контроля':(r.work_events||[]).map(e=>[stamp(e.at),e.actor,e.action,e.note].filter(Boolean).join(' · ')).join('\n')
 });
 return data;
}
export function workMetrics(rows){
 const n=fn=>rows.filter(r=>fn(r.work||{},r)).length;
 const count=fn=>rows.reduce((s,r)=>s+fn(r.work||{}),0);
 return [
  ['Возвраты ответов на доработку',rows.reduce((s,r)=>s+(r.revisions?.length||0),0)],
  ['Повторно отправленные ответы',rows.reduce((s,r)=>s+(r.revisions||[]).filter(v=>v.sent).length,0)],
  ['Работы запланированы',n(w=>w.kind==='planned')],['Работы начаты',n(w=>w.stage==='started')],['Частичное выполнение',n(w=>w.kind==='partial')],
  ['Ожидают согласования',n((w,r)=>r.status==='answer_preparing')],['Открытые работы со сроком',n((w,r)=>['pending','overdue'].includes(deadlineOf(r)))],
  ['Просроченные работы',n((w,r)=>deadlineOf(r)==='overdue')],
  ['Согласованные переносы',count(w=>w.moves||0)],['Перенос ожидает решения',n(w=>w.stage==='transfer')],
  ['Заявлено о выполнении',n(w=>!!w.done)],['Из них без плановой даты',n(w=>w.done&&!w.due)],['Из них в срок',n((w,r)=>deadlineOf(r)==='ontime')],
  ['Из них с опозданием',n((w,r)=>deadlineOf(r)==='late')],
  ['Подтверждено жителем',n(w=>w.stage==='confirmed')],['Ожидают подтверждения',n(w=>w.stage==='verify')],
  ['Без подтверждения',n(w=>w.stage==='unchecked')],['Повторные проверки открыты',n(w=>['dispute','redo','explanation'].includes(w.stage)||w.stage==='transfer'&&w.before==='redo')],
  ['Всего повторных проверок',count(w=>w.cases||0)],['Назначено повторных работ',count(w=>w.redos||0)],
  ['Проверки решены модератором',n(w=>w.stage==='resolved')],['Оспорены фотографии',n(w=>w.photoDisputed)],['Были совпадения фото',n(w=>w.flagged)],
  ['Неполная проверка фото',n(w=>w.photo==='missing'||w.incomplete)],
  ['Дано разъяснение',n(w=>w.kind==='info')],['Устранение невозможно',n(w=>w.kind==='impossible')]
 ];
}
export const workExplanation='Сроки работ и ответа учитываются отдельно. Дата работ указана исполнителем. Совпадение фото требует проверки. Один номер учитывается один раз в каждом применимом показателе. Переносы и проверки считаются по событиям.';
