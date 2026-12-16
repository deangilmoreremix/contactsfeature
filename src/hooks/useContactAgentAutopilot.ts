import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import {
  startSdrAutopilot,
  pauseSdrAutopilot,
  resumeSdrAutopilot,
  stopSdrAutopilot,
  getAutopilotLogs,
} from "../agents/sdr/runSdrAutopilot";

export type FollowupMode = "manual" | "reply-only" | "2-step" | "5-step";

export interface ContactAgentSettings {
  personaId: string;
  isEnabled: boolean;
  autopilotEnabled: boolean;
  followupMode: FollowupMode;
  customNotes: string;
  sequenceLength: number;
  maxEmailsPerDay: number;
  respectBusinessHours: boolean;
}

export interface AutopilotLog {
  id: string;
  message: string;
  level: string;
  created_at: string;
}

interface AgentSettingsRow {
  persona_id?: string | null;
  agent_key?: string | null;
  is_enabled?: boolean | null;
  autopilot_enabled?: boolean | null;
  followup_mode?: string | null;
  notes?: string | null;
  custom_instructions?: string | null;
  sequence_length?: number | null;
  max_emails_per_day?: number | null;
  respect_business_hours?: boolean | null;
}

export const DEFAULT_AGENT_SETTINGS: ContactAgentSettings = {
  personaId: "cold_saas_founder",
  isEnabled: false,
  autopilotEnabled: false,
  followupMode: "manual",
  customNotes: "",
  sequenceLength: 5,
  maxEmailsPerDay: 3,
  respectBusinessHours: true,
};

export const followupModeOptions: {
  value: FollowupMode;
  label: string;
  description: string;
}[] = [
  { value: "manual", label: "Manual", description: "No automated responses" },
  {
    value: "reply-only",
    label: "Reply Only",
    description: "Respond to direct replies only",
  },
  {
    value: "2-step",
    label: "2-Step Sequence",
    description: "Initial response + 1 follow-up",
  },
  {
    value: "5-step",
    label: "5-Step Sequence",
    description: "Multi-touch nurture sequence",
  },
];

const FOLLOWUP_MODES: readonly string[] = followupModeOptions.map(
  (m) => m.value,
);

function toFollowupMode(value: unknown): FollowupMode {
  return typeof value === "string" && FOLLOWUP_MODES.includes(value)
    ? (value as FollowupMode)
    : "manual";
}

/**
 * Shared state and handlers for the per-contact outbound agent / SDR autopilot panels.
 * Settings are persisted in contact_agent_settings (one row per contact, enforced by a unique index).
 */
