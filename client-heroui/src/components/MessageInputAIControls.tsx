import React from 'react';
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
} from '@heroui/react';
import { Icon } from '@iconify/react';
import { ArrowUp, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AIRoleManager } from './AIRoleManager';
import { HoverTooltip } from './HoverTooltip';
import { AIModelOption, formatModelPrice, getProviderLabel, isPremiumAIModel, getAIModelAccessReason } from '../utils/aiModels';
import { getClientAccountStatus, type AccountEntitlementInfo } from '../utils/socket';
import { AIRole, getAIRoleDisplayName } from '../utils/aiRoles';
import {
  MAX_AI_CONTEXT_MESSAGE_LIMIT,
  MIN_AI_CONTEXT_MESSAGE_LIMIT,
  normalizeAIContextMessageLimit,
} from '../utils/aiContext';
import {
  CodeAgentBackend,
  CodeAgentMode,
  getCodeAgentModeDescriptionKey,
  getCodeAgentModeIcon,
  getCodeAgentModeLabelKey,
  isCodexCodeAgentBackend,
  normalizeCodeAgentMode,
  normalizeCodeAgentModeList,
} from '../utils/codeAgent';
import {
  CODEX_PERMISSION_OPTIONS,
  CODEX_MODEL_OPTIONS,
  CODEX_REASONING_OPTIONS,
  CODEX_SPEED_OPTIONS,
  defaultCodexRunSettings,
  type CodexPermissionMode,
  type CodexRunSettings,
} from '../utils/codexSettings';

const formatPriceRate = (value: number | undefined) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value >= 10) return `$${value.toFixed(0)}`;
  if (value >= 1) return `$${value.toFixed(2).replace(/\.?0+$/, '')}`;
  return `$${value.toFixed(3).replace(/\.?0+$/, '')}`;
};

const ModelPriceGrid: React.FC<{ model: AIModelOption }> = ({ model }) => {
  if (!model.pricing) {
    return (
      <div className="mt-1 text-[11px] leading-4 text-[#5e5d59] dark:text-[#b0aea5]">
        —
      </div>
    );
  }

  const priceItems = [
    { label: 'IN', value: formatPriceRate(model.pricing.inputPerMillion) },
    { label: 'CACHE', value: formatPriceRate(model.pricing.cachedInputPerMillion) },
    { label: 'OUT', value: formatPriceRate(model.pricing.outputPerMillion) },
  ];

  return (
    <div className="mt-1 grid w-full grid-cols-3 gap-x-3 border-t border-[#dedbd0]/60 pt-1 dark:border-[#4d4c48]/55">
      {priceItems.map((item) => (
        <span
          key={item.label}
          className="min-w-0"
        >
          <span className="block truncate text-[8px] font-semibold leading-3 text-[#5e5d59] dark:text-[#8f8d86]">
            {item.label}
          </span>
          <span className="block truncate text-[10px] font-semibold leading-3 text-[#141413] dark:text-[#faf9f5]">
            {item.value === '—' ? item.value : `${item.value}/M`}
          </span>
        </span>
      ))}
    </div>
  );
};

const codexPermissionToCodeAgentMode = (permissionMode: CodexPermissionMode): CodeAgentMode => (
  permissionMode
);

const DEFAULT_CODEX_RUN_SETTINGS = defaultCodexRunSettings();

interface MessageInputAISettingsButtonProps {
  onOpen: () => void;
  isDisabled: boolean;
}

export const MessageInputAISettingsButton: React.FC<MessageInputAISettingsButtonProps> = ({ onOpen, isDisabled }) => {
  const { t } = useTranslation();

  return (
    <Button
      isIconOnly
      size="sm"
      variant="light"
      aria-label={t('aiSettings')}
      className="h-11 min-w-0 max-w-11 flex-1 rounded-full text-[#5e5d59] dark:text-[#b0aea5] md:h-9 md:max-w-9"
      onPress={onOpen}
      isDisabled={isDisabled}
    >
      <SlidersHorizontal size={20} />
    </Button>
  );
};

interface MessageInputAIControlsProps {
  roles: AIRole[];
  selectedRoleId: string;
  selectedRole: AIRole;
  aiModels: AIModelOption[];
  selectedAIModel: string;
  defaultAIModel: string;
  isSending: boolean;
  isAiProcessing: boolean;
  isAgentRunning?: boolean;
  isInputLocked?: boolean;
  canPost: boolean;
  isMacOS: boolean;
  currentInputText: string;
  attachmentCount: number;
  hasReviewComments?: boolean;
  aiContextMessageLimit: number;
  isSettingsOpen: boolean;
  onSettingsClose: () => void;
  onRoleChange: (roleId: string) => void;
  onModelChange: (model: string) => void;
  onAIContextMessageLimitChange: (limit: number) => void;
  onAddRole: (role: AIRole) => void;
  onUpdateRole: (role: AIRole) => void;
  onDeleteRole: (roleId: string) => void;
  onAskAI: (action: MessageInputAIAction) => void;
  onSend: () => void;
  isCodeAgentRoom?: boolean;
  codeAgentBackend?: CodeAgentBackend;
  codeAgentMode?: CodeAgentMode;
  codeAgentAvailableModes?: CodeAgentMode[];
  canSwitchCodeAgentMode?: boolean;
  onCodeAgentModeChange?: (mode: CodeAgentMode) => void;
  codexRunSettings?: CodexRunSettings;
  onCodexRunSettingsChange?: (settings: Partial<CodexRunSettings>) => void;
}

