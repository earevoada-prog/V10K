import { useState, type FormEvent } from 'react';
import {
  Check,
  Copy,
  History,
  KeyRound,
  Link2,
  Lock,
  MessageSquareLock,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  addGroup,
  addPrivateUser,
  clearStickerHistory,
  createPrivateCode,
  deleteGroup,
  deletePrivateCode,
  deletePrivateUser,
  selectChannelTarget,
  syncWhatsAppGroups,
  testChannelSend,
  updateBotConfig,
  updateGroup,
  updatePrivateCode,
  updatePrivateUser,
} from '../api';
import type { DashboardState } from '../types';

interface GroupsWelcomeTabProps {
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

export function GroupsWelcomeTab({ data, onStateUpdate }: GroupsWelcomeTabProps) {
  const { config, bot } = data;
  const [newJid, setNewJid] = useState('');
  const [newName, setNewName] = useState('');
  const [welcomeEnabled, setWelcomeEnabled] = useState(config.welcomeEnabled);
  const [autoRegister, setAutoRegister] = useState(config.autoRegisterGroups);
  const [adminNumbersText, setAdminNumbersText] = useState((config.adminNumbers || []).join(', '));
  const [welcomeText, setWelcomeText] = useState(config.welcomeMessage);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [privateBusy, setPrivateBusy] = useState(false);
  const [codeMaxUsers, setCodeMaxUsers] = useState('50');
  const [customCodeInput, setCustomCodeInput] = useState('');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [manualPhoneInput, setManualPhoneInput] = useState('');
  const [manualNameInput, setManualNameInput] = useState('');
  const [communityBusy, setCommunityBusy] = useState(false);
  const [communityLinkInput, setCommunityLinkInput] = useState('');
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyTargetJid, setHistoryTargetJid] = useState(config.communityHistoryTargetJid || '');
  const [historyCount, setHistoryCount] = useState(String(config.communityHistoryCount ?? 10));
  const [historyIntro, setHistoryIntro] = useState(
    config.communityHistoryIntroMessage ??
      'Olá {nome}! Bem-vindo(a) à comunidade *{comunidade}*. Aqui estão as {qtd} figurinhas mais recentes do nosso histórico:'
  );

  async function handleToggleCommunityForward() {
    setCommunityBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const nextState = !config.communityForwardEnabled;
      const next = await updateBotConfig({ communityForwardEnabled: nextState });
      onStateUpdate(next);
      setFeedback(
        nextState
          ? config.communityTargetJid
            ? `Envio automático no canal ativado para "${config.communityTargetName || config.communityTargetJid}".`
            : 'Envio no canal ativado! Agora cole o link do seu canal ou selecione um canal salvo abaixo.'
          : 'Envio automático no canal desativado.'
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCommunityBusy(false);
    }
  }

  async function handleSelectCommunityJid(jid: string) {
    setCommunityBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const next = await selectChannelTarget(jid);
      onStateUpdate(next);
      setFeedback(
        next.config.communityTargetJid
          ? `Canal de destino definido: "${next.config.communityTargetName || next.config.communityTargetJid}".`
          : 'Destino do canal removido.'
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCommunityBusy(false);
    }
  }

  async function handleApplyCommunityLink(e: FormEvent) {
    e.preventDefault();
    if (!communityLinkInput.trim()) return;
    setCommunityBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const next = await selectChannelTarget(communityLinkInput.trim());
      onStateUpdate(next);
      setCommunityLinkInput('');
      setFeedback(
        `Canal conectado com sucesso: "${next.config.communityTargetName || next.config.communityTargetJid}".`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCommunityBusy(false);
    }
  }

  async function handleTestChannelSend() {
    setCommunityBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const next = await testChannelSend();
      onStateUpdate(next);
      setFeedback(
        `Figurinha de teste enviada com sucesso para "${next.config.communityTargetName || next.config.communityTargetJid}".`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCommunityBusy(false);
    }
  }

