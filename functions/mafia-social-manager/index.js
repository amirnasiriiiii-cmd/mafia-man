
'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');
const { AccessToken, TrackSource } = require('livekit-server-sdk');
const requestContext = new AsyncLocalStorage();

const CONFIG = {
  endpoint: 'https://fra.cloud.appwrite.io/v1',
  projectId: '6b07ab18000a7a4b0bcc',
  databaseId: '6b07af6f000798319ab0',

  roomsTable: '6b07af9d00191c9f315e',
  playersTable: '6b07b22000258b36e472',
  votesTable: '6b0b64e800311c669e35',
  challengesTable: '6b0b65be0036f46d3263'
};

function makeId() {
  return randomUUID().replace(/-/g, '').slice(0, 20);
}

function clean(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function equalQuery(attribute, value) {
  return JSON.stringify({
    method: 'equal',
    attribute,
    values: [value]
  });
}

function getUserId(req) {
  const headers = req.headers || {};

  return (
    headers['x-appwrite-user-id'] ||
    headers['X-Appwrite-User-Id'] ||
    ''
  );
}

function getApiKey() {
  const key = requestContext.getStore()?.apiKey;

  if (!key) {
    throw new Error(
      'کلید API تنظیم نشده است. متغیر APPWRITE_API_KEY را در تنظیمات تابع قرار دهید.'
    );
  }

  return key;
}

async function api(path, options = {}) {
  const response = await fetch(CONFIG.endpoint + path, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Appwrite-Project': CONFIG.projectId,
      'X-Appwrite-Key': getApiKey()
    },
    body: options.body
      ? JSON.stringify(options.body)
      : undefined
  });

  const responseText = await response.text();
  let data = {};

  try {
    data = responseText ? JSON.parse(responseText) : {};
  } catch {
    data = { message: responseText };
  }

  if (!response.ok) {
    throw new Error(
      data.message || `Appwrite error ${response.status}`
    );
  }

  return data;
}

async function listRows(tableId, filters = []) {
  const params = new URLSearchParams();

  for (const filter of filters) {
    params.append('queries[]', filter);
  }

  params.append(
    'queries[]',
    JSON.stringify({
      method: 'limit',
      values: [100]
    })
  );

  const path =
    `/tablesdb/${CONFIG.databaseId}` +
    `/tables/${tableId}/rows?${params.toString()}`;

  const result = await api(path);
  return result.rows || [];
}

async function createRow(tableId, data) {
  return api(
    `/tablesdb/${CONFIG.databaseId}` +
    `/tables/${tableId}/rows`,
    {
      method: 'POST',
      body: {
        rowId: makeId(),
        data
      }
    }
  );
}

async function updateRow(tableId, rowId, data) {
  return api(
    `/tablesdb/${CONFIG.databaseId}` +
    `/tables/${tableId}/rows/${encodeURIComponent(rowId)}`,
    {
      method: 'PATCH',
      body: { data }
    }
  );
}

async function deleteRow(tableId, rowId) {
  return api(
    `/tablesdb/${CONFIG.databaseId}` +
    `/tables/${tableId}/rows/${encodeURIComponent(rowId)}`,
    {
      method: 'DELETE'
    }
  );
}

async function getRoom(roomcode) {
  const rooms = await listRows(CONFIG.roomsTable, [
    equalQuery('roomcode', roomcode)
  ]);

  return rooms[0] || null;
}

async function getPlayers(roomcode) {
  return listRows(CONFIG.playersTable, [
    equalQuery('roomcode', roomcode)
  ]);
}

async function checkMembership(roomcode, userId) {
  const players = await getPlayers(roomcode);

  const me = players.find(
    player => player.UserId === userId
  );

  if (!me) {
    throw new Error('شما عضو این اتاق نیستید.');
  }

  return { players, me };
}

function isAlive(player) {
  return Boolean(
    player &&
    player.isAlive !== false &&
    player.alive !== false
  );
}

function isVotingPhase(room) {
  return ['voting', 'finalvoting'].includes(
    String(room.currentphase || '').toLowerCase()
  );
}

function getPlayerName(players, userId) {
  const player = players.find(
    p => p.UserId === userId
  );

  return player?.PlayerName || 'بازیکن';
}

