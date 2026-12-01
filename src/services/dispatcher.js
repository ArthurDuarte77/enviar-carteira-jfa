import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getConfig, DEFAULT_ENV_PATH } from '../config.js';
import { DEFAULT_UPLOADS_DIR } from '../storage.js';
import { sendGraphMail } from './graphMail.js';
import { sendEvolutionDocument } from './evolutionWhatsapp.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function interpolateTemplate(template, vars) {
  return String(template ?? '').replace(/\{\{\s*(nome|arquivo|regiao|data)\s*\}\}/gi, (_, key) => {
    const k = key.toLowerCase();
    return vars[k] ?? '';
  });
}

export function formatEmailHtml(textBody) {
  const escaped = escapeHtml(textBody).replace(/\r?\n/g, '<br>');
  return `<!DOCTYPE html>
<html lang="pt-BR">
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #1f2937; font-size: 14px; line-height: 1.6; margin: 0; padding: 16px;">
  <div style="max-width: 640px;">
    ${escaped}
  </div>
</body>
</html>`;
}

export function computeTotals(items) {
  const totals = {
    total: items.length,
    pending: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    emailSent: 0,
    emailFailed: 0,
    whatsappSent: 0,
    whatsappFailed: 0,
  };

  for (const item of items) {
    if (item.status === 'pending') totals.pending += 1;
    else if (item.status === 'sending') totals.sending += 1;
    else if (item.status === 'sent') {
      totals.sent += 1;
      if (item.canal === 'email') totals.emailSent += 1;
      if (item.canal === 'whatsapp') totals.whatsappSent += 1;
    } else if (item.status === 'failed') {
      totals.failed += 1;
      if (item.canal === 'email') totals.emailFailed += 1;
      if (item.canal === 'whatsapp') totals.whatsappFailed += 1;
    } else if (item.status === 'skipped') {
      totals.skipped += 1;
    }
  }
  return totals;
}

function buildDeliveryItems({ representantes, canais }) {
  const items = [];
  for (const rep of representantes) {
    if (canais.email) {
      const emails = Array.isArray(rep.emails) ? rep.emails : [];
      if (emails.length === 0) {
        items.push({
          id: crypto.randomUUID(),
          repId: rep.id,
          repNome: rep.nome,
          repRegiao: rep.regiao || '',
          canal: 'email',
          destino: '—',
          rotulo: '',
          status: 'skipped',
          erro: 'Representante sem e-mail cadastrado.',
          atualizadoEm: new Date().toISOString(),
        });
      } else {
        for (const em of emails) {
          items.push({
            id: crypto.randomUUID(),
            repId: rep.id,
            repNome: rep.nome,
            repRegiao: rep.regiao || '',
            canal: 'email',
            destino: em.endereco,
            rotulo: em.rotulo || '',
            status: 'pending',
            erro: null,
            atualizadoEm: null,
          });
        }
      }
    }

    if (canais.whatsapp) {
      const telefones = Array.isArray(rep.telefones) ? rep.telefones : [];
      if (telefones.length === 0) {
        items.push({
          id: crypto.randomUUID(),
          repId: rep.id,
          repNome: rep.nome,
          repRegiao: rep.regiao || '',
          canal: 'whatsapp',
          destino: '—',
          rotulo: '',
          status: 'skipped',
          erro: 'Representante sem telefone cadastrado.',
          atualizadoEm: new Date().toISOString(),
        });
      } else {
        for (const tel of telefones) {
          items.push({
            id: crypto.randomUUID(),
            repId: rep.id,
            repNome: rep.nome,
            repRegiao: rep.regiao || '',
            canal: 'whatsapp',
            destino: tel.numero,
            whatsappDestino: tel.whatsapp || tel.numero,
            rotulo: tel.rotulo || '',
            status: 'pending',
            erro: null,
            atualizadoEm: null,
          });
        }
      }
    }
  }
  return items;
}

