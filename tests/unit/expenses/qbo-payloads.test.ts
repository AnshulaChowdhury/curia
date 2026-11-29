import { describe, it, expect } from 'vitest';
import { linkProblem, payloadHash, paymentProblem, billPaymentPayload } from '../../../src/expenses/qbo-payloads.js';

const bills = [{ billId: '11', amountCents: 10_000 }];
const sent = billPaymentPayload({ vendorId: 'v', date: '2031-04-05', docNumber: 'CP-1', account: { id: '35', card: false }, bills, locationId: null });

describe('QuickBooks payloads', () => {
  it('keeps a cheque out of the print queue, which could renumber it', () => {
    expect(sent.CheckPayment).toEqual({ BankAccountRef: { value: '35' }, PrintStatus: 'NotSet' });
  });

  it('notices a payment from another account or on another day', () => {
    const held = structuredClone(sent) as unknown as Record<string, unknown>;
    expect(paymentProblem(held, sent)).toBeNull();
    expect(paymentProblem({ ...held, CheckPayment: { BankAccountRef: { value: '99' } } }, sent)).toContain('another account');
    expect(paymentProblem({ ...held, TxnDate: '2031-04-06' }, sent)).toContain('dated 2031-04-06');
  });

  it('accepts a linked entry that pays more than is counted, never less', () => {
    const entry = { VendorRef: { value: 'v' }, Line: [{ Amount: 150, LinkedTxn: [{ TxnId: '11', TxnType: 'Bill' }] }] };
    expect(linkProblem(entry, 'v', bills)).toBeNull();
    expect(linkProblem(entry, 'v', [...bills, { billId: '11', amountCents: 5_001 }])).toContain('no longer pays');
  });

  it('fingerprints a payload the same whatever order its keys come back in', () => {
    expect(payloadHash({ a: 1, b: [{ c: 2, d: 3 }] })).toBe(payloadHash({ b: [{ d: 3, c: 2 }], a: 1 }));
    expect(payloadHash({ a: 1 })).not.toBe(payloadHash({ a: 2 }));
  });
});
