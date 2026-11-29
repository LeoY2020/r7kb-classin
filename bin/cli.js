#!/usr/bin/env node
// ClassIn 错题本导出工具 CLI。
// 用法: node bin/cli.js <command> [options]
const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');
const { stdin, stdout } = require('process');
const { Session, ClassInApi } = require('../src/api');
const { loadSession, login } = require('../src/session');
const { loadQuestions, finalize, selectQuestions, buildExport } = require('../src/export');

const ROOT = path.join(__dirname, '..');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function makeApi(overrides = {}) {
  const raw = loadSession();
  const cfg = { ...raw, ...overrides };
  return new ClassInApi(new Session(cfg));
}

const mask = (v) => (v ? String(v).slice(0, 6) + '…' + String(v).slice(-4) : '(空)');

function fmtTime(ts) {
  if (!ts) return '-';
  const d = new Date(Number(ts) * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 收集候选课程 ID
function candidateCourseIds(args, session) {
  const ids = [];
  const push = (v) => {
    if (v && !ids.includes(String(v))) ids.push(String(v));
  };
  push(args['course-id']);
  push(session.courseId);
  for (const id of session.courseIds || []) push(id);
  return ids;
}

async function cmdLogin() {
  await login();
}

async function cmdSession() {
  const s = loadSession();
  console.log('当前会话:');
  console.log('  uid       =', s.uid);
  console.log('  token     =', mask(s.token));
  console.log('  schoolSid =', s.schoolSid || '(空)');
  console.log('  courseId  =', s.courseId || '(空)');
  console.log('  courseIds =', (s.courseIds || []).join(', ') || '(空)');
  console.log('  deviceId  =', s.deviceId);
  console.log('  host      =', s.host);
  console.log('  提取时间  =', s.extractedAt || '-');
}

// 校验并列出可用班级（课程）
async function cmdClasses(args) {
  const session = loadSession();
  const ids = candidateCourseIds(args, session);
  if (!ids.length) {
    console.log('未在会话中找到课程 ID。请用 --course-id 指定（可在 ClassIn 打开目标班级后重新 login）。');
    return;
  }
  for (const id of ids) {
    const api = makeApi({ courseId: id, schoolSid: args.sid || session.schoolSid });
    try {
      const cats = await api.listCategories(id);
      const list = (cats && cats.list) || [];
      console.log(`课程 ${id} 可用，分类:`);
      for (const c of list) console.log(`  - categoryId=${c.categoryId}  ${c.name}`);
    } catch (e) {
      console.log(`课程 ${id} 不可用: ${e.message}`);
    }
  }
}

// 列出班级下的测验型作业
async function cmdHomework(args) {
  const session = loadSession();
  const courseId = args['course-id'] || session.courseId;
  if (!courseId) throw new Error('缺少课程 ID，请用 --course-id 指定');
  const api = makeApi({ courseId, schoolSid: args.sid || session.schoolSid });
  const cats = await api.listCategories(courseId);
  let categories = (cats && cats.list) || [];
  if (args['category-id']) {
    categories = categories.filter((c) => String(c.categoryId) === String(args['category-id']));
  }
  for (const cat of categories) {
    const unitsRes = await api.listStudentUnits(courseId, cat.categoryId);
    const units = (unitsRes && unitsRes.list) || unitsRes || [];
    const unitIds = units.map((u) => u.unitId).filter(Boolean);
    if (!unitIds.length) continue;
    const actRes = await api.listStudentActivities(courseId, cat.categoryId, unitIds);
    const unitList = (actRes && actRes.list) || actRes || [];
    const rows = [];
    for (const u of unitList) {
      for (const a of u.activities || []) {
        if (Number(a.type) === 3) rows.push({ unitName: u.unitName || '', ...a });
      }
    }
    if (!rows.length) continue;
    console.log(`\n[分类 ${cat.categoryId}] ${cat.name}`);
    console.log('  activityId   bizId     状态  截止时间              名称');
    for (const a of rows) {
      const st = a.status ? (a.status.stStatus != null ? a.status.stStatus : a.status.status) : '-';
      console.log(`  ${String(a.activityId).padEnd(12)} ${String(a.bizId).padEnd(9)} ${String(st).padEnd(5)} ${fmtTime(a.endTime)}  ${a.name}`);
    }
  }
}

async function exportOne({ api, courseId, activityId, filter, select, simple }) {
  const homework = await api.getHomework(courseId, activityId);
  if (!homework) throw new Error(`未获取到作业 ${activityId}`);
  const questions = await loadQuestions(api, homework);
  const meta = {
    courseId: Number(courseId),
    activityId: Number(homework.id || activityId),
    activityName: homework.name,
    examId: Number(homework.bizId),
    teacherUid: homework.teacherUid,
    endTime: homework.endTime,
    filter: filter || 'all',
    exportedAt: new Date().toISOString(),
    totalTopics: questions.length,
  };
  return { homework, questions, result: finalize({ meta, questions, filter, select, simple }) };
}

function writeJson(file, obj) {
  const text = JSON.stringify(obj, null, 2);
  if (file) {
    fs.writeFileSync(file, text, 'utf8');
    console.log(`已写入 ${file} （${obj.count} 道题）`);
  } else {
    console.log(text);
  }
}

async function cmdExport(args) {
  const session = loadSession();
  const courseId = args['course-id'] || session.courseId;
  const activityId = args['activity-id'];
  if (!courseId) throw new Error('缺少课程 ID，请用 --course-id 指定');
  if (!activityId) throw new Error('缺少作业 ID，请用 --activity-id 指定');
  const api = makeApi({ courseId, schoolSid: args.sid || session.schoolSid });
  const { result } = await exportOne({
    api,
    courseId,
    activityId,
    filter: args.filter || 'all',
    select: args.select,
    simple: !!args.simple,
  });
  writeJson(args.out || args.o, result);
}

async function ask(rl, q, dflt) {
  const hint = dflt ? ` [${dflt}]` : '';
  const v = (await rl.question(`${q}${hint}: `)).trim();
  return v || dflt || '';
}

async function cmdInteractive() {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const session = loadSession();
    const ids = candidateCourseIds({}, session);
    // 逐个校验候选课程，只保留可用项
    const valid = [];
    for (const id of ids) {
      const probe = makeApi({ courseId: id, schoolSid: session.schoolSid });
      try {
        // eslint-disable-next-line no-await-in-loop
        const c = await probe.listCategories(id);
        valid.push({ id, categories: (c && c.list) || [] });
      } catch { /* 跳过不可用课程 */ }
    }
    if (!valid.length) throw new Error('没有可用课程，请用 --course-id 指定（或打开目标班级后重新 login）');

    // 选择课程
    let choice;
    if (valid.length === 1) {
      choice = valid[0];
      console.log(`使用课程 ${choice.id}`);
    } else {
      console.log('可用课程:');
      valid.forEach((v, i) => console.log(`  ${i + 1}) ${v.id}`));
      const pick = Number(await ask(rl, '选择课程编号', '1'));
      choice = valid[Math.max(0, Math.min(valid.length - 1, pick - 1))];
    }
    const courseId = choice.id;
    const api = makeApi({ courseId, schoolSid: session.schoolSid });

    // 选择分类
    const categories = choice.categories;
    if (!categories.length) throw new Error('该课程没有可用分类');
    let cat;
    if (categories.length === 1) {
      cat = categories[0];
      console.log(`使用分类 ${cat.name}`);
    } else {
      console.log('分类:');
      categories.forEach((c, i) => console.log(`  ${i + 1}) ${c.name} (${c.categoryId})`));
      const idx = Number(await ask(rl, '选择分类编号', '1'));
      cat = categories[Math.max(0, Math.min(categories.length - 1, idx - 1))];
    }

    // 列出测验作业
    const unitsRes = await api.listStudentUnits(courseId, cat.categoryId);
    const units = (unitsRes && unitsRes.list) || unitsRes || [];
    const unitIds = units.map((u) => u.unitId).filter(Boolean);
    const actRes = await api.listStudentActivities(courseId, cat.categoryId, unitIds);
    const unitList = (actRes && actRes.list) || actRes || [];
    const rows = [];
    for (const u of unitList) for (const a of u.activities || []) if (Number(a.type) === 3) rows.push(a);
    if (!rows.length) throw new Error('该分类下没有测验型作业');
    console.log('\n测验作业:');
    rows.forEach((a, i) => console.log(`  ${i + 1}) ${a.name}  (activityId=${a.activityId}, ${fmtTime(a.endTime)})`));
    const pick = Number(await ask(rl, '选择作业编号', '1'));
    const hw = rows[Math.max(0, Math.min(rows.length - 1, pick - 1))];
    const activityId = hw.activityId;

    // 筛选与选题
    const filter = await ask(rl, '做题情况筛选 (all/wrong/unanswered/correct)', 'wrong');
    const simple = (await ask(rl, '是否输出精简格式? (y/n)', 'n')).toLowerCase() === 'y';

    const { homework, questions, result } = await exportOne({ api, courseId, activityId, filter, simple });
    console.log(`\n作业《${homework.name}》共 ${questions.length} 题，筛选后 ${result.count} 题。`);
    result.questions.forEach((q) => console.log(`  ${q.index}. [${q.typeName || ''}] ${String(q.stem).slice(0, 40).replace(/\n/g, ' ')}`));
    const select = await ask(rl, '选择题号（如 1,3,5-8，留空=全部）', '');
    const picked = selectQuestions(result.questions, select);
    const final = buildExport({ meta: { ...result.source, select: select || 'all' }, questions: picked, simple });
    const out = await ask(rl, '输出文件名', 'out.json');
    writeJson(path.isAbsolute(out) ? out : path.join(ROOT, out), final);
  } finally {
    rl.close();
  }
}

function usage() {
  console.log(`ClassIn 错题本导出工具

命令:
  login                                   从运行中的 ClassIn 提取登录会话
  session                                 查看当前会话
  classes [--course-id ID]                校验并列出可用班级(课程)与分类
  homework --course-id ID [--category-id] 列出班级内的测验作业
  export --course-id ID --activity-id ID [--filter wrong|unanswered|correct|all]
         [--select 1,3,5-8] [--simple] [--out out.json]
                                          导出作业并生成错题本 JSON
  interactive                             交互式选择班级/作业/筛选/题目并导出

选项:
  --sid SID      覆盖学校 SID（默认取自会话）
  --course-id    课程(班级) ID
  --activity-id  作业活动 ID
  --filter       做题情况筛选，默认 all
  --select       题目序号，支持逗号与范围
  --simple       输出精简字段 {question, answer, analysis}
  --out/-o       输出文件，缺省打印到标准输出
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  try {
    switch (cmd) {
      case 'login': return await cmdLogin();
      case 'session': return await cmdSession();
      case 'classes': return await cmdClasses(args);
      case 'homework': return await cmdHomework(args);
      case 'export': return await cmdExport(args);
      case 'interactive': return await cmdInteractive();
      case 'help': case undefined: return usage();
      default:
        console.error(`未知命令: ${cmd}\n`);
        usage();
        process.exitCode = 1;
    }
  } catch (e) {
    console.error('错误:', e.message);
    process.exitCode = 1;
  }
}

main();
