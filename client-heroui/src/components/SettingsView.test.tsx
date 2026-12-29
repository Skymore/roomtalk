// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsView } from './SettingsView';

const codexApiMock = vi.hoisted(() => ({
  getCodexConnectionStatus: vi.fn(),
  startCodexDeviceAuth: vi.fn(),
  cancelCodexDeviceAuth: vi.fn(),
  disconnectCodexConnection: vi.fn(),
}));
const githubApiMock = vi.hoisted(() => ({
  getGitHubConnectionStatus: vi.fn(),
  connectGitHub: vi.fn(),
  disconnectGitHub: vi.fn(),
}));
const accountApiMock = vi.hoisted(() => ({
  getAuthConfig: vi.fn(),
  getClientAccountStatus: vi.fn(),
  disconnectGoogleAccount: vi.fn(),
  loginWithClientPassword: vi.fn(),
  loginWithGoogleCredential: vi.fn(),
}));
const pushApiMock = vi.hoisted(() => ({
  getPushNotificationStatus: vi.fn(async () => 'server-disabled'),
  enablePushNotifications: vi.fn(),
  disablePushNotifications: vi.fn(),
  rebindExistingPushSubscription: vi.fn(async () => {}),
}));
const i18nMock = vi.hoisted(() => ({
  t: (key: string, values?: { length?: number }) =>
    key === 'usernameTooLong' ? `${key} ${values?.length}` : key,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: i18nMock.t,
  }),
}));

// Iconify resolves icons on a deferred timer. Keep this component test focused
// on SettingsView and prevent a late icon update after jsdom is torn down.
vi.mock('@iconify/react', () => ({
  Icon: ({ icon }: { icon: string }) => <span data-icon={icon} />,
}));

vi.mock('../utils/socket', () => ({
  getClientAuthStatus: vi.fn(async (clientId: string) => ({ clientId, hasPassword: false })),
  getAuthConfig: accountApiMock.getAuthConfig,
  getClientAccountStatus: accountApiMock.getClientAccountStatus,
  disconnectGoogleAccount: accountApiMock.disconnectGoogleAccount,
  loginWithClientPassword: accountApiMock.loginWithClientPassword,
  loginWithGoogleCredential: accountApiMock.loginWithGoogleCredential,
  setClientPassword: vi.fn(),
}));

vi.mock('../utils/pushNotifications', () => pushApiMock);

vi.mock('../utils/codexConnection', () => codexApiMock);
vi.mock('../utils/githubConnection', () => githubApiMock);

const baseProps = {
  clientId: 'client-1',
  username: 'Ada',
  handleSaveUsername: vi.fn(),
  handleCopyToClipboard: vi.fn(),
  isDark: false,
  setTheme: vi.fn(),
  i18n: { language: 'en' },
  changeLanguage: vi.fn(),
};

