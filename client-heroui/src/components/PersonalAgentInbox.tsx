import React from 'react';
import { Button, Modal, ModalBody, ModalContent, ModalHeader, Spinner } from '@heroui/react';
import { Bell } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  answerPersonalAgentTaskInput, readPersonalAgentNotifications, readPersonalAgentPending,
  type PersonalAgentPendingItem,
} from '../utils/personalAgent';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';
import { PersonalAgentTaskDetailView } from './PersonalAgentTaskDetail';
import { PersonalAgentUpdates } from './PersonalAgentUpdates';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';
import type { GoalRuns } from '../utils/personalGoalTime';

interface InboxProps {
  clientId: string;
  goalRuns?: GoalRuns;
  revision?: number;
  onTask: (roomId: string) => void;
  onChange: () => void;
  showError: (message: string) => void;
}

const itemKey = (item: PersonalAgentPendingItem) => `${item.kind}:${item.id}`;

export function PersonalAgentInbox({clientId, goalRuns, onTask, onChange, showError, revision}: InboxProps) {
  const {t, i18n} = useTranslation();
  const [open, setOpen] = React.useState(false);
  const [unread, setUnread] = React.useState(0);
  const [total, setTotal] = React.useState(0);
  const [items, setItems] = React.useState<PersonalAgentPendingItem[]>([]);
  const [selected, setSelected] = React.useState<PersonalAgentPendingItem>();
  const dialog = React.useRef<HTMLElement>(null);
  const trigger = React.useRef<HTMLButtonElement | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [failed, setFailed] = React.useState<'refresh'|'more'|'denied'>();
  const denied = failed === 'denied';
  const blocked = React.useRef(false);
  const version = React.useRef(0);
  const nextOffset = React.useRef(0);
  const reading = React.useRef(false);

  // A denial belongs to the account, not just the list that learned about it.
  // Invalidate the other list's callbacks before React unmounts its dialog.
  const accessLost = React.useCallback((error: unknown) => {
    const status = (error as {status?:number})?.status;
    if (status !== 401 && status !== 403) return false;
    blocked.current = true;
    version.current++;
    reading.current = false;
    nextOffset.current = 0;
    trigger.current = null;
    setSelected(undefined);
    setItems([]);
    setTotal(0);
    setUnread(0);
    setLoading(false);
    setFailed('denied');
    return true;
  }, []);
  const updateUnread = React.useCallback((count: number) => {
    if (!blocked.current) setUnread(count);
  }, []);
  const taskUnavailable = React.useCallback((_keepDraftOpen?:boolean, status?:number) => {
    accessLost({status});
  }, [accessLost]);

  const load = React.useCallback(async (more = false, background = false) => {
    if (blocked.current) return;
    const current = ++version.current;
    reading.current = true;
    if (!background) setLoading(true);
    let offset = more ? nextOffset.current : 0;
    try {
      // A new question can move the page boundary. Advance by rows read,
      // independently of how many duplicates were removed from the display.
      const loaded = nextOffset.current;
      let page = await readPersonalAgentPending(clientId, offset, open ? 20 : 1);
      if (version.current !== current) return;
      // A different device may have handled the entire next page.
      if (offset && !page.items.length) {
        offset = 0;
        page = await readPersonalAgentPending(clientId, offset, 20);
        if (version.current !== current) return;
      }
      const rows = [...page.items];
      // Refresh from the start without collapsing pages the user already opened.
      while (!offset && page.items.length && rows.length < loaded && rows.length < page.total) {
        page = await readPersonalAgentPending(clientId, rows.length, 20);
        if (version.current !== current) return;
        rows.push(...page.items);
      }
      setFailed(previous => !offset && previous==='more' && rows.length < page.total ? 'more' : undefined);
      setTotal(page.total);
      if (open) {
        nextOffset.current = offset + rows.length;
        setItems(previous => {
          const unique = new Map((offset ? previous : []).map(item => [itemKey(item), item]));
          for (const item of rows) unique.set(itemKey(item), item);
          return [...unique.values()];
        });
      }
    } catch (error) {
      if (version.current === current && !accessLost(error)) {
        setFailed(previous => offset || (background && previous==='more') ? 'more' : 'refresh');
      }
    } finally {
      if (version.current === current) {
        reading.current = false;
        setLoading(false);
      }
    }
  }, [clientId, open, accessLost]);

  React.useEffect(() => {
    if (denied) return;
    let badgeVersion = 0;
    const refresh = async () => {
      if (document.hidden || blocked.current) return;
      const pending = load(false, true);
      // While open, only the notification list owns its unread count.
      if (open) return pending;
      const request = ++badgeVersion;
      const badge = readPersonalAgentNotifications(clientId, true).then(
        result => { if (request === badgeVersion) updateUnread(result.unread); },
        error => { if (request === badgeVersion) accessLost(error); },
      );
      await Promise.all([pending,badge]);
    };
    refresh();
    const timer = window.setInterval(() => {
      if (!reading.current) refresh();
    }, open ? 15000 : 30000);
    const unsubscribe = subscribePersonalAgentUpdates(clientId, refresh);
    return () => {
      version.current += 1;
      badgeVersion++;
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [clientId, load, open, revision, denied, accessLost, updateUnread]);

  React.useEffect(() => {
    // HeroUI restores the original trigger unless the answered item disappeared.
    if (!open || selected || !trigger.current || trigger.current.isConnected) return;
    trigger.current = null;
    const inbox = dialog.current;
    if (!inbox || inbox.closest('[aria-hidden="true"]') || document.activeElement !== document.body) return;
    (inbox.querySelector<HTMLButtonElement>('button[data-item-id]') || inbox).focus();
  }, [items, selected, open]);

  const closeDetail = () => {
    setSelected(undefined);
    void load();
  };
  const changed = () => {
    if (blocked.current) return;
    void load();
    onChange();
  };
  const close = () => {
    trigger.current = null;
    setOpen(false);
    setSelected(undefined);
    setItems([]);
    if (!blocked.current) setFailed(undefined);
    nextOffset.current = 0;
  };

  return <>
    <div className="relative shrink-0">
      <Button isIconOnly variant="light" className="size-11" aria-label={t('personalUpdates')} aria-haspopup="dialog"
        onPress={() => { setLoading(true); setOpen(true); }}>
        <Bell size={20} aria-hidden="true"/>
      </Button>
      {(unread > 0 || total > 0) && <span aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2.5 h-1.5 w-1.5 rounded-full bg-secondary"/>}
    </div>
    <Modal ref={dialog} isOpen={open} onClose={close} scrollBehavior="inside"
      classNames={{closeButton:'flex size-11 items-center justify-center'}}>
      <ModalContent className="personal-agent-theme rounded-xl shadow-none">
        <ModalHeader className="pe-14">{t('personalUpdates')}</ModalHeader>
        <ModalBody className="gap-5 pb-5 [overflow-wrap:anywhere]">
          {denied ? <div className="flex flex-wrap items-center gap-2 text-sm">
            <p role="alert" className="text-danger">{t('personalAgentSignInHint')}</p>
            <Button className="min-h-11 rounded-lg" onPress={()=>{
              blocked.current=false;
              setLoading(true);
              setFailed(undefined);
            }}>{t('retry')}</Button>
          </div> : <>
          {(items.length > 0 || failed || loading) && <section className="space-y-1" aria-label={t('personalPending')}>
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              {t('personalPending')}
              {items.length > 0 && <span className="text-xs text-secondary">{total}</span>}
            </h3>
            <div className="divide-y divide-divider">
              {items.map(item => <button key={itemKey(item)} type="button" data-testid="personal-pending-item" data-kind={item.kind} data-item-id={item.id}
                className="flex min-h-11 w-full items-center gap-3 py-2.5 text-left text-sm hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary"
                onClick={event => { trigger.current = event.currentTarget; setSelected(item); }}>
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block font-medium">{item.title.trim() || t(item.kind === 'input' ? 'personalTaskInputNeeded' : 'personalGoogleNeedsReview')}</span>
                  <time dateTime={item.createdAt} className="block text-xs text-default-600">{new Date(item.createdAt).toLocaleString(i18n.language)}</time>
                </span>
                <span className="max-w-[40%] shrink-0 px-1 text-center font-medium text-secondary">
                  {t(item.kind === 'input' ? 'personalPendingAnswer' : 'personalPendingReview')}
                </span>
              </button>)}
            </div>
            {loading && !items.length && <Spinner size="sm" label={t('personalAgentLoading')}/>}
            {failed ? <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="alert" className="text-danger">{t('personalPendingLoadFailed')}</p>
              <Button className="min-h-11 rounded-lg" isLoading={loading} onPress={() => void load(failed==='more')}>{t('retry')}</Button>
            </div> : items.length > 0 && nextOffset.current < total &&
              <Button className="min-h-11 rounded-lg" variant="light" isLoading={loading} onPress={() => void load(true)}>{t('loadMore')}</Button>}
          </section>}
          <PersonalAgentUpdates clientId={clientId} goalRuns={goalRuns} mode="list" enabled={open} accessLost={accessLost}
            showEmpty={!loading && !failed && total === 0} onUnreadChange={updateUnread}
            onTask={selected ? undefined : roomId => { if (!blocked.current) { close(); onTask(roomId); } }} onOpenUpdates={() => {}} showError={showError}/>
          </>}
        </ModalBody>
      </ModalContent>
    </Modal>
    {selected?.kind === 'input' && <PersonalAgentTaskDetailView clientId={clientId} roomId={selected.roomId} goalTimeZone={goalRuns?.get(selected.roomId)?.timeZone}
      requestId={selected.id} isOpen onClose={closeDetail} onUnavailable={taskUnavailable} onAnswered={changed} onSubmit={async (request, answer) => {
        await answerPersonalAgentTaskInput(clientId, selected.roomId, request.id, answer);
      }}/>}
    {selected?.kind === 'review' && <PersonalAgentGoogleReview clientId={clientId} actionId={selected.id}
      onClose={closeDetail} onDone={changed}/>}
  </>;
}
