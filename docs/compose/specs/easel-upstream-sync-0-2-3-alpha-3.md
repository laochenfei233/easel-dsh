---
feature: easel-upstream-sync-0-2-3-alpha-3
status: in-progress
updated: 2026-12-04
branch: sync/upstream-0-2-3-alpha-3
worktree: .worktrees/easel-upstream-a3 (base master d81dde4eb6)
commits: d81dde4eb6..
---

# 上游 dsh 同步（0.2.3-alpha.2 → 0.2.3-alpha.3）

## Report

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
- **`apps/desktop` 整面跟随上游（本轮政策转向）**：该面是上游 Electron 壳与其发布管线，不含任何 Easel 内容（零 EASEL-DIVERGENCE 标记，desktop-tauri 不引用它）；alpha.2 轮的「冻结 ours」留下的是陈旧上游 vintage + 本地路径恢复补丁，每轮同步都要付恢复-修复税，本轮废除该冻结、整面取 841f76d3c5（374 文件对齐，逐字节一致）。`desktop-host` / `desktop-publisher` 继续跟随上游。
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
- [ ] T5: 验证门：typecheck 5/5 ✓ / build 10/10 ✓ / easel 插件 379 ✓ / 定向 vitest 1155 ✓ / cua-windows 87 ✓ / doc-sync 基线对账（进行中） (depends: T4)
- [ ] T6: 桌面壳版本 bump 0.2.3-alpha.4 + 独立复审 (depends: T5)
- [ ] T7: 本地打包（build → bundle:runtime → tauri build 签名）+ dist 验证 (depends: T6)
- [ ] T8: 合入 master + finalize spec (depends: T7)

## [S4] Acceptance

- [ ] 合并完成无残留冲突路径；`master..HEAD -- easel/` 为空（easel 零回归）
- [ ] S2.4 保留清单逐项有证据；排除面冻结文件与 master 一致
- [ ] `pnpm run typecheck` 全绿；`pnpm run build` 通过
- [ ] easel 插件 `node --test` 全绿；定向 vitest（语义冲突涉及包）全绿
- [ ] doc-sync 与 master 本机基线逐项一致（零新增红项）
- [ ] `dist/Easel-dsh_0.2.3-alpha.4_x64-setup.exe`（+.sig）产出且载荷版本正确
- [ ] 独立复审通过
