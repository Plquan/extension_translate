// Đội dịch cho MỘT ảnh — hai sub-agent chuyên trách, được agent điều phối gọi qua tool translate_images:
//
//   OCR (PaddleOCR, tool) ─▶ Bản nháp máy (Google, tool) ─▶ TRANSLATOR agent (LLM)
//        ─▶ vẽ lên ảnh (tool) ─▶ REVIEWER agent: kiểm tra tràn bong bóng / sai thuật ngữ / bỏ sót
//        ─▶ (nếu có lỗi) LLM sửa đúng chỗ ─▶ vẽ lại
//
// Mọi bước đều có phương án dự phòng: LLM lỗi / trả JSON hỏng → dùng bản nháp máy; vẫn báo lại cho điều phối viên.

import { extractJson, truncate, assessOcr, throwIfAborted, errMsg, letterRatio } from './util.js';
import { relevantGlossary, upsertGlossary } from './memory.js';

const STORY_LINES = 8; // số câu thoại gần nhất giữ làm ngữ cảnh mạch truyện

// ─────────────────────────────── Prompt ───────────────────────────────

function translatorSystem(ctx) {
  const style = ctx.memory.style ? `\n- Series style rules (MUST follow): ${ctx.memory.style}` : '';
  return `You are the TRANSLATOR agent of a comic/manga/webtoon translation team.
Translate text blocks that OCR extracted from ONE comic page into ${ctx.targetLangName}.

Rules:
- Every "text" you return MUST be written in ${ctx.targetLangName} only. Never answer in Chinese or any other language${/^(zh|ja|ko)/.test(ctx.targetLang) ? '' : ' — no Chinese/Japanese/Korean characters at all'}.
- OCR text may contain errors (wrong/missing letters, merged words, stray symbols). Infer what the author really wrote, using the machine draft, the story context and common sense. The machine draft is literal and often wrong; use it only as a hint.
- Write natural, conversational ${ctx.targetLangName} as in a professionally translated comic. Keep each translation about as short as the original so it fits the speech bubble.
- Use the GLOSSARY translations exactly whenever a term appears. Keep person names in their original form unless the glossary says otherwise.
- Keep the speakers' tone consistent with the story so far (pronouns, politeness).${style}
- If a block is not real dialogue/narration (OCR noise from drawing lines, watermark, website URL, scan credits, random letters), put its index in "skip".

Return ONLY a JSON object with these keys, in this order:
1. "names": EVERY proper noun in these blocks that is not already in the glossary — character names, places, organizations, ranks, skills — as {"source": exactly as written in ocr_text, "target": how you write it in ${ctx.targetLangName}, "note": "character|place|organization|skill"}. Use [] only if there is none.
2. "translations": [{"i": block index, "text": translation}]
3. "skip": [indices of noise blocks]
Example: {"names":[{"source":"Mike","target":"Mike","note":"character"}],"translations":[{"i":0,"text":"..."}],"skip":[]}`;
}

function terminologistSystem(ctx) {
  return `You are the TERMINOLOGIST agent of a comic translation team. You maintain the series glossary so names stay consistent across chapters.
From the source → ${ctx.targetLangName} translation pairs below, list every PROPER NOUN: person names, nicknames, places, organizations, ranks/classes, skills/techniques, titles. Do NOT list common words.
"source" must be copied exactly from a source line, "target" exactly as it appears in the translation.
Return ONLY JSON: {"terms":[{"source":"...","target":"...","note":"character|place|organization|rank|skill|title"}]}  ({"terms":[]} if none)`;
}

/** Prompt tối giản dùng khi bản dịch JSON nhiều lần bị lẫn ngôn ngữ: chỉ dịch đúng 1 câu. */
function plainTranslateSystem(ctx) {
  return `Translate the user's comic dialogue into ${ctx.targetLangName}. Reply with ONLY the ${ctx.targetLangName} translation, nothing else.`;
}

function translatorUser(ctx, blocks, drafts, glossary, instructions) {
  return JSON.stringify({
    story_so_far: ctx.run.story.slice(-STORY_LINES),
    glossary: glossary.map((g) => ({ source: g.source, target: g.target })),
    extra_instructions: instructions || undefined,
    blocks: blocks.map((b, k) => ({
      i: b.i,
      ocr_text: b.text,
      ocr_confidence: b.conf,
      in_speech_bubble: b.bubble,
      machine_draft: drafts ? drafts[k] : undefined,
    })),
  }, null, 1);
}

