import React from 'react';
import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader, Spinner } from '@heroui/react';
import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PersonalAgentStructuredResult } from './PersonalAgentStructuredResult';
import { MarkdownContent } from './MarkdownContent';
import { readPersonalAgentResultFile, readPersonalAgentResults, type PersonalAgentResult } from '../utils/personalAgent';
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
function ResultFileButton({ result, download = false, busy, open }: {
  result: PersonalAgentResult; download?: boolean; busy: string;
  open: (file: PersonalAgentResult, download: boolean) => Promise<string | undefined>;
}) {
  const { t } = useTranslation();
  const [message, setMessage] = React.useState<string>();
  const errorId = React.useId();
  const action = t(download ? 'personalResultDownload' : 'personalResultOpen');
  const pending = busy === (download ? 'download:' + result.id : result.id);
  return <>
    <Button size="sm" className="min-h-11 rounded-lg" color={download ? 'default' : 'secondary'} variant={download ? 'light' : 'flat'}
      aria-disabled={Boolean(busy)} aria-busy={pending} aria-describedby={message ? errorId : undefined}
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
  const [results, setResults] = React.useState<PersonalAgentResult[]>([]);
  const [total, setTotal] = React.useState(0);
  const [pageError, setPageError] = React.useState<{message:string; more:boolean}>();
  const [revoked, setRevoked] = React.useState(false);
  const [busy, setBusy] = React.useState('');
  const [preview, setPreview] = React.useState<{ result: PersonalAgentResult; text?: string; url?: string }>();
  const [account] = React.useState(() => localStorage.getItem('clientId'));
  const revision = React.useRef(0);
  const queue = React.useRef(Promise.resolve());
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
      setPageError({message, more:false});
      setRevoked(true); setPreview(undefined); setResults([]); setTotal(0); setBusy('');
    } else {
      // Keep the user's pending page even if the first-page poll also fails.
      setPageError(previous => !offset && previous?.more ? previous : {message, more:!!offset});
    }
  }, [invalidate]);
  const active = React.useCallback((version: number) => {
    if (revision.current !== version) return false;
    if (localStorage.getItem('clientId') === account) return true;
    fail({status:401});
    return false;
  }, [account, fail]);

  // Serialize refreshes and pagination so a slow first page cannot undo "more".
  const load = React.useCallback((offset = 0) => {
    const version = revision.current;
    if (offset) setBusy('more');
    queue.current = queue.current.then(async () => {
      if (!active(version)) return;
      try {
        const found = offset
          ? await readPersonalAgentResults(clientId, roomId, turnId, offset)
          : await readPersonalAgentResults(clientId, roomId, turnId);
        if (!active(version)) return;
        setResults(previous => {
          if (offset) return previous.length === offset ? [...previous, ...found.results] : previous;
          // Saved results are immutable and ordered oldest first. Only retain a matching prefix's tail.
          if (!found.results.length || !found.results.every((item, i) => item.id === previous[i]?.id)) return found.results;
          return [...found.results, ...previous.slice(found.results.length, found.total)];
        });
        // A successful first-page poll does not recover a failed next page.
        setPageError(previous => !offset && previous?.more && found.total > found.results.length ? previous : undefined);
        setTotal(found.total);
      } catch (failure) { if (active(version)) fail(failure,offset); }
      finally { if (offset && active(version)) setBusy(''); }
    });
    return queue.current;
  }, [clientId, roomId, turnId, active, fail]);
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
  const failure = pageError?.message;
  if (!results.length && failure === undefined && !preview) return null;
  const ordinals = new Map(turns.map((turn, index) => [turn.id, index + 1]));
  return <div className="mx-auto w-full max-w-3xl space-y-3 px-1">
    {results.map(result => {
      const canPreview = !result.data && (result.mimeType.startsWith('text/') || result.mimeType.startsWith('image/') || result.mimeType === 'application/pdf');
      const format = result.kind === 'web' ? t('personalResultKind_web') : result.kind === 'plan' ? t('personalResultKind_plan')
        : result.kind === 'document' ? result.filename.match(/\.([a-z0-9]+)$/i)?.[1].toUpperCase() : undefined;
      return <article key={result.id} className="space-y-2 rounded-lg bg-content2 px-3 py-2 [overflow-wrap:anywhere]" data-testid="personal-result-card">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <div className={`min-w-0 flex-1 ${result.kind === 'finance' ? 'basis-24' : 'basis-32'}`}>
            {result.kind !== 'finance' && <h3 className="text-base font-semibold">{result.title}</h3>}
            <p className="text-xs text-default-600" title={result.turnId}>
              {!inline && <>{t('personalResultSourceTurn', {turn: ordinals.get(result.turnId) ?? result.turnId})} · </>}
              {format && <><span>{format}</span> · </>}
              <time className="inline-block" dateTime={result.createdAt} title={new Date(result.createdAt).toLocaleString(i18n.language)}>{new Date(result.createdAt).toLocaleString(i18n.language, {dateStyle:'short',timeStyle:'short'})}</time>
            </p>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap gap-1">
            {canPreview && <ResultFileButton result={result} busy={busy} open={open}/>}
            <ResultFileButton result={result} download busy={busy} open={open}/>
          </div>
        </div>
        {result.kind !== 'finance' && result.summary && <p className="whitespace-pre-wrap text-sm leading-6 text-default-600">{result.summary}</p>}
        {result.data && <PersonalAgentStructuredResult clientId={clientId} result={result}/>}
      </article>;
    })}
    {results.length < total && !pageError?.more && <Button size="sm" variant="light" className="min-h-11 rounded-lg" isDisabled={Boolean(busy)} onPress={() => void load(results.length)}>{t('personalResultMore')}</Button>}
    {failure !== undefined && <div className="text-sm" role="alert"><p className="text-danger">{failure || t('personalAgentLoadFailed')}</p>
      <Button size="sm" variant="light" className="min-h-11 rounded-lg" isDisabled={Boolean(busy)} onPress={() => {
        if (revoked) setRevoked(false);
        else void load(pageError?.more ? results.length : 0);
      }}>{t('retry')}</Button>
    </div>}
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
