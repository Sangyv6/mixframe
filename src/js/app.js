import { ADAPTERS, adaptersForModule, BUNDLES } from './adapters/registry.js';
import { buildPromptMessages, buildSplitMessages, parseSegments } from './prompt-template.js';
import { store, loadKeys, saveKeys, keysAreSecure, addLedger, monthSpent, buildExport, applyImport } from './store.js';
import { isTauri } from './http.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

let config = store.config;
let keys = {};
let state = {
  tier: 'standard', aspect: '16:9', previewCount: 1,
  versions: [], currentId: null, videoTask: null, polling: false,
  referenceImages: [], previews: [], firstFrame: null,
  videoMode: 'single', segments: [], segmentResults: [], fetchedModels: {}, sampleLoaded: false,
};

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = isError ? 'error' : '';
  setTimeout(() => t.classList.add('hidden'), isError ? 5000 : 2600);
}
function fail(e) { console.error(e); toast(e?.message || '出错了，请重试', true); }

function adapterOf(module) { return ADAPTERS[config[module].provider] || ADAPTERS.demo; }
function cfgOf(module) {
  const c = config[module];
  return { ...c, module, apiKey: keys[c.provider] || '' };
}
function isDemo() {
  return ['text', 'image', 'video'].some(m => config[m].provider === 'demo');
}

