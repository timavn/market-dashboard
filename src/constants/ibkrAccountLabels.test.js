import { formatIbkrAccountLabel, IBKR_ACCOUNT_LABELS, parseIbkrAccountLabels } from './ibkrAccountLabels';

describe('IBKR account names', () => {
  const labels = parseIbkrAccountLabels('U11112222:Individual, U33334444:Roth IRA');

  it('names the accounts listed in the local setting, in their listed order', () => {
    expect(Object.keys(labels)).toEqual(['U11112222', 'U33334444']);
    expect(formatIbkrAccountLabel('U11112222', labels)).toBe('Individual (U11112222)');
    expect(formatIbkrAccountLabel('U33334444', labels)).toBe('Roth IRA (U33334444)');
  });

  it('falls back to the raw account id for unknown accounts', () => {
    expect(formatIbkrAccountLabel('U99999999', labels)).toBe('U99999999');
    expect(formatIbkrAccountLabel('', labels)).toBe('');
  });

  it('holds no account when the setting is missing or malformed', () => {
    expect(parseIbkrAccountLabels(undefined)).toEqual({});
    expect(parseIbkrAccountLabels('U11112222, :Individual,')).toEqual({});
    expect(IBKR_ACCOUNT_LABELS).toEqual(parseIbkrAccountLabels(process.env.REACT_APP_IBKR_ACCOUNT_LABELS));
  });
});
