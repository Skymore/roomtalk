import { useCallback, useEffect, useRef, useState, type HTMLAttributes } from 'react';
import type { MessageAnchor } from '../components/MessageActionMenu';

export function useMessagePress(disabled: boolean, onSwipeReply?: () => void) {
  const [anchor, setAnchor] = useState<MessageAnchor | null>(null);
  const gesture = useRef<{ x: number; y: number; swipe: boolean; timer: number } | null>(null);
  const suppressClick = useRef(false);
  const hadSelection = useRef(false);
  const close = useCallback(() => {
    suppressClick.current = false;
    setAnchor(null);
  }, []);
  const cancel = useCallback(() => {
    if (gesture.current) window.clearTimeout(gesture.current.timer);
    gesture.current = null;
  }, []);

  useEffect(() => {
    if (disabled) close();
    return cancel;
  }, [cancel, close, disabled]);

  const open = (element: HTMLElement, x?: number, y?: number) => {
    cancel();
    const rect = element.getBoundingClientRect();
    setAnchor({ element, x: x ?? rect.left + rect.width / 2, y: y ?? rect.top + rect.height / 2 });
  };

  const handlers: HTMLAttributes<HTMLDivElement> = {
    onTouchStart(event) {
      cancel();
      suppressClick.current = false;
      const target = event.target as Element;
      hadSelection.current = !!target.closest('.roomtalk-select-text') && !!window.getSelection()?.toString();
      const body = target.closest<HTMLElement>('[data-message-body]');
      if (hadSelection.current) return;
      if (disabled || !body || event.touches.length !== 1 || target.closest('input, textarea, [contenteditable=true]')) return;
      const { clientX: x, clientY: y } = event.touches[0];
      const swipe = x > 24 && !target.closest('button, a, pre, table, [role="button"]');
      const timer = window.setTimeout(() => {
        suppressClick.current = true;
        open(body, x, y);
      }, 450);
      gesture.current = { x, y, swipe, timer };
    },
    onTouchMove(event) {
      const start = gesture.current;
      if (!start) return;
      if (event.touches.length !== 1) return cancel();
      const dx = event.touches[0].clientX - start.x;
      const dy = event.touches[0].clientY - start.y;
      if (Math.abs(dy) >= 12) cancel();
      else if (Math.abs(dx) >= 10) window.clearTimeout(start.timer);
    },
    onTouchEnd(event) {
      const start = gesture.current;
      cancel();
      if (!start?.swipe || !onSwipeReply || event.touches.length) return;
      const point = event.changedTouches[0];
      if (point.clientX - start.x >= 55 && Math.abs(point.clientY - start.y) < 25 && !window.getSelection()?.toString()) {
        onSwipeReply();
      }
    },
    onTouchCancel: cancel,
    onClickCapture(event) {
      // iOS may synthesize a click on the image when the finger lifts.
      if (suppressClick.current && event.currentTarget.contains(event.target as Node)) {
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }
    },
    onMouseDownCapture(event) {
      // WebKit may select a word between the right mouse down and contextmenu.
      const selection = window.getSelection();
      hadSelection.current = Boolean(selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode));
    },
    onContextMenu(event) {
      if (disabled || !event.currentTarget.contains(event.target as Node)) return;
      if ((event.target as Element).closest('input, textarea, [contenteditable=true]') || hadSelection.current) return;
      event.preventDefault();
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) selection.removeAllRanges();
      const body = event.currentTarget.querySelector<HTMLElement>('[data-message-body]');
      if (body && !anchor) {
        suppressClick.current = !!gesture.current;
        open(body, event.clientX, event.clientY);
      }
    },
    onKeyDown(event) {
      if (disabled || event.target !== event.currentTarget) return;
      if (event.key === 'Enter' || event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        open(event.currentTarget.querySelector<HTMLElement>('[data-message-body]')!);
      }
    },
  };
  return { anchor, handlers, close };
}
