/** Stand-in for the document reader until the backend exists; every file reads as PO 18889's documents */
const SHEETS = [
  ['SMN230325450-CS', 230, '32.5 X 45"', 826, 1143, 5, 15, 5],
  ['SMN260250370', 260, '25 X 37"', 635, 940, 12, 12, 12],
  ['SMN310310430', 310, '31 X 43"', 787, 1092, 10, 10, 10],
  ['SMN350250370', 350, '25 X 37"', 635, 940, 8, 8, 8]
];

const line = (written, standard) => ({ written, standard });
const standard = (code, gsm, width, length, quantity) => ({ code, grade: 'NEO KNIGHT', gsm: `${gsm} g/m²`, size: `${width} x ${length} mm`, quantity: `${quantity} MT`, price: 'USD 950.00' });

const DOCUMENTS = {
  REORDER: {
    reference: 'PMSSRR9_RPA',
    party: 'MOORIM PAPER CO LTD',
    lines: SHEETS.map(([code, gsm, inches, width, length, quantity]) => line({ code, grade: 'NEO KNIGHT', gsm: `${gsm}GSM`, size: inches, quantity: `${quantity} MT`, price: 'USD 950' }, standard(code, gsm, width, length, quantity)))
  },
  PO: {
    reference: '18889 (Rev)',
    party: 'MOORIM PAPER CO LTD',
    lines: SHEETS.map(([code, gsm, , width, length, , quantity]) =>
      line({ code, grade: 'NEO KNIGHT', gsm: `${gsm}GSM`, size: `${width}.0 X ${length}.0MM`, quantity: `${quantity}.000 TNE`, price: 'USD 950.0000' }, standard(code, gsm, width, length, quantity))
    )
  },
  SC: {
    reference: null,
    party: 'JAPAN PULP & PAPER (M) SDN BHD',
    lines: SHEETS.map(([code, gsm, , width, length, , , quantity]) =>
      line({ code: null, grade: '2/SIDE COATED ART CARD (KNIGHT)', gsm: `${gsm}GSM`, size: `${width}MM X ${length}MM`, quantity: `${quantity} M/TON`, price: 'USD 950' }, standard(code, gsm, width, length, quantity))
    )
  }
};

/** Resolves after a short delay like a real reader - an empty file can't be read */
export const readDocuments = (files, poNumber) =>
  new Promise((resolve) => {
    const readings = Object.entries(files)
      .filter(([, file]) => file)
      .map(([kind, file]) => {
        if (file.size === 0) return { kind, fileName: file.name, error: "We couldn't find any text in this file. If it's a scan, upload the original PDF or spreadsheet." };

        const named = file.name.match(/\b\d{5}\b/)?.[0];
        return { kind, fileName: file.name, poNumber: named ?? (poNumber || '18889'), ...DOCUMENTS[kind] };
      });
    setTimeout(() => resolve(readings), 1200);
  });
