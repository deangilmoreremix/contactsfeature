import React, { useState, useCallback } from 'react';
import { Contact } from '../../types';
import { ModernButton } from '../ui/ModernButton';
import { GlassCard } from '../ui/GlassCard';
import { CallStateDisplay } from './CallStateDisplay';
import { CallScripts } from './CallScripts';
import { CallOutcomeLogger } from './CallOutcomeLogger';
import { Phone, PhoneCall, PhoneOff, X } from 'lucide-react';

interface QuickCallHandlerProps {
   contact: Contact;
   isOpen: boolean;
   onClose: () => void;
   onCallComplete?: (callData: CallData) => Promise<void>;
 }

export interface CallData {
  contactId: string;
  duration: number;
  outcome: 'completed' | 'no_answer' | 'busy' | 'voicemail' | 'cancelled';
  notes: string;
  followUpRequired: boolean;
  followUpDate?: Date;
  callType: 'outbound' | 'inbound';
}

interface CallScript {
  id: string;
  name: string;
  purpose: string;
  steps: string[];
  talkingPoints: string[];
}

const callScripts: CallScript[] = [
  {
    id: 'introduction',
    name: 'Introduction Call',
    purpose: 'Introduce yourself and company, qualify interest',
    steps: [
      'Greet and confirm you\'re speaking with the right person',
      'Introduce yourself and your company',
      'Explain the purpose of your call',
      'Ask about their current situation/challenges',
      'Share a brief value proposition',
      'Schedule next steps or follow-up'
    ],
    talkingPoints: [
      'Current industry trends affecting their business',
      'Common challenges we help solve',
      'Success stories from similar companies',
      'Next steps for moving forward'
    ]
  },
  {
    id: 'follow-up',
    name: 'Follow-up Call',
    purpose: 'Follow up on previous conversation or email',
    steps: [
      'Reference previous conversation/email',
      'Ask about their thoughts on the discussion',
      'Address any questions or concerns',
      'Provide additional information if needed',
      'Move towards next action step'
    ],
    talkingPoints: [
      'Specific points from previous conversation',
      'Answers to questions they had',
      'Additional resources or information',
      'Proposed timeline for next steps'
    ]
  },
  {
    id: 'qualification',
    name: 'Qualification Call',
    purpose: 'Deep dive into needs, budget, and timeline',
    steps: [
      'Confirm their role and decision-making authority',
      'Explore their specific pain points',
      'Discuss budget range and approval process',
      'Understand timeline and urgency',
      'Identify key stakeholders and influencers'
    ],
    talkingPoints: [
      'Budget considerations and ROI expectations',
      'Current vs. desired state analysis',
      'Competitive landscape and differentiation',
      'Implementation timeline and resources needed'
    ]
  }
];

