# dsh-plugin-easel

把 Easel 作为 DeepSeek Harness（dsh）插件运行的集成包。

桌面壳安装（首选）：Easel 随 dsh 官方安装包捆绑发布，壳首启自动布置目录与注册
行——见 `docs/compose/specs/easel-dsh-bundled-install.md`。本 README 描述的是
插件包本身的契约与手动安装路径。

一个仓库外插件包，三个贡献：

| 贡献 | 扩展点 | 状态 |
|---|---|---|
| Easel 的 114 个技能在 dsh 里加载 | `dsh-skill-filesystem` 的 `customSkillDirs`，作为**部署级**行挂在 `skills` 注册表的**全局层** | 已实测：`/easel/skills` 返回 114 条 |
| Easel 后端能力经 dsh 同源访问 | `ctx.webServer.register({ kind: 'prefix' })` 反向代理 `/easel/api/*` → `http://127.0.0.1:7860/api/*` | 已实测：后端未启动时回落 502，启动后透传 |
| Easel 面板进侧边栏 | 客户端半边注册 `main`（keyed）+ `sidebar.panellist` | 代码就位，浏览器内渲染**未实测**（见「未验证」） |

## 为什么是插件而不是 fork

`docs/harness-protocol.md` §7 已经给出了 dsh 落位评估，本包是它的「方案 A」落地：Easel 的
FastAPI 后端一行不动，dsh 侧只加一个插件行 + 一个代理路由。dsh 的 `docs/architecture.md`
明确禁止「另一个可执行文件或内联应用树」作为扩展形态，「自定义插件组合仍是 profile + 有序
patch 文件」——所以本包不带自己的启动器，只作为一个 bundle 被组合进去。

## 安装

本包**不自带注册 patch**（bundle 身份已退役，包不再声明 `dsh.bundle`）——注册行
由安装方写进 profile 的 `cordis.patch.yml`。dsh 官方桌面壳（bundled install）首启
自动写入；手动安装把下面三行照抄（路径写死绝对路径，不依赖环境变量求值）：

```yaml
- insert:
    - id: easel
      name: dsh-plugin-easel
      config:
        projectRoot: <Easel 项目根绝对路径>
    - id: easel-skills
      name: '@deepseek-ai/dsh-skill-filesystem'   # 复用随附 provider，不自己解析 frontmatter
      config:
        providerName: easel
        includeDefaultRoots: false
        customSkillDirs: [<Easel 项目根>/skills/openclaw]
- id: ui-plugin-manager
  disabled: true   # 侧栏让位策略，可选；想要 dsh 原生侧栏就不写这行
```

包本体进 profile 可解析的位置（桌面壳拷到 `$DSH_HOME/profiles/node_modules`，
手动安装可用 `dsh plugin --profile <profile> add file:/path/to/Easel/dsh-plugin-easel`
装依赖——包已不声明 bundle，`add` 只装包不激活，激活完全靠上面的 patch 行）。

启动：`dsh --profile <profile> web`

## 配置

都在 profile patch 层 `easel` / `easel-skills` 行的 `config` 块，没有写死的常量：

| 字段 | 默认 | 说明 |
|---|---|---|
| `projectRoot` | `$EASEL_PROJECT_ROOT` ?? `process.cwd()` | Easel 项目根。**行里必须写**；环境变量回退只为开发机从仓库根启动的场景保留 |
| `skillsDir` | `<projectRoot>/skills/openclaw` | 技能浏览目录（也用于 `easel-skills` 行） |
| `backendUrl` | `$EASEL_BACKEND_URL` ?? `http://127.0.0.1:7860` | Easel 后端 origin |
| `basePath` | `/easel` | 本插件路由此前缀下挂载 |
| `probePath` | `/api/personas` | 探活路由。选它而不是 `/api/status`，因为后者会花一次 `check_gateway()` 网络往返 |
| `probeTimeoutMs` | `1500` | 探活超时 |
| `projectArchive` | `$EASEL_DATA_ROOT` 存在时为 `true` | 开启项目压缩包导入/导出。web/dev 默认关闭（原生选择器属于运行 dsh 的那台机器）；桌面壳由 `EASEL_DATA_ROOT` 自动开启，也可在 patch 行显式写布尔值 |

