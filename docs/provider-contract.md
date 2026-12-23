# 实时 ASR Provider 契约 · v1

一条连接由协议定义 `ProviderSpec`、参数值、音频组合索引和独立凭据组成。复制和导出时仅取协议定义；内置预设、用户编辑、生成草稿和测试都由 [同一个校验器](../src/asr/spec.ts) 和 [执行器](../src/asr/session.ts) 处理。完整字段见 [类型](../src/asr/types.ts) 与 [Schema](../src/asr/schema.ts)。

在「ASR 引擎」或「生成 Provider」的「粘贴 Workflow」输入框粘贴一份定义即可。支持下方示例、包在 `spec`、`workflow` 或 `provider` 字段中的同格式定义，以及带 Markdown 代码围栏的 JSON。带 `status` 的生成结果须为 `ready`。只读取协议定义，不继承外层连接的参数值、凭据或测试记录。校验不调用模型，不自动保存或选用。

## 能否接入

同时满足：同一会话可以持续送音频；完整输入结束前有识别文字；同一会话还能识别下一句。文字可以是增量、累计快照或在持续会话中逐句定稿。断句提交 `commit` 不等于关闭整个输入 `finish`。

以下情况均拒绝：录完上传再转写；客户端分句上传文件；先上传完整内容再用 SSE 读结果；轮询异步任务；只在 WebSocket 收到关流消息后返回全文。`request`、`request_stream`、`async_poll` 等工作流不能直接导入。`stream: true`、建连成功、心跳、进度都不能证明实时识别。

## 示例 A：JSON + Base64

