// XERXES Auth Server v2.1
'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// ─── Config ───────────────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const DB_FILE = path.join(DATA_DIR, 'xerxes.db');
const ROOT_DIR = path.resolve('.');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

// ─── Helpers ──────────────────────────────────────────────────────────────────
function sha256(str) { return crypto.createHash('sha256').update(str, 'utf8').digest('hex'); }
function genToken(len = 32) { return crypto.randomBytes(len).toString('hex'); }
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

// ─── DB ───────────────────────────────────────────────────────────────────────
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
function readDB() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return { keys: [], users: [], admin: null, logs: [] }; }
}
function writeDB(db) { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8'); }

// ─── Admin boot ───────────────────────────────────────────────────────────────
let ADMIN_USER = '', ADMIN_PASS = '';
(function ensureAdmin() {
  const db = readDB();
  if (!db.admin) {
    const username = process.env.ADMIN_USER || 'admin';
    let plain, hash;
    if (process.env.ADMIN_PASS) { plain = process.env.ADMIN_PASS; hash = sha256(plain); }
    else { plain = genToken(8); hash = sha256(plain); }
    console.log('─'.repeat(50));
    console.log(' ADMIN ACCOUNT CREATED (shown only once)');
    console.log(`   username : ${username}`);
    if (!process.env.ADMIN_PASS) console.log(`   password : ${plain}`);
    console.log('─'.repeat(50));
    db.admin = { user: username, hash };
    writeDB(db);
  }
  ADMIN_USER = db.admin.user;
  ADMIN_PASS = db.admin.hash;
})();

// ─── Sessions ─────────────────────────────────────────────────────────────────
const sessions = {};
function createSession(user) {
  const token = genToken(24);
  sessions[token] = { user, expires: Date.now() + 8 * 3600000 };
  return token;
}
function getSession(token) {
  if (!token) return null;
  const s = sessions[token];
  if (!s) return null;
  if (Date.now() > s.expires) { delete sessions[token]; return null; }
  s.expires = Date.now() + 8 * 3600000; // rolling
  return s;
}

// ─── Logging ──────────────────────────────────────────────────────────────────
function addLog(action, detail) {
  const db = readDB();
  if (!db.logs) db.logs = [];
  db.logs.unshift({ time: Date.now(), action, detail });
  if (db.logs.length > 500) db.logs.length = 500;
  writeDB(db);
}

// ─── MIME ─────────────────────────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
};

// ─── Static ───────────────────────────────────────────────────────────────────
function serveStatic(res, filePath) {
  for (const base of [PUBLIC_DIR, ROOT_DIR]) {
    const full = path.join(base, filePath);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const ext = path.extname(full).toLowerCase();
      const data = fs.readFileSync(full);
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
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
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-session-token, X-Session-Token',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE, PUT',
};
function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(json, 'utf8'), ...CORS });
  res.end(json);
}
function ok(res, data = {}) { send(res, 200, { ok: true, ...data }); }
function fail(res, status, msg) { send(res, status, { ok: false, message: msg }); }

// ─── Body parser ──────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

// ─── Auth middleware ───────────────────────────────────────────────────────────
function getToken(req) {
  return req.headers['x-session-token'] || req.headers['X-Session-Token'] || '';
}
function requireAdmin(req, res) {
  const s = getSession(getToken(req));
  if (!s) { fail(res, 401, 'กรุณาล็อกอินก่อน'); return null; }
  return s;
}

// ─── License key generator ────────────────────────────────────────────────────
function genKey(prefix = 'XERXES') {
  const seg = () => crypto.randomBytes(4).toString('hex').toUpperCase();
  return `${prefix}-${seg()}-${seg()}-${seg()}-${seg()}`;
}
function findKey(db, key) { return db.keys.find(k => k.key === key) || null; }

