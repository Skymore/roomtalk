import React from 'react';
import {ChevronDown} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import type {ComputerCommand} from '../../utils/personalComputer';

// Bound both lines and characters so a single long line cannot fill the history.
function preview(text:string){
  const lines=text.slice(0,160).replace(/\r?\n$/,'').split(/\r\n?|\n/,4);
  if(text.length<=160 && lines.length<=3)return text;
  return Array.from(lines.slice(0,2).join('\n')).slice(0,80).join('').trimEnd()+'…';
}

export function CommandReceipt({run}:{run:ComputerCommand}){
  const {t,i18n}=useTranslation();
  const id=React.useId();
  const [choice,setChoice]=React.useState<boolean>();
  const stdout=preview(run.stdout),stderr=preview(run.stderr);
  const hasOutput=Boolean(run.stdout || run.stderr);
  const expanded=choice ?? (stdout===run.stdout && stderr===run.stderr);
  const label=t(expanded?'personalComputerHideOutput':'personalComputerShowOutput');
  const failed=run.status!=='succeeded' && run.status!=='running';
  const output=(out:string,err:string)=><>
    {out && <pre className="whitespace-pre-wrap text-xs">{out}</pre>}
    {err && <pre className="whitespace-pre-wrap border-s-2 border-danger ps-2 text-xs text-danger" role="group" aria-label={t('personalComputerStderr')}>{err}</pre>}
  </>;
  return <article data-testid="personal-computer-command" className="min-w-0 border-t border-divider pt-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-xs text-default-600">
      <span className={failed?'font-medium text-danger':undefined}>
        {t(`personalComputerCommand_${run.status}`)}
        {run.exitCode!==undefined && <> · {t('personalTaskExitCode')} {run.exitCode}</>}
      </span>
      <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString(i18n?.language,{dateStyle:'short',timeStyle:'medium'})}</time>
    </div>
    <div className="flex items-start gap-1">
      <div className="min-w-0 flex-1 py-1.5">
        <pre id={id+'-command'} className="whitespace-pre-wrap font-mono text-sm">$ {run.command}</pre>
        <p className="font-mono text-xs text-default-600">{run.cwd}</p>
      </div>
      {hasOutput && <button type="button" aria-label={label} title={label} aria-describedby={id+'-command'}
        aria-expanded={expanded} aria-controls={id+'-output'} onClick={()=>setChoice(!expanded)}
        className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-default-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary">
        <ChevronDown size={18} aria-hidden="true" className={expanded?'rotate-180':undefined}/>
      </button>}
    </div>
    {hasOutput ? <>
      {!expanded && choice===undefined && output(stdout,stderr)}
      <div id={id+'-output'} hidden={!expanded}>{expanded && output(run.stdout,run.stderr)}</div>
    </> : run.status!=='running' && <p className="text-xs text-default-600">{t('personalComputerNoOutput')}</p>}
    {run.truncated && <p className="mt-1 text-xs text-default-600">{t('personalComputerTruncated')}</p>}
  </article>;
}
