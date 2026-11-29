// @vitest-environment happy-dom
// The connect page: which saved number Plaid is sent. Names are invented and numbers come from the reserved range.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import BudgetConnectBankPage from './BudgetConnectBankPage.js';
import { createBankClient } from './budget-banks.js';

vi.mock('./BudgetShell.js', () => ({ BudgetShell: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = '11111111-1111-4111-8111-111111111111';
const sam = { id: ID, name: 'Sam', lastFour: '0123' };

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; window.history.replaceState(null, '', '/'); });

/** Lets requests answered by the stand-in client, and what React does with them, finish. */
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); });

async function build(phones: Array<typeof sam>, links: unknown[] = []) {
  const sent: Array<{ path: string; method: string; body: unknown }> = [];
  let saved = [...phones];
  const client = createBankClient(async (path, init) => {
    const method = init?.method ?? 'GET';
    sent.push({ path, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    if (path === '/api/budget/banks/phones' && method === 'POST') { saved = [sam]; return new Response(JSON.stringify({ phone: sam })); }
    if (method === 'DELETE') { saved = []; return new Response('{}'); }
    if (path === '/api/budget/banks/phones') return new Response(JSON.stringify({ phones: saved }));
    if (path === '/api/budget/banks') return new Response(JSON.stringify(method === 'GET' ? { configured: true, links } : { notice: 'Left out.' }));
    return new Response(JSON.stringify({ linkToken: 'l' }));
  });
  (window as unknown as { Plaid: unknown }).Plaid = {
    create: (cfg: { onSuccess: (token: string, meta: { institution: { name: string } }) => void }) => ({
      open: () => cfg.onSuccess('public-sandbox-1', { institution: { name: 'Invented Bank' } }), destroy: () => undefined,
    }),
  };
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<BudgetConnectBankPage client={client} />));
  await settle();
  const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent === name || b.getAttribute('aria-label') === name);
  const field = (label: string) => [...host.querySelectorAll('label')].find(l => l.textContent?.trim() === label)?.querySelector('input');
  const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await settle(); };
  const type = (label: string, text: string) => act(() => {
    const input = field(label)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return { sent, host, button, field, click, type, open: () => button('Open Plaid') as HTMLButtonElement, posted: () => sent.filter(s => s.method === 'POST') };
}

describe('connecting a bank', () => {
  it('cannot be started before the saved numbers are read', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(<BudgetConnectBankPage client={createBankClient(() => new Promise<Response>(() => undefined))} />));
    await settle();
    expect([...host.querySelectorAll('button')].find(b => b.textContent === 'Open Plaid')!.disabled).toBe(true);
  });

  it('waits for a choice, then sends the chosen number with the token request and the connection', async () => {
    const page = await build([sam]);
    expect(page.open().disabled).toBe(true);
    await page.click(page.field('Sam, number ending 0123'));
    await page.click(page.open());
    expect(page.host.textContent).toContain('Left out.');
    expect(page.posted().map(s => [s.path, s.body])).toEqual([
      ['/api/budget/banks/link-token', { phoneId: ID }],
      ['/api/budget/banks', { publicToken: 'public-sandbox-1', institution: 'Invented Bank', phoneId: ID }],
    ]);
  });

  it('can send no number', async () => {
    const page = await build([sam]);
    await page.click(page.field('Send no number'));
    await page.click(page.open());
    expect(page.posted()[0]!.body).toBeUndefined();
    expect(page.posted()[1]!.body).not.toHaveProperty('phoneId');
  });

  it('connects as before when no number is saved, and saving one chooses it', async () => {
    const page = await build([]);
    expect(page.open().disabled).toBe(false);
    page.type('Name', 'Sam');
    page.type('Mobile number', '416-555-0123');
    await page.click(page.button('Save number'));
    expect(page.field('Sam, number ending 0123')!.checked).toBe(true);
    expect(page.posted()[0]).toMatchObject({ path: '/api/budget/banks/phones', body: { name: 'Sam', number: '416-555-0123' } });
    expect(page.field('Mobile number')!.value).toBe('');
  });

  it('deletes a number only after asking, and drops it as the choice', async () => {
    const page = await build([sam]);
    await page.click(page.field('Sam, number ending 0123'));
    await page.click(page.button('Delete the number for Sam'));
    expect(page.sent.some(s => s.method === 'DELETE')).toBe(false);
    await page.click(page.button('Yes, delete'));
    expect(page.field('Sam, number ending 0123')).toBeUndefined();
    expect(page.sent.some(s => s.method === 'DELETE' && s.path.endsWith(ID))).toBe(true);
    expect(page.open().disabled).toBe(false);
  });
});

describe('logging in again', () => {
  const at = () => window.history.replaceState(null, '', '/budget/connect-bank?link=l1');

  it('says whose number the connection uses, and offers no other', async () => {
    at();
    const page = await build([sam], [{ id: 'l1', phoneId: ID }]);
    expect(page.host.textContent).toContain('Plaid will be sent the number saved for Sam, ending 0123.');
    expect(page.host.querySelector('input')).toBeNull();
  });

  it('says when none is recorded', async () => {
    at();
    const page = await build([sam], [{ id: 'l1', phoneId: null }]);
    expect(page.host.textContent).toContain('No saved number is recorded for this connection, so none is sent.');
  });
});
