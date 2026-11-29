import { describe, it, expect } from 'vitest';
import { toNorthAmericanNumber } from '../../../src/budget/bank-phones.js';
import { rememberVaultSecret, redactSecrets, forgetKnownSecrets } from '../../../src/security/redact-secrets.js';

// Numbers are from the range reserved for invented ones.
describe('toNorthAmericanNumber', () => {
  it.each(['4165550123', '(416) 555-0123', '416.555.0123', '1-416-555-0123', '+1 416 555 0123'])('reads %s', input => {
    expect(toNorthAmericanNumber(input)).toBe('+14165550123');
  });
  it.each(['', '555-0123', '41655501234', '+44 20 7946 0000', '+4165550123', '0165550123', '4161550123', '416-555-0123 ext 4', 'call me'])('refuses %j', input => {
    expect(toNorthAmericanNumber(input)).toBeNull();
  });
});

describe('a saved bank number and redaction', () => {
  it('is not remembered as a secret, which would remove the same number from everything Curia records', () => {
    forgetKnownSecrets();
    rememberVaultSecret('plaid_phone_11111111-1111-4111-8111-111111111111', '+14165550123', 'string');
    expect(redactSecrets('message from +14165550123')).toBe('message from +14165550123');
  });
});
