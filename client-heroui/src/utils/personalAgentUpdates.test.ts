import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signalPersonalAgentUpdate, subscribePersonalAgentUpdates } from './personalAgentUpdates';

describe('private account refresh hints', () => {
  const dispose: (() => void)[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.setItem('clientId','owner');
  });
  afterEach(() => {
    dispose.splice(0).forEach(stop=>stop());
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('does not wake an old account from a queued signal, focus or visibility change', () => {
    const owner=vi.fn(),other=vi.fn();
    dispose.push(subscribePersonalAgentUpdates('owner',owner),subscribePersonalAgentUpdates('other',other));
    signalPersonalAgentUpdate('owner');
    localStorage.setItem('clientId','other');
    vi.advanceTimersByTime(300);
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    expect(owner).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('lets each subscriber finish independently and discards a queued refresh after unsubscribing', async () => {
    let finish!:()=>void;
    const slow=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const fast=vi.fn(async()=>{});
    const stop=subscribePersonalAgentUpdates('owner',slow);
    dispose.push(subscribePersonalAgentUpdates('owner',fast));
    window.dispatchEvent(new Event('focus'));
    expect(slow).toHaveBeenCalledTimes(1);
    for(let i=0;i<3;i++){
      signalPersonalAgentUpdate('owner');
      await vi.advanceTimersByTimeAsync(150);
    }
    expect(fast).toHaveBeenCalledTimes(4);
    expect(slow).toHaveBeenCalledTimes(1);
    stop();
    finish();
    await vi.advanceTimersByTimeAsync(500);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('does not deliver hidden hints, and the first visible read replaces a pending hint', () => {
    const refresh=vi.fn();
    const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
    dispose.push(subscribePersonalAgentUpdates('owner',refresh));
    signalPersonalAgentUpdate('owner');
    hidden.mockReturnValue(true);
    vi.advanceTimersByTime(300);
    signalPersonalAgentUpdate('owner');
    window.dispatchEvent(new Event('focus'));
    expect(refresh).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    signalPersonalAgentUpdate('owner');
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(300);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('drops a pending burst on the last unsubscribe, including a remount under the same account', () => {
    const previous=vi.fn(),next=vi.fn();
    const stop=subscribePersonalAgentUpdates('owner',previous);
    signalPersonalAgentUpdate('owner');
    stop();
    dispose.push(subscribePersonalAgentUpdates('owner',next));
    vi.advanceTimersByTime(300);
    expect(previous).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('focus'));
    expect(previous).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
