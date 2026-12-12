# MixFrame 调研：Google Gemini API 与 OpenAI 兼容接口

> 核查日期：2026-12-12。优先官方文档；官方页没查到/只有二手转述的，明确标「待实测/未查到」，不编造。
>
> **先说最重要的变化（与早期规划不同）：**
> 1. Gemini API 自 2026-06 起默认接口是 **Interactions API**（`POST /v1beta/interactions`），`generateContent` 仍支持但官方称 legacy。来源：https://ai.google.dev/docs （搜索摘要，2026-08-26 更新）
> 2. **Veo 3.1 Preview 已于 2026-10-22 在 Gemini API 关停**，官方改推 Gemini Omni Flash（`gemini-omni-1.2-flash`）；GA 版 Veo 只在 Gemini Enterprise Agent Platform（原 Vertex AI 路线，需 GCP 项目/OAuth，不是单 API Key）。来源：https://ai.google.dev/gemini-api/docs/video
> 3. **Imagen 已弃用**：模型页标 Deprecated/Shut down；二手镜像的官方 Imagen 页称 2026-08-17 关停、迁移 Nano Banana。来源：https://ai.google.dev/gemini-api/docs/models ；镜像（非官方域名，仅作旁证）：https://github.com/eyre921/ofiicial-developer-docs/blob/HEAD/ai-models/google-gemini/pages/imagen.md
>
> 因此 MixFrame 的 Gemini 适配器建议按 **Interactions API 一把 Key 三环节** 设计：文本 / Nano Banana 生图 / Omni 生视频；Veo/Imagen 旧流程只作历史参考记录在下文，不要作为默认实现。

---

## 一、Google Gemini API

### 1. 文本生成

**鉴权**：请求头 `x-goog-api-key: <API_KEY>`（官方示例统一用此头；Omni 页 REST 示例也出现 `?key=$API_KEY` 查询参数写法，MixFrame 建议用请求头，避免 Key 进 URL 日志）。
来源：https://ai.google.dev/gemini-api/docs/image-generation ；https://ai.google.dev/gemini-api/docs/omni

**路线 A（当前推荐）Interactions API**

```http
POST https://generativelanguage.googleapis.com/v1beta/interactions
x-goog-api-key: <API_KEY>
Content-Type: application/json
Api-Revision: 2026-05-20        # 官方生图 REST 示例带此头；文本是否必需：待实测

{
  "model": "gemini-3.8-flash",
  "input": [
    {"type": "text", "text": "把这段想法扩写成视频提示词：……"}
  ]
}
```

- `input` 可为字符串，也可为内容块数组（`{"type":"text","text":...}`、`{"type":"image","data":"<base64>","mime_type":"image/png"}` 等），生图/生视频页官方示例均如此。来源：https://ai.google.dev/gemini-api/docs/image-generation ；https://ai.google.dev/gemini-api/docs/omni
- 响应：SDK 便捷字段 `interaction.output_text`；原始 REST 为 `steps[]` 数组，找 `type:"model_output"` 的 step，其 `content[]` 里 `type:"text"` 的 `text` 字段（视频页官方给出了同样的 steps 结构，并明确便捷字段是 SDK-only、REST 要走 steps；文本的精确原始结构待实测）。来源：https://ai.google.dev/gemini-api/docs/omni （REST response schema 节）
- 系统指令字段名（`system_instruction`）在二手资料中出现，官方文本页未在本轮核到：**待实测**，实现时先把系统提示拼进 input 文本最稳。

**路线 B（legacy，仍可用）generateContent**

```http
POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
x-goog-api-key: <API_KEY>
Content-Type: application/json

{"contents": [{"parts": [{"text": "Explain how AI works in a few words"}]}]}
```

- 流式版：同路径把方法换成 `streamGenerateContent`（SSE）。
- 响应文本位置：`candidates[0].content.parts[].text`（官方音频页示例用 `jq ".candidates[].content.parts[].text"`）。
- 参考图输入：`parts` 里加 `{"inline_data": {"mime_type": "...", "data": "<base64>"}}` 或 `file_data`（字段大小写在不同版本示例中有 `inlineData/fileData` 驼峰写法，**待实测**以当前 API 为准）。
来源：https://ai.google.dev/gemini-api/docs/generate-content/audio ；官方 API 参考摘要（discuss.ai.google.dev 转载）

