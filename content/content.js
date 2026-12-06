(() => {
  if (window.__dtaContentLoaded) return;
  window.__dtaContentLoaded = true;

  // ═════════════════════════ Cài đặt ═════════════════════════

  const DEFAULTS = { targetLang: 'vi', ocrLangs: ['eng'], selectionMode: 'icon' };
  let settings = { ...DEFAULTS };
  chrome.storage.sync.get(DEFAULTS).then((s) => { settings = { ...DEFAULTS, ...s }; }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const k of Object.keys(changes)) settings[k] = changes[k].newValue;
  });

  const LANGS = [
    ['vi', 'Tiếng Việt'], ['en', 'Tiếng Anh'], ['zh-CN', 'Trung (Giản)'], ['zh-TW', 'Trung (Phồn)'],
    ['ja', 'Tiếng Nhật'], ['ko', 'Tiếng Hàn'], ['fr', 'Tiếng Pháp'], ['de', 'Tiếng Đức'],
    ['es', 'Tây Ban Nha'], ['pt', 'Bồ Đào Nha'], ['it', 'Tiếng Ý'], ['ru', 'Tiếng Nga'],
    ['th', 'Tiếng Thái'], ['id', 'Indonesia'], ['ms', 'Mã Lai'], ['lo', 'Tiếng Lào'],
    ['km', 'Tiếng Khmer'], ['hi', 'Hindi'], ['ar', 'Ả Rập'], ['tr', 'Thổ Nhĩ Kỳ'],
    ['nl', 'Hà Lan'], ['pl', 'Ba Lan'], ['uk', 'Ukraina'],
  ];
  const langName = (code) => {
    if (!code) return '?';
    const f = LANGS.find(([c]) => c === code) || LANGS.find(([c]) => c.split('-')[0] === String(code).split('-')[0]);
    return f ? f[1] : code;
  };

  // ═════════════════════════ Tiện ích ═════════════════════════

  async function send(msg) {
    if (!chrome.runtime || !chrome.runtime.id) {
      throw new Error('Extension vừa được cập nhật — hãy tải lại trang (F5).');
    }
    return chrome.runtime.sendMessage(msg);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const errMsg = (e) => String((e && e.message) || e || 'Lỗi không xác định');

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  function loadImg(src) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('Không giải mã được ảnh'));
      im.src = src;
    });
  }

  // ═════════════════════════ UI gốc (Shadow DOM) ═════════════════════════

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Segoe UI", Roboto, Arial, "Noto Sans", sans-serif; }
    .ov { position: fixed; pointer-events: none; overflow: hidden; }
    .ov img.result { position: absolute; display: block; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; }
    .ov.show-original img.result { visibility: hidden; }
    .status.small { font-size: 11px; padding: 4px 8px; gap: 6px; left: 6px; top: 6px; opacity: .85; }
    .status.small .spin { width: 10px; height: 10px; }
    .pill { position: fixed; right: 16px; bottom: 16px; display: flex; align-items: center; gap: 8px;
      background: rgba(20,22,28,.92); color: #fff; font-size: 13px; padding: 6px 8px 6px 12px;
      border-radius: 999px; box-shadow: 0 4px 16px rgba(0,0,0,.3); }
    .pill .dot { width: 8px; height: 8px; border-radius: 50%; background: #34a853; }
    .pill.busy .dot { background: #fbbc04; animation: blink 1s ease-in-out infinite; }
    @keyframes blink { 50% { opacity: .3; } }
    .pill button { all: unset; cursor: pointer; background: rgba(255,255,255,.12); color: #fff; font-size: 12px;
      padding: 3px 10px; border-radius: 999px; font-family: inherit; }
    .pill button:hover { background: #1a73e8; }
    .ov .shade { position: absolute; inset: 0; background: rgba(0,0,0,.25); }
    .status {
      position: absolute; left: 8px; top: 8px; max-width: calc(100% - 16px);
      display: flex; align-items: center; gap: 8px;
      background: rgba(20,22,28,.88); color: #fff; font-size: 13px; line-height: 1.35;
      padding: 7px 11px; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,.3);
    }
    .status.error { background: rgba(176,32,32,.93); }
    .status.warn { background: rgba(150,100,0,.93); }
    .spin { width: 14px; height: 14px; flex: none; border: 2px solid rgba(255,255,255,.35);
      border-top-color: #fff; border-radius: 50%; animation: spin .8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .bar { position: absolute; right: 6px; top: 6px; display: flex; gap: 4px; pointer-events: auto;
      opacity: .55; transition: opacity .15s; }
    .bar:hover { opacity: 1; }
    .bar button, .bubble button {
      all: unset; cursor: pointer; background: rgba(20,22,28,.85); color: #fff; font-size: 12px;
      padding: 4px 8px; border-radius: 6px; line-height: 1.3; font-family: inherit;
    }
    .bar button:hover { background: #1a73e8; }
    .bar button.on { background: #1a73e8; }

    .sel-icon {
      position: fixed; width: 28px; height: 28px; border-radius: 8px; cursor: pointer;
      background: #1a73e8; color: #fff; display: flex; align-items: center; justify-content: center;
      font: 600 13px/1 "Segoe UI", Arial, sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.3);
      user-select: none; animation: pop .12s ease-out;
    }
    .sel-icon:hover { background: #1558b0; }
    @keyframes pop { from { transform: scale(.6); opacity: 0; } }

    .bubble {
      position: fixed; width: min(420px, calc(100vw - 16px)); max-height: min(60vh, 460px);
      display: flex; flex-direction: column; background: #fff; color: #202124;
      border-radius: 12px; box-shadow: 0 6px 28px rgba(0,0,0,.28); border: 1px solid #e3e3e3;
      font-size: 14px; animation: pop .12s ease-out; overflow: hidden;
    }
    .bubble .hd { display: flex; align-items: center; gap: 6px; padding: 8px 10px;
      border-bottom: 1px solid #eee; background: #f7f8fa; font-size: 12px; color: #5f6368; }
    .bubble .hd .sp { flex: 1; }
    .bubble select { font: inherit; font-size: 12px; border: 1px solid #d0d0d0; border-radius: 6px;
      padding: 2px 4px; background: #fff; color: #202124; }
    .bubble .bd { padding: 10px 12px; overflow: auto; white-space: pre-wrap; line-height: 1.5;
      word-break: break-word; user-select: text; }
    .bubble .bd.loading { color: #5f6368; display: flex; align-items: center; gap: 8px; }
    .bubble .bd.loading .spin { border-color: #ccc; border-top-color: #1a73e8; }
    .bubble .bd.error { color: #b3261e; }
    .bubble .src { padding: 6px 12px 10px; color: #80868b; font-size: 12px; white-space: pre-wrap;
      max-height: 80px; overflow: auto; border-top: 1px dashed #eee; }
    .bubble .hd button { background: transparent; color: #5f6368; padding: 2px 6px; }
    .bubble .hd button:hover { background: #e8eaed; color: #202124; }

    .toast { position: fixed; right: 16px; bottom: 16px; max-width: 360px; background: rgba(20,22,28,.92);
      color: #fff; padding: 10px 14px; border-radius: 10px; font-size: 13px; line-height: 1.4;
      box-shadow: 0 4px 16px rgba(0,0,0,.3); animation: pop .12s ease-out; }

    @media (prefers-color-scheme: dark) {
      .bubble { background: #202124; color: #e8eaed; border-color: #3c4043; }
      .bubble .hd { background: #292a2d; border-color: #3c4043; color: #9aa0a6; }
      .bubble select { background: #303134; color: #e8eaed; border-color: #5f6368; }
      .bubble .src { border-color: #3c4043; color: #9aa0a6; }
      .bubble .hd button:hover { background: #3c4043; color: #fff; }
    }
  `;

  let host = null;
  let root = null;
  function ui() {
    if (!host || !host.isConnected) {
      host = document.createElement('dta-translator-ui');
      host.style.cssText =
        'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
      root = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = CSS;
      root.appendChild(style);
      (document.body || document.documentElement).appendChild(host);
    }
    return root;
  }
  const isOurs = (e) => host && e.composedPath().includes(host);

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  let toastTimer = null;
  let lastWarn = 0;
  function warnOnce(text) {
    if (Date.now() - lastWarn < 30000) return; // không spam khi dịch cả trang
    lastWarn = Date.now();
    toast(text, 6000);
  }
  function toast(text, ms = 4000) {
    const r = ui();
    let t = r.querySelector('.toast');
    if (!t) { t = el('div', 'toast'); t.style.pointerEvents = 'auto'; r.appendChild(t); }
    t.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), ms);
  }

  // ═════════════════════════ DỊCH ẢNH ═════════════════════════

  let lastContextTarget = null;
  document.addEventListener('contextmenu', (e) => { lastContextTarget = e.composedPath()[0]; }, true);

  function findImage(srcUrl) {
    const t = lastContextTarget;
    if (t && t.tagName === 'IMG' && t.isConnected) return t;
    for (const img of document.images) {
      if (img.currentSrc === srcUrl || img.src === srcUrl) return img;
    }
    return null;
  }

  async function getImageDataUrl(img, srcUrl) {
    const url = srcUrl || img.currentSrc || img.src;
    if (!url) throw new Error('Ảnh chưa có địa chỉ (chưa tải xong?)');
    if (url.startsWith('data:')) return url;
    if (url.startsWith('blob:')) return blobToDataUrl(await (await fetch(url)).blob());
    let firstErr;
    try {
      // Gửi kèm Referer của trang: nhiều web truyện chặn ảnh nếu không có Referer đúng
      const r = await send({ type: 'fetchImage', url, referer: location.href });
      if (r && r.ok) return r.dataUrl;
      firstErr = new Error((r && r.error) || 'Không tải được ảnh');
    } catch (e) { firstErr = e; }
    // Dự phòng: vẽ trực tiếp ảnh đang hiển thị (chỉ được nếu ảnh không bị CORS chặn)
    if (img.complete && img.naturalWidth) {
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        return c.toDataURL('image/png');
      } catch (_) { /* tainted canvas */ }
    }
    throw firstErr;
  }

  async function sendOcr(msg) {
    let lastErr;
    for (let i = 0; i < 8; i++) {
      try {
        const r = await send(msg);
        if (r) return r;
      } catch (e) {
        lastErr = e;
        if (!/Receiving end|establish connection/i.test(errMsg(e))) throw e;
      }
      await sleep(300); // offscreen document đang khởi động
    }
    throw lastErr || new Error('Không kết nối được bộ OCR');
  }

  // ─── Overlay đặt chồng lên ảnh ───

  const overlays = new Map(); // HTMLImageElement -> overlay
  const overlaysByJob = new Map();
  let rafId = 0;

  function scrollClipAncestors(node) {
    const list = [];
    let p = node.parentElement;
    while (p && p !== document.documentElement && p !== document.body) {
      const cs = getComputedStyle(p);
      if (/(hidden|auto|scroll|clip)/.test(cs.overflow + cs.overflowX + cs.overflowY)) list.push(p);
      p = p.parentElement;
    }
    return list;
  }

  function createOverlay(img, quiet) {
    const r = ui();
    const box = el('div', 'ov');
    const shade = el('div', 'shade');
    const status = el('div', 'status' + (quiet ? ' small' : ''));
    if (quiet) shade.style.display = 'none';
    box.append(shade, status);
    r.appendChild(box);

    const ov = {
      img, box, quiet, state: 'busy', result: null, blobUrl: null, natW: 0, natH: 0, jobId: null,
      srcAtStart: img.currentSrc || img.src,
      clipAnc: scrollClipAncestors(img), cs: null, csTime: 0,
      setStatus(text, kind) {
        status.className = 'status' + (kind ? ' ' + kind : '') + (quiet ? ' small' : '');
        status.textContent = '';
        if (!kind) status.appendChild(el('div', 'spin'));
        status.appendChild(el('span', null, text));
        status.style.display = '';
        if (!quiet) shade.style.display = kind ? 'none' : '';
      },
      fail(text, kind = 'error') {
        ov.state = 'error';
        ov.setStatus(text, kind);
        status.style.pointerEvents = 'auto';
        status.style.cursor = 'pointer';
        status.title = 'Bấm để đóng';
        status.onclick = () => ov.destroy();
        setTimeout(() => { if (ov.state === 'error') ov.destroy(); }, quiet ? 4000 : 7000);
      },
      showResult(blob, natW, natH) {
        ov.state = 'done';
        ov.natW = natW;
        ov.natH = natH;
        ov.blobUrl = URL.createObjectURL(blob);
        const out = document.createElement('img');
        out.className = 'result';
        out.src = ov.blobUrl;
        box.insertBefore(out, shade);
        ov.result = out;
        status.style.display = 'none';
        shade.style.display = 'none';
        const bar = el('div', 'bar');
        const bToggle = el('button', null, 'Gốc');
        bToggle.title = 'Bật/tắt xem ảnh gốc';
        bToggle.onclick = () => { box.classList.toggle('show-original'); bToggle.classList.toggle('on'); };
        const bDown = el('button', null, '⤓');
        bDown.title = 'Tải ảnh đã dịch';
        bDown.onclick = () => {
          const a = document.createElement('a');
          a.href = ov.blobUrl;
          a.download = 'anh-da-dich.png';
          a.click();
        };
        const bClose = el('button', null, '✕');
        bClose.title = 'Bỏ bản dịch';
        bClose.onclick = () => ov.destroy();
        bar.append(bToggle, bDown, bClose);
        box.appendChild(bar);
        ov.update();
      },
      destroy() {
        box.remove();
        if (overlays.get(img) === ov) overlays.delete(img);
        if (ov.jobId) overlaysByJob.delete(ov.jobId);
        if (ov.blobUrl) URL.revokeObjectURL(ov.blobUrl);
        ov.state = 'destroyed';
      },
      update() {
        if (!img.isConnected) { ov.destroy(); return; }
        // Trang đổi ảnh khác vào cùng thẻ <img> (trình đọc truyện hay làm vậy) → bỏ bản dịch cũ
        if (ov.state === 'done' && (img.currentSrc || img.src) !== ov.srcAtStart) {
          ov.destroy();
          if (pageMode.active) pageMode.observe(img);
          return;
        }
        const rect = img.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2 || rect.bottom < -50 || rect.top > innerHeight + 50) {
          box.style.display = 'none';
          return;
        }
        box.style.display = '';
        const now = Date.now();
        if (!ov.cs || now - ov.csTime > 1000) {
          const s = getComputedStyle(img);
          ov.cs = {
            bl: parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft),
            bt: parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop),
            br: parseFloat(s.borderRightWidth) + parseFloat(s.paddingRight),
            bb: parseFloat(s.borderBottomWidth) + parseFloat(s.paddingBottom),
            fit: s.objectFit, opacity: s.opacity,
          };
          ov.clipAnc = scrollClipAncestors(img);
          ov.csTime = now;
        }
        const cs = ov.cs;
        const cx = rect.left + cs.bl;
        const cy = rect.top + cs.bt;
        const cw = Math.max(0, rect.width - cs.bl - cs.br);
        const chh = Math.max(0, rect.height - cs.bt - cs.bb);
        box.style.left = cx + 'px';
        box.style.top = cy + 'px';
        box.style.width = cw + 'px';
        box.style.height = chh + 'px';
        box.style.opacity = cs.opacity;

        // Cắt theo các phần tử cha có overflow (carousel, khung cuộn…)
        let L = cx, T = cy, R = cx + cw, B = cy + chh;
        for (const a of ov.clipAnc) {
          const ar = a.getBoundingClientRect();
          L = Math.max(L, ar.left); T = Math.max(T, ar.top); R = Math.min(R, ar.right); B = Math.min(B, ar.bottom);
        }
        if (R <= L || B <= T) { box.style.display = 'none'; return; }
        box.style.clipPath = `inset(${T - cy}px ${cx + cw - R}px ${cy + chh - B}px ${L - cx}px)`;

        if (ov.result) {
          // Hỗ trợ object-fit: contain / cover / fill
          const nw = img.naturalWidth || ov.natW;
          const nh = img.naturalHeight || ov.natH;
          let dw = cw, dh = chh;
          const fit = cs.fit;
          if (fit === 'contain' || fit === 'scale-down' || fit === 'cover') {
            const s = fit === 'cover' ? Math.max(cw / nw, chh / nh) : Math.min(cw / nw, chh / nh);
            const s2 = fit === 'scale-down' ? Math.min(1, s) : s;
            dw = nw * s2; dh = nh * s2;
          } else if (fit === 'none') {
            dw = nw; dh = nh;
          }
          const st = ov.result.style;
          st.width = dw + 'px';
          st.height = dh + 'px';
          st.left = (cw - dw) / 2 + 'px';
          st.top = (chh - dh) / 2 + 'px';
        }
      },
    };
    overlays.set(img, ov);
    ov.update();
    startLoop();
    return ov;
  }

  function startLoop() {
    if (rafId) return;
    const tick = () => {
      if (!overlays.size) { rafId = 0; return; }
      for (const ov of [...overlays.values()]) ov.update();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  // ─── Vẽ bản dịch ───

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

  function wrapText(ctx, text, maxW, charMode) {
    const out = [];
    for (const para of text.split('\n')) {
      const tokens = charMode ? Array.from(para) : para.split(/(\s+)/).filter((t) => t !== '');
      let line = '';
      for (const tok of tokens) {
        const test = line + tok;
        if (ctx.measureText(test).width <= maxW || !line.trim()) {
          if (!line.trim() && ctx.measureText(tok).width > maxW) {
            // từ quá dài → cắt theo ký tự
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

  function layoutText(ctx, text, maxW, maxH, startSize, charMode, weight) {
    let size = Math.max(8, startSize);
    let best = null;
    while (size >= 7) {
      ctx.font = `${weight} ${size}px ${FONT}`;
      const lines = wrapText(ctx, text, maxW, charMode);
      const lh = size * 1.18;
      const widest = Math.max(0, ...lines.map((l) => ctx.measureText(l).width));
      best = { size, lines, lh, height: lines.length * lh, width: widest, weight };
      if (best.height <= maxH) return best;
      size -= Math.max(0.5, size * 0.07);
    }
    return best; // tràn: sẽ nới rộng vùng nền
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
    const layout = layoutText(ctx, text, maxW, maxH, Math.min(lineH * 1.0, maxH), charMode, weight);
    const erase = b.lines.map((l) => clampBox(
      { x0: l.bbox.x0 - pad, y0: l.bbox.y0 - pad, x1: l.bbox.x1 + pad, y1: l.bbox.y1 + pad }, inner));
    // Bản dịch tràn khỏi vùng chữ gốc → xoá thêm phần nền nó sẽ đè lên (vẫn trong lòng bong bóng)
    const textBox = {
      x0: (area.x0 + area.x1) / 2 - layout.width / 2 - 2,
      x1: (area.x0 + area.x1) / 2 + layout.width / 2 + 2,
      y0: (area.y0 + area.y1) / 2 - layout.height / 2 - 1,
      y1: (area.y0 + area.y1) / 2 + layout.height / 2 + 1,
    };
    erase.push(clampBox(textBox, inner));
    return { erase, box: area, ring, complex: false, fg, align: 'center', layout, innerPad: 0 };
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
    const startSize = Math.min(lineH * 0.85, maxH);
    let layout = layoutText(ctx, text, Math.max(10, bw - innerPad * 2), maxH, startSize, charMode, weight);
    let ring = sampleRing(px, W, H, { x0: box.x0 - 2, y0: box.y0 - 2, x1: box.x1 + 2, y1: box.y1 + 2 });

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
      if (wider.size > layout.size * 1.1 && ringW.std <= Math.max(30, ring.std * 1.3)) {
        layout = wider;
        box = nb;
        ring = ringW;
      }
    }

    const complex = ring.std > 30;
    let fg = estimateTextColor(px, W, b.lines, ring.color);
    if (!fg || dist(fg, ring.color) < 90 || complex) {
      fg = lum(ring.color) > 140 ? [17, 17, 17] : [255, 255, 255];
    }

    // Tràn → nới vùng nền theo chiều dọc
    if (layout.height > maxH) {
      const extra = (layout.height - maxH) / 2 + 2;
      box.y0 = Math.max(0, box.y0 - extra);
      box.y1 = Math.min(H, box.y1 + extra);
    }
    return { erase: [box], box, ring, complex, fg, align, layout, innerPad };
  }

  async function renderTranslated(dataUrl, ocr, translations, targetLang) {
    const image = await loadImg(dataUrl);
    const W = ocr.width, H = ocr.height;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, W, H);
    const px = ctx.getImageData(0, 0, W, H).data;
    const charMode = /^(ja|zh)/.test(targetLang);

    const items = [];
    ocr.blocks.forEach((b, i) => {
      const text = (translations[i] || '').trim();
      if (!text) return;
      items.push(b.bubble ? planBubble(ctx, px, W, H, b, text, charMode) : planFree(ctx, px, W, H, b, text, charMode));
    });

    // 1) Xoá chữ gốc
    for (const it of items) {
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
      if (complex) {
        ctx.shadowColor = lum(fg) > 128 ? 'rgba(0,0,0,.6)' : 'rgba(255,255,255,.6)';
        ctx.shadowBlur = Math.max(2, layout.size * 0.15);
      } else {
        ctx.shadowBlur = 0;
        ctx.shadowColor = 'transparent';
      }
      const h = box.y1 - box.y0;
      const startY = box.y0 + (h - layout.height) / 2 + layout.lh / 2;
      const x = align === 'center' ? (box.x0 + box.x1) / 2 : box.x0 + innerPad;
      layout.lines.forEach((line, i) => ctx.fillText(line, x, startY + i * layout.lh));
    }
    ctx.shadowBlur = 0;
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Không xuất được ảnh'))), 'image/png'));
  }

  // Chữ IN HOA toàn bộ (kiểu truyện tranh) → chữ thường có viết hoa đầu câu: Google dịch chuẩn hơn
  function normalizeCaps(t) {
    const letters = t.match(/\p{L}/gu) || [];
    if (letters.length < 3) return t;
    const upper = letters.filter((c) => c !== c.toLowerCase() && c === c.toUpperCase()).length;
    if (upper / letters.length < 0.8) return t;
    return t.toLowerCase()
      .replace(/(^|[.!?…]\s+)(\p{L})/gu, (_, p, c) => p + c.toUpperCase())
      .replace(/\bi\b/g, 'I');
  }

  /**
   * Dịch 1 ảnh. quiet = chế độ dịch cả trang: không che ảnh khi đang xử lý, ảnh không có chữ thì bỏ qua lặng lẽ.
   * Trả về 'done' | 'empty' | 'error' | 'skipped'.
   */
  async function translateImageEl(img, { srcUrl, quiet = false } = {}) {
    const existing = overlays.get(img);
    if (existing) {
      if (existing.state === 'busy') return 'skipped';
      existing.destroy();
    }
    const ov = createOverlay(img, quiet);
    ov.setStatus(quiet ? 'Đang dịch…' : 'Đang tải ảnh…');
    try {
      const dataUrl = await getImageDataUrl(img, srcUrl);
      if (!quiet) ov.setStatus('Đang khởi động OCR…');
      await send({ type: 'ensureOffscreen' });
      const jobId = Math.random().toString(36).slice(2);
      ov.jobId = jobId;
      overlaysByJob.set(jobId, ov);
      const ocr = await sendOcr({ target: 'offscreen', type: 'ocr', dataUrl, langs: settings.ocrLangs, jobId });
      if (ov.state === 'destroyed') return 'skipped';
      if (!ocr.ok) throw new Error(ocr.error);
      if (!ocr.blocks.length) {
        if (quiet) { ov.destroy(); return 'empty'; }
        ov.fail('Không tìm thấy chữ trong ảnh. Hãy chọn đúng "ngôn ngữ trong ảnh" ở popup extension.', 'warn');
        return 'empty';
      }
      if (!quiet) ov.setStatus(`Đang dịch ${ocr.blocks.length} đoạn…`);
      const tr = await send({ type: 'translate', texts: ocr.blocks.map((b) => normalizeCaps(b.text)), ocrLangs: settings.ocrLangs });
      if (ov.state === 'destroyed') return 'skipped';
      if (!tr || !tr.ok) throw new Error((tr && tr.error) || 'Dịch thất bại');
      if (tr.warning) warnOnce(tr.warning);
      const blob = await renderTranslated(dataUrl, ocr, tr.translations, tr.targetLang);
      if (ov.state === 'destroyed') return 'skipped';
      ov.showResult(blob, ocr.width, ocr.height);
      return 'done';
    } catch (e) {
      console.warn('[Dịch ảnh]', e);
      if (ov.state !== 'destroyed') ov.fail('Lỗi: ' + errMsg(e));
      return 'error';
    }
  }

  async function translateImage(srcUrl) {
    const img = findImage(srcUrl);
    if (!img) { toast('Không tìm thấy ảnh này trên trang.'); return; }
    await translateImageEl(img, { srcUrl });
  }

  // ─── Chế độ dịch cả trang (truyện tranh) ───

  const pageMode = {
    active: false,
    io: null,
    mo: null,
    queue: new Set(),
    seen: new WeakMap(), // img -> src đã xử lý
    running: 0,
    done: 0,
    total: 0,
    pill: null,

    isCandidate(img) {
      if (!img.isConnected) return false;
      const nw = img.naturalWidth, nh = img.naturalHeight;
      if (!nw || !nh) return false;
      if (nw < 200 || nh < 150 || nw * nh < 90000) return false; // icon, avatar, quảng cáo nhỏ
      const r = img.getBoundingClientRect();
      return r.width >= 150 && r.height >= 100;
    },

    observe(img) {
      if (!this.active || !this.io) return;
      this.io.unobserve(img);
      this.io.observe(img);
    },

    consider(img) {
      const src = img.currentSrc || img.src;
      if (!src || this.seen.get(img) === src || this.queue.has(img) || overlays.has(img)) return;
      if (!img.complete || !img.naturalWidth) {
        img.addEventListener('load', () => this.consider(img), { once: true });
        return;
      }
      if (!this.isCandidate(img)) return;
      this.queue.add(img);
      this.total++;
      this.updatePill();
      this.pump();
    },

    // Lấy ảnh gần màn hình nhất trước
    next() {
      let best = null, bestD = Infinity;
      const mid = innerHeight / 2;
      for (const img of this.queue) {
        if (!img.isConnected) { this.queue.delete(img); this.total--; continue; }
        const r = img.getBoundingClientRect();
        const d = r.bottom < 0 ? -r.bottom + mid : r.top > innerHeight ? r.top - innerHeight + mid : 0;
        if (d < bestD) { bestD = d; best = img; }
      }
      return best;
    },

    pump() {
      while (this.active && this.running < 2 && this.queue.size) {
        const img = this.next();
        if (!img) break;
        this.queue.delete(img);
        this.seen.set(img, img.currentSrc || img.src);
        this.running++;
        translateImageEl(img, { quiet: true }).finally(() => {
          this.running--;
          this.done++;
          this.updatePill();
          this.pump();
        });
      }
    },

    start() {
      if (this.active) return;
      this.active = true;
      this.done = 0;
      this.total = 0;
      this.io = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) this.consider(e.target);
      }, { rootMargin: '1500px 0px 1500px 0px' });
      for (const img of document.images) this.io.observe(img);
      this.mo = new MutationObserver((muts) => {
        for (const m of muts) {
          if (m.type === 'attributes' && m.target.tagName === 'IMG') {
            this.observe(m.target);
            continue;
          }
          for (const n of m.addedNodes) {
            if (n.nodeType !== 1) continue;
            if (n.tagName === 'IMG') this.io.observe(n);
            else if (n.querySelectorAll) n.querySelectorAll('img').forEach((i) => this.io.observe(i));
          }
        }
      });
      this.mo.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset'],
      });
      this.updatePill();
    },

    stop(removeOverlays) {
      this.active = false;
      if (this.io) this.io.disconnect();
      if (this.mo) this.mo.disconnect();
      this.io = this.mo = null;
      this.queue.clear();
      this.seen = new WeakMap();
      if (removeOverlays) for (const ov of [...overlays.values()]) ov.destroy();
      if (this.pill) { this.pill.remove(); this.pill = null; }
    },

    status() {
      return { active: this.active, done: this.done, total: this.total };
    },

    updatePill() {
      if (!this.active) {
        if (this.pill) { this.pill.remove(); this.pill = null; }
        return;
      }
      if (window !== window.top && this.total === 0) return; // iframe không có ảnh → không hiện thanh
      if (!this.pill) {
        const r = ui();
        this.pill = el('div', 'pill');
        this.pill.style.pointerEvents = 'auto';
        const label = el('span', 'lbl');
        const bStop = el('button', null, 'Dừng');
        bStop.title = 'Dừng dịch và bỏ các bản dịch';
        bStop.onclick = () => this.stop(true);
        const bHide = el('button', null, '–');
        bHide.title = 'Ẩn thanh này (vẫn tiếp tục dịch)';
        bHide.onclick = () => { this.pill.style.display = 'none'; };
        this.pill.append(el('span', 'dot'), label, bStop, bHide);
        r.appendChild(this.pill);
      }
      const busy = this.done < this.total;
      this.pill.classList.toggle('busy', busy);
      this.pill.querySelector('.lbl').textContent = this.total
        ? `Dịch trang: ${this.done}/${this.total} ảnh`
        : 'Dịch trang: đang tìm ảnh…';
    },
  };

  function topHostname() {
    try {
      const anc = location.ancestorOrigins;
      if (anc && anc.length) return new URL(anc[anc.length - 1]).hostname;
    } catch (_) { /* ignore */ }
    return location.hostname;
  }

  // Tự động dịch trên các trang đã bật
  chrome.storage.sync.get({ autoSites: [] }).then(({ autoSites }) => {
    if (Array.isArray(autoSites) && autoSites.includes(topHostname())) pageMode.start();
  }).catch(() => {});

  // ═════════════════════════ DỊCH VĂN BẢN BÔI ĐEN ═════════════════════════

  let selIcon = null;
  let bubble = null;

  function getSelectionInfo() {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && /^(text|search|url|email|)$/i.test(ae.type)))) {
      try {
        const t = ae.value.substring(ae.selectionStart, ae.selectionEnd);
        if (t.trim()) return { text: t, rect: ae.getBoundingClientRect() };
      } catch (_) { /* input không hỗ trợ selection */ }
    }
    const sel = window.getSelection();
    const text = sel ? sel.toString() : '';
    if (!text.trim() || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const rects = range.getClientRects();
    const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    return { text, rect, full: range.getBoundingClientRect() };
  }

  function hideIcon() { if (selIcon) { selIcon.remove(); selIcon = null; } }
  function hideBubble() { if (bubble) { bubble.remove(); bubble = null; } }

  function showIcon(info) {
    hideIcon();
    const r = ui();
    selIcon = el('div', 'sel-icon', 'Dịch');
    selIcon.style.fontSize = '11px';
    selIcon.style.width = '36px';
    selIcon.style.pointerEvents = 'auto';
    const x = Math.min(window.innerWidth - 44, Math.max(4, info.rect.right + 4));
    const y = Math.min(window.innerHeight - 34, Math.max(4, info.rect.bottom + 6));
    selIcon.style.left = x + 'px';
    selIcon.style.top = y + 'px';
    selIcon.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    selIcon.addEventListener('click', (e) => {
      e.stopPropagation();
      hideIcon();
      showBubble(info.text, info.full || info.rect);
    });
    r.appendChild(selIcon);
  }

  function positionBubble(anchor) {
    const bw = bubble.offsetWidth, bh = bubble.offsetHeight;
    let x = anchor.left;
    let y = anchor.bottom + 8;
    if (y + bh > window.innerHeight - 8) y = Math.max(8, anchor.top - bh - 8);
    x = Math.min(window.innerWidth - bw - 8, Math.max(8, x));
    bubble.style.left = x + 'px';
    bubble.style.top = y + 'px';
  }

  async function showBubble(text, anchor, targetLang) {
    hideBubble();
    hideIcon();
    const r = ui();
    const tl = targetLang || settings.targetLang;
    bubble = el('div', 'bubble');
    bubble.style.pointerEvents = 'auto';

    const hd = el('div', 'hd');
    const from = el('span', null, 'Tự nhận diện →');
    const sel = document.createElement('select');
    for (const [code, name] of LANGS) {
      const o = document.createElement('option');
      o.value = code; o.textContent = name;
      if (code === tl) o.selected = true;
      sel.appendChild(o);
    }
    sel.onchange = () => showBubble(text, anchor, sel.value);
    const sp = el('span', 'sp');
    const bCopy = el('button', null, 'Sao chép');
    const bClose = el('button', null, '✕');
    bClose.onclick = hideBubble;
    hd.append(from, sel, sp, bCopy, bClose);

    const bd = el('div', 'bd loading');
    bd.append(el('div', 'spin'), el('span', null, 'Đang dịch…'));
    const src = el('div', 'src', text.length > 400 ? text.slice(0, 400) + '…' : text);
    bubble.append(hd, bd, src);
    r.appendChild(bubble);
    positionBubble(anchor);
    const myBubble = bubble;

    try {
      const res = await send({ type: 'translate', text: text.trim(), targetLang: tl });
      if (bubble !== myBubble) return;
      if (!res || !res.ok) throw new Error((res && res.error) || 'Dịch thất bại');
      const out = res.translations[0];
      bd.className = 'bd';
      bd.textContent = out;
      from.textContent = langName(res.detected) + (res.engine === 'ollama' ? ' (AI máy)' : '') + ' →';
      if (res.warning) warnOnce(res.warning);
      bCopy.onclick = async () => {
        try { await navigator.clipboard.writeText(out); bCopy.textContent = 'Đã chép ✓'; }
        catch (_) { bCopy.textContent = 'Không chép được'; }
        setTimeout(() => { bCopy.textContent = 'Sao chép'; }, 1500);
      };
      positionBubble(anchor);
    } catch (e) {
      if (bubble !== myBubble) return;
      bd.className = 'bd error';
      bd.textContent = 'Lỗi: ' + errMsg(e);
    }
  }

  document.addEventListener('mousedown', (e) => {
    if (isOurs(e)) return;
    hideIcon();
    hideBubble();
  }, true);

  document.addEventListener('mouseup', (e) => {
    if (e.button !== 0 || isOurs(e)) return;
    if (settings.selectionMode === 'off') return;
    setTimeout(() => {
      const info = getSelectionInfo();
      if (!info) return;
      const t = info.text.trim();
      if (t.length < 1 || t.length > 5000) return;
      if (settings.selectionMode === 'instant') showBubble(info.text, info.full || info.rect);
      else showIcon(info);
    }, 10);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { hideIcon(); hideBubble(); }
  }, true);

  window.addEventListener('scroll', hideIcon, { passive: true, capture: true });

  // ═════════════════════════ Nhận lệnh từ background ═════════════════════════

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;
    switch (msg.type) {
      case 'ping':
        sendResponse({ ok: true });
        return false;
      case 'translateImage':
        translateImage(msg.srcUrl);
        sendResponse({ ok: true });
        return false;
      case 'pageMode': {
        if (msg.action === 'start') pageMode.start();
        else if (msg.action === 'stop') pageMode.stop(true);
        else if (msg.action === 'toggle') {
          if (pageMode.active) pageMode.stop(true); else pageMode.start();
        }
        // Chỉ frame chính trả lời để popup nhận đúng trạng thái
        if (window === window.top) sendResponse({ ok: true, ...pageMode.status(), host: topHostname() });
        return false;
      }
      case 'translateSelection': {
        const info = getSelectionInfo();
        const text = (info && info.text) || msg.text;
        if (text && text.trim()) {
          const anchor = (info && (info.full || info.rect)) ||
            { left: window.innerWidth / 2 - 210, right: window.innerWidth / 2, top: 80, bottom: 80 };
          showBubble(text, anchor);
        }
        sendResponse({ ok: true });
        return false;
      }
      case 'ocrProgress': {
        const ov = overlaysByJob.get(msg.jobId);
        if (ov && ov.state === 'busy') {
          const pct = typeof msg.progress === 'number' && msg.progress > 0 && msg.progress < 1
            ? ' ' + Math.round(msg.progress * 100) + '%' : '';
          ov.setStatus(msg.status + pct);
        }
        return false;
      }
      default:
        return false;
    }
  });
})();
