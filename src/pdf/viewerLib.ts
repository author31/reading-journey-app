// Order matters: the core library must be on globalThis before the viewer module runs.
import './pdfjs';
export { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
