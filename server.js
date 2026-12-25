// UCL – serveur. Aucun paiement automatique : le client paie par mobile money, envoie sa preuve, l'administrateur vérifie et active.
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sendMail } from './mail.js';
import * as AI from './ai.js';
import { Readable } from 'node:stream';

const { APP_SECRET, ADMIN_KEY, ADMIN_PATH = '/admin', PAY_NUMBER_TMONEY = '', PAY_NUMBER_MOOV = '', ADMIN_WHATSAPP = '', ADMIN_EMAIL = '', ADMIN_TOTP_SECRET = '', DB_PATH = 'ucl.db', PORT = 3000 } = process.env;
if (!APP_SECRET || !ADMIN_KEY) throw new Error('Variables manquantes : voir .env.example');
const DAY = 864e5, TRIAL_MS = Number(process.env.TRIAL_DAYS || 7) * DAY, TRIAL_MAX = Number(process.env.TRIAL_MAX_PER_DAY || 10), KEEP_MS = Number(process.env.PROOF_KEEP_DAYS || 30) * DAY;
// Les offres et leurs prix vivent UNIQUEMENT ici : jamais lus depuis le navigateur.
const PLANS = [
  { id: 's5', label: '1 semaine · 5 contenus par jour', amount: 2000, days: 7, vpd: 5 },
  { id: 's10', label: '1 semaine · 10 contenus par jour', amount: 3000, days: 7, vpd: 10 },
  { id: 'm10', label: '1 mois · 10 contenus par jour', amount: 5000, days: 30, vpd: 10 },
  { id: 'm20', label: '1 mois · 20 contenus par jour', amount: 10000, days: 30, vpd: 20 }];

const db = new Database(DB_PATH);
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, phone TEXT UNIQUE NOT NULL, pw TEXT NOT NULL, profile TEXT DEFAULT '{}', created INTEGER,
  trial_ends INTEGER, active_until INTEGER DEFAULT 0, vpd INTEGER DEFAULT 0, blocked INTEGER DEFAULT 0, last_seen INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY, user_id INTEGER, plan TEXT, amount INTEGER, days INTEGER, vpd INTEGER, message TEXT, msg_hash TEXT UNIQUE,
  img_selfie TEXT, img_card TEXT, status TEXT DEFAULT 'pending', note TEXT, created INTEGER, decided INTEGER);
