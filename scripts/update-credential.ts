import { resolve } from 'node:path';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isParticipantId, PARTICIPANTS } from '../shared/domain';
import { closeAdminApps, createAdminContext } from './lib/firebase-admin';

interface Options {
  uid?: string;
  participantId?: string;
  credential?: string;
  credentialStdin: boolean;
  serviceAccountPath?: string;
}

function parseOptions(argv: string[]): Options {
  const options: Options = { credentialStdin: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--uid') options.uid = argv[++index];
    else if (argument === '--id' || argument === '--participant') options.participantId = argv[++index];
    else if (argument === '--credential') options.credential = argv[++index];
    else if (argument === '--credential-stdin') options.credentialStdin = true;
    else if (argument === '--service-account') options.serviceAccountPath = argv[++index];
    else if (argument === '--help' || argument === '-h') {
      console.log(`
更新 Firebase 登入憑證

用法：
  read -r -s -p '新憑證：' CREDENTIAL; printf '\\n'; printf '%s' "$CREDENTIAL" | npm run credentials:update -- --id jacky --credential-stdin; unset CREDENTIAL

憑證只會送進 Firebase Admin SDK，不會寫入 RTDB、前端或 repository。
`);
      process.exit(0);
    } else if (argument) {
      throw new Error(`未知選項：${argument}。使用 --help 查看用法。`);
    }
  }
  return options;
}

function resolveUid(options: Options): string {
  if (options.uid) return options.uid;
  if (options.participantId === 'host') return 'host-main';
  if (options.participantId && isParticipantId(options.participantId)) return `participant-${options.participantId}`;
  throw new Error('請提供 --uid host-main 或 --id <參加者 ID>。');
}

function validateCredential(uid: string, credential: string): void {
  if (uid === 'host-main') {
    if (!/^host\d{4}$/u.test(credential)) throw new Error('主持人憑證必須是 host 加四位數字，例如 host0421。');
    return;
  }
  if (!/^\d{4}$/u.test(credential)) throw new Error('參加者憑證必須是四位數字，例如 0421。');
}

function opaquePassword(uid: string, credential: string, pepper: string): string {
  return createHmac('sha256', pepper)
    .update(`${uid}:${credential}`, 'utf8')
    .digest('base64')
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
}

function expectedEmail(uid: string): string {
  return `${uid}@annual-festival.invalid`;
}

function isKnownUid(uid: string): boolean {
  return uid === 'host-main' || PARTICIPANTS.some((participant) => `participant-${participant.id}` === uid);
}

async function main(): Promise<void> {
  try {
    const options = parseOptions(process.argv.slice(2));
    const uid = resolveUid(options);
    if (!isKnownUid(uid)) {
      throw new Error(`UID ${uid} 不在固定 9 位參加者與主持人清單中；為避免改錯帳戶，操作已停止。`);
    }
    let credential = options.credential;
    if (options.credentialStdin) {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
      credential = Buffer.concat(chunks).toString('utf8').trim();
    }
    if (!credential) throw new Error('請提供 --credential；不要把新的 PIN 寫入前端或資料庫。');
    validateCredential(uid, credential);

    const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
    const context = createAdminContext({ repoRoot, serviceAccountPath: options.serviceAccountPath });
    const user = await context.auth.getUser(uid);
    if (user.email !== expectedEmail(uid)) {
      throw new Error(`Firebase UID ${uid} 的 email 不符合預期；為避免改錯帳戶，操作已停止。`);
    }

    await context.auth.updateUser(uid, { password: opaquePassword(uid, credential, context.credentialPepper) });
    console.log(`已更新 ${uid} 的 Firebase 憑證；未輸出憑證、pepper 或密碼雜湊。`);
  } finally {
    await closeAdminApps();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : '憑證更新失敗。';
  console.error(message);
  process.exitCode = 1;
});