**推荐模型名（2026-12-12 官方定价/模型页）**

| 用途 | 模型 ID | 说明 |
|---|---|---|
| 文本主力 | `gemini-3.8-flash` | 官方称最强 Flash；免费层可用 |
| 文本省钱 | `gemini-3.1-flash-lite` | 高吞吐、低价；免费层可用 |
| 文本旗舰 | `gemini-4-carbon` / `gemini-4-neon` | 无免费层，价格高，写提示词没必要默认 |

来源：https://ai.google.dev/gemini-api/docs/pricing ；https://ai.google.dev/gemini-api/docs/models

> 注意：模型名迭代极快（2.5→3.8→4 一年内），MixFrame 应允许用户手填模型名，内置名单只作默认。

### 2. 图片生成（预览图）

**当前路线：Nano Banana 系列 + Interactions API**

模型（官方生图页，2026-12-12）：
- `gemini-nano-banana-3`（最新，1K/2K/4K/8K）
- `gemini-nano-banana-2.1`（1K/2K/4K）
- `gemini-3.1-flash-lite-image`（最快最便宜）
- `gemini-3.1-flash-image`（上一代主力）
- `gemini-3-pro-image`（Pro）
- `gemini-2.5-flash-image`（legacy，官方建议迁移）

来源：https://ai.google.dev/gemini-api/docs/image-generation

```http
POST https://generativelanguage.googleapis.com/v1beta/interactions
x-goog-api-key: <API_KEY>
Content-Type: application/json
Api-Revision: 2026-05-20

{
  "model": "gemini-nano-banana-3",
  "input": "Create a picture of ...",
  "response_format": {"type": "image", "aspect_ratio": "16:9", "image_size": "2K"}
}
```

- 画幅/尺寸：`response_format.aspect_ratio` + `response_format.image_size`（`"1K"/"2K"/"4K"`，Nano Banana 3 另有 `"8K"`）。不设时默认 1:1（有输入图时跟随输入图尺寸）。
- Nano Banana 3 支持画幅（官方表）：1:1、1:4、1:8、2:3、3:2、3:4、4:1、4:3、4:5、5:4、8:1、9:16、16:9、21:9；如 16:9@1K=1344x756、@2K=2720x1530。其他型号画幅集略有差异，实现时按型号声明、超集报错要友好提示。
- 参考图：`input` 数组里混排 text 块与 image 块（`{"type":"image","data":"<base64>","mime_type":"image/png"}`），官方图生图示例即如此。
- 响应图片位置：SDK `interaction.output_image.data` 为 **base64**（官方示例 `base64.b64decode(interaction.output_image.data)`）；原始 REST 应在 `steps[]` 的 model_output content 里（`type:"image"`，含 `data`/`mime_type`），**精确字段待实测**。不是 URL。
- 所有生成图带 SynthID 水印（官方明示）。

来源：https://ai.google.dev/gemini-api/docs/image-generation （含 Aspect ratios and image size 节）

**旧路线 Imagen（已弃用/关停，仅历史参考）**

- 端点：`POST https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict`
- 请求体为 `instances:[{"prompt":...}]` + `parameters:{sampleCount(1-4), aspectRatio, imageSize("1K"/"2K"), personGeneration...}`；响应为 base64 图片数据（具体字段名如 `predictions[].bytesBase64Encoded` 本轮未在官方页核到：**待实测/未查到**）。
- 结论：不要新接 Imagen。

来源：二手镜像官方页（见文首）及 https://ai.google.dev/gemini-api/docs/models 的 Deprecated 标注。

### 3. 视频生成

**当前路线：Gemini Omni Flash + Interactions API（同步返回，非轮询）**

