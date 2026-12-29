const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { Pool } = require('pg');
require('./js/mock-data');
require('./js/model');

if (!process.env.DATABASE_URL) {
  console.error('請在 .env 設定 DATABASE_URL。');
  process.exit(1);
}

const production = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
const port = Number(process.env.PORT || 3000);
const origin = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL;
const passwords = new Map([['demo_manager',null],['demo_admin',process.env.ADMIN_PASSWORD]]);
if (production) {
  passwords.delete('demo_manager');
  if (!(process.env.ADMIN_PASSWORD?.length>=16)) throw Error('Set ADMIN_PASSWORD of 16+ characters');
  if (origin && (new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin)) throw Error('Expected HTTPS origin without trailing slash');
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 15000 });
pool.on('error', error => console.error('PostgreSQL pool error:', error.code || error.name));
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/css/styles.css', ['css/styles.css', 'text/css']],
  ['/css/storyboard.css', ['css/storyboard.css', 'text/css']],
  ['/js/app.js', ['js/app.js', 'text/javascript']],
  ['/js/model.js', ['js/model.js', 'text/javascript']],
  ['/js/mock-data.js', ['js/mock-data.js', 'text/javascript']],
]);

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function transaction(run) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function saveCases(client, cases, insertOnly = false) {
  const rows = JSON.stringify(cases);
  await client.query(`
    INSERT INTO public.cases (id, name, enrolled, status, note)
    SELECT id, name, enrolled, status, COALESCE(note, '')
    FROM jsonb_to_recordset($1::jsonb)
      AS item(id text, name text, enrolled date, status text, note text)
    ON CONFLICT (id) DO ${insertOnly ? 'NOTHING' : `UPDATE SET
      name = EXCLUDED.name, enrolled = EXCLUDED.enrolled,
      status = EXCLUDED.status, note = EXCLUDED.note
    WHERE (cases.name, cases.enrolled, cases.status, cases.note)
      IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.enrolled, EXCLUDED.status, EXCLUDED.note)`}
  `, [rows]);
}

const db = require('./database');
const dbComments = require('./database-comments');
const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const derive = require('node:util').promisify(scrypt);
const digest = value => require('node:crypto').createHash('sha256').update(value).digest();
const sessions = new Map();
async function login(req,res) {
  if(req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) return json(res,400,{error:'請確認登入資訊'});
  let raw='';
  req.setEncoding('utf8');
  for await(const chunk of req) {
    raw+=chunk;
    if(raw.length>1024) return json(res,413,{error:'登入資料過長'});
  }
  let credentials;
  try { credentials=JSON.parse(raw); } catch { return json(res,400,{error:'登入格式錯誤'}); }
  const {account,password}=credentials || {};
  if(!passwords.has(account) || typeof password !== 'string') return json(res,401,{error:'請確認帳號與密碼。'});
  const {rows:[profile]}=await pool.query('SELECT * FROM public.users WHERE username=$1',[account]);
  if(!profile || typeof password!=='string' || !(production ? timingSafeEqual(digest(password),digest(passwords.get(account))) : timingSafeEqual(await derive(password,profile.salt,64),Buffer.from(profile.password_hash,'hex'))))
    return json(res,401,{error:'請確認示範帳號與密碼。'});
  const token=randomBytes(32).toString('hex');
  for(const [key,expiry] of sessions) if(expiry.until<=Date.now()) sessions.delete(key);
  sessions.set(token,{until:Date.now()+8*3600000,admin:profile.role==='系統管理員'});
  return json(res,200,{token,user:{name:profile.display_name,role:profile.role}});
}

// Public readiness reports no case data or database credentials. It confirms
// the existing relational schema is reachable without changing any records.
async function readiness(response) {
  try {
    const { rows: [state] } = await pool.query('SELECT schema_version FROM public.sleep_clinic_demo_state WHERE id=1');
    if (state?.schema_version !== 2) return json(response,503,{ok:false,version:'2.7.4',database:'not-ready'});
    let annotations;
    try { annotations = await dbComments.status(pool); }
    catch { annotations = {status:'unverified'}; }
    return json(response,200,{ok:true,version:'2.7.4',database:'connected',annotations});
  } catch {
    return json(response,503,{ok:false,version:'2.7.4',database:'unavailable'});
  }
}

