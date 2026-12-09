import { TRANSLATE_LANGS, OCR_LANGS, getSettings } from '../shared/languages.js';

const $ = (id) => document.getElementById(id);
const target = $('target');
const input = $('input');
const output = $('output');
const btn = $('btnTranslate');

let savedTimer;
async function save(patch) {
  await chrome.storage.sync.set(patch);
  const s = $('saved');
  s.hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { s.hidden = true; }, 1000);
}

function langName(code) {
  const f = TRANSLATE_LANGS.find(([c]) => c === code) ||
    TRANSLATE_LANGS.find(([c]) => c.split('-')[0] === String(code || '').split('-')[0]);
  return f ? f[1] : code;
}

// ─── Màn hình chính ⇄ Cài đặt (nút bánh răng) ───

function showSettings(on) {
  $('home').hidden = on;
  $('settings').hidden = !on;
  $('btnSettings').classList.toggle('on', on);
  $('btnSettings').setAttribute('aria-pressed', String(on));
  $('btnSettings').title = on ? 'Quay lại' : 'Cài đặt';
  $('title').textContent = on ? 'Cài đặt' : 'Dịch Ảnh';
}
$('btnSettings').onclick = () => showSettings($('settings').hidden);

async function init() {
  const settings = await getSettings();

  for (const [code, name] of TRANSLATE_LANGS) target.add(new Option(name, code));
  target.value = settings.targetLang;
  target.onchange = () => save({ targetLang: target.value });

  const box = $('ocrLangs');
  for (const [code, name] of OCR_LANGS) {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = code;
    cb.checked = settings.ocrLangs.includes(code);
    cb.onchange = () => {
      const langs = [...box.querySelectorAll('input:checked')].map((c) => c.value);
      if (!langs.length) { cb.checked = true; return; } // phải có ít nhất 1
      save({ ocrLangs: langs });
    };
    label.append(cb, document.createTextNode(name));
    box.appendChild(label);
  }

  for (const r of document.querySelectorAll('input[name=selMode]')) {
    r.checked = r.value === settings.selectionMode;
    r.onchange = () => save({ selectionMode: r.value });
  }

  // Nút nổi trên trang. Bật lại → bỏ luôn trang hiện tại khỏi danh sách "ẩn trên trang này".
  // (trạng thái theo tab đang xem → cập nhật trong refreshTarget)
  const dockBox = $('dockEnabled');
  dockBox.onchange = async () => {
    const { dockHidden: cur = [] } = await chrome.storage.sync.get({ dockHidden: [] });
    await save(dockBox.checked
      ? { dockEnabled: true, dockHidden: cur.filter((h) => h !== host) }
      : { dockEnabled: false });
  };

  // Bộ dịch
  const engBox = $('ollamaBox');
  const model = $('ollamaModel');
  model.value = settings.ollamaModel;
  for (const r of document.querySelectorAll('input[name=engine]')) {
    r.checked = r.value === settings.engine;
    r.onchange = async () => {
      await save({ engine: r.value });
      engBox.hidden = r.value !== 'ollama';
      if (r.value === 'ollama') checkOllama();
    };
  }
  engBox.hidden = settings.engine !== 'ollama';
  model.onchange = () => save({ ollamaModel: model.value.trim() || 'translategemma:4b' }).then(checkOllama);
  $('btnCheck').onclick = checkOllama;
  if (settings.engine === 'ollama') checkOllama();

  // Khôi phục nội dung đang gõ dở
  const { popupDraft = '' } = await chrome.storage.session.get('popupDraft').catch(() => ({}));
  input.value = popupDraft;
  input.oninput = () => chrome.storage.session.set({ popupDraft: input.value }).catch(() => {});
}

async function checkOllama() {
  const st = $('ollamaStatus');
  st.className = 'muted';
  st.textContent = 'Đang kiểm tra…';
  const want = $('ollamaModel').value.trim() || 'translategemma:4b';
  const r = await chrome.runtime.sendMessage({ type: 'ollamaStatus', override: { ollamaModel: want } });
  if (!r || !r.ok) {
    st.className = 'muted bad';
    st.textContent = (r && r.error ? r.error : 'Không kết nối được Ollama') + '. Hãy mở ứng dụng Ollama. (Tạm thời sẽ dùng Google.)';
  } else if (!r.hasModel) {
    st.className = 'muted bad';
    st.textContent = `Ollama đang chạy nhưng chưa có "${want}". Mở terminal chạy: ollama pull ${want}`;
  } else {
    st.className = 'muted ok';
    st.textContent = `✓ Đã kết nối Ollama, mô hình "${want}" sẵn sàng.`;
  }
}

