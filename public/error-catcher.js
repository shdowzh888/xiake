// 启动期白屏错误捕获 — 仅在 React 挂载完成前生效，挂载后由 src/main.tsx 摘除监听。
// 提取自 index.html 内联脚本：CSP 的 script-src 'self' 不允许内联脚本，故外置为独立文件。
// 必须保持普通脚本（非 module）且在 head 中同步执行 —— React 加载前先挂上钩子。
;(function () {
  window.__XIAKE_ERRORS__ = []
  var armed = true
  var bootTimer = null

  function renderError() {
    var el = document.getElementById('xiake-error')
    if (!el) return
    el.style.display = 'block'
    el.textContent = window.__XIAKE_ERRORS__.join('\n')
    var load = document.getElementById('xiake-loading')
    if (load) load.style.display = 'none'
  }

  function showError(msg) {
    if (!armed) return
    window.__XIAKE_ERRORS__.push(msg)
    if (document.getElementById('xiake-error')) {
      renderError()
    } else {
      window.addEventListener('DOMContentLoaded', renderError, { once: true })
    }
  }

  // 启动期仅捕获关键入口脚本/样式加载失败，绝不把页面内普通图片/媒体 404 或 CSP 拦截放大为全屏红屏
  function onCaptureError(e) {
    if (!armed) return
    var target = e && e.target
    if (target && target !== window) {
      var tag = String(target.tagName || '').toUpperCase()
      if (tag !== 'SCRIPT' && tag !== 'LINK') return
      showError(tag + ' ' + (target.src || target.href || '') + ' load failed')
      return
    }
    if (e && e.message) {
      showError('JS Error: ' + e.message + (e.filename ? '\n  at ' + e.filename + ':' + e.lineno + ':' + e.colno : ''))
    }
  }

  window.addEventListener('error', onCaptureError, true)

  // 3秒后如果 React 还没渲染（root 还是空的），显示诊断信息
  bootTimer = setTimeout(function () {
    if (!armed) return
    var root = document.getElementById('root')
    if (root && root.children.length === 0) {
      showError('React 未渲染 — root 元素为空\nUserAgent: ' + navigator.userAgent)
    }
  }, 3000)

  // React 启动后立刻撤掉启动期全屏红屏捕获，运行时错误交由 ViewErrorBoundary 与主进程日志处理
  window.__XIAKE_DISARM_ERROR_CATCHER__ = function () {
    armed = false
    window.removeEventListener('error', onCaptureError, true)
    if (bootTimer) {
      clearTimeout(bootTimer)
      bootTimer = null
    }
  }
})()
