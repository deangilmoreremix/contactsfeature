import React, { useEffect, useState } from "react";
import { callNetlify, errorMessage } from "../utils/authedFetch";
import { Settings } from "lucide-react";
import { SDRAgentConfigurator } from "./sdr/SDRAgentConfigurator";

interface CalendarEvent {
  id: string;
  contact_id: string;
  datetime: string;
  status: string;
  contacts?: {
    id: string;
    name: string | null;
    email: string | null;
  };
}

interface CalendarListResponse {
  events: CalendarEvent[];
}

interface Proposal {
  start: string;
  end: string;
  reason?: string;
}

interface ScheduleResponse {
  event: CalendarEvent | null;
  proposals?: Proposal[];
  source?: string;
  notified?: boolean;
  notification?: { notified: boolean; status: string; reason?: string };
  demo?: boolean;
}

const browserTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

export const CalendarAIPanel: React.FC = () => {
  const [contactId, setContactId] = useState("");
  const [datetime, setDatetime] = useState("");
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const loadEvents = async () => {
    setLoadingList(true);
    setError(null);
    try {
      const data = await callNetlify<CalendarListResponse>("calendar-list", {});
      setEvents(data.events || []);
    } catch (e: any) {
      console.error("Calendar list error:", e);
      setError(errorMessage(e, "Failed to load events"));
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    loadEvents();
  }, []);

  const handleSchedule = async (chosen?: string) => {
    setError(null);
    setNotice(null);

    const when = chosen || datetime;
    if (!contactId) {
      setError("Please enter a contact ID.");
      return;
    }

    setScheduling(true);
    try {
      const isDemo = contactId.includes("demo") || contactId.includes("mock") || contactId.startsWith("sample-");
      const data = await callNetlify<ScheduleResponse>("calendar-schedule", {
        contactId,
        timezone: browserTimezone(),
        ...(when ? { datetime: when } : {}),
        ...(isDemo ? { demo: true } : {}),
      });
      if (!data.event) {
        // No time given: the backend returns free slots instead of booking anything.
        setProposals(data.proposals || []);
        setNotice(
          (data.proposals || []).length === 0
            ? "No free slots found in the next two weeks."
            : "Pick a suggested time to book it."
        );
        return;
      }
      setEvents((prev) => [data.event as CalendarEvent, ...prev]);
      setProposals([]);
      setNotice(
        data.demo
          ? "Demo meeting shown only; nothing was saved or sent."
          : data.notified
            ? "Meeting booked. Confirmation email queued."
            : `Meeting booked. No notification sent${data.notification?.reason ? `: ${data.notification.reason}` : ""}.`
      );
      setContactId("");
      setDatetime("");
    } catch (e: any) {
      console.error("Calendar schedule error:", e);
      setError(errorMessage(e, "Failed to schedule meeting"));
    } finally {
      setScheduling(false);
    }
  };

  return (
    <div
      style={{
        borderRadius: 12,
        padding: 16,
        border: "1px solid #e2e8f0",
        background: "#ffffff",
        marginTop: 24
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>📅 Calendar AI</h2>
        <button
          onClick={() => setShowSettings(true)}
          title="Configure Calendar Settings"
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
      <p style={{ marginTop: 0, marginBottom: 16, fontSize: 14, color: "#4a5568" }}>
        Schedule and view AI-booked meetings without using Calendly.
      </p>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 16,
          marginBottom: 16
        }}
      >
        <div style={{ flex: "0 0 260px" }}>
          <label
            style={{ display: "block", fontSize: 13, fontWeight: 500, marginBottom: 4 }}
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
              fontSize: 14,
              marginBottom: 8
            }}
          />
          <label
            style={{ display: "block", fontSize: 13, fontWeight: 500, marginBottom: 4 }}
          >
            Datetime (ISO, optional - leave empty for suggestions)
          </label>
          <input
            value={datetime}
            onChange={(e) => setDatetime(e.target.value)}
            placeholder="2025-01-15T15:00:00Z"
            style={{
              width: "100%",
              padding: "8px 10px",
              borderRadius: 8,
              border: "1px solid #cbd5e0",
              fontSize: 14,
              marginBottom: 8
            }}
          />
          <button
            type="button"
            onClick={() => handleSchedule()}
            disabled={scheduling}
            style={{
              width: "100%",
              padding: "9px 14px",
              borderRadius: 8,
              border: "none",
              background: scheduling ? "#a0aec0" : "#38a169",
              color: "#ffffff",
              fontWeight: 600,
              fontSize: 13,
              cursor: scheduling ? "default" : "pointer"
            }}
          >
            {scheduling ? "Scheduling..." : datetime ? "Schedule Meeting" : "Suggest Times"}
          </button>
          {proposals.map((p) => (
            <button
              key={p.start}
              type="button"
              disabled={scheduling}
              onClick={() => handleSchedule(p.start)}
              title={p.reason}
              style={{ display: "block", width: "100%", marginTop: 6, padding: "6px 10px", borderRadius: 8, border: "1px solid #cbd5e0", background: "#f7fafc", fontSize: 12, cursor: "pointer", textAlign: "left" }}
            >
              {new Date(p.start).toLocaleString()}
            </button>
          ))}
        </div>

        <div
          style={{
            flex: 1,
            minWidth: 0,
            borderRadius: 8,
            border: "1px solid #e2e8f0",
            padding: 8,
            background: "#f7fafc",
            maxHeight: 260,
            overflow: "auto"
          }}
        >
          <div
            style={{
              fontSize: 12,
              textTransform: "uppercase",
              letterSpacing: 0.5,
              color: "#718096",
              marginBottom: 4
            }}
          >
            Upcoming Meetings
          </div>

          {loadingList ? (
            <div style={{ fontSize: 13 }}>Loading…</div>
          ) : events.length === 0 ? (
            <div style={{ fontSize: 13 }}>No upcoming events.</div>
          ) : (
            events.map((ev) => (
              <div
                key={ev.id}
                style={{
                  padding: 8,
                  borderRadius: 6,
                  border: "1px solid #e2e8f0",
                  background: "#ffffff",
                  marginBottom: 6
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 2 }}>
                  {ev.contacts?.name || "Unknown contact"} •{" "}
                  <span style={{ textTransform: "capitalize" }}>{ev.status}</span>
                </div>
                <div style={{ fontSize: 12, color: "#4a5568" }}>
                  {ev.contacts?.email || "No email"}
                </div>
                <div style={{ fontSize: 12, color: "#718096", marginTop: 2 }}>
                  {new Date(ev.datetime).toLocaleString()}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {notice && !error && (
        <div style={{ marginTop: 4, padding: "8px 10px", borderRadius: 8, background: "#f0fff4", color: "#276749", fontSize: 13 }}>
          {notice}
        </div>
      )}

      {error && (
        <div
          style={{
            marginTop: 4,
            padding: "8px 10px",
            borderRadius: 8,
            background: "#fff5f5",
            color: "#c53030",
            fontSize: 13
          }}
        >
          ⚠️ {error}
        </div>
      )}

      {showSettings && (
        <SDRAgentConfigurator
          agentId="calendar"
          agentName="Calendar AI"
          onSave={() => setShowSettings(false)}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
};
