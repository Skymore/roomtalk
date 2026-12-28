// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RoomList } from './RoomList';
import { SavedRoomList } from './SavedRoomList';
import { WelcomeView } from './WelcomeView';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, data?: { roomName?: string }) => data?.roomName ? `${key} ${data.roomName}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@iconify/react', () => ({ Icon: () => null }));
vi.mock('../utils/socket', () => ({ createRoom: vi.fn() }));

afterEach(cleanup);

it('opens the room list directly from the welcome view', () => {
  const enter = vi.fn();
  render(<WelcomeView onEnterRooms={enter} />);
  expect(screen.getByRole('heading', { name: 'welcomeMessage' })).toBeTruthy();
  expect(screen.queryByText('welcomeDescription')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'browseRooms' }));
  expect(enter).toHaveBeenCalledOnce();
});

it('keeps keyboard join and creation available from the empty room list', () => {
  const props = {
    rooms: [], clientId: 'local', username: 'Ada', isCodeAgentEnabled: false,
    handleRenameRoom: vi.fn(), handleDeleteRoom: vi.fn(), onRoomSelect: vi.fn(), onRoomSelectById: vi.fn(),
  };
  const { rerender } = render(<RoomList {...props} isLoading />);
  expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');
  expect(screen.getByRole('status').querySelector('svg')).toBeTruthy();
  rerender(<RoomList {...props} />);
  expect(screen.queryByText('noRoomsDescription')).toBeNull();
  const input = screen.getByRole('textbox', { name: 'enterRoomId' });
  fireEvent.change(input, { target: { value: '  room-1  ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(props.onRoomSelectById).toHaveBeenCalledWith('room-1');
  expect((input as HTMLInputElement).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'create' }));
  expect(screen.getByRole('dialog', { name: 'createNewRoom' })).toBeTruthy();
});

it('names the room in the warning and does not delete or enter it on cancellation', async () => {
  const room = { id: 'room-1', name: 'Trip planning', creatorId: 'local', createdAt: '2026-01-01T00:00:00Z' };
  const props = {
    rooms: [room], clientId: 'local', username: 'Ada', isCodeAgentEnabled: false,
    handleRenameRoom: vi.fn(), handleDeleteRoom: vi.fn(), onRoomSelect: vi.fn(), onRoomSelectById: vi.fn(),
  };
  render(<RoomList {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'moreActions Trip planning' }));
  fireEvent.click(await screen.findByText('deleteRoom'));
  const dialog = await screen.findByRole('dialog', { name: 'confirmDeleteRoomTitle' });
  expect(within(dialog).getByText('confirmDeleteRoomDescription Trip planning')).toBeTruthy();
  expect(dialog.querySelector('header [aria-hidden="true"] svg')).toBeTruthy();
  expect(dialog.className).not.toContain('shadow-2xl');
  fireEvent.click(within(dialog).getByRole('button', { name: 'cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(props.handleDeleteRoom).not.toHaveBeenCalled();
  expect(props.onRoomSelect).not.toHaveBeenCalled();
});

it('separates opening a saved room from confirming removal', async () => {
  const room = {
    id: 'saved', name: 'Saved room', description: 'My notes', hasPassword: true,
    creatorId: 'owner', createdAt: '2026-01-01T00:00:00Z',
  };
  const props = { onRoomSelect: vi.fn(), onUnsaveRoom: vi.fn() };
  const { rerender } = render(<SavedRoomList {...props} rooms={[]} isLoading />);
  expect(screen.getByRole('status').querySelector('svg')).toBeTruthy();
  rerender(<SavedRoomList {...props} rooms={[]} />);
  expect(screen.getByText('noSavedRooms')).toBeTruthy();
  expect(screen.queryByText('noSavedRoomsDescription')).toBeNull();
  rerender(<SavedRoomList {...props} rooms={[room]} />);
  expect(screen.queryByText('quickAccess')).toBeNull();
  expect(screen.getByRole('listitem').className).not.toContain('rounded-');
  expect(screen.getByText('passwordProtected')).toBeTruthy();
  expect(screen.getByTitle('passwordProtected').querySelector('svg')).toBeTruthy();
  fireEvent.click(screen.getByText(room.description));
  expect(props.onRoomSelect).toHaveBeenCalledWith(room);
  const remove = screen.getByRole('button', { name: 'unsave Saved room' });
  expect(remove.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  fireEvent.click(remove);
  const confirm = screen.getByRole('dialog');
  expect(within(confirm).getByText('confirmUnsaveDescription Saved room')).toBeTruthy();
  expect(confirm.querySelector('header [aria-hidden="true"] svg')).toBeTruthy();
  fireEvent.click(within(confirm).getByRole('button', { name: 'cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(remove);
  const dialog = screen.getByRole('dialog');
  expect(props.onRoomSelect).toHaveBeenCalledOnce();
  expect(props.onUnsaveRoom).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'unsave' }));
  expect(props.onUnsaveRoom).toHaveBeenCalledWith(room.id);
});
