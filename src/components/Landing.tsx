import { ArrowRight, Crown, Flower2, LogIn, Sparkles, UsersRound } from 'lucide-react';
import type { Role } from '../../shared/domain';

interface LandingProps {
  mode: 'live' | 'demo' | 'unconfigured';
  demoRequested: boolean;
  onOpenAuth: (role: Role) => void;
}

export function Landing({ mode, demoRequested, onOpenAuth }: LandingProps) {
  const isDemo = mode === 'demo' || demoRequested;

  return (
    <div className="landing-shell">
      <div className="curtain curtain--left" aria-hidden="true" />
      <div className="curtain curtain--right" aria-hidden="true" />
      <div className="landing-decoration landing-decoration--left" aria-hidden="true" />
      <div className="landing-decoration landing-decoration--right" aria-hidden="true" />
      <div className="bunting" aria-hidden="true">
        <span /><span /><span /><span /><span /><span /><span /><span /><span />
      </div>

      <header className="landing-header">
        <div className="brand-mark">
          <span className="brand-mark__seal">21</span>
          <span>
            <b>工程部</b>
            <small>ANNUAL FESTIVAL</small>
          </span>
        </div>
        <div className="header-pill"><Sparkles size={15} /> {isDemo ? '示範模式' : '年末限定場'}</div>
      </header>

      <main className="landing-main">
        <section className="hero-copy">
          <p className="hero-kicker"><span>尾牙圓桌分菜分組</span><span className="hero-kicker__dot" /><span>2026</span></p>
          <h1><span>決戰 21 點</span><em>× 黑馬逆襲</em></h1>
          <p className="hero-lede"><span>今晚不靠運氣，靠一桌好朋友。</span><span>轉動圓桌，讓每一道菜揭曉你的賽道。</span></p>
          <div className="hero-ornament" aria-hidden="true"><span /><i>✦</i><span /></div>
          {mode === 'unconfigured' && !demoRequested ? (
            <div className="setup-note">
              <span className="setup-note__dot" />
              <span>正式場地尚未開放，先來試玩示範場</span>
            </div>
          ) : null}
        </section>

        <section className="entry-card" aria-label="選擇進入方式">
          <div className="entry-card__lantern" aria-hidden="true"><span>福</span></div>
          <div className="entry-card__heading">
            <p className="section-eyebrow">TAKE YOUR SEAT</p>
            <h2>{isDemo ? '準備好入座了嗎？' : '今晚，你是哪一席？'}</h2>
            <p>選擇身分，沿著紅毯入席。</p>
          </div>
          <div className="entry-actions">
            <button className="entry-choice entry-choice--participant" onClick={() => onOpenAuth('participant')} type="button">
              <span className="entry-choice__icon"><UsersRound size={23} /></span>
              <span><b>我是參賽者</b><small>選名字・輸入 PIN</small></span>
              <ArrowRight size={20} />
            </button>
            <button className="entry-choice entry-choice--host" onClick={() => onOpenAuth('host')} type="button">
              <span className="entry-choice__icon"><Crown size={23} /></span>
              <span><b>我是主持人</b><small>開桌・啟動分菜</small></span>
              <ArrowRight size={20} />
            </button>
          </div>
          {!isDemo ? (
            <a className="demo-link" href="?demo=1">
              <Sparkles size={15} /> 先逛逛示範場 <span>不需要正式帳號</span>
            </a>
          ) : (
            <div className="demo-link demo-link--static"><Sparkles size={15} /> 這是同一個瀏覽器的示範場</div>
          )}
        </section>
      </main>

      <footer className="landing-footer">
        <span><Flower2 size={16} /> 每個人都有一席之地</span>
        <span><LogIn size={16} /> 入席後即時同步</span>
      </footer>
    </div>
  );
}
