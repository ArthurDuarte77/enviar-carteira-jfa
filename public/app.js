const state = {
  representantes: [],
  config: null,
  template: null,
  selectedFile: null,
  customRecipientIds: new Set(),
  lastFocusedInput: null,
  activeJobId: null,
  eventSource: null,
  pollTimer: null,
};

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pt-BR');
}

function normalizeWhatsAppPreview(rawPhone, ddi = '55') {
  const raw = String(rawPhone || '').trim();
  if (!raw) return { digits: '', isValid: false };
  const hasPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');
  if (!hasPlus) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.startsWith('0') && digits.length >= 11) digits = digits.slice(1);
    if ((digits.length === 10 || digits.length === 11) && !digits.startsWith(ddi)) {
      digits = `${ddi}${digits}`;
    }
  }
  return { digits, isValid: digits.length >= 10 && digits.length <= 15 };
}

function showToast(msg, type = 'info') {
  const box = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type === 'ok' ? 'ok' : type === 'err' ? 'err' : ''}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return data;
}

// ---- Navegação por Abas ----
function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  if (tabName === 'historico') {
    loadHistory().catch((e) => showToast(e.message, 'err'));
  }
}

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

['pill-graph', 'pill-evolution'].forEach((id) => {
  const el = $(id);
  el.style.cursor = 'pointer';
  el.title = 'Abrir Configurações';
  el.addEventListener('click', () => switchTab('config'));
});

// ---- Carga Inicial ----
async function refreshAll() {
  const [repsRes, cfgRes, tplRes] = await Promise.all([
    apiJson('/api/representantes'),
    apiJson('/api/config'),
    apiJson('/api/template'),
  ]);
  state.representantes = repsRes.representantes || [];
  state.config = cfgRes.config;
  state.template = tplRes.template;

  // Inicializa seleção personalizada com todos os ativos
  if (state.customRecipientIds.size === 0) {
    state.representantes
      .filter((r) => r.ativo !== false)
      .forEach((r) => state.customRecipientIds.add(r.id));
  }

  renderConfig();
  renderRepresentantes();
  renderTemplateFields();
  renderDispatchSummary();
}

function renderTemplateFields() {
  if (!state.template) return;
  if (!$('input-assunto').value) $('input-assunto').value = state.template.subject || '';
  if (!$('input-email-body').value) $('input-email-body').value = state.template.emailBody || '';
  if (!$('input-whatsapp-caption').value) {
    $('input-whatsapp-caption').value = state.template.whatsappCaption || '';
  }
}

// ---- Status & Configurações ----
function renderConfig() {
  const cfg = state.config;
  if (!cfg) return;

  const pillGraph = $('pill-graph');
  const pillEvo = $('pill-evolution');
  const cfgGraphBadge = $('cfg-graph-badge');
  const cfgEvoBadge = $('cfg-evo-badge');

  if (cfg.graph.configured) {
    pillGraph.textContent = `E-mail: ${cfg.graph.sendMailbox}`;
    pillGraph.className = 'pill pill-ok';
    cfgGraphBadge.textContent = 'Configurado';
    cfgGraphBadge.className = 'pill pill-ok';
  } else {
    pillGraph.textContent = 'E-mail: não configurado';
    pillGraph.className = 'pill pill-warn';
    cfgGraphBadge.textContent = 'Incompleto';
    cfgGraphBadge.className = 'pill pill-warn';
  }

  if (cfg.evolution.configured) {
    pillEvo.textContent = `WhatsApp: ${cfg.evolution.instance}`;
    pillEvo.className = 'pill pill-ok';
    cfgEvoBadge.textContent = 'Configurado';
    cfgEvoBadge.className = 'pill pill-ok';
  } else {
    pillEvo.textContent = 'WhatsApp: configurar Evolution';
    pillEvo.className = 'pill pill-warn';
    cfgEvoBadge.textContent = 'Pendente';
    cfgEvoBadge.className = 'pill pill-warn';
  }

  $('lbl-graph-mailbox').textContent = cfg.graph.sendMailbox
    ? `Remetente: ${cfg.graph.sendMailbox}`
    : 'Remetente não configurado';

  $('lbl-evo-instance').textContent = cfg.evolution.configured
    ? `Instância: ${cfg.evolution.instance} (${cfg.evolution.apiVersion})`
    : 'Configuração pendente (acesse Configurações)';

  // Form Graph
  $('cfg-graph-mailbox').value = cfg.graph.sendMailbox || '';
  $('cfg-graph-tenant').value = cfg.graph.tenantId || '';
  $('cfg-graph-client').value = cfg.graph.clientId || '';
  $('cfg-graph-secret').value = '';
  $('cfg-graph-secret-status').textContent = cfg.graph.hasClientSecret
    ? `Salvo (${cfg.graph.clientSecretMasked})`
    : 'Não configurado';
  $('cfg-graph-secret-status').classList.toggle('missing', !cfg.graph.hasClientSecret);
  $('cfg-graph-scope').value = cfg.graph.scope || '';
  $('cfg-graph-api').value = cfg.graph.api || '';
  $('cfg-graph-token-url').value = cfg.graph.tokenUrl || '';

  // Form Evolution
  $('cfg-evo-url').value = cfg.evolution.apiUrl || '';
  $('cfg-evo-instance').value = cfg.evolution.instance || '';
  $('cfg-evo-version').value = cfg.evolution.apiVersion || 'v2';
  $('cfg-evo-apikey').value = '';
  $('cfg-evo-key-status').textContent = cfg.evolution.hasApiKey
    ? `Salva (${cfg.evolution.apiKeyMasked})`
    : 'Não configurada';
  $('cfg-evo-key-status').classList.toggle('missing', !cfg.evolution.hasApiKey);
  $('cfg-evo-delay').value = cfg.evolution.delayMs ?? 2500;
  $('cfg-country-code').value = cfg.defaultCountryCode || '55';

  updateReadinessState();
}

