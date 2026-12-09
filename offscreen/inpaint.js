/* global ort, initOrt, ortRun */
// Xoá chữ nằm NGOÀI bong bóng (chữ đè trên nền tranh: tram, tóc, nền tối…) bằng mô hình inpainting.
//
// Mô hình: MI-GAN (Picsart AI Research, MIT) — bản "pipeline v2" xuất ONNX ~28 MB, chạy bằng onnxruntime-web (WASM).
// Pipeline tự cắt quanh vùng cần vẽ lại, đưa về 512×512, vẽ lại rồi ghép trả về đúng kích thước đầu vào.
//   Đầu vào: image uint8 [1,3,H,W] (RGB), mask uint8 [1,1,H,W] — 0 = vùng cần vẽ lại, 255 = giữ nguyên.
//   Đầu ra : result uint8 [1,3,H,W].
//
// Vì sao cần: chữ ngoài bong bóng nằm trên hình vẽ; tô một hình chữ nhật màu nền (hay làm mờ) lên đó
// để lại mảng loang lổ. Mô hình vẽ lại phần tranh bị chữ che → chèn bản dịch lên tranh sạch.

const INPAINT_MAX_SIDE = 1024; // vùng cắt lớn hơn thì thu nhỏ trước khi đưa vào mô hình (đỡ tốn RAM)
const inpainter = { session: null, loading: null, error: null };

function getInpainter() {
  if (inpainter.session) return Promise.resolve(inpainter.session);
  if (inpainter.error) return Promise.resolve(null);
  if (!inpainter.loading) {
    inpainter.loading = (async () => {
      initOrt();
      const res = await fetch(chrome.runtime.getURL('models/migan-pipeline-v2.onnx'));
      if (!res.ok) throw new Error('Không tìm thấy models/migan-pipeline-v2.onnx');
      const buf = await res.arrayBuffer();
      return ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    })().then(
      (s) => (inpainter.session = s),
      (e) => {
        inpainter.error = e;
        console.warn('[inpaint] Không nạp được mô hình, dùng cách tô nền cũ:', e);
        return null;
      },
    );
  }
  return inpainter.loading;
}

const boxUnion = (rs) => ({
  x0: Math.min(...rs.map((r) => r.x0)), y0: Math.min(...rs.map((r) => r.y0)),
  x1: Math.max(...rs.map((r) => r.x1)), y1: Math.max(...rs.map((r) => r.y1)),
});
const boxesTouch = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Mỗi vùng chữ = 1 lượt vẽ lại, kèm một khoảng tranh xung quanh làm ngữ cảnh.
 * KHÔNG gộp các vùng xa nhau vào 1 lượt: pipeline cắt theo khung bao mọi lỗ trong mask rồi thu về 512×512
 * → khung quá lớn, lỗ bị co nhỏ/mất ngữ cảnh → mô hình vẽ ra mảng màu bậy.
 */
function planInpaintJobs(regions, W, H) {
  const jobs = [];
  for (const reg of regions) {
    const rects = reg.rects
      .map((r) => ({ x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(W, r.x1), y1: Math.min(H, r.y1) }))
      .filter((r) => r.x1 - r.x0 >= 1 && r.y1 - r.y0 >= 1);
    if (!rects.length) continue;
    const u = boxUnion(rects);
    // Ngữ cảnh rộng (~bằng cỡ vùng chữ): cắt quá sát thì mô hình thiếu tranh xung quanh → để lại vết loang
    const pad = Math.max(96, Math.min(320, Math.round(Math.max(u.x1 - u.x0, u.y1 - u.y0))));
    const crop = {
      x0: Math.max(0, Math.floor(u.x0 - pad)), y0: Math.max(0, Math.floor(u.y0 - pad)),
      x1: Math.min(W, Math.ceil(u.x1 + pad)), y1: Math.min(H, Math.ceil(u.y1 + pad)),
    };
    jobs.push({ rects, crop });
  }
  return jobs;
}

/**
 * Vẽ lại tranh dưới các vùng chữ. regions: [{ rects: [{x0,y0,x1,y1}] }] theo toạ độ ảnh gốc.
 * Trả về [{ x, y, w, h, url }]: ảnh PNG trong suốt, chỉ phần đã xoá chữ là có màu → vẽ đè lên ảnh gốc.
 * Trả về null nếu không dùng được mô hình.
 */
