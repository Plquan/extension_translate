// Kiểm thử vòng lặp agent với một "Ollama giả" trả lời theo kịch bản (không cần GPU / mạng).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgent } from '../agent/orchestrator.js';
import { createMemoryStore } from '../agent/memory.js';
import { createFakePage, memoryArea } from './fake-page.js';

const call = (name, args) => ({ function: { name, arguments: args } });

function mockOllama(script) {
  const seen = { orchestrator: 0, translator: 0, reviewer: 0 };
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    let message;
    if (body.tools) {
      const step = script[seen.orchestrator++];
      if (!step) throw new Error('script hết bước');
      message = step;
    } else if (body.messages[0].content.includes('TRANSLATOR')) {
      seen.translator++;
      const input = JSON.parse(body.messages[1].content);
      const translations = input.blocks.map((b) => ({
        i: b.i,
        // "Hi"-style câu ngắn bị dịch dài dòng để kích hoạt Reviewer
        text: /^arise/i.test(b.ocr_text) ? 'Hãy đứng dậy và chiến đấu vì ta, hỡi những chiến binh bóng tối!' : 'VI: ' + b.ocr_text,
      }));
      message = { content: JSON.stringify({ translations, skip: [], new_terms: [{ source: 'Jinwoo', target: 'Jinwoo', note: 'character' }] }) };
    } else if (body.messages[0].content.includes('REVIEWER')) {
      seen.reviewer++;
      const input = JSON.parse(body.messages[1].content);
      message = { content: JSON.stringify({ fixes: input.blocks_to_fix.map((b) => ({ i: b.i, text: 'Trỗi dậy!' })) }) };
    } else if (body.messages[0].content.includes('TERMINOLOGIST')) {
      seen.terminologist = (seen.terminologist || 0) + 1;
      message = { content: JSON.stringify({ terms: [{ source: 'S-rank', target: 'S-rank', note: 'rank' }] }) };
    } else {
      throw new Error('request lạ');
    }
    return new Response(JSON.stringify({ message: { role: 'assistant', content: '', ...message } }), { status: 200 });
  };
  return seen;
}

test('agent: lập kế hoạch → xem trang → dịch → tự kiểm tra → báo cáo; ghi nhớ thuật ngữ', async () => {
  const seen = mockOllama([
    { tool_calls: [call('update_plan', { steps: [{ step: 'Xem trang', status: 'in_progress' }, { step: 'Dịch ảnh', status: 'pending' }] })] },
    { tool_calls: [call('inspect_page', {})] },
    { tool_calls: [call('fly_to_moon', {})] }, // tool không tồn tại → agent nhận lỗi và tiếp tục
    { tool_calls: [call('translate_images', { image_ids: [2, 3, 4, 5], ocr_langs: ['eng'] })] },
    { content: 'Đã dịch xong.' }, // kế hoạch còn dang dở → bị nhắc tự kiểm tra
    { tool_calls: [call('update_plan', { steps: [{ step: 'Xem trang', status: 'done' }, { step: 'Dịch ảnh', status: 'done' }] })] },
    { content: 'Đã dịch 3 ảnh có chữ, ảnh 5 không có chữ. Đã ghi nhớ tên Jinwoo.' },
  ]);
  const fake = createFakePage('en');
  const area = memoryArea();
  const store = createMemoryStore(area);
  const events = [];
  const agent = createAgent({
    llmConfig: { provider: 'ollama', model: 'fake' },
    emit: (e) => events.push(e),
    env: {
      page: fake.page,
      mt: async (texts) => texts.map((t) => 'nháp: ' + t),
      memoryStore: store,
      getSettings: async () => ({ targetLang: 'vi', ocrLangs: ['eng'] }),
      langName: () => 'Vietnamese',
    },
  });

  const final = await agent.send('Dịch toàn bộ chương này');
  assert.match(final, /Đã dịch 3 ảnh/);

  // Tool không tồn tại được báo lỗi, vòng lặp không gãy
  const bad = events.find((e) => e.type === 'tool_end' && e.name === 'fly_to_moon');
  assert.equal(bad.ok, false);

  // Ảnh có chữ được vẽ, ảnh không chữ thì không
  assert.deepEqual([...fake.state.translated.keys()].sort(), [2, 3, 4]);
  const tr = events.find((e) => e.type === 'tool_end' && e.name === 'translate_images').result;
  assert.equal(tr.summary.done, 3);
  assert.equal(tr.summary.no_text, 1);

  // Reviewer phát hiện câu quá dài ở ảnh 4 và sửa ngắn lại
  assert.equal(seen.reviewer, 1);
  const r4 = tr.results.find((r) => r.id === 4);
  assert.equal(r4.reviewer.fixed, 1);
  assert.deepEqual(fake.state.translated.get(4), ['Trỗi dậy!']);

  // Tự kiểm tra kế hoạch trước khi kết thúc
  assert.ok(events.some((e) => e.type === 'reflect'));

  // Bộ nhớ dài hạn: thuật ngữ tự học + ngôn ngữ OCR đúng
  const mem = await store.load('comics.example.com/series/shadow-hunter');
  assert.deepEqual(mem.ocrLangs, ['eng']);
  assert.equal(mem.glossary[0].source, 'Jinwoo');
  assert.equal(mem.glossary[0].auto, true);
  assert.equal(mem.history.length, 1);
  // Terminologist chạy sau lô ảnh, thuật ngữ được kiểm chứng rồi mới lưu
  assert.equal(seen.terminologist, 1);
  assert.ok(mem.glossary.some((g) => g.source === 'S-rank'));
});

