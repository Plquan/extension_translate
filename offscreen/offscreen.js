/* global getPaddle, paddleGroup, detectRegions */
// Offscreen document: đọc chữ trong ảnh truyện (OCR) bằng mô hình chạy trên máy, vẽ bản dịch, xoá chữ gốc.
//
// Quy trình OCR cho 1 ảnh:
//   1. Ảnh dài (webtoon) → cắt thành nhiều đoạn chồng lấn.
//   2. Mỗi đoạn: mô hình dò (detector.js) khoanh bong bóng thoại + vùng chữ.
//   3. PaddleOCR (paddle.js) tìm từng dòng trong mỗi vùng chữ rồi đọc.
//   4. Gộp kết quả theo bong bóng, bỏ trùng, lọc rác.

let queue = Promise.resolve();
let inpaintQueue = Promise.resolve();

const CJK_RE = /[぀-ヿ㐀-䶿一-鿿가-힯ｦ-ﾟ]/;
const CJK_RE_G = /[぀-ヿ㐀-䶿一-鿿가-힯ｦ-ﾟ]/g;

// Ảnh vừa đọc gần nhất: bước xoá chữ (inpaint) ngay sau OCR dùng lại, khỏi giải mã ảnh lần nữa.
let lastImage = { url: null, img: null };

async function loadImage(dataUrl) {
  if (lastImage.url === dataUrl) return lastImage.img;
  const img = await decodeImage(dataUrl);
  lastImage = { url: dataUrl, img };
  return img;
}

function decodeImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không đọc được ảnh (định dạng không hỗ trợ?)'));
    img.src = dataUrl;
  });
}

// ───────────────────────── Xử lý chữ ─────────────────────────

function joinLines(lines) {
  let out = '';
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (!out) { out = t; continue; }
    if (/[-‐]$/.test(out) && /^\p{Ll}/u.test(t)) {
      out = out.replace(/[-‐]$/, '') + t; // nối từ bị ngắt dòng bằng gạch nối
    } else if (CJK_RE.test(out.slice(-1)) || CJK_RE.test(t[0])) {
      out += t;
    } else {
      out += ' ' + t;
    }
  }
  return out;
}

// Bỏ khoảng trắng chèn giữa các ký tự CJK
function cleanCjkSpaces(s) {
  return s.replace(/([　-鿿가-힯＀-￯])\s+(?=[　-鿿가-힯＀-￯])/g, '$1');
}

function textStats(text) {
  const nonSpace = text.replace(/\s/g, '');
  const letters = (text.match(/\p{L}/gu) || []).length;
  const cjk = (text.match(CJK_RE_G) || []).length;
  const words = text.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  const longest = Math.max(0, ...words.map((w) => (w.match(/\p{L}/gu) || []).length));
  return { letters, cjk, ratio: nonSpace.length ? letters / nonSpace.length : 0, words: words.length, longest };
}

// ───────────────────────── Hình học ─────────────────────────

