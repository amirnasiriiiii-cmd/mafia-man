'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocialService } from './social-service.mjs';

test('room voice revocation removes every LiveKit participant',async()=>{
  const removed=[];
  const admin={
    async listParticipants(roomcode){
      assert.equal(roomcode,'F-VOICE1');
      return [{identity:'player-1'},{identity:'player-2'},{identity:'host'}];
    },
    async removeParticipant(roomcode,identity){
      assert.equal(roomcode,'F-VOICE1');
      removed.push(identity);
    }
  };
  const service=createSocialService({connect:async()=>({})},{voiceAdmin:admin});
  const result=await service.revokeRoomVoice('F-VOICE1');
  assert.equal(result.success,true);
  assert.equal(result.removed,3);
  assert.deepEqual(removed.sort(),['host','player-1','player-2']);
});

test('voice token response includes the legacy LiveKit URL field and short expiry',async()=>{
  const previous={key:process.env.LIVEKIT_API_KEY,secret:process.env.LIVEKIT_API_SECRET,url:process.env.LIVEKIT_URL};
  process.env.LIVEKIT_API_KEY='test-key';
  process.env.LIVEKIT_API_SECRET='test-secret-with-enough-length';
  process.env.LIVEKIT_URL='wss://voice.example.test';
  const room={roomcode:'F-VOICE2',host_id:'host',status:'waiting',current_phase:'lobby',
    current_speaker_id:null,is_paused:false};
  const player={roomcode:'F-VOICE2',user_id:'host',player_name:'Host',is_alive:false};
  const client={
    async query(sql){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q==='SELECT * FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2')return {rows:[player],rowCount:1};
      throw new Error('Unexpected SQL: '+q);
    },
    release(){}
  };
  try{
    const service=createSocialService({connect:async()=>client});
    const result=await service.getVoiceToken('host','F-VOICE2');
    assert.equal(result.url,'wss://voice.example.test');
    assert.equal(result.serverUrl,result.url);
    assert.equal(result.expiresInSeconds,30);
    assert.ok(result.token.length>40);
  }finally{
    if(previous.key===undefined)delete process.env.LIVEKIT_API_KEY;else process.env.LIVEKIT_API_KEY=previous.key;
    if(previous.secret===undefined)delete process.env.LIVEKIT_API_SECRET;else process.env.LIVEKIT_API_SECRET=previous.secret;
    if(previous.url===undefined)delete process.env.LIVEKIT_URL;else process.env.LIVEKIT_URL=previous.url;
  }
});


test('one result request settles every player in a draw without XP, win/loss, or family points',async()=>{
  const calls=[];
  const room={roomcode:'F-DRAW01',status:'finished',current_phase:'finished',winner:'draw'};
  const client={
    async query(sql,params=[]){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      calls.push({q,params});
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q==='SELECT * FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2')return {rows:[{user_id:'player-1',is_alive:true}],rowCount:1};
      if(q.includes('JOIN mafiaman.game_player_roles'))return {rows:[
        {userId:'player-1',role:'citizen'},
        {userId:'player-2',role:'godfather'}
      ],rowCount:2};
      if(q.startsWith('SELECT voter_id,target_id FROM mafiaman.game_votes'))return {rows:[],rowCount:0};
      if(q.startsWith("SELECT 1 FROM mafiaman.game_activity_events"))return {rows:[],rowCount:0};
      if(q.startsWith('INSERT INTO mafiaman.game_activity_events'))return {rows:[],rowCount:1};
      if(q.startsWith('UPDATE mafiaman.profiles SET games_played'))return {rows:[],rowCount:1};
      if(q.startsWith('SELECT family_id FROM mafiaman.game_family_members'))return {rows:[{family_id:'family-1'}],rowCount:1};
      throw new Error('Unexpected SQL: '+q);
    },
    release(){}
  };
  const service=createSocialService({connect:async()=>client});
  const result=await service.dispatch('player-1','recordHubEvent',{type:'game_result',roomcode:'F-DRAW01'});
  assert.equal(result.isDraw,true);
  assert.equal(result.won,false);
  assert.equal(result.processedPlayers,2);
  const profileUpdates=calls.filter(x=>x.q.startsWith('UPDATE mafiaman.profiles SET games_played'));
  assert.equal(profileUpdates.length,2);
  assert.ok(profileUpdates.every(x=>x.params[1]===0&&x.params[2]===0&&x.params[3]===0));
  const activities=calls.filter(x=>x.q.startsWith('INSERT INTO mafiaman.game_activity_events'));
  assert.equal(activities.length,2);
  assert.ok(activities.every(x=>JSON.parse(x.params[3]).isDraw===true));
  assert.equal(calls.some(x=>x.q.startsWith('UPDATE mafiaman.game_families SET score=')),false);
});

