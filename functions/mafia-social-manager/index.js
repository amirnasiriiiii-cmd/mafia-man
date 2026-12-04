
'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID, randomBytes, pbkdf2Sync, timingSafeEqual, createHash } = require('node:crypto');
const { AccessToken, TrackSource } = require('livekit-server-sdk');

const requestContext = new AsyncLocalStorage();

  

const CONFIG = {
  endpoint: 'https://fra.cloud.appwrite.io/v1',
  projectId: '6b07ab18000a7a4b0bcc',
databaseId: '6b07af6f000798319ab0',


  roomsTable: '6b07af9d00191c9f315e',
  playersTable: '6b07b22000258b36e472',
  rolesTable: '6b07b38700091cb0fcbe',
  messagesTable: '6b07b4dd003d807c28e1',
  votesTable: '6b0b64e800311c669e35',
  challengesTable: '6b0b65be0036f46d3263',
profilesTable: '6b0e6b1d00253a4220ff',
  
walletsTable: '6b0e2b87002437eabae3',
itemsTable: '6b0e2da300118259682c',
inventoryTable: '6b0e2fa40002bba256b2',
transactionsTable: '6b0e49ac002c1ed95253'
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

function getRequestHeader(headers, name) {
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
}

function getUserId(req) {
  // Appwrite supplies this trusted header for authenticated executions.
  // Never accept a userId from the JSON body.
  return clean(getRequestHeader(req.headers, 'x-appwrite-user-id'), 100);
}

function getApiKey() {
  const key = requestContext.getStore()?.apiKey;
  if (!key) {
    throw new Error('کلید APPWRITE_API_KEY در تنظیمات تابع وجود ندارد.');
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
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const raw = await response.text();
  let data = {};

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { message: raw };
  }

  if (!response.ok) {
    throw new Error(data.message || `Appwrite error ${response.status}`);
  }

  return data;
}

async function listRows(tableId, filters = []) {
  const allRows = [];
  const pageSize = 100;

  for (let offset = 0; offset < 1000; offset += pageSize) {
    const params = new URLSearchParams();
    for (const filter of filters) {
      params.append('queries[]', filter);
    }

    // خواندن صفحه‌ای برای جلوگیری از نادیده‌ماندن رکوردهای قدیمی‌تر.
    params.set('limit', String(pageSize));
    params.set('offset', String(offset));

    const path =
      `/tablesdb/${CONFIG.databaseId}` +
      `/tables/${tableId}/rows?${params.toString()}`;

    const result = await api(path);
    const batch = result.rows || [];
    allRows.push(...batch);
    if (batch.length < pageSize) break;
  }

  return allRows;
}

async function createRow(tableId, data, rowId = makeId()) {
  return api(
    `/tablesdb/${CONFIG.databaseId}/tables/${tableId}/rows`,
    {
      method: 'POST',
      body: {
        rowId,
        data
      }
    }
  );
}

async function updateRow(tableId, rowId, data) {
  return api(
    `/tablesdb/${CONFIG.databaseId}/tables/${tableId}/rows/${encodeURIComponent(rowId)}`,
    {
      method: 'PATCH',
      body: { data }
    }
  );
}

async function deleteRow(tableId, rowId) {
  return api(
    `/tablesdb/${CONFIG.databaseId}/tables/${tableId}/rows/${encodeURIComponent(rowId)}`,
    { method: 'DELETE' }
  );
}

// ===============================
// APPWRITE TABLESDB TRANSACTIONS
// ===============================

async function createStoreTransaction() {
  return await api('/tablesdb/transactions', {
    method: 'POST',
    body: {}
  });
}

async function stageStoreOperations(transactionId, operations) {
  return await api(
    `/tablesdb/transactions/${encodeURIComponent(transactionId)}/operations`,
    {
      method: 'POST',
      body: { operations }
    }
  );
}

async function finishStoreTransaction(transactionId, commit = true) {
  return await api(
    `/tablesdb/transactions/${encodeURIComponent(transactionId)}`,
    {
      method: 'PATCH',
      body: commit
        ? { commit: true }
        : { rollback: true }
    }
  );
}

async function getRoom(roomcode) {
  const rows = await listRows(CONFIG.roomsTable, [
    equalQuery('roomcode', roomcode)
  ]);
  return rows[0] || null;
}

async function getRoomSettingsRecord(roomcode) {
  const rows = await listRows(CONFIG.messagesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('messageType', 'room_settings')
  ]);
  const row = rows[0] || null;
  if (!row?.content) return { row, settings: {} };
  try {
    const settings = JSON.parse(row.content);
    return { row, settings: settings && typeof settings === 'object' ? settings : {} };
  } catch {
    return { row, settings: {} };
  }
}

function createRoomPasswordRecord(password) {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(String(password), salt, 150000, 32, 'sha256');
  return { passwordSalt: salt.toString('hex'), passwordHash: hash.toString('hex') };
}

function verifyRoomPassword(password, saltHex, hashHex) {
  if (!/^[a-f0-9]{32}$/i.test(String(saltHex || '')) ||
      !/^[a-f0-9]{64}$/i.test(String(hashHex || ''))) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = pbkdf2Sync(String(password), salt, 150000, 32, 'sha256');
  return timingSafeEqual(actual, expected);
}

async function verifyRoomAccess(userId, roomcode, password) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  const { row, settings } = await getRoomSettingsRecord(roomcode);
  if (settings.privacy !== 'private') return { success: true, requiresPassword: false };

  const supplied = String(password || '');
  if (!supplied) throw new Error('رمز اتاق خصوصی را وارد کن.');
  let valid = false;
  if (settings.passwordHash && settings.passwordSalt) {
    valid = verifyRoomPassword(supplied, settings.passwordSalt, settings.passwordHash);
  } else if (typeof settings.password === 'string' && settings.password) {
    // سازگاری با اتاق‌های خصوصی قدیمی؛ پس از ورود موفق، رمز خام به هش تبدیل می‌شود.
    const a = createHash('sha256').update(supplied).digest();
    const b = createHash('sha256').update(settings.password).digest();
    valid = timingSafeEqual(a, b);
    if (valid && row) {
      const record = createRoomPasswordRecord(supplied);
      const upgraded = { ...settings, ...record };
      delete upgraded.password;
      await updateRow(CONFIG.messagesTable, row.$id, { content: JSON.stringify(upgraded) });
    }
  }
  if (!valid) throw new Error('رمز اتاق خصوصی اشتباه است.');
  return { success: true, requiresPassword: true };
}

async function getPlayers(roomcode) {
  return listRows(CONFIG.playersTable, [
    equalQuery('roomcode', roomcode)
  ]);
}


async function withRoomJoinLock(roomcode, operation) {
  const lockId = createHash('sha256')
    .update('mafia-room-join:' + String(roomcode).toUpperCase())
    .digest('hex')
    .slice(0, 32);
  const lockData = {
    roomcode, userId: 'SYSTEM_ROOM_JOIN_LOCK', PlayerName: 'SYSTEM',
    content: 'ROOM_JOIN_LOCK', phase: 'lock', messageType: 'room_join_lock',
    targetUserId: '', isRead: false
  };
  try {
    await createRow(CONFIG.messagesTable, lockData, lockId);
  } catch (createError) {
    let existing = null;
    try {
      existing = await api('/tablesdb/' + CONFIG.databaseId + '/tables/' +
        CONFIG.messagesTable + '/rows/' + encodeURIComponent(lockId));
    } catch (readError) { throw createError; }
    const createdAt = Date.parse(existing.$createdAt || '');
    if (!Number.isFinite(createdAt) || Date.now() - createdAt < 30000) {
      throw new Error('ورود بازیکن دیگری در حال انجام است؛ چند لحظه بعد دوباره تلاش کن.');
    }
    await deleteRow(CONFIG.messagesTable, lockId);
    await createRow(CONFIG.messagesTable, lockData, lockId);
  }
  try {
    return await operation();
  } finally {
    try { await deleteRow(CONFIG.messagesTable, lockId); }
    catch (unlockError) {
      console.error('Room join lock release failed:', unlockError?.message || unlockError);
    }
  }
}

async function withUserJoinLock(userId, operation) {
  const lockId = createHash('sha256')
    .update('mafia-user-join:' + String(userId))
    .digest('hex')
    .slice(0, 32);
  const lockData = {
    roomcode: 'SYS_USER_JOIN', userId: 'SYSTEM_USER_JOIN_LOCK',
    PlayerName: 'SYSTEM', content: 'USER_JOIN_LOCK',
    phase: 'lock', messageType: 'user_join_lock',
    targetUserId: String(userId), isRead: false
  };
  try {
    await createRow(CONFIG.messagesTable, lockData, lockId);
  } catch (createError) {
    let existing = null;
    try {
      existing = await api('/tablesdb/' + CONFIG.databaseId + '/tables/' +
        CONFIG.messagesTable + '/rows/' + encodeURIComponent(lockId));
    } catch (readError) { throw createError; }
    const createdAt = Date.parse(existing.$createdAt || '');
    if (!Number.isFinite(createdAt) || Date.now() - createdAt < 30000) {
      throw new Error('درخواست ورود قبلی هنوز در حال انجام است؛ چند لحظه بعد دوباره تلاش کن.');
    }
    await deleteRow(CONFIG.messagesTable, lockId);
    await createRow(CONFIG.messagesTable, lockData, lockId);
  }
  try {
    return await operation();
  } finally {
    try { await deleteRow(CONFIG.messagesTable, lockId); }
    catch (unlockError) {
      console.error('User join lock release failed:', unlockError?.message || unlockError);
    }
  }
}

async function ensureRoomPlayer(userId, roomcode, body = {}) {
  const code = clean(roomcode, 20).toUpperCase();
  if (!code) throw new Error('کد اتاق ارسال نشده است.');
  return withUserJoinLock(userId, async () => withRoomJoinLock(code, async () => {
  // قفل حساب از عضویت هم‌زمان یک کاربر در چند اتاق جلوگیری می‌کند؛
  // قفل اتاق نیز شمارش ظرفیت و ساخت صندلی را برای همه کاربران سریالی می‌کند.
  const memberships = await listRows(CONFIG.playersTable, [
    equalQuery('UserId', userId)
  ]);
  for (const membership of memberships) {
    const membershipCode = clean(membership.roomcode, 20).toUpperCase();
    if (!membershipCode || membershipCode === code) continue;
    const otherRoom = await getRoom(membershipCode);
    const otherStatus = String(otherRoom?.status || '').toLowerCase();
    const otherPhase = String(otherRoom?.currentphase || '').toLowerCase();
    if (!otherRoom || ['closed', 'finished'].includes(otherStatus) ||
        ['closed', 'finished'].includes(otherPhase)) {
      await deleteRow(CONFIG.playersTable, membership.$id);
      continue;
    }

    // وضعیت محلی مرورگر ممکن است پس از بستن/بازکردن برنامه خالی شده باشد،
    // اما عضویت قبلی در سرور باقی مانده باشد. پیش از ورود جدید، خروج واقعی
    // را روی همان عضویت اجرا می‌کنیم: اگر کاربر میزبان باشد اتاق قبلی بسته
    // می‌شود؛ اگر بازیکن عادی باشد فقط همان بازیکن خارج می‌شود.
    await leaveRoom(userId, membershipCode);
  }

  const room = await getRoom(code);
  if (!room) throw new Error('اتاق پیدا نشد.');
  // این مقدار باید پیش از بررسی سطح/پروفایل میزبان تعیین شود؛
  // تعریف دیرهنگام const باعث خطای Temporal Dead Zone می‌شد.
  const isHost = room.hostId === userId;

  const phase = String(room.currentphase || 'lobby').toLowerCase();
  const status = String(room.status || 'waiting').toLowerCase();
  if (phase === 'lobby' && status === 'waiting') {
    const createdAt = Date.parse(room.$createdAt || room.phaseStartedAt || '');
    if (Number.isFinite(createdAt) && Date.now() - createdAt >= 30 * 60 * 1000) {
      const stalePlayers = await getPlayers(code);
      await Promise.allSettled(stalePlayers.map(p => deleteRow(CONFIG.playersTable, p.$id)));
      await updateRow(CONFIG.roomsTable, room.$id, {
        status: 'closed', currentphase: 'closed', isPaused: true
      });
      throw new Error('مهلت ۳۰ دقیقه‌ای شروع اتاق تمام شده و اتاق بسته شده است.');
    }
  }
  if (['closed', 'finished'].includes(status)) throw new Error('این اتاق بسته شده است.');

  const { settings } = await getRoomSettingsRecord(code);
  const privacy = settings.privacy || (code.startsWith('R-') ? 'private' : code.startsWith('I-') ? 'invite' : 'public');
  if (privacy === 'private' && room.hostId !== userId) {
    const supplied = String(body.password || '');
    if (!supplied) throw new Error('رمز اتاق خصوصی را وارد کن.');
    let valid = false;
    if (settings.passwordHash && settings.passwordSalt) {
      valid = verifyRoomPassword(supplied, settings.passwordSalt, settings.passwordHash);
    } else if (typeof settings.password === 'string' && settings.password) {
      const a = createHash('sha256').update(supplied).digest();
      const b = createHash('sha256').update(settings.password).digest();
      valid = timingSafeEqual(a, b);
      if (valid) {
        const { row } = await getRoomSettingsRecord(code);
        if (row) {
          const upgraded = { ...settings, ...createRoomPasswordRecord(supplied) };
          delete upgraded.password;
          await updateRow(CONFIG.messagesTable, row.$id, { content: JSON.stringify(upgraded) });
        }
      }
    }
    if (!valid) throw new Error('رمز اتاق خصوصی اشتباه است.');
  }

  // میزبان مالک اتاق است و صندلی بازیکن نمی‌گیرد؛ ورود او نباید به
  // وجود پروفایل، سطح حساب یا محدودیت سطح لابی وابسته باشد.
  if (!isHost) {
    const profileResult = await getMyProfile(userId);
    const playerLevel = Math.max(1, Number(profileResult.profile?.level) || 1);
    const minimumLevel = Math.max(
      settings.lobbyMode === 'professional' ? 3 : 1,
      Number(settings.minimumPlayerLevel) || 1
    );
    if (playerLevel < minimumLevel) {
      throw new Error('ورود به این اتاق نیازمند سطح ' + minimumLevel + ' است. سطح فعلی شما: ' + playerLevel);
    }
  }

  const playerName = clean(body.PlayerName || 'بازیکن', 50) || 'بازیکن';
  const avatarFileId = clean(body.avatarFileId, 120);
  const players = await getPlayers(code);
  const existing = players.find(player => player.UserId === userId);
  const isAssistant = room.assistantModeratorId === userId;

  if (existing) {
    const updates = {};
    if (existing.PlayerName !== playerName) updates.PlayerName = playerName;
    if ((isHost || isAssistant) && existing.isModerator !== true) updates.isModerator = true;
    // میزبان رکورد فنی دارد، اما هرگز بازیکن، آماده، زنده یا صاحب حق رأی نیست.
    if (isHost) {
      if (existing.isReady !== false) updates.isReady = false;
      if (existing.isAlive !== false) updates.isAlive = false;
      if (existing.canVote !== false) updates.canVote = false;
    }
    if (avatarFileId && existing.avatarFileId !== avatarFileId) updates.avatarFileId = avatarFileId;
    if (Object.keys(updates).length) {
      try { await updateRow(CONFIG.playersTable, existing.$id, updates); }
      catch (error) {
        if (!Object.prototype.hasOwnProperty.call(updates, 'avatarFileId')) throw error;
        delete updates.avatarFileId;
        if (Object.keys(updates).length) await updateRow(CONFIG.playersTable, existing.$id, updates);
      }
    }
    return { success: true, playerRow: { ...existing, ...updates }, room, settings };
  }

  // میزبان می‌تواند همیشه رکورد مدیریتی خود را بسازد؛ این رکورد صندلی محسوب نمی‌شود.
  if (status !== 'waiting' && !isHost) throw new Error('بازی شروع شده و ورود بازیکن جدید ممکن نیست.');
  const maxPlayers = Math.max(4, Math.min(12, Number(room.maxplayers) || 10));
  const seatedPlayers = players.filter(player => player.UserId !== room.hostId);
  if (!isHost && seatedPlayers.length >= maxPlayers) throw new Error('ظرفیت اتاق تکمیل است.');

  const playerData = {
    roomcode: code, PlayerName: playerName, UserId: userId,
    isReady: false, isAlive: !isHost, isSilenced: false,
    canVote: !isHost, hasSpoken: false,
    isModerator: isHost || isAssistant
  };
  if (avatarFileId) playerData.avatarFileId = avatarFileId;
  let created;
  try { created = await createRow(CONFIG.playersTable, playerData); }
  catch (error) {
    if (!Object.prototype.hasOwnProperty.call(playerData, 'avatarFileId')) throw error;
    delete playerData.avatarFileId;
    created = await createRow(CONFIG.playersTable, playerData);
  }
  return { success: true, playerRow: created, room, settings };
  }));
}

