import { useRef, type CSSProperties } from 'react';
import { Check, ChefHat, CircleHelp, Clock3, Sparkles } from 'lucide-react';
import type { EventSnapshot, GroupId, ParticipantId, Phase } from '../../shared/domain';
import { DRAW_DURATION_MS, GROUPS, PARTICIPANTS } from '../../shared/domain';
import {
  FOOD_SLOTS,
  getPlateTimelineState,
  getPlateArriveAt,
  getSpinnerAngle,
  usePrefersReducedMotion,
  CARD_REVEAL_TIMES_MS,
  type Point,
} from './animation';
import { useNameplateLayout } from './name-layout';

export const SEAT_LAYOUT = [
  { id: 'host', label: '主持人', x: 50, y: 3, type: 'host' as const },
  { id: 'winnie', label: 'Winnie', x: 76, y: 10, type: 'participant' as const },
  { id: 'r2', label: 'R2', x: 91, y: 30, type: 'participant' as const },
  { id: 'yoro', label: 'Yoro', x: 91, y: 69, type: 'participant' as const },
  { id: 'jasmine', label: 'Jasmine', x: 76, y: 90, type: 'participant' as const },
  { id: 'jimmy', label: 'Jimmy', x: 50, y: 97, type: 'participant' as const },
  { id: 'wei', label: 'Wei', x: 24, y: 90, type: 'participant' as const },
  { id: 'berlin', label: 'Berlin', x: 9, y: 69, type: 'participant' as const },
  { id: 'brian', label: 'Brian', x: 9, y: 30, type: 'participant' as const },
  { id: 'jacky', label: 'Jacky', x: 24, y: 10, type: 'participant' as const },
] as const;

const GROUP_ORDER: GroupId[] = ['bear', 'carp', 'plum', 'bubble_tea'];
const GROUP_BY_ID = Object.fromEntries(GROUPS.map((group) => [group.id, group])) as Record<GroupId, (typeof GROUPS)[number]>;

const mascotLabel: Record<GroupId, string> = {
  bear: '黑熊',
  carp: '鯉魚',
  plum: '梅花',
  bubble_tea: '珍奶',
  dark_horse: '黑馬',
};

const spriteClass: Record<GroupId, string> = {
  bear: 'mascot-sprite--bear',
  carp: 'mascot-sprite--carp',
  plum: 'mascot-sprite--plum',
  bubble_tea: 'mascot-sprite--tea',
  dark_horse: 'mascot-sprite--horse',
};

const dishEmoji: Record<GroupId, string> = {
  bear: '🐻',
  carp: '🐟',
  plum: '🌸',
  bubble_tea: '🧋',
  dark_horse: '🐎',
};

interface TableSceneProps {
  event: EventSnapshot;
  phase: Phase;
  now: number;
  highlightParticipantId?: ParticipantId;
}

export function MascotSprite({ group, small = false }: { group: GroupId; small?: boolean }) {
  const spriteStyle = { '--mascot-atlas': `url("${import.meta.env.BASE_URL}assets/mascots.png")` } as CSSProperties;
  return (
    <span className={`mascot-sprite ${spriteClass[group]}${small ? ' mascot-sprite--small' : ''}`} role="img" aria-label={mascotLabel[group]} style={spriteStyle}>
      <span className="mascot-sprite__fallback" aria-hidden="true">{dishEmoji[group]}</span>
    </span>
  );
}

function getGroupMembers(assignments: Record<ParticipantId, GroupId> | undefined, groupId: GroupId) {
  return PARTICIPANTS.filter((participant) => assignments?.[participant.id] === groupId);
}

function groupArrivalIndex(groupId: GroupId, participantId: ParticipantId, assignments?: Record<ParticipantId, GroupId>) {
  const members = getGroupMembers(assignments, groupId);
  const index = members.findIndex((member) => member.id === participantId);
  if (index < 0) return -1;
  return GROUP_ORDER.indexOf(groupId) * 2 + index;
}

