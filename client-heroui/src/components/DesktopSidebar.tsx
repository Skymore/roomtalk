import React, { useState } from 'react';
import {
  Avatar,
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from '@heroui/react';
import {
  Bookmark, BookmarkMinus, ChevronDown, Copy, Ellipsis, Fingerprint, Hash, Languages,
  LoaderCircle, Lock, LogIn, MessageCircle, Moon, PanelLeftClose, PanelLeftOpen,
  Pencil, Plus, Settings, Share2, Sun, Terminal, Trash2, type LucideIcon,
} from 'lucide-react';
import { HoverTooltip } from './HoverTooltip';
import { useTranslation } from 'react-i18next';
import { AppView } from '../utils/appPersistence';
import { formatDate } from '../utils/formatters';
import { getLanguageOption, languageOptions } from '../utils/languages';
import { buildRoomShareUrl, getRoomActivityAt, validateRoomName } from '../utils/roomState';
import { createRoom } from '../utils/socket';
import { CodeAgentBackend, Room, RoomRenameHandler, RoomType } from '../utils/types';
import { getAvatarColor, getAvatarText } from '../utils/userProfile';
import { RoomCreateModal, RoomCreateOptions } from './RoomCreateModal';
import { RoomRenameModal } from './RoomRenameModal';
import { beginHorizontalResize } from '../utils/horizontalResize';
import {
  CODE_AGENT_CHAT_SIDEBAR_MIN_WIDTH,
  CODE_AGENT_FILE_PANEL_COLLAPSED_WIDTH,
  CODE_AGENT_FILE_PANEL_MIN_WIDTH,
  CODE_AGENT_FILE_PANEL_WIDTH_CHANGE_EVENT,
  type CodeAgentFilePanelWidthChangeDetail,
  clampCodeAgentFilePanelWidthForSidebarResize,
  getSidebarMaxWidthForCodeAgentShell,
} from '../utils/codeAgentPanelLayout';

interface DesktopSidebarProps {
  clientId: string;
  username: string;
  view: AppView;
  setView: (view: AppView) => void;
  rooms: Room[];
  savedRooms: Room[];
  isLoadingRooms?: boolean;
  isLoadingSavedRooms?: boolean;
  currentRoom: Room | null;
  i18n: any;
  changeLanguage: (lang: string) => void;
  toggleTheme: () => void;
  isDark: boolean;
  handleCopyToClipboard: (text: string) => void;
  onRoomSelect: (room: Room) => void;
  onRoomSelectById: (roomId: string) => void;
  onDeleteRoom: (roomId: string) => void;
  onUnsaveRoom: (roomId: string) => void;
  onRenameRoom: RoomRenameHandler;
  isCodeAgentEnabled: boolean;
  codeAgentDefaultBackend?: CodeAgentBackend;
  onModalTaskStart?: () => void;
}

const DESKTOP_SIDEBAR_COLLAPSED_WIDTH = 72;
const DESKTOP_SIDEBAR_MIN_WIDTH = 240;
const DESKTOP_MAIN_MIN_WIDTH = CODE_AGENT_CHAT_SIDEBAR_MIN_WIDTH;
const DESKTOP_SIDEBAR_WIDTH_STORAGE_KEY = 'roomtalk.desktopSidebar.width';

const readCssPixelValue = (value: string): number => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const readCodeAgentFilePanelWidth = (workspaceLayout: HTMLElement): number => {
  const filePanel = workspaceLayout.querySelector<HTMLElement>('[data-code-agent-files-panel="true"]');
  const measuredWidth = filePanel?.getBoundingClientRect().width ?? 0;
  const inlineWidth = readCssPixelValue(workspaceLayout.style.getPropertyValue('--code-agent-files-width'));
  const computedWidth = readCssPixelValue(window.getComputedStyle(workspaceLayout).getPropertyValue('--code-agent-files-width'));
  return inlineWidth || computedWidth || measuredWidth;
};

const isCodeAgentFilePanelVisible = (workspaceLayout: HTMLElement): boolean => {
  const filePanel = workspaceLayout.querySelector<HTMLElement>('[data-code-agent-files-panel="true"]');
  if (!filePanel) {
    return false;
  }
  if (typeof window.matchMedia === 'function' && !window.matchMedia('(min-width: 1024px)').matches) {
    return false;
  }
  return window.getComputedStyle(filePanel).display !== 'none';
};

const shouldReserveCodeAgentFilePanelFallback = (): boolean => (
  typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 1024px)').matches
);

