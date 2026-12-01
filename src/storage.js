import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT_DIR } from './config.js';

export const DEFAULT_DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT_DIR, 'data');
export const DEFAULT_UPLOADS_DIR = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(ROOT_DIR, 'uploads');

const DEFAULT_TEMPLATE = {
  subject: 'Planilha de Carteira Atualizada - {{arquivo}}',
  emailBody:
    'Olá, {{nome}}!\n\nSegue em anexo a planilha atualizada ({{arquivo}}).\n\nQualquer dúvida, estamos à disposição.\n\nAtenciosamente,\nEquipe Comercial - JFA Eletrônicos',
  whatsappCaption: 'Olá, {{nome}}! Segue a planilha atualizada: {{arquivo}}.',
};

const writeQueues = new Map();

function enqueueWrite(filePath, task) {
  const prev = writeQueues.get(filePath) || Promise.resolve();
  const next = prev.then(task, task);
  writeQueues.set(filePath, next);
  return next;
}

export function ensureStorageDirs(dataDir = DEFAULT_DATA_DIR, uploadsDir = DEFAULT_UPLOADS_DIR) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });
}

function readJsonFile(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(filePath, data) {
  return enqueueWrite(filePath, async () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    await fs.promises.writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8');
    await fs.promises.rename(tempPath, filePath);
  });
}

