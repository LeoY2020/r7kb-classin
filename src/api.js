// ClassIn (eeo.cn) HTTP 客户端。逆向自 Windows 客户端 6.0.4.6471。
//
// v2 API (/lms/app/...):
//   X-EEO-SIGN = md5( 请求体字符串在 (时间戳秒 % 10) 位置插入时间戳 )
//   并携带 X-EEO-TOKEN / X-EEO-UID / X-EEO-TS 等头。
//
// legacy API (/api/exam.api.php?action=...):
//   表单参数按 key 排序拼接 + "&key=classin"，取 md5 作为 sign；
//   身份由参数 SID(学校) + UID(用户) 提供，无需 token。
const crypto = require('crypto');

const md5 = (s) => crypto.createHash('md5').update(String(s), 'utf8').digest('hex');

function v2Sign(bodyStr, ts) {
  const t = String(bodyStr);
  const o = String(ts);
  const i = Number(ts) % 10;
  return md5(t.length <= i ? t + o : t.slice(0, i) + o + t.slice(i));
}

const CLIENT_VER = '6.0.4.6471';
const DEVICE_MAP = 'source=1,version=6.0.4.6471,brand=13th%20Gen%20Intel%28R%29%20Core%28TM%29%20i7-13700H,model=LENOVO,release=Windows%2011%20%2826H2%29';

class Session {
  constructor(cfg) {
    this.uid = String(cfg.uid);
    this.token = cfg.token;
    this.secret = cfg.secret || '';
    this.deviceId = cfg.deviceId || '00000000-0000-0000-0000-000000000000_00:00:00:00:00:00';
    this.schoolSid = cfg.schoolSid ? String(cfg.schoolSid) : '';
    this.courseId = cfg.courseId ? String(cfg.courseId) : '';
    this.host = cfg.host || 's0d-cdn.eeo.cn';
    this.classRole = cfg.classRole == null ? 1 : Number(cfg.classRole);
    this.clusterRole = cfg.clusterRole == null ? 0 : Number(cfg.clusterRole);
    this.identity = cfg.identity == null ? 2 : Number(cfg.identity);
  }

  requireSid() {
    if (!this.schoolSid) throw new Error('缺少 schoolSid（学校 SID），请在 session.json 中补充');
  }
}

class ClassInApi {
  constructor(session) {
    this.s = session;
  }

  baseBody(extra = {}) {
    this.s.requireSid();
    return {
      SID: Number(this.s.schoolSid),
      login_uid: Number(this.s.uid),
      classRole: this.s.classRole,
      clusterRole: this.s.clusterRole,
      identity: this.s.identity,
      ...extra,
    };
  }

  async v2(path, body, hostOverride) {
    const bodyStr = JSON.stringify(body);
    const ts = Math.floor(Date.now() / 1000);
    const headers = {
      'Content-Type': 'application/json',
      'EEO-Cache-Control': 'no-cache',
      'User-Agent': `Windows/11 (26H2) ClassIn/${CLIENT_VER} QNAM/5.15.1`,
      'X-APP-ID': 'classin',
      'X-EEO-CLIENT-BRAND': '13th%20Gen%20Intel%28R%29%20Core%28TM%29%20i7-13700H',
      'X-EEO-CLIENT-FLAG': this.s.deviceId,
      'X-EEO-CLIENT-LANGUAGE': 'zh-CN',
      'X-EEO-CLIENT-MODEL': 'LENOVO',
      'X-EEO-CLIENT-OS-FLAG': '3',
      'X-EEO-CLIENT-TYPE': '3',
      'X-EEO-CLIENT-VER': CLIENT_VER,
      'X-EEO-DEVICE-ID': this.s.deviceId,
      'X-EEO-DEVICE-MAP': DEVICE_MAP,
      'X-EEO-SIGN': v2Sign(bodyStr, ts),
      'X-EEO-SIGN-VERSION': '1',
      'X-EEO-TOKEN': this.s.token,
      'X-EEO-TS': String(ts),
      'X-EEO-UID': this.s.uid,
    };
    const res = await fetch(`https://${hostOverride || this.s.host}${path}`, { method: 'POST', headers, body: bodyStr });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    if (json.error_info && json.error_info.errno !== 1) {
      const e = json.error_info;
      throw new Error(`ClassIn API ${path} 失败: ${e.errno} ${e.error}`);
    }
    return json.data;
  }

  // 当前账号加入的全部课程/班级（无需 courseId）
  async listMyCourses(page = 1, pageSize = 200) {
    return this.v2('/course/app/member/course_list', { page, pageSize }, 'dynamic.eeo.cn');
  }

  async legacy(action, params) {
    const ts = Math.floor(Date.now() / 1000);
    const base = {
      SID: String(this.s.schoolSid),
      UID: String(this.s.uid),
      timeStamp: String(ts),
      ...params,
    };
    const sorted = Object.keys(base).sort().map((k) => `${k}=${base[k]}`).join('&');
    base.sign = md5(`${sorted}&key=classin`);
    const body = new URLSearchParams(base).toString();
    const res = await fetch(`https://${this.s.host}/api/exam.api.php?action=${encodeURIComponent(action)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': `ClassIn/${CLIENT_VER}`,
        'EEO-Cache-Control': 'no-cache',
      },
      body,
    });
    const text = await res.text();
    if (!text.trim()) return null;
    const json = JSON.parse(text);
    if (json.error_info && json.error_info.errno !== 1) {
      const e = json.error_info;
      throw new Error(`ClassIn legacy API ${action} 失败: ${e.errno} ${e.error}`);
    }
    return json.data;
  }

  // ---- 业务封装 ----
  listCategories(courseId) {
    return this.v2('/lms/app/category/list', this.baseBody({ courseId: Number(courseId) }));
  }

  // 课程详情：返回 courseName / schoolName / teachers 等（真实接口）
  getCourseByNo(courseId) {
    return this.v2('/course/app/course/detail/by-no', {
      userId: Number(this.s.uid),
      cno: String(courseId),
    });
  }

  listStudentUnits(courseId, categoryId) {
    return this.v2('/lms/app/course/studentUnitList', this.baseBody({
      courseId: Number(courseId), categoryId: Number(categoryId),
    }));
  }

  listStudentActivities(courseId, categoryId, unitIds) {
    return this.v2('/lms/app/course/studentUnitActivityList', this.baseBody({
      courseId: Number(courseId), categoryId: Number(categoryId), unitIds: unitIds.map(Number),
    }));
  }

  getHomework(courseId, activityId) {
    return this.v2('/lms/app/activity/homework/get', this.baseBody({
      courseId: Number(courseId), activityId: Number(activityId),
    }));
  }

  getStudentAnswers(examId) {
    return this.legacy('getExamineeAnswer', {
      examId: String(examId),
      studentIds: JSON.stringify([Number(this.s.uid)]),
    });
  }

  getTopics(topicIds) {
    return this.legacy('getTopicsInfo', { topicIds: JSON.stringify(topicIds.map(Number)) });
  }
}

module.exports = { Session, ClassInApi, v2Sign, md5 };
