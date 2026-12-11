import { importPKCS8, SignJWT } from 'jose';
import {
  CompetitionError,
  createCompetition,
  normalizeCompetition,
  parseCompetitionCommand,
  type Competition,
  type CompetitionCommand,
} from '../../shared/competition';
import {
  acknowledgeMatchResult as acknowledgeOnlineMatchResult,
  applyHostCommand as applyOnlineHostCommand,
  confirmChoice as confirmOnlineChoice,
  createOnlineGame,
  dealRound as dealOnlineRound,
  drawHorseCard as drawOnlineHorseCard,
  revealHorseCard as revealOnlineHorseCard,
  confirmHorseChallenge as confirmOnlineHorseChallenge,
  getHorseOutcome as getOnlineHorseOutcome,
  advanceHorseReveal,
  startHorseBattle as startOnlineHorseBattle,
  getOwnHand as getOnlineOwnHand,
  normalizeOnlineGame,
  projectCompetition,
  OnlineGameError,
  type OnlineGame,
  type OwnHand,
} from '../../shared/online-game';
import {
  DRAW_DURATION_MS,
  DRAW_SLOTS,
  EVENT_ID,
  GAME_RULES_VERSION,
  GROUPS,
  PARTICIPANTS,
  type EventSnapshot,
  type GroupId,
  type ParticipantId,
  type Role,
  type Session,
  checkedInCount,
  rulesReadCount,
  initialEvent,
  isParticipantId,
  validateAssignments,
} from '../../shared/domain';

/**
 * The worker deliberately keeps all secrets in bindings.  Nothing in this
 * file contains a usable participant or host password.
 */
export interface WorkerEnv {
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_DATABASE_URL?: string;
  FIREBASE_WEB_API_KEY?: string;
  FIREBASE_CLIENT_EMAIL?: string;
  FIREBASE_PRIVATE_KEY?: string;
  CREDENTIAL_PEPPER?: string;
  ALLOWED_ORIGINS?: string;
}

export interface WorkerDeps {
  /** Network seam used by tests; defaults to the Worker global fetch. */
  fetch?: typeof fetch;
  /** Injectable clock for deterministic event/rate-limit tests. */
  now?: () => number;
  /** Injectable cryptographically secure byte source for tests. */
  randomBytes?: (length: number) => Uint8Array;
  /** Optional signer seam; production uses Firebase service-account RS256. */
  mintCustomToken?: (uid: string, claims: Record<string, unknown>) => Promise<string>;
  /** Optional admin OAuth seam; production exchanges a service-account JWT. */
  adminAccessToken?: () => Promise<string>;
}

interface FirebaseIdentity {
  localId: string;
  disabled: boolean;
}

interface SignInResult {
  localId: string;
  idToken: string;
}

interface RtdbRead<T> {
  value: T;
  etag: string;
}

interface RateLimitRecord {
  windowStartedAt: number;
  attempts: number;
}

interface DrawValue {
  id: string;
  assignments: Record<ParticipantId, GroupId>;
  startedAt: number;
  revealAt: number;
}

const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const PARTICIPANT_ATTEMPTS = 5;
const HOST_ATTEMPTS = 10;
const IP_ATTEMPTS = 100;
const CAS_RETRIES = 6;
const EVENT_CAS_RETRIES = 12;
// A simultaneous tiebreak may receive eight independent choices at once.
const ONLINE_GAME_CAS_RETRIES = 10;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_EVENT_BYTES = 64 * 1024;
const MAX_PUBLIC_COMPETITION_BYTES = 512 * 1024;
const MAX_PRIVATE_ONLINE_GAME_BYTES = 1024 * 1024;
const FIREBASE_TOKEN_AUDIENCE = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
// Least-privilege scopes for Firebase Realtime Database REST plus the service
// account identity required by Google's OAuth exchange.  These are narrower
// than the legacy cloud-platform-only scope.
const FIREBASE_ADMIN_SCOPES = 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email';
const AUTH_BASE_URL = 'https://identitytoolkit.googleapis.com/v1';

const PARTICIPANT_BY_ID = new Map(PARTICIPANTS.map((participant) => [participant.id, participant]));

const jsonHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

export type ErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'INVALID_CREDENTIAL'
  | 'RATE_LIMITED'
  | 'NOT_READY'
  | 'ROUND_CONFLICT'
  | 'UPSTREAM_UNAVAILABLE'
  | 'CONFIGURATION_ERROR'
  | 'CONFLICT'
  | 'INTERNAL_ERROR';

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly publicMessage: string;

  constructor(code: ErrorCode, publicMessage: string, status: number) {
    super(publicMessage);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  // btoa is available in Workers and current Node runtimes used by Vitest.
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * Derive the opaque password stored in Firebase Auth.
 *
 * This exact function is also used by the local Firebase seeding script:
 * HMAC-SHA256(CREDENTIAL_PEPPER, `${uid}:${credential}`), base64url.
 */
export async function deriveOpaquePassword(uid: string, credential: string, pepper: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', utf8(pepper) as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', key, utf8(`${uid}:${credential}`) as BufferSource);
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function hashIp(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', utf8(ip) as BufferSource);
  return bytesToBase64Url(new Uint8Array(digest));
}

function nowMs(deps: WorkerDeps): number {
  return Math.floor((deps.now ?? Date.now)());
}

function defaultFetcher(): typeof fetch {
  // Cloudflare's native fetch is a WebIDL method and requires the global
  // receiver.  Store a bound function so calling it through a class instance
  // cannot trigger an Illegal invocation error in the Worker runtime.  Test
  // fetchers remain untouched so they can retain their own binding semantics.
  return globalThis.fetch.bind(globalThis) as typeof fetch;
}

function randomBytes(deps: WorkerDeps, length: number): Uint8Array {
  if (deps.randomBytes) return deps.randomBytes(length);
  const output = new Uint8Array(length);
  crypto.getRandomValues(output);
  return output;
}

function configured(env: WorkerEnv): boolean {
  return [
    env.FIREBASE_PROJECT_ID,
    env.FIREBASE_DATABASE_URL,
    env.FIREBASE_WEB_API_KEY,
    env.FIREBASE_CLIENT_EMAIL,
    env.FIREBASE_PRIVATE_KEY,
    env.CREDENTIAL_PEPPER,
    env.ALLOWED_ORIGINS,
  ].every((value) => typeof value === 'string' && value.trim().length > 0);
}

function requireConfigured(env: WorkerEnv): void {
  if (!configured(env)) throw new ApiError('CONFIGURATION_ERROR', '服務尚未完成設定，請稍後再試。', 503);
}

function normalizePrivateKey(value: string): string {
  return value.replace(/\\n/g, '\n').trim();
}

function originList(env: WorkerEnv): string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function isAllowedOrigin(origin: string | null, env: WorkerEnv): boolean {
  if (!origin) return true;
  return originList(env).includes(origin);
}

function safeIp(request: Request): string {
  // Cloudflare's CF-Connecting-IP is the canonical client address.  In local
  // dev/tests the common X-Forwarded-For fallback is useful.  We hash it before
  // it ever reaches RTDB and never log it.
  return request.headers.get('CF-Connecting-IP') ?? request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ?? 'unknown';
}

function participantSession(participantId: ParticipantId): Session {
  const participant = PARTICIPANT_BY_ID.get(participantId);
  return { role: 'participant', participantId, displayName: participant?.name ?? participantId };
}

function hostSession(): Session {
  return { role: 'host', displayName: '主持人' };
}

function stableUidFor(role: Role, participantId?: ParticipantId): string {
  return role === 'host' ? 'host-main' : `participant-${participantId}`;
}

function sessionForUid(uid: string): Session | null {
  if (uid === 'host-main') return hostSession();
  if (!uid.startsWith('participant-')) return null;
  const participantId = uid.slice('participant-'.length);
  return isParticipantId(participantId) ? participantSession(participantId) : null;
}

function publicError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError('INTERNAL_ERROR', '服務暫時無法完成要求，請稍後再試。', 500);
}

function errorResponse(error: unknown, request: Request, env: WorkerEnv): Response {
  const normalized = publicError(error);
  return makeResponse(
    { error: { code: normalized.code, message: normalized.publicMessage } },
    normalized.status,
    request,
    env,
  );
}

