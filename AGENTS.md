# ASR Subtitle 维护指南

本文件面向维护者和编码助手，描述当前实现的模块分工、会话状态、协议约束和发布验证。安装与操作见 [README](README.md)，协议字段及示例见 [Provider 契约](docs/provider-contract.md)，设计背景见[架构文档](docs/architecture.md)，已验证的环境和限制见[验收记录](docs/verification.md)。

## 应用概况

ASR Subtitle 是面向桌面 Chromium 的 Manifest V3 扩展。用户在视频页点击工具栏图标，扩展采集该标签页的混音，持续发送给用户选定的实时服务，把返回的原文或译文显示在网页上。再次点击停止。没有常驻桌面客户端、配套服务器或麦克风输入。

- **单页字幕**：在取音页恢复原声，边收文字边更新字幕。用于直播、普通视频或不能同时播放两份媒体的网站。
- **双标签页提前识别**：原页提前播放，复制出的观看页播放声音、画面和按媒体时间调度的字幕。默认关闭，适用于同一时间线的点播视频。
- **引擎配置**：内置模板、粘贴 Workflow、AI 生成的协议都进入同一套校验、配置、测试和运行流程。文本 API 只参与文本连接测试、生成和修复，不是字幕运行依赖。

最低 Chrome 版本在 [manifest.json](src/extension/manifest.json) 中声明，当前为 116。其他 Chromium 浏览器还需支持相应的扩展和媒体 API。取音能否成功受浏览器、网站和媒体保护策略影响；扩展不下载源媒体，不读取 DRM 密钥或视频帧。

## 下载

