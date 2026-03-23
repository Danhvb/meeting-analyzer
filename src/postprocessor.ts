import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from './config.js';

function getModel() {
  const genAI = new GoogleGenerativeAI(config.geminiApiKey);
  return genAI.getGenerativeModel({ model: config.geminiModel });
}

// ── Chunk helpers ──────────────────────────────────────────────────────────────
const MAX_CHARS = 28_000; // safe under Gemini's context for a single call

function chunkText(text: string, maxChars = MAX_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  const lines = text.split('\n');
  let cur = '';
  for (const line of lines) {
    if ((cur + '\n' + line).length > maxChars && cur) {
      chunks.push(cur.trim());
      cur = line;
    } else {
      cur = cur ? cur + '\n' + line : line;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

// ── 1. Transcript Cleanup ─────────────────────────────────────────────────────
/**
 * Dùng Gemini để làm sạch transcript thô:
 * - Xóa lặp từ liên tiếp ("dạ dạ dạ" → "dạ")
 * - Xóa filler words/sounds ("ừm", "ờ ờ", "à à")
 * - Gộp câu bị ngắt vụn
 * - KHÔNG diễn giải thêm, giữ nguyên ý nghĩa
 */
export async function cleanTranscript(rawTranscript: string): Promise<string> {
  const model = getModel();
  const chunks = chunkText(rawTranscript);
  const cleaned: string[] = [];

  for (let i = 0; i < chunks.length; i++) {
    if (chunks.length > 1) {
      process.stdout.write(`  [Cleanup ${i + 1}/${chunks.length}] Đang xử lý...\n`);
    }

    const prompt = `Bạn là một trợ lý làm sạch transcript âm thanh tiếng Việt.

Nhiệm vụ: Làm sạch đoạn transcript sau theo các quy tắc:
1. Xóa lặp từ liên tiếp (vd: "dạ dạ dạ" → "dạ", "ừ ừ ừ" → "ừ", "ok ok ok" → "ok")
2. Xóa filler words/sounds dư thừa ("ừm", "à à", "ờ ờ", "này là", "cái đó là")
3. Gộp những câu bị ngắt vụn thành câu hoàn chỉnh khi rõ ràng chúng thuộc cùng một ý
4. Giữ nguyên các câu hỏi, câu trả lời, tên người, tên kỹ thuật
5. KHÔNG thêm nội dung mới, KHÔNG tóm tắt, KHÔNG diễn giải — chỉ làm sạch
6. Giữ nguyên format xuống dòng để phân biệt các lượt nói

TRANSCRIPT GỐC:
---
${chunks[i]}
---

Trả về ĐÚNG transcript đã làm sạch, không có giải thích hay comment thêm:`;

    const result = await model.generateContent({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 8192, temperature: 0.1 },
    });

    cleaned.push(result.response.text().trim());
  }

  return cleaned.join('\n\n');
}

// ── 2. Speaker Diarization ────────────────────────────────────────────────────
/**
 * Dùng Gemini để gán nhãn người nói cho từng đoạn transcript.
 * Output format: "**Tên**: nội dung"
 * Dùng "**Người A**", "**Người B**"... khi không xác định được tên.
 */
export async function diarizeTranscript(
  cleanedTranscript: string,
  participants: string[],
): Promise<string> {
  const model = getModel();
  const chunks = chunkText(cleanedTranscript);
  const diarized: string[] = [];

  const participantList = participants.length
    ? participants.join(', ')
    : 'Không rõ danh sách người tham gia';

  for (let i = 0; i < chunks.length; i++) {
    if (chunks.length > 1) {
      process.stdout.write(`  [Diarize ${i + 1}/${chunks.length}] Đang nhận diện người nói...\n`);
    }

    const prompt = `Bạn là chuyên gia phân tích hội thoại. Nhiệm vụ là gán nhãn người nói cho từng đoạn transcript.

Danh sách người tham gia: ${participantList}

Quy tắc gán nhãn:
1. Mỗi đoạn lời nói gán nhãn theo format: **Tên**: [nội dung]
2. Suy luận người nói từ: tên được gọi trong hội thoại, context vai trò, chuyển lượt hỏi-đáp
   - Ví dụ: nếu ai đó vừa được gọi "Anh Tài ơi..." thì người trả lời tiếp theo là Tài
   - Người đang giải thích kỹ thuật liên tục → là chuyên gia/người trình bày
   - "Dạ", "Em hiểu rồi" → thường là người nghe/junior
3. Nếu không thể xác định tên cụ thể trong danh sách, dùng nhãn nhất quán **Người A**, **Người B**, **Người C**...
   - Mỗi giọng nói/vai trò khác nhau được gán một chữ cái riêng biệt
   - Giữ nhất quán cùng một nhãn (vd: Người A) cho cùng một người xuyên suốt toàn bộ transcript
   - KHÔNG dùng "[Không rõ]" — luôn phân biệt bằng chữ cái A, B, C...
4. Gộp các dòng liên tiếp cùng người nói thành một block
5. Giữ nguyên nội dung, chỉ thêm nhãn

TRANSCRIPT:
---
${chunks[i]}
---

Trả về transcript đã gán nhãn, không có giải thích hay comment thêm:`;

    const result = await model.generateContent({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 8192, temperature: 0.2 },
    });

    diarized.push(result.response.text().trim());
  }

  return diarized.join('\n\n');
}
