#!/usr/bin/env node
// 本地 Web 服务：静态站点 + ClassIn 真实接口桥接。
// 登录、班级、作业、题目数据全部来自 ClassIn 服务端或本机已登录客户端。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Session, ClassInApi } = require('./src/api');
const { loadSession, login, SESSION_PATH } = require('./src/session');
const { loadQuestions, finalize } = require('./src/export');
const {
  startQrLogin, pollQrLogin, passwordLogin, exchangeToken, sessionFromLoginData, newDeviceId,
  getVerifyType, getVerifyToken, webLogin, sessionFromWebLogin, createCookieJar, SERVER_DEVICE_ID,
} = require('./src/login');

const PORT = Number(process.env.PORT) || 8787;
const WEB_DIST = path.join(__dirname, 'web', 'dist');
// 本机会话读取脚本只在完整项目的本机目录中存在，云端部署不会包含
const LOCAL_EXTRACTOR = path.join(__dirname, 'scripts', 'extract_session.py');
const LOCAL_SESSION_SUPPORTED = fs.existsSync(LOCAL_EXTRACTOR);

// 运行状态：登录成功后的真实会话
const state = { mode: 'none', loginMethod: '', session: null, message: '' };

// 手机号登录验证码会话：保存 dynamic/verify 两个域之间共享的 Cookie
const loginJars = new Map();
function newLoginSession() {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  loginJars.set(id, { jar: createCookieJar(), at: Date.now() });
  for (const [k, v] of loginJars) {
    if (Date.now() - v.at > 10 * 60 * 1000) loginJars.delete(k);
  }
  return id;
}
function takeLoginJar(id) {
  if (!id) return createCookieJar();
  const item = loginJars.get(id);
  return item ? item.jar : createCookieJar();
}

function send(res, status, obj, extraHeaders) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders || {}),
  });
  res.end(JSON.stringify(obj));
}

// ---- 登录态持久化 ----
// 云端 FaaS 会回收空闲实例，进程内存中的登录态不可靠。把会话签名后写入
// HttpOnly Cookie，每次请求都能恢复，避免“能看到课程但点进去取作业失败”。
const COOKIE_SECRET = process.env.CLASSIN_COOKIE_SECRET || 'r7kb-classin-answerbook-cookie-v1';
const SESSION_COOKIE = 'ci_sess';

