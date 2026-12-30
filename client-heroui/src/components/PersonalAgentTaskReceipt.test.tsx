import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {PersonalAgentTaskReceipt} from './PersonalAgentTaskReceipt';

vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key})}));
vi.mock('./PersonalAgentGoogleActivity',()=>({PersonalAgentGoogleActivity:()=>null}));
vi.mock('./PersonalAgentTaskArtifacts',()=>({PersonalAgentTaskArtifacts:()=> <input aria-label="Draft"/>}));
vi.mock('./PersonalAgentTaskDetail',()=>({
  PersonalAgentTaskDetailView:({onClose,onUnavailable,onSnapshot}:{onClose:()=>void;onUnavailable:(keepDraftOpen?:boolean)=>void;onSnapshot:(task:unknown)=>void})=>
    <div role="dialog"><button onClick={onClose}>Close</button><button onClick={()=>onUnavailable()}>Access lost</button>
      <button onClick={()=>onUnavailable(true)}>Missing with draft</button>
      <button onClick={()=>onSnapshot({room:{id:'child',name:'Rail times',personalAgentTaskStatus:'cancelled'},turns:[]})}>Cancel task</button>
    </div>,
}));

const receipt=<PersonalAgentTaskReceipt clientId="owner" step={{id:'call',roomId:'child',loading:false}}/>;
const task=(name='Rail times')=>Response.json({room:{id:'child',name},turns:[]});
const failure=(status:number)=>Response.json({error:'Read failed'},{status});
const tick=(seconds:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(seconds*1000);});
const retry=()=>screen.getByRole('button',{name:'personalTaskReloadResults'});

describe('inline task receipts',()=>{
  beforeEach(()=>{
    vi.useFakeTimers({toFake:['setInterval','clearInterval']});
    vi.stubGlobal('fetch',vi.fn(async()=>task()));
  });
  afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});

  it('only describes a pending operation as ongoing while the turn runs',()=>{
    const pending={id:'call',loading:true};
    const view=render(<PersonalAgentTaskReceipt clientId="owner" step={pending} active={false}/>);
    expect(screen.getByRole('status').textContent).toBe('personalToolNoResult');
    for (const [operation,label,missing] of [
      ['delegate','personalSourceSavingTask','personalTaskSaveUnknown'],['get','personalTaskReading','personalTaskNoRead'],
      ['control','personalTaskUpdating','personalTaskUpdateUnknown'],['watch','personalWatchCreating','personalWatchUnknown'],
    ] as const) {
      view.rerender(<PersonalAgentTaskReceipt clientId="owner" step={{...pending,operation}} active/>);
      expect(screen.getByRole('status').textContent).toBe(label);
      view.rerender(<PersonalAgentTaskReceipt clientId="owner" step={{...pending,operation}} active={false}/>);
      expect(screen.getByRole('status').textContent).toBe(missing);
    }
    const done={id:'call',loading:false};
    view.rerender(<PersonalAgentTaskReceipt clientId="owner" step={done} active/>);
    expect(screen.getByRole('status').textContent).toBe('personalToolNoResult');
    for (const error of [undefined,'  ','Missing destination']) {
      view.rerender(<PersonalAgentTaskReceipt clientId="owner" step={{...done,failed:true,error}}/>);
      expect(screen.getByRole('alert').textContent).toBe(error?.trim() || 'personalToolFailed');
    }
    expect(screen.queryByText('personalTaskDetail')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([401,403,404])('clears the receipt on %i and resumes polling only after confirmed access',async status=>{
    render(receipt);
    await screen.findByText('Rail times');
    vi.mocked(fetch).mockResolvedValueOnce(failure(status)).mockResolvedValueOnce(failure(503));
    await tick(15);
    expect(screen.queryByText('Rail times')).toBeNull();
    expect(screen.queryByLabelText('Draft')).toBeNull();
    await tick(30);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toBe('personalPendingUnavailable');
    await act(async()=>{fireEvent.click(retry());});
    await tick(30);
    expect(fetch).toHaveBeenCalledTimes(3);
    vi.mocked(fetch).mockResolvedValueOnce(task('Updated'));
    fireEvent.click(retry());
    await screen.findByText('Updated');
    await tick(15);
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retains edits on a temporary failure and shares a slow read with the retry button',async()=>{
    render(receipt);
    const draft=await screen.findByLabelText('Draft');
    fireEvent.change(draft,{target:{value:'Tokyo'}});
    let finish!:(value:Response)=>void;
    vi.mocked(fetch).mockResolvedValueOnce(failure(503)).mockReturnValueOnce(new Promise(done=>{finish=done;}));
    await tick(15);
    expect(screen.getByRole('alert')).toBeTruthy();
    await tick(15);
    fireEvent.click(retry());
    await tick(30);
    expect(fetch).toHaveBeenCalledTimes(3);
    await act(async()=>finish(task('Changed')));
    expect(screen.getByText('Changed')).toBeTruthy();
    expect(screen.getByDisplayValue('Tokyo')).toBe(draft);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('defers to open details and refreshes once on close',async()=>{
    render(receipt);
    await screen.findByText('Rail times');
    let finish!:(value:Response)=>void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(done=>{finish=done;}));
    await tick(15);
    fireEvent.click(screen.getByText('Rail times'));
    await tick(30);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.mocked(fetch).mockResolvedValueOnce(task('Changed'));
    fireEvent.click(screen.getByText('Close'));
    expect(fetch).toHaveBeenCalledTimes(3);
    await act(async()=>finish(task('Old')));
    expect(screen.getByText('Changed')).toBeTruthy();
  });

  it('retains a confirmed cancellation and the draft if closing details cannot refresh the receipt',async()=>{
    render(receipt);
    fireEvent.click(await screen.findByText('Rail times'));
    fireEvent.change(screen.getByLabelText('Draft'),{target:{value:'Tokyo'}});
    fireEvent.click(screen.getByText('Cancel task'));
    vi.mocked(fetch).mockResolvedValueOnce(failure(503));
    fireEvent.click(screen.getByText('Close'));
    await screen.findByRole('alert');
    expect(screen.getByText('personalAgentStopped')).toBeTruthy();
    expect(screen.getByDisplayValue('Tokyo')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('clears the old card but leaves the draft open without a second retry',async()=>{
    render(receipt);
    fireEvent.click(await screen.findByText('Rail times'));
    fireEvent.click(screen.getByText('Missing with draft'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByText('Rail times')).toBeNull();
    expect(screen.queryByLabelText('Draft')).toBeNull();
    expect(screen.queryByText('personalTaskReloadResults')).toBeNull();
    fireEvent.click(screen.getByText('Close'));
    await tick(30);
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(retry());
    await screen.findByText('Rail times');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('closes inaccessible details and discards an older in-flight read',async()=>{
    render(receipt);
    await screen.findByText('Rail times');
    let finish!:(value:Response)=>void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(done=>{finish=done;}));
    await tick(15);
    fireEvent.click(screen.getByText('Rail times'));
    fireEvent.click(screen.getByText('Access lost'));
    await act(async()=>finish(task('Old')));
    await tick(30);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button',{name:'personalTaskOpen'})).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('personalPendingUnavailable');
  });
});
