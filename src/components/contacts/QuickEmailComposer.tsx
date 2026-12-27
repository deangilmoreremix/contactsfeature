import React, { useState, useCallback, useEffect } from 'react';
import { Contact } from '../../types';
import { ModernButton } from '../ui/ModernButton';
import { GlassCard } from '../ui/GlassCard';
import { sendContactEmail, buildMailtoLink } from '../../services/contactEmailSendService';
import { copyEmailToClipboard } from '../../utils/clipboardUtils';
import { EmailTemplateSelector } from './EmailTemplateSelector';
import { EmailForm } from './EmailForm';
import { EmailConnectBanner } from '../settings/EmailConnectBanner';
import { Mail, Send, X, Copy, ExternalLink, CheckCircle, AlertCircle } from 'lucide-react';

interface QuickEmailComposerProps {
  contact: Contact;
  isOpen: boolean;
  onClose: () => void;
  onSend?: (emailData: EmailData) => Promise<void>;
}

interface EmailData {
  to: string;
  subject: string;
  body: string;
  template?: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
}

interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  category: string;
  variables: string[];
}

const emailTemplates: EmailTemplate[] = [
  {
    id: 'introduction',
    name: 'Introduction',
    subject: 'Introduction - {firstName} from {company}',
    body: `Hi {firstName},

I hope this email finds you well. My name is {senderName} and I'm reaching out because I came across {company} and was impressed by your work in {industry}.

I'd love to learn more about your current challenges and see if there might be opportunities for us to work together.

Would you be open to a brief call next week?

Best regards,
{senderName}`,
    category: 'outreach',
    variables: ['firstName', 'company', 'industry', 'senderName']
  },
  {
    id: 'follow-up',
    name: 'Follow-up',
    subject: 'Following up on our conversation - {company}',
    body: `Hi {firstName},

I wanted to follow up on our previous conversation about {topic}. I enjoyed learning more about {company}'s goals and challenges.

As discussed, I believe we could help with {valueProposition}. Would you be interested in exploring this further?

I'm available {availability} if you'd like to schedule a call.

Best regards,
{senderName}`,
    category: 'nurture',
    variables: ['firstName', 'company', 'topic', 'valueProposition', 'availability', 'senderName']
  },
  {
    id: 'meeting-request',
    name: 'Meeting Request',
    subject: 'Meeting Request - {topic}',
    body: `Hi {firstName},

Thank you for your time during our previous conversation. As promised, I'd like to schedule a more detailed discussion about {topic}.

I've suggested a few time slots below that work for me. Please let me know which one works best for you, or suggest alternatives:

{timeSlots}

Looking forward to our meeting!

Best regards,
{senderName}`,
    category: 'meeting',
    variables: ['firstName', 'topic', 'timeSlots', 'senderName']
  }
];

