import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

function usage() {
  console.log(`
建立本機 Firebase/Worker 設定檔

用法：
  node scripts/setup-prepare.mjs \\
    --web-config /path/to/firebase-web-config.json \\
    --service-account /path/to/service-account.json

選項：
  --web-config PATH       Firebase Web app config JSON（必要）
  --service-account PATH  本機服務帳戶 JSON（必要；只讀取，不複製）
  --database-url URL      Web config 沒有 databaseURL 時使用
  --api-base-url URL      已部署的 Worker URL；未提供時保留空白
  --allowed-origins LIST  逗號分隔 origin；預設含 localhost 與 GitHub Pages
  --force                 明確覆蓋既有 .env.local / worker/.dev.vars
  --help                  顯示本說明

這個工具只建立本機檔案：.env.local 與 worker/.dev.vars；不建立 Firebase 資源、不部署 Worker，也不把服務帳戶 JSON 複製進 repository。
`);
}

function parseArgs(argv) {
  const options = {
    webConfigPath: undefined,
    serviceAccountPath: undefined,
    databaseUrl: undefined,
    apiBaseUrl: '',
    allowedOrigins: 'http://127.0.0.1:5173,http://localhost:5173,https://fit-developer.github.io',
    force: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--web-config') options.webConfigPath = argv[++index];
    else if (argument === '--service-account') options.serviceAccountPath = argv[++index];
    else if (argument === '--database-url') options.databaseUrl = argv[++index];
    else if (argument === '--api-base-url') options.apiBaseUrl = argv[++index] ?? '';
    else if (argument === '--allowed-origins') options.allowedOrigins = argv[++index] ?? options.allowedOrigins;
    else if (argument === '--force') options.force = true;
    else if (argument === '--help' || argument === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`未知選項：${argument}。使用 --help 查看用法。`);
    }
  }
  if (!options.webConfigPath || !options.serviceAccountPath) {
    usage();
    throw new Error('--web-config 與 --service-account 都是必要選項。');
  }
  return options;
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8'));
  } catch {
    throw new Error(`無法讀取 ${label}：${path}`);
  }
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} 缺少必要欄位。`);
  return value.trim();
}

function dotenvValue(value) {
  return /^[A-Za-z0-9_.,:/@+\-]+$/.test(value) ? value : JSON.stringify(value);
}

function parseExistingEnv(path) {
  if (!existsSync(path)) return {};
  const values = {};
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/u)) {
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

function writePrivate(path, content) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, content, { encoding: 'utf8', mode: 0o600 });
  chmodSync(path, 0o600);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const webConfigPath = resolve(process.cwd(), options.webConfigPath);
  const serviceAccountPath = resolve(process.cwd(), options.serviceAccountPath);
  const webConfig = readJson(webConfigPath, 'Firebase Web config');
  const serviceAccount = readJson(serviceAccountPath, '服務帳戶 JSON');

  const projectId = requiredString(webConfig.projectId ?? serviceAccount.project_id, 'projectId');
  const webApiKey = requiredString(webConfig.apiKey, 'Web config apiKey');
  const authDomain = requiredString(webConfig.authDomain, 'Web config authDomain');
  const appId = requiredString(webConfig.appId, 'Web config appId');
  const databaseUrl = requiredString(options.databaseUrl ?? webConfig.databaseURL, 'databaseURL');
  const clientEmail = requiredString(serviceAccount.client_email, '服務帳戶 client_email');
  const privateKey = requiredString(serviceAccount.private_key, '服務帳戶 private_key');
  if (serviceAccount.project_id && serviceAccount.project_id !== projectId) {
    throw new Error('Web config 與服務帳戶 JSON 的 projectId 不一致。');
  }

  const publicEnvPath = resolve(repoRoot, '.env.local');
  const workerEnvPath = resolve(repoRoot, 'worker/.dev.vars');
  if (!options.force && (existsSync(publicEnvPath) || existsSync(workerEnvPath))) {
    throw new Error('本機設定檔已存在；為避免覆蓋 pepper，請先備份後再加上 --force。');
  }

  const previousWorkerEnv = parseExistingEnv(workerEnvPath);
  const credentialPepper = previousWorkerEnv.CREDENTIAL_PEPPER || randomBytes(32).toString('base64url');
  const publicEnv = [
    '# Generated locally by scripts/setup-prepare.mjs; do not commit.',
    `VITE_FIREBASE_API_KEY=${dotenvValue(webApiKey)}`,
    `VITE_FIREBASE_AUTH_DOMAIN=${dotenvValue(authDomain)}`,
    `VITE_FIREBASE_DATABASE_URL=${dotenvValue(databaseUrl)}`,
    `VITE_FIREBASE_PROJECT_ID=${dotenvValue(projectId)}`,
    `VITE_FIREBASE_APP_ID=${dotenvValue(appId)}`,
    `VITE_API_BASE_URL=${dotenvValue(options.apiBaseUrl)}`,
    'VITE_BASE_PATH=/annual_festival_card21/',
    '',
  ].join('\n');
  const workerEnv = [
    '# Generated locally by scripts/setup-prepare.mjs; do not commit.',
    `FIREBASE_PROJECT_ID=${dotenvValue(projectId)}`,
    `FIREBASE_DATABASE_URL=${dotenvValue(databaseUrl)}`,
    `FIREBASE_WEB_API_KEY=${dotenvValue(webApiKey)}`,
    `FIREBASE_CLIENT_EMAIL=${dotenvValue(clientEmail)}`,
    `FIREBASE_PRIVATE_KEY=${dotenvValue(privateKey)}`,
    `FIREBASE_SERVICE_ACCOUNT=${dotenvValue(serviceAccountPath)}`,
    `CREDENTIAL_PEPPER=${dotenvValue(credentialPepper)}`,
    `ALLOWED_ORIGINS=${dotenvValue(options.allowedOrigins)}`,
    '',
  ].join('\n');

  writePrivate(publicEnvPath, publicEnv);
  writePrivate(workerEnvPath, workerEnv);
  console.log('已建立 .env.local 與 worker/.dev.vars。');
  console.log('已產生或保留 CREDENTIAL_PEPPER；未輸出 pepper、私鑰或任何登入憑證。');
  console.log('下一步：npm run setup:check、npm run setup:firebase。');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : '本機設定建立失敗。');
  process.exitCode = 1;
}