// Protect paused form records on the API as well as the UI. Ordinary case,
// contact and appointment edits may still be saved. The separately confirmed
// admin-only demo reset retains its previous behavior.
function formRecordsUnchanged(before,next) {
  const M=globalThis.ClinicModel;
  const formTaskIds=new Set([...before.tasks,...next.tasks].filter(M.isFormTask).map(t=>t.id));
  const formContact=c=>[3,4].includes(c.stage)||['表單確認','通知填寫表單','確認表單回覆'].includes(c.type)||formTaskIds.has(c.taskId);
  const fingerprint=value=>JSON.stringify(value,(_key,v)=>v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  const protectedRows=data=>[data.assessments,data.tasks.filter(M.isFormTask),data.contacts.filter(formContact)];
  return fingerprint(protectedRows(before))===fingerprint(protectedRows(next));
}

async function handleState(request, response, admin) {
  if (request.method === 'GET') {
    const state = await db.read(pool);
    // Existing stored referenceDate is legacy metadata, not the live clock.
    return json(response, 200, { ...state, data: { ...state.data, referenceDate: globalThis.ClinicModel.todayTaipei() } });
  }
  if (request.method !== 'PUT') return json(response, 405, { error: '不支援的方法。' });
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) {
    return json(response, 415, { error: '資料格式必須為 JSON。' });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) {
      response.setHeader('Connection', 'close');
      return json(response, 413, { error: '示範資料超過儲存大小上限。' });
    }
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return json(response, 400, { error: '無法讀取 JSON。' }); }
  if (!Number.isSafeInteger(input?.revision) || !globalThis.ClinicModel.validate(input.data)) {
    return json(response, 400, { error: '資料檢核未通過。' });
  }
  const next = input.data;
  const saved = await transaction(async client => {
    const lock = await client.query('SELECT revision FROM public.sleep_clinic_demo_state WHERE id=1 AND revision=$1 FOR UPDATE',[input.revision]);
    if (!lock.rowCount) return null;
    const before = await db.read(client);
    if (!admin && input.reset) return {denied:true};
    // Never trust a client-supplied date to decide scheduling rules.
    next.referenceDate = globalThis.ClinicModel.todayTaipei();
    if (!input.reset) {
      if(!globalThis.ClinicModel.formOperationsEnabled && !formRecordsUnchanged(before.data,next)) return {formPaused:true};
      const originalVisits = new Map(before.data.visits.map(visit => [visit.id, visit]));
      try {
        for (const visit of next.visits) {
          const old=originalVisits.get(visit.id);
          globalThis.ClinicModel.checkVisitSchedule(visit, old, next.referenceDate);
          globalThis.ClinicModel.checkVisitDuplicate(visit,old,next.visits);
        }
      } catch (error) { return {invalidVisit: error.message}; }
      const originalCases=new Map(before.data.cases.map(c=>[c.id,c.status]));
      const confirmations=new Set(Array.isArray(input.confirmedClosures)?input.confirmedClosures:[]);
      try {
        for(const c of next.cases) globalThis.ClinicModel.checkCaseClosure(next,c.id,originalCases.get(c.id),c.status,confirmations.has(c.id));
      } catch(error) {return {invalidClosure:error.message};}
    }
    for(const key of ['cases','tasks','assessments','contacts','records','visits','audit']){
      const ids=new Set(next[key].map(row=>row.id));
      if(!input.reset && before.data[key].some(row=>!ids.has(row.id))) return null;
    }
    await saveCases(client, next.cases);
    await db.sync(client,next,before.data);
    const result = await client.query('UPDATE public.sleep_clinic_demo_state SET data=$1, revision=revision+1 WHERE id=1 RETURNING revision',[db.metadata(next)]);
    return { ...result.rows[0], referenceDate: next.referenceDate };
  });
  if (saved?.formPaused) return json(response,403,{error:'表單功能暫停，待正式串接後啟用；既有紀錄仍可查閱。'});
  if (saved?.invalidClosure) return json(response,400,{error:saved.invalidClosure});
  if (saved?.invalidVisit) return json(response, 400, {error: saved.invalidVisit});
  if (saved?.denied) return json(response,403,{error:'僅限系統管理員。'});
  if (!saved) return json(response, 409, { error: '其他視窗已更新資料。請先保留輸入內容，重新整理後再操作。' });
  return json(response, 200, saved);
}

