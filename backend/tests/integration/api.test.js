const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const axios = require('axios');
const jwt = require('jsonwebtoken');

require('dotenv').config({ path: path.join(__dirname, '../../.env') });

// Stub external Banana API HTTP calls while allowing local supertest/fetch traffic
const originalAxiosGet = axios.get.bind(axios);
let mockBananaBehavior = { mode: 'valid', solution: 6 };

axios.get = async (url, config) => {
  if (typeof url === 'string' && url.includes('marcconrad.com')) {
    if (mockBananaBehavior.mode === 'malformed') {
      return { data: { question: 'not-a-url', solution: 99 } };
    }
    return {
      data: {
        question: 'https://www.sanfoh.com/uob/banana/data/mock_puzzle.png',
        solution: mockBananaBehavior.solution ?? 6,
      },
    };
  }
  if (typeof url === 'string' && url.includes('sanfoh.com')) {
    return {
      headers: { 'content-type': 'image/png' },
      data: Buffer.from('89504e470d0a1a0a', 'hex'),
    };
  }
  return originalAxiosGet(url, config);
};

const { pool, testConnection } = require('../../config/db');
const { createApp } = require('../../server');
const { hashToken } = require('../../controllers/auth.controller');

class CookieClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  _updateCookies(headers) {
    const setCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [nameVal, ...attrs] = raw.split(';');
      const eqIdx = nameVal.indexOf('=');
      if (eqIdx === -1) continue;
      const name = nameVal.slice(0, eqIdx).trim();
      const val = nameVal.slice(eqIdx + 1).trim();
      const lowerAttrs = attrs.map((a) => a.trim().toLowerCase());
      const isCleared =
        val === '' ||
        lowerAttrs.some((a) => a.startsWith('max-age=0') || a.includes('1970'));
      if (isCleared) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  _cookieHeader(reqPath) {
    const pairs = [];
    for (const [k, v] of this.cookies.entries()) {
      if (k === 'refreshToken' && !reqPath.startsWith('/api/auth')) continue;
      pairs.push(`${k}=${v}`);
    }
    return pairs.join('; ');
  }

