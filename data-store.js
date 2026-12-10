const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATE_FILES = {
  site_content: 'site-content.json',
  order_settings: 'order-settings.json',
  admin_auth: 'admin-auth.json',
  admin_reset: 'admin-reset.json'
};

function createDataStore({ dataDir, env = process.env, mysqlDriver } = {}) {
  const resolvedDataDir = dataDir || path.join(__dirname, 'data');
  const driver = (env.PERSISTENCE_DRIVER || (env.MYSQL_HOST || env.MYSQL_URL || env.DATABASE_URL ? 'mysql' : 'files')).toLowerCase();
  let pool = null;
  let orderCounter = 0;
  const pendingOrders = new Map();

  if (!['files', 'mysql'].includes(driver)) {
    throw new Error('PERSISTENCE_DRIVER must be either "files" or "mysql".');
  }

  function readFileJson(fileName, fallback) {
    try {
      return JSON.parse(fs.readFileSync(path.join(resolvedDataDir, fileName), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return fallback;
      throw error;
    }
  }

  function writeFileJson(fileName, value) {
    const target = path.join(resolvedDataDir, fileName);
    const temporaryFile = `${target}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(temporaryFile, target);
  }

  function removeFile(fileName) {
    try {
      fs.unlinkSync(path.join(resolvedDataDir, fileName));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  function createPool(driverModule) {
    const connectionUrl = env.MYSQL_URL || env.DATABASE_URL;
    if (connectionUrl) {
      let parsed;
      try {
        parsed = new URL(connectionUrl);
      } catch {
        throw new Error('MYSQL_URL or DATABASE_URL is not a valid MySQL connection URL.');
      }
      if (parsed.protocol !== 'mysql:') {
        throw new Error('MYSQL_URL or DATABASE_URL must use the mysql:// protocol.');
      }
      return driverModule.createPool(connectionUrl, {
        waitForConnections: true,
        connectionLimit: Number(env.MYSQL_CONNECTION_LIMIT || 5),
        connectTimeout: 10000,
        queueLimit: 0
      });
    }

    const required = ['MYSQL_HOST', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_DATABASE'];
    const missing = required.filter((name) => !env[name]);
    if (missing.length) {
      throw new Error(`MySQL persistence is enabled, but these settings are missing: ${missing.join(', ')}.`);
    }
    const ssl = env.MYSQL_SSL_CA
      ? { ca: env.MYSQL_SSL_CA, rejectUnauthorized: true }
      : env.MYSQL_SSL === 'true'
        ? { rejectUnauthorized: true }
        : undefined;
    return driverModule.createPool({
      host: env.MYSQL_HOST,
      port: Number(env.MYSQL_PORT || 3306),
      user: env.MYSQL_USER,
      password: env.MYSQL_PASSWORD,
      database: env.MYSQL_DATABASE,
      ssl,
      waitForConnections: true,
      connectTimeout: 10000,
      connectionLimit: Number(env.MYSQL_CONNECTION_LIMIT || 5),
      queueLimit: 0
    });
  }

  function orderSequence(orderNumber) {
    const match = /^BP-(\d+)$/i.exec(String(orderNumber || ''));
    return match ? Number(match[1]) : 0;
  }

  async function migrateLegacyFiles() {
    for (const [key, fileName] of Object.entries(STATE_FILES)) {
      const value = readFileJson(fileName, undefined);
      if (value === undefined) continue;
      await pool.query(
        'INSERT IGNORE INTO app_state (state_key, state_value) VALUES (?, ?)',
        [key, JSON.stringify(value)]
      );
    }

    const orderFile = path.join(resolvedDataDir, 'orders.jsonl');
    let rows = [];
    try {
      rows = fs.readFileSync(orderFile, 'utf8').split(/\r?\n/).filter(Boolean);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    for (const row of rows) {
      const order = JSON.parse(row);
      if (!order || typeof order !== 'object' || !order.number) {
        throw new Error('A legacy order record is invalid; refusing to continue MySQL migration.');
      }
      await appendOrder(order);
      orderCounter = Math.max(orderCounter, orderSequence(order.number));
    }

    const [orderRows] = await pool.query('SELECT order_number FROM orders');
    for (const row of orderRows) orderCounter = Math.max(orderCounter, orderSequence(row.order_number));

    const storedCounter = await getState('order_counter', 0);
    orderCounter = Math.max(orderCounter, Number(storedCounter) || 0);
    await setState('order_counter', orderCounter);
  }

  async function initialize() {
    if (driver === 'files') {
      fs.mkdirSync(resolvedDataDir, { recursive: true });
      const orderFile = path.join(resolvedDataDir, 'orders.jsonl');
      if (fs.existsSync(orderFile)) {
        orderCounter = fs.readFileSync(orderFile, 'utf8').split(/\r?\n/).filter(Boolean).length;
      }
      return;
    }

    const driverModule = mysqlDriver || require('mysql2/promise');
    pool = createPool(driverModule);
    await pool.query('SELECT 1');
    await pool.query(
      'CREATE TABLE IF NOT EXISTS app_state (' +
      'state_key VARCHAR(64) NOT NULL PRIMARY KEY, ' +
      'state_value LONGTEXT NOT NULL, ' +
      'updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    await pool.query(
      'CREATE TABLE IF NOT EXISTS orders (' +
      'order_number VARCHAR(32) NOT NULL PRIMARY KEY, ' +
      'order_json LONGTEXT NOT NULL, ' +
      'created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    await pool.query(
      'CREATE TABLE IF NOT EXISTS pending_orders (' +
      'checkout_session_id VARCHAR(255) NOT NULL PRIMARY KEY, ' +
      'order_json LONGTEXT NOT NULL, ' +
      'created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    await migrateLegacyFiles();
  }

  async function getState(key, fallback = null) {
    if (driver === 'files') {
      const fileName = STATE_FILES[key];
      if (!fileName) return fallback;
      return readFileJson(fileName, fallback);
    }
    const [rows] = await pool.query('SELECT state_value FROM app_state WHERE state_key = ?', [key]);
    return rows.length ? JSON.parse(rows[0].state_value) : fallback;
  }

  async function hasState(key) {
    if (driver === 'files') {
      const fileName = STATE_FILES[key];
      return Boolean(fileName && fs.existsSync(path.join(resolvedDataDir, fileName)));
    }
    const [rows] = await pool.query('SELECT 1 FROM app_state WHERE state_key = ?', [key]);
    return rows.length > 0;
  }

  async function setState(key, value) {
    if (driver === 'files') {
      const fileName = STATE_FILES[key];
      if (!fileName) throw new Error(`Unknown file-backed state key: ${key}`);
      writeFileJson(fileName, value);
      return;
    }
    await pool.query(
      'INSERT INTO app_state (state_key, state_value) VALUES (?, ?) ' +
      'ON DUPLICATE KEY UPDATE state_value = VALUES(state_value)',
      [key, JSON.stringify(value)]
    );
  }

  async function deleteState(key) {
    if (driver === 'files') {
      const fileName = STATE_FILES[key];
      if (fileName) removeFile(fileName);
      return;
    }
    await pool.query('DELETE FROM app_state WHERE state_key = ?', [key]);
  }

  async function nextOrderNumber() {
    if (driver === 'files') {
      orderCounter += 1;
      return `BP-${String(orderCounter).padStart(4, '0')}`;
    }

    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
      await connection.beginTransaction();
      transactionStarted = true;
      await connection.query(
        'INSERT IGNORE INTO app_state (state_key, state_value) VALUES (?, ?)',
        ['order_counter', '0']
      );
      const [rows] = await connection.query(
        'SELECT state_value FROM app_state WHERE state_key = ? FOR UPDATE',
        ['order_counter']
      );
      const next = (Number(rows[0].state_value) || 0) + 1;
      await connection.query(
        'UPDATE app_state SET state_value = ? WHERE state_key = ?',
        [String(next), 'order_counter']
      );
      await connection.commit();
      transactionStarted = false;
      return `BP-${String(next).padStart(4, '0')}`;
    } catch (error) {
      if (transactionStarted) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          console.error('Could not roll back order number transaction:', rollbackError.message);
        }
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  async function appendOrder(order) {
    if (driver === 'files') {
      fs.appendFileSync(path.join(resolvedDataDir, 'orders.jsonl'), JSON.stringify(order) + '\n', { mode: 0o600 });
      return true;
    }
    const [result] = await pool.query(
      'INSERT IGNORE INTO orders (order_number, order_json) VALUES (?, ?)',
      [order.number, JSON.stringify(order)]
    );
    return result.affectedRows === 1;
  }

  async function setPendingOrder(sessionId, order) {
    if (driver === 'files') {
      pendingOrders.set(sessionId, order);
      return;
    }
    await pool.query(
      'INSERT INTO pending_orders (checkout_session_id, order_json) VALUES (?, ?) ' +
      'ON DUPLICATE KEY UPDATE order_json = VALUES(order_json)',
      [sessionId, JSON.stringify(order)]
    );
  }

  async function getPendingOrder(sessionId) {
    if (driver === 'files') return pendingOrders.get(sessionId) || null;
    const [rows] = await pool.query(
      'SELECT order_json FROM pending_orders WHERE checkout_session_id = ?',
      [sessionId]
    );
    return rows.length ? JSON.parse(rows[0].order_json) : null;
  }

  async function deletePendingOrder(sessionId) {
    if (driver === 'files') {
      pendingOrders.delete(sessionId);
      return;
    }
    await pool.query('DELETE FROM pending_orders WHERE checkout_session_id = ?', [sessionId]);
  }

  async function close() {
    if (pool) await pool.end();
  }

  return {
    driver,
    initialize,
    getState,
    hasState,
    setState,
    deleteState,
    nextOrderNumber,
    appendOrder,
    setPendingOrder,
    getPendingOrder,
    deletePendingOrder,
    close
  };
}

module.exports = { createDataStore };
