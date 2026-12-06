// Ngôn ngữ dịch (mã Google Translate)
export const TRANSLATE_LANGS = [
  ['vi', 'Tiếng Việt'],
  ['en', 'Tiếng Anh'],
  ['zh-CN', 'Tiếng Trung (Giản thể)'],
  ['zh-TW', 'Tiếng Trung (Phồn thể)'],
  ['ja', 'Tiếng Nhật'],
  ['ko', 'Tiếng Hàn'],
  ['fr', 'Tiếng Pháp'],
  ['de', 'Tiếng Đức'],
  ['es', 'Tiếng Tây Ban Nha'],
  ['pt', 'Tiếng Bồ Đào Nha'],
  ['it', 'Tiếng Ý'],
  ['ru', 'Tiếng Nga'],
  ['th', 'Tiếng Thái'],
  ['id', 'Tiếng Indonesia'],
  ['ms', 'Tiếng Mã Lai'],
  ['lo', 'Tiếng Lào'],
  ['km', 'Tiếng Khmer'],
  ['hi', 'Tiếng Hindi'],
  ['ar', 'Tiếng Ả Rập'],
  ['tr', 'Tiếng Thổ Nhĩ Kỳ'],
  ['nl', 'Tiếng Hà Lan'],
  ['pl', 'Tiếng Ba Lan'],
  ['uk', 'Tiếng Ukraina'],
];

// Ngôn ngữ OCR (mã Tesseract). Dữ liệu ~1–15MB/ngôn ngữ, tải 1 lần rồi lưu cache.
export const OCR_LANGS = [
  ['eng', 'Tiếng Anh'],
  ['vie', 'Tiếng Việt'],
  ['jpn', 'Tiếng Nhật (ngang)'],
  ['jpn_vert', 'Tiếng Nhật (dọc – manga)'],
  ['chi_sim', 'Tiếng Trung Giản thể'],
  ['chi_tra', 'Tiếng Trung Phồn thể'],
  ['kor', 'Tiếng Hàn'],
  ['fra', 'Tiếng Pháp'],
  ['deu', 'Tiếng Đức'],
  ['spa', 'Tiếng Tây Ban Nha'],
  ['por', 'Tiếng Bồ Đào Nha'],
  ['ita', 'Tiếng Ý'],
  ['rus', 'Tiếng Nga'],
  ['tha', 'Tiếng Thái'],
  ['ind', 'Tiếng Indonesia'],
];

export const DEFAULT_SETTINGS = {
  targetLang: 'vi',
  ocrLangs: ['eng'],
  selectionMode: 'icon', // 'icon' | 'instant' | 'off'
  engine: 'google', // 'google' | 'ollama'
  ollamaModel: 'translategemma:4b',
  ollamaUrl: 'http://127.0.0.1:11434',
};

export async function getSettings() {
  const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  if (!Array.isArray(s.ocrLangs) || s.ocrLangs.length === 0) s.ocrLangs = ['eng'];
  return s;
}
