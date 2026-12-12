// 统一 HTTP 层。适配器只依赖这个接口，方便 mock 测试。
// http({method, url, headers, body}) -> {status, json, text}
// body 为对象时按 JSON 发送；为字符串时原样发送。
// 在 Tauri 里走 Rust 命令转发（绕开浏览器跨域）；浏览器演示时用 fetch。

export function isTauri() {
  return typeof window !== 'undefined' && !!window.__TAURI__;
}

export async function httpRequest({ method = 'GET', url, headers = {}, body } = {}) {
  const payload = body === undefined ? undefined
    : (typeof body === 'string' ? body : JSON.stringify(body));
  const hdrs = { ...headers };
  if (payload !== undefined && !Object.keys(hdrs).some(k => k.toLowerCase() === 'content-type')) {
    hdrs['Content-Type'] = 'application/json';
  }
  if (isTauri()) {
    const res = await window.__TAURI__.core.invoke('http_request', {
      method, url, headers: hdrs, body: payload ?? null,
    });
    return parseResponse(res.status, res.body);
  }
  let resp;
  try {
    resp = await fetch(url, { method, headers: hdrs, body: payload });
  } catch (e) {
    throw new AdapterError('network', '网络连接失败，请检查网络后重试（浏览器演示模式下部分平台会因跨域被拦截，正式版软件内不受影响）');
  }
  return parseResponse(resp.status, await resp.text());
}

function parseResponse(status, text) {
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  return { status, json, text };
}

// 统一错误：code 供界面分类，message 必须是中文，给用户看。
export class AdapterError extends Error {
  constructor(code, message, raw) {
    super(message);
    this.code = code; // auth | balance | rate_limit | content | bad_request | server | network | timeout | unknown
    this.raw = raw;
  }
}

// 按 HTTP 状态码兜底翻译；各适配器可先按自家错误码翻译，再落到这里。
export function errorFromStatus(status, raw, providerName = '平台') {
  const detail = extractMessage(raw);
  const suffix = detail ? `（${providerName}返回：${detail}）` : '';
  if (status === 401 || status === 403) return new AdapterError('auth', `API Key 无效或没有权限，请检查 Key 是否填对、模型是否已开通${suffix}`, raw);
  if (status === 402) return new AdapterError('balance', `账户余额不足，请到${providerName}充值后再试${suffix}`, raw);
  if (status === 429) return new AdapterError('rate_limit', `请求太频繁或并发已满，稍等一会儿再试${suffix}`, raw);
  if (status === 400 || status === 422) return new AdapterError('bad_request', `请求参数有问题，可能是模型名不对或该模型不支持当前选项${suffix}`, raw);
  if (status >= 500) return new AdapterError('server', `${providerName}服务器暂时出问题，稍后再试${suffix}`, raw);
  return new AdapterError('unknown', `请求失败（状态码 ${status}）${suffix}`, raw);
}

export function extractMessage(raw) {
  if (!raw) return '';
  const j = raw.json ?? raw;
  const m = j?.error?.message || j?.message || j?.msg || j?.error_msg || '';
  return typeof m === 'string' ? m.slice(0, 200) : '';
}

// 余额/额度类关键词（各家错误码不一，用文案兜底识别）
export function looksLikeBalance(text = '') {
  return /余额|欠费|额度不足|insufficient|balance|quota|billing/i.test(text);
}
export function looksLikeContentBlock(text = '') {
  return /审核|敏感|违规|content.?policy|safety|blocked|moderation/i.test(text);
}
