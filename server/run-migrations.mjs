'use strict';

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
const {Pool}=pg;
const APPLY=process.argv.includes('--apply');
const root=dirname(fileURLToPath(import.meta.url));
const dir=join(root,'migrations');
const sha=value=>createHash('sha256').update(value).digest('hex');

async function main(){
  const files=(await readdir(dir)).filter(name=>/^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();
  const pool=new Pool({...(process.env.DATABASE_URL?{connectionString:process.env.DATABASE_URL}:{}),max:1,connectionTimeoutMillis:10000});
  const client=await pool.connect();
  try{
    const schema=await client.query("SELECT 1 FROM information_schema.schemata WHERE schema_name='mafiaman'");
    if(!schema.rows.length)throw new Error('Schema mafiaman does not exist.');
    if(!APPLY){
      const plan=[];
      for(const name of files){
        const sql=await readFile(join(dir,name),'utf8');
        plan.push({file:name,sha256:sha(sql)});
      }
      process.stdout.write(JSON.stringify({mode:'DRY_RUN',migrations:plan,applyCommand:'npm run migrate -- --apply'},null,2)+'\n');
      return;
    }
    await client.query('CREATE TABLE IF NOT EXISTS mafiaman.schema_migrations (migration_id text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    for(const name of files){
      const sql=await readFile(join(dir,name),'utf8');
      const checksum=sha(sql);
      const {rows}=await client.query('SELECT checksum FROM mafiaman.schema_migrations WHERE migration_id=$1',[name]);
      if(rows[0]){
        if(rows[0].checksum!==checksum)throw new Error('Migration checksum changed after apply: '+name);
        process.stdout.write('SKIP '+name+' (already applied)\n');
        continue;
      }
      await client.query('BEGIN');
      try{
        await client.query(sql);
        await client.query('INSERT INTO mafiaman.schema_migrations(migration_id,checksum) VALUES($1,$2)',[name,checksum]);
        await client.query('COMMIT');
        process.stdout.write('APPLIED '+name+'\n');
      }catch(error){
        await client.query('ROLLBACK');
        throw error;
      }
    }
  }finally{
    client.release();
    await pool.end();
  }
}
main().catch(error=>{
  process.stderr.write('Migration runner failed: '+(error.message||String(error))+'\n');
  process.exitCode=1;
});