async function setPlayerReady(userId, roomcode, requestedReady) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  if (String(room.status || '').toLowerCase() !== 'waiting' ||
      String(room.currentphase || '').toLowerCase() !== 'lobby') {
    throw new Error('در این مرحله امکان تغییر آمادگی وجود ندارد.');
  }
  const { me } = await checkMembership(roomcode, userId);
  if (room.hostId === userId) {
    throw new Error('گرداننده جدا از بازیکنان است و نیازی به اعلام آمادگی ندارد.');
  }
  const isReady = requestedReady === true;
  await updateRow(CONFIG.playersTable, me.$id, { isReady });
  return {
    success: true,
    isReady,
    message: isReady ? 'آمادگی شما ثبت شد.' : 'آمادگی شما لغو شد.'
  };
}

async function updatePlayerDetails(userId, roomcode, body = {}) {
  const { me, isHost } = await checkMembership(roomcode, userId);
  if (isHost) throw new Error('گرداننده صندلی بازیکن ندارد و اطلاعات بازیکن برای او قابل ویرایش نیست.');
  const updates = {};
  if (typeof body.PlayerName === 'string') {
    const name = clean(body.PlayerName, 50);
    if (!name) throw new Error('نام بازیکن معتبر نیست.');
    updates.PlayerName = name;
  }
  if (typeof body.avatarFileId === 'string') {
    updates.avatarFileId = clean(body.avatarFileId, 120);
  }
  if (!Object.keys(updates).length) throw new Error('اطلاعاتی برای به‌روزرسانی ارسال نشده است.');
  await updateRow(CONFIG.playersTable, me.$id, updates);
  return { success: true, updates };
}

async function closeExpiredWaitingRoom(userId, roomcode) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  if (String(room.status || '').toLowerCase() !== 'waiting' ||
      String(room.currentphase || '').toLowerCase() !== 'lobby') {
    return { success: true, closed: false };
  }
  const createdAt = Date.parse(room.$createdAt || room.phaseStartedAt || '');
  if (!Number.isFinite(createdAt) || Date.now() - createdAt < 30 * 60 * 1000) {
    return { success: true, closed: false };
  }
  const players = await getPlayers(roomcode);
  // فقط میزبان یا عضو واقعی همان اتاق می‌تواند انقضای لابی را نهایی کند.
  if (!userId || (room.hostId !== userId &&
      !players.some(player => player.UserId === userId))) {
    throw new Error('فقط میزبان یا اعضای همین اتاق اجازه بستن لابی منقضی را دارند.');
  }
  // شناسه میزبان برای حفظ مالکیت تاریخی اتاق پاک نمی‌شود و به کسی منتقل نمی‌شود.
  await updateRow(CONFIG.roomsTable, room.$id, {
    status: 'closed', currentphase: 'closed', isPaused: true,
    assistantModeratorId: '', currentSpeakerId: ''
  });
  const results = await Promise.allSettled(players.map(p => deleteRow(CONFIG.playersTable, p.$id)));
  return {
    success: true, closed: true,
    cleanupPending: results.some(r => r.status === 'rejected')
  };
}

async function publishNarration(userId, roomcode, rawContent) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  const { me } = await checkMembership(roomcode, userId);
  if (!isRoomModerator(room, me)) throw new Error('فقط میزبان یا گرداننده کمکی اجازه ثبت روایت دارد.');
  const content = clean(rawContent, 500);
  if (!content) throw new Error('متن روایت خالی است.');
  const created = await createRow(CONFIG.messagesTable, {
    roomcode, userId, PlayerName: 'راوی هوشمند', content,
    phase: clean(room.currentphase || 'lobby', 20),
    messageType: 'narrator', targetUserId: '', isRead: false
  });
  return { success: true, messageId: created.$id };
}

async function listNarration(userId, roomcode) {
  await checkMembership(roomcode, userId);
  const rows = await listRows(CONFIG.messagesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('messageType', 'narrator')
  ]);
  return {
    success: true,
    messages: rows
      .sort((a,b) => String(a.$createdAt || '').localeCompare(String(b.$createdAt || '')))
      .slice(-60)
      .map(row => ({
        id: row.$id, content: clean(row.content, 500),
        phase: row.phase || '', createdAt: row.$createdAt || ''
      }))
  };
}

async function setAssistantModerator(userId, roomcode, targetUserId) {
  const code = clean(roomcode, 20).toUpperCase();
  if (!code) throw new Error('کد اتاق ارسال نشده است.');
  // تغییر دستیار با ورود بازیکنان سریالی می‌شود تا بازیکن خارج‌شده یا دو انتخاب هم‌زمان ثبت نشود.
  return withRoomJoinLock(code, async () => {
    const room = await getRoom(code);
    if (!room) throw new Error('اتاق پیدا نشد.');
    if (room.hostId !== userId) throw new Error('فقط میزبان اصلی می‌تواند دستیار گرداننده را تعیین کند.');
    if (String(room.status || '').toLowerCase() !== 'waiting' ||
        String(room.currentphase || '').toLowerCase() !== 'lobby') {
      throw new Error('تعیین دستیار فقط در لابی امکان‌پذیر است.');
    }
    const target = clean(targetUserId, 100);
    if (target && target === room.hostId) {
      throw new Error('گرداننده اصلی نمی‌تواند کمک‌گرداننده خودش باشد.');
    }
    const players = await getPlayers(code);
    if (target && !players.some(player =>
      player.UserId === target && player.UserId !== room.hostId
    )) {
      throw new Error('بازیکن انتخاب‌شده عضو این اتاق نیست.');
    }
    const previousAssistant = players.find(player =>
      player.UserId === room.assistantModeratorId
    );
    const nextAssistant = players.find(player => player.UserId === target);

    // شناسه روی سند اتاق منبع اصلی مجوز است؛ ابتدا آن را تغییر می‌دهیم.
    await updateRow(CONFIG.roomsTable, room.$id, { assistantModeratorId: target });
    const updates = [];
    if (previousAssistant && previousAssistant.UserId !== target &&
        previousAssistant.isModerator === true) {
      updates.push(updateRow(CONFIG.playersTable, previousAssistant.$id, { isModerator: false }));
    }
    if (nextAssistant && nextAssistant.isModerator !== true) {
      updates.push(updateRow(CONFIG.playersTable, nextAssistant.$id, { isModerator: true }));
    }
    const results = await Promise.allSettled(updates);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) {
      console.error('Assistant moderator display flags need reconciliation:', failed.reason);
      throw new Error('دستیار ثبت شد، اما به‌روزرسانی نشانگر مدیریتی بازیکن کامل نشد. اتاق را تازه‌سازی کنید.');
    }
    return {
      success: true,
      assistantModeratorId: target,
      message: target ? 'دستیار گرداننده با موفقیت تعیین شد.' : 'دستیار گرداننده حذف شد.'
    };
  });
}

async function getRoomSnapshot(userId, roomcode) {
  const code = clean(roomcode, 20).toUpperCase();
  if (!code) throw new Error('کد اتاق ارسال نشده است.');
  const room = await getRoom(code);
  if (!room) throw new Error('اطلاعات اتاق پیدا نشد.');

  // وقتی میزبان اتاق را می‌بندد، اعضا از جدول بازیکنان پاک می‌شوند.
  // وضعیت بسته باید حتی برای کاربران حذف‌شده هم قابل دریافت باشد تا رابط کاربری خارج شود.
  const status = String(room.status || '').toLowerCase();
  const phase = String(room.currentphase || '').toLowerCase();
  if (status === 'closed' || phase === 'closed') {
    return {
      success: true,
      room: {
        $id: room.$id,
        roomcode: room.roomcode,
        hostId: '',
        assistantModeratorId: '',
        status: 'closed',
        currentphase: 'closed',
        isPaused: true
      },
      players: []
    };
  }

  const players = await getPlayers(code);
  if (room.hostId !== userId && !players.some(player => player.UserId === userId)) {
    throw new Error('برای مشاهده اطلاعات این اتاق باید عضو آن باشی.');
  }
  return { success: true, room, players };
}

async function getPublicRooms(mode = 'friendly') {
  const wantedMode = mode === 'professional' ? 'professional' : 'friendly';

  // Fetch the newest waiting rooms and their settings in two bulk reads.
  // This avoids the previous N+1 pattern (settings + players per room),
  // which could exceed the function's 15-second execution limit.
  const roomParams = new URLSearchParams();
  roomParams.append('queries[]', equalQuery('status', 'waiting'));
  roomParams.append('queries[]', JSON.stringify({
    method: 'orderDesc',
    attribute: '$createdAt'
  }));
  roomParams.set('limit', '100');

  const settingsParams = new URLSearchParams();
  settingsParams.append('queries[]', equalQuery('messageType', 'room_settings'));
  settingsParams.append('queries[]', JSON.stringify({
    method: 'orderDesc',
    attribute: '$createdAt'
  }));
  settingsParams.set('limit', '100');

  const [roomPage, settingsPage] = await Promise.all([
    api('/tablesdb/' + CONFIG.databaseId + '/tables/' +
      CONFIG.roomsTable + '/rows?' + roomParams.toString()),
    api('/tablesdb/' + CONFIG.databaseId + '/tables/' +
      CONFIG.messagesTable + '/rows?' + settingsParams.toString())
  ]);

  const settingsByRoom = new Map();
  for (const row of settingsPage.rows || []) {
    const code = String(row.roomcode || '').toUpperCase();
    if (!code || settingsByRoom.has(code)) continue;
    try {
      const parsed = JSON.parse(row.content || '{}');
      settingsByRoom.set(code, parsed && typeof parsed === 'object' ? parsed : {});
    } catch {
      settingsByRoom.set(code, {});
    }
  }

  const rows = (roomPage.rows || []).filter(room => {
    const code = String(room.roomcode || '').toUpperCase();
    return code && !code.startsWith('R-') && !code.startsWith('I-');
  });

  const visible = [];
  const concurrency = 10;
  for (let offset = 0; offset < rows.length; offset += concurrency) {
    const batch = rows.slice(offset, offset + concurrency);
    const results = await Promise.all(batch.map(async room => {
      try {
        const code = String(room.roomcode || '').toUpperCase();
        const settings = settingsByRoom.get(code) || {};
        if ((settings.privacy || 'public') !== 'public') return null;

        const roomMode = settings.lobbyMode ||
          (code.startsWith('P-') ? 'professional' : 'friendly');
        if (roomMode !== wantedMode) return null;

        const roomStatus = String(room.status || '').toLowerCase();
        const roomPhase = String(room.currentphase || 'lobby').toLowerCase();

        // فقط اتاقی که هم‌زمان در وضعیت انتظار و مرحله لابی است قابل نمایش است.
        if (roomStatus !== 'waiting' || roomPhase !== 'lobby') return null;

        const createdAt = Date.parse(room.$createdAt || room.phaseStartedAt || '');
        const expiresAt = Number.isFinite(createdAt)
          ? createdAt + 30 * 60 * 1000
          : 0;

        // اتاق منقضی فقط از فهرست پنهان نمی‌شود؛ در دیتابیس هم بسته می‌شود.
        if (expiresAt > 0 && Date.now() >= expiresAt) {
          const latest = await getRoom(code);
          if (
            latest &&
            String(latest.status || '').toLowerCase() === 'waiting' &&
            String(latest.currentphase || 'lobby').toLowerCase() === 'lobby'
          ) {
            await updateRow(CONFIG.roomsTable, latest.$id, {
              status: 'closed',
              currentphase: 'closed',
              isPaused: true,
              assistantModeratorId: '',
              currentSpeakerId: ''
            });
            const stalePlayers = await getPlayers(code);
            await Promise.allSettled(
              stalePlayers.map(player => deleteRow(CONFIG.playersTable, player.$id))
            );
          }
          return null;
        }

        const players = await getPlayers(code);
        const host = players.find(player => player.UserId === room.hostId);
        const gamePlayers = players.filter(player => player.UserId !== room.hostId);
        return {
          room,
          hostName: host?.PlayerName || room.hostName ||
            settings.title || 'گرداننده اتاق',
          playerCount: gamePlayers.length,
          expiresAt
        };
      } catch {
        // One unavailable room must not make the entire lobby fail.
        return null;
      }
    }));
    visible.push(...results.filter(Boolean));
  }

  return { success: true, rooms: visible };
}

async function checkMembership(roomcode, userId) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');

  const allRows = await getPlayers(roomcode);
  // رکورد پنهان قدیمی میزبان هرگز نباید به‌عنوان صندلی بازیکن یا
  // مجوز رأی/توانایی بازی در اختیار منطق بازی قرار بگیرد.
  const players = allRows.filter(player => player.UserId !== room.hostId);

  if (room.hostId === userId) {
    const hostRow = allRows.find(player => player.UserId === userId);
    return {
      players,
      isHost: true,
      me: {
        UserId: userId,
        PlayerName: clean(hostRow?.PlayerName || room.hostName || 'گرداننده', 60),
        avatarFileId: hostRow?.avatarFileId || '',
        isAlive: false,
        isSilenced: false,
        isModerator: true,
        isHost: true
      }
    };
  }

  const me = players.find(player => player.UserId === userId);
  if (!me) throw new Error('شما عضو این اتاق نیستید.');
  return { players, me, isHost: false };
}

function isAlive(player) {
  return Boolean(
    player &&
    player.isAlive !== false &&
    player.alive !== false
  );
}

function getPlayerName(players, userId) {
  const player = players.find(p => p.UserId === userId);
  return player?.PlayerName || 'بازیکن';
}

function isDiscussionPhase(room) {
  return String(room.currentphase || '').toLowerCase() === 'discussion';
}

function isVotingPhase(room) {
  return ['voting', 'finalvoting'].includes(
    String(room.currentphase || '').toLowerCase()
  );
}

function isRoomModerator(room, player) {
  return (
    room.hostId === player.UserId ||
    room.assistantModeratorId === player.UserId ||
    false
  );
}

// ------------------------------------------
// چت امن اتاق: فقط از مسیر سرور
// ------------------------------------------

