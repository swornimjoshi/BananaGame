const rateLimit = require('express-rate-limit');

const createLimiter = ({ windowMs, max, message }) =>
  rateLimit({
    windowMs,
    max,
    message: { error: message },
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: false,
  });

// Login & Registration endpoints: prevent brute-force and credential stuffing
const authLimiter = createLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  message: 'Too many authentication attempts, please try again later',
});

// Password reset / change endpoint: strict rate limit
const passwordResetLimiter = createLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  message: 'Too many password reset attempts, please try again later',
});

// Token refresh endpoint: prevent token refresh abuse
const refreshLimiter = createLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30,
  message: 'Too many token refresh requests, please try again later',
});

// Game answer: prevent brute-forcing the 0-9 solution
const gameAnswerLimiter = createLimiter({
  windowMs: 60 * 1000, // 1 minute
  max: 25,
  message: 'Too many answer submissions, slow down!',
});

// Game start: prevent excessive API calls to banana API
const gameStartLimiter = createLimiter({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  message: 'Too many game start requests',
});

// General API limiter
const generalLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 250,
  message: 'Too many requests, please slow down',
});

module.exports = {
  createLimiter,
  authLimiter,
  passwordResetLimiter,
  refreshLimiter,
  gameAnswerLimiter,
  gameStartLimiter,
  generalLimiter,
};
