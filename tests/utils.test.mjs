import test from 'node:test';
import assert from 'node:assert/strict';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  resolveOcrSelection,
  coerceLanguageForEngine,
  parseOcrSpaceResponse,
  formatOcrError,
  OCR_LANGUAGES,
} from '../src/utils/ocrConfig.js';
import { assemblePdfPageText, shouldUseOcrForPdfPage } from '../src/utils/pdfText.js';
import { classifyFile } from '../src/utils/fileClassifier.js';
import { postToOcrSpace, runImageOcr } from '../src/utils/ocrClient.js';

/**
 * Builds a minimal valid multi-page PDF binary in memory with real PDF text streams.
 */
function createMinimalPdfBytes(pageTexts) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // 1
  const pagesId = addObj(''); // 2
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'); // 3

  const pageIds = [];
  for (const text of pageTexts) {
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const streamContent = text
      ? `BT\n/F1 14 Tf\n72 720 Td\n(${escaped}) Tj\nET`
      : '';
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream`
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, 'utf8'));
}

/**
 * Builds a minimal valid DOCX ZIP archive in memory.
 */
async function createMinimalDocxBuffer(paragraphs) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`
  );
  const bodyXml = paragraphs
    .map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`)
    .join('');
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>${bodyXml}</w:body>
    </w:document>`
  );
  return zip.generateAsync({ type: 'arraybuffer' });
}

test('resolveOcrSelection maps Engine 2 and Engine 3 language codes accurately', () => {
  assert.deepEqual(resolveOcrSelection('2', 'fre'), {
    engine: '2',
    languageId: 'fre',
    apiLanguage: 'fre',
    switchedEngine: false,
    switchedLanguage: false,
  });

  assert.deepEqual(resolveOcrSelection('3', 'fre'), {
    engine: '3',
    languageId: 'fre',
    apiLanguage: 'fra',
    switchedEngine: false,
    switchedLanguage: false,
  });

  assert.deepEqual(resolveOcrSelection('3', 'ger'), {
    engine: '3',
    languageId: 'ger',
    apiLanguage: 'deu',
    switchedEngine: false,
    switchedLanguage: false,
  });

  assert.deepEqual(resolveOcrSelection('2', 'hin'), {
    engine: '3',
    languageId: 'hin',
    apiLanguage: 'hin',
    switchedEngine: true,
    switchedLanguage: false,
  });

  assert.deepEqual(resolveOcrSelection('2', 'unknown'), {
    engine: '2',
    languageId: 'auto',
    apiLanguage: 'auto',
    switchedEngine: false,
    switchedLanguage: false,
  });

  for (const lang of OCR_LANGUAGES) {
    const res = resolveOcrSelection('3', lang.id);
    assert.ok(res.apiLanguage.length > 0);
  }
});

test('coerceLanguageForEngine falls back to auto when switching to Engine 2 on Hindi', () => {
  assert.deepEqual(coerceLanguageForEngine('2', 'hin'), {
    engine: '2',
    languageId: 'auto',
    apiLanguage: 'auto',
    adjustedLanguage: true,
  });

  assert.deepEqual(coerceLanguageForEngine('2', 'eng'), {
    engine: '2',
    languageId: 'eng',
    apiLanguage: 'eng',
    adjustedLanguage: false,
  });
});

test('parseOcrSpaceResponse keeps numbers-only, symbols, and non-Latin text', () => {
  assert.equal(
    parseOcrSpaceResponse({
      IsErroredOnProcessing: false,
      ParsedResults: [{ ParsedText: '  482910  ' }],
    }),
    '482910'
  );

  assert.equal(
    parseOcrSpaceResponse({
      IsErroredOnProcessing: false,
      ParsedResults: [{ ParsedText: '+91-98765-43210' }],
    }),
    '+91-98765-43210'
  );

  assert.equal(
    parseOcrSpaceResponse({
      IsErroredOnProcessing: false,
      ParsedResults: [{ ParsedText: 'नमस्ते 123' }],
    }),
    'नमस्ते 123'
  );

  assert.equal(
    parseOcrSpaceResponse({
      IsErroredOnProcessing: false,
      ParsedResults: [{ ParsedText: '   ' }],
    }),
    ''
  );

  assert.throws(
    () =>
      parseOcrSpaceResponse({
        IsErroredOnProcessing: true,
        ErrorMessage: ['E201: Value for parameter language is invalid'],
      }),
    /E201/
  );
});

