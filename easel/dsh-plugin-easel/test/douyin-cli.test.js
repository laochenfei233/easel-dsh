// 抖音开放 CLI 集成回归（spec easel-douyin-open-cli）：解析器与文案组装全平台
// 单测；登录/发布的路由级流程用 PATH 注入的假 CLI 走真实协议（POSIX only——
// Windows 恒不启用 CLI，由 resolveDouyinCli 的 null 断言覆盖）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import {
  douyinCliAuthDir, douyinPublishText, findCliValue, parseAuthLoggedIn, parseCliJson,
  parseLoginBegin, parsePublishItemId, parseUploadVideoId, resolveDouyinCli,
} from '../lib/douyin-cli.js'
import { AUTOMATION_ROUTES, runDouyinCliPublishBg as publishBg } from '../lib/plugins/automation.js'
import { dispatchLocalApi } from '../index.js'

const settings = root => ({
  projectRoot: root,
  skillsDir: join(root, 'skills', 'openclaw'),
  python: process.execPath,
})

const account = extra => ({
  id: 'douyin-x1', platform: 'douyin', name: 'CLI号', persona: null, profileDir: 'Douyin__douyin-x1', ...extra,
})

/** 临时数据根；调用方负责在 finally 里 rmSync。 */
const tmpRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'easel-douyin-cli-'))
  mkdirSync(join(root, 'outputs', '_publish'), { recursive: true })
  mkdirSync(join(root, 'outputs', '_login'), { recursive: true })
  process.env.EASEL_BROWSER_PROFILES = join(root, 'browser-profiles')
  mkdirSync(join(root, 'browser-profiles'), { recursive: true })
  return root
}

const cleanup = root => rmSync(root, { recursive: true, force: true })

const call = (root, method, path, body, query = '') => dispatchLocalApi(
  settings(root), method, path.split('/').filter(Boolean), new URLSearchParams(query),
  async () => body ?? {}, {}, AUTOMATION_ROUTES)

/** 轮询到谓词成立；生产者先写状态再写排期，所以两个文件要分别等。 */
const waitFor = async (predicate, label, timeoutMs = 20_000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const value = predicate()
      if (value !== undefined && value !== false) return value
    } catch { /* 目标文件还没写 */ }
    await new Promise(done => { setTimeout(done, 50) })
  }
  throw new Error(`timed out waiting for ${label}`)
}

const waitForState = (file, timeoutMs) => waitFor(() => {
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  return raw.state === 'success' || raw.state === 'error' ? raw : undefined
}, `state file ${file}`, timeoutMs)

// ---- 纯解析与组装（全平台）----

test('parseLoginBegin extracts the QR path and the retry interval', () => {
  const begin = parseLoginBegin('前置诊断行\n{"ok":true,"data":{"qr_image_path":"/tmp/qr.png","retry_after_seconds":3}}\n')
  assert.deepEqual(begin, { qrImagePath: '/tmp/qr.png', retryAfterSeconds: 3 })
  assert.equal(parseLoginBegin('{"ok":true,"data":{}}'), null)
  assert.equal(parseLoginBegin('not json at all'), null)
})

test('parseAuthLoggedIn reads the authoritative local flag', () => {
  assert.equal(parseAuthLoggedIn('{"data":{"logged_in":true}}'), true)
  assert.equal(parseAuthLoggedIn('{"data":{"logged_in":false,"credentials_missing":true}}'), false)
  assert.equal(parseAuthLoggedIn('garbage'), null)
})

test('publish/item parsers pick the encrypted ids', () => {
  assert.equal(parseUploadVideoId('{"data":{"video_id":"vid-1"}}'), 'vid-1')
  assert.equal(parseUploadVideoId('{"ok":false}'), null)
  assert.equal(parsePublishItemId('{"data":{"item_id":"it-9"}}'), 'it-9')
})

test('findCliValue searches nested envelopes and skips empty hits', () => {
  assert.equal(findCliValue({ a: { b: { c: 'hit' } } }, 'c'), 'hit')
  assert.equal(findCliValue({ c: '', d: { c: 'real' } }, 'c'), 'real')
  assert.equal(findCliValue(parseCliJson('{"x":1}'), 'missing'), undefined)
})

test('publish text mirrors the browser composition: title, body, #topics', () => {
  assert.equal(douyinPublishText('标题', '', ''), '标题')
  // 与 douyin_publish.py 同口径：只按 ASCII 逗号切分，空格/中文逗号内聚为一个话题。
  assert.equal(douyinPublishText('标题', '正文', '#测试,话题'), '标题\n正文 #测试 #话题')
  assert.equal(douyinPublishText('标题', '', 'a b，##c'), '标题\n#a b，##c')
})