const getCodeAgentFilePanelSidebarReserve = (
  workspaceLayout: HTMLElement,
  reserveMode: 'current' | 'minimum' = 'current',
): number => {
  if (!isCodeAgentFilePanelVisible(workspaceLayout)) {
    return 0;
  }
  const measuredWidth = readCodeAgentFilePanelWidth(workspaceLayout);
  if (workspaceLayout.dataset.codeAgentFilesCollapsed === 'true') {
    return measuredWidth || CODE_AGENT_FILE_PANEL_COLLAPSED_WIDTH;
  }
  if (reserveMode === 'minimum') {
    return measuredWidth > 0
      ? Math.min(measuredWidth, CODE_AGENT_FILE_PANEL_MIN_WIDTH)
      : CODE_AGENT_FILE_PANEL_MIN_WIDTH;
  }
  if (measuredWidth > 0) {
    return measuredWidth;
  }
  return CODE_AGENT_FILE_PANEL_MIN_WIDTH;
};

const getDesktopShellWidth = (sidebar?: HTMLElement): number => {
  const shellRect = sidebar?.parentElement?.getBoundingClientRect();
  return shellRect && shellRect.width > 0 ? shellRect.width : window.innerWidth;
};

const applySidebarMaxWidth = (sidebar: HTMLElement | null | undefined, maxWidth: number) => {
  sidebar?.style.setProperty('--desktop-sidebar-max-width', `${Math.max(DESKTOP_SIDEBAR_MIN_WIDTH, Math.floor(maxWidth))}px`);
};

type CodeAgentFilePanelReserveMode = 'current' | 'minimum';

const getSidebarResizeBounds = (
  sidebar?: HTMLElement,
  reserveCodeAgentLayout = false,
  filePanelReserveMode: CodeAgentFilePanelReserveMode = 'current',
) => {
  const shellWidth = getDesktopShellWidth(sidebar);
  let max = shellWidth - DESKTOP_MAIN_MIN_WIDTH;
  const workspaceLayout = document.querySelector<HTMLElement>('[data-code-agent-workspace-layout="true"]');
  if (workspaceLayout && isCodeAgentFilePanelVisible(workspaceLayout)) {
    const codeAgentMax = getSidebarMaxWidthForCodeAgentShell(
      shellWidth,
      getCodeAgentFilePanelSidebarReserve(workspaceLayout, filePanelReserveMode),
      CODE_AGENT_CHAT_SIDEBAR_MIN_WIDTH,
    );
    max = Math.min(max, codeAgentMax);
  } else if (reserveCodeAgentLayout && shouldReserveCodeAgentFilePanelFallback()) {
    const codeAgentMax = getSidebarMaxWidthForCodeAgentShell(
      shellWidth,
      CODE_AGENT_FILE_PANEL_MIN_WIDTH,
      CODE_AGENT_CHAT_SIDEBAR_MIN_WIDTH,
    );
    max = Math.min(max, codeAgentMax);
  }
  return {
    min: DESKTOP_SIDEBAR_MIN_WIDTH,
    max: Math.max(DESKTOP_SIDEBAR_MIN_WIDTH, Math.floor(max)),
  };
};

interface SyncedCodeAgentFilePanelWidth {
  layout: HTMLElement;
  width: number;
}

const clampCodeAgentFilePanelDuringSidebarResize = (
  sidebar: HTMLElement,
  sidebarWidth: number,
): SyncedCodeAgentFilePanelWidth | null => {
  const workspaceLayout = document.querySelector<HTMLElement>('[data-code-agent-workspace-layout="true"]');
  if (!workspaceLayout || workspaceLayout.dataset.codeAgentFilesCollapsed === 'true') {
    return null;
  }
  if (!isCodeAgentFilePanelVisible(workspaceLayout)) {
    return null;
  }
  const currentFilePanelWidth = readCodeAgentFilePanelWidth(workspaceLayout);
  if (currentFilePanelWidth <= 0) {
    return null;
  }
  const nextFilePanelWidth = clampCodeAgentFilePanelWidthForSidebarResize(
    currentFilePanelWidth,
    getDesktopShellWidth(sidebar),
    sidebarWidth,
    CODE_AGENT_CHAT_SIDEBAR_MIN_WIDTH,
  );
  if (nextFilePanelWidth !== Math.round(currentFilePanelWidth)) {
    workspaceLayout.style.setProperty('--code-agent-files-width', `${nextFilePanelWidth}px`);
  }
  return {
    layout: workspaceLayout,
    width: nextFilePanelWidth,
  };
};

const dispatchCodeAgentFilePanelWidthChange = ({ layout, width }: SyncedCodeAgentFilePanelWidth) => {
  layout.dispatchEvent(new CustomEvent<CodeAgentFilePanelWidthChangeDetail>(
    CODE_AGENT_FILE_PANEL_WIDTH_CHANGE_EVENT,
    { detail: { width } },
  ));
};

const clampSidebarWidth = (value: number) => {
  const bounds = getSidebarResizeBounds();
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(value)));
};

const defaultSidebarWidth = () => {
  if (typeof window === 'undefined') {
    return 320;
  }
  return typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1280px)').matches ? 348 : 320;
};

const readStoredSidebarWidth = () => {
  if (typeof window === 'undefined') {
    return defaultSidebarWidth();
  }
  const parsed = Number.parseInt(window.localStorage.getItem(DESKTOP_SIDEBAR_WIDTH_STORAGE_KEY) || '', 10);
  return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : defaultSidebarWidth();
};

