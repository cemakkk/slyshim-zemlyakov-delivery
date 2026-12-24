import {readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const roots=['bot','db','local','ops','scripts','storage','tests'];
const files=[...readdirSync('.'),...roots.flatMap(root=>readdirSync(root).map(name=>root+'/'+name))];
for(const file of files.filter(name=>name.endsWith('.js'))){
 const result=spawnSync(process.execPath,['--check',file],{stdio:'inherit'});
 if(result.error)throw result.error;
 if(result.status!==0)process.exit(result.status||1);
}
