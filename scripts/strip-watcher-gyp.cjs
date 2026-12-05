// @electron/rebuild 会把 @parcel/watcher 当原生模块用 node-gyp 重编译（需要 VS 编译环境），
// 但 watcher 的运行时实际走 @parcel/watcher-win32-x64 的 N-API 预编译 —— N-API 跨 Node/Electron
// ABI 稳定，无需重编译。这里把 binding.gyp 改名让 rebuild 跳过它。
// （挂载为 postinstall：npm i / npm ci 之后、electron-builder 构建之前执行）
const fs = require('fs')
const path = require('path')

const gyp = path.join(__dirname, '..', 'node_modules', '@parcel', 'watcher', 'binding.gyp')
const disabled = gyp + '.disabled-by-xiake'

try {
  if (fs.existsSync(gyp)) {
    fs.renameSync(gyp, disabled)
    console.log('[strip-watcher-gyp] binding.gyp 已改名，@electron/rebuild 将跳过 @parcel/watcher')
  }
} catch (e) {
  console.warn('[strip-watcher-gyp] 跳过（不影响构建）:', e.message)
}
