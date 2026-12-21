// Google Gemini 适配器（一把 Key 三环节，未实测）。
// 依据 docs/research-gemini-openai.md（2026-12-12 官方文档）：
// 三环节统一走 Interactions API POST /v1beta/interactions，头 x-goog-api-key。
// Veo/Imagen 已在 Gemini API 关停：视频用 Gemini Omni Flash（同步返回 base64 MP4），
// 图片用 Nano Banana 系列。响应统一解析 steps[]（精确结构待实测，解析做了多路兜底）。
import { httpRequest, AdapterError, errorFromStatus, looksLikeBalance } from '../http.js';
import { geminiImageBlock } from './image-input.js';
import { filterModels } from './model-list.js';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';

function headers(cfg) {
  if (!cfg.apiKey) throw new AdapterError('auth', '请先在设置里填写 Gemini API Key');
  return { 'x-goog-api-key': cfg.apiKey, 'Api-Revision': '2026-05-20' };
}

function check(r) {
  if (r.status < 400) return;
  const msg = r.json?.error?.message || '';
  if (r.status === 429 && looksLikeBalance(msg)) {
    throw new AdapterError('balance', 'Gemini 配额或预付费余额已用完，请到 Google AI Studio 查看', r);
  }
  if (r.status === 503 || /high demand|overloaded|temporarily unavailable/i.test(msg)) {
    throw new AdapterError('rate_limit', 'Gemini 当前太忙（官方高负载），Key 和连接没问题，稍后再试或换一个模型', r);
  }
  if (r.status === 429) {
    throw new AdapterError('rate_limit', 'Gemini 触发限流或配额上限，稍后再试，或到 Google AI Studio 查看配额', r);
  }
  if (r.status === 404) {
    throw new AdapterError('bad_request', '模型不存在或已关停，请在设置里换一个模型名（可手动填写最新模型）', r);
  }
  throw errorFromStatus(r.status, r, 'Gemini');
}

// 从 steps[] 里找 model_output 的 content 块；兼容 SDK 便捷字段。
function outputBlocks(json) {
  const blocks = [];
  for (const step of json?.steps || []) {
    if (step.type === 'model_output') blocks.push(...(step.content || []));
  }
  return blocks;
}

