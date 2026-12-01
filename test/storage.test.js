import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createStorage,
  isValidEmail,
  normalizePhoneForWhatsApp,
} from '../src/storage.js';

describe('storage.js', () => {
  let tmpDir;
  let storage;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rep-store-'));
    storage = createStorage(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('normaliza telefones brasileiros e internacionais para WhatsApp', () => {
    assert.deepEqual(normalizePhoneForWhatsApp('(31) 99999-8888', '55'), {
      raw: '(31) 99999-8888',
      digits: '5531999998888',
      isValid: true,
    });
    assert.equal(normalizePhoneForWhatsApp('011988887777', '55').digits, '5511988887777');
    assert.equal(normalizePhoneForWhatsApp('5531988887777', '55').digits, '5531988887777');
    assert.equal(normalizePhoneForWhatsApp('+1 415 555 2671', '55').digits, '14155552671');
    assert.equal(normalizePhoneForWhatsApp('1234', '55').isValid, false);
  });

  it('valida e-mails corretamente', () => {
    assert.equal(isValidEmail('comercial3@jfaeletronicos.com'), true);
    assert.equal(isValidEmail('invalido@'), false);
    assert.equal(isValidEmail('sem-arroba.com'), false);
  });

  it('faz CRUD completo com múltiplos telefones e e-mails por representante', async () => {
    const created = await storage.createRepresentante({
      nome: 'Carlos Representações',
      regiao: 'MG',
      telefones: [
        { numero: '(31) 99111-2222', rotulo: 'Principal' },
        { numero: '(31) 98222-3333', rotulo: 'Assistente' },
        '(31) 99111-2222', // duplicado, deve ser deduplicado
      ],
      emails: [
        { endereco: 'CARLOS@REP.COM', rotulo: 'Diretoria' },
        { endereco: 'vendas@rep.com', rotulo: 'Vendas' },
      ],
    });

    assert.equal(created.telefones.length, 2);
    assert.equal(created.telefones[0].whatsapp, '5531991112222');
    assert.equal(created.emails.length, 2);
    assert.equal(created.emails[0].endereco, 'carlos@rep.com');

    const updated = await storage.updateRepresentante(created.id, {
      nome: 'Carlos Representações Ltda',
      ativo: false,
      telefones: [{ numero: '(31) 99111-2222', rotulo: 'Único' }],
      emails: [{ endereco: 'financeiro@rep.com', rotulo: 'Financeiro' }],
    });

    assert.equal(updated.ativo, false);
    assert.equal(updated.telefones.length, 1);
    assert.equal(updated.emails[0].endereco, 'financeiro@rep.com');

    const listed = storage.listRepresentantes();
    assert.equal(listed.length, 1);

    const removed = await storage.deleteRepresentante(created.id);
    assert.equal(removed, true);
    assert.equal(storage.listRepresentantes().length, 0);
  });

  it('rejeita representante sem nome, sem contatos ou com e-mail inválido', async () => {
    await assert.rejects(() => storage.createRepresentante({ nome: '', emails: ['a@b.com'] }));
    await assert.rejects(() => storage.createRepresentante({ nome: 'Teste', emails: [], telefones: [] }));
    await assert.rejects(() =>
      storage.createRepresentante({ nome: 'Teste', emails: ['nao-e-email'] })
    );
  });
});
