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

async function init() {
  const settings = await getSettings();

  for (const [code, name] of TRANSLATE_LANGS) {
    const o = document.createElement('option');
    o.value = code;
    o.textContent = name;
    target.appendChild(o);
  }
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
  input.focus();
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

async function translate() {
  const text = input.value.trim();
  if (!text) return;
  btn.disabled = true;
  btn.textContent = 'Đang dịch…';
  output.hidden = false;
  output.className = 'output';
  output.textContent = '…';
  $('outActions').hidden = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'translate', text, targetLang: target.value });
    if (!res || !res.ok) throw new Error((res && res.error) || 'Dịch thất bại');
    output.textContent = res.translations[0];
    $('detected').textContent = 'Nhận diện: ' + langName(res.detected) +
      (res.engine === 'ollama' ? ' · AI trên máy' : ' · Google') + (res.warning ? ' ⚠' : '');
    if (res.warning) $('detected').title = res.warning;
    $('outActions').hidden = false;
  } catch (e) {
    output.className = 'output error';
    output.textContent = 'Lỗi: ' + (e.message || e);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Dịch';
  }
}

// ─── Dịch cả trang (truyện tranh) ───

let activeTab = null;
let pageActive = false;

async function sendPage(action) {
  try {
    return await chrome.tabs.sendMessage(activeTab.id, { type: 'pageMode', action });
  } catch (_) {
    // Trang mở trước khi cài extension → tiêm content script rồi thử lại
    await chrome.scripting.executeScript({ target: { tabId: activeTab.id, allFrames: true }, files: ['content/content.js'] });
    return chrome.tabs.sendMessage(activeTab.id, { type: 'pageMode', action });
  }
}

function renderPage(st) {
  const b = $('btnPage');
  pageActive = !!(st && st.active);
  b.disabled = false;
  b.textContent = pageActive ? 'Dừng dịch trang này' : 'Dịch tất cả ảnh trên trang này';
  b.classList.toggle('danger', pageActive);
  $('pageStatus').textContent = pageActive
    ? (st.total ? `Đã xử lý ${st.done}/${st.total} ảnh` : 'Đang tìm ảnh truyện…')
    : '';
}

async function initPage() {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try { host = new URL(activeTab.url).hostname; } catch (_) { /* ignore */ }
  if (!activeTab || !/^https?:/.test(activeTab.url || '')) {
    $('pageStatus').textContent = 'Không dùng được trên trang này.';
    return;
  }
  $('siteName').textContent = host;
  const { autoSites = [] } = await chrome.storage.sync.get({ autoSites: [] });
  const auto = $('autoSite');
  auto.disabled = false;
  auto.checked = autoSites.includes(host);
  auto.onchange = async () => {
    const { autoSites: cur = [] } = await chrome.storage.sync.get({ autoSites: [] });
    const next = auto.checked ? [...new Set([...cur, host])] : cur.filter((h) => h !== host);
    await save({ autoSites: next });
    if (auto.checked && !pageActive) renderPage(await sendPage('start'));
  };

  try { renderPage(await sendPage('status')); } catch (e) {
    $('pageStatus').textContent = 'Không dùng được trên trang này.';
    return;
  }
  $('btnPage').onclick = async () => {
    try { renderPage(await sendPage(pageActive ? 'stop' : 'start')); } catch (e) {
      $('pageStatus').textContent = 'Lỗi: ' + (e.message || e);
    }
  };
  // Cập nhật tiến độ khi popup đang mở
  setInterval(async () => {
    if (!pageActive) return;
    try { renderPage(await sendPage('status')); } catch (_) { /* ignore */ }
  }, 1000);
}

initPage();

btn.onclick = translate;
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); translate(); }
});
$('btnCopy').onclick = async () => {
  await navigator.clipboard.writeText(output.textContent);
  $('btnCopy').textContent = 'Đã chép ✓';
  setTimeout(() => { $('btnCopy').textContent = 'Sao chép'; }, 1500);
};

init();
