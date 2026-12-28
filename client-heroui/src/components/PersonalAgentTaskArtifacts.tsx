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

Ported from OpenMuse TaskThreadCard / FileThreadCard in thread-artifacts.tsx (73a7149).
*/
import React from 'react';
import type {PersonalAgentTaskDetail,PersonalBrowserFrame} from '../utils/personalAgent';
import {PersonalAgentTaskFiles} from './PersonalAgentTaskFiles';
import {PersonalAgentBrowserSessionCard} from './PersonalAgentComputer';
import {PersonalAgentBrowserControl} from './PersonalAgentBrowser';
import {PersonalAgentResults} from './PersonalAgentResults';
export function PersonalAgentTaskArtifacts({clientId,detail,turnId,newestFileOnly=false,showResults=true}:{
  clientId:string;detail:PersonalAgentTaskDetail;turnId?:string;newestFileOnly?:boolean;showResults?:boolean;
}){
  const [browser,setBrowser]=React.useState<PersonalBrowserFrame['session']>();
  return <div className="space-y-3">
    {detail.browsers?.map(session=><PersonalAgentBrowserSessionCard key={session.id} clientId={clientId} session={session} onOpen={()=>setBrowser(session)}/>)}
    <PersonalAgentTaskFiles key={JSON.stringify([clientId,detail.room.id])} clientId={clientId} detail={detail} newestFileOnly={newestFileOnly}/>
    {showResults && <PersonalAgentResults clientId={clientId} roomId={detail.room.id} turns={detail.turns} turnId={turnId} canInteract/>}
    {browser && <PersonalAgentBrowserControl clientId={clientId} roomId={browser.roomId} isOpen onClose={()=>setBrowser(undefined)}/>}
  </div>;
}
