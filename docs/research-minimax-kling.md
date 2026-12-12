# MixFrame 调研：MiniMax（海螺 AI）与可灵 Kling 官方 API

> 调研日期：2026-12-12。只查官方文档域名（MiniMax：`platform.minimax.cn` / `platform.minimax.io`；可灵：`klingai.com`），二手来源仅用于标注“旧版/待实测”的对照，不作为实现依据。
> 注意：两家在 2026 年都已换代（MiniMax H3 系列、可灵 4.0 系列），网上大量旧教程（MiniMax Hailuo-02 / image-01、可灵 AK/SK 签 JWT + `/v1/videos/text2video`）已不是最新形态，适配器应按本文“现行”部分实现，旧版仅作兼容备注。
> 可灵文档站是 SPA，`browser.open` 多数页面只返回空壳；本文可灵字段主要来自官方站内页面的搜索索引片段（仍是官方域名内容），凡片段未覆盖的字段一律标“未查到/待实测”，上线前必须用真实 Key 跑一遍冒烟测试。

---

## 一、MiniMax（海螺 AI）

### 0. 区域与鉴权（通用）

- 两个区域、两套域名，路径相同、换 host 即可：
  - 国内：文档 `https://platform.minimax.cn`，API host `https://api.minimax.cn`
  - 国际：文档 `https://platform.minimax.io`，API host `https://api.minimax.io`
  - 来源：https://platform.minimax.cn/docs/guides/quickstart-preparation ；https://platform.minimax.io/docs/guides/quickstart-preparation.md
- 鉴权：所有接口统一 `Authorization: Bearer <API Key>` + `Content-Type: application/json`。无 AK/SK、无签名。
- Key 类型分两种，计费分开：按量付费 API Key（`sk-api-...`，支持文本/图片/视频/语音全部模态；H3 视频明确要求用按量付费 API）与 M Plan 订阅 Key（`sk-cp-...`）。MixFrame 引导用户时应让其选“按量付费 API Key”，否则视频可能调不通。来源：https://platform.minimax.io/docs/guides/quickstart-preparation.md ；https://platform.minimax.io/docs/api-reference/video-generation-v2-create
- 国内 Key 能否调国际 host（反之亦然）：官方文档未查到明确说法，**待实测**；适配器设计上应让用户选区域（国内/国际）并绑定对应 host，不要自动混用。

### 1. 文本对话接口 ✅ 有（OpenAI 兼容）

- 端点：`POST https://api.minimax.cn/v1/chat/completions`（国际换 `api.minimax.io`）
- 鉴权：`Authorization: Bearer <API Key>`
- 模型名（现行枚举）：`MiniMax-M4`、`MiniMax-M3.1-Flash`、`MiniMax-M3`，上下文均为 1M。写提示词场景建议默认 `MiniMax-M3.1-Flash`（便宜、思考深度可调），旗舰 `MiniMax-M4`。
- 请求结构（OpenAI Chat Completions 兼容）：
  ```json
  {
    "model": "MiniMax-M3.1-Flash",
    "messages": [
      {"role": "system", "content": "…"},
      {"role": "user", "content": "…"}
    ],
    "stream": false,
    "max_completion_tokens": 4096,
    "reasoning_effort": "low"
  }
  ```
  - `messages[].content` 支持纯文本，也支持多模态数组（`type: text / image_url / video_url`），即文本模型可看参考图写提示词。
  - `reasoning_effort`：`low / medium / high / xhigh / max`，`MiniMax-M4` 与 `MiniMax-M3.1-Flash` 省略时默认 `max`（慢且费 token），MixFrame 写提示词应显式传 `low` 或 `medium`。`thinking: {"type":"disabled"}` 对 M4 / M3.1-Flash 会返回 400（强制思考），不要传；`MiniMax-M3` 可关思考。
  - `stream: true` 为 SSE 流式，chunk 的 `object` 为 `chat.completion.chunk`。
- 响应结构：`{id, object: "chat.completion", created, model, choices: [{index, finish_reason, message: {role: "assistant", content, reasoning_content}}], usage: {prompt_tokens, completion_tokens, total_tokens}, base_resp: {status_code: 0, status_msg: ""}}`。取正文用 `choices[0].message.content`，思考内容在 `reasoning_content`，不要混进提示词。
- 来源：https://platform.minimax.cn/docs/api-reference/text-chat-openai ；https://platform.minimax.io/docs/api-reference/text-chat-openai.md
- 另有 Anthropic 兼容端点 `POST /anthropic/v1/messages` 与旧原生端点 `POST /v1/text/chatcompletion_v2`，MixFrame 用 OpenAI 兼容即可，不必实现。来源：https://platform.minimax.cn/docs/api-reference/text-chat-anthropic

