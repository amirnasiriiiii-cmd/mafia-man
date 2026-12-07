'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameService } from './game-service.mjs';

function fakePool({level=1}={}){
  const calls=[];
  const client={
    async query(sql,params=[]){
      const q=String(sql).replace(/\s+/g,' ').trim();
      calls.push({sql:q,params});
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[{}],rowCount:1};
      if(q.startsWith('SELECT r.roomcode FROM mafiaman.game_rooms r'))return {rows:[],rowCount:0};
      if(q.startsWith('SELECT level FROM mafiaman.profiles'))return {rows:[{level}],rowCount:1};
      if(q.startsWith('SELECT 1 FROM mafiaman.game_rooms'))return {rows:[],rowCount:0};
      if(q.startsWith('INSERT INTO mafiaman.game_rooms'))return {rows:[{
        roomcode:params[0],host_id:params[1],status:'waiting',room_type:params[2],
        scenario:params[3],max_players:params[4]
      }],rowCount:1};
      if(q.startsWith('INSERT INTO mafiaman.game_events'))return {rows:[],rowCount:1};
      throw new Error('Unexpected SQL in fake pool: '+q);
    },
    release(){}
  };
  return {connect:async()=>client,calls};
}

test('private room stores only a salted password hash',async()=>{
  const pool=fakePool();
  const game=createGameService(pool);
  const out=await game.createRoom('user-1',{roomType:'private',scenario:'classic',maxPlayers:4,password:'secret123'});
  assert.equal(out.success,true);
  assert.equal(out.room.roomType,'private');
  assert.equal(out.roomcode,out.roomId);
  assert.equal(out.room.$id,out.roomcode);
  const insert=pool.calls.find(x=>x.sql.startsWith('INSERT INTO mafiaman.game_rooms'));
  const settings=JSON.parse(insert.params[5]);
  assert.equal(settings.password,undefined);
  assert.match(settings.passwordSalt,/^[a-f0-9]{32}$/);
  assert.match(settings.passwordHash,/^[a-f0-9]{64}$/);
});

test('private room rejects missing or short passwords',async()=>{
  const game=createGameService(fakePool());
  await assert.rejects(()=>game.createRoom('user-1',{roomType:'private',scenario:'classic',maxPlayers:4}),/رمز اتاق خصوصی/);
});

test('special scenarios require exactly ten seats at room creation',async()=>{
  const game=createGameService(fakePool());
  await assert.rejects(()=>game.createRoom('user-1',{roomType:'private',scenario:'jack',maxPlayers:9,password:'secret123'}),/دقیقاً ۱۰ نفر/);
  await assert.rejects(()=>game.createRoom('user-1',{roomType:'private',scenario:'jack',maxPlayers:11,password:'secret123'}),/دقیقاً ۱۰ نفر/);
});

test('unknown scenarios are rejected before database access',async()=>{
  const pool=fakePool();
  const game=createGameService(pool);
  await assert.rejects(()=>game.createRoom('user-1',{roomType:'private',scenario:'made_up',password:'secret123'}),/سناریوی انتخاب‌شده معتبر نیست/);
  assert.equal(pool.calls.length,0);
});

test('room capacity must be an integer',async()=>{
  const pool=fakePool();
  const game=createGameService(pool);
  await assert.rejects(()=>game.createRoom('user-1',{roomType:'private',scenario:'classic',maxPlayers:'not-a-number',password:'secret123'}),/عدد صحیح/);
  assert.equal(pool.calls.length,0);
});

function startGamePool(){
  const calls=[];
  const room={roomcode:'F-START1',host_id:'host',assistant_moderator_id:'assistant',status:'waiting',scenario:'classic',phase_started_at:null};
  const players=[{user_id:'host',is_ready:false,is_alive:false,is_silenced:false,can_vote:false,is_moderator:true,joined_at:new Date(0)},...Array.from({length:4},(_,i)=>({user_id:'u'+i,is_ready:true,is_alive:true,is_silenced:false,can_vote:true,joined_at:new Date(i+1)}))];
  const client={
    async query(sql,params=[]){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      calls.push({q,params});
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[{}],rowCount:1};
      if(q.startsWith('SELECT r.roomcode FROM mafiaman.game_rooms r'))return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q.startsWith('SELECT p.* FROM mafiaman.game_room_players p JOIN mafiaman.game_rooms')){const seated=players.filter(p=>p.user_id!=='host');return {rows:seated,rowCount:seated.length};}
      if(q.startsWith('DELETE FROM mafiaman.game_player_roles'))return {rows:[],rowCount:0};
      if(q.startsWith('INSERT INTO mafiaman.game_player_roles'))return {rows:[],rowCount:1};
      if(q.startsWith('UPDATE mafiaman.game_room_players'))return {rows:[],rowCount:4};
      if(q.startsWith('DELETE FROM mafiaman.game_votes'))return {rows:[],rowCount:0};
      if(q.startsWith('UPDATE mafiaman.game_rooms SET status=')||q.startsWith('UPDATE mafiaman.game_rooms SET status'))return {rows:[],rowCount:1};
      if(q.startsWith('INSERT INTO mafiaman.game_events'))return {rows:[],rowCount:1};
      throw new Error('Unexpected SQL in start-game fake: '+q);
    },
    release(){}
  };
  return {connect:async()=>client,calls};
}

