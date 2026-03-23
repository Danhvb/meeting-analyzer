#!/usr/bin/env node
import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join, basename, extname } from 'path';
import { config, validateConfig } from './config.js';
import { extractAudio, getFileType } from './extractor.js';
import { transcribeAudio } from './transcriber.js';
import { analyzeMeeting } from './analyzer.js';
import { formatMeetingReport } from './formatter.js';

const program = new Command();

program
  .name('meeting-analyzer')
  .description('Phân tích video/audio meeting → tạo Meeting Minutes & Action Plan')
  .version('1.0.0');

// ─── Command: analyze ────────────────────────────────────────────────────────
program
  .command('analyze')
  .description('Phân tích video/audio recording')
  .option('-i, --input <path>', 'Đường dẫn đến file video/audio (mp4, mp3, wav, ...)')
  .option('-t, --transcript <path>', 'Đường dẫn đến file transcript .txt (bỏ qua bước transcription)')
  .option('--title <title>', 'Tiêu đề cuộc họp', 'Meeting')
  .option('--date <date>', 'Ngày họp (YYYY-MM-DD)', new Date().toISOString().split('T')[0])
  .option('-o, --output <dir>', 'Thư mục output (mặc định theo .env)')
  .action(async (options) => {
    console.log(chalk.cyan.bold('\n🎙️  Meeting Analyzer'));
    console.log(chalk.gray('─'.repeat(50)));

    // Validate config
    validateConfig();

    if (!options.input && !options.transcript) {
      console.error(chalk.red('\n❌ Lỗi: Phải cung cấp --input hoặc --transcript\n'));
      console.log('Ví dụ:');
      console.log('  npm run analyze -- analyze --input ./meeting.mp4 --title "Sprint Planning"');
      console.log('  npm run analyze -- analyze --transcript ./transcript.txt --title "Team Sync"\n');
      process.exit(1);
    }

    let transcript: string;
    const spinner = ora();

    try {
      // Step 1: Get transcript
      if (options.transcript) {
        // Use existing transcript file
        if (!existsSync(options.transcript)) {
          throw new Error(`File transcript không tồn tại: ${options.transcript}`);
        }
        transcript = readFileSync(options.transcript, 'utf-8');
        console.log(chalk.green(`✅ Đã đọc transcript (${transcript.length} ký tự)`));
      } else {
        // Extract audio if video, then transcribe
        console.log(chalk.bold('\n📹 Bước 1: Chuẩn bị audio'));
        spinner.start('Đang kiểm tra file...');
        
        const fileType = getFileType(options.input);
        if (fileType === 'unknown') {
          spinner.fail(`Định dạng file không được hỗ trợ: ${extname(options.input)}`);
          process.exit(1);
        }
        spinner.stop();

        const audioPath = await extractAudio(options.input);

        console.log(chalk.bold('\n🎵 Bước 2: Transcription'));
        spinner.start('Đang gửi audio lên Gemini...');
        spinner.stop();
        transcript = await transcribeAudio(audioPath);

        // Save transcript for reference
        const outputDir = getOutputDir(options.title, options.date, options.output);
        mkdirSync(outputDir, { recursive: true });
        const transcriptPath = join(outputDir, 'transcript.txt');
        writeFileSync(transcriptPath, transcript, 'utf-8');
        console.log(chalk.gray(`  💾 Transcript đã lưu: ${transcriptPath}`));
      }

      // Step 2: Analyze
      console.log(chalk.bold('\n🧠 Bước 3: Phân tích nội dung'));
      const analysis = await analyzeMeeting(transcript, options.title, options.date);

      // Step 3: Format & Save output
      console.log(chalk.bold('\n📝 Bước 4: Tạo tài liệu'));
      const outputDir = getOutputDir(options.title, options.date, options.output);
      mkdirSync(outputDir, { recursive: true });

      const reportContent = formatMeetingReport(analysis);

      const reportPath = join(outputDir, 'meeting-report.md');

      writeFileSync(reportPath, reportContent, 'utf-8');

      // Summary
      console.log(chalk.green.bold('\n✅ Hoàn tất!'));
      console.log(chalk.gray('─'.repeat(50)));
      console.log(`📁 Output: ${chalk.cyan(outputDir)}`);
      console.log(`  📄 ${chalk.white('meeting-report.md')} — Báo cáo đầy đủ + action items`);
      if (analysis.actionItems?.length > 0) {
        console.log(`\n📊 Tóm tắt:`);
        console.log(`  • ${chalk.yellow(analysis.actionItems.length)} action items`);
        console.log(`  • ${chalk.yellow(analysis.decisions?.length || 0)} quyết định`);
        console.log(`  • ${chalk.yellow(analysis.participants?.length || 0)} người tham gia`);
      }
      console.log('');

    } catch (err) {
      spinner.stop();
      console.error(chalk.red(`\n❌ Lỗi: ${err instanceof Error ? err.message : String(err)}\n`));
      process.exit(1);
    }
  });

