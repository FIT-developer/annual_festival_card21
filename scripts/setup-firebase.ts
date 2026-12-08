import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PARTICIPANTS, EVENT_ID, initialEvent } from '../shared/domain';
import { closeAdminApps, createAdminContext } from './lib/firebase-admin';
import { firstNonEmpty, loadEnvFile, mergeEnv } from './lib/env';

type SeedAccount = {
  uid: string;
  email: string;
  displayName: string;
  role: 'participant' | 'host';
  participantId?: string;
  credential: string;
};

interface Options {
  repoRoot: string;
  serviceAccountPath?: string;
  credentialPepper?: string;
  databaseUrl?: string;
  rulesPath: string;
  resetTestPins: boolean;
  dryRun: boolean;
}

function parseOptions(argv: string[]): Options {
  const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
  const options: Options = {
    repoRoot,
    rulesPath: resolve(repoRoot, 'firebase/database.rules.json'),
    resetTestPins: false,
    dryRun: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--service-account') options.serviceAccountPath = argv[++index];
    else if (argument === '--credential-pepper') options.credentialPepper = argv[++index];
    else if (argument === '--database-url') options.databaseUrl = argv[++index];
    else if (argument === '--rules') options.rulesPath = resolve(process.cwd(), argv[++index]);
    else if (argument === '--reset-test-pins') options.resetTestPins = true;
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--help' || argument === '-h') {
      console.log(`
Firebase 本機初始化

用法：
  npm run setup:firebase -- [選項]

選項：
  --service-account PATH  使用本機服務帳戶 JSON；預設 secrets/service-account.json 或 ADC
  --database-url URL      覆寫 FIREBASE_DATABASE_URL
  --rules PATH            覆寫規則檔；預設 firebase/database.rules.json
  --reset-test-pins       明確把 9 位參加者重設為 1111、主持人重設為 host1111
  --dry-run               只檢查設定與規則，不呼叫 Firebase 寫入
`);
      process.exit(0);
    } else if (argument) {
      throw new Error(`未知選項：${argument}。使用 --help 查看用法。`);
    }
  }
  return options;
}

function opaquePassword(uid: string, credential: string, pepper: string): string {
  return createHmac('sha256', pepper)
    .update(`${uid}:${credential}`, 'utf8')
    .digest('base64')
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
}

function seedAccounts(): SeedAccount[] {
  return [
    ...PARTICIPANTS.map((participant) => ({
      uid: `participant-${participant.id}`,
      email: `participant-${participant.id}@annual-festival.invalid`,
      displayName: participant.name,
      role: 'participant' as const,
      participantId: participant.id,
      credential: '1111',
    })),
    {
      uid: 'host-main',
      email: 'host-main@annual-festival.invalid',
      displayName: '主持人',
      role: 'host' as const,
      credential: 'host1111',
    },
  ];
}

function readRules(rulesPath: string): Record<string, unknown> {
  if (!existsSync(rulesPath)) throw new Error(`找不到 Firebase Rules：${rulesPath}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(rulesPath, 'utf8'));
  } catch {
    throw new Error(`Firebase Rules 不是有效 JSON：${rulesPath}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('rules' in parsed)) {
    throw new Error('Firebase Rules 必須包含最外層 rules 物件。');
  }
  return parsed as Record<string, unknown>;
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

async function seedAuth(context: ReturnType<typeof createAdminContext>, options: Options): Promise<void> {
  const accounts = seedAccounts();
  for (const account of accounts) {
    const password = opaquePassword(account.uid, account.credential, context.credentialPepper);
    let existing;
    try {
      existing = await context.auth.getUser(account.uid);
    } catch (error) {
      if (errorCode(error) !== 'auth/user-not-found') throw error;
      existing = null;
    }

    if (existing) {
      if (existing.email !== account.email) {
        throw new Error(`Firebase UID ${account.uid} 已存在，但 email 不符合預期；為避免覆蓋，初始化已停止。`);
      }
      if (options.resetTestPins) {
        await context.auth.updateUser(account.uid, { password });
        console.log(`已明確重設 ${account.uid} 的測試登入密碼。`);
      } else {
        console.log(`保留既有 Firebase 帳戶 ${account.uid}；未覆蓋現有密碼或角色。`);
      }
      continue;
    }

    const created = await context.auth.createUser({
      uid: account.uid,
      email: account.email,
      emailVerified: true,
      password,
      displayName: account.displayName,
      disabled: false,
    });
    await context.auth.setCustomUserClaims(created.uid, {
      role: account.role,
      ...(account.participantId ? { participantId: account.participantId } : {}),
    });
    console.log(`建立 Firebase 帳戶 ${account.uid}。`);
  }
}

async function seedInitialEvent(context: ReturnType<typeof createAdminContext>): Promise<void> {
  const eventRef = context.database.ref(`events/${EVENT_ID}`);
  const snapshot = await eventRef.once('value');
  if (snapshot.exists()) {
    console.log(`保留既有活動資料 events/${EVENT_ID}；未覆蓋目前輪次。`);
    return;
  }
  await eventRef.set(initialEvent(Date.now()));
  console.log(`建立初始活動資料 events/${EVENT_ID}。`);
}

async function main(): Promise<void> {
  try {
    const options = parseOptions(process.argv.slice(2));
    const env = mergeEnv(
      loadEnvFile(resolve(options.repoRoot, '.env.local')),
      loadEnvFile(resolve(options.repoRoot, 'worker/.dev.vars')),
      process.env as Record<string, string>,
    );
    const pepper = options.credentialPepper ?? firstNonEmpty(env.CREDENTIAL_PEPPER);
    const context = createAdminContext({
      repoRoot: options.repoRoot,
      serviceAccountPath: options.serviceAccountPath,
      credentialPepper: pepper,
      databaseUrl: options.databaseUrl,
    });
    const rules = readRules(options.rulesPath);

    console.log(`Firebase 專案：${context.projectId}`);
    console.log(`Realtime Database：${context.databaseUrl}`);
    console.log(`準備處理 ${seedAccounts().length} 個固定 UID 帳戶；不會輸出 PIN、pepper 或私鑰。`);

    if (options.dryRun) {
      console.log(`dry-run：已驗證服務帳戶設定與 Rules，未執行任何 Firebase 寫入。`);
      return;
    }

    await seedAuth(context, options);
    await seedInitialEvent(context);
    await context.database.setRules(rules);
    console.log('已發布 firebase/database.rules.json。');
    console.log('Firebase 初始化完成。');
  } finally {
    await closeAdminApps();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Firebase 初始化失敗。';
  console.error(message);
  process.exitCode = 1;
});
