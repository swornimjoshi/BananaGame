const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_access_secret_at_least_32_characters_long';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_at_least_32_characters_long';
process.env.JWT_ISSUER = 'banana-math-api';
process.env.JWT_AUDIENCE = 'banana-math-client';

const {
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} = require('../../utils/jwt');

test('JWT: signs and verifies valid HS256 access and refresh tokens', () => {
  const access = signAccessToken(42);
  const decodedAccess = verifyAccessToken(access);
  assert.equal(decodedAccess.userId, 42);
  assert.equal(decodedAccess.sub, '42');
  assert.equal(decodedAccess.tokenType, 'access');
  assert.equal(decodedAccess.iss, 'banana-math-api');
  assert.equal(decodedAccess.aud, 'banana-math-client');

  const refresh = signRefreshToken(42, 'family-uuid-1');
  const decodedRefresh = verifyRefreshToken(refresh);
  assert.equal(decodedRefresh.userId, 42);
  assert.equal(decodedRefresh.familyId, 'family-uuid-1');
  assert.equal(decodedRefresh.tokenType, 'refresh');
});

test('JWT: rejects wrong issuer or wrong audience', () => {
  const wrongIssuer = jwt.sign(
    { userId: 42, tokenType: 'access' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', issuer: 'evil-issuer', audience: 'banana-math-client', subject: '42', expiresIn: '5m' }
  );
  assert.throws(() => verifyAccessToken(wrongIssuer), /issuer invalid/i);

  const wrongAudience = jwt.sign(
    { userId: 42, tokenType: 'access' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', issuer: 'banana-math-api', audience: 'other-app', subject: '42', expiresIn: '5m' }
  );
  assert.throws(() => verifyAccessToken(wrongAudience), /audience invalid/i);
});

test('JWT: rejects alg=none and mismatched algorithms such as HS512', () => {
  const headerNone = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      userId: 42,
      tokenType: 'access',
      sub: '42',
      iss: 'banana-math-api',
      aud: 'banana-math-client',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
    })
  ).toString('base64url');
  const unsignedToken = `${headerNone}.${payload}.`;
  assert.throws(() => verifyAccessToken(unsignedToken), { name: 'JsonWebTokenError' });

  const forgedNoneWithSig = `${headerNone}.${payload}.fakesig`;
  assert.throws(() => verifyAccessToken(forgedNoneWithSig), /invalid algorithm/i);

  const hs512Token = jwt.sign(
    { userId: 42, tokenType: 'access' },
    process.env.JWT_SECRET,
    { algorithm: 'HS512', issuer: 'banana-math-api', audience: 'banana-math-client', subject: '42', expiresIn: '5m' }
  );
  assert.throws(() => verifyAccessToken(hs512Token), /invalid algorithm/i);
});

test('JWT: rejects expired tokens, future iat, and token-type confusion', () => {
  const expiredToken = jwt.sign(
    { userId: 42, tokenType: 'access', iat: Math.floor(Date.now() / 1000) - 600, exp: Math.floor(Date.now() / 1000) - 60 },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', issuer: 'banana-math-api', audience: 'banana-math-client', subject: '42' }
  );
  assert.throws(() => verifyAccessToken(expiredToken), /expired/i);

  const futureIatToken = jwt.sign(
    { userId: 42, tokenType: 'access', iat: Math.floor(Date.now() / 1000) + 3600, exp: Math.floor(Date.now() / 1000) + 7200 },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', issuer: 'banana-math-api', audience: 'banana-math-client', subject: '42' }
  );
  assert.throws(() => verifyAccessToken(futureIatToken), /future/i);

  // Access token signed with refresh secret still fails tokenType check
  const wrongType = jwt.sign(
    { userId: 42, tokenType: 'access' },
    process.env.JWT_REFRESH_SECRET,
    { algorithm: 'HS256', issuer: 'banana-math-api', audience: 'banana-math-client', subject: '42', expiresIn: '5m' }
  );
  assert.throws(() => verifyRefreshToken(wrongType), /Invalid token type/i);
});
