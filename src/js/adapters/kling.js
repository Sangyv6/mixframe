// 可灵 Kling 适配器（仅预览图+视频，无文本接口，未实测）。
// 依据 docs/research-minimax-kling.md（2026-12-12 官方文档）。
// 现行鉴权：API Key 直用 Bearer（不再 AK/SK 签 JWT）；国内域名 api-beijing.klingai.com。
// 注意：图片创建端点官方正文未抓到，下方 IMAGE_ENDPOINT 为按新接口规律的推测，待实测校正。
import { httpRequest, AdapterError, errorFromStatus } from '../http.js';
import { imageUrl, imageUrls } from './image-input.js';

const BASE = 'https://api-beijing.klingai.com';
const IMAGE_ENDPOINT = `${BASE}/image-generation/kling-image-4.0`; // 待实测

function headers(cfg) {
  if (!cfg.apiKey) throw new AdapterError('auth', '请先在设置里填写可灵 API Key');
  return { Authorization: `Bearer ${cfg.apiKey}` };
}
function check(r) {
  const code = r.json?.code;
  if (r.status < 400 && (code === 0 || code === undefined)) return;
  const msg = r.json?.message || '';
  if (code === 1102) throw new AdapterError('balance', '可灵资源包已用完或已过期，请到开放平台购买资源包', r);
  if (code === 1101) throw new AdapterError('balance', '可灵账号欠费，请充值后再试', r);
  if (code === 1103 || r.status === 403) throw new AdapterError('auth', '当前资源包无权使用该模型，请检查资源包类型', r);
  if (code === 1300 || code === 1301) throw new AdapterError('content', '内容触发平台策略，请调整提示词后重试', r);
  if (code === 1302 || code === 1303 || r.status === 429) {
    throw new AdapterError('rate_limit', '可灵限流或并发已满（并发按资源包算），稍等一会儿再试', r);
  }
  if (r.status === 401) throw new AdapterError('auth', '可灵 API Key 无效，请确认填的是开放平台的 API Key（不是网页会员）', r);
  throw errorFromStatus(r.status >= 400 ? r.status : 400, r, '可灵');
}

