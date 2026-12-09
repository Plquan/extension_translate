// AGENT ĐIỀU PHỐI (Orchestrator) — vòng lặp ReAct:
//   LLM đọc yêu cầu + ngữ cảnh → lập kế hoạch → gọi tool → đọc kết quả → quyết định bước tiếp → … → báo cáo.
//
// Cơ chế an toàn / tự điều chỉnh:
//   • giới hạn số bước; lỗi LLM tạm thời được thử lại;
//   • tool lỗi → trả lỗi cho LLM tự xử lý; cùng một lời gọi lỗi 3 lần → nhắc đổi hướng;
//   • tự kiểm tra: định kết thúc khi kế hoạch còn bước dang dở → nhắc làm tiếp (1 lần);
//   • rút gọn lịch sử khi dài (giữ ngữ cảnh gần nhất, cắt bớt kết quả tool cũ).

import { chat } from './llm.js';
import { TOOLS, TOOL_MAP } from './tools.js';
import { seriesKeyFromUrl, summarizeMemory } from './memory.js';
import { truncate, errMsg, throwIfAborted } from './util.js';

const MAX_TOOL_RESULT = 6000;
const HISTORY_BUDGET = 28000; // ký tự
// Người dùng nêu sở thích / quy tắc dịch → phải được lưu vào bộ nhớ dài hạn
const PREF_RE = /(gọi .{1,40} là|xưng|dịch .{1,40} (là|thành)|giữ (nguyên )?tên|từ nay|luôn luôn|hãy nhớ|ghi nhớ|văn phong|remember|always|from now on)/i;
// Dòng bị "trôi" sang tiếng Trung: có cụm chữ Hán, không có Kana/Hangul (tên truyện Nhật/Hàn được trích dẫn thì giữ)
const HAN = /[㐀-鿿，。！？]/;
const isDrift = (line) => /[㐀-鿿]{2,}/.test(line) && !/[぀-ヿ가-힯]/.test(line);

/**
 * Lọc câu trả lời cuối: mô hình Qwen nhỏ đôi khi "trôi" sang tiếng Trung ở cuối câu trả lời dài.
 * Bỏ các dòng lẫn chữ CJK (khi người dùng không dùng ngôn ngữ đó) và phần lặp lại sau dấu ---.
 */
export function cleanFinal(text, targetLang) {
  let t = String(text || '').trim();
  if (!/^(ja|zh|ko)/.test(targetLang || '')) {
    const lines = t.split('\n');
    const firstBad = lines.findIndex(isDrift);
    if (firstBad >= 0) {
      // Giữ phần trước khi bị trôi; dòng bị trôi thì cắt ở ký tự Hán đầu tiên
      const head = lines.slice(0, firstBad);
      const cut = lines[firstBad].split(HAN)[0].trim();
      if (cut.length > 10) head.push(cut.replace(/[,，:：]$/, '') + '.');
      t = head.join('\n').trim();
    }
  }
  return t.split(/\n-{3,}\n/)[0].trim();
}

