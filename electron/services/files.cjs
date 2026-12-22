// 文件系统服务 — USER.md / MEMORY.md / SKILL 文件读写

const fs = require('fs')
const path = require('path')
const os = require('os')
const { getDataDir } = require('./database.cjs')

function getSkillsDir() {
  return path.join(getDataDir(), 'skills')
}

function readMemory(type) {
  const filename = type === 'user' ? 'USER.md' : 'MEMORY.md'
  const filepath = path.join(getDataDir(), filename)
  try {
    return fs.readFileSync(filepath, 'utf-8')
  } catch {
    return null
  }
}

function writeMemory(type, content) {
  const dir = getDataDir()
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const filename = type === 'user' ? 'USER.md' : 'MEMORY.md'
  fs.writeFileSync(path.join(dir, filename), content, 'utf-8')
}

function stripYamlQuotes(s) {
  const t = String(s || '').trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim()
  }
  return t
}

function readSkills() {
  const skillsDir = getSkillsDir()
  if (!fs.existsSync(skillsDir)) return []
  const skills = []
  try {
    const dirs = fs.readdirSync(skillsDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
    for (const dir of dirs) {
      const skillFile = path.join(skillsDir, dir.name, 'SKILL.md')
      if (fs.existsSync(skillFile)) {
        const content = fs.readFileSync(skillFile, 'utf-8')
        // 解析 YAML frontmatter（兼容 LF 与 Windows CRLF）
        const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/)
        let name = dir.name
        let description = ''
        let triggers = []
        if (match) {
          const frontmatter = match[1]
          const nameMatch = frontmatter.match(/^name:\s*(.+?)\s*$/m)
          const descMatch = frontmatter.match(/^description:\s*["']?(.+?)["']?\s*$/m)
          const triggerMatch = frontmatter.match(/^triggers:\s*\r?\n((?:\s+- .+\r?\n?)+)/m)
          if (nameMatch) name = stripYamlQuotes(nameMatch[1]) || dir.name
          if (descMatch) description = descMatch[1].trim()
          if (triggerMatch) {
            triggers = triggerMatch[1].split(/\r?\n/)
              .map(l => l.replace(/^\s*-\s*/, '').trim())
              .filter(Boolean)
          }
        }
        skills.push({ name, dirName: dir.name, description, triggers, content, location: path.join(skillsDir, dir.name) })
      }
    }
  } catch {}
  return skills
}

// 技能目录名必须是一段安全名：拒绝路径分隔符 / 穿越 / Windows 非法字符与控制字符。
// 名称来自编辑器 frontmatter 或下载的 SKILL.md —— 不校验就能把文件写出 skills 目录、
// 甚至让 deleteSkill 递归删掉任意目录。
function skillDirFor(name) {
  if (typeof name !== 'string') return null
  const n = name.trim()
  if (!n || n === '.' || n === '..') return null
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(n)) return null
  const base = path.resolve(getSkillsDir())
  const dir = path.resolve(base, n)
  return dir.startsWith(base + path.sep) ? dir : null
}

function readSkill(name) {
  const dir = skillDirFor(name)
  if (!dir) return null
  try {
    return fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf-8')
  } catch {
    return null
  }
}

function writeSkill(name, content) {
  const skillDir = skillDirFor(name)
  if (!skillDir) throw new Error('技能名称非法：不能包含路径分隔符或非法字符')
  if (!fs.existsSync(skillDir)) {
    fs.mkdirSync(skillDir, { recursive: true })
  }
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), content, 'utf-8')
}

function findSkillDirByFrontmatterName(name) {
  const skillsDir = getSkillsDir()
  if (!fs.existsSync(skillsDir)) return null
  const target = stripYamlQuotes(name)
  if (!target) return null
  try {
    const dirs = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory())
    for (const dir of dirs) {
      const skillFile = path.join(skillsDir, dir.name, 'SKILL.md')
      if (!fs.existsSync(skillFile)) continue
      const content = fs.readFileSync(skillFile, 'utf-8')
      const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
      const nm = m ? m[1].match(/^name:\s*(.+?)\s*$/m) : null
      if (nm && stripYamlQuotes(nm[1]) === target) return skillDirFor(dir.name)
    }
  } catch {}
  return null
}

