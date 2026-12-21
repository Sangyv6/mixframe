// 火山方舟适配器（一把 Key 三环节，未实测）。
// 依据 docs/research-volc-bailian.md（2026-12-12 官方文档）。
import { httpRequest, AdapterError, errorFromStatus, extractMessage } from '../http.js';
import { imageUrl, imageUrls } from './image-input.js';
import { fetchModelIds, filterModels } from './model-list.js';

const BASE = 'https://ark.cn-beijing.volces.com/api/v3';

function headers(cfg) {
  if (!cfg.apiKey) throw new AdapterError('auth', '请先在设置里填写火山方舟 API Key');
  return { Authorization: `Bearer ${cfg.apiKey}` };
}
function check(r) {
  if (r.status < 400) return;
  const code = r.json?.error?.code || '';
  const msg = extractMessage(r);
  if (/SensitiveContent/i.test(code)) {
    throw new AdapterError('content', '内容被平台审核拦截，请调整提示词后重试', r);
  }
  if (/AccountOverdue/i.test(code)) throw new AdapterError('balance', '火山方舟账号欠费，请充值后再试', r);
  if (r.status === 403) {
    throw new AdapterError('auth', `没有权限：请确认模型已在火山方舟控制台「开通管理」开通（视频模型开通需余额大于 200 元等条件）${msg ? '（' + msg + '）' : ''}`, r);
  }
  throw errorFromStatus(r.status, r, '火山方舟');
}

// 画幅 -> 像素尺寸（1K 档，官方映射思路；待实测）
const SIZES = { '16:9': '1424x800', '9:16': '800x1424', '1:1': '1024x1024' };

