const INLINE_ATTACHMENT_LIMIT_BYTES = 3 * 1024 * 1024;
const UPLOAD_CHUNK_SIZE_BYTES = 3 * 1024 * 1024;

let cachedToken = {
  cacheKey: '',
  accessToken: '',
  expiresAtMs: 0,
};

export function clearGraphTokenCache() {
  cachedToken = { cacheKey: '', accessToken: '', expiresAtMs: 0 };
}

export function decodeJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = Buffer.from(padded, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function validateGraphConfig(graphCfg) {
  if (!graphCfg?.tenantId) throw new Error('GRAPH_TENANT_ID não configurado.');
  if (!graphCfg?.clientId) throw new Error('GRAPH_CLIENT_ID não configurado.');
  if (!graphCfg?.clientSecret) throw new Error('GRAPH_CLIENT_SECRET não configurado.');
  if (!graphCfg?.tokenUrl) throw new Error('GRAPH_TOKEN_URL não configurado.');
  if (!graphCfg?.sendMailbox) throw new Error('GRAPH_SEND_MAILBOX não configurado.');
}

async function parseErrorResponse(res) {
  const text = await res.text();
  try {
    const data = JSON.parse(text);
    const msg =
      data?.error_description ||
      data?.error?.message ||
      data?.message ||
      (typeof data?.error === 'string' ? data.error : null);
    return msg || text || `HTTP ${res.status}`;
  } catch {
    return text || `HTTP ${res.status}`;
  }
}

export async function getGraphAccessToken(config, { forceRefresh = false, fetchFn = globalThis.fetch } = {}) {
  const graphCfg = config?.graph;
  validateGraphConfig(graphCfg);

  const cacheKey = [
    graphCfg.tenantId,
    graphCfg.clientId,
    graphCfg.clientSecret,
    graphCfg.scope,
    graphCfg.tokenUrl,
  ].join('|');

  const now = Date.now();
  if (
    !forceRefresh &&
    cachedToken.cacheKey === cacheKey &&
    cachedToken.accessToken &&
    cachedToken.expiresAtMs - 120_000 > now
  ) {
    return cachedToken.accessToken;
  }

  const body = new URLSearchParams({
    client_id: graphCfg.clientId,
    client_secret: graphCfg.clientSecret,
    scope: graphCfg.scope || 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });

  const res = await fetchFn(graphCfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    const errDetail = await parseErrorResponse(res);
    throw new Error(`Falha ao autenticar no Microsoft Graph (${res.status}): ${errDetail}`);
  }

  const data = await res.json();
  if (!data?.access_token) {
    throw new Error('Microsoft Graph não retornou access_token.');
  }

  const expiresInSec = Number(data.expires_in) || 3599;
  cachedToken = {
    cacheKey,
    accessToken: data.access_token,
    expiresAtMs: now + expiresInSec * 1000,
  };

  return data.access_token;
}

export async function testGraphConnection(config, { fetchFn = globalThis.fetch } = {}) {
  const token = await getGraphAccessToken(config, { forceRefresh: true, fetchFn });
  const claims = decodeJwtPayload(token) || {};
  const roles = Array.isArray(claims.roles) ? claims.roles : [];
  const hasMailSend = roles.includes('Mail.Send');

  return {
    ok: true,
    mailbox: config.graph.sendMailbox,
    tenantId: claims.tid || config.graph.tenantId,
    appName: claims.app_displayname || claims.appid || config.graph.clientId,
    roles,
    hasMailSend,
    expiresAt: claims.exp ? new Date(claims.exp * 1000).toISOString() : null,
    warning: hasMailSend
      ? null
      : 'Token obtido, mas a permissão de aplicativo Mail.Send não apareceu nas roles do token. Verifique as permissões no Azure AD/Entra ID.',
  };
}

async function fetchWithRetry429(url, options, fetchFn) {
  let res = await fetchFn(url, options);
  if (res.status === 429) {
    const retryAfterSec = Math.min(Number.parseInt(res.headers.get('retry-after') || '5', 10) || 5, 15);
    await new Promise((resolve) => setTimeout(resolve, retryAfterSec * 1000));
    res = await fetchFn(url, options);
  }
  return res;
}

async function sendLargeAttachmentViaDraft(
  { apiBase, mailbox, token, messagePayload, attachment },
  fetchFn
) {
  const createDraftRes = await fetchWithRetry429(
    `${apiBase}/users/${encodeURIComponent(mailbox)}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(messagePayload),
    },
    fetchFn
  );

  if (!createDraftRes.ok) {
    throw new Error(`Falha ao criar rascunho no Graph (${createDraftRes.status}): ${await parseErrorResponse(createDraftRes)}`);
  }

  const draft = await createDraftRes.json();
  const messageId = draft.id;

  try {
    const sessionRes = await fetchWithRetry429(
      `${apiBase}/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(messageId)}/attachments/createUploadSession`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          AttachmentItem: {
            attachmentType: 'file',
            name: attachment.fileName,
            size: attachment.buffer.length,
          },
        }),
      },
      fetchFn
    );

    if (!sessionRes.ok) {
      throw new Error(`Falha ao criar upload session (${sessionRes.status}): ${await parseErrorResponse(sessionRes)}`);
    }

    const session = await sessionRes.json();
    const uploadUrl = session.uploadUrl;
    const total = attachment.buffer.length;

    for (let offset = 0; offset < total; offset += UPLOAD_CHUNK_SIZE_BYTES) {
      const end = Math.min(offset + UPLOAD_CHUNK_SIZE_BYTES, total);
      const chunk = attachment.buffer.subarray(offset, end);

      const chunkRes = await fetchFn(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${offset}-${end - 1}/${total}`,
          'Content-Type': 'application/octet-stream',
        },
        body: chunk,
      });

      if (!chunkRes.ok && chunkRes.status !== 201 && chunkRes.status !== 200) {
        throw new Error(`Falha no upload do anexo (${chunkRes.status}): ${await parseErrorResponse(chunkRes)}`);
      }
    }

    const sendRes = await fetchWithRetry429(
      `${apiBase}/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(messageId)}/send`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
      fetchFn
    );

    if (!sendRes.ok) {
      throw new Error(`Falha ao enviar mensagem (${sendRes.status}): ${await parseErrorResponse(sendRes)}`);
    }
  } catch (err) {
    // Cleanup orphan draft silently
    try {
      await fetchFn(
        `${apiBase}/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(messageId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
    } catch {
      // ignore cleanup failures
    }
    throw err;
  }
}

export async function sendGraphMail(
  config,
  { to, subject, htmlBody, attachment = null },
  { fetchFn = globalThis.fetch } = {}
) {
  const recipients = (Array.isArray(to) ? to : [to])
    .map((addr) => String(addr || '').trim())
    .filter(Boolean);

  if (recipients.length === 0) {
    throw new Error('Nenhum destinatário de e-mail informado.');
  }

  const token = await getGraphAccessToken(config, { fetchFn });
  const apiBase = config.graph.api || 'https://graph.microsoft.com/v1.0';
  const mailbox = config.graph.sendMailbox;

  const baseMessage = {
    subject: String(subject || 'Planilha Atualizada'),
    body: {
      contentType: 'HTML',
      content: String(htmlBody || ''),
    },
    toRecipients: recipients.map((address) => ({
      emailAddress: { address },
    })),
  };

  if (attachment && attachment.buffer?.length > INLINE_ATTACHMENT_LIMIT_BYTES) {
    await sendLargeAttachmentViaDraft(
      { apiBase, mailbox, token, messagePayload: baseMessage, attachment },
      fetchFn
    );
    return { ok: true, mode: 'uploadSession', recipients };
  }

  if (attachment && attachment.buffer?.length) {
    baseMessage.attachments = [
      {
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: attachment.fileName,
        contentType: attachment.mimeType || 'application/octet-stream',
        contentBytes: attachment.buffer.toString('base64'),
      },
    ];
  }

  const res = await fetchWithRetry429(
    `${apiBase}/users/${encodeURIComponent(mailbox)}/sendMail`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: baseMessage,
        saveToSentItems: true,
      }),
    },
    fetchFn
  );

  if (!res.ok) {
    const detail = await parseErrorResponse(res);
    throw new Error(`Erro Graph sendMail (${res.status}): ${detail}`);
  }

  return { ok: true, mode: 'sendMail', recipients };
}
