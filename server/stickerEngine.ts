import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OptimizationConfig, StickerFraming } from './configStore.ts';

const execFileAsync = promisify(execFile);
const TMP_DIR = path.resolve(process.cwd(), 'tmp');
const FFMPEG_THREADS = String(Math.min(4, Math.max(2, os.cpus().length || 2)));

export interface StickerBuildOptions {
  inputPath: string;
  audioInputPath?: string;
  knownIsStaticImage?: boolean;
  framing: StickerFraming;
  withAudio: boolean;
  packName: string;
  packAuthor: string;
  optimization: OptimizationConfig;
  signal?: AbortSignal;
}

export interface StickerStageTimings {
  probeMs: number;
  encodeMs: number;
  exifMs: number;
  totalMs: number;
}

export interface StickerBuildResult {
  webpBuffer: Buffer;
  audioBuffer: Buffer | null;
  isAnimated: boolean;
  hasAudio: boolean;
  durationSec: number;
  webpBytes: number;
  audioBytes: number;
  processMs: number;
  framing: StickerFraming;
  stages: StickerStageTimings;
}

function ensureTmpDir(): void {
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  throw new Error(typeof reason === 'string' && reason ? reason : 'Operação cancelada por tempo limite.');
}

export function injectWhatsAppExif(webpBuffer: Buffer, packName: string, packAuthor: string): Buffer {
  if (webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF' || webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return webpBuffer;
  }

  const jsonPayload = Buffer.from(
    JSON.stringify({
      'sticker-pack-id': crypto.createHash('md5').update(`${packName}:${packAuthor}`).digest('hex'),
      'sticker-pack-name': packName || 'ZapSticker',
      'sticker-pack-publisher': packAuthor || 'Bot',
      emojis: ['🔥', '🎵'],
    }),
    'utf-8'
  );

  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  exifHeader.writeUInt32LE(jsonPayload.length, 14);
  const exifData = Buffer.concat([exifHeader, jsonPayload]);

  const chunks: Array<{ id: string; data: Buffer }> = [];
  let offset = 12;
  let vp8xIndex = -1;
  let isAnimated = false;
  let hasAlpha = false;

  while (offset + 8 <= webpBuffer.length) {
    const id = webpBuffer.subarray(offset, offset + 4).toString('ascii');
    const size = webpBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(dataStart + size, webpBuffer.length);
    const data = webpBuffer.subarray(dataStart, dataEnd);

    if (id === 'VP8X') {
      vp8xIndex = chunks.length;
      chunks.push({ id, data: Buffer.from(data) });
    } else if (id !== 'EXIF') {
      if (id === 'ANIM' || id === 'ANMF') isAnimated = true;
      if (id === 'ALPH') hasAlpha = true;
      chunks.push({ id, data });
    }

    offset = dataStart + size + (size % 2);
  }

  if (vp8xIndex !== -1) {
    const updated = chunks[vp8xIndex].data;
    if (updated.length >= 1) {
      updated[0] = updated[0] | 0x08 | (isAnimated ? 0x02 : 0) | (hasAlpha ? 0x10 : 0);
    }
  } else {
    const vp8x = Buffer.alloc(10);
    let flags = 0x08;
    if (isAnimated) flags |= 0x02;
    if (hasAlpha) flags |= 0x10;
    vp8x[0] = flags;
    vp8x.writeUIntLE(511, 4, 3);
    vp8x.writeUIntLE(511, 7, 3);
    chunks.unshift({ id: 'VP8X', data: vp8x });
  }

  chunks.push({ id: 'EXIF', data: exifData });

  const bodyParts: Buffer[] = [Buffer.from('WEBP')];
  for (const chunk of chunks) {
    const header = Buffer.alloc(8);
    header.write(chunk.id, 0, 4, 'ascii');
    header.writeUInt32LE(chunk.data.length, 4);
    bodyParts.push(header, chunk.data);
    if (chunk.data.length % 2 === 1) {
      bodyParts.push(Buffer.from([0x00]));
    }
  }

  const body = Buffer.concat(bodyParts);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write('RIFF', 0, 4, 'ascii');
  riffHeader.writeUInt32LE(body.length, 4);
  return Buffer.concat([riffHeader, body]);
}

