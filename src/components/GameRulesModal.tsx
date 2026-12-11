import { useEffect, useState } from 'react';
import { BookOpen, CheckCircle2, Info, Sparkles, Trophy, UsersRound } from 'lucide-react';
import { Modal } from './Modal';
import '../game-rules.css';

interface GameRulesModalProps {
  open: boolean;
  /** Unread participants receive a deliberately non-dismissible version. */
  mandatory?: boolean;
  /** A read-only review (for example, the persistent header button). */
  acknowledged?: boolean;
  busy?: boolean;
  onClose: () => void;
  onAcknowledge?: () => Promise<void> | void;
}

function actionError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return message && message.length < 140 ? message : '確認沒有完成，請稍後再試。';
}

/**
 * The rules are intentionally written as short, scannable cards.  This modal
 * is also the one place where a participant acknowledges the server-stored
 * rules version; the review button never writes anything by itself.
 */
export function GameRulesModal({
  open,
  mandatory = false,
  acknowledged = false,
  busy = false,
  onClose,
  onAcknowledge,
}: GameRulesModalProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const actionBusy = busy || submitting;
  const canAcknowledge = mandatory && Boolean(onAcknowledge);

  useEffect(() => {
    if (open) setError('');
    if (!open) setSubmitting(false);
  }, [open]);

  const acknowledge = async () => {
    if (!canAcknowledge || actionBusy || !onAcknowledge) return;
    setSubmitting(true);
    setError('');
    try {
      await onAcknowledge();
    } catch (nextError) {
      setError(actionError(nextError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title="遊戲玩法"
      eyebrow={mandatory ? '開戰前請先閱讀' : '隨時可以回看'}
      onClose={mandatory ? undefined : onClose}
      dismissible={!mandatory}
      size="large"
      labelledBy="game-rules-modal-title"
      initialFocusSelector={mandatory ? '[data-game-rules-intro]' : undefined}
    >
      <div className="game-rules-modal" data-game-rules-modal="true" data-game-rules-mode={mandatory ? 'mandatory' : 'review'}>
        <p className="game-rules-modal__lead" data-game-rules-intro="true" tabIndex={mandatory ? -1 : undefined}>
          這是一場由「點數牌」和「花色牌」決定分數的線上對決。每個人只處理自己的兩張牌，按回合累計分數；21 是累計得分門檻，手上兩張牌不相加。
        </p>

        {mandatory ? (
          <div className="game-rules-modal__notice" role="status">
            <Info size={18} aria-hidden="true" />
            <span>請確認你已看懂以下玩法。全員確認後，主持人才可以開始第一場對決。</span>
          </div>
        ) : null}

        <div className="game-rules-modal__grid">
          <section className="game-rules-modal__card game-rules-modal__card--accent">
            <div className="game-rules-modal__card-heading">
              <span className="game-rules-modal__icon"><UsersRound size={18} aria-hidden="true" /></span>
              <div><p className="game-rules-modal__eyebrow">01・每回合</p><h3>兩張牌，分工看</h3></div>
            </div>
            <ul>
              <li>每位玩家在線上拿到兩張牌。</li>
              <li>選一張作為「點數牌」，另一張只看「花色牌」；兩張牌的花色可以不同。</li>
              <li>雙方都完成選牌前，只能看自己的手牌；完成後才揭露本回合結果。</li>
            </ul>
          </section>

          <section className="game-rules-modal__card">
            <div className="game-rules-modal__card-heading">
              <span className="game-rules-modal__icon"><BookOpen size={18} aria-hidden="true" /></span>
              <div><p className="game-rules-modal__eyebrow">02・點數與花色</p><h3>先比差，再套倍率</h3></div>
            </div>
            <ul>
              <li>數字牌照牌面計算；A = 1、J = 11、Q = 12、K = 13。</li>
              <li>花色大小固定為：黑桃 ＞ 紅心 ＞ 方塊 ＞ 梅花。</li>
              <li>21 是累計得分門檻，不是手牌總和；每回合只使用選定的點數牌。</li>
            </ul>
          </section>

          <section className="game-rules-modal__card">
            <div className="game-rules-modal__card-heading">
              <span className="game-rules-modal__icon"><Sparkles size={18} aria-hidden="true" /></span>
              <div><p className="game-rules-modal__eyebrow">03・本回合得分</p><h3>點數差 × 花色倍率</h3></div>
            </div>
            <ul>
              <li>點數差 = 雙方點數牌較大值 − 較小值；再依「獲勝者的花色」套倍率。</li>
              <li>獲勝者花色較大：×2；花色相同：×1；花色較小：×0.5；最後一律無條件捨去小數。</li>
              <li>點數較高者是本回合獲勝者並取得計算分數；落敗者本回合得 0 分。點數相同時，雙方均得 0 分。</li>
            </ul>
          </section>

          <section className="game-rules-modal__card game-rules-modal__card--goal">
            <div className="game-rules-modal__card-heading">
              <span className="game-rules-modal__icon"><Trophy size={18} aria-hidden="true" /></span>
              <div><p className="game-rules-modal__eyebrow">04・勝負與晉級</p><h3>累計到 21，就結束</h3></div>
            </div>
            <ul>
              <li>累計分數達到或超過 21 分，當前比賽立即結束；超過 21 的分數照樣保留，不倒退。</li>
              <li>四組初賽全部結束後，才依八人最終分數把同分者分群；同分的人一起比兩張牌：先比點數牌的點數，點數相同時，再比花色牌的花色（黑桃 ＞ 紅心 ＞ 方塊 ＞ 梅花）。點數牌的花色不算、花色牌的點數不算；兩關都同值的人繼續比到分出順序，已確定的位置不動。例：雙方點數牌都是 10，一方花色牌是黑桃、另一方是方塊，黑桃勝出。</li>
              <li>同分比牌不累加初賽積分，也不會為了搶 21 再開一場 21 分賽；接著進行黑馬挑戰，全部結束才產生九人總排名與獎項。</li>
              <li>每場初賽與黑馬挑戰結束後，畫面停留在開牌結果；兩位玩家各自按「知道結果了」確認，主持人才推進到下一場。</li>
            </ul>
          </section>

          <section className="game-rules-modal__card game-rules-modal__card--wide">
            <div className="game-rules-modal__card-heading">
              <span className="game-rules-modal__icon"><CheckCircle2 size={18} aria-hidden="true" /></span>
              <div><p className="game-rules-modal__eyebrow">05・黑馬挑戰</p><h3>抽牌定名次，贏了往上打</h3></div>
            </div>
            <p>黑馬本人從 A～8 只能抽一次，決定起始挑戰名次；牌會移到中央緩慢翻開，黑馬按「確認」後被挑戰者才收到通知，再由主持人開始挑戰。每一場都是新的 21 點對決，打完雙方確認結果、主持人推進。</p>
            <p>黑馬贏了就插入該名次、後面的名次順延，而且不能見好就收，必須繼續挑戰上一名，一路打到輸掉或打到第 1 名；中途輸掉停在已打到的名次。第一場就失敗，黑馬排在被挑戰者的下一名，後面的名次順延。例如挑戰第 4 名失敗，黑馬第 5 名，原第 5～8 名順延為第 6～9 名。黑馬挑戰全部結束，才產生最終九人排名與獎項。</p>
          </section>

          <section className="game-rules-modal__card game-rules-modal__card--wide game-rules-modal__card--deck">
            <div className="game-rules-modal__card-heading">
              <span className="game-rules-modal__icon"><BookOpen size={18} aria-hidden="true" /></span>
              <div><p className="game-rules-modal__eyebrow">06・牌局規則</p><h3>一副 52 張牌</h3></div>
            </div>
            <p>每場對決（包含每一場黑馬挑戰）都使用一副新的 52 張牌。雙人對決不足四張，或同分比牌不足本回合每人兩張時，由主持人依提示按「洗牌」延續；積分與歷史保留，系統不自動洗牌。請依畫面提示完成自己的選牌。</p>
          </section>
        </div>

        <details className="game-rules-modal__details" open>
          <summary><span>看一個具體算分例子</span><span aria-hidden="true">＋</span></summary>
          <div className="game-rules-modal__example">
            <b>例：點數 9 對點數 4</b>
            <p>點數差是 9 − 4 = 5。若獲勝者的花色是黑桃、對手是紅心（黑桃 ＞ 紅心），本回合就是 <strong>5 × 2 = 10 分</strong>。</p>
          </div>
        </details>

        {error ? <p className="game-rules-modal__error" role="alert">{error}</p> : null}

        <div className="game-rules-modal__footer">
          {mandatory ? (
            <button
              className="button button--primary game-rules-modal__ack"
              data-game-rules-acknowledge="true"
              disabled={actionBusy || !canAcknowledge}
              onClick={() => void acknowledge()}
              type="button"
            >
              <CheckCircle2 size={18} aria-hidden="true" />
              {actionBusy ? '確認中…' : '我了解，準備開戰'}
            </button>
          ) : (
            <div className="game-rules-modal__review-status">
              <span className="game-rules-modal__review-icon"><CheckCircle2 size={17} aria-hidden="true" /></span>
              <span>{acknowledged ? '本輪已確認；重新閱讀不需要再次確認。' : '這是玩法預覽；正式分組後會再請參賽者確認。'}</span>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

