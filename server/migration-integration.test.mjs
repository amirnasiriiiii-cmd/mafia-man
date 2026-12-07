'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const {Pool}=pg;
const here=dirname(fileURLToPath(import.meta.url));

test('PostgreSQL migrations and legacy importer are additive and repeatable', {
  skip:process.env.MAFIA_TEST_DATABASE!=='1'
},async()=>{
  const connectionString=process.env.DATABASE_URL||'';
  const parsed=new URL(connectionString);
  const database=parsed.pathname.replace(/^\//,'');
  assert.match(database,/_test$/,'Integration tests require a database name ending in _test');
  const pool=new Pool({connectionString,max:2});
  try{
    await pool.query('DROP SCHEMA IF EXISTS mafiaman CASCADE');
    await pool.query('CREATE SCHEMA mafiaman');
    await pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='mafiaman_app') THEN
        CREATE ROLE mafiaman_app NOLOGIN;
      END IF;
    END $$`);
    await pool.query(`CREATE TABLE mafiaman.users(
      id text PRIMARY KEY,display_name text NOT NULL DEFAULT '',is_active boolean NOT NULL DEFAULT true
    )`);
    await pool.query(`CREATE TABLE mafiaman.auth_sessions(
      id text PRIMARY KEY,user_id text NOT NULL REFERENCES mafiaman.users(id),
      token_hash text NOT NULL UNIQUE,expires_at timestamptz NOT NULL,
      revoked_at timestamptz,last_seen_at timestamptz
    )`);
    await pool.query(`CREATE TABLE mafiaman.profiles(
      user_id text PRIMARY KEY REFERENCES mafiaman.users(id),username text UNIQUE,
      first_name text,last_name text,age integer,gender text,avatar_ref text,bio text,
      level integer NOT NULL DEFAULT 1,xp integer NOT NULL DEFAULT 0,
      games_played integer NOT NULL DEFAULT 0,wins integer NOT NULL DEFAULT 0,losses integer NOT NULL DEFAULT 0
    )`);
    await pool.query('CREATE TABLE mafiaman.wallets(user_id text PRIMARY KEY REFERENCES mafiaman.users(id),balance bigint NOT NULL DEFAULT 1000)');
    await pool.query('CREATE TABLE mafiaman.official_moderators(user_id text PRIMARY KEY REFERENCES mafiaman.users(id),is_active boolean NOT NULL DEFAULT true)');
  }finally{await pool.end();}

  execFileSync(process.execPath,['run-migrations.mjs','--apply'],{cwd:here,env:process.env,encoding:'utf8'});
  const db=new Pool({connectionString,max:2});
  try{
    await db.query(`INSERT INTO mafiaman.users(id,display_name) VALUES
      ('host-1','Host'),('player-1','Player One'),('player-2','Player Two'),
      ('player-3','Player Three'),('player-4','Player Four')`);
    await db.query(`CREATE TABLE mafiaman.rooms(
      roomcode text,host_id text,status text,room_type text,scenario text,max_players integer,
      current_phase text,phase_duration integer,phase_started_at timestamptz,created_at timestamptz,settings jsonb
    )`);
    await db.query(`CREATE TABLE mafiaman.room_players(
      roomcode text,user_id text,player_name text,avatar_ref text,is_ready boolean,is_alive boolean,
      is_silenced boolean,can_vote boolean,is_moderator boolean,joined_at timestamptz
    )`);
    await db.query('CREATE TABLE mafiaman.player_roles(roomcode text,user_id text,role text,is_revealed boolean)');
    await db.query('CREATE TABLE mafiaman.legacy_votes(id text,roomcode text,voter_id text,target_id text,phase text,vote_type text,created_at timestamptz)');
    await db.query('CREATE TABLE mafiaman.messages(id text,roomcode text,user_id text,display_name text,message_type text,content text,created_at timestamptz)');
    await db.query(`INSERT INTO mafiaman.rooms VALUES
      ('F-ABC123','host-1','waiting','friendly','classic',4,'lobby',60,NULL,now(),'{"password":"oldsecret"}'::jsonb)`);
    await db.query(`INSERT INTO mafiaman.room_players(roomcode,user_id,player_name,is_ready,is_alive,can_vote)
      VALUES ('F-ABC123','player-1','P1',false,true,true),
      ('F-ABC123','player-2','P2',false,true,true),
      ('F-ABC123','player-3','P3',false,true,true),
      ('F-ABC123','player-4','P4',false,true,true)`);
    await db.query(`INSERT INTO mafiaman.player_roles VALUES
      ('F-ABC123','player-1','godfather',false),
      ('F-ABC123','player-2','doctor',false),
      ('F-ABC123','player-3','detective',false),
      ('F-ABC123','player-4','citizen',false)`);
    await db.query(`INSERT INTO mafiaman.legacy_votes VALUES
      ('vote-1','F-ABC123','player-1','player-4','night_1','night_kill',now())`);
    await db.query(`INSERT INTO mafiaman.messages VALUES
      ('message-1','F-ABC123','player-1','P1','chat','سلام',now())`);
  }finally{await db.end();}

  execFileSync(process.execPath,['migrate-legacy-game-data.mjs','--apply'],{cwd:here,env:process.env,encoding:'utf8'});
  execFileSync(process.execPath,['run-migrations.mjs','--apply'],{cwd:here,env:process.env,encoding:'utf8'});
  execFileSync(process.execPath,['migrate-legacy-game-data.mjs','--apply'],{cwd:here,env:process.env,encoding:'utf8'});
  const verify=new Pool({connectionString,max:2});
  try{
    const counts=await verify.query(`SELECT
      (SELECT count(*)::int FROM mafiaman.game_rooms) rooms,
      (SELECT count(*)::int FROM mafiaman.game_room_players) players,
      (SELECT count(*)::int FROM mafiaman.game_player_roles) roles,
      (SELECT count(*)::int FROM mafiaman.game_votes) votes,
      (SELECT count(*)::int FROM mafiaman.game_messages) messages`);
    assert.deepEqual(counts.rows[0],{rooms:1,players:4,roles:4,votes:1,messages:1});
    const roomSettings=await verify.query('SELECT settings FROM mafiaman.game_rooms WHERE roomcode=$1',['F-ABC123']);
    assert.equal(roomSettings.rows[0].settings.password,undefined);
    assert.match(roomSettings.rows[0].settings.passwordSalt,/^[a-f0-9]{32}$/);
    assert.match(roomSettings.rows[0].settings.passwordHash,/^[a-f0-9]{64}$/);
    const vote=await verify.query('SELECT phase,round_key FROM mafiaman.game_votes WHERE roomcode=$1',['F-ABC123']);
    assert.deepEqual(vote.rows[0],{phase:'night',round_key:'night_1'});
    const migrationCount=await verify.query('SELECT count(*)::int AS count FROM mafiaman.schema_migrations');
    assert.equal(migrationCount.rows[0].count,3);
    const source=await verify.query('SELECT count(*)::int AS count FROM mafiaman.rooms');
    assert.equal(source.rows[0].count,1,'legacy source data must remain untouched');

    const exportDir=await mkdtemp(join(tmpdir(),'mafiaman-appwrite-export-'));
    try{
      await mkdir(join(exportDir,'tables'),{recursive:true});
      await mkdir(join(exportDir,'files'),{recursive:true});
      const avatar=Buffer.from('iran-vps-avatar-fixture');
      const avatarHash=createHash('sha256').update(avatar).digest('hex');
      await writeFile(join(exportDir,'users.json'),JSON.stringify([{$id:'usr_fixture',name:'Fixture User'}]));
      await writeFile(join(exportDir,'tables.json'),JSON.stringify([{$id:'profiles',name:'profiles'}]));
      await writeFile(join(exportDir,'tables','profiles-columns.json'),JSON.stringify([{$id:'username',key:'username',type:'string'}]));
      await writeFile(join(exportDir,'tables','profiles-indexes.json'),JSON.stringify([{$id:'username_unique',name:'username_unique'}]));
      await writeFile(join(exportDir,'tables','profiles.json'),JSON.stringify([{$id:'profile-row-1',userId:'usr_fixture',username:'fixture'}]));
      await writeFile(join(exportDir,'buckets.json'),JSON.stringify([{$id:'avatars',name:'avatars'}]));
      await writeFile(join(exportDir,'files','avatars-manifest.json'),JSON.stringify([{$id:'avatar-1',name:'avatar.png',sizeOriginal:avatar.length}]));
      await writeFile(join(exportDir,'files','avatars-avatar-1-avatar.png'),avatar);
      const manifest={
        exportedAt:'2026-01-01T00:00:00.000Z',projectId:'project-fixture',databaseId:'database-fixture',
        counts:{users:1,tables:1,rows:1,buckets:1,files:1},
        tables:[{id:'profiles',name:'profiles',columns:1,indexes:1,rows:1}],
        files:[{bucketId:'avatars',fileId:'avatar-1',name:'avatar.png',relativePath:'files/avatars-avatar-1-avatar.png',size:avatar.length,sha256:avatarHash}]
      };
      await writeFile(join(exportDir,'manifest.json'),JSON.stringify(manifest,null,2));
      execFileSync(process.execPath,['ingest-appwrite-export.mjs',exportDir],{cwd:here,env:process.env,encoding:'utf8'});
      execFileSync(process.execPath,['ingest-appwrite-export.mjs',exportDir,'--apply'],{cwd:here,env:process.env,encoding:'utf8'});
      execFileSync(process.execPath,['ingest-appwrite-export.mjs',exportDir,'--apply'],{cwd:here,env:process.env,encoding:'utf8'});
      const staged=await verify.query(`SELECT
        (SELECT count(*)::int FROM mafiaman.appwrite_export_batches) batches,
        (SELECT count(*)::int FROM mafiaman.appwrite_export_users) users,
        (SELECT count(*)::int FROM mafiaman.appwrite_export_tables) tables,
        (SELECT count(*)::int FROM mafiaman.appwrite_export_columns) columns,
        (SELECT count(*)::int FROM mafiaman.appwrite_export_indexes) indexes,
        (SELECT count(*)::int FROM mafiaman.appwrite_export_rows) rows,
        (SELECT count(*)::int FROM mafiaman.appwrite_export_buckets) buckets,
        (SELECT count(*)::int FROM mafiaman.appwrite_export_files) files`);
      assert.deepEqual(staged.rows[0],{batches:1,users:1,tables:1,columns:1,indexes:1,rows:1,buckets:1,files:1});
      const storedFile=await verify.query('SELECT backup_relative_path,byte_size,sha256 FROM mafiaman.appwrite_export_files WHERE file_id=$1',['avatar-1']);
      assert.equal(storedFile.rows[0].backup_relative_path,'files/avatars-avatar-1-avatar.png');
      assert.equal(Number(storedFile.rows[0].byte_size),avatar.length);
      assert.equal(storedFile.rows[0].sha256,avatarHash);
    }finally{
      await rm(exportDir,{recursive:true,force:true});
    }
  }finally{await verify.end();}
});
