// Kết nối LLM có hỗ trợ tool-calling (function calling).
//   • ollama : API gốc của Ollama (/api/chat) — chạy trên máy, không cần mạng, đặt được num_ctx.
//   • openai : mọi dịch vụ tương thích OpenAI Chat Completions (Gemini, Groq, OpenRouter, LM Studio, OpenAI…).
//
// Lịch sử hội thoại dùng một định dạng chung, chuyển đổi sang định dạng từng nhà cung cấp khi gửi:
//   { role: 'system' | 'user', content }
//   { role: 'assistant', content, tool_calls: [{ id, name, args }] }
//   { role: 'tool', tool_call_id, name, content }

import { extractJson, sleep, uid, throwIfAborted, errMsg } from './util.js';

export const PROVIDERS = {
  ollama: {
    label: 'Ollama (AI trên máy)',
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
    needsKey: false,
  },
  openai: {
    label: 'Tương thích OpenAI (Gemini, Groq, OpenRouter…)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    needsKey: true,
  },
};

const trimBase = (u) => String(u || '').trim().replace(/\/+$/, '');

function toolSchemas(tools) {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

function toOllamaMessages(messages) {
  return messages.map((m) => {
    if (m.role === 'assistant') {
      const out = { role: 'assistant', content: m.content || '' };
      if (m.tool_calls && m.tool_calls.length) {
        out.tool_calls = m.tool_calls.map((t) => ({ function: { name: t.name, arguments: t.args || {} } }));
      }
      return out;
    }
    if (m.role === 'tool') return { role: 'tool', content: m.content, tool_name: m.name };
    return { role: m.role, content: m.content };
  });
}

function toOpenAIMessages(messages) {
  return messages.map((m) => {
    if (m.role === 'assistant') {
      const out = { role: 'assistant', content: m.content || null };
      if (m.tool_calls && m.tool_calls.length) {
        out.tool_calls = m.tool_calls.map((t) => ({
          id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args || {}) },
        }));
      } else if (!out.content) {
        out.content = '';
      }
      return out;
    }
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
    return { role: m.role, content: m.content };
  });
}

function parseArgs(a) {
  if (a && typeof a === 'object') return a;
  if (a == null || a === '') return {};
  const v = extractJson(a);
  if (v && typeof v === 'object') return v;
  return { __invalid: String(a) };
}

/**
 * Một số mô hình nhỏ thỉnh thoảng "viết" lời gọi tool ra văn bản thay vì dùng tool_calls
 * (vd <tool_call>{"name":…,"arguments":…}</tool_call> hoặc một khối JSON). Cố gắng nhận ra để vòng lặp không gãy.
 */
export function salvageToolCalls(content, toolNames) {
  if (!content || !toolNames.length) return [];
  const found = [];
  const candidates = [];
  const re = /<tool_call>([\s\S]*?)<\/tool_call>/gi;
  let m;
  while ((m = re.exec(content))) candidates.push(m[1]);
  if (!candidates.length) candidates.push(content);
  for (const c of candidates) {
    const v = extractJson(c);
    const list = Array.isArray(v) ? v : v ? [v] : [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const name = item.name || (item.function && item.function.name) || item.tool;
      const args = item.arguments ?? item.parameters ?? (item.function && item.function.arguments) ?? item.args;
      if (name && toolNames.includes(name)) found.push({ id: 'call_' + uid(), name, args: parseArgs(args) });
    }
  }
  return found;
}

const stripThink = (s) => String(s || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

async function ensureOllamaOriginRule() {
  // Ollama từ chối request có Origin lạ (chrome-extension://…). Background gỡ header Origin giúp.
  const rt = globalThis.chrome && globalThis.chrome.runtime;
  if (!rt || !rt.sendMessage) return;
  try { await rt.sendMessage({ type: 'ensureOllamaRule' }); } catch (_) { /* không chặn luồng chính */ }
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function postJson(url, body, headers, signal) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError' || e.name === 'TimeoutError') throw e;
    throw new HttpError(0, 'Không kết nối được ' + new URL(url).origin + ' (' + errMsg(e) + ')');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let detail = text.slice(0, 300);
    const j = extractJson(text);
    if (j && j.error) detail = typeof j.error === 'string' ? j.error : j.error.message || detail;
    throw new HttpError(res.status, `HTTP ${res.status}: ${detail}`);
  }
  return res.json();
}

/**
 * Gọi LLM một lượt.
 * @returns {{ content: string, toolCalls: {id,name,args}[] }}
 */