export function useContactAgentAutopilot(
  contactId: string,
  onSettingsChange?: (settings: ContactAgentSettings) => void,
) {
  const [settings, setSettings] = useState<ContactAgentSettings>(
    DEFAULT_AGENT_SETTINGS,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [autopilotStatus, setAutopilotStatus] = useState<string | null>(null);
  const [logs, setLogs] = useState<AutopilotLog[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [lastActivity, setLastActivity] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const { data: rawRow } = await supabase
        .from("contact_agent_settings")
        .select("*")
        .eq("contact_id", contactId)
        .maybeSingle();
      if (cancelled) return;
      const data = rawRow as AgentSettingsRow | null;
      if (data) {
        setSettings({
          personaId: data.persona_id || data.agent_key || "cold_saas_founder",
          isEnabled: data.is_enabled ?? false,
          autopilotEnabled: data.autopilot_enabled ?? false,
          followupMode: toFollowupMode(data.followup_mode),
          customNotes: data.notes || data.custom_instructions || "",
          sequenceLength: data.sequence_length || 5,
          maxEmailsPerDay: data.max_emails_per_day || 3,
          respectBusinessHours: data.respect_business_hours ?? true,
        });
      }

      const { data: rawState } = await supabase
        .from("autopilot_state")
        .select("status")
        .eq("lead_id", contactId)
        .eq("agent_type", "sdr_autopilot")
        .maybeSingle();
      const stateData = rawState as { status: string } | null;
      if (!cancelled && stateData) {
        setAutopilotStatus(stateData.status);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [contactId]);

  const handleSettingChange = useCallback(
    <K extends keyof ContactAgentSettings>(
      key: K,
      value: ContactAgentSettings[K],
    ) => {
      const next = { ...settings, [key]: value };
      setSettings(next);
      onSettingsChange?.(next);
    },
    [settings, onSettingsChange],
  );

  const resetSettings = useCallback(
    () => setSettings(DEFAULT_AGENT_SETTINGS),
    [],
  );

  const stamp = (label: string) =>
    setLastActivity(`${label} - ${new Date().toLocaleTimeString()}`);

  /** Persists settings. Returns true on success so callers (start autopilot) can abort on failure. */
  const handleSave = useCallback(async (): Promise<boolean> => {
    setIsLoading(true);
    setActionError(null);
    try {
      const row: Record<string, unknown> = {
        contact_id: contactId,
        persona_id: settings.personaId,
        is_enabled: settings.isEnabled,
        autopilot_enabled: settings.autopilotEnabled,
        followup_mode: settings.followupMode,
        notes: settings.customNotes,
        sequence_length: settings.sequenceLength,
        max_emails_per_day: settings.maxEmailsPerDay,
        respect_business_hours: settings.respectBusinessHours,
        updated_at: new Date().toISOString(),
      };
      const { error } = await supabase
        .from("contact_agent_settings")
        .upsert(row as never, { onConflict: "contact_id" });
      if (error) throw error;
      stamp("Settings saved");
      return true;
    } catch (error) {
      console.error("Failed to save agent settings:", error);
      setActionError("Failed to save settings");
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [contactId, settings]);

  const runAction = async (
    fn: () => Promise<{ success: boolean; error?: string | undefined }>,
    fallback: string,
    onOk: () => void,
  ) => {
    setIsLoading(true);
    setActionError(null);
    try {
      const result = await fn();
      if (!result.success) throw new Error(result.error || fallback);
      onOk();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : fallback);
    } finally {
      setIsLoading(false);
    }
  };

  const handleStartAutopilot = async () => {
    const saved = await handleSave();
    if (!saved) return;
    await runAction(
      () =>
        startSdrAutopilot({
          contactId,
          personaId: settings.personaId,
          sequenceLength: settings.sequenceLength,
        }),
      "Failed to start autopilot",
      () => {
        setAutopilotStatus("active");
        setSettings((prev) => ({
          ...prev,
          autopilotEnabled: true,
          isEnabled: true,
        }));
        stamp("Autopilot started");
      },
    );
  };

  const handlePauseAutopilot = () =>
    runAction(
      () => pauseSdrAutopilot(contactId),
      "Failed to pause",
      () => {
        setAutopilotStatus("paused");
        stamp("Autopilot paused");
      },
    );

  const handleResumeAutopilot = () =>
    runAction(
      () => resumeSdrAutopilot(contactId),
      "Failed to resume",
      () => {
        setAutopilotStatus("active");
        stamp("Autopilot resumed");
      },
    );

  const handleStopAutopilot = () =>
    runAction(
      () => stopSdrAutopilot(contactId),
      "Failed to stop",
      () => {
        setAutopilotStatus("stopped");
        setSettings((prev) => ({ ...prev, autopilotEnabled: false }));
        stamp("Autopilot stopped");
      },
    );

  const handleLoadLogs = async () => {
    const result = await getAutopilotLogs(contactId);
    setLogs(result.logs as AutopilotLog[]);
    setShowLogs(true);
  };

  return {
    settings,
    isLoading,
    autopilotStatus,
    logs,
    showLogs,
    setShowLogs,
    lastActivity,
    actionError,
    isAutopilotRunning: autopilotStatus === "active",
    isAutopilotPaused: autopilotStatus === "paused",
    handleSettingChange,
    resetSettings,
    handleSave,
    handleStartAutopilot,
    handlePauseAutopilot,
    handleResumeAutopilot,
    handleStopAutopilot,
    handleLoadLogs,
  };
}
