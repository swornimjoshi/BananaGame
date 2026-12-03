import React, { useEffect, useState, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Zap } from 'lucide-react';
import Mascot from './Mascot';

/**
 * Arcade Match Countdown Component (3... 2... 1... SOLVE! ⚡)
 * Uses Date.now() timestamp timing and a ref guard to guarantee onComplete fires once.
 * Spacebar, Enter, or Click immediately skips.
 */
const MatchIntro = ({ onComplete }) => {
  const [count, setCount] = useState(3);
  const completedRef = useRef(false);
  const finishTimeoutRef = useRef(null);
  const intervalRef = useRef(null);

  const completeOnce = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (finishTimeoutRef.current) {
      clearTimeout(finishTimeoutRef.current);
      finishTimeoutRef.current = null;
    }
    onComplete();
  }, [onComplete]);

  useEffect(() => {
    const startMs = Date.now();
    const stepMs = 700;

    const handleKey = (e) => {
      if (e.repeat) return;
      if (e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        completeOnce();
      }
    };
    window.addEventListener('keydown', handleKey);

    intervalRef.current = setInterval(() => {
      const elapsed = Date.now() - startMs;
      const step = Math.floor(elapsed / stepMs);
      const nextCount = Math.max(0, 3 - step);
      setCount(nextCount);

      if (nextCount === 0) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
        if (!finishTimeoutRef.current) {
          finishTimeoutRef.current = setTimeout(completeOnce, 450);
        }
      }
    }, 100);

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
      if (finishTimeoutRef.current) clearTimeout(finishTimeoutRef.current);
      window.removeEventListener('keydown', handleKey);
    };
  }, [completeOnce]);

  const labels = {
    3: 'READY!',
    2: 'FOCUS!',
    1: 'CHARGE!',
    0: 'SOLVE! ⚡',
  };

  return (
    <div
      className="match-intro-backdrop"
      onClick={completeOnce}
      role="dialog"
      aria-modal="true"
      aria-label="Match countdown"
    >
      <div className="match-intro-center">
        <Mascot state={count === 0 ? 'cheering' : 'thinking'} size={120} />

        <AnimatePresence mode="wait">
          <motion.div
            key={count}
            className={`countdown-number-box ${count === 0 ? 'countdown-solve' : ''}`}
            initial={{ scale: 0.4, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 1.4, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 450, damping: 20 }}
          >
            <span className="countdown-digit">
              {count > 0 ? count : <Zap size={48} className="solve-zap-icon" />}
            </span>
            <span className="countdown-label">{labels[count]}</span>
          </motion.div>
        </AnimatePresence>

        <p className="countdown-skip-hint">
          Click or press <kbd>Space</kbd> or <kbd>Enter</kbd> to skip intro
        </p>
      </div>
    </div>
  );
};

export default MatchIntro;
