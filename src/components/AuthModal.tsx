import { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, ShieldCheck, UserRound } from 'lucide-react';
import type { EventSnapshot, ParticipantId, Role } from '../../shared/domain';
import { PARTICIPANTS } from '../../shared/domain';
import { Modal } from './Modal';

interface AuthModalProps {
  open: boolean;
  role: Role;
  busy?: boolean;
  error?: string;
  demoMode?: boolean;
  checkedIn?: EventSnapshot['checkedIn'];
  onClose: () => void;
  onSubmit: (participantId: ParticipantId | undefined, credential: string) => void;
  onRoleChange: (role: Role) => void;
}

const roleCopy: Record<Role, { title: string; eyebrow: string; note: string }> = {
  participant: {
    title: '選擇你的座位',
    eyebrow: '參賽者報到',
    note: '選擇自己的姓名，輸入四碼密碼完成入座。正式生日密碼使用月日四碼。',
  },
  host: {
    title: '主持人登入',
    eyebrow: '主持台專用',
    note: '主持人可確認全員報到、啟動分菜，或在需要時開啟全新一場。',
  },
};

export function AuthModal({
  open,
  role,
  busy = false,
  error,
  demoMode = false,
  checkedIn = {},
  onClose,
  onSubmit,
  onRoleChange,
}: AuthModalProps) {
  const [participantId, setParticipantId] = useState<ParticipantId | ''>('');
  const [credential, setCredential] = useState('');
  const [showCredential, setShowCredential] = useState(false);

  useEffect(() => {
    if (!open) return;
    setParticipantId(role === 'participant' ? '' : '');
    setCredential('');
    setShowCredential(false);
  }, [open, role]);

  const copy = roleCopy[role];
  const valid = role === 'participant' ? Boolean(participantId) && /^\d{4}$/.test(credential) : credential.length === 8;

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || busy) return;
    onSubmit(participantId || undefined, credential);
  };

  return (
    <Modal open={open} onClose={onClose} size="medium" title={copy.title} eyebrow={copy.eyebrow}>
      <div className="auth-tabs" role="tablist" aria-label="登入身分">
        <button
          aria-selected={role === 'participant'}
          className={role === 'participant' ? 'auth-tabs__tab is-active' : 'auth-tabs__tab'}
          onClick={() => onRoleChange('participant')}
          role="tab"
          type="button"
        >
          <UserRound size={17} /> 參賽者
        </button>
        <button
          aria-selected={role === 'host'}
          className={role === 'host' ? 'auth-tabs__tab is-active' : 'auth-tabs__tab'}
          onClick={() => onRoleChange('host')}
          role="tab"
          type="button"
        >
          <ShieldCheck size={17} /> 主持人
        </button>
      </div>

      <form className="auth-form" onSubmit={handleSubmit}>
        {demoMode ? <div className="demo-callout">示範模式・只在這個瀏覽器同步，不會寫入正式尾牙資料</div> : null}
        <p className="auth-form__note">{copy.note}</p>

        {role === 'participant' ? (
          <fieldset className="participant-picker">
            <legend>今天的名字</legend>
            <div className="participant-picker__grid">
              {PARTICIPANTS.map((participant) => (
                <button
                  aria-pressed={participantId === participant.id}
                  className={participantId === participant.id ? 'participant-chip is-selected' : 'participant-chip'}
                  key={participant.id}
                  onClick={() => setParticipantId(participant.id)}
                  type="button"
                >
                  <span className="participant-chip__avatar">{participant.name.slice(0, 1)}</span>
                  <span className="participant-chip__copy"><b>{participant.name}</b><small className={checkedIn[participant.id] ? 'is-seated' : ''}>{checkedIn[participant.id] ? '已入座' : '未入座'}</small></span>
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}

        <label className="field-label" htmlFor="credential">
          {role === 'participant' ? '4 碼 PIN' : '主持人通行碼'}
          <span className="field-label__hint">{role === 'participant' ? '可含開頭的 0' : 'host＋月日四碼'}</span>
        </label>
        <div className="credential-field">
          <KeyRound aria-hidden size={18} />
          <input
            autoComplete="one-time-code"
            id="credential"
            inputMode={role === 'participant' ? 'numeric' : 'text'}
            maxLength={role === 'participant' ? 4 : 8}
            onChange={(event) => {
              const value = role === 'participant' ? event.target.value.replace(/\D/g, '') : event.target.value;
              setCredential(value.slice(0, role === 'participant' ? 4 : 8));
            }}
            placeholder={role === 'participant' ? '例如 0421' : '輸入 8 個字元'}
            type={showCredential ? 'text' : 'password'}
            value={credential}
          />
          <button
            aria-label={showCredential ? '隱藏通行碼' : '顯示通行碼'}
            className="credential-field__toggle"
            onClick={() => setShowCredential((current) => !current)}
            type="button"
          >
            {showCredential ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <button className="button button--primary button--full" disabled={!valid || busy} type="submit">
          {busy ? '確認中…' : role === 'participant' ? '入座' : '進入主持台'}
        </button>
      </form>
    </Modal>
  );
}
