/**
 * recorder.ts — Mic audio capture via sox CLI
 *
 * Records microphone audio in 10-second WAV chunks.
 * Each chunk is emitted via onChunkReady callback for transcription.
 *
 * Requirements: brew install sox
 */

import { spawn, ChildProcess } from 'child_process';
import { mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import { execSync } from 'child_process';

export type ChunkReadyCallback = (chunkPath: string, chunkIndex: number) => void;

// ─── sox availability check ───────────────────────────────────────────────────

export function isSoxAvailable(): boolean {
  try {
    execSync('which sox', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// ─── Recorder class ───────────────────────────────────────────────────────────

export class MicRecorder {
  private proc: ChildProcess | null = null;
  private chunkIndex = 0;
  private chunkTimer: NodeJS.Timeout | null = null;
  private isRecording = false;

  constructor(
    private readonly chunkDir: string,
    private readonly chunkSeconds = 10,
    private readonly onChunkReady: ChunkReadyCallback,
  ) {
    mkdirSync(chunkDir, { recursive: true });
  }

  /** Start recording. Returns the path to the current chunk being recorded. */
  start(): string {
    if (this.isRecording) throw new Error('Already recording');
    this.isRecording = true;
    this.chunkIndex = 0;
    this._startChunk();
    return this.chunkDir;
  }

  /**
   * Stop recording. Kills current sox process and flushes whatever was recorded.
   * Returns the path to the last chunk (may be partial — still usable).
   */
  stop(): string | null {
    this.isRecording = false;
    if (this.chunkTimer) {
      clearTimeout(this.chunkTimer);
      this.chunkTimer = null;
    }
    const lastChunkPath = this._currentChunkPath();
    if (this.proc) {
      this.proc.kill('SIGTERM');
      this.proc = null;
    }
    // Emit the last partial chunk if it exists
    if (existsSync(lastChunkPath)) {
      this.onChunkReady(lastChunkPath, this.chunkIndex);
    }
    return lastChunkPath;
  }

  private _currentChunkPath(): string {
    return join(this.chunkDir, `chunk_${String(this.chunkIndex).padStart(4, '0')}.wav`);
  }

  private _startChunk() {
    if (!this.isRecording) return;

    const outPath = this._currentChunkPath();

    // sox args: record from default mic, mono, 16kHz, 16-bit signed PCM
    const proc = spawn('sox', [
      '-d',                  // input: default audio device (mic)
      '-r', '16000',         // sample rate: 16kHz (optimal for Whisper)
      '-c', '1',             // mono channel
      '-b', '16',            // 16-bit depth
      '-e', 'signed-integer',
      outPath,               // output file
      'trim', '0', String(this.chunkSeconds), // record exactly N seconds
    ]);
    this.proc = proc;

    proc.on('close', () => {
      if (!this.isRecording) return;
      // Chunk finished recording — emit it
      if (existsSync(outPath)) {
        const idx = this.chunkIndex;
        this.chunkIndex++;
        this.onChunkReady(outPath, idx);
      }
      // Start next chunk immediately
      this._startChunk();
    });

    proc.on('error', (err) => {
      // sox not found or device error — stop gracefully
      console.error(`[recorder] sox error: ${err.message}`);
      this.isRecording = false;
    });
  }
}