$('form-config-graph').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const payload = {
      GRAPH_SEND_MAILBOX: $('cfg-graph-mailbox').value,
      GRAPH_TENANT_ID: $('cfg-graph-tenant').value,
      GRAPH_CLIENT_ID: $('cfg-graph-client').value,
      GRAPH_CLIENT_SECRET: $('cfg-graph-secret').value,
      GRAPH_SCOPE: $('cfg-graph-scope').value,
      GRAPH_API: $('cfg-graph-api').value,
      GRAPH_TOKEN_URL: $('cfg-graph-token-url').value,
    };
    const res = await apiJson('/api/config', { method: 'POST', body: JSON.stringify(payload) });
    state.config = res.config;
    renderConfig();
    showToast('Configurações do Microsoft Graph salvas.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

$('form-config-evolution').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const payload = {
      EVOLUTION_API_URL: $('cfg-evo-url').value,
      EVOLUTION_INSTANCE: $('cfg-evo-instance').value,
      EVOLUTION_API_VERSION: $('cfg-evo-version').value,
      EVOLUTION_API_KEY: $('cfg-evo-apikey').value,
      EVOLUTION_DELAY_MS: $('cfg-evo-delay').value,
      DEFAULT_COUNTRY_CODE: $('cfg-country-code').value,
    };
    const res = await apiJson('/api/config', { method: 'POST', body: JSON.stringify(payload) });
    state.config = res.config;
    renderConfig();
    showToast('Configurações da Evolution API salvas.', 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

function showTestBox(el, ok, html) {
  el.classList.remove('hidden', 'ok', 'err');
  el.classList.add(ok ? 'ok' : 'err');
  el.innerHTML = html;
}

$('btn-test-graph').addEventListener('click', async () => {
  const box = $('graph-test-result');
  try {
    showTestBox(box, true, 'Testando autenticação no Microsoft Graph…');
    const res = await apiJson('/api/config/test-graph', { method: 'POST' });
    const rolesTxt = res.roles?.length ? res.roles.join(', ') : 'nenhuma role listada';
    showTestBox(
      box,
      true,
      `<strong>Conexão autenticada!</strong><br>Caixa: <code>${esc(res.mailbox)}</code><br>Permissões (roles): <code>${esc(rolesTxt)}</code>${res.warning ? `<br><br><em>Aviso: ${esc(res.warning)}</em>` : ''}`
    );
  } catch (err) {
    showTestBox(box, false, `<strong>Falha:</strong> ${esc(err.message)}`);
  }
});

$('btn-send-test-email').addEventListener('click', async () => {
  const to = $('input-test-email').value.trim();
  const box = $('graph-test-result');
  try {
    showTestBox(box, true, 'Enviando e-mail de teste…');
    await apiJson('/api/config/test-graph-send', {
      method: 'POST',
      body: JSON.stringify({ to }),
    });
    showTestBox(box, true, `E-mail de teste enviado com sucesso para <strong>${esc(to)}</strong>.`);
  } catch (err) {
    showTestBox(box, false, `<strong>Erro ao enviar:</strong> ${esc(err.message)}`);
  }
});

$('btn-test-evolution').addEventListener('click', async () => {
  const box = $('evolution-test-result');
  try {
    showTestBox(box, true, 'Consultando instância na Evolution API…');
    const res = await apiJson('/api/config/test-evolution', { method: 'POST' });
    const statusLabel = res.connected ? 'Conectado (open)' : `Estado: ${res.state}`;
    showTestBox(
      box,
      res.connected,
      `<strong>Instância ${esc(res.instance)}:</strong> ${esc(statusLabel)}`
    );
  } catch (err) {
    showTestBox(box, false, `<strong>Falha:</strong> ${esc(err.message)}`);
  }
});

$('btn-send-test-whatsapp').addEventListener('click', async () => {
  const number = $('input-test-whatsapp').value.trim();
  const box = $('evolution-test-result');
  try {
    showTestBox(box, true, 'Enviando mensagem de teste no WhatsApp…');
    const res = await apiJson('/api/config/test-evolution-send', {
      method: 'POST',
      body: JSON.stringify({ number }),
    });
    showTestBox(
      box,
      true,
      `Mensagem enviada para <strong>${esc(res.number)}</strong>.`
    );
  } catch (err) {
    showTestBox(box, false, `<strong>Erro ao enviar:</strong> ${esc(err.message)}`);
  }
});

// ---- Seleção de Planilha & Envio ----
const dropzone = $('dropzone');
const fileInput = $('planilha-input');

function handleSelectedFile(file) {
  if (!file) return;
  state.selectedFile = file;

  const ext = (file.name.split('.').pop() || 'ARQ').toUpperCase();
  $('file-ext-badge').textContent = ext.slice(0, 5);
  $('file-name').textContent = file.name;
  $('file-size').textContent = `${formatBytes(file.size)} · Modificado em ${new Date(file.lastModified).toLocaleDateString('pt-BR')}`;

  $('dropzone-empty').classList.add('hidden');
  $('file-selected').classList.remove('hidden');

  if (file.name.toLowerCase().endsWith('.csv')) {
    const reader = new FileReader();
    reader.onload = () => renderCsvPreview(String(reader.result || ''));
    reader.readAsText(file.slice(0, 16 * 1024), 'utf-8');
  } else {
    $('csv-preview').classList.add('hidden');
  }

  updateReadinessState();
}

function renderCsvPreview(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 6);
  if (lines.length === 0) {
    $('csv-preview').classList.add('hidden');
    return;
  }
  const delimiter = lines[0].includes(';') ? ';' : ',';
  const rows = lines.map((line) => line.split(delimiter));
  const head = rows[0] || [];
  const body = rows.slice(1);

  let html = '<table class="data-table"><thead><tr>';
  head.forEach((cell) => {
    html += `<th>${esc(cell.trim())}</th>`;
  });
  html += '</tr></thead><tbody>';
  body.forEach((row) => {
    html += '<tr>';
    head.forEach((_, idx) => {
      html += `<td>${esc((row[idx] || '').trim())}</td>`;
    });
    html += '</tr>';
  });
  html += '</tbody></table>';

  $('csv-preview-table').innerHTML = html;
  $('csv-preview').classList.remove('hidden');
}

dropzone.addEventListener('click', (e) => {
  if (e.target.id === 'btn-change-file') return;
  fileInput.click();
});
$('btn-change-file').addEventListener('click', (e) => {
  e.stopPropagation();
  fileInput.click();
});
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) handleSelectedFile(fileInput.files[0]);
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('drag-over');
});
dropzone.addEventListener('dragleave', () => {
  dropzone.classList.remove('drag-over');
});
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag-over');
  if (e.dataTransfer?.files?.[0]) handleSelectedFile(e.dataTransfer.files[0]);
});

