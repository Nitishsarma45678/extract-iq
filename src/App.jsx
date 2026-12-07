import { useState, useRef, useEffect, useCallback } from 'react';
import {
  OCR_ENGINES,
  OCR_LANGUAGES,
  resolveOcrSelection,
  coerceLanguageForEngine,
  formatOcrError,
} from './utils/ocrConfig.js';
import { SUPPORTED_FILE_ACCEPT, classifyFile } from './utils/fileClassifier.js';
import { extractTextFromFile } from './utils/documentExtractor.js';

function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

function buildClipboardFilename(file) {
  if (file.name && file.name !== 'image.png') return file.name;
  const ext = (file.type?.split('/')[1] || 'png').replace('jpeg', 'jpg');
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  return `clipboard-${stamp}.${ext}`;
}

function getTextStats(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) return { words: 0, chars: 0 };
  const words = trimmed.split(/\s+/).length;
  return { words, chars: text.length };
}

function App() {
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const [ocrEngine, setOcrEngine] = useState('2');
  const [ocrLanguage, setOcrLanguage] = useState('auto');
  const [modeHint, setModeHint] = useState('');

  const [activeFile, setActiveFile] = useState(null);
  const [preview, setPreview] = useState(null); // { type, url, text, pageCount }
  const [fileDetails, setFileDetails] = useState({ name: '', size: '', kind: '' });
  const [extractionMeta, setExtractionMeta] = useState(null);
  const [lastRunSettings, setLastRunSettings] = useState(null); // { engine, languageId }

  const [extractedText, setExtractedText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState('Extracting text...');
  const [isCopied, setIsCopied] = useState(false);
  const [error, setError] = useState(null);

  const fileInputRef = useRef(null);
  const outputRef = useRef(null);
  const previewUrlRef = useRef(null);
  const activeRunIdRef = useRef(0);

  const revokePreviewUrl = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => revokePreviewUrl();
  }, [revokePreviewUrl]);

  useEffect(() => {
    if (!modeHint) return undefined;
    const timer = setTimeout(() => setModeHint(''), 5000);
    return () => clearTimeout(timer);
  }, [modeHint]);

  useEffect(() => {
    if (!isLoading && extractedText && outputRef.current && window.innerWidth < 1024) {
      outputRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [isLoading, extractedText]);

  const processFile = useCallback(
    async (file, overrideEngine = ocrEngine, overrideLanguage = ocrLanguage) => {
      if (!file) return;

      const runId = ++activeRunIdRef.current;
      const kind = classifyFile(file);

      revokePreviewUrl();
      setActiveFile(file);
      setFileDetails({
        name: file.name || 'Untitled file',
        size: formatFileSize(file.size),
        kind,
      });
      setPreview(null);
      setExtractionMeta(null);
      setLastRunSettings({ engine: overrideEngine, languageId: overrideLanguage });
      setExtractedText('');
      setIsCopied(false);
      setError(null);
      setIsLoading(true);
      setLoadingStatus('Preparing file...');

      const apiKey = import.meta.env.VITE_OCR_API_KEY;

      try {
        const result = await extractTextFromFile(file, {
          engine: overrideEngine,
          languageId: overrideLanguage,
          apiKey,
          onProgress: (status) => {
            if (activeRunIdRef.current === runId && status) {
              setLoadingStatus(status);
            }
          },
          onPreviewReady: (nextPreview) => {
            if (activeRunIdRef.current !== runId) {
              if (nextPreview?.previewUrl) URL.revokeObjectURL(nextPreview.previewUrl);
              return;
            }
            revokePreviewUrl();
            if (nextPreview?.previewUrl) {
              previewUrlRef.current = nextPreview.previewUrl;
            }
            setPreview({
              type: nextPreview.previewType,
              url: nextPreview.previewUrl || null,
              text: nextPreview.previewText || '',
              pageCount: nextPreview.pageCount || 1,
            });
          },
        });

        if (activeRunIdRef.current !== runId) return;

        setExtractedText(result.text);
        setExtractionMeta({
          methodLabel: result.methodLabel,
          compressionInfo: result.compressionInfo,
          pageCount: result.pageCount,
          ocrPages: result.ocrPages,
        });
      } catch (err) {
        if (activeRunIdRef.current !== runId) return;
        console.error('Extraction Error:', err);
        setError(formatOcrError(err));
      } finally {
        if (activeRunIdRef.current === runId) {
          setIsLoading(false);
        }
      }
    },
    [ocrEngine, ocrLanguage, revokePreviewUrl]
  );

  // Global Ctrl+V clipboard paste listener for screenshots and copied files
  useEffect(() => {
    const handlePaste = (e) => {
      if (isLoading) return;
      const items = Array.from(e.clipboardData?.items || []);
      const filesFromItems = items
        .filter((item) => item.kind === 'file')
        .map((item) => item.getAsFile())
        .filter(Boolean);

      const candidates =
        filesFromItems.length > 0
          ? filesFromItems
          : Array.from(e.clipboardData?.files || []);

      const supported = candidates.find((candidate) => classifyFile(candidate) !== 'unsupported');
      if (!supported) return;

      e.preventDefault();
      const normalizedFile =
        classifyFile(supported) === 'image' && (!supported.name || supported.name === 'image.png')
          ? new File([supported], buildClipboardFilename(supported), {
              type: supported.type || 'image/png',
              lastModified: Date.now(),
            })
          : supported;

      processFile(normalizedFile);
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [isLoading, processFile]);

  const handleEngineChange = (nextEngine) => {
    const coerced = coerceLanguageForEngine(nextEngine, ocrLanguage);
    setOcrEngine(coerced.engine);
    setOcrLanguage(coerced.languageId);
    setModeHint(
      coerced.adjustedLanguage
        ? 'Switched language to Auto-Detect for Printed mode.'
        : ''
    );
  };

  const handleLanguageChange = (nextLanguageId) => {
    const resolved = resolveOcrSelection(ocrEngine, nextLanguageId);
    const selectedLang = OCR_LANGUAGES.find((item) => item.id === nextLanguageId);
    setOcrEngine(resolved.engine);
    setOcrLanguage(resolved.languageId);
    setModeHint(
      resolved.switchedEngine
        ? `Switched to Handwriting mode for ${selectedLang?.label || 'this language'}.`
        : ''
    );
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (isLoading) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      processFile(file);
    }
  };

  const handleFileChange = (e) => {
    const file = e.target?.files?.[0];
    if (file) {
      processFile(file);
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleCopy = async () => {
    if (!extractedText) return;
    try {
      await navigator.clipboard.writeText(extractedText);
      setIsCopied(true);
      if (navigator.vibrate) {
        navigator.vibrate(50);
      }
      setTimeout(() => setIsCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy text:', err);
    }
  };

  const handleDownloadTxt = () => {
    if (!extractedText) return;
    const baseName = (fileDetails.name || 'extracted').replace(/\.[^.]+$/, '');
    const blob = new Blob([extractedText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${baseName}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleReset = () => {
    activeRunIdRef.current++;
    revokePreviewUrl();
    setActiveFile(null);
    setPreview(null);
    setFileDetails({ name: '', size: '', kind: '' });
    setExtractionMeta(null);
    setLastRunSettings(null);
    setExtractedText('');
    setIsCopied(false);
    setError(null);
    setIsLoading(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (window.innerWidth < 1024) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const hasSource = Boolean(activeFile);
  const canRerunOcr =
    Boolean(activeFile) &&
    !isLoading &&
    (fileDetails.kind === 'image' || fileDetails.kind === 'pdf');

  const settingsChanged =
    canRerunOcr &&
    lastRunSettings &&
    (lastRunSettings.engine !== ocrEngine || lastRunSettings.languageId !== ocrLanguage);

  const stats = getTextStats(extractedText);

  return (
    <div className={isDarkMode ? 'dark' : ''}>
      <div className="flex flex-col min-h-screen bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-slate-100 font-sans selection:bg-indigo-500/30 transition-colors duration-300">
        <header className="border-b border-slate-200 dark:border-slate-800/60 bg-white/50 dark:bg-[#0B0F19]/50 backdrop-blur-xl sticky top-0 z-50 flex-shrink-0">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shadow-lg shadow-indigo-600/20">
                <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
              </div>
              <span className="font-bold text-lg tracking-tight">
                Extract<span className="text-indigo-600 dark:text-indigo-400">IQ</span>
              </span>
            </div>

            <div className="flex items-center gap-3">
              {hasSource && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="flex items-center gap-1.5 px-3 py-1.5 md:px-4 md:py-2 text-xs md:text-sm font-semibold text-white bg-red-500 hover:bg-red-600 dark:bg-red-500/20 dark:text-red-400 dark:hover:bg-red-500/30 dark:border dark:border-red-500/30 rounded-lg transition-all active:scale-95 shadow-sm cursor-pointer"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                  <span className="hidden sm:inline">Clear Workspace</span>
                  <span className="sm:hidden">Clear</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsDarkMode(!isDarkMode)}
                className="p-2.5 rounded-xl bg-white dark:bg-[#111520] text-indigo-600 dark:text-indigo-400 border-2 border-indigo-600 dark:border-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-all duration-200 active:scale-95 shadow-sm cursor-pointer"
                aria-label="Toggle Dark Mode"
              >
                {isDarkMode ? (
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                  </svg>
                )}
              </button>
            </div>
          </div>
        </header>

        <main className="flex-grow max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-10">
          <div className="mb-6 lg:mb-8 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <h1 className="text-2xl lg:text-3xl font-bold tracking-tight mb-1">Workspace</h1>
              <p className="text-slate-500 dark:text-slate-400 text-sm">
                Drop a file, browse, or press{' '}
                <kbd className="px-1.5 py-0.5 text-xs font-semibold bg-slate-200/80 dark:bg-slate-800 rounded">
                  Ctrl+V
                </kbd>{' '}
                to extract text.
              </p>
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 flex-shrink-0">
              {/* Segmented Recognition Mode Toggle */}
              <div
                role="group"
                aria-label="Recognition mode"
                className="inline-flex items-center p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80"
              >
                {OCR_ENGINES.map((mode) => {
                  const isActive = ocrEngine === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      title={mode.description}
                      aria-pressed={isActive}
                      disabled={isLoading}
                      onClick={() => handleEngineChange(mode.id)}
                      className={`px-3 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition-all cursor-pointer disabled:opacity-60 ${
                        isActive
                          ? 'bg-white dark:bg-[#111520] text-indigo-600 dark:text-indigo-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {mode.label}
                    </button>
                  );
                })}
              </div>

              {/* Language Selector */}
              <div className="flex items-center gap-1.5 bg-white dark:bg-[#111520] border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 shadow-sm">
                <svg
                  aria-hidden="true"
                  className="w-4 h-4 text-slate-400 dark:text-slate-500 flex-shrink-0"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129"
                  />
                </svg>
                <select
                  id="ocr-language-select"
                  aria-label="Document language"
                  value={ocrLanguage}
                  onChange={(e) => handleLanguageChange(e.target.value)}
                  disabled={isLoading}
                  className="bg-transparent text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 outline-none cursor-pointer disabled:opacity-60"
                >
                  {OCR_LANGUAGES.map((lang) => (
                    <option key={lang.id} value={lang.id} className="bg-white dark:bg-[#111520]">
                      {lang.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {modeHint && (
            <div className="mb-4 flex items-center justify-between gap-2 text-xs text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/20 rounded-xl px-3.5 py-2">
              <span>{modeHint}</span>
              <button
                type="button"
                onClick={() => setModeHint('')}
                className="text-indigo-500 hover:text-indigo-700 dark:hover:text-indigo-200 font-semibold cursor-pointer"
                aria-label="Dismiss notice"
              >
                ×
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8">
            {/* Source Panel */}
            <div
              className={`flex flex-col bg-white dark:bg-[#111520] rounded-2xl border transition-all duration-500 overflow-hidden ${
                hasSource
                  ? 'border-[#4f39f6] shadow-[0_0_20px_rgba(79,57,246,0.3)]'
                  : 'border-[#4f39f6]/30 shadow-sm'
              }`}
            >
              <div className="px-5 py-3 lg:px-6 lg:py-4 border-b border-slate-200 dark:border-slate-800/60 flex justify-between items-center gap-2 bg-slate-50/50 dark:bg-transparent">
                <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                  Source Document
                </h2>

                {fileDetails.name && (
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-400 bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-700 px-2.5 py-1 rounded-md shadow-sm max-w-[65%] z-10">
                    <span className="truncate">{fileDetails.name}</span>
                    <span className="text-slate-300 dark:text-slate-600 flex-shrink-0">•</span>
                    <span className="flex-shrink-0">{fileDetails.size}</span>
                    {extractionMeta?.compressionInfo?.wasCompressed && (
                      <>
                        <span className="text-slate-300 dark:text-slate-600 flex-shrink-0">→</span>
                        <span className="flex-shrink-0 text-emerald-600 dark:text-emerald-400 font-semibold">
                          {formatFileSize(extractionMeta.compressionInfo.finalBytes)}
                        </span>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="p-4 lg:p-6 flex-1 flex flex-col relative">
                <div
                  className={`relative flex-1 rounded-xl border-2 border-dashed flex flex-col items-center justify-center text-center cursor-pointer transition-all duration-200 min-h-[260px] lg:min-h-[360px] overflow-hidden group
                    ${isDragging ? 'border-indigo-500 bg-indigo-50/50 dark:bg-indigo-500/10' : 'border-slate-300 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-500 hover:bg-slate-50 dark:hover:bg-slate-800/30'}
                    ${hasSource ? 'border-none p-0 bg-slate-100 dark:bg-[#0B0F19]' : ''}`}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  onClick={!hasSource ? () => fileInputRef.current?.click() : undefined}
                >
                  <input
                    id="source-file-input"
                    name="source-file"
                    type="file"
                    className="hidden"
                    ref={fileInputRef}
                    onChange={handleFileChange}
                    accept={SUPPORTED_FILE_ACCEPT}
                  />

                  {hasSource ? (
                    <div className="relative w-full h-full flex items-center justify-center group p-2">
                      {preview?.url ? (
                        <div className="relative flex flex-col items-center justify-center w-full h-full">
                          <img
                            src={preview.url}
                            alt="Source preview"
                            className="max-h-[240px] lg:max-h-[400px] object-contain rounded-lg relative z-0"
                          />
                          {preview.type === 'pdf' && preview.pageCount > 1 && (
                            <span className="mt-2 text-xs font-medium px-2.5 py-0.5 rounded-full bg-slate-200/90 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                              Preview: Page 1 of {preview.pageCount}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="w-full h-full max-h-[360px] flex flex-col items-start text-left p-4 rounded-lg bg-white dark:bg-[#111520] border border-slate-200 dark:border-slate-800 overflow-y-auto">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide rounded bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300">
                              {fileDetails.kind || 'file'}
                            </span>
                            {preview?.pageCount > 1 && (
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                {preview.pageCount} pages
                              </span>
                            )}
                          </div>
                          <pre className="w-full whitespace-pre-wrap break-words font-mono text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            {preview?.text || 'Processing document...'}
                          </pre>
                        </div>
                      )}

                      {isLoading && (
                        <div className="absolute inset-0 z-30 pointer-events-none overflow-hidden rounded-xl bg-indigo-900/5 dark:bg-black/20 mix-blend-multiply dark:mix-blend-normal">
                          <div
                            className="absolute left-0 right-0 h-[2px] bg-[#4f39f6] shadow-[0_0_15px_3px_#4f39f6]"
                            style={{ animation: 'scan 2s ease-in-out infinite' }}
                          >
                            <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-b from-[#4f39f6]/20 to-transparent"></div>
                          </div>
                        </div>
                      )}

                      {!isLoading && (
                        <div
                          className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer z-20 rounded-xl"
                          onClick={(e) => {
                            e.stopPropagation();
                            fileInputRef.current?.click();
                          }}
                        >
                          <span className="px-4 py-2 rounded-lg bg-white/10 text-white font-medium text-sm border border-white/20 backdrop-blur-md">
                            Click to swap or press Ctrl+V
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="px-4 py-6 lg:px-6 lg:py-8 flex flex-col items-center">
                      <div className="w-10 h-10 lg:w-12 lg:h-12 rounded-full bg-indigo-50 dark:bg-indigo-500/10 flex items-center justify-center mb-3 lg:mb-4 text-indigo-600 dark:text-indigo-400 group-hover:scale-110 transition-transform">
                        <svg className="w-5 h-5 lg:w-6 lg:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                        </svg>
                      </div>
                      <p className="text-slate-700 dark:text-slate-300 font-medium text-sm mb-2">
                        Upload, drag & drop, or paste (Ctrl+V)
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800">Images</span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800">PDF</span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800">DOCX</span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800">TXT / MD / CSV</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Output Panel */}
            <div
              ref={outputRef}
              className={`flex flex-col bg-white dark:bg-[#111520] rounded-2xl border transition-all duration-500 overflow-hidden h-full min-h-[350px] lg:min-h-[420px] scroll-mt-20 ${
                extractedText
                  ? 'border-[#4f39f6] shadow-[0_0_20px_rgba(79,57,246,0.3)]'
                  : 'border-[#4f39f6]/30 shadow-sm'
              }`}
            >
              <div className="px-5 py-3 lg:px-6 lg:py-4 border-b border-slate-200 dark:border-slate-800/60 flex justify-between items-center gap-2 bg-slate-50/50 dark:bg-transparent z-20">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 flex-shrink-0 rounded-full ${extractedText ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-700'}`}></span>
                  <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-300">Output</h2>
                  {extractionMeta?.methodLabel && (
                    <span className="hidden sm:inline-block truncate text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                      {extractionMeta.methodLabel}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-shrink-0">
                  {canRerunOcr && (
                    <button
                      type="button"
                      onClick={() => processFile(activeFile)}
                      title="Re-run extraction with current Mode & Language"
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 lg:px-3 lg:py-2 text-xs lg:text-sm font-semibold rounded-lg border transition-all active:scale-95 cursor-pointer ${
                        settingsChanged
                          ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-400 dark:border-indigo-500/50 shadow-sm'
                          : 'bg-white dark:bg-[#0B0F19] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <svg className="w-3.5 h-3.5 lg:w-4 lg:h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                      </svg>
                      <span>Re-extract</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleCopy}
                    disabled={!extractedText || isLoading}
                    className={`flex items-center gap-2 px-3 py-1.5 lg:px-4 lg:py-2 text-xs lg:text-sm font-semibold rounded-lg transition-all active:scale-95 shadow-sm flex-shrink-0 ${
                      !extractedText || isLoading
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                        : isCopied
                        ? 'bg-emerald-500 text-white shadow-emerald-500/20 cursor-pointer'
                        : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-indigo-600/20 cursor-pointer'
                    }`}
                  >
                    {isCopied ? (
                      <>
                        <svg className="w-3.5 h-3.5 lg:w-4 lg:h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
                        </svg>
                        Copied
                      </>
                    ) : (
                      <>
                        <svg className="w-3.5 h-3.5 lg:w-4 lg:h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                        </svg>
                        Copy Text
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="relative flex-1 bg-slate-50/50 dark:bg-[#0B0F19]/50 flex flex-col">
                {isLoading && (
                  <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-white/80 dark:bg-[#111520]/80 backdrop-blur-sm p-4 text-center">
                    <div className="w-8 h-8 border-2 border-indigo-200 dark:border-indigo-900 border-t-indigo-600 dark:border-t-indigo-500 rounded-full animate-spin mb-4"></div>
                    <p className="text-sm font-medium text-slate-600 dark:text-slate-400 animate-pulse">
                      {loadingStatus}
                    </p>
                  </div>
                )}

                {error && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center p-6 text-center">
                    <div className="bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20 rounded-xl p-5 flex items-center gap-4 max-w-sm shadow-xl shadow-red-500/5">
                      <div className="flex-shrink-0 w-10 h-10 rounded-full bg-red-100 dark:bg-red-500/20 flex items-center justify-center">
                        <svg className="w-5 h-5 text-red-600 dark:text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                      </div>
                      <div className="text-left">
                        <h3 className="text-sm font-bold text-red-900 dark:text-red-400 leading-none">Extraction Failed</h3>
                        <p className="text-xs text-red-700 dark:text-red-500/90 mt-1.5 leading-relaxed">{error}</p>
                      </div>
                    </div>
                  </div>
                )}

                {!extractedText && !isLoading && !error && (
                  <div className="absolute inset-0 z-0 flex flex-col items-center justify-center p-6 text-center pointer-events-none">
                    <div className="relative mb-4">
                      <svg className="w-16 h-16 lg:w-20 lg:h-20 text-slate-200 dark:text-slate-800" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                      </svg>
                      <svg className="w-8 h-8 lg:w-10 lg:h-10 text-indigo-400 dark:text-indigo-600 absolute -bottom-2 -right-2 drop-shadow-sm" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                        <circle cx="10" cy="10" r="6" strokeWidth="2" className="text-indigo-200 dark:text-indigo-900/50" fill="currentColor" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6" />
                      </svg>
                    </div>
                    <p className="text-slate-400 dark:text-slate-600 font-medium text-sm">Awaiting extraction...</p>
                  </div>
                )}

                <textarea
                  id="extracted-text-output"
                  name="extracted-text-output"
                  aria-label="Extracted text output"
                  className="flex-1 w-full p-4 lg:p-6 bg-transparent border-none focus:ring-0 resize-none outline-none text-slate-700 dark:text-slate-300 font-mono text-sm leading-relaxed z-10 relative"
                  placeholder=""
                  value={extractedText}
                  onChange={(e) => setExtractedText(e.target.value)}
                  spellCheck="false"
                />

                {extractedText && !isLoading && (
                  <div className="px-4 py-2 lg:px-6 border-t border-slate-200/70 dark:border-slate-800/60 bg-white/70 dark:bg-[#111520]/70 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 z-10">
                    <span>
                      {stats.words} {stats.words === 1 ? 'word' : 'words'} · {stats.chars} {stats.chars === 1 ? 'char' : 'chars'}
                    </span>
                    <button
                      type="button"
                      onClick={handleDownloadTxt}
                      className="inline-flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                      Download .txt
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </main>

        <footer className="mt-auto border-t border-slate-200 dark:border-slate-800/60 bg-slate-50 dark:bg-[#0B0F19] py-6 lg:py-8">
          <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              © {new Date().getFullYear()} ExtractIQ. All rights reserved.
            </p>

            <div className="flex items-center gap-6">
              <a
                href="https://github.com/Nitishsarma45678/extract-iq"
                target="_blank"
                rel="noreferrer"
                className="text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-[#4f39f6] dark:hover:text-[#4f39f6] transition-colors"
              >
                GitHub
              </a>
              <a
                href="#"
                target="_blank"
                rel="noreferrer"
                className="text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-[#4f39f6] dark:hover:text-[#4f39f6] transition-colors"
              >
                Portfolio
              </a>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default App;
