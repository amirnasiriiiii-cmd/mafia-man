'use strict';

import { randomUUID, createHash } from 'node:crypto';

const C = {
  endpoint: 'https://fra.cloud.appwrite.io/v1',
  projectId: '6b07ab18000a7a4b0bcc',
  databaseId: '6b07af6f000798319ab0',

  rooms: '6b07af9d00191c9f315e',
  players: '6b07b22000258b36e472',
  roles: '6b07b38700091cb0fcbe',
  votes: '6b0b64e800311c669e35',
  messages: '6b07b4dd003d807c28e1',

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

// نقش‌های معتبر موتور بازی؛ حدس نقش باید فقط از این فهرست پذیرفته شود.
const KNOWN_ROLES = new Set([
  'godfather', 'mafia', 'independent', 'citizen', 'doctor',
  'detective', 'negotiator', 'sniper', 'journalist', 'armored',
  'nato', 'hostage_taker', 'commando', 'guard', 'gunner',
  'recruited_mafia', 'jack', 'nostradamus'
]);

const shuffle = array => {
  const a = [...array];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};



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
    const getHeader = (name) => {
      if (headers && typeof headers.get === 'function') {
        return headers.get(name) || '';
      }
      const wanted = String(name).toLowerCase();
      for (const [key, value] of Object.entries(headers || {})) {
        if (String(key).toLowerCase() === wanted) {
          return Array.isArray(value) ? value[0] : value;
        }
      }
      return '';
    };
    const userId = String(getHeader('x-appwrite-user-id') || '').trim();

    // Server API keys must only come from the function's protected environment.
    // Do not accept a key forwarded in request headers from a client.
    const apiKey = String(process.env.APPWRITE_API_KEY || '').trim();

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

    let body = req.bodyJson;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      if (typeof req.body === 'string') {
        const rawBody = req.body.trim();
        body = rawBody ? JSON.parse(rawBody) : {};
      } else {
        body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? req.body
          : {};
      }
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};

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

      const allRows = [];
      const pageSize = 100;
      for (let offset = 0; offset < 1000; offset += pageSize) {
        const pageParams = new URLSearchParams(params.toString());
        pageParams.append('queries[]', JSON.stringify({
          method: 'limit',
          values: [pageSize]
        }));
        pageParams.append('queries[]', JSON.stringify({
          method: 'offset',
          values: [offset]
        }));

        const result = await api(
          tableId,
          '?' + pageParams.toString()
        );
        const batch = result.rows || [];
        allRows.push(...batch);
        if (batch.length < pageSize) break;
      }
      return allRows;
    }

    async function create(tableId, data, rowId = makeId()) {
      return api(tableId, '', {
        method: 'POST',
        body: {
          rowId,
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

    // قفل با مهلت انقضا: اگر اجرای تابع قبل از finally متوقف شود،
    // رکورد قفل پس از ۵ دقیقه قابل بازیابی خواهد بود.
    async function acquireLock(tableId, rowId, data, leaseMs = 20 * 60 * 1000) {
      try {
        return await create(tableId, data, rowId);
      } catch (createError) {
        let existing = null;
        try {
          existing = await api(
            tableId,
            '/' + encodeURIComponent(rowId)
          );
        } catch (readError) {
          // نبودن رکورد یعنی خطای ایجاد احتمالاً گذرا بوده است؛
          // یک بار دیگر ایجاد را امتحان می‌کنیم.
        }

        if (existing) {
          const createdAt = Date.parse(existing.$createdAt || '');
          if (!Number.isFinite(createdAt) || Date.now() - createdAt < leaseMs) {
            throw new Error('این عملیات هم‌اکنون در حال اجرا است.');
          }

          // فقط قفل منقضی‌شده حذف می‌شود؛ ایجاد مجدد شناسه یکتا است.
          await remove(tableId, rowId);
        }

        return create(tableId, data, rowId);
      }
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

    // هر شب شناسه مستقل دارد تا عملیات دیررس شب قبل وارد محاسبات شب بعد نشود.
    // شناسه در همان فیلد phase ذخیره می‌شود و به ستون جدید دیتابیس نیاز ندارد.
    function currentNightPhaseTag() {
      if (!room?.phaseStartedAt) {
        throw new Error('زمان شروع مرحله شب ثبت نشده است.');
      }
      return 'night_' + stableActionId(
        `${roomcode}:night-round:${room.phaseStartedAt}`
      ).slice(0, 16);
    }

    async function getNightVotes() {
      return list(C.votes, [
        equal('roomcode', roomcode),
        equal('phase', currentNightPhaseTag())
      ]);
    }

    async function getRoomSettings() {
      try {
        const rows = await list(C.messages, [
          equal('roomcode', roomcode),
          equal('messageType', 'room_settings')
        ]);
        const row = rows[0];
        if (!row?.content) return {};
        const parsed = JSON.parse(row.content);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch (settingsError) {
        // اتاق‌های قدیمی ممکن است رکورد تنظیمات نداشته باشند؛
        // در این حالت از زمان پیش‌فرض ثبت‌شده روی خود اتاق استفاده می‌شود.
        return {};
      }
    }

    async function clearVotes(phaseName) {
      if (phaseName === 'night') {
        // پاک‌سازی هم عملیات شب فعلی و هم رکوردهای قدیمی سازگار با نسخه قبل.
        const rows = await list(C.votes, [equal('roomcode', roomcode)]);
        for (const row of rows.filter(v =>
          v.phase === 'night' || String(v.phase || '').startsWith('night_')
        )) {
          await remove(C.votes, row.$id);
        }
        return;
      }
      const rows = await getVotes(phaseName);
      for (const row of rows) {
        await remove(C.votes, row.$id);
      }
    }

    // شناسه قطعی برای عملیات حساس: شناسه ردیف Appwrite نقش قفل یکتا را دارد.
    // درخواست هم‌زمان همان بازیکن/توانایی نمی‌تواند رکورد دوم بسازد.
    const stableActionId = key =>
      createHash('sha256')
        .update(String(key))
        .digest('hex')
        .slice(0, 32);

    const ONE_TIME_ABILITIES = new Set([
      'gunner_shot',
      'sniper_shot',
      'negotiator_recruit',
      'nato_guess',
      'armor_broken'
    ]);

    async function addVote(data) {
      const rowData = { roomcode, ...data };
      let rowId;

      if (
        data.phase === 'night' &&
        data.voterId &&
        data.voteType
      ) {
        // phase اختصاصی هر شب مانع ورود عملیات دیررس به شب بعد می‌شود.
        const nightTag = currentNightPhaseTag();
        rowData.phase = nightTag;
        rowId = stableActionId(
          `${roomcode}:${nightTag}:${data.voterId}:${data.voteType}`
        );
      } else if (
        data.phase === 'abilityHistory' &&
        data.voterId &&
        ONE_TIME_ABILITIES.has(data.voteType)
      ) {
        rowId = stableActionId(
          `${roomcode}:ability:${data.voterId}:${data.voteType}`
        );
      } else if (
        data.phase === 'abilityHistory' &&
        data.voterId &&
        (String(data.voteType || '').startsWith('jack_curse:') ||
         String(data.voteType || '').startsWith('jack_round:'))
      ) {
        // رکوردهای جک برای هر شب شناسه مستقل و idempotent دارند.
        rowId = stableActionId(
          `${roomcode}:jack:${data.voterId}:${data.voteType}`
        );
      } else if (
        data.phase === 'abilityHistory' &&
        data.voterId &&
        String(data.voteType || '').startsWith('nostradamus_')
      ) {
        rowId = stableActionId(
          `${roomcode}:nostradamus:${data.voterId}:${data.voteType}`
        );
      }

      return create(C.votes, rowData, rowId || makeId());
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

    // رکورد گرداننده برای احراز هویت و نمایش نام نگه داشته می‌شود،
    // اما او عضو تیم بازیکنان نیست و هرگز نقش یا رأی دریافت نمی‌کند.
    let roomMembers = players;
    const isHost = room.hostId === userId;
    const me = roomMembers.find(p => p.UserId === userId) || null;

    if (!me && !isHost) {
      return res.json({
        success: false,
        message: 'شما عضو این اتاق نیستید.'
      }, 403);
    }

    let isModerator =
      isHost ||
      room.assistantModeratorId === userId;

    players = roomMembers.filter(player => player.UserId !== room.hostId);

    const getRole = uid =>
      roles.find(r => r.userId === uid)?.role || '';

    const alive = () =>
      players.filter(p => p.isAlive !== false);

    const isAlive = uid =>
      alive().some(p => p.UserId === uid);

    async function hasUsed(uid, type) {
      const history = await getVotes('abilityHistory');
      return history.some(v => v.voterId === uid && v.voteType === type);
    }

    async function recordOnce(uid, type, targetId) {
      return addVote({ voterId: uid, targetId: targetId || uid, phase: 'abilityHistory', voteType: type });
    }

    async function removePlayer(uid) {
      const player = players.find(p => p.UserId === uid);
      if (!player || player.isAlive === false) return false;
      await update(C.players, player.$id, { isAlive: false, canVote: false, isSilenced: false });
      player.isAlive = false;
      player.canVote = false;
      player.isSilenced = false;
      return true;
    }

    async function reload() {
      room = await getRoom();
      roomMembers = await getPlayers();
      // میزبان در جدول برای احراز هویت باقی می‌ماند، اما هر بار پس از
      // بارگذاری مجدد نیز از فهرست بازیکنان و تخصیص نقش کنار گذاشته می‌شود.
      players = roomMembers.filter(player => player.UserId !== room.hostId);
      isModerator = isHost || room.assistantModeratorId === userId;
      roles = await getRoles();
    }

    
async function phase(next) {
  // زمان مراحل فقط توسط موتور بازی تعیین می‌شود؛ تنظیمات قدیمی اتاق نادیده گرفته می‌شوند.
  const duration =
    next === 'night'
      ? C.night
      : next === 'discussion'
        ? C.discussion
        : next === 'defense'
          ? C.defense
          : C.voting;

  const changes = {
    currentphase: next,
    phaseDuration: duration,
    phaseStartedAt: new Date().toISOString(),
    isPaused: false
  };

  if (next === 'discussion') {
    const history = await getVotes('abilityHistory');
    const firstNight = history.find(row => row.voteType === 'nostradamus_first_night_started');
    if (firstNight && !history.some(row => row.voteType === 'nostradamus_first_night_closed')) {
      await addVote({
        voterId: 'SYSTEM',
        targetId: firstNight.targetId,
        phase: 'abilityHistory',
        voteType: 'nostradamus_first_night_closed'
      });
    }
    const livingPlayers = players.filter(p => p.isAlive !== false);
    const previousIndex = livingPlayers.findIndex(p => p.UserId === room.currentSpeakerId);
    const nextSpeaker = livingPlayers.length
      ? livingPlayers[(previousIndex + 1 + livingPlayers.length) % livingPlayers.length]
      : null;
    changes.currentSpeakerId = nextSpeaker?.UserId || '';
    room.currentSpeakerId = changes.currentSpeakerId;
  }

  await update(C.rooms, room.$id, changes);

  room.currentphase = next;
  room.phaseDuration = duration;
  room.phaseStartedAt = changes.phaseStartedAt;
  room.isPaused = false;

  // ثبت نشانگر هر شب برای تشخیص دقیق «دو شب متوالی» در توانایی جک.
  if (next === 'night') {
    const history = await getVotes('abilityHistory');
    const firstNightStarted = history.some(row => row.voteType === 'nostradamus_first_night_started');
    if (!firstNightStarted) {
      await addVote({
        voterId: 'SYSTEM',
        targetId: currentNightPhaseTag(),
        phase: 'abilityHistory',
        voteType: 'nostradamus_first_night_started'
      });
    }
    const jack = roles.find(row => row.role === 'jack');
    if (jack && isAlive(jack.userId)) {
      const nightTag = currentNightPhaseTag();
      await addVote({
        voterId: jack.userId,
        targetId: nightTag,
        phase: 'abilityHistory',
        voteType: 'jack_round:' + nightTag
      });
    }
  }

  return duration;
}


    function countVotes(rows) {
      const counts = {};
      const countedVoters = new Set();

      for (const vote of rows) {
        const voterId = String(vote.voterId || '').trim();
        const targetId = String(vote.targetId || '').trim();

        // هر بازیکن در هر مرحله فقط یک رأی مؤثر دارد؛
        // رکوردهای تکراری یا درخواست‌های هم‌زمان نباید وزن رأی را زیاد کنند.
        if (!voterId || !targetId || countedVoters.has(voterId)) continue;

        countedVoters.add(voterId);
        counts[targetId] = (counts[targetId] || 0) + 1;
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

  // اگر هیچ بازیکنی زنده نمانده باشد،
  // بازی بدون برنده پایان پیدا می‌کند.
  if (living.length === 0) {
    await update(C.rooms, room.$id, {
      status: 'finished',
      currentphase: 'finished',
      winner: 'draw',
      isPaused: false
    });

    return 'draw';
  }

  const history = await getVotes('abilityHistory');
  const nostradamus = roles.find(row => row.role === 'nostradamus');
  const nostradamusAlignment = nostradamus
    ? history.find(row => row.voterId === nostradamus.userId && row.voteType === 'nostradamus_alignment')?.targetId || ''
    : '';
  const mafiaIds = new Set(
    roles
      .filter(r => MAFIA_ROLES.includes(r.role))
      .map(r => r.userId)
  );
  const independentIds = new Set(
    roles.filter(r => ['independent', 'jack'].includes(r.role)).map(r => r.userId)
  );
  if (nostradamus && nostradamusAlignment === 'mafia') mafiaIds.add(nostradamus.userId);

  const mafiaAlive = living.filter(p => mafiaIds.has(p.UserId)).length;
  const independentAlive = living.filter(p => independentIds.has(p.UserId)).length;
  const otherAlive = living.length - mafiaAlive;

  const jack = roles.find(row => row.role === 'jack');
  const jackAlive = !!jack && living.some(p => p.UserId === jack.userId);
  let jackCursedAlive = 0;
  if (jackAlive) {
    const history = await getVotes('abilityHistory');
    const cursedTargets = new Set(
      history
        .filter(row =>
          row.voterId === jack.userId &&
          String(row.voteType || '').startsWith('jack_curse:')
        )
        .map(row => row.targetId)
        .filter(targetId => living.some(p => p.UserId === targetId))
    );
    jackCursedAlive = cursedTargets.size;
  }

  let winner = '';

  // شرط ویژه جک مقدم بر شرط برد سایر گروه‌ها بررسی می‌شود.
  if (jackAlive && jackCursedAlive >= 3) {
    winner = 'jack';
  }
  // اگر مافیا حذف شود، مستقل‌های زنده طبق شرط برد مستقل پیروز می‌شوند؛
  // در غیر این صورت پیروزی با شهروندان است.
  else if (mafiaAlive === 0) {
    winner = independentAlive > 0 ? 'independent' : 'citizens';
  }
  // تعداد مافیا به تعداد سایر بازیکنان رسیده یا بیشتر شده است.
  else if (mafiaAlive >= otherAlive) {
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



    // ------------------------------------------
    // GET GAME STATE
    // ------------------------------------------

    if (action === 'getState') {
      const nightRows = room.currentphase === 'night' ? await getNightVotes() : [];

      const submittedBlocks = nightRows.filter(
        v => v.voteType === 'hostage_taker_block'
      );
      let effectiveBlocks = [...submittedBlocks];
      let protectedByGuard = new Set();

      for (let pass = 0; pass <= submittedBlocks.length; pass++) {
        const currentlyTargeted = new Set(
          effectiveBlocks.map(v => v.targetId)
        );
        protectedByGuard = new Set(
          nightRows
            .filter(v =>
              v.voteType === 'guard_save' &&
              !currentlyTargeted.has(v.voterId)
            )
            .map(v => v.targetId)
        );
        const nextBlocks = effectiveBlocks.filter(v =>
          !currentlyTargeted.has(v.voterId) &&
          !protectedByGuard.has(v.targetId)
        );
        if (nextBlocks.length === effectiveBlocks.length) break;
        effectiveBlocks = nextBlocks;
      }

      const blockedByHostage = new Set(
        effectiveBlocks.map(v => v.targetId)
      );
      const hasGun = nightRows.some(v =>
        v.voteType === 'gunner_give' &&
        v.targetId === userId &&
        !blockedByHostage.has(v.voterId)
      ) &&
        !blockedByHostage.has(userId) &&
        !nightRows.some(v =>
          v.voteType === 'gunner_shot' && v.voterId === userId
        ) &&
        !(await hasUsed(userId, 'gunner_shot'));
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

      const privateHistory = await getVotes('abilityHistory');
      const myNostradamusChecks = getRole(userId) === 'nostradamus'
        ? privateHistory.filter(row => row.voterId === userId && String(row.voteType || '').startsWith('nostradamus_check_'))
            .map(row => ({ targetId: row.targetId, result: String(row.voteType).endsWith('_mafia') ? 'mafia' : 'citizens' }))
        : [];
      const myNostradamusAlignment = getRole(userId) === 'nostradamus'
        ? privateHistory.find(row => row.voterId === userId && row.voteType === 'nostradamus_alignment')?.targetId || ''
        : '';

      return res.json({
        success: true,
        nostradamus: getRole(userId) === 'nostradamus'
          ? { checks: myNostradamusChecks, alignment: myNostradamusAlignment }
          : null,
        room: {
          roomcode: room.roomcode,
          status: room.status,
          currentphase: room.currentphase,
          currentSpeakerId: room.currentSpeakerId || '',
          isPaused: room.isPaused,
          phaseDuration: room.phaseDuration,
          phaseStartedAt: room.phaseStartedAt,
          winner: room.winner,
          defenseTargetId: marker?.targetId || null
        },
        hasGun,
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
      // فقط مالک اصلی اتاق اجازه شروع بازی دارد؛ کمک‌گرداننده مجوز شروع ندارد.
      if (!isHost) {
        return res.json({
          success: false,
          message: 'فقط میزبان اصلی اتاق می‌تواند بازی را شروع کند.'
        }, 403);
      }

      const startLockId = stableActionId(`${roomcode}:start-game`);
      try {
        await acquireLock(C.votes, startLockId, {
          roomcode,
          voterId: 'SYSTEM_START_LOCK',
          targetId: roomcode,
          phase: 'phaseLock',
          voteType: 'game_start_lock'
        });
      } catch (lockError) {
        return res.json({
          success: false,
          message: 'شروع بازی توسط مدیر دیگری در حال انجام است؛ کمی بعد دوباره تلاش کنید.'
        }, 409);
      }

      try {
        await reload();
        if (!['waiting', 'lobby'].includes(room.status)) {
          return res.json({
            success: false,
            message: 'بازی قبلاً شروع شده است.'
          }, 409);
        }

      if (players.length < 4 || players.length > 12) {
        return res.json({
          success: false,
          message: 'تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.'
        }, 400);
      }

      const readyPlayers = players.filter(player =>
        player.isReady === true ||
        player.isReady === 1 ||
        player.isReady === '1' ||
        String(player.isReady).toLowerCase() === 'true'
      );
      if (readyPlayers.length !== players.length) {
        return res.json({
          success: false,
          message: `شروع بازی فقط وقتی مجاز است که همه بازیکنان آماده باشند. آماده: ${readyPlayers.length} از ${players.length}`
        }, 400);
      }

      const scenario = String(
        room.scenario || 'classic'
      ).toLowerCase();

      const extendedScenarios = [
        'negotiation', 'commando', 'shadow_family',
        'blood_contract', 'blackout', 'double_agent',
        'jack', 'nostradamus'
      ];
      if (
        extendedScenarios.includes(scenario) &&
        players.length < 10
      ) {
        return res.json({
          success: false,
          message: 'تمام سناریوهای ویژه به حداقل ۱۰ بازیکن نیاز دارند؛ برای این سناریو حداقل ۱۰ بازیکن وارد اتاق کنید.'
        }, 400);
      }

      const shuffled = shuffle(players);
      let selected = [];

      if (scenario === 'negotiation') {
        selected = [
          'godfather', 'mafia', 'negotiator', 'doctor',
          'detective', 'sniper', 'journalist', 'armored', 'citizen'
        ];
      } else if (scenario === 'commando') {
        selected = [
          'godfather', 'nato', 'hostage_taker', 'commando',
          'detective', 'doctor', 'guard', 'gunner', 'citizen'
        ];
      } else if (scenario === 'shadow_family') {
        selected = [
          'godfather', 'mafia', 'negotiator', 'hostage_taker',
          'doctor', 'detective', 'journalist', 'guard', 'armored'
        ];
      } else if (scenario === 'blood_contract') {
        selected = [
          'godfather', 'mafia', 'hostage_taker', 'sniper',
          'doctor', 'guard', 'detective', 'gunner', 'armored'
        ];
      } else if (scenario === 'blackout') {
        selected = [
          'godfather', 'mafia', 'nato', 'commando',
          'gunner', 'doctor', 'detective', 'journalist', 'guard'
        ];
      } else if (scenario === 'double_agent') {
        selected = [
          'godfather', 'mafia', 'negotiator', 'nato',
          'journalist', 'detective', 'sniper', 'armored', 'guard'
        ];
      } else if (scenario === 'jack') {
        selected = [
          'godfather', 'mafia', 'jack', 'doctor',
          'detective', 'guard', 'sniper', 'journalist', 'citizen'
        ];
      } else if (scenario === 'nostradamus') {
        selected = [
          'godfather', 'mafia', 'nostradamus', 'doctor',
          'detective', 'journalist', 'armored', 'guard', 'citizen'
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

      const targetMafiaCount = mafiaCount(players.length);
      let assignedMafiaCount = selected.filter(role => MAFIA_ROLES.includes(role)).length;

      // اگر سناریو نقش‌های مافیای ویژه را بیش از سقف مجاز تعیین کرده باشد،
      // ابتدا مافیای معمولی اضافه را حذف می‌کنیم تا نقش‌های ویژه حفظ شوند.
      for (
        let i = selected.length - 1;
        i >= 0 && assignedMafiaCount > targetMafiaCount;
        i--
      ) {
        if (selected[i] === 'mafia') {
          selected.splice(i, 1);
          assignedMafiaCount--;
        }
      }

      if (assignedMafiaCount > targetMafiaCount) {
        return res.json({
          success: false,
          message: 'ترکیب نقش‌های این سناریو از سقف تعداد مافیا بیشتر است.'
        }, 400);
      }

      while (assignedMafiaCount < targetMafiaCount) {
        selected.push('mafia');
        assignedMafiaCount++;
      }

      // تعداد نقش‌های مستقل باید در همه سناریوها دقیقاً با قانون تعداد بازیکنان هماهنگ باشد.
      // نقش Jack خودش یک نقش مستقل محسوب می‌شود و دوباره شمرده نمی‌شود.
      const targetIndependentCount = independentCount(players.length);
      let assignedIndependentCount = selected.filter(role =>
        ['independent', 'jack'].includes(role)
      ).length;

      // ابتدا ظرفیت لازم برای سهمیه مافیا و مستقل را محاسبه می‌کنیم.
      // اگر قالب سناریو جا نداشته باشد، فقط نقش‌های عمومی‌تر حذف می‌شوند؛
      // نقش‌های هویتی سناریو مانند Jack، Nostradamus و Commando حفظ می‌شوند.
      const missingMafiaCount = Math.max(
        0,
        targetMafiaCount - assignedMafiaCount
      );
      const missingIndependentCount = Math.max(
        0,
        targetIndependentCount - assignedIndependentCount
      );
      let overflow =
        selected.length +
        missingMafiaCount +
        missingIndependentCount -
        players.length;

      // فقط نقش‌های انعطاف‌پذیر حذف می‌شوند؛ نقش‌های هویتی هر سناریو
      // تا حد امکان حفظ می‌شوند. ترتیب حذف برای هر سناریو جداگانه تنظیم شده است.
      const removableByScenario = {
        commando: ['citizen', 'gunner', 'guard'],
        negotiation: ['citizen', 'armored', 'journalist'],
        shadow_family: ['citizen', 'armored', 'journalist'],
        blood_contract: ['armored', 'citizen', 'gunner'],
        blackout: ['journalist', 'citizen', 'gunner'],
        double_agent: ['armored', 'citizen', 'guard'],
        jack: ['citizen', 'journalist', 'sniper'],
        nostradamus: ['citizen', 'armored', 'journalist']
      };
      const removableRolePriority =
        removableByScenario[scenario] ||
        ['citizen', 'armored', 'gunner', 'journalist', 'guard', 'sniper'];

      for (const removableRole of removableRolePriority) {
        while (overflow > 0) {
          const index = selected.lastIndexOf(removableRole);
          if (index < 0) break;
          selected.splice(index, 1);
          overflow--;
        }
        if (overflow <= 0) break;
      }

      if (overflow > 0) {
        return res.json({
          success: false,
          message: 'تعداد نقش‌های ویژه این سناریو برای تعداد بازیکنان اتاق بیش از ظرفیت است؛ ترکیب بدون حذف نقش اصلی قابل تنظیم نیست.'
        }, 400);
      }

      while (assignedMafiaCount < targetMafiaCount) {
        selected.push('mafia');
        assignedMafiaCount++;
      }

      while (assignedIndependentCount < targetIndependentCount) {
        selected.push('independent');
        assignedIndependentCount++;
      }

      while (selected.length < players.length) {
        selected.push('citizen');
      }

      // کنترل نهایی؛ هیچ نقشی نباید با برش آرایه به‌صورت خاموش حذف شود.
      const finalMafiaCount = selected.filter(role =>
        MAFIA_ROLES.includes(role)
      ).length;
      const finalIndependentCount = selected.filter(role =>
        ['independent', 'jack'].includes(role)
      ).length;
      const godfatherCount = selected.filter(role =>
        role === 'godfather'
      ).length;

      if (
        selected.length !== players.length ||
        finalMafiaCount !== targetMafiaCount ||
        finalIndependentCount !== targetIndependentCount ||
        godfatherCount !== 1
      ) {
        return res.json({
          success: false,
          message: 'کنترل نهایی ترکیب نقش‌ها ناموفق بود؛ برای جلوگیری از شروع با نقش‌های ناقص، بازی شروع نشد.'
        }, 500);
      }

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
        isPaused: false,
        winner: '',
        currentSpeakerId: ''
      });
      await reload();
      const initialDuration = await phase('night');

      return res.json({
        success: true,
        message: 'بازی شروع شد.',
        phase: 'night',
        duration: initialDuration,
        scenario,
        playerCount: players.length
      });
      } finally {
        try {
          await remove(C.votes, startLockId);
        } catch (unlockError) {
          if (typeof log === 'function') {
            log('Start-game lock release failed: ' + (unlockError.message || String(unlockError)));
          }
        }
      }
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
        const previousNightTag = room.currentphase === 'night'
          ? currentNightPhaseTag()
          : '';
        const resumedAt = new Date().toISOString();
        await update(C.rooms, room.$id, {
          isPaused: false,
          phaseStartedAt: resumedAt
        });

        // با تغییر timestamp هنگام ادامه بازی، عملیات ثبت‌شده همین شب
        // به شناسه جدید منتقل می‌شوند تا سهمیه بازیکنان از بین نرود.
        if (previousNightTag) {
          const nightRows = await list(C.votes, [
            equal('roomcode', roomcode),
            equal('phase', previousNightTag)
          ]);
          const nextNightTag = 'night_' + stableActionId(
            `${roomcode}:night-round:${resumedAt}`
          ).slice(0, 16);
          for (const row of nightRows) {
            await update(C.votes, row.$id, { phase: nextNightTag });
          }
        }

        return res.json({
          success: true,
          isPaused: false,
          message: 'بازی ادامه پیدا کرد.'
        });
      }

      const started = Date.parse(room.phaseStartedAt || '');
      const duration = Number(room.phaseDuration ?? 60);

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

      if (myRole === 'nostradamus' && (ability === 'nostradamus_check' || ability === 'nostradamus_choose')) {
        const history = await getVotes('abilityHistory');
        const firstNight = history.find(row => row.voteType === 'nostradamus_first_night_started');
        const firstNightClosed = history.some(row => row.voteType === 'nostradamus_first_night_closed');
        if (!firstNight || firstNightClosed) {
          return res.json({ success: false, message: 'توانایی نوستراداموس فقط در شب اول قابل استفاده است.' }, 400);
        }
        if (ability === 'nostradamus_check') {
          const checks = history.filter(row => row.voterId === userId && String(row.voteType || '').startsWith('nostradamus_check_'));
          if (checks.length >= 3) return res.json({ success: false, message: 'هر سه استعلام نوستراداموس ثبت شده است.' }, 400);
          const target = players.find(player => player.UserId === targetId && player.isAlive !== false);
          const targetRole = getRole(targetId);
          if (!target || !targetRole || targetId === userId) return res.json({ success: false, message: 'سه بازیکن زنده و متفاوت از خودت را انتخاب کن.' }, 400);
          if (checks.some(row => row.targetId === targetId)) return res.json({ success: false, message: 'هر بازیکن فقط یک بار قابل استعلام است.' }, 400);
          const result = targetRole !== 'godfather' && MAFIA_ROLES.includes(targetRole) ? 'mafia' : 'citizens';
          await addVote({ voterId: userId, targetId, phase: 'abilityHistory', voteType: `nostradamus_check_${checks.length + 1}_${result}` });
          return res.json({ success: true, targetUserId: targetId, result, checksCompleted: checks.length + 1, message: `استعلام ${checks.length + 1} از ۳ ثبت شد.` });
        }
        const team = String(body.team || '').trim();
        const checks = history.filter(row => row.voterId === userId && String(row.voteType || '').startsWith('nostradamus_check_'));
        if (checks.length !== 3) return res.json({ success: false, message: 'ابتدا باید هر سه استعلام را کامل کنی.' }, 400);
        if (!['mafia', 'citizens'].includes(team)) return res.json({ success: false, message: 'تیم شهروندان یا مافیا را انتخاب کن.' }, 400);
        if (history.some(row => row.voterId === userId && row.voteType === 'nostradamus_alignment')) return res.json({ success: false, message: 'انتخاب تیم ثبت شده و قابل تغییر نیست.' }, 400);
        await addVote({ voterId: userId, targetId: team, phase: 'abilityHistory', voteType: 'nostradamus_alignment' });
        return res.json({ success: true, alignment: team, message: team === 'mafia' ? 'هم‌پیمانی با مافیا ثبت شد و قابل تغییر نیست.' : 'هم‌پیمانی با شهروندان ثبت شد و قابل تغییر نیست.' });
      }

      const target = players.find(p => p.UserId === targetId);
      const targetRole = getRole(targetId);

      if (!targetId || !target || target.isAlive === false) {
        return res.json({
          success: false,
          message: 'هدف انتخاب‌شده معتبر نیست.'
        }, 400);
      }

      if (!targetRole || !KNOWN_ROLES.has(targetRole)) {
        return res.json({
          success: false,
          message: 'نقش هدف معتبر یا ثبت‌شده نیست؛ عملیات انجام نشد.'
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

      const nightVotes = await getNightVotes();

      // هر بازیکن در هر شب فقط یک عملیات از هر نوع ثبت می‌کند.
      const alreadyActed = type =>
        nightVotes.some(v =>
          v.voterId === userId &&
          v.voteType === type
        );

      if (ability === 'gunner_shoot') {
        const receivedGun = nightVotes.some(v => v.voteType === 'gunner_give' && v.targetId === userId);
        if (!receivedGun || await hasUsed(userId, 'gunner_shot')) {
          return res.json({ success: false, message: 'برای شما اسلحه فعالی ثبت نشده یا قبلاً شلیک کرده‌اید.' }, 400);
        }
        if (alreadyActed('gunner_shot')) {
          return res.json({ success: false, message: 'شلیک شما برای این شب قبلاً ثبت شده است.' }, 400);
        }
        await addVote({ voterId: userId, targetId, phase: 'night', voteType: 'gunner_shot' });
        await recordOnce(userId, 'gunner_shot', targetId);
        return res.json({ success: true, message: 'شلیک بازیکن مسلح ثبت شد.' });
      }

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

        // ابتدا سهمیه یک‌بارمصرف را با شناسه قطعی رزرو می‌کنیم؛
        // درخواست هم‌زمان مذاکره‌کننده نمی‌تواند هدف دیگری را هم جذب کند.
        await recordOnce(
          userId,
          'negotiator_recruit',
          targetId
        );

        await update(C.roles, targetRoleRow.$id, {
          role: 'recruited_mafia'
        });

        await reload();

        // جذب بازیکن می‌تواند توازن تعداد مافیا و سایر بازیکنان را تغییر دهد؛
        // بنابراین شرط پیروزی باید بلافاصله پس از تغییر تیم دوباره بررسی شود.
        const winner = await checkWinner();

        return res.json({
          success: true,
          winner: winner || null,
          message: winner
            ? 'بازیکن جذب شد و بازی به پایان رسید.'
            : 'بازیکن به گروه مافیا جذب شد.'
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

        if (
          ability !== 'guess' ||
          !guessRole ||
          !KNOWN_ROLES.has(guessRole)
        ) {
          return res.json({
            success: false,
            message: 'ناتو باید یکی از نقش‌های معتبر بازی را برای هدف حدس بزند.'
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

      // جک: طلسم مستقل از مسدودسازی توانایی‌ها ثبت می‌شود.
      if (myRole === 'jack') {
        const nightTag = currentNightPhaseTag();
        const history = await getVotes('abilityHistory');
        const currentCurse = history.find(row =>
          row.voterId === userId &&
          row.voteType === 'jack_curse:' + nightTag
        );
        if (currentCurse) {
          return res.json({
            success: false,
            message: 'طلسم این شب را قبلاً ثبت کرده‌ای.'
          }, 400);
        }

        const rounds = history
          .filter(row =>
            row.voterId === userId &&
            String(row.voteType || '').startsWith('jack_round:')
          )
          .sort((a, b) =>
            (Date.parse(a.$createdAt || '') || 0) -
            (Date.parse(b.$createdAt || '') || 0)
          );
        const previousRound = rounds
          .filter(row => row.voteType !== 'jack_round:' + nightTag)
          .at(-1);
        if (previousRound) {
          const previousTag = String(previousRound.voteType).slice('jack_round:'.length);
          const previousCurse = history.find(row =>
            row.voterId === userId &&
            row.voteType === 'jack_curse:' + previousTag
          );
          if (previousCurse?.targetId === targetId) {
            return res.json({
              success: false,
              message: 'نمی‌توانی یک بازیکن را در دو شب متوالی طلسم کنی.'
            }, 400);
          }
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'abilityHistory',
          voteType: 'jack_curse:' + nightTag
        });

        return res.json({
          success: true,
          message: 'طلسم جک ثبت شد؛ نتیجه و شرط پیروزی پس از پایان عملیات شب بررسی می‌شود. طلسم توانایی‌های هدف را مسدود نمی‌کند.'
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
      // هر عضو حاضر می‌تواند پس از پایان زمان، انتقال مرحله را درخواست کند.
      // زمان‌سنج و قفل اتمیک پایین‌تر در سرور اعتبارسنجی می‌شوند؛
      // بنابراین این مجوز باعث جلو انداختن مرحله یا اجرای دوباره آن نمی‌شود.
      const isRoomMember =
        roomMembers.some(player => player.UserId === userId) ||
        isModerator;
      if (!isRoomMember) {
        return res.json({
          success: false,
          message: 'فقط اعضای همین اتاق می‌توانند مرحله را جلو ببرند.'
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
      const duration = Number(room.phaseDuration ?? 60);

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

      // قفل اتمیک دیتابیسی برای جلوگیری از اجرای هم‌زمان انتقال یک مرحله.
      // شناسه بر اساس اتاق و زمان شروع مرحله است؛ بنابراین هر مرحله قفل مستقل دارد.
      const lockedPhaseStartedAt = room.phaseStartedAt;
      const phaseLockId = stableActionId(
        `${roomcode}:advance-phase:${lockedPhaseStartedAt}`
      );
      try {
        await acquireLock(C.votes, phaseLockId, {
          roomcode,
          voterId: 'SYSTEM_PHASE_LOCK',
          targetId: room.phaseStartedAt,
          phase: 'phaseLock',
          voteType: 'phase_advance_lock'
        });
      } catch (lockError) {
        return res.json({
          success: false,
          message: 'در حال حاضر تغییر این مرحله توسط مدیر دیگری در حال انجام است؛ چند لحظه بعد دوباره تلاش کنید.'
        }, 409);
      }

      try {
        // ممکن است درخواست دوم پیش از گرفتن قفل، وضعیت قدیمی اتاق را خوانده
        // و پس از اتمام درخواست اول به قفل برسد؛ وضعیت را دوباره از دیتابیس می‌خوانیم.
        await reload();
        if (
          room.phaseStartedAt !== lockedPhaseStartedAt ||
          room.status !== 'active' ||
          room.isPaused === true
        ) {
          return res.json({
            success: false,
            message: 'مرحله بازی تغییر کرده است؛ وضعیت جدید را بارگذاری کنید.'
          }, 409);
        }

        let next = '';

        // ----------------------------------------
        // NIGHT -> DISCUSSION
      // ----------------------------------------

      if (room.currentphase === 'night') {
        const nostradamusRole = roles.find(row => row.role === 'nostradamus');
        const abilityHistory = await getVotes('abilityHistory');
        const firstNightOpen = abilityHistory.some(row => row.voteType === 'nostradamus_first_night_started') &&
          !abilityHistory.some(row => row.voteType === 'nostradamus_first_night_closed');
        if (firstNightOpen && nostradamusRole && isAlive(nostradamusRole.userId)) {
          const completedChecks = abilityHistory.filter(row => row.voterId === nostradamusRole.userId && String(row.voteType || '').startsWith('nostradamus_check_'));
          let alignment = abilityHistory.find(row => row.voterId === nostradamusRole.userId && row.voteType === 'nostradamus_alignment');
          if (completedChecks.length !== 3) {
            return res.json({ success: false, message: 'نوستراداموس باید هر سه استعلام شب اول را کامل کند.' }, 400);
          }
          if (!alignment) {
            const mafiaResults = completedChecks.filter(row => String(row.voteType || '').endsWith('_mafia')).length;
            const citizensResults = completedChecks.length - mafiaResults;
            const automaticTeam = mafiaResults > citizensResults ? 'mafia' : 'citizens';
            await addVote({
              voterId: nostradamusRole.userId,
              targetId: automaticTeam,
              phase: 'abilityHistory',
              voteType: 'nostradamus_alignment'
            });
            alignment = { targetId: automaticTeam };
          }
        }
        const night = await getNightVotes();

        const submittedBlocks = night.filter(
          v => v.voteType === 'hostage_taker_block'
        );

        // اگر گروگان‌گیر خودش توسط عملیات معتبر دیگری مسدود شده باشد،
        // دستور گروگان‌گیری او نباید روی هدفش اثر بگذارد.
        // این محاسبه تا رسیدن به وضعیت پایدار تکرار می‌شود.
        let effectiveBlocks = [...submittedBlocks];
        let guardProtected = new Set();

        for (let pass = 0; pass <= submittedBlocks.length; pass++) {
          const currentlyTargeted = new Set(
            effectiveBlocks.map(v => v.targetId)
          );

          guardProtected = new Set(
            night
              .filter(v =>
                v.voteType === 'guard_save' &&
                !currentlyTargeted.has(v.voterId)
              )
              .map(v => v.targetId)
          );

          const nextBlocks = effectiveBlocks.filter(v =>
            !currentlyTargeted.has(v.voterId) &&
            !guardProtected.has(v.targetId)
          );

          if (nextBlocks.length === effectiveBlocks.length) break;
          effectiveBlocks = nextBlocks;
        }

        const blockedIds = new Set(
          effectiveBlocks.map(v => v.targetId)
        );

        // طلسم جک توانایی هدف را مسدود نمی‌کند؛ اما خود جک اگر گروگان گرفته شود
        // توانایی شبانه‌اش اجرا نمی‌شود و طلسم همین شب از سابقه مؤثر حذف می‌شود.
        const jackRole = roles.find(row => row.role === 'jack');
        if (jackRole && blockedIds.has(jackRole.userId)) {
          const history = await getVotes('abilityHistory');
          const currentJackCurse = history.find(row =>
            row.voterId === jackRole.userId &&
            row.voteType === 'jack_curse:' + currentNightPhaseTag()
          );
          if (currentJackCurse) {
            await remove(C.votes, currentJackCurse.$id);
          }
        }

        // محافظت نگهبان فقط در صورتی معتبر است که خود نگهبان مسدود نشده باشد.
        guardProtected = new Set(
          night
            .filter(v =>
              v.voteType === 'guard_save' &&
              !blockedIds.has(v.voterId)
            )
            .map(v => v.targetId)
        );

        // عملیات هیچ بازیکن گروگان‌گرفته‌شده‌ای اجرا نمی‌شود؛
        // این قانون شامل رأی کشتن مافیا و توانایی گروگان‌گیری نیز هست.
        const validNightAction = vote =>
          !blockedIds.has(vote.voterId);

        // نجات دکتر و محافظت نگهبان نیز مشمول مسدودسازی هستند.
        const saves = night.filter(v =>
          ['doctor_save', 'guard_save'].includes(v.voteType) &&
          validNightAction(v)
        );

        const protectedIds = new Set(
          saves.map(v => v.targetId)
        );

        const kills = night.filter(v =>
          v.voteType === 'night_kill' &&
          validNightAction(v)
        );

        const sniperShots = night.filter(v =>
          v.voteType === 'sniper_shot' && validNightAction(v)
        );

        // شلیک تفنگدار فقط وقتی معتبر است که توزیع‌کننده اسلحه
        // خودش گروگان‌گرفته نشده و عملیات توزیعش معتبر بوده باشد.
        const validGunRecipients = new Set(
          night
            .filter(v =>
              v.voteType === 'gunner_give' &&
              validNightAction(v)
            )
            .map(v => v.targetId)
        );
        const gunnerShots = night.filter(v =>
          v.voteType === 'gunner_shot' &&
          validNightAction(v) &&
          validGunRecipients.has(v.voterId)
        );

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
          attackTargets.push({ targetId: shot.targetId, attackerIds: [shot.voterId], type: 'sniper' });
        }
        for (const shot of gunnerShots) {
          attackTargets.push({ targetId: shot.targetId, attackerIds: [shot.voterId], type: 'gunner' });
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

        const livingNow = alive();
        const valid = allVotes.filter(v =>
          v.voteType === 'nomination' &&
          livingNow.some(p =>
            p.UserId === v.voterId &&
            p.canVote !== false
          ) &&
          livingNow.some(p =>
            p.UserId === v.targetId
          ) &&
          v.voterId !== v.targetId
        );

        // اگر به‌دلیل درخواست‌های هم‌زمان برای یک بازیکن چند رکورد رأی
        // ایجاد شده باشد، فقط آخرین رأی ثبت‌شده او در نتیجه اثر دارد.
        const latestVoteByVoter = new Map();
        for (const vote of valid) {
          const previous = latestVoteByVoter.get(vote.voterId);
          const voteTime = Date.parse(vote.$updatedAt || vote.$createdAt || '') || 0;
          const previousTime = previous
            ? (Date.parse(previous.$updatedAt || previous.$createdAt || '') || 0)
            : -1;
          if (!previous || voteTime >= previousTime) {
            latestVoteByVoter.set(vote.voterId, vote);
          }
        }

        const candidateId = countVotes([...latestVoteByVoter.values()]);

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
              v.voteType === 'final_elimination' &&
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
      } finally {
        // قفل حتی در صورت خطا یا پاسخ زودهنگام آزاد می‌شود.
        try {
          await remove(C.votes, phaseLockId);
        } catch (unlockError) {
          if (typeof log === 'function') {
            log('Phase lock release failed: ' + (unlockError.message || String(unlockError)));
          }
        }
      }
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