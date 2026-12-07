import { MAX_OCR_FILE_BYTES, getModeLabel, getLanguageLabel } from './ocrConfig.js';
import { classifyFile } from './fileClassifier.js';
import { compressCanvasToMaxBytes } from './imageCompression.js';
import { postToOcrSpace, runImageOcr } from './ocrClient.js';
import { assemblePdfPageText, shouldUseOcrForPdfPage } from './pdfText.js';

let pdfjsPromise = null;
let mammothPromise = null;

async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
      .then(([pdfjsLib, workerModule]) => {
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;
        return pdfjsLib;
      })
      .catch((err) => {
        pdfjsPromise = null;
        throw err;
      });
  }
  return pdfjsPromise;
}

async function getMammoth() {
  if (!mammothPromise) {
    mammothPromise = import('mammoth')
      .then((mod) => mod.default || mod)
      .catch((err) => {
        mammothPromise = null;
        throw err;
      });
  }
  return mammothPromise;
}

const MAX_SCANNED_PDF_OCR_PAGES = 15;
const MAX_PDF_RENDER_DIMENSION = 2200;
const PDF_PREVIEW_MAX_WIDTH = 900;

function canvasToFile(canvas, filename, mimeType = 'image/jpeg', quality = 0.9) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to render PDF page image.'));
          return;
        }
        resolve(
          new File([blob], filename, {
            type: mimeType,
            lastModified: Date.now(),
          })
        );
      },
      mimeType,
      quality
    );
  });
}

async function renderPdfPageCanvas(page, targetMaxDim, scaleFactor = 2.0) {
  const baseViewport = page.getViewport({ scale: 1 });
  const maxBase = Math.max(baseViewport.width, baseViewport.height) || 1;
  const clampedScale = Math.min(scaleFactor, targetMaxDim / maxBase);
  const viewport = page.getViewport({ scale: Math.max(0.5, clampedScale) });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));

  await page.render({
    canvas,
    viewport,
    background: '#ffffff',
  }).promise;

  return canvas;
}

async function extractDocx(file, { onProgress, onPreviewReady }) {
  onProgress?.('Loading DOCX parser...');
  const mammoth = await getMammoth();
  onProgress?.('Reading Word document...');
  const arrayBuffer = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer });
  const cleanText = (result?.value || '').trim();

  if (!cleanText) {
    throw new Error(
      'No readable text found in this DOCX file. If it contains only embedded images, export it as a PDF or image first.'
    );
  }

  onPreviewReady?.({
    previewType: 'docx',
    previewText: cleanText.slice(0, 4000),
    pageCount: 1,
  });

  return {
    text: cleanText,
    sourceKind: 'docx',
    methodLabel: 'DOCX · Instant',
    compressionInfo: null,
    pageCount: 1,
    ocrPages: 0,
  };
}

async function extractPlainText(file, { onProgress, onPreviewReady }) {
  onProgress?.('Reading text file...');
  const raw = await file.text();
  const cleanText = raw.trim();

  if (!cleanText) {
    throw new Error('This text file appears to be empty.');
  }

  onPreviewReady?.({
    previewType: 'text',
    previewText: raw.slice(0, 4000),
    pageCount: 1,
  });

  return {
    text: cleanText,
    sourceKind: 'text',
    methodLabel: 'Plain Text · Instant',
    compressionInfo: null,
    pageCount: 1,
    ocrPages: 0,
  };
}

