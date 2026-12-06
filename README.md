# Dịch Ảnh & Văn Bản — Chrome/Edge extension

Dịch chữ trong ảnh (vẽ bản dịch đè lên ảnh), dịch cả trang truyện tranh, và dịch văn bản bôi đen.
Hoàn toàn miễn phí, không cần API key. OCR chạy ngay trên máy.

## Cài đặt

1. Mở `chrome://extensions` (Edge: `edge://extensions`).
2. Bật **Chế độ dành cho nhà phát triển** (Developer mode).
3. Bấm **Tải tiện ích đã giải nén** (Load unpacked) → chọn thư mục này.
4. Ghim icon extension lên thanh công cụ.

Sau khi sửa code: bấm nút ⟳ (Reload) của extension trong `chrome://extensions` rồi tải lại trang web.

## Sử dụng

| Việc | Cách làm |
|---|---|
| **Đọc truyện tranh** | Bấm icon extension → **Dịch tất cả ảnh trên trang này**, hoặc `Alt+Shift+M`, hoặc chuột phải → *Dịch tất cả ảnh trên trang*. Ảnh tải thêm khi cuộn cũng tự được dịch. |
| Tự động dịch 1 web truyện | Trong popup tích **Tự động dịch khi mở …** (nhớ theo tên miền) |
| Dịch 1 ảnh | Chuột phải vào ảnh → **Dịch đè lên ảnh này** |
| So sánh / tải về | Trên ảnh đã dịch: **Gốc** (bật/tắt ảnh gốc), **⤓** (tải PNG), **✕** (bỏ) |
| Dịch chữ bôi đen | Bôi đen → nút **Dịch**, hoặc `Alt+Shift+T`, hoặc chuột phải → *Dịch: "…"* |
| Dịch nhanh | Popup → gõ/dán văn bản → `Ctrl+Enter` |

**Quan trọng:** trong popup chọn đúng **ngôn ngữ chữ trong ảnh (OCR)** (mặc định: Tiếng Anh).
Lần đầu dùng mỗi ngôn ngữ, extension tải dữ liệu nhận dạng (vài MB) từ CDN jsDelivr rồi lưu lại.

Đổi phím tắt: `chrome://extensions/shortcuts`.

## Dịch bằng AI trên máy (Ollama) — không cần mạng

1. Cài [Ollama](https://ollama.com) và mở ứng dụng (biểu tượng ở khay hệ thống).
2. Tải mô hình: `ollama pull translategemma:4b` (~3.3 GB, chạy tốt trên GPU 8 GB như RTX 3060 Ti).
3. Popup → **Bộ dịch** → chọn **AI trên máy (Ollama)** → bấm **Kiểm tra**.

- Không cần đặt `OLLAMA_ORIGINS`: extension tự gỡ header `Origin` khỏi các request nó gửi tới Ollama trên máy.
- Ollama tắt / lỗi → extension tự chuyển sang Google và hiện thông báo.
- Mô hình được giữ trong VRAM 30 phút sau lần dịch cuối cho nhanh (~3–4 GB VRAM). Muốn giải phóng ngay: `ollama stop translategemma:4b`.
- Có thể đổi sang mô hình khác trong ô **Mô hình** (ví dụ bản 12B nếu GPU lớn hơn). Prompt được viết theo định dạng của TranslateGemma.
- AI cần biết ngôn ngữ nguồn: extension đoán theo chữ viết (kana → Nhật, Hangul → Hàn, Hán tự → Nhật/Trung theo ngôn ngữ OCR đã chọn, chữ Latin → Anh hoặc ngôn ngữ OCR đã chọn).

## Cách hoạt động

```
Ảnh → background tải ảnh (kèm Referer của trang để qua chống hotlink)
    → offscreen document chạy Tesseract.js:
        • ảnh dài (webtoon) → cắt thành nhiều đoạn chồng lấn
        • tìm bong bóng thoại (vùng trắng khép kín có chữ) → cắt riêng, chỉ giữ nét chữ → OCR
        • OCR phần còn lại (truyện tranh: thêm ảnh nhị phân + chế độ "chữ rải rác", lọc chặt)
        • gộp kết quả ở cấp dòng, bỏ trùng, gom thành cụm
    → Google Translate (endpoint miễn phí, dự phòng MyMemory); chữ IN HOA → chữ thường trước khi dịch
    → content script vẽ lại: xoá chữ gốc bằng màu nền, viết bản dịch gọn trong bong bóng / vùng chữ,
      phủ đúng lên ảnh và bám theo khi cuộn trang
```

| File | Vai trò |
|---|---|
| `manifest.json` | Khai báo extension (Manifest V3) |
| `background.js` | Menu chuột phải, phím tắt, tải ảnh (+Referer qua declarativeNetRequest), gọi API dịch |
| `offscreen/` | OCR: tìm bong bóng thoại, cắt ảnh dài, chạy Tesseract.js |
| `content/content.js` | Vẽ bản dịch đè lên ảnh, chế độ dịch cả trang, bong bóng dịch văn bản |
| `popup/` | Nút dịch cả trang, ô dịch nhanh, cài đặt |
| `lib/` | Tesseract.js v7 (Apache-2.0), đóng gói sẵn để chạy offline |

## Giới hạn

- Endpoint Google Translate miễn phí không chính thức: dùng cá nhân thoải mái, nhưng gọi quá dày có thể bị chặn tạm thời → tự chuyển sang MyMemory (~5.000 từ/ngày).
- Truyện tranh: chữ in trong bong bóng thoại trắng đọc tốt nhất. Chữ viết tay, hiệu ứng âm thanh (SFX), chữ cách điệu và chữ nằm trên nền tranh nhiều nét thường bị bỏ sót hoặc đọc sai một phần.
- Tốc độ: ~1–3 giây/trang truyện; webtoon dài xử lý theo từng đoạn.
- Manga chữ dọc: chọn **Tiếng Nhật (dọc)**; bản dịch được vẽ ngang.
- Ảnh là `background-image` CSS hoặc vẽ trong `<canvas>` (một số web chống tải ảnh) thì chưa dịch được.
