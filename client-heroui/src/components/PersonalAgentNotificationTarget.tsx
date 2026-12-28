import React from 'react';
import { Button, Modal, ModalBody, ModalContent, ModalHeader, Spinner } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import {
  answerPersonalAgentTaskInput,
  markPersonalAgentNotificationRead,
  readPersonalAgentNotificationTarget,
} from '../utils/personalAgent';
import { PersonalAgentTaskDetailView } from './PersonalAgentTaskDetail';

interface TargetProps {
  clientId: string;
  notificationId: string;
  onClose: () => void;
  onConsumed: () => void;
  showError: (message: string) => void;
}

export const PersonalAgentNotificationTarget = (props: TargetProps) =>
  <NotificationTarget key={JSON.stringify([props.clientId, props.notificationId])} {...props} />;

function NotificationTarget({ clientId, notificationId, onClose, onConsumed, showError }: TargetProps) {
  const { t } = useTranslation();
  const [roomId, setRoomId] = React.useState('');
  const [failure, setFailure] = React.useState('');
  const [attempt, setAttempt] = React.useState(0);
  const [readError, setReadError] = React.useState(false);

  React.useEffect(() => {
    let current = true;
    setFailure('');
    void readPersonalAgentNotificationTarget(clientId, notificationId).then(target => {
      if (current) setRoomId(target.roomId);
    }).catch(error => {
      if (current) setFailure([401, 403, 404].includes(error.status)
        ? 'personalPendingUnavailable' : 'personalNotificationsLoadFailed');
    });
    return () => { current = false; };
  }, [attempt, clientId, notificationId]);

  React.useEffect(() => {
    if (roomId || failure === 'personalPendingUnavailable') onConsumed();
  }, [roomId, failure, onConsumed]);

  React.useEffect(() => {
    if (readError) showError(t('personalNotificationsLoadFailed'));
  }, [readError, showError, t]);

  if (roomId) return <PersonalAgentTaskDetailView clientId={clientId} roomId={roomId} isOpen
    onClose={onClose} onLoaded={() => {
      void markPersonalAgentNotificationRead(clientId, notificationId).catch(() => setReadError(true));
    }}
    onSubmit={async (request, answer) => { await answerPersonalAgentTaskInput(clientId, roomId, request.id, answer); }} />;

  return <Modal isOpen onClose={onClose}>
    <ModalContent className="personal-agent-theme">
      <ModalHeader>{t('personalTaskDetail')}</ModalHeader>
      <ModalBody className="pb-6">
        {failure ? <>
          <p role="alert">{t(failure)}</p>
          {failure === 'personalNotificationsLoadFailed' &&
            <Button onPress={() => setAttempt(value => value + 1)}>{t('retry')}</Button>}
          <Button variant="light" onPress={onClose}>{t('close')}</Button>
        </> : <Spinner label={t('loading')} />}
      </ModalBody>
    </ModalContent>
  </Modal>;
}
