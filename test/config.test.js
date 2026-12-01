import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig, getPublicConfig, updateEnvConfig, maskSecret } from '../src/config.js';

describe('config.js', () => {
  let tmpDir;
  let envPath;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rep-cfg-'));
    envPath = path.join(tmpDir, '.env');
    fs.writeFileSync(
      envPath,
      [
        '# Comentario preservado',
        'PORT=3100',
        'GRAPH_TENANT_ID=11111111-1111-1111-1111-111111111111',
        'GRAPH_CLIENT_ID=22222222-2222-2222-2222-222222222222',
        'GRAPH_CLIENT_SECRET=super-secret-value-1234',
        'GRAPH_TOKEN_URL=https://login.microsoftonline.com/${GRAPH_TENANT_ID}/oauth2/v2.0/token',
        'GRAPH_SEND_MAILBOX=comercial3@jfaeletronicos.com',
        'EVOLUTION_API_URL=',
        'EVOLUTION_API_KEY=',
        'EVOLUTION_INSTANCE=',
      ].join('\n'),
      'utf8'
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('expande ${GRAPH_TENANT_ID} no GRAPH_TOKEN_URL e mascara segredos', () => {
    const cfg = getConfig(envPath);
    assert.equal(cfg.port, 3100);
    assert.equal(
      cfg.graph.tokenUrl,
      'https://login.microsoftonline.com/11111111-1111-1111-1111-111111111111/oauth2/v2.0/token'
    );

    const pub = getPublicConfig(envPath);
    assert.equal(pub.graph.hasClientSecret, true);
    assert.equal(pub.graph.clientSecretMasked, 'supe••••1234');
    assert.equal('clientSecret' in pub.graph, false);
    assert.equal(maskSecret('abc'), '••••');
  });

  it('atualiza .env preservando segredos existentes quando campo vem vazio', () => {
    const updated = updateEnvConfig(
      {
        GRAPH_CLIENT_SECRET: '',
        EVOLUTION_API_URL: 'https://evo.exemplo.com/',
        EVOLUTION_API_KEY: 'evo-key-987654',
        EVOLUTION_INSTANCE: 'jfa-comercial',
        EVOLUTION_API_VERSION: 'v1',
      },
      envPath
    );

    assert.equal(updated.graph.hasClientSecret, true);
    assert.equal(updated.evolution.apiUrl, 'https://evo.exemplo.com');
    assert.equal(updated.evolution.instance, 'jfa-comercial');
    assert.equal(updated.evolution.apiVersion, 'v1');
    assert.equal(updated.evolution.configured, true);

    const raw = fs.readFileSync(envPath, 'utf8');
    assert.match(raw, /# Comentario preservado/);
    assert.match(raw, /GRAPH_CLIENT_SECRET=super-secret-value-1234/);
  });

  it('cria diretório pai automaticamente quando envPath não existe ainda (Docker /app/data/.env)', () => {
    const nestedEnv = path.join(tmpDir, 'nested', 'data', '.env');
    const updated = updateEnvConfig(
      {
        EVOLUTION_API_URL: 'https://evo.docker.local',
        EVOLUTION_API_KEY: 'key-docker-1234',
        EVOLUTION_INSTANCE: 'instancia1',
      },
      nestedEnv
    );
    assert.equal(updated.evolution.configured, true);
    assert.equal(fs.existsSync(nestedEnv), true);
  });
});