async function sendChat(userId, roomcode, rawContent) {
  const rawText = String(rawContent ?? '').trim();
  if (!rawText) throw new Error('متن پیام خالی است.');
  if (rawText.length > 1000) throw new Error('حداکثر طول پیام ۱۰۰۰ نویسه است.');
  const content = clean(rawText, 1000);

  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  const status = String(room.status || '').toLowerCase();
  const phase = String(room.currentphase || '').toLowerCase();

  if (['closed', 'finished'].includes(status) || ['closed', 'finished'].includes(phase)) {
    throw new Error('این اتاق بسته شده است.');
  }
  if (room.isPaused === true) throw new Error('بازی متوقف است.');
  if (!['lobby', 'discussion'].includes(phase)) {
    throw new Error('ارسال پیام عمومی فقط در لابی و مرحله بحث مجاز است.');
  }

  const { me, isHost } = await checkMembership(roomcode, userId);
  if (!isHost && !isAlive(me)) throw new Error('بازیکن حذف‌شده اجازه ارسال پیام ندارد.');
  if (me.isSilenced === true) throw new Error('بازیکن ساکت‌شده اجازه ارسال پیام ندارد.');

  const created = await createRow(CONFIG.messagesTable, {
    roomcode,
    userId,
    PlayerName: clean(me.PlayerName || 'بازیکن', 60),
    content,
    phase,
    messageType: 'chat',
    targetUserId: '',
    isRead: false
  });

  // مأموریت گفت‌وگو فقط با پیام واقعی در مرحله بحث پیشرفت می‌کند.
  if (phase === 'discussion' && !isHost) {
    try {
      await recordSpeechActivity(userId, roomcode);
    } catch (activityError) {
      console.warn('Speech mission activity could not be recorded:', activityError.message);
    }
  }

  return {
    success: true,
    message: 'پیام ارسال شد.',
    messageId: created.$id
  };
}

async function listChat(userId, roomcode) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  await checkMembership(roomcode, userId);

  const rows = await listRows(CONFIG.messagesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('messageType', 'chat')
  ]);

  return {
    success: true,
    messages: rows
      .sort((a, b) => String(a.$createdAt || '').localeCompare(String(b.$createdAt || '')))
      .slice(-100)
      .map(row => ({
        id: row.$id,
        userId: row.userId,
        PlayerName: clean(row.PlayerName || 'بازیکن', 60),
        content: clean(row.content, 1000),
        phase: row.phase || '',
        createdAt: row.$createdAt || ''
      }))
  };
}

// ------------------------------------------
// درخواست صحبت
// ------------------------------------------

async function requestSpeak(userId, roomcode, targetId) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  if (!isDiscussionPhase(room)) throw new Error('فقط در مرحله بحث می‌توان درخواست صحبت داد.');
  if (room.isPaused === true) throw new Error('بازی متوقف است.');

  const speakerId = room.currentSpeakerId || '';
  if (!speakerId) throw new Error('هنوز گوینده فعلی مشخص نشده است.');
  if (targetId !== speakerId) throw new Error('درخواست باید برای گوینده فعلی ارسال شود.');
  if (userId === speakerId) throw new Error('گوینده فعلی نیازی به درخواست نوبت ندارد.');

  const { players, me } = await checkMembership(roomcode, userId);
  const speaker = players.find(p => p.UserId === speakerId);

  if (!isAlive(me)) throw new Error('بازیکن حذف‌شده نمی‌تواند درخواست بدهد.');
  if (!speaker || !isAlive(speaker)) throw new Error('گوینده فعلی معتبر نیست.');

  const existing = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('senderId', userId),
    equalQuery('title', 'SPEAK_REQUEST'),
    equalQuery('status', 'pending')
  ]);

  if (existing.some(x => x.targetId === speakerId)) {
    throw new Error('درخواست شما قبلاً ارسال شده و هنوز در انتظار است.');
  }

  const request = await createRow(CONFIG.challengesTable, {
    roomcode,
    senderId: userId,
    targetId: speakerId,
    title: 'SPEAK_REQUEST',
    description: 'درخواست نوبت صحبت',
    status: 'pending'
  });

  return {
    success: true,
    message: 'درخواست نوبت صحبت برای گوینده ارسال شد.',
    requestId: request.$id
  };
}

async function respondSpeak(userId, roomcode, requestId, decision) {
  if (!requestId) throw new Error('شناسه درخواست ارسال نشده است.');
  if (!['accepted', 'rejected'].includes(decision)) {
    throw new Error('پاسخ درخواست معتبر نیست.');
  }

  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  if (!isDiscussionPhase(room)) throw new Error('مرحله بحث فعال نیست.');
  if (room.isPaused === true) throw new Error('بازی متوقف است.');

  const { players, me } = await checkMembership(roomcode, userId);

  if (!isAlive(me)) throw new Error('بازیکن حذف‌شده نمی‌تواند درخواست‌ها را مدیریت کند.');
  if (room.currentSpeakerId !== userId) {
    throw new Error('فقط گوینده فعلی می‌تواند درخواست‌ها را مدیریت کند.');
  }

  const requests = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('title', 'SPEAK_REQUEST'),
    equalQuery('status', 'pending')
  ]);

  const request = requests.find(x => x.$id === requestId);

  if (!request || request.targetId !== userId) {
    throw new Error('این درخواست برای نوبت فعلی شما نیست.');
  }

  const requester = players.find(p => p.UserId === request.senderId);
  if (!requester || !isAlive(requester)) {
    throw new Error('درخواست‌دهنده دیگر بازیکن فعال نیست.');
  }

  await updateRow(CONFIG.challengesTable, request.$id, {
    status: decision
  });

  if (decision === 'accepted') {
    await updateRow(CONFIG.roomsTable, room.$id, {
      currentSpeakerId: request.senderId
    });

    // درخواست‌های دیگر برای گوینده قبلی دیگر قابل انتخاب نیستند.
    for (const other of requests) {
      if (other.$id !== request.$id) {
        await updateRow(CONFIG.challengesTable, other.$id, {
          status: 'rejected'
        });
      }
    }
  }

  return {
    success: true,
    message: decision === 'accepted'
      ? 'درخواست پذیرفته شد؛ نوبت صحبت منتقل شد.'
      : 'درخواست رد شد.',
    currentSpeakerId: decision === 'accepted'
      ? request.senderId
      : userId
  };
}


async function setSpeaker(userId, roomcode, targetId) {
  throw new Error(
    'تعیین دستی گوینده غیرفعال است؛ فقط گوینده فعلی می‌تواند درخواست صحبت را انتخاب کند.'
  );
}


async function listSpeakRequests(userId, roomcode) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');

  const { players } = await checkMembership(roomcode, userId);

  const requests = room.currentSpeakerId
    ? await listRows(CONFIG.challengesTable, [
        equalQuery('roomcode', roomcode),
        equalQuery('title', 'SPEAK_REQUEST'),
        equalQuery('targetId', room.currentSpeakerId),
        equalQuery('status', 'pending')
      ])
    : [];

  return {
    success: true,
    currentSpeakerId: room.currentSpeakerId || '',
    requests: requests.map(item => ({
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
// رد همه درخواست‌ها و ادامه صحبت
// ------------------------------------------

async function skipSpeakRequests(userId, roomcode) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  if (!isDiscussionPhase(room)) throw new Error('مرحله بحث فعال نیست.');
  if (room.isPaused === true) throw new Error('بازی متوقف است.');

  await checkMembership(roomcode, userId);

  if (room.currentSpeakerId !== userId) {
    throw new Error('فقط گوینده فعلی می‌تواند درخواست‌ها را رد کند.');
  }

  const requests = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('title', 'SPEAK_REQUEST'),
    equalQuery('status', 'pending')
  ]);

  let count = 0;

  for (const item of requests) {
    if (item.targetId === userId) {
      await updateRow(CONFIG.challengesTable, item.$id, {
        status: 'rejected'
      });
      count++;
    }
  }

  return {
    success: true,
    message: count
      ? 'درخواست‌ها رد شدند؛ نوبت صحبت شما ادامه دارد.'
      : 'درخواست در انتظاری وجود نداشت.',
    currentSpeakerId: userId
  };
}

// ------------------------------------------
// واکنش به نوبت صحبت
// ------------------------------------------

async function reactToSpeech(userId, roomcode, reaction) {
  if (!['like', 'dislike'].includes(reaction)) {
    throw new Error('نوع واکنش معتبر نیست.');
  }

  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');
  if (!isDiscussionPhase(room)) throw new Error('واکنش فقط در مرحله بحث ممکن است.');
  if (room.isPaused === true) throw new Error('بازی متوقف است.');

  const { players, me } = await checkMembership(roomcode, userId);
  const speakerId = room.currentSpeakerId || '';

  if (!speakerId) throw new Error('گوینده فعلی مشخص نیست.');
  if (!isAlive(me)) throw new Error('بازیکن حذف‌شده نمی‌تواند واکنش بدهد.');
  if (userId === speakerId) throw new Error('نمی‌توانی به نوبت صحبت خودت واکنش بدهی.');

  const speaker = players.find(p => p.UserId === speakerId);
  if (!speaker || !isAlive(speaker)) {
    throw new Error('گوینده فعلی معتبر نیست.');
  }

  const phaseKey = 'speech_' + speakerId;

  const existing = await listRows(CONFIG.votesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('phase', phaseKey),
    equalQuery('voterId', userId)
  ]);

  const data = {
    roomcode,
    voterId: userId,
    targetId: speakerId,
    phase: phaseKey,
    voteType: reaction === 'like'
      ? 'speech_like'
      : 'speech_dislike'
  };

  if (existing.length) {
    await updateRow(CONFIG.votesTable, existing[0].$id, data);

    for (const duplicate of existing.slice(1)) {
      await deleteRow(CONFIG.votesTable, duplicate.$id);
    }
  } else {
    await createRow(CONFIG.votesTable, data);
  }

  return {
    success: true,
    message: reaction === 'like'
      ? 'لایک شما ثبت شد.'
      : 'دیس‌لایک شما ثبت شد.'
  };
}

// ------------------------------------------
// نمایش تعداد واکنش‌های گوینده
// ------------------------------------------

async function listSpeechReactions(userId, roomcode) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');

  await checkMembership(roomcode, userId);

  const speakerId = room.currentSpeakerId || '';

  if (!speakerId) {
    return {
      success: true,
      speakerId: '',
      likes: 0,
      dislikes: 0,
      myReaction: ''
    };
  }

  const phaseKey = 'speech_' + speakerId;

  const votes = await listRows(CONFIG.votesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('phase', phaseKey)
  ]);

  const mine = votes.find(v => v.voterId === userId);

  return {
    success: true,
    speakerId,
    likes: votes.filter(v => v.voteType === 'speech_like').length,
    dislikes: votes.filter(v => v.voteType === 'speech_dislike').length,
    myReaction: mine?.voteType === 'speech_like'
      ? 'like'
      : mine?.voteType === 'speech_dislike'
        ? 'dislike'
        : ''
  };
}
// ------------------------------------------
// رأی‌گیری اولیه
// ------------------------------------------

async function submitVote(userId, roomcode, targetId) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');

  if (String(room.currentphase || '').toLowerCase() !== 'voting') {
    throw new Error('اکنون زمان رأی‌گیری اولیه نیست.');
  }

  if (room.status !== 'active') throw new Error('بازی فعال نیست.');
  if (room.isPaused === true) throw new Error('بازی متوقف شده است.');
  if (!targetId) throw new Error('بازیکن هدف را انتخاب کن.');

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

  const existing = await listRows(CONFIG.votesTable, [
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

  if (existing.length) {
    await updateRow(CONFIG.votesTable, existing[0].$id, voteData);

    for (const duplicate of existing.slice(1)) {
      await deleteRow(CONFIG.votesTable, duplicate.$id);
    }
  } else {
    await createRow(CONFIG.votesTable, voteData);
  }

  return { success: true, message: 'رأی شما ثبت شد.' };
}

// ------------------------------------------
// رأی خروج نهایی بعد از دفاعیه
// ------------------------------------------

async function submitFinalVote(userId, roomcode) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');

  if (String(room.currentphase || '').toLowerCase() !== 'finalvoting') {
    throw new Error('اکنون زمان رأی خروج نهایی نیست.');
  }

  if (room.status !== 'active') throw new Error('بازی فعال نیست.');
  if (room.isPaused === true) throw new Error('بازی متوقف شده است.');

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

  const marker = defenseRows.find(v =>
    v.voterId === 'SYSTEM_DEFENSE' &&
    v.voteType === 'defense_target'
  );

  if (!marker) throw new Error('نامزد دفاعیه پیدا نشد.');

  const candidate = players.find(p => p.UserId === marker.targetId);

  if (!candidate || !isAlive(candidate)) {
    throw new Error('نامزد خروج معتبر نیست.');
  }

  const existing = await listRows(CONFIG.votesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('voterId', userId),
    equalQuery('phase', 'finalVoting')
  ]);

  if (existing.length) {
    throw new Error('شما قبلاً رأی داده‌اید.');
  }

  await createRow(CONFIG.votesTable, {
    roomcode,
    voterId: userId,
    targetId: marker.targetId,
    phase: 'finalVoting',
    voteType: 'final_elimination'
  });

  return { success: true, message: 'رأی خروج شما ثبت شد.' };
}

// ------------------------------------------
// نمایش عمومی رأی‌ها برای همه بازیکنان
// ------------------------------------------

async function listVotes(userId, roomcode) {
  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');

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
// چالش بازیکنان
// ------------------------------------------

async function createChallenge(
  userId, roomcode, targetId, title, description
) {
  const room = await getRoom(roomcode);

  if (!room) throw new Error('اتاق پیدا نشد.');
  if (!isDiscussionPhase(room)) {
    throw new Error('چالش فقط در مرحله بحث امکان‌پذیر است.');
  }
  if (room.isPaused === true) {
    throw new Error('بازی متوقف است.');
  }

  const { players, me } = await checkMembership(roomcode, userId);

  if (!isAlive(me)) {
    throw new Error('بازیکن حذف‌شده نمی‌تواند چالش بدهد.');
  }

  if (room.currentSpeakerId !== userId) {
    throw new Error('فقط گوینده فعلی اجازه ارسال چالش دارد.');
  }

  if (isRoomModerator(room, me)) {
    throw new Error('گرداننده اجازه ارسال چالش ندارد.');
  }

  if (!targetId || targetId === userId) {
    throw new Error('بازیکن هدف معتبر نیست.');
  }

  const target = players.find(p => p.UserId === targetId);

  if (!target || !isAlive(target)) {
    throw new Error('بازیکن هدف معتبر نیست.');
  }

  const safeTitle = clean(title, 100);
  const safeDescription = clean(description, 500);

  if (!safeTitle) throw new Error('عنوان چالش را وارد کن.');
  if (!safeDescription) throw new Error('متن چالش را وارد کن.');

  const pending = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('senderId', userId),
    equalQuery('targetId', targetId),
    equalQuery('title', safeTitle),
    equalQuery('status', 'pending')
  ]);

  if (pending.length) {
    throw new Error('برای این بازیکن قبلاً چالش در انتظار داری.');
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
    message: 'چالش با موفقیت ارسال شد.',
    challengeId: challenge.$id
  };
}

async function listChallenges(userId, roomcode) {
  const { players } = await checkMembership(roomcode, userId);

  const challenges = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode)
  ]);

  const visible = challenges.filter(c =>
    c.title !== 'SPEAK_REQUEST' &&
    (c.senderId === userId || c.targetId === userId)
  );

  return {
    success: true,
    challenges: visible.map(c => ({
      id: c.$id,
      senderId: c.senderId,
      targetId: c.targetId,
      senderName: getPlayerName(players, c.senderId),
      targetName: getPlayerName(players, c.targetId),
      title: c.title,
      description: c.description,
      status: c.status,
      createdAt: c.$createdAt
    }))
  };
}

