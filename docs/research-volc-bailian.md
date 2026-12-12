# MixFrame 调研：火山方舟（字节跳动）与阿里百炼（阿里云）官方 API

> 调研日期：2026-12-12。只查官方域名文档（ark.volcengine.com / api.volcengine.com / docs.volcengine.com、help.aliyun.com / alibabacloud.com）；非官方来源单独标注。价格、模型 ID 变化快，接入前须在控制台复核。未实测字段标「待实测」，没查到的标「未查到」，不编造。
>
> 重要提醒：两家当前文档已迭代到 Seedream-5.5 / Seedance-2.5、Qwen-Image-3.0 / 万相3.0 一代（文档更新时间多在 2026 年内）。MixFrame 的模型声明应做成可配置，不要把 model id 写死。

---

## 一、火山方舟（Volcengine Ark / 豆包 Doubao）

通用：Base URL `https://ark.cn-beijing.volces.com/api/v3`（华北-北京）；鉴权统一 `Authorization: Bearer <ARK_API_KEY>` + `Content-Type: application/json`。模型需先在控制台「开通管理」开通后才能调用（可传 Model ID，也可传推理接入点 Endpoint ID `ep-...`）。
来源：https://ark.volcengine.com/region:cn-beijing/docs/image-generation-api 、https://ark.volcengine.com/region:cn-beijing/docs/create-video-generation-task-api

### 1. 文本对话

- 端点：`POST https://ark.cn-beijing.volces.com/api/v3/chat/completions`（OpenAI 兼容 Chat API；另有 Responses API `POST /api/v3/responses`、Messages API，MixFrame 用 Chat 即可）
  来源：https://api.volcengine.com/api-docs/view?action=ChatCompletions&serviceCode=ark&version=2024-01-01 ；https://ark.volcengine.com/region:cn-beijing/docs/streaming-output
- 鉴权：`Authorization: Bearer $ARK_API_KEY`
- 请求 JSON（核心字段）：
  ```json
  {
    "model": "doubao-seed-2-1-pro-260915",
    "messages": [{"role": "system", "content": "..."}, {"role": "user", "content": "..."}],
    "stream": false,
    "temperature": 1, "top_p": 0.95, "max_tokens": 4096
  }
  ```
  `model` 必选（Model ID 或 Endpoint ID，如 `ep-2024**-**`）；`messages` 必选；`stream` 可选，流式时 SSE 按 `choices[].delta.content` 聚合、以 `finish_reason` 判终态。深度思考相关字段（`thinking` 等）因模型而异，待实测。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/streaming-output ；https://api.volcengine.com/api-docs/view?action=ChatCompletions&serviceCode=ark&version=2024-01-01
- 响应 JSON（非流式，OpenAI 形）：`choices[0].message.content` 为正文；`object` 固定 `chat.completion`（流式 `chat.completion.chunk`）；含 `usage`（token 用量，字段细节待实测）、`model`（注意 1.5 代返回名形如 `doubao-1-5-pro-32k-250115`）。思维链在 `choices[].message.reasoning_content`（部分模型）。
  来源：https://api.volcengine.com/api-docs/view?action=ChatCompletions&serviceCode=ark&version=2024-01-01 ；https://ark.volcengine.com/region:cn-beijing/docs/agent-model-invocation-practice
- 推荐模型 ID 示例（官方文档示例出现过）：`doubao-seed-2-1-pro-260915`、`doubao-seed-2-1-pro-260628`、`doubao-seed-2-1-turbo-260628`、`doubao-seed-2-1-lite-260915`、`doubao-seed-2-0-pro-260215`、`doubao-seed-2-0-lite-260428`、`doubao-seed-evolving`；旧例 `doubao-1.5-pro-32k-250115`。写提示词场景建议 lite/turbo 档（便宜），具体以控制台模型列表为准。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/streaming-output ；https://ark.volcengine.com/region:cn-beijing/docs/agent-model-invocation-practice

### 2. 图片生成（Seedream）