export const volcengineAdapter = {
  id: 'volcengine',
  name: '火山方舟（豆包）',
  modules: ['text', 'image', 'video'],
  verified: false,
  guide: {
    name: '火山方舟控制台',
    url: 'https://ark.volcengine.com/region:cn-beijing/apiKey',
    steps: '打开火山方舟 → 先在「开通管理」开通要用的模型（视频模型开通需余额大于 200 元等条件）→ 在 API Key 管理创建 Key → 填到这里。',
  },
  models: {
    text: [
      { id: 'doubao-seed-2-1-lite-260915', label: 'Doubao Seed 2.1 Lite（便宜）' },
      { id: 'doubao-seed-2-1-turbo-260628', label: 'Doubao Seed 2.1 Turbo' },
      { id: 'doubao-seed-2-1-pro-260915', label: 'Doubao Seed 2.1 Pro' },
    ],
    image: [
      { id: 'doubao-seedream-5-0-flash-260915', label: 'Seedream 5.0 Flash（便宜）' },
      { id: 'doubao-seedream-5-5-261028', label: 'Seedream 5.5' },
      { id: 'doubao-seedream-4-0-260415', label: 'Seedream 4.0' },
    ],
    video: [
      { id: 'doubao-seedance-2-0-fast-260128', label: 'Seedance 2.0 Fast', durations: [4, 5, 8, 10, 12, 15], aspects: ['16:9', '9:16', '1:1'] },
      { id: 'doubao-seedance-2-0-260128', label: 'Seedance 2.0', durations: [4, 5, 8, 10, 12, 15], aspects: ['16:9', '9:16', '1:1'] },
      { id: 'doubao-seedance-2-5-260628', label: 'Seedance 2.5', durations: [4, 5, 8, 10, 15, 20, 30], aspects: ['16:9', '9:16', '1:1'] },
    ],
  },
  capabilities: { referenceImage: true, firstFrame: true, visionText: true, referenceImageNote: '参考图/首帧支持公网 URL 与 Base64 直传（未实测）' },

  async testConnection(cfg, http = httpRequest) {
    const r = await http({
      method: 'POST', url: `${BASE}/chat/completions`, headers: headers(cfg),
      body: { model: cfg.model || 'doubao-seed-2-1-lite-260915', messages: [{ role: 'user', content: '你好' }], max_tokens: 1 },
    });
    check(r);
    return { ok: true, message: '连接成功' };
  },

  async listModels(cfg, module, http = httpRequest) {
    return filterModels(await fetchModelIds(http, `${BASE}/models`, headers(cfg), check), module);
  },

  async generateText(cfg, messages, http = httpRequest) {
    const r = await http({
      method: 'POST', url: `${BASE}/chat/completions`, headers: headers(cfg),
      body: { model: cfg.model, messages, stream: false },
    });
    check(r);
    const text = r.json?.choices?.[0]?.message?.content;
    if (!text) throw new AdapterError('unknown', '火山方舟返回了空内容，请重试');
    return {
      text: text.trim(),
      usage: { inputTokens: r.json?.usage?.prompt_tokens ?? null, outputTokens: r.json?.usage?.completion_tokens ?? null },
    };
  },

  // Seedream 无 n 参数：多张靠多次请求（串行，避免并发限流）。
  async generateImages(cfg, { prompt, count = 1, aspect = '16:9', referenceImages = [] }, http = httpRequest) {
    const refs = imageUrls(referenceImages).slice(0, 10);
    const images = [];
    for (let i = 0; i < count; i++) {
      const r = await http({
        method: 'POST', url: `${BASE}/images/generations`, headers: headers(cfg),
        body: { model: cfg.model, prompt, size: SIZES[aspect] || '1024x1024', response_format: 'url', watermark: false,
          ...(refs.length ? { image: refs.length === 1 ? refs[0] : refs } : {}) },
      });
      check(r);
      const url = r.json?.data?.[0]?.url;
      if (!url) throw new AdapterError('unknown', '火山方舟没有返回图片，请重试');
      images.push({ url });
    }
    return { images };
  },

  async createVideo(cfg, { prompt, aspect, duration, referenceImages = [], firstFrame = null }, http = httpRequest) {
    const content = [{ type: 'text', text: prompt }];
    if (firstFrame) {
      content.push({ type: 'image_url', image_url: { url: imageUrl(firstFrame) }, role: 'first_frame' });
    } else {
      for (const url of imageUrls(referenceImages).slice(0, 9)) {
        content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' });
      }
    }
    const r = await http({
      method: 'POST', url: `${BASE}/contents/generations/tasks`, headers: headers(cfg),
      body: {
        model: cfg.model,
        content,
        resolution: '720p', ratio: firstFrame ? 'adaptive' : aspect, duration,
        generate_audio: true, watermark: false,
      },
    });
    check(r);
    if (!r.json?.id) throw new AdapterError('unknown', '火山方舟没有返回任务编号，请重试');
    return { taskId: r.json.id };
  },

  async pollVideo(cfg, task, http = httpRequest) {
    const r = await http({
      method: 'GET', url: `${BASE}/contents/generations/tasks/${task.taskId}`, headers: headers(cfg),
    });
    check(r);
    const s = r.json?.status;
    if (s === 'succeeded') return { status: 'succeeded', progress: 100, videoUrl: r.json?.content?.video_url };
    if (s === 'failed' || s === 'cancelled' || s === 'expired') {
      const code = r.json?.error?.code || '';
      return { status: 'failed', progress: 0, error: /SensitiveContent/i.test(code)
        ? '生成内容被平台审核拦截，请调整提示词后重试'
        : `视频生成失败${r.json?.error?.message ? '：' + r.json.error.message : ''}` };
    }
    return { status: 'running', progress: s === 'running' ? 60 : 25 };
  },

  // 官方价（2026-12-11）：文本 lite 0.8/2.7 元每百万 token；图片 flash 约 0.12 元/张；
  // 视频按 token 计费，官方折合 2.0 720p 约 0.99 元/秒、fast/mini 更低，粗估 0.7 元/秒。
  estimateCost(cfg, { count = 1, duration = 5, inputChars = 0, outputChars = 0 } = {}) {
    if (cfg.module === 'image') return { amount: 0.12 * count, currency: 'CNY', note: '按 Seedream 官方价预估' };
    if (cfg.module === 'video') return { amount: 0.7 * duration, currency: 'CNY', note: '按 Seedance 720p 官方折合价预估，实际按 token 计费' };
    const amount = (inputChars / 1.5) / 1e6 * 0.8 + (outputChars / 1.5) / 1e6 * 2.7;
    return { amount: Math.max(0.001, amount), currency: 'CNY', note: '按豆包 Lite 官方价预估' };
  },
};
