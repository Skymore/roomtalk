import React from 'react';
import { Button, Input, Modal, ModalBody, ModalContent, ModalHeader } from '@heroui/react';
import { ArrowDown, ArrowUp, Globe, ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { actInPersonalBrowser, takePersonalBrowserControl, releasePersonalBrowserControl,
  readPersonalBrowserObservations, readPersonalBrowserImage,
  type PersonalBrowserControl, type PersonalBrowserFrame, type PersonalBrowserObservation } from '../utils/personalAgent';
import type { RoomAgentTurn } from '../utils/types';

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

export const PersonalAgentBrowserVisits: React.FC<{ clientId: string; turn: RoomAgentTurn; canInteract: boolean }> = ({ clientId, turn, canInteract }) => {
  const { t } = useTranslation();
  const [visits, setVisits] = React.useState<PersonalBrowserObservation[]>([]);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState('');
  const [image, setImage] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    setVisits([]); setError(''); setTotal(0); setOpen(false); setExpanded(false);
    const refresh = async () => {
      try { const found = await readPersonalBrowserObservations(clientId, turn.roomId, turn.id); if (active) { setVisits(found.observations); setTotal(found.total); setError(''); } }
      catch (failure) { if (active) setError(failure instanceof Error ? failure.message : String(failure)); }
    };
    if (!canInteract) return () => { active = false; };
    void refresh();
    const timer = turn.status === 'running' ? window.setInterval(() => { if (!document.hidden) void refresh(); }, 5000) : undefined;
    return () => { active = false; if (timer) window.clearInterval(timer); };
  }, [clientId, turn.roomId, turn.id, turn.status, canInteract]);
  const latest = visits[0];
  const latestId = latest?.id;
  React.useEffect(() => {
    let active = true, objectUrl = '';
    setImage('');
    if (latestId && canInteract) void readPersonalBrowserImage(clientId, latestId).then(blob => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob); setImage(objectUrl);
    }).catch(failure => { if (active) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [clientId, latestId, canInteract]);
  if (!canInteract || (!latest && !error)) return null;
  return <div className="mx-auto w-full max-w-3xl border-t border-divider py-3 [&_button]:min-h-11 [&_button]:rounded-lg" data-testid="personal-browser-visit">
    {latest && <>
      <div className="flex min-w-0 items-center gap-2"><Globe size={16} aria-hidden="true" className="shrink-0"/><span className="min-w-0 truncate text-sm font-medium">{latest.title || t('personalBrowser')}</span></div>
      <p className="mt-1 break-all text-xs text-default-500">{latest.url}</p>
      <p className="mt-1 text-xs text-default-600">{t('personalBrowserVisited', { time: new Date(latest.createdAt).toLocaleString() })}</p>
      {image && <img src={image} alt={latest.title || latest.url} className="mt-3 w-full rounded-xl" />}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="flat" isDisabled={turn.status === 'running'} onPress={() => setOpen(true)}>{t('personalBrowserTakeControl')}</Button>
        {(visits.length > 1 || total > visits.length) && <Button size="sm" variant="light" aria-expanded={expanded} onPress={() => setExpanded(value => !value)}>{t('personalBrowserHistory')}</Button>}
      </div>
      {expanded && <div className="mt-3 space-y-2 text-xs">{visits.slice(1).map(visit => <p key={visit.id} className="break-all text-default-500">{visit.title} · {visit.url} · {new Date(visit.createdAt).toLocaleString()}</p>)}
        {total > visits.length && <Button size="sm" variant="light" isLoading={loadingMore} onPress={() => {
          if (loadingMore) return; setLoadingMore(true);
          void readPersonalBrowserObservations(clientId, turn.roomId, turn.id, visits.length).then(found => { setVisits(previous => [...previous, ...found.observations]); setTotal(found.total); }).catch(failure => setError(failure.message)).finally(() => setLoadingMore(false));
        }}>{t('personalResultMore')}</Button>}
      </div>}
    </>}
    {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
    <PersonalAgentBrowserControl clientId={clientId} roomId={latest?.browserRoomId || turn.roomId} isOpen={open} onClose={() => setOpen(false)} />
  </div>;
};
