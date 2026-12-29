// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomCreateModal } from './RoomCreateModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

const renderModal = (
  isCodeAgentEnabled: boolean,
  overrides: Partial<ComponentProps<typeof RoomCreateModal>> = {},
) => {
  const props = {
    isOpen: true,
    onClose: vi.fn(),
    roomName: 'New room',
    roomDescription: '',
    roomType: 'chat' as const,
    nameError: null,
    createError: null,
    isCreating: false,
    isCodeAgentEnabled,
    onRoomNameChange: vi.fn(),
    onRoomDescriptionChange: vi.fn(),
    onRoomTypeChange: vi.fn(),
    onCreate: vi.fn(),
    ...overrides,
  };

  const { rerender } = render(<RoomCreateModal {...props} />);
  return { ...props, rerender };
};

describe('RoomCreateModal', () => {
  afterEach(() => {
    cleanup();
  });

  it('hides code-agent room creation when the feature is disabled', () => {
    renderModal(false);

    expect(screen.getByRole('radio', { name: /chatRoomType/ })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /codeAgentRoomType/ })).toBeNull();
  });

  it('shows and selects code-agent room creation when the feature is enabled', () => {
    const props = renderModal(true);

    fireEvent.click(screen.getByRole('radio', { name: /codeAgentRoomType/ }));

    expect(props.onRoomTypeChange).toHaveBeenCalledWith('codeAgent');
  });

  it('uses a full-height mobile modal shell', () => {
    renderModal(true);

    const dialog = screen.getByRole('dialog');

    expect(dialog.className).toContain('h-[var(--app-height,100dvh)]');
    expect(dialog.className).toContain('max-h-[var(--app-height,100dvh)]');
    expect(dialog.className).toContain('rounded-none');
    expect(dialog.className).toContain('sm:max-w-lg');
  });

  it.each(['Close', 'Escape', 'backdrop', 'cancel'])('prevents %s while creating and allows it after failure', action => {
    const { rerender, ...props } = renderModal(false);
    const dismiss = () => {
      const dialog = screen.getByRole('dialog');
      if (action === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' });
      else if (action === 'backdrop') fireEvent.click(dialog.closest('[data-slot="wrapper"]')!.previousElementSibling!);
      else fireEvent.click(screen.getByRole('button', { name: action }));
    };
    fireEvent.click(screen.getByRole('button', { name: 'create' }));
    expect(props.onCreate).toHaveBeenCalledOnce();
    rerender(<RoomCreateModal {...props} isCreating />);
    if (action === 'Close') expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    else dismiss();
    expect(props.onClose).not.toHaveBeenCalled();

    rerender(<RoomCreateModal {...props} createError="Try again" />);
    expect(screen.getByRole('alert').textContent).toBe('Try again');
    fireEvent.change(screen.getByRole('textbox', { name: 'roomName' }), { target: { value: 'Another name' } });
    expect(props.onRoomNameChange).toHaveBeenCalledWith('Another name');
    dismiss();
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it('gives each text field one visible-label accessible name', () => {
    renderModal(true);

    const roomNameInput = screen.getByRole('textbox', { name: 'roomName' });
    const descriptionInput = screen.getByRole('textbox', { name: 'description (optional)' });
    const passwordInput = document.querySelector<HTMLInputElement>('input[autocomplete="new-password"]');

    expect(roomNameInput).toBeTruthy();
    expect(descriptionInput).toBeTruthy();
    expect(passwordInput).toBeTruthy();
    passwordInput!.type = 'text';
    expect(screen.getByRole('textbox', { name: 'password (optional)' })).toBe(passwordInput);
  });

  it('prevents overlong room names before submit', () => {
    const props = renderModal(true, { roomName: 'x'.repeat(21) });

    const roomNameInput = screen.getByRole('textbox', { name: 'roomName' }) as HTMLInputElement;
    const createButton = screen.getByRole('button', { name: 'create' }) as HTMLButtonElement;

    expect(roomNameInput.maxLength).toBe(20);
    expect(roomNameInput.getAttribute('aria-invalid')).toBe('true');
    expect(createButton.disabled).toBe(true);
    fireEvent.click(createButton);
    expect(props.onCreate).not.toHaveBeenCalled();
  });
});
