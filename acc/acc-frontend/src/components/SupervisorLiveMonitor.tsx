import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./atoms/card";
import { Button } from "./atoms/button";
import { Badge } from "./atoms/badge";
import {
  PhoneCall,
  Users,
  Clock,
  Coffee,
  Activity,
  RefreshCw,
  Headphones,
  ArrowRightLeft,
  AlertTriangle,
  Wifi,
  WifiOff,
  X,
  Check,
  Target,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  plivoApi,
  type SupervisorLiveFloorResponse,
  type LiveFloorAgentItem,
  type LiveFloorActiveCall,
} from "@/hooks/api/plivo/api";
import { usePlivo } from "@/context/PlivoContext";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { getCurrentUser } from "@/hooks/api/api-fetch";
import { getIdToken } from "firebase/auth";
import { getSessionId } from "@/lib/session";
import { env } from "@/config/env";
import { toast } from "sonner";

const formatDurationShort = (totalSeconds: number): string => {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
};

interface SupervisorLiveMonitorProps {
  onJoinedCall?: () => void;
}

export const SupervisorLiveMonitor = ({ onJoinedCall }: SupervisorLiveMonitorProps) => {
  const { data: currentUser } = useGetCurrentUser({ enabled: true });
  const { joinCallAsSupervisor } = usePlivo();

  const [floor, setFloor] = useState<SupervisorLiveFloorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tickOffset, setTickOffset] = useState(0);
  const [statusFilter, setStatusFilter] = useState<"all" | "in_call" | "idle" | "offline">("all");
  const [joiningCallUuid, setJoiningCallUuid] = useState<string | null>(null);

  // Divert modal state
  const [divertTargetCall, setDivertTargetCall] = useState<LiveFloorActiveCall | null>(null);
  const [selectedDivertAgentId, setSelectedDivertAgentId] = useState<string>("");
  const [isDiverting, setIsDiverting] = useState(false);

  const fetchFloor = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const data = await plivoApi.getSupervisorLiveFloor();
      setFloor(data);
      setTickOffset(0);
    } catch (err: any) {
      if (manual) toast.error(err?.message || "Failed to refresh live monitor");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchFloor(false);
    const poll = setInterval(() => fetchFloor(false), 15000);
    return () => clearInterval(poll);
  }, [fetchFloor]);

  // 1-second local ticker for live call duration & idle timers
  useEffect(() => {
    const ticker = setInterval(() => {
      setTickOffset((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(ticker);
  }, []);

  // Real-time SSE updates from backend
  useEffect(() => {
    let eventSource: EventSource | null = null;
    let disposed = false;

    const connectSse = async () => {
      try {
        const fbUser = await getCurrentUser();
        if (!fbUser || disposed) return;
        const token = await getIdToken(fbUser);
        if (disposed) return;

        const sessionId = getSessionId();
        const sseUrl = `${env.apiBaseUrl()}/plivo/supervisor/live-stream?token=${encodeURIComponent(token)}${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ""}`;
        let sseErrors = 0;
        eventSource = new EventSource(sseUrl);
        eventSource.onopen = () => {
          sseErrors = 0;
        };
        eventSource.onerror = () => {
          sseErrors += 1;
          if (sseErrors >= 3) {
            eventSource?.close();
            eventSource = null;
          }
        };
        eventSource.onmessage = (evt) => {
          try {
            const parsed = JSON.parse(evt.data);
            if (parsed.type && parsed.type !== "connected") {
              fetchFloor(false);
            }
          } catch {
            // ignore keepalive
          }
        };
      } catch {
        // SSE optional fallback to polling
      }
    };

    connectSse();
    return () => {
      disposed = true;
      if (eventSource) eventSource.close();
    };
  }, [fetchFloor]);

  const handleJoinCall = async (callUuid: string, farmerNumber?: string) => {
    if (joiningCallUuid) return;
    setJoiningCallUuid(callUuid);
    try {
      const ok = await joinCallAsSupervisor(callUuid, farmerNumber);
      if (ok && onJoinedCall) {
        onJoinedCall();
      }
    } finally {
      setJoiningCallUuid(null);
    }
  };

  const handleConfirmDivert = async () => {
    if (!divertTargetCall || !selectedDivertAgentId || isDiverting) return;
    setIsDiverting(true);
    try {
      const res = await plivoApi.divertCall(divertTargetCall.callUuid, selectedDivertAgentId);
      toast.success(`Diverting call to ${res.targetName}...`);
      setDivertTargetCall(null);
      setSelectedDivertAgentId("");
      fetchFloor(false);
    } catch (err: any) {
      toast.error(err?.message || "Failed to divert call");
    } finally {
      setIsDiverting(false);
    }
  };

  if (loading && !floor) {
    return (
      <div className="flex items-center justify-center h-72 text-muted-foreground gap-2">
        <RefreshCw className="w-5 h-5 animate-spin text-indigo-600" />
        <span>Loading Live Team Monitor...</span>
      </div>
    );
  }

  const summary = floor?.summary;
  const agents = floor?.agents || [];
  const activeCalls = floor?.activeCalls || [];

  const filteredAgents = agents.filter((a) =>
    statusFilter === "all" ? true : a.status === statusFilter
  );

  const idleCandidatesForDivert = (call: LiveFloorActiveCall): LiveFloorAgentItem[] => {
    const selfId = currentUser?._id ? String(currentUser._id) : "";
    return agents.filter(
      (a) =>
        a.isOnline &&
        !a.isBusy &&
        a.userId !== selfId &&
        a.userId !== call.currentOwnerUserId &&
        !call.participants.some((p) => p.userId === a.userId && p.status !== "left")
    );
  };

  return (
    <div className="w-full max-w-7xl mx-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <Activity className="w-6 h-6 text-emerald-600" />
            Live Floor Monitor
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Real-time agent occupancy, idle timers, breaks, daily targets, and live call barge-in / diversion.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchFloor(true)}
            disabled={refreshing}
            className="gap-2"
          >
            <RefreshCw className={cn("w-4 h-4", refreshing && "animate-spin")} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Top KPI Cards */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <Card className="border-emerald-500/30 bg-emerald-500/5">
            <CardContent className="p-4">
              <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" /> Online
              </div>
              <div className="text-2xl font-extrabold mt-1 font-mono">
                {summary.onlineCount} <span className="text-sm font-normal text-muted-foreground">/ {summary.totalTeam}</span>
              </div>
            </CardContent>
          </Card>

          <Card className="border-sky-500/30 bg-sky-500/5">
            <CardContent className="p-4">
              <div className="text-xs font-semibold text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
                <PhoneCall className="w-3.5 h-3.5 animate-pulse" /> In Live Call
              </div>
              <div className="text-2xl font-extrabold mt-1 font-mono">{summary.inCallCount}</div>
            </CardContent>
          </Card>

          <Card className="border-amber-500/30 bg-amber-500/5">
            <CardContent className="p-4">
              <div className="text-xs font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" /> Idle
              </div>
              <div className="text-2xl font-extrabold mt-1 font-mono">{summary.idleCount}</div>
            </CardContent>
          </Card>

          <Card className="border-zinc-300 dark:border-zinc-700">
            <CardContent className="p-4">
              <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-400 flex items-center gap-1.5">
                <Coffee className="w-3.5 h-3.5" /> Offline / Break
              </div>
              <div className="text-2xl font-extrabold mt-1 font-mono">{summary.offlineCount}</div>
            </CardContent>
          </Card>

          <Card className="border-indigo-500/30 bg-indigo-500/5">
            <CardContent className="p-4">
              <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-400 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> Escalated Today
              </div>
              <div className="text-2xl font-extrabold mt-1 font-mono">{summary.escalatedTodayCount}</div>
            </CardContent>
          </Card>

          <Card className="border-emerald-600/30 bg-emerald-600/5">
            <CardContent className="p-4">
              <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <Target className="w-3.5 h-3.5" /> Team Target
              </div>
              <div className="text-2xl font-extrabold mt-1 font-mono">
                {summary.teamCallsAttendedToday} <span className="text-sm font-normal text-muted-foreground">/ {summary.teamDailyTargetTotal}</span>
              </div>
              <div className="text-[11px] text-muted-foreground">{summary.teamTargetPct}% achieved</div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Active Calls Section (Quick Join / Divert) */}
      {activeCalls.length > 0 && (
        <Card className="border-sky-500/30">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <PhoneCall className="w-4 h-4 text-sky-600 animate-pulse" />
              Active Live Calls ({activeCalls.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {activeCalls.map((call) => {
              const liveDur = call.durationSeconds + tickOffset;
              const canJoin = call.status === "connected" || call.status === "in-progress" || call.status === "held";
              const isAlreadyOnCall = call.participants.some((p) => p.userId === String(currentUser?._id));
              return (
                <div
                  key={call.callUuid}
                  className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-sm">{call.farmerNumber}</span>
                      <Badge variant="outline" className="text-[10px] capitalize">{call.direction}</Badge>
                      <Badge className="text-[10px] bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30">
                        {call.status} • {formatDurationShort(liveDur)}
                      </Badge>
                      {call.supervisorJoined && (
                        <Badge className="text-[10px] bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                          Supervisor In Call
                        </Badge>
                      )}
                      {call.wasDiverted && (
                        <Badge variant="secondary" className="text-[10px]">Diverted</Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Handler: <span className="font-semibold text-foreground">{call.currentOwnerName}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {canJoin && !isAlreadyOnCall && (
                      <Button
                        size="sm"
                        onClick={() => handleJoinCall(call.callUuid, call.farmerNumber)}
                        disabled={joiningCallUuid === call.callUuid}
                        className="h-8 text-xs gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white"
                      >
                        <Headphones className="w-3.5 h-3.5" />
                        {joiningCallUuid === call.callUuid ? "Joining..." : "Join Call"}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setDivertTargetCall(call);
                        setSelectedDivertAgentId("");
                      }}
                      className="h-8 text-xs gap-1.5"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      Divert
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Agent Floor Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          {(["all", "in_call", "idle", "offline"] as const).map((st) => (
            <Button
              key={st}
              size="sm"
              variant={statusFilter === st ? "default" : "outline"}
              onClick={() => setStatusFilter(st)}
              className="capitalize text-xs h-8"
            >
              {st === "all"
                ? `All (${agents.length})`
                : st === "in_call"
                  ? `In Call (${summary?.inCallCount || 0})`
                  : st === "idle"
                    ? `Idle (${summary?.idleCount || 0})`
                    : `Offline / Break (${summary?.offlineCount || 0})`}
            </Button>
          ))}
        </div>
      </div>

      {/* Agent Floor Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredAgents.map((agent) => {
          const liveCallDur = agent.status === "in_call" ? agent.currentCallDurationSeconds + tickOffset : 0;
          const liveIdle = agent.status === "idle" ? agent.idleSeconds + tickOffset : 0;
          const liveAway = agent.status === "offline" && agent.awaySeconds > 0 ? agent.awaySeconds + tickOffset : 0;
          const isLongIdle = agent.status === "idle" && liveIdle >= 1800; // >= 30 mins
          const isCriticalIdle = agent.status === "idle" && liveIdle >= 7200; // >= 2 hrs
          const pct = Math.min(100, agent.targetAttainmentPct);

          const matchingActiveCall = agent.currentCallUuid
            ? activeCalls.find((c) => c.callUuid === agent.currentCallUuid)
            : undefined;

          return (
            <Card
              key={agent.userId}
              className={cn(
                "transition-all border",
                agent.status === "in_call" && "border-sky-500/40 shadow-sm",
                isCriticalIdle && "border-rose-500/50 bg-rose-500/5",
                isLongIdle && !isCriticalIdle && "border-amber-500/50 bg-amber-500/5"
              )}
            >
              <CardContent className="p-4 space-y-3">
                {/* Top Identity + Status */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-sm truncate flex items-center gap-1.5">
                      <span>{agent.name}</span>
                      <Badge variant="outline" className="text-[10px] capitalize">
                        {agent.role === "supervisor" ? "Supervisor" : "Agent"}
                      </Badge>
                    </div>
                    <div className="text-xs text-muted-foreground truncate">{agent.email}</div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {agent.isOnline && (
                      agent.networkQuality === "weak" ? (
                        <span title="Weak Network"><WifiOff className="w-3.5 h-3.5 text-rose-500" /></span>
                      ) : (
                        <span title="Healthy Network"><Wifi className="w-3.5 h-3.5 text-emerald-500" /></span>
                      )
                    )}
                    <Badge
                      className={cn(
                        "text-[11px]",
                        agent.status === "in_call" && "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
                        agent.status === "idle" && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
                        agent.status === "offline" && "bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300"
                      )}
                    >
                      {agent.status === "in_call" ? "In Call" : agent.status === "idle" ? "Idle" : "Offline"}
                    </Badge>
                  </div>
                </div>

                {/* Live Activity Banner */}
                {agent.status === "in_call" && (
                  <div className="p-2.5 rounded-lg bg-sky-50 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-800/50 text-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-sky-900 dark:text-sky-200">
                        {agent.currentCallPhoneNumber || "Active Call"}
                      </span>
                      <span className="font-mono font-semibold text-sky-700 dark:text-sky-300">
                        {formatDurationShort(liveCallDur)}
                      </span>
                    </div>
                    {matchingActiveCall && (
                      <div className="flex items-center gap-2 pt-1">
                        {(matchingActiveCall.status === "connected" || matchingActiveCall.status === "in-progress") &&
                          !matchingActiveCall.participants.some((p) => p.userId === String(currentUser?._id)) && (
                            <Button
                              size="sm"
                              onClick={() => handleJoinCall(matchingActiveCall.callUuid, matchingActiveCall.farmerNumber)}
                              disabled={joiningCallUuid === matchingActiveCall.callUuid}
                              className="h-7 text-[11px] flex-1 gap-1 bg-indigo-600 hover:bg-indigo-700 text-white"
                            >
                              <Headphones className="w-3 h-3" />
                              Join Call
                            </Button>
                          )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setDivertTargetCall(matchingActiveCall);
                            setSelectedDivertAgentId("");
                          }}
                          className="h-7 text-[11px] flex-1 gap-1"
                        >
                          <ArrowRightLeft className="w-3 h-3" />
                          Divert
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {agent.status === "idle" && (
                  <div
                    className={cn(
                      "px-2.5 py-2 rounded-lg text-xs flex items-center justify-between border",
                      isCriticalIdle
                        ? "bg-rose-100/70 dark:bg-rose-950/40 border-rose-300 text-rose-800 dark:text-rose-200"
                        : isLongIdle
                          ? "bg-amber-100/70 dark:bg-amber-950/40 border-amber-300 text-amber-800 dark:text-amber-200"
                          : "bg-zinc-50 dark:bg-zinc-900/50 border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300"
                    )}
                  >
                    <span className="flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" />
                      Sitting idle
                    </span>
                    <span className="font-mono font-bold">{formatDurationShort(liveIdle)}</span>
                  </div>
                )}

                {agent.status === "offline" && (
                  <div className="px-2.5 py-2 rounded-lg text-xs flex items-center justify-between bg-zinc-100/80 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400">
                    <span className="flex items-center gap-1.5">
                      <Coffee className="w-3.5 h-3.5" />
                      {liveAway > 0 ? "Away / Break" : "Not logged in today"}
                    </span>
                    {liveAway > 0 && <span className="font-mono font-bold">{formatDurationShort(liveAway)}</span>}
                  </div>
                )}

                {/* Daily Target Progress */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">Daily Target</span>
                    <span className="font-mono font-semibold">
                      {agent.callsAttendedToday} / {agent.dailyCallTarget} ({agent.targetAttainmentPct}%)
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all",
                        agent.targetAchieved ? "bg-emerald-500" : "bg-indigo-600"
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>

                {/* Compact Footer Stats */}
                <div className="grid grid-cols-3 gap-2 pt-1 border-t border-zinc-100 dark:border-zinc-800 text-[11px]">
                  <div>
                    <div className="text-muted-foreground">Online</div>
                    <div className="font-mono font-semibold">{formatDurationShort(agent.onlineSecondsToday)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Breaks ({agent.breakCountToday})</div>
                    <div className="font-mono font-semibold">{formatDurationShort(agent.breakSecondsToday)}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Escalations</div>
                    <div className="font-mono font-semibold">{agent.escalationsToday}</div>
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Divert Call Modal */}
      {divertTargetCall && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl w-full max-w-md space-y-4 border border-zinc-200 dark:border-zinc-800 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold flex items-center gap-2">
                <ArrowRightLeft className="w-4 h-4 text-indigo-600" />
                Divert Live Call
              </h3>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDivertTargetCall(null)}
                className="h-8 w-8 p-0"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Divert farmer <span className="font-mono font-semibold text-foreground">{divertTargetCall.farmerNumber}</span> from{" "}
              <span className="font-semibold text-foreground">{divertTargetCall.currentOwnerName}</span> to an available idle agent or supervisor:
            </p>

            <div className="max-h-64 overflow-y-auto space-y-2">
              {idleCandidatesForDivert(divertTargetCall).length === 0 ? (
                <div className="text-center py-6 text-xs text-muted-foreground">
                  No other online idle agents or supervisors are currently available.
                </div>
              ) : (
                idleCandidatesForDivert(divertTargetCall).map((candidate) => {
                  const selected = selectedDivertAgentId === candidate.userId;
                  return (
                    <div
                      key={candidate.userId}
                      onClick={() => setSelectedDivertAgentId(candidate.userId)}
                      className={cn(
                        "p-3 rounded-xl border cursor-pointer flex items-center justify-between transition-all",
                        selected
                          ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40"
                          : "border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
                      )}
                    >
                      <div>
                        <div className="text-sm font-semibold">
                          {candidate.name}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          Idle {formatDurationShort(candidate.idleSeconds + tickOffset)} • {candidate.callsAttendedToday}/{candidate.dailyCallTarget} calls today
                        </div>
                      </div>
                      {selected && <Check className="w-4 h-4 text-indigo-600" />}
                    </div>
                  );
                })
              )}
            </div>

            <div className="flex gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => setDivertTargetCall(null)}
                disabled={isDiverting}
              >
                Cancel
              </Button>
              <Button
                className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white"
                disabled={!selectedDivertAgentId || isDiverting}
                onClick={handleConfirmDivert}
              >
                {isDiverting ? "Diverting..." : "Confirm Divert"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
