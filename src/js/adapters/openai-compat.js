// OpenAI 兼容通用适配器（仅提示词模块）：用户填接口地址 + Key + 模型名。
// 覆盖 Kimi、OpenAI 及各类兼容中转服务（DeepSeek 已有独立适配器）。
import { httpRequest, AdapterError, errorFromStatus } from '../http.js';
import { fetchModelIds, filterModels } from './model-list.js';

export const PRESETS = [
  { id: 'kimi', label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini' },
  { id: 'custom', label: '自定义地址', baseUrl: '', model: '' },
];

function endpoint(cfg) {
  const base = (cfg.baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new AdapterError('bad_request', '请先在设置里填写接口地址（如 https://api.deepseek.com）');
  return base.endsWith('/chat/completions') ? base : base + '/chat/completions';
}
function headers(cfg) {
  if (!cfg.apiKey) throw new AdapterError('auth', '请先在设置里填写 API Key');
  return { Authorization: `Bearer ${cfg.apiKey}` };
}

export const openaiCompatAdapter = {
  id: 'openai-compat',
  name: 'OpenAI 兼容（Kimi/OpenAI/中转等）',
  modules: ['text'],
  verified: false,
  guide: {
    name: '各平台官网',
    url: 'https://platform.moonshot.cn/console/api-keys',
    steps: '到所选平台官网注册 → 创建 API Key → 把接口地址、Key、模型名填到这里。软件只收 Key，不收账号密码。',
  },
  models: {
    text: [
      { id: 'kimi-k3', label: 'kimi-k3（Kimi）' },
    ],
  },
  capabilities: { referenceImage: true, visionText: true, customBaseUrl: true, presets: PRESETS },

  async testConnection(cfg, http = httpRequest) {
    const r = await http({
      method: 'POST', url: endpoint(cfg), headers: headers(cfg),
      body: { model: cfg.model, messages: [{ role: 'user', content: '你好' }], max_tokens: 1 },
    });
    if (r.status >= 400) throw errorFromStatus(r.status, r, '该平台');
    return { ok: true, message: '连接成功' };
  },

  async listModels(cfg, module, http = httpRequest) {
    const base = (cfg.baseUrl || '').replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
    if (!base) throw new AdapterError('bad_request', '请先填写接口地址再查询模型');
    const check = r => { if (r.status >= 400) throw errorFromStatus(r.status, r, '该平台'); };
    return filterModels(await fetchModelIds(http, `${base}/models`, headers(cfg), check), module);
  },

  async generateText(cfg, messages, http = httpRequest) {
    const r = await http({
      method: 'POST', url: endpoint(cfg), headers: headers(cfg),
      body: { model: cfg.model, messages, temperature: 0.8 },
    });
    if (r.status >= 400) throw errorFromStatus(r.status, r, '该平台');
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

  // 价格各家不同，只给粗估并标注；用户可在账本里看累计。
  estimateCost(cfg, { inputChars = 0, outputChars = 0 } = {}) {
    const tokens = (inputChars + outputChars) / 1.5;
    return { amount: Math.max(0.001, tokens / 1e6 * 4), currency: 'CNY', note: '按常见文本模型价格粗估' };
  },
};
