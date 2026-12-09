// Bộ nhớ dài hạn của agent, lưu theo từng BỘ TRUYỆN (không theo từng chương):
//   • glossary : tên nhân vật / địa danh / chiêu thức → bản dịch thống nhất giữa các chương
//   • style    : yêu cầu văn phong người dùng đã nói (xưng hô, giữ tên gốc…)
//   • ocrLangs : ngôn ngữ OCR đã chọn đúng cho bộ này (lần sau khỏi dò lại)
//   • history  : các chương đã dịch
// Lưu trong chrome.storage.local (hoặc bộ lưu trữ giả khi test).

const STORE_KEY = 'agentMemory';
const MAX_GLOSSARY = 300;
const MAX_HISTORY = 50;

// Đoạn đường dẫn chỉ số chương: chap-12, chapter_5, chuong-3, ep12, tap-7, c120, 123…
const CHAPTER_SEG = /^(chap(ter)?|chuong|ch|ep(isode)?|tap|vol(ume)?|c|so|part)?[-_.]?\d+([-_.]\d+)?(\.html?)?$/i;
const CHAPTER_SUFFIX = /[-_](chap(ter)?|chuong|ch|ep(isode)?|tap|vol(ume)?)[-_.]?\d+([-_.]\d+)?(\.html?)?$/i;

/**
 * Suy ra khoá bộ truyện từ URL chương: bỏ phần chỉ số chương để mọi chương của cùng bộ dùng chung bộ nhớ.
 *   https://site.com/truyen/solo-leveling/chap-45.html → site.com/truyen/solo-leveling
 *   https://site.com/solo-leveling-chapter-45/         → site.com/solo-leveling
 */
export function seriesKeyFromUrl(url) {
  let u;
  try { u = new URL(url); } catch (_) { return 'unknown'; }
  const host = u.hostname.replace(/^www\./, '');
  const out = [];
  for (let seg of u.pathname.split('/').filter(Boolean)) {
    seg = decodeURIComponent(seg);
    if (CHAPTER_SEG.test(seg)) break;
    const stripped = seg.replace(CHAPTER_SUFFIX, '');
    if (stripped !== seg) { if (stripped) out.push(stripped); break; }
    out.push(seg.replace(/\.html?$/i, ''));
    if (out.length >= 3) break;
  }
  return [host, ...out].join('/');
}

export function emptyMemory(key) {
  return { key, title: '', ocrLangs: null, style: '', glossary: [], notes: [], history: [], updatedAt: 0 };
}

const norm = (s) => String(s || '').trim().toLowerCase();

/** Thêm/cập nhật thuật ngữ. Mục do người dùng/agent chính đặt (auto=false) không bị mục tự học ghi đè. */
export function upsertGlossary(mem, entries, { auto = false } = {}) {
  const added = [];
  for (let e of entries || []) {
    const source = String(e.source || '').trim();
    let target = String(e.target || '').trim();
    // "Jinwoo (character)" → bản dịch "Jinwoo", ghi chú "character"
    const paren = target.match(/^(.+?)\s*[(（]([^)）]{1,30})[)）]$/);
    if (paren) { target = paren[1].trim(); e = { ...e, note: e.note || paren[2] }; }
    if (!source || !target || source.length > 60 || target.length > 80) continue;
    const i = mem.glossary.findIndex((g) => norm(g.source) === norm(source));
    // Mục tự học bao trùm / nằm trong một mục đã có ("The Hunters Association" ⊃ "Hunters Association") → thừa
    if (auto && i < 0 && mem.glossary.some((g) => norm(source).includes(norm(g.source)) || norm(g.source).includes(norm(source)))) continue;
    if (i >= 0) {
      const cur = mem.glossary[i];
      if (auto && !cur.auto) continue; // giữ lựa chọn có chủ đích
      if (cur.target === target && (cur.note || '') === (e.note || cur.note || '')) continue;
      mem.glossary[i] = { ...cur, target, note: e.note || cur.note || '', auto: auto && cur.auto };
    } else {
      mem.glossary.push({ source, target, note: e.note || '', auto });
    }
    added.push({ source, target });
  }
  if (mem.glossary.length > MAX_GLOSSARY) mem.glossary = mem.glossary.slice(-MAX_GLOSSARY);
  return added;
}

export function removeGlossary(mem, sources) {
  const set = new Set((sources || []).map(norm));
  const before = mem.glossary.length;
  mem.glossary = mem.glossary.filter((g) => !set.has(norm(g.source)));
  return before - mem.glossary.length;
}

/** Các thuật ngữ có xuất hiện trong đoạn văn (để đưa vào prompt cho gọn, thay vì cả bảng). */
export function relevantGlossary(mem, texts, max = 40) {
  const hay = norm((texts || []).join('\n'));
  const hits = mem.glossary.filter((g) => hay.includes(norm(g.source)));
  return hits.slice(0, max);
}

export function addHistory(mem, entry) {
  mem.history = mem.history.filter((h) => h.url !== entry.url);
  mem.history.push(entry);
  if (mem.history.length > MAX_HISTORY) mem.history = mem.history.slice(-MAX_HISTORY);
}

/** Tóm tắt bộ nhớ để đưa vào system prompt của agent điều phối. */
export function summarizeMemory(mem, maxTerms = 30) {
  const last = mem.history[mem.history.length - 1];
  return {
    series_key: mem.key,
    known_ocr_langs: mem.ocrLangs,
    style: mem.style || null,
    glossary_size: mem.glossary.length,
    glossary: mem.glossary.slice(-maxTerms).map((g) => `${g.source} → ${g.target}${g.note ? ' (' + g.note + ')' : ''}`),
    notes: mem.notes.slice(-10),
    chapters_done: mem.history.length,
    last_chapter: last ? { url: last.url, images: last.images, date: new Date(last.at).toISOString().slice(0, 10) } : null,
  };
}

/** Kho lưu trữ. area: chrome.storage.local hoặc đối tượng có get/set tương tự (khi test). */
export function createMemoryStore(area = globalThis.chrome && globalThis.chrome.storage && globalThis.chrome.storage.local) {
  async function readAll() {
    const r = await area.get(STORE_KEY);
    return (r && r[STORE_KEY]) || { series: {} };
  }
  return {
    async load(key) {
      const all = await readAll();
      return { ...emptyMemory(key), ...(all.series[key] || {}), key };
    },
    async save(mem) {
      const all = await readAll();
      mem.updatedAt = Date.now();
      all.series[mem.key] = mem;
      await area.set({ [STORE_KEY]: all });
    },
    async remove(key) {
      const all = await readAll();
      delete all.series[key];
      await area.set({ [STORE_KEY]: all });
    },
    async list() {
      const all = await readAll();
      return Object.values(all.series).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    // Ngôn ngữ OCR đã kiểm chứng theo TRANG WEB (dùng cho bộ truyện mới trên cùng web, khỏi dò lại).
    async getSiteOcr(host) {
      const all = await readAll();
      return (all.sites && all.sites[host]) || null;
    },
    async setSiteOcr(host, langs) {
      const all = await readAll();
      all.sites = all.sites || {};
      if (langs) all.sites[host] = { langs, at: Date.now() };
      else delete all.sites[host];
      await area.set({ [STORE_KEY]: all });
    },
  };
}
