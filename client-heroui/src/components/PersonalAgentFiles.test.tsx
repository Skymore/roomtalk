// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PersonalAgentFiles } from './PersonalAgentFiles';

const api = vi.hoisted(() => ({ readPersonalAgentFiles: vi.fn(), readPersonalAgentFile: vi.fn(), fillPersonalAgentFile: vi.fn() }));
vi.mock('../utils/personalAgent', () => api);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('@iconify/react', () => ({ Icon: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:preview');
    static revokeObjectURL = vi.fn();
  });
  api.readPersonalAgentFiles.mockImplementation(async (_clientId: string, _offset: number, id: string) => ({
    files: id ? [{ id, name: id + '.pdf', fields: [] }] : [], total: id ? 1 : 0,
  }));
  api.readPersonalAgentFile.mockResolvedValue(new Blob());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const pdf = {
  id: 'form', name: 'Private form.pdf', createdAt: '2026-12-28T10:00:00Z', pageCount: 1, byteSize: 1024,
  fields: [{ name: 'City', type: 'text', value: 'My draft' }],
};
const taskFile = () => ({
  clientId: 'owner', initialFileId: 'form', detailOnly: true,
  onFileClose: vi.fn(), onUnavailable: vi.fn(), showError: vi.fn(),
});

it('opens imported metadata without reloading the library and makes the filled copy available to Mail',async()=>{
  const initialFile = {...pdf,source:'Gmail',name:'Receipt: '+'记录'.repeat(50)+'.pdf',
    fields:[{name:'City',type:'text' as const,value:'London'}]};
  const copy = {...initialFile,id:'copy',name:'Copy.pdf',fields:[]};
  const props = {clientId:'owner',initialFile,detailOnly:true,onFileOpen:vi.fn(),showError:vi.fn()};
  api.fillPersonalAgentFile.mockResolvedValueOnce({file:copy});
  const view=render(<PersonalAgentFiles {...props}/>);
  await screen.findByTitle(initialFile.name);
  expect(screen.getByRole('button',{name:'personalFilesDownload'})).toBeTruthy();
  fireEvent.change(screen.getByDisplayValue('London'),{target:{value:'Tokyo'}});
  view.rerender(<PersonalAgentFiles {...props}/>);
  fireEvent.click(screen.getByText('personalFilesSaveCopy'));
  await screen.findByTitle(copy.name);
  expect(api.fillPersonalAgentFile).toHaveBeenCalledWith('owner','form',{City:'Tokyo'});
  expect(props.onFileOpen.mock.calls).toEqual([[initialFile],[copy]]);
  expect(api.readPersonalAgentFile.mock.calls).toEqual([['owner','form'],['owner','copy']]);
  expect(api.readPersonalAgentFiles).not.toHaveBeenCalled();
});

it('reports a missing exact file to its task without trying another PDF', async () => {
  const props = taskFile();
  api.readPersonalAgentFiles.mockResolvedValueOnce({ files: [], total: 0 });
  await act(async () => { render(<PersonalAgentFiles {...props} />); });
  expect(props.onUnavailable).toHaveBeenCalledTimes(1);
  expect(api.readPersonalAgentFile).not.toHaveBeenCalled();
});

it.each([401,403,404])('hides an unavailable task file on a %i while reading the PDF', async status => {
  const props = taskFile();
  api.readPersonalAgentFile.mockRejectedValueOnce({status});
  await act(async () => { render(<PersonalAgentFiles {...props} />); });
  expect(props.onUnavailable).toHaveBeenCalledTimes(1);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it('returns a failed initial preview to the task card so the user can retry', async () => {
  const props = taskFile();
  api.readPersonalAgentFile.mockRejectedValueOnce(new Error('Offline'));
  const first = render(<PersonalAgentFiles {...props} />);
  await waitFor(() => expect(props.showError).toHaveBeenCalledWith('Offline'));
  expect(props.onFileClose).toHaveBeenCalledTimes(1);
  expect(props.onUnavailable).not.toHaveBeenCalled();
  first.unmount();
  render(<PersonalAgentFiles {...props} />);
  await screen.findByTitle('form.pdf');
});

it('drops the old preview, form fields and library if reading a saved copy loses access', async () => {
  api.readPersonalAgentFiles.mockResolvedValueOnce({files:[pdf],total:1});
  api.fillPersonalAgentFile.mockResolvedValueOnce({file:{...pdf,id:'copy',name:'Copy.pdf'}});
  const showError = vi.fn();
  render(<PersonalAgentFiles clientId="owner" showError={showError}/>);
  fireEvent.click(await screen.findByTestId('personal-file-card'));
  await screen.findByDisplayValue('My draft');
  api.readPersonalAgentFile.mockRejectedValueOnce({status:401});
  await act(async () => { fireEvent.click(screen.getByText('personalFilesSaveCopy')); });
  expect(api.readPersonalAgentFile).toHaveBeenLastCalledWith('owner','copy');
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  await waitFor(() => expect(screen.queryByTitle(pdf.name)).toBeNull());
  expect(screen.queryByDisplayValue('My draft')).toBeNull();
  expect(screen.queryByText('personalFilesDownload')).toBeNull();
  expect(screen.queryByTestId('personal-file-card')).toBeNull();
  expect(showError).toHaveBeenCalledTimes(1);
});

it('does not revive the library if its first page arrives after the selected PDF lost access', async () => {
  let finish!: (value:unknown)=>void;
  api.readPersonalAgentFiles.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  api.readPersonalAgentFile.mockRejectedValueOnce({status:403});
  await act(async () => { render(<PersonalAgentFiles clientId="owner" initialFileId="form" showError={vi.fn()}/>); });
  await act(async () => finish({files:[pdf],total:1}));
  expect(screen.queryByTestId('personal-file-card')).toBeNull();
});

it('discards an older PDF response when switching detail views', async () => {
  let release!: (value: Blob) => void;
  api.readPersonalAgentFile.mockReturnValueOnce(new Promise<Blob>(resolve => { release = resolve; }));
  const props = { clientId: 'owner', showError: vi.fn(), detailOnly: true };
  const view = render(<PersonalAgentFiles {...props} initialFileId="old" />);
  await waitFor(() => expect(api.readPersonalAgentFile).toHaveBeenCalledWith('owner', 'old'));
  view.rerender(<PersonalAgentFiles {...props} initialFileId="new" />);
  await screen.findByTitle('new.pdf');
  await act(async () => { release(new Blob()); });
  expect(screen.queryByTitle('old.pdf')).toBeNull();
  expect(screen.getByTitle('new.pdf')).toBeTruthy();
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(2);
});

it('releases the current preview before the next PDF loads', async () => {
  const props = { clientId: 'owner', showError: vi.fn(), detailOnly: true };
  const view = render(<PersonalAgentFiles {...props} initialFileId="old" />);
  await screen.findByTitle('old.pdf');
  api.readPersonalAgentFile.mockReturnValueOnce(new Promise(() => {}));
  view.rerender(<PersonalAgentFiles {...props} initialFileId="new" />);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  await waitFor(() => expect(screen.queryByTitle('old.pdf')).toBeNull());
});