test('auth dirs are isolated per account under the profile root', () => {
  assert.equal(douyinCliAuthDir('/profiles', 'douyin-x1'), join('/profiles', 'douyin-cli-auth', 'douyin-x1'))
})

test('resolveDouyinCli refuses to resolve on Windows', { skip: process.platform !== 'win32' }, () => {
  assert.equal(resolveDouyinCli(), null)
})

// ---- 路由级流程（POSIX only：假 CLI 走 shebang + PATH 注入）----

/**
 * 假 CLI：按 FAKE_DOUYIN_CLI_STATE 下的 complete.json 计数 pending 轮数；
 * FAKE_DOUYIN_CLI_MODE=fail-upload|fail-publish 注入写失败。
 */
function installFakeCli(root) {
  const dir = join(root, 'cli-bin')
  mkdirSync(dir, { recursive: true })
  const cli = join(dir, 'douyin-open-cli')
  writeFileSync(cli, `#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const args = process.argv.slice(2)
const state = process.env.FAKE_DOUYIN_CLI_STATE
const mode = process.env.FAKE_DOUYIN_CLI_MODE
const say = (obj) => { console.log(JSON.stringify(obj)) }
if (args[0] === 'auth' && args[1] === 'login' && args.includes('--begin')) {
  const qr = path.join(state, 'qr.png')
  fs.writeFileSync(qr, 'png')
  fs.writeFileSync(path.join(state, 'authdir.txt'), process.env.DOUYIN_OPEN_CLI_AUTH_DIR ?? '')
  say({ ok: true, data: { qr_image_path: qr, retry_after_seconds: 1 } })
} else if (args[0] === 'auth' && args[1] === 'login' && args.includes('--complete')) {
  const file = path.join(state, 'complete.json')
  const counter = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (counter.remaining > 0) {
    counter.remaining -= 1
    fs.writeFileSync(file, JSON.stringify(counter))
    say({ ok: true, data: { status: 'pending', retry_after_seconds: 1 } })
  } else {
    say({ ok: true, data: { status: 'success' } })
  }
} else if (args[0] === 'auth' && args[1] === 'status') {
  const counter = JSON.parse(fs.readFileSync(path.join(state, 'complete.json'), 'utf8'))
  say({ ok: true, data: { logged_in: mode !== 'fail-login' && counter.remaining <= 0 } })
} else if (args[0] === 'user' && args[1] === 'profile') {
  say({ ok: true, data: { user_info: { nickname: 'CLI号', avatar: 'http://example/avatar.png' } } })
} else if (args[0] === 'video' && args[1] === 'upload') {
  if (mode === 'fail-upload') { console.error('boom'); process.exit(3) }
  const file = args[args.indexOf('--file') + 1]
  fs.appendFileSync(path.join(state, 'calls.log'), \`upload \${file}\\n\`)
  say({ ok: true, data: { video_id: 'vid-123' } })
} else if (args[0] === 'video' && args[1] === 'publish') {
  if (mode === 'fail-publish') { console.error('rejected'); process.exit(4) }
  const vid = args[args.indexOf('--video-id') + 1]
  const title = args[args.indexOf('--title') + 1]
  fs.appendFileSync(path.join(state, 'calls.log'), \`publish \${vid} \${title}\\n\`)
  say({ ok: true, data: { item_id: 'item-9' } })
} else {
  say({ ok: false, error: { message: 'unknown args' } })
  process.exit(2)
}
`, 'utf8')
  chmodSync(cli, 0o755)
  process.env.PATH = `${dir}${delimiter}${process.env.PATH}`
  return cli
}

const fakeCliState = root => {
  const dir = join(root, 'fake-cli-state')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'complete.json'), JSON.stringify({ remaining: 0 }), 'utf8')
  return dir
}

/** 假 content_guard：退出码走 FAKE_GUARD_CODE（0 = 通过，7 = BLOCK 命中）。 */
function installGuard(root) {
  const dir = join(root, 'skills', 'shared', 'scripts')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'content_guard.py'), 'process.exit(Number(process.env.FAKE_GUARD_CODE) || 0)\n', 'utf8')
}

