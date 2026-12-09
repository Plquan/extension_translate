# Comic Translator Agent — Tài liệu giải pháp

> BU2 Checkpoint cuối năm · Chủ đề: AI Agent Application
> Sản phẩm: Chrome/Edge extension (Manifest V3) có AI Agent tự động dịch truyện tranh ngay trên trang web.

---

## 1. Bài toán thực tế

Người đọc truyện tranh (manga, manhwa, webtoon) thường gặp truyện **chưa có bản dịch tiếng Việt**, chỉ có bản gốc (raw) hoặc bản tiếng Anh. Cách làm hiện tại khá thủ công:

- Chụp màn hình, dán vào Google Lens hoặc Google Dịch, rồi đọc bản dịch tách rời khỏi tranh.
- Công cụ dịch ảnh tự động có sẵn **dịch từng câu độc lập**. Hậu quả là tên nhân vật mỗi trang dịch một kiểu ("Jinwoo" / "Tấn Vũ" / "Chân Vũ"), xưng hô lộn xộn, chữ dịch dài tràn khỏi bong bóng thoại.
- Mỗi trang web truyện mỗi khác: ngôn ngữ khác nhau, ảnh tải dần khi cuộn, có cả ảnh bìa và quảng cáo không có chữ.

**Mục tiêu:** người dùng chỉ cần nói *"Dịch chương này"*, hệ thống tự làm phần còn lại và dịch nhất quán qua nhiều chương.

## 2. Vì sao cần AI Agent, không chỉ một pipeline cố định

Phiên bản 1 của extension là một pipeline viết cứng: `OCR → Google Dịch → vẽ đè`. Pipeline này không xử lý được các tình huống cần **ra quyết định**:

| Tình huống | Pipeline cố định | AI Agent |
|---|---|---|
| Chưa biết truyện tiếng gì | Dùng ngôn ngữ OCR người dùng chọn; chọn sai thì ra rác | Đoán theo trang, **thử OCR rồi đánh giá chất lượng**, sai thì đổi ngôn ngữ |
| Ảnh không có chữ (bìa, tranh) | Báo lỗi | Hiểu đó là tranh, bỏ qua, không thử lại |
| Tên nhân vật | Mỗi câu dịch một kiểu | **Ghi nhớ glossary** theo bộ truyện, dùng lại cho các chương sau |
| Chữ dịch quá dài | Thu nhỏ đến mức không đọc được | **Reviewer** phát hiện tràn bong bóng và viết lại ngắn hơn |
| Mô hình AI dịch sai ngôn ngữ | Vẽ luôn lên ảnh | Phát hiện, sửa, **kiểm tra lại bản sửa**, sau đó dự phòng nhiều tầng |
| "Gọi nó là *cậu ấy*, dịch lại trang 4" | Không hiểu được | Lưu quy tắc văn phong, rồi dịch lại đúng trang đó |

## 3. Tổng quan giải pháp

- **Đầu vào:** yêu cầu bằng ngôn ngữ tự nhiên trong Side Panel, cộng với trang web truyện đang mở.
- **Đầu ra:** bản dịch được vẽ đè trực tiếp lên ảnh (xoá chữ gốc, viết bản dịch vào bong bóng), một báo cáo ngắn, và bộ nhớ bộ truyện được cập nhật.

Hệ thống là một **multi-agent system** gồm 1 agent điều phối và 3 sub-agent chuyên trách:

| Agent | Vai trò | Kiểu |
|---|---|---|
| **Orchestrator** | Hiểu yêu cầu, lập kế hoạch, gọi tool, đọc kết quả, quyết định bước tiếp theo, báo cáo | ReAct loop + tool-calling |
| **Translator** | Dịch các đoạn chữ của một trang theo ngữ cảnh mạch truyện, glossary và văn phong; sửa lỗi OCR; loại đoạn nhiễu | LLM, đầu ra JSON |
| **Reviewer** | Kiểm tra sau khi vẽ (tràn bong bóng, sai thuật ngữ, sai ngôn ngữ, bỏ sót), sửa và **kiểm chứng lại bản sửa** | Luật tự động + LLM |
| **Terminologist** | Sau mỗi lô ảnh, trích tên riêng và thuật ngữ để lưu vào glossary (chỉ nhận mục kiểm chứng được) | LLM + heuristic |

## 4. Kiến trúc

