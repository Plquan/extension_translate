// Trang truyện giả lập cho test / mô phỏng agent ngoài trình duyệt.
// Mỗi ảnh có chữ theo một ngôn ngữ OCR; OCR sai ngôn ngữ → rỗng hoặc ra ký tự rác (giống OCR thật).

export const SCENARIOS = {
  en: {
    url: 'https://comics.example.com/series/shadow-hunter/chapter-12',
    title: 'Shadow Hunter - Chapter 12 - Read Online',
    lang: 'en',
    images: [
      { id: 1, texts: null, note: 'banner/cover, no text' },
      { id: 2, texts: { eng: ['WHERE IS JINWOO?', 'He went into the red gate alone...'] } },
      { id: 3, texts: { eng: ['Jinwoo! Behind you!', 'Tch. Another S-rank monster.'] } },
      { id: 4, texts: { eng: ['ARISE.'] } },
      { id: 5, texts: null, note: 'full-page artwork' },
      { id: 6, texts: { eng: ['The Hunters Association will never accept this.', 'I do not need their approval.'] } },
    ],
  },
  ko: {
    url: 'https://raw.example.kr/manhwa/na-honjaman/chap-12',
    title: '나 혼자만 레벨업 12화 RAW',
    lang: 'ko',
    images: [
      { id: 1, texts: null },
      { id: 2, texts: { kor: ['진우는 어디 있어?', '혼자서 붉은 게이트로 들어갔어...'] }, garbage: true },
      { id: 3, texts: { kor: ['진우! 뒤를 봐!', '또 S급 몬스터인가.'] }, garbage: true },
      { id: 4, texts: { kor: ['일어나라.'] }, garbage: true },
    ],
  },
};

export function createFakePage(scenario) {
  const sc = typeof scenario === 'string' ? SCENARIOS[scenario] : scenario;
  const state = { translated: new Map(), renders: [], ocrCalls: [], lastOcr: new Map() };
  const find = (id) => {
    const im = sc.images.find((x) => x.id === Number(id));
    if (!im) throw new Error(`Không tìm thấy ảnh #${id}`);
    return im;
  };

  async function page(msg) {
    switch (msg.type) {
      case 'agent:pageInfo':
        return { ok: true, url: sc.url, title: sc.title, lang: sc.lang, heading: '' };
      case 'agent:listImages':
        return {
          ok: true,
          images: sc.images.map((im, k) => ({ id: im.id, w: 800, h: 1200, top: k * 1200, visible: k < 1, translated: state.translated.has(im.id) })),
          pending: 0,
        };
      case 'agent:loadMore':
        return { ok: true, images_before: sc.images.length, images_now: sc.images.length, images_still_loading: 0 };
      case 'agent:ocr': {
        const im = find(msg.id);
        const langs = msg.langs || ['eng'];
        state.ocrCalls.push({ id: im.id, langs: langs.join('+') });
        const lang = im.texts && langs.find((l) => im.texts[l]);
        let blocks;
        if (lang) blocks = im.texts[lang].map((text, i) => ({ i, text, conf: 86 + (i % 3), bubble: true }));
        else if (im.garbage) blocks = [{ i: 0, text: '~|ㅁ =r ;', conf: 41, bubble: false }];
        else blocks = [];
        state.lastOcr.set(im.id, blocks);
        return { ok: true, width: 800, height: 1200, blocks };
      }
      case 'agent:render': {
        const im = find(msg.id);
        const blocks = state.lastOcr.get(im.id) || [];
        const report = [];
        (msg.translations || []).forEach((t, i) => {
          if (!t || !blocks[i]) return;
          // Ước lượng bề rộng: chữ CJK rộng gấp ~2 chữ Latin
          const orig = [...blocks[i].text].reduce((n, c) => n + (/[぀-ヿ㐀-鿿가-힯]/.test(c) ? 2 : 1), 0);
          report.push({ i, size: 18, scale: t.length > orig * 1.8 + 6 ? 0.45 : 0.92, overflow: t.length > orig * 2.2 + 8 });
        });
        state.translated.set(im.id, msg.translations);
        state.renders.push({ id: im.id, translations: msg.translations, report });
        return { ok: true, report };
      }
      case 'agent:status':
        return { ok: true };
      case 'agent:clear': {
        const ids = msg.ids && msg.ids.length ? msg.ids : [...state.translated.keys()];
        ids.forEach((id) => state.translated.delete(Number(id)));
        return { ok: true, cleared: ids.length };
      }
      default:
        throw new Error('unknown ' + msg.type);
    }
  }
  return { page, state, scenario: sc };
}

export function memoryArea() {
  const data = {};
  return { data, get: async (k) => ({ [k]: data[k] }), set: async (o) => Object.assign(data, o) };
}
