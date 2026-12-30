const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Tray, Menu, nativeImage, Notification, clipboard } = require('electron')
const fs = require('fs')
const path = require('path')

// 渲染层 console 级别映射：Electron 的新事件对象用字符串（info/warning/error/debug），
// 旧的位置参数用 0..3 数字。两边都留着，按实际拿到的那个算。
const CONSOLE_LEVEL = { verbose: 0, debug: 0, info: 1, warning: 2, error: 3 }

// ============================================================
// 文件日志 — 写入 exe 同目录的 xiake-debug.log
// 打包后用户看不到控制台，有这个文件就能排查问题
// ============================================================
function safeStringify(a) {
  if (typeof a === 'string') return a
  if (a instanceof Error) return a.stack || a.message
  try {
    return JSON.stringify(a)
  } catch {
    return String(a)
  }
}

let logStream = null
function openLogStream(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const logPath = path.join(dir, 'xiake-debug.log')
  // 先用同步探测确保目录可写（fs.createWriteStream 失败是异步事件，不会进入 try/catch）
  const fd = fs.openSync(logPath, 'a')
  fs.closeSync(fd)
  const stream = fs.createWriteStream(logPath, { flags: 'a' })
  stream.on('error', (err) => {
    console.warn('[log] stream error:', err?.message || err)
    if (logStream === stream) logStream = null
  })
  return stream
}

function initLogFile() {
  const candidates = app.isPackaged
    ? [path.dirname(app.getPath('exe')), path.join(app.getPath('userData'), 'logs')]
    : [path.join(__dirname, '..')]
  for (const dir of candidates) {
    try {
      logStream = openLogStream(dir)
      logStream.write(`\n=== 暇客 ${new Date().toISOString()} ===\n`)
      logStream.write(`packaged: ${app.isPackaged}, electron: ${process.versions.electron}, node: ${process.versions.node}\n`)
      logStream.write(`exe: ${app.getPath('exe')}\n`)
      logStream.write(`resourcesPath: ${process.resourcesPath || 'N/A'}\n`)
      logStream.write(`__dirname: ${__dirname}\n`)
      return
    } catch {
      logStream = null
    }
  }
}
function debugLog(...args) {
  const msg = args.map(safeStringify).join(' ')
  console.log(msg)
  if (logStream) {
    logStream.write(`[${new Date().toISOString()}] ${msg}\n`)
  }
}
function debugError(...args) {
  const msg = args.map(safeStringify).join(' ')
  console.error(msg)
  if (logStream) {
    logStream.write(`[${new Date().toISOString()}] ERROR ${msg}\n`)
    // 原来这里还跟了一句 fsyncSync：每次报错都强制把日志刷到磁盘。
    // 那是同步阻塞调用，一次报错风暴能连带把主进程卡住几百毫秒。
    // 写流本身是异步落盘的，进程退出前 cleanupAll 会 flush，丢不了关键日志 —— 去掉这次同步刷盘。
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
// 本次退出是否由自动更新发起：quitAndInstall 的退出流程不能被 before-quit 拦截
let isUpdating = false
// 是否已有后台下载完成的更新包：普通退出走 app.exit(0) 会跳过 quit 事件，需手动触发安装
let hasDownloadedUpdate = false
// 记录最新的自动更新状态：关于页是懒挂载的，打开前可能已收到 available / downloaded 事件，靠 updater:status 同步
let updaterState = { status: 'idle', version: null, percent: 0 }
// 托盘实例：窗口隐藏之后，唯一能把应用唤回前台的入口
let tray = null
// 关闭确认框是否正在等待用户选择：防止连点 X 叠出多个对话框
let closeDialogOpen = false

// 「后台运行」设置键：settings 表是字符串存储，取值 'true' / 'false'
const KEEP_RUNNING_KEY = 'keep-running-in-background'

// ============================================================
// 托盘 / 退出三选一
// ============================================================

// 读「后台运行」开关。设置落在应用自己的 SQLite 里，主进程直接查表，
// 不必绕 IPC —— 只有按下关闭按钮的那一刻才需要最新值。
function isKeepRunningInBackground() {
  try {
    const db = getDb()
    if (!db) return false
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEEP_RUNNING_KEY)
    // 与设置页读取口径一致（渲染层会 trim），脏值不该让两边判断分叉
    return String(row?.value ?? '').trim() === 'true'
  } catch (e) {
    debugError('读取后台运行设置失败:', e)
    return false
  }
}

// 应用图标：窗口 / 任务栏 / 托盘共用同一份来源，避免两处各写一套路径。
// 打包后 build/ 不进 asar（package.json 的 files 只放 dist/ electron/ opencode-dist/），
// 图标由 extraResources 拷到 resources 根目录 —— 打包态必须读 process.resourcesPath 下的 icon.ico；
// 直接写 __dirname/../build/... 在打包后会指向 asar 内不存在的文件，窗口就没图标（实测 hIcon=0）。
// 开发态用仓库里的 build/。拿不到就返回 null，由调用方降级，绝不抛错。
function resolveAppIconPath() {
  // Windows 优先多尺寸 .ico；Linux/macOS 的 nativeImage 不认 .ico，优先 .png
  const isWin = process.platform === 'win32'
  const candidates = isWin
    ? [
        path.join(process.resourcesPath || '', 'icon.ico'),
        path.join(process.resourcesPath || '', 'icon.png'),
        path.join(__dirname, '../build/icon.ico'),
        path.join(__dirname, '../build/icon.png'),
      ]
    : [
        path.join(process.resourcesPath || '', 'icon.png'),
        path.join(__dirname, '../build/icon.png'),
        path.join(process.resourcesPath || '', 'icon.ico'),
        path.join(__dirname, '../build/icon.ico'),
      ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch (e) {
      debugError('图标路径检查失败:', p, e)
    }
  }
  debugError('未找到可用的应用图标，窗口/托盘将使用系统默认')
  return null
}

// 托盘图标：拿不到就用空图标 + 记日志，绝不抛错：托盘对象本身照样要建出来。
function resolveTrayImage() {
  const iconPath = resolveAppIconPath()
  if (iconPath) {
    try {
      const img = nativeImage.createFromPath(iconPath)
      if (!img.isEmpty()) {
        debugLog('托盘图标: ' + iconPath)
        return img
      }
    } catch (e) {
      debugError('托盘图标读取失败:', iconPath, e)
    }
  }
  debugError('未找到可用的托盘图标，退回空图标（托盘入口可能不明显）')
  return nativeImage.createEmpty()
}

// 托盘常驻：不管「后台运行」开关如何都建出来 ——
// 托盘是「窗口已隐藏」之后唯一能把应用唤回前台的入口；
// 开关只决定「关闭按钮要不要先问一句」，不影响托盘本身。
function createTray() {
  if (tray) return tray
  try {
    tray = new Tray(resolveTrayImage())
    tray.setToolTip('暇客 Xiake')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示窗口', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '退出应用', click: () => quitApp() },
    ]))
    tray.on('click', () => showMainWindow())
    tray.on('double-click', () => showMainWindow())
    debugLog('托盘已创建')
  } catch (e) {
    debugError('托盘创建失败:', e)
    tray = null
  }
  return tray
}

