import { useEffect, useRef, useState } from 'react';
import {
  Cpu,
  QrCode,
  RefreshCw,
  Terminal,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  exportSessionBackup,
  fetchDashboardState,
  restoreSessionBackup,
  updateBotConfig,
} from './api';
import { CommandsTab } from './components/CommandsTab';
import { ConnectionTab } from './components/ConnectionTab';
import { GroupsWelcomeTab } from './components/GroupsWelcomeTab';
import { RenderOptTab } from './components/RenderOptTab';
import type { BotConfig, DashboardState } from './types';

type TabId = 'connection' | 'groups' | 'commands' | 'render';

const STATE_CACHE_KEY = 'zapsticker_state_v1';
const CONFIG_BACKUP_KEY = 'zapsticker_config_backup_v1';
const TAB_CACHE_KEY = 'zapsticker_active_tab';
export const WA_BROWSER_SESSION_KEY = 'zapsticker_wa_session_v1';
export const WA_MANUAL_LOGOUT_KEY = 'zapsticker_manual_logout_v1';

export interface BrowserSavedSession {
  sessionB64: string;
  savedAt: string;
  userName: string;
}

const INITIAL_DASHBOARD_STATE: DashboardState = {
  bot: {
    connectionState: 'disconnected',
    connectionQuality: 'offline',
    socketLatencyMs: null,
    connectedAt: null,
    lastHealthCheckAt: null,
    qrDataUrl: null,
    pairingCode: null,
    connectedUser: null,
    lastDisconnectReason: null,
    reconnectAttempts: 0,
    hasSavedSession: false,
    sessionVersion: 0,
    queue: [],
    maxQueueSize: 15,
    historyArchiveCount: 0,
    globalProtection: {
      enabled: true,
      sentLastMinute: 0,
      maxPerMinute: 12,
      sentLastHour: 0,
      maxPerHour: 180,
      clearsLastMinute: 0,
      maxClearsPerMinute: 6,
      minSendDelayMs: 1200,
      cooldownActiveUntil: null,
      blockedRequests: 0,
    },
  },
  config: {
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
  },
  logs: [],
  metrics: {
    rssMb: 0,
    heapUsedMb: 0,
    uptimeSec: 0,
    activeJobs: 0,
    queuedJobs: 0,
  },
};

function loadInitialState(): DashboardState {
  try {
    const raw = localStorage.getItem(STATE_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DashboardState;
      if (parsed && parsed.bot && parsed.config) {
        return parsed;
      }
    }
  } catch {
    // Fallback to initial state
  }
  return INITIAL_DASHBOARD_STATE;
}

