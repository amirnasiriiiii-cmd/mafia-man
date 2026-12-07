'use strict';

import { randomBytes, createHash, pbkdf2Sync, timingSafeEqual } from 'node:crypto';
import {
  MAFIA_ROLES, KNOWN_ROLES, assignRoles, countVotes, determineWinner,
  resolveNight, transitionPhase, finalVoteThreshold
} from './game-domain.mjs';

const PHASE_SECONDS = Object.freeze({ night: 60, discussion: 60, voting: 60, defense: 60, finalVoting: 60 });
const idHash = value => createHash('sha256').update(String(value)).digest('hex');
const nowIso = date => new Date(date).toISOString();
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

async function inTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    client.release();
  }
}
async function roomForUpdate(client, roomcode) {
  const { rows } = await client.query(
    'SELECT * FROM mafiaman.game_rooms WHERE roomcode=$1 FOR UPDATE',
    [roomcode]
  );
  if (!rows[0]) throw fail('اتاق پیدا نشد.', 404);
  return rows[0];
}
async function roomPlayers(client, roomcode) {
  const { rows } = await client.query(
    'SELECT * FROM mafiaman.game_room_players WHERE roomcode=$1 ORDER BY joined_at,user_id',
    [roomcode]
  );
  return rows;
}
async function roomRoles(client, roomcode) {
  const { rows } = await client.query(
    'SELECT user_id AS "userId",role,is_revealed AS "isRevealed" FROM mafiaman.game_player_roles WHERE roomcode=$1',
    [roomcode]
  );
  return rows;
}
function phaseRound(room) {
  return room.phase_started_at ? nowIso(room.phase_started_at) : 'lobby';
}
function makeRoomCode(type) {
  const prefix = ({ private: 'R', invite: 'I', friendly: 'F', professional: 'P' })[type];
  return prefix + '-' + randomBytes(3).toString('hex').toUpperCase();
}
async function insertVote(client, { roomcode, voterId, targetId, phase, roundKey, voteType, payload = {} }) {
  const idem = idHash([roomcode, phase, roundKey, voterId, voteType].join(':'));
  const { rows } = await client.query(
    `INSERT INTO mafiaman.game_votes
      (roomcode,voter_id,target_id,phase,round_key,vote_type,idempotency_key,payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
     ON CONFLICT (roomcode,idempotency_key)
     DO UPDATE SET target_id=EXCLUDED.target_id,payload=EXCLUDED.payload,created_at=now()
     RETURNING id`,
    [roomcode,voterId,targetId,phase,roundKey,voteType,idem,JSON.stringify(payload)]
  );
  return rows[0];
}
async function addEvent(client, roomcode, actorId, eventType, payload = {}) {
  await client.query(
    'INSERT INTO mafiaman.game_events(roomcode,actor_id,event_type,payload) VALUES($1,$2,$3,$4::jsonb)',
    [roomcode,actorId || null,eventType,JSON.stringify(payload)]
  );
}
async function getHistory(client, roomcode) {
  const { rows } = await client.query(
    `SELECT voter_id AS "voterId",target_id AS "targetId",vote_type AS "voteType",round_key AS "roundKey",created_at
     FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='abilityHistory' ORDER BY created_at,id`,
    [roomcode]
  );
  return rows;
}
async function getRoundVotes(client, room) {
  const { rows } = await client.query(
    `SELECT voter_id AS "voterId",target_id AS "targetId",vote_type AS "voteType",phase,round_key AS "roundKey",created_at
     FROM mafiaman.game_votes WHERE roomcode=$1 AND round_key=$2 AND phase <> 'abilityHistory'`,
    [room.roomcode,phaseRound(room)]
  );
  return rows;
}
function roleOf(roles, userId) { return roles.find(r => r.userId === userId)?.role || ''; }
function isAlive(players, userId) { return players.some(p => p.user_id === userId && p.is_alive); }
function publicPlayer(p) {
  return {
    userId:p.user_id, playerName:p.player_name, avatarRef:p.avatar_ref,
    isReady:p.is_ready, isAlive:p.is_alive, isSilenced:p.is_silenced,
    canVote:p.can_vote, isModerator:p.is_moderator
  };
}
async function assertRoomAccess(client, room, userId) {
  const { rows } = await client.query(
    'SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',
    [room.roomcode,userId]
  );
  if (room.host_id !== userId && !rows.length) throw fail('شما عضو این اتاق نیستید.',403);
}

