// Các TOOL mà agent điều phối (LLM) được phép gọi. Mỗi tool: tên, mô tả, JSON Schema tham số, hàm chạy.
// Tool tương tác với môi trường bên ngoài qua ctx:
//   ctx.page(msg)   → content script trong tab (liệt kê ảnh, OCR, vẽ bản dịch, cuộn trang…)
//   ctx.mt(texts)   → dịch máy (Google) qua background
//   ctx.llm(opts)   → gọi LLM (cho các sub-agent Translator / Reviewer)
//   ctx.memory      → bộ nhớ dài hạn của bộ truyện; ctx.saveMemory() để lưu

import { OCR_LANGS } from '../shared/languages.js';
import { assessOcr, truncate } from './util.js';
import { translateImages, wrongScript, isCleanTerm } from './pipeline.js';
import { upsertGlossary, removeGlossary, summarizeMemory, addHistory } from './memory.js';

const OCR_CODES = OCR_LANGS.map(([c]) => c);
const MAX_BATCH = 12;

// Mã OCR tương ứng ngôn ngữ đích — để phát hiện nhầm lẫn "ngôn ngữ trong ảnh" với "ngôn ngữ dịch sang"
const TARGET_TO_OCR = {
  en: ['eng'], ja: ['jpn', 'jpn_vert'], ko: ['kor'], 'zh-CN': ['chi_sim'], 'zh-TW': ['chi_tra'],
  fr: ['fra'], de: ['deu'], es: ['spa'], pt: ['por'], it: ['ita'], ru: ['rus'], th: ['tha'], id: ['ind'],
};

function pickOcrLangs(ctx, requested) {
  if (Array.isArray(requested) && requested.length) {
    const ok = requested.map((c) => (String(c) === 'jpn_vert' ? 'jpn' : String(c))).filter((c) => OCR_CODES.includes(c));
    if (!ok.length) throw new Error('ocr_langs không hợp lệ. Mã hợp lệ: ' + OCR_CODES.join(', '));
    const targetCodes = TARGET_TO_OCR[ctx.targetLang] || [];
    const known = ctx.memory.ocrLangs || [];
    if (ok.some((c) => targetCodes.includes(c) && !known.includes(c))) {
      throw new Error(`ocr_langs must be the language of the text INSIDE the images (the source), not the language you translate into. ` +
        `"${ok.join('+')}" is the target language (${ctx.targetLangName}). Use the source language, e.g. ${(ctx.run.verifiedOcr || ['eng']).join('+')}.`);
    }
    return ok.slice(0, 3);
  }
  return ctx.memory.ocrLangs || ctx.run.verifiedOcr || ctx.siteOcrLangs || ctx.settings.ocrLangs || ['eng'];
}

// Thứ tự thử khi ngôn ngữ OCR đang dùng cho kết quả kém
const RECHECK_LANGS = ['eng', 'kor', 'jpn', 'chi_sim', 'jpn_vert'];

/**
 * Ngôn ngữ OCR đang dùng (thường lấy từ bộ nhớ, không dò lại) cho kết quả kém → tự thử các ngôn ngữ khác
 * trên 1 ảnh, chọn ngôn ngữ đọc tốt nhất. Trả về { best, tried }.
 */
async function recheckOcrLangs(ctx, probeId, current) {
  const target = TARGET_TO_OCR[ctx.targetLang] || [];
  const tried = [];
  let best = null;
  for (const c of RECHECK_LANGS) {
    if (current.includes(c) || target.includes(c)) continue;
    let q;
    try {
      const ocr = await ctx.page({ type: 'agent:ocr', id: probeId, langs: [c] });
      q = assessOcr(ocr.blocks);
    } catch (e) {
      continue;
    }
    tried.push(`${c}: ${q.verdict}${q.verdict === 'empty' ? '' : ' (' + q.avg_conf + '%)'}`);
    if ((q.verdict === 'good' || q.verdict === 'fair') && (!best || q.avg_conf > best.avg_conf)) best = { langs: [c], ...q };
    if (q.verdict === 'good') break;
  }
  await ctx.page({ type: 'agent:status', id: probeId, text: '', clear: true }).catch(() => {});
  return { best, tried };
}

function compactImage(im) {
  return { id: im.id, size: `${im.w}x${im.h}`, translated: im.translated, ...(im.visible ? { on_screen: true } : {}) };
}

