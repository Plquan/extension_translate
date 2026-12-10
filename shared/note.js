// Ghi chú dịch của người dùng (theo từng truyện) → thứ mà bộ dịch hiểu được:
//   "TAPPEI NAGATSUKI -> Quân"  → thay thẳng vào chữ gốc trước khi dịch (mọi bộ dịch, kể cả Google)
//   "xưng ta - ngươi", "he -> hắn" → chỉ dẫn tiếng Anh cho mô hình AI (TranslateGemma bỏ qua câu tiếng Việt tự do)
//   dòng khác → đưa nguyên cho mô hình AI

const PRONOUNS = {
  i: '"I", "me", "my"', me: '"I", "me", "my"', you: '"you", "your"', he: '"he", "him", "his"', him: '"he", "him", "his"',
  she: '"she", "her"', her: '"she", "her"', we: '"we", "us", "our"', they: '"they", "them", "their"',
};
const ARROW = /^(.+?)\s*(?:->|=>|→|=)\s*(.+)$/;
const XUNG = /xưng(?:\s+hô)?\s*:?\s+["“']?(\p{L}+)["”']?\s*(?:[-–—,/]|và|gọi(?:\s+(?:người đối diện|đối phương))?(?:\s+là)?)\s*["“']?(\p{L}+)/iu;

const unquote = (s) => s.trim().replace(/^["“']+|["”']+$/g, '').trim();
const pronounRule = (en, target) => `Translate ${PRONOUNS[en]} as "${target}".`;

export function parseNote(note) {
  const terms = [];
  const rules = [];
  for (const raw of String(note || '').normalize('NFC').split(/[\n;]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const arrow = line.match(ARROW);
    const xung = !arrow && line.match(XUNG);
    if (arrow) {
      const source = unquote(arrow[1]);
      const target = unquote(arrow[2].replace(/\s+(khi dịch|nhé|nha)\s*$/i, ''));
      if (!source || !target || source.length > 60 || target.length > 60) continue;
      if (PRONOUNS[source.toLowerCase()]) rules.push(pronounRule(source.toLowerCase(), target));
      else terms.push({ source, target });
    } else if (xung) {
      rules.push(pronounRule('i', xung[1]), pronounRule('you', xung[2]));
    } else {
      rules.push(line);
    }
  }
  return { terms, rules };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
// Chữ viết có ranh giới từ rõ ràng; chữ Hán/Kana/Hangul viết liền hoặc dính trợ từ nên không kiểm tra
const BOUNDED = /[\p{Script=Latin}\p{Script=Cyrillic}\p{N}]/u;

/** Thay tên riêng trong chữ gốc bằng tên người dùng muốn. Mục đứng trước thắng nếu trùng. */
export function applyTerms(text, terms) {
  if (!terms || !terms.length) return text;
  const map = new Map();
  for (const t of terms) if (!map.has(t.source.toLowerCase())) map.set(t.source.toLowerCase(), t.target);
  const alts = [...map.keys()].sort((a, b) => b.length - a.length).map((s) =>
    (BOUNDED.test(s[0]) ? '(?<![\\p{L}\\p{N}])' : '') + escapeRe(s) + (BOUNDED.test(s[s.length - 1]) ? '(?![\\p{L}\\p{N}])' : ''));
  return text.replace(new RegExp(alts.join('|'), 'giu'), (m) => map.get(m.toLowerCase()) ?? m);
}

// ─── Lưu ghi chú theo bộ truyện ───
// Khoá lưu trữ giữ tên cũ 'agentMemory' để ghi chú đã gõ từ bản trước không bị mất.
const STORE_KEY = 'agentMemory';

// Đoạn đường dẫn chỉ số chương: chap-12, chapter_5, chuong-3, ep12, tap-7, c120, 123…
const CHAPTER_SEG = /^(chap(ter)?|chuong|ch|ep(isode)?|tap|vol(ume)?|c|so|part)?[-_.]?\d+([-_.]\d+)?(\.html?)?$/i;
const CHAPTER_SUFFIX = /[-_](chap(ter)?|chuong|ch|ep(isode)?|tap|vol(ume)?)[-_.]?\d+([-_.]\d+)?(\.html?)?$/i;

/**
 * Khoá bộ truyện từ URL chương: bỏ phần chỉ số chương để mọi chương cùng bộ dùng chung ghi chú.
 *   https://site.com/truyen/solo-leveling/chap-45.html → site.com/truyen/solo-leveling
 *   https://site.com/solo-leveling-chapter-45/         → site.com/solo-leveling
 */
export function seriesKeyFromUrl(url) {
  let u;
  try { u = new URL(url); } catch (_) { return 'unknown'; }
  const host = u.hostname.replace(/^www\./, '');
  const out = [];
  const segs = u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    // Số ngay sau "fiction/", "series/"… mà phía sau còn tên truyện là mã truyện, không phải số chương
    const storyId = /^\d+$/.test(seg) && /^(fiction|series|novels?|books?|story|title)$/i.test(segs[i - 1] || '') &&
      segs[i + 1] && !CHAPTER_SEG.test(segs[i + 1]);
    if (CHAPTER_SEG.test(seg) && !storyId) break;
    const stripped = seg.replace(CHAPTER_SUFFIX, '');
    if (stripped !== seg) { if (stripped) out.push(stripped); break; }
    out.push(seg.replace(/\.html?$/i, ''));
    if (out.length >= 3) break;
  }
  return [host, ...out].join('/');
}

async function readAll(area) {
  const r = await area.get(STORE_KEY);
  return (r && r[STORE_KEY]) || { series: {} };
}

export async function loadNote(key, area = chrome.storage.local) {
  const all = await readAll(area);
  return (all.series[key] && all.series[key].style) || '';
}

export async function saveNote(key, note, area = chrome.storage.local) {
  const all = await readAll(area);
  all.series[key] = { ...all.series[key], style: note };
  await area.set({ [STORE_KEY]: all });
}
