import { execFile } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
  assertSafePublicHttpsUrl,
  resolveSafeTempPath,
  validateSocialMediaUrl,
  type SupportedPlatform,
} from './security.ts';

dns.setDefaultResultOrder('ipv4first');

const execFileAsync = promisify(execFile);
const TMP_DIR = path.resolve(process.cwd(), 'tmp');
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10000;
const DOWNLOAD_TIMEOUT_MS = 32000;
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const GOOGLEBOT_UA =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  throw new Error(typeof reason === 'string' && reason ? reason : 'Download cancelado por tempo limite.');
}

function combineAbortSignals(external?: AbortSignal, timeoutMs?: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = timeoutMs
    ? setTimeout(() => controller.abort(new Error('Tempo limite de rede atingido.')), timeoutMs)
    : null;
  const onExternalAbort = () => {
    controller.abort(external?.reason || new Error('Download cancelado por tempo limite.'));
  };
  if (external) {
    if (external.aborted) {
      onExternalAbort();
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export interface DownloadedMedia {
  filePath: string;
  audioFilePath?: string;
  platform: SupportedPlatform;
  mimeType: string;
  isVideo: boolean;
  sourceTitle?: string;
}

interface ResolvedMediaCandidate {
  mediaUrl: string;
  audioUrl?: string;
  isVideo: boolean;
  title?: string;
  cookieFilePath?: string;
}

function ensureTmpDir(): void {
  if (!fs.existsSync(TMP_DIR)) {
    fs.mkdirSync(TMP_DIR, { recursive: true });
  }
}

function safeUnlink(filePath?: string | null): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore cleanup errors
  }
}

function getPlatformReferer(platform?: SupportedPlatform): string | undefined {
  if (platform === 'tiktok') return 'https://www.tiktok.com/';
  if (platform === 'x') return 'https://x.com/';
  if (platform === 'instagram') return 'https://www.instagram.com/';
  return undefined;
}

export function extractFirstSupportedUrl(text: string): string | null {
  const matches = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi);
  if (!matches) return null;
  for (const rawCandidate of matches) {
    const cleaned = rawCandidate.replace(/[.,;:!?)}\]]+$/, '');
    const check = validateSocialMediaUrl(cleaned);
    if (check.valid) return check.url.toString();
  }
  return null;
}

function decodeHtmlAndJsonUrl(raw: string): string {
  return raw
    .replace(/\\u0026/gi, '&')
    .replace(/\\u0025/gi, '%')
    .replace(/\\u002F/gi, '/')
    .replace(/\\u003C/gi, '<')
    .replace(/\\u003E/gi, '>')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
}

async function curlGetText(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  cookieOutPath?: string,
  externalSignal?: AbortSignal
): Promise<{ status: number; text: string; location?: string }> {
  throwIfAborted(externalSignal);
  const safeUrl = (await assertSafePublicHttpsUrl(url)).toString();
  const ua = headers['User-Agent'] || headers['user-agent'] || CHROME_UA;
  const args = [
    '-4',
    '-sS',
    '--proto',
    '=https',
    '--max-redirs',
    '0',
    '--connect-timeout',
    '5',
    '--max-time',
    String(Math.max(4, Math.ceil(timeoutMs / 1000))),
    '-A',
    ua,
    '-D',
    '-',
  ];
  if (cookieOutPath) {
    args.push('-c', cookieOutPath);
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'user-agent') continue;
    args.push('-H', `${k}: ${v}`);
  }
  args.push(safeUrl);

  const { stdout } = await execFileAsync('curl', args, {
    timeout: timeoutMs + 2000,
    maxBuffer: 10 * 1024 * 1024,
    signal: externalSignal,
  });

  let remaining = stdout;
  let lastHeaderBlock = '';
  for (let i = 0; i < 4; i++) {
    const crlfIdx = remaining.indexOf('\r\n\r\n');
    const lfIdx = remaining.indexOf('\n\n');
    const sepIdx = crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx) ? crlfIdx : lfIdx;
    if (sepIdx === -1) break;
    const candidateHeader = remaining.slice(0, sepIdx);
    if (!/^HTTP\/[\d.]+\s+\d+/i.test(candidateHeader)) break;
    lastHeaderBlock = candidateHeader;
    remaining = remaining.slice(sepIdx + (sepIdx === crlfIdx ? 4 : 2));
    if (!/^HTTP\/[\d.]+\s+\d+/i.test(remaining)) break;
  }

  if (!lastHeaderBlock) {
    return { status: 200, text: stdout };
  }
  const statusMatch = lastHeaderBlock.match(/HTTP\/[\d.]+\s+(\d+)/i);
  const locMatch = lastHeaderBlock.match(/^location:\s*(.+)$/im);
  return {
    status: statusMatch ? Number(statusMatch[1]) : 200,
    text: remaining,
    location: locMatch?.[1]?.trim(),
  };
}

async function fetchTextWithTimeout(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
  cookieOutPath?: string,
  externalSignal?: AbortSignal
): Promise<{ status: number; text: string }> {
  throwIfAborted(externalSignal);
  const safeUrl = (await assertSafePublicHttpsUrl(url)).toString();

  // If caller needs cookies saved (e.g. TikTok HTML fallback), use curl directly
  if (cookieOutPath) {
    let current = safeUrl;
    for (let hop = 0; hop < 4; hop++) {
      const res = await curlGetText(current, headers, timeoutMs, cookieOutPath, externalSignal);
      if (res.status >= 300 && res.status < 400 && res.location) {
        current = (await assertSafePublicHttpsUrl(new URL(res.location, current).toString())).toString();
        continue;
      }
      return { status: res.status, text: res.text };
    }
  }

  const { signal, cleanup } = combineAbortSignals(externalSignal, timeoutMs);
  try {
    const res = await fetch(safeUrl, {
      signal,
      redirect: 'manual',
      keepalive: false,
      headers: {
        'User-Agent': CHROME_UA,
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        ...headers,
      },
    });
    const text = await res.text();
    if (text.trim().length > 0 || res.status < 500) {
      return { status: res.status, text };
    }
  } catch (err) {
    if (externalSignal?.aborted) throw err;
  } finally {
    cleanup();
  }

  // Fallback to curl -4 when Node undici throws `fetch failed` or empty 5xx
  const curlRes = await curlGetText(safeUrl, headers, timeoutMs, undefined, externalSignal);
  return { status: curlRes.status, text: curlRes.text };
}

