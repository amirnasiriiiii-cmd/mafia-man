
'use strict';

/*
 * MAFIA MAN — SOCIAL MANAGER
 * Node.js 22 — Appwrite TablesDB REST API
 */

const CONFIG = {
  endpoint: 'https://fra.cloud.appwrite.io/v1',
  projectId: '6b07ab18000a7a4b0bcc',
  databaseId: '6b07af6f000798319ab0',
  roomsTable: '6b07af9d00191c9f315e',
  playersTable: '6b07b22000258b36e472',
  votesTable: '6b0b64e800311c669e35',
  challengesTable: '6b0b65be0036f46d3263'
};

const VOTING_PHASES = [
  'voting',
  'vote',
  'day-vote',
  'dayvote',
  'رای‌گیری',
  'رأی‌گیری'
];

function makeId() {
  return 'v' + crypto.randomUUID().replace(/-/g, '').slice(0, 19);
}

function clean(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function queryEqual(attribute, value) {
  return JSON.stringify({
    method: 'equal',
    attribute,
    values: [value]
  });
}

async function api(path, options = {}) {
  const key = process.env.APPWRITE_API_KEY;

  if (!key) {
    throw new Error('APPWRITE_API_KEY تنظیم نشده است.');
  }

  const response = await fetch(CONFIG.endpoint + path, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Appwrite-Project': CONFIG.projectId,
      'X-Appwrite-Key': key
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.message || `Appwrite error ${response.status}`
    );
  }

  return data;
}

async function authenticate(req) {
  const headers = req.headers || {};

  const jwt =
    headers['x-appwrite-user-jwt'] ||
    headers['X-Appwrite-User-JWT'] ||
    headers['x-appwrite-jwt'];

  if (!jwt) {
    throw new Error('برای انجام این عملیات باید وارد حساب شوی.');
  }

  const response = await fetch(CONFIG.endpoint + '/account', {
    headers: {
      'X-Appwrite-Project': CONFIG.projectId,
      'X-Appwrite-JWT': jwt
    }
  });

  const user = await response.json().catch(() => ({}));

  if (!response.ok || !user.$id) {
    throw new Error('نشست کاربری معتبر نیست. دوباره وارد بازی شو.');
  }

  return user.$id;
}

async function listRows(tableId, filters = []) {
  const params = new URLSearchParams();

  for (const filter of filters) {
    params.append('queries[]', filter);
  }

  params.append('queries[]', JSON.stringify({
    method: 'limit',
    values: [100]
  }));

  const path =
    `/tablesdb/${CONFIG.databaseId}` +
    `/tables/${tableId}/rows?${params.toString()}`;

  const result = await api(path);
  return result.rows || [];
}

