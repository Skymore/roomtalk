import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeAgentTerminalSurface } from './CodeAgentTerminalSurface';

const terminal = vi.hoisted(() => ({
  open: vi.fn(),
  write: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    loadAddon() {}
    open() {}
    onData() { return { dispose() {} }; }
    write = terminal.write;
    dispose = terminal.dispose;
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('../utils/codeWorkspaceTerminalSessions', () => ({
  openCodeWorkspaceTerminalSession: terminal.open,
  resizeCodeWorkspaceTerminalSession: terminal.resize,
  subscribeCodeWorkspaceTerminalEvents: () => () => {},
  inputCodeWorkspaceTerminalSession: vi.fn(),
}));

describe('CodeAgentTerminalSurface lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    terminal.open.mockResolvedValue({ output: '' });
    terminal.resize.mockResolvedValue({});
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('does not start a terminal after the tab closed before the first layout', async () => {
    const view = render(<CodeAgentTerminalSurface roomId="one" />);
    view.unmount();
    await act(() => vi.runAllTimersAsync());
    expect(terminal.open).not.toHaveBeenCalled();
    expect(terminal.dispose).toHaveBeenCalledTimes(1);
  });

  it('ignores a late snapshot from a previous tab', async () => {
    let finish!: (session: { output: string }) => void;
    terminal.open.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = render(<CodeAgentTerminalSurface roomId="one" terminalId="first" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    view.rerender(<CodeAgentTerminalSurface roomId="one" terminalId="second" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(terminal.open).toHaveBeenCalledTimes(2);
    await act(async () => finish({ output: 'old session' }));
    expect(terminal.write).not.toHaveBeenCalled();
  });

  it('ignores a stale open failure after switching rooms', async () => {
    let fail!: (reason: Error) => void;
    terminal.open.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const view = render(<CodeAgentTerminalSurface roomId="one" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    view.rerender(<CodeAgentTerminalSurface roomId="two" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(async () => fail(new Error('Previous room unavailable')));
    expect(screen.queryByText('Previous room unavailable')).toBeNull();
  });
});
