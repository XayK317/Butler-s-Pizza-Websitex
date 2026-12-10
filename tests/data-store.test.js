const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createDataStore } = require('../data-store');

function createFakeMysql() {
  const state = new Map();
  const orders = new Map();
  const pending = new Map();

  const query = async (sql, params = []) => {
    const statement = sql.replace(/\s+/g, ' ').trim();
    if (statement === 'SELECT 1' || statement.startsWith('CREATE TABLE')) return [{}, []];
    if (statement.startsWith('SELECT 1 FROM app_state')) {
      return [state.has(params[0]) ? [{ 1: 1 }] : [], []];
    }
    if (statement.startsWith('INSERT IGNORE INTO app_state')) {
      if (!state.has(params[0])) state.set(params[0], params[1]);
      return [{ affectedRows: 1 }, []];
    }
    if (statement.startsWith('SELECT state_value FROM app_state')) {
      const value = state.get(params[0]);
      return [value === undefined ? [] : [{ state_value: value }], []];
    }
    if (statement.startsWith('INSERT INTO app_state')) {
      state.set(params[0], params[1]);
      return [{ affectedRows: 1 }, []];
    }
    if (statement.startsWith('UPDATE app_state')) {
      state.set(params[1], params[0]);
      return [{ affectedRows: 1 }, []];
    }
    if (statement.startsWith('DELETE FROM app_state')) {
      state.delete(params[0]);
      return [{ affectedRows: 1 }, []];
    }
    if (statement === 'SELECT order_number FROM orders') {
      return [Array.from(orders.keys(), (order_number) => ({ order_number })), []];
    }
    if (statement.startsWith('INSERT IGNORE INTO orders')) {
      const [number, json] = params;
      const existed = orders.has(number);
      if (!existed) orders.set(number, json);
      return [{ affectedRows: existed ? 0 : 1 }, []];
    }
    if (statement.startsWith('INSERT INTO pending_orders')) {
      pending.set(params[0], params[1]);
      return [{ affectedRows: 1 }, []];
    }
    if (statement.startsWith('SELECT order_json FROM pending_orders')) {
      const value = pending.get(params[0]);
      return [value === undefined ? [] : [{ order_json: value }], []];
    }
    if (statement.startsWith('DELETE FROM pending_orders')) {
      pending.delete(params[0]);
      return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected SQL in fake database: ${statement}`);
  };

  const pool = {
    query,
    async getConnection() {
      return {
        query,
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {}
      };
    },
    async end() {}
  };

  return { driver: { createPool: () => pool }, state, orders, pending };
}

test('MySQL store creates tables and imports legacy files without overwriting existing rows', async () => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'butlers-mysql-migration-'));
  const fakeMysql = createFakeMysql();
  fs.writeFileSync(path.join(dataDirectory, 'site-content.json'), JSON.stringify({ 'menu.html': { fields: { title: 'Saved' } } }));
  fs.writeFileSync(path.join(dataDirectory, 'order-settings.json'), JSON.stringify({ mode: 'website' }));
  fs.writeFileSync(path.join(dataDirectory, 'admin-auth.json'), JSON.stringify({ salt: 'salt', hash: 'hash' }));
  fs.writeFileSync(path.join(dataDirectory, 'orders.jsonl'), [
    JSON.stringify({ number: 'BP-0004', total: 12 }),
    JSON.stringify({ number: 'BP-0007', total: 14 })
  ].join('\n'));

  const store = createDataStore({
    dataDir: dataDirectory,
    env: { PERSISTENCE_DRIVER: 'mysql', MYSQL_HOST: 'db.example.test', MYSQL_USER: 'user', MYSQL_PASSWORD: 'secret', MYSQL_DATABASE: 'pizza' },
    mysqlDriver: fakeMysql.driver
  });

  try {
    await store.initialize();
    assert.deepEqual(await store.getState('site_content'), { 'menu.html': { fields: { title: 'Saved' } } });
    assert.equal(await store.hasState('site_content'), true);
    assert.equal(await store.hasState('admin_reset'), false);
    assert.deepEqual(await store.getState('order_settings'), { mode: 'website' });
    assert.deepEqual(await store.getState('admin_auth'), { salt: 'salt', hash: 'hash' });
    assert.equal(fakeMysql.orders.size, 2);
    assert.equal(await store.nextOrderNumber(), 'BP-0008');

    await store.setState('site_content', { published: true });
    await store.initialize();
    assert.deepEqual(await store.getState('site_content'), { published: true });
    assert.equal(fakeMysql.orders.size, 2);

    const pendingOrder = { number: 'BP-0009', lines: [] };
    await store.setPendingOrder('cs_test_123', pendingOrder);
    assert.deepEqual(await store.getPendingOrder('cs_test_123'), pendingOrder);
    await store.deletePendingOrder('cs_test_123');
    assert.equal(await store.getPendingOrder('cs_test_123'), null);
  } finally {
    await store.close();
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});

test('MySQL mode refuses to start without database connection settings', async () => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'butlers-mysql-config-'));
  const store = createDataStore({
    dataDir: dataDirectory,
    env: { PERSISTENCE_DRIVER: 'mysql' },
    mysqlDriver: createFakeMysql().driver
  });
  try {
    await assert.rejects(store.initialize(), /MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE/);
  } finally {
    await store.close();
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});