function safeParseJsonText(raw: string): unknown {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    throw new Error('A API retornou uma resposta vazia.');
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error('A API retornou uma resposta inválida (não-JSON).');
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init?: RequestInit,
  externalSignal?: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<unknown> {
  throwIfAborted(externalSignal);
  const safeUrl = (await assertSafePublicHttpsUrl(url)).toString();
  const mergedHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (compatible; ZapStickerBot/1.0)',
    Accept: 'application/json',
    ...(init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
      ? (init.headers as Record<string, string>)
      : {}),
  };

  let lastErr: Error | null = null;
  const { signal, cleanup } = combineAbortSignals(externalSignal, timeoutMs);
  try {
    const res = await fetch(safeUrl, {
      ...init,
      signal,
      keepalive: false,
      headers: mergedHeaders,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = await res.text();
    return safeParseJsonText(raw);
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    lastErr = err instanceof Error ? err : new Error(String(err));
  } finally {
    cleanup();
  }

  // GET fallback via curl -4 if fetch failed on network/TLS or returned empty/invalid body
  if (!init?.method || init.method.toUpperCase() === 'GET') {
    const curlRes = await curlGetText(safeUrl, mergedHeaders, timeoutMs, undefined, externalSignal);
    if (curlRes.status < 200 || curlRes.status >= 300) {
      throw new Error(`HTTP ${curlRes.status}`);
    }
    return safeParseJsonText(curlRes.text);
  }

  throw lastErr || new Error('Falha de rede ao consultar API.');
}

async function expandSocialRedirects(
  startUrl: URL,
  expectedPlatform?: SupportedPlatform,
  externalSignal?: AbortSignal
): Promise<URL> {
  let current = startUrl;
  for (let hop = 0; hop < 4; hop++) {
    throwIfAborted(externalSignal);
    await assertSafePublicHttpsUrl(current.toString());
    const { signal, cleanup } = combineAbortSignals(externalSignal, 6000);
    try {
      const res = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal,
        keepalive: false,
        headers: {
          'User-Agent': CHROME_UA,
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        const resolved = new URL(loc, current.toString()).toString();
        const checked = validateSocialMediaUrl(resolved);
        if (!checked.valid) {
          break;
        }
        if (expectedPlatform && checked.platform !== expectedPlatform) {
          break;
        }
        current = checked.url;
        continue;
      }
      if (res.ok && current.pathname.includes('/share/')) {
        const html = await res.text().catch(() => '');
        const canonicalMatch =
          html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i) ||
          html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["'](https?:\/\/[^"']+)["']/i);
        if (canonicalMatch?.[1]) {
          const checked = validateSocialMediaUrl(decodeHtmlAndJsonUrl(canonicalMatch[1]));
          if (checked.valid && (!expectedPlatform || checked.platform === expectedPlatform)) {
            current = checked.url;
          }
        }
      }
      break;
    } catch (err) {
      if (externalSignal?.aborted) throw err;
      try {
        const curlRes = await curlGetText(
          current.toString(),
          { 'User-Agent': CHROME_UA },
          6000,
          undefined,
          externalSignal
        );
        if (curlRes.status >= 300 && curlRes.status < 400 && curlRes.location) {
          const resolved = new URL(curlRes.location, current.toString()).toString();
          const checked = validateSocialMediaUrl(resolved);
          if (!checked.valid) break;
          if (expectedPlatform && checked.platform !== expectedPlatform) break;
          current = checked.url;
          continue;
        }
      } catch (curlErr) {
        if (externalSignal?.aborted) throw curlErr;
      }
      break;
    } finally {
      cleanup();
    }
  }
  return current;
}

async function curlStreamToFile(
  mediaUrl: string,
  ext: string,
  maxBytes: number,
  headers: Record<string, string>,
  cookieFilePath?: string,
  externalSignal?: AbortSignal
): Promise<{ filePath: string; contentType: string }> {
  throwIfAborted(externalSignal);
  const safeInitialUrl = (await assertSafePublicHttpsUrl(mediaUrl)).toString();
  const outPath = resolveSafeTempPath(
    TMP_DIR,
    `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`
  );
  const args = [
    '-4',
    '-fsSL',
    '--proto',
    '=https',
    '--max-redirs',
    '3',
    '--connect-timeout',
    '6',
    '--max-time',
    '24',
    '--max-filesize',
    String(maxBytes),
    '-A',
    headers['User-Agent'] || CHROME_UA,
    '-w',
    '%{content_type}',
    '-o',
    outPath,
  ];
  if (cookieFilePath && fs.existsSync(cookieFilePath)) {
    args.push('-b', cookieFilePath);
  }
  if (headers.Referer) {
    args.push('-e', headers.Referer);
  }
  args.push(safeInitialUrl);

  try {
    const { stdout } = await execFileAsync('curl', args, { timeout: 28000, signal: externalSignal });
    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error('O arquivo baixado veio vazio.');
    }
    const contentType = (stdout || '').trim() || (ext === '.jpg' ? 'image/jpeg' : 'video/mp4');
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      throw new Error('O link não retornou um arquivo de vídeo ou imagem direto.');
    }
    const fd = fs.openSync(outPath, 'r');
    const headBuf = Buffer.alloc(256);
    const headBytes = fs.readSync(fd, headBuf, 0, 256, 0);
    fs.closeSync(fd);
    const headStr = headBuf.subarray(0, headBytes).toString('utf8').trimStart().toLowerCase();
    if (
      headStr.startsWith('<!doctype') ||
      headStr.startsWith('<html') ||
      headStr.startsWith('{"error') ||
      headStr.startsWith('{"message') ||
      headStr.startsWith('{"code"')
    ) {
      throw new Error('O link não retornou um arquivo de vídeo ou imagem direto.');
    }
    return { filePath: outPath, contentType };
  } catch (err) {
    safeUnlink(outPath);
    if (externalSignal?.aborted) throw err;
    const rawMsg = (err as Error)?.message || '';
    const code = (err as { code?: number })?.code;
    if (code === 63 || /max-filesize|Maximum file size/i.test(rawMsg)) {
      const maxMb = Math.round(maxBytes / (1024 * 1024));
      throw new Error(`Arquivo muito grande para o limite configurado (máx ${maxMb} MB).`);
    }
    if (rawMsg.includes('Command failed: curl')) {
      throw new Error('Não foi possível baixar essa mídia do servidor de origem.');
    }
    throw err;
  }
}