// ---------- 视频播放器（倍速/进度条/全屏） ----------
function fmtTime(t) {
  if (!Number.isFinite(t)) return '0:00';
  const m = Math.floor(t / 60), sec = Math.floor(t % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}
function enhanceVideo(v) {
  if (v.dataset.enhanced) return;
  v.dataset.enhanced = '1';
  v.removeAttribute('controls');
  v.preload = 'auto';
  const rawSrc = v.getAttribute('src') || '';
  if (rawSrc && !/^https?:/i.test(rawSrc) && !rawSrc.startsWith('blob:') && !rawSrc.startsWith('data:')) {
    fetch(rawSrc).then(r => r.blob()).then(b => {
      const wasPlaying = !v.paused;
      v.src = URL.createObjectURL(b);
      if (wasPlaying) v.play().catch(() => {});
    }).catch(() => {});
  }
  const wrap = document.createElement('div');
  wrap.className = 'player';
  v.parentNode.insertBefore(wrap, v);
  wrap.appendChild(v);
  const bar = document.createElement('div');
  bar.className = 'player-bar';
  bar.innerHTML = `
    <button class="p-play" title="播放/暂停">▶</button>
    <input class="p-seek" type="range" min="0" max="1000" value="0">
    <span class="p-time">0:00 / 0:00</span>
    <select class="p-speed" title="倍速">
      <option value="0.5">0.5x</option><option value="1" selected>1x</option>
      <option value="1.5">1.5x</option><option value="2">2x</option>
    </select>
    <button class="p-full" title="全屏">⛶</button>`;
  wrap.appendChild(bar);
  const shield = document.createElement('div');
  shield.className = 'player-shield';
  wrap.appendChild(shield);
  const playBtn = bar.querySelector('.p-play');
  const seek = bar.querySelector('.p-seek');
  const time = bar.querySelector('.p-time');
  let seeking = false;
  const toggle = () => { v.paused ? v.play() : v.pause(); };
  playBtn.addEventListener('click', toggle);
  shield.addEventListener('click', toggle);
  v.addEventListener('play', () => {
    playBtn.textContent = '⏸';
    $$('video').forEach(o => { if (o !== v && !o.paused) o.pause(); });
  });
  v.addEventListener('pause', () => { playBtn.textContent = '▶'; });
  v.addEventListener('loadedmetadata', () => { time.textContent = `0:00 / ${fmtTime(v.duration)}`; });
  v.addEventListener('timeupdate', () => {
    if (!seeking && v.duration) seek.value = Math.round(v.currentTime / v.duration * 1000);
    time.textContent = `${fmtTime(v.currentTime)} / ${fmtTime(v.duration)}`;
  });
  seek.addEventListener('input', () => {
    seeking = true;
    if (v.duration) {
      v.currentTime = seek.value / 1000 * v.duration;
      time.textContent = `${fmtTime(v.currentTime)} / ${fmtTime(v.duration)}`;
    }
  });
  seek.addEventListener('change', () => { seeking = false; });
  bar.querySelector('.p-speed').addEventListener('change', e => { v.playbackRate = Number(e.target.value); });
  bar.querySelector('.p-full').addEventListener('click', () => {
    (wrap.requestFullscreen || v.requestFullscreen)?.call(wrap.requestFullscreen ? wrap : v);
  });
}
$$('#tabs button').forEach(b => b.addEventListener('click', () => stopAllVideos()));
document.addEventListener('visibilitychange', () => { if (document.hidden) stopAllVideos(); });
new MutationObserver(() => $$('#video-result video, #segment-results video, #stitch-result video')
  .forEach(enhanceVideo)).observe(document.body, { childList: true, subtree: true });

// ---------- 预算 ----------
function checkBudget(estimate) {
  const budget = Number(config.budgetMonthly) || 0;
  if (!budget || !estimate?.amount) return true;
  const spent = monthSpent();
  if (spent + estimate.amount > budget) {
    return confirm(`本月预估已花 ¥${spent.toFixed(2)}，加上这次约 ¥${estimate.amount.toFixed(2)} 将超过预算 ¥${budget}。仍要继续吗？`);
  }
  return true;
}
function recordCost(module, estimate, note) {
  if (!estimate) return;
  addLedger({
    module, provider: config[module].provider, model: config[module].model,
    cost: estimate.amount || 0, currency: estimate.currency || 'CNY', note,
  });
  renderLedger();
}

// ---------- 创作 ----------
function segInit(id, key, parse = v => v) {
  $(id).addEventListener('click', e => {
    const btn = e.target.closest('button'); if (!btn) return;
    $$(id + ' button').forEach(b => b.classList.toggle('active', b === btn));
    state[key] = parse(btn.dataset.v);
    refreshEstimates(); refreshDurations();
  });
}
segInit('#tier-seg', 'tier');
segInit('#aspect-seg', 'aspect');
segInit('#preview-count', 'previewCount', Number);
segInit('#video-mode', 'videoMode');
$('#video-mode').addEventListener('click', () => {
  const long = state.videoMode !== 'single';
  $('#duration-wrap').classList.toggle('hidden', long);
  $('#long-note').classList.toggle('hidden', !long);
  $('#segment-area').classList.toggle('hidden', !long);
  $('#gen-video').textContent = long ? `生成长视频（${state.videoMode} 秒）` : '生成视频';
  refreshEstimates();
  if (state.sampleLoaded && $('#video-result video')) renderSampleVideo();
});

// ---------- 内置展示示例（飞机窗外云海） ----------
const SAMPLE_PROMPTS = {
  brief: '民航客机舷窗外的高空云海，真实航空摄影，横向宽银幕。镜头从舷窗内缓缓前推，窗框退到画面边缘，展开辽阔云海与一小段机翼，云层柔软、阳光温暖，画面安静轻盈。',
  standard: '以民航客机舷窗外的高空云海为主体，真实航空摄影风格，横向宽银幕构图。舷窗内缘只在左侧和下方少量入画，一小段机翼从右下方斜向远处伸展。镜头平顺前推，窗框逐渐退至边缘，云海随飞机巡航产生缓慢相对位移；近处云团丰厚柔软，远处云层渐密渐平，上方天空由浅蓝过渡到深蓝，阳光温暖、氛围安静辽阔。',
  detailed: `以民航客机舷窗外的高空云海为唯一视觉主体，真实航空摄影风格，营造安静、辽阔、轻盈的旅行氛围。横向宽银幕构图，画面以层层铺展的云海与远处天际线为主，舷窗内缘仅在左侧和下方少量入画，作为自然前景框架；一小段机翼从右下方斜向远处伸展，不喧宾夺主。窗外为晴朗高空，近处云团丰厚柔软，远处云层逐渐细密平缓，上方天空由浅蓝过渡至清透的深蓝，地平线自然平直。

开场：镜头位于靠窗乘客的视线高度，中近景呈现舷窗轮廓与窗外云层。舱内保持低亮度，浅灰色窗框带有细腻磨砂质感，边缘被窗外柔光轻轻勾亮，不出现乘客或客舱杂物。焦点落在窗外，窗框略微虚化，玻璃仅保留极轻微、符合真实材质的反射，不遮挡景色。镜头缓慢向舷窗靠近，云海随飞机巡航产生舒缓的相对位移，避免明显抖动。

推进：镜头平顺前推，窗框逐渐退至画面边缘，展开更开阔的云海全景。构图以下方大片云层承托上方晴空，天际线位于画面上部，机翼作为斜向引导线指向远方。侧前方低角度阳光洒在云面上，形成暖白色高光与淡蓝阴影；云团边缘蓬松，层层错落，近景云朵缓慢掠过，中远景保持稳定，营造真实高空巡航的速度感与空间纵深。

收尾：镜头继续缓慢前移并轻微上摇，云海向天际线无限延展，画面由舷窗内的私密视角过渡为辽阔高空全景。光线保持温暖柔和，色彩以清透蓝天、暖白云层和浅灰机翼为主，饱和度自然。结尾停留在云海与晴空交汇的开阔画面，节奏舒缓、无转场特效、无文字、无水印，呈现真实、治愈、令人向往的云端旅行感。`,
};
const SAMPLE_VIDEOS = { single: ['assets/sample-4.mp4', '单段 · 4 秒'], 20: ['assets/sample-20.mp4', '长视频 · 20 秒'], 30: ['assets/sample-30.mp4', '长视频 · 30 秒'] };

function stopAllVideos() {
  $$('video').forEach(v => { try { v.pause(); } catch {} });
}
function renderSampleVideo() {
  stopAllVideos();
  const [src, label] = SAMPLE_VIDEOS[state.videoMode] || SAMPLE_VIDEOS.single;
  $('#video-result').innerHTML = `
    <p class="hint">展示示例成片（${label}）· 切换上方模式可看不同长度</p>
    <video class="result-video" src="${src}" playsinline preload="auto"></video>
    <div class="row"><a class="download-btn" href="${src}" download>下载示例视频</a></div>`;
  $('#segment-results').innerHTML = '';
}

$('#load-sample').addEventListener('click', () => {
  state.sampleLoaded = true;
  state.tier = 'detailed';
  $$('#tier-seg button').forEach(b => b.classList.toggle('active', b.dataset.v === 'detailed'));
  $('#idea').value = '飞机窗外云海';
  $('#prompt').value = '';
  state.versions = [];
  renderVersions();
  state.previews = [];
  state.firstFrame = null;
  renderPreviews();
  stopAllVideos();
  $('#video-result').innerHTML = '';
  $('#segment-results').innerHTML = '';
  for (const id of ['#prompt-area', '#preview-area', '#video-area']) $(id).classList.add('hidden');
  toast('展示示例已载入：点「写提示词」开始第一步');
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
$('#idea').addEventListener('input', e => {
  if (state.sampleLoaded && e.target.value.trim() !== '飞机窗外云海') state.sampleLoaded = false;
});

$('#tier-seg').addEventListener('click', () => {
  if (state.sampleLoaded) $('#prompt').value = SAMPLE_PROMPTS[state.tier];
});

function refreshEstimates() {
  const t = adapterOf('text').estimateCost?.(cfgOf('text'), { inputChars: 800, outputChars: 1200 });
  $('#prompt-estimate').textContent = t ? `预估费用约 ¥${t.amount.toFixed(3)}（${t.note || '预估，以平台账单为准'}）` : '';
  const im = adapterOf('image').estimateCost?.(cfgOf('image'), { count: state.previewCount });
  $('#preview-estimate').textContent = im ? `预估费用约 ¥${im.amount.toFixed(2)}（预估，以平台账单为准）` : '';
  const dur = state.videoMode === 'single' ? (Number($('#duration').value) || 5) : Number(state.videoMode);
  const v = adapterOf('video').estimateCost?.(cfgOf('video'), { duration: dur });
  $('#video-estimate').textContent = v ? `预估费用约 ¥${v.amount.toFixed(2)}（预估，以平台账单为准）` : '';
}

function refreshDurations() {
  const adapter = adapterOf('video');
  const model = (adapter.models.video || []).find(m => m.id === config.video.model) || adapter.models.video?.[0];
  const durations = model?.durations || [5, 10];
  const sel = $('#duration');
  const prev = sel.value;
  sel.innerHTML = durations.map(d => `<option value="${d}">${d} 秒</option>`).join('');
  if (durations.map(String).includes(prev)) sel.value = prev;
  refreshEstimates();
}
$('#duration').addEventListener('change', refreshEstimates);

function saveToHistory(patch) {
  const list = store.history;
  if (!state.currentId) {
    state.currentId = 'h' + Date.now();
    list.unshift({ id: state.currentId, ts: Date.now(), idea: $('#idea').value, tier: state.tier, aspect: state.aspect, versions: [], previews: [], videoUrl: null });
  }
  const item = list.find(h => h.id === state.currentId);
  Object.assign(item, patch);
  store.history = list.slice(0, 200);
  renderHistory();
}

async function writePrompt(revise = false) {
  if (state.sampleLoaded && !revise) {
    const btn = $('#write-prompt');
    btn.disabled = true; btn.textContent = '生成中…';
    await new Promise(r => setTimeout(r, 700));
    $('#prompt').value = SAMPLE_PROMPTS[state.tier];
    state.versions = [SAMPLE_PROMPTS[state.tier]];
    renderVersions();
    $('#prompt-area').classList.remove('hidden');
    $('#preview-area').classList.remove('hidden');
    btn.disabled = false; btn.textContent = '写提示词';
    $('#prompt-area').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const idea = $('#idea').value.trim();
  if (!idea && !revise) return toast('先写一下大概内容', true);
  const adapter = adapterOf('text');
  const estimate = adapter.estimateCost?.(cfgOf('text'), { inputChars: 800, outputChars: 1200 });
  if (!checkBudget(estimate)) return;
  const btn = revise ? $('#revise-btn') : $('#write-prompt');
  btn.disabled = true; btn.textContent = '生成中…';
  try {
    let messages = buildPromptMessages({
      idea, tier: state.tier, aspect: state.aspect,
      reviseOf: revise ? $('#prompt').value : '',
      instruction: revise ? $('#revise-input').value.trim() : '',
      referenceCount: state.referenceImages.length,
    });
    messages = withReferenceVision(adapter, messages);
    const { text } = await adapter.generateText(cfgOf('text'), messages);
    $('#prompt').value = text;
    state.versions.push(text);
    renderVersions();
    $('#prompt-area').classList.remove('hidden');
    if (config.image.enabled !== false) $('#preview-area').classList.remove('hidden');
    $('#video-area').classList.remove('hidden');
    recordCost('text', estimate, revise ? '润色提示词' : '写提示词');
    saveToHistory({ idea, tier: state.tier, aspect: state.aspect, versions: state.versions, prompt: text });
    refreshEstimates();
  } catch (e) { fail(e); }
  finally { btn.disabled = false; btn.textContent = revise ? '润色' : '写提示词'; }
}
$('#write-prompt').addEventListener('click', () => writePrompt(false));
$('#revise-btn').addEventListener('click', () => writePrompt(true));

function renderVersions() {
  $('#versions').innerHTML = state.versions.map((_, i) =>
    `<button data-i="${i}">版本 ${i + 1}${i === state.versions.length - 1 ? '（当前）' : ''}</button>`).join('');
}
$('#versions').addEventListener('click', e => {
  const i = e.target.closest('button')?.dataset.i;
  if (i !== undefined) $('#prompt').value = state.versions[Number(i)];
});

$('#gen-preview').addEventListener('click', async () => {
  if (state.sampleLoaded) {
    const btn = $('#gen-preview');
    btn.disabled = true; btn.textContent = '生成中…';
    await new Promise(r => setTimeout(r, 700));
    state.previews = ['assets/sample-preview.jpg'];
    state.firstFrame = 'assets/sample-preview.jpg';
    renderPreviews();
    $('#video-area').classList.remove('hidden');
    btn.disabled = false; btn.textContent = '生成预览图';
    $('#preview-area').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const adapter = adapterOf('image');
  const estimate = adapter.estimateCost?.(cfgOf('image'), { count: state.previewCount });
  if (!checkBudget(estimate)) return;
  const btn = $('#gen-preview');
  btn.disabled = true; btn.textContent = '生成中…';
  try {
    const { images } = await adapter.generateImages(cfgOf('image'), {
      prompt: $('#prompt').value, count: state.previewCount, aspect: state.aspect,
      referenceImages: state.referenceImages,
    });
    state.previews = images.map(i => i.url);
    if (state.firstFrame && !state.previews.includes(state.firstFrame)) state.firstFrame = null;
    renderPreviews();
    recordCost('image', estimate, `预览图 ×${images.length}`);
    saveToHistory({ previews: state.previews, referenceCount: state.referenceImages.length });
  } catch (e) { fail(e); }
  finally { btn.disabled = false; btn.textContent = '生成预览图'; }
});
$('#preview-grid').addEventListener('click', e => {
  const btn = e.target.closest('.first-btn');
  if (btn) {
    const url = state.previews[Number(btn.dataset.i)];
    state.firstFrame = state.firstFrame === url ? null : url;
    renderPreviews();
    toast(state.firstFrame ? '已设为首帧，视频将从这张图开始' : '已取消首帧');
    return;
  }
  if (e.target.tagName === 'IMG') openViewer(`<img src="${e.target.src}" alt="预览图">`);
});
function renderPreviews() {
  $('#first-frame-note').classList.toggle('hidden', !state.previews.length);
  $('#preview-grid').innerHTML = state.previews.map((url, i) => `
    <div class="preview-item ${state.firstFrame === url ? 'selected' : ''}">
      <img src="${url}" alt="预览图 ${i + 1}">
      <button class="first-btn" data-i="${i}">${state.firstFrame === url ? '✓ 已设为首帧' : '设为首帧'}</button>
    </div>`).join('');
}

// ---------- 参考图 ----------
function withReferenceVision(adapter, messages) {
  if (!state.referenceImages.length || !adapter.capabilities?.visionText) return messages;
  const out = messages.map(m => ({ ...m }));
  const last = out[out.length - 1];
  last.content = [
    { type: 'text', text: last.content },
    ...state.referenceImages.map(r => ({ type: 'image_url', image_url: { url: r.url } })),
  ];
  return out;
}
function renderRefs() {
  $('#ref-grid').innerHTML = state.referenceImages.map((r, i) => `
    <div class="ref-thumb"><img src="${r.url}" alt="参考图 ${i + 1}">
    <button data-ref-del="${i}" title="移除">✕</button></div>`).join('');
  $('#ref-count').textContent = state.referenceImages.length
    ? `已加 ${state.referenceImages.length} 张 · 写提示词、预览图、视频都会借鉴其风格`
    : '可选，最多 6 张 · 只借鉴色调/风格，不原样搬进视频';
}
$('#ref-grid').addEventListener('click', e => {
  const i = e.target.closest('[data-ref-del]')?.dataset.refDel;
  if (i === undefined) return;
  state.referenceImages.splice(Number(i), 1);
  renderRefs();
});
$('#ref-input').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const file of files) {
    if (state.referenceImages.length >= 6) { toast('参考图最多 6 张', true); break; }
    try { state.referenceImages.push({ name: file.name, url: await compressImage(file) }); }
    catch { toast(`「${file.name}」读取失败`, true); }
  }
  renderRefs();
});
// 本地图压缩到最长边 1536 再转 data URL，避免请求体过大
function compressImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      const scale = Math.min(1, 1536 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = reject;
    img.src = objUrl;
  });
}
// 预览图可能是公网链接，部分平台只收 Base64：统一转成 data URL
async function ensureDataUrl(url) {
  if (!url || url.startsWith('data:')) return url;
  if (isTauri()) {
    try { return await window.__TAURI__.core.invoke('fetch_base64', { url }); }
    catch { return url; }
  }
  try {
    const blob = await (await fetch(url)).blob();
    return await new Promise(res => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => res(url);
      r.readAsDataURL(blob);
    });
  } catch { return url; }
}

