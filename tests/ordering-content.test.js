const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'butlers-order-content-'));
process.env.DATA_DIR = dataDirectory;
process.env.ADMIN_PASSWORD = 'test-admin-password-2026';
process.env.NODE_ENV = 'test';

const app = require('../server');

test('checkout validates published menu changes and rejects removed or old prices', async () => {
  await app.ready;
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body, cookie) => fetch(baseUrl + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body)
  });
  const order = (name, price) => ({
    name: 'Test Customer', phone: '3175550100', pickup: new Date().toISOString(),
    lines: [{ name, price, qty: 1 }]
  });

  try {
    const login = await post('/api/admin/verify', { password: process.env.ADMIN_PASSWORD });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    assert.equal((await post('/api/order-settings', { mode: 'website', password: process.env.ADMIN_PASSWORD })).status, 200);
    assert.equal((await post('/api/order', order('6-Stuffed Breadsticks', 14))).status, 200);

    const content = {
      __shared: { lunch: { records: [{ title: 'New Lunch', description: 'Lunch', price: '$17.25' }], split: 1 } },
      'menu.html': { lists: { 'category-sides': [{ title: 'New Side', description: '', price: '$4.50' }] } }
    };
    assert.equal((await post('/api/admin/content', content, cookie)).status, 200);
    assert.equal((await post('/api/order', order('NEW LUNCH', 17.25))).status, 200);
    assert.equal((await post('/api/order', order('New Side', 4.50))).status, 200);
    assert.equal((await post('/api/order', order('6-Stuffed Breadsticks', 14))).status, 400);
    assert.equal((await post('/api/order', order('New Lunch', 14))).status, 400);
    assert.equal((await post('/api/order', order('3 Count Breadsticks', 3))).status, 400);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});
