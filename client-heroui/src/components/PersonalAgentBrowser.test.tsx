import { Blob } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PersonalAgentBrowserControl, PersonalAgentBrowserVisits } from './PersonalAgentBrowser';
import type { RoomAgentTurn } from '../utils/types';
const api = vi.hoisted(() => ({ actInPersonalBrowser: vi.fn(), takePersonalBrowserControl: vi.fn(), releasePersonalBrowserControl: vi.fn(),
  readPersonalBrowserObservations: vi.fn(), readPersonalBrowserImage: vi.fn(), translate: (key: string) => key }));
vi.mock('../utils/personalAgent', () => api);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: api.translate, i18n: { language: 'en' } }) }));
vi.mock('@iconify/react', () => ({ Icon: ({ icon }: { icon: string }) => <span data-icon={icon} /> }));
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:private-screenshot') });
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
const held = { id: 'control', fence: 7 };
const turn: RoomAgentTurn = { id: 'turn', roomId: 'room', status: 'complete', startedAt: '2026-10-06T10:00:00Z', updatedAt: '2026-10-06T10:01:00Z', backend: 'codex-app-server', assistantName: 'Codex' };
const visit = { id: 'visit', roomId: 'room', browserRoomId: 'room', sessionId: 'session', turnId: 'turn', url: 'https://example.org/original', title: 'Original source', createdAt: turn.startedAt };
const frame = { session: { id: 'session', roomId: 'room', url: 'https://example.org/current', title: 'Current page', updatedAt: turn.updatedAt }, screenshot: 'actual-jpeg-bytes', viewport: { width: 1280, height: 800 }, closed: false };
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.resetAllMocks(); });
const setupControl = () => { api.takePersonalBrowserControl.mockResolvedValue({ control: held }); api.releasePersonalBrowserControl.mockResolvedValue({ released: true }); api.actInPersonalBrowser.mockResolvedValue(frame); };

