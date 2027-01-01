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
import { ChevronRight, Search, X } from 'lucide-react';
import { Button, Spinner, Input, Textarea } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import {
  forgetPersonalAgentMemory, readPersonalAgentMemories, readPersonalAgentMemory,
  savePersonalAgentMemory, type PersonalAgentMemory as Memory,
} from '../utils/personalAgent';
import { getRoomById } from '../utils/socket';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';
import { visibleFieldLabel } from '../utils/accessibility';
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

// The API counts UTF-16 units. Drop a high surrogate split at the title boundary.
const firstLine = (content: string) => content.trim().split('\n', 1)[0].slice(0, 200).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
const ownsRoom = (room: Room, clientId: string) => room.personalAgentOwnerId === clientId && room.creatorId === clientId;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const duplicateTitle = (error: unknown) => error instanceof Error && 'status' in error && error.status === 409 &&
  'code' in error && error.code === 'personal_memory_duplicate';

function useSaveErrorFocus(invalid: boolean, field: React.RefObject<HTMLInputElement | HTMLTextAreaElement>,
  notice?: React.RefObject<HTMLElement>) {
  const submit = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    // Disabling the submit button can drop focus to the document while saving.
    if (invalid && (document.activeElement === document.body || document.activeElement === submit.current || document.activeElement === field.current)) {
      field.current?.focus();
      // The new-memory notice extends the list below the previously visible input.
      notice?.current?.scrollIntoView?.({block:'nearest'});
    }
  }, [field,invalid,notice]);
  return submit;
}

interface MemoryWindow { entries: Memory[]; total: number }
const emptyWindow: MemoryWindow = {entries:[], total:0};
type ReadMode = 'initial' | 'refresh' | 'more';

async function readWindow(clientId: string, search: string, memoryId: string | undefined, previous: MemoryWindow,
  more: boolean, active: () => boolean) {
  if (memoryId) {
    const found = await readPersonalAgentMemory(clientId, memoryId);
    return found ? {entries:[found], total:1} : emptyWindow;
  }
  const target = previous.entries.length + (more ? 50 : 0);
  let entries = more ? [...previous.entries] : [];
  const seen = new Set(entries.map(item=>item.id));
  let total = previous.total;
  let restarted = false;
  do {
    const page = await readPersonalAgentMemories(clientId, search, entries.length);
    if (!active()) return;
    // Offsets refer to the current ordering. Re-read the prefix if the
    // boundary shifted instead of silently accepting a gap or a duplicate.
    if ((!page.memories.length && page.total) ||
      (entries.length && (page.total !== total || page.memories.some(row => seen.has(row.id))))) {
      if (restarted) return;
      restarted = true;
      entries = [];
      seen.clear();
      continue;
    }
    entries.push(...page.memories);
    page.memories.forEach(row => seen.add(row.id));
    total = page.total;
    if (!page.memories.length || entries.length >= total || entries.length >= target) return {entries,total};
  } while (active());
}

function MemoryText({entry}: {entry: Memory}) {
  return <>
    {entry.title !== firstLine(entry.content) && <h4 className="text-sm font-medium">{entry.title}</h4>}
    <p className="whitespace-pre-wrap text-sm leading-6">{entry.content}</p>
  </>;
}

