
'use strict';

/*
 * MAFIA MAN — ROLE MANAGER
 * Appwrite Function — Node.js 22
 */

import { randomUUID } from 'node:crypto';

const CONFIG = {
  endpoint: 'https://fra.cloud.appwrite.io/v1',
  projectId: '6b07ab18000a7a4b0bcc',
  databaseId: '6b07af6f000798319ab0',

  roomsTable: '6b07af9d00191c9f315e',
  playersTable: '6b07b22000258b36e472',
  rolesTable: '6b07b38700091cb0fcbe',
  votesTable: '6b0b64e800311c669e35',

  defaultNightDuration: 60,
  defaultDiscussionDuration: 60,
  defaultVotingDuration: 60
};

const API =
  CONFIG.endpoint +
  '/tablesdb/' +
  CONFIG.databaseId +
  '/tables/';

function json(res, data, status = 200) {
  return res.json(data, status);
}

function makeId() {
  return randomUUID().replace(/-/g, '');
}

function shuffle(items) {
  const result = [...items];

  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
}

export default async ({ req, res, log, error }) => {
  try {
    const headers = req.headers || {};

    const userId = headers['x-appwrite-user-id'];
    const apiKey = headers['x-appwrite-key'];

    if (!userId) {
      return json(res, {
        success: false,
        message: 'ابتدا وارد حساب کاربری شوید.'
      }, 401);
    }

    if (!apiKey) {
      return json(res, {
        success: false,
        message: 'کلید داخلی تابع Appwrite در دسترس نیست.'
      }, 500);
    }

    const body =
      req.bodyJson ||
      (
        typeof req.body === 'string'
          ? JSON.parse(req.body || '{}')
          : req.body || {}
      );

    const action = String(body.action || '').trim();
    const roomcode = String(body.roomcode || '').trim();

    if (!action || !roomcode) {
      return json(res, {
        success: false,
        message: 'action و roomcode الزامی هستند.'
      }, 400);
    }

    const apiHeaders = {
      'Content-Type': 'application/json',
      'X-Appwrite-Project': CONFIG.projectId,
      'X-Appwrite-Key': apiKey
    };

    async function api(tableId, path = '', options = {}) {
      const response = await fetch(
        API + tableId + '/rows' + path,
        {
          ...options,
          headers: {
            ...apiHeaders,
            ...(options.headers || {})
          }
        }
      );

      const responseText = await response.text();

      let data = {};

      try {
        data = responseText
          ? JSON.parse(responseText)
          : {};
      } catch {
        data = {
          message: responseText
        };
      }

      if (!response.ok) {
        throw new Error(
          data.message ||
          data.type ||
          `Appwrite error: ${response.status}`
        );
      }

      return data;
    }

    function queryUrl(filters = []) {
      const params = new URLSearchParams();

      for (const filter of filters) {
        params.append(
          'queries[]',
          JSON.stringify(filter)
        );
      }

      params.set('limit', '100');

      return '?' + params.toString();
    }

    async function listRows(tableId, filters = []) {
      const result = await api(
        tableId,
        queryUrl(filters)
      );

      return result.rows || [];
    }

    async function createRow(tableId, data) {
      return api(tableId, '', {
        method: 'POST',
        body: JSON.stringify({
          rowId: makeId(),
          data
        })
      });
    }

    async function updateRow(tableId, rowId, data) {
      return api(
        tableId,
        '/' + encodeURIComponent(rowId),
        {
          method: 'PATCH',
          body: JSON.stringify({ data })
        }
      );
    }

    async function deleteRow(tableId, rowId) {
      return api(
        tableId,
        '/' + encodeURIComponent(rowId),
        {
          method: 'DELETE'
        }
      );
    }

    async function getRoom() {
      const rows = await listRows(
        CONFIG.roomsTable,
        [{
          method: 'equal',
          attribute: 'roomcode',
          values: [roomcode]
        }]
      );

      return rows[0] || null;
    }

    async function getPlayers() {
      return listRows(
        CONFIG.playersTable,
        [{
          method: 'equal',
          attribute: 'roomcode',
          values: [roomcode]
        }]
      );
    }

    async function getRoles() {
      return listRows(
        CONFIG.rolesTable,
        [{
          method: 'equal',
          attribute: 'roomcode',
          values: [roomcode]
        }]
      );
    }

    async function getVotes(phase) {
      return listRows(
        CONFIG.votesTable,
        [
          {
            method: 'equal',
            attribute: 'roomcode',
            values: [roomcode]
          },
          {
            method: 'equal',
            attribute: 'phase',
            values: [phase]
          }
        ]
      );
    }

    function getMyPlayer(players) {
      return players.find(
        p => p.UserId === userId
      ) || null;
    }

    function isHost(room) {
      return room.hostId === userId;
    }

    function isModerator(room, players) {
      const player = players.find(
        p => p.UserId === userId
      );

      return (
        isHost(room) ||
        room.assistantModeratorId === userId ||
        player?.isModerator === true
      );
    }

    function getDuration(room, phase) {
      if (phase === 'night') {
        return Number(
          room.nightDuration ||
          CONFIG.defaultNightDuration
        );
      }

      if (phase === 'discussion') {
        return Number(
          room.discussionDuration ||
          CONFIG.defaultDiscussionDuration
        );
      }

      if (
        phase === 'voting' ||
        phase === 'finalVoting'
      ) {
        return Number(
          room.votingDuration ||
          CONFIG.defaultVotingDuration
        );
      }

      if (phase === 'defense') {
        return 60;
      }

      return 60;
    }

    async function setPhase(room, phase) {
      return updateRow(
        CONFIG.roomsTable,
        room.$id,
        {
          currentphase: phase,
          phaseDuration: getDuration(room, phase),
          phaseStartedAt: new Date().toISOString(),
          isPaused: false
        }
      );
    }

    async function removeVotes(phase) {
      const votes = await getVotes(phase);

      for (const vote of votes) {
        await deleteRow(
          CONFIG.votesTable,
          vote.$id
        );
      }
    }

    function countVotes(votes) {
      const counts = {};

      for (const vote of votes) {
        if (!vote.targetId) continue;

        counts[vote.targetId] =
          (counts[vote.targetId] || 0) + 1;
      }

      let winner = null;
      let highest = 0;
      let tied = false;

      for (const [targetId, count] of Object.entries(counts)) {
        if (count > highest) {
          winner = targetId;
          highest = count;
          tied = false;
        } else if (count === highest) {
          tied = true;
        }
      }

      return tied ? null : winner;
    }

    async function checkWinner(players, roles) {
      const alive = players.filter(
        p => p.isAlive !== false
      );

      const mafiaIds = new Set(
        roles
          .filter(r => r.role === 'mafia')
          .map(r => r.userId)
      );

      const aliveMafia = alive.filter(
        p => mafiaIds.has(p.UserId)
      ).length;

      const aliveCitizens =
        alive.length - aliveMafia;

      let winner = '';

      if (aliveMafia === 0) {
        winner = 'citizens';
      } else if (aliveMafia >= aliveCitizens) {
        winner = 'mafia';
      }

      if (winner) {
        const currentRoom = await getRoom();

        if (currentRoom) {
          await updateRow(
            CONFIG.roomsTable,
            currentRoom.$id,
            {
              status: 'finished',
              winner,
              currentphase: 'finished',
              isPaused: false
            }
          );
        }
      }

      return winner;
    }

    const room = await getRoom();

    if (!room) {
      return json(res, {
        success: false,
        message: 'اتاق پیدا نشد.'
      }, 404);
    }

    const players = await getPlayers();
    const myPlayer = getMyPlayer(players);

    if (!myPlayer) {
      return json(res, {
        success: false,
        message: 'شما عضو این اتاق نیستید.'
      }, 403);
    }

    // -----------------------------------------
    // GET GAME STATE
    // -----------------------------------------

    if (action === 'getState') {
      const roles = await getRoles();

      const myRole = roles.find(
        r => r.userId === userId
      );

      const defenseRows =
        ['defense', 'finalVoting'].includes(
          room.currentphase
        )
          ? await getVotes('defense')
          : [];

      const defenseMarker = defenseRows.find(
        v =>
          v.voterId === 'SYSTEM_DEFENSE' &&
          v.voteType === 'defense_target'
      );

      const defenseTargetId =
        defenseMarker?.targetId || null;

      return json(res, {
        success: true,

        room: {
          roomcode: room.roomcode,
          status: room.status,
          currentphase: room.currentphase,
          isPaused: room.isPaused,
          phaseDuration: room.phaseDuration,
          phaseStartedAt: room.phaseStartedAt,
          winner: room.winner,
          defenseTargetId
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

        myRole: myRole
          ? myRole.role
          : null
      });
    }

    // -----------------------------------------
    // START GAME
    // -----------------------------------------

    if (action === 'startGame') {
      if (!isModerator(room, players)) {
        return json(res, {
          success: false,
          message: 'فقط میزبان یا مدیر بازی می‌تواند بازی را شروع کند.'
        }, 403);
      }

      if (!['waiting', 'lobby'].includes(room.status)) {
        return json(res, {
          success: false,
          message: 'بازی قبلاً شروع شده است.'
        }, 400);
      }

      if (players.length < 4) {
        return json(res, {
          success: false,
          message: 'برای شروع بازی حداقل ۴ بازیکن لازم است.'
        }, 400);
      }

      if (players.some(p => !p.isReady)) {
        return json(res, {
          success: false,
          message: 'همه بازیکنان باید آماده باشند.'
        }, 400);
      }

      const shuffledPlayers = shuffle(players);
      const roles = [];

      const mafiaCount = Math.max(
        1,
        Math.floor(players.length / 3)
      );

      let index = 0;

      for (let i = 0; i < mafiaCount; i++) {
        roles.push({
          roomcode,
          userId: shuffledPlayers[index++].UserId,
          role: 'mafia',
          isRevealed: false
        });
      }

      if (players.length >= 6) {
        roles.push({
          roomcode,
          userId: shuffledPlayers[index++].UserId,
          role: 'doctor',
          isRevealed: false
        });
      }

      if (players.length >= 7) {
        roles.push({
          roomcode,
          userId: shuffledPlayers[index++].UserId,
          role: 'detective',
          isRevealed: false
        });
      }

      while (index < shuffledPlayers.length) {
        roles.push({
          roomcode,
          userId: shuffledPlayers[index++].UserId,
          role: 'citizen',
          isRevealed: false
        });
      }

      const oldRoles = await getRoles();

      for (const oldRole of oldRoles) {
        await deleteRow(
          CONFIG.rolesTable,
          oldRole.$id
        );
      }

      for (const role of roles) {
        await createRow(
          CONFIG.rolesTable,
          role
        );
      }

      for (const player of players) {
        await updateRow(
          CONFIG.playersTable,
          player.$id,
          {
            isAlive: true,
            isSilenced: false,
            canVote: true,
            hasSpoken: false
          }
        );
      }

      await removeVotes('night');
      await removeVotes('voting');
      await removeVotes('defense');
      await removeVotes('finalVoting');

      await updateRow(
        CONFIG.roomsTable,
        room.$id,
        {
          status: 'active',
          currentphase: 'night',
          isPaused: false,
          winner: '',
          phaseDuration: Number(
            room.nightDuration ||
            CONFIG.defaultNightDuration
          ),
          phaseStartedAt: new Date().toISOString()
        }
      );

      return json(res, {
        success: true,
        message: 'بازی شروع شد.',
        phase: 'night',
        playerCount: players.length
      });
    }

    // -----------------------------------------
    // MY ROLE
    // -----------------------------------------

    if (action === 'myRole') {
      const roles = await getRoles();

      const role = roles.find(
        r => r.userId === userId
      );

      if (!role) {
        return json(res, {
          success: false,
          message: 'نقش شما هنوز تعیین نشده است.'
        }, 404);
      }

      return json(res, {
        success: true,
        role: role.role,
        isRevealed: role.isRevealed
      });
    }

    // -----------------------------------------
    // MODERATOR ROLES
    // -----------------------------------------

    if (action === 'moderatorRoles') {
      if (!isModerator(room, players)) {
        return json(res, {
          success: false,
          message: 'دسترسی مدیر بازی ندارید.'
        }, 403);
      }

      const roles = await getRoles();

      return json(res, {
        success: true,
        roles: roles.map(r => ({
          userId: r.userId,
          role: r.role
        }))
      });
    }

    // -----------------------------------------
    // PAUSE / RESUME GAME
    // -----------------------------------------

    if (action === 'pauseGame') {
      if (!isModerator(room, players)) {
        return json(res, {
          success: false,
          message: 'فقط میزبان یا مدیر بازی می‌تواند بازی را متوقف کند.'
        }, 403);
      }

      if (room.status !== 'active') {
        return json(res, {
          success: false,
          message: 'بازی فعال نیست.'
        }, 400);
      }

      const paused = room.isPaused === true;

      // ادامه بازی با زمان باقی‌مانده
      if (paused) {
        const remainingSeconds = Number(room.phaseDuration);

        if (
          !Number.isFinite(remainingSeconds) ||
          remainingSeconds <= 0
        ) {
          return json(res, {
            success: false,
            message: 'زمان مرحله تمام شده یا معتبر نیست؛ مرحله را جلو ببرید.'
          }, 400);
        }

        await updateRow(
          CONFIG.roomsTable,
          room.$id,
          {
            phaseStartedAt: new Date().toISOString(),
            phaseDuration: remainingSeconds,
            isPaused: false
          }
        );

        return json(res, {
          success: true,
          isPaused: false,
          remainingSeconds,
          message: 'بازی با زمان باقی‌مانده ادامه پیدا کرد.'
        });
      }

      // محاسبه زمان باقی‌مانده هنگام توقف
      const startTime = Date.parse(room.phaseStartedAt || '');
      const duration = Number(room.phaseDuration);

      if (
        !Number.isFinite(startTime) ||
        !Number.isFinite(duration) ||
        duration <= 0
      ) {
        return json(res, {
          success: false,
          message: 'زمان مرحله معتبر نیست.'
        }, 400);
      }

      const elapsedSeconds = Math.floor(
        (Date.now() - startTime) / 1000
      );

      const remainingSeconds = Math.max(
        0,
        duration - elapsedSeconds
      );

      if (remainingSeconds <= 0) {
        return json(res, {
          success: false,
          message: 'زمان مرحله تمام شده است؛ برای ادامه، مرحله را جلو ببرید.'
        }, 400);
      }

      await updateRow(
        CONFIG.roomsTable,
        room.$id,
        {
          phaseDuration: remainingSeconds,
          isPaused: true
        }
      );

      return json(res, {
        success: true,
        isPaused: true,
        remainingSeconds,
        message: 'بازی متوقف شد.'
      });
    }

    // -----------------------------------------
    // NIGHT ACTION
    // -----------------------------------------

    if (action === 'nightAction') {
      if (
        room.status !== 'active' ||
        room.currentphase !== 'night'
      ) {
        return json(res, {
          success: false,
          message: 'اکنون زمان عملیات شب نیست.'
        }, 400);
      }

      if (room.isPaused === true) {
        return json(res, {
          success: false,
          message: 'بازی متوقف شده است.'
        }, 400);
      }

      const nightStartTime = Date.parse(
        room.phaseStartedAt || ''
      );

      const nightDurationSeconds = Number(
        room.phaseDuration
      );

      if (
        !Number.isFinite(nightStartTime) ||
        !Number.isFinite(nightDurationSeconds) ||
        nightDurationSeconds <= 0
      ) {
        return json(res, {
          success: false,
          message: 'زمان مرحله شب معتبر نیست.'
        }, 400);
      }

      const nightElapsedSeconds = Math.floor(
        (Date.now() - nightStartTime) / 1000
      );

      if (nightElapsedSeconds >= nightDurationSeconds) {
        return json(res, {
          success: false,
          message: 'زمان عملیات شب به پایان رسیده است.'
        }, 400);
      }

      if (myPlayer.isAlive === false) {
        return json(res, {
          success: false,
          message: 'بازیکن حذف‌شده نمی‌تواند عملیات انجام دهد.'
        }, 403);
      }

      if (myPlayer.canVote === false) {
        return json(res, {
          success: false,
          message: 'شما اجازه انجام عملیات را ندارید.'
        }, 403);
      }

      const roles = await getRoles();

      const myRole = roles.find(
        r => r.userId === userId
      );

      if (
        !myRole ||
        !['mafia', 'doctor', 'detective'].includes(
          myRole.role
        )
      ) {
        return json(res, {
          success: false,
          message: 'نقش شما اجازه این عملیات را ندارد.'
        }, 403);
      }

      const targetId = String(
        body.targetUserId || ''
      ).trim();

      if (!targetId || targetId === userId) {
        return json(res, {
          success: false,
          message: 'هدف انتخاب‌شده معتبر نیست.'
        }, 400);
      }

      const target = players.find(
        p => p.UserId === targetId
      );

      if (!target || target.isAlive === false) {
        return json(res, {
          success: false,
          message: 'بازیکن هدف در بازی نیست.'
        }, 400);
      }

      const targetRole = roles.find(
        r => r.userId === targetId
      );

      if (
        myRole.role === 'mafia' &&
        targetRole?.role === 'mafia'
      ) {
        return json(res, {
          success: false,
          message: 'مافیا نمی‌تواند هم‌تیمی خود را هدف بگیرد.'
        }, 400);
      }

      const existingVotes = await getVotes('night');

      if (myRole.role === 'detective') {
        const alreadyChecked = existingVotes.some(
          v =>
            v.voterId === userId &&
            v.voteType === 'detective_check'
        );

        if (alreadyChecked) {
          return json(res, {
            success: false,
            message: 'شما در این شب یک بار بررسی انجام داده‌اید.'
          }, 400);
        }

        await createRow(
          CONFIG.votesTable,
          {
            roomcode,
            voterId: userId,
            targetId,
            phase: 'night',
            voteType: 'detective_check'
          }
        );

        return json(res, {
          success: true,
          targetUserId: targetId,
          isMafia: targetRole?.role === 'mafia',
          message: 'نتیجه بررسی کارآگاه'
        });
      }

      const voteType =
        myRole.role === 'mafia'
          ? 'night_kill'
          : 'doctor_save';

      for (const vote of existingVotes.filter(
        v =>
          v.voterId === userId &&
          v.voteType === voteType
      )) {
        await deleteRow(
          CONFIG.votesTable,
          vote.$id
        );
      }

      await createRow(
        CONFIG.votesTable,
        {
          roomcode,
          voterId: userId,
          targetId,
          phase: 'night',
          voteType
        }
      );

      return json(res, {
        success: true,
        message: myRole.role === 'mafia'
          ? 'انتخاب شب ثبت شد.'
          : 'انتخاب پزشک ثبت شد.'
      });
    }

    // -----------------------------------------
    // ADVANCE PHASE
    // -----------------------------------------

    if (action === 'advancePhase') {
      if (!isModerator(room, players)) {
        return json(res, {
          success: false,
          message: 'فقط میزبان یا مدیر بازی می‌تواند مرحله را تغییر دهد.'
        }, 403);
      }

      if (room.status !== 'active') {
        return json(res, {
          success: false,
          message: 'بازی فعال نیست.'
        }, 400);
      }

      if (room.isPaused === true) {
        return json(res, {
          success: false,
          message: 'ابتدا بازی را ادامه دهید.'
        }, 400);
      }

      // بررسی پایان زمان مرحله
      const phaseStartTime = Date.parse(
        room.phaseStartedAt || ''
      );

      const phaseDurationSeconds = Number(
        room.phaseDuration ?? getDuration(room, room.currentphase)
      );

      if (
        !Number.isFinite(phaseStartTime) ||
        !Number.isFinite(phaseDurationSeconds) ||
        phaseDurationSeconds <= 0
      ) {
        return json(res, {
          success: false,
          message: 'زمان مرحله معتبر نیست.'
        }, 400);
      }

      const elapsedSeconds = Math.floor(
        (Date.now() - phaseStartTime) / 1000
      );

      const remainingSeconds = Math.max(
        0,
        phaseDurationSeconds - elapsedSeconds
      );

      if (remainingSeconds > 0) {
        return json(res, {
          success: false,
          message: `هنوز ${remainingSeconds} ثانیه تا پایان مرحله باقی مانده است.`,
          remainingSeconds
        }, 400);
      }

      let nextPhase = '';

      // پایان شب
      if (room.currentphase === 'night') {
        const nightVotes = await getVotes('night');

        const killVotes = nightVotes.filter(
          v => v.voteType === 'night_kill'
        );

        const saveVotes = nightVotes.filter(
          v => v.voteType === 'doctor_save'
        );

        const killTarget = countVotes(killVotes);
        const saveTarget = countVotes(saveVotes);

        if (
          killTarget &&
          killTarget !== saveTarget
        ) {
          const victim = players.find(
            p => p.UserId === killTarget
          );

          if (victim && victim.isAlive !== false) {
            await updateRow(
              CONFIG.playersTable,
              victim.$id,
              { isAlive: false }
            );
          }
        }

        await removeVotes('night');

        const updatedPlayers = await getPlayers();
        const roles = await getRoles();

        const winner = await checkWinner(
          updatedPlayers,
          roles
        );

        if (winner) {
          return json(res, {
            success: true,
            phase: 'finished',
            winner
          });
        }

        nextPhase = 'discussion';

      // پایان گفتگو
      } else if (room.currentphase === 'discussion') {
        nextPhase = 'voting';

      // پایان رأی‌گیری اولیه
      } else if (room.currentphase === 'voting') {
        const votes = await getVotes('voting');

        // فقط بازیکنان زنده و دارای اجازه رأی می‌توانند رأی بدهند.
        const eligibleVoterIds = new Set(
          players
            .filter(
              p =>
                p.isAlive !== false &&
                p.canVote !== false
            )
            .map(p => p.UserId)
        );

        const alivePlayerIds = new Set(
          players
            .filter(p => p.isAlive !== false)
            .map(p => p.UserId)
        );

        const validVotes = votes.filter(
          v =>
            eligibleVoterIds.has(v.voterId) &&
            alivePlayerIds.has(v.targetId)
        );

        const candidateId = countVotes(validVotes);

        await removeVotes('voting');

        if (!candidateId) {
          await removeVotes('defense');
          await removeVotes('finalVoting');

          nextPhase = 'night';
        } else {
          const candidate = players.find(
            p => p.UserId === candidateId
          );

          if (
            !candidate ||
            candidate.isAlive === false
          ) {
            nextPhase = 'night';
          } else {
            await removeVotes('defense');
            await removeVotes('finalVoting');

            await createRow(
              CONFIG.votesTable,
              {
                roomcode,
                voterId: 'SYSTEM_DEFENSE',
                targetId: candidateId,
                phase: 'defense',
                voteType: 'defense_target'
              }
            );

            nextPhase = 'defense';
          }
        }

      // پایان دفاعیه
      } else if (room.currentphase === 'defense') {
        const defenseRows = await getVotes('defense');

        const marker = defenseRows.find(
          v =>
            v.voterId === 'SYSTEM_DEFENSE' &&
            v.voteType === 'defense_target'
        );

        if (!marker) {
          return json(res, {
            success: false,
            message: 'نامزد دفاعیه پیدا نشد.'
          }, 400);
        }

        nextPhase = 'finalVoting';

      // پایان رأی‌گیری خروج نهایی
      } else if (room.currentphase === 'finalVoting') {
        const defenseRows = await getVotes('defense');

        const marker = defenseRows.find(
          v =>
            v.voterId === 'SYSTEM_DEFENSE' &&
            v.voteType === 'defense_target'
        );

        if (!marker) {
          return json(res, {
            success: false,
            message: 'نامزد دفاعیه پیدا نشد.'
          }, 400);
        }

        const candidate = players.find(
          p => p.UserId === marker.targetId
        );

        const finalVotes = await getVotes('finalVoting');

        const alivePlayers = players.filter(
          p => p.isAlive !== false
        );

        // بازیکنان محروم از رأی در شمارش رأی خروج لحاظ نمی‌شوند.
        const validVoterIds = new Set(
          alivePlayers
            .filter(p => p.canVote !== false)
            .map(p => p.UserId)
        );

        const exitVoterIds = new Set(
          finalVotes
            .filter(v =>
              v.targetId === marker.targetId &&
              validVoterIds.has(v.voterId)
            )
            .map(v => v.voterId)
        );

        const requiredVotes = Math.ceil(
          alivePlayers.length / 2
        );

        if (
          candidate &&
          candidate.isAlive !== false &&
          exitVoterIds.size >= requiredVotes
        ) {
          await updateRow(
            CONFIG.playersTable,
            candidate.$id,
            { isAlive: false }
          );
        }

        await removeVotes('finalVoting');
        await removeVotes('defense');

        const updatedPlayers = await getPlayers();
        const roles = await getRoles();

        const winner = await checkWinner(
          updatedPlayers,
          roles
        );

        if (winner) {
          return json(res, {
            success: true,
            phase: 'finished',
            winner
          });
        }

        nextPhase = 'night';

      } else {
        return json(res, {
          success: false,
          message: 'مرحله فعلی معتبر نیست.'
        }, 400);
      }

      await setPhase(room, nextPhase);

      return json(res, {
        success: true,
        phase: nextPhase,
        duration: getDuration(room, nextPhase),
        message: 'مرحله بازی تغییر کرد.'
      });
    }

    // -----------------------------------------
    // UNKNOWN ACTION
    // -----------------------------------------

    return json(res, {
      success: false,
      message: 'عملیات درخواست‌شده معتبر نیست.'
    }, 400);

  } catch (e) {
    if (typeof error === 'function') {
      error(e);
    } else if (typeof log === 'function') {
      log(e?.message || String(e));
    }

    return json(res, {
      success: false,
      message: e?.message || 'خطای داخلی سرور رخ داد.'
    }, 500);
  }
};
