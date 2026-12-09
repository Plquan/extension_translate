// Web Worker vẽ bản dịch lên ảnh (xoá chữ gốc + viết chữ dịch), chạy ngoài luồng chính.
//
// Vì sao: trước đây việc này chạy thẳng trên trang truyện (content script): lấy toàn bộ điểm ảnh, duyệt từng điểm
// để xoá chữ trong bong bóng, vẽ lại… → trang khựng mỗi khi một ảnh dịch xong (ảnh webtoon dài càng rõ).
// Content script không tự tạo Worker từ file của extension được (khác nguồn) → offscreen tạo Worker này
// và chuyển tiếp yêu cầu. Logic vẽ giữ nguyên như bản cũ trong content.js.
//
// Giao tiếp với offscreen.js:
//   ← { type: 'render', id, dataUrl, ocr, translations, targetLang, fontOverride }
//   → { type: 'inpaint', id, regions }              (cần vẽ lại tranh dưới chữ ngoài bong bóng)
//   ← { type: 'inpaintResult', id, patches | error } (patches: [{ x, y, w, h, url }] hoặc null)
//   → { type: 'done', id, dataUrl, report } | { type: 'done', id, error }

const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const median = (arr) => { const s = arr.slice().sort((x, y) => x - y); return s[s.length >> 1] || 0; };
// Phân vị thấp: chiều cao dòng "thật" (dòng nghiêng/lẫn rác có khung cao hơn thực tế)
const lowQuantile = (arr) => { const s = arr.slice().sort((x, y) => x - y); return s[Math.floor((s.length - 1) * 0.3)] || 0; };
const CJK_RE = /[぀-ヿ㐀-䶿一-鿿가-힯]/;
const clampBox = (b, lim) => ({
  x0: Math.max(lim.x0, b.x0), y0: Math.max(lim.y0, b.y0),
  x1: Math.min(lim.x1, b.x1), y1: Math.min(lim.y1, b.y1),
});

function sampleRing(px, W, H, box) {
  const x0 = Math.max(0, Math.floor(box.x0)), x1 = Math.min(W - 1, Math.ceil(box.x1));
  const y0 = Math.max(0, Math.floor(box.y0)), y1 = Math.min(H - 1, Math.ceil(box.y1));
  const R = [], G = [], B = [];
  const add = (x, y) => { const i = (y * W + x) * 4; R.push(px[i]); G.push(px[i + 1]); B.push(px[i + 2]); };
  const stepX = Math.max(1, Math.floor((x1 - x0) / 120));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 60));
  for (let x = x0; x <= x1; x += stepX) { add(x, y0); add(x, y1); }
  for (let y = y0; y <= y1; y += stepY) { add(x0, y); add(x1, y); }
  const m = [median(R), median(G), median(B)];
  let v = 0;
  for (let i = 0; i < R.length; i++) v += dist([R[i], G[i], B[i]], m) ** 2;
  return { color: m, std: Math.sqrt(v / Math.max(1, R.length)) };
}

function estimateTextColor(px, W, lines, bg) {
  const samples = [];
  for (const l of lines) {
    const b = l.bbox;
    const sx = Math.max(1, (b.x1 - b.x0) / 60), sy = Math.max(1, (b.y1 - b.y0) / 14);
    for (let y = b.y0; y < b.y1; y += sy) {
      for (let x = b.x0; x < b.x1; x += sx) {
        const i = ((y | 0) * W + (x | 0)) * 4;
        const c = [px[i], px[i + 1], px[i + 2]];
        samples.push([dist(c, bg), c]);
      }
    }
  }
  if (!samples.length) return null;
  samples.sort((a, b) => b[0] - a[0]);
  const top = samples.slice(0, Math.max(3, Math.floor(samples.length * 0.12)));
  const c = [0, 0, 0];
  for (const [, s] of top) { c[0] += s[0]; c[1] += s[1]; c[2] += s[2]; }
  return c.map((v) => v / top.length);
}

