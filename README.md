# Meeting Analyzer 🎙️

Tool phân tích video/audio meeting → tạo **Báo Cáo Cuộc Họp** tự động.

Hỗ trợ 3 chế độ:
- **Gemini Mode** — full pipeline tự động (cần `GEMINI_API_KEY`)
- **IDE Mode** — transcribe local → tạo prompt file để paste vào Claude, ChatGPT, Cursor...
- **Live Mode** — ghi âm trực tiếp từ mic → live transcript trong terminal → báo cáo sau khi dừng

---

## ✨ Tính năng

| Tính năng | Mô tả |
|-----------|-------|
| 🎬 Hỗ trợ mọi định dạng | MP4, MOV, MKV, MP3, WAV, M4A, FLAC, OGG... |
| 🎙️ Transcription local | mlx_whisper (Apple Silicon) / OpenAI Whisper |
| 🧹 Cleanup transcript | Xóa lặp từ, filler words bằng Gemini |
| 🎤 Speaker Diarization | Gán nhãn người nói, preview & confirm |
| 🧠 Phân tích AI | Trích xuất participants, decisions, action items |
| 👀 Review trước khi lưu | Xem kết quả, chọn lưu / hủy / phân tích lại |
| 📋 IDE Mode | Tạo `ide-prompt.md` để paste vào AI assistant |
| 🔴 Live Mode | Transcript real-time từ mic trong terminal |
| 📁 Output gọn | 1 file `meeting-report.md` với đầy đủ nội dung |

---

## 🚀 Cài đặt

### Bước 1: Node.js dependencies

```bash
cd meeting-analyzer
npm install
```

### Bước 2: Cấu hình `.env`

```bash
cp .env.example .env
```

Mở `.env` và điền thông tin:

```env
# Bắt buộc nếu dùng Gemini Mode, bỏ trống nếu dùng IDE Mode
GEMINI_API_KEY=your_key_here

# Thư mục lưu output
OUTPUT_PATH=./outputs
```

