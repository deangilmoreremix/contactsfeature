import React from 'react';
import { AvatarUpload } from '../ui/AvatarUpload';
import { Contact } from '../../types/contact';
import { useResearchStatus } from '../ui/ResearchStatusOverlay';
import { aiEnrichmentService, ContactEnrichmentData } from '../../services/aiEnrichmentService';
import { isDemoContact, demoEnrichment, demoDelay } from '../../demo/demoFixtures';
import { ApiKeyRequired, useKeyError } from '../settings/ApiKeyRequired';
import { useContactEditing } from '../../hooks/useContactEditing';
import {
  X, Edit, Mail, Phone, Plus, MessageSquare, FileText, 
  User, Globe, Clock, Building, Brain, 
  Zap, Database, Target,
  Search, Sparkles, Wand2, Heart} from 'lucide-react';
import {
  interestColors,
  interestLabels,
  sourceColors,
  socialPlatforms,
  quickSourceSuggestions
} from '../../constants/contactConstants';

interface ContactSidebarProps {
  contact: Contact;
  onClose: () => void;
  onUpdate?: (id: string, updates: Partial<Contact>) => Promise<Contact>;
  lastEnrichment: ContactEnrichmentData | null;
  setLastEnrichment: (enrichment: ContactEnrichmentData | null) => void;
  isEnriching: boolean;
  setIsEnriching: (enriching: boolean) => void;
  editing: ReturnType<typeof useContactEditing>;
  researchStatus: ReturnType<typeof useResearchStatus>;
  onSendEmail: () => void;
  onMakeCall: () => void;
  onSendSMS: () => void;
  onOpenTab: (tabId: string) => void;
}

