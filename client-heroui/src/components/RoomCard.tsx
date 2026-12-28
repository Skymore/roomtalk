import React from 'react';
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from '@heroui/react';
import { Icon } from '@iconify/react';
import { useTranslation } from 'react-i18next';
import { CodeAgentBackend, Room } from '../utils/types';
import { formatDate } from '../utils/formatters';
import { getRoomActivityAt } from '../utils/roomState';
import { getCodeAgentBackend } from '../utils/codeAgent';

interface RoomCardProps {
  room: Room;
  clientId: string;
  copiedRoomId: string | null;
  copiedLinkId: string | null;
  onSelect: (room: Room) => void;
  onCopyRoomId: (roomId: string) => void;
  onCopyRoomLink: (roomId: string) => void;
  onRename: (room: Room) => void;
  onDelete: (room: Room) => void;
  codeAgentDefaultBackend?: CodeAgentBackend;
}

export const RoomCard: React.FC<RoomCardProps> = ({
  room,
  clientId,
  copiedRoomId,
  copiedLinkId,
  onSelect,
  onCopyRoomId,
  onCopyRoomLink,
  onRename,
  onDelete,
  codeAgentDefaultBackend = 'code-agent',
}) => {
  const { t, i18n } = useTranslation();
  const activityAt = getRoomActivityAt(room);
  const codeAgentBackend = getCodeAgentBackend(room, codeAgentDefaultBackend);
  const isCodeAgent = codeAgentBackend !== null;

  return (
    <li
      data-testid="room-card"
      data-room-id={room.id}
      className="rounded-lg transition-colors hover:bg-[#f0eee6] dark:hover:bg-[#30302e]"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-3 rounded-md px-2 py-3 text-left focus-visible:ring-2 focus-visible:ring-focus"
          onClick={() => onSelect(room)}
        >
          <span className="mt-0.5 shrink-0 text-[#5e5d59] dark:text-[#b0aea5]" title={isCodeAgent ? t('codeAgentRoomType') : undefined}>
            <Icon icon={isCodeAgent ? 'lucide:terminal' : 'lucide:message-circle'} className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="min-w-0 font-medium text-[#141413] [overflow-wrap:anywhere] dark:text-[#faf9f5]">{room.name}</h3>
              {room.hasPassword && (
                <span className="shrink-0 text-default-500" title={t('passwordProtected')}>
                  <Icon icon="lucide:lock" className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only">{t('passwordProtected')}</span>
                </span>
              )}
            </div>
            {room.description && (
              <p className="mt-1 line-clamp-2 text-sm [overflow-wrap:anywhere] text-[#5e5d59] dark:text-[#b0aea5]">{room.description}</p>
            )}
            <div className="mt-1 flex min-w-0 items-center gap-2">
              <p
                className="flex min-w-0 items-center gap-1 text-xs text-[#5e5d59] dark:text-[#b0aea5]"
                title={room.id}
                aria-label={`ID: ${room.id}`}
              >
                <Icon icon="lucide:hash" className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
                <span className="truncate" aria-hidden="true">
                  {room.id.length > 12 ? `${room.id.slice(0, 10)}…` : room.id}
                </span>
                <span className="sr-only">{room.id}</span>
              </p>

              {activityAt && (
                <span className="ml-auto hidden whitespace-nowrap text-xs text-[#5e5d59] dark:text-[#b0aea5] md:inline-block">
                  {formatDate(activityAt, i18n.language)}
                </span>
              )}
            </div>
          </div>
        </button>
        <div className="flex shrink-0 items-center">
          <Dropdown placement="bottom-end">
            <DropdownTrigger>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                aria-label={`${t('moreActions')} ${room.name}`}
                className="h-9 w-9 min-w-9 rounded-lg text-[#5e5d59] data-[hover=true]:bg-[#e8e6dc] dark:text-[#b0aea5] dark:data-[hover=true]:bg-[#30302e]"
              >
                <Icon icon="lucide:ellipsis" className="h-4 w-4" />
              </Button>
            </DropdownTrigger>
            <DropdownMenu
              aria-label={`${t('moreActions')} ${room.name}`}
              onAction={(key) => {
                if (key === 'copy') onCopyRoomId(room.id);
                if (key === 'share') onCopyRoomLink(room.id);
                if (key === 'rename') onRename(room);
                if (key === 'delete') onDelete(room);
              }}
            >
              <DropdownItem
                key="copy"
                startContent={<Icon icon={copiedRoomId === room.id ? 'lucide:check' : 'lucide:copy'} className="h-4 w-4" />}
              >
                {copiedRoomId === room.id ? t('copyRoomIdSuccess') : t('copyRoomId')}
              </DropdownItem>
              <DropdownItem
                key="share"
                startContent={<Icon icon={copiedLinkId === room.id ? 'lucide:check' : 'lucide:share-2'} className="h-4 w-4" />}
              >
                {copiedLinkId === room.id ? t('shareSuccess') : t('share')}
              </DropdownItem>
              {room.creatorId === clientId ? (
                <DropdownItem key="rename" startContent={<Icon icon="lucide:pencil" className="h-4 w-4" />}>
                  {t('editRoomName')}
                </DropdownItem>
              ) : null}
              {room.creatorId === clientId ? (
                <DropdownItem
                  key="delete"
                  color="danger"
                  className="text-danger"
                  startContent={<Icon icon="lucide:trash-2" className="h-4 w-4" />}
                >
                  {t('deleteRoom')}
                </DropdownItem>
              ) : null}
            </DropdownMenu>
          </Dropdown>
        </div>
      </div>
    </li>
  );
};
