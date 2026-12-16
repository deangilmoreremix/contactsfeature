import React, { useState, Suspense, lazy } from 'react';
import { ResearchStatusOverlay, useResearchStatus } from '../ui/ResearchStatusOverlay';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { QuickEmailComposer } from '../contacts/QuickEmailComposer';
import { QuickCallHandler } from '../contacts/QuickCallHandler';
import { QuickSMSComposer } from '../contacts/QuickSMSComposer';
import { AISettingsPanel } from '../ai-sales-intelligence/AISettingsPanel';
import { APIConfigurationPanel } from '../ui/APIConfigurationPanel';
import { ContactSidebar } from '../contacts/ContactSidebar';
import { ContactHeader } from '../contacts/ContactHeader';
import { Contact } from '../../types/contact';
import { ContactEnrichmentData } from '../../services/aiEnrichmentService';
import { useContactTabs } from '../../hooks/useContactTabs';
import { useContactEditing } from '../../hooks/useContactEditing';
import { useContactStore } from '../../hooks/useContactStore';
import { journeyService } from '../../services/journeyService';
import type { CallData } from '../contacts/QuickCallHandler';
import type { SMSData } from '../contacts/QuickSMSComposer';
import { X } from 'lucide-react';

// Lazy load tab components for better performance
const ContactOverviewTab = lazy(() => import('../contacts/ContactOverviewTab').then(module => ({ default: module.ContactOverviewTab })));
const ContactSalesIntelligenceTab = lazy(() => import('../contacts/ContactSalesIntelligenceTab').then(module => ({ default: module.ContactSalesIntelligenceTab })));
const ContactPlaybooksTab = lazy(() => import('../contacts/ContactPlaybooksTab').then(module => ({ default: module.ContactPlaybooksTab })));
const ContactJourneyTimeline = lazy(() => import('../contacts/ContactJourneyTimeline').then(module => ({ default: module.ContactJourneyTimeline })));
const ContactAnalytics = lazy(() => import('../contacts/ContactAnalytics').then(module => ({ default: module.ContactAnalytics })));
const CommunicationHub = lazy(() => import('../contacts/CommunicationHub').then(module => ({ default: module.CommunicationHub })));
const AutomationPanel = lazy(() => import('../contacts/AutomationPanel').then(module => ({ default: module.AutomationPanel })));
const AIInsightsPanel = lazy(() => import('../contacts/AIInsightsPanel').then(module => ({ default: module.AIInsightsPanel })));
const ContactEmailPanel = lazy(() => import('../contacts/ContactEmailPanel').then(module => ({ default: module.ContactEmailPanel })));
const ContactOutboundAgentPanel = lazy(() => import('../contacts/ContactOutboundAgentPanel').then(module => ({ default: module.ContactOutboundAgentPanel })));
const ContactSDRPanel = lazy(() => import('../contacts/ContactSDRPanel').then(module => ({ default: module.ContactSDRPanel })));

interface ContactDetailViewProps {
  contact: Contact;
  isOpen: boolean;
  onClose: () => void;
  onUpdate?: (id: string, updates: Partial<Contact>) => Promise<Contact>;
}

