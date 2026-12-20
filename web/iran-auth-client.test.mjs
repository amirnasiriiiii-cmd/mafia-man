import test from 'node:test';
import assert from 'node:assert/strict';
import { createIranAuthClient } from './iran-auth-client.mjs';

function response(status, data) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

test('email registration uses native VPS endpoint without Appwrite headers', async () => {
  let request;
  const api = createIranAuthClient({
    fetchImpl: async (url, options) => { request = { url, options }; return response(201, { success: true, verificationRequired: true }); }
  });
  const result = await api.register('player@example.com', 'long-password', 'Player');
  assert.equal(result.verificationRequired, true);
  assert.equal(request.url, '/api/auth/register');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers['X-Appwrite-Project'], undefined);
  assert.deepEqual(JSON.parse(request.options.body), { email: 'player@example.com', password: 'long-password', displayName: 'Player' });
});

test('login and email verification persist only the returned VPS bearer token', async () => {
  const saved = [];
  let endpoint = '';
  const api = createIranAuthClient({
    setAccessToken: async token => saved.push(token),
    fetchImpl: async url => { endpoint = url; return response(200, { success: true, token: 'iran-session', user: { id: 'u1' } }); }
  });
  await api.login('player@example.com', 'password');
  assert.equal(endpoint, '/api/auth/login');
  await api.verifyEmail('player@example.com', '12345678');
  assert.deepEqual(saved, ['iran-session', 'iran-session']);
});

test('authenticated profile request uses bearer token and no client user id', async () => {
  let request;
  const api = createIranAuthClient({
    getAccessToken: async () => 'verified-token',
    fetchImpl: async (url, options) => { request = { url, options }; return response(200, { success: true, profile: {} }); }
  });
  await api.saveProfile({ firstName: 'A', userId: 'spoofed' });
  assert.equal(request.url, '/api/profile');
  assert.equal(request.options.headers.Authorization, 'Bearer verified-token');
  assert.equal(JSON.parse(request.options.body).userId, undefined);
});

test('authenticated endpoints refuse missing token before network access', async () => {
  const api = createIranAuthClient({ fetchImpl: async () => { throw new Error('unexpected network'); } });
  await assert.rejects(api.me(), /ابتدا وارد حساب/);
});

test('logout clears the local token even when the server rejects the request', async () => {
  const cleared = [];
  const api = createIranAuthClient({
    getAccessToken: async () => 'expired-token',
    setAccessToken: async token => cleared.push(token),
    fetchImpl: async () => response(401, { success: false, message: 'نشست معتبر نیست.' })
  });
  await assert.rejects(api.logout(), /نشست معتبر نیست/);
  assert.deepEqual(cleared, [null]);
});

test('base URL removes trailing slashes before appending API paths', async () => {
  let requestedUrl = '';
  const api = createIranAuthClient({
    baseUrl: 'https://api.example.test///',
    fetchImpl: async url => {
      requestedUrl = url;
      return response(200, { success: true });
    }
  });

  await api.register('player@example.com', 'long-password', 'Player');

  assert.equal(requestedUrl, 'https://api.example.test/api/auth/register');
});
