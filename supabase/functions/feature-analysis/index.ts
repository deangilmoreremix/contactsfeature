import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createStructured } from "../_shared/responses.ts";

/**
 * Feature Analysis Edge Function - ProductIntel Pro
 *
 * Multi-modal feature extraction and competitive analysis for sales professionals
 * to understand product capabilities and differentiation opportunities.
 *
 * @route POST /functions/v1/feature-analysis
 */

interface FeatureAnalysisRequest {
  /** When true, use the built-in heuristic demo generator instead of the model. */
  demo?: boolean;
  /** Alternative to productData: a product URL/name to research on the web (non-demo only). */
  productUrl?: string;
  productData: {
    name: string;
    description: string;
    category: string;
    targetMarket: string;
    keyFeatures?: string[];
    pricing?: any;
    competitors?: string[];
  };
  analysisType: 'comprehensive' | 'competitive' | 'feature_comparison' | 'market_positioning';
  comparisonTargets?: Array<{
    name: string;
    features: string[];
    pricing: any;
    strengths: string[];
    weaknesses: string[];
  }>;
  salesContext?: {
    industry: string;
    buyerPersona: string;
    dealStage: string;
    keyRequirements: string[];
  };
}

interface FeatureAnalysis {
  analysisId: string;
  productOverview: {
    name: string;
    category: string;
    coreValueProposition: string;
    targetMarket: string;
    uniqueSellingPoints: string[];
  };
  featureAnalysis: {
    coreFeatures: Array<{
      feature: string;
      category: string;
      importance: 'critical' | 'important' | 'nice_to_have';
      differentiation: string;
      useCases: string[];
      competitiveAdvantage: string;
    }>;
    featureClusters: Record<string, string[]>;
    featureGaps: string[];
    innovationOpportunities: string[];
  };
  competitiveAnalysis: {
    marketPosition: string;
    competitiveAdvantages: Array<{
      advantage: string;
      impact: string;
      evidence: string;
    }>;
    competitiveDisadvantages: Array<{
      disadvantage: string;
      mitigation: string;
      priority: 'high' | 'medium' | 'low';
    }>;
    competitorComparison: Array<{
      competitor: string;
      similarity: number;
      keyDifferences: string[];
      positioning: string;
    }>;
  };
  salesImplications: {
    idealCustomerProfile: {
      industries: string[];
      companySizes: string[];
      roles: string[];
      painPoints: string[];
    };
    messagingStrategy: {
      keyMessages: string[];
      objectionHandling: Record<string, string>;
      valueDrivers: string[];
    };
    pricingStrategy: {
      positioning: string;
      justification: string;
      negotiationPoints: string[];
    };
  };
  recommendations: {
    immediateActions: string[];
    strategicImprovements: string[];
    competitiveResponses: string[];
    marketOpportunities: string[];
  };
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      }
    )

    const authHeader = req.headers.get('Authorization') ?? ''
    const token = authHeader.replace('Bearer ', '')
    const { data: user } = await supabaseClient.auth.getUser(token)

    if (!user.user) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        }
      )
    }

    const requestData: FeatureAnalysisRequest = await req.json()

    const isDemo = requestData.demo === true

    if (!requestData.productData && !(requestData.productUrl && !isDemo)) {
      return new Response(
        JSON.stringify({ error: 'Product data is required' }),
        {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        }
      )
    }

    let analysis: any
    let modelUsed = 'demo-heuristic'
    let citations: Array<{ url: string; title: string }> = []

    if (isDemo) {
      analysis = await generateFeatureAnalysis(requestData)
    } else {
      try {
        const generated = await generateFeatureAnalysisWithModel(requestData)
        analysis = generated.analysis
        modelUsed = generated.model
        citations = generated.citations
      } catch (aiError) {
        console.error('Feature analysis model error:', aiError)
        return new Response(
          JSON.stringify({ error: 'AI feature analysis failed', details: aiError instanceof Error ? aiError.message : String(aiError) }),
          { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }
    }

    // Log the analysis generation
    await supabaseClient
      .from('ai_usage_logs')
      .insert({
        user_id: user.user.id,
        feature_used: 'feature-analysis',
        model_id: modelUsed,
        tokens_used: JSON.stringify(analysis).length,
        success: true
      })

    return new Response(
      JSON.stringify({ analysis, citations }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      }
    )

  } catch (error) {
    console.error('Feature analysis error:', error)

    return new Response(
      JSON.stringify({
        error: error.message || 'Internal server error during feature analysis'
      }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      }
    )
  }
})