// Variáveis nos campos de texto
['input-assunto', 'input-email-body', 'input-whatsapp-caption'].forEach((id) => {
  $(id).addEventListener('focus', () => {
    state.lastFocusedInput = $(id);
  });
});

document.querySelectorAll('.chip-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = state.lastFocusedInput || $('input-email-body');
    const token = btn.dataset.var;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    target.value = target.value.slice(0, start) + token + target.value.slice(end);
    target.focus();
    target.setSelectionRange(start + token.length, start + token.length);
  });
});

// Canais & Destinatários
$('chk-canal-email').addEventListener('change', () => {
  $('group-email-fields').classList.toggle('hidden', !$('chk-canal-email').checked);
  updateReadinessState();
});
$('chk-canal-whatsapp').addEventListener('change', () => {
  $('group-whatsapp-fields').classList.toggle('hidden', !$('chk-canal-whatsapp').checked);
  updateReadinessState();
});

document.querySelectorAll('input[name="recipient-mode"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    const isCustom = radio.value === 'custom' && radio.checked;
    $('custom-recipients-box').classList.toggle('hidden', !isCustom);
    renderCustomRecipientsList();
    renderDispatchSummary();
  });
});

$('custom-rec-search').addEventListener('input', renderCustomRecipientsList);

$('btn-rec-select-all').addEventListener('click', () => {
  state.representantes.forEach((r) => state.customRecipientIds.add(r.id));
  renderCustomRecipientsList();
  renderDispatchSummary();
});

$('btn-rec-clear-all').addEventListener('click', () => {
  state.customRecipientIds.clear();
  renderCustomRecipientsList();
  renderDispatchSummary();
});