test('only host or assistant moderator can start; assistant can start a fully ready room',async()=>{
  const pool=startGamePool();
  const game=createGameService(pool,{clock:()=>new Date('2026-12-07T08:00:00Z')});
  await assert.rejects(()=>game.dispatch('stranger','startGame',{roomcode:'F-START1'}),/میزبان یا کمک‌گرداننده/);
  const out=await game.dispatch('assistant','startGame',{roomcode:'F-START1'});
  assert.equal(out.phase,'night');
  assert.equal(out.playerCount,4);
  assert.ok(pool.calls.some(x=>x.q.startsWith('INSERT INTO mafiaman.game_player_roles')));
});

test('host receives a hidden technical row but never a living or voting seat',async()=>{
  const room={roomcode:'F-ABC123',host_id:'user-1',status:'waiting',room_type:'friendly',scenario:'classic',max_players:4,current_phase:'lobby',phase_duration:60,phase_started_at:new Date().toISOString(),settings:{}};
  const hostRow={roomcode:'F-ABC123',user_id:'user-1',player_name:'Host',avatar_ref:null,is_ready:false,is_alive:false,is_silenced:false,can_vote:false,is_moderator:true};
  const client={
    async query(sql){
      const q=String(sql).replace(/\s+/g,' ').trim();
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[{}],rowCount:1};
      if(q.startsWith('SELECT r.roomcode FROM mafiaman.game_rooms r'))return {rows:[],rowCount:0};
      if(q.startsWith('SELECT * FROM mafiaman.game_rooms'))return {rows:[room],rowCount:1};
      if(q.startsWith('SELECT 1 FROM mafiaman.game_room_players'))return {rows:[],rowCount:0};
      if(q.startsWith('SELECT username,avatar_ref FROM mafiaman.profiles'))return {rows:[{username:'host',avatar_ref:null}],rowCount:1};
      if(q.startsWith('INSERT INTO mafiaman.game_room_players'))return {rows:[],rowCount:1};
      if(q.startsWith('INSERT INTO mafiaman.game_events'))return {rows:[],rowCount:1};
      throw new Error('Unexpected client SQL: '+q);
    },
    release(){}
  };
  const pool={
    connect:async()=>client,
    async query(sql){
      const q=String(sql).replace(/\s+/g,' ').trim();
      if(q==='SELECT host_id,status FROM mafiaman.game_rooms WHERE roomcode=$1')return {rows:[{host_id:'user-1',status:'waiting'}],rowCount:1};
      if(q.startsWith('SELECT * FROM mafiaman.game_rooms'))return {rows:[room],rowCount:1};
      if(q.startsWith('SELECT * FROM mafiaman.game_room_players'))return {rows:[hostRow],rowCount:1};
      if(q.startsWith('SELECT username,avatar_ref FROM mafiaman.profiles'))return {rows:[{username:'host',avatar_ref:null}],rowCount:1};
      throw new Error('Unexpected pool SQL: '+q);
    }
  };
  const game=createGameService(pool);
  const out=await game.ensureRoomPlayer('user-1','F-ABC123');
  assert.equal(out.playerRow.isAlive,false);
  assert.equal(out.playerRow.canVote,false);
  assert.equal(out.playerRow.isModerator,true);
});

test('ensureRoomPlayer returns legacy-compatible room and player rows after active-game reconnect',async()=>{
  const room={roomcode:'F-REJOIN',host_id:'host',assistant_moderator_id:'assistant',status:'active',
    room_type:'friendly',scenario:'classic',max_players:12,current_phase:'discussion',
    current_speaker_id:'u1',phase_duration:60,phase_started_at:new Date('2026-12-07T08:00:00Z'),
    created_at:new Date('2026-12-07T07:55:00Z'),settings:{allowSpectators:true}};
  const player={roomcode:'F-REJOIN',user_id:'u1',player_name:'Player One',avatar_ref:'preset:masked',
    is_ready:true,is_alive:true,is_silenced:false,can_vote:true,is_moderator:false};
  const client={
    async query(sql){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[{}],rowCount:1};
      if(q.startsWith('SELECT r.roomcode FROM mafiaman.game_rooms r'))return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q.startsWith('SELECT p.* FROM mafiaman.game_room_players p JOIN mafiaman.game_rooms'))return {rows:[player],rowCount:1};
      throw new Error('Unexpected SQL in ensure fake: '+q);
    },
    release(){}
  };
  const pool={
    connect:async()=>client,
    async query(sql){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      if(q==='SELECT host_id,status FROM mafiaman.game_rooms WHERE roomcode=$1')return {rows:[{host_id:'host',status:'active'}],rowCount:1};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1')return {rows:[room],rowCount:1};
      if(q==='SELECT * FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2')return {rows:[player],rowCount:1};
      if(q==='SELECT username,avatar_ref FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1')return {rows:[{username:'Player One',avatar_ref:'preset:masked'}],rowCount:1};
      throw new Error('Unexpected pool SQL in ensure fake: '+q);
    }
  };
  const game=createGameService(pool);
  const out=await game.dispatch('u1','ensureRoomPlayer',{roomcode:'F-REJOIN',PlayerName:'Player One'});
  assert.equal(out.success,true);
  assert.equal(out.room.$id,'F-REJOIN');
  assert.equal(out.room.currentphase,'discussion');
  assert.equal(out.playerRow.$id,'F-REJOIN:u1');
  assert.equal(out.playerRow.isReady,true);
});

