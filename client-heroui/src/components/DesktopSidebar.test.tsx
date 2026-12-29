// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, screen, type RenderOptions } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Room } from '../utils/types';
import { DesktopSidebar } from './DesktopSidebar';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@heroui/react', () => ({
  Avatar: ({ name }: { name?: string }) => <div data-testid="avatar">{name}</div>,
  Button: ({
    children,
    onPress,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { onPress?: () => void }) => (
    <button type="button" onClick={onPress} {...props}>
      {children}
    </button>
  ),
  Dropdown: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement> & { isInvalid?: boolean; errorMessage?: string }) => (
    <>
      <input aria-label={props['aria-label']} value={props.value} onChange={props.onChange} onKeyDown={props.onKeyDown}
        onCompositionStart={props.onCompositionStart} onCompositionEnd={props.onCompositionEnd}/>
      {props.isInvalid && <span role="alert">{props.errorMessage}</span>}
    </>
  ),
  Modal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ModalBody: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ModalContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ModalFooter: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ModalHeader: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('./HoverTooltip', () => ({
  HoverTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('./RoomCreateModal', () => ({
  RoomCreateModal: () => null,
}));

vi.mock('./RoomRenameModal', () => ({
  RoomRenameModal: () => null,
}));

vi.mock('../utils/socket', () => ({
  createRoom: vi.fn(),
}));

const codeAgentRoom: Room = {
  id: 'code-agent-room',
  name: 'Code Agent Room',
  creatorId: 'client-1',
  createdAt: '2026-05-26T00:00:00.000Z',
  type: 'codeAgent',
};

const renderSidebar = (
  currentRoom: Room | null,
  options?: RenderOptions,
  propOverrides: Partial<React.ComponentProps<typeof DesktopSidebar>> = {},
) => render(
  <>
    <DesktopSidebar
      clientId="client-1"
      username="User"
      view="chat"
      setView={vi.fn()}
      rooms={[]}
      savedRooms={[]}
      currentRoom={currentRoom}
      i18n={{ language: 'en' }}
      changeLanguage={vi.fn()}
      toggleTheme={vi.fn()}
      isDark={false}
      handleCopyToClipboard={vi.fn()}
      onRoomSelect={vi.fn()}
      onRoomSelectById={vi.fn()}
      onDeleteRoom={vi.fn()}
      onUnsaveRoom={vi.fn()}
      onRenameRoom={vi.fn()}
      isCodeAgentEnabled
      {...propOverrides}
    />
    <div
      data-code-agent-workspace-layout="true"
      data-code-agent-files-collapsed="false"
      style={{ ['--code-agent-files-width' as string]: '760px' }}
    >
      <aside data-code-agent-files-panel="true" />
    </div>
  </>,
  options,
);

const dispatchPointer = (
  target: EventTarget,
  type: string,
  values: { pointerId: number; clientX: number; buttons: number; button?: number },
) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: values.pointerId },
    clientX: { value: values.clientX },
    buttons: { value: values.buttons },
    button: { value: values.button ?? 0 },
  });
  target.dispatchEvent(event);
};

