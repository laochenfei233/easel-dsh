// 抖音开放 CLI（douyin-open-cli）宿主侧集成：PATH 探测、命令构造与 JSON 解析。
// macOS/Linux 的登录与发布优先走此 CLI（spec easel-douyin-open-cli S2.3）；
// Windows 不打包不启用（返回 null，宿主保持 Playwright runner）。
// 本模块不 import automation.js（宿主反向依赖本模块，避免成环）。

import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

/** CLI 可执行名。 */
const CLI_NAME = 'douyin-open-cli'

/**
 * 在 PATH 上定位 douyin-open-cli（bundled runtime 由壳的 PATH-last 注入，
 * 用户自装优先）。Windows 恒返回 null——该平台发布保持 Playwright runner。
 * @returns {string|null} CLI 绝对路径
 */
export function resolveDouyinCli() {
  if (process.platform === 'win32') return null
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, CLI_NAME)
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch { /* 目录里没有，看下一个 */ }
  }
  return null
}

/**
 * 账号独立凭据目录（CLI 的 DOUYIN_OPEN_CLI_AUTH_DIR）：放浏览器 profile 根
 * 下而不是 workspace 内——该目录含未加密 token，不能随工作区备份/导出扩散。
 * @param {string} profilesDir 浏览器 profile 根（与账号 profile 同源）
 * @param {string} accountId 账号 id
 * @returns {string} 绝对目录
 */
export function douyinCliAuthDir(profilesDir, accountId) {
  return join(profilesDir, 'douyin-cli-auth', accountId)
}

/**
 * 跑一条 CLI 命令到结束并捕获输出（与 automation.runCapture 同形；独立实现
 * 以保持依赖单向）。
 * @param {string} cli CLI 绝对路径
 * @param {string[]} args 子命令与参数
 * @param {object} [opts]
 * @param {string} [opts.cwd] 工作目录
 * @param {object} [opts.env] 子进程环境（须已含 DOUYIN_OPEN_CLI_AUTH_DIR）
 * @param {number} [opts.timeout] 超时毫秒（到点 kill）
 * @returns {Promise<{code: number, stdout: string, stderr: string, timedOut: boolean}>}
 */
export function runCli(cli, args, { cwd, env, timeout = 60_000 } = {}) {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const child = spawn(cli, args, { cwd, env, windowsHide: true })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeout)
    child.stdout.on('data', chunk => { if (stdout.length < 1_000_000) stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { if (stderr.length < 1_000_000) stderr += chunk.toString('utf8') })
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: `${stderr}\n${error.message}`.trim(), timedOut })
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr, timedOut })
    })
  })
}

/** CLI 输出默认 JSON；取最后一段可解析的 JSON 对象（诊断行可能混在前部）。 */
export function parseCliJson(stdout) {
  for (const line of String(stdout ?? '').trim().split(/\r?\n/).reverse()) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try { return JSON.parse(trimmed) } catch { continue }
  }
  return null
}

/**
 * 递归找第一个非空命中 key（CLI 的 data 包裹层级不固定，防御式取值）。
 * @param {unknown} value 任意已解析 JSON 值
 * @param {string} key 字段名（wire 原名，如 qr_image_path）
 * @returns {unknown} 命中值；未命中 undefined
 */
export function findCliValue(value, key) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findCliValue(item, key)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (value === null || typeof value !== 'object') return undefined
  const own = value[key]
  if (own !== null && own !== undefined && own !== '') return own
  for (const child of Object.values(value)) {
    const hit = findCliValue(child, key)
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * 解析 auth login --begin：二维码本地路径 + 轮询间隔。
 * @param {string} stdout CLI stdout
 * @returns {{qrImagePath: string, retryAfterSeconds: number}|null} 未取到二维码路径返回 null
 */
export function parseLoginBegin(stdout) {
  const payload = parseCliJson(stdout)
  if (payload === null) return null
  const qrImagePath = findCliValue(payload, 'qr_image_path')
  if (typeof qrImagePath !== 'string' || qrImagePath === '') return null
  const retry = Number(findCliValue(payload, 'retry_after_seconds'))
  return { qrImagePath, retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : 2 }
}

/**
 * 解析 auth status 的 logged_in（本地票据检查，登录成功的权威判定）。
 * @param {string} stdout CLI stdout
 * @returns {boolean|null} 读不出结论返回 null
 */
export function parseAuthLoggedIn(stdout) {
  const payload = parseCliJson(stdout)
  if (payload === null) return null
  return findCliValue(payload, 'logged_in') === true
}

/**
 * 解析 user profile 的昵称/头像。
 * @param {string} stdout CLI stdout
 * @returns {{name: string, avatar: string}|null} 解析不出 JSON 返回 null
 */
export function parseUserProfile(stdout) {
  const payload = parseCliJson(stdout)
  if (payload === null) return null
  const name = findCliValue(payload, 'nickname')
  const avatar = findCliValue(payload, 'avatar')
  return { name: typeof name === 'string' ? name : '', avatar: typeof avatar === 'string' ? avatar : '' }
}

/**
 * 解析 video upload 的加密 video_id。
 * @param {string} stdout CLI stdout
 * @returns {string|null}
 */
export function parseUploadVideoId(stdout) {
  const payload = parseCliJson(stdout)
  if (payload === null) return null
  const videoId = findCliValue(payload, 'video_id')
  return typeof videoId === 'string' && videoId !== '' ? videoId : null
}

/**
 * 解析 video publish 的作品 ID（仅用于成功消息展示；成功判定以退出码为准）。
 * @param {string} stdout CLI stdout
 * @returns {string|null}
 */
export function parsePublishItemId(stdout) {
  const payload = parseCliJson(stdout)
  if (payload === null) return null
  const itemId = findCliValue(payload, 'item_id')
  return typeof itemId === 'string' && itemId !== '' ? itemId : null
}

/**
 * 投稿文案组装（与 douyin_publish.py 同规：话题按 ASCII 逗号切分，标题独立，
 * 话题写进简介正文 `#` 自动联想）：CLI 只有一个 text 字段，标题与简介用换行拼合。
 * @param {string} title 标题
 * @param {string} body 简介
 * @param {string} tags 话题（ASCII 逗号分隔，# 前缀可选）
 * @returns {string} 最终 text
 */
export function douyinPublishText(title, body, tags) {
  const topics = String(tags).split(',').map(tag => tag.trim().replace(/^#+/, '')).filter(Boolean)
  let desc = String(body).trim()
  if (topics.length > 0) desc = `${desc} ${topics.map(tag => `#${tag}`).join(' ')}`.trim()
  return [String(title).trim(), desc].filter(part => part !== '').join('\n')
}

/** video upload 参数（上传是远端写操作，--yes 由发布页的确认语义背书）。 */
export const videoUploadArgs = file => ['video', 'upload', '--file', file, '--yes']

/** video publish 参数（快捷 flags：已上传的加密 video_id + 最终文案）。 */
export const videoPublishArgs = (videoId, text) => ['video', 'publish', '--video-id', videoId, '--title', text, '--yes']
