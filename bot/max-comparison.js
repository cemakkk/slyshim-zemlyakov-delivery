import sharp from 'sharp';
import {fileURLToPath} from 'node:url';
import {comparisonRows} from './comparison-rows.js';
import {loadOriginal} from './report-media.js';
import {uploadMaxFile,sendMaxAttachment} from './export.js';

const fontfile=fileURLToPath(import.meta.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf'));
const unique=(rows,key)=>[...new Set(rows.map(row=>row[key]))];

export function selectPairs(rows){
 const citizens=unique(rows,'citizen');
 return unique(rows,'executor').map((executor,i)=>{
  const choices=rows.filter(p=>p.executor===executor);
  const best=choices.reduce((a,b)=>a.score>=b.score?a:b);
  const pair=best.score?best:choices[i%choices.length];
  return {...pair,left:citizens.indexOf(pair.citizen)+1,right:i+1};
 }).sort((a,b)=>b.score-a.score);
}

export async function comparisonImage(pair,load=loadOriginal){
 const layers=[];
 for(const [x,key,title] of [[16,pair.citizen,'Житель · '+pair.left],[808,pair.executor,'Исполнитель · '+pair.right]]){
  const image=await sharp(await load({key}),{limitInputPixels:60000000}).rotate()
   .resize(776,700,{fit:'contain',background:'#ffffff'}).flatten({background:'#ffffff'}).png().toBuffer();
  const label=await sharp({text:{text:title,rgba:true,font:'DejaVu Sans Bold 44',fontfile}}).png().toBuffer();
  layers.push({input:image,left:x,top:94},{input:label,left:x+20,top:22});
 }
 return sharp({create:{width:1600,height:810,channels:3,background:'#e7f2ef'}})
  .composite(layers).jpeg({quality:90}).toBuffer();
}

export async function sendComparisons(api,send,{caseId,responseId,number},warn,rowsFor=comparisonRows,load=loadOriginal){
 let pairs;
 try{pairs=selectPairs(await rowsFor(caseId,responseId));}
 catch(error){await warn(error);return true;}
 let failed=false;
 for(const pair of pairs){
  try{
   const jpeg=await comparisonImage(pair,load);
   const attachment=await uploadMaxFile(api,jpeg,'comparison.jpg','image/jpeg','image');
   const title=pair.unchecked?'Проверьте снимки вручную':['Между этими снимками совпадений не найдено','⚠️ Снимки похожи','🔴 Файлы полностью совпадают'][pair.score];
   const caption='**'+title+' · №'+number+'**\nСлева — фото жителя №'+pair.left+', справа — фото исполнителя №'+pair.right+'.';
   await sendMaxAttachment(items=>send(caption,undefined,items),[attachment]);
  }catch(error){failed=true;await warn(error);}
 }
 return failed;
}
