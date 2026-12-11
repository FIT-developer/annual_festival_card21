import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertTriangle, Clock3, LockKeyhole, Sparkles, Trophy } from 'lucide-react';
import type { Competition } from '../../shared/competition';
import { PARTICIPANTS, type ParticipantId, type Session } from '../../shared/domain';
import type { GameClient } from '../services/game-client';
import type { HorseOutcome } from '../../shared/online-game';
import { CardBack, logoSrc } from './OnlineMatch';
import { usePrefersReducedMotion } from './animation';
import '../online-horse.css';

/**
 * The horse reveal is deliberately kept as a small client-side projection of
 * server state. The optional shape lets this component remain readable while
 * older demo snapshots (which only have horseChallenge) are still around.
 *
 * `rank` and `targetId` only appear in the public snapshot at CONFIRMED.
 * Before that the horse owner renders the flipping front face from the
 * private outcome API; everyone else sees a concealed front until the
 * owner confirms and the challenged participant is notified.
 */
interface HorseDrawState {
  phase: 'DRAWN' | 'FLIPPING' | 'REVEALED' | 'CONFIRMED';
  cardIndex: number;
  selectedAt: number;
  revealStartedAt?: number;
  revealAt?: number;
  revealedAt?: number;
  confirmedAt?: number;
  rank?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  targetId?: ParticipantId;
  battleStartedAt?: number;
}
type HorseCompetition = Competition & { horseDrawState?: HorseDrawState | null };

type HorseRevealClient = GameClient;

interface SelectionRequest {
  index: number;
  requestId: string;
  selectedAt?: number;
}

const DRAW_ANIMATION_MS = 1000;
const REVEAL_ANIMATION_MS = 2400;
const HORSE_REQUEST_PREFIX = 'annual-festival:horse-draw:';

function isHorseDrawState(value: unknown): value is HorseDrawState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<HorseDrawState>;
  const cardIndex = state.cardIndex;
  return (
    (state.phase === 'DRAWN' || state.phase === 'FLIPPING' || state.phase === 'REVEALED' || state.phase === 'CONFIRMED') &&
    Number.isInteger(cardIndex) &&
    (cardIndex as number) >= 0 &&
    (cardIndex as number) < 8 &&
    Number.isFinite(state.selectedAt)
  );
}

function horseDrawState(competition: Competition): HorseDrawState | null {
  const value = (competition as HorseCompetition).horseDrawState;
  return isHorseDrawState(value) ? value : null;
}

function rankLabel(rank: number | undefined) {
  return rank === 1 ? 'A' : rank === undefined ? '?' : String(rank);
}

function name(id: ParticipantId | undefined) {
  return id ? PARTICIPANTS.find((person) => person.id === id)?.name ?? id : '待揭曉';
}

function clamp(value: number, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}

