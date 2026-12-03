import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useGame } from '../hooks/useGame';
import api from '../api/axios';

vi.mock('../api/axios', () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
  },
}));

vi.mock('canvas-confetti', () => ({ default: vi.fn() }));
vi.mock('react-hot-toast', () => {
  const fn = vi.fn();
  fn.success = vi.fn();
  fn.error = vi.fn();
  return { default: fn };
});

describe('useGame concurrency, timestamp timer, and Practice Mode isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('prevents duplicate answer submissions via useRef even on rapid synchronous calls', async () => {
    api.post.mockImplementation((url) => {
      if (url === '/game/start') {
        return Promise.resolve({
          data: {
            sessionId: 'sess-1',
            mode: 'classic',
            difficulty: 'normal',
            isPractice: false,
            questionUrl: 'https://example.com/q.png',
            timeLimit: 30,
          },
        });
      }
      if (url === '/game/answer') {
        return new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                data: {
                  correct: true,
                  isPractice: false,
                  correctAnswer: 5,
                  scoreEarned: 150,
                  newStreak: 1,
                  bestStreak: 1,
                  totalScore: 150,
                },
              }),
            100
          )
        );
      }
      return Promise.resolve({ data: {} });
    });

    const { result } = renderHook(() => useGame(0, 0, 0));

    await act(async () => {
      await result.current.startNewGame('classic', 'normal');
    });

    // Trigger 5 simultaneous answer submissions before React re-renders
    act(() => {
      result.current.submitAnswer(5);
      result.current.submitAnswer(5);
      result.current.submitAnswer(4);
      result.current.submitAnswer(3);
      result.current.submitAnswer(5);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });

    const answerCalls = api.post.mock.calls.filter(([u]) => u === '/game/answer');
    expect(answerCalls).toHaveLength(1);
    expect(result.current.score).toBe(150);
    expect(result.current.gameState).toBe('correct');
  });

  it('maintains accurate Date.now() timer across inactive browser tabs and prevents expire/submit race', async () => {
    api.post.mockImplementation((url) => {
      if (url === '/game/start') {
        return Promise.resolve({
          data: {
            sessionId: 'sess-timer',
            mode: 'classic',
            difficulty: 'hard',
            isPractice: false,
            questionUrl: 'https://example.com/q.png',
            timeLimit: 18,
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const { result } = renderHook(() => useGame(0, 0, 0));

    await act(async () => {
      await result.current.startNewGame('classic', 'hard');
    });
    expect(result.current.timeLeft).toBe(18);

    // Simulate browser tab suspended for 12 seconds without interval ticks firing
    act(() => {
      vi.setSystemTime(new Date('2026-12-03T10:00:12.000Z'));
      window.dispatchEvent(new Event('focus'));
    });

    expect(result.current.timeLeft).toBe(6);
    expect(result.current.gameState).toBe('playing');

    // Simulate another 7 seconds passing while hidden -> immediate expiration on focus
    act(() => {
      vi.setSystemTime(new Date('2026-12-03T10:00:19.000Z'));
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current.timeLeft).toBe(0);
    expect(result.current.gameState).toBe('expired');

    // Late submitAnswer after expiration must NOT call /game/answer
    await act(async () => {
      await result.current.submitAnswer(7);
    });

    const expireCalls = api.post.mock.calls.filter(([u]) => u === '/game/expire');
    const answerCalls = api.post.mock.calls.filter(([u]) => u === '/game/answer');
    expect(expireCalls).toHaveLength(1);
    expect(answerCalls).toHaveLength(0);
  });

  it('keeps competitive score, streak, and bestStreak untouched in Practice Mode', async () => {
    api.post.mockImplementation((url) => {
      if (url === '/game/start') {
        return Promise.resolve({
          data: {
            sessionId: 'sess-practice',
            mode: 'practice',
            difficulty: 'normal',
            isPractice: true,
            questionUrl: 'https://example.com/q.png',
            timeLimit: null,
          },
        });
      }
      if (url === '/game/answer') {
        return Promise.resolve({
          data: {
            correct: true,
            isPractice: true,
            correctAnswer: 8,
            scoreEarned: 0,
            practicePoints: 100,
            newStreak: 2,
            bestStreak: 4,
            totalScore: 500,
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const { result } = renderHook(() => useGame(500, 2, 4));

    await act(async () => {
      await result.current.startNewGame('practice', 'normal');
    });

    await act(async () => {
      await result.current.submitAnswer(8);
    });

    expect(result.current.gameState).toBe('correct');
    expect(result.current.score).toBe(500);
    expect(result.current.streak).toBe(2);
    expect(result.current.bestStreak).toBe(4);
    expect(result.current.lastResult.practicePoints).toBe(100);
  });
});