// ---------- 长视频拆段 ----------
function segmentCount() { return state.videoMode === 'single' ? 1 : Number(state.videoMode) / 10; }
function collectSegments() {
  const areas = $$('#segment-list textarea');
  if (areas.length) state.segments = areas.map(a => a.value.trim());
  return state.segments;
}
function renderSegments() {
  $('#segment-list').innerHTML = state.segments.map((text, i) => `
    <div class="segment-card">
      <h4>第 ${i + 1} 段${i > 0 ? '（承接上一段尾帧）' : ''}</h4>
      <textarea rows="5">${escapeHtml(text)}</textarea>
    </div>`).join('');
}
async function splitSegments() {
  const prompt = $('#prompt').value.trim();
  if (!prompt) return toast('先写好提示词再拆分', true);
  const n = segmentCount();
  const btn = $('#split-btn');
  btn.disabled = true; btn.textContent = '拆分中…';
  try {
    const adapter = adapterOf('text');
    const { text } = await adapter.generateText(cfgOf('text'), buildSplitMessages({ prompt, segments: n }));
    state.segments = parseSegments(text, n, prompt);
    renderSegments();
    $('#segment-status').textContent = `已拆成 ${n} 段，可逐段修改`;
  } catch (e) {
    state.segments = parseSegments('', n, prompt);
    renderSegments();
    $('#segment-status').textContent = 'AI 拆分失败，已用原提示词加承接说明兜底，可手动改';
  } finally { btn.disabled = false; btn.textContent = '拆分提示词'; }
}
$('#split-btn').addEventListener('click', splitSegments);

