// XERXES Auth Server v2.0 — clean build
'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// ─── Config ──────────────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const DB_FILE = path.join(DATA_DIR, 'xerxes.db');

// ─── Admin credentials ────────────────────────────────────────────────────────
// Set ADMIN_USER and ADMIN_PASS in Render Environment Variables.
// If not set, a random password is generated and printed once on first boot.
let ADMIN_USER = process.env.ADMIN_USER || '';
let ADMIN_PASS = process.env.ADMIN_HASH || ''; // pre-hashed SHA-256 hex (optional)

// ─── Ensure data directory exists ────────────────────────────────────────────
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// ─── Tiny JSON DB ────────────────────────────────────────────────────────────
function readDB() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return { keys: [], users: [], admin: null, sessions: {} }; }
}
function writeDB(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}
function genToken(len = 32) {
  return crypto.randomBytes(len).toString('hex');
}
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// ─── Boot: ensure admin account ───────────────────────────────────────────────
(function ensureAdmin() {
  const db = readDB();
  if (db.admin) return; // already set up

  const username = ADMIN_USER || 'admin';
  let plainPass, hashPass;

  if (process.env.ADMIN_PASS) {
    // Plain password supplied via env — hash it
    plainPass = process.env.ADMIN_PASS;
    hashPass = sha256(plainPass);
  } else if (ADMIN_PASS) {
    // Pre-hashed supplied
    hashPass = ADMIN_PASS;
    plainPass = '(pre-hashed — see ADMIN_HASH env)';
  } else {
    // Generate random password
    plainPass = genToken(8);
    hashPass = sha256(plainPass);
    console.log('─'.repeat(50));
    console.log(' ADMIN ACCOUNT CREATED (shown only once)');
    console.log(`   username : ${username}`);
    console.log(`   password : ${plainPass}`);
    console.log('─'.repeat(50));
  }

  db.admin = { user: username, hash: hashPass };
  ADMIN_USER = username;
  ADMIN_PASS = hashPass;
  writeDB(db);
})();

// Update in-memory from DB if already existed
(function loadAdminFromDB() {
  const db = readDB();
  if (db.admin) {
    ADMIN_USER = db.admin.user;
    ADMIN_PASS = db.admin.hash;
  }
})();

// ─── Session store (in-memory + DB backup) ───────────────────────────────────
const sessions = {}; // token -> { user, expires }

function createSession(user) {
  const token = genToken(24);
  const expires = Date.now() + 8 * 60 * 60 * 1000; // 8 hours
  sessions[token] = { user, expires };
  return token;
}
function getSession(token) {
  if (!token) return null;
  const s = sessions[token];
  if (!s) return null;
  if (Date.now() > s.expires) { delete sessions[token]; return null; }
  return s;
}

// ─── MIME types ───────────────────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.ico':  'image/x-icon',
  '.svg':  'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

// ─── Static file server ───────────────────────────────────────────────────────
const ROOT_DIR = path.resolve('.');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

function serveStatic(res, filePath) {
  // Try public/ first, then root
  const candidates = [
    path.join(PUBLIC_DIR, filePath),
    path.join(ROOT_DIR, filePath),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const ext = path.extname(candidate).toLowerCase();
      const mime = MIME[ext] || 'application/octet-stream';
      const data = fs.readFileSync(candidate);
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': data.length,
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(data);
      return true;
    }
  }
  return false;
}

// ─── Response helpers ─────────────────────────────────────────────────────────
function send(res, status, body, extra = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json, 'utf8'),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-session-token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE',
    ...extra,
  });
  res.end(json);
}

function ok(res, data = {}) { send(res, 200, { ok: true, ...data }); }
function fail(res, status, msg) { send(res, status, { ok: false, message: msg }); }

// ─── Body parser ──────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { resolve({}); }
    });
    req.on('error', reject);
  });
}

// ─── Auth middleware ───────────────────────────────────────────────────────────
function requireAdmin(req, res) {
  const token = req.headers['x-session-token'] || '';
  const s = getSession(token);
  if (!s) { fail(res, 401, 'กรุณาล็อกอินก่อน'); return null; }
  return s;
}

// ─── API: generate license key ────────────────────────────────────────────────
function genKey(prefix = 'XERXES') {
  const seg = () => crypto.randomBytes(4).toString('hex').toUpperCase();
  return `${prefix}-${seg()}-${seg()}-${seg()}-${seg()}`;
}

// ─── License key logic ────────────────────────────────────────────────────────
function findKey(db, key) {
  return db.keys.find(k => k.key === key) || null;
}

