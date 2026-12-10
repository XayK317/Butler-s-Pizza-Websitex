const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'butlers-site-content-'));
process.env.DATA_DIR = dataDirectory;
process.env.ADMIN_PASSWORD = 'test-admin-password-2026';
process.env.ADMIN_EMAIL = 'admin@example.test';
process.env.NODE_ENV = 'test';

const app = require('../server');

test('published site content is private to the admin for writes and persists for public reads', async () => {
  await app.ready;
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const initialResponse = await fetch(`${baseUrl}/api/site-content`);
    assert.equal(initialResponse.status, 200);
    assert.deepEqual(await initialResponse.json(), { content: {}, hasContent: false });

    const unauthorizedResponse = await fetch(`${baseUrl}/api/admin/content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'menu-photos.html': { fields: {} } })
    });
    assert.equal(unauthorizedResponse.status, 401);

    const loginResponse = await fetch(`${baseUrl}/api/admin/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD })
    });
    assert.equal(loginResponse.status, 200);
    const setCookie = loginResponse.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookie = setCookie.split(';', 1)[0];

    const content = {
      'menu-photos.html': {
        posterRows: {
          'poster-0': ['<div onclick="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)">Menu</a></div>'],
          'poster-1': [`<div>${'a'.repeat(60_000)}</div>`]
        }
      }
    };
    const saveResponse = await fetch(`${baseUrl}/api/admin/content`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(content)
    });
    assert.equal(saveResponse.status, 200);

    const publicResponse = await fetch(`${baseUrl}/api/site-content`);
    assert.equal(publicResponse.status, 200);
    const saved = await publicResponse.json();
    assert.equal(saved.hasContent, true);
    const savedRow = saved.content['menu-photos.html'].posterRows['poster-0'][0];
    assert.doesNotMatch(savedRow, /onclick|<script|javascript:/i);
    assert.match(fs.readFileSync(path.join(dataDirectory, 'site-content.json'), 'utf8'), /menu-photos\.html/);

    const logoutResponse = await fetch(`${baseUrl}/api/admin/logout`, {
      method: 'POST',
      headers: { Cookie: cookie }
    });
    assert.equal(logoutResponse.status, 200);
    const expiredSessionResponse = await fetch(`${baseUrl}/api/admin/session`, {
      headers: { Cookie: cookie }
    });
    assert.equal(expiredSessionResponse.status, 401);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});

test('admin password reset tokens expire, are single-use, and replace the server password', async () => {
  fs.mkdirSync(dataDirectory, { recursive: true });
  await app.ready;
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const unconfiguredEmailResponse = await fetch(`${baseUrl}/api/admin/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: process.env.ADMIN_EMAIL })
    });
    assert.equal(unconfiguredEmailResponse.status, 503);

    const resetFile = path.join(dataDirectory, 'admin-reset.json');
    const resetToken = 'test-admin-reset-token';
    const resetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
    fs.writeFileSync(resetFile, JSON.stringify({
      tokenHash: resetTokenHash,
      expiresAt: Date.now() - 1
    }));
    const expiredResetResponse = await fetch(`${baseUrl}/api/admin/password-reset/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken, newPassword: 'new-test-password-2026' })
    });
    assert.equal(expiredResetResponse.status, 410);

    fs.writeFileSync(resetFile, JSON.stringify({
      tokenHash: resetTokenHash,
      expiresAt: Date.now() + 60_000
    }));
    const invalidResetResponse = await fetch(`${baseUrl}/api/admin/password-reset/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'incorrect-token', newPassword: 'new-test-password-2026' })
    });
    assert.equal(invalidResetResponse.status, 400);

    const resetResponse = await fetch(`${baseUrl}/api/admin/password-reset/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken, newPassword: 'new-test-password-2026' })
    });
    assert.equal(resetResponse.status, 200);
    assert.equal((await resetResponse.json()).email, process.env.ADMIN_EMAIL);

    const reusedResetResponse = await fetch(`${baseUrl}/api/admin/password-reset/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken, newPassword: 'another-test-password-2026' })
    });
    assert.equal(reusedResetResponse.status, 400);

    const oldPasswordResponse = await fetch(`${baseUrl}/api/admin/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD })
    });
    assert.equal(oldPasswordResponse.status, 401);
    const newPasswordResponse = await fetch(`${baseUrl}/api/admin/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'new-test-password-2026' })
    });
    assert.equal(newPasswordResponse.status, 200);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  }
});
