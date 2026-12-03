import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, act, waitFor } from '@testing-library/react';
import MatchIntro from '../components/MatchIntro';
import Game from '../pages/Game';
import api from '../api/axios';

vi.mock('../api/axios', () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, username: 'tester', avatar: '🍌' } }),
}));

vi.mock('framer-motion', async () => {
  const actual = await vi.importActual('framer-motion');
  return {
    ...actual,
    AnimatePresence: ({ children }) => <>{children}</>,
  };
});

vi.mock('canvas-confetti', () => ({ default: vi.fn() }));
vi.mock('react-hot-toast', () => {
  const fn = vi.fn();
  fn.success = vi.fn();
  fn.error = vi.fn();
  return { default: fn };
});

describe('Keyboard event handling and lifecycle cleanup', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('MatchIntro responds to Space/Enter once and cleans up listeners and timers on unmount', () => {
    vi.useFakeTimers();
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const onComplete = vi.fn();

    const { unmount } = render(<MatchIntro onComplete={onComplete} />);
    expect(addSpy).toHaveBeenCalledWith('keydown', expect.any(Function));

    fireEvent.keyDown(window, { code: 'Space', key: ' ' });
    fireEvent.keyDown(window, { code: 'Enter', key: 'Enter' });
    expect(onComplete).toHaveBeenCalledTimes(1);

    unmount();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('Game registers and cleans up window/document listeners and supports Enter, Space, digits, H, and P', async () => {
    api.post.mockImplementation((url) => {
      if (url === '/game/start') {
        return Promise.resolve({
          data: {
            sessionId: 'sess-kbd',
            mode: 'classic',
            difficulty: 'normal',
            isPractice: false,
            questionUrl: 'data:image/png;base64,iVBORw0KGgo=',
            timeLimit: 30,
          },
        });
      }
      if (url === '/game/hint') {
        return Promise.resolve({
          data: { step: 1, title: 'Step 1/3', text: 'EVEN', eliminatedDigits: [], penalty: 15 },
        });
      }
      if (url === '/game/answer') {
        return Promise.resolve({
          data: {
            correct: true,
            isPractice: false,
            correctAnswer: 4,
            scoreEarned: 140,
            newStreak: 1,
            bestStreak: 1,
            totalScore: 140,
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const winAddSpy = vi.spyOn(window, 'addEventListener');
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener');
    const docAddSpy = vi.spyOn(document, 'addEventListener');
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener');

    const { unmount, getByText, queryByLabelText } = render(<Game />);

    // Start via Enter on idle screen
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' });
    });
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/game/start', { mode: 'classic', difficulty: 'normal' }));

    // Skip MatchIntro with Space
    await act(async () => {
      fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    });
    await waitFor(() => expect(queryByLabelText('Pause game')).toBeTruthy());

    // Request hint with H
    await act(async () => {
      fireEvent.keyDown(window, { key: 'h', code: 'KeyH' });
    });
    expect(api.post).toHaveBeenCalledWith('/game/hint', { sessionId: 'sess-kbd' });

    // Pause with P and resume with Space
    act(() => {
      fireEvent.keyDown(window, { key: 'p', code: 'KeyP' });
    });
    expect(getByText('Lab On Hold!')).toBeTruthy();

    act(() => {
      fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    });
    expect(queryByLabelText('Pause game')).toBeTruthy();

    // Submit digit 4 via keyboard
    await act(async () => {
      fireEvent.keyDown(window, { key: '4', code: 'Digit4' });
    });
    expect(api.post).toHaveBeenCalledWith('/game/answer', { sessionId: 'sess-kbd', answer: 4 });

    unmount();

    const winKeyAdds = winAddSpy.mock.calls.filter(([ev]) => ev === 'keydown').length;
    const winKeyRemoves = winRemoveSpy.mock.calls.filter(([ev]) => ev === 'keydown').length;
    expect(winKeyRemoves).toBeGreaterThanOrEqual(winKeyAdds);

    const docVisAdds = docAddSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length;
    const docVisRemoves = docRemoveSpy.mock.calls.filter(([ev]) => ev === 'visibilitychange').length;
    expect(docVisRemoves).toBe(docVisAdds);

    winAddSpy.mockRestore();
    winRemoveSpy.mockRestore();
    docAddSpy.mockRestore();
    docRemoveSpy.mockRestore();
  });
});
