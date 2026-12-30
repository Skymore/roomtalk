// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PersonalAgentFiles } from './PersonalAgentFiles';

const api = vi.hoisted(() => ({
  readPersonalAgentFiles: vi.fn(), readPersonalAgentFile: vi.fn(),
  importPersonalAgentFile: vi.fn(), fillPersonalAgentFile: vi.fn(),
}));
vi.mock('../utils/personalAgent', () => api);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('@iconify/react', () => ({ Icon: () => null }));

beforeEach(() => {
  vi.resetAllMocks();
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
  fields: [{ name: 'City', type: 'text' as const, value: 'My draft' }],
};
const taskFile = () => ({
  clientId: 'owner', initialFileId: 'form', detailOnly: true,
  onFileClose: vi.fn(), onUnavailable: vi.fn(), showError: vi.fn(),
});

const fileNames = () => screen.queryAllByTestId('personal-file-card').map(card => card.querySelector('h3')?.textContent);
const importPdf = () => fireEvent.change(screen.getByLabelText('personalFilesImport'), {
  target: { files: [new File(['%PDF'], pdf.name, { type: 'application/pdf' })] },
});

it('keeps an import and its filled copy when an older empty library response arrives', async () => {
  let finish!: (page: unknown) => void;
  api.readPersonalAgentFiles.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const copy = { ...pdf, id: 'copy', parentId: pdf.id, name: 'Copy.pdf', fields: [] };
  api.importPersonalAgentFile.mockResolvedValueOnce({ file: pdf });
  api.fillPersonalAgentFile.mockResolvedValueOnce({ file: copy });
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()} />);
  importPdf();
  fireEvent.change(await screen.findByDisplayValue('My draft'), { target: { value: 'Kyoto' } });
  fireEvent.click(screen.getByText('personalFilesSaveCopy'));
  await screen.findByTitle(copy.name);
  fireEvent.click(screen.getByText('close'));
  await act(async () => finish({ files: [], total: 0 }));
  expect(fileNames()).toEqual([copy.name, pdf.name]);
  expect(api.fillPersonalAgentFile).toHaveBeenCalledWith('owner', pdf.id, { City: 'Kyoto' });
});

it('keeps the saved copy in the library without reopening a closed preview', async () => {
  let finish!: (result: unknown) => void;
  const copy = { ...pdf, id: 'copy', parentId: pdf.id, name: 'Copy.pdf', fields: [] };
  api.readPersonalAgentFiles.mockResolvedValueOnce({ files: [pdf], total: 1 });
  api.fillPersonalAgentFile.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()} />);
  fireEvent.click(await screen.findByTestId('personal-file-card'));
  fireEvent.click(await screen.findByText('personalFilesSaveCopy'));
  expect((screen.getByDisplayValue('My draft') as HTMLInputElement).readOnly).toBe(true);
  fireEvent.click(screen.getByText('close'));
  await act(async () => finish({ file: copy }));
  expect(fileNames()).toEqual([copy.name, pdf.name]);
  expect(screen.queryByTitle(copy.name)).toBeNull();
  expect(api.readPersonalAgentFile).toHaveBeenCalledTimes(1);
  expect(api.fillPersonalAgentFile).toHaveBeenCalledTimes(1);
});

const copy = { ...pdf, id: 'saved', parentId: pdf.id, name: 'Saved.pdf', fields: [] };
async function failCopyPreview(from: 'library' | 'task' | 'mail') {
  const props = { ...taskFile(), onFileOpen:vi.fn() };
  if (from !== 'mail') api.readPersonalAgentFiles.mockResolvedValueOnce({ files: [pdf], total: 1 });
  const view = render(from === 'mail'
    ? <PersonalAgentFiles clientId="owner" detailOnly showError={props.showError} onFileOpen={props.onFileOpen}
        initialFile={{...pdf,source:'Gmail'}}/>
    : from === 'task' ? <PersonalAgentFiles {...props}/>
    : <PersonalAgentFiles clientId="owner" showError={props.showError}/>);
  if (from === 'library') fireEvent.click(await screen.findByTestId('personal-file-card'));
  await screen.findByTitle(pdf.name);
  api.fillPersonalAgentFile.mockResolvedValueOnce({ file: copy });
  api.readPersonalAgentFile.mockRejectedValueOnce({status:503});
  await act(async () => { fireEvent.click(screen.getByText('personalFilesSaveCopy')); });
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('alert').textContent).toBe('personalFilesSavedPreviewFailed');
  expect(dialog.getByText(copy.name)).toBeTruthy();
  expect(dialog.queryByText('personalFilesSaveCopy')).toBeNull();
  expect(dialog.queryByText('personalFilesDownload')).toBeNull();
  expect(screen.queryByTitle(pdf.name)).toBeNull();
  expect(props.showError).not.toHaveBeenCalled();
  return { props, view, retry:dialog.getByRole('button',{name:'retry'}) };
}

