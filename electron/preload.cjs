const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  // === OpenCode v2 引擎（SDK 进程内宿主，事件经主进程翻译后桥接）===
  engine: {
    ensureHost: () => ipcRenderer.invoke('engine:ensureHost'),
    stopHost: () => ipcRenderer.invoke('engine:stopHost'),
    sessionList: (opts) => ipcRenderer.invoke('engine:session:list', opts),
    sessionDiff: (args) => ipcRenderer.invoke('engine:session:diff', args),
    sessionCreate: (opts) => ipcRenderer.invoke('engine:session:create', opts),
    sessionGet: (sessionID) => ipcRenderer.invoke('engine:session:get', sessionID),
    sessionUpdate: (sessionID, data) => ipcRenderer.invoke('engine:session:update', sessionID, data),
    sessionDelete: (sessionID) => ipcRenderer.invoke('engine:session:delete', sessionID),
    sessionPrompt: (args) => ipcRenderer.invoke('engine:session:prompt', args),
    sessionAbort: (sessionID) => ipcRenderer.invoke('engine:session:abort', sessionID),
    sessionMessages: (sessionID) => ipcRenderer.invoke('engine:session:messages', sessionID),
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
    openFile: (filters) => ipcRenderer.invoke('native:openFile', filters),
    showItemInFolder: (path) => ipcRenderer.invoke('native:showItemInFolder', path),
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
