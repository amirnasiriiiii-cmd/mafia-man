'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createIranApiHttpHandler } from './iran-api-http.mjs';

function request(body,path='/api/social'){
  return {
    method:'POST',url:path,
    async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(body));}
  };
}
function response(){
  return {
    headersSent:false,
    writeHead(status,headers){this.statusCode=status;this.headers=headers;},
    end(body){this.body=body;this.headersSent=true;}
  };
}

test('social compatibility actions use the trusted authenticated user, not body userId',async()=>{
  const calls=[];
  const pool={
    async query(sql,params=[]){
      const q=String(sql).replace(/\s+/g,' ').trim();
      calls.push({q,params});
      if(q.includes('FROM mafiaman.profiles WHERE user_id=$1'))return {rows:[{userId:params[0],username:'trusted_user'}]};
      if(q.includes('SELECT balance FROM mafiaman.wallets'))return {rows:[{balance:1000}]};
      if(q.includes('FROM mafiaman.official_moderators'))return {rows:[]};
      throw new Error('Unexpected SQL: '+q);
    },
    async connect(){throw new Error('No transaction expected');}
  };
  const handler=createIranApiHttpHandler({pool,authenticate:async()=>({userId:'trusted-user'})});
  const res=response();
  const handled=await handler(request({action:'getMyProfile',userId:'attacker-user'}),res);
  assert.equal(handled,true);
  assert.equal(res.statusCode,200);
  const out=JSON.parse(res.body);
  assert.equal(out.success,true);
  assert.equal(out.profile.userId,'trusted-user');
  assert.ok(calls.every(call=>call.params[0]==='trusted-user'));
});

test('legacy game action sent to social endpoint is routed to game service',async()=>{
  const calls=[];
  const pool={
    async query(sql,params=[]){
      const q=String(sql).replace(/\s+/g,' ').trim();
      calls.push({q,params});
      if(q.startsWith('WITH expired AS'))return {rows:[],rowCount:0};
      if(q.includes('FROM mafiaman.game_rooms r')&&q.includes('JOIN mafiaman.users u'))return {rows:[{roomcode:'F-ABC123',hostId:'host',roomType:'friendly',scenario:'classic',maxPlayers:12,status:'waiting',currentPhase:'lobby',phaseDuration:60,phaseStartedAt:null,createdAt:new Date(),expiresAt:Date.now()+60000,playerCount:0,hostName:'Host'}],rowCount:1};
      throw new Error('Unexpected SQL: '+q);
    },
    async connect(){throw new Error('No transaction expected');}
  };
  const handler=createIranApiHttpHandler({pool,authenticate:async()=>({userId:'trusted-user'})});
  const res=response();
  await handler(request({action:'getPublicRooms',mode:'friendly',userId:'attacker-user'}),res);
  const out=JSON.parse(res.body);
  assert.equal(res.statusCode,200);
  assert.equal(out.rooms[0].room.roomcode,'F-ABC123');
  assert.ok(calls.some(call=>call.params[0]==='friendly'));
});


test('admin endpoint ignores a forged owner userId in the request body',async()=>{
  const previous=process.env.OWNER_USER_ID;
  process.env.OWNER_USER_ID='owner-1';
  const pool={
    async query(){throw new Error('non-owner must be rejected before dashboard queries');},
    async connect(){throw new Error('no transaction expected');}
  };
  try{
    const handler=createIranApiHttpHandler({pool,authenticate:async()=>({userId:'player-1'})});
    const res=response();
    await handler(request({action:'adminDashboard',userId:'owner-1'}),res);
    assert.equal(res.statusCode,403);
    assert.equal(JSON.parse(res.body).success,false);
  }finally{
    if(previous===undefined)delete process.env.OWNER_USER_ID;else process.env.OWNER_USER_ID=previous;
  }
});


test('moderator mutation forwards authenticated token hash to secure SQL, not body data',async()=>{
  const previous=process.env.OWNER_USER_ID;
  process.env.OWNER_USER_ID='owner-1';
  const tokenHash='b'.repeat(64);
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
    const handler=createIranApiHttpHandler({
      pool,
      authenticate:async()=>({userId:'owner-1',tokenHash})
    });
    for(const action of ['adminGrantModerator','adminRevokeModerator']){
      const res=response();
      await handler(request({
        action,targetUserId:'player-3',
        userId:'forged-user',tokenHash:'forged-body-hash'
      }),res);
      assert.equal(res.statusCode,200);
      assert.equal(JSON.parse(res.body).success,true);
    }
    assert.deepEqual(calls.map(x=>x.params),[
      [tokenHash,'player-3'],
      [tokenHash,'player-3']
    ]);
  }finally{
    if(previous===undefined)delete process.env.OWNER_USER_ID;else process.env.OWNER_USER_ID=previous;
  }
});
