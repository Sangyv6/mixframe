// DeepSeek 适配器（仅提示词模块，未用真实 Key 实测）。
// 依据 DeepSeek 官方 API 文档（2026-12-21 核对）：
// base_url https://api.deepseek.com（不带 /v1），POST /chat/completions，Bearer 鉴权；
// 模型 deepseek-flash（现由 V4.1-Flash 服务）/ deepseek-v4-pro。
// 思考模式默认开启：flash 写提示词关思考求快和便宜，v4-pro 开思考（high）求质量。
import { httpRequest, AdapterError, errorFromStatus } from '../http.js';
import { fetchModelIds, filterModels } from './model-list.js';

const BASE = 'https://api.deepseek.com';

function headers(cfg) {
  if (!cfg.apiKey) throw new AdapterError('auth', '请先在设置里填写 DeepSeek API Key');
  return { Authorization: `Bearer ${cfg.apiKey}` };
}
function check(r) {
  if (r.status < 400) return;
  if (r.status === 402) {
    throw new AdapterError('balance', 'DeepSeek 余额不足，请到开放平台充值后再试（API 单独计费，与网页/App 免费聊天分开）', r);
  }
  throw errorFromStatus(r.status, r, 'DeepSeek');
}

export const deepseekAdapter = {
  id: 'deepseek',
  name: 'DeepSeek（提示词）',
  modules: ['text'],
  verified: false,
  guide: {
    name: 'DeepSeek 开放平台',
    url: 'https://platform.deepseek.com/api_keys',
    steps: '打开 DeepSeek 开放平台 → 注册并充值（API 单独计费，与网页/App 免费聊天分开）→ 在 API Keys 页面创建 Key → 填到这里。DeepSeek 只写提示词，预览图和视频请配其他平台。',
  },
  models: {
    text: [
      { id: 'deepseek-flash', label: 'deepseek-flash（推荐，便宜快）' },
      { id: 'deepseek-v4-pro', label: 'deepseek-v4-pro（更强，贵一些）' },
    ],
  },
  capabilities: { referenceImage: true, visionText: true, referenceImageNote: 'deepseek-flash 支持看图写提示词；参考图不传给视频平台时只借鉴风格' },

  async testConnection(cfg, http = httpRequest) {
    // 查模型列表探活：只验 Key，不产生生成费用。
    const r = await http({ method: 'GET', url: `${BASE}/models`, headers: headers(cfg) });
    check(r);
    return { ok: true, message: '连接成功' };
  },

  async listModels(cfg, module, http = httpRequest) {
    return filterModels(await fetchModelIds(http, `${BASE}/models`, headers(cfg), check), module);
  },

  async generateText(cfg, messages, http = httpRequest) {
    const model = cfg.model || 'deepseek-flash';
    const thinking = model.includes('pro');
    const body = {
      model,
      messages,
      stream: false,
      thinking: { type: thinking ? 'enabled' : 'disabled' },
    };
    if (thinking) body.reasoning_effort = 'high';
    else body.temperature = 0.8;
    const r = await http({
      method: 'POST', url: `${BASE}/chat/completions`, headers: headers(cfg), body,
    });
    check(r);
    const text = r.json?.choices?.[0]?.message?.content;
    if (!text) throw new AdapterError('unknown', 'DeepSeek 返回了空内容，请重试或换一个模型');
    return {
      text: text.trim(),
      usage: {
        inputTokens: r.json?.usage?.prompt_tokens ?? null,
        outputTokens: r.json?.usage?.completion_tokens ?? null,
      },
    };
  },

  // 官方价（元/百万 token，高峰价）：flash 输入 2、输出 8；v4-pro 输入 9、输出 27。
  // 空闲时段约半价，预估按高峰算，实际以平台账单为准。
  estimateCost(cfg, { inputChars = 0, outputChars = 0 } = {}) {
    const pro = (cfg.model || '').includes('pro');
    const inPrice = pro ? 9 : 2;
    const outPrice = pro ? 27 : 8;
    const amount = (inputChars / 1.5) / 1e6 * inPrice + (outputChars / 1.5) / 1e6 * outPrice;
    return { amount: Math.max(0.001, amount), currency: 'CNY', note: '按 DeepSeek 官方高峰价预估，空闲时段更便宜' };
  },
};
