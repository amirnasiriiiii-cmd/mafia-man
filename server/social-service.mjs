'use strict';

import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';

const bad=(message,status=400)=>Object.assign(new Error(message),{status});
const hash=s=>createHash('sha256').update(String(s)).digest('hex');
const clean=(v,n=300)=>String(v??'').trim().slice(0,n);
async function tx(pool,fn){
  const c=await pool.connect();
  try{await c.query('BEGIN');const out=await fn(c);await c.query('COMMIT');return out;}
  catch(e){try{await c.query('ROLLBACK')}catch{}throw e;}
  finally{c.release();}
}
async function walletForUpdate(c,userId){
  const {rows}=await c.query('SELECT user_id,balance FROM mafiaman.wallets WHERE user_id=$1 FOR UPDATE',[userId]);
  if(!rows[0]) throw bad('کیف پول این حساب پیدا نشد.',409);
  return {...rows[0],balance:Number(rows[0].balance)};
}
async function auditWallet(c,{userId,operation,amount,before,after,referenceId,actorId=userId}){
  await c.query(
    `INSERT INTO mafiaman.game_wallet_audit(user_id,operation,amount,balance_before,balance_after,reference_id,actor_id)
     VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(user_id,reference_id) DO NOTHING`,
    [userId,operation,amount,before,after,referenceId,actorId]
  );
}
async function walletTransaction(c,data){
  await c.query(
    `INSERT INTO mafiaman.game_wallet_transactions
     (user_id,transaction_type,amount,balance_before,balance_after,item_id,item_name,quantity,target_user_id,description,reference_id,status)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'completed')
     ON CONFLICT(reference_id) DO NOTHING`,
    [data.userId,data.type,data.amount,data.before,data.after,data.itemId||null,data.itemName||'',data.quantity||1,data.targetUserId||null,data.description||'',data.referenceId]
  );
}
async function addActivity(c,userId,type,title,payload,referenceId){
  await c.query(
    `INSERT INTO mafiaman.game_activity_events(user_id,event_type,title,payload,reference_id)
     VALUES($1,$2,$3,$4::jsonb,$5) ON CONFLICT(user_id,event_type,reference_id) DO NOTHING`,
    [userId,type,title,JSON.stringify(payload||{}),referenceId]
  );
}
async function roomMember(c,roomcode,userId){
  const {rows}=await c.query(
    'SELECT * FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',
    [roomcode,userId]
  );
  return rows[0]||null;
}
async function roomForUpdate(c,roomcode){
  const {rows}=await c.query('SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE',[roomcode]);
  if(!rows[0]) throw bad('اتاق پیدا نشد.',404);
  return rows[0];
}