- 端点：`POST https://ark.cn-beijing.volces.com/api/v3/images/generations`（同步返回，非异步任务）
  来源：https://ark.volcengine.com/region:cn-beijing/docs/image-generation-api
- 鉴权：`Authorization: Bearer $ARK_API_KEY`
- 请求字段：
  - `model`（必选）：Model ID，见下。
  - `prompt`（图片生成场景必选）：提示词；画幅靠在 prompt 里用自然语言描述宽高比（配合 `size` 档位），或直接给像素尺寸。
  - `image`（可选，参考图/图生图）：`string | string[]`，公网 URL 或 Base64（`data:image/<格式>;base64,...`）。Seedream-5.5/5.0-pro/5.0-flash 最多 10 张，Seedream-4.0 最多 14 张；单图 ≤30MB、宽高比 [1/16,16]。
  - `size`（可选）：两种方式不可混用——①分辨率档位：5.5/5.0 为 `1K`/`1.5K`/`2K`（默认 `2K`），4.0 为 `1K`/`2K`/`4K`；②宽高像素 `宽x高`（如 `2048x2048`，总像素范围因模型而异，5.0 约 [1280x720, 2048x2048x1.1025]，4.0 约 [1280x720, 4096x4096]，宽高比 [1/16,16]）。MixFrame 画幅映射建议直接用像素式（如 16:9 → `2816x1584`@2K / `1424x800`@1K，官方映射表见来源页）。
  - 张数：**没有 `n` 参数**。5.5/5.0 只生成单图；多张预览图需并发多次请求，或用 Seedream-4.0 组图：`sequential_image_generation: "auto"` + `sequential_image_generation_options.max_images`（默认 15，范围 [1,15]，仅 4.0）。
  - 其他：`response_format`: `url`（默认，链接 24 小时有效）/`b64_json`；`watermark` 布尔（默认 `true`，右下角「AI 生成」）；`stream` 仅 4.0；`output_format`: `png`/`jpeg`（5.x）。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/image-generation-api
- 响应：`{created, model, data: [{url | b64_json, size, output_format, ...}]}`，图片 URL 在 `data[].url`，24 小时失效，须及时下载转存。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/image-generation-api
- 模型 ID（官方教程表）：`doubao-seedream-5-5-261028`（Seedream-5.5）、`doubao-seedream-5-0-pro-260628`、`doubao-seedream-5-0-flash-260915`、`doubao-seedream-4-0-260415`（亦支持 `doubao-seedream-4-0-20260415`）。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/image-generation-tutorial

### 3. 视频生成（Seedance，异步任务）

- 创建任务：`POST https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks`
- 查询任务：`GET https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/{id}`（轮询；也支持 `callback_url` Webhook，回调体与查询返回一致）
  来源：https://ark.volcengine.com/region:cn-beijing/docs/create-video-generation-task-api ；https://ark.volcengine.com/region:cn-beijing/docs/video-generation-tutorial
- 鉴权：同上 Bearer。
- 开通门槛（重要，写进用户引导）：Seedance-2.5/2.0 系列开通前须满足任一：账户余额 > 200 元 / 购买 200 元档以上节省计划 / 已购对应资源包且有余量。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/create-video-generation-task-api
- 请求 JSON：
  ```json
  {
    "model": "doubao-seedance-2-0-260128",
    "content": [{"type": "text", "text": "提示词"}],
    "resolution": "720p",
    "ratio": "16:9",
    "duration": 5,
    "generate_audio": true,
    "watermark": false
  }
  ```
  - `content`（必选数组）：元素类型 `text`（`{type:"text", text}`）、`image_url`（`{type:"image_url", image_url:{url}, role}`）、`video_url`（role=`reference_video`）、`audio_url`（role=`reference_audio`）。
  - 参考图/图生视频传法：`image_url.url` 可为公网 URL、Base64（`data:image/png;base64,...`）或素材 ID（`asset://<ASSET_ID>`）；`role` 取值：`first_frame`（首帧，1 张，可不填）、`last_frame`（尾帧，与首帧配对必填）、`reference_image`（参考图，每张必填）。参考图上限：2.5 共 30 张 / 2.5-flash 10 张 / 2.0 系列 9 张；另可带参考视频、参考音频（2.0 系列音频不可单独传）。
  - `duration`（整数秒）：Seedance-2.5 系列 [4,30]（默认 -1 智能选时长）；Seedance-2.0 系列 [4,15] 或 -1。**注意下限 4 秒**，MixFrame 时长档位声明按此。
  - `resolution`：`480p`/`720p`/`1080p`/`4k`（默认 `720p`）；2.5-flash、2.0-fast、2.0-mini 仅 `480p`/`720p`。
  - `ratio`：`16:9`/`4:3`/`1:1`/`3:4`/`9:16`/`21:9`/`adaptive`（默认 adaptive）。注意 2.5 首帧/首尾帧、视频编辑/延长任务只支持 `adaptive`。
  - 其他：`generate_audio` 默认 true；`watermark` 默认 false；`return_last_frame`；`execution_expires_after` 任务超时秒数（默认 172800=48h，范围 [3600,259200]）。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/create-video-generation-task-api