interface FfprobeJson {
  format?: { duration?: string };
  streams?: Array<{ codec_type?: string; codec_name?: string; nb_frames?: string; duration?: string }>;
}

function isAnimatedWebpFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    if (bytes < 16) return false;
    const head = buf.subarray(0, bytes);
    if (head.subarray(0, 4).toString('ascii') !== 'RIFF' || head.subarray(8, 12).toString('ascii') !== 'WEBP') {
      return false;
    }
    return head.includes(Buffer.from('ANIM')) || head.includes(Buffer.from('ANMF'));
  } catch {
    return false;
  }
}

async function convertAnimatedWebpToGif(inputPath: string, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  ensureTmpDir();
  const outGif = path.join(TMP_DIR, `webpdec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.gif`);
  try {
    await execFileAsync('convert', [inputPath, '-coalesce', outGif], { timeout: 15000, signal });
    if (!fs.existsSync(outGif) || fs.statSync(outGif).size === 0) {
      throw new Error('Falha ao converter figurinha animada.');
    }
    return outGif;
  } catch (err) {
    if (fs.existsSync(outGif)) fs.unlinkSync(outGif);
    if (signal?.aborted) throw err;
    throw new Error('Não foi possível ler essa figurinha WebP animada.');
  }
}

function isTextErrorPayload(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(256);
    const bytes = fs.readSync(fd, buf, 0, 256, 0);
    fs.closeSync(fd);
    const head = buf.subarray(0, bytes).toString('utf8').trimStart().toLowerCase();
    return (
      head.startsWith('<!doctype') ||
      head.startsWith('<html') ||
      head.startsWith('<?xml') ||
      head.startsWith('{"error') ||
      head.startsWith('{"message') ||
      head.startsWith('{"code"')
    );
  } catch {
    return false;
  }
}

async function runFfprobeJson(
  inputPath: string,
  fast: boolean,
  signal?: AbortSignal
): Promise<FfprobeJson | null> {
  throwIfAborted(signal);
  const args = ['-v', 'quiet'];
  if (fast) {
    args.push('-probesize', '1000000', '-analyzeduration', '1000000');
  }
  args.push('-print_format', 'json', '-show_format', '-show_streams', inputPath);

  try {
    const { stdout } = await execFileAsync('ffprobe', args, { timeout: 10000, signal });
    const trimmed = (stdout || '').trim();
    if (!trimmed) return null;
    const parsed = JSON.parse(trimmed) as FfprobeJson;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

function isJpegFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(3);
    const bytes = fs.readSync(fd, buf, 0, 3, 0);
    fs.closeSync(fd);
    return bytes === 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  } catch {
    return false;
  }
}

