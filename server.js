const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cheerio = require('cheerio');
const nodemailer = require('nodemailer');
const { createDataStore } = require('./data-store');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const SITE_DIR = path.join(__dirname, 'butlers-pizza');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const HEARTLAND_URL = 'https://butlerspizza.hrpos.heartland.us/menu';
const PORT = process.env.PORT || 8080;
const TAX_RATE = parseFloat(process.env.TAX_RATE || '0.07');
const ORDER_EMAIL = process.env.ORDER_EMAIL || '3dbutlerpizza@att.net';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const ADMIN_SESSION_COOKIE = 'butlers_admin_session';
const ADMIN_SESSION_TTL = 8 * 60 * 60 * 1000;
const ADMIN_RESET_TTL = 15 * 60 * 1000;
const MAX_SITE_CONTENT_BYTES = 2 * 1024 * 1024;
const adminSessions = new Map();
const dataStore = createDataStore({ dataDir: DATA_DIR });
let adminAuthRecord = null;
let activeOrderMode = 'heartland';
const pending = new Map();
const emailed = new Set();
const stripe = process.env.STRIPE_SECRET_KEY ? require('stripe')(process.env.STRIPE_SECRET_KEY) : null;
const mailer = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_PORT === '465',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    })
  : null;

const storageReady = dataStore.initialize().then(async () => {
  adminAuthRecord = await dataStore.getState('admin_auth');
  const settings = await dataStore.getState('order_settings', { mode: 'heartland' });
  activeOrderMode = settings?.mode === 'website' ? 'website' : 'heartland';
});

const cents = (n) => Math.round(n * 100);
const money = (c) => '$' + (c / 100).toFixed(2);

function parsePrices(text) {
  return (text.match(/\$\s*\d+(?:\.\d{1,2})?/g) || []).map((p) => cents(parseFloat(p.replace(/[$\s]/g, ''))));
}

function loadMenuPrices(content) {
  const map = new Map();
  const add = (name, price) => {
    if (typeof name !== 'string' || typeof price !== 'string') return;
    name = name.trim().toLowerCase();
    const prices = parsePrices(price);
    if (name && prices.length) map.set(name, [...(map.get(name) || []), ...prices]);
  };
  const addRecords = (records) => records.forEach((record) => {
    if (record && typeof record === 'object') add(record.title, record.price);
  });
  const $ = cheerio.load(fs.readFileSync(path.join(SITE_DIR, 'menu.html'), 'utf8'));
  $('.menu-category').each((_, section) => {
    const id = $(section).attr('id');
    const shared = id === 'lunch-specials' ? content.__shared?.lunch?.records : null;
    const records = Array.isArray(shared) ? shared : content['menu.html']?.lists?.[`category-${id}`];
    if (Array.isArray(records)) {
      addRecords(records);
    } else {
      $(section).find('.menu-category-items .menu-item').each((_, item) => {
        add($(item).find('h3').first().text(), $(item).find('.item-price').first().text());
      });
    }
  });
  if (!Array.isArray(content.__shared?.lunch?.records)) {
    const specials = cheerio.load(fs.readFileSync(path.join(SITE_DIR, 'specials.html'), 'utf8'));
    specials('main.menu-page-content > .menu-columns > .menu-column').each((index, column) => {
      const records = content['specials.html']?.lists?.[`special-lunch-${index}`];
      if (Array.isArray(records)) {
        addRecords(records);
      } else {
        specials(column).find('.menu-item').each((_, item) => {
          add(specials(item).find('h3').first().text(), specials(item).find('.item-price').first().text());
        });
      }
    });
  }
  return map;
}

