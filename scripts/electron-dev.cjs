// 开发态拉起 Electron：设好 NODE_ENV=development / VITE_DEV_SERVER_URL 再 spawn，跨平台可用。
//
// main.cjs 靠这两个变量之一判断「加载 Vite dev server（localhost:5173）还是生产 dist（xiake-app://）」。
// 之前的 electron:dev 直接 `electron .`，两个都没设 —— Electron 永远加载旧的 dist/index.html，
// Vite 的热更新根本没生效；Windows cmd 又不认 `VAR=value cmd` 写法，所以用一个脚本包一层
// （不为此新增 cross-env 依赖）。
const { spawn } = require('child_process')
const electron = require('electron')

const child = spawn(electron, ['.'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'development',
    VITE_DEV_SERVER_URL: process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173',
  },
})

child.on('exit', (code) => {
  process.exit(code ?? 0)
})
