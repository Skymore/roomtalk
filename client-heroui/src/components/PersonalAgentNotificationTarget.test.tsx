import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAgentNotificationTarget } from './PersonalAgentNotificationTarget';

const api = vi.hoisted(() => ({
  readPersonalAgentNotificationTarget: vi.fn(), markPersonalAgentNotificationRead: vi.fn(),
  readPersonalAgentTask: vi.fn(),
}));
vi.mock('../utils/personalAgent', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/personalAgent')>(), ...api,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@iconify/react', () => ({ Icon: () => null }));
vi.mock('./PersonalAgentTaskArtifacts', () => ({ PersonalAgentTaskArtifacts: () => null }));
vi.mock('./PersonalAgentGoogleReview', () => ({ PersonalAgentGoogleReview: () => null }));
vi.mock('./MarkdownContent', () => ({ MarkdownContent: () => null }));

const callbacks = { onClose: vi.fn(), onConsumed: vi.fn(), showError: vi.fn() };
const target = (clientId = 'owner', notificationId = 'task:123') =>
  <PersonalAgentNotificationTarget {...callbacks} clientId={clientId} notificationId={notificationId} />;
const detail = {
  room: { id: 'room', personalAgentOwnerId: 'owner', name: 'Private task' },
  turns: [], messages: [], requests: [], actions: [], hasMore: false,
};

describe('personal notification target', () => {
  beforeEach(() => {
    localStorage.setItem('clientId', 'owner');
    vi.resetAllMocks();
    api.readPersonalAgentNotificationTarget.mockResolvedValue({ roomId: 'room' });
    api.readPersonalAgentTask.mockResolvedValue(detail);
    api.markPersonalAgentNotificationRead.mockResolvedValue({});
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.removeItem('clientId'); });

  it('only marks the verified task read once it is displayed and keeps it open on repeats', async () => {
    let finish!: (value: typeof detail) => void;
    api.readPersonalAgentTask.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = render(target());
    await waitFor(() => expect(api.readPersonalAgentTask).toHaveBeenCalled());
    expect(api.readPersonalAgentNotificationTarget).toHaveBeenCalledWith('owner', 'task:123');
    expect(callbacks.onConsumed).toHaveBeenCalledOnce();
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
    await act(async () => finish(detail));
    const title = await screen.findByText('Private task');
    expect(api.markPersonalAgentNotificationRead).toHaveBeenCalledWith('owner', 'task:123');
    view.rerender(target());
    expect(screen.getByText('Private task')).toBe(title);
    expect(api.readPersonalAgentNotificationTarget).toHaveBeenCalledOnce();
    expect(api.markPersonalAgentNotificationRead).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 404])('shows a common unavailable state for %i without reading a task', async status => {
    api.readPersonalAgentNotificationTarget.mockRejectedValueOnce({ status });
    render(target());
    fireEvent.click(await screen.findByText('close'));
    expect(screen.getByRole('alert').textContent).toBe('personalPendingUnavailable');
    expect(callbacks.onClose).toHaveBeenCalledOnce();
    expect(callbacks.onConsumed).toHaveBeenCalledOnce();
    expect(api.readPersonalAgentTask).not.toHaveBeenCalled();
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
  });

  it('ignores an earlier account resolving after a switch and never marks the wrong notification read', async () => {
    let finish!: (value: { roomId: string }) => void;
    api.readPersonalAgentNotificationTarget.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce({ status: 404 });
    const view = render(target());
    localStorage.setItem('clientId', 'other');
    view.rerender(target('other'));
    await screen.findByText('personalPendingUnavailable');
    await act(async () => finish({ roomId: 'private' }));
    expect(api.readPersonalAgentTask).not.toHaveBeenCalled();
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
  });

  it('waits for visibility and a fresh detail response before marking the notification read', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    render(target());
    await screen.findByText('Private task');
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
    api.readPersonalAgentTask.mockResolvedValueOnce({ ...detail });
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(api.markPersonalAgentNotificationRead).toHaveBeenCalledOnce());
    expect(api.readPersonalAgentTask).toHaveBeenCalledTimes(2);
  });

  it('keeps the current detail open if marking the notification read fails', async () => {
    api.markPersonalAgentNotificationRead.mockRejectedValueOnce(new Error('Offline'));
    render(target());
    await waitFor(() => expect(callbacks.showError).toHaveBeenCalledWith('personalNotificationsLoadFailed'));
    expect(screen.getByText('Private task')).toBeTruthy();
    expect(api.markPersonalAgentNotificationRead).toHaveBeenCalledOnce();
  });

  it('can retry a failed lookup but never marks a task deleted between lookup and display', async () => {
    api.readPersonalAgentNotificationTarget.mockRejectedValueOnce({ status: 503 });
    api.readPersonalAgentTask.mockRejectedValueOnce({ status: 404 });
    render(target());
    fireEvent.click(await screen.findByText('retry'));
    await screen.findByText('personalPendingUnavailable');
    expect(api.readPersonalAgentNotificationTarget).toHaveBeenCalledTimes(2);
    expect(api.markPersonalAgentNotificationRead).not.toHaveBeenCalled();
  });
});