test('ensureRoomPlayer creates a non-playing host moderator row',async()=>{
  const room={roomcode:'F-HOST01',host_id:'host',status:'waiting',room_type:'friendly',scenario:'classic',
    max_players:12,current_phase:'lobby',assistant_moderator_id:null,is_paused:false,
    phase_duration:60,phase_started_at:null,created_at:new Date('2026-12-07T08:00:00Z'),settings:{allowSpectators:true}};
  const player={roomcode:'F-HOST01',user_id:'host',player_name:'Host',avatar_ref:'preset:masked',
    is_ready:false,is_alive:false,is_silenced:false,can_vote:false,is_moderator:true};
  const client={
    async query(sql){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[{}],rowCount:1};
      if(q.startsWith('SELECT r.roomcode FROM mafiaman.game_rooms r'))return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q==='SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2')return {rows:[],rowCount:0};
      if(q==='SELECT username,avatar_ref FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1')return {rows:[{username:'Host',avatar_ref:'preset:masked'}],rowCount:1};
      if(q.startsWith('INSERT INTO mafiaman.game_room_players'))return {rows:[],rowCount:1};
      if(q.startsWith('INSERT INTO mafiaman.game_events'))return {rows:[],rowCount:1};
      throw new Error('Unexpected host transaction SQL: '+q);
    },
    release(){}
  };
  const pool={
    connect:async()=>client,
    async query(sql){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      if(q==='SELECT host_id,status FROM mafiaman.game_rooms WHERE roomcode=$1')return {rows:[{host_id:'host',status:'waiting'}],rowCount:1};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1')return {rows:[room],rowCount:1};
      if(q==='SELECT * FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2')return {rows:[player],rowCount:1};
      if(q==='SELECT username,avatar_ref FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1')return {rows:[{username:'Host',avatar_ref:'preset:masked'}],rowCount:1};
      throw new Error('Unexpected host pool SQL: '+q);
    }
  };
  const game=createGameService(pool);
  const out=await game.dispatch('host','ensureRoomPlayer',{roomcode:'F-HOST01',PlayerName:'Host'});
  assert.equal(out.playerRow.isModerator,true);
  assert.equal(out.playerRow.isAlive,false);
  assert.equal(out.playerRow.canVote,false);
  assert.equal(out.playerRow.isReady,false);
});

test('new account without a profile defaults to level one for friendly rooms',async()=>{
  const game=createGameService(fakePool({level:0}));
  const out=await game.createRoom('new-user',{roomType:'friendly',scenario:'classic',maxplayers:12});
  assert.equal(out.success,true);
  assert.equal(out.room.roomType,'friendly');
  assert.equal(out.room.maxPlayers,12);
});

test('a player cannot join two active rooms concurrently',async()=>{
  const room={roomcode:'F-NEW01',host_id:'other-host',status:'waiting',room_type:'friendly',
    scenario:'classic',max_players:12,settings:{}};
  const client={
    async query(sql){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[{}],rowCount:1};
      if(q.startsWith('SELECT r.roomcode FROM mafiaman.game_rooms r'))return {rows:[{roomcode:'F-OLD01'}],rowCount:1};
      throw new Error('Unexpected SQL in multi-room guard test: '+q);
    },
    release(){}
  };
  const game=createGameService({connect:async()=>client});
  await assert.rejects(
    ()=>game.dispatch('player-1','joinRoom',{roomcode:'F-NEW01'}),
    error=>error.status===409&&/اتاق فعال قبلی/.test(error.message)
  );
});

test('pauseGame toggles when the moderator sends no explicit flag',async()=>{
  const room={roomcode:'F-PAUSE1',host_id:'host',assistant_moderator_id:'assistant',status:'active',
    is_paused:false,phase_duration:60,phase_started_at:new Date('2026-12-07T08:00:00Z')};
  const calls=[];
  const client={
    async query(sql,params=[]){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      calls.push(q);
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q.startsWith('UPDATE mafiaman.game_rooms SET is_paused=true')){
        room.is_paused=true;room.phase_duration=params[1];return {rows:[],rowCount:1};
      }
      if(q.startsWith('INSERT INTO mafiaman.game_events'))return {rows:[],rowCount:1};
      throw new Error('Unexpected pause SQL: '+q);
    },
    release(){}
  };
  const game=createGameService({connect:async()=>client},{clock:()=>new Date('2026-12-07T08:00:10Z')});
  const out=await game.dispatch('assistant','pauseGame',{roomcode:'F-PAUSE1'});
  assert.equal(out.isPaused,true);
  assert.equal(out.remainingSeconds,50);
  assert.equal(room.is_paused,true);
});