export async function chat(cfg, { messages, tools = [], json = false, temperature = 0.2, maxTokens = 1500, signal, timeoutMs = 180000 }) {
  const provider = cfg.provider === 'openai' ? 'openai' : 'ollama';
  const base = trimBase(cfg.baseUrl || PROVIDERS[provider].baseUrl);
  const model = (cfg.model || PROVIDERS[provider].model).trim();
  const toolNames = tools.map((t) => t.name);

  let attempt = 0;
  for (;;) {
    throwIfAborted(signal);
    const timeout = AbortSignal.timeout(timeoutMs);
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      let content, rawCalls;
      if (provider === 'ollama') {
        await ensureOllamaOriginRule();
        const body = {
          model,
          messages: toOllamaMessages(messages),
          stream: false,
          keep_alive: '30m',
          // num_predict: chặn mô hình nhỏ rơi vào vòng lặp sinh chữ vô tận
          options: { temperature, num_ctx: cfg.numCtx || 16384, num_predict: maxTokens, repeat_penalty: 1.1 },
        };
        if (tools.length) body.tools = toolSchemas(tools);
        if (json) body.format = 'json';
        const data = await postJson(base + '/api/chat', body, {}, sig);
        content = (data.message && data.message.content) || '';
        rawCalls = ((data.message && data.message.tool_calls) || []).map((c) => ({
          id: c.id || 'call_' + uid(),
          name: c.function && c.function.name,
          args: parseArgs(c.function && c.function.arguments),
        }));
      } else {
        const body = { model, messages: toOpenAIMessages(messages), temperature, max_tokens: maxTokens };
        if (tools.length) { body.tools = toolSchemas(tools); body.tool_choice = 'auto'; }
        const headers = cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey.trim() } : {};
        const data = await postJson(base + '/chat/completions', body, headers, sig);
        const msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
        content = msg.content || '';
        rawCalls = (msg.tool_calls || []).map((c) => ({
          id: c.id || 'call_' + uid(),
          name: c.function && c.function.name,
          args: parseArgs(c.function && c.function.arguments),
        }));
      }
      content = stripThink(content);
      let toolCalls = rawCalls.filter((c) => c.name);
      if (!toolCalls.length && tools.length) {
        toolCalls = salvageToolCalls(content, toolNames);
        if (toolCalls.length) content = '';
      }
      return { content, toolCalls };
    } catch (e) {
      if (signal && signal.aborted) throw e;
      if (e.name === 'TimeoutError' || (e.name === 'AbortError' && timeout.aborted)) {
        throw new Error(`Mô hình "${model}" phản hồi quá ${Math.round(timeoutMs / 1000)} giây`);
      }
      const status = e.status ?? -1;
      if (provider === 'ollama' && status === 404) {
        throw new Error(`Ollama chưa có mô hình "${model}". Chạy: ollama pull ${model}`);
      }
      if (provider === 'ollama' && status === 403) {
        throw new Error('Ollama từ chối kết nối (403). Hãy đặt biến môi trường OLLAMA_ORIGINS=chrome-extension://* rồi khởi động lại Ollama.');
      }
      if (provider === 'ollama' && status === 400 && /does not support tools/i.test(e.message)) {
        throw new Error(`Mô hình "${model}" không hỗ trợ tool-calling. Hãy dùng qwen2.5:7b, qwen3, llama3.1…`);
      }
      // Lỗi tạm thời (mất kết nối, quá tải, giới hạn tốc độ) → thử lại có chờ
      const transient = status === 0 || status === 429 || status >= 500;
      if (transient && attempt < 2) {
        attempt++;
        await sleep(1500 * attempt * (status === 429 ? 3 : 1));
        continue;
      }
      throw e;
    }
  }
}

/** Kiểm tra kết nối + mô hình có sẵn không (dùng cho nút "Kiểm tra" trong side panel). */
export async function checkConnection(cfg) {
  const provider = cfg.provider === 'openai' ? 'openai' : 'ollama';
  const base = trimBase(cfg.baseUrl || PROVIDERS[provider].baseUrl);
  const model = (cfg.model || PROVIDERS[provider].model).trim();
  try {
    if (provider === 'ollama') {
      await ensureOllamaOriginRule();
      const res = await fetch(base + '/api/tags', { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return { ok: false, message: 'Ollama HTTP ' + res.status };
      const { models = [] } = await res.json();
      const names = models.map((m) => m.name);
      if (!names.some((n) => n === model || n === model + ':latest')) {
        return { ok: false, message: `Ollama đang chạy nhưng chưa có "${model}". Chạy: ollama pull ${model}` };
      }
      return { ok: true, message: `Đã kết nối Ollama, mô hình "${model}" sẵn sàng.` };
    }
    if (!cfg.apiKey) return { ok: false, message: 'Chưa nhập API key.' };
    const r = await chat(cfg, { messages: [{ role: 'user', content: 'Reply with: OK' }], timeoutMs: 20000 });
    return { ok: true, message: `Đã kết nối, mô hình "${model}" trả lời: ${r.content.slice(0, 40)}` };
  } catch (e) {
    return { ok: false, message: errMsg(e) };
  }
}