export type MessageInputAIAction = 'run' | 'stop' | 'queue';

export const MessageInputAIControls: React.FC<MessageInputAIControlsProps> = ({
  roles,
  selectedRoleId,
  selectedRole,
  aiModels,
  selectedAIModel,
  defaultAIModel,
  isSending,
  isAiProcessing,
  isAgentRunning = false,
  isInputLocked = false,
  canPost,
  isMacOS,
  currentInputText,
  attachmentCount,
  hasReviewComments = false,
  aiContextMessageLimit,
  isSettingsOpen,
  onSettingsClose,
  onRoleChange,
  onModelChange,
  onAIContextMessageLimitChange,
  onAddRole,
  onUpdateRole,
  onDeleteRole,
  onAskAI,
  onSend,
  isCodeAgentRoom = false,
  codeAgentBackend = 'code-agent',
  codeAgentMode = 'plan',
  codeAgentAvailableModes = ['plan'],
  canSwitchCodeAgentMode = codeAgentAvailableModes.length > 1,
  onCodeAgentModeChange,
  codexRunSettings = DEFAULT_CODEX_RUN_SETTINGS,
  onCodexRunSettingsChange,
}) => {
  const { t } = useTranslation();
  const [entitlement, setEntitlement] = React.useState<AccountEntitlementInfo | null>();
  React.useEffect(() => {
    if (!isSettingsOpen) return;
    let active = true;
    setEntitlement(undefined);
    void getClientAccountStatus().then(status => {
      if (active) setEntitlement(status?.entitlement || null);
    }).catch(() => { if (active) setEntitlement(null); });
    return () => { active = false; };
  }, [isSettingsOpen]);
  const modelAccessReason = (model: AIModelOption) => getAIModelAccessReason(entitlement, model);
  const codexAccessReason = (modelId: string) => getAIModelAccessReason(
    entitlement, aiModels.find(model => model.id === modelId) || { id: modelId },
  );
  const [isMobileViewport, setIsMobileViewport] = React.useState(false);
  const [aiContextMessageLimitDraft, setAIContextMessageLimitDraft] = React.useState(() => (
    normalizeAIContextMessageLimit(aiContextMessageLimit)
  ));
  const [selectedAIModelDraft, setSelectedAIModelDraft] = React.useState(selectedAIModel || defaultAIModel);
  const [selectedRoleIdDraft, setSelectedRoleIdDraft] = React.useState(selectedRoleId);
  const [codeAgentModeDraft, setCodeAgentModeDraft] = React.useState<CodeAgentMode>('plan');
  const [codexRunSettingsDraft, setCodexRunSettingsDraft] = React.useState<CodexRunSettings>(codexRunSettings);
  const [pendingPremiumModelId, setPendingPremiumModelId] = React.useState<string | null>(null);
  const [premiumConfirmationStep, setPremiumConfirmationStep] = React.useState<1 | 2>(1);
  const settingsMutationLockedRef = React.useRef(isInputLocked || isSending || isAiProcessing);
  settingsMutationLockedRef.current = isInputLocked || isSending || isAiProcessing;
  const pendingPremiumModel = aiModels.find(model => model.id === pendingPremiumModelId);
  const hasInputContent = currentInputText.trim().length > 0 || attachmentCount > 0;
  const roomSendHintId = React.useId();
  const hasQueueContent = isAgentRunning && (hasInputContent || hasReviewComments);
  const isControlLocked = isSending || isAiProcessing || isInputLocked || !canPost;
  const askActionLabel = isAgentRunning
    ? t(hasQueueContent ? 'codeAgentQueue' : 'codeAgentStop')
    : (isCodeAgentRoom ? t('runAgent') : t('askAI'));
  const askActionIcon = isAgentRunning
    ? (hasQueueContent ? 'lucide:list-end' : 'lucide:square')
    : (isCodeAgentRoom ? 'lucide:bot' : selectedRole.icon);
  const askAction: MessageInputAIAction = isAgentRunning
    ? (hasQueueContent ? 'queue' : 'stop')
    : 'run';
  const isCodexCodeAgent = isCodeAgentRoom && isCodexCodeAgentBackend(codeAgentBackend);
  const isCodexAppServer = isCodeAgentRoom && codeAgentBackend === 'codex-app-server';
  const effectiveAvailableCodeAgentModes = normalizeCodeAgentModeList(codeAgentAvailableModes);
  const normalizedCodeAgentMode = normalizeCodeAgentMode(codeAgentMode);
  const effectiveCodeAgentMode = effectiveAvailableCodeAgentModes.includes(normalizedCodeAgentMode)
    ? normalizedCodeAgentMode
    : effectiveAvailableCodeAgentModes[0];
  const canSwitchEffectiveCodeAgentMode = isCodeAgentRoom && effectiveAvailableCodeAgentModes.length > 1 && canSwitchCodeAgentMode;
  const appliedAIModelId = selectedAIModel || defaultAIModel;
  const selectedRoleDraft = roles.find(role => role.id === selectedRoleIdDraft) || selectedRole;
  const codeAgentModeOptions: Array<{ id: CodeAgentMode; label: string; icon: string }> = [
    ...effectiveAvailableCodeAgentModes.map(mode => ({
      id: mode,
      label: t(getCodeAgentModeLabelKey(mode)),
      icon: getCodeAgentModeIcon(mode),
    })),
  ];
  const codexPermissionOptions = CODEX_PERMISSION_OPTIONS.filter(option => effectiveAvailableCodeAgentModes.includes(option.id));
  const selectedCodexPermissionOption = (
    codexPermissionOptions.find(option => option.id === codexRunSettingsDraft.permissionMode)
    || codexPermissionOptions[0]
    || CODEX_PERMISSION_OPTIONS[0]
  );
  const selectedCodexModelSupportsFast = CODEX_MODEL_OPTIONS.find(
    option => option.id === codexRunSettingsDraft.model
  )?.supportsFast === true;
  const compactItemClassNames = {
    base: "w-full px-2 py-2",
    title: "text-xs font-medium leading-4 text-[#141413] dark:text-[#faf9f5]",
    wrapper: "min-w-0 w-full",
  };

  React.useEffect(() => {
    const query = window.matchMedia('(max-width: 640px)');
    const updateViewport = () => setIsMobileViewport(query.matches);

    updateViewport();
    query.addEventListener('change', updateViewport);

    return () => query.removeEventListener('change', updateViewport);
  }, []);

  React.useEffect(() => {
    if (!isSettingsOpen || isInputLocked) {
      setPendingPremiumModelId(null);
      setPremiumConfirmationStep(1);
      return;
    }
    setAIContextMessageLimitDraft(normalizeAIContextMessageLimit(aiContextMessageLimit));
    setSelectedAIModelDraft(appliedAIModelId);
    setSelectedRoleIdDraft(selectedRoleId);
    setCodeAgentModeDraft(effectiveCodeAgentMode);
    setCodexRunSettingsDraft({
      ...codexRunSettings,
      permissionMode: isCodexCodeAgent
        ? effectiveCodeAgentMode as CodexPermissionMode
        : (effectiveCodeAgentMode === 'plan' ? 'plan' : codexRunSettings.permissionMode),
    });
    setPendingPremiumModelId(null);
    setPremiumConfirmationStep(1);
  }, [aiContextMessageLimit, appliedAIModelId, codexRunSettings, effectiveCodeAgentMode, isCodexCodeAgent, isInputLocked, selectedRoleId, isSettingsOpen]);

  const closePremiumConfirmation = () => {
    setPendingPremiumModelId(null);
    setPremiumConfirmationStep(1);
  };

  const requestModelChange = (modelId: string) => {
    if (settingsMutationLockedRef.current || !isSettingsOpen) return;
    if (modelId === selectedAIModelDraft) return;

    const model = aiModels.find(item => item.id === modelId);
    if (model && modelAccessReason(model)) return;
    if (model && isPremiumAIModel(model)) {
      setPendingPremiumModelId(model.id);
      setPremiumConfirmationStep(1);
      return;
    }

    setSelectedAIModelDraft(modelId);
  };

  const confirmPremiumModelChange = () => {
    if (settingsMutationLockedRef.current || !isSettingsOpen) {
      closePremiumConfirmation();
      return;
    }
    if (!pendingPremiumModel) {
      closePremiumConfirmation();
      return;
    }

    if (premiumConfirmationStep === 1) {
      setPremiumConfirmationStep(2);
      return;
    }

    setSelectedAIModelDraft(pendingPremiumModel.id);
    closePremiumConfirmation();
  };

  const handleAIContextMessageLimitInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setAIContextMessageLimitDraft(normalizeAIContextMessageLimit(event.target.value, MIN_AI_CONTEXT_MESSAGE_LIMIT));
  };

  const handleCodeAgentModeSelection = (keys: 'all' | Set<React.Key>) => {
    if (keys === 'all') return;
    const selectedKey = Array.from(keys)[0]?.toString();
    if (isCodexCodeAgent && (selectedKey === 'plan' || selectedKey === 'edit' || selectedKey === 'approveForMe' || selectedKey === 'fullAccess')) {
      setCodexRunSettingsDraft(current => ({ ...current, permissionMode: selectedKey }));
      setCodeAgentModeDraft(codexPermissionToCodeAgentMode(selectedKey));
      return;
    }
    const selectedMode = normalizeCodeAgentMode(selectedKey);
    if (effectiveAvailableCodeAgentModes.includes(selectedMode)) {
      setCodeAgentModeDraft(selectedMode);
    }
  };
  const handleCodexModelSelection = (keys: 'all' | Set<React.Key>) => {
    if (keys === 'all') return;
    const selectedKey = Array.from(keys)[0]?.toString();
    const selectedModel = CODEX_MODEL_OPTIONS.find(option => option.id === selectedKey);
    if (selectedModel) {
      setCodexRunSettingsDraft(current => ({
        ...current,
        model: selectedModel.id,
        serviceTier: selectedModel.supportsFast ? current.serviceTier : 'default',
      }));
    }
  };
  const handleCodexReasoningSelection = (keys: 'all' | Set<React.Key>) => {
    if (keys === 'all') return;
    const selectedKey = Array.from(keys)[0]?.toString();
    if (selectedKey === 'low' || selectedKey === 'medium' || selectedKey === 'high' || selectedKey === 'xhigh') {
      setCodexRunSettingsDraft(current => ({ ...current, reasoningEffort: selectedKey }));
    }
  };
  const handleCodexSpeedSelection = (keys: 'all' | Set<React.Key>) => {
    if (keys === 'all') return;
    const selectedKey = Array.from(keys)[0]?.toString();
    if (selectedKey === 'default' || (selectedKey === 'priority' && selectedCodexModelSupportsFast)) {
      setCodexRunSettingsDraft(current => ({ ...current, serviceTier: selectedKey }));
    }
  };
  const normalizedAIContextMessageLimitDraft = normalizeAIContextMessageLimit(aiContextMessageLimitDraft);
  const normalizedAIContextMessageLimit = normalizeAIContextMessageLimit(aiContextMessageLimit);
  const settingsChanged = (
    (!isCodexCodeAgent && selectedAIModelDraft !== appliedAIModelId)
    || normalizedAIContextMessageLimitDraft !== normalizedAIContextMessageLimit
    || (!isCodeAgentRoom && selectedRoleIdDraft !== selectedRoleId)
    || (isCodeAgentRoom && codeAgentModeDraft !== effectiveCodeAgentMode)
    || (isCodexCodeAgent && (
      codexRunSettingsDraft.model !== codexRunSettings.model
      || codexRunSettingsDraft.reasoningEffort !== codexRunSettings.reasoningEffort
      || codexRunSettingsDraft.permissionMode !== codexRunSettings.permissionMode
      || codexRunSettingsDraft.serviceTier !== codexRunSettings.serviceTier
    ))
  );
  const handleSettingsApply = () => {
    if (settingsMutationLockedRef.current || !settingsChanged) return;

    if (!isCodexCodeAgent && selectedAIModelDraft !== appliedAIModelId) {
      onModelChange(selectedAIModelDraft);
    }
    if (isCodexCodeAgent && (
      codexRunSettingsDraft.model !== codexRunSettings.model
      || codexRunSettingsDraft.reasoningEffort !== codexRunSettings.reasoningEffort
      || codexRunSettingsDraft.permissionMode !== codexRunSettings.permissionMode
      || codexRunSettingsDraft.serviceTier !== codexRunSettings.serviceTier
    )) {
      onCodexRunSettingsChange?.(codexRunSettingsDraft);
    }
    if (!isCodeAgentRoom && selectedRoleIdDraft !== selectedRoleId) {
      onRoleChange(selectedRoleIdDraft);
    }
    if (isCodeAgentRoom && codeAgentModeDraft !== effectiveCodeAgentMode && canSwitchEffectiveCodeAgentMode) {
      onCodeAgentModeChange?.(codeAgentModeDraft);
    }
    if (normalizedAIContextMessageLimitDraft !== normalizedAIContextMessageLimit) {
      setAIContextMessageLimitDraft(normalizedAIContextMessageLimitDraft);
      onAIContextMessageLimitChange(normalizedAIContextMessageLimitDraft);
    }
    onSettingsClose();
  };

  return (
    <>
      <HoverTooltip content={`${askActionLabel} (${isMacOS ? 'Command' : 'Ctrl'}+Enter)`} placement="top">
        <Button
          type="button"
          color={isCodeAgentRoom ? 'default' : selectedRole.color}
          size="sm"
          onPress={() => onAskAI(askAction)}
          isDisabled={isAgentRunning ? isSending || isAiProcessing || isInputLocked || (hasQueueContent && !canPost) : isControlLocked}
          aria-label={askActionLabel}
          aria-keyshortcuts={isMacOS ? 'Meta+Enter' : 'Control+Enter'}
          aria-busy={isAiProcessing}
          className="[grid-area:ask] relative !h-11 !min-w-0 overflow-hidden rounded-full bg-transparent px-0 text-sm font-semibold text-secondary dark:text-[#ff9b76] md:!h-9 md:bg-[#30302e] md:px-3 md:text-xs md:text-[#faf9f5] dark:md:bg-[#faf9f5] dark:md:text-[#141413]"
        >
          <span className={`flex min-w-0 items-center justify-center gap-1 md:gap-1.5 ${isAiProcessing ? 'opacity-0' : 'opacity-100'}`}>
            <Icon icon={askActionIcon} className={`h-4 w-4 shrink-0 ${isAgentRunning ? '' : 'hidden md:block'}`} />
            {!isAgentRunning && <span className="md:hidden">{isCodexCodeAgent ? '@Codex' : '@AI'}</span>}
            <span className={isAgentRunning ? 'whitespace-normal text-xs leading-tight' : 'hidden md:inline'}>{askActionLabel}</span>
          </span>
          {isAiProcessing && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <Icon icon="lucide:loader-circle" className="h-4 w-4 animate-spin" />
            </span>
          )}
        </Button>
      </HoverTooltip>

      <HoverTooltip content={`${t('send')} (Enter)`} placement="top">
        <Button
          type="button"
          onPress={onSend}
          color="primary"
          size="sm"
          isDisabled={isControlLocked || !hasInputContent}
          aria-label={t('send')}
          aria-describedby={roomSendHintId}
          aria-keyshortcuts="Enter"
          aria-busy={isSending}
          data-testid="send-button"
          className="[grid-area:send] relative !h-11 !w-11 !min-w-0 justify-self-end overflow-hidden rounded-full bg-secondary px-0 text-secondary-foreground hover:bg-[#94462f] dark:hover:bg-[#e08a6a] md:!h-9 md:!w-auto md:!min-w-9 md:px-3"
        >
          <span className={`flex items-center justify-center gap-1.5 ${isSending ? 'opacity-0' : 'opacity-100'}`}>
            <ArrowUp className="h-6 w-6 md:h-4 md:w-4" />
            <span className="hidden md:inline">{t('send')}</span>
          </span>
          {isSending && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <Icon icon="lucide:loader-circle" className="h-4 w-4 animate-spin" />
            </span>
          )}
        </Button>
      </HoverTooltip>
      <span
        id={roomSendHintId}
        className="[grid-area:hint] self-center pr-1 text-right text-xs leading-4 text-[#5e5d59] dark:text-[#b0aea5] md:sr-only"
      >
        {t('roomSendOnly')}
      </span>

      <Modal
        isOpen={isSettingsOpen}
        onClose={onSettingsClose}
        size={isMobileViewport ? 'md' : '3xl'}
        placement={isMobileViewport ? 'bottom' : 'center'}
        scrollBehavior="inside"
        classNames={{
          wrapper: "items-end px-0 sm:items-center sm:px-6",
          base: "m-0 max-h-[82dvh] w-full max-w-none rounded-b-none rounded-t-2xl border border-[#dedbd0] bg-[#faf9f5] dark:border-[#30302e] dark:bg-[#1d1d1b] sm:m-4 sm:max-h-[85dvh] sm:w-full sm:max-w-3xl sm:rounded-large",
          header: "px-5 pb-2 pt-5 sm:px-6",
          body: "px-5 py-3 sm:px-6",
          footer: "px-5 pb-5 pt-2 sm:px-6",
          closeButton: "right-4 top-4",
        }}
      >
        <ModalContent>
          <ModalHeader>{t('aiSettings')}</ModalHeader>
          <ModalBody>
            {isCodexCodeAgent ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Select
                  size="sm"
                  popoverProps={{ disableAnimation: true }}
                  label={t('selectCodexModel')}
                  data-testid="codex-model-select"
                  isLoading={entitlement === undefined}
                  isDisabled={entitlement === undefined}
                  disabledKeys={CODEX_MODEL_OPTIONS.filter(model => codexAccessReason(model.id)).map(model => model.id)}
                  selectedKeys={[codexRunSettingsDraft.model]}
                  onSelectionChange={handleCodexModelSelection}
                  classNames={{
                    trigger: "min-h-11 rounded-lg border border-[#dedbd0] bg-[#faf9f5] text-[#4d4c48] dark:border-[#30302e] dark:bg-[#242421] dark:text-[#faf9f5]",
                    label: "text-[#5e5d59] dark:text-[#b0aea5]",
                    value: "text-sm font-semibold",
                    popoverContent: "w-[min(18rem,calc(100vw-2rem))] border border-[#dedbd0] bg-[#faf9f5] dark:border-[#30302e] dark:bg-[#1d1d1b]",
                    listboxWrapper: "relative max-h-[14rem] overflow-y-auto [scrollbar-width:thin] [scrollbar-color:#5e5d59_transparent]",
                  }}
                  startContent={<Icon icon="lucide:terminal" className="h-4 w-4" />}
                >
                  {CODEX_MODEL_OPTIONS.map((model) => (
                    <SelectItem
                      key={model.id}
                      classNames={compactItemClassNames}
                      textValue={model.label}
                    >
                      <span className="block truncate text-xs font-medium leading-4">
                        {model.label}
                      </span>
                      {codexAccessReason(model.id) && <span className="block text-[10px] text-warning">{t(codexAccessReason(model.id)!)}</span>}
                    </SelectItem>
                  ))}
                </Select>
                <Select
                  size="sm"
                  popoverProps={{ disableAnimation: true }}
                  label={t('selectCodexReasoning')}
                  data-testid="codex-reasoning-select"
                  selectedKeys={[codexRunSettingsDraft.reasoningEffort]}
                  onSelectionChange={handleCodexReasoningSelection}
                  classNames={{
                    trigger: "min-h-11 rounded-lg border border-[#dedbd0] bg-[#faf9f5] text-[#4d4c48] dark:border-[#30302e] dark:bg-[#242421] dark:text-[#faf9f5]",
                    label: "text-[#5e5d59] dark:text-[#b0aea5]",
                    value: "text-sm font-semibold",
                    popoverContent: "w-[min(15rem,calc(100vw-2rem))] border border-[#dedbd0] bg-[#faf9f5] dark:border-[#30302e] dark:bg-[#1d1d1b]",
                  }}
                  startContent={<Icon icon="lucide:gauge" className="h-4 w-4" />}
                >
                  {CODEX_REASONING_OPTIONS.map((option) => (
                    <SelectItem
                      key={option.id}
                      classNames={compactItemClassNames}
                      startContent={<Icon icon="lucide:gauge" className="h-3.5 w-3.5" />}
                    >
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </Select>
                {isCodexAppServer ? (
                  <Select
                    size="sm"
                    popoverProps={{ disableAnimation: true }}
                    label={t('selectCodexSpeed')}
                    data-testid="codex-speed-select"
                    selectedKeys={[codexRunSettingsDraft.serviceTier]}
                    onSelectionChange={handleCodexSpeedSelection}
                    classNames={{
                      trigger: "min-h-11 rounded-lg border border-[#dedbd0] bg-[#faf9f5] text-[#4d4c48] dark:border-[#30302e] dark:bg-[#242421] dark:text-[#faf9f5]",
                      label: "text-[#5e5d59] dark:text-[#b0aea5]",
                      value: "text-sm font-semibold",
                      popoverContent: "w-[min(18rem,calc(100vw-2rem))] border border-[#dedbd0] bg-[#faf9f5] dark:border-[#30302e] dark:bg-[#1d1d1b]",
                    }}
                    startContent={<Icon icon="lucide:gauge-circle" className="h-4 w-4" />}
                  >
                    {CODEX_SPEED_OPTIONS.map((option) => (
                      <SelectItem
                        key={option.id}
                        classNames={compactItemClassNames}
                        textValue={t(option.labelKey)}
                        isDisabled={option.id === 'priority' && !selectedCodexModelSupportsFast}
                      >
                        <span className="block min-w-0">
                          <span className="block truncate text-xs font-semibold leading-4">{t(option.labelKey)}</span>
                          <span className="block text-[11px] leading-4 text-[#5e5d59] dark:text-[#b0aea5]">{t(option.descriptionKey)}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </Select>
                ) : null}
              </div>
            ) : (
              <Select
                size="sm"
                popoverProps={{ disableAnimation: true }}
                label={t('selectAIModel')}
                data-testid="ai-model-select"
                isLoading={entitlement === undefined}
                isDisabled={entitlement === undefined}
                disabledKeys={aiModels.filter(model => modelAccessReason(model)).map(model => model.id)}
                selectedKeys={[selectedAIModelDraft]}
                onSelectionChange={(keys) => {
                  const selectedKey = Array.from(keys)[0]?.toString();
                  if (selectedKey) requestModelChange(selectedKey);
                }}
                classNames={{
                  trigger: "min-h-11 rounded-lg border border-[#dedbd0] bg-[#faf9f5] text-[#4d4c48] dark:border-[#30302e] dark:bg-[#242421] dark:text-[#faf9f5]",
                  label: "text-[#5e5d59] dark:text-[#b0aea5]",
                  value: "text-sm font-semibold",
                  popoverContent: "w-[min(22rem,calc(100vw-2rem))] border border-[#dedbd0] bg-[#faf9f5] dark:border-[#30302e] dark:bg-[#1d1d1b]",
                  listboxWrapper: "relative max-h-[16rem] overflow-y-auto [scrollbar-width:thin] [scrollbar-color:#5e5d59_transparent]",
                }}
                startContent={<Icon icon="lucide:brain-circuit" className="h-4 w-4" />}
              >
                {aiModels.map((model) => (
                  <SelectItem
                    key={model.id}
                    classNames={compactItemClassNames}
                    textValue={model.label}
                  >
                    <span className="block w-full min-w-0">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="min-w-0 truncate text-xs font-medium leading-4">
                          {model.label}
                        </span>
                        {!isCodeAgentRoom && model.supportsImages && (
                          <span className="shrink-0 text-[10px] font-medium text-[#45664a] dark:text-[#a5d8ac]">
                            {t('aiImageInput')}
                          </span>
                        )}
                        {model.isDefault && (
                          <Icon
                            icon="lucide:badge-check"
                            aria-label={t('defaultModel')}
                            className="flex-shrink-0 text-[#c96442] dark:text-[#ff9b76]"
                            width={11}
                            height={11}
                          />
                        )}
                        <span className="inline-flex flex-shrink-0 items-center rounded px-1 py-px text-[9px] font-semibold leading-none border border-[#c2c0b6]/60 bg-[#e8e6dc] text-[#4d4c48] dark:border-[#4d4c48]/60 dark:bg-[#30302e] dark:text-[#b0aea5] whitespace-nowrap">
                          {getProviderLabel(model.provider)}
                        </span>
                        {isPremiumAIModel(model) && (
                          <Icon icon="lucide:gem" className="flex-shrink-0 text-warning" width={10} height={10} />
                        )}
                      </span>
                      {modelAccessReason(model) && <span className="block text-[10px] text-warning">{t(modelAccessReason(model)!)}</span>}
                      <ModelPriceGrid model={model} />
                    </span>
                  </SelectItem>
                ))}
              </Select>
            )}
            {isCodeAgentRoom && (
              <div className="space-y-2 rounded-lg border border-[#dedbd0] bg-[#f0eee6] p-3 dark:border-[#30302e] dark:bg-[#242421]">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#5e5d59] dark:text-[#b0aea5]">
                  <Icon
                    icon={isCodexCodeAgent ? selectedCodexPermissionOption.icon : getCodeAgentModeIcon(codeAgentModeDraft)}
                    className="h-3.5 w-3.5"
                    aria-hidden="true"
                  />
                  {isCodexCodeAgent ? t('selectCodexPermission') : t('selectCodeAgentMode')}
                </div>
                <Select
                  size="sm"
                  popoverProps={{ disableAnimation: true }}
                  aria-label={isCodexCodeAgent ? t('selectCodexPermission') : t('codeAgentModeControl')}
                  data-testid="code-agent-mode-select"
                  selectedKeys={[isCodexCodeAgent ? selectedCodexPermissionOption.id : codeAgentModeDraft]}
                  onSelectionChange={handleCodeAgentModeSelection}
                  isDisabled={!canSwitchEffectiveCodeAgentMode}
                  classNames={{
                    trigger: "min-h-11 rounded-lg border border-[#dedbd0] bg-[#faf9f5] text-[#4d4c48] dark:border-[#30302e] dark:bg-[#1d1d1b] dark:text-[#faf9f5]",
                    value: "text-sm font-semibold",
                    popoverContent: "border border-[#dedbd0] bg-[#faf9f5] dark:border-[#30302e] dark:bg-[#1d1d1b]",
                  }}
                >
                  {isCodexCodeAgent
                    ? codexPermissionOptions.map((option) => (
                      <SelectItem
                        key={option.id}
                        classNames={compactItemClassNames}
                        startContent={<Icon icon={option.icon} className="h-3.5 w-3.5" />}
                      >
                        {t(option.labelKey)}
                      </SelectItem>
                    ))
                    : codeAgentModeOptions.map((option) => (
                      <SelectItem
                        key={option.id}
                        classNames={compactItemClassNames}
                        startContent={<Icon icon={option.icon} className="h-3.5 w-3.5" />}
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                </Select>
                <p className="text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">
                  {!canSwitchEffectiveCodeAgentMode
                    ? t('codeAgentModeLockedDescription')
                    : isCodexCodeAgent
                      ? t(selectedCodexPermissionOption.descriptionKey)
                      : t(getCodeAgentModeDescriptionKey(codeAgentModeDraft))}
                </p>
              </div>
            )}
            {!isCodeAgentRoom && (
              <Select
                size="sm"
                popoverProps={{ disableAnimation: true }}
                label={t('selectAIRole')}
                selectedKeys={[selectedRoleIdDraft]}
                onSelectionChange={(keys) => {
                  const selectedKey = Array.from(keys)[0]?.toString();
                  if (selectedKey) setSelectedRoleIdDraft(selectedKey);
                }}
                classNames={{
                  trigger: "min-h-11 rounded-lg border border-[#dedbd0] bg-[#faf9f5] text-[#4d4c48] dark:border-[#30302e] dark:bg-[#242421] dark:text-[#faf9f5]",
                  label: "text-[#5e5d59] dark:text-[#b0aea5]",
                  value: "text-sm font-semibold",
                  popoverContent: "w-52 border border-[#dedbd0] bg-[#faf9f5] dark:border-[#30302e] dark:bg-[#1d1d1b]",
                  listboxWrapper: "relative max-h-[14rem] overflow-y-auto [scrollbar-width:thin] [scrollbar-color:#5e5d59_transparent]",
                }}
                startContent={<Icon icon={selectedRoleDraft.icon} className="h-4 w-4" />}
              >
                {roles.map((role) => (
                  <SelectItem
                    key={role.id}
                    classNames={compactItemClassNames}
                    startContent={<Icon icon={role.icon} className="h-3.5 w-3.5" />}
                  >
                    {getAIRoleDisplayName(role, t)}
                  </SelectItem>
                ))}
              </Select>
            )}
            <div className="space-y-2 rounded-lg border border-[#dedbd0] bg-[#f0eee6] p-3 dark:border-[#30302e] dark:bg-[#242421]">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[#5e5d59] dark:text-[#b0aea5]">
                <Icon icon="lucide:brain-circuit" className="h-3.5 w-3.5" aria-hidden="true" />
                {t('aiContextLimit')}
              </div>
              <Input
                type="number"
                aria-label={t('aiContextLimit')}
                description={t('aiContextLimitDescription')}
                min={MIN_AI_CONTEXT_MESSAGE_LIMIT}
                max={MAX_AI_CONTEXT_MESSAGE_LIMIT}
                step={1}
                value={String(aiContextMessageLimitDraft)}
                onChange={handleAIContextMessageLimitInputChange}
                classNames={{ inputWrapper: 'h-11' }}
              />
            </div>
            {!isCodeAgentRoom && (
              <AIRoleManager
                roles={roles}
                selectedRoleId={selectedRoleIdDraft}
                onSelectRole={setSelectedRoleIdDraft}
                onAddRole={onAddRole}
                onUpdateRole={onUpdateRole}
                onDeleteRole={onDeleteRole}
              />
            )}
          </ModalBody>
          <ModalFooter>
            <Button
              color="secondary"
              onPress={handleSettingsApply}
              isDisabled={!settingsChanged || isInputLocked || isSending || isAiProcessing}
              className="bg-secondary text-secondary-foreground hover:bg-[#94462f] dark:hover:bg-[#e08a6a]"
            >
              {t('apply')}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal
        isOpen={isSettingsOpen && !isInputLocked && Boolean(pendingPremiumModel)}
        onClose={closePremiumConfirmation}
        isDismissable={false}
        size="md"
      >
        <ModalContent>
          <ModalHeader>
            {premiumConfirmationStep === 1
              ? t('premiumModelPriceConfirmationTitle')
              : t('premiumModelFinalConfirmationTitle')}
          </ModalHeader>
          <ModalBody>
            {pendingPremiumModel && (
              <div className="space-y-3 text-sm text-[#4d4c48] dark:text-[#b0aea5]">
                <p>
                  {premiumConfirmationStep === 1
                    ? t('premiumModelPriceConfirmationBody', {
                        model: pendingPremiumModel.label,
                        price: formatModelPrice(pendingPremiumModel),
                      })
                    : t('premiumModelFinalConfirmationBody', {
                        model: pendingPremiumModel.label,
                        price: formatModelPrice(pendingPremiumModel),
                      })}
                </p>
                <div className="rounded-md border border-warning-300 bg-warning-50 px-3 py-2 text-warning-700 dark:border-warning-700 dark:bg-warning-950/30 dark:text-warning-200">
                  {formatModelPrice(pendingPremiumModel)}
                </div>
              </div>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={closePremiumConfirmation}>{t('cancel')}</Button>
            <Button color="warning" onPress={confirmPremiumModelChange} isDisabled={isInputLocked || isSending || isAiProcessing}>
              {premiumConfirmationStep === 1 ? t('premiumModelPriceConfirmationContinue') : t('switchPremiumModel')}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
};
