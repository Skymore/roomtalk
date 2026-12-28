import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAgentMail } from './PersonalAgentMail';
import type { PersonalEmailDraft, PersonalMail } from '../utils/personalAgent';

const api = vi.hoisted(() => ({personalGoogleRequest:vi.fn(), readPersonalAgentFiles:vi.fn()}));
vi.mock('../utils/personalAgent', () => api);
vi.mock('@iconify/react', () => ({Icon:()=>null}));
vi.mock('react-i18next', () => ({useTranslation:()=>({t:(key:string)=>key, i18n:{language:'en'}})}));
vi.mock('./PersonalAgentGoogleReview', () => ({PersonalAgentGoogleReview:()=>null}));

const message = (id: string): PersonalMail => ({
  id, threadId:id, from:id+'@example.org', sender:id, to:['owner@example.org'], subject:'Subject '+id,
  body:'Summary '+id, date:'2026-12-28T12:00:00Z', unread:true, label:'Inbox', attachments:[],
});
const file = (index: number) => ({id:'doc'+index, name:'File '+index+'.pdf'});
const draft: PersonalEmailDraft = {
  id:'draft', subject:'Existing draft', body:'Original text', to:['first@example.org','second@example.org'],
  cc:['cc@example.org'], bcc:['bcc@example.org'], attachmentIds:['doc1','doc51'],
};
const props = {clientId:'owner', showError:vi.fn(), onOpenFiles:vi.fn()};
const delayed = () => {
  let resolve!: (data:unknown) => void;
  let reject!: (error:Error) => void;
  const promise = new Promise((yes,no) => {resolve=yes;reject=no;});
  return {promise,resolve,reject};
};
const button = (name:string) => screen.getByRole('button',{name}) as HTMLButtonElement;
const proposal = () => api.personalGoogleRequest.mock.calls.find(([,path])=>path==='/actions')?.[3].data;
const openDraft = async () => {
  render(<PersonalAgentMail {...props}/>);
  fireEvent.click(button('personalGoogleMail_drafts'));
  fireEvent.click(await screen.findByText(draft.subject));
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem('clientId','owner');
  api.personalGoogleRequest.mockImplementation(async (_client,path) => {
    if (path === '/mail') return {mail:[message('A'),message('B')]};
    if (path === '/drafts') return {drafts:[draft]};
    if (path === '/actions') return {action:{id:'preview'}};
    throw new Error('Unexpected request: '+path);
  });
  api.readPersonalAgentFiles.mockResolvedValueOnce({files:Array.from({length:50}, (_,i) => file(i+1)), total:51});
});
afterEach(() => {cleanup();localStorage.clear();});

describe('mail thread selection', () => {
  it('only offers an empty state after a successful read and identifies the active filter', async () => {
    const read = delayed();
    api.personalGoogleRequest.mockReturnValueOnce(read.promise);
    render(<PersonalAgentMail {...props}/>);
    expect(screen.queryByText('personalGoogleNoMail')).toBeNull();
    await act(async () => read.reject(new Error('Offline')));
    await screen.findByRole('alert');
    expect(screen.queryByText('personalGoogleNoMail')).toBeNull();
    fireEvent.click(button('personalGoogleMail_drafts'));
    expect(button('personalGoogleMail_drafts').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(draft.subject)).toBeTruthy();
  });

  it('keeps the body, subject and reply target together when a closed thread resolves last', async () => {
    const old = delayed();
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({mail:[{...message('B'),body:'Full thread B'}]});
    fireEvent.click(screen.getByText('Subject A'));
    fireEvent.click(button('Close'));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByText('Subject B'));
    await screen.findByText('Full thread B');
    await act(async () => old.resolve({mail:[{...message('A'),body:'Private thread A'}]}));
    const thread = within(screen.getByRole('dialog'));
    expect(thread.getByText('Subject B')).toBeTruthy();
    expect(thread.getByText('Full thread B')).toBeTruthy();
    expect(thread.queryByText('Private thread A')).toBeNull();
    fireEvent.click(button('personalGoogleReply'));
    expect(screen.getByDisplayValue(message('B').from)).toBeTruthy();
    expect(screen.getByDisplayValue('Re: Subject B')).toBeTruthy();
  });

  it('ignores a late error without clearing the new thread’s loading state', async () => {
    const old = delayed(), current = delayed();
    const view = render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    fireEvent.click(screen.getByText('Subject A'));
    view.rerender(<PersonalAgentMail {...props} initialMail={{...message('B'),attachments:['m:a:File.pdf']}}/>);
    await act(async () => old.reject(new Error('Previous thread failure')));
    expect(screen.queryByText('Previous thread failure')).toBeNull();
    expect(button('File.pdf').disabled).toBe(true);
    await act(async () => current.resolve({mail:[{...message('B'),body:'Full thread B'}]}));
    expect(screen.getByText('Full thread B')).toBeTruthy();
  });

  it('discards the prior account’s selected message while its request is pending', async () => {
    const old = delayed();
    const view = render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockReturnValueOnce(old.promise);
    fireEvent.click(screen.getByText('Subject A'));
    localStorage.setItem('clientId','other');
    api.personalGoogleRequest.mockResolvedValueOnce({mail:[]}).mockResolvedValueOnce({drafts:[]});
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[],total:0});
    view.rerender(<PersonalAgentMail {...props} clientId="other"/>);
    await act(async () => old.resolve({mail:[{...message('A'),body:'Private thread A'}]}));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Private thread A')).toBeNull();
  });
});