function reviewerSystem(ctx) {
  return `You are the REVIEWER/EDITOR agent of a comic translation team. The translator's ${ctx.targetLangName} text was drawn onto the page and an automatic check found problems.
Fix ONLY the listed blocks:
- "too_long": the text does not fit its bubble. Rewrite it shorter (at most max_chars characters) keeping the meaning and tone. Drop filler words, use shorter synonyms.
- "glossary": the translation must contain the required term exactly.
- "untranslated": the block was left in the source language; translate it.
- "wrong_language": the text is partly or fully in another language (e.g. Chinese). Rewrite it entirely in ${ctx.targetLangName}, translating from "source".
Return ONLY JSON: {"fixes":[{"i":0,"text":"..."}]}`;
}

// ─────────────────────────────── Reviewer (kiểm tra tự động) ───────────────────────────────

const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const CJK_G = /[぀-ヿ㐀-鿿가-힯]/g;

// Từ tiếng Anh thông dụng không trùng với từ tiếng Việt không dấu (bỏ "to", "in", "me"…)
const EN_WORDS = /\b(you|your|the|is|are|look|behind|what|where|this|that|and|not|my|she|they|of|again|another|with)\b/gi;

/**
 * Bản dịch lẫn ngôn ngữ khác ngôn ngữ đích (lỗi hay gặp ở mô hình nhỏ):
 *  • có chữ Hán/Kana/Hangul trong khi ngôn ngữ đích không dùng chúng;
 *  • gốc không phải chữ Latin mà bản dịch (không phải tiếng Anh) lại có nhiều từ tiếng Anh.
 */
export function wrongScript(t, src, targetLang) {
  const tl = targetLang || '';
  if (!/^(ja|zh|ko)/.test(tl)) {
    const n = (t.match(CJK_G) || []).length;
    if (n) {
      if (!CJK.test(src)) return true;
      if (n / Math.max(1, t.replace(/\s/g, '').length) > 0.3) return true; // gốc CJK mà bản dịch vẫn chủ yếu là CJK
    }
  }
  if (!/^en/.test(tl) && !/[a-z]{3,}/i.test(src) && (t.match(EN_WORDS) || []).length >= 2) return true;
  return false;
}

/** Kiểm tra bản dịch sau khi vẽ. Trả về danh sách vấn đề cần LLM sửa. */
export function reviewTranslations({ blocks, translations, report, glossary, targetLang }) {
  const issues = [];
  const byI = new Map((report || []).map((r) => [r.i, r]));
  for (const b of blocks) {
    const t = translations.get(b.i);
    if (!t) continue;
    const problems = [];
    const r = byI.get(b.i);
    if (r && (r.overflow || r.scale < 0.55)) {
      const shrink = r.overflow ? 0.6 : Math.max(0.5, r.scale + 0.1);
      problems.push({ type: 'too_long', max_chars: Math.max(4, Math.floor(t.length * shrink)) });
    }
    const srcLow = b.text.toLowerCase();
    const tLow = t.toLowerCase();
    for (const g of glossary) {
      // Kể cả mục "giữ nguyên tên" (gốc = dịch): đó chính là chỗ mô hình hay tự dịch tên
      if (srcLow.includes(g.source.toLowerCase()) && !tLow.includes(g.target.toLowerCase())) {
        problems.push({ type: 'glossary', required: `${g.source} → ${g.target}` });
      }
    }
    // Câu nhiều từ mà bản dịch y hệt bản gốc → bị bỏ sót (tên riêng đơn lẻ thì không tính)
    const words = b.text.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w));
    let badLanguage = false;
    if (words.length >= 3 && t.trim().toLowerCase() === b.text.trim().toLowerCase()) {
      problems.push({ type: 'untranslated' });
      badLanguage = true;
    } else if (wrongScript(t, b.text, targetLang)) {
      problems.push({ type: 'wrong_language' });
      badLanguage = true;
    }
    // Bản dịch sai ngôn ngữ thì không đưa lại cho mô hình (tránh nó "chép tiếp" theo bản sai)
    if (problems.length) issues.push({ i: b.i, ...(badLanguage ? {} : { current: t }), source: b.text, problems });
  }
  return issues;
}

