import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import {
  Aurora, SpotlightCard, AnimatedNumber, TextType, AnimatedContent,
} from './components/ReactBits';

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'wrong', label: '错题' },
  { id: 'unanswered', label: '未作答' },
  { id: 'correct', label: '正确' },
];

const STEPS = [
  { id: 'classes', label: '选择班级', hint: '从课程列表进入' },
  { id: 'homework', label: '选择作业', hint: '测验型作业' },
  { id: 'questions', label: '挑选题目', hint: '按做题情况筛选' },
  { id: 'export', label: '导出 JSON', hint: '生成错题本' },
];

const STATUS_TEXT = { wrong: '错题', correct: '正确', unanswered: '未作答', answered: '已作答' };

function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts) * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function download(filename, text) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------------- 登录 ---------------- */
const QR_TEXT = {
  loading: '正在获取登录二维码…',
  waiting: '打开 ClassIn App 扫描二维码',
  scanned: '已扫码，请在手机上确认',
  expired: '二维码已失效，请刷新',
  error: '二维码获取失败',
};

// 手机号密码登录需要先完成 ClassIn 的腾讯验证码
const TENCENT_CAPTCHA_APPID = '2089622513';
let captchaScriptPromise = null;

function loadCaptchaScript() {
  if (window.TencentCaptcha) return Promise.resolve();
  if (!captchaScriptPromise) {
    captchaScriptPromise = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = 'https://turing.captcha.qcloud.com/TJCaptcha.js';
      el.onload = () => resolve();
      el.onerror = () => {
        captchaScriptPromise = null;
        el.remove();
        reject(new Error('安全验证组件加载失败'));
      };
      document.head.appendChild(el);
    });
  }
  return captchaScriptPromise;
}

async function runPhoneCaptcha() {
  await loadCaptchaScript();
  return new Promise((resolve, reject) => {
    try {
      const cap = new window.TencentCaptcha(TENCENT_CAPTCHA_APPID, (res) => {
        if (res && res.ret === 0) resolve({ ticket: res.ticket, randstr: res.randstr });
        else reject(new Error('安全验证未完成'));
      }, {});
      cap.show();
    } catch {
      reject(new Error('安全验证初始化失败'));
    }
  });
}