test('player leaderboard uses XP and official moderator ranking counts host and assistant-host games',async()=>{
  const statements=[];
  const pool={
    async query(sql){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      statements.push(q);
      if(q.startsWith('SELECT user_id AS "userId"'))return {rows:[{userId:'player-1',username:'Player',level:2,xp:300,wins:4,losses:1,gamesPlayed:5}],rowCount:1};
      if(q.startsWith('SELECT event_type AS type'))return {rows:[],rowCount:0};
      if(q.startsWith('SELECT om.user_id AS "userId"'))return {rows:[{userId:'mod-1',username:'Moderator',gamesHosted:7}],rowCount:1};
      if(q.startsWith('SELECT balance FROM mafiaman.wallets'))return {rows:[{balance:0}],rowCount:1};
      if(q.startsWith('SELECT event_type AS type,count(*)'))return {rows:[],rowCount:0};
      throw new Error('Unexpected SQL: '+q);
    },
    async connect(){throw new Error('Unexpected transaction in leaderboard test');}
  };
  const service=createSocialService(pool,{clock:()=>new Date('2026-12-19T10:00:00Z')});
  const result=await service.dispatch('player-1','getProgressHub',{});
  assert.equal(result.leaderboard[0].xp,300);
  assert.equal(result.officialModerators[0].gamesHosted,7);
  const moderatorQuery=statements.find(q=>q.startsWith('SELECT om.user_id AS "userId"'));
  assert.match(moderatorQuery,/assistant_moderator_id/);
  assert.ok(moderatorQuery.includes('COUNT(DISTINCT r.roomcode)'));
});

test('nostradamus is counted with citizens when no mafia alignment was recorded',async()=>{
  const calls=[];
  const room={roomcode:'F-CITIZEN',status:'finished',current_phase:'finished',winner:'citizens'};
  const client={
    async query(sql,params=[]){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      calls.push({q,params});
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q==='SELECT * FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2')return {rows:[{user_id:'nostra',is_alive:true}],rowCount:1};
      if(q.includes('JOIN mafiaman.game_player_roles'))return {rows:[{userId:'nostra',role:'nostradamus'}],rowCount:1};
      if(q.startsWith('SELECT voter_id,target_id FROM mafiaman.game_votes'))return {rows:[],rowCount:0};
      if(q.startsWith("SELECT 1 FROM mafiaman.game_activity_events"))return {rows:[],rowCount:0};
      if(q.startsWith('INSERT INTO mafiaman.game_activity_events'))return {rows:[],rowCount:1};
      if(q.startsWith('UPDATE mafiaman.profiles SET games_played'))return {rows:[],rowCount:1};
      if(q.startsWith('SELECT family_id FROM mafiaman.game_family_members'))return {rows:[],rowCount:0};
      throw new Error('Unexpected SQL: '+q);
    },
    release(){}
  };
  const service=createSocialService({connect:async()=>client});
  const result=await service.dispatch('nostra','recordHubEvent',{type:'game_result',roomcode:'F-CITIZEN'});
  assert.equal(result.won,true);
  assert.equal(result.xp,50);
  const profileUpdate=calls.find(x=>x.q.startsWith('UPDATE mafiaman.profiles SET games_played'));
  assert.deepEqual(profileUpdate.params,['nostra',1,0,50]);
});

test('speech activity is accepted only from the current discussion speaker',async()=>{
  const calls=[];
  const room={roomcode:'F-SPEECH1',status:'active',current_phase:'discussion',is_paused:false,current_speaker_id:'player-1'};
  const client={
    async query(sql,params=[]){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      calls.push({q,params});
      if(q==='BEGIN'||q==='COMMIT'||q==='ROLLBACK')return {rows:[],rowCount:0};
      if(q==='SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE')return {rows:[room],rowCount:1};
      if(q==='SELECT * FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2')return {rows:[{user_id:'player-1',is_alive:true}],rowCount:1};
      if(q.startsWith('INSERT INTO mafiaman.game_activity_events'))return {rows:[],rowCount:1};
      throw new Error('Unexpected SQL: '+q);
    },
    release(){}
  };
  const service=createSocialService({connect:async()=>client},{clock:()=>new Date('2026-12-19T10:00:00Z')});
  const result=await service.dispatch('player-1','recordHubEvent',{type:'speech',roomcode:'F-SPEECH1'});
  assert.equal(result.recorded,true);
  const activity=calls.find(x=>x.q.startsWith('INSERT INTO mafiaman.game_activity_events'));
  assert.equal(activity.params[1],'speech');
  assert.equal(activity.params[4],'speech:F-SPEECH1:player-1:2026-12-19');
});