// ─── Command: transcribe-only ─────────────────────────────────────────────────
program
  .command('transcribe')
  .description('Chỉ transcribe video/audio, chưa phân tích')
  .option('-i, --input <path>', 'Đường dẫn đến file video/audio')
  .option('-o, --output <path>', 'Đường dẫn file output .txt')
  .action(async (options) => {
    if (!options.input) {
      console.error(chalk.red('\n❌ Lỗi: Phải cung cấp --input\n'));
      process.exit(1);
    }

    validateConfig();

    console.log(chalk.cyan.bold('\n🎙️  Transcribe Only Mode'));
    const audioPath = await extractAudio(options.input);
    const transcript = await transcribeAudio(audioPath);

    const outputPath = options.output || `${basename(options.input, extname(options.input))}_transcript.txt`;
    writeFileSync(outputPath, transcript, 'utf-8');
    console.log(chalk.green(`\n✅ Transcript đã lưu: ${outputPath}`));
  });

// ─── Command: batch (folder) ──────────────────────────────────────────────────
program
  .command('batch')
  .description('Xử lý hàng loạt: scan folder → transcribe + analyze tất cả file audio/video')
  .option('-f, --folder <path>', 'Thư mục chứa các file audio/video')
  .option('-o, --output <dir>', 'Thư mục output (mặc định theo .env)')
  .option('--title-from-filename', 'Lấy tiêu đề meeting từ tên file', true)
  .action(async (options) => {
    if (!options.folder) {
      console.error(chalk.red('\n❌ Lỗi: Phải cung cấp --folder\n'));
      console.log('Ví dụ:');
      console.log('  npm run analyze -- batch --folder ./recordings/');
      process.exit(1);
    }

    validateConfig();

    const { readdirSync, existsSync: fsExists } = await import('fs');
    const { join: pJoin, extname: pExt, basename: pBase } = await import('path');

    if (!fsExists(options.folder)) {
      console.error(chalk.red(`\n❌ Folder không tồn tại: ${options.folder}\n`));
      process.exit(1);
    }

    const SUPPORTED = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.flv', '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'];
    const files = readdirSync(options.folder)
      .filter(f => SUPPORTED.includes(pExt(f).toLowerCase()))
      .map(f => pJoin(options.folder, f))
      .sort();

    if (files.length === 0) {
      console.error(chalk.red(`\n❌ Không tìm thấy file audio/video nào trong: ${options.folder}\n`));
      process.exit(1);
    }

    console.log(chalk.cyan.bold(`\n🎙️  Meeting Analyzer — Batch Mode`));
    console.log(chalk.gray('─'.repeat(50)));
    console.log(`📁 Folder: ${chalk.cyan(options.folder)}`);
    console.log(`📄 Tìm thấy ${chalk.yellow(files.length)} file:\n`);
    files.forEach((f, i) => console.log(`  ${i + 1}. ${pBase(f)}`));
    console.log('');

    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < files.length; i++) {
      const filePath = files[i];
      const fileName = pBase(filePath, pExt(filePath));
      const date = new Date().toISOString().split('T')[0];
      const title = fileName.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) || 'Meeting';

      console.log(chalk.cyan.bold(`\n[${i + 1}/${files.length}] ${pBase(filePath)}`));
      console.log(chalk.gray('─'.repeat(50)));

      const spinner = ora();
      try {
        // Step 1: Extract audio if needed
        const { extractAudio } = await import('./extractor.js');
        const audioPath = await extractAudio(filePath);

        // Step 2: Transcribe (Whisper auto-detected, fallback Gemini)
        console.log(chalk.bold('\n🎵 Transcribe'));
        const transcript = await transcribeAudio(audioPath);

        // Step 3: Analyze
        console.log(chalk.bold('\n🧠 Phân tích'));
        const analysis = await analyzeMeeting(transcript, title, date);

        // Step 4: Save output
        const outputDir = getOutputDir(title, date, options.output);
        mkdirSync(outputDir, { recursive: true });

        const transcriptPath = join(outputDir, 'transcript.txt');
        const reportPath = join(outputDir, 'meeting-report.md');

        writeFileSync(transcriptPath, transcript, 'utf-8');
        writeFileSync(reportPath, formatMeetingReport(analysis), 'utf-8');

        console.log(chalk.green(`\n✅ Xong! → ${chalk.cyan(outputDir)}`));
        successCount++;
      } catch (err) {
        spinner.stop();
        console.error(chalk.red(`\n❌ Lỗi xử lý ${pBase(filePath)}: ${err instanceof Error ? err.message : String(err)}`));
        failCount++;
      }
    }

    console.log(chalk.gray('\n' + '─'.repeat(50)));
    console.log(chalk.green.bold(`\n✅ Batch hoàn tất: ${successCount}/${files.length} file thành công`));
    if (failCount > 0) console.log(chalk.yellow(`⚠️  ${failCount} file thất bại`));
    console.log('');
  });

// ─── Helpers ──────────────────────────────────────────────────────────────────
function getOutputDir(title: string, date: string, customOutput?: string): string {
  if (customOutput) return customOutput;
  const slug = title.toLowerCase().replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF]+/g, '-').replace(/^-|-$/g, '');
  return join(config.outputPath, `${date}_${slug}`);
}

// ─── Run ──────────────────────────────────────────────────────────────────────
program.parse(process.argv);

// Show help if no command given
if (process.argv.length < 3) {
  program.outputHelp();
}
