import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, assessOcr } from '../agent/util.js';
import { seriesKeyFromUrl, emptyMemory, upsertGlossary, relevantGlossary, createMemoryStore } from '../agent/memory.js';
import { salvageToolCalls } from '../agent/llm.js';
import { reviewTranslations, keptNames, isCleanTerm } from '../agent/pipeline.js';
import { TOOL_MAP } from '../agent/tools.js';
import { compactHistory, cleanFinal } from '../agent/orchestrator.js';

test('extractJson chịu được code fence, chữ thừa, <think>, dấu phẩy thừa', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('Here:\n```json\n{"a":[1,2,],}\n```'), { a: [1, 2] });
  assert.deepEqual(extractJson('<think>hmm {x}</think> Kết quả: {"t":"a } b"} xong'), { t: 'a } b' });
  assert.equal(extractJson('không có json'), undefined);
});

test('assessOcr phân loại chất lượng', () => {
  assert.equal(assessOcr([]).verdict, 'empty');
  assert.equal(assessOcr([{ text: 'Where are you going?', conf: 91 }]).verdict, 'good');
  assert.equal(assessOcr([{ text: '~|= ;;', conf: 40 }, { text: 'xx', conf: 45 }]).verdict, 'poor');
});

test('seriesKeyFromUrl bỏ phần chỉ số chương', () => {
  assert.equal(seriesKeyFromUrl('https://www.site.com/truyen/solo-leveling/chap-45.html'), 'site.com/truyen/solo-leveling');
  assert.equal(seriesKeyFromUrl('https://site.com/solo-leveling-chapter-45/'), 'site.com/solo-leveling');
  assert.equal(seriesKeyFromUrl('https://site.com/manga/one-piece/1100'), 'site.com/manga/one-piece');
  assert.equal(seriesKeyFromUrl('https://site.com/read/abc/chuong-3?page=2'), 'site.com/read/abc');
  assert.equal(
    seriesKeyFromUrl('https://site.com/truyen/solo-leveling/chap-45.html'),
    seriesKeyFromUrl('https://site.com/truyen/solo-leveling/chap-46.html'),
  );
});

test('glossary: mục tự học không ghi đè mục người dùng đặt', () => {
  const m = emptyMemory('k');
  upsertGlossary(m, [{ source: 'Jin-Woo', target: 'Jin-Woo' }]);
  upsertGlossary(m, [{ source: 'jin-woo', target: 'Tấn Vũ' }], { auto: true });
  assert.equal(m.glossary.length, 1);
  assert.equal(m.glossary[0].target, 'Jin-Woo');
  upsertGlossary(m, [{ source: 'Hunter', target: 'Thợ săn' }], { auto: true });
  upsertGlossary(m, [{ source: 'Hunter', target: 'Hunter' }]);
  assert.equal(m.glossary.find((g) => g.source === 'Hunter').target, 'Hunter');
  assert.deepEqual(relevantGlossary(m, ['the hunter came']).map((g) => g.source), ['Hunter']);
  upsertGlossary(m, [{ source: '진우', target: 'Jinwoo (character)' }]);
  assert.deepEqual(m.glossary.find((g) => g.source === '진우'), { source: '진우', target: 'Jinwoo', note: 'character', auto: false });
});

test('memory store lưu và đọc lại', async () => {
  const data = {};
  const area = { get: async (k) => ({ [k]: data[k] }), set: async (o) => Object.assign(data, o) };
  const store = createMemoryStore(area);
  const m = await store.load('x');
  upsertGlossary(m, [{ source: 'A', target: 'B' }]);
  await store.save(m);
  assert.equal((await store.load('x')).glossary[0].target, 'B');
  assert.equal((await store.list()).length, 1);
});

test('salvageToolCalls nhận lời gọi tool viết dạng văn bản', () => {
  const calls = salvageToolCalls('<tool_call>{"name":"list_images","arguments":{"only_untranslated":true}}</tool_call>', ['list_images']);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, { only_untranslated: true });
  assert.equal(salvageToolCalls('{"name":"rm_rf","arguments":{}}', ['list_images']).length, 0);
});

