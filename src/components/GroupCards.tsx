import { Check, LockKeyhole, Trophy, UsersRound } from 'lucide-react';
import type { EventSnapshot, GroupId, Phase } from '../../shared/domain';
import { DRAW_DURATION_MS, GROUPS, PARTICIPANTS } from '../../shared/domain';
import { CARD_REVEAL_TIMES_MS, getCardRevealState, usePrefersReducedMotion } from './animation';
import { MascotSprite, GROUP_ORDER } from './TableScene';

interface GroupCardsProps {
  event: EventSnapshot;
  phase: Phase;
  progress: number;
  elapsedMs?: number;
}

function groupMembers(event: EventSnapshot, groupId: GroupId) {
  return PARTICIPANTS.filter((participant) => event.draw?.assignments?.[participant.id] === groupId);
}

export function GroupCards({ event, phase, progress, elapsedMs: suppliedElapsedMs }: GroupCardsProps) {
  const reducedMotion = usePrefersReducedMotion();
  const elapsedMs = reducedMotion && phase === 'DRAWING' ? DRAW_DURATION_MS : suppliedElapsedMs ?? progress * DRAW_DURATION_MS;
  return (
    <GroupCardsContent elapsedMs={elapsedMs} event={event} phase={phase} />
  );
}

function GroupCardsContent({ event, phase, elapsedMs }: { event: EventSnapshot; phase: Phase; elapsedMs: number }) {
  return (
    <section className="groups-panel" aria-label="分組卡片">
      <div className="groups-panel__heading">
        <div>
          <p className="section-eyebrow"><UsersRound size={14} /> 分組看板</p>
          <h2>五隊，今晚一起開戰</h2>
        </div>
        <p className="groups-panel__order">出賽順序：黑熊 <span>→</span> 鯉魚 <span>→</span> 梅花 <span>→</span> 珍奶</p>
      </div>
      <div className="group-cards-grid">
        {GROUPS.map((group) => {
          const isHorse = group.id === 'dark_horse';
          const members = groupMembers(event, group.id);
          const horseMember = isHorse ? members[0] : undefined;
          const groupIndex = GROUP_ORDER.indexOf(group.id);
          const revealIndex = isHorse ? 4 : groupIndex;
          const fullyRevealed = phase === 'REVEALED' || (revealIndex >= 0 && getCardRevealState(revealIndex, elapsedMs));
          const currentlyRevealing = phase === 'DRAWING' && !fullyRevealed && revealIndex >= 0 && elapsedMs >= CARD_REVEAL_TIMES_MS[revealIndex] - 600;
          const revealStart = revealIndex <= 0 ? 0 : CARD_REVEAL_TIMES_MS[revealIndex - 1];
          const revealEnd = revealIndex >= 0 ? CARD_REVEAL_TIMES_MS[revealIndex] : 14_000;
          const cardProgress = fullyRevealed ? 100 : Math.min(100, Math.max(0, ((elapsedMs - revealStart) / Math.max(1, revealEnd - revealStart)) * 100));
          return (
            <article className={`group-card group-card--${group.id}${fullyRevealed ? ' is-revealed' : ''}${currentlyRevealing ? ' is-current' : ''}`} key={group.id}>
              <div className="group-card__topline">
                <div className="group-card__mascot"><MascotSprite group={group.id} /></div>
                <span className="group-card__status">
                  {fullyRevealed ? <><Check size={13} /> 已揭曉</> : currentlyRevealing ? '揭曉中…' : <><LockKeyhole size={13} /> 待揭曉</>}
                </span>
              </div>
              <div className="group-card__title-row">
                <div>
                  <h3>{group.name}</h3>
                  <p>{isHorse ? '神秘加碼席' : '兩位隊友'}</p>
                </div>
                {isHorse ? <Trophy className="group-card__trophy" size={24} /> : <span className="group-card__count">{fullyRevealed ? members.length : '？'}<small>人</small></span>}
              </div>
              {isHorse ? (
                <div className="horse-badge">
                  <span>🐎</span>
                  <b>{fullyRevealed && horseMember ? horseMember.name : '神秘黑馬'}</b>
                  <small>{fullyRevealed ? '黑馬逆襲者・請上桌' : '一位神秘逆襲者・待揭曉'}</small>
                </div>
              ) : (
                <div className="group-card__members">
                  {(members.length ? members : [null, null]).map((member, index) => {
                    const revealed = fullyRevealed && Boolean(member);
                    return (
                      <div className={`group-member${revealed ? ' is-arrived' : ''}`} key={member?.id ?? `unknown-${index}`}>
                        <span className="group-member__avatar">{revealed && member ? member.name.slice(0, 1) : '？'}</span>
                        <span>{revealed && member ? member.name : '等待揭曉'}</span>
                        {revealed ? <Check className="group-member__check" size={13} /> : null}
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="group-card__progress" aria-hidden="true"><span style={{ transform: `scaleX(${cardProgress / 100})` }} /></div>
            </article>
          );
        })}
      </div>
      {phase === 'REVEALED' ? <p className="groups-panel__prompt">請黑熊組先出賽 <span>✦</span> 準備接招！</p> : null}
    </section>
  );
}
