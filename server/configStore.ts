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
  isCommunity?: boolean;
  isCommunityAnnounce?: boolean;
  linkedParent?: string;
  announce?: boolean;
}

export interface ChannelConfig {
  jid: string;
  name: string;
  invite?: string;
  role?: string;
  addedAt: string;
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
  globalMaxClearsPerMinute: number;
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
  deletedPrivateMsgs: number;
  communityForwardedCount: number;
  communityHistorySentCount: number;
}

export interface PrivateAccessCode {
  code: string;
  maxUsers: number;
  usedCount: number;
  active: boolean;
  createdAt: string;
}

export interface PrivateUser {
  jid: string;
  lid?: string;
  phone: string;
  name: string;
  codeUsed: string;
  enabled: boolean;
  totalStickers: number;
  registeredAt: string;
  lastActiveAt: string;
}

export interface BotConfig {
  botName: string;
  packName: string;
  packAuthor: string;
  prefix: string;
  defaultFraming: StickerFraming;
  groupOnly: true;
  autoRegisterGroups: boolean;
  deleteNonAdminPrivateMsgs: boolean;
  privateModeEnabled: boolean;
  privateAutoClearEnabled: boolean;
  privateAccessCodes: PrivateAccessCode[];
  privateUsers: PrivateUser[];
  communityForwardEnabled: boolean;
  communityTargetJid: string;
  communityTargetName: string;
  communityHistoryEnabled: boolean;
  communityHistoryTargetJid: string;
  communityHistoryCount: number;
  communityHistoryIntroMessage: string;
  adminNumbers: string[];
  welcomeEnabled: boolean;
  welcomeMessage: string;
  commands: CommandConfig;
  optimization: OptimizationConfig;
  groups: GroupConfig[];
  channels: ChannelConfig[];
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
  autoRegisterGroups: true,
  deleteNonAdminPrivateMsgs: false,
  privateModeEnabled: false,
  privateAutoClearEnabled: true,
  privateAccessCodes: [],
  privateUsers: [],
  communityForwardEnabled: false,
  communityTargetJid: '',
  communityTargetName: '',
  communityHistoryEnabled: false,
  communityHistoryTargetJid: '',
  communityHistoryCount: 10,
  communityHistoryIntroMessage:
    'Olá {nome}! Bem-vindo(a) à comunidade *{comunidade}*. Aqui estão as {qtd} figurinhas mais recentes do nosso histórico:',
  adminNumbers: [],
  welcomeEnabled: true,
  welcomeMessage:
    'Salve {nome}! Bem-vindo(a) ao grupo *{grupo}*.\n\nComandos disponíveis aqui no grupo:\n• *!som* + vídeo ou link (Instagram, TikTok, X) → Figurinha de vídeo (com áudio)\n• *!fig* + foto, GIF, vídeo ou link → Figurinha normal, GIF ou foto\n• *!menu* → Ver ajuda',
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
    cooldownSec: 4,
    maxDownloadMb: 50,
    renderKeepAliveEnabled: true,
    globalLimitEnabled: true,
    globalMaxStickersPerMinute: 12,
    globalMaxStickersPerHour: 180,
    globalMinSendDelayMs: 1200,
    globalMaxClearsPerMinute: 6,
  },
  groups: [],
  channels: [],
  stats: {
    totalStickers: 0,
    totalAudioStickers: 0,
    totalErrors: 0,
    avgProcessMs: 0,
    avgDownloadMs: 0,
    avgEncodeMs: 0,
    avgSendMs: 0,
    welcomesSent: 0,
    deletedPrivateMsgs: 0,
    communityForwardedCount: 0,
    communityHistorySentCount: 0,
  },
  customized: false,
};

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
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
        return this.normalizeLoaded(parsed);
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
    const framing: StickerFraming =
      parsed.defaultFraming === 'contain' ? 'contain' : 'cover';
    const codes = Array.isArray(parsed.privateAccessCodes) ? parsed.privateAccessCodes : [];
    const users = Array.isArray(parsed.privateUsers) ? parsed.privateUsers : [];
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      defaultFraming: framing,
      groupOnly: true,
      deleteNonAdminPrivateMsgs: Boolean(parsed.deleteNonAdminPrivateMsgs),
      privateModeEnabled: Boolean(parsed.privateModeEnabled),
      privateAutoClearEnabled: parsed.privateAutoClearEnabled ?? true,
      privateAccessCodes: codes,
      privateUsers: users,
      communityForwardEnabled: Boolean(parsed.communityForwardEnabled),
      communityTargetJid: typeof parsed.communityTargetJid === 'string' ? parsed.communityTargetJid.trim() : '',
      communityTargetName: typeof parsed.communityTargetName === 'string' ? parsed.communityTargetName.trim() : '',
      communityHistoryEnabled: Boolean(parsed.communityHistoryEnabled),
      communityHistoryTargetJid:
        typeof parsed.communityHistoryTargetJid === 'string' ? parsed.communityHistoryTargetJid.trim() : '',
      communityHistoryCount: Math.min(
        50,
        Math.max(1, Number(parsed.communityHistoryCount) || DEFAULT_CONFIG.communityHistoryCount)
      ),
      communityHistoryIntroMessage:
        typeof parsed.communityHistoryIntroMessage === 'string'
          ? parsed.communityHistoryIntroMessage
          : DEFAULT_CONFIG.communityHistoryIntroMessage,
      adminNumbers: Array.isArray(parsed.adminNumbers) ? parsed.adminNumbers : [],
      commands: {
        audioSticker: parsed.commands?.audioSticker || DEFAULT_CONFIG.commands.audioSticker,
        sticker: parsed.commands?.sticker || DEFAULT_CONFIG.commands.sticker,
        menu: parsed.commands?.menu || DEFAULT_CONFIG.commands.menu,
        activate: parsed.commands?.activate || DEFAULT_CONFIG.commands.activate,
      },
      optimization: {
        ...DEFAULT_CONFIG.optimization,
        ...(parsed.optimization || {}),
        maxDurationSec: Math.min(10, Math.max(2, Number(parsed.optimization?.maxDurationSec) || 10)),
        maxDownloadMb: Math.min(100, Math.max(5, Number(parsed.optimization?.maxDownloadMb) || 50)),
        globalLimitEnabled: parsed.optimization?.globalLimitEnabled ?? true,
        globalMaxStickersPerMinute: Math.min(60, Math.max(1, Number(parsed.optimization?.globalMaxStickersPerMinute) || 12)),
        globalMaxStickersPerHour: Math.min(1000, Math.max(10, Number(parsed.optimization?.globalMaxStickersPerHour) || 180)),
        globalMinSendDelayMs: Math.min(10000, Math.max(0, Number(parsed.optimization?.globalMinSendDelayMs ?? 1200))),
        globalMaxClearsPerMinute: Math.min(30, Math.max(1, Number(parsed.optimization?.globalMaxClearsPerMinute) || 6)),
      },
      stats: { ...DEFAULT_CONFIG.stats, ...(parsed.stats || {}) },
      groups: Array.isArray(parsed.groups) ? parsed.groups : [],
      channels: Array.isArray(parsed.channels) ? parsed.channels : [],
      customized: Boolean(
        parsed.customized ||
          parsed.privateModeEnabled ||
          codes.length > 0 ||
          users.length > 0 ||
          (Array.isArray(parsed.groups) && parsed.groups.length > 0)
      ),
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

    const cleanAdmins = Array.isArray(patch.adminNumbers)
      ? patch.adminNumbers.map((n) => String(n).replace(/\D/g, '')).filter((n) => n.length >= 8)
      : this.config.adminNumbers;

    const next: BotConfig = {
      ...this.config,
      ...patch,
      defaultFraming: nextFraming,
      groupOnly: true,
      deleteNonAdminPrivateMsgs: patch.deleteNonAdminPrivateMsgs ?? this.config.deleteNonAdminPrivateMsgs,
      privateModeEnabled: patch.privateModeEnabled ?? this.config.privateModeEnabled,
      privateAutoClearEnabled: patch.privateAutoClearEnabled ?? this.config.privateAutoClearEnabled,
      privateAccessCodes: Array.isArray(patch.privateAccessCodes)
        ? patch.privateAccessCodes
        : this.config.privateAccessCodes,
      privateUsers: Array.isArray(patch.privateUsers)
        ? patch.privateUsers
        : this.config.privateUsers,
      communityForwardEnabled: patch.communityForwardEnabled ?? this.config.communityForwardEnabled,
      communityTargetJid:
        typeof patch.communityTargetJid === 'string'
          ? patch.communityTargetJid.trim()
          : this.config.communityTargetJid,
      communityTargetName:
        typeof patch.communityTargetName === 'string'
          ? patch.communityTargetName.trim()
          : this.config.communityTargetName,
      communityHistoryEnabled: patch.communityHistoryEnabled ?? this.config.communityHistoryEnabled,
      communityHistoryTargetJid:
        typeof patch.communityHistoryTargetJid === 'string'
          ? patch.communityHistoryTargetJid.trim()
          : this.config.communityHistoryTargetJid,
      communityHistoryCount:
        patch.communityHistoryCount !== undefined
          ? Math.min(50, Math.max(1, Number(patch.communityHistoryCount) || 10))
          : this.config.communityHistoryCount,
      communityHistoryIntroMessage:
        typeof patch.communityHistoryIntroMessage === 'string'
          ? patch.communityHistoryIntroMessage
          : this.config.communityHistoryIntroMessage,
      adminNumbers: cleanAdmins,
      commands: {
        audioSticker: patch.commands?.audioSticker || this.config.commands.audioSticker,
        sticker: patch.commands?.sticker || this.config.commands.sticker,
        menu: patch.commands?.menu || this.config.commands.menu,
        activate: patch.commands?.activate || this.config.commands.activate,
      },
      optimization: {
        ...this.config.optimization,
        ...(patch.optimization || {}),
      },
      stats: {
        ...this.config.stats,
        ...(patch.stats || {}),
      },
      groups: Array.isArray(patch.groups) ? patch.groups : this.config.groups,
      channels: Array.isArray(patch.channels) ? patch.channels : this.config.channels,
      customized: true,
    };

    next.optimization.maxDurationSec = Math.max(2, Math.min(10, Number(next.optimization.maxDurationSec) || 10));
    next.optimization.targetMaxKb = Math.max(150, Math.min(495, Number(next.optimization.targetMaxKb) || 490));
    next.optimization.fps = Math.max(6, Math.min(20, Number(next.optimization.fps) || 7));
    next.optimization.audioBitrateKbps = Math.max(16, Math.min(64, Number(next.optimization.audioBitrateKbps) || 24));
    next.optimization.maxConcurrentJobs = Math.max(1, Math.min(3, Number(next.optimization.maxConcurrentJobs) || 1));
    next.optimization.maxQueueSize = Math.max(1, Math.min(25, Number(next.optimization.maxQueueSize) || 15));
    next.optimization.cooldownSec = Math.max(0, Math.min(30, Number(next.optimization.cooldownSec ?? 4)));
    next.optimization.maxDownloadMb = Math.max(5, Math.min(100, Number(next.optimization.maxDownloadMb) || 50));
    next.optimization.globalLimitEnabled =
      patch.optimization?.globalLimitEnabled ?? this.config.optimization.globalLimitEnabled ?? true;
    next.optimization.globalMaxStickersPerMinute = Math.max(
      1,
      Math.min(60, Number(next.optimization.globalMaxStickersPerMinute) || 12)
    );
    next.optimization.globalMaxStickersPerHour = Math.max(
      10,
      Math.min(1000, Number(next.optimization.globalMaxStickersPerHour) || 180)
    );
    next.optimization.globalMinSendDelayMs = Math.max(
      0,
      Math.min(10000, Number(next.optimization.globalMinSendDelayMs ?? 1200))
    );
    next.optimization.globalMaxClearsPerMinute = Math.max(
      1,
      Math.min(30, Number(next.optimization.globalMaxClearsPerMinute) || 6)
    );

    this.config = next;
    this.persist(next);
    return next;
  }

  upsertGroup(jid: string, name: string, partial?: Partial<GroupConfig>): GroupConfig {
    const existing = this.config.groups.find((g) => g.jid === jid);
    const now = new Date().toISOString();
    if (existing) {
      if (name && name !== existing.name) existing.name = name;
      existing.lastActiveAt = now;
      if (partial) Object.assign(existing, partial);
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
      ...(partial?.isCommunity !== undefined ? { isCommunity: partial.isCommunity } : {}),
      ...(partial?.isCommunityAnnounce !== undefined ? { isCommunityAnnounce: partial.isCommunityAnnounce } : {}),
      ...(partial?.linkedParent ? { linkedParent: partial.linkedParent } : {}),
      ...(partial?.announce !== undefined ? { announce: partial.announce } : {}),
    };
    this.config.groups = [created, ...this.config.groups];
    this.config.customized = true;
    this.persist(this.config);
    return created;
  }

  removeGroup(jid: string): boolean {
    const before = this.config.groups.length;
    this.config.groups = this.config.groups.filter((g) => g.jid !== jid);
    if (this.config.groups.length !== before) {
      this.config.customized = true;
      this.persist(this.config);
      return true;
    }
    return false;
  }

  upsertChannel(channel: {
    jid: string;
    name: string;
    invite?: string;
    role?: string;
  }): ChannelConfig {
    const normalizedJid = channel.jid.trim();
    const list = Array.isArray(this.config.channels) ? this.config.channels : [];
    const existing = list.find((c) => c.jid === normalizedJid);
    if (existing) {
      if (channel.name && channel.name.trim()) existing.name = channel.name.trim();
      if (channel.invite) existing.invite = channel.invite;
      if (channel.role) existing.role = channel.role;
      this.config.customized = true;
      this.persist(this.config);
      return existing;
    }

    const created: ChannelConfig = {
      jid: normalizedJid,
      name: channel.name?.trim() || normalizedJid.replace('@newsletter', ''),
      ...(channel.invite ? { invite: channel.invite } : {}),
      ...(channel.role ? { role: channel.role } : {}),
      addedAt: new Date().toISOString(),
    };
    this.config.channels = [created, ...list];
    this.config.customized = true;
    this.persist(this.config);
    return created;
  }

  removeChannel(jid: string): boolean {
    const list = Array.isArray(this.config.channels) ? this.config.channels : [];
    const next = list.filter((c) => c.jid !== jid);
    if (next.length !== list.length) {
      this.config.channels = next;
      if (this.config.communityTargetJid === jid) {
        this.config.communityTargetJid = '';
        this.config.communityTargetName = '';
      }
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

  recordDeletedPrivateMsg(): void {
    this.config.stats.deletedPrivateMsgs += 1;
    this.persist(this.config);
  }

  recordCommunityForward(): void {
    this.config.stats.communityForwardedCount += 1;
    this.persist(this.config);
  }

  recordCommunityHistorySent(): void {
    this.config.stats.communityHistorySentCount += 1;
    this.persist(this.config);
  }

  private normalizePhoneDigits(val: string): string {
    return val.replace(/\D/g, '');
  }

  private sanitizeCode(raw: string): string {
    return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
  }

  private generateUniqueCode(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 20; attempt++) {
      let suffix = '';
      for (let i = 0; i < 6; i++) {
        suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
      }
      const candidate = `ZAP-${suffix}`;
      if (!this.config.privateAccessCodes.some((c) => c.code === candidate)) {
        return candidate;
      }
    }
    return `ZAP-${Date.now().toString(36).toUpperCase().slice(-6)}`;
  }

  createPrivateCode(maxUsers = 50, customCode?: string): PrivateAccessCode {
    const cleanMax = Math.max(1, Math.min(5000, Math.floor(Number(maxUsers) || 50)));
    let code = customCode ? this.sanitizeCode(customCode) : '';
    if (!code) {
      code = this.generateUniqueCode();
    } else if (code.length < 3) {
      throw new Error('O código personalizado deve ter pelo menos 3 caracteres.');
    } else if (this.config.privateAccessCodes.some((c) => c.code === code)) {
      throw new Error(`O código ${code} já existe.`);
    }

    const entry: PrivateAccessCode = {
      code,
      maxUsers: cleanMax,
      usedCount: 0,
      active: true,
      createdAt: new Date().toISOString(),
    };
    this.config.privateAccessCodes = [entry, ...this.config.privateAccessCodes];
    this.config.customized = true;
    this.persist(this.config);
    return entry;
  }

  updatePrivateCode(
    rawCode: string,
    patch: { active?: boolean; maxUsers?: number }
  ): PrivateAccessCode | null {
    const code = this.sanitizeCode(rawCode);
    const existing = this.config.privateAccessCodes.find((c) => c.code === code);
    if (!existing) return null;
    if (typeof patch.active === 'boolean') existing.active = patch.active;
    if (patch.maxUsers !== undefined) {
      existing.maxUsers = Math.max(1, Math.min(5000, Math.floor(Number(patch.maxUsers) || existing.maxUsers)));
    }
    this.config.customized = true;
    this.persist(this.config);
    return existing;
  }

  deletePrivateCode(rawCode: string): boolean {
    const code = this.sanitizeCode(rawCode);
    const before = this.config.privateAccessCodes.length;
    this.config.privateAccessCodes = this.config.privateAccessCodes.filter((c) => c.code !== code);
    if (this.config.privateAccessCodes.length !== before) {
      this.config.customized = true;
      this.persist(this.config);
      return true;
    }
    return false;
  }

  findPrivateUser(jid: string, altJid?: string, phoneDigits?: string): PrivateUser | undefined {
    const cleanPhone = phoneDigits ? this.normalizePhoneDigits(phoneDigits) : '';
    const candidates = new Set([jid, altJid].filter(Boolean) as string[]);
    return this.config.privateUsers.find((u) => {
      if (candidates.has(u.jid) || (u.lid && candidates.has(u.lid))) return true;
      if (cleanPhone && u.phone && (u.phone === cleanPhone || u.phone.endsWith(cleanPhone) || cleanPhone.endsWith(u.phone))) {
        // Keep LID/JID linkage fresh in memory when matched by phone
        if (jid.endsWith('@lid') && !u.lid) {
          u.lid = jid;
        }
        return true;
      }
      return false;
    });
  }

  redeemPrivateCode(
    rawText: string,
    identity: { jid: string; lid?: string; phone: string; name: string }
  ): {
    status: 'redeemed' | 'already_registered' | 'invalid' | 'exhausted' | 'inactive';
    user?: PrivateUser;
    code?: PrivateAccessCode;
  } {
    const existing = this.findPrivateUser(identity.jid, identity.lid, identity.phone);
    if (existing) {
      return { status: 'already_registered', user: existing };
    }

    const tokens = rawText
      .trim()
      .split(/\s+/)
      .map((t) => this.sanitizeCode(t.replace(/^#/, '')))
      .filter((t) => t.length >= 3);
    const fullClean = this.sanitizeCode(rawText.replace(/^#/, ''));
    if (fullClean.length >= 3 && !tokens.includes(fullClean)) {
      tokens.unshift(fullClean);
    }

    const matchedCode = this.config.privateAccessCodes.find((c) => tokens.includes(c.code));
    if (!matchedCode) {
      return { status: 'invalid' };
    }
    if (!matchedCode.active) {
      return { status: 'inactive', code: matchedCode };
    }
    if (matchedCode.usedCount >= matchedCode.maxUsers) {
      return { status: 'exhausted', code: matchedCode };
    }

    const now = new Date().toISOString();
    const cleanPhone = this.normalizePhoneDigits(identity.phone);
    const created: PrivateUser = {
      jid: identity.jid,
      ...(identity.lid ? { lid: identity.lid } : {}),
      phone: cleanPhone,
      name: identity.name || (cleanPhone ? `+${cleanPhone}` : 'Usuário'),
      codeUsed: matchedCode.code,
      enabled: true,
      totalStickers: 0,
      registeredAt: now,
      lastActiveAt: now,
    };

    matchedCode.usedCount += 1;
    this.config.privateUsers = [created, ...this.config.privateUsers];
    this.config.customized = true;
    this.persist(this.config);
    return { status: 'redeemed', user: created, code: matchedCode };
  }

  upsertManualPrivateUser(phoneOrJid: string, name?: string): PrivateUser {
    const cleanPhone = this.normalizePhoneDigits(phoneOrJid);
    if (cleanPhone.length < 8) {
      throw new Error('Informe um número válido com DDI e DDD (ex: 5511999998888).');
    }
    const jid = `${cleanPhone}@s.whatsapp.net`;
    const existing = this.findPrivateUser(jid, undefined, cleanPhone);
    const now = new Date().toISOString();
    if (existing) {
      if (name && name.trim()) existing.name = name.trim();
      existing.enabled = true;
      existing.lastActiveAt = now;
      this.config.customized = true;
      this.persist(this.config);
      return existing;
    }

    const created: PrivateUser = {
      jid,
      phone: cleanPhone,
      name: name?.trim() || `+${cleanPhone}`,
      codeUsed: 'MANUAL',
      enabled: true,
      totalStickers: 0,
      registeredAt: now,
      lastActiveAt: now,
    };
    this.config.privateUsers = [created, ...this.config.privateUsers];
    this.config.customized = true;
    this.persist(this.config);
    return created;
  }

  updatePrivateUser(
    id: string,
    patch: { enabled?: boolean; name?: string }
  ): PrivateUser | null {
    const user = this.config.privateUsers.find((u) => u.jid === id || u.phone === id || u.lid === id);
    if (!user) return null;
    if (typeof patch.enabled === 'boolean') user.enabled = patch.enabled;
    if (typeof patch.name === 'string' && patch.name.trim()) user.name = patch.name.trim();
    this.config.customized = true;
    this.persist(this.config);
    return user;
  }

  deletePrivateUser(id: string): boolean {
    const before = this.config.privateUsers.length;
    this.config.privateUsers = this.config.privateUsers.filter(
      (u) => u.jid !== id && u.phone !== id && u.lid !== id
    );
    if (this.config.privateUsers.length !== before) {
      this.config.customized = true;
      this.persist(this.config);
      return true;
    }
    return false;
  }

  recordPrivateStickerSuccess(jid: string, altJid?: string, phoneDigits?: string): void {
    const user = this.findPrivateUser(jid, altJid, phoneDigits);
    if (user) {
      user.totalStickers += 1;
      user.lastActiveAt = new Date().toISOString();
      this.persist(this.config);
    }
  }
}

export const configStore = new ConfigStore();
