import fs from 'node:fs';
import path from 'node:path';

export type StickerFraming = 'cover' | 'contain';

export interface GroupConfig {
  jid: string;
  name: string;
  enabled: boolean;
  welcomeEnabled: boolean;
  totalStickers: number;
  lastActiveAt: string;
}

export interface CommandConfig {
  audioSticker: string[];
  sticker: string[];
  menu: string[];
  activate: string[];
}

export interface OptimizationConfig {
  maxDurationSec: number;
  targetMaxKb: number;
  fps: number;
  audioBitrateKbps: number;
  maxConcurrentJobs: number;
  maxQueueSize: number;
  cooldownSec: number;
  maxDownloadMb: number;
  renderKeepAliveEnabled: boolean;
  globalLimitEnabled: boolean;
  globalMaxStickersPerMinute: number;
  globalMaxStickersPerHour: number;
  globalMinSendDelayMs: number;
}

export interface BotStats {
  totalStickers: number;
  totalAudioStickers: number;
  totalErrors: number;
  avgProcessMs: number;
  avgDownloadMs: number;
  avgEncodeMs: number;
  avgSendMs: number;
  welcomesSent: number;
}

export interface BotConfig {
  botName: string;
  packName: string;
  packAuthor: string;
  prefix: string;
  defaultFraming: StickerFraming;
  groupOnly: true;
  targetGroupJid: string | null;
  targetGroupName: string;
  targetGroupInviteLink: string;
  clearPrivateChatsOnMessage: boolean;
  autoRegisterGroups: boolean;
  welcomeEnabled: boolean;
  welcomeMessage: string;
  commands: CommandConfig;
  optimization: OptimizationConfig;
  groups: GroupConfig[];
  stats: BotStats;
  customized?: boolean;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

export const DEFAULT_CONFIG: BotConfig = {
  botName: 'ZapSticker Bot',
  packName: 'ZapSticker Studio',
  packAuthor: 'Criado no Grupo',
  prefix: '!',
  defaultFraming: 'cover',
  groupOnly: true,
  targetGroupJid: null,
  targetGroupName: '',
  targetGroupInviteLink: '',
  clearPrivateChatsOnMessage: false,
  autoRegisterGroups: true,
  welcomeEnabled: true,
  welcomeMessage:
    'Salve {nome}! Bem-vindo(a) ao grupo *{grupo}*.\n\nComandos disponíveis aqui no grupo:\n• *!som* ou */som* + vídeo ou link (Instagram, TikTok, X) → Figurinha de vídeo (com áudio)\n• *!fig* ou */fig* + foto, GIF, vídeo ou link → Figurinha normal, GIF ou foto\n• *!menu* → Ver ajuda',
  commands: {
    audioSticker: ['som', 'a', 'audio'],
    sticker: ['fig', 'f', 's', 'gif'],
    menu: ['menu', 'ajuda'],
    activate: ['ativar', 'grupo'],
  },
  optimization: {
    maxDurationSec: 10,
    targetMaxKb: 490,
    fps: 7,
    audioBitrateKbps: 24,
    maxConcurrentJobs: 1,
    maxQueueSize: 15,
    cooldownSec: 3,
    maxDownloadMb: 50,
    renderKeepAliveEnabled: true,
    globalLimitEnabled: true,
    globalMaxStickersPerMinute: 15,
    globalMaxStickersPerHour: 220,
    globalMinSendDelayMs: 800,
  },
  groups: [],
  stats: {
    totalStickers: 0,
    totalAudioStickers: 0,
    totalErrors: 0,
    avgProcessMs: 0,
    avgDownloadMs: 0,
    avgEncodeMs: 0,
    avgSendMs: 0,
    welcomesSent: 0,
  },
  customized: false,
};

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function sanitizeGroups(rawGroups: unknown): GroupConfig[] {
  if (!Array.isArray(rawGroups)) return [];
  return rawGroups
    .filter((g): g is Partial<GroupConfig> & { jid: string } => Boolean(g && typeof g === 'object' && typeof (g as { jid?: unknown }).jid === 'string'))
    .map((g) => ({
      jid: g.jid,
      name: typeof g.name === 'string' && g.name.trim() ? g.name.trim() : g.jid.replace('@g.us', ''),
      enabled: Boolean(g.enabled ?? true),
      welcomeEnabled: Boolean(g.welcomeEnabled ?? true),
      totalStickers: Math.max(0, Number(g.totalStickers) || 0),
      lastActiveAt: typeof g.lastActiveAt === 'string' ? g.lastActiveAt : new Date().toISOString(),
    }));
}

export class ConfigStore {
  private config: BotConfig;

