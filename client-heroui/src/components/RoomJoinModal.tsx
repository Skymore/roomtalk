import React from 'react';
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button, Input } from '@heroui/react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Room } from '../utils/types';
import { HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE } from '../utils/accessibility';

interface RoomJoinModalProps {
  roomToJoin: Room | null;
  requiresPassword: boolean;
  passwordRejected?: boolean;
  handleConfirmJoin: (confirmed: boolean, password?: string) => void;
}

export const RoomJoinModal: React.FC<RoomJoinModalProps> = ({
  roomToJoin,
  requiresPassword,
  passwordRejected = false,
  handleConfirmJoin
}) => {
  const { t } = useTranslation();
  const [password, setPassword] = React.useState<string>();

  React.useLayoutEffect(() => {
    setPassword(undefined);
  }, [roomToJoin?.id, requiresPassword, passwordRejected]);

  if (!roomToJoin) return null;

  const invalid = passwordRejected && password === undefined;
  const cancel = () => handleConfirmJoin(false);
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!requiresPassword) {
      handleConfirmJoin(true);
    } else if (password?.trim()) {
      handleConfirmJoin(true, password);
      setPassword(undefined);
    }
  };

  return (
    <Modal isOpen hideCloseButton onClose={cancel} scrollBehavior="inside" shadow="none"
      classNames={{ wrapper: 'roomtalk-modal-viewport' }}>
      <ModalContent className="rounded-xl">
        <ModalHeader className="pb-1 pr-14">{t('confirmJoinTitle')}</ModalHeader>
        <Button type="button" isIconOnly variant="light" aria-label={t('close')} onPress={cancel}
          className="absolute right-1 top-1 size-11 rounded-lg">
          <X size={18} aria-hidden="true" />
        </Button>
        <form className="flex min-h-0 flex-col" onSubmit={submit}>
          <ModalBody className="min-h-0 gap-4">
            <p className="[overflow-wrap:anywhere]">{roomToJoin.name}</p>
            {requiresPassword && (
              <Input
                type="password"
                label={t('password')}
                aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE}
                value={password ?? ''}
                onValueChange={setPassword}
                isInvalid={invalid}
                errorMessage={invalid && <span role="alert">{t('roomPasswordIncorrect')}</span>}
                autoFocus
                isRequired
              />
            )}
          </ModalBody>
          <ModalFooter className="flex-wrap gap-2 pb-[max(env(safe-area-inset-bottom),1rem)]">
            <Button type="button" variant="light" onPress={cancel} className="min-h-11 rounded-lg">
              {t('cancel')}
            </Button>
            <Button type="submit" color="secondary" isDisabled={requiresPassword && !password?.trim()}
              className="min-h-11 rounded-lg">
              {t('join')}
            </Button>
          </ModalFooter>
        </form>
      </ModalContent>
    </Modal>
  );
};