// 把主窗口唤回前台（托盘单击 / macOS 点 Dock 图标）
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    debugLog('showMainWindow: 主窗口不存在，重新创建')
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// 缩到托盘：窗口隐藏，进程与内核宿主继续存活。
// 没有托盘就返回 false —— 否则用户点了「最小化到托盘」就再也找不回窗口了。
function hideToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  if (!tray) {
    debugError('hideToTray: 托盘不可用，无法隐藏窗口')
    return false
  }
  mainWindow.hide()
  debugLog('窗口已最小化到托盘，后台继续运行')
  return true
}

// 收尾完成后的最终退出。
// 普通退出直接硬退（app.exit）：内核 dispose 实测稳定不返回，等它就等于每次退出白等 2 秒超时；
// SQLite 走 WAL，硬退只会丢掉未提交事务、不会损坏库，下次启动自动恢复。
// 自动更新装包仍走 app.quit()，让安装器拿到完整的退出流程。
function exitApp() {
  if (isUpdating) {
    app.quit()
    return
  }
  // Windows / Linux 已下载更新：尝试静默安装，并挂硬退兜底定时器。
  // electron-updater 的 install() 内部 catch 异常后不 throw 也不退进程，不加兜底会卡成无托盘无 DB 的僵尸进程；
  // macOS 下 Squirrel.Mac 同步拉取机制不同且会自动重启应用，普通退出仍直接硬退
  if (hasDownloadedUpdate && autoUpdater && process.platform !== 'darwin') {
    isUpdating = true
    const forceExit = setTimeout(() => app.exit(0), 1500)
    forceExit.unref?.()
    autoUpdater.once?.('error', () => app.exit(0))
    try {
      autoUpdater.quitAndInstall(true, false)
      return
    } catch (e) {
      debugError('quitAndInstall on exit failed:', e)
    }
  }
  app.exit(0)
}