const NOT_NAMES = new Set(['The', 'And', 'But', 'You', 'Your', 'Hey', 'Huh', 'Tch', 'Hmm', 'Wow', 'Okay', 'Yes', 'What', 'Why', 'How', 'Who',
  'Where', 'When', 'This', 'That', 'They', 'She', 'His', 'Her', 'Our', 'Mr', 'Mrs', 'Ms', 'Sir', 'Lord', 'Damn', 'Please', 'Sorry', 'Stop', 'Wait']);

/** Từ viết hoa trong bản dịch mà cũng có trong bản gốc (không phân biệt hoa thường) = tên riêng được giữ nguyên. */
export function keptNames(src, tgt) {
  const srcLow = ` ${src.toLowerCase()} `;
  const out = new Set();
  for (const m of tgt.matchAll(/(?<![\p{L}\p{N}])\p{Lu}[a-z]{2,}(?:-\p{Lu}?[a-z]+)?(?![\p{L}\p{N}])/gu)) {
    const w = m[0];
    if (NOT_NAMES.has(w)) continue;
    // w chỉ gồm chữ cái và '-' nên ghép thẳng vào regex được
    if (new RegExp(`(?<![\\p{L}\\p{N}])${w.toLowerCase()}(?![\\p{L}\\p{N}])`, 'u').test(srcLow)) out.add(w);
  }
  return [...out];
}

// ─────────────────────────────── Một ảnh ───────────────────────────────

function normalizeCaps(t) {
  // Chữ IN HOA kiểu truyện tranh → chữ thường: dịch máy & LLM hiểu tốt hơn
  const letters = t.match(/\p{L}/gu) || [];
  if (letters.length < 3) return t;
  const upper = letters.filter((c) => c !== c.toLowerCase() && c === c.toUpperCase()).length;
  if (upper / letters.length < 0.8) return t;
  return t.toLowerCase().replace(/(^|[.!?…]\s+)(\p{L})/gu, (_, p, c) => p + c.toUpperCase()).replace(/\bi\b/g, 'I');
}

async function llmJson(ctx, system, user, label) {
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await ctx.llm({ messages, json: true, temperature: 0.2, maxTokens: 2000, timeoutMs: 150000 });
    const v = extractJson(r.content);
    if (v && typeof v === 'object') return v;
    ctx.emit({ type: 'progress', text: `${label}: JSON không hợp lệ, yêu cầu trả lời lại…` });
    messages.push({ role: 'assistant', content: r.content || '' });
    messages.push({ role: 'user', content: 'Your reply was not valid JSON. Reply again with ONLY the JSON object.' });
  }
  throw new Error(label + ' trả về JSON không hợp lệ 2 lần');
}

/**
 * OCR → nháp → Translator → vẽ → Reviewer → (sửa + vẽ lại). Trả về báo cáo ngắn cho agent điều phối.
 * @param ocrResult kết quả OCR đã có sẵn (đọc trước để chạy song song), nếu không có thì tự OCR.
 */