describe('saved mail draft attachments', () => {
  it('fetches just the missing selection once and keeps recipients and attachments through review', async () => {
    const extra = delayed();
    api.readPersonalAgentFiles.mockReturnValueOnce(extra.promise);
    await openDraft();
    expect(api.readPersonalAgentFiles).toHaveBeenLastCalledWith('owner',0,'doc51');
    expect(button('personalGoogleReviewEmail').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('personalGoogleMessage'),{target:{value:'Edited text'}});
    await act(async () => extra.resolve({files:[file(51)],total:1}));
    expect((screen.getByRole('checkbox',{name:'File 51.pdf'}) as HTMLInputElement).checked).toBe(true);
    expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(2);
    fireEvent.click(button('personalGoogleReviewEmail'));
    await waitFor(()=>expect(proposal()).toMatchObject({...draft,body:'Edited text'}));
  });

  it.each(['timeout','wrong file'])('allows retry after %s and removes only the chosen attachment', async failure => {
    if (failure === 'timeout') api.readPersonalAgentFiles.mockRejectedValueOnce(new Error('Timeout'));
    else api.readPersonalAgentFiles.mockResolvedValueOnce({files:[file(60)],total:1});
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[file(51)],total:1});
    await openDraft();
    const retry = await screen.findByRole('button',{name:'retry'});
    expect(screen.queryByText('File 60.pdf')).toBeNull();
    expect(button('personalGoogleReviewEmail').disabled).toBe(true);
    fireEvent.click(button('personalGoogleReviewEmail'));
    expect(proposal()).toBeUndefined();
    fireEvent.click(retry);
    fireEvent.click(await screen.findByRole('checkbox',{name:'File 51.pdf'}));
    expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(3);
    fireEvent.click(button('personalGoogleReviewEmail'));
    await waitFor(()=>expect(proposal()).toMatchObject({...draft,attachmentIds:['doc1']}));
  });

  it('lets the user remove an unavailable attachment without dropping other selections', async () => {
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[],total:0});
    await openDraft();
    await screen.findByText('personalPendingUnavailable');
    fireEvent.click(button('remove'));
    fireEvent.click(button('personalGoogleReviewEmail'));
    await waitFor(()=>expect(proposal()).toMatchObject({...draft,attachmentIds:['doc1']}));
  });

  it('does not reselect a removed attachment when its lookup eventually resolves', async () => {
    const extra = delayed();
    api.readPersonalAgentFiles.mockReturnValueOnce(extra.promise);
    await openDraft();
    fireEvent.click(button('remove'));
    await act(async () => extra.resolve({files:[file(51)],total:1}));
    expect(screen.queryByText('File 51.pdf')).toBeNull();
    fireEvent.click(button('personalGoogleReviewEmail'));
    await waitFor(()=>expect(proposal()).toMatchObject({...draft,attachmentIds:['doc1']}));
  });
});
