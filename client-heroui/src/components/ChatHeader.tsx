import React, { useEffect, useRef, useState } from 'react';
import {
  Button,
  Chip,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  Popover,
  PopoverTrigger,
  PopoverContent,
  Tooltip,
} from '@heroui/react';
import { Icon } from "@iconify/react";
import { BellOff, ChevronLeft, Ellipsis, LoaderCircle, RefreshCw } from 'lucide-react';
import { useTranslation } from "react-i18next";
import { CodeAgentBackend, CodeAgentMode, Room, RoomOnlineMember, RoomPermissions, RoomRenameHandler } from "../utils/types";
import { getRoomMembers } from "../utils/socket";
import { RoomSettingsModal } from './RoomSettingsModal';
import { useIsTouchDevice } from "../hooks/useIsTouchDevice";
import { PostingScheduleDetails } from './PostingScheduleDetails';
import { getCodeAgentBackend } from '../utils/codeAgent';
import type { EnsureRoomSessionReady } from '../utils/roomSessionController';
import { getRoomNotificationsMuted, setRoomNotificationsMuted } from '../utils/pushNotifications';

const MessageCalendar = React.lazy(() => import('./MessageCalendar'));

interface ChatHeaderProps {
  onHistoryJump?: (page: import('../utils/socket').MessageContext) => void;
  onExport?: () => void;
  currentRoom: Room;
  memberCount: number | null;
  isRestoringRoom: boolean;
  showRoomSessionSpinner?: boolean;
  isRoomSessionReady: boolean;
  canUseRetainedRoomAccess: boolean;
  ensureRoomSessionReady: EnsureRoomSessionReady;
  onRetryRoomSession: () => void;
  handleCopyToClipboard: (text: string) => void;
  handleShareRoom: () => void;
  handleToggleSave: () => void;
  handleLeaveRoom: () => void;
  isRoomSaved: (roomId: string) => boolean;
  setView: (view: "chat" | "rooms" | "saved" | "settings") => void;
  clearRoomUrlParam: () => void;
  handleClearChatMessages: (confirmation: string) => unknown;
  handleDeleteRoom: (roomId: string) => void;
  handleRenameRoom: RoomRenameHandler;
  roomPermissions: RoomPermissions | null;
  clientId: string;
  codeAgentAvailableModes?: CodeAgentMode[];
  codeAgentDefaultMode?: CodeAgentMode;
  codeAgentAvailableBackends?: CodeAgentBackend[];
  codeAgentDefaultBackend?: CodeAgentBackend;
  roomTools?: React.ReactNode;
  onRoomUpdated: (room: Room) => void;
  showSuccess?: (message: string) => void;
  showError?: (message: string) => void;
}

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  currentRoom,
  memberCount,
  isRestoringRoom,
  showRoomSessionSpinner = isRestoringRoom,
  isRoomSessionReady,
  canUseRetainedRoomAccess,
  ensureRoomSessionReady,
  onRetryRoomSession,
  handleCopyToClipboard,
  handleShareRoom,
  handleToggleSave,
  handleLeaveRoom,
  isRoomSaved,
  setView,
  clearRoomUrlParam,
  handleClearChatMessages,
  handleDeleteRoom,
  handleRenameRoom,
  roomPermissions,
  clientId,
  codeAgentAvailableModes,
  codeAgentDefaultMode,
  codeAgentAvailableBackends,
  codeAgentDefaultBackend = 'code-agent',
  onHistoryJump,
  onExport,
  roomTools,
  onRoomUpdated,
  showSuccess,
  showError,
}) => {
  const { t } = useTranslation();
  const isTouchDevice = useIsTouchDevice();
  const isSaved = isRoomSaved(currentRoom.id);
  const [calendarRoomId, setCalendarRoomId] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isScheduleOpen, setIsScheduleOpen] = useState(false);
  const [onlineMembers, setOnlineMembers] = useState<RoomOnlineMember[]>([]);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);
  const [copiedRoomId, setCopiedRoomId] = useState(false);
  const [roomNotificationsMuted, setRoomNotificationsMutedState] = useState<boolean | null>(null);
  const [isUpdatingRoomNotifications, setIsUpdatingRoomNotifications] = useState(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const membersRequestGenerationRef = useRef(0);
  const notificationSessionRef = useRef(0);
  const hasPostingSchedule = Boolean(currentRoom.postingSchedule?.enabled);
  const codeAgentBackend = getCodeAgentBackend(currentRoom, codeAgentDefaultBackend);
  const isCodeAgent = codeAgentBackend !== null;

  useEffect(() => () => {
    if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
  }, []);

  useEffect(() => {
    membersRequestGenerationRef.current += 1;
    setOnlineMembers([]);
    setIsLoadingMembers(false);
    setCalendarRoomId(null);
  }, [currentRoom.id]);

  useEffect(() => {
    const session = notificationSessionRef.current;
    setRoomNotificationsMutedState(null);
    setIsUpdatingRoomNotifications(false);
    if (!canUseRetainedRoomAccess) return;

    setIsUpdatingRoomNotifications(true);
    void getRoomNotificationsMuted(currentRoom.id)
      .then(muted => {
        if (notificationSessionRef.current === session) setRoomNotificationsMutedState(muted);
      })
      .catch(() => undefined)
      .finally(() => {
        if (notificationSessionRef.current === session) setIsUpdatingRoomNotifications(false);
      });
    return () => { notificationSessionRef.current += 1; };
  }, [canUseRetainedRoomAccess, currentRoom.id, clientId]);

  useEffect(() => {
    if (!isRoomSessionReady) {
      setIsSettingsOpen(false);
    }
  }, [isRoomSessionReady]);

  const handleCopyRoomId = () => {
    handleCopyToClipboard(currentRoom.id);
    setCopiedRoomId(true);
    if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    copyTimeoutRef.current = setTimeout(() => setCopiedRoomId(false), 2000);
  };

  const handleMembersOpenChange = async (isOpen: boolean) => {
    if (!isOpen) {
      membersRequestGenerationRef.current += 1;
      setIsLoadingMembers(false);
      return;
    }
    if (!canUseRetainedRoomAccess) {
      return;
    }
    const requestGeneration = ++membersRequestGenerationRef.current;
    setIsLoadingMembers(true);
    try {
      await ensureRoomSessionReady(currentRoom.id);
      const members = await getRoomMembers(currentRoom.id);
      if (membersRequestGenerationRef.current === requestGeneration) {
        setOnlineMembers(members);
      }
    } catch {
      if (membersRequestGenerationRef.current === requestGeneration) {
        setOnlineMembers([]);
      }
    } finally {
      if (membersRequestGenerationRef.current === requestGeneration) {
        setIsLoadingMembers(false);
      }
    }
  };

  const onConfirmLeave = () => {
    handleLeaveRoom();
    setView('rooms');
    clearRoomUrlParam();
  };

  const handleToggleRoomNotifications = async () => {
    if (!canUseRetainedRoomAccess || isUpdatingRoomNotifications) return;
    const session = notificationSessionRef.current;
    setIsUpdatingRoomNotifications(true);
    try {
      await ensureRoomSessionReady(currentRoom.id);
      if (notificationSessionRef.current !== session) return;
      if (roomNotificationsMuted === null) {
        const muted = await getRoomNotificationsMuted(currentRoom.id);
        if (notificationSessionRef.current === session) setRoomNotificationsMutedState(muted);
        return;
      }
      const savedMuted = await setRoomNotificationsMuted(currentRoom.id, !roomNotificationsMuted);
      if (notificationSessionRef.current !== session) return;
      setRoomNotificationsMutedState(savedMuted);
      showSuccess?.(t(savedMuted ? 'roomNotificationsMuted' : 'roomNotificationsUnmuted'));
    } catch {
      if (notificationSessionRef.current === session) showError?.(t('roomNotificationPreferenceUpdateFailed'));
    } finally {
      if (notificationSessionRef.current === session) setIsUpdatingRoomNotifications(false);
    }
  };

  return (
    <>
    <header className={`safe-top grid shrink-0 items-center border-b border-[#dedbd0] bg-[#faf9f5]/95 px-1 backdrop-blur-md dark:border-[#30302e] dark:bg-[#1d1d1b]/95 md:flex md:min-h-16 md:px-4 md:py-1 ${
      roomTools || !isRoomSessionReady
        ? 'grid-cols-[5.5rem_minmax(0,1fr)_5.5rem]'
        : 'grid-cols-[2.75rem_minmax(0,1fr)_2.75rem]'
    }`}>
      <div className="flex items-center">
        <Button
          isIconOnly
          variant="light"
          aria-label={t('ariaLabelBack')}
          onPress={() => {
            setView("rooms");
            clearRoomUrlParam();
          }}
          className="h-11 w-11 min-w-11 rounded-full text-[#a34d32] dark:text-[#f0a487] md:hidden"
        >
          <ChevronLeft className="h-6 w-6" />
        </Button>
        {showRoomSessionSpinner ? (
          <LoaderCircle aria-label={t('loading')} className="mx-2 h-4 w-4 shrink-0 animate-spin text-[#c96442] dark:text-[#d97757]" />
        ) : !isRoomSessionReady && !isRestoringRoom ? (
          <Button
            isIconOnly
            variant="light"
            aria-label={t('retry')}
            onPress={onRetryRoomSession}
            className="h-11 w-11 min-w-11 rounded-full text-[#a34d32] dark:text-[#f0a487] md:mr-1"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
      <div className="relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 whitespace-nowrap md:flex-row md:justify-start md:gap-2 md:pr-1">
          <h2 data-testid="chat-room-title" className="flex min-w-0 max-w-full items-center gap-1 text-base font-semibold leading-tight text-[#141413] dark:text-[#faf9f5] md:max-w-[360px] md:font-serif md:text-lg md:font-medium">
            {roomNotificationsMuted ? (
              <BellOff
                aria-label={t('roomNotificationsMuted')}
                data-testid="room-notifications-muted-icon"
                className="h-3.5 w-3.5 flex-shrink-0 text-[#8a8880] dark:text-[#aaa79e]"
              />
            ) : null}
            <span className="min-w-0 truncate">{currentRoom.name}</span>
          </h2>
          {isCodeAgent && (
            <Chip
              size="sm"
              variant="flat"
              startContent={<Icon icon="lucide:terminal" className="h-3 w-3" />}
              classNames={{
                base: 'hidden h-6 flex-shrink-0 border border-[#c96442]/40 bg-[#c96442]/10 px-1.5 text-[#a34d32] dark:text-[#f0a487] lg:inline-flex',
                content: 'px-0 text-[11px] font-semibold',
              }}
            >
              {t('codeAgentRoomType')}
            </Chip>
          )}
          <Popover placement="bottom" onOpenChange={handleMembersOpenChange}>
            <PopoverTrigger>
              <button
                type="button"
                disabled={!canUseRetainedRoomAccess}
                data-testid="room-member-count"
                aria-label={t('onlineMembers')}
                className="flex max-w-full shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-[#5e5d59] transition-colors before:absolute before:inset-0 hover:bg-[#e8e6dc] disabled:cursor-not-allowed disabled:opacity-50 dark:text-[#b0aea5] dark:hover:bg-[#30302e] md:min-h-8 md:before:hidden"
              >
                <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full md:hidden ${isRoomSessionReady && memberCount ? 'bg-[#329565] dark:bg-[#69ce91]' : 'bg-[#aaa79e]'}`} />
                <span className="truncate md:hidden">{t('roomOnlineCount', { value: memberCount ?? '…' })}</span>
                <Icon icon="lucide:users" className="hidden md:block" width={14} />
                <span className="hidden md:inline">{memberCount ?? '…'}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent className="max-h-64 w-52 items-stretch overflow-y-auto p-2">
              <div className="mb-1 px-1 text-xs font-medium text-[#5e5d59] dark:text-[#b0aea5]">
                {t('onlineMembers')}{memberCount != null ? ` (${memberCount})` : ''}
              </div>
              {isLoadingMembers ? (
                <div className="flex items-center justify-center py-3">
                  <LoaderCircle className="h-4 w-4 animate-spin text-[#c96442] dark:text-[#d97757]" />
                </div>
              ) : onlineMembers.length === 0 ? (
                <div className="px-1 py-2 text-xs text-[#5e5d59] dark:text-[#b0aea5]">{t('noOnlineMembers')}</div>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {onlineMembers.map((member) => (
                    <li
                      key={member.clientId}
                      className="flex items-center gap-2 rounded-md px-1 py-1 text-sm text-[#141413] dark:text-[#faf9f5]"
                    >
                      <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[#3aa76d]" />
                      <span className="truncate">
                        {member.nickname || t('anonymousUser')}
                        {member.clientId === clientId ? ` (${t('you')})` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </PopoverContent>
          </Popover>
          <Tooltip
            content={copiedRoomId ? t('copied') : t('clickToCopyRoomId')}
            isOpen={copiedRoomId ? true : undefined}
            isDisabled={isTouchDevice && !copiedRoomId}
          >
            <button
              type="button"
              aria-label={t('clickToCopyRoomId')}
              className="hidden min-h-8 min-w-0 cursor-pointer items-center rounded-md px-1.5 text-xs text-[#5e5d59] transition-colors hover:bg-[#e8e6dc] dark:text-[#b0aea5] dark:hover:bg-[#30302e] md:flex"
              onClick={handleCopyRoomId}
            >
              <Icon icon="lucide:hash" className="mr-1 flex-shrink-0" width={14} />
              <span className="truncate">
                {currentRoom.id.length > 10 ? `${currentRoom.id.substring(0, 8)}...` : currentRoom.id}
              </span>
              <Icon
                icon={copiedRoomId ? 'lucide:check' : 'lucide:copy'}
                className={`ml-1 flex-shrink-0 transition-colors ${copiedRoomId ? 'text-[#3aa76d]' : 'text-[#5e5d59] dark:text-[#b0aea5]'}`}
                width={12}
              />
            </button>
          </Tooltip>
      </div>
      <div className="flex shrink-0 items-center justify-end md:gap-2">
        {roomTools}
        <Tooltip content={isSaved ? t('unsave') : t('saveAction')}>
          <Button
            size="sm"
            variant={isSaved ? 'flat' : 'light'}
            isDisabled={!canUseRetainedRoomAccess}
            onPress={handleToggleSave}
            aria-label={`${isSaved ? t('unsave') : t('saveAction')} ${t('room')}`}
            className={`hidden rounded-lg px-3 md:inline-flex ${
              isSaved
                ? 'bg-[#e8e6dc] text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5]'
                : 'text-[#5e5d59] data-[hover=true]:bg-[#e8e6dc] dark:text-[#b0aea5] dark:data-[hover=true]:bg-[#30302e]'
            }`}
            startContent={<Icon icon={isSaved ? 'lucide:bookmark-check' : 'lucide:bookmark-plus'} className="h-4 w-4" />}
          >
            {isSaved ? t('savedRooms') : t('saveAction')}
          </Button>
        </Tooltip>
        <Dropdown placement="bottom-end">
          <DropdownTrigger>
            <Button isIconOnly variant="light" aria-label={t('ariaLabelRoomActions')} className="h-11 w-11 min-w-11 rounded-full text-[#a34d32] dark:text-[#f0a487] md:h-9 md:w-9 md:min-w-9 md:text-[#5e5d59] dark:md:text-[#b0aea5]">
              <Ellipsis className="h-5 w-5" />
            </Button>
          </DropdownTrigger>
          <DropdownMenu aria-label={t('ariaLabelRoomActions')}>
            <DropdownItem key="chatHistory" isDisabled={!canUseRetainedRoomAccess} startContent={<Icon icon="lucide:calendar-days" />} onPress={() => setCalendarRoomId(currentRoom.id)}>
              {t('chatHistory')}
            </DropdownItem>
            <DropdownItem key="export" isDisabled={!canUseRetainedRoomAccess} startContent={<Icon icon="lucide:download" />} onPress={onExport}>
              {t('exportChat')}
            </DropdownItem>
            <DropdownItem key="copy" description={currentRoom.id} startContent={<Icon icon="lucide:copy" />} onPress={() => handleCopyToClipboard(currentRoom.id)}>
              {t('copyRoomId')}
            </DropdownItem>
            <DropdownItem key="share" isDisabled={!canUseRetainedRoomAccess} startContent={<Icon icon="lucide:share-2" />} onPress={handleShareRoom}>
              {t('share')}
            </DropdownItem>
            {hasPostingSchedule ? (
              <DropdownItem key="postingSchedule" startContent={<Icon icon="lucide:calendar-clock" />} onPress={() => setIsScheduleOpen(true)}>
                {t('postingScheduleDetails')}
              </DropdownItem>
            ) : null}
            <DropdownItem key="roomSettings" isDisabled={!isRoomSessionReady} startContent={<Icon icon="lucide:settings-2" />} onPress={() => setIsSettingsOpen(true)}>
              {t('settings')}
            </DropdownItem>
            <DropdownItem
              key="save"
              isDisabled={!canUseRetainedRoomAccess}
              startContent={<Icon icon={isSaved ? "lucide:bookmark-minus" : "lucide:bookmark-plus"} />}
              onPress={handleToggleSave}
              className={isSaved ? "text-warning-600 dark:text-warning-500" : ""}
            >
              {isSaved ? t('unsave') : t('saveAction')}
            </DropdownItem>
            <DropdownItem
              key="leave"
              className="text-danger"
              color="danger"
              startContent={<Icon icon="lucide:log-out" />}
              onPress={onConfirmLeave}
            >
              {t('leave')}
            </DropdownItem>
          </DropdownMenu>
        </Dropdown>
      </div>
    </header>
    {calendarRoomId === currentRoom.id && canUseRetainedRoomAccess && (
      <React.Suspense fallback={null}>
        <MessageCalendar room={currentRoom} onJump={onHistoryJump} onClose={() => setCalendarRoomId(null)} />
      </React.Suspense>
    )}
    <RoomSettingsModal
      isOpen={isSettingsOpen && isRoomSessionReady}
      room={currentRoom}
      roomPermissions={roomPermissions}
      clientId={clientId}
      onClose={() => setIsSettingsOpen(false)}
      onRenameRoom={handleRenameRoom}
      onClearHistory={handleClearChatMessages}
      onDeleteRoom={handleDeleteRoom}
      codeAgentAvailableModes={codeAgentAvailableModes}
      codeAgentDefaultMode={codeAgentDefaultMode}
      codeAgentAvailableBackends={codeAgentAvailableBackends}
      codeAgentDefaultBackend={codeAgentDefaultBackend}
      onRoomUpdated={onRoomUpdated}
      roomNotificationsMuted={roomNotificationsMuted}
      isUpdatingRoomNotifications={isUpdatingRoomNotifications}
      onToggleRoomNotifications={() => void handleToggleRoomNotifications()}
    />
    <Modal isOpen={isScheduleOpen} onClose={() => setIsScheduleOpen(false)} size="sm">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1">
          {t('postingScheduleDetails')}
          <span className="text-xs font-normal text-[#5e5d59] dark:text-[#b0aea5]">{currentRoom.name}</span>
        </ModalHeader>
        <ModalBody className="pb-5 pt-0">
          <PostingScheduleDetails postingSchedule={currentRoom.postingSchedule} showTitle={false} />
        </ModalBody>
      </ModalContent>
    </Modal>
    </>
  );
};
