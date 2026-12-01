import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import {
  DEFAULT_ENV_PATH,
  getConfig,
  getPublicConfig,
  updateEnvConfig,
} from './config.js';
import {
  DEFAULT_DATA_DIR,
  DEFAULT_UPLOADS_DIR,
  createStorage,
  ensureStorageDirs,
} from './storage.js';
import {
  clearGraphTokenCache,
  sendGraphMail,
  testGraphConnection,
} from './services/graphMail.js';
import {
  sendEvolutionText,
  testEvolutionConnection,
} from './services/evolutionWhatsapp.js';
import { createDispatcher, formatEmailHtml } from './services/dispatcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_BY_EXT = {
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
  '.xls': 'application/vnd.ms-excel',
  '.csv': 'text/csv; charset=utf-8',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.pdf': 'application/pdf',
};

const ALLOWED_EXTENSIONS = new Set(Object.keys(MIME_BY_EXT));

function resolveMimeType(fileName, uploadedMime) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  if (uploadedMime && uploadedMime !== 'application/octet-stream') return uploadedMime;
  return 'application/octet-stream';
}

function parseJsonField(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val !== 'string') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

export function createApp({
  envPath = DEFAULT_ENV_PATH,
  dataDir = DEFAULT_DATA_DIR,
  uploadsDir = DEFAULT_UPLOADS_DIR,
  fetchFn = globalThis.fetch,
} = {}) {
  ensureStorageDirs(dataDir, uploadsDir);
  const storage = createStorage(dataDir);
  const dispatcher = createDispatcher({ storage, envPath, uploadsDir, fetchFn });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
  });

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(PUBLIC_DIR));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // ---- Representantes ----
  app.get('/api/representantes', (_req, res) => {
    res.json({ representantes: storage.listRepresentantes() });
  });

  app.post('/api/representantes', async (req, res) => {
    try {
      const cfg = getConfig(envPath);
      const created = await storage.createRepresentante(req.body, cfg.defaultCountryCode);
      res.status(201).json({ representante: created });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/representantes/:id', async (req, res) => {
    try {
      const cfg = getConfig(envPath);
      const updated = await storage.updateRepresentante(
        req.params.id,
        req.body,
        cfg.defaultCountryCode
      );
      if (!updated) {
        return res.status(404).json({ error: 'Representante não encontrado.' });
      }
      res.json({ representante: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/representantes/:id', async (req, res) => {
    const deleted = await storage.deleteRepresentante(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Representante não encontrado.' });
    }
    res.json({ ok: true });
  });

  app.post('/api/representantes/import', async (req, res) => {
    try {
      const cfg = getConfig(envPath);
      const rows = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rows.length === 0) {
        return res.status(400).json({ error: 'Nenhum representante enviado para importação.' });
      }
      const created = [];
      const errors = [];
      for (let i = 0; i < rows.length; i += 1) {
        try {
          const rec = await storage.createRepresentante(rows[i], cfg.defaultCountryCode);
          created.push(rec);
        } catch (err) {
          errors.push({ linha: i + 1, nome: rows[i]?.nome || '', erro: err.message });
        }
      }
      res.status(201).json({ imported: created.length, created, errors });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ---- Template ----
  app.get('/api/template', (_req, res) => {
    res.json({ template: storage.getTemplate() });
  });

  app.put('/api/template', async (req, res) => {
    const template = await storage.saveTemplate(req.body);
    res.json({ template });
  });

  // ---- Configurações ----
  app.get('/api/config', (_req, res) => {
    res.json({ config: getPublicConfig(envPath) });
  });

  app.post('/api/config', (req, res) => {
    try {
      const updated = updateEnvConfig(req.body, envPath);
      clearGraphTokenCache();
      res.json({ config: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/config/test-graph', async (_req, res) => {
    try {
      const cfg = getConfig(envPath);
      const result = await testGraphConnection(cfg, { fetchFn });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/config/test-graph-send', async (req, res) => {
    try {
      const cfg = getConfig(envPath);
      const to = String(req.body?.to || '').trim();
      if (!to) {
        return res.status(400).json({ ok: false, error: 'Informe um e-mail de destino para o teste.' });
      }
      const result = await sendGraphMail(
        cfg,
        {
          to,
          subject: 'Teste de envio - Carteira de Representantes',
          htmlBody: formatEmailHtml(
            `Este é um e-mail de teste enviado via Microsoft Graph (${cfg.graph.sendMailbox}).\n\nSe você recebeu esta mensagem, a integração está funcionando corretamente.`
          ),
        },
        { fetchFn }
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/config/test-evolution', async (_req, res) => {
    try {
      const cfg = getConfig(envPath);
      const result = await testEvolutionConnection(cfg, { fetchFn });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/config/test-evolution-send', async (req, res) => {
    try {
      const cfg = getConfig(envPath);
      const number = String(req.body?.number || '').trim();
      const text =
        String(req.body?.text || '').trim() ||
        'Teste de conexão WhatsApp (Evolution API) - Sistema Carteira de Representantes.';
      if (!number) {
        return res.status(400).json({ ok: false, error: 'Informe um número de telefone para o teste.' });
      }
      const result = await sendEvolutionText(cfg, { number, text }, { fetchFn });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  // ---- Envios / Dispatches ----
  app.post('/api/dispatches', upload.single('planilha'), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'Selecione uma planilha para enviar.' });
      }

      const originalName = String(req.body?.fileName || req.file.originalname || 'planilha.xlsx').trim();
      const ext = path.extname(originalName).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        return res.status(400).json({
          error: `Formato não suportado (${ext || 'sem extensão'}). Use planilhas .xlsx, .xls, .csv, .xlsm, .ods ou .pdf.`,
        });
      }

      const canaisRaw = parseJsonField(req.body?.canais, {});
      const canais = {
        email: Boolean(canaisRaw?.email),
        whatsapp: Boolean(canaisRaw?.whatsapp),
      };

      if (!canais.email && !canais.whatsapp) {
        return res.status(400).json({ error: 'Selecione pelo menos um canal de envio (E-mail ou WhatsApp).' });
      }

      const cfg = getConfig(envPath);
      if (canais.email) {
        if (!cfg.graph.tenantId || !cfg.graph.clientId || !cfg.graph.clientSecret || !cfg.graph.sendMailbox) {
          return res.status(400).json({
            error: 'As credenciais de E-mail (Microsoft Graph) estão incompletas. Verifique as Configurações.',
          });
        }
      }
      if (canais.whatsapp) {
        if (!cfg.evolution.apiUrl || !cfg.evolution.apiKey || !cfg.evolution.instance) {
          return res.status(400).json({
            error: 'As configurações do WhatsApp (Evolution API) estão incompletas. Verifique as Configurações.',
          });
        }
      }

      const allReps = storage.listRepresentantes();
      const recipientIds = parseJsonField(req.body?.recipientIds, null);
      let targetReps;
      if (Array.isArray(recipientIds)) {
        const selectedSet = new Set(recipientIds);
        targetReps = allReps.filter((r) => selectedSet.has(r.id));
      } else {
        targetReps = allReps.filter((r) => r.ativo !== false);
      }

      if (targetReps.length === 0) {
        return res.status(400).json({
          error: 'Nenhum representante selecionado ou ativo para receber a planilha.',
        });
      }

      const tpl = storage.getTemplate();
      const assunto = String(req.body?.assunto ?? tpl.subject).trim() || tpl.subject;
      const emailBody = String(req.body?.emailBody ?? tpl.emailBody);
      const whatsappCaption = String(req.body?.whatsappCaption ?? tpl.whatsappCaption);

      await storage.saveTemplate({
        subject: assunto,
        emailBody,
        whatsappCaption,
      });

      const mimeType = resolveMimeType(originalName, req.file.mimetype);
      const job = await dispatcher.startDispatch({
        arquivo: { originalName, mimeType },
        fileBuffer: req.file.buffer,
        representantes: targetReps,
        canais,
        assunto,
        emailBody,
        whatsappCaption,
      });

      res.status(202).json({ dispatch: job });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Erro ao iniciar envio.' });
    }
  });

  app.get('/api/dispatches', (_req, res) => {
    const list = storage.listDispatches();
    res.json({ dispatches: list });
  });

  app.get('/api/dispatches/:id', (req, res) => {
    const job = dispatcher.getJobSnapshot(req.params.id);
    if (!job) {
      return res.status(404).json({ error: 'Envio não encontrado.' });
    }
    res.json({ dispatch: job });
  });

  app.get('/api/dispatches/:id/events', (req, res) => {
    const job = dispatcher.getJobSnapshot(req.params.id);
    if (!job) {
      return res.status(404).json({ error: 'Envio não encontrado.' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendSnapshot = (payloadStr) => {
      res.write(`data: ${payloadStr}\n\n`);
    };

    sendSnapshot(JSON.stringify(job));

    if (job.status !== 'running') {
      res.end();
      return;
    }

    const unsubscribe = dispatcher.subscribe(req.params.id, (payloadStr) => {
      sendSnapshot(payloadStr);
      const parsed = JSON.parse(payloadStr);
      if (parsed.status !== 'running') {
        unsubscribe();
        res.end();
      }
    });

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  app.post('/api/dispatches/:id/cancel', (req, res) => {
    const cancelled = dispatcher.cancelJob(req.params.id);
    if (!cancelled) {
      return res.status(404).json({ error: 'Envio em andamento não encontrado.' });
    }
    res.json({ ok: true });
  });

  app.post('/api/dispatches/:id/retry', async (req, res) => {
    try {
      const job = await dispatcher.retryFailedDispatch(req.params.id);
      res.status(202).json({ dispatch: job });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Multer error handler
  app.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Arquivo excede o limite de 25 MB.' });
      }
      return res.status(400).json({ error: `Erro no upload: ${err.message}` });
    }
    res.status(500).json({ error: err?.message || 'Erro interno no servidor.' });
  });

  return { app, storage, dispatcher };
}
