import { useState, useCallback } from 'react';
import { logger } from '../services/logger.service';
import { aiJson } from '../services/aiResponsesClient';

export interface DocumentSummary {
  summary: string;
  keyPoints: string[];
  sentiment: 'positive' | 'neutral' | 'negative';
  confidence: number;
  model: string;
  wordCount: number;
  processingTime: number;
}

interface DocumentSummarizationState {
  isSummarizing: boolean;
  error: string | null;
  summaries: Map<string, DocumentSummary>;
}

interface SummaryContext {
  contactName?: string;
  companyName?: string;
}

interface RawSummary {
  summary: string;
  keyPoints: string[];
  sentiment: 'positive' | 'neutral' | 'negative';
  confidence: number;
}

// Netlify functions accept ~6MB request bodies; base64 adds ~33%.
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_CHARS = 120_000;

const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'keyPoints', 'sentiment', 'confidence'],
  properties: {
    summary: { type: 'string' },
    keyPoints: { type: 'array', items: { type: 'string' } },
    sentiment: { type: 'string', enum: ['positive', 'neutral', 'negative'] },
    confidence: { type: 'number' },
  },
} as const;

const SYSTEM_PROMPT = `You summarize business documents attached to a CRM contact record.
Return a 2-4 sentence summary, 3-6 key points (decisions, requirements, dates, amounts, commitments), the overall sentiment, and your confidence (0-100) that the summary is accurate.
Only use what is in the document. If the document is unreadable or empty, say so in the summary and use confidence 0.`;

const readAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read the file'));
    reader.readAsDataURL(file);
  });

const readAsText = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read the text file'));
    reader.readAsText(file);
  });

const countWords = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);

export const useDocumentSummarization = () => {
  const [state, setState] = useState<DocumentSummarizationState>({
    isSummarizing: false,
    error: null,
    summaries: new Map(),
  });

  const finish = useCallback((fileId: string, summary: DocumentSummary) => {
    setState((prev) => ({
      ...prev,
      isSummarizing: false,
      summaries: new Map(prev.summaries).set(fileId, summary),
    }));
  }, []);

  const fail = useCallback((message: string) => {
    setState((prev) => ({ ...prev, isSummarizing: false, error: message }));
  }, []);

  /** Plain text extraction. Only text files are read locally; PDFs and images go to the model directly. */
  const extractTextFromFile = useCallback(async (file: File): Promise<string> => {
    if (file.type === 'text/plain') return readAsText(file);
    throw new Error(`Text extraction is not available for ${file.type || 'this file type'}.`);
  }, []);

  const runSummary = useCallback(async (
    fileId: string,
    fileName: string,
    content: Array<Record<string, unknown>>,
    wordCount: number,
    context?: SummaryContext
  ): Promise<DocumentSummary> => {
    const startTime = Date.now();
    const result = await aiJson<RawSummary>({
      task: 'summary',
      instructions: SYSTEM_PROMPT,
      input: [
        {
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: `Summarize the attached document "${fileName}".${context?.contactName ? ` It is associated with the contact ${context.contactName}${context.companyName ? ` at ${context.companyName}` : ''}.` : ''}`,
            },
            ...content,
          ],
        },
      ],
      schemaName: 'document_summary',
      schema: SUMMARY_SCHEMA as unknown as Record<string, unknown>,
      maxOutputTokens: 4000,
    });

    const summary: DocumentSummary = {
      summary: result.summary,
      keyPoints: result.keyPoints,
      sentiment: result.sentiment,
      confidence: Math.max(0, Math.min(100, Math.round(result.confidence))),
      model: 'responses-api',
      wordCount,
      processingTime: Date.now() - startTime,
    };
    finish(fileId, summary);
    logger.info('Document summarized', { fileId, fileName, processingTime: summary.processingTime });
    return summary;
  }, [finish]);

  /** Summarize already-extracted text. Throws on failure; no placeholder summaries. */
  const summarizeDocument = useCallback(async (
    fileId: string,
    fileName: string,
    text: string,
    context?: SummaryContext
  ): Promise<DocumentSummary> => {
    setState((prev) => ({ ...prev, isSummarizing: true, error: null }));
    try {
      if (!text.trim()) throw new Error('The document has no readable text to summarize.');
      const clipped = text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n[truncated]` : text;
      return await runSummary(fileId, fileName, [{ type: 'input_text', text: clipped }], countWords(text), context);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to summarize document';
      fail(message);
      logger.error('Document summarization failed', error as Error, { fileId, fileName });
      throw error;
    }
  }, [runSummary, fail]);

  /** Summarize the real file: text locally, PDFs and images natively by the model. */
  const processAndSummarizeFile = useCallback(async (
    file: File,
    fileId: string,
    context?: SummaryContext
  ): Promise<DocumentSummary> => {
    setState((prev) => ({ ...prev, isSummarizing: true, error: null }));
    try {
      if (file.size > MAX_FILE_BYTES) {
        throw new Error(`"${file.name}" is larger than 4 MB. Upload a smaller file or a text version to summarize it.`);
      }

      if (file.type === 'text/plain') {
        const text = await readAsText(file);
        if (!text.trim()) throw new Error('The document has no readable text to summarize.');
        const clipped = text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n[truncated]` : text;
        return await runSummary(fileId, file.name, [{ type: 'input_text', text: clipped }], countWords(text), context);
      }

      if (file.type === 'application/pdf') {
        const dataUrl = await readAsDataUrl(file);
        return await runSummary(fileId, file.name, [{ type: 'input_file', filename: file.name, file_data: dataUrl }], 0, context);
      }

      if (file.type.startsWith('image/')) {
        const dataUrl = await readAsDataUrl(file);
        return await runSummary(fileId, file.name, [{ type: 'input_image', image_url: dataUrl }], 0, context);
      }

      throw new Error(
        `${file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || file.type === 'application/msword'
          ? 'Word documents'
          : (file.type || 'This file type')} can't be summarized yet. Upload a PDF, image or text file instead.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to process file';
      fail(message);
      logger.error('Document processing failed', error as Error, { fileId, fileName: file.name });
      throw error;
    }
  }, [runSummary, fail]);

  return {
    isSummarizing: state.isSummarizing,
    error: state.error,
    summaries: state.summaries,
    summarizeDocument,
    processAndSummarizeFile,
    extractTextFromFile,
    getSummary: (fileId: string) => state.summaries.get(fileId),
    clearError: () => setState((prev) => ({ ...prev, error: null })),
    reset: () => setState({ isSummarizing: false, error: null, summaries: new Map() }),
  };
};
