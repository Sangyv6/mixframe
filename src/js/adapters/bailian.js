// 阿里百炼适配器（一把 Key 三环节，未实测）。
// 依据 docs/research-volc-bailian.md（2026-12-12 官方文档）。
// 默认走旧域名 dashscope.aliyuncs.com（免 WorkspaceId，待实测新模型支持情况）；
// 用户填了业务空间 ID 时改走专属域名。
import { httpRequest, AdapterError, errorFromStatus, extractMessage } from '../http.js';
import { imageUrl, imageUrls } from './image-input.js';
import { fetchModelIds, filterModels } from './model-list.js';

function hosts(cfg) {
  const ws = (cfg.workspaceId || '').trim();
  if (ws) {
    return {
      compat: `https://${ws}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`,
      native: `https://${ws}.cn-beijing.maas.aliyuncs.com/api/v1`,
    };
  }
  return {
    compat: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    native: 'https://dashscope.aliyuncs.com/api/v1',
  };
}
function headers(cfg, extra = {}) {
  if (!cfg.apiKey) throw new AdapterError('auth', '请先在设置里填写阿里百炼 API Key');
  return { Authorization: `Bearer ${cfg.apiKey}`, ...extra };
}
function check(r) {
  if (r.status < 400) return;
  const code = r.json?.error?.code || r.json?.code || '';
  const msg = extractMessage(r);
  if (/DataInspectionFailed|data_inspection_failed/i.test(code)) {
    throw new AdapterError('content', '内容被平台审核拦截，请调整提示词后重试', r);
  }
  if (/Arrearage/i.test(code) || /good standing/i.test(msg)) {
    throw new AdapterError('balance', '阿里云账号欠费或余额不足，请充值后再试', r);
  }
  if (r.status === 401) {
    throw new AdapterError('auth', 'API Key 无效，或 Key 与地域不匹配（请确认在北京地域创建 Key）', r);
  }
  if (r.status === 403) {
    throw new AdapterError('auth', `没有权限：请确认已开通阿里百炼服务、模型可用${msg ? '（' + msg + '）' : ''}`, r);
  }
  throw errorFromStatus(r.status, r, '阿里百炼');
}

const SIZES = { '16:9': '1664x936', '9:16': '936x1664', '1:1': '1024x1024' };