async function streamMediaToFile(
  mediaUrl: string,
  ext: string,
  maxBytes = MAX_DOWNLOAD_BYTES,
  platform?: SupportedPlatform,
  cookieFilePath?: string,
  externalSignal?: AbortSignal
): Promise<{ filePath: string; contentType: string }> {
  throwIfAborted(externalSignal);
  ensureTmpDir();
  const initialValidated = (await assertSafePublicHttpsUrl(mediaUrl)).toString();
  const platformReferer = getPlatformReferer(platform);
  const maxMb = Math.round(maxBytes / (1024 * 1024));

  // If we have cookies (e.g. TikTok HTML fallback), download immediately via curl with the cookie jar
  if (cookieFilePath && fs.existsSync(cookieFilePath)) {
    return curlStreamToFile(
      initialValidated,
      ext,
      maxBytes,
      {
        'User-Agent': CHROME_UA,
        ...(platformReferer ? { Referer: platformReferer } : {}),
      },
      cookieFilePath,
      externalSignal
    );
  }

  const primaryHeaders: Record<string, string> = {
    'User-Agent': CHROME_UA,
    Accept: '*/*',
    ...(platformReferer ? { Referer: platformReferer } : {}),
  };

  let lastError: unknown = null;
  let currentUrl = initialValidated;
  const { signal, cleanup } = combineAbortSignals(externalSignal, DOWNLOAD_TIMEOUT_MS);
  let outPath: string | null = null;

  try {
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      res = await fetch(currentUrl, {
        signal,
        redirect: 'manual',
        keepalive: false,
        headers: primaryHeaders,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        const resolvedNext = new URL(loc, currentUrl).toString();
        currentUrl = (await assertSafePublicHttpsUrl(resolvedNext)).toString();
        continue;
      }
      break;
    }

    if (res && res.ok && res.body) {
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > maxBytes) {
        throw new Error(`Arquivo muito grande para o limite configurado (máx ${maxMb} MB).`);
      }

      const contentType = res.headers.get('content-type') || 'video/mp4';
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        throw new Error('O link não retornou um arquivo de vídeo ou imagem direto.');
      }

      const inferredExt = contentType.includes('image/gif')
        ? '.gif'
        : contentType.includes('image/png')
          ? '.png'
          : contentType.includes('image/webp')
            ? '.webp'
            : contentType.includes('image/jpeg')
              ? '.jpg'
              : ext;

      outPath = resolveSafeTempPath(
        TMP_DIR,
        `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${inferredExt}`
      );

      let total = 0;
      const bodyStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
      bodyStream.on('data', (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > maxBytes) {
          bodyStream.destroy(new Error(`Mídia excedeu o limite máximo de ${maxMb} MB.`));
        }
      });

      const fileStream = fs.createWriteStream(outPath);
      await pipeline(bodyStream, fileStream);

      if (total === 0) {
        safeUnlink(outPath);
        throw new Error('O arquivo baixado veio vazio.');
      }

      const fd = fs.openSync(outPath, 'r');
      const headBuf = Buffer.alloc(256);
      const headBytes = fs.readSync(fd, headBuf, 0, 256, 0);
      fs.closeSync(fd);
      const headStr = headBuf.subarray(0, headBytes).toString('utf8').trimStart().toLowerCase();
      if (
        headStr.startsWith('<!doctype') ||
        headStr.startsWith('<html') ||
        headStr.startsWith('{"error') ||
        headStr.startsWith('{"message') ||
        headStr.startsWith('{"code"')
      ) {
        safeUnlink(outPath);
        throw new Error('O link não retornou um arquivo de vídeo ou imagem direto.');
      }

      return { filePath: outPath, contentType };
    }

    lastError = new Error(`Falha ao baixar mídia (HTTP ${res?.status ?? 0}).`);
  } catch (err) {
    safeUnlink(outPath);
    if (externalSignal?.aborted) throw err;
    lastError = err;
    const msg = (err as Error).message || '';
    if (msg.includes('limite') || msg.includes('não retornou')) {
      throw err;
    }
  } finally {
    cleanup();
  }

  // Fallback via curl -4 without Referer (bypasses Node undici HTTP2/TLS/IPv6 issues & strict CDN Referer checks)
  try {
    throwIfAborted(externalSignal);
    return await curlStreamToFile(
      currentUrl,
      ext,
      maxBytes,
      { 'User-Agent': CHROME_UA, Accept: '*/*' },
      cookieFilePath,
      externalSignal
    );
  } catch (curlErr) {
    lastError = curlErr;
  }

  throw lastError instanceof Error ? lastError : new Error('Não foi possível baixar essa mídia.');
}

