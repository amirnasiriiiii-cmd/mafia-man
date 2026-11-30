'use strict';

import { randomUUID } from 'node:crypto';

const C = {
  endpoint: 'https://fra.cloud.appwrite.io/v1',
  projectId: '6b07ab18000a7a4b0bcc',
  databaseId: '6b07af6f000798319ab0',

  rooms: '6b07af9d00191c9f315e',
  players: '6b07b22000258b36e472',
  roles: '6b07b38700091cb0fcbe',
  votes: '6b0b64e800311c669e35',

  night: 60,
  discussion: 60,
  voting: 60,
  defense: 60
};

const API = `${C.endpoint}/tablesdb/${C.databaseId}/tables/`;
const makeId = () => randomUUID().replace(/-/g, '');

const MAFIA_ROLES = [
  'godfather',
  'mafia',
  'negotiator',
  'nato',
  'hostage_taker',
  'recruited_mafia'
];

const shuffle = array => {
  const a = [...array];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};



async function leaveRoom(userId, roomcode) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');

  const players = await getPlayers(roomcode);
  const me = players.find(p => p.UserId === userId);

  if (!me) {
    throw new Error('شما عضو این اتاق نیستید.');
  }

  // خروج میزبان باعث بسته‌شدن کامل اتاق می‌شود.
  // میزبان به بازیکن دیگری منتقل نمی‌شود.
  if (room.hostId === userId) {
    await updateRow(CONFIG.roomsTable, room.$id, {
      hostId: '',
      assistantModeratorId: '',
      currentSpeakerId: '',
      status: 'closed',
      currentphase: 'closed',
      isPaused: true
    });

    // حذف تمام بازیکنان از اتاق بسته‌شده
    for (const player of players) {
      await deleteRow(CONFIG.playersTable, player.$id);
    }

    return {
      success: true,
      roomClosed: true,
      message: 'میزبان خارج شد و اتاق بسته شد.'
    };
  }

  const roomChanges = {};

  // اگر دستیار گرداننده خارج شد، دسترسی او پاک شود.
  if (room.assistantModeratorId === userId) {
    roomChanges.assistantModeratorId = '';
  }

  // اگر گوینده فعلی خارج شد، نوبت به بازیکن زنده بعدی برسد.
  if (room.currentSpeakerId === userId) {
    const oldIndex = players.findIndex(
      player => player.UserId === userId
    );

    let nextSpeaker = null;

    // ترتیب بازیکنان اتاق حفظ می‌شود.
    for (let step = 1; step < players.length; step++) {
      const candidate =
        players[(oldIndex + step) % players.length];

      if (
        candidate &&
        candidate.UserId !== userId &&
        isAlive(candidate)
      ) {
        nextSpeaker = candidate;
        break;
      }
    }

    roomChanges.currentSpeakerId =
      nextSpeaker?.UserId || '';

    // درخواست‌های صحبت خطاب به گوینده قبلی دیگر معتبر نیستند.
    const pendingRequests = await listRows(
      CONFIG.challengesTable,
      [
        equalQuery('roomcode', roomcode),
        equalQuery('title', 'SPEAK_REQUEST'),
        equalQuery('status', 'pending')
      ]
    );

    for (const request of pendingRequests) {
      if (request.targetId === userId) {
        await updateRow(
          CONFIG.challengesTable,
          request.$id,
          { status: 'rejected' }
        );
      }
    }
  }

  // ذخیره تغییرات اتاق
  if (Object.keys(roomChanges).length > 0) {
    await updateRow(
      CONFIG.roomsTable,
      room.$id,
      roomChanges
    );
  }

  // حذف بازیکن خارج‌شده
  await deleteRow(CONFIG.playersTable, me.$id);

  return {
    success: true,
    roomClosed: false,
    message: 'با موفقیت از اتاق خارج شدی.',
    currentSpeakerId:
      roomChanges.currentSpeakerId ||
      room.currentSpeakerId ||
      ''
  };
}


function mafiaCount(n) {
  if (n <= 5) return 1;
  if (n <= 8) return 2;
  if (n <= 10) return 3;
  return 4;
}

function independentCount(n) {
  if (n <= 6) return 0;
  if (n <= 10) return 1;
  return 2;
}

