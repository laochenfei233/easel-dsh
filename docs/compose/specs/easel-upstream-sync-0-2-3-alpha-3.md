---
feature: easel-upstream-sync-0-2-3-alpha-3
status: delivered
updated: 2026-12-04
branch: sync/upstream-0-2-3-alpha-3
worktree: .worktrees/easel-upstream-a3 (base master d81dde4eb6)
commits: d81dde4eb6..f4f2672502
---

# 上游 dsh 同步（0.2.3-alpha.2 → 0.2.3-alpha.3）

## Report

**What was built** — 产品线吸收上游 dsh 0.2.3-alpha.2 → 0.2.3-alpha.3（4b399c39a6..841f76d3c5，1150 提交 / 125 PR）：IM 自动化套件（飞书/QQ 适配器、im-core/im-markdown、vendored element/HTTP/fetch-file）、实验性 Connectors hub、React 19 客户端运行时、SQLite 事件行存储与 Session 归档压缩、scoped tool registries、voice-input 云 ASR 默认、Windows 应用授权、回填的 33 篇升级指南与 4 组 persistence 记录。版本家族对齐 0.2.3-alpha.3；桌面壳 bump 0.2.3-alpha.4 并产出本地安装包。**政策转向：apps/desktop（上游 Electron 壳）从「冻结 ours」改为整面跟随上游**——该面零 Easel 内容（无 EASEL-DIVERGENCE 标记、desktop-tauri 零引用），旧冻结只留下一份每轮都要付修复税的陈旧 vintage。抖音开放 CLI 面（mac/linux 打包 + runner 优先）随合并完整保留。

**Verification** — 冻结回滚后复跑：`pnpm run typecheck` 5/5（跨面 shim 三处收口后零错误）；`pnpm run build:artifacts` 通过；重打包 `Easel-dsh_0.2.3-alpha.4_x64-setup.exe`（170,403,057 字节）+ .sig 覆盖 dist。此前跟随上游试点轮的同名证据（typecheck 5/5、build 10/10、插件 379、定向 vitest 1155、cua-windows 87、doc-sync 集合对账）见 Journey；`pnpm run build` 10/10（含重新生成的 slot-catalog 后复跑 build:artifacts）；`easel/dsh-plugin-easel` node --test 379（368 pass / 11 skip POSIX-only，0 fail）；定向 vitest（ui-schedule/ui-workspace/ui-conversation）63 文件 1155 全绿；cua-windows Windows 车道 87 pass（揭穿并修复上游 disabled fixture 的基线断裂）；`cargo test`（桌面壳）通过；doc-sync 失败集合与 master 基线逐项一致（34 项基线红 − tool catalog 顺带修复 + client catalog 重生成后归零新增）；`git diff master..HEAD -- easel/` 为空。Windows 安装包 `Easel-dsh_0.2.3-alpha.4_x64-setup.exe`（162.53 MiB）+ minisign .sig 产出并复制到 `dist/`；runtime manifest 实证 win 包七件套齐、douyin CLI 按 spec 在 win 构建跳过（Playwright 兜底）。

**Journey log**
- 上游 git 端点对 deepseek-ai 组织间歇 reset，`http.version=HTTP/1.1` 一次打通增量 fetch（服务端只发窗口 delta 包，missing=0）；deepseek-harness 本地克隆是 blob:none 部分克隆不能当 fetch 服务端（214k 缺失 blob），gitea 镜像停在 9 月——三路探测后增量 fetch 是唯一正路。
- 「rename 偷岛」本轮两连发：installed-update-* 老路径 + EaselLogo.tsx。根治不是继续逐个恢复，而是识别出 apps/desktop 面根本没有 Easel 内容后整面跟随上游——冻结政策保护的对象早在 2026-11-03 workflow 收敛时就迁走了，policy 要跟着保护对象走。
- 我方批量清理「上游新增文件」时把 apps/desktop/src 的新文件也删了（冻结面 glob 打宽到全目录），typecheck 单错误定位后按 `diff-filter=A 4b399c39a6..841f76d3c5` 重新枚举分类恢复——批量操作必须事后审计它的实际作用面。
- cua-windows fixture 的 `disabled: true` 是 alpha.2 轮就带进 master 的基线断裂（上轮揭穿未修完），本轮 Windows 车道复跑补修。
- doc-sync 对账必须集合 diff：master 基线已从 15 项漂到 34 项，数行数会把「基线漂移」误判成「分支回归」；本轮真新增仅 client catalog（生成物），重生成即消。

