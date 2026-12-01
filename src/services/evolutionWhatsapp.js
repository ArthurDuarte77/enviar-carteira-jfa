import { normalizePhoneForWhatsApp } from '../storage.js';

function validateEvolutionConfig(evoCfg) {
  if (!evoCfg?.apiUrl) throw new Error('URL da Evolution API não configurada.');
  if (!evoCfg?.apiKey) throw new Error('API Key da Evolution API não configurada.');
  if (!evoCfg?.instance) throw new Error('Instância da Evolution API não configurada.');
}

function buildEvolutionUrl(baseUrl, pathSuffix) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  const cleanSuffix = pathSuffix.startsWith('/') ? pathSuffix : `/${pathSuffix}`;
  return `${cleanBase}${cleanSuffix}`;
}

async function parseEvolutionError(res) {
  const text = await res.text();
  try {
    const data = JSON.parse(text);
    const nested = data?.response?.message;
    if (Array.isArray(nested)) return nested.join('; ');
    if (typeof nested === 'string') return nested;
    return data?.message || data?.error || text || `HTTP ${res.status}`;
  } catch {
    return text || `HTTP ${res.status}`;
  }
}

export async function testEvolutionConnection(config, { fetchFn = globalThis.fetch } = {}) {
  const evoCfg = config?.evolution;
  validateEvolutionConfig(evoCfg);

  const url = buildEvolutionUrl(
    evoCfg.apiUrl,
    `/instance/connectionState/${encodeURIComponent(evoCfg.instance)}`
  );

  const res = await fetchFn(url, {
    method: 'GET',
    headers: {
      apikey: evoCfg.apiKey,
    },
  });

  if (!res.ok) {
    throw new Error(`Evolution API retornou erro (${res.status}): ${await parseEvolutionError(res)}`);
  }

  const data = await res.json();
  const state = data?.instance?.state || data?.state || 'unknown';

  return {
    ok: true,
    instance: evoCfg.instance,
    state,
    connected: state === 'open',
    raw: data,
  };
}

export async function sendEvolutionText(
  config,
  { number, text },
  { fetchFn = globalThis.fetch } = {}
) {
  const evoCfg = config?.evolution;
  validateEvolutionConfig(evoCfg);

  const normalized = normalizePhoneForWhatsApp(number, config?.defaultCountryCode || '55');
  if (!normalized.isValid) {
    throw new Error(`Número de telefone inválido para WhatsApp: "${number}".`);
  }

  const url = buildEvolutionUrl(
    evoCfg.apiUrl,
    `/message/sendText/${encodeURIComponent(evoCfg.instance)}`
  );

  const payload =
    evoCfg.apiVersion === 'v1'
      ? {
          number: normalized.digits,
          options: { delay: 800, presence: 'composing' },
          textMessage: { text: String(text || '') },
        }
      : {
          number: normalized.digits,
          text: String(text || ''),
          delay: 800,
        };

  const res = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: evoCfg.apiKey,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw new Error(`Erro Evolution sendText (${res.status}): ${await parseEvolutionError(res)}`);
  }

  const data = await res.json().catch(() => ({}));
  return { ok: true, number: normalized.digits, data };
}

export async function sendEvolutionDocument(
  config,
  { number, buffer, fileName, mimeType, caption },
  { fetchFn = globalThis.fetch } = {}
) {
  const evoCfg = config?.evolution;
  validateEvolutionConfig(evoCfg);

  const normalized = normalizePhoneForWhatsApp(number, config?.defaultCountryCode || '55');
  if (!normalized.isValid) {
    throw new Error(`Número de telefone inválido para WhatsApp: "${number}".`);
  }

  if (!buffer || buffer.length === 0) {
    throw new Error('Arquivo vazio ou ausente para envio via WhatsApp.');
  }

  const url = buildEvolutionUrl(
    evoCfg.apiUrl,
    `/message/sendMedia/${encodeURIComponent(evoCfg.instance)}`
  );

  const base64Media = buffer.toString('base64');
  const resolvedMime = mimeType || 'application/octet-stream';

  const payload =
    evoCfg.apiVersion === 'v1'
      ? {
          number: normalized.digits,
          options: { delay: 1000, presence: 'composing' },
          mediaMessage: {
            mediatype: 'document',
            mimetype: resolvedMime,
            fileName,
            caption: caption || '',
            media: base64Media,
          },
        }
      : {
          number: normalized.digits,
          mediatype: 'document',
          mimetype: resolvedMime,
          caption: caption || '',
          media: base64Media,
          fileName,
          delay: 1000,
        };

  const res = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: evoCfg.apiKey,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw new Error(`Erro Evolution sendMedia (${res.status}): ${await parseEvolutionError(res)}`);
  }

  const data = await res.json().catch(() => ({}));
  return { ok: true, number: normalized.digits, data };
}