- 异步流程：创建返回 `{id: "<TASK_ID>"}`（任务 ID 有效期 7 天）→ 轮询查询，顶层 `status` ∈ `queued`/`running`/`succeeded`/`failed`/`cancelled`/`expired` → `succeeded` 后取 `content.video_url` 下载 MP4（URL 有效期 24 小时，待实测复核）；失败读 `error.code`/`error.message`；响应另含 `model`、`duration`、`resolution`、`ratio`、`usage`（含 completion_tokens 计费依据）。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/video-generation-tutorial ；https://api.volcengine.com/api-docs/view?action=GetContentsGenerationsTask&version=2024-01-01&serviceCode=ark
- 模型 ID：`doubao-seedance-2-5-260628`、`doubao-seedance-2-5-flash-261115`、`doubao-seedance-2-0-260128`、`doubao-seedance-2-0-fast-260128`、`doubao-seedance-2-0-mini-260615`。
  来源：https://ark.volcengine.com/region:cn-beijing/docs/video-generation-tutorial

### 4. 价格口径（官方价目页，更新时间 2026-12-11；原价，活动/资源包另算）

来源：https://ark.volcengine.com/region:cn-beijing/docs/model-pricing

- 文本（元/百万 token，输入/输出，在线推理常规）：Doubao-Seed-2.1-lite 0.80/2.70；2.1-turbo 3.00/15.00；2.1-pro 6.00/30.00；2.0-lite（≤32K 输入）0.60/3.60；2.0-mini（≤32K）0.20/2.00；2.0-pro（≤32K）3.20/16.00。部分模型按输入长度分段计价，另有缓存命中价。
- 图片（元/张，输入图/输出图）：Seedream-5.5 输入 0.05、输出按像素档 0.13/0.23/0.52；5.0-pro 输入首张免费第 2 张起 0.02、输出单图 0.30（≤2.61M 像素）/0.60；5.0-flash 输入免费、输出 0.12；4.0 输入免费、输出 0.20。
- 视频（**按 token 计费，不是按秒**）：单价元/百万 token，按分辨率与输入是否含视频区分，如 Seedance-2.0 480p/720p：不含视频输入 46、含视频输入 28；2.0-mini 23/14；2.5 70/42（480p/720p）。token 用量估算公式：`(输入视频时长+输出视频时长) × 宽 × 高 × 帧率/1024`，以返回 `usage.completion_tokens` 为准。官方折合示例（16:9、5 秒、无视频输入）：2.0 720p 约 4.97 元/个（0.99 元/秒）、480p 0.46 元/秒；2.0-mini 720p 0.50 元/秒；2.5 720p 1.51 元/秒、1080p 3.74 元/秒。仅成功生成计费，审核失败不收费。MixFrame 预估应实现 token 公式，不要写死秒价。

### 5. 用户引导链接（已核实官方 URL）