async function respondChallenge(
  userId, roomcode, challengeId, decision
) {
  if (!['accepted', 'rejected'].includes(decision)) {
    throw new Error('پاسخ چالش معتبر نیست.');
  }

  const room = await getRoom(roomcode);

  if (!room) throw new Error('اتاق پیدا نشد.');
  if (!isDiscussionPhase(room)) {
    throw new Error('پاسخ چالش فقط در مرحله بحث امکان‌پذیر است.');
  }
  if (room.isPaused === true) {
    throw new Error('بازی متوقف است.');
  }

  await checkMembership(roomcode, userId);

  const challenges = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', roomcode)
  ]);

  const challenge = challenges.find(c => c.$id === challengeId);

  if (!challenge || challenge.title === 'SPEAK_REQUEST') {
    throw new Error('چالش پیدا نشد.');
  }

  if (challenge.targetId !== userId) {
    throw new Error('فقط بازیکن دریافت‌کننده می‌تواند پاسخ بدهد.');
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
      : 'چالش رد شد.',
    status: decision
  };
}


// ------------------------------------------
// خروج از اتاق
// ------------------------------------------


async function updateRoomForLeave(roomId, changes) {
  // currentSpeakerId در جدول rooms تعریف شده است؛
  // خطاهای واقعی به‌جای پنهان‌شدن به فراخواننده برگردانده می‌شوند.
  return updateRow(CONFIG.roomsTable, roomId, changes);
}

async function leaveRoom(userId, roomcode) {
  roomcode = clean(roomcode, 100);

  if (!userId || !roomcode) {
    throw new Error('اطلاعات خروج از اتاق کامل نیست.');
  }

  const room = await getRoom(roomcode);
  if (!room) {
    throw new Error('اتاق پیدا نشد.');
  }

  const players = await getPlayers(roomcode);
  const me = players.find(player => player.UserId === userId);
  const isHost = room.hostId === userId;

  if (!me && !isHost) {
    throw new Error('شما عضو این اتاق نیستید.');
  }

  // میزبان حتی اگر رکورد بازیکنش ناقص/حذف شده باشد می‌تواند اتاق را ببندد؛
  // مالکیت هرگز به بازیکن دیگری منتقل نمی‌شود.
  if (isHost) {
    // میزبان فقط یک‌بار وضعیت اتاق را می‌بندد؛ hostId حفظ می‌شود تا
    // مالک قبلی مشخص بماند و هیچ انتقال مالکیتی رخ ندهد.
    if (String(room.status || '').toLowerCase() !== 'closed' ||
        String(room.currentphase || '').toLowerCase() !== 'closed') {
      await updateRoomForLeave(room.$id, {
        assistantModeratorId: '',
        currentSpeakerId: '',
        status: 'closed',
        currentphase: 'closed',
        isPaused: true
      });
    }

    // ابتدا اتاق بسته می‌شود؛ سپس پاک‌سازی اعضا مستقل انجام می‌شود.
    const results = await Promise.allSettled(
      players.map(player => deleteRow(CONFIG.playersTable, player.$id))
    );

    const failedDeletes = results.filter(
      result => result.status === 'rejected'
    ).length;

    return {
      success: true,
      roomClosed: true,
      cleanupPending: failedDeletes > 0,
      failedDeletes,
      message: failedDeletes
        ? 'اتاق بسته شد؛ پاک‌سازی بعضی بازیکنان کامل نشد.'
        : 'میزبان خارج شد و اتاق بسته شد.'
    };
  }

  // خروج بازیکن عادی؛ میزبان و وضعیت اتاق دست‌نخورده می‌ماند.
  const roomChanges = {};

  if (room.assistantModeratorId === userId) {
    roomChanges.assistantModeratorId = '';
  }

  if (room.currentSpeakerId === userId) {
    roomChanges.currentSpeakerId = '';
  }

  if (Object.keys(roomChanges).length) {
    await updateRoomForLeave(room.$id, roomChanges);
  }

  await deleteRow(CONFIG.playersTable, me.$id);

  return {
    success: true,
    roomClosed: false,
    message: 'با موفقیت از اتاق خارج شدی.'
  };
}


// ------------------------------------------
// اتصال صوتی LiveKit
// ------------------------------------------

async function getVoiceToken(userId, roomcode) {
  const livekitUrl = process.env.LIVEKIT_URL;
  const livekitKey = process.env.LIVEKIT_API_KEY;
  const livekitSecret = process.env.LIVEKIT_API_SECRET;

  if (!livekitUrl || !livekitKey || !livekitSecret) {
    throw new Error(
      'تنظیمات LiveKit کامل نیست. سه متغیر LIVEKIT_URL، LIVEKIT_API_KEY و LIVEKIT_API_SECRET را بررسی کن.'
    );
  }

  const room = await getRoom(roomcode);
  if (!room) throw new Error('اتاق پیدا نشد.');

  const phase = String(room.currentphase || '').toLowerCase();
  const isLobby = phase === 'lobby';
  const isDiscussion = phase === 'discussion';

  if (!isLobby && !isDiscussion) {
    throw new Error('ارتباط صوتی فقط در لابی و مرحله بحث فعال است.');
  }

  if (room.isPaused === true) throw new Error('بازی متوقف است.');

  if (isLobby && room.status !== 'waiting') {
    throw new Error('وضعیت اتاق برای ارتباط صوتی در لابی معتبر نیست.');
  }

  if (isDiscussion && room.status !== 'active') {
    throw new Error('بازی فعال نیست.');
  }

  const { me, isHost } = await checkMembership(roomcode, userId);

  if (!isHost && !isAlive(me)) {
    throw new Error('بازیکن حذف‌شده اجازه دسترسی صوتی ندارد.');
  }

  const isSpeaker = room.currentSpeakerId === userId;
  const canSpeak = isLobby || isSpeaker;

  const voiceRoom =
    'mafia-' + roomcode.replace(/[^a-zA-Z0-9_-]/g, '');

  const token = new AccessToken(livekitKey, livekitSecret, {
    identity: userId,
    name: clean(me.PlayerName || 'بازیکن', 80),
    ttl: '5m'
  });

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
// اجرای عملیات
// ------------------------------------------

// ------------------------------------------
// MAFIA MAN - ADMIN PANEL FUNCTIONS
// ------------------------------------------

const ADMIN_SYSTEM_ROOM = 'MAFIA_MAN_SYSTEM';
const ADMIN_MODERATOR_MARKER = 'OFFICIAL_MODERATOR';

function getOwnerId() {
  return String(process.env.OWNER_USER_ID || '').trim();
}

function requireOwner(userId) {
  const ownerId = getOwnerId();

  if (!ownerId) {
    throw new Error('شناسه مدیر اصلی در تنظیمات تابع ثبت نشده است.');
  }

  if (userId !== ownerId) {
    throw new Error('فقط مدیر اصلی اجازه انجام این عملیات را دارد.');
  }
}

async function getOfficialModerators() {
  const rows = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', ADMIN_SYSTEM_ROOM),
    equalQuery('title', ADMIN_MODERATOR_MARKER),
    equalQuery('status', 'active')
  ]);

  return rows.map(row => ({
    id: row.$id,
    userId: row.targetId,
    name: row.description || row.targetId,
    createdAt: row.$createdAt
  }));
}

async function isOfficialModerator(userId) {
  const ownerId = getOwnerId();
  if (!ownerId) throw new Error('تنظیم OWNER_USER_ID در محیط تابع انجام نشده است.');
  if (userId === ownerId) return { success:true, authorized:true, isOwner:true, isModerator:true };
  const moderators = await getOfficialModerators();
  const authorized = moderators.some(item => item.userId === userId);
  return { success:true, authorized, isOwner:false, isModerator:authorized };
}

async function createProfessionalRoom(userId, body) {
  const access = await isOfficialModerator(userId);
  if (!access.authorized) throw new Error('فقط گردانندگان رسمی و مدیر اصلی اجازه ساخت اتاق در لابی حرفه‌ای را دارند.');

  const profileResult = await getMyProfile(userId);
  if (Number(profileResult.profile?.level || 1) < 3) {
    throw new Error('برای ساخت اتاق حرفه‌ای باید حداقل به سطح ۳ رسیده باشی.');
  }

  const scenario = clean(body.scenario || 'classic', 30).toLowerCase();
  const maxplayers = 12;
  const supportedScenarios = [
    'classic', 'commando', 'negotiation', 'shadow_family',
    'blood_contract', 'blackout', 'double_agent', 'jack', 'nostradamus'
  ];
  if (!supportedScenarios.includes(scenario)) throw new Error('سناریوی انتخاب‌شده معتبر نیست.');
  if (Number(body.maxplayers) !== 12) throw new Error('ظرفیت اتاق به‌صورت خودکار بر اساس سناریو تعیین می‌شود.');
  const phaseDuration = 60;

  const input = body.roomSettings && typeof body.roomSettings === 'object' ? body.roomSettings : {};
  const privacy = ['public', 'private', 'invite'].includes(input.privacy) ? input.privacy : 'public';
  // زمان‌بندی مراحل فقط توسط موتور بازی مدیریت می‌شود.
  const fixedTimings = { night: 60, day: 60, vote: 60, defense: 60 };
  const settings = {
    title: clean(input.title, 40),
    privacy,
    password: privacy === 'private' ? clean(input.password, 80) : '',
    allowSpectators: true,
    minimumPlayerLevel: Math.max(3, Math.min(100, Number(input.minimumPlayerLevel) || 3)),
    language: 'fa', // رابط کاربری فعلاً فارسی است؛ زبان انگلیسی تا تکمیل ترجمه غیرفعال می‌ماند.
    timings: fixedTimings,
    enableMusic: input.enableMusic === true,
    lobbyMode: 'professional'
  };
  if (privacy === 'private' && settings.password.length < 4) throw new Error('برای اتاق خصوصی، رمز حداقل ۴ کاراکتری لازم است.');
  if (privacy === 'private') {
    Object.assign(settings, createRoomPasswordRecord(settings.password));
    delete settings.password;
  } else {
    delete settings.password;
  }

  const prefix = privacy === 'private' ? 'R-' : privacy === 'invite' ? 'I-' : 'P-';
  const roomcode = prefix + makeId().slice(0, 6).toUpperCase();
  const created = await createRow(CONFIG.roomsTable, {
    roomcode, hostId: userId, status: 'waiting', maxplayers,
    currentphase: 'lobby', scenario, assistantModeratorId: '',
    isPaused: false, phaseDuration, phaseStartedAt: new Date().toISOString(),
    currentSpeakerId: '', winner: ''
  });
  try {
    await createRow(CONFIG.messagesTable, {
      roomcode, userId, PlayerName: settings.title || 'گرداننده رسمی',
      content: JSON.stringify(settings), phase: 'lobby',
      messageType: 'room_settings', targetUserId: '', isRead: false
    });
  } catch (error) {
    try { await deleteRow(CONFIG.roomsTable, created.$id); } catch (cleanupError) {
      console.error('Professional room cleanup failed:', cleanupError);
    }
    throw new Error('ذخیره تنظیمات اتاق ناموفق بود؛ ساخت اتاق لغو شد.');
  }
  return { success: true, roomId: created.$id, roomcode };
}


async function createFriendlyRoom(userId, body) {
  if (!userId) throw new Error('ابتدا وارد حساب کاربری شو.');

  const scenario = clean(body.scenario || 'classic', 30).toLowerCase();
  const maxplayers = 12;
  const supportedScenarios = [
    'classic', 'commando', 'negotiation', 'shadow_family',
    'blood_contract', 'blackout', 'double_agent', 'jack', 'nostradamus'
  ];
  if (!supportedScenarios.includes(scenario)) throw new Error('سناریوی انتخاب‌شده معتبر نیست.');
  if (Number(body.maxplayers) !== 12) throw new Error('ظرفیت اتاق به‌صورت خودکار بر اساس سناریو تعیین می‌شود.');

  const phaseDuration = 60;

  const input = body.roomSettings && typeof body.roomSettings === 'object' ? body.roomSettings : {};
  const privacy = ['public', 'private', 'invite'].includes(input.privacy) ? input.privacy : 'public';
  // زمان‌بندی مراحل فقط توسط موتور بازی مدیریت می‌شود.
  const fixedTimings = { night: 60, day: 60, vote: 60, defense: 60 };
  const settings = {
    title: clean(input.title, 40),
    privacy,
    password: privacy === 'private' ? clean(input.password, 80) : '',
    allowSpectators: true,
    minimumPlayerLevel: Math.max(1, Math.min(100, Number(input.minimumPlayerLevel) || 1)),
    language: 'fa', // رابط کاربری فعلاً فارسی است؛ زبان انگلیسی تا تکمیل ترجمه غیرفعال می‌ماند.
    timings: fixedTimings,
    enableMusic: input.enableMusic === true,
    lobbyMode: 'friendly'
  };

  if (privacy === 'private' && settings.password.length < 4) {
    throw new Error('برای اتاق خصوصی، رمز حداقل ۴ کاراکتری لازم است.');
  }
  if (privacy === 'private') {
    Object.assign(settings, createRoomPasswordRecord(settings.password));
    delete settings.password;
  } else {
    delete settings.password;
  }

  const prefix = privacy === 'private' ? 'R-' : privacy === 'invite' ? 'I-' : 'F-';
  const roomcode = prefix + makeId().slice(0, 6).toUpperCase();
  const created = await createRow(CONFIG.roomsTable, {
    roomcode,
    hostId: userId,
    status: 'waiting',
    maxplayers,
    currentphase: 'lobby',
    scenario,
    assistantModeratorId: '',
    isPaused: false,
    phaseDuration,
    phaseStartedAt: new Date().toISOString(),
    currentSpeakerId: '',
    winner: ''
  });

  try {
    await createRow(CONFIG.messagesTable, {
      roomcode,
      userId,
      PlayerName: settings.title || 'گرداننده اتاق',
      content: JSON.stringify(settings),
      phase: 'lobby',
      messageType: 'room_settings',
      targetUserId: '',
      isRead: false
    });
  } catch (error) {
    try {
      await deleteRow(CONFIG.roomsTable, created.$id);
    } catch (cleanupError) {
      console.error('Friendly room cleanup failed:', cleanupError);
    }
    throw new Error('اتاق ساخته نشد؛ ذخیره تنظیمات اتاق ناموفق بود: ' + clean(error?.message || error, 300));
  }

  return { success: true, roomId: created.$id, roomcode };
}

// پاک‌سازی امن اتاقی که ساخته شده اما میزبان وارد آن نشده است.
async function discardUnjoinedRoom(userId, roomcode) {
  const code = clean(roomcode, 20).toUpperCase();
  if (!userId || !code) throw new Error('اطلاعات پاک‌سازی اتاق کامل نیست.');

  const room = await getRoom(code);
  if (!room) return { success: true, deleted: false, alreadyMissing: true };

  if (room.hostId !== userId) {
    throw new Error('فقط میزبان همان اتاق اجازه پاک‌سازی آن را دارد.');
  }

  const status = String(room.status || '').toLowerCase();
  const phase = String(room.currentphase || '').toLowerCase();
  if (status !== 'waiting' || phase !== 'lobby') {
    throw new Error('فقط اتاق انتظارِ شروع‌نشده قابل پاک‌سازی است.');
  }

  const players = await getPlayers(code);
  if (players.length > 1 ||
      (players.length === 1 && players[0].UserId !== userId)) {
    throw new Error('بازیکن دیگری وارد اتاق شده است؛ برای جلوگیری از حذف اطلاعات، اتاق پاک نمی‌شود.');
  }
  // اگر تنها رکورد باقی‌مانده متعلق به میزبان سازنده باشد، ورود ناموفق
  // قابل جبران است و می‌توان اتاق خالی را بدون باقی‌گذاشتن عضویت حذف کرد.
  if (players.length === 1) {
    await deleteRow(CONFIG.playersTable, players[0].$id);
  }

  const settingsRows = await listRows(CONFIG.messagesTable, [
    equalQuery('roomcode', code),
    equalQuery('messageType', 'room_settings')
  ]);

  // حذف رکورد اتاق؛ رکورد تنظیمات نیز مستقل و بدون دست‌زدن به پیام‌های دیگر حذف می‌شود.
  await deleteRow(CONFIG.roomsTable, room.$id);
  await Promise.allSettled(settingsRows.map(row => deleteRow(CONFIG.messagesTable, row.$id)));

  return { success: true, deleted: true, roomcode: code };
}

