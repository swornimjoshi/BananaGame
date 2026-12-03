const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/db');
const { validationResult } = require('express-validator');
const {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} = require('../utils/jwt');
const {
  REFRESH_MAX_AGE_MS,
  setAuthCookies,
  clearAuthCookies,
  clearCsrfCookie,
} = require('../utils/cookies');
const { issueCsrfToken } = require('../middleware/csrf.middleware');

const AVATAR_OPTIONS = ['🍌', '🐒', '🦍', '🌴', '🦁', '🐯', '🦊', '🐸', '🐧', '🦄', '🎮', '🏆', '⭐', '🔥', '💎'];
// Pre-computed dummy hash for timing-safe login comparison when user does not exist
const DUMMY_BCRYPT_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKcEe.W0fQ8zA1l3mL1pB8p5dU1X6z5X0x4eW';

/** SHA-256 hash — used to store refresh tokens in DB (tokens require exact lookup) */
const hashToken = (token) =>
  crypto.createHash('sha256').update(token).digest('hex');

const issueSessionTokens = async (conn, userId, familyId = uuidv4()) => {
  const accessToken = signAccessToken(userId);
  const refreshToken = signRefreshToken(userId, familyId);
  const expiresAt = new Date(Date.now() + REFRESH_MAX_AGE_MS);

  await conn.execute(
    `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
     VALUES (?, ?, ?, ?)`,
    [userId, hashToken(refreshToken), familyId, expiresAt]
  );

  return { accessToken, refreshToken, familyId };
};

// ─── CSRF Token Endpoint ─────────────────────────────────────────────────────

const getCsrfToken = (req, res) => {
  const csrfToken = issueCsrfToken(req, res);
  return res.json({ csrfToken });
};

// ─── Register ────────────────────────────────────────────────────────────────

const register = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { username, email, password, displayName, avatar } = req.body;
    const selectedAvatar = AVATAR_OPTIONS.includes(avatar) ? avatar : '🍌';
    const passwordHash = await bcrypt.hash(password, 12);

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const [result] = await conn.execute(
        'INSERT INTO users (username, email, password_hash, display_name, avatar) VALUES (?, ?, ?, ?, ?)',
        [username.toLowerCase(), email.toLowerCase(), passwordHash, displayName || username, selectedAvatar]
      );

      const userId = result.insertId;
      await conn.execute('INSERT INTO user_stats (user_id) VALUES (?)', [userId]);

      const { accessToken, refreshToken } = await issueSessionTokens(conn, userId);
      await conn.commit();

      setAuthCookies(res, accessToken, refreshToken);
      const csrfToken = issueCsrfToken(req, res, { forceRotate: true });

      return res.status(201).json({
        message: 'Registration successful',
        csrfToken,
        user: {
          id: userId,
          username: username.toLowerCase(),
          email: email.toLowerCase(),
          displayName: displayName || username,
          avatar: selectedAvatar,
        },
      });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (error) {
    return next(error);
  }
};

// ─── Login ────────────────────────────────────────────────────────────────────

const login = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { email, password } = req.body;

    const [rows] = await pool.execute(
      'SELECT id, username, email, password_hash, display_name, avatar FROM users WHERE email = ?',
      [email.toLowerCase()]
    );

    if (rows.length === 0) {
      // Perform dummy bcrypt compare to avoid email-enumeration timing side channel
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const { accessToken, refreshToken } = await issueSessionTokens(conn, user.id);
      await conn.commit();

      setAuthCookies(res, accessToken, refreshToken);
      const csrfToken = issueCsrfToken(req, res, { forceRotate: true });

      return res.json({
        message: 'Login successful',
        csrfToken,
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          displayName: user.display_name,
          avatar: user.avatar,
        },
      });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (error) {
    return next(error);
  }
};

// ─── Logout ──────────────────────────────────────────────────────────────────

const logout = async (req, res, next) => {
  try {
    const token = req.cookies?.refreshToken;
    if (token) {
      const tokenHash = hashToken(token);
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.execute(
          'SELECT family_id FROM refresh_tokens WHERE token_hash = ? FOR UPDATE',
          [tokenHash]
        );
        if (rows.length > 0) {
          await conn.execute(
            `UPDATE refresh_tokens
             SET revoked_at = COALESCE(revoked_at, NOW()),
                 revocation_reason = COALESCE(revocation_reason, 'logout')
             WHERE family_id = ? AND revoked_at IS NULL`,
            [rows[0].family_id]
          );
        }
        await conn.commit();
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    }

    clearAuthCookies(res);
    clearCsrfCookie(res);
    return res.json({ message: 'Logged out successfully' });
  } catch (error) {
    clearAuthCookies(res);
    clearCsrfCookie(res);
    return next(error);
  }
};

// ─── Refresh (with Rotation & Reuse Detection) ───────────────────────────────