- 开通模型（开通管理）：https://ark.volcengine.com/region:cn-beijing/openManagement （官方文档「开通模型服务」链接实际跳转核实；带查询参数的完整跳转为 `.../openManagement?LLM=%7B%7D&OpenTokenDrawer=false`）
- 创建 API Key（API Key 管理）：https://ark.volcengine.com/region:cn-beijing/apiKey （官方图片生成文档链接实际跳转核实）
- 获取 API Key 说明文档：https://docs.volcengine.com/docs/ark/api-key?lang=zh （控制台左下角切项目 → API Key 管理 → 创建；一个主账号最多 50 个 Key；Key 只访问所属项目资源）
- 模型价格页：https://ark.volcengine.com/region:cn-beijing/docs/model-pricing

### 6. 常见错误码

官方接口文档页内确认的：内容审核类 `SensitiveContentDetected.SevereViolation`（400，输入文本严重违规）、`InputTextSensitiveContentDetected`（400）、`OutputVideoSensitiveContentDetected`（400）；参数类 `InvalidParameter.TaskTypeConstraint`（视频任务类型约束）。
来源：https://api.volcengine.com/api-docs/view?action=ChatCompletions&serviceCode=ark&version=2024-01-01 ；https://api.volcengine.com/api-docs/view?action=GetContentsGenerationsTask&version=2024-01-01&serviceCode=ark ；https://ark.volcengine.com/region:cn-beijing/docs/create-video-generation-task-api

以下公共错误码本次未在官方页面直接核实到，来自非官方镜像（doubao.apifox.cn 公共错误码页），**待实测**，适配器可先按此映射、实测后修正：
- 401 `AuthenticationError`：API Key 缺失/无效
- 403 `AccountOverdueError`：账号欠费；403 `AccessDenied`：无资源权限（模型未开通等场景待实测区分）
- 404 `InvalidEndpoint.NotFound`：接入点不存在
- 429 `RateLimitExceeded.EndpointRPMExceeded` / `.EndpointTPMExceeded`、`ModelAccountRpmRateLimitExceeded`、`QuotaExceeded`（免费额度耗尽）、`ServerOverloaded`
- 400 `MissingParameter` / `InvalidParameter`
- 错误体结构（待实测）：`{error: {code, message, type, param?}}` 一类 OpenAI 形。

---

## 二、阿里百炼（Alibaba Cloud Model Studio / DashScope，通义千问 Qwen + 万相 Wan）

通用：**地域强绑定**——模型、Endpoint URL、API Key 必须同地域，跨地域必失败。北京地域现推荐业务空间专属域名 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com`（`{WorkspaceId}` 在控制台「业务空间详情」查看）；旧域名 `https://dashscope.aliyuncs.com` 仍可用。鉴权统一 `Authorization: Bearer <DASHSCOPE_API_KEY>`（Key 以 `sk-` 开头；Token Plan/Coding Plan 是 `sk-sp-`/`sk-ws-` 专属 Key + 专属地址，MixFrame 只引导按量付费 `sk-`）。
来源：https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference ；https://help.aliyun.com/zh/model-studio/get-api-key ；https://help.aliyun.com/zh/model-studio/error-code

对 MixFrame 的关键影响：用户除 API Key 外还可能需要填 WorkspaceId（用专属域名时）。若用旧域名 `dashscope.aliyuncs.com` 可免 WorkspaceId（文档称现有域名仍可正常使用）——**待实测**旧域名对 qwen-image-3.0/wan3.0 新模型是否全支持，适配器设计建议：Key + 可选 WorkspaceId 两个字段，默认旧域名。

### 1. 文本对话（OpenAI 兼容）

- 端点：`POST https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions`；北京旧域名 Base URL `https://dashscope.aliyuncs.com/compatible-mode/v1`（即 `POST https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`）。
  来源：https://help.aliyun.com/zh/model-studio/get-api-key （Base URL 总览）；https://www.alibabacloud.com/help/zh/model-studio/stream
