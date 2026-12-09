/* global ort, initOrt, ortRun, cleanCjkSpaces, CJK_RE */
// Đọc chữ bằng PaddleOCR (PP-OCRv5, Apache-2.0) chạy trên máy bằng onnxruntime-web.
//
// Đây là bộ đọc chữ duy nhất của extension. PaddleOCR học trên chữ ngoài đời thực nên đọc tốt font vẽ tay,
// chữ nghiêng, chữ có viền của truyện tranh.
// Chưa đọc được tiếng Việt: bộ ký tự của PaddleOCR không có chữ Việt có dấu thanh.
//
// Cách dùng: bộ dò bong bóng (detector.js) khoanh vùng chữ → mô hình "det" (DBNet) tìm từng dòng trong vùng
// → mô hình "rec" đọc từng dòng. Mô hình tải về ở lần dùng đầu (từ Hugging Face, khoá theo commit) rồi lưu
// trong Cache Storage của extension, lần sau dùng ngay không cần mạng.

const PADDLE_BASE = 'https://huggingface.co/monkt/paddleocr-onnx/resolve/7b02d0a30a07ba2b92ad1ff5a8941ae2c633de65/';
const PADDLE_CACHE = 'paddleocr-v1';
const PADDLE_DET = { path: 'detection/v3/det.onnx', mb: 2.4 };
const CHINESE_MOBILE_REC = 'https://huggingface.co/webnn/PP-OCRv5-ONNX/resolve/006b4419a415072fbb16a1d7d0d8548f789a8fae/ch_PP-OCRv5_rec.onnx';
// Mô hình Trung/Nhật bản server cũ: không dùng nữa → xoá khỏi bộ nhớ đệm cho đỡ tốn ~85 MB ổ đĩa
const OLD_CACHED = ['languages/chinese/rec.onnx'];
const PADDLE_REC = {
  latin: { path: 'languages/latin/rec.onnx', dict: 'languages/latin/dict.txt', mb: 7.9, label: 'chữ Latin' },
  korean: { path: 'languages/korean/rec.onnx', dict: 'languages/korean/dict.txt', mb: 13.4, label: 'tiếng Hàn' },
  // Bản PP-OCRv5 mobile (Apache-2.0, cùng bộ ký tự với bản server): nhanh hơn ~10 lần, đọc chữ manga gần như ngang bản
  // server 84,5 MB cũ (bản cũ mất 10–60 giây mỗi trang trên CPU).
  chinese: { path: CHINESE_MOBILE_REC, dict: 'languages/chinese/dict.txt', mb: 16.5, label: 'tiếng Trung/Nhật' },
  eslav: { path: 'languages/eslav/rec.onnx', dict: 'languages/eslav/dict.txt', mb: 8, label: 'tiếng Nga' },
  thai: { path: 'languages/thai/rec.onnx', dict: 'languages/thai/dict.txt', mb: 8, label: 'tiếng Thái' },
};
const LATIN_LANGS = ['eng', 'fra', 'deu', 'spa', 'por', 'ita', 'ind'];

/** Nhóm mô hình theo ngôn ngữ OCR (mã như trong shared/languages.js). null = không có mô hình phù hợp. */
function paddleGroup(langs) {
  if (!langs || !langs.length || langs.includes('vie')) return null;
  const has = (...c) => langs.some((l) => c.includes(l));
  // Mô hình CJK/Hàn đọc được cả chữ Anh xen giữa → ưu tiên khi có ngôn ngữ đó
  if (has('chi_sim', 'chi_tra', 'jpn', 'jpn_vert')) return 'chinese';
  if (has('kor')) return 'korean';
  if (langs.every((l) => l === 'rus' || LATIN_LANGS.includes(l)) && has('rus')) return 'eslav';
  if (langs.every((l) => l === 'tha' || l === 'eng') && has('tha')) return 'thai';
  if (langs.every((l) => LATIN_LANGS.includes(l))) return 'latin';
  return null;
}

const paddle = { det: null, rec: null, recGroup: null, dict: null, recH: 48, failedAt: {} };

