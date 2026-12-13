import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Modal, ModalContent } from '@heroui/react';
import { ChevronDown, ChevronLeft, ChevronRight, LoaderCircle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getRoomCalendar } from '../utils/socket';
import type { Message, Room } from '../utils/types';
import { MessageItem } from './MessageItem';

interface CalendarProps {
  room: Room;
  onClose: () => void;
  onReply?: (message: Message) => void;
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

function DayMessages({ room, date, onReply, onClose }: CalendarProps & { date: string }) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<Message[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [after, setAfter] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    getRoomCalendar(room.id, controller.signal, date, after).then(page => {
      if (controller.signal.aborted || !('messages' in page)) return;
      setMessages(list => list.concat(page.messages));
      setNext(page.next);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [after, date, retry, room.id]);

  return (
    <div className="roomtalk-timeline min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 py-4">
      {messages.map(message => (
        <MessageItem key={message.id} message={message} roomPermissions={null}
          senderRole={message.clientId === room.creatorId ? 'owner' : null}
          onReply={target => { onReply?.(target); onClose(); }} />
      ))}
      <div className="flex min-h-11 items-center justify-center gap-2 text-sm">
        {loading ? <LoaderCircle className="animate-spin" role="status" aria-label={t('loading')} />
          : failed ? <>{t('historyLoadFailed')}<button className={accent} onClick={() => setRetry(n => n + 1)}>{t('retry')}</button></>
          : next !== null ? <button className={`min-h-11 ${accent}`} onClick={() => setAfter(next)}>{t('loadMore')}</button>
          : !messages.length && t('emptyChatDay')}
      </div>
    </div>
  );
}

export default function MessageCalendar({ room, onClose, onReply }: CalendarProps) {
  const { t, i18n } = useTranslation();
  const [dates, setDates] = useState<string[]>([]);
  const [date, setDate] = useState('');
  const [status, setStatus] = useState<'loading' | 'failed' | 'ready'>('loading');
  useEffect(() => {
    if (status !== 'loading') return;
    const controller = new AbortController();
    getRoomCalendar(room.id, controller.signal).then(page => {
      if (controller.signal.aborted || !('dates' in page)) return;
      setDates(page.dates);
      setStatus('ready');
    }).catch(() => { if (!controller.signal.aborted) setStatus('failed'); });
    return () => controller.abort();
  }, [room.id, status]);
  const dayIndex = dates.indexOf(date);
  const heading = date
    ? new Date(date + 'T12:00:00').toLocaleDateString(i18n.language, { dateStyle: 'long' })
    : t('findByDate');
  return (
    <Modal isOpen onClose={onClose} hideCloseButton placement="center" size="2xl"
      classNames={{ base: 'm-0 h-dvh max-h-dvh rounded-none bg-[#f5f4ed] text-[#222220] dark:bg-[#141413] dark:text-[#faf9f5] sm:h-[85dvh] sm:rounded-2xl' }}>
      <ModalContent aria-label={heading}>
        <div className="grid grid-cols-[44px_1fr_44px] items-center border-b border-divider px-1 pb-1 pt-[max(4px,env(safe-area-inset-top))]">
          <button className={iconButton} aria-label={t('ariaLabelBack')} onClick={() => date ? setDate('') : onClose()}><ChevronLeft /></button>
          <div className="flex items-center justify-center">
            {date && <button className={iconButton} aria-label={t('previousChatDay')} disabled={dayIndex <= 0} onClick={() => setDate(dates[dayIndex - 1])}><ChevronLeft size={16} /></button>}
            <h2 className="text-center font-semibold">{heading}</h2>
            {date && <button className={iconButton} aria-label={t('nextChatDay')} disabled={dayIndex >= dates.length - 1} onClick={() => setDate(dates[dayIndex + 1])}><ChevronRight size={16} /></button>}
          </div>
          {date && <button className={iconButton} aria-label={t('close')} onClick={onClose}><X size={20} /></button>}
        </div>
        {status === 'ready' && dates.length ? (
          <div className={date ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
            <CalendarGrid dates={dates} onSelect={setDate} />
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center gap-3 text-sm">
            {status === 'loading' ? <LoaderCircle className="animate-spin" aria-label={t('loading')} role="status" />
              : status === 'failed' ? <>{t('historyLoadFailed')}<button className={accent} onClick={() => setStatus('loading')}>{t('retry')}</button></>
              : t('noMessages')}
          </div>
        )}
        {date && <DayMessages key={date} room={room} date={date} onClose={onClose} onReply={onReply} />}
      </ModalContent>
    </Modal>
  );
}