function buildOrder(body, content) {
  const fail = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
  const name = String(body.name || '').trim().slice(0, 60);
  const phone = String(body.phone || '').trim().slice(0, 20);
  const email = String(body.email || '').trim().slice(0, 80);
  if (!name) fail('Please enter your name.');
  if (phone.replace(/\D/g, '').length < 10) fail('Please enter a valid phone number.');
  if (email && !/^\S+@\S+\.\S+$/.test(email)) fail('Please enter a valid email.');
  if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > 60) fail('Your cart is empty.');
  const pickup = new Date(body.pickup);
  if (isNaN(pickup)) fail('Please choose a pickup time.');

  const menu = loadMenuPrices(content);
  const lines = body.lines.map((l) => {
    const qty = parseInt(l.qty, 10);
    const price = cents(Number(l.price));
    const base = String(l.name || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
    if (!(qty >= 1 && qty <= 50)) fail('Invalid quantity.');
    if (!(menu.get(base) || []).includes(price)) fail('The menu changed. Please refresh and re-add "' + l.name + '".');
    return { name: String(l.name).slice(0, 100), qty, price, note: String(l.note || '').slice(0, 200) };
  });
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const tax = Math.round(subtotal * TAX_RATE);
  return {
    name, phone, email,
    coupon: String(body.coupon || '').slice(0, 100),
    notes: String(body.notes || '').slice(0, 300),
    pickup: pickup.toISOString(),
    asap: !!body.asap,
    payment: body.payment === 'card' ? 'card' : 'counter',
    lines, subtotal, tax, total: subtotal + tax
  };
}

function orderText(o) {
  return [
    `Order ${o.number} - ${o.payment === 'card' ? 'PAID ONLINE' : 'PAY AT COUNTER'}`,
    `Name: ${o.name}`, `Phone: ${o.phone}`, o.email ? `Email: ${o.email}` : '',
    `Pickup: ${o.asap ? 'ASAP (20-30 min)' : new Date(o.pickup).toLocaleString('en-US', { timeZone: 'America/Indiana/Indianapolis' })}`,
    '',
    ...o.lines.map((l) => `${l.qty} x ${l.name} - ${money(l.price * l.qty)}${l.note ? ` (${l.note})` : ''}`),
    '', `Subtotal: ${money(o.subtotal)}`, `Tax: ${money(o.tax)}`, `Total: ${money(o.total)}`,
    o.coupon ? `Coupon/deal: ${o.coupon}` : '', o.notes ? `Notes: ${o.notes}` : ''
  ].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}

const toClient = (o) => ({
  ...o,
  lines: o.lines.map((l) => ({ ...l, price: l.price / 100 })),
  subtotal: o.subtotal / 100, tax: o.tax / 100, total: o.total / 100
});

async function sendOrderEmail(o) {
  if (emailed.has(o.number)) return;
  const saved = await dataStore.appendOrder(o);
  if (!saved) return;
  emailed.add(o.number);
  if (!mailer) { console.log('[order - email not configured]\n' + orderText(o)); return; }
  try {
    await mailer.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: ORDER_EMAIL,
      replyTo: o.email || undefined,
      subject: `New order ${o.number} - ${o.name}`,
      text: orderText(o)
    });
  } catch (e) { console.error('Order email failed:', e.message); }
}

const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const recent = (hits.get(req.ip) || []).filter((t) => now - t < 60000);
  if (recent.length >= 10) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
  recent.push(now);
  hits.set(req.ip, recent);
  next();
}

const app = express();
app.set('trust proxy', 1);
app.use('/api/admin/content', express.json({ limit: '2mb' }));
app.use(express.json({ limit: '50kb' }));

const PARTIALS_DIR = path.join(__dirname, 'partials');
const NAV_PAGES = ['menu', 'specials', 'about', 'catering', 'faq', 'order'];

app.use(async (req, res, next) => {
  try {
    await storageReady;
    next();
  } catch (error) {
    console.error('Persistent storage is unavailable:', error.message);
    res.status(503).json({ error: 'The site data store is unavailable. Please try again later.' });
  }
});

function localAdminSetupAllowed(req) {
  return process.env.NODE_ENV !== 'production'
    && !req.get('x-forwarded-for') && !req.get('x-forwarded-host') && !req.get('x-forwarded-proto')
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
}

function adminPasswordConfigured() {
  return Boolean(adminAuthRecord || process.env.ADMIN_PASSWORD || process.env.ORDER_SETTINGS_PASSWORD);
}

async function storeAdminPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const record = { salt, hash };
  await dataStore.setState('admin_auth', record);
  adminAuthRecord = record;
}

