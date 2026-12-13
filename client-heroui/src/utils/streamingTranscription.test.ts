// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { startStreamingTranscription } from './streamingTranscription';

vi.mock('./socket', () => ({ createTranscriptionToken: async () => ({ token: 'test' }) }));

const setup = async (controller?: AbortController, cancelDuringToken = false) => {
  vi.useFakeTimers();
  const onTranscript = vi.fn();
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const processor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
  const closeContext = vi.fn(async () => {});
  const resume = vi.fn(async () => {});
  let socket!: TestSocket;
  class TestSocket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    onmessage: ((event: MessageEvent) => void) | null = null;
    send = vi.fn();
    close = vi.fn();

    constructor() {
      super();
      socket = this;
    }

    open() {
      this.readyState = TestSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    }

    turn(transcript: string) {
      this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type: 'Turn', transcript }) }));
    }
  }
  vi.stubGlobal('WebSocket', TestSocket);
  vi.stubGlobal('AudioContext', class {
    state = 'suspended';
    createMediaStreamSource = () => source;
    createScriptProcessor = () => processor;
    close = closeContext;
    resume = resume;
  });
  const pending = startStreamingTranscription({} as MediaStream, onTranscript, controller?.signal);
  if (cancelDuringToken) controller?.abort();
  await Promise.resolve();
  return { socket, onTranscript, pending, processor, source, closeContext, resume };
};

describe('streaming transcription lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not open a socket when cancelled while the token is pending', async () => {
    const { socket, pending } = await setup(new AbortController(), true);
    expect(socket).toBeUndefined();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('closes the connecting socket when cancelled before the open event', async () => {
    const controller = new AbortController();
    const { socket, pending } = await setup(controller);
    controller.abort();
    await Promise.resolve();
    expect(socket.close).toHaveBeenCalledTimes(1);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('closes a connection that times out before opening', async () => {
    const { socket, pending, onTranscript } = await setup();
    const rejected = expect(pending).rejects.toThrow('Timed out connecting');
    await vi.advanceTimersByTimeAsync(5000);
    await rejected;
    expect(socket.close).toHaveBeenCalledTimes(1);
    socket.turn('late');
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('disconnects the audio graph and closes the socket if the audio context cannot resume', async () => {
    const { socket, pending, processor, source, resume, closeContext } = await setup();
    resume.mockRejectedValueOnce(new Error('microphone interrupted'));
    socket.open();
    await expect(pending).rejects.toThrow('microphone interrupted');
    expect(processor.onaudioprocess).toBeNull();
    expect(processor.disconnect).toHaveBeenCalledTimes(1);
    expect(source.disconnect).toHaveBeenCalledTimes(1);
    expect(closeContext).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it('stops forwarding turns immediately and terminates the session only once', async () => {
    const { socket, pending, onTranscript, closeContext } = await setup();
    socket.open();
    const transcriber = await pending;
    socket.turn('saved');
    const stopping = transcriber.stop();
    socket.turn('after stop');
    await stopping;
    await transcriber.stop();
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(transcriber.getText()).toBe('saved');
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'Terminate' }));
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(closeContext).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
});
