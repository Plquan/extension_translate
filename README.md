# Dịch Ảnh & Văn Bản (Chrome/Edge extension)

**Dịch truyện ngay trên trang web:** dịch 1 ảnh, dịch cả trang truyện tranh, dịch văn bản cả trang (truyện chữ, bài viết), dịch văn bản bôi đen. Dùng Google Translate hoặc mô hình AI chạy trên máy (Ollama).

## Cài đặt

### 1. Extension

1. Mở `chrome://extensions` (Edge: `edge://extensions`).
2. Bật **Chế độ dành cho nhà phát triển** (Developer mode).
3. Bấm **Tải tiện ích đã giải nén** (Load unpacked) → chọn thư mục này.
4. Ghim icon extension lên thanh công cụ.

Sau khi sửa code: bấm nút ⟳ (Reload) của extension trong `chrome://extensions` rồi tải lại trang web.

## Ghi chú cho từng truyện

Popup → ô **Ghi chú cho truyện này**. Tự lưu, mỗi bộ truyện một ghi chú, các chương dùng chung. Mỗi dòng một ý:

| Ghi | Tác dụng | Bộ dịch |
|---|---|---|
| `Jinwoo -> Tần Vũ` | Đổi tên riêng (thay thẳng vào chữ gốc, không phân biệt hoa thường) | Google và Ollama |
| `xưng ta - ngươi` | Người nói xưng "ta", gọi người nghe là "ngươi" | Ollama |
| `he -> hắn` | Chỉ định cách dịch một đại từ (I, you, he, she, we, they) | Ollama |
| Câu khác | Gửi nguyên cho mô hình, mô hình nhỏ có thể bỏ qua | Ollama |

## Kiểm thử

Cần Node.js 20 trở lên. Extension không cần build; `package.json` chỉ dùng để chạy test.

```bash
npm test
```

## Cách dùng

| Việc | Cách làm |
|---|---|
| **Đọc truyện tranh** | Bấm icon extension → chọn ô **Dịch ảnh** rồi bấm **Dịch trang**, hoặc bảng dịch ở mép màn hình, hoặc `Alt+Shift+M`. Ảnh tải thêm khi cuộn cũng tự được dịch. |
| **Đọc truyện chữ / bài viết** | Bấm icon extension → chọn ô **Dịch văn bản** rồi bấm **Dịch trang**, hoặc bảng dịch ở mép màn hình, hoặc `Alt+Shift+W`. Chữ được thay ngay trên trang (giữ font, bố cục), dịch toàn bộ trang ngay, phần đang xem được ưu tiên trước; nút **Gốc** để so sánh, **Dừng** để trả lại chữ gốc. Định dạng xen giữa câu (link, chữ đậm một phần) bị gộp vào câu dịch. |
| Bảng dịch trên trang | Nút mũi tên ở mép phải màn hình (kéo lên/xuống hoặc sang mép trái được). Bấm mũi tên để mở/đóng bảng: bật/tắt dịch ảnh & văn bản, **Từ** (ngôn ngữ trong ảnh), **Sang**, **Hiển thị** bản dịch/bản gốc, **Cỡ chữ** trên ảnh. Bảng không tự đóng khi bấm ra ngoài; đổi ngôn ngữ khi đang dịch thì tự dịch lại, đổi cỡ chữ thì vẽ lại các ảnh đã dịch. |
| Dịch 1 ảnh | Chuột phải vào ảnh → **Dịch ảnh này** |
| So sánh / tải về | Trên ảnh đã dịch: **Gốc** (bật/tắt ảnh gốc), **⤓** (tải PNG), **✕** (bỏ) |
| Dịch chữ bôi đen | Bôi đen → nút **Dịch**, hoặc `Alt+Shift+T`, hoặc chuột phải → *Dịch: "…"* |
| Dịch nhanh | Popup → dán văn bản vào ô dưới cùng → `Ctrl+Enter` |

**Quan trọng:** trong popup → ⚙ Cài đặt, chọn đúng **ngôn ngữ chữ trong ảnh (OCR)** (mặc định: Tiếng Anh).
Lần đầu dùng mỗi ngôn ngữ, extension tải dữ liệu nhận dạng (vài MB) từ CDN jsDelivr rồi lưu lại.

Đổi phím tắt: `chrome://extensions/shortcuts`.

## Bộ dịch nhanh bằng AI trên máy (TranslateGemma qua Ollama)

