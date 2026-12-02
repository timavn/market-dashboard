'use strict';

// Files a pasted or uploaded text as an edition of the Manual Text Entry product. The text is stored once in the
// manual-uploads archive and the research Lambda then runs it through the product workflow every other product
// uses: parsed, validated, written to the research ledger, the product manifest and the daily snapshot. This Mac
// never writes those stores itself.
const crypto = require('crypto');
const { parseManualUpload } = require('./manualResearchUpload.cjs');

const PRODUCT = 'manual-text-entry';
const PREFIX = `hedgeye-uploads/manual/${PRODUCT}/`;
const FUNCTION_NAME = 'market-dashboard-hedgeye-pdf-processor-v1';
const newYorkDay = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);
const missing = error => error?.code === 'NotFound' || error?.code === 'NoSuchKey' || error?.statusCode === 404;

function createManualTextEntryFiling({ s3, lambda, bucket, enabled = () => process.env.MANUAL_TEXT_ENTRY_FILING_ENABLED === '1',
  functionName = process.env.HEDGEYE_PDF_PROCESSOR_FUNCTION_NAME || FUNCTION_NAME, now = () => new Date() }) {
  return async function fileManualText({ text, filename = null }) {
    // Prose with no product layout stays Analyst-only knowledge; it is not an edition of anything.
    const parsed = parseManualUpload(text);
    if (!parsed) return { status: 'not-a-product-layout' };
    // The Lambda build that knows this product must be live first: an older build files it as an unknown PDF.
    if (!enabled()) return { status: 'not-enabled', kind: parsed.kind, rows: parsed.rows.length };
    try {
      const body = Buffer.from(text, 'utf8');
      const sha256 = crypto.createHash('sha256').update(body).digest('hex');
      const at = now();
      const marketDate = newYorkDay(at);
      const key = `${PREFIX}${marketDate}/${sha256}.txt`;
      // The same text entered twice in a day is one edition: it keeps its first entry time, which is part of each ledger row's key.
      let publishedAt = at.toISOString();
      try {
        const stored = (await s3.headObject({ Bucket: bucket, Key: key }).promise()).Metadata?.['published-at'];
        if (!Number.isFinite(Date.parse(stored))) throw new Error('The stored entry has no entry time.');
        publishedAt = stored;
      } catch (error) {
        if (!missing(error)) throw error;
        await s3.putObject({ Bucket: bucket, Key: key, Body: body, ContentType: 'text/plain; charset=utf-8',
          Metadata: { 'content-sha256': sha256, 'report-type': PRODUCT, 'publication-date': marketDate, 'published-at': publishedAt,
            ...(filename ? { 'original-filename': encodeURIComponent(filename).slice(0, 200) } : {}) } }).promise();
      }
      const response = await lambda.invoke({ FunctionName: functionName, InvocationType: 'RequestResponse',
        Payload: JSON.stringify({ bucket, key, reportType: PRODUCT, contentSha256: sha256, publishedAt, marketDate }) }).promise();
      const payload = JSON.parse(String(response.Payload || 'null'));
      const result = payload?.results?.[0];
      if (response.FunctionError || result?.product !== PRODUCT || result.status === 'unsupported' || !Number.isInteger(result.entityEventCount)) {
        return { status: 'failed', kind: parsed.kind, sha256, error: String(payload?.errorMessage || result?.status || 'The research Lambda did not file the entry.').slice(0, 300) };
      }
      return { status: 'filed', kind: parsed.kind, sha256, marketDate: result.marketDate, entityEventCount: result.entityEventCount };
    } catch (error) {
      return { status: 'failed', kind: parsed.kind, error: String(error?.message || error).slice(0, 300) };
    }
  };
}

module.exports = { MANUAL_TEXT_ENTRY_PREFIX: PREFIX, MANUAL_TEXT_ENTRY_PRODUCT: PRODUCT, createManualTextEntryFiling };
