const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Banana Math Challenge REST API',
    version: '1.0.0',
    description:
      'Full-stack REST API for the Banana Math Challenge puzzle game. Uses httpOnly JWT cookies (`accessToken`, `refreshToken`), HMAC-signed double-submit CSRF tokens (`X-CSRF-Token`), transactional MySQL game state locking, and Marc Conrad Banana API integration.',
  },
  servers: [
    {
      url: 'http://localhost:5000',
      description: 'Local Development Server',
    },
  ],
  tags: [
    { name: 'System', description: 'Health check and API metadata' },
    { name: 'Auth', description: 'Virtual identity, JWT cookies, CSRF, refresh rotation, and password management' },
    { name: 'Game', description: 'Puzzle session lifecycle, scoring, progressive hints, and daily challenge' },
    { name: 'Leaderboard', description: 'Competitive rankings across daily, weekly, and all-time periods' },
    { name: 'Profile', description: 'User profiles, avatars, statistics, and recent game history' },
  ],
  components: {
    securitySchemes: {
      cookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'accessToken',
        description: 'Short-lived HS256 JWT stored in an httpOnly cookie.',
      },
      refreshCookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'refreshToken',
        description: 'Rotating HS256 refresh JWT stored in an httpOnly cookie (path `/api/auth`).',
      },
      csrfHeader: {
        type: 'apiKey',
        in: 'header',
        name: 'X-CSRF-Token',
        description: 'HMAC-signed CSRF token matching the `csrfToken` cookie (required on POST/PUT/PATCH/DELETE).',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          error: { type: 'string', example: 'Invalid email or password' },
          code: { type: 'string', example: 'CSRF_INVALID' },
        },
      },
      ValidationErrorResponse: {
        type: 'object',
        properties: {
          errors: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string' },
                msg: { type: 'string' },
                path: { type: 'string' },
                location: { type: 'string' },
              },
            },
          },
        },
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'integer', example: 1 },
          username: { type: 'string', example: 'banana_genius' },
          email: { type: 'string', format: 'email', example: 'genius@bananalab.org' },
          displayName: { type: 'string', example: 'Dr. Banana' },
          avatar: { type: 'string', example: '🍌' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      GameStartRequest: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['classic', 'round', 'lives', 'practice'],
            default: 'classic',
          },
          difficulty: {
            type: 'string',
            enum: ['easy', 'normal', 'hard'],
            default: 'normal',
          },
        },
      },
      GameStartResponse: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', format: 'uuid' },
          mode: { type: 'string', enum: ['classic', 'round', 'lives', 'practice'] },
          difficulty: { type: 'string', enum: ['easy', 'normal', 'hard'] },
          isPractice: { type: 'boolean' },
          questionDataUri: { type: 'string', nullable: true },
          questionUrl: { type: 'string' },
          directQuestionUrl: { type: 'string', format: 'uri' },
          timeLimit: { type: 'integer', nullable: true, example: 30 },
          timeLimitMs: { type: 'integer', nullable: true, example: 30000 },
          startedAt: { type: 'string', format: 'date-time' },
        },
      },
      GameAnswerRequest: {
        type: 'object',
        required: ['sessionId', 'answer'],
        properties: {
          sessionId: { type: 'string', format: 'uuid' },
          answer: { type: 'integer', minimum: 0, maximum: 9, example: 7 },
        },
      },
      GameAnswerResponse: {
        type: 'object',
        properties: {
          correct: { type: 'boolean' },
          mode: { type: 'string', enum: ['classic', 'round', 'lives', 'practice'] },
          difficulty: { type: 'string', enum: ['easy', 'normal', 'hard'] },
          isPractice: { type: 'boolean' },
          correctAnswer: { type: 'integer', minimum: 0, maximum: 9 },
          explanation: { type: 'string' },
          hintsUsed: { type: 'integer', minimum: 0, maximum: 3 },
          scoreEarned: { type: 'integer', example: 140 },
          practicePoints: { type: 'integer', example: 0 },
          breakdown: {
            type: 'object',
            properties: {
              baseScore: { type: 'integer' },
              timeBonus: { type: 'integer' },
              multiplier: { type: 'number' },
              hintPenalty: { type: 'integer' },
            },
          },
          timeTakenMs: { type: 'integer', example: 4200 },
          newStreak: { type: 'integer', example: 3 },
          bestStreak: { type: 'integer', example: 5 },
          totalScore: { type: 'integer', example: 1420 },
        },
      },
      HintResponse: {
        type: 'object',
        properties: {
          step: { type: 'integer', enum: [1, 2, 3] },
          title: { type: 'string', example: 'Step 1/3: Number Type & Range' },
          text: { type: 'string' },
          eliminatedDigits: { type: 'array', items: { type: 'integer' } },
          penalty: { type: 'integer', example: 15 },
          remainingHints: { type: 'integer', example: 2 },
        },
      },
    },
  },
  paths: {
    '/api/health': {
      get: {
        tags: ['System'],
        summary: 'API Health Check',
        responses: {
          200: {
            description: 'Service is healthy',
            content: {
              'application/json': {
                example: { status: 'OK', timestamp: '2026-12-03T05:30:00.000Z' },
              },
            },
          },
        },
      },
    },
    '/api/auth/csrf-token': {
      get: {
        tags: ['Auth'],
        summary: 'Issue or retrieve HMAC-signed CSRF token cookie',
        responses: {
          200: {
            description: 'CSRF token issued in cookie (`csrfToken`) and JSON response',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { csrfToken: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user account',
        security: [{ csrfHeader: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['username', 'email', 'password'],
                properties: {
                  username: { type: 'string', minLength: 3, maxLength: 20, example: 'banana_genius' },
                  email: { type: 'string', format: 'email', example: 'genius@bananalab.org' },
                  password: { type: 'string', minLength: 8, example: 'StrongPass123!' },
                  displayName: { type: 'string', maxLength: 50, example: 'Dr. Banana' },
                  avatar: { type: 'string', example: '🐒' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'User registered and auth cookies set' },
          400: { description: 'Validation error' },
          403: { description: 'Missing or invalid CSRF token' },
          409: { description: 'Username or email already exists' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate user and issue httpOnly JWT cookies',
        security: [{ csrfHeader: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email', example: 'genius@bananalab.org' },
                  password: { type: 'string', example: 'StrongPass123!' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Login successful' },
          400: { description: 'Validation error' },
          401: { description: 'Invalid credentials' },
          403: { description: 'CSRF token error' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke current refresh token family and clear all auth cookies',
        security: [{ csrfHeader: [] }],
        responses: {
          200: { description: 'Logged out and cookies cleared with matching attributes' },
          403: { description: 'CSRF token error' },
        },
      },
    },
    '/api/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate refresh token and detect token reuse',
        security: [{ refreshCookieAuth: [], csrfHeader: [] }],
        responses: {
          200: { description: 'New access and refresh cookies issued' },
          401: { description: 'Expired, invalid, revoked, or reused refresh token' },
          403: { description: 'CSRF token error' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/change-password': {
      post: {
        tags: ['Auth'],
        summary: 'Change authenticated user password and revoke prior refresh token families',
        security: [{ cookieAuth: [], csrfHeader: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['currentPassword', 'newPassword'],
                properties: {
                  currentPassword: { type: 'string' },
                  newPassword: { type: 'string', minLength: 8 },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Password updated and prior sessions revoked' },
          400: { description: 'Validation error' },
          401: { description: 'Unauthorized or incorrect current password' },
          403: { description: 'CSRF token error' },
          429: { description: 'Rate limit exceeded' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get currently authenticated user profile',
        security: [{ cookieAuth: [] }],
        responses: {
          200: {
            description: 'Authenticated user details',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/User' } },
            },
          },
          401: { description: 'Authentication required or token expired' },
        },
      },
    },
    '/api/game/start': {
      post: {
        tags: ['Game'],
        summary: 'Start a new Banana puzzle session',
        security: [{ cookieAuth: [], csrfHeader: [] }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/GameStartRequest' },
              example: { mode: 'classic', difficulty: 'normal' },
            },
          },
        },
        responses: {
          200: {
            description: 'Game session started',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/GameStartResponse' } },
            },
          },
          400: { description: 'Invalid mode or difficulty' },
          401: { description: 'Unauthorized' },
          403: { description: 'CSRF token error' },
          429: { description: 'Rate limit exceeded' },
          502: { description: 'External Banana API invalid or unavailable' },
          504: { description: 'External Banana API timeout' },
        },
      },
    },
    '/api/game/hint': {
      post: {
        tags: ['Game'],
        summary: 'Request next progressive hint (up to 3 steps) inside a locked transaction',
        security: [{ cookieAuth: [], csrfHeader: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['sessionId'],
                properties: { sessionId: { type: 'string', format: 'uuid' } },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Hint generated',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/HintResponse' } },
            },
          },
          400: { description: 'Maximum hints reached or invalid session ID' },
          404: { description: 'Session not found' },
          409: { description: 'Question already answered' },
          410: { description: 'Session expired' },
        },
      },
    },
    '/api/game/answer': {
      post: {
        tags: ['Game'],
        summary: 'Submit answer (0-9) atomically with row-level locking',
        security: [{ cookieAuth: [], csrfHeader: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/GameAnswerRequest' },
            },
          },
        },
        responses: {
          200: {
            description: 'Answer evaluated (Practice mode keeps competitive stats untouched)',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/GameAnswerResponse' } },
            },
          },
          400: { description: 'Invalid input' },
          404: { description: 'Session not found' },
          409: { description: 'Duplicate submission — question already answered' },
          410: { description: 'Timer expired' },
        },
      },
    },
    '/api/game/expire': {
      post: {
        tags: ['Game'],
        summary: 'Mark competitive session as expired and reset competitive streak',
        security: [{ cookieAuth: [], csrfHeader: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['sessionId'],
                properties: { sessionId: { type: 'string', format: 'uuid' } },
              },
            },
          },
        },
        responses: {
          200: { description: 'Session expired' },
          400: { description: 'Practice sessions do not expire' },
          404: { description: 'Session not found' },
        },
      },
    },
    '/api/game/image/{sessionId}': {
      get: {
        tags: ['Game'],
        summary: 'Proxy puzzle image for a given session ID',
        parameters: [
          {
            name: 'sessionId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          200: { description: 'Binary image stream' },
          404: { description: 'Session not found' },
          502: { description: 'Failed to proxy external image' },
        },
      },
    },
    '/api/game/daily-challenge': {
      get: {
        tags: ['Game'],
        summary: 'Get top competitive scores for today (Practice mode excluded)',
        responses: {
          200: { description: 'Daily challenge leaderboard' },
        },
      },
    },
    '/api/leaderboard': {
      get: {
        tags: ['Leaderboard'],
        summary: 'Get paginated competitive leaderboard (Practice mode excluded)',
        parameters: [
          { name: 'period', in: 'query', schema: { type: 'string', enum: ['all', 'daily', 'weekly'], default: 'all' } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
        ],
        responses: {
          200: { description: 'Leaderboard rankings and optional caller rank' },
        },
      },
    },
    '/api/leaderboard/me': {
      get: {
        tags: ['Leaderboard'],
        summary: 'Get authenticated player rank for a given period',
        security: [{ cookieAuth: [] }],
        parameters: [
          { name: 'period', in: 'query', schema: { type: 'string', enum: ['all', 'daily', 'weekly'], default: 'all' } },
        ],
        responses: {
          200: { description: 'Player rank and competitive score' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/profile/me': {
      get: {
        tags: ['Profile'],
        summary: 'Get authenticated user profile, stats, and recent games',
        security: [{ cookieAuth: [] }],
        responses: {
          200: { description: 'Full profile and recent game history' },
          401: { description: 'Unauthorized' },
        },
      },
      put: {
        tags: ['Profile'],
        summary: 'Update authenticated user displayName or avatar',
        security: [{ cookieAuth: [], csrfHeader: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  displayName: { type: 'string', minLength: 1, maxLength: 50 },
                  avatar: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Profile updated' },
          400: { description: 'Validation error or invalid avatar' },
          401: { description: 'Unauthorized' },
          403: { description: 'CSRF token error' },
        },
      },
    },
    '/api/profile/avatars': {
      get: {
        tags: ['Profile'],
        summary: 'List valid scientist avatar options',
        responses: {
          200: { description: 'List of avatar emojis' },
        },
      },
    },
    '/api/profile/{username}': {
      get: {
        tags: ['Profile'],
        summary: 'Get public profile and competitive stats for a player',
        parameters: [
          { name: 'username', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Public player profile' },
          404: { description: 'User not found' },
        },
      },
    },
  },
};

module.exports = swaggerSpec;