export const klingAdapter = {
  id: 'kling',
  name: '可灵 Kling',
  modules: ['image', 'video'],
  verified: false,
  guide: {
    name: '可灵开放平台',
    url: 'https://klingai.com/dev/api-key',
    steps: '打开可灵开放平台 → 购买 API 资源包（与网页会员不是一回事）→ 在控制台「API 密钥」新建 Key（只显示一次）→ 填到这里。可灵没有写提示词功能，提示词模块请配其他平台。',
  },
  models: {
    image: [
      { id: 'kling-image-4.0', label: 'Kling Image 4.0（端点待实测）' },
    ],
    video: [
      { id: 'kling-4.0-flash', label: 'Kling 4.0 Flash（便宜）', durations: [3, 5, 8, 10, 15, 20], aspects: ['16:9', '9:16', '1:1'] },
      { id: 'kling-4.0', label: 'Kling 4.0', durations: [3, 5, 8, 10, 15, 20, 30], aspects: ['16:9', '9:16', '1:1'] },
    ],
  },
  capabilities: { referenceImage: true, firstFrame: true, referenceImageNote: '首帧走图生视频、全能参考走 omni 接口；本地图直传与端点待实测' },

  async testConnection(cfg, http = httpRequest) {
    // 无轻量探活接口：查一个不存在的任务，401 说明 Key 不对，其余说明 Key 通。
    const r = await http({ method: 'GET', url: `${BASE}/tasks?task_ids=mixframe-probe`, headers: headers(cfg) });
    if (r.status === 401) check(r);
    return { ok: true, message: 'Key 可用（正式生成时再确认资源包）' };
  },

  // 图片为异步任务：创建后轮询到出图（端点待实测）。
  async listModels() {
    throw new AdapterError('bad_request', '可灵没有公开的模型列表接口，请用预设模型或手动填模型名');
  },

  async generateImages(cfg, { prompt, count = 1, aspect = '16:9', referenceImages = [] }, http = httpRequest) {
    const refs = imageUrls(referenceImages).slice(0, 10);
    const r = await http({
      method: 'POST', url: IMAGE_ENDPOINT, headers: headers(cfg),
      body: { prompt, n: count, settings: { aspect_ratio: aspect, resolution: '2K' },
        ...(refs.length ? { image: refs[0], images: refs } : {}) },
    });
    check(r);
    const taskId = r.json?.data?.id;
    if (!taskId) throw new AdapterError('unknown', '可灵没有返回任务编号（图片接口待实测校正）');
    for (let i = 0; i < 60; i++) {
      await new Promise(res => setTimeout(res, 4000));
      const q = await http({ method: 'GET', url: `${BASE}/tasks?task_ids=${taskId}`, headers: headers(cfg) });
      check(q);
      const item = q.json?.data?.result?.[0];
      if (item?.status === 'succeeded') {
        const images = (item.outputs || []).filter(o => o.url).map(o => ({ url: o.url }));
        if (images.length) return { images };
        throw new AdapterError('unknown', '可灵没有返回图片，请重试');
      }
      if (item?.status === 'failed') {
        throw new AdapterError('unknown', `可灵图片生成失败${item.message ? '：' + item.message : ''}`);
      }
    }
    throw new AdapterError('timeout', '可灵图片生成超时，请稍后重试');
  },

  async createVideo(cfg, { prompt, aspect, duration, referenceImages = [], firstFrame = null }, http = httpRequest) {
    const refs = imageUrls(referenceImages).slice(0, 10);
    let endpoint = `${BASE}/text-to-video/${cfg.model}`;
    let body = {
      prompt,
      settings: { duration, resolution: '720p', aspect_ratio: aspect },
      options: { watermark_info: { enabled: false } },
    };
    if (firstFrame) {
      endpoint = `${BASE}/image-to-video/${cfg.model}`;
      body = {
        contents: [
          { type: 'prompt', text: prompt },
          { type: 'first_frame', url: imageUrl(firstFrame), id: 'start' },
        ],
        settings: { duration, resolution: '720p', aspect_ratio: aspect },
        options: { watermark_info: { enabled: false } },
      };
    } else if (refs.length) {
      endpoint = `${BASE}/omni-video/${cfg.model}`;
      body = {
        contents: [
          { type: 'prompt', text: prompt },
          ...refs.map((url, i) => ({ type: 'refer_image', url, id: `ref${i + 1}` })),
        ],
        settings: { duration, resolution: '720p', aspect_ratio: aspect },
        options: { watermark_info: { enabled: false } },
      };
    }
    const r = await http({
      method: 'POST', url: endpoint, headers: headers(cfg), body,
    });
    check(r);
    const taskId = r.json?.data?.id;
    if (!taskId) throw new AdapterError('unknown', '可灵没有返回任务编号，请重试');
    return { taskId };
  },

  async pollVideo(cfg, task, http = httpRequest) {
    const r = await http({
      method: 'GET', url: `${BASE}/tasks?task_ids=${task.taskId}`, headers: headers(cfg),
    });
    check(r);
    const item = r.json?.data?.result?.[0];
    if (!item) return { status: 'running', progress: 25 };
    if (item.status === 'succeeded' || item.status === 'succeed') {
      const out = (item.outputs || []).find(o => o.type === 'video') || item.outputs?.[0];
      return { status: 'succeeded', progress: 100, videoUrl: out?.url };
    }
    if (item.status === 'failed') {
      return { status: 'failed', progress: 0, error: `视频生成失败${item.message ? '：' + item.message : '，请重试'}` };
    }
    return { status: 'running', progress: item.status === 'processing' ? 60 : 25 };
  },

  // 可灵积分制：720p Flash 0.6 积分/秒、4.0 1.0 积分/秒；图片 2K 16 积分/张。
  // 积分与人民币换算取决于资源包，账本按积分粗估人民币并标注。
  estimateCost(cfg, { count = 1, duration = 5 } = {}) {
    if (cfg.module === 'image') {
      return { amount: 16 * count * 0.1, currency: 'CNY', note: `约 ${16 * count} 积分，人民币以资源包为准（按 0.1 元/积分粗估）` };
    }
    const perSec = cfg.model?.includes('flash') ? 0.6 : 1.0;
    const points = perSec * duration;
    return { amount: points * 0.1, currency: 'CNY', note: `约 ${points.toFixed(1)} 积分，人民币以资源包为准（按 0.1 元/积分粗估）` };
  },
};
