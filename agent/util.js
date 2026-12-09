// Tiện ích dùng chung cho các module agent (không phụ thuộc chrome.* để test được bằng Node).

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const errMsg = (e) => String((e && e.message) || e || 'Lỗi không xác định');

export function truncate(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function abortError() {
  const e = new Error('Đã dừng theo yêu cầu');
  e.name = 'AbortError';
  return e;
}

export function throwIfAborted(signal) {
  if (signal && signal.aborted) throw abortError();
}

/**
 * Lấy object JSON từ câu trả lời của LLM. Chịu được: code fence ```json, chữ thừa trước/sau,
 * thẻ <think>…</think> của mô hình suy luận, dấu phẩy thừa cuối mảng/object.
 */
export function extractJson(text) {
  if (text && typeof text === 'object') return text;
  let s = String(text ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const tryParse = (t) => {
    try { return JSON.parse(t); } catch (_) { /* thử sửa */ }
    try { return JSON.parse(t.replace(/,\s*([}\]])/g, '$1')); } catch (_) { return undefined; }
  };
  let v = tryParse(s);
  if (v !== undefined) return v;
  // Tìm object/mảng cân bằng ngoặc đầu tiên
  for (const [open, close] of [['{', '}'], ['[', ']']]) {
    const start = s.indexOf(open);
    if (start < 0) continue;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === open) depth++;
      else if (c === close && --depth === 0) {
        v = tryParse(s.slice(start, i + 1));
        if (v !== undefined) return v;
        break;
      }
    }
  }
  return undefined;
}

/** Chạy fn trên items với tối đa `limit` việc song song, giữ thứ tự kết quả. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

/** Tỉ lệ chữ cái trên ký tự không trắng: thấp = nhiều ký hiệu rác (OCR đọc nhầm nét vẽ). */
export function letterRatio(text) {
  const nonSpace = String(text).replace(/\s/g, '');
  if (!nonSpace) return 0;
  return (nonSpace.match(/\p{L}/gu) || []).length / nonSpace.length;
}

/**
 * Đánh giá chất lượng một lượt OCR để agent quyết định: dịch tiếp, hay thử lại với ngôn ngữ OCR khác.
 * Ngôn ngữ OCR sai thường cho: không có khối nào (bị bộ lọc rác loại hết) hoặc độ tin cậy thấp.
 */
export function assessOcr(blocks) {
  if (!blocks || !blocks.length) return { verdict: 'empty', avg_conf: 0, noisy_blocks: 0 };
  let sum = 0, w = 0, noisy = 0;
  for (const b of blocks) {
    const len = Math.max(1, String(b.text).length);
    sum += (b.conf || 0) * len;
    w += len;
    if ((b.conf || 0) < 60 || letterRatio(b.text) < 0.6) noisy++;
  }
  const avg = Math.round(sum / w);
  const noisyRatio = noisy / blocks.length;
  const verdict = avg >= 72 && noisyRatio < 0.4 ? 'good' : avg >= 58 && noisyRatio < 0.7 ? 'fair' : 'poor';
  return { verdict, avg_conf: avg, noisy_blocks: noisy };
}