// انجمن عمومی بازی؛ از جدول پیام‌های موجود استفاده می‌کند و به جدول تازه نیاز ندارد.
const PUBLIC_FORUM_ROOM = 'PUBLIC_FORUM';

async function listForumPosts(userId) {
  if (!userId) throw new Error('ابتدا وارد حساب کاربری شو.');
  const rows = await listRows(CONFIG.messagesTable, [
    equalQuery('roomcode', PUBLIC_FORUM_ROOM),
    equalQuery('messageType', 'forum_post')
  ]);
  return {
    success: true,
    posts: rows
      .sort((a, b) => (Date.parse(b.$createdAt || '') || 0) - (Date.parse(a.$createdAt || '') || 0))
      .slice(0, 100)
      .map(row => ({
        id: row.$id,
        userId: row.userId,
        playerName: row.PlayerName || 'بازیکن',
        content: row.content || '',
        createdAt: row.$createdAt || ''
      }))
  };
}

async function createForumPost(userId, content) {
  if (!userId) throw new Error('ابتدا وارد حساب کاربری شو.');
  const cleanContent = clean(content, 800);
  if (cleanContent.length < 2) throw new Error('متن پیام باید حداقل دو نویسه داشته باشد.');

  const recent = await listRows(CONFIG.messagesTable, [
    equalQuery('roomcode', PUBLIC_FORUM_ROOM),
    equalQuery('messageType', 'forum_post'),
    equalQuery('userId', userId)
  ]);
  const now = Date.now();
  const recentPosts = recent.filter(row => {
    const created = Date.parse(row.$createdAt || '');
    return Number.isFinite(created) && now - created < 10 * 60 * 1000;
  });
  if (recentPosts.length >= 5) {
    throw new Error('برای جلوگیری از ارسال پشت‌سرهم، کمی بعد دوباره پیام بفرست.');
  }

  const profileResult = await getMyProfile(userId);
  const profile = profileResult.profile || {};
  const playerName = clean(
    profile.username ||
    [profile.firstName, profile.lastName].filter(Boolean).join(' ') ||
    'بازیکن',
    80
  );

  const created = await createRow(CONFIG.messagesTable, {
    roomcode: PUBLIC_FORUM_ROOM,
    userId,
    PlayerName: playerName,
    content: cleanContent,
    phase: 'community',
    messageType: 'forum_post',
    targetUserId: '',
    isRead: false
  });

  return {
    success: true,
    message: 'پیام در انجمن منتشر شد.',
    post: {
      id: created.$id,
      userId,
      playerName,
      content: cleanContent,
      createdAt: created.$createdAt || new Date().toISOString()
    }
  };
}

async function adminDashboard(userId) {
  const ownerId = getOwnerId();

  if (!ownerId) {
    throw new Error('تنظیم OWNER_USER_ID در محیط تابع انجام نشده است.');
  }

  const moderators = await getOfficialModerators();
  const isOwner = userId === ownerId;
  if (!isOwner) {
    throw new Error('فقط مدیر اصلی اجازه ورود به پنل مدیریت را دارد.');
  }

  const [rooms, players] = await Promise.all([
    listRows(CONFIG.roomsTable),
    listRows(CONFIG.playersTable)
  ]);

  const professionalRooms = rooms.filter(room =>
    room.lobbyType === 'professional' ||
    room.roomType === 'professional' ||
    room.mode === 'professional'
  );

  return {
    success: true,
    authorized: true,
    isOwner,
    isModerator: isOwner,
    moderators: isOwner ? moderators : [],
    stats: {
      moderatorCount: moderators.length,
      professionalRooms: professionalRooms.length,
      playerCount: players.length,
      totalRooms: rooms.length
    }
  };
}

async function adminGrantModerator(userId, targetUserId) {
  requireOwner(userId);

  const target = clean(targetUserId, 100);

  if (!target) {
    throw new Error('شناسه کاربر وارد نشده است.');
  }

  if (target === getOwnerId()) {
    throw new Error('مدیر اصلی از قبل دسترسی کامل دارد.');
  }

  const moderators = await getOfficialModerators();

  if (moderators.some(item => item.userId === target)) {
    throw new Error('این کاربر از قبل گرداننده رسمی است.');
  }

  await createRow(CONFIG.challengesTable, {
    roomcode: ADMIN_SYSTEM_ROOM,
    senderId: userId,
    targetId: target,
    title: ADMIN_MODERATOR_MARKER,
    description: target,
    status: 'active'
  });

  return {
    success: true,
    message: 'دسترسی گرداننده رسمی با موفقیت ثبت شد.'
  };
}

async function adminRevokeModerator(userId, targetUserId) {
  requireOwner(userId);

  const target = clean(targetUserId, 100);

  if (!target) {
    throw new Error('شناسه کاربر وارد نشده است.');
  }

  const moderators = await listRows(CONFIG.challengesTable, [
    equalQuery('roomcode', ADMIN_SYSTEM_ROOM),
    equalQuery('title', ADMIN_MODERATOR_MARKER),
    equalQuery('status', 'active')
  ]);

  const matches = moderators.filter(item =>
    item.targetId === target
  );

  if (!matches.length) {
    throw new Error('گرداننده رسمی موردنظر پیدا نشد.');
  }

  for (const item of matches) {
    await updateRow(CONFIG.challengesTable, item.$id, {
      status: 'revoked'
    });
  }

  return {
    success: true,
    message: 'دسترسی گرداننده رسمی لغو شد.'
  };
}

// ===============================
// MAFIA MAN STORE - WALLET
// ===============================


async function getWallet(userId) {
  userId = clean(userId, 100);

  if (!userId) {
    throw new Error('شناسه کاربر معتبر نیست.');
  }

  // ابتدا کیف پول موجود را جست‌وجو می‌کنیم
  const rows = await listRows(CONFIG.walletsTable, [
    equalQuery('userId', userId)
  ]);

  if (rows.length > 0) {
    return rows[0];
  }

  const now = new Date().toISOString();

  try {
    // هدیه شروع: ۱۰۰۰ سکه
    return await createRow(CONFIG.walletsTable, {
      userId,
      balance: 1000,
      createdAt: now,
      updatedAt: now
    });
  } catch (error) {
    // ممکن است درخواست دیگری هم‌زمان کیف پول را ساخته باشد
    const retryRows = await listRows(CONFIG.walletsTable, [
      equalQuery('userId', userId)
    ]);

    if (retryRows.length > 0) {
      return retryRows[0];
    }

    throw error;
  }
}


async function getStoreItems() {
  const rows = await listRows(CONFIG.itemsTable, [
    equalQuery('isActive', true)
  ]);

  return rows.sort((a, b) =>
    Number(a.sortOrder || 0) - Number(b.sortOrder || 0)
  );
}

async function getInventory(userId) {
  return await listRows(CONFIG.inventoryTable, [
    equalQuery('userId', userId)
  ]);
}

async function getStoreTransactions(userId) {
  return await listRows(CONFIG.transactionsTable, [
    equalQuery('userId', userId)
  ]);
}

async function getStoreData(userId) {
  const wallet = await getWallet(userId);
  const items = await getStoreItems();
  const inventory = await getInventory(userId);

  return {
    success: true,
    wallet: {
      balance: Number(wallet.balance || 0)
    },
    items,
    inventory
  };
}

// ===============================
// MAFIA MAN STORE - BUY ITEM
// ===============================



async function buyStoreItem(userId, itemId, quantity = 1) {
  let transactionId = null;

  try {
    quantity = Number(quantity);

    if (!userId || !itemId || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new Error('اطلاعات خرید معتبر نیست.');
    }

    const items = await listRows(
      CONFIG.itemsTable,
      [equalQuery('$id', itemId)]
    );

    const item = items[0];

    if (!item || item.isActive !== true) {
      throw new Error('این کالا در فروشگاه فعال نیست.');
    }

    const price = Number(item.price || 0);
    const stock = Number(item.stock || 0);
    const total = price * quantity;

    if (!Number.isSafeInteger(price) || price < 0 || !Number.isSafeInteger(total)) {
      throw new Error('قیمت کالا معتبر نیست.');
    }

    if (!Number.isInteger(stock) || stock < quantity) {
      throw new Error('موجودی کالا کافی نیست.');
    }

    const wallet = await getWallet(userId);
    const balanceBefore = Number(wallet.balance || 0);

    if (balanceBefore < total) {
      throw new Error('موجودی سکه شما کافی نیست.');
    }

    const inventoryRows = await listRows(
      CONFIG.inventoryTable,
      [
        equalQuery('userId', userId),
        equalQuery('itemId', itemId)
      ]
    );

    const inventory = inventoryRows[0];
    const now = new Date().toISOString();

    transactionId = (await createStoreTransaction()).$id;

    const operations = [
      {
        action: 'decrement',
        databaseId: CONFIG.databaseId,
        tableId: CONFIG.walletsTable,
        rowId: wallet.$id,
        data: {
          column: 'balance',
          value: total,
          min: 0
        }
      },
      {
        action: 'decrement',
        databaseId: CONFIG.databaseId,
        tableId: CONFIG.itemsTable,
        rowId: item.$id,
        data: {
          column: 'stock',
          value: quantity,
          min: 0
        }
      }
    ];

    if (inventory) {
      operations.push({
        action: 'increment',
        databaseId: CONFIG.databaseId,
        tableId: CONFIG.inventoryTable,
        rowId: inventory.$id,
        data: {
          column: 'quantity',
          value: quantity,
          min: 0
        }
      });
    } else {
      operations.push({
        action: 'create',
        databaseId: CONFIG.databaseId,
        tableId: CONFIG.inventoryTable,
        rowId: randomUUID(),
        data: {
          userId,
          itemId,
          quantity,
          isEquipped: false,
          acquiredAt: now,
          updatedAt: now
        }
      });
    }

    operations.push({
      action: 'create',
      databaseId: CONFIG.databaseId,
      tableId: CONFIG.transactionsTable,
      rowId: randomUUID(),
      data: {
        userId,
        transactionType: 'purchase',
        amount: total,
        balanceBefore,
        balanceAfter: balanceBefore - total,
        itemId,
        itemName: String(item.name || ''),
        quantity,
        targetUserId: '',
        targetUserName: '',
        description: `خرید ${quantity} عدد ${item.name}`,
        referenceId: transactionId,
        status: 'completed'
      }
    });

    await stageStoreOperations(transactionId, operations);
    await finishStoreTransaction(transactionId, true);

    return {
      success: true,
      message: 'خرید با موفقیت انجام شد.',
      itemName: item.name,
      quantity,
      total,
      balance: balanceBefore - total
    };

  } catch (error) {
    if (transactionId) {
      try {
        await finishStoreTransaction(transactionId, false);
      } catch (_) {}
    }

    throw error;
  }
}



// ===============================
// MAFIA MAN STORE - EQUIP ITEM
// ===============================

async function equipStoreItem(userId, itemId) {
  itemId = clean(itemId, 100);

  const rows = await listRows(CONFIG.inventoryTable, [
    equalQuery('userId', userId),
    equalQuery('itemId', itemId)
  ]);

  const inventory = rows[0];

  if (!inventory || Number(inventory.quantity || 0) < 1) {
    throw new Error('این کالا در وسایل شما وجود ندارد.');
  }

  const now = new Date().toISOString();

  await updateRow(CONFIG.inventoryTable, inventory.$id, {
    isEquipped: true,
    updatedAt: now
  });

  return {
    success: true,
    message: 'کالا با موفقیت فعال شد.'
  };
}




// ===============================
// MAFIA MAN STORE - GIFT ITEM
// نسخه تراکنشی و ایمن
// ===============================

async function giftStoreItem(userId, targetUserId, itemId, quantity = 1) {
  let transactionId = null;

  try {
    targetUserId = clean(targetUserId, 100);
    itemId = clean(itemId, 100);
    quantity = Number(quantity);

    if (!userId || !targetUserId || !itemId) {
      throw new Error('اطلاعات هدیه کامل نیست.');
    }

    if (targetUserId === userId) {
      throw new Error('نمی‌توانی به خودت هدیه بدهی.');
    }

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new Error('تعداد هدیه معتبر نیست.');
    }

    // بررسی دریافت‌کننده
    const targetRows = await listRows(CONFIG.playersTable, [
      equalQuery('UserId', targetUserId)
    ]);

    if (!targetRows.length) {
      throw new Error('بازیکن دریافت‌کننده پیدا نشد.');
    }

    const targetPlayer = targetRows[0];

    // بررسی کالای فرستنده
    const senderRows = await listRows(CONFIG.inventoryTable, [
      equalQuery('userId', userId),
      equalQuery('itemId', itemId)
    ]);

    const senderInventory = senderRows[0];

    if (
      !senderInventory ||
      Number(senderInventory.quantity || 0) < quantity
    ) {
      throw new Error('تعداد این کالا در وسایل شما کافی نیست.');
    }

    // دریافت نام کالا برای تاریخچه
    const itemRows = await listRows(CONFIG.itemsTable, [
      equalQuery('$id', itemId)
    ]);

    const item = itemRows[0];

    if (!item) {
      throw new Error('اطلاعات کالا پیدا نشد.');
    }

    // بررسی موجودی گیرنده
    const receiverRows = await listRows(CONFIG.inventoryTable, [
      equalQuery('userId', targetUserId),
      equalQuery('itemId', itemId)
    ]);

    const receiverInventory = receiverRows[0];
    const now = new Date().toISOString();
    const remaining =
      Number(senderInventory.quantity) - quantity;

    // ایجاد تراکنش
    transactionId = (await createStoreTransaction()).$id;

    const operations = [];

    // کم‌کردن موجودی فرستنده
    if (remaining === 0) {
      operations.push({
        action: 'delete',
        databaseId: CONFIG.databaseId,
        tableId: CONFIG.inventoryTable,
        rowId: senderInventory.$id
      });
    } else {
      operations.push({
        action: 'update',
        databaseId: CONFIG.databaseId,
        tableId: CONFIG.inventoryTable,
        rowId: senderInventory.$id,
        data: {
          quantity: remaining,
          updatedAt: now
        }
      });
    }

    // اضافه‌کردن موجودی گیرنده
    if (receiverInventory) {
      operations.push({
        action: 'increment',
        databaseId: CONFIG.databaseId,
        tableId: CONFIG.inventoryTable,
        rowId: receiverInventory.$id,
        data: {
          column: 'quantity',
          value: quantity,
          min: 0
        }
      });
    } else {
      operations.push({
        action: 'create',
        databaseId: CONFIG.databaseId,
        tableId: CONFIG.inventoryTable,
        rowId: randomUUID(),
        data: {
          userId: targetUserId,
          itemId,
          quantity,
          isEquipped: false,
          acquiredAt: now,
          updatedAt: now
        }
      });
    }

    // ثبت سابقه هدیه در همان تراکنش
    operations.push({
      action: 'create',
      databaseId: CONFIG.databaseId,
      tableId: CONFIG.transactionsTable,
      rowId: randomUUID(),
      data: {
        userId,
        transactionType: 'gift',
        amount: 0,
        balanceBefore: 0,
        balanceAfter: 0,
        itemId,
        itemName: String(item.name || ''),
        quantity,
        targetUserId,
        targetUserName: String(
          targetPlayer.PlayerName || 'بازیکن'
        ),
        description:
          `ارسال ${quantity} عدد ${item.name} به ${targetPlayer.PlayerName || 'بازیکن'}`,
        referenceId: transactionId,
        status: 'completed'
      }
    });

    await stageStoreOperations(transactionId, operations);
    await finishStoreTransaction(transactionId, true);

    return {
      success: true,
      message: 'هدیه با موفقیت ارسال شد.',
      itemName: item.name,
      quantity,
      targetUserName: targetPlayer.PlayerName || 'بازیکن'
    };

  } catch (err) {
    if (transactionId) {
      try {
        await finishStoreTransaction(transactionId, false);
      } catch (_) {}
    }

    throw err;
  }
}

