import React from 'react';
import {useTranslation} from 'react-i18next';
import {
  acceptPersonalAgentIdea, dismissPersonalAgentIdea, readPersonalAgentIdeas, refreshPersonalAgentIdeas,
  type PersonalAgentIdea as Idea,
} from '../utils/personalAgent';

type Page = {ideas: Idea[]; total: number};
const empty: Page = {ideas:[], total:0};
type Read = 'refresh' | 'find' | 'more';
const denied = (error:unknown) => [401,403].includes((error as {status?:number})?.status ?? 0);

// Decisions change status in place. New suggestions sort ahead of the existing
// rows, including dismissed ones, so keep the old bottom row in the window.
async function readWindow(clientId: string, previous: Page, head: Page, more: boolean, current: () => boolean) {
  const target = previous.ideas.length + (more ? 50 : 0);
  for (let attempt=0; attempt<2; attempt++) {
    const {total} = head;
    const limit = Math.min(total, Math.max(50, target + (previous.total ? total - previous.total : 0)));
    const rows = head.ideas.slice();
    const ids = new Set(rows.map(row=>row.id));
    while (rows.length < limit) {
      const page = await readPersonalAgentIdeas(clientId,rows.length);
      if (!current()) return;
      if (page.total !== total || !page.ideas.length || page.ideas.some(row=>ids.has(row.id))) break;
      rows.push(...page.ideas);
      page.ideas.forEach(row=>ids.add(row.id));
    }
    if (rows.length >= limit) return {ideas:rows.slice(0,limit),total};
    // The page boundary moved during the read. Never repeat a manual refresh.
    if (!attempt) head = await readPersonalAgentIdeas(clientId);
    if (!current()) return;
  }
}

export function usePersonalAgentIdeas(clientId: string, showError: (message:string)=>void, onDenied: ()=>void, visible:boolean) {
  const {t} = useTranslation();
  const [page,setPage] = React.useState(empty);
  const [busy,setBusy] = React.useState(false);
  const [error,setError] = React.useState('');
  const sync = React.useRef({
    page:empty, generation:0, visible, reading:false, pending:undefined as Page | undefined, retryMore:false,
  }).current;
  React.useLayoutEffect(()=>{sync.visible=visible;},[sync,visible]);

  const current = React.useCallback((generation:number) =>
    generation===sync.generation && localStorage.getItem('clientId')===clientId, [clientId,sync]);
  const clear = React.useCallback(()=>{
    sync.generation++;
    sync.reading=false;
    sync.pending=undefined;
    sync.page=empty;
    setPage(empty);
    setBusy(false);
    setError('');
  },[sync]);
  React.useEffect(()=>()=>{sync.generation++;},[sync]);

  const publish = React.useCallback((next:Page)=>{
    // A read that started before a decision can finish after its receipt.
    const known = new Map(sync.page.ideas.map(row=>[row.id,row]));
    const ideas = next.ideas.map(row=>{
      const before = known.get(row.id);
      if (!before || before.status==='new') return row;
      if (row.status==='new' || (row.acceptedRoomId && !before.acceptedRoomId)) return before;
      return row;
    });
    sync.page={ideas,total:next.total};
    setPage(sync.page);
  },[sync]);

  const load = React.useCallback(async (mode:Read, home?:Page):Promise<void>=>{
    const version=sync.generation;
    if (!current(version)) return;
    // Even dismissals stay in the history. An older home response must
    // not displace suggestions just found by a manual refresh.
    if (home && home.total<sync.page.total) return;
    if (sync.reading) {
      if (home) sync.pending=home;
      return;
    }
    if (home && !sync.visible) {
      publish(home);
      return;
    }
    sync.reading=true;
    setBusy(true);
    try {
      let first=home;
      if (mode==='find') {
        try {
          first=await refreshPersonalAgentIdeas(clientId);
        } catch (failure) {
          if (!current(version)) return;
          showError(failure instanceof Error ? failure.message : t('personalAgentLoadFailed'));
          // Google can return the same 401/403 as an expired RoomTalk login.
          // Check the local list before clearing drafts. Never repeat the POST.
          if (!denied(failure)) return;
        }
      }
      first ??= mode==='more' ? sync.page : await readPersonalAgentIdeas(clientId);
      if (!current(version)) return;
      const next=await readWindow(clientId,sync.page,first,mode==='more',()=>current(version));
      if (!current(version)) return;
      if (!next) throw new Error(t('personalAgentLoadFailed'));
      publish(next);
      setError('');
    } catch (failure) {
      if (!current(version)) return;
      if (denied(failure)) {
        clear();
        onDenied();
      } else {
        sync.retryMore=mode==='more';
        setError(failure instanceof Error ? failure.message : t('personalAgentLoadFailed'));
      }
    } finally {
      if (current(version)) {
        sync.reading=false;
        setBusy(false);
        const pending=sync.pending;
        sync.pending=undefined;
        if (pending) void load('refresh',pending);
      }
    }
  },[clear,clientId,current,onDenied,publish,showError,sync,t]);

  const receive = React.useCallback((ideas:Idea[],total:number)=>{
    void load('refresh',{ideas,total});
  },[load]);

  const decide = async (idea:Idea,prompt?:string) => {
    const version=sync.generation;
    let saved:Idea;
    try {
      const result=prompt===undefined ? await dismissPersonalAgentIdea(clientId,idea)
        : await acceptPersonalAgentIdea(clientId,idea,prompt);
      saved=result.idea;
    } catch (failure) {
      if (current(version) && denied(failure)) {
        clear();
        onDenied();
      }
      throw failure;
    }
    if (!current(version)) throw new Error(t('personalPendingUnavailable'));
    publish({...sync.page,ideas:sync.page.ideas.map(row=>row.id===saved.id ? saved : row)});
    // A competing acceptance also returns 200 with the other device's prompt.
    if (saved.status==='accepted' && saved.prompt!==prompt?.trim()) throw new Error(t('personalIdeaAlreadyAccepted'));
    return sync.page.ideas.find(row=>row.id===saved.id)?.acceptedRoomId;
  };

  return {
    ideas:page.ideas,hasMore:page.total>page.ideas.length,busy,error,receive,clear,decide,
    find:()=>void load('find'),loadMore:()=>void load('more'),retry:()=>void load(sync.retryMore?'more':'refresh'),
  };
}
