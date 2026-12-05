const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net } = require('electron')
const fs = require('fs')
const path = require('path')

// ============================================================
// 文件日志 — 写入 exe 同目录的 xiake-debug.log
// 打包后用户看不到控制台，有这个文件就能排查问题
// ============================================================
let logStream = null
function initLogFile() {
  try {
    const logDir = app.isPackaged
      ? path.dirname(app.getPath('exe'))
      : path.join(__dirname, '..')
    const logPath = path.join(logDir, 'xiake-debug.log')
    logStream = fs.createWriteStream(logPath, { flags: 'a' })
    logStream.write(`\n=== 暇客 ${new Date().toISOString()} ===\n`)
    logStream.write(`packaged: ${app.isPackaged}, electron: ${process.versions.electron}, node: ${process.versions.node}\n`)
    logStream.write(`exe: ${app.getPath('exe')}\n`)
    logStream.write(`resourcesPath: ${process.resourcesPath || 'N/A'}\n`)
    logStream.write(`__dirname: ${__dirname}\n`)
  } catch (e) {
    // 如果连日志文件都创建不了，用 dialog 弹框
  }
}
function debugLog(...args) {
  const msg = args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')
  console.log(msg)
  if (logStream) {
    logStream.write(`[${new Date().toISOString()}] ${msg}\n`)
  }
}
function debugError(...args) {
  const msg = args.map(a => a instanceof Error ? (a.stack || a.message) : String(a)).join(' ')
  console.error(msg)
  if (logStream) {
    logStream.write(`[${new Date().toISOString()}] ERROR ${msg}\n`)
    try { fs.fsyncSync(logStream.fd) } catch {}
  }
}
const { initDatabase, getDb, closeDatabase } = require('./services/database.cjs')
const { readMemory, writeMemory, readSkills, readSkill, writeSkill, deleteSkill, bootstrapDefaultFiles, readAsDataUrl, statFile } = require('./services/files.cjs')
const secret = require('./services/secret.cjs')
const opencodeHost = require('./services/opencodeHost.cjs')
// 改名收尾：Chromium profile 目录从 mimo-studio 变成 xiake，而 safeStorage 的主密钥存在
// profile 的 Local State 里 —— 不搬这份旧文件，升级用户的 API Key 会全部静默解不开。
// 必须在 app.whenReady() 之前跑：Chromium 一旦建好新 profile 的 Local State 就来不及了。
const { adoptLegacySafeStorageState } = require('./services/profileMigration.cjs')
const profileMigration = adoptLegacySafeStorageState({
  userData: app.getPath('userData'),
  appData: app.getPath('appData'),
  legacyProfileNames: ['mimo-studio'],
})
// 注册自定义协议（必须在 app.whenReady 之前）
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'xiake-app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      // 注意：不带 bypassCSP —— 该特权会绕过 CSP 检查，与协议 handler 下发的 CSP 策略冲突。
      // 首方资源由 CSP 的 'self' 放行，删除此特权不影响任何现有行为（见 .omo/plans/security-csp.md）
    },
  },
])

// electron-updater：用 try-catch 包裹，防止缺少 app-update.yml 等打包配置时抛异常
let autoUpdater = null
try {
  autoUpdater = require('electron-updater').autoUpdater
} catch (e) {
  console.warn('[main] electron-updater unavailable:', e.message)
}

// 全局未捕获异常 → 写日志 + 弹错误框
process.on('uncaughtException', (err) => {
  debugError('Uncaught exception:', err)
  try {
    dialog.showErrorBox('程序错误', `暇客 遇到未处理的错误：\n\n${err.message}\n\n详情见 xiake-debug.log`)
  } catch {}
})
process.on('unhandledRejection', (reason) => {
  debugError('Unhandled rejection:', reason)
})

