/*
MIT License

Copyright (c) 2026 OpenMuse contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Ported from OpenMuse AppsScreen memory section / MemoryRow (73a7149).
*/
import React from 'react';
import { X } from 'lucide-react';
import { Button, Spinner, Input, Textarea } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import {
  forgetPersonalAgentMemory, readPersonalAgentMemories, readPersonalAgentMemory,
  savePersonalAgentMemory, type PersonalAgentMemory as Memory,
} from '../utils/personalAgent';
import { getRoomById } from '../utils/socket';
import type { Room } from '../utils/types';

interface MemoryProps {
  clientId: string;
  rooms: Room[];
  memoryId?: string;
  onShowAll?: () => void;
  onRoomSelect: (room: Room) => void;
  showError: (message: string) => void;
  showSuccess: (message: string) => void;
}

const firstLine = (content: string) => content.trim().split('\n', 1)[0].slice(0, 200).trimEnd();
const ownsRoom = (room: Room, clientId: string) => room.personalAgentOwnerId === clientId && room.creatorId === clientId;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function MemoryText({entry}: {entry: Memory}) {
  return <>
    {entry.title !== firstLine(entry.content) && <h4 className="text-sm font-medium">{entry.title}</h4>}
    <p className="whitespace-pre-wrap text-sm leading-6">{entry.content}</p>
  </>;
}

function Correction({entry, busy, changed, onSave, onCancel}: {
  entry: Memory; busy: boolean; changed: boolean; onSave: (text:string) => void; onCancel: () => void;
}) {
  const {t} = useTranslation();
  const [text, setText] = React.useState(entry.content);
  return <>
    <Textarea variant="bordered" labelPlacement="outside" label={t('personalAgentMemory')}
      value={text} onValueChange={setText} isReadOnly={busy || changed} maxLength={8000}/>
    <div className="flex flex-wrap gap-2">
      {!changed && <Button size="sm" variant="light" isLoading={busy} isDisabled={!text.trim()}
        onPress={() => onSave(text.trim())}>{t('personalMemorySaveCorrection')}</Button>}
      <Button size="sm" variant="light" isDisabled={busy} onPress={onCancel}>{t('cancel')}</Button>
    </div>
  </>;
}

export const PersonalAgentMemory = (props: MemoryProps) =>
  <MemoryLibrary key={JSON.stringify([props.clientId, props.memoryId])} {...props}/>;