export function createGameService(pool, { clock = () => new Date() } = {}) {
  if (!pool || typeof pool.connect !== 'function') throw new TypeError('PostgreSQL pool is required.');

  async function createRoom(userId, input = {}) {
    const type = String(input.roomType || 'friendly').toLowerCase();
    if (!['private','invite','friendly','professional'].includes(type)) throw fail('نوع اتاق معتبر نیست.');
    const scenario = String(input.scenario || 'classic').toLowerCase();
    const maxPlayers = Math.trunc(Math.max(4,Math.min(12,Number(input.maxPlayers) || 12)));
    return inTransaction(pool, async client => {
      const { rows: profileRows } = await client.query(
        'SELECT level FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1',[userId]
      );
      const level = Number(profileRows[0]?.level || 0);
      if (type === 'friendly' && level < 1) throw fail('برای ساخت اتاق دوستانه حداقل سطح ۱ لازم است.',403);
      if (type === 'professional') {
        const { rows: mods } = await client.query(
          'SELECT 1 FROM mafiaman.official_moderators WHERE user_id=$1 AND is_active=true LIMIT 1',[userId]
        );
        if (!mods.length || level < 3) throw fail('اتاق حرفه‌ای فقط برای گرداننده رسمی سطح ۳ به بالا مجاز است.',403);
      }
      let roomcode = '';
      for (let attempt=0;attempt<8;attempt++) {
        const candidate = makeRoomCode(type);
        const { rows } = await client.query('SELECT 1 FROM mafiaman.game_rooms WHERE roomcode=$1',[candidate]);
        if (!rows.length) { roomcode=candidate; break; }
      }
      if (!roomcode) throw fail('ساخت کد اتاق ممکن نشد؛ دوباره تلاش کن.',503);
      const settings={privacy:type==='private'?'private':'public',allowSpectators:true,autoCloseMinutes:30};
      if(salt){settings.passwordSalt=salt.toString('hex');settings.passwordHash=passwordHash;}
      const { rows } = await client.query(
        `INSERT INTO mafiaman.game_rooms(roomcode,host_id,status,room_type,scenario,max_players,settings)
         VALUES($1,$2,'waiting',$3,$4,$5,$6::jsonb) RETURNING *`,
        [roomcode,userId,type,scenario,maxPlayers,JSON.stringify(settings)]
      );
      await addEvent(client,roomcode,userId,'room_created',{roomType:type,scenario});
      const created=rows[0];
      return { room:{roomcode:created.roomcode,status:created.status,roomType:created.room_type,scenario:created.scenario,maxPlayers:created.max_players,hostId:created.host_id} };
    });
  }

  async function listRooms(userId, type = 'friendly') {
    await pool.query("UPDATE mafiaman.game_rooms SET status='closed' WHERE status IN ('waiting','lobby') AND created_at < now() - interval '30 minutes'");
    if(['private','invite'].includes(type)) return {rooms:[]};
    const { rows } = await pool.query(
      `SELECT r.roomcode,r.host_id AS "hostId",r.room_type AS "roomType",r.scenario,
              r.max_players AS "maxPlayers",r.status,
              count(p.user_id)::int AS "playerCount"
       FROM mafiaman.game_rooms r
       LEFT JOIN mafiaman.game_room_players p ON p.roomcode=r.roomcode
       WHERE r.status IN ('waiting','lobby') AND r.room_type=$1
       GROUP BY r.roomcode ORDER BY r.created_at DESC LIMIT 100`,
      [type]
    );
    return { rooms:rows };
  }

  async function joinRoom(userId, roomcode, input = {}) {
    return inTransaction(pool, async client => {
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id===userId) throw fail('میزبان از قبل به اتاق دسترسی دارد.',409);
      if (!['waiting','lobby'].includes(room.status)) throw fail('این اتاق دیگر امکان ورود ندارد.',409);
      const settings=room.settings||{};
      if(room.room_type==='private'){
        const supplied=String(input.password||'');
        if(!supplied||!settings.passwordSalt||!settings.passwordHash) throw fail('رمز اتاق خصوصی را وارد کن.',403);
        const actual=pbkdf2Sync(supplied,Buffer.from(settings.passwordSalt,'hex'),150000,32,'sha256');
        const expected=Buffer.from(settings.passwordHash,'hex');
        if(actual.length!==expected.length||!timingSafeEqual(actual,expected)) throw fail('رمز اتاق خصوصی اشتباه است.',403);
      }
      const players=await roomPlayers(client,roomcode);
      if (players.some(p=>p.user_id===userId)) return { success:true,alreadyJoined:true };
      if (players.length>=room.max_players) throw fail('ظرفیت اتاق تکمیل است.',409);
      const { rows: profiles } = await client.query(
        'SELECT username,avatar_ref FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1',[userId]
      );
      const profile=profiles[0] || {};
      const name=String(input.playerName || profile.username || 'بازیکن').trim().slice(0,40);
      await client.query(
        `INSERT INTO mafiaman.game_room_players(roomcode,user_id,player_name,avatar_ref)
         VALUES($1,$2,$3,$4)`,
        [roomcode,userId,name,profile.avatar_ref || null]
      );
      await addEvent(client,roomcode,userId,'player_joined',{playerName:name});
      return { success:true };
    });
  }

  async function leaveRoom(userId, roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if (room.host_id===userId) throw fail('میزبان باید اتاق را ببندد یا میزبان را منتقل کند.',409);
      if (room.status==='active') throw fail('در زمان بازی امکان خروج عادی وجود ندارد.',409);
      const result=await client.query(
        'DELETE FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,userId]
      );
      if (!result.rowCount) throw fail('عضویت اتاق پیدا نشد.',404);
      await addEvent(client,roomcode,userId,'player_left');
      return {success:true};
    });
  }

  async function setReady(userId,roomcode,ready) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if (!['waiting','lobby'].includes(room.status)) throw fail('بازی شروع شده است.',409);
      const result=await client.query(
        'UPDATE mafiaman.game_room_players SET is_ready=$3 WHERE roomcode=$1 AND user_id=$2',
        [roomcode,userId,(ready===true||ready===1||ready==='1'||String(ready).toLowerCase()==='true')]
      );
      if (!result.rowCount) throw fail('بازیکن عضو این اتاق نیست.',403);
      await addEvent(client,roomcode,userId,'player_ready',{ready:!!ready});
      return {success:true,isReady:(ready===true||ready===1||ready==='1'||String(ready).toLowerCase()==='true')};
    });
  }

  async function spectate(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      const settings=room.settings||{};
      if(settings.allowSpectators!==true) throw fail('تماشای این اتاق فعال نیست.',403);
      if(['private','invite'].includes(room.room_type)) throw fail('اتاق خصوصی یا دعوتی برای تماشای عمومی قابل دسترسی نیست.',403);
      const players=await roomPlayers(client,roomcode);
      const {rows:events}=await client.query(
        `SELECT event_type AS "eventType",payload,created_at AS "createdAt"
         FROM mafiaman.game_events WHERE roomcode=$1 ORDER BY id DESC LIMIT 30`,[roomcode]
      );
      return {
        room:{roomcode:room.roomcode,status:room.status,scenario:room.scenario,
          currentphase:room.current_phase,isPaused:room.is_paused,
          phaseDuration:room.phase_duration,phaseStartedAt:room.phase_started_at,
          winner:room.winner},
        players:players.map(publicPlayer),
        events:events.reverse()
      };
    });
  }

  async function getState(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      const players=await roomPlayers(client,roomcode);
      const roles=await roomRoles(client,roomcode);
      const myRole=roleOf(roles,userId);
      const history=await getHistory(client,roomcode);
      const messages=await client.query(
        `SELECT id,user_id AS "userId",display_name AS "displayName",message_type AS "messageType",
                content,target_user_id AS "targetUserId",created_at AS "createdAt"
         FROM mafiaman.game_messages WHERE roomcode=$1 ORDER BY created_at DESC LIMIT 100`,
        [roomcode]
      );
      const defense=await client.query(
        `SELECT target_id FROM mafiaman.game_votes
         WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target'
         ORDER BY created_at DESC LIMIT 1`,[roomcode]
      );
      const ownHistory=history.filter(h=>h.voterId===userId);
      return {
        room:{
          roomcode:room.roomcode,status:room.status,roomType:room.room_type,
          scenario:room.scenario,currentphase:room.current_phase,
          currentSpeakerId:room.current_speaker_id || '',
          assistantModeratorId:room.assistant_moderator_id || '',
          isPaused:room.is_paused,phaseDuration:room.phase_duration,
          phaseStartedAt:room.phase_started_at,winner:room.winner,
          defenseTargetId:defense.rows[0]?.target_id || null
        },
        players:players.map(publicPlayer),
        myRole:myRole || null,
        roleRevealed:!!roles.find(r=>r.userId===userId)?.isRevealed,
        nostradamus:myRole==='nostradamus'?{
          checks:ownHistory.filter(h=>String(h.voteType).startsWith('nostradamus_check_'))
            .map(h=>({targetId:h.targetId,result:String(h.voteType).endsWith('_mafia')?'mafia':'citizens'})),
          alignment:ownHistory.find(h=>h.voteType==='nostradamus_alignment')?.targetId || ''
        }:null,
        messages:messages.rows.reverse()
      };
    });
  }

  async function updatePlayerDetails(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id===userId) throw fail('گرداننده صندلی بازیکن ندارد.');
      const current=await roomMember(client,roomcode,userId);
      if(!current) throw fail('شما عضو این اتاق نیستید.',403);
      const updates=[],values=[];
      if(typeof input.playerName==='string'){
        const name=input.playerName.trim().slice(0,50);
        if(!name) throw fail('نام بازیکن معتبر نیست.');
        values.push(name);updates.push('player_name=
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی می‌تواند کمک‌گرداننده تعیین کند.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('تغییر کمک‌گرداننده پس از شروع بازی مجاز نیست.',409);
      const target=String(targetUserId||'').trim();
      if(target){
        const {rows}=await client.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,target]);
        if(!rows.length) throw fail('کمک‌گرداننده باید عضو همین اتاق باشد.');
      }
      await client.query('UPDATE mafiaman.game_rooms SET assistant_moderator_id=$2 WHERE roomcode=$1',[roomcode,target||null]);
      await addEvent(client,roomcode,userId,'assistant_moderator_changed',{targetUserId:target||null});
      return {success:true,assistantModeratorId:target||null};
    });
  }

  async function sendMessage(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(!['waiting','lobby'].includes(room.status)) throw fail('گفت‌وگوی متنی بازیکنان پس از شروع بازی غیرفعال است.',403);
      const content=String(input.content||'').trim();
      if(!content||content.length>500) throw fail('متن پیام باید بین ۱ تا ۵۰۰ نویسه باشد.');
      const {rows:profile}=await client.query('SELECT username FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1',[userId]);
      const name=String(profile[0]?.username||'بازیکن').slice(0,40);
      const {rows}=await client.query(
        `INSERT INTO mafiaman.game_messages(roomcode,user_id,display_name,message_type,content)
         VALUES($1,$2,$3,'chat',$4) RETURNING id,created_at`,
        [roomcode,userId,name,content]
      );
      return {success:true,message:{id:rows[0].id,userId,displayName:name,messageType:'chat',content,createdAt:rows[0].created_at}};
    });
  }

  async function startGame(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی اجازه شروع بازی دارد.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('بازی قبلاً شروع شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(players.length<4 || players.length>12) throw fail('تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.');
      const ready=players.filter(p=>p.is_ready);
      if(ready.length!==players.length) throw fail(`همه بازیکنان باید آماده باشند. آماده: ${ready.length} از ${players.length}`);
      const assignments=assignRoles(players.map(p=>({userId:p.user_id})),room.scenario);
      await client.query('DELETE FROM mafiaman.game_player_roles WHERE roomcode=$1',[roomcode]);
      for(const a of assignments) await client.query(
        'INSERT INTO mafiaman.game_player_roles(roomcode,user_id,role,is_revealed) VALUES($1,$2,$3,false)',
        [roomcode,a.userId,a.role]
      );
      await client.query(
        `UPDATE mafiaman.game_room_players SET is_alive=true,is_silenced=false,can_vote=true,is_ready=true
         WHERE roomcode=$1`,[roomcode]
      );
      await client.query('DELETE FROM mafiaman.game_votes WHERE roomcode=$1',[roomcode]);
      const started=clock();
      const nostradamus=assignments.find(a=>a.role==='nostradamus');
      const jack=assignments.find(a=>a.role==='jack');
      if(nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_started'});
      if(jack) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(started)});
      await client.query(
        `UPDATE mafiaman.game_rooms SET status='active',current_phase='night',
         phase_duration=$2,phase_started_at=$3,is_paused=false,winner=NULL,current_speaker_id=NULL
         WHERE roomcode=$1`,[roomcode,PHASE_SECONDS.night,started]
      );
      await addEvent(client,roomcode,userId,'game_started',{playerCount:players.length,scenario:room.scenario});
      return {success:true,phase:'night',playerCount:players.length};
    });
  }

  async function nightAction(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.current_phase!=='night'||room.is_paused) throw fail('اکنون زمان عملیات شب نیست.',409);
      const started=new Date(room.phase_started_at).getTime();
      if(!Number.isFinite(started)||clock().getTime()-started>=Number(room.phase_duration)*1000) throw fail('زمان عملیات شب تمام شده است.',409);
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه عملیات ندارد.',403);
      const role=roleOf(roles,userId);
      const targetId=String(input.targetUserId || '').trim();
      const ability=String(input.ability || '').trim();
      const target=players.find(p=>p.user_id===targetId&&p.is_alive);
      const targetRole=roleOf(roles,targetId);
      const round=phaseRound(room);
      const history=await getHistory(client,roomcode);
      const actions=await getRoundVotes(client,room);
      const hasActed=type=>actions.some(a=>a.voterId===userId&&a.voteType===type);
      const used=type=>history.some(h=>h.voterId===userId&&h.voteType===type);

      if(role==='nostradamus'&&(ability==='nostradamus_check'||ability==='nostradamus_choose')){
        const first=history.some(h=>h.voteType==='nostradamus_first_night_started');
        const closed=history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(!first||closed) throw fail('توانایی نوستراداموس فقط در شب اول قابل استفاده است.');
        const checks=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('nostradamus_check_'));
        if(ability==='nostradamus_check'){
          if(checks.length>=3||!target||targetId===userId||!targetRole||checks.some(h=>h.targetId===targetId)) throw fail('سه بازیکن زنده و متفاوت از خودت را انتخاب کن.');
          const result=targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)?'mafia':'citizens';
          await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:`nostradamus_check_${checks.length+1}_${result}`});
          return {success:true,targetUserId:targetId,result,checksCompleted:checks.length+1};
        }
        const team=String(input.team||'');
        if(checks.length!==3||!['mafia','citizens'].includes(team)||used('nostradamus_alignment')) throw fail('ابتدا سه استعلام را کامل کن و سپس تیم را یک‌بار انتخاب کن.');
        await insertVote(client,{roomcode,voterId:userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
        return {success:true,alignment:team};
      }

      if(!target||!targetRole||!KNOWN_ROLES.has(targetRole)) throw fail('هدف انتخاب‌شده معتبر نیست.');
      if(targetId===userId&&role!=='doctor') throw fail('فقط دکتر می‌تواند خودش را نجات دهد.');
      if(MAFIA_ROLES.includes(role)&&MAFIA_ROLES.includes(targetRole)) throw fail('نمی‌توانید هم‌تیمی خود را هدف بگیرید.');

      let voteType='';
      if(['godfather','mafia','recruited_mafia'].includes(role)) voteType='night_kill';
      else if(role==='doctor') voteType='doctor_save';
      else if(role==='guard'){if(targetId===userId) throw fail('نگهبان نمی‌تواند خودش را محافظت کند.');voteType='guard_save';}
      else if(role==='detective'){
        if(hasActed('detective_check')) throw fail('امشب قبلاً استعلام گرفته‌اید.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType:'detective_check'});
        return {success:true,targetUserId:targetId,isMafia:targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)};
      }
      else if(role==='sniper'){
        if(used('sniper_shot')) throw fail('تک‌تیرانداز فقط یک بار در بازی شلیک می‌کند.');
        voteType='sniper_shot';
      }
      else if(role==='negotiator'){
        if(ability!=='recruit'||used('negotiator_recruit')) throw fail('توانایی جذب قبلاً استفاده شده یا درخواست معتبر نیست.');
        if(!['citizen','armored'].includes(targetRole)) throw fail('فقط شهروند یا زره‌پوش واجد شرایط جذب است.');
        const deadMafia=roles.some(r=>MAFIA_ROLES.includes(r.role)&&players.some(p=>p.user_id===r.userId&&!p.is_alive));
        if(!deadMafia) throw fail('جذب پس از حذف یکی از اعضای مافیا فعال می‌شود.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'negotiator_recruit'});
        await client.query('UPDATE mafiaman.game_player_roles SET role=$3 WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId,'recruited_mafia']);
        await addEvent(client,roomcode,userId,'player_recruited',{targetId});
        const winner=determineWinner({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,winner:winner||null,message:'جذب بازیکن انجام شد.'};
      }
      else if(role==='hostage_taker'){
        if(hasActed('hostage_taker_block')) throw fail('امشب عملیات گروگان‌گیری را انجام داده‌اید.');
        const previous=history.filter(h=>h.voterId===userId&&h.voteType==='hostage_taker_block').at(-1);
        if(previous?.targetId===targetId) throw fail('نمی‌توانید در دو شب متوالی یک بازیکن را هدف بگیرید.');
        voteType='hostage_taker_block';
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:'hostage_taker_block'});
      }
      else if(role==='jack'){
        const curseType='jack_curse:'+round;
        if(history.some(h=>h.voterId===userId&&h.voteType===curseType)) throw fail('طلسم این شب را قبلاً ثبت کرده‌ای.');
        const previousRound=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('jack_round:')&&h.voteType!=='jack_round:'+round).at(-1);
        if(previousRound){
          const previousCurse=history.find(h=>h.voterId===userId&&h.voteType==='jack_curse:'+previousRound.voteType.slice('jack_round:'.length));
          if(previousCurse?.targetId===targetId) throw fail('نمی‌توانی یک بازیکن را در دو شب متوالی طلسم کنی.');
        }
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:curseType});
        return {success:true,message:'طلسم ثبت شد.'};
      }
      else if(role==='gunner'){
        if(ability==='gunner_shoot'){
          const gotGun=actions.some(a=>a.voteType==='gunner_give'&&a.targetId===userId);
          if(!gotGun||used('gunner_shot')||hasActed('gunner_shot')) throw fail('اسلحه فعالی ندارید یا قبلاً شلیک کرده‌اید.');
          voteType='gunner_shot';
        }else{
          if(hasActed('gunner_give')||targetId===userId) throw fail('توزیع اسلحه امشب قبلاً انجام شده یا هدف نامعتبر است.');
          voteType='gunner_give';
        }
      }
      else if(role==='nato'){
        if(ability!=='nato_guess'||used('nato_guess')) throw fail('حدس ناتو فقط یک بار در بازی قابل استفاده است.');
        const guess=String(input.guessRole||'');
        if(!KNOWN_ROLES.has(guess)) throw fail('نقش حدس‌زده‌شده معتبر نیست.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'nato_guess',payload:{guess}});
        const correct=guess===targetRole;
        if(correct) await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]);
        const winner=determineWinner({players:(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,correct,winner: winner||null};
      }
      else throw fail('نقش شما در این شب توانایی فعالی ندارد.',403);

      if(hasActed(voteType)) throw fail('این عملیات را امشب قبلاً ثبت کرده‌اید.');
      await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType});
      if(voteType==='sniper_shot'||voteType==='gunner_shot') await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType});
      await addEvent(client,roomcode,userId,'night_action_submitted',{ability:voteType,targetId});
      return {success:true,message:'عملیات شب ثبت شد.'};
    });
  }

  async function submitVote(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه رأی ندارد.',403);
      const voterRow=players.find(p=>p.user_id===userId);
      if(!voterRow?.can_vote) throw fail('حق رأی این بازیکن غیرفعال است.',403);
      const targetId=String(input.targetUserId||'').trim();
      const phase=room.current_phase;
      if(!['voting','finalVoting'].includes(phase)) throw fail('اکنون زمان ثبت رأی نیست.',409);
      if(!isAlive(players,targetId)) throw fail('هدف رأی معتبر نیست.');
      if(targetId===userId) throw fail('نمی‌توانی به خودت رأی بدهی.');
      const round=phaseRound(room);
      let voteType='nomination';
      if(phase==='defense') voteType='defense_vote';
      if(phase==='finalVoting'){
        voteType='final_elimination';
        const marker=await client.query("SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]);
        if(!marker.rows[0]||marker.rows[0].target_id!==targetId) throw fail('رأی نهایی فقط برای نامزد دفاعیه ثبت می‌شود.');
      }
      await insertVote(client,{roomcode,voterId:userId,targetId,phase,roundKey:round,voteType});
      await addEvent(client,roomcode,userId,'vote_submitted',{phase,targetId,voteType});
      return {success:true};
    });
  }

  async function advancePhase(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const started=new Date(room.phase_started_at).getTime();
      const elapsed=clock().getTime()-started;
      if(!Number.isFinite(started)||elapsed<Number(room.phase_duration)*1000) {
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor(elapsed/1000));
        throw Object.assign(fail(`هنوز ${remaining} ثانیه باقی مانده است.`,409),{remainingSeconds:remaining});
      }
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      const history=await getHistory(client,roomcode);
      const votes=await getRoundVotes(client,room);
      let next='';
      if(room.current_phase==='night'){
        const nostradamus=roles.find(r=>r.role==='nostradamus');
        const firstNightOpen=history.some(h=>h.voteType==='nostradamus_first_night_started')&&!history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(firstNightOpen&&nostradamus&&isAlive(players,nostradamus.userId)){
          const checks=history.filter(h=>h.voterId===nostradamus.userId&&String(h.voteType).startsWith('nostradamus_check_'));
          if(checks.length!==3) throw fail('نوستراداموس باید هر سه استعلام شب اول را کامل کند.');
          if(!history.some(h=>h.voterId===nostradamus.userId&&h.voteType==='nostradamus_alignment')){
            const mafiaResults=checks.filter(h=>String(h.voteType).endsWith('_mafia')).length;
            const team=mafiaResults>checks.length-mafiaResults?'mafia':'citizens';
            await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
          }
        }
        const result=resolveNight({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles,actions:votes,history});
        for(const targetId of result.eliminated) await client.query(
          'UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]
        );
        for(const targetId of result.armorBroken) await insertVote(client,{roomcode,voterId:targetId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'armor_broken'});
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&result.blocked.includes(jack.userId)) {
          await client.query(
            "DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='abilityHistory' AND voter_id=$2 AND vote_type LIKE 'jack_curse:%' AND round_key=$3",
            [roomcode,jack.userId,phaseRound(room)]
          );
        }
        await addEvent(client,roomcode,userId,'night_resolved',{eliminated:result.eliminated,events:result.events});
        const updatedPlayers=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
        const winner=determineWinner({players:updatedPlayers,roles,history:await getHistory(client,roomcode)});
        if(winner){
          await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
          return {success:true,phase:'finished',winner,eliminated:result.eliminated};
        }
        if(firstNightOpen&&nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nostradamus.userId,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_closed'});
        next='discussion';
        const alive=updatedPlayers.filter(p=>p.isAlive);
        const prev=alive.findIndex(p=>p.UserId===room.current_speaker_id);
        const speaker=alive.length?alive[(prev+1+alive.length)%alive.length].UserId:'';
        await client.query('UPDATE mafiaman.game_rooms SET current_speaker_id=$2 WHERE roomcode=$1',[roomcode,speaker]);
      } else if(room.current_phase==='discussion') next='voting';
      else if(room.current_phase==='voting'){
        const living=players.filter(p=>p.is_alive);
        const valid=votes.filter(v=>v.voteType==='nomination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote)&&living.some(p=>p.user_id===v.targetId));
        const latest=new Map();
        for(const v of valid){const prev=latest.get(v.voterId);if(!prev||new Date(v.created_at)>=new Date(prev.created_at))latest.set(v.voterId,v);}
        const candidate=countVotes([...latest.values()]).winner;
        if(!candidate) next='night';
        else{
          await insertVote(client,{roomcode,voterId:userId,targetId:candidate,phase:'defense',roundKey:phaseRound(room),voteType:'defense_target',payload:{system:true}});
          next='defense';
        }
      } else if(room.current_phase==='defense') next='finalVoting';
      else if(room.current_phase==='finalVoting'){
        const living=players.filter(p=>p.is_alive);
        const candidateResult=await client.query(
          "SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]
        );
        const candidate=candidateResult.rows[0]?.target_id;
        const finalVotes=votes.filter(v=>v.phase==='finalVoting'&&v.targetId===candidate&&v.voteType==='final_elimination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote));
        const required=finalVoteThreshold(living.length);
        if(candidate&&finalVotes.length>=required){
          await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false WHERE roomcode=$1 AND user_id=$2',[roomcode,candidate]);
          await addEvent(client,roomcode,userId,'player_executed',{targetId:candidate,votes:finalVotes.length,required});
          const after=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
          const winner=determineWinner({players:after,roles,history:await getHistory(client,roomcode)});
          if(winner){
            await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
            return {success:true,phase:'finished',winner,eliminated:[candidate]};
          }
        }
        await client.query("DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase IN ('voting','defense','finalVoting')",[roomcode]);
        next='night';
      } else throw fail('مرحله فعلی قابل انتقال نیست.',409);

      const duration=PHASE_SECONDS[next]||60;
      const nextStarted=clock();
      await client.query(
        'UPDATE mafiaman.game_rooms SET current_phase=$2,phase_duration=$3,phase_started_at=$4,is_paused=false WHERE roomcode=$1',
        [roomcode,next,duration,nextStarted]
      );
      if(next==='night'){
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&isAlive((await roomPlayers(client,roomcode)),jack.userId)) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(nextStarted),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(nextStarted)});
      }
      await addEvent(client,roomcode,userId,'phase_changed',{phase:next,duration});
      return {success:true,phase:next,duration};
    });
  }

  async function pauseGame(userId,roomcode,paused) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId&&room.assistant_moderator_id!==userId) throw fail('فقط میزبان یا کمک‌گرداننده اجازه توقف بازی را دارد.',403);
      if(room.status!=='active') throw fail('بازی فعال نیست.',409);
      if(!!paused===!!room.is_paused) return {success:true,isPaused:!!room.is_paused};
      if(paused){
        const started=new Date(room.phase_started_at).getTime();
        if(!Number.isFinite(started)) throw fail('زمان مرحله معتبر نیست.');
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor((clock().getTime()-started)/1000));
        await client.query('UPDATE mafiaman.game_rooms SET is_paused=true,phase_duration=$2 WHERE roomcode=$1',[roomcode,remaining]);
        await addEvent(client,roomcode,userId,'game_paused',{remainingSeconds:remaining});
        return {success:true,isPaused:true,remainingSeconds:remaining};
      }
      await client.query('UPDATE mafiaman.game_rooms SET is_paused=false,phase_started_at=$2 WHERE roomcode=$1',[roomcode,clock()]);
      await addEvent(client,roomcode,userId,'game_resumed');
      return {success:true,isPaused:false};
    });
  }

  async function dispatch(userId,action,body={}) {
    if(!userId) throw fail('ابتدا وارد حساب شو.',401);
    const roomcode=String(body.roomcode||'').trim().toUpperCase();
    switch(action){
      case 'createRoom': return createRoom(userId,body);
      case 'listRooms': return listRooms(userId,String(body.roomType||'friendly'));
      case 'joinRoom': if(!roomcode) throw fail('کد اتاق الزامی است.'); return joinRoom(userId,roomcode,body);
      case 'leaveRoom': return leaveRoom(userId,roomcode);
      case 'setReady': return setReady(userId,roomcode,body.isReady);
      case 'updatePlayerDetails': return updatePlayerDetails(userId,roomcode,body);
      case 'publishNarration': return publishNarration(userId,roomcode,body.content);
      case 'listNarration': return listNarration(userId,roomcode);
      case 'getRoomSnapshot': return getRoomSnapshot(userId,roomcode);
      case 'ensureRoomPlayer': return joinRoom(userId,roomcode,body);
      case 'closeExpiredWaitingRoom': return closeRoom(userId,roomcode,true);
      case 'discardUnjoinedRoom': return closeRoom(userId,roomcode,false);
      case 'setAssistantModerator': return setAssistantModerator(userId,roomcode,body.targetUserId);
      case 'sendMessage': return sendMessage(userId,roomcode,body);
      case 'getState': return getState(userId,roomcode);
      case 'spectate': return spectate(userId,roomcode,body);
      case 'startGame': return startGame(userId,roomcode);
      case 'nightAction': return nightAction(userId,roomcode,body);
      case 'submitVote': return submitVote(userId,roomcode,body);
      case 'advancePhase': return advancePhase(userId,roomcode);
      case 'pauseGame': return pauseGame(userId,roomcode,body.isPaused);
      default: throw fail('عملیات بازی شناخته‌شده نیست.',404);
    }
  }

  return { dispatch, createRoom, listRooms, joinRoom, leaveRoom, setReady, updatePlayerDetails, publishNarration, listNarration, getRoomSnapshot, closeRoom, setAssistantModerator, sendMessage, spectate, getState, startGame, nightAction, submitVote, advancePhase, pauseGame };
}
+values.length);
      }
      if(typeof input.avatarRef==='string'){
        values.push(input.avatarRef.trim().slice(0,120));updates.push('avatar_ref=
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی می‌تواند کمک‌گرداننده تعیین کند.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('تغییر کمک‌گرداننده پس از شروع بازی مجاز نیست.',409);
      const target=String(targetUserId||'').trim();
      if(target){
        const {rows}=await client.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,target]);
        if(!rows.length) throw fail('کمک‌گرداننده باید عضو همین اتاق باشد.');
      }
      await client.query('UPDATE mafiaman.game_rooms SET assistant_moderator_id=$2 WHERE roomcode=$1',[roomcode,target||null]);
      await addEvent(client,roomcode,userId,'assistant_moderator_changed',{targetUserId:target||null});
      return {success:true,assistantModeratorId:target||null};
    });
  }

  async function sendMessage(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(!['waiting','lobby'].includes(room.status)) throw fail('گفت‌وگوی متنی بازیکنان پس از شروع بازی غیرفعال است.',403);
      const content=String(input.content||'').trim();
      if(!content||content.length>500) throw fail('متن پیام باید بین ۱ تا ۵۰۰ نویسه باشد.');
      const {rows:profile}=await client.query('SELECT username FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1',[userId]);
      const name=String(profile[0]?.username||'بازیکن').slice(0,40);
      const {rows}=await client.query(
        `INSERT INTO mafiaman.game_messages(roomcode,user_id,display_name,message_type,content)
         VALUES($1,$2,$3,'chat',$4) RETURNING id,created_at`,
        [roomcode,userId,name,content]
      );
      return {success:true,message:{id:rows[0].id,userId,displayName:name,messageType:'chat',content,createdAt:rows[0].created_at}};
    });
  }

  async function startGame(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی اجازه شروع بازی دارد.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('بازی قبلاً شروع شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(players.length<4 || players.length>12) throw fail('تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.');
      const ready=players.filter(p=>p.is_ready);
      if(ready.length!==players.length) throw fail(`همه بازیکنان باید آماده باشند. آماده: ${ready.length} از ${players.length}`);
      const assignments=assignRoles(players.map(p=>({userId:p.user_id})),room.scenario);
      await client.query('DELETE FROM mafiaman.game_player_roles WHERE roomcode=$1',[roomcode]);
      for(const a of assignments) await client.query(
        'INSERT INTO mafiaman.game_player_roles(roomcode,user_id,role,is_revealed) VALUES($1,$2,$3,false)',
        [roomcode,a.userId,a.role]
      );
      await client.query(
        `UPDATE mafiaman.game_room_players SET is_alive=true,is_silenced=false,can_vote=true,is_ready=true
         WHERE roomcode=$1`,[roomcode]
      );
      await client.query('DELETE FROM mafiaman.game_votes WHERE roomcode=$1',[roomcode]);
      const started=clock();
      const nostradamus=assignments.find(a=>a.role==='nostradamus');
      const jack=assignments.find(a=>a.role==='jack');
      if(nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_started'});
      if(jack) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(started)});
      await client.query(
        `UPDATE mafiaman.game_rooms SET status='active',current_phase='night',
         phase_duration=$2,phase_started_at=$3,is_paused=false,winner=NULL,current_speaker_id=NULL
         WHERE roomcode=$1`,[roomcode,PHASE_SECONDS.night,started]
      );
      await addEvent(client,roomcode,userId,'game_started',{playerCount:players.length,scenario:room.scenario});
      return {success:true,phase:'night',playerCount:players.length};
    });
  }

  async function nightAction(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.current_phase!=='night'||room.is_paused) throw fail('اکنون زمان عملیات شب نیست.',409);
      const started=new Date(room.phase_started_at).getTime();
      if(!Number.isFinite(started)||clock().getTime()-started>=Number(room.phase_duration)*1000) throw fail('زمان عملیات شب تمام شده است.',409);
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه عملیات ندارد.',403);
      const role=roleOf(roles,userId);
      const targetId=String(input.targetUserId || '').trim();
      const ability=String(input.ability || '').trim();
      const target=players.find(p=>p.user_id===targetId&&p.is_alive);
      const targetRole=roleOf(roles,targetId);
      const round=phaseRound(room);
      const history=await getHistory(client,roomcode);
      const actions=await getRoundVotes(client,room);
      const hasActed=type=>actions.some(a=>a.voterId===userId&&a.voteType===type);
      const used=type=>history.some(h=>h.voterId===userId&&h.voteType===type);

      if(role==='nostradamus'&&(ability==='nostradamus_check'||ability==='nostradamus_choose')){
        const first=history.some(h=>h.voteType==='nostradamus_first_night_started');
        const closed=history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(!first||closed) throw fail('توانایی نوستراداموس فقط در شب اول قابل استفاده است.');
        const checks=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('nostradamus_check_'));
        if(ability==='nostradamus_check'){
          if(checks.length>=3||!target||targetId===userId||!targetRole||checks.some(h=>h.targetId===targetId)) throw fail('سه بازیکن زنده و متفاوت از خودت را انتخاب کن.');
          const result=targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)?'mafia':'citizens';
          await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:`nostradamus_check_${checks.length+1}_${result}`});
          return {success:true,targetUserId:targetId,result,checksCompleted:checks.length+1};
        }
        const team=String(input.team||'');
        if(checks.length!==3||!['mafia','citizens'].includes(team)||used('nostradamus_alignment')) throw fail('ابتدا سه استعلام را کامل کن و سپس تیم را یک‌بار انتخاب کن.');
        await insertVote(client,{roomcode,voterId:userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
        return {success:true,alignment:team};
      }

      if(!target||!targetRole||!KNOWN_ROLES.has(targetRole)) throw fail('هدف انتخاب‌شده معتبر نیست.');
      if(targetId===userId&&role!=='doctor') throw fail('فقط دکتر می‌تواند خودش را نجات دهد.');
      if(MAFIA_ROLES.includes(role)&&MAFIA_ROLES.includes(targetRole)) throw fail('نمی‌توانید هم‌تیمی خود را هدف بگیرید.');

      let voteType='';
      if(['godfather','mafia','recruited_mafia'].includes(role)) voteType='night_kill';
      else if(role==='doctor') voteType='doctor_save';
      else if(role==='guard'){if(targetId===userId) throw fail('نگهبان نمی‌تواند خودش را محافظت کند.');voteType='guard_save';}
      else if(role==='detective'){
        if(hasActed('detective_check')) throw fail('امشب قبلاً استعلام گرفته‌اید.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType:'detective_check'});
        return {success:true,targetUserId:targetId,isMafia:targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)};
      }
      else if(role==='sniper'){
        if(used('sniper_shot')) throw fail('تک‌تیرانداز فقط یک بار در بازی شلیک می‌کند.');
        voteType='sniper_shot';
      }
      else if(role==='negotiator'){
        if(ability!=='recruit'||used('negotiator_recruit')) throw fail('توانایی جذب قبلاً استفاده شده یا درخواست معتبر نیست.');
        if(!['citizen','armored'].includes(targetRole)) throw fail('فقط شهروند یا زره‌پوش واجد شرایط جذب است.');
        const deadMafia=roles.some(r=>MAFIA_ROLES.includes(r.role)&&players.some(p=>p.user_id===r.userId&&!p.is_alive));
        if(!deadMafia) throw fail('جذب پس از حذف یکی از اعضای مافیا فعال می‌شود.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'negotiator_recruit'});
        await client.query('UPDATE mafiaman.game_player_roles SET role=$3 WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId,'recruited_mafia']);
        await addEvent(client,roomcode,userId,'player_recruited',{targetId});
        const winner=determineWinner({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,winner:winner||null,message:'جذب بازیکن انجام شد.'};
      }
      else if(role==='hostage_taker'){
        if(hasActed('hostage_taker_block')) throw fail('امشب عملیات گروگان‌گیری را انجام داده‌اید.');
        const previous=history.filter(h=>h.voterId===userId&&h.voteType==='hostage_taker_block').at(-1);
        if(previous?.targetId===targetId) throw fail('نمی‌توانید در دو شب متوالی یک بازیکن را هدف بگیرید.');
        voteType='hostage_taker_block';
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:'hostage_taker_block'});
      }
      else if(role==='jack'){
        const curseType='jack_curse:'+round;
        if(history.some(h=>h.voterId===userId&&h.voteType===curseType)) throw fail('طلسم این شب را قبلاً ثبت کرده‌ای.');
        const previousRound=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('jack_round:')&&h.voteType!=='jack_round:'+round).at(-1);
        if(previousRound){
          const previousCurse=history.find(h=>h.voterId===userId&&h.voteType==='jack_curse:'+previousRound.voteType.slice('jack_round:'.length));
          if(previousCurse?.targetId===targetId) throw fail('نمی‌توانی یک بازیکن را در دو شب متوالی طلسم کنی.');
        }
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:curseType});
        return {success:true,message:'طلسم ثبت شد.'};
      }
      else if(role==='gunner'){
        if(ability==='gunner_shoot'){
          const gotGun=actions.some(a=>a.voteType==='gunner_give'&&a.targetId===userId);
          if(!gotGun||used('gunner_shot')||hasActed('gunner_shot')) throw fail('اسلحه فعالی ندارید یا قبلاً شلیک کرده‌اید.');
          voteType='gunner_shot';
        }else{
          if(hasActed('gunner_give')||targetId===userId) throw fail('توزیع اسلحه امشب قبلاً انجام شده یا هدف نامعتبر است.');
          voteType='gunner_give';
        }
      }
      else if(role==='nato'){
        if(ability!=='nato_guess'||used('nato_guess')) throw fail('حدس ناتو فقط یک بار در بازی قابل استفاده است.');
        const guess=String(input.guessRole||'');
        if(!KNOWN_ROLES.has(guess)) throw fail('نقش حدس‌زده‌شده معتبر نیست.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'nato_guess',payload:{guess}});
        const correct=guess===targetRole;
        if(correct) await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]);
        const winner=determineWinner({players:(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,correct,winner: winner||null};
      }
      else throw fail('نقش شما در این شب توانایی فعالی ندارد.',403);

      if(hasActed(voteType)) throw fail('این عملیات را امشب قبلاً ثبت کرده‌اید.');
      await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType});
      if(voteType==='sniper_shot'||voteType==='gunner_shot') await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType});
      await addEvent(client,roomcode,userId,'night_action_submitted',{ability:voteType,targetId});
      return {success:true,message:'عملیات شب ثبت شد.'};
    });
  }

  async function submitVote(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه رأی ندارد.',403);
      const voterRow=players.find(p=>p.user_id===userId);
      if(!voterRow?.can_vote) throw fail('حق رأی این بازیکن غیرفعال است.',403);
      const targetId=String(input.targetUserId||'').trim();
      const phase=room.current_phase;
      if(!['voting','finalVoting'].includes(phase)) throw fail('اکنون زمان ثبت رأی نیست.',409);
      if(!isAlive(players,targetId)) throw fail('هدف رأی معتبر نیست.');
      if(targetId===userId) throw fail('نمی‌توانی به خودت رأی بدهی.');
      const round=phaseRound(room);
      let voteType='nomination';
      if(phase==='defense') voteType='defense_vote';
      if(phase==='finalVoting'){
        voteType='final_elimination';
        const marker=await client.query("SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]);
        if(!marker.rows[0]||marker.rows[0].target_id!==targetId) throw fail('رأی نهایی فقط برای نامزد دفاعیه ثبت می‌شود.');
      }
      await insertVote(client,{roomcode,voterId:userId,targetId,phase,roundKey:round,voteType});
      await addEvent(client,roomcode,userId,'vote_submitted',{phase,targetId,voteType});
      return {success:true};
    });
  }

  async function advancePhase(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const started=new Date(room.phase_started_at).getTime();
      const elapsed=clock().getTime()-started;
      if(!Number.isFinite(started)||elapsed<Number(room.phase_duration)*1000) {
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor(elapsed/1000));
        throw Object.assign(fail(`هنوز ${remaining} ثانیه باقی مانده است.`,409),{remainingSeconds:remaining});
      }
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      const history=await getHistory(client,roomcode);
      const votes=await getRoundVotes(client,room);
      let next='';
      if(room.current_phase==='night'){
        const nostradamus=roles.find(r=>r.role==='nostradamus');
        const firstNightOpen=history.some(h=>h.voteType==='nostradamus_first_night_started')&&!history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(firstNightOpen&&nostradamus&&isAlive(players,nostradamus.userId)){
          const checks=history.filter(h=>h.voterId===nostradamus.userId&&String(h.voteType).startsWith('nostradamus_check_'));
          if(checks.length!==3) throw fail('نوستراداموس باید هر سه استعلام شب اول را کامل کند.');
          if(!history.some(h=>h.voterId===nostradamus.userId&&h.voteType==='nostradamus_alignment')){
            const mafiaResults=checks.filter(h=>String(h.voteType).endsWith('_mafia')).length;
            const team=mafiaResults>checks.length-mafiaResults?'mafia':'citizens';
            await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
          }
        }
        const result=resolveNight({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles,actions:votes,history});
        for(const targetId of result.eliminated) await client.query(
          'UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]
        );
        for(const targetId of result.armorBroken) await insertVote(client,{roomcode,voterId:targetId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'armor_broken'});
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&result.blocked.includes(jack.userId)) {
          await client.query(
            "DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='abilityHistory' AND voter_id=$2 AND vote_type LIKE 'jack_curse:%' AND round_key=$3",
            [roomcode,jack.userId,phaseRound(room)]
          );
        }
        await addEvent(client,roomcode,userId,'night_resolved',{eliminated:result.eliminated,events:result.events});
        const updatedPlayers=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
        const winner=determineWinner({players:updatedPlayers,roles,history:await getHistory(client,roomcode)});
        if(winner){
          await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
          return {success:true,phase:'finished',winner,eliminated:result.eliminated};
        }
        if(firstNightOpen&&nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nostradamus.userId,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_closed'});
        next='discussion';
        const alive=updatedPlayers.filter(p=>p.isAlive);
        const prev=alive.findIndex(p=>p.UserId===room.current_speaker_id);
        const speaker=alive.length?alive[(prev+1+alive.length)%alive.length].UserId:'';
        await client.query('UPDATE mafiaman.game_rooms SET current_speaker_id=$2 WHERE roomcode=$1',[roomcode,speaker]);
      } else if(room.current_phase==='discussion') next='voting';
      else if(room.current_phase==='voting'){
        const living=players.filter(p=>p.is_alive);
        const valid=votes.filter(v=>v.voteType==='nomination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote)&&living.some(p=>p.user_id===v.targetId));
        const latest=new Map();
        for(const v of valid){const prev=latest.get(v.voterId);if(!prev||new Date(v.created_at)>=new Date(prev.created_at))latest.set(v.voterId,v);}
        const candidate=countVotes([...latest.values()]).winner;
        if(!candidate) next='night';
        else{
          await insertVote(client,{roomcode,voterId:userId,targetId:candidate,phase:'defense',roundKey:phaseRound(room),voteType:'defense_target',payload:{system:true}});
          next='defense';
        }
      } else if(room.current_phase==='defense') next='finalVoting';
      else if(room.current_phase==='finalVoting'){
        const living=players.filter(p=>p.is_alive);
        const candidateResult=await client.query(
          "SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]
        );
        const candidate=candidateResult.rows[0]?.target_id;
        const finalVotes=votes.filter(v=>v.phase==='finalVoting'&&v.targetId===candidate&&v.voteType==='final_elimination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote));
        const required=finalVoteThreshold(living.length);
        if(candidate&&finalVotes.length>=required){
          await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false WHERE roomcode=$1 AND user_id=$2',[roomcode,candidate]);
          await addEvent(client,roomcode,userId,'player_executed',{targetId:candidate,votes:finalVotes.length,required});
          const after=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
          const winner=determineWinner({players:after,roles,history:await getHistory(client,roomcode)});
          if(winner){
            await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
            return {success:true,phase:'finished',winner,eliminated:[candidate]};
          }
        }
        await client.query("DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase IN ('voting','defense','finalVoting')",[roomcode]);
        next='night';
      } else throw fail('مرحله فعلی قابل انتقال نیست.',409);

      const duration=PHASE_SECONDS[next]||60;
      const nextStarted=clock();
      await client.query(
        'UPDATE mafiaman.game_rooms SET current_phase=$2,phase_duration=$3,phase_started_at=$4,is_paused=false WHERE roomcode=$1',
        [roomcode,next,duration,nextStarted]
      );
      if(next==='night'){
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&isAlive((await roomPlayers(client,roomcode)),jack.userId)) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(nextStarted),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(nextStarted)});
      }
      await addEvent(client,roomcode,userId,'phase_changed',{phase:next,duration});
      return {success:true,phase:next,duration};
    });
  }

  async function pauseGame(userId,roomcode,paused) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId&&room.assistant_moderator_id!==userId) throw fail('فقط میزبان یا کمک‌گرداننده اجازه توقف بازی را دارد.',403);
      if(room.status!=='active') throw fail('بازی فعال نیست.',409);
      if(!!paused===!!room.is_paused) return {success:true,isPaused:!!room.is_paused};
      if(paused){
        const started=new Date(room.phase_started_at).getTime();
        if(!Number.isFinite(started)) throw fail('زمان مرحله معتبر نیست.');
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor((clock().getTime()-started)/1000));
        await client.query('UPDATE mafiaman.game_rooms SET is_paused=true,phase_duration=$2 WHERE roomcode=$1',[roomcode,remaining]);
        await addEvent(client,roomcode,userId,'game_paused',{remainingSeconds:remaining});
        return {success:true,isPaused:true,remainingSeconds:remaining};
      }
      await client.query('UPDATE mafiaman.game_rooms SET is_paused=false,phase_started_at=$2 WHERE roomcode=$1',[roomcode,clock()]);
      await addEvent(client,roomcode,userId,'game_resumed');
      return {success:true,isPaused:false};
    });
  }

  async function dispatch(userId,action,body={}) {
    if(!userId) throw fail('ابتدا وارد حساب شو.',401);
    const roomcode=String(body.roomcode||'').trim().toUpperCase();
    switch(action){
      case 'createRoom': return createRoom(userId,body);
      case 'listRooms': return listRooms(userId,String(body.roomType||'friendly'));
      case 'joinRoom': if(!roomcode) throw fail('کد اتاق الزامی است.'); return joinRoom(userId,roomcode,body);
      case 'leaveRoom': return leaveRoom(userId,roomcode);
      case 'setReady': return setReady(userId,roomcode,body.isReady);
      case 'setAssistantModerator': return setAssistantModerator(userId,roomcode,body.targetUserId);
      case 'sendMessage': return sendMessage(userId,roomcode,body);
      case 'getState': return getState(userId,roomcode);
      case 'spectate': return spectate(userId,roomcode,body);
      case 'startGame': return startGame(userId,roomcode);
      case 'nightAction': return nightAction(userId,roomcode,body);
      case 'submitVote': return submitVote(userId,roomcode,body);
      case 'advancePhase': return advancePhase(userId,roomcode);
      case 'pauseGame': return pauseGame(userId,roomcode,body.isPaused);
      default: throw fail('عملیات بازی شناخته‌شده نیست.',404);
    }
  }

  return { dispatch, createRoom, listRooms, joinRoom, leaveRoom, setReady, setAssistantModerator, sendMessage, spectate, getState, startGame, nightAction, submitVote, advancePhase, pauseGame };
}
+values.length);
      }
      if(!updates.length) throw fail('اطلاعاتی برای به‌روزرسانی ارسال نشده است.');
      values.push(roomcode,userId);
      await client.query('UPDATE mafiaman.game_room_players SET '+updates.join(',')+' WHERE roomcode=
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی می‌تواند کمک‌گرداننده تعیین کند.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('تغییر کمک‌گرداننده پس از شروع بازی مجاز نیست.',409);
      const target=String(targetUserId||'').trim();
      if(target){
        const {rows}=await client.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,target]);
        if(!rows.length) throw fail('کمک‌گرداننده باید عضو همین اتاق باشد.');
      }
      await client.query('UPDATE mafiaman.game_rooms SET assistant_moderator_id=$2 WHERE roomcode=$1',[roomcode,target||null]);
      await addEvent(client,roomcode,userId,'assistant_moderator_changed',{targetUserId:target||null});
      return {success:true,assistantModeratorId:target||null};
    });
  }

  async function sendMessage(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(!['waiting','lobby'].includes(room.status)) throw fail('گفت‌وگوی متنی بازیکنان پس از شروع بازی غیرفعال است.',403);
      const content=String(input.content||'').trim();
      if(!content||content.length>500) throw fail('متن پیام باید بین ۱ تا ۵۰۰ نویسه باشد.');
      const {rows:profile}=await client.query('SELECT username FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1',[userId]);
      const name=String(profile[0]?.username||'بازیکن').slice(0,40);
      const {rows}=await client.query(
        `INSERT INTO mafiaman.game_messages(roomcode,user_id,display_name,message_type,content)
         VALUES($1,$2,$3,'chat',$4) RETURNING id,created_at`,
        [roomcode,userId,name,content]
      );
      return {success:true,message:{id:rows[0].id,userId,displayName:name,messageType:'chat',content,createdAt:rows[0].created_at}};
    });
  }

  async function startGame(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی اجازه شروع بازی دارد.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('بازی قبلاً شروع شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(players.length<4 || players.length>12) throw fail('تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.');
      const ready=players.filter(p=>p.is_ready);
      if(ready.length!==players.length) throw fail(`همه بازیکنان باید آماده باشند. آماده: ${ready.length} از ${players.length}`);
      const assignments=assignRoles(players.map(p=>({userId:p.user_id})),room.scenario);
      await client.query('DELETE FROM mafiaman.game_player_roles WHERE roomcode=$1',[roomcode]);
      for(const a of assignments) await client.query(
        'INSERT INTO mafiaman.game_player_roles(roomcode,user_id,role,is_revealed) VALUES($1,$2,$3,false)',
        [roomcode,a.userId,a.role]
      );
      await client.query(
        `UPDATE mafiaman.game_room_players SET is_alive=true,is_silenced=false,can_vote=true,is_ready=true
         WHERE roomcode=$1`,[roomcode]
      );
      await client.query('DELETE FROM mafiaman.game_votes WHERE roomcode=$1',[roomcode]);
      const started=clock();
      const nostradamus=assignments.find(a=>a.role==='nostradamus');
      const jack=assignments.find(a=>a.role==='jack');
      if(nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_started'});
      if(jack) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(started)});
      await client.query(
        `UPDATE mafiaman.game_rooms SET status='active',current_phase='night',
         phase_duration=$2,phase_started_at=$3,is_paused=false,winner=NULL,current_speaker_id=NULL
         WHERE roomcode=$1`,[roomcode,PHASE_SECONDS.night,started]
      );
      await addEvent(client,roomcode,userId,'game_started',{playerCount:players.length,scenario:room.scenario});
      return {success:true,phase:'night',playerCount:players.length};
    });
  }

  async function nightAction(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.current_phase!=='night'||room.is_paused) throw fail('اکنون زمان عملیات شب نیست.',409);
      const started=new Date(room.phase_started_at).getTime();
      if(!Number.isFinite(started)||clock().getTime()-started>=Number(room.phase_duration)*1000) throw fail('زمان عملیات شب تمام شده است.',409);
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه عملیات ندارد.',403);
      const role=roleOf(roles,userId);
      const targetId=String(input.targetUserId || '').trim();
      const ability=String(input.ability || '').trim();
      const target=players.find(p=>p.user_id===targetId&&p.is_alive);
      const targetRole=roleOf(roles,targetId);
      const round=phaseRound(room);
      const history=await getHistory(client,roomcode);
      const actions=await getRoundVotes(client,room);
      const hasActed=type=>actions.some(a=>a.voterId===userId&&a.voteType===type);
      const used=type=>history.some(h=>h.voterId===userId&&h.voteType===type);

      if(role==='nostradamus'&&(ability==='nostradamus_check'||ability==='nostradamus_choose')){
        const first=history.some(h=>h.voteType==='nostradamus_first_night_started');
        const closed=history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(!first||closed) throw fail('توانایی نوستراداموس فقط در شب اول قابل استفاده است.');
        const checks=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('nostradamus_check_'));
        if(ability==='nostradamus_check'){
          if(checks.length>=3||!target||targetId===userId||!targetRole||checks.some(h=>h.targetId===targetId)) throw fail('سه بازیکن زنده و متفاوت از خودت را انتخاب کن.');
          const result=targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)?'mafia':'citizens';
          await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:`nostradamus_check_${checks.length+1}_${result}`});
          return {success:true,targetUserId:targetId,result,checksCompleted:checks.length+1};
        }
        const team=String(input.team||'');
        if(checks.length!==3||!['mafia','citizens'].includes(team)||used('nostradamus_alignment')) throw fail('ابتدا سه استعلام را کامل کن و سپس تیم را یک‌بار انتخاب کن.');
        await insertVote(client,{roomcode,voterId:userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
        return {success:true,alignment:team};
      }

      if(!target||!targetRole||!KNOWN_ROLES.has(targetRole)) throw fail('هدف انتخاب‌شده معتبر نیست.');
      if(targetId===userId&&role!=='doctor') throw fail('فقط دکتر می‌تواند خودش را نجات دهد.');
      if(MAFIA_ROLES.includes(role)&&MAFIA_ROLES.includes(targetRole)) throw fail('نمی‌توانید هم‌تیمی خود را هدف بگیرید.');

      let voteType='';
      if(['godfather','mafia','recruited_mafia'].includes(role)) voteType='night_kill';
      else if(role==='doctor') voteType='doctor_save';
      else if(role==='guard'){if(targetId===userId) throw fail('نگهبان نمی‌تواند خودش را محافظت کند.');voteType='guard_save';}
      else if(role==='detective'){
        if(hasActed('detective_check')) throw fail('امشب قبلاً استعلام گرفته‌اید.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType:'detective_check'});
        return {success:true,targetUserId:targetId,isMafia:targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)};
      }
      else if(role==='sniper'){
        if(used('sniper_shot')) throw fail('تک‌تیرانداز فقط یک بار در بازی شلیک می‌کند.');
        voteType='sniper_shot';
      }
      else if(role==='negotiator'){
        if(ability!=='recruit'||used('negotiator_recruit')) throw fail('توانایی جذب قبلاً استفاده شده یا درخواست معتبر نیست.');
        if(!['citizen','armored'].includes(targetRole)) throw fail('فقط شهروند یا زره‌پوش واجد شرایط جذب است.');
        const deadMafia=roles.some(r=>MAFIA_ROLES.includes(r.role)&&players.some(p=>p.user_id===r.userId&&!p.is_alive));
        if(!deadMafia) throw fail('جذب پس از حذف یکی از اعضای مافیا فعال می‌شود.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'negotiator_recruit'});
        await client.query('UPDATE mafiaman.game_player_roles SET role=$3 WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId,'recruited_mafia']);
        await addEvent(client,roomcode,userId,'player_recruited',{targetId});
        const winner=determineWinner({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,winner:winner||null,message:'جذب بازیکن انجام شد.'};
      }
      else if(role==='hostage_taker'){
        if(hasActed('hostage_taker_block')) throw fail('امشب عملیات گروگان‌گیری را انجام داده‌اید.');
        const previous=history.filter(h=>h.voterId===userId&&h.voteType==='hostage_taker_block').at(-1);
        if(previous?.targetId===targetId) throw fail('نمی‌توانید در دو شب متوالی یک بازیکن را هدف بگیرید.');
        voteType='hostage_taker_block';
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:'hostage_taker_block'});
      }
      else if(role==='jack'){
        const curseType='jack_curse:'+round;
        if(history.some(h=>h.voterId===userId&&h.voteType===curseType)) throw fail('طلسم این شب را قبلاً ثبت کرده‌ای.');
        const previousRound=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('jack_round:')&&h.voteType!=='jack_round:'+round).at(-1);
        if(previousRound){
          const previousCurse=history.find(h=>h.voterId===userId&&h.voteType==='jack_curse:'+previousRound.voteType.slice('jack_round:'.length));
          if(previousCurse?.targetId===targetId) throw fail('نمی‌توانی یک بازیکن را در دو شب متوالی طلسم کنی.');
        }
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:curseType});
        return {success:true,message:'طلسم ثبت شد.'};
      }
      else if(role==='gunner'){
        if(ability==='gunner_shoot'){
          const gotGun=actions.some(a=>a.voteType==='gunner_give'&&a.targetId===userId);
          if(!gotGun||used('gunner_shot')||hasActed('gunner_shot')) throw fail('اسلحه فعالی ندارید یا قبلاً شلیک کرده‌اید.');
          voteType='gunner_shot';
        }else{
          if(hasActed('gunner_give')||targetId===userId) throw fail('توزیع اسلحه امشب قبلاً انجام شده یا هدف نامعتبر است.');
          voteType='gunner_give';
        }
      }
      else if(role==='nato'){
        if(ability!=='nato_guess'||used('nato_guess')) throw fail('حدس ناتو فقط یک بار در بازی قابل استفاده است.');
        const guess=String(input.guessRole||'');
        if(!KNOWN_ROLES.has(guess)) throw fail('نقش حدس‌زده‌شده معتبر نیست.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'nato_guess',payload:{guess}});
        const correct=guess===targetRole;
        if(correct) await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]);
        const winner=determineWinner({players:(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,correct,winner: winner||null};
      }
      else throw fail('نقش شما در این شب توانایی فعالی ندارد.',403);

      if(hasActed(voteType)) throw fail('این عملیات را امشب قبلاً ثبت کرده‌اید.');
      await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType});
      if(voteType==='sniper_shot'||voteType==='gunner_shot') await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType});
      await addEvent(client,roomcode,userId,'night_action_submitted',{ability:voteType,targetId});
      return {success:true,message:'عملیات شب ثبت شد.'};
    });
  }

  async function submitVote(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه رأی ندارد.',403);
      const voterRow=players.find(p=>p.user_id===userId);
      if(!voterRow?.can_vote) throw fail('حق رأی این بازیکن غیرفعال است.',403);
      const targetId=String(input.targetUserId||'').trim();
      const phase=room.current_phase;
      if(!['voting','finalVoting'].includes(phase)) throw fail('اکنون زمان ثبت رأی نیست.',409);
      if(!isAlive(players,targetId)) throw fail('هدف رأی معتبر نیست.');
      if(targetId===userId) throw fail('نمی‌توانی به خودت رأی بدهی.');
      const round=phaseRound(room);
      let voteType='nomination';
      if(phase==='defense') voteType='defense_vote';
      if(phase==='finalVoting'){
        voteType='final_elimination';
        const marker=await client.query("SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]);
        if(!marker.rows[0]||marker.rows[0].target_id!==targetId) throw fail('رأی نهایی فقط برای نامزد دفاعیه ثبت می‌شود.');
      }
      await insertVote(client,{roomcode,voterId:userId,targetId,phase,roundKey:round,voteType});
      await addEvent(client,roomcode,userId,'vote_submitted',{phase,targetId,voteType});
      return {success:true};
    });
  }

  async function advancePhase(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const started=new Date(room.phase_started_at).getTime();
      const elapsed=clock().getTime()-started;
      if(!Number.isFinite(started)||elapsed<Number(room.phase_duration)*1000) {
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor(elapsed/1000));
        throw Object.assign(fail(`هنوز ${remaining} ثانیه باقی مانده است.`,409),{remainingSeconds:remaining});
      }
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      const history=await getHistory(client,roomcode);
      const votes=await getRoundVotes(client,room);
      let next='';
      if(room.current_phase==='night'){
        const nostradamus=roles.find(r=>r.role==='nostradamus');
        const firstNightOpen=history.some(h=>h.voteType==='nostradamus_first_night_started')&&!history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(firstNightOpen&&nostradamus&&isAlive(players,nostradamus.userId)){
          const checks=history.filter(h=>h.voterId===nostradamus.userId&&String(h.voteType).startsWith('nostradamus_check_'));
          if(checks.length!==3) throw fail('نوستراداموس باید هر سه استعلام شب اول را کامل کند.');
          if(!history.some(h=>h.voterId===nostradamus.userId&&h.voteType==='nostradamus_alignment')){
            const mafiaResults=checks.filter(h=>String(h.voteType).endsWith('_mafia')).length;
            const team=mafiaResults>checks.length-mafiaResults?'mafia':'citizens';
            await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
          }
        }
        const result=resolveNight({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles,actions:votes,history});
        for(const targetId of result.eliminated) await client.query(
          'UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]
        );
        for(const targetId of result.armorBroken) await insertVote(client,{roomcode,voterId:targetId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'armor_broken'});
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&result.blocked.includes(jack.userId)) {
          await client.query(
            "DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='abilityHistory' AND voter_id=$2 AND vote_type LIKE 'jack_curse:%' AND round_key=$3",
            [roomcode,jack.userId,phaseRound(room)]
          );
        }
        await addEvent(client,roomcode,userId,'night_resolved',{eliminated:result.eliminated,events:result.events});
        const updatedPlayers=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
        const winner=determineWinner({players:updatedPlayers,roles,history:await getHistory(client,roomcode)});
        if(winner){
          await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
          return {success:true,phase:'finished',winner,eliminated:result.eliminated};
        }
        if(firstNightOpen&&nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nostradamus.userId,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_closed'});
        next='discussion';
        const alive=updatedPlayers.filter(p=>p.isAlive);
        const prev=alive.findIndex(p=>p.UserId===room.current_speaker_id);
        const speaker=alive.length?alive[(prev+1+alive.length)%alive.length].UserId:'';
        await client.query('UPDATE mafiaman.game_rooms SET current_speaker_id=$2 WHERE roomcode=$1',[roomcode,speaker]);
      } else if(room.current_phase==='discussion') next='voting';
      else if(room.current_phase==='voting'){
        const living=players.filter(p=>p.is_alive);
        const valid=votes.filter(v=>v.voteType==='nomination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote)&&living.some(p=>p.user_id===v.targetId));
        const latest=new Map();
        for(const v of valid){const prev=latest.get(v.voterId);if(!prev||new Date(v.created_at)>=new Date(prev.created_at))latest.set(v.voterId,v);}
        const candidate=countVotes([...latest.values()]).winner;
        if(!candidate) next='night';
        else{
          await insertVote(client,{roomcode,voterId:userId,targetId:candidate,phase:'defense',roundKey:phaseRound(room),voteType:'defense_target',payload:{system:true}});
          next='defense';
        }
      } else if(room.current_phase==='defense') next='finalVoting';
      else if(room.current_phase==='finalVoting'){
        const living=players.filter(p=>p.is_alive);
        const candidateResult=await client.query(
          "SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]
        );
        const candidate=candidateResult.rows[0]?.target_id;
        const finalVotes=votes.filter(v=>v.phase==='finalVoting'&&v.targetId===candidate&&v.voteType==='final_elimination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote));
        const required=finalVoteThreshold(living.length);
        if(candidate&&finalVotes.length>=required){
          await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false WHERE roomcode=$1 AND user_id=$2',[roomcode,candidate]);
          await addEvent(client,roomcode,userId,'player_executed',{targetId:candidate,votes:finalVotes.length,required});
          const after=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
          const winner=determineWinner({players:after,roles,history:await getHistory(client,roomcode)});
          if(winner){
            await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
            return {success:true,phase:'finished',winner,eliminated:[candidate]};
          }
        }
        await client.query("DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase IN ('voting','defense','finalVoting')",[roomcode]);
        next='night';
      } else throw fail('مرحله فعلی قابل انتقال نیست.',409);

      const duration=PHASE_SECONDS[next]||60;
      const nextStarted=clock();
      await client.query(
        'UPDATE mafiaman.game_rooms SET current_phase=$2,phase_duration=$3,phase_started_at=$4,is_paused=false WHERE roomcode=$1',
        [roomcode,next,duration,nextStarted]
      );
      if(next==='night'){
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&isAlive((await roomPlayers(client,roomcode)),jack.userId)) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(nextStarted),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(nextStarted)});
      }
      await addEvent(client,roomcode,userId,'phase_changed',{phase:next,duration});
      return {success:true,phase:next,duration};
    });
  }

  async function pauseGame(userId,roomcode,paused) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId&&room.assistant_moderator_id!==userId) throw fail('فقط میزبان یا کمک‌گرداننده اجازه توقف بازی را دارد.',403);
      if(room.status!=='active') throw fail('بازی فعال نیست.',409);
      if(!!paused===!!room.is_paused) return {success:true,isPaused:!!room.is_paused};
      if(paused){
        const started=new Date(room.phase_started_at).getTime();
        if(!Number.isFinite(started)) throw fail('زمان مرحله معتبر نیست.');
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor((clock().getTime()-started)/1000));
        await client.query('UPDATE mafiaman.game_rooms SET is_paused=true,phase_duration=$2 WHERE roomcode=$1',[roomcode,remaining]);
        await addEvent(client,roomcode,userId,'game_paused',{remainingSeconds:remaining});
        return {success:true,isPaused:true,remainingSeconds:remaining};
      }
      await client.query('UPDATE mafiaman.game_rooms SET is_paused=false,phase_started_at=$2 WHERE roomcode=$1',[roomcode,clock()]);
      await addEvent(client,roomcode,userId,'game_resumed');
      return {success:true,isPaused:false};
    });
  }

  async function dispatch(userId,action,body={}) {
    if(!userId) throw fail('ابتدا وارد حساب شو.',401);
    const roomcode=String(body.roomcode||'').trim().toUpperCase();
    switch(action){
      case 'createRoom': return createRoom(userId,body);
      case 'listRooms': return listRooms(userId,String(body.roomType||'friendly'));
      case 'joinRoom': if(!roomcode) throw fail('کد اتاق الزامی است.'); return joinRoom(userId,roomcode,body);
      case 'leaveRoom': return leaveRoom(userId,roomcode);
      case 'setReady': return setReady(userId,roomcode,body.isReady);
      case 'setAssistantModerator': return setAssistantModerator(userId,roomcode,body.targetUserId);
      case 'sendMessage': return sendMessage(userId,roomcode,body);
      case 'getState': return getState(userId,roomcode);
      case 'spectate': return spectate(userId,roomcode,body);
      case 'startGame': return startGame(userId,roomcode);
      case 'nightAction': return nightAction(userId,roomcode,body);
      case 'submitVote': return submitVote(userId,roomcode,body);
      case 'advancePhase': return advancePhase(userId,roomcode);
      case 'pauseGame': return pauseGame(userId,roomcode,body.isPaused);
      default: throw fail('عملیات بازی شناخته‌شده نیست.',404);
    }
  }

  return { dispatch, createRoom, listRooms, joinRoom, leaveRoom, setReady, setAssistantModerator, sendMessage, spectate, getState, startGame, nightAction, submitVote, advancePhase, pauseGame };
}
+(values.length-1)+' AND user_id=
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی می‌تواند کمک‌گرداننده تعیین کند.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('تغییر کمک‌گرداننده پس از شروع بازی مجاز نیست.',409);
      const target=String(targetUserId||'').trim();
      if(target){
        const {rows}=await client.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,target]);
        if(!rows.length) throw fail('کمک‌گرداننده باید عضو همین اتاق باشد.');
      }
      await client.query('UPDATE mafiaman.game_rooms SET assistant_moderator_id=$2 WHERE roomcode=$1',[roomcode,target||null]);
      await addEvent(client,roomcode,userId,'assistant_moderator_changed',{targetUserId:target||null});
      return {success:true,assistantModeratorId:target||null};
    });
  }

  async function sendMessage(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(!['waiting','lobby'].includes(room.status)) throw fail('گفت‌وگوی متنی بازیکنان پس از شروع بازی غیرفعال است.',403);
      const content=String(input.content||'').trim();
      if(!content||content.length>500) throw fail('متن پیام باید بین ۱ تا ۵۰۰ نویسه باشد.');
      const {rows:profile}=await client.query('SELECT username FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1',[userId]);
      const name=String(profile[0]?.username||'بازیکن').slice(0,40);
      const {rows}=await client.query(
        `INSERT INTO mafiaman.game_messages(roomcode,user_id,display_name,message_type,content)
         VALUES($1,$2,$3,'chat',$4) RETURNING id,created_at`,
        [roomcode,userId,name,content]
      );
      return {success:true,message:{id:rows[0].id,userId,displayName:name,messageType:'chat',content,createdAt:rows[0].created_at}};
    });
  }

  async function startGame(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی اجازه شروع بازی دارد.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('بازی قبلاً شروع شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(players.length<4 || players.length>12) throw fail('تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.');
      const ready=players.filter(p=>p.is_ready);
      if(ready.length!==players.length) throw fail(`همه بازیکنان باید آماده باشند. آماده: ${ready.length} از ${players.length}`);
      const assignments=assignRoles(players.map(p=>({userId:p.user_id})),room.scenario);
      await client.query('DELETE FROM mafiaman.game_player_roles WHERE roomcode=$1',[roomcode]);
      for(const a of assignments) await client.query(
        'INSERT INTO mafiaman.game_player_roles(roomcode,user_id,role,is_revealed) VALUES($1,$2,$3,false)',
        [roomcode,a.userId,a.role]
      );
      await client.query(
        `UPDATE mafiaman.game_room_players SET is_alive=true,is_silenced=false,can_vote=true,is_ready=true
         WHERE roomcode=$1`,[roomcode]
      );
      await client.query('DELETE FROM mafiaman.game_votes WHERE roomcode=$1',[roomcode]);
      const started=clock();
      const nostradamus=assignments.find(a=>a.role==='nostradamus');
      const jack=assignments.find(a=>a.role==='jack');
      if(nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_started'});
      if(jack) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(started)});
      await client.query(
        `UPDATE mafiaman.game_rooms SET status='active',current_phase='night',
         phase_duration=$2,phase_started_at=$3,is_paused=false,winner=NULL,current_speaker_id=NULL
         WHERE roomcode=$1`,[roomcode,PHASE_SECONDS.night,started]
      );
      await addEvent(client,roomcode,userId,'game_started',{playerCount:players.length,scenario:room.scenario});
      return {success:true,phase:'night',playerCount:players.length};
    });
  }

  async function nightAction(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.current_phase!=='night'||room.is_paused) throw fail('اکنون زمان عملیات شب نیست.',409);
      const started=new Date(room.phase_started_at).getTime();
      if(!Number.isFinite(started)||clock().getTime()-started>=Number(room.phase_duration)*1000) throw fail('زمان عملیات شب تمام شده است.',409);
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه عملیات ندارد.',403);
      const role=roleOf(roles,userId);
      const targetId=String(input.targetUserId || '').trim();
      const ability=String(input.ability || '').trim();
      const target=players.find(p=>p.user_id===targetId&&p.is_alive);
      const targetRole=roleOf(roles,targetId);
      const round=phaseRound(room);
      const history=await getHistory(client,roomcode);
      const actions=await getRoundVotes(client,room);
      const hasActed=type=>actions.some(a=>a.voterId===userId&&a.voteType===type);
      const used=type=>history.some(h=>h.voterId===userId&&h.voteType===type);

      if(role==='nostradamus'&&(ability==='nostradamus_check'||ability==='nostradamus_choose')){
        const first=history.some(h=>h.voteType==='nostradamus_first_night_started');
        const closed=history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(!first||closed) throw fail('توانایی نوستراداموس فقط در شب اول قابل استفاده است.');
        const checks=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('nostradamus_check_'));
        if(ability==='nostradamus_check'){
          if(checks.length>=3||!target||targetId===userId||!targetRole||checks.some(h=>h.targetId===targetId)) throw fail('سه بازیکن زنده و متفاوت از خودت را انتخاب کن.');
          const result=targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)?'mafia':'citizens';
          await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:`nostradamus_check_${checks.length+1}_${result}`});
          return {success:true,targetUserId:targetId,result,checksCompleted:checks.length+1};
        }
        const team=String(input.team||'');
        if(checks.length!==3||!['mafia','citizens'].includes(team)||used('nostradamus_alignment')) throw fail('ابتدا سه استعلام را کامل کن و سپس تیم را یک‌بار انتخاب کن.');
        await insertVote(client,{roomcode,voterId:userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
        return {success:true,alignment:team};
      }

      if(!target||!targetRole||!KNOWN_ROLES.has(targetRole)) throw fail('هدف انتخاب‌شده معتبر نیست.');
      if(targetId===userId&&role!=='doctor') throw fail('فقط دکتر می‌تواند خودش را نجات دهد.');
      if(MAFIA_ROLES.includes(role)&&MAFIA_ROLES.includes(targetRole)) throw fail('نمی‌توانید هم‌تیمی خود را هدف بگیرید.');

      let voteType='';
      if(['godfather','mafia','recruited_mafia'].includes(role)) voteType='night_kill';
      else if(role==='doctor') voteType='doctor_save';
      else if(role==='guard'){if(targetId===userId) throw fail('نگهبان نمی‌تواند خودش را محافظت کند.');voteType='guard_save';}
      else if(role==='detective'){
        if(hasActed('detective_check')) throw fail('امشب قبلاً استعلام گرفته‌اید.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType:'detective_check'});
        return {success:true,targetUserId:targetId,isMafia:targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)};
      }
      else if(role==='sniper'){
        if(used('sniper_shot')) throw fail('تک‌تیرانداز فقط یک بار در بازی شلیک می‌کند.');
        voteType='sniper_shot';
      }
      else if(role==='negotiator'){
        if(ability!=='recruit'||used('negotiator_recruit')) throw fail('توانایی جذب قبلاً استفاده شده یا درخواست معتبر نیست.');
        if(!['citizen','armored'].includes(targetRole)) throw fail('فقط شهروند یا زره‌پوش واجد شرایط جذب است.');
        const deadMafia=roles.some(r=>MAFIA_ROLES.includes(r.role)&&players.some(p=>p.user_id===r.userId&&!p.is_alive));
        if(!deadMafia) throw fail('جذب پس از حذف یکی از اعضای مافیا فعال می‌شود.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'negotiator_recruit'});
        await client.query('UPDATE mafiaman.game_player_roles SET role=$3 WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId,'recruited_mafia']);
        await addEvent(client,roomcode,userId,'player_recruited',{targetId});
        const winner=determineWinner({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,winner:winner||null,message:'جذب بازیکن انجام شد.'};
      }
      else if(role==='hostage_taker'){
        if(hasActed('hostage_taker_block')) throw fail('امشب عملیات گروگان‌گیری را انجام داده‌اید.');
        const previous=history.filter(h=>h.voterId===userId&&h.voteType==='hostage_taker_block').at(-1);
        if(previous?.targetId===targetId) throw fail('نمی‌توانید در دو شب متوالی یک بازیکن را هدف بگیرید.');
        voteType='hostage_taker_block';
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:'hostage_taker_block'});
      }
      else if(role==='jack'){
        const curseType='jack_curse:'+round;
        if(history.some(h=>h.voterId===userId&&h.voteType===curseType)) throw fail('طلسم این شب را قبلاً ثبت کرده‌ای.');
        const previousRound=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('jack_round:')&&h.voteType!=='jack_round:'+round).at(-1);
        if(previousRound){
          const previousCurse=history.find(h=>h.voterId===userId&&h.voteType==='jack_curse:'+previousRound.voteType.slice('jack_round:'.length));
          if(previousCurse?.targetId===targetId) throw fail('نمی‌توانی یک بازیکن را در دو شب متوالی طلسم کنی.');
        }
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:curseType});
        return {success:true,message:'طلسم ثبت شد.'};
      }
      else if(role==='gunner'){
        if(ability==='gunner_shoot'){
          const gotGun=actions.some(a=>a.voteType==='gunner_give'&&a.targetId===userId);
          if(!gotGun||used('gunner_shot')||hasActed('gunner_shot')) throw fail('اسلحه فعالی ندارید یا قبلاً شلیک کرده‌اید.');
          voteType='gunner_shot';
        }else{
          if(hasActed('gunner_give')||targetId===userId) throw fail('توزیع اسلحه امشب قبلاً انجام شده یا هدف نامعتبر است.');
          voteType='gunner_give';
        }
      }
      else if(role==='nato'){
        if(ability!=='nato_guess'||used('nato_guess')) throw fail('حدس ناتو فقط یک بار در بازی قابل استفاده است.');
        const guess=String(input.guessRole||'');
        if(!KNOWN_ROLES.has(guess)) throw fail('نقش حدس‌زده‌شده معتبر نیست.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'nato_guess',payload:{guess}});
        const correct=guess===targetRole;
        if(correct) await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]);
        const winner=determineWinner({players:(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,correct,winner: winner||null};
      }
      else throw fail('نقش شما در این شب توانایی فعالی ندارد.',403);

      if(hasActed(voteType)) throw fail('این عملیات را امشب قبلاً ثبت کرده‌اید.');
      await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType});
      if(voteType==='sniper_shot'||voteType==='gunner_shot') await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType});
      await addEvent(client,roomcode,userId,'night_action_submitted',{ability:voteType,targetId});
      return {success:true,message:'عملیات شب ثبت شد.'};
    });
  }

  async function submitVote(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه رأی ندارد.',403);
      const voterRow=players.find(p=>p.user_id===userId);
      if(!voterRow?.can_vote) throw fail('حق رأی این بازیکن غیرفعال است.',403);
      const targetId=String(input.targetUserId||'').trim();
      const phase=room.current_phase;
      if(!['voting','finalVoting'].includes(phase)) throw fail('اکنون زمان ثبت رأی نیست.',409);
      if(!isAlive(players,targetId)) throw fail('هدف رأی معتبر نیست.');
      if(targetId===userId) throw fail('نمی‌توانی به خودت رأی بدهی.');
      const round=phaseRound(room);
      let voteType='nomination';
      if(phase==='defense') voteType='defense_vote';
      if(phase==='finalVoting'){
        voteType='final_elimination';
        const marker=await client.query("SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]);
        if(!marker.rows[0]||marker.rows[0].target_id!==targetId) throw fail('رأی نهایی فقط برای نامزد دفاعیه ثبت می‌شود.');
      }
      await insertVote(client,{roomcode,voterId:userId,targetId,phase,roundKey:round,voteType});
      await addEvent(client,roomcode,userId,'vote_submitted',{phase,targetId,voteType});
      return {success:true};
    });
  }

  async function advancePhase(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const started=new Date(room.phase_started_at).getTime();
      const elapsed=clock().getTime()-started;
      if(!Number.isFinite(started)||elapsed<Number(room.phase_duration)*1000) {
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor(elapsed/1000));
        throw Object.assign(fail(`هنوز ${remaining} ثانیه باقی مانده است.`,409),{remainingSeconds:remaining});
      }
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      const history=await getHistory(client,roomcode);
      const votes=await getRoundVotes(client,room);
      let next='';
      if(room.current_phase==='night'){
        const nostradamus=roles.find(r=>r.role==='nostradamus');
        const firstNightOpen=history.some(h=>h.voteType==='nostradamus_first_night_started')&&!history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(firstNightOpen&&nostradamus&&isAlive(players,nostradamus.userId)){
          const checks=history.filter(h=>h.voterId===nostradamus.userId&&String(h.voteType).startsWith('nostradamus_check_'));
          if(checks.length!==3) throw fail('نوستراداموس باید هر سه استعلام شب اول را کامل کند.');
          if(!history.some(h=>h.voterId===nostradamus.userId&&h.voteType==='nostradamus_alignment')){
            const mafiaResults=checks.filter(h=>String(h.voteType).endsWith('_mafia')).length;
            const team=mafiaResults>checks.length-mafiaResults?'mafia':'citizens';
            await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
          }
        }
        const result=resolveNight({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles,actions:votes,history});
        for(const targetId of result.eliminated) await client.query(
          'UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]
        );
        for(const targetId of result.armorBroken) await insertVote(client,{roomcode,voterId:targetId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'armor_broken'});
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&result.blocked.includes(jack.userId)) {
          await client.query(
            "DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='abilityHistory' AND voter_id=$2 AND vote_type LIKE 'jack_curse:%' AND round_key=$3",
            [roomcode,jack.userId,phaseRound(room)]
          );
        }
        await addEvent(client,roomcode,userId,'night_resolved',{eliminated:result.eliminated,events:result.events});
        const updatedPlayers=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
        const winner=determineWinner({players:updatedPlayers,roles,history:await getHistory(client,roomcode)});
        if(winner){
          await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
          return {success:true,phase:'finished',winner,eliminated:result.eliminated};
        }
        if(firstNightOpen&&nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nostradamus.userId,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_closed'});
        next='discussion';
        const alive=updatedPlayers.filter(p=>p.isAlive);
        const prev=alive.findIndex(p=>p.UserId===room.current_speaker_id);
        const speaker=alive.length?alive[(prev+1+alive.length)%alive.length].UserId:'';
        await client.query('UPDATE mafiaman.game_rooms SET current_speaker_id=$2 WHERE roomcode=$1',[roomcode,speaker]);
      } else if(room.current_phase==='discussion') next='voting';
      else if(room.current_phase==='voting'){
        const living=players.filter(p=>p.is_alive);
        const valid=votes.filter(v=>v.voteType==='nomination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote)&&living.some(p=>p.user_id===v.targetId));
        const latest=new Map();
        for(const v of valid){const prev=latest.get(v.voterId);if(!prev||new Date(v.created_at)>=new Date(prev.created_at))latest.set(v.voterId,v);}
        const candidate=countVotes([...latest.values()]).winner;
        if(!candidate) next='night';
        else{
          await insertVote(client,{roomcode,voterId:userId,targetId:candidate,phase:'defense',roundKey:phaseRound(room),voteType:'defense_target',payload:{system:true}});
          next='defense';
        }
      } else if(room.current_phase==='defense') next='finalVoting';
      else if(room.current_phase==='finalVoting'){
        const living=players.filter(p=>p.is_alive);
        const candidateResult=await client.query(
          "SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]
        );
        const candidate=candidateResult.rows[0]?.target_id;
        const finalVotes=votes.filter(v=>v.phase==='finalVoting'&&v.targetId===candidate&&v.voteType==='final_elimination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote));
        const required=finalVoteThreshold(living.length);
        if(candidate&&finalVotes.length>=required){
          await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false WHERE roomcode=$1 AND user_id=$2',[roomcode,candidate]);
          await addEvent(client,roomcode,userId,'player_executed',{targetId:candidate,votes:finalVotes.length,required});
          const after=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
          const winner=determineWinner({players:after,roles,history:await getHistory(client,roomcode)});
          if(winner){
            await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
            return {success:true,phase:'finished',winner,eliminated:[candidate]};
          }
        }
        await client.query("DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase IN ('voting','defense','finalVoting')",[roomcode]);
        next='night';
      } else throw fail('مرحله فعلی قابل انتقال نیست.',409);

      const duration=PHASE_SECONDS[next]||60;
      const nextStarted=clock();
      await client.query(
        'UPDATE mafiaman.game_rooms SET current_phase=$2,phase_duration=$3,phase_started_at=$4,is_paused=false WHERE roomcode=$1',
        [roomcode,next,duration,nextStarted]
      );
      if(next==='night'){
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&isAlive((await roomPlayers(client,roomcode)),jack.userId)) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(nextStarted),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(nextStarted)});
      }
      await addEvent(client,roomcode,userId,'phase_changed',{phase:next,duration});
      return {success:true,phase:next,duration};
    });
  }

  async function pauseGame(userId,roomcode,paused) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId&&room.assistant_moderator_id!==userId) throw fail('فقط میزبان یا کمک‌گرداننده اجازه توقف بازی را دارد.',403);
      if(room.status!=='active') throw fail('بازی فعال نیست.',409);
      if(!!paused===!!room.is_paused) return {success:true,isPaused:!!room.is_paused};
      if(paused){
        const started=new Date(room.phase_started_at).getTime();
        if(!Number.isFinite(started)) throw fail('زمان مرحله معتبر نیست.');
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor((clock().getTime()-started)/1000));
        await client.query('UPDATE mafiaman.game_rooms SET is_paused=true,phase_duration=$2 WHERE roomcode=$1',[roomcode,remaining]);
        await addEvent(client,roomcode,userId,'game_paused',{remainingSeconds:remaining});
        return {success:true,isPaused:true,remainingSeconds:remaining};
      }
      await client.query('UPDATE mafiaman.game_rooms SET is_paused=false,phase_started_at=$2 WHERE roomcode=$1',[roomcode,clock()]);
      await addEvent(client,roomcode,userId,'game_resumed');
      return {success:true,isPaused:false};
    });
  }

  async function dispatch(userId,action,body={}) {
    if(!userId) throw fail('ابتدا وارد حساب شو.',401);
    const roomcode=String(body.roomcode||'').trim().toUpperCase();
    switch(action){
      case 'createRoom': return createRoom(userId,body);
      case 'listRooms': return listRooms(userId,String(body.roomType||'friendly'));
      case 'joinRoom': if(!roomcode) throw fail('کد اتاق الزامی است.'); return joinRoom(userId,roomcode,body);
      case 'leaveRoom': return leaveRoom(userId,roomcode);
      case 'setReady': return setReady(userId,roomcode,body.isReady);
      case 'setAssistantModerator': return setAssistantModerator(userId,roomcode,body.targetUserId);
      case 'sendMessage': return sendMessage(userId,roomcode,body);
      case 'getState': return getState(userId,roomcode);
      case 'spectate': return spectate(userId,roomcode,body);
      case 'startGame': return startGame(userId,roomcode);
      case 'nightAction': return nightAction(userId,roomcode,body);
      case 'submitVote': return submitVote(userId,roomcode,body);
      case 'advancePhase': return advancePhase(userId,roomcode);
      case 'pauseGame': return pauseGame(userId,roomcode,body.isPaused);
      default: throw fail('عملیات بازی شناخته‌شده نیست.',404);
    }
  }

  return { dispatch, createRoom, listRooms, joinRoom, leaveRoom, setReady, setAssistantModerator, sendMessage, spectate, getState, startGame, nightAction, submitVote, advancePhase, pauseGame };
}
+values.length,values);
      return {success:true};
    });
  }

  async function publishNarration(userId,roomcode,content) {
    content=String(content||'').trim().slice(0,500);
    if(!content) throw fail('متن روایت خالی است.');
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId&&room.assistant_moderator_id!==userId) throw fail('فقط میزبان یا کمک‌گرداننده اجازه ثبت روایت دارد.',403);
      const {rows}=await client.query(
        `INSERT INTO mafiaman.game_messages(roomcode,user_id,display_name,message_type,content)
         VALUES($1,$2,'راوی هوشمند','narrator',$3) RETURNING id`,
        [roomcode,userId,content]
      );
      return {success:true,messageId:rows[0].id};
    });
  }
  async function listNarration(userId,roomcode) {
    await inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
    });
    const {rows}=await pool.query(
      `SELECT id,content,created_at AS "createdAt" FROM mafiaman.game_messages
       WHERE roomcode=$1 AND message_type='narrator' ORDER BY created_at DESC LIMIT 60`,[roomcode]
    );
    return {success:true,messages:rows.reverse()};
  }
  async function closeRoom(userId,roomcode,expiredOnly=false) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId){
        if(!expiredOnly) throw fail('فقط میزبان می‌تواند اتاق را ببندد.',403);
        const member=await roomMember(client,roomcode,userId);
        if(!member) throw fail('فقط میزبان یا عضو اتاق می‌تواند لابی منقضی را ببندد.',403);
      }
      if(!['waiting','lobby'].includes(room.status)) return {success:true,closed:false};
      if(expiredOnly&&clock().getTime()-new Date(room.created_at).getTime()<30*60*1000) return {success:true,closed:false};
      const players=await roomPlayers(client,roomcode);
      if(!expiredOnly&&players.length) throw fail('برای بستن اتاق، ابتدا بازیکنان باید خارج شوند.',409);
      await client.query("UPDATE mafiaman.game_rooms SET status='closed',current_phase='finished',is_paused=true,assistant_moderator_id=NULL,current_speaker_id=NULL WHERE roomcode=$1",[roomcode]);
      if(expiredOnly) await client.query('DELETE FROM mafiaman.game_room_players WHERE roomcode=$1',[roomcode]);
      await addEvent(client,roomcode,userId,'room_closed',{expired:expiredOnly});
      return {success:true,closed:true};
    });
  }
  async function getRoomSnapshot(userId,roomcode) {
    const {rows}=await pool.query('SELECT status,host_id FROM mafiaman.game_rooms WHERE roomcode=$1',[roomcode]);
    if(!rows[0]) throw fail('اتاق پیدا نشد.',404);
    if(rows[0].status==='closed') return {success:true,room:{roomcode,status:'closed'},players:[]};
    return getState(userId,roomcode);
  }

  async function setAssistantModerator(userId,roomcode,targetUserId) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی می‌تواند کمک‌گرداننده تعیین کند.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('تغییر کمک‌گرداننده پس از شروع بازی مجاز نیست.',409);
      const target=String(targetUserId||'').trim();
      if(target){
        const {rows}=await client.query('SELECT 1 FROM mafiaman.game_room_players WHERE roomcode=$1 AND user_id=$2',[roomcode,target]);
        if(!rows.length) throw fail('کمک‌گرداننده باید عضو همین اتاق باشد.');
      }
      await client.query('UPDATE mafiaman.game_rooms SET assistant_moderator_id=$2 WHERE roomcode=$1',[roomcode,target||null]);
      await addEvent(client,roomcode,userId,'assistant_moderator_changed',{targetUserId:target||null});
      return {success:true,assistantModeratorId:target||null};
    });
  }

  async function sendMessage(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(!['waiting','lobby'].includes(room.status)) throw fail('گفت‌وگوی متنی بازیکنان پس از شروع بازی غیرفعال است.',403);
      const content=String(input.content||'').trim();
      if(!content||content.length>500) throw fail('متن پیام باید بین ۱ تا ۵۰۰ نویسه باشد.');
      const {rows:profile}=await client.query('SELECT username FROM mafiaman.profiles WHERE user_id=$1 LIMIT 1',[userId]);
      const name=String(profile[0]?.username||'بازیکن').slice(0,40);
      const {rows}=await client.query(
        `INSERT INTO mafiaman.game_messages(roomcode,user_id,display_name,message_type,content)
         VALUES($1,$2,$3,'chat',$4) RETURNING id,created_at`,
        [roomcode,userId,name,content]
      );
      return {success:true,message:{id:rows[0].id,userId,displayName:name,messageType:'chat',content,createdAt:rows[0].created_at}};
    });
  }

  async function startGame(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId) throw fail('فقط میزبان اصلی اجازه شروع بازی دارد.',403);
      if(!['waiting','lobby'].includes(room.status)) throw fail('بازی قبلاً شروع شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(players.length<4 || players.length>12) throw fail('تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.');
      const ready=players.filter(p=>p.is_ready);
      if(ready.length!==players.length) throw fail(`همه بازیکنان باید آماده باشند. آماده: ${ready.length} از ${players.length}`);
      const assignments=assignRoles(players.map(p=>({userId:p.user_id})),room.scenario);
      await client.query('DELETE FROM mafiaman.game_player_roles WHERE roomcode=$1',[roomcode]);
      for(const a of assignments) await client.query(
        'INSERT INTO mafiaman.game_player_roles(roomcode,user_id,role,is_revealed) VALUES($1,$2,$3,false)',
        [roomcode,a.userId,a.role]
      );
      await client.query(
        `UPDATE mafiaman.game_room_players SET is_alive=true,is_silenced=false,can_vote=true,is_ready=true
         WHERE roomcode=$1`,[roomcode]
      );
      await client.query('DELETE FROM mafiaman.game_votes WHERE roomcode=$1',[roomcode]);
      const started=clock();
      const nostradamus=assignments.find(a=>a.role==='nostradamus');
      const jack=assignments.find(a=>a.role==='jack');
      if(nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_started'});
      if(jack) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(started),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(started)});
      await client.query(
        `UPDATE mafiaman.game_rooms SET status='active',current_phase='night',
         phase_duration=$2,phase_started_at=$3,is_paused=false,winner=NULL,current_speaker_id=NULL
         WHERE roomcode=$1`,[roomcode,PHASE_SECONDS.night,started]
      );
      await addEvent(client,roomcode,userId,'game_started',{playerCount:players.length,scenario:room.scenario});
      return {success:true,phase:'night',playerCount:players.length};
    });
  }

  async function nightAction(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.current_phase!=='night'||room.is_paused) throw fail('اکنون زمان عملیات شب نیست.',409);
      const started=new Date(room.phase_started_at).getTime();
      if(!Number.isFinite(started)||clock().getTime()-started>=Number(room.phase_duration)*1000) throw fail('زمان عملیات شب تمام شده است.',409);
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه عملیات ندارد.',403);
      const role=roleOf(roles,userId);
      const targetId=String(input.targetUserId || '').trim();
      const ability=String(input.ability || '').trim();
      const target=players.find(p=>p.user_id===targetId&&p.is_alive);
      const targetRole=roleOf(roles,targetId);
      const round=phaseRound(room);
      const history=await getHistory(client,roomcode);
      const actions=await getRoundVotes(client,room);
      const hasActed=type=>actions.some(a=>a.voterId===userId&&a.voteType===type);
      const used=type=>history.some(h=>h.voterId===userId&&h.voteType===type);

      if(role==='nostradamus'&&(ability==='nostradamus_check'||ability==='nostradamus_choose')){
        const first=history.some(h=>h.voteType==='nostradamus_first_night_started');
        const closed=history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(!first||closed) throw fail('توانایی نوستراداموس فقط در شب اول قابل استفاده است.');
        const checks=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('nostradamus_check_'));
        if(ability==='nostradamus_check'){
          if(checks.length>=3||!target||targetId===userId||!targetRole||checks.some(h=>h.targetId===targetId)) throw fail('سه بازیکن زنده و متفاوت از خودت را انتخاب کن.');
          const result=targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)?'mafia':'citizens';
          await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:`nostradamus_check_${checks.length+1}_${result}`});
          return {success:true,targetUserId:targetId,result,checksCompleted:checks.length+1};
        }
        const team=String(input.team||'');
        if(checks.length!==3||!['mafia','citizens'].includes(team)||used('nostradamus_alignment')) throw fail('ابتدا سه استعلام را کامل کن و سپس تیم را یک‌بار انتخاب کن.');
        await insertVote(client,{roomcode,voterId:userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
        return {success:true,alignment:team};
      }

      if(!target||!targetRole||!KNOWN_ROLES.has(targetRole)) throw fail('هدف انتخاب‌شده معتبر نیست.');
      if(targetId===userId&&role!=='doctor') throw fail('فقط دکتر می‌تواند خودش را نجات دهد.');
      if(MAFIA_ROLES.includes(role)&&MAFIA_ROLES.includes(targetRole)) throw fail('نمی‌توانید هم‌تیمی خود را هدف بگیرید.');

      let voteType='';
      if(['godfather','mafia','recruited_mafia'].includes(role)) voteType='night_kill';
      else if(role==='doctor') voteType='doctor_save';
      else if(role==='guard'){if(targetId===userId) throw fail('نگهبان نمی‌تواند خودش را محافظت کند.');voteType='guard_save';}
      else if(role==='detective'){
        if(hasActed('detective_check')) throw fail('امشب قبلاً استعلام گرفته‌اید.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType:'detective_check'});
        return {success:true,targetUserId:targetId,isMafia:targetRole!=='godfather'&&MAFIA_ROLES.includes(targetRole)};
      }
      else if(role==='sniper'){
        if(used('sniper_shot')) throw fail('تک‌تیرانداز فقط یک بار در بازی شلیک می‌کند.');
        voteType='sniper_shot';
      }
      else if(role==='negotiator'){
        if(ability!=='recruit'||used('negotiator_recruit')) throw fail('توانایی جذب قبلاً استفاده شده یا درخواست معتبر نیست.');
        if(!['citizen','armored'].includes(targetRole)) throw fail('فقط شهروند یا زره‌پوش واجد شرایط جذب است.');
        const deadMafia=roles.some(r=>MAFIA_ROLES.includes(r.role)&&players.some(p=>p.user_id===r.userId&&!p.is_alive));
        if(!deadMafia) throw fail('جذب پس از حذف یکی از اعضای مافیا فعال می‌شود.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'negotiator_recruit'});
        await client.query('UPDATE mafiaman.game_player_roles SET role=$3 WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId,'recruited_mafia']);
        await addEvent(client,roomcode,userId,'player_recruited',{targetId});
        const winner=determineWinner({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,winner:winner||null,message:'جذب بازیکن انجام شد.'};
      }
      else if(role==='hostage_taker'){
        if(hasActed('hostage_taker_block')) throw fail('امشب عملیات گروگان‌گیری را انجام داده‌اید.');
        const previous=history.filter(h=>h.voterId===userId&&h.voteType==='hostage_taker_block').at(-1);
        if(previous?.targetId===targetId) throw fail('نمی‌توانید در دو شب متوالی یک بازیکن را هدف بگیرید.');
        voteType='hostage_taker_block';
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:'hostage_taker_block'});
      }
      else if(role==='jack'){
        const curseType='jack_curse:'+round;
        if(history.some(h=>h.voterId===userId&&h.voteType===curseType)) throw fail('طلسم این شب را قبلاً ثبت کرده‌ای.');
        const previousRound=history.filter(h=>h.voterId===userId&&String(h.voteType).startsWith('jack_round:')&&h.voteType!=='jack_round:'+round).at(-1);
        if(previousRound){
          const previousCurse=history.find(h=>h.voterId===userId&&h.voteType==='jack_curse:'+previousRound.voteType.slice('jack_round:'.length));
          if(previousCurse?.targetId===targetId) throw fail('نمی‌توانی یک بازیکن را در دو شب متوالی طلسم کنی.');
        }
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:round,voteType:curseType});
        return {success:true,message:'طلسم ثبت شد.'};
      }
      else if(role==='gunner'){
        if(ability==='gunner_shoot'){
          const gotGun=actions.some(a=>a.voteType==='gunner_give'&&a.targetId===userId);
          if(!gotGun||used('gunner_shot')||hasActed('gunner_shot')) throw fail('اسلحه فعالی ندارید یا قبلاً شلیک کرده‌اید.');
          voteType='gunner_shot';
        }else{
          if(hasActed('gunner_give')||targetId===userId) throw fail('توزیع اسلحه امشب قبلاً انجام شده یا هدف نامعتبر است.');
          voteType='gunner_give';
        }
      }
      else if(role==='nato'){
        if(ability!=='nato_guess'||used('nato_guess')) throw fail('حدس ناتو فقط یک بار در بازی قابل استفاده است.');
        const guess=String(input.guessRole||'');
        if(!KNOWN_ROLES.has(guess)) throw fail('نقش حدس‌زده‌شده معتبر نیست.');
        await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'nato_guess',payload:{guess}});
        const correct=guess===targetRole;
        if(correct) await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]);
        const winner=determineWinner({players:(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles:await roomRoles(client,roomcode),history:await getHistory(client,roomcode)});
        if(winner) await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
        return {success:true,correct,winner: winner||null};
      }
      else throw fail('نقش شما در این شب توانایی فعالی ندارد.',403);

      if(hasActed(voteType)) throw fail('این عملیات را امشب قبلاً ثبت کرده‌اید.');
      await insertVote(client,{roomcode,voterId:userId,targetId,phase:'night',roundKey:round,voteType});
      if(voteType==='sniper_shot'||voteType==='gunner_shot') await insertVote(client,{roomcode,voterId:userId,targetId,phase:'abilityHistory',roundKey:'game',voteType});
      await addEvent(client,roomcode,userId,'night_action_submitted',{ability:voteType,targetId});
      return {success:true,message:'عملیات شب ثبت شد.'};
    });
  }

  async function submitVote(userId,roomcode,input={}) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const players=await roomPlayers(client,roomcode);
      if(!isAlive(players,userId)) throw fail('بازیکن حذف‌شده اجازه رأی ندارد.',403);
      const voterRow=players.find(p=>p.user_id===userId);
      if(!voterRow?.can_vote) throw fail('حق رأی این بازیکن غیرفعال است.',403);
      const targetId=String(input.targetUserId||'').trim();
      const phase=room.current_phase;
      if(!['voting','finalVoting'].includes(phase)) throw fail('اکنون زمان ثبت رأی نیست.',409);
      if(!isAlive(players,targetId)) throw fail('هدف رأی معتبر نیست.');
      if(targetId===userId) throw fail('نمی‌توانی به خودت رأی بدهی.');
      const round=phaseRound(room);
      let voteType='nomination';
      if(phase==='defense') voteType='defense_vote';
      if(phase==='finalVoting'){
        voteType='final_elimination';
        const marker=await client.query("SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]);
        if(!marker.rows[0]||marker.rows[0].target_id!==targetId) throw fail('رأی نهایی فقط برای نامزد دفاعیه ثبت می‌شود.');
      }
      await insertVote(client,{roomcode,voterId:userId,targetId,phase,roundKey:round,voteType});
      await addEvent(client,roomcode,userId,'vote_submitted',{phase,targetId,voteType});
      return {success:true};
    });
  }

  async function advancePhase(userId,roomcode) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      await assertRoomAccess(client,room,userId);
      if(room.status!=='active'||room.is_paused) throw fail('بازی فعال نیست یا متوقف شده است.',409);
      const started=new Date(room.phase_started_at).getTime();
      const elapsed=clock().getTime()-started;
      if(!Number.isFinite(started)||elapsed<Number(room.phase_duration)*1000) {
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor(elapsed/1000));
        throw Object.assign(fail(`هنوز ${remaining} ثانیه باقی مانده است.`,409),{remainingSeconds:remaining});
      }
      const players=await roomPlayers(client,roomcode), roles=await roomRoles(client,roomcode);
      const history=await getHistory(client,roomcode);
      const votes=await getRoundVotes(client,room);
      let next='';
      if(room.current_phase==='night'){
        const nostradamus=roles.find(r=>r.role==='nostradamus');
        const firstNightOpen=history.some(h=>h.voteType==='nostradamus_first_night_started')&&!history.some(h=>h.voteType==='nostradamus_first_night_closed');
        if(firstNightOpen&&nostradamus&&isAlive(players,nostradamus.userId)){
          const checks=history.filter(h=>h.voterId===nostradamus.userId&&String(h.voteType).startsWith('nostradamus_check_'));
          if(checks.length!==3) throw fail('نوستراداموس باید هر سه استعلام شب اول را کامل کند.');
          if(!history.some(h=>h.voterId===nostradamus.userId&&h.voteType==='nostradamus_alignment')){
            const mafiaResults=checks.filter(h=>String(h.voteType).endsWith('_mafia')).length;
            const team=mafiaResults>checks.length-mafiaResults?'mafia':'citizens';
            await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:team,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_alignment'});
          }
        }
        const result=resolveNight({players:players.map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive})),roles,actions:votes,history});
        for(const targetId of result.eliminated) await client.query(
          'UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false,is_silenced=false WHERE roomcode=$1 AND user_id=$2',[roomcode,targetId]
        );
        for(const targetId of result.armorBroken) await insertVote(client,{roomcode,voterId:targetId,targetId,phase:'abilityHistory',roundKey:'game',voteType:'armor_broken'});
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&result.blocked.includes(jack.userId)) {
          await client.query(
            "DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='abilityHistory' AND voter_id=$2 AND vote_type LIKE 'jack_curse:%' AND round_key=$3",
            [roomcode,jack.userId,phaseRound(room)]
          );
        }
        await addEvent(client,roomcode,userId,'night_resolved',{eliminated:result.eliminated,events:result.events});
        const updatedPlayers=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
        const winner=determineWinner({players:updatedPlayers,roles,history:await getHistory(client,roomcode)});
        if(winner){
          await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
          return {success:true,phase:'finished',winner,eliminated:result.eliminated};
        }
        if(firstNightOpen&&nostradamus) await insertVote(client,{roomcode,voterId:nostradamus.userId,targetId:nostradamus.userId,phase:'abilityHistory',roundKey:'game',voteType:'nostradamus_first_night_closed'});
        next='discussion';
        const alive=updatedPlayers.filter(p=>p.isAlive);
        const prev=alive.findIndex(p=>p.UserId===room.current_speaker_id);
        const speaker=alive.length?alive[(prev+1+alive.length)%alive.length].UserId:'';
        await client.query('UPDATE mafiaman.game_rooms SET current_speaker_id=$2 WHERE roomcode=$1',[roomcode,speaker]);
      } else if(room.current_phase==='discussion') next='voting';
      else if(room.current_phase==='voting'){
        const living=players.filter(p=>p.is_alive);
        const valid=votes.filter(v=>v.voteType==='nomination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote)&&living.some(p=>p.user_id===v.targetId));
        const latest=new Map();
        for(const v of valid){const prev=latest.get(v.voterId);if(!prev||new Date(v.created_at)>=new Date(prev.created_at))latest.set(v.voterId,v);}
        const candidate=countVotes([...latest.values()]).winner;
        if(!candidate) next='night';
        else{
          await insertVote(client,{roomcode,voterId:userId,targetId:candidate,phase:'defense',roundKey:phaseRound(room),voteType:'defense_target',payload:{system:true}});
          next='defense';
        }
      } else if(room.current_phase==='defense') next='finalVoting';
      else if(room.current_phase==='finalVoting'){
        const living=players.filter(p=>p.is_alive);
        const candidateResult=await client.query(
          "SELECT target_id FROM mafiaman.game_votes WHERE roomcode=$1 AND phase='defense' AND vote_type='defense_target' ORDER BY created_at DESC LIMIT 1",[roomcode]
        );
        const candidate=candidateResult.rows[0]?.target_id;
        const finalVotes=votes.filter(v=>v.phase==='finalVoting'&&v.targetId===candidate&&v.voteType==='final_elimination'&&living.some(p=>p.user_id===v.voterId&&p.can_vote));
        const required=finalVoteThreshold(living.length);
        if(candidate&&finalVotes.length>=required){
          await client.query('UPDATE mafiaman.game_room_players SET is_alive=false,can_vote=false WHERE roomcode=$1 AND user_id=$2',[roomcode,candidate]);
          await addEvent(client,roomcode,userId,'player_executed',{targetId:candidate,votes:finalVotes.length,required});
          const after=(await roomPlayers(client,roomcode)).map(p=>({...p,UserId:p.user_id,isAlive:p.is_alive}));
          const winner=determineWinner({players:after,roles,history:await getHistory(client,roomcode)});
          if(winner){
            await client.query("UPDATE mafiaman.game_rooms SET status='finished',current_phase='finished',winner=$2,is_paused=false WHERE roomcode=$1",[roomcode,winner]);
            return {success:true,phase:'finished',winner,eliminated:[candidate]};
          }
        }
        await client.query("DELETE FROM mafiaman.game_votes WHERE roomcode=$1 AND phase IN ('voting','defense','finalVoting')",[roomcode]);
        next='night';
      } else throw fail('مرحله فعلی قابل انتقال نیست.',409);

      const duration=PHASE_SECONDS[next]||60;
      const nextStarted=clock();
      await client.query(
        'UPDATE mafiaman.game_rooms SET current_phase=$2,phase_duration=$3,phase_started_at=$4,is_paused=false WHERE roomcode=$1',
        [roomcode,next,duration,nextStarted]
      );
      if(next==='night'){
        const jack=roles.find(r=>r.role==='jack');
        if(jack&&isAlive((await roomPlayers(client,roomcode)),jack.userId)) await insertVote(client,{roomcode,voterId:jack.userId,targetId:nowIso(nextStarted),phase:'abilityHistory',roundKey:'game',voteType:'jack_round:'+nowIso(nextStarted)});
      }
      await addEvent(client,roomcode,userId,'phase_changed',{phase:next,duration});
      return {success:true,phase:next,duration};
    });
  }

  async function pauseGame(userId,roomcode,paused) {
    return inTransaction(pool,async client=>{
      const room=await roomForUpdate(client,roomcode);
      if(room.host_id!==userId&&room.assistant_moderator_id!==userId) throw fail('فقط میزبان یا کمک‌گرداننده اجازه توقف بازی را دارد.',403);
      if(room.status!=='active') throw fail('بازی فعال نیست.',409);
      if(!!paused===!!room.is_paused) return {success:true,isPaused:!!room.is_paused};
      if(paused){
        const started=new Date(room.phase_started_at).getTime();
        if(!Number.isFinite(started)) throw fail('زمان مرحله معتبر نیست.');
        const remaining=Math.max(0,Number(room.phase_duration)-Math.floor((clock().getTime()-started)/1000));
        await client.query('UPDATE mafiaman.game_rooms SET is_paused=true,phase_duration=$2 WHERE roomcode=$1',[roomcode,remaining]);
        await addEvent(client,roomcode,userId,'game_paused',{remainingSeconds:remaining});
        return {success:true,isPaused:true,remainingSeconds:remaining};
      }
      await client.query('UPDATE mafiaman.game_rooms SET is_paused=false,phase_started_at=$2 WHERE roomcode=$1',[roomcode,clock()]);
      await addEvent(client,roomcode,userId,'game_resumed');
      return {success:true,isPaused:false};
    });
  }

  async function dispatch(userId,action,body={}) {
    if(!userId) throw fail('ابتدا وارد حساب شو.',401);
    const roomcode=String(body.roomcode||'').trim().toUpperCase();
    switch(action){
      case 'createRoom': return createRoom(userId,body);
      case 'listRooms': return listRooms(userId,String(body.roomType||'friendly'));
      case 'joinRoom': if(!roomcode) throw fail('کد اتاق الزامی است.'); return joinRoom(userId,roomcode,body);
      case 'leaveRoom': return leaveRoom(userId,roomcode);
      case 'setReady': return setReady(userId,roomcode,body.isReady);
      case 'setAssistantModerator': return setAssistantModerator(userId,roomcode,body.targetUserId);
      case 'sendMessage': return sendMessage(userId,roomcode,body);
      case 'getState': return getState(userId,roomcode);
      case 'spectate': return spectate(userId,roomcode,body);
      case 'startGame': return startGame(userId,roomcode);
      case 'nightAction': return nightAction(userId,roomcode,body);
      case 'submitVote': return submitVote(userId,roomcode,body);
      case 'advancePhase': return advancePhase(userId,roomcode);
      case 'pauseGame': return pauseGame(userId,roomcode,body.isPaused);
      default: throw fail('عملیات بازی شناخته‌شده نیست.',404);
    }
  }

  return { dispatch, createRoom, listRooms, joinRoom, leaveRoom, setReady, setAssistantModerator, sendMessage, spectate, getState, startGame, nightAction, submitVote, advancePhase, pauseGame };
}
