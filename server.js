const express = require('express'), cookieParser = require('cookie-parser'), multer = require('multer'), crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path');
const { Readable } = require('stream');
const URL_ = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY || ((process.env.SUPABASE_KEY_1 || '') + (process.env.SUPABASE_KEY_2 || ''));
const BUCKET = process.env.LIB_BUCKET || 'library', PASS = process.env.LIB_PASSWORD || '', TOKEN = process.env.UPLOAD_TOKEN || '';
const LOCAL = !URL_ || !KEY, LDIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SECTIONS = [['english', 'دروس الإنجليزي'], ['pmp', 'محاضرات PMP'], ['projects', 'ملفات المشاريع'], ['voice', 'الدروس الصوتية']];
const H = { apikey: KEY, Authorization: 'Bearer ' + KEY };
const sign = v => crypto.createHmac('sha256', PASS + '|lib').update(v).digest('hex').slice(0, 40);
const tsafe = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b) };
let items = [];
const sput = async (key, buf, mime) => { if (LOCAL) { fs.mkdirSync(path.dirname(path.join(LDIR, key)), { recursive: true }); fs.writeFileSync(path.join(LDIR, key), buf); return }
  const r = await fetch(`${URL_}/storage/v1/object/${BUCKET}/${key}`, { method: 'POST', headers: { ...H, 'Content-Type': mime, 'x-upsert': 'true' }, body: buf }); if (!r.ok) throw new Error('storage ' + r.status + ' ' + await r.text()) };
