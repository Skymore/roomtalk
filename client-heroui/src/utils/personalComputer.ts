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

Ported from CopilotKit/OpenMuse 73a714963b57e5cd1747fd3fbc6833e09a36b81a.
*/
export interface ComputerCommand {
  id: string;
  command: string;
  /** Full input binding for keyed desktop actions; command is only a short display label. */
  actionHash?: string;
  cwd: string;
  status: "running" | "succeeded" | "failed" | "timed_out" | "interrupted";
  exitCode?: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  startedAt: string;
  completedAt?: string;
}
export interface ComputerSnapshot {
  enabled: boolean;
  provider: "docker" | "e2b-desktop";
  status: "unconfigured" | "stopped" | "running" | "error";
  workspacePath: "/workspace";
  /** Docker runs with networking off; the E2B desktop needs internet for its GUI browser. */
  network: "disabled" | "enabled";
  message?: string;
  commands: ComputerCommand[];
  hasEarlierCommands?: boolean;
  commandRunning?: boolean;
}
export interface ComputerDirectory {
  path: string;
  entries: { name: string; path: string; type: "file" | "directory" | "symlink"; size: number }[];
}

import { requestPersonalAgent } from './personalAgent';
export const readComputer = <T=ComputerSnapshot>(clientId:string,operation='status',input:Record<string,unknown>={}) =>
  requestPersonalAgent<T>(clientId,`/computer?${new URLSearchParams({operation,...Object.fromEntries(Object.entries(input).map(([key,value])=>[key,String(value)]))})}`);
export const changeComputer = <T=ComputerSnapshot>(clientId:string,operation:string,input:Record<string,unknown>={}) =>
  requestPersonalAgent<T>(clientId,'/computer','POST',{operation,...input});
