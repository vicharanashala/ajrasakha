import { useState, useEffect } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useAuthStore } from "@/stores/auth-store";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@/components/atoms/tabs";
import { ThemeToggleCompact } from "@/components/atoms/ThemeToggle";
import { UserProfileActions } from "@/components/atoms/user-profile-actions";
import { ReviewNotificationsBell } from "@/components/ReviewNotificationsBell";
import { CallAgentDashboard } from "@/components/CallAgentDashboard";
import { CallInterface } from "@/components/CallInterface";
import { CallHistory } from "@/components/CallHistory";
import { CallLog, type CallLogPresetAgentFilter } from "@/components/CallLog";
import { SupervisorCallLogs } from "@/components/SupervisorCallLogs";
import { ACCAnalyticsDashboard } from "@/components/ACCAnalyticsDashboard";
import { ManageCallAgents } from "@/components/ManageCallAgents";
import { SupervisorLiveMonitor } from "@/components/SupervisorLiveMonitor";
import { SupervisorPerformanceDashboard } from "@/components/SupervisorPerformanceDashboard";
import { Spinner } from "@/components/atoms/spinner";
import { UserService } from "@/hooks/services/userService";
import { cn } from "@/lib/utils";

import {
  Phone,
  Clock,
  TrendingUp,
  BarChart3,
  Users,
  Loader2,
  Activity,
  Award,
} from "lucide-react";
import { PlivoProvider, SHOW_UNDELIVERED_CALL_ALERTS, usePlivo } from "@/context/PlivoContext";
import { measureNetworkLatency, type NetworkQualityResult } from "@/utils/networkQuality";
import { toast } from "sonner";

export const Route = createFileRoute("/call-agent-dashboard/")({
  component: DashboardWithProvider,
});

function DashboardWithProvider() {
  return (
    <PlivoProvider>
      <DashboardComponent />
    </PlivoProvider>
  );
}