function isDiscussionPhase(room) {
  return (
    String(room.currentphase || '').toLowerCase() ===
    'discussion'
  );
}

function isRoomModerator(room, player) {
  return (
    room.hostId === player.UserId ||
    room.assistantModeratorId === player.UserId ||
    player.isModerator === true
  );
}

// ------------------------------------------
// SPEAKING REQUESTS
// ------------------------------------------

async function requestSpeak(userId, roomcode, targetId) {
  if (!targetId || targetId === userId) {
    throw new Error('بازیکن موردنظر را درست انتخاب کن.');
  }

  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  if (!isDiscussionPhase(room)) {
    throw new Error('درخواست صحبت فقط در مرحله بحث امکان‌پذیر است.');
  }

  if (room.isPaused === true) {
    throw new Error('بازی متوقف شده است.');
  }

  const { players, me } = await checkMembership(roomcode, userId);

  const target = players.find(p => p.UserId === targetId);

  if (!isAlive(me)) {
    throw new Error('بازیکن حذف‌شده نمی‌تواند درخواست صحبت بدهد.');
  }

  if (!target || !isAlive(target)) {
    throw new Error('بازیکن انتخاب‌شده معتبر نیست.');
  }

  const existing = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('senderId', userId),
    equalQuery('title', 'SPEAK_REQUEST'),
    equalQuery('status', 'pending')
  ]);

  if (existing.some(item => item.targetId === targetId)) {
    throw new Error('برای این بازیکن درخواست در انتظار داری.');
  }

  const request = await createRow(CONFIG.challengesTable, {
    roomcode,
    senderId: userId,
    targetId,
    title: 'SPEAK_REQUEST',
    description: 'درخواست اجازه صحبت',
    status: 'pending'
  });

  return {
    success: true,
    message: 'درخواست صحبت ارسال شد.',
    requestId: request.$id
  };
}

async function respondSpeak(userId, roomcode, requestId, decision) {
  if (!requestId) {
    throw new Error('شناسه درخواست ارسال نشده است.');
  }

  if (!['accepted', 'rejected'].includes(decision)) {
    throw new Error('پاسخ درخواست معتبر نیست.');
  }

  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  if (!isDiscussionPhase(room)) {
    throw new Error('این درخواست فقط در مرحله بحث قابل پاسخ است.');
  }

  if (room.isPaused === true) {
    throw new Error('بازی متوقف شده است.');
  }

  const { players } = await checkMembership(roomcode, userId);

  const requests = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('title', 'SPEAK_REQUEST')
  ]);

  const request = requests.find(item => item.$id === requestId);

  if (!request) {
    throw new Error('درخواست صحبت پیدا نشد.');
  }

  if (request.targetId !== userId) {
    throw new Error('فقط بازیکنی که درخواست برای او ارسال شده می‌تواند پاسخ دهد.');
  }

  if (request.status !== 'pending') {
    throw new Error('این درخواست قبلاً پاسخ داده شده است.');
  }

  const requester = players.find(p => p.UserId === request.senderId);

  if (!requester || !isAlive(requester)) {
    throw new Error('درخواست‌دهنده دیگر بازیکن فعالی نیست.');
  }

  await updateRow(CONFIG.challengesTable, request.$id, {
    status: decision
  });

  if (decision === 'accepted') {
    await updateRow(CONFIG.roomsTable, room.$id, {
      currentSpeakerId: request.senderId
    });
  }

  return {
    success: true,
    message: decision === 'accepted'
      ? 'درخواست پذیرفته شد؛ نوبت صحبت به درخواست‌دهنده رسید.'
      : 'درخواست صحبت رد شد.',
    currentSpeakerId: decision === 'accepted'
      ? request.senderId
      : (room.currentSpeakerId || '')
  };
}

