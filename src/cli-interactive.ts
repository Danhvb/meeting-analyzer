#!/usr/bin/env node
/**
 * Interactive CLI for Meeting Analyzer
 * Run: npm run chat
 *
 * Modes:
 *  - gemini : full pipeline (transcribe → cleanup → diarize → analyze → save)
 *  - ide    : transcribe + basic cleanup → tạo ide-prompt.md để paste vào AI assistant
 */

import * as readline from 'readline';
import chalk from 'chalk';
import ora from 'ora';
import {
  mkdirSync, writeFileSync, existsSync,
  readFileSync, readdirSync,
} from 'fs';
import { join, extname, basename } from 'path';
import { config } from './config.js';
import { extractAudio } from './extractor.js';
import { analyzeMeeting, type MeetingAnalysis } from './analyzer.js';
import { formatMeetingReport } from './formatter.js';
import { cleanTranscript, diarizeTranscript } from './postprocessor.js';
import { removeHallucinations } from './transcriber.js';
import { spawn } from 'child_process';
import { tmpdir } from 'os';

type Provider = 'gemini' | 'ide';

// ─── Readline helpers ─────────────────────────────────────────────────────────

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function ask(question: string, defaultValue = ''): Promise<string> {
  return new Promise(resolve => {
    const hint = defaultValue ? chalk.gray(` (mặc định: ${defaultValue})`) : '';
    rl.question(`  ${chalk.cyan('?')} ${question}${hint}: `, answer => {
      resolve(answer.trim() || defaultValue);
    });
  });
}

