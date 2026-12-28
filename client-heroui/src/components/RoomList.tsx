import React, { useEffect, useRef, useState } from 'react';
import {
  addToast,
  Button,
  useDisclosure,
} from '@heroui/react';
import { Icon } from '@iconify/react';
import { useTranslation } from 'react-i18next';
import { CodeAgentBackend, Room, RoomRenameHandler, RoomType } from '../utils/types';
import { createRoom } from '../utils/socket';
import { buildRoomShareUrl, validateRoomName } from '../utils/roomState';
import { RoomCard } from './RoomCard';
import { RoomCreateModal, RoomCreateOptions } from './RoomCreateModal';
import { RoomJoinControl } from './RoomJoinControl';
import { RoomRenameModal } from './RoomRenameModal';
import { AppConfirmDialog } from './AppActionDialog';

interface RoomListProps {
  rooms: Room[];
  isLoading?: boolean;
  onRoomSelect: (room: Room) => void;
  onRoomSelectById: (roomId: string) => void;
  handleDeleteRoom: (roomId: string) => void;
  handleRenameRoom: RoomRenameHandler;
  clientId: string;
  username: string;
  isCodeAgentEnabled: boolean;
  codeAgentDefaultBackend?: CodeAgentBackend;
  onModalTaskStart?: () => void;
}