export const QuickEmailComposer: React.FC<QuickEmailComposerProps> = ({
  contact,
  isOpen,
  onClose,
  onSend
}) => {
  const [emailData, setEmailData] = useState<EmailData>({
    to: contact.email || '',
    subject: '',
    body: '',
    priority: 'normal'
  });
  const [selectedTemplate, setSelectedTemplate] = useState<EmailTemplate | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentMessage, setSentMessage] = useState<string | null>(null);

  // Initialize with template if contact has specific context
  useEffect(() => {
    if (isOpen) {
      setError(null);
      setSentMessage(null);
      const introTemplate = emailTemplates.find(t => t.id === 'introduction');
      if (introTemplate) {
        applyTemplate(introTemplate);
      }
    }
    // Only re-run when the composer is opened, so edits are not overwritten
    // when the contact object is refreshed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const applyTemplate = useCallback((template: EmailTemplate) => {
    // Only values that really exist on the contact are filled in. Any other
    // placeholder (e.g. {topic}, {senderName}) is left for the user to complete,
    // and sending is blocked until none remain.
    const variables: Record<string, string | undefined> = {
      firstName: contact.firstName || contact.name.split(' ')[0],
      company: contact.company,
      industry: contact.industry
    };

    let subject = template.subject;
    let body = template.body;

    // Replace variables in subject and body
    Object.entries(variables).forEach(([key, value]) => {
      if (value) {
        const regex = new RegExp(`{${key}}`, 'g');
        subject = subject.replace(regex, value);
        body = body.replace(regex, value);
      }
    });

    setEmailData(prev => ({
      ...prev,
      subject,
      body,
      template: template.id
    }));
    setSelectedTemplate(template);
    setShowTemplates(false);
  }, [contact]);

  const findPlaceholders = (): string[] =>
    Array.from(new Set(`${emailData.subject}\n${emailData.body}`.match(/\{[a-zA-Z]+\}/g) ?? []));

  const validate = (): string | null => {
    if (!emailData.to || !emailData.subject.trim() || !emailData.body.trim()) {
      return 'Please fill in the recipient, subject and message.';
    }
    const placeholders = findPlaceholders();
    if (placeholders.length > 0) {
      return `Replace these placeholders before sending: ${placeholders.join(', ')}`;
    }
    return null;
  };

  const handleSendNow = useCallback(async () => {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }

    setIsSending(true);
    setError(null);
    try {
      await sendContactEmail({
        contactId: contact.id,
        subject: emailData.subject,
        body: emailData.body
      });
      setSentMessage(`Email sent to ${emailData.to}.`);
      if (onSend) {
        await onSend(emailData);
      }
    } catch (err) {
      console.error('Failed to send email:', err);
      setError(err instanceof Error ? err.message : 'Failed to send email.');
    } finally {
      setIsSending(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emailData, contact.id, onSend]);

  const handleOpenMailApp = useCallback(() => {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    window.location.href = buildMailtoLink(emailData.to, emailData.subject, emailData.body);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emailData]);

  const handleCopyToClipboard = useCallback(async () => {
    const result = await copyEmailToClipboard(emailData.subject, emailData.body);
    if (!result.success && result.error) {
      setError(result.error);
    }
  }, [emailData]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[70] flex items-center justify-center p-4">
      <GlassCard className="w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-blue-100 rounded-lg">
              <Mail className="w-5 h-5 text-blue-600" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-gray-900">Compose Email</h2>
              <p className="text-sm text-gray-600">to {contact.name} at {contact.company}</p>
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
          <EmailConnectBanner active={isOpen} />

          {/* Email Form */}
          <EmailForm
            emailData={emailData}
            onEmailDataChange={(field, value) => setEmailData(prev => ({ ...prev, [field]: value }))}
          />

          {/* Template Selector */}
          <EmailTemplateSelector
            templates={emailTemplates}
            selectedTemplate={selectedTemplate}
            showTemplates={showTemplates}
            onToggleTemplates={() => setShowTemplates(!showTemplates)}
            onSelectTemplate={applyTemplate}
          />

          {error && (
            <div className="flex items-center space-x-2 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700" role="alert">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {sentMessage && (
            <div className="flex items-center space-x-2 p-3 bg-green-50 border border-green-200 rounded-lg text-sm text-green-700" role="status">
              <CheckCircle className="w-4 h-4 flex-shrink-0" />
              <span>{sentMessage}</span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between p-6 border-t border-gray-200 bg-gray-50">
          <div className="flex items-center space-x-3">
            <ModernButton
              variant="outline"
              onClick={handleCopyToClipboard}
              className="flex items-center space-x-2"
            >
              <Copy className="w-4 h-4" />
              <span>Copy</span>
            </ModernButton>

            <ModernButton
              variant="outline"
              onClick={handleOpenMailApp}
              className="flex items-center space-x-2"
            >
              <ExternalLink className="w-4 h-4" />
              <span>Open in mail app</span>
            </ModernButton>
          </div>

          <div className="flex items-center space-x-3">
            <ModernButton
              variant="outline"
              onClick={onClose}
            >
              {sentMessage ? 'Close' : 'Cancel'}
            </ModernButton>

            <ModernButton
              onClick={handleSendNow}
              loading={isSending}
              className="bg-blue-600 hover:bg-blue-700 flex items-center space-x-2"
            >
              <Send className="w-4 h-4" />
              <span>Send Now</span>
            </ModernButton>
          </div>
        </div>
      </GlassCard>
    </div>
  );
};