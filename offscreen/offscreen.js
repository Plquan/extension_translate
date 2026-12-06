/* global Tesseract */
// Offscreen document: chạy Tesseract.js (cần Web Worker + WASM, không chạy được trong service worker).
//
// Quy trình OCR cho 1 ảnh:
//   1. Ảnh dài (webtoon) → cắt thành nhiều đoạn chồng lấn.
//   2. Mỗi đoạn: tìm bong bóng thoại (vùng trắng khép kín có chữ bên trong) → cắt riêng từng
//      bong bóng, chỉ giữ nét chữ trên nền trắng sạch → OCR (chính xác hơn nhiều so với OCR cả trang).
//   3. OCR phần còn lại của ảnh để bắt chữ ngoài bong bóng (lọc rất chặt nếu là truyện tranh).
//   4. Gộp kết quả, bỏ trùng.

let worker = null;
let workerKey = '';
let currentPsm = '';
let currentLogger = null;
let queue = Promise.resolve();

const CJK_RE = /[぀-ヿ㐀-䶿一-鿿가-힯ｦ-ﾟ]/;
const CJK_RE_G = /[぀-ヿ㐀-䶿一-鿿가-힯ｦ-ﾟ]/g;

async function getWorker(langs) {
  const key = langs.join('+');
  if (worker && workerKey === key) return worker;
  if (worker) {
    try { await worker.terminate(); } catch (_) { /* ignore */ }
    worker = null;
  }
  try {
    worker = await Tesseract.createWorker(langs, 1 /* OEM.LSTM_ONLY */, {
      workerPath: chrome.runtime.getURL('lib/worker.min.js'),
      corePath: chrome.runtime.getURL('lib/tesseract-core'),
      workerBlobURL: false,
      logger: (m) => currentLogger && currentLogger(m),
    });
    currentPsm = '';
  } catch (e) {
    worker = null;
    workerKey = '';
    throw new Error('Không tải được dữ liệu OCR (' + key + '). Kiểm tra kết nối mạng ở lần dùng đầu tiên. ' + (e && e.message ? e.message : e));
  }
  workerKey = key;
  return worker;
}

async function recognize(wk, canvas, psm) {
  // Không dùng canvas.convertToBlob(): trong offscreen document (trang ẩn) Chrome làm nó chậm ~1s/lần.
  // Tự mã hoá ảnh dạng PPM/PGM (Leptonica đọc được) → gần như tức thì.
  // Giữ ảnh màu để Tesseract tự chuyển xám theo cách của nó (cho kết quả tốt hơn trên nền màu).
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { width: w, height: h } = canvas;
  const d = ctx.getImageData(0, 0, w, h).data;
  const header = new TextEncoder().encode(`P6\n${w} ${h}\n255\n`);
  const ppm = new Uint8Array(header.length + w * h * 3);
  ppm.set(header, 0);
  for (let i = 0, j = header.length; i < d.length; i += 4, j += 3) {
    ppm[j] = d[i]; ppm[j + 1] = d[i + 1]; ppm[j + 2] = d[i + 2];
  }
  return recognizeBytes(wk, ppm, psm);
}

async function recognizeBytes(wk, bytes, psm) {
  if (currentPsm !== psm) {
    await wk.setParameters({ tessedit_pageseg_mode: psm });
    currentPsm = psm;
  }
  const { data } = await wk.recognize(bytes, {}, { blocks: true, text: false });
  return data.blocks || [];
}

function recognizeGray(wk, gray, w, h, psm) {
  return recognizeBytes(wk, encodePgm(gray, w, h), psm);
}