function signSession(obj) {
  const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
  const sig = crypto.createHmac('sha256', COOKIE_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySessionCookie(value) {
  if (!value) return null;
  const dot = String(value).lastIndexOf('.');
  if (dot <= 0) return null;
  const body = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = crypto.createHmac('sha256', COOKIE_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookieHeader(s, loginMethod) {
  if (!s) return null;
  const core = {
    uid: s.uid, token: s.token, secret: s.secret || '', deviceId: s.deviceId,
    schoolSid: s.schoolSid || '', courseId: s.courseId || '',
    courseIds: s.courseIds || [], host: s.host || 's0d-cdn.eeo.cn',
    classRole: s.classRole == null ? 1 : s.classRole,
    clusterRole: s.clusterRole == null ? 0 : s.clusterRole,
    identity: s.identity == null ? 2 : s.identity,
    nickname: s.nickname || '', loginMethod: loginMethod || state.loginMethod || '',
  };
  return `${SESSION_COOKIE}=${signSession(core)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`;
}

function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function restoreSessionFromCookie(req) {
  const core = verifySessionCookie(parseCookies(req)[SESSION_COOKIE]);
  if (!core || !core.uid || !core.token) return false;
  state.session = { ...core };
  state.mode = 'real';
  state.loginMethod = core.loginMethod || 'cookie';
  state.message = '已恢复登录';
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 2 * 1024 * 1024) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function publicSession(s) {
  if (!s) return null;
  return {
    uid: s.uid,
    nickname: s.nickname || '',
    schoolSid: s.schoolSid,
    courseId: s.courseId,
    courseCount: (s.courseIds || []).length,
  };
}

function statusPayload() {
  return {
    mode: state.mode,
    connected: state.mode === 'real',
    loginMethod: state.loginMethod,
    message: state.message,
    session: publicSession(state.session),
    hasLocalSession: fs.existsSync(SESSION_PATH),
    localSessionSupported: LOCAL_SESSION_SUPPORTED,
  };
}

function mergeLocalSession(s) {
  let local;
  try { local = loadSession(); } catch { return; }
  if (!local) return;
  if (!s.uid) s.uid = local.uid;
  if (String(local.uid) !== String(s.uid)) return;
  s.token = s.token || local.token;
  s.deviceId = s.deviceId || local.deviceId;
  s.schoolSid = s.schoolSid || local.schoolSid;
  s.courseId = s.courseId || local.courseId;
  s.courseIds = local.courseIds || [];
  s.clusters = local.clusters || {};
  s.nickname = s.nickname || local.nickname || '';
}

// 调试：只打印令牌结构与声明，不打印完整令牌
const DEBUG_LOGIN = process.env.CLASSIN_DEBUG === '1';
function jwtClaims(t) {
  try {
    const p = JSON.parse(Buffer.from(String(t).split('.')[1] || '', 'base64').toString('utf8'));
    return { uid: p.uid || (p.data && p.data.uid), iat: p.iat, exp: p.exp, keys: Object.keys(p) };
  } catch { return null; }
}
function logDebug(...args) {
  if (DEBUG_LOGIN) console.log('[classin-login]', ...args);
}

async function verifySession(s) {
  if (!s.courseId) return false;
  const api = new ClassInApi(new Session({ ...s, courseId: s.courseId }));
  await api.listCategories(s.courseId);
  return true;
}

// 用真实登录响应建立会话；必要时合并本机客户端会话中的学校/课程信息。
async function establishSession(loginData, method) {
  const isWebLogin = !!loginData.webLogin;
  let payload = loginData;
  // 扫码登录返回一次性 token 时，先换取业务 JWT；网页登录的 JWT 单独处理
  const looksLikeJwt = String(payload.token || '').split('.').length === 3;
  if (!isWebLogin && !payload.jwt && payload.token && payload.uid && !looksLikeJwt) {
    try {
      const exchanged = await exchangeToken(payload.uid, payload.token);
      payload = { ...payload, ...exchanged };
    } catch { /* 保留原始响应继续尝试 */ }
  }
  const s = sessionFromLoginData(payload);
  mergeLocalSession(s);
  if (!s.uid) throw new Error('登录响应缺少用户 UID');
  if (!s.token) throw new Error('登录响应缺少访问令牌');
  if (!s.deviceId) s.deviceId = SERVER_DEVICE_ID;

  // 网页登录返回的 JWT 需要换取客户端业务令牌
  let exchangeError = '';
  if (isWebLogin) {
    logDebug('web login token', jwtClaims(s.token));
    try {
      const ex = await exchangeToken(s.uid, s.token);
      logDebug('exchange result keys', ex ? Object.keys(ex) : null, 'errno ok');
      const t = ex && (ex.jwt || ex.token || (ex.bgToken && ex.bgToken.token));
      if (t) s.token = String(t);
      if (ex && (ex.schoolId || ex.SID)) s.schoolSid = String(ex.schoolId || ex.SID);
      logDebug('token after exchange', jwtClaims(s.token));
    } catch (e) {
      exchangeError = e.message;
      logDebug('exchange failed', e.errno, e.message);
    }
  }
  if (!s.schoolSid && s.courseId) throw new Error('缺少学校 SID，无法继续');
  if (!s.courseId && s.courseIds && s.courseIds.length) s.courseId = s.courseIds[0];

  try {
    await verifySession(s);
  } catch (e) {
    logDebug('verify failed', e.message);
    if (process.env.CLASSIN_NO_LOCAL_FALLBACK === '1') {
      const extra = exchangeError ? `；令牌换取失败：${exchangeError}` : '';
      throw new Error(`登录成功，但业务接口校验失败：${e.message}${extra}`);
    }
    // 若登录接口返回的令牌不能直接用于业务接口，回退到本机客户端令牌（同一账号）
    let local;
    try { local = loadSession(); } catch { local = null; }
    if (local && String(local.uid) === String(s.uid)) {
      s.token = local.token;
      s.deviceId = local.deviceId || s.deviceId;
      s.schoolSid = local.schoolSid || s.schoolSid;
      s.courseId = local.courseId || s.courseId;
      s.courseIds = local.courseIds || s.courseIds;
      s.clusters = local.clusters || s.clusters;
      try {
        await verifySession(s);
      } catch (e2) {
        throw new Error(`登录成功，但业务接口校验失败：${e2.message}`);
      }
    } else {
      const extra = exchangeError ? `；令牌换取失败：${exchangeError}` : '';
      throw new Error(`登录成功，但业务接口校验失败：${e.message}${extra}`);
    }
  }

  state.mode = 'real';
  state.session = s;
  state.loginMethod = method;
  state.message = '已登录 ClassIn';
  return state.session;
}

function courseArray(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  return data.list || data.courseList || data.dataList || data.courses || [];
}

// 解析所选课程对应的学校 SID / 身份等元信息；内存中没有时重新拉取课程列表。
async function resolveCourseMeta(courseId) {
  const find = (list) => (list || []).find((c) => String(c.courseId || c.cno) === String(courseId));
  let meta = find(state.courses);
  if (meta) return meta;
  try {
    const s = state.session;
    const api = new ClassInApi(new Session({ ...s, courseId: s.courseId || '' }));
    const list = courseArray(await api.listMyCourses(1, 200));
    if (list.length) {
      state.courses = list;
      meta = find(list);
    }
  } catch { /* 忽略，调用方继续用已有会话信息 */ }
  return meta;
}

async function realClasses() {
  const s = state.session;

  // 优先使用账号维度的课程列表接口（不依赖本机客户端）
  try {
    const api = new ClassInApi(new Session({ ...s, courseId: s.courseId || '' }));
    const list = courseArray(await api.listMyCourses(1, 200));
    if (list.length) {
      state.courses = list;
      return list.map((c) => {
        const id = String(c.courseId || c.cno || '');
        const schoolSid = String(c.schoolUid || c.schoolId || '');
        return {
          courseId: id,
          name: c.courseName || c.courseAlias || `课程 ${id}`,
          subtitle: c.schoolName || (schoolSid ? `学校 ${schoolSid}` : `courseId ${id}`),
          schoolName: c.schoolName || '',
          schoolSid,
          teachers: [],
          nameSource: 'course_list',
          categories: [],
        };
      }).filter((c) => c.courseId);
    }
  } catch { /* 回退到本机会话里的课程 */ }

  const ids = [s.courseId, ...(s.courseIds || [])].filter(Boolean);
  const uniq = [...new Set(ids.map(String))];
  const out = [];
  for (const id of uniq) {
    const api = new ClassInApi(new Session({ ...s, courseId: id }));
    try {
      // eslint-disable-next-line no-await-in-loop
      const cats = await api.listCategories(id);
      const categories = (cats && cats.list) || [];
      if (!categories.length) continue;
      const catNames = categories.map((c) => c.name).join(' · ');
      // eslint-disable-next-line no-await-in-loop
      const detail = await api.getCourseByNo(id).catch(() => null);
      const name = (detail && detail.courseName) || catNames || `课程 ${id}`;
      const subtitle = [(detail && detail.schoolName), catNames].filter(Boolean).join(' · ') || `courseId ${id}`;
      out.push({
        courseId: id,
        name,
        subtitle,
        schoolName: (detail && detail.schoolName) || '',
        teachers: ((detail && detail.teachers) || []).map((t) => t.name).filter(Boolean).slice(0, 4),
        nameSource: detail && detail.courseName ? 'api' : 'category',
        categories: categories.map((c) => ({ categoryId: String(c.categoryId), name: c.name })),
      });
    } catch { /* 跳过不可用课程 */ }
  }
  return out;
}

async function realHomeworks(courseId) {
  const s = state.session;
  // 选中班级后补全该班级所属学校，供 legacy 接口使用
  const meta = await resolveCourseMeta(courseId);
  if (meta) {
    s.courseId = String(courseId);
    const sid = meta.schoolUid || meta.schoolId;
    if (sid) s.schoolSid = String(sid);
  }
  const api = new ClassInApi(new Session({ ...s, courseId }));
  const cats = await api.listCategories(courseId);
  const categories = (cats && cats.list) || [];
  const homeworks = [];
  for (const cat of categories) {
    // eslint-disable-next-line no-await-in-loop
    const unitsRes = await api.listStudentUnits(courseId, cat.categoryId);
    const units = (unitsRes && unitsRes.list) || unitsRes || [];
    const unitIds = units.map((u) => u.unitId).filter(Boolean);
    if (!unitIds.length) continue;
    // eslint-disable-next-line no-await-in-loop
    const actRes = await api.listStudentActivities(courseId, cat.categoryId, unitIds);
    const unitList = (actRes && actRes.list) || actRes || [];
    for (const u of unitList) {
      for (const a of u.activities || []) {
        if (Number(a.type) !== 3) continue;
        homeworks.push({
          activityId: String(a.activityId),
          categoryId: String(cat.categoryId),
          categoryName: cat.name,
          name: a.name,
          endTime: a.endTime,
          status: a.status ? (a.status.stStatus != null ? a.status.stStatus : a.status.status) : 0,
          submitted: a.status ? a.status.submitTotal : 0,
          total: a.status ? a.status.studentTotal : 0,
        });
      }
    }
  }
  homeworks.sort((a, b) => (b.endTime || 0) - (a.endTime || 0));
  return {
    categories: categories.map((c) => ({ categoryId: String(c.categoryId), name: c.name })),
    homeworks,
  };
}

async function realExport(courseId, activityId, filter, select, simple) {
  const s = state.session;
  // 确保使用该课程所属学校的 SID（云端实例恢复会话后可能缺失）
  const courseMeta = await resolveCourseMeta(courseId);
  if (courseMeta) {
    const sid = courseMeta.schoolUid || courseMeta.schoolId;
    if (sid) s.schoolSid = String(sid);
    s.courseId = String(courseId);
  }
  const api = new ClassInApi(new Session({ ...s, courseId }));
  const homework = await api.getHomework(courseId, activityId);
  if (!homework) throw new Error('未获取到该作业');
  const questions = await loadQuestions(api, homework);
  const meta = {
    courseId: Number(courseId),
    activityId: Number(homework.id || activityId),
    activityName: homework.name,
    examId: Number(homework.bizId),
    filter: filter || 'all',
    exportedAt: new Date().toISOString(),
    totalTopics: questions.length,
  };
  return finalize({ meta, questions, filter, select, simple });
}

// ---- 路由 ----
async function handleApi(req, res, url) {
  const route = url.pathname;

  if (route === '/api/status' && req.method === 'GET') {
    if (state.mode !== 'real') restoreSessionFromCookie(req);
    return send(res, 200, { ok: true, data: statusPayload() });
  }

  if (route === '/api/login/qr/start' && req.method === 'POST') {
    try {
      const q = await startQrLogin();
      return send(res, 200, { ok: true, data: q });
    } catch (e) {
      return send(res, 502, { ok: false, error: `获取登录二维码失败：${e.message}` });
    }
  }

  if (route === '/api/login/qr/poll' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body.uuid) return send(res, 400, { ok: false, error: '缺少 uuid' });
    try {
      const data = await pollQrLogin(body.uuid);
      const status = Number(data.status || 0);
      const hasIdentity = Number(data.uid || 0) > 0 || !!data.jwt;
      if (hasIdentity) {
        await establishSession(data, 'qr');
        return send(res, 200, { ok: true, data: { status, done: true, ...statusPayload() } },
          { 'Set-Cookie': sessionCookieHeader(state.session, 'qr') });
      }
      return send(res, 200, { ok: true, data: { status, done: false, message: status === 2 ? '已扫码，请在手机上确认' : '等待扫码' } });
    } catch (e) {
      return send(res, 502, { ok: false, error: `扫码状态查询失败：${e.message}` });
    }
  }

  if (route === '/api/login/verify-type' && req.method === 'POST') {
    const body = await readBody(req);
    const account = String(body.account || '').trim();
    if (!account) return send(res, 400, { ok: false, error: '缺少账号' });
    try {
      const sessionId = newLoginSession();
      const jar = takeLoginJar(sessionId);
      const verifyType = await getVerifyType(account, jar);
      return send(res, 200, { ok: true, data: { verifyType, sessionId } });
    } catch (e) {
      return send(res, 502, { ok: false, error: `获取验证类型失败：${e.message}` });
    }
  }

  if (route === '/api/login/verify-token' && req.method === 'POST') {
    const body = await readBody(req);
    const account = String(body.account || '').trim();
    const verifyType = String(body.verifyType || '2');
    const ticket = String(body.ticket || '');
    const randstr = String(body.randstr || '');
    const jar = takeLoginJar(String(body.sessionId || ''));
    if (!account || !ticket || !randstr) return send(res, 400, { ok: false, error: '验证信息不完整' });
    try {
      const verifyToken = await getVerifyToken({ account, verifyType, ticket, randstr, jar });
      if (!verifyToken) return send(res, 502, { ok: false, error: '安全验证未通过，请重试' });
      return send(res, 200, { ok: true, data: { verifyToken, sessionId: String(body.sessionId || '') } });
    } catch (e) {
      return send(res, 502, { ok: false, error: `安全验证失败：${e.message}` });
    }
  }

  // ClassIn 官方登录页回跳携带的 jwt
  if (route === '/api/login/token' && req.method === 'POST') {
    const body = await readBody(req);
    const jwt = String(body.jwt || '');
    if (!jwt || jwt.split('.').length !== 3) {
      return send(res, 400, { ok: false, error: '缺少有效的登录令牌' });
    }
    try {
      const s = sessionFromWebLogin({ loginJWT: jwt });
      if (!s.token) throw new Error('令牌无效');
      s.webLogin = true;
      await establishSession(s, 'password');
      return send(res, 200, { ok: true, data: statusPayload() },
        { 'Set-Cookie': sessionCookieHeader(state.session, 'password') });
    } catch (e) {
      return send(res, 401, { ok: false, error: `登录失败：${e.message}` });
    }
  }

  if (route === '/api/login/password' && req.method === 'POST') {
    const body = await readBody(req);
    const account = String(body.account || body.email || body.mobile || '').trim();
    const password = String(body.password || '');
    const sessionId = String(body.sessionId || '');
    if (!account || !password) return send(res, 400, { ok: false, error: '请输入账号与密码' });

    // 手机号：走账号中心网页登录，需先完成腾讯验证码换取 verifyToken
    if (!account.includes('@')) {
      const verifyToken = String(body.verifyToken || '');
      const verifyType = String(body.verifyType || '2');
      if (!verifyToken) {
        let vt = verifyType;
        try { vt = await getVerifyType(account); } catch { /* 保持默认 2 */ }
        return send(res, 428, {
          ok: false,
          code: 'NEED_CAPTCHA',
          verifyType: vt,
          error: '手机号登录需要通过安全验证',
        });
      }
      try {
        const jar = takeLoginJar(sessionId);
        const { data, cookies } = await webLogin({ mobile: account, password, verifyType, verifyToken, jar });
        const s = sessionFromWebLogin(data, cookies);
        if (!s.token) {
          const detail = JSON.stringify(data || {}).slice(0, 180);
          return send(res, 502, { ok: false, error: `登录成功但未取得访问令牌：${detail}` });
        }
        await establishSession(s, 'password');
        return send(res, 200, { ok: true, data: statusPayload() },
          { 'Set-Cookie': sessionCookieHeader(state.session, 'password') });
      } catch (e) {
        return send(res, 401, { ok: false, error: `登录失败：${e.message}` });
      }
    }

    try {
      const data = await passwordLogin(account, password);
      await establishSession(data, 'password');
      return send(res, 200, { ok: true, data: statusPayload() },
        { 'Set-Cookie': sessionCookieHeader(state.session, 'password') });
    } catch (e) {
      return send(res, 401, { ok: false, error: `登录失败：${e.message}` });
    }
  }

  if (route === '/api/login/local' && req.method === 'POST') {
    if (!LOCAL_SESSION_SUPPORTED) {
      return send(res, 400, {
        ok: false,
        error: '云端无法读取你电脑上的 ClassIn 会话，请在本机运行服务后使用此功能',
      });
    }
    try {
      let s;
      // 优先复用已保存且可用的会话，避免重复扫描内存
      try {
        const local = loadSession();
        const cached = {
          uid: local.uid,
          token: local.token,
          deviceId: local.deviceId || newDeviceId(),
          schoolSid: local.schoolSid,
          courseId: local.courseId,
          courseIds: local.courseIds || [],
          clusters: local.clusters || {},
          nickname: local.nickname || '',
        };
        await verifySession(cached);
        s = cached;
      } catch {
        const info = await login();
        s = {
          uid: info.uid,
          token: info.token,
          deviceId: info.deviceId || newDeviceId(),
          schoolSid: info.schoolSid,
          courseId: info.courseId,
          courseIds: info.courseIds || [],
          clusters: info.clusters || {},
        };
        await verifySession(s);
      }
      state.mode = 'real';
      state.session = s;
      state.loginMethod = 'local';
      state.message = '已读取本机 ClassIn 会话';
      return send(res, 200, { ok: true, data: statusPayload() },
        { 'Set-Cookie': sessionCookieHeader(state.session, 'local') });
    } catch (e) {
      return send(res, 502, { ok: false, error: `读取本机会话失败：${e.message}` });
    }
  }

  if (route === '/api/logout' && req.method === 'POST') {
    state.mode = 'none';
    state.session = null;
    state.loginMethod = '';
    state.message = '';
    return send(res, 200, { ok: true, data: statusPayload() },
      { 'Set-Cookie': clearSessionCookieHeader() });
  }

  // 尝试从签名 Cookie 恢复登录态（云端实例可能已回收）
  if (state.mode !== 'real') restoreSessionFromCookie(req);

  // 以下接口必须已登录
  if (state.mode !== 'real') {
    return send(res, 401, { ok: false, error: '请先登录 ClassIn' });
  }

  if (route === '/api/classes' && req.method === 'GET') {
    try {
      return send(res, 200, { ok: true, data: await realClasses() });
    } catch (e) {
      return send(res, 500, { ok: false, error: e.message });
    }
  }

  if (route === '/api/homeworks' && req.method === 'GET') {
    const courseId = url.searchParams.get('courseId');
    if (!courseId) return send(res, 400, { ok: false, error: '缺少 courseId' });
    try {
      return send(res, 200, { ok: true, data: await realHomeworks(courseId) });
    } catch (e) {
      return send(res, 500, { ok: false, error: e.message });
    }
  }

  if (route === '/api/export' && req.method === 'POST') {
    const body = await readBody(req);
    const { courseId, activityId, filter = 'all', select = '', simple = false } = body;
    if (!courseId || !activityId) return send(res, 400, { ok: false, error: '缺少 courseId 或 activityId' });
    try {
      return send(res, 200, { ok: true, data: await realExport(courseId, activityId, filter, select, simple) });
    } catch (e) {
      return send(res, 500, { ok: false, error: e.message });
    }
  }

  return send(res, 404, { ok: false, error: '接口不存在' });
}

// ---- 静态文件 ----
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, url) {
  if (!fs.existsSync(WEB_DIST)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>ClassIn 错题本</title>
<p style="font-family:system-ui;padding:40px;line-height:1.8">
尚未构建前端。请运行 <code>npm install</code> 后执行 <code>npm run build</code>，再启动本服务；<br>
开发模式请运行 <code>npm run dev</code> 并访问 Vite 地址。</p>`);
    return;
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  let file = path.join(WEB_DIST, path.normalize(rel));
  if (!file.startsWith(WEB_DIST)) { res.writeHead(403); res.end('Forbidden'); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB_DIST, 'index.html');
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((e) => send(res, 500, { ok: false, error: e.message }));
    return;
  }
  serveStatic(req, res, url);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ClassIn 错题本服务已启动: http://0.0.0.0:${PORT}`);
});
