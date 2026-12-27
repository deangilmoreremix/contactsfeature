/**
 * CRM Integration Service
 * Stores products, opportunities and workflows in the user's own CRM tables through the
 * authenticated `crm-integration` Netlify function. Failures throw; nothing is faked.
 * Workflow steps are records only: this service never sends email, SMS or places calls.
 */

import {
  CRMProduct,
  CRMSalesOpportunity,
  AutomatedWorkflow,
  WorkflowStep,
  AnalysisResults,
  GeneratedContent
} from '../types/productIntelligence';
import { authedFetch } from '../utils/authedFetch';

const FUNCTION_URL = '/.netlify/functions/crm-integration';

type Json = Record<string, any>;

interface CrmResponse {
  product?: Json;
  opportunity?: Json;
  workflow?: Json;
  step?: Json;
}

interface CrmSetupResponse {
  product?: Json;
  opportunity?: Json;
  workflow?: Json;
}

export class CRMIntegrationService {
  private static instance: CRMIntegrationService;

  static getInstance(): CRMIntegrationService {
    if (!CRMIntegrationService.instance) {
      CRMIntegrationService.instance = new CRMIntegrationService();
    }
    return CRMIntegrationService.instance;
  }

  private async call(action: string, payload: Json = {}): Promise<CrmResponse> {
    const response = await authedFetch(FUNCTION_URL, {
      method: 'POST',
      body: JSON.stringify({ action, ...payload })
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
          ? data.error
          : `CRM request failed (${response.status})`;
      throw new Error(message);
    }
    if (!data || typeof data !== 'object') throw new Error('CRM request returned an empty response');
    return data as CrmResponse;
  }

  private required(value: Json | undefined): Json {
    if (!value) throw new Error('CRM request returned an incomplete response');
    return value;
  }

  /**
   * Create a product record
   */
  async createProduct(productData: Omit<CRMProduct, 'id'>): Promise<CRMProduct> {
    const data = await this.call('create-product', { product: productData });
    return this.processProductResponse(this.required(data.product));
  }

  /**
   * Create a sales opportunity
   */
  async createSalesOpportunity(opportunityData: Omit<CRMSalesOpportunity, 'id'>): Promise<CRMSalesOpportunity> {
    const data = await this.call('create-opportunity', { opportunity: opportunityData });
    return this.processOpportunityResponse(this.required(data.opportunity));
  }

  /**
   * Create a workflow (an ordered, recorded list of steps)
   */
  async createAutomatedWorkflow(workflowData: Omit<AutomatedWorkflow, 'id' | 'createdAt' | 'updatedAt'>): Promise<AutomatedWorkflow> {
    const data = await this.call('create-workflow', { workflow: workflowData });
    return this.processWorkflowResponse(this.required(data.workflow));
  }

  /**
   * Record the outcome of a workflow step (status and timestamp only).
   * This does NOT send an email, SMS or place a call.
   */
  async executeWorkflowStep(workflowId: string, stepId: string, status: 'completed' | 'failed' | 'skipped' = 'completed'): Promise<WorkflowStep> {
    const data = await this.call('execute-workflow-step', { workflowId, stepId, status });
    return this.processStepResponse(this.required(data.step));
  }

  /**
   * Get workflow status and progress
   */
  async getWorkflowStatus(workflowId: string): Promise<AutomatedWorkflow> {
    const data = await this.call('get-workflow', { workflowId });
    return this.processWorkflowResponse(this.required(data.workflow));
  }

  /**
   * Create complete CRM setup from analysis results
   */
  async createCompleteCRMSetup(
    analysis: AnalysisResults,
    generatedContent: GeneratedContent,
    contactIds: string[],
    context?: {
      userId?: string;
      teamId?: string;
      priority?: 'low' | 'medium' | 'high';
      expectedValue?: number;
    }
  ): Promise<{
    product: CRMProduct;
    opportunity: CRMSalesOpportunity;
    workflow: AutomatedWorkflow;
  }> {
    try {
      // Create product record
      const productData: Omit<CRMProduct, 'id'> = {
        name: analysis.product.name,
        category: analysis.product.category,
        description: analysis.product.targetMarket,
        pricing: analysis.product.pricing,
        features: analysis.product.features,
        targetMarket: analysis.product.targetMarket,
        competitors: analysis.market.competitors,
        analysisId: analysis.analysisId
      };

      const opportunityData: Omit<CRMSalesOpportunity, 'id' | 'productId'> = {
        contactIds,
        value: context?.expectedValue || this.estimateDealValue(analysis),
        probability: this.calculateInitialProbability(analysis),
        stage: 'prospecting',
        generatedContent,
        analysisId: analysis.analysisId
      };

      const workflowData = {
        status: 'active' as const,
        steps: this.generateWorkflowSteps(generatedContent),
        currentStep: 0
      };

      // One request, one database transaction: the product, opportunity and workflow are all
      // created or none of them are.
      const data = (await this.call('create-setup', {
        product: productData,
        opportunity: opportunityData,
        workflow: workflowData
      })) as CrmSetupResponse;

      const product = this.processProductResponse(this.required(data.product));
      const opportunity = this.processOpportunityResponse(this.required(data.opportunity));
      const workflow = this.processWorkflowResponse(this.required(data.workflow));

      return { product, opportunity, workflow };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to create complete CRM setup: ${reason}`);
    }
  }

  /**
   * Estimate deal value based on analysis
   */
  private estimateDealValue(analysis: AnalysisResults): number {
    const baseValue = analysis.product.pricing.ranges.max;
    const marketSize = analysis.market.size.toLowerCase();

    let multiplier = 1;
    if (marketSize.includes('billion')) multiplier = 1.5;
    else if (marketSize.includes('million')) multiplier = 1.2;
    else if (marketSize.includes('thousand')) multiplier = 0.8;

    return Math.round(baseValue * multiplier);
  }

  /**
   * Calculate initial probability based on analysis confidence
   */
  private calculateInitialProbability(analysis: AnalysisResults): number {
    // Base probability on analysis confidence and market factors
    let probability = analysis.confidence * 0.01; // Convert to decimal

    // Adjust based on market opportunity
    if (analysis.market.opportunities.length > 0) probability += 0.1;
    if (analysis.market.threats.length > 2) probability -= 0.1;

    // Adjust based on competitive advantages
    if (analysis.product.competitiveAdvantages.length > 2) probability += 0.1;

    return Math.max(0.1, Math.min(0.9, probability)); // Clamp between 10% and 90%
  }

  /**
   * Generate workflow steps based on content and analysis
   */
  private generateWorkflowSteps(content: GeneratedContent): WorkflowStep[] {
    const steps: WorkflowStep[] = [];
    let stepId = 1;

    // Email sequence
    if (content.emails.length > 0) {
      content.emails.forEach((email, index) => {
        steps.push({
          id: `email_${stepId++}`,
          type: 'email',
          status: 'pending',
          contentId: email.id,
          scheduledFor: index === 0 ? new Date() : new Date(Date.now() + (index * 3 * 24 * 60 * 60 * 1000)) // 3-day intervals
        });
      });
    }

    // Call sequence
    if (content.callScripts.length > 0) {
      content.callScripts.forEach((script, index) => {
        steps.push({
          id: `call_${stepId++}`,
          type: 'call',
          status: 'pending',
          contentId: script.id,
          scheduledFor: new Date(Date.now() + ((content.emails.length + index) * 7 * 24 * 60 * 60 * 1000)) // After emails
        });
      });
    }

    // SMS follow-ups
    if (content.smsMessages.length > 0) {
      content.smsMessages.forEach((sms, index) => {
        steps.push({
          id: `sms_${stepId++}`,
          type: 'sms',
          status: 'pending',
          contentId: sms.id,
          scheduledFor: new Date(Date.now() + ((content.emails.length + content.callScripts.length + index) * 24 * 60 * 60 * 1000))
        });
      });
    }

    // Meeting scheduling
    steps.push({
      id: `meeting_${stepId++}`,
      type: 'meeting',
      status: 'pending',
      scheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days out
      notes: 'Schedule discovery meeting based on playbook recommendations'
    });

    return steps;
  }

  /**
   * Process API responses
   */
  private processProductResponse(data: any): CRMProduct {
    return {
      id: data.id,
      name: data.name,
      category: data.category,
      description: data.description,
      pricing: data.pricing,
      features: data.features || [],
      targetMarket: data.targetMarket,
      competitors: data.competitors || [],
      analysisId: data.analysisId
    };
  }

  private processOpportunityResponse(data: any): CRMSalesOpportunity {
    const result: CRMSalesOpportunity = {
      id: data.id,
      productId: data.productId,
      contactIds: data.contactIds || [],
      value: data.value,
      probability: data.probability,
      stage: data.stage,
      generatedContent: data.generatedContent,
      analysisId: data.analysisId
    };

    if (data.expectedCloseDate) {
      result.expectedCloseDate = new Date(data.expectedCloseDate);
    }

    return result;
  }

  private processWorkflowResponse(data: any): AutomatedWorkflow {
    return {
      id: data.id,
      opportunityId: data.opportunityId,
      status: data.status,
      steps: data.steps || [],
      currentStep: data.currentStep || 0,
      createdAt: new Date(data.createdAt),
      updatedAt: new Date(data.updatedAt)
    };
  }

  private processStepResponse(data: any): WorkflowStep {
    const result: WorkflowStep = {
      id: data.id,
      type: data.type,
      status: data.status
    };

    if (data.scheduledFor) {
      result.scheduledFor = new Date(data.scheduledFor);
    }

    if (data.completedAt) {
      result.completedAt = new Date(data.completedAt);
    }

    if (data.contentId) {
      result.contentId = data.contentId;
    }

    if (data.contactId) {
      result.contactId = data.contactId;
    }

    if (data.notes) {
      result.notes = data.notes;
    }

    return result;
  }

  /**
   * Third-party CRM connections are not supported; the server answers 501 and this
   * method throws with that message. It never resolves to true.
   */
  async validateCRMConnection(crmType: string, config: unknown): Promise<boolean> {
    await this.call('validate-connection', { crmType, config });
    return true;
  }
}

// Export singleton instance
export const crmIntegrationService = CRMIntegrationService.getInstance();
