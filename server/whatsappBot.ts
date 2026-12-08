import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  getMediaKeys,
  getUrlFromDirectPath,
  prepareWAMessageMedia,
  proto,
  useMultiFileAuthState,
  type GroupMetadata,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { configStore, type StickerFraming } from './configStore.ts';
import {
  createFastSignalKeyStore,
  createFastUserDevicesCache,
  type FastSignalKeyStoreHandle,
} from './fastSignalStore.ts';
import { resolveSafeTempPath } from './security.ts';
import { historyStore } from './historyStore.ts';
import { downloadSocialMedia, extractFirstSupportedUrl } from './socialDownloader.ts';
import { buildSticker, buildTestStickerBuffer } from './stickerEngine.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const AUTH_DIR = path.join(DATA_DIR, 'auth_info');
const TMP_DIR = path.resolve(process.cwd(), 'tmp');
const JOB_WATCHDOG_MS = 120000;

export type ConnectionState = 'disconnected' | 'connecting' | 'qr' | 'pairing' | 'connected';
export type ConnectionQuality = 'excelente' | 'estavel' | 'instavel' | 'offline';

export interface ActivityLog {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
  groupName?: string;
}

export interface QueueItemSnapshot {
  id: string;
  position: number;
  requesterName: string;
  groupName: string;
  command: string;
  status: 'queued' | 'processing';
  createdAt: string;
}

interface InternalQueueJob {
  id: string;
  requesterName: string;
  groupJid: string;
  groupName: string;
  command: string;
  status: 'queued' | 'processing';
  createdAt: string;
  sock: WASocket;
  msg: WAMessage;
  socialUrl: string | null;
  mediaMsg: WAMessage | null;
  withAudio: boolean;
  framing: StickerFraming;
  isPrivate?: boolean;
  privateAltJid?: string;
  privatePhone?: string;
  timedOut?: boolean;
  abortController?: AbortController;
}

export interface GlobalProtectionSnapshot {
  enabled: boolean;
  sentLastMinute: number;
  maxPerMinute: number;
  sentLastHour: number;
  maxPerHour: number;
  clearsLastMinute: number;
  maxClearsPerMinute: number;
  minSendDelayMs: number;
  cooldownActiveUntil: string | null;
  blockedRequests: number;
}

export interface BotRuntimeSnapshot {
  connectionState: ConnectionState;
  connectionQuality: ConnectionQuality;
  socketLatencyMs: number | null;
  connectedAt: string | null;
  lastHealthCheckAt: string | null;
  qrDataUrl: string | null;
  pairingCode: string | null;
  connectedUser: { id: string; name: string } | null;
  lastDisconnectReason: string | null;
  reconnectAttempts: number;
  hasSavedSession: boolean;
  sessionVersion: number;
  queue: QueueItemSnapshot[];
  maxQueueSize: number;
  historyArchiveCount: number;
  globalProtection: GlobalProtectionSnapshot;
}

function ensureDirs(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
}

function normalizePhoneDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

function isCredsAuthenticated(creds?: { registered?: boolean; me?: { id?: string } } | null): boolean {
  return Boolean(creds?.me?.id || creds?.registered);
}

function unwrapMessage(m: proto.IMessage | null | undefined): proto.IMessage | null {
  let current = m || null;
  for (let i = 0; i < 6 && current; i++) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
    } else if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
    } else if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
    } else if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message;
    } else if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
    } else if (current.editedMessage?.message?.protocolMessage?.editedMessage) {
      current = current.editedMessage.message.protocolMessage.editedMessage;
    } else if ((current as { groupMentionedMessage?: { message?: proto.IMessage } }).groupMentionedMessage?.message) {
      current = (current as { groupMentionedMessage?: { message?: proto.IMessage } }).groupMentionedMessage!.message!;
    } else if ((current as { botInvokeMessage?: { message?: proto.IMessage } }).botInvokeMessage?.message) {
      current = (current as { botInvokeMessage?: { message?: proto.IMessage } }).botInvokeMessage!.message!;
    } else {
      break;
    }
  }
  return current;
}

function extractTextFromProto(raw: proto.IMessage | null | undefined): string {
  const m = unwrapMessage(raw);
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  ).trim();
}

function extractMessageText(msg: WAMessage): string {
  return extractTextFromProto(msg.message);
}

function extractQuotedText(msg: WAMessage): string {
  const m = unwrapMessage(msg.message);
  if (!m) return '';
  const quoted =
    m.extendedTextMessage?.contextInfo?.quotedMessage ||
    m.imageMessage?.contextInfo?.quotedMessage ||
    m.videoMessage?.contextInfo?.quotedMessage ||
    m.documentMessage?.contextInfo?.quotedMessage ||
    m.ptvMessage?.contextInfo?.quotedMessage ||
    m.stickerMessage?.contextInfo?.quotedMessage;
  return extractTextFromProto(quoted);
}

const execFileAsync = promisify(execFile);
const SILENT_PINO = pino({ level: 'silent' }) as unknown as Parameters<typeof makeWASocket>[0]['logger'];

function isMediaDocumentMessage(doc: proto.Message.IDocumentMessage | null | undefined): boolean {
  if (!doc) return false;
  const mime = (doc.mimetype || '').toLowerCase();
  if (mime.startsWith('video/') || mime.startsWith('image/')) return true;
  const name = (doc.fileName || '').toLowerCase();
  return /\.(?:mp4|mov|mkv|webm|avi|m4v|gif|jpe?g|png|webp)$/.test(name);
}

function normalizePlayableMediaProto(m: proto.IMessage | null | undefined): proto.IMessage | null {
  if (!m) return null;
  if (m.imageMessage || m.videoMessage || m.stickerMessage) return m;
  if (m.ptvMessage) {
    // Delete ptvMessage key so Baileys getContentType() resolves videoMessage instead of throwing on ptvMessage
    const { ptvMessage, ...rest } = m;
    return { ...rest, videoMessage: ptvMessage };
  }
  if (isMediaDocumentMessage(m.documentMessage)) return m;
  return null;
}

function hasDirectOrQuotedMedia(msg: WAMessage): WAMessage | null {
  const m = unwrapMessage(msg.message);
  if (!m) return null;
  const direct = normalizePlayableMediaProto(m);
  if (direct) {
    return { ...msg, message: direct };
  }
  const ctx =
    m.extendedTextMessage?.contextInfo ||
    m.documentMessage?.contextInfo ||
    m.imageMessage?.contextInfo ||
    m.videoMessage?.contextInfo ||
    m.ptvMessage?.contextInfo ||
    m.stickerMessage?.contextInfo;
  const quoted = normalizePlayableMediaProto(unwrapMessage(ctx?.quotedMessage));
  if (quoted) {
    return {
      key: {
        remoteJid: msg.key.remoteJid,
        id: ctx?.stanzaId || msg.key.id,
        participant: ctx?.participant || undefined,
      },
      message: quoted,
    };
  }
  return null;
}

function throwIfJobAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  if (reason instanceof Error) throw reason;
  throw new Error(typeof reason === 'string' && reason ? reason : 'Operação cancelada por tempo limite.');
}

function formatFriendlyJobError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Erro desconhecido ao processar mídia.');
  if (/Unexpected end of JSON input|Unexpected token .* in JSON|JSON/i.test(raw) && !raw.includes('não-JSON')) {
    return 'Falha temporária de comunicação com o servidor (resposta incompleta). Tente novamente em alguns segundos.';
  }
  return raw || 'Erro desconhecido ao processar mídia.';
}

async function curlDownloadWhatsAppEncrypted(
  mediaProto: { url?: string | null; directPath?: string | null; mediaKey?: Uint8Array | null },
  mediaType: 'video' | 'image' | 'document' | 'sticker',
  signal?: AbortSignal
): Promise<Buffer> {
  throwIfJobAborted(signal);
  if (!mediaProto.mediaKey) {
    throw new Error('Chave de mídia ausente.');
  }
  let downloadUrl = '';
  if (mediaProto.directPath) {
    downloadUrl = getUrlFromDirectPath(mediaProto.directPath, 'mmg.whatsapp.net');
  } else if (mediaProto.url && mediaProto.url.startsWith('https://')) {
    const parsed = new URL(mediaProto.url);
    if (parsed.hostname.endsWith('.whatsapp.net') && parsed.hostname !== 'a.whatsapp.net') {
      downloadUrl = parsed.toString();
    }
  }
  if (!downloadUrl) {
    throw new Error('URL de mídia WhatsApp inválida.');
  }

  const tmpEnc = resolveSafeTempPath(
    TMP_DIR,
    `enc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.bin`
  );
  try {
    await execFileAsync(
      'curl',
      [
        '-4',
        '-fsSL',
        '--proto',
        '=https',
        '--max-redirs',
        '3',
        '--connect-timeout',
        '7',
        '--max-time',
        '28',
        '-H',
        'Origin: https://web.whatsapp.com',
        '-o',
        tmpEnc,
        downloadUrl,
      ],
      { timeout: 30000, signal }
    );
    const encData = fs.readFileSync(tmpEnc);
    if (encData.length <= 10) {
      throw new Error('Mídia criptografada veio vazia.');
    }
    const keys = await getMediaKeys(mediaProto.mediaKey, mediaType);
    const ciphertext = encData.subarray(0, encData.length - 10);
    const decipher = crypto.createDecipheriv('aes-256-cbc', keys.cipherKey, keys.iv);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } finally {
    if (fs.existsSync(tmpEnc)) fs.unlinkSync(tmpEnc);
  }
}

async function downloadWhatsAppMediaWithRetry(
  sock: WASocket,
  mediaMsg: WAMessage,
  signal?: AbortSignal
): Promise<Buffer> {
  let currentMsg = mediaMsg;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    throwIfJobAborted(signal);
    try {
      return await downloadMediaMessage(
        currentMsg,
        'buffer',
        {},
        {
          logger: SILENT_PINO as unknown as Parameters<typeof downloadMediaMessage>[3] extends infer C
            ? C extends { logger: infer L }
              ? L
              : never
            : never,
          reuploadRequest: (m) => sock.updateMediaMessage(m),
        }
      );
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
      const status = (err as { status?: number; output?: { statusCode?: number } })?.status ??
        (err as { output?: { statusCode?: number } })?.output?.statusCode;
      if ((status === 403 || status === 404 || status === 410) && attempt < 2) {
        currentMsg = await sock.updateMediaMessage(currentMsg).catch(() => currentMsg);
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
      }
    }
  }

  // Fallback via curl -4 if Node undici threw `fetch failed` against mmg.whatsapp.net
  const inner = unwrapMessage(currentMsg.message);
  if (inner?.videoMessage) {
    return curlDownloadWhatsAppEncrypted(inner.videoMessage, 'video', signal);
  }
  if (inner?.imageMessage) {
    return curlDownloadWhatsAppEncrypted(inner.imageMessage, 'image', signal);
  }
  if (inner?.stickerMessage) {
    return curlDownloadWhatsAppEncrypted(inner.stickerMessage, 'sticker', signal);
  }
  if (inner?.documentMessage) {
    return curlDownloadWhatsAppEncrypted(inner.documentMessage, 'document', signal);
  }

  throw lastError instanceof Error ? lastError : new Error('Falha ao baixar mídia do WhatsApp.');
}

function resolveRequesterLabel(msg: WAMessage): string {
  const push = msg.pushName?.trim();
  if (push) return push;
  const participant = msg.key.participant || '';
  const digits = participant.split('@')[0];
  return digits ? `+${digits}` : 'Membro';
}

class WhatsAppBotManager extends EventEmitter {
  private sock: WASocket | null = null;
  private state: ConnectionState = 'disconnected';
  private connectionQuality: ConnectionQuality = 'offline';
  private socketLatencyMs: number | null = null;
  private connectedAt: string | null = null;
  private lastHealthCheckAt: string | null = null;
  private qrDataUrl: string | null = null;
  private pairingCode: string | null = null;
  private connectedUser: { id: string; name: string } | null = null;
  private lastDisconnectReason: string | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private healthInterval: NodeJS.Timeout | null = null;
  private manualDisconnect = false;
  private logs: ActivityLog[] = [];
  private isStarting = false;
  private activeConnectResolver: (() => void) | null = null;
  private senderCooldowns = new Map<string, number>();
  private unknownPrivateReplyCooldowns = new Map<string, number>();
  private requestQueue: InternalQueueJob[] = [];
  private activeWorkers = 0;
  private recentMessages = new Map<string, proto.IMessage>();
  private welcomeBuffers = new Map<string, { jids: Set<string>; timer: NodeJS.Timeout }>();
  private sessionVersion = 0;
  private lastCredsBumpAt = 0;
  private pendingCredsSave: Promise<void> = Promise.resolve();
  private cachedWaVersion: { version: [number, number, number]; fetchedAt: number } | null = null;
  private activeKeyStore: FastSignalKeyStoreHandle | null = null;
  private userDevicesCache = createFastUserDevicesCache(path.join(AUTH_DIR, 'devices-cache.json'));
  private groupMetadataCache = new Map<string, { data: GroupMetadata; expiresAt: number }>();
  private inFlightGroupMetadata = new Map<string, Promise<GroupMetadata | undefined>>();
  private groupSendChains = new Map<string, Promise<unknown>>();
  private globalSendTimestamps: number[] = [];
  private globalClearTimestamps: number[] = [];
  private lastGlobalSendAt = 0;
  private lastGlobalClearAt = 0;
  private globalSendGateChain: Promise<unknown> = Promise.resolve();
  private globalClearGateChain: Promise<unknown> = Promise.resolve();
  private pendingClearJids = new Set<string>();
  private globalCooldownUntil = 0;
  private blockedGlobalRequests = 0;
  private globalLimitNoticeCooldowns = new Map<string, number>();
  private recentHistoryDeliveries = new Map<string, number>();
  private historyDeliveryChain: Promise<unknown> = Promise.resolve();