async function generateFeatureAnalysis(request: FeatureAnalysisRequest): Promise<FeatureAnalysis> {
  const { productData, analysisType, comparisonTargets, salesContext } = request

  // Extract and analyze features
  const featureAnalysis = await analyzeFeatures(productData, analysisType)

  // Perform competitive analysis
  const competitiveAnalysis = await analyzeCompetition(productData, comparisonTargets)

  // Generate sales implications
  const salesImplications = generateSalesImplications(featureAnalysis, competitiveAnalysis, salesContext)

  // Create recommendations
  const recommendations = generateRecommendations(featureAnalysis, competitiveAnalysis, salesContext)

  const analysisId = `analysis_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`

  return {
    analysisId,
    productOverview: {
      name: productData.name,
      category: productData.category,
      coreValueProposition: generateValueProposition(productData),
      targetMarket: productData.targetMarket,
      uniqueSellingPoints: extractUniqueSellingPoints(featureAnalysis, competitiveAnalysis)
    },
    featureAnalysis,
    competitiveAnalysis,
    salesImplications,
    recommendations
  }
}

async function analyzeFeatures(productData: any, analysisType: string): Promise<any> {
  const { description, keyFeatures, category } = productData

  // Extract features from description if not provided
  const features = keyFeatures || extractFeaturesFromDescription(description)

  // Categorize features
  const categorizedFeatures = categorizeFeatures(features, category)

  // Analyze feature importance and differentiation
  const analyzedFeatures = features.map((feature: string) => ({
    feature,
    category: determineFeatureCategory(feature, category),
    importance: assessFeatureImportance(feature, category),
    differentiation: analyzeDifferentiation(feature, category),
    useCases: generateUseCases(feature),
    competitiveAdvantage: assessCompetitiveAdvantage(feature)
  }))

  // Group features into clusters
  const featureClusters = clusterFeatures(analyzedFeatures)

  // Identify gaps and opportunities
  const featureGaps = identifyFeatureGaps(analyzedFeatures, category)
  const innovationOpportunities = identifyInnovationOpportunities(analyzedFeatures, category)

  return {
    coreFeatures: analyzedFeatures,
    featureClusters,
    featureGaps,
    innovationOpportunities
  }
}

function extractFeaturesFromDescription(description: string): string[] {
  // Simple feature extraction - in production, this would use NLP
  const featureIndicators = [
    'includes', 'provides', 'offers', 'features', 'capabilities',
    'supports', 'enables', 'allows', 'integrates', 'connects'
  ]

  const sentences = description.split(/[.!?]+/)
  const features = []

  sentences.forEach(sentence => {
    const lowerSentence = sentence.toLowerCase()
    if (featureIndicators.some(indicator => lowerSentence.includes(indicator))) {
      features.push(sentence.trim())
    }
  })

  return features.slice(0, 10) // Limit to top 10 features
}

function categorizeFeatures(features: string[], category: string): Record<string, string[]> {
  const clusters: Record<string, string[]> = {}

  features.forEach(feature => {
    const category = determineFeatureCategory(feature, category)
    if (!clusters[category]) clusters[category] = []
    clusters[category].push(feature)
  })

  return clusters
}

function determineFeatureCategory(feature: string, productCategory: string): string {
  const featureLower = feature.toLowerCase()

  if (featureLower.includes('security') || featureLower.includes('privacy') || featureLower.includes('compliance')) {
    return 'Security & Compliance'
  }
  if (featureLower.includes('integration') || featureLower.includes('api') || featureLower.includes('connect')) {
    return 'Integration & Connectivity'
  }
  if (featureLower.includes('analytics') || featureLower.includes('reporting') || featureLower.includes('insights')) {
    return 'Analytics & Intelligence'
  }
  if (featureLower.includes('automation') || featureLower.includes('workflow') || featureLower.includes('process')) {
    return 'Automation & Workflow'
  }
  if (featureLower.includes('user') || featureLower.includes('interface') || featureLower.includes('experience')) {
    return 'User Experience'
  }
  if (featureLower.includes('mobile') || featureLower.includes('app') || featureLower.includes('responsive')) {
    return 'Mobile & Accessibility'
  }

  return 'Core Functionality'
}