// ==========================================
// MAFIA MAN - PLAYER PROFILES
// ==========================================

async function getMyProfile(userId) {
  const rows = await listRows(CONFIG.profilesTable, [
    equalQuery('userId', userId)
  ]);

  if (rows.length) {
    return {
      success: true,
      profile: rows[0]
    };
  }

  return {
    success: true,
    profile: null
  };
}


async function saveMyProfile(userId, body) {
  // نام کاربری لاتین بدون حساسیت به حروف بزرگ و کوچک
  const username = clean(body.username, 50).toLowerCase();
  const firstName = clean(body.firstName, 50);
  const lastName = clean(body.lastName, 50);
  const gender = clean(body.gender, 20);
  const bio = clean(body.bio, 300);
  const avatarFileId = clean(body.avatarFileId, 100);
  const age = Number(body.age);

  if (!username || !firstName || !lastName) {
    throw new Error('نام کاربری، نام و نام خانوادگی الزامی هستند.');
  }

  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    throw new Error('نام کاربری باید ۳ تا ۲۰ کاراکتر و فقط شامل حروف انگلیسی کوچک، عدد یا _ باشد.');
  }

  if (firstName.length < 2 || lastName.length < 2) {
    throw new Error('نام و نام خانوادگی باید حداقل ۲ حرف داشته باشند.');
  }

  if (!Number.isInteger(age) || age < 13 || age > 100) {
    throw new Error('سن واردشده معتبر نیست.');
  }

  if (!['male', 'female', 'prefer_not_to_say'].includes(gender)) {
    throw new Error('جنسیت انتخاب‌شده معتبر نیست.');
  }

  // پروفایل فعلی کاربر
  const rows = await listRows(CONFIG.profilesTable, [
    equalQuery('userId', userId)
  ]);

  // بررسی اینکه نام کاربری متعلق به شخص دیگری نباشد
  const usernameRows = await listRows(CONFIG.profilesTable, [
    equalQuery('username', username)
  ]);

  const duplicate = usernameRows.find(
    row => row.userId !== userId
  );

  if (duplicate) {
    throw new Error('این نام کاربری قبلاً انتخاب شده است. نام دیگری وارد کن.');
  }

  const data = {
    username,
    firstName,
    lastName,
    age,
    gender,
    bio,
    avatarFileId
  };

  if (rows.length) {
    await updateRow(
      CONFIG.profilesTable,
      rows[0].$id,
      data
    );

    return {
      success: true,
      message: 'پروفایل با موفقیت به‌روزرسانی شد.'
    };
  }

  await createRow(CONFIG.profilesTable, {
    userId,
    ...data,
    level: 1,
    xp: 0,
    gamesPlayed: 0,
    wins: 0,
    losses: 0
  });

  return {
    success: true,
    message: 'پروفایل شما با موفقیت ساخته شد.'
  };
}



// ==========================================
// SECRET FAMILIES - PLAYER GROUPS
// ==========================================
const FAMILY_TABLES={families:'6b0f1a2b3c4d5e6f7a8b',members:'6b0f1a2b3c4d5e6f7a8c',alliances:'6b0f1a2b3c4d5e6f7a8d'};
async function ensureFamilyTable(id,name,columns){try{await api('/tablesdb/'+CONFIG.databaseId+'/tables/'+id);return}catch(e){if(!/not found|could not be found|404/i.test(e.message))throw e}try{await api('/tablesdb/'+CONFIG.databaseId+'/tables',{method:'POST',body:{tableId:id,name,columns,indexes:[],permissions:[],rowSecurity:false}})}catch(e){if(!/already exists|duplicate|409/i.test(e.message))throw e}}
async function ensureFamilyStorage(){await ensureFamilyTable(FAMILY_TABLES.families,'Secret Families',[{key:'name',type:'varchar',size:80,required:true},{key:'tag',type:'varchar',size:5,required:true},{key:'description',type:'varchar',size:240,required:false},{key:'ownerId',type:'varchar',size:100,required:true},{key:'inviteCode',type:'varchar',size:12,required:true},{key:'memberCount',type:'integer',required:true},{key:'score',type:'integer',required:true}]);await ensureFamilyTable(FAMILY_TABLES.members,'Secret Family Members',[{key:'familyId',type:'varchar',size:100,required:true},{key:'userId',type:'varchar',size:100,required:true},{key:'playerName',type:'varchar',size:80,required:true},{key:'role',type:'varchar',size:20,required:true}]);await ensureFamilyTable(FAMILY_TABLES.alliances,'Secret Family Alliances',[{key:'familyId',type:'varchar',size:100,required:true},{key:'targetFamilyId',type:'varchar',size:100,required:true},{key:'createdBy',type:'varchar',size:100,required:true},{key:'status',type:'varchar',size:20,required:true}])}
async function listFamilies(userId){await ensureFamilyStorage();const [families,members]=await Promise.all([listRows(FAMILY_TABLES.families),listRows(FAMILY_TABLES.members,[equalQuery('userId',userId)])]);return{success:true,families,myFamilies:members.map(m=>({familyId:m.familyId,role:m.role}))}}
async function createFamily(userId,b){await ensureFamilyStorage();const name=clean(b.name,80),tag=clean(b.tag,5).toUpperCase(),description=clean(b.description,240);if(name.length<3)throw Error('نام خانواده باید حداقل ۳ حرف باشد.');if(!/^[A-Z0-9]{2,5}$/.test(tag))throw Error('نشان خانواده باید ۲ تا ۵ حرف انگلیسی یا عدد باشد.');if((await listRows(FAMILY_TABLES.members,[equalQuery('userId',userId)])).length)throw Error('هر بازیکن فقط می‌تواند عضو یک خانواده باشد.');if((await listRows(FAMILY_TABLES.families,[equalQuery('tag',tag)])).length)throw Error('این نشان قبلاً انتخاب شده است.');const inviteCode=randomUUID().replace(/-/g,'').slice(0,8).toUpperCase();const family=await createRow(FAMILY_TABLES.families,{name,tag,description,ownerId:userId,inviteCode,memberCount:1,score:0});await createRow(FAMILY_TABLES.members,{familyId:family.$id,userId,playerName:clean(b.playerName||'رئیس خانواده',80),role:'leader'});return{success:true,family,inviteCode}}
async function joinFamily(userId,b){await ensureFamilyStorage();const code=clean(b.inviteCode,12).toUpperCase(),f=(await listRows(FAMILY_TABLES.families,[equalQuery('inviteCode',code)]))[0];if(!f)throw Error('کد دعوت معتبر نیست.');const mine=await listRows(FAMILY_TABLES.members,[equalQuery('userId',userId)]);if(mine.some(m=>m.familyId===f.$id))return{success:true,message:'از قبل عضو این خانواده هستی.'};if(mine.length)throw Error('ابتدا باید از خانواده فعلی خارج شوی.');if(Number(f.memberCount||0)>=30)throw Error('ظرفیت خانواده تکمیل شده است.');await createRow(FAMILY_TABLES.members,{familyId:f.$id,userId,playerName:clean(b.playerName||'عضو خانواده',80),role:'member'});await updateRow(FAMILY_TABLES.families,f.$id,{memberCount:Number(f.memberCount||0)+1});return{success:true,family:f}}
async function getFamilyDetails(userId,b){await ensureFamilyStorage();const id=clean(b.familyId,100),mine=await listRows(FAMILY_TABLES.members,[equalQuery('familyId',id),equalQuery('userId',userId)]);if(!mine.length)throw Error('فقط اعضای خانواده می‌توانند جزئیات آن را ببینند.');const family=(await listRows(FAMILY_TABLES.families,[equalQuery('$id',id)]))[0];if(!family)throw Error('خانواده پیدا نشد.');const members=await listRows(FAMILY_TABLES.members,[equalQuery('familyId',id)]);const alliances=await listRows(FAMILY_TABLES.alliances);return{success:true,family,members,alliances:alliances.filter(a=>a.familyId===id||a.targetFamilyId===id)}}
async function respondFamilyAlliance(userId,b){
  await ensureFamilyStorage();
  const allianceId=clean(b.allianceId,100),decision=clean(b.decision,20);
  if(!['accepted','rejected'].includes(decision)) throw Error('پاسخ اتحاد معتبر نیست.');
  const alliance=(await listRows(FAMILY_TABLES.alliances,[equalQuery('$id',allianceId)]))[0];
  if(!alliance||alliance.status!=='pending') throw Error('درخواست اتحاد معتبر یا فعال نیست.');
  const mine=(await listRows(FAMILY_TABLES.members,[equalQuery('userId',userId)]))[0];
  if(!mine||mine.familyId!==alliance.targetFamilyId||mine.role!=='leader') throw Error('فقط رئیس خانواده مقصد می‌تواند درخواست را تأیید کند.');
  await updateRow(FAMILY_TABLES.alliances,alliance.$id,{status:decision});
  return {success:true,message:decision==='accepted'?'اتحاد دو خانواده برقرار شد.':'درخواست اتحاد رد شد.'};
}
// دسترسی تماشاگر فقط برای اتاق عمومی‌ای فعال است که میزبان صریحاً اجازه داده باشد.
async function getSpectatorRoomSettings(room) {
  const code = String(room?.roomcode || '').toUpperCase();
  const { settings } = await getRoomSettingsRecord(code);
  const privacy = settings.privacy ||
    (code.startsWith('R-') ? 'private' : code.startsWith('I-') ? 'invite' : 'public');
  return {
    settings,
    isPublic: privacy === 'public' &&
      room?.isPrivate !== true &&
      room?.isPublic !== false &&
      String(room?.visibility || '').toLowerCase() !== 'private',
    allowed: privacy === 'public' &&
      room?.isPrivate !== true &&
      room?.isPublic !== false &&
      String(room?.visibility || '').toLowerCase() !== 'private'
  };
}

async function listLiveGames(){
  const rooms=await listRows(CONFIG.roomsTable);
  const live=[];
  for(const room of rooms){
    const phase=String(room.currentphase||'lobby').toLowerCase();
    const status=String(room.status||'').toLowerCase();
    if(!['active','playing'].includes(status)) continue;
    if(['finished','ended','closed','lobby'].includes(phase)) continue;

    const access=await getSpectatorRoomSettings(room);
    if(!access.allowed) continue;

    const players=await getPlayers(room.roomcode);
    const gamePlayers=players.filter(p=>p.UserId!==room.hostId);
    if(!gamePlayers.length) continue;
    live.push({
      roomcode:room.roomcode,
      phase:room.currentphase||'lobby',
      status:room.status||'active',
      playerCount:gamePlayers.length,
      maxPlayers:Number(room.maxplayers||10),
      hostName:players.find(p=>p.UserId===room.hostId)?.PlayerName||'گرداننده',
      updatedAt:room.$updatedAt||room.$createdAt||''
    });
  }
  return {success:true,rooms:live.slice(0,30)};
}

async function getSpectatorSnapshot(userId,b){
  const roomcode=clean(b.roomcode,20).toUpperCase();
  if(!roomcode) throw Error('کد اتاق وارد نشده است.');
  const room=await getRoom(roomcode);
  if(!room) throw Error('اتاق پیدا نشد.');

  const access=await getSpectatorRoomSettings(room);
  if(!access.allowed) {
    throw Error('این اتاق عمومی نیست یا میزبان اجازه تماشای زنده را فعال نکرده است.');
  }

  const phase=String(room.currentphase||'lobby').toLowerCase();
  const status=String(room.status||'').toLowerCase();
  if(!['active','playing'].includes(status) ||
     ['finished','ended','closed','lobby'].includes(phase)) {
    throw Error('این اتاق در حال حاضر بازی فعالی برای تماشا ندارد.');
  }

  const players=await getPlayers(roomcode);
  const gamePlayers=players.filter(p=>p.UserId!==room.hostId);
  return {
    success:true,
    room:{
      roomcode:room.roomcode,
      phase:room.currentphase||'lobby',
      status:room.status||'active',
      playerCount:gamePlayers.length,
      maxPlayers:Number(room.maxplayers||10),
      players:gamePlayers.map(p=>({
        name:p.PlayerName||'بازیکن',
        alive:isAlive(p),
        host:false
      }))
    }
  };
}

async function requestFamilyAlliance(userId,b){await ensureFamilyStorage();const mine=(await listRows(FAMILY_TABLES.members,[equalQuery('userId',userId)]))[0];if(!mine)throw Error('ابتدا عضو یک خانواده شو.');if(mine.role!=='leader')throw Error('فقط رئیس خانواده می‌تواند درخواست اتحاد بدهد.');const targetId=clean(b.targetFamilyId,100);if(targetId===mine.familyId)throw Error('نمی‌توانی با خانواده خودت متحد شوی.');if(!(await listRows(FAMILY_TABLES.families,[equalQuery('$id',targetId)])).length)throw Error('خانواده مقصد پیدا نشد.');const duplicateOut=await listRows(FAMILY_TABLES.alliances,[equalQuery('familyId',mine.familyId),equalQuery('targetFamilyId',targetId)]);const duplicateIn=await listRows(FAMILY_TABLES.alliances,[equalQuery('familyId',targetId),equalQuery('targetFamilyId',mine.familyId)]);if(duplicateOut.some(a=>a.status==='pending'||a.status==='accepted')||duplicateIn.some(a=>a.status==='pending'||a.status==='accepted'))throw Error('درخواست یا اتحاد بین این دو خانواده از قبل وجود دارد.');await createRow(FAMILY_TABLES.alliances,{familyId:mine.familyId,targetFamilyId:targetId,createdBy:userId,status:'pending'});return{success:true}}