[可复制的完整定义](../src/asr/presets/openai-realtime.json)。对应 [OpenAI 实时转写](https://developers.openai.com/api/docs/guides/realtime-transcription)。模板变量在发送前替换；每包为 480 个单声道样本，共 960 字节，Base64 不含 WAV 头和 Data URI。密钥在设置页另填。

```json
{
  "schemaVersion":1,
  "name":"OpenAI Realtime",
  "mode":"realtime_session",
  "transport":"websocket",
  "endpoint":"wss://api.openai.com/v1/realtime?intent=transcription",
  "auth":{"kind":"openai"},
  "params":[{"id":"model","label":"模型","type":"text","required":true,"default":"gpt-live-transcribe","help":"此预设由客户端提交句尾。服务端断句请改用相应协议定义。"}],
  "audio":[{"codec":"pcm_s16le","sampleRate":24000,"channels":1,"packetMs":20,"container":"raw","tailPolicy":"short"}],
  "init":{"type":"session.update","session":{"type":"transcription","audio":{"input":{"format":{"type":"audio/pcm","rate":"{{audio:rate}}"},"transcription":{"model":"{{param:model}}"},"turn_detection":null}}}},
  "ready":{"path":"type","equals":"session.updated"},
  "turn":"client",
  "commit":{"type":"input_audio_buffer.commit"},
  "frame":{"type":"input_audio_buffer.append","audio":"{{audio:base64}}"},
  "events":[
    {"path":"type","equals":"input_audio_buffer.committed","kind":"start","id":"item_id","previous":"previous_item_id"},
    {"path":"type","equals":"conversation.item.input_audio_transcription.delta","kind":"delta","id":"item_id","text":"delta","eventId":"event_id"},
    {"path":"type","equals":"conversation.item.input_audio_transcription.completed","kind":"final","id":"item_id","text":"transcript","eventId":"event_id"},
    {"path":"type","equals":"conversation.item.input_audio_transcription.failed","kind":"error","code":"error.code"},
    {"path":"type","equals":"error","kind":"error","code":"error.code"}
  ]
}
```

## 示例 B：二进制 PCM

[可复制的完整定义](../src/asr/presets/binary.json)。这是协议教学模板，地址为保留的示例域名。连接后先发 `start`、等 `ready`，持续发送 1,280 字节的 PCM 包，`partial` 按整句覆盖，`final` 锁定该句。省略 `frame` 表示直接发二进制。实际使用需换成厂商的端点和字段。

```json
{
 "schemaVersion":1,"name":"Binary PCM","mode":"realtime_session","transport":"websocket",
 "endpoint":"wss://asr.example.com/realtime","auth":{"kind":"none"},
 "params":[{"id":"model","type":"text","label":"模型","default":"streaming","required":true}],
 "audio":[{"codec":"pcm_s16le","sampleRate":16000,"channels":1,"packetMs":40}],
 "init":{"type":"start","model":"{{param:model}}","sample_rate":"{{audio:rate}}"},
 "ready":{"path":"type","equals":"ready"},"turn":"server","finish":{"type":"finish"},
 "events":[
  {"path":"type","equals":"partial","kind":"replace","id":"sentence_id","text":"text"},
  {"path":"type","equals":"final","kind":"final","id":"sentence_id","text":"text"},
  {"path":"type","equals":"error","kind":"error","code":"code"}
 ]
}
```

## 示例 C：OpenAI Realtime Translate

[可复制的完整定义](../src/asr/presets/openai-realtime-translate.json)。选择目标语言后，扩展把对应代码写入 `session.audio.output.language`，用请求头携带凭据。只取 `session.output_transcript.delta` 的译文，不合并原文。此定义未映射音频时间戳，双页模式沿用自动校准和手动偏移。

```json
{
  "schemaVersion": 1,
  "name": "OpenAI Realtime Translation",
  "mode": "realtime_session",
  "transport": "websocket",
  "endpoint": "wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate",
  "auth": { "kind": "header", "name": "Authorization", "prefix": "Bearer " },
  "params": [
    {
      "id": "target_language",
      "label": "Target language",
      "type": "select",
      "required": true,
      "choices": ["zh", "ja", "en", "ko", "fr", "de", "es", "pt", "it", "ru", "hi", "vi", "id"],
      "help": "Choose Chinese (zh), Japanese (ja), or English (en)."
    }
  ],
  "audio": [{ "codec": "pcm_s16le", "sampleRate": 24000, "channels": 1, "container": "raw" }],
  "init": {
    "type": "session.update",
    "session": {
      "audio": { "output": { "language": "{{param:target_language}}" } }
    }
  },
  "ready": { "path": "type", "equals": "session.updated" },
  "turn": "server",
  "frame": { "type": "session.input_audio_buffer.append", "audio": "{{audio:base64}}" },
  "finish": { "type": "session.close" },
  "events": [
    { "path": "type", "equals": "session.output_transcript.delta", "kind": "delta", "text": "delta" },
    { "path": "type", "equals": "error", "kind": "error", "code": "error.code" },
    { "path": "type", "equals": "session.closed", "kind": "end" }
  ]
}
```

## 示例 D：Qwen 3.8 LiveTranslate Flash Realtime

[可复制的完整定义](../src/asr/presets/qwen-livetranslate.json)。使用北京地域的业务空间 ID 和 API Key。按[客户端事件协议](https://help.aliyun.com/zh/model-studio/live-translator-client-events)，开关控制 `session.audio.input.turn_detection.type`。默认 `server_vad`，关闭时切换为 `speaker_detection` 并省略 `silence_duration_ms`。两种模式均由服务端断句。通过助手消息的 `previous_item_id` 将译文关联到原声时间。

```json
{
  "schemaVersion": 1,
  "name": "Qwen 3.8 LiveTranslate Flash Realtime",
  "mode": "realtime_session",
  "transport": "websocket",
  "endpoint": "wss://{{param:workspaceId}}.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-livetranslate-flash-realtime",
  "auth": {"kind":"header","name":"Authorization","prefix":"Bearer "},
  "params": [
    {"id":"workspaceId","label":"业务空间 ID","type":"text","required":true,"help":"填写阿里云百炼北京地域的业务空间 ID，使用同地域的 API Key。"},
    {"id":"targetLanguage","label":"目标语言","type":"select","required":true,"default":"en","choices":["zh","en","ar","de","fr","es","pt","id","it","ko","ru","th","vi","ja","tr","hi","ms","nl","ur","nb","sv","da","he","fi","pl","is","cs","fil","fa","yue","el","af","ast","be","bg","bn","bs","ca","ceb","et","gl","gu","hr","hu","jv","kk","kn","ky","lv","mk","ml","mr","pa","ro","sk","sl","sw","tg","az","uk"],"help":"选择字幕译文的语言，原声语种自动识别。"},
    {"id":"turnDetection","label":"服务端 VAD","type":"select","required":true,"choices":["server_vad","speaker_detection"],"default":"server_vad","help":"开启时按静音时长断句，关闭时改用说话人检测。"},
    {"id":"silenceDurationMs","label":"VAD 静音时长（毫秒）","type":"integer","required":true,"min":200,"max":2000,"default":1000,"when":{"id":"turnDetection","equals":"server_vad"},"help":"范围 200–2000 毫秒。数值越小，断句越频繁。"}
  ],
  "audio": [{"codec":"pcm_s16le","sampleRate":16000,"channels":1,"container":"raw","packetMs":100,"tailPolicy":"short"}],
  "init": {"type":"session.update","session":{"audio":{"input":{"format":{"type":"pcm","sample_rate":"{{audio:rate}}"},"turn_detection":{"type":"{{param:turnDetection}}","silence_duration_ms":"{{param:silenceDurationMs}}"}}},"input_modalities":["audio"],"output_modalities":["text"],"translation":{"language":"{{param:targetLanguage}}"}}},
  "ready": {"path":"type","equals":"session.updated"},
  "turn": "server",
  "frame": {"type":"input_audio_buffer.append","audio":"{{audio:base64}}"},
  "finish": {"type":"session.finish"},
  "sync": "linked_item",
  "events": [
    {"path":"type","equals":"input_audio_buffer.speech_started","kind":"speech","id":"item_id","startMs":"audio_start_ms","unit":"ms"},
    {"path":"type","equals":"input_audio_buffer.speech_stopped","kind":"speech","id":"item_id","endMs":"audio_end_ms","unit":"ms"},
    {"path":"type","equals":"conversation.item.created","when":{"path":"item.role","equals":"assistant"},"kind":"link","id":"item.id","sourceId":"previous_item_id"},
    {"path":"type","equals":"response.text.delta","kind":"delta","id":"item_id","eventId":"event_id","text":"delta"},
    {"path":"type","equals":"response.text.done","kind":"final","id":"item_id","eventId":"event_id","text":"text"},
    {"path":"type","equals":"error","kind":"error","code":"error.code","text":"error.message"},
    {"path":"type","equals":"session.finished","kind":"end"}
  ]
}
```

## 字段和模板

| 字段 | 约束 |
| --- | --- |
| `schemaVersion`、`mode` | 必须是数字 `1` 和字符串 `realtime_session`。未知版本和额外字段报错，不用旧解释器猜测新语义 |
| `name`、`endpoint`、`transport` | 名称、完整 URL、`websocket` / `webrtc` / `dual`。WS 用 `wss://`，HTTP 通道用 `https://`；本机回环可用明文开发。URL 不接受凭据、片段或常见带密钥查询参数 |
| `auth` | `kind` 及适用时的 `name`、`prefix`。鉴权值在绑定目标后取得，不可用普通参数代替 |
| `params` | 有序参数数组。`id` 在同一协议内唯一，带 `label`、`type`；可设 `required`、`default`、`help`、`min`、`max`、`choices` 和 `when: {id, equals}`。显隐条件只引用已声明的前项 |
| `audio` | 完整合法组合的非空数组。`models` 可把单个组合限制在若干已声明的模型值 |
| `init`、`ready`、`captures` | 连接后可发初始化消息，按 `path` 的值与 `equals` 严格相等判断就绪；未声明 `ready` 时不等应用层确认。`captures` 把命名变量映射到就绪报文内的路径 |
| `frame`、`turn`、`commit`、`finish` | WS 的 `frame` 须含 `{{audio:base64}}`，省略表示二进制。`turn: client` 必须有句尾提交，`server` 不允许重复提交。`finish` 为可选自然收尾消息，用户取消时不发送 |
| `events` | 每条至少有 `path`、`equals`、`kind`。文字事件还要有 `text` 路径。`id`、`previous`、`order`、`revision`、`eventId`、`code` 和下文的对时字段都是报文路径，可用额外的 `when: {path, equals}` 区分相同事件的不同角色 |
| `sync` | 可选。双页字幕同步方式。生成时按下文的优先级写入；旧定义未填写时从映射推导。填写的方式与映射冲突会报错 |
| `heartbeat`、`timeouts` | 前者含 `message` 与 `everyMs`（2,000–600,000），只在协议明确支持时发送。后者可逐项覆盖 `connectMs`、`readyMs`（500–60,000）和 `endMs`（100–30,000） |

参数类型：`text`、`integer`、`number`、`boolean`、`select`、`multi_select`、`json_object`、`json_array`。枚举须有不重复的候选项。未设默认值的布尔开关初始为 `false`。条件按声明顺序判断，父项隐藏时，其下各级依赖项一起隐藏。完整字段引用保留原类型；对象/数组不可拼入字符串。隐藏或未填写的可选参数作为整个 JSON 字段值或数组元素时，省略该字段或元素。`0`、`false` 和显式设为空字符串的文本默认值仍会发送。动态地址参数只允许声明的标量，路径和查询值会进行编码；如需工作空间子域，只能替换主机最前面的单个 DNS 标签。

| 占位符 | 来源和位置 |
| --- | --- |
| `{{param:model}}` | 已声明参数，名称按定义替换 |
| `{{audio:rate}}`、`{{audio:channels}}`、`{{audio:codec}}` | 从选中的音频组合取值，不另设一份采样率 |
| `{{audio:base64}}` | 仅限 `frame` 中的本包原始音频 |
| `{{secret:key}}` | 仅限 `message` 鉴权的 `init` |
| `{{capture:id}}` | 从 `captures.id` 指定的就绪路径取得，不能先用后取 |
| `{{runtime:uuid}}`、`{{runtime:unix_ms}}` | 当前连接 ID 与发送时的 Unix 毫秒时间 |

点分路径按字面读取嵌套字段和数组下标，例如 `result.0.text`。不执行表达式、脚本、正则提取、任意跳转和动态属性名。事件类别：`delta` 追加文字，`replace` 替换当前句，`final` 定稿，`empty` 清除无语音句，`start` 登记顺序，`error` 识别错误，`end` 整体结束，`ignore` 忽略。没有句子 ID 时按定稿顺序分配本地 ID；交错与乱序协议应提供明确 ID 和顺序。

所有 `delta`、`replace` 和 `final` 共用一条字幕流。只映射所需的原文或译文，不要把两者合并。若文档要求订阅或单独开启某种输出，必须在实际请求中启用，单填 `params` 不会发送配置。连续增量没有句子 ID 或定稿事件时可以省略，不应把消息的 `eventId` 用作句子 `id`。

## 双页字幕同步

按文档中所选配置实际返回的事件，从上到下选第一种有依据的方式。可以同时提供其他可靠的时间字段。仅有文字的实时接口也可使用。所有方式都保持输入流开放，不把发送的每包音频和返回的每个词强行配对。

| `sync` | 事件映射 |
| --- | --- |
| `direct_timestamp` | 在 `delta`、`replace`、`final` 上映射原声 `startMs`，或在共享同一个句子 ID 的 `start` 上提供。可加 `endMs`，也可用 `startMs` 加 `durationMs`。 |
| `linked_item` | `speech.id` 标识输入语音，`speech.startMs` 提供起点。字幕的 `id` 标识输出。用字幕或响应开始事件的 `sourceId` 指回输入，或单独声明 `link` 关联两个 ID。 |
| `turn_based` | 只有在文档保证一段输入按顺序触发一次响应时使用。用 `speech` 映射输入起点，下一次响应的 `start` 或首条字幕认领该轮。字幕用稳定响应 ID，无 ID 时需要逐轮 `final`。可用 `empty` 标记取消。多个输入同时待匹配时放弃猜测。 |
| `frame_timeline` | 文字事件的 `frameMs` 表示输入音频流中的位置。每句取首次出现时的位置估算，同帧多次返回文字不去重，也不逐字后移。 |
| `calibrated_offset` | 没有上述信息，按文字到达时的原页播放进度和实测偏移估算。 |

时间路径指向**本次连接上行音频**的相对位置，不能用服务器的绝对时间、目标语音合成进度、消息序号或固定数字代替。每条规则的 `unit` 适用于该条规则的全部时间字段。默认 `ms`，也接受 `s`、`us`、`ticks`（100 ns）和 `samples`（按上行采样率换算，原生 WebRTC 音轨不可用）。值为非负数字；`s` 也接受 `"1.25s"`。无效的时间值不影响文字解析。

例如以下片段把输入语音和译文关联起来。输入的起止也可由两条同 ID 的 `speech` 分开发送。若 `caption` 直接携带 `input.id`，将 `sourceId` 放进那条规则即可省去 `link`。

```jsonc
{
  "sync": "linked_item",
  "events": [
    { "kind": "speech", "path": "type", "equals": "range", "id": "clip", "startMs": "from", "endMs": "to", "unit": "s" },
    { "kind": "link", "path": "type", "equals": "item", "when": { "path": "role", "equals": "output" }, "id": "reply", "sourceId": "input.id" },
    { "kind": "final", "path": "type", "equals": "caption", "id": "reply", "text": "translation" }
  ]
}
```

每条消息只执行一条规则，优先考虑匹配 `when` 的规则。`speech`、`link` 只处理时间和 ID，不把原文加入译文。`previous` 表示前后顺序，不能代替原声引用；`eventId` 仅用来去重。关联消息晚于译文时可以校正尚未显示的定稿，关联冲突则放弃该映射。跳转和重连后不复用旧关联。

没有可用时间的句子单独使用校准偏移。没有终点时按下一条字幕和文字保留时间退场。观看页的手动微调统一移动字幕的出现和退场时间。单页模式仍按实时结果显示。

## 鉴权与通道

- `none` 不需要密钥。`header` 指定认证头，默认 `Authorization` 和 `Bearer `（末尾有空格）。改用其他请求头时，未指定的前缀默认为空。WS 使用限定发起方、完整目标及握手时间窗的临时规则。HTTP 可用 `bearer`。`message` 在初始化消息插入密钥。`subprotocol` 需要一个凭据前缀，`protocols` 可声明其他固定 WS 子协议。
- `openai` 先把实时路径加上 `/client_secrets`，移除查询串并使用对应 HTTP 协议，申请转写会话的短期凭据，再按 [客户端方式](https://github.com/openai/openai-node/blob/main/src/realtime/websocket.ts) 走 WebSocket。服务须实现该凭据接口；不能假定兼容地址均支持。
- `webrtc` 只支持 SDP offer POST / SDP answer、一个可命名的 `channel` 和原生音轨。音频声明为 `[{"codec":"track"}]`，不得再设 `frame`。不支持厂商私有的多轮信令。
- `dual` 在 `endpoint` POST 初始化，`dual.sessionPath` 提取会话 ID。`dual.events` 为同源 GET 事件流，`dual.format` 是 `sse` 或 `ndjson`；`dual.upload` 为独立 POST 字节流。两条路径都含 `{{capture:session}}`。只支持服务器断句；浏览器和上游须支持流式请求，反向代理不得缓冲到请求结束。普通单请求 SSE 不适用。
- 自定义二进制协议头、私有签名算法、额外容器、私有 RPC 等无法由现有适配器表达时，返回缺少能力，不生成替代脚本。

## 编码

`pcm_s16le` 支持 8,000–96,000 Hz 的整数采样率、1 或 2 声道，双声道交错。`g711_ulaw` / `g711_alaw` 限 8 kHz 单声道。`packetMs` 与 `samplesPerPacket` 二选一，默认 20 ms；分数采样边界按累计值向下取整。自然流尾可选 `tailPolicy: short` 或 `pad`。裸 Opus 需要 WebCodecs 编码器实际支持配置，5/10/20/40/60 ms，8/12/16/24/48 kHz，可设 `bitrate`，尾包补零。`container` 仅 `raw`；不能把裸 Opus 当成 Ogg 或 WebM。

## 生成、测试和版本

| 结果 | 处理 |
| --- | --- |
| `ready` + `spec` | 仍须本地复核结构、能力、目标与协议语义。仅保存为草稿 |
| `unsupported` + `non_realtime` | 明确非实时，拒绝生成 |
| `unsupported` + `missing_capability` | 实时但缺少当前适配能力 |
| `needs_more_information` | 缺少持续上行、输入中回文或其他必要证据 |

模型结构或格式错误最多修复一次，取消、拒绝、资料不足不会自动重试。测试使用表单当前快照；从第一包发送到首个非空文字计算首字延迟，WebRTC 从启用音轨开始。展开时序可看通道打开、就绪、首包/首字、定稿、第二句及收尾。仅有无句子 ID 的增量文字时，测试会结合内置样本第二句的起始时间、句末标点或停顿，以及后续新增文字判断能否连续识别。仅关流后出字的配置不允许选用；单句、静音或语种不匹配应核对后再测。

双页自动校准复用这次测试，不要求 Workflow 增加字段。与首包到首字的诊断指标不同，校准按两句各自的开口时间到首个有效文字计时，取平均值补偿无时间戳的字幕，最多补偿一个提前量。即使测试匹配到句子起点或帧时间，仍保留这份校准数据供缺少时间的字幕使用。定稿或增量停止更新的时间用于估计整句就绪时间。若只在结束输入后收到第二句、测试中丢帧或没有足够的有效文字，不更新校准值。

连接版本与协议版本独立。新建/导入草稿的连接修订为 0，保存后递增；已有选用快照在显式重新选用前保持不变。设置 `version: 1` 的缺项按默认值补齐。导入其他协议版本不自动降级，先按本契约显式转换再导入。
