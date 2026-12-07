'use strict';

import { createGameService } from './game-service.mjs';
import { createSocialService } from './social-service.mjs';

const MAX_BODY_BYTES=24*1024;
const GAME_ACTIONS=new Set([
  'createRoom','createFriendlyRoom','createProfessionalRoom','listRooms','getPublicRooms','listLiveGames','getSpectatorSnapshot','verifyRoomAccess',
  'joinRoom','leaveRoom','setReady','updatePlayerDetails','closeExpiredWaitingRoom','discardUnjoinedRoom','ensureRoomPlayer',
  'setAssistantModerator','sendMessage','publishNarration','listNarration','getRoomSnapshot','spectate','getState','myRole','moderatorRoles',
  'startGame','nightAction','submitVote','submitFinalVote','listVotes','advancePhase','pauseGame'
]);
const send=(res,status,data)=>{
  if(res.headersSent)return;
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(data));
};
async function bodyJson(req){
  let raw='',size=0;
  for await(const chunk of req){
    size+=chunk.length;
    if(size>MAX_BODY_BYTES) throw Object.assign(new Error('حجم درخواست بیش از حد مجاز است.'),{status:413});
    raw+=chunk.toString('utf8');
  }
  if(!raw.trim())return{};
  let parsed;
  try{parsed=JSON.parse(raw)}catch{throw Object.assign(new Error('بدنه درخواست JSON معتبر نیست.'),{status:400});}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Object.assign(new Error('بدنه درخواست باید شیء JSON باشد.'),{status:400});
  return parsed;
}

/**
 * Mount before the API 404 fallback. authenticate(req,res) must validate
 * the bearer token against mafiaman.auth_sessions and return {userId}.
 * The body/query userId is never used for identity or authorization.
 */
export function createIranApiHttpHandler({pool,authenticate,logger=console,voiceAdmin=null}={}){
  if(!pool||typeof authenticate!=='function')throw new TypeError('pool and authenticate(req,res) are required');
  const game=createGameService(pool),social=createSocialService(pool,{voiceAdmin});
  return async function handleIranApi(req,res){
    const url=new URL(req.url,'http://127.0.0.1');
    const isGame=url.pathname==='/api/game'||url.pathname.startsWith('/api/game/');
    const isSocial=url.pathname==='/api/social'||url.pathname.startsWith('/api/social/');
    if(!isGame&&!isSocial)return false;
    if(req.method!=='POST'){send(res,405,{success:false,message:'متد درخواست پشتیبانی نمی‌شود.'});return true;}
    try{
      const body=await bodyJson(req);
      const auth=await authenticate(req,res);
      const userId=auth?.userId||auth?.user?.id||auth?.id;
      if(!userId){send(res,401,{success:false,message:'ابتدا وارد حساب شو.'});return true;}
      const action=String(body.action||'').trim();
      if(!action){send(res,400,{success:false,message:'action الزامی است.'});return true;}
      const result=(isGame||GAME_ACTIONS.has(action))
        ? await game.dispatch(String(userId),action,body)
        : await social.dispatch(String(userId),action,body);
      const roomcode=String(body.roomcode||'');
      const pauseValue=body.paused??body.isPaused;
      const pauseRequested=pauseValue===true||pauseValue===1||pauseValue==='1'||String(pauseValue).toLowerCase()==='true';
      const shouldRevokeRoomVoice=!!roomcode&&(
        action==='startGame'||
        (action==='advancePhase'&&result?.phase&&result.phase!=='discussion')||
        (action==='pauseGame'&&result?.isPaused===true)||
        (['discardUnjoinedRoom','closeExpiredWaitingRoom'].includes(action)&&result?.closed===true)
      );
      if(shouldRevokeRoomVoice){
        const revoked=await social.revokeRoomVoice(roomcode);
        if(!revoked.success&&!revoked.skipped)logger.warn?.('LiveKit room revocation incomplete:',roomcode,revoked.message||'');
      }
      if(action==='leaveRoom'&&roomcode){
        const revoked=await social.revokeVoiceParticipant(roomcode,String(userId));
        if(!revoked.success&&!revoked.skipped)logger.warn?.('LiveKit participant revocation incomplete:',roomcode,revoked.message||'');
      }
      send(res,200,{success:true,...result});
      return true;
    }catch(error){
      const status=Number.isInteger(error?.status)?error.status:500;
      if(status>=500)logger.error?.('MAFIA MAN Iran API error:',error);
      send(res,status,{
        success:false,
        message:status>=500?'خطای داخلی سرور رخ داد.':String(error?.message||'درخواست نامعتبر است.'),
        ...(Number.isInteger(error?.remainingSeconds)?{remainingSeconds:error.remainingSeconds}:{})
      });
      return true;
    }
  };
}