- 模型：`gemini-omni-1.2-flash`（`gemini-omni-1.1-flash` 已弃用，请求会自动路由到 1.2 并按 1.2 计价）。
- 端点：`POST https://generativelanguage.googleapis.com/v1beta/interactions`，鉴权同上（官方示例有用 `?key=` 的，仍建议请求头）。
- 时长：`response_format: {"type":"video","duration":"15s"}`，可选 **任意整秒 3s–15s**，默认 10s；设了 duration 以它为准、压过提示词里写的时长；>15s 返回 invalid argument 错误。首尾帧插值/单轮延长为 3–10s。
- 画幅：`response_format.aspect_ratio` 仅 `"16:9"`（默认）/ `"9:16"`。
- 参考图：支持。`input` 数组混排 image 块（base64+mime_type）与 text 块；最多 **6 张参考图**（所有时长）；另有参考视频（3–10s 最多 3 段、11–15s 最多 1 段，各 ≤3s）。
- 响应：SDK `interaction.output_video.data` 为 base64 MP4；原始 REST 在 `steps[]` 中 `type:"model_output"` → `content[]` 里 `{"type":"video","mime_type":"video/mp4","data":"<base64>"}`，顶层含 `id`、`status:"completed"`、`model`、`object:"interaction"`。即**一次请求直接拿视频数据，没有 operation 轮询、没有下载 URL**（大文件 base64 膨胀约 1/3，客户端要流式落盘/注意内存，待实测超时上限）。
- 带原生音频；付费层才可用（定价页：Free Tier Not available）。

来源：https://ai.google.dev/gemini-api/docs/omni ；https://ai.google.dev/gemini-api/docs/video ；https://ai.google.dev/gemini-api/docs/pricing

**旧路线 Veo（Gemini API 已关停，仅历史参考；GA 在 Agent Platform）**

- 模型（已关停）：`veo-3.1-generate-preview`、`veo-3.1-fast-generate-preview`、`veo-3.1-lite-generate-preview`，2026-10-22 关停。
- 异步流程（历史）：`POST /v1beta/models/{model}:predictLongRunning`（头 `x-goog-api-key`）→ 返回 operation（`name` 字段）→ `GET /v1beta/{operation_name}` 轮询至 `done:true` → 取 `response.generateVideoResponse.generatedSamples[0].video.uri` → 带 `x-goog-api-key` 头 GET 该 URI（跟随重定向）下载 MP4。
- 请求体（历史）：`instances:[{"prompt":..., "image":{...}, "lastFrame":{...}}]` + `parameters:{"aspectRatio":"16:9"|"9:16", "durationSeconds":4|6|8, "resolution":"720p"|"1080p"|"4k", "referenceImages":[...最多3张], "negativePrompt":..., "personGeneration":...}`。`durationSeconds` 类型二手资料有数字/字符串两种说法：**待实测**（反正已关停）。
- 参考图（历史）：支持首帧图、首尾帧、最多 3 张 referenceImages。
- 若 MixFrame 未来要接 GA Veo：走 Google Cloud Agent Platform，端点形如 `https://us-central1-aiplatform.googleapis.com/v1/projects/{PROJECT}/locations/us-central1/publishers/google/models/{model}:predictLongRunning`，OAuth 鉴权、需 GCP 项目——与 BYOK 单 Key 模式不合，单独评估。

来源：https://ai.google.dev/gemini-api/docs/video （关停与迁移）；历史字段来自官方论坛示例与二手整理：https://discuss.ai.google.dev/t/veo-image-to-video-rest-api-is-not-provided-in-doc/116447/4

### 4. 价格口径、创建 Key、常见错误

**价格口径**（官方定价页，2026-12-12；均为 Paid Tier Standard、USD/1M tokens，免费层多为免费或不可用）：

| 模型 | 输入 | 输出 | 备注 |
|---|---|---|---|
| `gemini-3.8-flash` | $0.75（至 2026-12-31；2027-01-01 起 $1.50） | $3.75（含 thinking；2027 起 $7.50） | 免费层免费 |
| `gemini-3.1-flash-lite` | $0.25 | $1.50 | 免费层免费 |
| `gemini-nano-banana-3` | $1.50 | 文本 $7.50 / 图片 $30.00 | 折合 1K 图 $0.0336、2K $0.0504、4K $0.113、8K $0.3402；无免费层 |
| `gemini-3.1-flash-lite-image` | $0.25 | 文本 $1.50 / 图片 $30.00 | 1K 图 $0.0336；无免费层 |
| `gemini-omni-1.2-flash` | $1.50 | 文本 $9.00 / 视频 $12.00 | 720p 约 $0.07/秒（10s≈$0.70、15s≈$1.04）；360p $0.023/s、1080p $0.104/s、4K $0.209/s；无免费层 |