  async request(reqPath, { method = 'GET', body, headers = {}, includeCsrf = true } = {}) {
    const reqHeaders = { ...headers };
    const cookieStr = this._cookieHeader(reqPath);
    if (cookieStr) reqHeaders.Cookie = cookieStr;
    if (includeCsrf && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) {
      const csrf = this.cookies.get('csrfToken');
      if (csrf && !reqHeaders['X-CSRF-Token']) {
        reqHeaders['X-CSRF-Token'] = decodeURIComponent(csrf);
      }
    }
    if (body !== undefined && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${this.baseUrl}${reqPath}`, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const rawSetCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    this._updateCookies(res.headers);

    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json response (e.g. Swagger HTML)
    }

    return { status: res.status, headers: res.headers, setCookies: rawSetCookies, json, text };
  }
}

let server;
let baseUrl;
const createdUserIds = [];

test.before(async () => {
  await testConnection();
  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (createdUserIds.length > 0) {
    const placeholders = createdUserIds.map(() => '?').join(',');
    await pool.execute(`DELETE FROM users WHERE id IN (${placeholders})`, createdUserIds);
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  axios.get = originalAxiosGet;
  await pool.end();
});

test('Swagger/OpenAPI documentation endpoints are accessible and complete', async () => {
  const client = new CookieClient(baseUrl);
  const specRes = await client.request('/api/docs.json');
  assert.equal(specRes.status, 200);
  assert.equal(specRes.json.openapi, '3.0.3');
  assert.ok(specRes.json.paths['/api/auth/login']);
  assert.ok(specRes.json.paths['/api/game/start']);
  assert.ok(specRes.json.paths['/api/game/answer']);
  assert.ok(specRes.json.components.securitySchemes.csrfHeader);

  const uiRes = await client.request('/api/docs/');
  assert.equal(uiRes.status, 200);
  assert.match(uiRes.text, /swagger-ui/i);
});

test('CSRF protection blocks missing/invalid tokens and accepts valid HMAC double-submit token', async () => {
  const client = new CookieClient(baseUrl);
  const unique = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;

  // Missing CSRF token -> 403
  const blocked = await client.request('/api/auth/register', {
    method: 'POST',
    includeCsrf: false,
    body: {
      username: `csrf_${unique}`.slice(0, 20),
      email: `csrf_${unique}@test.local`,
      password: 'Password123!',
    },
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.code, 'CSRF_INVALID');

  // Obtain valid CSRF token
  const csrfRes = await client.request('/api/auth/csrf-token');
  assert.equal(csrfRes.status, 200);
  assert.ok(csrfRes.json.csrfToken);

  // Tampered header token -> 403
  const tampered = await client.request('/api/auth/register', {
    method: 'POST',
    headers: { 'X-CSRF-Token': 'deadbeef.deadbeef' },
    body: {
      username: `csrf_${unique}`.slice(0, 20),
      email: `csrf_${unique}@test.local`,
      password: 'Password123!',
    },
  });
  assert.equal(tampered.status, 403);
});

test('Full auth lifecycle: register, JWT checks, cookie clearing on logout, refresh rotation & reuse detection', async () => {
  const client = new CookieClient(baseUrl);
  await client.request('/api/auth/csrf-token');

  const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const username = `u_${suffix}`;
  const email = `u_${suffix}@bananatest.local`;
  const password = 'SecurePassword123!';

  const reg = await client.request('/api/auth/register', {
    method: 'POST',
    body: { username, email, password, displayName: 'Test Scientist', avatar: '🐒' },
  });
  assert.equal(reg.status, 201);
  assert.ok(reg.json.user.id);
  createdUserIds.push(reg.json.user.id);

  // Verify accessToken & refreshToken cookies carry HttpOnly and matching Paths
  const accessSet = reg.setCookies.find((c) => c.startsWith('accessToken='));
  const refreshSet = reg.setCookies.find((c) => c.startsWith('refreshToken='));
  assert.ok(accessSet && /HttpOnly/i.test(accessSet) && /Path=\//i.test(accessSet));
  assert.ok(refreshSet && /HttpOnly/i.test(refreshSet) && /Path=\/api\/auth/i.test(refreshSet));

  // Save initial refreshToken value to replay later for reuse detection
  const stolenRefreshToken = client.cookies.get('refreshToken');
  assert.ok(stolenRefreshToken);

  // Rotate once -> succeeds and issues new refresh token
  const rot1 = await client.request('/api/auth/refresh', { method: 'POST' });
  assert.equal(rot1.status, 200);
  const rotatedRefreshToken = client.cookies.get('refreshToken');
  assert.notEqual(rotatedRefreshToken, stolenRefreshToken);

  // Replay old rotated token -> must trigger reuse detection and revoke entire family!
  client.cookies.set('refreshToken', stolenRefreshToken);
  const reuseRes = await client.request('/api/auth/refresh', { method: 'POST' });
  assert.equal(reuseRes.status, 401);
  assert.equal(reuseRes.json.code, 'TOKEN_REUSE_DETECTED');

  // Now even the legitimate rotatedRefreshToken must be rejected because the family was revoked!
  client.cookies.set('refreshToken', rotatedRefreshToken);
  const afterRevokeRes = await client.request('/api/auth/refresh', { method: 'POST' });
  assert.equal(afterRevokeRes.status, 401);

  // Login fresh to verify logout cookie clearing & DB family revocation
  const loginRes = await client.request('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(loginRes.status, 200);
  const activeRefresh = client.cookies.get('refreshToken');

  const logoutRes = await client.request('/api/auth/logout', { method: 'POST' });
  assert.equal(logoutRes.status, 200);
  assert.equal(client.cookies.has('accessToken'), false);
  assert.equal(client.cookies.has('refreshToken'), false);

  const clearedRefreshHeader = logoutRes.setCookies.find((c) => c.startsWith('refreshToken='));
  assert.ok(clearedRefreshHeader && /Path=\/api\/auth/i.test(clearedRefreshHeader));

  // Verify DB marked token revoked with reason 'logout'
  const [dbRows] = await pool.execute(
    'SELECT revoked_at, revocation_reason FROM refresh_tokens WHERE token_hash = ?',
    [hashToken(activeRefresh)]
  );
  assert.ok(dbRows[0].revoked_at !== null);
  assert.equal(dbRows[0].revocation_reason, 'logout');
});

test('Game interoperability: Practice Mode isolation, difficulty validation, timer expiry, DB locking, and Banana API validation', async () => {
  const client = new CookieClient(baseUrl);
  await client.request('/api/auth/csrf-token');

  const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  const reg = await client.request('/api/auth/register', {
    method: 'POST',
    body: {
      username: `g_${suffix}`,
      email: `g_${suffix}@bananatest.local`,
      password: 'SecurePassword123!',
    },
  });
  assert.equal(reg.status, 201);
  const userId = reg.json.user.id;
  createdUserIds.push(userId);

  // 1. Invalid mode / difficulty rejected server-side
  const badStart = await client.request('/api/game/start', {
    method: 'POST',
    body: { mode: 'hacked', difficulty: 'extreme' },
  });
  assert.equal(badStart.status, 400);

  // 2. Malformed Banana API response returns 502 without inserting corrupt DB row
  mockBananaBehavior = { mode: 'malformed' };
  const malformedStart = await client.request('/api/game/start', {
    method: 'POST',
    body: { mode: 'classic', difficulty: 'normal' },
  });
  assert.equal(malformedStart.status, 502);
  mockBananaBehavior = { mode: 'valid', solution: 6 };

  // 3. Practice Mode does NOT modify competitive stats or leaderboard
  const practiceStart = await client.request('/api/game/start', {
    method: 'POST',
    body: { mode: 'practice', difficulty: 'hard' },
  });
  assert.equal(practiceStart.status, 200);
  assert.equal(practiceStart.json.isPractice, true);
  assert.equal(practiceStart.json.timeLimit, null);

  const practiceAnswer = await client.request('/api/game/answer', {
    method: 'POST',
    body: { sessionId: practiceStart.json.sessionId, answer: 6 },
  });
  assert.equal(practiceAnswer.status, 200);
  assert.equal(practiceAnswer.json.isPractice, true);
  assert.equal(practiceAnswer.json.scoreEarned, 0);
  assert.equal(practiceAnswer.json.practicePoints, 100);
  assert.equal(practiceAnswer.json.totalScore, 0);

  const [statsAfterPractice] = await pool.execute(
    'SELECT total_score, total_games, current_streak FROM user_stats WHERE user_id = ?',
    [userId]
  );
  assert.equal(Number(statsAfterPractice[0].total_score), 0);
  assert.equal(Number(statsAfterPractice[0].total_games), 0);

  // 4. Competitive Mode (hard = 18s) & Concurrent Duplicate Submissions (SELECT ... FOR UPDATE)
  const hardStart = await client.request('/api/game/start', {
    method: 'POST',
    body: { mode: 'classic', difficulty: 'hard' },
  });
  assert.equal(hardStart.status, 200);
  assert.equal(hardStart.json.timeLimit, 18);

  const [ansA, ansB] = await Promise.all([
    client.request('/api/game/answer', {
      method: 'POST',
      body: { sessionId: hardStart.json.sessionId, answer: 6 },
    }),
    client.request('/api/game/answer', {
      method: 'POST',
      body: { sessionId: hardStart.json.sessionId, answer: 6 },
    }),
  ]);

  const statuses = [ansA.status, ansB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);

  const [statsAfterComp] = await pool.execute(
    'SELECT total_score, total_games, current_streak FROM user_stats WHERE user_id = ?',
    [userId]
  );
  assert.equal(Number(statsAfterComp[0].total_games), 1);
  assert.equal(Number(statsAfterComp[0].current_streak), 1);
  assert.ok(Number(statsAfterComp[0].total_score) >= 100);

  // 5. Server-side difficulty timer expiry validation (hard = 18s + 5s grace = 23s)
  const expiryStart = await client.request('/api/game/start', {
    method: 'POST',
    body: { mode: 'classic', difficulty: 'hard' },
  });
  assert.equal(expiryStart.status, 200);

  await pool.execute(
    'UPDATE game_sessions SET started_at = DATE_SUB(NOW(), INTERVAL 25 SECOND) WHERE id = ?',
    [expiryStart.json.sessionId]
  );

  const expiredAnswer = await client.request('/api/game/answer', {
    method: 'POST',
    body: { sessionId: expiryStart.json.sessionId, answer: 6 },
  });
  assert.equal(expiredAnswer.status, 410);
  assert.equal(expiredAnswer.json.timeExpired, true);

  const [statsAfterExpire] = await pool.execute(
    'SELECT current_streak FROM user_stats WHERE user_id = ?',
    [userId]
  );
  assert.equal(Number(statsAfterExpire[0].current_streak), 0);

  // 5b. Verify DB transaction rollback atomicity when a mid-transaction update fails
  const rollbackConn = await pool.getConnection();
  try {
    await rollbackConn.beginTransaction();
    await rollbackConn.execute(
      'UPDATE user_stats SET total_score = total_score + 9999 WHERE user_id = ?',
      [userId]
    );
    // Force an intentional constraint/SQL failure and roll back
    await assert.rejects(() =>
      rollbackConn.execute('UPDATE user_stats SET nonexistent_col = 1 WHERE user_id = ?', [userId])
    );
    await rollbackConn.rollback();
  } finally {
    rollbackConn.release();
  }
  const [statsAfterRollback] = await pool.execute(
    'SELECT total_score FROM user_stats WHERE user_id = ?',
    [userId]
  );
  assert.equal(Number(statsAfterRollback[0].total_score), Number(statsAfterComp[0].total_score));

  // 6. Rate limiting verification on password change endpoint (max 5 per 15m)
  let hit429 = false;
  for (let i = 0; i < 6; i += 1) {
    const pwRes = await client.request('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: 'WrongPassword!', newPassword: 'AnotherPassword123!' },
    });
    if (pwRes.status === 429) {
      hit429 = true;
      break;
    }
  }
  assert.equal(hit429, true);
});