function loadInitialTab(): TabId {
  try {
    const saved = localStorage.getItem(TAB_CACHE_KEY);
    if (saved === 'connection' || saved === 'groups' || saved === 'commands' || saved === 'render') {
      return saved;
    }
  } catch {
    // Ignore
  }
  return 'connection';
}

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: typeof QrCode }> = [
  { id: 'connection', label: 'Conexão e Fila', icon: QrCode },
  { id: 'groups', label: 'Grupos e Privado', icon: Users },
  { id: 'commands', label: 'Comandos Básicos', icon: Terminal },
  { id: 'render', label: 'Mapa e Render 24/7', icon: Cpu },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>(loadInitialTab);
  const [data, setData] = useState<DashboardState>(loadInitialState);
  const [refreshing, setRefreshing] = useState(false);
  const lastBackedUpVersionRef = useRef<number>(-1);
  const autoRestoreTriedRef = useRef(false);

  const autoConfigRestoreTriedRef = useRef(false);

  function applyState(next: DashboardState) {
    setData(next);
    try {
      const lightweight: DashboardState = {
        ...next,
        bot: { ...next.bot, qrDataUrl: null },
        logs: next.logs.slice(0, 15),
      };
      localStorage.setItem(STATE_CACHE_KEY, JSON.stringify(lightweight));

      if (
        next.config.customized ||
        next.config.groups.length > 0 ||
        next.config.adminNumbers.length > 0 ||
        next.config.privateModeEnabled ||
        next.config.privateAccessCodes.length > 0 ||
        next.config.privateUsers.length > 0
      ) {
        const { stats: _stats, ...configWithoutStats } = next.config;
        localStorage.setItem(
          CONFIG_BACKUP_KEY,
          JSON.stringify({
            savedAt: new Date().toISOString(),
            config: configWithoutStats,
          })
        );
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  function handleTabChange(id: TabId) {
    setActiveTab(id);
    try {
      localStorage.setItem(TAB_CACHE_KEY, id);
    } catch {
      // Ignore
    }
  }

  useEffect(() => {
    fetchDashboardState()
      .then((next) => {
        applyState(next);

        // Auto-restore saved config from browser localStorage when server starts with fresh defaults
        if (
          !autoConfigRestoreTriedRef.current &&
          !next.config.customized &&
          next.config.groups.length === 0 &&
          !next.config.privateModeEnabled &&
          next.config.privateAccessCodes.length === 0 &&
          next.config.privateUsers.length === 0
        ) {
          autoConfigRestoreTriedRef.current = true;
          try {
            const rawCfg = localStorage.getItem(CONFIG_BACKUP_KEY);
            if (rawCfg) {
              const parsed = JSON.parse(rawCfg) as { config?: Partial<BotConfig> };
              if (parsed?.config && typeof parsed.config === 'object') {
                updateBotConfig(parsed.config)
                  .then((restored) => applyState(restored))
                  .catch(() => {});
              }
            }
          } catch {
            // Ignore corrupt config backup
          }
        }

        // If server restarted cleanly with no session (e.g. site update), auto-restore from browser storage
        if (
          !autoRestoreTriedRef.current &&
          !next.bot.hasSavedSession &&
          next.bot.connectionState === 'disconnected'
        ) {
          autoRestoreTriedRef.current = true;
          try {
            const manualLogout = localStorage.getItem(WA_MANUAL_LOGOUT_KEY) === '1';
            const rawSaved = localStorage.getItem(WA_BROWSER_SESSION_KEY);
            if (!manualLogout && rawSaved) {
              const parsed = JSON.parse(rawSaved) as BrowserSavedSession;
              if (parsed?.sessionB64) {
                restoreSessionBackup(parsed.sessionB64)
                  .then((restored) => applyState(restored))
                  .catch(() => {});
              }
            }
          } catch {
            // Ignore corrupt browser session
          }
        }
      })
      .catch(() => {});

    const es = new EventSource('/api/events');
    es.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as DashboardState;
        applyState(parsed);
      } catch {
        // Ignore malformed SSE chunk
      }
    };

    return () => {
      es.close();
    };
  }, []);

  // Automatically sync live WhatsApp session into browser localStorage whenever connected
  useEffect(() => {
    const version = data.bot.sessionVersion ?? 0;
    if (
      data.bot.connectionState === 'connected' &&
      data.bot.hasSavedSession &&
      version !== lastBackedUpVersionRef.current
    ) {
      lastBackedUpVersionRef.current = version;
      try {
        localStorage.removeItem(WA_MANUAL_LOGOUT_KEY);
      } catch {
        // Ignore
      }
      exportSessionBackup()
        .then((res) => {
          if (!res.sessionB64) return;
          const payload: BrowserSavedSession = {
            sessionB64: res.sessionB64,
            savedAt: new Date().toISOString(),
            userName: data.bot.connectedUser?.name || 'WhatsApp Bot',
          };
          try {
            localStorage.setItem(WA_BROWSER_SESSION_KEY, JSON.stringify(payload));
          } catch {
            // Ignore quota errors
          }
        })
        .catch(() => {});
    }
  }, [data.bot.connectionState, data.bot.hasSavedSession, data.bot.sessionVersion, data.bot.connectedUser?.name]);

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];
  const isConnected = data.bot.connectionState === 'connected';

  async function handleManualRefresh() {
    setRefreshing(true);
    try {
      applyState(await fetchDashboardState());
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            ZapSticker Studio
          </span>
        </div>

        <nav className="flex-1 p-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleTabChange(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-emerald-50 text-emerald-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-700' : 'text-slate-400'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex items-center gap-2 min-w-0">
              {isConnected ? (
                <Wifi className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <WifiOff className="w-4 h-4 text-slate-400 shrink-0" />
              )}
              <span className="truncate font-medium">
                {data.bot.connectionQuality === 'excelente'
                  ? 'Conexão Excelente'
                  : data.bot.connectionQuality === 'estavel'
                    ? 'Conexão Estável'
                    : data.bot.connectionQuality === 'instavel'
                      ? 'Conexão Instável'
                      : 'WhatsApp Offline'}
              </span>
            </div>
            {data.bot.socketLatencyMs !== null && data.bot.socketLatencyMs !== undefined && (
              <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                {data.bot.socketLatencyMs}ms
              </span>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="lg:hidden font-display font-bold text-slate-900 whitespace-nowrap">
              ZapSticker
            </span>
            <span className="hidden lg:inline text-slate-400">Painel</span>
            <span className="text-slate-300" aria-hidden="true">/</span>
            <h1 className="font-semibold text-slate-900 truncate">{currentNav.label}</h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden sm:inline text-xs text-slate-500">
              Instagram · TikTok · X · {data.config.privateModeEnabled ? 'Grupos e Privado' : 'Somente Grupos'}
            </span>
            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Atualizar
            </button>
          </div>
        </header>

        {/* Mobile Nav Bar */}
        <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-2 overflow-x-auto flex items-center gap-1.5">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleTabChange(item.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Viewport Body */}
        <main className="flex-1 p-4 sm:p-8 max-w-6xl w-full mx-auto">
          {activeTab === 'connection' && (
            <ConnectionTab data={data} onStateUpdate={applyState} />
          )}
          {activeTab === 'groups' && (
            <GroupsWelcomeTab data={data} onStateUpdate={applyState} />
          )}
          {activeTab === 'commands' && (
            <CommandsTab data={data} onStateUpdate={applyState} />
          )}
          {activeTab === 'render' && (
            <RenderOptTab data={data} onStateUpdate={applyState} />
          )}
        </main>
      </div>
    </div>
  );
}
