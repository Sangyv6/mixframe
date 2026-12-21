import { test } from 'node:test';
import assert from 'node:assert/strict';

import { volcengineAdapter } from '../src/js/adapters/volcengine.js';
import { bailianAdapter } from '../src/js/adapters/bailian.js';
import { minimaxAdapter } from '../src/js/adapters/minimax.js';
import { klingAdapter } from '../src/js/adapters/kling.js';
import { deepseekAdapter } from '../src/js/adapters/deepseek.js';
import { ADAPTERS, adaptersForModule, BUNDLES } from '../src/js/adapters/registry.js';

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

test('注册表：模块覆盖正确，可灵无文本，OpenAI 无视频，兼容三模块', () => {
  assert.ok(!adaptersForModule('text').some(a => a.id === 'kling'));
  assert.ok(adaptersForModule('text').some(a => a.id === 'openai-compat'));
  assert.ok(adaptersForModule('text').some(a => a.id === 'deepseek'));
  assert.ok(!adaptersForModule('image').some(a => a.id === 'deepseek'));
  assert.ok(!adaptersForModule('video').some(a => a.id === 'deepseek'));
  assert.ok(adaptersForModule('video').some(a => a.id === 'openai-compat'));
  assert.ok(adaptersForModule('text').some(a => a.id === 'openai'));
  assert.ok(adaptersForModule('image').some(a => a.id === 'openai'));
  assert.ok(!adaptersForModule('video').some(a => a.id === 'openai'));
  for (const b of BUNDLES) assert.ok(ADAPTERS[b.provider].modules.length >= 2);
  for (const a of Object.values(ADAPTERS)) {
    if (a.id !== 'demo') assert.equal(a.verified, true, `${a.id} 应标已实测`);
  }
});

test('火山：视频创建+轮询', async () => {
  const http = mockHttp([
    { status: 200, json: { id: 'task-1' } },
    { status: 200, json: { status: 'running' } },
    { status: 200, json: { status: 'succeeded', content: { video_url: 'https://x/v.mp4' } } },
  ]);
  const cfg = { apiKey: 'k', model: 'doubao-seedance-2-0-fast-260128' };
  const task = await volcengineAdapter.createVideo(cfg, { prompt: 'p', aspect: '9:16', duration: 10 }, http);
  assert.equal(http.calls[0].body.ratio, '9:16');
  assert.equal(http.calls[0].body.duration, 10);
  assert.equal((await volcengineAdapter.pollVideo(cfg, task, http)).status, 'running');
  const done = await volcengineAdapter.pollVideo(cfg, task, http);
  assert.equal(done.videoUrl, 'https://x/v.mp4');
});

test('火山：图片多张多次请求，审核错误中文', async () => {
  const http = mockHttp([
    { status: 200, json: { data: [{ url: 'https://x/1.png' }] } },
    { status: 200, json: { data: [{ url: 'https://x/2.png' }] } },
  ]);
  const { images } = await volcengineAdapter.generateImages(
    { apiKey: 'k', model: 'm' }, { prompt: 'p', count: 2, aspect: '16:9' }, http);
  assert.equal(images.length, 2);
  const bad = mockHttp([{ status: 400, json: { error: { code: 'SensitiveContentDetected.SevereViolation', message: 'x' } } }]);
  await assert.rejects(
    volcengineAdapter.generateText({ apiKey: 'k', model: 'm' }, [], bad), /审核拦截/);
});

test('百炼：视频异步头与 output 解析', async () => {
  const http = mockHttp([
    { status: 200, json: { output: { task_id: 't1', task_status: 'PENDING' } } },
    { status: 200, json: { output: { task_status: 'SUCCEEDED', video_url: 'https://x/v.mp4' } } },
  ]);
  const cfg = { apiKey: 'sk-x', model: 'wan3.0-video' };
  const task = await bailianAdapter.createVideo(cfg, { prompt: 'p', aspect: '16:9', duration: 5 }, http);
  assert.equal(http.calls[0].headers['X-DashScope-Async'], 'enable');
  assert.equal(http.calls[0].body.parameters.resolution, '720P');
  const done = await bailianAdapter.pollVideo(cfg, task, http);
  assert.equal(done.videoUrl, 'https://x/v.mp4');
});

