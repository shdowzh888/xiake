// 暇客 Xiake — Electron Main Process
// 数据库服务：SQLite 初始化 + 受控 schema 迁移
//
// 驱动说明：原来用 better-sqlite3（原生模块）。v13 起不再发布 Electron 预编译，
// 而 Electron 45 内置的 node:sqlite（Node 24）能力已完全覆盖本应用的使用面
// （exec / prepare.get/all/run / PRAGMA / 事务），故迁移到内置驱动：
// - 不再有原生模块 → 构建无需预编译/编译器，CI 与本地一致
// - 数据文件格式不变，老库直接打开
// 兼容层：better-sqlite3 的 db.pragma(source, {simple}) 与 db.transaction(fn)
// 两个惯用法在 initDatabase 里以同签名补回，消费方（secret.cjs 等）无需改动。

const { DatabaseSync } = require('node:sqlite')
const path = require('path')
const os = require('os')
const fs = require('fs')

let db

// ────────────────────────────────────────────────────────────
// 数据目录
// 2026-12-06 起目录名 ~/.mimocode → ~/.xiake，DB 文件 mimo-code.db → xiake.db。
// 迁移只在「旧目录存在且新目录不存在」时跑一次；任何一步失败都回退旧目录 / 旧文件名，
// 宁可留着旧名字，也绝不丢用户数据（DB、加密 Key、内核库都在里面）。
// ────────────────────────────────────────────────────────────
const DATA_DIR_NAME = '.xiake'
const LEGACY_DATA_DIR_NAME = '.mimocode'
const DB_NAME = 'xiake.db'
const LEGACY_DB_NAME = 'mimo-code.db'

let resolvedDataDir = null
let resolvedDbName = null

// 纯函数：给定 home 目录做一次迁移，返回最终该用哪个目录（便于单测注入临时目录）
function migrateLegacyDataDir(home) {
  const legacy = path.join(home, LEGACY_DATA_DIR_NAME)
  const target = path.join(home, DATA_DIR_NAME)
  const result = { dir: target, moved: false, reason: 'no-legacy' }

  if (!fs.existsSync(legacy)) return result
  if (fs.existsSync(target)) {
    result.reason = 'target-exists'
    console.warn(`[db] 新数据目录已存在，旧目录保留不动: ${legacy}`)
    return result
  }

  try {
    fs.renameSync(legacy, target)
    result.reason = 'renamed'
  } catch (e) {
    // 跨卷 / 被占用：先复制到同级临时目录再原子改名，避免半途失败留下残缺的 ~/.xiake
    const staging = path.join(home, `${DATA_DIR_NAME}.migrating-${process.pid}`)
    try {
      if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true })
      fs.cpSync(legacy, staging, { recursive: true })
      fs.renameSync(staging, target)
      result.reason = 'copied'
      console.warn(`[db] 目录改名失败（${e.message}），已复制到 ${target}，旧目录保留`)
    } catch (e2) {
      try { if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true }) } catch {}
      console.error(`[db] 数据目录迁移失败，继续使用旧目录 ${legacy}: ${e2.message}`)
      result.dir = legacy
      result.reason = 'migrate-failed'
      return result
    }
  }
  result.moved = true

  // DB 文件改名：journal_mode = WAL，必须把 -wal / -shm 侧车一起搬，
  // 任一文件失败则回滚已改名的文件，绝不让主库与旧 WAL 分离
  const from = path.join(target, LEGACY_DB_NAME)
  const to = path.join(target, DB_NAME)
  if (fs.existsSync(from) && !fs.existsSync(to)) {
    const movedFiles = []
    try {
      for (const suffix of ['', '-wal', '-shm']) {
        const src = from + suffix
        if (!fs.existsSync(src)) continue
        const dst = to + suffix
        fs.renameSync(src, dst)
        movedFiles.push([dst, src])
      }
    } catch (e) {
      console.error(`[db] DB 文件改名失败，回滚保留旧文件名: ${e.message}`)
      for (const [dst, src] of movedFiles.reverse()) {
        try { fs.renameSync(dst, src) } catch {}
      }
    }
  }
  return result
}

function getDataDir() {
  if (!resolvedDataDir) {
    const r = migrateLegacyDataDir(os.homedir())
    resolvedDataDir = r.dir
    if (r.moved) console.log(`[db] 数据目录已迁移到 ${r.dir}（${r.reason}）`)
  }
  return resolvedDataDir
}

// DB 文件名按实际存在情况解析：改名失败或目录回退时继续用旧文件名，绝不静默开新库
function getDbName() {
  if (!resolvedDbName) {
    const dir = getDataDir()
    if (fs.existsSync(path.join(dir, DB_NAME))) resolvedDbName = DB_NAME
    else if (fs.existsSync(path.join(dir, LEGACY_DB_NAME))) resolvedDbName = LEGACY_DB_NAME
    else resolvedDbName = DB_NAME
  }
  return resolvedDbName
}

// 仅供单测重置缓存
function resetDataDirCache() {
  resolvedDataDir = null
  resolvedDbName = null
}

function getDbPath() {
  return path.join(getDataDir(), getDbName())
}

