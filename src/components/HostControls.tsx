import type { ReactNode } from 'react';
import { Play, RotateCcw, ShieldCheck, UsersRound } from 'lucide-react';
import { GAME_RULES_VERSION, checkedInCount, rulesReadCount } from '../../shared/domain';
import type { EventSnapshot, Phase } from '../../shared/domain';

interface HostControlsProps {
  competitionNavigation?: ReactNode;
  event: EventSnapshot;
  phase: Phase;
  busy?: boolean;
  onDraw: () => void;
  onStartCompetition: () => void;
  onFillDemoSeats?: () => void;
  onReset: () => void;
}

export function HostControls({ competitionNavigation, event, phase, busy = false, onDraw, onStartCompetition, onFillDemoSeats, onReset }: HostControlsProps) {
  const count = checkedInCount(event);
  const allReady = count === 9;
  const isDrawing = phase === 'DRAWING';
  const isFinished = phase === 'REVEALED';
  const rulesRequired = event.rulesVersion === GAME_RULES_VERSION;
  const rulesRead = rulesReadCount(event);
  const allRulesRead = !rulesRequired || rulesRead === 9;
  const waitingForRules = isFinished && !event.competitionId && !allRulesRead;
  const newEventHint = event.competitionId
    ? '目前比賽會結束並建立空白新活動；舊結果會保存，所有人需要重新報到。'
    : event.draw
      ? '目前分組不會帶入新場；已保存的戰績保留，所有人需要重新報到。'
      : '會建立空白新活動；已保存的戰績保留，所有人需要重新報到。';

  return (
    <aside className="host-controls panel-card" aria-label="主持人控制台">
      <div className="host-controls__heading">
        <div className="host-controls__badge"><ShieldCheck size={17} /></div>
        <div><p className="section-eyebrow">HOST DESK</p><h2>主持控制台</h2></div>
      </div>
      {competitionNavigation}
      <div className="checkin-meter">
        <div className="checkin-meter__copy"><span><UsersRound size={16} /> 報到進度</span><b>{count}<small>/ 9</small></b></div>
        <div className="checkin-meter__track"><span style={{ width: `${(count / 9) * 100}%` }} /></div>
        <p>{isFinished ? event.competitionId ? '分組已確認，可回到目前的比賽與獎項。' : !allRulesRead ? '請等全員閱讀並確認玩法，再開始黑熊組初賽。' : '分組已揭曉，接著由黑熊組先出賽。' : allReady ? '全員到齊，可以開桌！' : `還差 ${9 - count} 位，請提醒大家入席`}</p>
      </div>
      {isFinished && rulesRequired && !event.competitionId ? (
        <div className="rules-ack-meter" data-rules-ack-progress="true" data-rules-read-count={rulesRead} aria-label={`讀玩法 ${rulesRead}/9`}>
          <div className="rules-ack-meter__copy"><span>讀玩法</span><b>{rulesRead}<small>/ 9</small></b></div>
          <div className="rules-ack-meter__track"><span style={{ width: `${(rulesRead / 9) * 100}%` }} /></div>
          <p>{allRulesRead ? '全員已確認，可以開戰。' : `還差 ${9 - rulesRead} 位確認玩法`}</p>
        </div>
      ) : null}
      <button className={`button button--primary button--full host-controls__start${isFinished ? ' button--mint' : ''}`} data-start-opening-match={isFinished ? true : undefined} disabled={!allReady || isDrawing || busy || waitingForRules} onClick={isFinished ? onStartCompetition : onDraw} type="button">
        <Play size={18} fill="currentColor" />
        {isDrawing ? '分菜進行中…' : isFinished ? busy ? '正在開啟比賽…' : waitingForRules ? '等待全員讀完玩法' : event.competitionId ? '進入比賽與獎項' : '開始黑熊組初賽' : allReady ? '啟動分菜' : '等待全員報到'}
      </button>
      {onFillDemoSeats ? (
        <button className="button button--demo-fill button--full" disabled={busy || isDrawing || isFinished} onClick={onFillDemoSeats} type="button">
          <UsersRound size={15} /> 填入示範座位
        </button>
      ) : null}
      <div className="host-controls__divider" />
      <button className="button button--ghost button--full host-controls__reset" disabled={busy} onClick={onReset} type="button">
        <RotateCcw size={16} /> 開啟全新一場
      </button>
      <p className="host-controls__hint">{newEventHint}</p>
    </aside>
  );
}
