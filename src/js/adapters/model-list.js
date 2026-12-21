// 查询平台可用模型：多数平台有 OpenAI 兼容的 GET /models，返回 data[].id。
// 按模块过滤：文本排除生图/视频/语音/向量模型，图片/视频只留对应模型；
// 过滤后为空则返回全部，宁可多给用户选，也不要把可用模型藏掉。
const EXCLUDE_TEXT = /image|video|veo|omni|embedding|tts|audio|whisper|rerank|moderation|seedream|seedance|hailuo|imagen|nano-banana|banana/i;
const INCLUDE_IMAGE = /image|seedream|imagen|nano-banana|dall|flux|stable-diffusion|qwen-image|wan.*image/i;
const INCLUDE_VIDEO = /video|veo|omni|seedance|hailuo|kling|wan.*video|sora/i;

export function filterModels(ids, module) {
  const clean = [...new Set(ids.filter(Boolean))];
  let out = clean;
  if (module === 'text') out = clean.filter(id => !EXCLUDE_TEXT.test(id));
  else if (module === 'image') out = clean.filter(id => INCLUDE_IMAGE.test(id));
  else if (module === 'video') out = clean.filter(id => INCLUDE_VIDEO.test(id));
  return (out.length ? out : clean).map(id => ({ id, label: id }));
}

export async function fetchModelIds(http, url, headers, check) {
  const r = await http({ method: 'GET', url, headers });
  check(r);
  const ids = (r.json?.data || r.json?.models || []).map(m =>
    typeof m === 'string' ? m : (m.id || m.name || '').replace(/^models\//, ''));
  return ids.filter(Boolean);
}
