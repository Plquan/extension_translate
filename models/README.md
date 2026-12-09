# comic-text-bubble-detector.onnx

- Nguồn: https://huggingface.co/ogkalu/comic-text-and-bubble-detector (file `detector-v4-s_int8.onnx`)
- Giấy phép: Apache-2.0
- Kiến trúc: RT-DETR-v2 (bản nhỏ, lượng tử hoá int8, ~11 MB), huấn luyện trên ~11k trang Manga / Webtoon / Manhua / truyện phương Tây.
- Đầu vào: `images` float32 [N,3,640,640] (RGB, chia 255, không chuẩn hoá mean/std), `orig_target_sizes` int64 [N,2] = [rộng, cao] ảnh gốc.
- Đầu ra: `labels` [N,300], `boxes` [N,300,4] (x0,y0,x1,y1 theo pixel ảnh gốc), `scores` [N,300].
- Lớp: 0 = bubble (bong bóng thoại), 1 = text_bubble (chữ trong bong bóng), 2 = text_free (chữ ngoài bong bóng).

# migan-pipeline-v2.onnx

- Nguồn: https://huggingface.co/andraniksargsyan/migan (file `migan_pipeline_v2.onnx`), mô hình MI-GAN của Picsart AI Research
- Giấy phép: MIT
- Dùng để: xoá chữ nằm ngoài bong bóng (inpainting: vẽ lại phần tranh bị chữ che), xem `offscreen/inpaint.js`.
- Pipeline tự cắt quanh vùng cần vẽ lại, đưa về 512×512, vẽ lại rồi ghép trả về đúng kích thước đầu vào.
- Đầu vào: `image` uint8 [1,3,H,W] (RGB 0–255), `mask` uint8 [1,1,H,W]: **0 = vùng cần vẽ lại**, 255 = giữ nguyên.
- Đầu ra: `result` uint8 [1,3,H,W].
- Lưu ý: mỗi lượt chỉ nên chứa các lỗ gần nhau (pipeline cắt theo khung bao mọi lỗ — lỗ xa nhau làm khung quá lớn → ra mảng màu bậy);
  mask phải phủ trọn nét chữ (sót mẩu nét ở mép thì mô hình "vẽ tiếp" nét đó).

# PaddleOCR (PP-OCRv5) — không nằm trong thư mục này, tải ở lần dùng đầu

- Nguồn: https://huggingface.co/monkt/paddleocr-onnx (bản ONNX của PaddleOCR), khoá theo commit `7b02d0a3`, xem `offscreen/paddle.js`
- Giấy phép: Apache-2.0
- Tải về từ Hugging Face ở lần đầu cần, lưu trong Cache Storage của extension (`paddleocr-v1`), sau đó chạy offline.
- `detection/v3/det.onnx` (~2.4 MB, DBNet): tìm từng dòng chữ trong vùng chữ bộ dò đã khoanh.
  Đầu vào [1,3,H,W] BGR, chia 255, chuẩn hoá mean [0.485,0.456,0.406] / std [0.229,0.224,0.225], H/W bội số của 32.
  Đầu ra: bản đồ xác suất [1,1,H,W] → ngưỡng 0.3, điểm khung ≥ 0.6, nới khung (unclip) 1.5.
- Mô hình đọc (rec, CTC) theo nhóm ngôn ngữ: `latin` (~7.9 MB: Anh, Pháp, Đức, TBN…), `korean` (~13 MB),
  `chinese` (~84 MB: Trung giản/phồn + Nhật), `eslav` (Nga), `thai`.
  Đầu vào [1,3,48,W] BGR, (x/255 − 0.5)/0.5; đầu ra [1,T,C] xác suất; từ điển = ["blank", …dict.txt, " "].
- Không dùng cho tiếng Việt: bộ ký tự không có chữ có dấu thanh (Ồ, Ố, ư, ơ…) → ảnh tiếng Việt hiện chưa đọc được (extension báo lỗi).