it.each(['library','task','mail'] as const)('retries only the confirmed PDF read from %s, even across another network failure', async from => {
  const { props, retry } = await failCopyPreview(from);
  await waitFor(() => expect(document.activeElement).toBe(retry));
  api.readPersonalAgentFile.mockRejectedValueOnce(new TypeError('Offline'));
  await act(async () => { fireEvent.click(retry); });
  fireEvent.click(screen.getByRole('button',{name:'retry'}));
  await screen.findByTitle(copy.name);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.readPersonalAgentFile.mock.calls).toEqual([pdf.id,copy.id,copy.id,copy.id].map(id=>['owner',id]));
  expect(api.fillPersonalAgentFile).toHaveBeenCalledTimes(1);
  expect(props.showError).not.toHaveBeenCalled();
  if (from === 'mail') expect(props.onFileOpen).toHaveBeenLastCalledWith(copy);
  fireEvent.click(screen.getByText('close'));
  if (from === 'library') expect(fileNames()).toEqual([copy.name,pdf.name]);
});

it('keeps an editable original and an inline error when writing the copy failed', async () => {
  const props = taskFile();
  api.readPersonalAgentFiles.mockResolvedValueOnce({ files: [pdf], total: 1 });
  api.fillPersonalAgentFile.mockRejectedValueOnce({status:503}).mockResolvedValueOnce({file:copy});
  render(<PersonalAgentFiles {...props}/>);
  fireEvent.change(await screen.findByDisplayValue('My draft'), {target:{value:'Kyoto'}});
  await act(async () => { fireEvent.click(screen.getByText('personalFilesSaveCopy')); });
  expect(screen.getByRole('alert').textContent).toBe('personalFilesSaveCopyFailed');
  expect(screen.getByTitle(pdf.name)).toBeTruthy();
  fireEvent.change(screen.getByDisplayValue('Kyoto'), {target:{value:'Tokyo'}});
  fireEvent.click(screen.getByText('personalFilesSaveCopy'));
  await screen.findByTitle(copy.name);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.fillPersonalAgentFile.mock.calls).toEqual(['Kyoto','Tokyo'].map(City=>['owner',pdf.id,{City}]));
  expect(props.showError).not.toHaveBeenCalled();
});

it('can close a failed preview and open the imported file without uploading it again', async () => {
  api.importPersonalAgentFile.mockResolvedValueOnce({file:pdf});
  api.readPersonalAgentFile.mockRejectedValueOnce(new TypeError('Offline'));
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()}/>);
  importPdf();
  await screen.findByText('personalFilesSavedPreviewFailed');
  fireEvent.click(screen.getByText('close'));
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByTestId('personal-file-card'));
  await screen.findByTitle(pdf.name);
  expect(screen.queryByText('personalFilesSavedPreviewFailed')).toBeNull();
  expect(api.importPersonalAgentFile).toHaveBeenCalledTimes(1);
});

it.each(['close','file','account'])('ignores a delayed retry after the preview changes (%s)', async change => {
  const {props,view,retry} = await failCopyPreview('task');
  let finish!: (value:Blob)=>void;
  api.readPersonalAgentFile.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  fireEvent.click(retry);
  if (change === 'close') fireEvent.click(screen.getByText('close'));
  else {
    view.rerender(change==='account'
      ? <PersonalAgentFiles {...props} clientId="other"/>
      : <PersonalAgentFiles {...props} initialFileId="next"/>);
    await screen.findByTitle(change==='account'?'form.pdf':'next.pdf');
  }
  await act(async () => finish(new Blob()));
  await waitFor(()=>expect(screen.queryByText(copy.name)).toBeNull());
  expect(screen.queryByTitle(copy.name)).toBeNull();
  expect(props.onFileOpen).not.toHaveBeenCalledWith(copy);
  if (change === 'close') expect(props.onFileClose).toHaveBeenCalledTimes(1);
  else expect(screen.getByTitle(change==='account'?'form.pdf':'next.pdf')).toBeTruthy();
});

it('withdraws a saved copy on lost task access during retry', async () => {
  const {props,retry} = await failCopyPreview('task');
  api.readPersonalAgentFile.mockRejectedValueOnce({status:403});
  await act(async () => { fireEvent.click(retry); });
  expect(props.onUnavailable).toHaveBeenCalledTimes(1);
  await waitFor(()=>expect(screen.queryByText(copy.name)).toBeNull());
  expect(screen.queryByText('retry')).toBeNull();
  expect(api.fillPersonalAgentFile).toHaveBeenCalledTimes(1);
});

it('keeps edits when an in-flight list also contains the imported file', async () => {
  let finish!: (page: unknown) => void;
  const older = { ...pdf, id: 'older', name: 'Archive.pdf' };
  api.readPersonalAgentFiles.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  api.importPersonalAgentFile.mockResolvedValueOnce({ file: pdf });
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()} />);
  importPdf();
  fireEvent.change(await screen.findByDisplayValue('My draft'), { target: { value: 'Kyoto' } });
  await act(async () => finish({ files: [pdf, older], total: 2 }));
  expect(screen.getByDisplayValue('Kyoto')).toBeTruthy();
  expect(fileNames()).toEqual([pdf.name, older.name]);
  expect(api.fillPersonalAgentFile).not.toHaveBeenCalled();
});