- 鉴权：`Authorization: Bearer $DASHSCOPE_API_KEY`
- 请求 JSON：OpenAI 形 `{model, messages:[{role, content}], stream, temperature, ...}`；思考模式开关 `enable_thinking`（扩展字段，SDK 用 `extra_body`，HTTP 平铺顶层；部分混合思考模型默认开思考，写提示词场景建议显式 `enable_thinking: false` 省钱，待实测各模型默认值）。流式 `stream: true`，正文在 `choices[0].delta.content`，以 `data: [DONE]` 结束；要用量须 `stream_options: {include_usage: true}`。
- 响应：非流式正文 `choices[0].message.content`；`usage.prompt_tokens` / `completion_tokens`。
  来源：https://www.alibabacloud.com/help/zh/model-studio/stream
- 推荐模型 ID：`qwen-plus`（当前等同 qwen-plus-2025-12-01，性价比主力）、`qwen3.7-plus`、`qwen3.5-plus`、`qwen-max`、`qwen3.8-max`/`qwen4-max`（旗舰，贵）、`qwen-flash`（低价档，价格待查）。生产建议锁带日期快照版防漂移。
  来源：https://help.aliyun.com/zh/model-studio/model-pricing

### 2. 图片生成（千问图像 Qwen-Image；另有万相文生图 wanx/wan2.x 系列）

推荐走 OpenAI 兼容同步接口（与火山同形，适配器可共用大半逻辑）：

- 端点：`POST https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/images/generations`（同步、非流式；图生图也走此端点扩展字段 `image`，不用 `/images/edits`）
  来源：https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference
- 鉴权：Bearer 同上。
- 请求字段（平铺顶层，无 input/parameters 嵌套）：
  - `model`（必选）：`qwen-image-3.0-pro` / `qwen-image-3.0` / `qwen-image-2.1-pro` / `qwen-image-2.1-turbo`
  - `prompt`（必选）：正向提示词，推荐 ≤4500 token
  - `image`（可选，参考图）：`string | string[]`，公网 URL 或 Base64（`data:{MIME};base64,...`）；不传=文生图，传=图生图/编辑；2.1 系列 1-10 张，3.0 系列 1-3 张；单图 ≤10MB
  - `n`（可选）：输出张数 1-6，默认 1（整数，传字符串报错）——**与火山不同，这里原生支持多张**
  - `size`（可选）：`宽x高`（字母 x，如 `1024x1024`）或 `auto`；总像素 512x512 至 2048x2048，宽高比 1:8 至 8:1；不传模型自动推荐。画幅映射示例：16:9 可用 `2688*1536` 一类（注：该例出自 DashScope 协议页、用星号；OpenAI 兼容须改字母 x，且像素上限以本页 2048x2048 为准，待实测）
  - `response_format`：`url`（默认）/`b64_json`；`negative_prompt`（仅 3.0 系列）；`prompt_extend` 默认 true（提示词智能改写，MixFrame 场景建议关掉以免改掉用户提示词，待实测效果）；`watermark` 默认 false；`seed`
- 响应：`{created, data: [{url | b64_json}], usage: {...图片计量...}}`，图片 URL 在 `data[].url`，有效期 24 小时；失败返回 `{error: {message, type, param, code}}`；`request_id` 不在响应体，在响应头 `x-request-id`。
  来源：https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference
- DashScope 原生协议（备选）：同步 `POST https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation`，请求体 `{model, input:{messages:[{role:"user", content:[{text: prompt}]}]}, parameters:{size:"宽*高"(星号!), n, negative_prompt, prompt_extend, watermark}}`。另有异步版（task_id 轮询）。万相文生图旧接口：`POST .../api/v1/services/aigc/text2image/image-synthesis`（须带 `X-DashScope-Async: enable`，异步轮询 `GET .../api/v1/tasks/{task_id}`，模型如 `wanx-v1`、wan2.x-t2i 系列，`parameters.size` 如 `1024*1024`/`720*1280`）。
  来源：https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference ；https://help.aliyun.com/zh/model-studio/text-to-image-api-reference

### 3. 视频生成（万相3.0 Wan3.0，异步任务）

- 创建任务：`POST https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis`
- 查询任务：`GET https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1/tasks/{task_id}`
  来源：https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference
