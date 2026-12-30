import React from 'react';
import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react';
import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PersonalAgentStructuredResult } from './PersonalAgentStructuredResult';
import { MarkdownContent } from './MarkdownContent';
import { readPersonalAgentResultFile, readPersonalAgentResults, readRecentPersonalAgentResults, type PersonalAgentResult } from '../utils/personalAgent';
import type { RoomAgentTurn } from '../utils/types';

// The opaque frame keeps generated HTML away from the app's account credentials.
const privateWebPolicy = "default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; script-src 'unsafe-inline'; font-src data: https:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const privateWebPreview = (html: string) => {
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy'; policy.content = privateWebPolicy;
  return `${policy.outerHTML}${html}`;
};

type ResultScope = { roomId: string; turns: RoomAgentTurn[]; turnId?: string };
type ResultProps = { clientId: string; canInteract: boolean } & (ResultScope | { turn: RoomAgentTurn });

export function PersonalAgentResults(props: ResultProps) {
  if (!props.canInteract) return null;
  const { clientId } = props;
  const scope = 'turn' in props ? { roomId: props.turn.roomId, turnId: props.turn.id, turns: [props.turn] } : props;
  const { roomId, turns, turnId } = scope;
  const current = turnId === undefined ? turns.at(-1) : turns.find(turn => turn.id === turnId);
  if (!current || current.roomId !== roomId) return null;
  return <ResultList key={JSON.stringify([clientId, roomId, turnId])} clientId={clientId} current={current}
    roomId={roomId} turns={turns} turnId={turnId} inline={'turn' in props}/>;
}

const accessLost = (failure: unknown) => [401,403,404].includes((failure as {status?:number})?.status ?? 0);

// Each action retries its own original file, independently of list refreshes.
function ResultFileButton({ result, download = false, busy, open, titleId }: {
  result: PersonalAgentResult; download?: boolean; busy: string; titleId?:string;
  open: (file: PersonalAgentResult, download: boolean) => Promise<string | undefined>;
}) {
  const { t } = useTranslation();
  const [message, setMessage] = React.useState<string>();
  const errorId = React.useId();
  const action = t(download ? 'personalResultDownload' : 'personalResultOpen');
  const pending = busy === (download ? 'download:' + result.id : result.id);
  return <>
    <Button size="sm" className="min-h-11 rounded-lg" color={download ? 'default' : 'secondary'} variant={download ? 'light' : 'flat'}
      aria-disabled={Boolean(busy)} aria-busy={pending} aria-describedby={message ? [titleId,errorId].filter(Boolean).join(' ') : titleId}
      onPress={() => { if (!busy) void open(result, download).then(setMessage); }}
      startContent={pending ? <Spinner size="sm" /> : download ? <Download size={16} aria-hidden /> : undefined}>
      {message ? t('retry') : action}
    </Button>
    {message && <p id={errorId} role="alert" className="order-last max-h-20 w-full overflow-auto text-sm text-danger [overflow-wrap:anywhere]">
      {action} · <span>{message}</span>
    </p>}
  </>;
}

function CopyResult({ text }: { text: string }) {
  const { t } = useTranslation();
  const [state, setState] = React.useState<'copying' | 'copied' | 'failed'>();
  const copy = async () => {
    if (state === 'copying') return;
    setState('copying');
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch { setState('failed'); }
  };
  return <>
    <Button variant="light" size="sm" aria-disabled={state === 'copying'} aria-busy={state === 'copying'} onPress={() => void copy()}>
      <span aria-live="polite">{t(state === 'copied' ? 'personalResultCopied' : 'personalResultCopy')}</span>
    </Button>
    {state === 'failed' && <p role="alert" className="order-last w-full text-sm text-danger">{t('personalResultCopyFailed')}</p>}
  </>;
}

