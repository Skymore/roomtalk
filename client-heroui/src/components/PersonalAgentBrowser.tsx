import React from 'react';
import { Button, Input, Modal, ModalBody, ModalContent, ModalHeader } from '@heroui/react';
import { ArrowDown, ArrowUp, ChevronDown, Globe, ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatTime } from '../utils/formatters';
import { actInPersonalBrowser, takePersonalBrowserControl, releasePersonalBrowserControl,
  readPersonalBrowserObservations, readPersonalBrowserImage,
  type PersonalBrowserControl, type PersonalBrowserFrame, type PersonalBrowserObservation } from '../utils/personalAgent';
import type { RoomAgentTurn } from '../utils/types';

function VisitInfo({ visit }: { visit: PersonalBrowserObservation }) {
  const { i18n } = useTranslation();
  const timestamp = new Date(visit.createdAt).toLocaleString(i18n?.language);
  const title = visit.title.trim();
  const showTitle = title && title !== visit.url;
  const address = <p className="select-text text-xs text-default-500">{visit.url}</p>;
  return <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
    <div className={showTitle ? 'flex items-baseline justify-between gap-2' : 'space-y-1'}>
      {showTitle ? <span className="min-w-0 text-sm font-medium">{title}</span> : address}
      <time dateTime={visit.createdAt} title={timestamp} aria-label={timestamp} className="block shrink-0 text-xs tabular-nums text-default-600">
        {formatTime(visit.createdAt, i18n?.language)}
      </time>
    </div>
    {showTitle && address}
  </div>;
}

interface BrowserControlProps { clientId: string; roomId: string; initialUrl?: string; isOpen: boolean; onClose: () => void }

export function PersonalAgentBrowserControl(props: BrowserControlProps) {
  if (!props.isOpen) return null;
  return <BrowserControl key={JSON.stringify([props.clientId, props.roomId])} {...props} />;
}

