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
  assert.equal(out.success,undefined);
  assert.equal(out.room.roomType,'private');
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
