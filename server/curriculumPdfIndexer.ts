import {
  extractPdfSlidesFromPdfDoc,
  indexPrioritizedCurriculumFromPdfDoc,
  type IndexedCurriculumPdf,
  type PdfIndexProgressEvent,
} from '../src/utils/curriculumPdfCore.js';

export * from '../src/utils/curriculumPdfCore.js';

async function openPdfInNode(pdfBuffer: Buffer): Promise<any> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(pdfBuffer.buffer, pdfBuffer.byteOffset, pdfBuffer.byteLength);
  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: 0,
  });
  return loadingTask.promise;
}

/**
 * Wrapper Node.js para extração de slides de Material Digital (mantido para retrocompatibilidade).
 */
export async function extractPdfSlidesForMaterialDigital(
  pdfBuffer: Buffer
): Promise<Array<{ pageNumber: number; text: string }>> {
  const pdfDoc = await openPdfInNode(pdfBuffer);
  return extractPdfSlidesFromPdfDoc(pdfDoc);
}

/**
 * Wrapper Node.js para indexação do Guia do Currículo Priorizado (mantido para retrocompatibilidade).
 */
export async function indexPrioritizedCurriculumPdf(
  pdfBuffer: Buffer,
  fileName: string,
  onProgress?: (event: PdfIndexProgressEvent) => void
): Promise<IndexedCurriculumPdf> {
  const pdfDoc = await openPdfInNode(pdfBuffer);
  return indexPrioritizedCurriculumFromPdfDoc(pdfDoc, fileName, onProgress);
}
