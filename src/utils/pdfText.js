/**
 * Reconstructs readable lines and paragraphs from a PDF.js getTextContent() result.
 */
export function assemblePdfPageText(textContent) {
  const items = Array.isArray(textContent?.items) ? textContent.items : [];
  if (items.length === 0) return '';

  let output = '';
  let prevY = null;
  let prevEndX = null;
  let prevEndedWithEOL = false;

  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;

    const str = item.str;
    const hasTransform = Array.isArray(item.transform) && item.transform.length >= 6;
    const x = hasTransform ? item.transform[4] : null;
    const y = hasTransform ? item.transform[5] : null;
    const fontHeight = typeof item.height === 'number' && item.height > 0 ? item.height : 12;

    if (output.length > 0) {
      const yChanged = prevY !== null && y !== null && Math.abs(y - prevY) > fontHeight * 0.6;
      if (prevEndedWithEOL || yChanged) {
        if (!output.endsWith('\n')) {
          output += '\n';
        }
      } else if (
        str.length > 0 &&
        !/^\s/.test(str) &&
        !/\s$/.test(output) &&
        prevEndX !== null &&
        x !== null &&
        x - prevEndX > fontHeight * 0.25
      ) {
        output += ' ';
      }
    }

    output += str;
    if (y !== null) prevY = y;
    if (x !== null) {
      prevEndX = x + (typeof item.width === 'number' ? item.width : 0);
    }
    prevEndedWithEOL = Boolean(item.hasEOL);
  }

  return output
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Decides whether a PDF page's extracted text layer is sufficient on its own
 * or if the page appears to be scanned/image-only and should fall back to OCR.
 */
export function shouldUseOcrForPdfPage(digitalText, hasRasterImages) {
  const compact = (digitalText || '').replace(/\s+/g, '');
  if (compact.length === 0) return true;
  if (compact.length < 15 && hasRasterImages) return true;
  return false;
}
