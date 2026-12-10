// AI Contact Enrichment Service - OpenAI & Gemini Integration
import { logger } from './logger.service';
import { supabase } from './supabaseClient';
import { aiProxyFetch } from './aiProxy';

export interface ContactEnrichmentData {
  firstName?: string;
  lastName?: string;
  name?: string;
  email?: string;
  phone?: string;
  title?: string;
  company?: string;
  industry?: string;
  location?: {
    city?: string;
    state?: string;
    country?: string;
  };
  socialProfiles?: {
    linkedin?: string;
    twitter?: string;
    facebook?: string;
    website?: string;
  };
  avatar?: string;
  bio?: string;
  notes?: string;
  confidence?: number;
  enrichmentType?: 'real' | 'mock' | 'gpt5' | 'real_time'; // NEW: Track enrichment type
  isMockData?: boolean; // NEW: Flag for mock data
}

export interface AIProvider {
  name: 'openai' | 'gemini' | 'gpt5';
  enabled: boolean;
  apiKey?: string;
}

class AIEnrichmentService {
  // AI calls are made server-side (ai-proxy / Supabase edge functions); no provider keys live in the browser.
  private providers: AIProvider[] = [
    { name: 'openai', enabled: true },
  ];

  async enrichContactByEmail(
    email: string
  ): Promise<ContactEnrichmentData> {
    logger.info(`Enriching contact by email: ${email}`);

    try {
      const emailParts = email.split('@');
      if (emailParts.length !== 2) {
        throw new Error('Invalid email format');
      }

      const domain = emailParts[1]!;
      const prompt = `Based on the email domain "${domain}", provide information about the company as JSON: {"name": "Company Name", "industry": "Industry", "size": "Small | Medium | Large | Enterprise", "description": "Brief description"}. Only state what you actually know about this company; use null for any field you are not confident about. Do not guess.`;

      const response = await aiProxyFetch('chat', {
        model: 'gpt-5.2',
        messages: [{ role: 'user', content: prompt }],
        response_format: { type: 'json_object' },
        max_completion_tokens: 400
      });

      if (!response.ok) {
        throw new Error(`AI enrichment failed: ${response.status}`);
      }

      const data = await response.json();
      const aiResponse = data.choices[0]?.message?.content;

      const enrichedData: ContactEnrichmentData = {
        email,
        confidence: 75,
        enrichmentType: 'real',
        isMockData: false
      };

      if (aiResponse) {
        try {
          const companyData = JSON.parse(aiResponse);
          if (companyData.name) enrichedData.company = companyData.name;
          if (companyData.industry) enrichedData.industry = companyData.industry;
          if (companyData.description) enrichedData.notes = `AI Enrichment: ${companyData.description}`;
        } catch (parseError) {
          logger.warn('Failed to parse AI response, using basic enrichment');
          enrichedData.notes = 'AI enrichment completed with basic analysis';
        }
      }

      logger.info('Contact enriched successfully');
      return enrichedData;

    } catch (error) {
      // Surface the failure instead of returning fabricated mock data as if it were real
      logger.error('Email enrichment failed', error as Error);
      throw error;
    }
  }

  async enrichContactByName(firstName: string, lastName: string, company?: string): Promise<ContactEnrichmentData> {
    logger.info(`Enriching contact by name: ${firstName} ${lastName} ${company ? `at ${company}` : ''}`);


    try {
      const { data, error } = await supabase.functions.invoke('ai-enrichment', {
        body: {
          type: 'name',
          name: `${firstName} ${lastName}`,
          firstName,
          lastName,
          company,
          contactId: 'client-enrichment-request'
        }
      });

      if (error) {
        throw error;
      }
      logger.info(`Contact enriched successfully by name`);
      return data.success ? data.data || data : data;
    } catch (error) {
      logger.error('Contact enrichment by name failed', error as Error);
      throw error;
    }
  }