async function probeMedia(
  inputPath: string,
  signal?: AbortSignal
): Promise<{
  isAnimated: boolean;
  hasAudio: boolean;
  durationSec: number;
  videoCodec: string;
  needsWebpDecode?: boolean;
}> {
  throwIfAborted(signal);
  if (!fs.existsSync(inputPath) || fs.statSync(inputPath).size === 0) {
    throw new Error('O arquivo de mídia chegou vazio.');
  }
  if (isTextErrorPayload(inputPath)) {
    throw new Error('A mídia recebida não é um vídeo ou imagem válido.');
  }
  if (isJpegFile(inputPath)) {
    return {
      isAnimated: false,
      hasAudio: false,
      durationSec: 0,
      videoCodec: 'mjpeg',
    };
  }
  if (isAnimatedWebpFile(inputPath)) {
    return {
      isAnimated: true,
      hasAudio: false,
      durationSec: 0,
      videoCodec: 'webp_anim',
      needsWebpDecode: true,
    };
  }

  let info = await runFfprobeJson(inputPath, true, signal);
  if (!info || !info.streams || info.streams.length === 0) {
    info = await runFfprobeJson(inputPath, false, signal);
  }

  if (!info || !info.streams || info.streams.length === 0) {
    const ext = path.extname(inputPath).toLowerCase();
    const looksLikeVideo = ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.gif'].includes(ext);
    return {
      isAnimated: looksLikeVideo,
      hasAudio: false,
      durationSec: looksLikeVideo ? 6 : 0,
      videoCodec: looksLikeVideo ? 'h264' : 'image',
    };
  }

  const streams = info.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new Error('O arquivo recebido não possui vídeo ou imagem válida.');
  }
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const durationSec = Math.max(0, Number(info.format?.duration || videoStream.duration || 0));
  const videoCodec = (videoStream?.codec_name || '').toLowerCase();

  const isGifOrVideo = Boolean(
    durationSec > 0.25 ||
      Number(videoStream.nb_frames || 0) > 1 ||
      ['h264', 'hevc', 'vp8', 'vp9', 'av1', 'gif', 'mpeg4', 'apng'].includes(videoCodec)
  );

  return {
    isAnimated: isGifOrVideo,
    hasAudio: Boolean(audioStream),
    durationSec,
    videoCodec,
  };
}

function buildSquareFilter(
  framing: StickerFraming,
  fps: number | null,
  preserveAlpha = false,
  innerSize = 512
): string {
  const safeInner = Math.max(256, Math.min(512, Math.round(innerSize / 2) * 2));
  const padClause =
    safeInner < 512
      ? `,pad=512:512:(512-iw)/2:(512-ih)/2:color=0x00000000`
      : '';

  const base =
    framing === 'contain'
      ? `scale=${safeInner}:${safeInner}:force_original_aspect_ratio=decrease:flags=fast_bilinear,setsar=1,format=rgba,pad=512:512:(512-iw)/2:(512-ih)/2:color=0x00000000`
      : safeInner < 512 || preserveAlpha
        ? `crop=min(iw\\,ih):min(iw\\,ih),scale=${safeInner}:${safeInner}:flags=fast_bilinear,setsar=1,format=rgba${padClause}`
        : `crop=min(iw\\,ih):min(iw\\,ih),scale=512:512:flags=fast_bilinear,setsar=1,format=yuv420p`;

  return fps ? `fps=${fps},${base}` : base;
}

class JobQueue {
  private active = 0;
  private waiters: Array<() => void> = [];

  async run<T>(maxConcurrent: number, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    throwIfAborted(signal);
    if (this.active >= maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.waiters.indexOf(onReady);
          if (idx !== -1) this.waiters.splice(idx, 1);
          const reason = signal?.reason;
          reject(reason instanceof Error ? reason : new Error('Tempo limite excedido na fila de processamento.'));
        };
        const onReady = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        this.waiters.push(onReady);
      });
    }
    throwIfAborted(signal);
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  getActiveCount(): number {
    return this.active;
  }

  getQueuedCount(): number {
    return this.waiters.length;
  }
}

export const stickerJobQueue = new JobQueue();

