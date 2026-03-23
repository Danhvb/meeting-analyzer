/**
 * Transcription Service — Priority order:
 * 1. mlx_whisper (Apple Silicon, fastest) with whisper-large-v3-turbo
 * 2. whisper CLI with PhoWhisper-large (best for Vietnamese)
 * 3. whisper CLI with large-v3
 * 4. Gemini Flash API (fallback, no local install needed)
 *
 * Post-processing (always applied after Whisper):
 * A. removeHallucinations() — strips "dạ dạ dạ...", "cái cái cái..." loops
 * B. geminiCleanupAndDiarize() — fixes pronunciation + adds speaker labels
 */

import { GoogleGenerativeAI } from '@google/generative-ai';
import { readFileSync, statSync, existsSync } from 'fs';
import { basename, extname, join } from 'path';
import { spawn, execSync } from 'child_process';
import { tmpdir } from 'os';
import { mkdirSync } from 'fs';
import { config } from './config.js';

const MAX_INLINE_SIZE_MB = 20;

// ─── CLI detection ────────────────────────────────────────────────────────────

type WhisperEngine = {
  cmd: string;
  args: (audioPath: string, outputDir: string) => string[];
  label: string;
};

function buildEngines(): WhisperEngine[] {
  const engines: WhisperEngine[] = [];

  // 1. mlx_whisper — best on Apple Silicon (M1/M2/M3)
  if (isAvailable('mlx_whisper')) {
    engines.push({
      cmd: 'mlx_whisper',
      label: 'mlx_whisper + whisper-large-v3-turbo (Apple Silicon)',
      args: (audio, outDir) => [
        audio,
        '--model', 'mlx-community/whisper-large-v3-turbo',
        '--language', process.env.WHISPER_LANGUAGE || 'vi',
        '--output-dir', outDir,
        '--output-format', 'txt',
        '--verbose', 'False',
      ],
    });
  }

  // 2. whisper CLI + PhoWhisper-large (best Vietnamese accuracy)
  if (isAvailable('whisper')) {
    engines.push({
      cmd: 'whisper',
      label: 'whisper + PhoWhisper-large (tiếng Việt tốt nhất)',
      args: (audio, outDir) => [
        audio,
        '--model', 'vinai/PhoWhisper-large',
        '--language', 'vi',
        '--output_format', 'txt',
        '--output_dir', outDir,
        '--verbose', 'False',
      ],
    });

    // 3. whisper CLI + large-v3 (fallback if PhoWhisper fails)
    engines.push({
      cmd: 'whisper',
      label: 'whisper + large-v3',
      args: (audio, outDir) => [
        audio,
        '--model', process.env.WHISPER_MODEL || 'large-v3',
        '--language', process.env.WHISPER_LANGUAGE || 'vi',
        '--output_format', 'txt',
        '--output_dir', outDir,
        '--verbose', 'False',
      ],
    });
  }

  return engines;
}

