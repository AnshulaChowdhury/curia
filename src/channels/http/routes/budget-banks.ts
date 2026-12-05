// budget-banks.ts — connecting banks to the personal budget through Plaid, owner only.
//
//   GET    /api/budget/banks               — { configured, links[] }: each link's bank, accounts, status and last sync
//   POST   /api/budget/banks/link-token    — { phoneId? } → { linkToken } for the browser's Plaid Link window, prefilled
//                                            with that saved number
//   POST   /api/budget/banks               — { publicToken, institution, phoneId? }: store the connection and sync it.
//                                            `notice` names accounts left out as already connected; 409 if that is all of them
//   POST   /api/budget/banks/:id/link-token — { linkToken } to log in to an existing connection's bank again
//   POST   /api/budget/banks/link-exit     — Plaid's window closed without connecting a bank: why, as Plaid told the
//                                            browser. Recorded in the audit log as action link_bank (ADR-100)
//   GET    /api/budget/banks/phones         — { phones[] }: each saved name with the last four digits only
//   POST   /api/budget/banks/phones         — { name, number }: save a number, or replace that name's
//   DELETE /api/budget/banks/phones/:id     — delete a saved number
//   POST   /api/budget/banks/sync          — sync every active link now
//   POST   /api/budget/banks/:id/sync      — sync one link now
//   DELETE /api/budget/banks/:id           — disconnect: revoke at Plaid, delete the stored token and the link
//
// Neither the Plaid access token nor a saved phone number is returned by any route. Plaid's own messages are passed on only as a code and a short
// sentence.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import { DuplicateAccountsError, type BankSync } from '../../../budget/bank-sync.js';
import { PlaidError, type PlaidClient } from '../../../budget/plaid-client.js';
import { BudgetError } from '../../../budget/budget-store.js';
import type { BankPhones } from '../../../budget/bank-phones.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';
import type { EventBus } from '../../../bus/bus.js';
import { createBudgetBankLinkExit } from '../../../bus/events.js';
import { redactSecrets } from '../../../security/redact-secrets.js';

export interface BudgetBanksRouteOptions {
  logger: Logger;
  sync: Pick<BankSync, 'list' | 'connect' | 'linkToken' | 'reconnectToken' | 'syncOne' | 'syncAll' | 'remove'>;
  plaid: Pick<PlaidClient, 'configured'>;
  phones: Pick<BankPhones, 'list' | 'save' | 'remove'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
  /** Where a closed Plaid window is recorded for the audit log (ADR-100). Without it, it is only logged. */
  bus?: Pick<EventBus, 'publish'>;
}

/** Plaid's codes are upper-case words (INVALID_CREDENTIALS); anything else is not one. */
const plaidCode = (v: unknown): string | null => (typeof v === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(v) ? v : null);
/** Plaid's step names (requires_credentials) and ids (ins_3, a link session's uuid). */
const plaidWord = (v: unknown, pattern: RegExp): string | null => (typeof v === 'string' && pattern.test(v) ? v : null);
/** Text Plaid wrote for a person to read: one line, no secrets, at most `max` characters. */
const plaidText = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const one = redactSecrets(v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).slice(0, max);
  return one || null;
};