const FONT = '"Segoe UI", Roboto, Arial, "Noto Sans", "Noto Sans CJK SC", sans-serif';
// Độ lệch màu nền quanh chữ ngoài bong bóng vượt ngưỡng này → nền là tranh, xoá chữ bằng inpainting
const INPAINT_MIN_STD = 14;

function wrapText(ctx, text, maxW, charMode) {
  const out = [];
  for (const para of text.split('\n')) {
    const tokens = charMode ? Array.from(para) : para.split(/(\s+)/).filter((t) => t !== '');
    let line = '';
    for (const tok of tokens) {
      const test = line + tok;
      if (ctx.measureText(test).width <= maxW || !line.trim()) {
        if (!line.trim() && ctx.measureText(tok).width > maxW) {
          // từ quá dài → cắt theo ký tự (đánh dấu để layoutText thử thu nhỏ chữ trước)
          if (!charMode) out.broke = true;
          let piece = line;
          for (const ch of Array.from(tok)) {
            if (ctx.measureText(piece + ch).width > maxW && piece) { out.push(piece); piece = ''; }
            piece += ch;
          }
          line = piece;
        } else {
          line = test;
        }
      } else {
        out.push(line.trimEnd());
        line = /^\s+$/.test(tok) ? '' : tok;
      }
    }
    if (line.trim()) out.push(line.trimEnd());
  }
  return out;
}

// Cỡ chữ người dùng chọn (px theo ảnh gốc), 0 = tự động theo chữ gốc. Đặt theo từng lượt vẽ.
let fontOverride = 0;

function layoutText(ctx, text, maxW, maxH, startSize, charMode, weight) {
  let size = Math.max(8, startSize);
  let best = null;
  // Bố cục vừa khung nhưng phải cắt giữa từ ("Japa|nese") → chưa nhận ngay: thu nhỏ chữ thêm để từ lọt dòng.
  // Chỉ khi đã nhỏ tới ~55% cỡ ban đầu mà vẫn phải cắt thì mới dùng bản cắt từ lớn nhất.
  let broken = null;
  const floor = Math.max(7, size * 0.55);
  while (size >= 7) {
    ctx.font = `${weight} ${size}px ${FONT}`;
    const lines = wrapText(ctx, text, maxW, charMode);
    const lh = size * 1.18;
    const widest = Math.max(0, ...lines.map((l) => ctx.measureText(l).width));
    best = { size, lines, lh, height: lines.length * lh, width: widest, weight };
    if (best.height <= maxH) {
      if (!lines.broke) return best;
      if (!broken) broken = best;
      if (size <= floor) return broken;
    }
    size -= Math.max(0.5, size * 0.07);
  }
  return broken || best; // tràn: sẽ nới rộng vùng nền
}