// ==========================================
// MAFIA MAN PROGRESSION HUB
// Leaderboard, missions, tournaments and match archive
// ==========================================
const HUB_TABLES = {
  activity: 'mm_activity_2026',
  tournaments: 'mm_tournaments_2026',
  tournamentMembers: 'mm_tournament_members_2026',
  missionClaims: 'mm_mission_claims_2026',
  tournamentMatches: 'mm_tournament_matches_2026'
};
async function ensureHubTable(id,name,columns){
  try { await api('/tablesdb/'+CONFIG.databaseId+'/tables/'+id); return; }
  catch(e){ if(!/not found|could not be found|404/i.test(e.message)) throw e; }
  try {
    await api('/tablesdb/'+CONFIG.databaseId+'/tables',{
      method:'POST',
      body:{tableId:id,name,columns,indexes:[],permissions:[],rowSecurity:false}
    });
  } catch(e){ if(!/already exists|duplicate|409/i.test(e.message)) throw e; }
}
async function ensureHubStorage(){
  await ensureHubTable(HUB_TABLES.activity,'MAFIA MAN Activity',[
    {key:'userId',type:'varchar',size:100,required:true},
    {key:'type',type:'varchar',size:32,required:true},
    {key:'title',type:'varchar',size:120,required:true},
    {key:'payload',type:'varchar',size:5000,required:false},
    {key:'referenceId',type:'varchar',size:100,required:false},
    {key:'createdAt',type:'datetime',required:true}
  ]);
  await ensureHubTable(HUB_TABLES.tournaments,'MAFIA MAN Tournaments',[
    {key:'ownerId',type:'varchar',size:100,required:true},
    {key:'name',type:'varchar',size:80,required:true},
    {key:'description',type:'varchar',size:300,required:false},
    {key:'status',type:'varchar',size:20,required:true},
    {key:'startsAt',type:'datetime',required:false},
    {key:'maxPlayers',type:'integer',required:true},
    {key:'createdAt',type:'datetime',required:true}
  ]);
  await ensureHubTable(HUB_TABLES.tournamentMembers,'MAFIA MAN Tournament Members',[
    {key:'tournamentId',type:'varchar',size:100,required:true},
    {key:'userId',type:'varchar',size:100,required:true},
    {key:'playerName',type:'varchar',size:80,required:true},
    {key:'joinedAt',type:'datetime',required:true}
  ]);
  await ensureHubTable(HUB_TABLES.tournamentMatches,'MAFIA MAN Tournament Matches',[
    {key:'tournamentId',type:'varchar',size:100,required:true},
    {key:'roundNumber',type:'integer',required:true},
    {key:'matchNumber',type:'integer',required:true},
    {key:'playerAId',type:'varchar',size:100,required:false},
    {key:'playerAName',type:'varchar',size:80,required:false},
    {key:'playerBId',type:'varchar',size:100,required:false},
    {key:'playerBName',type:'varchar',size:80,required:false},
    {key:'winnerId',type:'varchar',size:100,required:false},
    {key:'winnerName',type:'varchar',size:80,required:false},
    {key:'status',type:'varchar',size:20,required:true},
    {key:'createdAt',type:'datetime',required:true}
  ]);
  await ensureHubTable(HUB_TABLES.missionClaims,'MAFIA MAN Mission Claims',[
    {key:'userId',type:'varchar',size:100,required:true},
    {key:'missionId',type:'varchar',size:32,required:true},
    {key:'dateKey',type:'varchar',size:10,required:true},
    {key:'reward',type:'integer',required:true},
    {key:'claimedAt',type:'datetime',required:true}
  ]);
}
async function recordSpeechActivity(userId, roomcode) {
  await ensureHubStorage();
  const dateKey = new Date().toISOString().slice(0, 10);
  const referenceId = 'speech:' + userId + ':' + dateKey;
  const rowId = createHash('sha256')
    .update(referenceId)
    .digest('hex')
    .slice(0, 32);

  try {
    await createRow(HUB_TABLES.activity, {
      userId,
      type: 'speech',
      title: 'مشارکت در گفت‌وگو',
      payload: JSON.stringify({ roomcode, dateKey }),
      referenceId,
      createdAt: new Date().toISOString()
    }, rowId);
  } catch (createError) {
    const existing = await listRows(HUB_TABLES.activity, [
      equalQuery('userId', userId),
      equalQuery('type', 'speech'),
      equalQuery('referenceId', referenceId)
    ]);
    if (!existing.length) throw createError;
  }
}

async function recordHubEvent(userId, b) {
  await ensureHubStorage();

  // نتیجه بازی را هرگز از payload ارسالی مرورگر قبول نمی‌کنیم.
  // تنها نتیجه اتاق تمام‌شده و نقش ثبت‌شده در دیتابیس معتبر است.
  if (clean(b.type, 32) !== 'game_result') {
    throw Error('این نوع رویداد فقط از سمت سرور ثبت می‌شود.');
  }

  const referenceId = clean(b.referenceId, 100);
  const referenceParts = referenceId.split(':');
  const roomcode = clean(referenceParts[0], 20).toUpperCase();

  if (
    referenceParts.length !== 2 ||
    !roomcode ||
    referenceParts[1] !== userId
  ) {
    throw Error('شناسه نتیجه بازی معتبر نیست.');
  }

  const room = await getRoom(roomcode);
  if (
    !room ||
    String(room.status || '').toLowerCase() !== 'finished' ||
    String(room.currentphase || '').toLowerCase() !== 'finished' ||
    !room.winner
  ) {
    throw Error('نتیجه این اتاق هنوز در سرور نهایی نشده است.');
  }

  const players = await getPlayers(roomcode);
  if (!players.some(player => player.UserId === userId)) {
    throw Error('برای ثبت نتیجه باید عضو همان اتاق بوده باشی.');
  }

  const roleRows = await listRows(CONFIG.rolesTable, [
    equalQuery('roomcode', roomcode),
    equalQuery('userId', userId)
  ]);
  const playerRole = roleRows[0]?.role;
  if (!playerRole) throw Error('نقش ثبت‌شده بازیکن در این بازی پیدا نشد.');

  const mafiaRoles = new Set([
    'godfather', 'mafia', 'negotiator', 'nato',
    'hostage_taker', 'recruited_mafia'
  ]);
  const independentRoles = new Set(['independent', 'jack']);
  let nostradamusAlignment = '';
  if (playerRole === 'nostradamus') {
    const alignmentRows = await listRows(CONFIG.votesTable, [
      equalQuery('roomcode', roomcode),
      equalQuery('phase', 'abilityHistory'),
      equalQuery('voterId', userId),
      equalQuery('voteType', 'nostradamus_alignment')
    ]);
    nostradamusAlignment = alignmentRows[0]?.targetId || '';
  }
  const isMafiaSide = mafiaRoles.has(playerRole) ||
    (playerRole === 'nostradamus' && nostradamusAlignment === 'mafia');
  const isIndependentSide = independentRoles.has(playerRole);
  const isCitizenSide = playerRole === 'nostradamus'
    ? nostradamusAlignment === 'citizens'
    : !isMafiaSide && !isIndependentSide;
  const won =
    (room.winner === 'mafia' && isMafiaSide) ||
    (room.winner === 'citizens' && isCitizenSide) ||
    (room.winner === 'independent' && isIndependentSide) ||
    (room.winner === 'jack' && playerRole === 'jack');

  const winnerLabels = {
    mafia: 'پیروزی مافیا',
    citizens: 'پیروزی شهروندان',
    independent: 'پیروزی مستقل',
    jack: 'پیروزی جک',
    draw: 'بدون برنده'
  };
  const trustedPayload = {
    roomcode,
    winner: room.winner,
    winnerLabel: winnerLabels[room.winner] || 'نتیجه ثبت‌شده',
    won,
    role: playerRole
  };

  const filters = [
    equalQuery('type', 'game_result'),
    equalQuery('referenceId', referenceId),
    equalQuery('userId', userId)
  ];
  const existing = await listRows(HUB_TABLES.activity, filters);
  if (existing.length) {
    return {
      success: true,
      duplicate: true,
      message: 'نتیجه این بازی قبلاً ثبت شده است.'
    };
  }

  const eventRowId = createHash('sha256')
    .update('game-result:' + referenceId)
    .digest('hex')
    .slice(0, 32);

  try {
    await createRow(HUB_TABLES.activity, {
      userId,
      type: 'game_result',
      title: 'بازی ' + roomcode,
      payload: JSON.stringify(trustedPayload),
      referenceId,
      createdAt: new Date().toISOString()
    }, eventRowId);
  } catch (createError) {
    const duplicate = await listRows(HUB_TABLES.activity, filters);
    if (duplicate.length) {
      return {
        success: true,
        duplicate: true,
        message: 'نتیجه این بازی قبلاً ثبت شده است.'
      };
    }
    throw createError;
  }

  try {
    await ensureFamilyStorage();
    const memberships = await listRows(FAMILY_TABLES.members, [
      equalQuery('userId', userId)
    ]);
    if (memberships.length) {
      const family = (await listRows(FAMILY_TABLES.families, [
        equalQuery('$id', memberships[0].familyId)
      ]))[0];
      if (family) {
        await updateRow(FAMILY_TABLES.families, family.$id, {
          score: Number(family.score || 0) + (won ? 100 : 20)
        });
      }
    }
  } catch (familyError) {
    console.warn('Family score update skipped:', familyError.message);
  }

  const profiles = await listRows(CONFIG.profilesTable, [
    equalQuery('userId', userId)
  ]);
  const profile = profiles[0];
  if (profile) {
    const games = Number(profile.gamesPlayed || 0) + 1;
    const wins = Number(profile.wins || 0) + (won ? 1 : 0);
    const losses = Number(profile.losses || 0) + (won ? 0 : 1);
    const xp = Number(profile.xp || 0) + (won ? 50 : 20);
    await updateRow(CONFIG.profilesTable, profile.$id, {
      gamesPlayed: games,
      wins,
      losses,
      xp,
      level: Math.max(1, Math.floor(xp / 250) + 1)
    });
  }

  return { success: true, won, message: 'نتیجه معتبر بازی ثبت شد.' };
}
async function getProgressHub(userId){
  await ensureHubStorage();
  const [profiles,activities,tournaments,members]=await Promise.all([
    listRows(CONFIG.profilesTable),
    listRows(HUB_TABLES.activity,[equalQuery('userId',userId)]),
    listRows(HUB_TABLES.tournaments),
    listRows(HUB_TABLES.tournamentMembers,[equalQuery('userId',userId)])
  ]);
  const ranked=profiles.slice().sort((a,b)=>
    (Number(b.xp||0)-Number(a.xp||0)) ||
    (Number(b.wins||0)-Number(a.wins||0))
  ).slice(0,50).map((p,i)=>({
    rank:i+1,username:p.username||p.firstName||'بازیکن',
    level:Number(p.level||1),xp:Number(p.xp||0),
    wins:Number(p.wins||0),gamesPlayed:Number(p.gamesPlayed||0)
  }));
  const sortedProfiles=profiles.slice().sort((a,b)=>(Number(b.xp||0)-Number(a.xp||0))||(Number(b.wins||0)-Number(a.wins||0)));
  const myProfile=profiles.find(p=>p.userId===userId)||null;
  const myRank=sortedProfiles.findIndex(p=>p.userId===userId)+1;
  const today=new Date().toISOString().slice(0,10);
  const todayGames=activities.filter(a=>String(a.createdAt||'').slice(0,10)===today&&a.type==='game_result').length;
  const todaySpeech=activities.filter(a=>String(a.createdAt||'').slice(0,10)===today&&a.type==='speech').length;
  return {
    success:true,myProfile:myProfile?{username:myProfile.username||myProfile.firstName||'بازیکن',level:Number(myProfile.level||1),xp:Number(myProfile.xp||0),wins:Number(myProfile.wins||0),losses:Number(myProfile.losses||0),gamesPlayed:Number(myProfile.gamesPlayed||0),rank:myRank||null}:null,leaderboard:ranked,families:await (async()=>{try{await ensureFamilyStorage();return (await listRows(FAMILY_TABLES.families)).sort((a,b)=>Number(b.score||0)-Number(a.score||0)).slice(0,20).map((f,i)=>({rank:i+1,name:f.name,tag:f.tag,score:Number(f.score||0),memberCount:Number(f.memberCount||0)}))}catch(e){console.warn('Family honors unavailable:',e.message);return []}})(),activities:activities.slice(-40).reverse(),
    tournaments:tournaments.filter(t=>t.status!=='cancelled').sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))),
    myTournamentIds:members.map(m=>m.tournamentId),
    claimedMissionIds:(await listRows(HUB_TABLES.missionClaims,[equalQuery('userId',userId),equalQuery('dateKey',today)])).map(x=>x.missionId),
    wallet:{balance:Number((await getWallet(userId)).balance||0)},
    missions:[
      {id:'play1',title:'یک بازی کامل انجام بده',target:1,progress:Math.min(1,todayGames),reward:30},
      {id:'play3',title:'سه بازی در یک روز انجام بده',target:3,progress:Math.min(3,todayGames),reward:80},
      {id:'speech1',title:'در گفتگوی روز شرکت کن',target:1,progress:Math.min(1,todaySpeech),reward:20}
    ]
  };
}
async function claimHubMission(userId,b){
  await ensureHubStorage();
  const missionId=clean(b.missionId,32);
  const today=new Date().toISOString().slice(0,10);
  const definitions={
    play1:{reward:30,target:1,type:'game_result'},
    play3:{reward:80,target:3,type:'game_result'},
    speech1:{reward:20,target:1,type:'speech'}
  };
  const mission=definitions[missionId];
  if(!mission) throw Error('مأموریت معتبر نیست.');
  const existing=await listRows(HUB_TABLES.missionClaims,[
    equalQuery('userId',userId),equalQuery('missionId',missionId),equalQuery('dateKey',today)
  ]);
  if(existing.length) throw Error('پاداش این مأموریت امروز دریافت شده است.');
  const activity=await listRows(HUB_TABLES.activity,[equalQuery('userId',userId),equalQuery('type',mission.type)]);
  const progress=activity.filter(x=>String(x.createdAt||'').slice(0,10)===today).length;
  if(progress<mission.target) throw Error('هنوز شرایط دریافت این پاداش کامل نشده است.');
  const wallet=await getWallet(userId);
  const before=Number(wallet.balance||0);
  const claimRowId=createHash('sha256').update('mission-claim:'+userId+':'+missionId+':'+today).digest('hex').slice(0,32);
  const tx=(await createStoreTransaction()).$id;
  try{
    await stageStoreOperations(tx,[
      {action:'increment',databaseId:CONFIG.databaseId,tableId:CONFIG.walletsTable,rowId:wallet.$id,data:{column:'balance',value:mission.reward,min:0}},
      {action:'create',databaseId:CONFIG.databaseId,tableId:HUB_TABLES.missionClaims,rowId:claimRowId,data:{userId,missionId,dateKey:today,reward:mission.reward,claimedAt:new Date().toISOString()}},
      {action:'create',databaseId:CONFIG.databaseId,tableId:CONFIG.transactionsTable,rowId:randomUUID(),data:{userId,transactionType:'mission_reward',amount:mission.reward,balanceBefore:before,balanceAfter:before+mission.reward,itemId:'',itemName:'',quantity:1,targetUserId:'',targetUserName:'',description:'پاداش مأموریت روزانه '+missionId,referenceId:tx}}
    ]);
    await finishStoreTransaction(tx,true);
  }catch(e){
    try{await finishStoreTransaction(tx,false)}catch(_){}
    throw e;
  }
  return {success:true,reward:mission.reward,message:'پاداش مأموریت به کیف پول اضافه شد.'};
}
async function startHubTournament(userId,b){
  await ensureHubStorage();
  const id=clean(b.tournamentId,100);
  const tournament=(await listRows(HUB_TABLES.tournaments,[equalQuery('$id',id)]))[0];
  if(!tournament||tournament.ownerId!==userId) throw Error('فقط سازنده مسابقه می‌تواند آن را آغاز کند.');
  if(tournament.status!=='open') throw Error('این مسابقه قبلاً آغاز شده یا بسته است.');
  const members=await listRows(HUB_TABLES.tournamentMembers,[equalQuery('tournamentId',id)]);
  if(members.length<4) throw Error('برای آغاز تورنمنت حداقل ۴ شرکت‌کننده لازم است.');
  const shuffled=members.slice().sort(()=>Math.random()-.5);
  let match=1;
  while(shuffled.length){
    const a=shuffled.shift(),bPlayer=shuffled.shift(),bye=!bPlayer;
    await createRow(HUB_TABLES.tournamentMatches,{tournamentId:id,roundNumber:1,matchNumber:match,playerAId:a.userId,playerAName:a.playerName||'بازیکن',playerBId:bPlayer?.userId||'',playerBName:bPlayer?.playerName||'',winnerId:bye?a.userId:'',winnerName:bye?(a.playerName||'بازیکن'):'',status:bye?'completed':'pending',createdAt:new Date().toISOString()});
    match++;
  }
  await updateRow(HUB_TABLES.tournaments,tournament.$id,{status:'in_progress'});
  await advanceHubTournament(id,1);
  return {success:true,message:'تورنمنت آغاز شد و دور اول قرعه‌کشی شد.'};
}
async function advanceHubTournament(tournamentId,roundNumber){
  const current=await listRows(HUB_TABLES.tournamentMatches,[equalQuery('tournamentId',tournamentId),equalQuery('roundNumber',roundNumber)]);
  if(!current.length||current.some(m=>m.status!=='completed')) return;
  const winners=current.map(m=>({userId:m.winnerId,playerName:m.winnerName})).filter(x=>x.userId);
  if(winners.length===1){
    const t=(await listRows(HUB_TABLES.tournaments,[equalQuery('$id',tournamentId)]))[0];
    if(t) await updateRow(HUB_TABLES.tournaments,t.$id,{status:'completed'});
    return;
  }
  const nextRound=roundNumber+1;let match=1;
  while(winners.length){
    const a=winners.shift(),bPlayer=winners.shift(),bye=!bPlayer;
    await createRow(HUB_TABLES.tournamentMatches,{tournamentId,roundNumber:nextRound,matchNumber:match,playerAId:a.userId,playerAName:a.playerName||'بازیکن',playerBId:bPlayer?.userId||'',playerBName:bPlayer?.playerName||'',winnerId:bye?a.userId:'',winnerName:bye?(a.playerName||'بازیکن'):'',status:bye?'completed':'pending',createdAt:new Date().toISOString()});
    match++;
  }
  const next=await listRows(HUB_TABLES.tournamentMatches,[equalQuery('tournamentId',tournamentId),equalQuery('roundNumber',nextRound)]);
  if(next.length&&next.every(m=>m.status==='completed')) await advanceHubTournament(tournamentId,nextRound);
}
async function reportHubTournamentMatch(userId,b){
  await ensureHubStorage();
  const tournamentId=clean(b.tournamentId,100),matchId=clean(b.matchId,100),winnerId=clean(b.winnerId,100);
  const tournament=(await listRows(HUB_TABLES.tournaments,[equalQuery('$id',tournamentId)]))[0];
  if(!tournament||tournament.ownerId!==userId) throw Error('فقط برگزارکننده می‌تواند نتیجه مسابقه را ثبت کند.');
  if(tournament.status!=='in_progress') throw Error('تورنمنت در حال اجرا نیست.');
  const match=(await listRows(HUB_TABLES.tournamentMatches,[equalQuery('$id',matchId)]))[0];
  if(!match||match.tournamentId!==tournamentId||match.status!=='pending') throw Error('مسابقه معتبر یا در انتظار نتیجه نیست.');
  if(winnerId!==match.playerAId&&winnerId!==match.playerBId) throw Error('برنده باید یکی از دو شرکت‌کننده همین مسابقه باشد.');
  const winnerName=winnerId===match.playerAId?match.playerAName:match.playerBName;
  await updateRow(HUB_TABLES.tournamentMatches,match.$id,{winnerId,winnerName,status:'completed'});
  await advanceHubTournament(tournamentId,Number(match.roundNumber));
  const updated=(await listRows(HUB_TABLES.tournaments,[equalQuery('$id',tournamentId)]))[0];
  return {success:true,message:updated?.status==='completed'?'تورنمنت به پایان رسید. قهرمان: '+winnerName:'نتیجه ثبت شد و جدول به‌روزرسانی شد.'};
}
async function createHubTournament(userId,b){
  await ensureHubStorage();
  const name=clean(b.name,80),description=clean(b.description,300);
  const maxPlayers=Number(b.maxPlayers||16);
  if(name.length<3) throw Error('نام مسابقه حداقل ۳ حرف باشد.');
  if(!Number.isInteger(maxPlayers)||maxPlayers<4||maxPlayers>64) throw Error('ظرفیت مسابقه باید بین ۴ تا ۶۴ نفر باشد.');
  const row=await createRow(HUB_TABLES.tournaments,{
    ownerId:userId,name,description,status:'open',
    startsAt:b.startsAt?new Date(b.startsAt).toISOString():'',
    maxPlayers,createdAt:new Date().toISOString()
  });
  await createRow(HUB_TABLES.tournamentMembers,{
    tournamentId:row.$id,userId,playerName:clean(b.playerName||'میزبان',80),joinedAt:new Date().toISOString()
  });
  return {success:true,tournament:row,message:'مسابقه ساخته شد.'};
}
async function joinHubTournament(userId,b){
  await ensureHubStorage();
  const id=clean(b.tournamentId,100);
  const tournament=(await listRows(HUB_TABLES.tournaments,[equalQuery('$id',id)]))[0];
  if(!tournament||tournament.status!=='open') throw Error('این مسابقه در دسترس ثبت‌نام نیست.');
  const existing=await listRows(HUB_TABLES.tournamentMembers,[equalQuery('tournamentId',id),equalQuery('userId',userId)]);
  if(existing.length) return {success:true,message:'قبلاً در این مسابقه ثبت‌نام کرده‌ای.'};
  const members=await listRows(HUB_TABLES.tournamentMembers,[equalQuery('tournamentId',id)]);
  if(members.length>=Number(tournament.maxPlayers||16)) throw Error('ظرفیت مسابقه تکمیل شده است.');
  await createRow(HUB_TABLES.tournamentMembers,{
    tournamentId:id,userId,playerName:clean(b.playerName||'بازیکن',80),joinedAt:new Date().toISOString()
  });
  return {success:true,message:'ثبت‌نام در مسابقه انجام شد.'};
}
async function listHubTournamentMembers(userId,b){
  await ensureHubStorage();
  const id=clean(b.tournamentId,100);
  const t=(await listRows(HUB_TABLES.tournaments,[equalQuery('$id',id)]))[0];
  if(!t) throw Error('مسابقه پیدا نشد.');
  const members=await listRows(HUB_TABLES.tournamentMembers,[equalQuery('tournamentId',id)]);
  const matches=await listRows(HUB_TABLES.tournamentMatches,[equalQuery('tournamentId',id)]);
  return {success:true,tournament:t,members,matches:matches.sort((a,b)=>Number(a.roundNumber)-Number(b.roundNumber)||Number(a.matchNumber)-Number(b.matchNumber))};
}

