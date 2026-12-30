// Markdown 解析（marked + DOMPurify + highlight.js 轻量核心）
//
// 单独成模块是为了让解析与高亮依赖能被 Vite 拆成独立懒加载 chunk：
// ChatView 是默认视图、启动即加载，把 marked / DOMPurify / highlight.js 拆出去，
// 首屏不必为「会话里可能还没有任何消息」提前付出解析代价。
//
// 这里是动态导入的入口：调用方先 await loadMarkdown() 拿到解析器，
// 再用它做同步解析（渲染路径仍是同步的，不引入异步渲染的复杂度）。

export type MarkdownParser = (content: string) => string

let parserPromise: Promise<MarkdownParser> | null = null
// 已就绪的解析器本体：组件首帧可以直接同步取到，
// 不用等 useEffect 跑完 —— 否则首帧必然是未渲染的 markdown 原文
let readyParser: MarkdownParser | null = null

/** 基础 HTML 转义（用于未命中语言的高亮兜底与语言标签清洗） */
function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// 常见语言别名归一化（fenced code info string → highlight.js 注册名）
const LANG_ALIASES: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  rs: 'rust',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  yml: 'yaml',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  md: 'markdown',
  cs: 'csharp',
  'c#': 'csharp',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  h: 'c',
  dockerfile: 'dockerfile',
  docker: 'dockerfile',
  toml: 'ini',
  conf: 'ini',
  jsonc: 'json',
}

/** 清洗 fenced code 的语言标记（只保留首个词并映射到标准语言名） */
export function normalizeCodeLang(raw?: string): { display: string; hljsLang: string } {
  const token = (raw ?? '').trim().split(/\s+/)[0] ?? ''
  const lower = token.toLowerCase().replace(/[^a-z0-9_+#.-]/g, '')
  if (!lower) return { display: 'text', hljsLang: '' }
  return { display: lower, hljsLang: LANG_ALIASES[lower] ?? lower }
}

/**
 * 生成带顶部栏（语言标签 + 一键复制按钮）的代码块 HTML。
 * 导出供单测验证高亮、转义与按钮结构（无内联 JS，严格兼容 CSP）。
 */
export function formatCodeBlockHtml(
  code: string,
  rawLang: string | undefined,
  highlight?: (source: string, lang: string) => string | null,
): string {
  const { display, hljsLang } = normalizeCodeLang(rawLang)
  let rendered: string | null = null
  if (highlight && hljsLang) {
    try {
      rendered = highlight(code, hljsLang)
    } catch {
      rendered = null
    }
  }
  const safeCode = rendered ?? escapeHtmlAttr(code)
  const safeLang = escapeHtmlAttr(display)
  const langClass = hljsLang ? `hljs language-${escapeHtmlAttr(hljsLang)}` : 'hljs'
  return (
    `<div class="mc-code-block">` +
    `<div class="mc-code-header">` +
    `<span class="mc-code-lang">${safeLang}</span>` +
    `<button type="button" class="mc-code-copy" data-code-copy="1">复制</button>` +
    `</div>` +
    `<pre><code class="${langClass}">${safeCode}</code></pre>` +
    `</div>`
  )
}

/** 按需加载 highlight.js/lib/core 并只注册高频开发语言（全部留在 markdown 懒加载 chunk 内） */
async function loadHighlighter(): Promise<(source: string, lang: string) => string | null> {
  const [
    { default: hljs },
    javascript,
    typescript,
    python,
    rust,
    go,
    java,
    c,
    cpp,
    csharp,
    bash,
    powershell,
    json,
    yaml,
    xml,
    css,
    sql,
    markdown,
    diff,
    dockerfile,
    ini,
  ] = await Promise.all([
    import('highlight.js/lib/core'),
    import('highlight.js/lib/languages/javascript'),
    import('highlight.js/lib/languages/typescript'),
    import('highlight.js/lib/languages/python'),
    import('highlight.js/lib/languages/rust'),
    import('highlight.js/lib/languages/go'),
    import('highlight.js/lib/languages/java'),
    import('highlight.js/lib/languages/c'),
    import('highlight.js/lib/languages/cpp'),
    import('highlight.js/lib/languages/csharp'),
    import('highlight.js/lib/languages/bash'),
    import('highlight.js/lib/languages/powershell'),
    import('highlight.js/lib/languages/json'),
    import('highlight.js/lib/languages/yaml'),
    import('highlight.js/lib/languages/xml'),
    import('highlight.js/lib/languages/css'),
    import('highlight.js/lib/languages/sql'),
    import('highlight.js/lib/languages/markdown'),
    import('highlight.js/lib/languages/diff'),
    import('highlight.js/lib/languages/dockerfile'),
    import('highlight.js/lib/languages/ini'),
  ])

  const regs: [string, typeof javascript][] = [
    ['javascript', javascript],
    ['typescript', typescript],
    ['python', python],
    ['rust', rust],
    ['go', go],
    ['java', java],
    ['c', c],
    ['cpp', cpp],
    ['csharp', csharp],
    ['bash', bash],
    ['powershell', powershell],
    ['json', json],
    ['yaml', yaml],
    ['xml', xml],
    ['css', css],
    ['sql', sql],
    ['markdown', markdown],
    ['diff', diff],
    ['dockerfile', dockerfile],
    ['ini', ini],
  ]
  for (const [name, mod] of regs) {
    hljs.registerLanguage(name, mod.default)
  }

  // 超长代码块跳过词法高亮，避免单段几十 KB 日志卡主线程
  const MAX_HIGHLIGHT_LEN = 32_000
  return (source: string, lang: string) => {
    if (!lang || source.length > MAX_HIGHLIGHT_LEN || !hljs.getLanguage(lang)) return null
    return hljs.highlight(source, { language: lang, ignoreIllegals: true }).value
  }
}

/** 真正去加载一次解析器 */
async function loadParserOnce(): Promise<MarkdownParser> {
  const [{ Marked }, { default: DOMPurify }, highlight] = await Promise.all([
    import('marked'),
    import('dompurify'),
    loadHighlighter().catch(() => undefined),
  ])
  // DOMPurify 在没有 DOM 的环境（Node / 测试）只导出工厂函数，没有 sanitize。
  // 真机（浏览器 / Electron 渲染层）一定有；这里显式判掉，
  // 免得解析器「就绪」后一调用就抛，把整条消息渲染崩掉。
  if (typeof DOMPurify?.sanitize !== 'function') {
    throw new Error('DOMPurify 不可用：当前环境没有 DOM')
  }
  const markedInstance = new Marked({ gfm: true, breaks: true })
  markedInstance.use({
    renderer: {
      code({ text, lang }) {
        return formatCodeBlockHtml(text, lang, highlight)
      },
    },
  })
  // DOMPurify 默认会剥离所有原始 target 属性；afterSanitizeAttributes 在清理之后执行，
  // 无需 ADD_ATTR: ['target']，只需先剥离任意残留 target，再仅给白名单协议的 <a> 补上 target="_blank" rel="noopener noreferrer"
  const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
  DOMPurify.removeAllHooks()
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.hasAttribute('target')) node.removeAttribute('target')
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
  return (content: string) =>
    DOMPurify.sanitize(markedInstance.parse(content) as string, {
      ADD_ATTR: ['data-code-copy'],
    })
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