async function setSpeaker(userId, roomcode, targetId) {
  if (!targetId) {
    throw new Error('بازیکن گوینده را انتخاب کن.');
  }

  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  if (!isDiscussionPhase(room)) {
    throw new Error('تعیین گوینده فقط در مرحله بحث امکان‌پذیر است.');
  }

  if (room.isPaused === true) {
    throw new Error('بازی متوقف شده است.');
  }

  const { players, me } = await checkMembership(roomcode, userId);

  if (!isRoomModerator(room, me)) {
    throw new Error('فقط میزبان یا مدیر اتاق می‌تواند گوینده را تعیین کند.');
  }

  const target = players.find(p => p.UserId === targetId);

  if (!target || !isAlive(target)) {
    throw new Error('بازیکن انتخاب‌شده معتبر نیست.');
  }

  await updateRow(CONFIG.roomsTable, room.$id, {
    currentSpeakerId: targetId
  });

  return {
    success: true,
    message: 'نوبت صحبت به بازیکن انتخاب‌شده داده شد.',
    currentSpeakerId: targetId
  };
}

async function listSpeakRequests(userId, roomcode) {
  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  const { players } = await checkMembership(roomcode, userId);

  const requests = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('title', 'SPEAK_REQUEST')
  ]);

  return {
    success: true,
    currentSpeakerId: room.currentSpeakerId || '',
    requests: requests
      .filter(item =>
        item.senderId === userId ||
        item.targetId === userId
      )
      .map(item => ({
        id: item.$id,
        senderId: item.senderId,
        senderName: getPlayerName(players, item.senderId),
        targetId: item.targetId,
        targetName: getPlayerName(players, item.targetId),
        status: item.status,
        createdAt: item.$createdAt
      }))
  };
}

// ------------------------------------------
// INITIAL VOTING
// ------------------------------------------

async function submitVote(userId, roomcode, targetId) {
  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  if (String(room.currentphase || '').toLowerCase() !== 'voting') {
    throw new Error('اکنون زمان رأی‌گیری اولیه نیست.');
  }

  if (room.status !== 'active') {
    throw new Error('بازی فعال نیست.');
  }

  if (room.isPaused === true) {
    throw new Error('بازی متوقف شده است.');
  }

  if (!targetId) {
    throw new Error('بازیکن هدف را انتخاب کن.');
  }

  const { players, me } = await checkMembership(roomcode, userId);

  if (!isAlive(me)) {
    throw new Error('بازیکن حذف‌شده نمی‌تواند رأی بدهد.');
  }

  if (me.canVote === false) {
    throw new Error('شما اجازه رأی دادن ندارید.');
  }

  const target = players.find(p => p.UserId === targetId);

  if (!target || !isAlive(target)) {
    throw new Error('بازیکن انتخاب‌شده معتبر نیست.');
  }

  if (targetId === userId) {
    throw new Error('نمی‌توانی به خودت رأی بدهی.');
  }

  const existingVotes = await listRows(CONFIG.votesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('voterId', userId),
    equalQuery('phase', 'voting')
  ]);

  const voteData = {
    roomcode,
    voterId: userId,
    targetId,
    phase: 'voting',
    voteType: 'nomination'
  };

  if (existingVotes.length > 0) {
    await updateRow(CONFIG.votesTable, existingVotes[0].$id, voteData);

    for (const duplicate of existingVotes.slice(1)) {
      await deleteRow(CONFIG.votesTable, duplicate.$id);
    }
  } else {
    await createRow(CONFIG.votesTable, voteData);
  }

  return {
    success: true,
    message: 'رأی شما ثبت شد.'
  };
}

// ------------------------------------------
// FINAL VOTING
// ------------------------------------------