async function resolveXTwitter(
  url: URL,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate> {
  let targetUrl = url;
  if (url.hostname === 't.co') {
    targetUrl = await expandSocialRedirects(url, 'x', externalSignal);
    if (targetUrl.hostname === 't.co') {
      throw new Error('Não foi possível abrir esse link encurtado do X.');
    }
  }

  const statusMatch = targetUrl.pathname.match(/(?:^|\/)(?:status|statuses)\/(\d+)/i);
  const tweetId = statusMatch?.[1];
  const userMatch = targetUrl.pathname.match(/^\/([^/]+)\/(?:status|statuses)\/\d+/i);
  const canonicalPath = tweetId
    ? `${userMatch?.[1] || 'i'}/status/${tweetId}`
    : targetUrl.pathname.replace(/^\/+/, '');

  try {
    const tasks: Array<Promise<ResolvedMediaCandidate>> = [
      (async () => {
        const data = (await fetchJsonWithTimeout(
          `https://api.vxtwitter.com/${canonicalPath}`,
          undefined,
          externalSignal,
          8500
        )) as {
          media_extended?: Array<{ type: string; url: string }>;
          text?: string;
        };
        const media =
          data.media_extended?.find((m) => m.type === 'video' || m.type === 'gif') || data.media_extended?.[0];
        if (media?.url) {
          return { mediaUrl: media.url, isVideo: media.type !== 'image', title: data.text?.slice(0, 60) };
        }
        throw new Error('vxtwitter empty');
      })(),
      (async () => {
        const fxData = (await fetchJsonWithTimeout(
          `https://api.fxtwitter.com/${canonicalPath}`,
          undefined,
          externalSignal,
          8500
        )) as {
          tweet?: {
            text?: string;
            media?: {
              videos?: Array<{ url: string }>;
              photos?: Array<{ url: string }>;
            };
            quote?: {
              media?: {
                videos?: Array<{ url: string }>;
                photos?: Array<{ url: string }>;
              };
            };
          };
        };
        const mediaSource = fxData.tweet?.media || fxData.tweet?.quote?.media;
        const video = mediaSource?.videos?.[0]?.url;
        if (video) return { mediaUrl: video, isVideo: true, title: fxData.tweet?.text?.slice(0, 60) };
        const photo = mediaSource?.photos?.[0]?.url;
        if (photo) return { mediaUrl: photo, isVideo: false, title: fxData.tweet?.text?.slice(0, 60) };
        throw new Error('fxtwitter empty');
      })(),
    ];
    if (process.env.COBALT_API_URL?.trim()) {
      tasks.push(
        (async () => {
          const cobalt = await resolveViaCobalt(targetUrl, externalSignal);
          if (cobalt?.mediaUrl) return cobalt;
          throw new Error('cobalt empty');
        })()
      );
    }

    if (tweetId) {
      tasks.push(
        (async () => {
          const syn = (await fetchJsonWithTimeout(
            `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&token=4`,
            undefined,
            externalSignal,
            8500
          )) as {
            text?: string;
            mediaDetails?: Array<{
              type?: string;
              media_url_https?: string;
              video_info?: {
                variants?: Array<{ content_type?: string; bitrate?: number; url?: string }>;
              };
            }>;
            quoted_tweet?: {
              mediaDetails?: Array<{
                type?: string;
                media_url_https?: string;
                video_info?: {
                  variants?: Array<{ content_type?: string; bitrate?: number; url?: string }>;
                };
              }>;
            };
          };
          const details = syn.mediaDetails?.[0] || syn.quoted_tweet?.mediaDetails?.[0];
          const mp4Variants = (details?.video_info?.variants || [])
            .filter((v) => v.content_type === 'video/mp4' && v.url)
            .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
          const preferred = mp4Variants.find((v) => (v.bitrate || 0) <= 2200000) || mp4Variants[0];
          if (preferred?.url) {
            return { mediaUrl: preferred.url, isVideo: true, title: syn.text?.slice(0, 60) };
          }
          if (details?.media_url_https) {
            return { mediaUrl: details.media_url_https, isVideo: false, title: syn.text?.slice(0, 60) };
          }
          throw new Error('syndication empty');
        })()
      );
    }

    return await Promise.any(tasks);
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    throw new Error('Não foi possível baixar essa mídia do X no momento.');
  }
}

// Serialize tikwm API calls (1.15s spacing) so multiple group users never hit tikwm's 1 req/s rate limit
let tikwmChain: Promise<unknown> = Promise.resolve();
let lastTikwmRequestAt = 0;

async function withTikwmThrottle<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  const run = tikwmChain.then(async () => {
    throwIfAborted(signal);
    const elapsed = Date.now() - lastTikwmRequestAt;
    if (elapsed < 1150) {
      await new Promise((r) => setTimeout(r, 1150 - elapsed));
    }
    throwIfAborted(signal);
    lastTikwmRequestAt = Date.now();
    return task();
  });
  tikwmChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function resolveTikTok(
  url: URL,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate> {
  let targetUrl = url;
  if (
    url.hostname === 'vt.tiktok.com' ||
    url.hostname === 'vm.tiktok.com' ||
    url.pathname.startsWith('/t/')
  ) {
    targetUrl = await expandSocialRedirects(url, 'tiktok', externalSignal);
  }

  const endpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(targetUrl.toString())}&hd=1`;

  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(externalSignal);
    try {
      const data = (await withTikwmThrottle(
        () => fetchJsonWithTimeout(endpoint, undefined, externalSignal, 9000),
        externalSignal
      )) as {
        code?: number;
        msg?: string;
        data?: {
          play?: string;
          wmplay?: string;
          hdplay?: string;
          images?: string[];
          title?: string;
        };
      };

      if (data.code === 0 && data.data) {
        const candidates = [data.data.play, data.data.hdplay, data.data.wmplay].filter(
          (u): u is string =>
            typeof u === 'string' && u.length > 0 && !/\.(?:mp3|m4a|aac|ogg)(?:\?|$)/i.test(u)
        );
        const rawVideo = candidates[0];
        if (rawVideo && !(data.data.images?.length && rawVideo.includes('/music/'))) {
          const absoluteVideo = rawVideo.startsWith('/')
            ? `https://www.tikwm.com${rawVideo}`
            : rawVideo;
          return { mediaUrl: absoluteVideo, isVideo: true, title: data.data.title?.slice(0, 60) };
        }
        if (data.data.images?.[0]) {
          return { mediaUrl: data.data.images[0], isVideo: false, title: data.data.title?.slice(0, 60) };
        }
      }

      if (attempt === 0 && data.msg?.toLowerCase().includes('limit')) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      break;
    } catch (err) {
      if (externalSignal?.aborted) throw err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
    }
  }

  if (process.env.COBALT_API_URL?.trim()) {
    try {
      const cobalt = await resolveViaCobalt(targetUrl, externalSignal);
      if (cobalt?.mediaUrl) return cobalt;
    } catch (err) {
      if (externalSignal?.aborted) throw err;
    }
  }

  // Fallback: TikTok HTML rehydration JSON + cookie jar so tiktokcdn does not return HTTP 403
  throwIfAborted(externalSignal);
  ensureTmpDir();
  const cookieJarPath = resolveSafeTempPath(
    TMP_DIR,
    `tt_ck_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`
  );
  try {
    const { text: html } = await fetchTextWithTimeout(
      targetUrl.toString(),
      {
        Accept: 'text/html,application/xhtml+xml,*/*',
      },
      9000,
      cookieJarPath,
      externalSignal
    );
    const playMatch =
      html.match(/"playAddr":"(https:[^"]+)"/) ||
      html.match(/"downloadAddr":"(https:[^"]+)"/);
    if (playMatch?.[1]) {
      return {
        mediaUrl: decodeHtmlAndJsonUrl(playMatch[1]),
        isVideo: true,
        cookieFilePath: cookieJarPath,
      };
    }
    safeUnlink(cookieJarPath);
  } catch (err) {
    safeUnlink(cookieJarPath);
    if (externalSignal?.aborted) throw err;
  }

  throw new Error('Não foi possível baixar esse vídeo do TikTok no momento.');
}

