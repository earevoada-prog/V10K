import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Link2,
  Lock,
  MessageSquareOff,
  RefreshCw,
  Save,
  Trash2,
  Unlink,
} from 'lucide-react';
import {
  clearTargetGroup,
  deleteGroup,
  syncGroupByLink,
  updateBotConfig,
  updateGroup,
} from '../api';
import type { DashboardState } from '../types';

interface GroupsWelcomeTabProps {
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

export function GroupsWelcomeTab({ data, onStateUpdate }: GroupsWelcomeTabProps) {
  const { config, bot } = data;
  const [inviteLink, setInviteLink] = useState(config.targetGroupInviteLink || '');
  const [welcomeEnabled, setWelcomeEnabled] = useState(config.welcomeEnabled);
  const [welcomeText, setWelcomeText] = useState(config.welcomeMessage);
  const [clearPrivate, setClearPrivate] = useState(config.clearPrivateChatsOnMessage ?? false);
  const [saving, setSaving] = useState(false);
  const [savingPrivate, setSavingPrivate] = useState(false);
  const [syncingLink, setSyncingLink] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setClearPrivate(config.clearPrivateChatsOnMessage ?? false);
  }, [config.clearPrivateChatsOnMessage]);

  useEffect(() => {
    if (config.targetGroupInviteLink) {
      setInviteLink(config.targetGroupInviteLink);
    }
  }, [config.targetGroupInviteLink]);

  const isConnected = bot.connectionState === 'connected';
  const lockedGroup = config.targetGroupJid
    ? config.groups.find((g) => g.jid === config.targetGroupJid)
    : undefined;

  async function handleSyncByLink(e: FormEvent) {
    e.preventDefault();
    if (!inviteLink.trim()) return;
    setSyncingLink(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await syncGroupByLink(inviteLink);
      onStateUpdate(next);
      setFeedback(
        `Grupo "${next.config.targetGroupName}" sincronizado! O bot responderá comandos somente neste grupo.`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSyncingLink(false);
    }
  }

  async function handleUnlinkTarget() {
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await clearTargetGroup();
      onStateUpdate(next);
      setInviteLink('');
      setFeedback('Grupo desvinculado. Cole outro link acima quando quiser travar em um novo grupo.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleTogglePrivateClear() {
    setSavingPrivate(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const nextValue = !clearPrivate;
      const next = await updateBotConfig({ clearPrivateChatsOnMessage: nextValue });
      setClearPrivate(next.config.clearPrivateChatsOnMessage);
      onStateUpdate(next);
      setFeedback(
        nextValue
          ? 'Limpeza automática de conversas no privado ativada (roda em segundo plano sem atrasar o grupo).'
          : 'Limpeza automática de conversas no privado desativada.'
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSavingPrivate(false);
    }
  }

  async function handleToggleGroup(jid: string, field: 'enabled' | 'welcomeEnabled', val: boolean) {
    try {
      onStateUpdate(await updateGroup(jid, { [field]: val }));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleDeleteGroup(jid: string) {
    try {
      onStateUpdate(await deleteGroup(jid));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleSaveWelcome() {
    setSaving(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await updateBotConfig({
        welcomeEnabled,
        welcomeMessage: welcomeText,
      });
      onStateUpdate(next);
      setFeedback('Mensagem de boas-vindas salva.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function insertPlaceholder(tag: string) {
    setWelcomeText((prev) => `${prev}${prev.endsWith(' ') || prev.endsWith('\n') ? '' : ' '}${tag}`);
  }

  const previewWelcome = welcomeText
    .replace(/\{nome\}/gi, '@Gabriel @Marina @Lucas')
    .replace(
      /\{grupo\}/gi,
      config.targetGroupName || lockedGroup?.name || config.groups[0]?.name || 'Grupo dos Amigos'
    )
    .replace(
      /\{comandos\}/gi,
      `${config.prefix}${config.commands.audioSticker[0]} · ${config.prefix}${config.commands.sticker[0]} · ${config.prefix}${config.commands.menu[0]}`
    );

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {errorMsg}
        </div>
      )}

      {feedback && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {feedback}
        </div>
      )}

      {/* Exclusive Group Link Sync Card */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-slate-200 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
            <Link2 className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Sincronizar Grupo Exclusivo por Link
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Cole o link de convite do grupo do WhatsApp e clique em sincronizar. O bot entra automaticamente (se ainda não estiver) e passa a aceitar comandos e enviar boas-vindas <strong>somente nesse grupo</strong>.
            </p>
          </div>
        </div>

        <div className="p-6 space-y-5">
          <form onSubmit={handleSyncByLink} className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              value={inviteLink}
              onChange={(e) => setInviteLink(e.target.value)}
              placeholder="https://chat.whatsapp.com/SeuLinkDoGrupoAqui"
              className="flex-1 min-w-0 px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            />
            <button
              type="submit"
              disabled={!isConnected || syncingLink || !inviteLink.trim()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${syncingLink ? 'animate-spin' : ''}`} />
              {syncingLink ? 'Sincronizando...' : 'Sincronizar grupo'}
            </button>
          </form>

          {!isConnected && (
            <p className="text-xs text-amber-700">
              Conecte seu WhatsApp na aba <strong>Conexão e Fila</strong> para sincronizar o link do grupo.
            </p>
          )}

          {config.targetGroupJid ? (
            <div className="p-4 rounded-xl bg-emerald-50/60 border border-emerald-200 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900 truncate">
                      {config.targetGroupName || lockedGroup?.name || 'Grupo Sincronizado'}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-800">
                      <Lock className="w-3 h-3" />
                      Exclusivo neste grupo
                    </span>
                  </div>
                  <p className="text-xs font-mono text-slate-500 mt-0.5 truncate">
                    {config.targetGroupJid}
                    {lockedGroup ? ` · ${lockedGroup.totalStickers} figurinha(s)` : ''}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {lockedGroup && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        handleToggleGroup(lockedGroup.jid, 'enabled', !lockedGroup.enabled)
                      }
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap ${
                        lockedGroup.enabled
                          ? 'bg-white border-emerald-300 text-emerald-800'
                          : 'bg-slate-100 border-slate-300 text-slate-600'
                      }`}
                    >
                      {lockedGroup.enabled ? 'Bot Ativo' : 'Bot Pausado'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleToggleGroup(
                          lockedGroup.jid,
                          'welcomeEnabled',
                          !lockedGroup.welcomeEnabled
                        )
                      }
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap ${
                        lockedGroup.welcomeEnabled
                          ? 'bg-white border-emerald-300 text-emerald-800'
                          : 'bg-slate-100 border-slate-300 text-slate-600'
                      }`}
                    >
                      {lockedGroup.welcomeEnabled ? 'Boas-vindas: Ligado' : 'Boas-vindas: Desligado'}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={handleUnlinkTarget}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white hover:bg-red-50 border border-slate-300 hover:border-red-300 text-red-700 rounded-lg whitespace-nowrap"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  Desvincular
                </button>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              Nenhum grupo travado no momento. Cole o link do grupo acima e clique em{' '}
              <strong>Sincronizar grupo</strong> para o bot operar somente nele.
            </div>
          )}

          {!config.targetGroupJid && config.groups.length > 0 && (
            <div className="pt-2 space-y-2">
              <p className="text-xs font-medium text-slate-500">Histórico de grupos anteriores</p>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                {config.groups.map((grp) => (
                  <div
                    key={grp.jid}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs bg-white"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-slate-900">{grp.name}</span>
                      <span className="ml-2 font-mono text-slate-400">{grp.jid}</span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remover ${grp.name}`}
                      onClick={() => handleDeleteGroup(grp.jid)}
                      className="p-1 text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Optional Private DM Auto-Clear Toggle */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div
            className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
              clearPrivate
                ? 'bg-emerald-600 border-emerald-700 text-white'
                : 'bg-slate-100 border-slate-200 text-slate-600'
            }`}
          >
            <MessageSquareOff className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-slate-900">
                Apagar conversas recebidas no privado (Opcional)
              </h3>
              <span
                className={`text-xs font-semibold ${
                  clearPrivate ? 'text-emerald-700' : 'text-slate-500'
                }`}
              >
                · {clearPrivate ? 'Ativado' : 'Desativado'}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-1 max-w-2xl">
              O bot nunca responde mensagens no privado. Quando ativado, qualquer conversa de quem chamar no privado é apagada automaticamente em segundo plano sem deixar as figurinhas do grupo lentas.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={savingPrivate}
          onClick={handleTogglePrivateClear}
          className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            clearPrivate
              ? 'bg-slate-900 hover:bg-slate-800 text-white'
              : 'bg-emerald-600 hover:bg-emerald-700 text-white'
          }`}
        >
          {savingPrivate
            ? 'Salvando...'
            : clearPrivate
              ? 'Desativar limpeza de PV'
              : 'Ativar limpeza de PV'}
        </button>
      </section>

      {/* Welcome Message Editor + Live Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Mensagem de Boas-Vindas no Grupo
            </h3>
            <p className="text-xs text-slate-500">
              Quando novas pessoas entrarem no grupo sincronizado, o bot marca todas em uma única mensagem.
            </p>
          </div>

          <div className="pt-1">
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={welcomeEnabled}
                onChange={(e) => setWelcomeEnabled(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
              />
              Ativar boas-vindas ao entrar no grupo
            </label>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-slate-700" htmlFor="welcome-msg">
                Texto da mensagem
              </label>
              <div className="flex items-center gap-1.5">
                {['{nome}', '{grupo}', '{comandos}'].map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => insertPlaceholder(tag)}
                    className="px-2 py-0.5 text-xs font-mono bg-slate-100 hover:bg-slate-200 text-slate-700 rounded whitespace-nowrap"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              id="welcome-msg"
              rows={6}
              value={welcomeText}
              onChange={(e) => setWelcomeText(e.target.value)}
              className="w-full p-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
            />
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={handleSaveWelcome}
            className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Salvar boas-vindas'}
          </button>
        </div>

        <div className="lg:col-span-5 bg-[#EFEAE2] border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <p className="text-xs font-medium text-slate-600 mb-3">
              Prévia no grupo do WhatsApp
            </p>
            <div className="bg-white rounded-xl rounded-tl-none p-4 shadow-sm border border-black/5 max-w-md">
              <p className="text-xs font-semibold text-emerald-700 mb-1">
                {config.botName}
              </p>
              <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                {previewWelcome}
              </p>
              <p className="text-[11px] text-slate-400 text-right mt-2 font-mono">
                18:42
              </p>
            </div>
          </div>
          <p className="text-xs text-slate-500 mt-4">
            Menções com <code className="bg-white/80 px-1 rounded">{'{nome}'}</code> agrupam automaticamente todos os novos membros aceitos juntos em uma única frase.
          </p>
        </div>
      </div>
    </div>
  );
}
