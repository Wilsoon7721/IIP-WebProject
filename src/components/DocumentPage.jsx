'use client';

export const PAGE_WIDTH = 1000;
const RENDER_PIXELS = 1400;
const MAX_PAGES = 10;

/** Loads pdf.js with its worker once */
export const loadPdf = async (blob) => {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerPort ??= new Worker(new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url), { type: 'module' });
  return pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
};

/** Draws a PDF or image blob as pages `PAGE_WIDTH` units wide */
export const renderBlob = async (blob, contentType) => {
  if (!contentType.includes('pdf')) {
    const image = URL.createObjectURL(blob);
    const size = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve({ width: element.naturalWidth, height: element.naturalHeight });
      element.onerror = reject;
      element.src = image;
    });
    return [{ image, height: PAGE_WIDTH * (size.height / size.width) }];
  }

  const pdf = await loadPdf(blob);
  const pages = [];
  for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES); number++) {
    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: RENDER_PIXELS / page.getViewport({ scale: 1 }).width });
    const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
    pages.push({ image: canvas.toDataURL('image/jpeg', 0.85), height: PAGE_WIDTH * (viewport.height / viewport.width) });
  }
  return pages;
};

/** Fetches a stored file through its `?format=json` link route and draws it */
export const renderPages = async (linkPath, flowId) => {
  const response = await fetch(`${linkPath}?format=json`, { headers: { 'x-flow-id': flowId } }).catch(() => null);
  const link = await response?.json().catch(() => null);
  if (!link?.url) throw new Error('No link');

  return renderBlob(await (await fetch(link.url)).blob(), link.contentType);
};

/** SVG points for a 0-1 polygon on a drawn page */
export const points = (polygon, page) => polygon.map(({ X, Y }) => `${X * page.width},${Y * page.height}`).join(' ');

/** A drawn page with highlights on top */
const DocumentPage = ({ page, viewBox, className, children }) => {
  return (
    <svg viewBox={viewBox ?? `0 0 ${PAGE_WIDTH} ${page.height}`} className={className} role='img' aria-label='Document page'>
      <rect x='-200' y='-200' width={PAGE_WIDTH + 400} height={page.height + 400} fill='#e7e5df' />
      <image href={page.image} width={PAGE_WIDTH} height={page.height} preserveAspectRatio='none' />
      {children}
    </svg>
  );
};

export default DocumentPage;
