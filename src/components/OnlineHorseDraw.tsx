import { useRef, useState } from 'react';
import { AlertTriangle, Clock3, LockKeyhole, Sparkles, Trophy } from 'lucide-react';
import type { Competition } from '../../shared/competition';
import { PARTICIPANTS, type ParticipantId, type Session } from '../../shared/domain';
import type { GameClient } from '../services/game-client';
import { CardBack, CardFace } from './OnlineMatch';
import '../online-horse.css';

export function OnlineHorseDraw({
  competition,
  session,
  client,
}: {
  competition: Competition;
  session: Session;
  client: GameClient;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState<Competition['horseChallenge']>(null);
  const selected = useRef<{ index: number; requestId: string } | null>(null);
  const owner = session.role === 'participant' && session.participantId === competition.horseId;
  const horseName = name(competition.horseId);
  const outcome = competition.horseChallenge ?? confirmed;
  async function draw(index: number) {
    if (!owner || busy || outcome) return;
    let request = selected.current;
    if (request && request.index !== index) return;
    if (!request) {
      request = { index, requestId: crypto.randomUUID() };
      selected.current = request;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await client.drawHorseCard(competition, index, request.requestId);
      setConfirmed(updated.horseChallenge);
    } catch (e) {
      setError(e instanceof Error ? e.message : '抽牌尚未確認，請重試同一張牌。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="oh-draw" data-online-horse-draw aria-label="黑馬抽取挑戰名次">
      <header className="competition-stage-heading">
        <div>
          <p className="section-eyebrow">
            <Sparkles size={14} /> DARK HORSE
          </p>
          <h3>{horseName} 的唯一挑戰機會</h3>
          <p>八張 A～8 已洗勻。由黑馬本人選一張，揭曉挑戰第幾名。</p>
          <p>挑戰成功進入抽中名次；失敗則排在被挑戰者下一名。</p>
        </div>
        <Trophy size={27} />
      </header>
      <div className="oh-ranking" aria-label="已確認的八人排名">
        {competition.ranking?.map((id, index) => (
          <div key={id}>
            <b>第 {index + 1} 名</b>
            <span>{name(id)}</span>
          </div>
        ))}
      </div>
      {error ? (
        <p role="alert" className="oh-error">
          <AlertTriangle size={17} />
          {error}請點同一張牌重試。
        </p>
      ) : null}
      {outcome ? (
        <div className="oh-result" role="status">
          <CardFace
            card={{ rank: outcome.rank === 1 ? 'A' : outcome.rank, suit: 'spades' }}
            label={`抽中第 ${outcome.rank} 名`}
          />
          <p>
            抽中第 <b>{outcome.rank}</b> 名，挑戰 <strong>{name(outcome.targetId)}</strong>
          </p>
        </div>
      ) : (
        <>
          <div className="oh-cards">
            {Array.from({ length: 8 }, (_, index) => (
              <button
                type="button"
                key={index}
                className={selected.current?.index === index ? 'is-selected' : ''}
                data-horse-card={index}
                aria-label={`抽第 ${index + 1} 張牌`}
                disabled={
                  !owner || busy || Boolean(selected.current && selected.current.index !== index)
                }
                onClick={() => void draw(index)}
              >
                <CardBack label="未公開的挑戰牌" />
                <span>
                  {!owner
                    ? '未揭曉'
                    : busy && selected.current?.index === index
                      ? '揭曉中…'
                      : selected.current?.index === index && error
                        ? '重試這張牌'
                        : '選這張'}
                </span>
              </button>
            ))}
          </div>
          {owner ? (
            <p className="oh-note">
              <LockKeyhole size={16} />
              只能抽一次，確認後就會公布指定對手。
            </p>
          ) : (
            <p className="oh-note">
              <Clock3 size={16} />
              等待 {horseName} 在自己的視窗選牌；其他人無法代抽。
            </p>
          )}
        </>
      )}
    </section>
  );
}

function name(id: ParticipantId) {
  return PARTICIPANTS.find((person) => person.id === id)?.name ?? id;
}
