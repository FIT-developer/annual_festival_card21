import { Crown, Medal, Sparkles, Star } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Competition } from '../../shared/competition';
import { PARTICIPANTS } from '../../shared/domain';
import { MascotSprite } from './TableScene';
import '../winners-podium.css';

const MEDALS = ['gold', 'silver', 'bronze'] as const;
const TITLES = ['冠軍', '亞軍', '季軍'];

export function WinnersPodium({
  competition,
  revealed = [true, true, true],
}: {
  competition: Competition;
  /** Ceremony reveal state per podium rank (1st, 2nd, 3rd). */
  revealed?: [boolean, boolean, boolean];
}) {
  if (!competition.finalRanking || competition.finalRanking.length < 3) return null;
  return (
    <div className="winners-podium" aria-label="榮耀前三名" data-winners-podium>
      {competition.finalRanking.slice(0, 3).map((id, index) => {
        const player = PARTICIPANTS.find((item) => item.id === id)!;
        const preliminary = Object.values(competition.matches).find(
          (match) =>
            match.type === 'preliminary' &&
            match.status === 'COMPLETED' &&
            match.players.includes(id),
        );
        const score = preliminary?.totals[preliminary.players.indexOf(id)];
        const horse = id === competition.horseId;
        const isRevealed = revealed[index] !== false;
        return (
          <article
            className={`podium-card podium-card--${MEDALS[index]}`}
            data-podium-rank={index + 1}
            data-podium-masked={isRevealed ? undefined : true}
            key={id}
          >
            <div className="podium-card__shine" aria-hidden="true" />
            <div className="podium-card__sparks" aria-hidden="true">
              {Array.from({ length: index === 0 ? 6 : index === 1 ? 3 : 2 }, (_, i) => (
                <Star key={i} style={{ '--spark-index': i } as CSSProperties} fill="currentColor" />
              ))}
            </div>
            <span className="podium-card__title">
              {index === 0 ? <Sparkles size={15} /> : null}
              {TITLES[index]}
            </span>
            <span className="podium-card__medal" aria-hidden="true">
              {index === 0 ? <Crown /> : <Medal />}
            </span>
            <span className="podium-card__rank">{String(index + 1).padStart(2, '0')}</span>
            <h4>{isRevealed ? player.name : '？？？'}</h4>
            <span className="podium-card__team">
              <MascotSprite group={competition.assignments[id]} small />
              {isRevealed ? (horse ? '黑馬挑戰者' : '今晚的榮耀得主') : '等待主持人揭曉'}
            </span>
            <div className="podium-card__score">
              {!isRevealed ? (
                <b>尚未揭曉</b>
              ) : score === undefined ? (
                <b>黑馬挑戰順位</b>
              ) : (
                <>
                  <span>初賽積分</span>
                  <strong>
                    {score}
                    <small>分</small>
                  </strong>
                </>
              )}
            </div>
            <span className="podium-card__base">第 {index + 1} 名</span>
          </article>
        );
      })}
    </div>
  );
}
