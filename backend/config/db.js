const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT, 10) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'banana_game',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
  timezone: 'local',
});

const columnExists = async (connection, tableName, columnName) => {
  const [rows] = await connection.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [tableName, columnName]
  );
  return rows.length > 0;
};

const indexExists = async (connection, tableName, indexName) => {
  const [rows] = await connection.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [tableName, indexName]
  );
  return rows.length > 0;
};

const ensureSchemaMigrations = async (connection) => {
  // ── game_sessions migrations ─────────────────────────────────────────────
  if (!(await columnExists(connection, 'game_sessions', 'mode'))) {
    await connection.query(
      `ALTER TABLE game_sessions
       ADD COLUMN mode ENUM('classic', 'round', 'lives', 'practice') NOT NULL DEFAULT 'classic' AFTER user_id`
    );
  }

  if (!(await columnExists(connection, 'game_sessions', 'difficulty'))) {
    await connection.query(
      `ALTER TABLE game_sessions
       ADD COLUMN difficulty ENUM('easy', 'normal', 'hard') NOT NULL DEFAULT 'normal' AFTER mode`
    );
  }

  if (!(await columnExists(connection, 'game_sessions', 'time_limit_ms'))) {
    await connection.query(
      `ALTER TABLE game_sessions
       ADD COLUMN time_limit_ms INT UNSIGNED NULL DEFAULT 30000 AFTER difficulty`
    );
  }

  if (!(await columnExists(connection, 'game_sessions', 'hints_used'))) {
    await connection.query(
      `ALTER TABLE game_sessions
       ADD COLUMN hints_used TINYINT UNSIGNED DEFAULT 0 AFTER score_earned`
    );
  }

  // Ensure time_taken_ms is signed INT to prevent out-of-range issues
  await connection.query(
    `ALTER TABLE game_sessions MODIFY COLUMN time_taken_ms INT NULL`
  );

  if (!(await indexExists(connection, 'game_sessions', 'idx_user_mode_answered'))) {
    await connection.query(
      `ALTER TABLE game_sessions ADD INDEX idx_user_mode_answered (user_id, mode, answered_at)`
    );
  }

  // ── refresh_tokens migrations (family rotation + reuse detection) ────────
  if (!(await columnExists(connection, 'refresh_tokens', 'family_id'))) {
    await connection.query(
      `ALTER TABLE refresh_tokens ADD COLUMN family_id VARCHAR(36) NULL AFTER token_hash`
    );
    await connection.query(
      `UPDATE refresh_tokens SET family_id = UUID() WHERE family_id IS NULL`
    );
    await connection.query(
      `ALTER TABLE refresh_tokens MODIFY COLUMN family_id VARCHAR(36) NOT NULL`
    );
  }

  if (!(await columnExists(connection, 'refresh_tokens', 'replaced_by_hash'))) {
    await connection.query(
      `ALTER TABLE refresh_tokens ADD COLUMN replaced_by_hash VARCHAR(64) NULL AFTER family_id`
    );
  }

  if (!(await columnExists(connection, 'refresh_tokens', 'revoked_at'))) {
    await connection.query(
      `ALTER TABLE refresh_tokens ADD COLUMN revoked_at TIMESTAMP NULL AFTER replaced_by_hash`
    );
  }

  if (!(await columnExists(connection, 'refresh_tokens', 'revocation_reason'))) {
    await connection.query(
      `ALTER TABLE refresh_tokens ADD COLUMN revocation_reason VARCHAR(64) NULL AFTER revoked_at`
    );
  }

  if (!(await indexExists(connection, 'refresh_tokens', 'idx_family_id'))) {
    await connection.query(
      `ALTER TABLE refresh_tokens ADD INDEX idx_family_id (family_id)`
    );
  }

  if (!(await indexExists(connection, 'refresh_tokens', 'uq_token_hash'))) {
    try {
      await connection.query(
        `ALTER TABLE refresh_tokens ADD UNIQUE INDEX uq_token_hash (token_hash)`
      );
    } catch {
      // Skip if legacy duplicate hashes exist before cleanup
    }
  }
};

const testConnection = async () => {
  try {
    const connection = await pool.getConnection();
    console.log('✅ MySQL connected successfully');
    await ensureSchemaMigrations(connection);
    connection.release();
  } catch (error) {
    console.error('❌ MySQL connection failed:', error.message);
    throw error;
  }
};

module.exports = { pool, testConnection, ensureSchemaMigrations };