/** Bố cục cho chữ trong bong bóng thoại: xoá đúng các dòng chữ, viết bản dịch gọn trong lòng bong bóng. */
function planBubble(ctx, px, W, H, b, text, charMode) {
  const bub = b.bubble;
  const bw = bub.x1 - bub.x0, bh = bub.y1 - bub.y0;
  const lineH = lowQuantile(b.lines.map((l) => {
    const w = l.bbox.x1 - l.bbox.x0, h = l.bbox.y1 - l.bbox.y0;
    return h > w * 1.5 && CJK_RE.test(l.text) ? w : h;
  })) || 14;
  const pad = Math.max(2, Math.min(8, lineH * 0.2));
  const inner = { x0: bub.x0 + 2, y0: bub.y0 + 2, x1: bub.x1 - 2, y1: bub.y1 - 2 };

  // Vùng viết chữ: hình chữ nhật nội tiếp bong bóng (elip) ∪ vùng chữ gốc
  const insc = { x0: bub.x0 + bw * 0.15, y0: bub.y0 + bh * 0.15, x1: bub.x1 - bw * 0.15, y1: bub.y1 - bh * 0.15 };
  const tb = b.bbox;
  const area = clampBox({
    x0: Math.min(insc.x0, tb.x0), y0: Math.min(insc.y0, tb.y0),
    x1: Math.max(insc.x1, tb.x1), y1: Math.max(insc.y1, tb.y1),
  }, { x0: bub.x0 + bw * 0.06, y0: bub.y0 + bh * 0.06, x1: bub.x1 - bw * 0.06, y1: bub.y1 - bh * 0.06 });

  const ring = sampleRing(px, W, H, clampBox({ x0: tb.x0 - pad - 2, y0: tb.y0 - pad - 2, x1: tb.x1 + pad + 2, y1: tb.y1 + pad + 2 }, inner));
  let fg = estimateTextColor(px, W, b.lines, ring.color);
  if (!fg || dist(fg, ring.color) < 90) fg = lum(ring.color) > 140 ? [17, 17, 17] : [255, 255, 255];

  const weight = 600;
  const maxW = area.x1 - area.x0, maxH = area.y1 - area.y0;
  const startSize = Math.min(fontOverride || lineH * 1.0, maxH);
  const layout = layoutText(ctx, text, maxW, maxH, startSize, charMode, weight);
  const fit = { overflow: layout.height > maxH + 1, scale: layout.size / Math.max(8, startSize) };
  const erase = b.lines.map((l) => clampBox(
    { x0: l.bbox.x0 - pad, y0: l.bbox.y0 - pad, x1: l.bbox.x1 + pad, y1: l.bbox.y1 + pad }, inner));
  for (const r of b.regions || []) erase.push(clampBox(r, inner));
  // Bản dịch tràn khỏi vùng chữ gốc → xoá thêm phần nền nó sẽ đè lên (vẫn trong lòng bong bóng)
  const textBox = {
    x0: (area.x0 + area.x1) / 2 - layout.width / 2 - 2,
    x1: (area.x0 + area.x1) / 2 + layout.width / 2 + 2,
    y0: (area.y0 + area.y1) / 2 - layout.height / 2 - 1,
    y1: (area.y0 + area.y1) / 2 + layout.height / 2 + 1,
  };
  erase.push(clampBox(textBox, inner));
  // Chỉ xoá trong LÒNG bong bóng: khung chữ nhật của bong bóng tròn/elip chùm cả phần tranh ở 4 góc
  // → tô thẳng hình chữ nhật sẽ lem ra ngoài viền bong bóng.
  const interior = bubbleInterior(px, W, H, bub, ring.color, b.lines.map((l) => l.bbox));
  const textRects = b.lines.map((l) => l.bbox).concat(b.regions || []);
  return { erase, interior, textRects, bubble: bub, box: area, ring, complex: false, fg, align: 'center', layout, innerPad: 0, fit };
}

