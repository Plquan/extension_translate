// Giao diện Side Panel: nhận yêu cầu bằng ngôn ngữ tự nhiên, chạy agent, hiển thị kế hoạch / tool / bộ nhớ.
// Agent chạy ngay trong trang side panel (sống lâu hơn service worker, gọi trực tiếp được LLM và tab).

import { PROVIDERS, checkConnection } from './llm.js';
import { createAgent } from './orchestrator.js';
import { createMemoryStore, seriesKeyFromUrl, upsertGlossary, removeGlossary } from './memory.js';
import { TRANSLATE_LANGS, LANG_EN, getSettings } from '../shared/languages.js';
import { errMsg, truncate } from './util.js';

const $ = (id) => document.getElementById(id);
const log = $('log');
const memoryStore = createMemoryStore();

// ─────────────────────────── Cấu hình mô hình ───────────────────────────

const CONFIG_KEY = 'agentConfig';
let config = { provider: 'ollama', baseUrl: PROVIDERS.ollama.baseUrl, model: PROVIDERS.ollama.model, apiKey: '' };

async function loadConfig() {
  const r = await chrome.storage.local.get(CONFIG_KEY);
  config = { ...config, ...(r[CONFIG_KEY] || {}) };
}
async function saveConfig() {
  await chrome.storage.local.set({ [CONFIG_KEY]: config });
  renderBadge();
}
function renderBadge() {
  $('modelBadge').textContent = `${config.provider === 'ollama' ? 'Ollama' : 'API'} · ${config.model}`;
}

async function initSettings() {
  const prov = $('provider');
  for (const [k, p] of Object.entries(PROVIDERS)) prov.add(new Option(p.label, k));
  const fill = () => {
    prov.value = config.provider;
    $('baseUrl').value = config.baseUrl;
    $('model').value = config.model;
    $('apiKey').value = config.apiKey || '';
    $('keyRow').hidden = !PROVIDERS[config.provider].needsKey;
  };
  fill();
  prov.onchange = async () => {
    const p = PROVIDERS[prov.value];
    config = { ...config, provider: prov.value, baseUrl: p.baseUrl, model: p.model };
    fill();
    await saveConfig();
  };
  for (const id of ['baseUrl', 'model', 'apiKey']) {
    $(id).onchange = async () => { config[id] = $(id).value.trim(); await saveConfig(); };
  }
  const tl = $('targetLang');
  for (const [code, name] of TRANSLATE_LANGS) tl.add(new Option(name, code));
  tl.value = (await getSettings()).targetLang;
  tl.onchange = () => chrome.storage.sync.set({ targetLang: tl.value });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'sync' && ch.targetLang && ch.targetLang.newValue) tl.value = ch.targetLang.newValue;
  });
  $('btnCheck').onclick = async () => {
    const st = $('checkStatus');
    st.className = 'muted';
    st.textContent = 'Đang kiểm tra…';
    const r = await checkConnection(config);
    st.className = r.ok ? 'ok' : 'bad';
    st.textContent = (r.ok ? '✓ ' : '✗ ') + r.message;
  };
  renderBadge();
}

// Chỉ mở một khung (mô hình AI / bộ nhớ) mỗi lúc
const PANELS = { settings: 'btnSettings', memoryPanel: 'btnMemory' };
function togglePanel(id) {
  const open = $(id).hidden;
  for (const [pid, btn] of Object.entries(PANELS)) {
    $(pid).hidden = !(open && pid === id);
    $(btn).classList.toggle('on', open && pid === id);
  }
}
$('btnSettings').onclick = () => togglePanel('settings');
$('btnMemory').onclick = () => { togglePanel('memoryPanel'); refreshMemoryPanel(); };

// ─────────────────────────── Tab hiện tại & kết nối trang ───────────────────────────

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

/** Gửi lệnh tới content script (khung chính); chưa có thì tiêm vào. */
async function pageCall(tabId, msg) {
  let r;
  try {
    r = await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 });
  } catch (e) {
    if (!/Receiving end|establish connection/i.test(errMsg(e))) throw e;
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/content.js'] });
    r = await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 });
  }
  if (!r) throw new Error('Trang không phản hồi (hãy tải lại trang).');
  if (!r.ok) throw new Error(r.error || 'Lỗi trên trang');
  return r;
}