function isAvailable(cmd: string): boolean {
  try {
    execSync(`which ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// ─── Whisper runner ───────────────────────────────────────────────────────────

async function runWhisperEngine(engine: WhisperEngine, audioPath: string): Promise<string> {
  const outputDir = join(tmpdir(), 'meeting-analyzer-whisper');
  mkdirSync(outputDir, { recursive: true });

  const args = engine.args(audioPath, outputDir);
  console.log(`  🎙️  ${engine.label}`);
  console.log(`  ⚙️  ${engine.cmd} ${args.slice(2, 6).join(' ')} ...`);

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(engine.cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stderr?.on('data', (d: Buffer) => {
      const line = d.toString().trim();
      if (line && !line.startsWith('Detecting')) process.stderr.write('  ' + line + '\n');
    });
    proc.on('close', code => code === 0 ? resolve() : reject(new Error(`Exit code ${code}`)));
    proc.on('error', err => reject(new Error(`${engine.cmd}: ${err.message}`)));
  });

  // Find output .txt file
  const txFile = join(outputDir, `${basename(audioPath, extname(audioPath))}.txt`);
  if (!existsSync(txFile)) throw new Error(`Transcript file không tồn tại: ${txFile}`);

  const text = readFileSync(txFile, 'utf-8').trim();
  if (!text) throw new Error('Transcript rỗng');
  console.log(`  ✅ Xong! ${text.length} ký tự`);
  return text;
}

// ─── Gemini fallback ──────────────────────────────────────────────────────────

async function transcribeWithGemini(audioPath: string): Promise<string> {
  const genAI = new GoogleGenerativeAI(config.geminiApiKey);
  const model = genAI.getGenerativeModel({ model: config.geminiModel });
  const fileSizeMB = statSync(audioPath).size / 1024 / 1024;

  const prompt = `You are an accurate speech-to-text transcriber.
Transcribe the ENTIRE audio faithfully. Rules:
- Include ALL spoken content, omit nothing
- Label speakers as "Speaker 1:", "Speaker 2:", etc. if distinguishable
- Transcribe in Vietnamese if the content is Vietnamese
- Use [inaudible] for unclear parts
- Do NOT summarize — full verbatim transcription only
Return ONLY the transcript.`;

  let result;
  if (fileSizeMB <= MAX_INLINE_SIZE_MB) {
    console.log(`  📤 Gemini inline (${fileSizeMB.toFixed(1)} MB)...`);
    const base64 = readFileSync(audioPath).toString('base64');
    result = await model.generateContent({
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/mpeg', data: base64 } }, { text: prompt }] }],
      generationConfig: { maxOutputTokens: 8192, temperature: 0.1 },
    });
  } else {
    console.log(`  📤 Gemini Files API (${fileSizeMB.toFixed(1)} MB)...`);
    const { GoogleAIFileManager } = await import('@google/generative-ai/server');
    const fm = new GoogleAIFileManager(config.geminiApiKey);
    const up = await fm.uploadFile(audioPath, { mimeType: 'audio/mpeg', displayName: basename(audioPath) });
    result = await model.generateContent({
      contents: [{ role: 'user', parts: [{ fileData: { mimeType: up.file.mimeType, fileUri: up.file.uri } }, { text: prompt }] }],
      generationConfig: { maxOutputTokens: 32768, temperature: 0.1 },
    });
  }

  const text = result.response.text()?.trim();
  if (!text) throw new Error('Gemini trả về rỗng');
  console.log(`  ✅ Gemini: ${text.length} ký tự`);
  return text;
}

// ─── Post-processing: hallucination removal ───────────────────────────────────

/**
 * Remove Whisper hallucinations that occur during silence/noise segments.
 * Common patterns: "dạ dạ dạ...", "cái cái cái...", "không phải không phải..."
 */
export function removeHallucinations(text: string): string {
  return text
    // Remove any word (2+ chars) repeated 3+ times consecutively
    .replace(/(\b\S{2,}\b)(\s+\1){2,}/g, '$1')
    // Remove lines that are ONLY filler sounds repeated
    .replace(/^(dạ|ừ|uh|hm|hừ|à|ờ|ừm)(\s+(dạ|ừ|uh|hm|hừ|à|ờ|ừm))*\s*$/gim, '')
    // Collapse excessive blank lines
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ─── Post-processing: Gemini cleanup + speaker diarization ────────────────────

const GEMINI_CHUNK = 5_000; // chars per Gemini call

const DIARIZE_PROMPT = `Bạn là chuyên gia xử lý transcript họp tiếng Việt. Xử lý đoạn transcript thô này qua 2 bước:

**Bước 1 — Dọn sạch:**
- Sửa từ nghe sai: "thanh tác" → "thanh toán", "xe phone" → "Xphone", "trả lót" → "trả góp", "hội sơ" → "hồ sơ", "đi động" → "Di Động"
- Xóa hoàn toàn các đoạn lặp vô nghĩa (giữ lại 1 từ): "dạ dạ dạ..." → "Dạ,", "cái cái cái..." → bỏ hẳn
- Bỏ các câu hoàn toàn không có nghĩa
- Thêm dấu câu và xuống dòng ở đầu lượt nói mới

**Bước 2 — Gán nhãn người nói:**
- Nếu nghe thấy tên: "Anh X nói...", "Em Y ơi", "Mình là Z" → dùng tên đó
- Dựa vào ngữ cảnh: người dùng "anh/tôi" vs "em/mình" để phân biệt
- Nếu không chắc → gán [Anh] hoặc [Em] theo vai vế
- Mỗi lượt nói trên 1 dòng riêng: "Tên: nội dung"

TRANSCRIPT THÔ:
---
{CHUNK}
---

Chỉ trả về transcript đã xử lý, không giải thích.`;

export async function geminiCleanupAndDiarize(rawTranscript: string): Promise<string> {
  const genAI = new GoogleGenerativeAI(config.geminiApiKey);
  const model = genAI.getGenerativeModel({ model: config.geminiModel });

  // Chunk the transcript
  const chunks: string[] = [];
  let start = 0;
  while (start < rawTranscript.length) {
    let end = Math.min(start + GEMINI_CHUNK, rawTranscript.length);
    if (end < rawTranscript.length) {
      const nl = rawTranscript.lastIndexOf('\n', end);
      if (nl > start) end = nl + 1;
    }
    chunks.push(rawTranscript.slice(start, end));
    start = end;
  }

  try {
    const results: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      console.log(`  ✨ Gemini diarize chunk ${i + 1}/${chunks.length}...`);
      const result = await model.generateContent({
        contents: [{
          role: 'user',
          parts: [{ text: DIARIZE_PROMPT.replace('{CHUNK}', chunks[i]) }],
        }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 8192 },
      });
      results.push(result.response.text().trim());
    }
    return results.join('\n');
  } catch (err) {
    console.error('[geminiCleanupAndDiarize] Error:', err);
    return rawTranscript; // fallback to raw
  }
}

// ─── Main entry ───────────────────────────────────────────────────────────────

/**
 * Transcribe an audio file.
 * Tries local Whisper engines first (mlx_whisper → PhoWhisper → large-v3),
 * falls back to Gemini API if none succeed.
 *
 * Post-processing (unless skipPostProcess=true):
 * 1. removeHallucinations() — strips repeated filler noise
 * 2. geminiCleanupAndDiarize() — fixes pronunciation + adds speaker labels
 */
export async function transcribeAudio(audioPath: string, skipPostProcess = false): Promise<string> {
  const fileMB = (statSync(audioPath).size / 1024 / 1024).toFixed(1);
  console.log(`  🎵 ${basename(audioPath)} (${fileMB} MB)`);

  const engines = buildEngines();

  let raw: string;
  if (engines.length === 0) {
    console.log(`  ℹ️  Không có Whisper CLI — dùng Gemini Flash`);
    raw = await transcribeWithGemini(audioPath);
  } else {
    raw = '';
    let success = false;
    for (const engine of engines) {
      try {
        raw = await runWhisperEngine(engine, audioPath);
        success = true;
        break;
      } catch (err) {
        console.warn(`  ⚠️  ${engine.label} thất bại: ${err instanceof Error ? err.message : err}`);
        console.log(`  🔄 Thử engine tiếp theo...`);
      }
    }
    if (!success) {
      console.log(`  ⚠️  Tất cả Whisper engines thất bại → fallback Gemini`);
      raw = await transcribeWithGemini(audioPath);
    }
  }

  if (skipPostProcess) return raw;

  // Step 1: strip hallucinations before sending to Gemini
  console.log(`  🧹 Xóa hallucinations (dạ dạ dạ... / cái cái cái...)...`);
  const deduped = removeHallucinations(raw);

  // Step 2: Gemini cleanup + speaker diarization
  console.log(`  🧠 Gemini: hiệu đính + nhận diện người nói...`);
  return await geminiCleanupAndDiarize(deduped);
}