/** Bố cục cho chữ ngoài bong bóng (ảnh thường, chữ trên nền tranh). */
function planFree(ctx, px, W, H, b, text, charMode) {
  const lineHs = b.lines.map((l) => {
    const w = l.bbox.x1 - l.bbox.x0, h = l.bbox.y1 - l.bbox.y0;
    return h > w * 1.5 && CJK_RE.test(l.text) ? w : h; // chữ dọc: dùng bề ngang cột
  });
  const lineH = lowQuantile(lineHs) || (b.bbox.y1 - b.bbox.y0);
  const pad = Math.max(3, Math.min(12, lineH * 0.25));
  let box = { x0: b.bbox.x0 - pad, y0: b.bbox.y0 - pad, x1: b.bbox.x1 + pad, y1: b.bbox.y1 + pad };

  // Khối chữ dọc (manga): nới ngang để chữ ngang dễ đọc
  let bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  if (bh > bw * 1.8 && CJK_RE.test(b.text)) {
    const nw = Math.min(W, Math.max(bw, bh * 0.75));
    const cx = (box.x0 + box.x1) / 2;
    box.x0 = Math.max(0, cx - nw / 2); box.x1 = Math.min(W, box.x0 + nw);
    bw = box.x1 - box.x0;
  }

  // Căn giữa nếu các dòng gốc có vẻ căn giữa
  let align = 'center';
  if (b.lines.length >= 2) {
    const lefts = b.lines.map((l) => l.bbox.x0);
    const centers = b.lines.map((l) => (l.bbox.x0 + l.bbox.x1) / 2);
    const spread = (a) => Math.max(...a) - Math.min(...a);
    if (spread(lefts) < spread(centers) * 0.6) align = 'left';
  } else if (Math.abs((b.bbox.x0 + b.bbox.x1) / 2 - W / 2) > W * 0.1) {
    align = 'left'; // dòng đơn lệch khỏi giữa ảnh → nhiều khả năng là căn trái
  }

  const innerPad = pad * 0.6;
  const maxH = Math.max(10, bh - innerPad * 2);
  const weight = lineH > 26 ? 600 : 500;
  const startSize = Math.min(fontOverride || lineH * 0.85, maxH);
  let layout = layoutText(ctx, text, Math.max(10, bw - innerPad * 2), maxH, startSize, charMode, weight);
  let ring = sampleRing(px, W, H, { x0: box.x0 - 2, y0: box.y0 - 2, x1: box.x1 + 2, y1: box.y1 + 2 });
  // Nền không phẳng (tranh, tram…) → xoá chữ bằng inpainting, bản dịch vẽ có viền (không cần nền trơn)
  const inpaint = ring.std > INPAINT_MIN_STD;

  // Bản dịch dài hơn bản gốc nên chữ bị thu nhỏ quá nhiều → thử nới khung theo chiều ngang,
  // nhưng chỉ khi phần nền mở rộng vẫn "sạch" (không đè lên nét vẽ).
  if (layout.size < startSize * 0.75) {
    const wantW = Math.min(W - 4, bw * 1.8);
    const nb = { ...box };
    if (align === 'center') {
      const cx = (box.x0 + box.x1) / 2;
      nb.x0 = cx - wantW / 2; nb.x1 = cx + wantW / 2;
    } else {
      nb.x1 = box.x0 + wantW;
    }
    if (nb.x0 < 2) { nb.x1 += 2 - nb.x0; nb.x0 = 2; }
    if (nb.x1 > W - 2) { nb.x0 -= nb.x1 - (W - 2); nb.x1 = W - 2; }
    nb.x0 = Math.max(2, nb.x0);
    const wider = layoutText(ctx, text, nb.x1 - nb.x0 - innerPad * 2, maxH, startSize, charMode, weight);
    const ringW = sampleRing(px, W, H, { x0: nb.x0 - 2, y0: nb.y0 - 2, x1: nb.x1 + 2, y1: nb.y1 + 2 });
    if (wider.size > layout.size * 1.1 && (inpaint || ringW.std <= Math.max(30, ring.std * 1.3))) {
      layout = wider;
      box = nb;
      if (!inpaint) ring = ringW;
    }
  }

  const complex = ring.std > 30;
  let fg = estimateTextColor(px, W, b.lines, ring.color);
  if (!fg || dist(fg, ring.color) < 90 || complex) {
    fg = lum(ring.color) > 140 ? [17, 17, 17] : [255, 255, 255];
  }

  // Ghi nhận mức vừa khung trước khi nới (để Reviewer agent biết đoạn nào quá dài)
  const fit = { overflow: layout.height > maxH + 1, scale: layout.size / Math.max(8, startSize) };
  // Tràn → nới vùng nền theo chiều dọc
  if (layout.height > maxH) {
    const extra = (layout.height - maxH) / 2 + 2;
    box.y0 = Math.max(0, box.y0 - extra);
    box.y1 = Math.min(H, box.y1 + extra);
  }
  // Mặt nạ inpaint: từng dòng chữ (nới thêm phần viền chữ) + vùng chữ mô hình khoanh
  const mp = Math.max(4, Math.round(lineH * 0.35)); // sót 1 mẩu nét chữ ở mép là mô hình "vẽ tiếp" nét đó
  const inpaintRects = inpaint
    ? b.lines.map((l) => ({ x0: l.bbox.x0 - mp, y0: l.bbox.y0 - mp, x1: l.bbox.x1 + mp, y1: l.bbox.y1 + mp }))
      .concat((b.regions || []).map((r) => ({ x0: r.x0 - 2, y0: r.y0 - 2, x1: r.x1 + 2, y1: r.y1 + 2 })))
    : null;
  return { erase: [box], inpaintRects, box, ring, complex, fg, align, layout, innerPad, fit };
}