`basePath` 与 `client.js` 里的 `BASE_PATH` 常量是一对：改一个要改两个。

## 路由

| 路由 | 作用 |
|---|---|
| `GET /easel/status` | 项目根、后端可达性、技能数（需登录态）。后端挂掉也照样回答，面板因此能说出「为什么是空的」 |
| `GET /easel/skills` | 只读浏览目录，直接读盘（需登录态）。**不是**技能 provider |
| `/easel/api/*` | 本地数据面（排期/选题/热点雷达/CalDAV 等），全部由 `index.js` 的 `CORE_ROUTES` 本地应答；Easel 的 Python 后端与反向代理已退役，无路由认领的请求 404 |
| `/easel/api/projects*` | 项目压缩包：列表、导入/导出任务、进度轮询（见下） |

`/easel/skills` 与 `easel-skills` 行刻意分开：前者是给 UI 看的投影（多带一个 `layer` 字段，
dsh 的技能加载器不用它），后者才是真正的加载路径，复用随附 provider 做 frontmatter 解析、
kebab-case 校验与调用策略。**同一个后端不该有两套解析逻辑**，所以本包不自己写 provider。

`/easel/api/*` 回答的是文件系统状态（内容库、cookie、登录/发布状态），所以和 dsh 的 `/api`
同一道门：Host/Origin 栅栏 + 已认证 Peer；`/easel/status` 与 `/easel/skills` 同样在门内（它们
会回显项目根与技能绝对路径）。**没有 cookie 的 Origin-less 请求不再放行**。唯一的例外是转写
技能：它们用 `curl` 调 `POST /easel/api/asr`，凭 `outputs/_easel_api.json` 里的 `runnerToken`
（每次启动换新，只对这一条路由有效，文件 0600 原子写）通过。读侧另有保护集：`outputs/` 下的
`_deconstruct/cookies.json`、`_easel_api.json`、`_accounts.json`、`_accounts/`、`_login`（除二维码 PNG）、选题/排期/雷达 store
与系统目录（含 `analytics/`、`wechat/`），一律 403；匹配按真实路径 + 大小写不敏感，符号链接
指向 `outputs/` 之外同样拒绝。生成的 HTML/SVG/XML 经 `/easel/api/media` 返回时带
`content-security-policy: sandbox allow-scripts` 与 `x-content-type-options: nosniff`，新标签页
打开也拿不到 workbench 身份。

### 内容日历：节假日底图与 CalDAV 订阅

节假日底图为纯客户端数据，不发网络请求：`src/data/holidays-cn.js`（法定节假日+调休，vendor
自 holiday-cn，现覆盖 2025–2026）+ `src/lib/lunar.js`（农历传统节日，经典位表 1900–2100）+
`src/lib/festivals.js`（合并固定/浮日国际与电商节日，法定优先、同名去重）。国务院每年 11 月
公布次年安排后，随版本更新数据文件即可。

CalDAV 为单向只读订阅（协议实现见 `caldav.js`，零依赖）：

| 路由 | 作用 |
|---|---|
| `GET/PUT /easel/api/caldav/accounts` | 订阅账号（`outputs/_caldav_config.json`）。GET 密码一律掩码；PUT 空密码保留原值。凭据明文存本机工作区 |
| `POST /easel/api/caldav/accounts/:aid/discover` | 自动发现可订阅日历（current-user-principal → calendar-home-set；直填日历 URL 时直接返回） |
| `POST /easel/api/caldav/accounts/:aid/sync` | REPORT calendar-query 拉取 −60d..+300d 事件，RRULE 展开后写 `outputs/_caldav_cache.json` |
| `GET /easel/api/caldav/events` | 读事件缓存，客户端按可见月份过滤展示 |