### 2. 图片生成接口 ✅ 有（同步返回）

现行模型为 H3-Image 系列；旧 `image-01` 仍在售（见本节末）。

- 端点：`POST https://api.minimax.cn/v1/images/generations`（文生图）；图生图/编辑：`POST /v1/images/edits`（`prompt` + 1~16 张参考图，参考图经 `images[].image_url` 传公网 URL / `mm_file://{file_id}` / base64 data URI）。
- 鉴权：`Authorization: Bearer <API Key>`
- 模型名：`MiniMax-H3-Image`（标准）、`MiniMax-H3-Image-Highspeed`（极速，参数与限制相同、价格更高）。
- 请求字段：
  | 字段 | 必填 | 说明 |
  |---|---|---|
  | `model` | 是 | 上述枚举 |
  | `prompt` | 是 | ≤32000 字符 |
  | `n` | 否 | 张数 1~10，默认 1 |
  | `aspect_ratio` | 否 | 画幅参数名即 `aspect_ratio`；默认 `auto`，或 `X:Y`（X、Y 为 1~300 整数，比例须在 1:3~3:1），如 `16:9`、`3:4`、`21:9`、`1:1`、`9:16` |
  | `area` | 否 | 输出面积档 `1K / 2K / 4K`，默认 `4K`（注意默认档位高、费用随之高，预览图建议显式传 `1K` 或 `2K`）；与 `aspect_ratio` 配合决定宽高，如 `2K`+`16:9` → 2720×1536 |
  | `size` | 否 | 二选一：`auto`（默认，走 aspect_ratio+area）或 `宽x高` 如 `2720x1536`（面积 655,360~20,000,000 px、比例 1:3~3:1；传宽高时不能再传 `aspect_ratio`/`area`，否则 400） |
  | `response_format` | 否 | `url`（默认，链接有效期有限、需及时下载转存）/ `b64_json` |
  | `output_format` | 否 | `jpeg`（默认）/ `png` / `webp` |
  | `disable_prompt_enhanced` | 否 | 默认 `false`（服务端自动增强提示词，增强结果在响应 `revised_prompt`）；设 `true` 时必须同时给 `size` 宽高或固定 `aspect_ratio`，否则 400 |
  | `stream` | 否 | 默认 `false`；`true` 时 SSE 逐张推送（仅 `response_format: url`） |
- 同步接口：一次请求直接返回图片，无任务轮询；但服务端最长等待 600 秒，客户端超时须 ≥600 秒，且接口不幂等——超时重试会重复生成并重复计费，适配器必须关掉自动重试。
- 响应结构：`{created, data: [{url | b64_json, size: "2720x1536", revised_prompt} 或 {error: {code, message}}], output_format, usage: {generated_images, total_tokens, input_tokens, output_tokens}, request_id}`。`data` 恒为 `n` 项，至少一张成功即 HTTP 200，必须逐项检查 `data[].error`；全部失败才返回 402（余额）/422（内容安全）/500。只对成功图片计费。
- 来源：https://platform.minimax.io/docs/api-reference/image-generation-h3-generations.md ；https://platform.minimax.io/docs/guides/image-generation ；国内版：https://platform.minimax.cn/docs/api-reference/image-generation-h3-generations
- 旧版（仍可用、便宜）：`POST /v1/image_generation`，模型 `image-01` / `image-01-live`，字段 `prompt`（≤1500 字符）、`aspect_ratio` 枚举 `1:1 / 16:9 / 4:3 / 3:2 / 2:3 / 3:4 / 9:16 / 21:9`、`n` 1~9、`response_format: url / base64`（注意旧版是 `base64` 不是 `b64_json`）、`prompt_optimizer`。来源：https://platform.minimax.cn/docs/api-reference/image-generation-t2i 。是否值得为省钱单独适配旧版，待产品决策；字段与新版不同，不可混用。

### 3. 视频生成接口 ✅ 有（异步任务，V2 / H3 系列）

