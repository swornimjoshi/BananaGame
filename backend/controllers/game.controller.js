const { v4: uuidv4 } = require('uuid');
const { pool } = require('../config/db');
const { validationResult } = require('express-validator');
const {
  GRACE_PERIOD_MS,
  MAX_HINTS,
  HINT_PENALTIES,
  validateGameStartParams,
  calculateGameScore,
} = require('../config/gameRules');
const {
  BananaApiError,
  fetchBananaPuzzle,
  fetchBananaImageAsDataUri,
} = require('../services/bananaApi.service');

// ─── Start Game ──────────────────────────────────────────────────────────────

const startGame = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const validation = validateGameStartParams(req.body?.mode, req.body?.difficulty);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    const { mode, difficulty, isPractice, timeLimitSec, timeLimitMs } = validation;
    const userId = req.user.userId;

    // 1. Clean up stale competitive sessions atomically before issuing a new puzzle
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const [staleSessions] = await conn.execute(
        `SELECT id FROM game_sessions
         WHERE user_id = ?
           AND mode != 'practice'
           AND answered_at IS NULL
           AND is_expired = FALSE
           AND TIMESTAMPDIFF(MICROSECOND, started_at, NOW()) / 1000 > (COALESCE(time_limit_ms, 30000) + ?)
         FOR UPDATE`,
        [userId, GRACE_PERIOD_MS]
      );

      if (staleSessions.length > 0) {
        await conn.execute(
          `UPDATE game_sessions
           SET is_expired = TRUE
           WHERE user_id = ?
             AND mode != 'practice'
             AND answered_at IS NULL
             AND is_expired = FALSE
             AND TIMESTAMPDIFF(MICROSECOND, started_at, NOW()) / 1000 > (COALESCE(time_limit_ms, 30000) + ?)`,
          [userId, GRACE_PERIOD_MS]
        );
        await conn.execute(
          `UPDATE user_stats SET current_streak = 0 WHERE user_id = ?`,
          [userId]
        );
      }

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    // 2. Fetch and strictly validate puzzle from external Banana API (before touching DB)
    let apiData;
    try {
      apiData = await fetchBananaPuzzle();
    } catch (err) {
      if (err instanceof BananaApiError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(502).json({ error: 'Failed to reach Banana API' });
    }

    const { question, solution } = apiData;
    const sessionId = uuidv4();
    const imageDataUri = await fetchBananaImageAsDataUri(question);

    // 3. Persist new game session server-side — solution is NEVER returned to client
    await pool.execute(
      `INSERT INTO game_sessions (id, user_id, mode, difficulty, time_limit_ms, question_image_url, solution)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [sessionId, userId, mode, difficulty, timeLimitMs, question, solution]
    );

    return res.json({
      sessionId,
      mode,
      difficulty,
      isPractice,
      questionDataUri: imageDataUri,
      questionUrl: imageDataUri || `/api/game/image/${sessionId}`,
      directQuestionUrl: question,
      timeLimit: timeLimitSec,
      timeLimitMs,
      startedAt: new Date().toISOString(),
    });
  } catch (error) {
    return next(error);
  }
};

// ─── Answer Game (Transactional + Row-Locked) ────────────────────────────────

const answerGame = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { sessionId, answer } = req.body;
    const answerInt = parseInt(answer, 10);

    if (!Number.isInteger(answerInt) || answerInt < 0 || answerInt > 9) {
      return res.status(400).json({ error: 'Answer must be a digit 0-9' });
    }

    const userId = req.user.userId;
    const conn = await pool.getConnection();

    try {
      await conn.beginTransaction();

      // Lock session row first to prevent concurrent/duplicate submissions
      const [sessions] = await conn.execute(
        `SELECT id, mode, difficulty, time_limit_ms, solution, started_at, answered_at, is_expired, hints_used,
                TIMESTAMPDIFF(MICROSECOND, started_at, NOW()) / 1000 AS db_elapsed_ms
         FROM game_sessions
         WHERE id = ? AND user_id = ?
         FOR UPDATE`,
        [sessionId, userId]
      );

      if (sessions.length === 0) {
        await conn.rollback();
        return res.status(404).json({ error: 'Game session not found' });
      }

      const session = sessions[0];
      if (session.answered_at) {
        await conn.rollback();
        return res.status(409).json({ error: 'Question already answered' });
      }
      if (session.is_expired) {
        await conn.rollback();
        return res.status(410).json({ error: 'Session expired', timeExpired: true });
      }

      const isPractice = session.mode === 'practice';

      // Safely calculate elapsed milliseconds using MySQL TIMESTAMPDIFF
      let timeTakenMs = Math.round(Number(session.db_elapsed_ms));
      if (Number.isNaN(timeTakenMs) || timeTakenMs < 0) {
        const jsElapsed = Date.now() - new Date(session.started_at).getTime();
        timeTakenMs = Math.max(0, Number.isNaN(jsElapsed) ? 0 : jsElapsed);
      }
      timeTakenMs = Math.max(0, Math.min(600_000, timeTakenMs));

      // Lock user_stats row consistently after game_sessions to prevent deadlocks
      await conn.execute('INSERT IGNORE INTO user_stats (user_id) VALUES (?)', [userId]);
      const [statsRows] = await conn.execute(
        'SELECT total_score, current_streak, best_streak FROM user_stats WHERE user_id = ? FOR UPDATE',
        [userId]
      );
      const stats = statsRows[0] || { total_score: 0, current_streak: 0, best_streak: 0 };

      // Server-side deadline check for competitive modes (matching session's difficulty timer + grace)
      if (!isPractice) {
        const sessionLimitMs = Number(session.time_limit_ms) > 0 ? Number(session.time_limit_ms) : 30_000;
        const deadlineMs = sessionLimitMs + GRACE_PERIOD_MS;
        if (timeTakenMs > deadlineMs) {
          await conn.execute('UPDATE game_sessions SET is_expired = TRUE WHERE id = ?', [sessionId]);
          await conn.execute('UPDATE user_stats SET current_streak = 0 WHERE user_id = ?', [userId]);
          await conn.commit();
          return res.status(410).json({ error: 'Time expired!', timeExpired: true });
        }
      }

      const isCorrect = answerInt === session.solution;
      const newStreak = isPractice ? stats.current_streak : isCorrect ? stats.current_streak + 1 : 0;
      const newBestStreak = isPractice ? stats.best_streak : Math.max(stats.best_streak, newStreak);

      const scoreData = calculateGameScore({
        isCorrect,
        isPractice,
        timeTakenMs,
        timeLimitMs: session.time_limit_ms,
        newStreak,
        hintsUsed: session.hints_used,
      });

      // Update game session (Practice Mode always records score_earned = 0)
      await conn.execute(
        `UPDATE game_sessions
         SET answered_at = NOW(), is_correct = ?, answer_given = ?, time_taken_ms = ?, score_earned = ?
         WHERE id = ?`,
        [isCorrect, answerInt, timeTakenMs, scoreData.scoreEarned, sessionId]
      );

      let totalScore = Number(stats.total_score) || 0;

      // Only Competitive Modes modify user_stats and global leaderboard scores
      if (!isPractice) {
        await conn.execute(
          `UPDATE user_stats
           SET total_score      = total_score + ?,
               total_games      = total_games + 1,
               correct_answers  = correct_answers + ?,
               current_streak   = ?,
               best_streak      = ?,
               total_time_ms    = total_time_ms + ?,
               last_played      = NOW()
           WHERE user_id = ?`,
          [scoreData.scoreEarned, isCorrect ? 1 : 0, newStreak, newBestStreak, timeTakenMs, userId]
        );
        totalScore += scoreData.scoreEarned;
      }

      await conn.commit();

      const parityWord = session.solution === 0 ? 'zero' : session.solution % 2 === 0 ? 'even' : 'odd';
      const explanation = `In this puzzle, replacing the question mark with ${session.solution} balances the equations. Note that ${session.solution} is an ${parityWord} single-digit number (${session.solution <= 4 ? '0–4' : '5–9'} range).`;

      return res.json({
        correct: isCorrect,
        mode: session.mode,
        difficulty: session.difficulty,
        isPractice,
        correctAnswer: session.solution,
        explanation,
        hintsUsed: Number(session.hints_used) || 0,
        scoreEarned: scoreData.scoreEarned,
        practicePoints: scoreData.practicePoints,
        breakdown: {
          baseScore: scoreData.baseScore,
          timeBonus: scoreData.timeBonus,
          multiplier: scoreData.multiplier,
          hintPenalty: scoreData.hintPenalty,
        },
        timeTakenMs,
        newStreak,
        bestStreak: newBestStreak,
        totalScore,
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

// ─── Request Hint (Transactional 3-Step Progressive Hint System) ─────────────

const requestHint = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { sessionId } = req.body;
    const conn = await pool.getConnection();

    try {
      await conn.beginTransaction();

      const [sessions] = await conn.execute(
        `SELECT id, mode, time_limit_ms, solution, answered_at, is_expired, hints_used,
                TIMESTAMPDIFF(MICROSECOND, started_at, NOW()) / 1000 AS db_elapsed_ms
         FROM game_sessions
         WHERE id = ? AND user_id = ?
         FOR UPDATE`,
        [sessionId, req.user.userId]
      );

      if (sessions.length === 0) {
        await conn.rollback();
        return res.status(404).json({ error: 'Game session not found' });
      }

      const session = sessions[0];
      if (session.answered_at) {
        await conn.rollback();
        return res.status(409).json({ error: 'Question already answered' });
      }
      if (session.is_expired) {
        await conn.rollback();
        return res.status(410).json({ error: 'Session expired', timeExpired: true });
      }

      if (session.mode !== 'practice') {
        const deadlineMs = (Number(session.time_limit_ms) || 30_000) + GRACE_PERIOD_MS;
        if (Number(session.db_elapsed_ms) > deadlineMs) {
          await conn.execute('UPDATE game_sessions SET is_expired = TRUE WHERE id = ?', [sessionId]);
          await conn.execute('UPDATE user_stats SET current_streak = 0 WHERE user_id = ?', [req.user.userId]);
          await conn.commit();
          return res.status(410).json({ error: 'Session expired', timeExpired: true });
        }
      }

      const currentHintsUsed = Number(session.hints_used) || 0;
      if (currentHintsUsed >= MAX_HINTS) {
        await conn.rollback();
        return res.status(400).json({ error: 'Maximum 3 hints already used for this question' });
      }

      const nextStep = currentHintsUsed + 1;
      const sol = session.solution;
      const allDigits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
      const wrongDigits = allDigits.filter((d) => d !== sol);

      const seed = sessionId.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
      const shuffledWrong = [...wrongDigits].sort((a, b) => {
        const hashA = (a * 9301 + 49297 + seed) % 233280;
        const hashB = (b * 9301 + 49297 + seed) % 233280;
        return hashA - hashB;
      });

      let hintTitle = '';
      let hintText = '';
      let eliminatedDigits = [];
      const penalty = HINT_PENALTIES[nextStep];

      if (nextStep === 1) {
        hintTitle = 'Step 1/3: Number Type & Range';
        const parity = sol === 0 ? 'zero (an even number)' : sol % 2 === 0 ? 'an EVEN number' : 'an ODD number';
        const range = sol <= 4 ? 'Low range (0 to 4)' : 'High range (5 to 9)';
        hintText = `The missing digit is ${parity} and is in the ${range}.`;
      } else if (nextStep === 2) {
        hintTitle = 'Step 2/3: Narrow Down';
        eliminatedDigits = shuffledWrong.slice(0, 4).sort((a, b) => a - b);
        const remainingCandidates = allDigits.filter((d) => !eliminatedDigits.includes(d));
        hintText = `Eliminated 4 wrong choices: [${eliminatedDigits.join(', ')}]. Remaining candidates: [${remainingCandidates.join(', ')}].`;
      } else {
        hintTitle = 'Step 3/3: 50/50 Final Showdown';
        const decoy = shuffledWrong[shuffledWrong.length - 1];
        eliminatedDigits = allDigits.filter((d) => d !== sol && d !== decoy).sort((a, b) => a - b);
        const choices = [sol, decoy].sort((a, b) => a - b);
        hintText = `50/50 Chance! The missing digit is definitely either ${choices[0]} or ${choices[1]}!`;
      }

      await conn.execute('UPDATE game_sessions SET hints_used = ? WHERE id = ?', [nextStep, sessionId]);
      await conn.commit();

      return res.json({
        step: nextStep,
        title: hintTitle,
        text: hintText,
        eliminatedDigits,
        penalty,
        remainingHints: MAX_HINTS - nextStep,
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

// ─── Expire Game (Transactional + Row-Locked) ────────────────────────────────

const expireGame = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { sessionId } = req.body;
    const conn = await pool.getConnection();

    try {
      await conn.beginTransaction();

      const [sessions] = await conn.execute(
        `SELECT id, mode, solution, answered_at, is_expired
         FROM game_sessions
         WHERE id = ? AND user_id = ?
         FOR UPDATE`,
        [sessionId, req.user.userId]
      );

      if (sessions.length === 0) {
        await conn.rollback();
        return res.status(404).json({ error: 'Game session not found' });
      }

      const session = sessions[0];
      if (session.mode === 'practice') {
        await conn.rollback();
        return res.status(400).json({ error: 'Practice sessions do not expire' });
      }

      let currentStreak = 0;
      if (!session.answered_at && !session.is_expired) {
        await conn.execute('UPDATE game_sessions SET is_expired = TRUE WHERE id = ?', [sessionId]);
        await conn.execute('UPDATE user_stats SET current_streak = 0 WHERE user_id = ?', [req.user.userId]);
      } else {
        const [stats] = await conn.execute(
          'SELECT current_streak FROM user_stats WHERE user_id = ?',
          [req.user.userId]
        );
        currentStreak = Number(stats[0]?.current_streak) || 0;
      }

      await conn.commit();

      return res.json({
        message: 'Session expired',
        correctAnswer: session.solution,
        currentStreak,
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

// ─── Get Question Image (Proxied to prevent CORS & mixed-content issues) ───

const getQuestionImage = async (req, res) => {
  try {
    const { sessionId } = req.params;
    if (!sessionId) {
      return res.status(400).send('Session ID required');
    }

    const [sessions] = await pool.execute(
      'SELECT question_image_url FROM game_sessions WHERE id = ?',
      [sessionId]
    );

    if (sessions.length === 0) {
      return res.status(404).send('Session not found');
    }

    const imageUrl = sessions[0].question_image_url;

    if (imageUrl.startsWith('data:image/')) {
      const parts = imageUrl.split(',');
      const mime = parts[0].match(/:(.*?);/)?.[1] || 'image/png';
      const imgBuffer = Buffer.from(parts[1], 'base64');
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(imgBuffer);
    }

    const dataUri = await fetchBananaImageAsDataUri(imageUrl, { timeoutMs: 10_000 });
    if (!dataUri) {
      return res.status(502).send('Failed to proxy question image');
    }

    const [meta, b64] = dataUri.split(',');
    const contentType = meta.match(/:(.*?);/)?.[1] || 'image/png';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(Buffer.from(b64, 'base64'));
  } catch {
    return res.status(502).send('Failed to proxy question image');
  }
};

// ─── Daily Challenge Endpoint (Competitive Modes Only) ───────────────────────

const getDailyChallenge = async (req, res, next) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const [leaderboard] = await pool.execute(
      `SELECT u.id AS user_id, u.username, u.display_name, u.avatar, gs.score_earned, gs.time_taken_ms, gs.started_at
       FROM game_sessions gs
       JOIN users u ON gs.user_id = u.id
       WHERE DATE(gs.started_at) = ?
         AND gs.mode != 'practice'
         AND gs.is_correct = TRUE
       ORDER BY gs.score_earned DESC, gs.time_taken_ms ASC
       LIMIT 10`,
      [today]
    );

    return res.json({
      date: today,
      title: `Daily Banana Challenge (${today})`,
      leaderboard: leaderboard.map((row, idx) => ({
        rank: idx + 1,
        userId: row.user_id,
        username: row.username,
        displayName: row.display_name || row.username,
        avatar: row.avatar,
        score: row.score_earned,
        timeTakenMs: row.time_taken_ms,
      })),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = { startGame, answerGame, expireGame, getQuestionImage, requestHint, getDailyChallenge };
