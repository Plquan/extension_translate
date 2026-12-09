# Comic Translator Agent — Dịch Ảnh & Văn Bản (Chrome/Edge extension)

**AI Agent dịch truyện tranh ngay trên trang web.** Bạn giao việc bằng lời ("Dịch chương này"), agent tự làm các bước:

- lập kế hoạch;
- dò ngôn ngữ của truyện;
- OCR, dịch theo ngữ cảnh mạch truyện, rồi vẽ bản dịch vào bong bóng thoại;
- tự kiểm tra lỗi (tràn bong bóng, sai thuật ngữ, sai ngôn ngữ) và sửa;
- **ghi nhớ tên nhân vật và văn phong theo từng bộ truyện**, dùng lại cho các chương sau.

Extension vẫn giữ các tính năng dịch nhanh không cần AI: dịch 1 ảnh, dịch cả trang truyện tranh, dịch văn bản cả trang (truyện chữ, bài viết), dịch văn bản bôi đen.

📄 Tài liệu ý tưởng, kiến trúc, luồng agent và kịch bản demo: **[docs/AGENT.md](docs/AGENT.md)**

```
Người dùng ──"Dịch chương này"──▶ Orchestrator (ReAct + tool-calling)
                                   │ update_plan · inspect_page · ocr_image · translate_images · update_memory …
                                   ▼
            OCR (PaddleOCR) ─▶ Translator agent ─▶ vẽ lên ảnh ─▶ Reviewer agent ─▶ Terminologist agent
                                   │                                                   │
                                   └────────────── Bộ nhớ bộ truyện (glossary, văn phong, ngôn ngữ OCR) ◀┘
```

## Cài đặt

### 1. Extension

1. Mở `chrome://extensions` (Edge: `edge://extensions`).
2. Bật **Chế độ dành cho nhà phát triển** (Developer mode).
3. Bấm **Tải tiện ích đã giải nén** (Load unpacked) → chọn thư mục này.
4. Ghim icon extension lên thanh công cụ.

Sau khi sửa code: bấm nút ⟳ (Reload) của extension trong `chrome://extensions` rồi tải lại trang web.

### 2. Mô hình AI cho agent (chọn 1 trong 2)

**a) Chạy trên máy với Ollama (mặc định, miễn phí, không gửi dữ liệu ra ngoài)**

1. Cài [Ollama](https://ollama.com) và mở ứng dụng.
2. Tải mô hình có hỗ trợ tool-calling: `ollama pull qwen2.5:7b` (~4.7 GB, chạy tốt trên GPU 8 GB như RTX 3060 Ti).
3. Mở agent → ⚙ → **Kiểm tra kết nối**.

**b) Dùng API tương thích OpenAI (Gemini, Groq, OpenRouter…)**

Mở agent → ⚙ → Nhà cung cấp: *Tương thích OpenAI*. Ví dụ với Gemini:

- Địa chỉ API: `https://generativelanguage.googleapis.com/v1beta/openai`
- Mô hình: `gemini-2.5-flash`
- Nhập API key (chỉ lưu trên máy).

## Dùng AI Agent

1. Mở một chương truyện (manga / manhwa / webtoon), rồi mở agent bằng `Alt+Shift+A`, hoặc popup → **AI Agent dịch truyện**.
2. Gõ yêu cầu, ví dụ:
   - *Dịch toàn bộ chương này*
   - *Dịch thử 3 ảnh đầu*
   - *Nhân vật chính xưng "tao", gọi đối thủ là "mày". Dịch lại ảnh 4*
   - *Bộ truyện này bạn đã nhớ những gì?*
3. Theo dõi trong Side Panel: checklist kế hoạch, từng tool agent gọi, tiến độ từng ảnh, các lần agent tự kiểm tra (🔁) và báo cáo cuối.
4. Nút 🧠 dùng để xem/sửa bộ nhớ của bộ truyện (thuật ngữ, văn phong, ngôn ngữ OCR đã học). Nút **Dừng** dùng để huỷ giữa chừng.
5. Ngôn ngữ OCR được nhớ theo bộ truyện và theo trang web: lần sau agent dịch luôn, không dò lại. Nếu OCR ra kết quả kém (truyện mới khác ngôn ngữ), agent tự thử ngôn ngữ khác và dịch lại.

## Kiểm thử

Cần Node.js 20 trở lên. Extension không cần build; `package.json` chỉ dùng để chạy test.

```bash
npm test          # 17 test: unit + vòng lặp agent với LLM giả lập
npm run sim       # chạy agent với Ollama thật trên trang truyện giả lập (tiếng Anh)
npm run sim:ko    # truyện tiếng Hàn, cài đặt OCR sai (eng) → agent phải tự dò ra tiếng Hàn
```

## Dịch nhanh (không cần AI)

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
| `agent/orchestrator.js` | **Agent điều phối**: vòng lặp ReAct, tự kiểm tra, rút gọn context |
| `agent/tools.js` | 8 tool agent được gọi (JSON Schema) |
| `agent/pipeline.js` | Sub-agent **Translator**, **Reviewer**, **Terminologist** |
| `agent/memory.js` | Bộ nhớ dài hạn theo bộ truyện |
| `agent/llm.js` | Kết nối LLM có tool-calling (Ollama / API tương thích OpenAI) |
| `agent/sidepanel.*` | Giao diện chat với agent |
| `tests/` | Unit test, test vòng lặp agent, mô phỏng với LLM thật |
| `manifest.json` | Khai báo extension (Manifest V3) |
| `background.js` | Menu chuột phải, phím tắt, tải ảnh (+Referer qua declarativeNetRequest), gọi API dịch |
| `offscreen/` | OCR: `detector.js` (mô hình tìm bong bóng / vùng chữ), `paddle.js` (đọc chữ bằng PaddleOCR), cắt ảnh dài, cắt ảnh dài, gom kết quả; `render-worker.js` (vẽ bản dịch trong Web Worker); `inpaint.js` (xoá chữ ngoài bong bóng bằng MI-GAN) |
| `models/` | RT-DETR-v2 phát hiện bong bóng và chữ (Apache-2.0, ~11 MB) + MI-GAN xoá chữ trên nền tranh (MIT, ~28 MB), xem `models/README.md` |
| `content/content.js` | Vẽ bản dịch đè lên ảnh, chế độ dịch cả trang, bong bóng dịch văn bản, API `agent:*` cho agent |
| `popup/` | Cửa sổ nổi (mở bằng icon extension, kéo đi đâu cũng được, bấm ra ngoài không tắt): bật/tắt dịch trang đang xem, ô dịch nhanh; cài đặt sau nút ⚙ |
| `lib/` | onnxruntime-web (MIT), đóng gói sẵn để chạy offline |

## Giới hạn

- Endpoint Google Translate miễn phí không chính thức: dùng cá nhân thoải mái, nhưng gọi quá dày có thể bị chặn tạm thời → tự chuyển sang MyMemory (~5.000 từ/ngày).
- Truyện tranh: chữ in trong bong bóng thoại đọc tốt nhất. Chữ viết tay, hiệu ứng âm thanh (SFX) và chữ cách điệu thường bị đọc sai một phần.
- Tốc độ: ~1–3 giây/trang truyện; webtoon dài xử lý theo từng đoạn.
- Manga chữ dọc: chọn **Tiếng Nhật (dọc)**; bản dịch được vẽ ngang.
- Ảnh là `background-image` CSS hoặc vẽ trong `<canvas>` (một số web chống tải ảnh) thì chưa dịch được.