- 鉴权：Bearer；创建任务**必须**带请求头 `X-DashScope-Async: enable`，缺了报错 `current user api does not support synchronous calls`。查询只需 Authorization。
- 请求 JSON：
  ```json
  {
    "model": "wan3.0-video",
    "input": {
      "prompt": "提示词",
      "media": [{"type": "reference_image", "url": "https://..."}]
    },
    "parameters": {"resolution": "720P", "ratio": "16:9", "duration": 5, "prompt_extend": true, "watermark": false}
  }
  ```
  - `model`：`wan3.0-video`（标准）/ `wan3.0-video-prime`（优速，资源紧张可能降级标准版并按标准计费，看响应 `usage.served_model`）
  - `input.prompt` 与 `input.media` 必填其一；prompt ≤20000 字符，参考模式下可用「图1/视频1/音频1」指代 media 顺序。
  - `input.media[]`：`{type, url}`，type ∈ `first_frame`（≤1）/`last_frame`（≤1）/`reference_image`（≤10）/`reference_video`（≤5 段、总 ≤15 秒）/`reference_audio`（≤5 段）/`file`/`link`。首尾帧与参考类互斥，不能混用。图片 url 可为公网 URL、Base64（`data:{MIME};base64,...`）、临时 OSS URL（`oss://dashscope-instant/...`，需走上传接口获取）；图片 ≤20MB、单边 [240,8000]px。
  - `parameters.duration`：整数秒，默认 5；无视频输入时 [2,30]；有视频输入时输入+输出 ≤30；`-1` 智能时长。**下限 2 秒**（比火山宽）。
  - `parameters.resolution`：`480P`/`720P`/`1080P`（默认 `1080P`，注意默认最贵，MixFrame 须显式传）；`parameters.ratio`：`adaptive`（默认）/`21:9`/`16:9`/`4:3`/`1:1`/`3:4`/`9:16`；`audio` 默认 true（开关同价）；`prompt_extend` 默认 true；`watermark` 默认 false；`seed`。
- 异步流程：创建返回 `{output:{task_id, task_status:"PENDING"}, request_id}`（task_id 有效期 24 小时）→ 轮询查询（官方建议间隔约 15 秒，查询接口默认 RPS 20），`output.task_status` ∈ `PENDING`/`RUNNING`/`SUCCEEDED`/`FAILED`/`CANCELED`/`UNKNOWN` → 成功取 `output.video_url`（MP4，链接 24 小时有效）；失败读 `output.code`/`output.message`；`usage` 含 `video_count`、`duration`（输入+输出总时长）、`output_video_duration`、`SR`、`ratio`、`fps`（30）。
  来源：https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference
- 旧一代模型（价格页仍在售，接口为分开的文生/图生/参考生视频端点，本次未逐一核实端点细节，待实测）：`wan2.7-t2v`、`wan2.7-i2v`、`wan2.6-t2v/i2v/r2v` 等。MixFrame 首批只接 wan3.0 统一接口即可。

### 4. 价格口径（官方价目页原价，北京地域；活动折扣以账单为准）

来源：https://help.aliyun.com/zh/model-studio/model-pricing

- 文本（元/百万 token，输入/输出）：qwen-plus（≤128K 输入）0.8/2（非思考）、思考输出 8，阶梯涨价（128K-256K：2.4/20）；qwen3.5-plus（≤128K）0.8/4.8；qwen3.7-plus（≤256K）原价 2/8；qwen-max 2.4/9.6；qwen3.8-max 12/36；qwen4-max 10/30。Batch 半价（支持的模型）。
- 图片（元/张，输入/输出）：qwen-image-3.0 输出 0.18（1k/2k 同价）、输入 0.02；qwen-image-3.0-pro 输出 0.25（1k）/0.5（2k）、输入 0.02；qwen-image-2.1-turbo 输出 0.1；2.1-pro 输出 0.25；万相文生图 wan2.6-t2i 0.20、wanx2.1-t2i-turbo 0.14。失败不收费。
- 视频（**按秒计费**，输入视频时长+输出视频时长都算）：wan3.0-video 480P 0.3 元/秒、720P 0.6、1080P 1.2；wan3.0-video-prime 0.45/0.9/1.8。失败不收费。预估公式简单：单价 × (输入视频秒 + 输出秒)。