// ─── Router ───────────────────────────────────────────────────────────────────
async function router(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;
  const method = req.method.toUpperCase();

  // CORS preflight
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-session-token',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE',
    });
    res.end();
    return;
  }

  // ── Admin login ────────────────────────────────────────────────────────────
  if (pathname === '/api/admin/login' && method === 'POST') {
    const body = await readBody(req);
    const { username, password } = body;
    if (!username || !password) return fail(res, 400, 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');

    const hashInput = sha256(password);
    const userOk = safeEq(username, ADMIN_USER);
    const passOk = safeEq(hashInput, ADMIN_PASS);

    if (!userOk || !passOk) return fail(res, 401, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    const token = createSession(username);
    return ok(res, { token });
  }

  // ── Admin logout ────────────────────────────────────────────────────────────
  if (pathname === '/api/admin/logout' && method === 'POST') {
    const token = req.headers['x-session-token'] || '';
    if (sessions[token]) delete sessions[token];
    return ok(res, { message: 'ออกจากระบบสำเร็จ' });
  }

  // ── Admin: get all keys ────────────────────────────────────────────────────
  if (pathname === '/api/admin/keys' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const db = readDB();
    return ok(res, { keys: db.keys });
  }

  // ── Admin: create key(s) ───────────────────────────────────────────────────
  if (pathname === '/api/admin/keys' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const body = await readBody(req);
    const count = Math.min(parseInt(body.count || '1', 10), 100);
    const days = parseInt(body.days || '30', 10);
    const prefix = (body.prefix || 'XERXES').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10) || 'XERXES';
    const note = (body.note || '').slice(0, 128);
    const db = readDB();
    const created = [];
    const expiresAt = days > 0 ? Date.now() + days * 86400000 : null;
    for (let i = 0; i < count; i++) {
      const key = { key: genKey(prefix), note, createdAt: Date.now(), expiresAt, hwid: null, used: false };
      db.keys.push(key);
      created.push(key);
    }
    writeDB(db);
    return ok(res, { created });
  }

  // ── Admin: delete key ──────────────────────────────────────────────────────
  if (pathname.startsWith('/api/admin/keys/') && method === 'DELETE') {
    if (!requireAdmin(req, res)) return;
    const keyId = decodeURIComponent(pathname.replace('/api/admin/keys/', ''));
    const db = readDB();
    const idx = db.keys.findIndex(k => k.key === keyId);
    if (idx === -1) return fail(res, 404, 'ไม่พบ key นี้');
    db.keys.splice(idx, 1);
    writeDB(db);
    return ok(res, { message: 'ลบ key สำเร็จ' });
  }

  // ── Admin: reset HWID ─────────────────────────────────────────────────────
  if (pathname.startsWith('/api/admin/keys/') && pathname.endsWith('/reset-hwid') && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const keyId = decodeURIComponent(pathname.replace('/api/admin/keys/', '').replace('/reset-hwid', ''));
    const db = readDB();
    const k = findKey(db, keyId);
    if (!k) return fail(res, 404, 'ไม่พบ key นี้');
    k.hwid = null;
    writeDB(db);
    return ok(res, { message: 'รีเซ็ต HWID สำเร็จ' });
  }

  // ── Admin: get users ───────────────────────────────────────────────────────
  if (pathname === '/api/admin/users' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const db = readDB();
    return ok(res, { users: db.users || [] });
  }

  // ── Admin: stats ───────────────────────────────────────────────────────────
  if (pathname === '/api/admin/stats' && method === 'GET') {
    if (!requireAdmin(req, res)) return;
    const db = readDB();
    const now = Date.now();
    const total = db.keys.length;
    const active = db.keys.filter(k => !k.expiresAt || k.expiresAt > now).length;
    const expired = total - active;
    const used = db.keys.filter(k => k.used).length;
    return ok(res, { total, active, expired, used, users: (db.users || []).length });
  }

  // ── Admin: change password ────────────────────────────────────────────────
  if (pathname === '/api/admin/change-password' && method === 'POST') {
    if (!requireAdmin(req, res)) return;
    const body = await readBody(req);
    const { oldPassword, newPassword } = body;
    if (!oldPassword || !newPassword) return fail(res, 400, 'กรุณากรอกรหัสผ่านเก่าและใหม่');
    if (!safeEq(sha256(oldPassword), ADMIN_PASS)) return fail(res, 401, 'รหัสผ่านเก่าไม่ถูกต้อง');
    if (newPassword.length < 6) return fail(res, 400, 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร');
    const db = readDB();
    ADMIN_PASS = sha256(newPassword);
    db.admin.hash = ADMIN_PASS;
    writeDB(db);
    return ok(res, { message: 'เปลี่ยนรหัสผ่านสำเร็จ' });
  }

  // ── Client: auth (verify key + HWID) ──────────────────────────────────────
  // POST /api/auth  { key, hwid, appVersion }
  if (pathname === '/api/auth' && method === 'POST') {
    const body = await readBody(req);
    const { key: keyStr, hwid, appVersion } = body;
    if (!keyStr || !hwid) return fail(res, 400, 'ต้องส่ง key และ hwid');

    const db = readDB();
    const k = findKey(db, keyStr);
    if (!k) return fail(res, 403, 'Key ไม่ถูกต้อง');

    const now = Date.now();
    if (k.expiresAt && k.expiresAt < now) return fail(res, 403, 'Key หมดอายุแล้ว');

    // HWID lock
    if (!k.hwid) {
      k.hwid = hwid;
      k.used = true;
      k.firstUsed = now;
      writeDB(db);
    } else if (!safeEq(k.hwid, hwid)) {
      return fail(res, 403, 'HWID ไม่ตรงกับที่ลงทะเบียนไว้');
    }

    return ok(res, {
      message: 'ยืนยันสิทธิ์สำเร็จ',
      key: k.key,
      expiresAt: k.expiresAt,
      hwid: k.hwid,
    });
  }

  // ── Dashboard ─────────────────────────────────────────────────────────────
  if (pathname === '/dashboard' || pathname === '/dashboard.html') {
    const data = fs.readFileSync(path.join(ROOT_DIR, 'dashboard.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
    return;
  }

  // ── Static files ──────────────────────────────────────────────────────────
  const filePath = pathname === '/' ? '/index.html' : pathname;
  if (serveStatic(res, filePath)) return;

  // 404
  fail(res, 404, 'ไม่พบหน้านี้');
}

// ─── HTTP Server ──────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  try {
    await router(req, res);
  } catch (err) {
    console.error('Server error:', err);
    try { fail(res, 500, 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์'); } catch {}
  }
});

server.listen(PORT, HOST, () => {
  console.log(`XERXES server listening on http://${HOST}:${PORT}`);
});
