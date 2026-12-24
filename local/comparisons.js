import {comparisonRows} from '../bot/comparison-rows.js';
import {canViewComplaint,complaint} from '../bot/service.js';

// Use the review button's saved response ID, even after a newer version arrives.
export async function addComparisons(user,messages){
 if(!['moderator','admin'].includes(user.role))return;
 const cases=new Map(),pairs=new Map();
 for(const message of messages){
  if(message.mine)continue;
  const action=message.buttons?.find(b=>b.payload?.startsWith('mod:accept:'));
  const ids=action?.payload.match(/^mod:accept:(\d+):(\d+)$/);
  if(!ids)continue;
  const [,caseId,responseId]=ids;
  if(!cases.has(caseId))cases.set(caseId,canViewComplaint(user,await complaint(caseId)));
  if(!cases.get(caseId))continue;
  if(!pairs.has(responseId)){
   const rows=await comparisonRows(caseId,responseId);
   pairs.set(responseId,rows);
  }
  const rows=pairs.get(responseId);
  if(rows.length)message.comparison=rows;
 }
}
