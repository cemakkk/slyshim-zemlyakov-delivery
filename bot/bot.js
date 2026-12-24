import {sendComparisons} from './max-comparison.js';
import {reasons,compareRevision,validPhotoReason} from './revisions.js';
import {day,today,workLabel,kinds,stages,checks,deadlines,photoFlags,intermediate} from './work-report.js';
import {randomUUID} from 'node:crypto';
import {auditPage,formatAuditEvent} from './audit-view.js';
import {callbackRows,isReturn} from './keyboards.js';
import {draftFlow} from './citizen-draft.js';
import {adminManagement} from './admin-management.js';
import {clarificationBlock,originalBlock,originalFiles,workChoices,ratingChoices,ratingActions,ratingQuestion,recordFiles,responseBlock,resultBlock,splitBlock,unknownFiles} from './case-blocks.js';
import {LocalBot,LocalKeyboard} from '../local/transport.js';
const {Bot,Keyboard}=process.env.LOCAL_SIMULATOR==='1'
 ? {Bot:LocalBot,Keyboard:LocalKeyboard}
 : await import('@maxhub/max-bot-api');
import db from '../db/index.js';
import {uploadMaxFile,sendMaxAttachment} from './export.js';
import {reportTypes,reportFilename,buildReportFiles,runReportBatch} from './report-jobs.js';
import {BOT_TOKEN,MAX_API_BASE} from '../config.js';
import {diagnosticFields,recordError} from '../ops/errors.js';
import * as privacy from './privacy.js';
import * as s from './service.js';
import {acceptanceLabel,assignmentVersion,complaintStatus,hasRole,STATUSES,ROLES,formatDate,moscowDateTime,emailError,emailValid,trimEmail,normalizeName,normalizePhone,clip} from './pure.js';
import {archiveMaxAttachment,retrieveFile,storageConfigured} from '../storage/s3.js';
import {findSettlements,settlementLabel} from './settlements.js';
import {findResidenceRegions,findResidenceSettlements,isResidenceRegion} from './residence.js';
import {fileMime,localFileAttachment,validLocalKey,saveLocalFile} from '../local/files.js';
import {listComplaints,searchComplaint,isListScope,timeIndicators,timeValue,timeExplanation,dayStart,followingDay,quickPeriod,periodReport,reportGroups,statusOptions,statusLabel,orderLabels,dateBases,deadlineFilters,ratingFilters,statusGroups,feedbackIndicators,monthlyExplanation,monthlyIndicators,monthlyValue} from './queries.js';

if(!BOT_TOKEN && process.env.LOCAL_SIMULATOR!=='1')throw new Error('BOT_TOKEN не задан. Заполните .env');
const bot=new Bot(BOT_TOKEN,{clientOptions:{baseUrl:MAX_API_BASE}});
export default bot;
const button=(title,action)=>Keyboard.button.callback(title,action);
const kb=(rows)=>Keyboard.inlineKeyboard(rows.map(r=>Array.isArray(r)?r:[r]));
const buttons=pairs=>kb(callbackRows(pairs).map(row=>row.map(([title,action])=>button(title,action))));
const menuButton=button('🏠 Главное меню','menu');
const local=process.env.LOCAL_SIMULATOR==='1';
function homeKeyboard(keyboard){
 const rows=local?keyboard?.rows:keyboard?.payload?.buttons;
 if(!rows)return buttons([['Главное меню','menu']]);
 if(rows.flat().some(item=>item.payload==='menu'))return keyboard;
 const last=rows.at(-1);
 if(last?.length===1&&isReturn([last[0].text,last[0].payload]))return kb([...rows.slice(0,-1),[...last,menuButton]]);
 return kb([...rows,[menuButton]]);
}
function messageOptions(text,keyboard,attachments=[],navigation=true){
 const keys=navigation?homeKeyboard(keyboard):keyboard;
 return {text:clip(text,3900),format:'markdown',attachments:[...attachments,...(keys?[keys]:[])]};
}
function msg(ctx,text,keyboard,attachments=[],navigation=true){
 const {text:body,...options}=messageOptions(text,keyboard,attachments,navigation);
 return ctx.reply(body,options);
}
async function editPanel(ctx,text,keyboard,navigation=true){
 const event=panelEvents.get(ctx);
 const keys=navigation?homeKeyboard(keyboard):keyboard;
 const rows=(local?keys?.rows:keys?.payload?.buttons)||[];
 const callbacks=rows.flat().filter(item=>item.type==='callback').map(item=>item.payload);
 let mid=null;
 if(event?.panel?.active){
  try{
   const result=await ctx.editMessage({...messageOptions(text,keys,[],false),notify:false});
   if(result?.success===false)throw new Error('В редактировании отказано');
   mid=event.mid;
  }catch(error){await recordError(local?'application':'max',error,{severity:'warning',alert:false});}
 }
 if(!mid){
  const sent=await msg(ctx,text,keys,[],false);
  mid=sent?.body?.mid||sent?.id||null;
 }
 if(event&&mid)await s.savePanel(event.user,event.chat,String(mid),callbacks);
 return mid;
}
const panelEvents=new WeakMap();
function panel(ctx,text,keyboard,attachments=[],navigation=true){
 if(attachments.length)return msg(ctx,text,keyboard,attachments,navigation);
 return editPanel(ctx,text,keyboard,navigation);
}
const sendTo=(maxId,text,keyboard,attachments=[])=>bot.api.sendMessageToUser(Number(maxId),clip(text,3900),{format:'markdown',attachments:[...attachments,...(keyboard?[keyboard]:[])]});
const isStaff=(u,...roles)=>hasRole(u,...roles);
const asId=(raw)=>/^\d+$/.test(String(raw||'')) ? Number(raw):null;
const getActor=ctx=>s.ensureUser(ctx.user.user_id,ctx.user.first_name?.trim()||ctx.user.name?.trim(),ctx.user.username?.trim());
const plainMarkdown=value=>String(value??'').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/[\\\x60*_[\]<>~|]/g,'\\$&');
const greeting=u=>{
 const name=[u.display_name,u.username].find(value=>value?.trim()&&!/^(undefined|null)$/iu.test(value.trim()));
 return 'Здравствуйте'+(name?', '+plainMarkdown(name.trim().slice(0,100)):'')+'!';
};
const dialog=(u,step,data={})=>s.setSession(u,step,data);
const namePrompt='Укажите фамилию, имя и отчество (при наличии)';
const phonePrompt='Укажите номер телефона, например +7 (999) 123-45-67.';
const streetOptions=[['Не указывать улицу','p:skip_street'],['Назад к населённому пункту','p:address_back']];
const missingSettlement='Населённый пункт не найден. Проверьте правильность написания и повторите ввод.';
const draftFile=(attachment)=>attachment.payload?.key;
async function archiveAttachment(attachment,scope){
 if(!local){
  try{return await archiveMaxAttachment(attachment,scope);}
  catch(error){
   await recordError('storage',error,{alert:false});
   throw new Error('Не удалось сохранить вложение. Попробуйте прикрепить его повторно.');
  }
 }
 const key=draftFile(attachment);
 if(!validLocalKey(key))throw new Error('Вложение недоступно. Прикрепите файл повторно.');
 return {key,kind:attachment.type,mime:fileMime(key),name:attachment.payload?.name};
}
function draftMedia(attachment){
 if(local)return localFileAttachment(draftFile(attachment),attachment.type,'Вложение');
 if(attachment.type==='image'&&attachment.payload?.token)return {type:'image',payload:{token:attachment.payload.token}};
 if(attachment.type==='image'&&attachment.payload?.url)return {type:'image',payload:{url:attachment.payload.url}};
 if(attachment.type==='video'&&attachment.payload?.token)return {type:'video',payload:{token:attachment.payload.token}};
 return null;
}
const alertError=async(ctx,error)=>{
 const stack=diagnosticFields(error);
 const infrastructure=error?.name!=='Error'||stack.codes.length>0||stack.httpStatus||error?.cause;
 const expected=!infrastructure&&/^\s+at .+[/\\]bot[/\\](?:service|citizen-draft|bot|admin-management|queries)\.js:/m
  .test(String(error?.stack||'').split('\n').slice(1,2).join('\n'));
 if(!expected)await recordError(error?.severity==='critical'?'database':'application',error);
 try{await msg(ctx,expected?('⚠️ '+clip(error.message,400)):'⚠️ Не удалось выполнить действие. Повторите попытку.',buttons([['🏠 Меню','menu']]));}
 catch(delivery){await recordError(local?'application':'max',delivery,{alert:false});}
};
const activeChats=new Map();
const run=(handler,{callback=false}={})=>async ctx=>{
 try{
  if(ctx.callback?.callback_id){
   await ctx.answerOnCallback({}).catch(error=>recordError('max',error,{severity:'warning',alert:false}));
  }
  const id=String(ctx.user.user_id);
  const current=(activeChats.get(id)||Promise.resolve()).catch(()=>{}).then(async()=>{
   const user=await getActor(ctx);
   if(!user.is_active)return msg(ctx,'Доступ заблокирован администратором.');
   const chat=local?'local:'+user.max_id:ctx.chatId!=null?'max:'+ctx.chatId:null;
   const mid=callback&&ctx.messageId!=null?String(ctx.messageId):null;
   if(chat){
    const source=mid?await s.getPanel(user,chat,mid):null;
    if(source&&(!source.active||!source.callbacks.includes(ctx.callback.payload)))
     return msg(ctx,'Эта кнопка устарела. Используйте актуальное сообщение или откройте главное меню.',buttons([]));
    panelEvents.set(ctx,{user,chat,mid,panel:source});
   }
   await handler(ctx,user);
   await flushNotifications();
  });
  activeChats.set(id,current);
  try{await current;}finally{if(activeChats.get(id)===current)activeChats.delete(id);}
 }catch(error){await alertError(ctx,error);}
};