export function getPlateMember(index: number, assignments?: Record<ParticipantId, GroupId>) {
  const group = FOOD_SLOTS[index];
  if (!group || !assignments) return undefined;
  const occurrence = FOOD_SLOTS.slice(0, index).filter((slot) => slot === group).length;
  return getGroupMembers(assignments, group)[occurrence];
}

function getProgress(event: EventSnapshot, now: number) {
  if (!event.draw) return 0;
  const duration = Math.max(1, event.draw.revealAt - event.draw.startedAt || DRAW_DURATION_MS);
  return Math.min(1, Math.max(0, (now - event.draw.startedAt) / duration));
}

export function getSeatTarget(participantId: ParticipantId | undefined, compact = false): Point {
  const seat = SEAT_LAYOUT.find((item) => item.id === participantId);
  const target = { x: 50 + ((seat?.x ?? 50) - 50) * 0.72, y: 50 + ((seat?.y ?? 50) - 50) * 0.72 };
  if (participantId === 'brian' || participantId === 'r2') target.y = 42.5;
  if (participantId === 'berlin' || participantId === 'yoro') target.y = 54.5;
  if (participantId === 'jacky') { target.x = 30; target.y = 24.5; }
  if (participantId === 'winnie') { target.x = 70; target.y = 24.5; }
  if (participantId === 'wei') { target.x = 30; target.y = 74; }
  if (participantId === 'jasmine') { target.x = 70; target.y = 74; }
  if (participantId === 'jimmy') target.y = 82;
  return target;
}

