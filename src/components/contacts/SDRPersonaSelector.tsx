import React, { useState } from 'react';
import { Contact } from '../../types/contact';
import { OUTBOUND_PERSONAS, OutboundPersonaId } from '../../agents/personas';
import { callNetlify, errorMessage, isDemoContact } from '../../utils/authedFetch';
import { saveSdrDraft } from '../../utils/sdrDraftUtils';
import { ModernButton } from '../ui/ModernButton';
import { SmartTooltip } from '../ui/SmartTooltip';
import {
  Send,
  Users,
  Target,
  MessageSquare,
  Zap,
  Building,
  Globe,
  Star,
  RotateCcw,
  ShoppingCart,
  TrendingUp,
  Calendar,
  UserCheck,
  Heart,
  Award,
  Briefcase,
  Newspaper,
  DollarSign
} from 'lucide-react';

interface SDRPersonaSelectorProps {
  contact: Contact;
  categoryFilter?: string[];
  title?: string;
  description?: string;
}

export const SDRPersonaSelector: React.FC<SDRPersonaSelectorProps> = ({
  contact,
  categoryFilter,
  title = "SDR Personas",
  description = "Select an AI-powered persona to engage with this contact"
}) => {
  const [selectedPersona, setSelectedPersona] = useState<OutboundPersonaId | null>(null);
  const [isRunning, setIsRunning] = useState(false);

  // Filter personas based on category if provided
  const filteredPersonas = categoryFilter
    ? OUTBOUND_PERSONAS.filter(persona => categoryFilter.includes(persona.id))
    : OUTBOUND_PERSONAS;

  // Group personas by category for better organization
  const personaGroups = {
    'Sales & Outreach': filteredPersonas.filter(p =>
      ['cold_saas_founder', 'b2b_saas_sdr', 'high_ticket_coach', 'agency_retainer_builder', 'local_biz_offer', 'd2c_brand_sales'].includes(p.id)
    ),
    'Lifecycle & Nurture': filteredPersonas.filter(p =>
      ['course_creator_nurture', 'trial_to_paid_conversion', 'upsell_cross_sell', 'churn_winback', 'list_reactivation', 'abandoned_cart_recovery'].includes(p.id)
    ),
    'Events & Engagement': filteredPersonas.filter(p =>
      ['webinar_invite', 'webinar_followup', 'community_engagement', 'vip_concierge', 'app_user_onboarding'].includes(p.id)
    ),
    'Partnerships & Growth': filteredPersonas.filter(p =>
      ['influencer_collab_hunter', 'software_affiliate_partnership', 'newsletter_sponsor_outreach', 'affiliate_recruitment', 'partnership_channel_reseller', 'marketplace_seller_outreach', 'ecommerce_wholesale_outreach'].includes(p.id)
    ),
    'Product & Marketing': filteredPersonas.filter(p =>
      ['product_launch_outreach', 'beta_user_recruitment', 'review_testimonial_request', 'product_feedback_research', 'pr_media_outreach', 'investor_update_outreach'].includes(p.id)
    )
  };

  const getPersonaIcon = (personaId: string) => {
    const iconMap: Record<string, React.ComponentType<any>> = {
      'cold_saas_founder': Send,
      'b2b_saas_sdr': Target,
      'high_ticket_coach': Users,
      'agency_retainer_builder': Building,
      'local_biz_offer': Briefcase,
      'd2c_brand_sales': Star,
      'course_creator_nurture': MessageSquare,
      'trial_to_paid_conversion': TrendingUp,
      'upsell_cross_sell': DollarSign,
      'churn_winback': RotateCcw,
      'list_reactivation': Heart,
      'abandoned_cart_recovery': ShoppingCart,
      'webinar_invite': Calendar,
      'webinar_followup': UserCheck,
      'community_engagement': Users,
      'vip_concierge': Award,
      'app_user_onboarding': Zap,
      'influencer_collab_hunter': Star,
      'software_affiliate_partnership': DollarSign,
      'newsletter_sponsor_outreach': Newspaper,
      'affiliate_recruitment': Users,
      'partnership_channel_reseller': Building,
      'marketplace_seller_outreach': ShoppingCart,
      'ecommerce_wholesale_outreach': Building,
      'product_launch_outreach': Zap,
      'beta_user_recruitment': Star,
      'review_testimonial_request': Heart,
      'product_feedback_research': MessageSquare,
      'pr_media_outreach': Newspaper,
      'investor_update_outreach': DollarSign
    };
    return iconMap[personaId] || Target;
  };

  const [runError, setRunError] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<{ subject: string; body: string } | null>(null);
  const [draftStatus, setDraftStatus] = useState<string | null>(null);
  const [lastRunPersona, setLastRunPersona] = useState<OutboundPersonaId | null>(null);
  const [runTimestamp, setRunTimestamp] = useState<Date | null>(null);

  const getSDREndpointForPersona = (personaId: OutboundPersonaId): string => {
    const coldOutreachPersonas = ['cold_saas_founder', 'b2b_saas_sdr', 'high_ticket_coach', 'agency_retainer_builder', 'local_biz_offer', 'd2c_brand_sales'];
    const followUpPersonas = ['course_creator_nurture', 'trial_to_paid_conversion', 'upsell_cross_sell', 'webinar_followup', 'app_user_onboarding'];
    const reactivationPersonas = ['list_reactivation', 'churn_winback'];
    const winBackPersonas = ['abandoned_cart_recovery'];
    const discoveryPersonas = ['product_feedback_research', 'beta_user_recruitment', 'influencer_collab_hunter'];

    if (coldOutreachPersonas.includes(personaId)) return 'cold-email-sdr';
    if (followUpPersonas.includes(personaId)) return 'follow-up-sdr';
    if (reactivationPersonas.includes(personaId)) return 'reactivation-sdr';
    if (winBackPersonas.includes(personaId)) return 'win-back-sdr';
    if (discoveryPersonas.includes(personaId)) return 'discovery-sdr';

    return 'cold-email-sdr';
  };

  const handleRunPersona = async (personaId: OutboundPersonaId) => {
    setSelectedPersona(personaId);
    setIsRunning(true);
    setRunError(null);
    setRunResult(null);
    setDraftStatus(null);

    try {
      const endpoint = getSDREndpointForPersona(personaId);
      const demo = isDemoContact(contact as any);

      const result = await callNetlify<{ subject?: string; body?: string }>(endpoint, {
        contactId: contact.id,
        personaId,
        followUpNumber: 1,
        ...(demo ? { demo: true, contact: { name: contact.name, email: contact.email, company: contact.company, title: contact.title } } : {}),
      });
      setRunResult({ subject: result.subject || '', body: result.body || '' });

      setLastRunPersona(personaId);
      setRunTimestamp(new Date());

    } catch (error) {
      console.error('Failed to run SDR persona:', error);
      setRunError(errorMessage(error, 'Failed to run SDR persona'));
    } finally {
      setIsRunning(false);
      setSelectedPersona(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center space-x-3">
        <div className="p-2 bg-blue-100 rounded-lg">
          <Target className="w-6 h-6 text-blue-600" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-gray-900">{title}</h3>
          <p className="text-sm text-gray-600">{description}</p>
        </div>
      </div>

      {/* AI Indicator */}
      <div className="mb-4 p-3 bg-blue-50 rounded-lg">
        <div className="flex items-center gap-2 mb-2">
          <span className="px-2 py-1 bg-blue-600 text-white text-xs rounded">GPT-5.2 THINKING</span>
          <span className="text-sm text-blue-700">AI-Powered SDR Personas</span>
        </div>
        <p className="text-xs text-blue-600">Click any "Run SDR" button to execute AI-powered outreach campaigns</p>
      </div>

      {/* Persona Groups */}
      {Object.entries(personaGroups).map(([groupName, personas]) => {
        if (personas.length === 0) return null;

        return (
          <div key={groupName} className="space-y-4">
            <h4 className="text-md font-medium text-gray-800 border-b border-gray-200 pb-2">
              {groupName}
            </h4>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {personas.map((persona) => {
                const Icon = getPersonaIcon(persona.id);
                const isSelected = selectedPersona === persona.id;
                const isLoading = isSelected && isRunning;

                return (
                  <div
                    key={persona.id}
                    className="bg-white border border-gray-200 rounded-lg p-4 hover:shadow-md transition-all duration-200"
                  >
                    <div className="flex items-start space-x-3 mb-3">
                      <div className="p-2 bg-gray-100 rounded-lg flex-shrink-0">
                        <Icon className="w-4 h-4 text-gray-600" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <h5 className="font-medium text-gray-900 text-sm leading-tight">
                          {persona.label}
                        </h5>
                        <p className="text-xs text-gray-600 mt-1 line-clamp-2">
                          {persona.description}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between">
                      <div className="text-xs text-gray-500">
                        <span className="font-medium">Tone:</span> {persona.defaultTone}
                      </div>
                      <SmartTooltip featureId={`sdr-persona-${persona.id}`}>
                        <ModernButton
                          variant="outline"
                          size="sm"
                          onClick={() => handleRunPersona(persona.id)}
                          disabled={isRunning}
                          className="text-xs px-3 py-1"
                        >
                          {isLoading ? 'Running...' : 'Run SDR'}
                        </ModernButton>
                      </SmartTooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {runError && (
        <div role="alert" className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          {runError}
        </div>
      )}

      {/* Results Section */}
      {lastRunPersona && runTimestamp && (
        <div className="mb-6 p-4 bg-green-50 border border-green-200 rounded-lg">
          <div className="flex items-center gap-2 mb-2">
            <div className="w-2 h-2 bg-green-500 rounded-full"></div>
            <span className="text-sm font-medium text-green-800">SDR Campaign Executed</span>
          </div>
          <p className="text-sm text-green-700">
            Generated with the <strong>{OUTBOUND_PERSONAS.find(p => p.id === lastRunPersona)?.label}</strong> persona for {contact.firstName || contact.name} at {runTimestamp.toLocaleTimeString()}
          </p>
          {runResult && (
            <div className="mt-3 rounded-md bg-white border border-green-200 p-3 text-sm text-gray-800">
              {runResult.subject && <div className="font-medium mb-1">Subject: {runResult.subject}</div>}
              <div className="whitespace-pre-wrap">{runResult.body}</div>
              <div className="mt-3 flex gap-2">
                <button
                  className="px-3 py-1 text-xs rounded border border-gray-300 bg-white hover:bg-gray-50"
                  onClick={() => navigator.clipboard.writeText(`Subject: ${runResult.subject}\n\n${runResult.body}`).then(() => setDraftStatus('Copied to clipboard.')).catch(() => setRunError('Could not copy to the clipboard.'))}
                >
                  Copy
                </button>
                <button
                  className="px-3 py-1 text-xs rounded bg-blue-600 text-white hover:bg-blue-700"
                  onClick={async () => {
                    const r = await saveSdrDraft({ contactId: contact.id, subject: runResult.subject, body: runResult.body, agentType: lastRunPersona || 'sdr-persona' });
                    if (r.success) setDraftStatus('Draft saved.'); else setRunError(r.error || 'Failed to save draft');
                  }}
                >
                  Save as draft
                </button>
              </div>
              {draftStatus && <div role="status" className="mt-2 text-xs text-green-700">{draftStatus}</div>}
            </div>
          )}
        </div>
      )}

      {/* Info Section */}
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
        <div className="flex items-start space-x-3">
          <Target className="w-5 h-5 text-blue-600 mt-0.5" />
          <div>
            <h4 className="font-medium text-blue-900">About SDR Personas</h4>
            <p className="text-sm text-blue-800 mt-1">
              Each SDR persona is optimized for specific outreach scenarios and communication styles.
              Select the persona that best matches your current engagement goal with {contact.firstName || contact.name}.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};