### 5. 用户引导链接（已核实官方 URL）

- 百炼控制台（开通服务、模型广场、API Key 管理都在此）：https://bailian.console.aliyun.com/ （官方价目页「百炼控制台」链接域名核实；深链路径未逐一核实，引导文案写「登录控制台 → API Key 页面 → 创建 API Key，先选地域（北京）」）
- 获取与配置 API Key 说明：https://help.aliyun.com/zh/model-studio/get-api-key （新版 Key 仅创建时完整显示一次；每地域独立 Key）
- 模型价格页：https://help.aliyun.com/zh/model-studio/model-pricing
- 产品页：https://www.aliyun.com/product/bailian （出自阿里云开发者社区文章转述，未在官方帮助文档中核实，**待核实**，引导优先用控制台链接）

### 6. 常见错误码（官方错误码页）

来源：https://help.aliyun.com/zh/model-studio/error-code

- 401 `InvalidApiKey` / `invalid_api_key`：Key 无效，或 Key/地域/Base URL 不匹配
- 403 `AccessDenied` / `access_denied`：无权限、服务未开通、同步/异步方式不对；欠费看 `Arrearage`（`Access denied, please make sure your account is in good standing.`，账号欠费/余额不足）；免费额度耗尽另有 `AllocationQuota.FreeTierOnly`（403，待实测）
- 404 `ModelNotFound` / `NotFound`：模型名错或该地域不可用
- 429 `Throttling` / `Throttling.RateQuota` / `Throttling.AllocationQuota` / `insufficient_quota`：限流或额度上限
- 内容审核：`DataInspectionFailed` / `data_inspection_failed`（输入或输出疑似敏感内容被拦截，改输入重试）
- 参数错误：`InvalidParameter`（如视频任务 output.code 示例）
- 错误体：DashScope 协议 `{code, message, request_id}`；OpenAI 兼容 `{error:{code, message, type, param}}`。排查时记录 request_id。

---

## 三、对 MixFrame 适配器的要点小结

1. 两家文本、图片都可走 OpenAI 形接口（火山 `/api/v3/chat/completions` + `/api/v3/images/generations`；百炼 `/compatible-mode/v1/chat/completions` + `/compatible-mode/v1/images/generations`），可共用一套 OpenAI 兼容适配器，只换 base_url/model/扩展字段。
2. 图片张数差异：百炼 `n`=1-6 原生多张；火山无 `n`（单图，4.0 组图除外），多张预览靠并发请求——费用预估与并发限流要分别处理。
3. 视频都是异步「创建→轮询→取 URL」，但结构不同：火山顶层 `id`/`status`/`content.video_url`，百炼 `output.task_id`/`output.task_status`/`output.video_url` + 创建须带 `X-DashScope-Async: enable`。两家视频/图片 URL 都是 24 小时失效，必须下载转存本地。
4. 时长声明：火山 Seedance-2.0 [4,15] 秒、2.5 [4,30] 秒（或 -1）；百炼 wan3.0 [2,30] 秒（或 -1）。画幅两家都支持 16:9/9:16/1:1/4:3/3:4/21:9（火山另有 adaptive 限制场景）。
5. 费用预估：百炼视频按秒、图片按张、文本按 token，都好算；火山视频按 token（有官方估算公式）、图片按张（分像素档）、文本按 token（分段）。预估表须标注「预估，以平台账单为准」。
6. 用户引导门槛：火山 Seedance 开通需余额 >200 元等条件；百炼须先开通百炼服务 + 选对地域建 Key，WorkspaceId 问题待实测（旧域名 dashscope.aliyuncs.com 能否免填）。
7. 待实测清单：火山公共错误码与错误体结构、视频 URL 有效期、文本 usage 字段；百炼旧域名对新模型支持、enable_thinking/prompt_extend 默认行为、qwen-image size 像素上限与画幅映射、AllocationQuota.FreeTierOnly。