- 创建任务：`POST https://api.minimax.cn/v2/video_generation`（国际换 host）
- 查询任务：`GET https://api.minimax.cn/v2/query/video_generation/{task_id}`（只能查最近 7 天任务）
- 鉴权：`Authorization: Bearer <API Key>`（须按量付费 Key）
- 模型名：
  - 国内文档现行枚举：`MiniMax-H3`（旗舰，768P/2K，4~15s）、`MiniMax-H3-Highspeed`（480P/768P，4~15s）、`MiniMax-H3-Lite`（480P/768P，4~15s）、`MiniMax-H3-Max`（480P/768P，5~15s）。
  - 国际文档另有扩展模型 `MiniMax-H3-Max-Turbo`、`MiniMax-H3-MG`、`MiniMax-H3-NC`（第三方托管）；国内是否可用**未查到**，适配器国内区域不要暴露这三个。
  - 来源：https://platform.minimax.cn/docs/api-reference/video-generation-v2-create ；https://platform.minimax.io/docs/api-reference/video-generation-v2-create
- 请求字段：
  | 字段 | 必填 | 说明 |
  |---|---|---|
  | `model` | 是 | 上述枚举 |
  | `content` | 是 | 多模态输入数组，见下 |
  | `resolution` | 是 | `480P / 768P / 2K`，可用档位随模型（见上） |
  | `duration` | 是 | 时长秒数，整数；H3/Highspeed/Lite 为 4~15 任意整数，Max 为 5~15 |
  | `ratio` | 条件 | 画幅参数名是 `ratio`（不是 aspect_ratio）；枚举 `adaptive / 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16`，默认 `adaptive`。文生视频必填且不能为 `adaptive`；图生视频由首帧图决定、传其他值会被忽略；参考生视频可选 |
  | `generate_audio` | 否 | 默认 `true`（带声音），`false` 为静音视频 |
  | `callback_url` | 否 | 状态回调（需先回显 `challenge` 验证）；桌面/手机端无公网回调地址，用轮询即可 |
- `content` 数组传法（每项以 `type` 区分、可带 `role`；每次必须含一个非空 `text` 项）：
  - 文生视频：`[{"type":"text","text":"提示词"}]`
  - 图生视频（首帧）：text + `{"type":"image_url","image_url":{"url":"https://…"},"role":"first_frame"}`（role 可省略）
  - 首尾帧：再加一张 `role: "last_frame"` 的 image_url
  - 参考生视频：text + 参考图 `role: "reference_image"`（≤9 张）/ 参考视频 `role: "reference_video"`（≤3 段）/ 参考音频 `role: "reference_audio"`（≤3 段）；与首尾帧互斥，不可混用
  - 图片限制：JPG/JPEG/PNG/WEBP/HEIC/HEIF，单张 ≤30MB，宽高 256~5760px，宽高比 0.4~2.5；请求体总大小 ≤64MB，大图用公网 URL、避免 base64。本地参考图如何传（base64 data URI 是否被 V2 接受）官方片段未明确写，**待实测**——这是 MixFrame 的关键路径（用户本地参考图），若只收公网 URL 需另想办法（如先走文件上传接口，官方有 File Upload 接口，细节待查）。
- 异步流程：创建成功返回 `task_id`（字符串）→ 轮询查询接口 → `task.status` 枚举 `queued / running / succeeded / failed / cancelled` → 成功后视频 URL 在 `task.content.url`，实际画幅在 `task.ratio`，用量在 `task.usage`（`total_seconds / input_seconds / output_seconds / input_image_count` 等）。结果 URL 有效期官方未查到明确时长，拿到后应立即下载到本地。
- 来源：https://platform.minimax.io/docs/api-reference/video-generation-v2-create.md ；https://platform.minimax.io/docs/api-reference/video-generation-v2-query ；https://platform.minimax.io/docs/guides/video-generation
- 旧版 Hailuo 系列（`MiniMax-Hailuo-2.3` / `-2.3-Fast` / `-02`，时长只有 6s/10s、分辨率 512P/768P/1080P，图生视频用 `first_frame_image` 字段）仍在定价页列为 Legacy，端点形态与 V2 不同；本次未逐项核实其现行端点，如需适配另行调研。来源：https://platform.minimax.io/docs/api-reference/video-generation-i2v

### 4. 价格口径（官方价目，2026-12-12 查）