export const RoomList: React.FC<RoomListProps> = ({ rooms, isLoading = false, onRoomSelect, onRoomSelectById, handleDeleteRoom, handleRenameRoom, clientId, username, isCodeAgentEnabled, codeAgentDefaultBackend = 'code-agent', onModalTaskStart }) => {
  const { t } = useTranslation();
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomDescription, setNewRoomDescription] = useState('');
  const [newRoomType, setNewRoomType] = useState<RoomType>('chat');
  const [isCreating, setIsCreating] = useState(false);
  const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null);
  const [copiedRoomId, setCopiedRoomId] = useState<string | null>(null);
  const [joinRoomId, setJoinRoomId] = useState('');
  const [roomToDelete, setRoomToDelete] = useState<Room | null>(null);
  const [roomToRename, setRoomToRename] = useState<Room | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const copyFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCopyFeedbackTimer = () => {
    if (copyFeedbackTimerRef.current) {
      clearTimeout(copyFeedbackTimerRef.current);
      copyFeedbackTimerRef.current = null;
    }
  };

  useEffect(() => {
    return clearCopyFeedbackTimer;
  }, []);

  const showCopiedLink = (roomId: string) => {
    clearCopyFeedbackTimer();
    setCopiedLinkId(roomId);
    setCopiedRoomId(null);
    copyFeedbackTimerRef.current = setTimeout(() => {
      setCopiedLinkId(current => current === roomId ? null : current);
      copyFeedbackTimerRef.current = null;
    }, 2000);
  };

  const showCopiedRoomId = (roomId: string) => {
    clearCopyFeedbackTimer();
    setCopiedRoomId(roomId);
    setCopiedLinkId(null);
    copyFeedbackTimerRef.current = setTimeout(() => {
      setCopiedRoomId(current => current === roomId ? null : current);
      copyFeedbackTimerRef.current = null;
    }, 2000);
  };

  const handleCreateRoom = async (options: RoomCreateOptions) => {
    const validation = validateRoomName(newRoomName);

    if (!validation.ok) {
      setNameError(t(validation.errorKey));
      return;
    }

    setNameError(null);
    setCreateError(null);
    setIsCreating(true);
    try {
      const roomId = await createRoom(validation.name, newRoomDescription, {
        password: options.password,
        postingSchedule: options.postingSchedule,
        type: isCodeAgentEnabled ? (options.type || newRoomType) : 'chat',
        codeAgentBackend: isCodeAgentEnabled && (options.type || newRoomType) === 'codeAgent'
          ? codeAgentDefaultBackend
          : undefined,
      });
      setNewRoomName('');
      setNewRoomDescription('');
      setNewRoomType('chat');
      onClose();
      onRoomSelectById(roomId as string);
    } catch (error) {
      console.error('Error creating room:', error);
      setCreateError(error instanceof Error ? error.message : t('createRoomFailed'));
    } finally {
      setIsCreating(false);
    }
  };

  const handleJoinRoom = () => {
    const trimmedId = joinRoomId.trim();
    if (!trimmedId) return;
    onRoomSelectById(trimmedId);
    setJoinRoomId('');
  };

  const handleOpenCreateModal = () => {
    onModalTaskStart?.();
    setNewRoomName(`${username}'s Room`);
    setNewRoomDescription('');
    setNewRoomType('chat');
    setNameError(null);
    setCreateError(null);
    onOpen();
  };

  const openDeleteModal = (room: Room) => {
    onModalTaskStart?.();
    setRoomToDelete(room);
  };

  const openRenameModal = (room: Room) => {
    onModalTaskStart?.();
    setRoomToRename(room);
  };

  const confirmRoomDelete = () => {
    if (roomToDelete) {
      handleDeleteRoom(roomToDelete.id);
    }
    setRoomToDelete(null);
  };

  const handleCopyRoomLink = (roomId: string) => {
    const roomUrl = buildRoomShareUrl(window.location.origin, window.location.pathname, roomId);

    navigator.clipboard.writeText(roomUrl)
      .then(() => showCopiedLink(roomId))
      .catch(err => {
        console.error('Could not copy URL:', err);
        addToast({ title: t('shareFailed'), severity: 'danger', timeout: 4500 });
      });
  };

  const handleCopyRoomId = (roomId: string) => {
    navigator.clipboard.writeText(roomId)
      .then(() => showCopiedRoomId(roomId))
      .catch(err => {
        console.error('Could not copy Room ID:', err);
        addToast({ title: t('copyFailed'), severity: 'danger', timeout: 4500 });
      });
  };

  const handleRoomNameChange = (value: string) => {
    setNewRoomName(value);
    setNameError(null);
    setCreateError(null);
  };

  const createModal = (
    <RoomCreateModal
      isOpen={isOpen}
      onClose={onClose}
      roomName={newRoomName}
      roomDescription={newRoomDescription}
      roomType={newRoomType}
      nameError={nameError}
      createError={createError}
      isCreating={isCreating}
      isCodeAgentEnabled={isCodeAgentEnabled}
      onRoomNameChange={handleRoomNameChange}
      onRoomDescriptionChange={setNewRoomDescription}
      onRoomTypeChange={setNewRoomType}
      onCreate={handleCreateRoom}
    />
  );

  if (isLoading && rooms.length === 0) {
    return (
      <div className="mx-auto flex h-full max-w-3xl flex-col p-4 md:p-6" role="status" aria-live="polite" aria-busy="true">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-serif text-2xl font-medium text-[#141413] dark:text-[#faf9f5]">{t('chatRooms')}</h2>
          <Icon icon="lucide:loader-circle" className="h-5 w-5 motion-safe:animate-spin text-[#c96442] dark:text-[#d97757]" aria-hidden="true" />
          <span className="sr-only">{t('loading')}</span>
        </div>
        {createModal}
      </div>
    );
  }

  if (rooms.length === 0) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-5 p-4 text-center">
        <h2 className="font-serif text-xl font-medium text-[#141413] dark:text-[#faf9f5]">{t('noRoomsAvailable')}</h2>

        <div className="flex w-full max-w-md flex-col gap-2 sm:flex-row">
          <RoomJoinControl
            value={joinRoomId}
            onValueChange={setJoinRoomId}
            onJoin={handleJoinRoom}
            containerClassName="flex min-w-0 flex-1"
            inputHeightClassName="h-12"
            buttonClassName="h-12 min-w-[88px]"
          />
          <Button
            color="secondary"
            onPress={handleOpenCreateModal}
            className="h-12 w-full rounded-lg bg-secondary px-4 text-sm font-medium text-secondary-foreground sm:w-auto sm:min-w-[104px]"
          >
            {t('create')}
          </Button>
        </div>

        {createModal}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl p-4 md:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-serif text-2xl font-medium text-[#141413] dark:text-[#faf9f5]">{t('chatRooms')}</h2>
        <div className="flex w-full flex-col gap-2 sm:flex-row md:w-auto">
          <RoomJoinControl
            value={joinRoomId}
            onValueChange={setJoinRoomId}
            onJoin={handleJoinRoom}
            containerClassName="flex min-w-0 flex-1 md:flex-none"
            buttonClassName="h-10 min-w-[88px]"
          />
          <Button
            color="secondary"
            onPress={handleOpenCreateModal}
            className="h-10 w-full rounded-lg bg-secondary px-4 text-sm font-medium text-secondary-foreground sm:w-auto sm:min-w-[104px]"
          >
            {t('create')}
          </Button>
        </div>
      </div>

      <ul className="divide-y divide-[#dedbd0] dark:divide-[#30302e]">
        {rooms.map(room => (
          <RoomCard
            key={room.id}
            room={room}
            clientId={clientId}
            copiedRoomId={copiedRoomId}
            copiedLinkId={copiedLinkId}
            onSelect={onRoomSelect}
            onCopyRoomId={handleCopyRoomId}
            onCopyRoomLink={handleCopyRoomLink}
            onRename={openRenameModal}
            onDelete={openDeleteModal}
            codeAgentDefaultBackend={codeAgentDefaultBackend}
          />
        ))}
      </ul>

      <AppConfirmDialog
        isOpen={roomToDelete !== null}
        title={t('confirmDeleteRoomTitle')}
        description={t('confirmDeleteRoomDescription', { roomName: roomToDelete?.name })}
        confirmLabel={t('delete')}
        tone="danger"
        onClose={() => setRoomToDelete(null)}
        onConfirm={confirmRoomDelete}
      />

      {createModal}
      <RoomRenameModal
        isOpen={!!roomToRename}
        room={roomToRename}
        onClose={() => setRoomToRename(null)}
        onRename={handleRenameRoom}
      />
    </div>
  );
};
