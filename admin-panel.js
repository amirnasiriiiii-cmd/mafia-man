
'use strict';

/* MAFIA MAN - SUPER ADMIN PANEL CLIENT */

let adminData = {
  moderators: [],
  stats: {}
};

function adminSetStatus(message) {
  const el = document.getElementById('adminStatus');
  if (el) el.textContent = message;
}

function adminEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch]);
}

/* ارتباط با سرور مدیریت */
async function adminRequest(action, data = {}) {
  if (!userId) {
    throw new Error('ابتدا وارد حساب کاربری شو.');
  }

  if (typeof callFunction !== 'function' || !CFG.socialFunction) {
    throw new Error('ارتباط با سرور بازی آماده نیست.');
  }

  return await callFunction(CFG.socialFunction, {
    action,
    ...data
  });
}

/* باز کردن پنل */
async function openAdminPanel() {
  const panel = document.getElementById('adminPanel');
  const button = document.getElementById('adminMenuButton');

  // پنل در محیط بازی برای کاربران عادی کاملاً بسته می‌ماند.
  if (panel) panel.classList.add('hidden');
  if (!userId || typeof callSocial !== 'function') {
    if (button) {
      button.hidden = true;
      button.classList.add('hidden');
    }
    say('دسترسی این بخش فقط برای مدیر اصلی فعال است.');
    return;
  }

  try {
    const access = await callSocial('checkOfficialModerator');
    if (access?.authorized !== true || access?.isOwner !== true) {
      if (button) {
        button.hidden = true;
        button.classList.add('hidden');
      }
      say('دسترسی این بخش فقط برای مدیر اصلی فعال است.');
      return;
    }

    if (!panel) {
      say('بخش پنل مدیریت در صفحه پیدا نشد.');
      return;
    }

    if (button) {
      button.hidden = false;
      button.classList.remove('hidden');
    }

    document.getElementById('mainMenu')?.classList.add('hidden');
    document.getElementById('entry')?.classList.add('hidden');
    document.getElementById('game')?.classList.add('hidden');

    panel.classList.remove('hidden');
    adminSetStatus('دسترسی مدیر اصلی تأیید شد؛ در حال دریافت اطلاعات...');
    await adminRefresh();
  } catch (error) {
    if (panel) panel.classList.add('hidden');
    if (button) {
      button.hidden = true;
      button.classList.add('hidden');
    }
    say(error?.message || 'بررسی دسترسی مدیر اصلی انجام نشد.');
  }
}

/* بستن پنل */
function closeAdminPanel() {
  document.getElementById('adminPanel')?.classList.add('hidden');
  document.getElementById('mainMenu')?.classList.remove('hidden');
}

/* دریافت آمار و فهرست گردانندگان */
async function adminRefresh() {
  adminSetStatus('در حال دریافت اطلاعات از سرور...');

  try {
    const result = await adminRequest('adminDashboard');

    if (!result || result.authorized !== true || result.isOwner !== true) {
      document.getElementById('adminPanel')?.classList.add('hidden');
      document.getElementById('mainMenu')?.classList.remove('hidden');
      throw new Error('فقط مدیر اصلی اجازه ورود به پنل مدیریت را دارد.');
    }

    adminData = {
      moderators: Array.isArray(result.moderators)
        ? result.moderators
        : [],
      stats: result.stats || {}
    };

    const stats = adminData.stats;

    const moderatorCount =
      stats.moderatorCount ?? adminData.moderators.length;

    const roomCount = stats.professionalRooms ?? 0;
    const playerCount = stats.playerCount ?? 0;

    const moderatorEl =
      document.getElementById('adminModeratorCount');

    const roomEl =
      document.getElementById('adminRoomCount');

    const playerEl =
      document.getElementById('adminPlayerCount');

    if (moderatorEl) moderatorEl.textContent = moderatorCount;
    if (roomEl) roomEl.textContent = roomCount;
    if (playerEl) playerEl.textContent = playerCount;

    adminRenderModerators();

    adminSetStatus('اطلاعات پنل با موفقیت دریافت شد.');

  } catch (error) {
    adminSetStatus(error.message || 'دریافت اطلاعات ناموفق بود.');
    console.error('Admin dashboard:', error);
  }
}

/* نمایش فهرست گردانندگان */
function adminRenderModerators() {
  const list = document.getElementById('adminModeratorList');
  if (!list) return;

  list.innerHTML = '';

  if (!adminData.moderators.length) {
    list.textContent = 'هنوز گرداننده رسمی ثبت نشده است.';
    return;
  }

  adminData.moderators.forEach(moderator => {
    const item = document.createElement('div');
    item.className = 'admin-moderator-item';

    const info = document.createElement('div');
    info.textContent =
      moderator.name ||
      moderator.userId ||
      moderator.id ||
      'گرداننده رسمی';

    const id = moderator.userId || moderator.id || '';

    const revoke = document.createElement('button');
    revoke.type = 'button';
    revoke.textContent = 'لغو دسترسی';
    revoke.onclick = () => adminRevokeModerator(id);

    item.append(info, revoke);
    list.appendChild(item);
  });
}

/* افزودن گرداننده رسمی */
async function adminGrantModerator() {
  const input = document.getElementById('adminNewModeratorId');
  const targetId = input?.value.trim();

  if (!targetId) {
    adminSetStatus('شناسه کاربری را وارد کن.');
    return;
  }

  if (targetId.length > 100) {
    adminSetStatus('شناسه واردشده معتبر نیست.');
    return;
  }

  if (targetId === userId) {
    adminSetStatus('حساب مدیر اصلی از قبل دسترسی کامل دارد.');
    return;
  }

  if (!confirm('این بازیکن به‌عنوان گرداننده رسمی ثبت شود؟')) {
    return;
  }

  adminSetStatus('در حال ثبت دسترسی...');

  try {
    const result = await adminRequest(
      'adminGrantModerator',
      { targetUserId: targetId }
    );

    if (result.success === false) {
      throw new Error(result.message || 'ثبت دسترسی ناموفق بود.');
    }

    input.value = '';
    adminSetStatus(result.message || 'گرداننده رسمی اضافه شد.');

    await adminRefresh();

  } catch (error) {
    adminSetStatus(error.message || 'افزودن گرداننده ناموفق بود.');
  }
}

/* لغو دسترسی گرداننده */
async function adminRevokeModerator(targetId) {
  if (!targetId) {
    adminSetStatus('شناسه گرداننده معتبر نیست.');
    return;
  }

  if (!confirm('دسترسی این گرداننده لغو شود؟')) {
    return;
  }

  adminSetStatus('در حال لغو دسترسی...');

  try {
    const result = await adminRequest(
      'adminRevokeModerator',
      { targetUserId: targetId }
    );

    if (result.success === false) {
      throw new Error(result.message || 'لغو دسترسی ناموفق بود.');
    }

    adminSetStatus(result.message || 'دسترسی گرداننده لغو شد.');

    await adminRefresh();

  } catch (error) {
    adminSetStatus(error.message || 'لغو دسترسی ناموفق بود.');
  }
}

/* دسترسی توابع برای دکمه‌های HTML */
window.openAdminPanel = openAdminPanel;
window.closeAdminPanel = closeAdminPanel;
window.adminRefresh = adminRefresh;
window.adminGrantModerator = adminGrantModerator;
window.adminRevokeModerator = adminRevokeModerator;