来源：https://ai.google.dev/gemini-api/docs/pricing

> 费用预估实现提示：文本按 token、图片按张（尺寸档）、视频按秒（分辨率档）三套口径；官方价会变，软件内价格表要可更新并标注「预估，以平台账单为准」。

**创建 API Key（已核实）**：https://aistudio.google.com/api-keys
（官方定价页「Upgrade to Paid」按钮即指向此 URL；AI Studio 首页 https://aistudio.google.com 亦可进入。）
来源：https://ai.google.dev/gemini-api/docs/pricing

**常见错误**（MixFrame 报错文案应中文映射）：
- `400 INVALID_ARGUMENT`：参数不合法，如 Omni duration >15s、画幅/尺寸组合不支持。来源：https://ai.google.dev/gemini-api/docs/omni
- `401`：Key 无效；新版 `AQ.` 前缀授权 Key 必须放 `x-goog-api-key` 头，若同时带 `Authorization: Bearer` 会报 `API_KEY_SERVICE_BLOCKED` / `ACCESS_TOKEN_TYPE_UNSUPPORTED`。来源：https://discuss.ai.google.dev/t/gemini-api-returns-401-access-token-type-unsupported-for-aq-format-ai-studio-keys/199804
- `404 NOT_FOUND`：模型名不存在/已关停（如 Veo preview、旧 Imagen），或 API 版本不对（部分模型只在 v1beta，SDK 默认 v1 会 404）。来源：https://ai.google.dev/gemini-api/docs/video
- `429 RESOURCE_EXHAUSTED`：配额/速率（RPM/TPM/RPD 按模型分开）、预付费余额耗尽（"prepayment credits are depleted"）、消费上限。来源：https://discuss.ai.google.dev/t/handling-429-503-errors-from-the-gemini-api/124640
- `503`：服务过载，与配额无关，退避重试。来源：同上。

---

## 二、OpenAI 兼容接口

### 5. Chat Completions 通用格式

```http
POST https://api.openai.com/v1/chat/completions
Authorization: Bearer <API_KEY>
Content-Type: application/json

{
  "model": "gpt-6.3-astra",
  "messages": [
    {"role": "developer", "content": "You are a helpful assistant."},
    {"role": "user", "content": "Hello!"}
  ],
  "stream": false
}
```

- 兼容厂商的通用规律：把 base URL 换成厂商的（注意有的带 `/v1`、有的不带，见下），路径拼 `/chat/completions`，鉴权一律 `Authorization: Bearer <Key>`。
- 常用可选参数：`temperature`（0–2，默认 1）、`max_completion_tokens`（`max_tokens` 已弃用）、`stream`、`response_format`（`json_object`/`json_schema`）、`tools`/`tool_choice`、`reasoning_effort`（推理模型）。各厂商支持子集不同，MixFrame 只发最小集（model/messages/stream/temperature 可选），其余透传高级选项。
- 非流式响应：`choices[0].message.content` 为回复文本，`choices[0].finish_reason`，`usage:{prompt_tokens, completion_tokens, total_tokens, ...}`，顶层 `id/object:"chat.completion"/created/model`。
- 流式：`"stream": true` 返回一串 chat completion chunk 对象（SSE）；`stream_options.include_usage=true` 时在 `data: [DONE]` 前多一个带 usage、choices 为空数组的 chunk。chunk 内增量字段（`choices[].delta.content`）本轮未在官方页逐字核到：**待实测**（但为业界通用形状）。
- OpenAI 官方新项目推荐 Responses API，但 Chat Completions 仍是兼容生态的事实标准，MixFrame 文本环节用它即可。

来源：https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create

### 6. DeepSeek 官方 API（兼容示例）

