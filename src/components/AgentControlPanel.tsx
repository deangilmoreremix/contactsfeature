import React, { useState, useEffect } from "react";
import { callNetlify, errorMessage } from "../utils/authedFetch";

interface Agent {
  id: string;
  name: string;
}

interface Persona {
  id: string;
  name: string;
}

interface LogEntry {
  message: string;
  level?: string;
  createdAt?: string;
}

interface Channels {
  email: boolean;
  sms: boolean;
  voice: boolean;
  linkedin: boolean;
}

interface Skills {
  negotiation: boolean;
  objection: boolean;
  competitor: boolean;
  followup: boolean;
  research: boolean;
}

export const AgentControlPanel = () => {
  const [loading, setLoading] = useState(false);
  const [contactId, setContactId] = useState("");
  const [autopilotEnabled, setAutopilotEnabled] = useState(false);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [selectedAgent, setSelectedAgent] = useState("");
  const [selectedPersona, setSelectedPersona] = useState("");
  const [sequenceLength, setSequenceLength] = useState("30");
  const [channels, setChannels] = useState<Channels>({
    email: true,
    sms: false,
    voice: false,
    linkedin: false,
  });
  const [skills, setSkills] = useState<Skills>({
    negotiation: true,
    objection: true,
    competitor: true,
    followup: true,
    research: true,
  });
  const [inbox, setInbox] = useState("");
  const [quietHours, setQuietHours] = useState({
    start: "20:00",
    end: "08:00",
  });
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    loadAgents();
    loadPersonas();
    loadSavedSettings();
  }, []);

  /** Restores the user's saved defaults (user_ai_settings.settings.agent_control). Real errors are shown. */
  const loadSavedSettings = async () => {
    try {
      const json = await callNetlify<{ settings?: any }>("save-agent-settings", { action: "load" });
      const s = json.settings;
      if (!s) return;
      setAutopilotEnabled(s.autopilotEnabled === true);
      setSelectedAgent(s.selectedAgent || "");
      setSelectedPersona(s.selectedPersona || "");
      if (s.sequenceLength) setSequenceLength(String(s.sequenceLength));
      if (s.channels) setChannels((prev) => ({ ...prev, ...s.channels }));
      if (s.skills) setSkills((prev) => ({ ...prev, ...s.skills }));
      if (typeof s.inbox === "string") setInbox(s.inbox);
      if (s.quietHours) setQuietHours((prev) => ({ ...prev, ...s.quietHours }));
    } catch (e) {
      console.error("Failed to load saved settings:", e);
      setError(errorMessage(e, "Failed to load saved settings"));
    }
  };

  const loadAgents = async () => {
    try {
      const json = await callNetlify<{ agents?: any[] }>("get-agents", {});
      setAgents(json.agents || []);
    } catch (e) {
      console.error("Failed to load agents:", e);
      setAgents([]);
      setError(errorMessage(e, "Failed to load agents"));
    }
  };

  const loadPersonas = async () => {
    try {
      const json = await callNetlify<{ personas?: any[] }>("get-personas", {});
      setPersonas(json.personas || []);
    } catch (e) {
      console.error("Failed to load personas:", e);
      setPersonas([]);
      setError(errorMessage(e, "Failed to load personas"));
    }
  };

  const saveSettings = async () => {
    setLoading(true);
    setError(null);
    setStatus(null);

    try {
      await callNetlify("save-agent-settings", {
        contactId,
        autopilotEnabled,
        selectedAgent,
        selectedPersona,
        sequenceLength,
        channels,
        skills,
        inbox,
        quietHours,
      });
      setStatus("Settings saved.");
    } catch (e) {
      console.error("Failed to save settings:", e);
      setError(errorMessage(e, "Failed to save settings. Please try again."));
    } finally {
      setLoading(false);
    }
  };

  const loadLogs = async () => {
    try {
      const json = await callNetlify<{ logs?: LogEntry[] }>("get-agent-logs", { contactId });
      setLogs(json.logs || []);
    } catch (e) {
      console.error("Failed to load logs:", e);
      setLogs([]);
      setError(errorMessage(e, "Failed to load logs"));
    }
  };

  return (
    <div className="p-6 space-y-8">
      <h1 className="text-3xl font-bold">AI Agent Control Panel</h1>

      {error && (
        <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
      )}
      {status && !error && (
        <div role="status" className="rounded border border-green-200 bg-green-50 p-3 text-sm text-green-700">{status}</div>
      )}

      {/* Contact ID */}
      <div>
        <label className="font-semibold">Contact ID</label>
        <input
          className="border p-2 rounded w-full"
          value={contactId}
          onChange={(e) => setContactId(e.target.value)}
          placeholder="Enter a contact ID"
        />
      </div>

      {/* Autopilot */}
      <div className="flex items-center gap-4">
        <label className="font-semibold">Autopilot</label>
        <input
          type="checkbox"
          checked={autopilotEnabled}
          onChange={() => setAutopilotEnabled(!autopilotEnabled)}
        />
      </div>

      {/* Agent Selection */}
      <div>
        <label className="font-semibold">Select SDR Agent</label>
        <select
          className="border p-2 rounded w-full"
          value={selectedAgent}
          onChange={(e) => setSelectedAgent(e.target.value)}
        >
          <option value="">Select Agent</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      {/* Persona Selection */}
      <div>
        <label className="font-semibold">Select Persona</label>
        <select
          className="border p-2 rounded w-full"
          value={selectedPersona}
          onChange={(e) => setSelectedPersona(e.target.value)}
        >
          <option value="">Select Persona</option>
          {personas.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {/* Sequence */}
      <div>
        <label className="font-semibold">Sequence Length (Days)</label>
        <select
          className="border p-2 rounded w-full"
          value={sequenceLength}
          onChange={(e) => setSequenceLength(e.target.value)}
        >
          <option value="10">10 Days</option>
          <option value="20">20 Days</option>
          <option value="30">30 Days</option>
          <option value="45">45 Days</option>
        </select>
      </div>

      {/* Skills */}
      <div>
        <label className="font-semibold">AI Skills</label>
        <div className="grid grid-cols-2 gap-3">
          {(Object.keys(skills) as Array<keyof Skills>).map((skill) => (
            <label key={skill} className="flex gap-2 items-center">
              <input
                type="checkbox"
                checked={skills[skill]}
                onChange={() =>
                  setSkills({ ...skills, [skill]: !skills[skill] })
                }
              />
              {skill}
            </label>
          ))}
        </div>
      </div>

      {/* Channels */}
      <div>
        <label className="font-semibold">Communication Channels</label>
        <div className="grid grid-cols-2 gap-3">
          {(Object.keys(channels) as Array<keyof Channels>).map((ch) => (
            <label key={ch} className="flex gap-2 items-center">
              <input
                type="checkbox"
                checked={channels[ch]}
                onChange={() =>
                  setChannels({ ...channels, [ch]: !channels[ch] })
                }
              />
              {ch.toUpperCase()}
            </label>
          ))}
        </div>
      </div>

      {/* Inbox */}
      <div>
        <label className="font-semibold">Sending Inbox (email address)</label>
        <input
          className="border p-2 rounded w-full"
          value={inbox}
          onChange={(e) => setInbox(e.target.value)}
          placeholder="you@yourdomain.com"
        />
      </div>

      {/* Quiet Hours */}
      <div>
        <label className="font-semibold">Quiet Hours</label>
        <div className="flex gap-3">
          <input
            type="time"
            value={quietHours.start}
            className="border p-2 rounded"
            onChange={(e) =>
              setQuietHours({ ...quietHours, start: e.target.value })
            }
          />
          <input
            type="time"
            value={quietHours.end}
            className="border p-2 rounded"
            onChange={(e) =>
              setQuietHours({ ...quietHours, end: e.target.value })
            }
          />
        </div>
      </div>

      {/* Save Button */}
      <button
        className="bg-blue-600 text-white p-3 rounded"
        onClick={saveSettings}
        disabled={loading}
      >
        {loading ? "Saving..." : "Save Settings"}
      </button>

      {/* Logs */}
      <div className="mt-8">
        <h2 className="text-2xl font-bold">Agent Logs</h2>
        <button
          className="bg-gray-800 text-white p-2 my-3 rounded"
          onClick={loadLogs}
        >
          Load Logs
        </button>

        <div className="bg-gray-100 p-4 rounded space-y-2 max-h-80 overflow-auto">
          {logs.map((l, idx) => (
            <div key={idx} className="p-2 bg-white rounded shadow">
              {l.createdAt && (
                <span className="text-xs text-gray-500 mr-2">{new Date(l.createdAt).toLocaleString()}</span>
              )}
              {l.level === "error" && <span className="text-xs text-red-600 mr-2">[error]</span>}
              {l.message}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};