async function boot() {
  if (LOCAL) { try { items = JSON.parse(fs.readFileSync(path.join(LDIR, '_meta/items.json'), 'utf8')) } catch { } return }
  await fetch(`${URL_}/storage/v1/bucket`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }) }).catch(() => { });
  const r = await fetch(`${URL_}/storage/v1/object/${BUCKET}/_meta/items.json`, { headers: H }); if (r.ok) items = await r.json(); else if (r.status !== 400 && r.status !== 404) throw new Error('meta ' + r.status);
}
const saveMeta = () => sput('_meta/items.json', Buffer.from(JSON.stringify(items)), 'application/json');
process.on('uncaughtException', e => console.error('uncaught', e.message)); process.on('unhandledRejection', e => console.error('unhandled', e && e.message));
const app = express(); app.disable('x-powered-by'); app.use(cookieParser());
app.get('/healthz', (q, s) => s.send('ok'));
const authed = q => !PASS || tsafe(q.cookies.lib || '', sign('ok'));
const tok = q => TOKEN && tsafe((q.headers.authorization || '').replace(/^Bearer /, '') || q.query.token || '', TOKEN);
app.post('/api/login', express.json(), (q, s) => { if (PASS && tsafe(q.body && q.body.password || '', PASS)) { s.cookie('lib', sign('ok'), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 180 * 864e5 }); return s.json({ ok: 1 }) } s.status(401).json({ error: 'كلمة السر غير صحيحة' }) });
app.post('/api/logout', (q, s) => { s.clearCookie('lib'); s.json({ ok: 1 }) });
app.get('/api/me', (q, s) => s.json({ ok: authed(q) }));
app.get('/api/items', (q, s) => { if (!authed(q) && !tok(q)) return s.status(401).json({ error: 'auth' }); s.json({ sections: SECTIONS.map(([id, name]) => ({ id, name })), items: items.slice().sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || (a.created < b.created ? -1 : 1)) }) });
const up = multer({ dest: os.tmpdir(), limits: { fileSize: 50 * 1024 * 1024 } });
app.post('/api/upload', (q, s, n) => tok(q) ? n() : s.status(401).json({ error: 'bad token' }), up.single('file'), async (q, s) => {
  try { const f = q.file, b = q.body || {}; if (!f) return s.status(400).json({ error: 'file field required' });
    const section = b.section; if (!SECTIONS.some(x => x[0] === section)) { fs.unlink(f.path, () => { }); return s.status(400).json({ error: 'section must be one of: ' + SECTIONS.map(x => x[0]).join(', ') }) }
    const title = (b.title || '').trim(); if (!title) { fs.unlink(f.path, () => { }); return s.status(400).json({ error: 'title required' }) }
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8'); const ext = (path.extname(name) || '').toLowerCase().replace(/[^.a-z0-9]/g, '');
    const id = crypto.randomBytes(6).toString('hex'), key = `files/${id}${ext}`;
    const mime = f.mimetype && f.mimetype !== 'application/octet-stream' ? f.mimetype : ({ '.mp4': 'video/mp4', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.pdf': 'application/pdf', '.wav': 'audio/wav' }[ext] || 'application/octet-stream');
    if (LOCAL) { fs.mkdirSync(path.join(LDIR, 'files'), { recursive: true }); fs.copyFileSync(f.path, path.join(LDIR, key)) }
    else { const r = await fetch(`${URL_}/storage/v1/object/${BUCKET}/${key}`, { method: 'POST', headers: { ...H, 'Content-Type': mime, 'Content-Length': String(f.size) }, body: Readable.toWeb(fs.createReadStream(f.path)), duplex: 'half' }); if (!r.ok) throw new Error('storage ' + r.status + ' ' + await r.text()) }
    fs.unlink(f.path, () => { });
    const it = { id, title, section, note: (b.note || '').trim(), key, name, size: f.size, mime, created: new Date().toISOString(), order: b.order !== undefined && b.order !== '' ? +b.order : undefined };
    items.push(it); await saveMeta(); s.json({ ok: true, item: it });
  } catch (e) { console.error('upload', e.message); s.status(500).json({ error: e.message }) } });
app.patch('/api/items/:id', express.json(), async (q, s) => { if (!tok(q)) return s.status(401).json({ error: 'bad token' }); const it = items.find(x => x.id === q.params.id); if (!it) return s.status(404).json({ error: 'not found' });
  for (const k of ['title', 'note', 'order']) if (q.body[k] !== undefined) it[k] = q.body[k]; if (q.body.section && SECTIONS.some(x => x[0] === q.body.section)) it.section = q.body.section; await saveMeta(); s.json({ ok: true, item: it }) });
app.delete('/api/items/:id', async (q, s) => { if (!tok(q)) return s.status(401).json({ error: 'bad token' }); const i = items.findIndex(x => x.id === q.params.id); if (i < 0) return s.status(404).json({ error: 'not found' }); const [it] = items.splice(i, 1); await saveMeta();
  if (!LOCAL) await fetch(`${URL_}/storage/v1/object/${BUCKET}/${it.key}`, { method: 'DELETE', headers: H }).catch(() => { }); s.json({ ok: true }) });
app.get('/f/:id', async (q, s) => { if (!authed(q)) return s.status(401).send('login required'); const it = items.find(x => x.id === q.params.id); if (!it) return s.status(404).send('not found');
  const dl = q.query.dl === '1', disp = `${dl ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(it.name)}`;
  s.set({ 'Content-Type': it.mime, 'Content-Disposition': disp, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
  if (LOCAL) { const p = path.join(LDIR, it.key); return s.sendFile(p, { headers: { 'Content-Type': it.mime, 'Content-Disposition': disp } }) }
  try { const h = { ...H }; if (q.headers.range) h.Range = q.headers.range; const ac = new AbortController(); s.on('close', () => ac.abort()); const r = await fetch(`${URL_}/storage/v1/object/${BUCKET}/${it.key}`, { headers: h, signal: ac.signal }); if (!r.ok && r.status !== 206) return s.status(502).send('storage error');
    s.status(r.status); for (const k of ['content-length', 'content-range']) if (r.headers.get(k)) s.set(k, r.headers.get(k)); Readable.fromWeb(r.body).on('error', () => s.destroy()).pipe(s); } catch (e) { s.status(502).send('storage error') } });
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
boot().then(() => app.listen(process.env.PORT || 3000, () => console.log('library up', items.length, LOCAL ? 'local' : 'supabase'))).catch(e => { console.error('boot failed', e.message); process.exit(1) });
