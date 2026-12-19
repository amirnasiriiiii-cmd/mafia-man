'use strict';

/**
 * Native Iran VPS authentication/profile transport.
 * Tokens are opaque bearer credentials issued only by /api/auth endpoints.
 * Storage is injected by the caller so this module never chooses a persistence policy.
 */
export function createIranAuthClient({
  baseUrl = '',
  getAccessToken = () => null,
  setAccessToken = () => {},
  fetchImpl = globalThis.fetch
} = {}) {
  if (typeof getAccessToken !== 'function') throw new TypeError('getAccessToken is required');
  if (typeof setAccessToken !== 'function') throw new TypeError('setAccessToken is required');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation is required');
  const root = String(baseUrl || '').replace(/\\/+$/, '');

  async function request(path, { method = 'GET', body, auth = false } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      const token = await getAccessToken();
      if (typeof token !== 'string' || !token.trim()) throw new Error('برای ادامه ابتدا وارد حساب شو.');
      headers.Authorization = 'Bearer ' + token;
    }
    let response;
    try {
      response = await fetchImpl(root + path, {
        method, headers, cache: 'no-store', credentials: 'same-origin',
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
    } catch (cause) {
      const error = new Error('ارتباط با سرور ایران برقرار نشد.');
      error.cause = cause;
      throw error;
    }
    let result;
    try { result = await response.json(); }
    catch { throw new Error('پاسخ سرور ایران قابل خواندن نیست.'); }
    if (!response.ok || result?.success === false) {
      const error = new Error(result?.message || 'درخواست به سرور ایران ناموفق بود.');
      error.status = response.status;
      error.details = result;
      throw error;
    }
    return result;
  }

  async function acceptSession(result) {
    if (typeof result?.token === 'string' && result.token) await setAccessToken(result.token);
    return result;
  }

  return Object.freeze({
    register: async (email, password, displayName) =>
      request('/api/auth/register', { method: 'POST', body: { email, password, displayName } }),
    login: async (email, password) =>
      acceptSession(await request('/api/auth/login', { method: 'POST', body: { email, password } })),
    verifyEmail: async (email, code) =>
      acceptSession(await request('/api/auth/email/verify', { method: 'POST', body: { email, code } })),
    resendVerification: (email) =>
      request('/api/auth/email/resend', { method: 'POST', body: { email } }),
    requestPasswordReset: (email) =>
      request('/api/auth/password-reset/request', { method: 'POST', body: { email } }),
    completePasswordReset: (email, code, newPassword) =>
      request('/api/auth/password-reset/complete', { method: 'POST', body: { email, code, newPassword } }),
    me: () => request('/api/auth/me', { auth: true }),
    getWallet: () => request('/api/wallet', { auth: true }),
    getProfile: () => request('/api/profile', { auth: true }),
    saveProfile: (profile = {}) => { const safe = { ...profile }; delete safe.userId; return request('/api/profile', { method: 'PUT', body: safe, auth: true }); },
    logout: async () => {
      try { return await request('/api/auth/logout', { method: 'POST', body: {}, auth: true }); }
      finally { await setAccessToken(null); }
    }
  });
}
