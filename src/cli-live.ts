#!/usr/bin/env node
/**
 * cli-live.ts — Live Meeting Transcript Mode
 * Run: npm run live
 *
 * Records mic audio in 10s chunks → transcribes each chunk with Whisper
 * → displays live transcript in terminal → on Ctrl+C runs post-processing
 */

import * as readline from 'readline';
import chalk from 'chalk';
import ora from 'ora';
import { mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync } from 'fs';
import { join, basename } from 'path';
import { tmpdir } from 'os';
import { spawn, execSync } from 'child_process';
import { config } from './config.js';
import { analyzeMeeting } from './analyzer.js';
import { formatMeetingReport } from './formatter.js';
import { cleanTranscript, diarizeTranscript } from './postprocessor.js';
import { removeHallucinations } from './transcriber.js';
import { MicRecorder, isSoxAvailable } from './recorder.js';

// ─── Readline helpers ─────────────────────────────────────────────────────────

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q: string, def = '') =>
  new Promise<string>(res => {
    const hint = def ? chalk.gray(` (mặc định: ${def})`) : '';
    rl.question(`  ${chalk.cyan('?')} ${q}${hint}: `, a => res(a.trim() || def));
  });

// ─── Whisper detection (same as cli-interactive) ──────────────────────────────

function detectWhisperSync() {
  const tryCmd = (cmd: string) => {
    try { execSync(`which ${cmd}`, { stdio: 'ignore' }); return true; } catch { return false; }
  };
  if (tryCmd('mlx_whisper')) {
    return {
      cmd: 'mlx_whisper',
      label: 'mlx_whisper (Apple Silicon)',
      args: (a: string, o: string) => [
        a, '--model', 'mlx-community/whisper-large-v3-turbo',
        '--language', process.env.WHISPER_LANGUAGE || 'vi',
        '--output-dir', o, '--output-format', 'txt', '--verbose', 'False',
      ],
    };
  }
  if (tryCmd('whisper')) {
    return {
      cmd: 'whisper',
      label: 'OpenAI Whisper CLI',
      args: (a: string, o: string) => [
        a, '--language', process.env.WHISPER_LANGUAGE || 'vi',
        '--output_dir', o, '--output_format', 'txt', '--verbose', 'False',
      ],
    };
  }
  return null;
}

// ─── Transcribe a WAV chunk ───────────────────────────────────────────────────

