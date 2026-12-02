import React, { useState, useEffect, useCallback } from 'react';
import { GlassCard } from '../ui/GlassCard';
import { ModernButton } from '../ui/ModernButton';
import { ResearchThinkingAnimation, useResearchThinking } from '../ui/ResearchThinkingAnimation';
import { CitationBadge } from '../ui/CitationBadge';
import { ResearchStatusOverlay, useResearchStatus } from '../ui/ResearchStatusOverlay';
import { Contact } from '../../types';
import { webSearchService } from '../../services/webSearchService';
import { aiJson } from '../../services/aiResponsesClient';
import { contactService } from '../../services/contactService';
import { channelOf } from '../../utils/contactAnalytics';
import { isDemoContact, demoCommunications, demoGeneratedContent, demoWebSearch, demoDelay } from '../../demo/demoFixtures';
import { SDRPersonaSelector } from './SDRPersonaSelector';
import {
  Mail,
  Phone,
  MessageSquare,
  Video,
  Calendar,
  Send,
  Paperclip,
  Smile,
  MoreHorizontal,
  Clock,
  CheckCircle,
  AlertCircle,
  Filter,
  Search,
  Download,
  Settings,
  Linkedin,
  Twitter,
  Facebook,
  Smartphone,
  ExternalLink,
  BarChart3,
  TrendingUp,
  Brain,
  X
} from 'lucide-react';

interface CommunicationRecord {
  id: string;
  type: 'email' | 'call' | 'sms' | 'video' | 'social' | 'meeting';
  direction: 'inbound' | 'outbound';
  subject?: string;
  content: string;
  timestamp: string;
  status: 'sent' | 'delivered' | 'read' | 'replied' | 'failed';
  participants?: string[];
  attachments?: string[];
  platform?: string;
}

interface CommunicationHubProps {
  contact: Contact;
}

const communicationIcons = {
  email: Mail,
  call: Phone,
  sms: MessageSquare,
  video: Video,
  social: MessageSquare,
  meeting: Calendar
};

const statusColors = {
  sent: 'text-blue-600 bg-blue-50',
  delivered: 'text-green-600 bg-green-50',
  read: 'text-purple-600 bg-purple-50',
  replied: 'text-indigo-600 bg-indigo-50',
  failed: 'text-red-600 bg-red-50'
};

type GeneratedKind = 'email' | 'sms' | 'call' | 'meeting' | 'proposal' | 'strategy';

const CONTENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['subject', 'body'],
  properties: { subject: { type: ['string', 'null'] }, body: { type: 'string' } },
} as const;

const KIND_SPEC: Record<GeneratedKind, { label: string; hasSubject: boolean; instruction: string; search: string }> = {
  email: { label: 'follow-up email', hasSubject: true, search: 'recent company news and priorities',
    instruction: 'Write a concise, personalized follow-up email (under 150 words). Reference one specific, verifiable detail from the research if available.' },
  sms: { label: 'SMS', hasSubject: false, search: 'recent company news',
    instruction: 'Write one friendly, professional SMS under 280 characters with a clear, low-pressure ask. No emojis overload, no links.' },
  call: { label: 'call preparation notes', hasSubject: false, search: 'recent company news, leadership and priorities',
    instruction: 'Write call preparation notes: a one-line opener, 3 talking points grounded in the research, 2 discovery questions, and a suggested next step. Use short bullet points.' },
  meeting: { label: 'meeting invite', hasSubject: true, search: 'role and company priorities',
    instruction: 'Write a short meeting-request email proposing a 30-minute call. Offer to work around their schedule; do NOT invent specific dates or times.' },
  proposal: { label: 'proposal email', hasSubject: true, search: 'business challenges and industry trends',
    instruction: 'Write a proposal cover email (under 200 words) tying likely challenges to value, with a clear next step. Do NOT invent statistics, pricing or product claims; use placeholders like [metric] where specifics are needed.' },
  strategy: { label: 'communication strategy', hasSubject: false, search: 'company communication style and priorities',
    instruction: 'Write a communication strategy: recommended channels and cadence, tone, 3 messaging angles, and timing guidance. Use short headed sections.' },
};

