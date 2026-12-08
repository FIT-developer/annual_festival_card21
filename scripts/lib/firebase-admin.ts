import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applicationDefault, cert, deleteApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getDatabase, type Database } from 'firebase-admin/database';
import { firstNonEmpty, loadEnvFile, mergeEnv, type StringMap } from './env';

export interface AdminContext {
  app: App;
  auth: Auth;
  database: Database;
  projectId: string;
  databaseUrl: string;
  credentialPepper: string;
}

interface ServiceAccountJson {
  project_id?: unknown;
  client_email?: unknown;
  private_key?: unknown;
}

export interface AdminContextOptions {
  repoRoot: string;
  serviceAccountPath?: string;
  credentialPepper?: string;
  databaseUrl?: string;
}

/**
 * Close every Admin app opened by these short-lived CLI tools.  In particular,
 * the Realtime Database client keeps a connection alive after the last write;
 * leaving it open makes a successful seed command appear to hang.
 *
 * Cleanup must never mask the command's original error, so deletion failures
 * are deliberately absorbed after every app has been given a chance to close.
 */
export async function closeAdminApps(): Promise<void> {
  await Promise.allSettled(getApps().map((app) => deleteApp(app)));
}

function required(value: string | undefined, label: string): string {
  if (!value) throw new Error(`缺少 ${label}。請先完成本機設定，再重新執行。`);
  return value;
}

function readServiceAccount(filePath: string): ServiceAccount {
  let parsed: ServiceAccountJson;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8')) as ServiceAccountJson;
  } catch {
    throw new Error(`無法讀取服務帳戶 JSON：${filePath}`);
  }

  const projectId = typeof parsed.project_id === 'string' ? parsed.project_id : undefined;
  const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email : undefined;
  const privateKey = typeof parsed.private_key === 'string' ? parsed.private_key : undefined;
  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('服務帳戶 JSON 缺少必要欄位。請使用 Firebase/Google Cloud 下載的原始 JSON。');
  }
  return { projectId, clientEmail, privateKey };
}

function envFor(repoRoot: string): StringMap {
  return mergeEnv(
    loadEnvFile(resolve(repoRoot, '.env.local')),
    loadEnvFile(resolve(repoRoot, 'worker/.dev.vars')),
    process.env as StringMap,
  );
}

function defaultServiceAccountPath(repoRoot: string): string | undefined {
  const candidate = resolve(repoRoot, 'secrets/service-account.json');
  return existsSync(candidate) ? candidate : undefined;
}

export function createAdminContext(options: AdminContextOptions): AdminContext {
  const env = envFor(options.repoRoot);
  const serviceAccountPath = options.serviceAccountPath
    ? resolve(process.cwd(), options.serviceAccountPath)
    : firstNonEmpty(env.FIREBASE_SERVICE_ACCOUNT) ?? defaultServiceAccountPath(options.repoRoot);

  const databaseUrl = required(
    options.databaseUrl ?? firstNonEmpty(env.FIREBASE_DATABASE_URL, env.VITE_FIREBASE_DATABASE_URL),
    'FIREBASE_DATABASE_URL（或 VITE_FIREBASE_DATABASE_URL）',
  );
  const pepper = required(
    options.credentialPepper ?? firstNonEmpty(env.CREDENTIAL_PEPPER),
    'CREDENTIAL_PEPPER（請與 Worker 使用同一個值）',
  );
  if (pepper.length < 16) throw new Error('CREDENTIAL_PEPPER 太短；請使用 setup:prepare 產生的隨機值。');

  let projectId = firstNonEmpty(env.FIREBASE_PROJECT_ID, env.VITE_FIREBASE_PROJECT_ID);
  const credential = serviceAccountPath
    ? (() => {
        if (!existsSync(serviceAccountPath)) throw new Error(`找不到服務帳戶 JSON：${serviceAccountPath}`);
        const serviceAccount = readServiceAccount(serviceAccountPath);
        projectId = projectId ?? serviceAccount.projectId;
        return cert(serviceAccount);
      })()
    : applicationDefault();

  projectId = required(projectId, 'FIREBASE_PROJECT_ID（或服務帳戶 JSON 的 project_id）');
  const app = getApps()[0] ?? initializeApp({ credential, databaseURL: databaseUrl, projectId });
  return {
    app,
    auth: getAuth(app),
    database: getDatabase(app),
    projectId,
    databaseUrl,
    credentialPepper: pepper,
  };
}
