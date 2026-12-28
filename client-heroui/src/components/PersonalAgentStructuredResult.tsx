/*
MIT License

Copyright (c) 2026 OpenMuse contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Ported from OpenMuse agent-ui.tsx ArtifactCard / FinanceArtifact (73a7149).
*/
import React from 'react';
import { Button, Input } from '@heroui/react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { createPersonalAgentGoal, type PersonalAgentResult } from '../utils/personalAgent';

const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : undefined;
const display = (value: unknown) => typeof value==='string'?value:typeof value==='number'?value.toLocaleString():typeof value==='boolean'?value?'Yes':'No':value==null?'—':JSON.stringify(value,null,2) || '';

export const PersonalAgentStructuredResult: React.FC<{ clientId: string; result: PersonalAgentResult }> = ({ clientId,result }) => {
  const { t,i18n } = useTranslation();
  const [expanded,setExpanded] = React.useState(false),[details,setDetails] = React.useState(false);
  const [goalTitle,setGoalTitle] = React.useState(''),[saved,setSaved] = React.useState(false),[busy,setBusy] = React.useState(false),[error,setError] = React.useState('');
  const summary = React.useId();
  const data = result.data || {};
  if (result.kind !== 'finance') {
    const fields = Object.entries(data);
    const expandable = fields.length > 4 || fields.some(([,value]) => Array.isArray(value) && value.length > 5);
    return <section className="min-w-0 space-y-3 [overflow-wrap:anywhere]" data-testid="personal-comparison-result">
      {fields.slice(0,expanded ? undefined : 4).map(([key,value]) => <div key={key} className="space-y-1">
        <h4 className="text-xs font-semibold text-default-500">{key.replace(/_/g,' ')}</h4>
        {Array.isArray(value) ? <>
          {value.slice(0,expanded ? 100 : 5).map((item,index) => <p key={index} className="border-b border-default-200 py-2 text-sm">
            {record(item) ? Object.entries(record(item)!).map(([name,val]) => `${name}: ${display(val)}`).join(' · ') : display(item)}
          </p>)}
          {expanded && value.length > 100 && <p className="text-xs text-default-600">{t('personalResultLimited',{count:value.length})}</p>}
        </> : record(value) ? <div className="space-y-2">
          {Object.entries(record(value)!).map(([name,val]) => <div key={name} className="flex justify-between gap-3 text-sm">
            <span className="min-w-0 text-default-500">{name}</span><span className="min-w-0 whitespace-pre-wrap">{display(val)}</span>
          </div>)}
        </div> : <p className={`whitespace-pre-wrap ${typeof value==='number'?'text-2xl':'text-sm'}`}>{display(value)}</p>}
      </div>)}
      {expandable && <Button size="sm" className="min-h-11 rounded-lg" variant="light" aria-expanded={expanded}
        onPress={() => setExpanded(value=>!value)}>{t(expanded ? 'personalResultSummary' : 'personalResultExplore')}</Button>}
    </section>;
  }
  const categories = Array.isArray(data.categories) ? data.categories : [],transactions = Array.isArray(data.transactions) ? data.transactions : [],period = record(data.period);
  const amount = (value: unknown) => Number(value ?? 0).toLocaleString(i18n.language,{ minimumFractionDigits: 2,maximumFractionDigits: 2 });
  const dates = period?.from === period?.to ? String(period?.from ?? '') : [period?.from, period?.to].join(' – ');
  return <section className="min-w-0 text-sm [overflow-wrap:anywhere]" data-testid="personal-finance-result">
    <button type="button" aria-expanded={details} aria-label={t('personalResultKind_finance')} aria-describedby={summary}
      className="block min-h-11 w-full rounded-md pb-1 text-start focus-visible:outline-2 focus-visible:outline-secondary"
      onClick={() => setDetails(value => !value)}>
      <span className="flex items-center justify-between gap-2 font-semibold">
        {t('personalResultKind_finance')}
        <ChevronDown size={17} aria-hidden className={details ? 'rotate-180' : ''} />
      </span>
      <span id={summary} className="block tabular-nums">
        <span className="mt-1 block text-xs text-default-600">{dates}</span>
        <span className="my-2 block space-y-1">
          {(['income','spending','saved'] as const).map(key =>
            <span key={key} className={`flex flex-wrap items-baseline gap-x-3 ${key === 'saved' ? 'border-t border-default-300 pt-1 font-semibold' : ''}`}>
              <span>{t(`personalFinance_${key}`)}</span>
              <span className="ms-auto text-end">{amount(data[key])}</span>
            </span>)}
        </span>
        <span className="flex flex-wrap justify-between gap-x-3 text-xs text-default-600">
          <span>{t('personalFinanceSource')} · {t('personalFinanceCount', {count:transactions.length})}</span>
          <span>{t('personalFinanceCurrency')}</span>
        </span>
      </span>
    </button>
    {details && <div className="space-y-3 pt-3">
      {categories.length > 0 && <h4 className="font-semibold">{t('personalFinanceCategories')}</h4>}
      {categories.map(category => {
        const row = record(category);
        if (!row) return null;
        return <div key={String(row.name)} className="space-y-1">
          <div className="flex flex-wrap gap-x-3"><span>{String(row.name)}</span><span className="ms-auto text-end tabular-nums">{amount(row.amount)}</span></div>
          <div aria-hidden className="h-1 rounded bg-content3"><div className="h-1 rounded bg-secondary" style={{width:`${Math.min(100,Number(row.amount)/(Number(data.spending)||1)*100)}%`}} /></div>
        </div>;
      })}
      <Button size="sm" className="min-h-11 rounded-lg" variant="light" aria-expanded={expanded} onPress={() => setExpanded(value => !value)}>
        {t(expanded ? 'personalFinanceHide' : 'personalFinanceTransactions')}
      </Button>
      {expanded && <div>
        <p className="text-xs text-default-600">{t('personalFinanceConvention')}</p>
        {transactions.slice(0,100).map(transaction => {
          const row = record(transaction);
          return row ? <div key={String(row.id)} className="flex flex-wrap gap-x-3 border-b border-default-200 py-2">
            <div className="min-w-0"><p>{String(row.description)}</p><p className="text-xs text-default-600">{String(row.date)} · {String(row.category)}</p></div>
            <span className="ms-auto text-end tabular-nums">{amount(row.amount)}</span>
          </div> : null;
        })}
        {transactions.length > 100 && <p className="mt-2 text-xs text-default-600">{t('personalFinanceFirst100')}</p>}
      </div>}
      {saved ? <p role="status" className="text-sm">{t('personalFinanceGoalSaved')}</p> : <div className="space-y-2"><Input variant="bordered" labelPlacement="outside" label={t('personalFinanceGoal')} value={goalTitle} onValueChange={setGoalTitle} maxLength={100} /><Button size="sm" className="min-h-11 rounded-lg" color="secondary" isLoading={busy} isDisabled={!goalTitle.trim()} onPress={() => {
        setBusy(true);setError('');void createPersonalAgentGoal(clientId,{ title: goalTitle.trim(),category:'Finances',prompt: `Inspired by ${result.title}: ${result.summary}`,schedule:'manual',time:'09:00',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,milestones:[{id:crypto.randomUUID(),title:t('personalFinanceTarget'),done:false},{id:crypto.randomUUID(),title:t('personalFinanceReview'),done:false}] })
          .then(()=>setSaved(true)).catch(failure=>setError(failure.message)).finally(()=>setBusy(false));
      }}>{t('personalFinanceCreateGoal')}</Button></div>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>}
  </section>;
};
