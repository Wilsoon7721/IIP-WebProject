/** Stand-in for the document reader until the backend exists; every file reads as PO 18889's documents */
const SHEETS = [
  ['SMN230325450-CS', 230, '32.5 X 45"', 826, 1143, 5, 15, 5],
  ['SMN260250370', 260, '25 X 37"', 635, 940, 12, 12, 12],
  ['SMN310310430', 310, '31 X 43"', 787, 1092, 10, 10, 10],
  ['SMN350250370', 350, '25 X 37"', 635, 940, 8, 8, 8]
];

const line = (written, standard) => ({ written, standard });
const standard = (code, gsm, width, length, quantity) => ({ code, grade: 'NEO KNIGHT', gsm: `${gsm} g/m²`, size: `${width} x ${length} mm`, quantity: `${quantity} MT`, price: 'USD 950.00' });

const PAGE = { width: 1000, height: 1414 };
const SKEW = -1.1;
const CONFIRM_BELOW = 90;
const COLUMNS = { quantity: 520, price: 640, amount: 790 };
const rowY = (index) => 500 + index * 78;
const money = (value) => value.toLocaleString('en-SG');

/** Similar to Textract's Geometry.Polygon */
const polygon = (x, y, text, size = 18) => {
  const width = text.length * size * 0.6 + 12;
  const radians = (SKEW * Math.PI) / 180;
  const [centreX, centreY] = [PAGE.width / 2, PAGE.height / 2];
  return [[x - 6, y - size], [x - 6 + width, y - size], [x - 6 + width, y + 8], [x - 6, y + 8]].map(([px, py]) => ({
    X: (centreX + (px - centreX) * Math.cos(radians) - (py - centreY) * Math.sin(radians)) / PAGE.width,
    Y: (centreY + (px - centreX) * Math.sin(radians) + (py - centreY) * Math.cos(radians)) / PAGE.height
  }));
};

const DOUBTS = {
  'line-1-price': { word: 84.2, reason: 'Faint print' },
  'line-3-quantity': { word: 71.4, reason: 'Low confidence in this digit' },
  'line-4-amount': { word: 38.5, read: '7,6?0', reason: "Couldn't read this value, so the line's arithmetic can't be checked" }
};

const scanField = (id, label, x, y, text, expect) => {
  const doubt = DOUBTS[id];
  const confidence = Math.min(doubt?.word ?? 96 + (id.length % 4), 97.5);
  const read = doubt?.read ?? text;
  return { id, label, read, expect, confidence, reason: doubt?.reason, route: read.includes('?') ? 'enter' : confidence < CONFIRM_BELOW ? 'confirm' : 'accept', polygon: polygon(x, y, text) };
};

const SCAN = {
  page: PAGE,
  skew: SKEW,
  smudges: [{ cx: COLUMNS.amount + 34, cy: rowY(3) - 6, rx: 12, ry: 11 }],
  rules: [430, 460, rowY(3) + 40, rowY(3) + 88],
  text: [
    [70, 110, 'JAPAN PULP & PAPER (M) SDN BHD', 26, 700],
    [370, 210, 'SALES CONTRACT', 30, 700],
    [70, 290, 'BUYER: OVOL SINGAPORE', 18],
    [70, 322, 'YOUR PO NO: 18889', 18],
    [70, 450, 'DESCRIPTION', 16, 700],
    [COLUMNS.quantity, 450, 'M/TON', 16, 700],
    [COLUMNS.price, 450, 'USD/MT', 16, 700],
    [COLUMNS.amount, 450, 'AMOUNT USD', 16, 700],
    ...SHEETS.flatMap(([, gsm, , width, length, , , quantity], index) => [
      [70, rowY(index), '2/SIDE COATED ART CARD', 16],
      [70, rowY(index) + 24, `(KNIGHT) ${gsm}GSM ; ${width}X${length}MM`, 16],
      [COLUMNS.quantity, rowY(index), String(quantity), 18],
      [COLUMNS.price, rowY(index), '950', 18],
      [COLUMNS.amount, rowY(index), money(quantity * 950), 18]
    ]),
    [70, rowY(3) + 72, 'TOTAL', 18, 700],
    [COLUMNS.amount, rowY(3) + 72, '33,250', 18, 700],
    [70, 1010, 'QUANTITY: +/-10% VARIATION ALLOWED', 16],
    [70, 1040, 'PAYMENT AND PACKING: AS PER STANDARD TERMS', 16],
    [640, 1260, 'AUTHORISED SIGNATURE', 16]
  ],
  fields: [
    ...SHEETS.flatMap(([, , , , , , , quantity], index) => {
      const number = index + 1;
      const y = rowY(index);
      return [
        scanField(`line-${number}-quantity`, `Line ${number} quantity`, COLUMNS.quantity, y, String(quantity)),
        scanField(`line-${number}-price`, `Line ${number} unit price`, COLUMNS.price, y, '950'),
        scanField(`line-${number}-amount`, `Line ${number} amount`, COLUMNS.amount, y, money(quantity * 950), { value: quantity * 950, working: `${quantity} x 950` })
      ];
    }),
    scanField('total', 'Contract total', COLUMNS.amount, rowY(3) + 72, '33,250')
  ]
};

const DOCUMENTS = {
  REORDER: {
    source: 'spreadsheet',
    reference: 'PMSSRR9_RPA',
    party: 'MOORIM PAPER CO LTD',
    lines: SHEETS.map(([code, gsm, inches, width, length, quantity]) => line({ code, grade: 'NEO KNIGHT', gsm: `${gsm}GSM`, size: inches, quantity: `${quantity} MT`, price: 'USD 950' }, standard(code, gsm, width, length, quantity)))
  },
  PO: {
    source: 'text',
    reference: '18889 (Rev)',
    party: 'MOORIM PAPER CO LTD',
    lines: SHEETS.map(([code, gsm, , width, length, , quantity]) =>
      line({ code, grade: 'NEO KNIGHT', gsm: `${gsm}GSM`, size: `${width}.0 X ${length}.0MM`, quantity: `${quantity}.000 TNE`, price: 'USD 950.0000' }, standard(code, gsm, width, length, quantity))
    )
  },
  SC: {
    source: 'scan',
    scan: SCAN,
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
        if (file.size === 0) return { kind, fileName: file.name, error: "We couldn't read anything from this file. Check that it opens, then upload it again." };

        const named = file.name.match(/\b\d{5}\b/)?.[0];
        return { kind, fileName: file.name, poNumber: named ?? (poNumber || '18889'), ...DOCUMENTS[kind] };
      });
    setTimeout(() => resolve(readings), 1200);
  });