interface SidebarNavItemProps {
  icon: React.ReactElement;
  label: string;
  isActive: boolean;
  onPress: () => void;
  isDisabled?: boolean;
  isCollapsed?: boolean;
}

const SidebarNavItem: React.FC<SidebarNavItemProps> = ({
  icon,
  label,
  isActive,
  onPress,
  isDisabled,
  isCollapsed,
}) => {
  const button = (
    <Button
      fullWidth={!isCollapsed}
      isIconOnly={isCollapsed}
      size="sm"
      variant="light"
      onPress={onPress}
      isDisabled={isDisabled}
      aria-label={label}
      aria-current={isActive ? 'page' : undefined}
      className={`${isCollapsed ? 'h-10 w-10 min-w-10 justify-center px-0' : 'h-10 justify-start px-3'} rounded-lg text-sm font-medium ${
      isActive
        ? '!bg-secondary !text-secondary-foreground'
        : 'text-[#5e5d59] data-[hover=true]:bg-[#e8e6dc] dark:text-[#b0aea5] dark:data-[hover=true]:bg-[#30302e]'
      }`}
      startContent={!isCollapsed ? icon : undefined}
    >
      {isCollapsed ? icon : label}
    </Button>
  );

  return isCollapsed ? (
    <HoverTooltip content={label} placement="right">
      {button}
    </HoverTooltip>
  ) : button;
};

interface SidebarRoomRowProps {
  clientId: string;
  room: Room;
  isActive: boolean;
  icon: LucideIcon;
  isCollapsed: boolean;
  onPress: () => void;
  onCopyRoomId: (roomId: string) => void;
  onShareRoom: (room: Room) => void;
  onRenameRoom?: (room: Room) => void;
  onDeleteRoom?: (room: Room) => void;
  onUnsaveRoom?: (room: Room) => void;
}