function encodePgm(gray, w, h) {
  const header = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`);
  const out = new Uint8Array(header.length + gray.length);
  out.set(header, 0);
  out.set(gray, header.length);
  return out;
}

function loadImage(dataUrl) {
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

// Bỏ khoảng trắng Tesseract chèn giữa các ký tự CJK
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

// Lọc kết quả OCR rác. strict = ảnh truyện tranh (nét vẽ dễ bị nhận nhầm thành chữ).
function acceptBlock(b, kind, strict) {
  const s = textStats(b.text);
  if (s.letters === 0) return false;
  if (s.cjk >= 1) {
    return b.conf >= (kind === 'bubble' ? 50 : strict ? 75 : 55) && s.ratio >= 0.5;
  }
  if (kind === 'bubble') return b.conf >= 55 && s.letters >= 2 && s.ratio >= 0.5;
  if (!strict) return b.conf >= 50 && s.letters >= 2 && (b.bbox.y1 - b.bbox.y0) >= 6;
  // Chữ ngoài bong bóng trong truyện tranh: chỉ giữ khi rất chắc chắn
  // (khối nhiều dòng xếp ngay ngắn thì ít khả năng là nét vẽ → nới ngưỡng một chút)
  const minConf = b.lines.length >= 2 ? 72 : 82;
  return b.conf >= minConf && s.ratio >= 0.75 && s.longest >= 3 && s.letters >= 4 &&
    /[aeiouyàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹ]/i.test(b.text);
}

// ───────────────────────── Hình học ─────────────────────────

const isVertical = (b) => (b.y1 - b.y0) > (b.x1 - b.x0) * 1.5;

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

/** Các dòng chữ trong kết quả Tesseract (kèm chỉ số đoạn), tọa độ đã quy về ảnh gốc. */
function linesFromRaw(rawBlocks, m) {
  const out = [];
  let paraIdx = 0;
  for (const block of rawBlocks || []) {
    for (const para of block.paragraphs || []) {
      paraIdx++;
      for (const line of para.lines || []) {
        // Bỏ "từ" toàn ký hiệu rác (~ = | © …) — thường là nét vẽ bị nhận nhầm — và tính lại
        // khung dòng chỉ từ các từ thật (khung không bị phình bởi rác).
        const words = (line.words || [])
          .map((w) => {
            const t = (w.text || '').trim();
            return { ...w, text: t === '|' ? 'I' : t.replace(/^[_~=|\/<>«»^*]+|[_~=|\/<>«»^*]+$/g, '') };
          })
          .filter((w) => w.text && (/[\p{L}\p{N}]/u.test(w.text) || /^[.!?…,]+$/.test(w.text)));
        if (!words.length) continue;
        const text = cleanCjkSpaces(words.map((w) => w.text).join(' '));
        let confSum = 0;
        let confWeight = 0;
        for (const w of words) {
          confSum += (w.confidence ?? 0) * w.text.length;
          confWeight += w.text.length;
        }
        const bbox = mapBox(unionBox(words.map((w) => w.bbox)), m);
        out.push({ text, bbox, confSum, confWeight, conf: confWeight ? confSum / confWeight : 0, para: paraIdx });
      }
    }
  }
  return out;
}

function blockFromLines(lines) {
  const w = lines.reduce((s, l) => s + l.confWeight, 0);
  return {
    text: joinLines(lines.map((l) => l.text)),
    bbox: unionBox(lines.map((l) => l.bbox)),
    lines: lines.map((l) => ({ text: l.text, bbox: l.bbox })),
    conf: Math.round(w ? lines.reduce((s, l) => s + l.confSum, 0) / w : 0),
  };
}

/** Tất cả chữ trong 1 bong bóng thành 1 khối. */
function bubbleBlock(rawBlocks, m) {
  const lines = linesFromRaw(rawBlocks, m);
  return lines.length ? [blockFromLines(lines)] : [];
}

// Gộp dòng từ nhiều biến thể ảnh: dòng trùng vị trí thì giữ bản tốt hơn
function mergeLines(a, b) {
  const out = a.slice();
  for (const nl of b) {
    const i = out.findIndex((ol) => interArea(ol.bbox, nl.bbox) > 0.5 * Math.min(area(ol.bbox), area(nl.bbox)));
    if (i < 0) out.push(nl);
    else if (nl.conf * Math.sqrt(nl.text.length) > out[i].conf * Math.sqrt(out[i].text.length)) out[i] = nl;
  }
  return out;
}

// Gom các dòng gần nhau thành khối (PSM 11 trả về từng dòng rời rạc)
function clusterLines(lines, maxRatio = 2.6) {
  const n = lines.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const near = (a, b) => {
    if (isVertical(a) && isVertical(b)) {
      // Cột chữ dọc (manga tiếng Nhật): các cột kề nhau, chồng lấn theo chiều dọc
      const size = Math.max(a.x1 - a.x0, b.x1 - b.x0);
      const gap = Math.max(b.x0 - a.x1, a.x0 - b.x1);
      const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      return gap <= size * 0.9 && overlapY >= Math.min(a.y1 - a.y0, b.y1 - b.y0) * 0.3;
    }
    const ha = a.y1 - a.y0, hb = b.y1 - b.y0, h = Math.min(ha, hb);
    if (Math.max(ha, hb) / Math.max(1, h) > maxRatio) return false; // truyện: chữ nghiêng làm khung cao hơn thực tế
    const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    if (overlapY > h * 0.5) return -overlapX < h * 1.2; // cùng hàng, cách nhau ít
    return -overlapY < h * 0.9 && overlapX > Math.min(a.x1 - a.x0, b.x1 - b.x0) * 0.2; // dòng trên/dưới
  };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (near(lines[i].bbox, lines[j].bbox)) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  lines.forEach((l, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(l);
  });
  return [...groups.values()].map((g) =>
    g.sort((p, q) => {
      const sameRow = Math.min(p.bbox.y1, q.bbox.y1) - Math.max(p.bbox.y0, q.bbox.y0) > 0.5 * Math.min(p.bbox.y1 - p.bbox.y0, q.bbox.y1 - q.bbox.y0);
      return sameRow ? p.bbox.x0 - q.bbox.x0 : p.bbox.y0 - q.bbox.y0;
    })
  );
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

// ───────────────────────── Tìm bong bóng thoại ─────────────────────────

/**
 * Tìm các vùng trắng khép kín (không chạm mép ảnh) có "lỗ" bên trong = nét chữ.
 * Trả về [{ x0,y0,x1,y1, label }] và mảng nhãn để tách nét chữ.
 */
function detectBubbles(gray, W, H) {
  const N = W * H;
  const labels = new Int32Array(N); // 0 = chưa gán, -1 = không phải nền trắng
  for (let i = 0; i < N; i++) if (gray[i] < 200) labels[i] = -1;

  const comps = [];
  const stack = new Int32Array(N);
  let next = 1;
  for (let start = 0; start < N; start++) {
    if (labels[start] !== 0) continue;
    const id = next++;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = id;
    let areaC = 0, x0 = W, y0 = H, x1 = 0, y1 = 0, touches = false;
    while (sp) {
      const p = stack[--sp];
      const x = p % W, y = (p - x) / W;
      areaC++;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) touches = true;
      if (x > 0 && labels[p - 1] === 0) { labels[p - 1] = id; stack[sp++] = p - 1; }
      if (x < W - 1 && labels[p + 1] === 0) { labels[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && labels[p - W] === 0) { labels[p - W] = id; stack[sp++] = p - W; }
      if (y < H - 1 && labels[p + W] === 0) { labels[p + W] = id; stack[sp++] = p + W; }
    }
    comps.push({ id, area: areaC, x0, y0, x1: x1 + 1, y1: y1 + 1, touches });
  }

  const minArea = Math.max(500, N * 0.0012);
  const bubbles = [];
  for (const c of comps) {
    const bw = c.x1 - c.x0, bh = c.y1 - c.y0;
    if (c.touches || c.area < minArea || c.area > N * 0.25) continue;
    if (bw < 24 || bh < 16) continue;
    if (c.area / (bw * bh) < 0.35) continue;

    // Lỗ = điểm không thuộc vùng trắng, nằm trong bbox, không thông ra mép bbox
    const holes = findHoles(labels, W, c);
    const holeRatio = holes.count / c.area;
    if (holeRatio < 0.008 || holeRatio > 0.55) continue;
    // Nét chữ phải nằm gọn trong lòng bong bóng, không phủ kín cả vùng
    const hb = holes.bbox;
    if (!hb || (hb.x1 - hb.x0) * (hb.y1 - hb.y0) > bw * bh * 0.85) continue;
    bubbles.push({ ...c, holes });
  }
  return bubbles;
}

function findHoles(labels, W, c) {
  const bw = c.x1 - c.x0, bh = c.y1 - c.y0;
  const M = bw * bh;
  // 0 = chưa xét, 1 = thuộc bong bóng, 2 = bên ngoài, 3 = lỗ (nét chữ)
  const mask = new Uint8Array(M);
  for (let y = 0; y < bh; y++) {
    const row = (y + c.y0) * W + c.x0;
    for (let x = 0; x < bw; x++) if (labels[row + x] === c.id) mask[y * bw + x] = 1;
  }
  const stack = new Int32Array(M);
  let sp = 0;
  const seed = (i) => { if (mask[i] === 0) { mask[i] = 2; stack[sp++] = i; } };
  for (let x = 0; x < bw; x++) { seed(x); seed((bh - 1) * bw + x); }
  for (let y = 0; y < bh; y++) { seed(y * bw); seed(y * bw + bw - 1); }
  while (sp) {
    const p = stack[--sp];
    const x = p % bw;
    if (x > 0) seed(p - 1);
    if (x < bw - 1) seed(p + 1);
    if (p >= bw) seed(p - bw);
    if (p < M - bw) seed(p + bw);
  }
  let count = 0, hx0 = bw, hy0 = bh, hx1 = 0, hy1 = 0;
  for (let i = 0; i < M; i++) {
    if (mask[i] === 0) {
      mask[i] = 3;
      count++;
      const x = i % bw, y = (i - x) / bw;
      if (x < hx0) hx0 = x; if (x > hx1) hx1 = x;
      if (y < hy0) hy0 = y; if (y > hy1) hy1 = y;
    }
  }
  return { mask, count, bbox: count ? { x0: hx0, y0: hy0, x1: hx1 + 1, y1: hy1 + 1 } : null };
}

/** Tạo ảnh chỉ gồm nét chữ trong bong bóng trên nền trắng, phóng to để OCR. */
function makeBubbleCrop(gray, W, bub, scale) {
  const bw = bub.x1 - bub.x0, bh = bub.y1 - bub.y0;
  const PAD = 12;
  const src = new OffscreenCanvas(bw + PAD * 2, bh + PAD * 2);
  const sctx = src.getContext('2d');
  const id = sctx.createImageData(bw + PAD * 2, bh + PAD * 2);
  id.data.fill(255);
  const mask = bub.holes.mask;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      if (mask[y * bw + x] !== 3) continue;
      const g = gray[(y + bub.y0) * W + x + bub.x0];
      const o = ((y + PAD) * (bw + PAD * 2) + x + PAD) * 4;
      id.data[o] = id.data[o + 1] = id.data[o + 2] = g;
    }
  }
  sctx.putImageData(id, 0, 0);
  if (scale === 1) return { canvas: src, pad: PAD };
  const out = new OffscreenCanvas(Math.round(src.width * scale), Math.round(src.height * scale));
  const octx = out.getContext('2d');
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(src, 0, 0, out.width, out.height);
  return { canvas: out, pad: PAD };
}

// ───────────────────────── OCR chính ─────────────────────────

function toGray(imgData) {
  const d = imgData.data;
  const g = new Uint8Array(d.length / 4);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return g;
}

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

async function runOcr({ dataUrl, langs, debug }, onProgress) {
  const dbg = debug ? [] : null;
  const img = await loadImage(dataUrl);
  const W = img.naturalWidth || img.width;
  const H = img.naturalHeight || img.height;
  if (!W || !H) throw new Error('Ảnh rỗng');

  onProgress({ status: 'Đang tải bộ nhận dạng chữ…', progress: 0 });
  currentLogger = (m) => {
    if (/load|download|initializ/i.test(m.status || '')) {
      onProgress({ status: 'Đang tải dữ liệu OCR…', progress: m.progress });
    }
  };

  try {
    const wk = await getWorker(langs);
    const verticalLang = langs.includes('jpn_vert');
    // Ảnh rộng quá thì thu nhỏ (giữ tốc độ); ảnh hẹp giữ nguyên.
    const base = W > 2000 ? 2000 / W : 1;
    const tiles = makeTiles(W, H);
    let bubbleBlocks = [];
    let freeLines = []; // gộp ở cấp dòng từ mọi lượt OCR / mọi đoạn cắt, rồi mới gom thành cụm
    let mangaAny = false;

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
      const gray = toGray(ctx.getImageData(0, 0, tw, th));

      const bubbles = detectBubbles(gray, tw, th);
      const manga = bubbles.length >= 2;
      mangaAny = mangaAny || manga;
      const steps = bubbles.length + (manga ? 3 : 2);
      let step = 0;
      const tick = () => onProgress({
        status: 'Đang nhận dạng chữ…',
        progress: (ti + ++step / steps) / tiles.length,
      });

      // Bỏ những gì chạm đường cắt giữa 2 đoạn (đoạn kế bên có bản đầy đủ)
      const cutTop = ti > 0 ? tile.y + 3 : -Infinity;
      const cutBottom = ti < tiles.length - 1 ? tile.y + tile.h - 3 : Infinity;
      const inTile = (box) => box.y0 > cutTop && box.y1 < cutBottom;

      // 1) OCR từng bong bóng
      const cropScale = tw < 1300 ? 2 : 1.4;
      for (const bub of bubbles) {
        const { canvas: crop, pad } = makeBubbleCrop(gray, tw, bub, cropScale);
        const raw = await recognize(wk, crop, verticalLang ? '5' : '6');
        tick();
        const k = 1 / (cropScale * base);
        const m = { k, ox: (bub.x0 - pad) / base, oy: (bub.y0 - pad) / base + tile.y };
        const found = bubbleBlock(raw, m);
        if (dbg) dbg.push({ bub: [bub.x0, bub.y0, bub.x1, bub.y1], found: found.map((x) => [x.conf, x.text]) });
        for (const blk of found) {
          blk.bubble = mapBox(bub, { k: 1 / base, ox: 0, oy: tile.y });
          if (acceptBlock(blk, 'bubble', manga)) {
            bub.used = true;
            if (inTile(blk.bubble)) bubbleBlocks = mergeBlocks(bubbleBlocks, [blk]);
          }
        }
      }

      // 2) OCR bố cục tự động (PSM 3) phần còn lại: tốt cho ảnh thường.
      //    Che các bong bóng đã đọc được chữ để không đọc trùng.
      ctx.fillStyle = '#fff';
      for (const bub of bubbles) if (bub.used) ctx.fillRect(bub.x0, bub.y0, bub.x1 - bub.x0, bub.y1 - bub.y0);
      const passes = [1];
      if (!manga && Math.max(tw, th) < 1000) passes.push(Math.min(2.5, 1800 / Math.max(tw, th)));
      for (const ps of passes) {
        let c = canvas;
        if (ps !== 1) {
          c = new OffscreenCanvas(Math.round(tw * ps), Math.round(th * ps));
          const c2 = c.getContext('2d');
          c2.imageSmoothingQuality = 'high';
          c2.drawImage(canvas, 0, 0, c.width, c.height);
        }
        const raw = await recognize(wk, c, '3');
        tick();
        const m = { k: 1 / (ps * base), ox: 0, oy: tile.y };
        const minConf = manga ? 65 : 35;
        const found = linesFromRaw(raw, m).filter((l) => l.conf >= minConf && inTile(l.bbox));
        freeLines = mergeLines(freeLines, found);
      }

      // 3) Truyện tranh: chữ nằm trên nền tranh. OCR "chữ rải rác" (PSM 11) trên ảnh xám + ảnh
      //    nhị phân (chỉ giữ nét đen tuyền, loại tram/vân xám).
      //    Che toàn bộ vùng trắng khép kín (kể cả không có chữ) để bớt nét vẽ gây nhiễu.
      if (manga) {
        for (const bub of bubbles) ctx.fillRect(bub.x0, bub.y0, bub.x1 - bub.x0, bub.y1 - bub.y0);
        const k = tw < 1300 ? 2 : 1;
        const c = new OffscreenCanvas(tw * k, th * k);
        const c2 = c.getContext('2d', { willReadFrequently: true });
        c2.imageSmoothingQuality = 'high';
        c2.drawImage(canvas, 0, 0, c.width, c.height);
        const g = toGray(c2.getImageData(0, 0, c.width, c.height));
        const bin = g.map((v) => (v < 70 ? 0 : 255));
        const m = { k: 1 / (k * base), ox: 0, oy: tile.y };
        for (const variant of [g, bin]) {
          const raw = await recognizeGray(wk, variant, c.width, c.height, '11');
          tick();
          const found = linesFromRaw(raw, m).filter((l) => l.conf >= 65 && textStats(l.text).letters >= 2 && inTile(l.bbox));
          freeLines = mergeLines(freeLines, found);
        }
      }
    }

    // Dòng nằm trong bong bóng đã dịch → bỏ (tránh trùng)
    freeLines = freeLines.filter((l) => {
      const cx = (l.bbox.x0 + l.bbox.x1) / 2, cy = (l.bbox.y0 + l.bbox.y1) / 2;
      return !bubbleBlocks.some((bb) => cx > bb.bubble.x0 && cx < bb.bubble.x1 && cy > bb.bubble.y0 && cy < bb.bubble.y1);
    });
    const freeBlocks = clusterLines(freeLines, mangaAny ? 2.6 : 1.45).map(blockFromLines);
    if (dbg) dbg.push({ free: freeBlocks.map((x) => [x.conf, x.text, acceptBlock(x, 'free', mangaAny)]) });
    const all = mergeBlocks(bubbleBlocks, freeBlocks.filter((x) => acceptBlock(x, 'free', mangaAny)));

    // Thứ tự đọc: trên → dưới, trái → phải
    all.sort((p, q) => (p.bbox.y0 - q.bbox.y0) || (p.bbox.x0 - q.bbox.x0));
    return { width: W, height: H, blocks: all, debug: dbg };
  } finally {
    currentLogger = null;
  }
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
  return false;
});