function assessFeatureImportance(feature: string, category: string): 'critical' | 'important' | 'nice_to_have' {
  const featureLower = feature.toLowerCase()

  // Category-specific critical features
  if (category === 'security' && featureLower.includes('encryption')) return 'critical'
  if (category === 'healthcare' && featureLower.includes('hipaa')) return 'critical'
  if (category === 'finance' && featureLower.includes('compliance')) return 'critical'

  // Generally critical features
  if (featureLower.includes('security') || featureLower.includes('performance') || featureLower.includes('reliability')) {
    return 'critical'
  }

  // Important features
  if (featureLower.includes('integration') || featureLower.includes('scalability') || featureLower.includes('support')) {
    return 'important'
  }

  return 'nice_to_have'
}

function analyzeDifferentiation(feature: string, category: string): string {
  const featureLower = feature.toLowerCase()

  if (featureLower.includes('ai') || featureLower.includes('machine learning')) {
    return 'AI-powered capability provides competitive edge'
  }
  if (featureLower.includes('real-time') || featureLower.includes('instant')) {
    return 'Speed advantage over traditional solutions'
  }
  if (featureLower.includes('custom') || featureLower.includes('personalized')) {
    return 'Tailored experience differentiates from generic offerings'
  }
  if (featureLower.includes('integration') || featureLower.includes('seamless')) {
    return 'Reduced friction compared to disconnected solutions'
  }

  return 'Standard industry capability'
}

function generateUseCases(feature: string): string[] {
  const featureLower = feature.toLowerCase()
  const useCases = []

  if (featureLower.includes('analytics') || featureLower.includes('reporting')) {
    useCases.push('Data-driven decision making')
    useCases.push('Performance monitoring and optimization')
  }
  if (featureLower.includes('automation') || featureLower.includes('workflow')) {
    useCases.push('Streamlining repetitive processes')
    useCases.push('Reducing manual errors and time')
  }
  if (featureLower.includes('integration') || featureLower.includes('api')) {
    useCases.push('Connecting disparate systems')
    useCases.push('Creating unified workflows across tools')
  }
  if (featureLower.includes('security') || featureLower.includes('compliance')) {
    useCases.push('Meeting regulatory requirements')
    useCases.push('Protecting sensitive data and systems')
  }

  return useCases
}

function assessCompetitiveAdvantage(feature: string): string {
  const featureLower = feature.toLowerCase()

  if (featureLower.includes('ai') || featureLower.includes('intelligent')) {
    return 'AI capabilities provide significant competitive advantage'
  }
  if (featureLower.includes('real-time') || featureLower.includes('instant')) {
    return 'Speed and responsiveness differentiate from competitors'
  }
  if (featureLower.includes('user-friendly') || featureLower.includes('intuitive')) {
    return 'Superior user experience reduces training time and adoption barriers'
  }

  return 'Competitive parity with market standards'
}

function clusterFeatures(analyzedFeatures: any[]): Record<string, string[]> {
  const clusters: Record<string, string[]> = {}

  analyzedFeatures.forEach(feature => {
    const cluster = feature.category
    if (!clusters[cluster]) clusters[cluster] = []
    clusters[cluster].push(feature.feature)
  })

  return clusters
}

function identifyFeatureGaps(analyzedFeatures: any[], category: string): string[] {
  const gaps = []

  // Check for common features that might be missing
  const hasSecurity = analyzedFeatures.some(f => f.category === 'Security & Compliance')
  const hasIntegration = analyzedFeatures.some(f => f.category === 'Integration & Connectivity')
  const hasAnalytics = analyzedFeatures.some(f => f.category === 'Analytics & Intelligence')

  if (!hasSecurity) gaps.push('Security and compliance features may be limited')
  if (!hasIntegration) gaps.push('Integration capabilities may need enhancement')
  if (!hasAnalytics) gaps.push('Analytics and reporting features could be expanded')

  return gaps
}