let mainWindow
let isQuitting = false

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    icon: path.join(__dirname, '../build/icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.cjs'),
      webSecurity: false,  // 关闭 CORS 校验：内核离线时 directChat 在渲染层直连各 Provider API（取舍说明见下方 CSP 注释）
    },
    backgroundColor: '#FAFAFA',
    // OpenClaw 风：
    // - macOS 保留 hiddenInset，让系统交通灯原生渲染，同时隐藏标题栏
    // - Windows/Linux 用 frame:false + 自绘 WindowControls，保证主题跟随
    frame: process.platform !== 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    show: false,
  })

  // 最大化状态变化广播给渲染端（让按钮在 ▢ ↔ ❐ 切换）
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximize-change', true)
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximize-change', false)
  })

  // 拖放经典坑：用户拖文件到窗口非接收区（侧边栏、消息区空白处等），
  // Chromium 会触发 will-navigate 把 file:// 当跳转，导致整个应用替换为单个文件的预览。
  // 一律拦截：跨 origin 跳转交给 shell.openExternal，本地 file:// 直接吃掉。
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // 允许 xiake-app:// 内部跳转（生产环境加载入口）和开发 vite 热重载
    if (url.startsWith('xiake-app://') || url.startsWith('http://localhost:5173')) return
    event.preventDefault()
    debugLog(`will-navigate blocked: ${url}`)
  })

  // 聊天 markdown 里的 target=_blank 外链：用系统浏览器打开，拒绝另开窗口。
  // 否则新窗口会继承 webSecurity:false + preload，等于一个共享权限的未拦截窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url).catch((err) => debugError(`openExternal failed: ${url}: ${err.message}`))
    return { action: 'deny' }
  })

  mainWindow.once('ready-to-show', () => {
    debugLog('window ready-to-show')
    mainWindow.show()
  })

  // 页面加载失败时记录日志
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    debugError(`page load failed: ${errorDescription} (code=${errorCode}) url=${validatedURL}`)
  })
  mainWindow.webContents.on('did-finish-load', () => {
    debugLog('page did-finish-load')
  })
  mainWindow.webContents.on('dom-ready', () => {
    debugLog('page dom-ready')
  })
  // 渲染进程控制台消息转发到日志
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    debugLog(`[renderer] ${message}`)
  })

  // 窗口关闭：弹确认框 → 杀干净所有进程 → 关数据库
  mainWindow.on('close', async (e) => {
    if (isQuitting) return
    e.preventDefault()

    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: ['确定退出', '取消'],
      defaultId: 0,
      cancelId: 1,
      title: '退出 暇客',
      message: '确定要退出 暇客 吗？',
      detail: '退出后将关闭所有 Agent 任务。',
    })

    if (response === 1) return // 用户取消

    isQuitting = true
    cleanupAll()
    app.quit()
  })

  // 生产环境用自定义协议加载，保证 ES module CORS 头正确
  // file:// 协议下 ES module 会被 CORS 策略拦截导致白屏
  if (process.env.NODE_ENV === 'development' || process.env.VITE_DEV_SERVER_URL) {
    debugLog('loading dev URL: http://localhost:5173')
    mainWindow.loadURL('http://localhost:5173')
  } else {
    const appUrl = 'xiake-app://app/dist/index.html'
    debugLog(`loading production URL: ${appUrl}`)
    debugLog(`baseDir for protocol: ${path.join(__dirname, '..')}`)
    mainWindow.loadURL(appUrl)
  }
}