// 抽视频尾帧作下一段首帧（尾帧接力）
function extractTailFrame(src) {
  return new Promise(resolve => {
    if (!src) return resolve(null);
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), 15000);
    video.onloadedmetadata = () => {
      video.currentTime = Math.max(0, (video.duration || 1) - 0.12);
    };
    video.onseeked = () => {
      clearTimeout(timer);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      } catch { resolve(null); }
    };
    video.onerror = () => { clearTimeout(timer); resolve(null); };
    video.src = src;
  });
}

async function generateOneVideo({ prompt, duration, firstFrame = null, referenceImages = [], onProgress }) {
  const adapter = adapterOf('video');
  const task = await adapter.createVideo(cfgOf('video'), {
    prompt, aspect: state.aspect, duration, firstFrame, referenceImages,
  });
  state.videoTask = task;
  let result = task.videoUrl || task.demo ? { status: 'succeeded', progress: 100, videoUrl: task.videoUrl, demo: task.demo } : null;
  while (!result && state.polling) {
    await new Promise(r => setTimeout(r, 4000));
    if (!state.polling) break;
    result = await adapter.pollVideo(cfgOf('video'), task);
    onProgress?.(result.progress ?? 50, result.status === 'succeeded' ? '完成' : '生成中，耐心等一下…');
    if (result.status === 'failed') throw new Error(result.error || '视频生成失败，请重试');
    if (result.status !== 'succeeded') result = null;
  }
  if (!state.polling) return { cancelled: true };
  let localPath = null;
  if (result.videoUrl && !result.videoUrl.startsWith('data:') && isTauri()) {
    try {
      onProgress?.(95, '保存成片到本地…');
      localPath = result.needsAuth
        ? await window.__TAURI__.core.invoke('download_media_auth', {
            url: result.videoUrl, filename: `mixframe-${Date.now()}.mp4`,
            apiKey: cfgOf('video').apiKey || '',
          })
        : await window.__TAURI__.core.invoke('download_media', {
            url: result.videoUrl, filename: `mixframe-${Date.now()}.mp4`,
          });
    } catch { toast('成片保存到本地失败，历史里先保留链接'); }
  }
  const playSrc = localPath ? window.__TAURI__.core.convertFileSrc(localPath) : result.videoUrl;
  return { videoUrl: result.videoUrl, localPath, playSrc, demo: result.demo };
}

function renderSegmentResults() {
  $('#segment-results').innerHTML = state.segmentResults.map((r, i) => `
    <div class="segment-result">
      <h4>第 ${i + 1} 段</h4>
      ${r.playSrc ? `<video src="${r.playSrc}" controls playsinline></video>
      <div class="row"><a href="${r.playSrc}" download="mixframe-第${i + 1}段.mp4">下载这一段</a></div>`
        : '<p class="hint">演示占位段</p>'}
    </div>`).join('');
  $('#stitch-row').classList.toggle('hidden',
    !(state.segmentResults.length >= 2 && state.segmentResults.every(r => r.playSrc)));
}