test('CLI login flows begin → pending → success and persists loginKind', { skip: process.platform === 'win32' }, async () => {
  const root = tmpRoot()
  const savedPath = process.env.PATH
  try {
    installFakeCli(root)
    const state = fakeCliState(root)
    writeFileSync(join(state, 'complete.json'), JSON.stringify({ remaining: 1 }), 'utf8')
    writeFileSync(join(root, 'outputs', '_accounts.json'),
      JSON.stringify({ version: 1, accounts: [account({ id: 'douyin-cli1' })] }), 'utf8')

    const started = await call(root, 'POST', 'login/douyin', { account: 'douyin-cli1', mode: 'qr' })
    assert.equal(started.json.state, 'qr_ready')
    assert.match(started.json.qr, /douyin-cli1\.png$/)
    const marker = () => JSON.parse(readFileSync(join(root, 'outputs', '_login', 'douyin-cli1.json'), 'utf8'))
    assert.equal(marker().cliLogin, true)

    // 第一次 status 轮询 complete 仍 pending，第二次翻 success 并落 loginKind。
    await waitFor(() => marker().state === 'success' ? marker() : undefined, 'login success')
    const registry = JSON.parse(readFileSync(join(root, 'outputs', '_accounts.json'), 'utf8'))
    assert.equal(registry.accounts[0].loginKind, 'douyin-cli')
    // begin 必须把账号独立凭据目录交给 CLI（登录/complete/发布复用同一目录）。
    const authDirSeen = readFileSync(join(state, 'authdir.txt'), 'utf8')
    assert.equal(authDirSeen, douyinCliAuthDir(join(root, 'browser-profiles'), 'douyin-cli1'))
  } finally {
    process.env.PATH = savedPath
    cleanup(root)
  }
})

test('a CLI login whose status never turns logged_in ends in the error state', { skip: process.platform === 'win32' }, async () => {
  const root = tmpRoot()
  const savedPath = process.env.PATH
  const savedMode = process.env.FAKE_DOUYIN_CLI_MODE
  try {
    installFakeCli(root)
    const state = fakeCliState(root)
    process.env.FAKE_DOUYIN_CLI_MODE = 'fail-login'
    writeFileSync(join(root, 'outputs', '_accounts.json'),
      JSON.stringify({ version: 1, accounts: [account({ id: 'douyin-cli2' })] }), 'utf8')

    const started = await call(root, 'POST', 'login/douyin', { account: 'douyin-cli2', mode: 'qr' })
    assert.equal(started.json.state, 'qr_ready')
    const marker = () => JSON.parse(readFileSync(join(root, 'outputs', '_login', 'douyin-cli2.json'), 'utf8'))
    const failed = await waitFor(() => marker().state === 'error' ? marker() : undefined, 'login error')
    assert.match(failed.message, /扫码|登录/)
    assert.equal(JSON.parse(readFileSync(join(root, 'outputs', '_accounts.json'), 'utf8')).accounts[0].loginKind, undefined)
    assert.ok(state)
  } finally {
    process.env.PATH = savedPath
    process.env.FAKE_DOUYIN_CLI_MODE = savedMode
    cleanup(root)
  }
})

test('whoami for a CLI account answers from the CLI and rewrites the marker', { skip: process.platform === 'win32' }, async () => {
  const root = tmpRoot()
  const savedPath = process.env.PATH
  try {
    installFakeCli(root)
    fakeCliState(root)
    writeFileSync(join(root, 'outputs', '_accounts.json'),
      JSON.stringify({ version: 1, accounts: [account()] }), 'utf8')

    const who = await call(root, 'GET', 'accounts/douyin/whoami', null, 'account=douyin-x1')
    assert.equal(who.json.loggedIn, true)
    assert.equal(who.json.name, 'CLI号')
    const marker = JSON.parse(readFileSync(join(root, 'outputs', '_login', 'douyin-x1.json'), 'utf8'))
    assert.equal(marker.state, 'success')
  } finally {
    process.env.PATH = savedPath
    cleanup(root)
  }
})

