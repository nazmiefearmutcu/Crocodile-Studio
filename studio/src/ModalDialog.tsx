import { useEffect, useRef, type ReactNode } from 'react';

type ModalDialogProps = {
  className?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  onClose: () => void;
  children: ReactNode;
};

/** Accessible <dialog> wrapper safe under React StrictMode with focus restore and backdrop-drag guard. */
export function ModalDialog({
  className = 'dialog',
  ariaLabel,
  ariaLabelledBy,
  onClose,
  children,
}: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pointerDownOnBackdrop = useRef(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!el.open && typeof el.showModal === 'function') {
      try {
        el.showModal();
      } catch {
        // Ignore if already open or detached in non-DOM environments
      }
    }
    return () => {
      if (el.open && typeof el.close === 'function') {
        el.close();
      }
      const prev = previousFocus.current;
      previousFocus.current = null;
      if (prev && prev.isConnected) {
        try {
          prev.focus();
        } catch {
          // Ignore focus failures on detached elements
        }
      }
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onCancel={event => {
        event.preventDefault();
        onCloseRef.current();
      }}
      onPointerDown={event => {
        pointerDownOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={event => {
        if (!pointerDownOnBackdrop.current || event.target !== event.currentTarget) return;
        pointerDownOnBackdrop.current = false;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left
          || event.clientX > rect.right
          || event.clientY < rect.top
          || event.clientY > rect.bottom
        ) {
          onCloseRef.current();
        }
      }}
    >
      {children}
    </dialog>
  );
}
