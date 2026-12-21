import { test } from 'node:test';
import assert from 'node:assert/strict';

import { demoAdapter } from '../src/js/adapters/demo.js';
import { openaiCompatAdapter } from '../src/js/adapters/openai-compat.js';
import { geminiAdapter } from '../src/js/adapters/gemini.js';
import { buildPromptMessages, buildSplitMessages, parseSegments } from '../src/js/prompt-template.js';
import { errorFromStatus } from '../src/js/http.js';

// mock http：记录请求，按预设返回
function mockHttp(responses) {
  const calls = [];
  const queue = [...responses];
  const http = async (req) => {
    calls.push(req);
    const r = queue.shift() || { status: 200, json: {} };
    return { text: JSON.stringify(r.json ?? {}), ...r };
  };
  http.calls = calls;
  return http;
}

test('提示词模板：三档、相对时间轴、不写秒数', () => {
  for (const tier of ['brief', 'standard', 'detailed']) {
    const msgs = buildPromptMessages({ idea: '雨夜古寺', tier, aspect: '9:16' });
    assert.match(msgs[0].content, /绝不写具体秒数/);
    assert.match(msgs[0].content, /负面与一致性/);
    assert.match(msgs[1].content, /雨夜古寺/);
  }
  const revise = buildPromptMessages({ idea: '', reviseOf: '旧版', instruction: '更清冷' });
  assert.match(revise[1].content, /旧版/);
  assert.match(revise[1].content, /更清冷/);
});

test('错误翻译全中文', () => {
  assert.match(errorFromStatus(401, {}).message, /API Key 无效/);
  assert.match(errorFromStatus(402, {}).message, /余额不足/);
  assert.match(errorFromStatus(429, {}).message, /太频繁/);
  assert.match(errorFromStatus(500, {}).message, /服务器/);
});

test('演示适配器走完整流程', async () => {
  const { text } = await demoAdapter.generateText({}, [{ role: 'user', content: '大概内容：山间小屋' }]);
  assert.match(text, /演示占位/);
  const { images } = await demoAdapter.generateImages({}, { prompt: 'x', count: 3, aspect: '9:16' });
  assert.equal(images.length, 3);
  const task = await demoAdapter.createVideo({}, { prompt: 'x', aspect: '16:9', duration: 10 });
  const r = await demoAdapter.pollVideo({}, task);
  assert.equal(r.status, 'succeeded');
});

test('OpenAI 兼容：请求构造与响应解析', async () => {
  const http = mockHttp([{ status: 200, json: { choices: [{ message: { content: '提示词内容' } }], usage: { prompt_tokens: 10, completion_tokens: 20 } } }]);
  const cfg = { baseUrl: 'https://api.deepseek.com', apiKey: 'sk-test', model: 'deepseek-flash' };
  const { text, usage } = await openaiCompatAdapter.generateText(cfg, [{ role: 'user', content: 'hi' }], http);
  assert.equal(text, '提示词内容');
  assert.equal(usage.inputTokens, 10);
  assert.equal(http.calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(http.calls[0].headers.Authorization, 'Bearer sk-test');
});

test('OpenAI 兼容：401 翻译成中文', async () => {
  const http = mockHttp([{ status: 401, json: { error: { message: 'invalid key' } } }]);
  await assert.rejects(
    openaiCompatAdapter.generateText({ baseUrl: 'https://api.deepseek.com', apiKey: 'bad', model: 'm' }, [], http),
    /API Key 无效/);
});

test('Gemini 文本：Interactions 端点与 steps 解析', async () => {
  const http = mockHttp([{ status: 200, json: { steps: [{ type: 'model_output', content: [{ type: 'text', text: '扩写后的提示词' }] }] } }]);
  const { text } = await geminiAdapter.generateText({ apiKey: 'k', model: 'gemini-3.8-flash' },
    [{ role: 'system', content: '系统' }, { role: 'user', content: '想法' }], http);
  assert.equal(text, '扩写后的提示词');
  assert.match(http.calls[0].url, /v1beta\/interactions/);
  assert.equal(http.calls[0].headers['x-goog-api-key'], 'k');
});

test('Gemini 视频：同步返回 base64，1:1 被拦', async () => {
  const http = mockHttp([{ status: 200, json: { id: 'i1', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: 'AAAA' }] }] } }]);
  const cfg = { apiKey: 'k', model: 'gemini-omni-1.2-flash' };
  const task = await geminiAdapter.createVideo(cfg, { prompt: 'p', aspect: '16:9', duration: 10 }, http);
  assert.equal(http.calls[0].body.response_format.duration, '10s');
  const r = await geminiAdapter.pollVideo(cfg, task);
  assert.match(r.videoUrl, /^data:video\/mp4;base64,/);
  await assert.rejects(
    geminiAdapter.createVideo(cfg, { prompt: 'p', aspect: '1:1', duration: 5 }, http),
    /只支持 16:9 和 9:16/);
});

test('Gemini 图片：画幅参数与 base64 解析', async () => {
  const http = mockHttp([{ status: 200, json: { steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: 'BBBB' }] }] } }]);
  const { images } = await geminiAdapter.generateImages(
    { apiKey: 'k', model: 'gemini-nano-banana-3' }, { prompt: 'p', count: 1, aspect: '9:16' }, http);
  assert.match(images[0].url, /^data:image\/png;base64,BBBB/);
  assert.equal(http.calls[0].body.response_format.aspect_ratio, '9:16');
});

test('长视频拆段：JSON 解析与兜底', () => {
  const msgs = buildSplitMessages({ prompt: '完整提示词', segments: 3 });
  assert.match(msgs[0].content, /JSON/);
  assert.deepEqual(parseSegments('["第一段","第二段","第三段"]', 3, '原'), ['第一段', '第二段', '第三段']);
  const fb = parseSegments('不是JSON', 2, '原提示词');
  assert.equal(fb.length, 2);
  assert.match(fb[1], /承接上一段/);
  const withRefs = buildPromptMessages({ idea: '山', referenceCount: 2 });
  assert.match(withRefs[0].content, /参考图借鉴/);
});