describe('personal browser visit history', () => {
  const source = (n: number) => ({
    ...visit, id: String(n), title: `Stop (${n})`, createdAt: new Date(Date.parse(turn.startedAt) + n * 1000).toISOString(),
  });
  const visits = (status: RoomAgentTurn['status']) =>
    <PersonalAgentBrowserVisits clientId="owner" turn={{ ...turn, status }} canInteract />;
  const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  const titles = () => screen.getByTestId('personal-browser-visit').textContent?.match(/Stop \(\d+\)/g);
  const start = async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const rows = Array.from({ length: 11 }, (_, i) => source(11 - i));
    api.readPersonalBrowserObservations.mockImplementation(async (_owner, _room, _turn, offset = 0) =>
      ({ observations: rows.slice(offset, offset + 10), total: rows.length }));
    api.readPersonalBrowserImage.mockResolvedValue(new Blob(['image']));
    const view = render(visits('running'));
    await screen.findByAltText(rows[0].title);
    await click('personalBrowserHistory');
    return { view, rows };
  };

  it('keeps older visits expanded across a poll and completion without rereading the same image', async () => {
    const { view, rows } = await start();
    await click('personalResultMore');
    const expected = rows.map(row => row.title);
    expect(titles()).toEqual(expected);
    await tick();
    expect(titles()).toEqual(expected);
    await act(async () => view.rerender(visits('complete')));
    expect(screen.getByRole('button', { name: 'personalBrowserHistory' }).getAttribute('aria-expanded')).toBe('true');
    expect(titles()).toEqual(expected);
    expect(api.readPersonalBrowserImage).toHaveBeenCalledOnce();
  });

  it('repairs overlapping pages while keeping distinct visits to the same URL', async () => {
    const { rows } = await start();
    rows.unshift(source(12));
    await click('personalResultMore');
    expect(titles()).toEqual(rows.map(row => row.title));
    expect(screen.queryByText('personalResultMore')).toBeNull();
  });

  it('shows a bare address once with the full visit time and a labelled history toggle', async () => {
    const { rows } = await start();
    rows.unshift({ ...source(12), title: 'https://rail.example.org/map', url: 'https://rail.example.org/map' });
    await tick();
    const address = screen.getByText(rows[0].url);
    expect(address.closest('a')).toBeNull();
    const time = screen.getByTestId('personal-browser-visit').querySelector('time');
    expect(time?.dateTime).toBe(rows[0].createdAt);
    expect(time?.getAttribute('aria-label')).toContain('2026');
    const control = screen.getByRole('button', { name: 'personalBrowserHistory' });
    const history = document.getElementById(control.getAttribute('aria-controls') || '');
    expect(history?.contains(screen.getByText(rows[1].title))).toBe(true);
  });

  it.each([['poll', 401], ['page', 403], ['image', 403]] as const)(
    'clears private sources and stops polling after a denied %s (%i)', async (request, status) => {
      const { rows } = await start();
      const denial = Object.assign(new Error('Denied'), { status });
      if (request === 'image') {
        rows.unshift(source(12));
        api.readPersonalBrowserImage.mockRejectedValueOnce(denial);
      } else api.readPersonalBrowserObservations.mockRejectedValueOnce(denial);
      if (request === 'page') await click('personalResultMore');
      else await tick();
      expect(screen.queryByText(visit.url)).toBeNull();
      expect(screen.queryByText(/Stop \(/)).toBeNull();
      expect(screen.queryByRole('img')).toBeNull();
      expect(screen.queryByText('personalBrowserTakeControl')).toBeNull();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:private-screenshot');
      api.readPersonalBrowserObservations.mockClear();
      await tick();
      expect(api.readPersonalBrowserObservations).not.toHaveBeenCalled();
    },
  );

  it('preserves the last page and preview through a temporary failure and recovers on the next poll', async () => {
    const { rows } = await start();
    await click('personalResultMore');
    api.readPersonalBrowserObservations.mockRejectedValueOnce(Object.assign(new Error('Offline'), { status: 503 }));
    await tick();
    expect(titles()).toEqual(rows.map(row => row.title));
    expect(screen.getByAltText(rows[0].title)).toBeTruthy();
    rows.unshift(source(12));
    await tick();
    expect(titles()).toEqual(rows.map(row => row.title));
  });

  it('skips hidden and overlapping polls and ignores the stale reply after the final refresh', async () => {
    const { view, rows } = await start();
    api.readPersonalBrowserObservations.mockClear();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await tick();
    expect(api.readPersonalBrowserObservations).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    let finish!: () => void;
    api.readPersonalBrowserObservations.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ observations: [visit], total: 1 });
    }));
    await tick();
    await tick();
    expect(api.readPersonalBrowserObservations).toHaveBeenCalledOnce();
    rows.unshift(source(12));
    await act(async () => view.rerender(visits('complete')));
    await act(async () => finish());
    expect(screen.getByAltText(rows[0].title)).toBeTruthy();
    api.readPersonalBrowserObservations.mockClear();
    await tick();
    expect(api.readPersonalBrowserObservations).not.toHaveBeenCalled();
  });
});