$('#gen-video').addEventListener('click', async () => {
  if (state.sampleLoaded) {
    const btn = $('#gen-video');
    const bar = $('#video-progress');
    btn.disabled = true;
    bar.classList.remove('hidden');
    bar.querySelector('div').style.width = '60%';
    bar.querySelector('span').textContent = '生成中…';
    await new Promise(r => setTimeout(r, 900));
    bar.classList.add('hidden');
    renderSampleVideo();
    btn.disabled = false;
    $('#video-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const adapter = adapterOf('video');
  const long = state.videoMode !== 'single';
  const duration = long ? 10 : (Number($('#duration').value) || 5);
  const totalDuration = long ? Number(state.videoMode) : duration;
  const estimate = adapter.estimateCost?.(cfgOf('video'), { duration: totalDuration });
  if (!checkBudget(estimate)) return;
  if (long && collectSegments().length !== segmentCount()) await splitSegments();
  const prompts = long ? collectSegments() : [$('#prompt').value];
  const btn = $('#gen-video');
  btn.disabled = true;
  $('#cancel-video').classList.remove('hidden');
  const bar = $('#video-progress');
  bar.classList.remove('hidden');
  state.polling = true;
  state.segmentResults = [];
  renderSegmentResults();
  $('#video-result').innerHTML = '';
  $('#stitch-result').innerHTML = '';
  try {
    let firstFrame = state.firstFrame
      ? { url: await ensureDataUrl(state.firstFrame) } : null;
    for (let i = 0; i < prompts.length; i++) {
      const segProgress = (pct, label) => setProgress(
        (i + pct / 100) / prompts.length * 100,
        prompts.length > 1 ? `第 ${i + 1}/${prompts.length} 段 · ${label}` : label);
      segProgress(5, '提交任务…');
      const result = await generateOneVideo({
        prompt: prompts[i], duration,
        firstFrame,
        referenceImages: firstFrame ? [] : state.referenceImages,
        onProgress: segProgress,
      });
      if (result.cancelled) { toast('已取消等待（平台任务可能仍在跑并计费）'); return; }
      state.segmentResults.push(result);
      renderSegmentResults();
      if (i < prompts.length - 1) {
        setProgress((i + 1) / prompts.length * 100, '抽取尾帧，准备下一段…');
        const tail = await extractTailFrame(result.playSrc);
        firstFrame = tail ? { url: tail } : null;
        if (!tail) toast('尾帧抽取失败，下一段将用参考图/文字继续，连贯性可能打折', true);
      }
    }
    recordCost('video', estimate, long ? `长视频 ${totalDuration} 秒（${prompts.length} 段）` : `视频 ${duration} 秒`);
    const last = state.segmentResults[state.segmentResults.length - 1];
    if (!long && last?.playSrc) {
      $('#video-result').innerHTML = `<video src="${last.playSrc}" controls playsinline></video>`;
    } else if (last?.demo) {
      renderDemoVideo(last.demo);
    }
    saveToHistory({
      videoUrl: last?.videoUrl || null, localPath: last?.localPath || null,
      demoVideo: !!last?.demo,
      segments: state.segmentResults.map(r => ({ videoUrl: r.videoUrl, localPath: r.localPath })),
      segmentPrompts: prompts, referenceCount: state.referenceImages.length,
    });
    toast(long ? `长视频 ${prompts.length} 段都生成好了` : '视频生成好了');
  } catch (e) { fail(e); }
  finally {
    state.polling = false;
    btn.disabled = false;
    $('#cancel-video').classList.add('hidden');
    setTimeout(() => bar.classList.add('hidden'), 800);
  }
});

// ---------- 长视频拼接（软件内合成 WebM，含声音尽力而为） ----------
$('#stitch-btn').addEventListener('click', async () => {
  const btn = $('#stitch-btn');
  const status = $('#stitch-status');
  btn.disabled = true;
  try {
    const blob = await stitchSegments(state.segmentResults.map(r => r.playSrc), pct => {
      status.textContent = `拼接中 ${Math.round(pct)}%（实时合成，请勿切走）…`;
    });
    const url = URL.createObjectURL(blob);
    let savedNote = '';
    if (isTauri()) {
      try {
        const b64 = await blobToBase64(blob);
        const path = await window.__TAURI__.core.invoke('save_media_base64', {
          filename: `mixframe-long-${Date.now()}.webm`, data: b64,
        });
        savedNote = `已存本地：${path}`;
      } catch { savedNote = '存本地失败，可点下载保存'; }
    }
    $('#stitch-result').innerHTML = `
      <video src="${url}" controls playsinline></video>
      <div class="row"><a href="${url}" download="mixframe-长视频.webm">下载拼接成片</a>
      <span class="hint">${escapeHtml(savedNote)}</span></div>`;
    status.textContent = '拼接完成';
    saveToHistory({ stitched: true });
  } catch (e) {
    status.textContent = '';
    fail(new Error(`拼接失败：${e.message}。分段视频都在上面，可逐段下载后用剪辑软件拼。`));
  } finally { btn.disabled = false; }
});
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}
async function stitchSegments(sources, onProgress) {
  const first = await loadVideoMeta(sources[0]);
  const canvas = document.createElement('canvas');
  canvas.width = first.videoWidth || 1280;
  canvas.height = first.videoHeight || 720;
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(30);
  let audioCtx = null, audioDest = null;
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    audioDest = audioCtx.createMediaStreamDestination();
    for (const t of audioDest.stream.getAudioTracks()) stream.addTrack(t);
  } catch { /* 无声拼接 */ }
  const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
    .find(m => window.MediaRecorder?.isTypeSupported(m));
  if (!mime) throw new Error('当前环境不支持视频合成');
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
  const chunks = [];
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise(res => { recorder.onstop = res; });
  recorder.start(500);
  let total = 0;
  const durations = [];
  for (const src of sources) {
    const v = await loadVideoMeta(src);
    durations.push(v.duration || 10);
    total += v.duration || 10;
  }
  let elapsed = 0;
  for (let i = 0; i < sources.length; i++) {
    await playIntoCanvas(sources[i], canvas, ctx, audioCtx, audioDest, t => {
      onProgress?.((elapsed + t) / total * 100);
    });
    elapsed += durations[i];
  }
  recorder.stop();
  await done;
  if (audioCtx) audioCtx.close().catch(() => {});
  return new Blob(chunks, { type: mime.split(';')[0] });
}
function loadVideoMeta(src) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.crossOrigin = 'anonymous';
    v.onloadedmetadata = () => resolve(v);
    v.onerror = () => reject(new Error('有一段视频读不出来'));
    v.src = src;
  });
}
function playIntoCanvas(src, canvas, ctx, audioCtx, audioDest, onTime) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.playsInline = true; v.crossOrigin = 'anonymous';
    if (audioCtx && audioDest) {
      try {
        const source = audioCtx.createMediaElementSource(v);
        source.connect(audioDest);
      } catch { v.muted = true; }
    } else v.muted = true;
    let raf;
    const draw = () => {
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      onTime?.(v.currentTime || 0);
      if (!v.ended) raf = requestAnimationFrame(draw);
    };
    v.onplay = () => { audioCtx?.resume?.(); draw(); };
    v.onended = () => { cancelAnimationFrame(raf); resolve(); };
    v.onerror = () => reject(new Error('有一段视频播放失败'));
    v.src = src;
    v.play().catch(reject);
  });
}

