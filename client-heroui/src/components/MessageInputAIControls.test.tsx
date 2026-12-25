// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageInputAIControls } from './MessageInputAIControls';
import type { AIRole } from '../utils/aiRoles';

const { getClientAccountStatusMock } = vi.hoisted(() => ({ getClientAccountStatusMock: vi.fn() }));
vi.mock('../utils/socket', () => ({ getClientAccountStatus: getClientAccountStatusMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@iconify/react', () => ({
  Icon: ({ icon }: { icon: string }) => <span data-icon={icon} />,
}));

vi.mock('@heroui/react', () => ({
  Button: ({ children, onPress, onClick, isDisabled, ...props }: any) => (
    <button type="button" onClick={onClick || onPress} disabled={isDisabled} {...props}>
      {children}
    </button>
  ),
  Input: ({ value, onChange, ...props }: any) => (
    <input value={value} onChange={onChange} {...props} />
  ),
  Modal: ({ children, isOpen }: any) => (isOpen ? <div>{children}</div> : null),
  ModalBody: ({ children }: any) => <div>{children}</div>,
  ModalContent: ({ children }: any) => <div>{children}</div>,
  ModalFooter: ({ children }: any) => <div>{children}</div>,
  ModalHeader: ({ children }: any) => <div>{children}</div>,
  Select: ({ children, label, 'aria-label': ariaLabel, onSelectionChange, isDisabled, ...props }: any) => {
    const accessibleLabel = ariaLabel || label;
    const labelId = label ? `label-${String(label)}` : undefined;
    const nextKeyByLabel: Record<string, string> = {
      selectAIModel: 'premium-model',
      codeAgentModeControl: 'edit',
      selectCodexPermission: 'fullAccess',
      selectCodexModel: 'gpt-6.2-sol',
      selectCodexReasoning: 'xhigh',
      selectCodexSpeed: 'priority',
    };
    return (
      <div
        aria-label={ariaLabel}
        aria-labelledby={!ariaLabel ? labelId : undefined}
        role="combobox"
        data-testid={props['data-testid'] || accessibleLabel}
        data-disabled={String(Boolean(isDisabled))}
      >
        {label && <span id={labelId}>{label}</span>}
        {children}
        <button
          type="button"
          data-testid={`change-${accessibleLabel}`}
          disabled={isDisabled}
          onClick={() => onSelectionChange?.(new Set([nextKeyByLabel[accessibleLabel] || 'edit']))}
        >
          change
        </button>
      </div>
    );
  },
  SelectItem: ({ children }: any) => <div>{children}</div>,
  Tab: ({ children, title }: any) => <div><span>{title}</span>{children}</div>,
  Tabs: ({ children }: any) => <div>{children}</div>,
}));

vi.mock('./AIRoleManager', () => ({
  AIRoleManager: ({ onSelectRole }: { onSelectRole: (roleId: string) => void }) => (
    <div data-testid="ai-role-manager">
      <button type="button" onClick={() => onSelectRole('critic')}>select critic</button>
    </div>
  ),
}));

vi.mock('./HoverTooltip', () => ({
  HoverTooltip: ({ children }: any) => <>{children}</>,
}));

const role: AIRole = {
  id: 'assistant',
  name: 'Assistant',
  systemPrompt: 'You are helpful',
  icon: 'lucide:bot',
  color: 'primary',
};

const criticRole: AIRole = {
  id: 'critic',
  name: 'Critic',
  systemPrompt: 'Review carefully',
  icon: 'lucide:brain',
  color: 'secondary',
};

const model = {
  id: 'model-a',
  apiModel: 'provider/model-a',
  provider: 'openrouter' as const,
  label: 'Model A',
};

const baseProps = {
  roles: [role, criticRole],
  selectedRoleId: role.id,
  selectedRole: role,
  aiModels: [model],
  selectedAIModel: model.id,
  defaultAIModel: model.id,
  isSending: false,
  isAiProcessing: false,
  canPost: true,
  isMacOS: true,
  currentInputText: '',
  attachmentCount: 0,
  aiContextMessageLimit: 100,
  isSettingsOpen: false,
  onSettingsClose: vi.fn(),
  onRoleChange: vi.fn(),
  onModelChange: vi.fn(),
  onAIContextMessageLimitChange: vi.fn(),
  onAddRole: vi.fn(),
  onUpdateRole: vi.fn(),
  onDeleteRole: vi.fn(),
  onAskAI: vi.fn(),
  onSend: vi.fn(),
};

