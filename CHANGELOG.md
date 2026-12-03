# Changelog

All notable changes to Banana Math Challenge are documented in this file.

## [1.0.0] - 2026-12-03

### Security & Virtual Identity
- Enforced explicit HS256 JWT `iss`, `aud`, `alg`, `exp`, `iat`, and `tokenType` validation.
- Added HMAC-SHA256 Double-Submit Cookie CSRF protection on all state-changing endpoints.
- Fixed logout cookie clearing to pass matching `path`, `domain`, `httpOnly`, `secure`, and `sameSite` attributes.
- Implemented refresh token family rotation and reuse detection (`TOKEN_REUSE_DETECTED`) in MySQL.
- Added dedicated rate limiters for authentication, token refresh, and password changes (`/api/auth/change-password`).

### Interoperability & Database Integrity
- Separated Practice Mode from Competitive Mode across backend scoring, `user_stats`, and leaderboards.
- Synchronized difficulty timers (`easy`: 45s, `normal`: 30s, `hard`: 18s) with server-side `time_limit_ms` validation.
- Wrapped game submissions, hint requests, expirations, and token rotations in MySQL transactions with `SELECT ... FOR UPDATE`.
- Added strict Banana API schema validation and exponential backoff retries for transient failures.
- Added OpenAPI 3.0.3 specification and interactive Swagger UI at `/api/docs`.

### Event-Driven Frontend & Version Control
- Added `useRef` synchronous locks to prevent duplicate answer submissions and timer-expiry race conditions.
- Migrated game timers to `Date.now()` timestamps with `visibilitychange`/`focus` synchronization.
- Improved keyboard shortcuts, modal `Escape` handling, and React listener/timer cleanup.
- Added comprehensive `.gitignore`, `.gitattributes`, and automated backend/frontend test suites.

### Verification
- Security audit verified: CSRF, HS256 JWT claims, cookie clearing, refresh reuse detection.
- Automated test suite verified: 14 backend tests + 5 frontend Vitest tests passing.
