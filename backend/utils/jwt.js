const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

const ALGORITHM = 'HS256';
const DEFAULT_ISSUER = 'banana-math-api';
const DEFAULT_AUDIENCE = 'banana-math-client';

const getIssuer = () => process.env.JWT_ISSUER || DEFAULT_ISSUER;
const getAudience = () => process.env.JWT_AUDIENCE || DEFAULT_AUDIENCE;

const getAccessSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is required');
  }
  return secret;
};

const getRefreshSecret = () => {
  const secret = process.env.JWT_REFRESH_SECRET;
  if (!secret) {
    throw new Error('JWT_REFRESH_SECRET environment variable is required');
  }
  return secret;
};

/**
 * Validates JWT secrets at startup so insecure configurations fail fast.
 */
const assertJwtConfig = () => {
  const accessSecret = getAccessSecret();
  const refreshSecret = getRefreshSecret();
  if (accessSecret === refreshSecret) {
    throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be distinct values');
  }
  if (process.env.NODE_ENV === 'production' && (accessSecret.length < 32 || refreshSecret.length < 32)) {
    throw new Error('JWT secrets must be at least 32 characters in production');
  }
};

const signAccessToken = (userId) => {
  return jwt.sign(
    { userId, tokenType: 'access' },
    getAccessSecret(),
    {
      algorithm: ALGORITHM,
      expiresIn: process.env.JWT_EXPIRES_IN || '15m',
      issuer: getIssuer(),
      audience: getAudience(),
      subject: String(userId),
      jwtid: uuidv4(),
    }
  );
};

const signRefreshToken = (userId, familyId = uuidv4()) => {
  return jwt.sign(
    { userId, familyId, tokenType: 'refresh' },
    getRefreshSecret(),
    {
      algorithm: ALGORITHM,
      expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
      issuer: getIssuer(),
      audience: getAudience(),
      subject: String(userId),
      jwtid: uuidv4(),
    }
  );
};

const validateVerifiedClaims = (decoded, expectedType) => {
  if (!decoded || typeof decoded !== 'object') {
    const err = new Error('Malformed token payload');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  if (decoded.tokenType !== expectedType) {
    const err = new Error(`Invalid token type: expected ${expectedType}`);
    err.name = 'JsonWebTokenError';
    throw err;
  }
  if (typeof decoded.iat !== 'number' || typeof decoded.exp !== 'number') {
    const err = new Error('Missing required iat or exp claim');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (decoded.iat > nowSec + 60) {
    const err = new Error('Token issued-at (iat) is in the future');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  const userId = Number(decoded.userId);
  if (!Number.isInteger(userId) || userId <= 0 || decoded.sub !== String(userId)) {
    const err = new Error('Invalid subject or userId claim');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  if (expectedType === 'refresh' && (!decoded.familyId || typeof decoded.familyId !== 'string')) {
    const err = new Error('Missing token familyId claim');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

const verifyAccessToken = (token) => {
  const decoded = jwt.verify(token, getAccessSecret(), {
    algorithms: [ALGORITHM],
    issuer: getIssuer(),
    audience: getAudience(),
    ignoreExpiration: false,
    clockTolerance: 5,
  });
  return validateVerifiedClaims(decoded, 'access');
};

const verifyRefreshToken = (token) => {
  const decoded = jwt.verify(token, getRefreshSecret(), {
    algorithms: [ALGORITHM],
    issuer: getIssuer(),
    audience: getAudience(),
    ignoreExpiration: false,
    clockTolerance: 5,
  });
  return validateVerifiedClaims(decoded, 'refresh');
};

module.exports = {
  ALGORITHM,
  getIssuer,
  getAudience,
  assertJwtConfig,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
};

