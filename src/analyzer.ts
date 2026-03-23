import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from './config.js';

export interface ActionItem {
  task: string;
  owner: string;
  deadline: string;
  priority: 'Cao' | 'Trung bình' | 'Thấp';
  notes?: string;
}

export interface MeetingAnalysis {
  title: string;
  date: string;
  duration?: string;
  participants: string[];
  agenda: string[];
  summary: string;
  keyDiscussions: {
    topic: string;
    points: string[];
  }[];
  decisions: string[];
  actionItems: ActionItem[];
  nextMeeting?: string;
}

/**
 * Analyze meeting transcript and extract structured information
 */
export async function analyzeMeeting(
  transcript: string,
  meetingTitle: string,
  meetingDate: string,
): Promise<MeetingAnalysis> {
  const genAI = new GoogleGenerativeAI(config.geminiApiKey);
  const model = genAI.getGenerativeModel({ model: config.geminiModel });

  const langInstruction = config.outputLanguage === 'vi'
    ? 'Trả lời TOÀN BỘ bằng tiếng Việt, kể cả các nhãn và trường JSON.'
    : config.outputLanguage === 'en'
      ? 'Answer ENTIRELY in English.'
      : 'Answer in the same language as the transcript.';

  const prompt = `Bạn là một chuyên gia phân tích meeting. ${langInstruction}

Dưới đây là transcript của một buổi meeting. Hãy phân tích và trích xuất thông tin theo định dạng JSON chính xác.

TRANSCRIPT:
---
${transcript}
---

Hãy phân tích và trả về một JSON object DUY NHẤT với cấu trúc sau (không có text nào khác, chỉ JSON):

{
  "title": "${meetingTitle}",
  "date": "${meetingDate}",
  "duration": "ước tính thời lượng nếu có thể, ví dụ: 45 phút",
  "participants": ["tên người tham gia 1", "tên người tham gia 2"],
  "agenda": ["chủ đề 1", "chủ đề 2"],
  "summary": "tóm tắt ngắn gọn 2-3 câu về nội dung cuộc họp",
  "keyDiscussions": [
    {
      "topic": "chủ đề thảo luận",
      "points": ["điểm chính 1", "điểm chính 2"]
    }
  ],
  "decisions": ["quyết định 1", "quyết định 2"],
  "actionItems": [
    {
      "task": "mô tả công việc cụ thể",
      "owner": "tên người chịu trách nhiệm (hoặc 'Chưa xác định')",
      "deadline": "thời hạn hoàn thành (hoặc 'Chưa xác định')",
      "priority": "Cao hoặc Trung bình hoặc Thấp",
      "notes": "ghi chú thêm nếu có"
    }
  ],
  "nextMeeting": "thông tin về cuộc họp tiếp theo nếu được đề cập"
}

Lưu ý quan trọng:
- participants: liệt kê đầy đủ TẤT CẢ người được nhắc đến hoặc lên tiếng
- actionItems: trích xuất MỌI action được đề cập, kể cả những việc nhỏ
- decisions: chỉ những quyết định CUỐI CÙNG đã được đồng thuận
- Transcript CÓ THỂ đã được gán nhãn người nói theo format "**Tên**: nội dung" — dùng thông tin đó để xác định ai nói gì, ai là người trình bày chính, ai hỏi
- summary: nếu có nhãn người nói, đề cập rõ ai dẫn dắt buổi họp
- Nếu không xác định được thông tin, dùng "Chưa xác định" hoặc mảng rỗng []`;

  console.log(`  🧠 Đang phân tích nội dung meeting...`);

  const result = await model.generateContent({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      maxOutputTokens: 8192,
      temperature: 0.3,
      responseMimeType: 'application/json',
    },
  });

  const responseText = result.response.text();

  try {
    // Clean up response in case there's extra text
    const jsonMatch = responseText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('Không tìm thấy JSON trong response');
    }
    const analysis = JSON.parse(jsonMatch[0]) as MeetingAnalysis;
    console.log(`  ✅ Phân tích hoàn tất: ${analysis.actionItems?.length || 0} action items, ${analysis.decisions?.length || 0} quyết định`);
    return analysis;
  } catch (err) {
    console.error('Raw response:', responseText.substring(0, 500));
    throw new Error(`Không thể parse kết quả phân tích: ${err instanceof Error ? err.message : String(err)}`);
  }
}
