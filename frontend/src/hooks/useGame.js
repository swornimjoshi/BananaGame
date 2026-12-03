import { useState, useCallback, useRef, useEffect } from 'react';
import api from '../api/axios';
import toast from 'react-hot-toast';
import confetti from 'canvas-confetti';
import {
  playCorrectSound,
  playWrongSound,
  playTimeoutSound,
  playHintSound,
  vibrateDevice,
} from '../utils/audio';

export const DIFFICULTY_SECONDS = Object.freeze({
  easy: 45,
  normal: 30,
  hard: 18,
});

// Game states: idle | loading | playing | paused | answering | correct | wrong | expired
export const useGame = (initialScore = 0, initialStreak = 0, initialBest = 0) => {
  const [gameState, setGameState] = useState('idle');
  const [currentSession, setCurrentSession] = useState(null);
  const [score, setScore] = useState(initialScore);
  const [streak, setStreak] = useState(initialStreak);
  const [bestStreak, setBestStreak] = useState(initialBest);
  const [lastResult, setLastResult] = useState(null);
  const [timeLeft, setTimeLeft] = useState(30);
  const [totalTime, setTotalTime] = useState(30);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);

  // Game Modes: 'classic' | 'practice' (unranked, count-up timer) | 'round' (10 puzzles) | 'lives' (3 lives)
  const [gameMode, setGameMode] = useState('classic');
  const [difficulty, setDifficulty] = useState('normal'); // 'easy' (45s) | 'normal' (30s) | 'hard' (18s)
  const [lives, setLives] = useState(3);
  const [puzzleCount, setPuzzleCount] = useState(0);
  const [roundCompleted, setRoundCompleted] = useState(false);
  const [revealedSolution, setRevealedSolution] = useState(null);

  // 3-Step Hint State
  const [hints, setHints] = useState([]);
  const [eliminatedDigits, setEliminatedDigits] = useState([]);
  const [isHintLoading, setIsHintLoading] = useState(false);

  // Wrong answer shake feedback
  const [isShaking, setIsShaking] = useState(false);

  // Synchronous concurrency & timer refs (prevent double-submission and timer drift)
  const timerIntervalRef = useRef(null);
  const shakeTimeoutRef = useRef(null);
  const timerDeadlineRef = useRef(null);
  const pausedRemainingMsRef = useRef(null);
  const practiceStartMsRef = useRef(null);
  const practiceAccumulatedMsRef = useRef(0);

  const gameStateRef = useRef(gameState);
  const currentSessionRef = useRef(currentSession);
  const gameModeRef = useRef(gameMode);
  const difficultyRef = useRef(difficulty);

  const isSubmittingRef = useRef(false);
  const isStartingRef = useRef(false);
  const isRequestingHintRef = useRef(false);
  const sessionResolvedRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    gameStateRef.current = gameState;
  }, [gameState]);

  useEffect(() => {
    currentSessionRef.current = currentSession;
  }, [currentSession]);

  useEffect(() => {
    gameModeRef.current = gameMode;
  }, [gameMode]);

  useEffect(() => {
    difficultyRef.current = difficulty;
  }, [difficulty]);

  const stopTimer = useCallback(() => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
  }, []);

  const clearShakeTimeout = useCallback(() => {
    if (shakeTimeoutRef.current) {
      clearTimeout(shakeTimeoutRef.current);
      shakeTimeoutRef.current = null;
    }
  }, []);

  const handleTimerExpired = useCallback(() => {
    // Prevent race condition if user just submitted an answer or session already expired
    if (sessionResolvedRef.current || isSubmittingRef.current) return;
    if (gameStateRef.current !== 'playing') return;

    sessionResolvedRef.current = true;
    stopTimer();
    gameStateRef.current = 'expired';
    setGameState('expired');
    setTimeLeft(0);
    setStreak(0);
    playTimeoutSound();

    if (gameModeRef.current === 'lives') {
      setLives((l) => Math.max(0, l - 1));
    }

    const sessionId = currentSessionRef.current?.sessionId;
    if (sessionId && gameModeRef.current !== 'practice') {
      api.post('/game/expire', { sessionId }).catch(() => {});
    }
  }, [stopTimer]);

  const syncTimerFromClock = useCallback(() => {
    if (gameStateRef.current !== 'playing') return;

    if (gameModeRef.current === 'practice') {
      if (practiceStartMsRef.current !== null) {
        const elapsedMs = practiceAccumulatedMsRef.current + (Date.now() - practiceStartMsRef.current);
        setTimeLeft(Math.max(0, Math.floor(elapsedMs / 1000)));
      }
      return;
    }

    if (timerDeadlineRef.current !== null) {
      const remainingMs = Math.max(0, timerDeadlineRef.current - Date.now());
      const nextSeconds = Math.ceil(remainingMs / 1000);
      setTimeLeft(nextSeconds);

      if (remainingMs <= 0) {
        handleTimerExpired();
      }
    }
  }, [handleTimerExpired]);

  const startCountdownLoop = useCallback(() => {
    stopTimer();
    syncTimerFromClock();
    // 200ms polling paired with Date.now() keeps seconds crisp and resilient to tab throttling
    timerIntervalRef.current = setInterval(syncTimerFromClock, 200);
  }, [stopTimer, syncTimerFromClock]);

  const startTimer = useCallback(
    (seconds = 30, resetPractice = true) => {
      stopTimer();
      if (gameModeRef.current === 'practice') {
        if (resetPractice) {
          practiceAccumulatedMsRef.current = 0;
          setTimeLeft(0);
        }
        practiceStartMsRef.current = Date.now();
        timerDeadlineRef.current = null;
        startCountdownLoop();
        return;
      }

      const durationMs = Math.max(1, seconds) * 1000;
      timerDeadlineRef.current = Date.now() + durationMs;
      pausedRemainingMsRef.current = null;
      setTimeLeft(seconds);
      startCountdownLoop();
    },
    [stopTimer, startCountdownLoop]
  );

  // Immediately resync timer when tab becomes visible or window regains focus
  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      syncTimerFromClock();
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [syncTimerFromClock]);

  // Cleanup all intervals and timeouts on unmount
  useEffect(() => {
    return () => {
      stopTimer();
      clearShakeTimeout();
    };
  }, [stopTimer, clearShakeTimeout]);

  const pauseGame = useCallback(() => {
    if (gameStateRef.current !== 'playing' || isSubmittingRef.current) return;
    stopTimer();
    if (gameModeRef.current === 'practice') {
      if (practiceStartMsRef.current !== null) {
        practiceAccumulatedMsRef.current += Date.now() - practiceStartMsRef.current;
        practiceStartMsRef.current = null;
      }
    } else if (timerDeadlineRef.current !== null) {
      pausedRemainingMsRef.current = Math.max(0, timerDeadlineRef.current - Date.now());
      setTimeLeft(Math.ceil(pausedRemainingMsRef.current / 1000));
    }
    gameStateRef.current = 'paused';
    setGameState('paused');
  }, [stopTimer]);

  const resumeGame = useCallback(() => {
    if (gameStateRef.current !== 'paused') return;
    gameStateRef.current = 'playing';
    setGameState('playing');

    if (gameModeRef.current === 'practice') {
      practiceStartMsRef.current = Date.now();
      startCountdownLoop();
      return;
    }

    const remainingMs = pausedRemainingMsRef.current ?? timeLeft * 1000;
    if (remainingMs <= 0) {
      handleTimerExpired();
      return;
    }
    timerDeadlineRef.current = Date.now() + remainingMs;
    pausedRemainingMsRef.current = null;
    startCountdownLoop();
  }, [timeLeft, startCountdownLoop, handleTimerExpired]);

  const startNewGame = useCallback(
    async (selectedMode = null, selectedDiff = null) => {
      if (isStartingRef.current) return;
      isStartingRef.current = true;

      const activeMode = selectedMode || gameModeRef.current;
      const activeDiff = selectedDiff || difficultyRef.current;
      if (selectedMode) {
        gameModeRef.current = selectedMode;
        setGameMode(selectedMode);
      }
      if (selectedDiff) {
        difficultyRef.current = selectedDiff;
        setDifficulty(selectedDiff);
      }

      stopTimer();
      clearShakeTimeout();
      isSubmittingRef.current = false;
      isRequestingHintRef.current = false;
      sessionResolvedRef.current = false;
      pausedRemainingMsRef.current = null;

      try {
        setLoadError(null);
        setIsLoading(true);
        gameStateRef.current = 'loading';
        setGameState('loading');
        setLastResult(null);
        setHints([]);
        setEliminatedDigits([]);
        setIsShaking(false);
        setRevealedSolution(null);

        const { data } = await api.post('/game/start', {
          mode: activeMode,
          difficulty: activeDiff,
        });

        if (!isMountedRef.current) return;

        const serverTimeLimit =
          activeMode === 'practice'
            ? 0
            : Number(data.timeLimit) || DIFFICULTY_SECONDS[activeDiff] || 30;

        setCurrentSession(data);
        currentSessionRef.current = data;
        setTotalTime(serverTimeLimit || 30);
        gameStateRef.current = 'playing';
        setGameState('playing');

        startTimer(serverTimeLimit, true);
        setPuzzleCount((c) => c + 1);
      } catch (err) {
        if (!isMountedRef.current) return;
        const msg = err.response?.data?.error || 'Failed to load question';
        setLoadError(msg);
        toast.error(msg);
        gameStateRef.current = 'idle';
        setGameState('idle');
      } finally {
        isStartingRef.current = false;
        if (isMountedRef.current) {
          setIsLoading(false);
        }
      }
    },
    [stopTimer, clearShakeTimeout, startTimer]
  );

  const requestHint = useCallback(async () => {
    const session = currentSessionRef.current;
    if (
      !session?.sessionId ||
      gameStateRef.current !== 'playing' ||
      isRequestingHintRef.current ||
      isSubmittingRef.current ||
      sessionResolvedRef.current
    ) {
      return;
    }
    if (hints.length >= 3) {
      toast('All 3 hints have been used for this puzzle!', { icon: '💡' });
      return;
    }

    isRequestingHintRef.current = true;
    setIsHintLoading(true);

    try {
      const { data } = await api.post('/game/hint', { sessionId: session.sessionId });
      if (!isMountedRef.current) return;
      playHintSound();
      setHints((prev) => [...prev, data]);
      if (Array.isArray(data.eliminatedDigits) && data.eliminatedDigits.length > 0) {
        setEliminatedDigits((prev) => Array.from(new Set([...prev, ...data.eliminatedDigits])));
      }
      toast.success(`${data.title}: ${data.text}`, { duration: 4000 });
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err.response?.data?.timeExpired) {
        handleTimerExpired();
      } else {
        toast.error(err.response?.data?.error || 'Failed to retrieve hint');
      }
    } finally {
      isRequestingHintRef.current = false;
      if (isMountedRef.current) {
        setIsHintLoading(false);
      }
    }
  }, [hints.length, handleTimerExpired]);

  const revealSolutionAfterWrong = useCallback(() => {
    if (lastResult?.correctAnswer !== undefined) {
      setRevealedSolution(lastResult.correctAnswer);
      toast(`Revealed: The answer is ${lastResult.correctAnswer}!`, { icon: '🔍' });
    }
  }, [lastResult]);

  const submitAnswer = useCallback(
    async (answer) => {
      const session = currentSessionRef.current;
      // Synchronous useRef guard prevents duplicate concurrent requests from rapid clicks/keys
      if (
        isSubmittingRef.current ||
        sessionResolvedRef.current ||
        gameStateRef.current !== 'playing' ||
        !session?.sessionId
      ) {
        return;
      }

      isSubmittingRef.current = true;
      sessionResolvedRef.current = true;
      stopTimer();
      gameStateRef.current = 'answering';
      setGameState('answering');

      try {
        const { data } = await api.post('/game/answer', {
          sessionId: session.sessionId,
          answer,
        });

        if (!isMountedRef.current) return;

        const isPracticeMode = Boolean(data.isPractice) || gameModeRef.current === 'practice';
        const effectiveScoreEarned = isPracticeMode ? 0 : data.scoreEarned;
        const modifiedData = {
          ...data,
          scoreEarned: effectiveScoreEarned,
          isPractice: isPracticeMode,
          gameMode: gameModeRef.current,
        };

        setLastResult(modifiedData);

        // Practice Mode must NOT mutate competitive score, streak, or bestStreak
        if (!isPracticeMode) {
          setScore(data.totalScore);
          setStreak(data.newStreak);
          setBestStreak((prev) => Math.max(prev, data.bestStreak));
        }

        if (data.correct) {
          gameStateRef.current = 'correct';
          setGameState('correct');
          playCorrectSound(isPracticeMode ? 1 : data.newStreak);
          if (!isPracticeMode && data.newStreak >= 3) {
            confetti({
              particleCount: data.newStreak >= 10 ? 200 : 100,
              spread: 70,
              origin: { y: 0.6 },
              colors: ['#f7c948', '#ff6b35', '#a855f7', '#22c55e'],
            });
          }
        } else {
          gameStateRef.current = 'wrong';
          setGameState('wrong');
          if (gameModeRef.current === 'lives') {
            setLives((l) => Math.max(0, l - 1));
          }
          setIsShaking(true);
          vibrateDevice([80, 40, 80, 40, 150]);
          playWrongSound();
          clearShakeTimeout();
          shakeTimeoutRef.current = setTimeout(() => {
            if (isMountedRef.current) setIsShaking(false);
          }, 650);
        }

        if (gameModeRef.current === 'round' && puzzleCount >= 10) {
          setRoundCompleted(true);
        }
      } catch (err) {
        if (!isMountedRef.current) return;
        if (err.response?.data?.timeExpired || err.response?.status === 410) {
          gameStateRef.current = 'expired';
          setGameState('expired');
          if (gameModeRef.current !== 'practice') setStreak(0);
          playTimeoutSound();
        } else if (err.response?.status === 409) {
          toast.error('Answer was already recorded for this puzzle.');
          gameStateRef.current = 'idle';
          setGameState('idle');
        } else {
          // Recoverable network/rate-limit error: release lock if timer still has time left
          const msg = err.response?.data?.error || 'Failed to submit answer';
          toast.error(msg);
          const hasRemainingTime =
            gameModeRef.current === 'practice' ||
            (timerDeadlineRef.current !== null && timerDeadlineRef.current > Date.now());
          if (hasRemainingTime) {
            sessionResolvedRef.current = false;
            gameStateRef.current = 'playing';
            setGameState('playing');
            startCountdownLoop();
          } else {
            gameStateRef.current = 'expired';
            setGameState('expired');
          }
        }
      } finally {
        isSubmittingRef.current = false;
      }
    },
    [stopTimer, clearShakeTimeout, puzzleCount, startCountdownLoop]
  );

  const resetToIdle = useCallback(() => {
    stopTimer();
    clearShakeTimeout();
    isSubmittingRef.current = false;
    isStartingRef.current = false;
    isRequestingHintRef.current = false;
    sessionResolvedRef.current = false;
    timerDeadlineRef.current = null;
    pausedRemainingMsRef.current = null;
    practiceStartMsRef.current = null;
    practiceAccumulatedMsRef.current = 0;

    gameStateRef.current = 'idle';
    currentSessionRef.current = null;
    setGameState('idle');
    setCurrentSession(null);
    setLastResult(null);
    setLoadError(null);
    setTimeLeft(DIFFICULTY_SECONDS[difficultyRef.current] || 30);
    setTotalTime(DIFFICULTY_SECONDS[difficultyRef.current] || 30);
    setHints([]);
    setEliminatedDigits([]);
    setIsShaking(false);
    setLives(3);
    setPuzzleCount(0);
    setRoundCompleted(false);
    setRevealedSolution(null);
  }, [stopTimer, clearShakeTimeout]);

  return {
    gameState,
    currentSession,
    score,
    streak,
    bestStreak,
    lastResult,
    timeLeft,
    totalTime,
    isLoading,
    loadError,
    clearLoadError: () => setLoadError(null),
    gameMode,
    setGameMode,
    difficulty,
    setDifficulty,
    lives,
    puzzleCount,
    roundCompleted,
    revealedSolution,
    hints,
    eliminatedDigits,
    isHintLoading,
    isShaking,
    pauseGame,
    resumeGame,
    revealSolutionAfterWrong,
    startNewGame,
    requestHint,
    submitAnswer,
    resetToIdle,
  };
};
