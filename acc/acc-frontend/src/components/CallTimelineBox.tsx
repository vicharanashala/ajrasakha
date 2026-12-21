import { Clock, UserCheck, AlertTriangle, ArrowRightLeft, PhoneOff, Headphones } from "lucide-react";
import { Badge } from "./atoms/badge";
import type { CallHistoryItem, CallTimelineEvent } from "@/hooks/api/plivo/api";
import { format } from "date-fns";

interface CallTimelineBoxProps {
  call: CallHistoryItem;
}

export const CallTimelineBox = ({ call }: CallTimelineBoxProps) => {
  const events: CallTimelineEvent[] =
    call.callDetails?.timelineEvents && call.callDetails.timelineEvents.length > 0
      ? call.callDetails.timelineEvents
      : [
          ...(call.startTime
            ? [
                {
                  type: "call_started",
                  timestamp: call.startTime,
                  summary: `${call.direction === "outbound" ? "Outbound" : "Inbound"} call started`,
                },
              ]
            : []),
          ...(call.agentUsername || call.callDetails?.agent?.username
            ? [
                {
                  type: "agent_answered",
                  timestamp: call.startTime,
                  actorName: call.agentUsername || call.callDetails?.agent?.username,
                  summary: `Handled by ${call.agentUsername || call.callDetails?.agent?.username}`,
                },
              ]
            : []),
          ...(call.status
            ? [
                {
                  type: "call_ended",
                  timestamp: call.startTime,
                  summary: `Call ${call.status} (${call.duration || 0}s)`,
                },
              ]
            : []),
        ];

  if (events.length === 0) return null;

  const getIcon = (type: string) => {
    switch (type) {
      case "supervisor_joined":
        return <Headphones className="w-3.5 h-3.5 text-indigo-600" />;
      case "escalation_requested":
      case "escalation_failed":
        return <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />;
      case "call_diverted":
      case "warm_transfer_handover":
      case "divert_failed":
        return <ArrowRightLeft className="w-3.5 h-3.5 text-sky-600" />;
      case "call_ended":
      case "participant_left":
        return <PhoneOff className="w-3.5 h-3.5 text-zinc-500" />;
      default:
        return <UserCheck className="w-3.5 h-3.5 text-emerald-600" />;
    }
  };

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-xl p-3.5 border border-zinc-200/60 dark:border-zinc-800/60 shadow-sm space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-bold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-2">
          <Clock className="w-3.5 h-3.5 text-indigo-500" />
          <span>Call Timeline</span>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {call.callDetails?.wasEscalated && (
            <Badge className="text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30">
              Escalated
            </Badge>
          )}
          {call.callDetails?.supervisorJoined && (
            <Badge className="text-[10px] bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30">
              Supervisor Joined
            </Badge>
          )}
          {call.callDetails?.wasDiverted && (
            <Badge className="text-[10px] bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30">
              Diverted
            </Badge>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        {events.map((ev, idx) => (
          <div
            key={idx}
            className="flex items-start gap-2.5 text-xs py-1 border-b border-zinc-100 dark:border-zinc-800/60 last:border-b-0"
          >
            <div className="mt-0.5 shrink-0">{getIcon(ev.type)}</div>
            <div className="flex-1 min-w-0">
              <span className="font-medium text-zinc-800 dark:text-zinc-200">{ev.summary}</span>
            </div>
            {ev.timestamp && (
              <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                {format(new Date(ev.timestamp), "HH:mm:ss")}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