// better-sqlite3 兼容层：
// - db.pragma(source, { simple })  → PRAGMA 语句，simple 时取标量
// - db.transaction(fn)             → BEGIN/COMMIT/ROLLBACK 包装（保持原签名可传参）
function attachCompat(db) {
  db.pragma = (source, opts) => {
    const row = db.prepare(`PRAGMA ${source}`).get()
    if (opts?.simple) {
      const v = row ? Object.values(row)[0] : undefined
      return v
    }
    return row
  }
  db.transaction = (fn) => (...args) => {
    db.exec('BEGIN')
    try {
      const result = fn(...args)
      db.exec('COMMIT')
      return result
    } catch (e) {
      try { db.exec('ROLLBACK') } catch {}
      throw e
    }
  }
}

// ────────────────────────────────────────────────────────────
// Migration registry
// 索引 = PRAGMA user_version 目标值；每个函数把库从 i 升到 i+1
// 只追加，不修改：发布过的 migration 不允许再改
// ────────────────────────────────────────────────────────────
const MIGRATIONS = [
  // 0 -> 1: 初始 schema
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        model TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'xiake',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        system_prompt TEXT
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        model TEXT,
        provider TEXT,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS api_keys (
        provider TEXT PRIMARY KEY,
        key TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        auth_type TEXT NOT NULL,
        api_key TEXT,
        bootstrap_url TEXT,
        enabled INTEGER DEFAULT 1,
        config TEXT
      );

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        command TEXT,
        args TEXT,
        url TEXT,
        env TEXT,
        enabled INTEGER DEFAULT 1,
        status TEXT DEFAULT 'stopped'
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)

    // providers 表在 migration 2→3 整表删除，这里不再预置任何 provider；
    // defaultModel / defaultProvider 两个旧预置键全代码无读取方（已核实），也不再写入
    db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('first-launch', 'true')`).run()
  },
  // 1 -> 2: 添加索引加速消息查询
  (db) => {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_messages_conv_timestamp ON messages(conversation_id, timestamp);
    `)
  },
  // 2 -> 3: 清理废弃表
  // （v1.5 当时）聊天数据在旧 fork 内核 serve 侧，设置走 settings 表，API key 走 secret.cjs 的加密键。
  // 以下五张表是旧直连时代遗留，全代码无任何读写（已核实），DROP 掉减少困惑。
  // 注意：fresh install 仍会先建表（migration 0/1）再在此 DROP —— append-only 规则下
  // 不改已发布 migration，这点一次性浪费可接受。
  (db) => {
    db.exec(`
      DROP INDEX IF EXISTS idx_messages_conv_timestamp;
      DROP INDEX IF EXISTS idx_messages_conversation_id;
      DROP TABLE IF EXISTS messages;
      DROP TABLE IF EXISTS conversations;
      DROP TABLE IF EXISTS api_keys;
      DROP TABLE IF EXISTS mcp_servers;
      DROP TABLE IF EXISTS providers;
    `)
    console.log('[db] Dropped legacy tables: messages, conversations, api_keys, mcp_servers, providers')
  },
  // 3 -> 4: 清理孤儿设置键
  // MCP 视图已改为读写 ~/.config/opencode/opencode.jsonc 的 mcp 字段（见 services/mcpConfig.cjs），
  // settings 表里的 mcpServers 键不再有任何读写方，属残留数据。
  (db) => {
    const r = db.prepare(`DELETE FROM settings WHERE key = 'mcpServers'`).run()
    const n = r && typeof r.changes === 'number' ? r.changes : 0
    if (n > 0) console.log(`[db] Removed orphan settings key: mcpServers (${n} row)`)
  },
  // 4 -> 5: 清掉旧版预置的死设置键（defaultModel / defaultProvider）
  // 这两个键只在 migration 0 写入，全代码无任何读取方（已核实）；旧库里残留的值一并删掉。
  (db) => {
    const r = db.prepare(`DELETE FROM settings WHERE key IN ('defaultModel','defaultProvider')`).run()
    const n = r && typeof r.changes === 'number' ? r.changes : 0
    if (n > 0) console.log(`[db] Removed legacy settings keys: defaultModel/defaultProvider (${n} row)`)
  },
  // 后续 migration 在此 push：
  //   (db) => { db.exec('ALTER TABLE ... ADD COLUMN ...') }
]

function runMigrations(db) {
  const current = db.pragma('user_version', { simple: true })
  if (current >= MIGRATIONS.length) return

  console.log(`[db] Migrating schema: v${current} -> v${MIGRATIONS.length}`)
  // 在事务中跑所有 pending migration，失败则整体回滚
  const runAll = db.transaction(() => {
    for (let v = current; v < MIGRATIONS.length; v++) {
      MIGRATIONS[v](db)
      db.exec(`PRAGMA user_version = ${v + 1}`)
      console.log(`[db]   migrated to v${v + 1}`)
    }
  })
  runAll()
}

function initDatabase() {
  const dir = getDataDir()
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }

  const dbPath = getDbPath()
  db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  attachCompat(db)

  runMigrations(db)
  return db
}

function getDb() {
  return db
}

function closeDatabase() {
  if (db) {
    db.close()
    db = null
  }
}

module.exports = { initDatabase, getDb, closeDatabase, getDataDir, migrateLegacyDataDir, resetDataDirCache }