function BrowserControl({ clientId, roomId, initialUrl, onClose }: BrowserControlProps) {
  const { t } = useTranslation();
  const [frame, setFrame] = React.useState<PersonalBrowserFrame>();
  const [error, setError] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [attempt, setAttempt] = React.useState(0);
  const [address, setAddress] = React.useState('');
  const [text, setText] = React.useState('');
  const [savedDownloads,setSavedDownloads] = React.useState<string[]>([]);
  const [zoomed, setZoomed] = React.useState(false);
  const control = React.useRef<PersonalBrowserControl | undefined>(undefined);
  const timer = React.useRef<number>();
  const inFlight = React.useRef<Promise<PersonalBrowserFrame> | undefined>(undefined);
  const closing = React.useRef(false);
  const addressEdited = React.useRef(false);
  const generation = React.useRef(0);
  const stopPolling = React.useCallback(() => {
    generation.current++;
    window.clearInterval(timer.current);
    inFlight.current = undefined;
  }, []);
  const update = React.useCallback(async (action: Record<string, unknown>, background = false) => {
    const held = control.current;
    if (!held || document.hidden || closing.current) return false;
    const currentGeneration = generation.current;
    const previous = inFlight.current;
    if (previous) {
      if (background) return false;
      setLoading(true);
      try { await previous; } catch {
        if (generation.current === currentGeneration) setLoading(false);
        return false;
      }
      // A user action queued behind a poll belongs to the screen it came from.
      if (generation.current !== currentGeneration || inFlight.current) return false;
    }
    if (!background) setLoading(true);
    try {
      const pending = actInPersonalBrowser(clientId, roomId, held, action);
      inFlight.current = pending;
      const observed = await pending;
      if (generation.current !== currentGeneration) return false;
      setFrame(observed); setError('');
      if (action.action === 'import_pdf' && observed.file) setSavedDownloads(previous=>[...previous,String(action.id)]);
      if (!addressEdited.current) setAddress(observed.session.url === 'about:blank' ? '' : observed.session.url);
      return true;
    } catch (failure) {
      if (generation.current !== currentGeneration) return false;
      const status = failure instanceof Error && 'status' in failure ? failure.status : undefined;
      setFrame(undefined);
      setError(status === 409 ? '' : failure instanceof Error ? failure.message : String(failure));
      if (status === 409 || status === 401 || status === 403 || status === 404) {
        stopPolling();
        control.current = undefined;
        setLoading(false);
      }
      return false;
    } finally {
      if (generation.current === currentGeneration) {
        inFlight.current = undefined;
        if (!background) setLoading(false);
      }
    }
  }, [clientId, roomId, stopPolling]);
  React.useEffect(() => {
    let active = true;
    const start = (url?: string) => {
      if (document.hidden) return;
      void update(url ? { action: 'open', url } : { action: 'read' });
      timer.current = window.setInterval(() => void update({ action: 'read' }, true), 2500);
    };
    const onVisibilityChange = () => {
      if (closing.current || !control.current) return;
      stopPolling();
      setFrame(undefined);
      start();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    setLoading(true);
    setError('');
    void takePersonalBrowserControl(clientId, roomId).then(async saved => {
      if (!active) { await releasePersonalBrowserControl(clientId, roomId, saved.control); return; }
      control.current = saved.control;
      start(attempt === 0 ? initialUrl : undefined);
    }).catch(failure => {
      if (!active) return;
      setError(failure instanceof Error ? failure.message : String(failure));
      setLoading(false);
    });
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stopPolling();
      const held = control.current; control.current = undefined;
      if (held) void releasePersonalBrowserControl(clientId, roomId, held).catch(() => {});
    };
  }, [clientId, roomId, update, initialUrl, attempt, stopPolling]);
  const close = async () => {
    if (loading || closing.current) return;
    const held = control.current;
    if (!held) { onClose(); return; }
    closing.current = true;
    setLoading(true);
    const pending = inFlight.current;
    stopPolling();
    try { await pending; } catch { /* Release still works after a failed preview. */ }
    if (control.current !== held) return;
    try {
      await releasePersonalBrowserControl(clientId, roomId, held);
      if (control.current !== held) return;
      control.current = undefined; onClose();
    } catch (failure) {
      closing.current = false;
      setFrame(undefined);
      setError(failure instanceof Error ? failure.message : String(failure));
      setLoading(false);
    }
  };
  const available = Boolean(frame?.screenshot) && !loading;
  return <Modal isOpen onClose={() => void close()} size="5xl" scrollBehavior="inside" classNames={{ base: 'bg-content1', wrapper: 'px-2 sm:px-4' }}>
    <ModalContent className="personal-agent-theme rounded-xl shadow-none"><ModalHeader className="flex items-center gap-2 pr-12"><Globe size={16} aria-hidden="true" className="shrink-0"/>{t('personalBrowser')}<span className="ml-2 min-w-0 truncate text-xs font-normal text-default-500">{frame?.session.title}</span></ModalHeader>
      <ModalBody className="gap-3 pb-5 [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:min-w-11 [&_button]:rounded-lg">
        <form className="flex items-center gap-2 [&>div]:min-w-0" onSubmit={event => { event.preventDefault(); if (!available) return; addressEdited.current = false; void update({ action: 'open', url: /^https?:\/\//i.test(address) ? address : `https://${address}` }); }}>
          <Input variant="bordered" labelPlacement="outside" aria-label={t('personalBrowserAddress')} placeholder="https://" value={address} onValueChange={value => { addressEdited.current = true; setAddress(value); }} isDisabled={!available} />
          <Button type="submit" isDisabled={!available || !address.trim()}>{t('personalResultOpen')}</Button>
        </form>
        {error && <p role="alert" className="rounded-xl bg-danger-50 px-3 py-2 text-sm text-danger">{error}</p>}
        <div className="max-h-[50vh] overflow-auto rounded-lg bg-default-50" data-testid="personal-browser-screen">
          {frame?.screenshot ? <img src={`data:image/jpeg;base64,${frame.screenshot}`} alt={t('personalBrowserLivePage')} style={{ width: zoomed ? '200%' : '100%', maxWidth: 'none' }} className={`block h-auto ${loading ? 'opacity-60' : 'cursor-crosshair'}`} draggable={false}
            onClick={event => {
              if (!available) return;
              const rect = event.currentTarget.getBoundingClientRect();
              const width = frame.viewport?.width || 1280, height = frame.viewport?.height || 800;
              void update({ action: 'click', x: Math.min(width - 1, Math.max(0, Math.floor((event.clientX - rect.left) * width / rect.width))), y: Math.min(height - 1, Math.max(0, Math.floor((event.clientY - rect.top) * height / rect.height))) });
            }} /> : <div className="space-y-3 p-6 text-center text-sm text-default-500">
              <p role="status">{t(loading ? 'personalAgentLoading' : control.current || error ? 'personalBrowserSessionReconnect' : 'personalBrowserControlLost')}</p>
              {!control.current && !loading && <Button color="secondary" onPress={() => setAttempt(value => value + 1)}>{t('personalBrowserTakeControl')}</Button>}
            </div>}
        </div>
        {Boolean(frame?.downloads?.length) && <section className="divide-y divide-divider text-sm"><h3 className="text-sm font-medium">{t('personalBrowserDownloads')}</h3>{frame?.downloads?.map(file => <div key={file.id} className="flex flex-wrap items-center justify-between gap-2 py-1"><span className="min-w-0 break-all text-xs">{file.name}</span><Button size="sm" variant="flat" isDisabled={!available || savedDownloads.includes(file.id)} onPress={()=>void update({action:'import_pdf',id:file.id})}>{t(savedDownloads.includes(file.id) ? 'personalBrowserPdfSaved' : 'personalBrowserImportPdf')}</Button></div>)}</section>}
        {frame?.screenshot && <p className="text-xs text-default-600">{t('personalBrowserControlHint')}</p>}
        <form className="flex items-center gap-2 [&>div]:min-w-0" onSubmit={event => { event.preventDefault(); if (!available) return; const value = text; void update({ action: 'text', text: value }).then(success => { if (success) setText(current => current === value ? '' : current); }); }}>
          <Input variant="bordered" labelPlacement="outside" aria-label={t('personalBrowserText')} placeholder={t('personalBrowserText')} value={text} onValueChange={setText} isDisabled={!available} autoComplete="off" />
          <Button type="submit" isDisabled={!available || !text}>{t('personalBrowserInsertText')}</Button>
        </form>
        <div className="flex flex-wrap gap-1">
          {['Enter', 'Tab', 'Backspace'].map(key => <Button key={key} aria-label={key} size="sm" variant="flat" isDisabled={!available} onPress={() => void update({ action: 'key', key })}>{key === 'Backspace' ? '⌫' : key}</Button>)}
          <Button size="sm" isIconOnly variant="light" isDisabled={!available} aria-label={t('personalBrowserScrollUp')} onPress={() => void update({ action: 'scroll', deltaY: -600 })}><ArrowUp size={16}/></Button>
          <Button size="sm" isIconOnly variant="light" isDisabled={!available} aria-label={t('personalBrowserScrollDown')} onPress={() => void update({ action: 'scroll', deltaY: 600 })}><ArrowDown size={16}/></Button>
          <Button size="sm" isIconOnly variant="flat" aria-label={t(zoomed ? 'personalBrowserZoomOut' : 'personalBrowserZoomIn')} onPress={() => setZoomed(value => !value)}>{zoomed ? <ZoomOut size={16}/> : <ZoomIn size={16}/>}</Button>
          <Button size="sm" variant="flat" isDisabled={!control.current || loading} onPress={() => void update({ action: 'read' })}>{t('refresh')}</Button>
          <Button size="sm" variant="flat" className="ml-auto" isDisabled={loading} onPress={() => void close()}>{t('personalBrowserReturn')}</Button>
        </div>
      </ModalBody>
    </ModalContent>
  </Modal>;
}

interface VisitsProps { clientId: string; turn: RoomAgentTurn; canInteract: boolean }

export function PersonalAgentBrowserVisits({ clientId, turn, canInteract }: VisitsProps) {
  if (!canInteract) return null;
  return <BrowserVisits key={JSON.stringify([clientId, turn.roomId, turn.id])} clientId={clientId} turn={turn} />;
}

function BrowserVisits({ clientId, turn }: Pick<VisitsProps, 'clientId' | 'turn'>) {
  const { t } = useTranslation();
  const historyId = React.useId();
  const [history, setHistory] = React.useState<{observations: PersonalBrowserObservation[]; total: number}>({observations: [], total: 0});
  const snapshot = React.useRef(history);
  const pending = React.useRef<{more: boolean; refreshAfter: boolean}>();
  const [denied, setDenied] = React.useState(false);
  const [failed, setFailed] = React.useState<'more' | 'refresh'>();
  const [preview, setPreview] = React.useState<{id: string; url?: string}>();
  const [attempt, setAttempt] = React.useState(0);
  const [controlRoom, setControlRoom] = React.useState<string>();
  const [expanded, setExpanded] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const {observations: visits, total} = history;
  const latest = visits[0];
  const latestId = latest?.id;

  const lostAccess = React.useCallback((failure: unknown) => {
    const status = (failure as {status?: number})?.status;
    if (status !== 401 && status !== 403) return false;
    pending.current = undefined;
    snapshot.current = {observations: [], total: 0};
    setHistory(snapshot.current);
    setDenied(true);
    return true;
  }, []);

  const load = React.useCallback(async function read(more = false) {
    // Finish an explicit page request before the final refresh. A slow poll can be superseded.
    if (pending.current?.more) {
      if (!more) pending.current.refreshAfter = true;
      return;
    }
    const request = {more, refreshAfter: false};
    pending.current = request;
    const previous = snapshot.current;
    if (more) setLoadingMore(true);
    try {
      const page = more
        ? await readPersonalBrowserObservations(clientId, turn.roomId, turn.id, previous.observations.length)
        : await readPersonalBrowserObservations(clientId, turn.roomId, turn.id);
      if (pending.current !== request) return;
      let next = page;
      if (previous.observations.length && page.total >= previous.total) {
        // Visits are newest first. A new visit shifts the offset while the reader is paging.
        const pageIds = new Set(page.observations.map(item => item.id));
        const overlap = more ? previous.observations.filter(item => pageIds.has(item.id)).length : 0;
        const prefix = more ? [] : [...page.observations];
        let available = page.total;
        while (prefix.length < Math.max(overlap, available - previous.total)) {
          const head = prefix.length
            ? await readPersonalBrowserObservations(clientId, turn.roomId, turn.id, prefix.length)
            : await readPersonalBrowserObservations(clientId, turn.roomId, turn.id);
          if (pending.current !== request) return;
          if (!head.observations.length) break;
          available = head.total;
          prefix.push(...head.observations);
        }
        const unique = new Map(prefix.map(item => [item.id, item]));
        for (const item of previous.observations) if (!unique.has(item.id)) unique.set(item.id, item);
        if (more) for (const item of page.observations) unique.set(item.id, item);
        next = {observations: [...unique.values()], total: available};
      }
      snapshot.current = next;
      setHistory(next);
      setFailed(prior => !more && prior === 'more' && next.total > next.observations.length ? prior : undefined);
    } catch (failure) {
      if (pending.current === request && !lostAccess(failure)) setFailed(prior => more ? 'more' : prior || 'refresh');
    } finally {
      if (pending.current === request) {
        pending.current = undefined;
        if (more) setLoadingMore(false);
        if (request.refreshAfter) void read();
      }
    }
  }, [clientId, turn.roomId, turn.id, lostAccess]);

  React.useEffect(() => () => { pending.current = undefined; }, []);
  React.useEffect(() => {
    if (denied) return;
    void load();
    if (turn.status !== 'running') return;
    const timer = window.setInterval(() => { if (!document.hidden && !pending.current) void load(); }, 5000);
    return () => window.clearInterval(timer);
  }, [load, turn.status, denied]);

  React.useEffect(() => {
    if (!latestId) return;
    let active = true, objectUrl = '';
    void readPersonalBrowserImage(clientId, latestId).then(blob => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setPreview({id: latestId, url: objectUrl});
    }).catch(failure => {
      if (active && !lostAccess(failure)) setPreview({id: latestId});
    });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [clientId, latestId, attempt, lostAccess]);

  const image = preview?.id === latestId ? preview?.url : undefined;
  const imageFailed = preview && preview.id === latestId && !image;
  const error = failed ? t('personalBrowserHistoryFailed') : imageFailed ? t('imageLoadFailed') : '';
  const loadMore = () => void load(true);
  const retry = () => {
    if (failed) void load(failed === 'more');
    else { setPreview(undefined); setAttempt(value => value + 1); }
  };
  if (denied || (!latest && !error)) return null;
  return <div className="mx-auto w-full min-w-0 max-w-3xl border-t border-divider py-3 [&_button]:min-h-11 [&_button]:rounded-lg" data-testid="personal-browser-visit">
    {latest && <>
      <VisitInfo visit={latest} />
      {image && <img src={image} alt={latest.title || latest.url} className="mt-3 w-full rounded-lg" />}
      <div className="mt-2 flex flex-wrap items-center gap-2 empty:hidden">
        {latest.browserRoomId && <Button size="sm" variant="flat" isDisabled={turn.status === 'running'} onPress={() => setControlRoom(latest.browserRoomId)}>{t('personalBrowserTakeControl')}</Button>}
        {(visits.length > 1 || total > visits.length) && <Button size="sm" variant="light"
          aria-expanded={expanded} aria-controls={historyId} onPress={() => setExpanded(value => !value)}
          endContent={<ChevronDown size={16} aria-hidden="true" className={expanded ? 'rotate-180' : undefined}/>}>
          {t('personalBrowserHistory')}
        </Button>}
      </div>
      <div id={historyId} hidden={!expanded}>
        {expanded && <>
          <ol className="divide-y divide-divider">
            {visits.slice(1).map(visit => <li key={visit.id} className="py-2.5"><VisitInfo visit={visit}/></li>)}
          </ol>
          {failed !== 'more' && total > visits.length && <Button size="sm" variant="light" isLoading={loadingMore} onPress={loadMore}>
            {t('personalResultMore')}
          </Button>}
        </>}
      </div>
    </>}
    {error && <div className="mt-2 flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">{error}</p>
      <Button size="sm" variant="light" isDisabled={loadingMore} onPress={retry}>{t('retry')}</Button>
    </div>}
    {controlRoom && controlRoom === latest?.browserRoomId &&
      <PersonalAgentBrowserControl clientId={clientId} roomId={controlRoom} isOpen onClose={() => setControlRoom(undefined)} />}
  </div>;
}
