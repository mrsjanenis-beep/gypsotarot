// ให้ยิปโซทำนาย — every /api/* request lands here (see vercel.json). Runs as a Vercel Node.js function.
'use strict';
const crypto = require('node:crypto');
const R = require('./_lib/reading');
const { db, auth, authAdmin, storage, SbError, configured } = require('./_lib/sb');

const E = process.env;
const CFG = {
  baseUrl: (E.BASE_URL || '').replace(/\/+$/, ''),
  bankName: E.BANK_NAME || '', bankNo: E.BANK_ACCOUNT_NO || '', bankHolder: E.BANK_ACCOUNT_NAME || '', promptpay: E.PROMPTPAY_ID || '',
  slipBranch: E.SLIPOK_BRANCH_ID || '', slipKey: E.SLIPOK_API_KEY || '', slipUrl: E.SLIPOK_URL || 'https://api.slipok.com/api/line/apikey/',
  adminEmail: (E.ADMIN_EMAIL || '').toLowerCase(), payMinutes: +(E.PAY_MINUTES || 10),
  secure: E.COOKIE_SECURE !== '0'
};
// Prices. The credits each package adds are also written in supabase/schema.sql (function credit_order): change both together.
const PACKAGES = {
  single1: { name: 'คำถามเจาะจง 1 คำถาม', price: 39 }, single3: { name: 'คำถามเจาะจง 3 คำถาม', price: 100 },
  single5: { name: 'คำถามเจาะจง 5 คำถาม', price: 180 }, single10: { name: 'คำถามเจาะจง 10 คำถาม', price: 270 },
  cmp2: { name: 'คำถามเปรียบเทียบ 2 อย่าง', price: 69 }, cmp3: { name: 'คำถามเปรียบเทียบ 3 อย่าง', price: 89 }
};

// ---------- small helpers ----------
function send(res, code, body, cookies = []) {
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (cookies.length) h['Set-Cookie'] = cookies;
  res.writeHead(code, h); res.end(JSON.stringify(body));
}
const fail = (res, code, msg, cookies) => send(res, code, { ok: false, error: msg }, cookies);
async function readBody(req, limit) {
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body; // Vercel already parsed it
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('too big'), { code: 413 }); chunks.push(c); }
  const t = Buffer.concat(chunks).toString('utf8');
  try { return t ? JSON.parse(t) : {}; } catch { throw Object.assign(new Error('bad json'), { code: 400 }); }
}
function cookiesOf(req) {
  const o = {};
  for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return o;
}
const cookie = (name, val, maxAge) => `${name}=${encodeURIComponent(val)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${CFG.secure ? '; Secure' : ''}`;
const sessionCookies = s => [cookie('sb_at', s.access_token, Math.max(60, (s.expires_in || 3600) - 30)), cookie('sb_rt', s.refresh_token, 60 * 86400)];
const clearCookies = () => [cookie('sb_at', '', 0), cookie('sb_rt', '', 0)];
const ipOf = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const enc = db.enc;
// 3-20 characters: Thai or English letters, numbers, underscore or dot
const USERNAME = /^[A-Za-z0-9_.\u0E00-\u0E7F]{3,20}$/;
const usernameTaken = async u => !!(await db.one('profiles', `select=id&username_lc=eq.${enc(u.toLowerCase())}`));
const authMsg = e => {
  const m = JSON.stringify(e.body || '').toLowerCase();
  if (m.includes('already') || m.includes('registered')) return 'อีเมลนี้สมัครไว้แล้ว ลองเข้าสู่ระบบ';
  if (m.includes('not confirmed')) return 'ยังไม่ได้ยืนยันอีเมล กรุณากดลิงก์ยืนยันในอีเมลที่ได้รับก่อน';
  if (m.includes('invalid login') || m.includes('invalid_credentials')) return 'อีเมลหรือรหัสผ่านไม่ถูกต้อง';
  if (m.includes('password')) return 'รหัสผ่านนี้ใช้ไม่ได้ ลองตั้งให้ยาวขึ้นและมีทั้งตัวอักษรกับตัวเลข';
  if (e.status === 429) return 'ลองหลายครั้งเกินไป รอสักครู่แล้วลองใหม่';
  return 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง';
};

