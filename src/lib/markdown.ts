// Markdown 解析（marked + DOMPurify）
//
// 单独成模块是为了让这两个库（合计约 180 KB 原始体积）能被 Vite 拆成独立 chunk：
// ChatView 是默认视图、启动即加载，原先它把 marked + DOMPurify 一起拖进主 chunk，
// 首屏要为一个「会话里可能还没有任何消息」的场景提前付出解析代价。
//
// 这里是动态导入的入口：调用方先 await loadMarkdown() 拿到解析器，
// 再用它做同步解析（渲染路径仍是同步的，不引入异步渲染的复杂度）。

export type MarkdownParser = (content: string) => string

let parserPromise: Promise<MarkdownParser> | null = null
// 已就绪的解析器本体：组件首帧可以直接同步取到，
// 不用等 useEffect 跑完 —— 否则首帧必然是未渲染的 markdown 原文
let readyParser: MarkdownParser | null = null

/** 真正去加载一次解析器 */
async function loadParserOnce(): Promise<MarkdownParser> {
  const [{ marked }, { default: DOMPurify }] = await Promise.all([
    import('marked'),
    import('dompurify'),
  ])
  // DOMPurify 在没有 DOM 的环境（Node / 测试）只导出工厂函数，没有 sanitize。
  // 真机（浏览器 / Electron 渲染层）一定有；这里显式判掉，
  // 免得解析器「就绪」后一调用就抛，把整条消息渲染崩掉。
  if (typeof DOMPurify?.sanitize !== 'function') {
    throw new Error('DOMPurify 不可用：当前环境没有 DOM')
  }
  marked.setOptions({ gfm: true, breaks: true })
  // DOMPurify 默认会剥离 target 属性，且 marked 不给 <a> 加 target="_blank"；
  // Electron 主进程 will-navigate 拦截所有外部跳转，仅 target="_blank" 会走 setWindowOpenHandler 打开系统浏览器。
  // 用 hook 只给 http(s)/mailto 链接补上 target="_blank" rel="noopener noreferrer"
  const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
  DOMPurify.removeAllHooks()
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName !== 'A') return
    const href = node.getAttribute('href')
    if (!href) return
    try {
      const parsed = new URL(href)
      if (SAFE_LINK_PROTOCOLS.has(parsed.protocol)) {
        node.setAttribute('target', '_blank')
        node.setAttribute('rel', 'noopener noreferrer')
      }
    } catch {
      // 相对路径或锚点不加 target="_blank"
    }
  })
  return (content: string) => DOMPurify.sanitize(marked.parse(content) as string, { ADD_ATTR: ['target'] })
}

/** 加载失败后的重试节奏（累计约 6 秒窗口） */
const RETRY_DELAYS_MS = [0, 500, 1500, 4000]

/**
 * 带重试地加载解析器。
 * 不重试的话这条消息会一直停在「纯文本降级」上：
 * 组件的 effect 只跑一次，用户不切会话、不重载，markdown 就再也回不来了。
 */
async function loadParserWithRetry(): Promise<MarkdownParser> {
  // 没有 DOM 就没有 DOMPurify —— 环境问题，重试无意义，直接失败
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('DOMPurify 不可用：当前环境没有 DOM')
  }
  let lastErr: unknown
  for (const delay of RETRY_DELAYS_MS) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay))
    try {
      const fn = await loadParserOnce()
      readyParser = fn
      return fn
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr
}

/**
 * 加载 markdown 解析器（并发调用共用同一个 Promise）。
 * 解析器就绪后返回的是一个同步函数：调用方拿到它就能直接 parse，不阻塞渲染。
 */
export function loadMarkdown(): Promise<MarkdownParser> {
  if (parserPromise) return parserPromise
  const p = loadParserWithRetry()
  parserPromise = p
  // 失败后清掉缓存：解析器不可用不该让整个会话永久降级成纯文本，下次还能重试
  p.catch(() => {
    if (parserPromise === p) {
      parserPromise = null
      readyParser = null
    }
  })
  return p
}

/**
 * 取当前已就绪的解析器（同步）。
 * 组件用它在首帧就决定「渲染排版好的 HTML 还是先不渲染」——
 * useEffect 里再取就晚了一帧，那一帧会闪出 markdown 原文。
 */
export function getMarkdownParser(): MarkdownParser | null {
  return readyParser
}

/**
 * 预热：在用户真正看到消息之前就把解析器拉下来。
 * 首屏渲染通常没有消息，等到真有内容再加载会看到明显的延迟；
 * 挂载即预热（不用 requestIdleCallback —— 窗口未获焦时 rIC 会被节流甚至迟迟不触发）。
 */
export function preloadMarkdown(): void {
  if (parserPromise) return
  void loadMarkdown().catch(() => {
    // 预热失败不致命：loadMarkdown 内部已清掉缓存，真正解析时会再试一次
  })
}