test('CLI publish runs upload → publish and writes success plus schedule', { skip: process.platform === 'win32' }, async () => {
  const root = tmpRoot()
  const savedPath = process.env.PATH
  try {
    const cli = installFakeCli(root)
    const state = fakeCliState(root)
    installGuard(root)
    writeFileSync(join(root, 'outputs', '_accounts.json'),
      JSON.stringify({ version: 1, accounts: [account({ loginKind: 'douyin-cli' })] }), 'utf8')
    writeFileSync(join(root, 'outputs', 'clip.mp4'), Buffer.from([0x00, 0x00, 0x00, 0x18]))

    const started = await call(root, 'POST', 'publish/douyin', {
      account: 'douyin-x1', title: '标题', body: '正文', tags: '#测试', media: ['clip.mp4'],
    })
    assert.equal(started.json.async, true)

    const status = await waitForState(join(root, 'outputs', '_publish', 'douyin-x1.json'))
    assert.equal(status.state, 'success')
    assert.match(status.message, /发布成功/)
    const calls = readFileSync(join(state, 'calls.log'), 'utf8')
    assert.match(calls, /upload .*clip\.mp4/)
    assert.match(calls, /publish vid-123 标题\n正文 #测试/)
    const items = JSON.parse(readFileSync(join(root, 'outputs', '_schedule.json'), 'utf8'))
    assert.equal(items[0].accountId, 'douyin-x1')
    assert.ok(cli)
  } finally {
    process.env.PATH = savedPath
    cleanup(root)
  }
})

test('a BLOCK content guard verdict stops the CLI publish before any upload', { skip: process.platform === 'win32' }, async () => {
  const root = tmpRoot()
  const savedPath = process.env.PATH
  const savedGuard = process.env.FAKE_GUARD_CODE
  try {
    const cli = installFakeCli(root)
    const state = fakeCliState(root)
    installGuard(root)
    process.env.FAKE_GUARD_CODE = '7'
    writeFileSync(join(root, 'outputs', '_accounts.json'),
      JSON.stringify({ version: 1, accounts: [account({ loginKind: 'douyin-cli' })] }), 'utf8')
    writeFileSync(join(root, 'outputs', 'clip.mp4'), Buffer.from([0x00]))

    const started = await call(root, 'POST', 'publish/douyin', {
      account: 'douyin-x1', title: '含密标题', body: '正文', media: ['clip.mp4'],
    })
    assert.equal(started.json.async, true)
    const status = await waitForState(join(root, 'outputs', '_publish', 'douyin-x1.json'))
    assert.equal(status.state, 'error')
    assert.match(status.message, /出站安全检查/)
    assert.throws(() => readFileSync(join(state, 'calls.log'), 'utf8'), 'upload must not run past the guard')
    assert.throws(() => readFileSync(join(root, 'outputs', '_schedule.json'), 'utf8'))
  } finally {
    process.env.PATH = savedPath
    process.env.FAKE_GUARD_CODE = savedGuard
    cleanup(root)
  }
})

test('a failed CLI upload records the error and never reaches publish', { skip: process.platform === 'win32' }, async () => {
  const root = tmpRoot()
  const savedPath = process.env.PATH
  const savedMode = process.env.FAKE_DOUYIN_CLI_MODE
  try {
    const cli = installFakeCli(root)
    const state = fakeCliState(root)
    installGuard(root)
    process.env.FAKE_DOUYIN_CLI_MODE = 'fail-upload'
    writeFileSync(join(root, 'outputs', 'clip.mp4'), Buffer.from([0x00]))

    await runDouyinCliPublishBg(settings(root), account(), cli, join(root, 'outputs', 'clip.mp4'), '标题', '标题', '', { name: '抖音' })
    const status = JSON.parse(readFileSync(join(root, 'outputs', '_publish', 'douyin-x1.json'), 'utf8'))
    assert.equal(status.state, 'error')
    assert.match(status.message, /上传失败/)
    assert.throws(() => readFileSync(join(state, 'calls.log'), 'utf8'))
  } finally {
    process.env.PATH = savedPath
    process.env.FAKE_DOUYIN_CLI_MODE = savedMode
    cleanup(root)
  }
})

test('a failed CLI publish after a successful upload never schedules a rerun', { skip: process.platform === 'win32' }, async () => {
  const root = tmpRoot()
  const savedPath = process.env.PATH
  const savedMode = process.env.FAKE_DOUYIN_CLI_MODE
  try {
    const cli = installFakeCli(root)
    const state = fakeCliState(root)
    installGuard(root)
    process.env.FAKE_DOUYIN_CLI_MODE = 'fail-publish'
    writeFileSync(join(root, 'outputs', 'clip.mp4'), Buffer.from([0x00]))

    await publishBg(settings(root), account(), cli, join(root, 'outputs', 'clip.mp4'), '标题', '标题', '', { name: '抖音' })
    const status = JSON.parse(readFileSync(join(root, 'outputs', '_publish', 'douyin-x1.json'), 'utf8'))
    assert.equal(status.state, 'error')
    assert.match(status.message, /请勿重复上传/)
    assert.throws(() => readFileSync(join(root, 'outputs', '_schedule.json'), 'utf8'))
  } finally {
    process.env.PATH = savedPath
    process.env.FAKE_DOUYIN_CLI_MODE = savedMode
    cleanup(root)
  }
})