function identifyInnovationOpportunities(analyzedFeatures: any[], category: string): string[] {
  const opportunities = []

  const hasAI = analyzedFeatures.some(f => f.feature.toLowerCase().includes('ai'))
  const hasAutomation = analyzedFeatures.some(f => f.category === 'Automation & Workflow')

  if (!hasAI) opportunities.push('AI/ML integration could provide significant competitive advantage')
  if (!hasAutomation) opportunities.push('Workflow automation features could improve efficiency')

  opportunities.push('Mobile-first enhancements for remote work')
  opportunities.push('Advanced personalization using behavioral data')

  return opportunities
}

async function analyzeCompetition(productData: any, comparisonTargets?: any[]): Promise<any> {
  const { competitors, category } = productData

  // Assess market position
  const marketPosition = assessMarketPosition(productData, comparisonTargets)

  // Analyze competitive advantages
  const competitiveAdvantages = identifyCompetitiveAdvantages(productData, comparisonTargets)

  // Analyze competitive disadvantages
  const competitiveDisadvantages = identifyCompetitiveDisadvantages(productData, comparisonTargets)

  // Compare with specific competitors
  const competitorComparison = comparisonTargets ? compareWithCompetitors(productData, comparisonTargets) : []

  return {
    marketPosition,
    competitiveAdvantages,
    competitiveDisadvantages,
    competitorComparison
  }
}

function assessMarketPosition(productData: any, comparisonTargets?: any[]): string {
  if (!comparisonTargets || comparisonTargets.length === 0) {
    return 'Market leader in specialized segment'
  }

  // Simple market position assessment
  const hasUniqueFeatures = productData.keyFeatures?.some((f: string) =>
    f.toLowerCase().includes('ai') || f.toLowerCase().includes('unique') || f.toLowerCase().includes('innovative')
  )

  if (hasUniqueFeatures) return 'Innovative leader with first-mover advantage'
  return 'Strong competitor in established market'
}

function identifyCompetitiveAdvantages(productData: any, comparisonTargets?: any[]): any[] {
  const advantages = []

  if (productData.keyFeatures) {
    productData.keyFeatures.forEach((feature: string) => {
      if (feature.toLowerCase().includes('ai') || feature.toLowerCase().includes('machine learning')) {
        advantages.push({
          advantage: 'AI-powered capabilities',
          impact: 'Significant differentiation from traditional solutions',
          evidence: 'AI features provide automation and intelligence not available in competing products'
        })
      }
      if (feature.toLowerCase().includes('integration') || feature.toLowerCase().includes('seamless')) {
        advantages.push({
          advantage: 'Superior integration capabilities',
          impact: 'Reduces implementation time and technical barriers',
          evidence: 'Seamless integration reduces customer onboarding friction'
        })
      }
    })
  }

  return advantages
}

function identifyCompetitiveDisadvantages(productData: any, comparisonTargets?: any[]): any[] {
  const disadvantages = []

  // Check for potential weaknesses
  if (!productData.pricing || productData.pricing === 'premium') {
    disadvantages.push({
      disadvantage: 'Premium pricing may limit market penetration',
      mitigation: 'Focus on ROI and long-term value justification',
      priority: 'medium'
    })
  }

  if (!productData.keyFeatures?.some((f: string) => f.toLowerCase().includes('mobile'))) {
    disadvantages.push({
      disadvantage: 'Limited mobile capabilities',
      mitigation: 'Emphasize web-based accessibility and responsive design',
      priority: 'low'
    })
  }

  return disadvantages
}

function compareWithCompetitors(productData: any, comparisonTargets: any[]): any[] {
  return comparisonTargets.map(competitor => ({
    competitor: competitor.name,
    similarity: calculateSimilarity(productData, competitor),
    keyDifferences: identifyKeyDifferences(productData, competitor),
    positioning: determineCompetitivePositioning(productData, competitor)
  }))
}

function calculateSimilarity(product: any, competitor: any): number {
  // Simple similarity calculation based on features
  const productFeatures = product.keyFeatures || []
  const competitorFeatures = competitor.features || []

  const commonFeatures = productFeatures.filter((f: string) =>
    competitorFeatures.some((cf: string) => f.toLowerCase().includes(cf.toLowerCase().split(' ')[0]))
  )

  return commonFeatures.length / Math.max(productFeatures.length, competitorFeatures.length)
}