export default async ({ req, res, log, error }) => {
  try {
    const headers = req.headers || {};
    const userId = headers['x-appwrite-user-id'];
    const apiKey = process.env.APPWRITE_API_KEY || headers['x-appwrite-key'];

    if (!userId) {
      return res.json({
        success: false,
        message: 'ابتدا وارد حساب کاربری شوید.'
      }, 401);
    }

    if (!apiKey) {
      return res.json({
        success: false,
        message: 'متغیر APPWRITE_API_KEY تنظیم نشده است.'
      }, 500);
    }

    const body = req.bodyJson || (
      typeof req.body === 'string'
        ? JSON.parse(req.body || '{}')
        : req.body || {}
    );

    const action = String(body.action || '').trim();
    const roomcode = String(body.roomcode || '').trim();

    if (!action || !roomcode) {
      return res.json({
        success: false,
        message: 'action و roomcode الزامی هستند.'
      }, 400);
    }

    const headersApi = {
      'Content-Type': 'application/json',
      'X-Appwrite-Project': C.projectId,
      'X-Appwrite-Key': apiKey
    };

    async function api(tableId, suffix = '', options = {}) {
      const response = await fetch(
        API + tableId + '/rows' + suffix,
        {
          method: options.method || 'GET',
          headers: headersApi,
          body: options.body
            ? JSON.stringify(options.body)
            : undefined
        }
      );

      const raw = await response.text();
      let data = {};

      try {
        data = raw ? JSON.parse(raw) : {};
      } catch {
        data = { message: raw };
      }

      if (!response.ok) {
        throw new Error(
          data.message || data.type || `Appwrite error ${response.status}`
        );
      }

      return data;
    }

    const equal = (attribute, value) => ({
      method: 'equal',
      attribute,
      values: [value]
    });

    async function list(tableId, filters = []) {
      const params = new URLSearchParams();

      for (const filter of filters) {
        params.append('queries[]', JSON.stringify(filter));
      }

      params.append('queries[]', JSON.stringify({
        method: 'limit',
        values: [100]
      }));

      const result = await api(
        tableId,
        '?' + params.toString()
      );

      return result.rows || [];
    }

    async function create(tableId, data) {
      return api(tableId, '', {
        method: 'POST',
        body: {
          rowId: makeId(),
          data
        }
      });
    }

    async function update(tableId, rowId, data) {
      return api(
        tableId,
        '/' + encodeURIComponent(rowId),
        {
          method: 'PATCH',
          body: { data }
        }
      );
    }

    async function remove(tableId, rowId) {
      return api(
        tableId,
        '/' + encodeURIComponent(rowId),
        { method: 'DELETE' }
      );
    }

    async function getRoom() {
      const rows = await list(C.rooms, [
        equal('roomcode', roomcode)
      ]);
      return rows[0] || null;
    }

    async function getPlayers() {
      return list(C.players, [
        equal('roomcode', roomcode)
      ]);
    }

    async function getRoles() {
      return list(C.roles, [
        equal('roomcode', roomcode)
      ]);
    }

    async function getVotes(phaseName) {
      return list(C.votes, [
        equal('roomcode', roomcode),
        equal('phase', phaseName)
      ]);
    }

    async function clearVotes(phaseName) {
      const rows = await getVotes(phaseName);
      for (const row of rows) {
        await remove(C.votes, row.$id);
      }
    }

    async function addVote(data) {
      return create(C.votes, {
        roomcode,
        ...data
      });
    }

    let room = await getRoom();

    if (!room) {
      return res.json({
        success: false,
        message: 'اتاق پیدا نشد.'
      }, 404);
    }

    let players = await getPlayers();
    let roles = await getRoles();

    const me = players.find(p => p.UserId === userId);

    if (!me) {
      return res.json({
        success: false,
        message: 'شما عضو این اتاق نیستید.'
      }, 403);
    }

    const isHost = room.hostId === userId;
    const isModerator =
      isHost ||
      room.assistantModeratorId === userId ||
      me.isModerator === true;

    const getRole = uid =>
      roles.find(r => r.userId === uid)?.role || '';

    const alive = () =>
      players.filter(p => p.isAlive !== false);

    const isAlive = uid =>
      alive().some(p => p.UserId === uid);

    async function reload() {
      room = await getRoom();
      players = await getPlayers();
      roles = await getRoles();
    }

    
async function phase(next) {
  const duration =
    next === 'night'
      ? Number(room.nightDuration || C.night)
      : next === 'discussion'
        ? Number(room.discussionDuration || C.discussion)
        : next === 'defense'
          ? C.defense
          : Number(room.votingDuration || C.voting);

  const changes = {
    currentphase: next,
    phaseDuration: duration,
    phaseStartedAt: new Date().toISOString(),
    isPaused: false
  };

  // هنگام ورود به بحث، اگر گوینده فعلی زنده نیست،
  // اولین بازیکن زنده گوینده می‌شود.
  if (next === 'discussion') {
    const currentSpeakerIsAlive = players.some(
      p =>
        p.UserId === room.currentSpeakerId &&
        p.isAlive !== false
    );

    if (!currentSpeakerIsAlive) {
      const firstAlive = players.find(
        p => p.isAlive !== false
      );

      changes.currentSpeakerId = firstAlive?.UserId || '';
      room.currentSpeakerId = changes.currentSpeakerId;
    }
  }

  await update(C.rooms, room.$id, changes);

  room.currentphase = next;
  room.phaseDuration = duration;
  room.phaseStartedAt = changes.phaseStartedAt;
  room.isPaused = false;

  return duration;
}


    function countVotes(rows) {
      const counts = {};

      for (const vote of rows) {
        if (!vote.targetId) continue;
        counts[vote.targetId] =
          (counts[vote.targetId] || 0) + 1;
      }

      let highest = 0;
      let winner = null;
      let tie = false;

      for (const [targetId, count] of Object.entries(counts)) {
        if (count > highest) {
          highest = count;
          winner = targetId;
          tie = false;
        } else if (count === highest) {
          tie = true;
        }
      }

      return tie ? null : winner;
    }

    async function checkWinner() {
      await reload();

      const living = alive();
      const mafiaIds = new Set(
        roles
          .filter(r => MAFIA_ROLES.includes(r.role))
          .map(r => r.userId)
      );

      const mafiaAlive = living.filter(
        p => mafiaIds.has(p.UserId)
      ).length;

      const otherAlive = living.length - mafiaAlive;

      let winner = '';

      if (mafiaAlive === 0) {
        winner = 'citizens';
      } else if (mafiaAlive >= otherAlive) {
        winner = 'mafia';
      }

      if (winner) {
        await update(C.rooms, room.$id, {
          status: 'finished',
          currentphase: 'finished',
          winner,
          isPaused: false
        });
      }

      return winner;
    }

    async function recordOnce(voterId, voteType, targetId = '') {
      return addVote({
        voterId,
        targetId,
        phase: 'abilityHistory',
        voteType
      });
    }

    async function hasUsed(voterId, voteType) {
      const history = await getVotes('abilityHistory');
      return history.some(v =>
        v.voterId === voterId &&
        v.voteType === voteType
      );
    }

    
async function removePlayer(playerId) {
  const player = players.find(p => p.UserId === playerId);
  if (!player || player.isAlive === false) return false;

  await update(C.players, player.$id, {
    isAlive: false,
    canVote: false
  });

  player.isAlive = false;
  player.canVote = false;

  // اگر بازیکن حذف‌شده گوینده فعلی بود،
  // نوبت به اولین بازیکن زنده بعدی منتقل شود.
  if (room.currentSpeakerId === playerId) {
    const oldIndex = players.findIndex(
      p => p.UserId === playerId
    );

    const livingPlayers = players.filter(
      p => p.isAlive !== false
    );

    let nextSpeaker = null;

    for (let step = 1; step <= players.length; step++) {
      const candidate = players[
        (oldIndex + step) % players.length
      ];

      if (candidate && candidate.isAlive !== false) {
        nextSpeaker = candidate;
        break;
      }
    }

    await update(C.rooms, room.$id, {
      currentSpeakerId: nextSpeaker?.UserId || ''
    });

    room.currentSpeakerId = nextSpeaker?.UserId || '';
  }

  return true;
}


    // ------------------------------------------
    // GET GAME STATE
    // ------------------------------------------

    if (action === 'getState') {
      const defenseRows = [
        'defense',
        'finalVoting'
      ].includes(room.currentphase)
        ? await getVotes('defense')
        : [];

      const marker = defenseRows.find(v =>
        v.voterId === 'SYSTEM_DEFENSE' &&
        v.voteType === 'defense_target'
      );

      return res.json({
        success: true,
        room: {
          roomcode: room.roomcode,
          status: room.status,
          currentphase: room.currentphase,
          isPaused: room.isPaused,
          phaseDuration: room.phaseDuration,
          phaseStartedAt: room.phaseStartedAt,
          winner: room.winner,
          defenseTargetId: marker?.targetId || null
        },
        players: players.map(p => ({
          UserId: p.UserId,
          PlayerName: p.PlayerName,
          isReady: p.isReady,
          isAlive: p.isAlive,
          isSilenced: p.isSilenced,
          canVote: p.canVote,
          isModerator: p.isModerator
        })),
        myRole: getRole(userId)
      });
    }

    // ------------------------------------------
    // START GAME
    // ------------------------------------------

    if (action === 'startGame') {
      if (!isModerator) {
        return res.json({
          success: false,
          message: 'فقط میزبان یا مدیر می‌تواند بازی را شروع کند.'
        }, 403);
      }

      if (!['waiting', 'lobby'].includes(room.status)) {
        return res.json({
          success: false,
          message: 'بازی قبلاً شروع شده است.'
        }, 400);
      }

      if (players.length < 4 || players.length > 12) {
        return res.json({
          success: false,
          message: 'تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.'
        }, 400);
      }

      if (players.some(p => p.isReady !== true)) {
        return res.json({
          success: false,
          message: 'همه بازیکنان باید آماده باشند.'
        }, 400);
      }

      const scenario = String(
        room.scenario || 'classic'
      ).toLowerCase();

      if (
        ['negotiation', 'commando'].includes(scenario) &&
        players.length < 10
      ) {
        return res.json({
          success: false,
          message: 'سناریوهای مذاکره و تکاور حداقل به ۱۰ بازیکن نیاز دارند.'
        }, 400);
      }

      const shuffled = shuffle(players);
      let selected = [];

      if (scenario === 'negotiation') {
        selected = [
          'godfather',
          'mafia',
          'negotiator',
          'doctor',
          'detective',
          'sniper',
          'journalist',
          'armored',
          'citizen'
        ];
      } else if (scenario === 'commando') {
        selected = [
          'godfather',
          'nato',
          'hostage_taker',
          'commando',
          'detective',
          'doctor',
          'guard',
          'gunner',
          'citizen'
        ];
      } else {
        selected = ['godfather'];

        for (let i = 1; i < mafiaCount(players.length); i++) {
          selected.push('mafia');
        }

        for (let i = 0; i < independentCount(players.length); i++) {
          selected.push('independent');
        }

        if (players.length >= 6) selected.push('doctor');
        if (players.length >= 7) selected.push('detective');
      }

      while (selected.length < players.length) {
        selected.push('citizen');
      }

      selected = selected.slice(0, players.length);

      const assignments = selected.map((role, index) => ({
        roomcode,
        userId: shuffled[index].UserId,
        role,
        isRevealed: false
      }));

      for (const oldRole of roles) {
        await remove(C.roles, oldRole.$id);
      }

      for (const assignment of assignments) {
        await create(C.roles, assignment);
      }

      for (const player of players) {
        await update(C.players, player.$id, {
          isAlive: true,
          isSilenced: false,
          canVote: true,
          hasSpoken: false
        });
      }

      const resetPhases = [
        'night',
        'discussion',
        'voting',
        'defense',
        'finalVoting',
        'abilityHistory'
      ];

      for (const phaseName of resetPhases) {
        await clearVotes(phaseName);
      }

      await update(C.rooms, room.$id, {
        status: 'active',
        currentphase: 'night',
        isPaused: false,
        winner: '',
        phaseDuration: C.night,
        phaseStartedAt: new Date().toISOString()
      });

      return res.json({
        success: true,
        message: 'بازی شروع شد.',
        phase: 'night',
        scenario,
        playerCount: players.length
      });
    }

    // ------------------------------------------
    // ROLE INFORMATION
    // ------------------------------------------

    if (action === 'myRole') {
      const role = getRole(userId);

      if (!role) {
        return res.json({
          success: false,
          message: 'نقش شما تعیین نشده است.'
        }, 404);
      }

      return res.json({
        success: true,
        role,
        isRevealed: false
      });
    }

    if (action === 'moderatorRoles') {
      if (!isModerator) {
        return res.json({
          success: false,
          message: 'فقط مدیر بازی می‌تواند نقش‌ها را مشاهده کند.'
        }, 403);
      }

      return res.json({
        success: true,
        roles: roles.map(r => ({
          userId: r.userId,
          role: r.role
        }))
      });
    }

    // ------------------------------------------
    // PAUSE / RESUME
    // ------------------------------------------

    if (action === 'pauseGame') {
      if (!isModerator) {
        return res.json({
          success: false,
          message: 'دسترسی مدیر ندارید.'
        }, 403);
      }

      if (room.status !== 'active') {
        return res.json({
          success: false,
          message: 'بازی فعال نیست.'
        }, 400);
      }

      if (room.isPaused === true) {
        await update(C.rooms, room.$id, {
          isPaused: false,
          phaseStartedAt: new Date().toISOString()
        });

        return res.json({
          success: true,
          isPaused: false,
          message: 'بازی ادامه پیدا کرد.'
        });
      }

      const started = Date.parse(room.phaseStartedAt || '');
      const duration = Number(room.phaseDuration || 60);

      if (!Number.isFinite(started)) {
        return res.json({
          success: false,
          message: 'زمان مرحله معتبر نیست.'
        }, 400);
      }

      const remaining = Math.max(
        0,
        duration - Math.floor((Date.now() - started) / 1000)
      );

      await update(C.rooms, room.$id, {
        isPaused: true,
        phaseDuration: remaining
      });

      return res.json({
        success: true,
        isPaused: true,
        remainingSeconds: remaining,
        message: 'بازی متوقف شد.'
      });
    }

    // ------------------------------------------
    // NIGHT ACTIONS
    // ------------------------------------------

    if (action === 'nightAction') {
      if (
        room.status !== 'active' ||
        room.currentphase !== 'night' ||
        room.isPaused === true
      ) {
        return res.json({
          success: false,
          message: 'اکنون زمان عملیات شب نیست.'
        }, 400);
      }

      const started = Date.parse(room.phaseStartedAt || '');
      const duration = Number(room.phaseDuration || C.night);

      if (
        !Number.isFinite(started) ||
        Date.now() - started >= duration * 1000
      ) {
        return res.json({
          success: false,
          message: 'زمان عملیات شب تمام شده است.'
        }, 400);
      }

      if (!isAlive(userId)) {
        return res.json({
          success: false,
          message: 'بازیکن حذف‌شده اجازه عملیات ندارد.'
        }, 403);
      }

      const myRole = getRole(userId);
      const targetId = String(body.targetUserId || '').trim();
      const ability = String(body.ability || '').trim();
      const target = players.find(p => p.UserId === targetId);
      const targetRole = getRole(targetId);

      if (!targetId || !target || target.isAlive === false) {
        return res.json({
          success: false,
          message: 'هدف انتخاب‌شده معتبر نیست.'
        }, 400);
      }

      if (targetId === userId && myRole !== 'doctor') {
        return res.json({
          success: false,
          message: 'فقط دکتر می‌تواند خودش را هدف نجات قرار دهد.'
        }, 400);
      }

      if (
        MAFIA_ROLES.includes(myRole) &&
        MAFIA_ROLES.includes(targetRole)
      ) {
        return res.json({
          success: false,
          message: 'نمی‌توانید هم‌تیمی خود را هدف بگیرید.'
        }, 400);
      }

      const nightVotes = await getVotes('night');

      // هر بازیکن در هر شب فقط یک عملیات از هر نوع ثبت می‌کند.
      const alreadyActed = type =>
        nightVotes.some(v =>
          v.voterId === userId &&
          v.voteType === type
        );

      // مافیا و مافیای جذب‌شده
      if (MAFIA_ROLES.includes(myRole) &&
          ['godfather', 'mafia', 'recruited_mafia'].includes(myRole)) {
        if (alreadyActed('night_kill')) {
          return res.json({
            success: false,
            message: 'رأی شب شما قبلاً ثبت شده است.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'night_kill'
        });

        return res.json({
          success: true,
          message: 'رأی شب مافیا ثبت شد.'
        });
      }

      // دکتر
      if (myRole === 'doctor') {
        if (alreadyActed('doctor_save')) {
          return res.json({
            success: false,
            message: 'امشب قبلاً از یک بازیکن محافظت کرده‌اید.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'doctor_save'
        });

        return res.json({
          success: true,
          message: 'عملیات نجات دکتر ثبت شد.'
        });
      }

      // نگهبان
      if (myRole === 'guard') {
        if (targetId === userId) {
          return res.json({
            success: false,
            message: 'نگهبان نمی‌تواند خودش را محافظت کند.'
          }, 400);
        }

        if (alreadyActed('guard_save')) {
          return res.json({
            success: false,
            message: 'امشب قبلاً نگهبانی داده‌اید.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'guard_save'
        });

        return res.json({
          success: true,
          message: 'محافظت نگهبان ثبت شد.'
        });
      }

      // کارآگاه
      if (myRole === 'detective') {
        if (alreadyActed('detective_check')) {
          return res.json({
            success: false,
            message: 'امشب قبلاً استعلام گرفته‌اید.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'detective_check'
        });

        return res.json({
          success: true,
          targetUserId: targetId,
          isMafia:
            targetRole === 'godfather'
              ? false
              : MAFIA_ROLES.includes(targetRole),
          message: 'نتیجه بررسی کارآگاه'
        });
      }

      // تک‌تیرانداز: یک شلیک در کل بازی
      if (myRole === 'sniper') {
        if (await hasUsed(userId, 'sniper_shot')) {
          return res.json({
            success: false,
            message: 'تک‌تیرانداز فقط یک بار در بازی شلیک می‌کند.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'sniper_shot'
        });

        await recordOnce(userId, 'sniper_shot', targetId);

        return res.json({
          success: true,
          message: 'شلیک تک‌تیرانداز ثبت شد.'
        });
      }

      // مذاکره‌کننده
      if (myRole === 'negotiator') {
        if (ability !== 'recruit') {
          return res.json({
            success: false,
            message: 'توانایی مذاکره‌کننده جذب بازیکن است.'
          }, 400);
        }

        if (await hasUsed(userId, 'negotiator_recruit')) {
          return res.json({
            success: false,
            message: 'توانایی جذب قبلاً استفاده شده است.'
          }, 400);
        }

        if (!['citizen', 'armored'].includes(targetRole)) {
          return res.json({
            success: false,
            message: 'فقط شهروند یا زره‌پوش واجد شرایط جذب است.'
          }, 400);
        }

        const deadMafia = roles.some(roleRow =>
          MAFIA_ROLES.includes(roleRow.role) &&
          players.some(p =>
            p.UserId === roleRow.userId &&
            p.isAlive === false
          )
        );

        if (!deadMafia) {
          return res.json({
            success: false,
            message: 'جذب پس از حذف یکی از اعضای مافیا فعال می‌شود.'
          }, 400);
        }

        const targetRoleRow = roles.find(
          r => r.userId === targetId
        );

        if (!targetRoleRow) {
          return res.json({
            success: false,
            message: 'نقش هدف پیدا نشد.'
          }, 400);
        }

        await update(C.roles, targetRoleRow.$id, {
          role: 'recruited_mafia'
        });

        await recordOnce(
          userId,
          'negotiator_recruit',
          targetId
        );

        await reload();

        return res.json({
          success: true,
          message: 'بازیکن به گروه مافیا جذب شد.'
        });
      }

      // خبرنگار
      if (myRole === 'journalist') {
        if (alreadyActed('journalist_check')) {
          return res.json({
            success: false,
            message: 'امشب بررسی خبرنگار را انجام داده‌اید.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'journalist_check'
        });

        return res.json({
          success: true,
          isRecruited: targetRole === 'recruited_mafia',
          message: targetRole === 'recruited_mafia'
            ? 'این بازیکن جذب گروه مافیا شده است.'
            : 'این بازیکن مافیای جذب‌شده نیست.'
        });
      }

      // ناتو: حدس یک‌بارمصرف نقش
      if (myRole === 'nato') {
        const guessRole = String(body.guessRole || '').trim();

        if (ability !== 'guess' || !guessRole) {
          return res.json({
            success: false,
            message: 'ناتو باید نقش هدف را حدس بزند.'
          }, 400);
        }

        if (await hasUsed(userId, 'nato_guess')) {
          return res.json({
            success: false,
            message: 'حدس ناتو فقط یک بار در بازی قابل استفاده است.'
          }, 400);
        }

        const correct = guessRole === targetRole;

        await recordOnce(userId, 'nato_guess', targetId);

        if (correct) {
          await removePlayer(targetId);
        }

        const winner = correct ? await checkWinner() : '';

        return res.json({
          success: true,
          correct,
          winner: winner || null,
          message: correct
            ? 'حدس ناتو درست بود؛ بازیکن حذف شد.'
            : 'حدس ناتو اشتباه بود.'
        });
      }

      // گروگان‌گیر
      if (myRole === 'hostage_taker') {
        if (alreadyActed('hostage_taker_block')) {
          return res.json({
            success: false,
            message: 'امشب عملیات گروگان‌گیری را انجام داده‌اید.'
          }, 400);
        }

        const history = await getVotes('abilityHistory');
        const previous = history
          .filter(v => v.voterId === userId &&
            v.voteType === 'hostage_taker_block')
          .slice(-1)[0];

        if (previous && previous.targetId === targetId) {
          return res.json({
            success: false,
            message: 'نمی‌توانید در دو شب متوالی یک بازیکن را هدف بگیرید.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'hostage_taker_block'
        });

        await recordOnce(
          userId,
          'hostage_taker_block',
          targetId
        );

        return res.json({
          success: true,
          message: 'عملیات گروگان‌گیری ثبت شد.'
        });
      }

      // تفنگدار
      if (myRole === 'gunner') {
        if (alreadyActed('gunner_give')) {
          return res.json({
            success: false,
            message: 'امشب سهمیه توزیع اسلحه را استفاده کرده‌اید.'
          }, 400);
        }

        if (targetId === userId) {
          return res.json({
            success: false,
            message: 'نمی‌توانید به خودتان اسلحه بدهید.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'gunner_give'
        });

        return res.json({
          success: true,
          message: 'انتخاب دریافت‌کننده اسلحه ثبت شد.'
        });
      }

      return res.json({
        success: false,
        message: 'نقش شما در این شب توانایی فعالی ندارد.'
      }, 403);
    }

    // ------------------------------------------
    // ADVANCE PHASE
    // ------------------------------------------

    if (action === 'advancePhase') {
      if (!isModerator) {
        return res.json({
          success: false,
          message: 'فقط میزبان یا مدیر می‌تواند مرحله را تغییر دهد.'
        }, 403);
      }

      if (
        room.status !== 'active' ||
        room.isPaused === true
      ) {
        return res.json({
          success: false,
          message: 'بازی فعال نیست یا متوقف شده است.'
        }, 400);
      }

      const started = Date.parse(room.phaseStartedAt || '');
      const duration = Number(room.phaseDuration || 60);

      if (
        !Number.isFinite(started) ||
        Date.now() - started < duration * 1000
      ) {
        const remaining = Number.isFinite(started)
          ? Math.max(
              0,
              duration - Math.floor((Date.now() - started) / 1000)
            )
          : duration;

        return res.json({
          success: false,
          message: `هنوز ${remaining} ثانیه باقی مانده است.`,
          remainingSeconds: remaining
        }, 400);
      }

      let next = '';

      // ----------------------------------------
      // NIGHT -> DISCUSSION
      // ----------------------------------------

      if (room.currentphase === 'night') {
        const night = await getVotes('night');

        const saves = night.filter(v =>
          ['doctor_save', 'guard_save'].includes(v.voteType)
        );

        const protectedIds = new Set(
          saves.map(v => v.targetId)
        );

        // نگهبان می‌تواند هدف گروگان‌گیر را از مسدودشدن نجات دهد.
        const guardProtected = new Set(
          night
            .filter(v => v.voteType === 'guard_save')
            .map(v => v.targetId)
        );

        const blocks = night.filter(
          v => v.voteType === 'hostage_taker_block'
        );

        const blockedIds = new Set(
          blocks
            .filter(v => !guardProtected.has(v.targetId))
            .map(v => v.targetId)
        );

        // اگر هدف گروگان‌گیر محافظت نشده باشد،
        // توانایی ویژه او در این شب اجرا نمی‌شود.
        const validNightAction = vote => {
          if (!blockedIds.has(vote.voterId)) return true;

          return [
            'night_kill',
            'hostage_taker_block'
          ].includes(vote.voteType);
        };

        const kills = night.filter(v =>
          v.voteType === 'night_kill' &&
          validNightAction(v)
        );

        const sniperShots = night.filter(v =>
          v.voteType === 'sniper_shot' &&
          validNightAction(v)
        );

        // عملیات تفنگدار فعلاً فقط به‌عنوان انتخاب دریافت‌کننده ثبت می‌شود.
        // شلیک دریافت‌کننده نیازمند کنترل جداگانه در رابط بازی است.

        const attackTargets = [];

        const mafiaTarget = countVotes(kills);
        if (mafiaTarget) {
          attackTargets.push({
            targetId: mafiaTarget,
            attackerIds: kills
              .filter(v => v.targetId === mafiaTarget)
              .map(v => v.voterId),
            type: 'mafia'
          });
        }

        for (const shot of sniperShots) {
          attackTargets.push({
            targetId: shot.targetId,
            attackerIds: [shot.voterId],
            type: 'sniper'
          });
        }

        const eliminated = new Set();

        for (const attack of attackTargets) {
          const victim = players.find(
            p => p.UserId === attack.targetId
          );

          if (
            !victim ||
            victim.isAlive === false ||
            protectedIds.has(victim.UserId)
          ) {
            continue;
          }

          const victimRole = getRole(victim.UserId);

          // زره‌پوش: ضربه اول فقط زره را می‌شکند.
          if (victimRole === 'armored') {
            const alreadyBroken = await hasUsed(
              victim.UserId,
              'armor_broken'
            );

            if (!alreadyBroken) {
              await recordOnce(
                victim.UserId,
                'armor_broken',
                victim.UserId
              );
              continue;
            }
          }

          // تکاور در برابر حمله مافیا واکنش نشان می‌دهد.
          if (
            victimRole === 'commando' &&
            attack.type === 'mafia'
          ) {
            const attackers = attack.attackerIds
              .filter(id => isAlive(id));

            const godfatherAttacked = attackers.some(
              id => getRole(id) === 'godfather'
            );

            if (godfatherAttacked) {
              // طبق قانون این سناریو، حمله پدرخوانده
              // باعث حذف هیچ‌کس در این برخورد نمی‌شود.
              continue;
            }

            // در صورت حمله سایر اعضای مافیا،
            // تکاور و مهاجم مافیایی حذف می‌شوند.
            await removePlayer(victim.UserId);
            eliminated.add(victim.UserId);

            for (const attackerId of attackers) {
              if (MAFIA_ROLES.includes(getRole(attackerId))) {
                await removePlayer(attackerId);
                eliminated.add(attackerId);
              }
            }

            continue;
          }

          await removePlayer(victim.UserId);
          eliminated.add(victim.UserId);
        }

        await clearVotes('night');

        const winner = await checkWinner();

        if (winner) {
          return res.json({
            success: true,
            phase: 'finished',
            winner,
            message: 'بازی به پایان رسید.'
          });
        }

        next = 'discussion';
      }

      // ----------------------------------------
      // DISCUSSION -> VOTING
      // ----------------------------------------

      else if (room.currentphase === 'discussion') {
        next = 'voting';
      }

      // ----------------------------------------
      // VOTING -> DEFENSE
      // ----------------------------------------

      else if (room.currentphase === 'voting') {
        const allVotes = await getVotes('voting');

        const valid = allVotes.filter(v =>
          alive().some(p =>
            p.UserId === v.voterId &&
            p.canVote !== false
          ) &&
          alive().some(p =>
            p.UserId === v.targetId
          )
        );

        const candidateId = countVotes(valid);

        await clearVotes('voting');
        await clearVotes('defense');
        await clearVotes('finalVoting');

        if (!candidateId) {
          next = 'night';
        } else {
          await addVote({
            voterId: 'SYSTEM_DEFENSE',
            targetId: candidateId,
            phase: 'defense',
            voteType: 'defense_target'
          });

          next = 'defense';
        }
      }

      // ----------------------------------------
      // DEFENSE -> FINAL VOTING
      // ----------------------------------------

      else if (room.currentphase === 'defense') {
        const marker = (await getVotes('defense')).find(v =>
          v.voterId === 'SYSTEM_DEFENSE' &&
          v.voteType === 'defense_target'
        );

        if (!marker) {
          return res.json({
            success: false,
            message: 'نامزد دفاعیه پیدا نشد.'
          }, 400);
        }

        next = 'finalVoting';
      }

      // ----------------------------------------
      // FINAL VOTING -> NIGHT
      // ----------------------------------------

      else if (room.currentphase === 'finalVoting') {
        const marker = (await getVotes('defense')).find(v =>
          v.voterId === 'SYSTEM_DEFENSE' &&
          v.voteType === 'defense_target'
        );

        if (!marker) {
          return res.json({
            success: false,
            message: 'نامزد دفاعیه پیدا نشد.'
          }, 400);
        }

        const living = alive();
        const finalVotes = await getVotes('finalVoting');

        const validVoters = new Set(
          living
            .filter(p => p.canVote !== false)
            .map(p => p.UserId)
        );

        const uniqueVoters = new Set(
          finalVotes
            .filter(v =>
              v.targetId === marker.targetId &&
              validVoters.has(v.voterId)
            )
            .map(v => v.voterId)
        );

        // نصف بازیکنان زنده؛ برای تعداد فرد رو به بالا گرد می‌شود.
        const required = Math.ceil(living.length / 2);
        const candidate = players.find(
          p => p.UserId === marker.targetId
        );

        let removed = false;

        if (
          candidate &&
          candidate.isAlive !== false &&
          uniqueVoters.size >= required
        ) {
          removed = await removePlayer(candidate.UserId);
        }

        await clearVotes('finalVoting');
        await clearVotes('defense');

        const winner = await checkWinner();

        if (winner) {
          return res.json({
            success: true,
            phase: 'finished',
            winner,
            removed,
            finalVoteCount: uniqueVoters.size,
            requiredVotes: required,
            message: 'بازی به پایان رسید.'
          });
        }

        next = 'night';
      }

      else {
        return res.json({
          success: false,
          message: 'مرحله فعلی معتبر نیست.'
        }, 400);
      }

      const durationNext = await phase(next);

      return res.json({
        success: true,
        phase: next,
        duration: durationNext,
        message: 'مرحله بازی تغییر کرد.'
      });
    }

    return res.json({
      success: false,
      message: 'عملیات درخواست‌شده معتبر نیست.'
    }, 400);

  } catch (e) {
    if (typeof error === 'function') {
      error(e.message || String(e));
    } else if (typeof log === 'function') {
      log(e.message || String(e));
    }

    return res.json({
      success: false,
      message: e.message || 'خطای داخلی سرور رخ داد.'
    }, 500);
  }
};