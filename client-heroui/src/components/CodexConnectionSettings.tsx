import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react';
import { ChevronDown, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  cancelCodexDeviceAuth,
  disconnectCodexConnection,
  getCodexConnectionStatus,
  startCodexDeviceAuth,
  type CodexConnectionStatus,
  type CodexDeviceAuthInfo,
  type CodexDeviceAuthStartResult,
} from '../utils/codexConnection';

type Connection = CodexConnectionStatus | CodexDeviceAuthStartResult;
type Action = 'start' | 'cancel' | 'disconnect';

const denied = (error: unknown) => error instanceof Error && 'status' in error &&
  (error.status === 401 || error.status === 403);

const alertStyle = 'text-sm leading-5 text-[#a13e2a] dark:text-[#ff9a85]';
const noteStyle = 'text-sm leading-5 text-[#5e5d59] dark:text-[#b0aea5]';

export function CodexConnectionSettings({ clientId }: { clientId: string }) {
  const { t } = useTranslation();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<'denied' | 'temporary' | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [failure, setFailure] = useState<{ action: Action; message: string } | null>(null);
  const [notice, setNotice] = useState('');
  const login = connection && 'deviceAuth' in connection ? connection : null;
  const pending = connection?.status === 'pending';
  const busy = useRef(false);
  const version = useRef(0);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const mainButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const ownsAccount = useCallback(() => {
    const active = localStorage.getItem('clientId');
    return !active || active === clientId;
  }, [clientId]);

  const clearAccess = () => {
    setConnection(null);
    setReadError('denied');
    setFailure(null);
    setNotice('');
  };

  const refresh = useCallback(async () => {
    if (busy.current) return;
    if (!ownsAccount()) return clearAccess();
    const request = ++version.current;
    setReading(true);
    try {
      const next = await getCodexConnectionStatus(clientId);
      if (request !== version.current) return;
      if (!ownsAccount() || next.clientId !== clientId) return clearAccess();
      // Only the start response has a code. Renewing status must never attach
      // that code to a login started in a different tab or on another device.
      setConnection(current =>
        current && 'deviceAuth' in current && next.status === 'pending' &&
        next.authVersion === current.authVersion && next.clientId === current.clientId ? current : next
      );
      if (next.status === 'connected') setFailure(current => current?.action === 'start' ? null : current);
      setReadError(null);
    } catch (error) {
      if (request !== version.current) return;
      if (!ownsAccount() || denied(error)) clearAccess();
      else setReadError('temporary');
    } finally {
      if (request === version.current) setReading(false);
    }
  }, [clientId, ownsAccount]);

  useEffect(() => {
    void refresh();
    return () => { version.current += 1; };
  }, [refresh]);

  useEffect(() => {
    if (!pending || reading || action) return;
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(timer);
  }, [pending, reading, action, refresh]);

  useEffect(() => {
    if (wasOpen.current && !login) {
      (mainButton.current ?? refreshButton.current)?.focus({ preventScroll: true });
    }
    wasOpen.current = Boolean(login);
  }, [login]);

  const perform = async (operation: Action) => {
    if (busy.current || (operation === 'cancel' && !login)) return;
    if (!ownsAccount()) return clearAccess();
    busy.current = true;
    const request = ++version.current;
    let refreshAfterFailure = false;
    setAction(operation);
    setReading(false);
    setFailure(null);
    setNotice('');
    setReadError(null);
    try {
      if (operation === 'start') {
        const started = await startCodexDeviceAuth(clientId);
        if (request !== version.current) return;
        if (!ownsAccount() || started.clientId !== clientId) return clearAccess();
        setConnection(started);
        if (secondsLeft(started.deviceAuth) !== 0) {
          window.open(started.deviceAuth.url, '_blank', 'noopener,noreferrer');
        }
      } else if (operation === 'disconnect') {
        const next = await disconnectCodexConnection(clientId);
        if (request !== version.current) return;
        if (!ownsAccount()) return clearAccess();
        setConnection(next);
        setNotice(t('codexConnectionDisconnected'));
      } else if (login) {
        const result = await cancelCodexDeviceAuth(clientId, login.authVersion);
        if (request !== version.current) return;
        if (!ownsAccount()) return clearAccess();
        setConnection(result.status);
        if (result.cancelled) setNotice(t('codexConnectionCancelled'));
        else if (result.status.status === 'disconnected') setNotice(t('codexConnectionDisconnected'));
      }
    } catch (error) {
      if (request !== version.current) return;
      if (!ownsAccount() || denied(error)) {
        clearAccess();
      } else {
        // The status row already explains an active login on another page.
        if (!(operation === 'start' && error instanceof Error && 'status' in error && error.status === 409)) {
          setFailure({ action: operation, message: error instanceof Error ? error.message : t('codexConnectionUnknownError') });
        }
        refreshAfterFailure = operation === 'start';
      }
    } finally {
      busy.current = false;
      setAction(null);
      if (refreshAfterFailure) void refresh();
    }
  };

  const account = connection?.status === 'connected' ? connection.account : null;
  const identity = account?.email || account?.name || account?.accountId || account?.userId;
  const plan = formatCodexPlanType(account?.planType);
  const stateLabel = connection?.status === 'connected' ? t('codexConnectionStatusConnected')
    : pending ? t('codexConnectionStatusConnecting')
    : connection?.status === 'reauth_required' ? t('codexConnectionStatusReauthRequired')
    : t('codexConnectionStatusDisconnected');
  const statusError = readError === 'denied' ? t('codexConnectionAccessLost')
    : readError === 'temporary' ? t('codexConnectionReadFailed') : null;

  return (
    <section className="mt-3 flex flex-col gap-2 border-t border-[#dedbd0] py-3 dark:border-[#30302e] sm:flex-row">
      <div className="text-sm font-medium text-[#5e5d59] dark:text-[#b0aea5] sm:w-32 sm:pt-3">
        {t('codexConnection')}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:max-w-sm">
        <div className="flex flex-wrap items-center gap-2">
          {connection && <span className="text-sm">{stateLabel}</span>}
          <Button
            ref={refreshButton}
            isIconOnly variant="light" className="h-11 w-11 min-w-11 rounded-lg"
            isLoading={reading && !connection} isDisabled={reading || Boolean(action)}
            aria-label={t('refreshCodexConnection')}
            onPress={() => {
              setFailure(null);
              setNotice('');
              void refresh();
            }}
          >
            <RefreshCw size={16} aria-hidden="true" />
          </Button>
          {connection && !login && (connection.status === 'connected' ? (
            <Button ref={mainButton} className="min-h-11 rounded-lg" variant="flat"
              isLoading={action === 'disconnect'} onPress={() => void perform('disconnect')}>
              {t('disconnectCodex')}
            </Button>
          ) : (
            <Button ref={mainButton} className="min-h-11 rounded-lg" color="secondary" variant={pending ? 'light' : 'solid'}
              isLoading={action === 'start'} onPress={() => void perform('start')}>
              {pending ? t('codexRestartLogin') : t('connectCodex')}
            </Button>
          ))}
        </div>
        {identity && (
          <p className={noteStyle + ' [overflow-wrap:anywhere]'}>
            {t('codexSignedInAs')} <strong className="font-medium">{identity}</strong>{plan && ' · ' + plan}
          </p>
        )}
        {pending && !login && <p className={noteStyle}>{t('codexConnectionPendingElsewhere')}</p>}
        {notice && <p role="status" aria-atomic="true" className={noteStyle}>{notice}</p>}
        {failure && failure.action !== 'cancel' && <p role="alert" aria-atomic="true" className={alertStyle}>{failure.message}</p>}
        {!login && statusError && <p role="alert" className={alertStyle}>{statusError}</p>}
      </div>
      {login && (
        <CodexLoginDialog
          key={login.authVersion}
          device={login.deviceAuth}
          closing={action === 'cancel'}
          onCancel={() => void perform('cancel')}
          error={failure?.action === 'cancel' ? failure.message : statusError}
        />
      )}
    </section>
  );
}