function setupIPC() {
  // === 本地设置 ===
  const db = getDb
  ipcMain.handle('settings:get', (event, key) => {
    const row = db().prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? row.value : null
  })

  ipcMain.handle('settings:set', (event, key, value) => {
    db().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
  })

  // === API Key（safeStorage 加密存储）===
  // 注意：渲染层不应再通过 settings:get('apiKeys') 读 Key —— 老代码会拿到空，
  //       因为加密表落在另一个键上，旧 'apiKeys' 在 init 时已被迁移并删除。
  ipcMain.handle('secret:getApiKey', (event, providerId) => {
    return secret.getApiKey(providerId)
  })

  ipcMain.handle('secret:setApiKey', (event, providerId, plain) => {
    // key 落加密存储；内核配置（opencode.jsonc）的同步由渲染层 setAuth 驱动
    secret.setApiKey(providerId, plain)
  })

  ipcMain.handle('secret:deleteApiKey', (event, providerId) => {
    secret.deleteApiKey(providerId)
  })

  ipcMain.handle('secret:listApiKeyProviders', () => {
    return secret.listApiKeyProviders()
  })

  ipcMain.handle('secret:isEncryptionAvailable', () => {
    return secret.isEncryptionAvailable()
  })

  // === OpenCode v2 引擎（SDK 进程内宿主 + IPC 桥）===
  opencodeHost.register()

  // === 文件 I/O ===
  ipcMain.handle('files:readMemory', (event, type) => {
    return readMemory(type)
  })

  ipcMain.handle('files:writeMemory', (event, type, content) => {
    writeMemory(type, content)
  })

  ipcMain.handle('files:readSkills', () => {
    return readSkills()
  })

  ipcMain.handle('files:readSkill', (event, name) => {
    return readSkill(name)
  })

  ipcMain.handle('files:writeSkill', (event, name, content) => {
    writeSkill(name, content)
  })

  ipcMain.handle('files:deleteSkill', (event, name) => {
    deleteSkill(name)
  })

  // 附件读取（图片转 dataUrl / 文件 stat，用于聊天附件）
  ipcMain.handle('files:readAsDataUrl', (event, filePath) => {
    return readAsDataUrl(filePath)
  })

  ipcMain.handle('files:stat', (event, filePath) => {
    return statFile(filePath)
  })

  // === 原生功能 ===
  ipcMain.handle('native:openDirectory', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('native:openFile', async (event, filters) => {
    // 校验 filters：只接受 { name: string, extensions: string[] }[] 结构
    let safeFilters = []
    if (Array.isArray(filters)) {
      safeFilters = filters.filter(f =>
        f && typeof f.name === 'string' &&
        Array.isArray(f.extensions) &&
        f.extensions.every(e => typeof e === 'string')
      )
    }
    // Windows 上 extensions:['*'] 的 filter 有时不会成为默认选中项，
    // 反而落到第二个 filter，导致用户以为看不到文件。
    // 不传 filters 时 Windows 原生对话框默认显示所有文件，体验更好。
    // macOS / Linux 上 extensions:['*'] 行为正常，保留 filter 下拉选项。
    const dialogOpts = { properties: ['openFile'] }
    if (safeFilters.length > 0 && process.platform !== 'win32') {
      dialogOpts.filters = safeFilters
    }
    const result = await dialog.showOpenDialog(mainWindow, dialogOpts)
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('native:showItemInFolder', (event, filePath) => {
    shell.showItemInFolder(filePath)
  })
}

app.whenReady().then(async () => {
  initLogFile()
  debugLog('app.whenReady — starting initialization')
  if (profileMigration.reason !== 'no-legacy') debugLog('[app] legacy safeStorage profile: ' + JSON.stringify(profileMigration))

  // === 注册自定义协议 handler（必须在 app.whenReady 之后，否则 Session not ready） ===
  // file:// 协议缺少 CORS 头，ES module 脚本会被 Chromium 拦截 → 白屏/黑屏
  // xiake-app:// 协议在每次请求中都附带 Access-Control-Allow-Origin 头
  // CSP 也在此下发（对文档生效）：webSecurity:false 是上游 CORS 白名单所迫的取舍，
  // CSP 作为纵深防御把 XSS 注入脚本拦在源头（script-src 无 'unsafe-inline'）。
  // 注意：registerSchemesAsPrivileged 中不能带 bypassCSP，否则此策略被绕过。
  const CSP_HEADER = [
    "default-src 'self'",
    "script-src 'self'",
    // React style prop 内联样式需要 style 属性放行，无法避免
    "style-src 'self' 'unsafe-inline'",
    // 附件图片等内嵌资源为 data: URI
    "img-src 'self' data:",
    // 本地回环端口通配（http/ws）：本地推理服务（Ollama 等）走 localhost；内核事件已改走 IPC，不再需要 SSE / PTY 端口。
    // https: 必须放行 —— directChat 离线直连各 Provider API、模型列表拉取、
    // 技能商店下载均为渲染端发起的外部 HTTPS 请求，收紧到白名单会全部被拦。
    // 本地推理服务（Ollama 等）默认走 localhost 明文 HTTP，一并放行；
    // 局域网明文 HTTP 自定义端点仍会被拦（罕见场景，出现需求再加 scheme）。
    "connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* https:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
  protocol.handle('xiake-app', (request) => {
    const url = new URL(request.url)
    // pathname 以 / 开头（如 /dist/index.html），去掉前导 / 避免 Windows 上被当绝对路径
    let filePath = path.normalize(url.pathname.replace(/^\//, ''))
    const baseDir = path.join(__dirname, '..')
    const resolved = path.resolve(baseDir, filePath)

    debugLog(`protocol: ${request.url} → ${resolved}`)

    if (!resolved.startsWith(baseDir)) {
      debugError(`protocol: BLOCKED path traversal attempt: ${resolved}`)
      return new Response('Forbidden', { status: 403 })
    }

    if (!fs.existsSync(resolved)) {
      debugError(`protocol: 404 ${resolved}`)
      return new Response('Not Found', { status: 404 })
    }

    const mimeMap = {
      '.html': 'text/html',
      '.js': 'application/javascript',
      '.mjs': 'application/javascript',
      '.css': 'text/css',
      '.json': 'application/json',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.svg': 'image/svg+xml',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
      '.ttf': 'font/ttf',
    }
    const ext = path.extname(resolved).toLowerCase()
    const mime = mimeMap[ext] || 'application/octet-stream'

    try {
      const data = fs.readFileSync(resolved)
      return new Response(data, {
        headers: {
          'Content-Type': mime,
          'Access-Control-Allow-Origin': '*',
          'Content-Security-Policy': CSP_HEADER,
        },
      })
    } catch (err) {
      debugError(`protocol: read error ${resolved}: ${err.message}`)
      return new Response('Not Found', { status: 404 })
    }
  })
  debugLog('protocol handler registered')

  debugLog('webSecurity disabled — CORS bypass for renderer directChat (fallback mode)')

  // 关键初始化步骤包装 try-catch，失败时弹错误框而非静默崩溃
  try {
    debugLog('initDatabase...')
    initDatabase()
    debugLog('initDatabase OK')
    // safeStorage 要求 app ready — 之后再迁移老明文 apiKeys
    try { secret.migrateLegacyIfNeeded() } catch (e) { debugLog('secret migration:', e.message) }
    debugLog('bootstrapDefaultFiles...')
    bootstrapDefaultFiles()
    debugLog('setupIPC...')
    setupIPC()
    debugLog('createWindow...')
    createWindow()

    // === 窗口控制 IPC（自绘三按钮调用，挂在 app 级别避免 activate 二次注册） ===
    ipcMain.handle('window:minimize', () => mainWindow?.minimize())
    ipcMain.handle('window:maximize', () => {
      if (!mainWindow) return false
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
      return mainWindow.isMaximized()
    })
    ipcMain.handle('window:close', () => mainWindow?.close())
    ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized() ?? false)

    // v1.7 起为 opencode-v2 单内核（进程内 SDK 宿主），旧版内置 CLI 不再参与运行链路。
    // 旧版「首次启动自动安装内置 CLI」已移除：新用户不会静默下载用不上的 CLI 二进制。

    // 自动更新检查（仅生产环境）
    setupAutoUpdater()
  } catch (e) {
    debugError('Fatal startup error:', e)
    dialog.showErrorBox('启动失败', `暇客 初始化时遇到错误：\n\n${e.message}\n\n详情见 xiake-debug.log`)
    app.quit()
    return
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

// 清理所有资源（退出时调用）
function cleanupAll() {
  // 1. 停止 OpenCode SDK 宿主（进程内，无子进程，同步即可）
  try { opencodeHost.stopHost() } catch {}

  // 2. 关闭数据库
  try { closeDatabase() } catch {}
}

app.on('window-all-closed', () => {
  if (!isQuitting && process.platform !== 'darwin') {
    cleanupAll()
    app.quit()
  }
})

app.on('before-quit', () => {
  if (!isQuitting) {
    // Cmd+Q / autoUpdater.quitAndInstall 走这里：先置位再清理，避免随后的 close
    // 事件再次拦截弹确认框、cleanupAll 双跑
    isQuitting = true
    cleanupAll()
  }
})

// === 自动更新 ===

function setupAutoUpdater() {
  // 仅生产环境（打包后）检查更新
  if (process.env.NODE_ENV === 'development' || process.env.VITE_DEV_SERVER_URL) return
  if (!autoUpdater) return

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('update-available', (info) => {
    console.log(`[updater] Update available: v${info.version}`)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:available', { version: info.version })
    }
  })

  autoUpdater.on('download-progress', (progress) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:progress', {
        percent: progress.percent,
        transferred: progress.transferred,
        total: progress.total,
      })
    }
  })

  autoUpdater.on('update-downloaded', (info) => {
    console.log(`[updater] Update downloaded: v${info.version}`)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:downloaded', { version: info.version })
    }
  })

  autoUpdater.on('error', (err) => {
    console.warn('[updater] Error:', err?.message || err)
  })

  // 延迟 5 秒后检查更新（避免启动时阻塞）
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(err => {
      console.warn('[updater] checkForUpdates failed:', err?.message || err)
    })
  }, 5000)
}

// IPC: 手动检查更新
ipcMain.handle('updater:check', async () => {
  if (!autoUpdater) return { available: false, error: 'electron-updater 不可用' }
  try {
    const result = await autoUpdater.checkForUpdates()
    return { available: !!result?.updateInfo, version: result?.updateInfo?.version || null }
  } catch (err) {
    return { available: false, error: err?.message || String(err) }
  }
})

// IPC: 安装已下载的更新
ipcMain.handle('updater:install', () => {
  if (!autoUpdater) return
  autoUpdater.quitAndInstall()
})
