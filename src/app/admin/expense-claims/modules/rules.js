export const TREATMENTS = {
  STANDARD: ['Standard-rated', 'GST at the rate on the receipt date'],
  ZERO_RATED: ['Zero-rated', 'No GST, such as international flights'],
  EXEMPT: ['Exempt', 'No GST, such as residential rent or financial services'],
  OUT_OF_SCOPE: ['Out of scope', 'Not a taxable supply, such as overseas purchases'],
  PARTLY: ['Partly taxable', 'Only part is taxable, so a person checks it']
};

export const SETTINGS = {
  fx_tolerance_pct: { label: 'Exchange-rate tolerance', unit: '%', min: 0, max: 20 },
  ocr_monthly_cap_usd: { label: 'Monthly paid reading limit', unit: 'US$', min: 0, max: 1000 }
};

/** A rule from a request body, or an error message */
export const readRule = (body) => {
  const claimCode = typeof body?.claimCode === 'string' ? body.claimCode.trim().toUpperCase() : '';
  const vendorPattern = typeof body?.vendorPattern === 'string' ? body.vendorPattern.trim() : '';
  const note = typeof body?.note === 'string' ? body.note.trim() : '';
  if (!claimCode && !vendorPattern) return { error: 'Give a claim code, a vendor name or both' };
  if (claimCode.length > 50 || vendorPattern.length > 255 || note.length > 500) return { error: 'One of the values is too long' };
  if (!(body?.treatment in TREATMENTS)) return { error: 'Choose a GST treatment' };

  return { rule: { claim_code: claimCode || null, vendor_pattern: vendorPattern || null, treatment: body.treatment, note: note || null } };
};
