(() => {
  if (window.__dtaContentLoaded) return;
  window.__dtaContentLoaded = true;

  // ═════════════════════════ Cài đặt ═════════════════════════

  const DEFAULTS = { targetLang: 'vi', ocrLangs: ['eng'], selectionMode: 'icon', fontSize: 0 }; // fontSize 0 = tự động
  let settings = { ...DEFAULTS };
  chrome.storage.sync.get(DEFAULTS).then((s) => {
    settings = { ...DEFAULTS, ...s };
    // Mã ngôn ngữ OCR không còn hỗ trợ (vd 'vie' lưu từ bản cũ) → bỏ; hết thì dùng tiếng Anh
    const ok = (settings.ocrLangs || []).filter((c) => c !== 'vie').map((c) => (c === 'jpn_vert' ? 'jpn' : c)); // Nhật dọc đã gộp vào jpn
    settings.ocrLangs = ok.length ? ok : ['eng'];
  }).catch(() => {});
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
  let viewOriginal = false; // true = đang xem bản gốc (ảnh + văn bản), đổi qua setView()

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

  // ═════════════════════════ UI gốc (Shadow DOM) ═════════════════════════

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, Roboto, "Noto Sans", sans-serif; }
    .ov { position: fixed; pointer-events: none; overflow: hidden; }
    .ov img.result { position: absolute; display: block; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; }
    .ov.show-original img.result { visibility: hidden; }
    .ov.show-original .bar button:first-child { background: #6366f1; }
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

    /* ── Bảng điều khiển bám mép màn hình (dock) ── */
    .dock-tab, .dock-panel {
      /* Cùng bảng màu với popup */
      --d-bg: #ffffff; --d-fg: #18181b; --d-muted: #71717a; --d-line: #e4e4e7; --d-strong: #d4d4d8; --d-field: #ffffff;
      --d-hover: #f4f4f5; --d-accent: #4f46e5; --d-accent-hover: #4338ca; --d-accent-soft: #eef2ff;
      --d-bad: #dc2626; --d-bad-soft: #fef2f2;
    }
    .dock-tab {
      position: fixed; width: 22px; height: 46px; pointer-events: auto; cursor: pointer; user-select: none; touch-action: none;
      display: flex; align-items: center; justify-content: center; color: #fff; background: var(--d-accent);
      box-shadow: 0 4px 14px rgba(15,23,42,.22); opacity: .88;
      transition: opacity .15s, right .28s cubic-bezier(.22,.8,.3,1), left .28s cubic-bezier(.22,.8,.3,1);
    }
    .dock-tab.right { border-radius: 10px 0 0 10px; }
    .dock-tab.left { border-radius: 0 10px 10px 0; }
    .dock-tab:hover, .dock-tab.open { opacity: 1; }
    .dock-tab.dragging { cursor: grabbing; transition: none; opacity: 1; border-radius: 10px; }
    .dock-tab svg { width: 16px; height: 16px; pointer-events: none; transition: transform .15s; }
    .dock-tab.flip svg { transform: rotate(180deg); }
    .dock-tab .badge { position: absolute; top: 5px; width: 8px; height: 8px; border-radius: 50%;
      background: #22c55e; box-shadow: 0 0 0 2px var(--d-accent); display: none; }
    .dock-tab.right .badge { left: 5px; }
    .dock-tab.left .badge { right: 5px; }
    .dock-tab.active .badge { display: block; }
    .dock-tab.busy .badge { background: #f59e0b; animation: blink 1s ease-in-out infinite; }

    .dock-panel {
      position: fixed; width: 264px; pointer-events: auto; padding: 14px; border-radius: 14px;
      background: var(--d-bg); color: var(--d-fg); border: 1px solid var(--d-line); font-size: 13px; line-height: 1.4;
      box-shadow: 0 12px 32px rgba(15,23,42,.14), 0 2px 6px rgba(15,23,42,.06);
      max-height: calc(100vh - 16px); overflow: auto; transition: transform .28s cubic-bezier(.22,.8,.3,1);
    }
    /* Thu vào: trượt ra ngoài mép màn hình (cùng nhịp với mũi tên) */
    .dock-panel.right.closed { transform: translateX(100%); }
    .dock-panel.left.closed { transform: translateX(-100%); }
    /* Bảng dính sát mép màn hình: chỉ bo góc phía trong */
    .dock-panel.right { border-radius: 14px 0 0 14px; border-right: 0; }
    .dock-panel.left { border-radius: 0 14px 14px 0; border-left: 0; }
    .dock-panel .tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .dock-panel .tg { all: unset; box-sizing: border-box; display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
      min-width: 0; padding: 10px; cursor: pointer; font-family: inherit; border: 1px solid var(--d-strong); border-radius: 10px;
      background: var(--d-field); transition: border-color .15s, background .15s, box-shadow .15s; }
    .dock-panel .tg:hover:not(:disabled) { border-color: var(--d-accent); }
    .dock-panel .tg:disabled { cursor: default; opacity: .55; }
    .dock-panel .tg.on:disabled { opacity: 1; }
    .dock-panel .tg .ic { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; margin-bottom: 6px;
      background: var(--d-accent-soft); color: var(--d-accent); }
    .dock-panel .tg .ic svg { width: 16px; height: 16px; }
    .dock-panel .tg .tx { display: flex; flex-direction: column; min-width: 0; max-width: 100%; }
    .dock-panel .tg b { font-weight: 600; font-size: 13px; white-space: nowrap; }
    .dock-panel .tg small { color: var(--d-muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dock-panel .tg.on { background: var(--d-accent); border-color: var(--d-accent); color: #fff; }
    .dock-panel .tg.on .ic { background: rgba(255,255,255,.2); color: #fff; }
    .dock-panel .tg.on small { color: rgba(255,255,255,.88); font-weight: 600; }
    .dock-panel .tg.selected { border-color: var(--d-accent); box-shadow: 0 0 0 1px var(--d-accent); background: var(--d-accent-soft); }
    .dock-panel .tg.on.selected { background: var(--d-accent); }
    .dock-panel .go { all: unset; box-sizing: border-box; display: block; width: 100%; margin-top: 10px; padding: 9px 13px;
      border-radius: 10px; text-align: center; cursor: pointer; font-family: inherit; font-size: 13px; font-weight: 600;
      border: 1px solid var(--d-accent); background: var(--d-accent); color: #fff; transition: background .15s, border-color .15s; }
    .dock-panel .go:hover:not(:disabled) { background: var(--d-accent-hover); border-color: var(--d-accent-hover); }
    .dock-panel .go[disabled] { opacity: .5; cursor: default; }
    .dock-panel .go.stop { background: var(--d-bad-soft); border-color: color-mix(in srgb, var(--d-bad) 45%, transparent); color: var(--d-bad); }
    .dock-panel .go.stop:hover { background: var(--d-bad-soft); border-color: var(--d-bad); }
    .dock-panel .fields { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 8px; margin-top: 14px;
      padding-top: 12px; border-top: 1px solid var(--d-line); }
    .dock-panel .fld { display: block; min-width: 0; }
    .dock-panel .wide { grid-column: 1 / -1; }
    .dock-panel .pair { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 6px; align-items: end; }
    .dock-panel .arr { display: block; width: 14px; height: 14px; margin-bottom: 11px; color: var(--d-muted); }
    .dock-panel .arr svg { display: block; width: 100%; height: 100%; }
    .dock-panel .lbl { display: block; margin: 0 0 5px; font-size: 12px; font-weight: 600; color: var(--d-fg); }
    .dock-panel .fields > label.lbl { margin-top: 2px; }
    .dock-panel select {
      all: unset; box-sizing: border-box; display: block; width: 100%; height: 36px; padding: 0 26px 0 10px; border-radius: 10px;
      cursor: pointer; border: 1px solid var(--d-strong); background-color: var(--d-field); color: var(--d-fg);
      font-family: inherit; font-size: 13px; font-weight: 500; line-height: 34px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      transition: border-color .15s, box-shadow .15s;
      background-image: linear-gradient(45deg, transparent 50%, var(--d-muted) 50%), linear-gradient(135deg, var(--d-muted) 50%, transparent 50%);
      background-position: calc(100% - 15px) 52%, calc(100% - 10px) 52%; background-size: 5px 5px; background-repeat: no-repeat;
    }
    .dock-panel select:hover:not(:disabled) { border-color: var(--d-accent); }
    .dock-panel select:focus-visible { border-color: var(--d-accent); box-shadow: 0 0 0 3px var(--d-accent-soft); }
    .dock-panel select:disabled { cursor: default; color: var(--d-muted); background-color: var(--d-hover); border-color: var(--d-line);
      background-image: none; padding-right: 10px; }
    .dock-panel select.need { border-color: #f59e0b; box-shadow: 0 0 0 3px rgba(245,158,11,.2); }
    .dock-panel select option { color: #1d1f24; background: #fff; }
    .dock-panel .range { display: flex; flex-direction: column; gap: 2px; }
    .dock-panel input[type=range] { width: 100%; margin: 4px 0 0; accent-color: var(--d-accent); cursor: pointer; }
    .dock-panel .ticks { display: flex; justify-content: space-between; font-size: 11px; color: var(--d-muted); }
    .dock-panel .ticks .cur { color: var(--d-accent); font-weight: 600; }
    .dock-panel .foot { display: flex; justify-content: center; margin-top: 12px; }
    .dock-panel .link { all: unset; cursor: pointer; color: var(--d-muted); font-size: 11.5px; font-family: inherit;
      text-decoration: underline; text-underline-offset: 2px; }
    .dock-panel .link:hover { color: var(--d-fg); }

    @media (prefers-color-scheme: dark) {
      .dock-tab, .dock-panel { --d-bg: #18181b; --d-fg: #f4f4f5; --d-muted: #a1a1aa; --d-line: #2c2c31; --d-strong: #3a3a40;
        --d-field: #1f1f23; --d-hover: #232328; --d-accent: #818cf8; --d-accent-hover: #a5b4fc; --d-accent-soft: #23244a;
        --d-bad-soft: #2a1515; }
      .dock-tab { color: #111; }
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

  // ─── Trang truyện vẽ trên <canvas> (trình đọc GigaViewer: comic-days, shonenjumpplus, comic-action, tonarinoyj…) ───
  // Ảnh gốc bị xáo thành lưới 4×4 ô; trình đọc ráp lại rồi vẽ lên <canvas> thay vì dùng <img>.
  // Các hàm dưới đây cho phép mọi chỗ xử lý ảnh dùng chung cho cả <img> lẫn <canvas>.

  const isCanvas = (el) => !!el && el.tagName === 'CANVAS';
  const natW = (el) => (isCanvas(el) ? el.width : el.naturalWidth);
  const natH = (el) => (isCanvas(el) ? el.height : el.naturalHeight);
  const srcOf = (el) => (isCanvas(el) ? `canvas:${el.width}x${el.height}` : el.currentSrc || el.src || '');

  const giga = {
    _el: null, _val: null, _pages: null,

    /** Các trang truyện (ảnh gốc đã xáo) theo thứ tự; null = trang này không dùng GigaViewer. */
    pages() {
      const el = document.getElementById('episode-json');
      const val = el && el.dataset.value;
      if (!val) return null;
      if (el !== this._el || val !== this._val) {
        this._el = el; this._val = val; this._pages = [];
        try {
          const d = JSON.parse(val);
          const all = (((d.readableProduct || {}).pageStructure || {}).pages) || [];
          this._pages = all.filter((p) => p.type === 'main' && p.src);
        } catch (_) { /* JSON lạ → coi như không có trang */ }
      }
      return this._pages;
    },
    get active() { return !!this.pages(); },

    /** Canvas đã được trình đọc vẽ trang lên chưa (canvas mới tạo thì trong suốt). */
    drawn(c) {
      if (!c.width || !c.height) return false;
      try {
        const t = document.createElement('canvas');
        t.width = t.height = 8;
        const x = t.getContext('2d');
        x.drawImage(c, 0, 0, 8, 8);
        const d = x.getImageData(0, 0, 8, 8).data;
        for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
        return false;
      } catch (_) {
        return true; // canvas khác nguồn: không kiểm được, coi như đã vẽ
      }
    },

    async dataUrl(c) {
      try {
        return c.toDataURL('image/png');
      } catch (_) { /* canvas khác nguồn → tự tải ảnh gốc rồi ráp lại */ }
      const page = this.pageFor(c);
      if (!page) throw new Error('Không đọc được trang truyện vẽ trên canvas');
      const r = await send({ type: 'fetchImage', url: page.src, referer: location.href });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Không tải được ảnh gốc của trang truyện');
      return this.unscramble(r.dataUrl);
    },

    /** Đoán ảnh gốc của canvas theo thứ tự xuất hiện trong trang (chỉ dùng khi không đọc thẳng được canvas). */
    pageFor(c) {
      const pages = this.pages() || [];
      // Ưu tiên canvas nằm trong khung trang của trình đọc (bỏ qua canvas khác trên trang)
      let list = [...document.querySelectorAll('.js-page-area canvas, .page-area canvas')];
      if (!list.includes(c)) list = [...document.querySelectorAll('canvas')];
      list = list.filter((x) => x.width >= 200 && x.height >= 150);
      const i = list.indexOf(c);
      return i >= 0 && i < pages.length ? pages[i] : null;
    },

    /** Ráp lại ảnh bị xáo: lưới 4×4 ô (cạnh ô là bội số của 8) bị đổi chỗ theo đường chéo; phần dư giữ nguyên. */
    async unscramble(dataUrl) {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const w = img.naturalWidth, h = img.naturalHeight, N = 4;
      const cw = Math.floor(w / (N * 8)) * 8, ch = Math.floor(h / (N * 8)) * 8;
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      for (let e = 0; e < N * N; e++) {
        const n = (e % N) * N + Math.floor(e / N);
        x.drawImage(img, (e % N) * cw, Math.floor(e / N) * ch, cw, ch, (n % N) * cw, Math.floor(n / N) * ch, cw, ch);
      }
      return c.toDataURL('image/png');
    },
  };

  async function getImageDataUrl(img, srcUrl) {
    if (isCanvas(img)) return giga.dataUrl(img);
    const url = srcUrl || img.currentSrc || img.src;
    if (!url) throw new Error('Ảnh chưa có địa chỉ (chưa tải xong?)');
    if (url.startsWith('data:')) return url;
    let firstErr;
    if (url.startsWith('blob:')) {
      // Web truyện mã hoá ảnh (MangaPlus…) giải mã rồi gắn blob: URL, sau đó thường revoke ngay →
      // fetch lỗi "Failed to fetch" dù ảnh vẫn hiển thị. Ảnh blob cùng origin → vẽ canvas bên dưới được.
      try {
        return await blobToDataUrl(await (await fetch(url)).blob());
      } catch (_) {
        firstErr = new Error('Ảnh blob: đã bị trang thu hồi và ảnh chưa hiển thị xong');
      }
    } else {
      try {
        // Gửi kèm Referer của trang: nhiều web truyện chặn ảnh nếu không có Referer đúng
        const r = await send({ type: 'fetchImage', url, referer: location.href });
        if (r && r.ok) return r.dataUrl;
        firstErr = new Error((r && r.error) || 'Không tải được ảnh');
      } catch (e) { firstErr = e; }
    }
    // Dự phòng: vẽ trực tiếp ảnh đang hiển thị (chỉ được nếu ảnh không bị CORS chặn)
    if (img && img.complete && img.naturalWidth) {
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

  async function runOcr(dataUrl, langs, jobId) {
    const r = await sendOcr({ target: 'offscreen', type: 'ocr', dataUrl, langs, jobId });
    if (!r || !r.ok) throw new Error((r && r.error) || 'OCR thất bại');
    return r;
  }

  // ─── Tự nhận diện ngôn ngữ chữ trong ảnh ───
  // Ảnh đầu tiên có chữ được đọc thử bằng vài mô hình OCR; mô hình đọc tốt nhất được dùng cho cả trang và nhớ theo
  // trang web. Không nhận diện được thì đọc theo ngôn ngữ mặc định (cài đặt cũ, thường là tiếng Anh).

  const KANA_RE = /[぀-ヿ]/g, HANGUL_RE = /[가-힯㄰-㆏]/g, HAN_RE = /[一-鿿]/g;
  const LATIN_RE = /[a-zA-ZÀ-ɏ]/g, CYR_RE = /[Ѐ-ӿ]/g, THAI_RE = /[฀-๿]/g;
  const countRe = (t, re) => (t.match(re) || []).length;

  /** Chất lượng một lượt OCR (cùng ngưỡng với agent/util.js assessOcr). */
  function ocrQuality(blocks) {
    let sum = 0, w = 0, noisy = 0;
    for (const b of blocks) {
      const text = String(b.text);
      const len = Math.max(1, text.length);
      sum += (b.conf || 0) * len;
      w += len;
      const nonSpace = text.replace(/\s/g, '');
      const ratio = nonSpace ? countRe(nonSpace, /\p{L}/gu) / nonSpace.length : 0;
      if ((b.conf || 0) < 60 || ratio < 0.6) noisy++;
    }
    const avg = w ? Math.round(sum / w) : 0;
    const nr = blocks.length ? noisy / blocks.length : 1;
    return { verdict: avg >= 72 && nr < 0.4 ? 'good' : avg >= 58 && nr < 0.7 ? 'fair' : 'poor', avg };
  }

  /** Ngôn ngữ thật theo loại chữ đọc được bằng mô hình `tried`; null = chữ không khớp mô hình (đọc nhầm). */
  function langsFromScript(tried, blocks) {
    const t = blocks.map((b) => b.text).join(' ');
    const kana = countRe(t, KANA_RE), han = countRe(t, HAN_RE), hangul = countRe(t, HANGUL_RE);
    const latin = countRe(t, LATIN_RE), cyr = countRe(t, CYR_RE), thai = countRe(t, THAI_RE);
    const latinOnly = latin >= 4 && latin > (kana + han + hangul) * 4;
    if (tried === 'jpn') { // mô hình Trung/Nhật (đọc được cả chữ Latin xen giữa)
      if (latinOnly) return ['eng'];
      if (kana) return ['jpn'];
      return han >= 2 ? ['chi_sim'] : null;
    }
    if (tried === 'kor') return latinOnly ? ['eng'] : hangul >= 2 ? ['kor'] : null;
    if (tried === 'rus') return cyr >= 4 ? ['rus'] : null;
    if (tried === 'tha') return thai >= 4 ? ['tha'] : null;
    return latin >= 4 ? ['eng'] : null;
  }

  /**
   * Thứ tự mô hình thử: đoán trước theo tiêu đề / thuộc tính lang của trang để đỡ tải mô hình không cần.
   * strict = chỉ nhận khi đọc "tốt" (mô hình Latin đôi khi đọc chữ Nhật/Hàn thành chữ cái có vẻ hợp lệ).
   */
  function ocrCandidates() {
    const t = `${document.title} ${(document.querySelector('h1') || {}).textContent || ''}`;
    const raw = /\braw\b/i.test(t);
    let first = null;
    if (countRe(t, HANGUL_RE) || (raw && /manhwa|webtoon/i.test(t))) first = 'kor';
    else if (countRe(t, KANA_RE) || countRe(t, HAN_RE) || (raw && /manga|manhua/i.test(t))) first = 'jpn';
    else if (countRe(t, CYR_RE)) first = 'rus';
    else if (countRe(t, THAI_RE)) first = 'tha';
    const hl = (document.documentElement.lang || '').toLowerCase().split('-')[0];
    const latinPage = !first && /^(en|fr|de|es|pt|it|id)$/.test(hl);
    const order = first ? [first, 'jpn', 'kor', 'eng'] : latinPage ? ['eng', 'jpn', 'kor'] : ['jpn', 'kor', 'eng'];
    return [...new Set(order)].map((code) => ({ code, strict: code === 'eng' && order[0] === 'eng' }));
  }

  const ocrAuto = {
    langs: null,    // ngôn ngữ đang dùng cho cả trang
    source: '',     // 'auto' (tự nhận) | 'site' (nhớ từ lần trước)
    failed: false,  // không nhận diện được → dùng ngôn ngữ mặc định
    busy: null,     // Promise khi đang dò (các ảnh khác chờ, không dò song song)
    checked: false, // ngôn ngữ nhớ theo trang web đã được kiểm lại trên ảnh đầu tiên chưa
    noText: 0,
    loaded: null,

    load() {
      this.loaded = this.loaded || chrome.storage.local.get('ocrSite').then(({ ocrSite = {} }) => {
        const l = ocrSite[topHostname()];
        if (!this.langs && Array.isArray(l) && l.length) { this.langs = l.map((c) => (c === 'jpn_vert' ? 'jpn' : c));this.source = 'site'; dock.refresh(); }
      }).catch(() => {});
      return this.loaded;
    },

    set(langs, source) {
      this.langs = langs;
      this.source = source;
      this.failed = false;
      this.checked = source !== 'site';
      chrome.storage.local.get('ocrSite').then(({ ocrSite = {} }) => {
        ocrSite[topHostname()] = langs;
        return chrome.storage.local.set({ ocrSite });
      }).catch(() => {});
      dock.refresh();
    },

    fail() {
      if (this.failed) return;
      this.failed = true;
      this.langs = null;
      this.source = '';
      const name = (settings.ocrLangs || ['eng']).map((c) => (OCR_LANGS.find(([k]) => k === c) || [c, c])[1]).join(' + ');
      toast(`Không nhận diện được ngôn ngữ chữ trong ảnh — tạm đọc như ${name}.`, 6000);
      dock.refresh();
    },

    /** Bật lại chế độ dịch ảnh → cho dò lại từ đầu nếu lần trước không nhận diện được. */
    reset() {
      if (!this.failed) return;
      this.failed = false;
      this.noText = 0;
    },

    /** OCR một ảnh theo ngôn ngữ đã biết, hoặc dò ngôn ngữ nếu chưa biết. Trả về { ocr, langs }. */
    async ocr(dataUrl, jobId) {
      await this.load();
      for (;;) {
        if (this.langs) {
          const langs = this.langs;
          const ocr = await runOcr(dataUrl, langs, jobId);
          // Ngôn ngữ nhớ từ lần trước mà đọc ra rác → có thể trang này khác ngôn ngữ, dò lại
          if (this.source === 'site' && !this.checked && ocr.blocks.length) {
            if (ocrQuality(ocr.blocks).verdict === 'poor') {
              if (this.langs === langs) { this.langs = null; this.source = ''; }
              continue;
            }
            this.checked = true;
          }
          return { ocr, langs };
        }
        if (this.failed) {
          const langs = settings.ocrLangs;
          return { ocr: await runOcr(dataUrl, langs, jobId), langs };
        }
        if (this.busy) { await this.busy.catch(() => {}); continue; }
        const p = this.probe(dataUrl, jobId);
        this.busy = p;
        dock.refresh();
        try {
          const r = await p;
          if (r) return r;
        } finally {
          if (this.busy === p) this.busy = null;
          dock.refresh();
        }
      }
    },

    /** Đọc thử 1 ảnh bằng các mô hình; null = vừa chuyển sang "không nhận diện được" (gọi lại để OCR theo lựa chọn). */
    async probe(dataUrl, jobId) {
      let best = null, sawText = false, lastOcr = null, lastErr = null;
      for (const { code, strict } of ocrCandidates()) {
        let ocr;
        try { ocr = await runOcr(dataUrl, [code], jobId); } catch (e) { lastErr = e; continue; }
        lastOcr = ocr;
        if (!ocr.blocks.length) continue;
        sawText = true;
        const q = ocrQuality(ocr.blocks);
        const langs = langsFromScript(code, ocr.blocks);
        console.debug('[Dịch ảnh] dò ngôn ngữ', code, q, langs);
        if (!langs || q.verdict === 'poor' || (strict && q.verdict !== 'good')) continue;
        if (!best || q.avg > best.q.avg) best = { ocr, langs, q };
        if (q.verdict === 'good') break;
      }
      if (best) {
        this.noText = 0;
        this.set(best.langs, 'auto');
        return { ocr: best.ocr, langs: best.langs };
      }
      if (!lastOcr) throw lastErr || new Error('OCR thất bại');
      // Có chữ mà không mô hình nào đọc được, hoặc nhiều ảnh liền không thấy chữ → dùng ngôn ngữ mặc định
      if (sawText || ++this.noText >= 4) { this.fail(); return null; }
      return { ocr: lastOcr, langs: [] }; // ảnh này không có chữ — ảnh sau dò tiếp
    },

    /** Trạng thái cho popup. */
    status() {
      this.load();
      return { langs: this.langs, source: this.source, failed: this.failed, busy: !!this.busy };
    },
  };


  /** Chọn ngôn ngữ chữ trong ảnh bằng tay (từ bảng dịch hoặc popup) → dùng luôn, dịch lại các ảnh. */
  function chooseOcrLang(code) {
    ocrAuto.set([code], 'manual');
    changeSetting({ ocrLangs: [code] }, { redoImages: true });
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
      srcAtStart: srcOf(img),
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
        if (viewOriginal) box.classList.add('show-original');
        status.style.display = 'none';
        shade.style.display = 'none';
        const bar = el('div', 'bar');
        const bToggle = el('button', null, 'Gốc');
        bToggle.title = 'Bật/tắt xem ảnh gốc';
        bToggle.onclick = () => { box.classList.toggle('show-original'); };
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
      /** Thay ảnh kết quả (vẽ lại khi đổi cỡ chữ). */
      setBlob(blob) {
        if (!ov.result) return;
        if (ov.blobUrl) URL.revokeObjectURL(ov.blobUrl);
        ov.blobUrl = URL.createObjectURL(blob);
        ov.result.src = ov.blobUrl;
      },
      rerender: null, // () => Promise<Blob>, do nơi tạo bản dịch gán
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
        if (ov.state === 'done' && srcOf(img) !== ov.srcAtStart) {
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
          const nw = natW(img) || ov.natW;
          const nh = natH(img) || ov.natH;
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
  // Việc vẽ (xoá chữ gốc từng điểm ảnh, viết chữ dịch) chạy trong Web Worker của offscreen
  // (offscreen/render-worker.js) để trang truyện không khựng mỗi khi một ảnh dịch xong.

  // Mỗi kết quả OCR một mã: offscreen dùng để nhớ kết quả inpaint khi Agent vẽ lại cùng ảnh nhiều lần
  const ocrKeys = new WeakMap();
  function ocrKey(ocr) {
    let k = ocrKeys.get(ocr);
    if (!k) { k = Math.random().toString(36).slice(2); ocrKeys.set(ocr, k); }
    return k;
  }

  function dataUrlToBlob(url) {
    const comma = url.indexOf(',');
    const type = url.slice(5, url.indexOf(';'));
    const b64 = url.slice(comma + 1);
    let bytes;
    if (typeof Uint8Array.fromBase64 === 'function') {
      bytes = Uint8Array.fromBase64(b64);
    } else {
      const bin = atob(b64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    return new Blob([bytes], { type });
  }

  /**
   * dispScale = số px ảnh gốc ứng với 1px trên màn hình (để đổi cỡ chữ người dùng chọn sang px của ảnh).
   */
  async function renderTranslated(dataUrl, ocr, translations, targetLang, dispScale = 1) {
    await send({ type: 'ensureOffscreen' });
    const r = await sendOcr({
      target: 'offscreen', type: 'render', dataUrl, cacheKey: ocrKey(ocr),
      ocr: { width: ocr.width, height: ocr.height, blocks: ocr.blocks },
      translations, targetLang,
      fontOverride: settings.fontSize > 0 ? settings.fontSize * dispScale : 0,
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'Không vẽ được bản dịch');
    return { blob: dataUrlToBlob(r.dataUrl), report: r.report };
  }

  // Chẩn đoán: in bảng OCR → bản dịch ra Console của trang (F12), để biết đoạn nào bị rớt ở bước nào.
  function logBlocks(img, ocr, translations, engine) {
    try {
      const src = (img ? srcOf(img) : '').slice(0, 120);
      console.groupCollapsed(`[Dịch ảnh] ${ocr.width}×${ocr.height} · ${ocr.blocks.length} đoạn · ${engine || '?'} · ${src}`);
      console.table(ocr.blocks.map((b, i) => ({
        i, conf: b.conf, bong_bong: !!b.bubble, ocr: b.text.slice(0, 80),
        dich: translations ? JSON.stringify((translations[i] ?? null)).slice(0, 80) : '(agent)',
      })));
      console.groupEnd();
    } catch (_) { /* chỉ để chẩn đoán */ }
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
      if (!quiet && !ocrAuto.langs && !ocrAuto.failed) ov.setStatus('Đang nhận diện ngôn ngữ…');
      const { ocr, langs } = await ocrAuto.ocr(dataUrl, jobId);
      if (ov.state === 'destroyed') return 'skipped';
      if (!ocr.blocks.length) {
        if (quiet) { ov.destroy(); return 'empty'; }
        ov.fail('Không tìm thấy chữ trong ảnh.', 'warn');
        return 'empty';
      }
      if (!quiet) ov.setStatus(`Đang dịch ${ocr.blocks.length} đoạn…`);
      const tr = await send({ type: 'translate', texts: ocr.blocks.map((b) => normalizeCaps(b.text)), ocrLangs: langs });
      if (ov.state === 'destroyed') return 'skipped';
      if (!tr || !tr.ok) throw new Error((tr && tr.error) || 'Dịch thất bại');
      if (tr.warning) warnOnce(tr.warning);
      // Đoạn đã đúng ngôn ngữ đích → không vẽ lại, giữ nguyên chữ gốc trong ảnh
      const translations = tr.translations.map((t, i) => (tr.same && tr.same[i] ? '' : t));
      if (!translations.some((t) => String(t).trim())) {
        if (quiet) { ov.destroy(); return 'empty'; }
        ov.fail('Chữ trong ảnh đã là ' + langName(tr.targetLang) + ' rồi, không cần dịch.', 'warn');
        return 'empty';
      }
      logBlocks(img, ocr, translations, tr.engine);
      const { blob } = await renderTranslated(dataUrl, ocr, translations, tr.targetLang, dispScaleOf(img, ocr));
      if (ov.state === 'destroyed') return 'skipped';
      ov.showResult(blob, ocr.width, ocr.height);
      ov.rerender = makeRerender(img, srcUrl, ocr, translations, tr.targetLang);
      return 'done';
    } catch (e) {
      console.warn('[Dịch ảnh]', e);
      if (ov.state !== 'destroyed') ov.fail('Lỗi: ' + errMsg(e));
      return 'error';
    }
  }

  /** Số px ảnh (theo OCR) ứng với 1px đang hiển thị trên màn hình. */
  function dispScaleOf(img, ocr) {
    const w = img.getBoundingClientRect().width;
    return w > 20 ? ocr.width / w : 1;
  }

  // Hàm riêng (không nằm trong translateImageEl) để closure không giữ lại dataUrl lớn trong bộ nhớ → tải lại khi cần.
  function makeRerender(img, srcUrl, ocr, translations, targetLang) {
    return async () => {
      const dataUrl = await getImageDataUrl(img, srcUrl);
      return (await renderTranslated(dataUrl, ocr, translations, targetLang, dispScaleOf(img, ocr))).blob;
    };
  }

  /** Vẽ lại mọi ảnh đã dịch (sau khi đổi cỡ chữ), lần lượt từng ảnh, ảnh đang xem trước. */
  let rerenderRun = 0;
  async function rerenderAll() {
    const run = ++rerenderRun;
    const list = [...overlays.values()].filter((ov) => ov.state === 'done' && ov.rerender);
    const dist = (ov) => { const r = ov.img.getBoundingClientRect(); return r.bottom < 0 ? -r.bottom : Math.max(0, r.top - innerHeight); };
    list.sort((a, b) => dist(a) - dist(b));
    for (const ov of list) {
      if (run !== rerenderRun) return; // người dùng lại đổi cỡ chữ → bỏ lượt cũ
      try {
        const blob = await ov.rerender();
        if (ov.state === 'done') ov.setBlob(blob);
      } catch (e) { console.warn('[Dịch ảnh] Vẽ lại lỗi', e); }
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
    waits: new WeakMap(), // canvas -> số lần đã chờ trình đọc vẽ xong
    running: 0,
    done: 0,
    total: 0,
    pill: null,

    isCandidate(img) {
      if (!img.isConnected) return false;
      const nw = natW(img), nh = natH(img);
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
      const src = srcOf(img);
      if (!src || this.seen.get(img) === src || this.queue.has(img) || overlays.has(img)) return;
      if (isCanvas(img)) {
        // Canvas chưa được trình đọc vẽ trang lên (không có sự kiện "load") → thử lại sau một lúc
        if (!giga.drawn(img)) {
          const n = (this.waits.get(img) || 0) + 1;
          this.waits.set(img, n);
          if (n <= 60) setTimeout(() => { if (this.active && img.isConnected) this.consider(img); }, 1000);
          return;
        }
      } else if (!img.complete || !img.naturalWidth) {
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
        this.seen.set(img, srcOf(img));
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
      ocrAuto.reset();
      this.done = 0;
      this.total = 0;
      this.io = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) this.consider(e.target);
      }, { rootMargin: '1500px 0px 1500px 0px' });
      for (const img of document.images) this.io.observe(img);
      // Trình đọc GigaViewer vẽ trang truyện lên <canvas>
      const canvases = giga.active;
      if (canvases) for (const c of document.querySelectorAll('canvas')) this.io.observe(c);
      this.mo = new MutationObserver((muts) => {
        for (const m of muts) {
          if (m.type === 'attributes' && (m.target.tagName === 'IMG' || (canvases && m.target.tagName === 'CANVAS'))) {
            this.observe(m.target);
            continue;
          }
          for (const n of m.addedNodes) {
            if (n.nodeType !== 1) continue;
            if (n.tagName === 'IMG' || (canvases && n.tagName === 'CANVAS')) this.io.observe(n);
            else if (n.querySelectorAll) n.querySelectorAll(canvases ? 'img, canvas' : 'img').forEach((i) => this.io.observe(i));
          }
        }
      });
      this.mo.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: canvases ? ['src', 'srcset', 'width', 'height'] : ['src', 'srcset'],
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
      this.waits = new WeakMap();
      if (removeOverlays) for (const ov of [...overlays.values()]) ov.destroy();
      if (this.pill) { this.pill.remove(); this.pill = null; }
      dock.refresh();
    },

    status() {
      return { active: this.active, done: this.done, total: this.total };
    },

    updatePill() {
      dock.refresh();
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

  // ─── Chế độ dịch văn bản cả trang (truyện chữ, bài viết…) ───
  //
  // Chia chữ trên trang thành "khối" = các text node có chung phần tử khối gần nhất (p, li, h1, td, div…).
  // Mỗi khối dịch nguyên câu (giữ ngữ cảnh), bản dịch ghi vào text node đầu tiên của khối, các node còn lại để trống
  // → giữ nguyên font/kiểu chữ/bố cục của trang (định dạng xen giữa câu như link, chữ nghiêng một phần thì mất).
  // Dịch toàn bộ trang ngay (không chờ cuộn tới), theo lô, phần đang xem được ưu tiên trước;
  // nội dung tải thêm sau đó cũng được dịch.

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'PRE',
    'KBD', 'SAMP', 'VAR', 'SVG', 'MATH', 'CANVAS', 'IFRAME', 'TEMPLATE', 'DTA-TRANSLATOR-UI']);
  const INLINE_DISPLAY = /^(inline|contents|ruby)/;

  const textMode = {
    active: false,
    showOriginal: false,
    mo: null,
    pending: new Set(),     // đoạn chờ gửi đi dịch
    doneSegs: [],           // đoạn đã dịch (để chuyển Gốc/Dịch, khôi phục)
    seenNodes: new WeakSet(),
    displayCache: new WeakMap(),
    timer: 0,
    inflight: 0,
    done: 0,
    total: 0,
    errors: 0,
    pill: null,

    isInline(elm) {
      let d = this.displayCache.get(elm);
      if (d === undefined) { d = getComputedStyle(elm).display; this.displayCache.set(elm, d); }
      return INLINE_DISPLAY.test(d);
    },

    skipEl(elm) {
      for (let e = elm; e && e !== document.documentElement; e = e.parentElement) {
        if (SKIP_TAGS.has(e.tagName)) return true;
        if (e.isContentEditable || e.getAttribute('translate') === 'no' || e.classList.contains('notranslate')) return true;
      }
      return false;
    },

    /** Gom text node mới trong `rootNode` thành các đoạn theo phần tử khối gần nhất. */
    scan(rootNode) {
      if (!rootNode) return;
      const groups = new Map();
      const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT, {
        // Giữ cả node chỉ có dấu câu/khoảng trắng (" | ", ", ") — là phần của câu; khối không có chữ cái thì bỏ ở dưới
        acceptNode: (n) => (this.seenNodes.has(n) || !n.nodeValue ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      const skipCache = new Map();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const parent = n.parentElement;
        if (!parent) continue;
        let skip = skipCache.get(parent);
        if (skip === undefined) { skip = this.skipEl(parent); skipCache.set(parent, skip); }
        if (skip) continue;
        let blk = parent;
        while (blk.parentElement && blk !== document.body && this.isInline(blk)) blk = blk.parentElement;
        this.seenNodes.add(n);
        if (!groups.has(blk)) groups.set(blk, []);
        groups.get(blk).push(n);
      }
      for (const [blk, nodes] of groups) {
        const text = nodes.map((n) => n.nodeValue).join('').replace(/\s+/g, ' ').trim();
        if (text.length < 2 || !/\p{L}/u.test(text)) continue;
        // Node nhận bản dịch: node chữ dài nhất nằm thẳng trong khối (không lọt vào link/chữ đậm đầu câu)
        const direct = nodes.filter((n) => n.parentElement === blk && /\p{L}/u.test(n.nodeValue));
        const pickFrom = direct.length ? direct : nodes;
        const target = pickFrom.reduce((a, n) => (n.nodeValue.trim().length > a.nodeValue.trim().length ? n : a));
        const seg = { el: blk, nodes, target, text, orig: nodes.map((n) => n.nodeValue), out: null };
        this.pending.add(seg);
        this.total++;
      }
      this.updatePill();
      this.schedule();
    },

    start() {
      if (this.active) return;
      this.active = true;
      this.showOriginal = viewOriginal;
      this.done = this.total = this.errors = 0;
      this.mo = new MutationObserver((muts) => {
        for (const m of muts) for (const n of m.addedNodes) {
          if (n.nodeType === 1 && n.tagName !== 'DTA-TRANSLATOR-UI') this.scan(n);
          else if (n.nodeType === 3 && n.parentElement) this.scan(n.parentElement);
        }
      });
      this.mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
      this.scan(document.body || document.documentElement);
      this.updatePill();
    },

    schedule() {
      if (this.timer) return;
      this.timer = setTimeout(() => { this.timer = 0; this.flush(); }, 120);
    },

    // Gửi các đoạn chờ theo lô (gần màn hình trước), tối đa 2 lô cùng lúc
    flush() {
      while (this.active && this.inflight < 2 && this.pending.size) {
        const list = [...this.pending].filter((s) => s.el.isConnected);
        this.total -= this.pending.size - list.length; // khối đã bị trang gỡ khỏi DOM
        const mid = innerHeight / 2;
        const dist = (s) => { const r = s.el.getBoundingClientRect(); return Math.abs((r.top + r.bottom) / 2 - mid); };
        list.sort((a, b) => dist(a) - dist(b));
        const batch = [];
        let chars = 0;
        for (const s of list) {
          if (batch.length && (batch.length >= 40 || chars + s.text.length > 3500)) break;
          batch.push(s);
          chars += s.text.length;
        }
        this.pending.clear();
        for (const s of list) if (!batch.includes(s)) this.pending.add(s);
        if (!batch.length) break;
        this.inflight++;
        this.translateBatch(batch).finally(() => {
          this.inflight--;
          this.updatePill();
          this.flush();
        });
      }
    },

    async translateBatch(batch) {
      try {
        const tr = await send({ type: 'translate', texts: batch.map((s) => s.text) });
        if (!this.active) return;
        if (!tr || !tr.ok) throw new Error((tr && tr.error) || 'Dịch thất bại');
        if (tr.warning) warnOnce(tr.warning);
        batch.forEach((s, k) => {
          const out = String(tr.translations[k] || '').trim();
          this.done++;
          if (!out || out === s.text) return; // đã đúng ngôn ngữ đích / không dịch được → giữ nguyên
          s.out = out;
          this.doneSegs.push(s);
          this.apply(s);
        });
      } catch (e) {
        console.warn('[Dịch văn bản]', e);
        this.errors += batch.length;
        this.done += batch.length;
        if (this.errors === batch.length) toast('Lỗi dịch văn bản: ' + errMsg(e));
      }
    },

    apply(s) {
      if (this.showOriginal) return;
      s.nodes.forEach((n, k) => {
        if (n === s.target) {
          // giữ khoảng trắng đầu/cuối của node gốc (ngăn cách với chữ xung quanh)
          const lead = (s.orig[k].match(/^\s*/) || [''])[0];
          const tail = (s.orig[k].match(/\s*$/) || [''])[0];
          n.nodeValue = lead + s.out + tail;
        } else {
          n.nodeValue = '';
        }
      });
    },

    restore(s) {
      s.nodes.forEach((n, k) => { n.nodeValue = s.orig[k]; });
    },

    toggleOriginal() {
      this.showOriginal = !this.showOriginal;
      for (const s of this.doneSegs) {
        if (this.showOriginal) this.restore(s); else this.apply(s);
      }
      this.updatePill();
    },

    stop() {
      this.active = false;
      if (this.mo) this.mo.disconnect();
      this.mo = null;
      clearTimeout(this.timer);
      this.timer = 0;
      for (const s of this.doneSegs) this.restore(s);
      this.doneSegs = [];
      this.pending = new Set();
      this.seenNodes = new WeakSet();
      this.displayCache = new WeakMap();
      if (this.pill) { this.pill.remove(); this.pill = null; }
      dock.refresh();
    },

    status() {
      return { active: this.active, done: this.done, total: this.total, showOriginal: this.showOriginal };
    },

    updatePill() {
      dock.refresh();
      if (!this.active) return;
      if (window !== window.top && this.total === 0) return;
      if (!this.pill) {
        const r = ui();
        this.pill = el('div', 'pill');
        this.pill.style.pointerEvents = 'auto';
        if (pageMode.pill) this.pill.style.bottom = '64px';
        const bOrig = el('button', 'orig', 'Gốc');
        bOrig.title = 'Xem chữ gốc / bản dịch';
        bOrig.onclick = () => setView(!viewOriginal);
        const bStop = el('button', null, 'Dừng');
        bStop.title = 'Dừng dịch và trả lại chữ gốc';
        bStop.onclick = () => this.stop();
        const bHide = el('button', null, '–');
        bHide.title = 'Ẩn thanh này (vẫn tiếp tục dịch)';
        bHide.onclick = () => { this.pill.style.display = 'none'; };
        this.pill.append(el('span', 'dot'), el('span', 'lbl'), bOrig, bStop, bHide);
        r.appendChild(this.pill);
      }
      const busy = this.inflight > 0 || this.pending.size > 0;
      this.pill.classList.toggle('busy', busy);
      this.pill.querySelector('.orig').textContent = this.showOriginal ? 'Dịch' : 'Gốc';
      this.pill.querySelector('.lbl').textContent = busy
        ? `Dịch văn bản: ${this.done}/${this.total} đoạn…`
        : `Đã dịch ${this.done} đoạn`;
    },
  };

  // ─── Bảng điều khiển bám mép màn hình (dock) ───
  // Tab nhỏ dính mép phải/trái màn hình, kéo lên xuống (hoặc sang mép kia) được, nhớ vị trí.
  // Bấm tab → mở bảng: bật/tắt dịch ảnh & văn bản, ngôn ngữ, xem bản dịch/bản gốc, cỡ chữ.
  // Bảng giữ nguyên khi bấm ra ngoài trang; bấm lại tab để thu gọn. Chỉ hiện ở khung chính của trang.

  const OCR_LANGS = [
    ['eng', 'Tiếng Anh'], ['jpn', 'Tiếng Nhật'],
    ['chi_sim', 'Trung (Giản)'], ['chi_tra', 'Trung (Phồn)'], ['kor', 'Tiếng Hàn'], ['fra', 'Tiếng Pháp'],
    ['deu', 'Tiếng Đức'], ['spa', 'Tây Ban Nha'], ['por', 'Bồ Đào Nha'], ['ita', 'Tiếng Ý'],
    ['rus', 'Tiếng Nga'], ['tha', 'Tiếng Thái'], ['ind', 'Indonesia'],
  ];
  const FONT_MIN = 9, FONT_MAX = 32; // thanh trượt: FONT_MIN - 1 = tự động

  const ICONS = {
    // mũi tên chỉ sang trái; CSS .flip xoay 180° khi cần chỉ sang phải
    arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>',
    text: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/></svg>',
  };
  const TAB_H = 46, EDGE_GAP = 8;

  /** Xem bản dịch hay bản gốc — áp dụng cho cả ảnh đã dịch và văn bản đã dịch trên trang. */
  function setView(orig) {
    viewOriginal = !!orig;
    for (const ov of overlays.values()) ov.box.classList.toggle('show-original', viewOriginal);
    if (textMode.active && textMode.showOriginal !== viewOriginal) textMode.toggleOriginal();
    dock.refresh();
  }

  /** Đổi cài đặt từ bảng; đổi ngôn ngữ khi đang dịch → dịch lại theo ngôn ngữ mới. */
  async function changeSetting(patch, { redoImages = false, redoText = false } = {}) {
    Object.assign(settings, patch);
    await chrome.storage.sync.set(patch).catch(() => {});
    if (redoImages && pageMode.active) { pageMode.stop(true); pageMode.start(); }
    if (redoText && textMode.active) { textMode.stop(); textMode.start(); }
  }

  const dock = {
    tab: null,
    panel: null,
    open: false,
    pos: { side: 'right', top: 0.4 }, // top = tỉ lệ theo chiều cao cửa sổ

    async init() {
      if (window !== window.top || !document.documentElement) return;
      const { dockEnabled = true, dockHidden = [] } = await chrome.storage.sync.get({ dockEnabled: true, dockHidden: [] }).catch(() => ({}));
      const { dockPos, dockOpen } = await chrome.storage.local.get(['dockPos', 'dockOpen']).catch(() => ({}));
      if (dockPos && (dockPos.side === 'left' || dockPos.side === 'right')) this.pos = dockPos;
      this.open = !!dockOpen;
      this.setVisible(dockEnabled && !(dockHidden || []).includes(topHostname()));
      chrome.storage.onChanged.addListener((ch, area) => {
        if (area === 'sync' && (ch.targetLang || ch.ocrLangs || ch.fontSize)) {
          // settings được cập nhật ở listener phía trên; chờ một nhịp rồi vẽ lại bảng
          setTimeout(() => this.refresh());
          if (ch.fontSize) rerenderAll();
        }
        if (area !== 'sync' || (!ch.dockEnabled && !ch.dockHidden)) return;
        chrome.storage.sync.get({ dockEnabled: true, dockHidden: [] }).then((s) =>
          this.setVisible(s.dockEnabled && !s.dockHidden.includes(topHostname())));
      });
      addEventListener('resize', () => this.place());
    },

    setVisible(on) {
      if (!on) {
        if (this.panel) { this.panel.remove(); this.panel = null; }
        if (this.tab) { this.tab.remove(); this.tab = null; }
        return;
      }
      if (this.tab && this.tab.isConnected) return;
      const t = el('div', 'dock-tab');
      t.title = 'Dịch Ảnh & Văn Bản — bấm để mở/đóng, kéo để di chuyển';
      t.innerHTML = ICONS.arrow + '<span class="badge"></span>';
      ui().appendChild(t);
      this.tab = t;
      this.bindDrag(t);
      if (this.open) this.openPanel(false); else this.place();
      this.refresh();
    },

    place() {
      const t = this.tab;
      if (!t) return;
      const top = Math.min(innerHeight - TAB_H - EDGE_GAP, Math.max(EDGE_GAP, this.pos.top * innerHeight));
      t.classList.toggle('right', this.pos.side === 'right');
      t.classList.toggle('left', this.pos.side === 'left');
      t.classList.toggle('open', this.open);
      // Mũi tên luôn chỉ hướng sẽ di chuyển: đóng → chỉ vào giữa (mở ra), mở → chỉ ra mép (thu vào)
      const pointsLeft = (this.pos.side === 'right') !== this.open;
      t.classList.toggle('flip', !pointsLeft);
      t.style.top = top + 'px';
      // Sát mép (0px, không bị thanh cuộn của trang che); khi bảng mở, mũi tên đứng ngay phía trước bảng
      const off = this.open && this.panel ? this.panel.offsetWidth : 0;
      t.style.left = this.pos.side === 'left' ? off + 'px' : '';
      t.style.right = this.pos.side === 'right' ? off + 'px' : '';
      if (this.panel) this.placePanel();
    },

    bindDrag(t) {
      let start = null;
      t.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const r = t.getBoundingClientRect();
        start = { x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
        t.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      t.addEventListener('pointermove', (e) => {
        if (!start) return;
        if (!start.moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
        if (!start.moved) {
          start.moved = true;
          t.classList.add('dragging');
          if (this.panel) { this.panel.style.display = 'none'; clearTimeout(this.closeTimer); } // kéo thì chỉ kéo mũi tên, thả ra bảng bám lại mép
        }
        t.style.right = '';
        t.style.left = Math.min(innerWidth - t.offsetWidth, Math.max(0, e.clientX - start.dx)) + 'px';
        t.style.top = Math.min(innerHeight - TAB_H, Math.max(0, e.clientY - start.dy)) + 'px';
      });
      const end = () => {
        if (!start) return;
        const wasDrag = start.moved;
        start = null;
        t.classList.remove('dragging');
        if (!wasDrag) { this.togglePanel(); return; }
        const r = t.getBoundingClientRect();
        this.pos = { side: r.left + r.width / 2 < innerWidth / 2 ? 'left' : 'right', top: r.top / innerHeight };
        chrome.storage.local.set({ dockPos: this.pos }).catch(() => {});
        if (this.panel) this.panel.style.display = '';
        this.place();
      };
      t.addEventListener('pointerup', end);
      t.addEventListener('pointercancel', end);
    },

    togglePanel() {
      if (this.open) this.closePanel(); else this.openPanel();
    },

    /** Mở: bảng trượt ra từ mép màn hình, mũi tên trượt theo. animate = false khi khôi phục lúc tải trang. */
    openPanel(animate = true) {
      clearTimeout(this.closeTimer);
      let fresh = false;
      if (!this.panel) {
        fresh = true;
        this.panel = el('div', 'dock-panel');
        if (animate) this.panel.classList.add('closed');
        ui().appendChild(this.panel);
        this.build();
      }
      this.open = true;
      chrome.storage.local.set({ dockOpen: true }).catch(() => {});
      this.refresh();
      this.place();
      if (fresh && !animate) return;
      void this.panel.offsetWidth; // chốt vị trí "đang thu" rồi mới bỏ class để chạy transition
      this.panel.classList.remove('closed');
    },

    /** Đóng: bảng trượt vào mép màn hình, xong thì gỡ khỏi trang. */
    closePanel() {
      this.open = false;
      chrome.storage.local.set({ dockOpen: false }).catch(() => {});
      const p = this.panel;
      if (p) {
        p.classList.add('closed');
        clearTimeout(this.closeTimer);
        this.closeTimer = setTimeout(() => {
          if (!this.open && this.panel === p) { p.remove(); this.panel = null; }
        }, 320);
      }
      this.place();
    },

    placePanel() {
      const p = this.panel, t = this.tab;
      if (!p || !t) return;
      const r = t.getBoundingClientRect();
      const ph = p.offsetHeight;
      const top = Math.min(innerHeight - ph - EDGE_GAP, Math.max(EDGE_GAP, r.top + r.height / 2 - ph / 2));
      const onLeft = this.pos.side === 'left';
      p.classList.toggle('left', onLeft);
      p.classList.toggle('right', !onLeft);
      p.style.top = top + 'px';
      // Dính sát mép màn hình
      p.style.left = onLeft ? '0px' : '';
      p.style.right = onLeft ? '' : '0px';
    },

    /** Dựng bảng một lần; refresh() chỉ cập nhật trạng thái (không mất focus của ô đang chọn). */
    build() {
      const p = this.panel;
      const tiles = el('div', 'tiles');
      // Bấm ô chỉ để chọn chế độ; nút "Dịch trang" bên dưới mới chạy/dừng (giống popup)
      const toggle = (key, icon, title) => {
        const b = el('button', 'tg');
        const ic = el('span', 'ic');
        ic.innerHTML = icon;
        const tx = el('span', 'tx');
        tx.append(el('b', null, title), el('small'));
        b.append(ic, tx);
        b.onclick = () => { this.sel = key; this.refresh(); };
        tiles.append(b);
        return b;
      };
      const fields = el('div', 'fields');
      const select = (label, title, options, onChange, wide = false, parent = fields) => {
        const f = el('label', wide ? 'fld wide' : 'fld');
        f.title = title;
        const s = el('select');
        for (const [v, name] of options) s.add(new Option(name, v));
        s.onchange = () => onChange(s.value);
        f.append(el('span', 'lbl', label), s);
        parent.append(f);
        return s;
      };

      this.ui = {};
      this.ui.page = toggle('page', ICONS.image, 'Dịch ảnh');
      this.ui.text = toggle('text', ICONS.text, 'Dịch văn bản');
      const go = el('button', 'go', 'Dịch trang');
      go.onclick = () => {
        const m = this.sel === 'page' ? pageMode : this.sel === 'text' ? textMode : null;
        if (!m) return;
        if (m.active) { if (m === pageMode) m.stop(true); else m.stop(); } else m.start();
        this.refresh();
      };
      this.ui.go = go;
      p.append(tiles, go, fields);

      // Dịch từ → Dịch sang nằm ngang
      const pair = el('div', 'pair wide');
      fields.append(pair);
      this.ui.from = select('Dịch từ', 'Ngôn ngữ chữ trong ảnh', OCR_LANGS, chooseOcrLang, false, pair);
      const arrow = el('span', 'arr');
      arrow.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
      pair.append(arrow);
      this.ui.to = select('Dịch sang', 'Ngôn ngữ dịch sang', LANGS,
        (v) => changeSetting({ targetLang: v }, { redoImages: true, redoText: true }), false, pair);
      this.ui.view = select('Hiển thị', 'Xem bản dịch hay bản gốc trên trang', [['tr', 'Bản dịch'], ['orig', 'Bản gốc']],
        (v) => setView(v === 'orig'), true);

      const lf = el('label', 'lbl', 'Cỡ chữ (ảnh)');
      lf.title = 'Cỡ chữ bản dịch vẽ trên ảnh. Chữ vẫn tự thu nhỏ nếu không vừa bong bóng.';
      const box = el('div', 'range');
      const range = el('input');
      range.type = 'range';
      range.min = String(FONT_MIN - 1);
      range.max = String(FONT_MAX);
      const ticks = el('div', 'ticks');
      ticks.append(el('span', null, 'Tự động'), el('span', 'cur'), el('span', null, String(FONT_MAX)));
      const showVal = () => {
        const v = Number(range.value);
        ticks.querySelector('.cur').textContent = v < FONT_MIN ? '' : v + 'px';
      };
      range.oninput = showVal;
      range.onchange = () => {
        const v = Number(range.value);
        changeSetting({ fontSize: v < FONT_MIN ? 0 : v }); // vẽ lại ảnh: qua storage.onChanged → rerenderAll
      };
      box.append(range, ticks);
      lf.classList.add('wide');
      box.classList.add('wide');
      fields.append(lf, box);
      this.ui.font = range;
      this.ui.showFont = showVal;

      const foot = el('div', 'foot');
      const hide = el('button', 'link', 'Ẩn trên trang này');
      hide.title = 'Bật lại trong popup → Bảng dịch trên trang';
      hide.onclick = async () => {
        const { dockHidden = [] } = await chrome.storage.sync.get({ dockHidden: [] });
        await chrome.storage.sync.set({ dockHidden: [...new Set([...dockHidden, topHostname()])] });
        this.setVisible(false);
        toast('Đã ẩn bảng dịch trên trang này. Bật lại trong popup → Bảng dịch trên trang.');
      };
      foot.append(hide);
      p.append(foot);
    },

    /** Cập nhật chấm trạng thái trên tab + nội dung bảng (gọi khi tiến độ dịch / cài đặt thay đổi). */
    refresh() {
      if (!this.tab) return;
      const ps = pageMode.status(), ts = textMode.status();
      const active = ps.active || ts.active;
      const busy = (ps.active && (ps.total === 0 || ps.done < ps.total)) || (ts.active && ts.done < ts.total);
      this.tab.classList.toggle('active', active);
      this.tab.classList.toggle('busy', busy);
      if (!this.panel || !this.ui) return;
      const u = this.ui;
      if (!this.sel) this.sel =ps.active ? 'page' : ts.active ? 'text' : null;
      u.page.classList.toggle('selected', this.sel === 'page');
      u.text.classList.toggle('selected', this.sel === 'text');
      const cur = this.sel === 'page' ? ps : this.sel === 'text' ? ts : null;
      u.go.disabled = !cur;
      u.go.textContent = cur && cur.active ? 'Dừng dịch' : 'Dịch trang';
      u.go.classList.toggle('stop', !!(cur && cur.active));
      // Đang dịch → khoá chọn chế độ / ngôn ngữ; muốn đổi thì bấm "Dừng dịch" trước
      const running = ps.active || ts.active;
      u.page.disabled = u.text.disabled = running;
      u.to.disabled = running;
      u.from.disabled = running;
      const setTg = (b, on, sub) => { b.classList.toggle('on', on); b.querySelector('small').textContent = sub; };
      setTg(u.page, ps.active, ps.active ? (ps.total ? `Đã dịch ${ps.done}/${ps.total} ảnh` : 'Đang tìm ảnh…') : 'Manga, webtoon');
      setTg(u.text, ts.active, ts.active
        ? (ts.done < ts.total ? `Đang dịch ${ts.done}/${ts.total} đoạn` : `Đã dịch ${ts.done} đoạn`) : 'Truyện chữ, bài viết');

      u.to.value = settings.targetLang;
      if (root.activeElement !== u.from) { // đang mở danh sách thì đừng đổi giá trị
        const code = (ocrAuto.langs && ocrAuto.langs[0]) || (settings.ocrLangs || [])[0] || 'eng';
        if (OCR_LANGS.some(([c]) => c === code)) u.from.value = code;
      }
      u.view.value = viewOriginal ? 'orig' : 'tr';
      if (document.activeElement !== host || root.activeElement !== u.font) {
        u.font.value = String(settings.fontSize > 0 ? settings.fontSize : FONT_MIN - 1);
        u.showFont();
      }
      this.placePanel();
    },
  };

  function topHostname() {
    try {
      const anc = location.ancestorOrigins;
      if (anc && anc.length) return new URL(anc[anc.length - 1]).hostname;
    } catch (_) { /* ignore */ }
    return location.hostname;
  }

  dock.init().catch(() => {});

  // ═════════════════════════ API cho AI Agent (side panel) ═════════════════════════
  // Agent điều khiển trang qua các lệnh "agent:*" — đây là phần "tay chân" (tools) của agent trên trang web.

  const agentApi = {
    imgs: [],              // id - 1 → <img>
    ids: new WeakMap(),    // <img> → id
    cache: new Map(),      // id → { src, dataUrl, ocr: { [langs]: kết quả }, last }

    idOf(img) {
      let id = this.ids.get(img);
      if (!id) { this.imgs.push(img); id = this.imgs.length; this.ids.set(img, id); }
      return id;
    },

    get(id) {
      const img = this.imgs[Number(id) - 1];
      if (!img || !img.isConnected) throw new Error(`Không tìm thấy ảnh #${id} (trang đã thay đổi?). Hãy gọi list_images lại.`);
      return img;
    },

    list() {
      const all = [...document.images];
      const pageTop = (img) => img.getBoundingClientRect().top + scrollY;
      const imgs = all.filter((img) => pageMode.isCandidate(img))
        .map((img) => ({ img, top: pageTop(img), left: img.getBoundingClientRect().left }))
        .sort((a, b) => (a.top - b.top) || (a.left - b.left));
      const lazyAttr = (img) => img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('data-lazy-src');
      const pending = all.filter((img) => img.isConnected && !pageMode.isCandidate(img) &&
        ((!img.complete && img.getAttribute('src')) || (lazyAttr(img) && lazyAttr(img) !== img.getAttribute('src')))).length;
      return {
        images: imgs.map(({ img, top }) => {
          const r = img.getBoundingClientRect();
          const ov = overlays.get(img);
          return {
            id: this.idOf(img), w: img.naturalWidth, h: img.naturalHeight, top: Math.round(top),
            visible: r.bottom > 0 && r.top < innerHeight, translated: !!(ov && ov.state === 'done'),
          };
        }),
        pending,
      };
    },

    /** Lớp phủ hiển thị trạng thái agent trên ảnh (không đè lên bản dịch đã có). */
    busyOverlay(img, text) {
      let ov = overlays.get(img);
      if (ov && ov.state === 'done') return null;
      if (ov && ov.state === 'error') { ov.destroy(); ov = null; }
      if (!ov) ov = createOverlay(img, true);
      ov.setStatus(text);
      return ov;
    },

    async ocr({ id, langs, focus }) {
      const img = this.get(id);
      if (focus) img.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const src = img.currentSrc || img.src;
      let entry = this.cache.get(id);
      if (!entry || entry.src !== src) { entry = { src, dataUrl: null, ocr: {}, last: null }; this.cache.set(id, entry); }
      const ov = this.busyOverlay(img, '🤖 Agent: đang đọc chữ…');
      if (!entry.dataUrl) entry.dataUrl = await getImageDataUrl(img);
      const key = (langs || settings.ocrLangs).join('+');
      if (!entry.ocr[key]) {
        await send({ type: 'ensureOffscreen' });
        const jobId = Math.random().toString(36).slice(2);
        if (ov) { ov.jobId = jobId; overlaysByJob.set(jobId, ov); }
        const r = await sendOcr({ target: 'offscreen', type: 'ocr', dataUrl: entry.dataUrl, langs: langs || ocrAuto.langs || settings.ocrLangs, jobId });
        if (ov) overlaysByJob.delete(jobId);
        if (!r.ok) throw new Error(r.error);
        entry.ocr[key] = { width: r.width, height: r.height, blocks: r.blocks };
      }
      entry.last = entry.ocr[key];
      if (ov && ov.state === 'busy') ov.setStatus('🤖 Agent: đã đọc chữ');
      return {
        width: entry.last.width, height: entry.last.height,
        blocks: entry.last.blocks.map((b, i) => ({ i, text: b.text, conf: b.conf, bubble: !!b.bubble })),
      };
    },

    async render({ id, translations, targetLang }) {
      const img = this.get(id);
      const entry = this.cache.get(id);
      if (!entry || !entry.last) throw new Error(`Ảnh #${id} chưa được OCR`);
      logBlocks(img, entry.last, translations || [], 'agent');
      const ocr = entry.last;
      const tl = targetLang || settings.targetLang;
      const { blob, report } = await renderTranslated(entry.dataUrl, ocr, translations || [], tl, dispScaleOf(img, ocr));
      const old = overlays.get(img);
      if (old) old.destroy();
      const ov = createOverlay(img, true);
      ov.showResult(blob, ocr.width, ocr.height);
      ov.rerender = async () => (await renderTranslated(entry.dataUrl, ocr, translations || [], tl, dispScaleOf(img, ocr))).blob;
      return { report };
    },

    status({ id, text, clear, error }) {
      const img = this.get(id);
      const ov = overlays.get(img);
      if (clear) { if (ov && ov.state === 'busy') ov.destroy(); return {}; }
      if (error) {
        if (ov && ov.state === 'done') return {};
        (ov && ov.state === 'busy' ? ov : createOverlay(img, true)).fail(text);
        return {};
      }
      this.busyOverlay(img, text);
      return {};
    },

    clear({ ids }) {
      let n = 0;
      if (Array.isArray(ids) && ids.length) {
        for (const id of ids) {
          const img = this.imgs[Number(id) - 1];
          const ov = img && overlays.get(img);
          if (ov) { ov.destroy(); n++; }
        }
      } else {
        for (const ov of [...overlays.values()]) { ov.destroy(); n++; }
      }
      return { cleared: n };
    },

    async loadMore() {
      const before = this.list().images.length;
      const startY = scrollY;
      const se = document.scrollingElement || document.documentElement;
      for (let k = 0; k < 80; k++) {
        const prev = se.scrollTop;
        window.scrollBy(0, innerHeight * 0.85);
        await sleep(250);
        if (se.scrollTop === prev) break;
      }
      await sleep(1200); // chờ ảnh lazy-load tải xong
      window.scrollTo(0, startY);
      await sleep(300);
      const l = this.list();
      return { images_before: before, images_now: l.images.length, images_still_loading: l.pending };
    },

    pageInfo() {
      if (pageMode.active) pageMode.stop(false); // agent tự điều khiển, tắt chế độ dịch tự động
      const h1 = document.querySelector('h1');
      return {
        url: location.href, title: document.title, lang: document.documentElement.lang || '',
        heading: h1 ? h1.textContent.trim().slice(0, 120) : '',
      };
    },

    async handle(msg) {
      switch (msg.type) {
        case 'agent:pageInfo': return this.pageInfo();
        case 'agent:listImages': return this.list();
        case 'agent:loadMore': return this.loadMore();
        case 'agent:ocr': return this.ocr(msg);
        case 'agent:render': return this.render(msg);
        case 'agent:status': return this.status(msg);
        case 'agent:clear': return this.clear(msg);
        default: throw new Error('Lệnh agent không hợp lệ: ' + msg.type);
      }
    },
  };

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
      from.textContent = res.same && res.same[0]
        ? 'Đã là ' + langName(tl) + ' — không cần dịch'
        : langName(res.detected) + (res.engine === 'ollama' ? ' (AI máy)' : '') + ' →';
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
    if (typeof msg.type === 'string' && msg.type.startsWith('agent:')) {
      if (window !== window.top) return false; // agent làm việc với khung chính
      agentApi.handle(msg).then(
        (r) => sendResponse({ ok: true, ...r }),
        (e) => sendResponse({ ok: false, error: errMsg(e) })
      );
      return true;
    }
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
        if (window === window.top) sendResponse({ ok: true, ...pageMode.status(), host: topHostname(), ocr: ocrAuto.status() });
        return false;
      }
      case 'ocrLang': {
        if (msg.action === 'set' && typeof msg.code === 'string' && msg.code) chooseOcrLang(msg.code);
        if (window === window.top) sendResponse({ ok: true, ...pageMode.status(), host: topHostname(), ocr: ocrAuto.status() });
        return false;
      }
      case 'pageText': {
        if (msg.action === 'start') textMode.start();
        else if (msg.action === 'stop') textMode.stop();
        else if (msg.action === 'original') setView(!viewOriginal);
        else if (msg.action === 'toggle') {
          if (textMode.active) textMode.stop(); else textMode.start();
        }
        if (window === window.top) sendResponse({ ok: true, ...textMode.status() });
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
