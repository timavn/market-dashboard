/**
 * Friendly names for the IBKR account dropdown (the value stays the full account id).
 * Account numbers are private, so they live only in the local `.env`:
 * REACT_APP_IBKR_ACCOUNT_LABELS=<account id>:Individual,<account id>:Roth IRA
 */
export function parseIbkrAccountLabels(setting) {
  return Object.fromEntries(String(setting || '').split(',')
    .map((entry) => entry.split(':').map((part) => part.trim()))
    .filter(([accountId, name]) => accountId && name));
}

export const IBKR_ACCOUNT_LABELS = parseIbkrAccountLabels(process.env.REACT_APP_IBKR_ACCOUNT_LABELS);

export function formatIbkrAccountLabel(accountId, labels = IBKR_ACCOUNT_LABELS) {
  if (!accountId) return '';
  const name = labels[accountId];
  if (name) return `${name} (${accountId})`;
  return accountId;
}