```mermaid
flowchart LR
  U([Người dùng]) -- "Dịch chương này" --> SP

  subgraph EXT["Chrome Extension (Manifest V3)"]
    SP["Side Panel UI<br/>agent/sidepanel.js"]
    subgraph AG["AI Agent (chạy trong Side Panel)"]
      OR["Orchestrator<br/>ReAct loop<br/>agent/orchestrator.js"]
      TL["Tools<br/>agent/tools.js"]
      PL["Translator · Reviewer · Terminologist<br/>agent/pipeline.js"]
      MEM[("Bộ nhớ bộ truyện<br/>chrome.storage.local<br/>agent/memory.js")]
    end
    BG["Background service worker<br/>dịch máy, tải ảnh, header"]
    OFF["Offscreen document<br/>RT-DETR tìm bong bóng/chữ (onnxruntime-web)<br/>+ PaddleOCR (onnxruntime-web)"]
    CS["Content script<br/>trên trang truyện"]
  end

  LLM[["LLM có tool-calling<br/>Ollama qwen2.5:7b (trên máy)<br/>hoặc API tương thích OpenAI"]]
  GT[["Google Translate<br/>(bản nháp)"]]
  WEB[("Trang web truyện")]

  SP <--> OR
  OR <--> LLM
  OR --> TL
  TL --> PL
  PL <--> LLM
  TL <--> MEM
  PL <--> MEM
  TL -- "agent:listImages / ocr / render" --> CS
  CS <--> WEB
  CS -- "OCR" --> OFF
  PL -- "dịch nháp" --> BG
  BG <--> GT
```

| Thành phần | File | Trách nhiệm |
|---|---|---|
| Side Panel | `agent/sidepanel.*` | Nhận yêu cầu, hiển thị kế hoạch, tool call, tiến độ, bộ nhớ; cài đặt mô hình |
| Orchestrator | `agent/orchestrator.js` | Vòng lặp ReAct, system prompt, tự kiểm tra, rút gọn context |
| LLM client | `agent/llm.js` | Tool-calling cho Ollama và API tương thích OpenAI; retry; nhận diện tool-call viết dạng văn bản |
| Tools | `agent/tools.js` | 8 tool, mỗi tool có JSON Schema và trả kết quả kèm gợi ý hành động |
| Sub-agents | `agent/pipeline.js` | Translator, Reviewer, Terminologist và các bước kiểm chứng |
| Memory | `agent/memory.js` | Glossary, văn phong, ngôn ngữ OCR, lịch sử chương — lưu theo từng bộ truyện |
| Content script | `content/content.js` | "Tay chân" của agent trên trang: liệt kê ảnh, OCR, vẽ bản dịch, đo độ vừa khung, cuộn tải ảnh |
| Offscreen | `offscreen/` | Mô hình RT-DETR tìm bong bóng thoại và vùng chữ (`detector.js`), PaddleOCR đọc chữ từng vùng (`paddle.js`), cắt ảnh dài, lọc nhiễu |
| Background | `background.js` | Dịch máy, tải ảnh kèm Referer, gỡ header Origin cho Ollama, mở Side Panel |

Agent chạy **trong Side Panel**, không chạy trong service worker. Lý do là service worker của MV3 có thể bị Chrome tắt khi rảnh 30 giây, trong khi một lượt gọi LLM có thể kéo dài lâu hơn thế.

## 5. Luồng hoạt động của Agent

### 5.1 Vòng lặp ReAct của Orchestrator

```mermaid
flowchart TD
  A[Yêu cầu người dùng] --> B[Chuẩn bị ngữ cảnh:<br/>thông tin trang + bộ nhớ bộ truyện]
  B --> C{LLM suy nghĩ}
  C -- gọi tool --> D[Chạy tool] --> E[Kết quả + gợi ý<br/>đưa lại cho LLM] --> C
  C -- trả lời, không gọi tool --> F{Tự kiểm tra}
  F -- "nói 'tôi sẽ…' nhưng chưa làm" --> G[Nhắc: gọi tool ngay] --> C
  F -- "người dùng nêu sở thích<br/>mà chưa update_memory" --> H[Nhắc: lưu vào bộ nhớ] --> C
  F -- "người dùng yêu cầu dịch<br/>mà chưa dịch ảnh nào" --> K[Nhắc: dịch ngay] --> C
  F -- "kế hoạch còn dang dở<br/>và còn ảnh chưa dịch" --> I[Nhắc: làm tiếp] --> C
  F -- ổn --> J[Lọc câu trả lời → Báo cáo]
```

### 5.2 Một tình huống cụ thể (trích log thật, qwen2.5:7b trên RTX 3060 Ti)