const OCR_LANG_HELP = OCR_LANGS.map(([c, n]) => `${c}=${n}`).join(', ');

const HTML_LANG_TO_OCR = {
  ko: 'kor', ja: 'jpn', zh: 'chi_sim', 'zh-tw': 'chi_tra', 'zh-hant': 'chi_tra', en: 'eng',
  fr: 'fra', de: 'deu', es: 'spa', pt: 'por', it: 'ita', ru: 'rus', th: 'tha', id: 'ind',
};

/** Đoán ngôn ngữ OCR từ tiêu đề / thuộc tính lang của trang — chỉ là gợi ý để agent kiểm chứng bằng ocr_image. */
export function guessOcrLangs(info, fallback) {
  const t = `${info.title || ''} ${info.heading || ''}`;
  if (/[가-힯]/.test(t)) return { langs: ['kor'], why: 'Korean Hangul in page title' };
  if (/[぀-ヿ]/.test(t)) return { langs: ['jpn'], why: 'Japanese kana in page title' };
  if (/[一-鿿]/.test(t)) return { langs: ['chi_sim'], why: 'Chinese characters in page title' };
  if (/\braw\b/i.test(t)) {
    if (/manhwa|webtoon/i.test(t)) return { langs: ['kor'], why: 'Korean raw (manhwa) in title' };
    if (/manhua/i.test(t)) return { langs: ['chi_sim'], why: 'Chinese raw (manhua) in title' };
    if (/manga/i.test(t)) return { langs: ['jpn'], why: 'Japanese raw (manga) in title' };
  }
  const hl = String(info.lang || '').toLowerCase();
  const code = HTML_LANG_TO_OCR[hl] || HTML_LANG_TO_OCR[hl.split('-')[0]];
  if (code) return { langs: [code], why: `page html lang="${info.lang}"` };
  return { langs: fallback, why: 'user default setting' };
}

