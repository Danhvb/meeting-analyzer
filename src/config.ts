import * as dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { existsSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Load .env from meeting-analyzer root
dotenv.config({ path: resolve(__dirname, '..', '.env') });

export const config = {
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  outputPath: resolve(__dirname, '..', process.env.OUTPUT_PATH || '../business-analysis/07-meeting-minutes'),
  outputLanguage: (process.env.OUTPUT_LANGUAGE || 'vi') as 'vi' | 'en' | 'auto',
};

export function validateConfig(): void {
  if (!config.geminiApiKey || config.geminiApiKey === 'your_gemini_api_key_here') {
    console.error('\n❌ Lỗi: Chưa cấu hình GEMINI_API_KEY!');
    console.error('   1. Copy file .env.example thành .env');
    console.error('   2. Lấy API key miễn phí tại: https://aistudio.google.com');
    console.error('   3. Điền GEMINI_API_KEY vào file .env\n');
    process.exit(1);
  }

  if (!existsSync(config.outputPath)) {
    console.error(`\n❌ Lỗi: Thư mục output không tồn tại: ${config.outputPath}`);
    console.error('   Hãy đảm bảo thư mục business-analysis/07-meeting-minutes tồn tại.\n');
    process.exit(1);
  }
}