function deleteSkill(name) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('技能名称非法：不能包含路径分隔符或非法字符')
  }
  const skillDir = skillDirFor(name)
  if (skillDir && fs.existsSync(skillDir)) {
    fs.rmSync(skillDir, { recursive: true, force: true })
    return
  }
  // 兼容目录名与 frontmatter name 不一致、或 frontmatter name 带引号/冒号等合法 YAML 字符的技能；
  // findSkillDirByFrontmatterName 返回的路径仍经 skillDirFor(dir.name) 安全校验
  const matched = findSkillDirByFrontmatterName(name.trim())
  if (matched && fs.existsSync(matched)) {
    fs.rmSync(matched, { recursive: true, force: true })
    return
  }
  if (!skillDir) throw new Error('技能名称非法：不能包含路径分隔符或非法字符')
}

// 首次启动时创建默认文件
function bootstrapDefaultFiles() {
  const dir = getDataDir()
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }

  // 创建默认 Xiake 工作流技能
  const skillDir = path.join(dir, 'skills', 'xiake-workflow')
  if (!fs.existsSync(skillDir)) {
    fs.mkdirSync(skillDir, { recursive: true })
    const skillContent = `---
name: Xiake Workflow
description: "三段式固定工作流：前置检查 + 结构化规划 + 5W1H 知识分层。零例外。"
triggers:
  - plan
  - analyze
  - execute
  - workflow
---

# Xiake 工作流程规则

适用于**所有任务，零例外**。

## 1. 前置检查管线

输出计划前，按顺序完成：

1. 获取当前真实时间
2. 运行 Q1→Q2→Q3 判断
3. 检查环境
4. 若 Q1 判定需联网，计划中包含搜索步骤
5. 输出结构化计划

### Q1→Q2→Q3：联网判断

**Q1: 这个信息会随时间变化吗？**
是 = 必须联网搜索（价格、天气、版本号……）
否 = 进入 Q2

**Q2: 这是主观分析或创作类任务吗？**
是 = 从训练数据直接回答
否 = 进入 Q3

**Q3: 100% 确信训练数据准确且不过时吗？**
100% 确信 = 直接回答
有一丝不确定 = 必须联网

## 2. 强制计划流程

执行任何任务前，先输出结构化计划：

1. **目标** — 最终结果 + 成功标准
2. **需要的信息** — 必要资源、账号、文件、限制
3. **执行步骤** — 按顺序，标注依赖
4. **可能用到的工具** — 每个工具的作用
5. **需确认的问题** — 安装、改配置、删文件、付费 API 须单列

等待用户明确确认后，才执行第一条工具调用。禁止自行裁量。

## 3. 知识分层（5W1H）

| 层级 | 文件 | 内容 | 5W1H |
|------|------|------|------|
| 用户画像 | USER.md | 身份、偏好 | Who |
| 记忆 | MEMORY.md | 环境、约束 | What/Where |
| 技能 | SKILL.md | 流程、规则 | When/Why/How |
`
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillContent, 'utf-8')
  }

  // 创建模板 USER.md
  const userFile = path.join(dir, 'USER.md')
  if (!fs.existsSync(userFile)) {
    const cpu = os.cpus()[0]?.model || 'unknown'
    fs.writeFileSync(userFile, `# 用户画像

用户使用中文交流。时区：CST / UTC+8。所有输出使用中文。
工具偏好：本地免费工具优先，避免付费在线 API。
工作风格：不确定时先查证不瞎猜；给明确推荐而非罗列。

## 强制规则
- **先计划后执行**：任何操作前必须输出结构化计划并等待确认
- **零自行裁量**：安装包、改配置、删文件、付费操作必须征得同意
- **联网判断**：不确定的信息必须联网搜索，不凭训练数据猜测

设备：${os.type()} ${os.release()}，${cpu}，${os.arch()}。
`, 'utf-8')
  }

  // 创建模板 MEMORY.md
  const memoryFile = path.join(dir, 'MEMORY.md')
  if (!fs.existsSync(memoryFile)) {
    const nodeVer = process.version
    fs.writeFileSync(memoryFile, `# 项目记忆

## 环境
- OS: ${os.type()} ${os.release()} ${os.arch()}
- Node: ${nodeVer}

## 强制工作流（零例外）

以下规则适用于**所有任务，不得跳过**。

### 1. 前置检查管线

执行任何任务前，必须按顺序完成：

1. 获取当前真实时间
2. 运行 Q1→Q2→Q3 联网判断
3. 检查运行环境（OS / Node / 依赖）
4. 若 Q1 判定需联网，计划中必须包含搜索步骤
5. 输出结构化计划，等待用户确认后执行

#### Q1→Q2→Q3：联网判断

| 问题 | 判断 |
|------|------|
| **Q1: 信息会随时间变化吗？** | 是 → 必须联网搜索（价格、版本、天气、API 文档等） |
| **Q2: 是主观分析或创作类任务吗？** | 是 → 从训练数据直接回答 |
| **Q3: 100% 确信训练数据准确且不过时吗？** | 确信 → 直接回答；有一丝不确定 → 必须联网 |

### 2. 强制计划流程

任何代码/文件操作前，先输出：

1. **目标** — 最终结果 + 成功标准
2. **需要的信息** — 资源、文件、账号、限制
3. **执行步骤** — 编号、标注依赖关系
4. **可能用到的工具/命令** — 每个的作用
5. **需确认的问题** — 安装包、改配置、删文件、付费 API 须单列

等待用户明确确认后执行。禁止自行裁量。

### 3. 知识分层（5W1H）

| 层级 | 文件 | 内容 | 维度 |
|------|------|------|------|
| 用户画像 | USER.md | 身份、偏好、风格 | Who |
| 项目记忆 | MEMORY.md | 环境、约束、规则 | What/Where |
| 技能规则 | SKILL.md | 流程、判断逻辑 | When/Why/How |

每次对话开始前读取这三层，结束时有新发现要更新。

## 关键事实
-

## 约束
- 所有输出使用中文
- 不确定时先查证，不编造
- 改配置/删文件/付费操作必须先确认
- 优先本地免费方案
`, 'utf-8')
  }
}