type CorrectionDraft = Pick<Memory,'title'|'content'>;
function Correction({entry, busy, changed, focusTitle, duplicate, clearDuplicate, onSave, onCancel}: {
  entry: Memory; busy: boolean; changed: boolean; focusTitle: boolean;
  duplicate: boolean; clearDuplicate: () => void;
  onSave: (draft: CorrectionDraft) => void; onCancel: () => void;
}) {
  const {t} = useTranslation();
  const [text, setText] = React.useState(entry.content);
  // Old records carry no title origin. Only treat a matching first line as automatic.
  const [title, setTitle] = React.useState(entry.title === firstLine(entry.content) ? '' : entry.title);
  const titleInput = React.useRef<HTMLInputElement>(null);
  const contentInput = React.useRef<HTMLTextAreaElement>(null);
  const titleLabelId = React.useId();
  const contentId = React.useId();
  const manual = !!title.trim();
  const saveButton = useSaveErrorFocus(duplicate && !busy, manual ? titleInput : contentInput);
  return <>
    <Input ref={titleInput} variant="bordered" labelPlacement="outside" autoFocus={focusTitle}
      {...visibleFieldLabel(titleLabelId,t('personalMemoryTitle'))} description={!duplicate && t('personalMemoryTitleHint')}
      isInvalid={duplicate && manual} errorMessage={duplicate && manual && <span role="alert">{t('personalMemoryDuplicateTitle')}</span>}
      value={title} onValueChange={value=>{setTitle(value);clearDuplicate();}} placeholder={firstLine(text)} isReadOnly={busy || changed} maxLength={200}/>
    <div className="space-y-1">
      <label htmlFor={contentId} className="block text-sm">{t('personalAgentMemory')}</label>
      <Textarea ref={contentInput} id={contentId} variant="bordered" aria-label={t('personalAgentMemory')}
        isInvalid={duplicate && !manual} errorMessage={duplicate && !manual && <span role="alert">{t('personalMemoryDuplicateFirstLine')}</span>}
        value={text} onValueChange={value=>{setText(value);if(!manual)clearDuplicate();}} isReadOnly={busy || changed} maxLength={8000}/>
    </div>
    <div className="flex flex-wrap gap-2">
      {!changed && <Button ref={saveButton} size="sm" variant="light" isLoading={busy} isDisabled={!text.trim()}
        onPress={() => onSave({title: title.trim() || firstLine(text), content:text.trim()})}>{t('personalMemorySaveCorrection')}</Button>}
      <Button size="sm" variant="light" isDisabled={busy} onPress={onCancel}>{t('cancel')}</Button>
    </div>
  </>;
}

export const PersonalAgentMemory = (props: MemoryProps) =>
  <MemoryLibrary key={JSON.stringify([props.clientId, props.memoryId])} {...props}/>;