const refresh = async (req, res, next) => {
  try {
    const token = req.cookies?.refreshToken;
    if (!token) {
      return res.status(401).json({ error: 'Refresh token required' });
    }

    let decoded;
    try {
      decoded = verifyRefreshToken(token);
    } catch {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Invalid refresh token' });
    }

    const tokenHash = hashToken(token);
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const [rows] = await conn.execute(
        `SELECT id, user_id, family_id, revoked_at, expires_at
         FROM refresh_tokens
         WHERE token_hash = ?
         FOR UPDATE`,
        [tokenHash]
      );

      if (rows.length === 0) {
        // If decoded contained a familyId from a forged/evicted token, revoke that family defensively
        await conn.execute(
          `UPDATE refresh_tokens
           SET revoked_at = NOW(), revocation_reason = 'unknown_token_family_revoke'
           WHERE family_id = ? AND user_id = ? AND revoked_at IS NULL`,
          [decoded.familyId, decoded.userId]
        );
        await conn.commit();
        clearAuthCookies(res);
        return res.status(401).json({ error: 'Refresh token invalid or revoked', code: 'TOKEN_REVOKED' });
      }

      const tokenRecord = rows[0];

      if (Number(tokenRecord.user_id) !== Number(decoded.userId)) {
        await conn.rollback();
        clearAuthCookies(res);
        return res.status(401).json({ error: 'Invalid refresh token ownership' });
      }

      // Reuse detection: token was already rotated or revoked!
      if (tokenRecord.revoked_at !== null) {
        await conn.execute(
          `UPDATE refresh_tokens
           SET revoked_at = NOW(), revocation_reason = 'reuse_detected'
           WHERE family_id = ? AND revoked_at IS NULL`,
          [tokenRecord.family_id]
        );
        await conn.commit();
        clearAuthCookies(res);
        return res.status(401).json({
          error: 'Refresh token reuse detected. Session revoked for security.',
          code: 'TOKEN_REUSE_DETECTED',
        });
      }

      // Expiration check
      if (new Date(tokenRecord.expires_at).getTime() <= Date.now()) {
        await conn.execute(
          `UPDATE refresh_tokens
           SET revoked_at = NOW(), revocation_reason = 'expired'
           WHERE id = ?`,
          [tokenRecord.id]
        );
        await conn.commit();
        clearAuthCookies(res);
        return res.status(401).json({ error: 'Refresh token expired', code: 'REFRESH_EXPIRED' });
      }

      // Rotate: mark current token revoked with replaced_by_hash and issue new pair in same family
      const accessToken = signAccessToken(decoded.userId);
      const newRefresh = signRefreshToken(decoded.userId, tokenRecord.family_id);
      const newHash = hashToken(newRefresh);
      const newExpiresAt = new Date(Date.now() + REFRESH_MAX_AGE_MS);

      await conn.execute(
        `UPDATE refresh_tokens
         SET revoked_at = NOW(), replaced_by_hash = ?, revocation_reason = 'rotated'
         WHERE id = ?`,
        [newHash, tokenRecord.id]
      );

      await conn.execute(
        `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
         VALUES (?, ?, ?, ?)`,
        [decoded.userId, newHash, tokenRecord.family_id, newExpiresAt]
      );

      await conn.commit();

      setAuthCookies(res, accessToken, newRefresh);
      const csrfToken = issueCsrfToken(req, res);
      return res.json({ message: 'Tokens refreshed', csrfToken });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (error) {
    return next(error);
  }
};

// ─── Change Password (Authenticated Reset + Session Revocation) ───────────────

const changePassword = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { currentPassword, newPassword } = req.body;
    if (currentPassword === newPassword) {
      return res.status(400).json({ error: 'New password must differ from current password' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const [rows] = await conn.execute(
        'SELECT id, password_hash FROM users WHERE id = ? FOR UPDATE',
        [req.user.userId]
      );

      if (rows.length === 0) {
        await conn.rollback();
        return res.status(404).json({ error: 'User not found' });
      }

      const valid = await bcrypt.compare(currentPassword, rows[0].password_hash);
      if (!valid) {
        await conn.rollback();
        return res.status(401).json({ error: 'Current password is incorrect' });
      }

      const newHash = await bcrypt.hash(newPassword, 12);
      await conn.execute('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, req.user.userId]);

      // Revoke all active refresh token families for this user
      await conn.execute(
        `UPDATE refresh_tokens
         SET revoked_at = NOW(), revocation_reason = 'password_changed'
         WHERE user_id = ? AND revoked_at IS NULL`,
        [req.user.userId]
      );

      // Issue a fresh session token family for the current user
      const { accessToken, refreshToken } = await issueSessionTokens(conn, req.user.userId);
      await conn.commit();

      setAuthCookies(res, accessToken, refreshToken);
      const csrfToken = issueCsrfToken(req, res, { forceRotate: true });

      return res.json({ message: 'Password updated and prior sessions revoked', csrfToken });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (error) {
    return next(error);
  }
};

// ─── Me ──────────────────────────────────────────────────────────────────────

const me = async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      'SELECT id, username, email, display_name, avatar, created_at FROM users WHERE id = ?',
      [req.user.userId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    const u = rows[0];
    return res.json({
      id: u.id,
      username: u.username,
      email: u.email,
      displayName: u.display_name,
      avatar: u.avatar,
      createdAt: u.created_at,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  getCsrfToken,
  register,
  login,
  logout,
  refresh,
  changePassword,
  me,
  AVATAR_OPTIONS,
  hashToken,
};
