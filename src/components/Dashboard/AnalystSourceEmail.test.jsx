import { frameEmail } from './AnalystSourceEmail';

const SENTENCE = 'Bitcoin remains bearish trade and trend, with a Risk Range upper boundary of approximately $50,000 and an Alpha Code of $56,000 / $72,000';
// The email as the server returns it: the ticker's first mention marked, the Alpha Code sentence further down.
const EMAIL = '<table><tr><td>Bearish</td><td><mark id="analyst-source-hit">BTC</mark>, SPX</td></tr></table>'
  + '<p>Oil is bullish.</p><p>Bitcoin remains bearish trade and trend, with a Risk Range upper boundary of approximately <b>$50,000</b> and an Alpha Code of $56,000&nbsp;/ $72,000.</p>';

function opened(quote) {
  const doc = document.implementation.createHTMLDocument('email');
  doc.body.innerHTML = EMAIL;
  const highlights = new Map();
  const view = { CSS: { highlights }, Highlight: function Highlight(range) { this.range = range; } };
  Object.defineProperty(doc, 'defaultView', { value: view });
  frameEmail({ contentDocument: doc, clientWidth: 600, clientHeight: 400 }, quote);
  return { doc, highlighted: highlights.get('analyst-source-quote')?.range.toString().replace(/\s+/g, ' ') || null };
}

describe('the Source email highlight', () => {
  const rect = Range.prototype.getBoundingClientRect;
  beforeAll(() => { Range.prototype.getBoundingClientRect = () => ({ top: 0 }); });
  afterAll(() => { Range.prototype.getBoundingClientRect = rect; });

  it('lands on the sentence that prints the value, not the ticker’s first mention', () => {
    const { doc, highlighted } = opened(SENTENCE);
    expect(highlighted).toBe(`${SENTENCE}.`);
    expect(doc.getElementById('analyst-source-hit')).toBeNull();
    expect(doc.querySelector('td:last-child').textContent).toBe('BTC, SPX');
  });

  it('stays on the marked ticker when no sentence is recorded or the email does not print it', () => {
    for (const quote of [undefined, 'Copper is going to nine thousand dollars per tonne by spring']) {
      const { doc, highlighted } = opened(quote);
      expect(highlighted).toBeNull();
      expect(doc.getElementById('analyst-source-hit').textContent).toBe('BTC');
    }
  });
});
