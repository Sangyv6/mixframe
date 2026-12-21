// 演示模式适配器：无 Key 时走完整流程，生成占位内容。明确标注，不冒充真实生成。
import { AdapterError} from '../http.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export const demoAdapter = {
id: 'demo',
name: '演示模式（占位）',
modules: ['text', 'image', 'video'],
verified: true, // 本地占位，无需实测
guide: null,
models: {
text: [{ id: 'demo-text', label: '演示文本（占位）'}],
image: [{ id: 'demo-image', label: '演示图片（占位）'}],
video: [{ id: 'demo-video', label: '演示视频（占位）', durations: [5, 10], aspects: ['16:9', '9:16', '1:1']}],
},
capabilities: { referenceImage: true, firstFrame: true, visionText: false},

async testConnection() { return { ok: true, message: '演示模式，无需 Key'};},

async generateText(cfg, messages) {
await sleep(600);
const raw = messages[messages.length - 1]?.content || '';
const user = Array.isArray(raw) ? raw.filter(c=>c.type==='text').map(c=>c.text).join(' ') : raw;
const idea = user.replace(/^大概内容：/, '').slice(0, 60);
return {
text: `主体：${idea}。环境：雨夜空山，薄雾弥漫，远处古寺轮廓隐现。构图：大面积留白，主体居于画面下三分之一。光影：暗青蓝低饱和，微弱暖光自窗内透出。运镜：缓慢推进后轻微上摇。声音：雨声与远处钟声。技术参数：写实、电影质感、高细节。前段建立环境，中段主体动作展开，后段收于静景。负面与一致性：不要文字水印，主体外观前后一致，不要多余肢体。（这是演示占位，填入真实 API Key 后将由所选模型生成）`,
usage: { inputTokens: 0, outputTokens: 0},
};
},

async generateImages(cfg, { prompt, count = 1, aspect = '16:9'}) {
await sleep(800);
const [w, h] = aspect === '9:16'? [360, 640]: aspect === '1:1'? [512, 512]: [640, 360];
const images = [];
for (let i = 0; i < count; i++) {
const hue = 200 + i * 18;
const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'><defs><linearGradient id='g' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='hsl(${hue},35%,22%)'/><stop offset='1' stop-color='hsl(${hue},30%,8%)'/></linearGradient></defs><rect width='100%' height='100%' fill='url(#g)'/><circle cx='${w * 0.72}' cy='${h * 0.3}' r='${Math.min(w, h) * 0.09}' fill='hsl(38,70%,65%)' opacity='0.85'/><text x='50%' y='88%' fill='#cfd8dc' font-size='18' text-anchor='middle' font-family='sans-serif'>演示占位图 ${i + 1}</text></svg>`;
images.push({ url: 'data:image/svg+xml;utf8,' + encodeURIComponent(svg)});
}
return { images};
},

async createVideo(cfg, { prompt, aspect, duration}) {
await sleep(400);
return { taskId: 'demo-' + Date.now(), demo: { aspect, duration}};
},

async pollVideo(cfg, task) {
await sleep(1200);
return { status: 'succeeded', progress: 100, videoUrl: null, demo: task.demo};
},

estimateCost() { return { amount: 0, currency: 'CNY', note: '演示模式免费'};},
translateError(e) { return e instanceof AdapterError? e: new AdapterError('unknown', '演示模式出错');},
};
