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

// Tên tiếng Anh (dùng trong prompt cho mô hình AI)
export const LANG_EN = {
  en: 'English', vi: 'Vietnamese', ja: 'Japanese', 'zh-CN': 'Chinese (Simplified)', 'zh-TW': 'Chinese (Traditional)',
  ko: 'Korean', fr: 'French', de: 'German', es: 'Spanish', pt: 'Portuguese', it: 'Italian', ru: 'Russian',
  th: 'Thai', id: 'Indonesian', ms: 'Malay', lo: 'Lao', km: 'Khmer', hi: 'Hindi', ar: 'Arabic', tr: 'Turkish',
  nl: 'Dutch', pl: 'Polish', uk: 'Ukrainian',
};

// Ngôn ngữ chữ trong ảnh (OCR bằng PaddleOCR). Mô hình ~8–85MB/nhóm, tải 1 lần rồi lưu cache.
// Chưa có tiếng Việt: mô hình không có chữ Việt có dấu thanh.
export const OCR_LANGS = [
  ['eng', 'Tiếng Anh'],
  ['jpn', 'Tiếng Nhật'],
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
  fontSize: 0, // cỡ chữ vẽ trên ảnh (px trên màn hình), 0 = tự động
};

export async function getSettings() {
  const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  // Bỏ mã không còn hỗ trợ (vd 'vie' đã lưu từ bản cũ)
  // 'jpn_vert' (Nhật dọc) đã gộp vào 'jpn' — cùng một mô hình
  if (Array.isArray(s.ocrLangs)) s.ocrLangs = s.ocrLangs.map((c) => (c === 'jpn_vert' ? 'jpn' : c)).filter((c) => OCR_LANGS.some(([k]) => k === c));
  if (!Array.isArray(s.ocrLangs) || s.ocrLangs.length === 0) s.ocrLangs = ['eng'];
  return s;
}
