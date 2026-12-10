import React, { useState, useEffect } from 'react';
import { Contact } from '../../types/contact';
import { SDRPersonaSelector } from '../contacts/SDRPersonaSelector';
import { SDRButtonGroup } from '../deals/SDRButtonGroup';
import { ContactOutboundAgentPanel } from '../contacts/ContactOutboundAgentPanel';
import { ColdEmailSDRAgent } from '../sdr/ColdEmailSDRAgent';
import { FollowUpSDRAgent } from '../sdr/FollowUpSDRAgent';
import { ObjectionHandlerSDRAgent } from '../sdr/ObjectionHandlerSDRAgent';
import { ReactivationSDRAgent } from '../sdr/ReactivationSDRAgent';
import { WinBackSDRAgent } from '../sdr/WinBackSDRAgent';
import { DiscoverySDRAgent } from '../sdr/DiscoverySDRAgent';
import { ModernButton } from '../ui/ModernButton';
import { SmartTooltip } from '../ui/SmartTooltip';
import {
  X,
  Users,
  Zap,
  Bot,
  Target,
  Settings,
  TrendingUp,
  Activity
} from 'lucide-react';

interface SDRModalProps {
  isOpen: boolean;
  onClose: () => void;
  contact: Contact;
}

type SDRTab = 'personas' | 'sequences' | 'automation' | 'quick-actions';

export const SDRModal: React.FC<SDRModalProps> = ({
  isOpen,
  onClose,
  contact
}) => {
  const [activeTab, setActiveTab] = useState<SDRTab>('personas');

  if (!isOpen) return null;

  const tabs = [
    { id: 'personas' as SDRTab, label: 'Personas', icon: Users, description: 'AI SDR personas for different outreach scenarios' },
    { id: 'sequences' as SDRTab, label: 'Sequences', icon: Zap, description: 'Generate personalized SDR email sequences' },
    { id: 'automation' as SDRTab, label: 'Automation', icon: Bot, description: 'Configure automated email agents' },
    { id: 'quick-actions' as SDRTab, label: 'Quick Actions', icon: Target, description: 'Follow-up and win-back SDR campaigns' }
  ];

  const renderTabContent = () => {
    switch (activeTab) {
      case 'personas':
        return (
          <div className="space-y-6">
            <SDRPersonaSelector
              contact={contact}
              title="All SDR Personas"
              description="Select from all available AI-powered SDR personas for your outreach campaign"
            />
          </div>
        );

      case 'sequences':
        return (
          <div className="space-y-6">
            <div className="bg-gradient-to-r from-blue-50 to-purple-50 rounded-xl p-6 border border-blue-200">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-2xl font-bold text-gray-900 flex items-center">
                    <Zap className="w-6 h-6 mr-3 text-blue-600" />
                    AI SDR Sequences
                  </h3>
                  <p className="text-gray-600 mt-2">
                    Generate personalized email sequences (7-30 days) for {contact.firstName || contact.name}
                  </p>
                </div>
                <div className="flex items-center space-x-2">
                  <span className="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-medium">
                    14 Sequence Types
                  </span>
                </div>
              </div>
            </div>

            <SDRButtonGroup
              dealId={contact.id}
              workspaceId="default-workspace"
              personaId="default-persona"
              contact={contact}
              onSequenceGenerated={(sequence) => console.log('SDR sequence generated:', sequence)}
            />
          </div>
        );

      case 'automation':
        return (
          <div className="space-y-6">
            <ContactOutboundAgentPanel
              contact={contact}
              onSettingsChange={(settings) => console.log('Agent settings changed:', settings)}
            />
          </div>
        );

      case 'quick-actions':
        return (
          <div className="space-y-6">
            <div className="bg-gradient-to-r from-green-50 to-blue-50 rounded-xl p-4 border border-green-200">
              <h3 className="text-lg font-semibold text-gray-900 flex items-center">
                <Target className="w-5 h-5 mr-2 text-green-600" />
                SDR Quick Actions for {contact.firstName || contact.name}
              </h3>
              <p className="text-sm text-gray-600 mt-1">
                Execute specialized SDR campaigns with AI-powered personalization
              </p>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-6">
              <ColdEmailSDRAgent contact={contact} />
              <FollowUpSDRAgent contact={contact} />
              <ObjectionHandlerSDRAgent contact={contact} />
              <ReactivationSDRAgent contact={contact} />
              <WinBackSDRAgent contact={contact} />
              <DiscoverySDRAgent contact={contact} />
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <div className="fixed inset-0 bg-black/95 backdrop-blur-md z-[60] flex items-center justify-center p-4 animate-fade-in">
      <div
        className="bg-white rounded-xl w-full max-w-6xl h-[90vh] overflow-hidden flex flex-col animate-scale-in shadow-2xl"
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            onClose();
          }
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200 bg-gradient-to-r from-blue-50 to-purple-50">
          <div className="flex items-center space-x-4">
            <div className="p-3 bg-gradient-to-r from-blue-500 to-purple-600 rounded-xl text-white">
              <Target className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-gray-900 flex items-center">
                SDR Campaigns
                <span className="ml-2 text-lg font-normal text-gray-600">for {contact.firstName || contact.name}</span>
              </h2>
              <p className="text-gray-600">
                AI-powered sales development tools and automation
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-gray-200 bg-gray-50">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;

            return (
              <SmartTooltip key={tab.id} featureId={`sdr-tab-${tab.id}`}>
                <button
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex-1 px-6 py-4 text-center border-b-2 transition-all ${
                    isActive
                      ? 'border-blue-500 bg-white text-blue-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  <Icon className={`w-5 h-5 mx-auto mb-2 ${isActive ? 'text-blue-600' : 'text-gray-400'}`} />
                  <div className="font-medium text-sm">{tab.label}</div>
                  <div className="text-xs text-gray-500 mt-1">{tab.description}</div>
                </button>
              </SmartTooltip>
            );
          })}
        </div>

        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto bg-gray-50">
          <div className="p-6">
            {renderTabContent()}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-6 border-t border-gray-200 bg-white">
          <div className="flex items-center space-x-4 text-sm text-gray-500">
            <SmartTooltip featureId="sdr-modal-info">
              <div className="flex items-center space-x-2">
                <Settings className="w-4 h-4" />
                <span>All SDR campaigns use GPT-5.2 AI for personalization</span>
              </div>
            </SmartTooltip>
          </div>

          <div className="flex items-center space-x-3">
            <ModernButton
              variant="outline"
              onClick={onClose}
            >
              Close
            </ModernButton>
          </div>
        </div>
      </div>
    </div>
  );
};