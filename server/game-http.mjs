'use strict';

import { createGameService } from './game-service.mjs';

const MAX_BODY_BYTES = 24 * 1024;

function sendJson(res,status,payload){
  if(res.headersSent) return;
  res.writeHead(status,{
    'Content-Type':'application/json; charset=utf-8',
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff'
  });
  res.end(JSON.stringify(payload));
}
async function readJson(req){
  let raw='';
  let size=0;
  for await (const chunk of req){
    size+=chunk.length;
    if(size>MAX_BODY_BYTES) throw Object.assign(new Error('حجم درخواست بیش از حد مجاز است.'),{status:413});
    raw+=chunk.toString('utf8');
  }
  if(!raw.trim()) return {};
  let value;
  try{value=JSON.parse(raw);}catch{throw Object.assign(new Error('بدنه درخواست JSON معتبر نیست.'),{status:400});}
  if(!value||typeof value!=='object'||Array.isArray(value)) throw Object.assign(new Error('بدنه درخواست باید یک شیء JSON باشد.'),{status:400});
  return value;
}

/**
 * Mount this handler before the API server's not-found fallback:
 * const gameHandler = createGameHttpHandler({ pool, authenticate });
 * if (await gameHandler(req, res)) return;
 *
 * authenticate(req) must validate the bearer token against PostgreSQL
 * auth_sessions and return { userId: '<trusted database user id>' }.
 * Never pass a user id taken from request JSON or query parameters.
 */
export function createGameHttpHandler({pool,authenticate,logger=console}={}){
  if(!pool||typeof authenticate!=='function') throw new TypeError('pool and authenticate(req) are required');
  const game=createGameService(pool);

  return async function handleGameHttp(req,res){
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname!=='/api/game'&&!url.pathname.startsWith('/api/game/')) return false;
    if(req.method!=='POST'){
      sendJson(res,405,{success:false,message:'متد درخواست پشتیبانی نمی‌شود.'});
      return true;
    }
    try{
      const body=await readJson(req);
      const auth=await authenticate(req,res);
      const userId=auth?.userId || auth?.user?.id || auth?.id;
      if(!userId){
        sendJson(res,401,{success:false,message:'ابتدا وارد حساب شو.'});
        return true;
      }
      const action=String(body.action||'').trim();
      if(!action){
        sendJson(res,400,{success:false,message:'action الزامی است.'});
        return true;
      }
      const result=await game.dispatch(String(userId),action,body);
      sendJson(res,200,{success:true,...result});
      return true;
    }catch(error){
      const status=Number.isInteger(error?.status)?error.status:500;
      if(status>=500) logger.error?.('MAFIA MAN game API error:',error);
      sendJson(res,status,{
        success:false,
        message:status>=500?'خطای داخلی سرور بازی رخ داد.':String(error?.message||'درخواست نامعتبر است.'),
        ...(Number.isInteger(error?.remainingSeconds)?{remainingSeconds:error.remainingSeconds}:{})
      });
      return true;
    }
  };
}