describe('personal browser view', () => {
  it('keeps the source without offering control when its browser is gone', async () => {
    api.readPersonalBrowserObservations.mockResolvedValue({ observations: [{ ...visit, browserRoomId: undefined, sessionId: undefined }], total: 1 });
    api.readPersonalBrowserImage.mockResolvedValue(new Blob(['image']));
    render(<PersonalAgentBrowserVisits clientId="owner" turn={turn} canInteract />);
    await screen.findByAltText(visit.title);
    expect(screen.getByText(visit.url)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'personalBrowserTakeControl' })).toBeNull();
    expect(api.takePersonalBrowserControl).not.toHaveBeenCalled();
  });

  it('takes control in the linked browser room when it differs from the task', async () => {
    setupControl();
    api.readPersonalBrowserObservations.mockResolvedValue({ observations: [{ ...visit, browserRoomId: 'independent' }], total: 1 });
    api.readPersonalBrowserImage.mockResolvedValue(new Blob(['image']));
    render(<PersonalAgentBrowserVisits clientId="owner" turn={turn} canInteract />);
    fireEvent.click(await screen.findByRole('button', { name: 'personalBrowserTakeControl' }));
    await screen.findByText('Current page');
    expect(api.takePersonalBrowserControl).toHaveBeenCalledWith('owner', 'independent');
  });

  it('hydrates the original source image on replay and labels live takeover with the current page', async () => {
    setupControl(); api.readPersonalBrowserObservations.mockResolvedValue({ observations: [visit], total: 1 }); api.readPersonalBrowserImage.mockResolvedValue(new Blob(['image']));
    render(<PersonalAgentBrowserVisits clientId="owner" turn={turn} canInteract />);
    await screen.findByText(visit.url); await screen.findByAltText('Original source');
    expect(api.readPersonalBrowserObservations).toHaveBeenCalledWith('owner', 'room', 'turn');
    expect(api.readPersonalBrowserImage).toHaveBeenCalledWith('owner', 'visit');
    fireEvent.click(screen.getByRole('button', { name: 'personalBrowserTakeControl' }));
    await screen.findByText('Current page'); expect(screen.getByLabelText('personalBrowserAddress')).toHaveProperty('value', frame.session.url);
    expect(screen.getByText(visit.url)).toBeTruthy(); expect(api.actInPersonalBrowser).toHaveBeenCalledWith('owner', 'room', held, { action: 'read' });
  });
  it('retains typed text after failure and waits for actual control release before returning to chat', async () => {
    setupControl(); const closed = vi.fn();
    render(<PersonalAgentBrowserControl clientId="owner" roomId="room" isOpen onClose={closed} />);
    await screen.findByText('Current page');
    const input = screen.getByLabelText('personalBrowserText');
    api.actInPersonalBrowser.mockRejectedValueOnce(new Error('Action did not finish'));
    fireEvent.change(input, { target: { value: 'Text still here' } });
    fireEvent.click(screen.getByRole('button', { name: 'personalBrowserInsertText' }));
    expect(api.actInPersonalBrowser).toHaveBeenLastCalledWith('owner', 'room', held, { action: 'text', text: 'Text still here' });
    await screen.findByText('Action did not finish'); expect(input).toHaveProperty('value', 'Text still here');
    let release!: () => void;
    api.releasePersonalBrowserControl.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ released: true }); }));
    fireEvent.click(screen.getByRole('button', { name: 'personalBrowserReturn' }));
    await waitFor(() => expect(api.releasePersonalBrowserControl).toHaveBeenCalledWith('owner', 'room', held));
    expect(closed).not.toHaveBeenCalled(); release(); await waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });
  it('drops source cards and stops fetching when room access is lost', async () => {
    api.readPersonalBrowserObservations.mockResolvedValue({ observations: [visit], total: 1 }); api.readPersonalBrowserImage.mockResolvedValue(new Blob(['image']));
    const view = render(<PersonalAgentBrowserVisits clientId="owner" turn={turn} canInteract />);
    await screen.findByText(visit.url); api.readPersonalBrowserObservations.mockClear();
    view.rerender(<PersonalAgentBrowserVisits clientId="owner" turn={turn} canInteract={false} />);
    await waitFor(() => expect(screen.queryByTestId('personal-browser-visit')).toBeNull());
    expect(api.readPersonalBrowserObservations).not.toHaveBeenCalled();
  });
  it('releases a control grant arriving after its view has closed', async () => {
    let grant!: () => void;
    api.takePersonalBrowserControl.mockImplementationOnce(() => new Promise(resolve => { grant = () => resolve({ control: held }); }));
    api.releasePersonalBrowserControl.mockResolvedValue({ released: true });
    const view = render(<PersonalAgentBrowserControl clientId="owner" roomId="room" isOpen onClose={() => {}} />);
    view.unmount(); grant(); await waitFor(() => expect(api.releasePersonalBrowserControl).toHaveBeenCalledWith('owner', 'room', held));
    expect(api.actInPersonalBrowser).not.toHaveBeenCalled();
  });
  it('stops on lost control and reads a fresh screen before enabling input without replaying a submission or navigation', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    setupControl();
    await act(async () => { render(<PersonalAgentBrowserControl clientId="owner" roomId="room" initialUrl={visit.url} isOpen onClose={() => {}} />); });
    const enter = () => screen.getByRole('button', { name: 'Enter' });
    api.actInPersonalBrowser.mockRejectedValueOnce(Object.assign(new Error('Expired'), { status: 409 }));
    await act(async () => { fireEvent.click(enter()); });
    expect(screen.queryByAltText('personalBrowserLivePage')).toBeNull();
    expect(enter()).toHaveProperty('disabled', true);
    await act(async () => { vi.advanceTimersByTime(10000); });
    expect(api.actInPersonalBrowser).toHaveBeenCalledTimes(2);

    const newControl = { id: 'new', fence: 8 };
    api.takePersonalBrowserControl.mockResolvedValueOnce({ control: newControl });
    let showPage!: () => void;
    api.actInPersonalBrowser.mockReturnValueOnce(new Promise(resolve => { showPage = () => resolve(frame); }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'personalBrowserTakeControl' })); });
    expect(api.actInPersonalBrowser).toHaveBeenLastCalledWith('owner', 'room', newControl, { action: 'read' });
    expect(enter()).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('personalBrowserAddress')).toHaveProperty('disabled', true);
    await act(async () => { showPage(); });
    expect(enter()).toHaveProperty('disabled', false);
    expect(api.actInPersonalBrowser.mock.calls.map(call => call[3].action)).toEqual(['open', 'key', 'read']);
  });
  it('freezes when hidden and drops a delayed poll and its queued input after resuming with an expired lease', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    setupControl();
    await act(async () => { render(<PersonalAgentBrowserControl clientId="owner" roomId="room" isOpen onClose={() => {}} />); });
    let finishPoll!: () => void;
    api.actInPersonalBrowser.mockReturnValueOnce(new Promise(resolve => { finishPoll = () => resolve(frame); }));
    await act(async () => { vi.advanceTimersByTime(2500); });
    fireEvent.click(screen.getByRole('button', { name: 'Enter' }));
    hidden.mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(screen.queryByAltText('personalBrowserLivePage')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(100000); });
    expect(api.actInPersonalBrowser).toHaveBeenCalledTimes(2);

    hidden.mockReturnValue(false);
    api.actInPersonalBrowser.mockRejectedValueOnce(Object.assign(new Error('Expired'), { status: 409 }));
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(api.actInPersonalBrowser).toHaveBeenCalledTimes(3);
    await act(async () => { finishPoll(); });
    expect(screen.queryByAltText('personalBrowserLivePage')).toBeNull();
    expect(screen.getByRole('button', { name: 'personalBrowserTakeControl' })).toBeTruthy();
    expect(api.actInPersonalBrowser.mock.calls.map(call => call[3].action)).toEqual(['read', 'read', 'read']);
  });
  it('keeps the same lease on a temporary network error and retries only the screen read', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    setupControl();
    await act(async () => { render(<PersonalAgentBrowserControl clientId="owner" roomId="room" isOpen onClose={() => {}} />); });
    api.actInPersonalBrowser.mockRejectedValueOnce(new TypeError('Network unavailable'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enter' })); });
    expect(screen.getByText('Network unavailable')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'personalBrowserTakeControl' })).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2500); });
    expect(screen.getByAltText('personalBrowserLivePage')).toBeTruthy();
    expect(api.takePersonalBrowserControl).toHaveBeenCalledOnce();
    expect(api.actInPersonalBrowser.mock.calls.map(call => call[3].action)).toEqual(['read', 'key', 'read']);
  });
  it('does not carry a delayed response or an unsent action across accounts', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    setupControl();
    const dialog = (owner: string) => <PersonalAgentBrowserControl clientId={owner} roomId="room" isOpen onClose={() => {}} />;
    const view = render(dialog('owner'));
    await screen.findByText('Current page');
    let finishPoll!: () => void;
    api.actInPersonalBrowser.mockReturnValueOnce(new Promise(resolve => { finishPoll = () => resolve(frame); }));
    await act(async () => { vi.advanceTimersByTime(2500); });
    const input = screen.getByLabelText('personalBrowserText');
    fireEvent.change(input, { target: { value: 'Unsent' } });
    fireEvent.submit(input.closest('form')!);
    api.takePersonalBrowserControl.mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404 }));
    await act(async () => { view.rerender(dialog('other')); });
    await act(async () => { finishPoll(); });
    expect(api.releasePersonalBrowserControl).toHaveBeenCalledWith('owner', 'room', held);
    expect(api.actInPersonalBrowser).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Not found')).toBeTruthy();
    expect(screen.getByLabelText('personalBrowserText')).toHaveProperty('value', '');
    expect(screen.queryByAltText('personalBrowserLivePage')).toBeNull();
  });
});
