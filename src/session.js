const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { v2Sign } = require('./api');

const ROOT = path.join(__dirname, '..');
const SESSION_PATH = path.join(ROOT, 'session.json');
const EXTRACTOR = path.join(ROOT, 'scripts', 'extract_session.py');

function loadSession() {
  if (!fs.existsSync(SESSION_PATH)) {
    throw new Error(`未找到会话文件 ${SESSION_PATH}\n请先运行: node bin/cli.js login`);
  }
  return JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
}

function saveSession(s) {
  fs.writeFileSync(SESSION_PATH, JSON.stringify(s, null, 2), 'utf8');
}

function runExtractor() {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const out = execFileSync(py, [EXTRACTOR], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  });
  return JSON.parse(out);
}

async function validateSecret(uid, token, deviceId, secret) {
  const bodyStr = JSON.stringify({});
  const ts = Math.floor(Date.now() / 1000);
  const res = await fetch('https://s0d-cdn.eeo.cn/lms/app/category/list', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-APP-ID': 'classin',
      'X-EEO-SIGN': v2Sign(bodyStr, ts),
      'X-EEO-SIGN-VERSION': '1',
      'X-EEO-TS': String(ts),
      'X-EEO-UID': String(uid),
      'X-EEO-TOKEN': token,
      'X-EEO-DEVICE-ID': deviceId,
      'X-EEO-CLIENT-TYPE': '3',
      'X-EEO-CLIENT-VER': '6.0.4.6471',
    },
    body: bodyStr,
  });
  const text = await res.text();
  try {
    const j = JSON.parse(text);
    return !(j.error_info && Number(j.error_info.errno) === 102);
  } catch {
    return false;
  }
}

async function validateCourse({ uid, token, deviceId, schoolSid, courseId }) {
  const bodyStr = JSON.stringify({
    SID: Number(schoolSid), login_uid: Number(uid), courseId: Number(courseId),
    classRole: 1, clusterRole: 0, identity: 2,
  });
  const ts = Math.floor(Date.now() / 1000);
  const res = await fetch('https://s0d-cdn.eeo.cn/lms/app/category/list', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-APP-ID': 'classin',
      'X-EEO-SIGN': v2Sign(bodyStr, ts),
      'X-EEO-SIGN-VERSION': '1',
      'X-EEO-TS': String(ts),
      'X-EEO-UID': String(uid),
      'X-EEO-TOKEN': token,
      'X-EEO-DEVICE-ID': deviceId,
      'X-EEO-CLIENT-TYPE': '3',
      'X-EEO-CLIENT-VER': '6.0.4.6471',
    },
    body: bodyStr,
  });
  try {
    const j = await res.json();
    return !!j.error_info && Number(j.error_info.errno) === 1;
  } catch {
    return false;
  }
}

async function login() {
  console.log('正在从运行中的 ClassIn 进程提取登录会话（请确保 ClassIn 已登录）…');
  const info = runExtractor();
  if (!info.token || !info.uid) {
    throw new Error('未能从 ClassIn 进程中找到登录 token / uid。请确认 ClassIn 已登录并重新运行。');
  }
  const deviceId = (info.deviceIds || []).find((d) => d.includes('_')) || (info.deviceIds || [])[0] || '';
  let secret = '';
  for (const cand of info.secretCandidates || []) {
    // eslint-disable-next-line no-await-in-loop
    if (await validateSecret(info.uid, info.token, deviceId, cand)) { secret = cand; break; }
  }
  if (!secret && (info.secretCandidates || []).length) {
    secret = info.secretCandidates[0];
    console.warn('警告: 未能验证应用密钥，已使用第一个候选值，接口调用可能失败。');
  }
  const schoolSid = (info.schoolSids || []).find((v) => String(v).length >= 6) || '';
  const courseIds = (info.courseIds || []).filter((v) => /^\d{6,}$/.test(String(v)));
  const validCourseIds = [];
  let courseId = '';
  for (const cid of courseIds) {
    // eslint-disable-next-line no-await-in-loop
    if (await validateCourse({ uid: info.uid, token: info.token, deviceId, schoolSid, courseId: cid })) {
      validCourseIds.push(cid);
      if (!courseId) courseId = cid;
    }
  }
  const session = {
    uid: String(info.uid),
    token: info.token,
    secret,
    deviceId,
    schoolSid,
    courseId,
    schoolSids: schoolSid ? [schoolSid] : [],
    courseIds: validCourseIds.length ? validCourseIds : courseIds,
    clusters: info.clusters || {},
    host: 's0d-cdn.eeo.cn',
    classRole: 1,
    clusterRole: 0,
    identity: 2,
    extractedAt: new Date().toISOString(),
  };
  saveSession(session);
  const mask = (v) => (v ? v.slice(0, 6) + '…' + v.slice(-4) : '(空)');
  console.log('登录会话已保存到 session.json:');
  console.log('  uid       =', session.uid);
  console.log('  token     =', mask(session.token));
  console.log('  secret    =', mask(session.secret));
  console.log('  schoolSid =', session.schoolSid || '(未发现，请手动补充)');
  console.log('  courseId  =', session.courseId || '(未发现，可用 --course-id 指定)');
  if (!session.schoolSid) {
    console.log('\n提示: 可在 ClassIn 打开任意班级/作业后重试 login，或用 --sid 指定学校 SID。');
  }
  return session;
}

module.exports = { SESSION_PATH, loadSession, saveSession, login, runExtractor };