// ==========================================
// MAFIA MAN - MAIN FUNCTION HANDLER
// ==========================================

module.exports = async (context) => {
  const { req, res, log, error } = context;

  return requestContext.run(
    { apiKey: process.env.APPWRITE_API_KEY },
    async () => {
      try {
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

        const action = clean(body.action, 100);
        const roomcode = clean(body.roomcode, 100);

        // Appwrite scheduled executions may arrive with an empty body.
        // Treat that as a harmless no-op instead of throwing JSON parse errors.
        if (!action && Object.keys(body).length === 0) {
          return res.json({
            success: true,
            skipped: true,
            message: 'درخواست زمان‌بندی‌شده‌ای برای اجرا تعریف نشده است.'
          });
        }

        const userId = getUserId(req);

        if (!userId) {
          throw new Error('برای انجام این عملیات ابتدا وارد حساب کاربری شو.');
        }

        if (!action) {
          throw new Error('نوع درخواست مشخص نشده است.');
        }

        const noRoomActions = [
          'getStoreData',
          'buyStoreItem',
          'equipStoreItem',
          'giftStoreItem',
          'getStoreTransactions',
          'getPublicRooms',
          // Player hub actions do not belong to a game room.
          'getProgressHub',
          'claimHubMission',
          'recordHubEvent',
          'createHubTournament',
          'joinHubTournament',
          'listHubTournamentMembers',
          'startHubTournament',
          'reportHubTournamentMatch',
          'adminDashboard',
          'checkOfficialModerator',
          'createProfessionalRoom',
          'createFriendlyRoom',
          'discardUnjoinedRoom',
          'adminGrantModerator',
         'adminRevokeModerator',
'getMyProfile',
'saveMyProfile',
'listFamilies',
'createFamily',
'joinFamily',
'getFamilyDetails',
'requestFamilyAlliance','respondFamilyAlliance','listLiveGames','getSpectatorSnapshot',
'listForumPosts','createForumPost'
        ];

        if (!noRoomActions.includes(action) && !roomcode) {
          throw new Error('کد اتاق ارسال نشده است.');
        }

        let result;

        switch (action) {

          case 'sendChat':
            result = await sendChat(userId, roomcode, body.content);
            break;

          case 'listChat':
            result = await listChat(userId, roomcode);
            break;

          // --------------------------
          // SPEAK REQUESTS
          // --------------------------

          case 'requestSpeak':
            result = await requestSpeak(
              userId, roomcode, clean(body.targetId, 100)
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

          case 'listSpeakRequests':
            result = await listSpeakRequests(userId, roomcode);
            break;

          case 'skipSpeakRequests':
            result = await skipSpeakRequests(userId, roomcode);
            break;

          case 'setSpeaker':
            result = await setSpeaker(
              userId, roomcode, clean(body.targetId, 100)
            );
            break;

          // --------------------------
          // SPEECH REACTIONS
          // --------------------------

          case 'reactToSpeech':
            result = await reactToSpeech(
              userId, roomcode, clean(body.reaction, 20)
            );
            break;

          case 'listSpeechReactions':
            result = await listSpeechReactions(userId, roomcode);
            break;

          // --------------------------
          // VOTING
          // --------------------------

          case 'submitVote':
            result = await submitVote(
              userId, roomcode, clean(body.targetId, 100)
            );
            break;

          case 'submitFinalVote':
            result = await submitFinalVote(userId, roomcode);
            break;

          case 'listVotes':
            result = await listVotes(userId, roomcode);
            break;

          // --------------------------
          // PLAYER CHALLENGES
          // --------------------------

          case 'createChallenge':
            result = await createChallenge(
              userId,
              roomcode,
              clean(body.targetId, 100),
              body.title,
              body.description
            );
            break;

          case 'listChallenges':
            result = await listChallenges(userId, roomcode);
            break;

          case 'respondChallenge':
            result = await respondChallenge(
              userId,
              roomcode,
              clean(body.challengeId, 100),
              clean(body.decision, 20)
            );
            break;

          // --------------------------
          // ROOM
          // --------------------------

          case 'setReady':
            result = await setPlayerReady(userId, roomcode, body.isReady);
            break;

          case 'setAssistantModerator':
            result = await setAssistantModerator(userId, roomcode, body.targetUserId);
            break;

          case 'updatePlayerDetails':
            result = await updatePlayerDetails(userId, roomcode, body);
            break;

          case 'closeExpiredWaitingRoom':
            result = await closeExpiredWaitingRoom(userId, roomcode);
            break;

          case 'publishNarration':
            result = await publishNarration(userId, roomcode, body.content);
            break;

          case 'listNarration':
            result = await listNarration(userId, roomcode);
            break;

          case 'ensureRoomPlayer':
            result = await ensureRoomPlayer(userId, roomcode, body);
            break;

          case 'getPublicRooms':
            result = await getPublicRooms(body.mode);
            break;

          case 'getRoomSnapshot':
            result = await getRoomSnapshot(userId, roomcode);
            break;

          case 'leaveRoom':
            result = await leaveRoom(userId, roomcode);
            break;

          // --------------------------
          // LIVEKIT
          // --------------------------

          case 'getVoiceToken':
            result = await getVoiceToken(userId, roomcode);
            break;

          // --------------------------
          // ADMIN PANEL
          // --------------------------

          case 'listForumPosts':
            result = await listForumPosts(userId);
            break;

          case 'createForumPost':
            result = await createForumPost(userId, body.content);
            break;

          case 'adminDashboard':
            result = await adminDashboard(userId);
            break;

          case 'checkOfficialModerator':
            result = await isOfficialModerator(userId);
            break;

          case 'verifyRoomAccess':
            result = await verifyRoomAccess(userId, roomcode, body.password);
            break;

          case 'createProfessionalRoom':
            result = await createProfessionalRoom(userId, body);
            break;

          case 'createFriendlyRoom':
            result = await createFriendlyRoom(userId, body);
            break;

          case 'discardUnjoinedRoom':
            result = await discardUnjoinedRoom(userId, roomcode);
            break;

          case 'adminGrantModerator':
            result = await adminGrantModerator(
              userId, clean(body.targetUserId, 100)
            );
            break;

          case 'adminRevokeModerator':
            result = await adminRevokeModerator(
              userId, clean(body.targetUserId, 100)
            );
            break;

case 'getMyProfile':
  result = await getMyProfile(userId);
  break;

case 'saveMyProfile':
  result = await saveMyProfile(userId, body);
  break;
case 'listFamilies': result=await listFamilies(userId); break;
case 'createFamily': result=await createFamily(userId,body); break;
case 'joinFamily': result=await joinFamily(userId,body); break;
case 'getFamilyDetails': result=await getFamilyDetails(userId,body); break;
case 'requestFamilyAlliance': result=await requestFamilyAlliance(userId,body); break;
case 'respondFamilyAlliance': result=await respondFamilyAlliance(userId,body); break;
case 'listLiveGames': result=await listLiveGames(); break;
case 'getSpectatorSnapshot': result=await getSpectatorSnapshot(userId,body); break;


          case 'getProgressHub':
            result = await getProgressHub(userId);
            break;
          case 'claimHubMission':
            result = await claimHubMission(userId, body);
            break;
          case 'recordHubEvent':
            result = await recordHubEvent(userId, body);
            break;
          case 'createHubTournament':
            result = await createHubTournament(userId, body);
            break;
          case 'joinHubTournament':
            result = await joinHubTournament(userId, body);
            break;
          case 'listHubTournamentMembers':
            result = await listHubTournamentMembers(userId, body);
            break;
          case 'startHubTournament':
            result = await startHubTournament(userId, body);
            break;
          case 'reportHubTournamentMatch':
            result = await reportHubTournamentMatch(userId, body);
            break;

          // --------------------------
          // STORE - WALLET AND ITEMS
          // --------------------------

          case 'getStoreData':
            result = await getStoreData(userId);
            break;

          case 'getStoreTransactions':
            result = {
              success: true,
              transactions: await getStoreTransactions(userId)
            };
            break;

          case 'buyStoreItem':
            result = await buyStoreItem(
              userId,
              body.itemId,
              body.quantity ?? 1
            );
            break;

          case 'equipStoreItem':
            result = await equipStoreItem(
              userId, body.itemId
            );
            break;

          case 'giftStoreItem':
            result = await giftStoreItem(
              userId,
              body.targetUserId,
              body.itemId,
              body.quantity ?? 1
            );
            break;

          default:
            throw new Error('عملیات درخواستی شناخته نشد: ' + action);
        }

        return res.json(result);

      } catch (err) {
        const message = err.message || 'خطای داخلی تابع';

        if (error) {
          error(message);
        }

        return res.json({
          success: false,
          message
        }, 400);
      }
    }
  );
};