// who is calling: check the access token with Supabase, refresh it when it has expired
async function whoami(req, outCookies) {
  const c = cookiesOf(req);
  let user = null;
  if (c.sb_at) { try { user = await auth('GET', 'user', undefined, c.sb_at); } catch { user = null; } }
  if (!user && c.sb_rt) {
    try {
      const s = await auth('POST', 'token?grant_type=refresh_token', { refresh_token: c.sb_rt });
      outCookies.push(...sessionCookies(s)); user = s.user;
    } catch { outCookies.push(...clearCookies()); }
  }
  if (!user) return null;
  const p = await db.one('profiles', `select=*&id=eq.${enc(user.id)}`);
  return p ? { ...p, email: user.email } : null;
}
const publicUser = u => u && { id: u.id, username: u.username, nickname: u.nickname, email: u.email, admin: !!u.is_admin, credits: { single: u.c_single, cmp2: u.c_cmp2, cmp3: u.c_cmp3 } };
const ms = t => Date.parse(t);
function orderView(o) {
  return { id: o.id, pkg: o.pkg, name: PACKAGES[o.pkg].name, amount: Number(o.amount), status: o.status, note: o.note,
    created_at: ms(o.created_at), expires_at: ms(o.expires_at), seconds_left: Math.max(0, Math.round((ms(o.expires_at) - Date.now()) / 1000)),
    bank: { name: CFG.bankName, no: CFG.bankNo, holder: CFG.bankHolder, promptpay: CFG.promptpay } };
}

// ---------- SlipOK ----------
const digitsX = s => String(s || '').replace(/[^0-9xX]/g, '').toUpperCase();
function accountMatches(masked, mine) {
  const a = digitsX(masked), b = String(mine || '').replace(/\D/g, '');
  if (!a || !b) return null;
  for (let i = 1; i <= Math.min(a.length, b.length); i++) { const ch = a[a.length - i]; if (ch !== 'X' && ch !== b[b.length - i]) return false; }
  return true;
}
async function slipOk(buf, mime, amount) {
  const fd = new FormData();
  fd.append('files', new Blob([buf], { type: mime }), 'slip.jpg');
  fd.append('log', 'true');
  fd.append('amount', String(amount));
  const r = await fetch(CFG.slipUrl + encodeURIComponent(CFG.slipBranch), { method: 'POST', headers: { 'x-authorization': CFG.slipKey }, body: fd, signal: AbortSignal.timeout(20000) });
  try { return await r.json(); } catch { return {}; }
}
const setOrder = (id, patch) => db.update('orders', `id=eq.${enc(id)}`, patch);