Trang truyện tiếng Hàn `나 혼자만 레벨업 12화 RAW`, trong khi cài đặt OCR của người dùng đang là **tiếng Anh** (sai):

```
[ 1.9s] 🔧 update_plan      → 📋 Xác định ngôn ngữ OCR | Dịch các hình ảnh
[ 2.2s] 🔧 inspect_page     → tiêu đề có chữ Hangul ⇒ gợi ý ocr_langs = kor
[ 4.6s] 🔧 translate_images #1–#4 (kor)
            · Ảnh #1: không tìm thấy chữ (ảnh bìa) → ghi nhận, không thử lại
            · Ảnh #3: Reviewer phát hiện bản dịch lẫn tiếng Trung → loại, dùng phương án dự phòng
            · Terminologist: ghi nhớ 진우 → Jinwoo
[11.6s] ✅ Báo cáo · bộ nhớ: ocrLangs = kor, glossary = [진우 → Jinwoo]
```

Ở chương sau của cùng bộ truyện (`…/chap-13`), agent đọc bộ nhớ, dùng luôn `kor` mà không cần dò lại, và giữ đúng tên "Jinwoo". Kết quả kiểm thử 3 lần × 2 chương với qwen2.5:7b: thành công cả 6/6 lần, mỗi chương 11–18 giây.

### 5.3 Bên trong `translate_images` (cho mỗi ảnh)

```mermaid
sequenceDiagram
  participant O as Orchestrator
  participant P as Pipeline
  participant C as Content script
  participant G as Google (nháp)
  participant T as Translator (LLM)
  participant R as Reviewer
  O->>P: translate_images([2,3,4], ocr_langs)
  P->>C: agent:ocr (ảnh kế tiếp được OCR song song)
  C-->>P: các đoạn chữ + độ tin cậy + có trong bong bóng không
  P->>G: dịch nháp
  P->>T: đoạn chữ + nháp + mạch truyện + glossary + văn phong
  T-->>P: JSON {translations, skip, names}
  P->>C: agent:render → báo cáo độ vừa khung từng đoạn
  P->>R: kiểm tra: tràn khung / sai thuật ngữ / sai ngôn ngữ / bỏ sót
  R-->>P: bản sửa → kiểm chứng lại → không đạt thì dùng nháp → prompt đơn giản → giữ chữ gốc
  P->>C: vẽ lại
  P-->>O: báo cáo ngắn (+ ảnh còn lại, gợi ý bước tiếp)
  Note over P: Hết lô: Terminologist trích thuật ngữ → lưu bộ nhớ
```

## 6. Tools

| Tool | Tác động lên môi trường | Kết quả trả cho agent |
|---|---|---|
| `update_plan` | Hiển thị checklist kế hoạch | — |
| `inspect_page` | Đọc tiêu đề, `lang`, danh sách ảnh | Số ảnh, bộ nhớ, **gợi ý ngôn ngữ OCR + ảnh nên thử** |
| `list_images` | Quét ảnh truyện theo thứ tự đọc | id, kích thước, đã dịch chưa |
| `load_more_images` | Cuộn hết trang để kích hoạt lazy-load | Số ảnh trước và sau |
| `ocr_image` | Chạy OCR thật trên 1 ảnh | Chất lượng `good/fair/poor/empty` + gợi ý xử lý |
| `translate_images` | Chạy cả đội dịch, **vẽ bản dịch lên trang** | Kết quả từng ảnh, thuật ngữ đã học, ảnh còn lại, bước tiếp theo |
| `update_memory` | Ghi bộ nhớ dài hạn (glossary, văn phong, ngôn ngữ OCR) | Những gì đã lưu hoặc bị từ chối, kèm lý do |
| `clear_translations` | Gỡ bản dịch khỏi ảnh | Số bản dịch đã gỡ |

Nguyên tắc thiết kế: **tool trả về cả gợi ý hành động** (`hint`, `next`, `suggested_next`). Agent vẫn tự quyết định, nhưng mô hình nhỏ (7B) ra quyết định tốt hơn rõ rệt khi kết quả tool chỉ hướng cụ thể.

## 7. Bộ nhớ