/**
 * Mặt nạ lòng bong bóng trong khung bong bóng: vùng nền (màu gần bg) nối liền với các dòng chữ
 * + mọi thứ nó bao kín (nét chữ, khử răng cưa). Phần tranh ở góc khung / ngoài viền không thuộc mặt nạ.
 * Trả về null nếu không tìm được nền (bong bóng lạ) → dùng elip nội tiếp khung.
 */
function bubbleInterior(px, W, H, bub, bg, seeds) {
  const x0 = Math.max(0, Math.floor(bub.x0)), y0 = Math.max(0, Math.floor(bub.y0));
  const x1 = Math.min(W, Math.ceil(bub.x1)), y1 = Math.min(H, Math.ceil(bub.y1));
  const bw = x1 - x0, bh = y1 - y0;
  if (bw < 4 || bh < 4) return null;
  const M = bw * bh;
  const st = new Uint8Array(M); // 0 = chưa xét, 1 = nền bong bóng, 2 = bên ngoài
  const isBg = (i) => {
    const p = ((y0 + ((i / bw) | 0)) * W + x0 + (i % bw)) * 4;
    return dist([px[p], px[p + 1], px[p + 2]], bg) < 60;
  };
  const stack = new Int32Array(M);
  let sp = 0, count = 0;
  for (const s of seeds) {
    const sx0 = Math.max(0, Math.floor(s.x0 - x0)), sx1 = Math.min(bw, Math.ceil(s.x1 - x0));
    const sy0 = Math.max(0, Math.floor(s.y0 - y0)), sy1 = Math.min(bh, Math.ceil(s.y1 - y0));
    for (let y = sy0; y < sy1; y++) {
      for (let x = sx0; x < sx1; x++) {
        const i = y * bw + x;
        if (st[i] === 0 && isBg(i)) { st[i] = 1; stack[sp++] = i; }
      }
    }
  }
  const grow = (val, ok) => {
    while (sp) {
      const i = stack[--sp];
      count++;
      const x = i % bw;
      const nb = [x > 0 ? i - 1 : -1, x < bw - 1 ? i + 1 : -1, i - bw, i + bw];
      for (const j of nb) {
        if (j < 0 || j >= M || st[j] !== 0 || !ok(j)) continue;
        st[j] = val;
        stack[sp++] = j;
      }
    }
  };
  grow(1, isBg);
  if (count < 30) return null;
  // Bên ngoài = phần không phải nền bong bóng mà thông ra mép khung (viền bong bóng, tranh ở 4 góc)
  const seedOut = (i) => { if (st[i] === 0) { st[i] = 2; stack[sp++] = i; } };
  for (let x = 0; x < bw; x++) { seedOut(x); seedOut((bh - 1) * bw + x); }
  for (let y = 0; y < bh; y++) { seedOut(y * bw); seedOut(y * bw + bw - 1); }
  grow(2, () => true);
  return { x0, y0, bw, bh, inside: (x, y) => x >= x0 && y >= y0 && x < x1 && y < y1 && st[(y - y0) * bw + (x - x0)] !== 2 };
}

// Điểm (x,y) nằm trong elip nội tiếp khung b, thu nhỏ theo hệ số s
const inEllipse = (b, x, y, s = 1) => {
  const rx = (b.x1 - b.x0) / 2, ry = (b.y1 - b.y0) / 2;
  const dx = (x + 0.5 - (b.x0 + rx)) / (rx * s), dy = (y + 0.5 - (b.y0 + ry)) / (ry * s);
  return dx * dx + dy * dy <= 1;
};

