// 把 @opencode/sdk 整树打包为单文件 ESM（opencode-dist/sdk.mjs）
//
// 为什么不直接动态 import SDK：
// 1. SDK 是 ESM-only，Electron 主进程（CJS + asar）动态 import asar 内 ESM 有已知缺陷
// 2. SDK 产线用了较新 V8 语法，esbuild 打包成单文件并做语法降级（target node20）
// 产物放 opencode-dist（已配置 asarUnpack），宿主从真实文件系统绝对路径加载
//
// SDK 用到的 Node 新 API（node:sqlite 的 backup、node:module 的 registerHooks）在当前运行时
// （Electron 45 / Node 24）已原生提供，bundle 里是真实的 ESM import，不需要内置模块垫片
// （垫片是 Electron 35 / Node 22 时代的过渡方案，已随运行时升级移除）
//
// 原生/不可用模块用 stub 插件顶替（宿主用不到对应功能，用到时也会得到可理解的错误）

const esbuild = require('esbuild')
const fs = require('fs')
const path = require('path')

const entry = path.join(__dirname, '..', 'node_modules', '@opencode', 'sdk', 'dist', 'index.js')
const outfile = path.join(__dirname, '..', 'opencode-dist', 'sdk.mjs')

// 这些包在打包产物中以 stub 形式存在：
// - @parcel/watcher：文件监视（N-API 原生），嵌入宿主不使用
// - ffi-rs / @lydell/node-pty：原生 FFI/PTY，宿主不提供终端能力（v1.7 起终端已下线）
// - @anthropic-ai/claude-agent-sdk：可选依赖，npm 树里不存在
const STUBBED = [
  '@parcel/watcher',
  'ffi-rs',
  '@lydell/node-pty',
  '@anthropic-ai/claude-agent-sdk',
]

const IMPORT_RE = /import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g
const SCAN_EXT = /\.(js|mjs|cjs)$/
const SCAN_ROOTS = [
  'node_modules/@opencode',
  'node_modules/@ff-labs',
  'node_modules/@lydell',
  'node_modules/@effect',
]

// 扫描源码里对指定模块的具名导入（供 stub / 垫片生成对应 export）
function collectNamedImports(specFilter, exts) {
  const names = new Set()
  const walk = (d) => {
    let entries
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const f of entries) {
      const p = path.join(d, f.name)
      if (f.isDirectory()) walk(p)
      else if (exts.test(f.name)) {
        let src
        try { src = fs.readFileSync(p, 'utf8') } catch { continue }
        for (const m of src.matchAll(IMPORT_RE)) {
          const spec = m[2]
          if (!specFilter(spec)) continue
          for (let n of m[1].split(',')) {
            n = n.trim().split(' as ')[0].trim()
            if (n && /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(n)) names.add(n)
          }
        }
      }
    }
  }
  for (const root of SCAN_ROOTS) {
    const absRoot = path.join(__dirname, '..', root)
    if (fs.existsSync(absRoot)) walk(absRoot)
  }
  return [...names]
}

const stubPlugin = {
  name: 'native-stubs',
  setup(build) {
    const namesByPkg = {}
    for (const pkg of STUBBED) {
      namesByPkg[pkg] = collectNamedImports(
        (spec) => spec === pkg || spec.startsWith(pkg + '/'),
        SCAN_EXT,
      )
    }
    const summary = Object.fromEntries(Object.entries(namesByPkg).map(([k, v]) => [k, [...v]]))
    if (Object.keys(summary).length) {
      console.log('[build-sdk-bundle] stub 具名导出:', JSON.stringify(summary))
    }

    const pattern = new RegExp(
      '^(' + STUBBED.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(/.*)?$',
    )
    build.onResolve({ filter: pattern }, (args) => ({ path: args.path, namespace: 'native-stub' }))
    build.onLoad({ filter: /.*/, namespace: 'native-stub' }, (args) => {
      const pkgKey = STUBBED.find((s) => args.path === s || args.path.startsWith(s + '/'))
      const names = [...(namesByPkg[pkgKey ?? ''] ?? [])]
      const lines = [`// stub: ${args.path}（原生模块，嵌入宿主不提供）`, 'export default {}']
      if (names.length) lines.push(`export let ${names.join(', ')}`)
      return { contents: lines.join('\n') + '\n', loader: 'js' }
    })
  },
}

esbuild
  .build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    outfile,
    // 压缩空白与语法可把 sdk.mjs 瘦掉 ~40% 且缩短启动解析耗时；
    // 刻意不开启 minifyIdentifiers，保留类/函数名供 Effect 诊断与错误栈可读
    minifyWhitespace: true,
    minifySyntax: true,
    minifyIdentifiers: false,
    sourcemap: false,
    banner: { js: "import { createRequire as __xiakeCreateRequire } from 'module'; const require = __xiakeCreateRequire(import.meta.url);" },
    logLevel: 'warning',
    alias: { 'jsonc-parser': path.join(__dirname, '..', 'node_modules', 'jsonc-parser', 'lib', 'esm', 'main.js') },
    plugins: [stubPlugin],
  })
  .then((r) => {
    if (r.errors?.length) {
      console.error('[build-sdk-bundle] 打包有错误')
      process.exit(1)
    }
    // photon wasm：宿主经 OPENCODE_PHOTON_WASM_PATH 定位，asarUnpack 后必须是真实文件
    // （CI 干净检出没有 opencode-dist，必须在这里从依赖树拷入）
    const wasmSrc = path.join(__dirname, '..', 'node_modules', '@silvia-odwyer', 'photon-node', 'photon_rs_bg.wasm')
    const wasmDst = path.join(path.dirname(outfile), 'photon_rs_bg.wasm')
    if (fs.existsSync(wasmSrc)) {
      fs.copyFileSync(wasmSrc, wasmDst)
      console.log('[build-sdk-bundle] 已拷贝 photon wasm →', wasmDst)
    } else {
      console.error('[build-sdk-bundle] 找不到 photon wasm（@silvia-odwyer/photon-node）——宿主将无法加载')
      process.exit(1)
    }
    console.log('[build-sdk-bundle] 已生成', outfile)
  })
  .catch((e) => {
    console.error('[build-sdk-bundle] 失败:', e.message)
    process.exit(1)
  })