export function isValidEmail(email) {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function normalizePhoneForWhatsApp(rawPhone, defaultCountryCode = '55') {
  const raw = String(rawPhone ?? '').trim();
  const hasExplicitPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');
  const ddi = String(defaultCountryCode || '55').replace(/\D/g, '') || '55';

  if (!digits) {
    return { raw, digits: '', isValid: false };
  }

  if (!hasExplicitPlus) {
    if (digits.startsWith('00')) {
      digits = digits.slice(2);
    } else if (digits.startsWith('0') && digits.length >= 11) {
      digits = digits.slice(1);
    }

    if ((digits.length === 10 || digits.length === 11) && !digits.startsWith(ddi)) {
      digits = `${ddi}${digits}`;
    }
  }

  const isValid = digits.length >= 10 && digits.length <= 15;
  return { raw, digits, isValid };
}

function normalizePhoneEntries(rawPhones, defaultCountryCode = '55') {
  if (!Array.isArray(rawPhones)) return [];
  const entries = [];
  const seenDigits = new Set();

  for (const item of rawPhones) {
    const numeroRaw = typeof item === 'string' ? item : item?.numero ?? item?.phone ?? '';
    const rotuloRaw = typeof item === 'object' && item !== null ? item?.rotulo ?? item?.label ?? '' : '';
    const numero = String(numeroRaw).trim();
    if (!numero) continue;

    const normalized = normalizePhoneForWhatsApp(numero, defaultCountryCode);
    if (!normalized.isValid) {
      throw new Error(`Telefone inválido: "${numero}". Informe DDD + número (ex: (31) 99999-8888).`);
    }

    if (seenDigits.has(normalized.digits)) continue;
    seenDigits.add(normalized.digits);

    entries.push({
      id: (typeof item === 'object' && item?.id) || crypto.randomUUID(),
      numero,
      whatsapp: normalized.digits,
      rotulo: String(rotuloRaw || '').trim(),
    });
  }
  return entries;
}

function normalizeEmailEntries(rawEmails) {
  if (!Array.isArray(rawEmails)) return [];
  const entries = [];
  const seenAddresses = new Set();

  for (const item of rawEmails) {
    const enderecoRaw = typeof item === 'string' ? item : item?.endereco ?? item?.email ?? '';
    const rotuloRaw = typeof item === 'object' && item !== null ? item?.rotulo ?? item?.label ?? '' : '';
    const endereco = String(enderecoRaw).trim().toLowerCase();
    if (!endereco) continue;

    if (!isValidEmail(endereco)) {
      throw new Error(`E-mail inválido: "${endereco}".`);
    }

    if (seenAddresses.has(endereco)) continue;
    seenAddresses.add(endereco);

    entries.push({
      id: (typeof item === 'object' && item?.id) || crypto.randomUUID(),
      endereco,
      rotulo: String(rotuloRaw || '').trim(),
    });
  }
  return entries;
}

export function sanitizeRepresentanteInput(payload, defaultCountryCode = '55') {
  const nome = String(payload?.nome ?? '').trim();
  if (!nome) {
    throw new Error('O nome do representante é obrigatório.');
  }

  const telefones = normalizePhoneEntries(payload?.telefones, defaultCountryCode);
  const emails = normalizeEmailEntries(payload?.emails);

  if (telefones.length === 0 && emails.length === 0) {
    throw new Error('Informe pelo menos um telefone ou um e-mail para o representante.');
  }

  return {
    nome,
    regiao: String(payload?.regiao ?? '').trim(),
    observacoes: String(payload?.observacoes ?? '').trim(),
    ativo: payload?.ativo !== false,
    telefones,
    emails,
  };
}

export function createStorage(dataDir = DEFAULT_DATA_DIR) {
  const repsPath = path.join(dataDir, 'representantes.json');
  const templatePath = path.join(dataDir, 'template.json');
  const dispatchesPath = path.join(dataDir, 'envios.json');

  function listRepresentantes() {
    const list = readJsonFile(repsPath, []);
    return Array.isArray(list) ? list : [];
  }

  function getRepresentante(id) {
    return listRepresentantes().find((rep) => rep.id === id) || null;
  }

  async function createRepresentante(payload, defaultCountryCode = '55') {
    const clean = sanitizeRepresentanteInput(payload, defaultCountryCode);
    const now = new Date().toISOString();
    const record = {
      id: crypto.randomUUID(),
      ...clean,
      criadoEm: now,
      atualizadoEm: now,
    };
    const all = listRepresentantes();
    all.push(record);
    all.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
    await writeJsonAtomic(repsPath, all);
    return record;
  }

  async function updateRepresentante(id, payload, defaultCountryCode = '55') {
    const all = listRepresentantes();
    const index = all.findIndex((rep) => rep.id === id);
    if (index === -1) return null;

    const clean = sanitizeRepresentanteInput(payload, defaultCountryCode);
    const updated = {
      ...all[index],
      ...clean,
      id,
      criadoEm: all[index].criadoEm,
      atualizadoEm: new Date().toISOString(),
    };
    all[index] = updated;
    all.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
    await writeJsonAtomic(repsPath, all);
    return updated;
  }

  async function deleteRepresentante(id) {
    const all = listRepresentantes();
    const filtered = all.filter((rep) => rep.id !== id);
    if (filtered.length === all.length) return false;
    await writeJsonAtomic(repsPath, filtered);
    return true;
  }

  function getTemplate() {
    const stored = readJsonFile(templatePath, {});
    return {
      subject: typeof stored.subject === 'string' && stored.subject ? stored.subject : DEFAULT_TEMPLATE.subject,
      emailBody:
        typeof stored.emailBody === 'string' && stored.emailBody
          ? stored.emailBody
          : DEFAULT_TEMPLATE.emailBody,
      whatsappCaption:
        typeof stored.whatsappCaption === 'string'
          ? stored.whatsappCaption
          : DEFAULT_TEMPLATE.whatsappCaption,
    };
  }

  async function saveTemplate(template) {
    const current = getTemplate();
    const next = {
      subject: String(template?.subject ?? current.subject).trim() || DEFAULT_TEMPLATE.subject,
      emailBody: String(template?.emailBody ?? current.emailBody),
      whatsappCaption: String(template?.whatsappCaption ?? current.whatsappCaption),
    };
    await writeJsonAtomic(templatePath, next);
    return next;
  }

  function listDispatches() {
    const list = readJsonFile(dispatchesPath, []);
    return Array.isArray(list) ? list : [];
  }

  function getDispatch(id) {
    return listDispatches().find((d) => d.id === id) || null;
  }

  async function saveDispatch(dispatchRecord) {
    const all = listDispatches();
    const index = all.findIndex((d) => d.id === dispatchRecord.id);
    if (index >= 0) {
      all[index] = dispatchRecord;
    } else {
      all.unshift(dispatchRecord);
    }
    const trimmed = all.slice(0, 100);
    await writeJsonAtomic(dispatchesPath, trimmed);
    return dispatchRecord;
  }

  return {
    listRepresentantes,
    getRepresentante,
    createRepresentante,
    updateRepresentante,
    deleteRepresentante,
    getTemplate,
    saveTemplate,
    listDispatches,
    getDispatch,
    saveDispatch,
  };
}