describe('MessageInputAIControls', () => {
  beforeEach(() => {
    getClientAccountStatusMock.mockResolvedValue({ entitlement: { effectiveTier: 'priority', creditBalanceUsd: 50, creditUnlimited: true } });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it.each([
    { isCodeAgentRoom: false, testId: 'ai-model-select' },
    { isCodeAgentRoom: true, testId: 'codex-model-select' },
  ])('waits for credits before allowing $testId to open, including on reopen', async ({ isCodeAgentRoom, testId }) => {
    let finishLoading!: (status: unknown) => void;
    const pendingStatus = () => new Promise(resolve => { finishLoading = resolve; });
    getClientAccountStatusMock.mockImplementationOnce(pendingStatus);
    const props = { ...baseProps, isCodeAgentRoom, codeAgentBackend: 'codex-app-server' as const };
    const { rerender } = render(<MessageInputAIControls {...props} isSettingsOpen />);

    expect(screen.getByTestId(testId).dataset.disabled).toBe('true');
    finishLoading({ entitlement: { effectiveTier: 'guest', creditBalanceUsd: 5 } });
    await waitFor(() => expect(screen.getByTestId(testId).dataset.disabled).toBe('false'));

    rerender(<MessageInputAIControls {...props} isSettingsOpen={false} />);
    getClientAccountStatusMock.mockImplementationOnce(pendingStatus);
    rerender(<MessageInputAIControls {...props} isSettingsOpen />);
    expect(screen.getByTestId(testId).dataset.disabled).toBe('true');
    finishLoading({ entitlement: { effectiveTier: 'guest', creditBalanceUsd: 4 } });
    await waitFor(() => expect(screen.getByTestId(testId).dataset.disabled).toBe('false'));
  });

  it('applies code agent mode changes from the settings modal', () => {
    const onCodeAgentModeChange = vi.fn();
    const onSettingsClose = vi.fn();
    render(
      <MessageInputAIControls
        {...baseProps}
        isSettingsOpen
        onSettingsClose={onSettingsClose}
        isCodeAgentRoom
        codeAgentMode="plan"
        codeAgentAvailableModes={['plan', 'edit']}
        onCodeAgentModeChange={onCodeAgentModeChange}
      />
    );

    expect(screen.getByTestId('code-agent-mode-select')).toBeTruthy();
    expect(screen.queryByLabelText('selectAIRole')).toBeNull();

    fireEvent.click(screen.getByTestId('change-codeAgentModeControl'));
    expect(onCodeAgentModeChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'apply' }));
    expect(onCodeAgentModeChange).toHaveBeenCalledWith('edit');
    expect(onSettingsClose).toHaveBeenCalled();
  });

  it('locks code agent mode selection when the current user cannot switch modes', () => {
    const onCodeAgentModeChange = vi.fn();
    render(
      <MessageInputAIControls
        {...baseProps}
        isSettingsOpen
        isCodeAgentRoom
        codeAgentMode="plan"
        codeAgentAvailableModes={['plan', 'edit']}
        canSwitchCodeAgentMode={false}
        onCodeAgentModeChange={onCodeAgentModeChange}
      />
    );

    expect(screen.getByTestId('code-agent-mode-select').dataset.disabled).toBe('true');

    fireEvent.click(screen.getByTestId('change-codeAgentModeControl'));
    fireEvent.click(screen.getByRole('button', { name: 'apply' }));

    expect(onCodeAgentModeChange).not.toHaveBeenCalled();
  });

  it('applies Codex model and reasoning settings without showing the priced AI model picker', async () => {
    const onCodexRunSettingsChange = vi.fn();
    const onSettingsClose = vi.fn();
    render(
      <MessageInputAIControls
        {...baseProps}
        isSettingsOpen
        onSettingsClose={onSettingsClose}
        isCodeAgentRoom
        codeAgentBackend="codex-app-server"
        codeAgentMode="approveForMe"
        codeAgentAvailableModes={['plan', 'edit', 'approveForMe', 'fullAccess']}
        codexRunSettings={{ model: 'gpt-6.1-terra', reasoningEffort: 'medium', permissionMode: 'approveForMe', serviceTier: 'default' }}
        onCodexRunSettingsChange={onCodexRunSettingsChange}
      />
    );

    expect(screen.getByTestId('codex-model-select')).toBeTruthy();
    expect(screen.getByTestId('codex-reasoning-select')).toBeTruthy();
    expect(screen.getByTestId('codex-speed-select')).toBeTruthy();
    expect(screen.queryByTestId('ai-model-select')).toBeNull();

    await waitFor(() => expect(screen.getByTestId('codex-model-select').dataset.disabled).toBe('false'));
    fireEvent.click(screen.getByTestId('change-selectCodexModel'));
    fireEvent.click(screen.getByTestId('change-selectCodexReasoning'));
    fireEvent.click(screen.getByTestId('change-selectCodexSpeed'));
    fireEvent.click(screen.getByRole('button', { name: 'apply' }));

    expect(onCodexRunSettingsChange).toHaveBeenCalledWith({
      model: 'gpt-6.2-sol',
      reasoningEffort: 'xhigh',
      permissionMode: 'approveForMe',
      serviceTier: 'priority',
    });
    expect(onSettingsClose).toHaveBeenCalled();
  });

  it('applies Codex permission changes through the code mode control', () => {
    const onCodexRunSettingsChange = vi.fn();
    const onCodeAgentModeChange = vi.fn();
    render(
      <MessageInputAIControls
        {...baseProps}
        isSettingsOpen
        isCodeAgentRoom
        codeAgentBackend="codex-app-server"
        codeAgentMode="approveForMe"
        codeAgentAvailableModes={['plan', 'edit', 'approveForMe', 'fullAccess']}
        codexRunSettings={{ model: 'gpt-6.1-terra', reasoningEffort: 'xhigh', permissionMode: 'approveForMe', serviceTier: 'default' }}
        onCodexRunSettingsChange={onCodexRunSettingsChange}
        onCodeAgentModeChange={onCodeAgentModeChange}
      />
    );

    fireEvent.click(screen.getByTestId('change-selectCodexPermission'));
    fireEvent.click(screen.getByRole('button', { name: 'apply' }));

    expect(onCodexRunSettingsChange).toHaveBeenCalledWith({
      model: 'gpt-6.1-terra',
      reasoningEffort: 'xhigh',
      permissionMode: 'fullAccess',
      serviceTier: 'default',
    });
    expect(onCodeAgentModeChange).toHaveBeenCalledWith('fullAccess');
  });

  it.each([
    { isCodeAgentRoom: false, askLabel: 'askAI', mention: '@AI' },
    { isCodeAgentRoom: true, askLabel: 'runAgent', mention: '@Codex' },
  ])('separates the $mention action from room-only sending', ({ isCodeAgentRoom, askLabel, mention }) => {
    const props = { ...baseProps, isCodeAgentRoom, codeAgentBackend: 'codex-app-server' as const };
    const { rerender } = render(<MessageInputAIControls {...props} />);
    const send = screen.getByRole('button', { name: 'send' }) as HTMLButtonElement;
    const ask = screen.getByRole('button', { name: askLabel });
    expect(ask.textContent).toContain(mention);
    const destination = screen.getByText('roomSendOnly');
    expect(send.getAttribute('aria-describedby')).toBe(destination.id);
    expect(destination.classList.contains('sr-only')).toBe(true);
    expect(send.disabled).toBe(true);
    fireEvent.click(ask);
    expect(props.onAskAI).toHaveBeenCalledWith('run');
    expect(props.onSend).not.toHaveBeenCalled();

    rerender(<MessageInputAIControls {...props} currentInputText={`${mention} hello`} />);
    fireEvent.click(send);
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(props.onAskAI).toHaveBeenCalledTimes(1);
    rerender(<MessageInputAIControls {...props} currentInputText="waiting" isAiProcessing />);
    expect(ask.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(ask);
    fireEvent.click(send);
    expect(props.onAskAI).toHaveBeenCalledTimes(1);
    expect(props.onSend).toHaveBeenCalledTimes(1);
  });

  it('keeps Send as chat while the agent control switches between Stop and Queue', () => {
    const onAskAI = vi.fn();
    const onSend = vi.fn();
    const { rerender } = render(
      <MessageInputAIControls
        {...baseProps}
        isCodeAgentRoom
        isAgentRunning
        onAskAI={onAskAI}
        onSend={onSend}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'codeAgentStop' }));
    expect(screen.queryByText('@AI')).toBeNull();
    expect(onAskAI).toHaveBeenNthCalledWith(1, 'stop');
    expect((screen.getByRole('button', { name: 'send' }) as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <MessageInputAIControls
        {...baseProps}
        isCodeAgentRoom
        isAgentRunning
        currentInputText="use Bing instead"
        onAskAI={onAskAI}
        onSend={onSend}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'codeAgentQueue' }));
    expect(screen.queryByText('@AI')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'send' }));
    expect(onAskAI).toHaveBeenNthCalledWith(2, 'queue');
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('does not expose Stop while unsupported image content is waiting in the composer', () => {
    render(
      <MessageInputAIControls
        {...baseProps}
        isCodeAgentRoom
        isAgentRunning
        attachmentCount={1}
      />
    );

    expect(screen.getByRole('button', { name: 'codeAgentQueue' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'codeAgentStop' })).toBeNull();
  });

  it('offers Queue for review comments alone without enabling a blank room message', () => {
    render(
      <MessageInputAIControls
        {...baseProps}
        isCodeAgentRoom
        isAgentRunning
        hasReviewComments
      />
    );
    expect(screen.queryByRole('button', { name: 'codeAgentStop' })).toBeNull();
    expect((screen.getByRole('button', { name: 'send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(baseProps.onAskAI).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'codeAgentQueue' }));
    expect(baseProps.onAskAI).toHaveBeenCalledWith('queue');
  });

  it('disables the running-agent control when the room session input is locked', () => {
    const onAskAI = vi.fn();
    render(
      <MessageInputAIControls
        {...baseProps}
        isCodeAgentRoom
        isAgentRunning
        isInputLocked
        onAskAI={onAskAI}
      />
    );

    const interrupt = screen.getByRole('button', { name: 'codeAgentStop' }) as HTMLButtonElement;
    expect(interrupt.disabled).toBe(true);
    fireEvent.click(interrupt);
    expect(onAskAI).not.toHaveBeenCalled();
  });

  it('blocks a stale AI Settings Apply action when the room session input becomes locked', () => {
    const onRoleChange = vi.fn();
    const rendered = render(
      <MessageInputAIControls
        {...baseProps}
        isSettingsOpen
        onRoleChange={onRoleChange}
      />
    );
    fireEvent.click(screen.getByText('select critic'));

    rendered.rerender(
      <MessageInputAIControls
        {...baseProps}
        isSettingsOpen
        isInputLocked
        onRoleChange={onRoleChange}
      />
    );

    const apply = screen.getByRole('button', { name: 'apply' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(apply);
    expect(onRoleChange).not.toHaveBeenCalled();
  });

  it('closes the nested premium confirmation when the room session locks', async () => {
    const premiumModel = {
      ...model,
      id: 'premium-model',
      label: 'Premium Model',
      isPremium: true,
      pricing: { currency: 'USD' as const, inputPerMillion: 10, outputPerMillion: 30 },
    };
    const rendered = render(
      <MessageInputAIControls
        {...baseProps}
        aiModels={[model, premiumModel]}
        isSettingsOpen
      />
    );

    await waitFor(() => expect(screen.queryAllByText('loading')).toHaveLength(0));
    fireEvent.click(screen.getByTestId('change-selectAIModel'));
    expect(screen.getByText('premiumModelPriceConfirmationTitle')).toBeTruthy();

    rendered.rerender(
      <MessageInputAIControls
        {...baseProps}
        aiModels={[model, premiumModel]}
        isSettingsOpen
        isInputLocked
      />
    );

    expect(screen.queryByText('premiumModelPriceConfirmationTitle')).toBeNull();
  });

  it('keeps local AI Settings editable when posting is closed but the session is ready', () => {
    const onRoleChange = vi.fn();
    render(
      <MessageInputAIControls
        {...baseProps}
        isSettingsOpen
        canPost={false}
        onRoleChange={onRoleChange}
      />
    );

    fireEvent.click(screen.getByText('select critic'));
    const apply = screen.getByRole('button', { name: 'apply' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(onRoleChange).toHaveBeenCalledWith('critic');
  });

  it('disables Apply until settings change', () => {
    render(<MessageInputAIControls {...baseProps} isSettingsOpen />);

    expect((screen.getByRole('button', { name: 'apply' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('applies role manager selection from the settings modal', () => {
    const onRoleChange = vi.fn();
    const onSettingsClose = vi.fn();
    render(
      <MessageInputAIControls
        {...baseProps}
        isSettingsOpen
        onRoleChange={onRoleChange}
        onSettingsClose={onSettingsClose}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'select critic' }));

    expect(onRoleChange).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'apply' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'apply' }));
    expect(onRoleChange).toHaveBeenCalledWith('critic');
    expect(onSettingsClose).toHaveBeenCalled();
  });

  it('shows role picker in settings modal for chat rooms', () => {
    render(<MessageInputAIControls {...baseProps} isSettingsOpen />);

    expect(screen.getByLabelText('selectAIRole')).toBeTruthy();
    expect(screen.queryByTestId('code-agent-mode-select')).toBeNull();
  });

  it('uses visible select labels as the single accessible name source', () => {
    render(<MessageInputAIControls {...baseProps} isSettingsOpen />);

    const modelSelect = screen.getByTestId('ai-model-select');
    const roleSelect = screen.getByTestId('selectAIRole');
    expect(modelSelect.getAttribute('aria-label')).toBeNull();
    expect(roleSelect.getAttribute('aria-label')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'selectAIModel' })).toBe(modelSelect);
    expect(screen.getByRole('combobox', { name: 'selectAIRole' })).toBe(roleSelect);
  });
});