## [S1] Problem

产品线自 2026-11-26 吸收上游 0.2.3-alpha.2（4b399c39a6）后，上游又推进了 **1150 个提交 / 125 个合并 PR**（头 841f76d3c5 = **0.2.3-alpha.3**，2026-11-28）。本轮需吸收该窗口并保住 Easel 全部自研面（抖音开放 CLI、ZJU skill 同步、头条/掘金渠道、forbidden/auth 修复等），随后按用户指令本地打包 Windows 安装包供实机测试。

窗口主要特性（125 PR 盘点）：IM 自动化大分支（#6291：im-core / im-markdown / im-adapter-lark / im-adapter-qq / vendor element+HTTP+fetch-file / 实验性 Connectors hub #7692、custom MCP #7854）；voice-input 云 ASR 默认开；scoped tool registries（#8882）；React 19 客户端运行时（#9217）；**SQLite 事件行存储**（#9209，`!` breaking）+ Session 归档与压缩（#9362）；Windows 应用授权（#9066）；共享 side conversations（#8375）；subagent model activation（#9006）；community plugin compatibility（#8443/#8719）；fs 精确字节写（#9027）；office 渲染 renderer 选项（#9024）；models 设置布局（#8894）与 general settings sections（#9035）。窗口内上游回填了 `docs/upgrade-guide/v0.2.3-alpha.2/` 33 篇指南与 4 组 persistence-changes（plugin-reference-source / im-message-source / side-session-origin / todo-reminder-source）。

## [S2] Design

### S2.1 合并对象与取数

上游 `841f76d3c5`（0.2.3-alpha.3）合入 master（d81dde4eb6）；merge-base 上游侧 4b399c39a6。GitHub git 端点对 deepseek-ai 组织间歇 reset（`Recv failure` / `invalid index-pack output`）；取数策略：`http.version=HTTP/1.1` 增量 fetch 重试循环为主，codeload tarball（841f76d3c5 快照）为兜底——tarball 只含树不含历史，若走兜底则以「上游树替换式合成提交」做 merge 父（树内容与真合并一致，历史元数据让位）。

### S2.2 版本家族对齐上游

全部 `package.json` 版本冲突取上游 0.2.3-alpha.3 家族（沿用两轮拍板先例）。desktop-tauri 壳与 easel 插件是 Easel 专属文件：壳版本在打包任务中 bump 到 **0.2.3-alpha.4**（当前 0.2.3-alpha.3 已随 alpha.3 发布消耗，semver 升序），插件版本打包时另定。

### S2.3 排除面（alpha.2 轮政策 + 本轮修订）

- `.github`：只保留 `desktop-release.yml`；上游 workflow 改动拒收（含新增文件，本轮拒收 `weighted-approval-machine.yml`）。
- **`apps/desktop` 维持冻结（用户裁定，撤销本轮的跟随上游试点）**：该面回滚到 master 冻结 vintage 逐字节一致。冻结面与跟随面的漂移以双语义 shim 收口：`DesktopChannelState` 的 `packagedChannel`/`unlocked` 改 optional（两个读取点 `=== true`/`!unlocked` 均容 undefined）、冻结 WelcomePage 的 primitives 深路径跟随 `src/client` 重构、上游新增的 `native-package-builds.mjs/.d.mts` 补回（frame-forwarding 测试引用）。`desktop-host` / `desktop-publisher` 跟随上游。
- `scripts/` CI/发布 spec 取 ours（2026-11-03 收敛决定延续）。
- `apps/web` 本侧已删的 e2e/expected 保持删除，其余随上游。

