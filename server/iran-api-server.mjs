'use strict';

import http from 'node:http';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { createIranApiHttpHandler } from './iran-api-http.mjs';

const {Pool}=pg;
const host=process.env.HOST||'127.0.0.1';
const port=Number(process.env.PORT||3103);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PORT is invalid.');
const pool=new Pool({
  ...(process.env.DATABASE_URL?{connectionString:process.env.DATABASE_URL}:{}),
  max:Number(process.env.PGPOOL_MAX||20),
  idleTimeoutMillis:30000,
  connectionTimeoutMillis:10000,
  application_name:'mafiaman-iran-game-api'
});
const allowedOrigins=new Set(String(process.env.CORS_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean));

async function authenticate(req){
  const header=String(req.headers.authorization||'');
  const match=header.match(/^Bearer\s+([^\s]{20,512})$/i);
  if(!match)return null;
  const tokenHash=createHash('sha256').update(match[1]).digest('hex');
  const {rows}=await pool.query(
    `SELECT s.user_id AS "userId"
     FROM mafiaman.auth_sessions s
     JOIN mafiaman.users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.revoked_at IS NULL
       AND s.expires_at>now() AND u.is_active=true
     LIMIT 1`,
    [tokenHash]
  );
  if(!rows[0])return null;
  await pool.query(
    'UPDATE mafiaman.auth_sessions SET last_seen_at=now() WHERE token_hash=$1 AND revoked_at IS NULL',
    [tokenHash]
  );
  return {userId:rows[0].userId,tokenHash};
}

const gameHandler=createIranApiHttpHandler({pool,authenticate});
function send(res,status,data){
  if(res.headersSent)return;
  res.writeHead(status,{
    'Content-Type':'application/json; charset=utf-8',
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer',
    'X-Frame-Options':'DENY'
  });
  res.end(JSON.stringify(data));
}
const server=http.createServer(async(req,res)=>{
  const origin=String(req.headers.origin||'');
  if(origin&&allowedOrigins.has(origin)){
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Headers','Authorization,Content-Type');
    res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
    res.setHeader('Access-Control-Max-Age','600');
  }
  if(req.method==='OPTIONS'){
    if(origin&&!allowedOrigins.has(origin)){send(res,403,{success:false,message:'مبدأ درخواست مجاز نیست.'});return;}
    res.writeHead(204);res.end();return;
  }
  if(req.method==='GET'&&new URL(req.url,'http://127.0.0.1').pathname==='/api/health'){
    try{
      await pool.query('SELECT 1');
      send(res,200,{success:true,service:'MAFIA MAN IRAN GAME API',database:'connected'});
    }catch(error){
      console.error('Game API health check failed:',error.message);
      send(res,503,{success:false,service:'MAFIA MAN IRAN GAME API',database:'unavailable'});
    }
    return;
  }
  try{
    if(await gameHandler(req,res))return;
    send(res,404,{success:false,message:'مسیر API پیدا نشد.'});
  }catch(error){
    console.error('Unhandled Iran API server error:',error);
    send(res,500,{success:false,message:'خطای داخلی سرور رخ داد.'});
  }
});
server.requestTimeout=15000;
server.headersTimeout=10000;
server.keepAliveTimeout=5000;
server.listen(port,host,()=>process.stdout.write('MAFIA MAN Iran Game API listening on '+host+':'+port+'\\n'));

async function shutdown(signal){
  process.stdout.write(signal+' received; shutting down game API.\\n');
  server.close(async()=>{
    try{await pool.end();process.exit(0);}
    catch(error){console.error('Pool shutdown failed:',error);process.exit(1);}
  });
  setTimeout(()=>process.exit(1),10000).unref();
}
process.on('SIGTERM',()=>shutdown('SIGTERM'));
process.on('SIGINT',()=>shutdown('SIGINT'));
