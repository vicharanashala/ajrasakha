import { useEffect, useState } from "react";
import { UserRound, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { CallHistory } from "./CallHistory";
import { CallLog, type CallLogPresetAgentFilter } from "./CallLog";

type SupervisorLogScope = "my" | "team";

interface SupervisorCallLogsProps {
  supervisorUserId?: string;
  onRedial?: (phoneNumber: string) => void;
  presetAgentFilter?: CallLogPresetAgentFilter | null;
  onPresetApplied?: () => void;
}

/**
 * Unified Call Logs panel for Supervisors with a segmented scope toggle
 * switching between the supervisor's own calls (`My Call History`) and
 * full team logs (`Team Call Logs`).
 */
export const SupervisorCallLogs = ({
  supervisorUserId,
  onRedial,
  presetAgentFilter,
  onPresetApplied,
}: SupervisorCallLogsProps) => {
  const [scope, setScope] = useState<SupervisorLogScope>(
    presetAgentFilter?.agentId ? "team" : "my"
  );

  useEffect(() => {
    if (presetAgentFilter?.agentId) {
      setScope("team");
    }
  }, [presetAgentFilter?.nonce, presetAgentFilter?.agentId]);

  const scopeToggle = (
    <div
      role="tablist"
      aria-label="Call log scope"
      className="inline-flex items-center rounded-lg bg-muted p-1 border border-border/60"
    >
      <button
        type="button"
        role="tab"
        aria-selected={scope === "my"}
        onClick={() => setScope("my")}
        className={cn(
          "inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer",
          scope === "my"
            ? "bg-background text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <UserRound className="h-3.5 w-3.5" />
        <span>My Call History</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={scope === "team"}
        onClick={() => setScope("team")}
        className={cn(
          "inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer",
          scope === "team"
            ? "bg-background text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <Users className="h-3.5 w-3.5" />
        <span>Team Call Logs</span>
      </button>
    </div>
  );

  if (scope === "team") {
    return (
      <CallLog
        title="Team Call Logs"
        headerControls={scopeToggle}
        presetAgentFilter={presetAgentFilter}
        onPresetApplied={onPresetApplied}
      />
    );
  }

  return (
    <CallHistory
      agentId={supervisorUserId}
      title="My Call History"
      onRedial={onRedial}
      headerControls={scopeToggle}
    />
  );
};

export default SupervisorCallLogs;