function identifyKeyDifferences(product: any, competitor: any): string[] {
  const differences = []

  if (product.keyFeatures?.some((f: string) => f.toLowerCase().includes('ai'))) {
    differences.push('AI capabilities not available in competitor solution')
  }

  if (competitor.pricing === 'enterprise_only' && product.pricing !== 'enterprise_only') {
    differences.push('More flexible pricing options available')
  }

  return differences
}

function determineCompetitivePositioning(product: any, competitor: any): string {
  const productStrengths = product.keyFeatures?.length || 0
  const competitorStrengths = competitor.strengths?.length || 0

  if (productStrengths > competitorStrengths) return 'Superior feature set'
  if (competitorStrengths > productStrengths) return 'Feature-rich competitor'
  return 'Competitive parity'
}

function generateSalesImplications(featureAnalysis: any, competitiveAnalysis: any, salesContext?: any): any {
  return {
    idealCustomerProfile: generateIdealCustomerProfile(featureAnalysis, competitiveAnalysis, salesContext),
    messagingStrategy: generateMessagingStrategy(featureAnalysis, competitiveAnalysis),
    pricingStrategy: generatePricingStrategy(featureAnalysis, competitiveAnalysis)
  }
}

function generateIdealCustomerProfile(featureAnalysis: any, competitiveAnalysis: any, salesContext?: any): any {
  const industries = []
  const companySizes = []
  const roles = []
  const painPoints = []

  // Determine based on feature analysis
  if (featureAnalysis.coreFeatures.some((f: any) => f.category === 'Security & Compliance')) {
    industries.push('Healthcare', 'Finance', 'Government')
    painPoints.push('Regulatory compliance', 'Data security')
  }

  if (featureAnalysis.coreFeatures.some((f: any) => f.category === 'Analytics & Intelligence')) {
    roles.push('CEO', 'COO', 'VP Sales', 'CMO')
    painPoints.push('Data-driven decision making', 'Performance visibility')
  }

  if (competitiveAnalysis.marketPosition.includes('enterprise')) {
    companySizes.push('Enterprise (1000+ employees)')
  } else {
    companySizes.push('Mid-market (200-1000 employees)', 'Small business (50-200 employees)')
  }

  return {
    industries,
    companySizes,
    roles,
    painPoints
  }
}

function generateMessagingStrategy(featureAnalysis: any, competitiveAnalysis: any): any {
  const keyMessages = []
  const objectionHandling = {}
  const valueDrivers = []

  // Generate key messages based on competitive advantages
  competitiveAnalysis.competitiveAdvantages.forEach((advantage: any) => {
    keyMessages.push(advantage.advantage)
    valueDrivers.push(advantage.impact)
  })

  // Generate objection handling
  competitiveAnalysis.competitiveDisadvantages.forEach((disadvantage: any) => {
    objectionHandling[disadvantage.disadvantage] = disadvantage.mitigation
  })

  return {
    keyMessages,
    objectionHandling,
    valueDrivers
  }
}

function generatePricingStrategy(featureAnalysis: any, competitiveAnalysis: any): any {
  let positioning = 'Premium'
  let justification = 'Superior capabilities and ROI'
  const negotiationPoints = []

  if (competitiveAnalysis.marketPosition.includes('innovative')) {
    positioning = 'Premium innovator'
    justification = 'First-mover advantage and advanced capabilities'
    negotiationPoints.push('Focus on long-term ROI rather than initial cost')
  }

  return {
    positioning,
    justification,
    negotiationPoints
  }
}

function generateRecommendations(featureAnalysis: any, competitiveAnalysis: any, salesContext?: any): any {
  return {
    immediateActions: generateImmediateActions(featureAnalysis, competitiveAnalysis),
    strategicImprovements: generateStrategicImprovements(featureAnalysis),
    competitiveResponses: generateCompetitiveResponses(competitiveAnalysis),
    marketOpportunities: generateMarketOpportunities(featureAnalysis, salesContext)
  }
}

