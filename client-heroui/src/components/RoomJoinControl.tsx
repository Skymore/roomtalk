import React from 'react';
import { Button, Input } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { getKeyboardCompositionSnapshot, isConfirmingIMEComposition } from '../utils/keyboardComposition';
import { parseRoomJoinInput } from '../utils/roomState';

export interface RoomJoinInput {
  shared: boolean;
  isCurrent: () => boolean;
  reportError: (message: string) => void;
  clear: () => void;
}

export type RoomJoinHandler = (roomId: string, input?: RoomJoinInput) => void;

interface RoomJoinControlProps {
  value: string;
  onValueChange: (value: string) => void;
  onJoin: RoomJoinHandler;
  sidebar?: boolean;
  containerClassName?: string;
  inputHeightClassName?: string;
  buttonClassName?: string;
}

export const RoomJoinControl: React.FC<RoomJoinControlProps> = ({
  value,
  onValueChange,
  onJoin,
  sidebar = false,
  containerClassName = 'flex',
  inputHeightClassName = 'h-10',
  buttonClassName = 'h-10 min-w-[100px]',
}) => {
  const { t } = useTranslation();
  const [error, setError] = React.useState('');
  const composing = React.useRef(false);
  const compositionEndedAt = React.useRef(0);
  const revision = React.useRef(0);
  // The sidebar keeps the value when collapsed but replaces the input.
  React.useEffect(() => () => { revision.current++; }, []);

  const submit = () => {
    if (!value.trim()) return;
    const target = parseRoomJoinInput(value, window.location);
    if (!target) {
      setError(t('invalidRoomIdOrLink'));
      return;
    }
    setError('');
    const current = ++revision.current;
    const isCurrent = () => current === revision.current;
    onJoin(target.roomId, {
      shared: target.shared,
      isCurrent,
      reportError: setError,
      clear: () => { if (isCurrent()) onValueChange(''); },
    });
  };

  return (
    <div className={containerClassName}>
      <Input
        placeholder={t('enterRoomId')}
        value={value}
        onChange={(event) => {
          revision.current++;
          setError('');
          onValueChange(event.target.value);
        }}
        aria-label={t(sidebar ? 'enterRoomIdInSidebar' : 'enterRoomId')}
        isInvalid={!!error}
        errorMessage={error || undefined}
        className="min-w-0 flex-grow"
        classNames={{
          input: inputHeightClassName,
          inputWrapper: `${inputHeightClassName} rounded-r-none bg-[#faf9f5] border border-[#dedbd0] dark:bg-[#1d1d1b] dark:border-[#30302e]`,
        }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => {
          composing.current = false;
          compositionEndedAt.current = Date.now();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || isConfirmingIMEComposition(getKeyboardCompositionSnapshot(
            event, composing.current, compositionEndedAt.current
          ))) return;
          event.preventDefault();
          submit();
        }}
      />
      <Button
        onPress={submit}
        isDisabled={!value.trim()}
        aria-label={t(sidebar ? 'joinRoomFromSidebar' : 'joinButton')}
        color="secondary"
        className={`${buttonClassName} rounded-l-none bg-[#30302e] px-4 text-sm text-[#faf9f5] dark:bg-[#faf9f5] dark:text-[#141413]`}
      >
        {t('joinButton')}
      </Button>
    </div>
  );
};