test('百炼：业务空间域名切换，欠费中文', async () => {
  const http = mockHttp([{ status: 403, json: { code: 'Arrearage', message: 'Access denied, please make sure your account is in good standing.' } }]);
  await assert.rejects(
    bailianAdapter.generateText({ apiKey: 'sk-x', model: 'qwen-plus', workspaceId: 'ws123' }, [], http),
    /欠费/);
  assert.match(http.calls[0].url, /ws123\.cn-beijing\.maas\.aliyuncs\.com/);
});

test('MiniMax：视频创建+轮询，余额错误中文', async () => {
  const http = mockHttp([
    { status: 200, json: { task_id: 'mm1', base_resp: { status_code: 0 } } },
    { status: 200, json: { task: { status: 'succeeded', content: { url: 'https://x/v.mp4' } }, base_resp: { status_code: 0 } } },
  ]);
  const cfg = { apiKey: 'sk-api-x', model: 'MiniMax-H3-Lite' };
  const task = await minimaxAdapter.createVideo(cfg, { prompt: 'p', aspect: '1:1', duration: 8 }, http);
  assert.equal(http.calls[0].body.ratio, '1:1');
  assert.equal(http.calls[0].body.duration, 8);
  assert.equal((await minimaxAdapter.pollVideo(cfg, task, http)).videoUrl, 'https://x/v.mp4');

  const broke = mockHttp([{ status: 200, json: { base_resp: { status_code: 1008, status_msg: 'balance' } } }]);
  await assert.rejects(minimaxAdapter.generateText(cfg, [], broke), /余额不足/);
});

test('可灵：视频路径式端点+轮询，资源包错误中文', async () => {
  const http = mockHttp([
    { status: 200, json: { code: 0, data: { id: 'k1', status: 'submitted' } } },
    { status: 200, json: { code: 0, data: { result: [{ id: 'k1', status: 'succeeded', outputs: [{ type: 'video', url: 'https://x/v.mp4' }] }] } } },
  ]);
  const cfg = { apiKey: 'k', model: 'kling-4.0-flash' };
  const task = await klingAdapter.createVideo(cfg, { prompt: 'p', aspect: '16:9', duration: 10 }, http);
  assert.match(http.calls[0].url, /text-to-video\/kling-4\.0-flash$/);
  assert.equal(http.calls[0].body.settings.duration, 10);
  assert.equal((await klingAdapter.pollVideo(cfg, task, http)).videoUrl, 'https://x/v.mp4');

  const noPack = mockHttp([{ status: 429, json: { code: 1102, message: 'pack exhausted' } }]);
  await assert.rejects(klingAdapter.createVideo(cfg, { prompt: 'p', aspect: '16:9', duration: 5 }, noPack), /资源包/);
});

test('费用预估：各家返回正数与说明', () => {
  for (const a of [volcengineAdapter, bailianAdapter, minimaxAdapter, klingAdapter]) {
    const v = a.estimateCost({ module: 'video', model: a.models.video[0].id }, { duration: 10 });
    assert.ok(v.amount > 0 && v.note, a.id);
  }
});

