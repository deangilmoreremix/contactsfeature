import React, { useState, useCallback, memo } from 'react';
import { GlassCard } from '../ui/GlassCard';
import { ModernButton } from '../ui/ModernButton';
import { ResearchThinkingAnimation } from '../ui/ResearchThinkingAnimation';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import {
  X,
  Upload,
  Link,
  FileText,
  Brain,
  CheckCircle,
  AlertCircle,
  Loader2,
  Sparkles,
  Target,
  Users,
  TrendingUp,
  DollarSign
} from 'lucide-react';
import {
  AnalysisInput,
  AnalysisResults,
  AnalysisProgress,
  GeneratedContent,
  AnalysisError
} from '../../types/productIntelligence';
import { productIntelligenceService } from '../../services/productIntelligenceService';
import { aiJson } from '../../services/aiResponsesClient';
import { ProductIntelligenceInput } from './ProductIntelligenceInput';
import { ProductIntelligenceResults } from './ProductIntelligenceResults';
import { ProductIntelligenceContent } from './ProductIntelligenceContent';
import { ProductIntelligenceCRM } from './ProductIntelligenceCRM';

interface ProductIntelligenceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAnalysisComplete?: (results: AnalysisResults, content: GeneratedContent) => void;
}

const str = { type: 'string' } as const;
const strArr = { type: 'array', items: str } as const;
const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const CONTENT_SCHEMA = obj({
  emails: { type: 'array', items: obj({ subject: str, body: str, template: str }) },
  callScripts: {
    type: 'array',
    items: obj({
      name: str, purpose: str, duration: { type: 'number' }, steps: strArr, talkingPoints: strArr,
      objectionHandling: { type: 'array', items: obj({ objection: str, response: str }) },
      successMetrics: strArr,
    }),
  },
  smsMessages: { type: 'array', items: obj({ message: str, purpose: str }) },
  discoveryQuestions: obj({
    qualification: strArr, discovery: strArr, technical: strArr, budget: strArr, timeline: strArr, decision: strArr,
  }),
  salesPlaybook: obj({
    name: str,
    estimatedDuration: { type: 'number' },
    phases: {
      type: 'array',
      items: obj({
        name: str, duration: { type: 'number' }, successCriteria: strArr,
        activities: { type: 'array', items: obj({ type: { type: 'string', enum: ['email', 'call', 'meeting', 'demo', 'proposal', 'follow-up'] }, description: str, timing: str, owner: str }) },
      }),
    },
  }),
});

/** Generates sales content for a real analysis through the server-side Responses proxy (throws on failure). */
async function generateSalesContent(results: AnalysisResults): Promise<GeneratedContent> {
  const c = await aiJson<any>({
    task: 'sdr',
    instructions: 'You are an expert B2B sales strategist. Using only the analysis provided, produce concise, specific outreach content: 2 emails, 1 call script, 1 SMS, discovery questions in each category, and a phased sales playbook. Do not invent facts that are not supported by the analysis.',
    input: JSON.stringify({ company: results.company, product: results.product, market: results.market, contacts: results.contacts }),
    schemaName: 'product_intelligence_content',
    schema: CONTENT_SCHEMA,
    maxOutputTokens: 4000,
  });
  return {
    emails: c.emails.map((e: any, i: number) => ({ id: `email_${i + 1}`, subject: e.subject, body: e.body, template: e.template, priority: 'normal' as const })),
    callScripts: c.callScripts.map((cs: any, i: number) => ({
      id: `call_${i + 1}`, name: cs.name, purpose: cs.purpose, duration: cs.duration, steps: cs.steps,
      talkingPoints: cs.talkingPoints, successMetrics: cs.successMetrics,
      objectionHandling: Object.fromEntries(cs.objectionHandling.map((o: any) => [o.objection, o.response])),
    })),
    smsMessages: c.smsMessages.map((m: any, i: number) => ({ id: `sms_${i + 1}`, message: m.message, purpose: m.purpose })),
    discoveryQuestions: c.discoveryQuestions,
    salesPlaybook: {
      id: `playbook_${Date.now()}`,
      name: c.salesPlaybook.name,
      estimatedDuration: c.salesPlaybook.estimatedDuration,
      successRate: 0,
      targetDealSize: 0,
      phases: c.salesPlaybook.phases.map((p: any, i: number) => ({ id: `phase_${i + 1}`, order: i + 1, ...p })),
    },
    // Not applicable until there is a real draft message / deal to score.
    communicationOptimization: { originalContent: '', optimizedContent: '', improvements: [], score: 0, suggestions: [] },
    dealHealthAnalysis: { overallScore: 0, riskLevel: 'medium', recommendations: [], nextSteps: [], warningSigns: [], positiveIndicators: [] },
  };
}

