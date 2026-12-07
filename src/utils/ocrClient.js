import {
  OCR_ENDPOINT,
  MAX_OCR_FILE_BYTES,
  resolveOcrSelection,
  parseOcrSpaceResponse,
} from './ocrConfig.js';
import { compressImageIfNeeded } from './imageCompression.js';

const DEFAULT_TIMEOUT_MS = 25000;

/**
 * Sends a prepared File (<= 900 KB) to OCR.space using the resolved engine and language.
 */
export async function postToOcrSpace({
  file,
  engine = '2',
  languageId = 'auto',
  apiKey,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!apiKey) {
    throw new Error('API Configuration missing. Please check Vercel environment variables.');
  }

  const resolved = resolveOcrSelection(engine, languageId);
  const formData = new FormData();
  formData.append('file', file);
  formData.append('apikey', apiKey);
  formData.append('language', resolved.apiLanguage);
  formData.append('isOverlayRequired', 'false');
  formData.append('OCREngine', resolved.engine);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(OCR_ENDPOINT, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP Error: ${response.status}`);
    }

    const data = await response.json();
    const text = parseOcrSpaceResponse(data);
    return {
      text,
      engine: resolved.engine,
      languageId: resolved.languageId,
      apiLanguage: resolved.apiLanguage,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Compresses an image file if > 900 KB and runs OCR.space extraction.
 */
export async function runImageOcr({
  file,
  engine = '2',
  languageId = 'auto',
  apiKey,
  onStatus,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!apiKey) {
    throw new Error('API Configuration missing. Please check Vercel environment variables.');
  }

  let uploadFile = file;
  let compressionInfo = {
    wasCompressed: false,
    originalBytes: file.size,
    finalBytes: file.size,
    width: null,
    height: null,
  };

  if (file.size > MAX_OCR_FILE_BYTES) {
    onStatus?.('Compressing large image (< 900 KB)...');
    compressionInfo = await compressImageIfNeeded(file, MAX_OCR_FILE_BYTES);
    uploadFile = compressionInfo.file;
  }

  onStatus?.('Running OCR Engine...');
  const result = await postToOcrSpace({
    file: uploadFile,
    engine,
    languageId,
    apiKey,
    timeoutMs,
  });

  return {
    ...result,
    compressionInfo,
  };
}