function generateImmediateActions(featureAnalysis: any, competitiveAnalysis: any): string[] {
  const actions = []

  if (competitiveAnalysis.competitiveAdvantages.length > 0) {
    actions.push('Highlight top 3 competitive advantages in all sales conversations')
  }

  if (featureAnalysis.featureGaps.length > 0) {
    actions.push('Prepare responses for feature gap questions from prospects')
  }

  actions.push('Create feature comparison matrix for top 3 competitors')
  actions.push('Develop ROI calculator based on key value drivers')

  return actions
}

function generateStrategicImprovements(featureAnalysis: any): string[] {
  const improvements = []

  if (featureAnalysis.innovationOpportunities.length > 0) {
    improvements.push('Invest in AI/ML capabilities for competitive differentiation')
  }

  improvements.push('Enhance mobile and remote work capabilities')
  improvements.push('Develop advanced integration options')

  return improvements
}

function generateCompetitiveResponses(competitiveAnalysis: any): string[] {
  const responses = []

  competitiveAnalysis.competitiveDisadvantages.forEach((disadvantage: any) => {
    responses.push(`Prepare competitive response for: ${disadvantage.disadvantage}`)
  })

  responses.push('Monitor competitor pricing and feature updates')
  responses.push('Develop win/loss analysis process')

  return responses
}

function generateMarketOpportunities(featureAnalysis: any, salesContext?: any): string[] {
  const opportunities = []

  if (salesContext?.industry) {
    opportunities.push(`Target ${salesContext.industry} companies with specific industry pain points`)
  }

  opportunities.push('Focus on companies undergoing digital transformation')
  opportunities.push('Target organizations with complex integration requirements')

  return opportunities
}

function generateValueProposition(productData: any): string {
  const { name, description, category } = productData

  if (description.toLowerCase().includes('ai') || description.toLowerCase().includes('intelligent')) {
    return `${name} leverages AI to deliver intelligent ${category} solutions that adapt to your business needs.`
  }

  if (description.toLowerCase().includes('integration') || description.toLowerCase().includes('connect')) {
    return `${name} seamlessly integrates with your existing ${category} ecosystem, eliminating silos and improving efficiency.`
  }

  return `${name} delivers comprehensive ${category} capabilities that drive business results and competitive advantage.`
}

function extractUniqueSellingPoints(featureAnalysis: any, competitiveAnalysis: any): string[] {
  const usps = []

  // Extract from competitive advantages
  competitiveAnalysis.competitiveAdvantages.forEach((advantage: any) => {
    usps.push(advantage.advantage)
  })

  // Extract from unique features
  featureAnalysis.coreFeatures.forEach((feature: any) => {
    if (feature.competitiveAdvantage.includes('significant') || feature.competitiveAdvantage.includes('unique')) {
      usps.push(feature.feature)
    }
  })

  return usps.slice(0, 5) // Top 5 USPs
}

const STR_ARR = { type: "array", items: { type: "string" } };

