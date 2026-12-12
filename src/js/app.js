import { ADAPTERS, adaptersForModule, BUNDLES } from './adapters/registry.js';
import { buildPromptMessages } from './prompt-template.js';
import { store, loadKeys, saveKeys, keysAreSecure, addLedger, monthSpent, buildExport, applyImport } from './store.js';
import { isTauri } from './http.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

let config = store.config;
let keys = {};
let state = {
  tier: 'standard', aspect: '16:9', previewCount: 1,
  versions: [], currentId: null, videoTask: null, polling: false,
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

function refreshEstimates() {
  const t = adapterOf('text').estimateCost?.(cfgOf('text'), { inputChars: 800, outputChars: 1200 });
  $('#prompt-estimate').textContent = t ? `预估费用约 ¥${t.amount.toFixed(3)}（${t.note || '预估，以平台账单为准'}）` : '';
  const im = adapterOf('image').estimateCost?.(cfgOf('image'), { count: state.previewCount });
  $('#preview-estimate').textContent = im ? `预估费用约 ¥${im.amount.toFixed(2)}（预估，以平台账单为准）` : '';
  const dur = Number($('#duration').value) || 5;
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
  const idea = $('#idea').value.trim();
  if (!idea && !revise) return toast('先写一下大概内容', true);
  const adapter = adapterOf('text');
  const estimate = adapter.estimateCost?.(cfgOf('text'), { inputChars: 800, outputChars: 1200 });
  if (!checkBudget(estimate)) return;
  const btn = revise ? $('#revise-btn') : $('#write-prompt');
  btn.disabled = true; btn.textContent = '生成中…';
  try {
    const messages = buildPromptMessages({
      idea, tier: state.tier, aspect: state.aspect,
      reviseOf: revise ? $('#prompt').value : '',
      instruction: revise ? $('#revise-input').value.trim() : '',
    });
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
  const adapter = adapterOf('image');
  const estimate = adapter.estimateCost?.(cfgOf('image'), { count: state.previewCount });
  if (!checkBudget(estimate)) return;
  const btn = $('#gen-preview');
  btn.disabled = true; btn.textContent = '生成中…';
  try {
    const { images } = await adapter.generateImages(cfgOf('image'), {
      prompt: $('#prompt').value, count: state.previewCount, aspect: state.aspect,
    });
    $('#preview-grid').innerHTML = images.map(im => `<img src="${im.url}" alt="预览图">`).join('');
    recordCost('image', estimate, `预览图 ×${images.length}`);
    saveToHistory({ previews: images.map(i => i.url) });
  } catch (e) { fail(e); }
  finally { btn.disabled = false; btn.textContent = '生成预览图'; }
});
$('#preview-grid').addEventListener('click', e => {
  if (e.target.tagName === 'IMG') openViewer(`<img src="${e.target.src}" alt="预览图">`);
});

$('#gen-video').addEventListener('click', async () => {
  const adapter = adapterOf('video');
  const duration = Number($('#duration').value) || 5;
  const estimate = adapter.estimateCost?.(cfgOf('video'), { duration });
  if (!checkBudget(estimate)) return;
  const btn = $('#gen-video');
  btn.disabled = true;
  $('#cancel-video').classList.remove('hidden');
  const bar = $('#video-progress');
  bar.classList.remove('hidden');
  setProgress(5, '提交任务…');
  state.polling = true;
  try {
    const task = await adapter.createVideo(cfgOf('video'), {
      prompt: $('#prompt').value, aspect: state.aspect, duration,
    });
    state.videoTask = task;
    let result;
    while (state.polling) {
      await new Promise(r => setTimeout(r, 4000));
      if (!state.polling) break;
      result = await adapter.pollVideo(cfgOf('video'), task);
      setProgress(result.progress ?? 50, result.status === 'succeeded' ? '完成' : '生成中，耐心等一下…');
      if (result.status === 'succeeded') break;
      if (result.status === 'failed') throw new Error(result.error || '视频生成失败，请重试');
    }
    if (!state.polling) { toast('已取消等待（平台任务可能仍在跑并计费）'); return; }
    recordCost('video', estimate, `视频 ${duration} 秒`);
    if (result.videoUrl) {
      let localPath = null;
      if (isTauri()) {
        try {
          setProgress(95, '保存成片到本地…');
          localPath = await window.__TAURI__.core.invoke('download_media', {
            url: result.videoUrl, filename: `mixframe-${Date.now()}.mp4`,
          });
        } catch (e) { toast('成片保存到本地失败，历史里先保留链接'); }
      }
      const playSrc = localPath ? window.__TAURI__.core.convertFileSrc(localPath) : result.videoUrl;
      $('#video-result').innerHTML = `<video src="${playSrc}" controls playsinline></video>`;
      saveToHistory({ videoUrl: result.videoUrl, localPath });
    } else if (result.demo) {
      renderDemoVideo(result.demo);
      saveToHistory({ videoUrl: null, demoVideo: true });
    }
    toast('视频生成好了');
  } catch (e) { fail(e); }
  finally {
    state.polling = false;
    btn.disabled = false;
    $('#cancel-video').classList.add('hidden');
    setTimeout(() => bar.classList.add('hidden'), 800);
  }
});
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
      <div class="meta">${new Date(h.ts).toLocaleString('zh-CN')} · ${h.aspect || ''}${h.localPath ? ' · 视频已存本地' : h.videoUrl ? ' · 有视频' : ''}${h.demoVideo ? ' · 演示视频' : ''}</div>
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
    if (item.previews?.length) $('#preview-grid').innerHTML = item.previews.map(u => `<img src="${u}" alt="预览图">`).join('');
    if (item.videoUrl || item.localPath) $('#video-result').innerHTML = `<video src="${playableSrc(item)}" controls playsinline></video>`;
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
    const models = adapter.models[m] || [];
    return `<div class="card module-card" data-module="${m}">
      <h3>${MODULE_LABEL[m]}<span class="badge ${adapter.verified ? 'ok' : 'warn'}">${adapter.id === 'demo' ? '演示' : adapter.verified ? '已实测' : '未实测'}</span></h3>
      ${m === 'image' ? `<label class="check"><input type="checkbox" class="m-enabled" ${config.image.enabled !== false ? 'checked' : ''}> 启用预览图（可关）</label>` : ''}
      <label>平台</label>
      <select class="m-provider">${providers.map(a =>
        `<option value="${a.id}" ${a.id === config[m].provider ? 'selected' : ''}>${a.name}${a.verified || a.id === 'demo' ? '' : '（未实测）'}</option>`).join('')}</select>
      ${adapter.capabilities?.customBaseUrl ? `<label>接口地址</label><input type="text" class="m-baseurl" placeholder="https://api.deepseek.com" value="${escapeHtml(config[m].baseUrl || '')}">` : ''}
      ${adapter.capabilities?.workspaceId ? `<label>业务空间 ID（可不填）</label><input type="text" class="m-workspace" placeholder="控制台「业务空间详情」里查看" value="${escapeHtml(config[m].workspaceId || '')}">` : ''}
      ${adapter.id !== 'demo' ? `<label>API Key</label><input type="password" class="m-key" placeholder="填入你的 API Key" value="${escapeHtml(keys[adapter.id] || '')}">` : ''}
      <label>模型</label>
      <select class="m-model">${models.map(mod =>
        `<option value="${mod.id}" ${mod.id === config[m].model ? 'selected' : ''}>${mod.label}</option>`).join('')}
        <option value="__custom" ${models.some(mod => mod.id === config[m].model) ? '' : 'selected'}>手动填模型名…</option></select>
      <input type="text" class="m-model-custom ${models.some(mod => mod.id === config[m].model) ? 'hidden' : ''}" placeholder="模型名" value="${escapeHtml(config[m].model || '')}">
      ${adapter.guide ? `<p class="hint">${escapeHtml(adapter.guide.steps)} <a href="${adapter.guide.url}" target="_blank" rel="noopener">打开${escapeHtml(adapter.guide.name)} ↗</a></p>` : ''}
      ${adapter.id !== 'demo' ? `<div class="row"><button class="m-test">测试连接</button><span class="hint m-test-result"></span></div>` : ''}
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
    renderSettings(); refreshDurations();
    return;
  }
  if (e.target.classList.contains('m-model')) {
    card.querySelector('.m-model-custom').classList.toggle('hidden', e.target.value !== '__custom');
  }
  await persistModule(card);
});
$('#module-settings').addEventListener('click', async e => {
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
  for (const m of ['text', 'image', 'video']) {
    config[m] = { ...config[m], provider, model: adapter.models[m]?.[0]?.id || '' };
  }
  store.config = config;
  renderSettings(); refreshDurations();
  toast(`已套用${adapter.name}，在任意模块填一次 Key 即可（三个模块共用）`);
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

// ---------- 更新检查 ----------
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
    note.innerHTML = `最新版 ${escapeHtml(j.tag_name || '')}，<a href="${j.html_url}" target="_blank" rel="noopener">去下载 ↗</a>（安卓下载 APK 后点安装确认）`;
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
