import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDate, formatTime } from './formatters';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('chat timestamp formatting', () => {
  it('reuses date formatters for a long timeline without sharing formatted values', () => {
    const Formatter = Intl.DateTimeFormat;
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locale, options) {
      return new Formatter(locale, options);
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 15, 12));
    for (let i = 0; i < 240; i++) {
      const date = new Date(2026, 8, 15, 9, i % 60);
      expect(formatTime(date.toISOString(), 'zh')).toBe(`09:${String(i % 60).padStart(2, '0')}`);
    }
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('recomputes the day label at midnight and uses the selected locale', () => {
    vi.useFakeTimers();
    const stamp = new Date(2026, 8, 15, 9, 10).toISOString();
    vi.setSystemTime(new Date(2026, 8, 15, 23));
    expect(formatTime(stamp, 'zh')).toBe('09:10');
    vi.setSystemTime(new Date(2026, 8, 16));
    expect(formatTime(stamp, 'zh')).toBe('昨天 09:10');
    expect(formatTime(stamp, 'en')).toMatch(/^yesterday 09:10/);
    vi.setSystemTime(new Date(2026, 8, 17));
    expect(formatTime(stamp, 'en')).toMatch(/^Tuesday 09:10/);
    vi.setSystemTime(new Date(2026, 8, 30));
    expect(formatTime(stamp, 'zh')).toContain('2026/09/15');
    expect(formatDate(stamp, 'en')).toBe('9/15/2026');
    expect(formatTime('invalid')).toBe('');
  });
});
