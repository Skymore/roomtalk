import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import i18n from '../utils/i18n';
import type {PersonalAgentIdea} from '../utils/personalAgent';
import {PersonalAgentIdeas} from './PersonalAgentIdeas';

vi.mock('./PersonalAgentTaskDetail',()=>({
  PersonalAgentTaskDetailView:({roomId}:{roomId:string})=><div role="dialog">{roomId}</div>,
}));

const now='2026-12-28T12:00:00Z';
const suggestion:PersonalAgentIdea={
  id:'trip',title:'Trip by train',reason:'Saturday morning only',prompt:'Look for rail options',
  automatic:false,status:'new',createdAt:now,updatedAt:now,
  source:{kind:'goal',id:'goal',title:'Travel plans',excerpt:'Visit Kyoto',recordedAt:now},
};
const page=(...ideas:PersonalAgentIdea[])=>({
  ideas,hasMore:false,busy:false,error:'',find:vi.fn(),loadMore:vi.fn(),retry:vi.fn(),
  decide:vi.fn<(idea:PersonalAgentIdea,prompt?:string)=>Promise<string|undefined>>(),
});
const view=(list:ReturnType<typeof page>)=><PersonalAgentIdeas clientId="owner" list={list}/>;
const button=(name:string|RegExp)=>screen.getByRole('button',{name});
const edit=()=>{
  fireEvent.click(button(/^View idea:/));
  const trigger=button('Edit');
  trigger.focus();
  fireEvent.click(trigger);
  return screen.getByRole('textbox',{name:'What should the agent do?'}) as HTMLTextAreaElement;
};

beforeEach(async()=>{await i18n.changeLanguage('en');});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