  constructor() {
    super();
    ensureDirs();
    this.restoreFromEnvIfNeeded();
  }

  private rememberMessage(msg: WAMessage): void {
    const id = msg.key?.id;
    if (!id || !msg.message) return;
    if (this.recentMessages.size >= 300) {
      const oldestKey = this.recentMessages.keys().next().value;
      if (oldestKey) this.recentMessages.delete(oldestKey);
    }
    this.recentMessages.set(id, msg.message);
  }

  private setCachedGroupMetadata(meta: GroupMetadata): void {
    if (!meta?.id) return;
    if (this.groupMetadataCache.has(meta.id)) {
      this.groupMetadataCache.delete(meta.id);
    }
    this.groupMetadataCache.set(meta.id, {
      data: meta,
      expiresAt: Date.now() + 20 * 60 * 1000,
    });
    while (this.groupMetadataCache.size > 200) {
      const oldest = this.groupMetadataCache.keys().next().value;
      if (!oldest) break;
      this.groupMetadataCache.delete(oldest);
    }
  }

  private hasFreshGroupMetadata(jid: string): boolean {
    const entry = this.groupMetadataCache.get(jid);
    return Boolean(entry && Date.now() <= entry.expiresAt);
  }

  private async getCachedGroupMetadata(jid: string): Promise<GroupMetadata | undefined> {
    const existing = this.groupMetadataCache.get(jid);
    if (existing && Date.now() <= existing.expiresAt) {
      return existing.data;
    }

    const inFlight = this.inFlightGroupMetadata.get(jid);
    if (inFlight) return inFlight;

    if (!this.sock) return existing?.data;

    const sockRef = this.sock;
    const promise = sockRef
      .groupMetadata(jid)
      .then((meta) => {
        if (meta) {
          this.setCachedGroupMetadata(meta);
        }
        return meta;
      })
      .catch(() => existing?.data)
      .finally(() => {
        this.inFlightGroupMetadata.delete(jid);
      });

    this.inFlightGroupMetadata.set(jid, promise);
    return promise;
  }

  private withGroupSendLock<T>(jid: string, work: () => Promise<T>): Promise<T> {
    const prev = this.groupSendChains.get(jid) || Promise.resolve();
    const run = prev.then(work, work);
    const tracked = run.then(
      () => undefined,
      () => undefined
    );
    this.groupSendChains.set(jid, tracked);
    tracked.finally(() => {
      if (this.groupSendChains.get(jid) === tracked) {
        this.groupSendChains.delete(jid);
      }
    });
    return run;
  }

