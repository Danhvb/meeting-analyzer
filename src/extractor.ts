import { spawn } from 'child_process';
import { existsSync, mkdirSync, createReadStream, statSync } from 'fs';
import { extname, basename, join, dirname } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Supported file types
const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.flv'];
const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'];

/**
 * Check if input file is video or audio
 */
export function getFileType(inputPath: string): 'video' | 'audio' | 'unknown' {
  const ext = extname(inputPath).toLowerCase();
  if (VIDEO_EXTENSIONS.includes(ext)) return 'video';
  if (AUDIO_EXTENSIONS.includes(ext)) return 'audio';
  return 'unknown';
}

/**
 * Extract audio from video file, returns path to extracted audio file
 */
export async function extractAudio(videoPath: string): Promise<string> {
  if (!existsSync(videoPath)) {
    throw new Error(`File không tồn tại: ${videoPath}`);
  }

  const fileType = getFileType(videoPath);
  if (fileType === 'audio') {
    // Already audio, no extraction needed
    return videoPath;
  }
  if (fileType === 'unknown') {
    throw new Error(`Định dạng file không được hỗ trợ: ${extname(videoPath)}`);
  }

  // Find ffmpeg: try ffmpeg-static first, fallback to system ffmpeg
  let ffmpegPath: string;
  try {
    const { default: ffmpegStatic } = await import('ffmpeg-static');
    ffmpegPath = typeof ffmpegStatic === 'string' ? ffmpegStatic : 'ffmpeg';
  } catch {
    ffmpegPath = 'ffmpeg'; // fallback to system ffmpeg
  }

  // Create temp directory for audio output
  const tempDir = join(tmpdir(), 'meeting-analyzer');
  if (!existsSync(tempDir)) mkdirSync(tempDir, { recursive: true });

  const audioOutputPath = join(tempDir, `${basename(videoPath, extname(videoPath))}.mp3`);

  console.log(`  📹 Đang extract audio từ video...`);

  return new Promise((resolve, reject) => {
    const args = [
      '-i', videoPath,
      '-vn',                    // no video
      '-acodec', 'libmp3lame', // mp3 codec
      '-ar', '16000',          // 16kHz sample rate (good for speech)
      '-ac', '1',              // mono
      '-q:a', '4',             // quality
      '-y',                    // overwrite output
      audioOutputPath,
    ];

    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    proc.on('close', (code) => {
      if (code === 0 && existsSync(audioOutputPath)) {
        const sizeMB = (statSync(audioOutputPath).size / 1024 / 1024).toFixed(1);
        console.log(`  ✅ Audio extracted: ${audioOutputPath} (${sizeMB} MB)`);
        resolve(audioOutputPath);
      } else {
        reject(new Error(`ffmpeg exit với code ${code}. Hãy đảm bảo ffmpeg đã được cài đặt.`));
      }
    });

    proc.on('error', (err) => {
      reject(new Error(`Không thể chạy ffmpeg: ${err.message}. Cài đặt: brew install ffmpeg`));
    });
  });
}

/**
 * Get audio file size in MB
 */
export function getFileSizeMB(filePath: string): number {
  return statSync(filePath).size / 1024 / 1024;
}
