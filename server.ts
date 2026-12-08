import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { configStore } from './server/configStore.ts';
import { resolveSafeTempPath } from './server/security.ts';
import { stickerJobQueue } from './server/stickerEngine.ts';
import { whatsappBot } from './server/whatsappBot.ts';

dns.setDefaultResultOrder('ipv4first');
dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const TMP_DIR = path.resolve(process.cwd(), 'tmp');
const startedAt = Date.now();

if (!fs.existsSync(TMP_DIR)) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
}

function getSystemMetrics() {
  const mem = process.memoryUsage();
  return {
    rssMb: Math.round(mem.rss / 1024 / 1024),
    heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    activeJobs: stickerJobQueue.getActiveCount(),
    queuedJobs: stickerJobQueue.getQueuedCount(),
  };
}

function buildStatePayload() {
  return {
    bot: whatsappBot.getSnapshot(),
    config: configStore.get(),
    logs: whatsappBot.getLogs(),
    metrics: getSystemMetrics(),
  };
}

setInterval(() => {
  try {
    if (!fs.existsSync(TMP_DIR)) return;
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const file of fs.readdirSync(TMP_DIR)) {
      const fullPath = resolveSafeTempPath(TMP_DIR, file);
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoff) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}, 5 * 60 * 1000).unref();

