// 应用改名会换掉 Chromium profile 目录（%APPDATA%/<app 名>）。
// safeStorage 在 Windows 上把主密钥放在 profile 的 Local State（DPAPI 加密）里，
// 目录一换 = 主密钥一换 → 旧库 apiKeys.encrypted 里的密文全部解不开，且 readEncryptedMap
// 会把解密失败静默当成「没配过」，用户看到的是所有 Provider 突然变空白。
//
// 修法：Chromium 读盘之前（main.cjs 顶层，app.whenReady 之前），
// 新 profile 还没有 Local State 时，从旧 profile 复制这一份（约 490 字节）。
// 只搬 Local State，不搬缓存/IndexedDB，避免把旧垃圾一起带进来。
const fs = require('fs')
const path = require('path')

const LOCAL_STATE = 'Local State'

// 返回 { adopted, reason, source? }，纯文件操作，方便单测注入临时目录
function adoptLegacySafeStorageState({ userData, appData, legacyProfileNames }) {
  if (!userData || !appData) return { adopted: false, reason: 'bad-args' }
  const target = path.join(userData, LOCAL_STATE)
  const names = Array.isArray(legacyProfileNames) ? legacyProfileNames : []

  // 新 profile 已经有自己的主密钥：绝不覆盖。覆盖会弄丢用户改名后重新填过的 Key
  if (fs.existsSync(target)) return { adopted: false, reason: 'target-exists' }

  let source = null
  for (const name of names) {
    if (!name) continue
    const candidate = path.join(appData, name, LOCAL_STATE)
    if (fs.existsSync(candidate)) {
      source = candidate
      break
    }
  }
  if (!source) return { adopted: false, reason: 'no-legacy' }

  try {
    fs.mkdirSync(userData, { recursive: true })
    fs.copyFileSync(source, target)
    return { adopted: true, reason: 'copied', source }
  } catch (e) {
    return { adopted: false, reason: 'copy-failed', error: e.message }
  }
}

module.exports = { adoptLegacySafeStorageState, LOCAL_STATE }