  private sendGroupReaction(
    sock: WASocket,
    jid: string,
    key: WAMessage['key'],
    emoji: string,
    isGroup = true
  ): void {
    this.withGroupSendLock(jid, () =>
      Promise.race([
        sock.sendMessage(
          jid,
          { react: { text: emoji, key } },
          isGroup ? { useCachedGroupMetadata: true } : undefined
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 8000)),
      ])
    ).catch(() => {});
  }

  private pruneGlobalWindows(now = Date.now()): {
    sentLastMinute: number;
    sentLastHour: number;
    clearsLastMinute: number;
  } {
    const hourCutoff = now - 3_600_000;
    const minCutoff = now - 60_000;
    while (this.globalSendTimestamps.length > 0 && this.globalSendTimestamps[0] < hourCutoff) {
      this.globalSendTimestamps.shift();
    }
    while (this.globalClearTimestamps.length > 0 && this.globalClearTimestamps[0] < minCutoff) {
      this.globalClearTimestamps.shift();
    }
    let sentLastMinute = 0;
    for (let i = this.globalSendTimestamps.length - 1; i >= 0; i--) {
      if (this.globalSendTimestamps[i] >= minCutoff) {
        sentLastMinute += 1;
      } else {
        break;
      }
    }
    return {
      sentLastMinute,
      sentLastHour: this.globalSendTimestamps.length,
      clearsLastMinute: this.globalClearTimestamps.length,
    };
  }

  private getGlobalProtectionSnapshot(): GlobalProtectionSnapshot {
    const cfg = configStore.get();
    const now = Date.now();
    const counts = this.pruneGlobalWindows(now);
    return {
      enabled: cfg.optimization.globalLimitEnabled ?? true,
      sentLastMinute: counts.sentLastMinute,
      maxPerMinute: cfg.optimization.globalMaxStickersPerMinute || 12,
      sentLastHour: counts.sentLastHour,
      maxPerHour: cfg.optimization.globalMaxStickersPerHour || 180,
      clearsLastMinute: counts.clearsLastMinute,
      maxClearsPerMinute: cfg.optimization.globalMaxClearsPerMinute || 6,
      minSendDelayMs: cfg.optimization.globalMinSendDelayMs ?? 1200,
      cooldownActiveUntil:
        this.globalCooldownUntil > now ? new Date(this.globalCooldownUntil).toISOString() : null,
      blockedRequests: this.blockedGlobalRequests,
    };
  }

  private isWhatsAppRateLimitError(err: unknown): boolean {
    const e = err as { status?: number; output?: { statusCode?: number }; message?: string };
    const status = e?.status ?? e?.output?.statusCode;
    if (status === 429 || status === 420) return true;
    const msg = e?.message || '';
    return /rate[-_ ]?overlimit|too many|temporarily blocked|spam|429|420/i.test(msg);
  }

  private triggerGlobalSafetyCooldown(): void {
    const now = Date.now();
    const wasActive = this.globalCooldownUntil > now;
    this.globalCooldownUntil = Math.max(this.globalCooldownUntil, now + 45_000);
    if (!wasActive) {
      this.addLog(
        'warn',
        'Proteção Anti-Ban: limite temporário do WhatsApp detectado. Pausando envios por 45s para proteger o número.'
      );
      this.emit('update', this.getSnapshot());
    }
  }

  private checkGlobalAllowance(includeQueue = true): {
    allowed: boolean;
    reason?: string;
    waitSec?: number;
  } {
    const cfg = configStore.get();
    if (!(cfg.optimization.globalLimitEnabled ?? true)) {
      return { allowed: true };
    }
    const now = Date.now();
    if (this.globalCooldownUntil > now) {
      const waitSec = Math.max(1, Math.ceil((this.globalCooldownUntil - now) / 1000));
      return {
        allowed: false,
        waitSec,
        reason: 'Pausa preventiva anti-ban ativa no WhatsApp',
      };
    }

    const { sentLastMinute, sentLastHour } = this.pruneGlobalWindows(now);
    const pendingCount = includeQueue ? this.requestQueue.length : 0;
    const maxPerMin = cfg.optimization.globalMaxStickersPerMinute || 12;
    const maxPerHour = cfg.optimization.globalMaxStickersPerHour || 180;

    if (sentLastMinute + pendingCount >= maxPerMin) {
      return {
        allowed: false,
        waitSec: 15,
        reason: `Limite global por minuto atingido (${maxPerMin}/min)`,
      };
    }
    if (sentLastHour + pendingCount >= maxPerHour) {
      return {
        allowed: false,
        waitSec: 120,
        reason: `Limite global por hora atingido (${maxPerHour}/h)`,
      };
    }
    return { allowed: true };
  }

  private handleGlobalLimitBlocked(
    sock: WASocket,
    jid: string,
    msg: WAMessage,
    reason: string,
    waitSec: number,
    isPrivate: boolean
  ): void {
    this.blockedGlobalRequests += 1;
    this.addLog(
      'warn',
      `Proteção Global Anti-Ban bloqueou pedido: ${reason}.`,
      isPrivate ? 'Privado' : 'Grupo'
    );
    this.emit('update', this.getSnapshot());

    const now = Date.now();
    const lastNotice = this.globalLimitNoticeCooldowns.get(jid) || 0;
    if (now - lastNotice < 60_000) {
      return;
    }
    this.globalLimitNoticeCooldowns.set(jid, now);
    if (this.globalLimitNoticeCooldowns.size > 300) {
      this.globalLimitNoticeCooldowns.clear();
    }

    const noticeText = `Proteção anti-ban: ${reason}. Aguarde cerca de ${waitSec}s antes de pedir novamente para proteger o número.`;
    this.withGroupSendLock(jid, async () => {
      await sock
        .sendMessage(
          jid,
          { text: noticeText },
          isPrivate ? { quoted: msg } : { quoted: msg, useCachedGroupMetadata: true }
        )
        .catch(() => undefined);
    }).catch(() => {});
  }

  private async sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return;
    throwIfJobAborted(signal);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new Error('Pedido cancelado.'));
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  private waitForGlobalSendSlot(signal?: AbortSignal, minOverrideMs = 0): Promise<void> {
    const run = this.globalSendGateChain.then(async () => {
      throwIfJobAborted(signal);
      const cfg = configStore.get();
      const enabled = cfg.optimization.globalLimitEnabled ?? true;

      if (enabled) {
        const now = Date.now();
        if (this.globalCooldownUntil > now) {
          const remaining = this.globalCooldownUntil - now;
          if (remaining > 20_000) {
            throw new Error('Pausa anti-ban ativa para proteger o número do WhatsApp.');
          }
          await this.sleepAbortable(remaining, signal);
        }

        const baseDelay = Math.max(cfg.optimization.globalMinSendDelayMs ?? 1200, minOverrideMs);
        if (baseDelay > 0 && this.lastGlobalSendAt > 0) {
          const jitter = Math.floor(Math.random() * 250);
          const waitMs = this.lastGlobalSendAt + baseDelay + jitter - Date.now();
          if (waitMs > 0) {
            await this.sleepAbortable(waitMs, signal);
          }
        }
      }

      const sentAt = Date.now();
      this.lastGlobalSendAt = sentAt;
      this.globalSendTimestamps.push(sentAt);
      this.pruneGlobalWindows(sentAt);
    });

    this.globalSendGateChain = run.catch(() => undefined);
    return run;
  }

  private schedulePrivateChatClear(
    sock: WASocket,
    jid: string,
    anchorMsg: WAMessage,
    excludeJobId?: string,
    delayMs = 950,
    silentLog = false
  ): void {
    const msgId = anchorMsg.key?.id;
    if (!msgId) return;
    if (this.pendingClearJids.has(jid)) return;
    this.pendingClearJids.add(jid);

    const timer = setTimeout(() => {
      const enqueueClear = this.globalClearGateChain.then(async () => {
        try {
          if (this.sock !== sock || this.state !== 'connected') return;
          if (excludeJobId && this.requestQueue.some((j) => j.id !== excludeJobId && j.groupJid === jid)) {
            return;
          }
          if (!excludeJobId && this.requestQueue.some((j) => j.groupJid === jid)) {
            return;
          }

          const cfg = configStore.get();
          const globalEnabled = cfg.optimization.globalLimitEnabled ?? true;
          if (globalEnabled) {
            if (this.globalCooldownUntil > Date.now()) {
              return;
            }
            const maxClears = Math.max(1, cfg.optimization.globalMaxClearsPerMinute || 6);
            const minGapMs = Math.max(2500, Math.floor(60_000 / maxClears));
            if (this.lastGlobalClearAt > 0) {
              const waitGap = this.lastGlobalClearAt + minGapMs - Date.now();
              if (waitGap > 0) {
                await new Promise((r) => setTimeout(r, waitGap));
              }
            }
            const { clearsLastMinute } = this.pruneGlobalWindows();
            if (clearsLastMinute >= maxClears && this.globalClearTimestamps[0]) {
              const waitWindow = this.globalClearTimestamps[0] + 60_500 - Date.now();
              if (waitWindow > 0 && waitWindow <= 45_000) {
                await new Promise((r) => setTimeout(r, waitWindow));
              } else if (waitWindow > 45_000) {
                return;
              }
            }
          }

          if (this.sock !== sock || this.state !== 'connected') return;

          await this.withGroupSendLock(jid, async () => {
            if (this.sock !== sock || this.state !== 'connected') return;
            const msgTs = Number(anchorMsg.messageTimestamp) || Math.floor(Date.now() / 1000);
            const payload = {
              delete: true as const,
              lastMessages: [
                {
                  key: {
                    remoteJid: anchorMsg.key?.remoteJid || jid,
                    id: msgId,
                    fromMe: Boolean(anchorMsg.key?.fromMe),
                  },
                  messageTimestamp: msgTs,
                },
              ],
            };

            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                await sock.chatModify(payload, jid);
                const clearedAt = Date.now();
                this.lastGlobalClearAt = clearedAt;
                this.globalClearTimestamps.push(clearedAt);
                this.pruneGlobalWindows(clearedAt);
                configStore.recordDeletedPrivateMsg();
                if (!silentLog) {
                  this.addLog(
                    'info',
                    'Conversa privada apagada automaticamente após o envio para economizar memória.',
                    'Privado'
                  );
                }
                this.emit('update', this.getSnapshot());
                return;
              } catch (err) {
                if (this.isWhatsAppRateLimitError(err)) {
                  this.triggerGlobalSafetyCooldown();
                  return;
                }
                if (attempt === 0) {
                  await new Promise((r) => setTimeout(r, 650));
                  continue;
                }
                const reason = (err as Error)?.message || 'erro desconhecido';
                this.addLog('warn', `Não foi possível limpar conversa privada (${jid}): ${reason}`, 'Privado');
              }
            }
          });
        } finally {
          this.pendingClearJids.delete(jid);
        }
      });

      this.globalClearGateChain = enqueueClear.catch(() => undefined);
    }, delayMs);
    timer.unref();
  }

  async flushAuthKeys(): Promise<void> {
    await this.pendingCredsSave.catch(() => {});
    await this.activeKeyStore?.flush().catch(() => {});
    this.userDevicesCache.flush();
  }

  private restoreFromEnvIfNeeded(): void {
    const credsPath = path.join(AUTH_DIR, 'creds.json');
    const envB64 = process.env.WHATSAPP_SESSION_B64?.trim();
    if (!fs.existsSync(credsPath) && envB64) {
      try {
        this.importSessionBase64(envB64);
        this.addLog('info', 'Sessão WhatsApp restaurada da variável WHATSAPP_SESSION_B64.');
      } catch {
        this.addLog('warn', 'Falha ao restaurar WHATSAPP_SESSION_B64. Faça login via QR Code ou Código.');
      }
    }
  }

  hasSavedSession(): boolean {
    const credsPath = path.join(AUTH_DIR, 'creds.json');
    if (!fs.existsSync(credsPath)) return false;
    try {
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf-8')) as {
        registered?: boolean;
        me?: { id?: string };
      };
      return isCredsAuthenticated(parsed);
    } catch {
      return false;
    }
  }

  exportSessionBase64(): string {
    ensureDirs();
    if (!fs.existsSync(AUTH_DIR)) return '';
    const files = fs.readdirSync(AUTH_DIR);
    const bundle: Record<string, string> = {};
    for (const file of files) {
      if (file.endsWith('.tmp') || file.endsWith('.bak')) continue;
      const fullPath = path.join(AUTH_DIR, file);
      if (fs.statSync(fullPath).isFile()) {
        bundle[file] = fs.readFileSync(fullPath, 'utf-8');
      }
    }
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(bundle), 'utf-8'));
    return gz.toString('base64');
  }

  importSessionBase64(b64: string): void {
    ensureDirs();
    const raw = zlib.gunzipSync(Buffer.from(b64.trim(), 'base64')).toString('utf-8');
    const bundle = JSON.parse(raw) as Record<string, string>;
    if (!bundle || typeof bundle !== 'object' || !bundle['creds.json']) {
      throw new Error('Pacote de sessão inválido (creds.json ausente).');
    }
    for (const file of fs.readdirSync(AUTH_DIR)) {
      fs.rmSync(path.join(AUTH_DIR, file), { recursive: true, force: true });
    }
    for (const [name, content] of Object.entries(bundle)) {
      const safePath = resolveSafeTempPath(AUTH_DIR, name);
      fs.writeFileSync(safePath, String(content), 'utf-8');
    }
    this.userDevicesCache.reload();
  }

  addLog(level: ActivityLog['level'], message: string, groupName?: string): void {
    const entry: ActivityLog = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      level,
      message,
      groupName,
    };
    this.logs = [entry, ...this.logs].slice(0, 80);
    this.emit('update', this.getSnapshot());
  }

  getLogs(): ActivityLog[] {
    return this.logs;
  }

  getSnapshot(): BotRuntimeSnapshot {
    const cfg = configStore.get();
    return {
      connectionState: this.state,
      connectionQuality: this.connectionQuality,
      socketLatencyMs: this.socketLatencyMs,
      connectedAt: this.connectedAt,
      lastHealthCheckAt: this.lastHealthCheckAt,
      qrDataUrl: this.qrDataUrl,
      pairingCode: this.pairingCode,
      connectedUser: this.connectedUser,
      lastDisconnectReason: this.lastDisconnectReason,
      reconnectAttempts: this.reconnectAttempts,
      hasSavedSession: this.hasSavedSession(),
      sessionVersion: this.sessionVersion,
      queue: this.requestQueue.map((item, idx) => ({
        id: item.id,
        position: idx + 1,
        requesterName: item.requesterName,
        groupName: item.groupName,
        command: item.command,
        status: item.status,
        createdAt: item.createdAt,
      })),
      maxQueueSize: cfg.optimization.maxQueueSize,
      historyArchiveCount: historyStore.getCount(),
      globalProtection: this.getGlobalProtectionSnapshot(),
    };
  }

  async measureConnectionHealth(): Promise<BotRuntimeSnapshot> {
    if (!this.sock || this.state !== 'connected') {
      this.connectionQuality =
        this.state === 'connecting' && this.reconnectAttempts > 0 ? 'instavel' : 'offline';
      this.socketLatencyMs = null;
      this.emit('update', this.getSnapshot());
      return this.getSnapshot();
    }

    const started = Date.now();
    try {
      await Promise.race([
        this.sock.query({
          tag: 'iq',
          attrs: {
            to: 's.whatsapp.net',
            type: 'get',
            xmlns: 'w:p',
          },
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout de ping')), 5000)),
      ]);
      const rtt = Date.now() - started;
      this.socketLatencyMs = rtt;
      this.lastHealthCheckAt = new Date().toISOString();
      this.connectionQuality = rtt <= 450 ? 'excelente' : rtt <= 1200 ? 'estavel' : 'instavel';
    } catch {
      this.socketLatencyMs = null;
      this.lastHealthCheckAt = new Date().toISOString();
      this.connectionQuality = 'instavel';
    }
    this.emit('update', this.getSnapshot());
    return this.getSnapshot();
  }

  private startHealthMonitor(): void {
    this.stopHealthMonitor();
    this.measureConnectionHealth().catch(() => {});
    this.healthInterval = setInterval(() => {
      if (this.activeWorkers === 0) {
        this.measureConnectionHealth().catch(() => {});
      }
    }, 120000);
    this.healthInterval.unref();
  }

  private stopHealthMonitor(): void {
    if (this.healthInterval) {
      clearInterval(this.healthInterval);
      this.healthInterval = null;
    }
  }

  async autoStartIfSessionExists(): Promise<void> {
    if (this.hasSavedSession()) {
      this.addLog('info', 'Sessão salva detectada. Reconectando automaticamente ao WhatsApp...');
      await this.connect();
    }
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectTimer = setTimeout(() => {
      if (this.manualDisconnect) return;
      if (this.isStarting) {
        this.scheduleReconnect(250);
        return;
      }
      this.connect().catch(() => {});
    }, delayMs);
  }

  private async resolveWaVersion(): Promise<[number, number, number]> {
    const now = Date.now();
    if (this.cachedWaVersion && now - this.cachedWaVersion.fetchedAt < 60 * 60 * 1000) {
      return this.cachedWaVersion.version;
    }
    const fallback: [number, number, number] = [2, 3000, 1015901307];
    try {
      const result = await Promise.race([
        fetchLatestBaileysVersion(),
        new Promise<{ version: [number, number, number] }>((resolve) =>
          setTimeout(() => resolve({ version: fallback }), 2500)
        ),
      ]);
      const version = result?.version || fallback;
      this.cachedWaVersion = { version, fetchedAt: now };
      return version;
    } catch {
      return fallback;
    }
  }

  async connect(pairingPhoneNumber?: string): Promise<void> {
    if (this.isStarting) return;
    this.isStarting = true;
    this.manualDisconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const cleanPairingDigits = pairingPhoneNumber ? normalizePhoneDigits(pairingPhoneNumber) : '';
    if (pairingPhoneNumber && cleanPairingDigits.length < 10) {
      this.isStarting = false;
      throw new Error('Informe um número válido com DDI e DDD (ex: 5511999998888).');
    }

    const initialPromptReady = new Promise<void>((resolve) => {
      this.activeConnectResolver = resolve;
    });
    const markPromptReady = () => {
      if (this.activeConnectResolver) {
        const fn = this.activeConnectResolver;
        this.activeConnectResolver = null;
        fn();
      }
    };

    try {
      ensureDirs();
      this.stopHealthMonitor();
      await this.flushAuthKeys();
      if (this.activeKeyStore) {
        this.activeKeyStore.destroy();
        this.activeKeyStore = null;
      }
      if (this.sock) {
        try {
          this.sock.end(undefined);
        } catch {
          // Ignore close error
        }
        this.sock = null;
      }

      // If previous attempt left unauthenticated creds (aborted QR or pairing), wipe cleanly so keys match.
      // Note: QR pairing sets creds.me.id (and account) before creds.registered, so check both!
      const credsPath = path.join(AUTH_DIR, 'creds.json');
      if (fs.existsSync(credsPath)) {
        try {
          const rawCreds = JSON.parse(fs.readFileSync(credsPath, 'utf-8')) as {
            registered?: boolean;
            me?: { id?: string };
          };
          if (!isCredsAuthenticated(rawCreds)) {
            this.wipeAuthFiles();
          }
        } catch {
          this.wipeAuthFiles();
        }
      }

      this.state = 'connecting';
      this.connectionQuality = this.reconnectAttempts > 0 ? 'instavel' : 'offline';
      this.qrDataUrl = null;
      this.pairingCode = null;
      this.lastDisconnectReason = null;
      this.emit('update', this.getSnapshot());

      const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
      const fastKeyStore = createFastSignalKeyStore(authState.keys);
      this.activeKeyStore = fastKeyStore;
      const version = await this.resolveWaVersion();
      if (this.manualDisconnect) return;

      const usePairingCode = Boolean(
        cleanPairingDigits.length >= 10 && !isCredsAuthenticated(authState.creds)
      );
      let pairingRequested = false;

      const sock = makeWASocket({
        version,
        auth: {
          creds: authState.creds,
          keys: fastKeyStore.keys,
        },
        logger: pino({ level: 'silent' }) as unknown as Parameters<typeof makeWASocket>[0]['logger'],
        browser: Browsers.ubuntu('Chrome'),
        printQRInTerminal: false,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        fireInitQueries: false,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        defaultQueryTimeoutMs: 45000,
        connectTimeoutMs: 45000,
        keepAliveIntervalMs: 25000,
        retryRequestDelayMs: 2000,
        userDevicesCache: this.userDevicesCache,
        cachedGroupMetadata: (jid) => this.getCachedGroupMetadata(jid),
        shouldIgnoreJid: (jid) =>
          jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast'),
        getMessage: async (key) => {
          if (key.id && this.recentMessages.has(key.id)) {
            return this.recentMessages.get(key.id);
          }
          return undefined;
        },
      });

      this.sock = sock;
      sock.ev.on('creds.update', async () => {
        this.pendingCredsSave = this.pendingCredsSave
          .then(() => saveCreds())
          .catch(() => {});
        await this.pendingCredsSave;
        const now = Date.now();
        if (this.state === 'connected' && now - this.lastCredsBumpAt > 15000) {
          this.lastCredsBumpAt = now;
          this.sessionVersion += 1;
          this.emit('update', this.getSnapshot());
        }
      });

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          if (usePairingCode) {
            if (!pairingRequested) {
              pairingRequested = true;
              try {
                const code = await sock.requestPairingCode(cleanPairingDigits);
                if (this.sock !== sock) return;
                this.pairingCode = code;
                this.qrDataUrl = null;
                this.state = 'pairing';
                this.addLog('info', `Código de pareamento gerado para +${cleanPairingDigits}: ${code}`);
                this.emit('update', this.getSnapshot());
                markPromptReady();
              } catch (err) {
                if (this.sock !== sock) return;
                const msg = (err as Error).message || 'Falha ao gerar código no número.';
                this.addLog('error', `Erro ao gerar código de pareamento: ${msg}`);
                this.lastDisconnectReason = `Erro ao gerar código para +${cleanPairingDigits}: ${msg}`;
                this.state = 'disconnected';
                this.pairingCode = null;
                try {
                  sock.end(undefined);
                } catch {
                  // Ignore
                }
                this.sock = null;
                this.emit('update', this.getSnapshot());
                markPromptReady();
              }
            }
          } else {
            this.state = 'qr';
            this.connectionQuality = 'offline';
            this.pairingCode = null;
            this.qrDataUrl = await QRCode.toDataURL(qr, {
              width: 320,
              margin: 2,
              color: { dark: '#0F172A', light: '#FFFFFF' },
            });
            this.addLog('info', 'Novo QR Code gerado. Escaneie no WhatsApp > Aparelhos conectados.');
            this.emit('update', this.getSnapshot());
            markPromptReady();
          }
        }

        if (connection === 'open') {
          this.state = 'connected';
          this.connectionQuality = 'excelente';
          this.connectedAt = new Date().toISOString();
          this.qrDataUrl = null;
          this.pairingCode = null;
          this.reconnectAttempts = 0;
          this.lastDisconnectReason = null;
          this.sessionVersion += 1;
          this.connectedUser = {
            id: sock.user?.id || 'conectado',
            name: sock.user?.name || 'WhatsApp Bot',
          };
          this.addLog('success', `WhatsApp conectado como ${this.connectedUser.name} (${this.connectedUser.id}).`);
          this.userDevicesCache.resetMisses();
          this.emit('update', this.getSnapshot());
          markPromptReady();
          this.startHealthMonitor();
          setTimeout(() => {
            if (this.sock === sock && this.state === 'connected') {
              this.syncParticipatingGroups().catch(() => {});
            }
          }, 2000).unref();
        }

        if (connection === 'close') {
          this.stopHealthMonitor();
          this.userDevicesCache.resetMisses();
          const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;
          const loggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;
          const restartRequired = statusCode === DisconnectReason.restartRequired || statusCode === 515;
          this.connectedUser = null;
          this.connectedAt = null;
          this.socketLatencyMs = null;
          this.qrDataUrl = null;
          this.pairingCode = null;
          this.requestQueue = [];
          this.activeWorkers = 0;

          if (this.manualDisconnect) {
            this.state = 'disconnected';
            this.connectionQuality = 'offline';
            this.lastDisconnectReason = 'Desconectado pelo painel.';
            this.emit('update', this.getSnapshot());
            markPromptReady();
            return;
          }

          if (loggedOut) {
            this.state = 'disconnected';
            this.connectionQuality = 'offline';
            this.lastDisconnectReason = 'Sessão desconectada no celular (Logged Out). Escaneie novamente.';
            this.addLog('warn', 'Sessão encerrada no aparelho. Limpando credenciais antigas.');
            this.wipeAuthFiles();
            this.emit('update', this.getSnapshot());
            markPromptReady();
            return;
          }

          if (restartRequired) {
            this.reconnectAttempts = 0;
            this.state = 'connecting';
            this.lastDisconnectReason = 'Sincronizando sessão do WhatsApp (515)...';
            this.emit('update', this.getSnapshot());
            await this.flushAuthKeys();
            if (!this.manualDisconnect) {
              this.scheduleReconnect(350);
            }
            markPromptReady();
            return;
          }

          // Do not spin infinite auto-reconnect if initial unauthenticated QR/pairing failed before login
          if (!isCredsAuthenticated(authState.creds)) {
            this.state = 'disconnected';
            this.connectionQuality = 'offline';
            this.lastDisconnectReason = `Falha na conexão inicial (código ${statusCode ?? 'rede'}). Tente gerar novamente.`;
            this.addLog('warn', this.lastDisconnectReason);
            this.emit('update', this.getSnapshot());
            markPromptReady();
            return;
          }

          this.reconnectAttempts += 1;
          const delayMs = Math.min(30000, 3000 * Math.pow(2, Math.min(this.reconnectAttempts - 1, 3)));
          this.state = 'connecting';
          this.connectionQuality = 'instavel';
          this.lastDisconnectReason = `Conexão interrompida (código ${statusCode ?? 'rede'}). Reconectando em ${Math.round(delayMs / 1000)}s...`;
          this.addLog('warn', this.lastDisconnectReason);
          this.emit('update', this.getSnapshot());
          markPromptReady();

          this.scheduleReconnect(delayMs);
        }
      });

      sock.ev.on('groups.upsert', (groups) => {
        for (const meta of groups) {
          this.setCachedGroupMetadata(meta);
        }
      });

      sock.ev.on('groups.update', (updates) => {
        for (const upd of updates) {
          if (!upd.id) continue;
          const existing = this.groupMetadataCache.get(upd.id);
          if (existing) {
            this.setCachedGroupMetadata({ ...existing.data, ...upd });
          }
        }
      });

      sock.ev.on('chats.upsert', (chats) => {
        let addedChannel = false;
        for (const chat of chats) {
          if (chat.id?.endsWith('@newsletter')) {
            configStore.upsertChannel({
              jid: chat.id,
              name: chat.name || chat.id.replace('@newsletter', ''),
            });
            addedChannel = true;
          }
        }
        if (addedChannel) {
          this.emit('update', this.getSnapshot());
        }
      });

      sock.ev.on('chats.update', (updates) => {
        let updatedChannel = false;
        for (const upd of updates) {
          if (upd.id?.endsWith('@newsletter') && upd.name) {
            configStore.upsertChannel({
              jid: upd.id,
              name: upd.name,
            });
            updatedChannel = true;
          }
        }
        if (updatedChannel) {
          this.emit('update', this.getSnapshot());
        }
      });

      sock.ev.on('group-participants.update', async (ev) => {
        try {
          // Keep cached group participant list fresh in RAM without re-fetching 1k+ members
          const cachedMeta = this.groupMetadataCache.get(ev.id)?.data;
          if (cachedMeta) {
            const actorIds = ev.participants
              .map((p) => (typeof p === 'string' ? p : (p as { id?: string }).id || ''))
              .filter(Boolean);
            const actorSet = new Set(actorIds);
            if (ev.action === 'add') {
              const existingSet = new Set(cachedMeta.participants.map((p) => p.id));
              for (const id of actorIds) {
                if (!existingSet.has(id)) {
                  cachedMeta.participants.push({ id, admin: null });
                }
              }
              cachedMeta.size = cachedMeta.participants.length;
            } else if (ev.action === 'remove') {
              cachedMeta.participants = cachedMeta.participants.filter((p) => !actorSet.has(p.id));
              cachedMeta.size = cachedMeta.participants.length;
            } else if (ev.action === 'promote' || ev.action === 'demote') {
              const newRole = ev.action === 'promote' ? 'admin' : null;
              for (const p of cachedMeta.participants) {
                if (actorSet.has(p.id)) {
                  p.admin = newRole;
                }
              }
            }
          }

          if (ev.action !== 'add') return;
          const cfg = configStore.get();
          if (cfg.communityHistoryEnabled) {
            void this.handleCommunityHistoryJoin(sock, ev.id, ev.participants).catch((err) => {
              this.addLog('warn', `Erro ao processar histórico para novo membro: ${(err as Error).message}`, 'Histórico');
            });
          }

          if (!cfg.welcomeEnabled) return;

          const cachedGroup = cfg.groups.find((g) => g.jid === ev.id);
          if (!cachedGroup && !cfg.autoRegisterGroups) return;
          if (cachedGroup && (!cachedGroup.enabled || !cachedGroup.welcomeEnabled)) return;

          let entry = this.welcomeBuffers.get(ev.id);
          if (!entry) {
            entry = {
              jids: new Set<string>(),
              timer: setTimeout(() => {
                this.flushGroupWelcome(sock, ev.id).catch((err) => {
                  this.addLog('error', `Erro ao enviar boas-vindas em lote: ${(err as Error).message}`);
                });
              }, 1500),
            };
            this.welcomeBuffers.set(ev.id, entry);
          }

          for (const participant of ev.participants) {
            const mentionId = typeof participant === 'string' ? participant : (participant as { id?: string }).id || '';
            if (mentionId) entry.jids.add(mentionId);
          }
        } catch (err) {
          this.addLog('error', `Erro ao agendar boas-vindas: ${(err as Error).message}`);
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const msg of messages) {
          this.handleIncomingMessage(sock, msg).catch((err) => {
            this.addLog('error', `Erro ao processar mensagem: ${(err as Error).message}`);
          });
        }
      });
      await Promise.race([
        initialPromptReady,
        new Promise<void>((resolve) => setTimeout(resolve, 6500)),
      ]);
    } finally {
      this.activeConnectResolver = null;
      this.isStarting = false;
    }
  }

  async syncParticipatingGroups(): Promise<void> {
    if (!this.sock || this.state !== 'connected') return;
    try {
      const groups = await this.sock.groupFetchAllParticipating();
      for (const [jid, meta] of Object.entries(groups)) {
        configStore.upsertGroup(jid, meta.subject, {
          isCommunity: Boolean(meta.isCommunity),
          isCommunityAnnounce: Boolean(meta.isCommunityAnnounce),
          ...(meta.linkedParent ? { linkedParent: meta.linkedParent } : {}),
          announce: Boolean(meta.announce),
        });
        this.setCachedGroupMetadata(meta);
      }

      const savedChannels = configStore.get().channels || [];
      for (const ch of savedChannels) {
        if (!ch.jid.endsWith('@newsletter')) continue;
        const meta = await this.sock.newsletterMetadata('jid', ch.jid).catch(() => null);
        if (meta) {
          const parsed = this.extractChannelMetaFields(meta, ch.jid);
          configStore.upsertChannel(parsed);
        }
      }

      this.addLog('info', `${Object.keys(groups).length} grupo(s) sincronizado(s) com o painel.`);
      this.emit('update', this.getSnapshot());
    } catch (err) {
      this.addLog('warn', `Não foi possível listar grupos: ${(err as Error).message}`);
    }
  }

  private extractChannelMetaFields(
    meta: unknown,
    fallbackJid = ''
  ): { jid: string; name: string; invite?: string; role?: string } {
    const raw = (meta || {}) as {
      id?: string;
      name?: string;
      invite?: string;
      viewer_metadata?: { role?: string };
      thread_metadata?: {
        invite?: string;
        name?: string | { text?: string };
      };
    };
    const jid = (raw.id || fallbackJid).trim();
    const rawThreadName =
      typeof raw.thread_metadata?.name === 'string'
        ? raw.thread_metadata.name
        : raw.thread_metadata?.name?.text;
    const name = (raw.name || rawThreadName || jid.replace('@newsletter', '') || jid).trim();
    const invite = raw.invite || raw.thread_metadata?.invite;
    const role = raw.viewer_metadata?.role;
    return {
      jid,
      name,
      ...(invite ? { invite } : {}),
      ...(role ? { role } : {}),
    };
  }

  private isBotGroupAdmin(meta: GroupMetadata, sock: WASocket): boolean {
    const botId = (sock.user?.id || '').split('@')[0].split(':')[0];
    const botLid = ((sock.user as { lid?: string } | undefined)?.lid || '').split('@')[0].split(':')[0];
    return meta.participants.some((p) => {
      if (p.admin !== 'admin' && p.admin !== 'superadmin') return false;
      const pId = (p.id || '').split('@')[0].split(':')[0];
      const pPn = (p.phoneNumber || '').split('@')[0].split(':')[0];
      const pLid = (p.lid || '').split('@')[0].split(':')[0];
      return Boolean(
        (botId && (pId === botId || pPn === botId)) ||
          (botLid && (pId === botLid || pLid === botLid))
      );
    });
  }

  private async resolveCommunityPostableTarget(
    sock: WASocket,
    targetJid: string
  ): Promise<{ jid: string; name: string }> {
    const cfg = configStore.get();
    const cfgEntry = cfg.groups.find((g) => g.jid === targetJid);
    let meta = this.groupMetadataCache.get(targetJid)?.data;
    if (!meta && !cfgEntry?.isCommunity && cfgEntry) {
      return {
        jid: targetJid,
        name: cfgEntry.name || cfg.communityTargetName || targetJid,
      };
    }

    if (!meta) {
      meta = await sock.groupMetadata(targetJid).catch(() => undefined);
      if (meta) this.setCachedGroupMetadata(meta);
    }

    const isParentCommunity = Boolean(meta?.isCommunity || cfgEntry?.isCommunity);
    if (!isParentCommunity) {
      return {
        jid: targetJid,
        name: meta?.subject || cfgEntry?.name || cfg.communityTargetName || targetJid,
      };
    }

    let linkedGroups = configStore.get().groups.filter((g) => g.linkedParent === targetJid);
    if (linkedGroups.length === 0) {
      await this.syncParticipatingGroups().catch(() => {});
      linkedGroups = configStore.get().groups.filter((g) => g.linkedParent === targetJid);
    }

    if (linkedGroups.length > 0) {
      const announceGroup = linkedGroups.find((g) => g.isCommunityAnnounce);
      const openSubgroup = linkedGroups.find((g) => !g.isCommunityAnnounce && !g.announce);
      if (announceGroup) {
        const announceMeta =
          this.groupMetadataCache.get(announceGroup.jid)?.data ||
          (await sock.groupMetadata(announceGroup.jid).catch(() => undefined));
        if (announceMeta) this.setCachedGroupMetadata(announceMeta);
        const canPostInAnnounce =
          !announceMeta?.announce || this.isBotGroupAdmin(announceMeta, sock);
        if (canPostInAnnounce || !openSubgroup) {
          return {
            jid: announceGroup.jid,
            name: announceGroup.name || `${meta?.subject || cfgEntry?.name || 'Comunidade'} (Avisos)`,
          };
        }
      }
      const chosen = openSubgroup || linkedGroups[0];
      return {
        jid: chosen.jid,
        name: chosen.name || meta?.subject || cfgEntry?.name || chosen.jid,
      };
    }

    return {
      jid: targetJid,
      name: meta?.subject || cfgEntry?.name || cfg.communityTargetName || targetJid,
    };
  }

  async resolveAndSelectCommunity(rawTarget: string): Promise<{ jid: string; name: string }> {
    const trimmed = rawTarget.trim();
    if (!trimmed) {
      configStore.update({ communityTargetJid: '', communityTargetName: '' });
      this.emit('update', this.getSnapshot());
      return { jid: '', name: '' };
    }

    const channelInviteMatch = trimmed.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]{8,64})/i);
    if (channelInviteMatch?.[1]) {
      if (!this.sock || this.state !== 'connected') {
        throw new Error('Conecte o WhatsApp primeiro para validar e conectar o link do canal.');
      }
      const code = channelInviteMatch[1];
      let meta: unknown;
      try {
        meta = await this.sock.newsletterMetadata('invite', code);
      } catch (err) {
        const msg = (err as Error)?.message || '';
        throw new Error(`Não foi possível encontrar o canal pelo link informado${msg ? `: ${msg}` : '.'}`);
      }
      if (!meta) {
        throw new Error('Canal não encontrado ou link inválido.');
      }
      const parsed = this.extractChannelMetaFields(meta);
      if (!parsed.jid || !parsed.jid.endsWith('@newsletter')) {
        throw new Error('O link não retornou um canal (@newsletter) válido.');
      }
      if (parsed.role && parsed.role !== 'OWNER' && parsed.role !== 'ADMIN') {
        throw new Error(
          `O número conectado precisa ser criador ou administrador do canal para enviar figurinhas (cargo atual: ${parsed.role}).`
        );
      }

      configStore.upsertChannel({ ...parsed, invite: parsed.invite || code });
      configStore.update({
        communityTargetJid: parsed.jid,
        communityTargetName: parsed.name,
      });
      this.addLog('success', `Canal conectado via link: "${parsed.name}".`, 'Canal');
      this.emit('update', this.getSnapshot());
      return { jid: parsed.jid, name: parsed.name };
    }

    if (trimmed.endsWith('@newsletter')) {
      let resolvedName =
        (configStore.get().channels || []).find((c) => c.jid === trimmed)?.name ||
        trimmed.replace('@newsletter', '');
      let role: string | undefined;
      let invite: string | undefined;

      if (this.sock && this.state === 'connected') {
        const meta = await this.sock.newsletterMetadata('jid', trimmed).catch(() => null);
        if (meta) {
          const parsed = this.extractChannelMetaFields(meta, trimmed);
          resolvedName = parsed.name || resolvedName;
          role = parsed.role;
          invite = parsed.invite;
          if (role && role !== 'OWNER' && role !== 'ADMIN') {
            throw new Error(
              `O número conectado precisa ser criador ou administrador do canal para enviar figurinhas (cargo atual: ${role}).`
            );
          }
        }
      }

      configStore.upsertChannel({ jid: trimmed, name: resolvedName, invite, role });
      configStore.update({
        communityTargetJid: trimmed,
        communityTargetName: resolvedName,
      });
      this.addLog('info', `Canal de destino atualizado para "${resolvedName}".`, 'Canal');
      this.emit('update', this.getSnapshot());
      return { jid: trimmed, name: resolvedName };
    }

    const inviteMatch = trimmed.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{10,45})/i);
    if (inviteMatch?.[1]) {
      if (!this.sock || this.state !== 'connected') {
        throw new Error('Conecte o WhatsApp primeiro para validar e entrar pelo link.');
      }
      const code = inviteMatch[1];
      let info: GroupMetadata;
      try {
        info = await this.sock.groupGetInviteInfo(code);
      } catch {
        throw new Error('Link de grupo ou comunidade inválido ou expirado.');
      }

      const cached = this.groupMetadataCache.get(info.id)?.data;
      if (!cached) {
        try {
          await this.sock.groupAcceptInvite(code);
        } catch (err) {
          const msg = (err as Error)?.message || '';
          if (!/already|409|conflict|participant/i.test(msg)) {
            throw new Error(`Não foi possível entrar pelo link: ${msg}`);
          }
        }
      }

      await this.syncParticipatingGroups();
      const resolved = await this.resolveCommunityPostableTarget(this.sock, info.id);
      const displayName = resolved.name || info.subject || resolved.jid;
      configStore.update({
        communityTargetJid: resolved.jid,
        communityTargetName: displayName,
      });
      this.addLog('success', `Destino atualizado via link: "${displayName}".`, 'Canal');
      this.emit('update', this.getSnapshot());
      return { jid: resolved.jid, name: displayName };
    }

    const normalizedJid = trimmed.endsWith('@g.us')
      ? trimmed
      : /^[0-9-]{10,}$/.test(trimmed)
        ? `${trimmed}@g.us`
        : '';
    if (!normalizedJid) {
      throw new Error(
        'Informe um link de canal válido (https://whatsapp.com/channel/...) ou o ID do canal (120363...@newsletter).'
      );
    }

    let resolved: { jid: string; name: string } = {
      jid: normalizedJid,
      name:
        configStore.get().groups.find((g) => g.jid === normalizedJid)?.name ||
        normalizedJid.replace('@g.us', ''),
    };
    if (this.sock && this.state === 'connected') {
      resolved = await this.resolveCommunityPostableTarget(this.sock, normalizedJid);
    }

    configStore.update({
      communityTargetJid: resolved.jid,
      communityTargetName: resolved.name,
    });
    this.addLog('info', `Destino atualizado para "${resolved.name}".`, 'Canal');
    this.emit('update', this.getSnapshot());
    return resolved;
  }

  async sendTestStickerToChannel(): Promise<{ jid: string; name: string }> {
    if (!this.sock || this.state !== 'connected') {
      throw new Error('Conecte o WhatsApp primeiro para testar o envio no canal.');
    }
    const cfg = configStore.get();
    if (!cfg.communityTargetJid) {
      throw new Error('Selecione ou conecte um Canal do WhatsApp antes de testar.');
    }

    const isChannel = cfg.communityTargetJid.endsWith('@newsletter');
    const target = isChannel
      ? {
          jid: cfg.communityTargetJid,
          name:
            (cfg.channels || []).find((c) => c.jid === cfg.communityTargetJid)?.name ||
            cfg.communityTargetName ||
            cfg.communityTargetJid,
        }
      : await this.resolveCommunityPostableTarget(this.sock, cfg.communityTargetJid);

    const webpBuffer = await buildTestStickerBuffer(cfg.packName, cfg.packAuthor);
    await this.sendStickerToGroup(
      target.jid,
      webpBuffer,
      null,
      undefined,
      false,
      0,
      undefined,
      false,
      false,
      0
    );
    configStore.recordCommunityForward();
    this.addLog('success', `Figurinha de teste enviada para o canal "${target.name}".`, 'Canal');
    this.emit('update', this.getSnapshot());
    return target;
  }

  private async forwardStickerToCommunity(payload: {
    sourceJid: string;
    webpBuffer: Buffer;
    audioBuffer: Buffer | null;
    durationSec: number;
    isAnimated: boolean;
  }): Promise<void> {
    if (!this.sock || this.state !== 'connected') return;
    const cfg = configStore.get();
    if (!cfg.communityForwardEnabled || !cfg.communityTargetJid) return;

    const isChannel = cfg.communityTargetJid.endsWith('@newsletter');
    const label = isChannel ? 'Canal' : 'Comunidade';

    try {
      const allowance = this.checkGlobalAllowance(false);
      if (!allowance.allowed) {
        this.addLog(
          'warn',
          `${label}: encaminhamento pulado pelo limite global (${allowance.reason}).`,
          label
        );
        return;
      }

      const target = isChannel
        ? {
            jid: cfg.communityTargetJid,
            name:
              (cfg.channels || []).find((c) => c.jid === cfg.communityTargetJid)?.name ||
              cfg.communityTargetName ||
              cfg.communityTargetJid,
          }
        : await this.resolveCommunityPostableTarget(this.sock, cfg.communityTargetJid);

      if (!target.jid || target.jid === payload.sourceJid) {
        return;
      }
      const forwardDelayMs = Math.max(cfg.optimization.globalMinSendDelayMs ?? 1200, 2000);
      await this.sendStickerToGroup(
        target.jid,
        payload.webpBuffer,
        isChannel ? null : payload.audioBuffer,
        undefined,
        false,
        payload.durationSec,
        undefined,
        false,
        payload.isAnimated,
        forwardDelayMs
      );
      configStore.recordCommunityForward();
      this.addLog(
        'info',
        `Figurinha enviada para o ${isChannel ? 'canal' : 'grupo/comunidade'} "${target.name}".`,
        label
      );
      this.emit('update', this.getSnapshot());
    } catch (err) {
      if (this.isWhatsAppRateLimitError(err)) {
        this.triggerGlobalSafetyCooldown();
      }
      const msg = (err as Error)?.message || `Erro ao enviar no ${label.toLowerCase()}.`;
      this.addLog(
        'warn',
        `Não foi possível enviar a figurinha no ${label.toLowerCase()}: ${msg}`,
        label
      );
    }
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    if (this.activeConnectResolver) {
      const fn = this.activeConnectResolver;
      this.activeConnectResolver = null;
      fn();
    }
    this.stopHealthMonitor();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    await this.flushAuthKeys();
    if (this.activeKeyStore) {
      this.activeKeyStore.destroy();
      this.activeKeyStore = null;
    }
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // Ignore
      }
      this.sock = null;
    }
    this.state = 'disconnected';
    this.connectionQuality = 'offline';
    this.socketLatencyMs = null;
    this.connectedAt = null;
    this.qrDataUrl = null;
    this.pairingCode = null;
    this.connectedUser = null;
    this.requestQueue = [];
    this.activeWorkers = 0;
    this.groupSendChains.clear();
    this.pendingClearJids.clear();
    this.globalCooldownUntil = 0;
    this.addLog('info', 'Bot desconectado manualmente.');
    this.emit('update', this.getSnapshot());
  }

  async logout(): Promise<void> {
    this.manualDisconnect = true;
    if (this.activeConnectResolver) {
      const fn = this.activeConnectResolver;
      this.activeConnectResolver = null;
      fn();
    }
    this.stopHealthMonitor();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    await this.flushAuthKeys();
    if (this.activeKeyStore) {
      this.activeKeyStore.destroy();
      this.activeKeyStore = null;
    }
    if (this.sock) {
      try {
        await this.sock.logout();
      } catch {
        // Ignore
      }
      this.sock = null;
    }
    this.wipeAuthFiles();
    this.groupMetadataCache.clear();
    this.inFlightGroupMetadata.clear();
    this.groupSendChains.clear();
    this.userDevicesCache.flushAll();
    this.state = 'disconnected';
    this.connectionQuality = 'offline';
    this.socketLatencyMs = null;
    this.connectedAt = null;
    this.qrDataUrl = null;
    this.pairingCode = null;
    this.connectedUser = null;
    this.requestQueue = [];
    this.activeWorkers = 0;
    this.addLog('warn', 'Logout realizado e sessão WhatsApp removida.');
    this.emit('update', this.getSnapshot());
  }

  private wipeAuthFiles(): void {
    if (fs.existsSync(AUTH_DIR)) {
      for (const file of fs.readdirSync(AUTH_DIR)) {
        fs.rmSync(path.join(AUTH_DIR, file), { recursive: true, force: true });
      }
    }
  }

  private async flushGroupWelcome(sock: WASocket, groupJid: string): Promise<void> {
    const entry = this.welcomeBuffers.get(groupJid);
    this.welcomeBuffers.delete(groupJid);
    if (!entry || entry.jids.size === 0 || this.sock !== sock) return;

    const cfg = configStore.get();
    if (!cfg.welcomeEnabled) return;

    const cachedGroup = cfg.groups.find((g) => g.jid === groupJid);
    const groupName = cachedGroup?.name || (await sock.groupMetadata(groupJid).catch(() => null))?.subject || 'Grupo';
    const groupRecord = configStore.upsertGroup(groupJid, groupName);
    if (!groupRecord.enabled || !groupRecord.welcomeEnabled) return;

    const mentionIds = Array.from(entry.jids);
    const tagsList = mentionIds.map((id) => `@${id.split('@')[0].split(':')[0]}`).join(' ');
    const commandsText = `${cfg.prefix}${cfg.commands.audioSticker[0]} (figurinha de vídeo com áudio) · ${cfg.prefix}${cfg.commands.sticker[0]} (figurinha normal, GIF ou foto) · ${cfg.prefix}${cfg.commands.menu[0]} (ajuda)`;

    const text = cfg.welcomeMessage
      .replace(/\{nome\}/gi, tagsList)
      .replace(/\{grupo\}/gi, groupName)
      .replace(/\{comandos\}/gi, commandsText);

    await this.withGroupSendLock(groupJid, () =>
      sock.sendMessage(
        groupJid,
        {
          text,
          mentions: mentionIds,
        },
        { useCachedGroupMetadata: true }
      )
    );
    configStore.recordWelcome();
    this.addLog('info', `Boas-vindas em conjunto enviada para ${mentionIds.length} membro(s)`, groupName);
  }

  clearStickerHistoryArchive(): number {
    const removed = historyStore.clear();
    this.recentHistoryDeliveries.clear();
    this.addLog('info', `Histórico limpo (${removed} figurinha(s) removida(s) do arquivo).`, 'Histórico');
    this.emit('update', this.getSnapshot());
    return removed;
  }

  private async handleCommunityHistoryJoin(
    sock: WASocket,
    groupJid: string,
    participants: Array<string | { id?: string; phoneNumber?: string; lid?: string; notify?: string; name?: string }>
  ): Promise<void> {
    if (this.sock !== sock || this.state !== 'connected') return;
    const cfg = configStore.get();
    if (!cfg.communityHistoryEnabled) return;
    if (!groupJid.endsWith('@g.us')) return;

    const cachedGroup = cfg.groups.find((g) => g.jid === groupJid);
    let groupMeta = this.groupMetadataCache.get(groupJid)?.data;
    if (!groupMeta && !cachedGroup) {
      groupMeta = await this.getCachedGroupMetadata(groupJid);
      if (groupMeta) {
        configStore.upsertGroup(groupJid, groupMeta.subject, {
          isCommunity: Boolean(groupMeta.isCommunity),
          isCommunityAnnounce: Boolean(groupMeta.isCommunityAnnounce),
          ...(groupMeta.linkedParent ? { linkedParent: groupMeta.linkedParent } : {}),
          announce: Boolean(groupMeta.announce),
        });
      }
    }

    const linkedParent = cachedGroup?.linkedParent || groupMeta?.linkedParent || '';
    const isCommunitySource = Boolean(
      cachedGroup?.isCommunity ||
        cachedGroup?.isCommunityAnnounce ||
        linkedParent ||
        groupMeta?.isCommunity ||
        groupMeta?.isCommunityAnnounce
    );

    const targetFilter = (cfg.communityHistoryTargetJid || '').trim();
    if (targetFilter === 'all_groups') {
      // Matches any group or community
    } else if (!targetFilter || targetFilter === 'all_communities') {
      if (!isCommunitySource) return;
    } else {
      if (groupJid !== targetFilter && linkedParent !== targetFilter) {
        return;
      }
    }

    const communityName = groupMeta?.subject || cachedGroup?.name || 'Comunidade';
    const communityRootKey = linkedParent || groupJid;
    const botId = (sock.user?.id || '').split('@')[0].split(':')[0];
    const botLid = ((sock.user as { lid?: string } | undefined)?.lid || '').split('@')[0].split(':')[0];

    for (const p of participants) {
      const rawId = typeof p === 'string' ? p : p.id || '';
      const rawPn = typeof p === 'string' ? '' : p.phoneNumber || '';
      const rawLid = typeof p === 'string' ? '' : p.lid || '';
      const idDigits = rawId.split('@')[0].split(':')[0];
      const pnDigits = rawPn.split('@')[0].split(':')[0];
      const lidDigits = rawLid.split('@')[0].split(':')[0];

      if (
        (botId && (idDigits === botId || pnDigits === botId)) ||
        (botLid && (idDigits === botLid || lidDigits === botLid))
      ) {
        continue;
      }

      let dmJid = '';
      if (rawPn && rawPn.endsWith('@s.whatsapp.net')) {
        dmJid = rawPn;
      } else if (rawId.endsWith('@s.whatsapp.net')) {
        dmJid = rawId;
      } else if (rawId.endsWith('@lid')) {
        const mappedPn = await sock.signalRepository?.lidMapping?.getPNForLID(rawId).catch(() => undefined);
        dmJid = mappedPn || rawId;
      } else if (rawId) {
        dmJid = rawId;
      }

      if (!dmJid) continue;

      const userDedupDigits = dmJid.split('@')[0].split(':')[0];
      const dedupKey = `${communityRootKey}:${userDedupDigits}`;
      const now = Date.now();
      const lastSentAt = this.recentHistoryDeliveries.get(dedupKey) || 0;
      if (now - lastSentAt < 12 * 60 * 60 * 1000) {
        continue;
      }

      if (this.recentHistoryDeliveries.size >= 2000) {
        const oldestKey = this.recentHistoryDeliveries.keys().next().value;
        if (oldestKey) this.recentHistoryDeliveries.delete(oldestKey);
      }
      this.recentHistoryDeliveries.set(dedupKey, now);

      const memberLabel =
        (typeof p !== 'string' && (p.notify || p.name)) ||
        (userDedupDigits ? `+${userDedupDigits}` : 'Novo membro');

      const queuedSend = this.historyDeliveryChain.then(() =>
        this.deliverHistoryToMember(sock, dmJid, memberLabel, communityName)
      );
      this.historyDeliveryChain = queuedSend.catch(() => undefined);
    }
  }

  private async deliverHistoryToMember(
    sock: WASocket,
    memberJid: string,
    memberLabel: string,
    communityName: string
  ): Promise<void> {
    if (this.sock !== sock || this.state !== 'connected') return;
    const cfg = configStore.get();
    if (!cfg.communityHistoryEnabled) return;

    const limit = Math.max(1, Math.min(50, cfg.communityHistoryCount || 10));
    const items = historyStore.getRecent(limit);
    if (items.length === 0) {
      this.addLog(
        'warn',
        `Novo membro (${memberLabel}) entrou em "${communityName}", mas ainda não há figurinhas salvas no histórico.`,
        'Histórico'
      );
      return;
    }

    const allowance = this.checkGlobalAllowance(false);
    if (!allowance.allowed) {
      this.addLog(
        'warn',
        `Envio de histórico para ${memberLabel} adiado pelo limite global (${allowance.reason}).`,
        'Histórico'
      );
      return;
    }

    const introTemplate = (cfg.communityHistoryIntroMessage || '').trim();
    if (introTemplate) {
      const introText = introTemplate
        .replace(/\{nome\}/gi, memberLabel)
        .replace(/\{comunidade\}/gi, communityName)
        .replace(/\{qtd\}/gi, String(items.length));

      try {
        await this.waitForGlobalSendSlot(undefined, Math.max(cfg.optimization.globalMinSendDelayMs ?? 1200, 1400));
        await this.withGroupSendLock(memberJid, () =>
          sock.sendMessage(memberJid, { text: introText })
        );
      } catch (err) {
        if (this.isWhatsAppRateLimitError(err)) {
          this.triggerGlobalSafetyCooldown();
          return;
        }
        this.addLog(
          'warn',
          `Falha ao enviar saudação do histórico para ${memberLabel}: ${(err as Error).message}`,
          'Histórico'
        );
        return;
      }
    }

    let sentCount = 0;
    const stickerDelayMs = Math.max(cfg.optimization.globalMinSendDelayMs ?? 1200, 1500);
    for (const item of items) {
      if (this.sock !== sock || this.state !== 'connected') break;
      if (!configStore.get().communityHistoryEnabled) break;

      const stepAllowance = this.checkGlobalAllowance(false);
      if (!stepAllowance.allowed) {
        this.addLog(
          'warn',
          `Histórico para ${memberLabel} interrompido em ${sentCount}/${items.length} pelo limite global (${stepAllowance.reason}).`,
          'Histórico'
        );
        break;
      }

      const webpBuffer = item.readBuffer();
      if (!webpBuffer) continue;

      try {
        await this.sendStickerToGroup(
          memberJid,
          webpBuffer,
          null,
          undefined,
          false,
          0,
          undefined,
          true,
          item.isAnimated,
          stickerDelayMs
        );
        sentCount += 1;
      } catch (err) {
        if (this.isWhatsAppRateLimitError(err)) {
          this.triggerGlobalSafetyCooldown();
          break;
        }
        this.addLog(
          'warn',
          `Falha ao enviar figurinha ${sentCount + 1}/${items.length} do histórico para ${memberLabel}: ${(err as Error).message}`,
          'Histórico'
        );
        break;
      }
    }

    if (sentCount > 0) {
      configStore.recordCommunityHistorySent();
      this.addLog(
        'success',
        `Histórico com ${sentCount} figurinha(s) enviado automaticamente no privado para ${memberLabel} (${communityName}).`,
        'Histórico'
      );
      this.emit('update', this.getSnapshot());
    }
  }

  private async prepareMediaWithRetry<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      throwIfJobAborted(signal);
      try {
        return await Promise.race([
          task(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Tempo limite ao enviar mídia para o WhatsApp.')), 25000)
          ),
        ]);
      } catch (err) {
        if (signal?.aborted) throw err;
        lastError = err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Falha ao enviar mídia para o WhatsApp.');
  }

  async sendStickerToGroup(
    jid: string,
    webpBuffer: Buffer,
    audioBuffer: Buffer | null,
    quotedMsg?: WAMessage,
    requireAudio = false,
    durationSec = 0,
    signal?: AbortSignal,
    allowAuthorizedPrivate = false,
    isAnimated = false,
    minGlobalDelayMs = 0
  ): Promise<{ sentAudio: boolean; sentMessage: WAMessage | null }> {
    throwIfJobAborted(signal);
    if (!this.sock || this.state !== 'connected') {
      throw new Error('WhatsApp não está conectado.');
    }
    await this.waitForGlobalSendSlot(signal, minGlobalDelayMs);
    const isGroup = jid.endsWith('@g.us');
    const isChannel = jid.endsWith('@newsletter');
    const cfg = configStore.get();
    if (!isGroup && !isChannel && !allowAuthorizedPrivate) {
      if (!cfg.privateModeEnabled) {
        throw new Error('Envio permitido apenas para grupos.');
      }
      const cleanDigits = jid.endsWith('@lid') ? '' : normalizePhoneDigits(jid.split('@')[0].split(':')[0]);
      const isAdmin = Boolean(
        cleanDigits &&
          cfg.adminNumbers.some(
            (adm) => adm && (cleanDigits === adm || cleanDigits.endsWith(adm) || adm.endsWith(cleanDigits))
          )
      );
      const user = configStore.findPrivateUser(jid, undefined, cleanDigits);
      if (!isAdmin && !(user && user.enabled)) {
        throw new Error('Usuário privado não autorizado.');
      }
    }

    if (requireAudio && (!audioBuffer || audioBuffer.length === 0)) {
      throw new Error('Proteção de áudio: não é permitido enviar vídeo sem áudio.');
    }

    if (!isChannel && audioBuffer && audioBuffer.length > 0) {
      const audioSeconds = Math.max(1, Math.min(10, Math.round(durationSec || 3)));
      const [stickerMedia, audioMedia] = await Promise.all([
        this.prepareMediaWithRetry(
          () => prepareWAMessageMedia({ sticker: webpBuffer }, { upload: this.sock!.waUploadToServer }),
          signal
        ),
        this.prepareMediaWithRetry(
          () =>
            prepareWAMessageMedia(
              { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', seconds: audioSeconds },
              { upload: this.sock!.waUploadToServer }
            ),
          signal
        ),
      ]);

      throwIfJobAborted(signal);
      if (!stickerMedia.stickerMessage || !audioMedia.audioMessage) {
        throw new Error('Não foi possível preparar a figurinha com áudio no WhatsApp.');
      }

      stickerMedia.stickerMessage.isAnimated = true;
      stickerMedia.stickerMessage.width = 512;
      stickerMedia.stickerMessage.height = 512;
      audioMedia.audioMessage.seconds = audioSeconds;
      stickerMedia.stickerMessage.audioMessage = audioMedia.audioMessage;

      const waMessage = generateWAMessageFromContent(
        jid,
        { stickerMessage: stickerMedia.stickerMessage },
        {
          userJid: this.sock.user?.id || jid,
          quoted: quotedMsg,
        }
      );

      if (!waMessage.message || !waMessage.key?.id) {
        throw new Error('Não foi possível transmitir a figurinha com áudio.');
      }
      if (!waMessage.messageTimestamp) {
        waMessage.messageTimestamp = Math.floor(Date.now() / 1000);
      }

      const relayOpts = {
        messageId: waMessage.key!.id!,
        ...(isGroup ? { useCachedGroupMetadata: true } : {}),
        useUserDevicesCache: true,
      };

      await this.withGroupSendLock(jid, async () => {
        throwIfJobAborted(signal);
        try {
          await Promise.race([
            this.sock!.relayMessage(jid, waMessage.message!, relayOpts),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Tempo limite ao entregar figurinha.')), 30000)
            ),
          ]);
        } catch (err) {
          if (this.isWhatsAppRateLimitError(err)) {
            this.triggerGlobalSafetyCooldown();
          }
          const msg = (err as Error)?.message || '';
          if (/Unexpected end of JSON|AuthFileCorruptError|sender-key/i.test(msg) && this.activeKeyStore) {
            this.activeKeyStore.keys.set({ 'sender-key-memory': { [jid]: null } });
            await this.sock!.relayMessage(jid, waMessage.message!, relayOpts);
            return;
          }
          throw err;
        }
      });
      return { sentAudio: true, sentMessage: waMessage };
    }

    let deliveredMessage: WAMessage | null = null;
    await this.withGroupSendLock(jid, async () => {
      throwIfJobAborted(signal);
      const sendOpts = isChannel
        ? {}
        : {
            ...(quotedMsg ? { quoted: quotedMsg } : {}),
            ...(isGroup ? { useCachedGroupMetadata: true } : {}),
          };
      const stickerPayload = {
        sticker: webpBuffer,
        isAnimated,
        width: 512,
        height: 512,
      };
      try {
        const sent = await Promise.race([
          this.sock!.sendMessage(jid, stickerPayload, sendOpts),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Tempo limite ao entregar figurinha.')), 30000)
          ),
        ]);
        deliveredMessage = sent || null;
      } catch (err) {
        if (this.isWhatsAppRateLimitError(err)) {
          this.triggerGlobalSafetyCooldown();
        }
        const msg = (err as Error)?.message || '';
        if (/Unexpected end of JSON|AuthFileCorruptError|sender-key/i.test(msg) && this.activeKeyStore) {
          this.activeKeyStore.keys.set({ 'sender-key-memory': { [jid]: null } });
          const sentRetry = await this.sock!.sendMessage(jid, stickerPayload, sendOpts);
          deliveredMessage = sentRetry || null;
          return;
        }
        throw err;
      }
    });
    return { sentAudio: false, sentMessage: deliveredMessage };
  }

  private async resolvePrivateIdentity(
    sock: WASocket,
    msg: WAMessage,
    jid: string
  ): Promise<{
    altJid?: string;
    lid?: string;
    phoneDigits: string;
    botDigits: string;
  }> {
    let altFromKey = (msg.key as { remoteJidAlt?: string }).remoteJidAlt;
    if (!altFromKey && jid.endsWith('@lid')) {
      const pn = await sock.signalRepository?.lidMapping?.getPNForLID(jid).catch(() => undefined);
      if (pn) altFromKey = pn;
    }
    const effectiveJid = altFromKey || jid;
    const phoneDigits = effectiveJid.endsWith('@lid')
      ? ''
      : normalizePhoneDigits(effectiveJid.split('@')[0].split(':')[0]);
    const botDigits = normalizePhoneDigits((sock.user?.id || '').split('@')[0].split(':')[0]);
    const lid = jid.endsWith('@lid') ? jid : altFromKey?.endsWith('@lid') ? altFromKey : undefined;
    return {
      altJid: altFromKey && altFromKey !== jid ? altFromKey : undefined,
      lid,
      phoneDigits,
      botDigits,
    };
  }

  async handlePrivateMessage(sock: WASocket, msg: WAMessage, jid: string): Promise<void> {
    if (msg.key.fromMe) return;
    const cfg = configStore.get();
    const { altJid, lid, phoneDigits, botDigits } = await this.resolvePrivateIdentity(sock, msg, jid);
    if (phoneDigits && phoneDigits === botDigits) return;

    const isAdmin = Boolean(
      phoneDigits &&
        cfg.adminNumbers.some(
          (adm) => adm && (phoneDigits === adm || phoneDigits.endsWith(adm) || adm.endsWith(phoneDigits))
        )
    );

    if (!cfg.privateModeEnabled) {
      return;
    }

    if (!msg.message) return;

    const rawText = extractMessageText(msg);
    const quotedTextEarly = extractQuotedText(msg);
    const mediaMsgEarly = hasDirectOrQuotedMedia(msg);
    if (!rawText && !quotedTextEarly && !mediaMsgEarly) {
      return;
    }

    const requesterName = resolveRequesterLabel(msg);
    const privateUser = configStore.findPrivateUser(jid, altJid, phoneDigits);

    if (!isAdmin && !privateUser) {
      const redemption = configStore.redeemPrivateCode(rawText, {
        jid,
        ...(lid ? { lid } : {}),
        phone: phoneDigits,
        name: requesterName,
      });

      if (redemption.status === 'redeemed' && redemption.user && redemption.code) {
        this.addLog(
          'success',
          `Novo usuário cadastrado no privado: ${redemption.user.name} (${redemption.code.code} · ${redemption.code.usedCount}/${redemption.code.maxUsers})`,
          'Privado'
        );
        this.emit('update', this.getSnapshot());
        const welcomeDm = [
          `Acesso liberado, *${redemption.user.name}*! Seu número foi cadastrado com sucesso.`,
          '',
          `• Envie *${cfg.prefix}${cfg.commands.audioSticker[0]}* + vídeo ou link (Instagram, TikTok, X) → Figurinha de vídeo *com áudio*`,
          `• Envie *${cfg.prefix}${cfg.commands.sticker[0]}* + foto, GIF, vídeo ou link (ou envie direto a mídia/link) → Figurinha normal`,
          `• *${cfg.prefix}${cfg.commands.menu[0]}* → Ver ajuda`,
          cfg.privateAutoClearEnabled
            ? '\n_Obs: após cada figurinha enviada, a conversa aqui no bot é limpa automaticamente para economizar memória._'
            : '',
        ]
          .filter(Boolean)
          .join('\n');
        await this.withGroupSendLock(jid, () =>
          sock.sendMessage(jid, { text: welcomeDm }, { quoted: msg })
        ).catch(() => undefined);
        return;
      }

      if (redemption.status === 'exhausted') {
        await this.withGroupSendLock(jid, () =>
          sock.sendMessage(
            jid,
            { text: 'Esse código de acesso já atingiu o limite máximo de pessoas cadastradas.' },
            { quoted: msg }
          )
        ).catch(() => undefined);
        return;
      }

      if (redemption.status === 'inactive') {
        await this.withGroupSendLock(jid, () =>
          sock.sendMessage(
            jid,
            { text: 'Esse código de acesso está pausado no momento.' },
            { quoted: msg }
          )
        ).catch(() => undefined);
        return;
      }

      const now = Date.now();
      const lastUnknownReply = this.unknownPrivateReplyCooldowns.get(jid) || 0;
      if (now - lastUnknownReply > 60000) {
        this.unknownPrivateReplyCooldowns.set(jid, now);
        if (this.unknownPrivateReplyCooldowns.size > 500) {
          this.unknownPrivateReplyCooldowns.clear();
        }
        await this.withGroupSendLock(jid, () =>
          sock.sendMessage(
            jid,
            { text: 'Atendimento privado restrito. Envie o código de acesso válido para cadastrar seu número.' },
            { quoted: msg }
          )
        ).catch(() => undefined);
      }
      return;
    }

    if (!isAdmin && privateUser && !privateUser.enabled) {
      return;
    }

    let isAudioCmd = false;
    let isStickerCmd = false;
    let isMenuCmd = false;
    let cmdLabel = 'privado';
    let restText = rawText;

    if (rawText.startsWith(cfg.prefix)) {
      const withoutPrefix = rawText.slice(cfg.prefix.length).trim();
      const gluedMatch = withoutPrefix.match(/^([^\s]+?)(https?:\/\/[\s\S]*)$/i);
      const parts = gluedMatch ? [gluedMatch[1], gluedMatch[2]] : withoutPrefix.split(/\s+/);
      const cmd = (parts[0] || '').toLowerCase();
      isMenuCmd = cfg.commands.menu.includes(cmd);
      isAudioCmd = cfg.commands.audioSticker.includes(cmd);
      isStickerCmd = cfg.commands.sticker.includes(cmd);
      cmdLabel = cmd ? `${cfg.prefix}${cmd}` : 'privado';
      restText = parts.slice(1).join(' ');
    }

    if (isMenuCmd) {
      const menuText = [
        `*${cfg.botName}* — Ajuda no Privado`,
        '',
        `• *${cfg.prefix}${cfg.commands.audioSticker[0]}* (+ vídeo ou link) → Figurinha de vídeo *com áudio*`,
        `• *${cfg.prefix}${cfg.commands.sticker[0]}* (+ foto, GIF, vídeo ou link) → Figurinha normal, GIF ou foto`,
        '• Você também pode enviar a foto, vídeo ou link diretamente sem comando!',
        '',
        'Links aceitos: *Instagram*, *TikTok* e *X (Twitter)*.',
      ].join('\n');
      await this.withGroupSendLock(jid, () =>
        sock.sendMessage(jid, { text: menuText }, { quoted: msg })
      ).catch(() => undefined);
      return;
    }

    const quotedText = quotedTextEarly;
    const socialUrl = extractFirstSupportedUrl(restText) || extractFirstSupportedUrl(quotedText);
    const mediaMsg = mediaMsgEarly;

    if ((isAudioCmd || isStickerCmd) && !socialUrl && !mediaMsg) {
      await this.withGroupSendLock(jid, () =>
        sock.sendMessage(
          jid,
          {
            text: `Envie um vídeo, imagem ou link do *Instagram*, *TikTok* ou *X* junto com *${cmdLabel}*.`,
          },
          { quoted: msg }
        )
      ).catch(() => undefined);
      return;
    }

    if (!socialUrl && !mediaMsg) {
      if (!isAdmin && rawText) {
        const cleanTokens = rawText
          .trim()
          .split(/\s+/)
          .map((t) => t.trim().toUpperCase().replace(/[^A-Z0-9-]/g, ''));
        const sentCode = cfg.privateAccessCodes.some((c) => cleanTokens.includes(c.code));
        if (sentCode) {
          await this.withGroupSendLock(jid, () =>
            sock.sendMessage(
              jid,
              {
                text: `Seu número já está cadastrado! Envie um vídeo, foto ou link com *${cfg.prefix}${cfg.commands.audioSticker[0]}* ou *${cfg.prefix}${cfg.commands.sticker[0]}* (ou direto).`,
              },
              { quoted: msg }
            )
          ).catch(() => undefined);
          return;
        }
      }
      return;
    }

    // Per-user cooldown protection
    const cooldownMs = cfg.optimization.cooldownSec * 1000;
    const lastUsed = this.senderCooldowns.get(jid) || 0;
    const now = Date.now();
    if (cooldownMs > 0 && now - lastUsed < cooldownMs) {
      const waitSec = Math.ceil((cooldownMs - (now - lastUsed)) / 1000);
      await this.withGroupSendLock(jid, () =>
        sock.sendMessage(
          jid,
          { text: `Aguarde ${waitSec}s antes de pedir outra figurinha.` },
          { quoted: msg }
        )
      ).catch(() => undefined);
      return;
    }

    const maxQueue = cfg.optimization.maxQueueSize || 15;
    if (this.requestQueue.length >= maxQueue) {
      await this.withGroupSendLock(jid, async () => {
        await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(
          jid,
          { text: `Já existem ${maxQueue} pedidos na fila agora. Aguarde um pouco e tente novamente.` },
          { quoted: msg }
        );
      }).catch(() => undefined);
      this.addLog('warn', `Fila cheia (${maxQueue} pedidos). Pedido privado recusado.`, 'Privado');
      return;
    }

    const globalCheck = this.checkGlobalAllowance(true);
    if (!globalCheck.allowed) {
      this.handleGlobalLimitBlocked(
        sock,
        jid,
        msg,
        globalCheck.reason || 'Limite global anti-ban atingido',
        globalCheck.waitSec || 15,
        true
      );
      return;
    }

    this.senderCooldowns.set(jid, now);
    if (this.senderCooldowns.size > 500) {
      this.senderCooldowns.clear();
    }

    const displayRequester = privateUser?.name || requesterName;
    const job: InternalQueueJob = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      requesterName: displayRequester,
      groupJid: jid,
      groupName: 'Privado',
      command: isAudioCmd ? `${cfg.prefix}${cfg.commands.audioSticker[0]}` : cmdLabel,
      status: 'queued',
      createdAt: new Date().toISOString(),
      sock,
      msg,
      socialUrl,
      mediaMsg,
      withAudio: isAudioCmd,
      framing: cfg.defaultFraming,
      isPrivate: true,
      privateAltJid: altJid,
      privatePhone: phoneDigits,
    };

    this.requestQueue.push(job);
    const queuePos = this.requestQueue.length;
    this.rememberMessage(msg);
    this.addLog('info', `Na fila (#${queuePos}): ${displayRequester} pediu ${job.command}`, 'Privado');

    this.sendGroupReaction(sock, jid, msg.key, '⏳', false);
    if (queuePos > 1 || this.activeWorkers > 0) {
      const ahead = Math.max(0, queuePos - 1);
      const noticeText =
        ahead > 0
          ? `⏳ Você está na fila (posição *#${queuePos}* · ${ahead} pedido(s) na frente). Assim que terminar, envio sua figurinha aqui!`
          : '⏳ Seu pedido entrou na fila e já está sendo processado...';
      this.withGroupSendLock(jid, () =>
        sock.sendMessage(jid, { text: noticeText }, { quoted: msg })
      ).catch(() => {});
    }
    this.pumpQueue();
  }

  private async handleIncomingMessage(sock: WASocket, msg: WAMessage): Promise<void> {
    const jid = msg.key.remoteJid;
    if (!jid || jid === 'status@broadcast' || jid.endsWith('@newsletter')) return;

    // Private DM handling: never answer, and delete non-admin DMs automatically
    if (!jid.endsWith('@g.us')) {
      if (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid')) {
        await this.handlePrivateMessage(sock, msg, jid);
      }
      return;
    }

    if (msg.key.fromMe || !msg.message) return;

    const rawText = extractMessageText(msg);
    if (!rawText) return;

    const cfg = configStore.get();
    if (!rawText.startsWith(cfg.prefix)) return;

    const withoutPrefix = rawText.slice(cfg.prefix.length).trim();
    const gluedMatch = withoutPrefix.match(/^([^\s]+?)(https?:\/\/[\s\S]*)$/i);
    const parts = gluedMatch ? [gluedMatch[1], gluedMatch[2]] : withoutPrefix.split(/\s+/);
    const cmd = (parts[0] || '').toLowerCase();
    if (!cmd) return;

    const isActivateCmd = cfg.commands.activate.includes(cmd);
    const isMenuCmd = cfg.commands.menu.includes(cmd);
    const isAudioCmd = cfg.commands.audioSticker.includes(cmd);
    const isStickerCmd = cfg.commands.sticker.includes(cmd);

    if (!isActivateCmd && !isMenuCmd && !isAudioCmd && !isStickerCmd) {
      return;
    }

    // Zero-latency group lookup from memory (no network groupMetadata call per command!)
    let group = cfg.groups.find((g) => g.jid === jid);
    if (!group) {
      if (!cfg.autoRegisterGroups && !isActivateCmd) return;
      group = configStore.upsertGroup(jid, jid.replace('@g.us', ''));
      // Refresh real group name in background without delaying the command
      sock
        .groupMetadata(jid)
        .then((meta) => {
          if (meta?.subject) configStore.upsertGroup(jid, meta.subject);
        })
        .catch(() => {});
    }

    if (isActivateCmd) {
      const updated = configStore.upsertGroup(jid, group.name, { enabled: !group.enabled });
      await this.withGroupSendLock(jid, () =>
        sock.sendMessage(
          jid,
          {
            text: updated.enabled
              ? `Grupo *${group.name}* ativado! Use *${cfg.prefix}${cfg.commands.audioSticker[0]}* (figurinha de vídeo com áudio) ou *${cfg.prefix}${cfg.commands.sticker[0]}* (figurinha normal, GIF ou foto).`
              : `Bot pausado no grupo *${group.name}*.`,
          },
          { quoted: msg, useCachedGroupMetadata: true }
        )
      );
      this.addLog('info', `Grupo ${updated.enabled ? 'ativado' : 'pausado'}.`, group.name);
      return;
    }

    if (!group.enabled) return;

    if (isMenuCmd) {
      const menuText = [
        `*${cfg.botName}* — Ajuda`,
        '',
        `• *${cfg.prefix}${cfg.commands.audioSticker[0]}* (+ vídeo ou link) → Figurinha de vídeo *com áudio*`,
        `• *${cfg.prefix}${cfg.commands.sticker[0]}* (+ foto, GIF, vídeo ou link) → Figurinha normal, GIF ou foto`,
        `• *${cfg.prefix}${cfg.commands.menu[0]}* → Ver esta ajuda`,
        '',
        'Links aceitos: *Instagram*, *TikTok* e *X (Twitter)*.',
      ].join('\n');
      await this.withGroupSendLock(jid, () =>
        sock.sendMessage(jid, { text: menuText }, { quoted: msg, useCachedGroupMetadata: true })
      );
      return;
    }

    // Per-user cooldown protection
    const senderId = msg.key.participant || jid;
    const cooldownMs = cfg.optimization.cooldownSec * 1000;
    const lastUsed = this.senderCooldowns.get(senderId) || 0;
    const now = Date.now();
    if (cooldownMs > 0 && now - lastUsed < cooldownMs) {
      const waitSec = Math.ceil((cooldownMs - (now - lastUsed)) / 1000);
      await this.withGroupSendLock(jid, () =>
        sock.sendMessage(
          jid,
          { text: `Aguarde ${waitSec}s antes de pedir outra figurinha.` },
          { quoted: msg, useCachedGroupMetadata: true }
        )
      );
      return;
    }

    const restText = parts.slice(1).join(' ');
    const quotedText = extractQuotedText(msg);
    const socialUrl = extractFirstSupportedUrl(restText) || extractFirstSupportedUrl(quotedText);
    const mediaMsg = hasDirectOrQuotedMedia(msg);

    if (!socialUrl && !mediaMsg) {
      await this.withGroupSendLock(jid, () =>
        sock.sendMessage(
          jid,
          {
            text: `Envie ou marque um vídeo/imagem, ou mande/marque um link do *Instagram*, *TikTok* ou *X* junto com *${cfg.prefix}${cmd}*.`,
          },
          { quoted: msg, useCachedGroupMetadata: true }
        )
      );
      return;
    }

    const maxQueue = cfg.optimization.maxQueueSize || 15;
    if (this.requestQueue.length >= maxQueue) {
      await this.withGroupSendLock(jid, async () => {
        await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }, { useCachedGroupMetadata: true }).catch(() => {});
        await sock.sendMessage(
          jid,
          { text: `Já existem ${maxQueue} pedidos na fila agora. Aguarde um pouco e tente novamente.` },
          { quoted: msg, useCachedGroupMetadata: true }
        );
      }).catch(() => {});
      this.addLog('warn', `Fila cheia (${maxQueue} pedidos). Pedido recusado.`, group.name);
      return;
    }

    const globalCheck = this.checkGlobalAllowance(true);
    if (!globalCheck.allowed) {
      this.handleGlobalLimitBlocked(
        sock,
        jid,
        msg,
        globalCheck.reason || 'Limite global anti-ban atingido',
        globalCheck.waitSec || 15,
        false
      );
      return;
    }

    this.senderCooldowns.set(senderId, now);
    if (this.senderCooldowns.size > 500) {
      this.senderCooldowns.clear();
    }

    const requesterName = resolveRequesterLabel(msg);
    const job: InternalQueueJob = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      requesterName,
      groupJid: jid,
      groupName: group.name,
      command: `${cfg.prefix}${cmd}`,
      status: 'queued',
      createdAt: new Date().toISOString(),
      sock,
      msg,
      socialUrl,
      mediaMsg,
      withAudio: isAudioCmd,
      framing: cfg.defaultFraming,
    };

    this.requestQueue.push(job);
    const queuePos = this.requestQueue.length;
    this.rememberMessage(msg);
    this.addLog('info', `Na fila (#${queuePos}): ${requesterName} pediu ${job.command}`, group.name);

    // Pre-warm group metadata in parallel while media downloads/encodes
    if (!this.hasFreshGroupMetadata(jid)) {
      this.getCachedGroupMetadata(jid).catch(() => {});
    }

    // Fire ⏳ immediately in background (warms group sender-key-memory while FFmpeg works)
    this.sendGroupReaction(sock, jid, msg.key, '⏳');
    this.pumpQueue();
  }

  private pumpQueue(): void {
    const cfg = configStore.get();
    // Overlap network downloads/uploads (at least 2 workers) while FFmpeg concurrency stays controlled by stickerJobQueue
    const maxWorkers = Math.max(2, Math.min(3, cfg.optimization.maxConcurrentJobs || 1));

    while (this.activeWorkers < maxWorkers) {
      const nextJob = this.requestQueue.find((j) => j.status === 'queued');
      if (!nextJob) break;

      nextJob.status = 'processing';
      const jobAbort = new AbortController();
      nextJob.abortController = jobAbort;
      nextJob.timedOut = false;
      this.activeWorkers += 1;
      this.emit('update', this.getSnapshot());

      let watchdogTimer: NodeJS.Timeout | null = null;
      const watchdogPromise = new Promise<void>((_, reject) => {
        watchdogTimer = setTimeout(() => {
          const timeoutErr = new Error(
            `Tempo limite excedido (watchdog ${Math.round(JOB_WATCHDOG_MS / 1000)}s).`
          );
          nextJob.timedOut = true;
          jobAbort.abort(timeoutErr);
          reject(timeoutErr);
        }, JOB_WATCHDOG_MS);
      });

      Promise.race([this.executeQueuedJob(nextJob), watchdogPromise])
        .catch((err) => {
          configStore.recordError();
          const reason = formatFriendlyJobError(err);
          this.addLog('error', `Watchdog/erro para ${nextJob.requesterName} (${nextJob.command}): ${reason}`, nextJob.groupName);
          this.withGroupSendLock(nextJob.groupJid, async () => {
            await nextJob.sock
              .sendMessage(
                nextJob.groupJid,
                { react: { text: '❌', key: nextJob.msg.key } },
                nextJob.isPrivate ? undefined : { useCachedGroupMetadata: true }
              )
              .catch(() => {});
            await nextJob.sock
              .sendMessage(
                nextJob.groupJid,
                { text: `Não foi possível concluir o pedido: ${reason}` },
                nextJob.isPrivate
                  ? { quoted: nextJob.msg }
                  : { quoted: nextJob.msg, useCachedGroupMetadata: true }
              )
              .catch(() => undefined);
          }).catch(() => {});
        })
        .finally(() => {
          if (watchdogTimer) clearTimeout(watchdogTimer);
          this.activeWorkers = Math.max(0, this.activeWorkers - 1);
          this.requestQueue = this.requestQueue.filter((j) => j.id !== nextJob.id);
          this.emit('update', this.getSnapshot());
          this.pumpQueue();
        });
    }
  }

  private async executeQueuedJob(job: InternalQueueJob): Promise<void> {
    const cfg = configStore.get();
    const signal = job.abortController?.signal;
    let tempInputPath: string | null = null;
    let tempAudioPath: string | null = null;
    let knownIsStaticImage = false;
    const totalStart = Date.now();

    try {
      throwIfJobAborted(signal);
      const dlStart = Date.now();
      if (job.socialUrl) {
        const downloaded = await downloadSocialMedia(
          job.socialUrl,
          cfg.optimization.maxDownloadMb,
          job.withAudio,
          signal
        );
        tempInputPath = downloaded.filePath;
        tempAudioPath = downloaded.audioFilePath || null;
        knownIsStaticImage =
          !downloaded.isVideo &&
          downloaded.mimeType.startsWith('image/') &&
          !downloaded.mimeType.includes('gif') &&
          !downloaded.mimeType.includes('webp');
      } else if (job.mediaMsg) {
        const buf = await downloadWhatsAppMediaWithRetry(job.sock, job.mediaMsg, signal);
        if (!buf || buf.length === 0) {
          throw new Error('A mídia do WhatsApp veio vazia.');
        }
        const inner = unwrapMessage(job.mediaMsg.message);
        const doc = inner?.documentMessage;
        const docMime = (doc?.mimetype || '').toLowerCase();
        const docName = (doc?.fileName || '').toLowerCase();
        const isSticker = Boolean(inner?.stickerMessage);
        const isVideo = Boolean(
          inner?.videoMessage ||
            inner?.ptvMessage ||
            docMime.startsWith('video/') ||
            /\.(?:mp4|mov|mkv|webm|avi|m4v|gif)$/.test(docName)
        );
        knownIsStaticImage = Boolean(inner?.imageMessage && !isVideo && !isSticker);
        const docExt = docName.match(/\.(mp4|mov|mkv|webm|avi|m4v|gif|jpe?g|png|webp)$/)?.[0];
        const ext = docExt || (isSticker ? '.webp' : isVideo ? '.mp4' : '.jpg');
        tempInputPath = resolveSafeTempPath(
          TMP_DIR,
          `wa_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`
        );
        fs.writeFileSync(tempInputPath, buf);
      }
      const downloadMs = Date.now() - dlStart;

      throwIfJobAborted(signal);
      if (!tempInputPath) {
        throw new Error('Não foi possível baixar ou ler a mídia enviada.');
      }

      const result = await buildSticker({
        inputPath: tempInputPath,
        audioInputPath: tempAudioPath || undefined,
        knownIsStaticImage,
        framing: job.framing,
        withAudio: job.withAudio,
        packName: cfg.packName,
        packAuthor: cfg.packAuthor,
        optimization: cfg.optimization,
        signal,
      });

      throwIfJobAborted(signal);
      const sendStart = Date.now();
      const { sentAudio, sentMessage } = await this.sendStickerToGroup(
        job.groupJid,
        result.webpBuffer,
        result.audioBuffer,
        job.msg,
        job.withAudio,
        result.durationSec,
        signal,
        Boolean(job.isPrivate),
        result.isAnimated
      );
      const sendMs = Date.now() - sendStart;
      const totalMs = Date.now() - totalStart;

      configStore.recordStickerSuccess(job.isPrivate ? null : job.groupJid, sentAudio, {
        downloadMs,
        encodeMs: result.processMs,
        sendMs,
        totalMs,
      });
      historyStore.recordSticker({
        webpBuffer: result.webpBuffer,
        isAnimated: result.isAnimated,
        sourceName: job.groupName,
      });
      if (job.isPrivate) {
        configStore.recordPrivateStickerSuccess(job.groupJid, job.privateAltJid, job.privatePhone);
      }
      this.emit('update', this.getSnapshot());

      this.sendGroupReaction(job.sock, job.groupJid, job.msg.key, '✅', !job.isPrivate);
      this.addLog(
        'success',
        `Entregue para ${job.requesterName} (${sentAudio ? 'com áudio' : 'sem áudio'}, ${Math.round(result.webpBytes / 1024)}KB) em ${totalMs}ms (dl:${downloadMs}ms enc:${result.processMs}ms env:${sendMs}ms).`,
        job.groupName
      );
      if (job.isPrivate && configStore.get().privateAutoClearEnabled) {
        this.schedulePrivateChatClear(job.sock, job.groupJid, sentMessage || job.msg, job.id);
      }
      if (configStore.get().communityForwardEnabled && configStore.get().communityTargetJid) {
        void this.forwardStickerToCommunity({
          sourceJid: job.groupJid,
          webpBuffer: result.webpBuffer,
          audioBuffer: result.audioBuffer,
          durationSec: result.durationSec,
          isAnimated: result.isAnimated,
        });
      }
    } catch (err) {
      if (job.timedOut || signal?.aborted) {
        return;
      }
      configStore.recordError();
      const reason = formatFriendlyJobError(err);
      if (err instanceof Error && err.stack) {
        console.error(`[whatsappBot] Falha no job (${job.command}):`, err.stack);
      }
      await this.withGroupSendLock(job.groupJid, async () => {
        await job.sock
          .sendMessage(
            job.groupJid,
            { react: { text: '❌', key: job.msg.key } },
            job.isPrivate ? undefined : { useCachedGroupMetadata: true }
          )
          .catch(() => {});
        await job.sock
          .sendMessage(
            job.groupJid,
            { text: `Não foi possível baixar ou criar essa figurinha: ${reason}` },
            job.isPrivate
              ? { quoted: job.msg }
              : { quoted: job.msg, useCachedGroupMetadata: true }
          )
          .catch(() => undefined);
      }).catch(() => undefined);
      this.addLog('error', `Falha para ${job.requesterName} (${job.command}): ${reason}`, job.groupName);
    } finally {
      if (tempInputPath && fs.existsSync(tempInputPath)) {
        fs.unlinkSync(tempInputPath);
      }
      if (tempAudioPath && fs.existsSync(tempAudioPath)) {
        fs.unlinkSync(tempAudioPath);
      }
    }
  }
}

export const whatsappBot = new WhatsAppBotManager();
