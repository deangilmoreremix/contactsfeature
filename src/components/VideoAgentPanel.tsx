import { requireCurrentUserId } from '../utils/authedFetch';
import React, { useState } from "react";
import { callNetlify, errorMessage } from "../utils/authedFetch";
import { Settings } from "lucide-react";
import { SDRAgentConfigurator } from "./sdr/SDRAgentConfigurator";
import { SDRPreferencesService } from "../services/sdrPreferencesService";
import { SDRUserPreferences } from "../types/sdr-preferences";

interface VideoAgentResponse {
  contactId?: string;
  jobId?: string | null;
  storyboard?: any;
  script?: string;
  videoUrl?: string | null;
  /** 'queued' | 'needs_provider' | 'demo' (videoUrl stays empty until a render provider produces it) */
  status?: string;
  message?: string;
  mood?: string;
  demo?: boolean;
}

// Demo/sample contacts have no backend record; tell the backend explicitly so it answers with flagged demo output.
const isDemoId = (id: string) => id.includes("demo") || id.includes("mock") || id.startsWith("sample-");

export const VideoAgentPanel: React.FC = () => {
  const [contactId, setContactId] = useState("");
  const [productUrl, setProductUrl] = useState("");
  const [goal, setGoal] = useState("demo");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VideoAgentResponse | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [userPreferences, setUserPreferences] = useState<SDRUserPreferences | null>(null);

  const handleGenerate = async () => {
    setError(null);
    setResult(null);

    if (!contactId) {
      setError("Please enter a contact ID.");
      return;
    }
    if (!productUrl.trim()) {
      setError("Please enter the product or landing page URL.");
      return;
    }

    setLoading(true);
    try {
      const id = contactId.trim();
      const json = await callNetlify<VideoAgentResponse>("video-agent", {
        contactId: id,
        productUrl: productUrl.trim(),
        goal,
        ...(isDemoId(id) ? { demo: true } : {})
      });
      setResult(json);
    } catch (e: any) {
      console.error("[VideoAgentPanel] error:", e);
      setError(errorMessage(e, "Failed to run video agent"));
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
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <h2 style={{ marginTop: 0, marginBottom: 0 }}>📹 Video Agent</h2>
        <button
          onClick={() => setShowSettings(true)}
          style={{
            padding: '4px 8px',
            borderRadius: 6,
            border: '1px solid #cbd5e0',
            background: '#f7fafc',
            cursor: 'pointer',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 4
          }}
          title="Configure Video Agent Settings"
        >
          <Settings size={14} />
          Settings
        </button>
      </div>
      <p style={{ marginTop: 0, marginBottom: 12, fontSize: 13, color: "#4a5568" }}>
        Generate a personalised script and storyboard from your product page. Video rendering needs
        a configured render provider; without one the plan is saved and no video is produced.
      </p>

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

      <div style={{ marginBottom: 8 }}>
        <label
          style={{
            display: "block",
            fontSize: 12,
            fontWeight: 500,
            marginBottom: 4
          }}
        >
          Product / Page URL
        </label>
        <input
          value={productUrl}
          onChange={(e) => setProductUrl(e.target.value)}
          placeholder="https://your-landing-page.com/offer"
          style={{
            width: "100%",
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid #cbd5e0",
            fontSize: 13
          }}
        />
      </div>

      <div style={{ marginBottom: 8 }}>
        <label
          style={{
            display: "block",
            fontSize: 12,
            fontWeight: 500,
            marginBottom: 4
          }}
        >
          Video Goal
        </label>
        <select
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          style={{
            width: "100%",
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid #cbd5e0",
            fontSize: 13,
            background: "#f7fafc"
          }}
        >
          <option value="demo">Product Demo</option>
          <option value="followup">Sales Follow-Up</option>
          <option value="overview">High-Level Overview</option>
          <option value="onboarding">Onboarding / Walkthrough</option>
        </select>
      </div>

      <button
        type="button"
        onClick={handleGenerate}
        disabled={loading}
        style={{
          width: "100%",
          padding: "8px 10px",
          borderRadius: 8,
          border: "none",
          background: loading ? "#a0aec0" : "#805ad5",
          color: "#ffffff",
          fontWeight: 600,
          fontSize: 13,
          cursor: loading ? "default" : "pointer",
          marginBottom: 10
        }}
      >
        {loading ? "Generating Video Plan..." : "Generate Video"}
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
            Result{result.demo ? " (demo data)" : ""}
          </div>

          {result.message && (
            <div
              role="status"
              style={{
                marginBottom: 8,
                padding: "6px 8px",
                borderRadius: 6,
                background: result.status === "needs_provider" || result.demo ? "#fffaf0" : "#ebf8ff",
                color: result.status === "needs_provider" || result.demo ? "#975a16" : "#2c5282",
                fontSize: 12
              }}
            >
              {result.message}
              {result.status && !result.demo ? ` (status: ${result.status})` : ""}
            </div>
          )}

          {result.videoUrl && (
            <div style={{ marginBottom: 8 }}>
              <video
                controls
                src={result.videoUrl}
                style={{ width: "100%", borderRadius: 8 }}
              />
            </div>
          )}

          {result.script && (
            <>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  marginBottom: 4
                }}
              >
                Script
              </div>
              <pre
                style={{
                  whiteSpace: "pre-wrap",
                  fontSize: 12,
                  margin: 0
                }}
              >
                {result.script}
              </pre>
            </>
          )}

          {result.storyboard && (
            <>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  marginTop: 8,
                  marginBottom: 4
                }}
              >
                Storyboard
              </div>
              <pre
                style={{
                  whiteSpace: "pre-wrap",
                  fontSize: 12,
                  margin: 0
                }}
              >
                {JSON.stringify(result.storyboard, null, 2)}
              </pre>
            </>
          )}
        </div>
      )}

      {/* Settings Modal */}
      {showSettings && (
        <SDRAgentConfigurator
          agentId="video-agent"
          agentName="Video Agent"
          currentConfig={userPreferences || {}}
          onSave={async (config) => {
            const userId = await requireCurrentUserId();
            await SDRPreferencesService.saveUserPreferences(userId, config);
            setUserPreferences(config);
          }}
          onClose={() => setShowSettings(false)}
          onReset={async () => {
            const userId = await requireCurrentUserId();
            const defaultConfig = SDRPreferencesService.getDefaultPreferences(userId, 'video-agent');
            setUserPreferences(defaultConfig);
          }}
        />
      )}
    </div>
  );
};