function adminSessionId(req) {
  const cookie = req.get('cookie') || '';
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${ADMIN_SESSION_COOKIE}=([A-Za-z0-9_-]+)(?:;|$)`));
  return match?.[1] || null;
}

function setAdminSessionCookie(res, sessionId, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.set('Set-Cookie', `${ADMIN_SESSION_COOKIE}=${sessionId}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}

function createAdminSession(res) {
  const now = Date.now();
  for (const [id, expiresAt] of adminSessions) {
    if (expiresAt <= now) adminSessions.delete(id);
  }
  const id = crypto.randomBytes(32).toString('base64url');
  adminSessions.set(id, now + ADMIN_SESSION_TTL);
  setAdminSessionCookie(res, id, Math.floor(ADMIN_SESSION_TTL / 1000));
}

function requireAdminSession(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const id = adminSessionId(req);
  const expiresAt = id && adminSessions.get(id);
  if (!expiresAt || expiresAt <= Date.now()) {
    if (id) adminSessions.delete(id);
    return res.status(401).json({ error: 'Please log in to save site content.' });
  }
  next();
}

function sanitizePosterMarkup(markup) {
  const $ = cheerio.load(markup, null, false);
  $('script, iframe, object, embed, link, style, base, meta').remove();
  $('*').each((_, element) => {
    for (const [name, value] of Object.entries(element.attribs || {})) {
      const attribute = name.toLowerCase();
      if (/^on/i.test(name) || ['srcdoc', 'srcset', 'formaction'].includes(attribute)) {
        $(element).removeAttr(name);
        continue;
      }
      if (!['href', 'src', 'xlink:href'].includes(attribute)) continue;
      const isImageData = attribute === 'src'
        && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(value)
        && value.length <= 1_500_000;
      if (isImageData) continue;
      try {
        const protocol = new URL(value.trim(), 'https://butlerspizza.invalid').protocol;
        if (!['http:', 'https:'].includes(protocol)) $(element).removeAttr(name);
      } catch {
        $(element).removeAttr(name);
      }
    }
  });
  return $.root().html() || '';
}

function validateSiteContent(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw Object.assign(new Error('Invalid site content.'), { status: 400 });
  }
  const serialized = JSON.stringify(content);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_SITE_CONTENT_BYTES) {
    throw Object.assign(new Error('Site content is too large to save.'), { status: 413 });
  }
  const safeContent = JSON.parse(serialized);
  for (const page of Object.values(safeContent)) {
    if (!page || typeof page !== 'object' || Array.isArray(page) || !page.posterRows) continue;
    if (typeof page.posterRows !== 'object' || Array.isArray(page.posterRows)) {
      throw Object.assign(new Error('Invalid poster content.'), { status: 400 });
    }
    for (const [group, rows] of Object.entries(page.posterRows)) {
      if (!Array.isArray(rows) || rows.length > 100 || rows.some((row) => typeof row !== 'string')) {
        throw Object.assign(new Error(`Invalid poster rows for ${group}.`), { status: 400 });
      }
      page.posterRows[group] = rows.map(sanitizePosterMarkup);
    }
  }
  if (Buffer.byteLength(JSON.stringify(safeContent), 'utf8') > MAX_SITE_CONTENT_BYTES) {
    throw Object.assign(new Error('Site content is too large to save.'), { status: 413 });
  }
  return safeContent;
}

function passwordResetUrl(token) {
  const baseUrl = process.env.PUBLIC_SITE_URL?.trim();
  if (!baseUrl) {
    throw Object.assign(new Error('Set PUBLIC_SITE_URL before enabling password recovery.'), { status: 503 });
  }
  let siteUrl;
  try {
    siteUrl = new URL(baseUrl);
  } catch {
    throw Object.assign(new Error('PUBLIC_SITE_URL is invalid.'), { status: 503 });
  }
  if (!['https:', 'http:'].includes(siteUrl.protocol)
    || (process.env.NODE_ENV === 'production' && siteUrl.protocol !== 'https:')) {
    throw Object.assign(new Error('PUBLIC_SITE_URL must use HTTPS in production.'), { status: 503 });
  }
  const resetUrl = new URL('/admin.html', siteUrl.origin);
  resetUrl.searchParams.set('reset', token);
  return resetUrl.toString();
}

