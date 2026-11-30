// 真实 ClassIn 登录：扫码登录与账号密码登录。
// 所有请求直接发往 ClassIn 服务端，不使用任何演示数据。
const crypto = require('crypto');
const QRCode = require('qrcode');
const { v2Sign } = require('./api');

const HOST = 'https://s0d-cdn.eeo.cn';
const CLIENT_VER = '6.0.4.6471';

function newDeviceId() {
  const mac = crypto.randomBytes(6).toString('hex').toUpperCase().match(/../g).join(':');
  return `${crypto.randomUUID()}_${mac}`;
}

// 服务进程级设备号：扫码建码与轮询必须一致，否则服务端会判定二维码失效
const SERVER_DEVICE_ID = newDeviceId();

function buildHeaders(body, auth = {}) {
  const ts = Math.floor(Date.now() / 1000);
  const h = {
    'Content-Type': 'application/json',
    'X-APP-ID': 'classin',
    'X-EEO-SIGN': v2Sign(body, ts),
    'X-EEO-SIGN-VERSION': '1',
    'X-EEO-TS': String(ts),
    'X-EEO-CLIENT-TYPE': '3',
    'X-EEO-CLIENT-VER': CLIENT_VER,
    'X-EEO-DEVICE-ID': auth.deviceId || SERVER_DEVICE_ID,
  };
  if (auth.uid) h['X-EEO-UID'] = String(auth.uid);
  if (auth.token) h['X-EEO-TOKEN'] = auth.token;
  return h;
}

async function v2(path, bodyObj, auth = {}) {
  const body = JSON.stringify(bodyObj);
  const res = await fetch(HOST + path, { method: 'POST', headers: buildHeaders(body, auth), body });
  let json;
  try {
    json = await res.json();
  } catch {
    throw new Error(`ClassIn 服务返回非 JSON 响应（HTTP ${res.status}）`);
  }
  if (!json.error_info || Number(json.error_info.errno) !== 1) {
    const msg = json.error_info && json.error_info.error ? json.error_info.error : '请求失败';
    const err = new Error(msg);
    err.errno = json.error_info && json.error_info.errno;
    throw err;
  }
  return json.data;
}

// 1) 获取真实登录二维码
async function startQrLogin() {
  const data = await v2('/zero-usercenter/app/user/scancodelogin/getLoginQRCode?channel=1', {}, {});
  const url = data && data.url;
  if (!url) throw new Error('未能获取登录二维码地址');
  const uuid = new URL(url).searchParams.get('loginQRCodeUUID');
  if (!uuid) throw new Error('二维码地址缺少 loginQRCodeUUID');
  const qr = await QRCode.toDataURL(url, {
    margin: 1,
    width: 360,
    color: { dark: '#17211e', light: '#fbf8f1' },
  });
  return { uuid, url, qr };
}

// 2) 轮询扫码状态
async function pollQrLogin(uuid) {
  return v2(
    `/zero-usercenter/app/user/scancodelogin/loopQRCodeLogin?loginQRCodeUUID=${encodeURIComponent(uuid)}`,
    {},
    {},
  );
}

// 3) 账号密码登录（ClassIn preLogin，仅邮箱）
async function passwordLogin(email, password) {
  return v2('/usercenter/v2/app/user/preLogin', { email, password }, {});
}

// 扫码成功后，用一次性 token 换取业务 JWT
async function exchangeToken(uid, token) {
  return v2('/zero-usercenter/app/user/tokenExchange', { token, uid: Number(uid) }, {});
}

function parseExtra(data) {
  if (!data) return {};
  if (typeof data.extra === 'string' && data.extra.trim()) {
    try { return JSON.parse(data.extra); } catch { return {}; }
  }
  return data.extra && typeof data.extra === 'object' ? data.extra : {};
}

// 从登录响应中提取可用于后续 API 的会话字段
function sessionFromLoginData(data) {
  const extra = parseExtra(data);
  const uid = Number(data.uid || data.userId || extra.uid || extra.userId || 0);
  const token = data.jwt || data.token || data.loginJWT
    || (data.bgToken && data.bgToken.token)
    || extra.jwt || extra.token || '';
  const schoolSid = data.schoolId || data.SID || extra.schoolId || extra.SID || '';
  const courseId = data.courseId || extra.courseId || '';
  return {
    uid,
    token,
    schoolSid: schoolSid ? String(schoolSid) : '',
    courseId: courseId ? String(courseId) : '',
    nickname: data.nickname || extra.nickname || '',
    mobile: data.mobile || '',
    email: data.email || '',
  };
}