function unionBox(boxes) {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

function area(b) {
  return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
}

function interArea(a, b) {
  return area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
}

// map: tọa độ trong canvas OCR → tọa độ ảnh gốc
const mapBox = (b, m) => ({ x0: b.x0 * m.k + m.ox, y0: b.y0 * m.k + m.oy, x1: b.x1 * m.k + m.ox, y1: b.y1 * m.k + m.oy });

function blockFromLines(lines) {
  const w = lines.reduce((s, l) => s + l.confWeight, 0);
  return {
    text: joinLines(lines.map((l) => l.text)),
    bbox: unionBox(lines.map((l) => l.bbox)),
    lines: lines.map((l) => ({ text: l.text, bbox: l.bbox })),
    conf: Math.round(w ? lines.reduce((s, l) => s + l.confSum, 0) / w : 0),
  };
}

// Gộp kết quả nhiều lượt OCR: vùng trùng nhau thì giữ bản tốt hơn
function mergeBlocks(a, b) {
  const out = a.slice();
  for (const nb of b) {
    let dup = -1;
    for (let i = 0; i < out.length; i++) {
      const ob = out[i].bbox;
      if (interArea(ob, nb.bbox) > 0.4 * Math.min(area(ob), area(nb.bbox))) { dup = i; break; }
    }
    if (dup < 0) out.push(nb);
    else {
      const score = (x) => x.conf * Math.sqrt(x.text.length) * (x.bubble ? 1.3 : 1);
      if (score(nb) > score(out[dup]) * 1.05) out[dup] = nb;
    }
  }
  return out;
}

/** Kết quả OCR trông như câu thật (dùng cho vùng mô hình KHÔNG xác nhận là chữ). */
function looksLikeSentence(b) {
  const s = textStats(b.text);
  if (s.cjk >= 2) return b.conf >= 65 && s.ratio >= 0.6;
  return b.conf >= 65 && s.ratio >= 0.7 && s.letters >= 4 && s.longest >= 3;
}

/** Bong bóng nhỏ nhất chứa phần lớn vùng chữ. */
function parentBubble(t, bubbles) {
  let best = null;
  for (const b of bubbles) {
    if (interArea(b, t) < 0.6 * area(t)) continue;
    if (!best || area(b) < area(best)) best = b;
  }
  return best;
}

// Chữ do mô hình xác nhận là chữ → nới ngưỡng so với OCR mò cả trang, nhưng vẫn loại kết quả rác.
function acceptDetected(b, inBubble, detScore = 0) {
  const s = textStats(b.text);
  if (s.letters === 0) return false;
  if (s.cjk >= 1) return b.conf >= (inBubble ? 45 : 60) && s.ratio >= 0.5;
  if (s.letters < 4 && b.conf < 75) return false;
  if (inBubble) return b.conf >= 45 && s.ratio >= 0.45;
  // Chữ ngoài bong bóng mô hình rất chắc là chữ (thường là chữ có viền đè lên tranh — đọc
  // sót vài từ nên độ tin cậy trung bình thấp): nhận nếu đa số là chữ cái và có từ thật.
  if (detScore >= 0.75 && b.conf >= 45 && s.ratio >= 0.75 && s.letters >= 6 && s.longest >= 3) return true;
  return b.conf >= 60 && s.ratio >= 0.6 && s.letters >= 2;
}

/** Gom các dòng đọc được của 1 vùng chữ vào nhóm theo bong bóng (hoặc chính vùng chữ, nếu ngoài bong bóng). */
function addRegionLines(groups, parent, t, tz, lines) {
  const key = parent || t;
  if (!groups.has(key)) groups.set(key, { parent, lines: [], regions: [], score: 0, synthetic: true });
  const grp = groups.get(key);
  if (!t.synthetic) grp.synthetic = false;
  // Vùng chữ chồng nhau trong cùng bong bóng → bỏ dòng đã đọc ở vùng trước (chỉ so với dòng cũ:
  // các dòng chữ nghiêng sát nhau trong cùng 1 lượt đọc có khung chồng lên nhau nhưng không trùng)
  const prev = grp.lines;
  grp.lines = prev.concat(lines.filter((nl) => !prev.some((ol) => interArea(ol.bbox, nl.bbox) > 0.5 * Math.min(area(ol.bbox), area(nl.bbox)))));
  grp.regions.push(tz);
  grp.score = Math.max(grp.score, t.score);
}

/**
 * Đọc chữ trong từng vùng chữ mô hình tìm được (PaddleOCR đọc riêng từng dòng).
 * Các vùng chữ cùng 1 bong bóng gộp thành 1 khối; khối gắn với khung bong bóng để vẽ bản dịch vừa lòng bong bóng.
 */
async function ocrDetected(canvas, regions, o) {
  const bubbles = regions.filter((r) => r.cls === 0);
  const texts = regions.filter((r) => r.cls !== 0);
  // Bong bóng mà mô hình không khoanh được vùng chữ nào bên trong (hay gặp: chữ nghiêng / cách điệu trên
  // băng rôn, khung chú thích) → vẫn đọc thử lòng bong bóng; kết quả phải giống câu thật mới nhận.
  for (const b of bubbles) {
    if (texts.some((t) => interArea(t, b) > 0.3 * area(t))) continue;
    const mx = (b.x1 - b.x0) * 0.06, my = (b.y1 - b.y0) * 0.08;
    texts.push({ cls: 1, score: b.score, x0: b.x0 + mx, y0: b.y0 + my, x1: b.x1 - mx, y1: b.y1 - my, synthetic: true });
  }
  texts.sort((p, q) => (p.y0 - q.y0) || (p.x0 - q.x0));
  const groups = new Map(); // bong bóng (hoặc chính vùng chữ, nếu ngoài bong bóng) → các dòng
  for (const t of texts) {
    const parent = parentBubble(t, bubbles);
    const h = t.y1 - t.y0, w = t.x1 - t.x0;
    const pad = Math.max(4, Math.round(Math.min(w, h) * 0.08));
    let box = { x0: t.x0 - pad, y0: t.y0 - pad, x1: t.x1 + pad, y1: t.y1 + pad };
    // Không cắt lấn ra viền bong bóng (viền đen bị đọc thành "|", "(", "I"…)
    if (parent) box = { x0: Math.max(box.x0, parent.x0 + 3), y0: Math.max(box.y0, parent.y0 + 3), x1: Math.min(box.x1, parent.x1 - 3), y1: Math.min(box.y1, parent.y1 - 3) };
    box = { x0: Math.max(0, Math.floor(box.x0)), y0: Math.max(0, Math.floor(box.y0)), x1: Math.min(canvas.width, Math.ceil(box.x1)), y1: Math.min(canvas.height, Math.ceil(box.y1)) };
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    if (bw < 6 || bh < 6) { o.tick(); continue; }
    // Vùng chữ mô hình đã khoanh (toạ độ ảnh gốc)
    const tz = { x0: t.x0 / o.base, y0: t.y0 / o.base + o.tileY, x1: t.x1 / o.base, y1: t.y1 / o.base + o.tileY };

    let lines = null;
    try {
      lines = await o.paddle.readRegion(canvas, box, (b) => mapBox(b, { k: 1 / o.base, ox: 0, oy: o.tileY }), tz);
    } catch (e) {
      console.warn('[PaddleOCR] Lỗi đọc vùng chữ, bỏ qua vùng này:', e);
    }
    o.tick();
    if (!lines || !lines.length) continue;
    addRegionLines(groups, parent, t, tz, lines);
  }
  const out = [];
  for (const { parent, lines, regions: zones, score, synthetic } of groups.values()) {
    const blk = blockFromLines(lines);
    if (!acceptDetected(blk, !!parent, score)) continue;
    if (synthetic && !looksLikeSentence(blk)) continue; // bong bóng không có vùng chữ: chỉ nhận câu rõ ràng
    blk.regions = zones; // vùng chữ mô hình khoanh (toạ độ ảnh gốc) → mặt nạ xoá chữ
    if (parent) blk.bubble = mapBox(parent, { k: 1 / o.base, ox: 0, oy: o.tileY });
    blk.detected = true;
    out.push(blk);
  }
  return out;
}

// ───────────────────────── OCR chính ─────────────────────────

function makeTiles(W, H) {
  if (H <= Math.max(2400, W * 2.2)) return [{ y: 0, h: H }];
  const tileH = Math.max(1600, Math.round(W * 2));
  const overlap = Math.max(400, Math.round(W * 0.5));
  const tiles = [];
  for (let y = 0; ; y += tileH - overlap) {
    const h = Math.min(tileH, H - y);
    tiles.push({ y, h });
    if (y + h >= H) break;
  }
  return tiles;
}

async function runOcr({ dataUrl, langs }, onProgress) {
  const img = await loadImage(dataUrl);
  const W = img.naturalWidth || img.width;
  const H = img.naturalHeight || img.height;
  if (!W || !H) throw new Error('Ảnh rỗng');

  if (!paddleGroup(langs)) {
    throw new Error(langs && langs.includes('vie')
      ? 'Chưa đọc được chữ tiếng Việt trong ảnh (mô hình đọc chữ không hỗ trợ dấu thanh). Hãy chọn ngôn ngữ khác ở ô "Từ".'
      : 'Chưa hỗ trợ đọc chữ trong ảnh với lựa chọn ngôn ngữ "' + (langs || []).join('+') + '". Hãy chọn một ngôn ngữ ở ô "Từ".');
  }
  onProgress({ status: 'Đang nạp mô hình đọc chữ…', progress: 0 });
  const paddleReader = await getPaddle(langs, onProgress); // lỗi → ném ra, báo người dùng
  // Ảnh rộng quá thì thu nhỏ (giữ tốc độ); ảnh hẹp giữ nguyên.
  const base = W > 2000 ? 2000 / W : 1;
  const tiles = makeTiles(W, H);
  let bubbleBlocks = [];

  for (let ti = 0; ti < tiles.length; ti++) {
    const tile = tiles[ti];
    const tw = Math.round(W * base);
    const th = Math.round(tile.h * base);
    const canvas = new OffscreenCanvas(tw, th);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; // nền trắng cho ảnh trong suốt
    ctx.fillRect(0, 0, tw, th);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, tile.y, W, tile.h, 0, 0, tw, th);
    // Bỏ những gì chạm đường cắt giữa 2 đoạn (đoạn kế bên có bản đầy đủ)
    const cutTop = ti > 0 ? tile.y + 3 : -Infinity;
    const cutBottom = ti < tiles.length - 1 ? tile.y + tile.h - 3 : Infinity;
    const inTile = (box) => box.y0 > cutTop && box.y1 < cutBottom;

    // Mô hình phát hiện bong bóng + vùng chữ → chỉ đọc đúng các vùng chữ đó.
    onProgress({ status: 'Đang tìm bong bóng thoại…', progress: ti / tiles.length });
    const regions = await detectRegions(canvas, tw, th);
    if (!regions) throw new Error('Không nạp được mô hình dò chữ trong ảnh. Hãy tải lại extension.');
    const nText = regions.filter((r) => r.cls !== 0).length;
    if (!nText) continue;
    let step = 0;
    const found = await ocrDetected(canvas, regions, {
      base, tileY: tile.y, paddle: paddleReader,
      tick: () => onProgress({ status: 'Đang nhận dạng chữ…', progress: (ti + Math.min(1, ++step / nText)) / tiles.length }),
    });
    for (const blk of found) if (inTile(blk.bubble || blk.bbox)) bubbleBlocks = mergeBlocks(bubbleBlocks, [blk]);
  }

  // Thứ tự đọc: trên → dưới, trái → phải
  bubbleBlocks.sort((p, q) => (p.bbox.y0 - q.bbox.y0) || (p.bbox.x0 - q.bbox.x0));
  return { width: W, height: H, blocks: bubbleBlocks };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;

  if (msg.type === 'ping') {
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'ocr') {
    const tabId = sender.tab && sender.tab.id;
    const frameId = sender.frameId;
    let lastSent = 0;
    const onProgress = (p) => {
      if (tabId == null) return;
      const now = Date.now();
      if (now - lastSent < 250 && p.progress < 1) return;
      lastSent = now;
      chrome.runtime.sendMessage({ type: 'relayProgress', tabId, frameId, jobId: msg.jobId, ...p }).catch(() => {});
    };
    const job = queue.then(() => runOcr(msg, onProgress));
    queue = job.catch(() => {});
    job
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }

  if (msg.type === 'render') {
    renderInWorker(msg)
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true;
  }
  return false;
});

