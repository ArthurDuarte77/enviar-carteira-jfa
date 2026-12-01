# Carteira de Representantes — Envio de Planilhas

Aplicação web leve em Node.js para cadastrar representantes comerciais (com múltiplos telefones e múltiplos e-mails por representante) e enviar planilhas para todos via **E-mail (Microsoft Graph API)** e **WhatsApp (Evolution API)**.

## Requisitos
- Node.js 18+ (testado em Node.js 24) ou Docker

## Execução Local

1. Instale as dependências:
   ```bash
   npm install
   ```

2. Configure o arquivo `.env` a partir de `.env.example` (ou configure diretamente pela aba **Configurações** no site):
   - **Microsoft Graph (`GRAPH_*`)**: Tenant ID, Client ID, Client Secret, Caixa de envio (`GRAPH_SEND_MAILBOX`).
   - **Evolution API (`EVOLUTION_*`)**: `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE`.

3. Inicie o servidor:
   ```bash
   npm start
   ```

4. Acesse no navegador: `http://localhost:3000`.

## Deploy no Easypanel (Docker)

O repositório já possui `Dockerfile` pronto para o Easypanel:

1. No Easypanel, crie um serviço **App** apontando para este repositório GitHub (`Dockerfile` na raiz).
2. Em **Domains / Port**, configure a porta interna do container como **`3000`**.
3. Em **Mounts (Volume persistente)**, adicione um volume montado em **`/app/data`** — isso preserva contatos, histórico de envios, uploads temporários e alterações feitas pela aba **Configurações**.
4. Em **Environment**, adicione as variáveis (ou preencha depois na aba **Configurações** do próprio site):
   ```env
   GRAPH_TENANT_ID=...
   GRAPH_CLIENT_ID=...
   GRAPH_CLIENT_SECRET=...
   GRAPH_SCOPE=https://graph.microsoft.com/.default
   GRAPH_TOKEN_URL=https://login.microsoftonline.com/${GRAPH_TENANT_ID}/oauth2/v2.0/token
   GRAPH_API=https://graph.microsoft.com/v1.0
   GRAPH_SEND_MAILBOX=comercial3@jfaeletronicos.com
   EVOLUTION_API_URL=https://sua-evolution.com
   EVOLUTION_API_KEY=...
   EVOLUTION_INSTANCE=sua-instancia
   EVOLUTION_API_VERSION=v2
   EVOLUTION_DELAY_MS=2500
   DEFAULT_COUNTRY_CODE=55
   ```
5. Faça o **Deploy** (o container expõe `/api/health` para healthcheck).

## Testes

```bash
npm test
```
