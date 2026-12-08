import { useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import { updateBotConfig } from '../api';
import type { DashboardState, StickerFraming } from '../types';

interface CommandsTabProps {
  data: DashboardState;
  onStateUpdate: (next: DashboardState) => void;
}

export function CommandsTab({ data, onStateUpdate }: CommandsTabProps) {
  const { config } = data;
  const [botName, setBotName] = useState(config.botName);
  const [packName, setPackName] = useState(config.packName);
  const [packAuthor, setPackAuthor] = useState(config.packAuthor);
  const [prefix, setPrefix] = useState(config.prefix);
  const [defaultFraming, setDefaultFraming] = useState<StickerFraming>(config.defaultFraming);
  const [audioCmds, setAudioCmds] = useState(config.commands.audioSticker.join(', '));
  const [stickerCmds, setStickerCmds] = useState(config.commands.sticker.join(', '));
  const [menuCmds, setMenuCmds] = useState(config.commands.menu.join(', '));
  const [activateCmds, setActivateCmds] = useState(config.commands.activate.join(', '));
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const parseList = (str: string) =>
    str
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    try {
      const next = await updateBotConfig({
        botName: botName.trim() || 'ZapSticker Bot',
        packName: packName.trim() || 'ZapSticker Studio',
        packAuthor: packAuthor.trim() || 'Grupo',
        prefix: prefix.trim() || '!',
        defaultFraming,
        commands: {
          audioSticker: parseList(audioCmds),
          sticker: parseList(stickerCmds),
          menu: parseList(menuCmds),
          activate: parseList(activateCmds),
        },
      });
      onStateUpdate(next);
      setSavedMsg('Comandos básicos e metadados EXIF salvos.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
      <div className="pb-4 border-b border-slate-200">
        <h2 className="text-lg font-semibold text-slate-900">
          Comandos Básicos do Bot e Metadados EXIF
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Funciona nos grupos com o prefixo configurado ou com / (ex: !som ou /som + vídeo ou link) e também marcando/respondendo uma mídia já enviada
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-botname">
            Nome do Bot
          </label>
          <input
            id="cmd-botname"
            type="text"
            value={botName}
            onChange={(e) => setBotName(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-pack">
            Nome do Pacote (EXIF)
          </label>
          <input
            id="cmd-pack"
            type="text"
            value={packName}
            onChange={(e) => setPackName(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-author">
            Autor do Pacote (EXIF)
          </label>
          <input
            id="cmd-author"
            type="text"
            value={packAuthor}
            onChange={(e) => setPackAuthor(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-prefix">
            Prefixo
          </label>
          <input
            id="cmd-prefix"
            type="text"
            maxLength={3}
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-audio">
            1. !som — Figurinha de vídeo com áudio (proteção de áudio ativa)
          </label>
          <input
            id="cmd-audio"
            type="text"
            value={audioCmds}
            onChange={(e) => setAudioCmds(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-sticker">
            2. !fig — Figurinha normal, GIF ou foto (sem áudio)
          </label>
          <input
            id="cmd-sticker"
            type="text"
            value={stickerCmds}
            onChange={(e) => setStickerCmds(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-menu">
            3. Comando de Ajuda
          </label>
          <input
            id="cmd-menu"
            type="text"
            value={menuCmds}
            onChange={(e) => setMenuCmds(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-activate">
            Ativar / Pausar Grupo
          </label>
          <input
            id="cmd-activate"
            type="text"
            value={activateCmds}
            onChange={(e) => setActivateCmds(e.target.value)}
            className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
          />
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="cmd-framing">
            Enquadramento Quadrado (512 × 512 px)
          </label>
          <select
            id="cmd-framing"
            value={defaultFraming}
            onChange={(e) => setDefaultFraming(e.target.value as StickerFraming)}
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
          >
            <option value="cover">Quadrado completo sem faixas nas bordas (Padrão)</option>
            <option value="contain">Manter vídeo inteiro dentro do quadrado</option>
          </select>
        </div>
      </div>

      {savedMsg && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {savedMsg}
        </div>
      )}

      <div className="pt-2">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
        >
          <Save className="w-4 h-4" />
          {saving ? 'Salvando...' : 'Salvar comandos'}
        </button>
      </div>
    </form>
  );
}