function mainMenu(u,drafts=[]){
 const rows=[];
 if(u.role==='citizen')rows.push([button('📝 Подать обращение','new')],
  [button('📂 Мои обращения','mine'),button('👤 Мои данные','profile')]);
 if(isStaff(u,'moderator','admin'))rows.push([button('🛡️ Очередь модерации','mod:queue')],[button('📨 Согласование ответов','mod:answers')]);
 if(u.role==='citizen')rows.push([button('Запланированные работы','worklist:planned'),button('Повторная проверка','worklist:control')]);
 if(isStaff(u,'moderator','admin'))rows.push([button('Повторный контроль и переносы','worklist:control'),button('Запланированные работы','worklist:planned')]);
 if(u.role==='moderator')rows.push([button('На проверке','mod:followup'),button('Рассмотренные','mod:reviewed')]);
 if(isStaff(u,'executor','admin'))rows.push([button('🧰 Мои задачи','ex:queue')]);
 if(isStaff(u,'admin'))rows.push([button('⚙️ Администрирование','adm:home')]);

 if(drafts.some(d=>d.draft_key==='c'))rows.push([button('Продолжить создание обращения','draft:resume:c')]);
 if(drafts.some(d=>d.draft_key.startsWith('e-')))rows.push([button('Продолжить подготовку ответа','draft:list:0')]);
 return kb(rows);
}
async function showMenu(ctx,u,text='Выберите действие:',discarded=false) {
 if(!discarded&&u.role==='citizen'){
  const state=await s.getSession(u);
  if(state?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,state);
 }
 await s.clearSession(u);
 if(u.role==='citizen'&&!u.consent_at)return panel(ctx,greeting(u)+' Это сервис «Слышим земляков» Костромской области.\n\nДля регистрации и обработки обращений потребуются ФИО, адрес, телефон и email. Данные используются для рассмотрения обращения, уведомлений и хранения в соответствии с регламентом заказчика.\n\nДаете согласие на обработку персональных данных?',buttons([['✅ Согласен','consent:yes'],['❌ Не согласен','consent:no']]));
 if(text!=='Выберите действие:'){
  await msg(ctx,text,undefined,[],false);
  const event=panelEvents.get(ctx);
  if(event)event.panel=null;
 }
 const [load]=u.role==='executor'?await s.executorLoads(u.id):[];
 const loadText=load?'\n\n'+workloadText(load):'';
 return panel(ctx,`🏛️ **Слышим земляков**\n${ROLES[u.role]}.\n${u.role==='citizen'?greeting(u)+'\n':''}\nВыберите действие:${loadText}`,mainMenu(u,await s.listDrafts(u)),[],false);
}
function draftKey(state){
 if(state?.step.startsWith('c_'))return 'c';
 if(/^e_(answer|files|reason|cancel|delete)$/.test(state?.step||'')&&state.data.id)return 'e-'+state.data.id;
 return null;
}
const isPending=state=>!!state&&(draftKey(state)||/^p_|^m_|^cit_|^list_(start|end|number|lookup|place_input|place_choice|reset_confirm)$|^report_(start|end)$|^a_|^e_|^op_confirm$|^manage_confirm$|^manage_input$/.test(state.step));
function menuExitPrompt(ctx,state){
 const {before,key,next}=state.data, draft=draftKey(before);
 if(state.step==='nav_confirm')return panel(ctx,next?
  'Отменить текущее действие и перейти к выбранному обращению? Несохранённые данные будут удалены.':
  'Отменить действие и выйти в главное меню? Несохранённые данные этой операции будут удалены.',buttons([
  [next?'Да, отменить и перейти':'Да, отменить и выйти','nav:discard:'+key],['Продолжить действие','nav:continue:'+key]]),[],false);
 const label=draft==='c'?'У вас есть незавершённое обращение.':draft?'У вас есть незавершённый ответ.':'Вы ещё не закончили действие.';
 return panel(ctx,label+' Что сделать?',buttons([
  ...(draft?[[next?'Сохранить черновик и перейти':'Сохранить черновик и выйти','nav:save:'+key]]:[]),
  [draft==='c'?'Продолжить оформление':draft?'Продолжить подготовку':'Продолжить действие','nav:continue:'+key],
  [draft==='c'?'Отменить создание обращения':draft?'Отменить подготовку ответа':'Отменить действие и выйти','nav:confirm:'+key]]),[],false);
}
async function requestMenu(ctx,u,next){
 const state=await s.getSession(u);
 if(state?.step.startsWith('nav_'))return menuExitPrompt(ctx,state);
 if(!isPending(state))return showMenu(ctx,u);
 const data={before:state,key:randomUUID(),next};
 await dialog(u,'nav_prompt',data);
 return menuExitPrompt(ctx,{step:'nav_prompt',data});
}
async function resumeOperation(ctx,u,state){
 const d=state.data;
 if(state.step.startsWith('c_'))return citizenDraft.resume(ctx,u,state);
 if(draftKey(state)){
  const c=await s.complaint(d.id);
  if(!c||String(c.executor_id)!==String(u.id)||c.status!=='in_work'||!c.executor_accepted_at){
   await s.pauseDraft(u,draftKey(state),state);
   return showMenu(ctx,u,'Черновик сохранён. Подготовка ответа сейчас недоступна.');
  }
  const step=state.step==='e_answer'||state.step==='e_cancel'&&d.previous==='e_answer'?'e_answer':'e_files';
  const next={...d,key:randomUUID(),assignment:assignmentVersion(c)};
  await dialog(u,step,next);
  return step==='e_answer'?answerPrompt(ctx,next):answerPreview(ctx,next);
 }
 if(state.step==='a_assign'){
  const c=await s.complaint(d.id);
  if(!c||!s.assignable(c.status))return restoreComplaint(ctx,u,d);
  return showAssignmentChoices(ctx,c,d.key);
 }
 if(state.step==='cit_choice')return choicePrompt(ctx,d);
 if(state.step==='op_confirm')return panel(ctx,d.prompt,operationButtons(d));
 if(state.step.startsWith('manage_')&&d.inputPrompt)return panel(ctx,d.inputPrompt,buttons(d.inputButtons||[]));
 if(d.inputPrompt)return panel(ctx,d.inputPrompt,cancelInput(d,state.step,d.inputButtons));
 if(state.step==='list_reset_confirm')return panel(ctx,'Сбросить все фильтры?',buttons([
  ['Да, сбросить всё','list:reset_yes:'+d.resetKey],['Нет, оставить фильтры','list:filters']]));
 return panel(ctx,'Продолжите ввод или вернитесь в главное меню.');
}
function callbackKeepsOperation(state,root,cmd){
 if(!isPending(state)||draftKey(state)||['op','view','history'].includes(root))return true;
 const step=state.step;
 if(step==='m_return')return root==='rev';
 if(step.startsWith('p_'))return root==='consent'||root==='p'&&cmd!=='reset';
 if(step.startsWith('a_privacy_'))return root==='privacy';
 if(step==='list_lookup')return root==='list'&&['back','lookup'].includes(cmd);
 if(step==='list_place_choice')return root==='list'&&['place','place_page','filters'].includes(cmd);
 if(step==='list_reset_confirm')return root==='list'&&['reset_yes','filters'].includes(cmd);
 if(step.startsWith('report_'))return root==='report'&&['summary','cancel','period_back'].includes(cmd);
 if(step==='cit_choice')return root==='choice'||root==='work'&&Object.hasOwn(workChoices,cmd)||root==='cit'&&cmd==='rate';
 if(step==='cit_work')return root==='work';
 if(step==='cit_rating')return root==='rate';
 if(step==='cit_info_files')return root==='cit_media';
 if(step==='a_assign')return root==='adm'&&['assign','assignees'].includes(cmd);
 if(step.startsWith('manage_'))return root==='manage';
 return false;
}
async function handleMenuExit(ctx,u,cmd,key){
 const state=await s.getSession(u);
 if(!state?.step.startsWith('nav_')||key!==state.data.key)return msg(ctx,'Эта кнопка перехода устарела.');
 const {before,next}=state.data;
 if(cmd==='continue'){
  await dialog(u,before.step,before.data);
  return resumeOperation(ctx,u,before);
 }
 if(cmd==='confirm'&&state.step==='nav_prompt'){
  const data={...state.data,key:randomUUID()};
  await dialog(u,'nav_confirm',data);
  return menuExitPrompt(ctx,{step:'nav_confirm',data});
 }
 if(cmd==='save'&&state.step==='nav_prompt'&&draftKey(before)){
  await s.pauseDraft(u,draftKey(before),before);
  if(next)return handleCallback(ctx,u,next);
  return showMenu(ctx,u,'Черновик сохранён.');
 }
 if(cmd==='discard'&&state.step==='nav_confirm'){
  if(next){await s.clearSession(u);return handleCallback(ctx,u,next);}
  return showMenu(ctx,u,'Действие отменено.',true);
 }
 return menuExitPrompt(ctx,state);
}
async function handleDraft(ctx,u,cmd,key){
 if(isPending(await s.getSession(u)))return requestMenu(ctx,u);
 if(cmd==='resume'&&((key==='c'&&u.role==='citizen')||(/^e-\d+$/.test(key)&&isStaff(u,'executor','admin')))){
  const state=await s.takeDraft(u,key);
  return state?resumeOperation(ctx,u,state):showMenu(ctx,u,'Черновик уже открыт или отсутствует.');
 }
 if(cmd==='list'&&isStaff(u,'executor','admin')){
  const drafts=(await s.listDrafts(u)).filter(row=>row.draft_key.startsWith('e-'));
  const items=await Promise.all(drafts.map(async row=>({key:row.draft_key,case:await s.complaint(row.data.id)})));
  return panel(ctx,'**Черновики ответов**',buttons(paginatedPairs(items.filter(row=>row.case),asId(key)||0,'draft:list',
   row=>['Обращение №'+row.case.reg_number,'draft:resume:'+row.key])));
 }
 return showMenu(ctx,u);
}
const profileFields=['full_name','address','phone','email'];
const profileBack={
 p_region:['Назад к имени','p:previous:name'],
 p_phone:['Назад к адресу','p:previous:address'],
 p_email:['Назад к телефону','p:previous:phone']
};
const regionExample='Например: Костромская область, Татарстан или Москва.';
const regionPrompt='**В каком регионе России вы проживаете?**\n\n'+regionExample;
const emailExample='Например: ivan.petrov@mail.ru.';
const emailPrompt='**Укажите адрес электронной почты.**\n\n'+emailExample;
async function ensureCitizenProfile(ctx,u,profileDraft,caseProfile=false){
 const fresh=await s.findUser(u.max_id);
 if(!fresh.consent_at){await showMenu(ctx,fresh);return false;}
 const profile=profileDraft||fresh;
 for(const [field,step,prompt] of [['full_name','p_name',namePrompt],['address','p_region',regionPrompt],['phone','p_phone',phonePrompt],['email','p_email',emailPrompt]]){
  if(profile[field])continue;
  const data={profileDraft,caseProfile};
  const phone=field==='phone'&&normalizePhone(ctx.user?.phone||ctx.user?.contact?.tel);
  if(phone)await promptInput(ctx,fresh,'p_phone_confirm',{...data,phone},`Это ваш номер телефона ${phone}?`,
   [['Да','p:phone_yes'],['Ввести другой','p:phone_no']]);
  else await showProfileStep(ctx,fresh,step,data,`Анкета гражданина\n\n${prompt}`);
  return false;
 }
 if(profileDraft)await s.updatePersonal(fresh,profileDraft);
 return true;
}
async function showProfileStep(ctx,u,step,data,text,extra=[]){
 const back=data.profileField?
  [[(data.caseProfile?'Оставить прежнее значение':'Оставить прежний '+(data.profileField==='address'?'адрес проживания':'адрес электронной почты')),'p:keep_profile']]:
  profileBack[step]?[profileBack[step]]:[];
 return promptInput(ctx,u,step,data,text,[...extra,...back]);
}
async function saveProfileField(ctx,u,field,value){
 const state=await s.getSession(u);
 if(state?.data?.profileField===field){
  await s.updatePersonal(u,{[field]:value});
  await s.clearSession(u);
  const fresh=await s.findUser(u.max_id);
  return state.data.caseProfile?reviewCaseProfile(ctx,fresh,'Изменения сохранены.'):showCitizenProfile(ctx,fresh,'Изменения сохранены.');
 }
 const draft=state?.data?.profileDraft;
 if(draft)draft[field]=value;
 else await s.updatePersonal(u,{[field]:value});
 if(await ensureCitizenProfile(ctx,u,draft,state?.data?.caseProfile)){
  const fresh=await s.findUser(u.max_id);
  return state?.data?.caseProfile?reviewCaseProfile(ctx,fresh,'Анкета заполнена.'):showMenu(ctx,fresh,'Анкета заполнена.');
 }
}
async function showCitizenProfile(ctx,u,notice=''){
 await s.audit(u,'personal_data_viewed','users',u.id,{scope:'own_profile'});
 const fixes=[
  u.address&&!isResidenceRegion(u.address.split(',')[0])?'Проверьте регион проживания и при необходимости обновите адрес.':'',
  u.email&&!emailValid(u.email)?'Указанный адрес электронной почты нужно исправить.':''
 ];
 return panel(ctx,[notice,`👤 ФИО: ${u.full_name||'—'}\nАдрес: ${u.address||'—'}\nТелефон: ${u.phone||'—'}\nЭлектронная почта: ${u.email||'—'}`,
  ...fixes].filter(Boolean).join('\n\n'),buttons([
  ['Изменить адрес проживания','p:edit_address'],['Изменить электронную почту','p:edit_email'],
  ['✏️ Изменить анкету','p:reset'],['Запросы на удаление данных','privacy:own'],['Главное меню','menu']]));
}
const settlementPrompt=d=>`Регион: ${d.region}\n\nУкажите населённый пункт проживания.`;
function askResidence(ctx,u,kind,data,notice=''){
 const {residenceChoice,...d}=data;
 const isRegion=kind==='region';
 if(isRegion){delete d.region;delete d.settlement;delete d.regionConfirmed;}
 return showProfileStep(ctx,u,isRegion?'p_region':'p_settlement',d,
  [notice,isRegion?regionPrompt:settlementPrompt(d)].filter(Boolean).join('\n\n'),
  isRegion?[]:[['Изменить регион проживания','p:region_back']]);
}
function showResidenceChoice(ctx,u,d,choice){
 const {kind,options,chosen,approximate,manualQuery,page=0}=choice;
 const code=randomUUID();
 d={...d,residenceChoice:{...choice,code}};
 const region=kind==='region', title=region?'регион проживания':'населённый пункт проживания';
 const back=['Назад',`p:residence_back:0:${code}`];
 const again=[region?'Указать другой регион':'Указать другой населённый пункт',`p:residence_again:0:${code}`];
 const changeRegion=region?[]:[['Изменить регион проживания','p:region_back']];
 if(options.length===0){
  return showProfileStep(ctx,u,'p_settlement_missing',d,
   `В справочнике региона «${d.region}» не найдено «${manualQuery}». Проверьте написание или укажите населённый пункт вручную.`,
   [['Указать вручную',`p:residence_manual:0:${code}`],again,...changeRegion,back]);
 }
 if(chosen===undefined){
  const pairs=options.slice(page*5,page*5+5).map((item,i)=>[clip(item.label,120),`p:residence_pick:${page*5+i}:${code}`]);
  if(page>0)pairs.push(['Предыдущая страница',`p:residence_page:${page-1}:${code}`]);
  if((page+1)*5<options.length)pairs.push(['Следующая страница',`p:residence_page:${page+1}:${code}`]);
  if(!region&&approximate&&manualQuery)pairs.push(['Указать вручную',`p:residence_manual:0:${code}`]);
  return showProfileStep(ctx,u,`p_${kind}_choices`,d,
   `**Уточните ${title}**\n\nНайдено несколько подходящих вариантов:`,[...pairs,again,...changeRegion,back]);
 }
 const item=options[chosen];
 const warning=item.manual?'Название указано вручную и не подтверждено справочником.':approximate?'Возможное совпадение.':'';
 const actions=[['✅ Да, всё верно',`p:residence_yes:0:${code}`],again,...changeRegion];
 if(!region&&approximate&&manualQuery)actions.push(['Указать вручную',`p:residence_manual:0:${code}`]);
 return showProfileStep(ctx,u,`p_${kind}_confirm`,d,
  [`**Проверьте ${title}**`,item.label,warning,'Всё верно?'].filter(Boolean).join('\n\n'),[...actions,back]);
}
function confirmResidenceInput(ctx,u,kind,d,input){
 if(kind==='region'){
  const {matches,approximate}=findResidenceRegions(input);
  if(matches.length===0)return askResidence(ctx,u,kind,d,'Не удалось найти такой регион. Проверьте название и попробуйте ещё раз.');
  if(matches.length>5)return askResidence(ctx,u,kind,d,'Подходит несколько регионов. Введите более точное название.');
  return showResidenceChoice(ctx,u,d,{kind,approximate,options:matches.map(value=>({value,label:value})),
   ...(matches.length===1?{chosen:0}:{})});
 }
 if(!d.regionConfirmed||!isResidenceRegion(d.region))return askResidence(ctx,u,'region',d);
 if(input.length>160||!/^[\p{L}\p{M}0-9 .()'’\-–]+$/u.test(input)||!/\p{L}/u.test(input))
  return askResidence(ctx,u,kind,d,'Введите название населённого пункта.');
 const {matches,approximate}=findResidenceSettlements(d.region,input);
 const options=matches.map(place=>{
  const value=settlementLabel(place);
  return {value:matches.filter(other=>other.name===place.name&&other.type===place.type).length>1&&place.district?
   value+' ('+place.district+')':value,label:[value,place.district].filter(Boolean).join(' · ')};
 });
 return showResidenceChoice(ctx,u,d,{kind,approximate,manualQuery:input,options,...(matches.length===1?{chosen:0}:{})});
}
function residenceControl(ctx,u,state,cmd,arg,code){
 const d=state?.data,choice=d?.residenceChoice;
 if(!choice||code!==choice.code||!/^p_(?:region|settlement)_(?:confirm|choices|missing)$/.test(state.step))
  return msg(ctx,'Эта кнопка устарела. Используйте последний экран анкеты.');
 const {kind,options,chosen,manualQuery}=choice;
 if(cmd==='residence_again')return askResidence(ctx,u,kind,d);
 if(cmd==='residence_back')return chosen!==undefined&&options.length>1?
  showResidenceChoice(ctx,u,d,{...choice,chosen:undefined}):askResidence(ctx,u,kind,d);
 if(cmd==='residence_manual'&&kind==='settlement'&&manualQuery&&(options.length===0||choice.approximate))
  return showResidenceChoice(ctx,u,d,{kind,options:[{label:manualQuery,value:manualQuery,manual:true}],chosen:0});
 const n=asId(arg);
 if(cmd==='residence_pick'&&chosen===undefined&&n!==null&&options[n])return showResidenceChoice(ctx,u,d,{...choice,chosen:n});
 if(cmd==='residence_page'&&chosen===undefined&&n!==null&&n*5<options.length)
  return showResidenceChoice(ctx,u,d,{...choice,page:n});
 if(cmd!=='residence_yes'||chosen===undefined)return msg(ctx,'Используйте кнопки последнего экрана анкеты.');
 const value=options[chosen].value;
 delete d.residenceChoice;
 if(kind==='region')return showProfileStep(ctx,u,'p_settlement',{...d,region:value,regionConfirmed:true,settlement:null},
  settlementPrompt({region:value}),[['Изменить регион проживания','p:region_back']]);
 return showProfileStep(ctx,u,'p_street',{...d,settlement:value},'Укажите улицу проживания или пропустите этот шаг.',streetOptions);
}
const citizenDraft=draftFlow({send:panel,notify:msg,buttons,menu:showMenu,archive:archiveAttachment,media:draftMedia});
async function beginComplaint(ctx,u){
 const state=await s.getSession(u);
 if(state?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,state);
 if((await s.listDrafts(u)).some(row=>row.draft_key==='c'))return handleDraft(ctx,u,'resume','c');
 if(await ensureCitizenProfile(ctx,u,undefined,true))return reviewCaseProfile(ctx,u);
}
async function reviewCaseProfile(ctx,u,notice=''){
 await s.audit(u,'personal_data_viewed','users',u.id,{scope:'own_profile'});
 const fields=[['ФИО',u.full_name],['Адрес проживания',u.address],['Телефон',u.phone],['Электронная почта',u.email]];
 return promptInput(ctx,u,'p_case_review',{profileField:'review'},[notice,'Проверьте данные анкеты перед подачей обращения.',
  ...fields.map(([label,value])=>label+': '+plainMarkdown(value||'—'))].filter(Boolean).join('\n'),[
  ['Всё верно, продолжить','p:case_continue'],['Изменить данные','p:case_edit'],['Вернуться назад','p:case_back']]);
}
async function caseProfileControl(ctx,u,state,cmd,arg){
 if(cmd==='case_continue'&&state?.step==='p_case_review')return citizenDraft.start(ctx,u);
 if(cmd==='case_back'&&state?.step==='p_case_review')return showMenu(ctx,u);
 if(cmd==='case_review'&&state?.step==='p_case_fields')return reviewCaseProfile(ctx,u);
 if(cmd==='case_edit'&&state?.step==='p_case_review')return promptInput(ctx,u,'p_case_fields',{profileField:'review'},'Выберите, что нужно изменить.',[
  ['ФИО','p:case_field:full_name'],['Адрес проживания','p:case_field:address'],['Телефон','p:case_field:phone'],
  ['Электронная почта','p:case_field:email'],['Вернуться назад','p:case_review']]);
 if(cmd==='case_field'&&state?.step==='p_case_fields'&&profileFields.includes(arg)){
  const data={profileField:arg,caseProfile:true};
  if(arg==='address')return askResidence(ctx,u,'region',data);
  const [step,prompt]={full_name:['p_name',namePrompt],phone:['p_phone',phonePrompt],email:['p_email',emailPrompt]}[arg];
  return showProfileStep(ctx,u,step,data,prompt);
 }
 return msg(ctx,'Эта кнопка устарела.');
}
function showSettlementChoices(ctx,matches,page,prefix,back='menu'){
 return panel(ctx,'Найдено несколько населённых пунктов. Выберите нужный.',buttons(paginatedPairs(
  matches,page,`${prefix}:place_page`,place=>[`${settlementLabel(place)} · ${place.district}`,`${prefix}:place:${place.id}`],'Назад',back)));
}
const cancelAnswer=d=>['❌ Отменить подготовку ответа','e:cancel:'+d.key];
function returnPrompt(ctx,u,d,comment=false){
 d.key=randomUUID();
 d.comment=comment;
 const selected=d.reasons||=[];
 const action=cmd=>'rev:'+cmd+':'+d.key;
 const other=selected.includes('other');
 const rows=comment?[
  ...(!other?[['↩️ Вернуть без комментария',action('skip')]]:[]),
  ['Изменить причины',action('back')]
 ]:[...Object.entries(reasons).filter(([k])=>d.allowed.includes(k)).map(([k,label])=>[(selected.includes(k)?'✅ ':'⬜ ')+label,action('toggle')+':'+k]),
    ...(selected.length?[['Продолжить',action('next')]]:[])];
 const prompt=comment?selected.map(k=>'• '+reasons[k]).join('\n')+'\n\n'+(other?'Укажите, что нужно исправить.':'Напишите комментарий или верните ответ без комментария.'):
 'Почему ответ нужно доработать? Выберите одну или несколько причин.';
 return promptInput(ctx,u,'m_return',d,prompt,rows);
}
async function finishReturn(ctx,u,d,text){
 const note=[...(d.reasons||[]).map(k=>'• '+reasons[k]),text&&'Комментарий модератора · '+text].filter(Boolean).join('\n');
 await s.returnAnswer(d.id,u,note,d.responseId||'legacy',d.reasons||[]);
 return showMenu(ctx,u,'Ответ возвращён исполнителю.');
}
function revisionState(d){
 const files=d.attachments.map((a,i)=>a.stored||{kind:a.type,object_key:'new-'+i});
 return compareRevision(d.rev,d.rev.files,{body:d.answer,work:d.plan},files);
}
function canExplainPhoto(d){
 return ['done','partial'].includes(d.plan?.kind)&&!d.attachments.some(a=>a.type==='image');
}
function reasonPrompt(ctx,d){
 const rows=[['Назад к ответу','e:backreason:'+d.key]];
 if(d.plan.photoReason)rows.unshift(['Удалить пояснение','e:clearreason:'+d.key]);
 return panel(ctx,'Почему нет фотографии результата? Напишите модератору, почему снимок невозможно сделать или он не нужен (5–500 символов). Гражданин это пояснение не увидит.'+
  (d.plan.photoReason?'\n\nТекущее пояснение: '+d.plan.photoReason:''),buttons(rows));
}
function answerFileActions(d){
 const reason=canExplainPhoto(d)?[[d.plan.photoReason?'Изменить пояснение об отсутствии фото':'Объяснить отсутствие фото','e:reason:'+d.key]]:[];
 if(d.rev){
  const {issues}=revisionState(d);
  const rows=[['✏️ Изменить текст','e:edit:'+d.key],['📷 Добавить фото','e:add:'+d.key],
   ['📎 Управление вложениями','e:files:'+d.key],['🔄 Изменить результат','e:kind:'+d.key+':reset']];
  if(d.plan.done||d.plan.due&&!d.currentDue)rows.push(['📅 Изменить дату','e:date:'+d.key]);
  const needed=issues.join(' ');
  const primary=/Замените|дубликат/.test(needed)?2:/Добавьте/.test(needed)?1:/результат рассмотрения/.test(needed)?3:/дату/.test(needed)&&rows.length>4?4:0;
  if(issues.length)rows.unshift(rows.splice(primary,1)[0]);
  else rows.unshift(['📤 Отправить повторно на согласование','e:submit:'+d.key]);
  return [...rows,...reason,cancelAnswer(d)];
 }
 return [['✅ Отправить на согласование','e:submit:'+d.key],
  [['Изменить текст','e:edit:'+d.key],['Добавить фото','e:add:'+d.key]],
  ...reason,['Управление вложениями','e:files:'+d.key],['Изменить результат','e:kind:'+d.key+':reset'],cancelAnswer(d)];
}
async function answerPreview(ctx,d,notice=''){
 notice=[notice,kinds[d.plan?.kind],day(d.plan?.due||d.plan?.done)].filter(Boolean).join(' · ');
 if(canExplainPhoto(d)&&d.plan.photoReason)notice+='\n📝 **Почему нет фото (для модератора)**\n'+d.plan.photoReason;
 const c=await s.complaint(d.id);
 if(d.rev){
  const {issues,changes}=revisionState(d);
  return sendBlock(replyTo(ctx),{heading:'**Доработка ответа по обращению №'+c.reg_number+'**',
   files:d.attachments,label:'Вложения исполнителя',lines:['Замечания модератора',d.rev.note,notice,'Текст ответа',d.answer,
    ...changes,...issues]},answerFileActions(d),'',true);
 }
 if(!d.attachments?.length)return panel(ctx,[`**Проверьте ответ по обращению №${c.reg_number}**`,
  notice,'Текст ответа',d.answer].filter(Boolean).join('\n\n'),buttons(answerFileActions(d)));
 return sendBlock(replyTo(ctx),{heading:`**Проверьте ответ по обращению №${c.reg_number}**`,
  files:d.attachments||[],label:'Вложения исполнителя',lines:[notice,'Текст ответа',d.answer]},answerFileActions(d),'',true);
}
function answerPrompt(ctx,d){
 const prompt=planPrompt(ctx,d);
 if(prompt)return prompt;
 const instruction={planned:'Укажите причину ожидания и план работ.',partial:'Опишите сделанное и оставшиеся работы, причину задержки.',impossible:'Обоснуйте невозможность выполнения.',done:'Опишите выполненные работы.'}[d.plan.kind]||'';

 return panel(ctx,`${kinds[d.plan.kind]} ${day(d.plan.due||d.plan.done)}\n${instruction}${d.proof&&['done','partial'].includes(d.plan.kind)?' После текста приложите фото результата или объясните его отсутствие.':''}\nВведите официальный ответ гражданину (5–3500 символов).${d.answer?'\n\nТекущий ответ: '+clip(d.answer,3000):''}`,
  buttons([['Изменить результат','e:kind:'+d.key+':reset'],...(d.answer?[['К вложениям','e:keep:'+d.key]]:[]),cancelAnswer(d)]));
}
async function restoreComplaint(ctx,u,d){
 if(d.resume)await dialog(u,'list_menu',d.resume);
 else await s.clearSession(u);
 return complaintCard(ctx,u,d.id,d.resume);
}


const cancellationNames={m_date:'ввод даты',m_reject:'отклонение обращения',m_info:'запрос уточнения',e_info:'запрос уточнения',
 m_return:'возврат на доработку',cit_info:'отправку уточнения',cit_info_files:'отправку уточнения',
 cit_rating:'ввод оценки',e_decline:'отказ от исполнения',report_start:'ввод дат отчёта',report_end:'ввод дат отчёта',
 list_lookup:'поиск',list_start:'ввод периода',list_end:'ввод периода',list_number:'ввод номера',list_place_input:'ввод населённого пункта',
 list_place_choice:'выбор населённого пункта',a_role_target:'назначение роли',a_block:'изменение доступа',
 a_route_exec:'добавление исполнителя в маршрут',a_cadd:'добавление категории',a_sadd:'добавление подкатегории',
 a_crename:'переименование категории',a_ctoggle:'изменение видимости категории',a_deadline:'изменение срока ответа',
 a_reaction:'изменение срока реакции'};
function cancelInput(d,step,extra=[]){
 if(d.profileField)return buttons(extra);
 if(step==='p_phone')return kb([[Keyboard.button.requestContact('Передать телефон из MAX')],
  ...extra.map(([label,action])=>[button(label,action)]),
  [button('Отменить заполнение анкеты','op:ask:'+d.flowKey)]]);
 const name=cancellationNames[step]||(step.startsWith('p_')?'заполнение анкеты':'текущее действие');
 return buttons([...extra,['Отменить '+name,`op:ask:${d.flowKey}`]]);
}
async function promptInput(ctx,u,step,data,text,extra=[]){
 const payload={...data,flowKey:randomUUID(),inputPrompt:text,inputButtons:extra};
 await dialog(u,step,payload);
 return panel(ctx,text,cancelInput(payload,step,extra));
}
function operationButtons(data){
 return buttons([['Да, отменить','op:yes:'+data.operationKey],['Нет, продолжить','op:no:'+data.operationKey]]);
}
async function handleOperation(ctx,u,cmd,key){
 const state=await s.getSession(u);
 if(cmd==='ask'&&state?.data.flowKey===key&&state.step!=='op_confirm'){
  const name=cancellationNames[state.step]||(state.step.startsWith('p_')?'заполнение анкеты':'текущее действие');
  const prompt=`Отменить ${name}? Ранее сохранённые данные останутся. Незавершённые изменения не будут применены.`;
  const data={before:state,operationKey:randomUUID(),prompt};
  await dialog(u,'op_confirm',data);
  return panel(ctx,prompt,operationButtons(data));
 }
 if(state?.step!=='op_confirm'||key!==state.data.operationKey)return panel(ctx,'Кнопка подтверждения устарела.');
 const {step,data}=state.data.before;
 if(cmd==='no'){
  await dialog(u,step,data);
  return panel(ctx,data.inputPrompt,cancelInput(data,step,data.inputButtons));
 }
 if(cmd!=='yes')return panel(ctx,'Выберите действие.');
 if(step.startsWith('list_')){
  const {flowKey,inputPrompt,inputButtons,entry,placeQuery,...list}=data;
  await dialog(u,'list_menu',list);
  return filterMenu(ctx,u,list);
 }
 if(step.startsWith('report_')&&isStaff(u,'admin')){
  const {flowKey,inputPrompt,inputButtons,entry,...settings}=data;
  return showReportPeriod(ctx,u,settings);
 }
 if(step==='m_date')return openList(ctx,u,'moderation');
 if(data.id&&/^(m_|e_|cit_)/.test(step))return restoreComplaint(ctx,u,data);
 if(step.startsWith('a_')&&isStaff(u,'admin')){
  await s.clearSession(u);
  return adminHome(ctx,u);
 }
 return showMenu(ctx,u,'Изменения отменены.');
}

function groupMedia(files){
 const batches=[];
 for(const file of files){
  const batch=batches.at(-1);
  if(!batch||batch.length>=8||batch[0].kind==='file'||file.kind==='file')batches.push([file]);
  else batch.push(file);
 }
 return batches;
}
async function storedMedia(file){
 if(local)return localFileAttachment(file.object_key,file.kind,file.original_name||'Вложение');
 const limit=file.kind==='video'?250000000:50000000;
 const {body,contentType}=await retrieveFile(file.object_key,limit);
 if(file.kind==='file')return uploadMaxFile(bot.api,body,file.original_name||'attachment',contentType);
 const name=file.original_name||('attachment.'+(file.kind==='video'?'mp4':contentType==='image/png'?'png':'jpg'));
 return uploadMaxFile(bot.api,body,name,contentType,file.kind);
}
async function sendBlock(send,block,actions=[],tail='',pending=false){
 if(!local&&block.review&&actions.some(a=>typeof a[1]==='string'&&a[1].startsWith('mod:accept:'))){
  const failed=await sendComparisons(bot.api,send,block.review,error=>recordError('storage',error,{severity:'warning',alert:false}));
  if(failed)block.lines.unshift('⚠️ Не удалось собрать все пары фото. Проверьте исходные вложения.');
 }
 const collected=[];
 for(const file of block.files){
  try{
   const attachment=pending&&!file.stored?draftMedia(file):await storedMedia(file.stored||file);
   if(attachment)collected.push({kind:pending?file.type:file.kind,attachment});
  }catch(error){await recordError('storage',error,{severity:'warning',alert:false});}
 }
 const batches=groupMedia(collected);
 const warning=block.files.length-collected.length;
 const chunks=splitBlock({...block,lines:[...block.lines,warning?`Недоступно вложений: ${warning}`:'']},tail);
 const count=chunks.length+Math.max(0,batches.length-1);
 for(let index=0;index<count;index++){
  const batch=index<chunks.length-1?[]:batches[index-chunks.length+1]||[];
  const label=chunks[index]||`${block.heading} · ${block.label}, часть ${index-chunks.length+2}`;
  const keyboard=index===count-1&&actions.length?buttons(actions):undefined;
  const attachments=batch.map(item=>item.attachment);
  if(local||!attachments.length)await send(label,keyboard,attachments);
  else await sendMaxAttachment(items=>send(label,keyboard,items),attachments);
 }
}
const replyTo=ctx=>(text,keyboard,files)=>msg(ctx,text,keyboard,files,Boolean(keyboard));
async function saveRating(ctx,u,id,rating,comment){
 const number=await s.rateAnswer(id,u,rating,comment);
 const state=await s.getSession(u);
 if(state?.step==='cit_rating'&&String(state.data.id)===String(id))await s.clearSession(u);
 const note=rating==='declined'?'Отказ от оценки зафиксирован.':'Спасибо за отзыв. Ваша оценка сохранена.';
 return msg(ctx,`${note}\nОбращение №${number} закрыто.`,buttons([['К обращению','view:'+id],['Главное меню','menu']]));
}
function reviewActions(c,response){
 return [[response.work?.matches?'⚠️ Согласовать ответ с обоснованием':'✅ Согласовать ответ',`mod:accept:${c.id}:${response.id}`],
  ['↩️ Вернуть на доработку',`mod:return:${c.id}:${response.id}`]];
}
function caseActions(c,u,response,hasDraft=false){
 if(!s.canViewComplaint(u,c))return [];
 const id=c.id,actions=[];
 if(isStaff(u,'moderator','admin')&&c.status==='new')actions.push(
  ['✅ Одобрить',`mod:approve:${id}`],[['Запросить дополнение',`mod:info:${id}`],['❌ Отклонить',`mod:reject:${id}`]]);
 const w=c.work||{};
 const act=key=>'work:'+key+':'+id+':'+w.version;
 if(c.status==='in_work'&&isStaff(u,'moderator','admin')){
  if(w.stage==='transfer')actions.push(['Согласовать перенос',act('accept')],['Отклонить перенос',act('deny')]);
  if(w.stage==='dispute')actions.push(['Запросить пояснение у исполнителя',act('ask')],['Назначить повторное выполнение',act('redo')],['Завершить проверку с обоснованием',act('resolve')]);
 }
 if(u.role==='citizen'&&c.status==='info_requested')actions.push(['Дополнить обращение',`cit:info:${id}`]);
 if(u.role==='executor'&&String(c.executor_id)===String(u.id)&&w.stage==='explanation'&&c.executor_accepted_at)actions.push(['Ответить на запрос модератора',act('explain')]);
 if(isStaff(u,'executor','admin')&&String(u.id)===String(c.executor_id)&&c.status==='in_work'&&(!c.executor_accepted_at||!['transfer','dispute','explanation'].includes(w.stage))){
  if(w.due&&c.executor_accepted_at){
   if(!['started','redo'].includes(w.stage))actions.push(['Отметить начало работ',act('start')]);
   actions.push(['Запросить перенос срока',act('request')]);
  }
  const action=cmd=>`ex:${cmd}:${id}:${assignmentVersion(c)}`;
  actions.push(c.executor_accepted_at?
   [hasDraft?'Продолжить подготовку ответа':c.response_status==='revision'?'✏️ Доработать ответ':w.due?'Завершить выполнение работ':'Подготовить ответ',action('answer')]:
   ['✅ Принять в работу',action('accept')]);
  actions.push([['Запросить уточнение',action('info')],['Не моя компетенция',action('decline')]]);
 }
 if(u.role==='admin'&&s.assignable(c.status))actions.push([c.executor_id?'Переназначить':'Назначить исполнителя',`adm:reassign:${id}`]);
 if(isStaff(u,'moderator','admin')&&c.status==='answer_preparing'&&response?.status==='review')
  actions.push(...reviewActions(c,response));
 if(u.role==='citizen'&&c.status==='answered'&&!c.rating&&!c.rating_declined_at)actions.push(...residentActions(id,w));
 return actions;
}
const backToList=(action,list)=>list?.viewToken?action+'~'+list.viewToken:action;
const caseNavigation=(c,list)=>[['История обращения',backToList('history:'+c.id,list)],
 ...(list?[['Назад к списку',backToList('list:back',list)]]:[]),['Главное меню','menu']];
const staleCase=(ctx,id)=>msg(ctx,'Это действие уже недоступно. Откройте актуальную карточку обращения.',
 buttons([['Открыть обращение','view:'+id]]));
const attachList=(actions,list)=>actions.map(pair=>Array.isArray(pair[0])?
 pair.map(([label,action])=>[label,backToList(action,list)]):[pair[0],backToList(pair[1],list)]);
async function hasAnswerDraft(u,c){
 if(String(c.executor_id)!==String(u.id)||!c.executor_accepted_at)return false;
 const state=await s.getSession(u);
 if(draftKey(state)==='e-'+c.id)return true;
 return (await s.listDrafts(u)).some(row=>row.draft_key==='e-'+c.id);
}
async function complaintCard(ctx,u,id,list){
 const c=await s.complaint(id);
 if(!c)return msg(ctx,'Обращение не найдено.');
 if(!s.canViewComplaint(u,c))return msg(ctx,'Обращение вам недоступно.');
 if(u.role!=='citizen')await s.audit(u,'personal_data_viewed','complaints',id);
 const [files,responses,notes,hasDraft]=await Promise.all([
  s.complaintFiles(id),s.responseHistory(id),s.clarificationHistory(id),hasAnswerDraft(u,c)]);
 const citizen=u.role==='citizen';
 const response=citizen?s.deliveredResponse(c,responses):responses[0];
 const allActions=caseActions(c,u,response,hasDraft);
 const navigation=caseNavigation(c,list);
 if(isStaff(u,'moderator','admin')&&responses.length>1)navigation.splice(1,0,['История версий ответа',backToList(`versions:${id}:0`,list)]);
 const entries=[[originalBlock(c,originalFiles(files),!citizen),[]]];
 for(const note of notes)entries.push([clarificationBlock(c,note,recordFiles(files,'clarification_id',note.id),!citizen),[]]);
 const controlFiles=files.filter(f=>f.control_event);
 if(controlFiles.length)entries.push([{heading:'Материалы повторного контроля',lines:[],files:controlFiles,label:'Снимки жителя'},[]]);
 const legacy=unknownFiles(files,notes);
 if(legacy.length)entries.push([{heading:`Обращение №${c.reg_number}`,lines:[],files:legacy,label:'Источник вложения не определён'},[]]);
 if(['answered','closed','rejected'].includes(c.status))entries.push([resultBlock(c,!citizen),[]]);
 if(response){
  const rating=allActions.some(([label,action])=>!Array.isArray(label)&&action.startsWith('cit:rate:'));
  entries.push([responseBlock(c,response,recordFiles(files,'response_id',response.id),citizen?'citizen':'staff'),
   [],rating?ratingQuestion:c.work?.stage==='verify'&&citizen?verifyQuestion:'']);
 }
 const last=entries.at(-1);
 if(!citizen&&entries.length>1&&c.work?.stage&&c.status==='in_work'){
  last[2]='\n**Текущий статус работ**\n'+workLabel(c);
 }
 last[1].push(...attachList(allActions,list),...navigation);
 for(const [block,keyboard,tail] of entries)await sendBlock(replyTo(ctx),block,keyboard,tail);
}
async function showVersions(ctx,u,id,page=0,list){
 const c=await s.complaint(id);
 if(!s.canViewComplaint(u,c)||!isStaff(u,'moderator','admin'))return msg(ctx,'История версий недоступна.');
 const [responses,files]=await Promise.all([s.responseHistory(id),s.complaintFiles(id)]);
 const offset=Math.min(Math.max(0,page),Math.max(0,responses.length-1));
 const selected=responses[offset];
 if(!selected)return msg(ctx,'У обращения пока нет ответов.');
 const actions=[...(offset?[['Более новая версия',`versions:${id}:${offset-1}`]]:[]),
  ...(offset+1<responses.length?[['Более ранняя версия',`versions:${id}:${offset+1}`]]:[]),['К обращению',`view:${id}`]];
 return sendBlock(replyTo(ctx),responseBlock(c,selected,recordFiles(files,'response_id',selected.id)),attachList(actions,list));
}
function paginatedPairs(items,page,base,render,backLabel='🏠 Меню',back='menu') {
 const at=Math.max(0,Number(page)||0)*4;
 const pairs=items.slice(at,at+4).map(render);
 if(at>0)pairs.push(['← Предыдущая страница',`${base}:${Math.max(0,Number(page)-1)}`]);
 if(at+4<items.length)pairs.push(['Следующая страница →',`${base}:${Number(page)+1}`]);
 pairs.push([backLabel,back]);
 return pairs;
}
async function showAssignmentChoices(ctx,c,assignmentKey,page=0) {
 const all=(await s.availableExecutors()).filter(executor=>executor.id!==c.executor_id);
 const candidates=all.slice(page*4,page*4+4);
 const lines=candidates.map(executor=>`${executor.name} · ${clip(executor.specialization||'Без закреплённых подкатегорий',470)}`);
 const pairs=paginatedPairs(all,page,`adm:assignees:${c.id}`,executor=>[executor.name,`adm:assign:${c.id}:${executor.id}:${assignmentKey}`],'К обращению',`view:${c.id}`);
 return panel(ctx,`Обращение №${c.reg_number}\n${lines.join('\n')||'Других активных исполнителей нет.'}`,buttons(pairs));
}
async function showComplaintHistory(ctx,u,id,list){
 const c=await s.complaint(id);
 if(!s.canViewComplaint(u,c))return panel(ctx,'Обращение вам недоступно.');
 const [statuses,assignments,clarifications]=await Promise.all([s.history(id),s.assignmentHistory(id),s.clarificationHistory(id)]);
 const changeLabels={executor_assigned:acceptanceLabel,executor_accepted:'Принято в работу',executor_declined:'Отказ исполнителя',assignment_waiting:'Ожидание назначения'};
 const changes=assignments.map(entry=>`${formatDate(entry.created_at)} · ${changeLabels[entry.action]} · ${entry.previous_name?entry.previous_name+' → ':''}${entry.executor_name||'без исполнителя'} · ${entry.actor_name||'система'}`);
 const workTransitions={new:acceptanceLabel,awaiting_assignment:acceptanceLabel,redirected:acceptanceLabel,
  answer_preparing:'Ответ требует доработки',info_requested:'Получено уточнение'};
 const transitions=statuses.map(entry=>`${formatDate(entry.created_at)} · ${STATUSES[entry.old_status]?STATUSES[entry.old_status]+' → ':''}${
  entry.new_status==='in_work'&&workTransitions[entry.old_status]||STATUSES[entry.new_status]}`);
 const events=await db.many('SELECT created_at,action FROM work_events WHERE complaint_id=$1 ORDER BY id DESC LIMIT 12',[id]);
 const workHistory=events.filter(e=>u.role!=='citizen'||!['Проверка фото','Запрошено пояснение','Пояснение исполнителя'].includes(e.action)).map(e=>formatDate(e.created_at)+' · '+e.action);
 const publicChanges=assignments.map(entry=>`${formatDate(entry.created_at)} · ${changeLabels[entry.action]}`);
 const assignmentsText=assignments.length?`\n\nРабота исполнителя\n${(u.role==='citizen'?publicChanges:changes).join('\n')}`:'';
 const clarificationsText=clarifications.length?'\n\nУточнения\n'+clarifications.map(item=>`${formatDate(item.created_at)} · ${ROLES[item.role]} · ${clip(item.text,220)}`).join('\n'):'';
 return panel(ctx,`**Обращение №${c.reg_number}**\nСтатус: ${complaintStatus(c)}${assignmentsText}${workHistory.length?'\n\nКонтроль работ\n'+workHistory.join('\n'):''}\n\nСтатусы\n${transitions.join('\n')||'Статусы пока не менялись.'}${clarificationsText}`,buttons([['К обращению',backToList(`view:${id}`,list)]]));
}
const listLabels={planned:'Запланированные работы',control:'Повторный контроль и переносы',all:'Обращения',active:'Актуальные обращения',completed:'Завершённые обращения',
 overdue:'Просроченные обращения',waiting:'Ожидают назначения / переназначения',no_executor:'Обращения без исполнителя',moderation:'Очередь модерации',answers:'Согласование ответов',
 mod_followup:'Обращения на проверке',mod_reviewed:'Рассмотренные обращения',executor_new:'Новые поручения',
 executor_work:'Обращения в работе',executor_revision:'Возвращено на доработку',executor_done:'Завершённые обращения'};
const executorSections=[
 ['Запланированные работы','ex:section:planned'],['Повторное выполнение и переносы','ex:section:control'],
 ['Новые поручения','ex:section:executor_new'],['Обращения в работе','ex:section:executor_work'],
 ['Ответы на согласовании','ex:section:answers'],['Возвращено на доработку','ex:section:executor_revision'],
 ['Завершённые обращения','ex:section:executor_done'],['Все мои обращения','ex:section:all'],
 ['Главное меню','menu']
];
const listPrompts={
 start:'Введите дату начала периода (ДД.ММ.ГГГГ).',
 place_input:'Введите название населённого пункта Костромской области.',
 number:'Введите полный номер обращения, например 2026-0001.'
};
const workFilters={workKind:kinds,workStage:stages,workDeadline:deadlines,workFeedback:checks,workPhoto:{...photoFlags,flagged:'Все совпадения, включая прошлые'}};
const listFields=[
 ['workKind','Результат рассмотрения','workKinds','workKind','Все'],
 ['workStage','Контроль работ','workStages','workStage','Все'],
 ['workDeadline','Срок работ','workDeadlines','workDeadline','Все'],
 ['workFeedback','Подтверждение жителя','workFeedbacks','workFeedback','Все'],
 ['workPhoto','Проверка фото','workPhotos','workPhoto','Все'],
 ['category','Категория','category','categoryName','Все'],
 ['subcategory','Подкатегория','subcategory','subcategoryName','Все'],
 ['group','Группа обращений','groups','group','Все'],
 ['status','Статус','statuses','status','Все'],
 ['rating','Удовлетворённость','ratings','rating','Все оценки'],
 ['overdue','Просроченные','overdue','overdue','Все'],
 ['deadline','Срок ответа','deadlines','deadline','Все'],
 ['period','Период','period','period','За всё время'],
 ['place','Населённый пункт','place_menu','placeName','Все'],
 ['executor','Исполнитель','executors','executorName','Все'],
 ['number','Номер обращения','number_menu','number','Не указан'],
 ['order','Сортировка','order','order','Сначала новые']
];
const listDefaultKeys={...Object.fromEntries(Object.keys(workFilters).map(k=>[k,[k]])),
 category:['category','categoryName','subcategory','subcategoryName'],subcategory:['subcategory','subcategoryName'],
 overdue:['overdue'],status:['status'],group:['group'],rating:['rating'],deadline:['deadline'],period:['period','from','until'],place:['place','placeName'],executor:['executor','executorName'],
 number:['number'],order:['order']
};
function displayFilter(filters,key,name,empty){
  const options={...workFilters,rating:ratingFilters,deadline:deadlineFilters,order:orderLabels};
 if(key==='overdue')return filters.overdue?'Истёк срок первого ответа или работ':empty;
 if(key==='status'||key==='group')return statusLabel(filters[key]);
 return options[key]?.[filters[key]]||filters[name]||empty;
}
function filterLines(filters,{active=false,period=true}={}){
 return listFields.filter(([key])=>(period||key!=='period')&&(!active||filters[key]&&!(key==='order'&&filters[key]==='new')))
  .map(([key,title,,name,empty])=>`${title}: ${displayFilter(filters,key,name,empty)}`);
}
async function rememberList(u,state){
 if(state.report){
  await rememberReport(u,{...state.report,filters:state.filters});
  return dialog(u,'list_menu',state);
 }
 await db.query(`INSERT INTO complaint_list_preferences(user_id,scope,filters,page) VALUES($1,$2,$3,$4)
  ON CONFLICT(user_id,scope) DO UPDATE SET filters=EXCLUDED.filters,page=EXCLUDED.page`,
 [u.id,state.scope,state.filters,state.page||0]);
 return dialog(u,'list_menu',state);
}
async function openList(ctx,u,scope='all',page){
 if(!isListScope(scope))return msg(ctx,'Раздел обращений недоступен.');
 if(u.role==='citizen'){
  const draft=await s.getSession(u);
  if(draft?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,draft);
 }
 const saved=await db.one('SELECT filters,page FROM complaint_list_preferences WHERE user_id=$1 AND scope=$2',[u.id,scope]);
 const current=saved?null:await s.getSession(u);
 const previous=current?.step?.startsWith('list_')&&current.data.scope===scope?current.data:null;
 const state={scope,filters:saved?.filters||previous?.filters||(scope==='planned'?{order:'workDue'}:{}),page:saved?.page||previous?.page||0};
 return showList(ctx,u,state,page??state.page);
}
const listSize=3;
const bindList=(state,pairs)=>pairs.map(([label,action])=>[label,/^(list|view):/.test(action)?backToList(action,state):action]);
async function showList(ctx,u,state,page=0){
 page=Number.isSafeInteger(page)?Math.max(0,Math.min(page,1000000)):0;
 const {scope,filters}=state;
 let {rows,total}=await listComplaints(u,scope,filters,page,listSize);
 const last=Math.max(0,Math.ceil(total/listSize)-1);
 if(page>last){
  page=last;
  ({rows,total}=await listComplaints(u,scope,filters,page,listSize));
 }
 state.page=page;
 delete state.more;
 state.viewToken=randomUUID();
 const entries=rows.map(c=>[`№${c.reg_number} · ${complaintStatus(c)}`,
  c.overdue&&'⏰ Просрочен первый ответ · срок '+formatDate(c.due_at),
  c.current_overdue&&c.work_deadline==='overdue'&&'⏰ Просрочены работы · срок '+day(c.work.due),
  [c.category,c.settlement_label||'Населённый пункт не выделен'].join(' · '),
  'Поступило: '+formatDate(c.created_at),c.current_overdue&&c.work_deadline==='overdue'?stages[c.work.stage]:workLabel(c)].filter(Boolean).join('\n'));
 const actions=rows.map(c=>[`Открыть №${c.reg_number}`,`view:${c.id}`]);
 if(page>0)actions.push(['Предыдущая страница',`list:page:${page-1}`]);
 if(page<last)actions.push(['Следующая страница',`list:page:${page+1}`]);
 actions.push(['Фильтры','list:filters'],['Поиск по номеру','list:lookup']);
 if(!total)actions.push(['Сбросить фильтры','list:reset']);
 if(u.role==='admin')actions.push(['Сформировать отчёт','list:report'],
  state.userCard?['Назад к пользователю','list:user_back']:['Назад','adm:queues']);
 if(u.role==='executor')actions.push(['Мои задачи','ex:queue']);
 const selected=filterLines(filters,{active:true}).filter(line=>!line.startsWith('Сортировка:'))
  .map(line=>line.startsWith('Просроченные:')?'Просроченные':line);
 const filterText=selected.length?'Фильтры: '+selected.join(' · '):'Фильтры не установлены';
 const listText=`**${listLabels[scope]}**\nНайдено обращений: ${total} · Страница ${page+1} из ${last+1}\n${orderLabels[filters.order]||orderLabels.new}\n${filterText}\n\n${entries.join('\n\n')||'Обращения не найдены. Измените или сбросьте фильтры.'}`;
 const keys=buttons(bindList(state,actions));
 await panel(ctx,listText,keys);
 await rememberList(u,state);
}
async function filterMenu(ctx,u,state,more=Boolean(state.more)){
 const available=listFields.filter(([key])=>!['executor','workPhoto'].includes(key)||u.role==='admin');
 const fields=available.filter(([key])=>more?[...Object.keys(workFilters),'place','executor','number','order','rating','overdue','deadline'].includes(key):
  ['category','subcategory','group','status','period'].includes(key));
 const pairs=fields.map(([key,title,action])=>{
  const enabled=key==='overdue'?state.filters.overdue||state.filters.status==='overdue':state.filters[key]&&!(key==='order'&&state.filters[key]==='new');
  return [(enabled?'✓ ':'')+title,'list:'+action];
 });
 if(more)pairs.push(['Назад к фильтрам','list:filters']);
 else pairs.push(['Дополнительные фильтры','list:more'],['Сбросить всё','list:reset']);
 pairs.unshift(state.report?['Применить фильтры','report:summary']:['Применить фильтры','list:back']);
 pairs.push(['Главное меню','menu']);
 const {total}=await listComplaints(u,state.scope,state.filters,0,1,state.report?.basis);
 const active=filterLines(state.filters,{active:true}).filter(line=>u.role==='admin'||!line.startsWith('Исполнитель:')&&!line.startsWith('Проверка фото:'));
 if(!state.filters.period)active.push('Период: За всё время');
 if(!state.filters.overdue&&state.filters.status!=='overdue'&&more)active.push('Просроченные — истёк срок первого ответа или выполнения работ.');
 const text=`**${state.report?'Фильтры отчёта':'Фильтры обращений'}**\n${active.join('\n')}\n\nНайдено обращений: ${total}${total?'':'\nПо выбранным параметрам обращений нет.'}`;
 const keyboard=buttons(state.viewToken?bindList(state,pairs):pairs);
 return panel(ctx,text,keyboard);
}
async function saveFilter(ctx,u,state,changes){
 state.filters={...state.filters,...changes};
 state.page=0;
 delete state.entry;
 delete state.placeQuery;
 await rememberList(u,state);
 return filterMenu(ctx,u,state);
}
const cancelList=(d,step)=>cancelInput(d,step);
async function listChoices(ctx,u,state,key,values,page,cmd,choose){
 const current=listFields.find(field=>field[0]===key);
 const pairs=paginatedPairs(values,page,'list:'+cmd,([id,label])=>[`${String(state.filters[key])===String(id)?'✓ ':''}${clip(label,120)}`,`list:${choose}:${id}`],
  'Назад к фильтрам',state.more?'list:more':'list:filters');
 pairs.splice(pairs.length-1,0,['Все / сбросить','list:clear:'+key]);
 const body=`**${current[1]}**\nВыбрано: ${displayFilter(state.filters,key,current[3],current[4])}`;
 const keys=buttons(state.viewToken?bindList(state,pairs):pairs);
 return panel(ctx,body,keys);
}
function periodValues(first,last){
 const start=dayStart(first),end=followingDay(last);
 if(!start||!end||start>=end)return null;
 return {from:start.toISOString(),until:end.toISOString(),period:`${first}–${last}`};
}
async function processListText(ctx,u,state,text){
 const data=state.data;
 if(state.step==='list_lookup'){
  const matches=await searchComplaint(u,text);
  if(matches?.length===1){
   await dialog(u,'list_menu',data);
   return complaintCard(ctx,u,matches[0].id,data);
  }
  const message=!matches?'Введите номер в формате 2026-0010, №2026-0010 или 0010.':matches.length?
   'Найдено несколько обращений. Введите полный регистрационный номер.':'Обращение с таким номером не найдено или недоступно.';
  return panel(ctx,message,buttons([['Повторить поиск','list:lookup'],['Назад к списку','list:back']]));
 }
 if(state.step==='list_start'){
  if(!dayStart(text))return panel(ctx,listPrompts.start,cancelList(data,state.step));
  data.entry=text;
  return promptInput(ctx,u,'list_end',data,'Введите дату окончания периода (ДД.ММ.ГГГГ).');
 }
 if(state.step==='list_end'){
  const values=periodValues(data.entry,text);
  if(!values)return panel(ctx,'Введите дату окончания не раньше даты начала (ДД.ММ.ГГГГ).',cancelList(data,state.step));
  return saveFilter(ctx,u,data,values);
 }
 if(state.step==='list_number'){
  if(!/^\d{4}-\d{4,}$/.test(text))return panel(ctx,listPrompts.number,cancelList(data,state.step));
  return saveFilter(ctx,u,data,{number:text});
 }
 if(state.step==='list_place_input'||state.step==='list_place_choice'){
  const matches=findSettlements(text);
  if(!matches.length)return panel(ctx,missingSettlement,cancelList(data,state.step));
  if(matches.length===1)return saveFilter(ctx,u,data,{place:matches[0].id,placeName:settlementLabel(matches[0])});
  data.placeQuery=text;
  await dialog(u,'list_place_choice',data);
  return panel(ctx,'Найдено несколько населённых пунктов. Выберите нужный.',buttons(paginatedPairs(matches,0,'list:place_page',
   place=>[`${settlementLabel(place)} · ${place.district}`,`list:place:${place.id}`],'Назад к фильтрам','list:filters')));
 }
 return filterMenu(ctx,u,data);
}
async function processListControl(ctx,u,cmd,arg){
 const current=await s.getSession(u);
 if(!current?.step.startsWith('list_'))return panel(ctx,'Откройте список обращений для фильтрации.',mainMenu(u));
 const state=current.data;
 const page=/^\d+$/.test(arg||'')?Math.min(Number(arg),1000000):0;
 if(cmd==='filters'||cmd==='more'){
  delete state.entry;
  delete state.placeQuery;
  state.more=cmd==='more';
  await dialog(u,'list_menu',state);
  return filterMenu(ctx,u,state,cmd==='more');
 }
 if(state.report&&['back','page','report'].includes(cmd)){
  if(current.step!=='list_menu')return panel(ctx,'Завершите или отмените текущее изменение фильтра.');
  return showReport(ctx,u,{...state.report,filters:state.filters});
 }
 if(cmd==='user_back'&&state.userCard&&isStaff(u,'admin'))return management.restoreUser(ctx,u,state.userCard);
 if(cmd==='page'||cmd==='back')return showList(ctx,u,state,cmd==='back'?state.page||0:page);
 if(cmd==='report'&&isStaff(u,'admin'))return showReport(ctx,u,{basis:'received',kind:'summary',source:'filtered',
  filters:{...state.filters},listScope:state.scope});
 if(cmd==='lookup'&&!state.report)
  return promptInput(ctx,u,'list_lookup',state,'Введите регистрационный номер обращения. Например, 2026-0010.',[['Назад к списку','list:back']]);
 if(cmd==='reset'){
  const resetKey=randomUUID();
  await dialog(u,'list_reset_confirm',{...state,resetKey});
  return panel(ctx,'Сбросить все фильтры и вернуться к первой странице?',buttons([
   ['Да, сбросить всё','list:reset_yes:'+resetKey],['Нет, оставить фильтры','list:filters']]));
 }
 if(cmd==='reset_yes'&&current.step==='list_reset_confirm'&&state.resetKey===arg){
  delete state.resetKey;
  state.filters={};
  return saveFilter(ctx,u,state,{});
 }
 if(current.step==='list_reset_confirm')return panel(ctx,'Подтвердите сброс фильтров или вернитесь к настройкам.');
 if(cmd==='clear'&&Object.hasOwn(listDefaultKeys,arg)&&(arg!=='executor'||u.role==='admin')){
  return saveFilter(ctx,u,state,Object.fromEntries(listDefaultKeys[arg].map(k=>[k,null])));
 }
 if(cmd==='overdue'||cmd==='status'&&arg==='overdue'){
  const legacy=state.filters.status==='overdue';
  return saveFilter(ctx,u,state,{overdue:cmd==='status'||!(state.filters.overdue||legacy),...(legacy?{status:null}:{})});
 }
 if(cmd==='status'&&state.report&&Object.hasOwn(statusGroups,arg))return filterMenu(ctx,u,state);
 if(Object.hasOwn(listPrompts,cmd)){
  return promptInput(ctx,u,`list_${cmd}`,state,listPrompts[cmd]);
 }
 if(cmd==='period')return panel(ctx,`Период: ${state.filters.period||'За всё время'}`,buttons([
  ...periodChoices('list:period_pick','list:start','list:clear:period'),['Назад к фильтрам','list:filters']]));
 if(cmd==='period_pick'){
  const range=quickPeriod(arg);
  if(range)return saveFilter(ctx,u,state,periodValues(...range));
 }
 if(cmd==='number_menu'||cmd==='place_menu'){
  const place=cmd==='place_menu',key=place?'place':'number';
  return panel(ctx,`Выбрано: ${(place?state.filters.placeName:state.filters.number)||'Не указано'}`,buttons([
   ['Указать значение',place?'list:place_input':'list:number'],['Все / сбросить','list:clear:'+key],['Назад к фильтрам','list:filters']]));
 }
 if(cmd==='place'||cmd==='place_page'){
  if(current.step!=='list_place_choice')return filterMenu(ctx,u,state);
  const matches=findSettlements(state.placeQuery);
  if(cmd==='place_page')return showSettlementChoices(ctx,matches,page,'list','list:filters');
  const place=matches.find(row=>row.id===arg);
  if(place)return saveFilter(ctx,u,state,{place:place.id,placeName:settlementLabel(place)});
 }
 if(cmd==='order')return listChoices(ctx,u,state,'order',Object.entries(orderLabels),0,'order','sort');
 if(cmd==='sort'&&Object.hasOwn(orderLabels,arg))return saveFilter(ctx,u,state,{order:arg});
 const choices={...Object.fromEntries(Object.entries(workFilters).filter(([k])=>k!=='workPhoto'||u.role==='admin').map(([k,v])=>[k+'s',[k,Object.entries(v)]])),groups:['group',Object.entries(statusGroups).map(([k,v])=>[k,v.label])],
  ratings:['rating',Object.entries(ratingFilters)],deadlines:['deadline',Object.entries(deadlineFilters)]};
 if(Object.hasOwn(choices,cmd)){
  const [key,items]=choices[cmd];
  return listChoices(ctx,u,state,key,items,page,cmd,key);
 }
 if(Object.values(choices).some(([key,items])=>key===cmd&&items.some(([id])=>id===arg)))
  return saveFilter(ctx,u,state,{[cmd]:arg});
 if(cmd==='statuses')return listChoices(ctx,u,state,'status',statusOptions(state.scope)
  .filter(([key])=>key!=='overdue'&&(!state.report||!Object.hasOwn(statusGroups,key))),page,'statuses','status');
 if(cmd==='status'&&statusOptions(state.scope).some(([key])=>key===arg))return saveFilter(ctx,u,state,{status:arg});
 if(cmd==='category'||cmd==='subcategory'){
  if(cmd==='subcategory'&&!state.filters.category)return panel(ctx,'Сначала выберите категорию.',buttons([['Выбрать категорию','list:category'],['Назад к фильтрам','list:filters']]));
  const values=await s.categories(cmd==='subcategory'?state.filters.category:null);
  return listChoices(ctx,u,state,cmd,values.map(x=>[x.id,x.name]),page,cmd,'set_'+cmd);
 }
 if((cmd==='set_category'||cmd==='set_subcategory')&&asId(arg)){
  const category=await s.category(arg);
  if(category?.active&&cmd==='set_category'&&!category.parent_id)
   return saveFilter(ctx,u,state,{category:category.id,categoryName:category.name,
    ...(category.id===state.filters.category?{}:{subcategory:null,subcategoryName:null})});
  if(category?.active&&cmd==='set_subcategory'&&category.parent_id===state.filters.category)
   return saveFilter(ctx,u,state,{subcategory:category.id,subcategoryName:category.name});
 }
 if(u.role==='admin'&&cmd==='executors'){
  const values=await s.availableExecutors();
  return listChoices(ctx,u,state,'executor',[['none','Исполнитель не назначен'],['waiting','Ожидают назначения / переназначения'],
   ...values.map(x=>[x.id,x.name])],page,'executors','executor');
 }
 if(u.role==='admin'&&cmd==='executor'){
  const name={none:'Не назначен',waiting:'Ожидают назначения / переназначения'}[arg];
  if(typeof name==='string')return saveFilter(ctx,u,state,{executor:arg,executorName:name});
  const executor=(await s.availableExecutors()).find(item=>item.id===arg);
  if(executor)return saveFilter(ctx,u,state,{executor:executor.id,executorName:executor.name});
 }
 return filterMenu(ctx,u,state);
}

async function adminHome(ctx,u){return panel(ctx,'⚙️ Управление сервисом',buttons([
 ['📋 Очереди обращений','adm:queues'],
 [['📊 Отчётность','adm:stats'],['📜 Журнал действий','adm:audit:0']],
 [['👥 Пользователи','adm:users'],['Исполнители','adm:executors']],
 [['🗂️ Категории','adm:categories'],['🔀 Маршрутизация','adm:routes']],
 ['⏰ Сроки','adm:deadlines'],[['Состояние системы','adm:health'],['Системные ошибки','adm:errors:0']],
 ...(privacy.privacyAdmin(u)?[['Запросы на удаление данных','privacy:queue:0']]:[]),
 ['Главное меню','menu']]));}
function workloadText(item){
 return ['Активных обращений: '+item.active,'Ожидают принятия: '+item.pending,'В работе: '+item.working,
  'Просрочено: '+item.overdue,'Срок истекает в течение суток: '+item.soon,
  ...(item.overloaded?['⚠️ Исполнитель перегружен. Порог: '+item.threshold]:[])].join('\n');
}
async function showAdminExecutors(ctx,page=0){
 const [all,loads]=await Promise.all([s.availableExecutors(),s.executorLoads()]);
 const byId=new Map(loads.map(item=>[item.id,item]));
 const rows=all.slice(page*4,page*4+4).map(item=>[item.name,clip(item.specialization||'Без закреплённых подкатегорий',470),
  byId.has(item.id)?workloadText(byId.get(item.id)):''].filter(Boolean).join('\n'));
 const pairs=[];
 if(page)pairs.push(['Назад',`adm:executors:${page-1}`]);
 if(all.length>(page+1)*4)pairs.push(['Далее',`adm:executors:${page+1}`]);
 pairs.push(['Изменить порог нагрузки','adm:overload_threshold'],['Маршрутизация','adm:routes'],['К администрированию','adm:home']);
 return panel(ctx,`**Исполнители**\n${rows.join('\n')||'Активных исполнителей нет.'}`,buttons(pairs));
}
const periodChoices=(prefix,custom,all)=>[['За всё время',all],['Сегодня',prefix+':today'],
 ['Последние 7 дней',prefix+':week'],['Текущий месяц',prefix+':month'],['Предыдущий месяц',prefix+':previous'],['Произвольный период',custom]];
const reportOptions=()=>buttons([...periodChoices('report:pick','report:custom','report:pick:all'),['Назад к отчёту','report:summary']]);
async function showReportPeriod(ctx,u,state){
 await dialog(u,'report_result',state);
 return panel(ctx,`Период: ${state.filters.period||'За всё время'}`,reportOptions());
}
const reportPeriodBack=[['Назад','report:period_back']];

const defaultReport=()=>({basis:'received',kind:'summary',source:'all',filters:{}});
function visibleReportSettings(state){
 const {batch,entry,flowKey,inputPrompt,inputButtons,...preferences}=state;
 const scope=state.scope||state.listScope;
 return {...preferences,scope:isListScope(scope)?scope:'all',filters:state.filters||{}};
}
const reportSource=scope=>scope==='all'?'Все обращения':listLabels[scope]||'Все обращения';
async function rememberReport(u,state){
 await db.query(`INSERT INTO complaint_list_preferences(user_id,scope,filters,page) VALUES($1,'report',$2,0)
  ON CONFLICT(user_id,scope) DO UPDATE SET filters=EXCLUDED.filters`,[u.id,state]);
}
async function adminStats(ctx,u,openFiles=false){
 const saved=await db.one("SELECT filters FROM complaint_list_preferences WHERE user_id=$1 AND scope='report'",[u.id]);
 const state=visibleReportSettings({...defaultReport(),...saved?.filters});
 return openFiles?reportPicker(ctx,u,state,{key:randomUUID(),selected:[]}):showReport(ctx,u,state);
}
async function showReport(ctx,u,state){
 state=visibleReportSettings(state);
 const {filters,basis,scope}=state;
 const {total}=await listComplaints(u,scope,filters,0,1,basis);
 await rememberReport(u,state);
 await dialog(u,'report_result',state);
 const active=filterLines(filters,{active:true,period:false}).filter(line=>!line.startsWith('Сортировка:'));
 const text=['**Отчётность**','Источник выборки: '+reportSource(scope),
  'Период: '+(filters.period||'За всё время'),'Основание периода: '+dateBases[basis],
  active.length?'Активные фильтры: '+active.join('; '):'Активные фильтры: отсутствуют',
  'Найдено обращений: '+total].join('\n');
 return panel(ctx,text,buttons([
  ['📄 Сформировать файлы','report:files'],
  [['Настроить фильтры','report:filters'],['Выбрать период','report:period']],
  [['Основание периода','report:bases'],['Источник выборки','report:sources']],
  [['Статистика','report:statistics'],['Разбивки','report:groups']],
  ['Назад',state.listScope?'report:list':'adm:home']]));
}
const reportJobs=new Map(),failedReports=new Map();
async function authorizeReport(u){
 const fresh=await s.findUser(u.max_id);
 if(!isStaff(fresh,'admin'))throw new Error('Выгрузка доступна только активному администратору.');
 return fresh;
}
async function reportSnapshot(u,state){
 const actor=await authorizeReport(u);
 const settings=visibleReportSettings(state);
 const formedAt=new Date();
 const reportId=randomUUID().split('-')[0];
 const report=await periodReport(actor,settings);
 const metadata={period:settings.filters.period||'За всё время',basis:settings.basis,
  selection:filterLines(settings.filters,{active:true,period:false}),source:reportSource(settings.scope),
  photos:state.photos,formedAt,reportId};
 return {report,metadata,settings};
}
async function deliverReport(u,ctx,type,content,index,total,snapshot){
 await authorizeReport(u);
 const {title,format}=reportTypes[type];
 const name=reportFilename(type,snapshot.metadata,index,total);
 const text=title+' готов'+(total>1?` · часть ${index+1} из ${total}`:'.');
 if(local){
  const key=await saveLocalFile(content,format);
  await authorizeReport(u);
  return msg(ctx,text,undefined,[localFileAttachment(key,'file',name)],false);
 }
 const attachment=await uploadMaxFile(bot.api,content,name,format==='pdf'?'application/pdf':'text/csv; charset=utf-8');
 return sendMaxAttachment(async value=>{
  await authorizeReport(u);
  return msg(ctx,text,undefined,[value],false);
 },attachment);
}
async function executeReport(ctx,u,snapshot,items,progress){
 const {report,metadata,settings}=snapshot;
 return runReportBatch({items,
  build:async type=>{await authorizeReport(u);return buildReportFiles(report,type,metadata,async missing=>{
   await s.audit(u,'report_attachment_unavailable','complaints',missing.complaintId,{attachment_id:missing.attachmentId});
  });},
  deliver:(...args)=>deliverReport(u,ctx,...args,snapshot),
  onProgress:async type=>{
   if(progress&&reportTypes[type].format==='pdf')await msg(ctx,`Формируется ${reportTypes[type].title}. Обращений: ${report.total}.`,undefined,[],false);
  },
  onError:async(type,stage,error)=>{
   await recordError('reports',error);
   await s.audit(u,'report_export_failed','complaints',null,{type,stage,reportId:metadata.reportId});
  }
 });
}
async function finishReport(ctx,u,snapshot,result){
 await authorizeReport(u);
 const {report,metadata,settings}=snapshot;
 await s.audit(u,'report_export','complaints',null,{period:metadata.period,basis:metadata.basis,scope:settings.scope,
  filters:settings.filters,complaints:report.total,reportId:metadata.reportId,completed:result.completed,failed:result.failed});
 const key=String(u.id);
 if(result.failed.length){
  failedReports.delete(key);
  if(failedReports.size>=20)failedReports.delete(failedReports.keys().next().value);
  failedReports.set(key,{snapshot,items:result.failed});
 }else failedReports.delete(key);
 const text=`Формирование завершено.\nВыполнено форматов: ${result.completed.length} из ${result.completed.length+result.failed.length}.\nОтправлено файлов: ${result.delivered}.`+
  (result.failed.length?'\nСбой: '+result.failed.map(item=>reportTypes[item.type].title+' ('+(item.stage==='delivery'?'доставка':'формирование')+')').join(', ')+'.':'');
 return msg(ctx,text,buttons([...(result.failed.length?[['Повторить неудачные','report:retry:'+metadata.reportId]]:[]),
  ['Сформировать ещё файлы','report:reopen:files'],['Изменить параметры','report:reopen']]));
}
function launchBatch(ctx,u,snapshot,items){
 const key=String(u.id);
 if(reportJobs.has(key))return msg(ctx,'Ваш отчёт уже формируется.');
 const task=Promise.resolve().then(async()=>{
  const result=await executeReport(ctx,u,snapshot,items,true);
  await finishReport(ctx,u,snapshot,result);
 }).catch(error=>recordError('reports',error)).finally(()=>reportJobs.delete(key));
 reportJobs.set(key,task);
}
async function exportReport(ctx,u,state,format,stats=false){
 const key=String(u.id);
 if(reportJobs.has(key))return msg(ctx,'Ваш отчёт уже формируется.');
 const snapshot=await reportSnapshot(u,state);
 const type=stats?'statistics':state.kind+'-'+format;
 const result=await executeReport(ctx,u,snapshot,[{type}],false);
 return finishReport(ctx,u,snapshot,result);
}
async function reportPicker(ctx,u,state,batch){
 const keys=Object.keys(reportTypes),selected=batch.selected;
 const actions=keys.map(type=>[(selected.includes(type)?'✓ ':'')+reportTypes[type].title,`report:toggle:${type}:${batch.key}`]);
 actions.push([selected.length===keys.length?'Снять выбор':'Выбрать все',`report:toggle:all:${batch.key}`]);
 if(selected.includes('detail-pdf'))actions.push(['Фотографии: '+(state.photos===false?'выключены':'включены'),`report:toggle:photos:${batch.key}`]);
 actions.push([`Сформировать выбранные (${selected.length})`,'report:generate:'+batch.key],
  ['О форматах','report:formats:'+batch.key],['Назад','report:summary']);
 const text=`**Выберите необходимые отчёты**\nИсточник: ${reportSource(state.scope)}. Выбрано: ${selected.length}.`;
 await panel(ctx,text,buttons(actions));
 return dialog(u,'report_result',{...state,batch});
}
async function processReportControl(ctx,u,cmd,arg,arg2){
 if(!isStaff(u,'admin'))return panel(ctx,'Доступ только администратору.');
 const current=await s.getSession(u);
 if(current?.data?.report&&current.step.startsWith('list_')){
  if(cmd==='summary'&&!['list_start','list_end','list_number','list_place_input','list_place_choice','list_reset_confirm'].includes(current.step))
   return showReport(ctx,u,{...current.data.report,filters:current.data.filters});
  return panel(ctx,'Сначала завершите настройку фильтра или отмените ввод.');
 }
 if(!current?.step.startsWith('report_'))return panel(ctx,'Откройте раздел «Отчёты и статистика».',mainMenu(u));
 const {entry,batch,...raw}=current.data;
 const state=visibleReportSettings(raw);
 if(cmd==='period_back'){
  if(current.step==='report_end')return promptInput(ctx,u,'report_start',state,
   `Введите дату начала отчётного периода (ДД.ММ.ГГГГ). Ранее введено: ${entry}.`,reportPeriodBack);
  return showReportPeriod(ctx,u,state);
 }
 if(cmd==='filters'&&current.step==='report_result'){
  const filter={scope:state.scope,report:state,filters:{...state.filters}};
  await dialog(u,'list_menu',filter);
  return filterMenu(ctx,u,filter);
 }
 if((cmd==='cancel'||cmd==='summary')&&['report_end','report_start'].includes(current.step))return handleOperation(ctx,u,'ask',current.data.flowKey);
 if(cmd==='cancel'||cmd==='summary')return showReport(ctx,u,state);
 if(current.step!=='report_result')return panel(ctx,'Сначала закончите ввод дат или отмените его.',cancelInput(current.data,current.step));
 if(cmd==='files')return reportPicker(ctx,u,state,{key:randomUUID(),selected:[]});
 if(cmd==='picker'&&batch?.key===arg){
  batch.confirmed=false;
  batch.key=randomUUID();
  return reportPicker(ctx,u,state,batch);
 }
 if(cmd==='formats'&&batch?.key===arg)return panel(ctx,[
  '**Форматы отчётов**',
  'Сводный PDF — статистика и краткий реестр без фотографий.',
  'Подробный PDF — карточки обращений, ответы и фотографии.',
  'Сводный CSV реестра — краткая таблица всех выбранных обращений.',
  'Подробный CSV реестра — таблица с описаниями и ответами.',
  'CSV статистики — числовые показатели и разбивки.'
 ].join('\n\n'),buttons([['Назад','report:picker:'+batch.key]]));
 if(cmd==='toggle'&&batch?.key===arg2){
  if(arg==='all')batch.selected=batch.selected.length===Object.keys(reportTypes).length?[]:Object.keys(reportTypes);
  else if(arg==='photos'&&batch.selected.includes('detail-pdf')){
   state.photos=state.photos===false;
   await rememberReport(u,state);
  }else if(Object.hasOwn(reportTypes,arg)){
   batch.selected=batch.selected.includes(arg)?batch.selected.filter(type=>type!==arg):[...batch.selected,arg];
  }
  batch.confirmed=false;
  batch.key=randomUUID();
  return reportPicker(ctx,u,state,batch);
 }
 if(cmd==='generate'||cmd==='generate_yes'){
  if(batch?.key!==arg||cmd==='generate_yes'&&!batch.confirmed)return panel(ctx,'Выбор файлов устарел. Откройте формирование заново.');
  if(!batch.selected.length)return panel(ctx,'Выберите хотя бы один формат.',buttons([['К выбору файлов','report:picker:'+batch.key]]));
  if(reportJobs.has(String(u.id)))return panel(ctx,'Ваш отчёт уже формируется.');
  const snapshot=await reportSnapshot(u,state);
  if(cmd==='generate'&&(batch.selected.length>=3||snapshot.report.total>=100&&batch.selected.some(type=>type.endsWith('-pdf')))){
   batch.confirmed=true;
   batch.key=randomUUID();
   await dialog(u,'report_result',{...state,batch});
   return panel(ctx,`Будет сформировано видов отчётов: ${batch.selected.length}.\nОбращений в выборке: ${snapshot.report.total}.\nФотографии в подробном PDF: ${state.photos===false?'выключены':'включены'}.`,
    buttons([['Подтвердить формирование','report:generate_yes:'+batch.key],['Назад к выбору','report:picker:'+batch.key]]));
  }
  await dialog(u,'report_result',state);
  await msg(ctx,`Отчёт поставлен в очередь. Обращений: ${snapshot.report.total}.`,undefined,[],false);
  return launchBatch(ctx,u,snapshot,batch.selected.map(type=>({type})));
 }
 if(cmd==='retry'){
  const previous=failedReports.get(String(u.id));
  if(!previous||arg!==previous.snapshot.metadata.reportId)return panel(ctx,'Этот пакет уже недоступен для повтора.');
  if(reportJobs.has(String(u.id)))return panel(ctx,'Ваш отчёт уже формируется.');
  failedReports.delete(String(u.id));
  return launchBatch(ctx,u,previous.snapshot,previous.items);
 }
 if(cmd==='list'&&state.listScope)return openList(ctx,u,state.listScope);
 if(cmd==='period')return showReportPeriod(ctx,u,state);
 const range=quickPeriod(cmd==='pick'?arg:cmd);
 if(range||cmd==='pick'&&arg==='all'){
  const selection=range?periodValues(...range):{from:null,until:null,period:null};
  return showReport(ctx,u,{...state,filters:{...state.filters,...selection}});
 }
 if(cmd==='custom'){
  return promptInput(ctx,u,'report_start',state,'Введите дату начала отчётного периода (ДД.ММ.ГГГГ).',reportPeriodBack);
 }

 if(cmd==='options')return panel(ctx,'**Параметры отчёта**',buttons([
  ['Период','report:period'],['Основание периода','report:bases'],['Выборка обращений','report:sources'],['К отчёту','report:summary']]));
 if(cmd==='bases')return panel(ctx,'Выберите основание периода.',buttons([
  ...Object.entries(dateBases).map(([key,label])=>[`${key===state.basis?'✓ ':''}${label}`,`report:basis:${key}`]),['К отчёту','report:summary']]));
 if(cmd==='basis'&&Object.hasOwn(dateBases,arg))return showReport(ctx,u,{...state,basis:arg});
 if(cmd==='sources')return panel(ctx,'Выберите источник выборки.',buttons([
  ...['all','moderation','active','completed','answers','overdue','waiting','no_executor','planned','control'].map(scope=>
   [(state.scope===scope?'✓ ':'')+reportSource(scope),'report:source:'+scope]),['К отчёту','report:summary']]));
 if(cmd==='source'&&['all','moderation','active','completed','answers','overdue','waiting','no_executor','planned','control'].includes(arg))
  return showReport(ctx,u,{...state,scope:arg});
 if(cmd==='photos'&&state.kind==='detail')return showReport(ctx,u,{...state,photos:state.photos===false});
 if(cmd==='types')return panel(ctx,'Выберите вид отчёта.\n\nСводный — статистика и краткий перечень выбранных обращений: номера, категории, статусы, исполнители, сроки, результаты и оценки. Фотографии доступны в подробном отчёте.\n\nПодробный — статистика и полные карточки с адресами, описаниями, уточнениями, фотографиями, ответами, причинами отклонения и оценками.',buttons([
  [state.kind==='summary'?'✓ Сводный':'Сводный','report:type:summary'],
  [state.kind==='detail'?'✓ Подробный':'Подробный','report:type:detail'],['К отчёту','report:summary']]));
 if(cmd==='type'&&['summary','detail'].includes(arg))return showReport(ctx,u,{...state,kind:arg});
 if(cmd==='csv')return exportReport(ctx,u,state,'csv',true);
 if(cmd==='file'&&['pdf','csv'].includes(arg))return exportReport(ctx,u,state,arg);
 if(cmd==='statistics'){
  const [result,loads]=await Promise.all([periodReport(u,state),s.executorLoads()]);
  return panel(ctx,['**Статистика обращений**',...[...result.metrics,...result.workMetrics].map(([label,value])=>label+': '+value),'',timeExplanation,
   '', 'Перегружено исполнителей по текущей нагрузке: '+loads.filter(item=>item.overloaded).length].join('\n'),
   buttons([['Разбивки','report:groups'],['Нагрузка исполнителей','adm:executors'],['Назад','report:summary']]));
 }
 if(cmd==='groups'){
  const keys=Object.entries(reportGroups);
  return panel(ctx,'Выберите разбивку отчёта.',buttons(paginatedPairs(keys,asId(arg)||0,'report:groups',
   ([key,title])=>[title,`report:group:${key}:0`],'К отчёту','report:summary')));
 }
 if(cmd==='group'&&Object.hasOwn(reportGroups,arg)){
  const report=await periodReport(u,visibleReportSettings(state));
  const rows=report.groups[arg];
  const page=/^\d+$/.test(arg2||'')?Number(arg2):0;
  const size=arg.startsWith('work_')?2:arg==='monthly'||/^(ratings|time)_/.test(arg)?4:12;
  const from=page*size;
  const values=rows.slice(from,from+size).map(([label,count,feedback])=>arg.startsWith('work_')?
   '**'+clip(label,120)+'** · '+count+'\n'+feedback.map(([name,value])=>name+': '+value).join('\n'):arg==='monthly'?
   label+'\n'+monthlyIndicators.map(([name,key,unit])=>name+': '+monthlyValue(feedback,key,unit)).join('\n')+'\n':
   arg.startsWith('time_')?
   `**${clip(label,150)}**\n${timeIndicators.map(([name,key])=>`${name}: ${timeValue(feedback,key)}`).join('\n')}`:
   feedback?
   `**${clip(label,150)}**\n${feedbackIndicators.map(([name,key,unit])=>`${name}: ${feedback[key]===null?'Недостаточно данных':feedback[key]+(unit==='%'?'%':'')}`).join('\n')}`:
   `${clip(label,190)}: ${count}`);
  const pairs=[];
  if(page>0)pairs.push(['Назад',`report:group:${arg}:${page-1}`]);
  if(from+size<rows.length)pairs.push(['Далее',`report:group:${arg}:${page+1}`]);
  pairs.push(['К разбивкам','report:groups']);
  return panel(ctx,`**${reportGroups[arg]}**\n${arg==='monthly'?monthlyExplanation+'\n\n':''}${values.join('\n')||'Нет данных'}`,buttons(pairs));
 }
 return showReport(ctx,u,state);
}

const privacyLabels={pending:'На рассмотрении',retained:'Сохранение по основанию',refused:'Отказано',approved:'Отвязка анкеты одобрена',profile_unlinked:'Анкета отвязана'};
async function showOwnPrivacy(ctx,u,notice=''){
 await s.clearSession(u);
 const rows=await privacy.ownPrivacyRequests(u);
 const requests=rows.map(row=>'№'+row.id+' от '+formatDate(row.created_at)+' · '+privacyLabels[row.status]);
 return panel(ctx,[notice,'**Запросы на удаление данных**',...requests].filter(Boolean).join('\n'),buttons([
  ['Подать запрос','privacy:request'],['К моим данным','profile']]));
}
async function showPrivacyPreview(ctx,u,id){
 await s.clearSession(u);
 const row=await privacy.privacyPreview(u,id);
 if(!row)return msg(ctx,'Запрос не найден.');
 const pending=row.status==='pending'||row.status==='approved';
 const actions=pending?[
  ['Есть основания для хранения','privacy:decision:'+id+':retained'],
  ['Отказать по зарегистрированному решению','privacy:decision:'+id+':refused'],
  ...(row.status==='pending'?[['Одобрить отвязку анкеты','privacy:decision:'+id+':approved']]:[])
 ]:[];
 if(row.status==='approved'&&privacy.unlinkEnabled()&&!row.active&&!row.drafts)
  actions.push(['Подтвердить отвязку анкеты','privacy:confirm:'+id]);
 return panel(ctx,[
  '**Запрос №'+id+'** · '+privacyLabels[row.status],'Рассмотреть до: '+formatDate(row.review_due_at),
  'Обращения: '+row.cases+' (открыто '+row.active+') · Вложения: '+row.files+' · Записи уточнений: '+row.notes,
  'Черновики: '+row.drafts+' · Записи уведомлений: '+row.notifications,
  ...(row.decision_ref?['Документ решения: '+plainMarkdown(row.decision_ref)]:[]),
  'Перед решением проверьте основания хранения. Отвязка стирает поля анкеты и связь с MAX. Архив обращений, переписка, файлы и резервные копии требуют отдельной проверки по регламенту.'
 ].join('\n\n'),buttons([...actions,['К запросам','privacy:queue:0']]));
}
async function showPrivacyPolicy(ctx,u){
 await s.clearSession(u);
 const policy=await privacy.privacySettings(u);
 return panel(ctx,['**Контроль хранения и рассмотрения**','Срок рассмотрения новых запросов, дней: '+policy.review,
  'Просрочено запросов: '+policy.overdue,'Контроль срока закрытых или отклонённых обращений: '+(policy.retention?policy.retention+' дн.':'выключен'),
  'Обращений к проверке срока: '+policy.retention_due,'По наступлении срока запись попадает в список для ручной проверки.'].join('\n'),buttons([
  ['Предпросмотр записей','privacy:retention:0'],['Настроить сроки','privacy:policy_edit'],['К запросам','privacy:queue:0']]));
}
async function handlePrivacy(ctx,u,state,cmd,arg,decision){
 if(u.role==='citizen'){
  if(cmd==='own')return showOwnPrivacy(ctx,u);
  if(cmd==='request'){
   const key=randomUUID();
   await dialog(u,'privacy_request',{key});
   return panel(ctx,'Подать запрос на рассмотрение возможности удаления персональных данных?',buttons([
    ['Да, подать запрос','privacy:submit:'+key],['Вернуться назад','privacy:own']]));
  }
  if(cmd==='submit'&&state?.step==='privacy_request'&&arg===state.data.key){
   const saved=await privacy.submitPrivacyRequest(u);
   return showOwnPrivacy(ctx,u,saved?'Запрос №'+saved.id+' зарегистрирован.':'У вас уже есть открытый запрос.');
  }
  return msg(ctx,'Действие недоступно.');
 }
 if(!privacy.privacyAdmin(u))return msg(ctx,'Доступ запрещён.');
 const id=asId(arg);
 if(cmd==='view'&&id)return showPrivacyPreview(ctx,u,id);
 if(cmd==='decision'&&id&&['retained','refused','approved'].includes(decision)){
  const review=await privacy.privacyPreview(u,id);
  if(!['pending','approved'].includes(review?.status))return msg(ctx,'Запрос уже рассмотрен.');
  return promptInput(ctx,u,'a_privacy_reference',{id,decision},
   'Решение: '+privacyLabels[decision]+'. Введите номер документа, в котором зафиксированы проверка оснований и решение.',[
    ['Назад','privacy:view:'+id]]);
 }
 if(cmd==='confirm'&&id&&privacy.unlinkEnabled()){
  const row=await privacy.privacyPreview(u,id);
  if(row?.status!=='approved'||row.active||row.drafts)return msg(ctx,'Отвязка сейчас недоступна.');
  const key=randomUUID();
  await dialog(u,'a_privacy_unlink',{id,key});
  return panel(ctx,'Стереть поля анкеты и разорвать связь с MAX после проверки зарегистрированного решения?',buttons([
   ['Да, отвязать анкету','privacy:execute:'+id+':'+key],['Назад','privacy:view:'+id]]));
 }
 if(cmd==='execute'&&state?.step==='a_privacy_unlink'&&id===state.data.id&&decision===state.data.key){
  const done=await privacy.unlinkProfile(u,id);
  await msg(ctx,done?'Анкета отвязана.':'Запрос уже обработан.');
  return showPrivacyPreview(ctx,u,id);
 }
 if(cmd==='policy')return showPrivacyPolicy(ctx,u);
 if(cmd==='policy_edit')return promptInput(ctx,u,'a_privacy_policy',{},
  'Введите через пробел срок рассмотрения нового запроса и срок контроля хранения закрытых обращений в днях. 0 отключает контроль хранения.',[
   ['Назад','privacy:policy']]);
 const page=Math.min(id||0,100000);
 if(cmd==='queue'||cmd==='retention'){
  await s.clearSession(u);
  const rows=cmd==='queue'?await privacy.privacyRequests(u,page*5):await privacy.retentionPreview(u,page);
  const pairs=cmd==='queue'?rows.slice(0,5).map(row=>['№'+row.id+' · '+privacyLabels[row.status],'privacy:view:'+row.id]):[];
  if(page)pairs.push(['Назад','privacy:'+cmd+':'+(page-1)]);
  if(rows.length>5)pairs.push(['Далее','privacy:'+cmd+':'+(page+1)]);
  pairs.push(cmd==='queue'?['Сроки и хранение','privacy:policy']:['К настройкам','privacy:policy'],['К администрированию','adm:home']);
  const title=cmd==='queue'?'Запросы на удаление данных':'Предпросмотр записей по сроку хранения';
  const lines=cmd==='retention'?rows.slice(0,5).map(row=>'№'+row.reg_number+' · '+formatDate(row.ended)+' · вложений: '+row.files):[];
  return panel(ctx,[title,...lines,...(rows.length?[]:['Записей нет.'])].join('\n\n'),buttons(pairs));
 }
 return msg(ctx,'Действие устарело.');
}
async function showSystemHealth(ctx){
 const status=bot.monitor?.status()||{};
 const labels={ok:'Работает',error:'Ошибка',blocked:'Заблокировано',disabled:'Отключено',stale:'Нет свежей проверки',starting:'Ожидает проверки',local:'Локальный режим'};
 const components={application:'Приложение',database:'PostgreSQL',storage:'Хранилище',jobs:'Фоновые задачи',max:'MAX API',backup:'Резервирование'};
 const lines=Object.entries(components).map(([key,title])=>title+': '+(labels[status[key]]||'Нет данных'));
 return panel(ctx,['**Состояние системы**',...lines,'Последняя проверка: '+(status.lastCheck?formatDate(status.lastCheck):'—'),
  'Необработанных уведомлений: '+(status.notifications??'—'),'Просроченных обращений: '+(status.overdue??'—'),
  'Перегруженных исполнителей: '+(status.overloaded??'—')].join('\n'),buttons([
  ['Обновить','adm:health'],['Системные ошибки','adm:errors:0'],['К администрированию','adm:home']]));
}
async function showSystemErrors(ctx,page){
 const size=5;
 const rows=await db.many('SELECT * FROM system_errors ORDER BY last_seen DESC,id DESC LIMIT $1 OFFSET $2',[size+1,page*size]);
 const errors=rows.slice(0,size).map(event=>{
  const details=[event.diagnostics.type,...event.diagnostics.codes,...event.diagnostics.frames,
   event.diagnostics.httpStatus?'HTTP '+event.diagnostics.httpStatus:null].filter(Boolean).join(' · ');
  return '№'+event.id+' · '+formatDate(event.last_seen)+' · '+event.severity+' · '+event.component+'\n'+
   event.summary+' · повторов: '+event.occurrences+'\n'+plainMarkdown(details);
 });
 return panel(ctx,'**Системные ошибки**\n\n'+(errors.join('\n\n')||'Записей нет.'),buttons([
  ...(page?[['Назад','adm:errors:'+(page-1)]]:[]),...(rows.length>size?[['Далее','adm:errors:'+(page+1)]]:[]),
  ['К администрированию','adm:home']]));
}
async function showAudit(ctx,requested=0){
 const {rows,total,page,pages}=await auditPage(requested);
 const heading=`**Журнал действий**\nЗаписей: ${total} · Страница ${page+1} из ${pages}\nПорядок: от новых к старым.`;
 const paging=[];
 if(page>0)paging.push(['← Более новые',`adm:audit_page:${page-1}`]);
 if(page+1<pages)paging.push(['Более старые →',`adm:audit_page:${page+1}`]);
 const keyboard=buttons([...(paging.length?[paging]:[]),['Назад','adm:home'],['Главное меню','menu']]);
 const text=heading+'\n\n'+(rows.map(formatAuditEvent).join('\n\n')||'Записей пока нет.');
 return panel(ctx,text,keyboard);
}
const management=adminManagement({send:panel,buttons,openAssignments:(ctx,u,state)=>
 showList(ctx,u,{scope:'active',filters:{executor:state.id,executorName:'Выбранный исполнитель'},userCard:state},0)});
async function showRoutes(ctx,page=0){
 const cats=await s.categories();return panel(ctx,'🔀 Выберите категорию для настройки маршрута:',buttons(paginatedPairs(cats,page,'adm:routes_page',c=>[c.name,`adm:rparent:${c.id}`],'⚙️ Назад','adm:home')));
}
bot.command('start',run((ctx,u)=>requestMenu(ctx,u)));
bot.on('bot_started',run((ctx,u)=>requestMenu(ctx,u)));
bot.command('menu',run((ctx,u)=>requestMenu(ctx,u)));
bot.command('status',run(async(ctx,u)=>isPending(await s.getSession(u))?requestMenu(ctx,u):openList(ctx,u)));
bot.command('stats',run(async(ctx,u)=>isStaff(u,'admin')?(isPending(await s.getSession(u))?requestMenu(ctx,u):adminStats(ctx,u)):msg(ctx,'Доступ запрещён.')));

bot.on('message_created',run(async(ctx,u)=>{
 const rawText=ctx.message?.body?.text||'';
 const text=rawText.trim();
 if(/^\/\w+(?:\s|$)/.test(text))return; // handled by bot.command
 const state=await s.getSession(u);const step=state?.step||'';const d=state?.data||{};
 if(step.startsWith('nav_'))return menuExitPrompt(ctx,state);
 const att=(ctx.message?.body?.attachments||[]).filter(a=>['image','video'].includes(a.type));
 if(step==='cit_choice')return choicePrompt(ctx,d);
 if(step==='op_confirm')return msg(ctx,d.prompt,operationButtons(d));
 if(step==='manage_input')return management.onText(ctx,u,state,text);
 const retry=message=>(step==='p_email'?panel:msg)(ctx,message,d.flowKey?cancelInput(d,step,d.inputButtons):undefined);
 if(step.startsWith('list_'))return processListText(ctx,u,state,text);
 if((step.startsWith('a_')||step.startsWith('report_'))&&!isStaff(u,'admin'))return showMenu(ctx,u,'Доступ запрещён.');
 if(step.startsWith('m_')&&!isStaff(u,'admin','moderator'))return showMenu(ctx,u,'Доступ запрещён.');
 if(step.startsWith('e_')&&!isStaff(u,'admin','executor'))return showMenu(ctx,u,'Доступ запрещён.');
 if(/^(p_|c_|cit_)/.test(step)&&u.role!=='citizen')return showMenu(ctx,u,'Доступ запрещён.');
 if(step==='report_start'){
  if(!dayStart(text))return retry('Введите существующую дату начала (ДД.ММ.ГГГГ).');
  return promptInput(ctx,u,'report_end',{...d,entry:text},'Введите дату окончания отчётного периода (ДД.ММ.ГГГГ).',reportPeriodBack);
 }
 if(step==='report_end'){
  const {entry,flowKey,inputPrompt,inputButtons,...state}=d;
  const values=periodValues(entry,text);
  if(!values)return retry('Дата окончания должна быть не раньше даты начала (ДД.ММ.ГГГГ).');
  return showReport(ctx,u,{...state,filters:{...state.filters,...values}});
 }
 if(step==='p_name') {
  const name=normalizeName(text);
  if(!name)return retry(`Проверьте правильность введённых данных. ${namePrompt}. Например: Иванов Иван Иванович.`);
  return saveProfileField(ctx,u,'full_name',name);
 }
 if(step==='p_address')return askResidence(ctx,u,'region',d);
 if(/^p_(?:region|settlement)(?:_|$)/.test(step))
  return confirmResidenceInput(ctx,u,step.startsWith('p_region')?'region':'settlement',d,text.replace(/\s+/gu,' '));
 if(step==='p_street'){
  if(!d.regionConfirmed||!isResidenceRegion(d.region))return askResidence(ctx,u,'region',d);
  const addressPart=text.replace(/\s+/gu,' ');
  if(!/\p{L}/u.test(addressPart)||addressPart.length>160)return retry('Введите название длиной до 160 символов.');
  return saveProfileField(ctx,u,'address',[d.region,d.settlement,addressPart].join(', '));
 }
 if(step==='p_phone' && ctx.contactInfo?.tel){
  const phone=normalizePhone(ctx.contactInfo.tel);
  if(!phone)return retry(`Телефон из MAX имеет неверный формат. ${phonePrompt}`);
  return promptInput(ctx,u,'p_phone_confirm',{...d,phone},`Это ваш номер телефона ${phone}?`,
   [['Да','p:phone_yes'],['Ввести другой','p:phone_no']]);
 }
 if(step==='p_phone') {const phone=normalizePhone(text);return phone?saveProfileField(ctx,u,'phone',phone):retry(`Неверный номер. ${phonePrompt}`);}
 if(step==='p_email'){
  const error=emailError(rawText);
  if(error==='characters')return retry('**В адресе электронной почты есть недопустимые символы.**\n\nИспользуйте латинские буквы (английскую раскладку), цифры и допустимые специальные символы.\n\n'+emailExample+'\n\nВведите электронную почту повторно.');
  if(error)return retry('Проверьте адрес электронной почты. Он должен содержать имя пользователя, символ @ и домен.\n\n'+emailExample);
  return saveProfileField(ctx,u,'email',trimEmail(rawText));
 }
 if(step.startsWith('c_'))return citizenDraft.onText(ctx,u,state,text,att);
 if(step==='m_reject'){
  if(!d.key){d.key=randomUUID();await dialog(u,step,d);}
  if(text.length<3)return retry('Причина должна содержать не менее 3 символов.');
  await s.rejectComplaint(d.id,u,text);
  if(d.resume)await dialog(u,'list_menu',d.resume);
  else await s.clearSession(u);
  return msg(ctx,'Обращение отклонено.',buttons([['Открыть обращение','view:'+d.id],['К очереди модерации','mod:queue']]));
 }
 if(step==='m_info'||step==='e_info') {if(text.length<5)return retry('Напишите, что именно требуется уточнить.');await s.requestInfo(d.id,u,text,d.assignment);return showMenu(ctx,u,'Запрос отправлен гражданину.');}
 if(step==='m_return'){
  if(text.trim().length<5||text.length>1500)return retry('Напишите комментарий от 5 до 1500 символов.');
  return finishReturn(ctx,u,d,text.trim());
 }
 if(step==='cit_info'){
  if(text.length<3||text.length>3500)return retry('Напишите пояснение от 3 до 3500 символов.');
  const fileKey=randomUUID();
  return promptInput(ctx,u,'cit_info_files',{...d,text,fileKey,attachments:d.attachments||[]},
   'Добавьте до 5 фотографий или видео либо отправьте уточнение без вложений.',
   [['Отправить уточнение','cit_media:send:'+fileKey],['Назад к тексту','cit_media:edit:'+fileKey]]);
 }
 if(step==='cit_info_files'){
  if(!att.length)return retry('Прикрепите вложения или нажмите «Отправить уточнение».');
  if((d.attachments||[]).length+att.length>5)return retry('К уточнению можно приложить не более пяти вложений.');
  d.attachments=[...(d.attachments||[]),...att];
  await dialog(u,step,d);
  return retry('Вложений к уточнению: '+d.attachments.length);
 }
 if(['cit_work','m_work','e_work','m_match'].includes(step))return workInput(ctx,u,step,d,text,att);
 if(step==='cit_rating') {
  if(!text||text.length>1000)return retry('Введите комментарий до 1000 символов или пропустите его.');
  return saveRating(ctx,u,d.id,'unsatisfied',text);
 }
 if(step==='e_reason'){
  if(att.length||!validPhotoReason(text))return reasonPrompt(ctx,d);
  d.plan.photoReason=text;
  d.key=randomUUID();
  await dialog(u,'e_files',d);
  return answerPreview(ctx,d);
 }
 if(step==='e_answer'){
  if(!d.key){d.key=randomUUID();await dialog(u,step,d);}
  if(!d.plan?.kind)return answerPrompt(ctx,d);
  if(['planned','partial','done'].includes(d.plan.kind)&&!d.plan.due&&!d.plan.done){
   const date=dateInput(text);
   if(!date||!validPlanDate(d,date))return msg(ctx,'Укажите действительную дату ДД.ММ.ГГГГ. Для плана допустима дата от сегодняшнего дня, для выполнения — от регистрации обращения до сегодняшнего дня.');
   d.plan[d.plan.kind==='done'?'done':'due']=date;
   if(d.rev){await dialog(u,'e_files',d);return answerPreview(ctx,d);}
   await dialog(u,step,d);
   return answerPrompt(ctx,d);
  }
  if(text.length<5||text.length>3500)return answerPrompt(ctx,d);
  d.answer=text;
  d.attachments||=[];
  await dialog(u,'e_files',d);
  return answerPreview(ctx,d,'Можно приложить до пяти фотографий или видео.');
 }
 if(step==='e_files'){
  if(!d.key){d.key=randomUUID();await dialog(u,step,d);}
  if(!att.length)return answerPreview(ctx,d,'Пришлите файлы или отправьте ответ на согласование.');
  if(d.attachments.length+att.length>5)return answerPreview(ctx,d,'Лимит — 5 файлов.');
  if(att.some(a=>a.type==='image')&&d.plan)delete d.plan.photoReason;
  d.attachments.push(...att.map(a=>({type:a.type,payload:a.payload})));
  await dialog(u,'e_files',d);
  return answerPreview(ctx,d);
 }
 if(step==='e_decline'){if(text.length<5)return retry('Укажите причину отказа от исполнения.');await s.declineComplaint(d.id,u,text,d.assignment);return showMenu(ctx,u,'Обращение возвращено администратору.');}
 if(step==='a_role_target') {const [target,role]=text.split(/\s+/);if(!(/^(\d+|@?[a-zA-Z0-9_.]{3,64})$/.test(target))||!['citizen','moderator','executor','admin'].includes(role))return retry('Формат: MAX_ID роль\nРоли: citizen, moderator, executor, admin');let person;
 if(/^\d+$/.test(target)){
  person=await s.findUser(target);
 }else{
  person=await db.one('SELECT * FROM users WHERE lower(username)=lower($1)',[target.replace(/^@/,'')]);
  if(!person)return retry('Пользователь с таким никнеймом ещё не открывал бот. Укажите числовой MAX ID.');
 }
 return management.confirmRole(ctx,u,person,role,target);}
 if(step==='a_block') {const [target,flag]=text.split(/\s+/);if(!/^\d+$/.test(target)||!['0','1'].includes(flag))return retry('Формат: MAX_ID 0 (заблокировать) или MAX_ID 1 (разблокировать)');const person=await s.findUser(target);if(!person)return retry('Пользователь не найден');if(Number(person.id)===Number(u.id)&&flag==='0')return retry('Нельзя заблокировать себя');return management.confirmBlock(ctx,u,person,flag==='1');}
 if(step==='a_route_exec') {if(!/^\d+$/.test(text))return retry('Введите числовой MAX ID исполнителя.');const person=await s.findUser(text);if(!person||!isStaff(person,'executor'))return retry('Этот MAX ID не принадлежит активному исполнителю');await db.query('INSERT INTO routing(subcategory_id,executor_id) VALUES($1,$2) ON CONFLICT(subcategory_id,executor_id) DO UPDATE SET active=true',[d.subcategory_id,person.id]);await s.audit(u,'route_added','routing',d.subcategory_id,{executor_id:person.id});return showMenu(ctx,u,'Маршрутизация настроена.');}
 if(step==='a_reassign') {if(!/^\d+$/.test(text))return retry('Введите MAX ID исполнителя.');const person=await s.findUser(text);if(!person||!isStaff(person,'executor'))return retry('Исполнитель не найден или роль не назначена');await s.assignComplaint(d.id,person,u);return showMenu(ctx,u,'Обращение назначено.');}
 if(step==='a_cadd') {if(text.length<3||text.length>150)return retry('Название: 3–150 символов.');await db.query('INSERT INTO categories(name,parent_id) VALUES($1,NULL)',[text]);await s.audit(u,'category_created','categories',null,{name:text});return showMenu(ctx,u,'Категория добавлена.');}
 if(step==='a_sadd') {const [parent,...rest]=text.split(/\s+/),name=rest.join(' ');const cat=await s.category(parent);if(!cat||cat.parent_id!==null||name.length<3)return retry('Формат: ID_категории название подкатегории');await db.query('INSERT INTO categories(name,parent_id) VALUES($1,$2)',[name,cat.id]);await s.audit(u,'subcategory_created','categories',null,{parent:cat.id,name});return showMenu(ctx,u,'Подкатегория добавлена.');}
 if(step==='a_crename') {const [id,...rest]=text.split(/\s+/),name=rest.join(' ');if(!asId(id)||name.length<3)return retry('Формат: ID новое название');await db.query('UPDATE categories SET name=$1 WHERE id=$2',[name,id]);await s.audit(u,'category_renamed','categories',id,{name});return showMenu(ctx,u,'Название обновлено.');}
 if(step==='a_ctoggle') {if(!asId(text))return retry('Введите ID категории.');await db.query('UPDATE categories SET active=NOT active WHERE id=$1',[text]);await s.audit(u,'category_toggled','categories',text);return showMenu(ctx,u,'Видимость обновлена.');}
 if(step==='a_deadline') {const days=Number(text);if(!Number.isInteger(days)||days<1||days>365)return retry('Укажите целое число дней от 1 до 365.');await db.query("UPDATE settings SET value=$1 WHERE key='response_days'",[String(days)]);await s.audit(u,'deadline_updated','settings',null,{response_days:days});return showMenu(ctx,u,'Срок ответа изменён для новых обращений.');}
 if(step==='a_privacy_policy'&&privacy.privacyAdmin(u)){
  const match=/^(\d{1,5})\s+(\d{1,5})$/u.exec(text);
  if(!match||+match[1]<1||+match[1]>3650||+match[2]>36500)return retry('Введите два числа через пробел. Рассмотрение 1–3650 дней, хранение 0–36500 дней.');
  await privacy.privacySettings(u,[+match[1],+match[2]]);
  return showPrivacyPolicy(ctx,u);
 }
 if(step==='a_privacy_reference'&&privacy.privacyAdmin(u)){
  if(!/^[A-Za-zА-Яа-яЁё0-9._/-]{3,48}$/u.test(text))return retry('Введите регистрационный номер документа без пробелов.');
  await privacy.decidePrivacy(u,d.id,d.decision,text);
  return showPrivacyPreview(ctx,u,d.id);
 }
 if(step==='a_overload_threshold'){
  const value=Number(text);
  if(!/^\d+$/.test(text)||value<1||value>10000)return retry('Укажите целое число от 1 до 10 000.');
  await s.setExecutorThreshold(u,value);
  return showAdminExecutors(ctx);
 }
 if(step==='a_reaction') {const hrs=Number(text);if(!Number.isInteger(hrs)||hrs<1||hrs>720)return retry('Укажите число часов от 1 до 720.');await db.query("UPDATE settings SET value=$1 WHERE key='reaction_hours'",[String(hrs)]);await s.audit(u,'reaction_deadline_updated','settings',null,{reaction_hours:hrs});return showMenu(ctx,u,'Срок первой реакции изменён.');}
 if(step==='m_date'){
  const parts=text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const day=parts&&[parts[3],parts[2],parts[1]].join('.');
  if(!day||!dayStart(day))return retry('Введите существующую дату ГГГГ-ММ-ДД.');
  const rows=await db.many("SELECT id,reg_number FROM complaints WHERE status='new' AND created_at>=$1 AND created_at<$2 LIMIT 6",[dayStart(day),followingDay(day)]);
  await s.clearSession(u);
  return msg(ctx,'📅 Обращения за '+text+':',buttons([...rows.map(r=>[r.reg_number,`view:${r.id}`]),['🛡️ К очереди','mod:queue']]));
 }
 return msg(ctx,'Откройте меню для выбора действия.',mainMenu(u));
}));
async function handleCallback(ctx,u,raw=ctx.callback?.payload){
 const [payload,viewToken]=String(raw||'').split('~',2);const parts=payload.split(':');const [root,cmd,arg,arg2]=parts;
 // NOTE: Never use callbacks as authorization. Check current persisted role and ownership here.
 if(payload==='menu')return requestMenu(ctx,u);
 if(root==='nav')return handleMenuExit(ctx,u,cmd,arg);
 if(root==='draft')return handleDraft(ctx,u,cmd,arg);
 const currentView=await s.getSession(u);
 if(currentView?.step.startsWith('nav_'))return menuExitPrompt(ctx,currentView);
 if(viewToken&&currentView?.data?.viewToken!==viewToken)return msg(ctx,'Кнопка относится к предыдущему списку.');
 const list=viewToken&&currentView?.step==='list_menu'?currentView.data:undefined;
 const target=['view','history','versions'].includes(root)?asId(cmd):
  ['cit','mod','ex'].includes(root)||root==='adm'&&['reassign','history'].includes(cmd)?asId(arg):null;
 if(target&&isPending(currentView)&&String(currentView.data.id)!==String(target))return requestMenu(ctx,u,raw);
 if(!callbackKeepsOperation(currentView,root,cmd))return requestMenu(ctx,u);
 if(draftKey(currentView)&&!['c','e','view','history'].includes(root)&&
    !(root==='ex'&&cmd==='answer')&&payload!=='new')
  return requestMenu(ctx,u,target?raw:undefined);
 if(root==='rev'){
  const d=currentView?.data;
  if(!isStaff(u,'moderator','admin')||currentView?.step!=='m_return'||arg!==d.key)return msg(ctx,'Кнопка устарела.');
  if(cmd==='toggle'&&d.allowed.includes(arg2)){
   d.reasons=d.reasons.includes(arg2)?d.reasons.filter(k=>k!==arg2):[...d.reasons,arg2];
  }
  if(cmd==='skip'&&d.comment&&d.reasons.length&&!d.reasons.includes('other'))return finishReturn(ctx,u,d,'');
  return returnPrompt(ctx,u,d,cmd==='next'&&d.reasons.length>0);
 }
 if(root==='worklist'&&['planned','control'].includes(cmd))return openList(ctx,u,cmd);
 if(root==='choice')return finishChoice(ctx,u,currentView,cmd,arg);
 if(root==='work')return workCallback(ctx,u,cmd,asId(arg),arg2,currentView);
 if(root==='p'&&cmd?.startsWith('residence_')&&u.role==='citizen'&&u.consent_at)
  return residenceControl(ctx,u,currentView,cmd,arg,arg2);
 if(payload==='p:skip_street'&&u.role==='citizen'&&u.consent_at){
  if(currentView?.step!=='p_street')return msg(ctx,'Этот шаг уже завершён.');
  const d=currentView.data;
  if(!d.regionConfirmed||!isResidenceRegion(d.region))return askResidence(ctx,u,'region',d);
  return saveProfileField(ctx,u,'address',[d.region,d.settlement].join(', '));
 }
 if(root==='p' && ['phone_yes','phone_no'].includes(cmd)){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  const state=await s.getSession(u);
  if(state?.step!=='p_phone_confirm')return msg(ctx,'Подтверждение устарело.');
  if(cmd==='phone_no')return showProfileStep(ctx,u,'p_phone',state.data,'Введите другой номер телефона:');
  const phone=normalizePhone(state.data.phone);
  if(!phone)return showProfileStep(ctx,u,'p_phone',state.data,phonePrompt);
  return saveProfileField(ctx,u,'phone',phone);
 }
 if(root==='p'&&['address_back','region_back'].includes(cmd)&&u.role==='citizen'){
  if(cmd==='address_back'&&currentView?.step==='p_street')
   return askResidence(ctx,u,currentView.data.regionConfirmed?'settlement':'region',currentView.data);
  if(cmd==='region_back'&&currentView?.step.startsWith('p_settlement'))
   return askResidence(ctx,u,'region',currentView.data);
  return msg(ctx,'Кнопка устарела.');
 }
 if(root==='p'&&cmd==='previous'&&u.role==='citizen'&&profileBack[currentView?.step]?.[1]===payload){
  const [step,prompt]={name:['p_name',namePrompt],address:['p_region',regionPrompt],phone:['p_phone',phonePrompt]}[arg];
  if(step==='p_region')return askResidence(ctx,u,'region',currentView.data);
  return showProfileStep(ctx,u,step,currentView.data,prompt);
 }
 if(root==='consent'){
  if(u.role!=='citizen')return showMenu(ctx,u);
  if(cmd==='no')return msg(ctx,'Без согласия обработка обращений невозможна. Чтобы изменить решение, используйте /start.');
  if(cmd==='yes'){
   await s.updatePersonal(u,{consent_at:new Date()});
   // Keep the receipt in the consent panel and start the form as a new message.
   await editPanel(ctx,'✅ Согласие получено.',undefined,false);
   const event=panelEvents.get(ctx);
   if(event)event.panel=null;
   const fresh=await s.findUser(u.max_id);
   if(await ensureCitizenProfile(ctx,fresh))return showMenu(ctx,fresh);
   return;
  }
 }
 if(u.role==='citizen'&&!u.consent_at)return showMenu(ctx,u);
 if(root==='privacy')return handlePrivacy(ctx,u,currentView,cmd,arg,arg2);
 if(root==='op')return handleOperation(ctx,u,cmd,arg);
 if(root==='list')return processListControl(ctx,u,cmd,arg);
 if(root==='report')return cmd==='reopen'&&isStaff(u,'admin')?adminStats(ctx,u,arg==='files'):processReportControl(ctx,u,cmd,arg,arg2);
 if(root==='manage')return management.handle(ctx,u,cmd,arg,arg2);
 if(payload==='profile'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  return showCitizenProfile(ctx,u);
 }
 if(root==='p'&&cmd?.startsWith('case_')&&u.role==='citizen')return caseProfileControl(ctx,u,currentView,cmd,arg);
 if(root==='p'&&['edit_address','edit_email','keep_profile'].includes(cmd)&&u.role==='citizen'){
  if(cmd==='keep_profile'){
   if(!currentView?.step.startsWith('p_')||!currentView.data.profileField)return msg(ctx,'Эта кнопка устарела.');
   await s.clearSession(u);
   return currentView.data.caseProfile?reviewCaseProfile(ctx,u):showCitizenProfile(ctx,u);
  }
  if(isPending(currentView))return requestMenu(ctx,u);
  if(cmd==='edit_address')return askResidence(ctx,u,'region',{profileField:'address'},
   u.address?'Сейчас указан адрес: '+u.address:'');
  return showProfileStep(ctx,u,'p_email',{profileField:'email'},
   [u.email?'Сейчас указана почта: '+u.email:'',emailPrompt].filter(Boolean).join('\n\n'));
 }
 if(payload==='p:reset'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  const state=await s.getSession(u);
  if(state?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,state);
  return ensureCitizenProfile(ctx,u,Object.fromEntries(profileFields.map(field=>[field,null])));
 }
 if(payload==='new'){if(u.role!=='citizen')return msg(ctx,'Только для граждан.');return beginComplaint(ctx,u);}
 if(root==='mine'){if(u.role!=='citizen')return msg(ctx,'Недоступно.');return openList(ctx,u,'all',cmd==='page'?Number(arg)||0:0);}
 if(root==='view'){
  if(!asId(cmd))return;
  const state=await s.getSession(u);
  if(state?.step==='a_assign'&&String(state.data.id)===String(cmd))return restoreComplaint(ctx,u,state.data);
  return complaintCard(ctx,u,Number(cmd),list);
 }
 if(root==='history'&&asId(cmd))return showComplaintHistory(ctx,u,cmd,list);
 if(root==='versions'&&asId(cmd))return showVersions(ctx,u,cmd,asId(arg)||0,list);
 if(root==='c'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  return citizenDraft.onClick(ctx,u,await s.getSession(u),cmd,arg,arg2);
 }
 if(root==='rate'){
  const state=await s.getSession(u);
  if(u.role!=='citizen'||state?.step!=='cit_rating'||arg!==state.data.key)return msg(ctx,'Кнопка оценки устарела.');
  if(cmd==='skip')return saveRating(ctx,u,state.data.id,'unsatisfied');
  if(cmd==='back'){
   const c=await s.complaint(state.data.id);
   await s.clearSession(u);
   if(!s.canViewComplaint(u,c)||c.status!=='answered')return msg(ctx,'Оценка больше недоступна.');
   return msg(ctx,`Обращение №${c.reg_number}\n${ratingQuestion}`,buttons(ratingActions(c.id)));
  }
 }
 if(root==='cit_media'){
  const state=await s.getSession(u);
  if(u.role!=='citizen'||state?.step!=='cit_info_files'||arg!==state.data.fileKey)return msg(ctx,'Кнопка устарела.');
  const d=state.data;
  if(cmd==='edit')return promptInput(ctx,u,'cit_info',d,'Введите исправленный текст уточнения. Вложения сохранятся.');
  if(cmd!=='send')return msg(ctx,'Выберите действие.');
  const c=await s.complaint(d.id);
  if(!s.canViewComplaint(u,c)||c.status!=='info_requested')return restoreComplaint(ctx,u,d);
  const files=[];
  for(const a of d.attachments)files.push(await archiveAttachment(a,'clarification'));
  await s.submitClarification(d.id,u,d.text,files);
  return showMenu(ctx,u,'Уточнение передано.');
 }
 if(root==='cit'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  const draft=await s.getSession(u);
  if(draft?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,draft);
  const id=asId(arg),c=await s.complaint(id);
  if(!c||Number(c.citizen_id)!==Number(u.id))return msg(ctx,'Это не ваше обращение.');
  if(cmd==='info'){if(c.status!=='info_requested')return staleCase(ctx,id);return promptInput(ctx,u,'cit_info',{id,attachments:[],resume:list},'Напишите информацию, которую запросили по обращению:');}
  if(cmd==='rate'){
   if(c.work?.stage==='verify')return complaintCard(ctx,u,id);
   if(c.status!=='answered'||c.rating||c.rating_declined_at)return msg(ctx,'Оценка уже сохранена или срок оценки истёк.');
   if(Object.hasOwn(ratingChoices,arg2))return askChoice(ctx,u,c,'rating',arg2,currentView);
  }
 }
 if(root==='mod'){
  if(!isStaff(u,'moderator','admin'))return msg(ctx,'Требуются права модератора.');
  if(cmd==='queue')return openList(ctx,u,'moderation',Number(arg)||0);
  if(cmd==='answers')return openList(ctx,u,'answers',Number(arg)||0);
  if(cmd==='followup')return openList(ctx,u,'mod_followup');
  if(cmd==='reviewed')return openList(ctx,u,'mod_reviewed');
  if(cmd==='filters')return panel(ctx,'🔎 Выберите фильтр:',buttons([['📅 По дате','mod:date'],['📁 По категории','mod:category'],['🛡️ Очередь','mod:queue']]));
  if(cmd==='date')return promptInput(ctx,u,'m_date',{},'Введите дату обращений: ГГГГ-ММ-ДД');
  if(cmd==='category'||cmd==='category_page'){
   const cats=await s.categories();return panel(ctx,'Выберите категорию:',buttons(paginatedPairs(cats,cmd==='category_page'?Number(arg):0,'mod:category_page',x=>[x.name,`mod:cat:${x.id}`],'🛡️ Очередь','mod:queue')));
  }
  if(cmd==='cat'){
   const cat=await s.category(arg);if(!cat?.active)return msg(ctx,'Категория не найдена.');
   const rows=await db.many("SELECT id,reg_number FROM complaints WHERE status='new' AND category_id=$1 ORDER BY created_at LIMIT 15",[cat.id]);
   return panel(ctx,`🛡️ ${cat.name}:`,buttons([...rows.slice(0,6).map(x=>[x.reg_number,`view:${x.id}`]),['🛡️ Вся очередь','mod:queue']]));
  }
  const id=asId(arg);if(!id)return;
  if(cmd==='approve'){
   const current=await s.complaint(id);
   if(current?.status!=='new')return staleCase(ctx,id);
   const c=await s.approveComplaint(id,u);
   const fields=`Номер: №${c.reg_number}\nКатегория: ${c.category_name}\nПодкатегория: ${c.subcategory_name}\n`;
   const assignment=c.executor_id?
    `Назначенный исполнитель: ${c.executor_name}\nСпециализация: ${clip(c.executor_specialty||'Нет закреплённых категорий',240)}\nСпособ назначения: автоматически по подкатегории\n`:
    'Для этой подкатегории нет доступного исполнителя. Обращение передано администратору для ручного распределения.\n';
   return msg(ctx,`**${c.executor_id?'Обращение одобрено':'Обращение одобрено, но исполнитель не назначен'}**\n${fields}${assignment}Статус: ${complaintStatus(c)}`,
    buttons([['Открыть обращение','view:'+id],['К очереди модерации','mod:queue']]));
  }
  if(cmd==='accept'){
   const responses=await s.responseHistory(id);
   const answer=responses[0];
   if(answer?.status!=='review'||String(answer.id)!==String(arg2||((responses.length===1)?answer.id:'')))return staleCase(ctx,id);
   if(intermediate(answer.work)&&answer.work.due<today())return msg(ctx,'Срок уже истёк. Верните ответ на доработку.',buttons([['Вернуть на доработку','mod:return:'+id+':'+answer.id]]));
   if(answer.work?.matches)return promptInput(ctx,u,'m_match',{id,responseId:answer.id},'Обнаружено совпадение. Обоснуйте согласование ответа или отмените действие и верните материалы на доработку.');
   await s.approveAnswer(id,u,answer.id);return msg(ctx,'✅ Ответ согласован и поставлен в очередь доставки.',buttons([['📨 К очереди','mod:answers']]));}
  if(cmd==='reject'||cmd==='info'||cmd==='return'){
   const c=await s.complaint(id);if(!c)return msg(ctx,'Не найдено.');
   if(['reject','info'].includes(cmd)&&c.status!=='new')return msg(ctx,'Обращение уже обработано.');
   if(cmd==='return'&&c.status!=='answer_preparing')return msg(ctx,'Ответ не ожидает согласования.');
   const step={reject:'m_reject',info:'m_info',return:'m_return'}[cmd];
   const responses=cmd==='return'?await s.responseHistory(id):[];
   const responseId=responses[0]?.id;
   if(cmd==='return'&&(!responseId||String(responseId)!==String(arg2||((responses.length===1)?responseId:''))))
    return msg(ctx,'Кнопка относится к другой версии ответа. Откройте карточку.');
   const draft={id,key:randomUUID(),responseId,resume:list};
   if(cmd==='return'){
    const w=responses[0].work;
    const photos=recordFiles(await s.complaintFiles(id),'response_id',responseId).filter(f=>f.kind==='image');
    draft.allowed=Object.keys(reasons).filter(k=>{
     if(k==='wrong'||k==='duplicate')return photos.length>0;
     if(k==='date')return w.done||w.due&&!c.work.due;
     if(k==='delay')return !!w.due;
     return true;
    });
    return returnPrompt(ctx,u,draft);
   }
   return promptInput(ctx,u,step,draft,{reject:'Напишите причину отклонения:',info:'Какую информацию запросить у гражданина?',return:'Что требуется исправить в ответе?'}[cmd]);
  }
 }
 if(root==='ex'||root==='e'){
  if(!isStaff(u,'executor','admin'))return msg(ctx,'Требуются права исполнителя.');
  if(cmd==='queue')return u.role==='executor'?panel(ctx,'**Мои задачи**',buttons(executorSections)):openList(ctx,u);
  if(cmd==='section'&&executorSections.some(([,action])=>action===payload))return openList(ctx,u,arg);
  if(root==='e'&&['reason','backreason','clearreason','date','kind','today','submit','edit','keep','cancel','discard','resume','add','files','file','remove','remove_yes','remove_no'].includes(cmd)){
   const state=await s.getSession(u);
   const legacySubmit=cmd==='submit'&&state?.step==='e_files'&&!state.data.key&&arg===undefined;
   if(!['e_answer','e_files','e_reason','e_cancel','e_delete'].includes(state?.step)||(!legacySubmit&&arg!==state.data.key))
    return msg(ctx,'Кнопка устарела. Откройте карточку обращения.');
   const d=state.data;
   const c=await s.complaint(d.id);
   if(!c||Number(c.executor_id)!==Number(u.id)||c.status!=='in_work'||
      d.assignment&&assignmentVersion(c)!==d.assignment)return restoreComplaint(ctx,u,d);
   if(cmd==='reason'&&state.step==='e_files'&&canExplainPhoto(d)){
    d.key=randomUUID();
    await dialog(u,'e_reason',d);
    return reasonPrompt(ctx,d);
   }
   if(state.step==='e_reason'){
    if(!['backreason','clearreason'].includes(cmd))return reasonPrompt(ctx,d);
    if(cmd==='clearreason')delete d.plan.photoReason;
    d.key=randomUUID();
    await dialog(u,'e_files',d);
    return answerPreview(ctx,d);
   }
   if(cmd==='date'&&state.step==='e_files'&&d.rev&&(d.plan.done||d.plan.due&&!c.work.due)){
    delete d.plan.done;delete d.plan.due;d.key=randomUUID();
    await dialog(u,'e_answer',d);return answerPrompt(ctx,d);
   }
   if(['kind','today'].includes(cmd)&&['e_answer','e_files'].includes(state.step)){
    d.created=moscowDateTime(c.created_at).slice(0,10);d.currentDue=c.work.due;d.proof=c.proof_required;
    if(cmd==='today'&&d.plan?.kind==='done')d.plan.done=today();
    else if(cmd==='kind'&&arg2==='reset')d.plan={};
    else if(cmd==='kind'&&Object.hasOwn(kinds,arg2)){
     if(c.work.due&&['planned','info'].includes(arg2))return staleCase(ctx,d.id);
     d.plan={kind:arg2};
     if(arg2==='partial'&&c.work.due)d.plan.due=c.work.due;
    }else return staleCase(ctx,d.id);
    d.key=randomUUID();
    if(d.rev&&d.plan.kind&&(d.plan.done||d.plan.due||['info','impossible'].includes(d.plan.kind))){
     await dialog(u,'e_files',d);return answerPreview(ctx,d);
    }
    await dialog(u,'e_answer',d);return answerPrompt(ctx,d);
   }
   if(cmd==='discard'&&state.step==='e_cancel')return restoreComplaint(ctx,u,d);
   if(cmd==='cancel'&&state.step!=='e_cancel'){
    await dialog(u,'e_cancel',{...d,previous:state.step});
    return panel(ctx,'Отменить подготовку ответа? Черновик ответа будет удалён, само обращение останется в работе.',buttons([
     ['Да, отменить подготовку','e:discard:'+d.key],['Нет, продолжить','e:resume:'+d.key]]));
   }
   if(cmd==='resume'&&state.step==='e_cancel'){
    const {previous,...draft}=d;
    await dialog(u,previous,draft);
    return previous==='e_answer'?answerPrompt(ctx,draft):answerPreview(ctx,draft);
   }
   if(cmd==='edit'&&state.step==='e_files'){
    await dialog(u,'e_answer',d);
    return answerPrompt(ctx,d);
   }
   if(cmd==='keep'&&state.step==='e_answer'&&d.answer&&d.plan?.kind&&(d.plan.done||d.plan.due||['info','impossible'].includes(d.plan.kind))){
    await dialog(u,'e_files',d);
    return answerPreview(ctx,d);
   }
   if(state.step==='e_files'&&cmd==='add')return answerPreview(ctx,d,'Прикрепите фотографии или видео. После загрузки проверьте ответ.');
   if(state.step==='e_files'&&cmd==='files')return panel(ctx,d.attachments.length?'Выберите вложение к черновику ответа.':'К черновику ответа пока нет вложений.',buttons([
    ...d.attachments.map((file,i)=>[`${file.type==='video'?'Видео':'Фото'} № ${i+1}`,`e:file:${d.key}:${i}`]),
    ['Назад к ответу','e:add:'+d.key]]));
   const index=Number(arg2);
   if(state.step==='e_files'&&['file','remove'].includes(cmd)&&Number.isInteger(index)&&d.attachments[index]){
    if(cmd==='file')return sendBlock(replyTo(ctx),
     {heading:`Обращение №${c.reg_number} · вложение № ${index+1} черновика ответа`,files:[d.attachments[index]],lines:[]},
     [['❌ Удалить вложение',`e:remove:${d.key}:${index}`],['Назад к вложениям','e:files:'+d.key]],'',true);
    d.deleteKey=randomUUID();
    d.deleteIndex=index;
    await dialog(u,'e_delete',d);
    return panel(ctx,`Удалить вложение № ${index+1} из черновика ответа?`,buttons([
     ['Да, удалить',`e:remove_yes:${d.key}:${d.deleteKey}`],['Нет, оставить',`e:remove_no:${d.key}:${d.deleteKey}`]]));
   }
   if(state.step==='e_delete'&&['remove_yes','remove_no'].includes(cmd)&&arg2===d.deleteKey){
    if(cmd==='remove_yes')d.attachments.splice(d.deleteIndex,1);
    delete d.deleteKey;
    delete d.deleteIndex;
    d.key=randomUUID();
    await dialog(u,'e_files',d);
    return answerPreview(ctx,d);
   }
   if(cmd!=='submit'||state.step!=='e_files')return msg(ctx,'Это действие сейчас недоступно.');
   if(!d.plan?.kind||['done','planned','partial'].includes(d.plan.kind)&&!d.plan.done&&!d.plan.due){await dialog(u,'e_answer',d);return answerPrompt(ctx,d);}
   if(['dispute','transfer','explanation'].includes(c.work.stage))return answerPreview(ctx,d,'Дождитесь решения модератора.');
   if(intermediate(d.plan)&&(d.plan.due<today()||c.work.due&&d.plan.due!==c.work.due))return answerPreview(ctx,d,'Срок недоступен. Выберите другой результат или запросите перенос из карточки.');
   if(c.proof_required&&canExplainPhoto(d)&&!validPhotoReason(d.plan.photoReason))return answerPreview(ctx,d,'Для этой подкатегории требуется фото результата или пояснение, почему его нет.');
   const stored=[];
   for(const a of d.attachments||[])stored.push(a.stored?{reusedId:a.stored.id}:await archiveAttachment(a,'answer'));
   try{await s.submitAnswer(d.id,u,d.answer,stored,d.assignment,d.plan,d.rev?.id);}
   catch(error){if(error.code==='REVISION')return answerPreview(ctx,d,error.message);throw error;}
   return showMenu(ctx,u,'Ответ передан на согласование модератору.');
  }
  const id=asId(arg);
  if(!id)return;
  const c=await s.complaint(id);if(!c||Number(c.executor_id)!==Number(u.id))return msg(ctx,'Обращение не назначено вам.');
  if(c.status!=='in_work'||arg2!==assignmentVersion(c))return staleCase(ctx,id);
  if(cmd==='accept'){
   if(!await s.acceptComplaint(id,u,arg2))return staleCase(ctx,id);
   return complaintCard(ctx,u,id,list);
  }
  if(cmd==='answer'||cmd==='info'||cmd==='decline'){
   if(cmd==='answer'){
    if(['dispute','transfer','explanation'].includes(c.work.stage))return staleCase(ctx,id);
    if(!c.executor_accepted_at)return staleCase(ctx,id);
    const current=await s.getSession(u);
    if(['e_answer','e_files','e_reason','e_cancel','e_delete'].includes(current?.step)){
     if(String(current.data.id)!==String(id))return requestMenu(ctx,u,raw);
     if(current.data.assignment&&current.data.assignment!==arg2)return staleCase(ctx,id);
     if(!current.data.key){current.data.key=randomUUID();await dialog(u,current.step,current.data);}
     if(current.step==='e_answer')return answerPrompt(ctx,current.data);
     if(current.step==='e_reason')return reasonPrompt(ctx,current.data);
     if(current.step==='e_files')return answerPreview(ctx,current.data);
     if(current.step==='e_delete')return resumeOperation(ctx,u,current);
     return panel(ctx,'Подтвердите отмену или продолжите работу с черновиком.',buttons([
      ['Да, отменить подготовку','e:discard:'+current.data.key],['Нет, продолжить','e:resume:'+current.data.key]]));
    }
    if((await s.listDrafts(u)).some(row=>row.draft_key==='e-'+id))return handleDraft(ctx,u,'resume','e-'+id);
    const previous=(await s.responseHistory(id))[0];
    const draft={id,key:randomUUID(),attachments:[],resume:list,assignment:arg2,created:moscowDateTime(c.created_at).slice(0,10),currentDue:c.work.due};
    if(previous?.status==='revision'&&String(previous.executor_id)===String(u.id)){
     draft.answer=previous.body;
     const files=recordFiles(await s.complaintFiles(id),'response_id',previous.id);
     draft.rev={id:previous.id,note:previous.moderator_note,body:previous.body,work:previous.work,files};
     draft.attachments=files.map(stored=>({type:stored.kind,stored}));
     draft.proof=c.proof_required;
     if(previous.work?.kind){
      const {kind,due,done}=previous.work;
      draft.plan={kind,due,done,photoReason:previous.work.photoReason};
      await dialog(u,'e_files',draft);
      return answerPreview(ctx,draft);
     }
     await sendBlock(replyTo(ctx),responseBlock(c,previous,recordFiles(await s.complaintFiles(id),'response_id',previous.id)));
    }
    await dialog(u,'e_answer',draft);
    return answerPrompt(ctx,draft);
   }
   return promptInput(ctx,u,cmd==='info'?'e_info':'e_decline',{id,resume:list,assignment:arg2},
    cmd==='info'?'Что нужно уточнить у гражданина?':'Укажите причину, почему обращение не в вашей компетенции.');
  }
 }
 if(root==='adm'){
  if(!isStaff(u,'admin'))return msg(ctx,'Доступ только администратору.');
  if(cmd==='home')return adminHome(ctx);
  if(cmd==='stats'||cmd==='csv')return adminStats(ctx,u);
  if(cmd==='users')return management.usersMenu(ctx);
  if(cmd==='executors')return showAdminExecutors(ctx,Math.max(0,Number(arg)||0));
  if(cmd==='role')return promptInput(ctx,u,'a_role_target',{},'Введите через пробел MAX ID и роль: citizen, moderator, executor, admin\nПример: 12345678 moderator');
  if(cmd==='block')return promptInput(ctx,u,'a_block',{},'Введите MAX_ID 0, чтобы заблокировать, или MAX_ID 1, чтобы разблокировать.');
  if(cmd==='routes'||cmd==='routes_page')return showRoutes(ctx,cmd==='routes_page'?Number(arg):0);
  if(cmd==='rparent'&&asId(arg)){
   const cat=await s.category(arg);if(!cat||cat.parent_id)return msg(ctx,'Категория не найдена.');
   const subs=await s.categories(cat.id);
   return panel(ctx,`Подкатегории: ${cat.name}`,buttons(paginatedPairs(subs,asId(arg2)||0,`adm:rparent:${cat.id}`,
    row=>[row.name,`adm:rsub:${row.id}`],'Назад к маршрутам','adm:routes')));
  }
  if(cmd==='rsub'&&asId(arg)){
   const sub=await s.category(arg);if(!sub?.parent_id)return msg(ctx,'Подкатегория не найдена.');
   const page=Math.min(asId(arg2)||0,1000000);
   const routes=await db.many(`SELECT r.executor_id,u.max_id,u.display_name
    FROM routing r JOIN users u ON u.id=r.executor_id WHERE r.subcategory_id=$1 AND r.active
    ORDER BY r.executor_id LIMIT 6 OFFSET $2`,[sub.id,page*5]);
   const rows=routes.slice(0,5).map(row=>[`Убрать ${row.display_name||row.max_id}`,`adm:runbind:${sub.id}:${row.executor_id}`]);
   if(page)rows.push(['Предыдущая страница',`adm:rsub:${sub.id}:${page-1}`]);
   if(routes.length>5)rows.push(['Следующая страница',`adm:rsub:${sub.id}:${page+1}`]);
   rows.unshift(['Назначить исполнителя',`adm:radd:${sub.id}`]);
   rows.push(['Назад',`adm:rparent:${sub.parent_id}`]);
   return panel(ctx,`🔀 ${sub.name}\nИсполнители:\n${routes.slice(0,5).map(row=>row.display_name||row.max_id).join('\n')||'Не закреплены'}`,buttons(rows));
  }
  if(cmd==='radd'){const sub=await s.category(arg);if(!sub?.parent_id)return panel(ctx,'Нет подкатегории.');return promptInput(ctx,u,'a_route_exec',{subcategory_id:sub.id},`Введите MAX ID исполнителя для «${sub.name}»:`);}
  if(cmd==='runbind'){
   const sub=await s.category(arg);const ex=asId(arg2);if(!sub?.parent_id||!ex)return msg(ctx,'Неверная настройка.');
   await db.query('UPDATE routing SET active=false WHERE subcategory_id=$1 AND executor_id=$2',[sub.id,ex]);await s.audit(u,'route_removed','routing',sub.id,{executor_id:ex});return msg(ctx,'Маршрут удалён.',buttons([['⚙️ Маршрутизация','adm:routes']]));
  }
  if(cmd==='categories'||cmd==='clist')return management.categories(ctx,u);
  const catActions={cadd:['a_cadd','Введите название новой категории:'],sadd:['a_sadd','Введите: ID категории и название подкатегории.'],crename:['a_crename','Введите ID и новое название:'],ctoggle:['a_ctoggle','Введите ID категории, которую нужно показать/скрыть:']};
  if(catActions[cmd])return promptInput(ctx,u,catActions[cmd][0],{},catActions[cmd][1]);
  if(cmd==='complaints')return openList(ctx,u);
  if(cmd==='overdue')return openList(ctx,u,'overdue',asId(arg)||0);
  if(cmd==='queues')return panel(ctx,'**Очереди обращений**',buttons([
   ...['all','moderation','active','completed','answers','overdue','waiting','no_executor','planned','control'].map(scope=>
    [reportSource(scope),'adm:queue:'+scope]),['Назад','adm:home']]));
  if(cmd==='queue'&&['all','moderation','active','completed','answers','overdue','waiting','no_executor','planned','control'].includes(arg))
   return openList(ctx,u,arg);
  if(cmd==='list'||cmd.startsWith('complaints_')){
   const status=cmd==='list'?arg:cmd.slice('complaints_'.length);
   const scope={all:'all',new:'moderation',active:'active',completed:'completed',overdue:'overdue',
    answer_preparing:'answers',awaiting_assignment:'waiting'}[status];
   if(scope)return openList(ctx,u,scope,asId(arg2)||0);
   if(Object.hasOwn(STATUSES,status))return showList(ctx,u,{scope:'all',filters:{status}},asId(arg2)||0);
  }
  if(cmd==='history'&&asId(arg))return showComplaintHistory(ctx,u,arg);
  if(['reassign','assignees','assign'].includes(cmd)&&asId(arg)){
   const c=await s.complaint(arg);if(!c||!s.assignable(c.status))return msg(ctx,'Назначение недоступно.');
   let state=await s.getSession(u);
   if(cmd==='reassign'){
    state={step:'a_assign',data:{id:c.id,key:randomUUID(),resume:list,assignment:assignmentVersion(c)}};
    await dialog(u,state.step,state.data);
   }else if(state?.step!=='a_assign'||state.data.id!==c.id){
    return msg(ctx,'Выбор исполнителя устарел. Откройте карточку.');
   }
   if(cmd==='assign'&&asId(arg2)){
    if(!state.data.key||parts[4]!==state.data.key)return msg(ctx,'Выбор исполнителя устарел.');
    try{await s.assignComplaint(c.id,{id:arg2},u,state.data.assignment);}
    catch(error){
     if(error.code!=='STALE_ASSIGNMENT')throw error;
     return restoreComplaint(ctx,u,state.data);
    }
    return restoreComplaint(ctx,u,state.data);
   }
   return showAssignmentChoices(ctx,c,state.data.key,cmd==='assignees'?Math.max(0,Number(arg2)||0):0);
  }
  if(cmd==='health')return showSystemHealth(ctx);
  if(cmd==='errors')return showSystemErrors(ctx,Math.min(asId(arg)||0,100000));
  if(cmd==='audit'||cmd==='audit_page')return showAudit(ctx,Math.min(asId(arg)||0,2147483647));
  if(cmd==='deadlines')return panel(ctx,'⏰ Настройка сроков:',buttons([['📅 Срок ответа (дни)','adm:respdays'],['🕒 Первая реакция (часы)','adm:reaction'],['⚙️ Назад','adm:home']]));
  if(cmd==='overload_threshold')return promptInput(ctx,u,'a_overload_threshold',{},
   'Текущий порог — '+await s.setting('executor_overload_threshold','20')+'. Укажите число активных обращений от 1 до 10 000.');
  if(cmd==='respdays')return promptInput(ctx,u,'a_deadline',{},'Укажите срок ответа в календарных днях (по умолчанию 30):');
  if(cmd==='reaction')return promptInput(ctx,u,'a_reaction',{},'Укажите срок первой реакции в часах:');
 }
 return msg(ctx,'Кнопка устарела или не поддерживается. Откройте меню.',mainMenu(u));
}
bot.on('message_callback',run((ctx,u)=>handleCallback(ctx,u),{callback:true}));

let flushTask=Promise.resolve();
const notificationLock=4242902;
async function deliverNotification(n,u){
 const id=n.complaint_id;
 const send=(text,keyboard,files)=>sendTo(n.max_id,text,keyboard,files);
 const card=[['Открыть обращение','view:'+id]];
 const c=id?await s.complaint(id):null;
 if(n.kind==='answer_attachment')return;
 if(['system_error','executor_overloaded'].includes(n.kind)&&u?.role!=='admin')return;
 if(['privacy_request','privacy_review_due'].includes(n.kind)&&!privacy.privacyAdmin(u))return;
 if(n.kind==='privacy_decided'&&u?.role!=='citizen')return;
 if(['accepted','closed_automatically','registered','rejected','unassigned','status','assigned'].includes(n.kind)&&
    u?.role==='citizen'&&String(c?.citizen_id)!==String(u.id))return;
 if(['answer_rated','answer_approved','deadline_soon'].includes(n.kind)&&String(c?.executor_id)!==String(u?.id))return;
 if(!u?.is_active){
  if(n.kind==='answer')throw new Error('Получатель ответа недоступен.');
  return;
 }
 if(n.kind==='work'){
  if(s.canViewComplaint(u,c))return send(n.message,buttons(c.status==='answered'&&u.role==='citizen'?[...residentActions(id,c.work),...card]:card));
  return;
 }
 if(n.kind==='rating_request'||n.kind==='rating_reminder'){
  if(c?.status==='answered'&&!c.rating&&!c.rating_declined_at&&s.canViewComplaint(u,c))
   await send(c.work.stage==='verify'?verifyQuestion:n.message,buttons(residentActions(id,c.work)));
  return;
 }
 if(n.kind==='negative_rating'){
  if(u.role!=='moderator'||!s.canViewComplaint(u,c))return;
  return send(`**Получена отрицательная оценка**\nОбращение №${c.reg_number}\nКатегория: ${c.category_name}\nИсполнитель: ${c.executor_name||'Не назначен'}\n${c.rating_comment?'Комментарий: '+c.rating_comment:'Комментарий не предоставлен'}`,
   buttons([...card,['История обращения','history:'+id]]));
 }
 if(!['assigned','new','answer','clarification_request','clarified','answer_review','revision'].includes(n.kind)){
  return send(n.message,n.kind==='registered'?buttons(card):undefined);
 }
 if(!s.canViewComplaint(u,c)){
  if(n.kind==='answer')throw new Error('Получатель не имеет доступа к ответу.');
  return;
 }
 if(n.kind==='assigned'&&u.role==='citizen')return send(n.message,buttons(card));
 const files=await s.complaintFiles(id);
 if(n.kind==='assigned'||n.kind==='new'){
  if(n.kind==='assigned'&&String(c.executor_id)!==String(u.id))return;
  const response=c.status==='answer_preparing'?(await s.responseHistory(id))[0]:null;
  const actions=caseActions(c,u,response,await hasAnswerDraft(u,c))
   .filter(action=>Array.isArray(action[0])||!/^mod:(accept|return):/.test(action[1]));
  return sendBlock(send,originalBlock(c,originalFiles(files),true,'Новое обращение'),[...actions,...caseNavigation(c)]);
 }
 if(n.kind==='clarification_request'||n.kind==='clarified'){
  const notes=await s.clarificationHistory(id);
  const note=notes.find(x=>String(x.id)===String(n.clarification_id));
  if(!note)return send(n.message,buttons(card));
  const actions=n.kind==='clarification_request'?[...caseActions(c,u),...card]:card;
  return sendBlock(send,clarificationBlock(c,note,recordFiles(files,'clarification_id',note.id),u.role!=='citizen'),actions);
 }
 const history=await s.responseHistory(id);
 const response=history.find(x=>String(x.id)===String(n.response_id))||(!n.response_id&&n.kind==='answer'&&
  (s.deliveredResponse(c,history)||history.find(x=>x.status==='approved')));
 if(!response){
  if(n.kind==='answer')throw new Error('Согласованная версия ответа не найдена.');
  return send(n.message,buttons(card));
 }
 if(n.kind==='answer'){
  if(u.role!=='citizen'||response.status!=='approved'||!['approved','answered','closed'].includes(c.status))
   throw new Error('Состояние ответа не допускает доставку.');
  const interim=intermediate(response.work);
  const verify=response.work?.kind==='done'&&c.status==='approved';
  const ask=!interim&&['approved','answered'].includes(c.status)&&!c.rating&&!c.rating_declined_at;
  return sendBlock(send,responseBlock({...c,answered_at:c.answered_at||new Date()},response,recordFiles(files,'response_id',response.id),'delivery'),
   [...(ask?residentActions(id,verify?{stage:'verify',version:(c.work.version||0)+1}:c.work):[]),...card],interim?'Работы остаются на контроле. Мы сообщим об их завершении.':verify?verifyQuestion:ask?ratingQuestion:'');
 }
 if(n.kind==='answer_review'){
  if(!isStaff(u,'moderator','admin')||c.status!=='answer_preparing'||response.status!=='review'||history[0]?.id!==response.id)return;
  await sendBlock(send,originalBlock(c,originalFiles(files),true));
  return sendBlock(send,responseBlock(c,response,recordFiles(files,'response_id',response.id)),
   [...caseActions(c,u,response).filter(action=>!Array.isArray(action[0])&&/^mod:(accept|return):/.test(action[1])),
    ...caseNavigation(c)]);
 }
 if(u.role!=='executor'||String(u.id)!==String(response.executor_id)||history[0]?.id!==response.id||c.response_status!=='revision'||c.status!=='in_work')return;
 const block=responseBlock(c,response,recordFiles(files,'response_id',response.id));
 block.heading='**↩️ Модератор вернул вам ответ на обращение №'+c.reg_number+' на доработку**';
 block.lines.splice(2,0,c.category_name,c.incident_address,c.due_at&&'Срок ответа · '+formatDate(c.due_at));
 return sendBlock(send,block,[['✏️ Доработать ответ','ex:answer:'+id+':'+assignmentVersion(c)],
  [['Открыть обращение','view:'+id],['История обращения','history:'+id]],['Главное меню','menu']]);
}
export function flushNotifications(){
 const task=flushTask.catch(()=>{}).then(drainNotifications);
 flushTask=task;
 return task;
}
async function drainNotifications(){
 let connection,locked=false,destroy=false;
 try{
  connection=await db.connect();
  locked=(await connection.query('SELECT pg_try_advisory_lock($1) AS locked',[notificationLock])).rows[0].locked;
  if(!locked)return;
  const {rows:pending}=await connection.query(`SELECT n.*,u.max_id FROM notifications n JOIN users u ON u.id=n.recipient_id
   WHERE n.delivery_status IN ('pending','failed') AND n.attempts<5 AND n.next_attempt_at<=now() AND n.created_at>now()-interval '30 days'
   ORDER BY n.id LIMIT 100`);
  for(const n of pending){
   try{
    await deliverNotification(n,await s.findUser(n.max_id));
    await db.query("UPDATE notifications SET delivery_status='sent',attempts=attempts+1,sent_at=now() WHERE id=$1",[n.id]);
    if(n.kind==='answer')await s.markAnswerDelivered(n.complaint_id,n.response_id);
   }catch(e){
    await recordError('notifications',e,{alert:false});
    await db.query("UPDATE notifications SET delivery_status='failed',attempts=attempts+1, "+
     "next_attempt_at=now()+((10*(2^attempts))*interval '1 second') WHERE id=$1 AND delivery_status<>'sent'",[n.id]);
   }
  }
 }finally{
  if(locked){
   try{
    const {rows:[result]}=await connection.query('SELECT pg_advisory_unlock($1) AS unlocked',[notificationLock]);
    destroy=!result.unlocked;
   }
   catch(error){destroy=true;await recordError('notifications',error,{alert:false});}
  }
  connection?.release(destroy);
 }
}

const verifyQuestion='Подтвердите результат. Проблема действительно устранена?';
function residentActions(id,w){
 if(w?.stage!=='verify')return ratingActions(id);
 return Object.entries(workChoices).map(([action,label])=>[label,'work:'+action+':'+id+':'+w.version]);
}
function choicePrompt(ctx,d){
 const label=(d.kind==='work'?workChoices:ratingChoices)[d.action];
 const hint=d.kind==='work'
  ? (['wrong','no','part'].includes(d.action)?'Далее можно добавить пояснение и фото перед отправкой на повторную проверку.':'Далее вы сможете оценить ответ.')
  : d.action==='unsatisfied'?'Далее можно оставить комментарий или пропустить его.':d.action==='declined'?'Обращение закроется без оценки.':'Оценка сохранится, и обращение закроется.';
 return panel(ctx,'Обращение №'+d.number+'\nВы выбрали «**'+label+'**».\n'+hint+'\n\nПодтвердить выбор?',
  buttons([['✅ Подтвердить выбор','choice:ok:'+d.key],['↩️ Изменить выбор','choice:back:'+d.key]]));
}
async function askChoice(ctx,u,c,kind,action,state){
 const data={id:c.id,number:c.reg_number,version:c.work?.version,kind,action,key:randomUUID(),
  list:state?.step==='list_menu'?state.data:state?.step==='cit_choice'?state.data.list:undefined};
 await dialog(u,'cit_choice',data);
 return choicePrompt(ctx,data);
}
async function finishChoice(ctx,u,state,cmd,key){
 if(u.role!=='citizen'||state?.step!=='cit_choice'||state.data.key!==key||!['ok','back'].includes(cmd))
  return msg(ctx,'Это подтверждение устарело. Выберите вариант заново.');
 const {id,kind,action,version,list}=state.data;
 const c=await s.complaint(id);
 if(list)await dialog(u,'list_menu',list);
 else await s.clearSession(u);
 if(!s.canViewComplaint(u,c)||c.status!=='answered'||c.rating||c.rating_declined_at||
    c.work?.version!==version||(kind==='work')!==(c.work?.stage==='verify'))return staleCase(ctx,id);
 if(cmd==='back')return panel(ctx,'Обращение №'+c.reg_number+'\n'+(kind==='work'?verifyQuestion:ratingQuestion),
  buttons(attachList(residentActions(id,c.work),list)));
 if(kind==='rating'){
  if(action!=='unsatisfied')return saveRating(ctx,u,id,action);
  const token=randomUUID();
  return promptInput(ctx,u,'cit_rating',{id,key:token},'Расскажите, почему вы не удовлетворены результатом рассмотрения.',[
   ['⏭️ Пропустить комментарий','rate:skip:'+token],['↩️ Назад','rate:back:'+token]]);
 }
 if(['wrong','no','part'].includes(action))
  return promptInput(ctx,u,'cit_work',{id,version:String(version),action,attachments:[]},'Добавьте пояснение и до пяти фотографий или сразу отправьте замечание модератору.',[['📨 Отправить на проверку','work:send:'+id+':'+version]]);
 await s.controlWork(id,u,action,version);
 return panel(ctx,'Вы выбрали «'+workChoices[action]+'».\n'+ratingQuestion,buttons(ratingActions(id)));
}
const dateInput=value=>dayStart(value)?value.split('.').reverse().join('-'):null;
async function workCallback(ctx,u,action,id,version,state){
 if(!id)return msg(ctx,'Откройте карточку обращения.');
 const c=await s.complaint(id);
 if(!s.canViewComplaint(u,c)||String(c.work.version)!==version||!c.work.version)return staleCase(ctx,id);
 const d={id,version,action};
 if(state?.step==='cit_work'&&action!=='send')return msg(ctx,'Завершите или отмените отправку замечания.');
 if(action==='send'){
  if(state?.step!=='cit_work'||String(state.data.id)!==String(id)||state.data.version!==version)return staleCase(ctx,id);
  const files=[];
  for(const a of state.data.attachments||[])files.push(await archiveAttachment(a,'clarification'));
  await s.controlWork(id,u,state.data.action,version,{note:state.data.note,files});
  return showMenu(ctx,u,'Обращение направлено на повторную проверку. Мы сообщим о решении.');
 }
 if(Object.hasOwn(workChoices,action)){
  if(u.role!=='citizen'||c.status!=='answered'||c.work.stage!=='verify')return staleCase(ctx,id);
  return askChoice(ctx,u,c,'work',action,state);
 }
 if(action==='request'&&u.role==='executor'||action==='redo'&&isStaff(u,'moderator','admin'))
  return promptInput(ctx,u,action==='redo'?'m_work':'e_work',d,'Введите новый срок выполнения в формате ДД.ММ.ГГГГ.');
 if(action==='ask'&&isStaff(u,'moderator','admin'))return promptInput(ctx,u,'m_work',d,'Что требуется уточнить у исполнителя?');
 if(action==='explain'&&u.role==='executor')return promptInput(ctx,u,'e_work',d,'Напишите пояснение модератору.');
 if(action==='resolve'&&isStaff(u,'moderator','admin'))return promptInput(ctx,u,'m_work',d,'Обоснуйте решение по проверке. Житель получит ваше пояснение.');
 if(!['start','accept','deny'].includes(action))return staleCase(ctx,id);
 if(action==='accept'&&c.work.requested<today())return msg(ctx,'Предложенный срок уже прошёл. Отклоните запрос.');
 await s.controlWork(id,u,action,version);

 return complaintCard(ctx,u,id);
}
async function workInput(ctx,u,step,d,text,att){
 const retry=message=>panel(ctx,message,cancelInput(d,step,d.inputButtons));
 const c=await s.complaint(d.id);
 if(!s.canViewComplaint(u,c))return showMenu(ctx,u,'Обращение недоступно.');
 if(step==='cit_work'){
  if(att.some(a=>a.type!=='image')||d.attachments.length+att.length>5||text.length>1000)return retry('Принимаются до пяти фотографий и пояснение до 1000 символов.');
  if(text)d.note=text;
  d.attachments.push(...att.map(a=>({type:a.type,payload:a.payload})));
  await dialog(u,step,d);
  return retry('Пояснение · '+(d.note||'нет')+'\nФотографий · '+d.attachments.length+'\nМожно добавить фото или отправить замечание.');
 }
 if(['request','redo'].includes(d.action)&&!d.due){
  const due=dateInput(text);
  if(!due||due<today()||d.action==='request'&&(due<=today()||due<=c.work.due))return retry(d.action==='request'?'Новая дата должна быть позже сегодняшней и действующего срока. Формат ДД.ММ.ГГГГ.':'Введите сегодняшнюю или будущую дату в формате ДД.ММ.ГГГГ.');
  return promptInput(ctx,u,step,{...d,due},'Срок '+day(due)+'. '+(d.action==='request'?'Объясните причину переноса.':'Укажите, какие работы требуется повторить.'));
 }
 if(text.length<5||text.length>1000)return retry('Укажите обоснование от 5 до 1000 символов.');
 if(step==='m_match'){
  const r=await s.latestResponse(d.id);
  if(r?.id!==d.responseId||r.status!=='review')return staleCase(ctx,d.id);
  await s.approveAnswer(d.id,u,d.responseId,text);
 }else await s.controlWork(d.id,u,d.action,d.version,{note:text,due:d.due});
 return showMenu(ctx,u,'Решение сохранено. Уведомления поставлены в очередь.');
}
function planPrompt(ctx,d){
 const pair=(label,key)=>[label,'e:kind:'+d.key+':'+key];
 if(!d.plan?.kind){
  const options=[pair('🟢 Работы выполнены','done')];
  const partial=pair('🟡 Устранено частично','partial'),impossible=pair('🔴 Устранение невозможно','impossible');
  if(d.currentDue)options.push([partial,impossible]);
  else options.push([partial,pair('📅 Работы запланированы','planned')],[pair('💬 Предоставлено разъяснение','info'),impossible]);
  return panel(ctx,'Выберите результат рассмотрения обращения.',buttons([...options,cancelAnswer(d)]));
 }
 const when=d.plan.due||d.plan.done;
 if(!when&&['done','planned','partial'].includes(d.plan.kind))return panel(ctx,
  (d.plan.kind==='done'?'Укажите фактическую дату выполнения работ':'Укажите планируемую дату завершения работ')+' в формате ДД.ММ.ГГГГ.',
  buttons([...(d.plan.kind==='done'?[['Сегодня','e:today:'+d.key]]:[]),pair('Изменить результат','reset'),cancelAnswer(d)]));
 return null;
}

const validPlanDate=(d,date)=>d.plan.kind==='done'?date>=d.created&&date<=today():date>=today();
