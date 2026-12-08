import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Check, Copy, Cpu, Map, Save, ShieldCheck } from 'lucide-react';
import { updateBotConfig } from '../api';
import type { DashboardState } from '../types';

interface RenderOptTabProps {
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

const GLOBAL_PRESETS = [
  {
    id: 'conservative',
    label: 'Conservador (Número novo)',
    perMin: 8,
    perHour: 90,
    delayMs: 2000,
    clearsPerMin: 4,
  },
  {
    id: 'balanced',
    label: 'Equilibrado (Recomendado)',
    perMin: 12,
    perHour: 180,
    delayMs: 1200,
    clearsPerMin: 6,
  },
  {
    id: 'high',
    label: 'Alto fluxo (Número antigo)',
    perMin: 25,
    perHour: 350,
    delayMs: 700,
    clearsPerMin: 10,
  },
] as const;

export function RenderOptTab({ data, onStateUpdate }: RenderOptTabProps) {
  const { config, metrics, bot } = data;
  const [maxDurationSec, setMaxDurationSec] = useState(config.optimization.maxDurationSec);
  const [targetMaxKb, setTargetMaxKb] = useState(config.optimization.targetMaxKb);
  const [fps, setFps] = useState(config.optimization.fps);
  const [audioBitrateKbps, setAudioBitrateKbps] = useState(config.optimization.audioBitrateKbps);
  const [maxConcurrentJobs, setMaxConcurrentJobs] = useState(config.optimization.maxConcurrentJobs);
  const [maxQueueSize, setMaxQueueSize] = useState(config.optimization.maxQueueSize ?? 15);
  const [cooldownSec, setCooldownSec] = useState(config.optimization.cooldownSec ?? 4);
  const [maxDownloadMb, setMaxDownloadMb] = useState(config.optimization.maxDownloadMb ?? 50);

  const [globalLimitEnabled, setGlobalLimitEnabled] = useState(
    config.optimization.globalLimitEnabled ?? true
  );
  const [globalMaxPerMin, setGlobalMaxPerMin] = useState(
    config.optimization.globalMaxStickersPerMinute ?? 12
  );
  const [globalMaxPerHour, setGlobalMaxPerHour] = useState(
    config.optimization.globalMaxStickersPerHour ?? 180
  );
  const [globalMinDelayMs, setGlobalMinDelayMs] = useState(
    config.optimization.globalMinSendDelayMs ?? 1200
  );
  const [globalMaxClearsPerMin, setGlobalMaxClearsPerMin] = useState(
    config.optimization.globalMaxClearsPerMinute ?? 6
  );

  const [savingGlobal, setSavingGlobal] = useState(false);
  const [globalFeedback, setGlobalFeedback] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [copiedHealth, setCopiedHealth] = useState(false);

  useEffect(() => {
    setGlobalLimitEnabled(config.optimization.globalLimitEnabled ?? true);
  }, [config.optimization.globalLimitEnabled]);

  const healthUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/health` : '/health';
  const ramPercent = Math.min(100, Math.round((metrics.rssMb / 512) * 100));

  const liveGlobal = bot.globalProtection ?? {
    enabled: globalLimitEnabled,
    sentLastMinute: 0,
    maxPerMinute: globalMaxPerMin,
    sentLastHour: 0,
    maxPerHour: globalMaxPerHour,
    clearsLastMinute: 0,
    maxClearsPerMinute: globalMaxClearsPerMin,
    minSendDelayMs: globalMinDelayMs,
    cooldownActiveUntil: null,
    blockedRequests: 0,
  };

  const cooldownRemainingSec = liveGlobal.cooldownActiveUntil
    ? Math.max(0, Math.ceil((new Date(liveGlobal.cooldownActiveUntil).getTime() - Date.now()) / 1000))
    : 0;

  const architectureMap = [
    {
      node: '1. Entrada & Filtro',
      file: 'whatsappBot.ts',
      desc: 'Lê grupo direto do cache (0ms), apaga PV de não-ADM e reage ⏳.',
      metric: `${config.stats.deletedPrivateMsgs} PVs limpos`,
    },
    {
      node: '2. Fila FIFO + Watchdog',
      file: 'whatsappBot.ts',
      desc: `Ordena até ${config.optimization.maxQueueSize} pedidos com trava abortável de 120s anti-travamento.`,
      metric: `${bot.queue.length}/${bot.maxQueueSize} na fila`,
    },
    {
      node: '3. Download IG / TikTok / X',
      file: 'socialDownloader.ts',
      desc: `Timeout 10s/28s em paralelo, limite ${config.optimization.maxDownloadMb} MB e bloqueio SSRF.`,
      metric: config.stats.avgDownloadMs > 0 ? `${config.stats.avgDownloadMs} ms médio` : 'Aguardando',
    },
    {
      node: '4. Motor FFmpeg WebP+Opus',
      file: 'stickerEngine.ts',
      desc: 'Quadrado 512×512 CFR até 10s + Opus aresample sincronizado para não travar áudio.',
      metric: config.stats.avgEncodeMs > 0 ? `${config.stats.avgEncodeMs} ms médio` : 'Aguardando',
    },
    {
      node: '5. Entrega no Grupo',
      file: 'whatsappBot.ts',
      desc: 'Envia StickerMessage, atualiza reação para ✅ e limpa /tmp.',
      metric: config.stats.avgSendMs > 0 ? `${config.stats.avgSendMs} ms médio` : 'Aguardando',
    },
  ];

  async function handleToggleGlobalLimit() {
    setSavingGlobal(true);
    setGlobalFeedback(null);
    setGlobalError(null);
    try {
      const nextEnabled = !globalLimitEnabled;
      const next = await updateBotConfig({
        optimization: {
          ...config.optimization,
          globalLimitEnabled: nextEnabled,
          globalMaxStickersPerMinute: globalMaxPerMin,
          globalMaxStickersPerHour: globalMaxPerHour,
          globalMinSendDelayMs: globalMinDelayMs,
          globalMaxClearsPerMinute: globalMaxClearsPerMin,
        },
      });
      setGlobalLimitEnabled(next.config.optimization.globalLimitEnabled);
      onStateUpdate(next);
      setGlobalFeedback(
        nextEnabled
          ? 'Limite global anti-ban ativado para proteger o número contra bloqueios.'
          : 'Limite global anti-ban desativado.'
      );
    } catch (err) {
      setGlobalError((err as Error).message);
    } finally {
      setSavingGlobal(false);
    }
  }

  async function handleSaveGlobalLimits(e: FormEvent) {
    e.preventDefault();
    setSavingGlobal(true);
    setGlobalFeedback(null);
    setGlobalError(null);
    try {
      const next = await updateBotConfig({
        optimization: {
          ...config.optimization,
          globalLimitEnabled,
          globalMaxStickersPerMinute: globalMaxPerMin,
          globalMaxStickersPerHour: globalMaxPerHour,
          globalMinSendDelayMs: globalMinDelayMs,
          globalMaxClearsPerMinute: globalMaxClearsPerMin,
        },
      });
      setGlobalMaxPerMin(next.config.optimization.globalMaxStickersPerMinute);
      setGlobalMaxPerHour(next.config.optimization.globalMaxStickersPerHour);
      setGlobalMinDelayMs(next.config.optimization.globalMinSendDelayMs);
      setGlobalMaxClearsPerMin(next.config.optimization.globalMaxClearsPerMinute);
      onStateUpdate(next);
      setGlobalFeedback('Limites globais anti-ban aplicados em tempo real.');
    } catch (err) {
      setGlobalError((err as Error).message);
    } finally {
      setSavingGlobal(false);
    }
  }

  function handleApplyPreset(preset: (typeof GLOBAL_PRESETS)[number]) {
    setGlobalLimitEnabled(true);
    setGlobalMaxPerMin(preset.perMin);
    setGlobalMaxPerHour(preset.perHour);
    setGlobalMinDelayMs(preset.delayMs);
    setGlobalMaxClearsPerMin(preset.clearsPerMin);
    setGlobalFeedback(null);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    try {
      const next = await updateBotConfig({
        optimization: {
          maxDurationSec,
          targetMaxKb,
          fps,
          audioBitrateKbps,
          maxConcurrentJobs,
          maxQueueSize,
          cooldownSec,
          maxDownloadMb,
          renderKeepAliveEnabled: true,
          globalLimitEnabled,
          globalMaxStickersPerMinute: globalMaxPerMin,
          globalMaxStickersPerHour: globalMaxPerHour,
          globalMinSendDelayMs: globalMinDelayMs,
          globalMaxClearsPerMinute: globalMaxClearsPerMin,
        },
      });
      onStateUpdate(next);
      setSavedMsg('Proteções e parâmetros de otimização salvos.');
    } finally {
      setSaving(false);
    }
  }

  function handleCopyHealth() {
    navigator.clipboard.writeText(healthUrl);
    setCopiedHealth(true);
    setTimeout(() => setCopiedHealth(false), 1800);
  }

  return (
    <div className="space-y-6">
      {/* Architecture & Bottleneck Map */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <Map className="w-5 h-5 text-emerald-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Mapa do Sistema e Gargalos por Etapa
              </h2>
              <p className="text-xs text-slate-500">
                Cada módulo isolado com tempo médio medido e watchdog de 120s com cancelamento real para nunca travar a fila
              </p>
            </div>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-700">
            Total médio: {config.stats.avgProcessMs > 0 ? `${config.stats.avgProcessMs} ms` : '—'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          {architectureMap.map((item, idx) => (
            <div key={item.node} className="relative p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-1">
                  <p className="text-xs font-semibold text-slate-900">{item.node}</p>
                  {idx < architectureMap.length - 1 && (
                    <ArrowRight className="hidden md:block w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                </div>
                <p className="text-[11px] font-mono text-slate-400 mt-0.5">{item.file}</p>
                <p className="mt-2 text-xs text-slate-600 leading-relaxed">{item.desc}</p>
              </div>
              <p className="mt-3 pt-2 border-t border-slate-200 text-xs font-mono tabular-nums font-semibold text-emerald-700">
                {item.metric}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Global Anti-Ban Rate Limit & Account Protection */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div
          className={`p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 ${
            globalLimitEnabled ? 'bg-emerald-50/40' : 'bg-white'
          }`}
        >
          <div className="flex items-start gap-3.5">
            <div
              className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                globalLimitEnabled
                  ? 'bg-emerald-600 border-emerald-700 text-white'
                  : 'bg-slate-100 border-slate-200 text-slate-600'
              }`}
            >
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900">
                  Limite Global Anti-Ban do WhatsApp
                </h2>
                <span
                  className={`text-xs font-semibold ${
                    globalLimitEnabled ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  · {globalLimitEnabled ? 'Ativado' : 'Desativado'}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 max-w-2xl">
                Controla o volume total de figurinhas enviadas, espaça envios em rajada (inclusive na comunidade) e limita o apagamento automático de conversas no privado para evitar bloqueio ou queda do número.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={savingGlobal}
            onClick={handleToggleGlobalLimit}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              globalLimitEnabled
                ? 'bg-slate-900 hover:bg-slate-800 text-white'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {globalLimitEnabled ? 'Desativar limite global' : 'Ativar limite global'}
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Live sliding-window usage strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pb-5 border-b border-slate-200">
            <div>
              <p className="text-xs text-slate-500">Envios no último minuto</p>
              <p className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-900">
                {liveGlobal.sentLastMinute}{' '}
                <span className="text-xs font-normal text-slate-500">/ {liveGlobal.maxPerMinute} min</span>
              </p>
            </div>

            <div>
              <p className="text-xs text-slate-500">Envios na última hora</p>
              <p className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-900">
                {liveGlobal.sentLastHour}{' '}
                <span className="text-xs font-normal text-slate-500">/ {liveGlobal.maxPerHour} h</span>
              </p>
            </div>

            <div>
              <p className="text-xs text-slate-500">Limpezas de PV / minuto</p>
              <p className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-900">
                {liveGlobal.clearsLastMinute}{' '}
                <span className="text-xs font-normal text-slate-500">/ {liveGlobal.maxClearsPerMinute} min</span>
              </p>
            </div>

            <div>
              <p className="text-xs text-slate-500">Pedidos barrados por segurança</p>
              <p className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-900">
                {liveGlobal.blockedRequests}
                {cooldownRemainingSec > 0 && (
                  <span className="ml-2 text-xs font-semibold text-amber-700">
                    · Pausa {cooldownRemainingSec}s
                  </span>
                )}
              </p>
            </div>
          </div>

          {cooldownRemainingSec > 0 && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
              Pausa preventiva ativa: o WhatsApp sinalizou limite temporário e os envios serão retomados em {cooldownRemainingSec}s.
            </div>
          )}

          {/* Presets */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-medium text-slate-700">Perfis prontos de segurança:</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {GLOBAL_PRESETS.map((preset) => {
                const isSelected =
                  globalMaxPerMin === preset.perMin &&
                  globalMaxPerHour === preset.perHour &&
                  globalMinDelayMs === preset.delayMs &&
                  globalMaxClearsPerMin === preset.clearsPerMin;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'bg-slate-900 border-slate-900 text-white'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Numeric settings */}
          <form onSubmit={handleSaveGlobalLimits} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="gl-per-min">
                  Máx. envios / minuto (1–60)
                </label>
                <input
                  id="gl-per-min"
                  type="number"
                  min={1}
                  max={60}
                  value={globalMaxPerMin}
                  onChange={(e) => setGlobalMaxPerMin(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="gl-per-hour">
                  Máx. envios / hora (10–1000)
                </label>
                <input
                  id="gl-per-hour"
                  type="number"
                  min={10}
                  max={1000}
                  value={globalMaxPerHour}
                  onChange={(e) => setGlobalMaxPerHour(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="gl-delay">
                  Pausa mínima entre envios (ms)
                </label>
                <input
                  id="gl-delay"
                  type="number"
                  min={0}
                  max={10000}
                  step={100}
                  value={globalMinDelayMs}
                  onChange={(e) => setGlobalMinDelayMs(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="gl-clears">
                  Máx. apagar PV / minuto (1–30)
                </label>
                <input
                  id="gl-clears"
                  type="number"
                  min={1}
                  max={30}
                  value={globalMaxClearsPerMin}
                  onChange={(e) => setGlobalMaxClearsPerMin(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            {globalError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {globalError}
              </div>
            )}

            {globalFeedback && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                {globalFeedback}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500">
                Intervalo atual entre figurinhas: {(globalMinDelayMs / 1000).toFixed(1)}s (+ variação automática anti-robô) · Limite de apagar conversa protege contra erro 429.
              </p>
              <button
                type="submit"
                disabled={savingGlobal}
                className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                {savingGlobal ? 'Salvando...' : 'Salvar limite global'}
              </button>
            </div>
          </form>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Optimization Form */}
        <form
          onSubmit={handleSave}
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div className="pb-4 border-b border-slate-200">
            <h3 className="text-lg font-semibold text-slate-900">
              Ajustes de Proteção e Velocidade (Render Free Tier)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Otimizado para respostas rápidas (~5s) dentro dos 512 MB gratuitos do Render
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="opt-dur">
                Duração máxima do vídeo (máx 10s WhatsApp)
              </label>
              <input
                id="opt-dur"
                type="number"
                min={2}
                max={10}
                value={maxDurationSec}
                onChange={(e) => setMaxDurationSec(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="opt-kb">
                Limite de tamanho WebP (KB)
              </label>
              <input
                id="opt-kb"
                type="number"
                min={150}
                max={495}
                value={targetMaxKb}
                onChange={(e) => setTargetMaxKb(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="opt-fps">
                Taxa de quadros inicial (FPS)
              </label>
              <input
                id="opt-fps"
                type="number"
                min={6}
                max={20}
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="opt-aud">
                Bitrate do áudio Opus (kbps)
              </label>
              <input
                id="opt-aud"
                type="number"
                min={16}
                max={64}
                value={audioBitrateKbps}
                onChange={(e) => setAudioBitrateKbps(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="opt-cooldown">
                Proteção anti-flood por usuário (segundos)
              </label>
              <input
                id="opt-cooldown"
                type="number"
                min={0}
                max={30}
                value={cooldownSec}
                onChange={(e) => setCooldownSec(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="opt-mb">
                Limite de download de vídeo (MB)
              </label>
              <input
                id="opt-mb"
                type="number"
                min={5}
                max={100}
                value={maxDownloadMb}
                onChange={(e) => setMaxDownloadMb(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="opt-queue">
                Limite máximo da fila (máx 25)
              </label>
              <input
                id="opt-queue"
                type="number"
                min={1}
                max={25}
                value={maxQueueSize}
                onChange={(e) => setMaxQueueSize(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="opt-jobs">
                Ordem de execução
              </label>
              <select
                id="opt-jobs"
                value={maxConcurrentJobs}
                onChange={(e) => setMaxConcurrentJobs(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value={1}>1 por vez (1º → 2º → 3º mais rápido e leve)</option>
                <option value={2}>2 simultâneos (Paralelo)</option>
                <option value={3}>3 simultâneos (Alta vazão)</option>
              </select>
            </div>
          </div>

          {savedMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
              {savedMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Aplicar proteções e otimizações'}
          </button>
        </form>

        {/* Render 24/7 Checklist & Memory Meter */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-5">
          <div>
            <div className="flex items-center gap-2.5 mb-4">
              <Cpu className="w-5 h-5 text-slate-700" />
              <h3 className="text-base font-semibold text-slate-900">
                Monitor 24/7 no Render Grátis
              </h3>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex justify-between text-xs">
                <span className="text-slate-600">Uso atual de RAM</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {metrics.rssMb} / 512 MB ({ramPercent}%)
                </span>
              </div>
              <div className="h-2 w-full bg-slate-200 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    ramPercent > 80 ? 'bg-red-600' : ramPercent > 60 ? 'bg-amber-500' : 'bg-emerald-600'
                  }`}
                  style={{ width: `${ramPercent}%` }}
                />
              </div>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                Fila: {metrics.activeJobs} ativo(s) · {metrics.queuedJobs} aguardando · Uptime {metrics.uptimeSec}s
              </p>
            </div>

            <div className="mt-5 space-y-3 text-xs text-slate-600 leading-relaxed">
              <p className="font-semibold text-slate-900 text-sm">
                Como deixar online 24h no Render Free:
              </p>
              <p>
                1. Suba o repositório no Render usando <code className="bg-slate-100 px-1 rounded">render.yaml</code> + <code className="bg-slate-100 px-1 rounded">Dockerfile</code> (já vem com FFmpeg + yt-dlp + limite de 384MB Node).
              </p>
              <p>
                2. Exporte sua sessão na aba <strong>Conexão e Fila</strong> e cole na variável <code className="bg-slate-100 px-1 rounded">WHATSAPP_SESSION_B64</code> no Render.
              </p>
              <p>
                3. Cadastre um ping gratuito (UptimeRobot ou cron-job.org) a cada 5 minutos na rota abaixo:
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-2 border-t border-slate-200">
            <input
              type="text"
              readOnly
              value={healthUrl}
              className="flex-1 min-w-0 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
            />
            <button
              type="button"
              onClick={handleCopyHealth}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-900 hover:bg-slate-800 text-white rounded-lg whitespace-nowrap shrink-0"
            >
              {copiedHealth ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedHealth ? 'Copiado' : 'Copiar /health'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