describe('PersonalAgentIdeas',()=>{
  it.each(['en','zh','hi','ja','ko'])('localizes generated goals and dates in %s without replacing instructions',async language=>{
    await i18n.changeLanguage(language);
    const goal={...suggestion,automatic:true,title:"Let's make a plan for Travel plans",reason:'This goal has no milestones yet.'};
    const list=page(goal);
    render(view(list));
    const title=i18n.t('personalIdeaPlanTitle',{title:goal.source.title});
    expect(screen.getByRole('heading',{level:2}).textContent).toBe(i18n.t('personalAgentIdeas'));
    expect(button(i18n.t('personalIdeaFind'))).toBeTruthy();
    const open=button(i18n.t('personalIdeaOpen',{title}));
    expect(open.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(open);
    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText(goal.reason)).toBeNull();
    expect(screen.queryByText(goal.title)).toBeNull();
    expect(screen.getAllByText(/Travel plans/)).toHaveLength(1);
    expect(screen.getByText(goal.source.excerpt)).toBeTruthy();
    expect(screen.getByText(new Date(now).toLocaleString(language)).getAttribute('datetime')).toBe(now);
    fireEvent.click(button(i18n.t('edit')));
    expect((screen.getByLabelText(i18n.t('personalIdeaSourceInstructions')) as HTMLTextAreaElement).value).toBe(goal.prompt);
    if(language!=='en'){
      for(const key of ['personalIdeaOpen','personalIdeaSourceInstructions','personalIdeaSourceAccept','personalIdeaKeepEdits','personalIdeaFind','personalIdeaStarted','personalIdeaViewTask']){
        expect(i18n.t(key)).not.toBe(i18n.t(key,{lng:'en'}));
      }
    }
  });

  it('keeps the original suggestion and focused edit through a prepend, then shows the kept text',()=>{
    const list=page(suggestion);
    const {rerender}=render(view(list));
    const field=edit();
    expect(document.activeElement).toBe(field);
    expect(screen.getByText(suggestion.reason)).toBeTruthy();
    expect(screen.getByText(suggestion.source.title)).toBeTruthy();
    fireEvent.change(field,{target:{value:'Only morning trains'}});
    rerender(view({...list,ideas:[{...suggestion,id:'second',title:'Extra'}, {...suggestion}]}));
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('Only morning trains');
    fireEvent.click(button('Keep edits'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Only morning trains')).toBeTruthy();
    expect(list.decide).not.toHaveBeenCalled();
  });

  it.each(['accepted','dismissed'] as const)('keeps only modified drafts for copying after a remote %s decision',async status=>{
    const writeText=vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator',{...navigator,clipboard:{writeText}});
    const list=page(suggestion);
    const {rerender}=render(view(list));
    fireEvent.change(edit(),{target:{value:'Only on Saturday'}});
    const done={...suggestion,status,acceptedRoomId:status==='accepted'?'side':undefined,prompt:'Someone else decided'};
    rerender(view({...list,ideas:[done,{...done,id:'untouched'}]}));
    const field=screen.getByRole('textbox',{name:'Your draft'}) as HTMLTextAreaElement;
    expect(field.value).toBe('Only on Saturday');
    expect(field.readOnly).toBe(true);
    expect(screen.queryByTestId('personal-idea-card')).toBeNull();
    expect(screen.queryByRole('button',{name:'Start this'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Dismiss'})).toBeNull();
    fireEvent.click(button('Copy'));
    await screen.findByText('Copied');
    expect(writeText).toHaveBeenCalledWith(field.value);
    fireEvent.click(button('Close'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(list.decide).not.toHaveBeenCalled();
  });

  it('locks just the submitting editor and clears its draft on success',async()=>{
    const list=page(suggestion);
    let finish!:(id:string)=>void;
    list.decide.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    const {rerender}=render(view(list));
    const field=edit();
    fireEvent.change(field,{target:{value:'My revision'}});
    fireEvent.click(button('Start this'));
    expect(field.readOnly).toBe(true);
    expect(list.decide).toHaveBeenCalledWith(suggestion,'My revision');
    const second={...suggestion,id:'second',title:'Extra'};
    rerender(view({...list,ideas:[suggestion,second]}));
    fireEvent.click(button('View idea: Extra'));
    const other=within(screen.getAllByTestId('personal-idea-card')[1]);
    expect((other.getByRole('button',{name:'Edit'}) as HTMLButtonElement).disabled).toBe(false);
    const accepted={...suggestion,status:'accepted' as const,acceptedRoomId:'side'};
    await act(async()=>finish('side'));
    rerender(view({...list,ideas:[accepted,second]}));
    await waitFor(()=>expect(screen.getByRole('dialog').textContent).toBe('side'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button',{name:'View task',description:suggestion.title})).toBeTruthy();
  });

  it('keeps an open task when a pending suggestion is accepted in the background',async()=>{
    const started={...suggestion,id:'first',title:'First task',status:'accepted' as const,acceptedRoomId:'first-room'};
    const list=page(started,suggestion);
    let finish!:(id:string)=>void;
    list.decide.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    render(view(list));
    fireEvent.click(button(/^View idea:/));
    fireEvent.click(button('Start this'));
    fireEvent.click(button('View task'));
    await act(async()=>finish('second-room'));
    expect(screen.getByRole('dialog').textContent).toBe('first-room');
    expect(screen.getAllByRole('article')[0].textContent).toContain(suggestion.title);
  });

  it('shows a source address once, linking only web URLs',()=>{
    const list=page(suggestion);
    const source=(url:string)=>view({...list,ideas:[{...suggestion,source:{...suggestion.source,kind:'browser',url,excerpt:url}}]});
    const url='https://example.invalid/plan';
    const {rerender}=render(source(url));
    fireEvent.click(button(/^View idea:/));
    expect(screen.getAllByText(url)).toHaveLength(1);
    expect(screen.getByRole('link',{name:url}).getAttribute('href')).toBe(url);
    rerender(source('file:///notes'));
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getAllByText('file:///notes')).toHaveLength(1);
  });

  it('skips dismissed pages on open but stops on errors and retries only the read',()=>{
    const list=page({...suggestion,status:'dismissed'});
    const {rerender}=render(view({...list,hasMore:true}));
    expect(screen.queryByText('No new ideas')).toBeNull();
    expect(screen.queryByRole('button',{ name:'Load more' })).toBeNull();
    expect(list.loadMore).toHaveBeenCalledOnce();
    rerender(view({...list,hasMore:true,error:'Offline'}));
    expect(list.loadMore).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert').textContent).toContain('Offline');
    fireEvent.click(button('Retry'));
    expect(list.retry).toHaveBeenCalledOnce();
    expect(list.find).not.toHaveBeenCalled();
    rerender(view(list));
    expect(screen.getByText('No new ideas')).toBeTruthy();
    fireEvent.click(button('Find ideas'));
    expect(list.find).toHaveBeenCalledOnce();
  });
});