function DashboardComponent() {
  const navigate = useNavigate();
  const { user: authUser } = useAuthStore();
  const {
    data: user,
    isLoading,
    refetch: refetchUser,
  } = useGetCurrentUser({ enabled: !!authUser });
  const { isNetworkWeak, triggerUndeliveredAlert } = usePlivo();
  const [activeTab, setActiveTab] = useState("call_dashboard");
  const [callLogPreset, setCallLogPreset] = useState<CallLogPresetAgentFilter | null>(null);
  const [queryJumpTarget, setQueryJumpTarget] = useState<{
    callUuid: string;
    queryId?: string;
    submittedByAgentId?: string;
    nonce: number;
  } | null>(null);
  const [commentJumpTarget, setCommentJumpTarget] = useState<{
    callUuid: string;
    commentId?: string;
    nonce: number;
  } | null>(null);
  const [isTogglingStatus, setIsTogglingStatus] = useState(false);
  const [networkLatency, setNetworkLatency] = useState<NetworkQualityResult | null>(null);

  useEffect(() => {
    if (!authUser) {
      navigate({ to: "/auth" });
    }
  }, [authUser, navigate]);

  // Listen for View Details / Supervisor Comment events from Review Notifications Bell or live toast
  useEffect(() => {
    const handleViewCallQuery = (e: any) => {
      const { callUuid, queryId, submittedByAgentId } = e.detail || {};
      if (callUuid) {
        setQueryJumpTarget({
          callUuid,
          queryId,
          submittedByAgentId,
          nonce: Date.now(),
        });
      }
      setActiveTab("call_history");
    };
    const handleViewCallComment = (e: any) => {
      const { callUuid, commentId } = e.detail || {};
      if (!callUuid) return;
      setCommentJumpTarget({
        callUuid,
        commentId,
        nonce: Date.now(),
      });
      setActiveTab("call_history");
    };
    window.addEventListener("acc:view-call-query", handleViewCallQuery);
    window.addEventListener("acc:view-call-comment", handleViewCallComment);
    return () => {
      window.removeEventListener("acc:view-call-query", handleViewCallQuery);
      window.removeEventListener("acc:view-call-comment", handleViewCallComment);
    };
  }, []);

  // Heartbeat for Call Agents & Supervisors
  useEffect(() => {
    if (!user || (user.role !== "call_agent" && user.role !== "supervisor") || !user.isCallAgentActive) return;

    const userService = new UserService();
    const sendHeartbeat = async () => {
      try {
        const effectiveWeak = isNetworkWeak || Boolean(networkLatency?.isWeak);
        const res = await userService.sendHeartbeat({
          networkQuality: effectiveWeak ? "weak" : "healthy",
          networkRtt: networkLatency?.rtt,
        });
        if (res && res.isCallAgentActive === false) {
          refetchUser();
          return;
        }
        if (SHOW_UNDELIVERED_CALL_ALERTS && res?.alerts && Array.isArray(res.alerts) && res.alerts.length > 0) {
          for (const alert of res.alerts) {
            triggerUndeliveredAlert({
              callUuid: alert.callUuid,
              number: alert.callerNumber,
              reason: alert.reason,
            });
            toast.error(`⚠️ Missed Call from ${alert.callerNumber}: Call could not reach your device due to weak network.`, {
              duration: 5000,
            });
          }
        }
      } catch (err) {
        console.error("Failed to send heartbeat:", err);
      }
    };

    sendHeartbeat();

    const interval = setInterval(sendHeartbeat, 30000);

    return () => clearInterval(interval);
  }, [user?.role, user?.isCallAgentActive, triggerUndeliveredAlert, isNetworkWeak, networkLatency]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!user) return null;

  const isCallAgent = user.role === "call_agent";
  const isSupervisor = user.role === "supervisor";
  const isVoiceHandler = isCallAgent || isSupervisor;
  const isAdmin = user.role === "admin" || user.role === "moderator";

  const menuItems = [
    ...(isVoiceHandler
      ? [
          { id: "call_dashboard", label: isSupervisor ? "My Dashboard" : "Dashboard", icon: TrendingUp },
          { id: "call_interface", label: "Call Interface", icon: Phone },
          { id: "call_history", label: isSupervisor ? "Call Logs" : "Call History", icon: Clock },
        ]
      : []),
    ...(isSupervisor || isAdmin
      ? [
          { id: "supervisor_monitor", label: "Live Monitor", icon: Activity },
          { id: "supervisor_analytics", label: "Team Performance", icon: Award },
        ]
      : []),
    ...(isAdmin
      ? [
          { id: "acc_analytics", label: "ACC Analytics", icon: BarChart3 },
          { id: "manage_agents", label: "Manage Agents", icon: Users },
          { id: "call_log", label: "Call Log", icon: Clock },
        ]
      : []),
  ];

  // If activeTab is not in menuItems, set default
  const hasActiveTab = menuItems.some((item) => item.id === activeTab);
  const currentTab = hasActiveTab ? activeTab : menuItems[0]?.id || "";

  const handleViewAgentCallLogs = (agentId: string) => {
    setCallLogPreset({ agentId, nonce: Date.now() });
    setActiveTab(isSupervisor ? "call_history" : "call_log");
  };

  const isAgentOnline =
    Boolean(user?.isCallAgentActive) ||
    (Boolean(user?.agent) && user?.agent !== "not_available");

  const handleToggleAgentStatus = async () => {
    if (isTogglingStatus) return;
    setIsTogglingStatus(true);
    const newStatus = !isAgentOnline;
    try {
      if (newStatus) {
        const net = await measureNetworkLatency();
        setNetworkLatency(net);
        if (net.isWeak) {
          toast.warning(`⚠️ Weak internet detected (${net.rtt}ms latency). Incoming calls may fail to reach your screen.`, {
            duration: 5000,
          });
        }
      } else {
        setNetworkLatency(null);
      }
      const userService = new UserService();
      await userService.toggleAgentStatus(newStatus);
      toast.success(
        newStatus
          ? "You are now online and ready to receive calls"
          : "You are now offline",
      );
      await refetchUser();
    } catch (error: any) {
      console.error("Error toggling agent status:", error);
      toast.error(error.message || "Failed to update agent status");
    } finally {
      setIsTogglingStatus(false);
    }
  };

  return (
    <div className="flex flex-col h-screen bg-background text-foreground overflow-hidden font-sans">
      <Tabs
        value={currentTab}
        onValueChange={setActiveTab}
        className="h-full flex flex-col w-full"
      >
        {/* Top Navbar */}
        <header className="sticky top-0 z-50 w-full border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60 shrink-0">
          <div className="mx-auto flex items-center justify-between gap-4 px-4 py-3">
            {/* Logo */}
            <div className="flex items-center gap-3 shrink-0">
              <img
                src="/annam-logo.png"
                alt="Annam Logo"
                className="h-10 w-auto md:h-14"
              />
              <span className="font-extrabold text-base md:text-xl text-primary-accent tracking-tight hidden sm:inline-block">
                Annam Call Centre
              </span>
            </div>

            {/* Navigation Tabs */}
            <div className="flex-1 flex justify-center min-w-0">
              <TabsList className="flex gap-2 overflow-x-auto whitespace-nowrap bg-transparent p-0 no-scrollbar">
                {menuItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <TabsTrigger
                      key={item.id}
                      value={item.id}
                      className="px-2 md:px-3 py-1.5 rounded-lg font-medium text-sm md:text-base transition-all duration-150 flex-shrink-0 flex items-center gap-2 cursor-pointer"
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </div>

            {/* Right Side Controls */}
            <div className="flex items-center gap-3 shrink-0">
              {isVoiceHandler && (
                <button
                  type="button"
                  onClick={handleToggleAgentStatus}
                  disabled={isTogglingStatus}
                  className={cn(
                    "inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold tracking-wide transition-all duration-200 border cursor-pointer select-none shadow-sm",
                    isAgentOnline
                      ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20 shadow-emerald-500/5"
                      : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700 hover:bg-zinc-200/80 dark:hover:bg-zinc-700/60",
                  )}
                  title={
                    isAgentOnline ? "Click to Go Offline" : "Click to Go Online"
                  }
                >
                  {isTogglingStatus ? (
                    <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />
                  ) : (
                    <span
                      className={cn(
                        "w-2 h-2 rounded-full",
                        isAgentOnline
                          ? "bg-emerald-500 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.8)]"
                          : "bg-zinc-400 dark:bg-zinc-500",
                      )}
                    />
                  )}
                  <span>{isAgentOnline ? "Online" : "Offline"}</span>
                </button>
              )}

              {/* Network Latency Status Indicator */}
              {isVoiceHandler && isAgentOnline && (
                <span
                  className={cn(
                    "hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border select-none transition-colors",
                    isNetworkWeak || Boolean(networkLatency?.isWeak)
                      ? "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30"
                      : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
                  )}
                  title={
                    isNetworkWeak || Boolean(networkLatency?.isWeak)
                      ? "Weak internet: Connection degraded or unstable"
                      : "Strong internet: Connection stable"
                  }
                >
                  <span
                    className={cn(
                      "w-1.5 h-1.5 rounded-full",
                      isNetworkWeak || Boolean(networkLatency?.isWeak)
                        ? "bg-amber-500 animate-ping"
                        : "bg-emerald-500"
                    )}
                  />
                  {isNetworkWeak || Boolean(networkLatency?.isWeak) ? "Internet: Weak" : "Internet: Strong"}
                </span>
              )}

              {isVoiceHandler && <ReviewNotificationsBell />}

              <ThemeToggleCompact />

              {/* User Dropdown Profile Actions */}
              <UserProfileActions />
            </div>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 overflow-y-auto bg-background">
          <div className="flex-1">
            {isVoiceHandler && (
              <>
                <TabsContent
                  value="call_interface"
                  className="m-0 h-full p-2.5 sm:p-4 lg:p-6 outline-none"
                >
                  <CallInterface />
                </TabsContent>
                <TabsContent
                  value="call_dashboard"
                  className="m-0 h-full p-6 outline-none"
                >
                  <CallAgentDashboard />
                </TabsContent>
                <TabsContent
                  value="call_history"
                  className="m-0 h-full p-6 outline-none"
                >
                  <div className="w-full max-w-full">
                    {isSupervisor ? (
                      <SupervisorCallLogs
                        supervisorUserId={user._id ? String(user._id) : undefined}
                        onRedial={() => setActiveTab("call_interface")}
                        presetAgentFilter={callLogPreset}
                        onPresetApplied={() => setCallLogPreset(null)}
                        queryJumpTarget={queryJumpTarget}
                        onQueryJumpHandled={() => setQueryJumpTarget(null)}
                        commentJumpTarget={commentJumpTarget}
                        onCommentJumpHandled={() => setCommentJumpTarget(null)}
                      />
                    ) : (
                      <CallHistory
                        onRedial={() => setActiveTab("call_interface")}
                        queryJumpTarget={queryJumpTarget}
                        onQueryJumpHandled={() => setQueryJumpTarget(null)}
                        commentJumpTarget={commentJumpTarget}
                        onCommentJumpHandled={() => setCommentJumpTarget(null)}
                      />
                    )}
                  </div>
                </TabsContent>
              </>
            )}
            {(isSupervisor || isAdmin) && (
              <>
                <TabsContent
                  value="supervisor_monitor"
                  className="m-0 h-full outline-none"
                >
                  <SupervisorLiveMonitor
                    onJoinedCall={() => setActiveTab("call_interface")}
                  />
                </TabsContent>
                <TabsContent
                  value="supervisor_analytics"
                  className="m-0 h-full outline-none"
                >
                  <SupervisorPerformanceDashboard onViewAgentCallLogs={handleViewAgentCallLogs} />
                </TabsContent>
                {isAdmin && (
                  <TabsContent
                    value="call_log"
                    className="m-0 h-full p-6 outline-none"
                  >
                    <div className="w-full max-w-full">
                      <CallLog
                        presetAgentFilter={callLogPreset}
                        onPresetApplied={() => setCallLogPreset(null)}
                      />
                    </div>
                  </TabsContent>
                )}
              </>
            )}
            {isAdmin && (
              <>
                <TabsContent
                  value="acc_analytics"
                  className="m-0 h-full p-6 outline-none"
                >
                  <ACCAnalyticsDashboard />
                </TabsContent>
                <TabsContent
                  value="manage_agents"
                  className="m-0 h-full p-6 outline-none"
                >
                  <ManageCallAgents />
                </TabsContent>
              </>
            )}
          </div>
        </main>
      </Tabs>
    </div>
  );
}