export const geminiAdapter = {
  id: 'gemini',
  name: 'Google Gemini',
  modules: ['text', 'image', 'video'],
  verified: false,
  guide: {
    name: 'Google AI Studio',
    url: 'https://aistudio.google.com/api-keys',
    steps: '打开 Google AI Studio → 创建 API Key → 填到这里。生图/生视频需付费层，文本有免费层。',
  },
  models: {
    text: [
      { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash（推荐）' },
      { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite（省钱）' },
    ],
    image: [
      { id: 'gemini-nano-banana-3', label: 'gemini-nano-banana-3（最新）' },
      { id: 'gemini-3.1-flash-lite-image', label: 'gemini-3.1-flash-lite-image（快/便宜）' },
    ],
    video: [
      { id: 'gemini-omni-1.2-flash', label: 'gemini-omni-1.2-flash（Omni）', durations: [3, 5, 8, 10, 12, 15], aspects: ['16:9', '9:16'] },
    ],
  },
  capabilities: { referenceImage: true, firstFrame: true, visionText: true, referenceImageNote: '参考图/首帧以 Base64 混排输入（视频最多 6 张，未实测）' },

  async testConnection(cfg, http = httpRequest) {
    // 只查模型列表验 Key，不占用生成：模型高负载时也不会误报连接失败。
    const r = await http({
      method: 'GET', url: 'https://generativelanguage.googleapis.com/v1beta/models',
      headers: headers(cfg),
    });
    if (r.status === 400 || r.status === 401 || r.status === 403) {
      throw new AdapterError('auth', 'Gemini API Key 不对或无权限，请到 Google AI Studio 核对', r);
    }
    check(r);
    return { ok: true, message: '连接成功，Key 可用' };
  },

  async listModels(cfg, module, http = httpRequest) {
    const r = await http({
      method: 'GET', url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
      headers: headers(cfg),
    });
    check(r);
    const ids = (r.json?.models || [])
      .map(m => (m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
    return filterModels(ids, module);
  },

  async generateText(cfg, messages, http = httpRequest) {
    // system_instruction 字段待实测，先把系统提示拼进输入文本（稳妥）。
    const parts = [];
    const texts = [];
    for (const m of messages) {
      if (Array.isArray(m.content)) {
        for (const c of m.content) {
          if (c.type === 'text') texts.push(c.text);
          else if (c.type === 'image_url') {
            const block = geminiImageBlock(c.image_url?.url);
            if (block) parts.push(block);
          }
        }
      } else texts.push(m.content);
    }
    const r = await http({
      method: 'POST', url: ENDPOINT, headers: headers(cfg),
      body: { model: cfg.model, input: [{ type: 'text', text: texts.join('\n\n') }, ...parts] },
    });
    check(r);
    const out = r.json?.output_text
      || outputBlocks(r.json).filter(b => b.type === 'text').map(b => b.text).join('');
    if (!out) throw new AdapterError('unknown', 'Gemini 返回了空内容，请重试');
    return { text: out.trim(), usage: { inputTokens: null, outputTokens: null } };
  },

  async generateImages(cfg, { prompt, count = 1, aspect = '16:9', referenceImages = [] }, http = httpRequest) {
    const refBlocks = referenceImages.map(geminiImageBlock).filter(Boolean).slice(0, 6);
    const images = [];
    for (let i = 0; i < count; i++) {
      const r = await http({
        method: 'POST', url: ENDPOINT, headers: headers(cfg),
        body: {
          model: cfg.model,
          input: refBlocks.length ? [{ type: 'text', text: prompt }, ...refBlocks] : prompt,
          response_format: { type: 'image', aspect_ratio: aspect, image_size: '1K' },
        },
      });
      check(r);
      const block = outputBlocks(r.json).find(b => b.type === 'image');
      const data = block?.data || r.json?.output_image?.data;
      if (!data) throw new AdapterError('unknown', 'Gemini 没有返回图片，请重试');
      images.push({ url: `data:${block?.mime_type || 'image/png'};base64,${data}` });
    }
    return { images };
  },

  // Omni 是同步长请求：createVideo 内完成生成，pollVideo 直接返回结果。
  async createVideo(cfg, { prompt, aspect, duration, referenceImages = [], firstFrame = null }, http = httpRequest) {
    if (aspect === '1:1') {
      throw new AdapterError('bad_request', 'Gemini Omni 视频只支持 16:9 和 9:16，请换个画幅或换视频平台');
    }
    const imgBlocks = (firstFrame ? [firstFrame] : referenceImages)
      .map(geminiImageBlock).filter(Boolean).slice(0, 6);
    const input = imgBlocks.length
      ? [{ type: 'text', text: firstFrame ? `以所给图片为首帧，${prompt}` : prompt }, ...imgBlocks]
      : prompt;
    const r = await http({
      method: 'POST', url: ENDPOINT, headers: headers(cfg),
      body: {
        model: cfg.model, input,
        response_format: { type: 'video', aspect_ratio: aspect, duration: `${duration}s` },
      },
    });
    check(r);
    const block = outputBlocks(r.json).find(b => b.type === 'video');
    const data = block?.data || r.json?.output_video?.data;
    if (!data) throw new AdapterError('unknown', 'Gemini 没有返回视频数据，请重试');
    return { taskId: r.json?.id || 'gemini-sync', videoUrl: `data:video/mp4;base64,${data}` };
  },

  async pollVideo(cfg, task) {
    return { status: 'succeeded', progress: 100, videoUrl: task.videoUrl };
  },

  // 官方价（2026-12-12，USD）：文本 flash 输入 $0.75/输出 $3.75 每 1M；
  // 1K 图约 $0.0336/张；Omni 720p 约 $0.07/秒。按 1 USD ≈ 7.2 CNY 粗估。
  estimateCost(cfg, { count = 1, duration = 10, inputChars = 0, outputChars = 0 } = {}) {
    const usd = cfg.module === 'image' ? 0.0336 * count
      : cfg.module === 'video' ? 0.07 * duration
      : (inputChars / 1.5) / 1e6 * 0.75 + (outputChars / 1.5) / 1e6 * 3.75;
    return { amount: usd * 7.2, currency: 'CNY', note: '按 Gemini 官方价换算预估' };
  },
};