| Loại | Phạm vi | Nội dung |
|---|---|---|
| Ngắn hạn | Một hội thoại trong một tab | Lịch sử chat và tool call (tự rút gọn khi dài), kế hoạch, mạch truyện 8 câu gần nhất, ảnh đã dịch, ảnh không có chữ |
| Dài hạn | Một **bộ truyện**, dùng chung cho mọi chương | Glossary (đánh dấu mục *tự học* và mục người dùng đặt), văn phong, ngôn ngữ OCR đã kiểm chứng, lịch sử chương |
| Dài hạn | Một **trang web** | Ngôn ngữ OCR đã kiểm chứng gần nhất: bộ truyện mới trên cùng web được dịch ngay, không dò lại |

Khoá bộ truyện được suy ra từ URL bằng cách bỏ phần số chương. Ví dụ `site.com/truyen/abc/chap-45` và `…/chap-46` dùng chung một bộ nhớ. Người dùng xem, thêm và xoá thuật ngữ ngay trong Side Panel (nút 🧠).

**Chọn ngôn ngữ OCR:** bộ nhớ bộ truyện → ngôn ngữ đã kiểm chứng trong phiên → bộ nhớ trang web → cài đặt của người dùng. Có ngôn ngữ đã nhớ thì agent dịch luôn, **không tốn bước dò**. Ngôn ngữ đã nhớ có thể sai (ví dụ một web đăng cả manga lẫn manhwa), nên `translate_images` tự kiểm tra: nếu một nửa số ảnh có chữ trở lên bị OCR kém, hoặc cả lô (từ 3 ảnh) không thấy chữ, tool thử lần lượt các ngôn ngữ khác trên một ảnh, chọn ngôn ngữ đọc tốt nhất, dịch lại các ảnh bị ảnh hưởng rồi cập nhật bộ nhớ. Mỗi trang chỉ kiểm tra một lần, để không lặp vô hạn.

## 8. Xử lý lỗi và tự điều chỉnh

Mỗi cơ chế dưới đây được thêm vào sau khi **chạy agent với LLM thật và quan sát lỗi thật**:

| Lỗi quan sát được | Cơ chế xử lý |
|---|---|
| Mô hình nói "Tôi sẽ thử lại…" nhưng không gọi tool | Phát hiện ý định ở cuối câu trả lời → nhắc "gọi tool ngay" (tối đa 3 lần) |
| Dò xong ngôn ngữ OCR rồi dừng, chưa dịch ảnh nào | Người dùng yêu cầu dịch mà chưa có lời gọi `translate_images` → nhắc làm tiếp |
| Mô hình nói "đã lưu" nhưng không gọi `update_memory` | Đối chiếu yêu cầu của người dùng với các tool **thực sự đã gọi** → nhắc lưu |
| Ngôn ngữ OCR đã nhớ sai với truyện mới (cùng web, khác ngôn ngữ) | `translate_images` thấy OCR kém → tự thử ngôn ngữ khác trên 1 ảnh → đổi ngôn ngữ, dịch lại, cập nhật bộ nhớ (mỗi trang 1 lần) |
| Dịch lại ảnh không có chữ nhiều lần | Ghi nhận ảnh không chữ theo từng ngôn ngữ OCR → tool tự bỏ qua và nói rõ "đừng thử lại" |
| Model rơi vào vòng sinh chữ vô tận (treo 240 giây) | Giới hạn `num_predict`/`max_tokens`, `repeat_penalty`, timeout cho từng lượt gọi |
| Bản dịch lẫn tiếng Trung (đặc điểm của Qwen) | Reviewer phát hiện → sửa → **kiểm tra lại bản sửa** → nháp máy → prompt dịch đơn giản → giữ chữ gốc |
| Câu tổng kết cuối "trôi" sang tiếng Trung | Lọc câu trả lời cuối, cắt phần bị lẫn ngôn ngữ |
| Agent nhầm ngôn ngữ đích (`vie`) với ngôn ngữ trong ảnh | Tool từ chối và giải thích để agent tự sửa |
| Học thuật ngữ rác từ OCR sai ("red 6ate") | Chỉ học từ đoạn OCR tin cậy ≥ 75%, thuật ngữ ngắn, không chứa số, có thật trong cả bản gốc lẫn bản dịch |
| LLM trả JSON hỏng | Tự sửa JSON → yêu cầu trả lời lại → dùng bản dịch máy |
| Mạng hoặc LLM lỗi tạm thời (429, 5xx) | Thử lại có chờ; cùng một tool call lỗi 3 lần thì nhắc agent đổi hướng |
| Hội thoại dài vượt context | Rút gọn kết quả tool cũ, bỏ lượt cũ nhưng giữ nguyên cặp tool_call ↔ kết quả |
| Người dùng muốn dừng | Nút Dừng (AbortController) huỷ ngay cả lượt gọi LLM đang chạy |

