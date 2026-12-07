'use strict';

// Read-only Appwrite export for the Iran VPS migration.
// All output stays on the machine running this script; never commit export files.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const endpoint=String(process.env.APPWRITE_ENDPOINT||'').replace(/\/+$/,'');
const project=String(process.env.APPWRITE_PROJECT_ID||'');
const key=String(process.env.APPWRITE_API_KEY||'');
const database=String(process.env.APPWRITE_DATABASE_ID||'');
if(!endpoint||!project||!key||!database){
  throw new Error('APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_API_KEY and APPWRITE_DATABASE_ID are required.');
}
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const out=process.env.APPWRITE_EXPORT_DIR||'/var/backups/mafiaman-appwrite-'+stamp;
const headers={'X-Appwrite-Project':project,'X-Appwrite-Key':key,'Accept':'application/json'};
const safeName=value=>String(value||'item').replace(/[^A-Za-z0-9._-]/g,'_').slice(0,100)||'item';

async function request(path,{binary=false}={}){
  const response=await fetch(endpoint+path,{headers:{...headers,...(binary?{'Accept':'application/octet-stream'}:{})},redirect:'error'});
  if(!response.ok) throw new Error('Appwrite export request failed: HTTP '+response.status+' '+path);
  return binary?Buffer.from(await response.arrayBuffer()):response.json();
}
function pagedUrl(path,offset){
  const params=new URLSearchParams();
  params.append('queries[]',JSON.stringify({method:'limit',values:[100]}));
  params.append('queries[]',JSON.stringify({method:'offset',values:[offset]}));
  return path+(path.includes('?')?'&':'?')+params.toString();
}
async function collect(path,keyName){
  const all=[];
  for(let offset=0;;offset+=100){
    const data=await request(pagedUrl(path,offset));
    const page=Array.isArray(data[keyName])?data[keyName]:[];
    all.push(...page);
    const total=Number(data.total??all.length);
    if(page.length<100||all.length>=total)break;
  }
  return all;
}
async function saveJson(path,value){
  await mkdir(join(out,path,'..'),{recursive:true,mode:0o700});
  await writeFile(join(out,path),JSON.stringify(value,null,2)+'\\n',{mode:0o600,flag:'wx'});
}
async function main(){
  await mkdir(out,{recursive:true,mode:0o700});
  await mkdir(join(out,'tables'),{recursive:true,mode:0o700});
  await mkdir(join(out,'files'),{recursive:true,mode:0o700});
  const users=await collect('/users','users');
  await saveJson('users.json',users);
  const tablesData=await request('/tablesdb/'+encodeURIComponent(database)+'/tables?queries%5B%5D='+encodeURIComponent(JSON.stringify({method:'limit',values:[100]})));
  const tables=Array.isArray(tablesData.tables)?tablesData.tables:[];
  await saveJson('tables.json',tables);
  const tableSummary=[];
  for(const table of tables){
    const id=String(table.$id||table.id||'');
    if(!id)continue;
    const base='/tablesdb/'+encodeURIComponent(database)+'/tables/'+encodeURIComponent(id);
    const [columns,indexes,rows]=await Promise.all([
      collect(base+'/columns','columns'),
      collect(base+'/indexes','indexes'),
      collect(base+'/rows','rows')
    ]);
    await saveJson('tables/'+safeName(id)+'-columns.json',columns);
    await saveJson('tables/'+safeName(id)+'-indexes.json',indexes);
    await saveJson('tables/'+safeName(id)+'.json',rows);
    tableSummary.push({id,name:table.name||'',columns:columns.length,indexes:indexes.length,rows:rows.length});
  }
  const bucketsData=await request('/storage/buckets?queries%5B%5D='+encodeURIComponent(JSON.stringify({method:'limit',values:[100]})));
  const buckets=Array.isArray(bucketsData.buckets)?bucketsData.buckets:[];
  await saveJson('buckets.json',buckets);
  let fileCount=0;
  for(const bucket of buckets){
    const bucketId=String(bucket.$id||bucket.id||'');
    if(!bucketId)continue;
    const files=await collect('/storage/buckets/'+encodeURIComponent(bucketId)+'/files','files');
    await saveJson('files/'+safeName(bucketId)+'-manifest.json',files);
    for(const file of files){
      const fileId=String(file.$id||file.id||'');
      if(!fileId)continue;
      const bytes=await request('/storage/buckets/'+encodeURIComponent(bucketId)+'/files/'+encodeURIComponent(fileId)+'/download',{binary:true});
      const name=safeName(fileId)+'-'+safeName(file.name||'blob');
      await writeFile(join(out,'files',name),bytes,{mode:0o600,flag:'wx'});
      fileCount++;
    }
  }
  const manifest={
    exportedAt:new Date().toISOString(),
    projectId:project,
    databaseId:database,
    counts:{users:users.length,tables:tables.length,rows:tableSummary.reduce((n,t)=>n+t.rows,0),buckets:buckets.length,files:fileCount},
    tables:tableSummary,
    note:'Read-only export. Appwrite records are not modified or deleted. User passwords are not available through the Users API; legacy email accounts may require password reset.'
  };
  await saveJson('manifest.json',manifest);
  process.stdout.write(JSON.stringify({success:true,outputDirectory:out,counts:manifest.counts,tables:tableSummary},null,2)+'\\n');
}
main().catch(error=>{
  process.stderr.write('Appwrite export failed: '+(error.message||String(error))+'\\n');
  process.exitCode=1;
});