test('reviewer phát hiện tràn bong bóng, sai thuật ngữ, bỏ sót', () => {
  const blocks = [
    { i: 0, text: 'Hi', conf: 90 },
    { i: 1, text: 'Sung Jin-Woo is here', conf: 90 },
    { i: 2, text: 'I will kill you all', conf: 90 },
  ];
  const translations = new Map([[0, 'Xin chào bạn thân mến của tôi ơi'], [1, 'Tấn Vũ ở đây'], [2, 'I will kill you all']]);
  const report = [{ i: 0, scale: 0.4, overflow: true }, { i: 1, scale: 1, overflow: false }, { i: 2, scale: 1, overflow: false }];
  const issues = reviewTranslations({ blocks, translations, report, glossary: [{ source: 'Jin-Woo', target: 'Jin-Woo' }] });
  const types = Object.fromEntries(issues.map((x) => [x.i, x.problems.map((p) => p.type)]));
  assert.deepEqual(types, { 0: ['too_long'], 1: ['glossary'], 2: ['untranslated'] });
});

test('reviewer phát hiện bản dịch lẫn tiếng Trung (lỗi hay gặp của Qwen)', () => {
  const blocks = [{ i: 0, text: 'Jinwoo! Behind you!', conf: 90 }, { i: 1, text: '진우! 뒤를 봐!', conf: 90 }];
  const translations = new Map([[0, 'Jinwoo!有人在你后面！'], [1, 'Jinwoo! Phía sau cậu!']]);
  const issues = reviewTranslations({ blocks, translations, report: [], glossary: [], targetLang: 'vi' });
  assert.deepEqual(issues.map((x) => [x.i, x.problems[0].type]), [[0, 'wrong_language']]);
  // Dịch sang tiếng Trung thì chữ Hán là hợp lệ
  assert.equal(reviewTranslations({ blocks, translations, report: [], glossary: [], targetLang: 'zh-CN' }).length, 0);
});

test('keptNames: nhận tên riêng được giữ nguyên trong bản dịch', () => {
  assert.deepEqual(keptNames('Where is jinwoo?', 'Jinwoo đâu?'), ['Jinwoo']);
  assert.deepEqual(keptNames('Tch. Another monster.', 'Tch. Lại một con quái vật.'), []);
  assert.deepEqual(keptNames('He went in alone', 'Anh ấy vào một mình'), []);
  assert.deepEqual(keptNames('Sung Jin-Woo is here', 'Sung Jin-Woo ở đây'), ['Sung', 'Jin-Woo']);
});

test('cleanFinal cắt phần câu trả lời bị trôi sang tiếng Trung', () => {
  const raw = 'Đã dịch 4 ảnh.\nTôi đã gặp vấn đề nhỏ như chữ vượt khung气泡，但这些问题已经解决。\n现在我将更新记忆。';
  assert.equal(cleanFinal(raw, 'vi'), 'Đã dịch 4 ảnh.\nTôi đã gặp vấn đề nhỏ như chữ vượt khung.');
  assert.equal(cleanFinal('Xong.\n---\nXong lần nữa', 'vi'), 'Xong.');
  assert.equal(cleanFinal('完成了', 'zh-CN'), '完成了');
});

test('isCleanTerm loại thuật ngữ rác do OCR sai', () => {
  assert.ok(isCleanTerm('Jinwoo'));
  assert.ok(isCleanTerm('Hiệp hội Thợ săn', 5));
  assert.ok(!isCleanTerm('red 6ate'));
  assert.ok(!isCleanTerm('Another s-rank monster.'));
  assert.ok(!isCleanTerm('Tch'));
  assert.ok(!isCleanTerm('he went into the red gate'));
});

test('tool từ chối khi agent nhầm ngôn ngữ đích làm ngôn ngữ OCR', async () => {
  const ctx = {
    targetLang: 'en', targetLangName: 'English', settings: { ocrLangs: ['kor'] },
    memory: emptyMemory('k'), run: { translated: new Set(), noText: new Map() },
    emit() {}, page: async () => { throw new Error('không được gọi tới trang'); },
  };
  await assert.rejects(TOOL_MAP.translate_images.run({ image_ids: [2], ocr_langs: ['eng'] }, ctx), /not the language you translate into/);
});

test('compactHistory giữ cặp tool_call/tool và không lặp vô hạn', () => {
  const h = [];
  for (let k = 0; k < 30; k++) {
    h.push({ role: 'user', content: 'u' + k });
    h.push({ role: 'assistant', content: '', tool_calls: [{ id: 'c' + k, name: 'x', args: {} }] });
    h.push({ role: 'tool', tool_call_id: 'c' + k, name: 'x', content: 'r'.repeat(3000) });
    h.push({ role: 'assistant', content: 'ok' });
  }
  compactHistory(h, 8000);
  assert.ok(h.reduce((s, m) => s + (m.content || '').length, 0) <= 12000);
  assert.notEqual(h[0].role, 'tool');
  for (let i = 0; i < h.length; i++) {
    if (h[i].role === 'tool') assert.ok(h[i - 1].role === 'assistant' || h[i - 1].role === 'tool');
  }
});