async function machineTranslate(texts, targetLang) {
  const r = await chrome.runtime.sendMessage({ type: 'translate', texts, targetLang, engine: 'google' });
  if (!r || !r.ok) throw new Error((r && r.error) || 'Dịch máy thất bại');
  return r.translations;
}

// Mỗi tab một agent (giữ hội thoại / ngữ cảnh riêng)
const agents = new Map();
function agentFor(tabId) {
  if (!agents.has(tabId)) {
    agents.set(tabId, createAgent({
      llmConfig: () => config,
      emit: onEvent,
      env: {
        page: (msg) => pageCall(tabId, msg),
        mt: machineTranslate,
        memoryStore,
        getSettings,
        langName: (c) => LANG_EN[c] || c,
      },
    }));
  }
  return agents.get(tabId);
}

// ─────────────────────────── Hiển thị sự kiện của agent ───────────────────────────

const TOOL_LABELS = {
  update_plan: '📋 Lập kế hoạch',
  inspect_page: '🔎 Xem trang',
  list_images: '🖼 Liệt kê ảnh',
  load_more_images: '📜 Tải thêm ảnh',
  ocr_image: '🔤 Thử OCR',
  translate_images: '🌐 Dịch ảnh (Translator + Reviewer)',
  update_memory: '🧠 Ghi nhớ',
  clear_translations: '🧹 Xoá bản dịch',
};

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function scrollDown() {
  log.scrollTop = log.scrollHeight;
}

function add(node) {
  const w = log.querySelector('.welcome');
  if (w) w.remove();
  log.appendChild(node);
  scrollDown();
  return node;
}

/** Markdown tối giản: **đậm**, `code`. Luôn escape HTML trước. */
function renderText(node, text) {
  const esc = String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  node.innerHTML = esc.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
}

function argsSummary(name, a) {
  if (!a) return '';
  if (name === 'translate_images') return `#${(a.image_ids || []).join(', #')}` + (a.ocr_langs ? ` · ${a.ocr_langs.join('+')}` : '') + (a.instructions ? ` · “${a.instructions}”` : '');
  if (name === 'ocr_image') return `#${a.image_id}` + (a.ocr_langs ? ` · ${a.ocr_langs.join('+')}` : '');
  if (name === 'update_plan') return '';
  const s = JSON.stringify(a);
  return s === '{}' ? '' : s;
}

function resultSummary(name, r) {
  if (!r) return '';
  if (r.error) return '✗ ' + r.error;
  switch (name) {
    case 'inspect_page':
      return `${r.images_found} ảnh (đã dịch ${r.images_translated}, đang tải ${r.images_still_loading}) · bộ nhớ: ${r.memory.glossary_size} thuật ngữ, OCR ${r.memory.known_ocr_langs ? r.memory.known_ocr_langs.join('+') : 'chưa biết'}`;
    case 'list_images':
      return `${r.total} ảnh`;
    case 'load_more_images':
      return `${r.images_before} → ${r.images_now} ảnh`;
    case 'ocr_image':
      return `Chất lượng: ${r.quality} (${r.avg_confidence}%) · ${r.blocks} đoạn` + (r.text_preview && r.text_preview.length ? ` · “${truncate(r.text_preview[0], 50)}”` : '');
    case 'translate_images': {
      const s = r.summary;
      return `Xong ${s.done} · không có chữ ${s.no_text} · lỗi ${s.errors}` +
        (r.learned_terms_saved_to_memory ? ` · học ${r.learned_terms_saved_to_memory.length} thuật ngữ mới` : '') +
        (r.untranslated_remaining != null ? ` · còn ${r.untranslated_remaining} ảnh chưa dịch` : '');
    }
    case 'update_memory':
      return 'Đã lưu: ' + Object.keys(r.changes || {}).join(', ');
    case 'clear_translations':
      return `Đã xoá ${r.cleared} bản dịch`;
    case 'update_plan':
      return 'Đã cập nhật';
    default:
      return truncate(JSON.stringify(r), 120);
  }
}

let currentTool = null;
let thinkingEl = null;
let lastFinal = null;
const toolCards = new Map();

function clearThinking() {
  if (thinkingEl) { thinkingEl.remove(); thinkingEl = null; }
}

function renderPlan(steps) {
  const box = $('plan');
  const list = $('planList');
  list.textContent = '';
  const icon = { pending: '○', in_progress: '▶', done: '✓', skipped: '–' };
  for (const s of steps) {
    const li = el('li', s.status);
    li.append(el('span', null, icon[s.status] || '○'), el('span', null, s.step));
    list.appendChild(li);
  }
  box.hidden = !steps.length;
}