export function createSocialService(pool,{clock=()=>new Date(),voiceAdmin=null}={}){
  if(!pool||typeof pool.connect!=='function') throw new TypeError('PostgreSQL pool is required');

  let livekitAdmin=voiceAdmin;
  function getLivekitAdmin(){
    if(livekitAdmin)return livekitAdmin;
    const key=process.env.LIVEKIT_API_KEY,secret=process.env.LIVEKIT_API_SECRET,url=process.env.LIVEKIT_URL;
    if(!key||!secret||!url)return null;
    livekitAdmin=new RoomServiceClient(url,key,secret);
    return livekitAdmin;
  }
  async function revokeRoomVoice(roomcode){
    const admin=getLivekitAdmin();
    if(!admin)return {success:false,skipped:true,removed:0};
    try{
      const participants=await admin.listParticipants(roomcode);
      const results=await Promise.allSettled((participants||[]).map(p=>admin.removeParticipant(roomcode,p.identity)));
      const removed=results.filter(r=>r.status==='fulfilled').length;
      return {success:results.every(r=>r.status==='fulfilled'),removed};
    }catch(error){
      return {success:false,removed:0,message:error?.message||'LiveKit room revocation failed'};
    }
  }
  async function revokeVoiceParticipant(roomcode,userId){
    const admin=getLivekitAdmin();
    if(!admin)return {success:false,skipped:true};
    try{
      await admin.removeParticipant(roomcode,String(userId));
      return {success:true};
    }catch(error){
      return {success:false,message:error?.message||'LiveKit participant revocation failed'};
    }
  }

  async function getStoreData(userId){
    const [wallet,items,inventory]=await Promise.all([
      pool.query('SELECT balance FROM mafiaman.wallets WHERE user_id=$1',[userId]),
      pool.query('SELECT id,id AS "$id",name,description,category,price,-1::int AS stock,image_ref AS "imageUrl",is_active AS "isActive",metadata FROM mafiaman.game_store_items WHERE is_active=true ORDER BY category,price'),
      pool.query('SELECT user_id AS "userId",item_id AS "itemId",quantity,is_equipped AS "isEquipped",acquired_at AS "acquiredAt" FROM mafiaman.game_store_inventory WHERE user_id=$1 ORDER BY acquired_at DESC',[userId])
    ]);
    if(!wallet.rows[0]) throw bad('کیف پول این حساب پیدا نشد.',409);
    return {success:true,wallet:{balance:Number(wallet.rows[0].balance)},items:items.rows,inventory:inventory.rows};
  }

  async function buyStoreItem(userId,b){
    const itemId=clean(b.itemId,100),quantity=Number(b.quantity??1),requestId=clean(b.requestId,100);
    if(!itemId||!Number.isInteger(quantity)||quantity<1||quantity>99) throw bad('شناسه کالا یا تعداد معتبر نیست.');
    if(!/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) throw bad('برای خرید، شناسه یکتای درخواست معتبر لازم است.');
    const referenceId='purchase:'+userId+':'+requestId;
    return tx(pool,async c=>{
      const wallet=await walletForUpdate(c,userId);
      const prior=await c.query('SELECT id FROM mafiaman.game_wallet_transactions WHERE reference_id=$1',[referenceId]);
      if(prior.rows.length) return {success:true,duplicate:true,message:'این خرید قبلاً ثبت شده است.',balance:wallet.balance};
      const {rows:items}=await c.query('SELECT * FROM mafiaman.game_store_items WHERE id=$1 AND is_active=true FOR UPDATE',[itemId]);
      if(!items[0]) throw bad('این کالا در فروشگاه موجود نیست.',404);
      const item=items[0],cost=Number(item.price)*quantity;
      if(!Number.isSafeInteger(cost)||cost<0) throw bad('قیمت کالا معتبر نیست.',500);
      if(wallet.balance<cost) throw bad('موجودی سکه برای خرید کافی نیست.',409);
      const after=wallet.balance-cost;
      await c.query('UPDATE mafiaman.wallets SET balance=$2 WHERE user_id=$1',[userId,after]);
      await c.query(
        `INSERT INTO mafiaman.game_store_inventory(user_id,item_id,quantity,is_equipped)
         VALUES($1,$2,$3,false)
         ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=mafiaman.game_store_inventory.quantity+EXCLUDED.quantity,updated_at=now()`,
        [userId,itemId,quantity]
      );
      await walletTransaction(c,{userId,type:'purchase',amount:-cost,before:wallet.balance,after,itemId,itemName:item.name,quantity,description:'خرید از فروشگاه',referenceId});
      await auditWallet(c,{userId,operation:'purchase',amount:-cost,before:wallet.balance,after,referenceId});
      return {success:true,itemName:item.name,quantity,balance:after};
    });
  }

  async function equipStoreItem(userId,b){
    const itemId=clean(b.itemId,100);
    return tx(pool,async c=>{
      const {rows}=await c.query(
        `SELECT i.quantity,s.category FROM mafiaman.game_store_inventory i
         JOIN mafiaman.game_store_items s ON s.id=i.item_id
         WHERE i.user_id=$1 AND i.item_id=$2 FOR UPDATE`,[userId,itemId]
      );
      if(!rows[0]||Number(rows[0].quantity)<1) throw bad('این کالا در موجودی شما نیست.',404);
      await c.query(
        `UPDATE mafiaman.game_store_inventory i SET is_equipped=false,updated_at=now()
         FROM mafiaman.game_store_items s
         WHERE i.user_id=$1 AND i.item_id=s.id AND s.category=$2`,
        [userId,rows[0].category]
      );
      await c.query('UPDATE mafiaman.game_store_inventory SET is_equipped=true,updated_at=now() WHERE user_id=$1 AND item_id=$2',[userId,itemId]);
      return {success:true,message:'کالا با موفقیت فعال شد.'};
    });
  }

  async function giftStoreItem(userId,b){
    const targetId=clean(b.targetUserId,100),itemId=clean(b.itemId,100),quantity=Number(b.quantity??1),requestId=clean(b.requestId,100);
    if(!targetId||targetId===userId) throw bad('گیرنده هدیه معتبر نیست.');
    if(!Number.isInteger(quantity)||quantity<1||quantity>99) throw bad('تعداد هدیه معتبر نیست.');
    if(!/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) throw bad('برای هدیه، شناسه یکتای درخواست معتبر لازم است.');
    const referenceId='gift:'+userId+':'+requestId;
    return tx(pool,async c=>{
      const {rows:source}=await c.query(
        'SELECT quantity FROM mafiaman.game_store_inventory WHERE user_id=$1 AND item_id=$2 FOR UPDATE',[userId,itemId]
      );
      const prior=await c.query('SELECT id FROM mafiaman.game_wallet_transactions WHERE reference_id=$1',[referenceId]);
      if(prior.rows.length) return {success:true,duplicate:true};
      const {rows:target}=await c.query('SELECT id FROM mafiaman.users WHERE id=$1 AND is_active=true',[targetId]);
      if(!target.length) throw bad('حساب گیرنده پیدا نشد.',404);
      if(!source[0]||Number(source[0].quantity)<quantity) throw bad('تعداد کالای موجود برای هدیه کافی نیست.',409);
      const {rows:item}=await c.query('SELECT name FROM mafiaman.game_store_items WHERE id=$1',[itemId]);
      if(!item[0]) throw bad('کالا پیدا نشد.',404);
      await c.query('UPDATE mafiaman.game_store_inventory SET quantity=quantity-$3,updated_at=now() WHERE user_id=$1 AND item_id=$2',[userId,itemId,quantity]);
      await c.query(
        `INSERT INTO mafiaman.game_store_inventory(user_id,item_id,quantity,is_equipped)
         VALUES($1,$2,$3,false) ON CONFLICT(user_id,item_id)
         DO UPDATE SET quantity=mafiaman.game_store_inventory.quantity+EXCLUDED.quantity,updated_at=now()`,
        [targetId,itemId,quantity]
      );
      await walletTransaction(c,{userId,type:'gift',amount:0,before:0,after:0,itemId,itemName:item[0].name,quantity,targetUserId:targetId,description:'ارسال هدیه به بازیکن',referenceId});
      return {success:true,itemName:item[0].name,quantity};
    });
  }

  async function getStoreTransactions(userId){
    const {rows}=await pool.query(
      `SELECT transaction_type AS "transactionType",amount,balance_before AS "balanceBefore",
       balance_after AS "balanceAfter",item_id AS "itemId",item_name AS "itemName",
       quantity,target_user_id AS "targetUserId",description,created_at AS "createdAt"
       FROM mafiaman.game_wallet_transactions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`,[userId]
    );
    return rows;
  }

  async function sendChat(userId,roomcode,rawContent){
    const content=clean(rawContent,1000);
    if(!content) throw bad('متن پیام خالی است.');
    return tx(pool,async c=>{
      const room=await roomForUpdate(c,roomcode);
      if(!['waiting','lobby'].includes(room.status)||!['lobby'].includes(room.current_phase)) throw bad('گفت‌وگوی متنی بازیکنان پس از شروع بازی غیرفعال است.',403);
      const player=await roomMember(c,roomcode,userId);
      if(room.host_id!==userId&&!player) throw bad('شما عضو این اتاق نیستید.',403);
      if(player&&(!player.is_alive||player.is_silenced)) throw bad('بازیکن حذف‌شده یا ساکت‌شده اجازه ارسال پیام ندارد.',403);
      const {rows:profile}=await c.query('SELECT username FROM mafiaman.profiles WHERE user_id=$1',[userId]);
      const name=clean(profile[0]?.username||'بازیکن',60);
      const {rows}=await c.query(
        `INSERT INTO mafiaman.game_messages(roomcode,user_id,display_name,message_type,content)
         VALUES($1,$2,$3,'chat',$4) RETURNING id,created_at`,
        [roomcode,userId,name,content]
      );
      return {success:true,messageId:rows[0].id};
    });
  }
  async function listChat(userId,roomcode){
    const room=await pool.query('SELECT host_id FROM mafiaman.game_rooms WHERE roomcode=$1',[roomcode]);
    if(!room.rows[0]) throw bad('اتاق پیدا نشد.',404);
    if(room.rows[0].host_id!==userId&&!await roomMember(pool,roomcode,userId)) throw bad('شما عضو این اتاق نیستید.',403);
    const {rows}=await pool.query(
      `SELECT id,user_id AS "userId",display_name AS "PlayerName",content,
       created_at AS "createdAt" FROM mafiaman.game_messages
       WHERE roomcode=$1 AND message_type='chat' ORDER BY created_at DESC LIMIT 100`,[roomcode]
    );
    return {success:true,messages:rows.reverse()};
  }
  async function getVoiceToken(userId,roomcode){
    return tx(pool,async c=>{
      const room=await roomForUpdate(c,roomcode);
      const player=await roomMember(c,roomcode,userId);
      if(room.host_id!==userId&&!player) throw bad('شما عضو این اتاق نیستید.',403);
      if(room.host_id!==userId&&player&&!player.is_alive) throw bad('بازیکن حذف‌شده اجازه ورود به صدا را ندارد.',403);
      const phase=String(room.current_phase||'lobby').toLowerCase();
      const lobby=['waiting','lobby'].includes(room.status)&&phase==='lobby';
      const discussion=room.status==='active'&&phase==='discussion'&&!room.is_paused&&room.current_speaker_id===userId;
      if(!lobby&&!discussion) throw bad('صدا فقط در لابی و برای گوینده فعلی مرحله بحث فعال است.',403);
      const key=process.env.LIVEKIT_API_KEY,secret=process.env.LIVEKIT_API_SECRET,serverUrl=process.env.LIVEKIT_URL;
      if(!key||!secret||!serverUrl) throw bad('تنظیمات سرویس گفت‌وگوی صوتی روی سرور کامل نیست.',503);
      const token=new AccessToken(key,secret,{identity:userId,ttl:discussion?'60s':'30s',name:player?.player_name||'MAFIA MAN'});
      token.addGrant({roomJoin:true,room:roomcode,canPublish:true,canSubscribe:true,canPublishData:true});
      return {success:true,token:await token.toJwt(),url:serverUrl,serverUrl,room:roomcode,expiresInSeconds:discussion?60:30};
    });
  }

  async function createChallenge(userId,roomcode,b){
    const targetId=clean(b.targetId,100),title=clean(b.title,100),description=clean(b.description,500);
    if(!title||!description||targetId===userId) throw bad('عنوان، متن یا هدف چالش معتبر نیست.');
    return tx(pool,async c=>{
      const room=await roomForUpdate(c,roomcode);
      if(room.status!=='active'||room.current_phase!=='discussion'||room.is_paused) throw bad('چالش فقط در مرحله بحث فعال امکان‌پذیر است.');
      if(room.current_speaker_id!==userId) throw bad('فقط گوینده فعلی اجازه ارسال چالش دارد.',403);
      if(room.host_id===userId||room.assistant_moderator_id===userId) throw bad('گرداننده اجازه ارسال چالش ندارد.',403);
      const sender=await roomMember(c,roomcode,userId),target=await roomMember(c,roomcode,targetId);
      if(!sender?.is_alive||!target?.is_alive) throw bad('هر دو بازیکن باید زنده و عضو همین اتاق باشند.');
      const {rows}=await c.query(
        'INSERT INTO mafiaman.game_challenges(roomcode,creator_id,target_id,title,description) VALUES($1,$2,$3,$4,$5) RETURNING id,status,created_at',
        [roomcode,userId,targetId,title,description]
      );
      return {success:true,challenge:rows[0]};
    });
  }
  async function listChallenges(userId,roomcode){
    const member=await pool.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,userId]);
    if(!member.rows.length) throw bad('شما عضو این اتاق نیستید.',403);
    const {rows}=await pool.query(
      `SELECT id,creator_id AS "creatorId",target_id AS "targetId",title,description,status,created_at AS "createdAt"
       FROM mafiaman.game_challenges WHERE roomcode=$1 ORDER BY created_at DESC LIMIT 100`,[roomcode]
    );
    return {success:true,challenges:rows};
  }
  async function respondChallenge(userId,roomcode,b){
    const id=clean(b.challengeId,100),decision=clean(b.decision,20);
    if(!['accepted','rejected'].includes(decision)) throw bad('پاسخ چالش معتبر نیست.');
    return tx(pool,async c=>{
      const {rows}=await c.query('SELECT * FROM mafiaman.game_challenges WHERE id=$1 AND roomcode=$2 FOR UPDATE',[id,roomcode]);
      const row=rows[0];
      if(!row||row.target_id!==userId||row.status!=='pending') throw bad('این چالش برای شما نیست یا قبلاً پاسخ داده شده است.',403);
      await c.query('UPDATE mafiaman.game_challenges SET status=$2,responded_at=now() WHERE id=$1',[id,decision]);
      return {success:true,status:decision};
    });
  }

  async function requestSpeak(userId,roomcode,targetId){
    return tx(pool,async c=>{
      const room=await roomForUpdate(c,roomcode);
      if(room.status!=='active'||room.current_phase!=='discussion'||room.is_paused) throw bad('درخواست صحبت فقط در مرحله گفت‌وگو امکان‌پذیر است.');
      if(room.current_speaker_id!==targetId||targetId===userId) throw bad('درخواست باید برای گوینده فعلی ارسال شود.');
      const requester=await roomMember(c,roomcode,userId),speaker=await roomMember(c,roomcode,targetId);
      if(!requester||!speaker||!requester.is_alive||!speaker.is_alive) throw bad('هر دو بازیکن باید زنده و عضو همین اتاق باشند.');
      const duplicate=await c.query("SELECT 1 FROM mafiaman.game_speech_requests WHERE roomcode=$1 AND requester_id=$2 AND target_id=$3 AND status='pending'",[roomcode,userId,targetId]);
      if(duplicate.rows.length) throw bad('درخواست شما قبلاً ارسال شده و هنوز در انتظار است.');
      const {rows}=await c.query(
        `INSERT INTO mafiaman.game_speech_requests(roomcode,requester_id,target_id)
         VALUES($1,$2,$3) RETURNING id,status,created_at`,[roomcode,userId,targetId]
      );
      return {success:true,request:rows[0]};
    });
  }
  async function respondSpeak(userId,roomcode,b){
    const id=clean(b.requestId,100),decision=clean(b.decision,20);
    if(!['accepted','rejected'].includes(decision)) throw bad('پاسخ درخواست صحبت معتبر نیست.');
    return tx(pool,async c=>{
      const room=await roomForUpdate(c,roomcode);
      if(room.current_phase!=='discussion'||room.is_paused) throw bad('مدیریت درخواست صحبت فقط در مرحله بحث فعال است.');
      if(room.current_speaker_id!==userId) throw bad('فقط گوینده فعلی می‌تواند درخواست‌ها را مدیریت کند.',403);
      const speaker=await roomMember(c,roomcode,userId);
      if(!speaker?.is_alive) throw bad('بازیکن حذف‌شده نمی‌تواند درخواست‌ها را مدیریت کند.',403);
      const {rows}=await c.query('SELECT * FROM mafiaman.game_speech_requests WHERE id=$1 AND roomcode=$2 FOR UPDATE',[id,roomcode]);
      if(!rows[0]||rows[0].status!=='pending'||rows[0].target_id!==userId) throw bad('این درخواست برای نوبت فعلی شما نیست.',404);
      const requester=await roomMember(c,roomcode,rows[0].requester_id);
      if(!requester?.is_alive) throw bad('درخواست‌دهنده دیگر بازیکن فعال نیست.');
      await c.query('UPDATE mafiaman.game_speech_requests SET status=$2,responded_by=$3,responded_at=now() WHERE id=$1',[id,decision,userId]);
      if(decision==='accepted'){
        await c.query('UPDATE mafiaman.game_rooms SET current_speaker_id=$2 WHERE roomcode=$1',[roomcode,rows[0].requester_id]);
        await c.query("UPDATE mafiaman.game_speech_requests SET status='rejected',responded_by=$2,responded_at=now() WHERE roomcode=$1 AND status='pending' AND target_id=$3 AND id<>$4",[roomcode,userId,userId,id]);
        const dateKey=clock().toISOString().slice(0,10);
        await addActivity(c,rows[0].requester_id,'speech','مشارکت در گفت‌وگو',{roomcode,dateKey},'speech:'+rows[0].requester_id+':'+dateKey);
      }
      return {success:true,decision};
    });
  }
  async function listSpeakRequests(userId,roomcode){
    const member=await pool.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,userId]);
    if(!member.rows.length) throw bad('شما عضو این اتاق نیستید.',403);
    const {rows}=await pool.query(
      `SELECT id,requester_id AS "requesterId",target_id AS "targetId",status,created_at AS "createdAt"
       FROM mafiaman.game_speech_requests WHERE roomcode=$1 AND target_id=(SELECT current_speaker_id FROM mafiaman.game_rooms WHERE roomcode=$1) AND status='pending' ORDER BY created_at`,[roomcode]
    );
    return {success:true,requests:rows};
  }
  async function skipSpeakRequests(userId,roomcode){
    return tx(pool,async c=>{
      const room=await roomForUpdate(c,roomcode);
      if(room.current_phase!=='discussion'||room.is_paused||room.current_speaker_id!==userId) throw bad('فقط گوینده فعلی در زمان فعال گفت‌وگو می‌تواند درخواست‌ها را رد کند.',403);
      const {rowCount}=await c.query(
        `UPDATE mafiaman.game_speech_requests SET status='skipped',responded_by=$2,responded_at=now()
         WHERE roomcode=$1 AND target_id=$3 AND status='pending'`,[roomcode,userId,userId]
      );
      return {success:true,skipped:rowCount};
    });
  }
  async function setSpeaker(userId,roomcode,targetId){
    throw bad('تعیین دستی گوینده غیرفعال است؛ فقط گوینده فعلی می‌تواند درخواست صحبت را انتخاب کند.',403);
  }
  async function reactToSpeech(userId,roomcode,reaction){
    reaction=clean(reaction,20);
    if(!['like','dislike','clap','laugh','heart'].includes(reaction)) throw bad('واکنش انتخاب‌شده معتبر نیست.');
    const member=await pool.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,userId]);
    if(!member.rows.length) throw bad('شما عضو این اتاق نیستید.',403);
    await pool.query(
      `INSERT INTO mafiaman.game_speech_reactions(roomcode,user_id,reaction)
       VALUES($1,$2,$3) ON CONFLICT(roomcode,user_id,reaction) DO NOTHING`,[roomcode,userId,reaction]
    );
    return {success:true};
  }
  async function listSpeechReactions(userId,roomcode){
    const {rows:member}=await pool.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,userId]);
    if(!member.length) throw bad('شما عضو این اتاق نیستید.',403);
    const {rows}=await pool.query(
      `SELECT reaction,count(*)::int AS count FROM mafiaman.game_speech_reactions
       WHERE roomcode=$1 GROUP BY reaction ORDER BY reaction`,[roomcode]
    );
    return {success:true,reactions:rows};
  }

  async function listFamilies(userId){
    const [families,mine]=await Promise.all([
      pool.query('SELECT id,name,tag,description,owner_id AS "ownerId",score FROM mafiaman.game_families ORDER BY score DESC LIMIT 50'),
      pool.query('SELECT family_id AS "familyId",role FROM mafiaman.game_family_members WHERE user_id=$1',[userId])
    ]);
    return {success:true,families:families.rows,myFamilies:mine.rows};
  }
  async function createFamily(userId,b){
    const name=clean(b.name,80),tag=clean(b.tag,5).toUpperCase(),description=clean(b.description,240);
    if(name.length<3||!/^[A-Z0-9]{2,5}$/.test(tag)) throw bad('نام یا نشان خانواده معتبر نیست.');
    return tx(pool,async c=>{
      const {rows:existing}=await c.query('SELECT 1 FROM mafiaman.game_family_members WHERE user_id=$1',[userId]);
      if(existing.length) throw bad('هر بازیکن فقط می‌تواند عضو یک خانواده باشد.');
      const inviteCode=randomBytes(4).toString('hex').toUpperCase();
      const {rows}=await c.query(
        `INSERT INTO mafiaman.game_families(name,tag,description,owner_id,invite_code)
         VALUES($1,$2,$3,$4,$5) RETURNING id,name,tag,invite_code AS "inviteCode",score`,
        [name,tag,description,userId,inviteCode]
      );
      await c.query(
        "INSERT INTO mafiaman.game_family_members(family_id,user_id,player_name,role) VALUES($1,$2,$3,'leader')",
        [rows[0].id,userId,clean(b.playerName||'رئیس خانواده',80)]
      );
      return {success:true,family:rows[0],inviteCode};
    });
  }
  async function joinFamily(userId,b){
    const code=clean(b.inviteCode,12).toUpperCase();
    return tx(pool,async c=>{
      const {rows:families}=await c.query('SELECT * FROM mafiaman.game_families WHERE invite_code=$1 FOR UPDATE',[code]);
      if(!families[0]) throw bad('کد دعوت معتبر نیست.',404);
      const family=families[0];
      const {rows:mine}=await c.query('SELECT 1 FROM mafiaman.game_family_members WHERE user_id=$1',[userId]);
      if(mine.length) throw bad('ابتدا باید از خانواده فعلی خارج شوی.');
      const {rows:members}=await c.query('SELECT count(*)::int AS count FROM mafiaman.game_family_members WHERE family_id=$1',[family.id]);
      if(members[0].count>=30) throw bad('ظرفیت خانواده تکمیل شده است.');
      await c.query("INSERT INTO mafiaman.game_family_members(family_id,user_id,player_name,role) VALUES($1,$2,$3,'member')",[family.id,userId,clean(b.playerName||'عضو خانواده',80)]);
      return {success:true,family:{id:family.id,name:family.name,tag:family.tag}};
    });
  }
  async function getFamilyDetails(userId,b){
    const id=clean(b.familyId,100);
    const member=await pool.query('SELECT role FROM mafiaman.game_family_members WHERE family_id=$1 AND user_id=$2',[id,userId]);
    if(!member.rows.length) throw bad('فقط اعضای خانواده می‌توانند جزئیات آن را ببینند.',403);
    const [family,members,alliances]=await Promise.all([
      pool.query('SELECT id,name,tag,description,owner_id AS "ownerId",score FROM mafiaman.game_families WHERE id=$1',[id]),
      pool.query('SELECT user_id AS "userId",player_name AS "playerName",role,joined_at AS "joinedAt" FROM mafiaman.game_family_members WHERE family_id=$1 ORDER BY joined_at',[id]),
      pool.query('SELECT id,family_id AS "familyId",target_family_id AS "targetFamilyId",status FROM mafiaman.game_family_alliances WHERE family_id=$1 OR target_family_id=$1',[id])
    ]);
    if(!family.rows[0]) throw bad('خانواده پیدا نشد.',404);
    return {success:true,family:family.rows[0],members:members.rows,alliances:alliances.rows};
  }
  async function requestFamilyAlliance(userId,b){
    const target=clean(b.targetFamilyId,100);
    return tx(pool,async c=>{
      const {rows:mine}=await c.query('SELECT family_id,role FROM mafiaman.game_family_members WHERE user_id=$1',[userId]);
      if(!mine[0]||mine[0].role!=='leader') throw bad('فقط رئیس خانواده می‌تواند درخواست اتحاد بدهد.');
      if(mine[0].family_id===target) throw bad('نمی‌توانی با خانواده خودت متحد شوی.');
      const {rows:targetFamily}=await c.query('SELECT 1 FROM mafiaman.game_families WHERE id=$1',[target]);
      if(!targetFamily.length) throw bad('خانواده مقصد پیدا نشد.',404);
      const {rows:existing}=await c.query(
        `SELECT 1 FROM mafiaman.game_family_alliances WHERE status IN ('pending','accepted')
         AND ((family_id=$1 AND target_family_id=$2) OR (family_id=$2 AND target_family_id=$1))`,
        [mine[0].family_id,target]
      );
      if(existing.length) throw bad('درخواست یا اتحاد بین این دو خانواده از قبل وجود دارد.');
      const {rows}=await c.query(
        'INSERT INTO mafiaman.game_family_alliances(family_id,target_family_id,created_by) VALUES($1,$2,$3) RETURNING id,status',
        [mine[0].family_id,target,userId]
      );
      return {success:true,alliance:rows[0]};
    });
  }
  async function respondFamilyAlliance(userId,b){
    const id=clean(b.allianceId,100),decision=clean(b.decision,20);
    if(!['accepted','rejected'].includes(decision)) throw bad('پاسخ اتحاد معتبر نیست.');
    return tx(pool,async c=>{
      const {rows}=await c.query('SELECT * FROM mafiaman.game_family_alliances WHERE id=$1 FOR UPDATE',[id]);
      const alliance=rows[0];
      if(!alliance||alliance.status!=='pending') throw bad('درخواست اتحاد فعال نیست.',404);
      const {rows:mine}=await c.query('SELECT role FROM mafiaman.game_family_members WHERE family_id=$1 AND user_id=$2',[alliance.target_family_id,userId]);
      if(!mine[0]||mine[0].role!=='leader') throw bad('فقط رئیس خانواده مقصد می‌تواند درخواست را پاسخ دهد.',403);
      await c.query('UPDATE mafiaman.game_family_alliances SET status=$2 WHERE id=$1',[id,decision]);
      return {success:true,status:decision};
    });
  }

  async function getMyProfile(userId){
    const [profile,wallet,moderator]=await Promise.all([
      pool.query(
        `SELECT user_id AS "userId",username,first_name AS "firstName",last_name AS "lastName",
         age,gender,avatar_ref AS "avatarRef",avatar_ref AS "avatarFileId",bio,level,xp,games_played AS "gamesPlayed",
         wins,losses FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1`,[userId]
      ),
      pool.query('SELECT balance FROM mafiaman.wallets WHERE user_id=$1',[userId]),
      pool.query('SELECT 1 FROM mafiaman.official_moderators WHERE user_id=$1 AND is_active=true LIMIT 1',[userId])
    ]);
    return {success:true,profile:profile.rows[0]||null,wallet:{balance:Number(wallet.rows[0]?.balance||0)},isOfficialModerator:moderator.rows.length>0};
  }

  async function saveMyProfile(userId,b){
    return tx(pool,async c=>{
      const {rows:currentRows}=await c.query('SELECT * FROM mafiaman.profiles WHERE user_id=$1 FOR UPDATE',[userId]);
      const current=currentRows[0]||{};
      const {rows:userRows}=await c.query('SELECT display_name FROM mafiaman.users WHERE id=$1 AND is_active=true',[userId]);
      if(!userRows[0]) throw bad('حساب کاربری فعال پیدا نشد.',404);
      const username=clean(b.username??current.username??userRows[0].display_name??'بازیکن',20).toLowerCase();
      if(!/^[a-z0-9_]{3,20}$/.test(username)) throw bad('نام کاربری باید ۳ تا ۲۰ کاراکتر و شامل حروف انگلیسی کوچک، عدد یا _ باشد.');
      const firstName=clean(b.firstName??current.first_name,60);
      const lastName=clean(b.lastName??current.last_name,60);
      if(firstName.length<2||lastName.length<2) throw bad('نام و نام خانوادگی باید حداقل دو نویسه باشند.');
      const ageValue=b.age===undefined?current.age:(b.age===null||b.age===''?null:Number(b.age));
      if(ageValue!==null&&(!Number.isInteger(ageValue)||ageValue<13||ageValue>100)) throw bad('سن باید عدد صحیح بین ۱۳ تا ۱۰۰ باشد.');
      const gender=clean(b.gender??current.gender,24).toLowerCase();
      if(gender&&!['male','female','prefer_not_to_say'].includes(gender)) throw bad('جنسیت انتخاب‌شده معتبر نیست.');
      const avatarRef=clean(b.avatarRef??b.avatarFileId??current.avatar_ref,120);
      const bio=clean(b.bio??current.bio,500);
      const {rows}=await c.query(
        `INSERT INTO mafiaman.profiles(user_id,username,first_name,last_name,age,gender,avatar_ref,bio)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT(user_id) DO UPDATE SET username=EXCLUDED.username,first_name=EXCLUDED.first_name,
         last_name=EXCLUDED.last_name,age=EXCLUDED.age,gender=EXCLUDED.gender,
         avatar_ref=EXCLUDED.avatar_ref,bio=EXCLUDED.bio
         RETURNING user_id AS "userId",username,first_name AS "firstName",last_name AS "lastName",
         age,gender,avatar_ref AS "avatarRef",avatar_ref AS "avatarFileId",bio,level,xp,games_played AS "gamesPlayed",wins,losses`,
        [userId,username,firstName,lastName,ageValue,gender||null,avatarRef||null,bio]
      );
      return {success:true,profile:rows[0]};
    });
  }

  async function checkOfficialModerator(userId){
    const {rows}=await pool.query('SELECT 1 FROM mafiaman.official_moderators WHERE user_id=$1 AND is_active=true LIMIT 1',[userId]);
    return {success:true,isOfficialModerator:rows.length>0,authorized:rows.length>0};
  }

  async function getProgressHub(userId){
    const [profiles,activities,tournaments,members,wallet,dailyProgress]=await Promise.all([
      pool.query('SELECT user_id AS "userId",username,level,xp,wins,losses,games_played AS "gamesPlayed" FROM mafiaman.profiles ORDER BY xp DESC,wins DESC LIMIT 100'),
      pool.query('SELECT event_type AS type,title,payload,created_at AS "createdAt" FROM mafiaman.game_activity_events WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50',[userId]),
      pool.query(`SELECT id,name,description,status,starts_at AS "startsAt",max_players AS "maxPlayers",created_at AS "createdAt" FROM mafiaman.game_tournaments WHERE status<>'cancelled' ORDER BY created_at DESC LIMIT 50`),
      pool.query('SELECT tournament_id AS "tournamentId" FROM mafiaman.game_tournament_members WHERE user_id=$1',[userId]),
      pool.query('SELECT balance FROM mafiaman.wallets WHERE user_id=$1',[userId]),
      pool.query('SELECT event_type AS type,count(*)::int AS count FROM mafiaman.game_activity_events WHERE user_id=$1 AND created_at::date=$2 GROUP BY event_type',[userId,clock().toISOString().slice(0,10)])
    ]);
    const sorted=profiles.rows;
    const my=sorted.findIndex(p=>p.userId===userId);
    const today=clock().toISOString().slice(0,10);
    const dailyCounts=Object.fromEntries(dailyProgress.rows.map(row=>[row.type,Number(row.count)]));
    return {
      success:true,myProfile:my<0?null:{...sorted[my],rank:my+1},
      leaderboard:sorted.slice(0,50).map((p,i)=>({...p,rank:i+1})),
      activities:activities.rows,
      tournaments:tournaments.rows,
      myTournamentIds:members.rows.map(m=>m.tournamentId),
      wallet:{balance:Number(wallet.rows[0]?.balance||0)},
      missions:[
        {id:'play1',title:'یک بازی کامل انجام بده',target:1,progress:Math.min(1,dailyCounts.game_result||0),reward:30},
        {id:'play3',title:'سه بازی در یک روز انجام بده',target:3,progress:Math.min(3,dailyCounts.game_result||0),reward:80},
        {id:'speech1',title:'در گفتگوی روز شرکت کن',target:1,progress:Math.min(1,dailyCounts.speech||0),reward:20}
      ]
    };
  }
  async function claimHubMission(userId,b){
    const missionId=clean(b.missionId,32),today=clock().toISOString().slice(0,10);
    const defs={play1:{reward:30,target:1,type:'game_result'},play3:{reward:80,target:3,type:'game_result'},speech1:{reward:20,target:1,type:'speech'}};
    const mission=defs[missionId];
    if(!mission) throw bad('مأموریت معتبر نیست.');
    const referenceId='mission:'+userId+':'+missionId+':'+today;
    return tx(pool,async c=>{
      const wallet=await walletForUpdate(c,userId);
      const prior=await c.query('SELECT id FROM mafiaman.game_mission_claims WHERE user_id=$1 AND mission_id=$2 AND date_key=$3 FOR UPDATE',[userId,missionId,today]);
      if(prior.rows.length) throw bad('پاداش این مأموریت امروز دریافت شده است.',409);
      const progress=await c.query(
        "SELECT count(*)::int AS count FROM mafiaman.game_activity_events WHERE user_id=$1 AND event_type=$2 AND created_at::date=$3",
        [userId,mission.type,today]
      );
      if(progress.rows[0].count<mission.target) throw bad('هنوز شرایط دریافت این پاداش کامل نشده است.');
      const after=wallet.balance+mission.reward;
      await c.query('UPDATE mafiaman.wallets SET balance=$2 WHERE user_id=$1',[userId,after]);
      await c.query('INSERT INTO mafiaman.game_mission_claims(user_id,mission_id,date_key,reward) VALUES($1,$2,$3,$4)',[userId,missionId,today,mission.reward]);
      await walletTransaction(c,{userId,type:'mission_reward',amount:mission.reward,before:wallet.balance,after,description:'پاداش مأموریت روزانه '+missionId,referenceId});
      await auditWallet(c,{userId,operation:'mission_reward',amount:mission.reward,before:wallet.balance,after,referenceId});
      return {success:true,reward:mission.reward,balance:after};
    });
  }

  async function recordGameResult(userId,b){
    const roomcode=clean(b.roomcode,20).toUpperCase();
    if(!roomcode) throw bad('کد اتاق الزامی است.');
    return tx(pool,async c=>{
      const room=await roomForUpdate(c,roomcode);
      if(room.status!=='finished'||room.current_phase!=='finished'||!room.winner) throw bad('نتیجه بازی هنوز در سرور نهایی نشده است.',409);
      const member=await roomMember(c,roomcode,userId);
      if(!member) throw bad('برای ثبت نتیجه باید عضو همان بازی بوده باشی.',403);
      const {rows:roles}=await c.query('SELECT role FROM mafiaman.game_player_roles WHERE roomcode=$1 AND user_id=$2',[roomcode,userId]);
      const role=roles[0]?.role;
      if(!role) throw bad('نقش بازیکن پیدا نشد.');
      const mafia=new Set(['godfather','mafia','negotiator','nato','hostage_taker','recruited_mafia']);
      const independent=new Set(['independent']);
      let alignment='';
      if(role==='nostradamus'){
        const {rows}=await c.query("SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='abilityHistory' AND voter_id=$2 AND vote_type='nostradamus_alignment'",[roomcode,userId]);
        alignment=rows[0]?.target_id||'';
      }
      const mafiaSide=mafia.has(role)||(role==='nostradamus'&&alignment==='mafia');
      const citizenSide=role==='nostradamus'?alignment==='citizens':!mafiaSide&&!independent.has(role);
      const won=(room.winner==='mafia'&&mafiaSide)||(room.winner==='citizens'&&citizenSide)||(room.winner==='independent'&&independent.has(role))||(room.winner==='jack'&&role==='jack');
      const reference='game:'+roomcode+':'+userId;
      const existed=await c.query("SELECT 1 FROM mafiaman.game_activity_events WHERE user_id=$1 AND event_type='game_result' AND reference_id=$2",[userId,reference]);
      if(existed.rows.length) return {success:true,duplicate:true,won};
      await addActivity(c,userId,'game_result','بازی '+roomcode,{roomcode,winner:room.winner,role,won},reference);
      const xp=won?50:20;
      await c.query(
        `UPDATE mafiaman.profiles SET games_played=COALESCE(games_played,0)+1,
         wins=COALESCE(wins,0)+$2,losses=COALESCE(losses,0)+$3,
         xp=COALESCE(xp,0)+$4,level=GREATEST(1,FLOOR((COALESCE(xp,0)+$4)/250)::int+1)
         WHERE user_id=$1`,
        [userId,won?1:0,won?0:1,xp]
      );
      const {rows:family}=await c.query('SELECT family_id FROM mafiaman.game_family_members WHERE user_id=$1',[userId]);
      if(family[0]) await c.query('UPDATE mafiaman.game_families SET score=score+$2 WHERE id=$1',[family[0].family_id,won?100:20]);
      return {success:true,won,message:'نتیجه معتبر بازی ثبت شد.'};
    });
  }

  async function createTournament(userId,b){
    const name=clean(b.name,80),description=clean(b.description,300),max=Number(b.maxPlayers||16);
    if(name.length<3||!Number.isInteger(max)||max<4||max>64) throw bad('نام یا ظرفیت مسابقه معتبر نیست.');
    return tx(pool,async c=>{
      const {rows}=await c.query(
        `INSERT INTO mafiaman.game_tournaments(owner_id,name,description,starts_at,max_players)
         VALUES($1,$2,$3,$4,$5) RETURNING id,name,status,max_players AS "maxPlayers"`,
        [userId,name,description,b.startsAt?new Date(b.startsAt):null,max]
      );
      const {rows:profile}=await c.query('SELECT username FROM mafiaman.profiles WHERE user_id=$1',[userId]);
      await c.query('INSERT INTO mafiaman.game_tournament_members(tournament_id,user_id,player_name) VALUES($1,$2,$3)',[rows[0].id,userId,clean(b.playerName||profile[0]?.username||'میزبان',80)]);
      return {success:true,tournament:rows[0]};
    });
  }
  async function joinTournament(userId,b){
    const id=clean(b.tournamentId,100);
    return tx(pool,async c=>{
      const {rows}=await c.query('SELECT * FROM mafiaman.game_tournaments WHERE id=$1 FOR UPDATE',[id]);
      const t=rows[0];
      if(!t||t.status!=='open') throw bad('این مسابقه در دسترس ثبت‌نام نیست.',404);
      const {rows:exists}=await c.query('SELECT 1 FROM mafiaman.game_tournament_members WHERE tournament_id=$1 AND user_id=$2',[id,userId]);
      if(exists.length) return {success:true,alreadyJoined:true};
      const {rows:count}=await c.query('SELECT count(*)::int AS count FROM mafiaman.game_tournament_members WHERE tournament_id=$1',[id]);
      if(count[0].count>=t.max_players) throw bad('ظرفیت مسابقه تکمیل شده است.');
      const {rows:profile}=await c.query('SELECT username FROM mafiaman.profiles WHERE user_id=$1',[userId]);
      await c.query('INSERT INTO mafiaman.game_tournament_members(tournament_id,user_id,player_name) VALUES($1,$2,$3)',[id,userId,clean(b.playerName||profile[0]?.username||'بازیکن',80)]);
      return {success:true};
    });
  }
  async function listTournamentMembers(userId,b){
    const id=clean(b.tournamentId,100);
    const [t,matches,members]=await Promise.all([
      pool.query('SELECT id,name,status,owner_id AS "ownerId",max_players AS "maxPlayers" FROM mafiaman.game_tournaments WHERE id=$1',[id]),
      pool.query('SELECT * FROM mafiaman.game_tournament_matches WHERE tournament_id=$1 ORDER BY round_number,match_number',[id]),
      pool.query('SELECT user_id AS "userId",player_name AS "playerName",joined_at AS "joinedAt" FROM mafiaman.game_tournament_members WHERE tournament_id=$1 ORDER BY joined_at',[id])
    ]);
    if(!t.rows[0]) throw bad('مسابقه پیدا نشد.',404);
    return {success:true,tournament:t.rows[0],members:members.rows,matches:matches.rows};
  }
  async function startTournament(userId,b){
    const id=clean(b.tournamentId,100);
    return tx(pool,async c=>{
      const {rows}=await c.query('SELECT * FROM mafiaman.game_tournaments WHERE id=$1 FOR UPDATE',[id]);
      const t=rows[0];
      if(!t||t.owner_id!==userId||t.status!=='open') throw bad('فقط سازنده مسابقه باز می‌تواند آن را آغاز کند.',403);
      const {rows:members}=await c.query('SELECT user_id,player_name FROM mafiaman.game_tournament_members WHERE tournament_id=$1 ORDER BY joined_at',[id]);
      if(members.length<4) throw bad('برای آغاز تورنمنت حداقل ۴ شرکت‌کننده لازم است.');
      const shuffled=[...members].sort(()=>Math.random()-.5);
      let match=1;
      while(shuffled.length){
        const a=shuffled.shift(),b=shuffled.shift(),bye=!b;
        await c.query(
          `INSERT INTO mafiaman.game_tournament_matches(tournament_id,round_number,match_number,player_a_id,player_a_name,player_b_id,player_b_name,winner_id,winner_name,status)
           VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id,match++,a.user_id,a.player_name,b?.user_id||null,b?.player_name||'',bye?a.user_id:null,bye?a.player_name:'',bye?'completed':'pending']
        );
      }
      await c.query("UPDATE mafiaman.game_tournaments SET status='in_progress' WHERE id=$1",[id]);
      return {success:true,message:'تورنمنت آغاز شد و دور اول قرعه‌کشی شد.'};
    });
  }
  async function reportTournamentMatch(userId,b){
    const id=clean(b.tournamentId,100),matchId=clean(b.matchId,100),winner=clean(b.winnerId,100);
    return tx(pool,async c=>{
      const {rows:tr}=await c.query('SELECT * FROM mafiaman.game_tournaments WHERE id=$1 FOR UPDATE',[id]);
      const t=tr[0];
      if(!t||t.owner_id!==userId||t.status!=='in_progress') throw bad('فقط برگزارکننده مسابقه در حال اجرا می‌تواند نتیجه را ثبت کند.',403);
      const {rows:mr}=await c.query('SELECT * FROM mafiaman.game_tournament_matches WHERE id=$1 AND tournament_id=$2 FOR UPDATE',[matchId,id]);
      const m=mr[0];
      if(!m||m.status!=='pending'||![m.player_a_id,m.player_b_id].includes(winner)) throw bad('مسابقه یا برنده معتبر نیست.');
      const winnerName=winner===m.player_a_id?m.player_a_name:m.player_b_name;
      await c.query("UPDATE mafiaman.game_tournament_matches SET winner_id=$2,winner_name=$3,status='completed' WHERE id=$1",[matchId,winner,winnerName]);
      const {rows:current}=await c.query('SELECT * FROM mafiaman.game_tournament_matches WHERE tournament_id=$1 AND round_number=$2 ORDER BY match_number',[id,m.round_number]);
      if(current.every(x=>x.status==='completed')){
        const winners=current.map(x=>({id:x.winner_id,name:x.winner_name})).filter(x=>x.id);
        if(winners.length===1) await c.query("UPDATE mafiaman.game_tournaments SET status='completed' WHERE id=$1",[id]);
        else{
          const nextRound=Number(m.round_number)+1;
          let nextMatch=1;
          while(winners.length){
            const a=winners.shift(),b=winners.shift(),bye=!b;
            await c.query(
              `INSERT INTO mafiaman.game_tournament_matches(tournament_id,round_number,match_number,player_a_id,player_a_name,player_b_id,player_b_name,winner_id,winner_name,status)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [id,nextRound,nextMatch++,a.id,a.name,b?.id||null,b?.name||'',bye?a.id:null,bye?a.name:'',bye?'completed':'pending']
            );
          }
        }
      }
      return {success:true,winnerId:winner,winnerName};
    });
  }

  async function listForumPosts(userId){
    const {rows}=await pool.query(
      `SELECT p.id,p.user_id AS "userId",pr.username,p.content,p.created_at AS "createdAt"
       FROM mafiaman.game_forum_posts p LEFT JOIN mafiaman.profiles pr ON pr.user_id=p.user_id
       WHERE p.status='published' ORDER BY p.created_at DESC LIMIT 100`
    );
    return {success:true,posts:rows};
  }
  async function createForumPost(userId,content){
    content=clean(content,2000);
    if(content.length<3) throw bad('متن پست کوتاه است.');
    const {rows}=await pool.query('INSERT INTO mafiaman.game_forum_posts(user_id,content) VALUES($1,$2) RETURNING id,content,created_at',[userId,content]);
    return {success:true,post:rows[0]};
  }

  async function dispatch(userId,action,body={}){
    if(!userId) throw bad('ابتدا وارد حساب شو.',401);
    const roomcode=clean(body.roomcode,20).toUpperCase();
    switch(action){
      case 'getStoreData': return getStoreData(userId);
      case 'buyStoreItem': return buyStoreItem(userId,body);
      case 'equipStoreItem': return equipStoreItem(userId,body);
      case 'giftStoreItem': return giftStoreItem(userId,body);
      case 'getStoreTransactions': return {success:true,transactions:await getStoreTransactions(userId)};
      case 'sendChat': return sendChat(userId,roomcode,body.content);
      case 'listChat': return listChat(userId,roomcode);
      case 'getVoiceToken': return getVoiceToken(userId,roomcode);
      case 'createChallenge': return createChallenge(userId,roomcode,body);
      case 'listChallenges': return listChallenges(userId,roomcode);
      case 'respondChallenge': return respondChallenge(userId,roomcode,body);
      case 'requestSpeak': return requestSpeak(userId,roomcode,clean(body.targetId,100));
      case 'respondSpeak': return respondSpeak(userId,roomcode,body);
      case 'listSpeakRequests': return listSpeakRequests(userId,roomcode);
      case 'skipSpeakRequests': return skipSpeakRequests(userId,roomcode);
      case 'setSpeaker': return setSpeaker(userId,roomcode,clean(body.targetId,100));
      case 'reactToSpeech': return reactToSpeech(userId,roomcode,body.reaction);
      case 'listSpeechReactions': return listSpeechReactions(userId,roomcode);
      case 'listFamilies': return listFamilies(userId);
      case 'createFamily': return createFamily(userId,body);
      case 'joinFamily': return joinFamily(userId,body);
      case 'getFamilyDetails': return getFamilyDetails(userId,body);
      case 'requestFamilyAlliance': return requestFamilyAlliance(userId,body);
      case 'respondFamilyAlliance': return respondFamilyAlliance(userId,body);
      case 'getMyProfile': return getMyProfile(userId);
      case 'saveMyProfile': return saveMyProfile(userId,body);
      case 'checkOfficialModerator': return checkOfficialModerator(userId);
      case 'adminDashboard': throw bad('پنل مدیریت فعلاً غیرفعال است.',403);
      case 'adminGrantModerator': throw bad('مدیریت گرداننده‌ها از پنل بسته است.',403);
      case 'adminRevokeModerator': throw bad('مدیریت گرداننده‌ها از پنل بسته است.',403);
      case 'getProgressHub': return getProgressHub(userId);
      case 'claimHubMission': return claimHubMission(userId,body);
      case 'recordHubEvent': return recordGameResult(userId,body);
      case 'createHubTournament': return createTournament(userId,body);
      case 'joinHubTournament': return joinTournament(userId,body);
      case 'listHubTournamentMembers': return listTournamentMembers(userId,body);
      case 'startHubTournament': return startTournament(userId,body);
      case 'reportHubTournamentMatch': return reportTournamentMatch(userId,body);
      case 'listForumPosts': return listForumPosts(userId);
      case 'createForumPost': return createForumPost(userId,body.content);
      default: throw bad('عملیات اجتماعی شناخته‌شده نیست.',404);
    }
  }
  return {dispatch,getStoreData,buyStoreItem,equipStoreItem,giftStoreItem,getStoreTransactions,
    sendChat,listChat,getVoiceToken,createChallenge,listChallenges,respondChallenge,requestSpeak,respondSpeak,listSpeakRequests,
    skipSpeakRequests,setSpeaker,reactToSpeech,listSpeechReactions,getMyProfile,saveMyProfile,checkOfficialModerator,listFamilies,createFamily,
    joinFamily,getFamilyDetails,requestFamilyAlliance,respondFamilyAlliance,getProgressHub,
    claimHubMission,recordGameResult,createTournament,joinTournament,listTournamentMembers,
    startTournament,reportTournamentMatch,listForumPosts,createForumPost,revokeRoomVoice,revokeVoiceParticipant};
}
