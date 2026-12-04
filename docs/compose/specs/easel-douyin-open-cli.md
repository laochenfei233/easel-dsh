---
feature: easel-douyin-open-cli
status: delivered
updated: 2026-12-04
branch: feat/easel-douyin-open-cli
commits: 9a77b04f73..a26964c8c3
---

# 抖音开放 CLI（douyin-open-cli）接入与优先

## Report

**What was built** — 抖音板块接入官方 `douyin-open-cli` 1.0.1 并在 macOS/Linux 上优先使用。打包面：`runtime-inputs.json` pin 四个 macOS/Linux tarball（官方 `SHA256SUMS` + 解包二进制 + skill 树三重校验），`stageDouyin` 镜像 libtv 产出 `runtime/douyin/{bin,skills,VERSION}`（Windows 构建宿主为记录性跳过，无 windows pin），tauri `resources` 整目录映射自动进 mac/linux 安装包；壳侧 `easel-douyin-skills` insert 行挂官方 skill、spawn PATH 末尾追加 douyin bin（用户自装优先）。宿主面：`lib/douyin-cli.js` 提供 PATH 探测、命令构造与防御式 JSON 解析；automation.js 的抖音登录/whoami/发布在非 Windows 且 CLI 可达时走 CLI——登录 `begin` 产出二维码拷到既有 `_login/<id>.png` 协议位，status 轮询按 `retry_after_seconds` 节流打 `complete`，成功以 `auth status` 为权威并把 `loginKind: 'douyin-cli'` 落进账号注册表；发布先过与 Python runner 同源的 `content_guard` 出站安全闸（fail-closed），再 `video upload` → `video publish`，写同形状态文件并回流排期日历，CLI 写操作一旦发出绝不回退浏览器重发。每账号凭据隔离在 `~/.easel-browser-profiles/douyin-cli-auth/<id>/`（工作区外，不进备份）。CLI 缺失、begin 失败（含 Linux arm64 设备 SDK 不支持）或 Windows 保持原 Playwright 链路；浏览器登录的老账号行为不变；发布页前端零改动。

**Verification** — `node --test`（easel/dsh-plugin-easel）：379 tests，368 pass，0 fail，11 skip（POSIX-only 的假 CLI 路由用例留给 mac/linux CI）；`cargo test`（apps/desktop-tauri/src-tauri）：60 passed / 0 failed（含新增 `douyin_skills_row_registered_and_idempotent`）；`bundle-runtime.mjs --platform mac --arch arm64 --only douyin` 实机跑通 下载→验哈希→解包→二进制/skill 树核验→staged 树 + manifest 落盘；`git diff --cached --check` 干净。env-tools 测试一次 EPERM 为本机偶发（单跑复绿，与改动无关）。