export const QuickCallHandler: React.FC<QuickCallHandlerProps> = ({
   contact,
   isOpen,
   onClose,
   onCallComplete
 }) => {
  const [callState, setCallState] = useState<'idle' | 'calling' | 'connected' | 'completed'>('idle');
  const [callStartTime, setCallStartTime] = useState<Date | null>(null);
  const [callDuration, setCallDuration] = useState(0);
  const [selectedScript, setSelectedScript] = useState<CallScript | null>(null);
  const [showScripts, setShowScripts] = useState(false);
  const [callNotes, setCallNotes] = useState('');
  const [callOutcome, setCallOutcome] = useState<CallData['outcome']>('completed');
  const [followUpRequired, setFollowUpRequired] = useState(false);
  const [followUpDate, setFollowUpDate] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Start every opening from a clean state.
  React.useEffect(() => {
    if (isOpen) {
      setCallState('idle');
      setCallStartTime(null);
      setCallDuration(0);
      setCallNotes('');
      setCallOutcome('completed');
      setFollowUpRequired(false);
      setFollowUpDate('');
      setError(null);
    }
  }, [isOpen]);

  // Timer for call duration
  React.useEffect(() => {
    let interval: NodeJS.Timeout;

    if (callState === 'connected' && callStartTime) {
      interval = setInterval(() => {
        setCallDuration(Math.floor((Date.now() - callStartTime.getTime()) / 1000));
      }, 1000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [callState, callStartTime]);

  const formatDuration = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  // Calls are placed by the device's own dialer (tel: link). The browser cannot
  // observe the call, so the timer simply starts when the dialer is opened and
  // the user ends it and logs the outcome themselves.
  const initiateCall = useCallback(() => {
    if (!contact.phone) {
      setError('No phone number available for this contact');
      return;
    }
    setError(null);
    setCallStartTime(new Date());
    setCallDuration(0);
    setCallState('connected');
    window.location.href = `tel:${contact.phone.replace(/[^\d+]/g, '')}`;
  }, [contact.phone]);

  const endCall = useCallback(async () => {
    if (callState !== 'connected') return;

    const endTime = new Date();
    const duration = callStartTime ? Math.floor((endTime.getTime() - callStartTime.getTime()) / 1000) : 0;

    setCallState('completed');

    if (onCallComplete) {
      const callData: CallData = {
        contactId: contact.id,
        duration,
        outcome: callOutcome,
        notes: callNotes,
        followUpRequired,
        callType: 'outbound'
      };

      if (followUpDate) {
        callData.followUpDate = new Date(followUpDate);
      }

      try {
        await onCallComplete(callData);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not log the call.');
      }
    }
  }, [callState, callStartTime, contact.id, callOutcome, callNotes, followUpRequired, followUpDate, onCallComplete]);

  const handleOutcomeSelect = useCallback((outcome: CallData['outcome']) => {
    setCallOutcome(outcome);

    // Auto-set follow-up based on outcome
    if (outcome === 'no_answer' || outcome === 'busy' || outcome === 'voicemail') {
      setFollowUpRequired(true);
    }
  }, []);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <GlassCard className="w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-green-100 rounded-lg">
              <Phone className="w-5 h-5 text-green-600" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-gray-900">
                {callState === 'idle' ? 'Call' : callState === 'calling' ? 'Calling...' : 'On Call with'}
              </h2>
              <p className="text-sm text-gray-600">{contact.name} at {contact.company}</p>
              {callState === 'connected' && (
                <p className="text-sm font-medium text-green-600">
                  Duration: {formatDuration(callDuration)}
                </p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Call State Display */}
          <CallStateDisplay
            callState={callState}
            contactName={contact.name}
            contactPhone={contact.phone || ''}
            callDuration={callDuration}
            formatDuration={formatDuration}
          />

          {/* Call Scripts */}
          <CallScripts
            callState={callState}
            scripts={callScripts}
            selectedScript={selectedScript}
            showScripts={showScripts}
            onToggleScripts={() => setShowScripts(!showScripts)}
            onSelectScript={(script) => {
              setSelectedScript(script);
              setShowScripts(false);
            }}
          />

          {/* Call Completion Form */}
          <CallOutcomeLogger
            callState={callState}
            callOutcome={callOutcome}
            callNotes={callNotes}
            followUpRequired={followUpRequired}
            followUpDate={followUpDate}
            onOutcomeSelect={handleOutcomeSelect}
            onNotesChange={setCallNotes}
            onFollowUpToggle={() => setFollowUpRequired(!followUpRequired)}
            onFollowUpDateChange={setFollowUpDate}
          />
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between p-6 border-t border-gray-200 bg-gray-50">
          <div className="flex items-center space-x-3">
            {error && (
              <span className="text-sm text-red-600" role="alert">{error}</span>
            )}
          </div>

          <div className="flex items-center space-x-3">
            {callState === 'idle' && (
              <ModernButton
                onClick={initiateCall}
                disabled={!contact.phone}
                className="bg-green-600 hover:bg-green-700 flex items-center space-x-2"
              >
                <PhoneCall className="w-4 h-4" />
                <span>Start Call</span>
              </ModernButton>
            )}

            {callState === 'connected' && (
              <ModernButton
                onClick={endCall}
                className="bg-red-600 hover:bg-red-700 flex items-center space-x-2"
              >
                <PhoneOff className="w-4 h-4" />
                <span>End Call</span>
              </ModernButton>
            )}

            {callState === 'completed' && (
              <ModernButton
                onClick={onClose}
                className="bg-blue-600 hover:bg-blue-700"
              >
                Done
              </ModernButton>
            )}
          </div>
        </div>
      </GlassCard>
    </div>
  );
};