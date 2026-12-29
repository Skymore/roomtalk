// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../utils/i18n';
import { RoomJoinModal } from './RoomJoinModal';

const room = {
  id: 'archive', name: 'WeekendRailwayTravel', creatorId: 'owner',
  createdAt: '2026-12-28T12:00:00Z', hasPassword: true,
};
const password = () => screen.getByLabelText(i18n.t('password')) as HTMLInputElement;
const join = () => screen.getByRole('button', { name: i18n.t('join') }) as HTMLButtonElement;

describe('RoomJoinModal', () => {
  beforeEach(async () => { await i18n.changeLanguage('en'); });
  afterEach(cleanup);

  it.each(['en', 'zh', 'hi', 'ja', 'ko'])('shows the room once and confirms without credentials in %s', async language => {
    await i18n.changeLanguage(language);
    const confirm = vi.fn();
    render(<RoomJoinModal roomToJoin={room} requiresPassword={false} handleConfirmJoin={confirm} />);
    const dialog = screen.getByRole('dialog', { name: i18n.t('confirmJoinTitle') });
    expect(screen.getByText(room.name)).toBeTruthy();
    expect(dialog.textContent?.split(room.name)).toHaveLength(2);
    expect(screen.queryByLabelText(i18n.t('password'))).toBeNull();
    expect(screen.getByRole('button', { name: i18n.t('close') })).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('cancel') })).toBeTruthy();
    fireEvent.click(join());
    expect(confirm.mock.calls).toEqual([[true]]);
  });

  it.each(['submit', 'click'])('requires a nonblank password for a single form %s', method => {
    const confirm = vi.fn();
    render(<RoomJoinModal roomToJoin={{ ...room, hasPassword: false }} requiresPassword handleConfirmJoin={confirm} />);
    const field = password();
    expect(field.type).toBe('password');
    expect(field.placeholder).toBe('');
    expect(field.form).toBeTruthy();
    expect(join().form).toBe(field.form);
    expect(join().type).toBe('submit');
    expect(join().disabled).toBe(true);
    fireEvent.change(field, { target: { value: '   ' } });
    expect(join().disabled).toBe(true);
    fireEvent.submit(field.form!);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'test-code' } });
    if (method === 'submit') fireEvent.submit(field.form!);
    else fireEvent.click(join());
    expect(confirm.mock.calls).toEqual([[true, 'test-code']]);
  });

  it.each(['Cancel', 'Close', 'Escape'])('never joins on %s', async action => {
    const confirm = vi.fn();
    render(<RoomJoinModal roomToJoin={room} requiresPassword handleConfirmJoin={confirm} />);
    fireEvent.change(password(), { target: { value: 'unsent' } });
    if (action === 'Escape') fireEvent.keyDown(password(), { key: 'Escape', code: 'Escape' });
    else fireEvent.click(screen.getByRole('button', { name: action }));
    await waitFor(() => expect(confirm.mock.calls).toEqual([[false]]));
  });

  it('clears the password on rejection or room change and describes the error in the dialog', async () => {
    await i18n.changeLanguage('zh');
    const confirm = vi.fn();
    const { rerender } = render(<RoomJoinModal roomToJoin={room} requiresPassword handleConfirmJoin={confirm} />);
    fireEvent.change(password(), { target: { value: 'incorrect' } });
    fireEvent.click(join());
    rerender(<RoomJoinModal roomToJoin={room} requiresPassword passwordRejected handleConfirmJoin={confirm} />);
    expect(password().value).toBe('');
    expect(join().disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('密码不正确，请重试。');
    expect(password().getAttribute('aria-invalid')).toBe('true');
    const errorId = password().getAttribute('aria-describedby')!;
    expect(document.getElementById(errorId)?.textContent).toBe('密码不正确，请重试。');
    fireEvent.change(password(), { target: { value: 'another' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(password(), { target: { value: '' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(password(), { target: { value: 'another' } });
    rerender(<RoomJoinModal roomToJoin={{ ...room, id: 'other' }} requiresPassword handleConfirmJoin={confirm} />);
    expect(password().value).toBe('');
    expect(confirm.mock.calls).toEqual([[true, 'incorrect']]);
  });
});