async function start() {
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(31742561)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.sleep_clinic_demo_state (
        id integer PRIMARY KEY CHECK (id = 1),
        revision integer NOT NULL DEFAULT 1,
        data jsonb NOT NULL
      );
      CREATE TABLE IF NOT EXISTS public.cases (
        id text PRIMARY KEY CHECK (id ~ '^DEMO-[A-Z0-9-]{1,24}$'),
        name text NOT NULL,
        enrolled date NOT NULL,
        status text NOT NULL CHECK (status IN ('待初診', '追蹤中', '已結案')),
        note text NOT NULL DEFAULT ''
      );
    `);
    await client.query('INSERT INTO public.sleep_clinic_demo_state (id, data) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [globalThis.makeClinicSeed()]);
    const { rows: [state] } = await client.query('SELECT data FROM public.sleep_clinic_demo_state WHERE id = 1 FOR UPDATE');
    if (Object.hasOwn(state.data, 'cases')) {
      if (!globalThis.ClinicModel.validate(state.data)) throw Error('Invalid legacy state');
      // Existing rows take precedence when importing demo or legacy cases.
      await saveCases(client, state.data.cases, true);
      await client.query("UPDATE public.sleep_clinic_demo_state SET data = data - 'cases', revision = revision + 1 WHERE id = 1");
    }
    await client.query('ALTER TABLE public.sleep_clinic_demo_state ADD COLUMN IF NOT EXISTS schema_version integer NOT NULL DEFAULT 1');
    await db.migrate(client);
  });
  // Descriptions are optional catalog metadata. A failed annotation
  // transaction must not take the clinic service or its existing records offline.
  try {
    await transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(31742561)');
      await client.query("SET LOCAL lock_timeout = '3s'");
      await client.query("SET LOCAL statement_timeout = '15s'");
      await dbComments.apply(client);
    });
  } catch (error) {
    console.error('Database annotation update failed:',error.code || error.name);
  }
  const server = createServer(async (request, response) => {
    const host = request.headers.host || '';
    response.setHeader('Cache-Control','no-store');
    response.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const path = request.url.split('?')[0];
    if (path === '/healthz' && request.method === 'GET') return json(response,200,{ok:true});
    if (path === '/readyz' && request.method === 'GET') return await readiness(response);
    const expected = production ? (origin || 'https://'+host) : 'http://'+host;
    if ((!production && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) ||
        (request.headers.origin && request.headers.origin !== expected)) {
      return json(response,403,{error:'來源不符。'});
    }
    try {
      if (path === '/api/login') return await login(request,response);
      if (path.startsWith('/api/')) {
        const token=request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
        if (!(sessions.get(token)?.until>Date.now())) return json(response,401,{error:'請重新登入。'});
        if (path === '/api/logout') {
          sessions.delete(token);
          return json(response,200,{});
        }
        if (path === '/api/state') return await handleState(request,response,sessions.get(token).admin);
      }
      const asset = assets.get(path);
      if (request.method !== 'GET' || !asset) return json(response, 404, { error: '找不到頁面。' });
      const [filename, type] = asset;
      let contents = await readFile(join(__dirname, filename));
      if (production && path === '/index.html') contents = contents.toString().replace('<html ', '<html data-private ');
      response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'X-Content-Type-Options': 'nosniff' });
      response.end(contents);
    } catch (error) {
      console.error('Request failed:', error.code || error.name);
      if (!response.headersSent) json(response, 503, { error: '目前無法讀寫資料，請稍後重試。' });
    }
  });
  server.on('error', error => {
    console.error('無法啟動本機服務：', error.code || error.name);
    process.exitCode = 1;
    void pool.end();
  });
  server.listen(port, production ? '0.0.0.0' : '127.0.0.1', () => console.log('Clinic listening on',port));
}

start().catch(async error => {
  console.error('Neon 初始化失敗，請確認連線字串及資料庫角色權限：', error.code || error.name);
  process.exitCode = 1;
  await pool.end();
});