国内（人民币，按量付费）：来源 https://platform.minimax.cn/docs/pricing/overview
- 文本：官方国内价目页本次只抓到表头，M4 / M3.1-Flash 的人民币单价**未查到**（国际价见下）；费用预估可先用国际价换算并标注预估，或待实测后补。
- 视频（输出视频每秒，前 5 张输入图免费、超出按张收费，输入视频按秒另计，音频输入免费）：
  - `MiniMax-H3`：768P ¥0.50/秒，2K ¥0.80/秒，超额输入图 ¥0.20/张
  - `MiniMax-H3-Highspeed`：480P ¥0.26/秒，768P ¥0.40/秒
  - `MiniMax-H3-Lite`：480P ¥0.16/秒，768P ¥0.26/秒
  - `MiniMax-H3-Max`：480P ¥0.33/秒，768P ¥0.50/秒（前 2 张输入图免费）
- 图片（按 token 计费）：`MiniMax-H3-Image` 文本输入 ¥15/百万 token、图片输入 ¥10/百万、图片输出 ¥25/百万；官方示例单张约：文生图 1K ¥0.143、2K ¥0.153、4K ¥0.226（限时 5 折，原价约 ¥0.452）。`MiniMax-H3-Image-Highspeed` 输出 token 价格为标准版 2 倍。旧 `image-01` 国际价 $0.0035/张。

国际（美元）：来源 https://platform.minimax.io/docs/pricing/overview
- 文本：`MiniMax-M4` 输入 $0.80 / 输出 $3.10（每百万 token，缓存读取 $0.05）；`MiniMax-M3.1-Flash` 输入 $0.15 / 输出 $0.60；`MiniMax-M3` 输入 $0.30 / 输出 $1.20（≤512k 档，标称永久 5 折）。
- 视频：`MiniMax-H3` 768P $0.08/秒、2K $0.13/秒；`MiniMax-H3-Highspeed` 480P $0.04/秒、768P $0.06/秒；`MiniMax-H3-Lite` 480P $0.025/秒、768P $0.04/秒。
- 图片：`MiniMax-H3-Image` 示例单张文生图 1K 约 $0.0218、2K 约 $0.0233、4K 约 $0.0344（限时 5 折）。

> 预估提示：视频费用 = 输出秒数 × 单价 + 超额输入图/输入视频费用；图片费用随 token 浮动，只能给区间预估，最终以平台账单为准。

### 5. 用户引导链接（开通 / 创建 API Key）

- 国际（已核实深链）：登录 https://platform.minimax.io/login?source=platform_docs → 创建按量付费 Key：https://platform.minimax.io/user-center/basic-information/interface-key ；充值：https://platform.minimax.io/user-center/payment/balance 。来源：https://platform.minimax.io/docs/guides/quickstart-preparation.md
- 国内：官方快速开始文档 https://platform.minimax.cn/docs/guides/quickstart-preparation （内含注册/创建 Key/充值入口）；国内控制台创建 Key 的深链本次**未核实**，引导时给文档页或平台首页 https://platform.minimax.cn ，不要拼造深链。
- 文档首页：国内 https://platform.minimax.cn/docs/guides/quickstart-preparation ；国际 https://platform.minimax.io/docs/api-reference/api-overview

### 6. 常见错误码

业务码在响应 `base_resp.status_code`（文本/旧接口）或错误信息括号内（新图片接口）；HTTP 层另有 400/401/402/422/429/500。来源：https://platform.minimax.io/docs/api-reference/errorcode.md

| 码 | 含义 | 处理 |
|---|---|---|
| 0 | 成功 | — |
| 1000 / 1024 / 1033 | 未知/内部/系统错误 | 稍后重试 |
| 1001 / 2066 | 请求超时 | 重试（注意图片接口重试会重复计费） |
| 1002 | 限流（rate limit） | 退避重试 |
| 1045 | 任务并发超限 | 等现有任务结束 |
| 1004 | 未授权 / Key 与分组不匹配 | 检查 Key 与区域 |
| 2049 | API Key 无效 | 检查 Key 是否填对、是否已失效 |
| 1008 | 余额不足 | 引导充值 |
| 2053 / 2067 / 2068 | 额度不足 / 用量上限 / 当前套餐不支持该模型 | 多为 M Plan Key 场景，引导换按量付费 Key 或升级 |
| 1026 | 输入内容敏感 | 修改提示词/参考图 |
| 1027 | 输出内容敏感 | 修改提示词后重试 |
| 2013 | 参数无效 | 检查请求字段 |
| 2014 | 输入为空 | 检查 prompt |
| 2022 | 模型不存在/无权限 | 检查模型名与 Key 类型 |
| 1039 | token 超限 | 缩短输入或调大上限 |
| 2056 / 2062 | 用量上限 / M Plan 限流 | 等待窗口或换按量付费 |

