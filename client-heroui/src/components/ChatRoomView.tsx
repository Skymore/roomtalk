import React from 'react';
import { Button } from '@heroui/react';
import { ArrowDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ChatHeader } from './ChatHeader';
import { MessageInput } from './MessageInput';
import { MessageList, MessageListHandle } from './MessageList';
import { AppView } from '../utils/appPersistence';
import { getAvatarColor, getAvatarText } from '../utils/userProfile';
import { Message, Room, RoomPermissions, RoomRenameHandler } from '../utils/types';
import type { EnsureRoomSessionReady } from '../utils/roomSessionController';

const MESSAGE_LIST_BOTTOM_GAP_PX = 12;

interface ChatRoomViewProps {
  currentRoom: Room;
  memberCount: number | null;
  isRestoringRoom: boolean;
  showRoomSessionSpinner?: boolean;
  isRoomSessionReady: boolean;
  canUseRetainedRoomAccess: boolean;
  ensureRoomSessionReady: EnsureRoomSessionReady;
  messageSyncRequestId?: number;
  onRetryRoomSession: () => void;
  username: string;
  clientId: string;
  handleCopyToClipboard: (text: string) => void;
  handleShareRoom: () => void;
  handleToggleSave: () => void;
  handleLeaveRoom: () => void;
  isRoomSaved: (roomId: string) => boolean;
  setView: (view: AppView) => void;
  clearRoomUrlParam: () => void;
  handleClearChatMessages: (confirmation: string) => unknown;
  handleDeleteRoom: (roomId: string) => void;
  handleRenameRoom: RoomRenameHandler;
  roomPermissions: RoomPermissions | null;
  onRoomUpdated: (room: Room) => void;
  onMembersChanged?: (roomId: string) => void;
  onRoomDeleted?: (roomId: string) => void;
  onRoomAccessDenied?: (roomId: string) => void;
  showSuccess?: (message: string) => void;
  showError?: (message: string) => void;
}

