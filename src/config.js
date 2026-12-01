import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DEFAULT_ENV_PATH = process.env.ENV_PATH
  ? path.resolve(process.env.ENV_PATH)
  : path.join(ROOT_DIR, '.env');

const ALLOWED_ENV_KEYS = new Set([
  'PORT',
  'DEFAULT_COUNTRY_CODE',
  'GRAPH_TENANT_ID',
  'GRAPH_CLIENT_ID',
  'GRAPH_CLIENT_SECRET',
  'GRAPH_SCOPE',
  'GRAPH_TOKEN_URL',
  'GRAPH_API',
  'GRAPH_SEND_MAILBOX',
  'EVOLUTION_API_URL',
  'EVOLUTION_API_KEY',
  'EVOLUTION_INSTANCE',
  'EVOLUTION_API_VERSION',
  'EVOLUTION_DELAY_MS',
]);

function stripWrappingQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function parseEnvContent(content) {
  const parsed = {};
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = rawLine.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = rawLine.slice(0, eqIndex).trim();
    const rawVal = rawLine.slice(eqIndex + 1).trim();
    parsed[key] = stripWrappingQuotes(rawVal);
  }
  return parsed;
}

export function expandEnvPlaceholders(envMap) {
  const resolved = { ...envMap };
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false;
    for (const [key, value] of Object.entries(resolved)) {
      if (typeof value !== 'string' || !value.includes('${')) continue;
      const next = value.replace(/\$\{([A-Z0-9_]+)\}/g, (_, refKey) => {
        return resolved[refKey] ?? process.env[refKey] ?? '';
      });
      if (next !== value) {
        resolved[key] = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return resolved;
}

export function loadEnvFile(envPath = DEFAULT_ENV_PATH) {
  let rawMap = {};
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    rawMap = parseEnvContent(content);
  }
  const expanded = expandEnvPlaceholders(rawMap);
  for (const [key, value] of Object.entries(expanded)) {
    process.env[key] = value;
  }
  return { rawMap, expanded };
}

export function maskSecret(secret) {
  if (!secret) return '';
  if (secret.length <= 8) return '••••';
  return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
}

function sanitizeEnvValue(val) {
  return String(val ?? '')
    .replace(/[\r\n]/g, '')
    .trim();
}

export function getConfig(envPath = DEFAULT_ENV_PATH) {
  const { rawMap, expanded } = loadEnvFile(envPath);
  const env = { ...process.env, ...expanded };

  const tenantId = (env.GRAPH_TENANT_ID || '').trim();
  const rawTokenUrl =
    (rawMap.GRAPH_TOKEN_URL || env.GRAPH_TOKEN_URL || '').trim() ||
    'https://login.microsoftonline.com/${GRAPH_TENANT_ID}/oauth2/v2.0/token';

  const tokenUrl = expandEnvPlaceholders({
    ...env,
    GRAPH_TENANT_ID: tenantId,
    GRAPH_TOKEN_URL: rawTokenUrl,
  }).GRAPH_TOKEN_URL;

  const evolutionUrl = (env.EVOLUTION_API_URL || '').trim().replace(/\/+$/, '');
  const evolutionVersion = env.EVOLUTION_API_VERSION === 'v1' ? 'v1' : 'v2';
  const delayMsParsed = Number.parseInt(env.EVOLUTION_DELAY_MS ?? '2500', 10);

  return {
    port: Number.parseInt(env.PORT || '3000', 10) || 3000,
    defaultCountryCode: (env.DEFAULT_COUNTRY_CODE || '55').replace(/\D/g, '') || '55',
    graph: {
      tenantId,
      clientId: (env.GRAPH_CLIENT_ID || '').trim(),
      clientSecret: (env.GRAPH_CLIENT_SECRET || '').trim(),
      scope: (env.GRAPH_SCOPE || 'https://graph.microsoft.com/.default').trim(),
      rawTokenUrl,
      tokenUrl,
      api: (env.GRAPH_API || 'https://graph.microsoft.com/v1.0').trim().replace(/\/+$/, ''),
      sendMailbox: (env.GRAPH_SEND_MAILBOX || '').trim(),
    },
    evolution: {
      apiUrl: evolutionUrl,
      apiKey: (env.EVOLUTION_API_KEY || '').trim(),
      instance: (env.EVOLUTION_INSTANCE || '').trim(),
      apiVersion: evolutionVersion,
      delayMs: Number.isFinite(delayMsParsed) && delayMsParsed >= 0 ? delayMsParsed : 2500,
    },
  };
}

export function getPublicConfig(envPath = DEFAULT_ENV_PATH) {
  const cfg = getConfig(envPath);
  return {
    defaultCountryCode: cfg.defaultCountryCode,
    graph: {
      tenantId: cfg.graph.tenantId,
      clientId: cfg.graph.clientId,
      hasClientSecret: Boolean(cfg.graph.clientSecret),
      clientSecretMasked: maskSecret(cfg.graph.clientSecret),
      scope: cfg.graph.scope,
      tokenUrl: cfg.graph.rawTokenUrl,
      resolvedTokenUrl: cfg.graph.tokenUrl,
      api: cfg.graph.api,
      sendMailbox: cfg.graph.sendMailbox,
      configured: Boolean(
        cfg.graph.tenantId &&
          cfg.graph.clientId &&
          cfg.graph.clientSecret &&
          cfg.graph.sendMailbox
      ),
    },
    evolution: {
      apiUrl: cfg.evolution.apiUrl,
      hasApiKey: Boolean(cfg.evolution.apiKey),
      apiKeyMasked: maskSecret(cfg.evolution.apiKey),
      instance: cfg.evolution.instance,
      apiVersion: cfg.evolution.apiVersion,
      delayMs: cfg.evolution.delayMs,
      configured: Boolean(
        cfg.evolution.apiUrl && cfg.evolution.apiKey && cfg.evolution.instance
      ),
    },
  };
}

export function updateEnvConfig(updates, envPath = DEFAULT_ENV_PATH) {
  const sanitizedUpdates = {};

  for (const [key, value] of Object.entries(updates || {})) {
    if (!ALLOWED_ENV_KEYS.has(key)) continue;
    if (value === undefined || value === null) continue;
    if ((key === 'GRAPH_CLIENT_SECRET' || key === 'EVOLUTION_API_KEY') && String(value).trim() === '') {
      continue;
    }
    sanitizedUpdates[key] = sanitizeEnvValue(value);
  }

  if (updates?.clearGraphSecret === true) {
    sanitizedUpdates.GRAPH_CLIENT_SECRET = '';
  }
  if (updates?.clearEvolutionApiKey === true) {
    sanitizedUpdates.EVOLUTION_API_KEY = '';
  }

  const existingContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const seenKeys = new Set();

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) return line;
    const key = line.slice(0, eqIndex).trim();
    if (Object.prototype.hasOwnProperty.call(sanitizedUpdates, key)) {
      seenKeys.add(key);
      return `${key}=${sanitizedUpdates[key]}`;
    }
    return line;
  });

  for (const [key, val] of Object.entries(sanitizedUpdates)) {
    if (!seenKeys.has(key)) {
      updatedLines.push(`${key}=${val}`);
    }
  }

  const finalContent = updatedLines.join('\n').replace(/\n*$/, '\n');
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  const tempPath = `${envPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, finalContent, 'utf8');
  fs.renameSync(tempPath, envPath);

  for (const key of Object.keys(sanitizedUpdates)) {
    process.env[key] = sanitizedUpdates[key];
  }

  return getPublicConfig(envPath);
}
