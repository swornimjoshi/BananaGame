# 🍌 Banana Math Challenge

A full-stack, real-time math puzzle game built with React 18, Node.js/Express, and MySQL, featuring hardened JWT/CSRF virtual identity, transactional MySQL game integrity, resilient Marc Conrad Banana API integration, and OpenAPI/Swagger documentation.

---

## Tech Stack
- **Frontend**: React 18, Vite, Framer Motion, Lucide Icons, Canvas Confetti, Axios, Vitest + React Testing Library
- **Audio**: Web Audio API (native synthesized game sound effects)
- **Backend**: Node.js, Express, Helmet, CORS, Cookie-Parser, Rate-Limiting, Swagger UI (`swagger-ui-express`)
- **Database**: MySQL 8 (InnoDB, transactional `SELECT ... FOR UPDATE` row locking, CHECK constraints)
- **Authentication & Security**: HS256 JWT (`iss`/`aud`/`exp`/`iat` verified) in `httpOnly` cookies, HMAC-signed Double-Submit Cookie CSRF (`X-CSRF-Token`), refresh token family rotation with reuse detection, bcrypt (12 salt rounds)

---

## Quick Start

### 1. Configure Environment Variables
Copy `backend/.env.example` to `backend/.env` and set your MySQL password and secrets (`backend/.env` is gitignored and never committed):

```env
PORT=5000
NODE_ENV=development

DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=banana_game

JWT_SECRET=your_super_secret_jwt_key_at_least_32_chars_long
JWT_REFRESH_SECRET=your_super_secret_refresh_key_at_least_32_chars_long
CSRF_SECRET=your_super_secret_csrf_key_at_least_32_chars_long
JWT_ISSUER=banana-math-api
JWT_AUDIENCE=banana-math-client
JWT_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d

FRONTEND_URL=http://localhost:5173
COOKIE_DOMAIN=

BANANA_API_URL=https://marcconrad.com/uob/banana/
BANANA_API_TIMEOUT_MS=8000
BANANA_API_MAX_RETRIES=2
```

### 2. Install Dependencies & Initialize Database
```bash
npm run install:all
npm run init-db
```

### 3. Run Development Servers & Tests
```bash
# Start Backend (http://localhost:5000) + Frontend (http://localhost:5173)
npm run dev

# Run all Backend (unit + integration) & Frontend tests
npm test

# Build frontend for production
npm run build
```

---

## API Documentation (Swagger / OpenAPI)
Interactive OpenAPI 3.0.3 documentation is available when the backend server is running:
- **Swagger UI**: `http://localhost:5000/api/docs`
- **Raw OpenAPI JSON Spec**: `http://localhost:5000/api/docs.json`

All mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) require an `X-CSRF-Token` header matching the `csrfToken` cookie (obtained via `GET /api/auth/csrf-token` and automatically attached by `frontend/src/api/axios.js`).

---

## Architecture & Engineering Improvements

### 1. Event-Driven Programming & Frontend Safety (`frontend/src/hooks/useGame.js`, `frontend/src/pages/Game.jsx`, `frontend/src/components/MatchIntro.jsx`)
- **Duplicate Submission Prevention**: Synchronous `useRef` guards (`isSubmittingRef`, `sessionResolvedRef`, `isStartingRef`, `isRequestingHintRef`) lock out duplicate rapid clicks or simultaneous keyboard+mouse submissions before React re-renders.
- **Timestamp-Accurate Timers**: Countdown timers compute remaining time from `Date.now()` against `timerDeadlineRef.current` (and elapsed time for Practice Mode from `practiceStartMsRef.current`), resyncing immediately on `visibilitychange` and `focus` events so inactive or throttled browser tabs cannot cause timer drift.
- **Keyboard Accessibility & Cleanup**: Supports `0–9` answers, `H` (hint), `P`/`Escape` (pause/resume, modal close), and `Enter`/`Space` (start/continue/skip), while ignoring modifier keys, key repeats, and inputs. All `setInterval`, `setTimeout`, and `addEventListener` registrations are cleaned up on unmount.

