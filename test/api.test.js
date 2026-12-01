import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { clearGraphTokenCache } from '../src/services/graphMail.js';

function makeFakeJwt() {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ roles: ['Mail.Send'], exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  return `${h}.${p}.sig`;
}

describe('API integration (representantes + disparo planilha + retry)', () => {
  let tmpDir;
  let server;
  let baseUrl;
  let outboundCalls;
  let failNextPhone;

  beforeEach(async () => {
    clearGraphTokenCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rep-api-'));
    const envPath = path.join(tmpDir, '.env');
    const dataDir = path.join(tmpDir, 'data');
    const uploadsDir = path.join(tmpDir, 'uploads');

    fs.writeFileSync(
      envPath,
      [
        'PORT=0',
        'DEFAULT_COUNTRY_CODE=55',
        'GRAPH_TENANT_ID=00000000-0000-4000-8000-000000000001',
        'GRAPH_CLIENT_ID=00000000-0000-4000-8000-000000000002',
        'GRAPH_CLIENT_SECRET=secret-api-test',
        'GRAPH_SCOPE=https://graph.microsoft.com/.default',
        'GRAPH_TOKEN_URL=https://login.microsoftonline.com/${GRAPH_TENANT_ID}/oauth2/v2.0/token',
        'GRAPH_API=https://graph.microsoft.com/v1.0',
        'GRAPH_SEND_MAILBOX=remetente@exemplo.com',
        'EVOLUTION_API_URL=https://evo.local',
        'EVOLUTION_API_KEY=evo-secret-key',
        'EVOLUTION_INSTANCE=comercial',
        'EVOLUTION_API_VERSION=v2',
        'EVOLUTION_DELAY_MS=0',
      ].join('\n'),
      'utf8'
    );

    outboundCalls = [];
    failNextPhone = '5531988880002';

    const mockFetch = async (url, init) => {
      outboundCalls.push({ url, body: init?.body });
      if (url.includes('/oauth2/v2.0/token')) {
        return new Response(JSON.stringify({ access_token: makeFakeJwt(), expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.includes('/sendMail')) {
        return new Response(null, { status: 202 });
      }
      if (url.includes('/message/sendMedia/')) {
        const parsed = JSON.parse(init.body);
        if (parsed.number === failNextPhone) {
          failNextPhone = null; // falha apenas na primeira tentativa
          return new Response(JSON.stringify({ message: 'Número sem WhatsApp' }), { status: 400 });
        }
        return new Response(JSON.stringify({ key: { id: 'wa-ok' } }), { status: 201 });
      }
      throw new Error(`Unexpected external fetch: ${url}`);
    };

    const { app } = createApp({ envPath, dataDir, uploadsDir, fetchFn: mockFetch });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('cadastra representantes com múltiplos contatos, envia planilha e permite reenviar falhas', async () => {
    const createRes = await fetch(`${baseUrl}/api/representantes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nome: 'João Representações',
        regiao: 'MG',
        telefones: [
          { numero: '(31) 99999-0001', rotulo: 'Principal' },
          { numero: '(31) 98888-0002', rotulo: 'Secundário' },
        ],
        emails: [
          { endereco: 'joao@rep.com', rotulo: 'Direto' },
          { endereco: 'comercial@rep.com', rotulo: 'Equipe' },
        ],
      }),
    });
    assert.equal(createRes.status, 201);

    const formData = new FormData();
    const spreadsheetContent = new Blob(['cliente,valor\nEmpresa A,1000\n'], { type: 'text/csv' });
    formData.append('planilha', spreadsheetContent, 'Carteira_São_Paulo.csv');
    formData.append('fileName', 'Carteira_São_Paulo.csv');
    formData.append('canais', JSON.stringify({ email: true, whatsapp: true }));
    formData.append('assunto', 'Planilha - {{arquivo}}');
    formData.append('emailBody', 'Olá {{nome}} ({{regiao}})!');
    formData.append('whatsappCaption', 'Planilha {{arquivo}} para {{nome}}');

    const dispRes = await fetch(`${baseUrl}/api/dispatches`, {
      method: 'POST',
      body: formData,
    });
    assert.equal(dispRes.status, 202);
    const { dispatch } = await dispRes.json();

    // Aguarda finalizar o processamento em background
    let finalJob = dispatch;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 30));
      const checkRes = await fetch(`${baseUrl}/api/dispatches/${dispatch.id}`);
      const data = await checkRes.json();
      finalJob = data.dispatch;
      if (finalJob.status !== 'running') break;
    }

    assert.equal(finalJob.status, 'completed_with_errors');
    assert.equal(finalJob.arquivo.originalName, 'Carteira_São_Paulo.csv');
    assert.equal(finalJob.totais.emailSent, 2);
    assert.equal(finalJob.totais.whatsappSent, 1);
    assert.equal(finalJob.totais.whatsappFailed, 1);

    // Verifica que ambos os e-mails receberam a interpolação correta
    const mailPayloads = outboundCalls
      .filter((c) => c.url.includes('/sendMail'))
      .map((c) => JSON.parse(c.body));
    assert.equal(mailPayloads.length, 2);
    assert.equal(mailPayloads[0].message.subject, 'Planilha - Carteira_São_Paulo.csv');
    assert.match(mailPayloads[0].message.body.content, /Olá João Representações \(MG\)!/);

    // Reenvia apenas as falhas
    const retryRes = await fetch(`${baseUrl}/api/dispatches/${dispatch.id}/retry`, {
      method: 'POST',
    });
    assert.equal(retryRes.status, 202);
    const retryData = await retryRes.json();

    let retriedJob = retryData.dispatch;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 30));
      const checkRes = await fetch(`${baseUrl}/api/dispatches/${retriedJob.id}`);
      const data = await checkRes.json();
      retriedJob = data.dispatch;
      if (retriedJob.status !== 'running') break;
    }

    assert.equal(retriedJob.status, 'completed');
    assert.equal(retriedJob.totais.total, 1);
    assert.equal(retriedJob.totais.whatsappSent, 1);
  });
});
