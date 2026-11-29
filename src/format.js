// 题目解析、答案比对与错题本 JSON 构建。

const TYPE_NAMES = {
  1: '单选题', 2: '多选题', 3: '判断题', 4: '填空题', 5: '简答题',
  6: '连线题', 7: '排序题', 8: '完形填空', 9: '阅读理解', 10: '听力题',
  11: '作文题', 12: '其他',
};

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function htmlToText(html) {
  if (!html) return '';
  return decodeEntities(
    String(html)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  ).replace(/\n{3,}/g, '\n\n').replace(/[ \t]+/g, ' ').trim();
}

function splitTokens(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v).split(/[,，;；\s]+/).map((x) => x.trim()).filter(Boolean);
}

function sameAnswer(a, b) {
  const A = splitTokens(a), B = splitTokens(b);
  if (A.length === 0 && B.length === 0) return true;
  if (A.length !== B.length) return false;
  const sa = [...A].sort(), sb = [...B].sort();
  return sa.every((x, i) => x === sb[i]);
}

function optionKeyById(topicInfo, id) {
  const opts = topicInfo.optionInfo || [];
  const o = opts.find((x) => String(x.optionId) === String(id));
  return o ? o.optionKey : String(id);
}

function answerToText(topicInfo, val) {
  const tokens = splitTokens(val);
  if (!tokens.length) return '';
  const isChoice = (topicInfo.optionInfo || []).length > 0;
  return tokens.map((t) => (isChoice ? optionKeyById(topicInfo, t) : t)).join(',');
}

function isSubjective(type) {
  return [4, 5, 6, 7, 11].includes(Number(type));
}

function judgeStatus(topicType, correctAnswer, myAnswer) {
  const mine = splitTokens(myAnswer);
  if (mine.length === 0) return 'unanswered';
  if (isSubjective(topicType)) {
    // 主观题无标准可自动判定，标记为 answered
    return 'answered';
  }
  return sameAnswer(correctAnswer, myAnswer) ? 'correct' : 'wrong';
}

function buildQuestion(topic, answerRecord, index) {
  const info = topic.topicInfo || {};
  const type = Number(topic.topicType);
  const options = (info.optionInfo || []).map((o) => ({
    key: o.optionKey,
    id: o.optionId,
    text: htmlToText(o.optionValue),
    html: o.optionValue,
  }));
  const correctRaw = info.correctAnswer;
  const myRaw = answerRecord ? answerRecord.answer : '';
  const status = judgeStatus(type, correctRaw, myRaw);
  return {
    index,
    topicId: topic.topicId,
    type,
    typeName: TYPE_NAMES[type] || `题型${type}`,
    stem: htmlToText(info.topicDry),
    stemHtml: info.topicDry || '',
    options,
    answer: splitTokens(correctRaw),
    answerText: answerToText(info, correctRaw),
    analysis: htmlToText(info.parse),
    analysisHtml: info.parse || '',
    myAnswer: splitTokens(myRaw),
    myAnswerText: answerToText(info, myRaw),
    status,
  };
}

function toMinimal(q) {
  return {
    question: q.stem + (q.options.length ? '\n' + q.options.map((o) => `${o.key}. ${o.text}`).join('\n') : ''),
    answer: q.answerText,
    analysis: q.analysis || undefined,
  };
}

function filterQuestions(list, filter) {
  switch (filter) {
    case 'wrong': return list.filter((q) => q.status === 'wrong');
    case 'unanswered': return list.filter((q) => q.status === 'unanswered');
    case 'correct': return list.filter((q) => q.status === 'correct');
    case 'all':
    default: return list;
  }
}

module.exports = {
  TYPE_NAMES, htmlToText, splitTokens, sameAnswer, buildQuestion, filterQuestions, toMinimal,
};
