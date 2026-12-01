import os from 'node:os';
import { getConfig, DEFAULT_ENV_PATH } from './src/config.js';
import { createApp } from './src/app.js';

function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries || []) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

const envPort = Number.parseInt(process.env.PORT || '', 10);
const cfg = getConfig(DEFAULT_ENV_PATH);
const { app } = createApp({ envPath: DEFAULT_ENV_PATH });

const port = Number.isFinite(envPort) && envPort > 0 ? envPort : cfg.port;
const host = process.env.HOST || '0.0.0.0';

app.listen(port, host, () => {
  console.log(`Carteira de Representantes rodando em http://localhost:${port}`);
  for (const lanUrl of getLanUrls(port)) {
    console.log(`Acesso na rede local: ${lanUrl}`);
  }
});