1. Cài [Ollama](https://ollama.com) và mở ứng dụng (biểu tượng ở khay hệ thống).
2. Tải mô hình: `ollama pull translategemma:4b` (~3.3 GB, chạy tốt trên GPU 8 GB như RTX 3060 Ti).
3. Popup → **Bộ dịch** → chọn **AI trên máy (Ollama)** → bấm **Kiểm tra**.

- Không cần đặt `OLLAMA_ORIGINS`: extension tự gỡ header `Origin` khỏi các request nó gửi tới Ollama trên máy.
- Ollama tắt / lỗi → extension tự chuyển sang Google và hiện thông báo.
- Mô hình được giữ trong VRAM 30 phút sau lần dịch cuối cho nhanh (~3–4 GB VRAM). Muốn giải phóng ngay: `ollama stop translategemma:4b`.
- Có thể đổi sang mô hình khác trong ô **Mô hình** (ví dụ bản 12B nếu GPU lớn hơn). Tên chứa `translategemma` dùng prompt riêng của TranslateGemma; mọi mô hình khác (vd. `qwen2.5:7b`, bản Instruct) dùng system prompt dịch chung.
- AI cần biết ngôn ngữ nguồn: extension đoán theo chữ viết (kana → Nhật, Hangul → Hàn, Hán tự → Nhật/Trung theo ngôn ngữ OCR đã chọn, chữ Latin → Anh hoặc ngôn ngữ OCR đã chọn).

## Cách hoạt động của pipeline OCR → dịch → vẽ

```
Ảnh → background tải ảnh (kèm Referer của trang để qua chống hotlink)
    → offscreen document:
        • ảnh dài (webtoon) → cắt thành nhiều đoạn chồng lấn
        • mô hình RT-DETR (onnxruntime-web, thư mục models/) khoanh từng bong bóng thoại + vùng chữ
          → trong từng vùng chữ: PaddleOCR (PP-OCRv5) tìm từng dòng rồi đọc — đọc tốt font truyện tranh;
            dùng cho chữ Anh/Latin, Hàn, Trung/Nhật, Nga, Thái
          → chưa đọc được ảnh tiếng Việt (mô hình không có chữ Việt có dấu thanh): báo lỗi, không dịch
        • không nạp được mô hình / tải mô hình đọc lỗi (lần đầu cần mạng): báo lỗi rõ ràng, không có bộ đọc dự phòng
    → Google Translate (endpoint miễn phí, dự phòng MyMemory); chữ IN HOA → chữ thường trước khi dịch
    → content script vẽ lại:
        • chữ trong bong bóng: tô màu nền, chỉ trong lòng bong bóng (không lem ra tranh ở 4 góc khung)
        • chữ ngoài bong bóng trên nền tranh: offscreen chạy mô hình inpainting MI-GAN vẽ lại phần tranh
          bị chữ che, bản dịch viết có viền tương phản; nền phẳng thì tô màu nền như cũ
        • viết bản dịch gọn trong bong bóng / vùng chữ, phủ đúng lên ảnh và bám theo khi cuộn trang
```

| File | Vai trò |
|---|---|
| `tests/` | Unit test cho phần ghi chú |
| `manifest.json` | Khai báo extension (Manifest V3) |
| `shared/note.js` | Đọc, lưu và áp dụng ghi chú theo bộ truyện |
| `background.js` | Menu chuột phải, phím tắt, tải ảnh (+Referer qua declarativeNetRequest), gọi API dịch |
| `offscreen/` | OCR: `detector.js` (mô hình tìm bong bóng / vùng chữ), `paddle.js` (đọc chữ bằng PaddleOCR), cắt ảnh dài, cắt ảnh dài, gom kết quả; `render-worker.js` (vẽ bản dịch trong Web Worker); `inpaint.js` (xoá chữ ngoài bong bóng bằng MI-GAN) |
| `models/` | RT-DETR-v2 phát hiện bong bóng và chữ (Apache-2.0, ~11 MB) + MI-GAN xoá chữ trên nền tranh (MIT, ~28 MB), xem `models/README.md` |
| `content/content.js` | Vẽ bản dịch đè lên ảnh, chế độ dịch cả trang, bong bóng dịch văn bản |
| `popup/` | Cửa sổ nổi (mở bằng icon extension, kéo đi đâu cũng được, bấm ra ngoài không tắt): bật/tắt dịch trang đang xem, ô dịch nhanh; cài đặt sau nút ⚙ |
| `lib/` | onnxruntime-web (MIT), đóng gói sẵn để chạy offline |

## Giới hạn

- Endpoint Google Translate miễn phí không chính thức: dùng cá nhân thoải mái, nhưng gọi quá dày có thể bị chặn tạm thời → tự chuyển sang MyMemory (~5.000 từ/ngày).
- Truyện tranh: chữ in trong bong bóng thoại đọc tốt nhất. Chữ viết tay, hiệu ứng âm thanh (SFX) và chữ cách điệu thường bị đọc sai một phần.
- Tốc độ: ~1–3 giây/trang truyện; webtoon dài xử lý theo từng đoạn.
- Manga chữ dọc: chọn **Tiếng Nhật (dọc)**; bản dịch được vẽ ngang.
- Ảnh là `background-image` CSS hoặc vẽ trong `<canvas>` (một số web chống tải ảnh) thì chưa dịch được.
