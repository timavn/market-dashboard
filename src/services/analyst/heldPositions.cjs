// What the book really holds in each security. An option is not shares of its underlying: one long put is a
// bearish position, never "Long 1 share". Stock decides the held side; options decide it only where no stock is held.
const symbolOf = value => ({ 'BRK-B': 'BRK.B', 'BRK B': 'BRK.B', 'BF-B': 'BF.B' }[String(value).toUpperCase()] || String(value || '').toUpperCase());
const OPTION_TYPES = new Set(['OPT', 'FOP']);
// IBKR can list a held option without its exchange, which leaves the category "other"; its security type still says option.
const isOptionPosition = position => position?.category === 'listed_option'
  || (position?.category !== 'event_contract' && OPTION_TYPES.has(String(position?.secType || '').toUpperCase()));
// "P", "PUT", or the OCC name IBKR prints ("NVDA  270319P00120000").
function optionType(position) {
  const right = String(position.right || '').trim().toUpperCase();
  if (['P', 'PUT'].includes(right)) return 'put';
  if (['C', 'CALL'].includes(right)) return 'call';
  return { P: 'put', C: 'call' }[String(position.contract || '').toUpperCase().match(/\d{6}([CP])\d{8}$/)?.[1]] || null;
}

/** The options held on one underlying. `side` is null when the legs point both ways or a leg's type is unknown. */
function heldOption(positions) {
  const legs = positions.filter(position => position.quantity).map(position => {
    const type = optionType(position);
    return { type, quantity: position.quantity, side: type ? ((position.quantity > 0) === (type === 'call') ? 'LONG' : 'SHORT') : null };
  });
  if (!legs.length) return null;
  const sides = new Set(legs.map(leg => leg.side));
  const kinds = [...new Set(legs.map(leg => `${leg.quantity > 0 ? 'Long' : 'Short'} ${leg.type || 'option'}${Math.abs(leg.quantity) === 1 ? '' : 's'}`))];
  const bought = new Set(legs.map(leg => leg.quantity > 0));
  return { side: sides.size === 1 ? legs[0].side : null, contracts: legs.reduce((sum, leg) => sum + Math.abs(leg.quantity), 0),
    label: kinds.join(', '), closeVerb: bought.size > 1 ? 'CLOSE' : legs[0].quantity > 0 ? 'SELL' : 'BUY' };
}

/** symbol → { quantity (shares, never contracts), option }. Event contracts are not holdings of a security. */
function heldPositions(positions = []) {
  const bySymbol = new Map();
  for (const position of positions || []) {
    if (position?.category === 'event_contract' || typeof position?.quantity !== 'number') continue;
    const symbol = symbolOf(position.symbol);
    const held = bySymbol.get(symbol) || { quantity: 0, options: [] };
    if (isOptionPosition(position)) held.options.push(position); else held.quantity += position.quantity;
    bySymbol.set(symbol, held);
  }
  return new Map([...bySymbol].map(([symbol, held]) => [symbol, { quantity: held.quantity, option: held.quantity ? null : heldOption(held.options) }]));
}

module.exports = { heldOption, heldPositions, isOptionPosition };
