# Carteira de Representantes — Envio de Planilhas

Aplicação web leve em Node.js para cadastrar representantes comerciais (com múltiplos telefones e múltiplos e-mails por representante) e enviar planilhas para todos via **E-mail (Microsoft Graph API)** e **WhatsApp (Evolution API)**.

## Requisitos (Servidor Windows)
- **Node.js 18+** (recomendado Node.js 22 ou 24 LTS — https://nodejs.org/)
- **Git** (opcional, para clonar/atualizar o repositório)

## Instalação e Execução no Servidor Windows

1. Clone ou baixe o repositório no servidor:
   ```powershell
   git clone https://github.com/ArthurDuarte77/enviar-carteira-jfa.git
   cd enviar-carteira-jfa
   ```

2. Copie `.env.example` para `.env` e preencha suas credenciais (ou preencha direto pela aba **Configurações** do site após iniciar):
   ```powershell
   copy .env.example .env
   ```
   - **Microsoft Graph (`GRAPH_*`)**: Tenant ID, Client ID, Client Secret, Caixa de envio (`GRAPH_SEND_MAILBOX`).
   - **Evolution API (`EVOLUTION_*`)**: `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE`.

3. Inicie dando dois cliques em **`iniciar.bat`** (ele instala as dependências na primeira execução e sobe o servidor) ou manualmente pelo terminal:
   ```powershell
   npm install --omit=dev
   npm start
   ```

4. Acesse no navegador:
   - No próprio servidor: `http://localhost:3000`
   - De outros computadores na rede da JFA: use o endereço exibido no terminal (`http://<IP-DO-SERVIDOR>:3000`).

### Dicas para Produção no Windows Server

- **Firewall do Windows**: se outros computadores da rede forem acessar o site, libere a porta TCP `3000` (entrada) no Windows Defender Firewall.
- **Rodar em segundo plano / iniciar com o Windows**:
  - **Opção 1 (PM2)**:
    ```powershell
    npm install -g pm2
    pm2 start server.js --name carteira-jfa
    pm2 save
    ```
  - **Opção 2 (Agendador de Tarefas do Windows)**: crie uma tarefa para executar `iniciar.bat` ao inicializar o sistema (com o diretório inicial apontando para a pasta do projeto).

## Testes

```powershell
npm test
```
