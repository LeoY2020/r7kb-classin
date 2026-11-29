// 前端 API 封装
async function request(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let json;
  try { json = await res.json(); } catch { throw new Error(`服务返回异常（${res.status}）`); }
  if (!json.ok) {
    const err = new Error(json.error || '请求失败');
    err.status = res.status;
    err.payload = json;
    throw err;
  }
  return json.data;
}

export const api = {
  status: () => request('/api/status'),
  loginLocal: () => request('/api/login/local', { method: 'POST', body: '{}' }),
  loginPassword: (payload) => request('/api/login/password', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  loginToken: (jwt) => request('/api/login/token', {
    method: 'POST', body: JSON.stringify({ jwt }),
  }),
  verifyType: (account) => request('/api/login/verify-type', {
    method: 'POST', body: JSON.stringify({ account }),
  }),
  verifyToken: (payload) => request('/api/login/verify-token', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  qrStart: () => request('/api/login/qr/start', { method: 'POST', body: '{}' }),
  qrPoll: (uuid) => request('/api/login/qr/poll', { method: 'POST', body: JSON.stringify({ uuid }) }),
  logout: () => request('/api/logout', { method: 'POST', body: '{}' }),
  classes: () => request('/api/classes'),
  homeworks: (courseId) => request(`/api/homeworks?courseId=${encodeURIComponent(courseId)}`),
  export: (payload) => request('/api/export', { method: 'POST', body: JSON.stringify(payload) }),
};