const SidebarRoomRow: React.FC<SidebarRoomRowProps> = ({
  clientId,
  room,
  isActive,
  icon: RoomIcon,
  isCollapsed,
  onPress,
  onCopyRoomId,
  onShareRoom,
  onRenameRoom,
  onDeleteRoom,
  onUnsaveRoom,
}) => {
  const { t, i18n } = useTranslation();
  const activityAt = getRoomActivityAt(room);
  const canManageRoom = room.creatorId === clientId;

  if (isCollapsed) {
    return (
      <HoverTooltip content={room.name} placement="right">
        <button
          type="button"
          onClick={onPress}
          aria-label={`${t('room')}: ${room.name}${room.hasPassword ? ' · ' + t('passwordProtected') : ''}`}
          className={`flex h-10 w-10 items-center justify-center rounded-lg transition-colors ${
            isActive
              ? 'bg-secondary text-secondary-foreground'
              : 'text-secondary hover:bg-[#e8e6dc] dark:hover:bg-[#30302e]'
          }`}
        >
          <RoomIcon aria-hidden="true" className="h-4 w-4" />
        </button>
      </HoverTooltip>
    );
  }

  return (
    <div
      className={`flex w-full min-w-0 items-start gap-1 rounded-lg pr-1 transition-colors ${
        isActive
          ? 'bg-[#e8e6dc] text-[#141413] dark:bg-[#30302e] dark:text-[#faf9f5]'
          : 'text-[#5e5d59] hover:bg-[#f0eee6] dark:text-[#b0aea5] dark:hover:bg-[#242422]'
      }`}
    >
      <button
        type="button"
        onClick={onPress}
        className="flex min-w-0 flex-1 items-start gap-2 rounded-lg px-2.5 py-2 text-left"
      >
        <span
          className={`mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg ${
            isActive
              ? 'bg-secondary text-secondary-foreground'
              : 'bg-[#e8e6dc] text-secondary dark:bg-[#30302e]'
          }`}
        >
          <RoomIcon aria-hidden="true" className="h-3.5 w-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-sm font-medium leading-5">
            <span className="truncate">{room.name}</span>
            {room.hasPassword && <Lock size={13} className="shrink-0" aria-hidden="true" />}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-[#5e5d59] dark:text-[#8f8d86]">
            <Hash aria-hidden="true" className="h-3 w-3 flex-shrink-0" />
            <span className="truncate">{room.id.length > 10 ? `${room.id.slice(0, 8)}...` : room.id}</span>
            {activityAt && (
              <>
                <span className="text-[#c2c0b6] dark:text-[#4d4c48]">·</span>
                <span className="truncate">{formatDate(activityAt, i18n.language)}</span>
              </>
            )}
          </span>
          {room.description && (
            <span className="mt-1 block truncate text-xs text-[#5e5d59] dark:text-[#8f8d86]">
              {room.description}
            </span>
          )}
        </span>
        <span className="sr-only">{t('room')}</span>
        {room.hasPassword && <span className="sr-only">{t('passwordProtected')}</span>}
      </button>

      <span className="mt-1.5 flex flex-shrink-0 items-center">
        <Dropdown placement="bottom-end">
          <DropdownTrigger>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              aria-label={`${t('moreActions')} ${room.name}`}
              className="h-8 w-8 min-w-8 rounded-md text-[#5e5d59] hover:text-[#141413] dark:text-[#8f8d86] dark:hover:text-[#faf9f5]"
            >
              <Ellipsis aria-hidden="true" className="h-4 w-4" />
            </Button>
          </DropdownTrigger>
          <DropdownMenu
            aria-label={`${t('moreActions')} ${room.name}`}
            onAction={(key) => {
              if (key === 'copy') onCopyRoomId(room.id);
              if (key === 'share') onShareRoom(room);
              if (key === 'unsave') onUnsaveRoom?.(room);
              if (key === 'rename') onRenameRoom?.(room);
              if (key === 'delete') onDeleteRoom?.(room);
            }}
          >
            <DropdownItem key="copy" startContent={<Copy aria-hidden="true" className="h-4 w-4" />}>
              {t('copyRoomId')}
            </DropdownItem>
            <DropdownItem key="share" startContent={<Share2 aria-hidden="true" className="h-4 w-4" />}>
              {t('share')}
            </DropdownItem>
            {onUnsaveRoom ? (
              <DropdownItem key="unsave" startContent={<BookmarkMinus aria-hidden="true" className="h-4 w-4" />}>
                {t('unsave')}
              </DropdownItem>
            ) : null}
            {canManageRoom && !onUnsaveRoom && onRenameRoom ? (
              <DropdownItem key="rename" startContent={<Pencil aria-hidden="true" className="h-4 w-4" />}>
                {t('editRoomName')}
              </DropdownItem>
            ) : null}
            {canManageRoom && !onUnsaveRoom && onDeleteRoom ? (
              <DropdownItem
                key="delete"
                color="danger"
                className="text-danger"
                startContent={<Trash2 aria-hidden="true" className="h-4 w-4" />}
              >
                {t('deleteRoom')}
              </DropdownItem>
            ) : null}
          </DropdownMenu>
        </Dropdown>
      </span>
    </div>
  );
};

export const DesktopSidebar: React.FC<DesktopSidebarProps> = ({
  clientId,
  username,
  view,
  setView,
  rooms,
  savedRooms,
  isLoadingRooms = false,
  isLoadingSavedRooms = false,
  currentRoom,
  i18n,
  changeLanguage,
  toggleTheme,
  isDark,
  handleCopyToClipboard,
  onRoomSelect,
  onRoomSelectById,
  onDeleteRoom,
  onUnsaveRoom,
  onRenameRoom,
  isCodeAgentEnabled,
  codeAgentDefaultBackend = 'code-agent',
  onModalTaskStart,
}) => {
  const { t } = useTranslation();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(readStoredSidebarWidth);
  const sidebarRef = React.useRef<HTMLElement | null>(null);
  const sidebarWidthRef = React.useRef(sidebarWidth);
  const sidebarResizeCleanupRef = React.useRef<(() => void) | null>(null);
  const [joinRoomId, setJoinRoomId] = useState('');
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomDescription, setNewRoomDescription] = useState('');
  const [newRoomType, setNewRoomType] = useState<RoomType>('chat');
  const [nameError, setNameError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [roomToDelete, setRoomToDelete] = useState<Room | null>(null);
  const [roomToRename, setRoomToRename] = useState<Room | null>(null);
  const currentLanguage = getLanguageOption(i18n.language);
  const ThemeIcon = isDark ? Sun : Moon;
  const CollapseIcon = isCollapsed ? PanelLeftOpen : PanelLeftClose;
  const reserveCodeAgentLayoutForSidebar = currentRoom?.type === 'codeAgent';

  React.useEffect(() => {
    sidebarWidthRef.current = sidebarWidth;
    sidebarRef.current?.style.setProperty('--desktop-sidebar-width', `${sidebarWidth}px`);
  }, [sidebarWidth]);

  React.useEffect(() => () => {
    sidebarResizeCleanupRef.current?.();
    sidebarResizeCleanupRef.current = null;
  }, []);

  const persistSidebarWidth = React.useCallback((width: number) => {
    try {
      window.localStorage.setItem(DESKTOP_SIDEBAR_WIDTH_STORAGE_KEY, String(width));
    } catch {
      // localStorage persistence is best-effort; the live resize still applies.
    }
  }, []);

  const constrainSidebarWidth = React.useCallback(() => {
    if (isCollapsed) {
      return;
    }
    const sidebar = sidebarRef.current;
    const bounds = getSidebarResizeBounds(sidebar ?? undefined, reserveCodeAgentLayoutForSidebar);
    applySidebarMaxWidth(sidebar, bounds.max);
    const nextWidth = Math.min(bounds.max, Math.max(bounds.min, Math.round(sidebarWidthRef.current)));
    const sidebarWidthChanged = nextWidth !== sidebarWidthRef.current;

    if (sidebarWidthChanged) {
      sidebarWidthRef.current = nextWidth;
      sidebar?.style.setProperty('--desktop-sidebar-width', `${nextWidth}px`);
      setSidebarWidth(nextWidth);
      persistSidebarWidth(nextWidth);
    }

    if (sidebar) {
      const syncedFilePanel = clampCodeAgentFilePanelDuringSidebarResize(sidebar, nextWidth);
      if (syncedFilePanel) {
        dispatchCodeAgentFilePanelWidthChange(syncedFilePanel);
      }
    }
  }, [isCollapsed, persistSidebarWidth, reserveCodeAgentLayoutForSidebar]);

  React.useLayoutEffect(() => {
    constrainSidebarWidth();
    window.addEventListener('resize', constrainSidebarWidth);
    return () => {
      window.removeEventListener('resize', constrainSidebarWidth);
    };
  }, [constrainSidebarWidth]);

  const handleSidebarResizeStart = React.useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) {
      return;
    }

    const sidebar = sidebarRef.current;
    if (!sidebar) {
      return;
    }

    event.preventDefault();
    const readResizeBounds = () => {
      const bounds = getSidebarResizeBounds(sidebar, reserveCodeAgentLayoutForSidebar, 'minimum');
      applySidebarMaxWidth(sidebar, bounds.max);
      return bounds;
    };
    const startBounds = readResizeBounds();
    const startWidth = Math.min(
      startBounds.max,
      Math.max(startBounds.min, isCollapsed ? DESKTOP_SIDEBAR_MIN_WIDTH : sidebarWidthRef.current),
    );

    setIsCollapsed(false);
    sidebar.style.transition = 'none';
    if (isCollapsed) {
      sidebar.style.setProperty('--desktop-sidebar-width', `${startWidth}px`);
      sidebar.style.width = `var(--desktop-sidebar-width, ${startWidth}px)`;
    }
    sidebarResizeCleanupRef.current?.();
    sidebarResizeCleanupRef.current = beginHorizontalResize({
      pointerId: event.pointerId,
      startX: event.clientX,
      initialWidth: startWidth,
      direction: 1,
      captureTarget: event.currentTarget,
      getBounds: readResizeBounds,
      onResize: (width) => {
        sidebar.style.setProperty('--desktop-sidebar-width', `${width}px`);
        clampCodeAgentFilePanelDuringSidebarResize(sidebar, width);
      },
      onFinish: (width) => {
        const syncedFilePanel = clampCodeAgentFilePanelDuringSidebarResize(sidebar, width);
        sidebar.style.transition = '';
        sidebarWidthRef.current = width;
        setSidebarWidth(width);
        persistSidebarWidth(width);
        if (syncedFilePanel) {
          dispatchCodeAgentFilePanelWidthChange(syncedFilePanel);
        }
        sidebarResizeCleanupRef.current = null;
      },
    });
  }, [isCollapsed, persistSidebarWidth, reserveCodeAgentLayoutForSidebar]);

  const handleJoinRoom = () => {
    const trimmedRoomId = joinRoomId.trim();
    if (!trimmedRoomId) return;
    onRoomSelectById(trimmedRoomId);
    setJoinRoomId('');
  };

  const openCreateModal = () => {
    onModalTaskStart?.();
    setNewRoomName(`${username}'s Room`);
    setNewRoomDescription('');
    setNewRoomType('chat');
    setNameError(null);
    setCreateError(null);
    setIsCreateOpen(true);
  };

  const closeCreateModal = () => {
    if (isCreating) return;
    setIsCreateOpen(false);
  };

  const handleRoomNameChange = (value: string) => {
    setNewRoomName(value);
    setNameError(null);
    setCreateError(null);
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
      setIsCreateOpen(false);
      onRoomSelectById(roomId as string);
    } catch (error) {
      console.error('Error creating room from sidebar:', error);
      setCreateError(error instanceof Error ? error.message : t('createRoomFailed'));
    } finally {
      setIsCreating(false);
    }
  };

  const handleShareRoom = (room: Room) => {
    const roomUrl = buildRoomShareUrl(window.location.origin, window.location.pathname, room.id);
    handleCopyToClipboard(roomUrl);
  };

  const handleConfirmDeleteRoom = () => {
    if (roomToDelete) {
      onDeleteRoom(roomToDelete.id);
      setRoomToDelete(null);
    }
  };

  const openDeleteRoomModal = (room: Room) => {
    onModalTaskStart?.();
    setRoomToDelete(room);
  };

  const openRenameRoomModal = (room: Room) => {
    onModalTaskStart?.();
    setRoomToRename(room);
  };

  return (
    <>
      <aside
        ref={sidebarRef}
        className="relative hidden h-full flex-shrink-0 flex-col border-r border-[#dedbd0] bg-[#faf9f5] transition-[width] duration-200 dark:border-[#30302e] dark:bg-[#1d1d1b] md:flex"
        style={{
          width: isCollapsed ? DESKTOP_SIDEBAR_COLLAPSED_WIDTH : `var(--desktop-sidebar-width, ${sidebarWidth}px)`,
          maxWidth: isCollapsed
            ? DESKTOP_SIDEBAR_COLLAPSED_WIDTH
            : `var(--desktop-sidebar-max-width, calc(100% - ${DESKTOP_MAIN_MIN_WIDTH}px))`,
          ['--desktop-sidebar-width' as string]: `${sidebarWidth}px`,
        }}
      >
        <button
          type="button"
          aria-label={t('resizeSidebar')}
          className="group absolute inset-y-0 -right-4 z-40 w-8 cursor-col-resize touch-none focus-visible:outline-none"
          onPointerDown={handleSidebarResizeStart}
        >
          <span
            aria-hidden="true"
            data-code-agent-resize-highlight="desktop-sidebar"
            className="pointer-events-none absolute inset-y-0 left-1/2 z-50 ml-px w-0.5 -translate-x-1/2 rounded-full bg-transparent transition-colors duration-150 group-hover:bg-[#c96442] group-active:bg-[#c96442] group-focus-visible:bg-[#c96442]"
          />
        </button>
        <div
          className={`flex h-16 flex-shrink-0 items-center border-b border-[#dedbd0] dark:border-[#30302e] ${
            isCollapsed ? 'justify-center gap-1 px-2' : 'justify-between px-4'
          }`}
        >
          <button
            type="button"
            onClick={() => currentRoom ? setView('chat') : setView('rooms')}
            className="flex min-w-0 items-center gap-2 rounded-lg text-left"
          >
            <img src="/roomtalk-logo.svg" alt="RoomTalk Logo" className="h-8 w-8 flex-shrink-0" />
            {!isCollapsed && (
              <span className="truncate font-serif text-base font-medium text-[#141413] dark:text-[#faf9f5]">
                RoomTalk
              </span>
            )}
          </button>

          <HoverTooltip content={isCollapsed ? t('expandSidebar') : t('collapseSidebar')} placement="right">
            <Button
              isIconOnly
              size="sm"
              variant="light"
              aria-label={isCollapsed ? t('expandSidebar') : t('collapseSidebar')}
              onPress={() => setIsCollapsed((collapsed) => !collapsed)}
              className="h-8 w-8 min-w-8 rounded-lg text-[#5e5d59] dark:text-[#b0aea5]"
            >
              <CollapseIcon aria-hidden="true" className="h-4 w-4" />
            </Button>
          </HoverTooltip>
        </div>

        <div
          className={`flex flex-shrink-0 flex-col gap-2 border-b border-[#dedbd0] dark:border-[#30302e] ${
            isCollapsed ? 'items-center p-2' : 'p-3'
          }`}
        >
          <SidebarNavItem
            icon={<span className="text-lg" aria-hidden="true">🦊</span>}
            label={t('personalAgent')}
            isActive={view === 'personal' || (view === 'chat' && Boolean(currentRoom?.personalAgentOwnerId))}
            onPress={() => setView('personal')}
            isCollapsed={isCollapsed}
          />
          {view !== 'rooms' && (isCollapsed ? (
            <>
              <HoverTooltip content={t('create')} placement="right">
                <Button
                  isIconOnly
                  size="sm"
                  color="secondary"
                  aria-label={t('createRoomFromSidebar')}
                  onPress={openCreateModal}
                  className="h-10 w-10 min-w-10 rounded-lg bg-secondary text-secondary-foreground"
                >
                  <Plus aria-hidden="true" className="h-4 w-4" />
                </Button>
              </HoverTooltip>
              <HoverTooltip content={t('joinButton')} placement="right">
                <Button
                  isIconOnly
                  size="sm"
                  variant="flat"
                  aria-label={t('expandSidebarToJoinRoom')}
                  onPress={() => setIsCollapsed(false)}
                  className="h-10 w-10 min-w-10 rounded-lg bg-[#e8e6dc] text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5]"
                >
                  <LogIn aria-hidden="true" className="h-4 w-4" />
                </Button>
              </HoverTooltip>
            </>
          ) : (
            <>
              <Button
                fullWidth
                color="secondary"
                aria-label={t('createRoomFromSidebar')}
                onPress={openCreateModal}
                className="h-10 justify-start rounded-lg bg-secondary px-3 text-sm text-secondary-foreground shadow-[0_0_0_1px_#c96442]"
                startContent={<Plus aria-hidden="true" className="h-4 w-4" />}
              >
                {t('create')}
              </Button>
              <div className="flex w-full">
                <Input
                  placeholder={t('enterRoomId')}
                  value={joinRoomId}
                  onChange={(event) => setJoinRoomId(event.target.value)}
                  aria-label={t('enterRoomIdInSidebar')}
                  className="min-w-0 flex-1"
                  classNames={{
                    input: 'h-10',
                    inputWrapper: 'h-10 rounded-r-none border border-[#dedbd0] bg-[#faf9f5] dark:border-[#30302e] dark:bg-[#1d1d1b]',
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') handleJoinRoom();
                  }}
                />
                <Button
                  color="secondary"
                  aria-label={t('joinRoomFromSidebar')}
                  onPress={handleJoinRoom}
                  isDisabled={!joinRoomId.trim()}
                  className="h-10 min-w-[88px] rounded-l-none bg-[#30302e] px-3 text-sm text-[#faf9f5] dark:bg-[#faf9f5] dark:text-[#141413]"
                >
                  {t('joinButton')}
                </Button>
              </div>
            </>
          ))}
        </div>

        <div className={`min-h-0 flex-1 overflow-y-auto ${isCollapsed ? 'px-2 py-3' : 'px-3 py-4'}`}>
          <section className={isCollapsed ? 'mb-3' : 'mb-5'}>
            {!isCollapsed && (
              <div className="mb-2 flex items-center justify-between px-1">
                <h2 className="text-xs font-semibold uppercase text-[#5e5d59] dark:text-[#8f8d86]">
                  {t('chatRooms')}
                </h2>
                <span className="text-xs text-[#5e5d59] dark:text-[#8f8d86]">{isLoadingRooms ? '...' : rooms.length}</span>
              </div>
            )}
            <div className={isCollapsed ? 'flex flex-col items-center gap-1' : 'space-y-1'}>
              {rooms.length > 0 ? (
                rooms.map((room) => (
                  <SidebarRoomRow
                    key={room.id}
                    clientId={clientId}
                    room={room}
                    isActive={currentRoom?.id === room.id && view === 'chat'}
                    icon={room.type === 'codeAgent' ? Terminal : MessageCircle}
                    isCollapsed={isCollapsed}
                    onPress={() => onRoomSelect(room)}
                    onCopyRoomId={handleCopyToClipboard}
                    onShareRoom={handleShareRoom}
                    onRenameRoom={openRenameRoomModal}
                    onDeleteRoom={openDeleteRoomModal}
                  />
                ))
              ) : isLoadingRooms && isCollapsed ? (
                <div className="flex h-10 w-10 items-center justify-center rounded-lg text-[#5e5d59] dark:text-[#8f8d86]">
                  <LoaderCircle aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />
                </div>
              ) : isLoadingRooms && !isCollapsed ? (
                <div className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[#5e5d59] dark:text-[#8f8d86]">
                  <LoaderCircle aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" />
                  <span>...</span>
                </div>
              ) : null}
            </div>
          </section>

          <section>
            {!isCollapsed && (
              <div className="mb-2 flex items-center justify-between px-1">
                <h2 className="text-xs font-semibold uppercase text-[#5e5d59] dark:text-[#8f8d86]">
                  {t('savedRooms')}
                </h2>
                <span className="text-xs text-[#5e5d59] dark:text-[#8f8d86]">{isLoadingSavedRooms ? '...' : savedRooms.length}</span>
              </div>
            )}
            <div className={isCollapsed ? 'flex flex-col items-center gap-1' : 'space-y-1'}>
              {savedRooms.length > 0 ? (
                savedRooms.map((room) => (
                  <SidebarRoomRow
                    key={room.id}
                    clientId={clientId}
                    room={room}
                    isActive={currentRoom?.id === room.id && view === 'chat'}
                    icon={Bookmark}
                    isCollapsed={isCollapsed}
                    onPress={() => onRoomSelect(room)}
                    onCopyRoomId={handleCopyToClipboard}
                    onShareRoom={handleShareRoom}
                    onUnsaveRoom={(savedRoom) => onUnsaveRoom(savedRoom.id)}
                  />
                ))
              ) : isLoadingSavedRooms && isCollapsed ? (
                <div className="flex h-10 w-10 items-center justify-center rounded-lg text-[#5e5d59] dark:text-[#8f8d86]">
                  <LoaderCircle aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />
                </div>
              ) : isLoadingSavedRooms && !isCollapsed ? (
                <div className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[#5e5d59] dark:text-[#8f8d86]">
                  <LoaderCircle aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" />
                  <span>...</span>
                </div>
              ) : null}
            </div>
          </section>
        </div>

        <div
          className={`flex flex-shrink-0 flex-col border-t border-[#dedbd0] dark:border-[#30302e] ${
            isCollapsed ? 'items-center gap-2 p-2' : 'gap-3 p-3'
          }`}
        >
          {isCollapsed ? (
            <>
              <HoverTooltip content={username} placement="right">
                <Avatar name={getAvatarText(username)} color={getAvatarColor(username) as any} size="sm" />
              </HoverTooltip>
              <HoverTooltip content={t('copyUserId')} placement="right">
                <Button
                  isIconOnly
                  size="sm"
                  variant="flat"
                  onPress={() => handleCopyToClipboard(clientId)}
                  aria-label={`${t('copyUserId')} ${clientId}`}
                  className="h-10 w-10 min-w-10 rounded-lg bg-[#e8e6dc] text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5]"
                >
                  <Fingerprint aria-hidden="true" className="h-4 w-4" />
                </Button>
              </HoverTooltip>
              <SidebarNavItem
                icon={<Settings className="h-4 w-4" aria-hidden="true" />}
                label={t('settings')}
                isActive={view === 'settings'}
                onPress={() => setView('settings')}
                isCollapsed={isCollapsed}
              />
              <HoverTooltip content={isDark ? t('lightMode') : t('darkMode')} placement="right">
                <Button
                  isIconOnly
                  size="sm"
                  variant="flat"
                  onPress={toggleTheme}
                  aria-label={isDark ? t('switchToLightMode') : t('switchToDarkMode')}
                  className="h-10 w-10 min-w-10 rounded-lg bg-[#e8e6dc] text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5]"
                >
                  <ThemeIcon aria-hidden="true" className="h-4 w-4" />
                </Button>
              </HoverTooltip>
            </>
          ) : (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <Avatar name={getAvatarText(username)} color={getAvatarColor(username) as any} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#141413] dark:text-[#faf9f5]">{username}</p>
                  <p className="truncate text-xs text-[#5e5d59] dark:text-[#8f8d86]">{t('profile')}</p>
                </div>
                <HoverTooltip
                  content={
                    <div className="max-w-[240px]">
                      <p className="text-xs font-medium">{t('userId')}</p>
                      <p className="break-all text-[11px] opacity-80">{clientId}</p>
                    </div>
                  }
                >
                  <Button
                    isIconOnly
                    size="sm"
                    variant="flat"
                    onPress={() => handleCopyToClipboard(clientId)}
                    aria-label={`${t('copyUserId')} ${clientId}`}
                    className="h-8 w-8 min-w-8 flex-shrink-0 rounded-lg bg-[#e8e6dc] text-[#5e5d59] dark:bg-[#30302e] dark:text-[#b0aea5]"
                  >
                    <Fingerprint aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                </HoverTooltip>
              </div>

              <div className="flex items-center gap-2">
                <Dropdown>
                  <DropdownTrigger>
                    <Button
                      size="sm"
                      variant="flat"
                      className="min-w-0 flex-1 justify-start rounded-lg bg-[#e8e6dc] px-2 text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5]"
                      startContent={<Languages aria-hidden="true" className="h-4 w-4" />}
                      endContent={<ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />}
                    >
                      <span className="truncate">{currentLanguage.displayName}</span>
                    </Button>
                  </DropdownTrigger>
                  <DropdownMenu aria-label={t('languageSelection')} selectionMode="single" selectedKeys={[currentLanguage.key]}>
                    {languageOptions.map((option) => (
                      <DropdownItem
                        key={option.key}
                        textValue={t(option.labelKey)}
                        onPress={() => changeLanguage(option.key)}
                      >
                        {t(option.labelKey)}
                      </DropdownItem>
                    ))}
                  </DropdownMenu>
                </Dropdown>

                <HoverTooltip content={t('settings')}>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="flat"
                    onPress={() => setView('settings')}
                    aria-label={t('settings')}
                    className={`h-8 w-8 min-w-8 rounded-lg ${
                      view === 'settings'
                        ? '!bg-secondary !text-secondary-foreground'
                        : 'bg-[#e8e6dc] text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5]'
                    }`}
                  >
                    <Settings aria-hidden="true" className="h-4 w-4" />
                  </Button>
                </HoverTooltip>

                <HoverTooltip content={isDark ? t('lightMode') : t('darkMode')}>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="flat"
                    onPress={toggleTheme}
                    aria-label={isDark ? t('switchToLightMode') : t('switchToDarkMode')}
                    className="rounded-lg bg-[#e8e6dc] text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5]"
                  >
                    <ThemeIcon aria-hidden="true" className="h-4 w-4" />
                  </Button>
                </HoverTooltip>
              </div>
            </>
          )}
        </div>
      </aside>

      <RoomCreateModal
        isOpen={isCreateOpen}
        onClose={closeCreateModal}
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

      <Modal isOpen={!!roomToDelete} onClose={() => setRoomToDelete(null)}>
        <ModalContent>
          <ModalHeader>{t('confirmDeleteRoomTitle')}</ModalHeader>
          <ModalBody>
            <p className="break-words">{t('confirmDeleteRoomDescription', { roomName: roomToDelete?.name })}</p>
          </ModalBody>
          <ModalFooter>
            <Button variant="flat" onPress={() => setRoomToDelete(null)}>
              {t('cancel')}
            </Button>
            <Button color="danger" onPress={handleConfirmDeleteRoom}>
              {t('delete')}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <RoomRenameModal
        isOpen={!!roomToRename}
        room={roomToRename}
        onClose={() => setRoomToRename(null)}
        onRename={onRenameRoom}
      />
    </>
  );
};