排期条目新增可选 `repeat: 'yearly'`（仅此值合法），客户端按月/日展开进渲染窗口；更新时
不带该字段保留原值，显式空串清除。

### 项目压缩包（导入 / 导出）

设置 · 数据位置的项目卡片与工作区侧边栏标题栏共用一个宿主归档引擎：

| 路由 | 作用 |
|---|---|
| `GET /easel/api/projects` | `projects/` 的直接子目录（跳过链接与点目录）与部署是否支持 |
| `POST /easel/api/projects/import` | 系统文件选择器 → 暂存解压 → 校验 → 自动命名 → 原子发布；返回 `jobId` |
| `POST /easel/api/projects/export` | 校验项目 → 系统另存为 → 流式写 zip；`.part` 完成后替换目标 |
| `GET /easel/api/projects/job` | 单任务进度：phase/文件数/字节数/结果/错误码 |

- 只允许 `<projectRoot>/projects/` 的直接子目录。主项目根（含 `.env`、`profiles/`、`outputs/`）、
  `outputs`、`skills` 都不在可导出范围。侧边栏只对 `projects/` 下的工作区显示导出项。
- 压缩包 = 项目内容打平 + 首个 `.easel-project.json`（format/version/title/exportedAt）。
  **v1 不包含会话记录**；完整迁移用隔空传送，整库用设置 · 备份。
- 导入兼容无清单的普通 zip：唯一顶层目录会去壳，打平根直接导入；`__MACOSX/`、`.DS_Store`、
  `Thumbs.db`、`desktop.ini` 丢弃；同名自动 `<名称> (2)`，**永不覆盖**；成功后客户端用
  `workspaces.create` 登记工作区。
- 安全：条目路径拒绝绝对路径、`..`、反斜杠、盘符与 UNC；重复条目和文件/目录祖先冲突拒绝；
  200 000 条目上限；解压前与过程中检查磁盘空间；暂存目录失败即清，启动时清扫超过 24 小时的残留。
  导出用 `lstat` + `readlink` 跳过符号链接/junction 与不可读项并计数，绝不跟随到项目外。
- `fflate` 能写 ZIP64 的归档总量，但**单文件 ≥ 4 GiB 无法写入**：导出前明确报错并点出文件名，
  不生成坏包。真实命中时再升级 `yazl`/`yauzl`。
- 任务单并发、内存态；应用重启后回到 idle。web/dev 未启用时 `GET /projects` 返回
  `supported:false`，侧边栏按钮与右键导出项都不渲染。

### 定时任务（Host schedule 引擎）

「定时任务」视图（rail order 34）是 Host schedule 引擎的产品入口：创建走
`POST /easel/api/automation/tasks`（引擎 `create()` 是 host 进程 API，remote 面没有
create 方法），表单的四种时机形状（仅一次/每天/每周/每 N 小时或分钟）在宿主侧映射为
ScheduleCreateRequest，引擎校验错误映射为可读中文。目录、编辑时机、删除与运行记录走
dsh 的 `remote.schedule`，变更事件 `schedule/changed` 驱动刷新。cron 任务在 easel 页面
只读展示，深度编辑走 dsh 自带的自动化任务页（设置 → 自动化任务；其 rail 行本包保持隐藏）。

### 多账户（同平台多号 + 画像绑定 + 直启窗口）

账号注册表 `outputs/_accounts.json` 支持同平台多账号：条目 `{id, platform, name, persona, profileDir, cookieFile?}`，
每个账号独立登录态（浏览器 profile 目录在 `~/.easel-browser-profiles`，B站 per-account cookie 文件在
`outputs/_accounts/<id>/cookies.json`）。升级零迁移：首次加载探测 legacy 登录态（`<平台>Profile` 目录、
根 `cookies.json`、公众号凭证），自动注册为各平台「默认账号」，默认账号 id = 平台 key，故存量
`_login/<platform>.json`、`_publish/<platform>.json` 文件名天然继续有效。