$('#cancel-video').addEventListener('click', () => { state.polling = false; });
function setProgress(pct, label) {
  const bar = $('#video-progress');
  bar.querySelector('div').style.width = pct + '%';
  bar.querySelector('span').textContent = `${label} ${Math.round(pct)}%`;
}
function renderDemoVideo({ aspect }) {
  const [w, h] = aspect === '9:16' ? [360, 640] : aspect === '1:1' ? [480, 480] : [640, 360];
  $('#video-result').innerHTML = `<canvas id="demo-canvas" width="${w}" height="${h}"></canvas><p class="hint">演示占位动画（真实生成后这里播放视频，可双指/滚轮缩放）</p>`;
  const ctx = $('#demo-canvas').getContext('2d');
  const t0 = performance.now();
  (function frame(t) {
    const p = ((t - t0) / 6000) % 1;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#22303f'); g.addColorStop(1, '#0c1118');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(224,164,88,.9)';
    ctx.beginPath(); ctx.arc(w * (0.3 + 0.4 * p), h * 0.42, Math.min(w, h) * 0.07, 0, 7); ctx.fill();
    ctx.fillStyle = '#cfd8dc'; ctx.font = '18px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('演示占位视频', w / 2, h * 0.88);
    if (document.body.contains(ctx.canvas)) requestAnimationFrame(frame);
  })(t0);
}
$('#video-result').addEventListener('click', e => {
  if (e.target.tagName === 'VIDEO') openViewer(`<video src="${e.target.src}" controls autoplay playsinline></video>`);
});

