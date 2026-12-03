require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const swaggerUi = require('swagger-ui-express');

const { testConnection } = require('./config/db');
const { assertJwtConfig } = require('./utils/jwt');
const { csrfProtection } = require('./middleware/csrf.middleware');
const swaggerSpec = require('./docs/swagger');

const authRoutes = require('./routes/auth.routes');
const gameRoutes = require('./routes/game.routes');
const leaderboardRoutes = require('./routes/leaderboard.routes');
const profileRoutes = require('./routes/profile.routes');
const errorHandler = require('./middleware/errorHandler');

const createApp = () => {
  const app = express();

  // Security headers
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: false,
    })
  );

  // CORS — only allow configured frontend origin
  app.use(
    cors({
      origin: process.env.FRONTEND_URL || 'http://localhost:5173',
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
    })
  );

  // Body parsing (limit to 10kb to prevent payload attacks)
  app.use(express.json({ limit: '10kb' }));
  app.use(express.urlencoded({ extended: true, limit: '10kb' }));
  app.use(cookieParser());

  // OpenAPI / Swagger UI (read-only documentation)
  app.get('/api/docs.json', (req, res) => {
    res.json(swaggerSpec);
  });
  app.use(
    '/api/docs',
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      customSiteTitle: 'Banana Math API Docs',
      swaggerOptions: {
        withCredentials: true,
      },
    })
  );

  // CSRF Protection for all state-changing API routes
  app.use('/api', csrfProtection);

  // API Routes
  app.use('/api/auth', authRoutes);
  app.use('/api/game', gameRoutes);
  app.use('/api/leaderboard', leaderboardRoutes);
  app.use('/api/profile', profileRoutes);

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({ status: 'OK', timestamp: new Date().toISOString() });
  });

  // 404 handler
  app.use('*', (req, res) => {
    res.status(404).json({ error: 'Route not found' });
  });

  // Global error handler (must be last)
  app.use(errorHandler);

  return app;
};

const app = createApp();
const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    assertJwtConfig();
    await testConnection();
    app.listen(PORT, () => {
      console.log(`🍌 Banana Game Server running on http://localhost:${PORT}`);
      console.log(`📘 Swagger API Docs available at http://localhost:${PORT}/api/docs`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

if (require.main === module) {
  startServer();
}

module.exports = { app, createApp, startServer };