async function createRow(tableId, data) {
  return api(
    `/tablesdb/${CONFIG.databaseId}/tables/${tableId}/rows`,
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

async function getRoom(roomcode) {
  const rooms = await listRows(CONFIG.roomsTable, [
    queryEqual('roomcode', roomcode)
  ]);

  if (!rooms.length) {
    throw new Error('اتاق پیدا نشد.');
  }

  return rooms[0];
}

async function getPlayers(roomcode) {
  return listRows(CONFIG.playersTable, [
    queryEqual('roomcode', roomcode)
  ]);
}

async function checkMembership(roomcode, userId) {
  const players = await getPlayers(roomcode);

  const me = players.find(
    p => p.UserId === userId
  );

  if (!me) {
    throw new Error('شما عضو این اتاق نیستید.');
  }

  return { players, me };
}

function isVotingPhase(room) {
  const phase = clean(room.currentphase, 50).toLowerCase();

  return VOTING_PHASES.some(
    p => p.toLowerCase() === phase
  );
}

function currentRound(room) {
  const value = Number(room.round || room.currentround || 1);
  return Number.isInteger(value) && value > 0 ? value : 1;
}

function playerName(players, id) {
  const player = players.find(p => p.UserId === id);
  return player?.PlayerName || 'بازیکن';
}

async function submitVote(userId, roomcode, targetId) {
  const room = await getRoom(roomcode);

  if (!isVotingPhase(room)) {
    throw new Error('رأی‌گیری در حال حاضر فعال نیست.');
  }

  const { players, me } = await checkMembership(roomcode, userId);

  if (me.alive === false || me.isAlive === false) {
    throw new Error('بازیکن حذف‌شده نمی‌تواند رأی بدهد.');
  }

  if (userId === targetId) {
    throw new Error('نمی‌توانی به خودت رأی بدهی.');
  }

  const target = players.find(p => p.UserId === targetId);

  if (!target) {
    throw new Error('بازیکن انتخاب‌شده در این اتاق نیست.');
  }

  if (target.alive === false || target.isAlive === false) {
    throw new Error('نمی‌توان به بازیکن حذف‌شده رأی داد.');
  }

  const round = currentRound(room);

  const existing = await listRows(CONFIG.votesTable, [
    queryEqual('roomcode', roomcode),
    queryEqual('voterId', userId),
    queryEqual('round', round)
  ]);

  const data = {
    roomcode,
    voterId: userId,
    targetId,
    phase: 'voting',
    createdAt: new Date().toISOString(),
    round
  };

  if (existing.length) {
    await updateRow(
      CONFIG.votesTable,
      existing[0].$id,
      data
    );
  } else {
    await createRow(CONFIG.votesTable, data);
  }

  return {
    success: true,
    message: 'رأی شما با موفقیت ثبت شد.'
  };
}

async function listVotes(userId, roomcode) {
  const room = await getRoom(roomcode);

  await checkMembership(roomcode, userId);

  if (!isVotingPhase(room)) {
    return {
      success: true,
      visible: false,
      message: 'نتایج رأی‌گیری فقط در مرحله رأی‌گیری نمایش داده می‌شود.',
      votes: []
    };
  }

  const round = currentRound(room);

  const [votes, players] = await Promise.all([
    listRows(CONFIG.votesTable, [
      queryEqual('roomcode', roomcode),
      queryEqual('round', round)
    ]),
    getPlayers(roomcode)
  ]);

  return {
    success: true,
    visible: true,
    votes: votes.map(v => ({
      voterId: v.voterId,
      voterName: playerName(players, v.voterId),
      targetId: v.targetId,
      targetName: playerName(players, v.targetId),
      createdAt: v.createdAt
    }))
  };
}

async function createChallenge(userId, roomcode, targetId, title, description) {
  const { players } = await checkMembership(roomcode, userId);

  if (userId === targetId) {
    throw new Error('نمی‌توانی خودت را به چالش دعوت کنی.');
  }

  const target = players.find(p => p.UserId === targetId);

  if (!target) {
    throw new Error('بازیکن هدف در این اتاق نیست.');
  }

  const safeTitle = clean(title, 100);
  const safeDescription = clean(description, 500);

  if (!safeTitle) {
    throw new Error('عنوان چالش را وارد کن.');
  }

  if (!safeDescription) {
    throw new Error('توضیحات چالش را وارد کن.');
  }

  const row = await createRow(CONFIG.challengesTable, {
    roomcode,
    senderId: userId,
    targetId,
    title: safeTitle,
    description: safeDescription,
    status: 'pending'
  });

  return {
    success: true,
    message: 'چالش برای بازیکن ارسال شد.',
    challengeId: row.$id
  };
}

async function respondChallenge(userId, roomcode, challengeId, decision) {
  await checkMembership(roomcode, userId);

  if (!['accepted', 'rejected'].includes(decision)) {
    throw new Error('پاسخ چالش معتبر نیست.');
  }

  const challenges = await listRows(CONFIG.challengesTable, [
    queryEqual('roomcode', roomcode)
  ]);

  const challenge = challenges.find(
    c => c.$id === challengeId
  );

  if (!challenge) {
    throw new Error('چالش پیدا نشد.');
  }

  if (challenge.targetId !== userId) {
    throw new Error('فقط بازیکن دریافت‌کننده می‌تواند پاسخ دهد.');
  }

  if (challenge.status !== 'pending') {
    throw new Error('به این چالش قبلاً پاسخ داده شده است.');
  }

  await updateRow(CONFIG.challengesTable, challengeId, {
    status: decision
  });

  return {
    success: true,
    message: decision === 'accepted'
      ? 'چالش را قبول کردی.'
      : 'چالش را رد کردی.'
  };
}

async function listChallenges(userId, roomcode) {
  await checkMembership(roomcode, userId);

  const rows = await listRows(CONFIG.challengesTable, [
    queryEqual('roomcode', roomcode)
  ]);

  const visible = rows.filter(
    c => c.senderId === userId || c.targetId === userId
  );

  return {
    success: true,
    challenges: visible.map(c => ({
      id: c.$id,
      senderId: c.senderId,
      targetId: c.targetId,
      title: c.title,
      description: c.description,
      status: c.status,
      createdAt: c.$createdAt
    }))
  };
}

module.exports = async ({ req, res, log, error }) => {
  try {
    const body =
      req.bodyJson ||
      (typeof req.body === 'string'
        ? JSON.parse(req.body || '{}')
        : req.body || {});

    const action = clean(body.action, 50);
    const roomcode = clean(body.roomcode, 20);

    if (!action) {
      return res.json({
        success: false,
        message: 'نوع عملیات مشخص نشده است.'
      }, 400);
    }

    const userId = await authenticate(req);

    if (!roomcode) {
      throw new Error('کد اتاق ارسال نشده است.');
    }

    let result;

    switch (action) {
      case 'submitVote':
        result = await submitVote(
          userId,
          roomcode,
          clean(body.targetId, 100)
        );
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

    return res.json(result, 200);

  } catch (err) {
    if (error) error(err.message || String(err));

    return res.json({
      success: false,
      message: err.message || 'خطای داخلی سرور'
    }, 400);
  }
};