// 真正的退出流程：先置 isQuitting 再清理，最后退出。
// 置位之后 window close 事件直接放行、before-quit 也不会重复跑 cleanupAll。
async function quitApp() {
  if (isQuitting) return
  isQuitting = true
  await cleanupAll()
  exitApp()
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    icon: resolveAppIconPath() || undefined,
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

  // 窗口真正销毁后清空引用，避免 macOS 关窗保活态触发 IPC 访问已销毁的 BrowserWindow
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // 最大化状态变化广播给渲染端（让按钮在 ▢ ↔ ❐ 切换）
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximize-change', true)
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximize-change', false)
  })

  const isDev = process.env.NODE_ENV === 'development' || !!process.env.VITE_DEV_SERVER_URL
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173'
  let devOrigin = 'http://localhost:5173'
  try { devOrigin = new URL(devUrl).origin } catch {}

  // 拖放经典坑：用户拖文件到窗口非接收区（侧边栏、消息区空白处等），
  // Chromium 会触发 will-navigate 把 file:// 当跳转，导致整个应用替换为单个文件的预览。
  // 一律拦截：本地 file:// 直接吃掉；外链统一走 target=_blank 的 setWindowOpenHandler 白名单。
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // 允许 xiake-app:// 内部跳转（生产环境加载入口）和开发 vite 热重载（仅开发态放行 dev origin）
    if (url.startsWith('xiake-app://')) return
    if (isDev) {
      try {
        if (new URL(url).origin === devOrigin) return
      } catch {}
    }
    event.preventDefault()
    debugLog(`will-navigate blocked: ${url}`)
  })

  // 聊天 markdown / 表单里的 target=_blank 外链：只放行 http(s) / mailto，拒绝 file:// / SMB / 自定义协议。
  // 否则模型输出受提示注入时可能诱导 shell.openExternal 拉起本地程序或外泄 NTLM 凭据
  const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url)
      if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
        debugError(`openExternal blocked (unsupported protocol): ${url}`)
        return { action: 'deny' }
      }
      shell.openExternal(parsed.toString()).catch((err) => debugError(`openExternal failed: ${url}: ${err.message}`))
    } catch {
      debugError(`openExternal blocked (invalid url): ${url}`)
    }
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
  // 渲染进程控制台消息转发到日志。
  // 只转发 warning / error 两级：info 级的量很大（流式轮询每次都打），
  // 全量转发会持续给日志文件灌水、拖慢主进程，而排查问题时真正要看的是报错。
  mainWindow.webContents.on('console-message', (event, level, message) => {
    // Electron 35+ 推荐读事件对象（level 是字符串 info/warning/error/debug），
    // 旧的位置参数（level 是 0..3 数字）仍保留 —— 两边都取，哪个版本都对得上。
    const num = typeof level === 'number' ? level : CONSOLE_LEVEL[event?.level] ?? 0
    const msg = typeof message === 'string' ? message : event?.message || ''
    if (num < 2) return
    debugLog(`[renderer] ${msg}`)
  })

  // 窗口关闭按钮（X）：三选一 —— 退出应用 / 最小化到托盘 / 取消。
  // 程序化退出（Cmd+Q、自动更新 quitAndInstall）走 before-quit，isQuitting 已置位，这里直接放行。
  mainWindow.on('close', async (e) => {
    if (isQuitting) return
    e.preventDefault()

    // 已经有对话框在等选择了，这次点击直接忽略（不叠框）
    if (closeDialogOpen) return
    closeDialogOpen = true
    try {
      // 「后台运行」开启：关闭按钮直接缩到托盘，不再打扰用户
      if (isKeepRunningInBackground()) {
        if (hideToTray()) return
        debugError('后台运行已开启但托盘不可用，回落到确认框')
      }

      debugLog('close: 弹出退出确认框（退出应用 / 最小化到托盘 / 取消）')
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['退出应用', '最小化到托盘', '取消'],
        defaultId: 2,
        cancelId: 2,
        title: '退出 暇客',
        message: '要如何处理 暇客 ？',
        detail: '「最小化到托盘」让应用继续在后台运行，内核定时任务与后台任务不会中断。',
        noLink: true,
      })

      debugLog('close: 用户选择 ' + response)
      if (response === 0) {
        debugLog('close: 选择退出应用')
        await quitApp()
      } else if (response === 1) {
        debugLog('close: 选择最小化到托盘')
        hideToTray()
      } else {
        debugLog('close: 用户取消')
      }
    } catch (err) {
      debugError('关闭确认流程异常:', err)
    } finally {
      closeDialogOpen = false
    }
  })

  // 生产环境用自定义协议加载，保证 ES module CORS 头正确
  // file:// 协议下 ES module 会被 CORS 策略拦截导致白屏
  if (isDev) {
    debugLog(`loading dev URL: ${devUrl}`)
    mainWindow.loadURL(devUrl)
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
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    const opts = { properties: ['openDirectory'] }
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return result.canceled ? null : result.filePaths[0]
  })

  // 项目 = 工作目录：目录被移动/删除后会话绑定的 location 会失效，界面据此标出「目录不存在」
  const isExistingDir = (target) => {
    if (typeof target !== 'string' || !target.trim()) return false
    try {
      // throwIfNoEntry: false 让「路径不存在」返回 undefined 而不是抛 ENOENT：
      // 一次 stat 就够，原来 existsSync + statSync 是两次系统调用
      const stat = fs.statSync(target, { throwIfNoEntry: false })
      return !!stat && stat.isDirectory()
    } catch {
      return false
    }
  }

  // 批量版：侧栏加载项目时一次 IPC 往返查完所有目录（原来每个项目一次往返，项目多就是 N 次）
  ipcMain.handle('native:pathExistsMany', async (_e, targets) => {
    if (!Array.isArray(targets)) return []
    return targets.map(isExistingDir)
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
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    const result = win ? await dialog.showOpenDialog(win, dialogOpts) : await dialog.showOpenDialog(dialogOpts)
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('native:showItemInFolder', (event, filePath) => {
    shell.showItemInFolder(filePath)
  })

  // 界面缩放：走 webContents.setZoomFactor —— 与浏览器缩放同一套机制，fixed 定位 / 滚动条 / 100vh 都正确
  // （渲染层直接给 <html> 加 CSS zoom 会在 fixed 元素与视口计算上出问题）
  ipcMain.handle('native:setZoomFactor', (_e, factor) => {
    const f = Number(factor)
    if (!Number.isFinite(f) || f < 0.5 || f > 2) return { ok: false, error: 'invalid factor' }
    try {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.setZoomFactor(f)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 原生剪贴板写入：绕开浏览器 Clipboard API 在窗口失焦时的 NotAllowedError
  ipcMain.handle('native:writeClipboard', (_e, text) => {
    try {
      clipboard.writeText(typeof text === 'string' ? text : String(text ?? ''))
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // OpenCode Zen 官方模型目录：内核 model.list 不带能力字段，渲染层要靠它判断
  // 「支持工具 / 推理 / 视觉」与「免费模型是否已被下架」。缓存 10 分钟，失败只回错误不抛。
  let zenCatalogCache = { at: 0, data: null }
  // 并发去重：渲染层启动时会连着调好几次（目录刷新 / 出错重试），缓存还没落地时共用同一次请求
  // —— 否则每次启动都会把官方目录重复拉 2–3 遍
  let zenCatalogInFlight = null
  const ZEN_CATALOG_TTL_MS = 10 * 60 * 1000
  const fetchZenCatalog = async () => {
    const now = Date.now()
    try {
      const res = await fetch('https://opencode.ai/zen/v1/models', {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      const json = await res.json()
      const list = Array.isArray(json?.data) ? json.data : []
      const data = list
        .map((m) => ({
          id: String(m?.id || ''),
          name: String(m?.name || m?.id || ''),
          // 零价 = 输入与输出单价都是 0（缓存读写价另算，不影响「能不能白嫖」）
          free: m?.cost?.text?.input?.price === 0 && m?.cost?.text?.output?.price === 0,
          tools: m?.capabilities?.tools?.supported === true,
          reasoning: m?.capabilities?.reasoning?.supported === true,
          vision: Array.isArray(m?.modalities?.input)
            ? m.modalities.input.some((x) => typeof x === 'string' && x.startsWith('image/'))
            : false,
          context: typeof m?.limit?.context === 'number' ? m.limit.context : null,
        }))
        .filter((m) => m.id)
      zenCatalogCache = { at: now, data }
      debugLog(`[zen] 官方目录 ${data.length} 个模型，其中零价 ${data.filter((m) => m.free).length} 个`)
      return { ok: true, data }
    } catch (e) {
      debugError('[zen] 拉取官方目录失败:', e?.message || e)
      return { ok: false, error: e?.message || String(e) }
    }
  }
  ipcMain.handle('native:zenCatalog', async () => {
    const now = Date.now()
    if (zenCatalogCache.data && now - zenCatalogCache.at < ZEN_CATALOG_TTL_MS) {
      return { ok: true, data: zenCatalogCache.data, cached: true }
    }
    if (!zenCatalogInFlight) {
      zenCatalogInFlight = fetchZenCatalog().finally(() => {
        zenCatalogInFlight = null
      })
    }
    return zenCatalogInFlight
  })
}

app.whenReady().then(async () => {
  // Windows 通知要靠 AppUserModelID 关联到应用，否则通知中心里显示成 "electron"，
  // 点击也不会聚焦我们的窗口（桌面通知是托盘后台跑的必备反馈）
  if (process.platform === 'win32') {
    try {
      app.setAppUserModelId('com.shdwzh.xiake')
    } catch (e) {
      debugError('设置 AppUserModelId 失败:', e.message)
    }
  }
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
    let rawPath
    try {
      rawPath = decodeURIComponent(url.pathname)
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
    // pathname 以 / 开头（如 /dist/index.html），去掉前导 / 避免 Windows 上被当绝对路径
    const filePath = path.normalize(rawPath.replace(/^\//, ''))
    const baseDir = path.join(__dirname, '..')
    const distDir = path.resolve(baseDir, 'dist')
    const resolved = path.resolve(baseDir, filePath)

    debugLog(`protocol: ${request.url} → ${resolved}`)

    // 仅允许访问 dist/ 目录下的前端产物，阻止路径穿越与暴露 electron/、opencode-dist/、日志等文件
    if (resolved !== distDir && !resolved.startsWith(distDir + path.sep)) {
      debugError(`protocol: BLOCKED path outside dist: ${resolved}`)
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
    debugLog('createTray...')
    createTray()

    // === 窗口控制 IPC（自绘三按钮调用，挂在 app 级别避免 activate 二次注册） ===
    ipcMain.handle('window:minimize', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
    })
    ipcMain.handle('window:maximize', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return false
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
      return mainWindow.isMaximized()
    })
    ipcMain.handle('window:close', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
    })

    // 桌面通知：托盘后台运行时，任务完成/失败要能弹出来提醒用户
    ipcMain.handle('notify', (_e, payload) => {
      try {
        if (!Notification.isSupported()) return { ok: false, error: '系统不支持通知' }
        const title = typeof payload?.title === 'string' ? payload.title : '暇客'
        const body = typeof payload?.body === 'string' ? payload.body : ''
        const n = new Notification({ title, body })
        n.on('click', () => showMainWindow())
        n.show()
        return { ok: true }
      } catch (e) {
        debugError('[notify] 发送桌面通知失败:', e.message)
        return { ok: false, error: e.message }
      }
    })
    ipcMain.handle('window:isMaximized', () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false))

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
    } else {
      // 窗口还在（可能被缩到托盘了）→ 唤回前台
      showMainWindow()
    }
  })
})

// 清理所有资源（退出时调用）。
// stopHost 是异步的：必须等内核宿主真正停下来再关数据库，否则内核还可能在写库，
// 退出时抛错或留下未落盘的数据。用 Promise 单例保证只跑一次。
let cleanupPromise = null
// 停宿主的最长等待：内核 dispose 偶发卡住（等事件流 / 库锁），绝不能让它挡住退出
const HOST_STOP_TIMEOUT_MS = 3000
function cleanupAll() {
  if (cleanupPromise) return cleanupPromise
  cleanupPromise = (async () => {
    const cleanupStartedAt = Date.now()
    // 1. 收掉托盘（退出后不留残影）
    try { if (tray) { tray.destroy(); tray = null } } catch {}

    // 2. 停止 OpenCode SDK 宿主（进程内无子进程，但要等它真的停下；超时照常继续）
    //    用 shutdown 而不是 stopHost：退出流程里不能再有内核被自愈逻辑重建出来
    let timer = null
    try {
      await Promise.race([
        opencodeHost.shutdown(),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            debugError(`停止内核宿主超时（${HOST_STOP_TIMEOUT_MS}ms），继续退出`)
            resolve()
          }, HOST_STOP_TIMEOUT_MS)
        }),
      ])
    } catch (e) {
      debugError('停止内核宿主失败:', e)
    } finally {
      if (timer) clearTimeout(timer)
    }

    // 3. 关闭数据库（必须排在宿主停止之后）
    try { closeDatabase() } catch {}

    debugLog(`cleanupAll 完成，总耗时 ${Date.now() - cleanupStartedAt}ms`)

    // 4. 刷出并关闭文件日志流（带 150ms 上限兜底，不拖慢 app.exit(0)）
    if (logStream) {
      const stream = logStream
      logStream = null
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 150)
        t.unref?.()
        try {
          stream.end(() => {
            clearTimeout(t)
            resolve()
          })
        } catch {
          clearTimeout(t)
          resolve()
        }
      })
    }
  })()
  return cleanupPromise
}