export async function buildSticker(opts: StickerBuildOptions): Promise<StickerBuildResult> {
  const startedAt = Date.now();
  ensureTmpDir();
  const { signal } = opts;

  return stickerJobQueue.run(
    opts.optimization.maxConcurrentJobs,
    async () => {
      throwIfAborted(signal);
      const probeStart = Date.now();
      const hasValidAudioFile = Boolean(
        opts.audioInputPath &&
          fs.existsSync(opts.audioInputPath) &&
          fs.statSync(opts.audioInputPath).size > 256
      );
      let probe: {
        isAnimated: boolean;
        hasAudio: boolean;
        durationSec: number;
        videoCodec: string;
        needsWebpDecode?: boolean;
      };
      if (opts.knownIsStaticImage) {
        if (opts.withAudio && !hasValidAudioFile) {
          throw new Error('Proteção de áudio: envie um vídeo que tenha áudio para usar este comando.');
        }
        probe = { isAnimated: false, hasAudio: false, durationSec: 0, videoCodec: 'image' };
      } else {
        probe = await probeMedia(opts.inputPath, signal);
      }

      let decodedTempGif: string | null = null;
      let effectiveInputPath = opts.inputPath;
      if (probe.needsWebpDecode) {
        decodedTempGif = await convertAnimatedWebpToGif(opts.inputPath, signal);
        effectiveInputPath = decodedTempGif;
        probe = await probeMedia(decodedTempGif, signal);
      }

      const probeMs = Date.now() - probeStart;
      const useSeparateAudio = hasValidAudioFile;
      const hasAnyAudio = probe.hasAudio || useSeparateAudio;

      // Audio Protection when withAudio (!som) is requested: must be a video with an audio track
      if (opts.withAudio && (!probe.isAnimated || !hasAnyAudio)) {
        if (decodedTempGif && fs.existsSync(decodedTempGif)) fs.unlinkSync(decodedTempGif);
        throw new Error('Proteção de áudio: envie um vídeo que tenha áudio para usar este comando.');
      }

      const targetMaxBytes = Math.max(80, opts.optimization.targetMaxKb || 490) * 1024;
      const maxAllowedDuration = Math.min(10, Math.max(2, opts.optimization.maxDurationSec || 10));
      const clampedDuration = probe.isAnimated
        ? probe.durationSec > 0
          ? Math.min(Math.max(probe.durationSec, 1), maxAllowedDuration)
          : Math.min(maxAllowedDuration, 6)
        : 0;

      const jobId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const outWebpPath = path.join(TMP_DIR, `stk_${jobId}.webp`);
      const outOggPath = path.join(TMP_DIR, `aud_${jobId}.ogg`);
      const outOggTrimPath = path.join(TMP_DIR, `aud_trim_${jobId}.ogg`);
      const canFastDecode =
        probe.isAnimated && ['h264', 'hevc', 'vp8', 'vp9', 'av1', 'mpeg4'].includes(probe.videoCodec);

      try {
        const encodeStart = Date.now();

        interface EncodePass {
          fps: number | null;
          quality: number;
          duration: number;
          compressionLevel: number;
          innerSize: number;
        }

        const runFfmpegPass = async (
          pass: EncodePass,
          extractAudioNow: boolean,
          useFastDecodeFlags: boolean
        ): Promise<void> => {
          throwIfAborted(signal);
          const ffArgs: string[] = [
            '-y',
            '-threads',
            FFMPEG_THREADS,
            '-probesize',
            '1000000',
            '-analyzeduration',
            '1000000',
            '-fflags',
            '+genpts+discardcorrupt',
          ];
          if (useFastDecodeFlags && canFastDecode) {
            ffArgs.push('-skip_loop_filter:v', 'all');
          }
          const needsTrim =
            pass.duration > 0 && (probe.durationSec === 0 || pass.duration < probe.durationSec - 0.08);
          const preInputLimit = probe.durationSec > pass.duration + 0.5 && pass.duration > 0;
          if (preInputLimit) {
            ffArgs.push('-t', (pass.duration + 0.35).toFixed(2));
          }
          ffArgs.push('-i', effectiveInputPath);

          const attachSeparateAudio = Boolean(
            extractAudioNow && opts.withAudio && useSeparateAudio && opts.audioInputPath
          );
          if (attachSeparateAudio && opts.audioInputPath) {
            if (preInputLimit) {
              ffArgs.push('-t', pass.duration.toFixed(2));
            }
            ffArgs.push('-i', opts.audioInputPath);
          }

          if (probe.isAnimated) {
            ffArgs.push(
              '-map',
              '0:v:0',
              ...(needsTrim ? ['-t', pass.duration.toFixed(2)] : []),
              '-vf',
              buildSquareFilter(opts.framing, pass.fps, false, pass.innerSize),
              '-an',
              '-sn',
              '-dn',
              '-vcodec',
              'libwebp_anim',
              '-loop',
              '0',
              '-preset',
              'default',
              '-compression_level',
              String(pass.compressionLevel),
              '-q:v',
              String(pass.quality),
              '-vsync',
              'cfr',
              '-max_muxing_queue_size',
              '1024',
              outWebpPath
            );
          } else {
            ffArgs.push(
              '-map',
              '0:v:0',
              '-vf',
              buildSquareFilter(opts.framing, pass.fps, true, pass.innerSize),
              '-an',
              '-sn',
              '-dn',
              '-vcodec',
              'libwebp',
              '-frames:v',
              '1',
              '-preset',
              'default',
              '-compression_level',
              String(pass.compressionLevel),
              '-q:v',
              String(pass.quality),
              outWebpPath
            );
          }

          // Dual output in ONE FFmpeg process: demuxes input once instead of twice!
          if (extractAudioNow && opts.withAudio) {
            ffArgs.push(
              '-map',
              attachSeparateAudio ? '1:a:0' : '0:a:0',
              ...(needsTrim ? ['-t', pass.duration.toFixed(2)] : []),
              '-vn',
              '-sn',
              '-dn',
              '-map_metadata',
              '-1',
              '-af',
              'aresample=async=1:first_pts=0',
              '-c:a',
              'libopus',
              '-b:a',
              `${Math.max(16, Math.min(96, opts.optimization.audioBitrateKbps || 32))}k`,
              '-vbr',
              'on',
              '-compression_level',
              '0',
              '-frame_duration',
              '20',
              '-application',
              'audio',
              '-ac',
              '1',
              '-ar',
              '48000',
              '-avoid_negative_ts',
              'make_zero',
              outOggPath
            );
          }

          await execFileAsync('ffmpeg', ffArgs, { timeout: 55000, signal });
        };

        const encodeWebpPass = async (
          pass: EncodePass,
          extractAudioNow: boolean
        ): Promise<{ webp: Buffer; audio: Buffer | null }> => {
          try {
            await runFfmpegPass(pass, extractAudioNow, true);
          } catch (err) {
            if (signal?.aborted) throw err;
            if (!canFastDecode) {
              console.error('[stickerEngine] Falha no FFmpeg:', (err as { stderr?: string })?.stderr || (err as Error)?.message);
              throw new Error('Não foi possível converter esse vídeo ou imagem para figurinha.');
            }
            try {
              await runFfmpegPass(pass, extractAudioNow, false);
            } catch (retryErr) {
              if (signal?.aborted) throw retryErr;
              console.error('[stickerEngine] Falha no FFmpeg (retry):', (retryErr as { stderr?: string })?.stderr || (retryErr as Error)?.message);
              throw new Error('Não foi possível converter esse vídeo ou imagem para figurinha.');
            }
          }
          throwIfAborted(signal);
          const webp = fs.readFileSync(outWebpPath);
          if (webp.length === 0) {
            throw new Error('O motor de conversão gerou uma figurinha vazia.');
          }
          const audio =
            extractAudioNow && opts.withAudio && fs.existsSync(outOggPath) && fs.statSync(outOggPath).size > 100
              ? fs.readFileSync(outOggPath)
              : null;
          return { webp, audio };
        };

        const baseFps = Math.min(12, Math.max(6, opts.optimization.fps || 7));
        const pass0Fps =
          clampedDuration > 7
            ? Math.min(5, baseFps)
            : clampedDuration > 4.5
              ? Math.min(6, baseFps)
              : baseFps;
        const initialQuality = clampedDuration > 7 ? 24 : clampedDuration > 4.5 ? 28 : 34;
        const passes: EncodePass[] = probe.isAnimated
          ? [
              { fps: pass0Fps, quality: initialQuality, duration: clampedDuration, compressionLevel: 1, innerSize: 512 },
              { fps: Math.min(5, pass0Fps), quality: 16, duration: clampedDuration, compressionLevel: 2, innerSize: 512 },
              { fps: 4, quality: 10, duration: Math.min(clampedDuration, 7), compressionLevel: 3, innerSize: 416 },
              { fps: 4, quality: 6, duration: Math.min(clampedDuration, 5), compressionLevel: 3, innerSize: 352 },
              { fps: 3, quality: 4, duration: Math.min(clampedDuration, 4), compressionLevel: 3, innerSize: 288 },
            ]
          : [
              { fps: null, quality: 78, duration: 0, compressionLevel: 1, innerSize: 512 },
              { fps: null, quality: 55, duration: 0, compressionLevel: 3, innerSize: 512 },
            ];

        const firstPass = await encodeWebpPass(passes[0], opts.withAudio);
        let audioBuffer = firstPass.audio;

        if (opts.withAudio && (!audioBuffer || audioBuffer.length === 0)) {
          throw new Error('Proteção de áudio: não foi possível extrair o áudio do vídeo.');
        }

        let rawWebp = firstPass.webp;
        let finalDuration = passes[0].duration;

        if (rawWebp.length > targetMaxBytes) {
          const ratio = rawWebp.length / Math.max(1, targetMaxBytes);
          let startIdx = 1;
          if (probe.isAnimated) {
            if (ratio > 3.2) startIdx = 3;
            else if (ratio > 1.8) startIdx = 2;
          }
          for (let i = startIdx; i < passes.length; i++) {
            throwIfAborted(signal);
            const retry = await encodeWebpPass(passes[i], false);
            rawWebp = retry.webp;
            finalDuration = passes[i].duration;
            if (rawWebp.length <= targetMaxBytes) break;
          }
        }

        // Keep Opus audio synced when fallback pass shortened video duration
        if (
          audioBuffer &&
          probe.isAnimated &&
          finalDuration > 0 &&
          finalDuration < passes[0].duration - 0.15 &&
          fs.existsSync(outOggPath)
        ) {
          try {
            await execFileAsync(
              'ffmpeg',
              ['-y', '-t', finalDuration.toFixed(2), '-i', outOggPath, '-c:a', 'copy', outOggTrimPath],
              { timeout: 10000, signal }
            );
            if (fs.existsSync(outOggTrimPath) && fs.statSync(outOggTrimPath).size > 100) {
              audioBuffer = fs.readFileSync(outOggTrimPath);
            }
          } catch {
            // Keep original audioBuffer on trim fallback failure
          }
        }

        const encodeMs = Date.now() - encodeStart;
        const exifStart = Date.now();
        const webpBuffer = injectWhatsAppExif(rawWebp, opts.packName, opts.packAuthor);
        const exifMs = Date.now() - exifStart;
        const totalMs = Date.now() - startedAt;

        return {
          webpBuffer,
          audioBuffer,
          isAnimated: probe.isAnimated,
          hasAudio: Boolean(audioBuffer),
          durationSec: Number(finalDuration.toFixed(2)),
          webpBytes: webpBuffer.length,
          audioBytes: audioBuffer?.length || 0,
          processMs: totalMs,
          framing: opts.framing,
          stages: {
            probeMs,
            encodeMs,
            exifMs,
            totalMs,
          },
        };
      } finally {
        if (decodedTempGif && fs.existsSync(decodedTempGif)) fs.unlinkSync(decodedTempGif);
        if (fs.existsSync(outWebpPath)) fs.unlinkSync(outWebpPath);
        if (fs.existsSync(outOggPath)) fs.unlinkSync(outOggPath);
        if (fs.existsSync(outOggTrimPath)) fs.unlinkSync(outOggTrimPath);
      }
    },
    signal
  );
}
