import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

function parseArgs(argv) {
  const options = { strict: false };
  for (const argument of argv) {
    if (argument === '--strict') options.strict = true;
    else if (argument === '--help' || argument === '-h') {
      console.log('用法：node scripts/validate-free.mjs [--strict]');
      process.exit(0);
    } else throw new Error(`未知選項：${argument}`);
  }
  return options;
}

function readJson(path, label) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${label} 不是有效 JSON：${path}`);
  }
}

function report(ok, message) {
  console.log(`${ok ? 'OK' : 'BLOCKED'} ${message}`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const violations = [];
  const firebaseConfig = readJson(resolve(repoRoot, 'firebase.json'), 'firebase.json');
  const packageJson = readJson(resolve(repoRoot, 'package.json'), 'package.json');
  const wranglerPath = resolve(repoRoot, 'worker/wrangler.jsonc');
  const wranglerText = existsSync(wranglerPath) ? readFileSync(wranglerPath, 'utf8') : '';

  const functionsConfigured = Boolean(firebaseConfig?.functions) || Boolean(packageJson?.dependencies?.['firebase-functions']) || Boolean(packageJson?.devDependencies?.['firebase-functions']);
  report(!functionsConfigured, functionsConfigured ? 'Firebase Cloud Functions 設定或依賴存在；Spark 不可部署。' : '未設定 Firebase Cloud Functions。');
  if (functionsConfigured) violations.push('Cloud Functions');

  const paidCloudflareBindings = [
    'd1_databases', 'kv_namespaces', 'r2_buckets', 'durable_objects', 'queues',
    'hyperdrive', 'vectorize', 'containers', 'services', 'ai', 'browser_rendering',
  ];
  const foundBinding = paidCloudflareBindings.find((binding) => new RegExp(`"${binding}"\\s*:`, 'u').test(wranglerText));
  report(!foundBinding, foundBinding ? `Wrangler 設定含 ${foundBinding} 綁定；本專案預期只使用 Worker HTTP API。` : 'Wrangler 沒有額外付費服務綁定。');
  if (foundBinding) violations.push(`Cloudflare ${foundBinding}`);

  const unsupportedFirebaseProducts = ['firestore', 'storage', 'hosting'];
  const configuredProducts = unsupportedFirebaseProducts.filter((key) => Boolean(firebaseConfig?.[key]));
  report(configuredProducts.length === 0, configuredProducts.length ? `firebase.json 含未使用產品：${configuredProducts.join(', ')}。` : 'Firebase 設定只保留 Realtime Database。');
  if (configuredProducts.length) violations.push(...configuredProducts);

  report(true, '免費架構檢查不會查詢遠端 Firebase/Cloudflare 帳戶；請依 README 確認 Firebase 仍是 Spark、未綁 Cloud Billing。');
  if (violations.length > 0 && options.strict) {
    console.error(`\n免費架構檢查失敗：${violations.join(', ')}`);
    process.exitCode = 1;
  } else if (violations.length > 0) {
    console.log(`\n發現 ${violations.length} 項需要人工確認的設定。`);
  } else {
    console.log('\n免費架構檢查完成。');
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : '免費架構檢查失敗。');
  process.exitCode = 1;
}