## 9. Công nghệ và mô hình AI

| Hạng mục | Lựa chọn | Lý do |
|---|---|---|
| Nền tảng | Chrome Extension MV3, JavaScript thuần (không build) | Agent tương tác trực tiếp với trang web người dùng đang đọc |
| LLM mặc định | **Qwen2.5 7B** qua **Ollama** (chạy trên máy, GPU 8 GB) | Miễn phí, riêng tư, hỗ trợ tool-calling; ~1–2 giây mỗi bước |
| LLM tuỳ chọn | Bất kỳ API tương thích OpenAI (Gemini 2.5 Flash, Groq, OpenRouter…) | Chất lượng cao hơn khi cần |
| Agent framework | Tự viết (~1.500 dòng kể cả chú thích, thư mục `agent/`): ReAct loop, tool schema, memory, sub-agents | Hiểu và kiểm soát từng bước; không phụ thuộc thư viện nặng trong extension |
| Tìm bong bóng / vùng chữ | **RT-DETR-v2** (`ogkalu/comic-text-and-bubble-detector`, Apache-2.0, bản int8 ~11 MB) chạy bằng **onnxruntime-web** (WASM) | Huấn luyện riêng cho manga/webtoon/truyện phương Tây; cả bước tìm vùng + OCR ~1,2–2 giây/trang trên CPU (đo trên trang 1200×1660), không cần GPU hay server |
| OCR | PaddleOCR PP-OCRv5 (onnxruntime-web; mô hình tải lần đầu rồi lưu cache), đọc riêng từng vùng chữ mô hình dò tìm được | Không cần server, không tốn phí |
| Dịch nháp | Google Translate (endpoint miễn phí), dự phòng MyMemory | Gợi ý cho Translator và làm phương án dự phòng |
| Kiểm thử | `node:test`, mô phỏng với LLM thật, E2E bằng Puppeteer + Chrome thật | Xem mục 11 |

## 10. Đối chiếu tiêu chí đề bài

| Khả năng được khuyến khích | Thể hiện trong sản phẩm |
|---|---|
| Tiếp nhận yêu cầu bằng ngôn ngữ tự nhiên | Chat trong Side Panel: "Dịch chương này", "Gọi Jinwoo là cậu ấy, dịch lại ảnh 6" |
| Tự lập kế hoạch, chia việc | `update_plan` hiển thị checklist; chia ảnh thành lô; giao việc cho 3 sub-agent |
| Dùng Tools/API tương tác hệ thống ngoài | 8 tool điều khiển trang web; OCR; Google Translate; LLM |
| Tự quyết định dựa trên kết quả | Chọn và đổi ngôn ngữ OCR theo chất lượng; bỏ ảnh không chữ; thử lại ảnh lỗi |
| Ghi nhớ context / trạng thái | Bộ nhớ dài hạn theo bộ truyện + ngữ cảnh mạch truyện + lịch sử hội thoại |
| Xử lý lỗi, điều chỉnh phương án | Mục 8: 14 cơ chế, mỗi cơ chế ứng với một lỗi thật đã gặp |
| Tự động hoá quy trình nhiều bước | Một câu lệnh → dò ngôn ngữ → OCR → dịch → vẽ → kiểm tra → sửa → ghi nhớ → báo cáo |
| Kết hợp nhiều agent | Orchestrator + Translator + Reviewer + Terminologist |

## 11. Kiểm thử

| Loại | Lệnh | Nội dung |
|---|---|---|
| Unit + vòng lặp agent | `npm test` | 17 test: parse JSON, bộ nhớ, Reviewer, lọc thuật ngữ, chặn nhầm ngôn ngữ, rút gọn context, vòng lặp agent với "Ollama giả" (kế hoạch → tool lỗi → dịch → tự kiểm tra → ghi nhớ), dự phòng khi JSON hỏng, dừng giữa chừng, nhớ ngôn ngữ OCR theo web + tự kiểm tra lại khi OCR kém |
| Mô phỏng với LLM thật | `npm run sim` / `npm run sim:ko` | Agent thật + Ollama thật + trang truyện giả lập (không cần trình duyệt) |
| E2E trong Chrome thật | Puppeteer (ngoài repo) | Nạp extension, mở trang truyện có bong bóng thoại, chạy agent từ giao diện Side Panel; OCR, LLM và vẽ đều thật; chụp màn hình kết quả |