export const bailianAdapter = {
  id: 'bailian',
  name: '阿里百炼（通义/万相）',
  modules: ['text', 'image', 'video'],
  verified: false,
  guide: {
    name: '阿里百炼控制台',
    url: 'https://bailian.console.aliyun.com/',
    steps: '打开百炼控制台 → 开通服务（选北京地域）→ 在 API Key 页面创建 Key（sk- 开头）→ 填到这里。业务空间 ID 可不填，调用失败时再到控制台「业务空间详情」查看并填写。',
  },
  models: {
    text: [
      { id: 'qwen-plus', label: 'qwen-plus（推荐）' },
      { id: 'qwen-flash', label: 'qwen-flash（便宜）' },
      { id: 'qwen-max', label: 'qwen-max' },
    ],
    image: [
      { id: 'qwen-image-3.0', label: '千问图像 3.0' },
      { id: 'qwen-image-2.1-turbo', label: '千问图像 2.1 Turbo（便宜）' },
      { id: 'qwen-image-3.0-pro', label: '千问图像 3.0 Pro' },
    ],
    video: [
      { id: 'wan3.0-video', label: '万相 3.0', durations: [2, 5, 8, 10, 15, 20, 30], aspects: ['16:9', '9:16', '1:1'] },
      { id: 'wan3.0-video-prime', label: '万相 3.0 优速', durations: [2, 5, 8, 10, 15, 20, 30], aspects: ['16:9', '9:16', '1:1'] },
    ],
  },
  capabilities: { referenceImage: true, firstFrame: true, visionText: true, workspaceId: true, referenceImageNote: '参考图/首帧支持公网 URL 与 Base64 直传；首帧与参考图不能同时传（未实测）' },

  async testConnection(cfg, http = httpRequest) {
    const r = await http({
      method: 'POST', url: `${hosts(cfg).compat}/chat/completions`, headers: headers(cfg),
      body: { model: cfg.model || 'qwen-plus', messages: [{ role: 'user', content: '你好' }], max_tokens: 1 },
    });
    check(r);
    return { ok: true, message: '连接成功' };
  },

  async listModels(cfg, module, http = httpRequest) {
    return filterModels(await fetchModelIds(http, `${hosts(cfg).compat}/models`, headers(cfg), check), module);
  },

  async generateText(cfg, messages, http = httpRequest) {
    const r = await http({
      method: 'POST', url: `${hosts(cfg).compat}/chat/completions`, headers: headers(cfg),
      body: { model: cfg.model, messages, enable_thinking: false },
    });
    check(r);
    const text = r.json?.choices?.[0]?.message?.content;
    if (!text) throw new AdapterError('unknown', '阿里百炼返回了空内容，请重试');
    return {
      text: text.trim(),
      usage: { inputTokens: r.json?.usage?.prompt_tokens ?? null, outputTokens: r.json?.usage?.completion_tokens ?? null },
    };
  },

  async generateImages(cfg, { prompt, count = 1, aspect = '16:9', referenceImages = [] }, http = httpRequest) {
    const refs = imageUrls(referenceImages).slice(0, 3);
    const r = await http({
      method: 'POST', url: `${hosts(cfg).compat}/images/generations`, headers: headers(cfg),
      body: {
        model: cfg.model, prompt, n: count, size: SIZES[aspect] || '1024x1024',
        response_format: 'url', prompt_extend: false, watermark: false,
        ...(refs.length ? { image: refs.length === 1 ? refs[0] : refs } : {}),
      },
    });
    check(r);
    const images = (r.json?.data || []).filter(d => d.url).map(d => ({ url: d.url }));
    if (!images.length) throw new AdapterError('unknown', '阿里百炼没有返回图片，请重试');
    return { images };
  },

  async createVideo(cfg, { prompt, aspect, duration, referenceImages = [], firstFrame = null }, http = httpRequest) {
    const media = firstFrame
      ? [{ type: 'first_frame', url: imageUrl(firstFrame) }]
      : imageUrls(referenceImages).slice(0, 10).map(url => ({ type: 'reference_image', url }));
    const r = await http({
      method: 'POST',
      url: `${hosts(cfg).native}/services/aigc/video-generation/video-synthesis`,
      headers: headers(cfg, { 'X-DashScope-Async': 'enable' }),
      body: {
        model: cfg.model,
        input: { prompt, ...(media.length ? { media } : {}) },
        parameters: { resolution: '720P', ratio: aspect, duration, prompt_extend: false, watermark: false },
      },
    });
    check(r);
    const taskId = r.json?.output?.task_id;
    if (!taskId) throw new AdapterError('unknown', '阿里百炼没有返回任务编号，请重试');
    return { taskId };
  },

  async pollVideo(cfg, task, http = httpRequest) {
    const r = await http({
      method: 'GET', url: `${hosts(cfg).native}/tasks/${task.taskId}`, headers: headers(cfg),
    });
    check(r);
    const out = r.json?.output || {};
    if (out.task_status === 'SUCCEEDED') return { status: 'succeeded', progress: 100, videoUrl: out.video_url };
    if (['FAILED', 'CANCELED', 'UNKNOWN'].includes(out.task_status)) {
      return { status: 'failed', progress: 0, error: /DataInspection/i.test(out.code || '')
        ? '生成内容被平台审核拦截，请调整提示词后重试'
        : `视频生成失败${out.message ? '：' + out.message : ''}` };
    }
    return { status: 'running', progress: out.task_status === 'RUNNING' ? 60 : 25 };
  },

  // 官方价（北京地域）：文本 qwen-plus 0.8/2 元每百万 token；图片 3.0 约 0.18 元/张；
  // 视频 wan3.0 720P 0.6 元/秒。
  estimateCost(cfg, { count = 1, duration = 5, inputChars = 0, outputChars = 0 } = {}) {
    if (cfg.module === 'image') return { amount: 0.18 * count, currency: 'CNY', note: '按千问图像官方价预估' };
    if (cfg.module === 'video') return { amount: 0.6 * duration, currency: 'CNY', note: '按万相 720P 官方价预估' };
    const amount = (inputChars / 1.5) / 1e6 * 0.8 + (outputChars / 1.5) / 1e6 * 2;
    return { amount: Math.max(0.001, amount), currency: 'CNY', note: '按 qwen-plus 官方价预估' };
  },
};