describe('SettingsView Codex connection controls', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal('open', vi.fn());
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'google-client-id');
    codexApiMock.getCodexConnectionStatus.mockResolvedValue({
      clientId: 'client-1',
      provider: 'codex',
      status: 'disconnected',
      authVersion: 0,
      createdAt: '',
      updatedAt: '',
      locked: false,
    });
    codexApiMock.startCodexDeviceAuth.mockResolvedValue({
      clientId: 'client-1',
      provider: 'codex',
      status: 'pending',
      authVersion: 1,
      deviceAuth: {
        url: 'https://auth.openai.com/codex/device',
        code: 'ABCD-EFGH',
        expiresAt: '2026-07-04T00:15:00.000Z',
      },
    });
    codexApiMock.cancelCodexDeviceAuth.mockResolvedValue({
      clientId: 'client-1',
      provider: 'codex',
      cancelled: true,
      status: {
        clientId: 'client-1',
        provider: 'codex',
        status: 'disconnected',
        authVersion: 1,
        createdAt: '',
        updatedAt: '',
        locked: false,
      },
    });
    githubApiMock.getGitHubConnectionStatus.mockResolvedValue({
      clientId: 'client-1',
      provider: 'github',
      status: 'disconnected',
      authVersion: 0,
      createdAt: '',
      updatedAt: '',
    });
    accountApiMock.getClientAccountStatus.mockResolvedValue({
      clientId: 'client-1',
      hasPassword: false,
      googleConfigured: false,
      account: null,
      roles: [],
      entitlement: null,
    });
    accountApiMock.getAuthConfig.mockResolvedValue({ googleConfigured: false });
    accountApiMock.disconnectGoogleAccount.mockResolvedValue({
      clientId: 'client-1',
      hasPassword: true,
      googleConfigured: true,
      account: {
        accountId: 'account-1',
        primaryClientId: 'client-1',
        provider: 'password',
        googleLinked: false,
      },
      roles: [],
      entitlement: null,
    });
    githubApiMock.connectGitHub.mockResolvedValue({
      clientId: 'client-1',
      provider: 'github',
      status: 'connected',
      authVersion: 1,
      createdAt: '2026-07-11T00:00:00.000Z',
      updatedAt: '2026-07-11T00:00:00.000Z',
      account: { id: 42, login: 'ada' },
    });
  });

  afterEach(() => {
    cleanup();
    pushApiMock.getPushNotificationStatus.mockReset();
    vi.unstubAllGlobals();
  });

  it('shows one notification explanation and one action', async () => {
    pushApiMock.getPushNotificationStatus.mockResolvedValueOnce('default');
    render(<SettingsView {...baseProps} />);

    await screen.findByText('notificationStatusOff');
    expect(screen.getAllByText('notificationHelp')).toHaveLength(1);
    expect(screen.queryByText('notificationIntroDescription')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'enableNotifications' })).toHaveLength(1);
  });

  it('keeps iOS setup steps next to the unavailable notification control', async () => {
    pushApiMock.getPushNotificationStatus.mockResolvedValueOnce('ios-install-required');
    render(<SettingsView {...baseProps} />);

    await screen.findByText('notificationStatusInstallRequired');
    expect(screen.getByText('notificationIOSInstallHelp')).toBeTruthy();
    expect(screen.queryByText('notificationInstallIntroDescription')).toBeNull();
    expect((screen.getByRole('button', { name: 'enableNotifications' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('identifies the selected appearance without relying on color', async () => {
    const { rerender } = render(<SettingsView {...baseProps} />);
    expect(screen.getByRole('button', { name: 'lightMode', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'darkMode', pressed: false }));
    expect(baseProps.setTheme).toHaveBeenCalledWith('dark');
    rerender(<SettingsView {...baseProps} isDark />);
    expect(screen.getByRole('button', { name: 'darkMode', pressed: true })).toBeTruthy();
    await screen.findByText('notificationStatusServerDisabled');
    expect(screen.queryByText('notificationHelp')).toBeNull();
  });

  it('keeps the enable error visible after refreshing status and clears it on success', async () => {
    pushApiMock.getPushNotificationStatus
      .mockResolvedValueOnce('default')
      .mockResolvedValueOnce('unsubscribed');
    pushApiMock.enablePushNotifications.mockRejectedValueOnce(new Error('Could not save subscription'));
    render(<SettingsView {...baseProps} />);

    await screen.findByText('notificationStatusOff');
    const enable = screen.getByRole('button', { name: 'enableNotifications' });
    await act(async () => { fireEvent.click(enable); });
    expect(pushApiMock.getPushNotificationStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toContain('Could not save subscription');
    pushApiMock.getPushNotificationStatus.mockResolvedValueOnce('subscribed');
    fireEvent.click(enable);
    expect(await screen.findByText('notificationStatusOn')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refreshes a changed browser permission when returning to settings', async () => {
    pushApiMock.getPushNotificationStatus.mockResolvedValueOnce('denied');
    render(<SettingsView {...baseProps} />);

    await screen.findByText('notificationStatusDenied');
    expect(screen.getByText('notificationDeniedHelp')).toBeTruthy();
    expect(document.visibilityState).toBe('visible');
    pushApiMock.getPushNotificationStatus.mockResolvedValueOnce('default');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.getByText('notificationStatusOff')).toBeTruthy();
    expect(screen.queryByText('notificationDeniedHelp')).toBeNull();
  });

  it('ignores a late permission read after a newer visibility refresh', async () => {
    let resolveInitial!: (status: string) => void;
    pushApiMock.getPushNotificationStatus.mockReturnValueOnce(new Promise(resolve => { resolveInitial = resolve; }));
    render(<SettingsView {...baseProps} />);

    pushApiMock.getPushNotificationStatus.mockResolvedValueOnce('subscribed');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { resolveInitial('denied'); });
    expect(screen.getByText('notificationStatusOn')).toBeTruthy();
  });

  it('can retry a failed notification status read from settings', async () => {
    pushApiMock.getPushNotificationStatus.mockRejectedValueOnce(new Error('Offline'));
    render(<SettingsView {...baseProps} />);

    expect(await screen.findByText('Offline')).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'retry' });
    pushApiMock.getPushNotificationStatus.mockResolvedValueOnce('subscribed');
    fireEvent.click(retry);
    expect(await screen.findByText('notificationStatusOn')).toBeTruthy();
    expect(screen.queryByText('Offline')).toBeNull();
  });

  it('hides Codex controls when the feature is disabled', () => {
    render(<SettingsView {...baseProps} isCodexConnectionsEnabled={false} />);

    expect(screen.queryByText('codexConnection')).toBeNull();
  });

  it('connects GitHub with a PAT and clears the token field', async () => {
    render(<SettingsView {...baseProps} isGitHubConnectionsEnabled />);

    const tokenInput = await screen.findByLabelText('githubToken');
    fireEvent.change(tokenInput, { target: { value: 'github_pat_test_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: 'connectGitHub' }));

    await waitFor(() => expect(githubApiMock.connectGitHub).toHaveBeenCalledWith(
      'client-1',
      'github_pat_test_secret_value'
    ));
    expect(await screen.findByText('@ada')).toBeTruthy();
    expect(screen.queryByLabelText('githubToken')).toBeNull();
  });

  it('links to a prefilled fine-grained GitHub token form', async () => {
    render(<SettingsView {...baseProps} isGitHubConnectionsEnabled />);

    const href = (await screen.findByText('githubCreateFineGrainedToken')).closest('a')?.getAttribute('href');
    expect(href).toContain('github.com/settings/personal-access-tokens/new');
    expect(href).toContain('administration=write');
    expect(href).toContain('contents=write');
    expect(href).toContain('pull_requests=write');
    expect(href).toContain('issues=write');
    expect(href).toContain('actions=write');
    expect(href).toContain('workflows=write');
    expect(href).toContain('statuses=read');
  });

  it('starts device auth and renders the login code', async () => {
    render(<SettingsView {...baseProps} isCodexConnectionsEnabled />);

    fireEvent.click(await screen.findByRole('button', { name: 'connectCodex' }));

    await waitFor(() => expect(codexApiMock.startCodexDeviceAuth).toHaveBeenCalledWith('client-1'));
    expect((await screen.findAllByText('ABCD-EFGH')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('codexDeviceCodeInstruction')).length).toBeGreaterThan(0);
    expect(screen.getByText('codexLoginTitle')).toBeTruthy();
    expect(screen.getByText('codexDeviceAuthorizationGuideTitle')).toBeTruthy();
    expect(screen.getByText('codexDeviceAuthorizationStepProfile')).toBeTruthy();
    expect(screen.getByText('codexDeviceAuthorizationStepSecurity')).toBeTruthy();
    expect(screen.getByText('codexDeviceAuthorizationStepReturn')).toBeTruthy();
    expect(screen.getByAltText('codexDeviceAuthorizationProfileAlt').getAttribute('src')).toBe('/help/codex-device-auth/profile-settings-redacted.png');
    expect(screen.getByAltText('codexDeviceAuthorizationSecurityAlt').getAttribute('src')).toBe('/help/codex-device-auth/security-and-login.png');
    expect(window.open).toHaveBeenCalledWith('https://auth.openai.com/codex/device', '_blank', 'noopener,noreferrer');
  });

  it('announces successful settings results once without an explicit live override', async () => {
    render(<SettingsView {...baseProps} isCodexConnectionsEnabled />);

    fireEvent.click(await screen.findByRole('button', { name: 'connectCodex' }));
    await screen.findByText('codexLoginTitle');
    fireEvent.click(screen.getAllByRole('button', { name: 'cancelCodexLogin' })[0]);

    const result = await screen.findByRole('status');
    expect(result.textContent).toBe('codexConnectionCancelled');
    expect(result.getAttribute('aria-atomic')).toBe('true');
    expect(result.hasAttribute('aria-live')).toBe(false);
  });

  it('announces settings errors once without an explicit live override', async () => {
    codexApiMock.startCodexDeviceAuth.mockRejectedValueOnce(new Error('codex failed'));
    render(<SettingsView {...baseProps} isCodexConnectionsEnabled />);

    fireEvent.click(await screen.findByRole('button', { name: 'connectCodex' }));

    const result = await screen.findByRole('alert');
    expect(result.textContent).toBe('codex failed');
    expect(result.getAttribute('aria-atomic')).toBe('true');
    expect(result.hasAttribute('aria-live')).toBe(false);
  });

  it('shows the connected Codex account summary', async () => {
    codexApiMock.getCodexConnectionStatus.mockResolvedValueOnce({
      clientId: 'client-1',
      provider: 'codex',
      status: 'connected',
      authVersion: 1,
      createdAt: '2026-07-04T00:00:00.000Z',
      updatedAt: '2026-07-04T00:00:00.000Z',
      locked: false,
      account: {
        email: 'ada@example.com',
        planType: 'pro',
      },
    });

    render(<SettingsView {...baseProps} isCodexConnectionsEnabled />);

    expect(await screen.findByText('ada@example.com')).toBeTruthy();
    expect(document.body.textContent).toContain('Pro');
    expect(screen.getByText('codexSignedInAs')).toBeTruthy();
  });

  it('cancels a pending Codex device auth session', async () => {
    render(<SettingsView {...baseProps} isCodexConnectionsEnabled />);

    fireEvent.click(await screen.findByRole('button', { name: 'connectCodex' }));
    await screen.findByText('codexLoginTitle');
    fireEvent.click(screen.getAllByRole('button', { name: 'cancelCodexLogin' })[0]);

    await waitFor(() => expect(codexApiMock.cancelCodexDeviceAuth).toHaveBeenCalledWith('client-1', 1));
    expect(await screen.findByText('codexConnectionCancelled')).toBeTruthy();
  });

  it('does not report a completed Codex connection as disconnected when cancellation loses the race', async () => {
    codexApiMock.cancelCodexDeviceAuth.mockResolvedValueOnce({
      clientId: 'client-1',
      provider: 'codex',
      cancelled: false,
      status: {
        clientId: 'client-1',
        provider: 'codex',
        status: 'connected',
        authVersion: 1,
        createdAt: '2026-07-04T00:00:00.000Z',
        updatedAt: '2026-07-04T00:00:00.000Z',
        locked: false,
      },
    });
    render(<SettingsView {...baseProps} isCodexConnectionsEnabled />);

    fireEvent.click(await screen.findByRole('button', { name: 'connectCodex' }));
    await screen.findByText('codexLoginTitle');
    fireEvent.click(screen.getAllByRole('button', { name: 'cancelCodexLogin' })[0]);

    await waitFor(() => expect(codexApiMock.cancelCodexDeviceAuth).toHaveBeenCalledWith('client-1', 1));
    expect(screen.queryByText('codexConnectionDisconnected')).toBeNull();
    expect(await screen.findByText('codexConnectionStatusConnected')).toBeTruthy();
  });

  describe('username editor', () => {
    const button = (name: string) => screen.getByRole('button', { name });
    const edit = () => {
      fireEvent.click(button('editUsername'));
      return screen.getByRole('textbox', { name: 'username' });
    };

    it('shows local icons for each account action without an icon service', () => {
      render(<SettingsView {...baseProps} />);
      expect(button('editUsername').querySelector('svg')).toBeTruthy();
      expect(button('copyUserId').querySelector('svg')).toBeTruthy();
      fireEvent.click(button('copyUserId'));
      expect(baseProps.handleCopyToClipboard).toHaveBeenCalledWith(baseProps.clientId);
      edit();
      expect(button('save').querySelector('svg')).toBeTruthy();
      expect(button('cancel').querySelector('svg')).toBeTruthy();
    });

    it.each(['cancel', 'Escape'])('keeps a draft across remote updates and shows the latest name on %s', action => {
      const view = render(<SettingsView {...baseProps} />);
      const input = edit();
      fireEvent.change(input, { target: { value: 'Draft' } });
      view.rerender(<SettingsView {...baseProps} username="Remote" />);
      expect(input).toHaveProperty('value', 'Draft');
      if (action === 'cancel') fireEvent.click(button('cancel'));
      else expect(fireEvent.keyDown(input, { key: action })).toBe(false);
      expect(screen.getByText('Remote')).toBeTruthy();
      expect(document.activeElement).toBe(button('editUsername'));
      expect(baseProps.handleSaveUsername).not.toHaveBeenCalled();
    });

    it.each(['save', 'Enter'])('submits a trimmed name once on %s and restores focus', action => {
      render(<SettingsView {...baseProps} />);
      expect(document.activeElement).not.toBe(button('editUsername'));
      const input = edit();
      fireEvent.change(input, { target: { value: '  New name  ' } });
      expect(baseProps.handleSaveUsername).not.toHaveBeenCalled();
      if (action === 'save') fireEvent.click(button('save'));
      else expect(fireEvent.keyDown(input, { key: action })).toBe(false);
      expect(baseProps.handleSaveUsername.mock.calls).toEqual([['New name']]);
      expect(screen.queryByRole('textbox', { name: 'username' })).toBeNull();
      expect(document.activeElement).toBe(button('editUsername'));
    });

    it('discards an unsaved username when leaving settings', () => {
      const view = render(<SettingsView {...baseProps} />);
      fireEvent.change(edit(), { target: { value: 'Draft' } });
      view.unmount();
      render(<SettingsView {...baseProps} />);
      expect(edit()).toHaveProperty('value', 'Ada');
      expect(baseProps.handleSaveUsername).not.toHaveBeenCalled();
    });

    it('leaves Enter and Escape to the input method while choosing a character', () => {
      render(<SettingsView {...baseProps} />);
      const input = edit();
      fireEvent.change(input, { target: { value: '小林' } });
      expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(true);
      expect(fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })).toBe(true);
      fireEvent.compositionStart(input);
      expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(true);
      fireEvent.compositionEnd(input);
      expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
      expect(screen.getByRole('textbox', { name: 'username' })).toHaveProperty('value', '小林');
      expect(baseProps.handleSaveUsername).not.toHaveBeenCalled();
    });

    it('retains blank and oversized drafts and accepts 40 trimmed UTF-16 units', () => {
      render(<SettingsView {...baseProps} />);
      const input = edit();
      for (const value of ['   ', '  ' + 'a'.repeat(39) + '🚆A  ']) {
        fireEvent.change(input, { target: { value } });
        expect(button('save')).toHaveProperty('disabled', true);
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(input).toHaveProperty('value', value);
        expect(baseProps.handleSaveUsername).not.toHaveBeenCalled();
      }
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByRole('textbox', { name: 'username', description: /usernameTooLong 42/ })).toBe(input);
      const valid = 'a'.repeat(38) + '🚆';
      fireEvent.change(input, { target: { value: `  ${valid}  ` } });
      fireEvent.click(button('save'));
      expect(baseProps.handleSaveUsername.mock.calls).toEqual([[valid]]);
    });
  });

  it('uses compact, collapsed account guidance', () => {
    render(<SettingsView {...baseProps} />);

    const googleHelp = screen.getByText('googleAccountIntroTitle').closest('details') as HTMLDetailsElement;
    const userIdHelp = screen.getByText('userIdLoginIntroTitle').closest('details') as HTMLDetailsElement;

    expect(googleHelp.open).toBe(false);
    expect(userIdHelp.open).toBe(false);
  });

  it('renders Google sign-in when the protected account status requires reauthentication', async () => {
    const initialize = vi.fn();
    const renderButton = vi.fn();
    vi.stubGlobal('google', { accounts: { id: { initialize, renderButton } } });
    accountApiMock.getAuthConfig.mockResolvedValueOnce({ googleConfigured: true });
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce(null);

    render(<SettingsView {...baseProps} />);

    await waitFor(() => expect(renderButton).toHaveBeenCalled());
    expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ client_id: 'google-client-id' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('completes Google sign-in after loading settings with an unauthorized old account', async () => {
    const initialize = vi.fn();
    const renderButton = vi.fn();
    vi.stubGlobal('google', { accounts: { id: { initialize, renderButton } } });
    accountApiMock.getAuthConfig.mockResolvedValueOnce({ googleConfigured: true });
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce(null).mockResolvedValueOnce({
      clientId: 'client-google', hasPassword: false, googleConfigured: true,
      account: { googleLinked: true, emailVerified: true, displayName: 'Google User' },
      roles: [], entitlement: null,
    });
    accountApiMock.loginWithGoogleCredential.mockResolvedValueOnce({
      clientId: 'client-google', hasPassword: false,
    });
    pushApiMock.getPushNotificationStatus.mockReturnValueOnce(new Promise(() => {}));
    pushApiMock.rebindExistingPushSubscription.mockRejectedValueOnce(new Error('Offline'));
    render(<SettingsView {...baseProps} />);
    await waitFor(() => expect(renderButton).toHaveBeenCalled());

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      await act(async () => {
        await initialize.mock.calls[0][0].callback({ credential: 'verified-google-credential' });
      });
      expect(accountApiMock.loginWithGoogleCredential).toHaveBeenCalledWith('verified-google-credential');
      expect(pushApiMock.rebindExistingPushSubscription).toHaveBeenCalledOnce();
      expect(pushApiMock.rebindExistingPushSubscription).toHaveBeenCalledAfter(accountApiMock.loginWithGoogleCredential);
      expect(pushApiMock.rebindExistingPushSubscription.mock.invocationCallOrder[0])
        .toBeLessThan(accountApiMock.getClientAccountStatus.mock.invocationCallOrder[1]);
      expect(pushApiMock.enablePushNotifications).not.toHaveBeenCalled();
      expect(accountApiMock.getClientAccountStatus).toHaveBeenLastCalledWith('client-google');
      expect(screen.getByText('googleSignInSuccess')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      warn.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('rebinds only on successful password sign-in and lets login finish when push is offline', async () => {
    accountApiMock.loginWithClientPassword
      .mockRejectedValueOnce(new Error('Wrong password'))
      .mockResolvedValueOnce({ clientId: 'client-new', hasPassword: true });
    pushApiMock.getPushNotificationStatus.mockReturnValueOnce(new Promise(() => {}));
    pushApiMock.rebindExistingPushSubscription.mockRejectedValueOnce(new Error('Offline'));
    render(<SettingsView {...baseProps} />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'existingUserId' }), { target: { value: 'client-new' } });
    const password = document.querySelector('input[autocomplete="current-password"]')!;
    fireEvent.change(password, { target: { value: 'wrong-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'useExistingUserId' }));
    expect(await screen.findByText('Wrong password')).toBeTruthy();
    expect(pushApiMock.rebindExistingPushSubscription).not.toHaveBeenCalled();
    fireEvent.change(password, { target: { value: 'test-password' } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'useExistingUserId' })); });
      expect(accountApiMock.loginWithClientPassword).toHaveBeenCalledWith('client-new', 'test-password');
      expect(pushApiMock.rebindExistingPushSubscription).toHaveBeenCalledOnce();
      expect(pushApiMock.rebindExistingPushSubscription).toHaveBeenCalledAfter(accountApiMock.loginWithClientPassword);
      expect(pushApiMock.enablePushNotifications).not.toHaveBeenCalled();
      expect(screen.getByText('userIdLoginSuccess')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      warn.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('removes Google connection guidance after the account is linked', async () => {
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce({
      clientId: 'client-1',
      hasPassword: false,
      googleConfigured: true,
      account: {
        id: 'account-1',
        googleLinked: true,
        email: 'ada@example.com',
        displayName: '𠮷野🚆',
        emailVerified: true,
      },
      entitlement: null,
    });

    render(<SettingsView {...baseProps} />);

    expect(await screen.findByText('ada@example.com')).toBeTruthy();
    expect(screen.getByText('𠮷')).toBeTruthy();
    expect(screen.queryByText('googleAccountIntroTitle')).toBeNull();
  });

  it('requires a password fallback before Google can be disconnected', async () => {
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce({
      clientId: 'client-1',
      hasPassword: false,
      googleConfigured: true,
      account: {
        accountId: 'account-1',
        primaryClientId: 'client-1',
        provider: 'google',
        googleLinked: true,
        email: 'ada@example.com',
        emailVerified: true,
      },
      roles: [],
      entitlement: null,
    });

    render(<SettingsView {...baseProps} />);

    const disconnectButton = await screen.findByRole('button', { name: 'disconnectGoogle' });
    expect((disconnectButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('googleDisconnectPasswordRequired')).toBeTruthy();
  });

  it.each([
    'a.very.long.google.account.name.that.wraps.on.mobile@example.test',
    undefined,
  ])('confirms Google disconnect for email %s and shows the resulting account status', async (email) => {
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce({
      clientId: 'client-1',
      hasPassword: true,
      googleConfigured: true,
      account: {
        accountId: 'account-1',
        primaryClientId: 'client-1',
        provider: 'google',
        googleLinked: true,
        email,
        emailVerified: true,
      },
      roles: ['admin'],
      entitlement: null,
    });
    accountApiMock.disconnectGoogleAccount.mockResolvedValueOnce({
      clientId: 'client-1',
      hasPassword: true,
      googleConfigured: true,
      account: {
        accountId: 'account-1',
        primaryClientId: 'client-1',
        provider: 'password',
        googleLinked: false,
      },
      roles: ['admin'],
      entitlement: null,
    });

    render(<SettingsView {...baseProps} />);

    expect(await screen.findByText('platformAdministrator')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'disconnectGoogle' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('googleDisconnectTitle')).toBeTruthy();
    expect(dialog.getByText('googleDisconnectDescription')).toBeTruthy();
    expect(dialog.getByText('googleDisconnectKeepsData')).toBeTruthy();
    if (email) expect(dialog.getByText(email).classList.contains('[overflow-wrap:anywhere]')).toBe(true);
    expect(accountApiMock.disconnectGoogleAccount).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'disconnectGoogle' }));

    await waitFor(() => expect(accountApiMock.disconnectGoogleAccount).toHaveBeenCalledWith('client-1'));
    expect(await screen.findByText('googleDisconnectSuccess')).toBeTruthy();
    expect(screen.getByText('googleAccountNotLinked')).toBeTruthy();
    expect(screen.getByText('platformAdministrator')).toBeTruthy();
  });

  it('shows the effective membership, credits, usage, and a readable queue level', async () => {
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce({
      clientId: 'client-1',
      hasPassword: true,
      googleConfigured: false,
      account: {
        accountId: 'account-1',
        primaryClientId: 'client-1',
        provider: 'password',
        googleLinked: false,
      },
      entitlement: {
        accountId: 'account-1',
        tier: 'pro',
        status: 'active',
        effectiveTier: 'pro',
        creditBalanceUsd: 12.5,
        lifetimeUsageUsd: 7.25,
        creditState: 'available',
        queuePriority: 20,
        updatedAt: '2026-07-30T00:00:00.000Z',
      },
    });

    render(<SettingsView {...baseProps} />);

    expect(await screen.findByText('membershipTierPro')).toBeTruthy();
    expect(screen.getByText('$12.50')).toBeTruthy();
    expect(screen.getByText('$7.25')).toBeTruthy();
    expect(screen.getByText('membershipQueueLevel')).toBeTruthy();
    expect(screen.getByText('membershipQueueLevelHigh')).toBeTruthy();
    expect(screen.queryByText('membershipQueuePriority')).toBeNull();
  });

  it('shows administrators as Priority with unlimited credits', async () => {
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce({
      clientId: 'client-1',
      hasPassword: true,
      googleConfigured: false,
      account: {
        accountId: 'admin-account',
        primaryClientId: 'client-1',
        provider: 'password',
        googleLinked: false,
      },
      roles: ['admin'],
      entitlement: {
        accountId: 'admin-account',
        tier: 'free',
        status: 'active',
        effectiveTier: 'priority',
        creditBalanceUsd: 0,
        lifetimeUsageUsd: 18.5,
        creditState: 'available',
        queuePriority: 1,
        creditUnlimited: true,
        updatedAt: '2026-07-31T00:00:00.000Z',
      },
    });

    render(<SettingsView {...baseProps} />);

    expect(await screen.findByText('membershipTierPriority')).toBeTruthy();
    expect(screen.getByText('membershipUnlimited')).toBeTruthy();
    expect(screen.getByText('platformAdministrator')).toBeTruthy();
    expect(screen.getByText('membershipQueueLevelHighest')).toBeTruthy();
    expect(screen.queryByText('membershipCreditsExhausted')).toBeNull();
  });

  it('explains the non-rollover monthly allowance for signed-in Free accounts', async () => {
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce({
      clientId: 'client-1',
      hasPassword: true,
      googleConfigured: false,
      account: {
        accountId: 'free-account',
        primaryClientId: 'client-1',
        provider: 'password',
        googleLinked: false,
      },
      roles: [],
      entitlement: {
        accountId: 'free-account',
        tier: 'free',
        status: 'active',
        effectiveTier: 'free',
        creditBalanceUsd: 5,
        lifetimeUsageUsd: 0,
        creditState: 'available',
        queuePriority: 60,
        monthlyCreditAllowanceUsd: 5,
        monthlyCreditRemainingUsd: 5,
        monthlyCreditPeriodStart: '2026-07-01',
        monthlyCreditPeriodEnd: '2026-08-01',
        updatedAt: '2026-07-31T00:00:00.000Z',
      },
    });

    render(<SettingsView {...baseProps} />);

    expect(await screen.findByText('$5.00')).toBeTruthy();
    expect(screen.getByText('membershipFreeMonthlyAllowance')).toBeTruthy();
    expect(screen.getByText('membershipQueueLevelStandard')).toBeTruthy();
  });

  it('shows monthly credits for anonymous guests without an account', async () => {
    accountApiMock.getClientAccountStatus.mockResolvedValueOnce({
      clientId: 'client-1', hasPassword: false, googleConfigured: false, account: null, roles: [],
      entitlement: { tier: 'guest', status: 'active', effectiveTier: 'guest', creditBalanceUsd: 5,
        lifetimeUsageUsd: 0, creditState: 'available', queuePriority: 100,
        monthlyCreditAllowanceUsd: 5, updatedAt: '2026-10-05T00:00:00.000Z' },
    });
    render(<SettingsView {...baseProps} />);
    expect(await screen.findByText('$5.00')).toBeTruthy();
    expect(screen.getByText('membershipTierGuest')).toBeTruthy();
    expect(screen.getByText('membershipQueueLevelLowest')).toBeTruthy();
    expect(screen.getByText('membershipFreeMonthlyAllowance')).toBeTruthy();
  });

  it('places high-frequency preferences before account login forms', () => {
    render(<SettingsView {...baseProps} />);

    const language = screen.getByText('language');
    const appearance = screen.getByText('appearance');
    const googleAccount = screen.getByText('googleAccount');
    const userIdLogin = screen.getByText('userIdLogin');
    const appearsBefore = (first: Element, second: Element) => Boolean(
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
    );

    expect(appearsBefore(language, googleAccount)).toBe(true);
    expect(appearsBefore(appearance, googleAccount)).toBe(true);
    expect(appearsBefore(language, userIdLogin)).toBe(true);
    expect(appearsBefore(appearance, userIdLogin)).toBe(true);
  });

  it('enables identity actions only when their basic local requirements are met', async () => {
    render(<SettingsView {...baseProps} />);

    const passwordButton = await screen.findByRole('button', { name: 'setUserIdPassword' }) as HTMLButtonElement;
    const passwordInput = document.querySelector<HTMLInputElement>('input[autocomplete="new-password"]');
    const existingIdInput = screen.getByRole('textbox', { name: 'existingUserId' });
    const loginPasswordInput = document.querySelector<HTMLInputElement>('input[autocomplete="current-password"]');
    const loginButton = screen.getByRole('button', { name: 'useExistingUserId' }) as HTMLButtonElement;

    expect(passwordInput).toBeTruthy();
    expect(loginPasswordInput).toBeTruthy();
    passwordInput!.type = 'text';
    loginPasswordInput!.type = 'text';
    expect(screen.getAllByRole('textbox', { name: 'userIdPassword' })).toEqual(
      expect.arrayContaining([passwordInput, loginPasswordInput]),
    );
    expect(passwordButton.disabled).toBe(true);
    expect(loginButton.disabled).toBe(true);

    fireEvent.change(passwordInput!, { target: { value: 'short' } });
    expect(passwordButton.disabled).toBe(true);
    fireEvent.change(passwordInput!, { target: { value: '12345678' } });
    expect(passwordButton.disabled).toBe(false);

    fireEvent.change(existingIdInput, { target: { value: 'client-2' } });
    expect(loginButton.disabled).toBe(true);
    fireEvent.change(loginPasswordInput!, { target: { value: 'password' } });
    expect(loginButton.disabled).toBe(false);
  });
});