function onEvent(ev) {
  switch (ev.type) {
    case 'thinking':
      clearThinking();
      thinkingEl = add(el('div', 'msg think'));
      thinkingEl.append(el('span', 'spin'), document.createTextNode(` Agent đang suy nghĩ… (bước ${ev.step})`));
      break;
    case 'assistant': {
      clearThinking();
      const m = add(el('div', 'msg agent'));
      renderText(m, ev.text);
      break;
    }
    case 'plan':
      renderPlan(ev.steps);
      break;
    case 'tool_start': {
      clearThinking();
      const card = el('div', 'tool');
      const hd = el('div', 'hd');
      const st = el('span', 'st');
      st.appendChild(el('span', 'spin'));
      hd.append(st, el('span', 'name', TOOL_LABELS[ev.name] || ev.name), el('span', 'args', argsSummary(ev.name, ev.args)));
      card.append(hd, el('div', 'progs'));
      card.querySelector('.progs').hidden = true;
      toolCards.set(ev.id, card);
      currentTool = card;
      add(card);
      break;
    }
    case 'tool_end': {
      const card = toolCards.get(ev.id);
      if (!card) break;
      card.querySelector('.st').textContent = ev.ok ? '✓' : '✗';
      if (!ev.ok) card.classList.add('fail');
      if (ev.name !== 'update_plan') {
        card.appendChild(el('div', 'sum', resultSummary(ev.name, ev.result)));
        const det = el('details');
        det.append(el('summary', null, 'Chi tiết'), el('pre', null, JSON.stringify(ev.result, null, 1)));
        card.appendChild(det);
      } else {
        card.remove(); // kế hoạch đã hiện ở khung trên cùng
      }
      if (currentTool === card) currentTool = null;
      scrollDown();
      break;
    }
    case 'progress': {
      const line = el('div', ev.error ? 'error' : ev.ok ? 'ok' : '', ev.text);
      if (currentTool) {
        const p = currentTool.querySelector('.progs');
        p.hidden = false;
        p.appendChild(line);
        scrollDown();
      } else {
        add(el('div', 'warn', ev.text));
      }
      break;
    }
    case 'reflect':
      add(el('div', 'reflect', '🔁 ' + ev.text));
      break;
    case 'warn':
      add(el('div', 'warn', '⚠ ' + ev.text));
      break;
    case 'memory':
      renderMemory(ev.memory);
      break;
    case 'final': {
      clearThinking();
      lastFinal = add(el('div', 'msg agent final'));
      renderText(lastFinal, ev.text);
      break;
    }
    default:
      break;
  }
}

// ─────────────────────────── Bộ nhớ ───────────────────────────

let shownMemory = null;

function renderMemory(mem) {
  shownMemory = mem;
  if (!mem) return;
  $('seriesKey').textContent = mem.key;
  $('memOcr').textContent = mem.ocrLangs ? mem.ocrLangs.join(' + ') : 'chưa biết';
  if (!mem.ocrLangs) {
    // Bộ truyện mới: hiện ngôn ngữ đã kiểm chứng trên cùng trang web (agent sẽ dùng luôn, không dò lại)
    const host = mem.key.split('/')[0];
    memoryStore.getSiteOcr(host).then((site) => {
      if (site && shownMemory === mem && !mem.ocrLangs) $('memOcr').textContent = site.langs.join(' + ') + ' (theo trang web ' + host + ')';
    }).catch(() => {});
  }
  $('memChapters').textContent = mem.history.length;
  if (document.activeElement !== $('memStyle')) $('memStyle').value = mem.style || '';
  $('memCount').textContent = mem.glossary.length;
  const tb = $('glossary').querySelector('tbody');
  tb.textContent = '';
  for (const g of [...mem.glossary].reverse()) {
    const tr = document.createElement('tr');
    const src = el('td', null, g.source);
    const tgt = el('td', null, g.target);
    if (g.note) tgt.title = g.note;
    if (g.auto) tgt.appendChild(el('span', 'auto', 'tự học'));
    const del = el('td', 'del');
    const b = el('button', null, '✕');
    b.title = 'Xoá thuật ngữ';
    b.onclick = () => editMemory((m) => removeGlossary(m, [g.source]));
    del.appendChild(b);
    tr.append(src, el('td', 'arrow', '→'), tgt, del);
    tb.appendChild(tr);
  }
}