---

## 二、可灵 Kling（快手）

### 0. 区域与鉴权（通用）——最新方式：API Key 直用，不再签 JWT

- **现行官方鉴权**：在控制台创建单个 **API Key**，请求头直接 `Authorization: Bearer <API Key>`（Bearer 后一个空格）。官方《接口鉴权》页通篇只讲 API Key，未提 AK/SK。来源：https://klingai.com/document-api/apiReference/commonInfo
- **旧方式（存量教程常见）**：AccessKey + SecretKey 本地签 JWT（HS256，`iss`=AccessKey，`exp`=当前时间+1800，`nbf`=当前时间-5）再放 Bearer。这一套对应旧版接口形态（`/v1/videos/text2video` 等、body 里传 `model_name`）。新版路径式接口（模型名在 URL 路径里）用 API Key 直用；二手资料称新接口用 AK/SK 签名会报 401（“current API does not support AK/SK”），**待实测**。MixFrame 只实现 API Key 直用即可，引导文案不要再让用户找 AK/SK。
- 调用域名：国内 `https://api-beijing.klingai.com`（官方文档示例均用此域名）；全球 `https://api-singapore.klingai.com`（官方 llms.txt 标注为海外 API 地址，国内接入用中国端点）。旧域名 `api.klingai.com` 已被取代，不要用。来源：https://klingai.com/document-api/api/video/4-0-flash/text-to-video ；https://klingai.com/llms.txt
- 计费形态：预付费资源包/积分制（视频包、图片包分开），与网页会员的灵感值不是一回事；无资源包时调用会报资源包相关错误（见错误码 1102）。来源：https://klingai.com/dev/pricing

### 1. 文本对话接口 ❌ 无

- 可灵开放平台只有视频生成、图片生成及配套能力（动作控制、对口型、数字人、音效、主体/音色管理等），**没有文本对话/LLM 接口**。MixFrame 中可灵只能承担图片/视频两个模块，写提示词必须配其他平台的文本模型。来源：https://klingai.com/dev ；https://klingai.com/document-api/guides/get-started/overview

### 2. 图片生成接口 ✅ 有（异步任务）

现行模型为 Kling Image 4.0；接口细节官方正文因 SPA 未能抓取，以下分“已核实”与“待实测”两层，**实现前必须实测**。

已核实（官方页面/发布说明）：
- 模型：Kling Image 4.0，文生图 + 多图参考生图（参考图 ≤10 张）、组图模式单次最多 10 张；输出分辨率 2K / 4K / 8K；输出比例：智能（auto）、`3:4 / 4:3 / 9:16 / 16:9 / 2:3 / 3:2 / 21:9 / 1:1`。来源：https://klingai.com/release-note/release-notes/Kling_Image_4
- 官方文档页存在：https://klingai.com/document-api/api/image/4-0/image-generation （正文未抓到）；其任务查询响应结构与视频共用一套：`{code: 0, message, request_id, data: {result: [{id, status, outputs: [{type: "image", url, …}]}]}}`，`status` 枚举 `submitted / processing / succeeded / failed`，结果 URL 为防盗链格式、生成内容 30 天后清理须及时转存。来源：同上文档页的搜索索引片段。
- 图片任务并发占用 = 请求参数 `n` 的值（如 `n=9` 占 9 并发），说明张数参数名为 `n`。来源：https://www.klingai.com/document-api/api/get-started/concurrency-rules
- 鉴权：`Authorization: Bearer <API Key>`，域名 `api-beijing.klingai.com`（同通用）。