CREATE TABLE IF NOT EXISTS videos(id INTEGER PRIMARY KEY, user_id INTEGER, product TEXT, price INTEGER, day TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS ai_jobs(id INTEGER PRIMARY KEY, user_id INTEGER, provider TEXT, meta TEXT, status TEXT DEFAULT 'pending', url TEXT, day TEXT, created INTEGER);`);

const hmac = s => crypto.createHmac('sha256', APP_SECRET).update(s).digest('hex');
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const hashPw = p => { const s = crypto.randomBytes(16).toString('hex'); return `${s}:${crypto.scryptSync(p, s, 32).toString('hex')}`; };
const checkPw = (p, h) => { const [s, k] = String(h).split(':'); return !!k && eq(crypto.scryptSync(p, s, 32).toString('hex'), k); };
const token = uid => { const p = `${uid}.${Date.now() + 30 * DAY}`; return `${p}.${hmac(p)}`; };
const normPhone = p => String(p || '').replace(/\D/g, '').replace(/^228/, '');
const age = d => { const b = new Date(d), n = new Date(); let a = n.getFullYear() - b.getFullYear(); if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--; return a; };
const today = () => new Date().toISOString().slice(0, 10);
const state = u => (u.blocked ? 'blocked' : u.active_until > Date.now() ? 'active' : u.trial_ends > Date.now() ? 'trial' : 'expired');
const usedToday = id => db.prepare('SELECT COUNT(*) n FROM videos WHERE user_id=? AND day=?').get(id, today()).n;
const clean = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const IMG = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;

// Animations IA en mode essai : plafonds stricts par client, par jour et par mois pour ne jamais dépasser vos crédits.
const AI_USER_DAILY = Number(process.env.AI_USER_DAILY || 1), AI_DAILY = Number(process.env.AI_DAILY || 5), AI_MONTHLY = Number(process.env.AI_MONTHLY || 40);
const aiCount = (where, ...a) => db.prepare(`SELECT COUNT(*) n FROM ai_jobs WHERE ${where}`).get(...a).n;
const aiLeft = u => (AI.providers().length ? Math.max(0, Math.min(AI_USER_DAILY - aiCount('user_id=? AND day=?', u.id, today()), AI_DAILY - aiCount('day=?', today()), AI_MONTHLY - aiCount('day>=?', today().slice(0, 7) + '-01'))) : 0);
// Mots de passe trop faciles à deviner
const weak = p => /^(.)\1+$|123456|654321|azerty|password|motdepasse/i.test(p);
const PROFILE_KEYS = ['nom', 'naissance', 'tiktok', 'facebook', 'instagram', 'boutique', 'description'];
const cleanProfile = (p = {}) => { const o = {}; for (const k of PROFILE_KEYS) if (p[k] !== undefined) o[k] = clean(p[k], k === 'description' ? 1000 : 200); return o; };
const me = u => {
  const st = state(u), limit = st === 'active' ? u.vpd : st === 'trial' ? TRIAL_MAX : 0;
  return { phone: u.phone, profile: JSON.parse(u.profile || '{}'), state: st, ai: aiLeft(u), trial_ends: u.trial_ends, active_until: u.active_until, quota: { limit, used: usedToday(u.id) },
    pending: !!db.prepare("SELECT 1 FROM payments WHERE user_id=? AND status='pending'").get(u.id),
    pay: { tmoney: PAY_NUMBER_TMONEY, moov: PAY_NUMBER_MOOV, whatsapp: ADMIN_WHATSAPP, plans: PLANS } };
};
function auth(req, res, next) {
  const [uid, exp, sig] = (req.get('authorization') || '').replace('Bearer ', '').split('.');
  if (!sig || !eq(hmac(`${uid}.${exp}`), sig) || Date.now() > +exp) return res.status(401).json({ erreur: 'Connexion requise' });
  req.user = db.prepare('SELECT * FROM users WHERE id=?').get(+uid);
  if (!req.user) return res.status(401).json({ erreur: 'Compte introuvable' });
  db.prepare('UPDATE users SET last_seen=? WHERE id=?').run(Date.now(), req.user.id);
  next();
}
// Double authentification (TOTP, compatible Google Authenticator) et jeton administrateur de 12 h.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32dec = s => { let b = ''; for (const c of s.replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(c); if (v >= 0) b += v.toString(2).padStart(5, '0'); } const o = []; for (let i = 0; i + 8 <= b.length; i += 8) o.push(parseInt(b.slice(i, i + 8), 2)); return Buffer.from(o); };
const b32enc = buf => { let b = '', o = ''; for (const x of buf) b += x.toString(2).padStart(8, '0'); for (let i = 0; i < b.length; i += 5) o += B32[parseInt(b.slice(i, i + 5).padEnd(5, '0'), 2)]; return o; };
const totp = (secret, t = Date.now()) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(t / 30000))); const h = crypto.createHmac('sha1', b32dec(secret)).update(c).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };
const totpOk = (secret, code) => [-1, 0, 1].some(d => eq(totp(secret, Date.now() + d * 30000), String(code || '').replace(/\s/g, '')));
const adm = (req, res, next) => { const [a, exp, sig] = (req.get('x-admin-token') || '').split('.'); return a === 'adm' && sig && Date.now() < +exp && eq(hmac(`adm.${exp}`), sig) ? next() : res.sendStatus(403); };
const removeUser = id => db.transaction(() => { db.prepare('DELETE FROM payments WHERE user_id=?').run(id); db.prepare('DELETE FROM videos WHERE user_id=?').run(id); db.prepare('DELETE FROM users WHERE id=?').run(id); })();
const notifyAdmin = p => { if (ADMIN_EMAIL) sendMail(ADMIN_EMAIL, 'UCL : nouvelle demande d’activation', `Nouvelle demande de ${p.amount} FCFA (offre ${p.plan}) depuis le ${p.phone}. Ouvrez votre tableau de bord pour vérifier et activer.`).catch(e => console.error('mail', e.message)); };
const tableCols = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
function restore(data) { // colonnes vérifiées contre la liste des colonnes réelles
  db.transaction(() => { for (const t of ['users', 'payments', 'videos']) { const cols = tableCols(t); for (const r of Array.isArray(data[t]) ? data[t] : []) { const k = Object.keys(r).filter(x => cols.includes(x)); if (k.length) db.prepare(`INSERT OR REPLACE INTO ${t}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`).run(...k.map(x => r[x])); } } })();
}

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'"],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'], fontSrc: ['https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:', 'blob:'],
  mediaSrc: ["'self'", 'blob:'], connectSrc: ["'self'"], workerSrc: ["'self'"] } } }));
app.post('/api/admin/import', rateLimit({ windowMs: 15 * 60_000, limit: 20 }), adm, express.json({ limit: '25mb' }), (req, res) => {
  try { restore(req.body || {}); res.json({ ok: true, users: db.prepare('SELECT COUNT(*) n FROM users').get().n }); } catch (e) { res.status(400).json({ erreur: 'Fichier de sauvegarde invalide' }); }
});
app.use(express.json({ limit: '1.5mb' }));
app.use('/api', rateLimit({ windowMs: 60_000, limit: 120 }));
const strict = rateLimit({ windowMs: 15 * 60_000, limit: 10 });
const admLimit = rateLimit({ windowMs: 15 * 60_000, limit: 200 });
const newByIp = new Map();

// ---- Compte vendeur : inscription une seule fois, puis accès direct à l'accueil ----
app.post('/api/register', strict, (req, res) => {
  const phone = normPhone(req.body.phone), p = cleanProfile(req.body.profile);
  if (phone.length !== 8 || String(req.body.password || '').length < 6 || weak(String(req.body.password))) return res.status(400).json({ erreur: 'Numéro WhatsApp à 8 chiffres et mot de passe (6 caractères minimum) requis' });
  if (!p.nom || age(p.naissance) < 18 || !p.boutique || !p.description || !(p.tiktok || p.facebook || p.instagram)) return res.status(400).json({ erreur: 'Nom, date de naissance (18 ans minimum), boutique, description et au moins un compte requis' });
  const k = today() + req.ip, n = newByIp.get(k) || 0;
  if (n >= 5) return res.status(429).json({ erreur: 'Trop de comptes créés depuis cette connexion aujourd’hui' });
  try {
    const u = db.prepare('INSERT INTO users(phone,pw,profile,created,trial_ends) VALUES(?,?,?,?,?) RETURNING *').get(phone, hashPw(String(req.body.password)), JSON.stringify(p), Date.now(), Date.now() + TRIAL_MS);
    newByIp.set(k, n + 1); res.json({ token: token(u.id) });
  } catch { res.status(409).json({ erreur: 'Ce numéro WhatsApp a déjà un compte. Connectez-vous.' }); }
});
app.post('/api/login', strict, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE phone=?').get(normPhone(req.body.phone));
  if (!u || !checkPw(String(req.body.password || ''), u.pw)) return res.status(401).json({ erreur: 'Numéro ou mot de passe incorrect' });
  res.json({ token: token(u.id) });
});
app.get('/api/me', auth, (req, res) => res.json(me(req.user)));
app.put('/api/profile', auth, (req, res) => {
  db.prepare('UPDATE users SET profile=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(req.user.profile || '{}'), ...cleanProfile(req.body) }), req.user.id);
  res.json(me(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)));
});

app.put('/api/password', auth, strict, (req, res) => {
  if (!checkPw(String(req.body.old || ''), req.user.pw) || String(req.body.next || '').length < 6 || weak(String(req.body.next))) return res.status(400).json({ erreur: 'Ancien mot de passe incorrect, ou nouveau trop court (6 caractères minimum)' });
  db.prepare('UPDATE users SET pw=? WHERE id=?').run(hashPw(String(req.body.next)), req.user.id); res.json({ ok: true });
});
app.delete('/api/account', auth, strict, (req, res) => { // droit de suppression des données par le client
  if (!checkPw(String(req.body.password || ''), req.user.pw)) return res.status(400).json({ erreur: 'Mot de passe incorrect' });
  removeUser(req.user.id); res.json({ ok: true });
});

// ---- Contenus : refusés si le compte est bloqué, si l'essai est fini ou si le quota du jour est atteint ----
app.post('/api/videos', auth, (req, res) => {
  const u = req.user, m = me(u), count = Math.min(Math.max(parseInt(req.body.count) || 1, 1), 50);
  if (m.state === 'blocked') return res.status(403).json({ erreur: 'Compte désactivé. Contactez l’administrateur.', state: m.state });
  if (m.state === 'expired') return res.status(402).json({ erreur: 'Période terminée. Demandez l’activation de votre compte.', state: m.state });
  if (m.quota.used + count > m.quota.limit) return res.status(429).json({ erreur: `Limite du jour atteinte : ${m.quota.limit} contenu(s) par jour.`, quota: m.quota });
  const ins = db.prepare('INSERT INTO videos(user_id,product,price,day,created) VALUES(?,?,?,?,?)');
  db.transaction(() => { for (let i = 0; i < count; i++) ins.run(u.id, clean(req.body.product, 80), Math.max(0, parseInt(req.body.price) || 0), today(), Date.now()); })();
  res.json({ ok: true, quota: { limit: m.quota.limit, used: m.quota.used + count } });
});
app.get('/api/videos', auth, (req, res) => res.json(db.prepare('SELECT id,product,price,created FROM videos WHERE user_id=? ORDER BY id DESC LIMIT 200').all(req.user.id)));

// ---- Animation IA : photo -> clip. Refusée si le compte est bloqué ou expiré, ou si un plafond est atteint ; l'application retombe alors sur la version standard ----
app.post('/api/ai/clip', auth, strict, async (req, res) => {
  const u = req.user, image = req.body.image;
  if (['blocked', 'expired'].includes(state(u))) return res.status(402).json({ erreur: 'Compte inactif', fallback: true });
  if (!IMG.test(image || '') || image.length > 450_000) return res.status(400).json({ erreur: 'Photo invalide ou trop lourde', fallback: true });
  if (!AI.providers().length) return res.status(503).json({ erreur: 'Animation IA non configurée : version standard utilisée', fallback: true });
  if (!aiLeft(u)) return res.status(429).json({ erreur: 'Limite d’animations IA atteinte (essai) : version standard utilisée', fallback: true });
  try {
    const { provider, meta } = await AI.startJob({ image, product: clean(req.body.product, 80) });
    const r = db.prepare('INSERT INTO ai_jobs(user_id,provider,meta,day,created) VALUES(?,?,?,?,?)').run(u.id, provider, JSON.stringify(meta), today(), Date.now());
    res.json({ job: Number(r.lastInsertRowid) });
  } catch { res.status(502).json({ erreur: 'Animation IA indisponible : version standard utilisée', fallback: true }); }
});
app.get('/api/ai/clip/:id', auth, async (req, res) => {
  const j = db.prepare('SELECT * FROM ai_jobs WHERE id=? AND user_id=?').get(+req.params.id, req.user.id);
  if (!j) return res.sendStatus(404);
  if (j.status === 'pending') {
    try { const c = await AI.checkJob(j.provider, JSON.parse(j.meta)); if (c.done) db.prepare("UPDATE ai_jobs SET status='done', url=? WHERE id=?").run(c.done, j.id); else if (c.failed || Date.now() - j.created > 15 * 60_000) db.prepare("UPDATE ai_jobs SET status='failed' WHERE id=?").run(j.id); } catch (e) { console.error('IA', e.message); }
  }
  res.json({ status: db.prepare('SELECT status FROM ai_jobs WHERE id=?').get(j.id).status });
});
app.get('/api/ai/clip/:id/video', auth, async (req, res) => { // le serveur relaie le clip : le lien du fournisseur n'est jamais exposé
  const j = db.prepare("SELECT * FROM ai_jobs WHERE id=? AND user_id=? AND status='done'").get(+req.params.id, req.user.id);
  if (!j?.url) return res.sendStatus(404);
  try { const r = await fetch(j.url); if (!r.ok) return res.sendStatus(502); res.set('Content-Type', 'video/mp4'); Readable.fromWeb(r.body).pipe(res); } catch { res.sendStatus(502); }
});

// ---- Demande d'activation : message de confirmation + au moins une photo (visage ou carte) ----
app.post('/api/pay-request', auth, strict, (req, res) => {
  const plan = PLANS.find(x => x.id === req.body.plan), message = clean(req.body.message, 600), selfie = req.body.selfie || null, card = req.body.card || null;
  if (!plan || message.length < 10) return res.status(400).json({ erreur: 'Offre et message de confirmation du transfert requis' });
  if (!selfie && !card) return res.status(400).json({ erreur: 'Ajoutez votre photo ou la photo de votre carte' });
  for (const i of [selfie, card]) if (i && (!IMG.test(i) || i.length > 450_000)) return res.status(400).json({ erreur: 'Photo invalide ou trop lourde' });
  if (db.prepare("SELECT 1 FROM payments WHERE user_id=? AND status='pending'").get(req.user.id)) return res.status(409).json({ erreur: 'Une demande est déjà en attente de confirmation.' });
  try {
    db.prepare('INSERT INTO payments(user_id,plan,amount,days,vpd,message,msg_hash,img_selfie,img_card,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(req.user.id, plan.id, plan.amount, plan.days, plan.vpd, message, crypto.createHash('sha256').update(message.toLowerCase().replace(/\s+/g, '')).digest('hex'), selfie, card, Date.now());
    notifyAdmin({ amount: plan.amount, plan: plan.id, phone: req.user.phone });
    res.json({ ok: true });
  } catch { res.status(409).json({ erreur: 'Ce message de confirmation a déjà été envoyé.' }); }
});
app.get('/api/pay-requests', auth, (req, res) => res.json(db.prepare('SELECT id,plan,amount,status,note,created,decided FROM payments WHERE user_id=? ORDER BY id DESC LIMIT 20').all(req.user.id)));

// ---- Tableau de bord administrateur (clé secrète dans l'en-tête ; TODO : double authentification) ----
function activate(id, until, vpd) {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  if (!u) return false;
  db.prepare('UPDATE users SET blocked=0, active_until=?, vpd=? WHERE id=?').run(until, vpd || u.vpd || 5, id);
  return true;
}
const parseUntil = s => { const t = Date.parse(`${String(s || '').slice(0, 10)}T23:59:59`); return t > Date.now() ? t : 0; };
app.get('/api/admin/overview', admLimit, adm, (req, res) => {
  const us = db.prepare('SELECT * FROM users').all(), c = { trial: 0, active: 0, expired: 0, blocked: 0 };
  us.forEach(u => c[state(u)]++);
  const r = db.prepare("SELECT COALESCE(SUM(amount),0) total, COUNT(*) n FROM payments WHERE status='approved'").get();
  res.json({ users: us.length, ...c, online: us.filter(u => Date.now() - u.last_seen < 5 * 60_000).length, revenue: r.total, approved: r.n,
    pending: db.prepare("SELECT COUNT(*) n FROM payments WHERE status='pending'").get().n, videos_today: db.prepare('SELECT COUNT(*) n FROM videos WHERE day=?').get(today()).n, plans: PLANS, ai_today: aiCount('day=?', today()),
    persistent: DB_PATH !== 'ucl.db', tfa: !!ADMIN_TOTP_SECRET, mail: !!(ADMIN_EMAIL && process.env.BREVO_API_KEY) });
});
app.get('/api/admin/users', admLimit, adm, (req, res) => res.json(db.prepare('SELECT * FROM users ORDER BY id DESC LIMIT 500').all().map(u => ({
  id: u.id, ...JSON.parse(u.profile || '{}'), whatsapp: u.phone, state: state(u), created: u.created, trial_ends: u.trial_ends, active_until: u.active_until,
  vpd: u.vpd, last_seen: u.last_seen, videos_today: usedToday(u.id), videos_total: db.prepare('SELECT COUNT(*) n FROM videos WHERE user_id=?').get(u.id).n }))));
app.post('/api/admin/users/:id/activate', admLimit, adm, (req, res) => {
  const until = parseUntil(req.body.until);
  if (!until) return res.status(400).json({ erreur: 'Date d’expiration invalide' });
  res.json({ ok: activate(+req.params.id, until, Math.min(parseInt(req.body.vpd) || 0, 50)) });
});
app.post('/api/admin/users/:id/deactivate', admLimit, adm, (req, res) => { db.prepare('UPDATE users SET blocked=1 WHERE id=?').run(+req.params.id); res.json({ ok: true }); });
app.get('/api/admin/payments', admLimit, adm, (req, res) => { // la « messagerie » : toutes les demandes d'activation reçues
  const s = String(req.query.status || '');
  res.json(db.prepare(`SELECT p.id,p.user_id,p.plan,p.amount,p.days,p.vpd,p.message,p.status,p.note,p.created,p.decided,(p.img_selfie IS NOT NULL) has_selfie,(p.img_card IS NOT NULL) has_card,
    u.phone,u.profile FROM payments p JOIN users u ON u.id=p.user_id WHERE (?='' OR p.status=?) ORDER BY p.id DESC LIMIT 300`).all(s, s)
    .map(({ profile, ...p }) => ({ ...p, nom: JSON.parse(profile || '{}').nom, boutique: JSON.parse(profile || '{}').boutique })));
});
app.get('/api/admin/payments/:id/img/:w', admLimit, adm, (req, res) => {
  const col = { selfie: 'img_selfie', card: 'img_card' }[req.params.w];
  const r = col && db.prepare(`SELECT ${col} d FROM payments WHERE id=?`).get(+req.params.id);
  if (!r?.d) return res.sendStatus(404);
  res.set('Cache-Control', 'no-store').type('jpeg').send(Buffer.from(r.d.split(',')[1], 'base64'));
});
app.post('/api/admin/payments/:id/approve', admLimit, adm, (req, res) => {
  const p = db.prepare("SELECT * FROM payments WHERE id=? AND status='pending'").get(+req.params.id);
  if (!p) return res.sendStatus(404);
  const u = db.prepare('SELECT active_until FROM users WHERE id=?').get(p.user_id);
  const given = String(req.body.until || '').trim(), until = given ? parseUntil(given) : Math.max(Date.now(), u.active_until) + p.days * DAY; // date choisie par vous, sinon durée de l'offre
  if (!until) return res.status(400).json({ erreur: 'Date d’expiration invalide : elle doit être dans le futur' });
  db.transaction(() => { db.prepare("UPDATE payments SET status='approved', decided=? WHERE id=?").run(Date.now(), p.id); activate(p.user_id, until, p.vpd); })();
  res.json({ ok: true, until });
});
app.post('/api/admin/payments/:id/reject', admLimit, adm, (req, res) => {
  const r = db.prepare("UPDATE payments SET status='rejected', decided=?, note=? WHERE id=? AND status='pending'").run(Date.now(), clean(req.body.note, 200), +req.params.id);
  res.json({ ok: !!r.changes });
});
app.get('/api/admin/2fa-status', (req, res) => res.json({ required: !!ADMIN_TOTP_SECRET }));
app.post('/api/admin/login', rateLimit({ windowMs: 15 * 60_000, limit: 10 }), (req, res) => {
  if (!eq(String(req.body.key || ''), ADMIN_KEY) || (ADMIN_TOTP_SECRET && !totpOk(ADMIN_TOTP_SECRET, req.body.code))) return res.status(403).json({ erreur: 'Identifiants incorrects' });
  const p = `adm.${Date.now() + 12 * 36e5}`; res.json({ token: `${p}.${hmac(p)}` });
});
app.get('/api/admin/2fa-setup', admLimit, adm, (req, res) => { const secret = b32enc(crypto.randomBytes(20)); res.json({ secret, uri: `otpauth://totp/UCL?secret=${secret}&issuer=UCL%20Market%20Place` }); }); // non enregistré : à copier dans Render
app.post('/api/admin/users/:id/reset-password', admLimit, adm, (req, res) => {
  const pw = String(req.body.password || ''); // choisi par l'administrateur
  if (pw.length < 10 || pw.length > 100 || !/\p{L}/u.test(pw) || !/\d/.test(pw) || weak(pw)) return res.status(400).json({ erreur: '10 caractères minimum, avec des lettres et des chiffres, sans suite facile comme 123456' });
  const r = db.prepare('UPDATE users SET pw=? WHERE id=?').run(hashPw(pw), +req.params.id); res.json(r.changes ? { ok: true, password: pw } : { ok: false });
});
app.post('/api/admin/users/:id/delete', admLimit, adm, (req, res) => { removeUser(+req.params.id); res.json({ ok: true }); });
app.get('/api/admin/export', admLimit, adm, (req, res) => res.set('Cache-Control', 'no-store').json({ version: 1, date: Date.now(), users: db.prepare('SELECT * FROM users').all(), payments: db.prepare('SELECT * FROM payments').all(), videos: db.prepare('SELECT * FROM videos').all() }));

// Les photos de preuve sont effacées automatiquement après la décision (PROOF_KEEP_DAYS, 30 jours par défaut).
setInterval(() => db.prepare('UPDATE payments SET img_selfie=NULL, img_card=NULL WHERE decided IS NOT NULL AND decided<?').run(Date.now() - KEEP_MS), 36e5).unref();

// ---- Fichiers publics (liste fermée : jamais server.js ni les clés) ----
const here = f => fileURLToPath(new URL('./' + f, import.meta.url));
app.get('/', (req, res) => res.sendFile(here('index.html')));
app.get(ADMIN_PATH, (req, res) => res.sendFile(here('admin.html')));
for (const f of ['app.js', 'promo.js', 'icons.js', 'manifest.json', 'sw.js', 'icon-192.png', 'icon-512.png']) app.get('/' + f, (req, res) => res.sendFile(here(f)));
app.listen(PORT, () => console.log('UCL sur le port', PORT));