export async function budgetBanksRoutes(app: FastifyInstance, options: BudgetBanksRouteOptions): Promise<void> {
  const { logger, sync, plaid, phones, webAppBootstrapSecret, sessions, bus } = options;
  const RATE = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  /** The chosen saved number: its id, null for none, or undefined for a value that is neither. */
  const chosen = (value: unknown): string | null | undefined => (value === undefined || value === null ? null : typeof value === 'string' && isUuid(value) ? value : undefined);

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof BudgetError) return reply.status(400).send({ error: err.message });
    if (err instanceof DuplicateAccountsError) return reply.status(409).send({ error: err.message, code: 'DUPLICATE_ACCOUNTS' });
    if (err instanceof PlaidError) {
      logger.warn({ code: err.code, status: err.status }, 'budget: Plaid call failed');
      const status = err.code === 'NOT_CONFIGURED' ? 400 : err.status === 404 ? 404 : 502;
      return reply.status(status).send({ error: err.message, code: err.code });
    }
    logger.error({ err }, 'budget: bank call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };

  app.get('/api/budget/banks', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send({ configured: await plaid.configured(), links: await sync.list() });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Record<string, unknown> | undefined }>('/api/budget/banks/link-token', { bodyLimit: 1024, ...RATE }, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const phoneId = chosen(request.body?.['phoneId']);
    if (phoneId === undefined) return reply.status(400).send({ error: 'Bad phoneId' });
    try {
      return noStore(reply).send({ linkToken: await sync.linkToken(phoneId) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Record<string, unknown> }>('/api/budget/banks', { bodyLimit: 8 * 1024, ...RATE }, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const publicToken = request.body?.['publicToken'];
    const institution = request.body?.['institution'];
    if (typeof publicToken !== 'string' || publicToken.length < 10 || publicToken.length > 300) return reply.status(400).send({ error: 'publicToken is required' });
    const phoneId = chosen(request.body?.['phoneId']);
    if (phoneId === undefined) return reply.status(400).send({ error: 'Bad phoneId' });
    try {
      return noStore(reply).status(201).send({ ok: true, ...(await sync.connect(publicToken, typeof institution === 'string' ? institution : '', phoneId)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/budget/banks/:id/link-token', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!isUuid(request.params.id)) return reply.status(400).send({ error: 'Bad id' });
    try {
      return noStore(reply).send({ linkToken: await sync.reconnectToken(request.params.id) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Plaid tells only the browser why its window closed. The console passes it on here so that a failed sign-in, with
  // Plaid's reason, is in the audit log. Every field is optional except the flow: nothing here is trusted beyond its
  // shape, and nothing typed into Plaid's window is ever sent.
  app.post<{ Body: Record<string, unknown> | undefined }>('/api/budget/banks/link-exit', { bodyLimit: 4 * 1024, ...RATE }, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const body = request.body ?? {};
    const flow = body['flow'];
    if (flow !== 'connect' && flow !== 'reconnect') return reply.status(400).send({ error: 'flow must be connect or reconnect' });
    const linkId = flow === 'reconnect' && typeof body['linkId'] === 'string' && isUuid(body['linkId']) ? body['linkId'] : null;
    if (flow === 'reconnect' && !linkId) return reply.status(400).send({ error: 'A reconnect names its connection' });
    const errorCode = plaidCode(body['errorCode']);
    const exit = {
      initiatedBy: 'principal' as const,
      channel: 'console' as const,
      flow: flow as 'connect' | 'reconnect',
      linkId,
      outcome: errorCode ? 'failure' as const : 'cancelled' as const,
      errorType: plaidCode(body['errorType']),
      errorCode,
      displayMessage: plaidText(body['displayMessage'], 300),
      status: plaidWord(body['status'], /^[a-z][a-z0-9_]{0,63}$/),
      institutionId: plaidWord(body['institutionId'], /^[A-Za-z0-9_-]{1,64}$/),
      institutionName: plaidText(body['institutionName'], 120),
      linkSessionId: plaidWord(body['linkSessionId'], /^[A-Za-z0-9_-]{1,128}$/),
      requestId: plaidWord(body['requestId'], /^[A-Za-z0-9_-]{1,128}$/),
    };
    // The server log gets the codes; the message shown to the owner goes only to the audit log.
    const fields = { ...exit, displayMessage: undefined };
    if (exit.outcome === 'failure') logger.warn(fields, 'budget: Plaid sign-in failed');
    else logger.info(fields, 'budget: Plaid sign-in closed without connecting');
    if (!bus) return noStore(reply).send({ ok: true, audited: false });
    try {
      await bus.publish('system', createBudgetBankLinkExit(exit));
      return noStore(reply).send({ ok: true, audited: true });
    } catch (err) {
      logger.error({ err }, 'budget: could not record a Plaid sign-in in the audit log');
      return reply.status(500).send({ error: 'Internal error' });
    }
  });

  app.get('/api/budget/banks/phones', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send({ phones: await phones.list() });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Record<string, unknown> | undefined }>('/api/budget/banks/phones', { bodyLimit: 1024, ...RATE }, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const name = request.body?.['name'];
    const number = request.body?.['number'];
    if (typeof name !== 'string' || typeof number !== 'string') return reply.status(400).send({ error: 'name and number are required' });
    try {
      return noStore(reply).send({ phone: await phones.save(name, number) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/budget/banks/phones/:id', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!isUuid(request.params.id)) return reply.status(400).send({ error: 'Bad id' });
    try {
      return (await phones.remove(request.params.id)) ? noStore(reply).send({ ok: true }) : reply.status(404).send({ error: 'No such number' });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/budget/banks/sync', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      await sync.syncAll();
      return noStore(reply).send({ ok: true, links: await sync.list() });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/budget/banks/:id/sync', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!isUuid(request.params.id)) return reply.status(400).send({ error: 'Bad id' });
    try {
      return noStore(reply).send({ ok: true, added: await sync.syncOne(request.params.id) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/budget/banks/:id', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!isUuid(request.params.id)) return reply.status(400).send({ error: 'Bad id' });
    try {
      return (await sync.remove(request.params.id)) ? noStore(reply).send({ ok: true }) : reply.status(404).send({ error: 'No such bank link' });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