export const ChatRoomView: React.FC<ChatRoomViewProps> = ({
  currentRoom,
  memberCount,
  isRestoringRoom,
  showRoomSessionSpinner = isRestoringRoom,
  isRoomSessionReady,
  canUseRetainedRoomAccess,
  ensureRoomSessionReady,
  messageSyncRequestId = 0,
  onRetryRoomSession,
  username,
  clientId,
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
  onRoomUpdated,
  onMembersChanged,
  onRoomDeleted,
  onRoomAccessDenied,
  showSuccess,
  showError,
}) => {
  const { t } = useTranslation();
  const [replyToMessage, setReplyToMessage] = React.useState<Message | null>(null);
  const composerRef = React.useRef<HTMLDivElement>(null);
  const [roomTools, setRoomTools] = React.useState<HTMLDivElement | null>(null);
  const [settingsCost, setSettingsCost] = React.useState<HTMLDivElement | null>(null);
  const messageListRef = React.useRef<MessageListHandle>(null);
  const [composerHeight, setComposerHeight] = React.useState(96);
  const [showScrollButton, setShowScrollButton] = React.useState(false);
  const effectiveRoomPermissions = canUseRetainedRoomAccess ? roomPermissions : null;

  React.useEffect(() => {
    setReplyToMessage(null);
    setShowScrollButton(false);
  }, [currentRoom.id]);

  React.useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;

    const update = () => {
      setComposerHeight(Math.ceil(el.getBoundingClientRect().height));
    };

    update();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }

    const observer = new ResizeObserver(update);
    observer.observe(el);

    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-[#f5f4ed] dark:bg-[#141413]">
      <ChatHeader
        roomTools={<div ref={setRoomTools} className="hidden items-center xl:flex" />}
        onHistoryJump={page => messageListRef.current?.jumpToHistory(page)}
        onExport={() => messageListRef.current?.openExport()}
        currentRoom={currentRoom}
        memberCount={memberCount}
        isRestoringRoom={isRestoringRoom}
        showRoomSessionSpinner={showRoomSessionSpinner}
        isRoomSessionReady={isRoomSessionReady}
        canUseRetainedRoomAccess={canUseRetainedRoomAccess}
        ensureRoomSessionReady={ensureRoomSessionReady}
        onRetryRoomSession={onRetryRoomSession}
        handleCopyToClipboard={handleCopyToClipboard}
        handleShareRoom={handleShareRoom}
        handleToggleSave={handleToggleSave}
        handleLeaveRoom={handleLeaveRoom}
        isRoomSaved={isRoomSaved}
        setView={setView}
        clearRoomUrlParam={clearRoomUrlParam}
        handleClearChatMessages={handleClearChatMessages}
        handleDeleteRoom={handleDeleteRoom}
        handleRenameRoom={handleRenameRoom}
        clientId={clientId}
        roomPermissions={effectiveRoomPermissions}
        onRoomUpdated={onRoomUpdated}
        showSuccess={showSuccess}
        showError={showError}
      />

      <div className="relative min-h-0 w-full flex-1 overflow-hidden">
        <div
          data-testid="message-list-layer"
          className="absolute inset-x-0 top-0 overflow-hidden"
          style={{ bottom: composerHeight }}
        >
          <MessageList
            key={currentRoom.id}
            ref={messageListRef}
            headerActionsContainer={roomTools}
            settingsCostContainer={settingsCost}
            roomId={currentRoom.id}
            room={currentRoom}
            onReply={setReplyToMessage}
            roomPermissions={effectiveRoomPermissions}
            isRoomSessionReady={isRoomSessionReady}
            canUseRetainedRoomAccess={canUseRetainedRoomAccess}
            ensureRoomSessionReady={ensureRoomSessionReady}
            messageSyncRequestId={messageSyncRequestId}
            onRoomUpdated={onRoomUpdated}
            onMembersChanged={onMembersChanged}
            onRoomDeleted={onRoomDeleted}
            onRoomAccessDenied={onRoomAccessDenied}
            bottomInsetPx={MESSAGE_LIST_BOTTOM_GAP_PX}
            onScrollButtonVisibilityChange={setShowScrollButton}
          />
        </div>

        {showScrollButton && (
          <Button
            isIconOnly
            color="primary"
            variant="solid"
            size="sm"
            radius="full"
            className="absolute left-1/2 z-40 -translate-x-1/2 bg-[#30302e] text-[#faf9f5] shadow-[0_0_0_1px_rgba(194,192,182,0.7),0_10px_24px_rgba(20,20,19,0.16)] dark:bg-[#faf9f5] dark:text-[#141413]"
            style={{ bottom: composerHeight + 16 }}
            aria-label={t('scrollToBottom')}
            onPress={() => messageListRef.current?.scrollToBottom('smooth')}
          >
            <ArrowDown className="h-4 w-4" />
          </Button>
        )}

        <div
          ref={composerRef}
          data-testid="message-input-panel"
          className="absolute inset-x-0 bottom-0 z-30 flex min-h-11 items-center border-t border-[#dedbd0] bg-[#faf9f5]/92 px-1 py-1 backdrop-blur-md dark:border-[#30302e] dark:bg-[#1d1d1b]/92 md:block md:min-h-0 md:p-3"
        >
          <MessageInput
            settingsCostRef={setSettingsCost}
            roomId={currentRoom.id}
            clientId={clientId}
            username={username}
            avatarText={getAvatarText(username)}
            avatarColor={getAvatarColor(username)}
            replyToMessage={replyToMessage}
            onCancelReply={() => setReplyToMessage(null)}
            onOptimisticMessage={(message) => messageListRef.current?.addOptimisticMessage(message)}
            onOptimisticMessageSaved={(clientMessageId, message) =>
              messageListRef.current?.replaceOptimisticMessage(clientMessageId, message)
            }
            onOptimisticMessageFailed={(clientMessageId, error) =>
              messageListRef.current?.markOptimisticMessageFailed(clientMessageId, error)
            }
            isRoomSessionReady={isRoomSessionReady}
            canUseRetainedRoomAccess={canUseRetainedRoomAccess}
            ensureRoomSessionReady={ensureRoomSessionReady}
            canPost={canUseRetainedRoomAccess && Boolean(roomPermissions?.canPost)}
            postingRestrictionReason={canUseRetainedRoomAccess
              ? roomPermissions?.postingRestrictionReason
              : t(isRestoringRoom ? 'loading' : 'errorRestoringRoom')}
            postingSchedule={currentRoom.postingSchedule}
          />
        </div>
      </div>
    </div>
  );
};