/** Tải file (có báo tiến độ), lưu vào Cache Storage; lần sau lấy từ cache. */
async function paddleFetch(path, onProgress) {
  const url = /^https?:/.test(path) ? path : PADDLE_BASE + path;
  const cache = await caches.open(PADDLE_CACHE);
  if (!paddleFetch.cleaned) {
    paddleFetch.cleaned = true;
    for (const p of OLD_CACHED) cache.delete(PADDLE_BASE + p).catch(() => {});
  }
  const hit = await cache.match(url);
  if (hit) return hit.arrayBuffer();
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new Error(`Không tải được mô hình OCR ${path} từ huggingface.co (mất mạng hoặc bị chặn)`);
  }
  if (!res.ok) throw new Error(`Tải ${path} lỗi HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (total && onProgress) onProgress(got / total);
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const p of parts) { buf.set(p, off); off += p.length; }
  await cache.put(url, new Response(buf, { headers: { 'Content-Type': 'application/octet-stream' } }));
  return buf.buffer;
}

/**
 * Chuẩn bị bộ đọc PaddleOCR cho các ngôn ngữ đã chọn. Ném lỗi (có thông báo cho người dùng) nếu không có mô hình
 * phù hợp hoặc tải lỗi; sau khi lỗi thì trong 5 phút không thử tải lại (tránh mỗi ảnh lại gọi mạng một lần).
 */
async function getPaddle(langs, onProgress) {
  const group = paddleGroup(langs);
  if (!group) throw new Error('Chưa hỗ trợ đọc chữ trong ảnh với ngôn ngữ đã chọn.');
  const failed = paddle.failedAt[group];
  if (failed && Date.now() - failed.at < 5 * 60 * 1000) throw failed.error;
  try {
    initOrt();
    const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    const info = PADDLE_REC[group];
    const status = (what, mb) => (p) => onProgress({ status: `Đang tải mô hình đọc ${what} (~${mb} MB, chỉ lần đầu)… ${Math.round(p * 100)}%`, progress: p });
    if (!paddle.det) paddle.det = await ort.InferenceSession.create(await paddleFetch(PADDLE_DET.path, status('dòng chữ', PADDLE_DET.mb)), opts);
    if (paddle.recGroup !== group) {
      // Chỉ giữ 1 mô hình đọc trong bộ nhớ
      if (paddle.rec) { try { await paddle.rec.release(); } catch (_) { /* ignore */ } }
      paddle.rec = null;
      paddle.recGroup = null;
      const [model, dictBuf] = await Promise.all([
        paddleFetch(info.path, status(info.label, info.mb)),
        paddleFetch(info.dict),
      ]);
      paddle.rec = await ort.InferenceSession.create(model, opts);
      const lines = new TextDecoder().decode(dictBuf).split(/\r?\n/);
      if (lines.length && lines[lines.length - 1] === '') lines.pop();
      paddle.dict = lines;
      const meta = paddle.rec.inputMetadata && paddle.rec.inputMetadata[0];
      paddle.recH = meta && typeof meta.shape[2] === 'number' ? meta.shape[2] : 48;
      paddle.recGroup = group;
    }
    return { group, readRegion: paddleReadRegion };
  } catch (e) {
    console.warn('[PaddleOCR] Không nạp được mô hình:', e);
    const err = new Error('Không tải được mô hình đọc chữ (' + PADDLE_REC[group].label + '). Kiểm tra kết nối mạng ở lần dùng đầu tiên. ' + ((e && e.message) || e));
    paddle.failedAt[group] = { at: Date.now(), error: err };
    throw err;
  }
}

/** Ảnh → tensor [1,3,H,W] theo thứ tự kênh BGR (giống OpenCV lúc huấn luyện). */
function bgrTensor(canvas, mean, std) {
  const { width: W, height: H } = canvas;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const N = W * H;
  const a = new Float32Array(3 * N);
  for (let i = 0, j = 0; i < N; i++, j += 4) {
    a[i] = (d[j + 2] / 255 - mean[0]) / std[0];
    a[N + i] = (d[j + 1] / 255 - mean[1]) / std[1];
    a[2 * N + i] = (d[j] / 255 - mean[2]) / std[2];
  }
  return new ort.Tensor('float32', a, [1, 3, H, W]);
}

/** Tìm các dòng chữ trong 1 vùng (DBNet). Trả về khung theo toạ độ của `src` trong khung `box`. */
async function paddleDetectLines(src, box) {
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  // Phóng vùng nhỏ lên (dòng chữ cần cao ≥ ~20px để mô hình thấy), giới hạn cạnh dài ~960px
  const scale = Math.min(3, Math.max(1, 640 / Math.max(bw, bh)), 960 / Math.max(bw, bh));
  const W = Math.max(32, Math.ceil((bw * scale) / 32) * 32);
  const H = Math.max(32, Math.ceil((bh * scale) / 32) * 32);
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, box.x0, box.y0, bw, bh, 0, 0, bw * scale, bh * scale);
  const out = await ortRun(paddle.det, { [paddle.det.inputNames[0]]: bgrTensor(c, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]) });
  const prob = out[paddle.det.outputNames[0]].data; // [1,1,H,W]

  // Nhị phân hoá (0.3) → các mảng liền; giữ mảng có điểm trung bình ≥ 0.6; nới khung (unclip 1.5) như PaddleOCR
  const seen = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  const boxes = [];
  for (let s = 0; s < W * H; s++) {
    if (seen[s] || prob[s] < 0.3) continue;
    let sp = 0, n = 0, sum = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
    seen[s] = 1; stack[sp++] = s;
    while (sp) {
      const i = stack[--sp];
      const x = i % W, y = (i - x) / W;
      n++; sum += prob[i];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !seen[i - 1] && prob[i - 1] >= 0.3) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < W - 1 && !seen[i + 1] && prob[i + 1] >= 0.3) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      if (y > 0 && !seen[i - W] && prob[i - W] >= 0.3) { seen[i - W] = 1; stack[sp++] = i - W; }
      if (y < H - 1 && !seen[i + W] && prob[i + W] >= 0.3) { seen[i + W] = 1; stack[sp++] = i + W; }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (Math.min(w, h) < 3 || sum / n < 0.6) continue;
    const d = (w * h * 1.5) / (2 * (w + h));
    boxes.push({
      x0: box.x0 + Math.max(0, x0 - d) / scale,
      y0: box.y0 + Math.max(0, y0 - d) / scale,
      x1: box.x0 + Math.min(bw * scale, x1 + 1 + d) / scale,
      y1: box.y0 + Math.min(bh * scale, y1 + 1 + d) / scale,
    });
  }
  return boxes;
}

/** Đọc 1 dòng chữ (CTC). Dòng dọc (chữ Nhật/Trung) được xoay 90° như PaddleOCR. */
async function paddleRecognizeLine(src, b) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const vertical = bh >= bw * 1.5;
  const lw = vertical ? bh : bw, lh = vertical ? bw : bh;
  const H = paddle.recH;
  const W = Math.max(16, Math.min(3200, Math.ceil((H * lw) / lh)));
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  if (vertical) {
    // Xoay ngược chiều kim đồng hồ: đầu cột chữ (trên) sang bên trái → đọc từ trái sang phải
    g.translate(0, H);
    g.rotate(-Math.PI / 2);
    g.drawImage(src, b.x0, b.y0, bw, bh, 0, 0, H, W);
  } else {
    g.drawImage(src, b.x0, b.y0, bw, bh, 0, 0, W, H);
  }
  const out = await ortRun(paddle.rec, { [paddle.rec.inputNames[0]]: bgrTensor(c, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]) });
  const o = out[paddle.rec.outputNames[0]];
  const [, T, C] = o.dims;
  const chars = ['', ...paddle.dict];
  if (C === chars.length + 1) chars.push(' '); // mô hình có ký tự khoảng trắng ở cuối từ điển
  let text = '', prev = -1, confSum = 0, n = 0;
  for (let t = 0; t < T; t++) {
    let best = 0, mx = -Infinity;
    for (let k = 0; k < C; k++) { const v = o.data[t * C + k]; if (v > mx) { mx = v; best = k; } }
    if (best !== 0 && best !== prev) { text += chars[best] ?? ''; confSum += mx; n++; }
    prev = best;
  }
  return { text: cleanCjkSpaces(text.replace(/\s+/g, ' ').trim()), conf: n ? (confSum / n) * 100 : 0, vertical };
}

/**
 * Đọc chữ trong 1 vùng chữ do bộ dò khoanh. `box` theo toạ độ `src` (canvas của đoạn ảnh),
 * `toOrig` đổi khung sang toạ độ ảnh gốc, `zone` (toạ độ gốc) = vùng chữ thật — dòng nằm ngoài thì bỏ.
 * Trả về các dòng cùng định dạng linesFromRaw: { text, bbox, confSum, confWeight, conf, para }.
 */
async function paddleReadRegion(src, box, toOrig, zone) {
  const found = await paddleDetectLines(src, box);
  const slack = Math.min(zone.x1 - zone.x0, zone.y1 - zone.y0) * 0.04;
  const lines = [];
  for (const b of found) {
    const ob = toOrig(b);
    const cx = (ob.x0 + ob.x1) / 2, cy = (ob.y0 + ob.y1) / 2;
    if (cx < zone.x0 - slack || cx > zone.x1 + slack || cy < zone.y0 - slack || cy > zone.y1 + slack) continue;
    const r = await paddleRecognizeLine(src, b);
    const core = r.text.replace(/[^\p{L}\p{N}]/gu, '');
    if (!core) continue;
    if (core.length <= 1 && !CJK_RE.test(core) && r.conf < 80) continue; // nét vẽ bị đọc thành "I", "l"…
    const len = r.text.length;
    lines.push({ text: r.text, bbox: ob, confSum: r.conf * len, confWeight: len, conf: r.conf, para: 1, vertical: r.vertical });
  }
  // Thứ tự đọc: cột dọc (manga) từ phải sang trái; dòng ngang từ trên xuống
  const vert = lines.filter((l) => l.vertical).length > lines.length / 2;
  lines.sort((p, q) => (vert ? q.bbox.x0 - p.bbox.x0 : (p.bbox.y0 - q.bbox.y0) || (p.bbox.x0 - q.bbox.x0)));
  return lines;
}
