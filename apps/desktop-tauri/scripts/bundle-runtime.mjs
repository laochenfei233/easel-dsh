// Builds the bundled runtime consumed by the Tauri shell:
//
//   apps/desktop-tauri/runtime/
//     node/                         Node executable (node.exe / node)
//     dsh/                          pnpm-deploy closure of @deepseek-ai/dsh
//                                   (+ @deepseek-ai/dsh-web-frontend/dist, pnpm)
//     plugins/dsh-win-terminal-inspector/   local Windows-only plugin
//     dreamina/                     Jimeng (Dreamina) CLI binaries + their
//                                   published agent skills (all platforms)
//     libtv/                        LibTV CLI binary + its published agent
//                                   skill (all platforms)
//     douyin/                       douyin-open-cli binary + its published
//                                   agent skill (macOS/Linux only; Windows
//                                   publish keeps the Playwright runner)
//     python/                       CPython runtime for the publish runner
//                                   fleet, with playwright/requests/biliup
//                                   pre-provisioned (macOS/Linux/Windows;
//                                   browsers resolve to system installs)
//
// The shell resolves these paths in src-tauri/src/dsh_runner.rs
// (resolve_runtime). Run from apps/desktop-tauri:
//
//   node scripts/bundle-runtime.mjs [--platform win|mac|linux] [--arch x64|arm64] [--node-version v22.23.4]
//
// --platform defaults to the host platform. Versions, URLs and digests come
// from runtime-inputs.json; --node-version may only restate the pinned release.
// In CI the workflow passes the runner platform so each matrix job bundles its
// own runtime.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, cpSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync, openSync, readSync, closeSync, chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { basename, delimiter, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { readFileSync, statSync, realpathSync } from 'node:fs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = join(ROOT, 'runtime');
const NODE_DIR = join(RUNTIME, 'node');
const DSH_DIR = join(RUNTIME, 'dsh');
const PLUGINS_DIR = join(RUNTIME, 'plugins');
const EASEL_DIR = join(RUNTIME, 'easel');
const DREAMINA_DIR = join(RUNTIME, 'dreamina');
const LIBTV_DIR = join(RUNTIME, 'libtv');
const DOUYIN_DIR = join(RUNTIME, 'douyin');
const PYTHON_DIR = join(RUNTIME, 'python');

// Every artifact this script downloads and executes-at-runtime is pinned here
// by version and digest. A floating version, branch tarball, or unverified
// download is what the audit found: the staged bytes run with the user's
// authority, so the build must refuse anything the file does not name.
const INPUTS = JSON.parse(readFileSync(join(ROOT, 'runtime-inputs.json'), 'utf8'));

/**
 * Which staged trees were checked against the pins in this run. A skipped
 * stage (`--only`) or a leftover runtime keeps its bytes; the manifest says so
 * instead of claiming a pin that nothing verified.
 */
const verified = { node: false, plugins: false, dreamina: false, libtv: false, douyin: false, python: false };

const args = process.argv.slice(2);

// Accept both `--flag=value` and `--flag value` spellings; the CI workflow
// passes the space-separated form.
function argValue(flag) {
  const eq = args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
  if (eq !== undefined) return eq;
  const index = args.indexOf(flag);
  return index !== -1 ? args[index + 1] : undefined;
}

const PLATFORM = argValue('--platform') ?? hostPlatform();
// macOS ships both arm64 and Intel; CI builds one runtime per arch. Other
// platforms are x64 only.
const ARCH = argValue('--arch') ?? (PLATFORM === 'mac' ? 'arm64' : 'x64');
// Re-stage one step instead of the whole runtime (--only dreamina): a CDN
// refresh must not pay for the node download or the pnpm deploy again.
const ONLY = argValue('--only');
const ONLY_STEPS = new Set(['node', 'dsh', 'plugins', 'easel', 'dreamina', 'libtv', 'douyin', 'python']);
if (ONLY !== undefined && !ONLY_STEPS.has(ONLY)) {
  throw new Error(`--only must be one of ${[...ONLY_STEPS].join(', ')}; got ${ONLY}`);
}
const nodeArg = argValue('--node-version');
if (nodeArg !== undefined && nodeArg !== INPUTS.node?.version) {
  throw new Error(`--node-version ${nodeArg} does not match the pinned ${INPUTS.node?.version}; update runtime-inputs.json with its digests`);
}
const DSH = '@deepseek-ai/dsh';

function hostPlatform() {
  if (process.platform === 'win32') return 'win';
  if (process.platform === 'darwin') return 'mac';
  return 'linux';
}

// execFileSync on Windows cannot resolve `.cmd` shims (corepack's pnpm)
// without shell interpretation; route through cmd.exe there.
function runPnpm(args, opts) {
  const env = pnpmEnv();
  if (process.platform === 'win32') {
    execFileSync('cmd.exe', ['/c', 'pnpm', ...args], { ...opts, stdio: 'inherit', env });
  } else {
    execFileSync('pnpm', args, { ...opts, stdio: 'inherit', env });
  }
}

// A cross-arch macOS bundle (x64 on an arm64 runner) must resolve native
// dependencies for the target arch: pnpm picks packages and prebuilds by the
// node it runs under, so PATH points at the bundled x64 node first.
function pnpmEnv() {
  if (PLATFORM !== 'mac' || ARCH !== 'x64') return process.env;
  const binDir = join(NODE_DIR, 'bin');
  return { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}` };
}

function step(msg) {
  console.log(`[bundle-runtime] ${msg}`);
}

// npm's scratch install created .bin shims that die with the scratch dir;
// recreate them for the bundled node. POSIX shims resolve the node binary
// relative to themselves (../../node after the flatten above) and Windows
// shims use %~dp0, so the runtime stays relocatable between the build host
// and the installed app bundle.
function writePnpmShims(nodeDir) {
  const binDir = join(nodeDir, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  const posixShim = (name) => `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")
exec "$basedir/../../node" "$basedir/../pnpm/bin/${name}.cjs" "$@"
`;
  const cmdShim = (name) => `@ECHO off
"%~dp0\\..\\..\\node.exe" "%~dp0\\..\\pnpm\\bin\\${name}.cjs" %*
`;
  for (const name of ['pnpm', 'pnpx']) {
    if (PLATFORM === 'win') {
      writeFileSync(join(binDir, `${name}.cmd`), cmdShim(name));
    } else {
      writeFileSync(join(binDir, name), posixShim(name), { mode: 0o755 });
    }
  }
  step('wrote pnpm/pnpx .bin shims');
}

function nodeArchive(version, platform, arch) {
  const base = `node-${version}-${platform}-${arch}`;
  const url = `https://nodejs.org/dist/${version}/${base}`;
  if (platform === 'win') return { name: `${base}.zip`, url: `${url}.zip` };
  return { name: `${base}.tar.xz`, url: `${url}.tar.xz` };
}

/**
 * Download one artifact and verify its pinned digest before anything reads it.
 * @param url - the artifact URL.
 * @param dest - the scratch file to write.
 * @param expectedSha256 - the digest from runtime-inputs.json; a missing pin
 *   aborts the build instead of staging unverified bytes.
 * @param options.metadata - the artifact is advisory metadata (a version
 *   record), not bytes that execute: its content is validated by the caller
 *   and a CDN edge may serve a differently-formatted record.
 */