export async function translateImage(ctx, id, { ocrLangs, instructions, ocrResult } = {}) {
  const tag = `Ảnh #${id}`;
  const out = { id, status: 'done' };
  try {
    throwIfAborted(ctx.signal);
    const ocr = ocrResult || await ctx.page({ type: 'agent:ocr', id, langs: ocrLangs });
    const q = assessOcr(ocr.blocks);
    out.ocr = { langs: ocrLangs.join('+'), blocks: ocr.blocks.length, quality: q.verdict, avg_conf: q.avg_conf };
    if (!ocr.blocks.length) {
      out.status = 'no_text';
      await ctx.page({ type: 'agent:status', id, text: '', clear: true }).catch(() => {});
      ctx.emit({ type: 'progress', text: `${tag}: không tìm thấy chữ (${ocrLangs.join('+')})` });
      return out;
    }
    ctx.emit({ type: 'progress', text: `${tag}: OCR ${ocr.blocks.length} đoạn, chất lượng ${q.verdict} (${q.avg_conf}%)` });

    const blocks = ocr.blocks.map((b) => ({ ...b, text: normalizeCaps(b.text) }));
    const texts = blocks.map((b) => b.text);

    // Bản nháp máy: gợi ý cho Translator, và là phương án dự phòng khi LLM lỗi
    await ctx.page({ type: 'agent:status', id, text: '🤖 Dịch nháp…' }).catch(() => {});
    let drafts = null;
    try { drafts = await ctx.mt(texts); } catch (e) { ctx.emit({ type: 'progress', text: `${tag}: dịch nháp lỗi (${errMsg(e)}), bỏ qua` }); }

    // ── Translator agent ──
    throwIfAborted(ctx.signal);
    await ctx.page({ type: 'agent:status', id, text: '🤖 Translator đang dịch theo ngữ cảnh…' }).catch(() => {});
    const glossary = relevantGlossary(ctx.memory, texts);
    const translations = new Map();
    let skip = new Set();
    let newTerms = [];
    try {
      const v = await llmJson(ctx, translatorSystem(ctx), translatorUser(ctx, blocks, drafts, glossary, instructions), 'Translator');
      for (const t of Array.isArray(v.translations) ? v.translations : []) {
        const i = Number(t.i);
        if (blocks.some((b) => b.i === i) && t.text && String(t.text).trim()) translations.set(i, String(t.text).trim());
      }
      skip = new Set((Array.isArray(v.skip) ? v.skip : []).map(Number));
      newTerms = [...(Array.isArray(v.names) ? v.names : []), ...(Array.isArray(v.new_terms) ? v.new_terms : [])];
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (!drafts) throw e;
      out.fallback = 'Translator lỗi (' + errMsg(e) + ') → dùng bản dịch máy';
      ctx.emit({ type: 'progress', text: `${tag}: ${out.fallback}` });
    }
    // Đoạn Translator bỏ sót (không phải cố ý bỏ qua) → lấy bản nháp
    let missing = 0;
    blocks.forEach((b, k) => {
      if (!translations.has(b.i) && !skip.has(b.i) && drafts && drafts[k]) { translations.set(b.i, drafts[k]); missing++; }
    });
    if (missing && !out.fallback) out.filled_from_draft = missing;
    // Đoạn rác: an toàn hơn khi chỉ bỏ những đoạn OCR kém tin cậy hoặc nhiều ký hiệu
    for (const i of skip) {
      const b = blocks.find((x) => x.i === i);
      // (câu dài ≥ 5 từ thì OCR 72% đã đủ chắc là chữ thật, vd. chữ nghiêng/cách điệu trên băng rôn)
      const words = b ? b.text.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length : 0;
      if (b && (b.conf >= 85 || (b.conf >= 72 && words >= 5)) && letterRatio(b.text) > 0.9 && b.text.length > 12 && drafts) {
        translations.set(i, drafts[blocks.indexOf(b)]); // trông như câu thật → vẫn dịch
        skip.delete(i);
      }
    }
    out.skipped = skip.size;

    // ── Vẽ ──
    const toArray = () => blocks.map((b) => translations.get(b.i) || '');
    let rendered = await ctx.page({ type: 'agent:render', id, translations: toArray() });

    // ── Reviewer agent ──
    // Kiểm tra tự động → LLM sửa → KIỂM TRA LẠI bản sửa (không tin mù quáng) → còn sai thì dự phòng nhiều tầng
    const textOf = (i) => blocks.find((b) => b.i === i).text;
    const badLang = (i, t) => wrongScript(t, textOf(i), ctx.targetLang) ||
      (t.trim().toLowerCase() === textOf(i).trim().toLowerCase() && textOf(i).split(/\s+/).length >= 3);
    const issues = reviewTranslations({ blocks, translations, report: rendered.report, glossary, targetLang: ctx.targetLang });
    if (issues.length) {
      throwIfAborted(ctx.signal);
      const types = [...new Set(issues.flatMap((x) => x.problems.map((p) => p.type)))];
      ctx.emit({ type: 'progress', text: `${tag}: Reviewer phát hiện ${issues.length} vấn đề (${types.join(', ')}) → sửa` });
      await ctx.page({ type: 'agent:status', id, text: '🤖 Reviewer đang sửa…' }).catch(() => {});
      const review = { issues: issues.length, fixed: 0, rejected: 0 };
      try {
        const v = await llmJson(ctx, reviewerSystem(ctx), JSON.stringify({ blocks_to_fix: issues }, null, 1), 'Reviewer');
        for (const f of Array.isArray(v.fixes) ? v.fixes : []) {
          const i = Number(f.i);
          const t = String(f.text || '').trim();
          if (!translations.has(i) || !t) continue;
          if (badLang(i, t)) { review.rejected++; continue; } // bản sửa vẫn sai ngôn ngữ → loại
          translations.set(i, t);
          review.fixed++;
        }
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        review.error = errMsg(e);
      }
      // Đoạn vẫn sai ngôn ngữ: bản nháp máy → prompt dịch đơn giản → bỏ (giữ chữ gốc còn hơn vẽ chữ sai)
      for (const b of blocks) {
        const t = translations.get(b.i);
        if (!t || !badLang(b.i, t)) continue;
        const draft = drafts && drafts[blocks.indexOf(b)];
        if (draft && !badLang(b.i, draft)) { translations.set(b.i, draft); review.used_draft = (review.used_draft || 0) + 1; continue; }
        try {
          const r = await ctx.llm({ messages: [{ role: 'system', content: plainTranslateSystem(ctx) }, { role: 'user', content: b.text }], temperature: 0, maxTokens: 300 });
          const plain = r.content.trim().replace(/^["“](.*)["”]$/s, '$1');
          if (plain && !badLang(b.i, plain)) { translations.set(b.i, plain); review.retranslated = (review.retranslated || 0) + 1; continue; }
        } catch (e) {
          if (e.name === 'AbortError') throw e;
        }
        translations.delete(b.i);
        review.dropped = (review.dropped || 0) + 1;
      }
      rendered = await ctx.page({ type: 'agent:render', id, translations: toArray() });
      review.still_overflowing = (rendered.report || []).filter((r) => r.overflow).length;
      out.reviewer = review;
    }

    // ── Ghi nhớ ── (chỉ nhận thuật ngữ thật sự xuất hiện trong chữ gốc, bản dịch không lẫn ngôn ngữ khác)
    const pageText = texts.join('\n').toLowerCase();
    const validTerms = newTerms.filter((g) => g && typeof g.source === 'string' && typeof g.target === 'string' &&
      isCleanTerm(g.source) && isCleanTerm(g.target, 5) && pageText.includes(g.source.trim().toLowerCase()) &&
      !wrongScript(g.target, g.source, ctx.targetLang));
    // Học thêm bằng quan sát: tên riêng chữ Latin được giữ nguyên trong bản dịch, gặp ở ≥ 2 câu thoại
    ctx.run.nameCounts = ctx.run.nameCounts || new Map();
    for (const b of blocks) {
      const t = translations.get(b.i);
      if (!t || b.conf < 75) continue;
      for (const name of keptNames(b.text, t)) {
        const n = (ctx.run.nameCounts.get(name) || 0) + 1;
        ctx.run.nameCounts.set(name, n);
        if (n >= 2) validTerms.push({ source: name, target: name, note: 'tên riêng (giữ nguyên)' });
      }
    }
    const learned = upsertGlossary(ctx.memory, validTerms, { auto: true });
    if (learned.length) out.learned_terms = learned.map((g) => `${g.source} → ${g.target}`);
    blocks.forEach((b) => {
      const t = translations.get(b.i);
      if (!t) return;
      ctx.run.story.push(`${truncate(b.text, 80)} => ${truncate(t, 80)}`);
      // Chỉ học thuật ngữ từ đoạn OCR đáng tin (OCR sai → học sai tên)
      if (ctx.run.pairs && b.conf >= 75) ctx.run.pairs.push({ source: b.text, translation: t });
    });
    // Mọi đoạn đều bị coi là nhiễu + OCR kém → nhiều khả năng sai ngôn ngữ OCR: báo để điều phối viên đổi hướng
    if (!translations.size && skip.size) {
      out.status = q.verdict === 'poor' ? 'ocr_poor' : 'no_text';
      out.hint = 'All OCR text looked like noise. Probably wrong ocr_langs — try another language with ocr_image.';
    }
    ctx.run.story = ctx.run.story.slice(-STORY_LINES * 2);
    out.blocks = blocks.length;
    out.sample = blocks.slice(0, 2).map((b) => `"${truncate(b.text, 40)}" → "${truncate(translations.get(b.i) || '(bỏ)', 40)}"`);
    ctx.emit({ type: 'progress', text: `${tag}: xong ✓` + (out.reviewer ? ` (Reviewer sửa ${out.reviewer.fixed || 0})` : ''), ok: true });
    return out;
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    out.status = 'error';
    out.error = errMsg(e);
    await ctx.page({ type: 'agent:status', id, text: '⚠ ' + out.error, error: true }).catch(() => {});
    ctx.emit({ type: 'progress', text: `${tag}: lỗi — ${out.error}`, error: true });
    return out;
  }
}