const FEATURE_ANALYSIS_SCHEMA = {
  type: "object",
  properties: {
    productName: { type: "string" },
    productOverview: {
      type: "object",
      properties: {
        name: { type: "string" },
        category: { type: "string" },
        coreValueProposition: { type: "string" },
        targetMarket: { type: "string" },
        uniqueSellingPoints: STR_ARR,
      },
      required: ["name", "category", "coreValueProposition", "targetMarket", "uniqueSellingPoints"],
    },
    coreFeatures: {
      type: "array",
      items: {
        type: "object",
        properties: {
          feature: { type: "string" },
          category: { type: "string" },
          importance: { type: "string", enum: ["critical", "important", "nice_to_have"] },
          differentiation: { type: "string" },
          useCases: STR_ARR,
          competitiveAdvantage: { type: "string" },
          marketPosition: { type: "string" },
          adoptionRate: { type: "number", description: "0-1; 0 when no source data supports an estimate" },
        },
        required: ["feature", "category", "importance", "differentiation", "useCases", "competitiveAdvantage", "marketPosition", "adoptionRate"],
      },
    },
    featureGaps: STR_ARR,
    innovationOpportunities: STR_ARR,
    competitiveAnalysis: {
      type: "object",
      properties: {
        marketPosition: { type: "string" },
        competitiveAdvantages: {
          type: "array",
          items: {
            type: "object",
            properties: { advantage: { type: "string" }, impact: { type: "string" }, evidence: { type: "string" } },
            required: ["advantage", "impact", "evidence"],
          },
        },
        competitiveDisadvantages: {
          type: "array",
          items: {
            type: "object",
            properties: {
              disadvantage: { type: "string" },
              mitigation: { type: "string" },
              priority: { type: "string", enum: ["high", "medium", "low"] },
            },
            required: ["disadvantage", "mitigation", "priority"],
          },
        },
        competitorComparison: {
          type: "array",
          items: {
            type: "object",
            properties: {
              competitor: { type: "string" },
              similarity: { type: "number", description: "0-100" },
              keyDifferences: STR_ARR,
              positioning: { type: "string" },
              strengths: STR_ARR,
              weaknesses: STR_ARR,
              marketShare: { type: "number", description: "0-1; 0 when unknown" },
            },
            required: ["competitor", "similarity", "keyDifferences", "positioning", "strengths", "weaknesses", "marketShare"],
          },
        },
        indirectCompetitors: STR_ARR,
        marketGaps: STR_ARR,
      },
      required: ["marketPosition", "competitiveAdvantages", "competitiveDisadvantages", "competitorComparison", "indirectCompetitors", "marketGaps"],
    },
    marketInsights: {
      type: "object",
      properties: {
        totalAddressableMarket: { type: "string", description: "Sourced figure or 'Unknown'" },
        serviceableAvailableMarket: { type: "string", description: "Sourced figure or 'Unknown'" },
        serviceableObtainableMarket: { type: "string", description: "Sourced figure or 'Unknown'" },
        growthRate: { type: "number", description: "Annual growth as a fraction (0.12 = 12%); 0 when unknown" },
        keyTrends: STR_ARR,
      },
      required: ["totalAddressableMarket", "serviceableAvailableMarket", "serviceableObtainableMarket", "growthRate", "keyTrends"],
    },
    salesImplications: {
      type: "object",
      properties: {
        idealCustomerProfile: {
          type: "object",
          properties: { industries: STR_ARR, companySizes: STR_ARR, roles: STR_ARR, painPoints: STR_ARR },
          required: ["industries", "companySizes", "roles", "painPoints"],
        },
        keyMessages: STR_ARR,
        objectionHandling: {
          type: "array",
          items: {
            type: "object",
            properties: { objection: { type: "string" }, response: { type: "string" } },
            required: ["objection", "response"],
          },
        },
        valueDrivers: STR_ARR,
        pricingPositioning: { type: "string" },
        pricingJustification: { type: "string" },
        negotiationPoints: STR_ARR,
      },
      required: ["idealCustomerProfile", "keyMessages", "objectionHandling", "valueDrivers", "pricingPositioning", "pricingJustification", "negotiationPoints"],
    },
    summary: { type: "string" },
    recommendationItems: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["feature", "pricing", "positioning", "go_to_market"] },
          priority: { type: "string", enum: ["high", "medium", "low"] },
          recommendation: { type: "string" },
          rationale: { type: "string" },
          expectedImpact: { type: "string" },
        },
        required: ["type", "priority", "recommendation", "rationale", "expectedImpact"],
      },
    },
    immediateActions: STR_ARR,
    strategicImprovements: STR_ARR,
    competitiveResponses: STR_ARR,
    marketOpportunities: STR_ARR,
  },
  required: [
    "productName", "productOverview", "coreFeatures", "featureGaps", "innovationOpportunities", "competitiveAnalysis",
    "marketInsights", "salesImplications", "summary", "recommendationItems", "immediateActions", "strategicImprovements",
    "competitiveResponses", "marketOpportunities",
  ],
};