test('formatOcrError preserves real messages and handles AbortError/TypeError', () => {
  const abortErr = new Error('aborted');
  abortErr.name = 'AbortError';
  assert.match(formatOcrError(abortErr), /timed out/i);
  assert.match(formatOcrError(new TypeError('Failed to fetch')), /Unable to reach/i);
  assert.equal(formatOcrError(new Error('HTTP Error: 403')), 'HTTP Error: 403');
});

test('classifyFile identifies images, PDFs, DOCX, legacy DOC, text files, and unsupported', () => {
  assert.equal(classifyFile({ name: 'shot.png', type: 'image/png' }), 'image');
  assert.equal(classifyFile({ name: 'photo.JPG', type: '' }), 'image');
  assert.equal(classifyFile({ name: 'report.pdf', type: 'application/pdf' }), 'pdf');
  assert.equal(classifyFile({ name: 'report.pdf', type: '' }), 'pdf');
  assert.equal(
    classifyFile({
      name: 'resume.docx',
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }),
    'docx'
  );
  assert.equal(classifyFile({ name: 'resume.docx', type: 'application/octet-stream' }), 'docx');
  assert.equal(classifyFile({ name: 'old.doc', type: 'application/msword' }), 'legacy-doc');
  assert.equal(classifyFile({ name: 'notes.md', type: '' }), 'text');
  assert.equal(classifyFile({ name: 'data.csv', type: 'text/csv' }), 'text');
  assert.equal(classifyFile({ name: 'config.json', type: 'application/json' }), 'text');
  assert.equal(classifyFile({ name: 'archive.zip', type: 'application/zip' }), 'unsupported');
});

test('assemblePdfPageText and pdfjs-dist extract text from a real multi-page digital PDF', async () => {
  const pdfBytes = createMinimalPdfBytes([
    'ExtractIQ Digital Page 1 - Code 987654',
    'Second Page Content 2026',
    '',
  ]);
  const loadingTask = pdfjsLib.getDocument({ data: pdfBytes, useSystemFonts: true });
  const doc = await loadingTask.promise;
  try {
    assert.equal(doc.numPages, 3);
    const p1 = await doc.getPage(1);
    const p1Text = assemblePdfPageText(await p1.getTextContent());
    assert.equal(p1Text, 'ExtractIQ Digital Page 1 - Code 987654');
    assert.equal(shouldUseOcrForPdfPage(p1Text, false), false);

    const p2 = await doc.getPage(2);
    const p2Text = assemblePdfPageText(await p2.getTextContent());
    assert.equal(p2Text, 'Second Page Content 2026');

    const p3 = await doc.getPage(3);
    const p3Text = assemblePdfPageText(await p3.getTextContent());
    assert.equal(p3Text, '');
    assert.equal(shouldUseOcrForPdfPage(p3Text, false), true);
  } finally {
    await loadingTask.destroy();
  }
});

test('mammoth extracts clean raw text from a real DOCX archive', async () => {
  const buffer = await createMinimalDocxBuffer([
    'ExtractIQ DOCX Heading',
    'Invoice #4421 Amount: 1299.50',
  ]);
  const res = await mammoth.extractRawText({ buffer: Buffer.from(buffer) });
  assert.match(res.value, /ExtractIQ DOCX Heading/);
  assert.match(res.value, /Invoice #4421 Amount: 1299\.50/);
});

test('postToOcrSpace and runImageOcr send resolved engine/language and handle missing key', async () => {
  await assert.rejects(
    () =>
      runImageOcr({
        file: new File(['abc'], 'otp.png', { type: 'image/png' }),
        apiKey: '',
      }),
    /API Configuration missing/i
  );

  const originalFetch = globalThis.fetch;
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url, body: init.body });
    return {
      ok: true,
      json: async () => ({
        IsErroredOnProcessing: false,
        ParsedResults: [{ ParsedText: '849201' }],
      }),
    };
  };

  try {
    const res = await postToOcrSpace({
      file: new File(['fake-png'], 'otp.png', { type: 'image/png' }),
      engine: '3',
      languageId: 'fre',
      apiKey: 'test-key-123',
    });

    assert.equal(res.text, '849201');
    assert.equal(res.engine, '3');
    assert.equal(res.apiLanguage, 'fra');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, 'https://api.ocr.space/parse/image');
    assert.equal(captured[0].body.get('OCREngine'), '3');
    assert.equal(captured[0].body.get('language'), 'fra');
    assert.equal(captured[0].body.get('apikey'), 'test-key-123');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
