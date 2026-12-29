import React from 'react';
import {
  Avatar,
  Button,
  Input,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  Chip,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
} from "@heroui/react";
import { Icon } from "@iconify/react";
import { Check, Copy, Pencil, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getKeyboardCompositionSnapshot, isConfirmingIMEComposition } from "../utils/keyboardComposition";
import { getAvatarText, getAvatarColor } from "../utils/userProfile";
import { getLanguageOption, languageOptions } from "../utils/languages";
import {
  getMembershipQueueLevel,
  MEMBERSHIP_QUEUE_LEVEL_LABEL_KEYS,
} from "../utils/membershipQueueLevel";
import { FeatureIntro } from "./FeatureIntro";
import { HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE } from "../utils/accessibility";
import {
  ClientAccountStatus,
  ClientAuthStatus,
  disconnectGoogleAccount,
  getAuthConfig,
  getClientAccountStatus,
  getClientAuthStatus,
  loginWithClientPassword,
  loginWithGoogleCredential,
  setClientPassword,
} from "../utils/socket";
import {
  disablePushNotifications,
  enablePushNotifications,
  getPushNotificationStatus,
  PushNotificationStatus,
  rebindExistingPushSubscription,
} from "../utils/pushNotifications";
import { CodexConnectionSettings } from "./CodexConnectionSettings";
import {
  GitHubConnectionStatus,
  connectGitHub,
  disconnectGitHub,
  getGitHubConnectionStatus,
} from "../utils/githubConnection";

const SoundCheck = React.lazy(() => import('./SoundCheck'));

const getGoogleClientId = () => import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
const warnPushRebindFailure = (error: unknown) => console.warn('Failed to refresh push subscription after sign-in:', error);
const GOOGLE_BUTTON_MAX_WIDTH = 320;
const GOOGLE_BUTTON_DARK_FRAME_GUTTER = 10;
const GOOGLE_BUTTON_DARK_FRAME_HEIGHT = 44;
const GITHUB_FINE_GRAINED_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new?name=RoomTalk&description=RoomTalk+agent+GitHub+access&expires_in=30&administration=write&contents=write&pull_requests=write&issues=write&actions=write&workflows=write&statuses=read';

type GoogleCredentialResponse = {
  credential?: string;
};

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (options: {
            client_id: string;
            callback: (response: GoogleCredentialResponse) => void;
            color_scheme?: 'default' | 'light' | 'dark';
            auto_select?: boolean;
            cancel_on_tap_outside?: boolean;
          }) => void;
          renderButton: (parent: HTMLElement, options: Record<string, unknown>) => void;
        };
      };
    };
  }
}

let googleIdentityScriptPromise: Promise<void> | null = null;