function makeResponse(body: unknown, status: number, request: Request, env: WorkerEnv, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(jsonHeaders);
  headers.set('vary', 'Origin');
  for (const [name, value] of Object.entries(extraHeaders ?? {})) headers.set(name, value);
  const origin = request.headers.get('Origin');
  if (origin && isAllowedOrigin(origin, env)) {
    headers.set('access-control-allow-origin', origin);
    headers.set('access-control-allow-credentials', 'true');
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function emptyResponse(status: number, request: Request, env: WorkerEnv, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('vary', 'Origin');
  const origin = request.headers.get('Origin');
  if (origin && isAllowedOrigin(origin, env)) {
    headers.set('access-control-allow-origin', origin);
    headers.set('access-control-allow-credentials', 'true');
  }
  return new Response(null, { status, headers });
}

function firebaseErrorMessage(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const error = (value as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return '';
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : '';
}

/**
 * Emit only bounded, allow-listed upstream metadata.  This is intentionally
 * server-side telemetry: API responses continue to expose generic Chinese
 * messages and never include these diagnostics.
 */
function logUpstreamFailure(
  stage: 'oauthTokenExchange' | 'oauthAssertionSign' | 'signInWithPassword',
  status: number | null,
  errorCode: unknown,
  errorName: unknown,
): void {
  const allowed = new Set([
    'UNKNOWN', 'Error', 'TypeError', 'DOMException', 'OperationError', 'DataError',
    'InvalidAccessError', 'AbortError', 'TimeoutError', 'ERR_INVALID_ARG_TYPE',
    'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', 'ERR_JOSE_ALG_NOT_ALLOWED', 'ERR_JWT_INVALID',
    'invalid_grant', 'invalid_client', 'invalid_scope', 'invalid_request',
    'unauthorized_client', 'access_denied', 'INVALID_PASSWORD', 'EMAIL_NOT_FOUND',
    'INVALID_LOGIN_CREDENTIALS', 'USER_DISABLED', 'TOKEN_EXPIRED', 'INVALID_ID_TOKEN',
    'OPERATION_NOT_ALLOWED', 'API_KEY_INVALID', 'CONFIGURATION_NOT_FOUND',
    'TOO_MANY_ATTEMPTS_TRY_LATER', 'missing_access_token', 'invalid_json',
    'invalid_response', 'missing_identity_fields', 'identity_mismatch', 'unexpected_local_id',
  ]);
  const safe = (value: unknown): string => typeof value === 'string' && allowed.has(value) ? value : 'UNKNOWN';
  try {
    console.warn(JSON.stringify({
      service: 'annual-festival-worker',
      stage,
      status,
      errorcode: safe(errorCode),
      errorname: safe(errorName),
    }));
  } catch {
    // Logging must never change the authentication failure path.
  }
}

function thrownErrorMetadata(error: unknown): { errorCode: string; errorName: string } {
  if (!error || typeof error !== 'object') return { errorCode: 'UNKNOWN', errorName: 'UNKNOWN' };
  const record = error as { code?: unknown; name?: unknown };
  return {
    errorCode: typeof record.code === 'string' || typeof record.code === 'number' ? String(record.code) : 'UNKNOWN',
    errorName: typeof record.name === 'string' ? record.name : 'UNKNOWN',
  };
}

function firebaseFailureMetadata(value: unknown): { errorCode: unknown; errorName: unknown } {
  if (!value || typeof value !== 'object') return { errorCode: 'UNKNOWN', errorName: 'UNKNOWN' };
  const error = (value as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return { errorCode: 'UNKNOWN', errorName: 'UNKNOWN' };
  const record = error as { code?: unknown; message?: unknown };
  return {
    errorCode: record.code ?? 'UNKNOWN',
    errorName: record.message ?? 'UNKNOWN',
  };
}

function oauthFailureMetadata(value: unknown): { errorCode: unknown; errorName: unknown } {
  if (!value || typeof value !== 'object') return { errorCode: 'UNKNOWN', errorName: 'UNKNOWN' };
  const record = value as { error?: unknown; error_description?: unknown };
  return {
    errorCode: record.error ?? 'UNKNOWN',
    errorName: record.error_description ?? record.error ?? 'UNKNOWN',
  };
}

function parseJsonBody(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new ApiError('BAD_REQUEST', '請提供有效的 JSON 資料。', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError('BAD_REQUEST', '請提供有效的資料。', 400);
  }
  return parsed as Record<string, unknown>;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new ApiError('BAD_REQUEST', '請以 application/json 格式傳送資料。', 400);
  }
  const lengthHeader = request.headers.get('Content-Length');
  const contentLength = lengthHeader ? Number(lengthHeader) : NaN;
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw new ApiError('BAD_REQUEST', '資料大小超過限制。', 400);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    throw new ApiError('BAD_REQUEST', '資料大小超過限制。', 400);
  }
  return parseJsonBody(text);
}

function validateParticipantCredential(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}$/.test(value);
}

function validateHostCredential(value: unknown): value is string {
  return typeof value === 'string' && /^host\d{4}$/.test(value);
}

function expectedCredentialUid(role: Role, participantId?: unknown): { uid: string; participantId?: ParticipantId } | null {
  if (role === 'host') return { uid: 'host-main' };
  return isParticipantId(participantId) ? { uid: stableUidFor('participant', participantId), participantId } : null;
}

function authEmail(uid: string): string {
  return `${uid}@annual-festival.invalid`;
}

function parseBearer(request: Request): string {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+([^\s]+)$/i.exec(header);
  if (!match) throw new ApiError('UNAUTHORIZED', '請先登入。', 401);
  return match[1];
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeDraw(value: unknown): DrawValue | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const draw = value as Record<string, unknown>;
  if (typeof draw.id !== 'string' || !draw.id || !validateAssignments(draw.assignments)) return null;
  if (!Number.isFinite(draw.startedAt) || !Number.isFinite(draw.revealAt)) return null;
  return {
    id: draw.id,
    assignments: draw.assignments,
    startedAt: draw.startedAt as number,
    revealAt: draw.revealAt as number,
  };
}

/** Normalize null/partial RTDB values so the client never receives null maps. */
export function normalizeEvent(value: unknown, now = Date.now()): EventSnapshot {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const checkedIn: EventSnapshot['checkedIn'] = {};
  const rawCheckedIn = raw.checkedIn;
  if (rawCheckedIn && typeof rawCheckedIn === 'object' && !Array.isArray(rawCheckedIn)) {
    for (const participant of PARTICIPANTS) {
      const candidate = (rawCheckedIn as Record<string, unknown>)[participant.id];
      if (candidate && typeof candidate === 'object' && Number.isFinite((candidate as Record<string, unknown>).checkedInAt)) {
        checkedIn[participant.id] = { checkedInAt: (candidate as { checkedInAt: number }).checkedInAt };
      }
    }
  }
  const draw = normalizeDraw(raw.draw);
  const rulesRead: NonNullable<EventSnapshot['rulesRead']> = {};
  if (raw.rulesRead && typeof raw.rulesRead === 'object') {
    for (const participant of PARTICIPANTS) {
      const entry = (raw.rulesRead as Record<string, { readAt?: unknown }>)[participant.id];
      if (entry && typeof entry.readAt === 'number' && Number.isFinite(entry.readAt)) rulesRead[participant.id] = { readAt: entry.readAt };
    }
  }
  const rawPhase = raw.phase;
  let phase: EventSnapshot['phase'] = 'WAITING';
  if (draw && (rawPhase === 'DRAWING' || rawPhase === 'REVEALED')) phase = rawPhase;
  else if (checkedInCount({ checkedIn } as EventSnapshot) === PARTICIPANTS.length) phase = 'READY';
  return {
    id: typeof raw.id === 'string' && raw.id === EVENT_ID ? EVENT_ID : EVENT_ID,
    // Event title is server-owned.  Do not reflect arbitrary RTDB text into
    // every authenticated response if an operator accidentally edits a node.
    title: '決戰 21 點 × 黑馬逆襲',
    phase,
    round: Number.isInteger(raw.round) && (raw.round as number) >= 1 ? raw.round as number : 1,
    checkedIn,
    draw,
    ...(raw.rulesVersion === GAME_RULES_VERSION ? { rulesVersion: GAME_RULES_VERSION, rulesRead } : {}),
    updatedAt: finiteNumber(raw.updatedAt, now),
    ...(typeof raw.competitionId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(raw.competitionId) ? { competitionId: raw.competitionId } : {}),
  };
}

function eventBytes(event: EventSnapshot): number {
  return new TextEncoder().encode(JSON.stringify(event)).byteLength;
}

function valueBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function assertEventSize(event: EventSnapshot): void {
  if (eventBytes(event) > MAX_EVENT_BYTES) throw new ApiError('INTERNAL_ERROR', '活動資料超過安全限制。', 500);
}

function assertPublicCompetitionSize(competition: Competition): void {
  if (valueBytes(competition) > MAX_PUBLIC_COMPETITION_BYTES)
    throw new ApiError('CONFLICT', '競賽紀錄已達容量上限，請保留現有戰績並聯絡管理者。', 409);
}

function assertPrivateOnlineGameSize(game: OnlineGame): void {
  if (valueBytes(game) > MAX_PRIVATE_ONLINE_GAME_BYTES)
    throw new ApiError('CONFLICT', '私人牌局資料已達容量上限，請保留現有戰績並聯絡管理者。', 409);
}

class ServiceAccountClient {
  private readonly fetcher: typeof fetch;
  private importedKey: CryptoKey | null = null;
  private accessToken: { value: string; expiresAt: number } | null = null;

  constructor(private readonly env: WorkerEnv, deps: WorkerDeps) {
    this.fetcher = deps.fetch ?? defaultFetcher();
  }

  private async signingKey(): Promise<CryptoKey> {
    if (this.importedKey) return this.importedKey;
    if (!this.env.FIREBASE_PRIVATE_KEY) throw new ApiError('CONFIGURATION_ERROR', '服務尚未完成設定，請稍後再試。', 503);
    try {
      this.importedKey = await importPKCS8(normalizePrivateKey(this.env.FIREBASE_PRIVATE_KEY), 'RS256');
      return this.importedKey;
    } catch (error) {
      const metadata = thrownErrorMetadata(error);
      logUpstreamFailure('oauthAssertionSign', null, metadata.errorCode, metadata.errorName);
      throw new ApiError('CONFIGURATION_ERROR', '服務尚未完成設定，請稍後再試。', 503);
    }
  }

  async accessTokenForAdmin(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.accessToken && this.accessToken.expiresAt > now + 60) return this.accessToken.value;
    if (!this.env.FIREBASE_CLIENT_EMAIL) throw new ApiError('CONFIGURATION_ERROR', '服務尚未完成設定，請稍後再試。', 503);
    const key = await this.signingKey();
    let assertion: string;
    try {
      assertion = await new SignJWT({ scope: FIREBASE_ADMIN_SCOPES })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
        .setIssuer(this.env.FIREBASE_CLIENT_EMAIL)
        .setSubject(this.env.FIREBASE_CLIENT_EMAIL)
        .setAudience(OAUTH_TOKEN_URL)
        .setIssuedAt(now)
        .setExpirationTime(now + 3600)
        .sign(key);
    } catch (error) {
      const metadata = thrownErrorMetadata(error);
      logUpstreamFailure('oauthAssertionSign', null, metadata.errorCode, metadata.errorName);
      throw new ApiError('CONFIGURATION_ERROR', '服務尚未完成設定，請稍後再試。', 503);
    }
    let response: Response;
    try {
      response = await this.fetcher(OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
      });
    } catch (error) {
      const metadata = thrownErrorMetadata(error);
      logUpstreamFailure('oauthTokenExchange', null, metadata.errorCode, metadata.errorName);
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務暫時無法連線，請稍後再試。', 503);
    }
    if (!response.ok) {
      let body: unknown = null;
      try { body = await response.clone().json(); } catch { /* metadata remains generic */ }
      const metadata = oauthFailureMetadata(body);
      logUpstreamFailure('oauthTokenExchange', response.status, metadata.errorCode, metadata.errorName);
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務暫時無法連線，請稍後再試。', 503);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      const metadata = thrownErrorMetadata(error);
      logUpstreamFailure('oauthTokenExchange', response.status, 'invalid_json', metadata.errorName);
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務回應無效，請稍後再試。', 503);
    }
    const token = body && typeof body === 'object' ? (body as { access_token?: unknown }).access_token : undefined;
    const expiresIn = body && typeof body === 'object' ? Number((body as { expires_in?: unknown }).expires_in) : 3600;
    if (typeof token !== 'string' || !token) {
      logUpstreamFailure('oauthTokenExchange', response.status, 'missing_access_token', 'invalid_response');
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務回應無效，請稍後再試。', 503);
    }
    this.accessToken = { value: token, expiresAt: now + (Number.isFinite(expiresIn) ? expiresIn : 3600) };
    return token;
  }

  async customToken(uid: string, claims: Record<string, unknown>): Promise<string> {
    if (!this.env.FIREBASE_CLIENT_EMAIL) throw new ApiError('CONFIGURATION_ERROR', '服務尚未完成設定，請稍後再試。', 503);
    const key = await this.signingKey();
    const now = Math.floor(Date.now() / 1000);
    try {
      // Firebase custom-token claims are nested under `claims`; top-level
      // role/participantId fields are not custom claims and are ignored by
      // Firebase when exchanging this token for an ID token.
      return await new SignJWT({ uid, claims })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
        .setIssuer(this.env.FIREBASE_CLIENT_EMAIL)
        .setSubject(this.env.FIREBASE_CLIENT_EMAIL)
        .setAudience(FIREBASE_TOKEN_AUDIENCE)
        .setIssuedAt(now)
        .setExpirationTime(now + 3600)
        .sign(key);
    } catch {
      throw new ApiError('CONFIGURATION_ERROR', '服務尚未完成設定，請稍後再試。', 503);
    }
  }
}

