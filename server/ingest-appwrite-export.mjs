'use strict';

import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const {Pool}=pg;
const APPLY=process.argv.includes('--apply');
const sourceArg=process.argv.find((arg,i)=>i>1&&!arg.startsWith('--'));
if(!sourceArg)throw new Error('Usage: node ingest-appwrite-export.mjs <export-directory> [--apply]');
const source=await realpath(resolve(sourceArg));
const here=dirname(fileURLToPath(import.meta.url));
const sha=value=>createHash('sha256').update(value).digest('hex');
const safeName=value=>String(value||'item').replace(/[^A-Za-z0-9._-]/g,'_').slice(0,100)||'item';
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const idOf=(row,fallback)=>String(row?.$id||row?.id||row?.key||row?.name||fallback||'').trim();
const inside=(base,relativePath)=>{
  if(typeof relativePath!=='string'||!relativePath||relativePath.startsWith('/')||relativePath.includes('\\'))throw new Error('Unsafe export relative path.');
  const full=resolve(base,relativePath);
  if(!full.startsWith(base+sep))throw new Error('Export path escapes source directory.');
  return full;
};
async function readList(path,label){
  const value=await json(path);
  if(!Array.isArray(value))throw new Error(label+' must be a JSON array.');
  return value;
}
async function main(){
  const manifest=await json(join(source,'manifest.json'));
  const users=await readList(join(source,'users.json'),'users.json');
  const tables=await readList(join(source,'tables.json'),'tables.json');
  const buckets=await readList(join(source,'buckets.json'),'buckets.json');
  if(!manifest.projectId||!manifest.databaseId||!manifest.exportedAt)throw new Error('Export manifest is missing project/database/export timestamp.');
  const exportedAt=new Date(manifest.exportedAt);
  if(!Number.isFinite(exportedAt.getTime()))throw new Error('Export timestamp is invalid.');
  const batchId=sha(JSON.stringify(manifest)).slice(0,32);
  const summaryByTable=new Map((manifest.tables||[]).map(t=>[String(t.id),t]));
  const tableData=[];
  let rowTotal=0;
  for(const table of tables){
    const tableId=idOf(table);
    if(!tableId)throw new Error('A table definition has no id.');
    const prefix='tables/'+safeName(tableId);
    const [columns,indexes,rows]=await Promise.all([
      readList(join(source,prefix+'-columns.json'),tableId+' columns'),
      readList(join(source,prefix+'-indexes.json'),tableId+' indexes'),
      readList(join(source,prefix+'.json'),tableId+' rows')
    ]);
    const summary=summaryByTable.get(tableId);
    if(summary&&(
      Number(summary.columns)!==columns.length||
      Number(summary.indexes)!==indexes.length||
      Number(summary.rows)!==rows.length
    ))throw new Error('Table export count mismatch for '+tableId);
    rowTotal+=rows.length;
    tableData.push({table,tableId,columns,indexes,rows});
  }
  if(Number(manifest.counts?.users)!==users.length)throw new Error('User count does not match manifest.');
  if(Number(manifest.counts?.tables)!==tables.length)throw new Error('Table count does not match manifest.');
  if(Number(manifest.counts?.rows)!==rowTotal)throw new Error('Row count does not match manifest.');

  const bucketData=[];
  let fileTotal=0;
  for(const bucket of buckets){
    const bucketId=idOf(bucket);
    if(!bucketId)throw new Error('A bucket definition has no id.');
    const files=await readList(join(source,'files',safeName(bucketId)+'-manifest.json'),bucketId+' file manifest');
    const checked=[];
    for(const file of files){
      const fileId=idOf(file);
      if(!fileId)throw new Error('A file metadata record has no id in bucket '+bucketId);
      const entry=(manifest.files||[]).find(x=>String(x.bucketId)===bucketId&&String(x.fileId)===fileId);
      if(!entry)throw new Error('File is missing from checksummed manifest: '+bucketId+'/'+fileId);
      const filePath=inside(source,entry.relativePath);
      const bytes=await readFile(filePath);
      const digest=sha(bytes);
      if(bytes.length!==Number(entry.size)||digest!==entry.sha256)throw new Error('File checksum/size mismatch: '+bucketId+'/'+fileId);
      checked.push({file,fileId,entry});
      fileTotal++;
    }
    bucketData.push({bucket,bucketId,files:checked});
  }
  if(Number(manifest.counts?.files)!==fileTotal)throw new Error('File count does not match manifest.');

  const plan={
    mode:APPLY?'APPLY':'DRY_RUN',batchId,sourceDirectory:basename(source),
    projectId:manifest.projectId,databaseId:manifest.databaseId,exportedAt:manifest.exportedAt,
    counts:{users:users.length,tables:tables.length,columns:tableData.reduce((n,t)=>n+t.columns.length,0),
      indexes:tableData.reduce((n,t)=>n+t.indexes.length,0),rows:rowTotal,buckets:buckets.length,files:fileTotal}
  };
  if(!APPLY){
    process.stdout.write(JSON.stringify(plan,null,2)+'\n');
    return;
  }
  if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required for --apply.');
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:10000});
  const client=await pool.connect();
  let inserted={users:0,tables:0,columns:0,indexes:0,rows:0,buckets:0,files:0};
  try{
    const schema=await client.query("SELECT 1 FROM information_schema.tables WHERE table_schema='mafiaman' AND table_name='appwrite_export_batches'");
    if(!schema.rows.length)throw new Error('Run SQL migrations before ingesting Appwrite exports.');
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO mafiaman.appwrite_export_batches(id,project_id,database_id,exported_at,manifest) VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(id) DO NOTHING',
      [batchId,manifest.projectId,manifest.databaseId,exportedAt.toISOString(),JSON.stringify(manifest)]
    );
    for(const user of users){
      const userId=idOf(user);
      if(!userId)throw new Error('An exported user has no id.');
      const r=await client.query(
        'INSERT INTO mafiaman.appwrite_export_users(batch_id,user_id,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',
        [batchId,userId,JSON.stringify(user)]
      );
      inserted.users+=r.rowCount;
    }
    for(const item of tableData){
      const {table,tableId,columns,indexes,rows}=item;
      let r=await client.query(
        'INSERT INTO mafiaman.appwrite_export_tables(batch_id,table_id,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',
        [batchId,tableId,JSON.stringify(table)]
      );
      inserted.tables+=r.rowCount;
      for(const column of columns){
        const columnId=idOf(column,sha(JSON.stringify(column)).slice(0,24));
        r=await client.query(
          'INSERT INTO mafiaman.appwrite_export_columns(batch_id,table_id,column_id,payload) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING',
          [batchId,tableId,columnId,JSON.stringify(column)]
        );
        inserted.columns+=r.rowCount;
      }
      for(const index of indexes){
        const indexId=idOf(index,sha(JSON.stringify(index)).slice(0,24));
        r=await client.query(
          'INSERT INTO mafiaman.appwrite_export_indexes(batch_id,table_id,index_id,payload) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING',
          [batchId,tableId,indexId,JSON.stringify(index)]
        );
        inserted.indexes+=r.rowCount;
      }
      for(const row of rows){
        const rowId=idOf(row);
        if(!rowId)throw new Error('A row has no id in table '+tableId);
        r=await client.query(
          'INSERT INTO mafiaman.appwrite_export_rows(batch_id,table_id,row_id,payload) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING',
          [batchId,tableId,rowId,JSON.stringify(row)]
        );
        inserted.rows+=r.rowCount;
      }
    }
    for(const item of bucketData){
      const {bucket,bucketId,files}=item;
      let r=await client.query(
        'INSERT INTO mafiaman.appwrite_export_buckets(batch_id,bucket_id,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',
        [batchId,bucketId,JSON.stringify(bucket)]
      );
      inserted.buckets+=r.rowCount;
      for(const itemFile of files){
        const {file,fileId,entry}=itemFile;
        r=await client.query(
          'INSERT INTO mafiaman.appwrite_export_files(batch_id,bucket_id,file_id,payload,backup_relative_path,byte_size,sha256) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7) ON CONFLICT DO NOTHING',
          [batchId,bucketId,fileId,JSON.stringify(file),entry.relativePath,Number(entry.size),entry.sha256]
        );
        inserted.files+=r.rowCount;
      }
    }
    await client.query('COMMIT');
  }catch(error){
    await client.query('ROLLBACK');
    throw error;
  }finally{
    client.release();
    await pool.end();
  }
  process.stdout.write(JSON.stringify({...plan,inserted},null,2)+'\n');
}
main().catch(error=>{
  process.stderr.write('Appwrite export ingestion failed: '+(error.message||String(error))+'\n');
  process.exitCode=1;
});