export const TOOLS = [
  {
    name: 'update_plan',
    description: 'Write or update your step-by-step plan (shown to the user as a checklist). Call it at the start of a task and whenever a step changes status.',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              step: { type: 'string', description: 'Short description in Vietnamese' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'skipped'] },
            },
            required: ['step', 'status'],
          },
        },
      },
      required: ['steps'],
    },
    async run(args, ctx) {
      const steps = (Array.isArray(args.steps) ? args.steps : []).slice(0, 12).map((s) => ({
        step: truncate(s.step || s.title || '', 120), status: s.status || 'pending',
      }));
      ctx.run.plan = steps;
      ctx.emit({ type: 'plan', steps });
      return { ok: true };
    },
  },
  {
    name: 'inspect_page',
    description: 'Get information about the current web page: title, language hints, how many comic images are loaded / still loading, plus the saved memory for this comic series.',
    parameters: { type: 'object', properties: {} },
    async run(_args, ctx) {
      const info = await ctx.page({ type: 'agent:pageInfo' });
      const list = await ctx.page({ type: 'agent:listImages' });
      const ids = list.images.map((i) => i.id);
      let suggested;
      if (ctx.memory.ocrLangs) {
        suggested = { ocr_langs: ctx.memory.ocrLangs, why: 'learned for this series in a previous chapter — no need to probe, translate directly' };
      } else if (ctx.siteOcrLangs) {
        suggested = {
          ocr_langs: ctx.siteOcrLangs,
          why: `verified earlier on this website (${ctx.host}) — no need to probe, translate directly. translate_images re-checks the language automatically if OCR comes back poor.`,
        };
      } else {
        const g = guessOcrLangs(info, ctx.settings.ocrLangs || ['eng']);
        suggested = {
          ocr_langs: g.langs, why: g.why,
          probe_with_ocr_image: ids[1] ?? ids[0], // ảnh đầu thường là bìa/banner
          note: 'Unverified guess: confirm with ocr_image on probe_with_ocr_image before translating.',
        };
      }
      return {
        url: info.url, title: info.title, html_lang: info.lang || null, heading: info.heading || null,
        images_found: list.images.length,
        image_ids: ids.slice(0, 40),
        images_translated: list.images.filter((i) => i.translated).length,
        images_still_loading: list.pending,
        suggested_next: suggested,
        memory: summarizeMemory(ctx.memory),
      };
    },
  },
  {
    name: 'list_images',
    description: 'List comic images on the page in reading order (top to bottom) with their ids. Only use ids returned here.',
    parameters: {
      type: 'object',
      properties: { only_untranslated: { type: 'boolean', description: 'Only list images not translated yet' } },
    },
    async run(args, ctx) {
      const list = await ctx.page({ type: 'agent:listImages' });
      let imgs = list.images;
      if (args.only_untranslated) imgs = imgs.filter((i) => !i.translated);
      const shown = imgs.slice(0, 80);
      return {
        total: imgs.length,
        images: shown.map(compactImage),
        ...(imgs.length > shown.length ? { truncated: true } : {}),
        images_still_loading: list.pending,
      };
    },
  },
  {
    name: 'load_more_images',
    description: 'Scroll through the whole page to trigger lazy-loading of images (webtoon / long chapter pages), then report how many images are available.',
    parameters: { type: 'object', properties: {} },
    async run(_args, ctx) {
      ctx.emit({ type: 'progress', text: 'Đang cuộn trang để tải hết ảnh…' });
      return ctx.page({ type: 'agent:loadMore' });
    },
  },
  {
    name: 'ocr_image',
    description: 'Run OCR on ONE image to inspect its text and judge whether the OCR language is right. ' +
      'quality: good / fair / poor / empty. Wrong ocr_langs usually gives "empty" or "poor" — then try another language. ' +
      'Available ocr_langs: ' + OCR_LANG_HELP,
    parameters: {
      type: 'object',
      properties: {
        image_id: { type: 'integer' },
        ocr_langs: { type: 'array', items: { type: 'string', enum: OCR_CODES }, description: '1-2 OCR language codes' },
      },
      required: ['image_id'],
    },
    async run(args, ctx) {
      const langs = pickOcrLangs(ctx, args.ocr_langs);
      ctx.emit({ type: 'progress', text: `OCR ảnh #${args.image_id} (${langs.join('+')})…` });
      const ocr = await ctx.page({ type: 'agent:ocr', id: Number(args.image_id), langs, focus: true });
      await ctx.page({ type: 'agent:status', id: Number(args.image_id), text: '', clear: true }).catch(() => {});
      const q = assessOcr(ocr.blocks);
      if (q.verdict === 'good' || q.verdict === 'fair') {
        ctx.run.verifiedOcr = langs; // ghi nhận ngôn ngữ đã kiểm chứng
        if (ctx.setSiteOcr) await ctx.setSiteOcr(langs);
      }
      return {
        image_id: args.image_id,
        ocr_langs: langs,
        quality: q.verdict,
        avg_confidence: q.avg_conf,
        blocks: ocr.blocks.length,
        text_preview: ocr.blocks.slice(0, 12).map((b) => truncate(b.text, 90)),
        hint: q.verdict === 'good' || q.verdict === 'fair'
          ? 'OCR language looks right. Next: translate_images with these ocr_langs.'
          : q.verdict === 'empty'
            ? 'No text found. It may be artwork / a cover without text (common for the first image) OR the wrong language. Try the NEXT image id with the same ocr_langs first; if that is also empty, try other ocr_langs.'
            : 'Text was read poorly → the OCR language is probably wrong. Call ocr_image again on the same image with other ocr_langs (e.g. kor, jpn, jpn_vert, chi_sim, eng).',
      };
    },
  },
  {
    name: 'translate_images',
    description: `Translate images and draw the translation over them. For each image a team of sub-agents runs: OCR → machine draft → TRANSLATOR agent (context + glossary aware) → render → REVIEWER agent (fixes overflowing bubbles / glossary violations). New proper nouns are learned into memory automatically. Max ${MAX_BATCH} ids per call; call again for the rest.`,
    parameters: {
      type: 'object',
      properties: {
        image_ids: { type: 'array', items: { type: 'integer' } },
        ocr_langs: { type: 'array', items: { type: 'string', enum: OCR_CODES }, description: 'Defaults to the series memory / user setting' },
        instructions: { type: 'string', description: 'Extra instructions for the translator (style, pronouns, what to fix when re-translating)' },
      },
      required: ['image_ids'],
    },
    async run(args, ctx) {
      const all = (Array.isArray(args.image_ids) ? args.image_ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
      const requested = [...new Set(all)];
      if (!requested.length) throw new Error('image_ids rỗng. Gọi list_images để lấy id.');
      let ocrLangs = pickOcrLangs(ctx, args.ocr_langs);
      let langKey = ocrLangs.join('+');
      // Ảnh đã biết là không có chữ với đúng bộ ngôn ngữ này → bỏ qua, khỏi tốn thời gian
      const knownEmpty = requested.filter((id) => (ctx.run.noText.get(id) || new Set()).has(langKey));
      const ids = requested.filter((id) => !knownEmpty.includes(id)).slice(0, MAX_BATCH);
      if (!ids.length) {
        return {
          results: [],
          skipped_known_no_text: knownEmpty,
          note: 'All requested images were already checked and contain no text (artwork). Do not retry them. If all images with text are translated, the task is done — report to the user.',
        };
      }
      ctx.emit({ type: 'progress', text: `Dịch ${ids.length} ảnh: #${ids.join(', #')} (OCR ${langKey})` });
      let results = await translateImages(ctx, ids, { ocrLangs, instructions: args.instructions });

      // Ngôn ngữ OCR (thường lấy từ bộ nhớ, không dò lại) cho kết quả kém → tự kiểm tra lại 1 lần mỗi trang:
      // thử ngôn ngữ khác trên 1 ảnh, nếu đọc tốt hơn thì dịch lại các ảnh bị ảnh hưởng.
      let ocrRecheck;
      const withText = results.filter((r) => r.ocr && r.ocr.blocks > 0);
      const poor = withText.filter((r) => r.ocr.quality === 'poor');
      const allEmpty = results.length >= 3 && results.every((r) => r.status === 'no_text');
      if (!ctx.run.ocrRechecked && ((poor.length && poor.length * 2 >= withText.length) || allEmpty)) {
        ctx.run.ocrRechecked = true;
        const probeId = poor.length ? poor[0].id : results[Math.min(1, results.length - 1)].id;
        ctx.emit({ type: 'reflect', text: `OCR ${langKey} cho kết quả kém → tự thử ngôn ngữ khác trên ảnh #${probeId}` });
        const { best, tried } = await recheckOcrLangs(ctx, probeId, ocrLangs);
        ocrRecheck = { previous: langKey, tried };
        if (best) {
          const affected = results.filter((r) => r.status !== 'done' || (r.ocr && r.ocr.quality === 'poor')).map((r) => r.id);
          ctx.emit({ type: 'reflect', text: `Chuyển OCR sang ${best.langs.join('+')} (${best.avg_conf}%) → dịch lại ${affected.length} ảnh` });
          ocrLangs = best.langs;
          langKey = ocrLangs.join('+');
          ctx.run.verifiedOcr = ocrLangs;
          const redo = await translateImages(ctx, affected, { ocrLangs, instructions: args.instructions });
          const byId = new Map(redo.map((r) => [r.id, r]));
          results = results.map((r) => byId.get(r.id) || r);
          ocrRecheck.switched_to = langKey;
        } else {
          ocrRecheck.result = 'no better language found — keep current; the text may be handwriting/SFX, or the images have no text';
        }
      }

      // Ghi nhớ: ngôn ngữ OCR hiệu quả (cho bộ truyện + cả trang web) + lịch sử chương + thuật ngữ mới
      const good = results.filter((r) => r.status === 'done' && r.ocr && r.ocr.quality !== 'poor');
      if (good.length) {
        if (JSON.stringify(ctx.memory.ocrLangs) !== JSON.stringify(ocrLangs)) ctx.memory.ocrLangs = ocrLangs;
        if (ctx.setSiteOcr) await ctx.setSiteOcr(ocrLangs);
      }
      for (const r of results) {
        if (r.status === 'done') ctx.run.translated.add(r.id);
        if (r.status === 'no_text') {
          if (!ctx.run.noText.has(r.id)) ctx.run.noText.set(r.id, new Set());
          ctx.run.noText.get(r.id).add(langKey);
        }
      }
      const info = ctx.pageInfo || {};
      addHistory(ctx.memory, { url: info.url || '', title: info.title || '', images: ctx.run.translated.size, at: Date.now() });
      await ctx.saveMemory();

      const list = await ctx.page({ type: 'agent:listImages' }).catch(() => null);
      const learned = results.flatMap((r) => r.learned_terms || []);
      // Còn lại = chưa dịch và chưa từng xác định là không có chữ
      const remaining = list ? list.images.filter((i) => !i.translated && !ctx.run.noText.has(i.id)).map((i) => i.id) : null;
      ctx.run.lastRemaining = remaining ? remaining.length : undefined;
      const summary = {
        done: results.filter((r) => r.status === 'done').length,
        no_text: results.filter((r) => r.status === 'no_text').length,
        errors: results.filter((r) => r.status === 'error').length,
      };
      return {
        results,
        summary,
        ...(ocrRecheck ? { ocr_recheck: ocrRecheck } : {}),
        ...(knownEmpty.length ? { skipped_known_no_text: knownEmpty } : {}),
        ...(learned.length ? { learned_terms_saved_to_memory: learned } : {}),
        ...(requested.length > ids.length + knownEmpty.length ? { not_processed_ids: requested.filter((x) => !ids.includes(x) && !knownEmpty.includes(x)) } : {}),
        ...(remaining ? { untranslated_remaining: remaining.length, remaining_ids: remaining.slice(0, 40), images_still_loading: list.pending } : {}),
        next: remaining && remaining.length
          ? `Continue with translate_images for remaining_ids${summary.errors ? ' (retry errors once)' : ''}.`
          : 'All images with text are translated (no_text images are artwork — do not retry). Finish with the report.',
      };
    },
  },
  {
    name: 'update_memory',
    description: 'Save long-term memory for this comic series (persists across chapters): glossary terms (short proper nouns only — names, places, skills; never full sentences), style rules the user asked for (pronouns, keep original names…), the right OCR languages, or notes. Terms found during translate_images are already saved automatically.',
    parameters: {
      type: 'object',
      properties: {
        add_terms: {
          type: 'array',
          items: {
            type: 'object',
            properties: { source: { type: 'string' }, target: { type: 'string' }, note: { type: 'string' } },
            required: ['source', 'target'],
          },
        },
        remove_terms: { type: 'array', items: { type: 'string' } },
        style: { type: 'string', description: 'Full replacement of the style rules for this series' },
        ocr_langs: { type: 'array', items: { type: 'string', enum: OCR_CODES } },
        note: { type: 'string' },
      },
    },
    async run(args, ctx) {
      const m = ctx.memory;
      const changes = {};
      if (Array.isArray(args.add_terms) && args.add_terms.length) {
        // Thuật ngữ = tên riêng / cụm ngắn, không phải nguyên câu thoại; bản dịch phải đúng ngôn ngữ đích
        const ok = args.add_terms.filter((t) => t && isCleanTerm(t.source, 4) && isCleanTerm(t.target, 6) &&
          !wrongScript(String(t.target), String(t.source), ctx.targetLang));
        changes.added = upsertGlossary(m, ok).length;
        if (ok.length < args.add_terms.length) {
          changes.rejected = `${args.add_terms.length - ok.length} entry(ies): glossary terms must be short names/terms (no full sentences, no punctuation), written in ${ctx.targetLangName}`;
        }
      }
      if (Array.isArray(args.remove_terms) && args.remove_terms.length) changes.removed = removeGlossary(m, args.remove_terms);
      if (typeof args.style === 'string') { m.style = truncate(args.style.trim(), 600); changes.style = m.style; }
      if (Array.isArray(args.ocr_langs) && args.ocr_langs.length) { m.ocrLangs = pickOcrLangs(ctx, args.ocr_langs); changes.ocr_langs = m.ocrLangs; }
      if (args.note) { m.notes.push(truncate(args.note, 200)); m.notes = m.notes.slice(-20); changes.note = true; }
      await ctx.saveMemory();
      return { ok: true, changes, glossary_size: m.glossary.length };
    },
  },
  {
    name: 'clear_translations',
    description: 'Remove translation overlays from images (to show the originals again). Omit image_ids to clear all.',
    parameters: {
      type: 'object',
      properties: { image_ids: { type: 'array', items: { type: 'integer' } } },
    },
    async run(args, ctx) {
      const r = await ctx.page({ type: 'agent:clear', ids: args.image_ids });
      (args.image_ids || [...ctx.run.translated]).forEach((id) => ctx.run.translated.delete(Number(id)));
      return r;
    },
  },
];

export const TOOL_MAP = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