  async function handleToggleCommunityHistory() {
    setHistoryBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const nextState = !config.communityHistoryEnabled;
      const next = await updateBotConfig({ communityHistoryEnabled: nextState });
      onStateUpdate(next);
      setFeedback(
        nextState
          ? 'Envio automático de histórico para novos membros da comunidade ativado!'
          : 'Envio automático de histórico para novos membros desativado.'
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setHistoryBusy(false);
    }
  }

  async function handleSaveHistorySettings(e: FormEvent) {
    e.preventDefault();
    setHistoryBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const parsedCount = Math.min(50, Math.max(1, Number(historyCount) || 10));
      setHistoryCount(String(parsedCount));
      const next = await updateBotConfig({
        communityHistoryTargetJid: historyTargetJid,
        communityHistoryCount: parsedCount,
        communityHistoryIntroMessage: historyIntro,
      });
      onStateUpdate(next);
      setFeedback('Configurações do histórico automático salvas.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setHistoryBusy(false);
    }
  }

  async function handleClearHistoryArchive() {
    setHistoryBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const next = await clearStickerHistory();
      onStateUpdate(next);
      setFeedback('Arquivo de histórico de figurinhas limpo.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setHistoryBusy(false);
    }
  }

  async function handleTogglePrivateMode() {
    setPrivateBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const nextState = !config.privateModeEnabled;
      const next = await updateBotConfig({ privateModeEnabled: nextState });
      onStateUpdate(next);
      setFeedback(
        nextState
          ? 'Modo Privado ativado! Usuários cadastrados por código já podem pedir figurinhas no privado.'
          : 'Modo Privado desativado. O bot voltou a responder exclusivamente nos grupos.'
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setPrivateBusy(false);
    }
  }

  async function handleToggleAutoClear(checked: boolean) {
    setPrivateBusy(true);
    setErrorMsg(null);
    try {
      const next = await updateBotConfig({ privateAutoClearEnabled: checked });
      onStateUpdate(next);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setPrivateBusy(false);
    }
  }

  async function handleCreateCode(e: FormEvent) {
    e.preventDefault();
    setPrivateBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const limit = Math.max(1, Math.min(5000, Number(codeMaxUsers) || 50));
      const next = await createPrivateCode(limit, customCodeInput);
      onStateUpdate(next);
      setCustomCodeInput('');
      setFeedback(`Código gerado com limite de ${limit} pessoa(s).`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setPrivateBusy(false);
    }
  }