async function inpaintRegions(img, regions) {
  const session = await getInpainter();
  if (!session) return null;
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const patches = [];
  for (const job of planInpaintJobs(regions, W, H)) {
    const { crop } = job;
    const cw = crop.x1 - crop.x0, ch = crop.y1 - crop.y0;
    const k = Math.min(1, INPAINT_MAX_SIDE / Math.max(cw, ch));
    const iw = Math.max(1, Math.round(cw * k)), ih = Math.max(1, Math.round(ch * k));

    const c = new OffscreenCanvas(iw, ih);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; // nền trắng cho ảnh trong suốt
    g.fillRect(0, 0, iw, ih);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, crop.x0, crop.y0, cw, ch, 0, 0, iw, ih);
    // Vùng ngữ cảnh chồng lên phần đã vẽ lại ở lượt trước → dùng bản đã xoá chữ (không để chữ cũ "lây" sang)
    for (const p of patches) {
      if (!boxesTouch(crop, { x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.h })) continue;
      g.drawImage(p.canvas, (p.x - crop.x0) * k, (p.y - crop.y0) * k, p.w * k, p.h * k);
    }
    const src = g.getImageData(0, 0, iw, ih);

    const N = iw * ih;
    const mask = new Uint8Array(N).fill(255);
    for (const r of job.rects) {
      const rx0 = Math.max(0, Math.floor((r.x0 - crop.x0) * k)), rx1 = Math.min(iw, Math.ceil((r.x1 - crop.x0) * k));
      const ry0 = Math.max(0, Math.floor((r.y0 - crop.y0) * k)), ry1 = Math.min(ih, Math.ceil((r.y1 - crop.y0) * k));
      for (let y = ry0; y < ry1; y++) mask.fill(0, y * iw + rx0, y * iw + rx1);
    }
    const input = new Uint8Array(3 * N);
    const d = src.data;
    let colored = 0;
    for (let i = 0, j = 0; i < N; i++, j += 4) {
      input[i] = d[j]; input[N + i] = d[j + 1]; input[2 * N + i] = d[j + 2];
      if (Math.abs(d[j] - d[j + 1]) > 12 || Math.abs(d[j + 1] - d[j + 2]) > 12) colored++;
    }
    // Mô hình học trên ảnh màu, gặp manga đen trắng đôi khi "bịa" ra vệt màu → ép kết quả về xám
    const gray = colored < N * 0.01;
    const out = await ortRun(session, {
      image: new ort.Tensor('uint8', input, [1, 3, ih, iw]),
      // Bản sao: chế độ proxy (detector.js → initOrt) CHUYỂN hẳn vùng nhớ đầu vào sang worker → mảng gốc bị rỗng,
      // mà `mask` còn dùng bên dưới để chỉ giữ phần đã xoá chữ (rỗng → cả mảnh tranh đục, đè mất chỗ khác).
      mask: new ort.Tensor('uint8', mask.slice(), [1, 1, ih, iw]),
    });
    const res = out[session.outputNames[0]].data;

    // Chỉ giữ phần đã vẽ lại (vùng mask); còn lại trong suốt.
    const patch = new ImageData(iw, ih);
    const p = patch.data;
    for (let i = 0, j = 0; i < N; i++, j += 4) {
      if (mask[i]) continue;
      if (gray) {
        p[j] = p[j + 1] = p[j + 2] = (res[i] * 77 + res[N + i] * 150 + res[2 * N + i] * 29) >> 8;
      } else {
        p[j] = res[i]; p[j + 1] = res[N + i]; p[j + 2] = res[2 * N + i];
      }
      p[j + 3] = 255;
    }
    // HTMLCanvasElement.toDataURL (đồng bộ) — convertToBlob trong offscreen document rất chậm.
    const small = document.createElement('canvas');
    small.width = iw; small.height = ih;
    small.getContext('2d').putImageData(patch, 0, 0);
    let outCanvas = small;
    if (k < 1) {
      outCanvas = document.createElement('canvas');
      outCanvas.width = cw; outCanvas.height = ch;
      const og = outCanvas.getContext('2d');
      og.imageSmoothingQuality = 'high';
      og.drawImage(small, 0, 0, cw, ch);
    }
    patches.push({ x: crop.x0, y: crop.y0, w: cw, h: ch, canvas: outCanvas });
  }
  // Thứ tự giữ nguyên: lượt sau đã tính cả kết quả lượt trước → vẽ lần lượt là khớp.
  return patches.map(({ canvas, ...p }) => ({ ...p, url: canvas.toDataURL('image/png') }));
}