登录与操作通道是「直启窗口」：Node 侧直启真实 Chromium（Playwright 自带 → 系统 Chrome → Edge）带
`--remote-debugging-port` + 账号 `--user-data-dir`，用户在可见窗口人工登录；实例开着时 whoami/发布经
`--cdp-endpoint` 附身同一窗口（可插手验证码/短信），实例不在则回落无头 persistent context（无人值守定时
发布不受影响）。登录模式收敛为 `qr`（runner 截码）与 `direct`（直启窗口），原 `cdp`（接管日常 Chrome）
与 `manual`（Playwright 托管有头）已下线。依据是实测：Playwright 托管 profile 会被部分平台反爬拦截，
干净 profile 触发 IP 风控，无头容器登录受「设备超限」墙；Firefox 的调试端口是 WebDriver BiDi 不是
CDP，直启器支持面锁定 Chromium 系。

抖音例外（spec easel-douyin-open-cli）：macOS/Linux 上扫码登录优先走打包的官方 `douyin-open-cli`
（无需浏览器，二维码复用同一 `_login/<id>.png` 协议），登录成功后账号记 `loginKind: 'douyin-cli'`，
whoami/发布随之走 CLI（发布先过与 Python runner 同源的 `content_guard` 出站安全闸，再 upload →
publish，写后绝不回退重发）；CLI 缺失、begin 失败（含 Linux arm64 设备 SDK 不支持）或 Windows 仍走
原 Playwright 链路，浏览器登录的老账号行为不变。CLI 账号凭据按账号隔离在
`~/.easel-browser-profiles/douyin-cli-auth/<id>/`（未加密 token，与浏览器 profile 同属不进备份的
工作区外数据）。

相关 API：`GET/POST /easel/api/accounts`、`PUT/DELETE /easel/api/accounts/:id`；login/logout/whoami/
publish/analytics 均带 `account` 参数（缺省 = 默认账号）。agent 侧靠提示词名册（技能推送、发布预检、
拆解选题自动注入），技能文档带 `--profile-dir` / `--cdp-endpoint` / `account` 参数说明。

工作台「创作数据」按账号看：`GET /easel/api/analytics/overview` 一次返回各账号的最新归档与增长窗口
（读归档、不启浏览器），`GET /easel/api/analytics/:p?account=<id>` 实时抓取并写入该账号自己的归档
`outputs/_analytics/<accountId>.jsonl`。默认账号 id 就是平台 key，升级前的 `<platform>.jsonl` 天然
继续有效、无需迁移。B 站（biliup stats）不写归档，全览如实标记；公众号由 `weixin_mp_stats.py` 写入
同一目录，因此也出现在全览里。

运维取舍：浏览器 profile 是大体积二进制且 Chromium 用户目录在网络盘不可靠，因此登录态留在本地家目录、
**不进** WebDAV/SMB/S3 备份与隔空传送载荷；注册表本身无凭据，随数据根正常备份。

### 拆解画像归属与对话推送入库

爆款拆解支持按次指定归属画像（spec `docs/compose/specs/easel-breakdown-persona-push.md`）：拆解页新增「画像」下拉（默认「默认画像」），选定画像随 `POST /easel/api/deconstruct` 校验（不存在 404，发生在流水线 spawn 之前）后写入 job.json，并进入拆解 prompt 的选题要求与入库选题 JSON 的 `persona` 字段；选题卡显示画像 badge，立项弹窗默认带入该画像快照（画像已删除时回退原逻辑）。`POST /easel/api/ideas` 同样接受校验过的 `persona`。

默认画像（增补）：`GET /easel/api/status` 回解析后的 `defaultPersona`——画像页显式设置的优先（`PUT /easel/api/profile/default`，存 `outputs/_profile_config.json`，读路由保护名单内），未设置时按画像目录创建时间取最早的一个（「最初创建」的画像，不是名字序第一个），一个画像都没有时为空串。画像页列表给默认画像带「默认」徽标，详情头部可「设为默认画像」；设置的画像被删除后 /status 自动回退到最初创建。

