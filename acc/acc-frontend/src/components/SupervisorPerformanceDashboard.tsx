import { useState, useEffect, useCallback } from "react";
import {
  startOfDay,
  endOfDay,
  startOfWeek,
  endOfWeek,
  startOfMonth,
  endOfMonth,
  format,
} from "date-fns";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "./atoms/card";
import { Button } from "./atoms/button";
import { Badge } from "./atoms/badge";
import { Input } from "./atoms/input";
import {
  RefreshCw,
  Download,
  Search,
  BarChart3,
  Phone,
  Clock,
  Target,
  AlertTriangle,
  ArrowRightLeft,
  X,
  CheckCircle2,
  Coffee,
  TrendingUp,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
  Legend,
} from "recharts";
import {
  plivoApi,
  type SupervisorTeamAnalyticsResponse,
  type SupervisorAgentDetailedAnalyticsResponse,
} from "@/hooks/api/plivo/api";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

type TimeFilter = "today" | "week" | "month" | "custom" | "all";
const OUTCOME_META: Record<string, { label: string; color: string }> = {
  completed: { label: "Completed", color: "#10b981" },
  rejected: { label: "Rejected", color: "#ef4444" },
  failed: { label: "Failed", color: "#6366f1" },
  "no-answer": { label: "No Answer", color: "#f59e0b" },
};

const TIME_FILTER_LABELS: Record<TimeFilter, string> = {
  today: "Today",
  week: "This Week",
  month: "This Month",
  all: "All Time",
  custom: "Custom",
};

const buildDateRange = (filter: TimeFilter, customStart?: string, customEnd?: string) => {
  const now = new Date();
  switch (filter) {
    case "today":
      return {
        startDate: startOfDay(now).toISOString(),
        endDate: endOfDay(now).toISOString(),
      };
    case "week":
      return {
        startDate: startOfWeek(now, { weekStartsOn: 1 }).toISOString(),
        endDate: endOfWeek(now, { weekStartsOn: 1 }).toISOString(),
      };
    case "month":
      return {
        startDate: startOfMonth(now).toISOString(),
        endDate: endOfMonth(now).toISOString(),
      };
    case "custom":
      if (customStart && customEnd) {
        return {
          startDate: startOfDay(new Date(customStart)).toISOString(),
          endDate: endOfDay(new Date(customEnd)).toISOString(),
        };
      }
      return undefined;
    case "all":
      return {
        startDate: new Date("2024-01-01T00:00:00Z").toISOString(),
        endDate: endOfDay(now).toISOString(),
      };
  }
};