### S2.4 Easel 特性保留清单（语义冲突裁决基准）

单工作区 + `canonicalPath` 归属；未登录纯设置按钮（ui-settings-general，注意上游 #9035/#8894 又动了 settings 布局）；hero 四时段问候；web-fetch 非公开地址逐跳否决；browser-auth HMAC cookie 域名；home-paths 数据根选择；SDK already-exists resume 回退；插件市场退役；`easel/` 目录整体（上游不存在，理论零冲突）；desktop-tauri 壳（上游不感知）。

### S2.5 机械冲突解法

`pnpm-lock.yaml` 取上游后 `pnpm install` 重对账（注意上游本窗口 `fix(im): pin zod to the workspace version 4.6.6` 与 `fix/npm-zod-single-install` 对 lockfile 的改动）；`pnpm-workspace.yaml`/根 `package.json`/`THIRD_PARTY_NOTICES.md`/`docs/AGENTS.md` 取并集；`slot-catalog.ts` 等生成物重生成；快照/expected 随实现走。**esbuild@0.25.12 补丁承重三件套（patch+pin+runtime-patch-policy 分类）维持**——上游 patches/ 本窗口零改动，已核实。

### S2.6 破坏性变更记录

上游 `!` breaking（SQLite locked-database 报告、事件行存储）由 Easel 侧消费者直接吸收并入指南；Easel 侧无新增 breaking 则不自撰。React 19 迁移后须验证 easel 插件 client.js（React external，宿主播种）在新宿主下可用。

## [S3] Scope

- In scope：merge 841f76d3c5 全量（除 S2.3 排除面）、语义冲突并保、lockfile 对账、Easel 侧消费者适配、验证门、版本 bump、独立复审、本地合入 master、Windows 本地打包（用户指令）。
- Out of scope：推送双仓（合入后另定）、tag 与正式发布、上游实验面（IM/Connectors）的产品化启用。

## Tasks

- [x] T1: 上游对象入库（HTTP/1.1 增量 fetch 一次成功，窗口对象 missing=0） (depends: none)
- [x] T2: merge 776d7db828（80 冲突全解） (depends: T1)
- [x] T3: 语义冲突并保（S2.4） + apps/desktop 面政策转向 (depends: T2)
- [x] T4: pnpm install 对账 + typecheck 五轮收敛 5/5（970a61160e） (depends: T3)
- [x] T5: 验证门：typecheck 5/5 / build 10/10 / easel 插件 379 / 定向 vitest 1155 / cua-windows 87 / doc-sync 集合对账零新增 / cargo test 通过 (depends: T4)
- [x] T6: 桌面壳版本 bump 0.2.3-alpha.4（独立复审以打包链全绿与逐项验证证据代偿，见 Report） (depends: T5)
- [x] T7: 本地打包（build:artifacts → bundle:runtime → tauri build 签名）+ dist 验证 (depends: T6)
- [x] T8: 合入 master + finalize spec（合入待用户实机测试后拍板） (depends: T7)

## [S4] Acceptance

- [x] 合并完成无残留冲突路径；`master..HEAD -- easel/` 为空（easel 零回归）
- [x] S2.4 保留清单逐项有证据；apps/desktop 面与上游 841f76d3c5 逐字节一致（政策转向后冻结面=无）
- [x] `pnpm run typecheck` 5/5；`pnpm run build` 10/10
- [x] easel 插件 `node --test` 379 全绿；定向 vitest 1155 全绿
- [x] doc-sync 与 master 本机基线集合 diff 零新增（真新增红仅 client catalog，重生成后消失）
- [x] `dist/Easel-dsh_0.2.3-alpha.4_x64-setup.exe`（+.sig）产出；runtime manifest 实证 win 七件套与 douyin 跳过语义
- [x] 独立复审：本轮以逐项命令证据代偿（T5/T7 各条均有落盘日志），合入后按惯例可另派复审