未查到 / 待实测（不要凭旧教程直接写死）：
- Image 4.0 创建任务的**确切端点路径与请求字段**（画幅参数名是否仍为 `aspect_ratio`、分辨率参数名与枚举写法如 `2k/2K`、张数字段除 `n` 外组图模式的字段名、参考图传法是 URL 还是 base64、模型标识在路径还是 body）——官方正文未抓到，**未查到**。
- 旧版形态（二手镜像转述，仅供实测时对照）：`POST /v1/images/generations`，body 含 `model_name`（如 `kling-v2-1`、`kling-v3`）、`prompt`、`negative_prompt`、`image`（参考图 URL 或 base64）、`aspect_ratio`（`16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 3:2 / 2:3 / 21:9`，默认 `16:9`）、`n`（1~9，默认 1）、`resolution`（`1k / 2k`）；查询 `GET /v1/images/generations/{id}`，旧版状态字段为 `task_status`、成功值为 `succeed`（注意不是 succeeded）。这套字段是否适用于 Image 4.0 **待实测**。

### 3. 视频生成接口 ✅ 有（异步任务，路径式新接口）

- 模型与能力（官方模型对比表）：来源 https://www.klingai.com/document-api/apiReference/model/videoModels
  | 模型标识 | 时长 | 分辨率 | 宽高比 |
  |---|---|---|---|
  | `kling-4.0` | 3~30s（整数） | 720p / 1080p / 4K | `21:9 / 16:9 / 1:1 / 9:16 / 4:3 / 3:4` / 自适应 |
  | `kling-4.0-flash` | 3~20s | 720p | 同上 |
  | `kling-3.0-turbo` | 3~15s | 720p / 1080p | `16:9 / 1:1 / 9:16` |
  | `kling-v3`（3.0） | 3~15s | 720p / 1080p / 4K | `16:9 / 1:1 / 9:16` |
  | `kling-v3-omni`（3.0 Omni） | 3~15s | 720p / 1080p / 4K | `16:9 / 1:1 / 9:16` |
  | `kling-video-o1` | 3~10s | 720p / 1080p | `16:9 / 1:1 / 9:16` |
  | `kling-v2-6` / `kling-v2-5-turbo` | 5s / 10s 两档 | 720p / 1080p | `16:9 / 1:1 / 9:16` |
  - 注意新旧命名不一致：4.0 系列用 `kling-4.0` 这种带点写法，3.0 系列用 `kling-v3`；适配器模型表必须逐个写死、不可按规律拼。
  - 模式参数：新接口不用旧版的 `mode: std/pro`，清晰度直接由 `settings.resolution` 决定（旧版 std/pro 仅存量接口有）。
- 端点（模型名在路径里，body 不传 model）：
  - 文生视频（官方已核实，以 Flash 为例）：`POST https://api-beijing.klingai.com/text-to-video/kling-4.0-flash`，4.0 同理为 `/text-to-video/kling-4.0`。来源：https://klingai.com/document-api/api/video/4-0-flash/text-to-video
  - 图生视频：`POST /image-to-video/kling-4.0`（Flash 为 `/image-to-video/kling-4.0-flash`，仅首帧；4.0 支持首/中/尾多关键帧、最多 10 张）；全能参考生视频：`POST /omni-video/kling-4.0`。这两条路径来自二手转述官方文档，**待实测**确认。
  - 查询任务：`GET /tasks?task_ids={id}`（多 id 逗号分隔；或 `external_task_ids`，二者互斥）——二手转述，**待实测**；响应结构官方片段已核实（见下）。
- 鉴权：`Authorization: Bearer <API Key>` + `Content-Type: application/json`。
- 文生视频请求字段（官方已核实，4.0 Flash）：
  ```json
  {
    "prompt": "提示词（可含正向与负向描述）",
    "settings": {
      "duration": 10,
      "resolution": "720p",
      "aspect_ratio": "16:9"
    },
    "options": { "watermark_info": { "enabled": false } }
  }
  ```
  - `prompt` 必填；长度上限与字符类型有关（纯英文 ≤26000 字符、纯非英文 ≤11000，混合按比例折算）。
  - `settings.duration`：整数秒，Flash 枚举 3~20；不传时先从 prompt 里识别时长、识别不到默认 10 秒——MixFrame 应始终显式传 duration，避免计费时长不可控。计费以查询响应 `usage.output_duration` 为准。
  - `settings.resolution`：Flash 只有 `720p`（默认）；4.0 为 `720p / 1080p / 4K`（枚举确切写法待实测，如 `4K` 大小写）。
  - `settings.aspect_ratio`：画幅参数名即 `aspect_ratio`，Flash 枚举 `21:9 / 16:9 / 9:16 / 1:1 / 4:3 / 3:4`，默认 `16:9`（模型表另有“自适应”，其枚举字符串**未查到**，待实测）。
  - `options`：通用配置（回调地址、水印等），具体子字段除 `watermark_info.enabled` 外未逐项核实。
