import type { Competition, CompetitionCommand } from '../shared/competition';
import { CompetitionPanel } from './components/CompetitionPanel';
import './competition.css';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BookOpen, ChevronDown, LogOut, Radio, RefreshCw, RotateCcw, WifiOff } from 'lucide-react';
import type { EventSnapshot, ParticipantId, Phase, Role, Session } from '../shared/domain';
import { checkedInCount, DRAW_DURATION_MS, GAME_RULES_VERSION, visiblePhase } from '../shared/domain';
import { createGameClient, type GameClient } from './services/game-client';
import { beginOpeningMatch } from './services/begin-competition';
import { AuthModal } from './components/AuthModal';
import { ConfirmDialog } from './components/Modal';
import { GroupCards } from './components/GroupCards';
import { GameRulesModal } from './components/GameRulesModal';
import { HostControls } from './components/HostControls';
import { Landing } from './components/Landing';
import { LoadingScreen } from './components/LoadingScreen';
import { getProgress, TableScene } from './components/TableScene';
import { isCompetitionFocusStatus } from './components/focus-mode';
import { resolveAppScreen, syncTimedOut } from './components/sync-state';

const demoRequested = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1';

function friendlyError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (!message) return fallback;
  if (/credential|password|pin|invalid|unauthor/i.test(message)) return '資料不太對，請再確認一次身分與通行碼。';
  if (/network|offline|connect|firebase|timeout/i.test(message)) return '目前連線不穩，請稍候再試。';
  if (/full|seat|checked.?in/i.test(message)) return '這一輪已經有人入座，請確認你選的名字。';
  if (/draw.*(ready|9)|not.*ready/i.test(message)) return '還需要全員報到，才能啟動分菜。';
  return message.length < 120 ? message : fallback;
}

function phaseLabel(phase: Phase) {
  if (phase === 'DRAWING') return '分菜進行中';
  if (phase === 'REVEALED') return '分組已揭曉';
  if (phase === 'READY') return '全員待命';
  return '等待入席';
}

function newEventResetDescription(event: EventSnapshot | null) {
  if (event?.competitionId) {
    return `將結束第 ${event.round} 場並開啟第 ${event.round + 1} 場。新場從 0 人報到開始，分組、手牌、積分與獎項全部重新開始；舊戰績會保留，登入身分不變。`;
  }
  if (event?.draw) {
    return `將結束第 ${event.round} 場並開啟第 ${event.round + 1} 場。目前報到與分組不會帶入新場，所有參賽者需要重新報到；已保存的戰績與登入身分會保留。`;
  }
  return '目前這輪的入席狀態會清除，並建立一場空白新活動；先前已保存的結果不會刪除，所有參賽者都需要重新報到。';
}

