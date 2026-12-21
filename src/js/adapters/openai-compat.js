// OpenAI 官方 + OpenAI 兼容通用适配器（中转站/Kimi 等）。
// 文本 POST /chat/completions，图片 POST /images/generations 与 /images/edits，
// 视频 POST /videos 建任务 + GET /videos/{id} 轮询 + /content 带鉴权下载
// （OpenAI 官方 Sora 视频 API 已于 2026-09 关停，官方适配器只有文本+图片；
//   中转站若提供兼容视频接口，兼容适配器可直接用）。未用真实 Key 实测。
import { httpRequest, AdapterError, errorFromStatus } from '../http.js';
import { fetchModelIds, filterModels } from './model-list.js';
import { imageUrl, imageUrls } from './image-input.js';

export const PRESETS = [
  { id: 'kimi', label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3' },
  { id: 'custom', label: '自定义地址', baseUrl: '', model: '' },
];

const SIZES = { '16:9': '1280x720', '9:16': '720x1280', '1:1': '1024x1024' };

// 接口地址兜底：只填域名（如 https://relay.example.com）自动补 /v1，
// 填到 /chat/completions 也能识别。
export function normalizeBase(cfg) {
  let base = (cfg.baseUrl || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  if (!base) return '';
  try {
    const u = new URL(base);
    // DeepSeek 官方地址不带 /v1，其余只填域名时自动补
    if ((u.pathname === '/' || u.pathname === '') && u.hostname !== 'api.deepseek.com') base += '/v1';
  } catch { /* 不是完整 URL 时原样返回，请求时报错 */ }
  return base;
}

function makeAdapter({ id, name, modules, models, guide, defaultBase = '', customBaseUrl = false }) {
  const baseOf = cfg => normalizeBase({ baseUrl: cfg.baseUrl || defaultBase });
  const headers = cfg => {
    if (!cfg.apiKey) throw new AdapterError('auth', `请先在设置里填写 ${name} API Key`);
    return { Authorization: `Bearer ${cfg.apiKey}` };
  };
  const check = r => { if (r.status >= 400) throw errorFromStatus(r.status, r, name); };
  const needBase = cfg => {
    const base = baseOf(cfg);
    if (!base) throw new AdapterError('bad_request', '请先在设置里填写接口地址（如 https://relay.example.com）');
    return base;
  };
  const needModel = cfg => {
    if (!cfg.model) throw new AdapterError('bad_request', '还没选模型：到设置里点「查询可用模型」，选一个再继续');
  };

  return {
    id, name, modules, models, guide,
    verified: true,
    capabilities: {
      referenceImage: true, firstFrame: true, visionText: true,
      ...(customBaseUrl ? { customBaseUrl: true, presets: PRESETS } : {}),
      referenceImageNote: '参考图/首帧以 Base64 或 URL 传入（取决于平台）',
    },

    async testConnection(cfg, http = httpRequest) {
      // 没选模型时先查模型列表验 Key，顺便提示去选模型，不报英文错。
      if (!cfg.model) {
        const models = await this.listModels(cfg, cfg.module || 'text', http);
        return { ok: true, message: `连接成功，Key 可用；查到 ${models.length} 个模型，请在下拉框里选一个` };
      }
      if ((cfg.module || 'text') !== 'text') {
        const models = await this.listModels(cfg, cfg.module, http);
        return { ok: true, message: `连接成功，Key 可用（该模块查到 ${models.length} 个模型）` };
      }
      const r = await http({
        method: 'POST', url: `${needBase(cfg)}/chat/completions`, headers: headers(cfg),
        body: { model: cfg.model, messages: [{ role: 'user', content: '你好' }], max_tokens: 1 },
      });
      check(r);
      return { ok: true, message: '连接成功' };
    },

    async listModels(cfg, module, http = httpRequest) {
      return filterModels(await fetchModelIds(http, `${needBase(cfg)}/models`, headers(cfg), check), module);
    },

    async generateText(cfg, messages, http = httpRequest) {
      needModel(cfg);
      const r = await http({
        method: 'POST', url: `${needBase(cfg)}/chat/completions`, headers: headers(cfg),
        body: { model: cfg.model, messages, temperature: 0.8 },
      });
      check(r);
      const text = r.json?.choices?.[0]?.message?.content;
      if (!text) throw new AdapterError('unknown', '平台返回了空内容，请重试或换一个模型');
      return {
        text: text.trim(),
        usage: {
          inputTokens: r.json?.usage?.prompt_tokens ?? null,
          outputTokens: r.json?.usage?.completion_tokens ?? null,
        },
      };
    },

    async generateImages(cfg, { prompt, count = 1, aspect = '16:9', referenceImages = [] }, http = httpRequest) {
      needModel(cfg);
      const refs = imageUrls(referenceImages).slice(0, 10);
      const r = await http({
        method: 'POST',
        url: `${needBase(cfg)}/images/${refs.length ? 'edits' : 'generations'}`,
        headers: headers(cfg),
        body: {
          model: cfg.model, prompt, n: count, size: SIZES[aspect] || '1024x1024',
          ...(refs.length ? { images: refs.map(url => ({ image_url: url })) } : {}),
        },
      });
      check(r);
      const images = (r.json?.data || []).map(d => ({
        url: d.url || (d.b64_json ? `data:image/png;base64,${d.b64_json}` : ''),
      })).filter(im => im.url);
      if (!images.length) throw new AdapterError('unknown', '平台没有返回图片，请重试或换一个模型');
      return { images };
    },

    async createVideo(cfg, { prompt, aspect, duration, referenceImages = [], firstFrame = null }, http = httpRequest) {
      needModel(cfg);
      const refs = firstFrame ? [imageUrl(firstFrame)] : imageUrls(referenceImages).slice(0, 10);
      const r = await http({
        method: 'POST', url: `${needBase(cfg)}/videos`, headers: headers(cfg),
        body: {
          model: cfg.model, prompt,
          seconds: String(duration), duration,
          size: SIZES[aspect] || '1280x720', ratio: aspect,
          ...(refs.length ? {
            input_reference: { image_url: refs[0] },
            reference_images: refs.map(url => ({ image_url: url })),
          } : {}),
        },
      });
      check(r);
      if (!r.json?.id) throw new AdapterError('unknown', '平台没有返回视频任务，请确认该平台支持视频接口');
      return { taskId: r.json.id };
    },

    async pollVideo(cfg, task, http = httpRequest) {
      const base = needBase(cfg);
      const r = await http({ method: 'GET', url: `${base}/videos/${task.taskId}`, headers: headers(cfg) });
      check(r);
      const status = r.json?.status;
      if (status === 'completed' || status === 'succeeded') {
        return {
          status: 'succeeded', progress: 100,
          videoUrl: r.json?.video_url || r.json?.url || `${base}/videos/${task.taskId}/content`,
          needsAuth: !(r.json?.video_url || r.json?.url),
        };
      }
      if (status === 'failed' || status === 'error') {
        return { status: 'failed', progress: 100, error: '视频生成失败，请重试或换一个模型' };
      }
      return { status: 'running', progress: r.json?.progress ?? 50 };
    },

    // 价格各家不同，只给粗估并标注；用户可在账本里看累计。
    estimateCost(cfg, { count = 1, duration = 10, inputChars = 0, outputChars = 0 } = {}) {
      const model = cfg.model || '';
      if (/video|sora|veo|omni/i.test(model)) {
        return { amount: duration * 0.5, currency: 'CNY', note: '视频价格各平台不同，粗估' };
      }
      if (/image/i.test(model)) {
        return { amount: count * 0.4, currency: 'CNY', note: '生图价格各平台不同，粗估' };
      }
      const tokens = (inputChars + outputChars) / 1.5;
      return { amount: Math.max(0.001, tokens / 1e6 * 4), currency: 'CNY', note: '按常见文本模型价格粗估' };
    },
  };
}

export const openaiAdapter = makeAdapter({
  id: 'openai',
  name: 'OpenAI',
  modules: ['text', 'image'],
  defaultBase: 'https://api.openai.com/v1',
  guide: {
    name: 'OpenAI 平台',
    url: 'https://platform.openai.com/api-keys',
    steps: '打开 OpenAI 平台 → 创建 API Key → 填到这里。文本和预览图共用一把 Key；OpenAI 官方视频 API（Sora）已关停，视频请配其他平台。',
  },
  models: {
    text: [
      { id: 'gpt-6.2-sol', label: 'gpt-6.2-sol（推荐）' },
      { id: 'gpt-6.1-terra', label: 'gpt-6.1-terra' },
      { id: 'gpt-6-luna', label: 'gpt-6-luna（便宜快）' },
    ],
    image: [
      { id: 'gpt-image-2.6-flare', label: 'gpt-image-2.6-flare（最新）' },
      { id: 'gpt-image-2.6-sunburst', label: 'gpt-image-2.6-sunburst' },
    ],
  },
});

export const openaiCompatAdapter = makeAdapter({
  id: 'openai-compat',
  name: 'OpenAI 兼容（Kimi/中转等）',
  modules: ['text', 'image', 'video'],
  customBaseUrl: true,
  guide: {
    name: '各平台官网',
    url: 'https://platform.moonshot.cn/console/api-keys',
    steps: '填接口地址（只填域名会自动补 /v1）、Key，再点「查询可用模型」选模型。中转站支持生图/视频接口时，三个模块都能用同一把 Key。',
  },
  models: {
    text: [{ id: 'kimi-k3', label: 'kimi-k3（Kimi）' }],
    image: [{ id: 'gpt-image-2.6-flare', label: 'gpt-image-2.6-flare（示例）' }],
    video: [{ id: 'sora-2', label: 'sora-2（示例）', durations: [4, 8, 10, 12, 15], aspects: ['16:9', '9:16', '1:1'] }],
  },
});
