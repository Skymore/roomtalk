import React from 'react';
import {Button} from '@heroui/react';
import {ChevronDown,ChevronRight,FileText,RefreshCw} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import type {PersonalAgentFile} from '../../utils/personalAgent';
import {formatByteSize} from '../../utils/formatByteSize';

interface DocumentProps {
  files:PersonalAgentFile[];
  total:number;
  loading:boolean;
  loadingMore:boolean;
  error?:string;
  retry?:()=>void;
  onRefresh:()=>void;
  onMore:()=>void;
  onOpen:(file?:PersonalAgentFile)=>void;
  copy?:{
    path:string;
    busy:boolean;
    error?:{fileId:string;message:string};
    onCancel:()=>void;
    onConfirm:(file:PersonalAgentFile)=>void;
  };
}

export function computerDocumentPath(folder:string,file:PersonalAgentFile){
  return folder+'/'+file.name.replace(/[\\/]/g,'_');
}

function focusOnMount(node:HTMLElement|null){
  node?.focus();
}

export function ComputerDocuments({files,total,loading,loadingMore,error,retry,onRefresh,onMore,onOpen,copy}:DocumentProps){
  const {t,i18n}=useTranslation();
  const id=React.useId();
  const [selected,setSelected]=React.useState<{folder:string;fileId:string}>();
  const selectedId=copy && selected?.folder===copy.path ? selected.fileId : undefined;
  React.useLayoutEffect(()=>{
    if(selected && !files.some(file=>file.id===selectedId))setSelected(undefined);
  },[selected,selectedId,files]);

  const names=new Map<string,number>();
  for(const file of files)names.set(file.name,(names.get(file.name) || 0)+1);
  const language=i18n?.language;
  const date=new Intl.DateTimeFormat(language,{dateStyle:'short',timeStyle:'medium'});
  const busy=copy?.busy;
  return <section className="min-w-0 [overflow-wrap:anywhere]">
    <div className={copy || error?'sticky -top-3 z-10 flex flex-wrap items-center gap-1 border-b border-divider bg-content1':'flex flex-wrap items-center gap-1'}>
      <h3 className="mr-auto font-semibold focus-visible:outline-secondary" ref={copy?focusOnMount:undefined} tabIndex={copy?-1:undefined}>
        {t(copy?'personalComputerChoosePdf':'personalComputerDocuments')}
      </h3>
      {copy ? <Button size="sm" variant="light" className="min-h-11 px-2" isDisabled={busy} onPress={copy.onCancel}>{t('cancel')}</Button> :
        <Button size="sm" variant="light" color="secondary" className="min-h-11 gap-1 px-2" onPress={()=>onOpen()}
          endContent={<ChevronRight size={16} aria-hidden="true"/>}>{t('personalComputerAllFiles')}</Button>}
      {!retry && <Button isIconOnly variant="light" className="size-11" aria-label={t('refresh')} isDisabled={busy || loadingMore} onPress={onRefresh}>
        <RefreshCw size={16} aria-hidden="true"/>
      </Button>}
      {error && <div className="flex w-full flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-danger">{error}</p>
        {retry && <Button size="sm" variant="light" className="min-h-11" isDisabled={busy || loadingMore} onPress={retry}>{t('retry')}</Button>}
      </div>}
    </div>
    {!error && !files.length && <p role="status" className="text-sm text-default-600">{t(loading?'personalAgentLoading':'personalFilesEmpty')}</p>}
    {files.map((file,index)=>{
      const details=Boolean(copy) || (names.get(file.name) ?? 0)>1;
      const infoId=id+'-info-'+index;
      const expanded=selectedId===file.id;
      return <div key={file.id}>
        <button type="button" aria-label={file.name} aria-describedby={details?infoId:undefined} disabled={busy}
          aria-expanded={copy?expanded:undefined} aria-controls={expanded?id+'-confirm':undefined}
          className="flex min-h-11 w-full scroll-mt-16 items-center gap-2 rounded-lg px-1 py-2 text-left text-sm hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary aria-expanded:text-secondary"
          onClick={()=>copy ? setSelected(expanded?undefined:{folder:copy.path,fileId:file.id}) : onOpen(file)}>
          <FileText size={16} aria-hidden="true" className="shrink-0"/>
          <span className="min-w-0 flex-1">
            <span className="block">{file.name}</span>
            {details && <span id={infoId} className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-default-600">
              {file.createdAt && <time dateTime={file.createdAt}>{date.format(new Date(file.createdAt))}</time>}
              <span>{t('personalFilesPages',{count:file.pageCount})}</span>
              <span>{formatByteSize(file.byteSize,language)}</span>
            </span>}
          </span>
          {copy && <ChevronDown size={16} aria-hidden="true" className={expanded?'shrink-0 rotate-180':'shrink-0'}/>}
        </button>
        {copy && expanded && <div id={id+'-confirm'} role="group" aria-label={file.name} aria-describedby={id+'-destination'}
          ref={focusOnMount} tabIndex={-1} className="scroll-mt-16 space-y-2 border-b border-divider pb-3 pl-7 text-sm focus-visible:outline-secondary">
          <div id={id+'-destination'}>
            <p className="font-mono">{computerDocumentPath(copy.path,file)}</p>
            <p className="mt-1 text-xs text-default-600">{t('personalComputerReplaceHint')}</p>
          </div>
          {copy.error?.fileId===file.id && <p role="alert" className="text-danger">{copy.error.message}</p>}
          <Button color="secondary" className="min-h-11" aria-describedby={id+'-destination'}
            isLoading={busy} isDisabled={busy} onPress={()=>copy.onConfirm(file)}>{t('copy')}</Button>
        </div>}
      </div>;
    })}
    {!error && !loading && files.length<total && <Button variant="light" className="min-h-11 w-full"
      isLoading={loadingMore} isDisabled={busy || loadingMore} onPress={onMore}>{t('loadMore')}</Button>}
  </section>;
}