class FirebaseAuthClient {
  private readonly fetcher: typeof fetch;

  constructor(private readonly env: WorkerEnv, deps: WorkerDeps) {
    this.fetcher = deps.fetch ?? defaultFetcher();
  }

  private endpoint(method: string): string {
    return `${AUTH_BASE_URL}/accounts:${method}?key=${encodeURIComponent(this.env.FIREBASE_WEB_API_KEY ?? '')}`;
  }

  async signIn(uid: string, credential: string, pepper: string): Promise<SignInResult> {
    const password = await deriveOpaquePassword(uid, credential, pepper);
    let response: Response;
    try {
      response = await this.fetcher(this.endpoint('signInWithPassword'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: authEmail(uid), password, returnSecureToken: true }),
      });
    } catch (error) {
      const metadata = thrownErrorMetadata(error);
      logUpstreamFailure('signInWithPassword', null, metadata.errorCode, metadata.errorName);
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務暫時無法連線，請稍後再試。', 503);
    }
    let body: unknown = null;
    let bodyParseFailed = false;
    try { body = await response.json(); } catch { bodyParseFailed = true; }
    if (!response.ok) {
      const metadata = firebaseFailureMetadata(bodyParseFailed ? null : body);
      logUpstreamFailure('signInWithPassword', response.status, metadata.errorCode, metadata.errorName);
      // Do not distinguish wrong password, missing account, or disabled account.
      const message = firebaseErrorMessage(body);
      if (/INVALID_PASSWORD|EMAIL_NOT_FOUND|INVALID_LOGIN_CREDENTIALS|USER_DISABLED/i.test(message)) {
        throw new ApiError('INVALID_CREDENTIAL', '帳號或密碼錯誤。', 401);
      }
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務暫時無法使用，請稍後再試。', 503);
    }
    if (bodyParseFailed) {
      logUpstreamFailure('signInWithPassword', response.status, 'invalid_json', 'invalid_response');
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務回應無效，請稍後再試。', 503);
    }
    const result = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    if (typeof result.localId !== 'string' || typeof result.idToken !== 'string') {
      logUpstreamFailure('signInWithPassword', response.status, 'invalid_response', 'missing_identity_fields');
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務回應無效，請稍後再試。', 503);
    }
    if (result.localId !== uid) {
      logUpstreamFailure('signInWithPassword', response.status, 'identity_mismatch', 'unexpected_local_id');
      throw new ApiError('INVALID_CREDENTIAL', '帳號或密碼錯誤。', 401);
    }
    const identity = await this.lookup(result.idToken);
    if (identity.localId !== uid || identity.disabled) throw new ApiError('INVALID_CREDENTIAL', '帳號或密碼錯誤。', 401);
    return { localId: result.localId, idToken: result.idToken };
  }

  async lookup(idToken: string): Promise<FirebaseIdentity> {
    let response: Response;
    try {
      response = await this.fetcher(this.endpoint('lookup'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idToken }),
      });
    } catch {
      throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務暫時無法連線，請稍後再試。', 503);
    }
    let body: unknown = null;
    try { body = await response.json(); } catch { /* handled below */ }
    if (!response.ok) {
      if (response.status >= 500) throw new ApiError('UPSTREAM_UNAVAILABLE', '驗證服務暫時無法使用，請稍後再試。', 503);
      throw new ApiError('UNAUTHORIZED', '登入狀態已失效，請重新登入。', 401);
    }
    if (!body || typeof body !== 'object') {
      throw new ApiError('UNAUTHORIZED', '登入狀態已失效，請重新登入。', 401);
    }
    const users = (body as { users?: unknown }).users;
    const user = Array.isArray(users) && users[0] && typeof users[0] === 'object' ? users[0] as Record<string, unknown> : null;
    if (!user || typeof user.localId !== 'string') throw new ApiError('UNAUTHORIZED', '登入狀態已失效，請重新登入。', 401);
    return { localId: user.localId, disabled: user.disabled === true };
  }
}

class RtdbClient {
  private readonly fetcher: typeof fetch;
  private readonly serviceAccount: ServiceAccountClient;
  private readonly adminAccessTokenOverride?: () => Promise<string>;

  constructor(private readonly env: WorkerEnv, deps: WorkerDeps) {
    this.fetcher = deps.fetch ?? defaultFetcher();
    this.serviceAccount = new ServiceAccountClient(env, deps);
    this.adminAccessTokenOverride = deps.adminAccessToken;
  }

  private databaseUrl(): string {
    return (this.env.FIREBASE_DATABASE_URL ?? '').replace(/\/+$/, '');
  }

  private async bearer(): Promise<string> {
    return this.adminAccessTokenOverride ? this.adminAccessTokenOverride() : this.serviceAccount.accessTokenForAdmin();
  }

