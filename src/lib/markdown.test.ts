// markdown 解析器的动态加载
//
// 关注三点：
//   1. 动态 import 真的能加载（模块名写错 / 打包路径不对都是运行期才炸）
//   2. 并发调用共用同一个 Promise（不会重复下载、重复求值）
//   3. 失败要失败得明确，且不能把会话永久钉死在降级状态
//
// 注意：DOMPurify 需要 DOM，vitest 默认的 Node 环境没有 ——
// 所以这里断言「无 DOM 时明确拒绝」，完整解析路径由真机验证。

import { describe, it, expect } from 'vitest'
import { loadMarkdown, preloadMarkdown, getMarkdownParser, normalizeCodeLang, formatCodeBlockHtml } from './markdown'

describe('markdown 解析器加载', () => {
  it('并发调用共用同一个 Promise', () => {
    const a = loadMarkdown()
    const b = loadMarkdown()
    expect(a).toBe(b)
  })

  it('没有 DOM 时明确拒绝，而不是给一个调用即崩的解析器', async () => {
    // 拒绝信息来自守卫而不是「模块找不到」—— 说明动态 import 本身是通的
    await expect(loadMarkdown()).rejects.toThrow(/DOM/)
  })

  it('失败后可以重试（不会永久卡在同一个 rejected promise）', async () => {
    const first = loadMarkdown()
    await expect(first).rejects.toThrow(/DOM/)
    const second = loadMarkdown()
    expect(second).not.toBe(first)
  })

  it('预热失败不抛错', () => {
    expect(() => preloadMarkdown()).not.toThrow()
  })

  it('解析器不可用时 getMarkdownParser 返回 null（不会交出半成品解析器）', () => {
    expect(getMarkdownParser()).toBeNull()
  })
})

describe('代码块渲染与语言归一化', () => {
  it('常见别名归一化到 highlight.js 标准语言名', () => {
    expect(normalizeCodeLang('tsx')).toEqual({ display: 'tsx', hljsLang: 'typescript' })
    expect(normalizeCodeLang('py title=demo.py')).toEqual({ display: 'py', hljsLang: 'python' })
    expect(normalizeCodeLang('pwsh')).toEqual({ display: 'pwsh', hljsLang: 'powershell' })
    expect(normalizeCodeLang('')).toEqual({ display: 'text', hljsLang: '' })
  })

  it('输出带语言头与一键复制按钮的代码块并转义危险 HTML', () => {
    const html = formatCodeBlockHtml('<script>alert(1)</script>', 'html')
    expect(html).toContain('class="mc-code-block"')
    expect(html).toContain('data-code-copy="1"')
    expect(html).toContain('<span class="mc-code-lang">html</span>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>')
  })

  it('接入高亮回调时使用高亮输出，高亮异常时安全回退转义原文', () => {
    const ok = formatCodeBlockHtml('const x = 1', 'ts', () => '<span class="hljs-keyword">const</span> x = 1')
    expect(ok).toContain('language-typescript')
    expect(ok).toContain('<span class="hljs-keyword">const</span>')

    const fallback = formatCodeBlockHtml('a < b', 'ts', () => {
      throw new Error('boom')
    })
    expect(fallback).toContain('a &lt; b')
  })
})