// ---------- 历史 ----------
function renderHistory() {
  const list = store.history;
  $('#history-empty').classList.toggle('hidden', list.length > 0);
  $('#history-list').innerHTML = list.map(h => `
    <div class="history-item" data-id="${h.id}">
      <div class="meta">${new Date(h.ts).toLocaleString('zh-CN')} · ${h.aspect || ''}${h.segments?.length > 1 ? ` · 长视频 ${h.segments.length} 段` : h.localPath ? ' · 视频已存本地' : h.videoUrl ? ' · 有视频' : ''}${h.referenceCount ? ` · 参考图 ${h.referenceCount} 张` : ''}${h.demoVideo ? ' · 演示视频' : ''}</div>
      <div class="idea">${escapeHtml(h.idea || '（无标题）')}</div>
      <div class="prompt-preview">${escapeHtml(h.prompt || '')}</div>
      <div class="row">
        <button data-act="load">继续改</button>
        ${(h.videoUrl || h.localPath) ? `<button data-act="play">播放</button>` : ''}
        <button data-act="del">删除</button>
      </div>
    </div>`).join('');
}
$('#history-list').addEventListener('click', e => {
  const btn = e.target.closest('button'); if (!btn) return;
  const id = btn.closest('.history-item').dataset.id;
  const item = store.history.find(h => h.id === id);
  if (btn.dataset.act === 'del') {
    if (!confirm('删除这条记录？')) return;
    store.history = store.history.filter(h => h.id !== id);
    if (state.currentId === id) state.currentId = null;
    renderHistory();
  } else if (btn.dataset.act === 'play') {
    openViewer(`<video src="${playableSrc(item)}" controls autoplay playsinline></video>`);
  } else if (btn.dataset.act === 'load') {
    state.currentId = id;
    $('#idea').value = item.idea || '';
    state.versions = item.versions || (item.prompt ? [item.prompt] : []);
    $('#prompt').value = item.prompt || '';
    renderVersions();
    $('#prompt-area').classList.remove('hidden');
    $('#preview-area').classList.remove('hidden');
    $('#video-area').classList.remove('hidden');
    state.previews = item.previews || [];
    state.firstFrame = null;
    renderPreviews();
    state.segmentResults = (item.segments || []).map(seg => ({
      ...seg,
      playSrc: seg.localPath && isTauri() ? window.__TAURI__.core.convertFileSrc(seg.localPath) : seg.videoUrl,
    }));
    renderSegmentResults();
    if (item.segmentPrompts?.length > 1) {
      state.segments = item.segmentPrompts;
      renderSegments();
    }
    if ((item.videoUrl || item.localPath) && !(item.segments?.length > 1)) $('#video-result').innerHTML = `<video src="${playableSrc(item)}" controls playsinline></video>`;
    switchTab('create');
  }
});
function playableSrc(item) {
  if (item.localPath && isTauri()) return window.__TAURI__.core.convertFileSrc(item.localPath);
  return item.videoUrl;
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- 账本 ----------
function renderLedger() {
  $('#month-spent').textContent = '¥' + monthSpent().toFixed(2);
  $('#budget').value = config.budgetMonthly || 0;
  const names = { text: '提示词', image: '预览图', video: '视频' };
  $('#ledger-list').innerHTML = store.ledger.slice(0, 100).map(e => `
    <div class="ledger-item">
      <div>${names[e.module] || e.module} · ${escapeHtml(e.note || '')}<div class="muted">${new Date(e.ts).toLocaleString('zh-CN')} · ${escapeHtml(ADAPTERS[e.provider]?.name || e.provider)} ${escapeHtml(e.model || '')}</div></div>
      <div>¥${(e.cost || 0).toFixed(3)}</div>
    </div>`).join('') || '<p class="hint">暂无记录。</p>';
}
$('#budget').addEventListener('change', e => {
  config.budgetMonthly = Number(e.target.value) || 0;
  store.config = config;
  toast('预算已保存');
});

// ---------- 设置 ----------
const MODULE_LABEL = { text: '提示词模块', image: '预览图模块', video: '视频模块' };

function renderSettings() {
  $('#bundle-row').innerHTML = BUNDLES.map(b =>
    `<button data-bundle="${b.provider}">${b.label}</button>`).join('');
  $('#module-settings').innerHTML = ['text', 'image', 'video'].map(m => {
    const adapter = adapterOf(m);
    const providers = adaptersForModule(m);
    const presetModels = adapter.models[m] || [];
    const fetched = state.fetchedModels[m] || [];
    const models = [...presetModels, ...fetched.filter(f => !presetModels.some(p => p.id === f.id))];
    return `<div class="card module-card" data-module="${m}">
      <h3>${MODULE_LABEL[m]}${adapter.id === 'demo' ? '<span class="badge warn">演示</span>' : ''}</h3>
      ${m === 'image' ? `<label class="check"><input type="checkbox" class="m-enabled" ${config.image.enabled !== false ? 'checked' : ''}> 启用预览图（可关）</label>` : ''}
      <label>平台</label>
      <select class="m-provider">${providers.map(a =>
        `<option value="${a.id}" ${a.id === config[m].provider ? 'selected' : ''}>${a.name}</option>`).join('')}</select>
      ${adapter.capabilities?.customBaseUrl ? `<label>接口地址</label><input type="text" class="m-baseurl" placeholder="https://api.deepseek.com" value="${escapeHtml(config[m].baseUrl || '')}">` : ''}
      ${adapter.capabilities?.workspaceId ? `<label>业务空间 ID（可不填）</label><input type="text" class="m-workspace" placeholder="控制台「业务空间详情」里查看" value="${escapeHtml(config[m].workspaceId || '')}">` : ''}
      ${adapter.id !== 'demo' ? `<label>API Key</label><input type="password" class="m-key" placeholder="填入你的 API Key" value="${escapeHtml(keys[adapter.id] || '')}">` : ''}
      <label>模型</label>
      <select class="m-model">${models.map(mod =>
        `<option value="${mod.id}" ${mod.id === config[m].model ? 'selected' : ''}>${mod.label}</option>`).join('')}
        <option value="__custom" ${models.some(mod => mod.id === config[m].model) ? '' : 'selected'}>手动填模型名…</option></select>
      <input type="text" class="m-model-custom ${models.some(mod => mod.id === config[m].model) ? 'hidden' : ''}" placeholder="模型名" value="${escapeHtml(config[m].model || '')}">
      ${adapter.guide ? `<p class="hint">${escapeHtml(adapter.guide.steps)} <a href="${adapter.guide.url}" target="_blank" rel="noopener">打开${escapeHtml(adapter.guide.name)} ↗</a></p>` : ''}
      ${adapter.id !== 'demo' ? `<div class="row"><button class="m-test">测试连接</button><button class="m-models">查询可用模型</button><span class="hint m-test-result"></span></div>` : ''}
    </div>`;
  }).join('');
  $('#demo-banner').classList.toggle('hidden', !isDemo());
  $('#key-storage-note').textContent = keysAreSecure()
    ? 'API Key 加密保存在本机（桌面版密钥由系统钥匙串托管），只发给你所选的平台。'
    : '当前是浏览器演示模式，Key 存在浏览器本地存储里，不安全；正式版软件内加密保存。请勿在演示模式填真实 Key。';
}

async function persistModule(card) {
  const m = card.dataset.module;
  const provider = card.querySelector('.m-provider').value;
  const modelSel = card.querySelector('.m-model').value;
  const model = modelSel === '__custom' ? card.querySelector('.m-model-custom').value.trim() : modelSel;
  config[m] = { ...config[m], provider, model };
  const baseUrl = card.querySelector('.m-baseurl');
  if (baseUrl) config[m].baseUrl = baseUrl.value.trim();
  const ws = card.querySelector('.m-workspace');
  if (ws) config[m].workspaceId = ws.value.trim();
  const enabled = card.querySelector('.m-enabled');
  if (enabled) config[m].enabled = enabled.checked;
  const keyInput = card.querySelector('.m-key');
  if (keyInput) { keys[provider] = keyInput.value.trim(); await saveKeys(keys); }
  store.config = config;
  $('#demo-banner').classList.toggle('hidden', !isDemo());
  refreshDurations();
}

$('#module-settings').addEventListener('change', async e => {
  const card = e.target.closest('.module-card');
  if (e.target.classList.contains('m-provider')) {
    // 换平台后模型重置为该平台第一个推荐模型，并重渲染
    const m = card.dataset.module;
    const adapter = ADAPTERS[e.target.value];
    config[m] = { ...config[m], provider: e.target.value, model: adapter.models[m]?.[0]?.id || '' };
    if (adapter.capabilities?.presets && !config[m].baseUrl) config[m].baseUrl = adapter.capabilities.presets[0].baseUrl;
    store.config = config;
    delete state.fetchedModels[m];
    renderSettings(); refreshDurations();
    if (keys[e.target.value]) {
      const newCard = document.querySelector(`.module-card[data-module="${m}"]`);
      if (newCard) queryModels(newCard);
    }
    return;
  }
  if (e.target.classList.contains('m-model')) {
    card.querySelector('.m-model-custom').classList.toggle('hidden', e.target.value !== '__custom');
  }
  await persistModule(card);
  if (e.target.classList.contains('m-key') && e.target.value.trim()) {
    await queryModels(card);
  }
});
async function queryModels(card) {
  const m = card.dataset.module;
  const adapter = adapterOf(m);
  const out = card.querySelector('.m-test-result');
  if (!adapter.listModels) { out.textContent = '该平台不支持查询模型'; return; }
  if (!cfgOf(m).apiKey) { out.textContent = '先填 API Key，再查询可用模型'; return; }
  out.textContent = '查询可用模型中…';
  try {
    const models = await adapter.listModels(cfgOf(m), m);
    state.fetchedModels[m] = models;
    const preset = adapter.models[m] || [];
    const merged = [...preset, ...models.filter(f => !preset.some(p => p.id === f.id))];
    const sel = card.querySelector('.m-model');
    const current = config[m].model;
    sel.innerHTML = merged.map(mod =>
      `<option value="${escapeHtml(mod.id)}" ${mod.id === current ? 'selected' : ''}>${escapeHtml(mod.label)}</option>`).join('')
      + `<option value="__custom" ${merged.some(mod => mod.id === current) ? '' : 'selected'}>手动填模型名…</option>`;
    card.querySelector('.m-model-custom').classList.toggle('hidden', merged.some(mod => mod.id === current));
    out.textContent = `✓ 查到 ${models.length} 个可用模型，已加入下拉框`;
  } catch (err) { out.textContent = '✗ ' + err.message; }
}

$('#module-settings').addEventListener('click', async e => {
  if (e.target.classList.contains('m-models')) {
    const card = e.target.closest('.module-card');
    await persistModule(card);
    await queryModels(card);
    return;
  }
  if (!e.target.classList.contains('m-test')) return;
  const card = e.target.closest('.module-card');
  const m = card.dataset.module;
  await persistModule(card);
  const out = card.querySelector('.m-test-result');
  out.textContent = '测试中…';
  try {
    const r = await adapterOf(m).testConnection(cfgOf(m));
    out.textContent = '✓ ' + (r.message || '连接成功');
  } catch (err) { out.textContent = '✗ ' + err.message; }
});

$('#bundle-row').addEventListener('click', async e => {
  const provider = e.target.closest('button')?.dataset.bundle;
  if (!provider) return;
  const adapter = ADAPTERS[provider];
  for (const m of adapter.modules) {
    config[m] = { ...config[m], provider, model: adapter.models[m]?.[0]?.id || '' };
  }
  store.config = config;
  state.fetchedModels = {};
  renderSettings(); refreshDurations();
  toast(adapter.modules.length === 3
    ? `已套用${adapter.name}，在任意模块填一次 Key 即可（三个模块共用）`
    : `已套用${adapter.name}（${adapter.modules.length} 个模块），其余模块请另选平台`);
});

// ---------- 导入导出 ----------
$('#export-keys').addEventListener('change', e => $('#export-pwd').classList.toggle('hidden', !e.target.checked));
$('#export-btn').addEventListener('click', async () => {
  try {
    const text = await buildExport({ includeKeys: $('#export-keys').checked, password: $('#export-pwd').value });
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `mixframe-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('已导出');
  } catch (e) { fail(e); }
});
$('#import-file').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const r = await applyImport(await file.text(), $('#import-pwd').value);
    config = store.config; keys = await loadKeys();
    renderSettings(); renderHistory(); renderLedger(); refreshDurations();
    toast(r.importedKeys ? '导入完成（含 API Key）' : '导入完成');
  } catch (err) { fail(err); }
  e.target.value = '';
});

// ---------- 版本与更新检查 ----------
let appVersion = '0.2.1';
(async () => {
  try {
    const v = await window.__TAURI__?.app?.getVersion?.();
    if (v) appVersion = v;
  } catch {}
  const el = $('#app-version');
  if (el) el.textContent = 'v' + appVersion;
})();
function versionGt(a, b) {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i]||0) !== (pb[i]||0)) return (pa[i]||0) > (pb[i]||0); }
  return false;
}
$('#check-update').addEventListener('click', async () => {
  const note = $('#update-note');
  note.textContent = '检查中…';
  try {
    if (isTauri() && window.__TAURI__.updater) {
      const update = await window.__TAURI__.updater.check();
      if (!update) { note.textContent = '已是最新版'; return; }
      if (confirm(`发现新版 ${update.version}，现在下载安装？`)) {
        await update.downloadAndInstall();
        await window.__TAURI__.process.relaunch();
      }
      return;
    }
    const r = await fetch('https://api.github.com/repos/Sangyv6/mixframe/releases/latest');
    if (!r.ok) throw new Error('暂时查不到更新信息');
    const j = await r.json();
    if (!versionGt(j.tag_name || 'v0', appVersion)) { note.textContent = `已是最新版 v${appVersion}`; return; }
    note.innerHTML = `发现新版 ${escapeHtml(j.tag_name || '')}（当前 v${appVersion}），<a href="${j.html_url}" target="_blank" rel="noopener">去下载 ↗</a>（安卓下载 APK 后点安装确认）`;
  } catch (e) { note.textContent = e.message; }
});

// ---------- 查看器缩放（双指 + 滚轮） ----------
let view = { scale: 1, x: 0, y: 0 };
function applyView() { $('#viewer-inner').style.transform = `translate(${view.x}px,${view.y}px) scale(${view.scale})`; }
function openViewer(html) {
  $('#viewer-inner').innerHTML = html;
  view = { scale: 1, x: 0, y: 0 }; applyView();
  $('#viewer').classList.remove('hidden');
}
$('#viewer-close').addEventListener('click', () => $('#viewer').classList.add('hidden'));
$('#viewer').addEventListener('wheel', e => {
  e.preventDefault();
  view.scale = Math.min(6, Math.max(0.5, view.scale * (e.deltaY < 0 ? 1.12 : 0.89)));
  applyView();
}, { passive: false });
let pointers = new Map(), lastDist = 0, lastPos = null;
const viewerEl = $('#viewer');
viewerEl.addEventListener('pointerdown', e => { pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); lastPos = { x: e.clientX, y: e.clientY }; });
viewerEl.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const pts = [...pointers.values()];
  if (pts.length === 2) {
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (lastDist) view.scale = Math.min(6, Math.max(0.5, view.scale * d / lastDist));
    lastDist = d;
  } else if (pts.length === 1 && lastPos && view.scale > 1) {
    view.x += e.clientX - lastPos.x; view.y += e.clientY - lastPos.y;
  }
  lastPos = { x: e.clientX, y: e.clientY };
  applyView();
});
const endPointer = e => { pointers.delete(e.pointerId); lastDist = 0; };
viewerEl.addEventListener('pointerup', endPointer);
viewerEl.addEventListener('pointercancel', endPointer);

// ---------- 标签页 ----------
function switchTab(name) {
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + name));
}
$('#tabs').addEventListener('click', e => {
  const name = e.target.closest('button')?.dataset.tab;
  if (name) switchTab(name);
});

// ---------- 启动 ----------
(async () => {
  keys = await loadKeys();
  renderSettings(); renderHistory(); renderLedger(); refreshDurations();
})();