export default function App() {
  const [client] = useState<GameClient>(() => createGameClient());
  const [session, setSession] = useState<Session | null>(null);
  const [event, setEvent] = useState<EventSnapshot | null>(null);
  const [booting, setBooting] = useState(true);
  const [authRole, setAuthRole] = useState<Role>('participant');
  const [authOpen, setAuthOpen] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [confirmResetRound, setConfirmResetRound] = useState<number | null>(null);
  const [subscriptionNonce, setSubscriptionNonce] = useState(0);
  const [appError, setAppError] = useState('');

  useEffect(() => {
    let active = true;
    client
      .getSession()
      .then((storedSession) => {
        if (!active) return;
        setSession(storedSession);
      })
      .catch((error) => {
        if (active) setAppError(friendlyError(error, '暫時無法讀取登入狀態。'));
      })
      .finally(() => active && setBooting(false));
    return () => {
      active = false;
    };
  }, [client]);

  // The public pre-login listener and authenticated listener have different visibility
  // on the live client, so deliberately resubscribe whenever identity changes.
  useEffect(() => {
    let unsubscribe: () => void = () => undefined;
    try {
      unsubscribe = client.watchEvent(
        (snapshot) => setEvent(snapshot),
        (error) => setAppError(friendlyError(error, '圓桌同步中斷，請重新整理。')),
      );
    } catch (error) {
      setAppError(friendlyError(error, '目前無法連上圓桌。'));
    }
    return () => unsubscribe();
  }, [client, session?.participantId, session?.role, subscriptionNonce]);

  useEffect(() => {
    if (confirmResetRound !== null && event && event.round !== confirmResetRound) {
      setConfirmResetRound(null);
    }
  }, [confirmResetRound, event?.round]);

  const openAuth = useCallback((role: Role) => {
    setAuthRole(role);
    setAuthError('');
    setAuthOpen(true);
  }, []);

  const handleLogin = useCallback(
    async (participantId: ParticipantId | undefined, credential: string) => {
      setAuthBusy(true);
      setAuthError('');
      try {
        const nextSession = await client.login(authRole, participantId, credential);
        setSession(nextSession);
        setAuthOpen(false);
      } catch (error) {
        setAuthError(friendlyError(error, '登入沒有完成，請稍後再試。'));
      } finally {
        setAuthBusy(false);
      }
    },
    [authRole, client],
  );

  const handleLogout = useCallback(async () => {
    setActionBusy(true);
    try {
      await client.logout();
      setSession(null);
      setAppError('');
    } catch (error) {
      setAppError(friendlyError(error, '登出沒有完成，請再試一次。'));
    } finally {
      setActionBusy(false);
    }
  }, [client]);

  const handleDraw = useCallback(async () => {
    if (!event) return;
    setActionBusy(true);
    setAppError('');
    try {
      const nextEvent = await client.draw(event.round);
      setEvent(nextEvent);
    } catch (error) {
      setAppError(friendlyError(error, '現在還不能啟動分菜，請確認全員都已入席。'));
    } finally {
      setActionBusy(false);
    }
  }, [client, event?.round]);

  const handleStartCompetition = useCallback(async () => {
    if (!event?.draw || session?.role !== 'host') return false;
    setActionBusy(true);
    setAppError('');
    try {
      await beginOpeningMatch(client, event);
      return true;
    } catch (error) {
      setAppError(friendlyError(error, '暫時無法開始初賽，請再試一次。'));
      return false;
    } finally {
      setActionBusy(false);
    }
  }, [client, event, session?.role]);

  const handleReset = useCallback(async () => {
    if (confirmResetRound === null) return;
    if (!event || event.round !== confirmResetRound) {
      setConfirmResetRound(null);
      setAppError('活動已更新，請重新確認是否要開啟全新一場。');
      return;
    }
    setActionBusy(true);
    setAppError('');
    try {
      const nextEvent = await client.reset(confirmResetRound);
      setEvent(nextEvent);
      setConfirmResetRound(null);
    } catch (error) {
      setAppError(friendlyError(error, '開啟全新一場沒有完成，請稍後再試。'));
    } finally {
      setActionBusy(false);
    }
  }, [client, confirmResetRound, event]);

  const handleCheckIn = useCallback(async () => {
    if (!event) return;
    const checkInClient = client as GameClient & { checkIn?: (expectedRound: number) => Promise<EventSnapshot> };
    if (!checkInClient.checkIn) {
      setAppError('目前版本尚未開放重新入座，請重新登入一次。');
      return;
    }
    setActionBusy(true);
    setAppError('');
    try {
      const nextEvent = await checkInClient.checkIn(event.round);
      setEvent(nextEvent);
    } catch (error) {
      setAppError(friendlyError(error, '入座沒有完成，請稍後再試。'));
    } finally {
      setActionBusy(false);
    }
  }, [client, event?.round]);

  const handleAcknowledgeRules = useCallback(async () => {
    if (!event) throw new Error('活動狀態尚未同步，請稍後再試。');
    setActionBusy(true);
    setAppError('');
    try {
      const nextEvent = await client.acknowledgeRules(event.round);
      setEvent(nextEvent);
    } catch (error) {
      const message = friendlyError(error, '玩法確認沒有完成，請稍後再試。');
      setAppError(message);
      throw new Error(message);
    } finally {
      setActionBusy(false);
    }
  }, [client, event]);

  const handleFillDemoSeats = useCallback(async () => {
    if (client.mode !== 'demo' || session?.role !== 'host' || !client.fillDemoSeats) return;
    setActionBusy(true);
    setAppError('');
    try {
      await client.fillDemoSeats();
    } catch (error) {
      setAppError(friendlyError(error, '示範座位暫時無法鋪好。'));
    } finally {
      setActionBusy(false);
    }
  }, [client, session?.role]);

  const screen = resolveAppScreen({ booting, session, event });
  if (screen === 'loading') return <LoadingScreen />;

  return (
    <div className={`app-root${session ? ' app-root--game' : ' app-root--landing'}`}>
      {screen === 'syncing' && session ? (
        <SyncingScreen
          session={session}
          appError={appError}
          onRetry={() => {
            setAppError('');
            setSubscriptionNonce((value) => value + 1);
          }}
          onLogout={handleLogout}
          busy={actionBusy}
        />
      ) : session && event ? (
        <GameShell
          key={event.round}
          actionBusy={actionBusy}
          appError={appError}
          client={client}
          event={event}
          onCheckIn={handleCheckIn}
          onAcknowledgeRules={handleAcknowledgeRules}
          onDraw={handleDraw}
          onStartCompetition={handleStartCompetition}
          onFillDemoSeats={client.mode === 'demo' && session.role === 'host' && client.fillDemoSeats ? handleFillDemoSeats : undefined}
          onLogout={handleLogout}
          onReset={() => setConfirmResetRound(event.round)}
          session={session}
        />
      ) : (
        <Landing mode={client.mode} demoRequested={demoRequested} onOpenAuth={openAuth} />
      )}

      <AuthModal
        busy={authBusy}
        demoMode={client.mode === 'demo' || demoRequested}
        checkedIn={event?.checkedIn}
        error={authError}
        onClose={() => !authBusy && setAuthOpen(false)}
        onRoleChange={(role) => {
          setAuthRole(role);
          setAuthError('');
        }}
        onSubmit={handleLogin}
        open={authOpen}
        role={authRole}
      />
      <ConfirmDialog
        busy={actionBusy}
        confirmLabel="開啟全新一場"
        description={newEventResetDescription(event)}
        onCancel={() => !actionBusy && setConfirmResetRound(null)}
        onConfirm={handleReset}
        open={confirmResetRound !== null && event?.round === confirmResetRound}
        title="要開啟全新一場嗎？"
      />
      {appError && !session ? (
        <div className="toast toast--error" role="alert"><WifiOff size={17} /> {appError}</div>
      ) : null}
    </div>
  );
}

