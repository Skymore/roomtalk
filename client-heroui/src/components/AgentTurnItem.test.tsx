// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Message, RoomAgentTurn } from '../utils/types';
import { AgentTurnItem, formatAgentTurnDuration } from './AgentTurnItem';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { duration?: string }) => values?.duration ? `${key} ${values.duration}` : key,
  }),
}));

const message = (overrides: Partial<Message>): Message => ({
  id: 'message-1',
  clientId: 'ai_assistant',
  content: 'content',
  timestamp: '2026-05-03T00:00:01.000Z',
  roomId: 'room-1',
  messageType: 'ai',
  turnId: 'turn-1',
  status: 'complete',
  ...overrides,
});

const turn = (overrides: Partial<RoomAgentTurn> = {}): RoomAgentTurn => ({
  id: 'turn-1',
  roomId: 'room-1',
  status: 'complete',
  startedAt: '2026-05-03T00:00:00.000Z',
  completedAt: '2026-05-03T00:00:08.000Z',
  finalMessageId: 'ai-final',
  backend: 'code-agent',
  assistantName: 'Coco',
  updatedAt: '2026-05-03T00:00:08.000Z',
  ...overrides,
});

afterEach(cleanup);

describe('AgentTurnItem', () => {
  it('skips unchanged history but updates content and action callbacks', () => {
    const completed = turn();
    const final = message({ id: 'ai-final', content: 'Original response' });
    const renderMessage = vi.fn((item: Message) => <div>{item.content}</div>);
    const props = { turn: completed, messages: [final], renderAgentMessage: renderMessage, renderStandaloneMessage: renderMessage };
    const rendered = render(<AgentTurnItem {...props} />);
    renderMessage.mockClear();
    rendered.rerender(<AgentTurnItem {...props} messages={[final]} />);
    expect(renderMessage).not.toHaveBeenCalled();
    rendered.rerender(<AgentTurnItem {...props} messages={[{ ...final, content: 'Updated response' }]} />);
    expect(screen.getByText('Updated response')).toBeTruthy();
    const replacementRenderer = vi.fn((item: Message) => <div>New action: {item.content}</div>);
    rendered.rerender(<AgentTurnItem {...props} renderAgentMessage={replacementRenderer} />);
    expect(replacementRenderer).toHaveBeenCalled();
    expect(screen.getByText('New action: Original response')).toBeTruthy();
  });

  it('shows one working header and one avatar for a running turn', () => {
    const messages = [
      message({ id: 'ai-first', content: 'first update', status: 'complete' }),
      message({ id: 'tool', clientId: 'code_agent_runner', messageType: 'tool_call', content: 'Reading file', timestamp: '2026-05-03T00:00:02.000Z' }),
      message({ id: 'ai-final', content: 'latest update', status: 'streaming', timestamp: '2026-05-03T00:00:03.000Z' }),
    ];
    render(
      <AgentTurnItem
        turn={turn({ status: 'running', completedAt: undefined })}
        messages={messages}
        renderAgentMessage={item => <div>{item.content}</div>}
        renderStandaloneMessage={item => <div>{item.content}</div>}
      />,
    );

    expect(screen.getAllByTestId('turn-avatar')).toHaveLength(1);
    expect(screen.getByTestId('turn-avatar').getAttribute('data-agent-brand')).toBe('coco');
    expect(screen.getByText('Coco')).toBeTruthy();
    expect(screen.getByText('aiBadge')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'agentExpandWork' })).toBeNull();
    expect(screen.getAllByText(/agentPhaseRunning/)).toHaveLength(1);
    expect(screen.getByText('first update')).toBeTruthy();
    expect(screen.getByText('Reading file')).toBeTruthy();
    expect(screen.getByText('latest update')).toBeTruthy();
  });

  it('uses the Codex brand avatar for Codex turns', () => {
    render(
      <AgentTurnItem
        turn={turn({ backend: 'codex-app-server', assistantName: 'Codex' })}
        messages={[message({ id: 'ai-final', content: 'done' })]}
        renderAgentMessage={item => <div>{item.content}</div>}
        renderStandaloneMessage={item => <div>{item.content}</div>}
      />,
    );

    expect(screen.getByTestId('turn-avatar').getAttribute('data-agent-brand')).toBe('codex');
    expect(screen.getByTestId('turn-avatar').getAttribute('aria-label')).toBe('Codex');
  });

  it.each([0, 2])('keeps restore actions inside the work details for %i files', async count => {
    const restore = vi.fn().mockResolvedValue('1 file restored');
    render(
      <AgentTurnItem
        turn={turn({
          backend: 'codex-app-server',
          assistantName: 'Codex',
          workspaceCheckpoint: { status: 'ready', fileCount: count, restorableFileCount: count },
        })}
        messages={[message({ id: 'ai-final', content: 'done' })]}
        renderAgentMessage={item => <div>{item.content}</div>}
        renderStandaloneMessage={item => <div>{item.content}</div>}
        onRestoreCheckpoint={restore}
      />,
    );

    expect(screen.queryByRole('button', { name: 'agentCheckpointRestore' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'agentCheckpointRestoreAfter' })).toBeNull();
    expect(screen.queryByText(/agentCheckpointFiles/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'agentExpandWork' }));
    expect(Boolean(screen.queryByText(/agentCheckpointFiles/))).toBe(count > 0);
    fireEvent.click(screen.getByRole('button', { name: 'agentCheckpointRestore' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('agentCheckpointDialogTitle')).toBeTruthy();
    expect(within(dialog).getByText('agentCheckpointConfirm')).toBeTruthy();
    expect(restore).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'agentCheckpointDialogConfirm' }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith(expect.objectContaining({ id: 'turn-1' }), 'before'));

    fireEvent.click(screen.getByRole('button', { name: 'agentCheckpointRestoreAfter' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('agentCheckpointConfirmAfter')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(restore).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'agentCheckpointRestoreAfter' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'agentCheckpointDialogConfirm' }));
    await waitFor(() => expect(restore).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'turn-1' }), 'after'));
    expect(screen.getByRole('status').textContent).toBe('1 file restored');
  });

  it('shows the persisted preparation phase while a turn is starting', () => {
    render(
      <AgentTurnItem
        turn={turn({ status: 'running', completedAt: undefined, phase: 'preparing_sandbox' })}
        messages={[]}
        renderAgentMessage={item => <div>{item.content}</div>}
        renderStandaloneMessage={item => <div>{item.content}</div>}
      />,
    );

    expect(screen.getByText(/agentPhasePreparingSandbox/)).toBeTruthy();
  });

  it('collapses earlier work after completion and keeps the final message visible', () => {
    const messages = [
      message({ id: 'ai-first', content: 'first update' }),
      message({ id: 'tool', clientId: 'code_agent_runner', messageType: 'tool_call', content: 'Reading file' }),
      message({ id: 'ai-final', content: 'final answer', timestamp: '2026-05-03T00:00:08.000Z' }),
    ];
    render(
      <AgentTurnItem
        turn={turn()}
        messages={messages}
        renderAgentMessage={item => <div>{item.content}</div>}
        renderStandaloneMessage={item => <div>{item.content}</div>}
      />,
    );

    const disclosure = screen.getByRole('button', { name: 'agentExpandWork' });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('first update')).toBeNull();
    expect(screen.queryByText('Reading file')).toBeNull();
    expect(screen.getByText('final answer')).toBeTruthy();
    expect(screen.getByText('agentWorkedFor 8s')).toBeTruthy();

    fireEvent.click(disclosure);
    expect(screen.getByText('first update')).toBeTruthy();
    expect(screen.getByText('Reading file')).toBeTruthy();
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  });

  it('expands AI, tool call, and result by canonical position instead of mutable timestamps', () => {
    const messages = [
      message({ id: 'result', content: 'result', messageType: 'tool_result', position: 12, timestamp: '2026-08-06T00:04:17.000Z' }),
      message({ id: 'tool', content: 'tool', clientId: 'code_agent_runner', messageType: 'tool_call', position: 11, timestamp: '2026-08-06T00:04:13.000Z' }),
      message({ id: 'ai-final', content: 'explanation', position: 10, timestamp: '2026-08-06T00:04:20.000Z' }),
    ];
    const { container } = render(
      <AgentTurnItem
        turn={turn()}
        messages={messages}
        renderAgentMessage={item => <div data-order={item.id}>{item.content}</div>}
        renderStandaloneMessage={item => <div data-order={item.id}>{item.content}</div>}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'agentExpandWork' }));
    expect(Array.from(container.querySelectorAll('[data-order]')).map(node => node.getAttribute('data-order'))).toEqual([
      'ai-final',
      'tool',
      'result',
    ]);
  });

  it('formats second, minute, and hour durations', () => {
    expect(formatAgentTurnDuration(12_900)).toBe('12s');
    expect(formatAgentTurnDuration(270_000)).toBe('4m 30s');
    expect(formatAgentTurnDuration(3_661_000)).toBe('1h 1m 1s');
  });
});
