// 导出编排：作业 -> 题目列表 -> 学生作答 -> 错题本 JSON。
const { buildQuestion, filterQuestions, toMinimal } = require('./format');

// 从 homework/get 的 paperInfo 中解析题目 ID（按 paper 顺序去重）。
function parsePaperTopicIds(homework) {
  const ids = [];
  const seen = new Set();
  let paper = homework && homework.paperInfo;
  if (typeof paper === 'string') {
    try { paper = JSON.parse(paper); } catch { paper = null; }
  }
  const papers = (paper && paper.paper) || [];
  for (const p of papers) {
    for (const t of p.topicInfos || []) {
      const id = Number(t.topicId);
      if (id && !seen.has(id)) { seen.add(id); ids.push(id); }
    }
  }
  return ids;
}

// 获取某个作业的题目与作答并构建题目对象数组。
async function loadQuestions(api, homework) {
  const topicIds = parsePaperTopicIds(homework);
  if (!topicIds.length) throw new Error('该作业未包含可解析的题目（paperInfo 为空）');
  const topics = await api.getTopics(topicIds);
  const list = Array.isArray(topics) ? topics : [];
  let answers = [];
  try {
    const ans = await api.getStudentAnswers(homework.bizId);
    const student = ans && ans.students && ans.students[0];
    answers = (student && student.answerInfo) || [];
  } catch (e) {
    console.warn('警告: 获取作答记录失败，将全部标记为未作答：', e.message);
  }
  const answerMap = new Map(answers.map((a) => [Number(a.topicId), a]));
  return list.map((topic, i) => buildQuestion(topic, answerMap.get(Number(topic.topicId)), i + 1));
}

// 解析题目序号选择，如 "1,3,5-8" -> Set
function parseSelection(sel) {
  const out = new Set();
  if (!sel) return out;
  for (const part of String(sel).split(/[,，\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
      for (let i = a; i <= b; i++) out.add(i);
    } else if (/^\d+$/.test(part)) {
      out.add(Number(part));
    }
  }
  return out;
}

function selectQuestions(list, selection) {
  const set = parseSelection(selection);
  if (!set.size) return list;
  return list.filter((q) => set.has(q.index) || set.has(Number(q.topicId)));
}

// 构建最终错题本 JSON。
function buildExport({ meta, questions, simple }) {
  if (simple) {
    return {
      source: meta,
      count: questions.length,
      questions: questions.map(toMinimal),
    };
  }
  return {
    source: meta,
    count: questions.length,
    questions: questions.map((q) => ({
      index: q.index,
      topicId: q.topicId,
      type: q.type,
      typeName: q.typeName,
      stem: q.stem,
      options: q.options.map((o) => ({ key: o.key, text: o.text })),
      answer: q.answerText,
      answerKeys: q.answer,
      analysis: q.analysis || '',
      myAnswer: q.myAnswerText,
      status: q.status,
    })),
  };
}

// 汇总：过滤 + 选择 + 格式化
function finalize({ meta, questions, filter = 'all', select, simple }) {
  const filtered = filterQuestions(questions, filter);
  const selected = selectQuestions(filtered, select);
  return buildExport({ meta, questions: selected, simple });
}

module.exports = {
  parsePaperTopicIds, loadQuestions, parseSelection, selectQuestions, buildExport, finalize,
};