async function submitFinalVote(userId, roomcode) {
  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  if (String(room.currentphase || '').toLowerCase() !== 'finalvoting') {
    throw new Error('اکنون زمان رأی خروج نهایی نیست.');
  }

  if (room.status !== 'active') {
    throw new Error('بازی فعال نیست.');
  }

  if (room.isPaused === true) {
    throw new Error('بازی متوقف شده است.');
  }

  const { players, me } = await checkMembership(roomcode, userId);

  if (!isAlive(me)) {
    throw new Error('بازیکن حذف‌شده نمی‌تواند رأی بدهد.');
  }

  if (me.canVote === false) {
    throw new Error('شما اجازه رأی دادن ندارید.');
  }

  const defenseRows = await listRows(CONFIG.votesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('phase', 'defense')
  ]);

  const marker = defenseRows.find(vote =>
    vote.voterId === 'SYSTEM_DEFENSE' &&
    vote.voteType === 'defense_target'
  );

  if (!marker) {
    throw new Error('نامزد دفاعیه پیدا نشد.');
  }

  const candidate = players.find(player => player.UserId === marker.targetId);

  if (!candidate || !isAlive(candidate)) {
    throw new Error('نامزد خروج معتبر نیست.');
  }

  const existingVotes = await listRows(CONFIG.votesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('voterId', userId),
    equalQuery('phase', 'finalVoting')
  ]);

  if (existingVotes.length > 0) {
    throw new Error('شما قبلاً رأی داده‌اید و امکان ثبت رأی مجدد ندارید.');
  }

  await createRow(CONFIG.votesTable, {
    roomcode,
    voterId: userId,
    targetId: marker.targetId,
    phase: 'finalVoting',
    voteType: 'final_elimination'
  });

  return {
    success: true,
    message: 'رأی خروج شما ثبت شد.'
  };
}

// ------------------------------------------
// PUBLIC VOTE LIST
// ------------------------------------------

async function listVotes(userId, roomcode) {
  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  await checkMembership(roomcode, userId);

  if (!isVotingPhase(room)) {
    return {
      success: true,
      visible: false,
      votes: [],
      message: 'نتایج فقط در مراحل رأی‌گیری نمایش داده می‌شوند.'
    };
  }

  const currentPhase = String(room.currentphase || '').toLowerCase();

  const votePhase = currentPhase === 'finalvoting'
    ? 'finalVoting'
    : 'voting';

  const [votes, players] = await Promise.all([
    listRows(CONFIG.votesTable, [
      equalQuery('roomcode', roomcode),
      equalQuery('phase', votePhase)
    ]),
    getPlayers(roomcode)
  ]);

  return {
    success: true,
    visible: true,
    phase: votePhase,
    votes: votes.map(vote => ({
      voterId: vote.voterId,
      voterName: getPlayerName(players, vote.voterId),
      targetId: vote.targetId,
      targetName: getPlayerName(players, vote.targetId)
    }))
  };
}

// ------------------------------------------
// CHALLENGES
// ------------------------------------------

async function createChallenge(userId, roomcode, targetId, title, description) {
  if (!targetId) {
    throw new Error('بازیکن هدف را انتخاب کن.');
  }

  if (targetId === userId) {
    throw new Error('نمی‌توانی خودت را به چالش دعوت کنی.');
  }

  const { players } = await checkMembership(roomcode, userId);

  const target = players.find(p => p.UserId === targetId);

  if (!target || !isAlive(target)) {
    throw new Error('بازیکن هدف معتبر نیست.');
  }

  const safeTitle = clean(title, 100);
  const safeDescription = clean(description, 500);

  if (!safeTitle) {
    throw new Error('عنوان چالش را وارد کن.');
  }

  if (!safeDescription) {
    throw new Error('توضیحات چالش را وارد کن.');
  }

  const challenge = await createRow(CONFIG.challengesTable, {
    roomcode,
    senderId: userId,
    targetId,
    title: safeTitle,
    description: safeDescription,
    status: 'pending'
  });

  return {
    success: true,
    message: 'چالش ارسال شد.',
    challengeId: challenge.$id
  };
}

async function respondChallenge(userId, roomcode, challengeId, decision) {
  await checkMembership(roomcode, userId);

  if (!challengeId) {
    throw new Error('شناسه چالش ارسال نشده است.');
  }

  if (!['accepted', 'rejected'].includes(decision)) {
    throw new Error('پاسخ چالش معتبر نیست.');
  }

  const challenges = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode)
  ]);

  const challenge = challenges.find(item => item.$id === challengeId);

  if (!challenge) {
    throw new Error('چالش پیدا نشد.');
  }

  if (challenge.title === 'SPEAK_REQUEST') {
    throw new Error('این درخواست باید از بخش درخواست صحبت پاسخ داده شود.');
  }

  if (challenge.targetId !== userId) {
    throw new Error('فقط دریافت‌کننده چالش می‌تواند پاسخ دهد.');
  }

  if (challenge.status !== 'pending') {
    throw new Error('این چالش قبلاً پاسخ داده شده است.');
  }

  await updateRow(CONFIG.challengesTable, challenge.$id, {
    status: decision
  });

  return {
    success: true,
    message: decision === 'accepted'
      ? 'چالش پذیرفته شد.'
      : 'چالش رد شد.'
  };
}

