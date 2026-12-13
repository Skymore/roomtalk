import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Modal, ModalContent } from '@heroui/react';
import { ChevronDown, ChevronLeft, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getRoomCalendar, type MessageContext } from '../utils/socket';
import type { Room } from '../utils/types';

interface CalendarProps {
  room: Room;
  onClose: () => void;
  onJump?: (page: MessageContext) => void;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
const monthStart = (month: number) => new Date(Math.floor(month / 12), month % 12, 1);
const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => first + i);
const iconButton = 'flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-default-200/60 disabled:opacity-25';
const accent = 'text-[#a34d32] dark:text-[#f0a487]';

function Wheel({ label, options, value, onChange }: {
  label: string; options: number[]; value: number; onChange: (value: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const initial = useRef(value);
  const first = options[0];
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = (initial.current - first) * 44;
  }, [first]);
  const select = (n: number) => {
    if (!ref.current || !options.includes(n)) return;
    ref.current.scrollTop = (n - first) * 44;
    onChange(n);
  };
  return (
    <div ref={ref} role="listbox" aria-label={label} tabIndex={0}
      className="relative h-[220px] w-24 snap-y snap-mandatory overflow-y-auto overscroll-contain py-[88px] tabular-nums [scrollbar-width:none]"
      onKeyDown={e => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          select(value + (e.key === 'ArrowUp' ? -1 : 1));
        }
      }}
      onScroll={e => {
        const index = Math.round(e.currentTarget.scrollTop / 44);
        if (options[index] !== undefined) onChange(options[index]);
      }}
    >
      {options.map(n => (
        <div key={n} role="option" aria-selected={n === value} onClick={() => select(n)}
          className="flex h-11 cursor-pointer snap-center items-center justify-center text-lg text-default-500 aria-selected:font-semibold aria-selected:text-foreground">
          {pad(n)}
        </div>
      ))}
    </div>
  );
}

