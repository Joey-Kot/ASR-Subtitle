# ASR Subtitle 架构与实现

[验收结果](verification.md) · [实际协议字段](provider-contract.md) · [第一版实施计划](implementation-plan.md) · [按模块查找任务](implementation-plan.md#modules) · [验收矩阵](implementation-plan.md#acceptance)

**第一版只接入真正的实时流式 ASR，不限定厂商或模型。** 扩展把当前标签页的音频持续送给识别服务，在播放过程中显示该端点返回的一路字幕，默认显示原文。OpenAI 风格的实时转写是默认预设。识别过程不依赖文本模型，也不需要配套桌面程序。

**准入条件：** 服务端能在同一会话中持续接收音频，并在输入仍然开放时返回可显示的识别文本。客户端不需要先录完、切出完整句子或上传音频文件。若接口只能在结束输入后返回文本，即使使用 WebSocket 或标有 `stream: true`，也拒绝生成引擎。

**0.1.0 落地说明。** 以下原型验证保留为设计依据，发行版数据单列在验收记录。实际会话通过 `open(stream)` 绑定音轨，`startTrack()` 在就绪后启用，事件由 `onEvent` 分发；网络参数由全局偏好与协议单项超时合并。`FrameBuffer` 在编码 Worker 保持有限队列，传输层核对网络积压。配置及记住的凭据在支持访问级别设置的浏览器使用 `storage.local`；Chrome 116 等旧版使用扩展源 IndexedDB，不在对内容脚本开放的本地存储中放置凭据。

## 1. 总体结构

一个引擎由**协议定义、参数值、凭据引用**组成。内置预设、AI 生成和手动粘贴只是协议定义的三个来源。它们经过相同的校验，使用相同的音频处理、请求执行和字幕更新逻辑。

```mermaid
flowchart TB
    subgraph Settings["配置引擎"]
        Builtin["OpenAI 实时转写、实时翻译与二进制 PCM 模板"] --> Spec["ProviderSpec"]
        Docs["厂商资料与用户需求"] --> Gen["② 引擎生成器"]
        Gen -->|非实时| Reject["拒绝生成"]
        Gen <--> Text["③ 文本 API"]
        Gen -->|草稿| Spec
        Import["粘贴 Workflow 或编辑 JSON"] --> Spec
        Spec --> Check["① 校验并绑定配置"]
    end
    subgraph Live["开启字幕"]
        Plan["本次会话的执行计划"] -->|音频规格| Media["⑤ 编码转换"]
        Capture["④ 标签页音频"] -->|MediaStream| Media
        Capture --> Playback["原声播放"]
        Media -->|连续音频帧或音轨| ASR["① 实时 ASR 执行器"]
        Plan -->|协议规则| ASR
        ASR -->|带时间的识别结果| Captions["⑦ 字幕时间线与挂载"]
    end
    Check -->|选用已保存的版本| Plan
    ASR <--> Net["⑥ 网络与缓存"]
    Text <--> Net
```

### 七个模块

TypeScript 负责协议、状态和业务逻辑，界面使用原生 DOM、HTML 与 CSS，AudioWorklet 使用原生 JavaScript。所有可执行代码随扩展打包。

| 模块 | 拟定目录 | 职责与边界 |
|---|---|---|
| ① ASR 接口与执行器 | `src/asr/` | 定义引擎格式、能力表和 OpenAI 预设；校验配置、驱动协议、解析厂商事件。只接受约定格式的音频，不操作页面。 |
| ② AI 引擎生成器 | `src/generator/` | 整理资料、判断接口是否实时、调用文本 API、根据 ① 的校验结果修复草稿。只产出数据，不生成可执行代码。 |
| ③ 文本 API | `src/text-api/` | 管理独立的文本连接，适配认证、请求和响应，提供连接测试及文本生成。不了解音频、字幕或 ASR 工作流。 |
| ④ Chromium 声音捕获 | `src/capture/` | 获取指定标签页的 `MediaStream`，保持原声播放，负责释放音轨和播放节点。 |
| ⑤ 编码转换 | `src/audio/` | 按会话规格处理识别支路的声道、采样率、分包和编码，按需输出语音活动检测（VAD）信号。负责释放识别节点和编码器，不操作原声。 |
| ⑥ 网络与缓存 | `src/infra/` | 建立实时通道，提供鉴权、HTTP 辅助请求、超时、取消、有限缓冲和配置存储。识别是否成功由 ① 判断。 |
| ⑦ 字幕挂载 | `src/captions/` | 在扩展内整理字幕顺序、修订和过期时间；在网页内仅渲染当前可见内容，处理样式、全屏与卸载。 |

`src/extension/` 放浏览器入口和会话编排。工具栏图标负责启停和显示状态，不设弹窗。设置页选择当前 ASR 引擎，管理引擎、文本连接、音频、网络和字幕偏好。所有引擎的配置表单都由参数声明生成。设置页不持有音频流。

## 2. 引擎契约

### 唯一执行模型：`realtime_session`

执行器在会话就绪后同时发送音频和接收事件。**分帧决定多久发送一次音频，断句决定什么时候定稿。** 即使需要本地判断句尾，音频也已经在说话过程中发出。第一版不提供文件上传、分句请求或任务轮询执行器。

| 会话动作 | 语义 |
|---|---|
| `open` | 按计划认证、建连、初始化，达到协议声明的就绪条件。 |
| `writeFrame` 或 `attachTrack` | 按采集时钟持续推送音频帧，或绑定由浏览器发送的音轨。 |
| `events` | 独立接收就绪、临时文本、句子定稿、错误和结束事件，不能等发送完成才读取。 |
| `commitTurn` | 仅用于要求客户端标记句尾的协议；可触发定稿，不关连接，不重发音频。 |
| `finishInput` / `abort` | 前者在限定时间内等待末句，后者立即取消并丢弃迟到事件。两者均释放资源。 |

### 从定义到执行

- **`ProviderSpec`**：版本、名称、参数与凭据声明、实时通道、认证、音频规格、初始化及送帧模板、就绪条件、断句归属、结果关联、事件映射和终止规则。
- **`EngineProfile`**：某份定义的版本、用户填写的参数与凭据引用。同一个定义可保存多组连接。导出工作流只带定义，不带密钥。
- **`SessionPlan`**：启动时校验并固定本次使用的引擎版本、目标地址、音频规格、断句策略和网络限制。运行中编辑引擎不改变当前请求；字号、位置等显示偏好可即时调整。

① 维护一份能力表，供生成器、表单、校验器和执行器共用。参数可为文本、数值、布尔、单选、多选、对象或数组。模板引用整个 JSON 字段时保留原始类型。音频内容只出现在送帧位置，凭据只出现在绑定目标的鉴权位置。工作流不能执行 JS、读本地文件或任意调用扩展 API。

### 通道与协议分开

⑥ 管连接和收发，① 解释每条消息的含义。默认通道是 WebSocket，音频可以直接用二进制帧，也可以用 Base64 放入 JSON。其他实时通道共用上述会话契约：WebRTC 可直接发送[媒体音轨](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/addTrack)，通过数据通道接收文字；若厂商按会话关联独立上传流和事件流，可使用双通道适配器。[浏览器单个 `fetch` 不支持全双工](https://developer.chrome.com/docs/capabilities/web-apis/fetch-streaming-requests)。

引擎只能组合已注册的通道、鉴权、编码和事件解析能力。例如，接入一个要求先发启动消息、收到 `ready` 后送二进制 PCM、按 `sentence_id` 返回整句快照的服务，只需声明这些规则。若厂商另有专用二进制帧头，现有编码器无法表达，就明确指出缺少的适配器。

### 内置预设怎样运行

以 [OpenAI 实时转写](https://developers.openai.com/api/docs/guides/realtime-transcription) 为例：连接 `/v1/realtime?intent=transcription`，发送 `session.update` 并等待就绪。使用 `gpt-live-transcribe` 时送入 24 kHz 单声道 PCM16，连续发送 `input_audio_buffer.append`，边说边展示增量文字，本地检测到句尾后发送 `input_audio_buffer.commit`。通过 `item_id` 关联临时结果和定稿。其他模型若由服务端断句，客户端不重复提交。路径、模型、速率和事件名均属于预设，不写入通用执行器。

[OpenAI 实时翻译模板](../src/asr/presets/openai-realtime-translate.json)连接 `/v1/realtime/translations?model=gpt-realtime-translate`，通过握手请求头认证。`session.update` 中的 `audio.output.language` 来自必填的 `target_language`，只接收 `session.output_transcript.delta` 作为字幕，不依赖原文转录。二进制 PCM 模板用于示范如何按服务协议直接发送裸音频，示例地址需要替换。

## 3. 生成器与文本 API

只有用户请求 AI 生成或修复引擎时，生成器才调用 ③。**即使删除文本 API 连接，已保存的 ASR 引擎仍能工作。**

**复用已有定义。** ASR 引擎和生成页共用 Workflow 输入框，粘贴后只在本地校验并打开新草稿。文档栏单独收到完整定义且没有附加需求时，也走这条路径。

**先判断接口，再生成草稿。** 设置页分别接收厂商文档或消息样例、用户需求。调用文本 API 时原样传递这两项内容。文档提供协议依据，需求决定字幕内容和开放哪些参数。若资料同时介绍实时和文件接口，只采用实时接口的定义。用户明确指定非实时端点时直接拒绝，不替换成另一个模型。

| 判断依据 | 生成器结果 |
|---|---|
| 明确需要整段上传、分句上传、上传完再读 SSE、结束输入后才识别或提交任务再轮询 | `unsupported: non_realtime`，直接拒绝，不生成草稿，不尝试用切片模拟实时。 |
| 只写了“流式”，未说明怎样持续送音频或何时能收到文字 | `needs_more_information`，要求补充上行音频和下行文字的时序或示例。 |
| 服务能边收音频边返回文字，但当前引擎缺少必要的握手、编码或帧解析能力 | `unsupported: missing_capability`，列出具体缺项。 |
| 持续上行和输入结束前的识别事件都有依据，所需能力均可用 | 按能力表及 JSON Schema 生成定义，通过本地校验后返回 `ready` 草稿。 |

**核对文字事件。** 首次生成和修复共用提示词。要求模型先选定原文或译文，再对照目标端点和会话的文档，从每个文字事件反查启用条件。代入参数默认值和条件字段，检查实际请求是否开启了相应输出。监听示例和就绪确认都不能证明该事件会发送。

**本地校验。** ① 检查是否有持续音频输入、文字事件规则以及独立的结束条件。厂商是否实际发送所选事件，需在测试时验证。确认消息、心跳和进度不算转写。只有格式错误允许附上校验问题自动修复一次，非实时结果不进入修复流程。内置、导入、手动编辑和启动时执行同一套检查。

### Provider 测试

生成结果页在“保存”旁提供“测试”按钮。填好必填参数和凭据即可用当前表单值测试，无需先保存或启用。已保存的 Provider 和内置预设也提供同一入口。仅在用户点击时向所选 ASR 端点发起真实请求，按钮旁注明测试可能产生费用。测试期间按钮变为“取消测试”。

测试使用独立会话，按正常播放速度送入包含两句话的内置短音频，复用正式的编码转换、鉴权、传输和事件解析流程。不抓取标签页声音，不调用文本模型，不切换正在使用的 Provider。

| 检查项 | 结果展示 |
|---|---|
| 连接与初始化 | 缺少参数时直接标出对应字段。连接后等待协议就绪；失败时显示出错阶段、错误码和脱敏原因。 |
| 实时转写 | 实时显示返回文字和从首帧到首个非空文本的延迟。输入结束前收到首句文字，且同一会话能继续识别第二句，才算通过。仅握手成功、只收到确认事件或结束输入后才返回全文，均单独说明。 |

记录首帧、首个非空文本、定稿和结束输入的时间。完成、取消或超时后释放测试连接。结果只对应本次定义、参数和凭据版本，修改后标为“待重新测试”。测试通过不自动保存或启用。

### 文本 API

**文本 API 不受 ASR 实时限制。** 独立保存地址、协议、模型、凭据引用及额外参数。`text-api/presets.ts` 登记 25 个预设，映射到 Chat Completions、Responses、Messages、Gemini、百炼文本、百炼多模态和 MiniMax 七种格式。`profile.ts` 统一计算根地址、路径重叠、完整 URL、模型与 Vertex 占位符，并校验额外参数和凭据别名。`client.ts` 按协议组装认证头，连接测试、生成和修复走同一请求。`response.ts` 从 JSON 或 SSE 中只提取可见正文，根据各协议的完成事件、拒绝或截断状态判定是否可用。文本服务不接收标签页音频、字幕或已保存的 ASR 密钥。

保存时复用同一表单刚通过的测试，否则发一条 JSON 探测。连接验证失败后保留设置，不选用；删除或复测失效时优先保留当前可用项，没有可用连接时生成器提示配置。旧版单地址连接沿用原路径和密钥绑定，重新保存后按解析出的完整 URL、预设、认证头及额外凭据映射绑定。凭据值不写入配置对象。

## 4. Chromium 运行边界

采用 Manifest V3，以 [Chrome 116 起的后台标签页捕获能力](https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture) 为基线。其他 Chromium 浏览器按实际 API 能力检查。

### 工具栏图标开关

**左键开关当前标签页的字幕，右键进入[选项](https://developer.chrome.com/docs/extensions/develop/ui/options-page)。** 使用 [`chrome.action.onClicked`](https://developer.chrome.com/docs/extensions/reference/api/action)，不配置 `default_popup`。首次使用若没有配置好 ASR 引擎，直接打开设置页，不开始捕获。

| 用户操作 | 行为 |
|---|---|
| 单击未开启的标签页 | 使用已选引擎捕获该标签页，自动定位正在播放的视频并挂载字幕层。首条识别结果到达即显示，无需再选视频、点击播放或刷新页面。 |
| 同一标签页再次单击 | 立即停止捕获和识别，移除字幕。启动中或重连中也能一键取消，迟到的启动结果不得重新开启会话。 |
| 暂停、继续播放，或同一文档内切换视频 | 保持开启，不代用户控制播放。播放器被替换时清除旧字幕，重新定位。刷新或跳转到新文档则关闭。 |
| 切换到其他标签页 | 原标签页继续识别。首版一次只识别一个标签页；在另一页主动单击图标才切换音源。先检查新页面能否挂载及配置是否可用，检查失败时保留原会话。 |

图标按 `tabId` 显示状态：关闭时无角标，启动或重连时显示 `…`，开启后显示 `CC`，失败时显示 `!`。悬停显示具体状态或错误原因。图标始终可点击；连续点击按最后一次操作处理，实际状态以离屏页为准。

### 可选的双标签页模式

默认使用上表的单页流程。双页模式下，原页 A 是唯一取音对象。点击时按需请求当前网站的主机权限；A 暂停并记录进度，原实时引擎就绪后通过 `tabs.duplicate` 创建观看页 B。A 的采集支路不接本机扬声器。B 选定同一时长的点播视频，定位到原进度，控制 A 先从这里播放，再启动 B。整个过程不读取视频帧。

- `background.ts` 绑定两页各自的 `tabId`、`documentId` 和共享的 `sid`，校验消息方向并转发时钟与字幕。离屏页独占音轨和实时协议。仅在浏览器会话存储保存绑定供后台恢复，不保存字幕或音频。
- `players.ts` 用两页的媒体事件保持提前量。B 暂停或卡顿时暂停 A；A 落后时先暂停 B 补足提前量。A 播完后允许 B 播完剩余内容。B 跳转时递增 `cycle`，清空文字和时钟；A 定位后复用取音流、重开 ASR 连接，旧连接的无 ID 增量也不能混入新时间线。
- `asr/sync.ts` 根据 Workflow 声明的事件语义确定同步方式，顺序为直接时间戳、显式关联、按轮次关联、帧时间线、校准偏移。首次生成和修复使用同一规则，校验声明与事件映射是否一致。没有厂商分支，也不从 URL 或字段名推测语义。具体用法见[契约](provider-contract.md#双页字幕同步)。
- `asr/links.ts` 在每条连接内分开保存输入语音时间和输出 ID 的引用，各最多 128 条。明确的 ID 关联允许乱序；按轮次匹配只认领一个无歧义的待处理输入。如果出现冲突，不盲目顺延到下一轮。对尚未显示的定稿可补发只含时间的更新，不再生成一遍文字。
- 帧通道在成功发送后，由 `audio/clock.ts` 记录首包采样时间及最近 128 个采样位置跳变，按已上传的样本数映射回采集时间，避免把丢弃的积压算成已上传音频。WebRTC 使用原生音轨的启动时刻。跳转或重连后重建连接时钟和关联表。只存数字与标识，不保留音频用于回放。
- `captions/playback.ts` 在 B 的隔离环境中用 A 的播放历史将上述时间换算为视频进度，考虑暂停和变速。字幕队列按连接和字幕 ID 分开；帧时间取各句首个位置，只有文字时按到达时间估算，并等待分句或文字停止更新。没有额外音频切片或文本模型。
- `asr/probe.ts` 以两句内置语音的实际开口位置为基准测量出字延迟。只有测试通过、两句均在输入结束前返回有效文字且音频没有丢帧时，离屏页才返回校准数据。无定稿时，测试与观看页共用 1100 ms 文字静默等待时间。较慢一句的就绪时间用于估算建议提前量，不直接作为偏移。
- `captions/calibration.ts` 计算兜底偏移 `F = -min(round((firstMs + secondMs) / 2), leadSeconds * 1000)`，未校准时为 0。提前量（新配置默认 3 秒）限定最多能补偿的时间，不再从到达时间中另减。仅缺少可用时间的句子按估计进度加 F。若测试中匹配到时间，界面默认偏移 D 为 0，否则 D 为 F。B 以 `round(currentTime * 1000) - (offsetMs - D)` 查找字幕，所以手动微调始终作用于全部字幕的起止时间，不会重复扣减模型延迟。
- `infra/storage.ts` 按连接 ID 和修订号保存校准数据及可选手调值，选用连接的实际偏移同步到 `playback.offsetMs`。切换连接不混用结果；重新校准成功清除该版本的手调值。旧的非零偏移迁移为手调值，保留已保存的提前量。既有 `compensationMs` 迁移仍仅在启用双页且未映射起点时取负。
- `offset.ts` 只在 B 上显示时间调节条。后台校验 B 的会话和连接版本，串行处理 ±100 ms 或恢复默认值的操作。点击数值清除手调值，按当前提前量恢复校准结果。设置页、测试和观看页的偏移变化即时同步，观看页只收到实际偏移、默认偏移和兜底偏移，不接收测试内容。

### 音频捕获范围

④ 使用 [`chrome.tabCapture`](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) 只请求音频，采集[标签页的混合输出](https://chromium.googlesource.com/chromium/src/+/lkgr/services/audio/loopback_stream.h)，不解析媒体地址，也不依赖访问播放器 DOM。同一标签页里同时发声的播放器、广告和提示音都会混入。⑦ 选择播放器只影响字幕位置，不改变采集范围。

2026-12-22 在 Linux 的 Chrome for Testing `161.0.8219.4`（无头模式）中用独立 MV3 测试扩展验证。离屏页只测频率和电平，未录制音频或调用 ASR。

| 场景 | 测试结果 |
|---|---|
| 自制 WebM、MSE 分段 MP4、跨域 iframe、Web Audio | 都测到对应的测试音。仅其他标签页发声时，目标标签页读数为零。 |
| [hls.js 演示](https://hlsjs.video-dev.org/demo/) | HLS 自适应播放期间持续测到音频。 |
| 自制 EME Clear Key 加密音视频 | 播放 1,250 Hz 测试音，测得主频约 1,249 Hz。 |
| [Shaka Player 的 Sintel 演示](https://shaka-project.github.io/shaka-player-release/demo/#build=compiled) | DASH 播放，播放器报告 `com.widevine.alpha`，当前音轨和视频轨均加密。捕获到连续音频；播放器静音后电平归零，取消静音后恢复。 |

DRM 按实际播放环境判断，不按站点或加密标记一律排除。[音频和视频可有不同的输出策略](https://www.w3.org/TR/encrypted-media-2/)，上述结果只覆盖所测样本。④ 分别报告音轨状态、是否收到采样和近期电平。音轨为 `live` 时也可能持续收到全零样本，此时提示“未检测到声音”，不直接归因为 DRM。

### 执行环境与生命周期

| 执行环境 | 持有的资源 |
|---|---|
| Service Worker | 用户操作、目标标签页和文档绑定、权限、创建离屏页、获取一次性流 ID、注入和路由字幕。可休眠，不持有音轨或 ASR 长连接。 |
| 离屏页（Offscreen Document） | 活动会话的唯一状态源。持有 `MediaStream`、`AudioContext`、音频 Worker、实时连接、音频缓冲和字幕时间线。 |
| AudioWorklet 与专用 Worker | Worklet 只收集带采样位置的音频块，直接交给专用 Worker 分包、编码和检测语音活动。PCM 不经过 Service Worker。 |
| Content Script | 只接收当前文档的字幕视图和样式。返回挂载状态，不接收音频、凭据或网络请求模板。 |

**启动。** 使用点击事件中的 `tab.id` 锁定目标，不在异步操作后重新查询前台标签页。核对配置和目标主机权限，通过 `activeTab` 与 `scripting` 挂载字幕。准备好离屏页再通过 `tabCapture.getMediaStreamId({ targetTabId: tab.id })` 获取流 ID，立即用它打开音轨，不等播放器触发下一次 `play` 事件。音频分两路：[原声直接播放](https://developer.chrome.com/docs/extensions/reference/api/tabCapture)，识别支路单独处理；网络慢或识别失败不能拖慢原声。

**运行。** 以 `sessionId + tabId + documentId` 绑定一次捕获。[Service Worker 唤醒后](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)向离屏页查询状态，恢复图标显示，不重复取流或建连。[离屏页](https://developer.chrome.com/docs/extensions/reference/api/offscreen)通过 `chrome.runtime` 和后台交互，存储及标签页操作由后台代理。离屏页丢失则结束会话，不自动重新捕获。

**结束。** 主动停止、顶层文档更换、标签页关闭或权限失效时，立即作废会话、关闭音轨和连接、中止待处理请求、清空缓冲并卸载字幕。音源自然结束且页面仍在时可限时等待末句；普通静音不结束会话。启动中途失败也执行同一套释放逻辑。

**开关验证。** 在上述 Chrome 环境中，用独立 MV3 原型触发工具栏点击事件，验证了播放中直接捕获并挂载测试字幕、先开启再播放、切换前台不换源、主动切换到另一个标签页、再次点击停止和启动中连续点击取消。停止后无活动捕获，字幕层和角标均已清除。未调用外部 ASR。

## 5. 音频编码转换

### 一份音频规格，供初始化和编码共用

内置预设和生成引擎都在 `ProviderSpec.audio` 中列出端点接受的**完整组合**。① 按模型、用户参数和本机能力选定一组，写入 `SessionPlan.audio`。初始化消息和 ⑤ 都从这里读取，避免向服务端声明 16 kHz、实际却发送 24 kHz。生成器只填写参数，不生成转换代码。

| 输入方式 | ⑤ 按哪些参数处理 | ① 怎样送出 |
|---|---|---|
| [OpenAI 实时转写](https://developers.openai.com/api/docs/guides/realtime-transcription)默认预设 | `pcm_s16le`、24 kHz、单声道，默认 20 ms 一包，即 480 个采样点、960 字节 | 将裸 PCM 转成 1,280 个 Base64 字符，填入 `input_audio_buffer.append` 事件的 `audio` 字段。 |
| 生成的二进制端点示例 | `pcm_s16le`、16 kHz、单声道，40 ms 一包，即 640 个采样点、1,280 字节 | 直接发送二进制消息，不加 WAV 头，不转 Base64。 |
| WebRTC 原生音轨 | `track` 模式，直接传递音轨 | 调用 `attachTrack`，由浏览器按协商结果编码和发送。 |

`frames` 模式声明编码 `codec`、封装 `container`、采样率 `sampleRate`、声道数 `channels`、每包时长 `packetMs` 或采样数 `samplesPerPacket`、尾包规则 `tailPolicy`。压缩编码另有编码帧长、码率等参数。**20 ms 是本地默认值**，端点有约束时按端点要求。Base64、JSON 和厂商消息头属于 ①，不属于音频编码。

### 帧模式的数据流

1. **分离播放和识别。** ④ 用默认 `AudioContext` 播放原声。⑤ 为同一条音轨创建独立的 `new AudioContext({ sampleRate, sinkId: { type: 'none' } })`。[静音输出仍会推进音频时钟](https://developer.chrome.com/blog/audiocontext-setsinkid)。先暂停识别上下文，接好节点和通信端口，待 ASR 就绪再启动。Worklet 的输出保持全零，避免在忽略 `sinkId` 的浏览器中重复播放。
2. **重采样和混音。** `createMediaStreamSource` 让 [Web Audio 按目标上下文的采样率连续重采样](https://www.w3.org/TR/webaudio-1.1/#MediaStreamAudioSourceNode)。`AudioWorkletNode` 用 `channelCountMode: 'explicit'` 固定目标声道数，使用 `speakers` 混音规则，双声道转单声道取左右平均。启动时核对实际采样率。
3. **取样和分包。** Worklet 按[实际输入块长度](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process)读取各声道的 Float32 样本，经 `MessagePort` 将可转移缓冲区交给专用 Worker。Worker 跨块凑包，余样留给下一包，凑齐即发。用有上限的缓冲池，耗尽时报告缺口，不阻塞音频线程。
4. **编码。** Worker 输出 `{ startSample, sampleCount, bytes }`，位置和长度按每声道计。PCM16 先限幅，再量化为有符号 16 位整数，按声道交错、小端序写入。首版用 TypeScript 实现 PCM16 和 G.711 μ-law / A-law。需要裸 Opus 时，先用 [WebCodecs](https://developer.mozilla.org/en-US/docs/Web/API/AudioEncoder/isConfigSupported_static) 检查实际配置，再启用流式编码器。[Opus 包](https://www.w3.org/TR/webcodecs-opus-codec-registration/)不能直接当作 Ogg 或 WebM 流。缺少所需编码或封装时返回 `unsupported: missing_capability`，不擅自换格式。

**时间线。** 以识别支路的首个有效块为起点，用采样位置计算时间，不用定时器或网络到达时间。每包采样数有小数时累计余数，例如 44.1 kHz、15 ms 交替取 661 和 662 点；若协议强制固定包长，则校验时排除这种组合。静音照常推进，实际缺口单独标记。

**句尾和流尾。** VAD 在编码前旁路读取音频，不截断上行。需要客户端断句时，先发送覆盖句尾的音频包，再按序发送 `commitTurn`，不重置编码器。自然结束时按协议发送短尾包或补静音，排空编码器后执行 `finishInput`；取消时直接丢弃余样和待发包。

**原型验证。** 在第 4 节的 Chrome 环境下，分别用 44.1 kHz 双声道标签页音轨和 48 kHz 合成双声道音轨，验证了 24、16、8 kHz 单声道输出。左右声道的测试音均保留，PCM16 包长及 Base64 往返校验通过。另用不等长输入块加速模拟一小时，24 kHz、20 ms 共输出 180,000 包，44.1 kHz、15 ms 共输出 240,000 包，采样总数均准确。专用 Worker 还单独验证了 48 kHz 单声道裸 Opus 编码。测试未连接外部 ASR。

## 6. 网络与缓存

**积压处理。** 限制待发音频的时长和字节数，同时监控通道积压，例如 WebSocket 的 [`bufferedAmount`](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket/bufferedAmount)。超过延迟预算时放弃过期缓冲、标记缺口；若通道内部已积压，重建连接并从当前音频继续。文本请求限流不参与音频帧调度。

**重连。** 暂时断网时限次退避，每次重建连接都更新连接编号。保留已定稿的句子，废弃旧连接的临时文字，不重发已送出的音频。认证失败和配置错误直接报告，停止会话时同步取消重连。

| 数据 | 生命周期 |
|---|---|
| 环形音频缓冲、在途帧、最近字幕、乱序结果 | 仅本次会话内存，受时长和容量限制，停止即释放。不落盘，不做跨会话音频缓存。 |
| 引擎版本、草稿、参数、文本连接和显示偏好 | 扩展本地存储，带版本号。引擎配置按会话固定，显示偏好独立更新。 |
| ASR 与文本凭据 | 分开存放，默认会话保存，可选择记住。限制为[可信扩展上下文](https://developer.chrome.com/docs/extensions/reference/api/storage)访问，不同步、不随工作流导出。本地保存不等于加密。 |

**连接与鉴权。** HTTP 和 WebSocket 分别按实际目标申请[可选主机权限](https://developer.chrome.com/docs/extensions/reference/api/permissions)。先解析地址，再核对凭据绑定的协议、主机和端口；工作空间 ID 只允许替换指定的子域名标签。更换目标不自动沿用旧密钥。诊断只记录阶段、状态码、耗时、队列长度等，不记录请求正文、原始音频和凭据。

[浏览器 WebSocket 构造器](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket/WebSocket)不能任意设置握手头。OpenAI 实时转写预设默认由可信扩展上下文用用户自己的 Key 请求短期转写凭据，再按[官方客户端的子协议方式](https://github.com/openai/openai-node/blob/main/src/realtime/websocket.ts)连接。短期凭据仅驻留内存。

对只接受握手认证头的服务，可由后台通过 [`declarativeNetRequest` 会话规则](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest)适配。规则只匹配本扩展发起、指向指定 WSS 地址的握手；成功、失败或取消均移除，后台重启时清理残留。无法限定范围时不启用该能力，不把长期密钥拼入 URL。

## 7. 字幕更新与挂载

### 实时更新

① 将厂商事件归一为 `TranscriptEvent`，包含会话 ID、连接编号、句子 ID、源顺序、修订号、操作、文本和可用的音频时间范围。优先采用服务端句子标识与顺序信息；按序返回且没有 ID 的协议由执行器按断句编号。⑦ 在离屏页维护时间线，只向绑定文档发送可见字幕快照 `CaptionView`。页面重挂载时取最新快照，无需重播事件。

| 输入情况 | 字幕行为 |
|---|---|
| 增量文本 / 累计快照 | 前者追加到同一句，后者替换该句；两者都可继续修订。 |
| 权威定稿 | 覆盖临时文本并锁定当前句。忽略重复定稿、旧修订和旧连接的迟到结果。 |
| 成功但没有语音 | 清除该句临时文字并推进顺序，不显示错误、不重试。 |
| 缺少必需字段、提前断流或超时 | 标记失败或缺口，不把临时文字当定稿，不把错误信息写进字幕。 |
| 后一句先返回 | 在延迟预算内等前一句；过期后跳过缺口。较早的结果不覆盖已经显示的新句。 |

**显示断句独立于音频提交。** 一个 ASR 条目可能包含多句话。时间线按顺序只选最新有过文字的条目；新条目只有开始事件时，仍保留上一句至到期。每个条目由 `Cue` 区分识别原文与当前可见部分，保留最多 4096 个 UTF-16 单元用于合并增量、累计快照与定稿。句末标点和右引号随原句保留，到下一句开始时一起换掉。长句优先在逗号、顿号、分号或空格处分段，连续无标点时按约 28 个全角字符分段，不拆分组合字形。显示断句不向 ASR 发送提交消息。

**字幕内容、外观和挂载位置独立更新。** 当前句用 `textContent` 原位修订，同一帧内的多次变化合并绘制。超过行数上限时保留最新几行。相同快照或相同定稿不会刷新显示期限；超时后继续收同一条目的文字时，跳过已显示的前缀。换样式、切全屏和重新挂载只重绘仍有效的内容，不延长旧字幕的寿命。

### 挂载方式

默认只向当前标签页的顶层文档注入一个 [Content Script](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)。在独立宿主节点的 Shadow DOM 中创建 `popover="manual"` 字幕层，使用扩展自己的样式表。[Popover](https://developer.chrome.com/blog/introducing-popover-api) 负责进入浏览器的页面顶层，Shadow DOM 隔离网站样式。字幕及背板均不接收指针事件，不抢焦点，不改播放器控件或网站字幕轨。

| 显示场景 | 定位与切换 |
|---|---|
| 普通播放、网页全屏 | 挂载时立即检查已有播放器，优先选择正在播放且可见的视频；多个候选时优先最近操作的播放器，其次按可见面积选择。允许手动改位置，无法定位时按浏览器视口显示，纯音频页面也能使用。 |
| 播放器容器全屏、原生 `<video>` 全屏 | [全屏元素也会进入顶层](https://fullscreen.spec.whatwg.org/)。收到 `fullscreenchange` 后，下一帧先隐藏再显示字幕层，重新计算位置。退出时恢复原定位。无需切换到 `TextTrack`。 |
| 跨域 iframe | 普通播放可按外层 iframe 的可见矩形定位；子页面视频全屏后按顶层视口定位。不读取子页面 DOM，也不为此申请子站点权限。 |
| 画中画 | [原生视频画中画](https://developer.chrome.com/docs/web-platform/document-picture-in-picture)不携带网页字幕层。独立字幕浮窗可复用同一渲染器，通过用户点击打开 [Document Picture-in-Picture](https://developer.mozilla.org/en-US/docs/Web/API/DocumentPictureInPicture/requestWindow)，不自动替换现有视频窗口。 |

滚动、窗口或播放器尺寸变化时，按渲染帧合并位置更新。播放器被替换后重新定位，宿主节点丢失时重建并恢复最新快照。普通页面缺少 Popover 时可退回固定定位。无法显示时明确提示；所有显示目标都不可用且恢复失败时停止识别，避免继续计费。停止时移除节点、观察器和监听器。

### 用户可调样式

设置页和实际字幕共用渲染器。设置页用本地样例实时预览，无需开启捕获或调用 ASR。已开启字幕时，调节立即生效，不重连。样式作为独立的 `CaptionStyle` 保存在扩展本地，更换 ASR 引擎后继续使用。只接受结构化字段，不执行用户输入的 CSS 或 HTML。

| 分组 | 可配置项 |
|---|---|
| 文字 | 字体族及后备字体、字号（固定像素或按显示区域高度缩放）、字重、斜体、文字颜色和不透明度。 |
| 阴影与描边 | 分别开关。阴影支持颜色、不透明度、水平和垂直偏移、模糊半径；描边支持颜色、宽度。 |
| 背景 | 无背景、逐行底色或整块底色；颜色、不透明度、圆角、水平和垂直内边距。只调背景透明度，不影响文字。 |
| 排版与位置 | 行距、字距、最大行数、最大宽度、文字对齐、顶部或底部等位置及距边距离。位置相对选定区域计算，切换全屏后保持比例。 |

**字体族。** 默认提供系统字体、无衬线、衬线、等宽等选项，也可以手填字体族名，无需读取本机字体清单。用户在设置页点击“选择本机字体”时，才通过 [`queryLocalFonts()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/queryLocalFonts) 请求授权，按 `family` 去重。拒绝、返回空列表或浏览器不支持时仍可使用预设和手填。只保存选中的字体族名，不上传字体清单，不修改浏览器全局字体设置。

按[字体族优先顺序](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-family)逐字形回退。例如首选西文字体时，汉字可由“苹方”“微软雅黑”“思源黑体”等已安装字体补齐，最后保留通用字体族。预览样例包含中英文、数字和标点。

**原型验证。** 在第 4 节的 Chrome 环境中用独立 MV3 扩展播放 WebM，验证了普通播放、容器全屏、原生视频全屏和跨域 iframe 内视频全屏。仅向顶层文档注入即可显示字幕。对照测试中，仅保留原字幕层会被全屏视频遮住，重新置顶后恢复。点击穿透、播放中调整样式、独立字幕浮窗、字体列表授权与拒绝均已验证。检查实际渲染字体，拉丁字母使用 DejaVu Serif，汉字回退至文泉驿正黑。

## 8. 与参考项目的关系

- `Dictate-for-Windows`：参考 `docs/advanced-audio-api-contract.md`、`advanced_audio/realtime/` 和 `advanced_audio_prompt.rs` 的实时协议、类型化参数及生成结果分类。其 `examples/Advanced Audio API Workflow/` 下三个样例均为 `request`，适合作为拒绝非实时引擎的反例。
- `Audiobook-Studio`：参考 `src/provider/mod.rs`、`src/text_api.rs` 和 `AGENTS.md`。沿用内置引擎转换为统一定义、能力表、独立文本连接和草稿版本管理。
- 文档分工沿用两项目的做法：`README.md` 面向使用者，说明安装、配置和限制；`AGENTS.md` 面向维护者，记录已实现的模块边界、资源所有权和验证方式。两个参考仓库仅供设计查阅，不作为构建或运行依赖。