async function bootstrap() {
  const app = express();
  const httpServer = http.createServer(app);
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'zapsticker-bot',
      connectionState: whatsappBot.getSnapshot().connectionState,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    });
  });

  app.get('/api/ping', (_req, res) => {
    res.json({ pong: true, timestamp: Date.now() });
  });

  app.get('/api/state', (_req, res) => {
    res.json(buildStatePayload());
  });

  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const sendSnapshot = () => {
      res.write(`data: ${JSON.stringify(buildStatePayload())}\n\n`);
    };

    sendSnapshot();
    whatsappBot.on('update', sendSnapshot);
    const heartbeat = setInterval(() => {
      res.write(`: keepalive\n\n`);
    }, 20000);

    req.on('close', () => {
      whatsappBot.off('update', sendSnapshot);
      clearInterval(heartbeat);
    });
  });

  app.post('/api/bot/connect', async (req, res) => {
    const phone = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber.trim() : undefined;
    try {
      await whatsappBot.connect(phone);
      res.json(buildStatePayload());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/bot/disconnect', async (_req, res) => {
    await whatsappBot.disconnect();
    res.json(buildStatePayload());
  });

  app.post('/api/bot/logout', async (_req, res) => {
    await whatsappBot.logout();
    res.json(buildStatePayload());
  });

  app.post('/api/bot/ping-health', async (_req, res) => {
    await whatsappBot.measureConnectionHealth();
    res.json(buildStatePayload());
  });

  app.post('/api/bot/sync-groups', async (_req, res) => {
    await whatsappBot.syncParticipatingGroups();
    res.json(buildStatePayload());
  });

  app.get('/api/bot/session-backup', async (_req, res) => {
    if (!whatsappBot.hasSavedSession()) {
      res.status(404).json({ error: 'Nenhuma sessão WhatsApp conectada para exportar.' });
      return;
    }
    await whatsappBot.flushAuthKeys();
    res.json({ sessionB64: whatsappBot.exportSessionBase64() });
  });

  app.post('/api/bot/session-restore', async (req, res) => {
    const sessionB64 = typeof req.body?.sessionB64 === 'string' ? req.body.sessionB64.trim() : '';
    if (!sessionB64) {
      res.status(400).json({ error: 'Cole o código Base64 da sessão.' });
      return;
    }
    try {
      whatsappBot.importSessionBase64(sessionB64);
      await whatsappBot.connect();
      res.json(buildStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.put('/api/config', (req, res) => {
    const body = req.body || {};
    configStore.update(body);
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildStatePayload());
  });

  app.post('/api/community/select', async (req, res) => {
    const target = typeof req.body?.target === 'string' ? req.body.target.trim() : '';
    try {
      await whatsappBot.resolveAndSelectCommunity(target);
      res.json(buildStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/channel/select', async (req, res) => {
    const target = typeof req.body?.target === 'string' ? req.body.target.trim() : '';
    try {
      await whatsappBot.resolveAndSelectCommunity(target);
      res.json(buildStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/channel/test', async (_req, res) => {
    try {
      await whatsappBot.sendTestStickerToChannel();
      res.json(buildStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/channels/:jid', (req, res) => {
    const jid = decodeURIComponent(req.params.jid);
    configStore.removeChannel(jid);
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildStatePayload());
  });

  app.post('/api/history/clear', (_req, res) => {
    whatsappBot.clearStickerHistoryArchive();
    res.json(buildStatePayload());
  });

  app.post('/api/private/codes', (req, res) => {
    const maxUsers = Number(req.body?.maxUsers ?? 50);
    const customCode = typeof req.body?.customCode === 'string' ? req.body.customCode.trim() : undefined;
    if (!Number.isFinite(maxUsers) || maxUsers < 1 || maxUsers > 5000) {
      res.status(400).json({ error: 'Informe um limite entre 1 e 5000 pessoas.' });
      return;
    }
    try {
      const created = configStore.createPrivateCode(maxUsers, customCode);
      whatsappBot.addLog(
        'info',
        `Código privado gerado: ${created.code} (limite de ${created.maxUsers} pessoas).`,
        'Privado'
      );
      res.json(buildStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/private/codes/:code', (req, res) => {
    const code = decodeURIComponent(req.params.code);
    const patch: { active?: boolean; maxUsers?: number } = {};
    if (typeof req.body?.active === 'boolean') patch.active = req.body.active;
    if (req.body?.maxUsers !== undefined) {
      const num = Number(req.body.maxUsers);
      if (!Number.isFinite(num) || num < 1 || num > 5000) {
        res.status(400).json({ error: 'Limite de pessoas inválido (1 a 5000).' });
        return;
      }
      patch.maxUsers = num;
    }
    const updated = configStore.updatePrivateCode(code, patch);
    if (!updated) {
      res.status(404).json({ error: 'Código privado não encontrado.' });
      return;
    }
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildStatePayload());
  });

  app.delete('/api/private/codes/:code', (req, res) => {
    const code = decodeURIComponent(req.params.code);
    configStore.deletePrivateCode(code);
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildStatePayload());
  });

  app.post('/api/private/users', (req, res) => {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : undefined;
    try {
      const created = configStore.upsertManualPrivateUser(phone, name);
      whatsappBot.addLog('info', `Usuário privado liberado manualmente: ${created.name}.`, 'Privado');
      res.json(buildStatePayload());
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/private/users/:id', (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const patch: { enabled?: boolean; name?: string } = {};
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (typeof req.body?.name === 'string' && req.body.name.trim()) patch.name = req.body.name.trim();
    const updated = configStore.updatePrivateUser(id, patch);
    if (!updated) {
      res.status(404).json({ error: 'Usuário privado não encontrado.' });
      return;
    }
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildStatePayload());
  });

  app.delete('/api/private/users/:id', (req, res) => {
    const id = decodeURIComponent(req.params.id);
    configStore.deletePrivateUser(id);
    whatsappBot.emit('update', whatsappBot.getSnapshot());
    res.json(buildStatePayload());
  });

  app.patch('/api/groups/:jid', (req, res) => {
    const jid = decodeURIComponent(req.params.jid);
    if (!jid.endsWith('@g.us')) {
      res.status(400).json({ error: 'JID de grupo inválido.' });
      return;
    }
    const current = configStore.get().groups.find((g) => g.jid === jid);
    if (!current) {
      res.status(404).json({ error: 'Grupo não encontrado.' });
      return;
    }
    const patch: { enabled?: boolean; welcomeEnabled?: boolean; name?: string } = {};
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (typeof req.body?.welcomeEnabled === 'boolean') patch.welcomeEnabled = req.body.welcomeEnabled;
    if (typeof req.body?.name === 'string' && req.body.name.trim()) patch.name = req.body.name.trim();
    configStore.upsertGroup(jid, patch.name || current.name, patch);
    res.json(buildStatePayload());
  });

  app.post('/api/groups', (req, res) => {
    const rawJid = typeof req.body?.jid === 'string' ? req.body.jid.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!rawJid) {
      res.status(400).json({ error: 'Informe o ID do grupo.' });
      return;
    }
    const normalizedJid = rawJid.endsWith('@g.us') ? rawJid : `${rawJid}@g.us`;
    configStore.upsertGroup(normalizedJid, name || normalizedJid.replace('@g.us', ''), { enabled: true });
    res.json(buildStatePayload());
  });

  app.delete('/api/groups/:jid', (req, res) => {
    const jid = decodeURIComponent(req.params.jid);
    configStore.removeGroup(jid);
    res.json(buildStatePayload());
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`ZapSticker Server listening on http://0.0.0.0:${PORT}`);
    whatsappBot.autoStartIfSessionExists().catch(() => {});

    // Lightweight anti-sleep guard for Render Free when RENDER_EXTERNAL_URL is set
    const externalUrl = process.env.RENDER_EXTERNAL_URL?.trim();
    if (process.env.NODE_ENV === 'production' && externalUrl && externalUrl.startsWith('https://')) {
      setInterval(() => {
        if (!configStore.get().optimization.renderKeepAliveEnabled) return;
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 5000);
        fetch(`${externalUrl.replace(/\/+$/, '')}/health`, { signal: controller.signal })
          .catch(() => {})
          .finally(() => clearTimeout(t));
      }, 9 * 60 * 1000).unref();
    }
  });

  const handleShutdown = () => {
    whatsappBot.flushAuthKeys().finally(() => process.exit(0));
  };
  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);
}

bootstrap();
