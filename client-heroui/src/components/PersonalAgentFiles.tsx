import React from 'react';
import { Button, Checkbox, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react';
import { Icon } from '@iconify/react';
import { useTranslation } from 'react-i18next';
import { readPersonalAgentFiles, importPersonalAgentFile, readPersonalAgentFile, fillPersonalAgentFile, type PersonalAgentFile } from '../utils/personalAgent';
import { formatDate } from '../utils/formatters';

interface FileAction { (current: number): Promise<void> }
interface FileProps {
  clientId: string;
  initialFileId?: string;
  initialFile?: PersonalAgentFile;
  detailOnly?: boolean;
  onFileOpen?: (file: PersonalAgentFile) => void;
  onFileClose?: () => void;
  onUnavailable?: () => void;
  showError: (message: string) => void;
}

// Port of OpenMuse FilesScreen / FileDetail; personal account APIs replace its workspace API.
export const PersonalAgentFiles: React.FC<FileProps> = ({ clientId,initialFileId,initialFile,detailOnly,onFileOpen,onFileClose,onUnavailable,showError }) => {
  const { t,i18n } = useTranslation();
  const [files,setFiles] = React.useState<PersonalAgentFile[]>([]),[total,setTotal] = React.useState(0);
  const [busy,setBusy] = React.useState(false),[selected,setSelected] = React.useState<PersonalAgentFile>();
  const [values,setValues] = React.useState<Record<string,string | boolean>>({});
  const [url,setUrl] = React.useState('');
  const picker = React.useRef<HTMLInputElement>(null),version = React.useRef(0),listVersion = React.useRef(0);
  React.useEffect(() => () => { version.current++; },[]);
  React.useEffect(() => () => { if (url) URL.revokeObjectURL(url); },[url]);
  const resetPreview = React.useCallback(() => {
    version.current++;
    setSelected(undefined);
    setValues({});
    setUrl('');
  }, []);
  const unavailable = t('personalPendingUnavailable'), failed = t('personalAgentUpdateFailed');
  const fail = React.useCallback((error: unknown, initial = false) => {
    const status = (error as {status?:number})?.status;
    if (status === 401 || status === 403 || status === 404) {
      // Neither a pending library read nor an older preview may restore revoked data.
      listVersion.current++;
      resetPreview();
      setFiles([]);
      setTotal(0);
      if (onUnavailable) onUnavailable();
      else {
        showError(unavailable);
        if (detailOnly) onFileClose?.();
      }
      return;
    }
    showError(error instanceof Error ? error.message : failed);
    if (initial && detailOnly) onFileClose?.();
  }, [detailOnly, failed, onFileClose, onUnavailable, resetPreview, showError, unavailable]);

  React.useEffect(() => {
    if (detailOnly) return;
    let active = true;
    const current = listVersion.current;
    void readPersonalAgentFiles(clientId).then(result => {
      if (active && current === listVersion.current) { setFiles(result.files); setTotal(result.total); }
    }).catch(error => { if (active && current === listVersion.current) fail(error); });
    return () => { active = false; };
  }, [clientId, detailOnly, fail]);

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
    const current = ++version.current;
    setBusy(true);
    try { await action(current); } catch (error) { if (current === version.current) fail(error); }
    finally { setBusy(false); }
  };
  return <section className="space-y-5" data-testid="personal-files-view">
    <div className={detailOnly?'hidden':'contents'}>
    <div className="flex items-center gap-3">
      <Button color="secondary" size="sm" isLoading={busy} onPress={() => picker.current?.click()} startContent={<Icon icon="lucide:upload" />}>{t('personalFilesImport')}</Button>
      <input ref={picker} type="file" accept="application/pdf,.pdf" className="hidden" aria-label={t('personalFilesImport')} onChange={event => {
        const file = event.target.files?.[0];event.target.value='';
        if (file) void act(async current => {
          const saved = await importPersonalAgentFile(clientId,file);
          if (current !== version.current) return;
          setFiles(previous => [saved.file,...previous]);setTotal(previous => previous+1);await open(saved.file,current);
        });
      }} />
    </div>
    {!files.length && <p className="py-3 text-sm text-default-600">{t('personalFilesEmpty')}</p>}
    <div className="divide-y divide-divider">{files.map(file => <button key={file.id} type="button" disabled={busy} onClick={() => void act(current => open(file,current))}
      className="flex min-h-14 w-full items-center gap-3 py-3 text-left hover:bg-content2" data-testid="personal-file-card">
      <Icon icon="lucide:file-text" aria-hidden="true" className="size-6 shrink-0 text-secondary" />
      <div className="min-w-0 flex-1 space-y-1"><h3 className="text-sm font-medium [overflow-wrap:anywhere]">{file.name}</h3><p className="text-xs text-default-500">{t('personalFilesPages',{ count: file.pageCount })} · {Math.max(1,Math.round(file.byteSize/1024))} KB</p>
        <div className="flex flex-wrap justify-between gap-2 text-xs text-default-500"><span>{file.parentId ? t('personalFilesFilledCopy') : t('personalFilesImported')}</span><span>{formatDate(file.createdAt,i18n.language)}</span></div>
      </div>
    </button>)}</div>
    {files.length < total && <Button variant="light" isLoading={busy} onPress={() => void act(async current => {
      const found=await readPersonalAgentFiles(clientId,files.length);
      if (current !== version.current) return;
      setFiles(previous=>[...previous,...found.files]);setTotal(found.total);
    })}>{t('loadMore')}</Button>}
    </div>
    <Modal isOpen={Boolean(selected)} onClose={close} isDismissable={!busy} scrollBehavior="inside" size="4xl" classNames={{base:'max-h-[90dvh] bg-content1',closeButton:'flex size-11 items-center justify-center'}}>
      <ModalContent className="personal-agent-theme">{selected && <><ModalHeader className="max-h-[30dvh] overflow-y-auto pe-14 [overflow-wrap:anywhere]">{selected.name}</ModalHeader><ModalBody>
        {url && <iframe src={url} title={selected.name} className="h-[50dvh] w-full rounded-xl border border-default-200" />}
        <Button className="min-h-11" variant="flat" onPress={() => { const link=document.createElement('a');link.href=url;link.download=selected.name;link.click(); }} startContent={<Icon icon="lucide:download" />}>{t('personalFilesDownload')}</Button>
        {selected.fields.length > 0 && <section className="space-y-4 rounded-2xl bg-default-50 p-4"><h3 className="font-semibold">{t('personalFilesFill')}</h3><p className="text-sm text-default-600">{t('personalFilesCopyHint')}</p>
          {selected.fields.map(function (field) {
            if (field.type === 'text') return <Input variant="bordered" labelPlacement="outside" key={field.name} label={field.name} value={String(values[field.name] ?? '')} onValueChange={value => setValues(previous => ({ ...previous,[field.name]: value }))} />;
            if (field.type === 'checkbox') return <Checkbox key={field.name} isSelected={values[field.name] === true} onValueChange={value => setValues(previous => ({ ...previous,[field.name]: value }))}>{field.name}</Checkbox>;
            return <p key={field.name} className="text-sm text-default-500">{field.name} · {t('personalFilesUnsupported')}</p>;
          })}
          {selected.fields.some(field => field.type !== 'unsupported') && <Button color="secondary" isLoading={busy} onPress={() => void act(async current => {
            const saved=await fillPersonalAgentFile(clientId,selected.id,values);
            if (current !== version.current) return;
            setFiles(previous=>[saved.file,...previous]);setTotal(previous=>previous+1);await open(saved.file,current);
          })}>{t('personalFilesSaveCopy')}</Button>}
        </section>}
      </ModalBody><ModalFooter><Button variant="light" onPress={close}>{t('close')}</Button></ModalFooter></> }</ModalContent>
    </Modal>
  </section>;
};