function ResultList({ clientId, current, roomId, turns, turnId, inline }: ResultScope & {
  clientId: string; current: RoomAgentTurn; inline: boolean;
}) {
  const { t, i18n } = useTranslation();
  const listId = React.useId();
  const recent = turnId === undefined;
  const [{results,hasMore}, setPage] = React.useState<{results:PersonalAgentResult[];hasMore:boolean}>({results:[],hasMore:false});
  const [refreshError, setRefreshError] = React.useState<string>();
  const [moreError, setMoreError] = React.useState<string>();
  const [revoked, setRevoked] = React.useState(false);
  const [busy, setBusy] = React.useState('');
  const [preview, setPreview] = React.useState<{ result: PersonalAgentResult; text?: string; url?: string }>();
  const [account] = React.useState(() => localStorage.getItem('clientId'));
  const revision = React.useRef(0);
  const queue = React.useRef(Promise.resolve());
  const newest = React.useRef<string>();
  const moreButton = React.useRef<HTMLButtonElement>(null);
  const retryButton = React.useRef<HTMLButtonElement>(null);
  const focusResult = React.useRef<string>();
  const urls = React.useRef(new Set<string>());
  const release = React.useCallback((url: string) => {
    if (urls.current.delete(url)) URL.revokeObjectURL(url);
  }, []);
  const invalidate = React.useCallback(() => {
    revision.current++;
    urls.current.forEach(release);
  }, [release]);
  React.useLayoutEffect(() => invalidate, [invalidate]);
  React.useEffect(() => () => { if (preview?.url) release(preview.url); }, [preview, release]);

  const fail = React.useCallback((failure: unknown, offset = 0) => {
    const message = failure instanceof Error ? failure.message : '';
    if (accessLost(failure)) {
      invalidate();
      setRefreshError(message);
      setMoreError(undefined);
      newest.current = undefined;
      setRevoked(true); setPreview(undefined); setPage({results:[],hasMore:false}); setBusy('');
    } else if (offset) setMoreError(message);
    else setRefreshError(message);
  }, [invalidate]);
  const active = React.useCallback((version: number) => {
    if (revision.current !== version) return false;
    if (localStorage.getItem('clientId') === account) return true;
    fail({status:401});
    return false;
  }, [account, fail]);

  // Follow new saves from the nearest page out. A failed batch resumes at the last accepted ID.
  const loadRecent = React.useCallback(async (version:number, beforeId?:string) => {
    do {
      const afterId = beforeId ? undefined : newest.current;
      const cursor = beforeId ? {beforeId} : afterId ? {afterId} : undefined;
      const found = await readRecentPersonalAgentResults(clientId, roomId, cursor);
      if (!active(version)) return;
      const first = found.results[0]?.id;
      if (!beforeId && first) newest.current = first;
      const button = beforeId ? moreButton.current : retryButton.current;
      if (button && document.activeElement === button) focusResult.current = first ?? beforeId ?? newest.current;
      if (first || !afterId) setPage(previous => {
        const items = beforeId ? [...previous.results,...found.results] : [...found.results,...previous.results];
        return {
          results: [...new Map(items.map(item => [item.id,item])).values()],
          hasMore: afterId ? previous.hasMore : found.hasMore,
        };
      });
      if (!afterId || !found.hasMore || !first || first === afterId) break;
    } while (true);
    if (beforeId) setMoreError(undefined);
    else setRefreshError(undefined);
  }, [clientId, roomId, active]);

  // Serialize refreshes and pagination so a slow first page cannot undo "more".
  const load = React.useCallback((offset = 0, beforeId?:string) => {
    const version = revision.current;
    if (offset) setBusy('more');
    queue.current = queue.current.then(async () => {
      if (!active(version)) return;
      try {
        if (turnId === undefined) {
          await loadRecent(version,beforeId);
          return;
        }
        const found = offset
          ? await readPersonalAgentResults(clientId, roomId, turnId, offset)
          : await readPersonalAgentResults(clientId, roomId, turnId);
        if (!active(version)) return;
        setPage(previous => {
          if (offset && previous.results.length !== offset) return previous;
          // Saved results are immutable and ordered oldest first. Only retain a matching prefix's tail.
          const prefix = found.results.length && found.results.every((item, i) => item.id === previous.results[i]?.id);
          const results = offset ? [...previous.results, ...found.results] : prefix
            ? [...found.results, ...previous.results.slice(found.results.length, found.total)] : found.results;
          return {results, hasMore:results.length < found.total};
        });
        // A successful first-page poll does not recover a failed next page.
        setRefreshError(undefined);
        if (offset || found.total <= found.results.length) setMoreError(undefined);
      } catch (failure) { if (active(version)) fail(failure,offset); }
      finally { if (offset && active(version)) setBusy(''); }
    });
    return queue.current;
  }, [clientId, roomId, turnId, active, fail, loadRecent]);
  React.useEffect(() => {
    if (revoked) return;
    let reading = false;
    const refresh = async () => {
      if (reading) return;
      reading = true;
      await load();
      reading = false;
    };
    void refresh();
    const interval = current.status === 'running' ? window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 5000) : undefined;
    return () => window.clearInterval(interval);
  }, [current.id, current.status, revoked, load]);

  const open = async (result: PersonalAgentResult, download = false) => {
    const version = revision.current;
    if (busy || revoked || !active(version)) return;
    setBusy(download ? 'download:' + result.id : result.id);
    try {
      const file = await readPersonalAgentResultFile(clientId, result.id);
      if (!active(version)) return;
      if (download) {
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        window.setTimeout(() => release(url), 1000);
        const link = document.createElement('a'); link.href = url; link.download = result.filename; link.click();
      } else if (result.mimeType.startsWith('text/')) {
        const text = await file.text();
        if (active(version)) setPreview({ result, text });
      } else {
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        setPreview({ result, url });
      }
    } catch (failure) {
      if (!active(version)) return;
      if (accessLost(failure)) fail(failure);
      else return (failure instanceof Error && failure.message.trim()) || t('personalAgentLoadFailed');
    } finally { if (active(version)) setBusy(''); }
  };
  const retryOffset = !recent && moreError !== undefined;
  const failure = retryOffset ? moreError : refreshError;
  if (!results.length && failure === undefined && !preview) return null;
  const retry = failure !== undefined && <div className="text-sm" role="alert">
    <p id={listId+'-error'} className="text-danger">{failure || t('personalAgentLoadFailed')}</p>
    <Button ref={retryButton} size="sm" variant="light" className="min-h-11 rounded-lg" aria-describedby={listId+'-error'}
      isDisabled={!recent && Boolean(busy)} aria-disabled={Boolean(busy)} onPress={() => {
        if (busy) return;
        if (revoked) setRevoked(false);
        else void load(retryOffset ? results.length : 0);
      }}>{t('retry')}</Button>
  </div>;
  const ordinals = new Map(turns.map((turn, index) => [turn.id, index + 1]));
  return <div className={`mx-auto w-full max-w-3xl px-1 ${recent ? '' : 'space-y-3'}`}>
    {recent && retry}
    {results.map(result => {
      const canPreview = !result.data && (result.mimeType.startsWith('text/') || result.mimeType.startsWith('image/') || result.mimeType === 'application/pdf');
      const titleId = recent ? `${listId}-${result.id}` : undefined;
      const summary = result.kind !== 'finance' && result.summary && <p className="whitespace-pre-wrap text-sm leading-6 text-default-600">{result.summary}</p>;
      const format = result.kind === 'web' ? t('personalResultKind_web') : result.kind === 'plan' ? t('personalResultKind_plan')
        : result.kind === 'document' ? result.filename.match(/\.([a-z0-9]+)$/i)?.[1].toUpperCase() : undefined;
      return <article key={result.id} data-testid="personal-result-card"
        className={`space-y-2 [overflow-wrap:anywhere] ${recent ? 'border-b border-divider py-3 first:pt-0 last:border-0' : 'rounded-lg bg-content2 px-3 py-2'}`}
        ref={row => {
          if (row && focusResult.current === result.id) {
            focusResult.current = undefined;
            row.querySelector('button')?.focus();
          }
        }}>
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <div className={`min-w-0 flex-1 ${recent ? 'basis-48 space-y-1' : result.kind === 'finance' ? 'basis-24' : 'basis-32'}`}>
            {result.kind !== 'finance' ? <h3 id={titleId} className="text-base font-semibold">{result.title}</h3>
              : recent && <span id={titleId} className="sr-only">{result.title}</span>}
            <p className="text-xs text-default-600" title={result.turnId}>
              {!inline && <>{t('personalResultSourceTurn', {turn: ordinals.get(result.turnId) ?? result.turnId})} · </>}
              {format && <><span>{format}</span> · </>}
              <time className="inline-block" dateTime={result.createdAt} title={new Date(result.createdAt).toLocaleString(i18n.language)}>{new Date(result.createdAt).toLocaleString(i18n.language, {dateStyle:'short',timeStyle:'short'})}</time>
            </p>
            {recent && summary}
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap gap-1">
            {canPreview && <ResultFileButton result={result} busy={busy} open={open} titleId={titleId}/>}
            <ResultFileButton result={result} download busy={busy} open={open} titleId={titleId}/>
          </div>
        </div>
        {!recent && summary}
        {result.data && <PersonalAgentStructuredResult clientId={clientId} result={result}/>}
      </article>;
    })}
    {hasMore && !retryOffset && <Button ref={moreButton} size="sm" variant="light" className="min-h-11 rounded-lg"
      isDisabled={!recent && Boolean(busy)} aria-disabled={Boolean(busy)} aria-describedby={moreError !== undefined ? listId+'-more' : undefined}
      aria-busy={busy === 'more'} onPress={() => {if (!busy) void load(results.length,results.at(-1)?.id);}}>
      {t(moreError !== undefined ? 'retry' : 'personalResultMore')}
    </Button>}
    {recent && moreError !== undefined && <p id={listId+'-more'} className="text-sm text-danger" role="alert">{moreError || t('personalAgentLoadFailed')}</p>}
    {!recent && retry}
    {!revoked && <Modal isOpen={Boolean(preview)} onClose={() => setPreview(undefined)} size="4xl" scrollBehavior="inside" classNames={{ base: 'max-h-[90dvh] rounded-xl bg-content1 shadow-none' }}>
      <ModalContent className="personal-agent-theme">{preview && <><ModalHeader className="min-w-0 pe-12 [overflow-wrap:anywhere]">{preview.result.title}</ModalHeader>
        <ModalBody>
          {preview.result.kind === 'web' ? <iframe title={preview.result.title} srcDoc={privateWebPreview(preview.text || '')} sandbox="allow-scripts" referrerPolicy="no-referrer" className="h-[60dvh] min-h-72 w-full rounded-xl border border-default-200 bg-white" />
            : preview.result.mimeType === 'text/markdown' ? <MarkdownContent content={preview.text || ''} />
            : preview.text !== undefined ? <pre className="whitespace-pre-wrap break-words text-sm leading-7">{preview.text}</pre>
            : preview.result.mimeType === 'application/pdf' && preview.url ? <iframe title={preview.result.title} src={preview.url} className="h-[60dvh] w-full rounded-xl border border-default-200" />
            : <img src={preview.url} alt={preview.result.title} className="max-h-[60dvh] max-w-full object-contain" />}
        </ModalBody>
        <ModalFooter className="flex-wrap gap-1 px-3 py-2 [&_button]:min-h-11 [&_button]:rounded-lg">
          {preview.text !== undefined && preview.result.kind !== 'web' && <CopyResult key={preview.result.id} text={preview.text}/>}
          <ResultFileButton key={preview.result.id + '-download'} result={preview.result} download busy={busy} open={open}/>
          <Button size="sm" variant="light" onPress={() => setPreview(undefined)}>{t('close')}</Button>
        </ModalFooter></> }</ModalContent>
    </Modal>}
  </div>;
}
