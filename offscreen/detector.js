/* global ort */
// Phát hiện bong bóng thoại + vùng chữ trong truyện tranh bằng mô hình học sâu (chạy trên máy, không cần mạng).
//
// Mô hình: RT-DETR-v2 (ogkalu/comic-text-and-bubble-detector, Apache-2.0), bản nhỏ int8 ~11 MB,
// chạy bằng onnxruntime-web (WASM). Xem models/README.md.
// Lớp: 0 = bubble, 1 = text_bubble (chữ trong bong bóng), 2 = text_free (chữ ngoài bong bóng).
//
// Vì sao cần: thuật toán cũ tìm bong bóng bằng "vùng trắng khép kín" nên trượt khi bong bóng bị mép ảnh cắt,
// có đuôi hở, nằm trên nền tram/hoa văn… và Tesseract (làm cho tài liệu) hay nối chữ của 2 bong bóng
// cùng hàng thành 1 dòng. Mô hình này hiểu bố cục truyện tranh, chỉ ra đúng chỗ nào là chữ.

const DET_SIZE = 640;
const DET_MIN_SCORE = { 0: 0.45, 1: 0.35, 2: 0.4 };
const detector = { session: null, loading: null, error: null };

/** Cấu hình onnxruntime-web dùng chung cho mọi mô hình trong offscreen (detector, inpaint). */
function initOrt() {
  if (typeof ort === 'undefined') throw new Error('onnxruntime-web chưa được nạp');
  ort.env.wasm.wasmPaths = chrome.runtime.getURL('lib/ort/');
  // Đa luồng cần SharedArrayBuffer → trang phải "cross-origin isolated" (bật bằng cross_origin_embedder_policy /
  // cross_origin_opener_policy trong manifest). Không bật được thì chạy 1 luồng như cũ.
  const cores = navigator.hardwareConcurrency || 2;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, Math.max(1, Math.floor(cores / 2))) : 1;
  // Chạy mô hình trong Web Worker riêng. Không bật thì session.run() chiếm luồng chính của offscreen hàng giây —
  // mà mọi trang của extension (popup, side panel) dùng chung tiến trình/luồng chính đó → popup bị đơ khi đang dịch.
  ort.env.wasm.proxy = true;
  ort.env.logLevel = 'error';
}

// Các lượt suy luận chạy lần lượt (detector + inpaint dùng chung 1 instance WASM đơn luồng).
let ortChain = Promise.resolve();
function ortRun(session, feeds) {
  const p = ortChain.then(() => session.run(feeds));
  ortChain = p.catch(() => {});
  return p;
}

function getDetector() {
  if (detector.session) return Promise.resolve(detector.session);
  if (detector.error) return Promise.resolve(null);
  if (!detector.loading) {
    detector.loading = (async () => {
      initOrt();
      const res = await fetch(chrome.runtime.getURL('models/comic-text-bubble-detector.onnx'));
      const buf = await res.arrayBuffer();
      return ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    })().then(
      (s) => (detector.session = s),
      (e) => {
        detector.error = e;
        console.warn('[detector] Không nạp được mô hình, dùng thuật toán cũ:', e);
        return null;
      },
    );
  }
  return detector.loading;
}

/** Chạy mô hình trên 1 vùng (sx,sy,sw,sh) của canvas. Trả về khung theo toạ độ canvas. */
async function detectChunk(session, canvas, sx, sy, sw, sh) {
  const c = new OffscreenCanvas(DET_SIZE, DET_SIZE);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, sx, sy, sw, sh, 0, 0, DET_SIZE, DET_SIZE);
  const d = g.getImageData(0, 0, DET_SIZE, DET_SIZE).data;
  const N = DET_SIZE * DET_SIZE;
  const input = new Float32Array(3 * N);
  for (let i = 0, j = 0; i < N; i++, j += 4) {
    input[i] = d[j] / 255;
    input[N + i] = d[j + 1] / 255;
    input[2 * N + i] = d[j + 2] / 255;
  }
  const out = await ortRun(session, {
    images: new ort.Tensor('float32', input, [1, 3, DET_SIZE, DET_SIZE]),
    orig_target_sizes: new ort.Tensor('int64', BigInt64Array.from([BigInt(Math.round(sw)), BigInt(Math.round(sh))]), [1, 2]),
  });
  const labels = out.labels.data, boxes = out.boxes.data, scores = out.scores.data;
  const found = [];
  for (let k = 0; k < scores.length; k++) {
    const cls = Number(labels[k]);
    const score = scores[k];
    if (!(score >= (DET_MIN_SCORE[cls] ?? 1))) continue;
    const x0 = Math.max(0, boxes[k * 4]) + sx, y0 = Math.max(0, boxes[k * 4 + 1]) + sy;
    const x1 = Math.min(sw, boxes[k * 4 + 2]) + sx, y1 = Math.min(sh, boxes[k * 4 + 3]) + sy;
    if (x1 - x0 < 4 || y1 - y0 < 4) continue;
    found.push({ cls, score, x0, y0, x1, y1 });
  }
  return found;
}

/** Bỏ khung trùng (cùng lớp, chồng lấn nhiều) — giữ khung lớn hơn (bản đầy đủ khi 1 vật bị đường cắt chia đôi). */
function dedupeRegions(regs) {
  const kept = [];
  for (const r of regs.sort((a, b) => area(b) - area(a))) {
    const dup = kept.some((k) => k.cls === r.cls && interArea(k, r) > 0.6 * Math.min(area(k), area(r)));
    if (!dup) kept.push(r);
  }
  // Mô hình hay báo CÙNG 1 vùng chữ 2 lần: vừa "chữ trong bong bóng" vừa "chữ ngoài bong bóng" (dải băng rôn,
  // khung chú thích…) → OCR 2 lần, chữ bị nhân đôi. Giữa 2 lớp chữ chỉ giữ khung điểm cao hơn.
  const out = kept.filter((r) => r.cls === 0);
  const texts = kept.filter((r) => r.cls !== 0).sort((a, b) => b.score - a.score);
  for (const r of texts) {
    const dup = out.some((k) => k.cls !== 0 && k.cls !== r.cls && interArea(k, r) > 0.6 * Math.min(area(k), area(r)));
    if (!dup) out.push(r);
  }
  return out;
}

/**
 * Tìm bong bóng và vùng chữ trên canvas (W×H). Ảnh cao (webtoon) được chia thành các đoạn gần vuông,
 * chồng lấn nhau (mô hình nhận ảnh 640×640, ảnh quá dài bị bóp méo sẽ nhận kém).
 * Trả về null nếu không dùng được mô hình.
 */
async function detectRegions(canvas, W, H) {
  const session = await getDetector();
  if (!session) return null;
  const chunkH = Math.round(W * 1.4);
  const chunks = [];
  if (H <= chunkH * 1.15) chunks.push([0, H]);
  else {
    const step = Math.round(chunkH * 0.7);
    for (let y = 0; ; y += step) {
      const h = Math.min(chunkH, H - y);
      chunks.push([y, h]);
      if (y + h >= H) break;
    }
  }
  const all = [];
  for (const [y, h] of chunks) all.push(...await detectChunk(session, canvas, 0, y, W, h));
  return dedupeRegions(all);
}
