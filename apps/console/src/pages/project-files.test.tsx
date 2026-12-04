// @vitest-environment happy-dom
// A business's Files tab as the owner uses it: business plans first, downloads, uploading, relabelling, renaming,
// archiving and bringing back, and the server's words when it refuses.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, className, children }: { to: string; params?: Record<string, string>; className?: string; children: ReactNode }) => (
    <a className={className} href={Object.entries(params ?? {}).reduce((p, [k, v]) => p.replace(`$${k}`, v), to)}>{children}</a>
  ),
  useParams: () => ({ nodeId: 'n1' }),
}));
vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav aria-label="Main" /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));

import { ProjectFiles, type ProjectFilesClient } from './ProjectFilesPage.js';
import type { VentureFile } from './venture-files-data.js';
import type { VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node: VentureNode = { id: 'n1', parentId: null, name: 'Moonray Coffee', kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false };
const file = (id: string, over: Partial<VentureFile> = {}): VentureFile => ({
  id, nodeId: 'n1', filename: `${id}.pdf`, format: 'pdf', kind: 'other', size: 2_400_000, pages: 12, uploadedFrom: 'chat', proposalId: null,
  archivedAt: null, createdAt: '2026-12-04T10:00:00Z', ...over,
});

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); });

function client(files: VentureFile[], over: Partial<ProjectFilesClient> = {}): ProjectFilesClient {
  return {
    loadFiles: vi.fn(async (_id: string, archived: boolean) => ({ state: 'ok' as const, data: { files: archived ? files : files.filter(f => f.archivedAt === null), nodes: [node] } })),
    uploadFile: vi.fn(async () => file('new')), updateFile: vi.fn(async () => file('x')), archiveFile: vi.fn(async () => {}), restoreFile: vi.fn(async () => {}),
    downloadHref: (id: string) => `/api/ventures/files/${id}/download`, ...over,
  };
}
async function show(c: ProjectFilesClient) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<ProjectFiles nodeId="n1" client={c} />); });
}
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
const click = (text: string) => act(async () => { button(text).click(); });

describe('the Files tab', () => {
  it('says what to do when there are no files yet', async () => {
    await show(client([]));
    expect(host.textContent).toContain('No files yet. Attach a business plan or pro forma in chat');
    expect(host.querySelector('a.ven-tab.is-active')!.textContent).toBe('Files');
  });

  it('lists each file with what it is, its size and where it came from, with a download link', async () => {
    await show(client([file('plan', { kind: 'business_plan' }), file('model', { kind: 'pro_forma', format: 'xlsx', filename: 'model.xlsx', pages: null, uploadedFrom: 'projects', size: 40_000 })]));
    const rows = [...host.querySelectorAll('.ven-node')].map(li => li.textContent ?? '');
    expect(rows[0]).toContain('plan.pdf');
    expect(rows[0]).toContain('Business plan · PDF · 2.3 MB · 12 pages · From chat');
    expect(rows[1]).toContain('Pro forma · XLSX · 39 KB · Uploaded');
    const link = host.querySelector<HTMLAnchorElement>('a[download="plan.pdf"]')!;
    expect(link.getAttribute('href')).toBe('/api/ventures/files/plan/download');
  });

  it('relabels, renames and archives a file, then reads the list again', async () => {
    const c = client([file('plan')]);
    await show(c);
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="What plan.pdf is"]')!;
    await act(async () => { select.value = 'business_plan'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(c.updateFile).toHaveBeenCalledWith('plan', { kind: 'business_plan' });
    await click('Rename');
    const input = host.querySelector<HTMLInputElement>('input[aria-label="New name for plan.pdf"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Moonray plan.pdf');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Save');
    expect(c.updateFile).toHaveBeenCalledWith('plan', { filename: 'Moonray plan.pdf' });
    await click('Archive');
    expect(c.archiveFile).toHaveBeenCalledWith('plan');
    expect(host.textContent).toContain('plan.pdf archived.');
    expect(c.loadFiles).toHaveBeenCalledTimes(4);
  });

  it('shows archived files only when asked, and brings one back', async () => {
    const c = client([file('plan'), file('old', { archivedAt: '2026-11-01T00:00:00Z' })]);
    await show(c);
    expect(host.textContent).not.toContain('old.pdf');
    await act(async () => { host.querySelector<HTMLInputElement>('.ven-check input')!.click(); });
    expect(c.loadFiles).toHaveBeenLastCalledWith('n1', true);
    expect(host.textContent).toContain('Archived');
    await click('Restore');
    expect(c.restoreFile).toHaveBeenCalledWith('old');
  });

  it('uploads a file with what it is, and shows the server\'s words when it is refused', async () => {
    const c = client([], { uploadFile: vi.fn(async () => { throw new Error('This business already keeps that file'); }) });
    await show(c);
    await click('Upload');
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const chosen = new File(['%PDF-1.7'], 'plan.pdf', { type: 'application/pdf' });
    Object.defineProperty(picker, 'files', { value: [chosen] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { host.querySelector<HTMLFormElement>('form.ven-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(c.uploadFile).toHaveBeenCalledWith('n1', chosen, 'business_plan');
    expect(host.querySelector('form.ven-form [role="alert"]')!.textContent).toBe('This business already keeps that file');
  });

  it('refuses the wrong kind of file before uploading it', async () => {
    const c = client([]);
    await show(c);
    await click('Upload');
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, 'files', { value: [new File(['x'], 'old.doc')] });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { host.querySelector<HTMLFormElement>('form.ven-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(c.uploadFile).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Choose a .docx, .pdf, .md, .xlsx or .csv file.');
  });
});