function askRequired(question: string): Promise<string> {
  return new Promise(resolve => {
    const tryAsk = () => {
      rl.question(`  ${chalk.cyan('?')} ${question}: `, answer => {
        const val = answer.trim().replace(/^['"]+|['"]+$/g, '');
        if (val) resolve(val);
        else {
          console.log(chalk.yellow('  ⚠️  Vui lòng nhập thông tin này.'));
          tryAsk();
        }
      });
    };
    tryAsk();
  });
}

// ─── Step Tracker ─────────────────────────────────────────────────────────────

class StepTracker {
  private step = 0;

  constructor(private readonly total: number) {}

  begin(icon: string, label: string): () => string {
    this.step++;
    const t0 = Date.now();
    console.log(
      `\n${chalk.bold.cyan(`[${this.step}/${this.total}]`)} ${icon}  ${chalk.bold(label)}`,
    );
    return () => {
      const s = Math.floor((Date.now() - t0) / 1000);
      return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
    };
  }

  rerun(icon: string, label: string): () => string {
    const t0 = Date.now();
    console.log(`\n${chalk.bold.cyan(`[${this.step}/${this.total}]`)} ${icon}  ${chalk.bold(label)} ${chalk.gray('(lần thử lại)')}`);
    return () => {
      const s = Math.floor((Date.now() - t0) / 1000);
      return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
    };
  }

  ok(msg: string, elapsed: string) {
    console.log(`  ${chalk.green('✅')} ${msg} ${chalk.gray(`(${elapsed})`)}`);
  }

  skip(msg: string) {
    console.log(`  ${chalk.yellow('⏭️ ')} ${msg}`);
  }

  warn(msg: string) {
    console.log(`  ${chalk.yellow('⚠️ ')} ${msg}`);
  }
}

// ─── Diarization: Preview & Confirm ──────────────────────────────────────────

async function previewAndConfirmDiarization(diarized: string): Promise<boolean> {
  const preview = diarized.split('\n').filter(l => l.trim()).slice(0, 15);
  console.log(chalk.gray(`\n  ┌── Preview (${preview.length} dòng đầu) `) + chalk.gray('─'.repeat(28)));
  preview.forEach(line => {
    const truncated = line.length > 72 ? line.slice(0, 72) + chalk.gray('…') : line;
    console.log('  │  ' + chalk.white(truncated));
  });
  console.log(chalk.gray('  └' + '─'.repeat(48)));

  const ans = await ask('Nhãn người nói hợp lý chưa? (Y = tiếp tục / n = bỏ qua nhãn)', 'y');
  return ans.toLowerCase() !== 'n';
}

// ─── Review Analysis Before Saving ───────────────────────────────────────────

async function reviewAnalysis(analysis: MeetingAnalysis): Promise<'save' | 'cancel' | 'retry'> {
  const sep = chalk.gray('─'.repeat(54));
  console.log(`\n${sep}`);
  console.log(chalk.bold.white('\n  📊 Kết quả phân tích\n'));

  if (analysis.participants?.length > 0) {
    console.log(chalk.dim('  👥 Người tham gia:'));
    analysis.participants.forEach(p => console.log(`     • ${chalk.white(p)}`));
    console.log('');
  }

  if (analysis.decisions?.length > 0) {
    console.log(chalk.dim(`  ✅ Quyết định (${analysis.decisions.length}):`));
    analysis.decisions.slice(0, 5).forEach((d, i) => {
      const text = d.length > 65 ? d.slice(0, 65) + '…' : d;
      console.log(`     ${i + 1}. ${chalk.white(text)}`);
    });
    if (analysis.decisions.length > 5)
      console.log(chalk.gray(`     ... và ${analysis.decisions.length - 5} quyết định khác`));
    console.log('');
  }

  if (analysis.actionItems?.length > 0) {
    console.log(chalk.dim(`  🎯 Action Items (${analysis.actionItems.length}):`));
    analysis.actionItems.slice(0, 6).forEach((item, i) => {
      const icon = item.priority === 'Cao' ? '🔴' : item.priority === 'Trung bình' ? '🟡' : '🟢';
      const owner = item.owner !== 'Chưa xác định'
        ? chalk.cyan(item.owner) : chalk.gray('Chưa xác định');
      const dl = item.deadline !== 'Chưa xác định'
        ? chalk.yellow(item.deadline) : chalk.gray('Chưa xác định');
      const task = item.task.length > 52 ? item.task.slice(0, 52) + '…' : item.task;
      console.log(`     ${i + 1}. ${icon} ${chalk.white(task)}`);
      console.log(`        ${chalk.dim('→')} ${owner}  ${chalk.dim('HSD:')} ${dl}`);
    });
    if (analysis.actionItems.length > 6)
      console.log(chalk.gray(`     ... và ${analysis.actionItems.length - 6} items khác`));
    console.log('');
  }

  console.log(sep);
  const ans = await ask('Lưu kết quả? (Y = lưu / n = hủy / r = phân tích lại)', 'y');
  const a = ans.toLowerCase();
  if (a === 'n') return 'cancel';
  if (a === 'r') return 'retry';
  return 'save';
}

// ─── IDE Prompt Generator ─────────────────────────────────────────────────────

function generateIDEPrompt(
  title: string,
  date: string,
  participants: string,
  transcript: string,
): string {
  const ts = new Date().toLocaleString('vi-VN');
  return `# 📋 Meeting Analyzer — Prompt cho AI Assistant

> **Hướng dẫn:** Copy **toàn bộ** nội dung file này, paste vào AI assistant của bạn
> (Claude, ChatGPT, Gemini, Cursor Chat, GitHub Copilot Chat, hoặc bất kỳ IDE AI nào)
> để phân tích cuộc họp và tạo tài liệu.

---

## Thông tin cuộc họp

| Trường | Giá trị |
|--------|---------|
| Tiêu đề | ${title} |
| Ngày họp | ${date} |
| Người tham gia | ${participants || 'Không xác định'} |

---

## Yêu cầu phân tích

Bạn là chuyên gia phân tích biên bản họp. Dựa vào transcript bên dưới,
hãy tạo ra **1 tài liệu Báo Cáo Cuộc Họp** (\`meeting-report.md\`) bằng tiếng Việt với cấu trúc:

- Bảng thông tin cơ bản (tiêu đề, ngày, người tham gia, thời lượng ước tính)
- Tóm tắt nội dung (2–3 câu)
- Các chủ đề thảo luận chính + điểm quan trọng
- Quyết định đã được thống nhất
- Action Items:
  - Phân nhóm theo ưu tiên: 🔴 Cao / 🟡 Trung bình / 🟢 Thấp
  - Mỗi item: checkbox \`- [ ] task — 👤 người phụ trách — 📅 deadline\`
  - Bảng tổng hợp ở cuối

**Lưu ý:**
- Liệt kê ĐẦY ĐỦ tất cả action items, kể cả những việc nhỏ
- Nếu không xác định được người phụ trách hoặc deadline → ghi "Chưa xác định"
- Nếu transcript có nhãn người nói (**Tên**: nội dung), hãy dùng thông tin đó

---

## Transcript cuộc họp

\`\`\`
${transcript}
\`\`\`

---

*File được tạo bởi Meeting Analyzer lúc ${ts}*
`;
}

// ─── Whisper detection ────────────────────────────────────────────────────────

async function detectWhisper() {
  const { execSync } = await import('child_process');
  const tryCmd = (cmd: string) => {
    try { execSync(`which ${cmd}`, { stdio: 'ignore' }); return true; } catch { return false; }
  };

  if (tryCmd('mlx_whisper')) {
    return {
      cmd: 'mlx_whisper',
      label: 'mlx_whisper (Apple Silicon, nhanh)',
      args: (a: string, o: string) => [
        a, '--model', 'mlx-community/whisper-large-v3-turbo',
        '--language', 'vi', '--output-dir', o,
        '--output-format', 'txt', '--verbose', 'False',
      ],
    };
  }

  const scriptPath = join(process.cwd(), 'src', 'phowhisper_run.py');
  if (existsSync(scriptPath) && tryCmd('python3')) {
    try {
      execSync('python3 -c "from transformers import pipeline; import torch"',
        { stdio: 'ignore', timeout: 10000 });
      return {
        cmd: 'python3',
        label: 'PhoWhisper (tiếng Việt, cần ~6GB RAM)',
        isPhoWhisper: true,
        args: (a: string, o: string) => [scriptPath, a, o, 'large'],
      };
    } catch { /* fall through */ }
  }

  if (tryCmd('whisper')) {
    return {
      cmd: 'whisper',
      label: 'OpenAI Whisper CLI',
      args: (a: string, o: string) => [
        a, '--language', 'vi', '--output_dir', o,
        '--output_format', 'txt', '--verbose', 'False',
      ],
    };
  }
  return null;
}

// ─── Run Whisper subprocess ───────────────────────────────────────────────────

function runWhisper(
  engine: NonNullable<Awaited<ReturnType<typeof detectWhisper>>>,
  audioPath: string,
  outDir: string,
  onLine: (l: string) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = engine.args(audioPath, outDir);
    const proc = spawn(engine.cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const liveLines: string[] = [];
    let buf = '';

    proc.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString();
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const l of parts) {
        const clean = l.replace(/^\[[\d:,.\s\-–>]+\]\s*/g, '').trim();
        if (clean && !clean.startsWith('[PhoWhisper]')) { liveLines.push(clean); onLine(clean); }
      }
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (line && !line.includes('%|') && !line.startsWith('/') &&
        !line.startsWith('[PhoWhisper]') && !line.includes('Warning') &&
        !line.includes('UserWarning') && !line.includes('Args:')) {
        const clean = line.replace(/^\[[\d:,.\s\-–>]+\]\s*/g, '').trim();
        if (clean && clean.length > 2) onLine(clean);
      }
    });

    proc.on('close', code => {
      if (code !== 0) return reject(new Error(`Exit code ${code}`));
      const txtFiles = readdirSync(outDir).filter(f => f.endsWith('.txt'));
      if (txtFiles.length > 0) {
        const content = readFileSync(join(outDir, txtFiles[0]), 'utf-8').trim();
        if (content) return resolve(content);
      }
      resolve(liveLines.join('\n'));
    });

    proc.on('error', err => reject(err));
  });
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const hasApiKey = !!(config.geminiApiKey && config.geminiApiKey !== 'your_gemini_api_key_here');

  // ── Header ────────────────────────────────────────────────────────────────
  console.log(chalk.cyan.bold('\n🎙️  Meeting Analyzer — Interactive Mode'));
  console.log(chalk.gray('─'.repeat(54)));

  if (!hasApiKey) {
    console.log(chalk.yellow('\n  ⚠️  Không tìm thấy GEMINI_API_KEY'));
    console.log(chalk.gray('  → Chạy ở IDE Mode: chỉ transcribe, tạo prompt file để'));
    console.log(chalk.gray('    paste vào Claude / ChatGPT / Cursor / IDE chat của bạn\n'));
  } else {
    console.log(chalk.gray('  Trả lời các câu hỏi bên dưới, Enter để dùng mặc định\n'));
  }

  // ── Gather info ───────────────────────────────────────────────────────────
  const today = new Date().toISOString().split('T')[0];
  const title        = await ask('Tên cuộc họp', 'Meeting');
  const date         = await ask('Ngày họp (YYYY-MM-DD)', today);
  const participants = await ask('Người tham gia (cách nhau bằng dấu phẩy)', '');

  // ── Provider selection ────────────────────────────────────────────────────
  let provider: Provider = hasApiKey ? 'gemini' : 'ide';
  if (hasApiKey) {
    const ans = await ask(
      'Chế độ phân tích? (Y = Gemini API / n = IDE Mode — tạo prompt file)',
      'y',
    );
    if (ans.toLowerCase() === 'n') provider = 'ide';
  }

  if (provider === 'ide') {
    console.log(chalk.cyan(
      '\n  💡 IDE Mode: Sẽ tạo file ide-prompt.md để bạn paste vào AI assistant',
    ));
  }

  // ── File path ─────────────────────────────────────────────────────────────
  console.log('');
  console.log(chalk.gray('  Paste đường dẫn file (mp3, mp4, wav, txt...) rồi Enter'));
  console.log(chalk.gray('  💡 macOS: chuột phải file → "Copy as Pathname"\n'));
  const rawPath  = await askRequired('Đường dẫn file');
  const inputPath = rawPath.replace(/^['"]+|['"]+$/g, '').trim();

  if (!existsSync(inputPath)) {
    console.error(chalk.red(`\n❌ File không tồn tại: ${inputPath}\n`));
    rl.close();
    process.exit(1);
  }

  // ── Setup output dir ──────────────────────────────────────────────────────
  const slug       = title.replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF]+/g, '-').replace(/^-|-$/g, '');
  const sessionDir = join(process.cwd(), 'outputs', `${date}_${slug}`);
  mkdirSync(sessionDir, { recursive: true });

  const ext     = extname(inputPath).toLowerCase();
  const isAudio = ext !== '.txt';

  // Step counts:
  // gemini + audio : extract(1) transcribe(2) cleanup(3) diarize(4) analyze(5) save(6)
  // gemini + txt   : read(1) cleanup(2) diarize(3) analyze(4) save(5)
  // ide    + audio : extract(1) transcribe(2) cleanup(3) prompt(4)
  // ide    + txt   : read(1) prompt(2)
  const totalSteps = provider === 'ide'
    ? (isAudio ? 4 : 2)
    : (isAudio ? 6 : 5);

  const steps = new StepTracker(totalSteps);

  console.log(chalk.gray('\n' + '─'.repeat(54)));

  // ── Step: Get transcript ──────────────────────────────────────────────────
  let transcript = '';

  if (!isAudio) {
    const elapsed = steps.begin('📄', 'Đọc file transcript');
    transcript = readFileSync(inputPath, 'utf-8');
    steps.ok(`${transcript.length} ký tự`, elapsed());
  } else {
    // Extract audio
    {
      const elapsed = steps.begin('📹', 'Trích xuất audio');
      const spinner = ora({ text: 'ffmpeg đang xử lý...', indent: 4 }).start();
      const audioPath = await extractAudio(inputPath);
      spinner.stop();
      steps.ok('Audio sẵn sàng', elapsed());

      // Transcribe
      const elapsed2 = steps.begin('🎙️ ', 'Transcription');
      const engine = await detectWhisper();

      if (!engine) {
        if (provider === 'ide') {
          console.error(chalk.red(
            '\n❌ IDE Mode cần Whisper để transcribe (không có Gemini fallback).'
            + '\n   Cài: pip install mlx-whisper\n',
          ));
          rl.close();
          process.exit(1);
        }
        console.log(chalk.gray('    Không có Whisper → dùng Gemini để transcribe...'));
        const { transcribeAudio } = await import('./transcriber.js');
        transcript = await transcribeAudio(audioPath, true); // skipPostProcess=true
      } else {
        console.log(chalk.gray(`    Engine: ${engine.label}`));
        const outDir = join(tmpdir(), `ma-whisper-${Date.now()}`);
        mkdirSync(outDir, { recursive: true });
        let segCount = 0;
        transcript = await runWhisper(engine, audioPath, outDir, line => {
          segCount++;
          process.stdout.write(
            chalk.gray(`    [seg ${segCount}] ${line.slice(0, 72)}${line.length > 72 ? '…' : ''}\n`),
          );
        });
      }

      // Save raw transcript for user review
      writeFileSync(join(sessionDir, 'transcript_raw.txt'), transcript, 'utf-8');
      steps.ok(`${transcript.split('\n').length} dòng`, elapsed2());
    }
  }

  // ── IDE Mode: basic cleanup → generate prompt ─────────────────────────────
  if (provider === 'ide') {
    {
      const elapsed = steps.begin('🧹', 'Làm sạch cơ bản');
      const cleaned = removeHallucinations(transcript);
      steps.ok(`${cleaned.split('\n').length} dòng`, elapsed());
      transcript = cleaned;
    }

    {
      const elapsed = steps.begin('📋', 'Tạo file prompt cho AI assistant');
      const promptContent = generateIDEPrompt(title, date, participants, transcript);
      const promptPath = join(sessionDir, 'ide-prompt.md');
      writeFileSync(promptPath, promptContent, 'utf-8');
      // Also save final transcript
      writeFileSync(join(sessionDir, 'transcript.txt'), transcript, 'utf-8');
      steps.ok('ide-prompt.md đã tạo', elapsed());
    }

    rl.close();
    console.log(chalk.green.bold('\n✅ Hoàn tất! (IDE Mode)'));
    console.log(chalk.gray('─'.repeat(54)));
    console.log(`📁 Output: ${chalk.cyan(sessionDir)}`);
    if (isAudio) {
      console.log(`  📄 ${chalk.white('transcript_raw.txt')}   — Transcript thô từ Whisper (để review)`);
    }
    console.log(`  📄 ${chalk.white('transcript.txt')}       — Transcript sau cleanup`);
    console.log(`  📋 ${chalk.yellow.bold('ide-prompt.md')}        — Prompt sẵn sàng để paste vào AI`);
    console.log('');
    console.log(chalk.cyan.bold('  💡 Bước tiếp theo:'));
    console.log(`  ${chalk.white('1.')} Mở file ${chalk.yellow('ide-prompt.md')}`);
    console.log(`  ${chalk.white('2.')} Copy toàn bộ nội dung (Cmd+A → Cmd+C)`);
    console.log(`  ${chalk.white('3.')} Paste vào ${chalk.cyan('Claude / ChatGPT / Cursor / IDE chat')} của bạn`);
    console.log(`  ${chalk.white('4.')} Lưu kết quả AI trả về thành ${chalk.white('meeting-report.md')}`);
    console.log('');
    return;
  }

  // ── Gemini Mode ───────────────────────────────────────────────────────────

  // Step: Cleanup
  let cleanedTranscript = transcript;
  {
    const elapsed = steps.begin('🧹', 'Làm sạch transcript (Gemini)');
    const spinner = ora({ text: 'Đang loại bỏ lặp từ và filler words...', indent: 4 }).start();
    try {
      cleanedTranscript = await cleanTranscript(transcript);
      spinner.stop();
      steps.ok(`${cleanedTranscript.split('\n').length} dòng`, elapsed());
    } catch (err) {
      spinner.stop();
      steps.warn(`Bỏ qua cleanup (${err instanceof Error ? err.message : String(err)}), dùng transcript thô`);
    }
  }

  // Step: Diarization
  let diarizedTranscript = cleanedTranscript;
  const participantList = participants
    ? participants.split(',').map(p => p.trim()).filter(Boolean)
    : [];
  {
    const elapsed = steps.begin('🎤', 'Nhận diện người nói');
    const spinner = ora({ text: 'Đang phân tích...', indent: 4 }).start();
    try {
      const result = await diarizeTranscript(cleanedTranscript, participantList);
      spinner.stop();
      steps.ok('Nhận diện xong', elapsed());

      const confirmed = await previewAndConfirmDiarization(result);
      if (confirmed) {
        diarizedTranscript = result;
      } else {
        steps.skip('Bỏ qua diarization theo yêu cầu');
      }
    } catch (err) {
      spinner.stop();
      steps.warn(`Bỏ qua diarization (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  const participantNote = participants ? `[Người tham gia: ${participants}]\n\n` : '';
  const fullTranscript  = participantNote + diarizedTranscript;

  // Save final transcript
  writeFileSync(join(sessionDir, 'transcript.txt'), fullTranscript, 'utf-8');

  // Step: Analyze (có thể retry)
  let analysis!: MeetingAnalysis;
  let isRetry = false;
  while (true) {
    const elapsed = isRetry
      ? steps.rerun('🧠', 'Gemini phân tích nội dung')
      : steps.begin('🧠', 'Gemini phân tích nội dung');

    const spinner = ora({ text: 'Đang phân tích...', indent: 4 }).start();
    try {
      analysis = await analyzeMeeting(fullTranscript, title, date);
      spinner.stop();
      steps.ok(
        `${analysis.actionItems?.length || 0} action items · ${analysis.decisions?.length || 0} quyết định`,
        elapsed(),
      );
    } catch (err) {
      spinner.stop();
      rl.close();
      throw err;
    }

    const decision = await reviewAnalysis(analysis);
    if (decision === 'cancel') {
      console.log(chalk.yellow('\n⚠️  Đã hủy. Transcript đã được lưu, có thể phân tích lại sau.\n'));
      rl.close();
      process.exit(0);
    }
    if (decision === 'retry') {
      console.log(chalk.cyan('\n🔄 Phân tích lại...\n'));
      isRetry = true;
      continue;
    }
    break;
  }

  // Step: Save
  {
    const elapsed = steps.begin('💾', 'Lưu tài liệu');
    const report = formatMeetingReport(analysis);
    writeFileSync(join(sessionDir, 'meeting-report.md'), report, 'utf-8');
    steps.ok('Đã lưu', elapsed());
  }

  // ── Done ──────────────────────────────────────────────────────────────────
  rl.close();
  console.log(chalk.green.bold('\n✅ Hoàn tất!'));
  console.log(chalk.gray('─'.repeat(54)));
  console.log(`📁 Output: ${chalk.cyan(sessionDir)}`);
  if (isAudio) {
    console.log(`  📄 ${chalk.white('transcript_raw.txt')}   — Transcript thô (để review)`);
  }
  console.log(`  📄 ${chalk.white('transcript.txt')}       — Transcript cuối (clean + diarized)`);
  console.log(`  📋 ${chalk.yellow.bold('meeting-report.md')}    — Báo cáo đầy đủ + action items`);

  if (analysis.actionItems?.length > 0) {
    console.log(`\n📊 Tóm tắt:`);
    console.log(`  • ${chalk.cyan(analysis.participants?.join(', ') || participants || 'N/A')}`);
    console.log(`  • ${chalk.yellow(analysis.actionItems.length)} action items`);
    console.log(`  • ${chalk.yellow(analysis.decisions?.length || 0)} quyết định`);
  }
  console.log('');
}

main().catch(err => {
  rl.close();
  console.error(chalk.red(`\n❌ Lỗi: ${err instanceof Error ? err.message : String(err)}\n`));
  process.exit(1);
});
