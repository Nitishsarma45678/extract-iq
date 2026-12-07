export const OCR_ENDPOINT = 'https://api.ocr.space/parse/image';

export const MAX_OCR_FILE_BYTES = 900 * 1024; // 900 KB safety margin under OCR.space 1 MB free cap

export const OCR_ENGINES = [
  {
    id: '2',
    label: 'Printed',
    shortLabel: 'Standard',
    description: 'Best for printed text, screenshots, code, and numbers',
  },
  {
    id: '3',
    label: 'Handwriting',
    shortLabel: 'Handwriting',
    description: 'Best for handwritten notes, complex layouts, and regional scripts',
  },
];

/**
 * Supported OCR languages mapped per engine so invalid engine/language pairs (E201) cannot occur.
 * Verified against OCR.space API: Engine 2 uses legacy codes (fre/ger/dut/chs/cht) and rejects
 * regional Indian codes (hin, ben, mar, tam, tel), while Engine 3 uses ISO 639-2/T codes.
 */
export const OCR_LANGUAGES = [
  { id: 'auto', label: 'Auto-Detect', e2: 'auto', e3: 'auto' },
  { id: 'eng', label: 'English', e2: 'eng', e3: 'eng' },
  { id: 'hin', label: 'Hindi', e2: null, e3: 'hin' },
  { id: 'ben', label: 'Bengali / Assamese', e2: null, e3: 'ben' },
  { id: 'mar', label: 'Marathi', e2: null, e3: 'mar' },
  { id: 'tam', label: 'Tamil', e2: null, e3: 'tam' },
  { id: 'tel', label: 'Telugu', e2: null, e3: 'tel' },
  { id: 'ara', label: 'Arabic', e2: 'ara', e3: 'ara' },
  { id: 'chs', label: 'Chinese (Simplified)', e2: 'chs', e3: 'zho' },
  { id: 'cht', label: 'Chinese (Traditional)', e2: 'cht', e3: 'zho' },
  { id: 'dut', label: 'Dutch', e2: 'dut', e3: 'nld' },
  { id: 'fre', label: 'French', e2: 'fre', e3: 'fra' },
  { id: 'ger', label: 'German', e2: 'ger', e3: 'deu' },
  { id: 'ita', label: 'Italian', e2: 'ita', e3: 'ita' },
  { id: 'jpn', label: 'Japanese', e2: 'jpn', e3: 'jpn' },
  { id: 'kor', label: 'Korean', e2: 'kor', e3: 'kor' },
  { id: 'por', label: 'Portuguese', e2: 'por', e3: 'por' },
  { id: 'rus', label: 'Russian', e2: 'rus', e3: 'rus' },
  { id: 'spa', label: 'Spanish', e2: 'spa', e3: 'spa' },
  { id: 'tur', label: 'Turkish', e2: 'tur', e3: 'tur' },
];

export function getModeLabel(engineId) {
  return engineId === '3' ? 'Handwriting' : 'Printed';
}

export function getLanguageLabel(languageId) {
  return OCR_LANGUAGES.find((item) => item.id === languageId)?.label || 'Auto-Detect';
}

/**
 * Resolves a compatible (engine, languageId, apiLanguage) tuple.
 * If an Engine-3-only language is chosen while on Engine 2, promotes engine to '3'.
 */
export function resolveOcrSelection(requestedEngine, requestedLanguageId) {
  let engine = requestedEngine === '3' ? '3' : '2';
  const lang = OCR_LANGUAGES.find((item) => item.id === requestedLanguageId) || OCR_LANGUAGES[0];
  let languageId = lang.id;
  let switchedEngine = false;
  let switchedLanguage = false;

  if (engine === '2' && !lang.e2) {
    engine = '3';
    switchedEngine = true;
  }

  const finalLang = OCR_LANGUAGES.find((item) => item.id === languageId) || OCR_LANGUAGES[0];
  const apiLanguage = engine === '3' ? finalLang.e3 : finalLang.e2;

  if (!apiLanguage) {
    languageId = 'auto';
    switchedLanguage = true;
  }

  return {
    engine,
    languageId,
    apiLanguage: apiLanguage || 'auto',
    switchedEngine,
    switchedLanguage,
  };
}

/**
 * When the user explicitly switches engine to '2', ensures an Engine-3-only language
 * falls back cleanly to 'auto' rather than bouncing the engine back to '3'.
 */
export function coerceLanguageForEngine(nextEngine, currentLanguageId) {
  const engine = nextEngine === '3' ? '3' : '2';
  const lang = OCR_LANGUAGES.find((item) => item.id === currentLanguageId) || OCR_LANGUAGES[0];
  if (engine === '2' && !lang.e2) {
    return { engine, languageId: 'auto', apiLanguage: 'auto', adjustedLanguage: true };
  }
  const apiLanguage = (engine === '3' ? lang.e3 : lang.e2) || 'auto';
  return { engine, languageId: lang.id, apiLanguage, adjustedLanguage: false };
}

/**
 * Parses OCR.space JSON output across one or more pages.
 * Accepts numbers-only, symbols, and non-Latin scripts without discarding them.
 */
export function parseOcrSpaceResponse(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('Unexpected response from OCR service.');
  }

  if (data.error) {
    throw new Error(typeof data.error === 'string' ? data.error : 'OCR service error.');
  }

  if (data.IsErroredOnProcessing) {
    const rawMsg = Array.isArray(data.ErrorMessage) ? data.ErrorMessage[0] : data.ErrorMessage;
    throw new Error(rawMsg || 'Processing error');
  }

  const results = Array.isArray(data.ParsedResults) ? data.ParsedResults : [];
  const text = results
    .map((page) => (typeof page?.ParsedText === 'string' ? page.ParsedText.trim() : ''))
    .filter(Boolean)
    .join('\n\n')
    .trim();

  return text;
}

export function formatOcrError(err) {
  if (!err) return 'Extraction failed. Please try again.';
  if (err.name === 'AbortError') {
    return 'Connection timed out. Please try a smaller image or fewer pages.';
  }
  if (err instanceof TypeError) {
    return 'Unable to reach the OCR service. Please check your connection and try again.';
  }
  return err.message || 'Extraction failed. Please try again.';
}
