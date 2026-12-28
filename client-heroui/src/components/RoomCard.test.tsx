// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Room } from '../utils/types';
import { RoomCard } from './RoomCard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

const room: Room = {
  id: 'room-1',
  name: 'Test Room',
  description: '',
  createdAt: '2026-05-04T00:00:00.000Z',
  creatorId: 'client-1',
};

vi.mock('@iconify/react', () => ({Icon: () => null}));

const renderRoomCard = (roomOverride: Room = room) => {
  const props = {
    room: roomOverride,
    clientId: 'client-1',
    copiedRoomId: null,
    copiedLinkId: null,
    onSelect: vi.fn(),
    onCopyRoomId: vi.fn(),
    onCopyRoomLink: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
  };

  render(<RoomCard {...props} />);
  return props;
};

describe('RoomCard', () => {
  afterEach(() => {
    cleanup();
  });

  it('selects the room when the card is pressed', () => {
    const props = renderRoomCard();
    const card = screen.getByText('Test Room').closest('button');

    expect(card).not.toBeNull();
    expect(screen.getByTestId('room-card').className).not.toContain('rounded-');
    expect(card!.className).toContain('rounded-md');
    fireEvent.click(card!);

    expect(props.onSelect).toHaveBeenCalledWith(room);
  });

  it('keeps secondary room actions in one menu without selecting the room', async () => {
    const props = renderRoomCard();

    const openMenu = () => fireEvent.click(screen.getByLabelText('moreActions Test Room'));

    openMenu();
    const menu = await screen.findByRole('menu');
    expect(menu.querySelectorAll('[role="menuitem"] svg[aria-hidden="true"]')).toHaveLength(4);
    fireEvent.click(await screen.findByText('copyRoomId'));
    await waitFor(() => expect(screen.queryByText('share')).toBeNull());
    openMenu();
    fireEvent.click(await screen.findByText('share'));
    await waitFor(() => expect(screen.queryByText('editRoomName')).toBeNull());
    openMenu();
    fireEvent.click(await screen.findByText('editRoomName'));
    await waitFor(() => expect(screen.queryByText('deleteRoom')).toBeNull());
    openMenu();
    fireEvent.click(await screen.findByText('deleteRoom'));

    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onCopyRoomId).toHaveBeenCalledWith('room-1');
    expect(props.onCopyRoomLink).toHaveBeenCalledWith('room-1');
    expect(props.onRename).toHaveBeenCalledWith(room);
    expect(props.onDelete).toHaveBeenCalledWith(room);
  });

  it('shows the complete room ID', () => {
    renderRoomCard({
      ...room,
      id: 'nZDcDhQE1234567890',
    });

    expect(screen.getByText('nZDcDhQE1234567890')).toBeTruthy();
  });

  it('keeps the named room action separate from the limited member menu', async () => {
    const memberRoom = { ...room, name: '长房间名字ABCDEFGHIJKLM', creatorId: 'another-owner', hasPassword: true };
    const props = renderRoomCard(memberRoom);
    const open = screen.getByRole('heading', { name: memberRoom.name }).closest('button')!;
    expect(open.contains(screen.getByText('passwordProtected'))).toBe(true);
    open.focus();
    expect(document.activeElement).toBe(open);
    const menu = screen.getByRole('button', { name: 'moreActions ' + memberRoom.name });
    expect(open.contains(menu)).toBe(false);
    expect(menu.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    expect(screen.getByTitle('passwordProtected').querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    fireEvent.click(menu);
    await screen.findByText('copyRoomId');
    expect(screen.queryByText('editRoomName')).toBeNull();
    expect(screen.queryByText('deleteRoom')).toBeNull();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it('distinguishes code-agent rooms by icon without status badges', () => {
    renderRoomCard({
      ...room,
      type: 'codeAgent',
      sandboxStatus: 'ready',
      codeAgentStatus: 'running',
    });

    expect(screen.getByTitle('codeAgentRoomType').querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    expect(screen.queryByText('codeAgentRoomType')).toBeNull();
    expect(screen.queryByText('sandboxStatusReady')).toBeNull();
    expect(screen.queryByText('codeAgentStatusRunning')).toBeNull();
    expect(screen.getByRole('button', { name: 'moreActions Test Room' }).className).toContain('rounded-lg');
  });
});
