import { useLayoutEffect, useState } from 'react';
import type { MessageAnchor } from '../components/MessageActionMenu';

// Never put the range into window.getSelection(): iOS can present its own
// editing menu independently of the browser's contextmenu event.
function textPoint(root: HTMLElement, x: number, y: number) {
  const bounds = root.getBoundingClientRect();
  x = Math.max(bounds.left + 1, Math.min(bounds.right - 1, x));
  y = Math.max(bounds.top + 1, Math.min(bounds.bottom - 1, y));
  const caret = document.caretPositionFromPoint?.(x, y);
  const legacy = caret ? null : document.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? legacy?.startContainer;
  if (!(node instanceof Text) || !root.contains(node) || node.parentElement?.closest('button, [aria-hidden=true]')) return null;
  return { node, offset: caret?.offset ?? legacy!.startOffset };
}

function selectionAt({ element, touch, x, y }: MessageAnchor) {
  const root = touch && element.querySelector<HTMLElement>('[data-message-text]');
  if (!root) return null;
  const point = textPoint(root, x, y);
  if (!point) return null;
  const { node, offset } = point;
  const start = document.createRange();
  start.setStart(node, offset);
  start.collapse(true);
  const word = start.cloneRange();
  const words = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(node.data);
  let part = words.containing(Math.min(offset, node.length - 1));
  // A caret at the trailing edge of a word can land on its punctuation.
  // Snap only automatic selection. Dragging still uses the exact caret.
  if (part && /^[\p{P}\s]+$/u.test(part.segment)) {
    const before = words.containing(part.index - 1);
    const after = words.containing(part.index + part.segment.length);
    if (before?.isWordLike) part = before;
    else if (after?.isWordLike) part = after;
  }
  if (part?.segment.trim()) {
    word.setStart(node, part.index);
    word.setEnd(node, part.index + part.segment.length);
  } else {
    word.selectNodeContents(node);
  }
  const full = document.createRange();
  full.selectNodeContents(root);
  return { root, start, word, full };
}

// WebKit skips ::highlight on user-select:none text. Measure only the text
// fragments, so enclosing Markdown blocks don't paint over the same lines.
function textRects(root: HTMLElement, range: Range) {
  const bounds = root.getBoundingClientRect();
  const log = root.closest('[role=log]')?.getBoundingClientRect();
  const container = range.commonAncestorContainer;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const rects: DOMRect[] = [];
  const part = document.createRange();
  for (let node: Node | null = container instanceof Text ? container : walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node) || node.parentElement?.closest('button, [aria-hidden=true]')) continue;
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    for (const rect of part.getClientRects()) {
      if (rect.top < (log?.top ?? 0) || rect.bottom > (log?.bottom ?? window.innerHeight)) continue;
      const left = Math.max(bounds.left, rect.left);
      const right = Math.min(bounds.right, rect.right);
      if (right > left && rect.height) rects.push(new DOMRect(left, rect.top, right - left, rect.height));
    }
  }
  return rects;
}

function copyText(range: Range) {
  const fragment = range.cloneContents();
  fragment.querySelectorAll('button, [aria-hidden=true]').forEach(node => node.remove());
  fragment.querySelectorAll('p, li, br, tr, pre, h1, h2, h3, h4, h5, h6').forEach(node => node.after('\n'));
  return fragment.textContent.replace(/\n+$/, '');
}

export function useMessageSelection(anchor: MessageAnchor) {
  const [initial] = useState(() => selectionAt(anchor));
  const [range, setRange] = useState<Range>();
  const [dragging, setDragging] = useState(false);
  const [holding, setHolding] = useState(anchor.held);
  const [rects, setRects] = useState<DOMRect[]>([]);

  useLayoutEffect(() => {
    if (!holding) return;
    const { element, x, y } = anchor;
    const move = (event: TouchEvent) => {
      if (!initial || event.touches.length !== 1) return;
      if (event.cancelable) event.preventDefault();
      const { clientX, clientY } = event.touches[0];
      if (Math.hypot(clientX - x, clientY - y) < 7) return;
      const point = textPoint(initial.root, clientX, clientY);
      if (!point) return;
      const next = initial.start.cloneRange();
      if (next.comparePoint(point.node, point.offset) < 0) next.setStart(point.node, point.offset);
      else next.setEnd(point.node, point.offset);
      setRange(next.collapsed ? initial.word : next);
      setDragging(true);
    };
    const end = () => {
      setHolding(false);
      setDragging(false);
    };
    element.addEventListener('touchmove', move, { passive: false });
    // A canceled long press can finish outside the original bubble.
    document.addEventListener('touchend', end, true);
    document.addEventListener('touchcancel', end, true);
    return () => {
      element.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end, true);
      document.removeEventListener('touchcancel', end, true);
    };
  }, [anchor, holding, initial]);

  useLayoutEffect(() => {
    if (!initial || !range) return;
    const measure = () => setRects(textRects(initial.root, range));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [initial, range]);

  const partial = !!range && range !== initial?.full;
  const marks = rects.map(({ left, top, width, height }, index) => (
    <span key={index} aria-hidden data-selection-mark className="pointer-events-none fixed bg-emerald-500/25" style={{ left, top, width, height }} />
  ));
  const handles = initial && range && rects.length > 0 && [rects[0], rects[rects.length - 1]].map((rect, index) => {
    const start = index === 0;
    const left = start ? rect.left : rect.right;
    const top = start ? rect.top : rect.bottom;
    return (
      <span
        key={index}
        aria-hidden
        data-selection-handle={start ? 'start' : 'end'}
        className="fixed size-10 touch-none select-none"
        style={{ left: left - 20, top: top - 20 }}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const point = textPoint(initial.root, event.clientX, event.clientY + (start ? 1 : -1) * rect.height / 2);
          if (!point) return;
          const next = range.cloneRange();
          if (start) next.setStart(point.node, point.offset);
          else next.setEnd(point.node, point.offset);
          if (!next.collapsed && next.toString().trim()) setRange(next);
        }}
        onLostPointerCapture={() => setDragging(false)}
      >
        <span className="absolute left-[19px] w-0.5 bg-emerald-500" style={{ top: start ? 20 : 20 - rect.height, height: rect.height }} />
        <span className="absolute left-[15px] size-2.5 rounded-full bg-emerald-500" style={{ top: start ? 11 : 19 }} />
      </span>
    );
  });
  return {
    marks, handles, dragging, holding,
    center: rects.length ? (rects[0].left + rects[rects.length - 1].right) / 2 : undefined,
    top: !dragging && rects.length ? rects[0].top - 12 : undefined,
    bottom: !dragging && rects.length ? rects[rects.length - 1].bottom + 12 : undefined,
    selectedText: range ? () => copyText(range) : null,
    selectWord: initial && (() => setRange(initial.word)),
    selectAll: initial && partial ? () => setRange(initial.full) : null,
  };
}