function secondsLeft(device: CodexDeviceAuthInfo) {
  const deadline = device.expiresAt ? Date.parse(device.expiresAt) : NaN;
  return Number.isFinite(deadline) ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : null;
}

function CodexLoginDialog({ device, closing, onCancel, error }: {
  device: CodexDeviceAuthInfo;
  closing: boolean;
  onCancel: () => void;
  error: string | null;
}) {
  const { t } = useTranslation();
  const [seconds, setSeconds] = useState(() => secondsLeft(device));
  const [copyState, setCopyState] = useState<'copying' | 'copied' | 'failed' | null>(null);
  const expired = seconds === 0;
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (expired) cancelButton.current?.focus({ preventScroll: true });
  }, [expired]);

  useEffect(() => {
    if (expired || !device.expiresAt) return;
    const update = () => setSeconds(secondsLeft(device));
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [device, expired]);

  const copy = async () => {
    if (closing || copyState === 'copying') return;
    if (secondsLeft(device) === 0) {
      setSeconds(0);
      return;
    }
    setCopyState('copying');
    try {
      await navigator.clipboard.writeText(device.code);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  };

  return (
    <Modal isOpen onClose={onCancel} size="md" scrollBehavior="inside"
      isDismissable={!closing} isKeyboardDismissDisabled={closing}
      classNames={{ base: 'rounded-xl bg-[#faf9f5] text-[#141413] shadow-none dark:bg-[#1d1d1b] dark:text-[#faf9f5]' }}>
      <ModalContent>
        <ModalHeader className="px-5 pb-2 pt-5 text-lg">{t('codexLoginTitle')}</ModalHeader>
        <ModalBody className="gap-3 px-5 pt-1">
          {expired ? (
            <p role="status" className={noteStyle}>{t('codexDeviceCodeExpired')}</p>
          ) : (
            <>
              <p className={noteStyle}>{t('codexDeviceCodeInstruction')}</p>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <code className="min-w-0 select-all break-all font-mono text-2xl font-semibold tracking-wide">{device.code}</code>
                  <button
                    type="button" aria-label={t('copyCodexDeviceCodeShort')} title={t('copyCodexDeviceCodeShort')}
                    className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-[#eceae3] hover:bg-[#e4e2da] aria-disabled:opacity-60 dark:bg-[#323230] dark:hover:bg-[#41413d]"
                    aria-disabled={closing || copyState === 'copying'} aria-busy={copyState === 'copying'}
                    onClick={copy}
                  >
                    <Copy size={18} aria-hidden="true" />
                  </button>
                </div>
                {seconds !== null && (
                  <p className="text-xs text-[#5e5d59] dark:text-[#b0aea5]">
                    {t('codexDeviceCodeExpiresIn', { time: formatCountdown(seconds) })}
                  </p>
                )}
                {copyState === 'copied' && <p role="status" className={noteStyle}>{t('codexDeviceCodeCopied')}</p>}
                {copyState === 'failed' && <p role="alert" className={alertStyle}>{t('codexDeviceCodeCopyFailed')}</p>}
              </div>
              <p className={noteStyle}>{t('codexLoginModalDescription')}</p>
            </>
          )}
          {!expired && (
            <details className="group border-t border-[#dedbd0] dark:border-[#3a3936]">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
                {t('codexDeviceAuthorizationGuideTitle')}
                <ChevronDown aria-hidden="true" className="shrink-0 group-open:rotate-180" size={16} />
              </summary>
              <ol className="grid list-decimal gap-4 pl-5 text-sm leading-5">
                <li>
                  {t('codexDeviceAuthorizationStepProfile')}
                  <img alt={t('codexDeviceAuthorizationProfileAlt')} src="/help/codex-device-auth/profile-settings-redacted.png" loading="lazy" className="mt-2 w-full rounded-md" />
                </li>
                <li>
                  {t('codexDeviceAuthorizationStepSecurity')}
                  <img alt={t('codexDeviceAuthorizationSecurityAlt')} src="/help/codex-device-auth/security-and-login.png" loading="lazy" className="mt-2 w-full rounded-md" />
                </li>
              </ol>
            </details>
          )}
        </ModalBody>
        <ModalFooter className="flex-wrap gap-2 px-5 pb-5 pt-2">
          {error && <p role="alert" className={alertStyle + ' max-h-20 w-full overflow-auto [overflow-wrap:anywhere]'}>{error}</p>}
          <Button ref={cancelButton} variant="light" className="min-h-11 rounded-lg px-3" isLoading={closing} onPress={onCancel}>
            {t('cancelCodexLogin')}
          </Button>
          {!expired && !closing && (
            <a className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-secondary px-4 text-sm font-medium text-secondary-foreground"
              href={device.url} target="_blank" rel="noopener noreferrer"
              onClick={event => {
                if (secondsLeft(device) === 0) {
                  event.preventDefault();
                  setSeconds(0);
                }
              }}>
              {t('openCodexLoginShort')}
              <ExternalLink size={16} aria-hidden="true" />
            </a>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

const formatCountdown = (seconds: number) => {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}:${String(remainingSeconds).padStart(2, '0')}`;
};

const formatCodexPlanType = (value?: string) => {
  const normalized = value?.replace(/[_-]+/g, ' ').trim();
  if (!normalized) {
    return null;
  }
  return normalized
    .split(/\s+/)
    .map(part => `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join(' ');
};