function LoginView({ status, onPassword, onLocal, onQrDone, loading, error }) {
  const [tab, setTab] = useState('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phoneNotice, setPhoneNotice] = useState('');
  const [qr, setQr] = useState(null);
  const [qrState, setQrState] = useState('loading');
  const [qrError, setQrError] = useState('');

  const loadQr = async () => {
    setQr(null);
    setQrState('loading');
    setQrError('');
    try {
      const q = await api.qrStart();
      setQr(q);
      setQrState('waiting');
    } catch (e) {
      setQrState('error');
      setQrError(e.message);
    }
  };

  useEffect(() => {
    if (tab !== 'qr') return undefined;
    loadQr();
    return undefined;
  }, [tab]);

  useEffect(() => {
    if (tab !== 'qr' || !qr?.uuid) return undefined;
    let stop = false;
    let fails = 0;
    const timer = setInterval(async () => {
      try {
        const d = await api.qrPoll(qr.uuid);
        if (stop) return;
        fails = 0;
        if (d.done) {
          stop = true;
          clearInterval(timer);
          onQrDone(d);
          return;
        }
        setQrState(d.status === 2 ? 'scanned' : 'waiting');
      } catch (e) {
        if (stop) return;
        fails += 1;
        // 偶发网络/状态抖动先继续轮询，连续失败才判定失效
        if (fails < 3) {
          setQrError(e.message);
          return;
        }
        stop = true;
        clearInterval(timer);
        setQrState('expired');
        setQrError(e.message);
      }
    }, 2000);
    return () => { stop = true; clearInterval(timer); };
  }, [tab, qr?.uuid]);

  const submit = async (e) => {
    e.preventDefault();
    const value = email.trim();
    if (!value) {
      setPhoneNotice('请输入账号');
      return;
    }
    // 手机号：跳转 ClassIn 官方登录页，成功后带 jwt 回跳（验证码在用户本地完成）
    if (!value.includes('@') && /^\+?\d[\d\s-]{5,}$/.test(value)) {
      const redirect = `${window.location.origin}/`;
      setPhoneNotice('正在跳转 ClassIn 官方登录页，请完成验证…');
      window.location.href = `https://accounts.eeo.cn/?redirecturl=${encodeURIComponent(redirect)}`;
      return;
    }
    if (!password) {
      setPhoneNotice('请输入密码');
      return;
    }
    setPhoneNotice('');
    onPassword({ account: value, password });
  };

  return (
    <div className="login">
      <section className="login__stage">
        <Aurora />
        <div className="login__stage-inner">
          <div className="brandmark">
            <span className="brandmark__seal">错</span>
            <span className="brandmark__name">错题本工坊</span>
          </div>
          <h1 className="login__title">
            <TextType text="把错题，整理成结构。" speed={60} />
            <br />
            <span className="login__title-soft">ClassIn 作业 → 错题本 JSON</span>
          </h1>
          <p className="login__lede">
            登录后选择班级与作业，按做题情况筛选题目，一键生成可直接导入错题本的 JSON。
            题干、选项、答案与解析都会自动整理好。
          </p>
          <div className="login__stats">
            <div><AnimatedNumber value={50} /><span>题 / 作业</span></div>
            <div><AnimatedNumber value={4} /><span>种筛选</span></div>
            <div><AnimatedNumber value={1} /><span>次导出</span></div>
          </div>
          <div className="login__note">
            <span className="dot" /> 请求直达 ClassIn 服务器，不经第三方
          </div>
        </div>
      </section>

      <section className="login__panel">
        <div className="login-card">
          <div className="login-card__head">
            <h2>登录 ClassIn</h2>
            <p>使用 ClassIn 账号密码，或扫码登录</p>
          </div>

          <div className="seg">
            <button className={tab === 'password' ? 'is-active' : ''} onClick={() => setTab('password')}>账号密码</button>
            <button className={tab === 'qr' ? 'is-active' : ''} onClick={() => setTab('qr')}>扫码登录</button>
            <span className={`seg__thumb ${tab === 'qr' ? 'is-right' : ''}`} />
          </div>

          {tab === 'password' ? (
            <form className="login-form" onSubmit={submit}>
              <label>
                <span>手机号 / 邮箱</span>
                <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="手机号或邮箱" autoComplete="username" />
              </label>
              <label>
                <span>密码</span>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="请输入密码" autoComplete="current-password" />
              </label>
              <div className="login-form__row">
                <label className="check"><input type="checkbox" defaultChecked /> 记住本机</label>
                <span className="link-muted">邮箱直接登录；手机号需完成安全验证</span>
              </div>
              {phoneNotice ? <p className="qr-sub">{phoneNotice}</p> : null}
              <button className="btn btn--primary btn--block" disabled={!!loading}>
                {loading === 'password' ? '正在登录…' : '登录'}
              </button>
            </form>
          ) : (
            <div className="qr-panel">
              <div className="qr-frame">
                {qr?.qr ? (
                  <img className="rb-qr" src={qr.qr} alt="ClassIn 登录二维码" width={196} height={196} />
                ) : (
                  <div className="qr-placeholder">{qrState === 'loading' ? '加载中…' : '—'}</div>
                )}
                {qrState === 'waiting' || qrState === 'scanned' ? <span className="qr-scanline" /> : null}
              </div>
              <p className="qr-hint">{phoneNotice || QR_TEXT[qrState] || '等待扫码'}</p>
              {qrState === 'expired' || qrState === 'error' ? (
                <button className="btn btn--ghost btn--block" onClick={loadQr}>刷新二维码</button>
              ) : null}
              {qrError ? <p className="qr-sub">{qrError}</p> : null}
              <p className="qr-sub">二维码由 ClassIn 服务端实时生成</p>
            </div>
          )}

          {error ? <div className="alert alert--error">{error}</div> : null}

          <div className="login-card__foot">
            {status?.localSessionSupported ? (
              <>
                <p>也可以直接读取本机已登录的 ClassIn 客户端会话。</p>
                <button className="btn btn--ghost" onClick={onLocal} disabled={!!loading}>
                  {loading === 'local' ? '正在读取本机进程…' : '读取本机 ClassIn 会话'}
                </button>
                {status?.hasLocalSession ? <span className="chip chip--ok">检测到已保存会话</span> : null}
              </>
            ) : (
              <p className="link-muted">云端运行时不支持读取本机会话，请在本机运行服务后使用。</p>
            )}
          </div>
        </div>
        <p className="login__legal">登录请求直接发送至 ClassIn 服务器</p>
      </section>
    </div>
  );
}

/* ---------------- 侧栏 ---------------- */
function Sidebar({ step, status, cls, hw, onGo, onLogout }) {
  const idx = STEPS.findIndex((s) => s.id === step);
  const reachable = {
    classes: true,
    homework: !!cls,
    questions: !!hw,
    export: !!hw,
  };
  return (
    <aside className="side">
      <div className="side__brand">
        <span className="brandmark__seal">错</span>
        <div>
          <strong>错题本工坊</strong>
          <small>ClassIn Exporter</small>
        </div>
      </div>

      <nav className="stepper">
        {STEPS.map((s, i) => {
          const state = i < idx ? 'done' : i === idx ? 'active' : 'todo';
          return (
            <button
              key={s.id}
              className={`stepper__item is-${state}`}
              disabled={!reachable[s.id]}
              onClick={() => onGo(s.id)}
            >
              <span className="stepper__num">{state === 'done' ? '✓' : String(i + 1).padStart(2, '0')}</span>
              <span className="stepper__body">
                <strong>{s.label}</strong>
                <small>{s.hint}</small>
              </span>
            </button>
          );
        })}
      </nav>

      <div className="side__meta">
        <div className="side__meta-row">
          <span>登录方式</span>
          <strong>{status?.loginMethod === 'qr' ? '扫码登录' : status?.loginMethod === 'password' ? '账号密码' : status?.loginMethod === 'local' ? '本机会话' : '—'}</strong>
        </div>
        <div className="side__meta-row">
          <span>用户 UID</span>
          <strong>{status?.session?.uid || '—'}</strong>
        </div>
        <div className="side__meta-row">
          <span>当前班级</span>
          <strong>{cls ? cls.name : '—'}</strong>
        </div>
        <div className="side__meta-row">
          <span>当前作业</span>
          <strong className="ellipsis">{hw ? hw.name : '—'}</strong>
        </div>
      </div>

      <button className="btn btn--ghost side__logout" onClick={onLogout}>退出登录</button>
    </aside>
  );
}

/* ---------------- 班级 ---------------- */
function StepClasses({ classes, onPick, loading }) {
  return (
    <div className="panel">
      <header className="panel__head">
        <div>
          <p className="eyebrow">STEP 01 · CLASS</p>
          <h2>选择班级</h2>
        </div>
        <div>
          <p className="panel__desc">检测到 {classes.length} 个可用班级，选择后进入作业列表。</p>
        </div>
      </header>

      <div className="grid grid--classes">
        {classes.map((c, i) => (
          <AnimatedContent key={c.courseId} delay={i * 60}>
            <SpotlightCard
              className="class-card"
              role="button"
              tabIndex={0}
              onClick={() => !loading && onPick(c)}
              onKeyDown={(e) => e.key === 'Enter' && onPick(c)}
            >
              <div className="class-card__top">
                <span className="tag">{c.categories?.length || 0} 个分类</span>
                <span className="class-card__arrow">→</span>
              </div>
              <h3>{c.name}</h3>
              <p>{c.subtitle || '班级课程'}</p>
              <div className="class-card__foot">
                <code>courseId {c.courseId}</code>
                <span>{loading === c.courseId ? '载入作业…' : (c.teachers && c.teachers.length ? c.teachers.join(' / ') : '查看作业')}</span>
              </div>
            </SpotlightCard>
          </AnimatedContent>
        ))}
      </div>
    </div>
  );
}

/* ---------------- 作业 ---------------- */
function StepHomework({ cls, data, onPick, onBack, loading }) {
  const list = data?.homeworks || [];
  return (
    <div className="panel">
      <header className="panel__head">
        <div>
          <p className="eyebrow">STEP 02 · HOMEWORK</p>
          <h2>{cls.name} · 作业</h2>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={onBack}>← 返回班级</button>
      </header>

      {list.length === 0 ? (
        <div className="empty">该班级下没有测验型作业。</div>
      ) : (
        <div className="hw-list">
          {list.map((h, i) => (
            <AnimatedContent key={h.activityId} delay={i * 50}>
              <SpotlightCard
                className="hw-row"
                role="button"
                tabIndex={0}
                onClick={() => !loading && onPick(h)}
                onKeyDown={(e) => e.key === 'Enter' && onPick(h)}
              >
                <span className="hw-row__index">{String(i + 1).padStart(2, '0')}</span>
                <div className="hw-row__main">
                  <h3>{h.name}</h3>
                  <div className="hw-row__meta">
                    <span>{h.categoryName || '测验'}</span>
                    <span>截止 {fmtDate(h.endTime)}</span>
                    {h.total ? <span>提交 {h.submitted}/{h.total}</span> : null}
                  </div>
                </div>
                <span className="hw-row__cta">{loading === h.activityId ? '读取中…' : '查看题目'}</span>
              </SpotlightCard>
            </AnimatedContent>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- 题目 ---------------- */
function QuestionCard({ q, checked, onToggle }) {
  const answerSet = useMemo(() => new Set(String(q.answer || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean)), [q.answer]);
  const mineSet = useMemo(() => new Set(String(q.myAnswer || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean)), [q.myAnswer]);
  const [open, setOpen] = useState(false);

  return (
    <article className={`qcard is-${q.status} ${checked ? 'is-checked' : ''}`}>
      <div className="qcard__rail">
        <label className="qcheck">
          <input type="checkbox" checked={checked} onChange={onToggle} />
          <span />
        </label>
        <span className="qcard__index">{String(q.index).padStart(2, '0')}</span>
      </div>

      <div className="qcard__body">
        <div className="qcard__top">
          <span className="tag">{q.typeName}</span>
          <span className={`status status--${q.status}`}>{STATUS_TEXT[q.status] || q.status}</span>
        </div>

        <p className="qcard__stem">{q.stem}</p>

        {q.options?.length ? (
          <ul className="options">
            {q.options.map((o) => {
              const right = answerSet.has(o.key);
              const mine = mineSet.has(o.key);
              return (
                <li key={o.key} className={`${right ? 'is-right' : ''} ${mine ? 'is-mine' : ''}`}>
                  <span className="options__key">{o.key}</span>
                  <span className="options__text">{o.text}</span>
                  {right ? <em>答案</em> : null}
                  {mine && !right ? <em className="is-mine">我的</em> : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        <div className="qcard__answer">
          <span>正确答案 <strong>{q.answer || '—'}</strong></span>
          <span>我的作答 <strong>{q.myAnswer || '未作答'}</strong></span>
          {q.analysis ? (
            <button className="link-btn" onClick={() => setOpen((v) => !v)}>{open ? '收起解析' : '查看解析'}</button>
          ) : null}
        </div>

        {open && q.analysis ? <div className="analysis">{q.analysis}</div> : null}
      </div>
    </article>
  );
}

function StepQuestions({
  hw, questions, filter, onFilter, selected, onToggle, onAll, onNone, onGenerate, onBack, loading,
}) {
  const counts = useMemo(() => {
    const c = { wrong: 0, correct: 0, unanswered: 0 };
    questions.forEach((q) => { c[q.status] = (c[q.status] || 0) + 1; });
    return c;
  }, [questions]);

  return (
    <div className="panel">
      <header className="panel__head panel__head--sticky">
        <div>
          <p className="eyebrow">STEP 03 · QUESTIONS</p>
          <h2>{hw.name}</h2>
          <div className="metric-row">
            <span><b>{questions.length}</b> 题符合筛选</span>
            <span><b>{selected.size}</b> 题已选</span>
            <span className="metric-row__wrong"><b>{counts.wrong || 0}</b> 错题</span>
          </div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={onBack}>← 返回作业</button>
      </header>

      <div className="toolbar">
        <div className="chips">
          {FILTERS.map((f) => (
            <button key={f.id} className={`chip-btn ${filter === f.id ? 'is-active' : ''}`} onClick={() => onFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="toolbar__actions">
          <button className="link-btn" onClick={onAll}>全选</button>
          <button className="link-btn" onClick={onNone}>清空</button>
        </div>
      </div>

      {questions.length === 0 ? (
        <div className="empty">没有符合「{FILTERS.find((f) => f.id === filter)?.label}」的题目，换个筛选试试。</div>
      ) : (
        <div className="qlist">
          {questions.map((q, i) => (
            <AnimatedContent key={q.topicId} delay={Math.min(i, 8) * 35}>
              <QuestionCard q={q} checked={selected.has(q.index)} onToggle={() => onToggle(q.index)} />
            </AnimatedContent>
          ))}
        </div>
      )}

      <div className="actionbar">
        <span>已选 {selected.size} 题</span>
        <button className="btn btn--primary" disabled={!selected.size || !!loading} onClick={onGenerate}>
          {loading ? '正在生成…' : `生成错题本 JSON（${selected.size}）`}
        </button>
      </div>
    </div>
  );
}

/* ---------------- 导出 ---------------- */
function StepExport({ data, hw, onBack, onCopy, copied }) {
  const json = useMemo(() => JSON.stringify(data, null, 2), [data]);
  return (
    <div className="panel">
      <header className="panel__head">
        <div>
          <p className="eyebrow">STEP 04 · EXPORT</p>
          <h2>错题本 JSON 已生成</h2>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={onBack}>← 调整题目</button>
      </header>

      <div className="export-grid">
        <div className="export-summary">
          <SpotlightCard className="stat-card">
            <span className="stat-card__label">导出题目</span>
            <strong className="stat-card__num"><AnimatedNumber value={data.count} /></strong>
            <span className="stat-card__sub">共扫描 {data.source?.totalTopics ?? '—'} 题</span>
          </SpotlightCard>

          <div className="meta-card">
            <div><span>作业</span><strong>{hw?.name || data.source?.activityName}</strong></div>
            <div><span>筛选</span><strong>{FILTERS.find((f) => f.id === (data.source?.filter || 'all'))?.label || '全部'}</strong></div>
            <div><span>Exam ID</span><strong>{data.source?.examId || '—'}</strong></div>
            <div><span>导出时间</span><strong>{new Date(data.source?.exportedAt || Date.now()).toLocaleString('zh-CN')}</strong></div>
          </div>

          <div className="export-actions">
            <button className="btn btn--primary" onClick={() => download(`错题本-${(hw?.name || '导出').replace(/[\\/:*?"<>|]/g, '_')}.json`, json)}>
              下载 JSON
            </button>
            <button className="btn btn--ghost" onClick={onCopy}>{copied ? '已复制' : '复制内容'}</button>
          </div>
        </div>

        <div className="code-card">
          <div className="code-card__bar">
            <span>answerbook.json</span>
            <span>{json.length.toLocaleString()} chars</span>
          </div>
          <pre className="code-card__pre"><code>{json}</code></pre>
        </div>
      </div>
    </div>
  );
}

/* ---------------- 主应用 ---------------- */
export default function App() {
  const [status, setStatus] = useState(null);
  const [step, setStep] = useState('login');
  const [classes, setClasses] = useState([]);
  const [cls, setCls] = useState(null);
  const [hwData, setHwData] = useState(null);
  const [hw, setHw] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [filter, setFilter] = useState('wrong');
  const [selected, setSelected] = useState(() => new Set());
  const [exportData, setExportData] = useState(null);
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);

  const flashError = (msg) => {
    setError(msg);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setError(''), 6000);
  };

  const enterWorkspace = async (s) => {
    setStatus(s);
    setLoading('classes');
    try {
      const list = await api.classes();
      setClasses(list);
      setStep('classes');
    } catch (e) {
      flashError(e.message);
    } finally {
      setLoading('');
    }
  };

  // ClassIn 官方登录页回跳：从 URL 中取出 jwt 并建立会话
  useEffect(() => {
    const jwt = new URLSearchParams(window.location.search).get('jwt');
    if (!jwt) return;
    window.history.replaceState(null, '', window.location.pathname);
    (async () => {
      setError('');
      setLoading('password');
      try {
        const s = await api.loginToken(jwt);
        await enterWorkspace(s);
      } catch (e) {
        flashError(e.message);
      } finally {
        setLoading('');
      }
    })();
  }, []);

  useEffect(() => {
    api.status().then(async (s) => {
      setStatus(s);
      if (s.mode !== 'none') await enterWorkspace(s);
    }).catch((e) => flashError(e.message));
    return () => clearTimeout(timer.current);
  }, []);

  const onPassword = async (payload) => {
    setError('');
    setLoading('password');
    try {
      const s = await api.loginPassword(payload);
      await enterWorkspace(s);
    } catch (e) {
      flashError(e.message);
    } finally {
      setLoading('');
    }
  };

  const onLocal = async () => {
    setError('');
    setLoading('local');
    try {
      const s = await api.loginLocal();
      await enterWorkspace(s);
    } catch (e) {
      flashError(e.message);
    } finally {
      setLoading('');
    }
  };

  const onQrDone = async (s) => {
    setError('');
    setLoading('qr');
    try {
      await enterWorkspace(s);
    } finally {
      setLoading('');
    }
  };

  const onLogout = async () => {
    try { await api.logout(); } catch { /* ignore */ }
    setStatus(null); setStep('login'); setClasses([]); setCls(null); setHw(null);
    setHwData(null); setQuestions([]); setSelected(new Set()); setExportData(null);
  };

  const pickClass = async (c) => {
    setCls(c);
    setLoading(c.courseId);
    try {
      const d = await api.homeworks(c.courseId);
      setHwData(d);
      setStep('homework');
    } catch (e) {
      flashError(e.message);
    } finally {
      setLoading('');
    }
  };

  const loadQuestions = async (h, f) => {
    setLoading(h.activityId);
    try {
      const d = await api.export({ courseId: cls.courseId, activityId: h.activityId, filter: f, simple: false });
      setExportData(d);
      setQuestions(d.questions);
      setSelected(new Set(d.questions.map((q) => q.index)));
      setStep('questions');
    } catch (e) {
      flashError(e.message);
    } finally {
      setLoading('');
    }
  };

  const pickHomework = async (h) => {
    setHw(h);
    setFilter('wrong');
    await loadQuestions(h, 'wrong');
  };

  const changeFilter = async (f) => {
    setFilter(f);
    if (!hw) return;
    setLoading('filter');
    try {
      const d = await api.export({ courseId: cls.courseId, activityId: hw.activityId, filter: f, simple: false });
      setExportData(d);
      setQuestions(d.questions);
      setSelected(new Set(d.questions.map((q) => q.index)));
    } catch (e) {
      flashError(e.message);
    } finally {
      setLoading('');
    }
  };

  const toggle = (index) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index); else next.add(index);
      return next;
    });
  };

  const generate = async () => {
    setLoading('export');
    try {
      const select = [...selected].sort((a, b) => a - b).join(',');
      const d = await api.export({ courseId: cls.courseId, activityId: hw.activityId, filter: 'all', select, simple: false });
      setExportData(d);
      setStep('export');
    } catch (e) {
      flashError(e.message);
    } finally {
      setLoading('');
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(exportData, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      flashError('复制失败，请手动选择文本复制');
    }
  };

  if (step === 'login' || !status) {
    return (
      <LoginView
        status={status}
        onPassword={onPassword}
        onLocal={onLocal}
        onQrDone={onQrDone}
        loading={loading}
        error={error}
      />
    );
  }

  return (
    <div className="app">
      <Sidebar
        step={step}
        status={status}
        cls={cls}
        hw={hw}
        onLogout={onLogout}
        onGo={(id) => {
          if (id === 'classes') setStep('classes');
          if (id === 'homework' && cls) setStep('homework');
          if (id === 'questions' && hw) setStep('questions');
          if (id === 'export' && exportData) setStep('export');
        }}
      />

      <main className="app__main">
        <div className="topbar">
          <div className="topbar__left">
            <span className="chip chip--ok">
              {status.loginMethod === 'qr' ? '扫码登录' : status.loginMethod === 'password' ? '账号密码' : '本机会话'}
            </span>
            <span className="topbar__uid">
              {status.session?.nickname ? `${status.session.nickname} · ` : ''}UID {status.session?.uid || '—'}
            </span>
          </div>
          <div className="topbar__right">
            <span className="topbar__hint">ClassIn 实时数据</span>
          </div>
        </div>

        <div key={step} className="step-enter">
          {step === 'classes' ? (
            <StepClasses classes={classes} onPick={pickClass} loading={loading} />
          ) : null}

          {step === 'homework' && cls ? (
            <StepHomework cls={cls} data={hwData} onPick={pickHomework} onBack={() => setStep('classes')} loading={loading} />
          ) : null}

          {step === 'questions' && hw ? (
            <StepQuestions
              hw={hw}
              questions={questions}
              filter={filter}
              onFilter={changeFilter}
              selected={selected}
              onToggle={toggle}
              onAll={() => setSelected(new Set(questions.map((q) => q.index)))}
              onNone={() => setSelected(new Set())}
              onGenerate={generate}
              onBack={() => setStep('homework')}
              loading={loading}
            />
          ) : null}

          {step === 'export' && exportData ? (
            <StepExport data={exportData} hw={hw} onBack={() => setStep('questions')} onCopy={copy} copied={copied} />
          ) : null}
        </div>
      </main>

      {error ? <div className="toast">{error}</div> : null}
    </div>
  );
}
