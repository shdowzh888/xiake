const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  // === OpenCode v2 引擎（SDK 进程内宿主，事件经主进程翻译后桥接）===
  engine: {
    ensureHost: () => ipcRenderer.invoke('engine:ensureHost'),
    stopHost: () => ipcRenderer.invoke('engine:stopHost'),
    sessionList: (opts) => ipcRenderer.invoke('engine:session:list', opts),
    sessionDiff: (args) => ipcRenderer.invoke('engine:session:diff', args),
    sessionCreate: (opts) => ipcRenderer.invoke('engine:session:create', opts),
    sessionMove: (args) => ipcRenderer.invoke('engine:session:move', args),
    projectList: () => ipcRenderer.invoke('engine:project:list'),
    projectUpdate: (args) => ipcRenderer.invoke('engine:project:update', args),
    sessionGet: (sessionID) => ipcRenderer.invoke('engine:session:get', sessionID),
    sessionUpdate: (sessionID, data) => ipcRenderer.invoke('engine:session:update', sessionID, data),
    sessionDelete: (sessionID) => ipcRenderer.invoke('engine:session:delete', sessionID),
    sessionPrompt: (args) => ipcRenderer.invoke('engine:session:prompt', args),
    sessionAbort: (sessionID) => ipcRenderer.invoke('engine:session:abort', sessionID),
    sessionMessages: (sessionID, opts) => ipcRenderer.invoke('engine:session:messages', sessionID, opts),
    sessionInboxList: (sessionID) => ipcRenderer.invoke('engine:session:inbox:list', sessionID),
    sessionInboxCancel: (args) => ipcRenderer.invoke('engine:session:inbox:cancel', args),
    sessionRevertStage: (args) => ipcRenderer.invoke('engine:session:revert:stage', args),
    sessionRevertClear: (sessionID) => ipcRenderer.invoke('engine:session:revert:clear', sessionID),
    sessionRevertCommit: (sessionID) => ipcRenderer.invoke('engine:session:revert:commit', sessionID),
    sessionFormList: (sessionID) => ipcRenderer.invoke('engine:session:form:list', sessionID),
    sessionFormGet: (args) => ipcRenderer.invoke('engine:session:form:get', args),
    sessionFormReply: (args) => ipcRenderer.invoke('engine:session:form:reply', args),
    sessionFormCancel: (args) => ipcRenderer.invoke('engine:session:form:cancel', args),
    skills: () => ipcRenderer.invoke('engine:skills'),
    providers: () => ipcRenderer.invoke('engine:providers'),
    models: () => ipcRenderer.invoke('engine:models'),
    modelDefault: () => ipcRenderer.invoke('engine:modelDefault'),
    agents: () => ipcRenderer.invoke('engine:agents'),
    commands: () => ipcRenderer.invoke('engine:commands'),
    sessionCompact: (sessionID) => ipcRenderer.invoke('engine:sessionCompact', sessionID),
    sessionFork: (sessionID) => ipcRenderer.invoke('engine:sessionFork', sessionID),
    switchAgent: (sessionID, agent) => ipcRenderer.invoke('engine:switchAgent', sessionID, agent),
    sessionCommand: (args) => ipcRenderer.invoke('engine:sessionCommand', args),
    permissionReply: (args) => ipcRenderer.invoke('engine:permission:reply', args),
    permissionSavedList: () => ipcRenderer.invoke('engine:permission:saved:list'),
    permissionSavedRemove: (id) => ipcRenderer.invoke('engine:permission:saved:remove', id),
    // OpenCode 账号（device 登录）：凭据只落在应用自己的内核库
    accountStatus: () => ipcRenderer.invoke('engine:account:status'),
    accountLoginStart: () => ipcRenderer.invoke('engine:account:login:start'),
    accountLoginStatus: (attemptID) => ipcRenderer.invoke('engine:account:login:status', attemptID),
    accountLoginCancel: (attemptID) => ipcRenderer.invoke('engine:account:login:cancel', attemptID),
    accountLogout: () => ipcRenderer.invoke('engine:account:logout'),
    setAuth: (providerID, apiKey) => ipcRenderer.invoke('engine:setAuth', providerID, apiKey),
    syncKeys: (keys) => ipcRenderer.invoke('engine:syncKeys', keys),
    removeAuth: (providerID) => ipcRenderer.invoke('engine:removeAuth', providerID),
    // 内核配置（opencode.jsonc）通用读写：agents / commands / 其它根键
    configRead: () => ipcRenderer.invoke('engine:config:read'),
    configWrite: (text) => ipcRenderer.invoke('engine:config:write', { text }),
    agentSave: (input) => ipcRenderer.invoke('engine:config:agent:save', input),
    agentRemove: (name) => ipcRenderer.invoke('engine:config:agent:remove', name),
    commandSave: (input) => ipcRenderer.invoke('engine:config:command:save', input),
    commandRemove: (name) => ipcRenderer.invoke('engine:config:command:remove', name),
    syncConfig: (payload) => ipcRenderer.invoke('engine:sync-config', payload),
    mcpList: () => ipcRenderer.invoke('engine:mcp:list'),
    mcpSave: (server) => ipcRenderer.invoke('engine:mcp:save', server),
    mcpRemove: (name) => ipcRenderer.invoke('engine:mcp:remove', name),
    mcpStatus: () => ipcRenderer.invoke('engine:mcp:status'),
    mcpResources: () => ipcRenderer.invoke('engine:mcp:resources'),
    mcpConnect: (server) => ipcRenderer.invoke('engine:mcp:connect', server),
    mcpDisconnect: (server) => ipcRenderer.invoke('engine:mcp:disconnect', server),
    // 定时任务（内核自动化）：一次性 / 间隔 / cron / MCP 事件触发
    automation: {
      list: () => ipcRenderer.invoke('engine:automation:list'),
      create: (input) => ipcRenderer.invoke('engine:automation:create', input),
      get: (automationID) => ipcRenderer.invoke('engine:automation:get', automationID),
      pause: (automationID) => ipcRenderer.invoke('engine:automation:pause', automationID),
      resume: (automationID) => ipcRenderer.invoke('engine:automation:resume', automationID),
      run: (automationID) => ipcRenderer.invoke('engine:automation:run', automationID),
      delete: (automationID) => ipcRenderer.invoke('engine:automation:delete', automationID),
    },
    // 插件：安装 / 移除 / 启用靠改 opencode.jsonc 的 plugins 数组，内核负责装包与加载
    plugin: {
      list: () => ipcRenderer.invoke('engine:plugin:list'),
      check: () => ipcRenderer.invoke('engine:plugin:check'),
      update: (targets) => ipcRenderer.invoke('engine:plugin:update', targets),
      gui: (id) => ipcRenderer.invoke('engine:plugin:gui', id),
      config: () => ipcRenderer.invoke('engine:plugin:config'),
      install: (entry) => ipcRenderer.invoke('engine:plugin:install', entry),
      remove: (id) => ipcRenderer.invoke('engine:plugin:remove', id),
      setEnabled: (payload) => ipcRenderer.invoke('engine:plugin:setEnabled', payload),
    },
    // 后台任务 / 用量 / 权限规则 / 图片生成
    job: {
      list: () => ipcRenderer.invoke('engine:job:list'),
    },
    sessionStats: () => ipcRenderer.invoke('engine:session:stats'),
    usageLimits: () => ipcRenderer.invoke('engine:usage:limits'),
    permissionRules: () => ipcRenderer.invoke('engine:permission:rules'),
    permissionRuleSave: (rules) => ipcRenderer.invoke('engine:permission:rule:save', rules),
    generateImage: (input) => ipcRenderer.invoke('engine:generate:image', input),
    // 桌面通知（托盘后台运行时提醒用户）
    notify: (title, body) => ipcRenderer.invoke('notify', { title, body }),
    onEvent: (callback) => {
      const handler = (_event, payload) => callback(payload)
      ipcRenderer.on('engine:event', handler)
      return () => ipcRenderer.removeListener('engine:event', handler)
    },
  },

  // === 本地设置 ===
  settings: {
    get: (key) => ipcRenderer.invoke('settings:get', key),
    set: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  },

  // === API Key 加密存储（safeStorage）===
  secret: {
    getApiKey: (providerId) => ipcRenderer.invoke('secret:getApiKey', providerId),
    setApiKey: (providerId, plain) => ipcRenderer.invoke('secret:setApiKey', providerId, plain),
    deleteApiKey: (providerId) => ipcRenderer.invoke('secret:deleteApiKey', providerId),
    listApiKeyProviders: () => ipcRenderer.invoke('secret:listApiKeyProviders'),
    isEncryptionAvailable: () => ipcRenderer.invoke('secret:isEncryptionAvailable'),
  },

  // === 文件 I/O ===
  files: {
    readMemory: (type) => ipcRenderer.invoke('files:readMemory', type),
    writeMemory: (type, content) => ipcRenderer.invoke('files:writeMemory', type, content),
    readSkills: () => ipcRenderer.invoke('files:readSkills'),
    readSkill: (name) => ipcRenderer.invoke('files:readSkill', name),
    writeSkill: (name, content) => ipcRenderer.invoke('files:writeSkill', name, content),
    deleteSkill: (name) => ipcRenderer.invoke('files:deleteSkill', name),
    readAsDataUrl: (path) => ipcRenderer.invoke('files:readAsDataUrl', path),
    stat: (path) => ipcRenderer.invoke('files:stat', path),
  },

  // === 原生功能 ===
  native: {
    openDirectory: () => ipcRenderer.invoke('native:openDirectory'),
    pathExistsMany: (paths) => ipcRenderer.invoke('native:pathExistsMany', paths),
    openFile: (filters) => ipcRenderer.invoke('native:openFile', filters),
    showItemInFolder: (path) => ipcRenderer.invoke('native:showItemInFolder', path),
    zenCatalog: () => ipcRenderer.invoke('native:zenCatalog'),
    setZoomFactor: (factor) => ipcRenderer.invoke('native:setZoomFactor', factor),
    writeClipboard: (text) => ipcRenderer.invoke('native:writeClipboard', text),
    // 从 DataTransfer.files / clipboard File 拿到磁盘绝对路径
    // Electron 32+ 推荐 API，取代废弃的 file.path 属性
    // 截图等"无路径源"会返回空字符串，调用方需判空
    getPathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file) || ''
      } catch {
        return ''
      }
    },
  },

  // === 自动更新 ===
  updater: {
    status: () => ipcRenderer.invoke('updater:status'),
    check: () => ipcRenderer.invoke('updater:check'),
    install: () => ipcRenderer.invoke('updater:install'),
    onAvailable: (callback) => {
      const handler = (event, data) => callback(data)
      ipcRenderer.on('updater:available', handler)
      return () => ipcRenderer.removeListener('updater:available', handler)
    },
    onProgress: (callback) => {
      const handler = (event, data) => callback(data)
      ipcRenderer.on('updater:progress', handler)
      return () => ipcRenderer.removeListener('updater:progress', handler)
    },
    onDownloaded: (callback) => {
      const handler = (event, data) => callback(data)
      ipcRenderer.on('updater:downloaded', handler)
      return () => ipcRenderer.removeListener('updater:downloaded', handler)
    },
  },

  // === 平台标识（让渲染端区分 mac / win / linux 自绘 chrome） ===
  platform: process.platform,

  // === 窗口控制（frame:false 模式下渲染端调用） ===
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    onMaximizeChange: (callback) => {
      const handler = (event, isMax) => callback(isMax)
      ipcRenderer.on('window:maximize-change', handler)
      return () => ipcRenderer.removeListener('window:maximize-change', handler)
    },
  },
})