app.on('window-all-closed', () => {
  // macOS 惯例：窗口全关但应用留着（点 Dock 图标再唤回）—— 只在**不是**退出流程时保留
  if (process.platform === 'darwin' && !isQuitting) return
  // 其余情况一律真退出：退出流程已经置了 isQuitting 时也必须走到 app.quit()，
  // 否则会留下「窗口没了、托盘已销毁、进程还在」的僵尸态（2026-12-06 真机踩过）
  isQuitting = true
  cleanupAll().then(() => exitApp())
})

app.on('before-quit', (e) => {
  if (isQuitting) return
  // Cmd+Q / 自动更新 quitAndInstall 都是程序化退出：静默、不弹框，
  // 但必须等内核宿主停下来再退 —— 否则内核库可能留 WAL / 未落盘就消失
  // （自动更新同样适用：安装器已经在等我们退出，清理最多拖 3 秒）
  e.preventDefault()
  isQuitting = true
  debugLog(`before-quit: 程序化退出（自动更新=${isUpdating}），先清理再退`)
  cleanupAll().then(() => exitApp())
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
    updaterState = { status: 'available', version: info.version, percent: 0 }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:available', { version: info.version })
    }
  })

  autoUpdater.on('download-progress', (progress) => {
    updaterState = {
      status: 'downloading',
      version: updaterState.version,
      percent: Math.round(progress.percent || 0),
    }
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
    hasDownloadedUpdate = true
    updaterState = { status: 'downloaded', version: info.version, percent: 100 }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:downloaded', { version: info.version })
    }
  })

  autoUpdater.on('error', (err) => {
    console.warn('[updater] Error:', err?.message || err)
    if (updaterState.status !== 'downloaded') {
      updaterState = { status: 'error', version: updaterState.version, percent: updaterState.percent }
    }
  })

  // 延迟 5 秒后检查更新（避免启动时阻塞）
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(err => {
      console.warn('[updater] checkForUpdates failed:', err?.message || err)
    })
  }, 5000)
}

