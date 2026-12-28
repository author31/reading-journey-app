import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
// pdf_viewer.mjs reads the core library from this global.
(globalThis as any).pdfjsLib = pdfjsLib;

export { pdfjsLib };

export const PDF_ASSETS = {
  cMapUrl: '/pdfjs-assets/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs-assets/standard_fonts/',
  wasmUrl: '/pdfjs-assets/wasm/',
  iccUrl: '/pdfjs-assets/iccs/',
};