async function handleSlip(req, res, user, orderId, ck) {
  const o = await db.one('orders', `select=*&id=eq.${enc(orderId)}&user_id=eq.${enc(user.id)}`);
  if (!o) return fail(res, 404, 'ไม่พบรายการนี้', ck);
  if (o.status === 'paid') return send(res, 200, { ok: true, status: 'paid' }, ck);
  if (!['pending', 'expired', 'rejected'].includes(o.status)) return fail(res, 400, 'รายการนี้ส่งสลิปไปแล้ว รอร้านตรวจสอบ', ck);
  if (Date.now() > ms(o.created_at) + 60 * 60e3) return fail(res, 400, 'รายการนี้หมดอายุแล้ว ถ้าโอนเงินไปแล้วกรุณาติดต่อร้านทาง LINE', ck);
  const b = await readBody(req, 4 * 1024 * 1024);
  const payer = clean(b.payer_name, 80), bank = clean(b.payer_bank, 40);
  if (!payer || !bank) return fail(res, 400, 'กรุณากรอกชื่อผู้โอนและธนาคาร', ck);
  const m = String(b.image || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return fail(res, 400, 'กรุณาแนบรูปสลิป (JPG, PNG หรือ WEBP)', ck);
  const buf = Buffer.from(m[2], 'base64');
  const path = `${user.id}/${o.id}-${Date.now()}.${m[1].split('/')[1].replace('jpeg', 'jpg')}`;
  await storage.upload(path, buf, m[1]);
  await setOrder(o.id, { payer_name: payer, payer_bank: bank, slip_path: path });

  const review = async note => { await setOrder(o.id, { status: 'review', note }); return send(res, 200, { ok: true, status: 'review', message: 'ได้รับสลิปแล้ว ร้านจะตรวจสอบและเติมสิทธิ์ให้โดยเร็ว' }, ck); };
  const reject = async (note, msg) => { await setOrder(o.id, { status: 'rejected', note }); return fail(res, 400, msg, ck); };
  if (!CFG.slipBranch || !CFG.slipKey) return review('ยังไม่ได้ตั้งค่า SlipOK');

  let j; try { j = await slipOk(buf, m[1], Number(o.amount)); } catch { return review('เชื่อมต่อ SlipOK ไม่ได้'); }
  const d = j.data || {};
  if (j.success && d.success !== false) {
    const ref = String(d.transRef || '');
    if (!ref) return review('SlipOK ไม่ส่งเลขอ้างอิงกลับมา');
    if (await db.one('orders', `select=id&trans_ref=eq.${enc(ref)}&id=neq.${enc(o.id)}`)) return reject('สลิปซ้ำกับรายการอื่น', 'สลิปนี้ถูกใช้ไปแล้ว');
    if (Math.abs(Number(d.amount) - Number(o.amount)) > 0.001) return reject(`ยอดในสลิป ${d.amount} ไม่ตรง`, `ยอดเงินในสลิปไม่ตรงกับยอดที่ต้องชำระ (${o.amount} บาท)`);
    const acc = accountMatches(d.receiver?.account?.value, CFG.bankNo), pp = accountMatches(d.receiver?.proxy?.value, CFG.promptpay);
    if (acc === false && pp !== true) return reject('บัญชีผู้รับไม่ตรง', 'สลิปนี้ไม่ได้โอนเข้าบัญชีของร้าน');
    const paidAt = Date.parse(d.transTimestamp || '');
    if (paidAt && (paidAt > ms(o.expires_at) + 2 * 60e3 || paidAt < ms(o.created_at) - 2 * 60e3)) return review('โอนนอกช่วงเวลาที่กำหนด');
    try { await db.rpc('credit_order', { p_order: o.id, p_ref: ref, p_slip: d, p_note: null }); }
    catch (e) { if (JSON.stringify(e.body || '').includes('23505')) return reject('สลิปซ้ำ', 'สลิปนี้ถูกใช้ไปแล้ว'); throw e; }
    return send(res, 200, { ok: true, status: 'paid', message: 'ชำระเงินสำเร็จ เติมสิทธิ์ให้แล้ว' }, ck);
  }
  const code = j.code;
  const msgs = { 1012: 'สลิปนี้ถูกใช้ไปแล้ว', 1013: `ยอดเงินในสลิปไม่ตรงกับยอดที่ต้องชำระ (${o.amount} บาท)`, 1014: 'สลิปนี้ไม่ได้โอนเข้าบัญชีของร้าน' };
  if (msgs[code]) return reject(`SlipOK ${code}`, msgs[code]);
  if ([1005, 1006, 1007, 1008, 1011].includes(code)) return fail(res, 400, 'อ่าน QR บนสลิปไม่ได้ กรุณาแนบรูปสลิปที่ชัดและไม่ถูกตัด', ck);
  return review(`SlipOK ${code || 'ไม่ทราบสาเหตุ'}: ${clean(j.message, 120)}`);
}

// ---------- routes ----------
async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = '/api/' + (url.searchParams.get('path') || url.pathname.replace(/^\/api\/?/, '')).replace(/^\/+|\/+$/g, '');
  const m = req.method;
  if (!configured) return fail(res, 503, 'เว็บยังไม่ได้ตั้งค่า Supabase');
  if (m === 'POST' && req.headers['x-requested-with'] !== 'yibso') return fail(res, 403, 'forbidden');
  const ck = [];
  const needAuth = !['/api/register', '/api/login', '/api/forgot', '/api/reset', '/api/username'].includes(p);
  const user = needAuth ? await whoami(req, ck) : null;
  const need = () => { if (!user) { fail(res, 401, 'กรุณาเข้าสู่ระบบก่อน', ck); return false; } return true; };
  let mm;

  if (p === '/api/me' && m === 'GET') return send(res, 200, { ok: true, user: publicUser(user), packages: PACKAGES, presets: R.PRESETS.map(x => x.q) }, ck);

  if (p === '/api/username' && m === 'GET') {
    const u = clean(url.searchParams.get('u'), 40);
    if (!USERNAME.test(u)) return send(res, 200, { ok: true, available: false, reason: 'ใช้ตัวอักษรไทยหรืออังกฤษ ตัวเลข _ หรือ . ยาว 3–20 ตัว' });
    return send(res, 200, { ok: true, available: !(await usernameTaken(u)), reason: 'มีชื่อบัญชีนี้แล้ว' });
  }
  if (p === '/api/register' && m === 'POST') {
    const b = await readBody(req, 20000);
    const nickname = clean(b.nickname, 40), username = clean(b.username, 40), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || '');
    const birthdate = /^\d{4}-\d{2}-\d{2}$/.test(b.birthdate || '') ? b.birthdate : null;
    if (!USERNAME.test(username)) return fail(res, 400, 'ชื่อบัญชีผู้ใช้ใช้ตัวอักษรไทยหรืออังกฤษ ตัวเลข _ หรือ . ยาว 3–20 ตัว');
    if (!nickname) return fail(res, 400, 'กรุณากรอกชื่อเล่น');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, 'อีเมลไม่ถูกต้อง');
    if (await usernameTaken(username)) return fail(res, 400, 'มีชื่อบัญชีนี้แล้ว');
    if (pw.length < 8) return fail(res, 400, 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร');
    if (b.accept !== true) return fail(res, 400, 'กรุณายอมรับข้อตกลงและนโยบายก่อนสมัคร');
    let s;
    try { s = await auth('POST', `signup${CFG.baseUrl ? '?redirect_to=' + enc(CFG.baseUrl + '/login?confirmed=1') : ''}`, { email, password: pw, data: { nickname } }); }
    catch (e) { return fail(res, 400, authMsg(e)); }
    const u = s.user || s;                                       // with email confirmation on, Supabase returns the user alone
    if (!u?.id || (Array.isArray(u.identities) && u.identities.length === 0)) return fail(res, 400, 'อีเมลนี้สมัครไว้แล้ว ลองเข้าสู่ระบบ');
    try {
      await db.insert('profiles', { id: u.id, email, username, nickname, birthdate, accepted_at: new Date().toISOString(), is_admin: !!CFG.adminEmail && email === CFG.adminEmail });
    } catch (e) {
      if (!JSON.stringify(e.body || '').includes('23505')) throw e;
      try { await authAdmin('DELETE', `users/${enc(u.id)}`); } catch { /* leave it; the account has no profile */ }
      return fail(res, 400, 'มีชื่อบัญชีนี้แล้ว');
    }
    if (s.access_token) return send(res, 200, { ok: true }, sessionCookies(s));
    return send(res, 200, { ok: true, confirm: true, message: 'สมัครสำเร็จ กรุณาเปิดอีเมลแล้วกดลิงก์ยืนยัน จากนั้นเข้าสู่ระบบได้เลย' });
  }
  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req, 20000);
    let email = clean(b.email, 120).toLowerCase();
    if (email && !email.includes('@')) {                         // signed in with a username
      const prof = await db.one('profiles', `select=email&username_lc=eq.${enc(email)}`);
      if (!prof) return fail(res, 400, 'ชื่อบัญชีผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
      email = prof.email;
    }
    try { const s = await auth('POST', 'token?grant_type=password', { email, password: String(b.password || '') }); return send(res, 200, { ok: true }, sessionCookies(s)); }
    catch (e) { return fail(res, 400, authMsg(e)); }
  }
  if (p === '/api/logout' && m === 'POST') {
    const at = cookiesOf(req).sb_at; if (at) { try { await auth('POST', 'logout', {}, at); } catch { /* already gone */ } }
    return send(res, 200, { ok: true }, clearCookies());
  }
  if (p === '/api/forgot' && m === 'POST') {
    const b = await readBody(req, 4000);
    const email = clean(b.email, 120).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, 'อีเมลไม่ถูกต้อง');
    try { await auth('POST', `recover${CFG.baseUrl ? '?redirect_to=' + enc(CFG.baseUrl + '/reset') : ''}`, { email }); } catch (e) { if (e.status === 429) return fail(res, 429, authMsg(e)); }
    return send(res, 200, { ok: true });                         // same answer whether or not the email exists
  }
  if (p === '/api/reset' && m === 'POST') {
    const b = await readBody(req, 8000);
    if (String(b.password || '').length < 8) return fail(res, 400, 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร');
    try { await auth('PUT', 'user', { password: String(b.password) }, String(b.access_token || '')); }
    catch (e) { return fail(res, 400, e.status === 401 || e.status === 403 ? 'ลิงก์หมดอายุแล้ว กรุณากดลืมรหัสผ่านใหม่อีกครั้ง' : authMsg(e)); }
    return send(res, 200, { ok: true });
  }

  // readings
  if (p === '/api/read/free' && m === 'POST') {
    const b = await readBody(req, 20000);
    if (!R.validCards(b.cards, 3)) return fail(res, 400, 'กรุณาเลือกไพ่ 3 ใบ', ck);
    let fid = cookiesOf(req).fid; if (!fid) { fid = crypto.randomBytes(16).toString('hex'); ck.push(cookie('fid', fid, 400 * 86400)); }
    const keys = ['f:' + sha(fid), ...(user ? ['u:' + user.id] : [])];
    const used = await db.list('free_marks', `select=k&k=in.(${keys.map(k => `"${k}"`).join(',')})`);
    const ipCount = await db.rpc('free_hit', { p_ip: sha('ip:' + ipOf(req)) });
    if (used.length || ipCount > 3) return fail(res, 402, 'ใช้สิทธิ์ถามฟรีไปแล้ว สมัครสมาชิกเพื่อถามคำถามต่อไป', ck);
    const typed = clean(b.question, 200);
    const P = typed ? R.guess(typed) : R.PRESETS[Math.max(0, Math.min(R.PRESETS.length - 1, b.preset | 0))];
    const out = R.single(P, b.cards);
    await Promise.all(keys.map(k => db.rpc('free_mark', { p_k: k })));
    await db.insert('readings', { user_id: user ? user.id : null, kind: 'free', question: out.question, payload: out });
    return send(res, 200, { ok: true, reading: out }, ck);
  }
  if (p === '/api/read/single' && m === 'POST') {
    if (!need()) return;
    const b = await readBody(req, 20000);
    const question = clean(b.question, 200);
    if (!question) return fail(res, 400, 'กรุณาพิมพ์คำถาม', ck);
    if (!R.validCards(b.cards, 3)) return fail(res, 400, 'กรุณาเลือกไพ่ 3 ใบ', ck);
    if (!(await db.rpc('use_credit', { p_user: user.id, p_col: 'single' }))) return fail(res, 402, 'สิทธิ์คำถามเจาะจงหมดแล้ว กรุณาซื้อแพ็กเกจ', ck);
    const out = R.single(R.guess(question), b.cards);
    await db.insert('readings', { user_id: user.id, kind: 'single', question, payload: out });
    return send(res, 200, { ok: true, reading: out }, ck);
  }
  if (p === '/api/read/compare' && m === 'POST') {
    if (!need()) return;
    const b = await readBody(req, 20000);
    const question = clean(b.question, 200), options = (Array.isArray(b.options) ? b.options : []).map(x => clean(x, 80)), n = options.length;
    if (!question) return fail(res, 400, 'กรุณาพิมพ์คำถาม', ck);
    if (![2, 3].includes(n) || options.some(x => !x)) return fail(res, 400, 'กรุณากรอกทางเลือกให้ครบ', ck);
    if (!Array.isArray(b.cards) || b.cards.length !== n || !b.cards.every(c => R.validCards(c, 3)) || new Set(b.cards.flat()).size !== n * 3)
      return fail(res, 400, 'กรุณาเลือกไพ่ทางเลือกละ 3 ใบ', ck);
    if (!(await db.rpc('use_credit', { p_user: user.id, p_col: 'cmp' + n }))) return fail(res, 402, `สิทธิ์คำถามเปรียบเทียบ ${n} อย่างหมดแล้ว กรุณาซื้อแพ็กเกจ`, ck);
    const out = R.compare(question, options, b.cards);
    await db.insert('readings', { user_id: user.id, kind: 'cmp' + n, question, payload: out });
    return send(res, 200, { ok: true, reading: out }, ck);
  }

  // orders & payment
  if (p === '/api/orders' && m === 'POST') {
    if (!need()) return;
    const b = await readBody(req, 2000);
    const pk = PACKAGES[b.pkg]; if (!pk) return fail(res, 400, 'ไม่พบแพ็กเกจนี้', ck);
    if (!CFG.bankNo) return fail(res, 503, 'ร้านยังไม่ได้ตั้งค่าบัญชีรับเงิน', ck);
    await db.update('orders', `user_id=eq.${enc(user.id)}&status=eq.pending&slip_path=is.null`, { status: 'expired' });
    const id = crypto.randomBytes(9).toString('base64url');
    await db.insert('orders', { id, user_id: user.id, pkg: b.pkg, amount: pk.price, status: 'pending', expires_at: new Date(Date.now() + CFG.payMinutes * 60e3).toISOString() });
    return send(res, 200, { ok: true, id }, ck);
  }
  if ((mm = p.match(/^\/api\/orders\/([\w-]{6,20})$/)) && m === 'GET') {
    if (!need()) return;
    const o = await db.one('orders', `select=*&id=eq.${enc(mm[1])}&user_id=eq.${enc(user.id)}`);
    return o ? send(res, 200, { ok: true, order: orderView(o) }, ck) : fail(res, 404, 'ไม่พบรายการนี้', ck);
  }
  if ((mm = p.match(/^\/api\/orders\/([\w-]{6,20})\/slip$/)) && m === 'POST') { if (!need()) return; return handleSlip(req, res, user, mm[1], ck); }
  if (p === '/api/my' && m === 'GET') {
    if (!need()) return;
    const orders = (await db.list('orders', `select=*&user_id=eq.${enc(user.id)}&order=created_at.desc&limit=30`)).map(orderView);
    const readings = (await db.list('readings', `select=id,kind,question,payload,created_at&user_id=eq.${enc(user.id)}&order=created_at.desc&limit=50`))
      .map(r => ({ ...r, created_at: ms(r.created_at) }));
    return send(res, 200, { ok: true, user: publicUser(user), orders, readings }, ck);
  }

  // admin
  if (p.startsWith('/api/admin/')) {
    if (!user || !user.is_admin) return fail(res, 403, 'สำหรับผู้ดูแลร้านเท่านั้น', ck);
    if (p === '/api/admin/orders' && m === 'GET') {
      const st = url.searchParams.get('status') || 'review';
      const rows = await db.list('orders', `select=*,profiles(username,nickname,email)${st === 'all' ? '' : '&status=eq.' + enc(st)}&order=created_at.desc&limit=200`);
      return send(res, 200, { ok: true, orders: rows.map(o => ({ ...orderView(o), username: o.profiles?.username, nickname: o.profiles?.nickname, email: o.profiles?.email, payer_name: o.payer_name, payer_bank: o.payer_bank, has_slip: !!o.slip_path, trans_ref: o.trans_ref })) }, ck);
    }
    if ((mm = p.match(/^\/api\/admin\/orders\/([\w-]{6,20})$/)) && m === 'POST') {
      const b = await readBody(req, 4000);
      const o = await db.one('orders', `select=*&id=eq.${enc(mm[1])}`); if (!o) return fail(res, 404, 'ไม่พบรายการ', ck);
      if (b.action === 'approve') { await db.rpc('credit_order', { p_order: o.id, p_ref: o.trans_ref || 'manual-' + o.id, p_slip: o.slip_json, p_note: 'ร้านอนุมัติเอง ' + clean(b.note, 200) }); return send(res, 200, { ok: true }, ck); }
      if (b.action === 'reject') { await db.update('orders', `id=eq.${enc(o.id)}&status=neq.paid`, { status: 'rejected', note: 'ร้านปฏิเสธ ' + clean(b.note, 200) }); return send(res, 200, { ok: true }, ck); }
      return fail(res, 400, 'คำสั่งไม่ถูกต้อง', ck);
    }
    if ((mm = p.match(/^\/api\/admin\/slip\/([\w-]{6,20})$/)) && m === 'GET') {
      const o = await db.one('orders', `select=slip_path&id=eq.${enc(mm[1])}`);
      if (!o || !o.slip_path) return fail(res, 404, 'ไม่มีสลิป', ck);
      res.writeHead(302, { Location: await storage.signedUrl(o.slip_path, 600), 'Cache-Control': 'no-store', ...(ck.length ? { 'Set-Cookie': ck } : {}) });
      return res.end();
    }
    if (p === '/api/admin/users' && m === 'GET') {
      const s = clean(url.searchParams.get('q'), 80).replace(/[,()*"\\]/g, '');
      const filter = s ? `&or=(email.ilike.*${enc(s)}*,nickname.ilike.*${enc(s)}*,username.ilike.*${enc(s)}*)` : '';
      return send(res, 200, { ok: true, users: await db.list('profiles', `select=id,username,nickname,email,c_single,c_cmp2,c_cmp3,created_at${filter}&order=created_at.desc&limit=100`) }, ck);
    }
    if ((mm = p.match(/^\/api\/admin\/users\/([0-9a-f-]{36})\/credits$/)) && m === 'POST') {
      const b = await readBody(req, 2000);
      const d = k => Math.max(-100, Math.min(100, b[k] | 0));
      await db.rpc('adjust_credits', { p_user: mm[1], p_single: d('single'), p_cmp2: d('cmp2'), p_cmp3: d('cmp3') });
      return send(res, 200, { ok: true }, ck);
    }
  }
  return fail(res, 404, 'not found', ck);
}

module.exports = async (req, res) => {
  try { await route(req, res); }
  catch (e) {
    if (e.code === 413) return fail(res, 413, 'ข้อมูลใหญ่เกินไป');
    if (e.code === 400) return fail(res, 400, 'ข้อมูลไม่ถูกต้อง');
    console.error(e instanceof SbError ? e.message : e);
    if (!res.headersSent) fail(res, 500, 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง');
  }
};
module.exports.accountMatches = accountMatches;