test('agent: Translator trả JSON hỏng → dùng bản dịch máy làm dự phòng', async () => {
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.tools) {
      const hasResult = body.messages.some((m) => m.role === 'tool');
      const message = hasResult
        ? { content: 'Xong' }
        : { content: '', tool_calls: [call('translate_images', { image_ids: [2] })] };
      return new Response(JSON.stringify({ message }), { status: 200 });
    }
    return new Response(JSON.stringify({ message: { content: 'xin lỗi, tôi không làm được' } }), { status: 200 });
  };
  const fake = createFakePage('en');
  const events = [];
  const agent = createAgent({
    llmConfig: { provider: 'ollama', model: 'fake' },
    emit: (e) => events.push(e),
    env: {
      page: fake.page,
      mt: async (texts) => texts.map((t) => 'nháp: ' + t),
      memoryStore: createMemoryStore(memoryArea()),
      getSettings: async () => ({ targetLang: 'vi', ocrLangs: ['eng'] }),
      langName: () => 'Vietnamese',
    },
  });
  await agent.send('dịch ảnh 2');
  const r = events.find((e) => e.type === 'tool_end' && e.name === 'translate_images').result.results[0];
  assert.equal(r.status, 'done');
  assert.match(r.fallback, /dùng bản dịch máy/);
  assert.equal(fake.state.translated.get(2)[0], 'nháp: Where is jinwoo?');
});

test('agent: dừng giữa chừng bằng AbortController', async () => {
  globalThis.fetch = async (_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const fake = createFakePage('en');
  const agent = createAgent({
    llmConfig: { provider: 'ollama', model: 'fake' },
    env: {
      page: fake.page, mt: async (t) => t, memoryStore: createMemoryStore(memoryArea()),
      getSettings: async () => ({ targetLang: 'vi', ocrLangs: ['eng'] }), langName: () => 'Vietnamese',
    },
  });
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 50);
  await assert.rejects(agent.send('dịch', { signal: ctl.signal }), (e) => e.name === 'AbortError');
});

test('agent: nhớ ngôn ngữ OCR theo trang web, dùng luôn không dò lại; OCR kém thì tự kiểm tra lại và đổi ngôn ngữ', async () => {
  // Trang web đã từng dịch truyện tiếng Anh → nhớ "eng". Lần này là một bộ manhwa tiếng Hàn trên cùng web.
  const area = memoryArea();
  const store = createMemoryStore(area);
  await store.setSiteOcr('raw.example.kr', ['eng']);
  mockOllama([
    { tool_calls: [call('inspect_page', {})] },
    { tool_calls: [call('translate_images', { image_ids: [1, 2, 3, 4] })] }, // không truyền ocr_langs → dùng ngôn ngữ đã nhớ
    { content: 'Đã dịch 3 ảnh.' },
  ]);
  const fake = createFakePage('ko');
  const events = [];
  const agent = createAgent({
    llmConfig: { provider: 'ollama', model: 'fake' },
    emit: (e) => events.push(e),
    env: {
      page: fake.page, mt: async (texts) => texts.map((t) => 'nháp: ' + t), memoryStore: store,
      getSettings: async () => ({ targetLang: 'vi', ocrLangs: ['eng'] }), langName: () => 'Vietnamese',
    },
  });
  await agent.send('Dịch chương này');

  const insp = events.find((e) => e.type === 'tool_end' && e.name === 'inspect_page').result;
  assert.deepEqual(insp.suggested_next.ocr_langs, ['eng']);
  assert.equal(insp.suggested_next.probe_with_ocr_image, undefined); // không yêu cầu dò lại
  assert.match(insp.suggested_next.why, /verified earlier on this website/);

  const tr = events.find((e) => e.type === 'tool_end' && e.name === 'translate_images').result;
  assert.equal(tr.ocr_recheck.previous, 'eng');
  assert.equal(tr.ocr_recheck.switched_to, 'kor');
  assert.equal(tr.summary.done, 3);
  assert.deepEqual([...fake.state.translated.keys()].sort(), [2, 3, 4]);
  // Chỉ thử lại trên 1 ảnh, không thử lại cả lô với mọi ngôn ngữ
  const probes = fake.state.ocrCalls.filter((c) => c.langs !== 'eng' && c.langs !== 'kor');
  assert.equal(probes.length, 0); // thứ tự thử: eng (bỏ, đang dùng) → kor (tốt) → dừng
  assert.ok(events.some((e) => e.type === 'reflect' && /tự thử ngôn ngữ khác/.test(e.text)));

  // Ngôn ngữ đúng được ghi nhớ cho cả bộ truyện và trang web
  assert.deepEqual((await store.getSiteOcr('raw.example.kr')).langs, ['kor']);
  assert.deepEqual((await store.load('raw.example.kr/manhwa/na-honjaman')).ocrLangs, ['kor']);
});