/** Xoá chữ trong bong bóng ngay trên mảng điểm ảnh, chỉ những điểm nằm trong lòng bong bóng. */
function eraseInBubble(px, W, H, it) {
  const c = it.ring.color;
  const paint = (x, y) => { const p = (y * W + x) * 4; px[p] = c[0]; px[p + 1] = c[1]; px[p + 2] = c[2]; px[p + 3] = 255; };
  const scan = (r, test) => {
    const rx0 = Math.max(0, Math.floor(r.x0)), rx1 = Math.min(W, Math.ceil(r.x1));
    const ry0 = Math.max(0, Math.floor(r.y0)), ry1 = Math.min(H, Math.ceil(r.y1));
    for (let y = ry0; y < ry1; y++) for (let x = rx0; x < rx1; x++) if (test(x, y)) paint(x, y);
  };
  const inside = it.interior ? it.interior.inside : (x, y) => inEllipse(it.bubble, x, y);
  for (const r of it.erase) scan(r, inside);
  // Nét chữ chạm viền bong bóng không được mặt nạ bao kín → xoá theo khung dòng chữ, nhưng không ra ngoài elip
  // (elip thu nhỏ một chút: viền bong bóng elip nằm ngay trên đường elip nội tiếp)
  for (const r of it.textRects) scan(r, (x, y) => inEllipse(it.bubble, x, y, 0.92));
}

async function decodeImage(url) {
  return createImageBitmap(await (await fetch(url)).blob());
}

// ─── Xin offscreen chạy mô hình inpaint (mô hình nằm ở offscreen, dùng chung với OCR) ───
const inpaintWaits = new Map();
function requestInpaint(id, regions) {
  return new Promise((resolve, reject) => {
    inpaintWaits.set(id, { resolve, reject });
    postMessage({ type: 'inpaint', id, regions });
  });
}

