import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNote, applyTerms, seriesKeyFromUrl, loadNote, saveNote } from '../shared/note.js';

test('seriesKeyFromUrl bỏ phần chỉ số chương', () => {
  assert.equal(seriesKeyFromUrl('https://www.site.com/truyen/solo-leveling/chap-45.html'), 'site.com/truyen/solo-leveling');
  assert.equal(seriesKeyFromUrl('https://site.com/solo-leveling-chapter-45/'), 'site.com/solo-leveling');
  assert.equal(seriesKeyFromUrl('https://site.com/manga/one-piece/1100'), 'site.com/manga/one-piece');
  assert.equal(seriesKeyFromUrl('https://site.com/read/abc/chuong-3?page=2'), 'site.com/read/abc');
  // Mã truyện dạng số (Royal Road): mỗi truyện một khoá, các chương cùng truyện chung khoá
  assert.equal(seriesKeyFromUrl('https://www.royalroad.com/fiction/111/truyen-a/chapter/222/mo-dau'), 'royalroad.com/fiction/111/truyen-a');
  assert.equal(seriesKeyFromUrl('https://www.royalroad.com/fiction/333/truyen-b'), 'royalroad.com/fiction/333/truyen-b');
  assert.equal(
    seriesKeyFromUrl('https://site.com/truyen/solo-leveling/chap-45.html'),
    seriesKeyFromUrl('https://site.com/truyen/solo-leveling/chap-46.html'),
  );
});

test('ghi chú dịch: tách tên riêng, xưng hô; thay tên đúng ranh giới từ', () => {
  const n = parseNote('TAPPEI NAGATSUKI -> Quân khi dịch\nxưng ta - ngươi\nhe → hắn\nvăn phong cổ trang');
  assert.deepEqual(n.terms, [{ source: 'TAPPEI NAGATSUKI', target: 'Quân' }]);
  assert.deepEqual(n.rules, [
    'Translate "I", "me", "my" as "ta".',
    'Translate "you", "your" as "ngươi".',
    'Translate "he", "him", "his" as "hắn".',
    'văn phong cổ trang',
  ]);
  const terms = [{ source: 'Al', target: 'An' }, { source: 'ナツキ', target: 'Natsu' }];
  assert.equal(applyTerms('AL met Alice. ナツキさん', terms), 'An met Alice. Natsuさん');
  assert.equal(applyTerms('Tappei Nagatsuki wrote it', n.terms), 'Quân wrote it');
});

test('ghi chú lưu theo bộ truyện, đọc được ghi chú của bản cũ', async () => {
  const data = { agentMemory: { series: { cu: { style: 'xưng ta - ngươi', glossary: [] } } } };
  const area = { get: async (k) => ({ [k]: data[k] }), set: async (o) => Object.assign(data, o) };
  assert.equal(await loadNote('cu', area), 'xưng ta - ngươi');
  assert.equal(await loadNote('moi', area), '');
  await saveNote('moi', 'A -> B', area);
  assert.equal(await loadNote('moi', area), 'A -> B');
  assert.equal(await loadNote('cu', area), 'xưng ta - ngươi');
});
