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
import { contactService } from '../../services/contactService';
import { ContactEnrichmentData } from '../../services/aiEnrichmentService';
import { useContactTabs } from '../../hooks/useContactTabs';
import { useContactEditing } from '../../hooks/useContactEditing';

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
  // Saving requires a real update handler; without one, saves fail loudly instead of silently succeeding.
  const handleUpdate: (id: string, updates: Partial<Contact>) => Promise<Contact> =
    onUpdate ||
    (() => Promise.reject(new Error('No update handler provided to ContactDetailView')));
  // State management
  const { activeTab, changeTab } = useContactTabs('overview');
  const researchStatus = useResearchStatus();
  const editing = useContactEditing({ contact, onUpdate: handleUpdate });

  // Modal states
  const [showEmailComposer, setShowEmailComposer] = useState(false);
  const [showCallHandler, setShowCallHandler] = useState(false);
  const [showSMSComposer, setShowSMSComposer] = useState(false);
  const [showAISettings, setShowAISettings] = useState(false);
  const [showAPIConfig, setShowAPIConfig] = useState(false);

  // Enrichment state
  const [lastEnrichment, setLastEnrichment] = useState<ContactEnrichmentData | null>(null);
  const [isEnriching, setIsEnriching] = useState(false);

  // Communication handlers
  const logActivity = async (type: string, description: string, metadata: Record<string, unknown>) => {
    try {
      await contactService.addContactActivity(contact.id, type, description, metadata);
    } catch (error) {
      console.warn('Could not log contact activity:', error);
    }
  };

  const handleEmailSent = async (emailData: any) => {
    await logActivity('email_sent', `Email sent: ${emailData?.subject ?? ''}`.trim(), { emailId: emailData?.id });
  };

  const handleCallComplete = async (callData: any) => {
    await logActivity('call_completed', 'Call completed', { outcome: callData?.outcome, duration: callData?.duration });
  };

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
            editing={editing}
            researchStatus={researchStatus}
            onSendEmail={() => setShowEmailComposer(true)}
            onMakeCall={() => setShowCallHandler(true)}
            onSendSMS={() => setShowSMSComposer(true)}
            onOpenTab={changeTab}
          />

          {/* Main Content Area */}
          <div className="flex-1 flex flex-col h-full min-w-0">
            {/* Header */}
            <ContactHeader
              activeTab={activeTab}
              onTabChange={changeTab}
              contact={editing.editedContact}
              isEditing={editing.isEditing}
              isSaving={editing.isSaving}
              onEdit={() => editing.setIsEditing(true)}
              onSave={editing.handleSave}
              onCancel={editing.handleCancel}
              onToggleFavorite={editing.handleToggleFavorite}
              onClose={onClose}
            />

            {/* Tab Content */}
            <div className="flex-1 overflow-y-auto bg-gray-50 dark:bg-gray-900 min-h-0">
              <ErrorBoundary>
                <Suspense fallback={<div className="p-6 text-center">Loading...</div>}>
                  {activeTab === 'overview' && (
                    <ContactOverviewTab
                      contact={editing.editedContact}
                      isEditing={editing.isEditing}
                      editingField={editing.editingField}
                      onEditField={editing.handleEditField}
                      onStartEditingField={editing.handleStartEditingField}
                      onSaveField={editing.handleSaveField}
                      onToggleEditing={() => (editing.isEditing ? editing.handleCancel() : editing.setIsEditing(true))}
                      onAddCustomField={editing.handleAddCustomField}
                      onRemoveCustomField={editing.handleRemoveCustomField}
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
      />

      <AISettingsPanel
        isOpen={showAISettings}
        onClose={() => setShowAISettings(false)}
        onSettingsChange={(settings) => {
          console.log('AI Settings updated:', settings);
        }}
      />

      <APIConfigurationPanel
        isOpen={showAPIConfig}
        onClose={() => setShowAPIConfig(false)}
      />
    </>
  );
};