it.each([0, 1])('repairs overlapping pages with same-name files when the first count is ahead by %i', async ahead => {
  const older = { ...pdf, id: 'older', name: 'Archive.pdf' };
  const last = { ...pdf, id: 'last', name: 'Last.pdf' };
  const files = [pdf, older, last];
  api.readPersonalAgentFiles.mockImplementation(async (_clientId, offset = 0) =>
    ({ files: files.slice(offset, offset + 2), total: files.length === 3 ? 3 + ahead : files.length }));
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()} />);
  const more = await screen.findByText('loadMore');
  files.unshift({ ...pdf, id: 'new' });
  fireEvent.click(more);
  await waitFor(() => expect(fileNames()).toEqual([pdf.name, pdf.name, older.name, last.name]));
  expect(screen.queryByText('loadMore')).toBeNull();
  fireEvent.click(screen.getAllByTestId('personal-file-card')[0]);
  await screen.findByTitle(pdf.name);
  expect(api.readPersonalAgentFile).toHaveBeenLastCalledWith('owner', 'new');
  fireEvent.click(screen.getByText('close'));
  fireEvent.click(screen.getByText(last.name));
  await screen.findByTitle(last.name);
  expect(api.readPersonalAgentFile).toHaveBeenLastCalledWith('owner', last.id);
});

it('keeps the tail reachable when another upload arrives during the prefix read', async () => {
  const files = ['B', 'A', '1', '2', '3', '4'].map(id => ({ ...pdf, id, name: id + '.pdf' }));
  api.readPersonalAgentFiles
    .mockResolvedValueOnce({ files: files.slice(2, 4), total: 4 })
    .mockResolvedValueOnce({ files: files.slice(3, 5), total: 5 })
    .mockResolvedValueOnce({ files: files.slice(0, 2), total: 6 })
    .mockResolvedValueOnce({ files: files.slice(5), total: 6 });
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()} />);
  fireEvent.click(await screen.findByText('loadMore'));
  await screen.findByText('B.pdf');
  fireEvent.click(screen.getByText('loadMore'));
  await waitFor(() => expect(fileNames()).toEqual(files.map(file => file.name)));
  expect(screen.queryByText('loadMore')).toBeNull();
});

it('retries a failed first page without reporting an empty library', async () => {
  api.readPersonalAgentFiles.mockRejectedValueOnce({ status: 503 }).mockResolvedValueOnce({ files: [pdf], total: 1 });
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()} />);
  expect(screen.queryByText('personalFilesEmpty')).toBeNull();
  await screen.findByText('personalFilesLoadFailed');
  expect(screen.queryByText('personalFilesEmpty')).toBeNull();
  fireEvent.click(screen.getByText('retry'));
  await screen.findByTestId('personal-file-card');
  expect(screen.queryByText('personalFilesLoadFailed')).toBeNull();
});

it('retains the imported PDF and retries only the failed page read', async () => {
  const older = { ...pdf, id: 'older', name: 'Archive.pdf' };
  const last = { ...pdf, id: 'last', name: 'Last.pdf' };
  api.readPersonalAgentFiles.mockResolvedValueOnce({ files: [older], total: 2 });
  api.importPersonalAgentFile.mockResolvedValueOnce({ file: pdf });
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()} />);
  await screen.findByText(older.name);
  importPdf();
  await screen.findByTitle(pdf.name);
  fireEvent.click(screen.getByText('close'));
  api.readPersonalAgentFiles.mockRejectedValueOnce({ status: 503 }).mockResolvedValueOnce({ files: [last], total: 3 });
  fireEvent.click(screen.getByText('loadMore'));
  await screen.findByText('personalFilesLoadFailed');
  expect(fileNames()).toEqual([pdf.name, older.name]);
  fireEvent.click(screen.getByText('retry'));
  await screen.findByText(last.name);
  expect(fileNames()).toEqual([pdf.name, older.name, last.name]);
  expect(api.importPersonalAgentFile).toHaveBeenCalledTimes(1);
  expect(api.fillPersonalAgentFile).not.toHaveBeenCalled();
});

it.each([401, 403])('clears private filenames when an import loses access (%i)', async status => {
  api.readPersonalAgentFiles.mockResolvedValueOnce({ files: [pdf], total: 1 });
  api.importPersonalAgentFile.mockRejectedValueOnce({ status });
  render(<PersonalAgentFiles clientId="owner" showError={vi.fn()} />);
  await screen.findByText(pdf.name);
  importPdf();
  await screen.findByText('personalFilesUnavailable');
  expect(screen.queryByText(pdf.name)).toBeNull();
  expect(api.readPersonalAgentFile).not.toHaveBeenCalled();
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
  expect(screen.getByText('personalFilesUnavailable')).toBeTruthy();
  expect(showError).not.toHaveBeenCalled();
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