- **base_url（OpenAI 格式）**：`https://api.deepseek.com`（注意**不带 /v1**；完整端点 `POST https://api.deepseek.com/chat/completions`）。另有 Anthropic 格式 base_url `https://api.deepseek.com/anthropic`。
- **模型名（当前）**：`deepseek-flash`（现由 DeepSeek-V4.1-Flash-1017 服务）、`deepseek-v4-pro`。旧名 `deepseek-chat`/`deepseek-reasoner` 已于 2026-07-24 退役，`deepseek-v4-flash` 等旧名仍被接受但转到 Flash 计价——新代码不要再用旧名。
- 请求示例含 DeepSeek 特有字段 `"thinking":{"type":"enabled"}`、`"reasoning_effort":"high"`、`"stream":false`；兼容实现可不发 thinking 相关字段（默认行为待实测）。
- **创建 Key 页面**：https://platform.deepseek.com/api_keys （官方文档「apply for an API key」链接目的地；本轮抓取该页返回 403，未能打开核对页面内容，但链接本身来自官方文档。）
- **价格口径**：按 token、预付费、分高峰/低谷（低谷半价；高峰为周一至周五 UTC 01:00–04:00、06:00–10:00，中国法定节假日除外）。下表为二手来源转述的官方定价页数字（2026-11/12 多家一致），**官方定价页本轮未直接打开，待官方页复核**：

| 每 1M tokens | deepseek-flash 高峰/低谷 | deepseek-v4-pro 高峰/低谷 |
|---|---|---|
| 输入（缓存命中） | $0.006 / $0.003 | $0.044 / $0.022 |
| 输入（缓存未命中） | $0.30 / $0.15 | $1.32 / $0.66 |
| 输出 | $1.20 / $0.60 | $3.96 / $1.98 |

来源：https://api-docs.deepseek.com/ （base_url/模型/示例）；价格转述：https://dev.to/tokenlean/deepseek-now-charges-half-price-off-peak-a-25-line-gate-for-your-batch-jobs-1kc3 等（待官方复核）

### 7. Kimi（月之暗面 Moonshot）

- **中国区 base_url**：`https://api.moonshot.cn/v1`（带 /v1；完整端点 `POST https://api.moonshot.cn/v1/chat/completions`，OpenAI 兼容，Bearer 鉴权）。
- **模型名（官方页核实）**：`kimi-k3`（1M 上下文、原生视觉；`reasoning_effort` 顶层字段 low/high/max，默认 max）。`kimi-k3.1-pro` 等其他型号仅见二手转述：**待官方模型列表复核**。旧 `moonshot-v1-*`、`kimi-k2.*` 系列据二手资料已/将下线，不要作为默认。
- **创建 Key 页面（官方页内明示）**：https://platform.kimi.com/console/api-keys （中国区；注意官方文档站已迁至 platform.kimi.com，旧 platform.moonshot.cn 为历史域名；中国区/国际站/Coding Plan 的 Key 不可混用，国际站 base_url 据二手为 `https://api.moonshot.ai/v1`，待官方复核）。
- 价格：本轮未查到官方数字：**未查到**，接入时以官方定价页为准。

来源：https://platform.kimi.com/docs/guide/use-kimi-in-hermes-agent

---

## 三、对 MixFrame 适配器的直接结论

1. **Gemini 一把 Key 三环节成立**，且三环节统一走 `POST /v1beta/interactions` + `x-goog-api-key`，只是 model 与 response_format 不同；响应统一解析 `steps[]`。这是比旧规划（generateContent + predict + predictLongRunning 三套）更简单的实现。
2. **时长声明**：Omni 视频 3–15s 任意整秒（默认 10s）→ 适配器声明为「范围型」；画幅仅 16:9/9:16。图片画幅集宽、尺寸 1K–8K（按型号）。
3. **同步长请求**：Omni/Nano Banana 都是单请求等结果（视频可能数分钟、响应 base64 很大），客户端要设足够超时、可取消、流式落盘；没有 operation 可恢复，断线即失败——任务状态机要按此设计（与火山/可灵的异步轮询型不同）。
4. **OpenAI 兼容文本适配器**：base_url 必须逐厂商配置（DeepSeek 不带 /v1、Kimi 带 /v1），路径统一拼 `/chat/completions`；只发最小参数集。
5. **模型名与价格都易变**：内置默认 + 允许手填 + 价格表标注日期与「预估」。
6. **待实测清单**（拿到 Key 后逐项验证）：Interactions 文本/图片原始 REST 的 steps 精确结构；`Api-Revision` 头是否必需；`system_instruction` 字段；Omni 长视频超时与响应体积；DeepSeek 不发 thinking 字段的默认行为；Kimi 当前完整模型列表与价格；DeepSeek 官方定价页复核。
