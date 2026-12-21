// MiniMax（海螺）适配器（一把 Key 三环节，未实测）。
// 依据 docs/research-minimax-kling.md（2026-12-12 官方文档）。国内域名 api.minimax.cn。
// 须用按量付费 API Key（sk-api- 开头），M Plan 订阅 Key 可能调不了视频。
import { httpRequest, AdapterError, errorFromStatus, extractMessage } from '../http.js';
import { imageUrl, imageUrls } from './image-input.js';
import { fetchModelIds, filterModels } from './model-list.js';

const BASE = 'https://api.minimax.cn';

function headers(cfg) {
  if (!cfg.apiKey) throw new AdapterError('auth', '请先在设置里填写 MiniMax API Key（按量付费 Key，sk-api- 开头）');
  return { Authorization: `Bearer ${cfg.apiKey}` };
}
function check(r) {
  const code = r.json?.base_resp?.status_code;
  if (r.status < 400 && (code === undefined || code === 0)) return;
  const msg = r.json?.base_resp?.status_msg || extractMessage(r);
  if (code === 1008 || r.status === 402) throw new AdapterError('balance', 'MiniMax 余额不足，请充值后再试', r);
  if (code === 2049 || code === 1004) throw new AdapterError('auth', 'MiniMax API Key 无效，请确认填的是按量付费 Key（sk-api- 开头）', r);
  if (code === 1026 || code === 1027 || r.status === 422) {
    throw new AdapterError('content', '内容被平台审核拦截，请调整提示词后重试', r);
  }
  if (code === 1002 || code === 1045 || r.status === 429) {
    throw new AdapterError('rate_limit', 'MiniMax 限流或并发已满，稍等一会儿再试', r);
  }
  if (code === 2022) throw new AdapterError('bad_request', '模型不存在或当前 Key 无权使用该模型，请换模型或换按量付费 Key', r);
  throw errorFromStatus(r.status >= 400 ? r.status : 400, r, 'MiniMax');
}

