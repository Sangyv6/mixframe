use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use serde::Serialize;
use tauri::Manager;

// ---------- HTTP 转发 ----------
// 前端适配器统一走这里调各平台 API，绕开 WebView 跨域限制。
// Key 只发往前端指定的平台地址，软件不经手任何第三方服务器。
#[derive(Serialize)]
struct HttpResult {
    status: u16,
    body: String,
}

#[tauri::command]
async fn http_request(
    method: String,
    url: String,
    headers: HashMap<String, String>,
    body: Option<String>,
) -> Result<HttpResult, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("网络初始化失败：{e}"))?;
    let m = method.parse::<reqwest::Method>().map_err(|_| "请求方法不对".to_string())?;
    let mut req = client.request(m, &url);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    if let Some(b) = body {
        req = req.body(b);
    }
    let resp = req.send().await.map_err(|e| format!("网络连接失败：{e}"))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    Ok(HttpResult { status, body: text })
}

// ---------- API Key 加密存储 ----------
// secrets 文件用 AES-256-GCM 加密存放在应用数据目录。
// 加密密钥：桌面存系统钥匙串（keyring）；安卓暂存应用私有目录文件，
// 依赖安卓应用沙箱隔离（第二步改 Android Keystore，见 docs/开发记录.md）。
fn secrets_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("secrets.enc"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn load_or_create_key(_app: &tauri::AppHandle) -> Result<[u8; 32], String> {
    let entry = keyring::Entry::new("mixframe", "secrets-key").map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(s) => {
            let bytes = B64.decode(s).map_err(|e| e.to_string())?;
            bytes.try_into().map_err(|_| "钥匙串中的密钥损坏".to_string())
        }
        Err(_) => {
            let mut key = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut key);
            entry.set_password(&B64.encode(key)).map_err(|e| e.to_string())?;
            Ok(key)
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn load_or_create_key(app: &tauri::AppHandle) -> Result<[u8; 32], String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(".secrets-key");
    if let Ok(s) = fs::read_to_string(&path) {
        let bytes = B64.decode(s.trim()).map_err(|e| e.to_string())?;
        return bytes.try_into().map_err(|_| "密钥文件损坏".to_string());
    }
    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    fs::write(&path, B64.encode(key)).map_err(|e| e.to_string())?;
    Ok(key)
}

#[tauri::command]
fn save_secrets(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let key = load_or_create_key(&app)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), data.as_bytes())
        .map_err(|_| "加密保存失败".to_string())?;
    let mut out = nonce_bytes.to_vec();
    out.extend(ciphertext);
    fs::write(secrets_path(&app)?, B64.encode(out)).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_secrets(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = secrets_path(&app)?;
    let Ok(content) = fs::read_to_string(&path) else {
        return Ok(None);
    };
    let raw = B64.decode(content.trim()).map_err(|e| e.to_string())?;
    if raw.len() < 13 {
        return Err("密钥文件损坏".into());
    }
    let key = load_or_create_key(&app)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let plain = cipher
        .decrypt(Nonce::from_slice(&raw[..12]), &raw[12..])
        .map_err(|_| "解密失败，Key 可能已损坏，请重新填写".to_string())?;
    String::from_utf8(plain).map(Some).map_err(|e| e.to_string())
}

// ---------- 成片下载转存 ----------
// 平台结果链接多为 24 小时有效，生成完立刻下载到应用数据目录 media/，历史播本地文件。
#[tauri::command]
async fn download_media(app: tauri::AppHandle, url: String, filename: String) -> Result<String, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("下载地址不对".into());
    }
    let safe: String = filename.chars().filter(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_')).collect();
    if safe.is_empty() || safe.contains("..") {
        return Err("文件名不对".into());
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("media");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let resp = reqwest::get(&url).await.map_err(|e| format!("下载成片失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载成片失败（状态 {}）", resp.status().as_u16()));
    }
    let bytes = resp.bytes().await.map_err(|e| format!("下载成片失败：{e}"))?;
    let path = dir.join(&safe);
    fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

// ---------- 远程图片转 Base64（预览图作首帧时，部分平台只收 Base64） ----------
#[tauri::command]
async fn fetch_base64(url: String) -> Result<String, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("图片地址不对".into());
    }
    let resp = reqwest::get(&url).await.map_err(|e| format!("下载图片失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载图片失败（状态 {}）", resp.status().as_u16()));
    }
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/png")
        .split(';')
        .next()
        .unwrap_or("image/png")
        .to_string();
    let bytes = resp.bytes().await.map_err(|e| format!("下载图片失败：{e}"))?;
    if bytes.len() > 30 * 1024 * 1024 {
        return Err("图片太大了".into());
    }
    Ok(format!("data:{};base64,{}", mime, B64.encode(&bytes)))
}

// ---------- 前端合成的成片落盘（长视频拼接结果） ----------
#[tauri::command]
fn save_media_base64(app: tauri::AppHandle, filename: String, data: String) -> Result<String, String> {
    let safe: String = filename.chars().filter(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_')).collect();
    if safe.is_empty() || safe.contains("..") {
        return Err("文件名不对".into());
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("media");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let bytes = B64.decode(data.trim()).map_err(|_| "成片数据损坏".to_string())?;
    let path = dir.join(&safe);
    fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

// ---------- 带鉴权下载成片（如 Meta Muse 视频 content 接口） ----------
#[tauri::command]
async fn download_media_auth(app: tauri::AppHandle, url: String, filename: String, api_key: String) -> Result<String, String> {
    if !url.starts_with("https://") {
        return Err("下载地址不对".into());
    }
    let safe: String = filename.chars().filter(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_')).collect();
    if safe.is_empty() || safe.contains("..") {
        return Err("文件名不对".into());
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("media");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("网络初始化失败：{e}"))?;
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {api_key}"))
        .send()
        .await
        .map_err(|e| format!("下载成片失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载成片失败（状态 {}）", resp.status().as_u16()));
    }
    let bytes = resp.bytes().await.map_err(|e| format!("下载成片失败：{e}"))?;
    let path = dir.join(&safe);
    fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![http_request, save_secrets, load_secrets, download_media, fetch_base64, save_media_base64, download_media_auth]);

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }

    builder
        .run(tauri::generate_context!())
        .expect("MixFrame 启动失败");
}