function getSelectedRecipients() {
  const mode = document.querySelector('input[name="recipient-mode"]:checked')?.value || 'all';
  if (mode === 'all') {
    return state.representantes.filter((r) => r.ativo !== false);
  }
  return state.representantes.filter((r) => state.customRecipientIds.has(r.id));
}

function renderCustomRecipientsList() {
  const listEl = $('custom-rec-list');
  const query = $('custom-rec-search').value.trim().toLowerCase();
  const filtered = state.representantes.filter((r) => {
    if (!query) return true;
    return (
      r.nome.toLowerCase().includes(query) ||
      (r.regiao || '').toLowerCase().includes(query)
    );
  });

  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="card-desc">Nenhum representante encontrado.</div>';
    return;
  }

  listEl.innerHTML = filtered
    .map((rep) => {
      const checked = state.customRecipientIds.has(rep.id) ? 'checked' : '';
      return `
        <label class="custom-rec-item">
          <input type="checkbox" data-rec-id="${esc(rep.id)}" ${checked}>
          <span>${esc(rep.nome)}</span>
          <small>${rep.emails.length} e-mail · ${rep.telefones.length} tel</small>
        </label>
      `;
    })
    .join('');

  listEl.querySelectorAll('input[type="checkbox"]').forEach((chk) => {
    chk.addEventListener('change', () => {
      const id = chk.dataset.recId;
      if (chk.checked) state.customRecipientIds.add(id);
      else state.customRecipientIds.delete(id);
      renderDispatchSummary();
    });
  });
}

function renderDispatchSummary() {
  const selected = getSelectedRecipients();
  const emailsCount = selected.reduce((acc, r) => acc + (r.emails?.length || 0), 0);
  const phonesCount = selected.reduce((acc, r) => acc + (r.telefones?.length || 0), 0);

  $('stat-reps').textContent = selected.length;
  $('stat-emails').textContent = emailsCount;
  $('stat-phones').textContent = phonesCount;
  updateReadinessState();
}

function updateReadinessState() {
  const hintEl = $('send-readiness-hint');
  const btn = $('btn-enviar-planilha');

  const emailOn = $('chk-canal-email').checked;
  const waOn = $('chk-canal-whatsapp').checked;
  const recipients = getSelectedRecipients();

  const issues = [];
  if (!state.selectedFile) issues.push('Selecione uma planilha.');
  if (!emailOn && !waOn) issues.push('Marque pelo menos um canal (E-mail ou WhatsApp).');
  if (recipients.length === 0) issues.push('Cadastre ou selecione pelo menos um representante.');
  if (emailOn && state.config && !state.config.graph.configured) {
    issues.push('Credenciais do E-mail (Graph) incompletas em Configurações (ou desmarque E-mail).');
  }
  if (waOn && state.config && !state.config.evolution.configured) {
    issues.push('WhatsApp (Evolution) não configurado em Configurações (ou desmarque WhatsApp para enviar só por e-mail).');
  }

  if (issues.length > 0) {
    hintEl.textContent = issues[0];
    hintEl.classList.remove('hidden');
    btn.disabled = true;
  } else {
    hintEl.classList.add('hidden');
    btn.disabled = false;
  }
}

