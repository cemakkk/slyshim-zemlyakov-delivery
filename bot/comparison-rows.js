import db from '../db/index.js';

export async function comparisonRows(caseId,responseId){
 return db.many(`SELECT e.object_key AS executor,c.object_key AS citizen,
     (e.file_sha IS NULL OR c.file_sha IS NULL) AS unchecked,
     CASE WHEN e.file_sha=c.file_sha THEN 2
          WHEN bit_count(e.visual_hash # c.visual_hash)<=5 THEN 1 ELSE 0 END AS score
     FROM attachments e JOIN attachments c ON c.complaint_id=e.complaint_id
     WHERE e.complaint_id=$1 AND e.response_id=$2 AND e.source='executor'
       AND e.kind='image' AND c.kind='image' AND c.source='citizen'
       AND c.response_id IS NULL AND c.id<e.id
     ORDER BY e.id,c.id`,[caseId,responseId]);
}
