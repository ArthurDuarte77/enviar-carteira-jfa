import { getConfig, DEFAULT_ENV_PATH } from './src/config.js';
import { createApp } from './src/app.js';

const envPort = Number.parseInt(process.env.PORT || '', 10);
const cfg = getConfig(DEFAULT_ENV_PATH);
const { app } = createApp({ envPath: DEFAULT_ENV_PATH });

const port = Number.isFinite(envPort) && envPort > 0 ? envPort : cfg.port;
const host = process.env.HOST || '0.0.0.0';

app.listen(port, host, () => {
  console.log(`Carteira de Representantes rodando em http://localhost:${port}`);
});
