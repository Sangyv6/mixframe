// Meta Muse 适配器（一把 Model API Key 三环节，未用真实 Key 实测）。
// 依据 dev.meta.ai 官方文档（2026-12-21 核对）：
// - 文本：POST https://api.meta.ai/v1/chat/completions（OpenAI 兼容），Bearer 鉴权
//   muse-spark-1.3 / muse-wonder-1.0 / muse-ember-1.1，均支持看图
// - 图片：POST /v1/images/generations 与 /v1/images/edits（muse-image-2.0，base64 返回）
// - 视频：POST /v1/videos 建任务，GET /v1/videos/{id} 轮询，
//   GET /v1/videos/{id}/content 带鉴权下载 MP4（muse-video-2.0，4-30 秒，720p）
// 注意：这是 Meta Model API 开发者账号的 Key，与 Muse App 订阅不是一回事，
// 需单独开通并绑卡按量付费，且有地区限制。
import { httpRequest, AdapterError, errorFromStatus } from '../http.js';
import { imageUrl, imageUrls } from './image-input.js';
import { fetchModelIds, filterModels } from './model-list.js';

const BASE = 'https://api.meta.ai/v1';
const SIZES = { '16:9': '1280x720', '9:16': '720x1280', '1:1': '1024x1024' };

function headers(cfg) {
  if (!cfg.apiKey) throw new AdapterError('auth', '请先在设置里填写 Meta Model API Key');
  return { Authorization: `Bearer ${cfg.apiKey}` };
}
function check(r) {
  if (r.status < 400) return;
  const msg = r.json?.error?.message || '';
  if (r.status === 401 || r.status === 403) {
    throw new AdapterError('auth', 'Meta API Key 不对、无权限或所在地区未开放，请到 dev.meta.ai 核对账号与地区', r);
  }
  if (r.status === 402 || /billing|payment|insufficient/i.test(msg)) {
    throw new AdapterError('balance', 'Meta Model API 未绑卡或余额不足，请到 dev.meta.ai 查看账单', r);
  }
  if (/content_policy/i.test(r.json?.error?.code || '')) {
    throw new AdapterError('bad_request', '内容被 Meta 安全审核拦截，请改提示词或换参考图', r);
  }
  throw errorFromStatus(r.status, r, 'Meta Muse');
}