// ============================================================
// 附件读取：图片转 dataUrl（base64）、文件 stat
// mime 判定表与 src/lib/attachments.ts 的 TEXT_EXTS/IMAGE_MIME 保持同步
// ============================================================

const IMAGE_MIME_CJS = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

function mimeFromExt(filename) {
  const dot = filename.lastIndexOf('.')
  const ext = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : ''
  if (!ext) {
    const base = filename.toLowerCase()
    if (base === 'dockerfile' || base === 'makefile') return 'text/plain'
    return 'application/octet-stream'
  }
  if (IMAGE_MIME_CJS[ext]) return IMAGE_MIME_CJS[ext]
  return 'application/octet-stream'
}

// 读文件为 data URL（图片附件用，渲染端作为 FilePartInput.url 内联发给多模态模型）
// 主进程侧同步兜底大小上限（20MB）与普通文件校验，避免绕过渲染层传入大文件导致 OOM
const MAX_DATA_URL_BYTES = 20 * 1024 * 1024
function readAsDataUrl(filePath) {
  const st = fs.statSync(filePath)
  if (!st.isFile()) throw new Error('只能读取普通文件')
  if (st.size > MAX_DATA_URL_BYTES) {
    throw new Error(`文件过大（${Math.ceil(st.size / 1024 / 1024)}MB），上限 ${MAX_DATA_URL_BYTES / 1024 / 1024}MB`)
  }
  const buf = fs.readFileSync(filePath)
  const mime = mimeFromExt(path.basename(filePath))
  return `data:${mime};base64,${buf.toString('base64')}`
}

// 文件 stat（附件大小校验用）
function statFile(filePath) {
  const st = fs.statSync(filePath)
  return { size: st.size, isDirectory: st.isDirectory() }
}

module.exports = { readMemory, writeMemory, readSkills, readSkill, writeSkill, deleteSkill, bootstrapDefaultFiles, readAsDataUrl, statFile }
