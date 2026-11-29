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
    'X-EEO-DEVICE-ID': auth.deviceId || newDeviceId(),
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
  const token = data.jwt || data.token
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

module.exports = {
  newDeviceId, v2, startQrLogin, pollQrLogin, passwordLogin, exchangeToken, sessionFromLoginData,
};
