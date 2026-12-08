import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const publicKeys = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_DATABASE_URL',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_APP_ID',
  'VITE_API_BASE_URL',
];
const workerKeys = [
  'FIREBASE_PROJECT_ID',
  'FIREBASE_DATABASE_URL',
  'FIREBASE_WEB_API_KEY',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
  'CREDENTIAL_PEPPER',
  'ALLOWED_ORIGINS',
];

function parseArgs(argv) {
  const options = { scope: 'all', fromEnv: false, strict: false, production: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--scope') options.scope = argv[++index] ?? 'all';
    else if (argument === '--from-env') options.fromEnv = true;
    else if (argument === '--strict') options.strict = true;
    else if (argument === '--production') options.production = true;
    else if (argument === '--help' || argument === '-h') {
      console.log(`用法：node scripts/check-setup.mjs [--scope public|worker|all] [--from-env] [--strict] [--production]`);
      process.exit(0);
    } else throw new Error(`未知選項：${argument}`);
  }
  if (!['public', 'worker', 'all'].includes(options.scope)) throw new Error('--scope 必須是 public、worker 或 all。');
  return options;
}

function parseEnvText(source) {
  const values = {};
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const separator = line.indexOf('=');
    if (!line || line.startsWith('#') || separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      try { value = JSON.parse(value); } catch { value = value.slice(1, -1); }
    }
    values[key] = value;
  }
  return values;
}

function loadEnvFile(path) {
  if (!existsSync(path)) return {};
  return parseEnvText(readFileSync(path, 'utf8'));
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function valueFor(key, fileEnv, fromEnv) {
  if (fromEnv) return process.env[key];
  return process.env[key] || fileEnv[key];
}

function report(label, ok, details = '') {
  console.log(`${ok ? 'OK' : 'MISSING'} ${label}${details ? ` — ${details}` : ''}`);
}

function checkRules() {
  const path = resolve(repoRoot, 'firebase/database.rules.json');
  if (!existsSync(path)) {
    report('firebase/database.rules.json', false);
    return false;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const ok = parsed && typeof parsed === 'object' && parsed.rules && typeof parsed.rules === 'object';
    report('firebase/database.rules.json', ok, ok ? 'JSON 與 rules 結構有效' : '缺少最外層 rules 物件');
    return Boolean(ok);
  } catch {
    report('firebase/database.rules.json', false, '不是有效 JSON');
    return false;
  }
}

function checkWrangler() {
  const path = resolve(repoRoot, 'worker/wrangler.jsonc');
  const ok = existsSync(path);
  report('worker/wrangler.jsonc', ok);
  return ok;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const publicEnv = loadEnvFile(resolve(repoRoot, '.env.local'));
  const workerEnv = loadEnvFile(resolve(repoRoot, 'worker/.dev.vars'));
  const missing = [];

  if (options.scope === 'public' || options.scope === 'all') {
    console.log('公開前端設定（只報告是否存在，不輸出值）：');
    for (const key of publicKeys) {
      const value = valueFor(key, publicEnv, options.fromEnv);
      const ok = nonEmpty(value);
      report(key, ok);
      if (!ok) missing.push(key);
    }
    if (options.production) {
      const apiUrl = valueFor('VITE_API_BASE_URL', publicEnv, options.fromEnv);
      const ok = nonEmpty(apiUrl) && /^https:\/\//u.test(apiUrl);
      report('VITE_API_BASE_URL production URL', ok, ok ? 'HTTPS' : '必須是已部署 Worker 的 HTTPS URL');
      if (!ok) missing.push('VITE_API_BASE_URL production URL');
    }
  }

  if (options.scope === 'worker' || options.scope === 'all') {
    console.log('Worker 設定（只報告是否存在，不輸出 secret）：');
    for (const key of workerKeys) {
      const value = valueFor(key, workerEnv, options.fromEnv);
      const ok = nonEmpty(value);
      report(key, ok);
      if (!ok) missing.push(key);
    }
    const serviceAccount = resolve(repoRoot, 'secrets/service-account.json');
    const configuredServiceAccount = valueFor('FIREBASE_SERVICE_ACCOUNT', workerEnv, options.fromEnv);
    const configuredServiceAccountPath = nonEmpty(configuredServiceAccount)
      ? resolve(repoRoot, configuredServiceAccount)
      : undefined;
    const adc = nonEmpty(process.env.GOOGLE_APPLICATION_CREDENTIALS);
    const hasServiceAccount = existsSync(serviceAccount) || (configuredServiceAccountPath ? existsSync(configuredServiceAccountPath) : false) || adc;
    report(
      '本機服務帳戶 JSON 或 ADC',
      hasServiceAccount,
      existsSync(serviceAccount) ? 'secrets/service-account.json' : configuredServiceAccountPath && existsSync(configuredServiceAccountPath) ? 'FIREBASE_SERVICE_ACCOUNT' : adc ? 'GOOGLE_APPLICATION_CREDENTIALS' : '未找到',
    );
    if (!hasServiceAccount && options.strict) missing.push('本機服務帳戶 JSON 或 ADC');
  }

  if (options.scope === 'all') {
    if (!checkRules()) missing.push('firebase/database.rules.json');
    if (!checkWrangler()) missing.push('worker/wrangler.jsonc');
  }

  if (missing.length > 0) {
    console.log(`\n尚缺 ${missing.length} 項設定。需要建立本機設定時，執行：`);
    console.log('node scripts/setup-prepare.mjs --web-config /path/to/web-config.json --service-account /path/to/service-account.json');
    if (options.strict) process.exitCode = 1;
  } else {
    console.log('\n設定檢查完成。');
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : '設定檢查失敗。');
  process.exitCode = 1;
}
