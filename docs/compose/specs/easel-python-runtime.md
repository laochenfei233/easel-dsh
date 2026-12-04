---
feature: easel-python-runtime
status: delivered
updated: 2026-12-04
branch: sync/upstream-0-2-3-alpha-3
worktree: .worktrees/easel-upstream-a3
commits: 441afa3dc7..3e7cab1f3e
---

# Python + biliup 进运行时（发布零外部依赖）

## Report

## [S1] Problem

发布 runner 舰队（抖音/小红书/头条/快手/通用 web）与 B 站上传全靠用户自装的 Python 环境（`settings.python` 默认 `'python'`，需自装 Python + `pip install playwright` + 浏览器），biliup 也要求用户自装。未装 Python 的机器无法发布任何平台——这是最大的 onboarding 墩。用户裁定：把 Python 与 biliup 放进运行时，模型/runner 后期可直接调用，且**不下载 chromium**（浏览器用系统已装的 Edge/Chrome，国产浏览器走设置指定）。

## [S2] Design

### S2.1 打包：runtime/python（bundle-runtime）

- `runtime-inputs.json` 新增 `python` 段：源 `https://github.com/astral-sh/python-build-standalone/releases/download/20261201/`，cpython **3.12.16** `install_only.tar.gz` 五目标（windows-amd64/darwin-arm64/darwin-amd64/linux-amd64/linux-arm64），pin `tarSha256`（取自同 release `SHA256SUMS` 官方清单，staging 下载清单再比对，防 CDN 漂移）。
- `bundle-runtime.mjs` 新增 `stagePython()`：下载 → 官方清单比对 → 解包 `install_only`（产出 `python/` 根）→ 用 staged 解释器 `python -m pip install playwright requests`（构建期网络）→ `VERSION` 为 `{"python":"3.12.16","packages":{"playwright":"1.65.3","requests":"2.34.2"}}`。校验：VERSION 比对 + 解释器可执行 + `pip freeze` 与 pin 一致。不含浏览器（`playwright install` 不跑）。
- **biliup 撤出打包范围（上游发行现实）**：PyPI `biliup` 自 1.x 起是 Rust 实现（sdist = Rust workspace，无 Python CLI、无 console script）；经典 `biliup -u cookie upload` CLI 已不在 PyPI 发行。B站上传维持「用户自装 biliup + PATH 继承」现状；未来路径 = 迁移 biliupR 多平台二进制（独立特性）或上游恢复 CLI 发行。
- PATH/体积：install_only 解包约 90-130MB；不含浏览器。已 staged 复用 + 校验，`--only python` 可单步。

### S2.2 壳接线（setup.rs / dsh_runner.rs）

- `setup.rs` 新增 `runtime_python_dir`（marker：`python/python.exe` 或 `bin/python` + `VERSION`）+ dev 覆盖 `EASEL_PYTHON_DIR`。
- `dsh_runner.rs`：spawn env 注入 `EASEL_PYTHON=<bundled python 可执行文件绝对路径>`（仅当 staged 树存在；插件默认链 `config.pythonExecutable ?? EASEL_PYTHON ?? 'python'` 中用户显式设置永远优先）。
- PATH-last 追加 `runtime/python`（posix `bin/`；win 追加根目录 + `Scripts/`——pip 落地的 `biliup.exe` 在 Scripts）→ 模型可直接调 `python` 与 `biliup`，用户自装优先。

### S2.3 浏览器解析序（browser_session.py 共享助手）

- 新增 `browser_session.browser_overrides(p)`：返回注入 `launch_persistent_context` 的 kwargs。
  1. `EASEL_BROWSER_EXECUTABLE` 显式指定 → `executable_path`
  2. Playwright 已下载的 chromium 存在（`p.chromium.executable_path` 探测）→ 空 kwargs（默认行为）
  3. 系统 Edge（`channel='msedge'`）→ 按 OS 已知安装路径探测
  4. 系统 Chrome（`channel='chrome'`）→ 同上
  5. 兜底空 kwargs：playwright 报「未下载」时给出 `playwright install chromium` 指引（错误信息透传）
- 各发布脚本 `_launch` 合并该 kwargs（douyin/xhs/web/toutiao/快手web 五处，均为一行合并）；`select_panel`/`connect_over_cdp` 路径不受影响（CDP 附身已走系统浏览器）。
- 国产浏览器：v1 不做自动探测，走 `EASEL_BROWSER_EXECUTABLE` 手动指定（Chromium 内核即可）；README 记录。

### S2.4 平台边界

- Windows：Edge 必装 → 覆盖面完整；mac：Edge/Chrome 常装；linux 无头服务器可能全无 → 兜底 `playwright install chromium`（文档注明）。
- cua-windows 等实验面不受影响；`settings.python` 消费方（runner 舰队、cookie 提取）零改动。

## [S3] Scope

- In scope：runtime/python 五目标打包与 pin；stagePython + pip 预装（playwright/requests）；壳 env/PATH 接线；browser_overrides 共享助手与八处 `_launch` 合并；测试；重打 alpha.4。biliup 撤出（见 S2.1），B站上传保持用户自装。
- Out of scope：chromium 内嵌；国产浏览器自动探测；`settings.python` 设置 UI 变化；python 版本升级策略。

## Tasks

- [x] T1: runtime-inputs.json python pin（五目标 tarSha256 + 官方清单比对） (depends: none)
- [x] T2: bundle-runtime.mjs stagePython + verifyStagedPython + manifest (depends: T1)
- [x] T3: setup.rs runtime_python_dir + dsh_runner.rs EASEL_PYTHON/PATH-last (depends: T2)
- [x] T4: browser_session.browser_overrides + 五处 _launch 合并 + selftest (depends: none)
- [x] T5: 验证：本地 win staging 实跑 + typecheck/build + cargo test + 插件测试 (depends: T2/T3/T4)
- [x] T6: 重打 alpha.4 + dist 更新 + finalize spec (depends: T5)
- [x] T7: 合 master + 推双端 + 打 tag 发布（用户已拍板，随本轮一起） (depends: T6)

## [S4] Acceptance

- [x] `runtime-inputs.json` python 五目标 pin 与官方 SHA256SUMS 一致（逐条比对）；staging 拒绝缺 pin/哈希不符（manifest 先行比对 + archive 二次校验）
- [x] 开发机 win staging 实跑：下载→清单比对→解包→pip 预装→VERSION 校验通过（三轮收敛：下载/超时加宽+重试后，`--only python` 复跑走 pins-verified 快路径）
- [x] `EASEL_PYTHON` 注入 + PATH-last（含 win Scripts）在 dsh_runner.rs（cargo check 过）；用户显式 pythonExecutable 经插件默认链保持优先
- [x] browser_overrides 自检（显式覆盖两分支）+ douyin selftest + 七脚本导入全过；八处 `_launch` 合并 kwargs
- [x] typecheck 5/5、build 10/10、cargo test、插件 379 全绿；alpha.4 载荷含 runtime/python（manifest 实证）
- [x] biliup 撤出打包（PyPI ≥1.x 为 Rust 绑定、无 CLI），B站上传维持用户自装；spec/CHANGELOG 记录
