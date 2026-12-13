import React from 'react';
import { Icon } from '@iconify/react';
import { useTranslation } from 'react-i18next';
import { formatByteSize } from '../utils/formatByteSize';
import { MediaViewerModal } from './MediaViewerModal';

export interface AttachmentDraft {
  id: string;
  file: File;
  kind: 'image' | 'video' | 'file';
  mimeType: string;
  filename: string;
  previewUrl?: string;
}

interface Props {
  drafts: AttachmentDraft[];
  roomId: string;
  onRemove: (id: string) => void;
}

export const AttachmentTray = React.memo(function AttachmentTray({ drafts, roomId, onRemove }: Props) {
  const { t, i18n } = useTranslation();
  const list = React.useRef<HTMLDivElement>(null);
  const previousCount = React.useRef(0);
  const [selectedId, setSelectedId] = React.useState<string>();
  const selected = drafts.find(draft => draft.id === selectedId);

  React.useLayoutEffect(() => {
    const row = list.current;
    if (row && drafts.length > previousCount.current) row.scrollLeft = row.scrollWidth;
    previousCount.current = drafts.length;
  }, [drafts.length]);

  return (
    <>
      <div ref={list} role="list" aria-label={t('attachmentDrafts')}
        className="flex min-w-0 basis-full items-center gap-2 overflow-x-auto overscroll-x-contain px-1 py-1 sm:mx-3 sm:mt-2">
        {drafts.map(draft => {
          const image = draft.kind === 'image';
          const details = (
            <span className="min-w-0 flex-1 text-left">
              <span className="block truncate text-xs font-medium" title={draft.filename}>{draft.filename}</span>
              <span className="block text-xs opacity-75">{formatByteSize(draft.file.size, i18n?.language)}</span>
            </span>
          );
          return (
            <div key={draft.id} role="listitem" data-testid="attachment-draft"
              className={`relative flex shrink-0 items-center overflow-hidden rounded-xl border border-[#dedbd0] bg-[#f0eee6] text-[#141413] dark:border-[#3d3d3a] dark:bg-[#242421] dark:text-[#faf9f5] ${image ? 'h-20 w-24' : 'h-14 w-48'}`}>
              {draft.kind === 'file' ? (
                <>
                  <Icon icon="lucide:file" className="mx-3 h-5 w-5 shrink-0" />
                  {details}
                </>
              ) : (
                <button type="button" onClick={() => setSelectedId(draft.id)}
                  aria-label={t('previewAttachment', { name: draft.filename })}
                  className="flex h-full min-w-0 flex-1 items-center hover:brightness-90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-secondary">
                  {image ? (
                    <>
                      <img src={draft.previewUrl} alt="" decoding="async" draggable={false} className="h-full w-full object-cover" />
                      <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/85 to-transparent px-1.5 pb-1 pt-3 text-left text-[11px] text-white">
                        {draft.filename}
                      </span>
                    </>
                  ) : (
                    <>
                      <Icon icon="lucide:circle-play" className="mx-3 h-6 w-6 shrink-0" />
                      {details}
                    </>
                  )}
                </button>
              )}
              <button type="button" aria-label={t('removeAttachment', { name: draft.filename })}
                className={`flex h-11 w-11 shrink-0 rounded-xl focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-secondary ${image ? 'absolute right-0 top-0 items-start justify-end p-1 [clip-path:circle(50%_at_55%_45%)]' : 'items-center justify-center hover:bg-black/5 dark:hover:bg-white/10'}`}
                onClick={() => onRemove(draft.id)}>
                <Icon icon="lucide:x" className={image ? 'h-6 w-6 rounded-full bg-black/65 p-1 text-white' : 'h-4 w-4'} />
              </button>
            </div>
          );
        })}
      </div>
      {selected?.previewUrl && selected.kind !== 'file' && (
        <MediaViewerModal
          isOpen
          roomId={roomId}
          src={selected.previewUrl}
          kind={selected.kind}
          title={t('attachmentDrafts')}
          alt={selected.filename}
          localItems={drafts.flatMap(({ kind, previewUrl, filename, mimeType }) =>
            kind !== 'file' && previewUrl ? [{ kind, src: previewUrl, filename, mimeType }] : [])}
          onClose={() => setSelectedId(undefined)}
        />
      )}
    </>
  );
});