// ─── Dịch nhanh ───

async function translate() {
  const text = input.value.trim();
  if (!text) return;
  btn.disabled = true;
  btn.textContent = 'Đang dịch…';
  output.hidden = false;
  output.className = 'output';
  output.textContent = '…';
  $('btnCopy').hidden = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'translate', text, targetLang: target.value });
    if (!res || !res.ok) throw new Error((res && res.error) || 'Dịch thất bại');
    output.textContent = res.translations[0];
    $('detected').textContent = res.same && res.same[0]
      ? 'Đã là ' + langName(target.value) + ' — không cần dịch'
      : langName(res.detected) + ' → ' + langName(target.value) +
        (res.engine === 'ollama' ? ' · AI trên máy' : '') + (res.warning ? ' ⚠' : '');
    $('detected').title = res.warning || '';
    $('btnCopy').hidden = false;
  } catch (e) {
    output.className = 'output error';
    output.textContent = 'Lỗi: ' + (e.message || e);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Dịch';
  }
}

btn.onclick = translate;
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); translate(); }
});
$('btnCopy').onclick = async () => {
  await navigator.clipboard.writeText(output.textContent);
  $('btnCopy').textContent = 'Đã chép ✓';
  setTimeout(() => { $('btnCopy').textContent = 'Sao chép'; }, 1500);
};

// ─── Dịch trang đang xem (ảnh truyện / văn bản) ───
// Popup là cửa sổ riêng luôn mở → "trang hiện tại" là tab đang xem ở cửa sổ trình duyệt dùng gần nhất,
// và phải cập nhật lại mỗi khi đổi tab / đổi cửa sổ / tải trang mới.

let activeTab = null;
let host = '';
let tabOk = false;
let targetWindowId = null; // cửa sổ trình duyệt để mở side panel
let ownWindowId = null;
let refreshSeq = 0;

async function sendTab(type, action) {
  const tabId = activeTab.id;
  try {
    return await chrome.tabs.sendMessage(tabId, { type, action });
  } catch (_) {
    // Trang mở trước khi cài extension → tiêm content script rồi thử lại
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/content.js'] });
    return chrome.tabs.sendMessage(tabId, { type, action });
  }
}

/** Ô chọn chế độ (chưa dịch ngay — bấm nút "Dịch trang" mới chạy). Dòng phụ hiện trạng thái khi đang chạy. */
const tiles = {};
let selected = null;

function select(key) {
  selected = key;
  for (const [k, t] of Object.entries(tiles)) {
    t.el.classList.toggle('selected', k === key);
    t.el.setAttribute('aria-pressed', String(k === key));
  }
  updateGo();
}

function updateGo() {
  const go = $('btnGo');
  const t = selected && tiles[selected];
  go.disabled = !t || !tabOk;
  const running = !!(t && t.active);
  go.textContent = running ? 'Dừng dịch' : 'Dịch trang';
  go.classList.toggle('stop', running);
}
$('btnGo').onclick = () => { if (selected) tiles[selected].toggle(); };

function makeTile(key, id, statusId, msgType, describe) {
  const b = $(id);
  const sub = $(statusId);
  const idle = sub.textContent;
  const tile = {
    active: false,
    reset() {
      tile.active = false;
      b.disabled = true;
      b.classList.remove('on');
      sub.textContent = idle;
      updateGo();
    },
    render(st) {
      tile.active = !!(st && st.active);
      b.disabled = false;
      b.classList.toggle('on', tile.active);
      sub.textContent = tile.active ? describe(st) : idle;
      if (tile.active && !selected) select(key); // đang chạy sẵn (bật từ phím tắt/nút nổi) → tự chọn
      updateGo();
    },
    error(e) { sub.textContent = 'Lỗi: ' + (e.message || e); },
    async toggle() {
      try { tile.render(await sendTab(msgType, tile.active ? 'stop' : 'start')); } catch (e) { tile.error(e); }
    },
    async refresh() {
      const tab = activeTab;
      try {
        const st = await sendTab(msgType, 'status');
        if (tab === activeTab) tile.render(st);
      } catch (_) { /* ignore */ }
    },
  };
  tile.el = b;
  tiles[key] = tile;
  b.onclick = () => select(key);
  return tile;
}