[插件 ZIP](https://github.com/Joey-Kot/ASR-Subtitle/releases/download/Latest/asr-subtitle.zip) · [SHA-256](https://github.com/Joey-Kot/ASR-Subtitle/releases/download/Latest/asr-subtitle.zip.sha256) · [全部版本](https://github.com/Joey-Kot/ASR-Subtitle/releases) · [构建记录](https://github.com/Joey-Kot/ASR-Subtitle/actions/workflows/build.yml)

各平台使用同一份解压扩展。`manifest.json` 位于 ZIP 根目录；扩展管理页加载这一层目录。GitHub 的源码归档用于从源码构建，没有编译后的扩展入口。

## 架构

TypeScript 严格模式，原生 DOM、HTML、CSS 和 JavaScript AudioWorklet。[构建脚本](scripts/build.mjs) 用 esbuild 生成五个独立的浏览器入口，另行复制 Worklet 和静态资源。扩展程序页面不从远程加载脚本。

```mermaid
flowchart LR
    Action["工具栏点击"] --> SW["后台 Service Worker"]
    Options["设置页"] <-->|"配置、测试、状态"| SW
    Options -->|"文档与需求"| Generator["Provider 生成器"]
    Generator <-->|"生成或修复"| Text["文本 API"]
    Generator --> Draft["草稿"]
    Presets["内置模板 / 粘贴 Workflow"] --> Draft
    Draft -->|"校验与编译"| Plan["SessionPlan"]
    SW <-->|"串行读写"| Store["设置和凭据"]
    SW -->|"启动 / 取消"| Run["离屏文档 Run"]
    Plan --> Run
    Run --> Source["标签页音轨或两句样本"]
    Source --> Audio["Web Audio / Worklet / 编码 Worker"]
    Audio --> Session["实时会话"]
    Source -->|"WebRTC 音轨"| Session
    Session <-->|"持续发音频、接收事件"| API["实时 ASR 或翻译服务"]
    Session -->|"标准化事件"| Captions["字幕时间线"]
    Captions --> Viewer["内容脚本 / 字幕层"]
    SW <-->|"注入、播放器控制、媒体时钟"| Viewer
```

### 运行上下文和资源归属

| 入口 | 职责 |
| --- | --- |
| [background.ts](src/extension/background.ts) | 处理图标点击、目标预检、权限、注入、取流 ID、离屏页、角标、临时认证规则和设置写入。工具栏没有 popup |
| [offscreen.ts](src/extension/offscreen.ts) | 管理现场会话和独立的样本测试。每个 `Run` 拥有自己的音源、转换图、网络连接、计时器、字幕或测试状态 |
| [content.ts](src/extension/content.ts) | 在顶层文档挂接字幕，跟随播放器、全屏和独立浮窗。双页播放控制及偏移控件分别在 `players.ts`、`offset.ts` |
| [options/index.ts](src/extension/options/index.ts) | 页面切换、主题、配置读取、状态订阅和各设置面板的生命周期 |
| [encoder.worker.ts](src/audio/encoder.worker.ts) | 从 `reader.worklet.js` 的消息端口接收采样，按选定规格转换、分包和检测句尾，不直接访问网络或页面 |

跨上下文消息定义在 [messages.ts](src/extension/messages.ts)。核对消息版本、用途和浏览器提供的发送方身份；来自内容脚本的请求还要匹配本次会话绑定的标签页和文档。不要用消息体里自报的身份代替发送方校验。

## 启动、重连和停止

| 阶段 | 关键行为 | 工具栏 |
| --- | --- | --- |
| 空闲 | 点击时取本次事件的标签页。未配置时打开设置，切换活动页不会自行切换音源 | 无角标 |
| 预检与启动 | 核对页面、连接、权限和平台能力，准备字幕宿主和取流。切换目标先预检，预检失败保留原会话 | `…` |
| 连接与运行 | 建立通道、初始化、等待就绪后送音频。临时故障受重试次数限制，重连不回放旧音频 | `…` → `CC` |
| 结束或失败 | 再次点击、目标关闭或跨文档导航时停止。失败原因显示在工具栏提示中 | 无角标或 `!` |

- `intent` 区分快速点击产生的操作，`sid` 区分现场会话或测试，`documentId` 防止页面导航后继承绑定。`connectionId` 区分重连，`cycle` 区分双页跳转。过期回调不能更新新会话的字幕或释放它的资源。
- 后台 Service Worker 可被回收。重新启动时以 `storage.session` 中的绑定与离屏页的存活会话对账，不能仅凭保存的状态重新开始采集。
- 客户端断句先发最后一帧再提交句尾，服务端断句不重复提交。自然结束依协议发送 `finish` 并等待尾部结果。主动取消立即中止请求、停止音轨、释放音频图、Worker、端口、定时器和临时规则，不补发积压数据。

## 设置界面

[设置页](src/extension/options/) 使用固定的导航和内容区域。切换长短页面时保持导航和内容起点稳定；表单值、标签及选项说明分开处理。

| 页面 | 主要文件和行为 |
| --- | --- |
| `providers` · ASR 引擎 | `provider.ts` 管理连接、模板、参数、凭据、协议编辑、样本测试、选用及导出 |
| `generate` · 生成 Provider | `text.ts` 负责生成与修复；`workflow.ts` 提供与 ASR 页共用的粘贴编辑器。手动粘贴不依赖文本连接 |
| `text` · 文本 API | `text.ts` 和 `text-form.ts` 管理多条文本连接、地址预览、请求选项、测试和选用 |
| `style` · 字幕样式 | `appearance.ts` 使用真实字幕渲染器预览并自动保存，更新已挂载的字幕 |
| `network` · 音频与网络 | `appearance.ts` 显示会话状态、提前量、偏移、断句、缓冲、超时和重试设置 |

界面默认英文，另有中文、德文、日文和法文；主题为跟随系统、浅色或深色。语言列表见 `src/infra/language.ts`。共用词条查找和诊断在 `locale.ts`、`diagnostics.ts`，设置页词条和原地更新在 `options/messages.ts`、`options/i18n.ts`。切换语言不重建输入框，不改用户命名、协议字段、目标语言或测试语种。下拉选择器保留 `picker.ts` 的兼容路径。

## 实时引擎和 Provider

### 协议、模板和执行

[类型](src/asr/types.ts)与 [Schema](src/asr/schema.ts) 描述 `schemaVersion: 1`、`mode: "realtime_session"` 的声明式协议。[spec.ts](src/asr/spec.ts) 的 `validate` 检查结构、引用和组合约束，`compile` 将当前连接、有效参数、音频规格及鉴权编译成 `SessionPlan`。启动后按快照执行。JSON 只描述能力，不能执行脚本或自行调用扩展 API。

| 内置模板 | 配置与事件 |
| --- | --- |
| [OpenAI Realtime](src/asr/presets/openai-realtime.json) | 默认 `gpt-live-transcribe`，用短期转写凭据连接；24 kHz 单声道 PCM16、20 ms 分包、客户端提交句尾 |
| [OpenAI Realtime Translate](src/asr/presets/openai-realtime-translate.json) | `gpt-realtime-translate`，Bearer 请求头。`target_language` 有 13 个选项，必选且无预选值。`session.output_transcript.delta` 提供译文 |
| [Qwen 3.8 LiveTranslate Flash Realtime](src/asr/presets/qwen-livetranslate.json) | 北京地域业务空间，默认译为英文。服务端 VAD 默认开启，关闭时改用说话人检测并省略静音时长。通过 `linked_item` 对齐原声 |
| [Binary PCM template](src/asr/presets/binary.json) | 示例端点，演示就绪事件、16 kHz 裸 PCM 和按句回文，需要按服务协议配置 |

[session.ts](src/asr/session.ts) 解释消息和会话时序，[net.ts](src/infra/net.ts) 负责收发与关闭。WebSocket 直接发送二进制音频，或将 Base64 音频放入 JSON；WebRTC 使用媒体音轨及数据通道；`dual` 以同一会话关联并发上传流和 SSE 或 NDJSON 事件流。单次提交音频后仅流式返回文字不属于支持的实时协议。

### 文本连接、生成和复用

- [文本预设](src/text-api/presets.ts) 覆盖 15 个厂商，共 25 个端点选项（含自定义兼容入口）。`profile.ts` 处理地址、协议、鉴权和凭据别名，`client.ts` 发请求，`response.ts` 解析普通和流式响应。测试要求模型返回 `{"ok":true}`。已通过且表单未变时保存无需再测；待验证连接不能用于生成。
- [生成器](src/generator/generate.ts) 将用户粘贴的文档和目标需求原样交给所选文本服务，不抓取链接，不截断或替换鉴权示例。先判断能否持续送音频、输入结束前回文并在同一会话继续下一句，再核对目标是原文还是译文及其启用条件。
- `ready` 结果经本地校验后进入草稿；资料不足返回 `needs_more_information`；非实时或缺少执行能力分别返回 `unsupported` 的 `non_realtime` 或 `missing_capability`。格式错误最多自动修复一次，不为非实时端点生成切片替代方案。
- [workflow.ts](src/asr/workflow.ts) 读取粘贴的协议定义或生成结果。校验通过只打开草稿，不连接 ASR。复制和导出只包含定义，不带本次填写的参数值和密钥。保存连接产生新版本，「保存并选用」更新下次启动使用的快照，不切换正在运行的服务。

### 样本测试与校准

[probe.ts](src/asr/probe.ts) 与现场识别共用会话和编码路径，只发送 [英文或中文样本](assets/samples/NOTICE.txt)，不碰麦克风或当前标签页。检查第一句在结束输入前返回有效文字、同一连接能继续识别第二句。连通性和时序通过不等于识别准确。测试连接可能产生服务费用。

校准以两句实际起音为起点，不含握手时间。通过测试且时间数据完整时更新对应连接版本的基线；失败、取消或数据不完整不清除有效校准。替换语音样本时同步检查起音位置、句间隔、时长、测试断言和来源说明。

## 音频、字幕与播放同步

### 捕获、转换和积压

[capture/source.ts](src/capture/source.ts) 用后台取得的流 ID 在离屏文档打开标签页音轨。单页模式仅把原声接回默认输出一次，双页模式不回放原页声音。采集对象是整张标签页，无法把某个播放器与页面音效分开。

[audio/graph.ts](src/audio/graph.ts) 按计划建立 AudioContext，Worklet 与 Worker 通过消息端口传递采样。`pcm.ts`、`encoder.worker.ts` 和 `buffer.ts` 处理 PCM16 小端、G.711 μ-law/A-law、Opus 编码及缓冲。WebRTC 的 `track` 发送媒体音轨，不用封装为 PCM 消息。修改音频规格时一起检查 `formatOK`、平台检测、初始化声明、分包长度、尾包和上传时钟。

[网络默认值](src/asr/types.ts)：建连和就绪各 10 秒，结束等待 3 秒，积压上限 500 ms 和 524288 字节，最多重连 3 次。客户端断句默认阈值 −43 dBFS、句尾静音 580 ms、单句最长 24 秒。超限时放弃旧数据，优先恢复到实时位置；不能把丢掉的采样计入服务已收到的音频。

### 字幕显示

[timeline.ts](src/captions/timeline.ts) 按连接、结果 ID 和版本处理增量、替换、定稿和清空，避免迟到的旧结果覆盖新句。`cue.ts` 负责分句及长句切分，`style.ts` 供设置预览、页面和浮窗共用。默认停止出字 4.2 秒后清除；改动时同时验证连续增量、重复定稿、复用 ID、标点和无标点长句。

页面使用 Shadow DOM，跟随播放器外框或浏览器视口。跨域内嵌页只能利用外层矩形。全屏时检查挂载点和退出后的恢复；Document PiP 是单独的字幕浮窗，原生视频画中画不包含网页字幕层。

### 双标签页时间线

1. 用户点击的原页是唯一取音目标。取得视频网站的主机权限后，扩展用 `chrome.tabs.duplicate` 建立观看页。提前量默认 3 秒，可设 1–60 秒。两页都需要可控的主文档视频、相同时间线和相同音轨。
2. [players.ts](src/extension/players.ts) 以观看页的播放、暂停、倍速和跳转为准，原页反馈媒体时钟。拖动进度条清空旧队列、更新 `cycle`、重建连接并重新建立提前量。关闭任一页或更换文档时结束配对，主动停止不替用户关闭页面。
3. [sync.ts](src/asr/sync.ts) 只根据声明的事件字段选择同步方式，优先级为 `direct_timestamp` → `linked_item` → `turn_based` → `frame_timeline` → `calibrated_offset`。输入输出关联见 `links.ts`，实际上传位置到采集时间的映射见 `audio/clock.ts`。不根据厂商、模型或字段名称猜测时间含义。
4. [playback.ts](src/captions/playback.ts) 将事件放回原页媒体时间线，按观看页进度显示。可靠原声时间优先；缺少对应信息的那一句才使用校准值。提前量是等待预算，不能再从原声时间中减一次。
5. [calibration.ts](src/captions/calibration.ts) 的兜底值为两句首字平均延迟取整后取负，绝对值不超过提前量，无校准时为 0。样本能对时则界面默认值为 0，否则为兜底值。所有字幕再叠加「当前偏移 − 默认偏移」。[offset.ts](src/extension/offset.ts) 的 ± 按钮每次调整 100 ms，范围 ±30 秒，点击数值复位；设置页和观看页按连接 ID 与版本共用同一份偏移。

## 配置、权限和数据边界

- [storage.ts](src/infra/storage.ts) 负责串行写入、旧配置兼容、连接版本和绑定校验。当前设置结构为 `version: 1`，保存的连接与选用快照分开。读取时补齐旧字段，不能把无法识别的新版本覆盖成默认配置。
- `chrome.storage.session` 保存会话绑定和默认凭据。`storage.local` 保存设置、草稿、测试摘要以及用户明确选择记住的凭据，未加密。[private-store.ts](src/infra/private-store.ts) 将访问范围限制在可信扩展上下文；旧浏览器无法限制本地存储访问时使用扩展源 IndexedDB，并在本地保留兼容标记。
- 密钥按 ASR 或文本用途、连接 ID、版本、目标和鉴权配置绑定。变更目标后重新绑定。协议导出、网页消息、测试日志和截图不应包含真实凭据。请求正文、现场音频、完整字幕、厂商原始回包和本机字体清单不做持久缓存。
- `activeTab`、`scripting`、`tabCapture`、`offscreen` 支撑按需注入和取音。按实际服务地址请求可选主机权限。WebSocket 自定义握手头使用限扩展来源和精确目标的临时规则，检查完成、失败和取消后的清理。文本连接支持 HTTP 和 HTTPS，HTTP 明文发送请求与凭据。
- 网页、厂商事件和模型结果按不可信数据处理，展示文本用 `textContent`。区分用户主动提交给文本 API 的文档原文和扩展自己的凭据存储；生成器不应自动附上已保存的 ASR 密钥或现场识别内容。

## 构建、验证与发布

### 本地构建

使用 Node.js 22.12 或以上和 npm，从仓库根目录执行。构建和测试不依赖 `Examples/` 或真实服务密钥。

```bash
npm ci
npm run check
npm run package
npm run test:release
```

`npm run check` 顺序执行三套 TypeScript 类型检查、单元测试、集成测试和构建。单独调用可用 `npm run typecheck`、`npm run test:unit`、`npm run test:integration`、`npm run build`。`dist/` 是生成目录，修改源码后重新构建。

浏览器测试使用 `playwright-core`。可以用 `CHROME_PATH` 指向支持加载解压扩展的 Chrome for Testing，或用项目内的 `./node_modules/.bin/playwright-core install --with-deps --no-shell chromium` 准备测试浏览器及 Linux 依赖。完整套件需要 CDP `Extensions.triggerAction`、可用的音频环境和生成回环证书的 `openssl`。

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run test:e2e` | 临时浏览器资料和本地模拟服务。覆盖工具栏、设置、文本接口、字幕、媒体、双页、生命周期、通道、鉴权、草稿和导出 |
| `npm run test:compat` | 指定浏览器的兼容性检查。旧版缺少 CDP 点击接口时可用 `HEADED=1` 在窗口中点击图标 |
| `npm run test:soak` | 长时间播放和资源检查，默认 3600 秒，可用 `SOAK_SECONDS` 指定时长 |
| `npm run test:release` | 先打包。核对旁置哈希、成员清单、许可和资源字节，再从原 ZIP 解压加载，不给清单预加权限。`HEADED=1` 可在隔离窗口手动授权本地服务验证取音、字幕和停止 |

### 修改时联动检查

| 改动 | 一起核对 |
| --- | --- |
| 参数、模板、时间映射 | 类型、Schema、语义校验、生成提示、表单、[契约示例](docs/provider-contract.md)、导入导出往返、旧 Workflow 和缺失时间的逐句回退 |
| 通道、认证、编码 | 模拟服务、握手目标边界、取消与重连、帧内容和尾包、输入未结束时回文、同一会话识别第二句 |
| 文本端点 | 实际 URL 与预览一致、参数和凭据绑定、普通与流式响应的结束条件、生成和修复 |
| 设置页与字幕层 | 五种语言、深浅主题、窄屏及下拉回退、切换页面保留输入、普通页与全屏、浮窗、暂停和跳转 |
| 版本和静态资源 | `package.json`、`package-lock.json` 的顶层和根包、`manifest.json` 版本保持一致。新增入口和资产登记到 [scripts/files.mjs](scripts/files.mjs)，不要直接压缩整个工作目录 |

### 分发与 GitHub Actions

- [package.mjs](scripts/package.mjs) 按白名单打包，写入 `artifacts/asr-subtitle-<版本>.zip` 和同名 `.zip.sha256`。校验行格式为十六进制摘要、两个空格、ZIP 文件名。`LICENSE` 和 `NOTICE` 与 `manifest.json` 同层，`samples/NOTICE.txt` 随语音样本保留，校验文件在 ZIP 外。
- 用 `npm run package -- --stable-name` 和 `npm run test:release -- --stable-name` 验证 GitHub 同名产物。在 `artifacts/` 中运行 `sha256sum -c asr-subtitle.zip.sha256`。CI 会在打包前给本次构建的 `NOTICE` 追加对应提交的源码地址，因此同版本本地包与 CI 包应分别使用各自的校验文件。
- [build.yml](.github/workflows/build.yml) 使用 Node.js 24、`npm ci` 和项目脚本。构建任务只读，执行 `check`、稳定命名打包、校验和 Chrome 原包加载，分别上传 ZIP 和校验文件。PR 只验证和上传构建产物，不发布 Release。
- `main` 和 `dev` 共用滚动标签 `Latest`，`v*` 标签生成独立版本。手动运行遵循所选引用的发布规则，其他分支仅构建。发布任务单独取得 `contents: write`，复核产物后发布。已发布版本重跑不替换已有 ZIP；单独缺失校验文件时从线上 ZIP 重算。
- 验收记录区分本地模拟、原始扩展包、实际厂商联调及线上发布，注明测试环境和未覆盖项。发布时同步检查 README 的下载链接、截图和安装说明。

## 仓库布局

| 路径 | 内容 |
| --- | --- |
| `src/extension/` | Manifest、后台、离屏页、跨上下文消息、内容脚本、播放控制和设置页 |
| `src/asr/` | 内置模板、协议、编译、实时会话、同步映射和样本测试 |
| `src/generator/`、`src/text-api/` | 生成器和文本协议适配 |
| `src/capture/`、`src/audio/`、`src/captions/` | 取音、音频转换、时钟、字幕处理、渲染和校准 |
| `src/infra/` | 网络、存储、通用校验、错误和语言定义 |
| `assets/samples/` | 中英文样本、来源、时长和起音数据 |
| `tests/` | `unit/`、`integration/`、`servers/` 和 `e2e/` |
| `scripts/`、`.github/workflows/` | 构建、图标、资源清单、打包、哈希和发布 |
| `docs/` | 架构、协议示例、历史实施计划、验收记录和界面截图 |

本地可选的 `Examples/Dictate-for-Windows` 与 `Examples/Audiobook-Studio` 分别提供实时工作流、Provider、文本连接和界面设计参考。它们不是仓库子模块，不随源码或插件发布。

## 第三方组件与许可证

项目采用 GNU 通用公共许可证第 3 版或任何后续版本（`GPL-3.0-or-later`）。完整条款见 [LICENSE](LICENSE)，版权、源码和随包素材来源见 [NOTICE](NOTICE)。中英文样本由 eSpeak NG 1.52.0 本地合成，包内不含合成引擎或语音库。构建与测试工具由锁文件固定，不随扩展分发。变更随包素材时核对来源、对应声明和 ZIP 清单。
