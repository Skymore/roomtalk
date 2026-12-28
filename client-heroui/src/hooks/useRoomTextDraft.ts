import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Message } from '../utils/types';

const storageKey = (clientId: string, roomId: string) =>
  `roomtalk.textDraft.${encodeURIComponent(clientId)}.${encodeURIComponent(roomId)}`;

type TextDraft = { text: string; updatedAt: number; clientMessageId?: string };

const readDraft = (key: string): TextDraft | null => {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return value && typeof value.text === 'string' && typeof value.updatedAt === 'number' ? value : null;
  } catch {
    return null;
  }
};

const removeDraft = (key: string) => {
  try { localStorage.removeItem(key); } catch { /* best-effort persistence */ }
};

export const acknowledgeTextDraft = (clientId: string, roomId: string, confirmed: readonly Message[]) => {
  const key = storageKey(clientId, roomId);
  const pendingId = readDraft(key)?.clientMessageId;
  if (pendingId && confirmed.some(message =>
    message.clientId === clientId && message.roomId === roomId && message.clientMessageId === pendingId
  )) removeDraft(key);
};

// Text only: never persist editor HTML, attachment URLs or recording blobs.
export const useRoomTextDraft = (
  clientId: string,
  roomId: string,
  editorRef: RefObject<HTMLDivElement>,
  onRestore: (text: string) => void,
  unresolved?: ReadonlyMap<string, Message>,
) => {
  const key = storageKey(clientId, roomId);
  const observedDraft = useRef<TextDraft | null>(null);

  useLayoutEffect(() => {
    const stored = readDraft(key);
    const delivery = stored?.clientMessageId ? unresolved?.get(stored.clientMessageId) : undefined;
    // This message already has a pending or retry row. Keep its text on disk
    // for a full reload, but let the editor start a separate draft.
    observedDraft.current = delivery?.clientId === clientId && delivery.roomId === roomId ? null : stored;
    const text = observedDraft.current?.text || '';
    if (editorRef.current) editorRef.current.textContent = text;
    onRestore(text);
  }, [clientId, editorRef, key, onRestore, roomId, unresolved]);

  const saveDraft = useCallback((text: string) => {
    const previous = observedDraft.current;
    // Replacing restored text with the same words is still a new edit.
    if ((previous?.text || '') === text && !(unresolved && previous?.clientMessageId)) return;
    const stored = readDraft(key);
    if (!text) {
      observedDraft.current = null;
      if (stored && stored.updatedAt === previous?.updatedAt) removeDraft(key);
      return;
    }

    const updatedAt = Math.max(Date.now(), (stored?.updatedAt || 0) + 1);
    observedDraft.current = { text, updatedAt };
    try {
      localStorage.setItem(key, JSON.stringify(observedDraft.current));
    } catch {
      // A full or unavailable local store must not block the live editor.
    }
  }, [key, unresolved]);

  const beginDraftSend = useCallback((clientMessageId?: string) => {
    const text = editorRef.current?.innerText ?? editorRef.current?.textContent ?? '';
    if (text !== observedDraft.current?.text) saveDraft(text);
    // Another tab may already have replaced this editor's draft, even with
    // identical text. Only bind an ACK or a later retry to the version we saw.
    const sent = observedDraft.current;
    observedDraft.current = null;
    if (!sent || readDraft(key)?.updatedAt !== sent.updatedAt) return () => {};
    if (clientMessageId) {
      try { localStorage.setItem(key, JSON.stringify({ ...sent, clientMessageId })); } catch { /* best effort */ }
    }
    return () => {
      const stored = readDraft(key);
      if (stored?.updatedAt === sent.updatedAt && stored.clientMessageId === clientMessageId) removeDraft(key);
    };
  }, [editorRef, key, saveDraft]);

  return { saveDraft, beginDraftSend };
};