> 💡 **Lấy API key miễn phí**: [aistudio.google.com](https://aistudio.google.com) → Get API Key

### Bước 3: Cài Whisper (để transcribe local)

Whisper chạy **hoàn toàn local**, không cần API key.

#### Khuyến nghị — `mlx_whisper` _(macOS Apple Silicon)_

```bash
pip install mlx-whisper
```

- Chạy native trên M1/M2/M3, **nhanh nhất**
- Model: `whisper-large-v3-turbo` (tự tải lần đầu ~800MB)

#### Fallback — `OpenAI Whisper CLI`

```bash
pip install openai-whisper
```

#### Không cài Whisper?

Nếu không cài, tool tự động dùng Gemini API để transcribe (cần `GEMINI_API_KEY`).

### Bước 4: Cài sox _(chỉ cần cho Live Mode)_

```bash
brew install sox
```

---

## 📖 Cách dùng

### Interactive Mode _(khuyến nghị)_

```bash
npm run chat
```

Tool sẽ hỏi từng bước: tên cuộc họp, ngày, người tham gia, chế độ, và đường dẫn file.

**Gemini Mode pipeline:**
```
[1/6] 📹  Trích xuất audio        ✅ (2s)
[2/6] 🎙️  Transcription           ✅ 48 dòng (1m 45s)
[3/6] 🧹  Làm sạch transcript     ✅ 42 dòng (8s)
[4/6] 🎤  Nhận diện người nói     ✅ (12s)  → preview & confirm
[5/6] 🧠  Gemini phân tích        ✅ 4 action items (15s)  → review
[6/6] 💾  Lưu tài liệu            ✅ (0s)
```

---

### Live Mode 🔴

```bash
npm run live
```

Ghi âm trực tiếp từ mic, hiển thị transcript real-time trong terminal:

```
🔴 LIVE  Sprint Planning  [00:02:34]  Ctrl+C để dừng & lưu
────────────────────────────────────────────────────────────
[00:00] Okay mình bắt đầu nhé, hôm nay discuss về...
[00:10] Thế thì mình sẽ assign task này cho anh Minh...
[00:22] Deadline cuối tháng được không?
▌ đang nghe...
```

Nhấn **Ctrl+C** để dừng → tool tự động chạy cleanup, diarization, và phân tích Gemini.

> ⚠️ **Latency:** ~15-25s/chunk (Whisper cần ~10s audio trước khi transcribe). Phù hợp để theo dõi diễn biến chứ không phải dịch từng từ real-time.

---

### IDE Mode _(không cần API key)_

Khi không có `GEMINI_API_KEY`, hoặc chọn `n` khi hỏi chế độ:

```
[1/4] 📹  Trích xuất audio   ✅ (2s)
[2/4] 🎙️  Transcription      ✅ 48 dòng (1m 45s)
[3/4] 🧹  Làm sạch cơ bản   ✅ 44 dòng (0s)
[4/4] 📋  Tạo file prompt    ✅ ide-prompt.md (0s)
```

Mở `ide-prompt.md`, copy toàn bộ, paste vào Claude / ChatGPT / Cursor.

---

### CLI Mode _(nâng cao)_

```bash
# Phân tích video/audio
npm run analyze -- analyze \
  --input /path/to/meeting.mp4 \
  --title "Sprint Planning Q2" \
  --date 2026-03-19

# Phân tích từ transcript có sẵn
npm run analyze -- analyze \
  --transcript /path/to/transcript.txt \
  --title "Board Meeting"

# Chỉ transcribe
npm run analyze -- transcribe \
  --input /path/to/meeting.mp4 \
  --output transcript.txt

# Batch: xử lý cả thư mục
npm run analyze -- batch --folder ./recordings/
```

---

## 📁 Output

Kết quả lưu vào `outputs/YYYY-MM-DD_<title>/`:

```
outputs/
└── 2026-03-23_sprint-planning/
    ├── transcript_raw.txt    # Transcript thô từ Whisper (để review)
    ├── transcript.txt        # Transcript cuối (clean + diarized)
    └── meeting-report.md     # Báo cáo đầy đủ: tóm tắt + quyết định + action items
```

**IDE Mode:**
```
outputs/
└── 2026-03-23_sprint-planning/
    ├── transcript_raw.txt    # Transcript thô
    ├── transcript.txt        # Sau cleanup cơ bản
    └── ide-prompt.md         # Prompt để paste vào AI assistant
```

### Cấu trúc `meeting-report.md`

```markdown
# 📋 Sprint Planning — Báo Cáo Cuộc Họp
> 📅 Ngày: 2026-03-23 | ⏱️ Thời lượng: 45 phút

## 👥 Người Tham Gia
## 📋 Tóm Tắt
## 💬 Nội Dung Thảo Luận
## ✅ Quyết Định
## 🎯 Action Items
  ### 🔴 Ưu tiên Cao
  - [ ] Task A — 👤 Anh Minh — 📅 25/03
  ### 🟡 Ưu tiên Trung Bình
  ...
  ### 📊 Bảng tổng hợp
  | # | Công việc | Người phụ trách | Deadline | Ưu tiên |
```

---

## ⚙️ Cấu hình `.env`

| Biến | Mô tả | Mặc định |
|------|--------|---------|
| `GEMINI_API_KEY` | API key từ aistudio.google.com | *(trống = IDE Mode)* |
| `GEMINI_MODEL` | Model Gemini | `gemini-2.0-flash` |
| `OUTPUT_PATH` | Thư mục lưu output | `./outputs` |
| `OUTPUT_LANGUAGE` | Ngôn ngữ output: `vi`, `en`, `auto` | `vi` |
| `WHISPER_LANGUAGE` | Ngôn ngữ transcription | `vi` |

---

## 🔄 So sánh các chế độ

| | Gemini Mode | IDE Mode | Live Mode |
|---|---|---|---|
| **Input** | File video/audio | File video/audio | Mic (real-time) |
| **Yêu cầu** | `GEMINI_API_KEY` + Whisper | Chỉ Whisper | `sox` + Whisper |
| **Cleanup** | ✅ Gemini AI | ✅ Regex | ✅ Gemini AI |
| **Diarization** | ✅ Gemini + preview | ❌ | ✅ Gemini |
| **Phân tích** | ✅ Tự động | 📋 Paste vào AI | ✅ Tự động |
| **Output** | `meeting-report.md` | `ide-prompt.md` | `meeting-report.md` |
| **Chi phí** | Free (Gemini free tier) | Miễn phí | Free (Gemini free tier) |
