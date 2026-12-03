/**
 * Centralized Server-Side Game Rules & Scoring Configuration.
 * Both backend validation and frontend timer expectations align with these constants.
 */

const GAME_MODES = Object.freeze(['classic', 'round', 'lives', 'practice']);

const DIFFICULTIES = Object.freeze({
  easy: Object.freeze({ id: 'easy', label: 'Easy', timeLimitSec: 45, timeLimitMs: 45_000 }),
  normal: Object.freeze({ id: 'normal', label: 'Normal', timeLimitSec: 30, timeLimitMs: 30_000 }),
  hard: Object.freeze({ id: 'hard', label: 'Hard', timeLimitSec: 18, timeLimitMs: 18_000 }),
});

const GRACE_PERIOD_MS = 5_000;
const MAX_HINTS = 3;
const HINT_PENALTIES = Object.freeze({
  1: 15,
  2: 35,
  3: 60,
});

/**
 * Validates mode and difficulty parameters on the server.
 * Defaults omitted values to classic / normal, but rejects invalid values.
 */
const validateGameStartParams = (rawMode, rawDifficulty) => {
  const mode = rawMode === undefined || rawMode === null || rawMode === '' ? 'classic' : String(rawMode).trim();
  const difficulty =
    rawDifficulty === undefined || rawDifficulty === null || rawDifficulty === ''
      ? 'normal'
      : String(rawDifficulty).trim();

  if (!GAME_MODES.includes(mode)) {
    return {
      valid: false,
      error: `Invalid game mode '${mode}'. Allowed modes: ${GAME_MODES.join(', ')}`,
    };
  }

  const diffConfig = DIFFICULTIES[difficulty];
  if (!diffConfig) {
    return {
      valid: false,
      error: `Invalid difficulty '${difficulty}'. Allowed difficulties: ${Object.keys(DIFFICULTIES).join(', ')}`,
    };
  }

  const isPractice = mode === 'practice';
  return {
    valid: true,
    mode,
    difficulty: diffConfig.id,
    isPractice,
    timeLimitSec: isPractice ? null : diffConfig.timeLimitSec,
    timeLimitMs: isPractice ? null : diffConfig.timeLimitMs,
    deadlineMs: isPractice ? null : diffConfig.timeLimitMs + GRACE_PERIOD_MS,
  };
};

/**
 * Computes score separately for Practice Mode vs Competitive Modes.
 * Practice Mode never awards competitive points or updates leaderboard stats.
 */
const calculateGameScore = ({
  isCorrect,
  isPractice,
  timeTakenMs,
  timeLimitMs,
  newStreak,
  hintsUsed,
}) => {
  if (!isCorrect) {
    return {
      baseScore: 0,
      timeBonus: 0,
      multiplier: 1,
      hintPenalty: 0,
      scoreEarned: 0,
      practicePoints: 0,
    };
  }

  const hintsCount = Number(hintsUsed) || 0;
  const hintPenalty = HINT_PENALTIES[Math.min(MAX_HINTS, hintsCount)] || 0;

  if (isPractice) {
    // Separate scoring for Practice Mode: gives non-competitive feedback only
    const practicePoints = Math.max(10, 100 - hintPenalty);
    return {
      baseScore: 0,
      timeBonus: 0,
      multiplier: 1,
      hintPenalty,
      scoreEarned: 0,
      practicePoints,
    };
  }

  const effectiveLimitMs = Number(timeLimitMs) > 0 ? Number(timeLimitMs) : DIFFICULTIES.normal.timeLimitMs;
  const baseScore = 100;
  const timeBonus = Math.floor(50 * Math.max(0, 1 - timeTakenMs / effectiveLimitMs));

  let multiplier = 1;
  if (newStreak >= 10) multiplier = 3;
  else if (newStreak >= 6) multiplier = 2;
  else if (newStreak >= 3) multiplier = 1.5;

  const grossScore = Math.floor((baseScore + timeBonus) * multiplier);
  const scoreEarned = Math.max(10, grossScore - hintPenalty);

  return {
    baseScore,
    timeBonus,
    multiplier,
    hintPenalty,
    scoreEarned,
    practicePoints: 0,
  };
};

module.exports = {
  GAME_MODES,
  DIFFICULTIES,
  GRACE_PERIOD_MS,
  MAX_HINTS,
  HINT_PENALTIES,
  validateGameStartParams,
  calculateGameScore,
};