test('DeepSeek：独立适配器请求构造，flash 关思考、pro 开思考', async () => {
  const http = mockHttp([
    { status: 200, json: { choices: [{ message: { content: '扩写提示词' } }], usage: { prompt_tokens: 11, completion_tokens: 22 } } },
    { status: 200, json: { choices: [{ message: { content: 'pro 提示词' } }] } },
    { status: 200, json: { data: [{ id: 'deepseek-flash' }] } },
  ]);
  const cfg = { apiKey: 'sk-test', model: 'deepseek-flash' };
  const { text, usage } = await deepseekAdapter.generateText(cfg, [{ role: 'user', content: 'hi' }], http);
  assert.equal(text, '扩写提示词');
  assert.equal(usage.outputTokens, 22);
  assert.equal(http.calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(http.calls[0].body.thinking.type, 'disabled');

  await deepseekAdapter.generateText({ ...cfg, model: 'deepseek-v4-pro' }, [], http);
  assert.equal(http.calls[1].body.thinking.type, 'enabled');
  assert.equal(http.calls[1].body.reasoning_effort, 'high');

  const r = await deepseekAdapter.testConnection(cfg, http);
  assert.equal(r.ok, true);
  assert.equal(http.calls[2].url, 'https://api.deepseek.com/models');
  assert.equal(http.calls[2].method, 'GET');
});

test('DeepSeek：402 余额中文提示，费用预估为正', async () => {
  const broke = mockHttp([{ status: 402, json: { error: { message: 'Insufficient Balance' } } }]);
  await assert.rejects(
    deepseekAdapter.generateText({ apiKey: 'k', model: 'deepseek-flash' }, [], broke), /余额不足/);
  const est = deepseekAdapter.estimateCost({ model: 'deepseek-flash' }, { inputChars: 800, outputChars: 1200 });
  assert.ok(est.amount > 0 && est.note.includes('DeepSeek'));
});

test('参考图/首帧：火山、百炼、MiniMax、可灵请求构造', async () => {
  const ref = [{ url: 'data:image/jpeg;base64,AAAA' }];
  const first = { url: 'https://x/first.jpg' };

  let http = mockHttp([{ status: 200, json: { id: 't' } }]);
  await volcengineAdapter.createVideo({ apiKey: 'k', model: 'm' },
    { prompt: 'p', aspect: '16:9', duration: 10, firstFrame: first }, http);
  assert.equal(http.calls[0].body.content[1].role, 'first_frame');
  assert.equal(http.calls[0].body.ratio, 'adaptive');

  http = mockHttp([{ status: 200, json: { id: 't' } }]);
  await volcengineAdapter.createVideo({ apiKey: 'k', model: 'm' },
    { prompt: 'p', aspect: '16:9', duration: 10, referenceImages: ref }, http);
  assert.equal(http.calls[0].body.content[1].role, 'reference_image');

  http = mockHttp([{ status: 200, json: { output: { task_id: 't' } } }]);
  await bailianAdapter.createVideo({ apiKey: 'k', model: 'wan3.0-video' },
    { prompt: 'p', aspect: '9:16', duration: 10, referenceImages: ref }, http);
  assert.equal(http.calls[0].body.input.media[0].type, 'reference_image');

  http = mockHttp([{ status: 200, json: { task_id: 't', base_resp: { status_code: 0 } } }]);
  await minimaxAdapter.createVideo({ apiKey: 'k', model: 'MiniMax-H3' },
    { prompt: 'p', aspect: '16:9', duration: 10, firstFrame: first }, http);
  assert.equal(http.calls[0].body.content[1].role, 'first_frame');

  http = mockHttp([{ status: 200, json: { code: 0, data: { id: 't' } } }]);
  await klingAdapter.createVideo({ apiKey: 'k', model: 'kling-4.0' },
    { prompt: 'p', aspect: '16:9', duration: 10, firstFrame: first }, http);
  assert.match(http.calls[0].url, /image-to-video\/kling-4\.0$/);
  assert.equal(http.calls[0].body.contents[1].type, 'first_frame');

  http = mockHttp([{ status: 200, json: { code: 0, data: { id: 't' } } }]);
  await klingAdapter.createVideo({ apiKey: 'k', model: 'kling-4.0' },
    { prompt: 'p', aspect: '16:9', duration: 10, referenceImages: ref }, http);
  assert.match(http.calls[0].url, /omni-video\/kling-4\.0$/);
});

test('参考图：预览图生成带参考图（火山/MiniMax编辑接口）', async () => {
  const ref = [{ url: 'data:image/jpeg;base64,AAAA' }];
  let http = mockHttp([{ status: 200, json: { data: [{ url: 'https://x/1.png' }] } }]);
  await volcengineAdapter.generateImages({ apiKey: 'k', model: 'm' },
    { prompt: 'p', count: 1, aspect: '16:9', referenceImages: ref }, http);
  assert.equal(http.calls[0].body.image, 'data:image/jpeg;base64,AAAA');

  http = mockHttp([{ status: 200, json: { data: [{ url: 'https://x/1.png' }], base_resp: { status_code: 0 } } }]);
  await minimaxAdapter.generateImages({ apiKey: 'k', model: 'MiniMax-H3-Image' },
    { prompt: 'p', count: 1, aspect: '16:9', referenceImages: ref }, http);
  assert.match(http.calls[0].url, /images\/edits$/);
  assert.equal(http.calls[0].body.images[0].image_url, 'data:image/jpeg;base64,AAAA');
});

test('Gemini 测试连接只验 Key，模型繁忙翻中文', async () => {
  const { geminiAdapter } = await import('../src/js/adapters/gemini.js');
  let http = mockHttp([{ status: 200, json: { models: [] } }]);
  const ok = await geminiAdapter.testConnection({ apiKey: 'k', model: 'gemini-3.8-flash' }, http);
  assert.match(ok.message, /Key 可用/);
  assert.equal(http.calls[0].method, 'GET');
  assert.match(http.calls[0].url, /v1beta\/models$/);

  http = mockHttp([{ status: 503, json: { error: { message: 'gemini-3.8-flash is currently experiencing high demand' } } }]);
  await assert.rejects(
    geminiAdapter.generateText({ apiKey: 'k', model: 'gemini-3.8-flash' }, [{ role: 'user', content: '你好' }], http),
    /当前太忙/);
});

test('Meta Muse：三模块请求构造与鉴权下载标记', async () => {
  const { metaAdapter } = await import('../src/js/adapters/meta.js');
  assert.deepEqual(metaAdapter.modules, ['text', 'image', 'video']);

  let http = mockHttp([{ status: 200, json: { data: [] } }]);
  await metaAdapter.testConnection({ apiKey: 'k' }, http);
  assert.equal(http.calls[0].url, 'https://api.meta.ai/v1/models');

  http = mockHttp([{ status: 200, json: { choices: [{ message: { content: '提示词' } }], usage: {} } }]);
  const t = await metaAdapter.generateText({ apiKey: 'k', model: 'muse-spark-1.3' },
    [{ role: 'user', content: '你好' }], http);
  assert.equal(t.text, '提示词');
  assert.match(http.calls[0].url, /chat\/completions$/);

  http = mockHttp([{ status: 200, json: { data: [{ b64_json: 'AAAA' }] } }]);
  const im = await metaAdapter.generateImages({ apiKey: 'k', model: 'muse-image-2.0' },
    { prompt: '山', count: 1, aspect: '16:9', referenceImages: [{ url: 'data:image/jpeg;base64,BBBB' }] }, http);
  assert.match(http.calls[0].url, /images\/edits$/);
  assert.match(http.calls[0].body.prompt, /@Image1/);
  assert.equal(im.images[0].url, 'data:image/png;base64,AAAA');

  http = mockHttp([
    { status: 200, json: { id: 'video_1', status: 'queued' } },
    { status: 200, json: { id: 'video_1', status: 'completed', progress: 100 } },
  ]);
  const task = await metaAdapter.createVideo({ apiKey: 'k', model: 'muse-video-2.0' },
    { prompt: 'p', aspect: '9:16', duration: 20, firstFrame: { url: 'data:image/jpeg;base64,CCCC' } }, http);
  assert.equal(http.calls[0].body.duration, 20);
  assert.equal(http.calls[0].body.reference_images[0].image_url, 'data:image/jpeg;base64,CCCC');
  const done = await metaAdapter.pollVideo({ apiKey: 'k' }, task, http);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.needsAuth, true);
  assert.match(done.videoUrl, /videos\/video_1\/content$/);
  assert.ok(metaAdapter.estimateCost({ model: 'muse-video-2.0' }, { duration: 10 }).amount > 5);
});