const mapActivityToRecord = (a: any): CommunicationRecord | null => {
  const channel = channelOf(a.activity_type);
  if (channel === 'other') return null;
  const type: CommunicationRecord['type'] =
    channel === 'linkedin' ? 'social' : channel === 'meeting' ? 'meeting' : channel;
  const t = String(a.activity_type ?? '').toLowerCase();
  const meta = (a.metadata ?? {}) as Record<string, any>;
  return {
    id: String(a.id ?? `${a.activity_type}-${a.created_at}`),
    type,
    direction: meta['direction'] === 'inbound' || t.includes('received') || t.includes('inbound') ? 'inbound' : 'outbound',
    ...(meta['subject'] ? { subject: String(meta['subject']) } : {}),
    content: String(a.description ?? ''),
    timestamp: String(a.created_at ?? new Date().toISOString()),
    status: (['sent', 'delivered', 'read', 'replied', 'failed'].includes(meta['status']) ? meta['status'] : 'sent') as CommunicationRecord['status'],
  };
};

export const CommunicationHub: React.FC<CommunicationHubProps> = ({ contact }) => {
    const [activeTab, setActiveTab] = useState('timeline');
    const [selectedType, setSelectedType] = useState('all');
    const [isComposing, setIsComposing] = useState(false);
    const [composeType, setComposeType] = useState<'email' | 'sms' | 'call'>('email');
    const [communications, setCommunications] = useState<CommunicationRecord[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [generatedContent, setGeneratedContent] = useState<{
      type: GeneratedKind;
      content: string;
      subject?: string;
      timestamp: Date;
    } | null>(null);
    const [showContentModal, setShowContentModal] = useState(false);
    const [copied, setCopied] = useState(false);

   // Research state management
   const researchThinking = useResearchThinking();
   const researchStatus = useResearchStatus();
   const [researchSources, setResearchSources] = useState<any[]>([]);

  const tabs = [
    { id: 'timeline', label: 'Timeline', icon: Clock },
    { id: 'compose', label: 'Compose', icon: Send },
    { id: 'templates', label: 'Templates', icon: Mail },
    { id: 'analytics', label: 'Analytics', icon: MoreHorizontal }
  ];

  const communicationTypes = [
    { value: 'all', label: 'All Communications' },
    { value: 'email', label: 'Emails' },
    { value: 'call', label: 'Calls' },
    { value: 'sms', label: 'SMS' },
    { value: 'video', label: 'Video Calls' },
    { value: 'social', label: 'Social Media' }
  ];
  const loadCommunications = useCallback(async () => {
    try {
      if (isDemoContact(contact)) {
        setCommunications(demoCommunications());
        return;
      }
      const rows = await contactService.getContactActivities(contact.id);
      setCommunications(rows.map(mapActivityToRecord).filter((r): r is CommunicationRecord => r !== null));
    } catch (err) {
      console.error('Failed to load communication history:', err);
      setCommunications([]);
    }
  }, [contact]);

  useEffect(() => {
    loadCommunications();
  }, [loadCommunications]);

  // Research the contact on the web, then generate content with the Responses API.
  const generateCommunication = async (kind: GeneratedKind) => {
    const spec = KIND_SPEC[kind];
    if ((kind === 'sms' || kind === 'call') && !contact.phone) {
      setError(`Add a phone number for ${contact.name} before preparing a ${spec.label}.`);
      return;
    }

    researchThinking.startResearch(`🔍 Researching ${contact.company} for the ${spec.label}...`);
    try {
      setLoading(true);
      setError(null);

      if (isDemoContact(contact)) {
        // Demo contacts use demo research/content so the demo works with no API key.
        researchThinking.moveToAnalyzing('🌐 Analyzing company news and context...');
        await demoDelay(1000);
        const demoResearch = demoWebSearch(`${contact.company} news`, contact);
        setResearchSources(demoResearch.sources.map((source) => ({ ...source, type: 'company' as const, confidence: 90, timestamp: new Date(), snippet: demoResearch.content.substring(0, 200) + '...' })));
        researchThinking.moveToSynthesizing('✨ Writing with the research...');
        await demoDelay(800);
        const demo = demoGeneratedContent(kind, contact);
        setGeneratedContent({ type: kind, content: demo.body, ...(demo.subject ? { subject: demo.subject } : {}), timestamp: new Date() });
        setShowContentModal(true);
        researchThinking.complete(`✅ Demo ${spec.label} ready`);
        return;
      }

      researchThinking.moveToAnalyzing('🌐 Analyzing company news and context...');
      const who = `${contact.firstName || contact.name} ${contact.lastName || ''}`.trim();
      const research = await webSearchService.searchWithAI(
        `${contact.company} ${who} ${spec.search}`,
        'You are a sales research assistant. Summarize only verifiable facts with sources; say when nothing relevant is found.',
        `Research ${who}${contact.title ? `, ${contact.title},` : ''} at ${contact.company} to help prepare a ${spec.label}.`,
        { searchContextSize: 'medium', task: 'research' }
      );

      setResearchSources(research.sources.map((source) => ({
        url: source.url,
        title: source.title,
        domain: source.domain,
        type: 'company' as const,
        confidence: 85,
        timestamp: new Date(),
        snippet: research.content.substring(0, 200) + '...',
      })));

      researchThinking.moveToSynthesizing('✨ Writing with the research...');
      const result = await aiJson<{ subject: string | null; body: string }>({
        task: 'communication',
        instructions: `You are a helpful sales assistant writing on behalf of the user. ${spec.instruction} Return "subject" as null unless this is an email. Sign off generically (no invented sender name).`,
        input: JSON.stringify({
          contact: { name: contact.name, title: contact.title, company: contact.company, industry: contact.industry, status: contact.status },
          research: research.content,
        }),
        schemaName: 'communication_content',
        schema: CONTENT_SCHEMA as unknown as Record<string, unknown>,
        maxOutputTokens: 4000,
      });

      setGeneratedContent({
        type: kind,
        content: result.body,
        ...(spec.hasSubject && result.subject ? { subject: result.subject } : {}),
        timestamp: new Date(),
      });
      setShowContentModal(true);
      researchThinking.complete(`✅ ${spec.label.charAt(0).toUpperCase()}${spec.label.slice(1)} ready`);
    } catch (err) {
      console.error(`Failed to generate ${spec.label}:`, err);
      researchThinking.complete(`❌ Could not generate ${spec.label}`);
      setError(err instanceof Error ? err.message : `Failed to generate ${spec.label}`);
    } finally {
      setLoading(false);
    }
  };

  const handleQuickCompose = (type: 'email' | 'call' | 'sms') => generateCommunication(type);
  const handleGetCommunicationStrategy = () => generateCommunication('strategy');
  const handleGenerateMeetingInvite = () => generateCommunication('meeting');
  const handleGenerateProposalEmail = () => generateCommunication('proposal');

  const filteredCommunications = selectedType === 'all' 
    ? communications 
    : communications.filter(comm => comm.type === selectedType);

  const formatTimestamp = (timestamp: string) => {
    const date = new Date(timestamp);
    const now = new Date();
    const diffDays = Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));
    
    if (diffDays === 0) return `Today at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    if (diffDays === 1) return `Yesterday at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    return `${date.toLocaleDateString()} at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  };

  return (
    <>
      {/* Research Status Overlay */}
      <ResearchStatusOverlay
        status={researchStatus.status}
        onClose={() => researchStatus.reset()}
        position="top"
        size="md"
      />

      {/* Generated Content Modal */}
      {showContentModal && generatedContent && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl w-full max-w-2xl max-h-[80vh] overflow-hidden flex flex-col shadow-2xl">
            <div className="flex items-center justify-between p-6 border-b border-gray-200">
              <div className="flex items-center space-x-3">
                <div className="p-2 bg-gradient-to-r from-blue-500 to-purple-600 rounded-lg">
                  <Brain className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-gray-900">
                    AI Generated {generatedContent.type === 'meeting' ? 'Meeting Invite' :
                                 generatedContent.type === 'proposal' ? 'Proposal Email' :
                                 generatedContent.type === 'strategy' ? 'Communication Strategy' :
                                 generatedContent.type === 'email' ? 'Follow-up Email' :
                                 generatedContent.type === 'sms' ? 'SMS' : 'Call Preparation'}
                  </h3>
                  <p className="text-sm text-gray-600">Generated {generatedContent.timestamp.toLocaleTimeString()}</p>
                </div>
              </div>
              <button
                onClick={() => setShowContentModal(false)}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6">
              {generatedContent.subject && (
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">Subject</label>
                  <div className="p-3 bg-gray-50 rounded-lg border">
                    <p className="text-gray-900 font-medium">{generatedContent.subject}</p>
                  </div>
                </div>
              )}

              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 mb-2">Content</label>
                <div className="p-4 bg-gray-50 rounded-lg border max-h-96 overflow-y-auto">
                  <pre className="text-gray-900 whitespace-pre-wrap font-sans text-sm leading-relaxed">
                    {generatedContent.content}
                  </pre>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end space-x-3 p-6 border-t border-gray-200 bg-gray-50">
              <ModernButton
                variant="outline"
                onClick={() => setShowContentModal(false)}
              >
                Close
              </ModernButton>
              <ModernButton
                variant="primary"
                onClick={() => {
                  // Copy to clipboard
                  navigator.clipboard.writeText(
                    generatedContent.subject ?
                    `Subject: ${generatedContent.subject}\n\n${generatedContent.content}` :
                    generatedContent.content
                  );
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? 'Copied!' : 'Copy to Clipboard'}
              </ModernButton>
              {generatedContent.type === 'sms' && contact.phone ? (
                <ModernButton
                  variant="primary"
                  onClick={() => {
                    window.open(`sms:${contact.phone}?body=${encodeURIComponent(generatedContent.content)}`, '_blank');
                    setShowContentModal(false);
                  }}
                >
                  Open in Messages
                </ModernButton>
              ) : generatedContent.type === 'email' || generatedContent.type === 'meeting' || generatedContent.type === 'proposal' ? (
                <ModernButton
                  variant="primary"
                  onClick={() => {
                    // Open email client with content
                    const subject = generatedContent.subject || 'AI Generated Content';
                    const body = encodeURIComponent(generatedContent.content);
                    window.open(`mailto:${contact.email}?subject=${encodeURIComponent(subject)}&body=${body}`, '_blank');
                    setShowContentModal(false);
                  }}
                >
                  Open in Email
                </ModernButton>
              ) : null}
            </div>
          </div>
        </div>
      )}

      <div className="space-y-6">
      {error && (
        <div role="alert" className="flex items-start justify-between p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="ml-3 text-red-500 hover:text-red-700" aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-2xl font-bold text-gray-900">Communication Hub</h3>
          <p className="text-gray-600">Unified communication center for {contact.name}</p>
        </div>
        <div className="flex items-center space-x-3">
          <ModernButton variant="outline" size="sm" className="flex items-center space-x-2">
            <Search className="w-4 h-4" />
            <span>Search</span>
          </ModernButton>
          <ModernButton variant="outline" size="sm" className="flex items-center space-x-2">
            <Filter className="w-4 h-4" />
            <span>Filter</span>
          </ModernButton>
          <ModernButton variant="primary" size="sm" onClick={() => setIsComposing(true)} className="flex items-center space-x-2">
            <Send className="w-4 h-4" />
            <span>New Message</span>
          </ModernButton>
        </div>
      </div>

      {/* Communication Stats */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {communicationTypes.slice(1).map((type, index) => {
          const count = communications.filter(c => c.type === type.value).length;
          const colors = ['bg-blue-100 text-blue-600', 'bg-green-100 text-green-600', 'bg-purple-100 text-purple-600', 'bg-orange-100 text-orange-600', 'bg-pink-100 text-pink-600'];
          
          return (
            <GlassCard key={type.value} className="p-4">
              <div className="text-center">
                <div className={`w-8 h-8 rounded-lg ${colors[index]} flex items-center justify-center mx-auto mb-2`}>
                  <span className="text-sm font-bold">{count}</span>
                </div>
                <p className="text-sm font-medium text-gray-900">{type.label}</p>
              </div>
            </GlassCard>
          );
        })}
      </div>

      {/* Main Content */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Communication Timeline */}
        <div className="lg:col-span-2">
          <GlassCard className="p-6">
            <div className="flex items-center justify-between mb-6">
              <h4 className="text-lg font-semibold text-gray-900">Communication Timeline</h4>
              <select
                value={selectedType}
                onChange={(e) => setSelectedType(e.target.value)}
                className="px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {communicationTypes.map(type => (
                  <option key={type.value} value={type.value}>{type.label}</option>
                ))}
              </select>
            </div>
            
            <div className="space-y-4 max-h-96 overflow-y-auto">
              {filteredCommunications.map((comm) => {
                const Icon = communicationIcons[comm.type];
                const statusColor = statusColors[comm.status];
                
                return (
                  <div key={comm.id} className="flex items-start space-x-4 p-4 bg-gray-50 rounded-lg hover:bg-gray-100 transition-colors">
                    <div className={`p-2 rounded-lg ${
                      comm.direction === 'outbound' ? 'bg-blue-100 text-blue-600' : 'bg-green-100 text-green-600'
                    }`}>
                      <Icon className="w-4 h-4" />
                    </div>
                    
                    <div className="flex-1">
                      <div className="flex items-start justify-between mb-1">
                        <div>
                          {comm.subject && (
                            <h5 className="font-semibold text-gray-900 text-sm">{comm.subject}</h5>
                          )}
                          <p className="text-gray-700 text-sm line-clamp-2">{comm.content}</p>
                        </div>
                        <span className={`px-2 py-1 rounded-md text-xs font-medium ${statusColor}`}>
                          {comm.status}
                        </span>
                      </div>
                      
                      <div className="flex items-center justify-between mt-2">
                        <p className="text-xs text-gray-500">{formatTimestamp(comm.timestamp)}</p>
                        <div className="flex items-center space-x-2">
                          {comm.attachments && comm.attachments.length > 0 && (
                            <span className="text-xs text-gray-500 flex items-center">
                              <Paperclip className="w-3 h-3 mr-1" />
                              {comm.attachments.length}
                            </span>
                          )}
                          {comm.platform && (
                            <span className="text-xs text-gray-500">{comm.platform}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </GlassCard>
        </div>

        {/* Quick Actions & Tools */}
        <div className="space-y-6">
          {/* Quick Compose */}
          <GlassCard className="p-6">
            <h4 className="text-lg font-semibold text-gray-900 mb-4">Quick Actions</h4>
            <div className="space-y-3">
              <ModernButton 
                variant="primary" 
                className="w-full flex items-center justify-center space-x-2"
                onClick={() => handleQuickCompose('email')}
                loading={loading}
              >
                <Mail className="w-4 h-4" />
                <span>AI Email</span>
              </ModernButton>
              <ModernButton 
                variant="outline" 
                className="w-full flex items-center justify-center space-x-2"
                onClick={() => handleQuickCompose('call')}
              >
                <Phone className="w-4 h-4" />
                <span>Start Call</span>
              </ModernButton>
              <ModernButton 
                variant="outline" 
                className="w-full flex items-center justify-center space-x-2"
                onClick={() => handleQuickCompose('sms')}
              >
                <MessageSquare className="w-4 h-4" />
                <span>AI SMS</span>
              </ModernButton>
              <ModernButton variant="outline" className="w-full flex items-center justify-center space-x-2">
                <Video className="w-4 h-4" />
                <span>Video Call</span>
              </ModernButton>
              <ModernButton variant="outline" className="w-full flex items-center justify-center space-x-2">
                <Calendar className="w-4 h-4" />
                <span>Schedule Meeting</span>
              </ModernButton>
            </div>
          </GlassCard>

          {/* AI Writing Assistant */}
          <GlassCard className="p-6">
            <h4 className="text-lg font-semibold text-gray-900 mb-4">AI Writing Assistant</h4>
            <div className="space-y-3">
              <button 
                className="w-full text-left p-3 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors"
                onClick={() => handleQuickCompose('email')}
              >
                <p className="font-medium text-blue-900 text-sm">Follow-up Email</p>
                <p className="text-blue-700 text-xs">AI-generated follow-up based on last interaction</p>
              </button>
              <button
                className="w-full text-left p-3 bg-green-50 hover:bg-green-100 rounded-lg transition-colors"
                onClick={handleGenerateMeetingInvite}
                disabled={loading}
              >
                <p className="font-medium text-green-900 text-sm">Meeting Invite</p>
                <p className="text-green-700 text-xs">Smart scheduling with optimal time suggestions</p>
              </button>
              <button
                className="w-full text-left p-3 bg-purple-50 hover:bg-purple-100 rounded-lg transition-colors"
                onClick={handleGenerateProposalEmail}
                disabled={loading}
              >
                <p className="font-medium text-purple-900 text-sm">Proposal Email</p>
                <p className="text-purple-700 text-xs">Personalized proposal based on contact profile</p>
              </button>
              <button 
                className="w-full text-left p-3 bg-orange-50 hover:bg-orange-100 rounded-lg transition-colors"
                onClick={handleGetCommunicationStrategy}
              >
                <p className="font-medium text-orange-900 text-sm">AI Strategy</p>
                <p className="text-orange-700 text-xs">Get optimal communication strategy for this contact</p>
              </button>
            </div>
          </GlassCard>

          {/* Communication Preferences */}
          <GlassCard className="p-6">
            <h4 className="text-lg font-semibold text-gray-900 mb-4">Preferences</h4>
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-700">Preferred Channel</span>
                <span className="text-sm font-medium text-gray-900">Email</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-700">Best Time</span>
                <span className="text-sm font-medium text-gray-900">Tue-Thu 2-4 PM</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-700">Response Rate</span>
                <span className="text-sm font-medium text-green-600">85%</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-700">Avg Response Time</span>
                <span className="text-sm font-medium text-gray-900">4.2 hours</span>
              </div>
              <div className="pt-3 border-t border-gray-200">
                <ModernButton
                  variant="outline"
                  size="sm"
                  onClick={handleGetCommunicationStrategy}
                  className="w-full"
                  loading={loading}
                >
                  <Brain className="w-4 h-4 mr-2" />
                  Get AI Strategy
                </ModernButton>
              </div>
            </div>
          </GlassCard>
        </div>
      </div>
    </div>
    </>
  );
};