  async enrichContactByLinkedIn(linkedinUrl: string): Promise<ContactEnrichmentData> {
    logger.info(`Enriching contact by LinkedIn URL: ${linkedinUrl}`);


    try {
      const { data, error } = await supabase.functions.invoke('ai-enrichment', {
        body: {
          type: 'linkedin',
          linkedin: linkedinUrl,
          contactId: 'client-enrichment-request'
        }
      });

      if (error) {
        throw error;
      }
      logger.info(`Contact enriched successfully by LinkedIn`);
      return data.success ? data.data || data : data;
    } catch (error) {
      logger.error('Contact enrichment by LinkedIn failed', error as Error);
      throw error;
    }
  }

  async enrichContactBySocialNetwork(platform: string, profileUrl: string): Promise<ContactEnrichmentData> {
    logger.info(`Enriching contact by ${platform} URL: ${profileUrl}`);


    try {
      const { data, error } = await supabase.functions.invoke('ai-enrichment', {
        body: {
          type: 'social_network',
          platform: platform,
          profileUrl: profileUrl,
          contactId: 'client-enrichment-request'
        }
      });

      if (error) {
        throw error;
      }
      logger.info(`Contact enriched successfully by ${platform}`);
      return data.success ? data.data || data : data;
    } catch (error) {
      logger.error(`Contact enrichment by ${platform} failed`, error as Error);
      throw error;
    }
  }

  async enrichContactByMultipleSocialNetworks(socialProfiles: {
    linkedin?: string;
    twitter?: string;
    facebook?: string;
    instagram?: string;
    whatsapp?: string;
    website?: string;
  }): Promise<ContactEnrichmentData> {
    logger.info(`Enriching contact by multiple social networks: ${Object.keys(socialProfiles).length} profiles`);


    try {
      const { data, error } = await supabase.functions.invoke('ai-enrichment', {
        body: {
          type: 'multi_social',
          socialProfiles: socialProfiles,
          contactId: 'client-enrichment-request'
        }
      });

      if (error) {
        throw error;
      }
      logger.info(`Contact enriched successfully by multiple social networks`);
      return data.success ? data.data || data : data;
    } catch (error) {
      logger.error('Contact enrichment by multiple social networks failed', error as Error);
      throw error;
    }
  }

  // NEW: Multi-modal enrichment with GPT-5
  async enrichContactMultiModal(
    contactData: {
      email?: string;
      name?: string;
      company?: string;
      linkedin?: string;
      images?: string[];
      documents?: string[];
    },
    options: {
      useGPT5?: boolean;
      includeWebResearch?: boolean;
      realTimeUpdates?: boolean;
    } = {}
  ): Promise<ContactEnrichmentData> {
    logger.info(`Multi-modal enrichment for contact: ${contactData.name || contactData.email}`);

    try {
      const { data, error } = await supabase.functions.invoke('ai-enrichment', {
        body: {
          type: 'multi_modal',
          contactData,
          options: {
            useGPT5: options.useGPT5,
            includeWebResearch: options.includeWebResearch,
            realTimeUpdates: options.realTimeUpdates,
            ...options
          },
          contactId: 'multi-modal-enrichment-request'
        }
      });

      if (error) throw error;

      logger.info(`Multi-modal enrichment completed with ${options.useGPT5 ? 'GPT-5' : 'standard AI'}`);
      return {
        ...data,
        enrichmentType: options.useGPT5 ? 'gpt5' : 'real',
        isMockData: false
      };
    } catch (error) {
      logger.error('Multi-modal enrichment failed', error as Error);
      throw error;
    }
  }

  // NEW: Real-time enrichment with web data
  async enrichContactRealTime(
    contactData: Partial<ContactEnrichmentData>,
    webContext?: {
      searchQuery?: string;
      industryData?: any;
      companyNews?: any[];
    }
  ): Promise<ContactEnrichmentData> {
    logger.info(`Real-time enrichment for contact`);

    try {
      const { data, error } = await supabase.functions.invoke('ai-enrichment', {
        body: {
          type: 'real_time',
          contactData,
          webContext,
          contactId: 'real-time-enrichment-request'
        }
      });

      if (error) throw error;

      logger.info(`Real-time enrichment completed`);
      return {
        ...data,
        enrichmentType: 'real_time',
        isMockData: false
      };
    } catch (error) {
      logger.error('Real-time enrichment failed', error as Error);
      throw error;
    }
  }

