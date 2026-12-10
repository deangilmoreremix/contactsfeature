import { useState, useCallback } from 'react';
import { logger } from '../services/logger.service';
import { supabase } from '../lib/supabase';

interface DocumentSummary {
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

export const useDocumentSummarization = () => {
  const [state, setState] = useState<DocumentSummarizationState>({
    isSummarizing: false,
    error: null,
    summaries: new Map()
  });

  // Extract text from a file. Only formats readable in the browser without a
  // parsing library are supported; anything else throws (we never invent text).
  const extractTextFromFile = useCallback(async (file: File): Promise<string> => {
    const isText =
      file.type.startsWith('text/') ||
      file.type === 'application/json' ||
      /\.(txt|md|csv|json)$/i.test(file.name);

    if (!isText) {
      throw new Error(
        `Summarizing ${file.type || 'this file type'} is not supported yet. Upload a .txt, .md, .csv or .json file.`
      );
    }

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(String(e.target?.result ?? ''));
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsText(file);
    });
  }, []);

  // Summarize document text with the server-side AI (document-summarizer edge function)
  const summarizeDocument = useCallback(async (
    fileId: string,
    fileName: string,
    text: string,
    context?: { contactName?: string; companyName?: string }
  ): Promise<DocumentSummary> => {
    setState(prev => ({ ...prev, isSummarizing: true, error: null }));

    const startTime = Date.now();

    try {
      const supabaseUrl = import.meta.env['VITE_SUPABASE_URL'] as string | undefined;
      if (!supabaseUrl) {
        throw new Error('Supabase is not configured (VITE_SUPABASE_URL is missing).');
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error('Not authenticated. Please sign in and try again.');
      }

      if (!text.trim()) {
        throw new Error('The file has no readable text to summarize.');
      }

      // Truncate very long text to keep the request within token limits
      const maxLength = 12000;
      const truncatedText = text.length > maxLength ? text.substring(0, maxLength) + '...' : text;

      const response = await fetch(`${supabaseUrl}/functions/v1/document-summarizer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`
        },
        body: JSON.stringify({ fileName, text: truncatedText, context })
      });

      if (!response.ok) {
        throw new Error(`Failed to summarize document (HTTP ${response.status})`);
      }

      const result = await response.json();
      if (!result || typeof result.summary !== 'string' || !result.summary) {
        throw new Error('The AI returned no summary.');
      }
      const processingTime = Date.now() - startTime;

      const summary: DocumentSummary = {
        summary: result.summary,
        keyPoints: Array.isArray(result.keyPoints) ? result.keyPoints : [],
        sentiment: result.sentiment === 'positive' || result.sentiment === 'negative' ? result.sentiment : 'neutral',
        confidence: typeof result.confidence === 'number' ? result.confidence : 0,
        model: typeof result.model === 'string' ? result.model : 'unknown',
        wordCount: text.split(/\s+/).filter(Boolean).length,
        processingTime
      };

      setState(prev => ({
        ...prev,
        isSummarizing: false,
        summaries: new Map(prev.summaries).set(fileId, summary)
      }));

      logger.info('Document summarized successfully', {
        fileId,
        fileName,
        model: summary.model,
        processingTime
      });

      return summary;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to summarize document';

      setState(prev => ({
        ...prev,
        isSummarizing: false,
        error: errorMessage
      }));

      logger.error('Document summarization failed', error as Error, { fileId, fileName });
      throw error instanceof Error ? error : new Error(errorMessage);
    }
  }, []);

  // Process and summarize a file
  const processAndSummarizeFile = useCallback(async (
    file: File,
    fileId: string,
    context?: { contactName?: string; companyName?: string }
  ): Promise<DocumentSummary> => {
    try {
      // Extract text from file
      const text = await extractTextFromFile(file);

      // Summarize the extracted text
      return await summarizeDocument(fileId, file.name, text, context);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to process file';
      setState(prev => ({ ...prev, error: errorMessage }));
      throw error instanceof Error ? error : new Error(errorMessage);
    }
  }, [extractTextFromFile, summarizeDocument]);

  return {
    // State
    isSummarizing: state.isSummarizing,
    error: state.error,
    summaries: state.summaries,

    // Methods
    summarizeDocument,
    processAndSummarizeFile,
    extractTextFromFile,

    // Get summary for a specific file
    getSummary: (fileId: string) => state.summaries.get(fileId),

    // Clear error
    clearError: () => setState(prev => ({ ...prev, error: null })),

    // Reset state
    reset: () => setState({
      isSummarizing: false,
      error: null,
      summaries: new Map()
    })
  };
};