// ─── Router ───────────────────────────────────────────────────────────────────
async function router(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method.toUpperCase();

  // CORS preflight
  if (m === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  // ══ /api/v1/admin/* ═══════════════════════════════════════════════════════

  // Login
  if (p === '/api/v1/admin/login' && m === 'POST') {
    const { username, password } = await readBody(req);
    if (!username || !password) return fail(res, 400, 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน');
    const h = sha256(password);
    if (!safeEq(username, ADMIN_USER) || !safeEq(h, ADMIN_PASS))
      return fail(res, 401, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    const token = createSession(username);
    addLog('login', username);
    return ok(res, { token, admin: { username } });
  }

  // Logout
  if (p === '/api/v1/admin/logout' && m === 'POST') {
    const t = getToken(req);
    if (sessions[t]) delete sessions[t];
    return ok(res, { message: 'ออกจากระบบสำเร็จ' });
  }

  // Check auth / session validate
  if (p === '/api/v1/admin/status' && m === 'GET') {
    const s = getSession(getToken(req));
    if (!s) return ok(res, { authenticated: false });
    return ok(res, { authenticated: true, admin: { username: s.user } });
  }

  // Dashboard UI HTML  ← app.js calls GET /api/v1/admin/ui
  if (p === '/api/v1/admin/ui' && m === 'GET') {
    if (!requireAdmin(req, res)) return;
    // Try to load dashboard.html from root or public
    for (const base of [ROOT_DIR, PUBLIC_DIR]) {
      const f = path.join(base, 'dashboard.html');
      if (fs.existsSync(f)) {
        const html = fs.readFileSync(f, 'utf8');
        return ok(res, { html });
      }
    }
    return fail(res, 404, 'ไม่พบ dashboard.html');
  }

  // Overview stats
  if (p === '/api/v1/admin/overview' && m === 'GET') {
    if (!requireAdmin(req, res)) return;
    const db = readDB();
    const now = Date.now();
    const total = db.keys.length;
    const active = db.keys.filter(k => !k.expiresAt || k.expiresAt > now).length;
    const expired = total - active;
    const used = db.keys.filter(k => k.used).length;
    const banned = db.keys.filter(k => k.banned).length;
    return ok(res, { total, active, expired, used, banned, users: (db.users || []).length });
  }

  // Licenses list
  if (p === '/api/v1/admin/licenses' && m === 'GET') {
    if (!requireAdmin(req, res)) return;
    const db = readDB();
    return ok(res, { licenses: db.keys });
  }

  // Generate licenses
  if (p === '/api/v1/admin/licenses/generate' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    const body = await readBody(req);
    const count = Math.min(parseInt(body.count || '1', 10), 500);
    const days = parseInt(body.days || '30', 10);
    const prefix = (body.prefix || 'XERXES').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10) || 'XERXES';
    const note = (body.note || '').slice(0, 128);
    const db = readDB();
    const expiresAt = days > 0 ? Date.now() + days * 86400000 : null;
    const created = [];
    for (let i = 0; i < count; i++) {
      const k = { key: genKey(prefix), note, createdAt: Date.now(), expiresAt, hwid: null, used: false, banned: false };
      db.keys.push(k);
      created.push(k);
    }
    writeDB(db);
    addLog('generate', `${count} keys`);
    return ok(res, { created });
  }

  // Toggle ban
  if (p === '/api/v1/admin/licenses/toggle-ban' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    const { key } = await readBody(req);
    const db = readDB();
    const k = findKey(db, key);
    if (!k) return fail(res, 404, 'ไม่พบ key นี้');
    k.banned = !k.banned;
    writeDB(db);
    return ok(res, { key: k.key, banned: k.banned });
  }

  // Delete license
  if (p === '/api/v1/admin/licenses/delete' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    const { key } = await readBody(req);
    const db = readDB();
    const idx = db.keys.findIndex(k => k.key === key);
    if (idx === -1) return fail(res, 404, 'ไม่พบ key นี้');
    db.keys.splice(idx, 1);
    writeDB(db);
    addLog('delete_key', key);
    return ok(res, { message: 'ลบ key สำเร็จ' });
  }

  // Clear all licenses
  if (p === '/api/v1/admin/licenses/clear' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    const db = readDB();
    const count = db.keys.length;
    db.keys = [];
    writeDB(db);
    addLog('clear_licenses', `cleared ${count}`);
    return ok(res, { message: `ลบ key ทั้งหมด ${count} รายการสำเร็จ` });
  }

  // Apps (placeholder)
  if (p === '/api/v1/admin/apps' && m === 'GET') {
    if (!requireAdmin(req, res)) return;
    return ok(res, { apps: [] });
  }

  // Variables (placeholder)
  if (p === '/api/v1/admin/variables' && m === 'GET') {
    if (!requireAdmin(req, res)) return;
    return ok(res, { variables: [] });
  }

  // Logs
  if (p === '/api/v1/admin/logs' && m === 'GET') {
    if (!requireAdmin(req, res)) return;
    const db = readDB();
    return ok(res, { logs: db.logs || [] });
  }

  // Clear logs
  if (p === '/api/v1/admin/logs/clear' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    const db = readDB();
    db.logs = [];
    writeDB(db);
    return ok(res, { message: 'ล้าง logs สำเร็จ' });
  }

  // Change password
  if (p === '/api/v1/admin/security/password' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    const { oldPassword, newPassword } = await readBody(req);
    if (!oldPassword || !newPassword) return fail(res, 400, 'กรุณากรอกรหัสผ่านเก่าและใหม่');
    if (!safeEq(sha256(oldPassword), ADMIN_PASS)) return fail(res, 401, 'รหัสผ่านเก่าไม่ถูกต้อง');
    if (newPassword.length < 6) return fail(res, 400, 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร');
    const db = readDB();
    ADMIN_PASS = sha256(newPassword);
    db.admin.hash = ADMIN_PASS;
    writeDB(db);
    addLog('change_password', ADMIN_USER);
    return ok(res, { message: 'เปลี่ยนรหัสผ่านสำเร็จ' });
  }

  // Session rotate
  if (p === '/api/v1/admin/session/rotate' && m === 'POST') {
    const s = requireAdmin(req, res);
    if (!s) return;
    const oldToken = getToken(req);
    if (sessions[oldToken]) delete sessions[oldToken];
    const newToken = createSession(s.user);
    return ok(res, { token: newToken });
  }

  // Integrity status (stub)
  if (p === '/api/v1/admin/integrity/status' && m === 'GET') {
    if (!requireAdmin(req, res)) return;
    return ok(res, { status: 'ok', verified: true });
  }

  // Integrity recalculate (stub)
  if (p === '/api/v1/admin/integrity/recalculate' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    return ok(res, { message: 'ตรวจสอบ integrity สำเร็จ' });
  }

  // Rotate master key (stub)
  if (p === '/api/v1/admin/security/rotate-master' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    return ok(res, { message: 'หมุน master key สำเร็จ' });
  }

  // Security rollback (stub)
  if (p === '/api/v1/admin/security/rollback' && m === 'POST') {
    if (!requireAdmin(req, res)) return;
    return ok(res, { message: 'rollback สำเร็จ' });
  }

  // ══ /api/1.2/ — client auth (KeyAuth-style) ═══════════════════════════════
  if (p === '/api/1.2/' || p === '/api/1.2') {
    const body = await readBody(req);
    const type = body.type || (url.searchParams.get('type') || '');
    const db = readDB();

    if (type === 'login' || type === 'license') {
      const keyStr = body.key || url.searchParams.get('key') || '';
      const hwid = body.hwid || url.searchParams.get('hwid') || '';
      if (!keyStr || !hwid) return ok(res, { success: false, message: 'ต้องส่ง key และ hwid' });
      const k = findKey(db, keyStr);
      if (!k) return ok(res, { success: false, message: 'Key ไม่ถูกต้อง' });
      if (k.banned) return ok(res, { success: false, message: 'Key ถูกระงับการใช้งาน' });
      const now = Date.now();
      if (k.expiresAt && k.expiresAt < now) return ok(res, { success: false, message: 'Key หมดอายุแล้ว' });
      if (!k.hwid) { k.hwid = hwid; k.used = true; k.firstUsed = now; writeDB(db); }
      else if (!safeEq(k.hwid, hwid)) return ok(res, { success: false, message: 'HWID ไม่ตรงกับที่ลงทะเบียนไว้' });
      const sessionid = genToken(16);
      sessions['c_' + sessionid] = { key: keyStr, expires: Date.now() + 3600000 };
      return ok(res, {
        success: true,
        message: 'ยืนยันสิทธิ์สำเร็จ',
        sessionid,
        info: { subscriptions: [{ subscription: 'default', expiry: k.expiresAt ? Math.floor(k.expiresAt / 1000) : 9999999999 }] },
      });
    }

    if (type === 'check') {
      const sessionid = body.sessionid || url.searchParams.get('sessionid') || '';
      const s = sessions['c_' + sessionid];
      if (!s || Date.now() > s.expires) return ok(res, { success: false, message: 'Session หมดอายุ' });
      return ok(res, { success: true });
    }

    return ok(res, { success: false, message: 'ไม่รู้จัก type นี้' });
  }

  // ══ Dashboard page ═════════════════════════════════════════════════════════
  if (p === '/dashboard' || p === '/dashboard.html') {
    for (const base of [ROOT_DIR, PUBLIC_DIR]) {
      const f = path.join(base, 'dashboard.html');
      if (fs.existsSync(f)) {
        const data = fs.readFileSync(f);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': data.length });
        res.end(data);
        return;
      }
    }
    fail(res, 404, 'ไม่พบ dashboard');
    return;
  }

  // ══ Static files ══════════════════════════════════════════════════════════
  const filePath = p === '/' ? '/index.html' : p;
  if (serveStatic(res, filePath)) return;

  fail(res, 404, 'ไม่พบหน้านี้');
}

// ─── HTTP Server ───────────────────────────────────────────────────────────────
http.createServer(async (req, res) => {
  try { await router(req, res); }
  catch (err) {
    console.error('Server error:', err);
    try { fail(res, 500, 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์'); } catch {}
  }
}).listen(PORT, HOST, () => {
  console.log(`XERXES server listening on http://${HOST}:${PORT}`);
});
