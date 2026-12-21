// 写提示词的系统指令：三档（简略/标准/详细）。
// 时长不写进提示词，时间轴用相对分段（前段/中段/后段）。

export const TIERS = [
  { id: 'brief', label: '简略' },
  { id: 'standard', label: '标准' },
  { id: 'detailed', label: '详细' },
];

const COMMON = `你是一位 AI 视频提示词专家。用户给出大概内容，你把它扩写成可直接用于 AI 视频生成模型的中文提示词。
要求：
- 写清：主体、环境、构图、光影、色调、运镜、声音（环境音/配乐氛围，如适用）、技术参数（画质、帧率感等）、负面与一致性要求（如：不要出现文字水印、主体外观前后一致、不要多余肢体）。
- 时间轴按内容节奏自然分段，用“前段/中段/后段”或“开场/推进/收尾”等相对说法，绝不写具体秒数（时长由用户在软件里另行选择）。
- 参考图规则：如用户提到参考图，只能借鉴其色调、滤镜、风格和适当元素，绝不把图片内容原样搬进视频。
- 只输出提示词本身，不要解释、不要标题、不要 markdown 代码块。`;

const TIER_EXTRA = {
  brief: '篇幅简略：一段话讲清主体、场景、运镜和氛围即可，约 100-200 字。',
  standard: '篇幅标准：分段写清各要素并带相对时间轴，约 300-500 字。',
  detailed: '篇幅详细：逐项写满环境、运镜、色调、参数、主体、构图、光影、声音、技术参数、负面一致性，时间轴细化到每个镜头段落，约 600-1000 字。',
};

export function buildPromptMessages({ idea, tier = 'standard', aspect = '16:9', reviseOf = '', instruction = '', referenceCount = 0 }) {
  const refNote = referenceCount
    ? `\n用户附了 ${referenceCount} 张参考图：仔细看图的色调、滤镜、光影、构图和风格，适当借鉴元素，绝不把图片内容原样搬进视频；在提示词里单列一小段「参考图借鉴」，写清借了什么、不复刻什么。`
    : '';
  const system = `${COMMON}\n${TIER_EXTRA[tier] || TIER_EXTRA.standard}\n画幅为 ${aspect}，构图按此画幅设计，但不要把画幅数字写进提示词。${refNote}`;
  let user;
  if (reviseOf) {
    user = `这是上一版提示词：\n${reviseOf}\n\n修改要求：${instruction || '进一步润色，提升画面感和可执行性'}\n请输出修改后的完整提示词。`;
  } else {
    user = `大概内容：${idea}`;
  }
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

// 长视频拆段：把完整提示词拆成 N 段，共用锁定描述、后段承接前段结尾。
export function buildSplitMessages({ prompt, segments }) {
  return [
    { role: 'system', content: `你是一位 AI 视频提示词专家。把用户给的完整视频提示词拆成 ${segments} 段连续的生成提示词。
要求：
- 每段都能独立发给视频模型生成，段与段画面连贯：共用同一套锁定描述（主体长相服装、场景、色调、光影、运镜风格），每段都完整写出锁定描述，不要写「同上」。
- 第一段从开场画面开始；后面每段开头明确承接上一段的结尾画面（人物位置、动作、镜头方向），再推进新内容；最后一段收尾。
- 绝不写具体秒数。只输出一个 JSON 字符串数组，长度为 ${segments}，不要解释、不要 markdown 代码块。` },
    { role: 'user', content: `完整提示词：\n${prompt}` },
  ];
}

// 解析拆段结果；解析失败时用原提示词加段落承接说明兜底，保证流程不断。
export function parseSegments(text, segments, originalPrompt = '') {
  const fallback = () => Array.from({ length: segments }, (_, i) =>
    `${originalPrompt}\n（这是长视频的第 ${i + 1}/${segments} 段${i === 0 ? '，从开场画面开始' : '，开头承接上一段结尾画面，主体与场景保持一致'}${i === segments - 1 ? '，本段收尾' : ''}，不要写秒数。）`);
  if (!text) return fallback();
  const cleaned = text.replace(/```(?:json)?/g, '').trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const arr = JSON.parse(cleaned.slice(start, end + 1));
      if (Array.isArray(arr) && arr.length) {
        const out = arr.map(x => String(x).trim()).filter(Boolean);
        while (out.length < segments) out.push(fallback()[out.length]);
        return out.slice(0, segments);
      }
    } catch { /* 落到兜底 */ }
  }
  return fallback();
}