async function listChallenges(userId, roomcode) {
  const { players } = await checkMembership(roomcode, userId);

  const challenges = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode)
  ]);

  const visible = challenges.filter(challenge =>
    challenge.title !== 'SPEAK_REQUEST' &&
    (
      challenge.senderId === userId ||
      challenge.targetId === userId
    )
  );

  return {
    success: true,
    challenges: visible.map(challenge => ({
      id: challenge.$id,
      senderId: challenge.senderId,
      targetId: challenge.targetId,
      senderName: getPlayerName(players, challenge.senderId),
      targetName: getPlayerName(players, challenge.targetId),
      title: challenge.title,
      description: challenge.description,
      status: challenge.status,
      createdAt: challenge.$createdAt
    }))
  };
}

// ------------------------------------------
// LEAVE ROOM
// ------------------------------------------

async function leaveRoom(userId, roomcode) {
  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  const players = await getPlayers(roomcode);

  const me = players.find(player => player.UserId === userId);

  if (!me) {
    throw new Error('شما عضو این اتاق نیستید.');
  }

  // با خروج میزبان، اتاق بسته می‌شود و میزبان منتقل نمی‌شود.
  if (room.hostId === userId) {
    await updateRow(CONFIG.roomsTable, room.$id, {
      hostId: '',
      assistantModeratorId: '',
      currentSpeakerId: '',
      status: 'closed',
      currentphase: 'closed',
      isPaused: true
    });

    for (const player of players) {
      await deleteRow(CONFIG.playersTable, player.$id);
    }

    return {
      success: true,
      roomClosed: true,
      message: 'میزبان خارج شد و اتاق بسته شد.'
    };
  }

  if (room.assistantModeratorId === userId) {
    await updateRow(CONFIG.roomsTable, room.$id, {
      assistantModeratorId: ''
    });
  }

  if (room.currentSpeakerId === userId) {
    await updateRow(CONFIG.roomsTable, room.$id, {
      currentSpeakerId: ''
    });
  }

  await deleteRow(CONFIG.playersTable, me.$id);

  return {
    success: true,
    roomClosed: false,
    message: 'با موفقیت از اتاق خارج شدی.'
  };
}


async function getVoiceToken(userId, roomcode) {
  const livekitUrl = process.env.LIVEKIT_URL;
  const livekitKey = process.env.LIVEKIT_API_KEY;
  const livekitSecret = process.env.LIVEKIT_API_SECRET;

  if (!livekitUrl || !livekitKey || !livekitSecret) {
    throw new Error('تنظیمات LiveKit کامل نیست. سه متغیر LIVEKIT_URL، LIVEKIT_API_KEY و LIVEKIT_API_SECRET را بررسی کن.');
  }

  const room = await getRoom(roomcode);

  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  const phase = String(room.currentphase || '').toLowerCase();

  const isLobby = phase === 'lobby';
  const isDiscussion = phase === 'discussion';

  if (!isLobby && !isDiscussion) {
    throw new Error('ارتباط صوتی فقط در لابی و مرحله بحث فعال است.');
  }

  if (room.isPaused === true) {
    throw new Error('بازی متوقف است.');
  }

  if (isLobby && room.status !== 'waiting') {
    throw new Error('وضعیت اتاق برای ارتباط صوتی در لابی معتبر نیست.');
  }

  if (isDiscussion && room.status !== 'active') {
    throw new Error('بازی فعال نیست.');
  }

  const { me } = await checkMembership(roomcode, userId);

  if (!isAlive(me)) {
    throw new Error('بازیکن حذف‌شده اجازه دسترسی صوتی ندارد.');
  }

  const isSpeaker = room.currentSpeakerId === userId;
  const canSpeak = isLobby || isSpeaker;

  const voiceRoom =
    'mafia-' + roomcode.replace(/[^a-zA-Z0-9_-]/g, '');

  const token = new AccessToken(
    livekitKey,
    livekitSecret,
    {
      identity: userId,
      name: clean(me.PlayerName || 'بازیکن', 80),
      ttl: '5m'
    }
  );

  token.addGrant({
    roomJoin: true,
    room: voiceRoom,
    canSubscribe: true,
    canPublish: canSpeak,
    ...(canSpeak
      ? { canPublishSources: [TrackSource.MICROPHONE] }
      : {})
  });

  return {
    success: true,
    url: livekitUrl,
    token: await token.toJwt(),
    room: voiceRoom,
    identity: userId,
    canPublish: canSpeak
  };
}


