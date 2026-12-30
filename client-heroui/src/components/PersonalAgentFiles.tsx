import React from 'react';
import { Button, Checkbox, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react';
import { Icon } from '@iconify/react';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { readPersonalAgentFiles, importPersonalAgentFile, readPersonalAgentFile, fillPersonalAgentFile, type PersonalAgentFile } from '../utils/personalAgent';
import { formatDate } from '../utils/formatters';

type Library = { files: PersonalAgentFile[]; total?: number };
const lostFileAccess = (error: unknown) => {
  const status = (error as {status?: number})?.status;
  return status === 401 || status === 403 || status === 404;
};

type FileAction = (preview: number, list: number) => Promise<void>;
interface FileProps {
  clientId: string;
  initialFileId?: string;
  initialFile?: PersonalAgentFile;
  detailOnly?: boolean;
  onBack?: () => void;
  onFileOpen?: (file: PersonalAgentFile) => void;
  onFileClose?: () => void;
  onUnavailable?: () => void;
  showError: (message: string) => void;
}

// Port of OpenMuse FilesScreen / FileDetail; personal account APIs replace its workspace API.
export const PersonalAgentFiles: React.FC<FileProps> = ({ clientId,initialFileId,initialFile,detailOnly,onBack,onFileOpen,onFileClose,onUnavailable,showError }) => {
  const { t,i18n } = useTranslation();
  const [library, setLibrary] = React.useState<Library>({ files: [] });
  const [listState, setListState] = React.useState<'loading' | 'ready' | 'failed' | 'unavailable'>('loading');
  const { files, total = files.length } = library;
  const [working, setWorking] = React.useState(false);
  const [selected, setSelected] = React.useState<PersonalAgentFile>();
  const [saveError, setSaveError] = React.useState<string>();
  // The first page can load while the user imports a PDF.
  const busy = working || (listState === 'loading' && library.total !== undefined);
  const [values,setValues] = React.useState<Record<string,string | boolean>>({});
  const [url,setUrl] = React.useState('');
  const picker = React.useRef<HTMLInputElement>(null),version = React.useRef(0),listVersion = React.useRef(0);
  const retryPreview = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    const button = retryPreview.current;
    if (!busy && button && (document.activeElement === document.body || document.activeElement === button.closest('[role="dialog"]'))) {
      button.focus();
    }
  }, [busy, selected, url]);
  React.useEffect(() => () => { version.current++; },[]);
  React.useEffect(() => () => { if (url) URL.revokeObjectURL(url); },[url]);
  const resetPreview = React.useCallback(() => {
    version.current++;
    setSelected(undefined);
    setSaveError(undefined);
    setValues({});
    setUrl('');
  }, []);
  const unavailable = t('personalPendingUnavailable'), failed = t('personalAgentUpdateFailed');
  const fail = React.useCallback((error: unknown, initial = false) => {
    if (lostFileAccess(error)) {
      // Neither a pending library read nor an older preview may restore revoked data.
      listVersion.current++;
      resetPreview();
      setLibrary({ files: [] });
      setListState('unavailable');
      if (onUnavailable) onUnavailable();
      else if (detailOnly) {
        showError(unavailable);
        onFileClose?.();
      }
      return;
    }
    showError(error instanceof Error ? error.message : failed);
    if (initial && detailOnly) onFileClose?.();
  }, [detailOnly, failed, onFileClose, onUnavailable, resetPreview, showError, unavailable]);

  const loadList = React.useCallback(async (previous?: Library) => {
    const current = listVersion.current + 1;
    listVersion.current = current;
    setListState('loading');
    try {
      const offset = previous?.total === undefined ? 0 : previous.files.length;
      const page = await readPersonalAgentFiles(clientId, offset);
      if (current !== listVersion.current) return;
      if (previous?.total === undefined) {
        setLibrary(local => {
          // Imports and filled copies may already be in this response, or have arrived after it.
          const ids = new Set(page.files.map(file => file.id));
          const added = local.total === undefined ? local.files.filter(file => !ids.has(file.id)) : [];
          return { files: [...added, ...page.files], total: page.total + added.length };
        });
      } else {
        // Another device can prepend files and shift the offset. Only reread the new prefix.
        const known = new Set(previous.files.map(file => file.id));
        const overlap = page.files.filter(file => known.has(file.id)).length;
        const prefix: PersonalAgentFile[] = [];
        let available = page.total;
        while (prefix.length < Math.max(overlap, available - previous.total)) {
          const head = await readPersonalAgentFiles(clientId, prefix.length);
          if (current !== listVersion.current) return;
          available = head.total;
          if (!head.files.length) break;
          prefix.push(...head.files);
        }
        const combined = new Map([...prefix, ...previous.files, ...page.files].map(file => [file.id, file]));
        setLibrary({ files: [...combined.values()], total: available });
      }
      setListState('ready');
    } catch (error) {
      if (current !== listVersion.current) return;
      if (lostFileAccess(error)) fail(error);
      else setListState('failed');
    }
  }, [clientId, fail]);

  React.useEffect(() => {
    if (detailOnly) return;
    void loadList();
    return () => { listVersion.current++; };
  }, [detailOnly, loadList]);

  const readNextPage = () => void loadList(library);

  const open = React.useCallback(async (file: PersonalAgentFile, current: number) => {
    const blob = await readPersonalAgentFile(clientId, file.id);
    if (current !== version.current) return;
    setSelected(file);
    setUrl(URL.createObjectURL(blob));
    setValues(Object.fromEntries(file.fields.filter(field => field.type !== 'unsupported')
      .map(field => [field.name,field.type === 'checkbox' ? field.value === 'true' || field.value === 'Yes' : field.value])));
    onFileOpen?.(file);
  }, [clientId, onFileOpen]);

  React.useEffect(() => {
    // Keep the metadata and PDF reads bound to the same selection.
    resetPreview();
    const current = version.current;
    if (!initialFile && !initialFileId) return;
    const load = initialFile ? open(initialFile, current) : readPersonalAgentFiles(clientId, 0, initialFileId).then(result => {
      if (current !== version.current) return;
      const file = result.files.find(item => item.id === initialFileId);
      if (!file) return fail({status:404}, true);
      return open(file, current);
    });
    void load.catch(error => { if (current === version.current) fail(error, true); });
  }, [clientId, initialFileId, initialFile, open, resetPreview, fail]);

  const close = () => {
    resetPreview();
    onFileClose?.();
  };
  const act = async (action: FileAction) => {
    if (busy) return;
    const preview = ++version.current;
    const list = listVersion.current;
    setWorking(true);
    try {
      await action(preview, list);
    } catch (error) {
      if (preview === version.current || (!detailOnly && list === listVersion.current)) fail(error);
    } finally {
      setWorking(false);
    }
  };
  const openSaved = async (file: PersonalAgentFile, preview: number) => {
    try {
      await open(file, preview);
    } catch (error) {
      if (lostFileAccess(error)) throw error;
      if (preview !== version.current) return;
      // The write already succeeded. Retry the PDF read, never the original form.
      setSelected(file);
      setValues({});
      setUrl('');
    }
  };
  const saveAndOpen = (write: () => Promise<{ file: PersonalAgentFile }>) => void act(async (preview, list) => {
    setSaveError(undefined);
    let file: PersonalAgentFile;
    try {
      ({ file } = await write());
    } catch (error) {
      if (!selected || lostFileAccess(error)) throw error;
      if (preview === version.current) {
        const status = (error as {status?: number})?.status;
        setSaveError(error instanceof Error && status && status < 500 ? error.message : t('personalFilesSaveCopyFailed'));
      }
      return;
    }
    // Closing the preview leaves the library open to receive the saved copy.
    if (!detailOnly && list === listVersion.current) setLibrary(previous => {
      if (previous.files.some(item => item.id === file.id)) return previous;
      return {
        files: [file, ...previous.files],
        total: previous.total === undefined ? undefined : previous.total + 1,
      };
    });
    if (preview === version.current) await openSaved(file, preview);
  });
  const importFile = (file: File) => saveAndOpen(() => importPersonalAgentFile(clientId, file));
  const saveCopy = () => {
    if (selected) saveAndOpen(() => fillPersonalAgentFile(clientId, selected.id, values));
  };

  return <section className="space-y-2" data-testid="personal-files-view">
    {!detailOnly && <>
      <div className="flex min-h-11 items-center gap-2">
        {onBack && <Button isIconOnly variant="light" className="-ml-2 size-11 shrink-0" aria-label={t('personalAgentBackToApps')} onPress={onBack}>
          <ArrowLeft size={20} aria-hidden="true"/>
        </Button>}
        <h2 className="min-w-0 flex-1 text-[23px] font-semibold leading-tight [overflow-wrap:anywhere]">{t('personalAgentFiles')}</h2>
        <Button color="secondary" size="sm" className="min-h-11 shrink-0 rounded-lg px-2.5"
          isDisabled={busy || listState==='unavailable'} onPress={() => picker.current?.click()}>{t('personalFilesImport')}</Button>
        <input ref={picker} type="file" accept="application/pdf,.pdf" className="hidden" aria-label={t('personalFilesImport')}
          disabled={busy || listState==='unavailable'} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value='';
            if (file) importFile(file);
          }}/>
      </div>
      {listState==='unavailable' ? <p role="alert" className="py-2 text-sm text-danger">{t('personalFilesUnavailable')}</p> : <>
        {files.length>0 && <div className="divide-y divide-divider">{files.map(file =>
          <button key={file.id} type="button" disabled={busy} onClick={() => void act(current => open(file,current))}
            className="flex min-h-14 w-full items-center gap-3 py-3 text-left hover:bg-content2 focus-visible:outline-2 focus-visible:outline-secondary" data-testid="personal-file-card">
            <Icon icon="lucide:file-text" aria-hidden="true" className="size-6 shrink-0 text-secondary" />
            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="text-sm font-medium [overflow-wrap:anywhere]">{file.name}</h3>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-default-500">
                <span>{file.parentId ? t('personalFilesFilledCopy') : t('personalFilesImported')}</span>
                <span>{t('personalFilesPages',{ count: file.pageCount })} · {Math.max(1,Math.round(file.byteSize/1024))} KB</span>
                <time className="ms-auto" dateTime={file.createdAt}>{formatDate(file.createdAt,i18n.language)}</time>
              </div>
            </div>
          </button>)}</div>}
        {listState==='loading' && <p role="status" className="py-2 text-sm text-default-600">{t('personalAgentLoading')}</p>}
        {listState==='failed' && <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="alert" className="text-danger">{t('personalFilesLoadFailed')}</p>
          <Button size="sm" variant="light" className="min-h-11 rounded-lg" isDisabled={busy} onPress={readNextPage}>{t('retry')}</Button>
        </div>}
        {listState==='ready' && !files.length && <p role="status" className="py-2 text-sm text-default-600">{t('personalFilesEmpty')}</p>}
        {listState==='ready' && files.length < total && <Button variant="light" className="min-h-11 rounded-lg" isDisabled={busy} onPress={readNextPage}>{t('loadMore')}</Button>}
      </>}
    </>}
    <Modal isOpen={Boolean(selected)} onClose={close} isDismissable={!busy} scrollBehavior="inside" size="4xl" classNames={{base:'max-h-[90dvh] bg-content1',closeButton:'flex size-11 items-center justify-center'}}>
      <ModalContent className="personal-agent-theme">{selected && <><ModalHeader className="max-h-[30dvh] overflow-y-auto pe-14 [overflow-wrap:anywhere]">{selected.name}</ModalHeader><ModalBody>
        {!url ? <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="alert" className="text-danger">{t('personalFilesSavedPreviewFailed')}</p>
          <Button ref={retryPreview} variant="light" className="min-h-11 rounded-lg" isLoading={busy}
            onPress={() => void act(preview => openSaved(selected,preview))}>{t('retry')}</Button>
        </div> : <>
          <iframe src={url} title={selected.name} className="h-[50dvh] w-full rounded-xl border border-default-200" />
          <Button className="min-h-11" variant="flat" onPress={() => { const link=document.createElement('a');link.href=url;link.download=selected.name;link.click(); }} startContent={<Icon icon="lucide:download" />}>{t('personalFilesDownload')}</Button>
        </>}
        {url && selected.fields.length > 0 && <section className="grid min-w-0 gap-4 pt-3 [overflow-wrap:anywhere]" onChange={()=>setSaveError(undefined)}>
          <div className="space-y-1">
            <h3 className="font-semibold">{t('personalFilesFill')}</h3>
            <p className="text-sm text-default-600">{t('personalFilesCopyHint')}</p>
          </div>
          {selected.fields.map(function (field) {
            if (field.type === 'text') return <Input isReadOnly={working} variant="bordered" labelPlacement="outside" key={field.name} label={field.name} value={String(values[field.name] ?? '')} onValueChange={value => setValues(previous => ({ ...previous,[field.name]: value }))} />;
            if (field.type === 'checkbox') return <Checkbox isDisabled={working} key={field.name} isSelected={values[field.name] === true} onValueChange={value => setValues(previous => ({ ...previous,[field.name]: value }))}>{field.name}</Checkbox>;
            return <p key={field.name} className="text-sm text-default-500">{field.name} · {t('personalFilesUnsupported')}</p>;
          })}
          {saveError && <p role="alert" className="text-sm text-danger">{saveError}</p>}
          {selected.fields.some(field => field.type !== 'unsupported') && <Button color="secondary" className="min-h-11 justify-self-start rounded-lg"
            isLoading={busy} onPress={saveCopy}>{t('personalFilesSaveCopy')}</Button>}
        </section>}
      </ModalBody><ModalFooter><Button className="min-h-11 rounded-lg" variant="light" onPress={close}>{t('close')}</Button></ModalFooter></> }</ModalContent>
    </Modal>
  </section>;
};