export const minimaxAdapter = {
  id: 'minimax',
  name: 'MiniMax（海螺）',
  modules: ['text', 'image', 'video'],
  verified: false,
  guide: {
    name: 'MiniMax 开放平台',
    url: 'https://platform.minimax.cn/user-center/basic-information/interface-key',
    steps: '打开 MiniMax 开放平台 → 创建按量付费 API Key（sk-api- 开头，订阅 Key 可能调不了视频）→ 充值后把 Key 填到这里。',
  },
  models: {
    text: [
      { id: 'MiniMax-M3.1-Flash', label: 'MiniMax-M3.1-Flash（便宜）' },
      { id: 'MiniMax-M4', label: 'MiniMax-M4' },
    ],
    image: [
      { id: 'MiniMax-H3-Image', label: 'MiniMax-H3-Image' },
      { id: 'MiniMax-H3-Image-Highspeed', label: 'MiniMax-H3-Image 极速' },
    ],
    video: [
      { id: 'MiniMax-H3-Lite', label: 'MiniMax-H3 Lite（便宜）', durations: [4, 5, 8, 10, 12, 15], aspects: ['16:9', '9:16', '1:1'] },
      { id: 'MiniMax-H3', label: 'MiniMax-H3', durations: [4, 5, 8, 10, 12, 15], aspects: ['16:9', '9:16', '1:1'] },
      { id: 'MiniMax-H3-Highspeed', label: 'MiniMax-H3 极速', durations: [4, 5, 8, 10, 12, 15], aspects: ['16:9', '9:16', '1:1'] },
    ],
  },
  capabilities: { referenceImage: true, firstFrame: true, visionText: true, referenceImageNote: '参考图走图片编辑接口、首帧走图生视频；本地图 Base64 直传待实测' },

  async testConnection(cfg, http = httpRequest) {
    const r = await http({
      method: 'POST', url: `${BASE}/v1/chat/completions`, headers: headers(cfg),
      body: { model: 'MiniMax-M3.1-Flash', messages: [{ role: 'user', content: '你好' }], max_completion_tokens: 1, reasoning_effort: 'low' },
    });
    check(r);
    return { ok: true, message: '连接成功' };
  },

  async listModels(cfg, module, http = httpRequest) {
    return filterModels(await fetchModelIds(http, `${BASE}/v1/models`, headers(cfg), check), module);
  },

  async generateText(cfg, messages, http = httpRequest) {
    const r = await http({
      method: 'POST', url: `${BASE}/v1/chat/completions`, headers: headers(cfg),
      body: { model: cfg.model, messages, stream: false, reasoning_effort: 'low' },
    });
    check(r);
    const text = r.json?.choices?.[0]?.message?.content;
    if (!text) throw new AdapterError('unknown', 'MiniMax 返回了空内容，请重试');
    return {
      text: text.trim(),
      usage: { inputTokens: r.json?.usage?.prompt_tokens ?? null, outputTokens: r.json?.usage?.completion_tokens ?? null },
    };
  },

  async generateImages(cfg, { prompt, count = 1, aspect = '16:9', referenceImages = [] }, http = httpRequest) {
    const refs = imageUrls(referenceImages).slice(0, 16);
    const r = refs.length
      ? await http({
          method: 'POST', url: `${BASE}/v1/images/edits`, headers: headers(cfg),
          body: {
            model: cfg.model, prompt, n: count, aspect_ratio: aspect,
            images: refs.map(url => ({ image_url: url })),
            response_format: 'url',
          },
        })
      : await http({
          method: 'POST', url: `${BASE}/v1/images/generations`, headers: headers(cfg),
          body: {
            model: cfg.model, prompt, n: count, aspect_ratio: aspect, area: '1K',
            response_format: 'url', disable_prompt_enhanced: true,
          },
        });
    check(r);
    const images = [];
    for (const d of r.json?.data || []) {
      if (d.url) images.push({ url: d.url });
    }
    if (!images.length) {
      const err = (r.json?.data || []).find(d => d.error)?.error;
      throw new AdapterError('unknown', `MiniMax 没有生成图片${err?.message ? '：' + err.message : '，请重试'}`);
    }
    return { images };
  },

  async createVideo(cfg, { prompt, aspect, duration, referenceImages = [], firstFrame = null }, http = httpRequest) {
    const resolution = '768P';
    const content = [{ type: 'text', text: prompt }];
    if (firstFrame) {
      content.push({ type: 'image_url', image_url: { url: imageUrl(firstFrame) }, role: 'first_frame' });
    } else {
      for (const url of imageUrls(referenceImages).slice(0, 9)) {
        content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' });
      }
    }
    const r = await http({
      method: 'POST', url: `${BASE}/v2/video_generation`, headers: headers(cfg),
      body: {
        model: cfg.model,
        content,
        resolution, duration, ratio: aspect, generate_audio: true,
      },
    });
    check(r);
    const taskId = r.json?.task_id || r.json?.task?.id;
    if (!taskId) throw new AdapterError('unknown', 'MiniMax 没有返回任务编号，请重试');
    return { taskId };
  },

  async pollVideo(cfg, task, http = httpRequest) {
    const r = await http({
      method: 'GET', url: `${BASE}/v2/query/video_generation/${task.taskId}`, headers: headers(cfg),
    });
    check(r);
    const t = r.json?.task || r.json || {};
    if (t.status === 'succeeded') return { status: 'succeeded', progress: 100, videoUrl: t.content?.url };
    if (t.status === 'failed' || t.status === 'cancelled') {
      return { status: 'failed', progress: 0, error: `视频生成失败${t.error?.message ? '：' + t.error.message : '，请重试'}` };
    }
    return { status: 'running', progress: t.status === 'running' ? 60 : 25 };
  },

  // 官方价（国内）：文本人民币价未查到，用国际价换算；图片 1K 约 0.14 元/张；
  // 视频 H3 768P 0.50 元/秒、Lite 768P 0.26 元/秒。
  estimateCost(cfg, { count = 1, duration = 5, inputChars = 0, outputChars = 0 } = {}) {
    if (cfg.module === 'image') return { amount: 0.14 * count, currency: 'CNY', note: '按 MiniMax 1K 图官方示例价预估' };
    if (cfg.module === 'video') {
      const perSec = cfg.model?.includes('Lite') ? 0.26 : 0.5;
      return { amount: perSec * duration, currency: 'CNY', note: '按 MiniMax 768P 官方价预估' };
    }
    const usd = (inputChars / 1.5) / 1e6 * 0.15 + (outputChars / 1.5) / 1e6 * 0.6;
    return { amount: Math.max(0.001, usd * 7.2), currency: 'CNY', note: '按 MiniMax 国际价换算预估' };
  },
};