async function currentMemory() {
  const tab = await activeTab();
  if (!tab || !/^https?:/.test(tab.url || '')) return null;
  return memoryStore.load(seriesKeyFromUrl(tab.url));
}

async function refreshMemoryPanel() {
  const mem = await currentMemory();
  if (mem) renderMemory(mem);
}

/** Sửa bộ nhớ từ giao diện; đồng bộ với agent đang giữ bộ nhớ đó (nếu có). */
async function editMemory(fn) {
  const mem = await currentMemory();
  if (!mem) return;
  for (const a of agents.values()) {
    if (a.memory && a.memory.key === mem.key) { fn(a.memory); await memoryStore.save(a.memory); renderMemory(a.memory); return; }
  }
  fn(mem);
  await memoryStore.save(mem);
  renderMemory(mem);
}

$('btnSaveStyle').onclick = () => editMemory((m) => { m.style = $('memStyle').value.trim(); });
$('btnAddTerm').onclick = () => {
  const source = $('gSrc').value.trim();
  const target = $('gTgt').value.trim();
  if (!source || !target) return;
  editMemory((m) => upsertGlossary(m, [{ source, target }]));
  $('gSrc').value = '';
  $('gTgt').value = '';
};
$('btnForget').onclick = async () => {
  const mem = await currentMemory();
  if (!mem || !confirm(`Xoá toàn bộ bộ nhớ của "${mem.key}"?`)) return;
  await memoryStore.setSiteOcr(mem.key.split('/')[0], null); // quên cả ngôn ngữ OCR đã nhớ cho trang web
  await editMemory((m) => { m.glossary = []; m.style = ''; m.ocrLangs = null; m.notes = []; m.history = []; });
};

chrome.tabs.onActivated.addListener(() => refreshMemoryPanel());
chrome.tabs.onUpdated.addListener((_id, info) => { if (info.url) refreshMemoryPanel(); });

// ─────────────────────────── Gửi yêu cầu ───────────────────────────

let controller = null;

function setBusy(busy) {
  $('btnSend').hidden = busy;
  $('btnStop').hidden = !busy;
  $('input').disabled = busy;
  for (const b of $('chips').querySelectorAll('button')) b.disabled = busy;
}

async function sendRequest(text) {
  text = text.trim();
  if (!text || controller) return;
  const tab = await activeTab();
  if (!tab || !/^https?:/.test(tab.url || '')) {
    add(el('div', 'error', 'Hãy mở một trang web (http/https) chứa truyện rồi thử lại.'));
    return;
  }
  add(el('div', 'msg user', text));
  $('input').value = '';
  controller = new AbortController();
  setBusy(true);
  const t0 = Date.now();
  lastFinal = null;
  try {
    const agent = agentFor(tab.id);
    await agent.send(text, { signal: controller.signal });
    if (lastFinal) lastFinal.appendChild(el('div', 'meta', `⏱ ${Math.round((Date.now() - t0) / 1000)} giây`));
  } catch (e) {
    clearThinking();
    if (e.name === 'AbortError' || controller.signal.aborted) add(el('div', 'warn', '⏹ Đã dừng agent.'));
    else add(el('div', 'error', 'Lỗi: ' + errMsg(e) + (/kết nối|connect|fetch/i.test(errMsg(e)) ? '\nKiểm tra cài đặt mô hình AI (nút bánh răng).' : '')));
  } finally {
    controller = null;
    setBusy(false);
    $('input').focus();
  }
}

$('btnSend').onclick = () => sendRequest($('input').value);
$('btnStop').onclick = () => { if (controller) controller.abort(); };
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendRequest($('input').value); }
});
for (const b of $('chips').querySelectorAll('button')) b.onclick = () => sendRequest(b.dataset.q);

$('btnNew').onclick = async () => {
  if (controller) return;
  const tab = await activeTab();
  if (tab) agents.delete(tab.id);
  log.textContent = '';
  renderPlan([]);
  add(el('div', 'muted small', 'Đã bắt đầu hội thoại mới. Bộ nhớ bộ truyện vẫn được giữ.'));
};

// Cấu hình thay đổi → agent mới dùng cấu hình mới
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[CONFIG_KEY]) {
    config = { ...config, ...(changes[CONFIG_KEY].newValue || {}) };
  }
});

(async () => {
  await loadConfig();
  await initSettings();
  refreshMemoryPanel();
  $('input').focus();
})();