// ───────────────────────── Vẽ bản dịch (Web Worker riêng) ─────────────────────────
// Content script gửi ảnh + kết quả OCR + bản dịch; worker xoá chữ gốc, viết chữ dịch, trả về ảnh PNG.
// Chạy trong worker để không làm khựng trang truyện, cũng không chiếm luồng chính của offscreen
// (popup/side panel dùng chung luồng đó).

let renderWorker = null;
let renderSeq = 0;
const renderJobs = new Map(); // id → { msg, resolve, reject }

function getRenderWorker() {
  if (renderWorker) return renderWorker;
  renderWorker = new Worker('render-worker.js');
  renderWorker.onmessage = (e) => {
    const m = e.data;
    const job = renderJobs.get(m.id);
    if (!job) return;
    if (m.type === 'inpaint') {
      inpaintCached(job.msg, m.regions).then(
        (patches) => renderWorker && renderWorker.postMessage({ type: 'inpaintResult', id: m.id, patches }),
        (err) => renderWorker && renderWorker.postMessage({ type: 'inpaintResult', id: m.id, error: String((err && err.message) || err) }),
      );
    } else if (m.type === 'done') {
      renderJobs.delete(m.id);
      if (m.error) job.reject(new Error(m.error)); else job.resolve({ dataUrl: m.dataUrl, report: m.report });
    }
  };
  renderWorker.onerror = (e) => {
    // Worker hỏng (lỗi nạp script…) → báo lỗi mọi việc đang chờ, lần sau tạo worker mới
    const err = new Error('Bộ vẽ bản dịch lỗi: ' + (e.message || 'không rõ'));
    for (const job of renderJobs.values()) job.reject(err);
    renderJobs.clear();
    renderWorker = null;
  };
  return renderWorker;
}