function MemoryLibrary({clientId, rooms, memoryId, onShowAll, onRoomSelect, showError, showSuccess}: MemoryProps) {
  const {t,i18n} = useTranslation();
  // Once used, keep search mounted through empty results and clearing the query.
  const [query, setQuery] = React.useState<string>();
  const [{entries,total}, setWindow] = React.useState(emptyWindow);
  const sync = React.useRef({page:emptyWindow, paused:false, reading:0, pending:undefined as ReadMode | undefined}).current;
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<{message?:string; denied?:boolean; mode:ReadMode}>();
  const [text, setText] = React.useState('');
  const [notice, setNotice] = React.useState<'newDuplicate'|'editDuplicate'|'saved'|{message:string}>();
  const newInput = React.useRef<HTMLTextAreaElement>(null);
  const newLabelId = React.useId();
  const noticeId = React.useId();
  const [editingId, setEditingId] = React.useState<string>();
  const [keyboardTarget, setKeyboardTarget] = React.useState<string>();
  const editButton = React.useRef<HTMLButtonElement>(null);
  const searchInput = React.useRef<HTMLInputElement>(null);
  const showAllButton = React.useRef<HTMLButtonElement>(null);
  const [conflict, setConflict] = React.useState<{id:string; latest:Memory | null}>();
  const [error, setError] = React.useState<{id:string; message:string}>();
  const [busy, setBusy] = React.useState(false);
  const newNotice = React.useRef<HTMLParagraphElement>(null);
  const addError = notice === 'newDuplicate' ? t('personalMemoryDuplicateStart') :
    typeof notice === 'object' ? notice.message : undefined;
  const rememberButton = useSaveErrorFocus(!!addError && !busy, newInput, newNotice);
  const [opening, setOpening] = React.useState<string>();
  const [unavailable, setUnavailable] = React.useState<string[]>([]);
  const generation = React.useRef(0);
  const current = React.useCallback((version: number) =>
    version === generation.current && localStorage.getItem('clientId') === clientId, [clientId]);
  const search = query?.trim() ?? '';
  const changeQuery = (value: string) => {
    setQuery(value);
    if (notice === 'saved') setNotice(undefined);
  };
  const dates = React.useMemo(() => new Intl.DateTimeFormat(i18n.language, {dateStyle:'medium', timeStyle:'short'}), [i18n.language]);
  const sourceId = React.useId();
  // A missing room may be newer than the home snapshot. Only null means unavailable.
  const sources = React.useMemo(() => new Map(rooms.map(room => [room.id, ownsRoom(room,clientId) ? room : null])), [rooms,clientId]);

  const publish = React.useCallback((page: MemoryWindow) => {
    sync.page = page;
    setWindow(page);
  }, [sync]);

  const denied = React.useCallback((failure: unknown) => {
    if (![401,403,404].includes((failure as {status?:number})?.status ?? 0)) return false;
    generation.current++;
    sync.pending = undefined;
    publish(emptyWindow);
    setText('');
    setNotice(undefined);
    setEditingId(undefined);
    setConflict(undefined);
    setOpening(undefined);
    setError(undefined);
    setLoadError({denied:true,mode:'initial'});
    return true;
  }, [publish,sync]);

  const load = React.useCallback(async (mode:ReadMode = 'initial'):Promise<void> => {
    if (document.hidden) return;
    if (mode !== 'refresh') setLoading(true);
    if (sync.paused || sync.reading) {
      // A user requesting another page should not lose it to a refresh hint.
      if (sync.pending !== 'more') sync.pending = mode;
      return;
    }
    const version = ++generation.current;
    sync.pending = undefined;
    sync.reading = version;
    const active = () => current(version) && !document.hidden;
    try {
      const page = await readWindow(clientId,search,memoryId,sync.page,mode==='more',active);
      if (!active()) return;
      if (sync.paused) sync.pending = 'refresh';
      else if (!page) setLoadError({mode});
      else {publish(page);setLoadError(undefined);}
    } catch (failure) {
      if (current(version) && !denied(failure)) setLoadError({message:message(failure),mode});
    } finally {
      if (sync.reading === version) {
        sync.reading = 0;
        setLoading(false);
        if (sync.pending && !sync.paused) void load(sync.pending);
      }
    }
  }, [clientId,current,denied,memoryId,publish,search,sync]);

  React.useEffect(() => {
    publish(emptyWindow);
    setError(undefined);
    setOpening(undefined);
    setLoading(true);
    setLoadError(undefined);
    const timer = search ? window.setTimeout(() => void load(), 200) : undefined;
    if (!search) void load();
    const unsubscribe = subscribePersonalAgentUpdates(clientId, () => {
      window.clearTimeout(timer);
      return load('refresh');
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      sync.reading = 0;
      sync.pending = undefined;
      generation.current += 1;
    };
  }, [clientId,load,publish,search,sync]);

  const editing = Boolean(busy || editingId || conflict);
  const locked = editing || Boolean(opening);
  React.useLayoutEffect(() => {
    sync.paused = locked;
    if (!locked && sync.pending && !sync.reading) void load(sync.pending);
  }, [load,locked,sync]);

  React.useLayoutEffect(() => {
    if (!keyboardTarget || locked || loading || (search && sync.reading)) return;
    // A correction may stop matching the current filter, or the other device may have removed it.
    if (document.activeElement === document.body) {
      (editButton.current ?? searchInput.current ?? showAllButton.current ?? newInput.current)?.focus();
    }
    setKeyboardTarget(undefined);
  }, [entries, keyboardTarget, loadError, loading, locked, search, sync]);

  const startWrite = () => {
    // A socket read started before this write cannot replace its response.
    if (sync.reading) sync.pending = 'refresh';
    setNotice(undefined);
    setBusy(true);
    return ++generation.current;
  };

  const openSource = async (roomId: string) => {
    const version = generation.current;
    if (opening || !current(version)) return;
    setOpening(roomId);
    try {
      const room = await getRoomById(roomId);
      if (!current(version)) return;
      if (room?.id === roomId && ownsRoom(room,clientId)) onRoomSelect(room);
      else setUnavailable(previous => [...previous,roomId]);
    } catch {
      if (current(version)) showError(t('errorLoading'));
    } finally {
      if (current(version)) setOpening(undefined);
    }
  };

  const replace = (id: string, updated: Memory | null) => {
    const others = entries.filter(item => item.id !== id);
    publish(updated ? {entries:[updated,...others],total} : {entries:others,total:total-1});
    if (search) sync.pending = 'refresh';
  };

  const cancel = () => {
    if (conflict) replace(conflict.id, conflict.latest);
    setNotice(undefined);
    setConflict(undefined);
    setEditingId(undefined);
    setError(undefined);
  };

  const mutate = async (entry: Memory, draft?: CorrectionDraft) => {
    if (busy || conflict) return;
    const version = startWrite();
    setError(undefined);
    try {
      if (draft === undefined) {
        await forgetPersonalAgentMemory(clientId,entry);
        if (!current(version)) return;
        replace(entry.id,null);
        showSuccess(t('personalMemoryForgotten'));
      } else {
        const {memory} = await savePersonalAgentMemory(clientId,{kind:entry.kind,...draft},entry);
        if (!current(version)) return;
        replace(entry.id,memory);
        showSuccess(t('personalMemorySaved'));
      }
      setEditingId(undefined);
    } catch (failure) {
      if (!current(version) || denied(failure)) return;
      if (draft && duplicateTitle(failure)) {
        setNotice('editDuplicate');
        return;
      }
      if (failure instanceof Error && 'status' in failure && failure.status === 409) {
        try {
          const latest = await readPersonalAgentMemory(clientId,entry.id);
          if (!current(version)) return;
          if (latest?.updatedAt !== entry.updatedAt) {
            setConflict({id:entry.id,latest});
            return;
          }
        } catch (readFailure) {
          if (current(version) && !denied(readFailure)) setError({id:entry.id,message:message(readFailure)});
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
    const version = startWrite();
    try {
      const {memory} = await savePersonalAgentMemory(clientId,{kind:'fact',title:firstLine(content),content});
      if (!current(version)) return;
      if (search) sync.pending = 'refresh';
      else publish({entries:[memory,...entries],total:total+1});
      setText('');
      setNotice('saved');
    } catch (failure) {
      if (!current(version) || denied(failure)) return;
      setNotice(duplicateTitle(failure) ? 'newDuplicate' : {message:message(failure)});
    } finally {
      setBusy(false);
    }
  };

  return <section className="space-y-4 border-t border-divider pt-5 [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg" data-testid="personal-memory-library">
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <h3 className="text-base font-semibold">{t('personalAgentMemory')}</h3>
      {memoryId && <Button ref={showAllButton} size="sm" variant="light" isDisabled={editing} onPress={onShowAll}>{t('personalMemoryShowAll')}</Button>}
    </div>
    {!memoryId && !loadError?.denied && (entries.length > 0 || query !== undefined) &&
      <Input ref={searchInput} variant="bordered" aria-label={t('personalMemorySearch')} placeholder={t('personalMemorySearch')}
        startContent={<Search className="shrink-0 text-default-500" size={17} aria-hidden="true"/>}
        value={query ?? ''} maxLength={500} isDisabled={editing} onValueChange={changeQuery}
        endContent={query && <button type="button" className="grid min-w-11 place-items-center" aria-label={t('personalMemoryClearSearch')}
          disabled={editing} onClick={() => {changeQuery('');searchInput.current?.focus();}}><X size={16} aria-hidden="true"/></button>}/>}
    {!loading && !loadError && !entries.length && <p role="status" className={memoryId || search ? 'text-sm text-default-500' : 'sr-only'}>
      {t(memoryId ? 'personalPendingUnavailable' : search ? 'personalMemoryNoResults' : 'personalMemoryEmpty')}
    </p>}
    {entries.map((entry,entryIndex) => {
      const correcting = editingId === entry.id;
      const changed = conflict?.id === entry.id;
      const provenance = entry.provenance?.length ? entry.provenance : [
        {label:entry.source,roomId:entry.sourceRoomId,recordedAt:entry.createdAt},
      ];
      return <article key={entry.id} className="space-y-1 border-b border-divider pb-2" data-testid="personal-memory-entry">
        {changed && <>
          <p role="alert" className="text-sm text-danger">{t(conflict.latest ? 'personalEditConflict' : 'personalPendingUnavailable')}</p>
          {conflict.latest && <div className="space-y-1 rounded-xl bg-content2 p-3">
            <p className="text-xs text-default-500">{t('personalLatestVersion')}</p>
            <MemoryText entry={conflict.latest}/>
          </div>}
          {correcting && <p className="text-xs text-default-500">{t('personalTaskLocalDraft')}</p>}
        </>}
        {correcting ? <Correction entry={entry} busy={busy} changed={changed} focusTitle={keyboardTarget===entry.id}
          duplicate={notice === 'editDuplicate'} clearDuplicate={()=>setNotice(undefined)}
          onSave={draft => void mutate(entry,draft)} onCancel={cancel}/>
          : !changed && <MemoryText entry={entry}/>}
        <div className="flex flex-wrap items-center gap-x-2">
          {!changed && <ul className="min-w-0 flex-auto space-y-1 text-xs text-default-500">
            {provenance.map(({roomId,label,recordedAt},index) => {
              const room = roomId && !unavailable.includes(roomId) ? sources.get(roomId) : null;
              const descriptionId = `${sourceId}-${entryIndex}-${index}`;
              return <li key={index} className="flex flex-wrap items-center gap-x-2">
                {roomId && room !== null
                  ? <Button variant="light" className="h-auto min-w-11 max-w-full gap-1 whitespace-normal px-1 text-left"
                      aria-describedby={descriptionId} isDisabled={locked || loading} isLoading={opening === roomId}
                      onPress={() => void openSource(roomId)}>
                      <span className="min-w-0 [overflow-wrap:anywhere]">{room?.name || t('personalMemoryOpenSource')}</span>
                      <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-default-500"/>
                    </Button>
                  : <span>{roomId ? t('personalMemorySourceUnavailable')
                    : ['Added by you','Edited by you','User added in Apps'].includes(label) ? t('personalMemoryFromYou') : label}</span>}
                <span id={descriptionId} className="flex flex-wrap gap-x-2">
                  {room?.personalAgentArchivedAt && <span>{t('personalAgentArchivedChats')}</span>}
                  <time dateTime={recordedAt}>{dates.format(new Date(recordedAt))}</time>
                </span>
              </li>;
            })}
          </ul>}
          {!correcting && <div className="ml-auto flex flex-wrap">
            {changed ? <Button size="sm" className="min-w-11 px-2" variant="light" isDisabled={busy} onPress={cancel}>{t('cancel')}</Button> : <>
              <Button ref={keyboardTarget===entry.id ? editButton : undefined} size="sm" className="min-w-11 px-2" variant="light" isDisabled={locked || loading}
                onPress={event => {
                  setError(undefined);
                  setKeyboardTarget(event.pointerType === 'keyboard' ? entry.id : undefined);
                  setNotice(undefined);
                  setEditingId(entry.id);
                }}>{t('edit')}</Button>
              <Button size="sm" className="min-w-11 px-2" variant="light" color="danger" isDisabled={locked || loading} onPress={() => void mutate(entry)}>{t('personalMemoryForget')}</Button>
            </>}
          </div>}
        </div>
        {error?.id === entry.id && <p role="alert" className="text-sm text-danger">{error.message}</p>}
      </article>;
    })}
    {loading && <Spinner size="sm" label={t('personalAgentLoading')}/>}
    {loadError ? <div>
      <p role="alert" className="text-sm text-danger">{loadError.message || t(loadError.denied ? 'personalPendingUnavailable' : 'personalAgentLoadFailed')}</p>
      <Button size="sm" variant="light" isDisabled={locked || loading} onPress={() => void load(loadError.mode==='more'?'more':'initial')}>{t('retry')}</Button>
    </div> : entries.length < total && <Button variant="light" isDisabled={locked || loading} onPress={() => void load('more')}>{t('loadMore')}</Button>}
    {!memoryId && <div className="space-y-1">
      <div className="flex items-end gap-2">
        <Textarea ref={newInput} className="min-w-0 flex-1" variant="bordered" radius="sm" minRows={1} maxRows={6}
          classNames={{label:'whitespace-normal pe-0',inputWrapper:'min-h-11 shadow-none'}}
          labelPlacement="outside" {...visibleFieldLabel(newLabelId,t('personalMemoryRememberAboutMe'))} value={text}
          isInvalid={notice === 'newDuplicate'} aria-describedby={addError ? noticeId : undefined}
          onValueChange={value=>{setText(value);if(notice!=='editDuplicate')setNotice(undefined);}} isDisabled={busy} maxLength={8000}/>
        <Button ref={rememberButton} color="secondary" className="h-[45px] min-w-16 rounded-lg px-3"
          isDisabled={locked || loading || !text.trim()} onPress={() => void remember()}>{t('personalMemoryRemember')}</Button>
      </div>
      <p role="status" className={notice === 'saved' && (search || entries.length > 1) ? 'text-sm text-default-600' : 'sr-only'}>
        {notice === 'saved' && t('personalMemorySaved')}
      </p>
      {addError && <p ref={newNotice} role="alert" id={noticeId} className="scroll-mb-2 text-sm text-danger">{addError}</p>}
    </div>}
  </section>;
}