async function resolveViaCobalt(
  url: URL,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate | null> {
  const cobaltBase = process.env.COBALT_API_URL?.trim();
  if (!cobaltBase) return null;

  const endpoint = `${cobaltBase.replace(/\/+$/, '')}/`;
  const data = (await fetchJsonWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        url: url.toString(),
        videoQuality: '720',
        filenameStyle: 'basic',
      }),
    },
    externalSignal,
    9000
  )) as { status?: string; url?: string; picker?: Array<{ type: string; url: string }> };

  if (data.url) {
    return { mediaUrl: data.url, isVideo: true };
  }
  if (data.picker?.[0]?.url) {
    return { mediaUrl: data.picker[0].url, isVideo: data.picker[0].type !== 'photo' };
  }
  return null;
}

let ytDlpAvailableCache: boolean | null = null;

async function hasYtDlpBinary(): Promise<boolean> {
  if (ytDlpAvailableCache !== null) return ytDlpAvailableCache;
  try {
    await execFileAsync('which', ['yt-dlp'], { timeout: 1500 });
    ytDlpAvailableCache = true;
  } catch {
    ytDlpAvailableCache = false;
  }
  return ytDlpAvailableCache;
}

async function resolveViaYtDlp(
  url: URL,
  platform: SupportedPlatform,
  maxMb = 35,
  externalSignal?: AbortSignal
): Promise<DownloadedMedia | null> {
  throwIfAborted(externalSignal);
  if (!(await hasYtDlpBinary())) {
    return null;
  }
  ensureTmpDir();
  const outTemplate = resolveSafeTempPath(
    TMP_DIR,
    `yt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp4`
  );
  try {
    await execFileAsync(
      'yt-dlp',
      [
        '--no-playlist',
        '--no-warnings',
        '--socket-timeout',
        '10',
        '--retries',
        '2',
        '--fragment-retries',
        '2',
        '--max-filesize',
        `${maxMb}M`,
        '-f',
        'best[ext=mp4][acodec!=none][vcodec!=none][height<=720]/best[acodec!=none][vcodec!=none]/bestvideo[height<=720]+bestaudio/best',
        '--merge-output-format',
        'mp4',
        '-o',
        outTemplate,
        url.toString(),
      ],
      { timeout: 30000, signal: externalSignal }
    );
    if (fs.existsSync(outTemplate) && fs.statSync(outTemplate).size > 0) {
      return {
        filePath: outTemplate,
        platform,
        mimeType: 'video/mp4',
        isVideo: true,
      };
    }
  } catch (err) {
    safeUnlink(outTemplate);
    if (externalSignal?.aborted) throw err;
  }
  return null;
}

function looksLikeImageUrl(rawUrl: string): boolean {
  return /\.(?:jpe?g|png|webp|gif)(?:\?|$)|\/v\/t15\.5256-10\//i.test(rawUrl);
}

