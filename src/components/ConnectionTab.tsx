import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  LogOut,
  Power,
  QrCode,
  RefreshCw,
  Smartphone,
  Upload,
  WifiOff,
} from 'lucide-react';
import {
  connectWhatsApp,
  disconnectWhatsApp,
  exportSessionBackup,
  logoutWhatsApp,
  pingWhatsAppHealth,
  restoreSessionBackup,
} from '../api';
import {
  WA_BROWSER_SESSION_KEY,
  WA_MANUAL_LOGOUT_KEY,
  type BrowserSavedSession,
} from '../App';
import type { ConnectionQuality, DashboardState } from '../types';

interface ConnectionTabProps {
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

const QUALITY_META: Record<
  ConnectionQuality,
  { title: string; detail: string; textTone: string; boxTone: string }
> = {
  excelente: {
    title: 'Conexão Excelente',
    detail: 'Socket WhatsApp respondendo rápido e estável.',
    textTone: 'text-emerald-800',
    boxTone: 'bg-emerald-50 border-emerald-200',
  },
  estavel: {
    title: 'Conexão Estável',
    detail: 'Operando normalmente com latência moderada.',
    textTone: 'text-emerald-800',
    boxTone: 'bg-emerald-50/70 border-emerald-200',
  },
  instavel: {
    title: 'Conexão Instável',
    detail: 'Latência alta ou reconectando automaticamente.',
    textTone: 'text-amber-800',
    boxTone: 'bg-amber-50 border-amber-200',
  },
  offline: {
    title: 'Desconectado',
    detail: 'Faça login via QR Code ou Código por Número para iniciar.',
    textTone: 'text-slate-700',
    boxTone: 'bg-slate-50 border-slate-200',
  },
};

export function ConnectionTab({ data, onStateUpdate }: ConnectionTabProps) {
  const { bot, config, logs, metrics } = data;
  const [loginMode, setLoginMode] = useState<'qr' | 'pairing'>('qr');
  const [phoneInput, setPhoneInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [pinging, setPinging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [backupB64, setBackupB64] = useState('');
  const [restoreInput, setRestoreInput] = useState('');
  const [copied, setCopied] = useState(false);

  const isConnected = bot.connectionState === 'connected';
  const isBusyConnecting = bot.connectionState === 'connecting';
  const quality = QUALITY_META[bot.connectionQuality];

  async function handleSwitchLoginMode(nextMode: 'qr' | 'pairing') {
    if (nextMode === loginMode) return;
    setError(null);
    setLoginMode(nextMode);
    if (
      !isConnected &&
      (bot.connectionState === 'qr' ||
        bot.connectionState === 'pairing' ||
        bot.connectionState === 'connecting')
    ) {
      setBusy(true);
      try {
        onStateUpdate(await disconnectWhatsApp());
      } catch {
        // Ignore disconnect error when switching mode
      } finally {
        setBusy(false);
      }
    }
  }

  async function handleConnect() {
    setError(null);
    setBusy(true);
    try {
      try {
        localStorage.removeItem(WA_MANUAL_LOGOUT_KEY);
      } catch {
        // Ignore
      }
      const next = await connectWhatsApp(loginMode === 'pairing' ? phoneInput : undefined);
      onStateUpdate(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    setError(null);
    setBusy(true);
    try {
      onStateUpdate(await disconnectWhatsApp());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setError(null);
    setBusy(true);
    try {
      try {
        localStorage.removeItem(WA_BROWSER_SESSION_KEY);
        localStorage.setItem(WA_MANUAL_LOGOUT_KEY, '1');
      } catch {
        // Ignore
      }
      onStateUpdate(await logoutWhatsApp());
      setBackupB64('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleReconnectBrowserSession() {
    if (!browserSaved?.sessionB64) return;
    setError(null);
    setBusy(true);
    try {
      try {
        localStorage.removeItem(WA_MANUAL_LOGOUT_KEY);
      } catch {
        // Ignore
      }
      const next = await restoreSessionBackup(browserSaved.sessionB64);
      onStateUpdate(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestHealth() {
    setPinging(true);
    try {
      onStateUpdate(await pingWhatsAppHealth());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPinging(false);
    }
  }

  async function handleExportSession() {
    setError(null);
    try {
      const res = await exportSessionBackup();
      setBackupB64(res.sessionB64);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleRestoreSession() {
    if (!restoreInput.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const next = await restoreSessionBackup(restoreInput);
      onStateUpdate(next);
      setRestoreInput('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function handleCopyBackup() {
    if (!backupB64) return;
    navigator.clipboard.writeText(backupB64);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  const formattedPairingCode = bot.pairingCode
    ? bot.pairingCode.length === 8 && !bot.pairingCode.includes('-')
      ? `${bot.pairingCode.slice(0, 4)}-${bot.pairingCode.slice(4)}`
      : bot.pairingCode
    : null;

  let browserSaved: BrowserSavedSession | null = null;
  try {
    const raw = localStorage.getItem(WA_BROWSER_SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BrowserSavedSession;
      if (parsed?.sessionB64) browserSaved = parsed;
    }
  } catch {
    browserSaved = null;
  }

  return (
    <div className="space-y-6">
      {/* Connection Quality & Health Sector */}
      <section className={`border rounded-xl p-5 ${quality.boxTone}`}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className={`w-10 h-10 rounded-lg bg-white border border-black/10 flex items-center justify-center shrink-0 ${quality.textTone}`}>
              {bot.connectionQuality === 'excelente' || bot.connectionQuality === 'estavel' ? (
                <CheckCircle2 className="w-5 h-5" />
              ) : bot.connectionQuality === 'instavel' ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <WifiOff className="w-5 h-5" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className={`text-base font-semibold ${quality.textTone}`}>
                  Saúde da Conexão: {quality.title}
                </h2>
                <span className="text-xs text-slate-600">· {quality.detail}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-600 font-mono tabular-nums">
                <span>
                  Latência WhatsApp:{' '}
                  {bot.socketLatencyMs !== null ? `${bot.socketLatencyMs} ms` : '—'}
                </span>
                <span aria-hidden="true">·</span>
                <span>Reconexões: {bot.reconnectAttempts}</span>
                <span aria-hidden="true">·</span>
                <span>
                  Última checagem:{' '}
                  {bot.lastHealthCheckAt
                    ? new Date(bot.lastHealthCheckAt).toLocaleTimeString('pt-BR')
                    : '—'}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={!isConnected || pinging}
            onClick={handleTestHealth}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-300 text-slate-800 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Activity className={`w-3.5 h-3.5 ${pinging ? 'animate-pulse' : ''}`} />
            {pinging ? 'Testando sinal...' : 'Testar conexão agora'}
          </button>
        </div>
      </section>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">Figurinhas geradas</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {config.stats.totalStickers}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {config.stats.totalAudioStickers} com áudio
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">Velocidade média</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {config.stats.avgProcessMs > 0 ? `${config.stats.avgProcessMs} ms` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500">Sem verificação pesada de grupo</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">
            {config.privateModeEnabled ? 'Conversas limpas (PV)' : 'PVs apagados (não-ADM)'}
          </p>
          <p className="mt-1 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {config.stats.deletedPrivateMsgs}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {config.privateModeEnabled
              ? config.privateAutoClearEnabled
                ? 'Privado ativo com auto-limpeza'
                : 'Atendimento privado ativo'
              : 'Somente grupos respondem'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs font-medium text-slate-500">Memória Render</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {metrics.rssMb} MB
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            Limite Free Tier: 512 MB
          </p>
        </div>
      </div>

      {/* Main Connection Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <h3 className="text-lg font-semibold text-slate-900">
                  Login e Sessão WhatsApp
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Conecte via QR Code ou código numérico com reconexão automática
                </p>
              </div>

              {!isConnected && (
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSwitchLoginMode('qr')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      loginMode === 'qr'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    QR Code
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSwitchLoginMode('pairing')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      loginMode === 'pairing'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Código por Número
                  </button>
                </div>
              )}
            </div>

            {error && (
              <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {error}
              </div>
            )}

            {bot.lastDisconnectReason && !isConnected && (
              <div className="mt-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
                {bot.lastDisconnectReason}
              </div>
            )}

            {isConnected && bot.connectedUser && (
              <div className="mt-6 space-y-4">
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-xs font-medium text-slate-500">Aparelho conectado</p>
                    <p className="text-base font-semibold text-slate-900 mt-0.5">
                      {bot.connectedUser.name}
                    </p>
                    <p className="text-xs text-slate-600 font-mono mt-0.5">
                      {bot.connectedUser.id}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-slate-500">Conectado desde</p>
                    <p className="text-xs font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                      {bot.connectedAt
                        ? new Date(bot.connectedAt).toLocaleTimeString('pt-BR')
                        : 'Agora'}
                    </p>
                  </div>
                </div>

                <div className="text-sm text-slate-600 leading-relaxed">
                  Sessão ativa com proteção anti-queda (ping de socket a cada 25s, checagem leve a cada 2 min sem disputar com a fila e reconexão automática apenas se desconectar).
                </div>
              </div>
            )}

            {!isConnected && loginMode === 'qr' && (
              bot.qrDataUrl ? (
                <div className="mt-6 flex flex-col sm:flex-row items-center gap-6">
                  <div className="p-3 bg-white border border-slate-200 rounded-xl shrink-0">
                    <img
                      src={bot.qrDataUrl}
                      alt="QR Code para conectar WhatsApp"
                      className="w-52 h-52 object-contain"
                    />
                  </div>
                  <div className="space-y-2 text-sm text-slate-600">
                    <p className="font-semibold text-slate-900">Como escanear:</p>
                    <p>1. Abra o WhatsApp no celular do bot.</p>
                    <p>2. Toque em Aparelhos conectados.</p>
                    <p>3. Toque em Conectar aparelho e aponte para o QR Code.</p>
                  </div>
                </div>
              ) : isBusyConnecting ? (
                <div className="mt-6 p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-center gap-3">
                  <RefreshCw className="w-5 h-5 text-emerald-600 animate-spin shrink-0" />
                  <span>
                    Conectando e sincronizando sessão com o WhatsApp... Aguarde alguns segundos.
                  </span>
                </div>
              ) : (
                <div className="mt-6 p-4 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-600 flex items-center gap-3">
                  <QrCode className="w-5 h-5 text-slate-500 shrink-0" />
                  <span>
                    Clique em <strong>Gerar QR Code</strong> abaixo ou alterne para <strong>Código por Número</strong> acima.
                  </span>
                </div>
              )
            )}

            {!isConnected && loginMode === 'pairing' && (
              <div className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="wa-phone">
                    Número do WhatsApp (com DDI e DDD, ex: 5511999998888)
                  </label>
                  <input
                    id="wa-phone"
                    type="tel"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="5511999998888"
                    className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>

                {formattedPairingCode && (
                  <div className="p-5 bg-slate-50 border border-slate-200 rounded-xl text-center">
                    <p className="text-xs font-medium text-slate-500">
                      Digite este código no seu WhatsApp
                    </p>
                    <p className="mt-2 text-3xl font-bold tracking-[0.2em] text-slate-900 font-mono">
                      {formattedPairingCode}
                    </p>
                    <p className="mt-2 text-xs text-slate-500">
                      Aparelhos conectados → Conectar aparelho → Conectar com número de telefone
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 flex flex-wrap items-center gap-3">
            {!isConnected ? (
              <>
                <button
                  type="button"
                  disabled={
                    busy ||
                    isBusyConnecting ||
                    (loginMode === 'pairing' && phoneInput.replace(/\D/g, '').length < 10)
                  }
                  onClick={handleConnect}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {loginMode === 'pairing' ? <Smartphone className="w-4 h-4" /> : <Power className="w-4 h-4" />}
                  {busy || isBusyConnecting
                    ? 'Conectando...'
                    : loginMode === 'pairing'
                      ? 'Gerar código no número'
                      : bot.qrDataUrl
                        ? 'Gerar novo QR Code'
                        : 'Gerar QR Code'}
                </button>

                {(bot.connectionState === 'qr' ||
                  bot.connectionState === 'pairing' ||
                  bot.connectionState === 'connecting') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleDisconnect}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Cancelar
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleDisconnect}
                className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-4 h-4" />
                Reiniciar socket
              </button>
            )}

            {(isConnected || bot.hasSavedSession) && (
              <button
                type="button"
                disabled={busy}
                onClick={handleLogout}
                className="inline-flex items-center gap-2 px-4 py-2 bg-white hover:bg-red-50 border border-slate-300 hover:border-red-300 text-red-700 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-4 h-4" />
                Deslogar aparelho
              </button>
            )}
          </div>
        </div>

        {/* Render & Browser Session Persistence Card */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Sessão Salva no Navegador e Render
            </h3>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
              Quando conectado, sua sessão fica salva automaticamente neste navegador para reconectar após atualizações do site (ou use <code className="text-xs bg-slate-100 px-1.5 py-0.5 rounded">WHATSAPP_SESSION_B64</code> no Render).
            </p>

            {browserSaved && (
              <div className="mt-4 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-emerald-900">
                    Sessão guardada: {browserSaved.userName}
                  </span>
                  <span className="font-mono tabular-nums text-emerald-700">
                    {new Date(browserSaved.savedAt).toLocaleTimeString('pt-BR')}
                  </span>
                </div>
                {!isConnected && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleReconnectBrowserSession}
                    className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Reconectar com sessão deste navegador
                  </button>
                )}
              </div>
            )}

            <div className="mt-4 space-y-3">
              <button
                type="button"
                disabled={!bot.hasSavedSession}
                onClick={handleExportSession}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                Exportar sessão (WHATSAPP_SESSION_B64)
              </button>

              {backupB64 && (
                <div className="space-y-2">
                  <textarea
                    readOnly
                    rows={3}
                    value={backupB64}
                    className="w-full p-2.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={handleCopyBackup}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-lg hover:bg-emerald-100 whitespace-nowrap"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copiado!' : 'Copiar variável Base64'}
                  </button>
                </div>
              )}
            </div>

            <div className="mt-6 pt-4 border-t border-slate-200 space-y-2">
              <label className="block text-xs font-medium text-slate-700" htmlFor="restore-b64">
                Restaurar sessão manualmente
              </label>
              <div className="flex gap-2">
                <input
                  id="restore-b64"
                  type="text"
                  value={restoreInput}
                  onChange={(e) => setRestoreInput(e.target.value)}
                  placeholder="Cole o código Base64 aqui"
                  className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
                />
                <button
                  type="button"
                  disabled={!restoreInput.trim() || busy}
                  onClick={handleRestoreSession}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-800 rounded-lg whitespace-nowrap shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Restaurar
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Live Request Queue (Max 15) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Fila de Pedidos em Tempo Real
            </h3>
            <p className="text-xs text-slate-500">
              Ordem automática de entrada (⏳ fazendo → ✅ entregue). Limite máximo de {bot.maxQueueSize} pedidos.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-700 font-semibold">
            {bot.queue.length} / {bot.maxQueueSize}
          </span>
        </div>

        {bot.queue.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">
            {config.privateModeEnabled
              ? 'Fila livre no momento. Pedidos enviados nos grupos ou no privado aparecem aqui na hora.'
              : 'Fila livre no momento. Assim que alguém enviar um comando no grupo, aparece aqui na hora.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {bot.queue.map((item) => (
              <div
                key={item.id}
                className="px-6 py-3 flex items-center justify-between gap-4 text-sm"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono tabular-nums text-xs font-semibold text-slate-500 shrink-0">
                    #{item.position}
                  </span>
                  <span className="font-medium text-slate-900 truncate">
                    {item.requesterName}
                  </span>
                  <span className="text-xs text-slate-500 truncate">
                    · {item.groupName} · <code className="font-mono">{item.command}</code>
                  </span>
                </div>
                <span
                  className={`text-xs font-medium shrink-0 ${
                    item.status === 'processing' ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {item.status === 'processing' ? 'Fazendo agora' : 'Na fila'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Live Activity Feed */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Atividade em Tempo Real</h3>
            <p className="text-xs text-slate-500">
              Comandos de grupo, downloads e limpezas automáticas
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {logs.length} evento(s)
          </span>
        </div>

        {logs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Nenhum evento registrado ainda.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 max-h-72 overflow-y-auto">
            {logs.slice(0, 25).map((log) => (
              <div key={log.id} className="px-6 py-2.5 flex items-center justify-between gap-4 text-sm">
                <div className="min-w-0 flex items-center gap-3">
                  <span
                    className={`text-xs font-mono uppercase shrink-0 ${
                      log.level === 'error'
                        ? 'text-red-700'
                        : log.level === 'warn'
                          ? 'text-amber-700'
                          : log.level === 'success'
                            ? 'text-emerald-700'
                            : 'text-slate-500'
                    }`}
                  >
                    {log.level === 'error'
                      ? 'ERRO'
                      : log.level === 'warn'
                        ? 'AVISO'
                        : log.level === 'success'
                          ? 'OK'
                          : 'INFO'}
                  </span>
                  <span className="text-slate-800 truncate">{log.message}</span>
                  {log.groupName && (
                    <span className="text-xs text-slate-500 shrink-0">· {log.groupName}</span>
                  )}
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                  {new Date(log.timestamp).toLocaleTimeString('pt-BR')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