  async function handleToggleCodeActive(code: string, active: boolean) {
    setErrorMsg(null);
    try {
      onStateUpdate(await updatePrivateCode(code, { active }));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleDeleteCode(code: string) {
    setErrorMsg(null);
    try {
      onStateUpdate(await deletePrivateCode(code));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  function handleCopyCode(code: string) {
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 1600);
  }

  async function handleAddManualUser(e: FormEvent) {
    e.preventDefault();
    if (!manualPhoneInput.trim()) return;
    setPrivateBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const next = await addPrivateUser(manualPhoneInput, manualNameInput);
      onStateUpdate(next);
      setManualPhoneInput('');
      setManualNameInput('');
      setFeedback('Número cadastrado manualmente para atendimento no privado.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setPrivateBusy(false);
    }
  }

  async function handleToggleUserEnabled(id: string, enabled: boolean) {
    setErrorMsg(null);
    try {
      onStateUpdate(await updatePrivateUser(id, { enabled }));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleDeleteUser(id: string) {
    setErrorMsg(null);
    try {
      onStateUpdate(await deletePrivateUser(id));
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleSync() {
    setSyncing(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await syncWhatsAppGroups();
      onStateUpdate(next);
      setFeedback('Lista de grupos sincronizada com o WhatsApp.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSyncing(false);
    }
  }

  async function handleAddGroup(e: FormEvent) {
    e.preventDefault();
    if (!newJid.trim()) return;
    setFeedback(null);
    setErrorMsg(null);
    try {
      const next = await addGroup(newJid, newName);
      onStateUpdate(next);
      setNewJid('');
      setNewName('');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleToggleGroup(jid: string, field: 'enabled' | 'welcomeEnabled', val: boolean) {
    onStateUpdate(await updateGroup(jid, { [field]: val }));
  }

  async function handleDeleteGroup(jid: string) {
    onStateUpdate(await deleteGroup(jid));
  }

  async function handleSaveSettings() {
    setSaving(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const adminNumbers = adminNumbersText
        .split(',')
        .map((n) => n.replace(/\D/g, ''))
        .filter((n) => n.length >= 8);

      const next = await updateBotConfig({
        welcomeEnabled,
        autoRegisterGroups: autoRegister,
        deleteNonAdminPrivateMsgs: false,
        adminNumbers,
        welcomeMessage: welcomeText,
      });
      onStateUpdate(next);
      setFeedback('Configurações de grupos, privado e boas-vindas salvas.');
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
    .replace(/\{grupo\}/gi, config.groups[0]?.name || 'Grupo dos Amigos')
    .replace(
      /\{comandos\}/gi,
      `${config.prefix}${config.commands.audioSticker[0]} · ${config.prefix}${config.commands.sticker[0]} · ${config.prefix}${config.commands.menu[0]}`
    );

  const privateCodes = config.privateAccessCodes || [];
  const privateUsers = config.privateUsers || [];
  const savedChannels = [...(config.channels || [])].sort((a, b) => a.name.localeCompare(b.name));
  const sortedCommunityOptions = [...config.groups].sort((a, b) => {
    const score = (g: typeof a) =>
      g.isCommunityAnnounce ? 0 : g.isCommunity ? 1 : g.linkedParent ? 2 : 3;
    const diff = score(a) - score(b);
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });

  function formatGroupOptionLabel(g: (typeof config.groups)[number]): string {
    if (g.isCommunityAnnounce) return `Comunidade (Avisos) · ${g.name}`;
    if (g.isCommunity) return `Comunidade · ${g.name}`;
    if (g.linkedParent) return `Subgrupo de Comunidade · ${g.name}`;
    return `Grupo · ${g.name}`;
  }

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

      {/* Private Mode with Invite Codes & Auto-Clear */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div
          className={`p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 ${
            config.privateModeEnabled ? 'bg-emerald-50/50' : 'bg-white'
          }`}
        >
          <div className="flex items-start gap-3.5">
            <div
              className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                config.privateModeEnabled
                  ? 'bg-emerald-600 border-emerald-700 text-white'
                  : 'bg-slate-100 border-slate-200 text-slate-600'
              }`}
            >
              <MessageSquareLock className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900">
                  Atendimento no Privado por Código
                </h2>
                <span
                  className={`text-xs font-semibold ${
                    config.privateModeEnabled ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  · {config.privateModeEnabled ? 'Ativado' : 'Desativado'}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 max-w-2xl">
                Quando ativado, quem enviar um código válido no privado tem o número cadastrado automaticamente (até o limite escolhido), recebe aviso de fila quando houver mais pessoas e a conversa é apagada após a entrega.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={privateBusy}
            onClick={handleTogglePrivateMode}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              config.privateModeEnabled
                ? 'bg-slate-900 hover:bg-slate-800 text-white'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            {config.privateModeEnabled ? (
              <>
                <Lock className="w-3.5 h-3.5" />
                Desativar modo privado
              </>
            ) : (
              <>
                <UserCheck className="w-3.5 h-3.5" />
                Ativar modo privado
              </>
            )}
          </button>
        </div>

        <div className="p-6 space-y-6">
          {/* Auto-clear conversation toggle */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-200">
            <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                disabled={privateBusy}
                checked={config.privateAutoClearEnabled ?? true}
                onChange={(e) => handleToggleAutoClear(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
              />
              <span>
                <span className="font-medium block">
                  Apagar conversa automaticamente após entregar a figurinha no privado
                </span>
                <span className="text-xs text-slate-500 block mt-0.5">
                  Limpa o chat no WhatsApp/celular logo após cada resposta para não acumular mídia nem memória.
                </span>
              </span>
            </label>

            <div className="text-xs font-mono tabular-nums text-slate-600 shrink-0">
              {privateUsers.length} usuário(s) salvo(s) · {privateCodes.length} código(s)
            </div>
          </div>

          {/* Access Code Generator */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-emerald-700" />
                  Gerar Código de Convite com Limite de Pessoas
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Escolha quantas pessoas podem cadastrar o número com este código (ex: 50 pessoas).
                </p>
              </div>

              <form onSubmit={handleCreateCode} className="flex flex-wrap items-end gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1" htmlFor="code-limit">
                    Máx. de pessoas
                  </label>
                  <input
                    id="code-limit"
                    type="number"
                    min={1}
                    max={5000}
                    value={codeMaxUsers}
                    onChange={(e) => setCodeMaxUsers(e.target.value)}
                    className="w-28 px-3 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1" htmlFor="custom-code">
                    Código próprio (opcional)
                  </label>
                  <input
                    id="custom-code"
                    type="text"
                    value={customCodeInput}
                    onChange={(e) => setCustomCodeInput(e.target.value.toUpperCase())}
                    placeholder="Ex: VIP-50"
                    className="w-36 px-3 py-1.5 text-xs font-mono uppercase bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={privateBusy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Gerar código
                </button>
              </form>
            </div>

            {privateCodes.length === 0 ? (
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
                Nenhum código gerado ainda. Defina o limite de pessoas acima e clique em <strong>Gerar código</strong>.
              </div>
            ) : (
              <div className="border border-slate-200 rounded-lg overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-2 px-4">Código</th>
                      <th className="py-2 px-4 text-right">Cadastros</th>
                      <th className="py-2 px-4">Status</th>
                      <th className="py-2 px-4">Ação</th>
                      <th className="py-2 px-4 text-right">Excluir</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {privateCodes.map((entry) => {
                      const exhausted = entry.usedCount >= entry.maxUsers;
                      return (
                        <tr key={entry.code} className="hover:bg-slate-50/60">
                          <td className="py-2.5 px-4">
                            <div className="inline-flex items-center gap-2">
                              <code className="font-mono font-semibold text-slate-900">
                                {entry.code}
                              </code>
                              <button
                                type="button"
                                onClick={() => handleCopyCode(entry.code)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded whitespace-nowrap"
                              >
                                {copiedCode === entry.code ? (
                                  <Check className="w-3 h-3 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                {copiedCode === entry.code ? 'Copiado' : 'Copiar'}
                              </button>
                            </div>
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-slate-700">
                            {entry.usedCount} / {entry.maxUsers}
                          </td>
                          <td className="py-2.5 px-4 text-xs font-medium">
                            <span
                              className={
                                exhausted
                                  ? 'text-amber-700'
                                  : entry.active
                                    ? 'text-emerald-700'
                                    : 'text-slate-500'
                              }
                            >
                              {exhausted ? 'Esgotado' : entry.active ? 'Ativo' : 'Pausado'}
                            </span>
                          </td>
                          <td className="py-2.5 px-4">
                            <button
                              type="button"
                              onClick={() => handleToggleCodeActive(entry.code, !entry.active)}
                              className={`px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap ${
                                entry.active
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : 'bg-slate-100 border-slate-200 text-slate-600'
                              }`}
                            >
                              {entry.active ? 'Ativo' : 'Pausado'}
                            </button>
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              aria-label={`Remover código ${entry.code}`}
                              onClick={() => handleDeleteCode(entry.code)}
                              className="p-1.5 text-slate-400 hover:text-red-600 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Persistent Registered Private Users Table */}
          <div className="pt-5 border-t border-slate-200 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Números Cadastrados no Privado (Persistentes)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Quem enviar um código no privado aparece aqui automaticamente e permanece salvo mesmo após reiniciar o servidor.
                </p>
              </div>

              <form onSubmit={handleAddManualUser} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={manualNameInput}
                  onChange={(e) => setManualNameInput(e.target.value)}
                  placeholder="Nome (opcional)"
                  className="w-36 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
                />
                <input
                  type="tel"
                  value={manualPhoneInput}
                  onChange={(e) => setManualPhoneInput(e.target.value)}
                  placeholder="Número (5511999998888)"
                  className="w-44 px-3 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
                />
                <button
                  type="submit"
                  disabled={privateBusy || manualPhoneInput.replace(/\D/g, '').length < 8}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Liberar número
                </button>
              </form>
            </div>

            {privateUsers.length === 0 ? (
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
                Nenhum número cadastrado no privado ainda. Compartilhe um código gerado acima ou libere um número manualmente.
              </div>
            ) : (
              <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-2 px-4">Pessoa / Número</th>
                      <th className="py-2 px-4">Código</th>
                      <th className="py-2 px-4 text-right">Figurinhas</th>
                      <th className="py-2 px-4">Acesso</th>
                      <th className="py-2 px-4 text-right">Remover</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {privateUsers.map((usr) => (
                      <tr key={usr.jid} className="hover:bg-slate-50/60">
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-slate-900">{usr.name}</div>
                          <div className="text-xs font-mono text-slate-500">
                            {usr.phone ? `+${usr.phone}` : usr.jid}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-700">
                          {usr.codeUsed}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-slate-700">
                          {usr.totalStickers}
                        </td>
                        <td className="py-2.5 px-4">
                          <button
                            type="button"
                            onClick={() => handleToggleUserEnabled(usr.jid, !usr.enabled)}
                            className={`px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap ${
                              usr.enabled
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-slate-100 border-slate-200 text-slate-600'
                            }`}
                          >
                            {usr.enabled ? 'Liberado' : 'Bloqueado'}
                          </button>
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            aria-label={`Remover ${usr.name}`}
                            onClick={() => handleDeleteUser(usr.jid)}
                            className="p-1.5 text-slate-400 hover:text-red-600 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Auto-Forward All Created Stickers to WhatsApp Channel */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div
          className={`p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 ${
            config.communityForwardEnabled ? 'bg-emerald-50/50' : 'bg-white'
          }`}
        >
          <div className="flex items-start gap-3.5">
            <div
              className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                config.communityForwardEnabled
                  ? 'bg-emerald-600 border-emerald-700 text-white'
                  : 'bg-slate-100 border-slate-200 text-slate-600'
              }`}
            >
              <Radio className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900">
                  Enviar Todas as Figurinhas no Canal
                </h2>
                <span
                  className={`text-xs font-semibold ${
                    config.communityForwardEnabled ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  · {config.communityForwardEnabled ? 'Ativado' : 'Desativado'}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 max-w-2xl">
                Cada figurinha criada nos grupos ou no privado é enviada automaticamente uma por uma para o seu Canal do WhatsApp (mantendo a limpeza automática do privado normalmente).
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={communityBusy}
            onClick={handleToggleCommunityForward}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              config.communityForwardEnabled
                ? 'bg-slate-900 hover:bg-slate-800 text-white'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            {config.communityForwardEnabled ? 'Desativar envio no canal' : 'Ativar envio no canal'}
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div className="text-xs text-slate-700">
              {config.communityTargetJid ? (
                <span>
                  Canal atual:{' '}
                  <strong className="text-slate-900">
                    {config.communityTargetName || config.communityTargetJid}
                  </strong>{' '}
                  <span className="font-mono text-slate-500">({config.communityTargetJid})</span>
                </span>
              ) : (
                <span className="text-slate-500">
                  Nenhum canal configurado ainda. Cole o link do seu Canal do WhatsApp ao lado ou escolha um canal salvo abaixo.
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <span className="text-xs font-mono tabular-nums text-slate-600">
                {config.stats?.communityForwardedCount ?? 0} figurinha(s) enviada(s)
              </span>
              {config.communityTargetJid && (
                <>
                  <button
                    type="button"
                    disabled={communityBusy || bot.connectionState !== 'connected'}
                    onClick={handleTestChannelSend}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 border border-emerald-200 text-emerald-800 text-xs font-medium rounded-lg whitespace-nowrap"
                  >
                    <Send className="w-3 h-3" />
                    Enviar teste
                  </button>
                  <button
                    type="button"
                    disabled={communityBusy}
                    onClick={() => handleSelectCommunityJid('')}
                    className="text-xs text-red-600 hover:text-red-700 font-medium whitespace-nowrap"
                  >
                    Limpar destino
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700" htmlFor="community-select">
                Selecionar canal salvo (ou grupo alternativo)
              </label>
              <div className="flex items-center gap-2">
                <select
                  id="community-select"
                  disabled={communityBusy}
                  value={config.communityTargetJid || ''}
                  onChange={(e) => handleSelectCommunityJid(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
                >
                  <option value="">
                    {savedChannels.length === 0 && sortedCommunityOptions.length === 0
                      ? 'Cole o link do seu canal ao lado para salvar...'
                      : 'Escolha o canal de destino...'}
                  </option>
                  {savedChannels.length > 0 && (
                    <optgroup label="Canais do WhatsApp">
                      {savedChannels.map((ch) => (
                        <option key={ch.jid} value={ch.jid}>
                          Canal · {ch.name}{ch.role ? ` (${ch.role})` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {sortedCommunityOptions.length > 0 && (
                    <optgroup label="Grupos e Comunidades sincronizados">
                      {sortedCommunityOptions.map((g) => (
                        <option key={g.jid} value={g.jid}>
                          {formatGroupOptionLabel(g)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <button
                  type="button"
                  disabled={bot.connectionState !== 'connected' || syncing}
                  onClick={handleSync}
                  title="Atualizar dados dos canais salvos e grupos"
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 text-xs font-medium rounded-lg whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  Atualizar
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Depois de conectar o link do seu canal uma vez, ele fica salvo nesta lista mesmo após reiniciar.
              </p>
            </div>

            <form onSubmit={handleApplyCommunityLink} className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700" htmlFor="community-link">
                Colar link ou ID do seu Canal do WhatsApp
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="community-link"
                  type="text"
                  value={communityLinkInput}
                  onChange={(e) => setCommunityLinkInput(e.target.value)}
                  placeholder="https://whatsapp.com/channel/... ou 120363...@newsletter"
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
                />
                <button
                  type="submit"
                  disabled={communityBusy || !communityLinkInput.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg whitespace-nowrap shrink-0"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  Conectar canal
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                No WhatsApp, abra seu Canal → Dados do canal → Compartilhar / Copiar link e cole aqui. O número conectado no bot precisa ser criador ou administrador do canal.
              </p>
            </form>
          </div>
        </div>
      </section>

      {/* Auto-Send Sticker History to New Community Members */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div
          className={`p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 ${
            config.communityHistoryEnabled ? 'bg-emerald-50/50' : 'bg-white'
          }`}
        >
          <div className="flex items-start gap-3.5">
            <div
              className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${
                config.communityHistoryEnabled
                  ? 'bg-emerald-600 border-emerald-700 text-white'
                  : 'bg-slate-100 border-slate-200 text-slate-600'
              }`}
            >
              <History className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900">
                  Histórico Automático para Novos Membros da Comunidade
                </h2>
                <span
                  className={`text-xs font-semibold ${
                    config.communityHistoryEnabled ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  · {config.communityHistoryEnabled ? 'Ativado' : 'Desativado'}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 max-w-2xl">
                Sempre que uma pessoa nova entrar na comunidade, o bot detecta automaticamente e envia no privado dela as figurinhas recentes salvas no histórico.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={historyBusy}
            onClick={handleToggleCommunityHistory}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              config.communityHistoryEnabled
                ? 'bg-slate-900 hover:bg-slate-800 text-white'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            {config.communityHistoryEnabled ? 'Desativar envio de histórico' : 'Ativar envio de histórico'}
          </button>
        </div>

        <form onSubmit={handleSaveHistorySettings} className="p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-slate-600">
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {bot.historyArchiveCount ?? 0} figurinha(s) no histórico
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {config.stats?.communityHistorySentCount ?? 0} membro(s) atendido(s)
              </span>
              <span aria-hidden="true">·</span>
              <span>Guarda automaticamente até as últimas 100 figurinhas geradas</span>
            </div>

            {(bot.historyArchiveCount ?? 0) > 0 && (
              <button
                type="button"
                disabled={historyBusy}
                onClick={handleClearHistoryArchive}
                className="inline-flex items-center gap-1.5 text-xs text-red-600 hover:text-red-700 font-medium whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Limpar histórico
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 space-y-1.5">
              <label className="block text-xs font-medium text-slate-700" htmlFor="history-target-select">
                Comunidade ou grupo monitorado
              </label>
              <select
                id="history-target-select"
                disabled={historyBusy}
                value={historyTargetJid}
                onChange={(e) => setHistoryTargetJid(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
              >
                <option value="">Todas as comunidades (avisos e subgrupos vinculados)</option>
                <option value="all_groups">Todos os grupos e comunidades conectados</option>
                {sortedCommunityOptions.map((g) => (
                  <option key={g.jid} value={g.jid}>
                    {formatGroupOptionLabel(g)}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500">
                Cada membro recebe o histórico uma única vez ao entrar (mesmo que entre na comunidade e nos avisos ao mesmo tempo).
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700" htmlFor="history-count-input">
                Figurinhas enviadas por pessoa
              </label>
              <input
                id="history-count-input"
                type="number"
                min={1}
                max={50}
                value={historyCount}
                onChange={(e) => setHistoryCount(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
              />
              <p className="text-[11px] text-slate-500">
                Entre 1 e 50 figurinhas mais recentes (envio cadenciado com proteção anti-ban).
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700" htmlFor="history-intro-input">
              Mensagem inicial antes do histórico (opcional)
            </label>
            <textarea
              id="history-intro-input"
              rows={2}
              value={historyIntro}
              onChange={(e) => setHistoryIntro(e.target.value)}
              placeholder="Olá {nome}! Bem-vindo(a) à comunidade *{comunidade}*. Aqui estão as {qtd} figurinhas mais recentes:"
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500">
                Variáveis disponíveis: <span className="font-mono">{'{nome}'}</span>,{' '}
                <span className="font-mono">{'{comunidade}'}</span> e{' '}
                <span className="font-mono">{'{qtd}'}</span>. Deixe vazio para enviar só as figurinhas.
              </p>
              <button
                type="submit"
                disabled={historyBusy}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                Salvar histórico
              </button>
            </div>
          </div>
        </form>
      </section>

      {/* Group-Only Rule Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Grupos e Sincronização (Sem Verificação Pesada)
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Nos grupos ativos, qualquer participante executa os comandos instantaneamente sem consulta pesada de membros.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={bot.connectionState !== 'connected' || syncing}
          onClick={handleSync}
          className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          Sincronizar grupos do WhatsApp
        </button>
      </div>

      {/* Private Admin Numbers */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700 shrink-0">
            <ShieldAlert className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Números de ADM no Privado
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Números listados aqui podem usar o bot no privado sem precisar de código. Conversas comuns (como &quot;oi&quot; ou &quot;bom dia&quot;) nunca são apagadas; a limpeza automática só roda após entregar um pedido de figurinha quando ativada acima.
            </p>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="adm-nums">
            Números de ADM liberados no privado (DDI+DDD+Número, separados por vírgula)
          </label>
          <input
            id="adm-nums"
            type="text"
            value={adminNumbersText}
            onChange={(e) => setAdminNumbersText(e.target.value)}
            placeholder="5511999998888, 5521988887777"
            className="w-full px-3.5 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
          />
        </div>
      </div>

      {/* Groups Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Grupos Cadastrados</h3>
            <p className="text-xs text-slate-500">
              Controle onde o bot responde e envia mensagens de boas-vindas
            </p>
          </div>

          <form onSubmit={handleAddGroup} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nome do grupo"
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
            />
            <input
              type="text"
              value={newJid}
              onChange={(e) => setNewJid(e.target.value)}
              placeholder="ID do grupo (120363...@g.us)"
              className="px-3 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-emerald-600"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium rounded-lg whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Cadastrar grupo
            </button>
          </form>
        </div>

        {config.groups.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Nenhum grupo cadastrado ainda. Conecte o WhatsApp ou envie <code className="bg-slate-100 px-1.5 py-0.5 rounded">{config.prefix}{config.commands.activate[0]}</code> dentro do grupo.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6">Grupo</th>
                  <th className="py-2.5 px-4">JID</th>
                  <th className="py-2.5 px-4 text-right">Figurinhas</th>
                  <th className="py-2.5 px-4">Bot Ativo</th>
                  <th className="py-2.5 px-4">Boas-vindas</th>
                  <th className="py-2.5 px-6 text-right">Remover</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {config.groups.map((grp) => (
                  <tr key={grp.jid} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-6 font-medium text-slate-900">
                      <div>{grp.name}</div>
                      {(grp.isCommunityAnnounce || grp.isCommunity || grp.linkedParent) && (
                        <div className="text-[11px] font-normal text-slate-500">
                          {grp.isCommunityAnnounce
                            ? 'Comunidade · Canal de Avisos'
                            : grp.isCommunity
                              ? 'Comunidade Principal'
                              : 'Subgrupo de Comunidade'}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-xs font-mono text-slate-500">{grp.jid}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {grp.totalStickers}
                    </td>
                    <td className="py-2.5 px-4">
                      <button
                        type="button"
                        onClick={() => handleToggleGroup(grp.jid, 'enabled', !grp.enabled)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap ${
                          grp.enabled
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-slate-100 border-slate-200 text-slate-600'
                        }`}
                      >
                        {grp.enabled ? 'Ativo' : 'Pausado'}
                      </button>
                    </td>
                    <td className="py-2.5 px-4">
                      <button
                        type="button"
                        onClick={() => handleToggleGroup(grp.jid, 'welcomeEnabled', !grp.welcomeEnabled)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md border whitespace-nowrap ${
                          grp.welcomeEnabled
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-slate-100 border-slate-200 text-slate-600'
                        }`}
                      >
                        {grp.welcomeEnabled ? 'Ligado' : 'Desligado'}
                      </button>
                    </td>
                    <td className="py-2.5 px-6 text-right">
                      <button
                        type="button"
                        aria-label={`Remover ${grp.name}`}
                        onClick={() => handleDeleteGroup(grp.jid)}
                        className="p-1.5 text-slate-400 hover:text-red-600 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Welcome Message Editor + Live Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Mensagem de Boas-Vindas em Conjunto
            </h3>
            <p className="text-xs text-slate-500">
              Se você aceitar 5 ou 10 pessoas de uma vez no grupo privado, o bot junta todos os @ em uma única mensagem
            </p>
          </div>

          <div className="flex flex-wrap gap-4 pt-1">
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={welcomeEnabled}
                onChange={(e) => setWelcomeEnabled(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
              />
              Ativar boas-vindas nos grupos
            </label>

            <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={autoRegister}
                onChange={(e) => setAutoRegister(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
              />
              Auto-ativar em qualquer grupo novo (desmarque para focar só nos grupos ativos acima)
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
            onClick={handleSaveSettings}
            className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Salvar configurações de grupo e privado'}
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