const pageTile = makeTile('page', 'btnPage', 'pageStatus', 'pageMode',
  (st) => (st.total ? `Đã dịch ${st.done}/${st.total} ảnh` : 'Đang tìm ảnh…'));
const textTile = makeTile('text', 'btnText', 'textStatus', 'pageText',
  (st) => (st.total && st.done < st.total ? `Đang dịch ${st.done}/${st.total} đoạn` : `Đã dịch ${st.done || 0} đoạn`));

function setNote(text) {
  $('pageNote').hidden = !text;
  $('pageNote').textContent = text || '';
}

async function getTargetTab() {
  const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (!w) return null;
  const [t] = await chrome.tabs.query({ active: true, windowId: w.id });
  return t || null;
}

/** force = false: vẫn đúng tab & URL cũ thì thôi (tiến độ đã có vòng cập nhật mỗi giây). */
async function refreshTarget(force = true) {
  const seq = ++refreshSeq;
  const tab = await getTargetTab();
  if (seq !== refreshSeq) return;
  if (!force && tab && activeTab && tab.id === activeTab.id && tab.url === activeTab.url) return;
  activeTab = tab;
  targetWindowId = tab ? tab.windowId : null;
  tabOk = false;
  pageTile.reset();
  textTile.reset();
  setNote('');
  host = '';
  try { host = new URL(tab.url).hostname; } catch (_) { /* ignore */ }

  // Công tắc nút nổi (Cài đặt) theo trang đang xem
  const { dockEnabled = true, dockHidden = [] } =
    await chrome.storage.sync.get({ dockEnabled: true, dockHidden: [] });
  if (seq !== refreshSeq) return;
  $('dockEnabled').checked = dockEnabled && !dockHidden.includes(host);

  if (!tab || !/^https?:/.test(tab.url || '')) return setNote('Không dùng được ở trang này');

  try {
    const st = await sendTab('pageMode', 'status');
    if (seq !== refreshSeq) return;
    pageTile.render(st);
  } catch (_) {
    if (seq !== refreshSeq) return;
    return setNote('Không dùng được ở trang này');
  }
  tabOk = true;
  updateGo();
  textTile.refresh();
}

// Theo dõi tab đang xem
chrome.tabs.onActivated.addListener(() => refreshTarget(false));
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (activeTab && tabId === activeTab.id && info.status === 'complete') refreshTarget();
});
chrome.windows.onFocusChanged.addListener((id) => {
  if (id !== chrome.windows.WINDOW_ID_NONE && id !== ownWindowId) refreshTarget(false);
});
// Tiến độ dịch (kể cả khi bật/tắt bằng nút nổi hay phím tắt trên trang)
setInterval(() => { if (tabOk) { pageTile.refresh(); textTile.refresh(); } }, 1000);

// sidePanel.open phải gọi ngay trong cú bấm (không await gì trước đó) → dùng id cửa sổ lấy sẵn
$('btnAgent').onclick = () => {
  if (targetWindowId == null) return;
  chrome.sidePanel.open({ windowId: targetWindowId })
    .catch((e) => setNote('Không mở được side panel: ' + (e.message || e)));
};

// ─── Cửa sổ tự co giãn chiều cao theo nội dung (chiều rộng/vị trí do người dùng kéo) ───
let fitQueued = false;
function fitWindow() {
  if (fitQueued || ownWindowId == null) return;
  fitQueued = true;
  requestAnimationFrame(() => {
    fitQueued = false;
    const frame = window.outerHeight - window.innerHeight;
    const want = Math.min(screen.availHeight - 20, Math.ceil(document.body.getBoundingClientRect().height) + frame);
    if (Math.abs(want - window.outerHeight) > 2) chrome.windows.update(ownWindowId, { height: want }).catch(() => {});
  });
}
new ResizeObserver(fitWindow).observe(document.body);

chrome.windows.getCurrent().then((w) => {
  if (w.type === 'popup') { ownWindowId = w.id; fitWindow(); }
});

refreshTarget();
init();
