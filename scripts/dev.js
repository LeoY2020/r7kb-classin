// 同时启动 API 服务与 Vite 开发服务器。
const { spawn } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const procs = [];

function run(cmd, args, name) {
  const p = spawn(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  p.on('exit', (code) => {
    if (code) console.log(`[${name}] 退出，代码 ${code}`);
  });
  procs.push(p);
}

run(process.execPath, ['server.js'], 'api');
run(process.execPath, [path.join('node_modules', 'vite', 'bin', 'vite.js'), '--config', 'web/vite.config.js'], 'web');

function shutdown() {
  for (const p of procs) { try { p.kill(); } catch { /* ignore */ } }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