async function extractPdfHybrid(file, { engine, languageId, apiKey, onProgress, onPreviewReady }) {
  onProgress?.('Loading PDF engine...');
  const pdfjsLib = await getPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());

  let loadingTask;
  let pdf;
  try {
    loadingTask = pdfjsLib.getDocument({ data });
    pdf = await loadingTask.promise;
  } catch (err) {
    if (loadingTask) {
      await loadingTask.destroy().catch(() => {});
    }
    if (err?.name === 'PasswordException') {
      throw new Error('This PDF is password-protected and cannot be opened.');
    }
    throw new Error('Unable to read this PDF file. Please verify it is not corrupted.');
  }

  try {
    const totalPages = pdf.numPages;

    // Render page 1 preview thumbnail for the Source panel
    try {
      const firstPage = await pdf.getPage(1);
      try {
        const previewCanvas = await renderPdfPageCanvas(firstPage, PDF_PREVIEW_MAX_WIDTH, 1.5);
        const previewFile = await canvasToFile(previewCanvas, 'pdf-preview.png', 'image/png', 1);
        onPreviewReady?.({
          previewType: 'pdf',
          previewUrl: URL.createObjectURL(previewFile),
          pageCount: totalPages,
        });
      } finally {
        firstPage.cleanup();
      }
    } catch {
      onPreviewReady?.({
        previewType: 'pdf',
        previewUrl: null,
        pageCount: totalPages,
      });
    }

    const extractedPages = [];
    let digitalPages = 0;
    let ocrPages = 0;
    let skippedScannedPages = 0;

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      onProgress?.(
        totalPages > 1 ? `Inspecting page ${pageNum} of ${totalPages}...` : 'Inspecting PDF page...'
      );

      const page = await pdf.getPage(pageNum);
      try {
        const textContent = await page.getTextContent();
        const digitalText = assemblePdfPageText(textContent);

        let hasRasterImages = false;
        try {
          const opList = await page.getOperatorList();
          hasRasterImages = opList.fnArray.some(
            (fn) =>
              fn === pdfjsLib.OPS.paintImageXObject ||
              fn === pdfjsLib.OPS.paintInlineImageXObject ||
              fn === pdfjsLib.OPS.paintImageMaskXObject
          );
        } catch {
          hasRasterImages = false;
        }

        if (!shouldUseOcrForPdfPage(digitalText, hasRasterImages)) {
          digitalPages++;
          extractedPages.push({ pageNum, text: digitalText });
          continue;
        }

        if (ocrPages >= MAX_SCANNED_PDF_OCR_PAGES) {
          skippedScannedPages++;
          continue;
        }

        if (!apiKey) {
          throw new Error(
            'This PDF contains scanned pages requiring OCR, and API Configuration (VITE_OCR_API_KEY) is missing.'
          );
        }

        onProgress?.(
          totalPages > 1
            ? `Running OCR on scanned page ${pageNum} of ${totalPages}...`
            : 'Running OCR on scanned PDF page...'
        );

        const pageCanvas = await renderPdfPageCanvas(page, MAX_PDF_RENDER_DIMENSION, 2.0);
        let pageFile = await canvasToFile(pageCanvas, `page-${pageNum}.jpg`, 'image/jpeg', 0.9);
        if (pageFile.size > MAX_OCR_FILE_BYTES) {
          const compressed = await compressCanvasToMaxBytes(
            pageCanvas,
            pageCanvas.width,
            pageCanvas.height,
            `page-${pageNum}.jpg`,
            MAX_OCR_FILE_BYTES
          );
          pageFile = compressed.file;
        }

        const ocrResult = await postToOcrSpace({
          file: pageFile,
          engine,
          languageId,
          apiKey,
        });

        ocrPages++;
        if (ocrResult.text) {
          extractedPages.push({ pageNum, text: ocrResult.text });
        }
      } finally {
        page.cleanup();
      }
    }

    let combinedText =
      totalPages === 1
        ? extractedPages[0]?.text || ''
        : extractedPages
            .filter((p) => p.text)
            .map((p) => `--- Page ${p.pageNum} ---\n${p.text}`)
            .join('\n\n');

    if (skippedScannedPages > 0) {
      combinedText = `${combinedText}\n\n[Note: Stopped OCR after ${MAX_SCANNED_PDF_OCR_PAGES} scanned pages to protect API quota (${skippedScannedPages} scanned page(s) skipped).]`.trim();
    }

    if (!combinedText.trim()) {
      throw new Error('No readable text found in this PDF. Try switching Mode to Handwriting.');
    }

    let methodLabel = `PDF · ${totalPages} page${totalPages > 1 ? 's' : ''}`;
    if (digitalPages > 0 && ocrPages === 0) {
      methodLabel = `Digital PDF · ${totalPages} page${totalPages > 1 ? 's' : ''}`;
    } else if (digitalPages === 0 && ocrPages > 0) {
      methodLabel = `Scanned PDF · ${ocrPages} page${ocrPages > 1 ? 's' : ''} (${getModeLabel(engine)})`;
    } else if (digitalPages > 0 && ocrPages > 0) {
      methodLabel = `Hybrid PDF · ${digitalPages} digital, ${ocrPages} scanned`;
    }

    return {
      text: combinedText.trim(),
      sourceKind: 'pdf',
      methodLabel,
      compressionInfo: null,
      pageCount: totalPages,
      ocrPages,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

/**
 * Extracts text from images (via compression + OCR.space), PDFs (hybrid text layer + OCR fallback),
 * DOCX files (via mammoth), and plain-text files (directly in browser).
 */
export async function extractTextFromFile(
  file,
  { engine = '2', languageId = 'auto', apiKey, onProgress, onPreviewReady }
) {
  const kind = classifyFile(file);

  if (kind === 'legacy-doc') {
    throw new Error(
      'Legacy binary .doc files are not supported in the browser. Please save as .docx or .pdf first.'
    );
  }
  if (kind === 'unsupported') {
    throw new Error('Unsupported file format. Please upload an image, PDF, DOCX, or text file.');
  }

  if (kind === 'text') {
    return extractPlainText(file, { onProgress, onPreviewReady });
  }
  if (kind === 'docx') {
    return extractDocx(file, { onProgress, onPreviewReady });
  }
  if (kind === 'pdf') {
    return extractPdfHybrid(file, { engine, languageId, apiKey, onProgress, onPreviewReady });
  }

  // Image path
  onPreviewReady?.({
    previewType: 'image',
    previewUrl: URL.createObjectURL(file),
    pageCount: 1,
  });

  const ocrResult = await runImageOcr({
    file,
    engine,
    languageId,
    apiKey,
    onStatus: onProgress,
  });

  if (!ocrResult.text) {
    throw new Error('No readable text found. Try a clearer image or switch to Handwriting mode.');
  }

  return {
    text: ocrResult.text,
    sourceKind: 'image',
    methodLabel: `${getModeLabel(ocrResult.engine)} · ${getLanguageLabel(ocrResult.languageId)}`,
    compressionInfo: ocrResult.compressionInfo,
    pageCount: 1,
    ocrPages: 1,
  };
}
