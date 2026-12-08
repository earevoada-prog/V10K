export type StickerFraming = 'cover' | 'contain';
export type ConnectionState = 'disconnected' | 'connecting' | 'qr' | 'pairing' | 'connected';
export type ConnectionQuality = 'excelente' | 'estavel' | 'instavel' | 'offline';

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
  communityHistorySentCount?: number;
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
  communityHistoryEnabled?: boolean;
  communityHistoryTargetJid?: string;
  communityHistoryCount?: number;
  communityHistoryIntroMessage?: string;
  adminNumbers: string[];
  welcomeEnabled: boolean;
  welcomeMessage: string;
  commands: CommandConfig;
  optimization: OptimizationConfig;
  groups: GroupConfig[];
  channels?: ChannelConfig[];
  stats: BotStats;
  customized?: boolean;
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
  sessionVersion?: number;
  queue: QueueItemSnapshot[];
  maxQueueSize: number;
  historyArchiveCount?: number;
  globalProtection?: GlobalProtectionSnapshot;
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

export interface ActivityLog {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
  groupName?: string;
}

export interface SystemMetrics {
  rssMb: number;
  heapUsedMb: number;
  uptimeSec: number;
  activeJobs: number;
  queuedJobs: number;
}

export interface DashboardState {
  bot: BotRuntimeSnapshot;
  config: BotConfig;
  logs: ActivityLog[];
  metrics: SystemMetrics;
}