function renderInWorker(msg) {
  return new Promise((resolve, reject) => {
    const id = ++renderSeq;
    renderJobs.set(id, { msg, resolve, reject });
    getRenderWorker().postMessage({
      type: 'render', id, dataUrl: msg.dataUrl, ocr: msg.ocr, translations: msg.translations || [],
      targetLang: msg.targetLang, fontOverride: msg.fontOverride || 0,
    });
  });
}

// Kết quả inpaint theo (ảnh, tập vùng chữ): Agent vẽ lại bản dịch nhiều lần trên cùng ảnh không phải chạy mô hình lại.
const INPAINT_CACHE_MAX = 40;
const inpaintCache = new Map(); // key → Promise<patches | null>

function inpaintCached(msg, regions) {
  const key = msg.cacheKey ? msg.cacheKey + '|' + JSON.stringify(regions) : null;
  if (key && inpaintCache.has(key)) {
    const hit = inpaintCache.get(key);
    inpaintCache.delete(key); // đưa lên cuối (mới dùng gần nhất)
    inpaintCache.set(key, hit);
    return hit;
  }
  // Hàng đợi riêng: không phải chờ OCR các ảnh khác (dịch cả trang) mới được vẽ kết quả ảnh này.
  const job = inpaintQueue.then(async () => inpaintRegions(await loadImage(msg.dataUrl), regions || []));
  inpaintQueue = job.catch(() => {});
  if (key) {
    inpaintCache.set(key, job);
    job.catch(() => inpaintCache.delete(key));
    while (inpaintCache.size > INPAINT_CACHE_MAX) inpaintCache.delete(inpaintCache.keys().next().value);
  }
  return job;
}

