export const SUPPORTED_FILE_ACCEPT =
  'image/*,.pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.log,.xml,.yaml,.yml';

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.tif',
  '.tiff',
  '.avif',
  '.svg',
]);

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.log',
  '.xml',
  '.yaml',
  '.yml',
]);

export function getFileExtension(name) {
  if (!name || typeof name !== 'string') return '';
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

/**
 * Classifies an uploaded/pasted File by MIME type and extension.
 */
export function classifyFile(file) {
  if (!file) return 'unsupported';
  const ext = getFileExtension(file.name);
  const mime = (file.type || '').toLowerCase();

  if (mime === 'application/pdf' || ext === '.pdf') {
    return 'pdf';
  }
  if (
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === '.docx'
  ) {
    return 'docx';
  }
  if (mime === 'application/msword' || ext === '.doc') {
    return 'legacy-doc';
  }
  if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) {
    return 'image';
  }
  if (mime.startsWith('text/') || mime === 'application/json' || TEXT_EXTENSIONS.has(ext)) {
    return 'text';
  }
  return 'unsupported';
}