**Journey log** —
- 官方资产命名与校验全部来自 install.sh 反读 + `SHA256SUMS-1.0.1` 实测，四 tarball 与解包哈希在本机逐一验证后才落 pin；skill 树四目标一致（一个 treeSha256 pin 四处复用）。
- 首轮审查抓到真硬伤：CLI 主发布路径绕过 `content_guard` 出站安全闸。处置是宿主侧复用同一 Python 闸门（`scan --file`，fail-closed）而非在 JS 里重写策略——安全属性不因路径分叉。
- Git Bash GNU tar 把 `C:\` 当远程主机（bundle-runtime 注释里记载的坑）在哈希脚本上原样复现，换 System32 bsdtar 解决。
- `VERSION` 键名与 `providerName` 首稿写成 `douyin-open-cli`，与 dreamina/libtv 的「随树名/段名」惯例不一致，按先例改为 `douyin` 并回写 spec。
- dsh-plugin-easel 的 `lib/` 整目录在根 .gitignore，源码模块需 `git add -f` 逐文件跟踪（accounts.js/automation.js 同批先例）。

## [S1] Problem

抖音账号登录与投稿目前唯一依赖 Playwright Python runner（`douyin_publish.py`）：登录要起浏览器渲染二维码，投稿走网页自动化，触发风控还会撞短信墙。抖音官方发布了 `douyin-open-cli`（开放平台命令行客户端，支持扫码授权、视频上传与投稿），在 macOS/Linux 上可直接命令行完成同链路，无需浏览器。Easel 需要把它打进安装包，并让抖音板块（登录/whoami/发布）在 macOS/Linux 上优先走 CLI；原有 Playwright 办法保留为兜底与 Windows 现行路径。

## [S2] Design

### S2.1 打包与 pin（apps/desktop-tauri）

- `runtime-inputs.json` 新增 `douyin` 段：`version: "1.0.1"`、`baseUrl: https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/`、`files.<target>` 四目标（darwin-amd64/darwin-arm64/linux-amd64/linux-arm64），每目标 pin `tar` 文件名 + `tarSha256`（源 `SHA256SUMS-1.0.1` 实测）+ 解包后 `cliSha256`；skill 树内容四目标一致，pin 一次 `skillTreeSha256`。缺 pin 的下载直接拒绝（沿用 `download` 既有行为）。
- `bundle-runtime.mjs` 新增 `writeDouyinTree`/`stageDouyin`/`verifyStagedDouyin`，镜像 libtv：scratch 下载 tarball → sha256 对 pin → 解包校验内部布局（根目录单二进制 + `skills/douyin-open-cli/`）→ `cliSha256`/`skillTreeSha256` 核验 → 全通过才替换 staged 树；`runtime/douyin/{bin/douyin-open-cli, skills/douyin-open-cli/**, VERSION}`，`VERSION` 为 `{"douyin":"1.0.1"}`（键名随段名，与 dreamina/libtv 惯例一致）；manifest 记录 douyin 段。已 staged 复用 + 校验，支持 `--only douyin`。
- 不打包 windows 目标：本轮 Windows 保持 Playwright 现行路径（CLI 的 windows zip 资产存在但不用）。
- 已知边界：CLI 自带 24h 版本检测与 `self update`；bundled 二进制位于只读资源目录，self update 失败为良性（PATH 语义下用户自装优先于 bundled，见 S2.2），spec 不做额外抑制。

### S2.2 桌面壳接线（setup.rs / dsh_runner.rs）

- `setup.rs` 新增 `runtime_douyin_dir`（resource `runtime/douyin` + marker 探测）、`douyin_bin_dir`、dev 覆盖 `EASEL_DOUYIN_DIR`，模式与 dreamina/libtv 同构。
- `setup.rs` 新增 `ensure_douyin_skills_at`：往 profile patch 写 insert 行，id `easel-douyin-skills`，`providerName: douyin`（随树名，与 dreamina/libtv 行一致），`includeDefaultRoots: false`，`bundledSkillDir: <runtime/douyin/skills>`（官方 skill 原样进会话，不自维护内容）；insert-if-absent，用户改过的行不覆盖。
- `dsh_runner.rs` spawn PATH 在 libtv bin 之后追加 douyin bin：顺序「继承 PATH → env tools → dreamina → libtv → douyin」，用户自装（`~/.local/bin`）优先、bundled 兜底，与官方 skill「解析已安装命令的实际路径」约定一致。

### S2.3 runner CLI 优先（dsh-plugin-easel）

- 新模块 `lib/douyin-cli.js`：
  - `resolveDouyinCli()`：非 win32 才解析（PATH probe `douyin-open-cli`）；win32 恒 null（Windows 不走 CLI）。
  - 命令执行统一注入 `DOUYIN_OPEN_CLI_AUTH_DIR=<accountAuthDir>`（绝对路径，登录/complete/业务命令复用同一目录），JSON 解析 stdout；发布超时 900s 与现有链一致。
  - `loginBegin()`（`auth login --begin` → `data.qr_image_path` + `retry_after_seconds`）、`loginComplete()`（`auth login --complete`）、`authStatus()`、`userProfile()`、`videoUpload()`（`video upload --file --yes`）、`videoPublish()`（`video publish --video-id --title --yes`）。
- 凭据隔离：每账号独立 `<dataRoot>/douyin-cli-auth/<accountId>/`，支撑多账号（同平台多号先例），登录与发布用同一账号的目录。
- 登录（`apiLoginStart` douyin 分支）：非 win32 且 CLI 可解析 → CLI 路径：marker `starting` → `loginBegin` → 拷 `qr_image_path` PNG 到 `outputs/_login/<accountId>.png` → marker `qr_ready`（extra 存 `retryAfterMs`）；`loginBegin` 失败或 CLI 缺失 → 落回现有 Playwright qr 登录（分发期回退）。登录成功后账号记录持久化 `loginKind: 'douyin-cli'`。
- 登录轮询（`apiLoginStatus`）：CLI 账号处于 `qr_ready` 时按节流（marker extra 的 `cliRetryAfterMs`）调 `loginComplete`；pending 保持，成功 → marker `success` 并把 `loginKind: 'douyin-cli'` 落进账号注册表，失败/过期 → `error`。登录整体窗口 240s（与 Python runner `--timeout 240` 同秒数），超窗不再打 complete 直接翻过期。前端零改动（状态文件/QR PNG 协议原样）。
- 发布（`apiPublish` douyin 分支）：非 win32 且 CLI 可解析且账号 `loginKind === 'douyin-cli'` → `runDouyinCliPublishBg`：**先跑与 Python runner 同源的出站内容安全闸门**（`content_guard.py scan --file`，文案经临时文件不进 argv；BLOCK 命中退出 7；fail-closed，闸门跑不起来也不发）→ 写 `_publish/<accountId>.json` `starting` → `videoUpload` → `videoPublish`（文案组装与 `douyin_publish.py` 现行为一致：话题按 ASCII 逗号切分、标题独立、话题进简介 `#` 前缀）→ `success`（含作品 ID/链接）或 `error`。浏览器账号（老账号）与 Windows 保持 Playwright。**安全规则：CLI 写操作（upload/publish）一旦发出，不得再回退 Playwright**（防重复投稿）；回退只允许发生在分发期判定（CLI 缺失/账号非 CLI）。
- whoami：CLI 账号 → `userProfile`/`authStatus` 组装现有响应字段；其余不变。
- Linux arm64 注意：官方 PC 设备 SDK 暂不支持 arm64 Linux，`loginBegin` 会失败 → 走 Playwright 兜底（分发期回退已覆盖），不做特殊分支。

### S2.4 账号注册表

- 账号记录新增可选字段 `loginKind`（`'douyin-cli'` | 缺省 = 浏览器登录）；`createAccount`/`loadAccounts` 容忍并持久化该字段（账号注册表为自有 JSON 存储，非跨包会话格式，无 SESSION_FORMAT_VERSION 语义）。

## [S3] Scope

- In scope：runtime/douyin 四目标打包与 pin；bundle-runtime staging；setup.rs/dsh_runner.rs 接线；`easel-douyin-skills` 官方 skill 注册；automation.js 登录/whoami/发布 CLI 优先与状态文件协议；账号 `loginKind`；单测。
- Out of scope：Windows CLI 打包与优先（本轮 Playwright）；slide/图文投稿（CLI `publish_clip` 不接）；趋势榜 cookie 提取链（仍走浏览器 profile）；官方 skill 内容的汉化/改写（原样打包）；发布页 UI 改动（协议兼容故零改动）。

## Tasks

- [x] T1: runtime-inputs.json douyin pin + bundle-runtime.mjs writeDouyinTree/stageDouyin/verifyStagedDouyin/manifest（depends: none）
- [x] T2: setup.rs runtime_douyin_dir/douyin_bin_dir/ensure_douyin_skills_at + dsh_runner.rs PATH-last（depends: T1）
- [x] T3: dsh-plugin-easel `lib/douyin-cli.js`（resolve/auth-dir/login/whoami/publish）（depends: none）
- [x] T4: automation.js 登录/轮询/发布/whoami CLI 分支 + 账号 loginKind（depends: T3）
- [x] T5: dsh-plugin-easel 单测（CLI 分支：fake CLI 注入；登录节流轮询；发布成功/失败终态；win32 不走 CLI）（depends: T4）
- [x] T6: 文档同步（打包清单/插件 README 提及 runtime/douyin）（depends: T1, T2）

## [S4] Acceptance

- [x] `runtime-inputs.json` 含 douyin 四目标 pin，tarSha256 与官方 SHA256SUMS-1.0.1 一致；bundle-runtime 校验函数拒绝缺失 pin 与哈希不符的下载。
- [x] `bundle-runtime.mjs` douyin 步骤能在开发机完成 scratch 下载→校验→staged 树产出（VERSION/bin/skills 结构正确）。
- [x] setup.rs 测试断言 `easel-douyin-skills` insert 行写入且幂等（不覆盖用户改动）；dsh_runner.rs PATH 末尾含 douyin bin 目录。
- [x] dsh-plugin-easel 单测覆盖：CLI 账号登录 begin→qr_ready→complete 成功/失败；发布 CLI 链 upload→publish→success/error 终态写状态文件；内容安全闸 BLOCK 命中在 upload 前拦下（无 upload 调用）；CLI 缺失或浏览器账号仍走 Python runner；win32 恒不选 CLI。
- [x] 前端协议不变：`_login/_publish` 状态文件形状、QR PNG 路径、排期回流字段与现行为一致（现有测试全绿）。
- [x] Windows 行为零变化：douyin 分支在 win32 下命令构造与改造前一致。