const formatDuration = (seconds: number): string => {
  const s = Math.max(0, Math.round(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
};

interface SupervisorPerformanceDashboardProps {
  onViewAgentCallLogs?: (agentId: string) => void;
}

export const SupervisorPerformanceDashboard = ({
  onViewAgentCallLogs,
}: SupervisorPerformanceDashboardProps) => {
  const [timeFilter, setTimeFilter] = useState<TimeFilter>("today");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");
  const [search, setSearch] = useState("");
  const [data, setData] = useState<SupervisorTeamAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  // Per-agent drill-down state
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [agentDetail, setAgentDetail] = useState<SupervisorAgentDetailedAnalyticsResponse | null>(null);
  const [agentLoading, setAgentLoading] = useState(false);
  const [agentTimeFilter, setAgentTimeFilter] = useState<TimeFilter>("today");
  const [agentCustomStartDate, setAgentCustomStartDate] = useState("");
  const [agentCustomEndDate, setAgentCustomEndDate] = useState("");

  const fetchTeamAnalytics = useCallback(async () => {
    const range = buildDateRange(timeFilter, customStartDate, customEndDate);
    if (timeFilter === "custom" && !range) return;
    setLoading(true);
    try {
      const res = await plivoApi.getSupervisorTeamAnalytics(range);
      setData(res);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load team analytics");
    } finally {
      setLoading(false);
    }
  }, [timeFilter, customStartDate, customEndDate]);

  useEffect(() => {
    fetchTeamAnalytics();
  }, [fetchTeamAnalytics]);

  const fetchAgentDetail = useCallback(
    async (agentId: string, filter: TimeFilter, customStart?: string, customEnd?: string) => {
      const range = buildDateRange(filter, customStart, customEnd);
      if (filter === "custom" && !range) return;
      setAgentLoading(true);
      try {
        const detail = await plivoApi.getSupervisorAgentAnalytics(agentId, range);
        setAgentDetail(detail);
      } catch (err: any) {
        toast.error(err?.message || "Failed to load agent details");
      } finally {
        setAgentLoading(false);
      }
    },
    []
  );

  const handleOpenAgentDetail = (agentId: string) => {
    setSelectedAgentId(agentId);
    setAgentDetail(null);
    setAgentTimeFilter(timeFilter);
    setAgentCustomStartDate(customStartDate);
    setAgentCustomEndDate(customEndDate);
    fetchAgentDetail(agentId, timeFilter, customStartDate, customEndDate);
  };

  const handleAgentTimeFilterChange = (nextFilter: TimeFilter) => {
    setAgentTimeFilter(nextFilter);
    if (!selectedAgentId) return;
    if (nextFilter === "custom") {
      if (agentCustomStartDate && agentCustomEndDate) {
        fetchAgentDetail(selectedAgentId, "custom", agentCustomStartDate, agentCustomEndDate);
      }
      return;
    }
    fetchAgentDetail(selectedAgentId, nextFilter);
  };

  const handleExportCsv = () => {
    if (!data?.agents?.length) return;
    const headers = [
      "Name",
      "Email",
      "Role",
      "Calls Received",
      "Calls Attended",
      "Daily Target",
      "Period Target",
      "Target %",
      "Days Target Met",
      "Active Days",
      "Avg Duration (s)",
      "Online Time (s)",
      "Break Time (s)",
      "Breaks Taken",
      "Escalations Sent",
      "Diverts In",
      "Diverts Out",
      "Completion %",
    ];
    const rows = data.agents.map((a) => [
      `"${a.name}"`,
      `"${a.email}"`,
      a.role,
      a.callsReceived,
      a.callsAttended,
      a.dailyCallTarget,
      a.periodTargetCalls,
      `${a.targetAttainmentPct}%`,
      a.daysTargetMetCount,
      a.activeDaysCount,
      a.avgDurationSeconds,
      a.onlineSeconds,
      a.breakSeconds,
      a.breakCount,
      a.escalationsSent,
      a.divertsIn,
      a.divertsOut,
      `${a.completionRatePct}%`,
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `acc_team_performance_${timeFilter}_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const callOutcomeChartData = (data?.callsByStatus || [])
    .filter((item) => Boolean(OUTCOME_META[item.status]) && item.count > 0)
    .map((item) => ({
      status: item.status,
      name: OUTCOME_META[item.status].label,
      color: OUTCOME_META[item.status].color,
      count: item.count,
    }));

  const filteredAgents = (data?.agents || []).filter((a) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return a.name.toLowerCase().includes(q) || a.email.toLowerCase().includes(q);
  });

  return (
    <div className="w-full max-w-7xl mx-auto p-6 space-y-6">
      {/* Header & Period Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-indigo-600" />
            Team Performance & Work Analysis
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Daily, weekly, and monthly agent scorecard, target attainment, break durations, and call outcomes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(["today", "week", "month", "all", "custom"] as const).map((f) => (
            <Button
              key={f}
              size="sm"
              variant={timeFilter === f ? "default" : "outline"}
              onClick={() => setTimeFilter(f)}
              className="capitalize text-xs h-8"
            >
              {f === "today" ? "Today" : f === "week" ? "This Week" : f === "month" ? "This Month" : f === "all" ? "All Time" : "Custom"}
            </Button>
          ))}
          <Button size="sm" variant="outline" onClick={fetchTeamAnalytics} className="h-8 gap-1.5 text-xs">
            <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
          <Button size="sm" variant="outline" onClick={handleExportCsv} disabled={!data?.agents?.length} className="h-8 gap-1.5 text-xs">
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </Button>
        </div>
      </div>

      {timeFilter === "custom" && (
        <Card>
          <CardContent className="pt-5 flex flex-col sm:flex-row gap-3 items-end">
            <div className="flex-1">
              <label className="text-xs font-semibold block mb-1">Start Date</label>
              <Input type="date" value={customStartDate} onChange={(e) => setCustomStartDate(e.target.value)} />
            </div>
            <div className="flex-1">
              <label className="text-xs font-semibold block mb-1">End Date</label>
              <Input type="date" value={customEndDate} onChange={(e) => setCustomEndDate(e.target.value)} />
            </div>
            <Button onClick={fetchTeamAnalytics} disabled={!customStartDate || !customEndDate}>
              Apply Range
            </Button>
          </CardContent>
        </Card>
      )}

      {loading && !data ? (
        <div className="flex items-center justify-center h-64 text-muted-foreground gap-2">
          <RefreshCw className="w-5 h-5 animate-spin text-indigo-600" />
          Loading team performance metrics...
        </div>
      ) : data ? (
        <>
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <Card>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5" /> Received / Attended
                </div>
                <div className="text-2xl font-bold mt-1 font-mono">
                  {data.summary.totalCallsAttended}{" "}
                  <span className="text-xs font-normal text-muted-foreground">/ {data.summary.totalCallsReceived}</span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Completion Rate
                </div>
                <div className="text-2xl font-bold mt-1 font-mono">{data.summary.completionRatePct}%</div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" /> Avg Call Duration
                </div>
                <div className="text-2xl font-bold mt-1 font-mono">{formatDuration(data.summary.avgDurationSeconds)}</div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <Target className="w-3.5 h-3.5 text-indigo-600" /> Target Met Agents
                </div>
                <div className="text-2xl font-bold mt-1 font-mono">
                  {data.summary.targetMetAgentsCount}{" "}
                  <span className="text-xs font-normal text-muted-foreground">/ {data.summary.totalAgents}</span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" /> Escalations
                </div>
                <div className="text-2xl font-bold mt-1 font-mono">
                  {data.summary.totalEscalations}{" "}
                  <span className="text-xs font-normal text-muted-foreground">({data.summary.escalationRatePct}%)</span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5 text-sky-600" /> Diverts
                </div>
                <div className="text-2xl font-bold mt-1 font-mono">{data.summary.totalDiverts}</div>
              </CardContent>
            </Card>
          </div>

          {/* Charts Row */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-base">Calls Attended vs. Target by Agent</CardTitle>
                <CardDescription>Click any agent in the table below for full Daily/Weekly/Monthly drill-down</CardDescription>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={data.agents.slice(0, 12)}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="callsAttended" name="Attended" fill="#10b981" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="periodTargetCalls" name="Target" fill="#6366f1" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Call Outcomes</CardTitle>
                <CardDescription>Completed vs Rejected / Failed / No Answer</CardDescription>
              </CardHeader>
              <CardContent>
                {callOutcomeChartData.length === 0 ? (
                  <div className="flex items-center justify-center h-[260px] text-xs text-muted-foreground">
                    No call outcomes recorded for this period.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height={260}>
                    <PieChart>
                      <Pie
                        data={callOutcomeChartData}
                        dataKey="count"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        outerRadius={80}
                        label
                      >
                        {callOutcomeChartData.map((entry) => (
                          <Cell key={entry.status} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip />
                      <Legend />
                    </PieChart>
                  </ResponsiveContainer>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Hourly Volume Trend */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Hourly Call Volume (IST)</CardTitle>
              <CardDescription>Peak incoming & outbound hours for workload planning</CardDescription>
            </CardHeader>
            <CardContent>
              <ResponsiveContainer width="100%" height={220}>
                <AreaChart data={data.hourlyVolume}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis />
                  <Tooltip />
                  <Area type="monotone" dataKey="count" name="Calls" stroke="#6366f1" fill="#6366f1" fillOpacity={0.2} />
                </AreaChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          {/* Agent Performance Scorecard Table */}
          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <CardTitle className="text-base">Agent Performance Scorecard</CardTitle>
                <CardDescription>Click any row to inspect per-agent daily/weekly/monthly breakdown and break timelines</CardDescription>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search agent..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9 h-8 text-xs"
                />
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b bg-muted/50 text-left">
                      <th className="p-3 font-semibold">Agent</th>
                      <th className="p-3 font-semibold">Received / Attended</th>
                      <th className="p-3 font-semibold">Target Progress</th>
                      <th className="p-3 font-semibold">Days Met</th>
                      <th className="p-3 font-semibold">Avg Duration</th>
                      <th className="p-3 font-semibold">Online Time</th>
                      <th className="p-3 font-semibold">Break Time</th>
                      <th className="p-3 font-semibold">Escalations</th>
                      <th className="p-3 font-semibold">Diverts</th>
                      <th className="p-3 font-semibold">Completion</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAgents.map((a) => (
                      <tr
                        key={a.userId}
                        onClick={() => handleOpenAgentDetail(a.userId)}
                        className="border-b hover:bg-muted/40 cursor-pointer transition-colors"
                      >
                        <td className="p-3">
                          <div className="font-semibold flex items-center gap-1.5">
                            <span>{a.name}</span>
                            <Badge variant="outline" className="text-[10px] capitalize">
                              {a.role === "supervisor" ? "Sup" : "Agent"}
                            </Badge>
                          </div>
                          <div className="text-[11px] text-muted-foreground">{a.email}</div>
                        </td>
                        <td className="p-3 font-mono">
                          <span className="font-bold">{a.callsAttended}</span>{" "}
                          <span className="text-muted-foreground">/ {a.callsReceived}</span>
                        </td>
                        <td className="p-3">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold">
                              {a.callsAttended}/{a.periodTargetCalls}
                            </span>
                            <Badge variant={a.targetAttainmentPct >= 100 ? "default" : "secondary"} className="text-[10px]">
                              {a.targetAttainmentPct}%
                            </Badge>
                          </div>
                        </td>
                        <td className="p-3 font-mono">
                          {a.daysTargetMetCount} / {a.activeDaysCount}
                        </td>
                        <td className="p-3 font-mono">{formatDuration(a.avgDurationSeconds)}</td>
                        <td className="p-3 font-mono">{formatDuration(a.onlineSeconds)}</td>
                        <td className="p-3 font-mono">
                          {formatDuration(a.breakSeconds)}{" "}
                          <span className="text-muted-foreground">({a.breakCount})</span>
                        </td>
                        <td className="p-3 font-mono">
                          {a.role === "supervisor" ? a.supervisorJoins : a.escalationsSent}
                        </td>
                        <td
                          className="p-3 font-mono whitespace-nowrap"
                          title="Calls transferred to this agent vs. moved away to another agent"
                        >
                          <span className="text-emerald-700 dark:text-emerald-400">Received: {a.divertsIn}</span>
                          <span className="mx-1.5 text-muted-foreground">/</span>
                          <span className="text-amber-700 dark:text-amber-400">Away: {a.divertsOut}</span>
                        </td>
                        <td className="p-3 font-mono font-semibold">{a.completionRatePct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      ) : null}

      {/* Per-Agent Drill-Down Modal */}
      {selectedAgentId && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-zinc-950 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="p-4 border-b space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold flex items-center gap-2">
                    <TrendingUp className="w-5 h-5 text-indigo-600" />
                    {agentDetail?.agent?.name || "Agent Details"} — {TIME_FILTER_LABELS[agentTimeFilter]} Report
                  </h2>
                  <p className="text-xs text-muted-foreground">{agentDetail?.agent?.email}</p>
                </div>
                <div className="flex items-center gap-2">
                  {onViewAgentCallLogs && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const targetId = selectedAgentId;
                        setSelectedAgentId(null);
                        if (targetId) onViewAgentCallLogs(targetId);
                      }}
                      className="h-8 gap-1.5 text-xs font-semibold border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>Call Logs</span>
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setSelectedAgentId(null)} className="h-8 w-8 p-0">
                    <X className="w-4 h-4" />
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(["today", "week", "month", "all", "custom"] as const).map((f) => (
                  <Button
                    key={f}
                    size="sm"
                    variant={agentTimeFilter === f ? "default" : "outline"}
                    onClick={() => handleAgentTimeFilterChange(f)}
                    className="text-xs h-7 px-2.5"
                  >
                    {TIME_FILTER_LABELS[f]}
                  </Button>
                ))}
                {agentTimeFilter === "custom" && (
                  <div className="flex flex-wrap items-center gap-1.5 ml-1">
                    <Input
                      type="date"
                      value={agentCustomStartDate}
                      onChange={(e) => setAgentCustomStartDate(e.target.value)}
                      className="h-7 w-36 text-xs"
                    />
                    <span className="text-xs text-muted-foreground">to</span>
                    <Input
                      type="date"
                      value={agentCustomEndDate}
                      onChange={(e) => setAgentCustomEndDate(e.target.value)}
                      className="h-7 w-36 text-xs"
                    />
                    <Button
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      disabled={!agentCustomStartDate || !agentCustomEndDate || agentLoading}
                      onClick={() =>
                        fetchAgentDetail(selectedAgentId, "custom", agentCustomStartDate, agentCustomEndDate)
                      }
                    >
                      Apply
                    </Button>
                  </div>
                )}
              </div>
            </div>

            <div className="p-5 overflow-y-auto space-y-5 flex-1">
              {agentLoading || !agentDetail ? (
                <div className="flex items-center justify-center h-48 gap-2 text-muted-foreground">
                  <RefreshCw className="w-5 h-5 animate-spin text-indigo-600" />
                  Loading per-agent statistics...
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    <div className="p-3 rounded-xl border bg-muted/20">
                      <div className="text-[11px] text-muted-foreground">Attended / Received</div>
                      <div className="text-xl font-bold font-mono">
                        {agentDetail.summary.callsAttended} / {agentDetail.summary.callsReceived}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl border bg-muted/20">
                      <div className="text-[11px] text-muted-foreground">Target Met Days</div>
                      <div className="text-xl font-bold font-mono">
                        {agentDetail.summary.daysTargetMetCount} / {agentDetail.summary.activeDaysCount} ({agentDetail.summary.targetAttainmentPct}%)
                      </div>
                    </div>
                    <div className="p-3 rounded-xl border bg-muted/20">
                      <div className="text-[11px] text-muted-foreground">Online / Break Time</div>
                      <div className="text-sm font-bold font-mono mt-1">
                        {formatDuration(agentDetail.summary.onlineSeconds)} / {formatDuration(agentDetail.summary.breakSeconds)} ({agentDetail.summary.breakCount} breaks)
                      </div>
                    </div>
                    <div className="p-3 rounded-xl border bg-muted/20">
                      <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 text-amber-600" />
                        Escalations
                      </div>
                      <div className="text-xl font-bold font-mono mt-0.5">
                        {agentDetail.summary.escalationsCount}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {agentDetail.agent.role === "supervisor" ? "Joined calls" : "Requested help"}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl border bg-muted/20">
                      <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <ArrowRightLeft className="w-3 h-3 text-sky-600" />
                        Call Diverts
                      </div>
                      <div className="flex items-center gap-2 text-xs font-mono font-bold mt-1.5">
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Received: {agentDetail.summary.divertsIn}
                        </span>
                        <span className="text-muted-foreground">•</span>
                        <span className="text-amber-700 dark:text-amber-400">
                          Away: {agentDetail.summary.divertsOut}
                        </span>
                      </div>
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        Transferred in vs. moved away
                      </div>
                    </div>
                  </div>

                  {agentDetail.dailyBreakdown.length > 0 && (
                    <Card>
                      <CardHeader className="pb-2">
                        <CardTitle className="text-sm">Day-by-Day Calls vs. Target ({agentDetail.agent.dailyCallTarget}/day)</CardTitle>
                      </CardHeader>
                      <CardContent>
                        <ResponsiveContainer width="100%" height={200}>
                          <BarChart data={agentDetail.dailyBreakdown}>
                            <CartesianGrid strokeDasharray="3 3" />
                            <XAxis dataKey="dateKey" tick={{ fontSize: 11 }} />
                            <YAxis />
                            <Tooltip />
                            <Bar dataKey="attended" name="Attended" fill="#10b981" radius={[4, 4, 0, 0]} />
                            <Bar dataKey="target" name="Target" fill="#6366f1" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </CardContent>
                    </Card>
                  )}

                  {/* Online / Break Session Log */}
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center gap-1.5">
                        <Coffee className="w-4 h-4 text-amber-600" />
                        Online & Break Activity Log — {TIME_FILTER_LABELS[agentTimeFilter]}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="max-h-56 overflow-y-auto space-y-1.5 text-xs">
                      {agentDetail.activityTimeline.length === 0 ? (
                        <div className="text-muted-foreground">
                          No Online/Offline activity logged in this period ({TIME_FILTER_LABELS[agentTimeFilter]}).
                        </div>
                      ) : (
                        agentDetail.activityTimeline.map((item, idx) => (
                          <div key={idx} className="flex items-center justify-between py-1 border-b last:border-b-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Badge
                                variant={item.event === "online" ? "default" : "secondary"}
                                className="text-[10px] capitalize"
                              >
                                {item.event.replace("_", " ")}
                              </Badge>
                              <span className="font-mono">
                                {format(new Date(item.timestamp), "MMM dd, HH:mm:ss")}
                              </span>
                              {item.reason === "carried_session" && (
                                <span className="text-[10px] text-muted-foreground italic">
                                  (continued session)
                                </span>
                              )}
                            </div>
                            {item.durationUntilNextSeconds !== undefined && (
                              <span className="font-mono text-muted-foreground">
                                {item.event === "online" ? "Online for " : "Away for "}
                                {formatDuration(item.durationUntilNextSeconds)}
                              </span>
                            )}
                          </div>
                        ))
                      )}
                    </CardContent>
                  </Card>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