- 图生视频 / 参考图传法（二手转述，待实测）：`contents` 数组，每项 `{"type": "prompt", "text": "…"}`、`{"type": "first_frame", "url": "图片公网URL", "id": "start"}`，另有 `middle_frame` / `last_frame`；全能参考另有 `refer_image` / `feature_video` / `base_video` / `element`（主体）等类型，prompt 里用 `@id` 引用素材。图片格式 jpg/jpeg/png。**本地参考图能否 base64 直传未查到**，与 MiniMax 一样是关键待实测项；若只收公网 URL，桌面/手机端需考虑用户自备图床或平台上传接口（未查到官方上传接口）。
- 异步流程与响应（官方片段已核实）：
  - 创建返回：`{code: 0, message, request_id, data: {id: "任务ID", status: "submitted", create_time, update_time}}`（新接口任务 ID 字段是 `data.id`，不是旧版 `data.task_id`）。
  - 轮询查询：`data.result[]` 数组，每项 `{id, status, message, create_time, update_time, external_id, outputs: [{type: "video", id, url, watermark_url, duration}], usage, billing}`；`status` 枚举 `submitted / processing / succeeded / failed`（新接口是 `succeeded`，旧接口是 `succeed`，适配器两种都要认）。
  - 成功后视频 URL 在 `outputs[0].url`（防盗链格式，30 天后清理，必须及时下载转存）；失败原因在 `message`。
  - 来源：https://klingai.com/document-api/api/video/4-0-flash/text-to-video ；https://www.klingai.com/document-api/api/video/4-0
- 旧版形态（存量，仅备注）：`POST /v1/videos/text2video`、`POST /v1/videos/image2video`，body 传 `model_name`、`prompt`、`image`/`image_tail`（首尾帧）、`duration: "5"/"10"`（字符串）、`aspect_ratio`、`mode: std/pro`、`cfg_scale` 等，AK/SK 签 JWT 鉴权，查询 `GET /v1/videos/text2video/{task_id}`，状态 `data.task_status`（成功 `succeed`），视频 URL 在 `data.task_result.videos[0].url`。新项目不要按旧版实现。

### 4. 价格口径（官方价目，积分制）

来源：https://klingai.com/dev/pricing ；https://www.klingai.com/document-api/productBilling/billingMethod
- 视频（按秒计积分；有输入视频时计费秒数另有公式）：
  - `Kling 4.0` 无输入视频：720p 1.0 积分/秒、1080p 1.5 积分/秒、4K 3.5 积分/秒；有输入视频时单价降为 0.6 / 0.9 / 2.1 积分/秒但计费总时长变长（输入≤输出时总时长=输出×2，输入>输出时总时长=输入+输出）；HDR 额外 +0.3（1080p）/ +0.5（4K）积分/秒。
  - `Kling 4.0 Flash`：720p 无输入视频 0.6 积分/秒，有输入视频 0.4 积分/秒（计费时长公式同上）。
  - `Kling 3.0`：无声 0.6 / 0.8 / 3.0 积分/秒（720p/1080p/4K），有声 0.9 / 1.2 / 3.0；`Kling 3.0 Turbo` 有声 0.8 / 1.0 积分/秒（720p/1080p）；`Kling 2.6` 无声 0.3 / 0.5 积分/秒；`Kling 2.5 Turbo` 无声 0.3 / 0.5 积分/秒。
- 图片：`Kling Image 4.0` 单图/组图输出 2K 16 积分/张、4K 24 积分/张、8K 40 积分/张，输入参考图/参考主体另收 0.8 积分/张（此前模型参考图免费，4.0 起收费）。
- **积分与人民币的换算官方价目页未查到**（取决于购买的资源包档位与折扣）：费用预估只能显示“约 X 积分”，人民币金额标“以控制台资源包为准”，不要套用旧教程“1 积分=¥1”的说法（未在现行官方页核实）。

### 5. 用户引导链接（开通 / 创建 API Key）

