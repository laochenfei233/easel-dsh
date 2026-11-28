# Easel-dsh

中文 | [English](README-en.md)

<div align="center">

<img src="assets/readme/hero.svg" alt="Easel-dsh — 基于 DeepSeek Harness 的桌面版社媒运营工作台" width="100%">

[![License: MIT](https://img.shields.io/badge/License-MIT-3b82f6.svg)](LICENSE) [![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-6b7280.svg)](#从源码构建) [![Status](https://img.shields.io/badge/Status-Developer%20Preview-f59e0b.svg)](#安全须知)

</div>

Easel-dsh 是基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 构建的桌面版社媒运营工作台：把选题、策划、创作、发布、复盘收进一个本地优先的桌面应用，由可组合的 agent 技能驱动。

> 灵感来源 [ZJU-REAL/Easel](https://github.com/ZJU-REAL/Easel)，技术底座 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)，感谢两个上游项目。

<img src="assets/readme/workbench.png" alt="Easel-dsh 工作台首屏" width="100%">

## 五个阶段，一条工作流

选题、策划、创作、发布、复盘。五个阶段不是五套工具：热点、日历、草稿、发布和数据在同一条线上，前一步的产物就是后一步的输入。

### 01 选题 · 热点雷达

跨平台热榜、关注词和排名变化收在同一张雷达里；看到值得做的，把正文直接抓进选题库。

<img src="assets/readme/radar.png" alt="热点雷达：跨平台热搜聚合、关注词与排名变化" width="100%">

### 02 策划 · 选题库 + 内容日历

选题按状态排在看板上，画像决定语气；日历叠上节假日、调休和 CalDAV，下一条什么时候发，一眼看到。

| 选题库 | 内容日历 |
|---|---|
| <img src="assets/readme/topics.png" alt="选题库：选题看板与画像归属" width="100%"> | <img src="assets/readme/calendar.png" alt="内容日历：节假日底图与排期" width="100%"> |

### 03 创作 · 技能库 + 对话记录

立项、拆解、素材和 AI 技能都在同一个项目里。120+ 技能按流水线分层；agent 在对话里读取选题、改状态、写草稿，模型可以换，上下文不会散。

| 技能库 | 真实 AI 轮次 |
|---|---|
| <img src="assets/readme/skills.png" alt="技能库：120 个技能按流水线分层" width="100%"> | <img src="assets/readme/agent-chat.png" alt="对话记录：agent 读取并更新选题库" width="100%"> |

### 04 发布 · 发布中心

母版一次编辑，按平台规则改写；账号状态、发布出口和排期收在一处。发之前，先看清谁登录了。

<img src="assets/readme/publish.png" alt="发布中心：母版改写、平台规则与按账号分发" width="100%">

### 05 复盘 · 创作数据

粉丝、获赞、关注回到同一条时间线；多窗口增长和最新内容一起看。把表现最好的那条，带回下一次选题。

<img src="assets/readme/review-data.jpg" alt="创作数据：粉丝、获赞、关注与多窗口增长" width="100%">

### 更多 · 画像、内容库、爆款拆解

不打断主流程，但随时能翻到。画像给每条选题归属，内容库按项目归档成品与素材，爆款拆解把一条链接拆成可复用的结构。

| 画像 | 内容库 | 爆款拆解 |
|---|---|---|
| <img src="assets/readme/persona.png" alt="画像：六维人设与默认画像" width="100%"> | <img src="assets/readme/content-library.png" alt="内容库：按项目归档的成品与素材" width="100%"> | <img src="assets/readme/breakdown.png" alt="爆款拆解：粘贴对标链接，拆出钩子与结构" width="100%"> |

## 动态演示

| 产品导览 | 真实 AI 轮次 |
|---|---|
| <img src="assets/readme/easel-demo-tour.gif" alt="产品导览：工作台、热点雷达、选题库、内容日历、画像" width="100%"> | <img src="assets/readme/easel-demo-agent.gif" alt="真实 AI 轮次：对话驱动 agent 读取与更新选题库" width="100%"> |

演示 GIF 录制于隔离实例：真实服务端、真实模型轮次（agent 真实调用了选题库技能），播放为 2-4 倍速。截图同样来自隔离 demo 环境，不含真实账号数据。

## 快速开始

1. 从 [GitHub Releases](https://github.com/laochenfei233/easel-dsh/releases) 下载对应平台的安装包（Windows / macOS / Linux，安装包内嵌 Node 运行时，无需系统环境）。
2. 安装并启动；升级安装无需先卸载旧版本。
3. 在设置页登录 DeepSeek 账号，或填入 API Key 接入其他模型。
4. 新建一个立项，从热点雷达或自己的想法开始第一条内容。

数据默认存放在系统「文档」目录下的 Easel-dsh 文件夹，可在设置页「数据位置」中更改并迁移；支持 WebDAV / SMB / S3 备份。

## 模型接入

- DeepSeek 账号登录，或 API Key 直填设置页。
- OpenAI 兼容接入：内置多服务商 provider 数据（含 MiniMax 等），文本与视频生成模型都可挂载。
- 模型适配层本身是插件，接入新的服务商不需要改核心代码。

## 工作方式

```mermaid
flowchart LR
    R[热点雷达选题] --> I[立项]
    I --> B[拆解]
    B --> A[AI 技能创作]
    A --> O[成品库]
    O --> C[内容日历排期]
    C --> P[发布]
    classDef input fill:#3B82F6,color:#fff
    classDef stage fill:#10B981,color:#fff
    classDef plan fill:#F59E0B,color:#fff
    classDef out fill:#8B5CF6,color:#fff
    class R input
    class I,B,A stage
    class O out
    class C plan
    class P out
```

每个功能面都是一个插件：工作台界面、技能加载、模型适配、会话日志互相独立，可单独启停或替换。 agent 在会话中调用技能完成创作任务，全部过程沉淀为可回放的会话日志。

## 架构

Easel-dsh 继承 DeepSeek Harness 的 everything-is-a-plugin 架构：基于 [Cordis](https://github.com/cordiverse/cordis)， 模型适配、工具注册、会话日志乃至 agent 循环本身都是插件，通过 profile / bundle 分层组合，`cordis.yml` 可插可拔。

| 层 | 内容 |
|---|---|
| 桌面壳 | Tauri 窗口 + 内嵌 Node 运行时（`apps/desktop-tauri`） |
| 产品层 | 工作台插件 `easel/dsh-plugin-easel` 与 `@easel-dsh/*` 挂载包 |
| harness 层 | `packages/*/*` 分组：core（agent / 会话）、llm（模型接入）、skill（技能）、client（Web 界面）、shell / terminal（执行）等 |
| 组合层 | bundle / profile：`dsh-base` 打底，桌面应用在其上叠加产品插件 |

完整架构见 [docs/architecture.zh.md](docs/architecture.zh.md)，包分组总览见 [packages/README.zh.md](packages/README.zh.md)。

## 从源码构建

需要 Node.js ^22.19.0 || >=24.0.0 与 pnpm 11：

```sh
git clone https://github.com/laochenfei233/easel-dsh.git
cd easel-dsh
pnpm install
pnpm run build
pnpm run dev:desktop
```

本机打包安装包：

```sh
pnpm run package:desktop:win:x64
pnpm run package:desktop:mac:arm64
```

## 安全须知

Easel-dsh 是开发者预览版（developer preview）。它会执行模型生成的代码与命令、加载第三方插件、访问网络与文件； 沙箱与审批机制可以降低风险，但不等于安全隔离。首次使用前请阅读 [SAFETY.zh.md](SAFETY.zh.md)。

## 贡献与许可

- 参与贡献见 [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)；版本历史见 [CHANGELOG.md](CHANGELOG.md)。
- 本仓库以 MIT 许可发布（[LICENSE](LICENSE)）；`easel/dsh-plugin-easel` 产品插件为 Apache-2.0；第三方依赖声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 使用 DeepSeek Harness 名称与品牌素材遵循 [BRAND_GUIDELINES.zh.md](BRAND_GUIDELINES.zh.md)。
