const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cheerio = require('cheerio');
const nodemailer = require('nodemailer');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const SITE_DIR = path.join(__dirname, 'butlers-pizza');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.jsonl');
const ORDER_SETTINGS_FILE = path.join(DATA_DIR, 'order-settings.json');
const ADMIN_AUTH_FILE = path.join(DATA_DIR, 'admin-auth.json');
const HEARTLAND_URL = 'https://butlerspizza.hrpos.heartland.us/menu';
const PORT = process.env.PORT || 8080;
const TAX_RATE = parseFloat(process.env.TAX_RATE || '0.07');
const ORDER_EMAIL = process.env.ORDER_EMAIL || '3dbutlerpizza@att.net';
const stripe = process.env.STRIPE_SECRET_KEY ? require('stripe')(process.env.STRIPE_SECRET_KEY) : null;
const mailer = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_PORT === '465',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    })
  : null;

fs.mkdirSync(DATA_DIR, { recursive: true });

const pending = new Map();
const emailed = new Set();
let counter = fs.existsSync(ORDERS_FILE) ? fs.readFileSync(ORDERS_FILE, 'utf8').split('\n').filter(Boolean).length : 0;

const cents = (n) => Math.round(n * 100);
const money = (c) => '$' + (c / 100).toFixed(2);

function parsePrices(text) {
  return (text.match(/\$\s*\d+(?:\.\d{1,2})?/g) || []).map((p) => cents(parseFloat(p.replace(/[$\s]/g, ''))));
}

function loadMenuPrices() {
  const map = new Map();
  const read = (file, selector) => {
    const $ = cheerio.load(fs.readFileSync(path.join(SITE_DIR, file), 'utf8'));
    $(selector).each((_, el) => {
      const name = $(el).find('h3').first().text().trim().toLowerCase();
      const prices = parsePrices($(el).find('.item-price').first().text());
      if (name && prices.length) map.set(name, [...(map.get(name) || []), ...prices]);
    });
  };
  read('menu.html', '.menu-category .menu-category-items .menu-item');
  read('specials.html', '.menu-columns div.menu-item');
  return map;
}

function buildOrder(body) {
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

  const menu = loadMenuPrices();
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
  emailed.add(o.number);
  fs.appendFileSync(ORDERS_FILE, JSON.stringify(o) + '\n');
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
app.use(express.json({ limit: '50kb' }));

const PARTIALS_DIR = path.join(__dirname, 'partials');
const NAV_PAGES = ['menu', 'specials', 'about', 'catering', 'faq', 'order'];

function localAdminSetupAllowed(req) {
  return process.env.NODE_ENV !== 'production'
    && !req.get('x-forwarded-for') && !req.get('x-forwarded-host') && !req.get('x-forwarded-proto')
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
}

function adminPasswordConfigured() {
  return fs.existsSync(ADMIN_AUTH_FILE) || !!process.env.ADMIN_PASSWORD || !!process.env.ORDER_SETTINGS_PASSWORD;
}

function storeAdminPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const temporaryFile = `${ADMIN_AUTH_FILE}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify({ salt, hash }), { mode: 0o600 });
  fs.renameSync(temporaryFile, ADMIN_AUTH_FILE);
}

function verifyAdminPassword(req, password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) return false;
  if (fs.existsSync(ADMIN_AUTH_FILE)) {
    const stored = JSON.parse(fs.readFileSync(ADMIN_AUTH_FILE, 'utf8'));
    const expected = Buffer.from(stored.hash, 'hex');
    const actual = crypto.scryptSync(password, stored.salt, 64);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }
  const configured = process.env.ADMIN_PASSWORD || process.env.ORDER_SETTINGS_PASSWORD;
  if (!configured) {
    if (!localAdminSetupAllowed(req)) return false;
    storeAdminPassword(password);
    return true;
  }
  const hash = (value) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(hash(password), hash(configured));
}

function orderMode() {
  try {
    return JSON.parse(fs.readFileSync(ORDER_SETTINGS_FILE, 'utf8')).mode === 'website' ? 'website' : 'heartland';
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not read order settings:', error.message);
    return 'heartland';
  }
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
  return orderMode() === 'heartland' ? html.replaceAll('href="/order"', `href="${HEARTLAND_URL}"`) : html;
}

app.use((req, res, next) => {
  let pathname;
  try { pathname = decodeURIComponent(req.path); } catch { return res.sendStatus(400); }
  if (/^\/order(?:\.html)?\/*$/i.test(pathname) && orderMode() === 'heartland') {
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

app.get('/api/order-settings', (req, res) => {
  const initialized = adminPasswordConfigured();
  res.set('Cache-Control', 'no-store').json({ mode: orderMode(), configured: initialized || localAdminSetupAllowed(req), initialized });
});

app.post('/api/order-settings', rateLimit, (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!['heartland', 'website'].includes(req.body?.mode)) return res.status(400).json({ error: 'Invalid ordering option.' });
  if (!adminPasswordConfigured() && !localAdminSetupAllowed(req)) return res.status(503).json({ error: 'The admin password is not configured on the server.' });
  try {
    if (!verifyAdminPassword(req, req.body?.password)) return res.status(401).json({ error: 'Incorrect admin password.' });
  } catch (error) {
    console.error('Could not verify admin password:', error.message);
    return res.status(500).json({ error: 'Could not verify admin password.' });
  }
  try {
    const temporaryFile = `${ORDER_SETTINGS_FILE}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify({ mode: req.body.mode }));
    fs.renameSync(temporaryFile, ORDER_SETTINGS_FILE);
    res.json({ mode: req.body.mode });
  } catch (error) {
    console.error('Could not save order settings:', error.message);
    res.status(500).json({ error: 'Could not save ordering settings.' });
  }
});

