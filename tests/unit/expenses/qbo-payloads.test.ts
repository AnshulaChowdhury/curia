import { describe, it, expect } from 'vitest';
import { linkProblem, payloadHash, paymentProblem, billProblem, billPaymentPayload, type BillPayload, type QboEntry } from '../../../src/expenses/qbo-payloads.js';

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

  const line = (amount: number, account: string, taxCode: string, qboClass: string): BillPayload['Line'][number] => ({
    DetailType: 'AccountBasedExpenseLineDetail', Amount: amount, Description: 'invented',
    AccountBasedExpenseLineDetail: { AccountRef: { value: account }, TaxCodeRef: { value: taxCode }, ClassRef: { value: qboClass } },
  });
  const bill: BillPayload = {
    VendorRef: { value: 'v' }, DepartmentRef: { value: 'loc' }, TxnDate: '2031-03-20', DueDate: '2031-03-20', DocNumber: 'CE-1-abc',
    PrivateNote: 'Curia expense report 1 [curia:r1]', GlobalTaxCalculation: 'TaxInclusive', Line: [line(100, 'a', 't', 'c1'), line(13, 'b', 't', 'c2')],
  };
  /** The bill as QuickBooks might hold it, changed. */
  const heldBill = (change: (b: Required<QboEntry>) => void = () => {}): QboEntry => {
    const b = { ...structuredClone(bill), TotalAmt: 113 } as unknown as Required<QboEntry>;
    change(b);
    return b;
  };
  const detail = (b: Required<QboEntry>, i: number) => b.Line[i]!.AccountBasedExpenseLineDetail!;

  it('accepts the bill as sent, with lines in any order or reported net of tax', () => {
    expect(billProblem(heldBill(), bill, 11_300)).toBeNull();
    expect(billProblem(heldBill(b => { b.Line.reverse(); b.CurrencyRef = { value: 'CAD' }; }), bill, 11_300)).toBeNull();
    expect(billProblem(heldBill(b => { b.Line[0]!.Amount = 88.5; b.Line[1]!.Amount = 11.5; }), bill, 11_300)).toBeNull();
  });

  it('notices a missing or changed choice on any one line', () => {
    expect(billProblem(heldBill(b => { delete detail(b, 0).ClassRef; detail(b, 1).ClassRef = { value: 'other' }; }), bill, 11_300)).toContain('class differs');
    expect(billProblem(heldBill(b => { delete detail(b, 0).TaxCodeRef; delete detail(b, 1).TaxCodeRef; }), bill, 11_300)).toContain('tax code');
  });

  it('notices amounts moved between lines, when they are given with tax', () => {
    const swapped = heldBill(b => { b.Line[0]!.Amount = 13; b.Line[1]!.Amount = 100; });
    expect(billProblem(swapped, bill, 11_300)).toContain('amount on a line');
    const inclusive = heldBill(b => {
      b.Line[0]!.Amount = 11.5; b.Line[1]!.Amount = 88.5; detail(b, 0).TaxInclusiveAmt = 13; detail(b, 1).TaxInclusiveAmt = 100;
    });
    expect(billProblem(inclusive, bill, 11_300)).toContain('amount on a line');
  });

  it('does not take net amounts for gross ones when a refund makes them add up to the total', () => {
    const refunded: BillPayload = { ...bill, Line: [line(113, 'a', 't', 'c'), line(-113, 'b', 't', 'c'), line(50, 'c', 'z', 'c')] };
    const net = { ...structuredClone(refunded), TotalAmt: 50 } as unknown as Required<QboEntry>;
    net.Line[0]!.Amount = 100;
    net.Line[1]!.Amount = -100;
    expect(billProblem(net, refunded, 5_000)).toBeNull();
    // Nor a line QuickBooks gives no tax-inclusive figure for (nothing, or zero) as an amount of nothing.
    const exempt = heldBill(b => { detail(b, 0).TaxInclusiveAmt = 100; detail(b, 1).TaxInclusiveAmt = 0; });
    expect(billProblem(exempt, bill, 11_300)).toBeNull();
  });

  it('notices another currency, reference or memo, on a bill and a payment', () => {
    for (const [change, said] of [
      [{ CurrencyRef: { value: 'USD' } }, 'in USD'], [{ DocNumber: '1001' }, 'reference number'], [{ PrivateNote: 'retyped' }, 'marker'],
    ] as const) {
      expect(billProblem({ ...heldBill(), ...change }, bill, 11_300)).toContain(said);
      expect(paymentProblem({ ...structuredClone(sent) as unknown as QboEntry, ...change }, sent)).toContain(said);
    }
    expect(paymentProblem({ ...structuredClone(sent) as unknown as QboEntry, CheckPayment: undefined }, sent)).toContain('another account');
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