describe('DesktopSidebar', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('reconstrains a persisted sidebar width when entering a code-agent room', () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1600,
    });
    localStorage.setItem('roomtalk.desktopSidebar.width', '1120');

    const host = document.createElement('div');
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
      width: 1600,
      height: 900,
      top: 0,
      right: 1600,
      bottom: 900,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    document.body.appendChild(host);

    renderSidebar(codeAgentRoom, { container: host });

    const sidebar = screen.getByLabelText('resizeSidebar').closest('aside') as HTMLElement;
    const workspaceLayout = document.querySelector<HTMLElement>('[data-code-agent-workspace-layout="true"]');

    expect(sidebar.style.getPropertyValue('--desktop-sidebar-width')).toBe('360px');
    expect(sidebar.style.getPropertyValue('--desktop-sidebar-max-width')).toBe('360px');
    expect(localStorage.getItem('roomtalk.desktopSidebar.width')).toBe('360');
    expect(workspaceLayout?.style.getPropertyValue('--code-agent-files-width')).toBe('760px');
  });

  it('resizes the left sidebar without consuming the code-agent chat pane', () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1600,
    });

    const host = document.createElement('div');
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
      width: 1600,
      height: 900,
      top: 0,
      right: 1600,
      bottom: 900,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    document.body.appendChild(host);

    renderSidebar(codeAgentRoom, { container: host });

    const resizeHandle = screen.getByLabelText('resizeSidebar');
    const sidebar = resizeHandle.closest('aside') as HTMLElement;
    const workspaceLayout = document.querySelector<HTMLElement>('[data-code-agent-workspace-layout="true"]');

    dispatchPointer(resizeHandle, 'pointerdown', { pointerId: 9, clientX: 320, buttons: 1 });
    dispatchPointer(window, 'pointermove', { pointerId: 9, clientX: 1600, buttons: 1 });
    dispatchPointer(window, 'pointerup', { pointerId: 9, clientX: 1600, buttons: 0 });

    expect(sidebar.style.getPropertyValue('--desktop-sidebar-width')).toBe('760px');
    expect(sidebar.style.maxWidth).toBe('var(--desktop-sidebar-max-width, calc(100% - 480px))');
    expect(sidebar.style.getPropertyValue('--desktop-sidebar-max-width')).toBe('760px');
    expect(localStorage.getItem('roomtalk.desktopSidebar.width')).toBe('760');
    expect(workspaceLayout?.style.getPropertyValue('--code-agent-files-width')).toBe('360px');
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');
  });

  it('keeps the desktop sidebar resize affordance visual separate from the hitbox', () => {
    renderSidebar(codeAgentRoom);

    const resizeHandle = screen.getByLabelText('resizeSidebar');
    expect(resizeHandle.className).toContain('w-8');
    expect(resizeHandle.className).not.toContain('hover:bg');
    const highlight = resizeHandle.querySelector('[data-code-agent-resize-highlight="desktop-sidebar"]');
    expect(highlight?.className).toContain('w-0.5');
    expect(highlight?.className).toContain('ml-px');
    expect(highlight?.className).toContain('z-50');
  });

  it('preserves the compact collapsed sidebar and its accessible expand control', () => {
    renderSidebar(null, undefined, {
      rooms: [codeAgentRoom],
      savedRooms: [{ ...codeAgentRoom, id: 'saved', name: 'Saved room' }],
    });

    const sidebar = screen.getByLabelText('resizeSidebar').closest('aside') as HTMLElement;
    fireEvent.click(screen.getByRole('button', { name: 'collapseSidebar' }));

    expect(sidebar.style.width).toBe('72px');
    for (const name of [
      'expandSidebar', 'createRoomFromSidebar', 'expandSidebarToJoinRoom',
      'room: Code Agent Room', 'room: Saved room', 'copyUserId client-1', 'settings', 'switchToDarkMode',
    ]) {
      expect(screen.getByRole('button', { name }).querySelector('svg[aria-hidden="true"]'), name).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'personalAgent' }).textContent).toContain('🦊');
  });

  it('leaves creation and joining to the room list and keeps room actions visible', () => {
    renderSidebar(null, undefined, { view: 'rooms', rooms: [codeAgentRoom] });
    expect(screen.queryByLabelText('createRoomFromSidebar')).toBeNull();
    expect(screen.queryByLabelText('enterRoomIdInSidebar')).toBeNull();
    expect(screen.getByLabelText('moreActions Code Agent Room').querySelector('svg')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'collapseSidebar' }));
    expect(screen.queryByLabelText('createRoomFromSidebar')).toBeNull();
    expect(screen.queryByLabelText('expandSidebarToJoinRoom')).toBeNull();
  });

  it('keeps a partially entered room ID after collapsing and reopening the sidebar', () => {
    const onRoomSelectById = vi.fn();
    renderSidebar(null, undefined, { onRoomSelectById });
    fireEvent.change(screen.getByLabelText('enterRoomIdInSidebar'), { target: { value: '  weekend  ' } });
    fireEvent.click(screen.getByLabelText('collapseSidebar'));
    fireEvent.click(screen.getByLabelText('expandSidebarToJoinRoom'));
    fireEvent.keyDown(screen.getByLabelText('enterRoomIdInSidebar'), { key: 'Enter' });
    expect(onRoomSelectById).toHaveBeenCalledExactlyOnceWith('weekend', expect.objectContaining({ shared: false }));
    expect((screen.getByLabelText('enterRoomIdInSidebar') as HTMLInputElement).value).toBe('  weekend  ');
  });

  it('recognizes local share URLs without submitting an IME confirmation', () => {
    const onRoomSelectById = vi.fn();
    renderSidebar(null, undefined, { onRoomSelectById });
    const input = screen.getByLabelText('enterRoomIdInSidebar');
    fireEvent.change(input, { target: { value: location.origin + location.pathname + '?room=weekend' } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onRoomSelectById).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('joinRoomFromSidebar'));
    expect(onRoomSelectById).toHaveBeenCalledExactlyOnceWith('weekend', expect.objectContaining({ shared: true }));
  });

  it('cannot clear a correction made after collapsing the sidebar during lookup', () => {
    const onRoomSelectById = vi.fn();
    renderSidebar(null, undefined, { onRoomSelectById });
    const input = screen.getByLabelText('enterRoomIdInSidebar');
    fireEvent.change(input, { target: { value: 'weekend' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const submission = onRoomSelectById.mock.calls[0][1];
    fireEvent.click(screen.getByLabelText('collapseSidebar'));
    fireEvent.click(screen.getByLabelText('expandSidebarToJoinRoom'));
    fireEvent.change(screen.getByLabelText('enterRoomIdInSidebar'), { target: { value: 'weekdays' } });
    expect(submission.isCurrent()).toBe(false);
    submission.clear();
    expect(screen.getByDisplayValue('weekdays')).toBeTruthy();
  });

  it('announces a modal task before opening room creation', () => {
    const onModalTaskStart = vi.fn();
    renderSidebar(null, undefined, { onModalTaskStart });

    fireEvent.click(screen.getByRole('button', { name: 'createRoomFromSidebar' }));

    expect(onModalTaskStart).toHaveBeenCalledTimes(1);
  });

  it('only shrinks the right file panel when the shell cannot fit the current three-column layout', () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1024,
    });
    localStorage.setItem('roomtalk.desktopSidebar.width', '760');

    const host = document.createElement('div');
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
      width: 1024,
      height: 900,
      top: 0,
      right: 1024,
      bottom: 900,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    document.body.appendChild(host);

    renderSidebar(codeAgentRoom, { container: host });

    const sidebar = screen.getByLabelText('resizeSidebar').closest('aside') as HTMLElement;
    const workspaceLayout = document.querySelector<HTMLElement>('[data-code-agent-workspace-layout="true"]');

    expect(sidebar.style.getPropertyValue('--desktop-sidebar-width')).toBe('240px');
    expect(sidebar.style.getPropertyValue('--desktop-sidebar-max-width')).toBe('240px');
    expect(localStorage.getItem('roomtalk.desktopSidebar.width')).toBe('240');
    expect(workspaceLayout?.style.getPropertyValue('--code-agent-files-width')).toBe('304px');
  });
});