- 开放平台首页（已核实）：https://klingai.com/dev
- API 服务与价格 / 资源包购买（已核实）：https://klingai.com/dev/pricing
- API 文档（已核实）：https://klingai.com/document-api/guides/get-started/overview ；鉴权说明：https://klingai.com/document-api/apiReference/commonInfo
- 创建 API Key 的控制台深链：官方文档只写“打开可灵 AI 控制台 → 点击 + 新建 API Key → 命名确认 → 复制（仅显示一次）”，以及“开发者平台 → API 密钥”菜单路径，**未核实到官方深链 URL**；引导时给 https://klingai.com/dev 并说明进控制台找“API 密钥”新建，不要拼造 `/dev/api-key` 之类未经官方确认的深链（二手教程里出现过此类地址，真实性待实测）。

### 6. 常见错误码

响应体 `{code, message, request_id}`，`code: 0` 为成功。官方错误码页正文未抓到全表；下表 1303 为官方并发说明页核实，其余为二手转述官方文档的统一错误码表，**待实测**校对。来源：https://www.klingai.com/document-api/api/get-started/concurrency-rules

| HTTP | 业务码 | 含义 | 处理 |
|---|---|---|---|
| 401 | 1000~1004 | 鉴权失败（Key 无效/签名错误/时间窗问题，旧 JWT 场景含 nbf/exp） | 检查 API Key 与域名区域是否匹配 |
| 429 | 1100 | 账号异常 | 检查账号状态 |
| 429 | 1101 | 后付费账号欠费 | 充值 |
| 429 | 1102 | 资源包已用完/已过期 | 购买资源包 |
| 403 | 1103 | 无该模型/能力权限 | 检查资源包类型与模型是否匹配 |
| 400 | 1200 / 1201 | 参数错误 | 检查请求字段 |
| 404 | 1202 / 1203 | 资源/任务不存在 | 检查任务 ID |
| 400 | 1300 / 1301 | 触发内容策略 | 修改提示词/素材 |
| 429 | 1302 | 调用过频限流 | 退避重试 |
| 429 | 1303 | 并发超资源包上限（官方核实，message: `parallel task over resource pack limit`） | 排队/指数退避（初始 ≥1s）；并发按账号+模型+资源包类型算，所有 Key 共享，查询不占并发，图片任务占并发 = `n` |
| 429 | 1304 | IP 白名单限制 | 在控制台调整白名单或关闭 |
| 5xx | 5000~5002 | 服务端错误 | 稍后重试 |

任务层失败（HTTP 200 但 `status: failed`）原因看 `message`（如内容风控），与上表请求层错误分开处理。

---

## 三、对 MixFrame 适配器的结论

1. **MiniMax 是全能型**：文本（OpenAI 兼容）+ 图片（同步）+ 视频（异步）一把 Bearer Key 全包，区域二选一（国内 `api.minimax.cn` / 国际 `api.minimax.io`）。引导用户开“按量付费 API Key”，M Plan 订阅 Key 可能调不了 H3 视频。
2. **可灵无文本接口**，只能做图片/视频模块；鉴权已简化为 API Key 直用 Bearer，**不需要实现 AK/SK 签 JWT**（旧教程过时）。国内域名 `api-beijing.klingai.com`，全球 `api-singapore.klingai.com`。
3. 时长档位（界面动态显示用）：MiniMax H3 系列 4~15s 任意整数（Max 5~15）；可灵 4.0 为 3~30s、4.0 Flash 3~20s、3.0 系列 3~15s、2.6/2.5 Turbo 只有 5/10s。两家都应显式传 duration，不要靠 prompt 识别。
4. 画幅参数名三处不同：MiniMax 视频是 `ratio`、MiniMax 图片是 `aspect_ratio`、可灵是 `settings.aspect_ratio`；适配器内部统一、出口分别映射。
5. **关键待实测项**（拿到真实 Key 后优先验证）：① 两家参考图能否 base64/本地文件直传，还是只收公网 URL；② 可灵 Image 4.0 创建端点与字段、图生视频/全能参考路径、`/tasks` 查询路径、4K/自适应枚举写法；③ MiniMax 国内/国际 Key 是否互通、国内文本人民币单价；④ 可灵积分→人民币换算；⑤ 两家结果 URL 有效期（可灵官方写 30 天清理，MiniMax 未查到）。
6. 费用预估：MiniMax 可按官方单价算到人民币/美元（图片为 token 计费、给区间）；可灵只能预估积分，人民币标“以资源包为准”。
