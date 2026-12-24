const matchLine=/^Фото (\d+) · (точное совпадение|похожее изображение) · №([\d-]+) · (житель|исполнитель)$/;

export function photoNotice(work,review,caseNumber){
 if(!work?.matches || !['exact','similar'].includes(work.photo))return '';
 const local=[],archive=new Map();
 let exact=false;
 for(const line of work.matches.split('\n')){
  const match=line.match(matchLine);
  if(!match){local.push(line);continue;}
  const [,number,type,id,author]=match;
  const same=type==='точное совпадение';
  if(caseNumber&&id!==caseNumber){
   const label='Фото '+number+' исполнителя '+(same?'уже было в обращении':'похоже на фото из обращения')+' №'+id;
   if(!archive.has(label))archive.set(label,new Set());
   archive.get(label).add(author);
  }else{
   exact||=same;
   local.push('Фото '+number+(same?' полностью совпадает с фото, которое прислал ':' похоже на снимок, который прислал ')+author+' по обращению №'+id+'.');
  }
 }
 const title=!local.length?'ℹ️ Совпадение с другим обращением':exact?'🔴 Обнаружен дубликат фото':'⚠️ Найдено похожее фото';
 const details=[...archive].map(([label,authors])=>label+' ('+[...authors].join(' и ')+').');
 const hint=local.length?'Сравните снимки перед согласованием. Если результат не виден, верните ответ на доработку.':'Проверьте, относится ли снимок к текущим работам.';
 return ['**'+title+'**',...local,...details,review&&hint].filter(Boolean).join('\n')+'\n';
}

// В истории симулятора встречаются два прежних формата уведомлений.
export function displayEntry(entry){
 if(entry.mine||!/^\*\*(?:🔄 Ответ повторно направлен|Ответ исполнителя по обращению|↩️ Ответ возвращён)/u.test(entry.text))return entry;
 const id=entry.text.split('\n')[0].match(/№([\d-]+)/)?.[1];
 const review=entry.text.includes('Статус ответа: Ожидает согласования');
 const old=entry.text.match(/\n(Точное совпадение|Похожее фото)\n(Фото \d+ · [^\n]+(?:\nФото \d+ · [^\n]+)*)(?=\n(?:Часть изображений|Версия ответа))/);
 if(old){
  const notice=photoNotice({photo:old[1]==='Точное совпадение'?'exact':'similar',matches:old[2]},review,id);
  return {...entry,text:entry.text.replace(old[0],'').replace('\n','\n'+notice+'\n')};
 }
 const previous=entry.text.match(/^[^\n]+\n(\*\*(🔴 Обнаружен дубликат фото|⚠️ Найдено похожее фото)\*\*\n([\s\S]+?)\n\n)/u);
 if(!previous)return entry;
 const matches=[];
 for(const line of previous[3].split('\n')){
  const row=line.match(/^Фото (\d+) (полностью совпадает с фото, которое|похоже на снимок, который) прислал (житель|исполнитель) по обращению (№[\d-]+)\.$/);
  if(row)matches.push([row[1],row[2],row[3],row[4]]);
 }
 if(!matches.some(m=>m[3]!=='№'+id)||previous[3].includes(' исполнителя уже было')||previous[3].includes(' исполнителя похоже'))return entry;
 const lines=matches.map(([n,type,role,num])=>['Фото '+n,type.startsWith('полностью')?'точное совпадение':'похожее изображение',num,role].join(' · '));
 const notice=photoNotice({photo:previous[2].startsWith('🔴')?'exact':'similar',matches:lines.join('\n')},review,id);
 return {...entry,text:entry.text.replace(previous[1],notice+'\n')};
}