export const ContactSidebar: React.FC<ContactSidebarProps> = ({
  contact,
  onClose,
  onUpdate,
  lastEnrichment,
  setLastEnrichment,
  isEnriching,
  setIsEnriching,
  editing,
  researchStatus,
  onSendEmail,
  onMakeCall,
  onSendSMS,
  onOpenTab
}) => {
  const { keyError, captureKeyError, clearKeyError } = useKeyError();
  const {
    isEditing,
    setIsEditing,
    editedContact,
    setEditedContact,
    handleToggleFavorite,
    handleEditField,
    handleStartEditingField,
    handleSaveField,
    handleAddCustomField,
    handleRemoveCustomField,
    showAddField,
    setShowAddField,
    newFieldName,
    setNewFieldName,
    newFieldValue,
    setNewFieldValue,
    handleAddSocialProfile,
    handleAddSourceToContact,
    handleRemoveSource,
    handleChangeInterestLevel,
    showAddSocial,
    setShowAddSocial,
    selectedSocialPlatform,
    setSelectedSocialPlatform,
    socialFieldValue,
    setSocialFieldValue,
    showAddSource,
    setShowAddSource,
    addSource,
    setAddSource,
    editInterestLevel,
    setEditInterestLevel,
    editingField
  } = editing;

  const handleAIEnrichment = async (enrichmentData: ContactEnrichmentData) => {
    setLastEnrichment(enrichmentData);
    setIsEnriching(true);

    try {
      // Apply enrichment data to contact
      const updates: any = {};

      if (enrichmentData.phone && !editedContact.phone) {
        updates.phone = enrichmentData.phone;
      }
      if (enrichmentData.industry && !editedContact.industry) {
        updates.industry = enrichmentData.industry;
      }
      if (enrichmentData.title && !editedContact.title) {
        updates.title = enrichmentData.title;
      }
      if (enrichmentData.avatar && enrichmentData.avatar !== editedContact.avatarSrc) {
        updates.avatarSrc = enrichmentData.avatar;
      }
      if (enrichmentData.notes) {
        updates.notes = editedContact.notes ?
          `${editedContact.notes}\n\nAI Research: ${enrichmentData.notes}` :
          enrichmentData.notes;
      }

      // Social profiles
      if (enrichmentData.socialProfiles) {
        const socialUpdates: any = {};
        Object.entries(enrichmentData.socialProfiles).forEach(([key, value]) => {
          if (value && !editedContact.socialProfiles?.[key as keyof typeof editedContact.socialProfiles]) {
            socialUpdates[key] = value;
          }
        });
        if (Object.keys(socialUpdates).length > 0) {
          updates.socialProfiles = { ...editedContact.socialProfiles, ...socialUpdates };
        }
      }

      const updatedContact = { ...editedContact, ...updates };
      setEditedContact(updatedContact);

      if (onUpdate && Object.keys(updates).length > 0) {
        await onUpdate(contact.id, updates);
      }

    } catch (error) {
      console.error('Failed to apply enrichment:', error);
      throw error;
    } finally {
      setIsEnriching(false);
    }
  };

  // Live research via the Responses API (web search). Shows progress and reports real failures.
  const runEnrichment = async () => {
    if (researchStatus.status.isActive) return;
    clearKeyError();
    researchStatus.startResearch('🔍 Researching contact on the web...');
    try {
      let enrichmentData: ContactEnrichmentData;
      if (isDemoContact(editedContact)) {
        // Demo contacts use demo research so the product demo works with no API key.
        researchStatus.updateStatus({ stage: 'analyzing', message: '🔍 Researching background information...' });
        await demoDelay(1500);
        enrichmentData = demoEnrichment(editedContact) as ContactEnrichmentData;
      } else enrichmentData = await aiEnrichmentService.enrichContact({
        email: editedContact.email,
        firstName: editedContact.firstName,
        lastName: editedContact.lastName,
        company: editedContact.company,
        title: editedContact.title,
        ...(editedContact.socialProfiles ? { socialProfiles: editedContact.socialProfiles } : {}),
      });
      researchStatus.updateStatus({ stage: 'synthesizing', message: '📊 Applying findings to the contact...' });
      await handleAIEnrichment(enrichmentData);
      researchStatus.complete(
        `✅ Research complete (${enrichmentData.confidence ?? 0}% match confidence, ${enrichmentData.sources?.length ?? 0} sources).`
      );
    } catch (error) {
      console.error('Contact research failed:', error);
      if (captureKeyError(error)) {
        // Missing/invalid provider key: show the add-key banner instead of a generic research error.
        researchStatus.reset();
      } else {
        researchStatus.setError(
          error instanceof Error ? error.message : 'Research failed. Please try again.'
        );
      }
    }
  };

  const handleSendEmail = () => {
    // Validate email before opening composer
    if (!editedContact.email || editedContact.email.trim() === '') {
      alert('No email address available for this contact. Please add an email address first.');
      return;
    }

    // Basic email validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(editedContact.email)) {
      alert('Invalid email address format. Please correct the email address.');
      return;
    }

    onSendEmail();
  };

  const handleMakeCall = () => {
    if (!editedContact.phone) {
      alert('No phone number available for this contact. Please add a phone number first.');
      return;
    }

    onMakeCall();
  };

  const handleSendSMS = () => {
    if (!editedContact.phone) {
      alert('No phone number available for this contact. Please add a phone number first.');
      return;
    }

    onSendSMS();
  };

  return (
    <div className="w-80 bg-gradient-to-b from-gray-50 via-white to-gray-50 dark:from-gray-800 dark:via-gray-900 dark:to-gray-800 border-r border-gray-200 dark:border-gray-700 flex flex-col h-full">
      {keyError ? <ApiKeyRequired error={keyError} className="m-3" /> : null}
      {/* Fixed Header with AI Features */}
      <div className="flex items-center justify-between p-4 border-b border-gray-100 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-gray-800 dark:to-gray-700 flex-shrink-0">
        <h2 className="text-lg font-bold text-gray-900 dark:text-white flex items-center">
          Customer Profile
          <Sparkles className="w-4 h-4 ml-2 text-purple-500" />
        </h2>
        <div className="flex space-x-2">
          {/* AI Research Button */}
          <button
            onClick={runEnrichment}
            disabled={researchStatus.status.isActive}
            className="p-2 bg-purple-100 text-purple-700 hover:bg-purple-200 rounded-lg transition-colors disabled:opacity-50"
            title="AI Web Research"
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            onClick={onClose}
            className="p-2 text-gray-400 dark:text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Scrollable Content Area */}
      <div className="flex-1 overflow-y-auto">
        {/* Avatar and Basic Info */}
        <div className="p-5 text-center border-b border-gray-100 dark:border-gray-700 dark:bg-gray-800">
          <div className="relative inline-block mb-4">
            <AvatarUpload
              currentAvatar={editedContact.avatarSrc}
              onAvatarChange={(avatarUrl) => {
                setEditedContact(prev => ({ ...prev, avatarSrc: avatarUrl }));
                if (onUpdate) {
                  onUpdate(contact.id, { avatarSrc: avatarUrl });
                }
              }}
              size="xl"
              contactName={editedContact.name}
              contactId={contact.id}
            />

            {/* AI Score Badge */}
            {editedContact.aiScore && (
              <div className={`absolute -top-1 -right-1 h-7 w-7 rounded-full ${editedContact.aiScore >= 80 ? 'bg-green-500' : editedContact.aiScore >= 60 ? 'bg-blue-500' : editedContact.aiScore >= 40 ? 'bg-yellow-500' : 'bg-red-500'} text-white flex items-center justify-center text-xs font-bold shadow-lg ring-2 ring-white`}>
                {editedContact.aiScore}
              </div>
            )}

            {/* Favorite Badge */}
            {editedContact.isFavorite && (
              <div className="absolute -top-1 -left-1 h-6 w-6 rounded-full bg-red-500 text-white flex items-center justify-center shadow-lg ring-2 ring-white">
                <Heart className="w-3 h-3" />
              </div>
            )}

            {/* AI Enhancement Indicator */}
            {lastEnrichment && (
              <div className="absolute top-0 left-1/2 transform -translate-x-1/2 -translate-y-1/2 h-5 w-5 rounded-full bg-purple-500 text-white flex items-center justify-center shadow-lg ring-2 ring-white">
                <Sparkles className="w-2.5 h-2.5" />
              </div>
            )}
          </div>

          {/* Name and Title */}
          <h3 className="text-xl font-bold text-gray-900 dark:text-white mb-2 leading-tight">{editedContact.name}</h3>
          <p className="text-gray-600 dark:text-gray-300 font-medium mb-1">{editedContact.title}</p>
          <p className="text-gray-500 dark:text-gray-400 text-sm">{editedContact.company}</p>
          {editedContact.industry && (
            <span className="inline-block mt-2 px-3 py-1 bg-blue-100 text-blue-800 text-sm font-medium rounded-full">
              {editedContact.industry}
            </span>
          )}

          {/* AI Enhancement Badge */}
          {lastEnrichment && (
            <div className="mt-3 p-2 bg-gradient-to-r from-purple-50 to-blue-50 dark:from-purple-900 dark:to-blue-900 border border-purple-200 dark:border-purple-700 rounded-lg">
              <div className="flex items-center justify-center space-x-2">
                <Sparkles className="w-3 h-3 text-purple-600" />
                <span className="text-xs font-medium text-purple-900">
                  Enhanced with AI ({lastEnrichment.confidence}% confidence)
                </span>
              </div>
            </div>
          )}
        </div>

        {/* AI Tools Section */}
        <div className="p-4 border-b border-gray-100 dark:border-gray-700 bg-gradient-to-r from-purple-50 to-blue-50 dark:from-purple-900 dark:to-blue-900">
          <h4 className="text-sm font-bold text-gray-900 mb-3 flex items-center">
            <Brain className="w-4 h-4 mr-2 text-purple-600" />
            AI Assistant Tools
          </h4>

          {/* AI Goals Button */}
          <div className="mb-3">
            <button
              onClick={() => window.open('https://tubular-choux-2a9b3c.netlify.app/', '_blank')}
              className="w-full flex items-center justify-center py-3 px-4 bg-gradient-to-r from-indigo-500 to-purple-500 text-white rounded-lg hover:from-indigo-600 hover:to-purple-600 text-sm font-medium transition-all duration-200 border border-indigo-300/50 shadow-sm hover:shadow-md hover:scale-105 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <Target className="w-4 h-4 mr-2" />
              AI Goals
            </button>
          </div>

          {/* Quick AI Actions Grid */}
          <div className="grid grid-cols-2 gap-2 mb-3">
            <button
              onClick={handleSendEmail}
              className="p-3 flex flex-col items-center justify-center rounded-lg font-medium transition-all duration-200 border shadow-sm hover:shadow-md hover:scale-105 min-h-[3.5rem] bg-gradient-to-r from-gray-100 to-gray-200 text-gray-800 hover:from-gray-200 hover:to-gray-300 dark:from-gray-700 dark:to-gray-600 dark:text-gray-200 border-gray-300 dark:border-gray-600 focus:outline-none focus:ring-2 focus:ring-gray-500"
            >
              <Mail className="w-4 h-4 mb-1" />
              <span className="text-xs leading-tight text-center">Email AI</span>
            </button>

            <button
              onClick={runEnrichment}
            className="p-3 flex flex-col items-center justify-center rounded-lg font-medium transition-all duration-200 border shadow-sm hover:shadow-md hover:scale-105 min-h-[3.5rem] bg-gradient-to-r from-gray-100 to-gray-200 text-gray-800 hover:from-gray-200 hover:to-gray-300 dark:from-gray-700 dark:to-gray-600 dark:text-gray-200 border-gray-300 dark:border-gray-600 focus:outline-none focus:ring-2 focus:ring-gray-500"
            >
              <Search className="w-4 h-4 mb-1" />
              <span className="text-xs leading-tight text-center">Enrich</span>
            </button>
          </div>

          {/* Enhanced AI Auto-Enrich Button */}
          <button
            onClick={runEnrichment}
            disabled={researchStatus.status.isActive}
            className="w-full flex items-center justify-center py-2 px-3 bg-gradient-to-r from-purple-600 to-blue-600 text-white rounded-lg hover:from-purple-700 hover:to-blue-700 text-sm font-medium transition-all duration-200 border border-purple-300/50 shadow-sm hover:shadow-md hover:scale-105 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-purple-500"
          >
            {researchStatus.status.isActive ? (
              <>
                <div className="animate-spin w-4 h-4 border-2 border-white border-t-transparent rounded-full mr-2" />
                Researching...
              </>
            ) : (
              <>
                <Wand2 className="w-4 h-4 mr-2" />
                AI Auto-Enrich
                <Sparkles className="w-3 h-3 ml-2 text-yellow-300" />
              </>
            )}
          </button>
        </div>

        {/* Quick Action Buttons */}
        <div className="p-4 border-b border-gray-100 dark:border-gray-700 dark:bg-gray-800">
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white mb-3 flex items-center">
            <Zap className="w-4 h-4 mr-2 text-blue-500" />
            Quick Actions
          </h4>
          <div className="grid grid-cols-3 gap-2">
            <button
              onClick={() => setIsEditing(true)}
              className="p-3 flex flex-col items-center hover:bg-blue-50 rounded-lg transition-all text-center focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <Edit className="w-4 h-4 mb-1 text-blue-600" />
              <span className="text-xs font-medium text-gray-900 dark:text-gray-200">Edit</span>
            </button>
            <button
              onClick={handleSendEmail}
              className="p-3 flex flex-col items-center hover:bg-green-50 rounded-lg transition-all text-center focus:outline-none focus:ring-2 focus:ring-green-500 relative group"
              title="Send Email (Ctrl+E)"
            >
              <Mail className="w-4 h-4 mb-1 text-green-600" />
              <span className="text-xs font-medium text-gray-900 dark:text-gray-200">Email</span>
              <span className="absolute -top-1 -right-1 text-xs bg-green-500 text-white rounded px-1 opacity-0 group-hover:opacity-100 transition-opacity">
                ⌘E
              </span>
            </button>
            <button
              onClick={handleSendSMS}
              className="p-3 flex flex-col items-center hover:bg-teal-50 rounded-lg transition-all text-center focus:outline-none focus:ring-2 focus:ring-teal-500 relative group"
              title="Send SMS (Ctrl+S)"
            >
              <MessageSquare className="w-4 h-4 mb-1 text-teal-600" />
              <span className="text-xs font-medium text-gray-900 dark:text-gray-200">SMS</span>
              <span className="absolute -top-1 -right-1 text-xs bg-teal-500 text-white rounded px-1 opacity-0 group-hover:opacity-100 transition-opacity">
                ⌘S
              </span>
            </button>
            <button
              onClick={handleMakeCall}
              className="p-3 flex flex-col items-center hover:bg-yellow-50 rounded-lg transition-all text-center focus:outline-none focus:ring-2 focus:ring-yellow-500 relative group"
              title="Make Call (Ctrl+P)"
            >
              <Phone className="w-4 h-4 mb-1 text-yellow-600" />
              <span className="text-xs font-medium text-gray-900 dark:text-gray-200">Call</span>
              <span className="absolute -top-1 -right-1 text-xs bg-yellow-500 text-white rounded px-1 opacity-0 group-hover:opacity-100 transition-opacity">
                ⌘P
              </span>
            </button>
            <button
              onClick={() => setShowAddField(true)}
              className="p-3 flex flex-col items-center hover:bg-purple-50 rounded-lg transition-all text-center focus:outline-none focus:ring-2 focus:ring-purple-500"
            >
              <Plus className="w-4 h-4 mb-1 text-purple-600" />
              <span className="text-xs font-medium text-gray-900 dark:text-gray-200">Add Field</span>
            </button>
            <button
              onClick={() => onOpenTab('journey')}
              className="p-3 flex flex-col items-center hover:bg-orange-50 rounded-lg transition-all text-center focus:outline-none focus:ring-2 focus:ring-orange-500"
            >
              <FileText className="w-4 h-4 mb-1 text-orange-600" />
              <span className="text-xs font-medium text-gray-900 dark:text-gray-200">Files</span>
            </button>
          </div>
        </div>

        {/* Add custom field */}
        {showAddField && (
          <div className="p-4 border-b border-gray-100 dark:border-gray-700 dark:bg-gray-800 space-y-2">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Add Custom Field</h4>
            <input
              value={newFieldName}
              onChange={(e) => setNewFieldName(e.target.value)}
              placeholder="Field name"
              className="w-full text-sm border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded-md px-2 py-1"
            />
            <input
              value={newFieldValue}
              onChange={(e) => setNewFieldValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddCustomField()}
              placeholder="Value"
              className="w-full text-sm border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded-md px-2 py-1"
            />
            <div className="flex gap-2">
              <button
                onClick={() => handleAddCustomField()}
                disabled={!newFieldName.trim() || !newFieldValue.trim()}
                className="flex-1 py-1.5 text-sm bg-purple-600 text-white rounded-md hover:bg-purple-700 disabled:opacity-50"
              >
                Add
              </button>
              <button
                onClick={() => setShowAddField(false)}
                className="flex-1 py-1.5 text-sm border border-gray-300 dark:border-gray-600 dark:text-gray-200 rounded-md hover:bg-gray-50 dark:hover:bg-gray-700"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {editedContact.customFields && Object.keys(editedContact.customFields).length > 0 && (
          <div className="p-4 border-b border-gray-100 dark:border-gray-700 dark:bg-gray-800">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white mb-2 flex items-center">
              <Database className="w-4 h-4 mr-2 text-purple-500" />
              Custom Fields
            </h4>
            <div className="space-y-2">
              {Object.entries(editedContact.customFields).map(([key, value]) => (
                <div key={key} className="flex items-center justify-between text-sm">
                  <div className="min-w-0">
                    <p className="text-xs uppercase tracking-wide text-gray-500">{key}</p>
                    <p className="text-gray-900 dark:text-white truncate">{String(value)}</p>
                  </div>
                  <button
                    onClick={() => handleRemoveCustomField(key)}
                    className="text-gray-400 hover:text-red-600 text-xs"
                    title={`Remove ${key}`}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Contact Information */}
        <div className="p-4 border-b border-gray-100 dark:border-gray-700 dark:bg-gray-800">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-semibold text-gray-900 flex items-center">
              <User className="w-4 h-4 mr-2 text-blue-500" />
              Contact Info
            </h4>
            <button
              onClick={() => setIsEditing(!isEditing)}
              className="p-1 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded transition-colors"
            >
              <Edit className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-3">
            {/* Email */}
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3 min-w-0 flex-1">
                <div className="w-6 h-6 bg-green-100 rounded-lg flex items-center justify-center flex-shrink-0">
                  <Mail className="w-3 h-3 text-green-600" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">Email</p>
                  {editingField === 'email' ? (
                    <input
                      type="email"
                      value={editedContact.email}
                      onChange={(e) => handleEditField('email', e.target.value)}
                      className="w-full text-sm border border-gray-300 rounded-md px-2 py-1"
                      onBlur={handleSaveField}
                      autoFocus
                    />
                  ) : (
                    <p className="text-sm font-medium text-gray-900 truncate">{editedContact.email}</p>
                  )}
                </div>
              </div>
              <button
                onClick={() => handleStartEditingField('email')}
                className="p-1 text-gray-400 hover:text-gray-600 transition-colors flex-shrink-0"
              >
                <Edit className="w-3 h-3" />
              </button>
            </div>

            {/* Phone */}
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3 min-w-0 flex-1">
                <div className="w-6 h-6 bg-yellow-100 rounded-lg flex items-center justify-center flex-shrink-0">
                  <Phone className="w-3 h-3 text-yellow-600" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">Phone</p>
                  {editingField === 'phone' ? (
                    <input
                      type="tel"
                      value={editedContact.phone || ''}
                      onChange={(e) => handleEditField('phone', e.target.value)}
                      className="w-full text-sm border border-gray-300 rounded-md px-2 py-1"
                      onBlur={handleSaveField}
                      autoFocus
                      placeholder="+1-555-0123"
                    />
                  ) : (
                    <p className="text-sm font-medium text-gray-900">{editedContact.phone || 'Not provided'}</p>
                  )}
                </div>
              </div>
              <button
                onClick={() => handleStartEditingField('phone')}
                className="p-1 text-gray-400 hover:text-gray-600 transition-colors flex-shrink-0"
              >
                <Edit className="w-3 h-3" />
              </button>
            </div>

            {/* Company */}
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3 min-w-0 flex-1">
                <div className="w-6 h-6 bg-indigo-100 rounded-lg flex items-center justify-center flex-shrink-0">
                  <Building className="w-3 h-3 text-indigo-600" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">Company</p>
                  {editingField === 'company' ? (
                    <input
                      type="text"
                      value={editedContact.company}
                      onChange={(e) => handleEditField('company', e.target.value)}
                      className="w-full text-sm border border-gray-300 rounded-md px-2 py-1"
                      onBlur={handleSaveField}
                      autoFocus
                    />
                  ) : (
                    <p className="text-sm font-medium text-gray-900">{editedContact.company}</p>
                  )}
                </div>
              </div>
              <button
                onClick={() => handleStartEditingField('company')}
                className="p-1 text-gray-400 hover:text-gray-600 transition-colors flex-shrink-0"
              >
                <Edit className="w-3 h-3" />
              </button>
            </div>

            {/* Social Media */}
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3 min-w-0 flex-1">
                <div className="w-6 h-6 bg-pink-100 rounded-lg flex items-center justify-center flex-shrink-0">
                  <Globe className="w-3 h-3 text-pink-600" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">Socials</p>
                  <div className="flex space-x-1 mt-1">
                    {socialPlatforms.slice(0, 4).map((social, index) => {
                      const Icon = social.icon;
                      const profileUrl = editedContact.socialProfiles?.[social.key as keyof typeof editedContact.socialProfiles];
                      return (
                        <div
                          key={index}
                          className={`${social.color} p-1 rounded-md text-white ${profileUrl ? '' : 'opacity-50'} hover:opacity-80 transition-opacity cursor-pointer`}
                          title={profileUrl ? `${social.name}: ${profileUrl}` : `Add ${social.name}`}
                          onClick={() => {
                            if (profileUrl) {
                              window.open(profileUrl, '_blank');
                            } else {
                              setShowAddSocial(true);
                              setSelectedSocialPlatform(social.key);
                            }
                          }}
                        >
                          <Icon className="w-2.5 h-2.5" />
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setShowAddSocial(true)}
                className="p-1 text-gray-400 hover:text-gray-600 transition-colors flex-shrink-0"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>

            {showAddSocial && (
              <div className="p-3 bg-gray-50 rounded-lg">
                <div className="mb-2">
                  <label className="block text-xs text-gray-500 mb-1">Platform</label>
                  <select
                    value={selectedSocialPlatform}
                    onChange={(e) => setSelectedSocialPlatform(e.target.value)}
                    className="w-full text-sm border border-gray-300 rounded-md px-2 py-1"
                  >
                    <option value="">Select platform...</option>
                    {socialPlatforms.map((platform) => (
                      <option key={platform.key} value={platform.key}>
                        {platform.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="mb-2">
                  <label className="block text-xs text-gray-500 mb-1">URL / Username</label>
                  <input
                    type="text"
                    value={socialFieldValue}
                    onChange={(e) => setSocialFieldValue(e.target.value)}
                    className="w-full text-sm border border-gray-300 rounded-md px-2 py-1"
                    placeholder={selectedSocialPlatform === 'linkedin' ? 'https://linkedin.com/in/username' : ''}
                  />
                </div>
                <div className="flex space-x-2">
                  <button
                    onClick={handleAddSocialProfile}
                    disabled={!selectedSocialPlatform || !socialFieldValue}
                    className="px-3 py-1 bg-blue-600 text-white rounded-md text-xs font-medium disabled:opacity-50"
                  >
                    Add
                  </button>
                  <button
                    onClick={() => {
                      setShowAddSocial(false);
                      setSelectedSocialPlatform('');
                      setSocialFieldValue('');
                    }}
                    className="px-3 py-1 bg-gray-200 text-gray-700 rounded-md text-xs font-medium"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Last Connected */}
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3 min-w-0 flex-1">
                <div className="w-6 h-6 bg-red-100 rounded-lg flex items-center justify-center flex-shrink-0">
                  <Clock className="w-3 h-3 text-red-600" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">Last Connected</p>
                  {editingField === 'lastConnected' ? (
                    <input
                      type="text"
                      value={editedContact.lastConnected || ''}
                      onChange={(e) => handleEditField('lastConnected', e.target.value)}
                      className="w-full text-sm border border-gray-300 rounded-md px-2 py-1"
                      onBlur={handleSaveField}
                      autoFocus
                    />
                  ) : (
                    <p className="text-sm font-medium text-gray-900 leading-tight">
                      {editedContact.lastConnected || '06/15/2023 at 7:16 pm'}
                    </p>
                  )}
                </div>
              </div>
              <button
                onClick={() => handleStartEditingField('lastConnected')}
                className="p-1 text-gray-400 hover:text-gray-600 transition-colors flex-shrink-0"
              >
                <Edit className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>

        {/* Interest Level & Sources */}
        <div className="p-4 bg-white">
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white mb-3 flex items-center">
            <Target className="w-4 h-4 mr-2 text-orange-500" />
            Lead Information
          </h4>

          {/* Interest Level */}
          <div className="mb-4">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">Interest Level</p>
              <button
                onClick={() => setEditInterestLevel(!editInterestLevel)}
                className="text-gray-400 hover:text-gray-600"
              >
                <Edit className="w-3 h-3" />
              </button>
            </div>
            {editInterestLevel ? (
              <div className="space-y-2 mb-2">
                {(['hot', 'medium', 'low', 'cold'] as const).map(level => (
                  <button
                    key={level}
                    onClick={() => handleChangeInterestLevel(level)}
                    className={`flex items-center space-x-2 w-full text-left p-2 rounded-lg ${
                      editedContact.interestLevel === level
                        ? 'bg-blue-50 text-blue-700'
                        : 'hover:bg-gray-50 text-gray-700'
                    }`}
                  >
                    <div className={`w-2 h-2 rounded-full ${interestColors[level]}`} />
                    <span className="text-sm font-medium">{interestLabels[level]}</span>
                  </button>
                ))}
              </div>
            ) : (
              <>
                <div className="flex items-center space-x-2 mb-2">
                  <div className={`w-2 h-2 rounded-full ${interestColors[editedContact.interestLevel]} animate-pulse`} />
                  <span className="text-sm font-medium text-gray-900">{interestLabels[editedContact.interestLevel]}</span>
                </div>
                <div className="flex items-center space-x-1">
                  {Array.from({ length: 5 }, (_, i) => {
                    const isActive =
                      (editedContact.interestLevel === 'hot' && i < 5) ||
                      (editedContact.interestLevel === 'medium' && i < 3) ||
                      (editedContact.interestLevel === 'low' && i < 2) ||
                      (editedContact.interestLevel === 'cold' && i < 1);

                    return (
                      <div
                        key={i}
                        className={`w-1.5 h-1.5 rounded-full transition-all duration-300 ${
                          isActive
                            ? `${interestColors[editedContact.interestLevel]} shadow-sm`
                            : 'bg-gray-300'
                        }`}
                      />
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Sources */}
          <div className="pb-4">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs text-gray-500 uppercase tracking-wide font-medium">Sources</p>
              <button
                onClick={() => setShowAddSource(true)}
                className="text-gray-400 hover:text-gray-600"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {editedContact.sources.map((source, index) => (
                <div key={index} className="group relative">
                  <span
                    className={`
                      ${sourceColors[source] || 'bg-gray-600'}
                      text-white text-xs px-2 py-1 rounded-md font-medium hover:opacity-90 transition-opacity cursor-pointer
                    `}
                  >
                    {source}
                  </span>
                  <button
                    onClick={() => handleRemoveSource(source)}
                    className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-white rounded-full hidden group-hover:flex items-center justify-center"
                  >
                    <X className="w-2 h-2" />
                  </button>
                </div>
              ))}
            </div>

            {showAddSource && (
              <div className="mt-3 p-3 bg-gray-50 rounded-lg">
                <div className="mb-2">
                  <input
                    type="text"
                    value={addSource}
                    onChange={(e) => setAddSource(e.target.value)}
                    placeholder="Add source..."
                    className="w-full text-sm border border-gray-300 rounded-md px-2 py-1"
                  />
                </div>
                <div className="flex space-x-2">
                  <button
                    onClick={handleAddSourceToContact}
                    disabled={!addSource}
                    className="px-3 py-1 bg-blue-600 text-white rounded-md text-xs font-medium disabled:opacity-50"
                  >
                    Add
                  </button>
                  <button
                    onClick={() => setShowAddSource(false)}
                    className="px-3 py-1 bg-gray-200 text-gray-700 rounded-md text-xs font-medium"
                  >
                    Cancel
                  </button>
                </div>
                {/* Quick Source Suggestions */}
                <div className="mt-2 flex flex-wrap gap-1">
                  {quickSourceSuggestions.map(source => (
                    <button
                      key={source}
                      onClick={() => setAddSource(source)}
                      className="px-2 py-1 bg-gray-200 hover:bg-gray-300 text-gray-700 rounded-md text-xs"
                    >
                      {source}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};