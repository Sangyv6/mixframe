// 本地存储：配置/历史/账本存 localStorage（Tauri WebView 内持久化）；
// API Key 单独走安全存储：Tauri 内由 Rust 加密保存（桌面钥匙串托管密钥），
// 浏览器演示模式退化为 localStorage 并在界面上明确提示不安全。
import { isTauri } from './http.js';

const LS = {
  get(key, fallback) {
    try { const v = localStorage.getItem('mixframe:' + key); return v ? JSON.parse(v) : fallback; }
    catch { return fallback; }
  },
  set(key, value) { localStorage.setItem('mixframe:' + key, JSON.stringify(value)); },
};

// 三个模块各自的配置：{provider, model, baseUrl?}
export const defaultConfig = () => ({
  text:  { provider: 'demo', model: '' },
  image: { provider: 'demo', model: '', enabled: true },
  video: { provider: 'demo', model: '' },
  budgetMonthly: 0, // 元，0=不设
  demoMode: true,
});

export const store = {
  get config() { return { ...defaultConfig(), ...LS.get('config', {}) }; },
  set config(v) { LS.set('config', v); },
  get history() { return LS.get('history', []); },
  set history(v) { LS.set('history', v); },
  get ledger() { return LS.get('ledger', []); },
  set ledger(v) { LS.set('ledger', v); },
};

// ---- API Key 安全存储 ----
let keyCache = null;
export async function loadKeys() {
  if (keyCache) return keyCache;
  if (isTauri()) {
    try {
      const raw = await window.__TAURI__.core.invoke('load_secrets');
      keyCache = raw ? JSON.parse(raw) : {};
    } catch { keyCache = {}; }
  } else {
    keyCache = LS.get('keys-insecure-demo', {});
  }
  return keyCache;
}
export async function saveKeys(keys) {
  keyCache = keys;
  if (isTauri()) {
    await window.__TAURI__.core.invoke('save_secrets', { data: JSON.stringify(keys) });
  } else {
    LS.set('keys-insecure-demo', keys);
  }
}
export const keysAreSecure = () => isTauri();

// ---- 账本 ----
export function addLedger(entry) {
  const list = store.ledger;
  list.unshift({ ts: Date.now(), ...entry });
  store.ledger = list.slice(0, 2000);
}
export function monthSpent(now = new Date()) {
  return store.ledger
    .filter(e => { const d = new Date(e.ts); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); })
    .reduce((s, e) => s + (e.cost || 0), 0);
}

// ---- 导入/导出 ----
// 默认不含 Key；含 Key 时必须设密码，用 WebCrypto AES-GCM 加密后导出。
export async function buildExport({ includeKeys = false, password = '' } = {}) {
  const data = {
    app: 'mixframe', version: 1, exportedAt: new Date().toISOString(),
    config: store.config, history: store.history, ledger: store.ledger,
  };
  if (!includeKeys) return JSON.stringify(data, null, 2);
  if (!password) throw new Error('含 Key 导出必须设置密码');
  const keys = await loadKeys();
  data.keysEncrypted = await encryptWithPassword(JSON.stringify(keys), password);
  return JSON.stringify(data, null, 2);
}

export async function applyImport(text, password = '') {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('文件不是有效的 MixFrame 导出文件'); }
  if (data.app !== 'mixframe') throw new Error('文件不是 MixFrame 导出文件');
  if (data.config) store.config = { ...defaultConfig(), ...data.config };
  if (Array.isArray(data.history)) {
    const ids = new Set(store.history.map(h => h.id));
    store.history = [...data.history.filter(h => !ids.has(h.id)), ...store.history];
  }
  if (Array.isArray(data.ledger)) store.ledger = [...data.ledger, ...store.ledger].slice(0, 2000);
  let importedKeys = false;
  if (data.keysEncrypted) {
    if (!password) throw new Error('该文件含加密的 API Key，请输入导出时设置的密码');
    const keys = JSON.parse(await decryptWithPassword(data.keysEncrypted, password));
    await saveKeys({ ...(await loadKeys()), ...keys });
    importedKeys = true;
  }
  return { importedKeys };
}

async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function encryptWithPassword(plain, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
  return { salt: b64(salt), iv: b64(iv), data: b64(cipher) };
}
async function decryptWithPassword(enc, password) {
  try {
    const key = await deriveKey(password, unb64(enc.salt));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(enc.iv) }, key, unb64(enc.data));
    return new TextDecoder().decode(plain);
  } catch { throw new Error('密码不对，无法解密 API Key'); }
}
