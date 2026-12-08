import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const requiredSecrets = [
  'FIREBASE_PROJECT_ID',
  'FIREBASE_DATABASE_URL',
  'FIREBASE_WEB_API_KEY',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
  'CREDENTIAL_PEPPER',
  'ALLOWED_ORIGINS',
];

function parseArgs(argv) {
  const options = {
    envPath: resolve(repoRoot, 'worker/.dev.vars'),
    configPath: resolve(repoRoot, 'worker/wrangler.jsonc'),
    dryRun: false,
    skipSecrets: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--env') options.envPath = resolve(process.cwd(), argv[++index]);
    else if (argument === '--config') options.configPath = resolve(process.cwd(), argv[++index]);
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--skip-secrets') options.skipSecrets = true;
    else if (argument === '--help' || argument === '-h') {
      console.log(`
上傳 Worker secrets 並部署

用法：
  npm run worker:deploy:free
  npm run worker:deploy:free -- --dry-run

secrets 由 worker/.dev.vars 讀取後經 stdin 傳給 Wrangler，絕不放在 CLI 參數或輸出中。
`);
      process.exit(0);
    } else throw new Error(`未知選項：${argument}`);
  }
  return options;
}

function parseEnv(path) {
  if (!existsSync(path)) throw new Error(`找不到 Worker 設定：${path}`);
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

function runWrangler(args, input) {
  const result = spawnSync('npx', ['--no-install', 'wrangler', ...args], {
    cwd: repoRoot,
    input,
    stdio: ['pipe', 'inherit', 'inherit'],
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Wrangler 執行失敗（exit ${result.status ?? 'unknown'}）。`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(options.configPath)) throw new Error(`找不到 Wrangler config：${options.configPath}`);

  const freeCheck = spawnSync(process.execPath, [resolve(repoRoot, 'scripts/validate-free.mjs'), '--strict'], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  if (freeCheck.status !== 0) throw new Error('免費架構檢查未通過，停止部署。');

  const env = parseEnv(options.envPath);
  const missing = requiredSecrets.filter((key) => typeof env[key] !== 'string' || !env[key].trim());
  if (missing.length > 0 && !options.skipSecrets) {
    throw new Error(`Worker secrets 缺少：${missing.join(', ')}。請先執行 setup:prepare。`);
  }

  if (options.dryRun) {
    console.log('dry-run：已檢查 Wrangler config、Worker secrets 與免費架構，未上傳 secrets 或部署。');
    return;
  }

  if (!options.skipSecrets) {
    const secretPayload = Object.fromEntries(requiredSecrets.map((key) => [key, env[key]]));
    console.log('上傳 Worker secrets（只顯示欄位名稱，不顯示內容）…');
    runWrangler(['secret', 'bulk', '--config', options.configPath], JSON.stringify(secretPayload));
  }
  console.log('部署 Worker…');
  runWrangler(['deploy', '--config', options.configPath, '--strict']);
  console.log('Worker 部署完成。');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Worker 部署失敗。');
  process.exitCode = 1;
}
