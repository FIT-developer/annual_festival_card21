import type { ReactNode } from 'react';
import { Play, RotateCcw, ShieldCheck, UsersRound } from 'lucide-react';
import type { EventSnapshot, Phase } from '../../shared/domain';
import { checkedInCount } from '../../shared/domain';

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
        <p>{isFinished ? event.competitionId ? '分組已確認，可回到目前的比賽與獎項。' : '分組已揭曉，接著由黑熊組先出賽。' : allReady ? '全員到齊，可以開桌！' : `還差 ${9 - count} 位，請提醒大家入席`}</p>
      </div>
      <button className={`button button--primary button--full host-controls__start${isFinished ? ' button--mint' : ''}`} data-start-opening-match={isFinished ? true : undefined} disabled={!allReady || isDrawing || busy} onClick={isFinished ? onStartCompetition : onDraw} type="button">
        <Play size={18} fill="currentColor" />
        {isDrawing ? '分菜進行中…' : isFinished ? busy ? '正在開啟比賽…' : event.competitionId ? '進入比賽與獎項' : '開始黑熊組初賽' : allReady ? '啟動分菜' : '等待全員報到'}
      </button>
      {onFillDemoSeats ? (
        <button className="button button--demo-fill button--full" disabled={busy || isDrawing || isFinished} onClick={onFillDemoSeats} type="button">
          <UsersRound size={15} /> 填入示範座位
        </button>
      ) : null}
      <div className="host-controls__divider" />
      <button className="button button--ghost button--full host-controls__reset" disabled={busy || isDrawing || Boolean(event.competitionId)} onClick={onReset} type="button">
        <RotateCcw size={16} /> 重置本輪
      </button>
      <p className="host-controls__hint">{event.competitionId ? '競賽已建立，分組與戰績已鎖定，不能重置分菜。' : '重置會清除本輪分組，需再次確認才會執行。'}</p>
    </aside>
  );
}