### 2. Interoperability, Game Rules & Database Transactions (`backend/config/gameRules.js`, `backend/services/bananaApi.service.js`, `backend/controllers/game.controller.js`)
- **Practice vs. Competitive Isolation**: `/api/game/start` validates `mode` (`classic`, `round`, `lives`, `practice`) and `difficulty` (`easy`: 45s, `normal`: 30s, `hard`: 18s) server-side. Practice sessions store `mode = 'practice'`, `score_earned = 0`, never update `user_stats`, and are excluded from daily, weekly, all-time, and daily-challenge leaderboards.
- **Synchronized Difficulty & Timer Validation**: Backend stores `time_limit_ms` per session and enforces `(time_limit_ms + 5000ms)` grace period server-side while returning authoritative `timeLimit` to the frontend.
- **MySQL Transactions & Row-Level Locking**: `answerGame`, `requestHint`, `expireGame`, and stale-session cleanup acquire dedicated connections (`pool.getConnection()`), begin transactions, and lock rows with `SELECT ... FOR UPDATE` in deterministic table order (`game_sessions` -> `user_stats`) with guaranteed `commit()` / `rollback()`.
- **Banana API Validation & Exponential Backoff Retries**: `bananaApi.service.js` validates plain-object structure, HTTP/HTTPS `question` URL, and integer `0–9` `solution`. Transient network/timeout/`429`/`5xx` failures retry with exponential backoff (`250ms`, `500ms`), while non-recoverable `4xx` or malformed responses fail fast.

### 3. Virtual Identity & Security (`backend/utils/jwt.js`, `backend/utils/cookies.js`, `backend/middleware/csrf.middleware.js`, `backend/controllers/auth.controller.js`)
- **Strict JWT Verification**: Enforces `HS256` signing & verification (`algorithms: ['HS256']`), `issuer`, `audience`, `exp`, `iat` sanity check, `sub` ownership, and `tokenType` separation (`access` vs `refresh`).
- **HMAC Double-Submit Cookie CSRF**: Protects all state-changing `/api/*` endpoints using `crypto.timingSafeEqual` verification of HMAC-SHA256 signed `csrfToken` cookie + `X-CSRF-Token` header.
- **Consistent Cookie Attributes**: `setAuthCookies` and `clearAuthCookies` share identical `httpOnly`, `secure`, `sameSite`, `path` (`/` for `accessToken`, `/api/auth` for `refreshToken`), and optional `domain` attributes.
- **Refresh Token Family Rotation & Reuse Detection**: Each login creates a `family_id`. Refreshing rotates the token (`replaced_by_hash`, `revocation_reason = 'rotated'`). Presenting an already-revoked refresh token immediately revokes all active tokens in that `family_id` (`revocation_reason = 'reuse_detected'`).
- **Rate Limiting**: Dedicated `express-rate-limit` policies protect login/register (`authLimiter`), password changes (`passwordResetLimiter`), token refresh (`refreshLimiter`), and game actions.

---

## Git Workflow & Version Control Practices

- **Branching Model**:
  - `main`: Production release branch, tagged with semantic versions (`v1.0.0`).
  - `develop`: Integration branch where completed feature branches are merged via `--no-ff`.
  - `feat/*`, `docs/*`: Isolated branches created from `develop` for each feature or fix.
- **Tracked vs. Ignored Files**: `.gitignore` excludes `node_modules/`, `dist/`, `.env*` (except `.env.example`), logs, and coverage artifacts. `.gitattributes` normalizes line endings.
- **Common Commands**:
```bash
# Start a new feature branch from develop
git checkout develop
git checkout -b feat/my-feature

# Review staged/unstaged changes and history
git status
git diff
git log --graph --oneline --decorate -n 15

# Merge feature branch into develop cleanly
git checkout develop
git merge --no-ff feat/my-feature

# Revert a commit safely without rewriting shared history
git revert <commit-sha>

# Create an annotated semantic version release tag
git tag -a v1.0.0 -m "Release v1.0.0"
```
