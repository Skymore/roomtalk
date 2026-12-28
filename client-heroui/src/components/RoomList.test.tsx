// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RoomList } from './RoomList';
import { SavedRoomList } from './SavedRoomList';
import { WelcomeView } from './WelcomeView';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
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

it('separates opening a saved room from confirming removal', () => {
  const room = {
    id: 'saved', name: 'Saved room', description: 'My notes', hasPassword: true,
    creatorId: 'owner', createdAt: '2026-01-01T00:00:00Z',
  };
  const props = { onRoomSelect: vi.fn(), onUnsaveRoom: vi.fn() };
  const { rerender } = render(<SavedRoomList {...props} rooms={[]} />);
  expect(screen.getByText('noSavedRooms')).toBeTruthy();
  expect(screen.queryByText('noSavedRoomsDescription')).toBeNull();
  rerender(<SavedRoomList {...props} rooms={[room]} />);
  expect(screen.queryByText('quickAccess')).toBeNull();
  expect(screen.getByText('passwordProtected')).toBeTruthy();
  fireEvent.click(screen.getByText(room.description));
  expect(props.onRoomSelect).toHaveBeenCalledWith(room);
  fireEvent.click(screen.getByRole('button', { name: 'unsave Saved room' }));
  const dialog = screen.getByRole('dialog');
  expect(props.onRoomSelect).toHaveBeenCalledOnce();
  expect(props.onUnsaveRoom).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'unsave' }));
  expect(props.onUnsaveRoom).toHaveBeenCalledWith(room.id);
});
