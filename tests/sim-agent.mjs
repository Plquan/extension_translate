// Mô phỏng agent với LLM THẬT (Ollama hoặc API) trên một trang truyện giả lập — chạy không cần trình duyệt.
//   node tests/sim-agent.mjs en   → truyện tiếng Anh
//   node tests/sim-agent.mjs ko   → truyện tiếng Hàn, cài đặt OCR mặc định sai (eng) → agent phải tự dò ra kor
// Biến môi trường: AGENT_PROVIDER=ollama|openai, AGENT_MODEL, AGENT_BASE_URL, AGENT_API_KEY
import { createAgent } from '../agent/orchestrator.js';
import { createMemoryStore } from '../agent/memory.js';
import { createFakePage, memoryArea } from './fake-page.js';

const scenario = process.argv[2] || 'en';
const request = process.argv[3] || 'Dịch toàn bộ chương này giúp mình';
const fake = createFakePage(scenario);
const store = createMemoryStore(memoryArea());
// SITE_OCR=eng → giả lập trang web đã nhớ ngôn ngữ OCR từ lần trước
if (process.env.SITE_OCR) await store.setSiteOcr(new URL(fake.scenario.url).hostname.replace(/^www./, ''), process.env.SITE_OCR.split('+'));
const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + 's';

const llmConfig = {
  provider: process.env.AGENT_PROVIDER || 'ollama',
  model: process.env.AGENT_MODEL || 'qwen2.5:7b',
  baseUrl: process.env.AGENT_BASE_URL,
  apiKey: process.env.AGENT_API_KEY,
};

// Bản nháp máy: Google Translate (giống extension). NO_MT=1 để tắt, khi đó LLM tự dịch hoàn toàn.
const mt = async (texts, tl) => {
  if (process.env.NO_MT) throw new Error('đã tắt dịch máy (NO_MT)');
  const out = [];
  for (const t of texts) {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=auto&tl=' + tl + '&q=' + encodeURIComponent(t);
    const r = await fetch(url);
    if (!r.ok) throw new Error('Google HTTP ' + r.status);
    const d = await r.json();
    out.push((d[0] || []).map((s) => s[0]).join(''));
  }
  return out;
};

const agent = createAgent({
  llmConfig,
  emit: (e) => {
    const p = `[${sec()}]`;
    if (e.type === 'thinking') console.log(`${p} … suy nghĩ (bước ${e.step})`);
    else if (e.type === 'tool_start') console.log(`${p} 🔧 ${e.name}(${JSON.stringify(e.args)})`);
    else if (e.type === 'tool_end') console.log(`${p}    ${e.ok ? '✓' : '✗'} ${JSON.stringify(e.result).slice(0, 260)}`);
    else if (e.type === 'plan') console.log(`${p} 📋 ` + e.steps.map((s) => `[${s.status}] ${s.step}`).join(' | '));
    else if (e.type === 'progress') console.log(`${p}    · ${e.text}`);
    else if (e.type === 'assistant') console.log(`${p} 💬 ${e.text}`);
    else if (e.type === 'reflect') console.log(`${p} 🔁 ${e.text}`);
    else if (e.type === 'warn') console.log(`${p} ⚠ ${e.text}`);
    else if (e.type === 'final') console.log(`\n${p} ✅ KẾT QUẢ:\n${e.text}\n`);
  },
  env: {
    page: fake.page,
    mt,
    memoryStore: store,
    getSettings: async () => ({ targetLang: 'vi', ocrLangs: ['eng'] }),
    langName: () => 'Vietnamese',
  },
});

console.log(`Kịch bản: ${scenario} · mô hình: ${llmConfig.provider}/${llmConfig.model}\nYêu cầu: "${request}"\n`);
await agent.send(request);
if (process.argv[4]) {
  console.log(`\nYêu cầu tiếp theo: "${process.argv[4]}"\n`);
  await agent.send(process.argv[4]);
}

console.log('— Bản dịch đã vẽ lên ảnh —');
for (const [id, t] of fake.state.translated) console.log(`  #${id}:`, t);
console.log('— OCR đã chạy —', fake.state.ocrCalls.map((c) => `#${c.id}:${c.langs}`).join(', '));
const mem = (await store.list())[0];
if (mem) console.log('— Bộ nhớ —', JSON.stringify({ ocrLangs: mem.ocrLangs, style: mem.style, glossary: mem.glossary }, null, 1));
