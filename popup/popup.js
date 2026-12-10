import { TRANSLATE_LANGS, OCR_LANGS, getSettings } from '../shared/languages.js';
import { loadNote, saveNote, seriesKeyFromUrl } from '../shared/note.js';

const $ = (id) => document.getElementById(id);
const DEFAULT_OLLAMA_MODEL = 'translategemma:4b';
const OLLAMA_PRESETS = [
  ['translategemma:4b', 'TranslateGemma 4B'],
  ['qwen2.5:7b', 'Qwen2.5 7B Instruct'],
];
const target = $('target');
const srcSel = $('srcSel');
let srcPref = 'eng'; // ngôn ngữ nguồn đã lưu trong cài đặt

/** Hiện ngôn ngữ đang dùng cho trang (nếu có), không thì ngôn ngữ đã lưu. Không đụng vào khi đang mở danh sách. */
function renderSrc(ocr) {
  if (document.activeElement === srcSel) return;
  const code = (ocr && ocr.langs && ocr.langs[0]) || srcPref;
  if ([...srcSel.options].some((o) => o.value === code)) srcSel.value = code;
}

let savedTimer;
function flashSaved() {
  const s = $('saved');
  s.hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { s.hidden = true; }, 1000);
}
async function save(patch) {
  await chrome.storage.sync.set(patch);
  flashSaved();
}

// ─── Ghi chú dịch: lưu theo bộ truyện, tên riêng, xưng hô ───
const noteBox = $('noteBox');
let noteKey = '';
let noteSaving = Promise.resolve();

async function showNote(url) {
  const key = /^https?:/.test(url || '') ? seriesKeyFromUrl(url) : '';
  if (key === noteKey && document.activeElement === noteBox) return; // đang gõ thì không ghi đè
  noteKey = key;
  await noteSaving;
  const note = key ? await loadNote(key) : '';
  if (key !== noteKey) return;
  noteBox.value = note;
  updateGo();
}

noteBox.oninput = () => {
  const key = noteKey;
  const note = noteBox.value;
  noteSaving = noteSaving.then(async () => {
    await saveNote(key, note);
    flashSaved();
  }).catch((e) => console.warn('Không lưu được ghi chú:', e));
};

async function init() {
  const settings = await getSettings();

  for (const [code, name] of TRANSLATE_LANGS) target.add(new Option(name, code));
  target.value = settings.targetLang;
  target.onchange = () => save({ targetLang: target.value });

  // Ô "Dịch từ": ngôn ngữ chữ trong ảnh. Luôn mở cho chọn; chọn tay thì dùng luôn, không tự nhận diện nữa.
  for (const [code, name] of OCR_LANGS) srcSel.add(new Option(name, code));
  srcPref = settings.ocrLangs[0];
  renderSrc(null);
  srcSel.onchange = async () => {
    const code = srcSel.value;
    srcPref = code;
    srcSel.blur();
    await save({ ocrLangs: [code] });
    if (activeTab && tabOk) {
      try { pageTile.render(await sendTab('ocrLang', 'set', { code })); } catch (_) { /* ignore */ }
    }
  };

  // Nút nổi trên trang. Bật lại → bỏ luôn trang hiện tại khỏi danh sách "ẩn trên trang này".
  const dockBox = $('dockEnabled');
  dockBox.onchange = async () => {
    const { dockHidden: cur = [] } = await chrome.storage.sync.get({ dockHidden: [] });
    await save(dockBox.checked
      ? { dockEnabled: true, dockHidden: cur.filter((h) => h !== host) }
      : { dockEnabled: false });
  };

  // Bộ dịch: một ô chọn ở màn hình chính (Google mặc định, hoặc một mô hình Ollama)
  const sel = $('engineSel');
  let engine = settings.engine === 'ollama' ? 'ollama' : 'google';
  let ollamaModel = settings.ollamaModel || DEFAULT_OLLAMA_MODEL;

  function renderEngine() {
    const presets = OLLAMA_PRESETS.map(([id]) => id);
    const models = presets.includes(ollamaModel) ? presets : [...presets, ollamaModel];
    sel.textContent = '';
    sel.add(new Option('Google Translate', 'google'));
    for (const m of models) {
      const label = (OLLAMA_PRESETS.find(([id]) => id === m) || [m, m])[1];
      sel.add(new Option(label + ' (Ollama)', 'ollama:' + m));
    }
    sel.value = engine === 'ollama' ? 'ollama:' + ollamaModel : 'google';
    $('noteHint').hidden = engine !== 'google';
    if (engine === 'ollama') checkOllama(ollamaModel);
    else $('ollamaStatus').hidden = true;
  }
  sel.onchange = () => {
    if (sel.value === 'google') { engine = 'google'; save({ engine }); }
    else { engine = 'ollama'; ollamaModel = sel.value.slice('ollama:'.length); save({ engine, ollamaModel }); }
    renderEngine();
  };
  renderEngine();
}

let checkSeq = 0;
async function checkOllama(want) {
  const seq = ++checkSeq;
  const st = $('ollamaStatus');
  st.hidden = false;
  st.className = 'muted';
  st.textContent = 'Đang kiểm tra…';
  const r = await chrome.runtime.sendMessage({ type: 'ollamaStatus', override: { ollamaModel: want } });
  if (seq !== checkSeq) return; // đã đổi sang lựa chọn khác trong lúc chờ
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

// ─── Dịch trang đang xem (ảnh truyện / văn bản) ───
// Popup là cửa sổ riêng luôn mở → "trang hiện tại" là tab đang xem ở cửa sổ trình duyệt dùng gần nhất,
// và phải cập nhật lại mỗi khi đổi tab / đổi cửa sổ / tải trang mới.

let activeTab = null;
let host = '';
let tabOk = false;
let ownWindowId = null;
let refreshSeq = 0;

async function sendTab(type, action, extra = {}) {
  const tabId = activeTab.id;
  try {
    return await chrome.tabs.sendMessage(tabId, { type, action, ...extra });
  } catch (_) {
    // Trang mở trước khi cài extension → tiêm content script rồi thử lại
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/content.js'] });
    return chrome.tabs.sendMessage(tabId, { type, action, ...extra });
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
  $('goLabel').textContent = running ? 'Dừng dịch' : 'Dịch trang';
  go.classList.toggle('stop', running);

  // Đang dịch → khoá các lựa chọn (chế độ, ngôn ngữ, bộ dịch); muốn đổi thì bấm "Dừng dịch" trước.
  const busy = Object.values(tiles).some((x) => x.active);
  if (busy || tabOk) for (const x of Object.values(tiles)) x.el.disabled = busy;
  $('target').disabled = busy;
  srcSel.disabled = busy;
  $('engineSel').disabled = busy;
  noteBox.disabled = busy || !noteKey;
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
      if (tile.onStatus) tile.onStatus(null);
      updateGo();
    },
    render(st) {
      if (tile.onStatus) tile.onStatus(st);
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
pageTile.onStatus = (st) => renderSrc(st && st.ocr);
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
  showNote(tab && tab.url);
  tabOk = false;
  pageTile.reset();
  textTile.reset();
  setNote('');
  host = '';
  try { host = new URL(tab.url).hostname; } catch (_) { /* ignore */ }

  // Công tắc nút nổi theo trang đang xem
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