function randomRequestId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `horse-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

function requestStorageKey(drawId: string) {
  return `${HORSE_REQUEST_PREFIX}${drawId}`;
}

function readStoredRequest(drawId: string): SelectionRequest | null {
  try {
    const raw = window.sessionStorage.getItem(requestStorageKey(drawId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<SelectionRequest>;
    const index = value.index;
    if (
      typeof value.requestId !== 'string' ||
      !value.requestId ||
      !Number.isInteger(index) ||
      (index as number) < 0 ||
      (index as number) > 7
    )
      return null;
    return { requestId: value.requestId, index: index as number, selectedAt: value.selectedAt };
  } catch {
    return null;
  }
}

function storeRequest(drawId: string, request: SelectionRequest) {
  try {
    window.sessionStorage.setItem(requestStorageKey(drawId), JSON.stringify(request));
  } catch {
    // Private browsing can reject sessionStorage. The in-memory ref still
    // gives retries in the current page the same idempotency key.
  }
}

function useServerClock(
  client: GameClient,
  phase: HorseDrawState['phase'] | 'SELECTING',
  selectedAt: number | undefined,
  revealStartedAt: number | undefined,
  revealAt: number | undefined,
) {
  const [now, setNow] = useState(() => client.serverNow());

  useEffect(() => {
    let stopped = false;
    let frame: number | undefined;
    let timer: number | undefined;

    const sync = () => {
      if (stopped) return;
      const current = client.serverNow();
      setNow(current);

      const drawEnds =
        phase === 'DRAWN' && Number.isFinite(selectedAt)
          ? (selectedAt as number) + DRAW_ANIMATION_MS
          : undefined;
      const flipEnds =
        phase !== 'SELECTING' && phase !== 'CONFIRMED' && Number.isFinite(revealAt)
          ? revealAt
          : phase !== 'SELECTING' && phase !== 'CONFIRMED' && Number.isFinite(revealStartedAt)
            ? (revealStartedAt as number) + REVEAL_ANIMATION_MS
            : undefined;
      const animationActive =
        (drawEnds !== undefined && current < drawEnds) ||
        (flipEnds !== undefined && current < flipEnds);

      if (animationActive && typeof window.requestAnimationFrame === 'function') {
        frame = window.requestAnimationFrame(sync);
        return;
      }
      const upcoming = [drawEnds, flipEnds]
        .filter((value): value is number => value !== undefined && value > current)
        .sort((left, right) => left - right)[0];
      if (upcoming !== undefined) {
        timer = window.setTimeout(sync, Math.max(16, upcoming - current + 4));
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') sync();
    };
    sync();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [client, phase, revealAt, revealStartedAt, selectedAt]);

  return now;
}

function phaseStep(phase: HorseDrawState['phase'] | 'SELECTING', confirmed: boolean, flipDone: boolean) {
  if (phase === 'SELECTING' || phase === 'DRAWN') return 0;
  if (!flipDone) return 1;
  return confirmed ? 3 : 2;
}

function phaseOrder(phase: HorseDrawState['phase']) {
  return phase === 'CONFIRMED' ? 4 : phase === 'REVEALED' ? 3 : phase === 'FLIPPING' ? 2 : 1;
}

/** Prefer a just-confirmed action over a stale realtime snapshot. */
function latestHorseState(
  publicState: HorseDrawState | null,
  confirmedState: HorseDrawState | null,
) {
  if (!publicState) return confirmedState;
  if (!confirmedState) return publicState;
  const publicOrder = phaseOrder(publicState.phase);
  const confirmedOrder = phaseOrder(confirmedState.phase);
  if (confirmedOrder !== publicOrder) return confirmedOrder > publicOrder ? confirmedState : publicState;
  const publicMarker = publicState.revealedAt ?? publicState.revealStartedAt ?? 0;
  const confirmedMarker = confirmedState.revealedAt ?? confirmedState.revealStartedAt ?? 0;
  return confirmedMarker > publicMarker ? confirmedState : publicState;
}

function cardLabel(rank: number | undefined, complete: boolean) {
  return complete && rank !== undefined ? `黑馬抽到${rankLabel(rank)}點` : '尚未公開的挑戰牌面';
}

export function OnlineHorseDraw({
  competition,
  session,
  client,
}: {
  competition: Competition;
  session: Session;
  client: GameClient;
}) {
  const revealClient = client as HorseRevealClient;
  const [privateOutcome, setPrivateOutcome] = useState<HorseOutcome | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmedDrawState, setConfirmedDrawState] = useState<HorseDrawState | null>(null);
  const [confirmedChallenge, setConfirmedChallenge] = useState<Competition['horseChallenge']>(null);
  const [pendingSelection, setPendingSelection] = useState<{
    index: number;
    selectedAt: number;
  } | null>(null);
  const selected = useRef<SelectionRequest | null>(null);
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const heroRef = useRef<HTMLDivElement | null>(null);
  const [travel, setTravel] = useState({ x: 0, y: 0, scale: 1 });
  const competitionId = useRef(competition.id);

  const owner = session.role === 'participant' && session.participantId === competition.horseId;
  const horseName = name(competition.horseId);
  const publicState = horseDrawState(competition);
  const state = latestHorseState(publicState, confirmedDrawState);
  const challenge = competition.horseChallenge ?? confirmedChallenge;
  const selectedIndex =
    state?.cardIndex ??
    challenge?.cardIndex ??
    pendingSelection?.index ??
    selected.current?.index;
  const hasSelection = selectedIndex !== undefined && selectedIndex >= 0 && selectedIndex < 8;
  const selectionConfirmed = Boolean(state || challenge);
  const selectedAt = state?.selectedAt ?? pendingSelection?.selectedAt ?? challenge?.drawnAt;
  const phase: HorseDrawState['phase'] | 'SELECTING' = state?.phase ??
    (challenge ? 'CONFIRMED' : hasSelection ? 'DRAWN' : 'SELECTING');
  const revealStartedAt = state?.revealStartedAt;
  const revealAt =
    state?.revealAt ??
    (revealStartedAt !== undefined ? revealStartedAt + REVEAL_ANIMATION_MS : undefined);
  const now = useServerClock(client, phase, selectedAt, revealStartedAt, revealAt);
  const drawComplete =
    hasSelection && (selectedAt === undefined || now >= selectedAt + DRAW_ANIMATION_MS);
  const revealComplete =
    hasSelection &&
    phase !== 'SELECTING' &&
    (phase === 'REVEALED' || phase === 'CONFIRMED' ||
      (revealAt !== undefined && now >= revealAt));
  const confirmed = phase === 'CONFIRMED' || Boolean(state?.confirmedAt) || Boolean(challenge);
  const publicRank = confirmed ? state?.rank ?? challenge?.rank : undefined;
  const publicTargetId = confirmed ? state?.targetId ?? challenge?.targetId : undefined;
  const rank = publicRank ?? (owner ? privateOutcome?.rank : undefined);
  const targetId = publicTargetId ?? (owner ? privateOutcome?.targetId : undefined);
  const legacyResult = !state && Boolean(challenge?.rank && challenge.targetId);
  const resultVisible = confirmed && (Boolean(publicRank && publicTargetId) || legacyResult);
  const ownerResultVisible = owner && revealComplete && Boolean(rank && targetId);
  const frontRank = confirmed ? publicRank ?? challenge?.rank : owner ? privateOutcome?.rank : undefined;
  const flipProgress =
    phase === 'REVEALED' || phase === 'CONFIRMED'
      ? 1
      : revealStartedAt === undefined
        ? 0
        : clamp(
            (now - revealStartedAt) /
              (revealAt ? revealAt - revealStartedAt : REVEAL_ANIMATION_MS),
          );
  const visualFlipProgress = reducedMotion ? (revealComplete ? 1 : 0) : flipProgress;
  const drawProgress =
    !hasSelection || selectedAt === undefined
      ? hasSelection
        ? 1
        : 0
      : reducedMotion
        ? 1
        : clamp((now - selectedAt) / DRAW_ANIMATION_MS);

  useEffect(() => {
    if (!publicState) return;
    if (selected.current === null || selected.current.index !== publicState.cardIndex) {
      const saved = readStoredRequest(competition.drawId);
      selected.current = {
        index: publicState.cardIndex,
        requestId: saved?.requestId ?? randomRequestId(),
        selectedAt: publicState.selectedAt,
      };
    }
  }, [competition.drawId, publicState]);

  useEffect(() => {
    if (competitionId.current === competition.id) return;
    competitionId.current = competition.id;
    selected.current = null;
    setConfirmedDrawState(null);
    setConfirmedChallenge(null);
    setPrivateOutcome(null);
    setPendingSelection(null);
    setError('');
  }, [competition.id]);

  useEffect(() => {
    if (!owner || !hasSelection || confirmed) return;
    let cancelled = false;
    const load = () => {
      client.getHorseOutcome(competition.drawId)
        .then((outcome) => { if (!cancelled && outcome) setPrivateOutcome(outcome); })
        .catch(() => {});
    };
    load();
    const onVisibility = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisibility); };
  }, [client, competition.drawId, owner, hasSelection, confirmed, phase]);

  useLayoutEffect(() => {
    if (!hasSelection || selectedIndex === undefined || !heroRef.current) {
      setTravel({ x: 0, y: 0, scale: 1 });
      return;
    }
    const source = cardRefs.current[selectedIndex];
    if (!source) return;
    const update = () => {
      const from = source.getBoundingClientRect();
      const to = heroRef.current?.getBoundingClientRect();
      if (!to || !from.width || !to.width) return;
      setTravel({
        x: from.left + from.width / 2 - (to.left + to.width / 2),
        y: from.top + from.height / 2 - (to.top + to.height / 2),
        scale: clamp(from.width / to.width, 0.35, 1.25),
      });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [hasSelection, selectedIndex]);

  function requestFor(index: number): SelectionRequest {
    const existing = selected.current;
    if (existing) return existing;
    const saved = readStoredRequest(competition.drawId);
    const request: SelectionRequest = {
      index,
      requestId: saved?.index === index ? saved.requestId : randomRequestId(),
      selectedAt: client.serverNow(),
    };
    selected.current = request;
    storeRequest(competition.drawId, request);
    return request;
  }

  async function draw(index: number) {
    if (!owner || busy || (hasSelection && selectedIndex !== index)) return;
    const request = requestFor(index);
    if (request.index !== index) return;
    setPendingSelection({ index, selectedAt: request.selectedAt ?? client.serverNow() });
    setBusy(true);
    setError('');
    try {
      const updated = await client.drawHorseCard(competition, index, request.requestId);
      const updatedState = horseDrawState(updated);
      if (updatedState) setConfirmedDrawState(updatedState);
      setConfirmedChallenge(updated.horseChallenge);
    } catch (e) {
      setError(e instanceof Error ? e.message : '抽牌尚未確認，請重試同一張牌。');
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!owner || busy || !revealComplete || confirmed) return;
    setBusy(true);
    setError('');
    try {
      const updated = await revealClient.confirmHorseChallenge(competition);
      const updatedState = horseDrawState(updated);
      if (updatedState) setConfirmedDrawState(updatedState);
      setConfirmedChallenge(updated.horseChallenge);
    } catch (e) {
      setError(e instanceof Error ? e.message : '確認尚未完成，請稍後再試。');
    } finally {
      setBusy(false);
    }
  }

  async function startBattle() {
    if (session.role !== 'host' || busy || !confirmed) return;
    setBusy(true);
    setError('');
    try {
      await revealClient.startHorseBattle(competition);
    } catch (e) {
      setError(e instanceof Error ? e.message : '挑戰賽尚未開始，請稍後再試。');
    } finally {
      setBusy(false);
    }
  }

  const selectedCard = selectedIndex === undefined ? null : selectedIndex;
  const heroTransform =
    drawProgress < 1 && selectedCard !== null
      ? `translate(${travel.x * (1 - drawProgress)}px, ${travel.y * (1 - drawProgress)}px) scale(${travel.scale + (1 - travel.scale) * drawProgress})`
      : undefined;
  const flipperTransform = `translateY(${-10 * visualFlipProgress}px) rotateY(${180 * visualFlipProgress}deg)`;
  const step = phaseStep(phase, confirmed, revealComplete);
  const showConfirmAction = owner && selectionConfirmed && revealComplete && !confirmed;
  const showStartAction = session.role === 'host' && confirmed;
  const targetNotice =
    confirmed &&
    resultVisible &&
    Boolean(targetId) &&
    session.role === 'participant' &&
    session.participantId === targetId;
  const stageTitle =
    phase === 'SELECTING'
      ? `${horseName}，請選一張牌`
      : !drawComplete
        ? '你選中的牌，正在移到中央…'
        : !revealComplete
          ? '命運，正在緩慢翻開…'
          : confirmed
            ? '挑戰對手，正式公布'
            : owner
              ? '牌已翻開，確認後通知對手'
              : `等待 ${horseName} 確認挑戰`;
  const actionCaption =
    phase === 'SELECTING'
      ? '由黑馬本人抽牌，其他人一起觀看'
      : !revealComplete
        ? '牌會自動移到中央並緩慢轉開，不用再按開牌'
        : confirmed
          ? '停留在結果畫面，等待主持人宣布開戰'
          : owner
            ? '按「確認」後，被挑戰者才會收到挑戰通知'
            : `等待 ${horseName} 按「確認」，確認後才公布挑戰對手`;
  const timingCaption = '移到中央約 1 秒 · 緩慢翻面約 2.4 秒 · 黑馬確認後公布';

  return (
    <section
      className={`oh-draw${reducedMotion ? ' oh-draw--reduced-motion' : ''}`}
      data-online-horse-draw
      data-horse-phase={phase.toLowerCase()}
      data-horse-state={phase.toLowerCase()}
      data-horse-card-index={selectedCard ?? undefined}
      data-horse-selection-confirmed={selectionConfirmed ? 'true' : 'false'}
      data-horse-draw-progress={drawProgress.toFixed(3)}
      data-horse-reveal-progress={visualFlipProgress.toFixed(3)}
      data-horse-reveal-at={revealAt ?? undefined}
      data-horse-confirmed={confirmed ? 'true' : 'false'}
      aria-label="黑馬抽取挑戰名次"
    >
      <header className="competition-stage-heading oh-heading">
        <div>
          <p className="section-eyebrow">
            <Sparkles size={14} /> DARK HORSE · 黑馬逆襲
          </p>
          <h3>{horseName}，輪到你逆襲</h3>
          <p>八張 A～8，決定你要挑戰誰。</p>
        </div>
        <Trophy size={27} />
      </header>

      <ol className="oh-steps" aria-label="揭曉流程">
        {['抽牌移到中央', '緩慢轉開', '黑馬確認', '公布對手'].map((label, index) => (
          <li
            aria-current={index === step ? 'step' : undefined}
            className={index < step ? 'is-complete' : undefined}
            data-horse-step={index}
            key={label}
          >
            <span>0{index + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      <p className="oh-stage-title" aria-live="polite" data-horse-stage-title>
        {stageTitle}
      </p>

      <div className="oh-arena" data-horse-arena>
        <div
          className={`oh-card-grid${hasSelection ? ' has-selection' : ''}`}
          aria-label="八張未公開的挑戰牌"
          data-horse-deck
        >
          {Array.from({ length: 8 }, (_, index) => {
            const isSelected = selectedCard === index;
            const disabled =
              !owner ||
              busy ||
              (hasSelection && (selectionConfirmed || selectedCard !== index));
            const cardButtonStyle = {
              visibility: isSelected && selectionConfirmed ? ('hidden' as const) : undefined,
            };
            return (
              <button
                type="button"
                key={index}
                ref={(element) => {
                  cardRefs.current[index] = element;
                }}
                className={`oh-choice${isSelected ? ' is-selected' : ''}`}
                data-horse-card={index}
                data-card-index={index}
                aria-label={`抽第 ${index + 1} 張牌`}
                aria-pressed={isSelected}
                disabled={disabled}
                onClick={() => void draw(index)}
                style={cardButtonStyle}
              >
                <CardBack label="公司標誌牌背" />
                <span>
                  {isSelected && !selectionConfirmed
                    ? error
                      ? '重試這張牌'
                      : busy
                        ? '抽取中…'
                        : '確認中…'
                    : isSelected
                      ? '已抽出'
                    : !owner
                      ? '等待黑馬'
                      : busy
                        ? '抽取中…'
                        : hasSelection
                          ? '已鎖定'
                          : `第 ${index + 1} 張`}
                </span>
              </button>
            );
          })}
        </div>

        {hasSelection ? (
          <div
            className="oh-hero"
            data-horse-hero
            ref={heroRef}
            style={heroTransform ? { transform: heroTransform } : undefined}
          >
            <div
              className="oh-flipper"
              data-horse-flipper
              style={{ transform: flipperTransform }}
            >
              <div
                className="oh-face oh-face--back"
                data-horse-back
                aria-hidden={visualFlipProgress > 0.5}
                style={
                  visualFlipProgress > 0.5 ? { visibility: 'hidden' as const } : undefined
                }
              >
                <CardBack label="公司標誌牌背" />
              </div>
              <div
                className="oh-face oh-face--front"
                data-horse-front
                aria-hidden={visualFlipProgress <= 0.5}
                style={
                  visualFlipProgress <= 0.5 ? { visibility: 'hidden' as const } : undefined
                }
              >
                <div className="oh-card-front" role="img" aria-label={cardLabel(frontRank, Boolean(frontRank) && revealComplete)}>
                  <img className="oh-card-watermark" src={logoSrc()} alt="" aria-hidden="true" />
                  <span className="oh-card-corner" aria-hidden="true">{frontRank ? rankLabel(frontRank) : '？'}<br />♠</span>
                  <div className="oh-card-center" aria-hidden="true"><strong>{frontRank ? rankLabel(frontRank) : '？'}</strong><span>♠</span></div>
                  <span className="oh-card-corner oh-card-corner--bottom" aria-hidden="true">{frontRank ? rankLabel(frontRank) : '？'}<br />♠</span>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {(resultVisible || ownerResultVisible) && rank !== undefined && targetId ? (
          <div className="oh-reveal-result" data-horse-result role="status" aria-live="polite">
            <p className="oh-point" data-horse-announcement>
              抽到 <strong>{rankLabel(rank)}</strong>{rank === 1 ? <small>（1 點）</small> : ' 點'}
            </p>
            <p className="oh-target" data-horse-target>
              挑戰第<strong>{rank}名</strong>・<b>{name(targetId)}</b>
            </p>
            <p className="oh-versus" data-horse-versus>
              黑馬 {horseName} <span>VS</span> {name(targetId)}
            </p>
          </div>
        ) : null}

        {phase === 'SELECTING' ? (
          <p className="oh-arena-hint" data-horse-arena-hint>
            選中的牌會先以牌背移到中央
          </p>
        ) : null}
      </div>

      {targetNotice ? (
        <div className="oh-target-notice" data-horse-target-notice role="alert">
          <LockKeyhole size={21} aria-hidden="true" />
          <span>
            <strong>你被黑馬 {horseName} 指名挑戰，請準備參戰！</strong>
            <small>黑馬 {horseName} <b>VS</b> 你</small>
          </span>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="oh-error">
          <AlertTriangle size={17} />
          <span>{error}請點同一張牌重試，或重新整理等待同步。</span>
        </p>
      ) : null}

      <footer className="oh-footer">
        <p className="oh-action-caption" data-horse-action-caption>
          {actionCaption}
        </p>
        {showConfirmAction ? (
          <button
            className="button button--mint oh-action"
            type="button"
            data-horse-action="confirm"
            data-horse-confirm
            data-horse-confirm-action
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? '確認中…' : '確認'}
          </button>
        ) : null}
        {hasSelection && selectionConfirmed && !revealComplete ? (
          <p className="oh-waiting" role="status" data-horse-reveal-wait>
            <Clock3 size={16} /> 牌正在移到中央並緩慢轉開，所有裝置同步進行…
          </p>
        ) : null}
        {revealComplete && !confirmed && !owner ? (
          <p className="oh-waiting" role="status" data-horse-confirm-wait>
            <Clock3 size={16} /> 等待 {horseName} 按「確認」，確認後才公布挑戰對手。
          </p>
        ) : null}
        {confirmed && showStartAction ? (
          <button
            className="button button--primary oh-action"
            type="button"
            data-horse-action="start-battle"
            data-start-horse-battle
            data-horse-start-battle
            data-horse-start-action
            disabled={busy}
            onClick={() => void startBattle()}
          >
            {busy ? '開始中…' : '開始挑戰賽'}
          </button>
        ) : null}
        {confirmed && !showStartAction ? (
          <p className="oh-waiting" role="status" data-horse-start-wait>
            <LockKeyhole size={16} /> 等待主持人按「開始挑戰賽」
          </p>
        ) : null}
        {!hasSelection && !owner ? (
          <p className="oh-waiting" role="status">
            <Clock3 size={16} /> 等待 {horseName} 在自己的視窗選牌；其他人無法代抽。
          </p>
        ) : null}
        {hasSelection && !selectionConfirmed ? (
          <p className="oh-waiting" role="status">
            <Clock3 size={16} /> 牌背正在移到中央；請用同一張牌重試，等待伺服器確認…
          </p>
        ) : null}
        <p className="oh-timing" data-horse-timing>
          {timingCaption}
        </p>
      </footer>

      {owner && !hasSelection ? (
        <p className="oh-note">
          <LockKeyhole size={16} /> 只能抽一次；送出失敗時請點同一張牌重試。
        </p>
      ) : null}
    </section>
  );
}