// IPC: 查询当前自动更新状态（供懒挂载的关于页同步后台下载进度/已完成状态）
ipcMain.handle('updater:status', () => {
  return { ...updaterState }
})

// IPC: 手动检查更新
ipcMain.handle('updater:check', async () => {
  if (!autoUpdater) return { available: false, error: 'electron-updater 不可用' }
  try {
    const result = await autoUpdater.checkForUpdates()
    // electron-updater 在已是最新版时也会返回 updateInfo（为当前版本），必须判 isUpdateAvailable
    const available = !!result?.isUpdateAvailable
    return { available, version: available ? (result?.updateInfo?.version || null) : null }
  } catch (err) {
    return { available: false, error: err?.message || String(err) }
  }
})

// IPC: 安装已下载的更新
ipcMain.handle('updater:install', async () => {
  if (!autoUpdater) return
  // 先完成停宿主与关库清理，再拉起安装器，防止安装器在 DB 未关闭时覆写文件
  isQuitting = true
  isUpdating = true
  await cleanupAll()
  const forceExit = setTimeout(() => app.exit(0), 2000)
  forceExit.unref?.()
  autoUpdater.once?.('error', () => app.exit(0))
  try {
    autoUpdater.quitAndInstall()
  } catch (e) {
    debugError('updater:install quitAndInstall failed:', e)
    app.exit(0)
  }
})