/**
 * TERMINOLOGIST agent: sau mỗi lô ảnh, trích tên riêng / thuật ngữ từ các cặp (gốc → bản dịch) để lưu vào glossary.
 * Tách thành một việc hẹp riêng: mô hình nhỏ làm tốt hơn nhiều so với vừa dịch vừa liệt kê tên.
 */
export async function extractTerms(ctx, pairs) {
  if (!pairs.length) return [];
  const known = new Set(ctx.memory.glossary.map((g) => g.source.toLowerCase()));
  const input = JSON.stringify({
    already_in_glossary: [...known].slice(0, 60),
    pairs: pairs.slice(-30).map((p) => ({ source: truncate(p.source, 160), translation: truncate(p.translation, 160) })),
  }, null, 1);
  let v;
  try {
    v = await llmJson(ctx, terminologistSystem(ctx), input, 'Terminologist');
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    return [];
  }
  const srcAll = pairs.map((p) => p.source.toLowerCase()).join('\n');
  const tgtAll = pairs.map((p) => p.translation.toLowerCase()).join('\n');
  const terms = (Array.isArray(v.terms) ? v.terms : []).filter((t) => t && typeof t.source === 'string' && typeof t.target === 'string' &&
    isCleanTerm(t.source) && isCleanTerm(t.target, 5) &&
    srcAll.includes(t.source.trim().toLowerCase()) && tgtAll.includes(t.target.trim().toLowerCase()) &&
    !known.has(t.source.trim().toLowerCase()) && !wrongScript(t.target, t.source, ctx.targetLang));
  return upsertGlossary(ctx.memory, terms, { auto: true });
}

