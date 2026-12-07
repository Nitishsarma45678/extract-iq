import { MAX_OCR_FILE_BYTES } from './ocrConfig.js';

const MAX_INITIAL_DIMENSION = 2600;
const QUALITY_STEPS = [0.85, 0.75, 0.65, 0.55, 0.45];
const SCALE_STEPS = [1, 0.8, 0.65, 0.5, 0.35];

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unable to decode image. Please try a valid PNG, JPG, or WEBP file.'));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode compressed image.'));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

function buildCompressedFilename(originalName) {
  const base = (originalName || 'image').replace(/\.[^.]+$/, '');
  return `${base}-compressed.jpg`;
}

/**
 * Draws an image source onto a white-backed canvas and iteratively shrinks/re-encodes
 * until the resulting JPEG fits within maxBytes.
 */
export async function compressCanvasToMaxBytes(source, width, height, fileName, maxBytes = MAX_OCR_FILE_BYTES) {
  const initialScale =
    Math.max(width, height) > MAX_INITIAL_DIMENSION
      ? MAX_INITIAL_DIMENSION / Math.max(width, height)
      : 1;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable in this browser.');
  }

  let bestBlob = null;
  let finalWidth = Math.max(1, Math.round(width * initialScale));
  let finalHeight = Math.max(1, Math.round(height * initialScale));

  for (const stepScale of SCALE_STEPS) {
    const targetW = Math.max(1, Math.round(width * initialScale * stepScale));
    const targetH = Math.max(1, Math.round(height * initialScale * stepScale));

    canvas.width = targetW;
    canvas.height = targetH;

    // Fill transparent regions with white so dark text stays legible in JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(source, 0, 0, targetW, targetH);

    for (const quality of QUALITY_STEPS) {
      const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
      if (!bestBlob || blob.size < bestBlob.size) {
        bestBlob = blob;
        finalWidth = targetW;
        finalHeight = targetH;
      }
      if (blob.size <= maxBytes) {
        const compressedFile = new File([blob], buildCompressedFilename(fileName), {
          type: 'image/jpeg',
          lastModified: Date.now(),
        });
        return { file: compressedFile, width: targetW, height: targetH };
      }
    }
  }

  if (bestBlob && bestBlob.size <= maxBytes) {
    const compressedFile = new File([bestBlob], buildCompressedFilename(fileName), {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
    return { file: compressedFile, width: finalWidth, height: finalHeight };
  }

  throw new Error('Could not compress image under 900 KB. Please crop or resize the image manually.');
}

/**
 * Compresses an uploaded/pasted image only if its size exceeds maxBytes (default 900 KB).
 */
export async function compressImageIfNeeded(file, maxBytes = MAX_OCR_FILE_BYTES) {
  if (!file) {
    throw new Error('No image file provided.');
  }

  if (file.size <= maxBytes) {
    return {
      file,
      wasCompressed: false,
      originalBytes: file.size,
      finalBytes: file.size,
      width: null,
      height: null,
    };
  }

  const img = await loadImageElement(file);
  const rawWidth = img.naturalWidth || img.width;
  const rawHeight = img.naturalHeight || img.height;
  if (!rawWidth || !rawHeight) {
    throw new Error('Unable to determine image dimensions.');
  }

  const { file: compressedFile, width, height } = await compressCanvasToMaxBytes(
    img,
    rawWidth,
    rawHeight,
    file.name,
    maxBytes
  );

  return {
    file: compressedFile,
    wasCompressed: true,
    originalBytes: file.size,
    finalBytes: compressedFile.size,
    width,
    height,
  };
}
