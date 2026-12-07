'use strict';

// Safe, additive, repeatable import from the existing PostgreSQL legacy tables.
// Default mode is dry-run. Pass --apply only after a fresh backup and staging test.

import { createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import pg from 'pg';
import { KNOWN_ROLES, SCENARIOS } from './game-domain.mjs';
const {Pool}=pg;
const hash=value=>createHash('sha256').update(String(value)).digest('hex');
const APPLY=process.argv.includes('--apply');
const pick=(row,...keys)=>{
  for(const key of keys) if(row?.[key]!==undefined&&row[key]!==null&&row[key]!=='') return row[key];
  return null;
};
const bool=(value,fallback=false)=>{
  if(value===null||value===undefined||value==='')return fallback;
  if(value===true||value===1||value==='1'||String(value).toLowerCase()==='true')return true;
  return false;
};
const dateValue=value=>{
  if(!value)return null;
  const d=new Date(value);
  return Number.isNaN(d.getTime())?null:d;
};
const parseJson=value=>{
  if(value&&typeof value==='object')return value;
  if(typeof value==='string'){try{return JSON.parse(value)}catch{}}
  return {};
};
const stableUuid=value=>{
  const b=Buffer.from(createHash('sha256').update(String(value)).digest().subarray(0,16));
  b[6]=(b[6]&0x0f)|0x50;b[8]=(b[8]&0x3f)|0x80;
  const h=b.toString('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
};
async function tableRows(client,name){
  const exists=await client.query('SELECT to_regclass($1) AS name',['mafiaman.'+name]);
  if(!exists.rows[0].name)return[];
  const {rows}=await client.query('SELECT to_jsonb(t) AS row FROM mafiaman.'+name+' t');
  return rows.map(x=>x.row);
}
async function userExists(client,id){
  if(!id)return false;
  const {rows}=await client.query('SELECT 1 FROM mafiaman.users WHERE id=$1',[String(id)]);
  return rows.length>0;
}
function phaseName(value){
  const v=String(value||'lobby').trim();
  const low=v.toLowerCase();
  if(low==='finalvoting')return'finalVoting';
  if(['lobby','night','discussion','voting','defense','finalVoting','finished'].includes(v))return v;
  if(['closed','ended'].includes(low))return'finished';
  return'lobby';
}
function statusName(value){
  const v=String(value||'waiting').toLowerCase();
  if(v==='playing')return'active';
  if(v==='ended')return'finished';
  return ['waiting','lobby','active','finished','closed'].includes(v)?v:'waiting';
}
function roomType(code,value){
  const t=String(value||'').toLowerCase();
  if(['private','invite','friendly','professional'].includes(t))return t;
  const p=String(code||'').toUpperCase().charAt(0);
  return ({R:'private',I:'invite',P:'professional',F:'friendly'})[p]||'friendly';
}
function secureSettings(raw){
  const settings={...parseJson(raw)};
  settings.allowSpectators=true;
  settings.autoCloseMinutes=30;
  if(typeof settings.password==='string'&&settings.password){
    const salt=randomBytes(16);
    settings.passwordSalt=salt.toString('hex');
    settings.passwordHash=pbkdf2Sync(settings.password,salt,150000,32,'sha256').toString('hex');
  }
  delete settings.password;
  return settings;
}
async function main(){
  const pool=new Pool({...(process.env.DATABASE_URL?{connectionString:process.env.DATABASE_URL}:{}),max:2,connectionTimeoutMillis:10000});
  const client=await pool.connect();
  const stats={rooms:0,players:0,roles:0,votes:0,messages:0,skipped:0};
  try{
    await client.query('BEGIN');
    const rooms=await tableRows(client,'rooms');
    const players=await tableRows(client,'room_players');
    const roles=await tableRows(client,'player_roles');
    const votes=await tableRows(client,'legacy_votes');
    const messages=await tableRows(client,'messages');
    const settingsByRoom=new Map();
    for(const row of messages){
      const code=String(pick(row,'roomcode','roomCode')||'').toUpperCase();
      const type=String(pick(row,'message_type','messageType')||'');
      if(code&&type==='room_settings')settingsByRoom.set(code,parseJson(pick(row,'content')));
    }
    const importedRooms=new Set();
    const importedPlayers=new Set();
    for(const row of rooms){
      const code=String(pick(row,'roomcode','roomCode')||'').toUpperCase();
      const host=String(pick(row,'host_id','hostId')||'');
      if(!code||!await userExists(client,host)){stats.skipped++;continue;}
      const assistant=String(pick(row,'assistant_moderator_id','assistantModeratorId')||'');
      const speaker=String(pick(row,'current_speaker_id','currentSpeakerId')||'');
      const sourceSettings={...settingsByRoom.get(code),...parseJson(pick(row,'settings'))};
      const settings=secureSettings(sourceSettings);
      const status=statusName(pick(row,'status'));
      const phase=phaseName(pick(row,'current_phase','currentphase','currentPhase'));
      const scenario=String(pick(row,'scenario')||'classic').toLowerCase();
      if(!SCENARIOS.includes(scenario)){stats.skipped++;continue;}
      const requestedMax=Math.trunc(Math.max(4,Math.min(12,Number(pick(row,'max_players','maxplayers','maxPlayers')||12))));
      const max=scenario==='classic'?requestedMax:10;
      const enabled=parseJson(pick(row,'enabled_roles','enabledRoles'));
      const created=dateValue(pick(row,'created_at','$createdAt'))||new Date();
      const values=[
        code,host,await userExists(client,assistant)?assistant:null,status,roomType(code,pick(row,'room_type','roomType')),
        scenario,max,phase,
        await userExists(client,speaker)?speaker:null,
        bool(pick(row,'is_paused','isPaused')),Math.trunc(Math.max(5,Math.min(3600,Number(pick(row,'phase_duration','phaseDuration')||60)))),
        dateValue(pick(row,'phase_started_at','phaseStartedAt')),
        pick(row,'winner'),JSON.stringify(Array.isArray(enabled)?enabled:[]),JSON.stringify(settings),created
      ];
      if(APPLY) await client.query(
        `INSERT INTO mafiaman.game_rooms
         (roomcode,host_id,assistant_moderator_id,status,room_type,scenario,max_players,current_phase,current_speaker_id,is_paused,phase_duration,phase_started_at,winner,enabled_roles,settings,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16)
         ON CONFLICT(roomcode) DO NOTHING`,values
      );
      importedRooms.add(code);stats.rooms++;
    }
    for(const row of players){
      const code=String(pick(row,'roomcode','roomCode')||'').toUpperCase();
      const uid=String(pick(row,'user_id','userId','UserId','userid')||'');
      if(!code||!uid||!await userExists(client,uid)){stats.skipped++;continue;}
      const {rows:room}=await client.query('SELECT 1 FROM mafiaman.game_rooms WHERE roomcode=$1',[code]);
      if(!room.length&&!importedRooms.has(code)){stats.skipped++;continue;}
      const name=String(pick(row,'player_name','PlayerName','playerName')||'بازیکن').slice(0,50);
      const avatar=pick(row,'avatar_ref','avatarRef','avatarFileId');
      const joined=dateValue(pick(row,'joined_at','joinedAt','$createdAt'))||new Date();
      const values=[code,uid,name,avatar,bool(pick(row,'is_ready','isReady')),bool(pick(row,'is_alive','isAlive'),true),
        bool(pick(row,'is_silenced','isSilenced')),bool(pick(row,'can_vote','canVote'),true),
        bool(pick(row,'is_moderator','isModerator')),joined];
      importedPlayers.add(code+':'+uid);
      if(APPLY)await client.query(
        `INSERT INTO mafiaman.game_room_players(roomcode,user_id,player_name,avatar_ref,is_ready,is_alive,is_silenced,can_vote,is_moderator,joined_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(roomcode,user_id) DO NOTHING`,values
      );
      stats.players++;
    }
    for(const row of roles){
      const code=String(pick(row,'roomcode','roomCode')||'').toUpperCase();
      const uid=String(pick(row,'user_id','userId','userid')||'');
      const role=String(pick(row,'role')||'');
      if(!code||!uid||!KNOWN_ROLES.has(role)){stats.skipped++;continue;}
      const {rows:member}=await client.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[code,uid]);
      if(!member.length&&!importedPlayers.has(code+':'+uid)){stats.skipped++;continue;}
      if(APPLY)await client.query(
        'INSERT INTO mafiaman.game_player_roles(roomcode,user_id,role,is_revealed) VALUES($1,$2,$3,$4) ON CONFLICT(roomcode,user_id) DO NOTHING',
        [code,uid,role,bool(pick(row,'is_revealed','isRevealed'))]
      );
      stats.roles++;
    }
    for(const row of votes){
      const code=String(pick(row,'roomcode','roomCode')||'').toUpperCase();
      const voter=String(pick(row,'voter_id','voterId')||'');
      const target=String(pick(row,'target_id','targetId')||'');
      const sourcePhase=String(pick(row,'phase')||'');
      const phase=sourcePhase.startsWith('night_')?'night':sourcePhase;
      const type=String(pick(row,'vote_type','voteType')||'legacy');
      if(!code||!voter||!target||!await userExists(client,voter)){stats.skipped++;continue;}
      const {rows:room}=await client.query('SELECT 1 FROM mafiaman.game_rooms WHERE roomcode=$1',[code]);
      if(!room.length&&!importedRooms.has(code)){stats.skipped++;continue;}
      if(!['night','discussion','voting','defense','finalVoting','abilityHistory'].includes(phase)){stats.skipped++;continue;}
      const created=dateValue(pick(row,'created_at','createdAt','$createdAt'))||new Date();
      const round=String(pick(row,'round_key','roundKey','round')||(sourcePhase.startsWith('night_')?sourcePhase:'')||created.toISOString());
      const legacyId=String(pick(row,'id','$id','row_id','rowId')||JSON.stringify(row));
      const idem=hash('legacy-vote:'+code+':'+legacyId);
      if(APPLY)await client.query(
        `INSERT INTO mafiaman.game_votes(roomcode,voter_id,target_id,phase,round_key,vote_type,idempotency_key,payload,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,'{}'::jsonb,$8) ON CONFLICT(roomcode,idempotency_key) DO NOTHING`,
        [code,voter,target,phase,round,type,idem,created]
      );
      stats.votes++;
    }
    for(const row of messages){
      const code=String(pick(row,'roomcode','roomCode')||'').toUpperCase();
      const type=String(pick(row,'message_type','messageType')||'');
      if(!code||type==='room_settings'||!['chat','narrator'].includes(type)){stats.skipped++;continue;}
      const {rows:room}=await client.query('SELECT 1 FROM mafiaman.game_rooms WHERE roomcode=$1',[code]);
      if(!room.length&&!importedRooms.has(code)){stats.skipped++;continue;}
      const user=String(pick(row,'user_id','userId')||'');
      const validUser=await userExists(client,user);
      const created=dateValue(pick(row,'created_at','createdAt','$createdAt'))||new Date();
      const sourceId=String(pick(row,'id','$id','row_id','rowId')||JSON.stringify(row));
      const id=stableUuid('legacy-message:'+code+':'+sourceId);
      const name=String(pick(row,'display_name','PlayerName','playerName')||'بازیکن').slice(0,60);
      const content=String(pick(row,'content')||'').slice(0,1000);
      if(APPLY)await client.query(
        `INSERT INTO mafiaman.game_messages(id,roomcode,user_id,display_name,message_type,content,target_user_id,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING`,
        [id,code,validUser?user:null,name,type,content,await userExists(client,String(pick(row,'target_user_id','targetUserId')||''))?String(pick(row,'target_user_id','targetUserId')):null,created]
      );
      stats.messages++;
    }
    if(APPLY)await client.query('COMMIT');else await client.query('ROLLBACK');
    process.stdout.write(JSON.stringify({mode:APPLY?'APPLY':'DRY_RUN',stats},null,2)+'\n');
  }catch(error){
    try{await client.query('ROLLBACK')}catch{}
    process.stderr.write('Legacy game data migration failed: '+(error.message||String(error))+'\n');
    process.exitCode=1;
  }finally{
    client.release();await pool.end();
  }
}
main();