const loadGoogleIdentityScript = () => {
  if (googleIdentityScriptPromise) {
    return googleIdentityScriptPromise;
  }

  googleIdentityScriptPromise = new Promise<void>((resolve, reject) => {
    if (window.google?.accounts?.id) {
      resolve();
      return;
    }

    const existingScript = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
    if (existingScript) {
      existingScript.addEventListener('load', () => resolve(), { once: true });
      existingScript.addEventListener('error', () => reject(new Error('Failed to load Google sign-in')), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Google sign-in'));
    document.head.appendChild(script);
  });

  return googleIdentityScriptPromise;
};

const getGoogleButtonWidth = (buttonContainer: HTMLElement) => {
  const containerWidth = Math.floor(buttonContainer.getBoundingClientRect().width);
  return Math.min(GOOGLE_BUTTON_MAX_WIDTH, containerWidth || GOOGLE_BUTTON_MAX_WIDTH);
};

const tightenGoogleButtonDarkFrame = (buttonContainer: HTMLElement, buttonWidth: number) => {
  const iframe = buttonContainer.querySelector<HTMLIFrameElement>('iframe');
  if (!iframe) {
    return false;
  }

  iframe.style.height = `${GOOGLE_BUTTON_DARK_FRAME_HEIGHT}px`;
  iframe.style.margin = '-2px 0 0 -10px';
  iframe.style.maxWidth = 'none';
  iframe.style.width = `${buttonWidth + GOOGLE_BUTTON_DARK_FRAME_GUTTER * 2}px`;

  return true;
};

interface SettingsViewProps {
  clientId: string;
  username: string;
  handleSaveUsername: (name: string) => void;
  handleCopyToClipboard: (text: string) => void;
  isDark: boolean;
  setTheme: (theme: string) => void;
  i18n: any;
  changeLanguage: (lang: string) => void;
  isCodexConnectionsEnabled?: boolean;
  isGitHubConnectionsEnabled?: boolean;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  clientId,
  username,
  handleSaveUsername,
  handleCopyToClipboard,
  isDark,
  setTheme,
  i18n,
  changeLanguage,
  isCodexConnectionsEnabled = false,
  isGitHubConnectionsEnabled = false
}) => {
  const { t } = useTranslation();
  const usernameLabelId = React.useId();
  const [usernameDraft, setUsernameDraft] = React.useState<string | null>(null);
  const editingUsername = usernameDraft !== null;
  const trimmedName = usernameDraft?.trim() ?? '';
  const usernameError = !editingUsername ? undefined
    : !trimmedName ? t('errorEmptyUsername')
    : trimmedName.length > 40 ? t('usernameTooLong', { length: trimmedName.length }) : undefined;
  const editUsernameButtonRef = React.useRef<HTMLButtonElement>(null);
  const wasEditingUsername = React.useRef(false);
  const composingUsername = React.useRef(false);
  const compositionEndedAt = React.useRef(0);
  const [checkingSound, setCheckingSound] = React.useState(false);
  const currentLanguage = getLanguageOption(i18n.language);
  const [pushStatus, setPushStatus] = React.useState<PushNotificationStatus | null>(null);
  const pushReadVersion = React.useRef(0);
  const [pushError, setPushError] = React.useState('');
  const [isUpdatingPush, setIsUpdatingPush] = React.useState(false);
  const [clientAuthStatus, setClientAuthStatus] = React.useState<ClientAuthStatus | null>(null);
  const [isUpdatingClientAuth, setIsUpdatingClientAuth] = React.useState(false);
  const [clientAuthError, setClientAuthError] = React.useState('');
  const [clientAuthMessage, setClientAuthMessage] = React.useState('');
  const [currentClientPassword, setCurrentClientPassword] = React.useState('');
  const [newClientPassword, setNewClientPassword] = React.useState('');
  const [loginClientId, setLoginClientId] = React.useState('');
  const [loginPassword, setLoginPassword] = React.useState('');
  const [accountStatus, setAccountStatus] = React.useState<ClientAccountStatus | null>(null);
  const [googleConfigured, setGoogleConfigured] = React.useState(false);
  const [isUpdatingGoogleAuth, setIsUpdatingGoogleAuth] = React.useState(false);
  const [googleAuthError, setGoogleAuthError] = React.useState('');
  const [googleAuthMessage, setGoogleAuthMessage] = React.useState('');
  const [isGoogleDisconnectModalOpen, setIsGoogleDisconnectModalOpen] = React.useState(false);
  const googleButtonRef = React.useRef<HTMLDivElement | null>(null);
  const [githubStatus, setGitHubStatus] = React.useState<GitHubConnectionStatus | null>(null);
  const [githubToken, setGitHubToken] = React.useState('');
  const [isLoadingGitHubStatus, setIsLoadingGitHubStatus] = React.useState(false);
  const [isUpdatingGitHub, setIsUpdatingGitHub] = React.useState(false);
  const [githubError, setGitHubError] = React.useState('');
  const [githubMessage, setGitHubMessage] = React.useState('');

  React.useLayoutEffect(() => {
    if (!editingUsername && wasEditingUsername.current) {
      composingUsername.current = false;
      compositionEndedAt.current = 0;
      editUsernameButtonRef.current?.focus({ preventScroll: true });
    }
    wasEditingUsername.current = editingUsername;
  }, [editingUsername]);

  const saveUsername = () => {
    if (usernameError) return;
    handleSaveUsername(trimmedName);
    setUsernameDraft(null);
  };

  const handleUsernameKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    if (isConfirmingIMEComposition(getKeyboardCompositionSnapshot(
      event, composingUsername.current, compositionEndedAt.current
    ))) return;
    // Consume Enter before restoring focus to the edit button.
    event.preventDefault();
    if (event.key === 'Enter') saveUsername();
    else setUsernameDraft(null);
  };

  const refreshPushStatus = React.useCallback(async () => {
    const version = ++pushReadVersion.current;
    try {
      const status = await getPushNotificationStatus();
      if (pushReadVersion.current !== version) return;
      setPushStatus(status);
      setPushError('');
    } catch (error) {
      if (pushReadVersion.current !== version) return;
      setPushStatus(null);
      setPushError(error instanceof Error ? error.message : t('notificationUnknownError'));
    }
  }, [t]);

  React.useEffect(() => {
    void refreshPushStatus();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void refreshPushStatus();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [refreshPushStatus]);

  const refreshClientAuthStatus = React.useCallback(async () => {
    try {
      setClientAuthStatus(await getClientAuthStatus(clientId));
      setClientAuthError('');
    } catch (error) {
      setClientAuthError(error instanceof Error ? error.message : t('userIdLoginUnknownError'));
    }
  }, [clientId, t]);

  React.useEffect(() => {
    void refreshClientAuthStatus();
  }, [refreshClientAuthStatus]);

  React.useEffect(() => {
    void getAuthConfig()
      .then(config => setGoogleConfigured(config.googleConfigured))
      .catch(error => setGoogleAuthError(error instanceof Error ? error.message : t('googleSignInUnknownError')));
  }, [t]);

  const refreshAccountStatus = React.useCallback(async () => {
    try {
      const status = await getClientAccountStatus(clientId);
      setAccountStatus(status);
      if (status) {
        setGoogleConfigured(current => current || status.googleConfigured);
      }
      setGoogleAuthError('');
    } catch (error) {
      setGoogleAuthError(error instanceof Error ? error.message : t('googleSignInUnknownError'));
    }
  }, [clientId, t]);

  React.useEffect(() => {
    void refreshAccountStatus();
  }, [refreshAccountStatus]);

  const refreshGitHubStatus = React.useCallback(async () => {
    if (!isGitHubConnectionsEnabled) {
      setGitHubStatus(null);
      return;
    }
    setIsLoadingGitHubStatus(true);
    try {
      setGitHubStatus(await getGitHubConnectionStatus(clientId));
      setGitHubError('');
    } catch (error) {
      setGitHubError(error instanceof Error ? error.message : t('githubConnectionUnknownError'));
    } finally {
      setIsLoadingGitHubStatus(false);
    }
  }, [clientId, isGitHubConnectionsEnabled, t]);

  React.useEffect(() => {
    void refreshGitHubStatus();
  }, [refreshGitHubStatus]);

  const handlePushAction = async () => {
    setIsUpdatingPush(true);
    setPushError('');
    try {
      if (pushStatus === 'subscribed') await disablePushNotifications();
      if (pushStatus === 'default' || pushStatus === 'unsubscribed') await enablePushNotifications();
      await refreshPushStatus();
    } catch (error) {
      await refreshPushStatus();
      setPushError(error instanceof Error ? error.message : t('notificationUnknownError'));
    } finally {
      setIsUpdatingPush(false);
    }
  };

  const handleSetClientPassword = async () => {
    setClientAuthError('');
    setClientAuthMessage('');
    if (newClientPassword.length < 8 || newClientPassword.length > 128) {
      setClientAuthError(t('userIdPasswordLengthError'));
      return;
    }

    setIsUpdatingClientAuth(true);
    try {
      const status = await setClientPassword(newClientPassword, currentClientPassword || undefined);
      setClientAuthStatus(status);
      await refreshAccountStatus();
      setCurrentClientPassword('');
      setNewClientPassword('');
      setClientAuthMessage(t('userIdPasswordSaved'));
    } catch (error) {
      setClientAuthError(error instanceof Error ? error.message : t('userIdLoginUnknownError'));
    } finally {
      setIsUpdatingClientAuth(false);
    }
  };

  const handleLoginExistingClientId = async () => {
    setClientAuthError('');
    setClientAuthMessage('');
    if (!loginClientId.trim() || !loginPassword) {
      setClientAuthError(t('userIdLoginRequiredError'));
      return;
    }

    setIsUpdatingClientAuth(true);
    try {
      await loginWithClientPassword(loginClientId.trim(), loginPassword);
      await rebindExistingPushSubscription().catch(warnPushRebindFailure);
      setClientAuthMessage(t('userIdLoginSuccess'));
      window.setTimeout(() => window.location.reload(), 100);
    } catch (error) {
      setClientAuthError(error instanceof Error ? error.message : t('userIdLoginUnknownError'));
    } finally {
      setIsUpdatingClientAuth(false);
    }
  };

  const handleConnectGitHub = async () => {
    setGitHubError('');
    setGitHubMessage('');
    if (!githubToken.trim()) {
      setGitHubError(t('githubTokenRequired'));
      return;
    }
    setIsUpdatingGitHub(true);
    try {
      setGitHubStatus(await connectGitHub(clientId, githubToken));
      setGitHubToken('');
      setGitHubMessage(t('githubConnectionConnected'));
    } catch (error) {
      setGitHubError(error instanceof Error ? error.message : t('githubConnectionUnknownError'));
    } finally {
      setIsUpdatingGitHub(false);
    }
  };

  const handleDisconnectGitHub = async () => {
    setGitHubError('');
    setGitHubMessage('');
    setIsUpdatingGitHub(true);
    try {
      setGitHubStatus(await disconnectGitHub(clientId));
      setGitHubMessage(t('githubConnectionDisconnected'));
    } catch (error) {
      setGitHubError(error instanceof Error ? error.message : t('githubConnectionUnknownError'));
    } finally {
      setIsUpdatingGitHub(false);
    }
  };

  const handleGoogleCredential = React.useCallback(async (response: GoogleCredentialResponse) => {
    setGoogleAuthError('');
    setGoogleAuthMessage('');
    const credential = typeof response.credential === 'string' ? response.credential : '';
    if (!credential) {
      setGoogleAuthError(t('googleSignInUnknownError'));
      return;
    }

    setIsUpdatingGoogleAuth(true);
    try {
      const result = await loginWithGoogleCredential(credential);
      await rebindExistingPushSubscription().catch(warnPushRebindFailure);
      // Login already changed local credentials. A failed status read must not
      // leave the previous account's page running with the new account.
      const status = await getClientAccountStatus(result.clientId).finally(() => {
        window.setTimeout(() => window.location.reload(), 150);
      });
      if (!status) {
        throw new Error(t('googleSignInUnknownError'));
      }
      setAccountStatus(status);
      setClientAuthStatus({
        clientId: result.clientId,
        hasPassword: result.hasPassword,
        hasAccount: true,
      });
      setGoogleAuthMessage(t('googleSignInSuccess'));
    } catch (error) {
      setGoogleAuthError(error instanceof Error ? error.message : t('googleSignInUnknownError'));
    } finally {
      setIsUpdatingGoogleAuth(false);
    }
  }, [t]);

  const handleDisconnectGoogle = async () => {
    setGoogleAuthError('');
    setGoogleAuthMessage('');
    setIsUpdatingGoogleAuth(true);
    try {
      setAccountStatus(await disconnectGoogleAccount(clientId));
      setIsGoogleDisconnectModalOpen(false);
      setGoogleAuthMessage(t('googleDisconnectSuccess'));
    } catch (error) {
      setGoogleAuthError(error instanceof Error ? error.message : t('googleDisconnectUnknownError'));
    } finally {
      setIsUpdatingGoogleAuth(false);
    }
  };

  const googleClientId = getGoogleClientId();
  const isGoogleLoginAvailable = Boolean(googleClientId) && googleConfigured;
  const isGoogleLinked = accountStatus?.account?.googleLinked === true;
  const shouldRenderGoogleButton = isGoogleLoginAvailable && !isGoogleLinked;

  React.useEffect(() => {
    const buttonContainer = googleButtonRef.current;
    if (!shouldRenderGoogleButton || !buttonContainer || !googleClientId) {
      buttonContainer?.replaceChildren();
      return;
    }

    let cancelled = false;
    let buttonFrameObserver: MutationObserver | null = null;
    let animationFrame = 0;
    buttonContainer.replaceChildren();
    loadGoogleIdentityScript()
      .then(() => {
        if (cancelled || !window.google?.accounts?.id || !googleButtonRef.current) {
          return;
        }
        window.google.accounts.id.initialize({
          client_id: googleClientId,
          callback: handleGoogleCredential,
          color_scheme: isDark ? 'dark' : 'light',
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        googleButtonRef.current.replaceChildren();
        const buttonWidth = getGoogleButtonWidth(googleButtonRef.current);
        window.google.accounts.id.renderButton(googleButtonRef.current, {
          type: 'standard',
          theme: isDark ? 'filled_black' : 'outline',
          size: 'large',
          shape: 'rectangular',
          text: 'signin_with',
          logo_alignment: 'left',
          width: buttonWidth,
        });
        if (isDark) {
          const tightenFrame = () => {
            if (googleButtonRef.current) {
              const didTightenFrame = tightenGoogleButtonDarkFrame(googleButtonRef.current, buttonWidth);
              if (didTightenFrame) {
                buttonFrameObserver?.disconnect();
              }
            }
          };

          if (typeof MutationObserver !== 'undefined') {
            buttonFrameObserver = new MutationObserver(tightenFrame);
            buttonFrameObserver.observe(googleButtonRef.current, { childList: true, subtree: true });
          }

          animationFrame = window.requestAnimationFrame(tightenFrame);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setGoogleAuthError(error instanceof Error ? error.message : t('googleSignInUnknownError'));
        }
      });

    return () => {
      cancelled = true;
      buttonFrameObserver?.disconnect();
      if (animationFrame) {
        window.cancelAnimationFrame(animationFrame);
      }
      buttonContainer.replaceChildren();
    };
  }, [googleClientId, handleGoogleCredential, isDark, shouldRenderGoogleButton, t]);

  const pushStatusLabel = React.useMemo(() => {
    if (pushStatus === 'subscribed') return t('notificationStatusOn');
    if (pushStatus === 'ios-install-required') return t('notificationStatusInstallRequired');
    if (pushStatus === 'denied') return t('notificationStatusDenied');
    if (pushStatus === 'unsupported') return t('notificationStatusUnsupported');
    if (pushStatus === 'server-disabled') return t('notificationStatusServerDisabled');
    return t('notificationStatusOff');
  }, [pushStatus, t]);

  const notificationHelp = pushStatus === 'denied'
    ? t('notificationDeniedHelp')
    : pushStatus === 'ios-install-required'
      ? t('notificationIOSInstallHelp')
      : pushStatus === 'default' || pushStatus === 'unsubscribed' || pushStatus === 'subscribed'
        ? t('notificationHelp')
        : null;

  const githubStatusLabel = githubStatus?.status === 'connected'
    ? t('githubConnectionStatusConnected')
    : githubStatus?.status === 'reauth_required'
      ? t('githubConnectionStatusReauthRequired')
      : t('githubConnectionStatusDisconnected');

  const isNewClientPasswordValid = newClientPassword.length >= 8 && newClientPassword.length <= 128;
  const canSubmitExistingClientLogin = Boolean(loginClientId.trim() && loginPassword);
  const membershipQueueLevel = accountStatus?.entitlement
    ? getMembershipQueueLevel(accountStatus.entitlement.queuePriority)
    : null;

  return (
    <>
    <div className="h-full w-full overflow-y-auto p-4 md:p-8">
      <div className="mx-auto flex w-full max-w-3xl flex-col">
        <h2 className="mb-4 text-xl font-semibold text-[#141413] dark:text-[#faf9f5]">{t("settings")}</h2>

        <section className="border-t border-[#dedbd0] dark:border-[#30302e]">
          <div className="flex flex-col gap-2 border-b border-[#dedbd0] py-2 dark:border-[#30302e] sm:flex-row sm:items-center">
            <div id={usernameLabelId} className="w-full text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t("username")}
            </div>
            {editingUsername ? (
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <Input
                  autoFocus
                  size="sm"
                  className="min-w-0 flex-1"
                  classNames={{ inputWrapper: "h-11 rounded-lg" }}
                  value={usernameDraft}
                  aria-labelledby={usernameLabelId}
                  isInvalid={Boolean(usernameError)}
                  errorMessage={usernameError}
                  onValueChange={setUsernameDraft}
                  onCompositionStart={() => { composingUsername.current = true; }}
                  onCompositionEnd={() => {
                    composingUsername.current = false;
                    compositionEndedAt.current = Date.now();
                  }}
                  onKeyDown={handleUsernameKeyDown}
                />
                <div className="flex flex-shrink-0 gap-1">
                  <Button
                    isIconOnly
                    color="secondary"
                    className="h-11 w-11 min-w-11 rounded-lg"
                    isDisabled={Boolean(usernameError)}
                    onPress={saveUsername}
                    aria-label={t("save")}
                  >
                    <Check size={18} aria-hidden="true" />
                  </Button>
                  <Button isIconOnly variant="light" className="h-11 w-11 min-w-11 rounded-lg"
                    onPress={() => setUsernameDraft(null)} aria-label={t("cancel")}>
                    <X size={18} aria-hidden="true" />
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Avatar
                  name={getAvatarText(username)}
                  color={getAvatarColor(username) as any}
                  size="sm"
                  className="shrink-0 bg-[#30302e] text-[#faf9f5] dark:bg-[#faf9f5] dark:text-[#141413]"
                />
                <span className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{username}</span>
                <Button
                  ref={editUsernameButtonRef}
                  isIconOnly
                  variant="light"
                  className="h-11 w-11 min-w-11 shrink-0 rounded-lg text-secondary"
                  onPress={() => setUsernameDraft(username)}
                  aria-label={t("editUsername")}
                >
                  <Pencil size={17} aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 border-b border-[#dedbd0] py-2 dark:border-[#30302e] sm:flex-row sm:items-center">
            <div className="w-full text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t("userId")}
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <code className="min-w-0 flex-1 break-all text-xs text-[#4d4c48] dark:text-[#faf9f5]">
                {clientId}
              </code>
              <Button
                isIconOnly
                variant="light"
                className="h-11 w-11 min-w-11 shrink-0 rounded-lg text-secondary"
                onPress={() => handleCopyToClipboard(clientId)}
                aria-label={t("copyUserId")}
              >
                <Copy size={17} aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-2 border-b border-[#dedbd0] py-3 dark:border-[#30302e] sm:flex-row sm:items-center">
            <div className="w-full text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t("language")}
            </div>
            <Dropdown>
              <DropdownTrigger>
                <Button
                  variant="flat"
                  className="w-full justify-start rounded-lg bg-[#e8e6dc] text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5] sm:max-w-sm"
                  startContent={<Icon icon={currentLanguage.icon} />}
                  endContent={<Icon icon="lucide:chevron-down" width={14} />}
                >
                  {t(currentLanguage.labelKey)}
                </Button>
              </DropdownTrigger>
              <DropdownMenu
                aria-label={t("languageSelection")}
                onAction={(key) => changeLanguage(String(key))}
              >
                {languageOptions.map((option) => (
                  <DropdownItem key={option.key} textValue={t(option.labelKey)} startContent={<Icon icon={option.icon} />}>
                    {t(option.labelKey)}
                  </DropdownItem>
                ))}
              </DropdownMenu>
            </Dropdown>
          </div>

          <div className="flex flex-col gap-2 border-b border-[#dedbd0] py-3 dark:border-[#30302e] sm:flex-row sm:items-center">
            <div className="w-full text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t('readAloud')}
            </div>
            <Button variant="flat" className="justify-start sm:w-fit" onPress={() => setCheckingSound(true)}
              startContent={<Icon icon="lucide:volume-2" width={18} />}>
              {t('soundCheck')}
            </Button>
          </div>

          <div className="flex flex-col gap-2 border-b border-[#dedbd0] py-3 dark:border-[#30302e] sm:flex-row sm:items-center">
            <div className="w-full text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t("appearance")}
            </div>
            <div className="flex w-full gap-2 sm:max-w-sm">
              <Button
                className={`h-auto min-h-10 min-w-0 flex-1 whitespace-normal rounded-lg px-2 ${!isDark ? "bg-secondary text-secondary-foreground" : ""}`}
                variant={isDark ? "flat" : "solid"}
                color="secondary"
                aria-pressed={!isDark}
                startContent={<Icon icon="lucide:sun" aria-hidden="true" />}
                endContent={!isDark ? <Icon icon="lucide:check" aria-hidden="true" /> : undefined}
                onPress={() => isDark && setTheme("light")}
              >
                {t("lightMode")}
              </Button>
              <Button
                className={`h-auto min-h-10 min-w-0 flex-1 whitespace-normal rounded-lg px-2 ${isDark ? "bg-secondary text-secondary-foreground" : ""}`}
                variant={!isDark ? "flat" : "solid"}
                color="secondary"
                aria-pressed={isDark}
                startContent={<Icon icon="lucide:moon" aria-hidden="true" />}
                endContent={isDark ? <Icon icon="lucide:check" aria-hidden="true" /> : undefined}
                onPress={() => !isDark && setTheme("dark")}
              >
                {t("darkMode")}
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-2 border-b border-[#dedbd0] py-3 dark:border-[#30302e] sm:flex-row">
            <div className="w-full pt-1 text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t("membership")}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-3 sm:max-w-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Chip
                  size="sm"
                  variant="flat"
                  color={accountStatus?.entitlement?.effectiveTier === 'priority'
                    ? 'secondary'
                    : accountStatus?.entitlement?.effectiveTier === 'pro'
                      ? 'primary'
                      : 'default'}
                >
                  {t({
                    guest: 'membershipTierGuest',
                    free: 'membershipTierFree',
                    pro: 'membershipTierPro',
                    priority: 'membershipTierPriority',
                  }[accountStatus?.entitlement?.effectiveTier || 'guest'])}
                </Chip>
                {accountStatus?.entitlement && accountStatus.entitlement.status !== 'active' && (
                  <Chip size="sm" variant="flat" color="warning">
                    {t(accountStatus.entitlement.status === 'past_due'
                      ? 'membershipStatusPastDue'
                      : 'membershipStatusCancelled')}
                  </Chip>
                )}
                {accountStatus?.roles?.includes('admin') && (
                  <Chip size="sm" variant="flat" color="secondary">
                    {t('platformAdministrator')}
                  </Chip>
                )}
              </div>
              {accountStatus?.entitlement ? (
                <div className="grid grid-cols-2 gap-2 rounded-lg bg-[#e8e6dc] p-3 text-xs dark:bg-[#242423]">
                  <div>
                    <p className="text-[#77746b] dark:text-[#96938a]">{t("membershipCredits")}</p>
                    <p className="mt-1 font-semibold text-[#141413] dark:text-[#faf9f5]">
                      {accountStatus.entitlement.creditUnlimited
                        ? t('membershipUnlimited')
                        : new Intl.NumberFormat(undefined, {
                          style: 'currency',
                          currency: 'USD',
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 4,
                        }).format(accountStatus.entitlement.creditBalanceUsd)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[#77746b] dark:text-[#96938a]">{t("membershipUsage")}</p>
                    <p className="mt-1 font-semibold text-[#141413] dark:text-[#faf9f5]">
                      {new Intl.NumberFormat(undefined, {
                        style: 'currency',
                        currency: 'USD',
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 4,
                      }).format(accountStatus.entitlement.lifetimeUsageUsd)}
                    </p>
                  </div>
                  {membershipQueueLevel && (
                    <div className="col-span-2">
                      <p className="text-[#77746b] dark:text-[#96938a]">{t("membershipQueueLevel")}</p>
                      <p className="mt-1 font-semibold text-[#141413] dark:text-[#faf9f5]">
                        {t(MEMBERSHIP_QUEUE_LEVEL_LABEL_KEYS[membershipQueueLevel])}
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">
                  {t("membershipGuestHelp")}
                </p>
              )}
              {accountStatus?.entitlement
                && !accountStatus.entitlement.creditUnlimited
                && Number(accountStatus.entitlement.monthlyCreditAllowanceUsd) > 0 && (
                <p className="text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">
                  {t('membershipFreeMonthlyAllowance', { amount: accountStatus.entitlement.monthlyCreditAllowanceUsd })}
                </p>
              )}
              {accountStatus?.entitlement?.creditState === 'exhausted'
                && !accountStatus.entitlement.creditUnlimited && (
                <p className="text-xs leading-5 text-[#9a651f] dark:text-[#e9b96e]">
                  {t("membershipCreditsExhausted")}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 border-b border-[#dedbd0] py-3 dark:border-[#30302e] sm:flex-row">
            <div className="w-full pt-1 text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t("googleAccount")}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-3 sm:max-w-sm">
              {!isGoogleLinked && (
                <FeatureIntro
                  featureKey="google-account-login"
                  title={t("googleAccountIntroTitle")}
                  description={t("googleAccountIntroDescription")}
                  compact
                />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Chip
                  size="sm"
                  variant="flat"
                  color={isGoogleLinked ? 'success' : 'default'}
                >
                  {isGoogleLinked ? t("googleAccountLinked") : t("googleAccountNotLinked")}
                </Chip>
                {isGoogleLinked && accountStatus?.account && (
                  <Chip
                    size="sm"
                    variant="flat"
                    color={accountStatus.account.emailVerified ? 'success' : 'warning'}
                  >
                    {accountStatus.account.emailVerified ? t("googleEmailVerified") : t("googleEmailUnverified")}
                  </Chip>
                )}
                {isGoogleLinked && (
                  <Button
                    size="sm"
                    variant="flat"
                    color="danger"
                    isDisabled={!accountStatus?.hasPassword || isUpdatingGoogleAuth}
                    startContent={!isUpdatingGoogleAuth ? <Icon icon="lucide:unlink" /> : undefined}
                    onPress={() => setIsGoogleDisconnectModalOpen(true)}
                  >
                    {t('disconnectGoogle')}
                  </Button>
                )}
              </div>
              {isGoogleLinked && accountStatus?.account && (
                <div className="flex min-w-0 items-center gap-3 rounded-lg bg-[#e8e6dc] p-3 dark:bg-[#242423]">
                  <Avatar
                    size="sm"
                    src={accountStatus.account.avatarUrl}
                    name={accountStatus.account.displayName || accountStatus.account.email || "G"}
                    getInitials={getAvatarText}
                    className="flex-shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#141413] dark:text-[#faf9f5]">
                      {accountStatus.account.displayName || accountStatus.account.email || "Google"}
                    </p>
                    {accountStatus.account.email && (
                      <p className="truncate text-xs text-[#5e5d59] dark:text-[#b0aea5]">{accountStatus.account.email}</p>
                    )}
                  </div>
                </div>
              )}
              {shouldRenderGoogleButton && (
                <div
                  ref={googleButtonRef}
                  className={[
                    'w-full max-w-[320px]',
                    isDark ? 'h-10 overflow-hidden rounded-md bg-[#1d1d1b]' : 'min-h-10',
                    isUpdatingGoogleAuth ? 'pointer-events-none opacity-60' : '',
                  ].join(' ')}
                />
              )}
              {accountStatus && !isGoogleLoginAvailable && !isGoogleLinked && (
                <p className="text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">{t("googleAccountUnavailable")}</p>
              )}
              {isGoogleLinked && !accountStatus?.hasPassword && (
                <p className="flex items-start gap-1.5 text-xs leading-5 text-[#9a651f] dark:text-[#e9b96e]">
                  <Icon icon="lucide:shield-alert" className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('googleDisconnectPasswordRequired')}</span>
                </p>
              )}
              {isUpdatingGoogleAuth && (
                <p className="text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">{t("googleSignInInProgress")}</p>
              )}
              {googleAuthMessage && (
                <p role="status" aria-atomic="true" className="text-xs leading-5 text-[#2f7d4f] dark:text-[#7ed9a3]">
                  {googleAuthMessage}
                </p>
              )}
              {googleAuthError && (
                <p role="alert" aria-atomic="true" className="text-xs leading-5 text-[#b54832] dark:text-[#ff8b6e]">
                  {googleAuthError}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 py-3 sm:flex-row">
            <div className="w-full pt-1 text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t("userIdLogin")}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-3 sm:max-w-sm">
              <FeatureIntro
                featureKey="user-id-password-login"
                title={t("userIdLoginIntroTitle")}
                description={t("userIdLoginIntroDescription")}
                compact
              />
              <div className="flex flex-wrap items-center gap-2">
                <Chip
                  size="sm"
                  variant="flat"
                  color={clientAuthStatus?.hasPassword ? 'success' : 'default'}
                >
                  {clientAuthStatus?.hasPassword ? t("userIdPasswordEnabled") : t("userIdPasswordNotSet")}
                </Chip>
              </div>
              <div className="grid gap-2">
                {clientAuthStatus?.hasPassword && (
                  <Input
                    size="sm"
                    type="password"
                    label={t("currentUserIdPassword")}
                    aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE}
                    value={currentClientPassword}
                    onChange={(event) => setCurrentClientPassword(event.target.value)}
                    autoComplete="current-password"
                  />
                )}
                <Input
                  size="sm"
                  type="password"
                  label={clientAuthStatus?.hasPassword ? t("newUserIdPassword") : t("userIdPassword")}
                  aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE}
                  value={newClientPassword}
                  onChange={(event) => setNewClientPassword(event.target.value)}
                  minLength={8}
                  maxLength={128}
                  description={t("userIdPasswordLengthError")}
                  autoComplete="new-password"
                />
                <Button
                  size="sm"
                  color="secondary"
                  className="justify-self-start bg-secondary text-secondary-foreground"
                  isDisabled={!isNewClientPasswordValid || isUpdatingClientAuth}
                  isLoading={isUpdatingClientAuth}
                  startContent={!isUpdatingClientAuth ? <Icon icon="lucide:key-round" /> : undefined}
                  onPress={handleSetClientPassword}
                >
                  {clientAuthStatus?.hasPassword ? t("changeUserIdPassword") : t("setUserIdPassword")}
                </Button>
              </div>
              <div className="grid gap-2 border-t border-[#dedbd0] pt-3 dark:border-[#30302e]">
                <p className="text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">
                  {t("userIdLoginHelp")}
                </p>
                <Input
                  size="sm"
                  label={t("existingUserId")}
                  aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE}
                  value={loginClientId}
                  onChange={(event) => setLoginClientId(event.target.value)}
                  autoComplete="username"
                />
                <Input
                  size="sm"
                  type="password"
                  label={t("userIdPassword")}
                  aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE}
                  value={loginPassword}
                  onChange={(event) => setLoginPassword(event.target.value)}
                  autoComplete="current-password"
                />
                <Button
                  size="sm"
                  variant="flat"
                  className="justify-self-start"
                  isDisabled={!canSubmitExistingClientLogin || isUpdatingClientAuth}
                  isLoading={isUpdatingClientAuth}
                  startContent={!isUpdatingClientAuth ? <Icon icon="lucide:log-in" /> : undefined}
                  onPress={handleLoginExistingClientId}
                >
                  {t("useExistingUserId")}
                </Button>
              </div>
              {clientAuthMessage && (
                <p role="status" aria-atomic="true" className="text-xs leading-5 text-[#2f7d4f] dark:text-[#7ed9a3]">
                  {clientAuthMessage}
                </p>
              )}
              {clientAuthError && (
                <p role="alert" aria-atomic="true" className="text-xs leading-5 text-[#b54832] dark:text-[#ff8b6e]">
                  {clientAuthError}
                </p>
              )}
            </div>
          </div>
        </section>

        {isGitHubConnectionsEnabled && (
          <section className="mt-3 border-t border-[#dedbd0] dark:border-[#30302e]">
            <div className="flex flex-col gap-2 py-3 sm:flex-row">
              <div className="w-full pt-1 text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
                {t("githubConnection")}
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-3 sm:max-w-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Chip
                    size="sm"
                    variant="flat"
                    color={githubStatus?.status === 'connected' ? 'success' : githubStatus?.status === 'reauth_required' ? 'danger' : 'default'}
                  >
                    {githubStatusLabel}
                  </Chip>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="flat"
                    className="h-8 w-8 min-w-8"
                    isLoading={isLoadingGitHubStatus}
                    onPress={refreshGitHubStatus}
                    aria-label={t("refreshGitHubConnection")}
                  >
                    <Icon icon="lucide:refresh-cw" className="text-sm" />
                  </Button>
                  {githubStatus?.status === 'connected' && (
                    <Button
                      size="sm"
                      variant="flat"
                      isLoading={isUpdatingGitHub}
                      startContent={!isUpdatingGitHub ? <Icon icon="lucide:unlink" /> : undefined}
                      onPress={handleDisconnectGitHub}
                    >
                      {t("disconnectGitHub")}
                    </Button>
                  )}
                </div>
                {githubStatus?.status === 'connected' && githubStatus.account?.login ? (
                  <p className="flex min-w-0 items-center gap-1.5 text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">
                    <Icon icon="lucide:github" className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{t("githubConnectedAs")}</span>
                    <span className="truncate font-medium text-[#30302e] dark:text-[#faf9f5]">@{githubStatus.account.login}</span>
                  </p>
                ) : (
                  <>
                    <Input
                      size="sm"
                      type="password"
                      value={githubToken}
                      onValueChange={setGitHubToken}
                      label={t("githubToken")}
                      autoComplete="off"
                    />
                    <p className="text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">
                      {t("githubConnectionHelp")}
                    </p>
                    <Button
                      as="a"
                      href={GITHUB_FINE_GRAINED_TOKEN_URL}
                      target="_blank"
                      rel="noreferrer"
                      size="sm"
                      variant="light"
                      className="justify-self-start px-0 text-[#c96442]"
                      startContent={<Icon icon="lucide:external-link" />}
                    >
                      {t("githubCreateFineGrainedToken")}
                    </Button>
                    <Button
                      size="sm"
                      color="secondary"
                      className="justify-self-start bg-[#c96442] text-[#faf9f5]"
                      isLoading={isUpdatingGitHub}
                      startContent={!isUpdatingGitHub ? <Icon icon="lucide:github" /> : undefined}
                      onPress={handleConnectGitHub}
                    >
                      {t("connectGitHub")}
                    </Button>
                  </>
                )}
                {githubMessage && (
                  <p className="text-xs leading-5 text-[#2f7d4f] dark:text-[#7ed9a3]">{githubMessage}</p>
                )}
                {githubError && (
                  <p className="text-xs leading-5 text-[#b54832] dark:text-[#ff8b6e]">{githubError}</p>
                )}
              </div>
            </div>
          </section>
        )}

        {isCodexConnectionsEnabled && <CodexConnectionSettings key={clientId} clientId={clientId} />}

        <section className="mt-3 border-t border-[#dedbd0] dark:border-[#30302e]">
          <div className="flex flex-col gap-2 border-b border-[#dedbd0] py-3 dark:border-[#30302e] sm:flex-row sm:items-center">
            <div className="w-full text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32">
              {t("notifications")}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2 sm:max-w-sm">
              <div className="flex flex-wrap items-center gap-2">
                {pushStatus && (
                  <Chip
                    size="sm"
                    variant="flat"
                    color={pushStatus === 'subscribed' ? 'success' : pushStatus === 'denied' ? 'danger' : 'default'}
                  >
                    {pushStatusLabel}
                  </Chip>
                )}
                {pushStatus === null ? (
                  pushError && (
                    <Button size="sm" variant="flat" onPress={handlePushAction}>
                      {t("retry")}
                    </Button>
                  )
                ) : pushStatus === 'subscribed' ? (
                  <Button
                    size="sm"
                    variant="flat"
                    isLoading={isUpdatingPush}
                    startContent={!isUpdatingPush ? <Icon icon="lucide:bell-off" /> : undefined}
                    onPress={handlePushAction}
                  >
                    {t("disableNotifications")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    color="secondary"
                    className="bg-secondary text-secondary-foreground"
                    isDisabled={pushStatus === 'unsupported' || pushStatus === 'ios-install-required' || pushStatus === 'server-disabled' || pushStatus === 'denied'}
                    isLoading={isUpdatingPush}
                    startContent={!isUpdatingPush ? <Icon icon="lucide:bell" /> : undefined}
                    onPress={handlePushAction}
                  >
                    {t("enableNotifications")}
                  </Button>
                )}
              </div>
              {notificationHelp && (
                <p className="text-xs leading-5 text-[#5e5d59] dark:text-[#b0aea5]">{notificationHelp}</p>
              )}
              {pushError && (
                <p role="alert" aria-atomic="true" className="text-xs leading-5 text-[#b54832] dark:text-[#ff8b6e]">
                  {pushError}
                </p>
              )}
            </div>
          </div>

        </section>
      </div>
    </div>
    {checkingSound && (
      <Modal isOpen onClose={() => setCheckingSound(false)} scrollBehavior="inside" aria-label={t('soundCheck')}>
        <ModalContent>
          <ModalBody className="px-4 py-6">
            <React.Suspense fallback={null}><SoundCheck /></React.Suspense>
          </ModalBody>
        </ModalContent>
      </Modal>
    )}
    <Modal
      isOpen={isGoogleDisconnectModalOpen}
      onClose={() => !isUpdatingGoogleAuth && setIsGoogleDisconnectModalOpen(false)}
      size="md"
    >
      <ModalContent className="rounded-lg border border-[#dedbd0] bg-[#faf9f5] text-[#141413] shadow-none dark:border-[#3a3936] dark:bg-[#1d1d1b] dark:text-[#faf9f5]">
        <ModalHeader className="flex items-center gap-2 text-danger-600 dark:text-danger-400">
          <Icon icon="lucide:unlink" aria-hidden="true" />
          {t('googleDisconnectTitle')}
        </ModalHeader>
        <ModalBody className="gap-3 text-sm leading-6 text-[#5e5d59] dark:text-[#b0aea5]">
          {accountStatus?.account?.email && (
            <p dir="ltr" className="font-medium text-[#141413] [overflow-wrap:anywhere] dark:text-[#faf9f5]">
              {accountStatus.account.email}
            </p>
          )}
          <p>{t('googleDisconnectDescription')}</p>
          <p>{t('googleDisconnectKeepsData')}</p>
          {googleAuthError && (
            <p role="alert" aria-atomic="true" className="text-[#b54832] dark:text-[#ff8b6e]">
              {googleAuthError}
            </p>
          )}
        </ModalBody>
        <ModalFooter className="gap-2 border-t border-[#e5e2d9] dark:border-[#30302e]">
          <Button
            variant="light"
            isDisabled={isUpdatingGoogleAuth}
            onPress={() => setIsGoogleDisconnectModalOpen(false)}
          >
            {t('cancel')}
          </Button>
          <Button
            color="danger"
            isLoading={isUpdatingGoogleAuth}
            startContent={!isUpdatingGoogleAuth ? <Icon icon="lucide:unlink" /> : undefined}
            onPress={handleDisconnectGoogle}
          >
            {t('disconnectGoogle')}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
    </>
  );
};