export function TableScene({ event, phase, now, highlightParticipantId }: TableSceneProps) {
  const assignments = event.draw?.assignments;
  const progress = getProgress(event, now);
  const drawing = phase === 'DRAWING';
  const finished = phase === 'REVEALED';
  const reducedMotion = usePrefersReducedMotion();
  const stageRef = useRef<HTMLDivElement>(null);
  const nameLayout = useNameplateLayout(stageRef, SEAT_LAYOUT, `${event.draw?.id ?? 'idle'}:${phase}`);
  const compact = nameLayout.compact;
  const rawElapsed = event.draw ? now - event.draw.startedAt : 0;
  const elapsed = reducedMotion && drawing ? DRAW_DURATION_MS : rawElapsed;
  const spinnerAngle = getSpinnerAngle(Math.max(0, elapsed));
  const horse = PARTICIPANTS.find((participant) => assignments?.[participant.id] === 'dark_horse');
  const horseTarget = getSeatTarget(horse?.id, compact);
  const horseRevealed = Boolean(horse && (finished || elapsed >= CARD_REVEAL_TIMES_MS[4]));
  const plateStates = FOOD_SLOTS.map((group, index) => {
    const member = getPlateMember(index, assignments);
    const target = getSeatTarget(member?.id, compact);
    const state = getPlateTimelineState(index, elapsed, target);
    return { group, index, member, target, state };
  });

  return (
    <section className="table-panel" aria-label="固定圓桌與座位">
      <div className="table-panel__heading">
        <div>
          <p className="section-eyebrow"><Sparkles size={14} /> 圓桌現場</p>
          <h2>{finished ? '分菜完成，請記住你的隊伍' : drawing ? '圓桌正在轉動…' : '大家都到齊了嗎？'}</h2>
        </div>
        <div className={`draw-state draw-state--${phase.toLowerCase()}`}>
          {finished ? <Check size={15} /> : drawing ? <Clock3 className="draw-state__clock" size={15} /> : <CircleHelp size={15} />}
          {finished ? '已揭曉' : drawing ? `${Math.round(progress * 100)}%` : '等待開桌'}
        </div>
      </div>
      <div className={`table-stage${compact ? ' is-compact' : ''}`} ref={stageRef} style={{ '--draw-progress': progress } as CSSProperties}>
        <div className="table-shadow" aria-hidden="true" />
        <div className="table-surface">
          <div className="table-inlay" aria-hidden="true" />
          <div
            aria-label="中央轉盤"
            className={`lazy-susan${drawing ? ' lazy-susan--active' : ''}`}
            style={{ '--spinner-angle': `${spinnerAngle}deg` } as CSSProperties}
          >
            <span className="lazy-susan__center-label">{drawing ? '分菜中' : finished ? '' : '準備開桌'}</span>
          </div>
          {finished ? <div className="table-finished-mark"><Check size={24} /><span>圓桌分組完成</span></div> : null}
        </div>

        {/* These eight DOM nodes persist for the entire draw. Their only source of truth
            is the server-relative timeline above; there are no fading ghost/seat copies. */}
        {plateStates.map(({ group, index, member, state }) => (
          <div
            aria-label={`${GROUP_BY_ID[group].name}${state.arrived && member ? `・${member.name}` : ''}`}
            className={`draw-plate${state.departed ? ' is-flying' : ''}${state.arrived ? ' is-arrived' : ''}`}
            data-plate-index={index}
            data-recipient={member?.id || ''}
            data-state={state.arrived ? 'arrived' : state.departed ? 'flying' : 'center'}
            key={`plate-${index}`}
            style={{ left: `${state.position.x}%`, top: `${state.position.y}%` } as CSSProperties}
          >
            <div className="draw-plate__dish"><MascotSprite group={group} /></div>
            <span className="draw-plate__label">{GROUP_BY_ID[group].shortName}</span>
          </div>
        ))}
        {horseRevealed && horse ? (
          <div className="seat-horse-badge" aria-label={`${horse.name}・黑馬`} style={{ left: `${horseTarget.x}%`, top: `${horseTarget.y}%` }}>
            <MascotSprite group="dark_horse" />
            <b>黑馬</b>
          </div>
        ) : null}

        {SEAT_LAYOUT.map((seat) => {
          const isHost = seat.type === 'host';
          const participant = PARTICIPANTS.find((item) => item.id === seat.id);
          const group = participant ? assignments?.[participant.id] : undefined;
          const arrival = participant && group ? groupArrivalIndex(group, participant.id, assignments) : -1;
          const revealed = group === 'dark_horse' ? horseRevealed : Boolean(group && arrival >= 0 && elapsed >= getPlateArriveAt(arrival));
          const checkedIn = participant ? Boolean(event.checkedIn?.[participant.id]) : true;
          const highlighted = participant?.id === highlightParticipantId;
          return (
            <div
              className={`table-seat table-seat--${seat.type}${checkedIn ? ' is-checked-in' : ''}${highlighted ? ' is-you' : ''}${revealed ? ' has-dish' : ''}`}
              key={seat.id}
              style={{
                '--seat-x': `${seat.x}%`,
                '--seat-y': `${seat.y}%`,
                '--label-offset-x': `${nameLayout.offsets[seat.id]?.x ?? 0}px`,
                '--label-offset-y': `${nameLayout.offsets[seat.id]?.y ?? 0}px`,
              } as CSSProperties}
            >
              <div className="chair-back" aria-hidden="true" />
              <div className="seat-nameplate" data-nameplate={seat.id}>
                <span className="seat-nameplate__avatar">{isHost ? <ChefHat size={16} /> : participant?.name.slice(0, 1)}</span>
                <span className="seat-nameplate__name">{seat.label}</span>
                {isHost ? <span className="seat-nameplate__role">HOST</span> : checkedIn ? <span className="seat-nameplate__check"><Check size={11} /></span> : null}
                {revealed && group ? <span className="seat-nameplate__group">{GROUP_BY_ID[group].shortName}</span> : null}
              </div>
            </div>
          );
        })}
      </div>
      <div className="table-panel__legend">
        <span><i className="legend-dot legend-dot--checked" /> 已入席</span>
        {drawing ? <span><i className="legend-dot legend-dot--moving" /> 菜色抵達中</span> : null}
        <span className="table-panel__hint">固定座位・只轉動中央轉盤</span>
      </div>
    </section>
  );
}

export function dishArrived(progress: number, index: number, phase: Phase) {
  if (phase === 'REVEALED') return true;
  return phase === 'DRAWING' && progress * DRAW_DURATION_MS >= getPlateArriveAt(index);
}

export { GROUP_ORDER, GROUP_BY_ID, groupArrivalIndex, getProgress };