async function verifyAdminPassword(req, password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) return false;
  if (adminAuthRecord) {
    const expected = Buffer.from(adminAuthRecord.hash, 'hex');
    const actual = crypto.scryptSync(password, adminAuthRecord.salt, 64);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }
  const configured = process.env.ADMIN_PASSWORD || process.env.ORDER_SETTINGS_PASSWORD;
  if (!configured) {
    if (!localAdminSetupAllowed(req)) return false;
    await storeAdminPassword(password);
    return true;
  }
  const hash = (value) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(hash(password), hash(configured));
}

function renderPage(file) {
  const page = path.basename(file, '.html');
  let html = fs.readFileSync(file, 'utf8');
  if (html.includes('<!--include:')) {
    const partial = (name) => fs.readFileSync(path.join(PARTIALS_DIR, name + '.html'), 'utf8').trimEnd();
    let header = partial('header');
    if (NAV_PAGES.includes(page)) {
      header = header.replace(new RegExp(`(<a href="/${page}")`), '$1 aria-current="page"');
    }
    html = html.replace('<!--include:header-->', () => header).replace('<!--include:footer-->', () => partial('footer'));
  }
  return activeOrderMode === 'heartland' ? html.replaceAll('href="/order"', `href="${HEARTLAND_URL}"`) : html;
}

