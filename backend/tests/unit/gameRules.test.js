const test = require('node:test');
const assert = require('node:assert/strict');

const { validateGameStartParams, calculateGameScore } = require('../../config/gameRules');

test('GameRules: validates modes and difficulty timers consistently', () => {
  const defaultParams = validateGameStartParams(undefined, undefined);
  assert.equal(defaultParams.valid, true);
  assert.equal(defaultParams.mode, 'classic');
  assert.equal(defaultParams.difficulty, 'normal');
  assert.equal(defaultParams.timeLimitSec, 30);

  const easy = validateGameStartParams('round', 'easy');
  assert.equal(easy.valid, true);
  assert.equal(easy.timeLimitSec, 45);
  assert.equal(easy.deadlineMs, 50_000);

  const hard = validateGameStartParams('lives', 'hard');
  assert.equal(hard.valid, true);
  assert.equal(hard.timeLimitSec, 18);
  assert.equal(hard.deadlineMs, 23_000);

  const practice = validateGameStartParams('practice', 'hard');
  assert.equal(practice.valid, true);
  assert.equal(practice.isPractice, true);
  assert.equal(practice.timeLimitSec, null);
  assert.equal(practice.deadlineMs, null);

  assert.equal(validateGameStartParams('invalid_mode', 'normal').valid, false);
  assert.equal(validateGameStartParams('classic', 'impossible').valid, false);
});

test('GameRules: Practice Mode yields 0 competitive score while Competitive Mode awards speed and streak bonuses', () => {
  const practiceScore = calculateGameScore({
    isCorrect: true,
    isPractice: true,
    timeTakenMs: 1000,
    timeLimitMs: null,
    newStreak: 10,
    hintsUsed: 0,
  });
  assert.equal(practiceScore.scoreEarned, 0);
  assert.equal(practiceScore.practicePoints, 100);

  const competitiveHardScore = calculateGameScore({
    isCorrect: true,
    isPractice: false,
    timeTakenMs: 0,
    timeLimitMs: 18_000,
    newStreak: 10,
    hintsUsed: 0,
  });
  assert.equal(competitiveHardScore.baseScore, 100);
  assert.equal(competitiveHardScore.timeBonus, 50);
  assert.equal(competitiveHardScore.multiplier, 3);
  assert.equal(competitiveHardScore.scoreEarned, 450);

  const wrongScore = calculateGameScore({
    isCorrect: false,
    isPractice: false,
    timeTakenMs: 2000,
    timeLimitMs: 30_000,
    newStreak: 0,
    hintsUsed: 0,
  });
  assert.equal(wrongScore.scoreEarned, 0);
});