function extractInstagramMediaFromHtml(
  html: string,
  allowImageFallback: boolean,
  baseUrl = 'https://www.instagram.com'
): ResolvedMediaCandidate | null {
  const decodedDoc = html
    .replace(/\\+"/g, '"')
    .replace(/\\+\//g, '/')
    .replace(/\\+u0026/gi, '&')
    .replace(/\\+u0025/gi, '%')
    .replace(/\\+u002F/gi, '/')
    .replace(/\\+u003C/gi, '<')
    .replace(/\\+u003E/gi, '>')
    .replace(/&amp;/g, '&');

  // Parse DASH representations as fallback (when no progressive muxed MP4 is present)
  let dashVideo: string | undefined;
  let dashAudio: string | undefined;
  const repMatches = decodedDoc.matchAll(
    /<Representation([^>]*)>[\s\S]*?<BaseURL>(https:[^<]+)<\/BaseURL>/gi
  );
  for (const m of repMatches) {
    const attrs = m[1] || '';
    const base = (m[2] || '').trim();
    if (!base) continue;
    if (!dashVideo && /mimeType=["']video\/mp4["']/i.test(attrs)) {
      dashVideo = base;
    } else if (!dashAudio && /mimeType=["']audio\/mp4["']/i.test(attrs)) {
      dashAudio = base;
    }
    if (dashVideo && dashAudio) break;
  }

  const videoPatterns = [
    /"video_url":"(https:[^"]+)"/,
    /"playable_url":"(https:[^"]+)"/,
    /"playable_url_quality_hd":"(https:[^"]+)"/,
    /"video_versions":\[\{[^}]*"url":"(https:[^"]+)"/,
    /"contentUrl":"(https:[^"]+\.mp4[^"]*)"/,
    /<meta[^>]+property=["']og:video:secure_url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+name=["']twitter:player:stream["'][^>]+content=["']([^"']+)["']/i,
    /<video[^>]+src=["']([^"']+)["']/i,
  ];
  let progressiveVideo: string | undefined;
  for (const re of videoPatterns) {
    const match = decodedDoc.match(re);
    if (match?.[1]) {
      const decoded = decodeHtmlAndJsonUrl(match[1]);
      if (!decoded || decoded.startsWith('data:')) continue;
      progressiveVideo = decoded.startsWith('http') ? decoded : new URL(decoded, baseUrl).toString();
      break;
    }
  }

  // Prefer single muxed progressive MP4 over split DASH streams
  if (progressiveVideo) {
    return { mediaUrl: progressiveVideo, isVideo: true };
  }
  if (dashVideo) {
    return { mediaUrl: dashVideo, audioUrl: dashAudio, isVideo: true };
  }

  if (!allowImageFallback) {
    return null;
  }

  const imgPatterns = [
    /class=["']EmbeddedMediaImage["'][^>]+src=["'](https:[^"']+)["']/i,
    /"display_url":"(https:[^"]+)"/,
    /<meta[^>]+property=["']og:image["'][^>]+content=["'](https:[^"']+)["']/i,
  ];
  for (const re of imgPatterns) {
    const match = decodedDoc.match(re);
    if (match?.[1]) {
      return { mediaUrl: decodeHtmlAndJsonUrl(match[1]), isVideo: false };
    }
  }

  return null;
}

function isInstagramWebPageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (
      host === 'instagram.com' ||
      host === 'www.instagram.com' ||
      host === 'm.instagram.com' ||
      host === 'instagr.am'
    ) {
      return true;
    }
    return /\/accounts\/login/i.test(u.pathname);
  } catch {
    return true;
  }
}