## 12. Kịch bản demo (khoảng 5 phút)

1. **Chuẩn bị:** `ollama pull qwen2.5:7b`, mở Ollama, nạp extension, mở một chương truyện tiếng Anh (hoặc raw tiếng Hàn).
2. **Mở agent:** `Alt+Shift+A` (hoặc popup → *Mở AI Agent*). Bấm ⚙ → *Kiểm tra kết nối*.
3. **Giao việc:** gõ *"Dịch toàn bộ chương này"*. Vừa chờ vừa chỉ cho người xem:
   - checklist kế hoạch ở trên cùng;
   - agent tự xem trang, tự **thử OCR một ảnh để chọn ngôn ngữ**;
   - từng ảnh được OCR, dịch, vẽ lên trang; dòng *Reviewer* và *Terminologist*;
   - các dòng 🔁 khi agent **tự kiểm tra và tự sửa hành vi**.
4. **Kết quả:** cuộn trang xem bản dịch trong bong bóng; bấm *Gốc* trên ảnh để so sánh.
5. **Ngôn ngữ tự nhiên + bộ nhớ:** gõ *"Gọi nhân vật chính là cậu ấy, dịch lại ảnh 3"*. Agent lưu văn phong, dịch lại đúng ảnh 3. Mở 🧠 để xem glossary và văn phong đã lưu.
6. **Nhớ qua chương:** mở chương kế tiếp và nói *"Dịch chương này"*. Agent dùng ngay ngôn ngữ OCR và glossary đã nhớ, không dò lại.
7. **(Tuỳ chọn) Xử lý tình huống:** chọn sai ngôn ngữ OCR trong popup, rồi xem agent tự phát hiện và chuyển ngôn ngữ đúng.

## 13. Khó khăn, hạn chế và hướng phát triển

**Khó khăn đã gặp**

- Mô hình 7B chạy trên máy hay "nói mà không làm", hay lẫn sang tiếng Trung, và có lúc sinh chữ vô tận. Cách giải quyết là thêm các lớp tự kiểm tra, kiểm chứng và giới hạn (mục 8) thay vì phụ thuộc hoàn toàn vào prompt.
- MV3: service worker có thể bị tắt, nên agent được đặt trong Side Panel. Ollama chặn origin `chrome-extension://`, nên extension dùng `declarativeNetRequest` để gỡ header.
- OCR truyện tranh: Tesseract làm cho tài liệu nên đọc nhầm nét vẽ thành chữ, và **nối chữ của 2 bong bóng cùng hàng thành 1 dòng** (bản dịch bị vẽ thành dải dài đè lên tranh — lỗi gặp khi thử trên truyện thật). Thuật toán tự viết "tìm vùng trắng khép kín" trượt khi bong bóng bị mép ảnh cắt hoặc nằm trên nền tram. Giải pháp: dùng mô hình phát hiện chuyên cho truyện tranh (RT-DETR) để khoanh từng bong bóng và vùng chữ, rồi chỉ cho Tesseract đọc trong từng vùng (đã tăng tương phản, bỏ từ nằm ngoài vùng).

**Hạn chế**

- Chữ viết tay, chữ cách điệu và hiệu ứng âm thanh (SFX): mô hình đã khoanh được vùng nhưng OCR vẫn hay đọc sai.
- Extension nặng thêm ~26 MB (mô hình 11 MB + onnxruntime-web 15 MB).
- Ảnh dạng CSS `background-image` hoặc vẽ trong `<canvas>` chưa đọc được; agent làm việc với khung chính của trang.
- Khoá bộ truyện suy từ URL nên một số web (URL chương không chứa tên truyện) có thể không nhận ra cùng bộ.
- Chất lượng dịch phụ thuộc mô hình: 7B đủ dùng, Gemini hoặc mô hình lớn hơn cho kết quả mượt hơn.

**Hướng phát triển**

- Thay PaddleOCR bằng mô hình OCR chuyên cho truyện (manga-ocr cho tiếng Nhật) hoặc mô hình thị giác (VLM) cho chữ viết tay/SFX.
- Xoá chữ gốc bằng inpainting (LaMa) thay cho tô màu nền, để chữ trên nền tranh được xoá sạch.
- Thêm sub-agent nhận diện **ai đang nói**, để giữ xưng hô đúng theo từng cặp nhân vật.
- Đồng bộ glossary giữa các máy và chia sẻ glossary cộng đồng theo bộ truyện.
- Tự động dịch trước chương kế tiếp trong lúc người dùng đang đọc.