async function transcribeChunk(
  wavPath: string,
  engine: NonNullable<ReturnType<typeof detectWhisperSync>>,
): Promise<string> {
  const outDir = join(tmpdir(), `ma-live-${Date.now()}`);
  mkdirSync(outDir, { recursive: true });

  return new Promise((resolve) => {
    const args = engine.args(wavPath, outDir);
    const proc = spawn(engine.cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const lines: string[] = [];

    proc.stdout?.on('data', (d: Buffer) => {
      const clean = d.toString().replace(/^\[[\d:,.\s\->]+\]\s*/gm, '').trim();
      if (clean) lines.push(clean);
    });

    proc.on('close', () => {
      // Try reading output file first
      try {
        const txts = readdirSync(outDir).filter(f => f.endsWith('.txt'));
        if (txts.length > 0) {
          const content = readFileSync(join(outDir, txts[0]), 'utf-8').trim();
          if (content) return resolve(content);
        }
      } catch {}
      resolve(lines.join('\n'));
    });

    proc.on('error', () => resolve(''));
  });
}

// ─── Live display ─────────────────────────────────────────────────────────────

function formatElapsed(startMs: number): string {
  const s = Math.floor((Date.now() - startMs) / 1000);
  const m = Math.floor(s / 60);
  const ss = s % 60;
  return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function renderHeader(title: string, startMs: number) {
  process.stdout.write('\x1B[1;1H'); // Move cursor to top-left
  console.log(
    chalk.red.bold('🔴 LIVE') + '  ' +
    chalk.white.bold(title) + '  ' +
    chalk.gray(`[${formatElapsed(startMs)}]`) + '  ' +
    chalk.gray('Ctrl+C để dừng & lưu'),
  );
  console.log(chalk.gray('─'.repeat(60)));
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const hasApiKey = !!(config.geminiApiKey && config.geminiApiKey !== 'your_gemini_api_key_here');

  // ── Header ─────────────────────────────────────────────────────────────────
  console.log(chalk.cyan.bold('\n🎙️  Meeting Analyzer — Live Mode'));
  console.log(chalk.gray('─'.repeat(54)));

  // ── Check sox ──────────────────────────────────────────────────────────────
  if (!isSoxAvailable()) {
    console.error(chalk.red('\n❌ Live Mode cần sox để capture mic.'));
    console.log(chalk.yellow('  Cài đặt: ') + chalk.white('brew install sox'));
    rl.close();
    process.exit(1);
  }

  // ── Check Whisper ──────────────────────────────────────────────────────────
  const engine = detectWhisperSync();
  if (!engine) {
    console.error(chalk.red('\n❌ Live Mode cần Whisper để transcribe.'));
    console.log(chalk.yellow('  Cài đặt: ') + chalk.white('pip install mlx-whisper'));
    rl.close();
    process.exit(1);
  }

  console.log(chalk.gray(`  🎙️  Whisper engine: ${engine.label}`));
  console.log(chalk.gray('  Trả lời các câu hỏi bên dưới, Enter để dùng mặc định\n'));

  // ── Gather info ────────────────────────────────────────────────────────────
  const today = new Date().toISOString().split('T')[0];
  const title        = await ask('Tên cuộc họp', 'Meeting');
  const date         = await ask('Ngày họp (YYYY-MM-DD)', today);
  const participants = await ask('Người tham gia (cách nhau bằng dấu phẩy)', '');

  let provider: 'gemini' | 'ide' = hasApiKey ? 'gemini' : 'ide';
  if (hasApiKey) {
    const ans = await ask('Sau khi dừng: phân tích bằng Gemini? (Y = Gemini / n = IDE Mode)', 'y');
    if (ans.toLowerCase() === 'n') provider = 'ide';
  } else {
    console.log(chalk.gray('  → Không có GEMINI_API_KEY → IDE Mode (tạo prompt file sau khi dừng)'));
  }

  // Close readline BEFORE going into live mode so Ctrl+C works cleanly
  rl.close();

  // ── Setup session dir ──────────────────────────────────────────────────────
  const slug = title.replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF]+/g, '-').replace(/^-|-$/g, '');
  const sessionDir = join(process.cwd(), 'outputs', `${date}_${slug}`);
  mkdirSync(sessionDir, { recursive: true });

  const chunkDir = join(tmpdir(), `ma-live-chunks-${Date.now()}`);
  mkdirSync(chunkDir, { recursive: true });

  // ── Live display state ─────────────────────────────────────────────────────
  const liveLines: string[] = [];  // accumulated transcript lines
  const startMs = Date.now();
  let chunkQueue = Promise.resolve(); // serialize chunk processing

  // Clear screen and show header
  console.clear();
  renderHeader(title, startMs);
  console.log(chalk.gray('  ▌ Đang khởi động mic...'));

  // ── Ticker: refresh elapsed time every second ──────────────────────────────
  const ticker = setInterval(() => {
    if (liveLines.length > 0) {
      console.clear();
      renderHeader(title, startMs);
      // Show last N lines that fit in terminal
      const termRows = (process.stdout.rows || 30) - 5;
      const visibleLines = liveLines.slice(-termRows);
      visibleLines.forEach(l => console.log(chalk.white('  ' + l)));
      process.stdout.write(chalk.gray('\n  ▌ đang nghe...\n'));
    } else {
      // Just update header in place
      process.stdout.write('\x1B[1;1H');
      process.stdout.write(
        chalk.red.bold('🔴 LIVE') + '  ' +
        chalk.white.bold(title) + '  ' +
        chalk.gray(`[${formatElapsed(startMs)}]`) + '  ' +
        chalk.gray('Ctrl+C để dừng & lưu') + '\n',
      );
    }
  }, 1000);

  // ── Recorder ──────────────────────────────────────────────────────────────
  const recorder = new MicRecorder(chunkDir, 10, (chunkPath, chunkIdx) => {
    // Queue chunk processing (don't block recording)
    chunkQueue = chunkQueue.then(async () => {
      try {
        const raw = await transcribeChunk(chunkPath, engine);
        if (!raw.trim()) return;
        const cleaned = removeHallucinations(raw);
        if (!cleaned.trim()) return;
        const ts = `[${formatElapsed(startMs)}]`;
        const newLines = cleaned.split('\n').map(l => l.trim()).filter(Boolean);
        newLines.forEach(l => liveLines.push(`${chalk.gray(ts)} ${l}`));
      } catch {
        // Silently skip failed chunks
      }
    });
  });

  recorder.start();
  console.log(chalk.green('  ✅ Mic đang ghi âm — nói bình thường\n'));

  // ── Graceful shutdown on Ctrl+C ───────────────────────────────────────────
  process.on('SIGINT', async () => {
    clearInterval(ticker);
    recorder.stop();

    // Wait for current chunk processing to finish
    await chunkQueue;

    console.clear();
    console.log(chalk.cyan.bold('\n⏹️  Đã dừng ghi âm'));
    console.log(chalk.gray('─'.repeat(54)));

    // Strip chalk ANSI codes from transcript for file output
    const stripAnsi = (s: string) => s.replace(/\x1B\[[0-9;]*m/g, '');
    const rawTranscript = liveLines.map(l => stripAnsi(l)).join('\n');

    if (!rawTranscript.trim()) {
      console.log(chalk.yellow('  ⚠️  Không có nội dung để lưu'));
      process.exit(0);
    }

    // Save raw transcript
    writeFileSync(join(sessionDir, 'transcript_raw.txt'), rawTranscript, 'utf-8');
    console.log(chalk.green('  ✅ Đã lưu transcript_raw.txt'));

    // Clean up for further processing (strip timestamps)
    const cleanForProcess = liveLines
      .map(l => stripAnsi(l).replace(/^\[\d{2}:\d{2}\]\s*/, ''))
      .join('\n');

    if (provider === 'ide') {
      // IDE Mode: basic cleanup + save ide-prompt
      const cleaned = removeHallucinations(cleanForProcess);
      writeFileSync(join(sessionDir, 'transcript.txt'), cleaned, 'utf-8');

      const { generateIDEPrompt } = await import('./cli-interactive.js').catch(() => ({
        generateIDEPrompt: null,
      })) as any;

      // Inline IDE prompt since we can't easily import from cli-interactive
      const promptContent = `# 📋 ${title} — Live Transcript (IDE Mode)\n\n> Ngày: ${date}\n> Người tham gia: ${participants || 'Không xác định'}\n\n---\n\n## Yêu cầu phân tích\n\nPhân tích transcript bên dưới và tạo meeting-report.md với:\n- Tóm tắt, thảo luận chính, quyết định\n- Action items phân nhóm theo ưu tiên (🔴🟡🟢) với checkbox và bảng tổng hợp\n\n## Transcript\n\n\`\`\`\n${cleaned}\n\`\`\`\n\n---\n*Tạo bởi Meeting Analyzer Live Mode — ${new Date().toLocaleString('vi-VN')}*`;

      writeFileSync(join(sessionDir, 'ide-prompt.md'), promptContent, 'utf-8');
      console.log(chalk.green('  ✅ Đã lưu ide-prompt.md'));
    } else {
      // Gemini Mode: full pipeline
      console.log(chalk.cyan('\n🧹 Làm sạch transcript...'));
      let cleaned = removeHallucinations(cleanForProcess);
      try {
        cleaned = await cleanTranscript(cleaned);
      } catch { /* use regex-cleaned version */ }

      console.log(chalk.cyan('🎤 Nhận diện người nói...'));
      const participantList = participants ? participants.split(',').map(p => p.trim()) : [];
      let diarized = cleaned;
      try {
        diarized = await diarizeTranscript(cleaned, participantList);
      } catch { /* use cleaned version */ }

      const participantNote = participants ? `[Người tham gia: ${participants}]\n\n` : '';
      const fullTranscript = participantNote + diarized;
      writeFileSync(join(sessionDir, 'transcript.txt'), fullTranscript, 'utf-8');

      console.log(chalk.cyan('🧠 Gemini đang phân tích...'));
      const spinner = ora({ text: 'Đang phân tích nội dung...', indent: 2 }).start();
      try {
        const analysis = await analyzeMeeting(fullTranscript, title, date);
        spinner.stop();
        const report = formatMeetingReport(analysis);
        writeFileSync(join(sessionDir, 'meeting-report.md'), report, 'utf-8');
        console.log(chalk.green('  ✅ Đã lưu meeting-report.md'));
        console.log(chalk.gray(`     → ${analysis.actionItems?.length || 0} action items · ${analysis.decisions?.length || 0} quyết định`));
      } catch (err) {
        spinner.stop();
        console.log(chalk.yellow(`  ⚠️  Phân tích thất bại: ${err instanceof Error ? err.message : String(err)}`));
        console.log(chalk.gray('  → Bạn có thể dùng transcript.txt để phân tích thủ công'));
      }
    }

    console.log(chalk.green.bold('\n✅ Hoàn tất!'));
    console.log(chalk.gray('─'.repeat(54)));
    console.log(`📁 Output: ${chalk.cyan(sessionDir)}`);
    console.log(`  📄 ${chalk.white('transcript_raw.txt')}   — Live transcript thô`);
    console.log(`  📄 ${chalk.white('transcript.txt')}       — Transcript đã xử lý`);
    if (provider === 'gemini') {
      console.log(`  📋 ${chalk.yellow.bold('meeting-report.md')}    — Báo cáo đầy đủ + action items`);
    } else {
      console.log(`  📋 ${chalk.yellow.bold('ide-prompt.md')}        — Paste vào AI để phân tích`);
    }
    console.log('');
    process.exit(0);
  });
}

main().catch(err => {
  console.error(chalk.red(`\n❌ Lỗi: ${err instanceof Error ? err.message : String(err)}\n`));
  process.exit(1);
});
