import { useCallback, useEffect, useRef, useState } from 'react';
import { sortMessages } from '../utils/messageState';
import { getRoomCalendar, type MessageContext } from '../utils/socket';
import type { RoomEvent } from '../utils/types';
import { reduceRoomEvents } from './useRoomMessageEvents';

type Direction = 'before' | 'after';

function mergeById<T extends { id: string }>(current: T[], incoming: T[]) {
  const items = new Map(incoming.map(item => [item.id, item]));
  current.forEach(item => items.set(item.id, item));
  return Array.from(items.values());
}

// A date jump may be thousands of messages behind the live window. Keep its
// pagination independent of the socket cursor and the cached latest messages.
export function useMessageHistory(roomId: string) {
  const [page, setPage] = useState<MessageContext>();
  const [loading, setLoading] = useState<Direction>();
  const [failed, setFailed] = useState<Direction>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const open = useCallback((next?: MessageContext) => {
    pending.current?.abort();
    pending.current = null;
    setLoading(undefined);
    setFailed(undefined);
    setPage(next);
  }, []);

  const load = useCallback(async (direction: Direction, retry = false) => {
    if (!page || pending.current || (failed === direction && !retry) || !page.messages.length) return;
    if (direction === 'before' ? !page.hasMore : !page.hasNewer) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(direction);
    setFailed(undefined);
    try {
      const next = await getRoomCalendar(roomId, controller.signal, direction === 'before'
        ? { before: page.messages[0].id }
        : { after: Math.max(...page.messages.map(message => message.position!)) });
      if (controller.signal.aborted) return;
      setPage(current => current && ({
        messages: sortMessages(mergeById(current.messages, next.messages)),
        turns: mergeById(current.turns ?? [], next.turns ?? []),
        hasMore: direction === 'before' ? next.hasMore : current.hasMore,
        hasNewer: direction === 'after' ? next.hasNewer : current.hasNewer,
      }));
    } catch {
      if (!controller.signal.aborted) setFailed(direction);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(undefined);
      }
    }
  }, [failed, page, roomId]);

  const onEvents = useCallback((events: RoomEvent[]) => {
    setPage(current => {
      if (!current) return current;
      const changes = reduceRoomEvents(events, current.messages, current.turns ?? []);
      if (changes.roomDeleted) return undefined;
      const ids = new Set(current.messages.map(m => m.id));
      const last = Math.max(...current.messages.map(m => m.position!));
      const messages = changes.messages.filter(m => ids.has(m.id) || (!current.hasNewer && m.position! > last));
      const turnIds = new Set(messages.map(m => m.turnId));
      return { ...current, messages, turns: changes.turns.filter(turn => turnIds.has(turn.id)) };
    });
  }, []);

  return { page, open, load, loading, failed, onEvents };
}
