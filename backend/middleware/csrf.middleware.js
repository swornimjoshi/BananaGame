const crypto = require('crypto');
const { getCsrfCookieOptions } = require('../utils/cookies');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const getCsrfSecret = () => {
  const secret = process.env.CSRF_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('CSRF_SECRET or JWT_SECRET is required in production');
    }
    return 'dev-csrf-fallback-secret';
  }
  return secret;
};

const signCsrfNonce = (nonce) => {
  return crypto.createHmac('sha256', getCsrfSecret()).update(nonce).digest('hex');
};

const generateCsrfToken = () => {
  const nonce = crypto.randomBytes(32).toString('hex');
  const signature = signCsrfNonce(nonce);
  return `${nonce}.${signature}`;
};

const verifyCsrfTokenFormat = (token) => {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [nonce, signature] = parts;
  if (!/^[a-f0-9]{64}$/i.test(nonce) || !/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }
  const expectedSig = signCsrfNonce(nonce);
  const sigBuf = Buffer.from(signature, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expectedBuf);
};

/**
 * Issues or refreshes the CSRF double-submit token cookie and returns the token string.
 */
const issueCsrfToken = (req, res, { forceRotate = false } = {}) => {
  const existing = req.cookies?.csrfToken;
  if (!forceRotate && verifyCsrfTokenFormat(existing)) {
    return existing;
  }
  const token = generateCsrfToken();
  res.cookie('csrfToken', token, getCsrfCookieOptions());
  return token;
};

/**
 * Express middleware enforcing HMAC-signed Double-Submit Cookie CSRF protection
 * on all state-changing HTTP requests.
 */
const csrfProtection = (req, res, next) => {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    return next();
  }

  const cookieToken = req.cookies?.csrfToken;
  const headerToken = req.get('X-CSRF-Token') || req.get('x-csrf-token');

  if (!cookieToken || !headerToken) {
    return res.status(403).json({
      error: 'CSRF token missing',
      code: 'CSRF_INVALID',
    });
  }

  if (!verifyCsrfTokenFormat(cookieToken) || !verifyCsrfTokenFormat(headerToken)) {
    return res.status(403).json({
      error: 'Invalid CSRF token signature',
      code: 'CSRF_INVALID',
    });
  }

  const cookieBuf = Buffer.from(cookieToken, 'utf8');
  const headerBuf = Buffer.from(headerToken, 'utf8');
  if (cookieBuf.length !== headerBuf.length || !crypto.timingSafeEqual(cookieBuf, headerBuf)) {
    return res.status(403).json({
      error: 'CSRF token mismatch',
      code: 'CSRF_INVALID',
    });
  }

  return next();
};

module.exports = {
  generateCsrfToken,
  verifyCsrfTokenFormat,
  issueCsrfToken,
  csrfProtection,
};