async function resolveViaInstagramMirror(
  mirrorHost: string,
  kindPath: 'reel' | 'p',
  shortcode: string,
  isReel: boolean,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate | null> {
  throwIfAborted(externalSignal);
  const target = `https://${mirrorHost}/${kindPath}/${shortcode}/`;
  await assertSafePublicHttpsUrl(target);
  const { signal, cleanup } = combineAbortSignals(externalSignal, 7500);
  try {
    const res = await fetch(target, {
      redirect: 'manual',
      signal,
      keepalive: false,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
        Accept: 'text/html,application/xhtml+xml,*/*',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        const resolved = new URL(loc, target).toString();
        if (isInstagramWebPageUrl(resolved)) {
          return null;
        }
        await assertSafePublicHttpsUrl(resolved);
        if (isReel && looksLikeImageUrl(resolved)) {
          return null;
        }
        const looksLikeVideo =
          !looksLikeImageUrl(resolved) && (isReel || /\.mp4|\/o1\/v\/|video/i.test(resolved));
        return { mediaUrl: resolved, isVideo: looksLikeVideo };
      }
      return null;
    }

    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (ct.startsWith('video/')) {
      return { mediaUrl: target, isVideo: true };
    }
    if (ct.startsWith('image/')) {
      return isReel ? null : { mediaUrl: target, isVideo: false };
    }

    const html = await res.text();
    const extracted = extractInstagramMediaFromHtml(html, !isReel, `https://${mirrorHost}`);
    if (!extracted || isInstagramWebPageUrl(extracted.mediaUrl)) return null;

    if (extracted.mediaUrl.includes(mirrorHost)) {
      await assertSafePublicHttpsUrl(extracted.mediaUrl);
      const probe = await fetch(extracted.mediaUrl, {
        redirect: 'manual',
        signal,
        keepalive: false,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' },
      }).catch(() => null);
      const redir = probe?.headers.get('location');
      const probeCt = probe?.headers.get('content-type') || '';
      if (isReel && (probeCt.startsWith('image/') || (redir && looksLikeImageUrl(redir)))) {
        return null;
      }
      if (redir) {
        const absRedir = new URL(redir, extracted.mediaUrl).toString();
        if (isInstagramWebPageUrl(absRedir)) return null;
        await assertSafePublicHttpsUrl(absRedir);
        return { mediaUrl: absRedir, isVideo: !looksLikeImageUrl(absRedir) };
      }
    }

    return extracted;
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    return null;
  } finally {
    cleanup();
  }
}

async function resolveInstagramFast(
  targetUrl: URL,
  shortcode: string,
  kindPath: 'reel' | 'p',
  isReel: boolean,
  requireVideo: boolean,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate[]> {
  const candidates: ResolvedMediaCandidate[] = [];
  const seen = new Set<string>();
  const push = (cand: ResolvedMediaCandidate | null) => {
    if (!cand?.mediaUrl) return;
    if (requireVideo && !cand.isVideo) return;
    if (seen.has(cand.mediaUrl)) return;
    seen.add(cand.mediaUrl);
    candidates.push(cand);
  };

  // Run Cobalt (if configured), Googlebot first-party embed, kkinstagram, and uuinstagram in parallel
  const [cobaltRes, googleEmbedRes, kkRes, uuRes] = await Promise.allSettled([
    resolveViaCobalt(targetUrl, externalSignal),
    (async () => {
      const { text: html } = await fetchTextWithTimeout(
        `https://www.instagram.com/${kindPath}/${shortcode}/embed/captioned/`,
        { 'User-Agent': GOOGLEBOT_UA, Accept: 'text/html' },
        7500,
        undefined,
        externalSignal
      );
      return extractInstagramMediaFromHtml(html, !isReel);
    })(),
    resolveViaInstagramMirror('www.kkinstagram.com', kindPath, shortcode, isReel, externalSignal),
    resolveViaInstagramMirror('www.uuinstagram.com', kindPath, shortcode, isReel, externalSignal),
  ]);

  throwIfAborted(externalSignal);
  if (cobaltRes.status === 'fulfilled') push(cobaltRes.value);
  if (googleEmbedRes.status === 'fulfilled') push(googleEmbedRes.value);
  if (kkRes.status === 'fulfilled') push(kkRes.value);
  if (uuRes.status === 'fulfilled') push(uuRes.value);

  return candidates;
}

async function resolveInstagramFallbacks(
  shortcode: string,
  kindPath: 'reel' | 'p',
  isReel: boolean,
  requireVideo: boolean,
  externalSignal?: AbortSignal
): Promise<ResolvedMediaCandidate[]> {
  const candidates: ResolvedMediaCandidate[] = [];
  const seen = new Set<string>();
  const push = (cand: ResolvedMediaCandidate | null) => {
    if (!cand?.mediaUrl) return;
    if (requireVideo && !cand.isVideo) return;
    if (seen.has(cand.mediaUrl)) return;
    seen.add(cand.mediaUrl);
    candidates.push(cand);
  };

  let isPrivateProfile = false;
  const gqlVars = encodeURIComponent(JSON.stringify({ shortcode }));
  const gqlUrl = `https://www.instagram.com/graphql/query/?query_hash=b3055c01b4b222b1a47dcaa1b638006e&variables=${gqlVars}`;

  const [embedPlainRes, fbRes, gqlRes, postGqlRes] = await Promise.allSettled([
    (async () => {
      const { text: html } = await fetchTextWithTimeout(
        `https://www.instagram.com/p/${shortcode}/embed/`,
        { 'User-Agent': GOOGLEBOT_UA, Accept: 'text/html' },
        7500,
        undefined,
        externalSignal
      );
      return extractInstagramMediaFromHtml(html, !isReel);
    })(),
    (async () => {
      const { text: html } = await fetchTextWithTimeout(
        `https://www.instagram.com/${kindPath}/${shortcode}/`,
        {
          'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
          Accept: 'text/html',
        },
        7000,
        undefined,
        externalSignal
      );
      return extractInstagramMediaFromHtml(html, !isReel);
    })(),
    (async () => {
      const gqlData = (await fetchJsonWithTimeout(
        gqlUrl,
        {
          headers: {
            'X-IG-App-ID': '936619743392459',
            Referer: `https://www.instagram.com/p/${shortcode}/`,
          },
        },
        externalSignal,
        8000
      )) as {
        data?: {
          shortcode_media?: {
            is_video?: boolean;
            video_url?: string;
            display_url?: string;
            owner?: { is_private?: boolean };
            edge_sidecar_to_children?: {
              edges?: Array<{ node?: { is_video?: boolean; video_url?: string; display_url?: string } }>;
            };
          };
        };
      };

      const found: ResolvedMediaCandidate[] = [];
      const media = gqlData.data?.shortcode_media;
      if (media?.owner?.is_private) {
        isPrivateProfile = true;
      } else {
        if (media?.video_url) found.push({ mediaUrl: media.video_url, isVideo: true });
        const sidecar = media?.edge_sidecar_to_children?.edges?.[0]?.node;
        if (sidecar?.video_url) found.push({ mediaUrl: sidecar.video_url, isVideo: true });
        if (!isReel && (media?.display_url || sidecar?.display_url)) {
          found.push({ mediaUrl: (media?.display_url || sidecar?.display_url)!, isVideo: false });
        }
      }
      return found;
    })(),
    (async () => {
      const formBody = new URLSearchParams({
        variables: JSON.stringify({ shortcode }),
        doc_id: '10015901848480474',
        lsd: 'AVqbxe3J_YA',
      }).toString();
      const postData = (await fetchJsonWithTimeout(
        'https://www.instagram.com/api/graphql',
        {
          method: 'POST',
          headers: {
            'User-Agent': CHROME_UA,
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-IG-App-ID': '936619743392459',
            'X-FB-LSD': 'AVqbxe3J_YA',
            'X-ASBD-ID': '129477',
            'Sec-Fetch-Site': 'same-origin',
            Referer: `https://www.instagram.com/${kindPath}/${shortcode}/`,
          },
          body: formBody,
        },
        externalSignal,
        8000
      )) as {
        data?: {
          xdt_shortcode_media?: {
            is_video?: boolean;
            video_url?: string;
            video_versions?: Array<{ url?: string }>;
            display_url?: string;
            owner?: { is_private?: boolean };
            edge_sidecar_to_children?: {
              edges?: Array<{
                node?: {
                  is_video?: boolean;
                  video_url?: string;
                  video_versions?: Array<{ url?: string }>;
                  display_url?: string;
                };
              }>;
            };
          };
        };
      };

      const found: ResolvedMediaCandidate[] = [];
      const xdt = postData.data?.xdt_shortcode_media;
      if (xdt?.owner?.is_private) {
        isPrivateProfile = true;
      } else {
        const mainVideo = xdt?.video_url || xdt?.video_versions?.[0]?.url;
        if (mainVideo) found.push({ mediaUrl: mainVideo, isVideo: true });
        const sidecar = xdt?.edge_sidecar_to_children?.edges?.[0]?.node;
        const sidecarVideo = sidecar?.video_url || sidecar?.video_versions?.[0]?.url;
        if (sidecarVideo) found.push({ mediaUrl: sidecarVideo, isVideo: true });
        if (!isReel && (xdt?.display_url || sidecar?.display_url)) {
          found.push({ mediaUrl: (xdt?.display_url || sidecar?.display_url)!, isVideo: false });
        }
      }
      return found;
    })(),
  ]);

  throwIfAborted(externalSignal);
  if (isPrivateProfile) {
    throw new Error('Este perfil do Instagram é privado.');
  }

  if (embedPlainRes.status === 'fulfilled') push(embedPlainRes.value);
  if (fbRes.status === 'fulfilled' && fbRes.value && (fbRes.value.isVideo || !isReel)) {
    push(fbRes.value);
  }
  if (gqlRes.status === 'fulfilled') {
    for (const c of gqlRes.value) push(c);
  }
  if (postGqlRes.status === 'fulfilled') {
    for (const c of postGqlRes.value) push(c);
  }

  return candidates;
}

export async function downloadSocialMedia(
  rawUrl: string,
  maxDownloadMb = 50,
  requireVideo = false,
  externalSignal?: AbortSignal
): Promise<DownloadedMedia> {
  throwIfAborted(externalSignal);
  const check = validateSocialMediaUrl(rawUrl);
  if (!check.valid) {
    throw new Error(check.reason);
  }

  const safeMaxMb = Math.max(5, Math.min(100, Number(maxDownloadMb) || 50));
  const maxBytes = safeMaxMb * 1024 * 1024;
  const { url, platform } = check;

  if (platform === 'x') {
    try {
      const resolved = await resolveXTwitter(url, externalSignal);
      const saved = await streamMediaToFile(
        resolved.mediaUrl,
        resolved.isVideo ? '.mp4' : '.jpg',
        maxBytes,
        'x',
        undefined,
        externalSignal
      );
      return {
        filePath: saved.filePath,
        platform,
        mimeType: saved.contentType,
        isVideo: resolved.isVideo || saved.contentType.startsWith('video/'),
        sourceTitle: resolved.title,
      };
    } catch (err) {
      if (externalSignal?.aborted) throw err;
      const yt = await resolveViaYtDlp(url, 'x', safeMaxMb, externalSignal);
      if (yt) return yt;
      throw err;
    }
  }

  if (platform === 'tiktok') {
    let resolved: ResolvedMediaCandidate | null = null;
    try {
      resolved = await resolveTikTok(url, externalSignal);
      const saved = await streamMediaToFile(
        resolved.mediaUrl,
        resolved.isVideo ? '.mp4' : '.jpg',
        maxBytes,
        'tiktok',
        resolved.cookieFilePath,
        externalSignal
      );
      return {
        filePath: saved.filePath,
        platform,
        mimeType: saved.contentType,
        isVideo: resolved.isVideo || saved.contentType.startsWith('video/'),
        sourceTitle: resolved.title,
      };
    } catch (err) {
      if (externalSignal?.aborted) throw err;
      const yt = await resolveViaYtDlp(url, 'tiktok', safeMaxMb, externalSignal);
      if (yt) return yt;
      throw err;
    } finally {
      safeUnlink(resolved?.cookieFilePath);
    }
  }

  // Instagram: try fast primary candidates first, then parallel fallbacks + yt-dlp
  let targetUrl = url;
  if (url.hostname === 'instagr.am' || url.pathname.includes('/share/')) {
    targetUrl = await expandSocialRedirects(url, 'instagram', externalSignal);
  }
  const cleanPath = targetUrl.pathname.replace(/\/+$/, '');
  const shortcodeMatch = cleanPath.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  const rawKind = shortcodeMatch?.[1]?.toLowerCase() || 'reel';
  const shortcode = shortcodeMatch?.[2] || '';
  const isReelPath = rawKind === 'reel' || rawKind === 'reels' || rawKind === 'tv';
  const mustBeVideo = requireVideo || isReelPath;
  const kindPath: 'reel' | 'p' = rawKind === 'p' ? 'p' : 'reel';

  let lastError: unknown = null;

  const tryDownloadCandidates = async (candidates: ResolvedMediaCandidate[]): Promise<DownloadedMedia | null> => {
    for (const candidate of candidates) {
      throwIfAborted(externalSignal);
      let saved: { filePath: string; contentType: string } | null = null;
      let savedAudio: { filePath: string; contentType: string } | null = null;
      try {
        const [vidRes, audRes] = await Promise.all([
          streamMediaToFile(
            candidate.mediaUrl,
            candidate.isVideo ? '.mp4' : '.jpg',
            maxBytes,
            'instagram',
            candidate.cookieFilePath,
            externalSignal
          ),
          candidate.audioUrl
            ? streamMediaToFile(
                candidate.audioUrl,
                '.m4a',
                Math.min(maxBytes, 8 * 1024 * 1024),
                'instagram',
                undefined,
                externalSignal
              ).catch(() => null)
            : Promise.resolve(null),
        ]);
        saved = vidRes;
        savedAudio = audRes;

        if (mustBeVideo && saved.contentType.startsWith('image/')) {
          safeUnlink(saved.filePath);
          safeUnlink(savedAudio?.filePath);
          lastError = new Error('Link de vídeo retornou apenas imagem de capa.');
          continue;
        }

        return {
          filePath: saved.filePath,
          audioFilePath: savedAudio?.filePath,
          platform,
          mimeType: saved.contentType,
          isVideo: candidate.isVideo || saved.contentType.startsWith('video/'),
          sourceTitle: candidate.title,
        };
      } catch (err) {
        safeUnlink(saved?.filePath);
        safeUnlink(savedAudio?.filePath);
        if (externalSignal?.aborted) throw err;
        lastError = err;
      } finally {
        safeUnlink(candidate.cookieFilePath);
      }
    }
    return null;
  };

  try {
    if (shortcode) {
      const fastCandidates = await resolveInstagramFast(
        targetUrl,
        shortcode,
        kindPath,
        mustBeVideo,
        mustBeVideo,
        externalSignal
      );
      const fastHit = await tryDownloadCandidates(fastCandidates);
      if (fastHit) return fastHit;

      const fallbackCandidates = await resolveInstagramFallbacks(
        shortcode,
        kindPath,
        mustBeVideo,
        mustBeVideo,
        externalSignal
      );
      const fallbackHit = await tryDownloadCandidates(fallbackCandidates);
      if (fallbackHit) return fallbackHit;
    } else {
      const cobalt = await resolveViaCobalt(targetUrl, externalSignal).catch(() => null);
      if (cobalt) {
        const cobaltHit = await tryDownloadCandidates([cobalt]);
        if (cobaltHit) return cobaltHit;
      }
    }

    if (lastError instanceof Error) {
      throw lastError;
    }
    throw new Error('Não foi possível baixar essa mídia do Instagram no momento.');
  } catch (err) {
    if (externalSignal?.aborted) throw err;
    const yt = await resolveViaYtDlp(url, 'instagram', safeMaxMb, externalSignal);
    if (yt) return yt;
    throw err;
  }
}