async function render({ id, dataUrl, ocr, translations, targetLang, fontOverride: fo }) {
  const image = await decodeImage(dataUrl);
  const W = ocr.width, H = ocr.height;
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, W, H);
  const imgData = ctx.getImageData(0, 0, W, H);
  const px = imgData.data;
  const charMode = /^(ja|zh)/.test(targetLang);

  const items = [];
  fontOverride = fo > 0 ? fo : 0;
  try {
    ocr.blocks.forEach((b, i) => {
      const text = (translations[i] || '').trim();
      if (!text) return;
      const it = b.bubble ? planBubble(ctx, px, W, H, b, text, charMode) : planFree(ctx, px, W, H, b, text, charMode);
      it.idx = i;
      items.push(it);
    });
  } finally {
    fontOverride = 0;
  }
  // Báo cáo độ vừa khung từng đoạn: scale < 1 = chữ phải thu nhỏ, overflow = tràn khỏi vùng chữ
  const report = items.map((it) => ({
    i: it.idx, size: Math.round(it.layout.size), scale: Math.round(it.fit.scale * 100) / 100, overflow: it.fit.overflow,
  }));

  // 0) Chữ ngoài bong bóng trên nền tranh → nhờ mô hình vẽ lại tranh bên dưới (lỗi thì quay về cách tô nền)
  let patches = null;
  const needInpaint = items.filter((it) => it.inpaintRects);
  if (needInpaint.length) {
    try {
      const got = await requestInpaint(id, needInpaint.map((it) => ({ rects: it.inpaintRects })));
      if (got) patches = await Promise.all(got.map(async (p) => ({ ...p, img: await decodeImage(p.url) })));
    } catch (e) {
      console.warn('[Dịch ảnh] Inpaint lỗi, dùng cách tô nền:', e);
    }
  }
  if (patches) for (const it of needInpaint) it.inpainted = true;

  // 1) Xoá chữ gốc
  // 1a) Trong bong bóng: tô theo từng điểm ảnh, chỉ trong lòng bong bóng
  const bubbleItems = items.filter((it) => it.bubble);
  if (bubbleItems.length) {
    for (const it of bubbleItems) eraseInBubble(px, W, H, it);
    ctx.putImageData(imgData, 0, 0);
  }
  // 1b) Ngoài bong bóng: dán phần tranh đã vẽ lại
  if (patches) for (const p of patches) ctx.drawImage(p.img, p.x, p.y, p.w, p.h);
  // 1c) Còn lại: tô màu nền (nền phẳng) / làm mờ (nền phức tạp, không có inpaint)
  for (const it of items) {
    if (it.bubble || it.inpainted) continue;
    for (const box of it.erase) {
      const w = box.x1 - box.x0, h = box.y1 - box.y0;
      if (w <= 0 || h <= 0) continue;
      if (it.complex) {
        ctx.save();
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(box.x0, box.y0, w, h, Math.min(10, h / 4)); else ctx.rect(box.x0, box.y0, w, h);
        ctx.clip();
        ctx.filter = `blur(${Math.max(6, Math.min(18, h / 3))}px)`;
        ctx.drawImage(image, 0, 0, W, H);
        ctx.filter = 'none';
        ctx.fillStyle = rgb(it.ring.color, 0.82);
        ctx.fillRect(box.x0, box.y0, w, h);
        ctx.restore();
      } else {
        ctx.fillStyle = rgb(it.ring.color);
        ctx.fillRect(box.x0, box.y0, w, h);
      }
    }
  }

  // 2) Vẽ bản dịch
  ctx.textBaseline = 'middle';
  for (const it of items) {
    const { box, fg, align, layout, innerPad, complex } = it;
    ctx.font = `${layout.weight} ${layout.size}px ${FONT}`;
    ctx.fillStyle = rgb(fg);
    ctx.textAlign = align;
    let outline = null;
    if (it.inpainted) {
      // Chữ trên tranh: chữ đậm + viền tương phản (kiểu chữ dẫn truyện trong manga) → đọc được trên mọi nền
      const light = lum(fg) > 150;
      ctx.fillStyle = light ? '#fff' : '#111';
      outline = light ? '#000' : '#fff';
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
    } else if (complex) {
      ctx.shadowColor = lum(fg) > 128 ? 'rgba(0,0,0,.6)' : 'rgba(255,255,255,.6)';
      ctx.shadowBlur = Math.max(2, layout.size * 0.15);
    } else {
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
    }
    const h = box.y1 - box.y0;
    const startY = box.y0 + (h - layout.height) / 2 + layout.lh / 2;
    const x = align === 'center' ? (box.x0 + box.x1) / 2 : box.x0 + innerPad;
    if (outline) {
      ctx.save();
      ctx.strokeStyle = outline;
      ctx.lineWidth = Math.max(2.5, layout.size * 0.22);
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      layout.lines.forEach((line, i) => ctx.strokeText(line, x, startY + i * layout.lh));
      ctx.restore();
    }
    layout.lines.forEach((line, i) => ctx.fillText(line, x, startY + i * layout.lh));
  }
  ctx.shadowBlur = 0;
  image.close();
  if (patches) for (const p of patches) p.img.close();
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  // Tin nhắn chrome.runtime chỉ chở được JSON → trả về dạng data URL
  return { dataUrl: new FileReaderSync().readAsDataURL(blob), report };
}

// Vẽ lần lượt từng ảnh: mỗi lượt giữ cả mảng điểm ảnh của ảnh (webtoon dài vài chục MB) → không chạy song song
let chain = Promise.resolve();

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'inpaintResult') {
    const w = inpaintWaits.get(m.id);
    if (!w) return;
    inpaintWaits.delete(m.id);
    if (m.error) w.reject(new Error(m.error)); else w.resolve(m.patches);
    return;
  }
  if (m.type === 'render') {
    const job = chain.then(() => render(m));
    chain = job.catch(() => {});
    job.then(
      (r) => postMessage({ type: 'done', id: m.id, ...r }),
      (err) => postMessage({ type: 'done', id: m.id, error: String((err && err.message) || err) }),
    );
  }
};
