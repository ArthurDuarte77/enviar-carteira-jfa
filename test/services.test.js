import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearGraphTokenCache,
  sendGraphMail,
  testGraphConnection,
} from '../src/services/graphMail.js';
import {
  sendEvolutionDocument,
  testEvolutionConnection,
} from '../src/services/evolutionWhatsapp.js';

function makeFakeJwt(payloadObj) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${header}.${payload}.signature`;
}

describe('services (Graph & Evolution)', () => {
  beforeEach(() => {
    clearGraphTokenCache();
  });

  const baseConfig = {
    defaultCountryCode: '55',
    graph: {
      tenantId: '00000000-0000-4000-8000-000000000001',
      clientId: '00000000-0000-4000-8000-000000000002',
      clientSecret: 'secret-test',
      scope: 'https://graph.microsoft.com/.default',
      tokenUrl: 'https://login.microsoftonline.com/00000000-0000-4000-8000-000000000001/oauth2/v2.0/token',
      api: 'https://graph.microsoft.com/v1.0',
      sendMailbox: 'remetente@exemplo.com',
    },
    evolution: {
      apiUrl: 'https://evo.exemplo.com',
      apiKey: 'minha-api-key',
      instance: 'comercial',
      apiVersion: 'v2',
      delayMs: 0,
    },
  };

  it('testa conexão Graph, lê roles do JWT e reutiliza token em cache ao enviar e-mail', async () => {
    const calls = [];
    const fakeToken = makeFakeJwt({
      tid: baseConfig.graph.tenantId,
      roles: ['Mail.Send'],
      exp: Math.floor(Date.now() / 1000) + 3600,
    });

    const fetchFn = async (url, init) => {
      calls.push({ url, init });
      if (url.includes('/oauth2/v2.0/token')) {
        return new Response(JSON.stringify({ access_token: fakeToken, expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.includes('/sendMail')) {
        return new Response(null, { status: 202 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const conn = await testGraphConnection(baseConfig, { fetchFn });
    assert.equal(conn.ok, true);
    assert.equal(conn.hasMailSend, true);

    const fileBuf = Buffer.from('col1;col2\n1;2\n');
    const mailRes = await sendGraphMail(
      baseConfig,
      {
        to: 'rep@empresa.com',
        subject: 'Carteira',
        htmlBody: '<p>Segue planilha</p>',
        attachment: {
          fileName: 'carteira.csv',
          mimeType: 'text/csv',
          buffer: fileBuf,
        },
      },
      { fetchFn }
    );

    assert.equal(mailRes.ok, true);
    assert.equal(mailRes.mode, 'sendMail');
    assert.equal(calls.length, 2); // 1 token + 1 sendMail (token reaproveitado!)

    const sendBody = JSON.parse(calls[1].init.body);
    assert.equal(sendBody.message.attachments[0].name, 'carteira.csv');
    assert.equal(sendBody.message.attachments[0].contentBytes, fileBuf.toString('base64'));
  });

  it('usa createUploadSession automaticamente no Graph quando anexo passa de 3 MB', async () => {
    const calls = [];
    const fakeToken = makeFakeJwt({ roles: ['Mail.Send'], exp: Math.floor(Date.now() / 1000) + 3600 });

    const fetchFn = async (url, init) => {
      calls.push({ url, method: init.method });
      if (url.includes('/oauth2/v2.0/token')) {
        return new Response(JSON.stringify({ access_token: fakeToken, expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/messages')) {
        return new Response(JSON.stringify({ id: 'draft-123' }), { status: 201 });
      }
      if (url.includes('/createUploadSession')) {
        return new Response(JSON.stringify({ uploadUrl: 'https://upload.example.com/session1' }), { status: 201 });
      }
      if (url === 'https://upload.example.com/session1') {
        return new Response(JSON.stringify({}), { status: 201 });
      }
      if (url.endsWith('/draft-123/send')) {
        return new Response(null, { status: 202 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const bigBuffer = Buffer.alloc(3 * 1024 * 1024 + 512, 65);
    const res = await sendGraphMail(
      baseConfig,
      {
        to: 'rep@empresa.com',
        subject: 'Planilha Grande',
        htmlBody: '<p>Anexo grande</p>',
        attachment: { fileName: 'grande.xlsx', mimeType: 'application/octet-stream', buffer: bigBuffer },
      },
      { fetchFn }
    );

    assert.equal(res.mode, 'uploadSession');
    assert.deepEqual(
      calls.map((c) => c.method),
      ['POST', 'POST', 'POST', 'PUT', 'PUT', 'POST']
    );
  });

  it('testa conexão Evolution e envia documento nos formatos v2 e v1', async () => {
    const calls = [];
    const fetchFn = async (url, init) => {
      calls.push({ url, init });
      if (url.includes('/instance/connectionState/')) {
        return new Response(JSON.stringify({ instance: { state: 'open' } }), { status: 200 });
      }
      if (url.includes('/message/sendMedia/')) {
        return new Response(JSON.stringify({ key: { id: 'msg-1' } }), { status: 201 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const state = await testEvolutionConnection(baseConfig, { fetchFn });
    assert.equal(state.connected, true);

    const docBuffer = Buffer.from('excel-binary');
    await sendEvolutionDocument(
      baseConfig,
      {
        number: '(31) 99999-1111',
        buffer: docBuffer,
        fileName: 'carteira.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        caption: 'Olá!',
      },
      { fetchFn }
    );

    const v2Body = JSON.parse(calls[1].init.body);
    assert.equal(calls[1].init.headers.apikey, 'minha-api-key');
    assert.equal(v2Body.number, '5531999991111');
    assert.equal(v2Body.mediatype, 'document');
    assert.equal(v2Body.media, docBuffer.toString('base64'));
    assert.equal(v2Body.fileName, 'carteira.xlsx');

    const v1Config = {
      ...baseConfig,
      evolution: { ...baseConfig.evolution, apiVersion: 'v1' },
    };
    await sendEvolutionDocument(
      v1Config,
      {
        number: '31988882222',
        buffer: docBuffer,
        fileName: 'carteira.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        caption: 'Olá v1!',
      },
      { fetchFn }
    );

    const v1Body = JSON.parse(calls[2].init.body);
    assert.equal(v1Body.number, '5531988882222');
    assert.equal(v1Body.mediaMessage.mediatype, 'document');
    assert.equal(v1Body.mediaMessage.media, docBuffer.toString('base64'));
  });
});
