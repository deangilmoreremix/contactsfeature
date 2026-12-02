import React, { useState, useEffect } from "react";
import { Settings, Copy, Check, Mail } from "lucide-react";
import { SDRAgentConfigurator } from "./SDRAgentConfigurator";
import { Contact } from "../../types/contact";
import { callNetlify, isDemoContact } from "../../utils/authedFetch";
import { saveSdrDraft } from "../../utils/sdrDraftUtils";
import { useSDRPreferences } from "../../hooks/useSDRPreferences";
import { ApiKeyRequired, useKeyError } from '../settings/ApiKeyRequired';

interface FollowUpResponse {
  contactId: string;
  subject: string;
  body: string;
  sent: boolean;
  followUpNumber: number;
  debug?: any;
}

interface FollowUpSDRAgentProps {
  contact?: Contact;
}

export const FollowUpSDRAgent: React.FC<FollowUpSDRAgentProps> = ({ contact }) => {
  const [contactId, setContactId] = useState(contact?.id || "");
  const [followUpNumber, setFollowUpNumber] = useState(1);
  const { preferences, apiPreferences, savePreferences, resetPreferences } = useSDRPreferences('follow-up-sdr');

  useEffect(() => {
    if (contact?.id) {
      setContactId(contact.id);
    }
  }, [contact?.id]);
  const isDemo = isDemoContact(contact);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { keyError, captureKeyError, clearKeyError } = useKeyError();
  const [result, setResult] = useState<FollowUpResponse | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleSaveDraft = async () => {
    if (!result) return;
    const res = await saveSdrDraft({
      contactId: result.contactId || contactId,
      subject: result.subject,
      body: result.body,
      agentType: 'follow-up-sdr',
    });
    if (res.success) {
      setDraftSaved(true);
    } else {
      setError(res.error || "Failed to save draft");
    }
  };

  const handleCopy = () => {
    if (!result) return;
    navigator.clipboard.writeText(`Subject: ${result.subject}\n\n${result.body}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSend = async () => {
    setError(null);
    clearKeyError();
    setResult(null);

    if (!contactId) {
      setError("Please enter a contact ID.");
      return;
    }

    setLoading(true);
    try {
      const json = await callNetlify<FollowUpResponse>("follow-up-sdr", {
        ...{ contactId, followUpNumber, preferences: apiPreferences },
        // Demo contacts have no database record: ask the backend for its legacy demo output.
        ...(isDemo ? { demo: true, contact: { name: contact?.name, email: contact?.email, company: contact?.company, title: contact?.title } } : {}),
      });
      setResult(json);
    } catch (e: any) {
      console.error("[FollowUpSDRAgent] error:", e);
      if (!captureKeyError(e)) setError(e.message || "Failed to send follow-up");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        borderRadius: 12,
        padding: 16,
        border: "1px solid #e2e8f0",
        background: "#ffffff",
        maxWidth: 520,
        flex: "1 1 340px"
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>📧 Follow-Up SDR</h2>
        <button
          onClick={() => setShowSettings(true)}
          title="Configure Follow-Up SDR Settings"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            padding: '4px 8px',
            borderRadius: '6px',
            border: '1px solid #d1d5db',
            background: 'white',
            color: '#6b7280',
            fontSize: '12px',
            cursor: 'pointer',
            transition: 'all 0.2s'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = '#f9fafb';
            e.currentTarget.style.borderColor = '#9ca3af';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = 'white';
            e.currentTarget.style.borderColor = '#d1d5db';
          }}
        >
          <Settings size={12} />
          Settings
        </button>
      </div>
      <p style={{ marginTop: 0, marginBottom: 12, fontSize: 13, color: "#4a5568" }}>
        Send smart follow-up emails based on previous outreach or silence.
      </p>

      {/* AI Indicator */}
      <div style={{
        marginBottom: 12,
        padding: "8px 12px",
        borderRadius: 8,
        background: "#eff6ff",
        border: "1px solid #bfdbfe"
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <span style={{
            padding: "2px 6px",
            borderRadius: 4,
            background: "#2563eb",
            color: "#ffffff",
            fontSize: 10,
            fontWeight: 600
          }}>AI THINKING</span>
          <span style={{ fontSize: 12, color: "#1e40af", fontWeight: 500 }}>AI-Powered Follow-Up SDR</span>
        </div>
        <p style={{ fontSize: 11, color: "#3730a3", margin: 0 }}>
          Intelligent follow-up sequences based on contact behavior and engagement patterns.
        </p>
      </div>

      {/* Thinking Display */}
      {loading && (
        <div style={{
          marginBottom: 12,
          padding: "8px 12px",
          borderRadius: 8,
          background: "#fef3c7",
          border: "1px solid #f59e0b"
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <div style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: "#f59e0b",
              animation: "pulse 2s infinite"
            }}></div>
            <span style={{ fontSize: 12, color: "#92400e", fontWeight: 500 }}>AI Processing Follow-Up Campaign</span>
          </div>
          <p style={{ fontSize: 11, color: "#78350f", margin: 0 }}>
            GPT-5.2 is analyzing contact history and crafting the optimal follow-up #{followUpNumber} message...
          </p>
        </div>
      )}

      {keyError ? <ApiKeyRequired error={keyError} /> : null}

      {error && (
        <div
          style={{
            marginBottom: 10,
            padding: "6px 8px",
            borderRadius: 8,
            background: "#fff5f5",
            color: "#c53030",
            fontSize: 12
          }}
        >
          ⚠️ {error}
        </div>
      )}

      {contact ? (
        <div style={{ marginBottom: 8, padding: "8px 12px", borderRadius: 8, background: "#f0fdf4", border: "1px solid #bbf7d0" }}>
          <div style={{ fontSize: 12, color: "#166534", fontWeight: 500 }}>
            Target: {contact.firstName || contact.name} {contact.lastName || ''}
          </div>
          <div style={{ fontSize: 11, color: contact.email ? "#15803d" : "#dc2626" }}>
            {contact.email || "No email on file"}
          </div>
        </div>
      ) : (
        <div style={{ marginBottom: 8 }}>
          <label
            style={{
              display: "block",
              fontSize: 12,
              fontWeight: 500,
              marginBottom: 4
            }}
          >
            Contact ID
          </label>
          <input
            value={contactId}
            onChange={(e) => setContactId(e.target.value)}
            placeholder="Enter contact UUID"
            style={{
              width: "100%",
              padding: "8px 10px",
              borderRadius: 8,
              border: "1px solid #cbd5e0",
              fontSize: 13
            }}
          />
        </div>
      )}

      <div style={{ marginBottom: 8 }}>
        <label
          style={{
            display: "block",
            fontSize: 12,
            fontWeight: 500,
            marginBottom: 4
          }}
        >
          Follow-Up Number
        </label>
        <select
          value={followUpNumber}
          onChange={(e) => setFollowUpNumber(Number(e.target.value))}
          style={{
            width: "100%",
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid #cbd5e0",
            fontSize: 13,
            background: "#f7fafc"
          }}
        >
          <option value={1}>1st Follow-Up</option>
          <option value={2}>2nd Follow-Up</option>
          <option value={3}>3rd Follow-Up</option>
          <option value={4}>4th Follow-Up</option>
          <option value={5}>5th Follow-Up</option>
        </select>
      </div>

      <button
        type="button"
        onClick={handleSend}
        disabled={loading}
        style={{
          width: "100%",
          padding: "8px 10px",
          borderRadius: 8,
          border: "none",
          background: loading ? "#a0aec0" : "#38a169",
          color: "#ffffff",
          fontWeight: 600,
          fontSize: 13,
          cursor: loading ? "default" : "pointer",
          marginBottom: 10
        }}
      >
        {loading ? "Sending Follow-Up..." : "Send Follow-Up"}
      </button>

      {result && (
        <div
          style={{
            borderRadius: 8,
            border: "1px solid #e2e8f0",
            background: "#f7fafc",
            padding: 8
          }}
        >
          <div
            style={{
              fontSize: 11,
              textTransform: "uppercase",
              letterSpacing: 0.5,
              color: "#718096",
              marginBottom: 4
            }}
          >
            Result
          </div>

          <div style={{ marginBottom: 8 }}>
            <strong>Follow-Up #{result.followUpNumber}</strong>
          </div>

          <div style={{ marginBottom: 8 }}>
            <strong>Subject:</strong> {result.subject}
          </div>

          <div>
            <strong>Message:</strong>
            <pre
              style={{
                whiteSpace: "pre-wrap",
                fontSize: 12,
                marginTop: 4,
                background: "#edf2f7",
                padding: 8,
                borderRadius: 6
              }}
            >
              {result.body}
            </pre>
          </div>

          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button
              onClick={handleCopy}
              style={{
                flex: 1, display: "flex", alignItems: "center", justifyContent: "center",
                gap: 4, padding: "6px 10px", borderRadius: 6, border: "1px solid #d1d5db",
                background: copied ? "#f0fdf4" : "white", fontSize: 12, cursor: "pointer",
                color: copied ? "#166534" : "#374151"
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              onClick={handleSaveDraft}
              disabled={draftSaved}
              style={{
                flex: 1, display: "flex", alignItems: "center", justifyContent: "center",
                gap: 4, padding: "6px 10px", borderRadius: 6, border: "none",
                background: draftSaved ? "#dcfce7" : "#2563eb", color: draftSaved ? "#166534" : "white",
                fontSize: 12, fontWeight: 500, cursor: draftSaved ? "default" : "pointer"
              }}
            >
              {draftSaved ? <Check size={12} /> : <Mail size={12} />}
              {draftSaved ? "Draft Saved" : "Save as Draft"}
            </button>
          </div>
        </div>
      )}

      {showSettings && (
        <SDRAgentConfigurator
          agentId="follow-up-sdr"
          agentName="Follow-Up SDR"
          currentConfig={preferences}
          onSave={async (config) => {
            await savePreferences(config);
            setShowSettings(false);
          }}
          onClose={() => setShowSettings(false)}
          onReset={resetPreferences}
        />
      )}
    </div>
  );
};