// ------------------------------------------
// MAIN
// ------------------------------------------

module.exports = async (context) => {
  const headers = context.req.headers || {};

  // Appwrite Function environment variable is the preferred source.
  const apiKey =
    headers['x-appwrite-key'] ||
    process.env.APPWRITE_API_KEY ||
    '';

  return requestContext.run(
    { apiKey },
    async () => {
      const { req, res, log, error } = context;

      try {
        const body = req.bodyJson || (
          typeof req.body === 'string'
            ? JSON.parse(req.body || '{}')
            : req.body || {}
        );

        const action = clean(body.action, 50);
        const roomcode = clean(body.roomcode, 20);

        if (!action) {
          return res.json({
            success: false,
            message: 'نوع عملیات مشخص نشده است.'
          }, 400);
        }

        const userId = getUserId(req);

        if (!userId) {
          return res.json({
            success: false,
            message: 'احراز هویت انجام نشد. دوباره وارد بازی شو.'
          }, 401);
        }

        if (!roomcode) {
          return res.json({
            success: false,
            message: 'کد اتاق ارسال نشده است.'
          }, 400);
        }

        let result;

        switch (action) {
          case 'leaveRoom':
            result = await leaveRoom(userId, roomcode);
            break;
case 'getVoiceToken':
  result = await getVoiceToken(userId, roomcode);
  break;
          case 'requestSpeak':
            result = await requestSpeak(
              userId,
              roomcode,
              clean(body.targetId, 100)
            );
            break;

          case 'respondSpeak':
            result = await respondSpeak(
              userId,
              roomcode,
              clean(body.requestId, 100),
              clean(body.decision, 20)
            );
            break;

          case 'setSpeaker':
            result = await setSpeaker(
              userId,
              roomcode,
              clean(body.targetId, 100)
            );
            break;

          case 'listSpeakRequests':
            result = await listSpeakRequests(userId, roomcode);
            break;

          case 'submitVote':
            result = await submitVote(
              userId,
              roomcode,
              clean(body.targetId, 100)
            );
            break;

          case 'submitFinalVote':
            result = await submitFinalVote(userId, roomcode);
            break;

          case 'listVotes':
            result = await listVotes(userId, roomcode);
            break;

          case 'createChallenge':
            result = await createChallenge(
              userId,
              roomcode,
              clean(body.targetId, 100),
              body.title,
              body.description
            );
            break;

          case 'respondChallenge':
            result = await respondChallenge(
              userId,
              roomcode,
              clean(body.challengeId, 100),
              clean(body.decision, 20)
            );
            break;

          case 'listChallenges':
            result = await listChallenges(userId, roomcode);
            break;

          default:
            return res.json({
              success: false,
              message: 'عملیات ناشناخته است.'
            }, 400);
        }

      if (action === 'getVoiceToken' && typeof log === 'function') {
  log(JSON.stringify({
    event: 'getVoiceToken',
    success: !!result?.success,
    url: result?.url || null,
    room: result?.room || null,
    canPublish: !!result?.canPublish,
    tokenPresent: typeof result?.token === 'string' && result.token.length > 0
  }));
}

return res.json(result, 200);

      } catch (err) {
        if (typeof error === 'function') {
          error(err.message || String(err));
        } else if (typeof log === 'function') {
          log(err.message || String(err));
        }

        return res.json({
          success: false,
          message: err.message || 'خطای داخلی سرور'
        }, 400);
      }
    }
  );
};
