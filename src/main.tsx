import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles/globals.css'

// 隐藏启动加载指示器并撤掉启动期全屏错误拦截（运行时错误交由 ViewErrorBoundary 处理）
const loadingEl = document.getElementById('xiake-loading')
if (loadingEl) loadingEl.style.display = 'none'
;(window as unknown as { __XIAKE_DISARM_ERROR_CATCHER__?: () => void }).__XIAKE_DISARM_ERROR_CATCHER__?.()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