对话区右键（选区或整条消息）可直接入库：「存入选题库」建 `source:'对话'` 的选题卡，标题留空时宿主从 note 首行推导（剥 Markdown 记号、截 40 字），全文进备注；「存入素材库」把文本写成 `outputs/对话素材/<slug>-<hash8>.md`（与热点正文同一模板：引用块头部、tmp+rename 原子写；同文本指纹同名，幂等复用不产生第二个文件）。

| 路由 | 作用 |
|---|---|
| `POST /easel/api/library/material` | 对话文本 → `outputs/对话素材/<slug>-<hash8>.md`；空内容/超 10 万字符 400，写盘失败 500，`reused:true` 表示复用既有文件 |

入库动作派发 `easel:ideas-changed` / `easel:outputs-changed`，选题库与内容库页监听刷新；热点雷达的抓正文与收藏标题同样派发 ideas 事件（修复入库后停留在选题库页新卡不出现的既有缺口）。

## 未验证 / 已知缺口

1. **客户端面板没在浏览器里看到。** dsh 引导成功、宿主路由返回真实数据，但侧边栏入口是否
   真的渲染出来，本机驱动浏览器时卡住未能确认（agent-browser 未装 Chromium，`open` 挂住）。
   **注册契约已对 0.2.1-alpha.2 源码逐条核对**：
   - `dsh.client.platform` 必须是字符串、`inject` 必须是字符串数组（`client/manifest.ts:161` `parseDshClient`）✓
   - 声明了 `dsh.client` 就必须导出 `./client`，否则注册表**抛错**（`client/modules/src/index.ts:847`）✓
   - loader 条目名必须是**裸包名**，且浏览器模块 id 必须等于该包名（`index.ts:874` `exactPackageSpecifier`）→ `id: 'dsh-plugin-easel'` ✓
   - `main` 是 `keyed` 槽 → 需要 `key`；`sidebar.panellist` 是 `list` 槽 → 需要 `id`/可选 `order`/`label`，`SlotLabel = string | (() => string)`（`ui-slots/src/index.ts:758,769,774`）✓
   - `locale.register(ns, { zh, en })` 与 `locale.bind(ns)`（`client/locale/src/client/index.ts:389,448`）✓
   剩下真正没验的只有「浏览器里渲染成什么样」。
2. **技能正文里的 AGENTS.md 依赖。** 多个 SKILL.md 让 agent「先 cd 到 AGENTS.md 末尾给出的
   Easel 项目根」，而那个 AGENTS.md 是 `openclaw/workspace/AGENTS.md`，其项目根小节由
   `openclaw/sync.sh` 在同步时追加。Easel 仓库根没有 AGENTS.md，所以 dsh 侧需要一个等价物：
   在 `<DSH_HOME>/AGENTS.md` 里写上 Easel 项目根绝对路径。**这是接 dsh 前必须先补的一步**，
   否则技能找不到工作目录。
3. **`profiles/` 命名不一致。** `openclaw/workspace/AGENTS.md` 里叫 `easel-profiles/`，
   真实目录是 `profiles/`；OpenClaw workspace 里靠一个符号链接糊过去，dsh 侧没有这个链接。
4. **后端要自己起。** dsh 的 webserver 是 Node 侧 handler，挂不了 Python ASGI 应用，
   所以 Easel 后端必须作为 sidecar 独立进程跑（`easel web`）。本包只做代理，不负责拉起它。
5. **写请求的 Origin 门。** Easel 的 `local_write_guard` 对非 GET 请求校验 Origin。
   经 dsh 代理过去时 Origin 是 dsh 的地址；回环地址正常放行，绑到其他网段时需要把它加进
   Easel 的允许列表。
6. 本包的实测环境是 dsh **0.1.7-rc.1**（`apps/desktop-tauri/runtime` 预构建运行时）。
   组合层同时验证过 **0.2.1-alpha.2**（上游合并后的源码树，`--dump-config`）。
   两个版本上扩展点都在。

## 测试

```bash
node --test test/*.test.js
```