function pruneOldUploadedFiles(uploadsDir, maxFiles = 25) {
  try {
    if (!fs.existsSync(uploadsDir)) return;
    const files = fs
      .readdirSync(uploadsDir)
      .map((name) => {
        const fullPath = path.join(uploadsDir, name);
        const stat = fs.statSync(fullPath);
        return { name, fullPath, mtimeMs: stat.mtimeMs, isFile: stat.isFile() };
      })
      .filter((f) => f.isFile)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const extra of files.slice(maxFiles)) {
      fs.unlinkSync(extra.fullPath);
    }
  } catch {
    // non-fatal cleanup
  }
}

export function createDispatcher({
  storage,
  envPath = DEFAULT_ENV_PATH,
  uploadsDir = DEFAULT_UPLOADS_DIR,
  fetchFn = globalThis.fetch,
}) {
  const activeJobs = new Map();
  const subscribers = new Map();

  function emitUpdate(job) {
    job.totais = computeTotals(job.itens);
    const listeners = subscribers.get(job.id);
    if (!listeners) return;
    const snapshot = JSON.stringify(job);
    for (const fn of listeners) {
      try {
        fn(snapshot);
      } catch {
        // ignore closed listener
      }
    }
  }

  function subscribe(jobId, listener) {
    if (!subscribers.has(jobId)) {
      subscribers.set(jobId, new Set());
    }
    subscribers.get(jobId).add(listener);
    return () => {
      const set = subscribers.get(jobId);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) subscribers.delete(jobId);
    };
  }

  function getJobSnapshot(jobId) {
    return activeJobs.get(jobId) || storage.getDispatch(jobId);
  }

  function cancelJob(jobId) {
    const job = activeJobs.get(jobId);
    if (!job) return false;
    job.cancelRequested = true;
    return true;
  }

  async function processJob(job, fileBuffer) {
    const cfg = getConfig(envPath);
    const todayStr = new Date().toLocaleDateString('pt-BR');
    let sentWhatsappCount = 0;

    try {
      for (const item of job.itens) {
        if (job.cancelRequested) {
          if (item.status === 'pending') {
            item.status = 'skipped';
            item.erro = 'Cancelado pelo usuário.';
            item.atualizadoEm = new Date().toISOString();
          }
          continue;
        }

        if (item.status !== 'pending') continue;

        item.status = 'sending';
        item.atualizadoEm = new Date().toISOString();
        emitUpdate(job);

        const vars = {
          nome: item.repNome,
          arquivo: job.arquivo.originalName,
          regiao: item.repRegiao || '',
          data: todayStr,
        };

        try {
          if (item.canal === 'email') {
            const subject = interpolateTemplate(job.assunto, vars);
            const textBody = interpolateTemplate(job.emailBody, vars);
            const htmlBody = formatEmailHtml(textBody);

            await sendGraphMail(
              cfg,
              {
                to: item.destino,
                subject,
                htmlBody,
                attachment: {
                  fileName: job.arquivo.originalName,
                  mimeType: job.arquivo.mimeType,
                  buffer: fileBuffer,
                },
              },
              { fetchFn }
            );
          } else if (item.canal === 'whatsapp') {
            if (sentWhatsappCount > 0 && cfg.evolution.delayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, cfg.evolution.delayMs));
              if (job.cancelRequested) {
                item.status = 'skipped';
                item.erro = 'Cancelado pelo usuário.';
                item.atualizadoEm = new Date().toISOString();
                emitUpdate(job);
                continue;
              }
            }

            const caption = interpolateTemplate(job.whatsappCaption, vars);
            await sendEvolutionDocument(
              cfg,
              {
                number: item.whatsappDestino || item.destino,
                buffer: fileBuffer,
                fileName: job.arquivo.originalName,
                mimeType: job.arquivo.mimeType,
                caption,
              },
              { fetchFn }
            );
            sentWhatsappCount += 1;
          }

          item.status = 'sent';
          item.erro = null;
        } catch (err) {
          item.status = 'failed';
          item.erro = err?.message || 'Erro desconhecido ao enviar.';
        }

        item.atualizadoEm = new Date().toISOString();
        emitUpdate(job);
      }
    } finally {
      const totals = computeTotals(job.itens);
      if (job.cancelRequested) {
        job.status = 'cancelled';
      } else if (totals.failed > 0) {
        job.status = 'completed_with_errors';
      } else {
        job.status = 'completed';
      }
      job.finalizadoEm = new Date().toISOString();
      job.totais = totals;
      delete job.cancelRequested;

      await storage.saveDispatch(job);
      emitUpdate(job);
      activeJobs.delete(job.id);
    }
  }

  async function startDispatch({
    arquivo,
    fileBuffer,
    representantes,
    canais,
    assunto,
    emailBody,
    whatsappCaption,
    customItems = null,
    parentJobId = null,
  }) {
    fs.mkdirSync(uploadsDir, { recursive: true });
    const jobId = crypto.randomUUID();
    const safeBase = path.basename(arquivo.originalName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const storedName = `${jobId}-${safeBase}`;
    const storedPath = path.join(uploadsDir, storedName);

    await fs.promises.writeFile(storedPath, fileBuffer);
    pruneOldUploadedFiles(uploadsDir, 25);

    const itens = customItems || buildDeliveryItems({ representantes, canais });

    const job = {
      id: jobId,
      parentJobId,
      criadoEm: new Date().toISOString(),
      finalizadoEm: null,
      status: 'running',
      arquivo: {
        originalName: arquivo.originalName,
        storedName,
        size: fileBuffer.length,
        mimeType: arquivo.mimeType || 'application/octet-stream',
      },
      canais: {
        email: Boolean(canais.email),
        whatsapp: Boolean(canais.whatsapp),
      },
      assunto,
      emailBody,
      whatsappCaption,
      totais: computeTotals(itens),
      itens,
      cancelRequested: false,
    };

    activeJobs.set(jobId, job);
    await storage.saveDispatch({ ...job, cancelRequested: undefined });

    // Launch background loop without blocking HTTP response
    setImmediate(() => {
      processJob(job, fileBuffer).catch((err) => {
        console.error('Erro fatal no dispatcher:', err);
      });
    });

    return job;
  }

  async function retryFailedDispatch(originalJobId) {
    const original = getJobSnapshot(originalJobId);
    if (!original) {
      throw new Error('Envio não encontrado.');
    }
    if (original.status === 'running') {
      throw new Error('Este envio ainda está em andamento.');
    }

    const failedItems = (original.itens || []).filter((it) => it.status === 'failed');
    if (failedItems.length === 0) {
      throw new Error('Não há itens com falha para reenviar neste histórico.');
    }

    const storedPath = path.join(uploadsDir, original.arquivo.storedName);
    if (!fs.existsSync(storedPath)) {
      throw new Error('O arquivo da planilha original não está mais disponível no servidor. Selecione a planilha novamente.');
    }

    const fileBuffer = await fs.promises.readFile(storedPath);
    const retryItems = failedItems.map((it) => ({
      ...it,
      id: crypto.randomUUID(),
      status: 'pending',
      erro: null,
      atualizadoEm: null,
    }));

    return startDispatch({
      arquivo: original.arquivo,
      fileBuffer,
      representantes: [],
      canais: {
        email: retryItems.some((i) => i.canal === 'email'),
        whatsapp: retryItems.some((i) => i.canal === 'whatsapp'),
      },
      assunto: original.assunto,
      emailBody: original.emailBody,
      whatsappCaption: original.whatsappCaption,
      customItems: retryItems,
      parentJobId: original.id,
    });
  }

  return {
    startDispatch,
    retryFailedDispatch,
    getJobSnapshot,
    cancelJob,
    subscribe,
  };
}
