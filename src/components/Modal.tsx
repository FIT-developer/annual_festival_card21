import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  title: string;
  eyebrow?: string;
  onClose?: () => void;
  children: ReactNode;
  size?: 'small' | 'medium' | 'large';
  labelledBy?: string;
  /** Mandatory dialogs can keep the user in place until the required action is complete. */
  dismissible?: boolean;
  /** Optional selector for the element that should receive focus when opening. */
  initialFocusSelector?: string;
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [href], [tabindex]:not([tabindex="-1"])';

/** A small, dependency-free dialog with Esc, backdrop and focus-trap behaviour. */
export function Modal({ open, title, eyebrow, onClose, children, size = 'medium', labelledBy, dismissible = true, initialFocusSelector }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const focusFirst = () => {
      const initial = initialFocusSelector ? dialogRef.current?.querySelector<HTMLElement>(initialFocusSelector) : null;
      const first = dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE);
      (initial ?? first)?.focus();
    };
    const timer = window.setTimeout(focusFirst, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissible) {
        event.preventDefault();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusables = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const initial = initialFocusSelector ? dialogRef.current.querySelector<HTMLElement>(initialFocusSelector) : null;
      if (event.shiftKey && initial && document.activeElement === initial) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.body.classList.add('modal-open');
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown);
      document.body.classList.remove('modal-open');
      previousFocusRef.current?.focus?.();
    };
  }, [dismissible, initialFocusSelector, open]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={(event) => dismissible && event.target === event.currentTarget && onClose?.()}>
      <div
        aria-labelledby={labelledBy ?? 'modal-title'}
        aria-modal="true"
        className={`modal modal--${size}`}
        onMouseDown={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="dialog"
      >
        <div className="modal__heading">
          <div>
            {eyebrow ? <p className="modal__eyebrow">{eyebrow}</p> : null}
            <h2 id={labelledBy ?? 'modal-title'}>{title}</h2>
          </div>
          {dismissible ? (
            <button aria-label="關閉視窗" className="icon-button" onClick={onClose} type="button">
              <X size={20} strokeWidth={2.5} />
            </button>
          ) : null}
        </div>
        {children}
      </div>
    </div>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  /** Extra controls (e.g. correction options) shown above the actions. */
  children?: ReactNode;
  /** Confirm stays disabled until the caller says the input is complete. */
  confirmDisabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  busy = false,
  children,
  confirmDisabled = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Modal open={open} onClose={onCancel} size="small" title={title} eyebrow="再次確認">
      <div className="confirm-dialog">
        <p>{description}</p>
        {children}
        <div className="modal__actions">
          <button className="button button--ghost" disabled={busy} onClick={onCancel} type="button">
            先不要
          </button>
          <button className="button button--danger" disabled={busy || confirmDisabled} onClick={onConfirm} type="button">
            {busy ? '處理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