app.post('/api/admin/verify', rateLimit, (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!adminPasswordConfigured() && !localAdminSetupAllowed(req)) return res.status(503).json({ error: 'Set ADMIN_PASSWORD on the server before signing in.' });
  try {
    if (!verifyAdminPassword(req, req.body?.password)) return res.status(401).json({ error: 'Incorrect admin password.' });
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not verify admin password:', error.message);
    res.status(500).json({ error: 'Could not verify admin password.' });
  }
});

app.post('/api/admin/password', rateLimit, (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!adminPasswordConfigured()) return res.status(503).json({ error: 'The admin password is not configured on the server.' });
  if (typeof req.body?.newPassword !== 'string' || req.body.newPassword.length < 12 || req.body.newPassword.length > 1024) {
    return res.status(400).json({ error: 'Use a password between 12 and 1024 characters.' });
  }
  try {
    if (!verifyAdminPassword(req, req.body?.currentPassword)) return res.status(401).json({ error: 'Incorrect current admin password.' });
    storeAdminPassword(req.body.newPassword);
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not change admin password:', error.message);
    res.status(500).json({ error: 'Could not change admin password.' });
  }
});

app.post('/api/order', rateLimit, async (req, res) => {
  if (orderMode() !== 'website') return res.status(403).json({ error: 'Please order through Heartland.' });
  try {
    const order = buildOrder(req.body);
    order.number = 'BP-' + String(++counter).padStart(4, '0');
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
    const order = pending.get(session.id) || {
      number: session.metadata.order, name: session.metadata.name, phone: session.metadata.phone,
      payment: 'card', asap: true, pickup: new Date().toISOString(), lines: [],
      subtotal: session.amount_subtotal, tax: session.amount_total - session.amount_subtotal, total: session.amount_total
    };
    await sendOrderEmail(order);
    res.json({ order: toClient(order) });
  } catch (e) {
    console.error(e.message);
    res.status(400).json({ error: 'Could not verify payment.' });
  }
});

app.use(express.static(SITE_DIR, { extensions: ['html'] }));
app.listen(PORT, () => console.log(`Butler's Pizza running at http://localhost:${PORT}`));