// Disparo
$('btn-enviar-planilha').addEventListener('click', async () => {
  const emailOn = $('chk-canal-email').checked;
  const waOn = $('chk-canal-whatsapp').checked;
  const recipients = getSelectedRecipients();

  if (!state.selectedFile || recipients.length === 0 || (!emailOn && !waOn)) return;

  const formData = new FormData();
  formData.append('planilha', state.selectedFile);
  formData.append('fileName', state.selectedFile.name);
  formData.append('canais', JSON.stringify({ email: emailOn, whatsapp: waOn }));
  formData.append(
    'recipientIds',
    JSON.stringify(recipients.map((r) => r.id))
  );
  formData.append('assunto', $('input-assunto').value);
  formData.append('emailBody', $('input-email-body').value);
  formData.append('whatsappCaption', $('input-whatsapp-caption').value);

  const btn = $('btn-enviar-planilha');
  btn.disabled = true;
  btn.textContent = 'Iniciando envio…';

  try {
    const res = await fetch('/api/dispatches', {
      method: 'POST',
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Erro HTTP ${res.status}`);
    }

    showToast('Envio iniciado! Acompanhe o progresso abaixo.', 'ok');
    startLiveMonitoring(data.dispatch);
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    btn.textContent = 'Enviar Planilha para Representantes';
    updateReadinessState();
  }
});

function stopLiveMonitoring() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function startLiveMonitoring(job) {
  stopLiveMonitoring();
  state.activeJobId = job.id;
  renderLiveJob(job);
  $('live-dispatch-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  if (job.status !== 'running') return;

  if (typeof EventSource !== 'undefined') {
    const es = new EventSource(`/api/dispatches/${encodeURIComponent(job.id)}/events`);
    state.eventSource = es;
    es.onmessage = (event) => {
      try {
        const updated = JSON.parse(event.data);
        renderLiveJob(updated);
        if (updated.status !== 'running') {
          stopLiveMonitoring();
        }
      } catch {
        // ignore parse glitch
      }
    };
    es.onerror = () => {
      es.close();
      state.eventSource = null;
      startPollingFallback(job.id);
    };
  } else {
    startPollingFallback(job.id);
  }
}

function startPollingFallback(jobId) {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const res = await apiJson(`/api/dispatches/${encodeURIComponent(jobId)}`);
      renderLiveJob(res.dispatch);
      if (res.dispatch.status !== 'running') {
        stopLiveMonitoring();
      }
    } catch {
      // keep trying
    }
  }, 1500);
}

const STATUS_LABELS = {
  pending: 'Aguardando',
  sending: 'Enviando…',
  sent: 'Enviado',
  failed: 'Falhou',
  skipped: 'Ignorado',
  running: 'Em andamento',
  completed: 'Concluído',
  completed_with_errors: 'Concluído com falhas',
  cancelled: 'Cancelado',
};

function renderDispatchItemsRows(items) {
  return (items || [])
    .map(
      (it) => `
    <tr>
      <td><strong>${esc(it.repNome)}</strong>${it.repRegiao ? `<br><small>${esc(it.repRegiao)}</small>` : ''}</td>
      <td>${it.canal === 'email' ? 'E-mail' : 'WhatsApp'}</td>
      <td>${esc(it.destino)}${it.rotulo ? ` <span class="contact-chip-label">${esc(it.rotulo)}</span>` : ''}</td>
      <td><span class="status-badge status-${esc(it.status)}">${esc(STATUS_LABELS[it.status] || it.status)}</span></td>
      <td>${it.erro ? `<span style="color:var(--danger)">${esc(it.erro)}</span>` : '—'}</td>
    </tr>
  `
    )
    .join('');
}

function renderLiveJob(job) {
  $('live-dispatch-card').classList.remove('hidden');
  const totals = job.totais || {};
  const done = (totals.sent || 0) + (totals.failed || 0) + (totals.skipped || 0);
  const total = totals.total || 0;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  $('live-title').textContent = `Envio: ${job.arquivo?.originalName || 'Planilha'} (${STATUS_LABELS[job.status] || job.status})`;
  $('live-subtitle').textContent = `Iniciado em ${formatDate(job.criadoEm)}${job.finalizadoEm ? ` · Finalizado em ${formatDate(job.finalizadoEm)}` : ''}`;
  $('live-progress-fill').style.width = `${pct}%`;

  $('live-progress-stats').innerHTML = `
    <span><strong>${done}</strong> de <strong>${total}</strong> processados (${pct}%)</span>
    <span style="color:var(--success)">Enviados: <strong>${totals.sent || 0}</strong></span>
    <span style="color:var(--danger)">Falhas: <strong>${totals.failed || 0}</strong></span>
    <span>Ignorados: <strong>${totals.skipped || 0}</strong></span>
  `;

  $('btn-cancel-dispatch').classList.toggle('hidden', job.status !== 'running');
  $('btn-retry-dispatch').classList.toggle(
    'hidden',
    job.status === 'running' || (totals.failed || 0) === 0
  );

  $('live-items-tbody').innerHTML = renderDispatchItemsRows(job.itens);
}

$('btn-cancel-dispatch').addEventListener('click', async () => {
  if (!state.activeJobId) return;
  try {
    await apiJson(`/api/dispatches/${encodeURIComponent(state.activeJobId)}/cancel`, {
      method: 'POST',
    });
    showToast('Cancelamento solicitado.', 'info');
  } catch (err) {
    showToast(err.message, 'err');
  }
});

async function triggerRetry(jobId) {
  try {
    const res = await apiJson(`/api/dispatches/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
    });
    showToast('Reenvio das falhas iniciado!', 'ok');
    switchTab('enviar');
    startLiveMonitoring(res.dispatch);
  } catch (err) {
    showToast(err.message, 'err');
  }
}

$('btn-retry-dispatch').addEventListener('click', () => {
  if (state.activeJobId) triggerRetry(state.activeJobId);
});

// ---- CRUD Representantes ----
$('rep-search').addEventListener('input', renderRepresentantes);
$('rep-filter-status').addEventListener('change', renderRepresentantes);

function renderRepresentantes() {
  $('tab-rep-count').textContent = state.representantes.length;

  const query = $('rep-search').value.trim().toLowerCase();
  const statusFilter = $('rep-filter-status').value;

  const filtered = state.representantes.filter((rep) => {
    if (statusFilter === 'active' && rep.ativo === false) return false;
    if (statusFilter === 'inactive' && rep.ativo !== false) return false;
    if (!query) return true;

    const hay = [
      rep.nome,
      rep.regiao,
      rep.observacoes,
      ...(rep.telefones || []).map((t) => `${t.numero} ${t.rotulo}`),
      ...(rep.emails || []).map((e) => `${e.endereco} ${e.rotulo}`),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(query);
  });

  const emptyEl = $('rep-empty-state');
  const wrapEl = $('rep-table-wrap');

  if (state.representantes.length === 0) {
    emptyEl.classList.remove('hidden');
    wrapEl.classList.add('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  wrapEl.classList.remove('hidden');

  if (filtered.length === 0) {
    $('rep-tbody').innerHTML =
      '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:24px;">Nenhum representante encontrado para este filtro.</td></tr>';
    return;
  }

  $('rep-tbody').innerHTML = filtered
    .map((rep) => {
      const phonesHtml =
        rep.telefones?.length > 0
          ? rep.telefones
              .map(
                (t) =>
                  `<div class="contact-chip"><span>${esc(t.numero)}</span>${t.rotulo ? `<span class="contact-chip-label">${esc(t.rotulo)}</span>` : ''}</div>`
              )
              .join('')
          : '<span style="color:var(--text-muted)">—</span>';

      const emailsHtml =
        rep.emails?.length > 0
          ? rep.emails
              .map(
                (e) =>
                  `<div class="contact-chip"><span>${esc(e.endereco)}</span>${e.rotulo ? `<span class="contact-chip-label">${esc(e.rotulo)}</span>` : ''}</div>`
              )
              .join('')
          : '<span style="color:var(--text-muted)">—</span>';

      const statusBadge =
        rep.ativo !== false
          ? '<span class="status-badge status-active">Ativo</span>'
          : '<span class="status-badge status-inactive">Inativo</span>';

      return `
        <tr>
          <td>
            <strong>${esc(rep.nome)}</strong>
            ${rep.regiao ? `<div style="font-size:12px;color:var(--text-muted)">${esc(rep.regiao)}</div>` : ''}
            ${rep.observacoes ? `<div style="font-size:11.5px;color:var(--text-muted)">${esc(rep.observacoes)}</div>` : ''}
          </td>
          <td><div class="contact-badges">${phonesHtml}</div></td>
          <td><div class="contact-badges">${emailsHtml}</div></td>
          <td>${statusBadge}</td>
          <td class="text-right">
            <div class="row-actions">
              <button type="button" class="btn btn-secondary btn-xs" data-action="edit" data-id="${esc(rep.id)}">Editar</button>
              <button type="button" class="btn btn-danger-ghost btn-xs" data-action="delete" data-id="${esc(rep.id)}">Excluir</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  $('rep-tbody').querySelectorAll('button[data-action]').forEach((btn) => {
    const id = btn.dataset.id;
    const action = btn.dataset.action;
    btn.addEventListener('click', () => {
      if (action === 'edit') {
        const rep = state.representantes.find((r) => r.id === id);
        if (rep) openRepModal(rep);
      } else if (action === 'delete') {
        handleDeleteRep(id);
      }
    });
  });

  renderCustomRecipientsList();
  renderDispatchSummary();
}

async function handleDeleteRep(id) {
  const rep = state.representantes.find((r) => r.id === id);
  if (!rep) return;
  if (!confirm(`Deseja realmente excluir o representante "${rep.nome}"?`)) return;

  try {
    await apiJson(`/api/representantes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.customRecipientIds.delete(id);
    showToast('Representante removido.', 'ok');
    await refreshRepresentantesOnly();
  } catch (err) {
    showToast(err.message, 'err');
  }
}

async function refreshRepresentantesOnly() {
  const res = await apiJson('/api/representantes');
  state.representantes = res.representantes || [];
  renderRepresentantes();
}

// Modal Representante (Múltiplos Telefones e E-mails)
function addPhoneRow(numero = '', rotulo = '') {
  const container = $('rep-phones-list');
  const row = document.createElement('div');
  row.className = 'multi-row';
  const ddi = state.config?.defaultCountryCode || '55';

  row.innerHTML = `
    <input type="text" class="phone-input" placeholder="(31) 99999-8888" value="${esc(numero)}">
    <input type="text" class="phone-label-input" placeholder="Rótulo (ex: Principal)" value="${esc(rotulo)}">
    <button type="button" class="btn btn-danger-ghost btn-sm btn-remove-row" title="Remover">×</button>
    <div class="wa-preview"></div>
  `;

  const phoneInput = row.querySelector('.phone-input');
  const preview = row.querySelector('.wa-preview');

  const updatePreview = () => {
    const val = phoneInput.value.trim();
    if (!val) {
      preview.textContent = '';
      preview.classList.remove('invalid');
      return;
    }
    const norm = normalizeWhatsAppPreview(val, ddi);
    if (norm.isValid) {
      preview.textContent = `Formato WhatsApp: ${norm.digits}`;
      preview.classList.remove('invalid');
    } else {
      preview.textContent = 'Número incompleto (informe DDD + número)';
      preview.classList.add('invalid');
    }
  };

  phoneInput.addEventListener('input', updatePreview);
  row.querySelector('.btn-remove-row').addEventListener('click', () => {
    row.remove();
  });

  container.appendChild(row);
  updatePreview();
}

function addEmailRow(endereco = '', rotulo = '') {
  const container = $('rep-emails-list');
  const row = document.createElement('div');
  row.className = 'multi-row';

  row.innerHTML = `
    <input type="email" class="email-input" placeholder="contato@representante.com.br" value="${esc(endereco)}">
    <input type="text" class="email-label-input" placeholder="Rótulo (ex: Comercial)" value="${esc(rotulo)}">
    <button type="button" class="btn btn-danger-ghost btn-sm btn-remove-row" title="Remover">×</button>
  `;

  row.querySelector('.btn-remove-row').addEventListener('click', () => {
    row.remove();
  });

  container.appendChild(row);
}

function openRepModal(rep = null) {
  $('rep-form-error').classList.add('hidden');
  $('rep-phones-list').innerHTML = '';
  $('rep-emails-list').innerHTML = '';

  if (rep) {
    $('modal-rep-title').textContent = 'Editar Representante';
    $('rep-id').value = rep.id;
    $('rep-nome').value = rep.nome || '';
    $('rep-regiao').value = rep.regiao || '';
    $('rep-obs').value = rep.observacoes || '';
    $('rep-ativo').checked = rep.ativo !== false;

    if (rep.telefones?.length) {
      rep.telefones.forEach((t) => addPhoneRow(t.numero, t.rotulo));
    } else {
      addPhoneRow();
    }

    if (rep.emails?.length) {
      rep.emails.forEach((e) => addEmailRow(e.endereco, e.rotulo));
    } else {
      addEmailRow();
    }
  } else {
    $('modal-rep-title').textContent = 'Novo Representante';
    $('rep-id').value = '';
    $('rep-nome').value = '';
    $('rep-regiao').value = '';
    $('rep-obs').value = '';
    $('rep-ativo').checked = true;
    addPhoneRow();
    addEmailRow();
  }

  $('modal-rep').classList.remove('hidden');
  $('rep-nome').focus();
}

function closeRepModal() {
  $('modal-rep').classList.add('hidden');
}

$('btn-new-rep').addEventListener('click', () => openRepModal());
$('btn-empty-new-rep').addEventListener('click', () => openRepModal());
$('btn-close-rep-modal').addEventListener('click', closeRepModal);
$('btn-cancel-rep-modal').addEventListener('click', closeRepModal);
$('btn-add-phone').addEventListener('click', () => addPhoneRow());
$('btn-add-email').addEventListener('click', () => addEmailRow());

$('form-rep').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('rep-form-error');
  errBox.classList.add('hidden');

  const id = $('rep-id').value.trim();
  const telefones = Array.from($('rep-phones-list').querySelectorAll('.multi-row'))
    .map((row) => ({
      numero: row.querySelector('.phone-input').value.trim(),
      rotulo: row.querySelector('.phone-label-input').value.trim(),
    }))
    .filter((t) => t.numero);

  const emails = Array.from($('rep-emails-list').querySelectorAll('.multi-row'))
    .map((row) => ({
      endereco: row.querySelector('.email-input').value.trim(),
      rotulo: row.querySelector('.email-label-input').value.trim(),
    }))
    .filter((em) => em.endereco);

  const payload = {
    nome: $('rep-nome').value.trim(),
    regiao: $('rep-regiao').value.trim(),
    observacoes: $('rep-obs').value.trim(),
    ativo: $('rep-ativo').checked,
    telefones,
    emails,
  };

  try {
    if (id) {
      await apiJson(`/api/representantes/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      showToast('Representante atualizado!', 'ok');
    } else {
      const res = await apiJson('/api/representantes', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.representante?.ativo !== false) {
        state.customRecipientIds.add(res.representante.id);
      }
      showToast('Representante cadastrado!', 'ok');
    }

    closeRepModal();
    await refreshRepresentantesOnly();
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  }
});

// ---- Importar CSV ----
$('btn-import-csv').addEventListener('click', () => {
  $('import-error').classList.add('hidden');
  $('modal-import').classList.remove('hidden');
});
$('btn-close-import-modal').addEventListener('click', () => $('modal-import').classList.add('hidden'));
$('btn-cancel-import-modal').addEventListener('click', () => $('modal-import').classList.add('hidden'));

$('btn-confirm-import').addEventListener('click', async () => {
  const errBox = $('import-error');
  errBox.classList.add('hidden');
  const raw = $('import-csv-text').value.trim();
  if (!raw) {
    errBox.textContent = 'Cole ao menos uma linha para importar.';
    errBox.classList.remove('hidden');
    return;
  }

  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const items = lines.map((line) => {
    const sep = line.includes(';') ? ';' : ',';
    const [nome = '', regiao = '', phonesRaw = '', emailsRaw = ''] = line.split(sep);
    return {
      nome: nome.trim(),
      regiao: regiao.trim(),
      ativo: true,
      telefones: phonesRaw
        .split('|')
        .map((p) => p.trim())
        .filter(Boolean),
      emails: emailsRaw
        .split('|')
        .map((em) => em.trim())
        .filter(Boolean),
    };
  });

  try {
    const res = await apiJson('/api/representantes/import', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
    (res.created || []).forEach((r) => state.customRecipientIds.add(r.id));
    await refreshRepresentantesOnly();

    if (res.errors?.length) {
      errBox.textContent = `${res.imported} importado(s). Erros nas linhas: ${res.errors
        .map((e) => `#${e.linha} (${e.erro})`)
        .join('; ')}`;
      errBox.classList.remove('hidden');
    } else {
      $('modal-import').classList.add('hidden');
      $('import-csv-text').value = '';
      showToast(`${res.imported} representante(s) importado(s)!`, 'ok');
    }
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  }
});

// ---- Histórico ----
async function loadHistory() {
  const res = await apiJson('/api/dispatches');
  const list = res.dispatches || [];
  const emptyEl = $('history-empty-state');
  const listEl = $('history-list');

  if (list.length === 0) {
    emptyEl.classList.remove('hidden');
    listEl.innerHTML = '';
    return;
  }

  emptyEl.classList.add('hidden');
  listEl.innerHTML = list
    .map((d) => {
      const totals = d.totais || {};
      const canaisTxt = [d.canais?.email ? 'E-mail' : null, d.canais?.whatsapp ? 'WhatsApp' : null]
        .filter(Boolean)
        .join(' + ');
      return `
        <div class="history-item">
          <div>
            <div class="history-title">${esc(d.arquivo?.originalName || 'Planilha')}</div>
            <div class="history-meta">
              ${formatDate(d.criadoEm)} · ${esc(canaisTxt)} ·
              Enviados: <strong>${totals.sent || 0}</strong> ·
              Falhas: <strong>${totals.failed || 0}</strong> ·
              Ignorados: <strong>${totals.skipped || 0}</strong>
            </div>
          </div>
          <div class="history-right">
            <span class="status-badge status-${esc(d.status)}">${esc(STATUS_LABELS[d.status] || d.status)}</span>
            ${
              d.status !== 'running' && (totals.failed || 0) > 0
                ? `<button type="button" class="btn btn-secondary btn-xs" data-retry="${esc(d.id)}">Reenviar falhas</button>`
                : ''
            }
            <button type="button" class="btn btn-secondary btn-xs" data-detail="${esc(d.id)}">Ver detalhes</button>
          </div>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('button[data-detail]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = list.find((x) => x.id === btn.dataset.detail);
      if (item) openHistoryDetailModal(item);
    });
  });

  listEl.querySelectorAll('button[data-retry]').forEach((btn) => {
    btn.addEventListener('click', () => triggerRetry(btn.dataset.retry));
  });
}

$('btn-refresh-history').addEventListener('click', () => {
  loadHistory().catch((e) => showToast(e.message, 'err'));
});

function openHistoryDetailModal(dispatch) {
  $('history-detail-title').textContent = `Envio: ${dispatch.arquivo?.originalName || 'Planilha'}`;
  $('history-detail-meta').textContent = `${formatDate(dispatch.criadoEm)} · Status: ${STATUS_LABELS[dispatch.status] || dispatch.status}`;
  $('history-detail-tbody').innerHTML = renderDispatchItemsRows(dispatch.itens);

  const retryBtn = $('btn-history-retry');
  const hasFailures = dispatch.status !== 'running' && (dispatch.totais?.failed || 0) > 0;
  retryBtn.classList.toggle('hidden', !hasFailures);
  retryBtn.onclick = () => {
    $('modal-history-detail').classList.add('hidden');
    triggerRetry(dispatch.id);
  };

  $('modal-history-detail').classList.remove('hidden');
}

$('btn-close-history-modal').addEventListener('click', () =>
  $('modal-history-detail').classList.add('hidden')
);
$('btn-ok-history-modal').addEventListener('click', () =>
  $('modal-history-detail').classList.add('hidden')
);

// Fechar modais com Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('modal-rep').classList.add('hidden');
    $('modal-import').classList.add('hidden');
    $('modal-history-detail').classList.add('hidden');
  }
});

// Boot
refreshAll().catch((err) => {
  showToast(`Erro ao carregar dados: ${err.message}`, 'err');
});
