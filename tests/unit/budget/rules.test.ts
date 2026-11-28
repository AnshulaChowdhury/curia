import { describe, it, expect } from 'vitest';
import { RulesError, isGenericMerchant, matchRule, merchantKey, parseRules, ruleLabel, sameMatch, withCategoryRenamed, withPayeeRule, withRuleChanges } from '../../../src/budget/rules.js';

// Every merchant below is invented.
describe('merchantKey', () => {
  it('drops what changes between purchases and keeps the name', () => {
    expect(merchantKey('INVENTED GROCER #0123  Toronto')).toBe('invented grocer toronto');
    expect(merchantKey('Invented Grocer 4471 88213')).toBe('invented grocer');
    expect(merchantKey('SQ *INVENTED CAFE REF8837261')).toBe('sq invented cafe');
    expect(merchantKey("Invented's Bakery & Deli.")).toBe("invented's bakery & deli.");
    expect(merchantKey('7-Eleven')).toBe('7-eleven');
    expect(merchantKey('12345 2031-03-01')).toBe('');
  });
  it('knows a description that says how money moved rather than what for', () => {
    for (const text of ['INTERAC e-Transfer to someone', 'CHEQUE 0042', 'ATM WITHDRAWAL', 'Payment - thank you', '']) {
      expect(isGenericMerchant(merchantKey(text)), text).toBe(true);
    }
    for (const text of ['Invented Cashew Cafe', 'Invented Grocer']) expect(isGenericMerchant(merchantKey(text)), text).toBe(false);
  });
});

describe('parseRules and matchRule', () => {
  const rules = parseRules(`
rules:
  - match: { contains: Grocer }
    category: Food
  - match: grocer express
    category: Snacks
  - match: { payee: "Invented Grocer #12" }
    category: Groceries
  - match: { payee: invented grocer, direction: in }
    category: Refunds
`);
  const category = (text: string, cents: number) => matchRule(rules, merchantKey(text), cents)?.category;

  it('reads an empty document as no rules', () => {
    for (const text of ['', '# nothing yet\n', 'rules:\n', 'rules: []']) expect(parseRules(text)).toEqual([]);
  });
  it('prefers the exact merchant to a word, a named direction to none, and then the earlier rule', () => {
    expect(category('INVENTED GROCER 55012', -100)).toBe('Groceries');
    expect(category('Invented Grocer', 100)).toBe('Refunds');
    expect(category('Other Grocer Express', -100)).toBe('Food');
    expect(category('Pharmacy', -100)).toBeUndefined();
    expect(matchRule(rules, '', -100)).toBeUndefined();
    expect(ruleLabel(rules[3]!)).toBe('payee: invented grocer (in)');
  });
  it('says what is wrong, without quoting the file', () => {
    const wrong: Array<[string, RegExp]> = [
      ['rules: [unclosed', /not valid YAML/], ['- a\n', /start with "rules:"/], ['rules: yes', /must be a list/],
      ['rules:\n  - category: Food\n', /Rule 1: needs a "match"/], ['rules:\n  - match: x\n', /needs a "category"/],
      ['rules:\n  - match: { payee: a, contains: b }\n    category: Food\n', /either "payee" or "contains"/],
      ['rules:\n  - match: { payee: "123" }\n    category: Food\n', /with some letters/],
      ['rules:\n  - match: { payee: a, direction: sideways }\n    category: Food\n', /"in" or "out"/],
    ];
    for (const [text, why] of wrong) {
      expect(() => parseRules(text), text).toThrow(RulesError);
      expect(() => parseRules(text), text).toThrow(why);
    }
  });
});

describe('writing rules', () => {
  it('adds a rule for a merchant and direction, then replaces that one only', () => {
    let doc = withPayeeRule('note: mine\nrules:\n  - match: { contains: grocer }\n    category: Food\n', 'invented grocer', 'out', 'Groceries');
    doc = withPayeeRule(doc, 'invented grocer', 'in', 'Refunds');
    doc = withPayeeRule(doc, 'invented grocer', 'out', 'Snacks');
    expect(parseRules(doc)).toEqual([
      { contains: 'grocer', category: 'Food' },
      { payee: 'invented grocer', direction: 'out', category: 'Snacks' },
      { payee: 'invented grocer', direction: 'in', category: 'Refunds' },
    ]);
    expect(doc).toContain('note: mine');
    expect(parseRules(withPayeeRule('', 'x y', 'out', 'A: b # c'))).toEqual([{ payee: 'x y', direction: 'out', category: 'A: b # c' }]);
  });
  it('follows a renamed category, and says when no rule names it', () => {
    const doc = 'rules:\n  - match: a\n    category: food\n  - match: b\n    category: Other\n';
    expect(parseRules(withCategoryRenamed(doc, 'Food', 'Groceries')!).map(r => r.category)).toEqual(['Groceries', 'Other']);
    expect(withCategoryRenamed(doc, 'Rent', 'Housing')).toBeNull();
  });

  it('adds, changes in place and removes rules by what they match, folding a match written twice into one', () => {
    const doc = 'rules:\n  - match: a b c\n    category: One\n  - match: { payee: shop }\n    category: Two\n  - match: { contains: a b c }\n    category: Again\n';
    const next = withRuleChanges(doc, [
      { match: { contains: 'a b c' }, category: 'Three' }, { match: { payee: 'shop' }, category: null }, { match: { payee: 'shop', direction: 'in' }, category: 'Four' },
    ]);
    expect(parseRules(next)).toEqual([{ contains: 'a b c', category: 'Three' }, { payee: 'shop', direction: 'in', category: 'Four' }]);
    expect(sameMatch({ payee: 'x' }, { payee: 'x', direction: 'in' })).toBe(false);
    expect(sameMatch({ payee: 'x' }, { contains: 'x' })).toBe(false);
  });
});