async function downloadOnce(url, dest, expectedSha256, { metadata = false } = {}) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download ${url}: HTTP ${res.status}`);
  const out = createWriteStream(dest);
  for await (const chunk of res.body) {
    if (!out.write(chunk)) {
      await new Promise((resolve) => out.once('drain', resolve));
    }
  }
  await new Promise((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
    out.end();
  });
  const actual = sha256File(dest);
  if (!metadata && actual !== expectedSha256) {
    rmSync(dest, { force: true });
    throw new Error(`${url}: sha256 ${actual} does not match the pinned ${expectedSha256}`);
  }
}

/**
 * Download with retries: release CDNs on flaky lines (and CI runners on busy
 * networks) reset long transfers mid-stream; the digest check after a
 * successful attempt still catches a corrupted retry.
 */
async function download(url, dest, expectedSha256, options = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      await downloadOnce(url, dest, expectedSha256, options);
      break;
    } catch (error) {
      if (attempt >= 3) throw error;
      step(`download attempt ${attempt} failed (${error.message ?? error}), retrying`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 5_000));
    }
  }
}

/**
 * Deterministic digest of a directory tree: sha256 over `path\0bytes` for each
 * file in path order. Used where an archive's own bytes are not stable (a
 * codeload tarball) but its extracted content is fixed by the commit.
 * @param dir - the extracted tree root.
 * @returns the tree digest as lowercase hex.
 */
function treeSha256(dir) {
  const walk = (current) => readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
    const path = join(current, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
  const files = walk(dir)
    .map((path) => [relative(dir, path).split('\\').join('/'), path])
    .sort(([left], [right]) => (left < right ? -1 : 1));
  const hash = createHash('sha256');
  for (const [relativePath, path] of files) {
    hash.update(relativePath);
    hash.update('\0');
    hash.update(readFileSync(path));
  }
  return hash.digest('hex');
}

// GNU tar (often first on a Git Bash PATH) reads a `C:\...` path as a remote
// host:file pair, and cmd.exe inherits that PATH order. Windows' own bsdtar
// (System32, since 10 1803) accepts drive paths natively, so resolve it by
// absolute path and never depend on which tar the caller's PATH picks.
function extractTar(args) {
  if (process.platform === 'win32') {
    const systemTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(systemTar, args, { stdio: 'inherit' });
  } else {
    execFileSync('tar', args, { stdio: 'inherit' });
  }
}

function extract(archive, dest) {
  mkdirSync(dest, { recursive: true });
  step(`extract ${archive}`);
  if (archive.endsWith('.zip')) {
    // Windows ships bsdtar which reads zip archives; PowerShell's
    // Expand-Archive is not available in every environment. Linux's tar is
    // GNU tar and cannot read zip at all, so POSIX hosts use unzip.
    // TODO: POSIX zip extraction requires unzip on the builder. Linux CI
    // installs it explicitly, the Linux/macOS images ship it, and a missing
    // binary fails loud. Move to a JS inflater if a supported builder ever
    // lacks it.
    if (process.platform === 'win32') {
      extractTar(['-xf', archive, '-C', dest]);
    } else {
      execFileSync('unzip', ['-q', '-o', archive, '-d', dest], { stdio: 'inherit' });
    }
  } else {
    extractTar(['-xJf', archive, '-C', dest]);
  }
}

function findNodeDir(dir) {
  const top = readdirSync(dir).find((name) => name.startsWith('node-v'));
  if (!top) throw new Error(`no node-* directory inside ${dir}`);
  const base = join(dir, top);
  const exe = PLATFORM === 'win'
    ? join(base, 'node.exe')
    : join(base, 'bin', 'node');
  if (!existsSync(exe)) throw new Error(`missing ${exe}`);
  return base;
}

async function installNode() {
  const arch = ARCH;
  const os = PLATFORM === 'win' ? 'win' : PLATFORM === 'mac' ? 'darwin' : 'linux';
  // The pin is the only source of the version: `--node-version` may restate it
  // (a rebuild of the same release) but never move the build to another one
  // without the digests that go with it.
  const version = INPUTS.node?.version;
  if (typeof version !== 'string' || version === '') {
    throw new Error('runtime-inputs.json pins no node version');
  }
  const expected = INPUTS.node.sha256?.[`${os}-${arch}`];
  const archiveInfo = nodeArchive(version, os, arch);
  const tmp = join(RUNTIME, '.tmp');
  mkdirSync(tmp, { recursive: true });
  const archive = join(tmp, archiveInfo.name);
  await download(archiveInfo.url, archive, expected);
  extract(archive, tmp);
  rmSync(NODE_DIR, { recursive: true, force: true });
  mkdirSync(NODE_DIR, { recursive: true });
  // Copy the whole distribution (node binary + bundled npm) so the shell can
  // install plugins without an external toolchain.
  cpSync(findNodeDir(tmp), NODE_DIR, { recursive: true });
  // POSIX tarballs lay the binary under bin/ and bundled npm under
  // lib/node_modules/npm; flatten both to the layout the Windows zip ships,
  // which the rest of this script and the Rust shell resolve against.
  if (PLATFORM !== 'win') {
    renameSync(join(NODE_DIR, 'bin', 'node'), join(NODE_DIR, 'node'));
    rmSync(join(NODE_DIR, 'bin'), { recursive: true, force: true });
    mkdirSync(join(NODE_DIR, 'node_modules'), { recursive: true });
    renameSync(join(NODE_DIR, 'lib', 'node_modules', 'npm'), join(NODE_DIR, 'node_modules', 'npm'));
    rmSync(join(NODE_DIR, 'lib'), { recursive: true, force: true });
    rmSync(join(NODE_DIR, 'include'), { recursive: true, force: true });
    rmSync(join(NODE_DIR, 'share'), { recursive: true, force: true });
    // Re-create the bin/ shim directory the flatten removed: cross-arch
    // macOS pnpm operations must run under this bundled node so native
    // dependencies resolve for the target arch (see pnpmEnv).
    mkdirSync(join(NODE_DIR, 'bin'), { recursive: true });
    symlinkSync(join(NODE_DIR, 'node'), join(NODE_DIR, 'bin', 'node'));
  }
  rmSync(tmp, { recursive: true, force: true });
  writeFileSync(join(NODE_DIR, '.dsh-node-version'), `${version}\n`);
  verified.node = true;
  step(`node ${version} installed`);
}

/**
 * Assert an already-staged node tree is the pinned release. The incremental
 * path used to skip this entirely, so a runtime staged months ago rode into a
 * new installer while `runtime-inputs.json` said otherwise.
 *
 * The install writes a version stamp; a tree without one (an older runtime) is
 * checked by running the binary. A stamp avoids executing a binary staged for
 * another architecture, which a cross-arch build cannot do.
 */
function verifyStagedNode() {
  const pinned = INPUTS.node.version;
  const stamp = join(NODE_DIR, '.dsh-node-version');
  if (existsSync(stamp)) {
    const recorded = readFileSync(stamp, 'utf8').trim();
    if (recorded !== pinned) {
      throw new Error(`staged node is ${recorded}, the pin is ${pinned}; delete ${NODE_DIR} and re-run`);
    }
  } else {
    const exe = join(NODE_DIR, PLATFORM === 'win' ? 'node.exe' : 'node');
    if (!existsSync(exe)) throw new Error(`staged node binary missing at ${exe}`);
    let actual;
    try {
      actual = execFileSync(exe, ['--version'], { encoding: 'utf8' }).trim();
    } catch (error) {
      throw new Error(`cannot verify the staged node at ${exe} (stale or foreign arch): ${error.message}; delete ${NODE_DIR} and re-run`);
    }
    if (actual !== pinned) {
      throw new Error(`staged node ${actual} does not match the pinned ${pinned}; delete ${NODE_DIR} and re-run`);
    }
    writeFileSync(stamp, `${pinned}\n`);
  }
  verified.node = true;
  step(`node ${pinned} already staged, pin verified`);
}

async function deployDsh() {
  const repo = resolve(ROOT, '..', '..');
  if (!existsSync(join(repo, 'pnpm-workspace.yaml'))) {
    throw new Error(`repository root not found at ${repo}`);
  }
  step(`pnpm deploy ${DSH} into ${DSH_DIR}`);
  rmSync(DSH_DIR, { recursive: true, force: true });
  // --legacy: this workspace has no inject-workspace-packages. Peers are
  // required at runtime (npm's auto-install-peers behaviour), so force them
  // explicitly — pnpm deploy otherwise drops peer-only @deepseek-ai/* rows.
  runPnpm(
    ['deploy', DSH_DIR, '--filter', DSH, '--prod', '--legacy', '--config.auto-install-peers=true'],
    { cwd: repo },
  );
  // These two ship only through this closure: the shell mounts their profile
  // rows but owns no fallback, so a missing package surfaces as a dead settings
  // page (「缺少备份引擎」/「未启用隔空传送」) on every install. A merge once
  // dropped them from apps/cli; refuse to package that runtime.
  for (const name of ['@deepseek-ai/dsh-easel-backup', '@easel-dsh/easel-air-transfer']) {
    if (!existsSync(join(DSH_DIR, 'node_modules', name, 'package.json'))) {
      throw new Error(`deploy closure is missing ${name}; declare it in apps/cli dependencies`);
    }
  }
  step('easel runtime packages present in the deploy closure');

  const distSrc = join(repo, 'apps', 'web', 'dist');
  if (!existsSync(distSrc)) {
    throw new Error('apps/web/dist missing; run `pnpm run build` from the repository root first');
  }
  const distDest = join(DSH_DIR, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist');
  mkdirSync(distDest, { recursive: true });
  cpSync(distSrc, distDest, { recursive: true });
  step('web frontend dist copied into deployed closure');

  // deploy used --ignore-scripts (the repo root postinstall needs lefthook);
  // run the native installs we actually need inside the closure. node-pty's
  // prebuild.js downloads its prebuilt binary; koffi/better-sqlite3 ship
  // per-platform prebuilt npm packages.
  //
  // Belt-and-braces only: newer pnpm refuses `rebuild` inside a lockfile-less
  // deploy closure (ERR_PNPM_NO_LOCKFILE), and the workspace install already
  // produced node-pty's prebuilds/ directory, which deploy carries along. So a
  // failure here must not abort the bundle — the binaries are present either
  // way; flattenClosure() copies them to the top level.
  step('rebuild native modules in closure');
  try {
    runPnpm(['rebuild', 'node-pty'], { cwd: DSH_DIR });
  } catch (error) {
    step(`node-pty rebuild skipped (exit ${error?.status ?? '?'}); using the workspace prebuilds carried by deploy`);
  }

  // Ship pnpm so `dsh plugin` can install/update plugins inside the
  // desktop's web profile. Pin the same major as the deploy step
  // (store format must match) and install into a scratch prefix first —
  // `npm install --prefix <nodeDir>` would drop the bundled npm itself.
  const nodeExe = join(NODE_DIR, PLATFORM === 'win' ? 'node.exe' : 'node');
  const npmCli = join(NODE_DIR, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (!existsSync(npmCli)) {
    throw new Error(`bundled npm missing at ${npmCli}; node distribution incomplete`);
  }
  step('install pnpm into runtime');
  const pnpmVersion = '11.7.0'; // must match the pnpm used by pnpm deploy
  // A staged node distribution (reused from a previous install via the
  // "node already present" path) may already carry the exact pnpm this step
  // installs; skip the network install then — npm can refuse the scratch
  // prefix on locked-down Windows setups.
  const presentPnpmManifest = join(NODE_DIR, 'node_modules', 'pnpm', 'package.json');
  let pnpmPresent = false;
  if (existsSync(presentPnpmManifest)) {
    try {
      pnpmPresent = JSON.parse(readFileSync(presentPnpmManifest, 'utf8')).version === pnpmVersion;
    } catch { pnpmPresent = false; }
  }
  if (pnpmPresent) {
    step(`pnpm@${pnpmVersion} already present in the runtime, skipping install`);
  } else {
    const scratch = join(RUNTIME, '.tmp', 'pnpm-prefix');
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    // The scratch-local cache keeps staging hermetic: the host's global
    // npm-cache can be unwritable to npm (shared caches collect stale ACLs
    // and lock files) while staging must not depend on it.
    execFileSync(nodeExe, [npmCli, 'install', '--no-save', '--no-audit', '--no-fund', '--cache', join(RUNTIME, '.tmp', 'npm-cache'), '--prefix', scratch, `pnpm@${pnpmVersion}`], { stdio: 'inherit' });
    const pnpmPkg = join(scratch, 'node_modules', 'pnpm');
    if (!existsSync(pnpmPkg)) {
      throw new Error('pnpm did not install into scratch prefix');
    }
    rmSync(join(NODE_DIR, 'node_modules', 'pnpm'), { recursive: true, force: true });
    cpSync(pnpmPkg, join(NODE_DIR, 'node_modules', 'pnpm'), { recursive: true });
    rmSync(scratch, { recursive: true, force: true });
    step(`pnpm@${pnpmVersion} installed`);
  }

  // The scratch install's .bin shims die with it; recreate them so plugin
  // (via the shell's PATH prefix) and `dsh plugin` (via $DSH_HOME/node_modules)
  // can execute the bundled pnpm. The shims resolve the node binary relative
  // to themselves — the installed bundle path differs from the build path, so
  // absolute paths would break after packaging.
  writePnpmShims(NODE_DIR);

  flattenClosure();
  patchBrokenLinks(repo);
  patchMissingPeers(repo);
  if (PLATFORM === 'linux') pruneForeignLinuxPlatformPackages();
  if (PLATFORM === 'mac' || PLATFORM === 'linux') pruneForeignNativeModules();
  // Last: flattenClosure and the patch passes rebuild node_modules from the
  // store, which would overwrite an earlier dist patch.
  injectNotificationBridge(distDest);
}

// WebView2 denies the Web Notification permission in cross-origin iframes
// (wry answers only the clipboard PermissionRequested) and does not raise
// NewWindowRequested for target=_blank clicks from one (only the context-menu
// path does), so web notification plugins never fire and left-clicks on
// external links die in the desktop. Patch the served entry document with a
// host bridge that, inside the dsh iframe, routes both to the shell — native
// toasts through tauri-plugin-notification, external links through the
// opener plugin, and app-updater RPCs relayed by app.js to the Rust
// commands (easel_update_*; see app_update.rs). The WebKit shells load the UI
// top-level instead; there the updater bridge talks to the same commands over
// the Tauri IPC granted to the "app" window (capabilities/app-window.json).
// Plain-browser `dsh web` users stay untouched: no parent frame and no Tauri
// global means no bridge.
function injectNotificationBridge(distDest) {
  const entry = join(distDest, 'index.html');
  if (!existsSync(entry)) return;
  let html = readFileSync(entry, 'utf8');
  if (html.includes('dsh-desktop-host')) return;
  const bridge = `<script>