test('generic user-created tournaments are disabled',async()=>{
  const service=createSocialService({connect:async()=>{throw new Error('database must not be touched')}});
  await assert.rejects(
    ()=>service.dispatch('player-1','createHubTournament',{name:'test'}),
    error=>error.status===410
  );
});


test('Iran API admin dashboard is owner-only and reports live PostgreSQL counts',async()=>{
  const previous=process.env.OWNER_USER_ID;
  process.env.OWNER_USER_ID='owner-1';
  const statements=[];
  const pool={
    async query(sql,params=[]){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      statements.push({q,params});
      if(q.startsWith('SELECT om.user_id AS "userId"'))return {rows:[{userId:'mod-1',name:'Moderator',createdAt:'2026-12-01'}]};
      if(q.startsWith('SELECT COUNT(*)::int AS "totalRooms"'))return {rows:[{totalRooms:12,professionalRooms:4}]};
      if(q.startsWith('SELECT COUNT(*)::int AS "playerCount"'))return {rows:[{playerCount:90}]};
      throw new Error('Unexpected SQL: '+q);
    },
    async connect(){throw new Error('No transaction expected');}
  };
  try{
    const service=createSocialService(pool);
    const denied=await service.dispatch('player-1','adminDashboard',{}).then(()=>null,e=>e);
    assert.equal(denied.status,403);
    assert.equal(statements.length,0);
    const result=await service.dispatch('owner-1','adminDashboard',{});
    assert.equal(result.authorized,true);
    assert.equal(result.isOwner,true);
    assert.equal(result.moderators.length,1);
    assert.deepEqual(result.stats,{totalRooms:12,professionalRooms:4,playerCount:90,moderatorCount:1});
  }finally{
    if(previous===undefined)delete process.env.OWNER_USER_ID;else process.env.OWNER_USER_ID=previous;
  }
});

test('Iran API admin moderator mutations use trusted owner identity and secure database functions',async()=>{
  const previous=process.env.OWNER_USER_ID;
  process.env.OWNER_USER_ID='owner-1';
  const calls=[];
  const pool={
    async query(sql,params=[]){
      const q=String(sql).replace(/\\s+/g,' ').trim();
      calls.push({q,params});
      if(q.includes('add_official_moderator'))return {rows:[{result:{success:true}}]};
      if(q.includes('deactivate_official_moderator'))return {rows:[{result:{success:true}}]};
      throw new Error('Unexpected SQL: '+q);
    },
    async connect(){throw new Error('No transaction expected');}
  };
  try{
    const service=createSocialService(pool);
    const denied=await service.dispatch('player-2','adminGrantModerator',{targetUserId:'player-3'}).then(()=>null,e=>e);
    assert.equal(denied.status,403);
    assert.equal(calls.length,0);
    const missingHash=await service.dispatch('owner-1','adminGrantModerator',{targetUserId:'player-3'}).then(()=>null,e=>e);
    assert.equal(missingHash.status,401);
    assert.equal(calls.length,0);

    const tokenHash='a'.repeat(64);
    const granted=await service.dispatch('owner-1','adminGrantModerator',{targetUserId:'player-3'},{tokenHash});
    const revoked=await service.dispatch('owner-1','adminRevokeModerator',{targetUserId:'player-3'},{tokenHash});
    assert.equal(granted.success,true);
    assert.equal(revoked.success,true);
    assert.deepEqual(calls.map(x=>x.params),[[tokenHash,'player-3'],[tokenHash,'player-3']]);
    assert.match(calls[0].q,/mafiaman_secure\.add_official_moderator/);
    assert.match(calls[1].q,/mafiaman_secure\.deactivate_official_moderator/);
  }finally{
    if(previous===undefined)delete process.env.OWNER_USER_ID;else process.env.OWNER_USER_ID=previous;
  }
});
