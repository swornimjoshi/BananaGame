const { verifyAccessToken } = require('../utils/jwt');

/**
 * Middleware to authenticate requests via httpOnly cookie JWT.
 * Enforces explicit algorithm, issuer, audience, expiration, and tokenType checks.
 */
const authenticate = (req, res, next) => {
  const token = req.cookies?.accessToken;

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const decoded = verifyAccessToken(token);
    req.user = decoded;
    return next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      // Client interceptor will call /api/auth/refresh and retry
      return res.status(401).json({ error: 'Token expired', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ error: 'Invalid token' });
  }
};

/**
 * Optional authentication: populates req.user if a valid token exists,
 * but allows guest requests through if not.
 */
const optionalAuth = (req, res, next) => {
  const token = req.cookies?.accessToken;
  if (!token) {
    return next();
  }

  try {
    const decoded = verifyAccessToken(token);
    req.user = decoded;
  } catch {
    // Silently continue for guests with expired or invalid tokens
  }
  return next();
};

module.exports = { authenticate, optionalAuth };
