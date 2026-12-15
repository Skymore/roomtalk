import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useMessageSelection } from '../hooks/useMessageSelection';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';

export interface MessageAction {
  label: string;
  icon: LucideIcon;
  run: (selectedText?: string) => void;
  kind?: 'copy' | 'selectText';
  danger?: boolean;
  active?: boolean;
  disabled?: boolean;
}

export interface MessageAnchor {
  element: HTMLElement;
  touch: boolean;
  held: boolean;
  x: number;
  y: number;
}

interface MenuProps {
  anchor: MessageAnchor;
  actions: MessageAction[];
  label: string;
  details: string;
  onClose: () => void;
}

export function MessageActionMenu({ anchor, actions, label, details, onClose }: MenuProps) {
  const { t } = useTranslation();
  const selection = useMessageSelection(anchor);
  if (anchor.touch && !selection.toggle) actions = actions.filter(action => action.kind !== 'selectText');
  const { top: selectionTop, bottom: selectionBottom } = selection;
  const panel = useRef<HTMLDivElement>(null);
  const columns = Math.min(5, actions.length > 5 ? Math.ceil(actions.length / 2) : actions.length);

  useLayoutEffect(() => {
    const menu = panel.current!;
    const viewport = window.visualViewport;
    const position = () => {
      const x = viewport?.offsetLeft ?? 0;
      const y = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const rect = anchor.element.getBoundingClientRect();
      const top = selectionTop ?? Math.max(rect.top, anchor.y - 48);
      const bottom = selectionBottom ?? Math.min(rect.bottom, anchor.y + 48);
      const above = top - y > menu.offsetHeight + 20 || top - y > y + height - bottom;
      const left = Math.max(x + 10, Math.min(anchor.x - menu.offsetWidth / 2, x + width - menu.offsetWidth - 10));
      const desiredTop = above ? top - menu.offsetHeight - 10 : bottom + 10;
      menu.style.left = left + 'px';
      menu.style.top = Math.max(y + 10, Math.min(desiredTop, y + height - menu.offsetHeight - 10)) + 'px';
      menu.style.setProperty('--tip-x', Math.max(18, Math.min(menu.offsetWidth - 18, anchor.x - left)) + 'px');
      menu.dataset.side = above ? 'above' : 'below';
    };
    position();
    if (!menu.contains(document.activeElement)) {
      menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    }

    const dismiss = (event: Event) => {
      if (!(event.target instanceof Node && menu.contains(event.target))) onClose();
    };
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', position);
    viewport?.addEventListener('resize', position);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('resize', position);
    };
  }, [anchor, onClose, actions.length, details, selectionTop, selectionBottom]);

  return createPortal(
    <div
      data-message-menu
      className="fixed inset-0 z-[10000] select-none"
      style={{ pointerEvents: selection.dragging || selection.holding ? 'none' : undefined }}
      onClick={onClose}
      onContextMenu={event => { event.preventDefault(); onClose(); }}
    >
      {selection.marks}
      {selection.handles}
      <div
        ref={panel}
        role="menu"
        aria-label={label}
        className="group/menu fixed max-w-[calc(100vw-20px)] select-none rounded-xl bg-[#373737] text-white shadow-xl"
        style={{ width: columns * 73 + 12, visibility: selection.dragging ? 'hidden' : undefined }}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Escape' || event.key === 'Tab') {
            event.preventDefault();
            onClose();
            anchor.element.closest<HTMLElement>('[data-message-id]')?.focus({ preventScroll: true });
            return;
          }
          const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
          const offset = offsets[event.key];
          if (!offset) return;
          event.preventDefault();
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
          const next = items.indexOf(event.target as HTMLButtonElement) + offset;
          items[((next % items.length) + items.length) % items.length]?.focus();
        }}
      >
        <span className="absolute size-3 -translate-x-1/2 rotate-45 bg-inherit group-data-[side=above]/menu:-bottom-1.5 group-data-[side=below]/menu:-top-1.5" style={{ left: 'var(--tip-x)' }} />
        <div className="relative max-h-[65dvh] overflow-y-auto overscroll-contain p-1.5">
          <div className="flex flex-wrap">
            {actions.map(({ icon: Icon, label, kind, run, danger, active, disabled }, index) => (
              <button
                key={label}
                style={{ flex: `1 0 ${100 / columns}%`, minWidth: 0 }}
                role="menuitem"
                type="button"
                disabled={disabled}
                className={`flex min-h-[58px] flex-col items-center justify-center gap-1 px-1 py-2 text-[13px] leading-4 [overflow-wrap:anywhere] hover:bg-white/10 focus-visible:bg-white/15 focus-visible:outline-none active:bg-white/20 disabled:opacity-40 ${index >= columns ? 'border-t border-white/10' : ''} ${danger ? 'text-[#ffaaa4]' : active ? 'text-[#ffc49e]' : ''}`}
                onClick={() => {
                  if (kind === 'selectText' && selection.toggle) return selection.toggle();
                  onClose();
                  run(kind === 'copy' ? selection.copy() : undefined);
                }}
              >
                <Icon size={19} aria-hidden />
                {kind === 'selectText' && selection.partial ? t('selectAll') : label}
              </button>
            ))}
          </div>
          {details && <div className="border-t border-white/10 px-2 pt-1.5 text-center text-xs text-white/75">{details}</div>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