  constructor() {
    ensureDataDir();
    this.config = this.load();
  }

  private load(): BotConfig {
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<BotConfig> & { defaultFraming?: string };
        const normalized = this.normalizeLoaded(parsed);
        this.persist(normalized);
        return normalized;
      }
      const envConfigB64 = process.env.ZAPSTICKER_CONFIG_B64?.trim();
      if (envConfigB64) {
        const decoded = Buffer.from(envConfigB64, 'base64').toString('utf-8');
        const parsed = JSON.parse(decoded) as Partial<BotConfig> & { defaultFraming?: string };
        const loaded = this.normalizeLoaded({ ...parsed, customized: true });
        this.persist(loaded);
        return loaded;
      }
    } catch {
      // Fallback to default on corrupt file
    }
    this.persist(DEFAULT_CONFIG);
    return structuredClone(DEFAULT_CONFIG);
  }

  private normalizeLoaded(parsed: Partial<BotConfig> & { defaultFraming?: string }): BotConfig {
    const framing: StickerFraming = parsed.defaultFraming === 'contain' ? 'contain' : 'cover';
    const groups = sanitizeGroups(parsed.groups);
    const rawOpt = parsed.optimization || ({} as Partial<OptimizationConfig>);
    const rawStats = parsed.stats || ({} as Partial<BotStats>);

    return {
      botName: typeof parsed.botName === 'string' && parsed.botName.trim() ? parsed.botName.trim() : DEFAULT_CONFIG.botName,
      packName: typeof parsed.packName === 'string' && parsed.packName.trim() ? parsed.packName.trim() : DEFAULT_CONFIG.packName,
      packAuthor:
        typeof parsed.packAuthor === 'string' && parsed.packAuthor.trim()
          ? parsed.packAuthor.trim()
          : DEFAULT_CONFIG.packAuthor,
      prefix: typeof parsed.prefix === 'string' && parsed.prefix.trim() ? parsed.prefix.trim().slice(0, 3) : DEFAULT_CONFIG.prefix,
      defaultFraming: framing,
      groupOnly: true,
      targetGroupJid:
        typeof parsed.targetGroupJid === 'string' && parsed.targetGroupJid.endsWith('@g.us')
          ? parsed.targetGroupJid
          : null,
      targetGroupName:
        typeof parsed.targetGroupName === 'string' ? parsed.targetGroupName.trim() : '',
      targetGroupInviteLink:
        typeof parsed.targetGroupInviteLink === 'string' ? parsed.targetGroupInviteLink.trim() : '',
      clearPrivateChatsOnMessage: Boolean(parsed.clearPrivateChatsOnMessage ?? false),
      autoRegisterGroups: parsed.autoRegisterGroups ?? DEFAULT_CONFIG.autoRegisterGroups,
      welcomeEnabled: parsed.welcomeEnabled ?? DEFAULT_CONFIG.welcomeEnabled,
      welcomeMessage:
        typeof parsed.welcomeMessage === 'string' ? parsed.welcomeMessage : DEFAULT_CONFIG.welcomeMessage,
      commands: {
        audioSticker: parsed.commands?.audioSticker?.length
          ? parsed.commands.audioSticker
          : DEFAULT_CONFIG.commands.audioSticker,
        sticker: parsed.commands?.sticker?.length ? parsed.commands.sticker : DEFAULT_CONFIG.commands.sticker,
        menu: parsed.commands?.menu?.length ? parsed.commands.menu : DEFAULT_CONFIG.commands.menu,
        activate: parsed.commands?.activate?.length ? parsed.commands.activate : DEFAULT_CONFIG.commands.activate,
      },
      optimization: {
        maxDurationSec: Math.min(10, Math.max(2, Number(rawOpt.maxDurationSec) || DEFAULT_CONFIG.optimization.maxDurationSec)),
        targetMaxKb: Math.min(495, Math.max(150, Number(rawOpt.targetMaxKb) || DEFAULT_CONFIG.optimization.targetMaxKb)),
        fps: Math.min(20, Math.max(6, Number(rawOpt.fps) || DEFAULT_CONFIG.optimization.fps)),
        audioBitrateKbps: Math.min(
          64,
          Math.max(16, Number(rawOpt.audioBitrateKbps) || DEFAULT_CONFIG.optimization.audioBitrateKbps)
        ),
        maxConcurrentJobs: Math.min(3, Math.max(1, Number(rawOpt.maxConcurrentJobs) || 1)),
        maxQueueSize: Math.min(25, Math.max(1, Number(rawOpt.maxQueueSize) || DEFAULT_CONFIG.optimization.maxQueueSize)),
        cooldownSec: Math.min(30, Math.max(0, Number(rawOpt.cooldownSec ?? DEFAULT_CONFIG.optimization.cooldownSec))),
        maxDownloadMb: Math.min(100, Math.max(5, Number(rawOpt.maxDownloadMb) || DEFAULT_CONFIG.optimization.maxDownloadMb)),
        renderKeepAliveEnabled: rawOpt.renderKeepAliveEnabled ?? true,
        globalLimitEnabled: rawOpt.globalLimitEnabled ?? true,
        globalMaxStickersPerMinute: Math.min(
          60,
          Math.max(1, Number(rawOpt.globalMaxStickersPerMinute) || DEFAULT_CONFIG.optimization.globalMaxStickersPerMinute)
        ),
        globalMaxStickersPerHour: Math.min(
          1000,
          Math.max(10, Number(rawOpt.globalMaxStickersPerHour) || DEFAULT_CONFIG.optimization.globalMaxStickersPerHour)
        ),
        globalMinSendDelayMs: Math.min(
          10000,
          Math.max(0, Number(rawOpt.globalMinSendDelayMs ?? DEFAULT_CONFIG.optimization.globalMinSendDelayMs))
        ),
      },
      groups,
      stats: {
        totalStickers: Math.max(0, Number(rawStats.totalStickers) || 0),
        totalAudioStickers: Math.max(0, Number(rawStats.totalAudioStickers) || 0),
        totalErrors: Math.max(0, Number(rawStats.totalErrors) || 0),
        avgProcessMs: Math.max(0, Number(rawStats.avgProcessMs) || 0),
        avgDownloadMs: Math.max(0, Number(rawStats.avgDownloadMs) || 0),
        avgEncodeMs: Math.max(0, Number(rawStats.avgEncodeMs) || 0),
        avgSendMs: Math.max(0, Number(rawStats.avgSendMs) || 0),
        welcomesSent: Math.max(0, Number(rawStats.welcomesSent) || 0),
      },
      customized: Boolean(parsed.customized || groups.length > 0),
    };
  }

  private persist(next: BotConfig): void {
    ensureDataDir();
    const tmpPath = path.join(DATA_DIR, `config.${Date.now()}.tmp.json`);
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf-8');
    fs.renameSync(tmpPath, CONFIG_PATH);
  }

  get(): BotConfig {
    return this.config;
  }

  update(patch: Partial<BotConfig>): BotConfig {
    const nextFraming: StickerFraming =
      patch.defaultFraming === 'contain'
        ? 'contain'
        : patch.defaultFraming === 'cover'
          ? 'cover'
          : this.config.defaultFraming;

    const merged: BotConfig = {
      botName: typeof patch.botName === 'string' && patch.botName.trim() ? patch.botName.trim() : this.config.botName,
      packName: typeof patch.packName === 'string' && patch.packName.trim() ? patch.packName.trim() : this.config.packName,
      packAuthor:
        typeof patch.packAuthor === 'string' && patch.packAuthor.trim()
          ? patch.packAuthor.trim()
          : this.config.packAuthor,
      prefix:
        typeof patch.prefix === 'string' && patch.prefix.trim()
          ? patch.prefix.trim().slice(0, 3)
          : this.config.prefix,
      defaultFraming: nextFraming,
      groupOnly: true,
      targetGroupJid:
        patch.targetGroupJid === null
          ? null
          : typeof patch.targetGroupJid === 'string' && patch.targetGroupJid.endsWith('@g.us')
            ? patch.targetGroupJid
            : this.config.targetGroupJid,
      targetGroupName:
        patch.targetGroupJid === null
          ? ''
          : typeof patch.targetGroupName === 'string'
            ? patch.targetGroupName.trim()
            : this.config.targetGroupName,
      targetGroupInviteLink:
        patch.targetGroupJid === null
          ? ''
          : typeof patch.targetGroupInviteLink === 'string'
            ? patch.targetGroupInviteLink.trim()
            : this.config.targetGroupInviteLink,
      clearPrivateChatsOnMessage:
        typeof patch.clearPrivateChatsOnMessage === 'boolean'
          ? patch.clearPrivateChatsOnMessage
          : this.config.clearPrivateChatsOnMessage,
      autoRegisterGroups: patch.autoRegisterGroups ?? this.config.autoRegisterGroups,
      welcomeEnabled: patch.welcomeEnabled ?? this.config.welcomeEnabled,
      welcomeMessage:
        typeof patch.welcomeMessage === 'string' ? patch.welcomeMessage : this.config.welcomeMessage,
      commands: {
        audioSticker: patch.commands?.audioSticker?.length
          ? patch.commands.audioSticker
          : this.config.commands.audioSticker,
        sticker: patch.commands?.sticker?.length ? patch.commands.sticker : this.config.commands.sticker,
        menu: patch.commands?.menu?.length ? patch.commands.menu : this.config.commands.menu,
        activate: patch.commands?.activate?.length ? patch.commands.activate : this.config.commands.activate,
      },
      optimization: {
        ...this.config.optimization,
        ...(patch.optimization || {}),
      },
      stats: {
        ...this.config.stats,
        ...(patch.stats || {}),
      },
      groups: Array.isArray(patch.groups) ? sanitizeGroups(patch.groups) : this.config.groups,
      customized: true,
    };

    merged.optimization.maxDurationSec = Math.max(2, Math.min(10, Number(merged.optimization.maxDurationSec) || 10));
    merged.optimization.targetMaxKb = Math.max(150, Math.min(495, Number(merged.optimization.targetMaxKb) || 490));
    merged.optimization.fps = Math.max(6, Math.min(20, Number(merged.optimization.fps) || 7));
    merged.optimization.audioBitrateKbps = Math.max(
      16,
      Math.min(64, Number(merged.optimization.audioBitrateKbps) || 24)
    );
    merged.optimization.maxConcurrentJobs = Math.max(1, Math.min(3, Number(merged.optimization.maxConcurrentJobs) || 1));
    merged.optimization.maxQueueSize = Math.max(1, Math.min(25, Number(merged.optimization.maxQueueSize) || 15));
    merged.optimization.cooldownSec = Math.max(0, Math.min(30, Number(merged.optimization.cooldownSec ?? 3)));
    merged.optimization.maxDownloadMb = Math.max(5, Math.min(100, Number(merged.optimization.maxDownloadMb) || 50));
    merged.optimization.globalLimitEnabled =
      patch.optimization?.globalLimitEnabled ?? this.config.optimization.globalLimitEnabled ?? true;
    merged.optimization.globalMaxStickersPerMinute = Math.max(
      1,
      Math.min(60, Number(merged.optimization.globalMaxStickersPerMinute) || 15)
    );
    merged.optimization.globalMaxStickersPerHour = Math.max(
      10,
      Math.min(1000, Number(merged.optimization.globalMaxStickersPerHour) || 220)
    );
    merged.optimization.globalMinSendDelayMs = Math.max(
      0,
      Math.min(10000, Number(merged.optimization.globalMinSendDelayMs ?? 800))
    );

    this.config = merged;
    this.persist(merged);
    return merged;
  }

  upsertGroup(jid: string, name: string, partial?: Partial<GroupConfig>): GroupConfig {
    const existing = this.config.groups.find((g) => g.jid === jid);
    const now = new Date().toISOString();
    if (existing) {
      if (name && name !== existing.name) existing.name = name;
      existing.lastActiveAt = now;
      if (partial) {
        if (typeof partial.enabled === 'boolean') existing.enabled = partial.enabled;
        if (typeof partial.welcomeEnabled === 'boolean') existing.welcomeEnabled = partial.welcomeEnabled;
        if (typeof partial.name === 'string' && partial.name.trim()) existing.name = partial.name.trim();
      }
      this.config.customized = true;
      this.persist(this.config);
      return existing;
    }

    const created: GroupConfig = {
      jid,
      name: name || jid.replace('@g.us', ''),
      enabled: partial?.enabled ?? this.config.autoRegisterGroups,
      welcomeEnabled: partial?.welcomeEnabled ?? this.config.welcomeEnabled,
      totalStickers: 0,
      lastActiveAt: now,
    };
    this.config.groups = [created, ...this.config.groups];
    this.config.customized = true;
    this.persist(this.config);
    return created;
  }

  setTargetGroup(jid: string, name: string, inviteLink: string): GroupConfig {
    const cleanName = (name || '').trim() || jid.replace('@g.us', '');
    const group = this.upsertGroup(jid, cleanName, {
      enabled: true,
      welcomeEnabled: this.config.welcomeEnabled,
    });
    this.config.targetGroupJid = jid;
    this.config.targetGroupName = group.name;
    this.config.targetGroupInviteLink = inviteLink.trim();
    this.config.customized = true;
    this.persist(this.config);
    return group;
  }

  clearTargetGroup(): void {
    this.config.targetGroupJid = null;
    this.config.targetGroupName = '';
    this.config.targetGroupInviteLink = '';
    this.config.customized = true;
    this.persist(this.config);
  }

  removeGroup(jid: string): boolean {
    const before = this.config.groups.length;
    this.config.groups = this.config.groups.filter((g) => g.jid !== jid);
    let changed = this.config.groups.length !== before;
    if (this.config.targetGroupJid === jid) {
      this.config.targetGroupJid = null;
      this.config.targetGroupName = '';
      this.config.targetGroupInviteLink = '';
      changed = true;
    }
    if (changed) {
      this.config.customized = true;
      this.persist(this.config);
      return true;
    }
    return false;
  }

  recordStickerSuccess(
    jid: string | null,
    withAudio: boolean,
    timings: { downloadMs: number; encodeMs: number; sendMs: number; totalMs: number }
  ): void {
    const prevTotal = this.config.stats.totalStickers;
    const nextTotal = prevTotal + 1;
    this.config.stats.totalStickers = nextTotal;
    if (withAudio) {
      this.config.stats.totalAudioStickers += 1;
    }
    const avg = (prevAvg: number, sample: number) =>
      Math.round((prevAvg * prevTotal + sample) / nextTotal);

    this.config.stats.avgProcessMs = avg(this.config.stats.avgProcessMs, timings.totalMs);
    this.config.stats.avgDownloadMs = avg(this.config.stats.avgDownloadMs, timings.downloadMs);
    this.config.stats.avgEncodeMs = avg(this.config.stats.avgEncodeMs, timings.encodeMs);
    this.config.stats.avgSendMs = avg(this.config.stats.avgSendMs, timings.sendMs);

    if (jid) {
      const grp = this.config.groups.find((g) => g.jid === jid);
      if (grp) {
        grp.totalStickers += 1;
        grp.lastActiveAt = new Date().toISOString();
      }
    }
    this.persist(this.config);
  }

  recordError(): void {
    this.config.stats.totalErrors += 1;
    this.persist(this.config);
  }

  recordWelcome(): void {
    this.config.stats.welcomesSent += 1;
    this.persist(this.config);
  }
}

export const configStore = new ConfigStore();