  async read<T>(path: string, withEtag = false): Promise<RtdbRead<T>> {
    const token = await this.bearer();
    let response: Response;
    try {
      response = await this.fetcher(`${this.databaseUrl()}/${path.replace(/^\/+/, '')}.json`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          ...(withEtag ? { 'X-Firebase-ETag': 'true' } : {}),
        },
      });
    } catch {
      throw new ApiError('UPSTREAM_UNAVAILABLE', '活動服務暫時無法連線，請稍後再試。', 503);
    }
    if (!response.ok) throw new ApiError('UPSTREAM_UNAVAILABLE', '活動資料暫時無法取得，請稍後再試。', 503);
    let value: T;
    try { value = await response.json() as T; } catch { throw new ApiError('UPSTREAM_UNAVAILABLE', '活動資料格式無效，請稍後再試。', 503); }
    return { value, etag: response.headers.get('ETag') ?? response.headers.get('etag') ?? 'null_etag' };
  }

  async write<T>(path: string, value: T, etag: string): Promise<boolean> {
    const token = await this.bearer();
    let response: Response;
    try {
      response = await this.fetcher(`${this.databaseUrl()}/${path.replace(/^\/+/, '')}.json`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'if-match': etag,
        },
        body: JSON.stringify(value),
      });
    } catch {
      throw new ApiError('UPSTREAM_UNAVAILABLE', '活動服務暫時無法連線，請稍後再試。', 503);
    }
    if (response.status === 412) return false;
    if (!response.ok) throw new ApiError('UPSTREAM_UNAVAILABLE', '活動資料暫時無法寫入，請稍後再試。', 503);
    return true;
  }
}

class AnnualFestivalService {
  private readonly auth: FirebaseAuthClient;
  private readonly rtdb: RtdbClient;
  private readonly serviceAccount: ServiceAccountClient;
  private readonly deps: WorkerDeps;

  constructor(private readonly env: WorkerEnv, deps: WorkerDeps = {}) {
    this.deps = deps;
    this.auth = new FirebaseAuthClient(env, deps);
    this.rtdb = new RtdbClient(env, deps);
    this.serviceAccount = new ServiceAccountClient(env, deps);
  }

  private serverTime(): number {
    return nowMs(this.deps);
  }

  private async customToken(uid: string, claims: Record<string, unknown>): Promise<string> {
    if (this.deps.mintCustomToken) return this.deps.mintCustomToken(uid, claims);
    return this.serviceAccount.customToken(uid, claims);
  }

  private async reserveRateLimit(request: Request, account: string, role: Role): Promise<void> {
    const ipHash = await hashIp(safeIp(request));
    const accountHash = await hashIp(account);
    const accountMaxAttempts = role === 'host' ? HOST_ATTEMPTS : PARTICIPANT_ATTEMPTS;
    // A shared household/network may contain all nine participants and a host,
    // so the IP bucket is a broad burst guard.  The account bucket remains
    // strict for each individual credential; keeping these dimensions separate
    // prevents either dimension from being rotated by an attacker.
    const ipMaxAttempts = IP_ATTEMPTS;
    // Keep independent IP and account buckets.  A combined key alone lets an
    // attacker rotate IPs to attack one account, or rotate account IDs from one
    // IP; both dimensions need their own CAS reservation.
    const reserveBucket = async (path: string, maxAttempts: number): Promise<void> => {
      for (let attempt = 0; attempt < CAS_RETRIES; attempt += 1) {
        const current = await this.rtdb.read<RateLimitRecord | null>(path, true);
        const now = this.serverTime();
        const raw = current.value && typeof current.value === 'object' ? current.value : null;
        const startedAt = raw && Number.isFinite(raw.windowStartedAt) ? raw.windowStartedAt : now;
        const withinWindow = now >= startedAt && now - startedAt < RATE_LIMIT_WINDOW_MS;
        const used = withinWindow && raw && Number.isFinite(raw.attempts) && raw.attempts >= 0 ? raw.attempts : 0;
        if (used >= maxAttempts) throw new ApiError('RATE_LIMITED', '嘗試次數過多，請五分鐘後再試。', 429);
        const next: RateLimitRecord = {
          windowStartedAt: withinWindow ? startedAt : now,
          attempts: used + 1,
        };
        if (await this.rtdb.write(path, next, current.etag)) return;
      }
      throw new ApiError('UPSTREAM_UNAVAILABLE', '服務忙碌中，請稍後再試。', 503);
    };
    await reserveBucket(`private/rateLimits/ip/${ipHash}`, ipMaxAttempts);
    await reserveBucket(`private/rateLimits/account/${accountHash}`, accountMaxAttempts);
  }

  private async eventRead(): Promise<RtdbRead<EventSnapshot>> {
    const current = await this.rtdb.read<unknown>(`events/${EVENT_ID}`, true);
    return { value: normalizeEvent(current.value, this.serverTime()), etag: current.etag };
  }

  private async eventCas(mutator: (event: EventSnapshot) => EventSnapshot | Promise<EventSnapshot>): Promise<EventSnapshot> {
    // Nine players may acknowledge or rejoin at the same moment.
    for (let attempt = 0; attempt < EVENT_CAS_RETRIES; attempt += 1) {
      const current = await this.eventRead();
      const candidate = await mutator(current.value);
      const next = candidate === current.value ? candidate : { ...candidate, updatedAt: Math.max(this.serverTime(), candidate.updatedAt, current.value.updatedAt + 1) };
      assertEventSize(next);
      if (await this.rtdb.write(`events/${EVENT_ID}`, next, current.etag)) return next;
    }
    throw new ApiError('CONFLICT', '活動狀態更新衝突，請稍後再試。', 409);
  }

