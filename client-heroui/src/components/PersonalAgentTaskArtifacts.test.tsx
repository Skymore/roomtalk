import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { PersonalAgentTaskDetail } from '../utils/personalAgent';
import { PersonalAgentTaskArtifacts } from './PersonalAgentTaskArtifacts';
import { PersonalAgentTaskReceipt } from './PersonalAgentTaskReceipt';

vi.mock('./PersonalAgentTaskFiles', () => ({ PersonalAgentTaskFiles: () => null }));
vi.mock('./PersonalAgentActivity', () => ({ PersonalAgentTaskCard: () => <div>Child task</div> }));
vi.mock('./PersonalAgentTaskDetail', () => ({ PersonalAgentTaskDetailView: () => null }));
vi.mock('./PersonalAgentComputer', () => ({ PersonalAgentBrowserSessionCard: () => null }));
vi.mock('./PersonalAgentBrowser', () => ({ PersonalAgentBrowserControl: () => null }));
vi.mock('./MarkdownContent', () => ({ MarkdownContent: () => null }));
vi.mock('react-i18next', () => {
  const t = (key: string, args?: {turn: number}) => args?.turn ? 'Turn ' + args.turn : key;
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('@iconify/react', () => ({Icon: () => null}));

const date = '2026-10-06T10:00:00Z';
const detail: PersonalAgentTaskDetail = {
  room: { id: 'child', name: 'Child', createdAt: date, creatorId: 'owner' },
  canRetry: false, hasMore: false, messages: [], actions: [], requests: [],
  turns: Array.from({ length: 150 }, (_, index) => ({
    id: 'turn-' + (index + 1), roomId: 'child', status: 'complete', startedAt: date, updatedAt: date,
    backend: 'codex-app-server', assistantName: 'Codex',
  })),
};
const result = {
  id: 'file', roomId: 'child', turnId: 'turn-105', createdAt: date, kind: 'plan',
  title: 'Saved report', filename: 'report.md', mimeType: 'text/markdown',
};
const resultPage = () => Response.json({ results: [result], total: 1 });
const params = (path: string) => Object.fromEntries(new URL(path, location.href).searchParams);
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('task result scope', () => {
  it('loads one room page for 150 turns, reports its source and ignores identical polling snapshots', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ results: [result], hasMore: false }));
    vi.stubGlobal('fetch',fetchMock);
    const view = render(<PersonalAgentTaskArtifacts clientId="owner" detail={detail} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toContain('/results?');
    expect(params(fetchMock.mock.calls[0][0])).toEqual({roomId:'child',limit:'10',order:'newest'});
    await screen.findByText(/^Turn 105 ·/);
    expect(view.container.querySelector('time')?.dateTime).toBe(date);
    await act(async () => view.rerender(<PersonalAgentTaskArtifacts clientId="owner" detail={structuredClone(detail)} />));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never broadens a question with a missing source turn to the entire room', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => resultPage());
    vi.stubGlobal('fetch',fetchMock);
    const view = await act(async () => render(<PersonalAgentTaskArtifacts clientId="owner" detail={detail} turnId="missing" />));
    expect(fetchMock).not.toHaveBeenCalled();
    view.rerender(<PersonalAgentTaskArtifacts clientId="owner" detail={detail} turnId="turn-105" />);
    await screen.findByText(result.title);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(params(fetchMock.mock.calls[0][0])).toEqual({roomId:'child',turnId:'turn-105',limit:'50',offset:'0'});
    await act(async () => view.rerender(<PersonalAgentTaskArtifacts clientId="owner" detail={detail} turnId="missing" />));
    expect(screen.queryByText(result.title)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reads only the last child turn for an inline delegation and drops it on task access loss', async () => {
    const timer = vi.spyOn(window, 'setInterval');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(detail))
      .mockResolvedValueOnce(Response.json({ results: [{...result, turnId:'turn-150'}], total: 1 }))
      .mockImplementation(async () => Response.json({error:'Gone'}, {status:404}));
    vi.stubGlobal('fetch',fetchMock);
    render(<PersonalAgentTaskReceipt clientId="owner" step={{id:'call',roomId:'child',loading:false}} />);
    await screen.findByText(result.title);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(params(fetchMock.mock.calls[1][0])).toEqual({roomId:'child',turnId:'turn-150',limit:'50',offset:'0'});
    const poll = timer.mock.calls.find(([,ms]) => ms===15000)?.[0];
    if (typeof poll !== 'function') throw new Error('Expected a task timer');
    await act(async () => poll());
    expect(screen.queryByText(result.title)).toBeNull();
    expect(screen.queryByText('Child task')).toBeNull();
  });
});