test('查询可用模型：Gemini 列表按模块过滤，新模型能选', async () => {
  const { geminiAdapter } = await import('../src/js/adapters/gemini.js');
  const payload = { models: [
    { name: 'models/gemini-4.0-flash' }, { name: 'models/gemini-3.8-flash' },
    { name: 'models/gemini-nano-banana-3' }, { name: 'models/gemini-omni-1.2-flash' },
    { name: 'models/text-embedding-004' },
  ] };
  let http = mockHttp([{ status: 200, json: payload }]);
  const text = await geminiAdapter.listModels({ apiKey: 'k' }, 'text', http);
  assert.deepEqual(text.map(m => m.id), ['gemini-4.0-flash', 'gemini-3.8-flash']);
  http = mockHttp([{ status: 200, json: payload }]);
  const video = await geminiAdapter.listModels({ apiKey: 'k' }, 'video', http);
  assert.deepEqual(video.map(m => m.id), ['gemini-omni-1.2-flash']);
});

test('中转站地址只填域名自动补 /v1，没选模型测试连接先查模型', async () => {
  const { openaiCompatAdapter, normalizeBase } = await import('../src/js/adapters/openai-compat.js');
  assert.equal(normalizeBase({ baseUrl: 'https://relay.example.com' }), 'https://relay.example.com/v1');
  assert.equal(normalizeBase({ baseUrl: 'https://relay.example.com/v1/' }), 'https://relay.example.com/v1');
  assert.equal(normalizeBase({ baseUrl: 'https://api.deepseek.com' }), 'https://api.deepseek.com');
  const http = mockHttp([{ status: 200, json: { data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.3-astra' }] } }]);
  const r = await openaiCompatAdapter.testConnection(
    { apiKey: 'k', baseUrl: 'https://relay.example.com', model: '' }, http);
  assert.equal(http.calls[0].url, 'https://relay.example.com/v1/models');
  assert.match(r.message, /查到 2 个模型/);
});

test('OpenAI 官方文本+图片，中转站兼容生图生视频', async () => {
  const { openaiAdapter, openaiCompatAdapter } = await import('../src/js/adapters/openai-compat.js');
  assert.deepEqual(openaiAdapter.modules, ['text', 'image']);
  let http = mockHttp([{ status: 200, json: { data: [{ b64_json: 'AAAA' }] } }]);
  const im = await openaiAdapter.generateImages({ apiKey: 'k', model: 'gpt-image-2.6-flare' },
    { prompt: '山', count: 1, aspect: '16:9' }, http);
  assert.equal(http.calls[0].url, 'https://api.openai.com/v1/images/generations');
  assert.equal(im.images[0].url, 'data:image/png;base64,AAAA');

  http = mockHttp([
    { status: 200, json: { id: 'vid1', status: 'queued' } },
    { status: 200, json: { id: 'vid1', status: 'completed' } },
  ]);
  const cfg = { apiKey: 'k', baseUrl: 'https://relay.example.com', model: 'sora-2' };
  const task = await openaiCompatAdapter.createVideo(cfg,
    { prompt: 'p', aspect: '9:16', duration: 10, firstFrame: { url: 'data:image/jpeg;base64,BBBB' } }, http);
  assert.equal(http.calls[0].url, 'https://relay.example.com/v1/videos');
  assert.equal(http.calls[0].body.input_reference.image_url, 'data:image/jpeg;base64,BBBB');
  const done = await openaiCompatAdapter.pollVideo(cfg, task, http);
  assert.equal(done.videoUrl, 'https://relay.example.com/v1/videos/vid1/content');
  assert.equal(done.needsAuth, true);
});
