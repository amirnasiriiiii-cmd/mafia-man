import test from 'node:test';
import assert from 'node:assert/strict';
import { createIranApiClient } from './iran-api-client.mjs';

test('Iran API client sends the verified bearer token and strips client-supplied userId', async () => {
  let request;
  const client=createIranApiClient({
    baseUrl:'https://iran.example.test/',
    getAccessToken:async()=>'session-token',
    fetchImpl:async(url,options)=>{
      request={url,options};
      return {ok:true,status:200,json:async()=>({success:true,roomcode:'F-ABC123'})};
    }
  });
  const result=await client.game('createRoom',{userId:'spoofed',roomType:'friendly'});
  assert.equal(result.roomcode,'F-ABC123');
  assert.equal(request.url,'https://iran.example.test/api/game');
  assert.equal(request.options.headers.Authorization,'Bearer session-token');
  const body=JSON.parse(request.options.body);
  assert.equal(body.action,'createRoom');
  assert.equal(body.userId,undefined);
  assert.equal(body.roomType,'friendly');
});

test('Iran API client reports server errors with their HTTP status', async () => {
  const client=createIranApiClient({
    getAccessToken:async()=>'session-token',
    fetchImpl:async()=>({ok:false,status:409,json:async()=>({success:false,message:'ظرفیت تکمیل است.'})})
  });
  await assert.rejects(client.social('buyStoreItem',{}),error=>error.status===409&&error.message==='ظرفیت تکمیل است.');
});

test('Iran API client refuses requests without an Iran bearer token', async () => {
  const client=createIranApiClient({getAccessToken:async()=>null,fetchImpl:async()=>{throw new Error('must not fetch')}});
  await assert.rejects(client.game('getState',{}),/ابتدا وارد حساب/);
});
