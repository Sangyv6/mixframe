// 参考图/首帧图统一格式：{ url }，url 可为 https 公网地址或 data:image/...;base64,...
export const imageUrl = (img) => (typeof img === 'string' ? img : img?.url || img?.dataUrl || '');
export const imageUrls = (list) => (list || []).map(imageUrl).filter(Boolean);

export function parseDataUrl(url) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url || '');
  if (!m) return null;
  return { mimeType: m[1] || 'image/png', data: m[3] };
}

// Gemini Interactions API 的 image 内容块（只收 base64，公网 URL 需上层先转 data URL）
export function geminiImageBlock(img) {
  const parsed = parseDataUrl(imageUrl(img));
  if (!parsed) return null;
  return { type: 'image', data: parsed.data, mime_type: parsed.mimeType };
}