export const ContactDetailView: React.FC<ContactDetailViewProps> = ({
  contact,
  isOpen,
  onClose,
  onUpdate
}) => {
  // Persist through the caller's handler, or the contact store when none is given.
  const storeUpdateContact = useContactStore((state) => state.updateContact);
  const handleUpdate: (id: string, updates: Partial<Contact>) => Promise<Contact> = onUpdate ?? storeUpdateContact;

  // Edit mode, field edits, favorite, social links and custom fields.
  const editing = useContactEditing({ contact, onUpdate: handleUpdate });
  const [actionError, setActionError] = useState<string | null>(null);
  // State management
  const { activeTab, changeTab } = useContactTabs('overview');
  const researchStatus = useResearchStatus();

  // Modal states
  const [showEmailComposer, setShowEmailComposer] = useState(false);
  const [showCallHandler, setShowCallHandler] = useState(false);
  const [showSMSComposer, setShowSMSComposer] = useState(false);
  const [showAISettings, setShowAISettings] = useState(false);
  const [showAPIConfig, setShowAPIConfig] = useState(false);

  // Enrichment state
  const [lastEnrichment, setLastEnrichment] = useState<ContactEnrichmentData | null>(null);
  const [isEnriching, setIsEnriching] = useState(false);

  // Demo contacts are in-memory only, so nothing is written to the journey table for them.
  const logJourneyEvent = async (title: string, description: string, channel: string, metadata: Record<string, unknown>) => {
    if (contact.isMockData) return;
    const created = await journeyService.createJourneyEvent({
      contact_id: contact.id,
      event_type: 'interaction',
      title,
      description,
      channel,
      metadata
    });
    if (!created) {
      throw new Error('The action succeeded but could not be recorded in the contact journey.');
    }
  };

  const markConnected = async () => {
    await handleUpdate(contact.id, { lastConnected: new Date().toISOString() });
  };

  const handleEmailSent = async (emailData: { to: string; subject: string }) => {
    try {
      setActionError(null);
      await logJourneyEvent('Email sent', emailData.subject, 'email', { to: emailData.to });
      await markConnected();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not record the email.');
    }
  };

  const handleCallComplete = async (callData: CallData) => {
    setActionError(null);
    const parts = [`Outcome: ${callData.outcome.replace('_', ' ')}`, `Duration: ${callData.duration}s`];
    if (callData.notes.trim()) parts.push(callData.notes.trim());
    if (callData.followUpRequired) {
      parts.push(callData.followUpDate ? `Follow-up: ${callData.followUpDate.toLocaleString()}` : 'Follow-up needed');
    }
    await logJourneyEvent('Phone call', parts.join(' | '), 'phone', {
      outcome: callData.outcome,
      duration: callData.duration,
      followUpRequired: callData.followUpRequired,
      followUpDate: callData.followUpDate?.toISOString() ?? null
    });
    if (callData.outcome === 'completed') await markConnected();
  };

  const handleSmsOpened = async (smsData: SMSData) => {
    try {
      setActionError(null);
      await logJourneyEvent('SMS drafted in messaging app', smsData.message, 'sms', { to: smsData.to });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not record the SMS.');
    }
  };

  const displayContact = editing.editedContact;
  const bannerError = actionError ?? editing.error;

  if (!isOpen) return null;

  return (
    <>
      {/* Research Status Overlay */}
      <ResearchStatusOverlay
        status={researchStatus.status}
        onClose={() => researchStatus.reset()}
        position="top"
        size="md"
      />

      <div className="fixed inset-0 bg-black/95 dark:bg-gray-900 backdrop-blur-md z-[60] flex items-center justify-center p-2 animate-fade-in">
        <div
          className="bg-white dark:bg-gray-800 rounded-none w-full max-w-[95vw] h-[95vh] overflow-hidden flex animate-scale-in shadow-2xl"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              onClose();
            }
          }}
        >
          {/* Sidebar */}
          <ContactSidebar
            contact={contact}
            onClose={onClose}
            onUpdate={handleUpdate}
            lastEnrichment={lastEnrichment}
            setLastEnrichment={setLastEnrichment}
            isEnriching={isEnriching}
            setIsEnriching={setIsEnriching}
            onComposeEmail={() => changeTab('email')}
            onQuickEmail={() => setShowEmailComposer(true)}
            onCall={() => setShowCallHandler(true)}
            onSMS={() => setShowSMSComposer(true)}
            onOpenFiles={() => changeTab('journey')}
          />

          {/* Main Content Area */}
          <div className="flex-1 flex flex-col h-full min-w-0">
            {/* Header */}
            <ContactHeader
              activeTab={activeTab}
              onTabChange={changeTab}
              contact={displayContact}
              isEditing={editing.isEditing}
              isSaving={editing.isSaving}
              onEdit={() => editing.setIsEditing(true)}
              onSave={() => { void editing.handleSave(); }}
              onCancel={editing.handleCancel}
              onToggleFavorite={() => { void editing.handleToggleFavorite(); }}
              onClose={onClose}
            />

            {bannerError && (
              <div className="flex items-start justify-between px-5 py-2 bg-red-50 border-b border-red-200 text-sm text-red-700" role="alert">
                <span>{bannerError}</span>
                <button
                  onClick={() => { setActionError(null); editing.setError(null); }}
                  className="ml-3 text-red-500 hover:text-red-700"
                  aria-label="Dismiss error"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Tab Content */}
            <div className="flex-1 overflow-y-auto bg-gray-50 dark:bg-gray-900 min-h-0">
              <ErrorBoundary>
                <Suspense fallback={<div className="p-6 text-center">Loading...</div>}>
                  {activeTab === 'overview' && (
                    <ContactOverviewTab
                      contact={displayContact}
                      isEditing={editing.isEditing}
                      editingField={editing.editingField}
                      onEditField={editing.handleEditField}
                      onStartEditingField={editing.handleStartEditingField}
                      onSaveField={() => { void editing.handleSaveField(); }}
                      onToggleEditing={() => (editing.isEditing ? editing.handleCancel() : editing.setIsEditing(true))}
                      onAddCustomField={(name, value) => editing.handleAddCustomField(name, value)}
                      onRemoveCustomField={editing.handleRemoveCustomField}
                      onUpdate={handleUpdate}
                      lastEnrichment={lastEnrichment}
                    />
                  )}

                  {activeTab === 'journey' && (
                    <div className="p-6">
                      <ContactJourneyTimeline contact={contact} />
                    </div>
                  )}

                  {activeTab === 'analytics' && (
                    <div className="p-6">
                      <ContactAnalytics contact={contact} />
                    </div>
                  )}

                  {activeTab === 'communication' && (
                    <div className="p-6">
                      <CommunicationHub contact={contact} />
                    </div>
                  )}

                  {activeTab === 'automation' && (
                    <div className="p-6">
                      <AutomationPanel contact={contact} />
                    </div>
                  )}

                  {activeTab === 'sales-intelligence' && (
                    <ContactSalesIntelligenceTab
                      contact={contact}
                      showAPIConfig={showAPIConfig}
                      setShowAPIConfig={setShowAPIConfig}
                      showAISettings={showAISettings}
                      setShowAISettings={setShowAISettings}
                    />
                  )}

                  {activeTab === 'playbooks' && (
                    <ContactPlaybooksTab
                      contact={contact}
                      showAPIConfig={showAPIConfig}
                      setShowAPIConfig={setShowAPIConfig}
                      showAISettings={showAISettings}
                      setShowAISettings={setShowAISettings}
                    />
                  )}

                  {activeTab === 'ai-insights' && (
                    <div className="p-6">
                      <AIInsightsPanel contact={contact} />
                    </div>
                  )}

                  {activeTab === 'email' && (
                    <div className="p-6">
                      <ContactEmailPanel contact={contact} />
                    </div>
                  )}

                  {activeTab === 'agents' && (
                    <div className="p-6">
                      <ContactOutboundAgentPanel contact={contact} />
                    </div>
                  )}

                  {activeTab === 'sdr-agents' && (
                    <div className="p-6">
                      <ContactSDRPanel contact={contact} />
                    </div>
                  )}
                </Suspense>
              </ErrorBoundary>
            </div>
          </div>
        </div>
      </div>

      {/* Modals */}
      <QuickEmailComposer
        contact={contact}
        isOpen={showEmailComposer}
        onClose={() => setShowEmailComposer(false)}
        onSend={handleEmailSent}
      />

      <QuickCallHandler
        contact={contact}
        isOpen={showCallHandler}
        onClose={() => setShowCallHandler(false)}
        onCallComplete={handleCallComplete}
      />

      <QuickSMSComposer
        contact={contact}
        isOpen={showSMSComposer}
        onClose={() => setShowSMSComposer(false)}
        onSend={handleSmsOpened}
      />

      <AISettingsPanel
        isOpen={showAISettings}
        onClose={() => setShowAISettings(false)}
      />

      <APIConfigurationPanel
        isOpen={showAPIConfig}
        onClose={() => setShowAPIConfig(false)}
      />
    </>
  );
};