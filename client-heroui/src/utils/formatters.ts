const LANGUAGE_LOCALES: Record<string, string> = {
  en: 'en-US',
  zh: 'zh-CN',
  hi: 'hi-IN',
  ja: 'ja-JP',
  ko: 'ko-KR',
};

const resolveLocale = (language?: string): string => {
  const normalized = (language || 'en').toLowerCase();
  const baseLanguage = normalized.split('-')[0];

  return LANGUAGE_LOCALES[baseLanguage] || language || 'en-US';
};

// Reuse ICU formatters across rows and streaming updates, but calculate
// relative dates on each render so labels change at local midnight.
let activeFormats: {
  locale: string;
  time?: Intl.DateTimeFormat;
  weekday?: Intl.DateTimeFormat;
  yesterday?: string;
  dateTime?: Intl.DateTimeFormat;
  date?: Intl.DateTimeFormat;
};

const formatsFor = (language?: string) => {
  const locale = resolveLocale(language);
  if (activeFormats?.locale !== locale) activeFormats = { locale };
  return activeFormats;
};

export const formatTime = (timestamp: string, language?: string): string => {
  const date = new Date(timestamp);
  const now = new Date();

  if (!Number.isFinite(date.getTime())) {
    return '';
  }

  const formats = formatsFor(language);
  const { locale } = formats;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDay = Math.round((startOfToday.getTime() - startOfDate.getTime()) / 86_400_000);

  if (diffDay >= 7) {
    formats.dateTime ??= new Intl.DateTimeFormat(locale, {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    return formats.dateTime.format(date);
  }

  formats.time ??= new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
  const time = formats.time.format(date);
  if (diffDay <= 0) return time;
  if (diffDay === 1) {
    formats.yesterday ??= new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day');
    return `${formats.yesterday} ${time}`;
  }
  formats.weekday ??= new Intl.DateTimeFormat(locale, { weekday: 'long' });
  return `${formats.weekday.format(date)} ${time}`;
};

export const formatDate = (dateString: string | number | Date | undefined, language?: string): string => {
  if (!dateString) return '';

  const date = new Date(dateString);
  if (!Number.isFinite(date.getTime())) {
    return '';
  }

  const formats = formatsFor(language);
  formats.date ??= new Intl.DateTimeFormat(formats.locale, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });
  return formats.date.format(date);
};

export const formatUsdCost = (value?: number | null): string => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return '$0.000000';
  }

  if (value < 0.000001) {
    return '<$0.000001';
  }

  if (value < 0.01) {
    return `$${value.toFixed(6)}`;
  }

  if (value < 1) {
    return `$${value.toFixed(4)}`;
  }

  return `$${value.toFixed(2)}`;
};

export const formatPercentage = (value?: number | null): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '0%';
  }

  const bounded = Math.min(Math.max(value, 0), 1);
  return `${Math.round(bounded * 100)}%`;
};