(() => {
  // WebKit shells navigate the window itself to the dsh UI, so that document
  // is top-level and has no shell page to postMessage. The "app" capability
  // grants this origin the Tauri IPC, so the updater RPC and events ride it
  // directly; the action map mirrors UPDATE_RPC in ui/dist/app.js.
  if (window === window.parent) {
    const host = window.__TAURI__
    const ipc = host && host.core && host.core.invoke
    if (typeof ipc !== "function") return
    const commands = {
      "update-state": "easel_update_state",
      "update-check": "easel_check_update",
      "update-install": "easel_install_update",
      "update-source-set": "easel_set_update_source",
    }
    window.__easelHostUpdate = {
      rpc: (action, args) => {
        const command = commands[action]
        if (command === undefined) return Promise.resolve({ ok: false, error: "unsupported action: " + action })
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve({ ok: false, error: "rpc timeout" }), 30000)
          ipc(command, args ?? {}).then(
            (data) => { clearTimeout(timer); resolve({ ok: true, data }) },
            (error) => { clearTimeout(timer); resolve({ ok: false, error: String(error ?? "invoke failed") }) },
          )
        })
      },
      onEvent: (name, cb) => {
        if (!host.event || typeof host.event.listen !== "function") return () => {}
        let unlisten = null
        let disposed = false
        host.event.listen(name, (event) => cb(event.payload)).then(
          (off) => { if (disposed) off(); else unlisten = off },
          (error) => { console.warn("[easel] updater event subscription failed:", name, error) },
        )
        return () => { disposed = true; if (unlisten !== null) unlisten() }
      },
    }
    return
  }
  const post = (payload) => window.parent.postMessage({ source: "dsh-desktop-host", ...payload }, "*")

  // Promise RPC into the shell page (app.js relays to the Rust updater
  // commands) plus event subscription for updater progress/notices. Results
  // and forwarded events arrive as postMessage with the same source and a
  // distinguishing kind, so only traffic the shell initiated matches here.
  let rpcSeq = 0
  const waiters = new Map()
  const eventSubs = {}
  window.addEventListener("message", (event) => {
    const data = event.data
    if (!data || data.source !== "dsh-desktop-host") return
    if (data.kind === "rpc-result" && data.id !== undefined) {
      const waiter = waiters.get(data.id)
      if (waiter) { waiters.delete(data.id); waiter(data) }
    } else if (data.kind === "rpc-event" && data.event) {
      for (const cb of eventSubs[data.event] ?? []) cb(data.payload)
    }
  })
  window.__easelHostUpdate = {
    rpc: (action, args) => new Promise((resolve) => {
      const id = ++rpcSeq
      waiters.set(id, resolve)
      post({ kind: "rpc", action, id, args: args ?? {} })
      setTimeout(() => { if (waiters.has(id)) { waiters.delete(id); resolve({ ok: false, error: "rpc timeout" }) } }, 30000)
    }),
    onEvent: (name, cb) => {
      (eventSubs[name] ??= []).push(cb)
      return () => { eventSubs[name] = eventSubs[name].filter((x) => x !== cb) }
    },
  }

  class DshNotification {
    constructor(title, options = {}) {
      post({ kind: "notify", title, body: options.body ?? "", tag: options.tag ?? null, requireInteraction: options.requireInteraction === true })
    }
    close() {}
    static permission = "granted"
    static requestPermission() { return Promise.resolve("granted") }
  }
  Object.defineProperty(window, "Notification", { configurable: true, value: DshNotification })

  // One click can reach this bridge twice: the anchor here, and the app's own
  // onClick calling window.open (markdown links do both). Defer the anchor
  // relay by one task so a window.open in the same gesture relays once and
  // cancels this one; anything still pending after the dispatch settles is a
  // plain link nobody handled. The pending slot cannot be cleared by a
  // microtask: checkpoints run between listeners inside one dispatch.
  let pendingOpen = null
  document.addEventListener("click", (event) => {
    const anchor = event.target.closest?.("a")
    if (!anchor) return
    const href = anchor.getAttribute("href")
    if (!href) return
    let url
    try { url = new URL(href, location.href) } catch { return }
    const external = url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:"
    if (external && (anchor.target === "_blank" || url.origin !== location.origin)) {
      event.preventDefault()
      pendingOpen = url.href
      setTimeout(() => {
        if (pendingOpen === null) return
        post({ kind: "open", url: pendingOpen })
        pendingOpen = null
      }, 0)
    }
  }, true)

  const nativeOpen = window.open
  window.open = (url, ...rest) => {
    try {
      const target = new URL(String(url), location.href)
      if (target.protocol === "http:" || target.protocol === "https:" || target.protocol === "mailto:") {
        pendingOpen = null
        post({ kind: "open", url: target.href })
        return null
      }
    } catch {}
    return nativeOpen(url, ...rest)
  }
})()
</script>`;
  // The bridge only runs inside a user's webview, where a syntax error would
  // ship as a dead updater/About section; compile it while packaging.
  new Script(bridge.slice('<script>'.length, bridge.lastIndexOf('</script>')));
  writeFileSync(entry, html.replace('</head>', `${bridge}\n  </head>`));
  step('desktop host bridge injected into web entry');
}

// pnpm deploys every platform's optional native binary, so the Linux closure
// carries musl and foreign-arch ELFs alongside the glibc x64 ones. AppImage
// bundling then fails: linuxdeploy deploys the dependencies of every ELF it
// finds, and a musl build's libc.musl has no glibc counterpart. Keep only the
// variants the app loads on this platform.
function pruneForeignLinuxPlatformPackages() {
  const topNm = join(DSH_DIR, 'node_modules');
  const foreign = (name) =>
    /(win32|darwin|freebsd|android)/i.test(name) ||
    /musl/i.test(name) ||
    /-linux-(?!x64\b)/i.test(name);
  const candidates = [];
  for (const entry of readdirSync(topNm, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('@')) {
      const scope = join(topNm, entry.name);
      for (const sub of readdirSync(scope, { withFileTypes: true })) {
        if (sub.isDirectory()) candidates.push(join(scope, sub.name));
      }
    } else {
      candidates.push(join(topNm, entry.name));
    }
  }
  const hits = candidates.filter((dir) => foreign(dir.split(/[\\/]/).pop()));
  for (const dir of hits) rmSync(dir, { recursive: true, force: true });

  // Native packages also embed foreign variants as subdirectories (koffi
  // ships musl_x64/ next to linux_x64/); linuxdeploy scans those ELFs the
  // same way, so drop every musl-named directory in the closure.
  let subHits = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = join(dir, entry.name);
      if (/musl/i.test(entry.name)) {
        rmSync(full, { recursive: true, force: true });
        subHits += 1;
      } else {
        walk(full);
      }
    }
  };
  walk(topNm);
  step(`pruned ${hits.length + subHits} foreign/musl path(s) from dsh closure`);
}

// Closures carry dead native files: Windows-only binaries (node-pty's conpty
// DLLs are renamed to .node and shipped on every platform) and wrong-arch
// prebuild copies left by the workspace install (a pty.node built for the
// other CPU shows up on both mac and linux closures). Loading a wrong-arch
// .node crashes the app at startup, so delete every *.node whose architecture
// does not cover the bundle target (files that are not loadable Mach-O/ELF go
// too). Parses headers directly instead of shelling out to file/lipo.
function pruneForeignNativeModules() {
  const topNm = join(DSH_DIR, 'node_modules');
  const isX64 = ARCH === 'x64';
  const targetCputype = isX64 ? 0x07 : 0x0c;   // CPU_TYPE_X86_64 / ARM64
  const targetMachine = isX64 ? 62 : 183;      // EM_X86_64 / EM_AARCH64
  let removed = 0;
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.name.endsWith('.node') && !nativeCovers(full, targetCputype, targetMachine)) {
        rmSync(full, { force: true });
        removed += 1;
      }
    }
  };
  visit(topNm);
  step(`pruned ${removed} foreign-arch native module(s) from ${PLATFORM} closure`);
}

// True when the file's declared architectures cover the target (Mach-O thin
// or fat via cputype, ELF via e_machine). PE and unknown formats never cover.
function nativeCovers(file, cputype, machine) {
  const fd = openSync(file, 'r');
  const buf = Buffer.alloc(4096);
  let n = 0;
  try {
    n = readSync(fd, buf, 0, 4096, 0);
  } finally {
    closeSync(fd);
  }
  const head = buf.subarray(0, n);
  if (n < 8) return false;
  const covers = (value) => (value & 0x00ff_ffff) === cputype;
  const magic = head.readUInt32BE(0);
  if (magic === 0xfeedface || magic === 0xfeedfacf) return covers(head.readUInt32BE(4));
  if (magic === 0xcefaedfe || magic === 0xcffaedfe) return covers(head.readUInt32LE(4));
  if (magic === 0xcafebabe) {
    const count = head.readUInt32BE(4);
    for (let i = 0; i < count; i++) {
      const off = 8 + i * 20;
      if (off + 4 > n) break;
      if (covers(head.readUInt32BE(off))) return true;
    }
    return false;
  }
  if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46 && n >= 20) {
    return head.readUInt16LE(18) === machine;
  }
  return false;
}

// pnpm deploy (legacy) does not install peer-only packages: rows that only
// appear in some package's peerDependencies get no .pnpm store entry and no
// symlink. Their imports then fail at runtime. Detect every non-optional
// peer with neither a store instance nor a top-level entry, and copy those
// from the repository's packages/ (and vendor/) tree into the closure's
// top-level node_modules. Packages that DO have a store instance keep their
// pnpm store resolution — hoisting everything would break third-party
// dependency lookup (e.g. zod) instead.
function copyPkgContents(src, dest) {
  if (!existsSync(src)) return;
  // The deploy step may have left a dangling link at dest; remove it first so
  // the copy writes a real directory (cpSync would otherwise follow it).
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  // dereference: store entries are symlinks; copy the contents, not the link
  // (a copied relative link would dangle at the top-level location). Drop
  // type declarations, source maps, tests and docs: the runtime never reads
  // them, they bloat the bundle, and type-declaration file names exceed
  // Windows' path limit inside the installer.
  cpSync(src, dest, {
    recursive: true,
    dereference: true,
    filter: (s) => {
      const parts = s.split(/[\\/]/);
      const last = parts.pop();
      if (last === 'node_modules') return false;
      if (last === 'test' || last === 'tests' || last === 'docs' || last === 'coverage' || last === '.github') return false;
      if (last.endsWith('.d.ts') || last.endsWith('.d.cts') || last.endsWith('.d.mts') || last.endsWith('.map')) return false;
      return true;
    },
  });
}

// The web profile's loader resolves every bundle/entry row from the profile
// directory via ESM, which never searches a pnpm virtual store. The deployed
// closure must therefore look like a traditional node_modules: flatten every
// package from .pnpm/*/node_modules into the top-level node_modules (the
// profile gets a junction to it, see dsh_runner.rs). copyPkgContents strips
// each package's own node_modules, so links are not followed.
function flattenClosure() {
  flattenNodeModules(join(DSH_DIR, 'node_modules'));
  // The virtual store is now redundant (everything it held is at the
  // top level); dropping it halves the bundle size.
  rmSync(join(DSH_DIR, 'node_modules', '.pnpm'), { recursive: true, force: true });
  // @mistralai (optional pi-ai provider dep) ships file names that exceed
  // Windows' path limit inside the NSIS installer; DeepSeek/other providers
  // never load it, so drop the whole package.
  rmSync(join(DSH_DIR, 'node_modules', '@mistralai'), { recursive: true, force: true });
  // Chrome DevTools' issue-description .md sources (236 files, 60-73-char
  // names under a deep path) also blow past the NSIS path limit. The devtools
  // chunks embed the description text at build time — the source files are
  // never read at runtime — so pruning them is lossless.
  rmSync(join(DSH_DIR, 'node_modules', '@deepseek-ai', 'dsh-experimental-inspector',
    'lib', 'devtools', 'models', 'issues_manager', 'descriptions'),
    { recursive: true, force: true });
  step('removed .pnpm virtual store, @mistralai, and overlong devtools docs');
}

// Turn a pnpm-style node_modules (virtual store + top-level links) into a
// traditional flat layout, so plugins copied to the user profile resolve
// their dependencies from the top level.
function flattenNodeModules(topNm) {
  const pnpmStore = join(topNm, '.pnpm');
  const isDir = (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  let copied = 0;
  if (!existsSync(pnpmStore)) {
    return;
  }
  for (const store of readdirSync(pnpmStore, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)) {
    const nm = join(pnpmStore, store, 'node_modules');
    if (!existsSync(nm)) continue;
    for (const entry of readdirSync(nm, { withFileTypes: true })) {
      if (entry.name === '.bin') continue;
      const full = join(nm, entry.name);
      // Store entries are symlinks; follow them via stat.
      if (entry.name.startsWith('@') && isDir(full)) {
        for (const sub of readdirSync(full, { withFileTypes: true })) {
          const subFull = join(full, sub.name);
          if (!isDir(subFull)) continue;
          copyPkgContents(subFull, join(topNm, entry.name, sub.name));
          copied += 1;
        }
      } else if (isDir(full) || entry.isFile()) {
        copyPkgContents(full, join(topNm, entry.name));
        copied += 1;
      }
    }
  }
  step(`flattened ${copied} packages into ${topNm}`);
}

// pnpm deploy (legacy) leaves dangling symlinks for dependency-chain rows it
// failed to install (e.g. dsh-base's dependencies dsh-llm/dsh-session have no
// store instance). Any link whose realpath is missing gets its package copied
// from the repository into the top-level node_modules.
function patchBrokenLinks(repo) {
  const pnpmStore = join(DSH_DIR, 'node_modules', '.pnpm');
  const topNm = join(DSH_DIR, 'node_modules');
  const pkgMap = buildPkgMap(repo);
  let fixed = 0;
  if (!existsSync(pnpmStore)) return;
  for (const store of readdirSync(pnpmStore, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)) {
    const nm = join(pnpmStore, store, 'node_modules');
    if (!existsSync(nm)) continue;
    for (const entry of readdirSync(nm, { withFileTypes: true })) {
      const full = join(nm, entry.name);
      const names = entry.name.startsWith('@')
        ? readdirSync(full, { withFileTypes: true }).map((s) => `${entry.name}/${s.name}`)
        : [entry.name];
      for (const name of names) {
        const linkPath = join(nm, ...name.split('/'));
        try {
          realpathSync(linkPath);
          continue; // link resolves
        } catch {
          // dangling
        }
        const dest = join(topNm, ...name.split('/'));
        if (existsSync(dest)) continue;
        const src = pkgMap.get(name);
        if (!src) {
          step(`WARN: dangling link ${name} has no repository package`);
          continue;
        }
        copyPkgContents(src, dest);
        fixed += 1;
        step(`patched broken link ${name}`);
      }
    }
  }
  step(`broken links patched: ${fixed}`);
}

function patchMissingPeers(repo) {
  const pnpmStore = join(DSH_DIR, 'node_modules', '.pnpm');
  const topNm = join(DSH_DIR, 'node_modules');
  const storeNames = existsSync(pnpmStore)
    ? new Set(readdirSync(pnpmStore, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name))
    : new Set();

  const missing = new Map();
  const allPkgs = [];
  // pnpm store entries are symlinks that can form cycles; walk real paths and
  // visit each once.
  const seen = new Set();
  const walk = (dir) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      let real;
      let isDir = false;
      try {
        real = realpathSync(full);
        isDir = statSync(real).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        if (seen.has(real)) continue;
        seen.add(real);
        walk(real);
      } else if (entry.name === 'package.json') {
        allPkgs.push(real);
      }
    }
  };
  walk(join(DSH_DIR, 'node_modules'));

  for (const pkgPath of allPkgs) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch {
      continue;
    }
    const peers = pkg.peerDependencies ?? {};
    const meta = pkg.peerDependenciesMeta ?? {};
    for (const name of Object.keys(peers)) {
      if (meta[name]?.optional) continue;
      if (existsSync(join(topNm, ...name.split('/')))) continue;
      const prefix = name.startsWith('@') ? `${name.replace('/', '+')}@` : `${name}@`;
      if ([...storeNames].some((s) => s.startsWith(prefix))) continue;
      if (!missing.has(name)) missing.set(name, pkg.name ?? pkgPath);
    }
  }

  const pkgMap = buildPkgMap(repo);
  let patched = 0;
  for (const [name, requiredBy] of missing) {
    const src = pkgMap.get(name);
    if (!src) {
      step(`WARN: peer ${name} (required by ${requiredBy}) has no repository package`);
      continue;
    }
    copyPkgContents(src, join(topNm, ...name.split('/')));
    patched += 1;
    step(`patched peer ${name}`);
  }
  step(`missing peers patched: ${patched}`);
}

function buildPkgMap(repo) {
  const map = new Map();
  const register = (pj) => {
    if (!existsSync(pj)) return;
    try {
      const pkg = JSON.parse(readFileSync(pj, 'utf8'));
      if (pkg.name) map.set(pkg.name, dirname(pj));
    } catch {
      // unparseable manifest: skip
    }
  };
  // packages/<group>/<pkg>/package.json
  const pkgsRoot = join(repo, 'packages');
  let groups = [];
  try {
    groups = readdirSync(pkgsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return map;
  }
  for (const g of groups) {
    const dir = join(pkgsRoot, g);
    let pkgs = [];
    try {
      pkgs = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      continue;
    }
    for (const pkg of pkgs) register(join(dir, pkg, 'package.json'));
  }
  // vendor/<name>/package.json (vendored Cordis, rescoped to @deepseek-ai/*)
  const vendorRoot = join(repo, 'vendor');
  let vendored = [];
  try {
    vendored = readdirSync(vendorRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return map;
  }
  for (const name of vendored) register(join(vendorRoot, name, 'package.json'));
  return map;
}

// A previously installed desktop runtime keeps a copy of the bundled
// `dsh-win-terminal-inspector` plugin.
// Offline or GitHub-blocked build hosts reuse those copies instead of
// re-downloading; set DSH_DESKTOP_PLUGIN_REUSE to point at such a runtime's
// plugins directory, or leave it unset to probe the default install location.
function reusePluginDir(name) {
  const candidates = [];
  if (process.env.DSH_DESKTOP_PLUGIN_REUSE) {
    candidates.push(join(process.env.DSH_DESKTOP_PLUGIN_REUSE, name));
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    candidates.push(join(localAppData, 'DeepSeek Harness Desktop', 'runtime', 'plugins', name));
  }
  return candidates.find((dir) => existsSync(dir));
}

/**
 * Stage one bundled plugin into runtime/plugins, reusing a previously
 * installed runtime's copy when available so offline or GitHub-blocked
 * hosts never hit the network. Returns true when the reuse path ran.
 * `verify` inspects the reuse source before it is copied: reuse is a source of
 * bytes like any download, and a stale installed copy is exactly what the pin
 * exists to catch.
 * @param name - the plugin directory name.
 * @param verify - digest check run on the source tree (and on an in-place dest).
 */
function stageReusablePlugin(name, verify) {
  const dest = join(PLUGINS_DIR, name);
  const reusable = reusePluginDir(name);
  if (reusable === undefined) return false;
  if (resolve(reusable) === resolve(dest)) {
    verify(dest); // already in place
    return true;
  }
  verify(reusable);
  rmSync(dest, { recursive: true, force: true });
  cpSync(reusable, dest, { recursive: true });
  step(`${name} reused from ${reusable}`);
  return true;
}

/**
 * Assert one staged inspector tree matches the pinned commit content.
 * @param dir - the staged (or reuse-source) plugin directory.
 */
function verifyInspectorTree(dir) {
  const pin = INPUTS.winTerminalInspector;
  if (typeof pin?.treeSha256 !== 'string') {
    throw new Error('runtime-inputs.json pins no winTerminalInspector tree');
  }
  const actual = treeSha256(dir);
  if (actual !== pin.treeSha256) {
    throw new Error(`dsh-win-terminal-inspector at ${dir} hashes to ${actual}, not the pinned ${pin.treeSha256}`);
  }
}

async function installWinTerminalInspector() {
  if (PLATFORM !== 'win') return; // nothing staged, so nothing verified
  const pin = INPUTS.winTerminalInspector;
  if (typeof pin?.commit !== 'string' || !/^[0-9a-f]{40}$/.test(pin.commit)) {
    throw new Error('runtime-inputs.json pins no winTerminalInspector commit');
  }
  const dest = join(PLUGINS_DIR, 'dsh-win-terminal-inspector');
  if (stageReusablePlugin('dsh-win-terminal-inspector', verifyInspectorTree)) {
    verified.plugins = true;
    step('dsh-win-terminal-inspector reuse verified against the pin');
    return;
  }
  rmSync(dest, { recursive: true, force: true });
  // codeload.github.com is reachable from build sandboxes where github.com's
  // git port is not; a tarball also avoids shipping a nested .git. The commit,
  // not a branch, so the code cannot change under the same URL.
  const url = `https://codeload.github.com/clearkurt/dsh-win-terminal-inspector/tar.gz/${pin.commit}`;
  const archive = join(RUNTIME, '.wti.tar.gz');
  await download(url, archive, pin.tarballSha256);
  const tmp = join(PLUGINS_DIR, '.wti-tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  extractTar(['-xzf', archive, '-C', tmp]);
  const top = readdirSync(tmp).find((name) => name.startsWith('dsh-win-terminal-inspector-'));
  if (!top) throw new Error(`unexpected tarball layout in ${tmp}`);
  verifyInspectorTree(join(tmp, top));
  cpSync(join(tmp, top), dest, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  rmSync(archive, { force: true });
  verified.plugins = true;
  step('dsh-win-terminal-inspector installed');
}

// The Jimeng (Dreamina) CLIs are single binaries published by 即梦 for agent
// workflows: `dreamina` drives image/video generation, `dreamina-canvas` drives
// the collaborative canvas. They are bundled so the agent can drive them
// without a per-machine install; the agent-side usage contract is the skills
// the CLIs publish themselves, staged verbatim under skills/. The shell puts
// bin/ on the agent PATH after the inherited PATH, so a per-user install made
// through the CLIs' own installers keeps precedence over the bundled copy.
// The main CLI's CDN publishes binaries and its agent skill under
// dreamina_cli_beta/ while version.json lives one level up; the installer
// writes that version.json as the record for what it staged, so the pairing
// is the CDN's own.
const DREAMINA_CDN_ROOT =
  process.env.DREAMINA_CLI_DOWNLOAD_ROOT
  ?? 'https://lf3-static.bytednsdoc.com/obj/eden-cn/psj_hupthlyk/ljhwZthlaukjlkulzlp';
const DREAMINA_CDN_BASE = `${DREAMINA_CDN_ROOT}/dreamina_cli_beta`;
const DREAMINA_CANVAS_CDN_BASE =
  process.env.DREAMINA_CANVAS_DOWNLOAD_BASE
  ?? 'https://jimeng.jianying.com/canvas-cli/install/1_0_0_50';

function dreaminaTarget() {
  if (PLATFORM === 'win') return { os: 'windows', arch: 'amd64', ext: '.exe' };
  const os = PLATFORM === 'mac' ? 'darwin' : 'linux';
  const arch = ARCH === 'x64' ? 'amd64' : ARCH;
  return { os, arch, ext: '' };
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function dreaminaStagedComplete(exe, canvasExe) {
  return existsSync(join(DREAMINA_DIR, 'VERSION'))
    && existsSync(join(DREAMINA_DIR, 'bin', exe))
    && existsSync(join(DREAMINA_DIR, 'bin', canvasExe))
    && existsSync(join(DREAMINA_DIR, 'skills', 'dreamina-cli', 'SKILL.md'))
    && existsSync(join(DREAMINA_DIR, 'skills', 'dreamina-canvas-cli', 'SKILL.md'));
}

// A previously installed desktop runtime keeps the same dreamina tree.
// Offline or CDN-blocked build hosts reuse that copy instead of
// re-downloading; DSH_DESKTOP_DREAMINA_REUSE overrides the probe.
function reuseDreaminaDir(exe, canvasExe) {
  const candidates = [];
  if (process.env.DSH_DESKTOP_DREAMINA_REUSE) {
    candidates.push(process.env.DSH_DESKTOP_DREAMINA_REUSE);
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(join(process.env.LOCALAPPDATA, 'Easel-dsh', 'app', 'runtime', 'dreamina'));
  }
  if (process.platform === 'darwin') {
    candidates.push('/Applications/Easel-dsh.app/Contents/Resources/runtime/dreamina');
  }
  return candidates.find((dir) =>
    existsSync(join(dir, 'VERSION'))
    && existsSync(join(dir, 'bin', exe))
    && existsSync(join(dir, 'bin', canvasExe))
    && existsSync(join(dir, 'skills', 'dreamina-cli', 'SKILL.md'))
    && existsSync(join(dir, 'skills', 'dreamina-canvas-cli', 'SKILL.md')));
}

/**
 * Assert one staged Dreamina tree matches the pins (version record + both
 * executable bytes + the published skill). The skip and reuse paths used to
 * carry whatever the previous build left behind.
 * @param dir - runtime/dreamina (or a reuse source to be copied from).
 * @param exe - the staged main CLI file name.
 * @param canvasExe - the staged canvas CLI file name.
 * @param pin - INPUTS.dreamina.
 * @param pinned - the per-target entry from pin.files.
 */
function verifyStagedDreamina(dir, exe, canvasExe, pin, pinned) {
  let recorded;
  try {
    recorded = JSON.parse(readFileSync(join(dir, 'VERSION'), 'utf8'));
  } catch {
    throw new Error(`staged dreamina at ${dir} has no readable VERSION`);
  }
  if (recorded.dreamina !== pin.version || recorded.canvas !== pin.canvasVersion) {
    throw new Error(`staged dreamina ${recorded.dreamina}/${recorded.canvas} does not match the pinned ${pin.version}/${pin.canvasVersion}`);
  }
  for (const [name, expected] of [[exe, pinned.cliSha256], [canvasExe, pinned.canvasSha256]]) {
    const file = join(dir, 'bin', name);
    const actual = sha256File(file);
    if (actual !== expected) {
      throw new Error(`${name} at ${file} hashes to ${actual}, not the pinned ${expected}`);
    }
  }
  const skill = join(dir, 'skills', 'dreamina-cli', 'SKILL.md');
  const actual = sha256File(skill);
  if (actual !== pin.skillSha256) {
    throw new Error(`${skill} hashes to ${actual}, not the pinned ${pin.skillSha256}`);
  }
}

/**
 * Write the staged Dreamina tree from already-verified sources: exactly the
 * two binaries, the two published skills, and the version record — nothing the
 * source tree happens to carry as well.
 * @param parts.binary - the main CLI to stage.
 * @param parts.canvas - the canvas CLI to stage.
 * @param parts.skill - the main CLI's published SKILL.md.
 * @param parts.canvasSkill - the canvas CLI's published skill directory.
 * @param version - the pinned main CLI version to record.
 * @param canvasVersion - the pinned canvas version to record.
 */
function writeDreaminaTree({ binary, canvas, skill, canvasSkill }, version, canvasVersion) {
  rmSync(DREAMINA_DIR, { recursive: true, force: true });
  mkdirSync(join(DREAMINA_DIR, 'bin'), { recursive: true });
  cpSync(binary, join(DREAMINA_DIR, 'bin', basename(binary)));
  cpSync(canvas, join(DREAMINA_DIR, 'bin', basename(canvas)));
  if (PLATFORM !== 'win') {
    chmodSync(join(DREAMINA_DIR, 'bin', basename(binary)), 0o755);
    chmodSync(join(DREAMINA_DIR, 'bin', basename(canvas)), 0o755);
  }
  const skills = join(DREAMINA_DIR, 'skills');
  mkdirSync(join(skills, 'dreamina-cli'), { recursive: true });
  cpSync(skill, join(skills, 'dreamina-cli', 'SKILL.md'));
  cpSync(canvasSkill, join(skills, 'dreamina-canvas-cli'), { recursive: true });
  writeFileSync(
    join(DREAMINA_DIR, 'VERSION'),
    `${JSON.stringify({ dreamina: version, canvas: canvasVersion }, null, 2)}\n`,
  );
}

/**
 * Stage the bundled Jimeng CLIs and their published agent skills into
 * runtime/dreamina. Downloads land in a scratch dir and the staged tree is
 * replaced only after every artifact verifies, so a failed run never leaves a
 * half-staged bundle. The canvas CDN publishes per-artifact checksums; the
 * main CLI's CDN does not, so its version.json is the version record.
 */
async function stageDreamina() {
  const { os, arch, ext } = dreaminaTarget();
  const exe = `dreamina${ext}`;
  const canvasExe = `dreamina-canvas${ext}`;
  const pin = INPUTS.dreamina;
  const target = `${os}-${arch}`;
  const pinned = pin?.files?.[target];
  if (pinned === undefined) {
    throw new Error(`runtime-inputs.json pins no dreamina build for ${target}`);
  }
  if (dreaminaStagedComplete(exe, canvasExe)) {
    verifyStagedDreamina(DREAMINA_DIR, exe, canvasExe, pin, pinned);
    verified.dreamina = true;
    step('dreamina CLIs already staged, pins verified');
    return;
  }
  const reusable = reuseDreaminaDir(exe, canvasExe);
  if (reusable !== undefined) {
    verifyStagedDreamina(reusable, exe, canvasExe, pin, pinned);
    writeDreaminaTree({
      binary: join(reusable, 'bin', exe),
      canvas: join(reusable, 'bin', canvasExe),
      skill: join(reusable, 'skills', 'dreamina-cli', 'SKILL.md'),
      canvasSkill: join(reusable, 'skills', 'dreamina-canvas-cli'),
    }, pin.version, pin.canvasVersion);
    verified.dreamina = true;
    step(`dreamina CLIs reused from ${reusable} (pins verified)`);
    return;
  }

  const tmp = join(RUNTIME, '.dreamina-tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    // The main CDN serves one mutable version.json; edges have answered with
    // different records for the same URL. The parsed version is pinned, and
    // the bytes that execute below are pinned individually.
    await download(`${DREAMINA_CDN_ROOT}/version.json`, join(tmp, 'dreamina-version.json'), undefined, { metadata: true });
    const servedVersion = JSON.parse(readFileSync(join(tmp, 'dreamina-version.json'), 'utf8')).version;
    if (servedVersion !== pin.version) {
      // Edges serve different records for this mutable URL. The binaries are
      // digest-pinned, so a stale record is only a version-label drift; record
      // the pinned version and say so.
      step(`warning: dreamina version.json served ${servedVersion}, pinned ${pin.version}; binaries decide`);
    }
    await download(
      `${DREAMINA_CDN_BASE}/dreamina_cli_${os}_${arch}${ext}`,
      join(tmp, exe),
      pinned.cliSha256,
    );
    await download(`${DREAMINA_CDN_BASE}/SKILL.md`, join(tmp, 'dreamina-SKILL.md'), pin.skillSha256);

    const canvasBinary = `dreamina-canvas_${os}_${arch}${ext}`;
    await download(`${DREAMINA_CANVAS_CDN_BASE}/payload.sha256`, join(tmp, 'payload.sha256'), pin.canvasPayloadSha256);
    const checksums = new Map(
      readFileSync(join(tmp, 'payload.sha256'), 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => {
          const [hash, name] = line.trim().split(/\s+/);
          return [name, hash];
        }),
    );
    // The CDN's own payload.sha256 is same-origin with the artifacts, so it
    // only catches corruption. The executable and the skill tarball are pinned
    // here; version.json/skill.tar.gz keep the CDN list as a second check.
    const canvasArtifacts = [
      [canvasBinary, pinned.canvasSha256],
      ['skill.tar.gz', pin.canvasSkillSha256],
      ['version.json', undefined],
    ];
    for (const [name, expected] of canvasArtifacts) {
      if (!checksums.has(name)) {
        throw new Error(`canvas payload.sha256 does not list ${name}`);
      }
      await download(`${DREAMINA_CANVAS_CDN_BASE}/${name}`, join(tmp, name), expected ?? checksums.get(name));
      const actual = sha256File(join(tmp, name));
      if (actual !== checksums.get(name)) {
        throw new Error(`${name}: sha256 ${actual} does not match the CDN list ${checksums.get(name)}`);
      }
    }
    const canvasVersion = JSON.parse(readFileSync(join(tmp, 'version.json'), 'utf8')).version;
    if (canvasVersion !== pin.canvasVersion) {
      throw new Error(`canvas CDN now serves ${canvasVersion}, runtime-inputs.json pins ${pin.canvasVersion}`);
    }

    const skillSrc = join(tmp, 'dreamina-canvas-cli');
    mkdirSync(skillSrc, { recursive: true });
    extractTar(['-xzf', join(tmp, 'skill.tar.gz'), '-C', skillSrc]);
    if (!existsSync(join(skillSrc, 'dreamina-canvas-cli', 'SKILL.md'))) {
      throw new Error('canvas skill.tar.gz is missing dreamina-canvas-cli/SKILL.md');
    }

    writeDreaminaTree({
      binary: join(tmp, exe),
      canvas: join(tmp, canvasBinary),
      skill: join(tmp, 'dreamina-SKILL.md'),
      canvasSkill: join(skillSrc, 'dreamina-canvas-cli'),
    }, pin.version, pin.canvasVersion);
    step(`dreamina ${pin.version} + dreamina-canvas ${pin.canvasVersion} staged into runtime/dreamina`);
    verified.dreamina = true;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function dreaminaVersions() {
  try {
    return JSON.parse(readFileSync(join(DREAMINA_DIR, 'VERSION'), 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Target table for the LibTV release archives. The vendor names the macOS
 * builds `macos-*` and the Windows build `windows-*`; the stage keys follow
 * the dreamina convention (os-arch).
 * @returns the runtime-inputs target key and the executable name to stage.
 */
function libtvTarget() {
  const arch = ARCH === 'x64' ? 'amd64' : ARCH;
  if (PLATFORM === 'win') return { target: `windows-${arch}`, exe: 'libtv.exe' };
  if (PLATFORM === 'mac') return { target: `darwin-${arch}`, exe: 'libtv' };
  return { target: `linux-${arch}`, exe: 'libtv' };
}

/**
 * Locate a file anywhere inside an extracted archive (the vendor zips wrap
 * the binary in a per-platform directory).
 * @param dir - extracted tree root.
 * @param name - exact file name to find.
 * @returns the file path, or undefined when the tree does not contain it.
 */
function findFile(dir, name) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findFile(path, name);
      if (nested !== undefined) return nested;
    } else if (entry.name === name) {
      return path;
    }
  }
  return undefined;
}

function libtvStagedComplete(exe) {
  return existsSync(join(LIBTV_DIR, 'VERSION'))
    && existsSync(join(LIBTV_DIR, 'bin', exe))
    && existsSync(join(LIBTV_DIR, 'skills', 'libtv-cli', 'SKILL.md'));
}

// A previously installed desktop runtime keeps the same libtv tree; reuse it
// offline. DSH_DESKTOP_LIBTV_REUSE overrides the probe.
function reuseLibtvDir(exe) {
  const candidates = [];
  if (process.env.DSH_DESKTOP_LIBTV_REUSE) {
    candidates.push(process.env.DSH_DESKTOP_LIBTV_REUSE);
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(join(process.env.LOCALAPPDATA, 'Easel-dsh', 'app', 'runtime', 'libtv'));
  }
  if (process.platform === 'darwin') {
    candidates.push('/Applications/Easel-dsh.app/Contents/Resources/runtime/libtv');
  }
  return candidates.find((dir) =>
    existsSync(join(dir, 'VERSION'))
    && existsSync(join(dir, 'bin', exe))
    && existsSync(join(dir, 'skills', 'libtv-cli', 'SKILL.md')));
}

/**
 * Assert one staged LibTV tree matches the pins: version record, executable
 * bytes, and the published skill tree.
 * @param dir - runtime/libtv (or a reuse source to be copied from).
 * @param exe - the staged executable file name.
 * @param pin - INPUTS.libtv.
 * @param pinned - the per-target entry from pin.files.
 */
function verifyStagedLibtv(dir, exe, pin, pinned) {
  let recorded;
  try {
    recorded = JSON.parse(readFileSync(join(dir, 'VERSION'), 'utf8'));
  } catch {
    throw new Error(`staged libtv at ${dir} has no readable VERSION`);
  }
  if (recorded.libtv !== pin.version) {
    throw new Error(`staged libtv ${recorded.libtv} does not match the pinned ${pin.version}`);
  }
  const binary = join(dir, 'bin', exe);
  const actual = sha256File(binary);
  if (actual !== pinned.cliSha256) {
    throw new Error(`${binary} hashes to ${actual}, not the pinned ${pinned.cliSha256}`);
  }
  const skill = join(dir, 'skills', 'libtv-cli');
  const tree = treeSha256(skill);
  if (tree !== pin.skillTreeSha256) {
    throw new Error(`${skill} hashes to ${tree}, not the pinned ${pin.skillTreeSha256}`);
  }
}

/**
 * Write the staged LibTV tree from already-verified sources: the binary, the
 * vendor's whole skill package, and the version record.
 * @param parts.binary - the CLI executable to stage.
 * @param parts.skillDir - the extracted skill package root (SKILL.md at top).
 * @param version - the pinned CLI version to record.
 */
function writeLibtvTree({ binary, skillDir }, version) {
  rmSync(LIBTV_DIR, { recursive: true, force: true });
  mkdirSync(join(LIBTV_DIR, 'bin'), { recursive: true });
  cpSync(binary, join(LIBTV_DIR, 'bin', basename(binary)));
  if (PLATFORM !== 'win') {
    chmodSync(join(LIBTV_DIR, 'bin', basename(binary)), 0o755);
  }
  cpSync(skillDir, join(LIBTV_DIR, 'skills', 'libtv-cli'), { recursive: true });
  writeFileSync(join(LIBTV_DIR, 'VERSION'), `${JSON.stringify({ libtv: version }, null, 2)}\n`);
}

/**
 * Stage the bundled LibTV CLI and its published agent skill into
 * runtime/libtv. Downloads land in a scratch dir and the staged tree is
 * replaced only after the archive, executable and skill tree all verify: a
 * failed download or check leaves the previous tree untouched, and a copy
 * that dies mid-way leaves a partial tree without the last-written VERSION
 * that the next run rejects and restages.
 */
async function stageLibtv() {
  const { target, exe } = libtvTarget();
  const pin = INPUTS.libtv;
  const pinned = pin?.files?.[target];
  if (pinned === undefined) {
    throw new Error(`runtime-inputs.json pins no libtv build for ${target}`);
  }
  if (libtvStagedComplete(exe)) {
    verifyStagedLibtv(LIBTV_DIR, exe, pin, pinned);
    verified.libtv = true;
    step('libtv CLI already staged, pins verified');
    return;
  }
  const reusable = reuseLibtvDir(exe);
  if (reusable !== undefined) {
    verifyStagedLibtv(reusable, exe, pin, pinned);
    writeLibtvTree({
      binary: join(reusable, 'bin', exe),
      skillDir: join(reusable, 'skills', 'libtv-cli'),
    }, pin.version);
    verified.libtv = true;
    step(`libtv CLI reused from ${reusable} (pins verified)`);
    return;
  }

  const tmp = join(RUNTIME, '.libtv-tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    const archive = join(tmp, pinned.zip);
    await download(`${pin.baseUrl}/${pinned.zip}`, archive, pinned.zipSha256);
    const unpacked = join(tmp, 'cli');
    extract(archive, unpacked);
    const binary = findFile(unpacked, exe);
    if (binary === undefined) {
      throw new Error(`${pinned.zip} contains no ${exe}`);
    }
    const actual = sha256File(binary);
    if (actual !== pinned.cliSha256) {
      throw new Error(`${exe}: sha256 ${actual} does not match the pinned ${pinned.cliSha256}`);
    }

    // The skill package is the CLI's agent manual and ships versioned beside
    // it; the whole tree is staged so SKILL.md's relative links resolve.
    const skillZip = join(tmp, pin.skillZip);
    await download(`${pin.baseUrl}/${pin.skillZip}`, skillZip, pin.skillZipSha256);
    const skillDir = join(tmp, 'skill');
    extract(skillZip, skillDir);
    const tree = treeSha256(skillDir);
    if (tree !== pin.skillTreeSha256) {
      throw new Error(`libtv skill tree hashes to ${tree}, not the pinned ${pin.skillTreeSha256}`);
    }

    writeLibtvTree({ binary, skillDir }, pin.version);
    step(`libtv ${pin.version} (${target}) staged into runtime/libtv`);
    verified.libtv = true;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function libtvVersions() {
  try {
    return JSON.parse(readFileSync(join(LIBTV_DIR, 'VERSION'), 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Target key for the douyin-open-cli release tarballs. The vendor ships
 * darwin/linux tarballs only; Windows keeps the Playwright publish runner,
 * so the douyin step is a recorded no-op on a Windows build host.
 */
function douyinTarget() {
  if (PLATFORM === 'win') return null;
  const arch = ARCH === 'x64' ? 'amd64' : ARCH;
  return { target: `${PLATFORM === 'mac' ? 'darwin' : 'linux'}-${arch}`, exe: 'douyin-open-cli' };
}

function douyinStagedComplete(exe) {
  return existsSync(join(DOUYIN_DIR, 'VERSION'))
    && existsSync(join(DOUYIN_DIR, 'bin', exe))
    && existsSync(join(DOUYIN_DIR, 'skills', 'douyin-open-cli', 'SKILL.md'));
}

// A previously installed desktop runtime keeps the same douyin tree; reuse it
// offline. DSH_DESKTOP_DOUYIN_REUSE overrides the probe.
function reuseDouyinDir(exe) {
  const candidates = [];
  if (process.env.DSH_DESKTOP_DOUYIN_REUSE) {
    candidates.push(process.env.DSH_DESKTOP_DOUYIN_REUSE);
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(join(process.env.LOCALAPPDATA, 'Easel-dsh', 'app', 'runtime', 'douyin'));
  }
  if (process.platform === 'darwin') {
    candidates.push('/Applications/Easel-dsh.app/Contents/Resources/runtime/douyin');
  }
  return candidates.find((dir) =>
    existsSync(join(dir, 'VERSION'))
    && existsSync(join(dir, 'bin', exe))
    && existsSync(join(dir, 'skills', 'douyin-open-cli', 'SKILL.md')));
}

/**
 * Assert one staged douyin tree matches the pins: version record, executable
 * bytes, and the published skill tree.
 * @param dir - runtime/douyin (or a reuse source to be copied from).
 * @param exe - the staged executable file name.
 * @param pin - INPUTS.douyin.
 * @param pinned - the per-target entry from pin.files.
 */
function verifyStagedDouyin(dir, exe, pin, pinned) {
  let recorded;
  try {
    recorded = JSON.parse(readFileSync(join(dir, 'VERSION'), 'utf8'));
  } catch {
    throw new Error(`staged douyin at ${dir} has no readable VERSION`);
  }
  if (recorded.douyin !== pin.version) {
    throw new Error(`staged douyin ${recorded.douyin} does not match the pinned ${pin.version}`);
  }
  const binary = join(dir, 'bin', exe);
  const actual = sha256File(binary);
  if (actual !== pinned.cliSha256) {
    throw new Error(`${binary} hashes to ${actual}, not the pinned ${pinned.cliSha256}`);
  }
  const skill = join(dir, 'skills', 'douyin-open-cli');
  const tree = treeSha256(skill);
  if (tree !== pin.skillTreeSha256) {
    throw new Error(`${skill} hashes to ${tree}, not the pinned ${pin.skillTreeSha256}`);
  }
}

/**
 * Write the staged douyin tree from already-verified sources: the binary, the
 * official skill package (it ships inside the same tarball), and the version
 * record.
 * @param parts.binary - the CLI executable to stage.
 * @param parts.skillDir - the extracted skill package root (SKILL.md at top).
 * @param version - the pinned CLI version to record.
 */
function writeDouyinTree({ binary, skillDir }, version) {
  rmSync(DOUYIN_DIR, { recursive: true, force: true });
  mkdirSync(join(DOUYIN_DIR, 'bin'), { recursive: true });
  cpSync(binary, join(DOUYIN_DIR, 'bin', basename(binary)));
  if (PLATFORM !== 'win') {
    chmodSync(join(DOUYIN_DIR, 'bin', basename(binary)), 0o755);
  }
  cpSync(skillDir, join(DOUYIN_DIR, 'skills', 'douyin-open-cli'), { recursive: true });
  writeFileSync(join(DOUYIN_DIR, 'VERSION'), `${JSON.stringify({ douyin: version }, null, 2)}\n`);
}

/**
 * Stage the bundled douyin-open-cli and its published agent skill into
 * runtime/douyin. Downloads land in a scratch dir and the staged tree is
 * replaced only after the tarball (official SHA256SUMS pin), the extracted
 * executable and the skill tree all verify: a failed download or check leaves
 * the previous tree untouched, and a copy that dies mid-way leaves a partial
 * tree without the last-written VERSION that the next run rejects and
 * restages.
 */
async function stageDouyin() {
  const selected = douyinTarget();
  if (selected === null) {
    step('douyin CLI not bundled on Windows; publish keeps the Playwright runner');
    return;
  }
  const { target, exe } = selected;
  const pin = INPUTS.douyin;
  const pinned = pin?.files?.[target];
  if (pinned === undefined) {
    throw new Error(`runtime-inputs.json pins no douyin build for ${target}`);
  }
  if (douyinStagedComplete(exe)) {
    verifyStagedDouyin(DOUYIN_DIR, exe, pin, pinned);
    verified.douyin = true;
    step('douyin CLI already staged, pins verified');
    return;
  }
  const reusable = reuseDouyinDir(exe);
  if (reusable !== undefined) {
    verifyStagedDouyin(reusable, exe, pin, pinned);
    writeDouyinTree({
      binary: join(reusable, 'bin', exe),
      skillDir: join(reusable, 'skills', 'douyin-open-cli'),
    }, pin.version);
    verified.douyin = true;
    step(`douyin CLI reused from ${reusable} (pins verified)`);
    return;
  }

  const tmp = join(RUNTIME, '.douyin-tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    const archive = join(tmp, pinned.tar);
    await download(`${pin.baseUrl}${pinned.tar}`, archive, pinned.tarSha256);
    extractTar(['-xzf', archive, '-C', tmp]);
    const binary = join(tmp, exe);
    if (!existsSync(binary)) {
      throw new Error(`${pinned.tar} contains no ${exe} at its root`);
    }
    const actual = sha256File(binary);
    if (actual !== pinned.cliSha256) {
      throw new Error(`${exe}: sha256 ${actual} does not match the pinned ${pinned.cliSha256}`);
    }
    // The skill package is the CLI's agent manual and ships beside the
    // binary in the same tarball; the whole tree is staged so SKILL.md's
    // relative links resolve.
    const skillDir = join(tmp, 'skills', 'douyin-open-cli');
    if (!existsSync(join(skillDir, 'SKILL.md'))) {
      throw new Error(`${pinned.tar} contains no skills/douyin-open-cli/SKILL.md`);
    }
    const tree = treeSha256(skillDir);
    if (tree !== pin.skillTreeSha256) {
      throw new Error(`douyin skill tree hashes to ${tree}, not the pinned ${pin.skillTreeSha256}`);
    }

    writeDouyinTree({ binary, skillDir }, pin.version);
    step(`douyin-open-cli ${pin.version} (${target}) staged into runtime/douyin`);
    verified.douyin = true;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function douyinVersions() {
  try {
    return JSON.parse(readFileSync(join(DOUYIN_DIR, 'VERSION'), 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Target key and interpreter path (relative to the staged python root) for
 * the python-build-standalone install_only archive. The vendor names the
 * platforms with their GNU/MSVC triples; the stage keys follow the dreamina
 * convention (os-arch).
 */
function pythonTarget() {
  if (PLATFORM === 'win') return { target: 'windows-amd64', interpreter: 'python.exe' };
  const arch = ARCH === 'x64' ? 'amd64' : ARCH;
  const target = `${PLATFORM === 'mac' ? 'darwin' : 'linux'}-${arch}`;
  return { target, interpreter: join('bin', 'python3') };
}

/** Scripts directory pip installs console scripts into ('Scripts' on Windows). */
function pythonScriptsDir(dir) {
  return PLATFORM === 'win' ? join(dir, 'Scripts') : join(dir, 'bin');
}

/** Posix site-packages (the layout embeds the minor version in one path segment). */
function posixSitePackages(dir) {
  const libDir = join(dir, 'lib');
  const found = readdirSync(libDir).find((entry) => entry.startsWith('python3.'));
  return found === undefined ? join(libDir, 'python3') : join(libDir, found, 'site-packages');
}

function pythonMarker(dir) {
  // `playwright` is the heaviest pinned package, so its site-packages presence
  // means provisioning finished; VERSION is written after it as the seal.
  const sitePackages = PLATFORM === 'win'
    ? join(dir, 'Lib', 'site-packages')
    : posixSitePackages(dir);
  return existsSync(join(sitePackages, 'playwright'));
}

function pythonStagedComplete(interpreter) {
  return existsSync(join(PYTHON_DIR, 'VERSION'))
    && existsSync(join(PYTHON_DIR, interpreter))
    && pythonMarker(PYTHON_DIR);
}

// A previously installed desktop runtime keeps the same python tree; reuse it
// offline. DSH_DESKTOP_PYTHON_REUSE overrides the probe.
function reusePythonDir(interpreter) {
  const candidates = [];
  if (process.env.DSH_DESKTOP_PYTHON_REUSE) {
    candidates.push(process.env.DSH_DESKTOP_PYTHON_REUSE);
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(join(process.env.LOCALAPPDATA, 'Easel-dsh', 'app', 'runtime', 'python'));
  }
  if (process.platform === 'darwin') {
    candidates.push('/Applications/Easel-dsh.app/Contents/Resources/runtime/python');
  }
  return candidates.find((dir) => existsSync(join(dir, 'VERSION'))
    && existsSync(join(dir, interpreter))
    && pythonMarker(dir));
}

/**
 * Assert one staged python tree matches the pins: version record, pinned
 * package versions as reported by the staged pip, and a working interpreter.
 * @param dir - runtime/python (or a reuse source to be copied from).
 * @param interpreter - the staged interpreter path relative to dir.
 * @param pin - INPUTS.python.
 */
function verifyStagedPython(dir, interpreter, pin) {
  let recorded;
  try {
    recorded = JSON.parse(readFileSync(join(dir, 'VERSION'), 'utf8'));
  } catch {
    throw new Error(`staged python at ${dir} has no readable VERSION`);
  }
  if (recorded.python !== pin.version) {
    throw new Error(`staged python ${recorded.python} does not match the pinned ${pin.version}`);
  }
  const freeze = execFileSync(join(dir, interpreter),
    ['-m', 'pip', 'freeze', '--disable-pip-version-check'], { encoding: 'utf8', timeout: 120_000 });
  const lines = freeze.split(/\r?\n/);
  const installed = new Map(lines.map((line) => [line.split('==')[0].toLowerCase(), line.split('==')[1]]));
  for (const [name, version] of Object.entries(pin.packages)) {
    const recordedVersion = installed.get(name.toLowerCase());
    if (recordedVersion === undefined) throw new Error(`staged python misses pip package ${name}`);
    if (recordedVersion !== version) {
      throw new Error(`staged python ${name} ${recordedVersion} does not match the pinned ${version}`);
    }
  }
}

/**
 * Stage the bundled CPython runtime and provision the publish fleet's pip
 * packages into it. The install_only archive extracts a self-contained
 * `python/` root (interpreter, stdlib, pip); it moves into runtime/python
 * only after the manifest and archive verify, then pip installs the pinned
 * packages and VERSION seals the tree. Browsers are deliberately not
 * downloaded: the runners resolve the system Edge/Chrome first (see
 * browser_session.browser_overrides) and fall back to
 * `playwright install chromium` on machines without one.
 */
async function stagePython() {
  const { target, interpreter } = pythonTarget();
  const pin = INPUTS.python;
  const pinned = pin?.files?.[target];
  if (pinned === undefined) {
    throw new Error(`runtime-inputs.json pins no python build for ${target}`);
  }
  if (pythonStagedComplete(interpreter)) {
    verifyStagedPython(PYTHON_DIR, interpreter, pin);
    verified.python = true;
    step('python runtime already staged, pins verified');
    return;
  }
  const reusable = reusePythonDir(interpreter);
  if (reusable !== undefined) {
    verifyStagedPython(reusable, interpreter, pin);
    rmSync(PYTHON_DIR, { recursive: true, force: true });
    cpSync(reusable, PYTHON_DIR, { recursive: true });
    verified.python = true;
    step(`python runtime reused from ${reusable} (pins verified)`);
    return;
  }

  const tmp = join(RUNTIME, '.python-tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    // The vendor publishes one SHA256SUMS for the whole release; pinning its
    // digest pins the manifest, and the manifest entry must equal the pinned
    // tar digest before the archive itself is verified — a CDN swap of the
    // archive cannot ride a stale pin.
    const manifestPath = join(tmp, pin.manifest);
    await download(`${pin.baseUrl}${pin.manifest}`, manifestPath, pin.manifestSha256);
    const manifestLine = readFileSync(manifestPath, 'utf8')
      .split(/\r?\n/)
      .find((line) => line.trim().endsWith(pinned.tar));
    if (manifestLine === undefined) {
      throw new Error(`${pin.manifest} has no entry for ${pinned.tar}`);
    }
    const manifestHash = manifestLine.trim().split(/\s+/)[0].toLowerCase();
    if (manifestHash !== pinned.tarSha256) {
      throw new Error(`manifest hashes ${pinned.tar} to ${manifestHash}, runtime-inputs.json pins ${pinned.tarSha256}`);
    }
    const archive = join(tmp, pinned.tar);
    await download(`${pin.baseUrl}${pinned.tar}`, archive, pinned.tarSha256);
    extractTar(['-xzf', archive, '-C', tmp]);
    const extracted = join(tmp, 'python');
    const interpreterPath = join(extracted, interpreter);
    if (!existsSync(interpreterPath)) {
      throw new Error(`${pinned.tar} extracted no ${interpreter}`);
    }
    rmSync(PYTHON_DIR, { recursive: true, force: true });
    renameSync(extracted, PYTHON_DIR);

    // Provision the publish fleet's pip packages into the staged interpreter.
    const packages = Object.entries(pin.packages)
      .map(([name, version]) => `${name}==${version}`);
    // Wheel downloads on a slow line can take several minutes; retry once
    // because pip is resumable enough for a second attempt to converge.
    let provisioned = false;
    for (let attempt = 1; attempt <= 2 && !provisioned; attempt++) {
      try {
        execFileSync(join(PYTHON_DIR, interpreter),
          ['-m', 'pip', 'install', '--no-warn-script-location', '--disable-pip-version-check', ...packages],
          { stdio: 'inherit', timeout: 1_800_000, env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1' } });
        provisioned = true;
      } catch (error) {
        if (attempt === 2) throw error;
        step(`pip provisioning attempt ${attempt} failed, retrying`);
      }
    }
    if (!pythonMarker(PYTHON_DIR)) {
      throw new Error('pip provisioning finished but the playwright package is missing');
    }
    execFileSync(join(PYTHON_DIR, interpreter),
      ['-c', 'import playwright, requests'],
      { stdio: 'ignore', timeout: 300_000 });

    writeFileSync(join(PYTHON_DIR, 'VERSION'),
      `${JSON.stringify({ python: pin.version, packages: pin.packages }, null, 2)}\n`);
    step(`python ${pin.version} (${target}) staged into runtime/python with ${packages.join(' ')}`);
    verified.python = true;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function pythonVersions() {
  try {
    return JSON.parse(readFileSync(join(PYTHON_DIR, 'VERSION'), 'utf8'));
  } catch {
    return undefined;
  }
}

function writeManifest() {
  const manifest = {
    platform: PLATFORM,
    node: existsSync(NODE_DIR) ? readdirSync(NODE_DIR).join(',') : null,
    dshCli: existsSync(join(DSH_DIR, 'lib', 'bin.js')),
    plugins: existsSync(PLUGINS_DIR) ? readdirSync(PLUGINS_DIR) : [],
    easel: existsSync(join(EASEL_DIR, 'VERSION')),
    dreamina: dreaminaVersions(),
    libtv: libtvVersions(),
    douyin: douyinVersions(),
    python: pythonVersions(),
    pinned: {
      node: INPUTS.node.version,
      winTerminalInspector: INPUTS.winTerminalInspector?.commit,
      dreamina: INPUTS.dreamina?.version,
      dreaminaCanvas: INPUTS.dreamina?.canvasVersion,
      libtv: INPUTS.libtv?.version,
      douyin: INPUTS.douyin?.version,
      python: INPUTS.python?.version,
    },
    // Only stages the pins were actually compared against in this run.
    verified: { ...verified },
  };
  writeFileSync(join(RUNTIME, 'manifest.json'), JSON.stringify(manifest, null, 2));
  step(`manifest: ${JSON.stringify(manifest)}`);
}

// The Easel integration ships per-platform: the plugin's build output joins
// runtime/plugins (the shell installs it into the profile), and runtime/easel
// mirrors the project-side content: skills, the plugin source, the profile
// template. The shell deploys that tree under EASEL_HOME on first launch and
// stamps it with VERSION — content changes must bump dsh-plugin-easel's
// package version and re-run scripts/sync-easel-bundle.mjs (the source of
// truth is the vendored dsh/easel tree; EASEL_REPO overrides for dev).
async function stageEasel() {
  const base = process.env.EASEL_REPO ?? resolve(ROOT, '..', '..', 'easel');
  const plugin = join(base, 'dsh-plugin-easel');
  if (!existsSync(join(plugin, 'package.json'))) {
    step('easel bundle content not found, skipping the easel bundle');
    return;
  }
  step(`building dsh-plugin-easel in ${plugin}`);
  execFileSync(process.execPath, ['build.mjs'], { cwd: plugin, stdio: 'inherit' });
  const pkg = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
  const version = pkg.version ?? '0.0.0';

  const payload = join(PLUGINS_DIR, 'dsh-plugin-easel');
  rmSync(payload, { recursive: true, force: true });
  // Stage the whole package: a files-list staging dropped lib/asr.js (an
  // index.js import the manifest never listed) and the loader failed on a
  // clean machine. The source tree is ~1.1MB; listing files by hand is a
  // drift trap that already bit once.
  cpSync(plugin, payload, {
    recursive: true,
    filter: (src) => !/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(src),
  });

  // The mountable feature plugins are thin re-exports of the core package's
  // exports map (their loader rows name @easel-dsh/*); they ride beside it so
  // the bare 'dsh-plugin-easel/...' specifier resolves against the sibling
  // payload under $DSH_HOME/profiles/node_modules.
  rmSync(join(PLUGINS_DIR, '@easel-dsh'), { recursive: true, force: true });
  for (const mount of ['easel-automation', 'easel-deconstruct']) {
    cpSync(join(base, mount), join(PLUGINS_DIR, '@easel-dsh', mount), {
      recursive: true,
      filter: (src) => !/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(src),
    });
  }

  // Whitelist staging: user data (outputs/, real profiles, .env) and the
  // retired Python tree cannot enter the bundle by construction. .env.example
  // skill templates are content, not secrets.
  const noJunk = (src) => {
    const base = src.split(/[\\/]/).pop() ?? '';
    return !/(^|[\\/])(node_modules|__pycache__)([\\/]|$)/.test(src)
      && !src.endsWith('.pyc') && !src.endsWith('.log')
      && !(base.startsWith('.env') && !base.endsWith('.example'));
  };
  rmSync(EASEL_DIR, { recursive: true, force: true });
  mkdirSync(EASEL_DIR, { recursive: true });
  cpSync(join(base, 'skills'), join(EASEL_DIR, 'skills'), { recursive: true, filter: noJunk });
  cpSync(plugin, join(EASEL_DIR, 'dsh-plugin-easel'), { recursive: true, filter: noJunk });
  cpSync(join(base, 'profiles', '_template'), join(EASEL_DIR, 'profiles', '_template'), { recursive: true });
  cpSync(join(base, 'README.md'), join(EASEL_DIR, 'README.md'));
  cpSync(join(base, 'LICENSE'), join(EASEL_DIR, 'LICENSE'));
  writeFileSync(join(EASEL_DIR, 'VERSION'), version);
  step(`easel ${version} staged into runtime/easel`);
}

async function main() {
  step(`platform=${PLATFORM} root=${ROOT}`);
  mkdirSync(RUNTIME, { recursive: true });
  rmSync(join(RUNTIME, '.tmp'), { recursive: true, force: true });

  const wants = (stepName) => ONLY === undefined || ONLY === stepName;
  const nodeComplete = existsSync(join(NODE_DIR, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  if (!wants('node')) {
    step(`node step skipped (--only ${ONLY})`);
  } else if (nodeComplete) {
    verifyStagedNode();
  } else {
    await installNode();
  }
  if (!wants('plugins')) {
    step(`plugins step skipped (--only ${ONLY})`);
  } else {
    await installWinTerminalInspector();
  }
  if (wants('dsh')) {
    await deployDsh();
  } else {
    step(`dsh step skipped (--only ${ONLY})`);
  }
  // EASEL-DIVERGENCE: the DSH plugin market (`dsh-plugin`) is not part of
  // Easel-dsh. Purge a payload an earlier staging run left behind so it
  // cannot ride into the installer.
  if (existsSync(join(PLUGINS_DIR, 'dsh-plugin'))) {
    rmSync(join(PLUGINS_DIR, 'dsh-plugin'), { recursive: true, force: true });
    step('purged the retired dsh-plugin market payload');
  }
  if (wants('easel')) {
    await stageEasel();
  }
  if (!wants('dreamina')) {
    step(`dreamina step skipped (--only ${ONLY})`);
  } else {
    await stageDreamina();
  }
  if (!wants('libtv')) {
    step(`libtv step skipped (--only ${ONLY})`);
  } else {
    await stageLibtv();
  }
  if (!wants('douyin')) {
    step(`douyin step skipped (--only ${ONLY})`);
  } else {
    await stageDouyin();
  }
  if (!wants('python')) {
    step(`python step skipped (--only ${ONLY})`);
  } else {
    await stagePython();
  }
  writeManifest();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