  private assertEventRound(event: EventSnapshot, expectedRound: unknown): void {
    if (!Number.isInteger(expectedRound) || (expectedRound as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供活動場次，重新整理後再試。', 400);
    if (event.round !== expectedRound)
      throw new ApiError('ROUND_CONFLICT', '活動場次已變更，請確認目前場次後再操作。', 409);
  }

  private async markCheckIn(participantId: ParticipantId, expectedRound: number, skipIfChanged = false): Promise<EventSnapshot> {
    return this.eventCas((current) => {
      // A login already in flight may finish after a host opens a new event.
      // Keep the identity valid, but let that player explicitly rejoin the new event.
      if (skipIfChanged && current.round !== expectedRound) return current;
      this.assertEventRound(current, expectedRound);
      const checkedIn = { ...current.checkedIn };
      if (!checkedIn[participantId]) checkedIn[participantId] = { checkedInAt: this.serverTime() };
      let phase = current.phase;
      if (!current.draw) phase = checkedInCount({ ...current, checkedIn } as EventSnapshot) === PARTICIPANTS.length ? 'READY' : 'WAITING';
      return { ...current, checkedIn, phase, updatedAt: this.serverTime() };
    });
  }

  private async authenticate(request: Request): Promise<{ uid: string; session: Session }> {
    const idToken = parseBearer(request);
    const identity = await this.auth.lookup(idToken);
    const session = sessionForUid(identity.localId);
    if (!session || identity.disabled) throw new ApiError('UNAUTHORIZED', '登入狀態已失效，請重新登入。', 401);
    return { uid: identity.localId, session };
  }

  private async login(request: Request, role: Role): Promise<Response> {
    requireConfigured(this.env);
    const body = await readJsonBody(request);
    const participantId = role === 'participant' ? body.participantId : undefined;
    const credential = body.credential;
    const validCredential = role === 'participant' ? validateParticipantCredential(credential) : validateHostCredential(credential);
    const expected = expectedCredentialUid(role, participantId);
    if (!expected || !validCredential) throw new ApiError('BAD_REQUEST', role === 'participant' ? '請輸入正確的四位數密碼。' : '請輸入正確的主持人密碼。', 400);
    await this.reserveRateLimit(request, role === 'participant' ? `participant:${participantId}` : 'host', role);
    const loginRound = role === 'participant' ? (await this.eventRead()).value.round : undefined;
    const signIn = await this.auth.signIn(expected.uid, credential as string, this.env.CREDENTIAL_PEPPER!);
    const session = role === 'participant' ? participantSession(expected.participantId!) : hostSession();
    if (role === 'participant') await this.markCheckIn(expected.participantId!, loginRound!, true);
    const claims: Record<string, unknown> = { role };
    if (session.participantId) claims.participantId = session.participantId;
    const customToken = await this.customToken(signIn.localId, claims);
    return makeResponse({ customToken, session, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async checkIn(request: Request): Promise<Response> {
    requireConfigured(this.env);
    const authenticated = await this.authenticate(request);
    if (authenticated.session.role !== 'participant' || !authenticated.session.participantId) {
      throw new ApiError('FORBIDDEN', '只有參加者可以報到。', 403);
    }
    const body = await readJsonBody(request);
    if (!Number.isInteger(body.expectedRound) || (body.expectedRound as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供活動場次，重新整理後再試。', 400);
    const event = await this.markCheckIn(authenticated.session.participantId, body.expectedRound as number);
    return makeResponse({ event, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async status(request: Request): Promise<Response> {
    requireConfigured(this.env);
    await this.authenticate(request);
    let current = await this.eventRead();
    if (current.value.phase === 'DRAWING' && current.value.draw && this.serverTime() >= current.value.draw.revealAt) {
      const revealAt = current.value.draw.revealAt;
      current = { value: await this.eventCas((event) => {
        if (event.phase !== 'DRAWING' || !event.draw || event.draw.revealAt !== revealAt || this.serverTime() < event.draw.revealAt) return event;
        return { ...event, phase: 'REVEALED', updatedAt: this.serverTime() };
      }), etag: current.etag };
    }
    return makeResponse({ event: current.value, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async draw(request: Request): Promise<Response> {
    requireConfigured(this.env);
    const authenticated = await this.authenticate(request);
    if (authenticated.session.role !== 'host') throw new ApiError('FORBIDDEN', '只有主持人可以抽籤。', 403);
    const body = await readJsonBody(request);
    const event = await this.eventCas((current) => {
      this.assertEventRound(current, body.expectedRound);
      if (current.draw && (current.phase === 'DRAWING' || current.phase === 'REVEALED')) return current;
      if (checkedInCount(current) !== PARTICIPANTS.length) throw new ApiError('NOT_READY', '所有參加者報到後才能抽籤。', 409);
      const assignments = shuffleAssignments(this.deps, DRAW_SLOTS);
      const startedAt = this.serverTime() + 1500;
      const draw: DrawValue = {
        id: bytesToBase64Url(randomBytes(this.deps, 18)),
        assignments,
        startedAt,
        revealAt: startedAt + DRAW_DURATION_MS,
      };
      return { ...current, phase: 'DRAWING', draw, rulesVersion: GAME_RULES_VERSION, rulesRead: {}, updatedAt: this.serverTime() };
    });
    return makeResponse({ event, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async acknowledgeRules(request: Request): Promise<Response> {
    const { session } = await this.authenticate(request);
    if (session.role !== 'participant' || !session.participantId)
      throw new ApiError('FORBIDDEN', '只有參賽者可以確認已閱讀玩法。', 403);
    const body = await readJsonBody(request);
    if (body.rulesVersion !== GAME_RULES_VERSION)
      throw new ApiError('BAD_REQUEST', '玩法版本已更新，請重新開啟玩法說明。', 400);
    const event = await this.eventCas(current => {
      this.assertEventRound(current, body.expectedRound);
      if (!current.draw || this.serverTime() < current.draw.revealAt || current.rulesVersion !== GAME_RULES_VERSION)
        throw new ApiError('NOT_READY', '分組揭曉後才能確認本場玩法。', 409);
      if (current.rulesRead?.[session.participantId!]) return current;
      return { ...current, phase: 'REVEALED', rulesRead: { ...current.rulesRead, [session.participantId!]: { readAt: this.serverTime() } }, updatedAt: this.serverTime() };
    });
    return makeResponse({ event, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async newEvent(request: Request): Promise<Response> {
    requireConfigured(this.env);
    const authenticated = await this.authenticate(request);
    if (authenticated.session.role !== 'host') throw new ApiError('FORBIDDEN', '只有主持人可以開啟新場。', 403);
    const body = await readJsonBody(request);
    if (body.confirm !== 'NEW_EVENT') throw new ApiError('BAD_REQUEST', '請先確認開啟全新一場。', 400);
    // Only the current event pointer changes. Per-draw public competitions and
    // private decks remain under their old IDs and cannot bind to the new round.
    const event = await this.eventCas((current) => {
      this.assertEventRound(current, body.expectedRound);
      return { ...initialEvent(this.serverTime()), round: current.round + 1 };
    });
    return makeResponse({ event, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async reset(request: Request): Promise<Response> {
    requireConfigured(this.env);
    const authenticated = await this.authenticate(request);
    if (authenticated.session.role !== 'host') throw new ApiError('FORBIDDEN', '只有主持人可以重置活動。', 403);
    const body = await readJsonBody(request);
    if (body.confirm !== 'RESET' || !Number.isInteger(body.expectedRound) || (body.expectedRound as number) < 1) {
      throw new ApiError('BAD_REQUEST', '請確認重置指令與活動輪次。', 400);
    }
    const expectedRound = body.expectedRound as number;
    const event = await this.eventCas(async (current) => {
      if (current.round !== expectedRound) throw new ApiError('ROUND_CONFLICT', '活動輪次已變更，請重新整理後再試。', 409);
      if (current.competitionId) throw new ApiError('CONFLICT', '競賽已建立，不能使用分菜重置清除分組。戰績與分組已鎖定。', 409);
      // A worker restart or a failed start may leave the event claim behind
      // from the previous request.  Conversely, a legacy public competition
      // may exist without the claim.  In both cases reset must remain a
      // destructive operation only before any competition aggregate exists.
      if (current.draw && await this.hasCompetitionDocument(current.draw.id))
        throw new ApiError('CONFLICT', '競賽已建立，不能使用分菜重置清除分組。戰績與分組已鎖定。', 409);
      return { ...initialEvent(this.serverTime()), round: current.round + 1, updatedAt: this.serverTime() };
    });
    return makeResponse({ event, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private onlineGamePath(drawId: string): string {
    return `private/onlineGames/${drawId}`;
  }

  private publicCompetitionPath(drawId: string): string {
    return `competitions/${drawId}`;
  }

  private async readOnlineGame(drawId: string): Promise<RtdbRead<OnlineGame | null>> {
    const current = await this.rtdb.read<unknown>(this.onlineGamePath(drawId), true);
    if (current.value === null || current.value === undefined)
      return { value: null, etag: current.etag };
    if (valueBytes(current.value) > MAX_PRIVATE_ONLINE_GAME_BYTES)
      throw new ApiError('CONFLICT', '私人牌局資料已達容量上限，請保留現有戰績並聯絡管理者。', 409);
    let game: OnlineGame | null;
    try {
      game = normalizeOnlineGame(current.value);
    } catch (error) {
      if (error instanceof OnlineGameError)
        throw new ApiError('CONFLICT', '私人牌局資料格式需要檢查，已保留原資料。', 409);
      throw error;
    }
    if (!game) throw new ApiError('CONFLICT', '私人牌局資料格式需要檢查，已保留原資料。', 409);
    assertPrivateOnlineGameSize(game);
    return { value: game, etag: current.etag };
  }

  private async readPublicCompetition(drawId: string): Promise<RtdbRead<Competition | null>> {
    const current = await this.rtdb.read<unknown>(this.publicCompetitionPath(drawId), true);
    if (current.value === null || current.value === undefined)
      return { value: null, etag: current.etag };
    if (valueBytes(current.value) > MAX_PUBLIC_COMPETITION_BYTES)
      throw new ApiError('CONFLICT', '競賽紀錄已達容量上限，請保留現有戰績並聯絡管理者。', 409);
    let competition: Competition | null;
    try {
      competition = normalizeCompetition(current.value);
    } catch (error) {
      if (error instanceof CompetitionError)
        throw new ApiError('CONFLICT', '競賽紀錄格式需要檢查，已保留原資料。', 409);
      throw error;
    }
    if (!competition) throw new ApiError('CONFLICT', '競賽紀錄格式需要檢查，已保留原資料。', 409);
    assertPublicCompetitionSize(competition);
    return { value: competition, etag: current.etag };
  }

  private validateCompetitionBinding(
    competition: Competition,
    drawId: string,
    event: EventSnapshot,
  ): void {
    if (
      competition.drawId !== drawId ||
      competition.eventRound !== event.round ||
      competition.eventId !== EVENT_ID
    )
      throw new ApiError('CONFLICT', '競賽與分組資料不一致，請聯絡管理者。', 409);
  }

  private validateOnlineGameBinding(game: OnlineGame, drawId: string, event: EventSnapshot): void {
    if (!game.competition) throw new ApiError('CONFLICT', '私人牌局缺少競賽資料。', 409);
    this.validateCompetitionBinding(game.competition, drawId, event);
  }

  private assertDrawAndRound(
    event: EventSnapshot,
    drawId: string,
    expectedRound: unknown,
  ): void {
    if (!Number.isInteger(expectedRound) || (expectedRound as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供活動輪次。', 400);
    if (event.draw?.id !== drawId || event.round !== expectedRound)
      throw new ApiError('ROUND_CONFLICT', '分組輪次已變更，請重新整理。', 409);
  }

  private async hasCompetitionDocument(drawId: string): Promise<boolean> {
    const privateDocument = await this.rtdb.read<unknown>(this.onlineGamePath(drawId), false);
    if (privateDocument.value !== null && privateDocument.value !== undefined) return true;
    const publicDocument = await this.rtdb.read<unknown>(this.publicCompetitionPath(drawId), false);
    return publicDocument.value !== null && publicDocument.value !== undefined;
  }

  /**
   * Create/migrate the private aggregate without ever replacing an existing
   * private document.  A legacy public competition is the migration source;
   * its assignments, matches, history and version remain intact.
   */
  private async ensureOnlineGame(drawId: string, event: EventSnapshot): Promise<OnlineGame> {
    for (let attempt = 0; attempt < CAS_RETRIES; attempt += 1) {
      const current = await this.readOnlineGame(drawId);
      if (current.value) {
        this.validateOnlineGameBinding(current.value, drawId, event);
        return current.value;
      }
      const publicCurrent = await this.readPublicCompetition(drawId);
      let base = publicCurrent.value;
      if (base) this.validateCompetitionBinding(base, drawId, event);
      if (!base) base = createCompetition(event, this.serverTime());
      const candidate = createOnlineGame(base);
      assertPrivateOnlineGameSize(candidate);
      if (await this.rtdb.write(this.onlineGamePath(drawId), candidate, current.etag)) return candidate;
    }
    throw new ApiError('CONFLICT', '其他裝置正在建立競賽，請稍後再試。', 409);
  }

  /** Publish only a newer projection.  A slow request can never roll public
   * state backwards after a newer private CAS has succeeded. */
  private async publishProjection(game: OnlineGame): Promise<boolean> {
    const projection = projectCompetition(game);
    assertPublicCompetitionSize(projection);
    for (let attempt = 0; attempt < CAS_RETRIES; attempt += 1) {
      const current = await this.readPublicCompetition(projection.drawId);
      if (
        current.value &&
        (current.value.drawId !== projection.drawId ||
          current.value.eventId !== projection.eventId ||
          current.value.eventRound !== projection.eventRound)
      )
        throw new ApiError('CONFLICT', '競賽與分組資料不一致，請聯絡管理者。', 409);
      if (current.value && current.value.version >= projection.version) return true;
      if (await this.rtdb.write(this.publicCompetitionPath(projection.drawId), projection, current.etag)) return true;
    }
    return false;
  }

  /** Projection is a cache of the private authority; a failed publication
   * must never roll back or discard a successful private update. */
  private async publishProjectionBestEffort(game: OnlineGame): Promise<void> {
    try {
      await this.publishProjection(game);
    } catch {
      // status can repair the projection later.  Deliberately do not include
      // private state, card values, or upstream response data in logs/errors.
    }
  }

  private async migrateOrReadOnlineGame(
    drawId: string,
    event: EventSnapshot,
    allowCreate: boolean,
  ): Promise<OnlineGame | null> {
    const privateCurrent = await this.readOnlineGame(drawId);
    if (privateCurrent.value) {
      this.validateOnlineGameBinding(privateCurrent.value, drawId, event);
      return privateCurrent.value;
    }
    const publicCurrent = await this.readPublicCompetition(drawId);
    if (publicCurrent.value) {
      this.validateCompetitionBinding(publicCurrent.value, drawId, event);
      return this.ensureOnlineGame(drawId, event);
    }
    if (allowCreate) return this.ensureOnlineGame(drawId, event);
    return null;
  }

  private async mutateOnlineGame(
    drawId: string,
    event: EventSnapshot,
    mutator: (game: OnlineGame) => OnlineGame,
    expectedVersion?: number,
    allowVersionMismatchReplay = false,
  ): Promise<{ game: OnlineGame; changed: boolean }> {
    for (let attempt = 0; attempt < ONLINE_GAME_CAS_RETRIES; attempt += 1) {
      // Revalidate on every CAS retry: a request that was waiting on another
      // player's write must stop if the host has opened a fresh event.
      this.assertDrawAndRound((await this.eventRead()).value, drawId, event.round);
      const current = await this.readOnlineGame(drawId);
      if (!current.value) throw new ApiError('NOT_READY', '請先建立本輪競賽。', 409);
      this.validateOnlineGameBinding(current.value, drawId, event);
      const beforeVersion = current.value.competition.version;
      if (
        expectedVersion !== undefined &&
        expectedVersion !== beforeVersion &&
        !allowVersionMismatchReplay
      )
        throw new ApiError('CONFLICT', '競賽資料已更新，請確認最新內容後再提交。', 409);
      const candidate = mutator(current.value);
      if (!candidate || !candidate.competition)
        throw new ApiError('CONFLICT', '私人牌局更新結果無效。', 409);
      const changed = candidate.competition.version !== beforeVersion;
      if (!changed) return { game: current.value, changed: false };
      if (expectedVersion !== undefined && expectedVersion !== beforeVersion)
        throw new ApiError('CONFLICT', '競賽資料已更新，請確認最新內容後再提交。', 409);
      assertPrivateOnlineGameSize(candidate);
      if (await this.rtdb.write(this.onlineGamePath(drawId), candidate, current.etag))
        return { game: candidate, changed: true };
    }
    throw new ApiError('CONFLICT', '其他裝置正在更新牌局，請稍後再試。', 409);
  }

  private async competitionStatus(
    request: Request,
    drawId: string,
    event: EventSnapshot,
  ): Promise<Response> {
    if (event.draw?.id !== drawId)
      throw new ApiError('ROUND_CONFLICT', '分組輪次已變更，請重新整理。', 409);
    // A status read is also the repair path for a projection that was not
    // published after a private CAS.  If only a legacy public document exists,
    // migrate it first so future deals/choices have one authority.
    let game = await this.migrateOrReadOnlineGame(
      drawId,
      event,
      event.competitionId === drawId,
    );
    if (!game) return makeResponse({ competition: null, serverTime: this.serverTime() }, 200, request, this.env);
    const horsePhase = game.horsePresentation?.phase;
    const horseNextAt = horsePhase === 'DRAWN'
      ? game.horsePresentation?.revealStartedAt
      : horsePhase === 'FLIPPING'
        ? game.horsePresentation?.revealAt
        : undefined;
    if ((horsePhase === 'DRAWN' || horsePhase === 'FLIPPING') && (horseNextAt === undefined || this.serverTime() >= horseNextAt)) {
      // Status reads repair the automatic flip timeline (including legacy
      // DRAWN records that predate scheduling) so no device has to press
      // anything for the card to turn over on every screen.
      game = (await this.mutateOnlineGame(drawId, event, current =>
        current.horsePresentation?.phase === 'DRAWN' && current.horsePresentation.revealAt === undefined
          ? revealOnlineHorseCard(current, current.competition.horseId, this.serverTime())
          : advanceHorseReveal(current, this.serverTime()),
      )).game;
    }
    await this.publishProjectionBestEffort(game);
    return makeResponse({ competition: projectCompetition(game), serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competitionStart(
    request: Request,
    drawId: string,
    expectedRound: number,
    event: EventSnapshot,
  ): Promise<Response> {
    // Claim on the SAME CAS node as reset, before creating separate history.
    // If creation is interrupted, retry repairs the missing document safely.
    event = await this.eventCas((current) => {
      this.assertDrawAndRound(current, drawId, expectedRound);
      if (!current.draw || this.serverTime() < current.draw.revealAt)
        throw new ApiError('NOT_READY', '分菜揭曉後才能開始競賽。', 409);
      if (current.rulesVersion === GAME_RULES_VERSION && rulesReadCount(current) !== PARTICIPANTS.length)
        throw new ApiError('NOT_READY', `還有 ${PARTICIPANTS.length - rulesReadCount(current)} 位尚未確認玩法，請等全員準備好。`, 409);
      if (current.competitionId && current.competitionId !== drawId)
        throw new ApiError('CONFLICT', '競賽已綁定其他分組。', 409);
      return { ...current, phase: 'REVEALED', competitionId: drawId, updatedAt: this.serverTime() };
    });
    const game = await this.ensureOnlineGame(drawId, event);
    await this.publishProjectionBestEffort(game);
    return makeResponse({ competition: projectCompetition(game), serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competitionDeal(request: Request): Promise<Response> {
    const { session } = await this.authenticate(request);
    if (session.role !== 'host') throw new ApiError('FORBIDDEN', '只有主持人可以發牌。', 403);
    const body = await readJsonBody(request);
    const drawId = body.drawId;
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    this.assertDealBody(body);
    const event = (await this.eventRead()).value;
    this.assertDrawAndRound(event, drawId, body.expectedRound);
    if (event.competitionId !== drawId)
      throw new ApiError('NOT_READY', '請先建立本輪競賽。', 409);
    await this.ensureOnlineGame(drawId, event);
    const result = await this.mutateOnlineGame(
      drawId,
      event,
      (game) => dealOnlineRound(
        game,
        {
          matchId: body.matchId as string,
          roundNumber: body.roundNumber as number,
          requestId: body.requestId as string,
        },
        this.serverTime(),
        this.deps.randomBytes,
      ),
      body.expectedVersion as number,
      true,
    );
    await this.publishProjectionBestEffort(result.game);
    return makeResponse({ competition: projectCompetition(result.game), serverTime: this.serverTime() }, 200, request, this.env);
  }

  private assertDealBody(body: Record<string, unknown>): void {
    if (!Number.isInteger(body.expectedRound) || (body.expectedRound as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供活動輪次。', 400);
    if (!Number.isInteger(body.expectedVersion) || (body.expectedVersion as number) < 0)
      throw new ApiError('BAD_REQUEST', '請提供競賽版本。', 400);
    if (typeof body.matchId !== 'string' || !/^[A-Za-z0-9:_-]{1,160}$/.test(body.matchId))
      throw new ApiError('BAD_REQUEST', '請提供有效的比賽識別碼。', 400);
    if (!Number.isInteger(body.roundNumber) || (body.roundNumber as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供有效的回合編號。', 400);
    if (
      typeof body.requestId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(body.requestId) ||
      ['__proto__', 'constructor', 'prototype'].includes(body.requestId)
    )
      throw new ApiError('BAD_REQUEST', '請提供有效的發牌請求識別碼。', 400);
  }

  private async competitionHand(request: Request): Promise<Response> {
    const { session } = await this.authenticate(request);
    const drawId = new URL(request.url).searchParams.get('drawId');
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    const event = (await this.eventRead()).value;
    if (event.draw?.id !== drawId)
      throw new ApiError('ROUND_CONFLICT', '分組輪次已變更，請重新整理。', 409);
    const current = await this.readOnlineGame(drawId);
    let hand: OwnHand | null = null;
    if (current.value) {
      this.validateOnlineGameBinding(current.value, drawId, event);
      hand = getOnlineOwnHand(current.value, session);
    }
    return makeResponse({ hand, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competitionHorseOutcome(request: Request): Promise<Response> {
    const { session } = await this.authenticate(request);
    const drawId = new URL(request.url).searchParams.get('drawId');
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    const event = (await this.eventRead()).value;
    if (event.draw?.id !== drawId)
      throw new ApiError('ROUND_CONFLICT', '分組輪次已變更，請重新整理。', 409);
    const current = await this.readOnlineGame(drawId);
    let outcome = null;
    if (current.value) {
      this.validateOnlineGameBinding(current.value, drawId, event);
      outcome = getOnlineHorseOutcome(current.value, session);
    }
    return makeResponse({ outcome, serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competitionChoose(request: Request): Promise<Response> {
    const { session } = await this.authenticate(request);
    if (session.role !== 'participant' || !session.participantId)
      throw new ApiError('FORBIDDEN', '只有參賽者可以完成選牌。', 403);
    const body = await readJsonBody(request);
    const drawId = body.drawId;
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    if (!Number.isInteger(body.expectedRound) || (body.expectedRound as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供活動輪次。', 400);
    if (typeof body.roundId !== 'string' || !/^[A-Za-z0-9:_-]{1,160}$/.test(body.roundId))
      throw new ApiError('BAD_REQUEST', '請提供有效的回合識別碼。', 400);
    // `0` is a real card choice.  Never use truthiness for this field.
    if (body.pointIndex !== 0 && body.pointIndex !== 1)
      throw new ApiError('BAD_REQUEST', '請選擇點數牌。', 400);
    const event = (await this.eventRead()).value;
    this.assertDrawAndRound(event, drawId, body.expectedRound);
    if (event.competitionId !== drawId)
      throw new ApiError('NOT_READY', '請先建立本輪競賽。', 409);
    await this.ensureOnlineGame(drawId, event);
    const result = await this.mutateOnlineGame(
      drawId,
      event,
      (game) => confirmOnlineChoice(
        game,
        session.participantId!,
        body.roundId as string,
        body.pointIndex as 0 | 1,
        this.serverTime(),
      ),
    );
    await this.publishProjectionBestEffort(result.game);
    return makeResponse({ competition: projectCompetition(result.game), serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competitionMatchAck(request: Request): Promise<Response> {
    const { session } = await this.authenticate(request);
    if (session.role !== 'participant' || !session.participantId)
      throw new ApiError('FORBIDDEN', '只有本場玩家可以確認結果。', 403);
    const body = await readJsonBody(request);
    const drawId = body.drawId;
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    if (!Number.isInteger(body.expectedRound) || (body.expectedRound as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供活動輪次。', 400);
    if (typeof body.matchId !== 'string' || !/^[A-Za-z0-9:_-]{1,160}$/.test(body.matchId))
      throw new ApiError('BAD_REQUEST', '請提供有效的比賽識別碼。', 400);
    const event = (await this.eventRead()).value;
    this.assertDrawAndRound(event, drawId, body.expectedRound);
    if (event.competitionId !== drawId)
      throw new ApiError('NOT_READY', '請先建立本輪競賽。', 409);
    await this.ensureOnlineGame(drawId, event);
    const result = await this.mutateOnlineGame(
      drawId,
      event,
      (game) => acknowledgeOnlineMatchResult(
        game,
        session.participantId!,
        body.matchId as string,
        this.serverTime(),
      ),
    );
    await this.publishProjectionBestEffort(result.game);
    return makeResponse({ competition: projectCompetition(result.game), serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competitionHorseCard(request: Request): Promise<Response> {
    const { session } = await this.authenticate(request);
    if (session.role !== 'participant' || !session.participantId)
      throw new ApiError('FORBIDDEN', '只有參賽者可以抽取黑馬挑戰牌。', 403);
    const body = await readJsonBody(request);
    const drawId = body.drawId;
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    if (!Number.isInteger(body.expectedRound) || (body.expectedRound as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供活動輪次。', 400);
    if (!Number.isInteger(body.cardIndex) || (body.cardIndex as number) < 0 || (body.cardIndex as number) > 7)
      throw new ApiError('BAD_REQUEST', '請提供有效的黑馬挑戰牌位置。', 400);
    if (
      typeof body.requestId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(body.requestId) ||
      ['__proto__', 'constructor', 'prototype'].includes(body.requestId)
    )
      throw new ApiError('BAD_REQUEST', '請提供有效的抽牌請求識別碼。', 400);
    const event = (await this.eventRead()).value;
    this.assertDrawAndRound(event, drawId, body.expectedRound);
    if (event.competitionId !== drawId)
      throw new ApiError('NOT_READY', '請先建立本輪競賽。', 409);
    await this.ensureOnlineGame(drawId, event);
    const current = await this.readOnlineGame(drawId);
    if (!current.value) throw new ApiError('NOT_READY', '請先建立本輪競賽。', 409);
    this.validateOnlineGameBinding(current.value, drawId, event);
    if (current.value.competition.horseId !== session.participantId)
      throw new ApiError('FORBIDDEN', '只有黑馬本人可以抽取挑戰牌。', 403);
    const result = await this.mutateOnlineGame(
      drawId,
      event,
      (game) => drawOnlineHorseCard(
        game,
        session.participantId!,
        body.cardIndex as number,
        body.requestId as string,
        this.serverTime(),
        this.deps.randomBytes,
      ),
    );
    await this.publishProjectionBestEffort(result.game);
    return makeResponse({ competition: projectCompetition(result.game), serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competitionHorseTransition(request: Request, action: 'reveal' | 'confirm' | 'start'): Promise<Response> {
    const { session } = await this.authenticate(request);
    if (action !== 'start' && (session.role !== 'participant' || !session.participantId))
      throw new ApiError('FORBIDDEN', action === 'confirm' ? '只有黑馬本人可以確認挑戰。' : '只有黑馬本人可以開牌。', 403);
    if (action === 'start' && session.role !== 'host')
      throw new ApiError('FORBIDDEN', '只有主持人可以開始黑馬挑戰賽。', 403);
    const body = await readJsonBody(request);
    const drawId = body.drawId;
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    const event = (await this.eventRead()).value;
    this.assertDrawAndRound(event, drawId, body.expectedRound);
    if (event.competitionId !== drawId)
      throw new ApiError('NOT_READY', '請先建立本場競賽。', 409);
    await this.ensureOnlineGame(drawId, event);
    const result = await this.mutateOnlineGame(drawId, event, game => {
      if (action !== 'start') {
        if (game.competition.horseId !== session.participantId)
          throw new ApiError('FORBIDDEN', action === 'confirm' ? '只有黑馬本人可以確認挑戰。' : '只有黑馬本人可以開牌。', 403);
        return action === 'confirm'
          ? confirmOnlineHorseChallenge(game, session.participantId!, this.serverTime())
          : revealOnlineHorseCard(game, session.participantId!, this.serverTime());
      }
      return startOnlineHorseBattle(game, this.serverTime(), this.deps.randomBytes);
    });
    await this.publishProjectionBestEffort(result.game);
    return makeResponse({ competition: projectCompetition(result.game), serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competitionCommand(request: Request): Promise<Response> {
    const { session } = await this.authenticate(request);
    if (session.role !== 'host') throw new ApiError('FORBIDDEN', '只有主持人可以操作競賽。', 403);
    const body = await readJsonBody(request);
    const drawId = body.drawId;
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    if (!Number.isInteger(body.expectedRound) || (body.expectedRound as number) < 1)
      throw new ApiError('BAD_REQUEST', '請提供活動輪次。', 400);
    if (!Number.isInteger(body.expectedVersion) || (body.expectedVersion as number) < 0)
      throw new ApiError('BAD_REQUEST', '請提供競賽版本。', 400);
    const command = parseCompetitionCommand(body.command);
    // Manual card submission is intentionally not an online authority.  The
    // only score-producing operation is the second private choice, which
    // calls the shared reducer inside confirmChoice.  A host correction is
    // allowed only through applyHostCommand, which restricts it to swapping
    // the point/suit roles of the cards actually dealt in that round.
    if (command.type === 'submit-round')
      throw new ApiError('BAD_REQUEST', '線上牌局必須由雙方完成選牌，不能直接提交牌面。', 400);
    const event = (await this.eventRead()).value;
    this.assertDrawAndRound(event, drawId, body.expectedRound);
    if (event.competitionId !== drawId)
      throw new ApiError('NOT_READY', '請先建立本輪競賽。', 409);
    await this.ensureOnlineGame(drawId, event);
    const result = await this.mutateOnlineGame(
      drawId,
      event,
      (game) => applyOnlineHostCommand(game, command, this.serverTime(), this.deps.randomBytes),
      body.expectedVersion as number,
    );
    await this.publishProjectionBestEffort(result.game);
    return makeResponse({ competition: projectCompetition(result.game), serverTime: this.serverTime() }, 200, request, this.env);
  }

  private async competition(request: Request, action: 'status' | 'start'): Promise<Response> {
    requireConfigured(this.env);
    const { session } = await this.authenticate(request);
    if (action !== 'status' && session.role !== 'host')
      throw new ApiError('FORBIDDEN', '只有主持人可以操作競賽。', 403);
    const body = action === 'status' ? null : await readJsonBody(request);
    const drawId = action === 'status' ? new URL(request.url).searchParams.get('drawId') : body?.drawId;
    if (typeof drawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(drawId))
      throw new ApiError('BAD_REQUEST', '請提供有效的分組識別碼。', 400);
    const event = (await this.eventRead()).value;
    if (action === 'status') return this.competitionStatus(request, drawId, event);
    if (action === 'start') {
      if (!body || !Number.isInteger(body.expectedRound))
        throw new ApiError('BAD_REQUEST', '請提供活動輪次。', 400);
      return this.competitionStart(request, drawId, body.expectedRound as number, event);
    }
    throw new ApiError('INTERNAL_ERROR', '無法解析競賽操作。', 500);
  }

  async handle(request: Request): Promise<Response> {
    const origin = request.headers.get('Origin');
    if (!isAllowedOrigin(origin, this.env)) {
      return errorResponse(new ApiError('FORBIDDEN', '此來源不被允許。', 403), request, this.env);
    }
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return emptyResponse(204, request, this.env, {
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type',
        'access-control-max-age': '600',
      });
    }
    if (url.pathname === '/api/health') {
      if (request.method !== 'GET') return errorResponse(new ApiError('METHOD_NOT_ALLOWED', '此方法不被支援。', 405), request, this.env);
      const isConfigured = configured(this.env);
      return makeResponse({ ok: isConfigured, configured: isConfigured }, isConfigured ? 200 : 503, request, this.env);
    }
    if (!configured(this.env)) return errorResponse(new ApiError('CONFIGURATION_ERROR', '服務尚未完成設定，請稍後再試。', 503), request, this.env);
    try {
      if (url.pathname === '/api/auth/participant' && request.method === 'POST') return await this.login(request, 'participant');
      if (url.pathname === '/api/auth/host' && request.method === 'POST') return await this.login(request, 'host');
      if (url.pathname === '/api/session' && request.method === 'GET') {
        const authenticated = await this.authenticate(request);
        return makeResponse({ session: authenticated.session, serverTime: this.serverTime() }, 200, request, this.env);
      }
      if (url.pathname === '/api/event/status' && request.method === 'GET') return await this.status(request);
      if (url.pathname === '/api/event/check-in' && request.method === 'POST') return await this.checkIn(request);
      if (url.pathname === '/api/event/draw' && request.method === 'POST') return await this.draw(request);
      if (url.pathname === '/api/event/reset' && request.method === 'POST') return await this.reset(request);
      if (url.pathname === '/api/event/new' && request.method === 'POST') return await this.newEvent(request);
      if (url.pathname === '/api/event/rules' && request.method === 'POST') return await this.acknowledgeRules(request);
      if (url.pathname === '/api/competition/status' && request.method === 'GET') return await this.competition(request, 'status');
      if (url.pathname === '/api/competition/start' && request.method === 'POST') return await this.competition(request, 'start');
      if (url.pathname === '/api/competition/command' && request.method === 'POST') return await this.competitionCommand(request);
      if (url.pathname === '/api/competition/deal' && request.method === 'POST') return await this.competitionDeal(request);
      if (url.pathname === '/api/competition/hand' && request.method === 'GET') return await this.competitionHand(request);
      if (url.pathname === '/api/competition/choose' && request.method === 'POST') return await this.competitionChoose(request);
      if (url.pathname === '/api/competition/match-ack' && request.method === 'POST') return await this.competitionMatchAck(request);
      if (url.pathname === '/api/competition/horse-card' && request.method === 'POST') return await this.competitionHorseCard(request);
      if (url.pathname === '/api/competition/horse-reveal' && request.method === 'POST') return await this.competitionHorseTransition(request, 'reveal');
      if (url.pathname === '/api/competition/horse-confirm' && request.method === 'POST') return await this.competitionHorseTransition(request, 'confirm');
      if (url.pathname === '/api/competition/horse-outcome' && request.method === 'GET') return await this.competitionHorseOutcome(request);
      if (url.pathname === '/api/competition/horse-start' && request.method === 'POST') return await this.competitionHorseTransition(request, 'start');
      const knownPath = ['/api/auth/participant', '/api/auth/host', '/api/session', '/api/event/status', '/api/event/check-in', '/api/event/draw', '/api/event/reset', '/api/event/new', '/api/event/rules', '/api/competition/status', '/api/competition/start', '/api/competition/command', '/api/competition/deal', '/api/competition/hand', '/api/competition/choose', '/api/competition/match-ack', '/api/competition/horse-card', '/api/competition/horse-reveal', '/api/competition/horse-confirm', '/api/competition/horse-outcome', '/api/competition/horse-start'].includes(url.pathname);
      if (knownPath) return errorResponse(new ApiError('METHOD_NOT_ALLOWED', '此方法不被支援。', 405), request, this.env);
      return errorResponse(new ApiError('NOT_FOUND', '找不到要求的路徑。', 404), request, this.env);
    } catch (error) {
      if (error instanceof CompetitionError) return errorResponse(new ApiError('CONFLICT', error.message, 409), request, this.env);
      if (error instanceof OnlineGameError) return errorResponse(new ApiError('CONFLICT', error.message, 409), request, this.env);
      return errorResponse(error, request, this.env);
    }
  }
}

/** Build an isolated app instance; tests use this to inject fetch/clock/randomness. */
export function createHandler(env: WorkerEnv, deps: WorkerDeps = {}): (request: Request) => Promise<Response> {
  const service = new AnnualFestivalService(env, deps);
  return (request: Request) => service.handle(request);
}

export function createApp(env: WorkerEnv, deps: WorkerDeps = {}): { fetch: (request: Request) => Promise<Response> } {
  const handler = createHandler(env, deps);
  return { fetch: handler };
}

/** Convenience aliases for integration tests and small local adapters. */
export const createWorker = createApp;
export async function handleRequest(request: Request, env: WorkerEnv, deps: WorkerDeps = {}): Promise<Response> {
  return createHandler(env, deps)(request);
}

function shuffle<T>(values: readonly T[], deps: WorkerDeps): T[] {
  const output = [...values];
  for (let index = output.length - 1; index > 0; index -= 1) {
    const swapIndex = randomBelow(deps, index + 1);
    [output[index], output[swapIndex]] = [output[swapIndex], output[index]];
  }
  return output;
}

/** Rejection sampling avoids modulo bias when selecting a Fisher-Yates index. */
export function randomBelow(deps: WorkerDeps, upperExclusive: number): number {
  if (!Number.isInteger(upperExclusive) || upperExclusive <= 0) throw new RangeError('upperExclusive must be positive');
  const limit = Math.floor(256 / upperExclusive) * upperExclusive;
  do {
    const byte = randomBytes(deps, 1)[0];
    if (byte < limit) return byte % upperExclusive;
  } while (true);
}

export function shuffleAssignments(deps: WorkerDeps = {}, slots: readonly GroupId[] = DRAW_SLOTS): Record<ParticipantId, GroupId> {
  if (slots.length !== PARTICIPANTS.length) throw new Error('draw slots must match participants');
  const shuffled = shuffle(slots, deps);
  const assignments = {} as Record<ParticipantId, GroupId>;
  PARTICIPANTS.forEach((participant, index) => { assignments[participant.id] = shuffled[index]; });
  return assignments;
}

/**
 * Cloudflare's module-worker entrypoint.  The WeakMap preserves imported keys
 * and OAuth tokens across requests in a warm isolate without sharing bindings.
 */
const services = new WeakMap<object, AnnualFestivalService>();
const worker = {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    let service = services.get(env as object);
    if (!service) {
      service = new AnnualFestivalService(env);
      services.set(env as object, service);
    }
    try {
      return await service.handle(request);
    } catch (error) {
      return errorResponse(error, request, env);
    }
  },
};

export default worker;
