// A next earnings date from the security record, in words. An estimate always says so: only Yahoo's own word makes one confirmed.

const dayFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: '2-digit' });
const noon = (date) => new Date(`${date}T12:00:00Z`);
const SESSION = { 'before-open': 'before the open', 'after-close': 'after the close' };

export const earningsDay = (date) => dayFormat.format(noon(date));

/** "Jan 28 after the close, estimated" */
export function earningsWhen({ date, endDate, session, estimated }) {
  const days = endDate ? `${earningsDay(date)} to ${earningsDay(endDate)}` : earningsDay(date);
  return `${[days, SESSION[session]].filter(Boolean).join(' ')}${estimated ? ', estimated' : ''}`;
}

/** Whether an option expiring that day is still alive when the company reports. */
export const reportsBeforeExpiry = ({ date, session }, expiry) => Boolean(date && expiry)
  && (date < expiry || (date === expiry && session !== 'after-close'));