// Câu trả lời kiểu "Tôi sẽ thử lại với…" mà không kèm lời gọi tool
const INTENT_RE = /(tôi sẽ|mình sẽ|bước tiếp theo|tiếp theo,? (tôi|mình)|tiến hành|bắt đầu (với|dịch)|let me|i will|i'll|next step|now i)/i;
// …nhưng câu mời người dùng ("nếu bạn muốn, tôi sẽ…") là kết thúc hợp lệ
const OFFER_RE = /(nếu bạn|bạn có muốn|bạn muốn|if you (want|like))/i;

function systemPrompt(ctx) {
  const info = ctx.pageInfo || {};
  return `You are "Comic Translator Agent", an autonomous AI agent inside a browser extension. You translate comics / manga / manhwa / webtoons on the user's current web page into ${ctx.targetLangName} by calling tools. Plan, act with tools, inspect every result, recover from problems, and finish the job without asking the user unless truly blocked.

## Workflow
1. For a new task, first call update_plan with 3-6 short steps written in Vietnamese.
2. Call inspect_page to learn about the page and the saved series memory (skip if already known in this conversation and the page has not changed).
3. Choose the OCR language — inspect_page returns "suggested_next":
   - If it comes from memory or was verified earlier on this website, translate directly with those ocr_langs — do NOT probe. translate_images re-checks the language by itself when OCR comes back poor (see "ocr_recheck" in its result).
   - Otherwise it is a guess: verify it with ocr_image on the suggested probe image. Follow the "hint" in the ocr_image result: "empty" → try the next image with the same language; "poor" → try another language (kor, jpn, jpn_vert for vertical Japanese, chi_sim, eng) on the same image. At most 4 probes, then translate with the best language found.
4. Call translate_images in reading order, at most 12 ids per call, until the user's request is fully done. If images_still_loading > 0 and the user wants the whole chapter, call load_more_images.
5. Read each result: retry images with status "error" once; if many images come back "no_text"/"poor", reconsider the OCR language. Pages without text (pure artwork) are normal.
6. When the user states preferences (pronouns, keep original names, tone…) or corrects a term: save them with update_memory (style / add_terms) and re-translate the affected images with translate_images + instructions.
7. Keep the checklist current with update_plan as steps finish.
8. End with a short report in Vietnamese: what was translated, problems you met and how you handled them, what was saved to memory.

## Rules
- Only use image ids returned by tools. Never invent tool results.
- If the user only asks a question (e.g. about the glossary or memory), just answer — do not translate.
- Be concise. Always write to the user in Vietnamese.

## Current context
- Page: ${info.title || '?'} — ${info.url || '?'}
- Translate into: ${ctx.targetLangName} (${ctx.targetLang})
- Default OCR languages from user settings: ${(ctx.settings.ocrLangs || []).join(', ')}
- Images translated in this session: ${ctx.run.translated.size ? [...ctx.run.translated].join(', ') : 'none'}
- Series memory: ${JSON.stringify(summarizeMemory(ctx.memory))}`;
}

function messageSize(m) {
  return (m.content ? m.content.length : 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
}

/** Rút gọn lịch sử: cắt kết quả tool cũ, nếu vẫn dài thì bỏ các lượt hội thoại cũ nhất (giữ trọn cặp tool_call/tool). */
export function compactHistory(history, budget = HISTORY_BUDGET) {
  const total = () => history.reduce((s, m) => s + messageSize(m), 0);
  if (total() <= budget) return history;
  const keepTail = 8;
  for (let i = 0; i < history.length - keepTail; i++) {
    const m = history[i];
    if (m.role === 'tool' && m.content.length > 400) m.content = truncate(m.content, 400) + ' [đã rút gọn]';
  }
  const PLACEHOLDER = '[Phần hội thoại cũ đã được lược bớt để tiết kiệm ngữ cảnh.]';
  while (total() > budget && history.length > keepTail + 2) {
    // Cắt tới tin nhắn user kế tiếp để không làm vỡ cặp assistant(tool_calls) ↔ tool
    let cut = history.findIndex((m, i) => i >= 2 && m.role === 'user' && m.content !== PLACEHOLDER);
    if (cut < 0 || cut > history.length - keepTail) cut = history.length - keepTail;
    while (cut < history.length && history[cut].role === 'tool') cut++;
    if (cut < 2 || cut >= history.length) break;
    history.splice(0, cut, { role: 'user', content: PLACEHOLDER });
  }
  return history;
}

/**
 * Tạo agent. env cung cấp các cổng giao tiếp với môi trường (để test được ngoài trình duyệt):
 *   env.page(msg), env.mt(texts, targetLang), env.memoryStore, env.getSettings(), env.langName(code)
 */
export function createAgent({ llmConfig, env, emit = () => {}, maxSteps = 30 }) {
  const history = [];
  // noText: id ảnh → các bộ ngôn ngữ OCR đã thử mà không có chữ (tránh thử lại vô ích)
  const run = { plan: [], story: [], translated: new Set(), noText: new Map() };
  let memory = null;
  let pageUrl = null;

  async function prepare(signal) {
    const settings = await env.getSettings();
    let pageInfo;
    try {
      pageInfo = await env.page({ type: 'agent:pageInfo' });
    } catch (e) {
      throw new Error('Không truy cập được trang hiện tại (' + errMsg(e) + '). Agent chỉ chạy trên trang web http/https.');
    }
    const key = seriesKeyFromUrl(pageInfo.url);
    if (!memory || memory.key !== key) memory = await env.memoryStore.load(key);
    if (pageUrl && pageUrl !== pageInfo.url) {
      // Sang chương / trang khác: id ảnh cũ hết hiệu lực
      run.translated.clear();
      run.noText.clear();
      run.ocrRechecked = false;
      history.push({ role: 'user', content: `[Hệ thống: trang đã chuyển sang ${pageInfo.url}. Các id ảnh cũ không còn dùng được.]` });
    }
    pageUrl = pageInfo.url;
    let host = '';
    try { host = new URL(pageInfo.url).hostname.replace(/^www\./, ''); } catch (_) { /* ignore */ }
    const siteOcr = host && env.memoryStore.getSiteOcr ? await env.memoryStore.getSiteOcr(host) : null;
    const ctx = {
      settings,
      pageInfo,
      memory,
      run,
      host,
      siteOcrLangs: siteOcr ? siteOcr.langs : null,
      // Ghi nhớ / xoá ngôn ngữ OCR đã kiểm chứng cho cả trang web
      setSiteOcr: async (langs) => {
        if (!host || !env.memoryStore.setSiteOcr) return;
        if (JSON.stringify(ctx.siteOcrLangs) === JSON.stringify(langs)) return;
        ctx.siteOcrLangs = langs;
        await env.memoryStore.setSiteOcr(host, langs);
      },
      signal,
      emit,
      targetLang: settings.targetLang,
      targetLangName: env.langName(settings.targetLang),
      page: (msg) => { throwIfAborted(signal); return env.page(msg); },
      mt: (texts) => env.mt(texts, settings.targetLang),
      llm: (opts) => chat(typeof llmConfig === 'function' ? llmConfig() : llmConfig, { ...opts, signal }),
      saveMemory: async () => { await env.memoryStore.save(memory); emit({ type: 'memory', memory }); },
    };
    return ctx;
  }

  async function callTool(call, ctx, failures) {
    const tool = TOOL_MAP[call.name];
    emit({ type: 'tool_start', id: call.id, name: call.name, args: call.args });
    let result;
    let ok = true;
    if (!tool) {
      ok = false;
      result = { error: `Unknown tool "${call.name}". Available: ${TOOLS.map((t) => t.name).join(', ')}` };
    } else if (call.args && call.args.__invalid) {
      ok = false;
      result = { error: 'Arguments were not valid JSON: ' + truncate(call.args.__invalid, 200) };
    } else {
      try {
        result = await tool.run(call.args || {}, ctx);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        ok = false;
        result = { error: errMsg(e) };
      }
    }
    if (!ok) {
      const sig = call.name + JSON.stringify(call.args || {});
      failures.set(sig, (failures.get(sig) || 0) + 1);
      if (failures.get(sig) >= 3) result.hint = 'This exact call failed 3 times. Do not repeat it — change your approach or explain the problem to the user.';
    }
    emit({ type: 'tool_end', id: call.id, name: call.name, ok, result });
    return { role: 'tool', tool_call_id: call.id, name: call.name, content: truncate(JSON.stringify(result), MAX_TOOL_RESULT) };
  }

  /** Xử lý một yêu cầu của người dùng. Trả về câu trả lời cuối. */
  async function send(userText, { signal } = {}) {
    const ctx = await prepare(signal);
    emit({ type: 'memory', memory });
    history.push({ role: 'user', content: userText });
    const failures = new Map();
    let llmErrors = 0;
    const called = new Set();                                // tool đã thực sự gọi trong lượt này
    const checked = { memory: false, plan: false, intent: 0, work: 0, total: 0 }; // các lần tự kiểm tra đã dùng
    const wantsTranslation = /(dịch|translate)/i.test(userText) && !/(xoá|xóa|clear|nhớ gì|đã nhớ|\?\s*$)/i.test(userText);
    run.lastRemaining = undefined;

    const finish = (raw) => {
      const text = cleanFinal(raw, ctx.targetLang) || 'Xong.';
      history[history.length - 1].content = text;
      // Việc đã xong hết mà mô hình quên đánh dấu kế hoạch → đánh dấu giúp cho giao diện khớp thực tế
      if (run.lastRemaining === 0 && run.plan.some((s) => s.status !== 'done' && s.status !== 'skipped')) {
        run.plan = run.plan.map((s) => ({ ...s, status: s.status === 'skipped' ? 'skipped' : 'done' }));
        emit({ type: 'plan', steps: run.plan });
      }
      emit({ type: 'final', text });
      return text;
    };

    for (let step = 1; step <= maxSteps; step++) {
      throwIfAborted(signal);
      compactHistory(history);
      emit({ type: 'thinking', step });
      let resp;
      try {
        resp = await ctx.llm({
          messages: [{ role: 'system', content: systemPrompt(ctx) }, ...history],
          tools: TOOLS, temperature: 0.2, maxTokens: 1200, timeoutMs: 120000,
        });
      } catch (e) {
        if (e.name === 'AbortError' || (signal && signal.aborted)) throw e;
        if (++llmErrors >= 2) throw e;
        emit({ type: 'warn', text: 'LLM lỗi: ' + errMsg(e) + ' — thử lại…' });
        continue;
      }
      history.push({ role: 'assistant', content: resp.content, tool_calls: resp.toolCalls });
      if (resp.content && resp.toolCalls.length) emit({ type: 'assistant', text: resp.content });

      if (!resp.toolCalls.length) {
        // Tự kiểm tra trước khi kết thúc:
        //  (1) mô hình "nói sẽ làm" nhưng không gọi tool (hay gặp ở mô hình nhỏ) → nhắc hành động ngay;
        //  (2) kế hoạch còn bước dang dở → nhắc làm tiếp hoặc đánh dấu xong.
        const open = run.plan.filter((s) => s.status === 'pending' || s.status === 'in_progress');
        const c = resp.content || '';
        // Chỉ xét đoạn cuối: "…Bây giờ tôi sẽ dịch tiếp ảnh 3" ở cuối câu trả lời dài = chưa xong việc
        const tail = c.slice(-280);
        const intends = INTENT_RE.test(tail) && !OFFER_RE.test(tail);
        let nudge = null;
        if (step < maxSteps && checked.total < 7) {
          if (!checked.memory && PREF_RE.test(userText) && !called.has('update_memory')) {
            // (3) Người dùng nêu sở thích / thuật ngữ mà agent chưa lưu → chương sau sẽ quên
            checked.memory = true;
            nudge = ['Người dùng nêu sở thích nhưng agent chưa lưu vào bộ nhớ → tự kiểm chứng',
              '[Self-check] The user stated a preference or terminology in this request, but you never called update_memory, so it will be forgotten in the next chapter. Call update_memory now (style and/or add_terms), then give the final answer. Do not claim you saved something you did not save.'];
          } else if (intends && checked.intent < 4) {
            checked.intent++;
            nudge = ['Agent định làm tiếp nhưng chưa gọi tool → tự nhắc hành động',
              '[Self-check] You described your next action but did not call any tool. Do not describe it — call the tool now.'];
          } else if (wantsTranslation && !called.has('translate_images') && checked.work < 2) {
            // (4) Người dùng yêu cầu dịch mà chưa ảnh nào được dịch → chưa thể kết thúc
            checked.work++;
            nudge = ['Người dùng yêu cầu dịch nhưng chưa ảnh nào được dịch → agent tự nhắc làm tiếp',
              '[Self-check] The user asked you to translate, but you have not called translate_images yet. Choose the best ocr_langs from the results so far and call translate_images now.'];
          } else if (open.length && !checked.plan && run.lastRemaining !== 0) {
            checked.plan = true;
            nudge = [`Kế hoạch còn ${open.length} bước chưa xong → agent tự kiểm tra lại`,
              `[Self-check] Your plan still has unfinished steps: ${open.map((s) => '"' + s.step + '"').join(', ')}. ` +
              'If they are needed for the user\'s request, call the next tool now. If they are already done or unnecessary, call update_plan to mark them, then give the final report.'];
          }
        }
        if (nudge) {
          checked.total++;
          emit({ type: 'reflect', text: nudge[0] });
          history.push({ role: 'user', content: nudge[1] });
          continue;
        }
        return finish(resp.content);
      }

      for (const call of resp.toolCalls) {
        called.add(call.name);
        history.push(await callTool(call, ctx, failures));
      }
    }

    // Hết số bước cho phép → yêu cầu tổng kết, không gọi tool nữa
    history.push({ role: 'user', content: '[System] Step limit reached. Do not call tools. Summarize progress and what remains for the user, in Vietnamese.' });
    const r = await ctx.llm({ messages: [{ role: 'system', content: systemPrompt(ctx) }, ...history], temperature: 0.2, maxTokens: 800 });
    history.push({ role: 'assistant', content: r.content });
    return finish(r.content);
  }

  return {
    send,
    reset() { history.length = 0; run.plan = []; run.story = []; run.translated.clear(); run.noText.clear(); pageUrl = null; },
    get history() { return history; },
    get memory() { return memory; },
  };
}