  // NEW: Quality scoring for enriched data
  calculateEnrichmentQuality(data: ContactEnrichmentData): {
    overallScore: number;
    breakdown: {
      dataCompleteness: number;
      sourceReliability: number;
      recencyScore: number;
      consistencyScore: number;
    };
    recommendations: string[];
  } {
    let score = 0;
    const breakdown = {
      dataCompleteness: 0,
      sourceReliability: 0,
      recencyScore: 0,
      consistencyScore: 0
    };

    // Data completeness scoring
    const fields = ['firstName', 'lastName', 'email', 'phone', 'title', 'company', 'industry'];
    const filledFields = fields.filter(field => data[field as keyof ContactEnrichmentData]);
    breakdown.dataCompleteness = (filledFields.length / fields.length) * 100;

    // Source reliability scoring
    if (data.enrichmentType === 'gpt5') {
      breakdown.sourceReliability = 95;
    } else if (data.enrichmentType === 'real') {
      breakdown.sourceReliability = 85;
    } else {
      breakdown.sourceReliability = 60;
    }

    // Recency scoring (simplified)
    breakdown.recencyScore = data.confidence || 70;

    // Consistency scoring (simplified)
    breakdown.consistencyScore = 80; // Would implement actual consistency checks

    score = (breakdown.dataCompleteness * 0.4) +
            (breakdown.sourceReliability * 0.3) +
            (breakdown.recencyScore * 0.2) +
            (breakdown.consistencyScore * 0.1);

    const recommendations = [];
    if (breakdown.dataCompleteness < 70) recommendations.push('Add more contact information for better enrichment');
    if (breakdown.sourceReliability < 80) recommendations.push('Consider using GPT-5 for higher accuracy');
    if (breakdown.recencyScore < 75) recommendations.push('Update contact data for fresher insights');

    return {
      overallScore: Math.round(score),
      breakdown,
      recommendations
    };
  }

  async findContactImage(name: string, company?: string): Promise<string> {
    logger.info(`Finding contact image for: ${name}${company ? ` at ${company}` : ''}`);


    try {
      const { data, error } = await supabase.functions.invoke('ai-enrichment', {
        body: {
          type: 'image',
          name,
          company,
          contactId: 'client-enrichment-request'
        }
      });

      if (error) {
        throw error;
      }
      logger.info(`Found contact image successfully`);
      return data.imageUrl || '';
    } catch (error) {
      logger.error('Finding contact image failed', error as Error);
      throw error;
    }
  }

  async bulkEnrichContacts(contacts: Array<{email?: string, name?: string, company?: string}>): Promise<ContactEnrichmentData[]> {
    logger.info(`Bulk enriching ${contacts.length} contacts`);
    
    
    try {
      const { data, error } = await supabase.functions.invoke('ai-enrichment', {
        body: {
          contactId: 'client-bulk-enrichment-request',
          contacts,
          type: 'bulk',
          options: {
            maxConcurrency: 5,
            timeout: 60000
          }
        }
      });
      
      if (error) {
        throw error;
      }
      
      const enrichedContacts = data.success ? data.data || [] : [];
      logger.info(`Successfully bulk enriched ${enrichedContacts.length} contacts`);
      return enrichedContacts;
    } catch (error) {
      logger.error('Bulk contact enrichment failed', error as Error);
      throw error;
    }
  }

  // Providers are configured server-side, so enrichment is always attempted
  private hasConfiguredProviders(): boolean {
    return this.providers.some(p => p.enabled);
  }
}

export const aiEnrichmentService = new AIEnrichmentService();