function SyncingScreen({
  session,
  appError,
  onRetry,
  onLogout,
  busy,
}: {
  session: Session;
  appError: string;
  onRetry: () => void;
  onLogout: () => void;
  busy: boolean;
}) {
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    setTimedOut(false);
    const timer = window.setTimeout(
      () => setTimedOut(syncTimedOut(startedAt, Date.now())),
      Math.max(0, startedAt + 10_000 - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [startedAt]);
  return (
    <main className="syncing-screen" data-syncing-screen role="status" aria-live="polite">
      <span className="brand-mark__seal">21</span>
      <h1>已登入為 {session.displayName}，同步中</h1>
      <p>
        {session.role === 'host' ? '主持人' : '參賽者'}身分已確認，正在同步圓桌最新狀態，請稍候…
      </p>
      {appError ? (
        <p className="toast toast--inline" role="alert">
          <WifiOff size={16} /> {appError}
        </p>
      ) : null}
      {timedOut || appError ? (
        <div className="syncing-screen__actions" data-sync-retry>
          <p>同步時間比預期久，可以重新訂閱最新狀態，或重新整理頁面。</p>
          <button
            className="button button--primary"
            data-sync-resubscribe
            disabled={busy}
            onClick={() => {
              setStartedAt(Date.now());
              onRetry();
            }}
            type="button"
          >
            <RefreshCw size={16} /> 重新訂閱同步
          </button>
          <button
            className="button button--ghost"
            data-sync-reload
            onClick={() => window.location.reload()}
            type="button"
          >
            重新整理頁面
          </button>
          <button className="button button--ghost" disabled={busy} onClick={onLogout} type="button">
            <LogOut size={16} /> 登出
          </button>
        </div>
      ) : null}
    </main>
  );
}

interface GameShellProps {
  client: GameClient;
  event: EventSnapshot;
  session: Session;
  actionBusy: boolean;
  appError: string;
  onDraw: () => void;
  onStartCompetition: () => Promise<boolean>;
  onAcknowledgeRules: () => Promise<void>;
  onFillDemoSeats?: () => void;
  onReset: () => void;
  onLogout: () => void;
  onCheckIn: () => void;
}

function GameShell({ client, event, session, actionBusy, appError, onDraw, onStartCompetition, onAcknowledgeRules, onFillDemoSeats, onReset, onLogout, onCheckIn }: GameShellProps) {
  const [now, setNow] = useState(() => client.serverNow());
  const [view, setView] = useState<'table' | 'competition'>('table');
  const [rulesReviewOpen, setRulesReviewOpen] = useState(false);
  const [competitionFocus, setCompetitionFocus] = useState(false);
  const [rulesCardOpen, setRulesCardOpen] = useState(true);
  useEffect(() => {
    // Phones start with the how-to card collapsed so check-in / host
    // controls own the first screen; desktop keeps it open.
    if (window.matchMedia('(max-width: 820px)').matches) setRulesCardOpen(false);
  }, []);
  useEffect(() => { if (event.competitionId && !actionBusy) setView('competition'); }, [event.competitionId, actionBusy]);
  const enterCompetition = () => { void onStartCompetition().then(started => { if (started) setView('competition'); }); };
  const phase = visiblePhase(event, now);
  const drawing = event.phase === 'DRAWING' && phase === 'DRAWING';
  const progress = getProgress(event, now);
  const count = checkedInCount(event);
  const participantCheckedIn = session.participantId ? Boolean(event.checkedIn?.[session.participantId]) : true;
  const participantRulesAcknowledged = session.participantId ? Boolean(event.rulesRead?.[session.participantId]) : false;
  const mandatoryRules = Boolean(
    session.role === 'participant'
      && session.participantId
      && event.rulesVersion === GAME_RULES_VERSION
      && phase === 'REVEALED'
      && !participantRulesAcknowledged,
  );
  const rulesModalOpen = mandatoryRules || rulesReviewOpen;
  const acknowledgeRules = async () => {
    await onAcknowledgeRules();
    setRulesReviewOpen(false);
  };
  const viewNavigation = (<nav className="festival-view-nav" aria-label="活動階段">
          <button type="button" aria-pressed={view === 'table'} onClick={() => setView('table')}>圓桌與分組</button>
          <button className="festival-view-nav__competition" type="button" aria-pressed={view === 'competition'} onClick={() => setView('competition')}>決戰 21 點・積分與獎項</button>
        </nav>);

  useEffect(() => {
    setNow(client.serverNow());
    if (event.phase !== 'DRAWING' || !event.draw) return;
    const revealAt = event.draw.revealAt;
    let timer: number | undefined;
    const tick = () => {
      window.clearTimeout(timer);
      const serverTime = client.serverNow();
      setNow(serverTime);
      if (serverTime < revealAt) timer = window.setTimeout(tick, Math.min(100, revealAt - serverTime));
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [client, event.draw?.id, event.draw?.revealAt, event.phase]);

  const focusMode = competitionFocus && view === 'competition' && phase === 'REVEALED';
  const seating = phase === 'WAITING' || phase === 'READY';
  return (
    <div
      className={`game-shell${focusMode ? ' game-shell--focus' : ''}${seating ? ' game-shell--seating' : ''}`}
      data-focus-mode={focusMode || undefined}
      data-seating={seating || undefined}
    >
      <header className="game-header">
        <div className="game-header__brand">
          <span className="brand-mark__seal brand-mark__seal--small">21</span>
          <div><b>決戰 21 點 <em>×</em> 黑馬逆襲</b><small>尾牙圓桌分菜分組</small></div>
        </div>
        <div className="game-header__status">
          <span className={`connection-pill connection-pill--${client.mode}`}>
            {client.mode === 'demo' ? <SparkleDot /> : <Radio size={14} />}
            {client.mode === 'demo' ? '示範模式・此裝置同步' : '即時同步'}
          </span>
          <span className="round-pill">第 {event.round} 場</span>
          <button
            aria-haspopup="dialog"
            className="game-rules-launcher"
            data-open-game-rules="true"
            onClick={() => setRulesReviewOpen(true)}
            type="button"
          >
            <BookOpen size={15} aria-hidden="true" />
            <span>遊戲玩法</span>
          </button>
        </div>
        <div className="game-header__account" data-current-user={session.displayName} title={`目前使用者：${session.displayName}`}>
          <span className="account-avatar" aria-hidden="true">{session.displayName.slice(0, 1)}</span>
          <span className="account-copy"><b data-current-user-name>{session.displayName}</b><small>{session.role === 'host' ? '主持人' : '參賽者'}</small></span>
          <button aria-label="登出" className="icon-button icon-button--header" disabled={actionBusy} onClick={onLogout} type="button"><LogOut size={18} /></button>
        </div>
      </header>

      <main className="game-main">
        <div className="game-banner">
          <div><span className="game-banner__kicker">{view === 'competition' && phase === 'REVEALED' ? '線上撲克牌對決' : phaseLabel(phase)}</span><h1>{view === 'competition' && phase === 'REVEALED' ? '決戰 21 點，開戰！' : phase === 'REVEALED' ? '你的隊伍，請上桌！' : '今晚的圓桌，等你來轉動'}</h1></div>
          <div className="game-banner__count"><span>已入席</span><b>{count}<small>/9</small></b></div>
        </div>
        {appError ? <div className="toast toast--inline" role="alert"><WifiOff size={16} /> {appError}</div> : null}

        {view === 'competition' && phase === 'REVEALED' ? viewNavigation : null}
        {view === 'competition' && phase === 'REVEALED' && session.role === 'host' ? (
          <div className="competition-host-actions" data-host-desk aria-label="主持人新活動控制">
            <div className="competition-host-actions__copy">
              <p className="section-eyebrow">HOST DESK</p>
              <p>{event.competitionId ? '目前比賽會結束並建立空白新活動；舊結果會保存。' : '建立空白新活動，讓所有人重新報到。'}</p>
            </div>
            <button className="button button--primary competition-host-actions__button" disabled={actionBusy} onClick={onReset} type="button">
              <RotateCcw size={17} /> {actionBusy ? '處理中…' : '開啟全新一場'}
            </button>
          </div>
        ) : null}
        {view === 'competition' && phase === 'REVEALED' ? <CompetitionWorkspace key={event.draw?.id} client={client} event={event} session={session} onFocusChange={setCompetitionFocus} onOpenRules={() => setRulesReviewOpen(true)} /> : null}
        <div className="game-layout" hidden={view === 'competition' && phase === 'REVEALED'}>
          <div className="game-primary">
            <TableScene event={event} now={now} serverNow={client.serverNow} phase={phase} highlightParticipantId={session.participantId} />
          </div>
          <aside className="game-sidebar">
            <details
              className="rules-card panel-card"
              open={rulesCardOpen}
              onToggle={(event) => setRulesCardOpen(event.currentTarget.open)}
            >
              <summary className="rules-card__heading">
                <RefreshCw size={17} aria-hidden="true" /><h2>今晚怎麼玩</h2>
                <span className="rules-card__toggle" aria-hidden="true"><span className="rules-card__expand-label">展開</span><span className="rules-card__collapse-label">收合</span><ChevronDown size={18} /></span>
              </summary>
              <ol><li><b>全員入席</b><span>9 位參賽者準備好</span></li><li><b>轉動圓桌</b><span>中央菜色依序出發</span></li><li><b>揭曉隊伍</b><span>黑熊組先出賽，主持人線上發牌</span></li></ol>
              {drawing ? <p className="rules-card__tip">分菜時間約 {Math.round(DRAW_DURATION_MS / 1000)} 秒，別眨眼！</p> : null}
            </details>
            {session.role === 'host' ? (
              <HostControls onStartCompetition={enterCompetition} competitionNavigation={view === 'table' && phase === 'REVEALED' ? viewNavigation : undefined} busy={actionBusy} event={event} onDraw={onDraw} onFillDemoSeats={onFillDemoSeats} onReset={onReset} phase={phase} />
            ) : (
              <ParticipantStatus competitionNavigation={view === 'table' && phase === 'REVEALED' ? viewNavigation : undefined} event={event} phase={phase} participantId={session.participantId} checkedIn={participantCheckedIn} busy={actionBusy} onCheckIn={onCheckIn} />
            )}
          </aside>
          <GroupCards elapsedMs={event.draw ? Math.max(0, now - event.draw.startedAt) : 0} event={event} phase={phase} progress={progress} />
        </div>
      </main>
      <GameRulesModal
        acknowledged={participantRulesAcknowledged}
        busy={actionBusy}
        mandatory={mandatoryRules}
        onAcknowledge={mandatoryRules ? acknowledgeRules : undefined}
        onClose={() => setRulesReviewOpen(false)}
        open={rulesModalOpen}
      />
    </div>
  );
}

function SparkleDot() {
  return <span className="sparkle-dot" aria-hidden="true">✦</span>;
}

interface ParticipantStatusProps {
  competitionNavigation?: ReactNode;
  event: EventSnapshot;
  phase: Phase;
  participantId?: ParticipantId;
  checkedIn: boolean;
  busy: boolean;
  onCheckIn: () => void;
}

function ParticipantStatus({ competitionNavigation, event, phase, participantId, checkedIn, busy, onCheckIn }: ParticipantStatusProps) {
  const group = participantId && phase === 'REVEALED' ? event.draw?.assignments[participantId] : undefined;
  const needsCheckIn = Boolean(participantId && !checkedIn && (event.phase === 'WAITING' || event.phase === 'READY'));
  return (
    <aside className="participant-status panel-card">
      <div className="participant-status__heading"><span className="participant-status__icon">✦</span><div><p className="section-eyebrow">YOUR SEAT</p><h2>{group ? '你的隊伍已揭曉' : '你的座位已保留'}</h2></div></div>
      {competitionNavigation}
      {group ? <div className={`your-group your-group--${group}`}><span className="your-group__label">你是</span><b>{group === 'bear' ? '黑熊組' : group === 'carp' ? '鯉魚組' : group === 'plum' ? '梅花組' : group === 'bubble_tea' ? '珍奶組' : '黑馬'}</b><span>{group === 'dark_horse' ? '神秘逆襲席，請準備登場！' : '請和同組夥伴準備對決！'}</span></div> : null}
      {needsCheckIn ? (
        <div className="checkin-action"><p>這一輪需要重新入座，準備好就按下報到。</p><button className="button button--primary button--full" disabled={busy} onClick={onCheckIn} type="button">{busy ? '報到中…' : '報到入座'}</button></div>
      ) : checkedIn ? (
        <div className="checked-in-note"><span>✓</span><p><b>已入席</b><small>等待主持人開桌</small></p></div>
      ) : (
        <div className="checked-in-note checked-in-note--muted"><span>•</span><p><b>尚未入席</b><small>請等待主持人開放</small></p></div>
      )}
    </aside>
  );
}


function CompetitionWorkspace({client,event,session,onFocusChange,onOpenRules}: {client:GameClient;event:EventSnapshot;session:Session;onFocusChange:(focus:boolean)=>void;onOpenRules:()=>void}) {
  const [competition,setCompetition] = useState<Competition|null>(null);
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(true);
  useEffect(() => {
    if (!event.draw) return;
    setLoading(true);
    let active = true;
    const stop = client.watchCompetition(event.draw.id, snapshot => {
      if (!active) return;
      setCompetition(current => !current || !snapshot || current.drawId !== snapshot.drawId || snapshot.version >= current.version ? snapshot : current);
      setLoading(false); setError('');
    }, e => {if (active) {setError(e.message);setLoading(false);}});
    return () => { active = false; stop(); };
  }, [client,event.draw?.id,event.round,session.role,session.participantId]);
  useEffect(() => {
    onFocusChange(isCompetitionFocusStatus(competition?.status));
  }, [competition?.status, onFocusChange]);
  useEffect(() => () => onFocusChange(false), [onFocusChange]);
  async function start() {
    const next = await beginOpeningMatch(client, event);
    setCompetition(current => !current || next.version >= current.version ? next : current);
  }
  async function command(value:CompetitionCommand) {
    if (!competition) throw new Error('競賽尚未建立。');
    const next = await client.competitionCommand(competition,value);
    setCompetition(current => !current || next.version >= current.version ? next : current);
  }
  if (loading) return <div className="panel-card competition-loading" role="status">正在同步競賽紀錄…</div>;
  return <CompetitionPanel client={client} competition={competition} event={event} session={session} onStart={start} onCommand={command} error={error} onOpenRules={onOpenRules} />;
}
