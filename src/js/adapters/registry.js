// 适配器注册表：第一批六家 + DeepSeek（提示词）+ 演示模式。
// 后面补充（智谱/硅基流动/OpenAI 生图/Claude/Runway/Luma/fal/Replicate）见 README 路线图。
import { demoAdapter } from './demo.js';
import { volcengineAdapter } from './volcengine.js';
import { bailianAdapter } from './bailian.js';
import { geminiAdapter } from './gemini.js';
import { deepseekAdapter } from './deepseek.js';
import { openaiAdapter, openaiCompatAdapter } from './openai-compat.js';
import { minimaxAdapter } from './minimax.js';
import { klingAdapter } from './kling.js';
import { metaAdapter } from './meta.js';

export const ADAPTERS = Object.fromEntries(
  [demoAdapter, volcengineAdapter, bailianAdapter, geminiAdapter, deepseekAdapter, metaAdapter, openaiAdapter, openaiCompatAdapter, minimaxAdapter, klingAdapter]
    .map(a => [a.id, a]),
);

export function adaptersForModule(module) {
  return Object.values(ADAPTERS).filter(a => a.modules.includes(module));
}

// 一键套装：全能平台一把 Key 填满三模块
export const BUNDLES = [
  { provider: 'volcengine', label: '火山方舟套装' },
  { provider: 'bailian', label: '阿里百炼套装' },
  { provider: 'gemini', label: 'Gemini 套装' },
  { provider: 'minimax', label: 'MiniMax 套装' },
  { provider: 'meta', label: 'Meta Muse 套装' },
  { provider: 'openai', label: 'OpenAI 套装（文本+图片）' },
];