type ModalStep = 'input' | 'analyzing' | 'results' | 'content' | 'crm';

export const ProductIntelligenceModal: React.FC<ProductIntelligenceModalProps> = memo(({
  isOpen,
  onClose,
  onAnalysisComplete
}) => {
  const [currentStep, setCurrentStep] = useState<ModalStep>('input');
  const [analysisInput, setAnalysisInput] = useState<AnalysisInput>({});
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgress>({
    stage: 'input',
    progress: 0,
    message: 'Ready to analyze'
  });
  const [analysisResults, setAnalysisResults] = useState<AnalysisResults | null>(null);
  const [generatedContent, setGeneratedContent] = useState<GeneratedContent | null>(null);
  const [error, setError] = useState<AnalysisError | null>(null);

  const handleInputSubmit = useCallback(async (input: AnalysisInput) => {
    setAnalysisInput(input);
    setCurrentStep('analyzing');
    setError(null);

    try {
      setAnalysisProgress({
        stage: 'analyzing',
        progress: 10,
        message: 'Initializing analysis...',
        currentStep: 1,
        totalSteps: 4
      });

      // Step 1: Analyze the website and/or uploaded documents with the real services.
      const urls = input.url ? [input.url] : [];
      const context = input.businessName ? `Business name: ${input.businessName}` : undefined;
      if (urls.length === 0 && !input.documents?.length) {
        throw new Error('Provide a URL or upload a document to analyze.');
      }

      setAnalysisProgress(prev => ({ ...prev, progress: 30, message: 'Researching and analyzing...', currentStep: 2 }));
      const partials: AnalysisResults[] = [];
      if (urls.length) {
        partials.push(await productIntelligenceService.analyzeWebContent(urls, context));
      }
      for (const doc of input.documents ?? []) {
        partials.push(await productIntelligenceService.analyzeDocument(doc, context));
      }
      const results: AnalysisResults = {
        ...partials[0]!,
        contacts: partials.flatMap(r => r.contacts || []),
        sources: partials.flatMap(r => r.sources || []),
      };

      // Step 2: Generate sales content from the real analysis.
      setAnalysisProgress(prev => ({ ...prev, progress: 70, message: 'Generating sales content...', currentStep: 3 }));
      const content = await generateSalesContent(results);

      setAnalysisResults(results);
      setGeneratedContent(content);
      setAnalysisProgress({
        stage: 'complete',
        progress: 100,
        message: 'Analysis complete! Generated sales content ready.'
      });

      setCurrentStep('results');

    } catch (err) {
      setError({
        type: 'network',
        message: err instanceof Error && err.message ? err.message : 'Analysis failed. Please try again.',
        details: err,
        recoverable: true
      });
      setCurrentStep('input');
    }
  }, []);

  const handleGenerateContent = useCallback(() => {
    if (analysisResults) {
      setCurrentStep('content');
    }
  }, [analysisResults]);

  const handleCRMIntegration = useCallback(() => {
    if (analysisResults && generatedContent) {
      setCurrentStep('crm');
    }
  }, [analysisResults, generatedContent]);

  const handleComplete = useCallback(() => {
    if (analysisResults && generatedContent) {
      onAnalysisComplete?.(analysisResults, generatedContent);
    }
    onClose();
  }, [analysisResults, generatedContent, onAnalysisComplete, onClose]);

  const handleBack = useCallback(() => {
    if (currentStep === 'results') setCurrentStep('analyzing');
    else if (currentStep === 'content') setCurrentStep('results');
    else if (currentStep === 'crm') setCurrentStep('content');
  }, [currentStep]);

  const handleRetry = useCallback(() => {
    setError(null);
    setCurrentStep('input');
    setAnalysisProgress({
      stage: 'input',
      progress: 0,
      message: 'Ready to analyze'
    });
  }, []);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <GlassCard className="w-full max-w-6xl max-h-[90vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200 bg-white">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-gradient-to-r from-blue-500 to-purple-500 rounded-lg">
              <Brain className="w-6 h-6 text-white" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-gray-900">AI Product Intelligence</h2>
              <p className="text-sm text-gray-600">Analyze businesses & products, generate sales content automatically</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors text-gray-700"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Progress Indicator */}
        <div className="px-6 py-3 bg-gray-50 border-b border-gray-200">
          <div className="flex items-center space-x-4">
            <div className="flex items-center space-x-2">
              {currentStep === 'input' && <Upload className="w-4 h-4 text-blue-600" />}
              {currentStep === 'analyzing' && <Loader2 className="w-4 h-4 text-blue-600 animate-spin" />}
              {currentStep === 'results' && <CheckCircle className="w-4 h-4 text-green-600" />}
              {currentStep === 'content' && <FileText className="w-4 h-4 text-purple-600" />}
              {currentStep === 'crm' && <Target className="w-4 h-4 text-orange-600" />}
              <span className="text-sm font-medium text-gray-900 capitalize">{currentStep}</span>
            </div>
            {analysisProgress.stage !== 'input' && (
              <div className="flex-1">
                <div className="w-full bg-gray-200 rounded-full h-2">
                  <div
                    className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                    style={{ width: `${analysisProgress.progress}%` }}
                  />
                </div>
                <p className="text-xs text-gray-700 mt-1">{analysisProgress.message}</p>
              </div>
            )}
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto bg-white">
          <ErrorBoundary>
            {error ? (
              <div className="p-8 text-center">
                <AlertCircle className="w-16 h-16 text-red-500 mx-auto mb-4" />
                <h3 className="text-xl font-semibold text-gray-900 mb-2">Analysis Failed</h3>
                <p className="text-gray-600 mb-6">{error.message}</p>
                <div className="flex justify-center space-x-3">
                  <ModernButton onClick={handleRetry} className="bg-red-600 hover:bg-red-700">
                    Try Again
                  </ModernButton>
                  <ModernButton variant="outline" onClick={onClose}>
                    Cancel
                  </ModernButton>
                </div>
              </div>
            ) : (
              <>
                {currentStep === 'input' && (
                  <ProductIntelligenceInput
                    onSubmit={handleInputSubmit}
                    initialInput={analysisInput}
                  />
                )}

                {currentStep === 'analyzing' && (
                  <div className="p-8">
                    <ResearchThinkingAnimation
                        stage="analyzing"
                        message={analysisProgress.message}
                        progress={analysisProgress.progress}
                        currentStep={analysisProgress.currentStep || 1}
                        totalSteps={analysisProgress.totalSteps || 1}
                      />
                  </div>
                )}

                {currentStep === 'results' && analysisResults && (
                  <ProductIntelligenceResults
                    results={analysisResults}
                    onGenerateContent={handleGenerateContent}
                    onBack={handleBack}
                  />
                )}

                {currentStep === 'content' && generatedContent && (
                  <ProductIntelligenceContent
                    content={generatedContent}
                    onCRMIntegration={handleCRMIntegration}
                    onBack={handleBack}
                  />
                )}

                {currentStep === 'crm' && analysisResults && generatedContent && (
                  <ProductIntelligenceCRM
                    analysisResults={analysisResults}
                    generatedContent={generatedContent}
                    onComplete={handleComplete}
                    onBack={handleBack}
                  />
                )}
              </>
            )}
          </ErrorBoundary>
        </div>
      </GlassCard>
    </div>
  );
});