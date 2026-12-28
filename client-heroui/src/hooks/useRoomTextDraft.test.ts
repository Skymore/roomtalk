import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Message } from '../utils/types';
import { acknowledgeTextDraft, useRoomTextDraft } from './useRoomTextDraft';

const key = 'roomtalk.textDraft.owner.main';
const draft = { text: 'Read the image', updatedAt: 10, clientMessageId: 'first' };
const message: Message = {
  id: 'first', clientMessageId: 'first', clientId: 'owner', roomId: 'main',
  timestamp: '2026-12-28T10:00:00Z', messageType: 'text', content: draft.text,
  deliveryAction: 'personal', deliveryStatus: 'pending', codeAgentImageMessageIds: ['picture'],
};
const mount = (unresolved?: ReadonlyMap<string, Message>) => {
  const editor = { current: document.createElement('div') };
  const restore = vi.fn();
  const view = renderHook(({clientId, roomId}) => useRoomTextDraft(clientId, roomId, editor, restore, unresolved),
    {initialProps: {clientId: 'owner', roomId: 'main'}});
  return {...view, editor: editor.current, restore};
};

beforeEach(() => localStorage.setItem(key, JSON.stringify(draft)));
afterEach(() => { cleanup(); localStorage.clear(); });

it.each(['pending', 'failed'] as const)('leaves a %s delivery out of the composer but keeps its text for a page reload', deliveryStatus => {
  const view = mount(new Map([['first', {...message, deliveryStatus}]]));
  expect(view.editor.textContent).toBe('');
  expect(view.restore).toHaveBeenCalledWith('');
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(draft);
  view.unmount();
  expect(mount(new Map()).editor.textContent).toBe(draft.text);
});

it('matches the account, room and message ID even when the words are identical', () => {
  localStorage.setItem('roomtalk.textDraft.owner.side', JSON.stringify(draft));
  localStorage.setItem('roomtalk.textDraft.other.main', JSON.stringify(draft));
  const view = mount(new Map([['first', message]]));
  view.rerender({clientId: 'owner', roomId: 'side'});
  expect(view.editor.textContent).toBe(draft.text);
  view.rerender({clientId: 'other', roomId: 'main'});
  expect(view.editor.textContent).toBe(draft.text);
  localStorage.setItem(key, JSON.stringify({...draft, clientMessageId: 'second'}));
  view.rerender({clientId: 'owner', roomId: 'main'});
  expect(view.editor.textContent).toBe(draft.text);
  acknowledgeTextDraft('owner', 'main', [message]);
  expect(JSON.parse(localStorage.getItem(key)!).clientMessageId).toBe('second');
});

it.each(['return', 'reload'])('saves identical new input separately from the old acknowledgement after %s', mode => {
  const view = mount(mode === 'return' ? new Map([['first', message]]) : new Map());
  view.editor.textContent = draft.text;
  view.result.current.saveDraft(draft.text);
  acknowledgeTextDraft('owner', 'main', [message]);
  view.unmount();
  expect(mount(new Map()).editor.textContent).toBe(draft.text);
  const saved = JSON.parse(localStorage.getItem(key)!);
  expect(saved.updatedAt).toBeGreaterThan(draft.updatedAt);
  expect(saved.clientMessageId).toBeUndefined();
});

it.each(['personal', 'ordinary'])('does not bind a newer identical draft from another tab to an older %s editor', mode => {
  const view = mount(mode === 'personal' ? new Map() : undefined);
  expect(view.editor.textContent).toBe(draft.text);
  const newer = {text: draft.text, updatedAt: draft.updatedAt + 1};
  localStorage.setItem(key, JSON.stringify(newer));
  const finish = view.result.current.beginDraftSend('second');
  finish();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(newer);
});