app.use((req, res, next) => {
  let pathname;
  try { pathname = decodeURIComponent(req.path); } catch { return res.sendStatus(400); }
  if (/^\/order(?:\.html)?\/*$/i.test(pathname) && activeOrderMode === 'heartland') {
    return res.redirect(302, HEARTLAND_URL);
  }
  next();
});

app.get(/^\/(?:([\w-]+)(?:\.html)?)?$/, (req, res, next) => {
  const page = req.params[0] || 'index';
  if (req.path.endsWith('.html') && (page === 'index' || NAV_PAGES.includes(page))) {
    const query = req.originalUrl.slice(req.path.length);
    return res.redirect(301, (page === 'index' ? '/' : '/' + page) + query);
  }
  const file = path.join(SITE_DIR, page + '.html');
  if (!fs.existsSync(file)) return next();
  res.type('html').send(renderPage(file));
});

app.get('/api/config', (req, res) => res.json({ api: true, cardEnabled: !!stripe, taxRate: TAX_RATE }));

app.get('/api/site-content', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const content = await dataStore.getState('site_content', {});
    res.json({ content, hasContent: await dataStore.hasState('site_content') });
  } catch (error) {
    console.error('Could not read published site content:', error.message);
    res.status(500).json({ error: 'Could not load published site content.' });
  }
});

app.post('/api/admin/content', requireAdminSession, async (req, res) => {
  try {
    const content = validateSiteContent(req.body);
    await dataStore.setState('site_content', content);
    res.json({ ok: true });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Could not publish site content:', error.message);
    res.status(500).json({ error: 'Could not publish site content.' });
  }
});

app.get('/api/admin/session', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const id = adminSessionId(req);
  const expiresAt = id && adminSessions.get(id);
  if (!expiresAt || expiresAt <= Date.now()) {
    if (id) adminSessions.delete(id);
    return res.status(401).json({ authenticated: false });
  }
  res.json({ authenticated: true });
});

app.post('/api/admin/logout', (req, res) => {
  const id = adminSessionId(req);
  if (id) adminSessions.delete(id);
  setAdminSessionCookie(res, '', 0);
  res.json({ ok: true });
});

app.post('/api/admin/password-reset/request', rateLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Enter a valid recovery email address.' });
  if (!ADMIN_EMAIL) return res.status(503).json({ error: 'Admin password recovery email is not configured on the server.' });
  if (email !== ADMIN_EMAIL) return res.status(404).json({ error: 'That address does not match the configured admin recovery email.' });
  if (!mailer) return res.status(503).json({ error: 'Email is not configured on the server. Contact the site administrator.' });

  const token = crypto.randomBytes(32).toString('base64url');
  try {
    const resetUrl = passwordResetUrl(token);
    await dataStore.setState('admin_reset', {
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      expiresAt: Date.now() + ADMIN_RESET_TTL
    });
    await mailer.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: ADMIN_EMAIL,
      subject: "Butler's Pizza admin password reset",
      text: `Use this link within 15 minutes to reset the Butler's Pizza admin password:\n\n${resetUrl}\n\nIf you did not request a reset, ignore this email.`
    });
    res.json({ ok: true, message: 'Password reset link sent. Check your email.' });
  } catch (error) {
    try {
      await dataStore.deleteState('admin_reset');
    } catch (cleanupError) {
      console.error('Could not clear an unsent admin password reset:', cleanupError.message);
    }
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Could not send admin password reset email:', error.message);
    res.status(502).json({ error: 'Could not send the password reset email. Check the email settings and try again.' });
  }
});

app.post('/api/admin/password-reset/complete', rateLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const token = req.body?.token;
  const newPassword = req.body?.newPassword;
  if (typeof token !== 'string' || token.length > 128) return res.status(400).json({ error: 'This reset link is invalid or expired.' });
  if (typeof newPassword !== 'string' || newPassword.length < 12 || newPassword.length > 1024) {
    return res.status(400).json({ error: 'Use a password with at least 12 characters.' });
  }
  if (!ADMIN_EMAIL) return res.status(503).json({ error: 'Admin password recovery email is not configured on the server.' });

  try {
    const reset = await dataStore.getState('admin_reset');
    if (!reset) return res.status(400).json({ error: 'This reset link is invalid or expired.' });
    if (typeof reset.tokenHash !== 'string' || !Number.isFinite(reset.expiresAt) || reset.expiresAt <= Date.now()) {
      await dataStore.deleteState('admin_reset');
      return res.status(410).json({ error: 'This reset link has expired. Request a new one.' });
    }
    const expected = Buffer.from(reset.tokenHash, 'hex');
    const actual = Buffer.from(crypto.createHash('sha256').update(token).digest('hex'), 'hex');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return res.status(400).json({ error: 'This reset link is invalid or expired.' });
    }
    await dataStore.deleteState('admin_reset');
    await storeAdminPassword(newPassword);
    adminSessions.clear();
    res.json({ ok: true, email: ADMIN_EMAIL });
  } catch (error) {
    console.error('Could not reset admin password:', error.message);
    res.status(500).json({ error: 'Could not reset the admin password.' });
  }
});

app.get('/api/order-settings', (req, res) => {
  const initialized = adminPasswordConfigured();
  res.set('Cache-Control', 'no-store').json({ mode: activeOrderMode, configured: initialized || localAdminSetupAllowed(req), initialized });
});

app.post('/api/order-settings', rateLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!['heartland', 'website'].includes(req.body?.mode)) return res.status(400).json({ error: 'Invalid ordering option.' });
  if (!adminPasswordConfigured() && !localAdminSetupAllowed(req)) return res.status(503).json({ error: 'The admin password is not configured on the server.' });
  try {
    if (!await verifyAdminPassword(req, req.body?.password)) return res.status(401).json({ error: 'Incorrect admin password.' });
  } catch (error) {
    console.error('Could not verify admin password:', error.message);
    return res.status(500).json({ error: 'Could not verify admin password.' });
  }
  try {
    await dataStore.setState('order_settings', { mode: req.body.mode });
    activeOrderMode = req.body.mode;
    res.json({ mode: activeOrderMode });
  } catch (error) {
    console.error('Could not save order settings:', error.message);
    res.status(500).json({ error: 'Could not save ordering settings.' });
  }
});

app.post('/api/admin/verify', rateLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!adminPasswordConfigured() && !localAdminSetupAllowed(req)) return res.status(503).json({ error: 'Set ADMIN_PASSWORD on the server before signing in.' });
  try {
    if (!await verifyAdminPassword(req, req.body?.password)) return res.status(401).json({ error: 'Incorrect admin password.' });
    createAdminSession(res);
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not verify admin password:', error.message);
    res.status(500).json({ error: 'Could not verify admin password.' });
  }
});

app.post('/api/admin/password', rateLimit, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!adminPasswordConfigured()) return res.status(503).json({ error: 'The admin password is not configured on the server.' });
  if (typeof req.body?.newPassword !== 'string' || req.body.newPassword.length < 12 || req.body.newPassword.length > 1024) {
    return res.status(400).json({ error: 'Use a password between 12 and 1024 characters.' });
  }
  try {
    if (!await verifyAdminPassword(req, req.body?.currentPassword)) return res.status(401).json({ error: 'Incorrect current admin password.' });
    await storeAdminPassword(req.body.newPassword);
    await dataStore.deleteState('admin_reset');
    adminSessions.clear();
    createAdminSession(res);
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not change admin password:', error.message);
    res.status(500).json({ error: 'Could not change admin password.' });
  }
});

app.post('/api/order', rateLimit, async (req, res) => {
  if (activeOrderMode !== 'website') return res.status(403).json({ error: 'Please order through Heartland.' });
  try {
    const content = await dataStore.getState('site_content', {});
    const order = buildOrder(req.body, content);
    order.number = await dataStore.nextOrderNumber();
    order.placedAt = new Date().toISOString();

    if (order.payment === 'card') {
      if (!stripe) return res.status(400).json({ error: 'Online card payment is not available yet. Please pay at the counter.' });
      const origin = `${req.protocol}://${req.get('host')}`;
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer_email: order.email || undefined,
        line_items: [
          ...order.lines.map((l) => ({
            quantity: l.qty,
            price_data: { currency: 'usd', unit_amount: l.price, product_data: { name: l.name } }
          })),
          ...(order.tax ? [{ quantity: 1, price_data: { currency: 'usd', unit_amount: order.tax, product_data: { name: 'Sales tax' } } }] : [])
        ],
        metadata: { order: order.number, name: order.name, phone: order.phone },
        success_url: `${origin}/order?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/order`
      });
      pending.set(session.id, order);
      await dataStore.setPendingOrder(session.id, order);
      return res.json({ url: session.url });
    }

    await sendOrderEmail(order);
    res.json({ order: toClient(order) });
  } catch (e) {
    console.error(e.message);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Could not place the order. Please call us.' });
  }
});

app.get('/api/order-status', async (req, res) => {
  try {
    if (!stripe) return res.status(400).json({ error: 'Payments are not set up.' });
    const session = await stripe.checkout.sessions.retrieve(String(req.query.session_id || ''));
    if (session.payment_status !== 'paid') return res.status(402).json({ error: 'Payment not completed.' });
    const order = pending.get(session.id) || await dataStore.getPendingOrder(session.id) || {
      number: session.metadata.order, name: session.metadata.name, phone: session.metadata.phone,
      payment: 'card', asap: true, pickup: new Date().toISOString(), lines: [],
      subtotal: session.amount_subtotal, tax: session.amount_total - session.amount_subtotal, total: session.amount_total
    };
    await sendOrderEmail(order);
    pending.delete(session.id);
    await dataStore.deletePendingOrder(session.id);
    res.json({ order: toClient(order) });
  } catch (e) {
    console.error(e.message);
    res.status(400).json({ error: 'Could not verify payment.' });
  }
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Published content is too large. Reduce embedded image size or remove images.' });
  if (error instanceof SyntaxError && Object.prototype.hasOwnProperty.call(error, 'body')) {
    return res.status(400).json({ error: 'Invalid JSON request.' });
  }
  next(error);
});

app.use(express.static(SITE_DIR, { extensions: ['html'] }));
if (require.main === module) {
  storageReady
    .then(() => app.listen(PORT, () => console.log(`Butler's Pizza running at http://localhost:${PORT}`)))
    .catch(async (error) => {
      console.error('Could not initialize persistent storage:', error.message);
      await dataStore.close();
      process.exitCode = 1;
    });
}

app.ready = storageReady;
module.exports = app;