export const metaAdapter = {
  id: 'meta',
  name: 'Meta Muse',
  modules: ['text', 'image', 'video'],
  verified: false,
  guide: {
    name: 'Meta Model API',
    url: 'https://dev.meta.ai',
    steps: '打开 dev.meta.ai → 开通 Model API 并绑卡（与 Muse App 订阅分开计费，有地区限制）→ 创建 API Key → 填到这里。一把 Key 可用于提示词、预览图、视频三个模块。',
  },
  models: {
    text: [
      { id: 'muse-spark-1.3', label: 'muse-spark-1.3（推荐）' },
      { id: 'muse-wonder-1.0', label: 'muse-wonder-1.0（最强，贵）' },
      { id: 'muse-ember-1.1', label: 'muse-ember-1.1（便宜快）' },
    ],
    image: [
      { id: 'muse-image-2.0', label: 'muse-image-2.0（最新）' },
      { id: 'muse-image-1.0', label: 'muse-image-1.0' },
    ],
    video: [
      { id: 'muse-video-2.0', label: 'muse-video-2.0（带声音）', durations: [4, 5, 8, 10, 15, 20, 30], aspects: ['16:9', '9:16', '1:1'] },
    ],
  },
  capabilities: {
    referenceImage: true, firstFrame: true, visionText: true,
    referenceImageNote: '参考图/首帧支持 Base64 与公网 URL；视频单段最长 30 秒（未实测）',
  },

  async testConnection(cfg, http = httpRequest) {
    const r = await http({ method: 'GET', url: `${BASE}/models`, headers: headers(cfg) });
    check(r);
    return { ok: true, message: '连接成功，Key 可用' };
  },

  async listModels(cfg, module, http = httpRequest) {
    return filterModels(await fetchModelIds(http, `${BASE}/models`, headers(cfg), check), module);
  },

  async generateText(cfg, messages, http = httpRequest) {
    const r = await http({
      method: 'POST', url: `${BASE}/chat/completions`, headers: headers(cfg),
      body: { model: cfg.model || 'muse-spark-1.3', messages },
    });
    check(r);
    const text = r.json?.choices?.[0]?.message?.content;
    if (!text) throw new AdapterError('unknown', 'Meta Muse 返回了空内容，请重试或换一个模型');
    return {
      text: text.trim(),
      usage: {
        inputTokens: r.json?.usage?.prompt_tokens ?? null,
        outputTokens: r.json?.usage?.completion_tokens ?? null,
      },
    };
  },

  async generateImages(cfg, { prompt, count = 1, aspect = '16:9', referenceImages = [] }, http = httpRequest) {
    const refs = imageUrls(referenceImages).slice(0, 10);
    const tagged = refs.length
      ? `参考 ${refs.map((_, i) => `@Image${i + 1}`).join('、')} 的色调、风格与元素（不要原样复刻）：${prompt}`
      : prompt;
    const r = await http({
      method: 'POST',
      url: `${BASE}/images/${refs.length ? 'edits' : 'generations'}`,
      headers: headers(cfg),
      body: {
        model: cfg.model || 'muse-image-2.0', prompt: tagged, n: count,
        size: SIZES[aspect] || '1024x1024',
        response_format: 'b64_json', output_format: 'png',
        ...(refs.length ? { images: refs.map(url => ({ image_url: url })) } : {}),
      },
    });
    check(r);
    const images = (r.json?.data || []).map(d => ({
      url: d.url || `data:image/png;base64,${d.b64_json}`,
    })).filter(im => im.url && !im.url.endsWith('undefined'));
    if (!images.length) throw new AdapterError('unknown', 'Meta Muse 没有返回图片，请重试');
    return { images };
  },

  async createVideo(cfg, { prompt, aspect, duration, referenceImages = [], firstFrame = null }, http = httpRequest) {
    const refs = firstFrame ? [imageUrl(firstFrame)] : imageUrls(referenceImages).slice(0, 20);
    const tagged = firstFrame
      ? `以 @Image1 为首帧画面开始：${prompt}`
      : refs.length
        ? `参考 ${refs.map((_, i) => `@Image${i + 1}`).join('、')} 的风格与元素（不要原样复刻）：${prompt}`
        : prompt;
    const r = await http({
      method: 'POST', url: `${BASE}/videos`, headers: headers(cfg),
      body: {
        model: cfg.model || 'muse-video-2.0', prompt: tagged,
        duration, ratio: aspect, resolution: '720p',
        ...(refs.length ? { reference_images: refs.map(url => ({ image_url: url })) } : {}),
      },
    });
    check(r);
    if (!r.json?.id) throw new AdapterError('unknown', 'Meta Muse 没有返回视频任务，请重试');
    return { taskId: r.json.id };
  },

  async pollVideo(cfg, task, http = httpRequest) {
    const r = await http({ method: 'GET', url: `${BASE}/videos/${task.taskId}`, headers: headers(cfg) });
    check(r);
    const status = r.json?.status;
    if (status === 'completed') {
      return {
        status: 'succeeded', progress: 100,
        videoUrl: `${BASE}/videos/${task.taskId}/content`,
        needsAuth: true, // 下载需带 Bearer 鉴权，由本地命令带 Key 下载
      };
    }
    if (status === 'failed') {
      const code = r.json?.error?.code || '';
      return {
        status: 'failed', progress: 100,
        error: /content_policy/i.test(code)
          ? '内容被 Meta 安全审核拦截，请改提示词或换参考图'
          : 'Meta Muse 视频生成失败，请重试',
      };
    }
    return { status: 'running', progress: r.json?.progress ?? 50 };
  },

  // 官方价（美元）：Spark 输入1.25/输出4.25，Wonder 4/20，Ember 0.07/0.35（每百万 token）；
  // 图片 $0.01/张；视频 $0.08/秒。按汇率约 7.2 折人民币预估，以平台账单为准。
  estimateCost(cfg, { count = 1, duration = 10, inputChars = 0, outputChars = 0 } = {}) {
    const model = cfg.model || '';
    const fx = 7.2;
    if (model.startsWith('muse-video')) {
      return { amount: duration * 0.08 * fx, currency: 'CNY', note: '按 $0.08/秒预估（约 ¥5.8/10秒）' };
    }
    if (model.startsWith('muse-image')) {
      return { amount: count * 0.01 * fx, currency: 'CNY', note: '按 $0.01/张预估' };
    }
    const [inP, outP] = model.includes('wonder') ? [4, 20]
      : model.includes('ember') ? [0.07, 0.35] : [1.25, 4.25];
    const amount = ((inputChars / 1.5) / 1e6 * inP + (outputChars / 1.5) / 1e6 * outP) * fx;
    return { amount: Math.max(0.001, amount), currency: 'CNY', note: '按 Meta 官方美元价折算预估' };
  },
};
