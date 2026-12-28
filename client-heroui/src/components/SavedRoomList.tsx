import React, { useState } from 'react';
import { Button } from '@heroui/react';
import { BookmarkMinus, LoaderCircle, Lock } from 'lucide-react';
import { HoverTooltip } from './HoverTooltip';
import { Room } from '../utils/types';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../utils/formatters';
import { AppConfirmDialog } from './AppActionDialog';

interface SavedRoomListProps {
  rooms: Room[];
  isLoading?: boolean;
  onRoomSelect: (room: Room) => void;
  onUnsaveRoom: (roomId: string) => void;
}

export const SavedRoomList: React.FC<SavedRoomListProps> = ({
  rooms,
  isLoading = false,
  onRoomSelect,
  onUnsaveRoom,
}) => {
  const { t, i18n } = useTranslation();
  const [roomToUnsave, setRoomToUnsave] = useState<Room | null>(null);

  const confirmUnsave = () => {
    if (!roomToUnsave) return;
    onUnsaveRoom(roomToUnsave.id);
    setRoomToUnsave(null);
  };

  if (isLoading && rooms.length === 0) {
    return (
      <div className="mx-auto flex h-full max-w-3xl flex-col p-4 md:p-6" role="status" aria-live="polite" aria-busy="true">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="font-serif text-2xl font-medium text-[#141413] dark:text-[#faf9f5]">{t('savedRooms')}</h2>
          <LoaderCircle size={20} className="motion-safe:animate-spin text-[#c96442] dark:text-[#d97757]" aria-hidden="true" />
          <span className="sr-only">{t('loading')}</span>
        </div>
      </div>
    );
  }

  if (rooms.length === 0) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-5 p-4 text-center">
        <h2 className="font-serif text-xl font-medium text-[#141413] dark:text-[#faf9f5]">{t('noSavedRooms')}</h2>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl p-4 md:p-6">
      <h2 className="mb-5 font-serif text-2xl font-medium text-[#141413] dark:text-[#faf9f5]">{t('savedRooms')}</h2>
      <ul className="divide-y divide-[#dedbd0] dark:divide-[#30302e]">
        {rooms.map(room => (
          <li key={room.id} className="flex items-center gap-2 transition-colors hover:bg-[#f0eee6] dark:hover:bg-[#30302e]">
            <button
              type="button"
              className="min-w-0 flex-1 rounded-md px-2 py-3 text-left [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-focus"
              onClick={() => onRoomSelect(room)}
            >
              <div className="flex items-center gap-2">
                <h3 className="min-w-0 font-medium text-[#141413] dark:text-[#faf9f5]">{room.name}</h3>
                {room.hasPassword && (
                  <span className="shrink-0 text-default-500" title={t('passwordProtected')}>
                    <Lock size={16} aria-hidden="true" />
                    <span className="sr-only">{t('passwordProtected')}</span>
                  </span>
                )}
              </div>
              {room.description && (
                <p className="mt-1 text-sm text-[#5e5d59] dark:text-[#b0aea5]">{room.description}</p>
              )}
              <p className="mt-1 text-xs text-[#5e5d59] dark:text-[#b0aea5]">
                {t('created')}: {formatDate(room.createdAt, i18n.language)}
              </p>
            </button>
            <HoverTooltip content={t('unsave')}>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                color="warning"
                className="h-9 w-9 min-w-9 shrink-0 rounded-lg text-secondary"
                onPress={() => setRoomToUnsave(room)}
                aria-label={`${t('unsave')} ${room.name}`}
              >
                <BookmarkMinus size={16} aria-hidden="true" />
              </Button>
            </HoverTooltip>
          </li>
        ))}
      </ul>

      <AppConfirmDialog
        isOpen={!!roomToUnsave}
        title={t('confirmUnsave')}
        description={t('confirmUnsaveDescription', { roomName: roomToUnsave?.name })}
        confirmLabel={t('unsave')}
        onClose={() => setRoomToUnsave(null)}
        onConfirm={confirmUnsave}
      />
    </div>
  );
};