// ---- 账号中心（网页端）登录：手机号密码 + 腾讯验证码 ----
// 说明：账号中心接口使用 form-urlencoded / JSON，不需要 X-EEO-SIGN，仅带 X-APP-ID。
// 验证码、换 token、登录三步必须在同一 Cookie 会话内完成，否则服务端会返回“参数不全或错误”。
const WEB_HOST = 'https://dynamic.eeo.cn';
const VERIFY_HOST = 'https://verify.eeo.cn';
const WEB_ORIGIN = 'https://www.eeo.cn';

function createCookieJar() {
  return new Map();
}

function absorbCookies(jar, cookies) {
  if (!jar) return;
  for (const line of cookies || []) {
    const first = String(line).split(';')[0];
    const i = first.indexOf('=');
    if (i > 0) jar.set(first.slice(0, i).trim(), first.slice(i + 1).trim());
  }
}

function cookieHeader(jar) {
  if (!jar || !jar.size) return '';
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function webPost(host, path, bodyObj, form, jar) {
  const body = form
    ? new URLSearchParams(Object.entries(bodyObj).map(([k, v]) => [k, String(v)])).toString()
    : JSON.stringify(bodyObj);
  const headers = {
    'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
    'X-APP-ID': 'classin',
    Origin: WEB_ORIGIN,
    Referer: `${WEB_ORIGIN}/`,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  };
  const cookie = cookieHeader(jar);
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(host + path, { method: 'POST', headers, body });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`ClassIn 账号中心返回非 JSON 响应（HTTP ${res.status}）`);
  }
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  absorbCookies(jar, cookies);
  if (!json.error_info || Number(json.error_info.errno) !== 1) {
    const msg = json.error_info && json.error_info.error ? json.error_info.error : '请求失败';
    const err = new Error(msg);
    err.errno = json.error_info && json.error_info.errno;
    throw err;
  }
  return { data: json.data, cookies };
}

// 查询账号密码登录需要的验证码类型（2 = 腾讯验证码）
async function getVerifyType(account, jar) {
  const { data } = await webPost(WEB_HOST, '/usercenter/v2/web/user/getVerifyType', { account }, false, jar);
  return String((data && data.verify_type) || '2');
}

// 用腾讯验证码的 ticket/randstr 换取 verifyToken
async function getVerifyToken({ account, verifyType, ticket, randstr, jar }) {
  const { data } = await webPost(VERIFY_HOST, '/usercenter/v2/web/user/getVerifyToken', {
    verifyType,
    txTicket: ticket,
    txRandStr: randstr,
    txCheckSource: 1,
    account,
  }, false, jar);
  return data && data.token ? String(data.token) : '';
}

// 手机号/邮箱密码登录（账号中心网页端）
async function webLogin({
  mobile = '', email = '', password, verifyType, verifyToken,
  domain = '.eeo.cn', rememberAccount = '0', jar,
}) {
  return webPost(WEB_HOST, '/usercenter/v2/web/auth/login', {
    mobile,
    email,
    password,
    verificationCode: '',
    domain,
    rememberAccount,
    verifyType,
    verifyToken,
    scene: '1',
  }, true, jar);
}

function decodeJwtPayload(token) {
  if (!token || typeof token !== 'string') return {};
  const part = token.split('.')[1];
  if (!part) return {};
  try {
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return {};
  }
}

// 从网页登录响应中尽力提取可用于业务接口的会话字段
function sessionFromWebLogin(data, cookies = []) {
  const d = data && typeof data === 'object' ? data : {};
  const merged = { ...d, ...(d.userInfo && typeof d.userInfo === 'object' ? d.userInfo : {}) };
  let token = merged.loginJWT || merged.token || merged.jwt || merged.authTicket || '';
  if (!token) {
    for (const c of cookies) {
      const m = c.match(/(?:^|;\s*)(token|jwt|_eeos_token|_eeos_jwt)=([^;]+)/i);
      if (m) { token = decodeURIComponent(m[2]); break; }
    }
  }
  if (!token && merged.redirectUrl) {
    try {
      const u = new URL(merged.redirectUrl);
      token = u.searchParams.get('token') || u.searchParams.get('jwt') || '';
      const uid = u.searchParams.get('uid');
      if (uid) merged.uid = uid;
    } catch { /* ignore */ }
  }
  const payload = decodeJwtPayload(token);
  const uid = Number(merged.uid || merged.userId || (payload.data && payload.data.uid) || payload.uid || 0);
  const session = sessionFromLoginData({ ...merged, uid, token });
  return session;
}

module.exports = {
  newDeviceId, v2, startQrLogin, pollQrLogin, passwordLogin, exchangeToken, sessionFromLoginData,
  getVerifyType, getVerifyToken, webLogin, sessionFromWebLogin, createCookieJar,
  SERVER_DEVICE_ID,
};