function MonthPicker({ first, last, current, onSelect, onCancel }: {
  first: number; last: number; current: number; onSelect: (month: number) => void; onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [year, setYear] = useState(Math.floor(current / 12));
  const [month, setMonth] = useState(current % 12 + 1);
  const years = range(Math.floor(first / 12), Math.floor(last / 12));
  const months = range(Math.max(1, first - year * 12 + 1), Math.min(12, last - year * 12 + 1));
  const selected = Math.min(Math.max(months[0], month), months[months.length - 1]);
  return (
    <Modal isOpen placement="bottom-center" hideCloseButton onClose={onCancel}
      classNames={{ base: 'm-0 rounded-b-none bg-[#faf9f5] dark:bg-[#222220] sm:mb-6 sm:rounded-2xl' }}>
      <ModalContent aria-label={t('selectChatDate')}>
        <h3 className="border-b border-divider p-5 font-semibold">{t('selectChatDate')}</h3>
        <div className="relative my-2 flex justify-center">
          <div className="pointer-events-none absolute inset-x-4 top-[88px] h-11 rounded-xl bg-default-200/70" />
          <Wheel label={t('calendarYear')} options={years} value={year} onChange={setYear} />
          <Wheel key={year} label={t('calendarMonth')} options={months} value={selected} onChange={setMonth} />
        </div>
        <div className="flex justify-center gap-4 px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <button className="h-11 w-32 rounded-xl bg-default-200" onClick={onCancel}>{t('cancel')}</button>
          <button className="h-11 w-32 rounded-xl bg-[#a95135] font-medium text-white"
            onClick={() => onSelect(year * 12 + selected - 1)}>{t('calendarConfirm')}</button>
        </div>
      </ModalContent>
    </Modal>
  );
}

function CalendarGrid({ dates, onSelect }: { dates: string[]; onSelect: (day: string) => void }) {
  const { t, i18n } = useTranslation();
  const today = dayKey(new Date());
  const first = monthIndex(dates[0]);
  const finalDay = dates[dates.length - 1] > today ? dates[dates.length - 1] : today;
  const last = monthIndex(finalDay);
  const [visible, setVisible] = useState(last);
  const [picker, setPicker] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const datesSet = useMemo(() => new Set(dates), [dates]);
  const monthTitle = useMemo(() => new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'long' }), [i18n.language]);
  const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: 'narrow' });
  const jumpToMonth = (month: number) => {
    const el = scroller.current;
    if (el) {
      // The final month may be shorter than the viewport. Leave space for it to reach the top.
      el.style.paddingBottom = '';
      const target = (el.children[month - first] as HTMLElement).offsetTop;
      const gap = target + el.clientHeight - el.scrollHeight;
      if (gap > 0) el.style.paddingBottom = (gap + 24) + 'px';
      el.scrollTop = target;
    }
    setPicker(false);
  };
  const syncMonth = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const sections = el.children;
    let i = sections.length - 1;
    while (i > 0 && (sections[i] as HTMLElement).offsetTop > el.scrollTop + 1) i--;
    setVisible(first + i);
  }, [first]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      syncMonth();
    }
  }, [first, last, syncMonth]);

  return (
    <>
      <button onClick={() => setPicker(true)} className="mx-3 flex min-h-11 items-center gap-1 self-start px-2 text-sm font-medium" aria-haspopup="dialog">
        {monthTitle.format(monthStart(visible))}<ChevronDown size={16} />
      </button>
      <div className="grid grid-cols-7 border-b border-divider px-2 pb-2 text-center text-sm text-default-500">
        {range(0, 6).map(i => <span key={i}>{weekday.format(new Date(2023, 0, 1 + i))}</span>)}
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-6" ref={scroller} onScroll={syncMonth}>
        {range(first, last).map(month => {
          const start = monthStart(month);
          const end = month === last ? Number(finalDay.slice(-2)) : new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
          const prefix = dayKey(start).slice(0, 8);
          return (
            <section key={month} className="pb-3">
              <h3 className="px-3 py-3 text-sm text-default-500">{monthTitle.format(start)}</h3>
              <div className="grid grid-cols-7">
                {range(1, end).map(n => {
                  const day = prefix + pad(n);
                  const active = datesSet.has(day);
                  const isToday = day === today;
                  return (
                    <button key={day} disabled={!active} aria-label={day} aria-current={isToday ? 'date' : undefined}
                      style={n === 1 ? { gridColumnStart: start.getDay() + 1 } : undefined}
                      className="group relative flex h-[54px] items-center justify-center font-medium tabular-nums disabled:cursor-default disabled:font-normal disabled:text-default-400/60"
                      onClick={() => onSelect(day)}>
                      <span className={`flex size-9 items-center justify-center rounded-full ${isToday && active ? 'bg-[#a95135] text-white' : 'group-hover:bg-default-200/60 group-disabled:bg-transparent'}`}>{n}</span>
                      {isToday && <span className={`absolute -bottom-1.5 text-[11px] ${accent}`}>{t('calendarToday')}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      {picker && <MonthPicker first={first} last={last} current={visible} onCancel={() => setPicker(false)}
        onSelect={jumpToMonth} />}
    </>
  );
}

export default function MessageCalendar({ room, onClose, onJump }: CalendarProps) {
  const { t } = useTranslation();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [jumpState, setJumpState] = useState<'idle' | 'loading' | 'failed' | 'empty'>('idle');
  const jump = async (date: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setJumpState('loading');
    try {
      const page = await getRoomCalendar(room.id, controller.signal, { date });
      if (controller.signal.aborted) return;
      if (!page.anchorId) return setJumpState('empty');
      onJump?.(page);
      onClose();
    } catch {
      if (!controller.signal.aborted) setJumpState('failed');
    }
  };
  const [dates, setDates] = useState<string[]>([]);
  const [status, setStatus] = useState<'loading' | 'failed' | 'ready'>('loading');
  useEffect(() => {
    if (status !== 'loading') return;
    const controller = new AbortController();
    getRoomCalendar(room.id, controller.signal).then(page => {
      if (controller.signal.aborted) return;
      setDates(page.dates);
      setStatus('ready');
    }).catch(() => { if (!controller.signal.aborted) setStatus('failed'); });
    return () => controller.abort();
  }, [room.id, status]);
  const heading = t('chatHistory');
  return (
    <Modal isOpen onClose={onClose} hideCloseButton placement="center" size="2xl"
      classNames={{ base: 'm-0 h-dvh max-h-dvh rounded-none bg-[#f5f4ed] text-[#222220] dark:bg-[#141413] dark:text-[#faf9f5] sm:h-[85dvh] sm:rounded-2xl' }}>
      <ModalContent aria-label={heading}>
        <div className="grid grid-cols-[44px_1fr_44px] items-center border-b border-divider px-1 pb-1 pt-[max(4px,env(safe-area-inset-top))]">
          <button className={iconButton} aria-label={t('ariaLabelBack')} onClick={onClose}><ChevronLeft /></button>
          <h2 className="text-center font-semibold">{heading}</h2>
          {jumpState === 'loading' && <LoaderCircle className="animate-spin" aria-label={t('loading')} role="status" />}
        </div>
        {(jumpState === 'failed' || jumpState === 'empty') && (
          <div role="alert" className="p-2 text-center text-sm">{t(jumpState === 'failed' ? 'historyLoadFailed' : 'emptyChatDay')}</div>
        )}
        {status === 'ready' && dates.length ? (
          <CalendarGrid dates={dates} onSelect={jump} />
        ) : (
          <div className="flex flex-1 items-center justify-center gap-3 text-sm">
            {status === 'loading' ? <LoaderCircle className="animate-spin" aria-label={t('loading')} role="status" />
              : status === 'failed' ? <>{t('historyLoadFailed')}<button className={accent} onClick={() => setStatus('loading')}>{t('retry')}</button></>
              : t('noMessages')}
          </div>
        )}
      </ModalContent>
    </Modal>
  );
}