function MemoryLibrary({clientId, rooms, memoryId, onShowAll, onRoomSelect, showError, showSuccess}: MemoryProps) {
  const {t,i18n} = useTranslation();
  const [query, setQuery] = React.useState('');
  const [entries, setEntries] = React.useState<Memory[]>([]);
  const [nextOffset, setNextOffset] = React.useState<number>();
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState('');
  const [text, setText] = React.useState('');
  const [editingId, setEditingId] = React.useState<string>();
  const [conflict, setConflict] = React.useState<{id:string; latest:Memory | null}>();
  const [error, setError] = React.useState<{id:string; message:string}>();
  const [busy, setBusy] = React.useState(false);
  const [opening, setOpening] = React.useState<string>();
  const [unavailable, setUnavailable] = React.useState<string[]>([]);
  const generation = React.useRef(0);
  const current = React.useCallback((version: number) =>
    version === generation.current && localStorage.getItem('clientId') === clientId, [clientId]);
  const search = query.trim();
  const dates = React.useMemo(() => new Intl.DateTimeFormat(i18n.language, {dateStyle:'medium', timeStyle:'short'}), [i18n.language]);
  const sources = React.useMemo(() => new Map(rooms.filter(room => ownsRoom(room, clientId)).map(room => [room.id, room])), [rooms,clientId]);

  const load = React.useCallback(async (offset = 0) => {
    const version = ++generation.current;
    setLoading(true);
    setLoadError('');
    if (!offset) setNextOffset(undefined);
    try {
      if (memoryId) {
        const found = await readPersonalAgentMemory(clientId, memoryId);
        if (current(version)) setEntries(found ? [found] : []);
      } else {
        const {memories, total} = await readPersonalAgentMemories(clientId, search, offset);
        if (!current(version)) return;
        setEntries(previous => offset
          ? [...new Map([...previous, ...memories].map(item => [item.id, item])).values()]
          : memories);
        // A new item between reads can move a row onto both pages.
        const end = offset + memories.length;
        setNextOffset(memories.length && end < total ? end : undefined);
      }
    } catch (failure) {
      if (current(version)) setLoadError(message(failure));
    } finally {
      if (current(version)) setLoading(false);
    }
  }, [clientId, current, memoryId, search]);

  React.useEffect(() => {
    setEntries([]);
    setNextOffset(undefined);
    setError(undefined);
    setOpening(undefined);
    setLoading(true);
    setLoadError('');
    const timer = search ? window.setTimeout(() => void load(), 200) : undefined;
    if (!search) void load();
    return () => {
      window.clearTimeout(timer);
      generation.current += 1;
    };
  }, [load, search]);

  const openSource = async (roomId: string) => {
    const version = generation.current;
    if (opening || !current(version)) return;
    setOpening(roomId);
    try {
      const room = await getRoomById(roomId);
      if (!current(version)) return;
      if (room?.id === roomId && ownsRoom(room,clientId)) onRoomSelect(room);
      else setUnavailable(previous => [...previous,roomId]);
    } catch (failure) {
      if (current(version)) showError(message(failure));
    } finally {
      if (current(version)) setOpening(undefined);
    }
  };

  const replace = (id: string, updated: Memory | null) => {
    if (updated) setEntries(previous => previous.map(item => item.id === id ? updated : item));
    else {
      setEntries(previous => previous.filter(item => item.id !== id));
      setNextOffset(value => value === undefined ? undefined : Math.max(0, value - 1));
    }
  };

  const cancel = () => {
    if (conflict) replace(conflict.id, conflict.latest);
    setConflict(undefined);
    setEditingId(undefined);
    setError(undefined);
  };

  const mutate = async (entry: Memory, content?: string) => {
    if (busy || conflict) return;
    const version = generation.current;
    setBusy(true);
    setError(undefined);
    try {
      if (content === undefined) {
        await forgetPersonalAgentMemory(clientId,entry);
        if (!current(version)) return;
        replace(entry.id,null);
        showSuccess(t('personalMemoryForgotten'));
      } else {
        // Older records do not distinguish generated titles from handwritten ones.
        const title = entry.title === firstLine(entry.content) ? firstLine(content) : entry.title;
        const {memory} = await savePersonalAgentMemory(clientId,{kind:entry.kind,title,content},entry);
        if (!current(version)) return;
        replace(entry.id,memory);
        showSuccess(t('personalMemorySaved'));
        if (search) void load();
      }
      setEditingId(undefined);
    } catch (failure) {
      if (!current(version)) return;
      if (failure instanceof Error && 'status' in failure && failure.status === 409) {
        try {
          const latest = await readPersonalAgentMemory(clientId,entry.id);
          if (!current(version)) return;
          // A duplicate title also returns 409 but leaves this revision unchanged.
          if (latest?.updatedAt !== entry.updatedAt) {
            setConflict({id:entry.id,latest});
            return;
          }
        } catch (readFailure) {
          if (current(version)) setError({id:entry.id,message:message(readFailure)});
          return;
        }
      }
      setError({id:entry.id,message:message(failure)});
    } finally {
      setBusy(false);
    }
  };

  const remember = async () => {
    const content = text.trim();
    if (busy || !content) return;
    const version = generation.current;
    setBusy(true);
    try {
      const {memory} = await savePersonalAgentMemory(clientId,{kind:'fact',title:firstLine(content),content});
      if (!current(version)) return;
      setEntries(previous => [memory,...previous]);
      setNextOffset(value => value === undefined ? undefined : value + 1);
      setText('');
      setQuery('');
      showSuccess(t('personalMemorySaved'));
    } catch (failure) {
      if (current(version)) showError(message(failure));
    } finally {
      setBusy(false);
    }
  };

  const editing = Boolean(busy || editingId || conflict);
  const locked = editing || Boolean(opening);
  return <section className="space-y-4 rounded-2xl border border-divider bg-content1 p-5 [overflow-wrap:anywhere] sm:p-6" data-testid="personal-memory-library">
    <h3 className="text-base font-semibold">{t('personalAgentMemory')}</h3>
    {memoryId ? <Button size="sm" variant="flat" isDisabled={editing} onPress={onShowAll}>{t('personalMemoryShowAll')}</Button> : <>
      <p className="text-sm text-default-500">{t('personalMemoryLibraryDescription')}</p>
      <Input variant="bordered" labelPlacement="outside" label={t('personalMemorySearch')}
        value={query} maxLength={500} isDisabled={editing} onValueChange={setQuery}
        endContent={query && <button type="button" className="px-2" aria-label={t('personalMemoryClearSearch')}
          disabled={editing} onClick={() => setQuery('')}><X size={16} aria-hidden="true"/></button>}/>
    </>}
    {!loading && !loadError && !entries.length && <p className="text-sm text-default-500">
      {t(memoryId ? 'personalPendingUnavailable' : search ? 'personalMemoryNoResults' : 'personalMemoryEmpty')}
    </p>}
    {entries.map(entry => {
      const correcting = editingId === entry.id;
      const changed = conflict?.id === entry.id;
      const provenance = entry.provenance?.length ? entry.provenance : [
        {label:entry.source,roomId:entry.sourceRoomId,recordedAt:entry.createdAt},
      ];
      return <article key={entry.id} className="space-y-2 border-b border-divider pb-4" data-testid="personal-memory-entry">
        {changed && <>
          <p role="alert" className="text-sm text-danger">{t(conflict.latest ? 'personalEditConflict' : 'personalPendingUnavailable')}</p>
          {conflict.latest && <div className="space-y-1 rounded-xl bg-content2 p-3">
            <p className="text-xs text-default-500">{t('personalLatestVersion')}</p>
            <MemoryText entry={conflict.latest}/>
          </div>}
          {correcting && <p className="text-xs text-default-500">{t('personalTaskLocalDraft')}</p>}
        </>}
        {correcting ? <Correction entry={entry} busy={busy} changed={changed} onSave={content => void mutate(entry,content)} onCancel={cancel}/>
          : !changed && <MemoryText entry={entry}/>}
        {!changed && <ul className="space-y-1 text-xs text-default-500">
          {provenance.map(({roomId,label,recordedAt},index) => {
            const room = roomId && !unavailable.includes(roomId) ? sources.get(roomId) : undefined;
            return <li key={index} className="flex flex-wrap items-center gap-x-2">
              <span>{roomId ? room?.name || t('personalMemorySourceUnavailable')
                : ['Added by you','Edited by you','User added in Apps'].includes(label) ? t('personalMemoryFromYou') : label}</span>
              {room?.personalAgentArchivedAt && <span>{t('personalAgentArchivedChats')}</span>}
              <time dateTime={recordedAt}>{dates.format(new Date(recordedAt))}</time>
              {room && <Button size="sm" variant="light" className="px-1" isDisabled={locked || loading}
                isLoading={opening === room.id} onPress={() => void openSource(room.id)}>{t('personalMemoryOpenSource')}</Button>}
            </li>;
          })}
        </ul>}
        {!correcting && <div className="flex flex-wrap gap-2">
          {changed ? <Button size="sm" variant="light" isDisabled={busy} onPress={cancel}>{t('cancel')}</Button> : <>
            <Button size="sm" variant="light" isDisabled={locked || loading}
              onPress={() => {setError(undefined);setEditingId(entry.id);}}>{t('edit')}</Button>
            <Button size="sm" variant="light" color="danger" isDisabled={locked || loading} onPress={() => void mutate(entry)}>{t('personalMemoryForget')}</Button>
          </>}
        </div>}
        {error?.id === entry.id && <p role="alert" className="text-sm text-danger">{error.message}</p>}
      </article>;
    })}
    {loading && <Spinner size="sm" label={t('personalAgentLoading')}/>}
    {loadError ? <div>
      <p role="alert" className="text-sm text-danger">{loadError}</p>
      <Button size="sm" variant="light" isDisabled={locked} onPress={() => void load(nextOffset)}>{t('retry')}</Button>
    </div> : nextOffset !== undefined && <Button variant="light" isDisabled={locked || loading} onPress={() => void load(nextOffset)}>{t('loadMore')}</Button>}
    {!memoryId && <>
      <Input variant="bordered" labelPlacement="outside" label={t('personalMemoryRememberAboutMe')} value={text}
        onValueChange={setText} isDisabled={busy} placeholder={t('personalMemoryExample')} maxLength={8000}/>
      <Button className="h-[42px] rounded-[24px] bg-content2 px-[17px] text-foreground"
        isDisabled={locked || loading || !text.trim()} onPress={() => void remember()}>{t('personalMemoryRemember')}</Button>
    </>}
  </section>;
}
