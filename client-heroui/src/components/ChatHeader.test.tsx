// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Room } from '../utils/types';
import { ChatHeader } from './ChatHeader';
import { getRoomMembers } from '../utils/socket';

const notificationMocks = vi.hoisted(() => ({
  getRoomNotificationsMuted: vi.fn(async () => false),
  setRoomNotificationsMuted: vi.fn(async (_roomId: string, muted: boolean) => muted),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@iconify/react', () => ({
  Icon: ({ icon, ...props }: React.HTMLAttributes<HTMLSpanElement> & { icon: string }) => (
    <span data-icon={icon} {...props} />
  ),
}));

vi.mock('../hooks/useIsTouchDevice', () => ({
  useIsTouchDevice: () => false,
}));

vi.mock('../utils/socket', () => ({
  getRoomMembers: vi.fn(async () => []),
}));

vi.mock('../utils/pushNotifications', () => ({
  getRoomNotificationsMuted: notificationMocks.getRoomNotificationsMuted,
  setRoomNotificationsMuted: notificationMocks.setRoomNotificationsMuted,
}));

vi.mock('./RoomSettingsModal', () => ({
  RoomSettingsModal: ({ onToggleRoomNotifications, isUpdatingRoomNotifications }: {
    onToggleRoomNotifications: () => void;
    isUpdatingRoomNotifications: boolean;
  }) => (
    <button disabled={isUpdatingRoomNotifications} onClick={onToggleRoomNotifications}>Toggle mute</button>
  ),
}));

vi.mock('./PostingScheduleDetails', () => ({
  PostingScheduleDetails: () => null,
}));

const room: Room = {
  id: 'room-1',
  name: 'Test room',
  creatorId: 'client-1',
  createdAt: '2026-09-22T00:00:00.000Z',
  type: 'chat',
};

const header = (currentRoom = room, showSuccess = vi.fn()) => (
  <ChatHeader
    currentRoom={currentRoom}
    showSuccess={showSuccess}
    memberCount={1}
    isRestoringRoom={false}
    isRoomSessionReady
    canUseRetainedRoomAccess
    ensureRoomSessionReady={vi.fn(async () => undefined)}
    onRetryRoomSession={vi.fn()}
    handleCopyToClipboard={vi.fn()}
    handleShareRoom={vi.fn()}
    handleToggleSave={vi.fn()}
    handleLeaveRoom={vi.fn()}
    isRoomSaved={() => false}
    setView={vi.fn()}
    clearRoomUrlParam={vi.fn()}
    handleClearChatMessages={vi.fn()}
    handleDeleteRoom={vi.fn()}
    handleRenameRoom={vi.fn(async () => undefined)}
    roomPermissions={null}
    clientId="client-1"
    onRoomUpdated={vi.fn()}
  />
);

describe('ChatHeader room notification indicator', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    notificationMocks.getRoomNotificationsMuted.mockReset();
  });

  it('keeps the member list and room ID accessible from the compact header', async () => {
    const copy = vi.fn();
    const { unmount } = render(React.cloneElement(header(), {
      handleCopyToClipboard: copy,
      roomTools: <button>Workspace files</button>,
    }));
    expect(screen.getByText('Workspace files').closest('header')).toBeTruthy();
    const members = screen.getByTestId('room-member-count');
    expect(members.textContent).toContain('roomOnlineCount');
    fireEvent.click(members);
    await waitFor(() => expect(getRoomMembers).toHaveBeenCalledWith(room.id));
    unmount();

    render(React.cloneElement(header(), { handleCopyToClipboard: copy }));
    fireEvent.click(screen.getByRole('button', { name: 'ariaLabelRoomActions' }));
    fireEvent.click(await screen.findByText('copyRoomId'));
    expect(copy).toHaveBeenCalledWith(room.id);
  });

  it('leaves clipboard feedback to the page instead of immediately marking a room ID as copied', async () => {
    const copy = vi.fn(() => new Promise<void>(() => {}));
    render(React.cloneElement(header(), { handleCopyToClipboard: copy }));
    const button = screen.getByRole('button', { name: 'clickToCopyRoomId' });
    await act(async () => { fireEvent.click(button); });
    expect(copy).toHaveBeenCalledExactlyOnceWith(room.id);
    expect(screen.queryByText('copied')).toBeNull();
    expect(button.querySelector('[data-icon="lucide:check"]')).toBeNull();
  });

  it('shows a muted icon before the room name when room notifications are disabled', async () => {
    notificationMocks.getRoomNotificationsMuted.mockResolvedValueOnce(true);
    render(header());

    const title = screen.getByTestId('chat-room-title');
    const mutedIcon = await screen.findByTestId('room-notifications-muted-icon');

    expect(notificationMocks.getRoomNotificationsMuted).toHaveBeenCalledWith('room-1');
    expect(mutedIcon.getAttribute('aria-label')).toBe('roomNotificationsMuted');
    expect(mutedIcon.classList.contains('lucide-bell-off')).toBe(true);
    expect(title.firstElementChild).toBe(mutedIcon);
    expect(title.textContent).toContain('Test room');
  });

  it('does not show the icon when room notifications are enabled', async () => {
    render(header());

    await waitFor(() => expect(notificationMocks.getRoomNotificationsMuted).toHaveBeenCalledWith('room-1'));
    expect(screen.queryByTestId('room-notifications-muted-icon')).toBeNull();
  });

  it('retries a failed mute read without writing an assumed preference', async () => {
    notificationMocks.getRoomNotificationsMuted.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(true);
    render(header());
    const toggle = screen.getByRole('button', { name: 'Toggle mute' }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    await act(async () => { fireEvent.click(toggle); });
    expect(notificationMocks.setRoomNotificationsMuted).not.toHaveBeenCalled();
    expect(notificationMocks.getRoomNotificationsMuted).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('room-notifications-muted-icon')).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() => expect(notificationMocks.setRoomNotificationsMuted).toHaveBeenCalledWith(room.id, false));
  });

  it('ignores a late mute confirmation from the previous room', async () => {
    let finish!: (muted: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    notificationMocks.setRoomNotificationsMuted.mockReturnValueOnce(pending);
    const showSuccess = vi.fn();
    const view = render(header(room, showSuccess));
    const toggle = screen.getByRole('button', { name: 'Toggle mute' }) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(notificationMocks.setRoomNotificationsMuted).toHaveBeenCalledWith(room.id, true));

    view.rerender(header({ ...room, id: 'room-2' }, showSuccess));
    await waitFor(() => expect(toggle.disabled).toBe(false));
    await act(async () => { finish(true); await pending; });
    expect(screen.queryByTestId('room-notifications-muted-icon')).toBeNull();
    expect(showSuccess).not.toHaveBeenCalled();
  });
});