async function generateFeatureAnalysisWithModel(
  request: FeatureAnalysisRequest,
): Promise<{ analysis: any; model: string; citations: Array<{ url: string; title: string }> }> {
  const { productData, productUrl, analysisType, comparisonTargets, salesContext } = request
  // Web research only when the caller supplied a URL/product to look up, or competitors to research.
  const useWeb = !!productUrl || !!(productData?.competitors && productData.competitors.length > 0)

  const { data, citations, model } = await createStructured<any>({
    tier: "thinking",
    webSearch: useWeb,
    instructions:
      "You are a product marketing and competitive intelligence analyst helping a sales professional. " +
      "Ground product facts in the supplied productData/comparisonTargets" +
      (useWeb ? " and in what you find via web search for the given product/URL and competitors" : "") +
      ". Never invent statistics, prices, market sizes, market shares or company facts: when a figure is not supported by the supplied data" +
      (useWeb ? " or a cited source" : "") +
      ", use 'Unknown' for text figures and 0 for numeric fields, and state uncertainty in the prose. " +
      "Keep feature, advantage and recommendation lists specific to this product and sales context. " +
      "Today's date is " + new Date().toISOString().slice(0, 10) + ".",
    input: JSON.stringify({
      analysisType: analysisType || "comprehensive",
      productUrl: productUrl ?? null,
      productData: productData ?? null,
      comparisonTargets: comparisonTargets ?? [],
      salesContext: salesContext ?? null,
    }),
    schema: FEATURE_ANALYSIS_SCHEMA,
    schemaName: "feature_analysis",
    maxOutputTokens: 5000,
  })

  const overview = data.productOverview
  const comp = data.competitiveAnalysis
  const sales = data.salesImplications
  const objectionHandling: Record<string, string> = {}
  for (const o of sales.objectionHandling ?? []) objectionHandling[o.objection] = o.response

  const featureClusters: Record<string, string[]> = {}
  for (const f of data.coreFeatures ?? []) {
    (featureClusters[f.category] ||= []).push(f.feature)
  }

  const analysis = {
    // Backend-native shape (FeatureAnalysis)
    analysisId: `analysis_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
    productOverview: overview,
    featureAnalysis: {
      coreFeatures: (data.coreFeatures ?? []).map((f: any) => ({
        feature: f.feature,
        category: f.category,
        importance: f.importance,
        differentiation: f.differentiation,
        useCases: f.useCases,
        competitiveAdvantage: f.competitiveAdvantage,
      })),
      featureClusters,
      featureGaps: data.featureGaps,
      innovationOpportunities: data.innovationOpportunities,
    },
    competitiveAnalysis: {
      marketPosition: comp.marketPosition,
      competitiveAdvantages: comp.competitiveAdvantages,
      competitiveDisadvantages: comp.competitiveDisadvantages,
      competitorComparison: (comp.competitorComparison ?? []).map((c: any) => ({
        competitor: c.competitor,
        similarity: c.similarity,
        keyDifferences: c.keyDifferences,
        positioning: c.positioning,
      })),
    },
    salesImplications: {
      idealCustomerProfile: sales.idealCustomerProfile,
      messagingStrategy: { keyMessages: sales.keyMessages, objectionHandling, valueDrivers: sales.valueDrivers },
      pricingStrategy: {
        positioning: sales.pricingPositioning,
        justification: sales.pricingJustification,
        negotiationPoints: sales.negotiationPoints,
      },
    },
    recommendations: {
      immediateActions: data.immediateActions,
      strategicImprovements: data.strategicImprovements,
      competitiveResponses: data.competitiveResponses,
      marketOpportunities: data.marketOpportunities,
    },
    // Added for the FeatureAnalysisStudio UI shape: { productName, analysis: {...} }
    productName: data.productName || overview?.name,
    analysis: {
      summary: data.summary,
      keyFeatures: (data.coreFeatures ?? []).map((f: any) => ({
        name: f.feature,
        description: f.differentiation,
        competitiveAdvantage: f.competitiveAdvantage,
        marketPosition: f.marketPosition,
        adoptionRate: f.adoptionRate,
      })),
      competitiveLandscape: {
        directCompetitors: (comp.competitorComparison ?? []).map((c: any) => ({
          name: c.competitor,
          strengths: c.strengths,
          weaknesses: c.weaknesses,
          marketShare: c.marketShare,
        })),
        indirectCompetitors: comp.indirectCompetitors,
        marketGaps: comp.marketGaps,
      },
      marketInsights: data.marketInsights,
      recommendations: data.recommendationItems,
    },
  }

  return { analysis, model, citations }
}
