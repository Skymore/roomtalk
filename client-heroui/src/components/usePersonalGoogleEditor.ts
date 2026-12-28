import {useCallback,useLayoutEffect,useRef,useState} from 'react';
import {personalGoogleRequest,type PersonalGoogleSource,type PersonalGoogleStatus} from '../utils/personalAgent';
import {subscribePersonalAgentUpdates} from '../utils/personalAgentUpdates';

// The editor owns the original identity. A status check can verify it, never replace it.
export function usePersonalGoogleEditor(clientId:string,source:PersonalGoogleSource | undefined) {
  const id=source?.connectionId,account=source?.account;
  const version=useRef(0);
  const dialog=useRef<HTMLElement>(null);
  const [checking,setChecking]=useState(false);
  const [notice,setNotice]=useState('');
  useLayoutEffect(()=>{
    if(!notice || !dialog.current)return;
    // The new warning takes space from the scrollable editor on narrow screens.
    const field=document.activeElement;
    if(field===document.body)dialog.current.focus({preventScroll:true});
    else if(dialog.current.contains(field) && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)){
      field.scrollIntoView?.({block:'nearest'});
    }
  },[notice]);
  const invalidate=useCallback(()=>{
    version.current+=1;
    setChecking(false);
    setNotice('personalGoogleConnectionChanged');
  },[]);
  const refresh=useCallback(async()=>{
    const owner=localStorage.getItem('clientId');
    if(!id || document.hidden || (owner && owner!==clientId))return;
    const current=++version.current;
    setChecking(true);
    try {
      const google=await personalGoogleRequest<PersonalGoogleStatus>(clientId,'/google');
      if(version.current!==current)return;
      setNotice(google.connected && google.connectionId===id && google.account===account ? '' : 'personalGoogleConnectionChanged');
    } catch {
      if(version.current===current)setNotice('personalGoogleCheckConnection');
    } finally {
      if(version.current===current)setChecking(false);
    }
  },[clientId,id,account]);
  useLayoutEffect(()=>{
    setNotice('');
    setChecking(!!id);
    if(!id)return;
    void refresh();
    const unsubscribe=subscribePersonalAgentUpdates(clientId,refresh);
    window.addEventListener('online',refresh);
    return ()=>{
      version.current+=1;
      unsubscribe();
      window.removeEventListener('online',refresh);
    };
  },[id,clientId,refresh]);
  return {dialog,ready:!!id && !!account && !notice && !checking,checking,notice,refresh,invalidate};
}