/**
 * Thuật ngữ "sạch" mới được ghi nhớ: ngắn (gốc ≤ 3 từ, bản dịch ≤ 5 từ), không phải cả câu, không lẫn chữ số (OCR đọc nhầm "G" thành "6"…),
 * không phải thán từ. Bộ nhớ dài hạn sai còn tệ hơn không nhớ.
 */
export function isCleanTerm(s, maxWords = 3) {
  const t = String(s || '').trim();
  if (t.length < 2 || t.length > 40) return false;
  if (t.split(/\s+/).length > maxWords) return false;
  if (/[.!?…,;:。！？]/.test(t)) return false;
  if (/\p{L}\d|\d\p{L}/u.test(t)) return false;
  if (/^(tch|huh|hmm|ah+|oh+|eh|wow|ugh|hey|ok(ay)?)$/i.test(t)) return false;
  return true;
}

/** Dịch nhiều ảnh lần lượt (giữ mạch truyện), OCR ảnh kế tiếp chạy song song khi LLM đang dịch ảnh hiện tại. */
export async function translateImages(ctx, ids, opts) {
  const results = [];
  ctx.run.pairs = [];
  const ocrOf = (id) => ctx.page({ type: 'agent:ocr', id, langs: opts.ocrLangs }).catch((e) => ({ __error: e }));
  let nextOcr = ids.length ? ocrOf(ids[0]) : null;
  for (let k = 0; k < ids.length; k++) {
    throwIfAborted(ctx.signal);
    const ocr = await nextOcr;
    nextOcr = k + 1 < ids.length ? ocrOf(ids[k + 1]) : null;
    if (ocr && ocr.__error) {
      results.push({ id: ids[k], status: 'error', error: errMsg(ocr.__error) });
      ctx.emit({ type: 'progress', text: `Ảnh #${ids[k]}: lỗi OCR — ${errMsg(ocr.__error)}`, error: true });
      continue;
    }
    results.push(await translateImage(ctx, ids[k], { ...opts, ocrResult: ocr }));
  }
  // ── Terminologist agent: cập nhật glossary từ cả lô ──
  if (ctx.run.pairs.length) {
    ctx.emit({ type: 'progress', text: 'Terminologist: rà soát tên riêng / thuật ngữ…' });
    const learned = await extractTerms(ctx, ctx.run.pairs);
    if (learned.length) {
      const list = learned.map((g) => `${g.source} → ${g.target}`);
      ctx.emit({ type: 'progress', text: `Terminologist: ghi nhớ ${list.join(', ')}`, ok: true });
      (results.find((r) => r.status === 'done') || {}).learned_terms = [
        ...((results.find((r) => r.status === 'done') || {}).learned_terms || []), ...list,
      ];
    }
  }
  return results;
}
