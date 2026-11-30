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
  voting: 60
};

const API = `${C.endpoint}/tablesdb/${C.databaseId}/tables/`;
const id = () => randomUUID().replace(/-/g, '');

const mafiaRoles = [
  'mafia', 'godfather', 'negotiator',
  'nato', 'hostage_taker', 'recruited_mafia'
];

const shuffle = a => {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [x[i], x[j]] = [x[j], x[i]];
  }
  return x;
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
    const userId = headers['x-appwrite-user-id'];
    const apiKey = process.env.APPWRITE_API_KEY || headers['x-appwrite-key'];

    if (!userId) {
      return res.json({ success: false, message: 'ابتدا وارد حساب کاربری شوید.' }, 401);
    }

    if (!apiKey) {
      return res.json({ success: false, message: 'APPWRITE_API_KEY تنظیم نشده است.' }, 500);
    }

    const body = req.bodyJson || (
      typeof req.body === 'string'
        ? JSON.parse(req.body || '{}')
        : req.body || {}
    );

    const action = String(body.action || '').trim();
    const roomcode = String(body.roomcode || '').trim();

    if (!action || !roomcode) {
      return res.json({ success: false, message: 'action و roomcode الزامی هستند.' }, 400);
    }

    const h = {
      'Content-Type': 'application/json',
      'X-Appwrite-Project': C.projectId,
      'X-Appwrite-Key': apiKey
    };

    async function api(table, path = '', options = {}) {
      const r = await fetch(API + table + '/rows' + path, {
        ...options,
        headers: { ...h, ...(options.headers || {}) }
      });

      const t = await r.text();
      let d = {};
      try { d = t ? JSON.parse(t) : {}; }
      catch { d = { message: t }; }

      if (!r.ok) throw new Error(d.message || d.type || `Appwrite ${r.status}`);
      return d;
    }

    function query(filters = []) {
      const p = new URLSearchParams();
      filters.forEach(f => p.append('queries[]', JSON.stringify(f)));
      p.set('limit', '100');
      return '?' + p.toString();
    }

    const equal = (attribute, value) => ({
      method: 'equal', attribute, values: [value]
    });

    async function list(table, filters = []) {
      const r = await api(table, query(filters));
      return r.rows || [];
    }

    async function create(table, data) {
      return api(table, '', {
        method: 'POST',
        body: JSON.stringify({ rowId: id(), data })
      });
    }

    async function update(table, rowId, data) {
      return api(table, '/' + encodeURIComponent(rowId), {
        method: 'PATCH',
        body: JSON.stringify({ data })
      });
    }

    async function remove(table, rowId) {
      return api(table, '/' + encodeURIComponent(rowId), { method: 'DELETE' });
    }

    const roomRows = await list(C.rooms, [equal('roomcode', roomcode)]);
    const room = roomRows[0];

    if (!room) {
      return res.json({ success: false, message: 'اتاق پیدا نشد.' }, 404);
    }

    let players = await list(C.players, [equal('roomcode', roomcode)]);
    let roles = await list(C.roles, [equal('roomcode', roomcode)]);

    const me = players.find(p => p.UserId === userId);

    if (!me) {
      return res.json({ success: false, message: 'شما عضو این اتاق نیستید.' }, 403);
    }

    const isHost = room.hostId === userId;
    const isModerator = isHost ||
      room.assistantModeratorId === userId ||
      me.isModerator === true;

    const getRole = uid => roles.find(r => r.userId === uid)?.role || '';
    const alive = () => players.filter(p => p.isAlive !== false);

    async function votes(phase) {
      return list(C.votes, [
        equal('roomcode', roomcode),
        equal('phase', phase)
      ]);
    }

    async function clearVotes(phase) {
      for (const v of await votes(phase)) await remove(C.votes, v.$id);
    }

    async function phase(next) {
      const duration = next === 'night'
        ? Number(room.nightDuration || C.night)
        : next === 'discussion'
          ? Number(room.discussionDuration || C.discussion)
          : next === 'defense'
            ? 60
            : Number(room.votingDuration || C.voting);

      await update(C.rooms, room.$id, {
        currentphase: next,
        phaseDuration: duration,
        phaseStartedAt: new Date().toISOString(),
        isPaused: false
      });

      return duration;
    }

    function countVotes(rows) {
      const counts = {};
      rows.forEach(v => {
        if (v.targetId) counts[v.targetId] = (counts[v.targetId] || 0) + 1;
      });

      let best = 0;
      let target = null;
      let tie = false;

      for (const [uid, n] of Object.entries(counts)) {
        if (n > best) {
          best = n;
          target = uid;
          tie = false;
        } else if (n === best) {
          tie = true;
        }
      }

      return tie ? null : target;
    }

    async function checkWinner() {
      players = await list(C.players, [equal('roomcode', roomcode)]);
      roles = await list(C.roles, [equal('roomcode', roomcode)]);

      const living = alive();
      const mafiaIds = new Set(
        roles.filter(r => mafiaRoles.includes(String(r.role).toLowerCase()))
          .map(r => r.userId)
      );

      const mafiaAlive = living.filter(p => mafiaIds.has(p.UserId)).length;
      const townAlive = living.length - mafiaAlive;

      let winner = '';

      if (mafiaAlive === 0) winner = 'citizens';
      else if (mafiaAlive >= townAlive) winner = 'mafia';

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

    function roleRows(roleList, assignedPlayers) {
      return roleList.map((role, i) => ({
        roomcode,
        userId: assignedPlayers[i].UserId,
        role,
        isRevealed: false
      }));
    }

    if (action === 'getState') {
      const myRole = roles.find(r => r.userId === userId);
      const defenseRows = ['defense', 'finalVoting'].includes(room.currentphase)
        ? await votes('defense')
        : [];

      const marker = defenseRows.find(v =>
        v.voterId === 'SYSTEM_DEFENSE' && v.voteType === 'defense_target'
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
        myRole: myRole?.role || null
      });
    }

    if (action === 'startGame') {
      if (!isModerator) {
        return res.json({ success: false, message: 'فقط مدیر بازی می‌تواند بازی را شروع کند.' }, 403);
      }

      if (!['waiting', 'lobby'].includes(room.status)) {
        return res.json({ success: false, message: 'بازی قبلاً شروع شده است.' }, 400);
      }

      if (players.length < 4 || players.length > 12) {
        return res.json({ success: false, message: 'تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.' }, 400);
      }

      if (players.some(p => p.isReady !== true)) {
        return res.json({ success: false, message: 'همه بازیکنان باید آماده باشند.' }, 400);
      }

      const scenario = String(room.scenario || 'classic').toLowerCase();
      if (scenario === 'negotiation' && players.length < 10) {
        return res.json({ success: false, message: 'سناریوی مذاکره حداقل به ۱۰ بازیکن نیاز دارد.' }, 400);
      }
      if (scenario === 'commando' && players.length < 10) {
        return res.json({ success: false, message: 'سناریوی تکاور حداقل به ۱۰ بازیکن نیاز دارد.' }, 400);
      }

      const shuffled = shuffle(players);
      let selected = [];

      if (scenario === 'negotiation') {
        selected = [
          'godfather', 'mafia', 'negotiator',
          'doctor', 'detective', 'sniper',
          'journalist', 'armored', 'citizen'
        ];
      } else if (scenario === 'commando') {
        selected = [
          'godfather', 'nato', 'hostage_taker',
          'commando', 'detective', 'doctor',
          'guard', 'gunner', 'citizen'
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

      while (selected.length < players.length) selected.push('citizen');
      selected = selected.slice(0, players.length);

      const assignments = roleRows(selected, shuffled);

      for (const old of roles) await remove(C.roles, old.$id);
      for (const r of assignments) await create(C.roles, r);

      for (const p of players) {
        await update(C.players, p.$id, {
          isAlive: true,
          isSilenced: false,
          canVote: true,
          hasSpoken: false
        });
      }

      for (const p of ['night', 'voting', 'defense', 'finalVoting', 'doctorHistory', 'abilityHistory']) {
        await clearVotes(p);
      }

      await update(C.rooms, room.$id, {
        status: 'active',
        currentphase: 'night',
        isPaused: false,
        winner: '',
        phaseDuration: Number(room.nightDuration || C.night),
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

    if (action === 'myRole') {
      const r = roles.find(x => x.userId === userId);
      if (!r) return res.json({ success: false, message: 'نقش شما تعیین نشده است.' }, 404);
      return res.json({ success: true, role: r.role, isRevealed: r.isRevealed });
    }

    if (action === 'moderatorRoles') {
      if (!isModerator) return res.json({ success: false, message: 'دسترسی مدیر ندارید.' }, 403);
      return res.json({
        success: true,
        roles: roles.map(r => ({ userId: r.userId, role: r.role }))
      });
    }

    if (action === 'pauseGame') {
      if (!isModerator) return res.json({ success: false, message: 'دسترسی مدیر ندارید.' }, 403);
      if (room.status !== 'active') return res.json({ success: false, message: 'بازی فعال نیست.' }, 400);

      if (room.isPaused === true) {
        await update(C.rooms, room.$id, {
          isPaused: false,
          phaseStartedAt: new Date().toISOString()
        });
        return res.json({ success: true, isPaused: false, message: 'بازی ادامه پیدا کرد.' });
      }

      const start = Date.parse(room.phaseStartedAt || '');
      const duration = Number(room.phaseDuration || 60);
      if (!Number.isFinite(start)) return res.json({ success: false, message: 'زمان مرحله معتبر نیست.' }, 400);

      const remaining = Math.max(0, duration - Math.floor((Date.now() - start) / 1000));
      await update(C.rooms, room.$id, { isPaused: true, phaseDuration: remaining });

      return res.json({ success: true, isPaused: true, remainingSeconds: remaining });
    }

    if (action === 'nightAction') {
      if (room.status !== 'active' || room.currentphase !== 'night' || room.isPaused === true) {
        return res.json({ success: false, message: 'اکنون زمان عملیات شب نیست.' }, 400);
      }

      const started = Date.parse(room.phaseStartedAt || '');
      const duration = Number(room.phaseDuration || C.night);
      if (!Number.isFinite(started) || Date.now() - started >= duration * 1000) {
        return res.json({ success: false, message: 'زمان عملیات شب تمام شده است.' }, 400);
      }

      if (me.isAlive === false || me.canVote === false) {
        return res.json({ success: false, message: 'بازیکن حذف‌شده اجازه عملیات ندارد.' }, 403);
      }

      const myRole = getRole(userId);
      const targetId = String(body.targetUserId || '').trim();
      const ability = String(body.ability || '').trim();
      const target = players.find(p => p.UserId === targetId);
      const targetRole = getRole(targetId);

      if (!targetId || !target || target.isAlive === false) {
        return res.json({ success: false, message: 'هدف انتخاب‌شده معتبر نیست.' }, 400);
      }

      const history = await votes('abilityHistory');
      const used = type => history.some(v => v.voterId === userId && v.voteType === type);

      const hostile = mafiaRoles.includes(myRole);
      const targetIsMafia = mafiaRoles.includes(targetRole);

      if (targetId === userId && myRole !== 'doctor') {
        return res.json({ success: false, message: 'فقط دکتر می‌تواند خودش را هدف نجات قرار دهد.' }, 400);
      }

      if (hostile && targetIsMafia) {
        return res.json({ success: false, message: 'نمی‌توانید هم‌تیمی خود را هدف بگیرید.' }, 400);
      }

      const nightVotes = await votes('night');

      if (myRole === 'godfather' || myRole === 'mafia') {
        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'night', voteType: 'night_kill'
        });
        return res.json({ success: true, message: 'رأی شب مافیا ثبت شد.' });
      }

      if (myRole === 'doctor' || myRole === 'guard') {
        const type = myRole === 'doctor' ? 'doctor_save' : 'guard_save';
        if (myRole === 'guard' && targetId === userId) {
          return res.json({ success: false, message: 'نگهبان نمی‌تواند خودش را محافظت کند.' }, 400);
        }

        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'night', voteType: type
        });
        return res.json({ success: true, message: 'عملیات محافظت ثبت شد.' });
      }

      if (myRole === 'detective') {
        if (nightVotes.some(v => v.voterId === userId && v.voteType === 'detective_check')) {
          return res.json({ success: false, message: 'این شب قبلاً بررسی کرده‌اید.' }, 400);
        }

        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'night', voteType: 'detective_check'
        });

        return res.json({
          success: true,
          targetUserId: targetId,
          isMafia: targetRole === 'godfather' ? false : targetIsMafia,
          message: 'نتیجه بررسی کارآگاه'
        });
      }

      if (myRole === 'sniper') {
        if (used('sniper_shot')) {
          return res.json({ success: false, message: 'تک‌تیرانداز فقط یک بار امکان شلیک دارد.' }, 400);
        }

        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'night', voteType: 'sniper_shot'
        });
        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'abilityHistory', voteType: 'sniper_shot'
        });
        return res.json({ success: true, message: 'شلیک تک‌تیرانداز ثبت شد.' });
      }

      if (myRole === 'negotiator') {
        if (ability !== 'recruit') {
          return res.json({ success: false, message: 'توانایی مذاکره‌کننده جذب بازیکن است.' }, 400);
        }
        if (used('negotiator_recruit')) {
          return res.json({ success: false, message: 'توانایی جذب مذاکره‌کننده قبلاً استفاده شده است.' }, 400);
        }
        if (!['citizen', 'armored'].includes(targetRole)) {
          return res.json({ success: false, message: 'این بازیکن قابل جذب نیست.' }, 400);
        }

        const deadMafia = roles.some(r =>
          mafiaRoles.includes(r.role) &&
          players.some(p => p.UserId === r.userId && p.isAlive === false)
        );

        if (!deadMafia) {
          return res.json({ success: false, message: 'جذب پس از حذف یکی از اعضای مافیا فعال می‌شود.' }, 400);
        }

        const targetRoleRow = roles.find(r => r.userId === targetId);
        await update(C.roles, targetRoleRow.$id, { role: 'recruited_mafia' });
        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'abilityHistory', voteType: 'negotiator_recruit'
        });

        roles = await list(C.roles, [equal('roomcode', roomcode)]);
        return res.json({ success: true, message: 'بازیکن به گروه مافیا جذب شد.' });
      }

      if (myRole === 'journalist') {
        if (used('journalist_check')) {
          return res.json({ success: false, message: 'خبرنگار در این شب بررسی خود را انجام داده است.' }, 400);
        }

        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'abilityHistory', voteType: 'journalist_check'
        });

        return res.json({
          success: true,
          isRecruited: targetRole === 'recruited_mafia',
          message: 'نتیجه بررسی خبرنگار'
        });
      }

      if (myRole === 'nato') {
        if (ability !== 'guess' || !body.guessRole) {
          return res.json({ success: false, message: 'ناتو باید نقش هدف را حدس بزند.' }, 400);
        }
        if (used('nato_guess')) {
          return res.json({ success: false, message: 'توانایی ناتو فقط یک بار قابل استفاده است.' }, 400);
        }

        const correct = String(body.guessRole) === targetRole;
        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'abilityHistory', voteType: 'nato_guess'
        });

        if (correct) {
          await update(C.players, target.$id, { isAlive: false });
        }

        return res.json({
          success: true,
          correct,
          message: correct ? 'حدس ناتو درست بود؛ بازیکن حذف شد.' : 'حدس ناتو اشتباه بود.'
        });
      }

      if (myRole === 'hostage_taker') {
        if (used('hostage_taker_block')) {
          return res.json({ success: false, message: 'گروگان‌گیر در این شب عملیات خود را انجام داده است.' }, 400);
        }

        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'abilityHistory', voteType: 'hostage_taker_block'
        });
        return res.json({ success: true, message: 'هدف گروگان‌گیری ثبت شد.' });
      }

      if (myRole === 'gunner') {
        if (used('gunner_give')) {
          return res.json({ success: false, message: 'تفنگدار در این شب سهمیه خود را استفاده کرده است.' }, 400);
        }

        await create(C.votes, {
          roomcode, voterId: userId, targetId,
          phase: 'abilityHistory', voteType: 'gunner_give'
        });
        return res.json({ success: true, message: 'ارسال اسلحه ثبت شد.' });
      }

      return res.json({ success: false, message: 'نقش شما در این شب توانایی فعالی ندارد.' }, 403);
    }

    if (action === 'advancePhase') {
      if (!isModerator) {
        return res.json({ success: false, message: 'فقط میزبان یا مدیر می‌تواند مرحله را تغییر دهد.' }, 403);
      }

      if (room.status !== 'active' || room.isPaused === true) {
        return res.json({ success: false, message: 'بازی فعال نیست یا متوقف شده است.' }, 400);
      }

      const start = Date.parse(room.phaseStartedAt || '');
      const duration = Number(room.phaseDuration || 60);

      if (!Number.isFinite(start) || Date.now() - start < duration * 1000) {
        const remaining = Math.max(0, duration - Math.floor((Date.now() - start) / 1000));
        return res.json({
          success: false,
          message: `هنوز ${remaining} ثانیه باقی مانده است.`,
          remainingSeconds: remaining
        }, 400);
      }

      let next = '';

      if (room.currentphase === 'night') {
        const nv = await votes('night');
        const kills = nv.filter(v => v.voteType === 'night_kill');
        const saves = nv.filter(v => ['doctor_save', 'guard_save'].includes(v.voteType));
        const targetId = countVotes(kills);
        const savedIds = new Set(saves.map(v => v.targetId));

        for (const shot of nv.filter(v => v.voteType === 'sniper_shot')) {
          const victim = players.find(p => p.UserId === shot.targetId);
          if (victim && victim.isAlive !== false && !savedIds.has(victim.UserId)) {
            await update(C.players, victim.$id, { isAlive: false });
          }
        }

        if (targetId && !savedIds.has(targetId)) {
          const victim = players.find(p => p.UserId === targetId);
          if (victim && victim.isAlive !== false) {
            const victimRole = getRole(targetId);

            if (victimRole === 'commando') {
              const mafiaTarget = players.find(p =>
                p.UserId === kills[0]?.voterId && p.isAlive !== false
              );
              if (mafiaTarget && getRole(mafiaTarget.UserId) !== 'godfather') {
                await update(C.players, mafiaTarget.$id, { isAlive: false });
              }
            }

            await update(C.players, victim.$id, { isAlive: false });
          }
        }

        await clearVotes('night');
        await clearVotes('abilityHistory');

        const winner = await checkWinner();
        if (winner) return res.json({ success: true, phase: 'finished', winner });

        next = 'discussion';
      } else if (room.currentphase === 'discussion') {
        next = 'voting';
      } else if (room.currentphase === 'voting') {
        const allVotes = await votes('voting');
        const valid = allVotes.filter(v =>
          alive().some(p => p.UserId === v.voterId && p.canVote !== false) &&
          alive().some(p => p.UserId === v.targetId)
        );

        const candidateId = countVotes(valid);
        await clearVotes('voting');

        if (!candidateId) {
          next = 'night';
        } else {
          await clearVotes('defense');
          await clearVotes('finalVoting');
          await create(C.votes, {
            roomcode,
            voterId: 'SYSTEM_DEFENSE',
            targetId: candidateId,
            phase: 'defense',
            voteType: 'defense_target'
          });
          next = 'defense';
        }
      } else if (room.currentphase === 'defense') {
        const marker = (await votes('defense')).find(v =>
          v.voterId === 'SYSTEM_DEFENSE' && v.voteType === 'defense_target'
        );
        if (!marker) return res.json({ success: false, message: 'نامزد دفاعیه پیدا نشد.' }, 400);
        next = 'finalVoting';
      } else if (room.currentphase === 'finalVoting') {
        const marker = (await votes('defense')).find(v =>
          v.voterId === 'SYSTEM_DEFENSE' && v.voteType === 'defense_target'
        );
        if (!marker) return res.json({ success: false, message: 'نامزد دفاعیه پیدا نشد.' }, 400);

        const living = alive();
        const final = await votes('finalVoting');
        const validVoters = new Set(
          living.filter(p => p.canVote !== false).map(p => p.UserId)
        );
        const count = new Set(final.filter(v =>
          v.targetId === marker.targetId && validVoters.has(v.voterId)
        ).map(v => v.voterId)).size;

        const required = Math.ceil(living.length / 2);
        const candidate = players.find(p => p.UserId === marker.targetId);

        if (candidate && candidate.isAlive !== false && count >= required) {
          await update(C.players, candidate.$id, { isAlive: false });
        }

        await clearVotes('finalVoting');
        await clearVotes('defense');

        const winner = await checkWinner();
        if (winner) return res.json({ success: true, phase: 'finished', winner });

        next = 'night';
      } else {
        return res.json({ success: false, message: 'مرحله فعلی معتبر نیست.' }, 400);
      }

      const durationNext = await phase(next);
      return res.json({
        success: true,
        phase: next,
        duration: durationNext,
        message: 'مرحله بازی تغییر کرد.'
      });
    }

    return res.json({ success: false, message: 'عملیات درخواست‌شده معتبر نیست.' }, 400);

  } catch (e) {
    if (typeof error === 'function') error(e);
    else if (typeof log === 'function') log(e?.message || String(e));

    return res.json({
      success: false,
      message: e?.message || 'خطای داخلی سرور رخ داد.'
    }, 500);
  }
};