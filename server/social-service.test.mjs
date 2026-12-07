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
