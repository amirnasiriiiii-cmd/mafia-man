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
      room.assistantModeratorId === userId;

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
      players = await getPlayers();
      roles = await getRoles();
    }

    
async function phase(next) {
  if (next === 'night') await clearVotes('nightResults');
  const settings = await getRoomSettings();
  const timings = settings.timings && typeof settings.timings === 'object'
    ? settings.timings
    : {};
  const fallback = Number(room.phaseDuration || C.night);
  const safeDuration = value => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 15 && n <= 600 ? n : fallback;
  };
  const duration =
    next === 'night'
      ? safeDuration(timings.night ?? room.nightDuration ?? fallback)
      : next === 'discussion'
        ? safeDuration(timings.day ?? room.discussionDuration ?? fallback)
        : next === 'defense'
          ? 60
          : safeDuration(timings.vote ?? room.votingDuration ?? fallback);

  const changes = {
    currentphase: next,
    phaseDuration: duration,
    phaseStartedAt: new Date().toISOString(),
    isPaused: false
  };

  if (next === 'discussion') {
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

  const mafiaIds = new Set(
    roles
      .filter(r => MAFIA_ROLES.includes(r.role))
      .map(r => r.userId)
  );
  const independentIds = new Set(
    roles.filter(r => ['independent', 'jack'].includes(r.role)).map(r => r.userId)
  );

  const mafiaAlive = living.filter(p => mafiaIds.has(p.UserId)).length;
  const independentAlive = living.filter(p => independentIds.has(p.UserId)).length;
  const otherAlive = living.length - mafiaAlive;

  let winner = '';

  // اگر مافیا حذف شود، مستقل‌های زنده طبق شرط برد مستقل پیروز می‌شوند؛
  // در غیر این صورت پیروزی با شهروندان است.
  if (mafiaAlive === 0) {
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

      const privateResults = (await getVotes('nightResults'))
        .filter(v => v.voterId === userId)
        .map(v => ({
          $id: v.$id,
          voteType: v.voteType,
          targetId: v.targetId
        }));

      return res.json({
        success: true,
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
        privateResults,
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

        const roomScenario = String(room.scenario || 'classic').toLowerCase();
        const roomCapacity = roomScenario === 'classic' ? 12 : 10;

        if (players.length < 4 || players.length > roomCapacity) {
        return res.json({
          success: false,
          message: roomScenario === 'classic'
            ? 'تعداد بازیکنان سناریوی کلاسیک باید بین ۴ تا ۱۲ نفر باشد.'
            : 'ظرفیت سناریوهای ویژه دقیقاً ۱۰ نفر است و تعداد بازیکنان باید ۱۰ نفر باشد.'
        }, 400);
      }

      if (roomScenario !== 'classic' && players.length !== 10) {
        return res.json({
          success: false,
          message: 'شروع سناریوی ویژه فقط با حضور دقیقاً ۱۰ بازیکن ممکن است.'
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
          message: `شروع بازی فقط با آمادگی تمام اعضای اتاق ممکن است. آماده‌ها: ${readyPlayers.length} از ${players.length} نفر`
        }, 400);
      }

      const scenario = String(
        room.scenario || 'classic'
      ).toLowerCase();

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
          'godfather', 'negotiator', 'hostage_taker',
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
          'godfather', 'negotiator', 'nato',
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

      // ابتدا مافیای معمولی اضافی را حذف می‌کنیم تا نقش‌های ویژه حفظ شوند.
      for (let i = selected.length - 1;
           i >= 0 && assignedMafiaCount > targetMafiaCount;
           i--) {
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

      const removableRolePriority = [
        'citizen',
        'armored',
        'gunner',
        'journalist',
        'guard',
        'sniper'
      ];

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
          message: 'ترکیب نقش‌های این سناریو با سهمیه مافیا و مستقل‌ها سازگار نیست؛ شروع بازی متوقف شد.'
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
        'nightResults',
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
          message: 'درخواست استعلام کارآگاه ثبت شد؛ نتیجه پس از پایان شب اعلام می‌شود.'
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

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: 'negotiator_recruit'
        });

        return res.json({
          success: true,
          message: 'درخواست جذب ثبت شد؛ نتیجه پس از پایان شب مشخص می‌شود.'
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
          message: 'درخواست بررسی خبرنگار ثبت شد؛ نتیجه پس از پایان شب اعلام می‌شود.'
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

        if (!/^[a-z_]{1,60}$/.test(guessRole)) {
          return res.json({
            success: false,
            message: 'نقش انتخاب‌شده برای حدس معتبر نیست.'
          }, 400);
        }

        if (await hasUsed(userId, 'nato_guess')) {
          return res.json({
            success: false,
            message: 'حدس ناتو قبلاً در این بازی استفاده شده است.'
          }, 400);
        }

        if (nightVotes.some(v =>
          v.voterId === userId &&
          String(v.voteType || '').startsWith('nato_guess__')
        )) {
          return res.json({
            success: false,
            message: 'امشب حدس ناتو قبلاً ثبت شده است.'
          }, 400);
        }

        await addVote({
          voterId: userId,
          targetId,
          phase: 'night',
          voteType: `nato_guess__${guessRole}`
        });

        return res.json({
          success: true,
          message: 'حدس ناتو ثبت شد؛ نتیجه پس از پایان شب مشخص می‌شود.'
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

        // ثبت نتیجه خصوصی برای هر بازیکن
        const saveNightResult = async (actorId, targetId, voteType) => {
          await addVote({
            voterId: actorId,
            targetId: targetId || actorId,
            phase: 'nightResults',
            voteType
          });
        };

        // توانایی‌های بازیکنان مسدودشده اجرا نمی‌شود و مصرف هم نمی‌شود.
        const blockedActors = new Set(
          night
            .filter(v => blockedIds.has(v.voterId))
            .map(v => v.voterId)
        );

        for (const actorId of blockedActors) {
          const action = night.find(v => v.voterId === actorId);
          await saveNightResult(
            actorId,
            action?.targetId || actorId,
            'night_action_blocked'
          );
        }

        // استعلام کارآگاه؛ پدرخوانده در استعلام، مافیا محسوب نمی‌شود.
        for (const action of night.filter(v =>
          v.voteType === 'detective_check' && validNightAction(v)
        )) {
          const targetRole = getRole(action.targetId);
          const isMafia = MAFIA_ROLES.includes(targetRole) &&
            targetRole !== 'godfather';

          await saveNightResult(
            action.voterId,
            action.targetId,
            isMafia
              ? 'detective_result_mafia'
              : 'detective_result_not_mafia'
          );
        }

        // بررسی خبرنگار
        for (const action of night.filter(v =>
          v.voteType === 'journalist_check' && validNightAction(v)
        )) {
          await saveNightResult(
            action.voterId,
            action.targetId,
            getRole(action.targetId) === 'recruited_mafia'
              ? 'journalist_result_recruited'
              : 'journalist_result_not_recruited'
          );
        }

        // حدس ناتو؛ نتیجه و حذف فقط در پایان شب انجام می‌شود.
        for (const action of night.filter(v =>
          String(v.voteType || '').startsWith('nato_guess__') &&
          validNightAction(v)
        )) {
          const guessedRole = action.voteType.slice('nato_guess__'.length);
          const correct = getRole(action.targetId) === guessedRole;

          await recordOnce(
            action.voterId,
            'nato_guess',
            action.targetId
          );

          if (correct && isAlive(action.targetId)) {
            await removePlayer(action.targetId);
            eliminated.add(action.targetId);
          }

          await saveNightResult(
            action.voterId,
            action.targetId,
            correct ? 'nato_result_correct' : 'nato_result_wrong'
          );
        }

        // جذب مذاکره‌کننده؛ فقط در صورت معتبر بودن شرایط در پایان شب.
        for (const action of night.filter(v =>
          v.voteType === 'negotiator_recruit' && validNightAction(v)
        )) {
          const targetRoleRow = roles.find(
            r => r.userId === action.targetId
          );

          const targetRole = targetRoleRow?.role || '';
          const deadMafia = roles.some(roleRow =>
            MAFIA_ROLES.includes(roleRow.role) &&
            players.some(player =>
              player.UserId === roleRow.userId &&
              player.isAlive === false
            )
          );

          const canRecruit =
            isAlive(action.targetId) &&
            targetRoleRow &&
            ['citizen', 'armored'].includes(targetRole) &&
            deadMafia;

          if (canRecruit) {
            await update(C.roles, targetRoleRow.$id, {
              role: 'recruited_mafia',
              isRevealed: false
            });
            targetRoleRow.role = 'recruited_mafia';

            await recordOnce(
              action.voterId,
              'negotiator_recruit',
              action.targetId
            );

            await saveNightResult(
              action.voterId,
              action.targetId,
              'negotiator_result_success'
            );
          } else {
            await saveNightResult(
              action.voterId,
              action.targetId,
              'negotiator_result_failed'
            );
          }
        }

        // مصرف توانایی‌های یک‌بارمصرف فقط پس از عبور از مسدودسازی
        for (const action of sniperShots) {
          await recordOnce(
            action.voterId,
            'sniper_shot',
            action.targetId
          );
        }

        for (const action of gunnerShots) {
          await recordOnce(
            action.voterId,
            'gunner_shot',
            action.targetId
          );
        }

        for (const action of night.filter(v =>
          v.voteType === 'hostage_taker_block' && validNightAction(v)
        )) {
          await recordOnce(
            action.voterId,
            'hostage_taker_block',
            action.targetId
          );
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