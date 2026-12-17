import { Fragment, useState, useEffect, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "./atoms/card";
import { Button } from "./atoms/button";
import { Badge } from "./atoms/badge";
import {
  Phone,
  Filter,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Eye,
  ChevronDown,
  Globe,
  UserRound,
  ExternalLink,
  MessageSquare,
  CheckCircle2,
  Clock,
  AlertCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { plivoApi } from "@/hooks/api/plivo/api";
import type { CallHistoryItem } from "@/hooks/api/plivo/api";
import { UserService } from "@/hooks/services/userService";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import type { IUser } from "@/types";
import { format } from "date-fns";
import { FarmerDetails } from "./FarmerDetails";
import { AudioPlayer } from "./atoms/AudioPlayer";
import { CallTimelineBox } from "./CallTimelineBox";
import { SupervisorCommentsSection } from "./SupervisorCommentsSection";
import {

  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@radix-ui/react-accordion";

const formatDomainField = (domainVal: any): string => {
  if (!domainVal) return "N/A";
  if (Array.isArray(domainVal)) {
    return domainVal.filter(Boolean).join(", ");
  }
  return String(domainVal);
};

const getQueryMetadata = (qItem: any, callDetails?: any, farmerProfile?: any) => {
  const meta = qItem?.metadata || {};
  const fallbackMeta = callDetails?.QA_pairs?.metadata || {};

  const crop = meta.extracted_crop || meta.crop || qItem?.crop || fallbackMeta.extracted_crop || fallbackMeta.crop;
  const season = meta.extracted_season || meta.season || qItem?.season || fallbackMeta.extracted_season || fallbackMeta.season;
  const state = meta.extracted_state || meta.state || qItem?.state || fallbackMeta.extracted_state || fallbackMeta.state || farmerProfile?.state || farmerProfile?.stateName;
  const district = meta.extracted_district || meta.district || qItem?.district || fallbackMeta.extracted_district || fallbackMeta.district || farmerProfile?.district || farmerProfile?.districtName;
  const block = meta.extracted_block || meta.block || qItem?.block || fallbackMeta.extracted_block || fallbackMeta.block || farmerProfile?.block || farmerProfile?.blockName;
  const village = meta.extracted_village || meta.village || qItem?.village || fallbackMeta.extracted_village || fallbackMeta.village || farmerProfile?.village || farmerProfile?.villageName;
  const domain = meta.extracted_domain || meta.domain || meta.standardized_domains || qItem?.domain || fallbackMeta.extracted_domain || fallbackMeta.domain;
  const specialist = qItem?.agri_specialist || meta.agri_specialist || "ACC_AGENT";
  const reference = qItem?.referenceSource || meta.referenceSource;
  const weather = qItem?.weather || meta.weather;

  return { crop, season, state, district, block, village, domain, specialist, reference, weather };
};

const isOurNumberOrSip = (val?: string) => {
  if (!val) return false;
  const clean = String(val).replace(/[^\d]/g, "");
  const lower = String(val).toLowerCase();
  return (
    lower.startsWith("sip:") ||
    lower.includes("phone.plivo.com") ||
    lower.includes("endpoint") ||
    clean.includes("8031150392") ||
    clean.includes("15551234567") ||
    /[a-zA-Z]/.test(lower)
  );
};

export const getFarmerPhoneNumber = (call: CallHistoryItem): string => {
  const isOutbound = String(call.direction || "").toLowerCase() === "outbound";
  if (isOutbound) {
    if (call.to && !isOurNumberOrSip(call.to)) return call.to;
    if (call.farmerProfile?.phoneNo && !isOurNumberOrSip(call.farmerProfile.phoneNo)) return call.farmerProfile.phoneNo;
    if (call.from && !isOurNumberOrSip(call.from)) return call.from;
    return call.to || call.from || "";
  } else {
    if (call.from && !isOurNumberOrSip(call.from)) return call.from;
    if (call.farmerProfile?.phoneNo && !isOurNumberOrSip(call.farmerProfile.phoneNo)) return call.farmerProfile.phoneNo;
    if (call.to && !isOurNumberOrSip(call.to)) return call.to;
    return call.from || call.to || "";
  }
};

const renderMarkdown = (text: string) => {
  if (!text) return null;

  const parseInlineMarkdown = (textVal: string) => {
    if (!textVal) return "";
    const boldParts = textVal.split(/\*\*([^*]+)\*\*/g);
    return boldParts.flatMap((boldPart, bIdx) => {
      const isBold = bIdx % 2 === 1;
      const codeParts = boldPart.split(/`([^`]+)`/g);
      const elements = codeParts.flatMap((codePart, cIdx) => {
        const isCode = cIdx % 2 === 1;
        if (isCode) {
          return (
            <code
              key={`c-${bIdx}-${cIdx}`}
              className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-mono text-[11px] border border-zinc-200/50 dark:border-zinc-700/50"
            >
              {codePart}
            </code>
          );
        }
        const italicParts = codePart.split(/\*([^*]+)\*/g);
        return italicParts.map((italicPart, iIdx) => {
          const isItalic = iIdx % 2 === 1;
          if (isItalic) {
            return (
              <em
                key={`i-${bIdx}-${cIdx}-${iIdx}`}
                className="italic text-zinc-850 dark:text-zinc-200"
              >
                {italicPart}
              </em>
            );
          }
          return italicPart;
        });
      });

      if (isBold) {
        return (
          <strong
            key={`b-${bIdx}`}
            className="font-bold text-zinc-950 dark:text-zinc-50"
          >
            {elements}
          </strong>
        );
      }
      return elements;
    });
  };

  const lines = text.split("\n");
  const blocks: any[] = [];
  let currentList: { type: "bullet" | "number"; items: string[] } | null = null;

  const pushCurrentList = () => {
    if (currentList) {
      blocks.push({
        type: currentList.type === "bullet" ? "unordered-list" : "ordered-list",
        items: currentList.items,
      });
      currentList = null;
    }
  };

  lines.forEach((line) => {
    const trimmed = line.trim();

    const isBullet = trimmed.startsWith("-") || trimmed.startsWith("*");
    const numberMatch = trimmed.match(/^\d+\.\s+(.*)$/);

    if (isBullet) {
      const itemText = trimmed.replace(/^[-*]\s*/, "");
      if (currentList && currentList.type === "bullet") {
        currentList.items.push(itemText);
      } else {
        pushCurrentList();
        currentList = { type: "bullet", items: [itemText] };
      }
    } else if (numberMatch) {
      const itemText = numberMatch[1];
      if (currentList && currentList.type === "number") {
        currentList.items.push(itemText);
      } else {
        pushCurrentList();
        currentList = { type: "number", items: [itemText] };
      }
    } else {
      pushCurrentList();

      const headerMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (headerMatch) {
        blocks.push({
          type: "header",
          level: headerMatch[1].length,
          text: headerMatch[2],
        });
      } else if (trimmed.length > 0) {
        blocks.push({
          type: "paragraph",
          text: line,
        });
      } else {
        blocks.push({
          type: "empty-line",
        });
      }
    }
  });

  pushCurrentList();

  return blocks.map((block, idx) => {
    switch (block.type) {
      case "header": {
        const level = block.level;
        if (level === 1) {
          return (
            <h1
              key={idx}
              className="text-[13.5px] font-extrabold text-zinc-950 dark:text-zinc-50 mt-4 mb-2 pb-1 border-b border-zinc-100 dark:border-zinc-800"
            >
              {parseInlineMarkdown(block.text)}
            </h1>
          );
        }
        if (level === 2) {
          return (
            <h2
              key={idx}
              className="text-xs font-bold text-zinc-900 dark:text-zinc-100 mt-3.5 mb-1.5"
            >
              {parseInlineMarkdown(block.text)}
            </h2>
          );
        }
        return (
          <h3
            key={idx}
            className="text-[11.5px] font-semibold text-zinc-800 dark:text-zinc-200 mt-3 mb-1"
          >
            {parseInlineMarkdown(block.text)}
          </h3>
        );
      }
      case "unordered-list":
        return (
          <ul key={idx} className="space-y-1.5 my-2.5 pl-1.5">
            {block.items.map((item: string, itemIdx: number) => (
              <li
                key={itemIdx}
                className="text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300 flex items-start gap-2"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400 mt-1.5 shrink-0" />
                <span className="flex-1">{parseInlineMarkdown(item)}</span>
              </li>
            ))}
          </ul>
        );
      case "ordered-list":
        return (
          <ol key={idx} className="space-y-1.5 my-2.5 pl-1.5">
            {block.items.map((item: string, itemIdx: number) => (
              <li
                key={itemIdx}
                className="text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300 flex items-start gap-2"
              >
                <span className="flex-shrink-0 w-4 h-4 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-[9px] font-bold mt-0.5">
                  {itemIdx + 1}
                </span>
                <span className="flex-1 pt-0.5">
                  {parseInlineMarkdown(item)}
                </span>
              </li>
            ))}
          </ol>
        );
      case "paragraph":
        return (
          <p
            key={idx}
            className="text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300 mb-2 last:mb-0"
          >
            {parseInlineMarkdown(block.text)}
          </p>
        );
      case "empty-line":
        return <div key={idx} className="h-1.5" />;
      default:
        return null;
    }
  });
};

export interface CallLogPresetAgentFilter {
  agentId: string;
  nonce: number;
}

interface CallLogProps {
  title?: string;
  headerControls?: React.ReactNode;
  presetAgentFilter?: CallLogPresetAgentFilter | null;
  onPresetApplied?: () => void;
  queryJumpTarget?: {
    callUuid: string;
    queryId?: string;
    nonce: number;
  } | null;
  onQueryJumpHandled?: () => void;
}

export const CallLog = ({
  title,
  headerControls,
  presetAgentFilter,
  onPresetApplied,
  queryJumpTarget,
  onQueryJumpHandled,
}: CallLogProps) => {
  const { data: currentUser } = useGetCurrentUser();
  const isSupervisor = currentUser?.role === "supervisor";
  const [calls, setCalls] = useState<CallHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pagination
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(20);

  // Farmer / call details expansion
  const [selectedCallForDetails, setSelectedCallForDetails] = useState<
    string | null
  >(null);
  const callsRef = useRef<CallHistoryItem[]>([]);
  callsRef.current = calls;
  const pinnedCallRef = useRef<CallHistoryItem | null>(null);

  useEffect(() => {
    const pinned = pinnedCallRef.current;
    if (!pinned || selectedCallForDetails !== pinned.uuid) return;
    if (!calls.some((c) => c.uuid === pinned.uuid)) {
      setCalls((prev) =>
        prev.some((c) => c.uuid === pinned.uuid) ? prev : [pinned, ...prev]
      );
    }
  }, [calls, selectedCallForDetails]);

  useEffect(() => {
    const targetCallUuid = queryJumpTarget?.callUuid;
    if (!targetCallUuid) return;

    let cancelled = false;
    const targetQueryId = queryJumpTarget.queryId;

    const jump = async () => {
      setSelectedCallForDetails(targetCallUuid);

      const existing = callsRef.current.find((c) => c.uuid === targetCallUuid);
      const existingQuery = targetQueryId
        ? existing?.callDetails?.queries?.find((q) => String(q._id) === String(targetQueryId))
        : undefined;
      const needsRefresh =
        !existing ||
        (Boolean(targetQueryId) &&
          (!existingQuery ||
            (existingQuery.reviewStatus !== "approved" && existingQuery.reviewStatus !== "rejected")));

      if (needsRefresh) {
        try {
          const fetched = await plivoApi.getCallHistory({
            callUuid: targetCallUuid,
            limit: 1,
          });
          if (!cancelled && fetched && fetched.length > 0) {
            const freshCall = fetched[0];
            pinnedCallRef.current = freshCall;
            setCalls((prev) => {
              const idx = prev.findIndex((c) => c.uuid === targetCallUuid);
              if (idx === -1) return [freshCall, ...prev];
              const next = [...prev];
              next[idx] = freshCall;
              return next;
            });
          }
        } catch (err) {
          console.error("Failed to fetch call for reviewed query in CallLog:", err);
        }
      }

      if (!cancelled) {
        setTimeout(() => {
          const el = targetQueryId
            ? document.getElementById(`call-query-${targetQueryId}`)
            : null;
          el?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 250);
        onQueryJumpHandled?.();
      }
    };

    jump();
    return () => {
      cancelled = true;
    };
  }, [queryJumpTarget?.nonce, queryJumpTarget?.callUuid, queryJumpTarget?.queryId]);

  // Filters
  const [showFilters, setShowFilters] = useState(Boolean(presetAgentFilter?.agentId));
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [directionFilter, setDirectionFilter] = useState<string>("");
  const [agentFilter, setAgentFilter] = useState<string>(presetAgentFilter?.agentId || "");
  const [escalatedOnly, setEscalatedOnly] = useState(false);
  const [divertedOnly, setDivertedOnly] = useState(false);
  const lastAppliedPresetNonceRef = useRef<number | null>(presetAgentFilter?.nonce ?? null);

  // Agents list for the filter dropdown
  const [agents, setAgents] = useState<IUser[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);

  useEffect(() => {
    const fetchAgents = async () => {
      setAgentsLoading(true);
      try {
        const userService = new UserService();
        const result = await userService.getTeamMembers().catch(() => userService.getCallAgents());
        setAgents(result || []);
      } catch (err) {
        console.error("Failed to fetch call agents for filter:", err);
      } finally {
        setAgentsLoading(false);
      }
    };
    fetchAgents();
  }, []);

  const fetchCallLog = async (opts?: { pageIndex?: number; clear?: boolean; overrideAgentId?: string }) => {
    setLoading(true);
    setError(null);
    try {
      const activePage = opts?.pageIndex !== undefined ? opts.pageIndex : page;
      const offset = activePage * limit;
      const isClear = Boolean(opts?.clear);
      const effectiveAgentId =
        opts?.overrideAgentId !== undefined
          ? opts.overrideAgentId
          : isClear
            ? undefined
            : agentFilter || undefined;
      const data = await plivoApi.getCallHistory({
        limit,
        offset,
        startDate: isClear ? undefined : startDate || undefined,
        endDate: isClear ? undefined : endDate || undefined,
        status: isClear ? undefined : statusFilter || undefined,
        direction: isClear ? undefined : directionFilter || undefined,
        agentId: effectiveAgentId,
        escalatedOnly: isClear ? undefined : escalatedOnly || undefined,
        divertedOnly: isClear ? undefined : divertedOnly || undefined,
      });
      setCalls(data);
    } catch (err: any) {
      setError(err.message || "Failed to fetch call log");
      console.error("Error fetching call log:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCallLog();
  }, [page, limit]);

  useEffect(() => {
    if (!presetAgentFilter?.agentId) return;
    if (lastAppliedPresetNonceRef.current === presetAgentFilter.nonce) {
      onPresetApplied?.();
      return;
    }
    lastAppliedPresetNonceRef.current = presetAgentFilter.nonce;
    setStartDate("");
    setEndDate("");
    setStatusFilter("");
    setDirectionFilter("");
    setEscalatedOnly(false);
    setDivertedOnly(false);
    setAgentFilter(presetAgentFilter.agentId);
    setShowFilters(true);
    onPresetApplied?.();
    if (page !== 0) {
      setPage(0);
    } else {
      fetchCallLog({ pageIndex: 0, clear: true, overrideAgentId: presetAgentFilter.agentId });
    }
  }, [presetAgentFilter?.nonce]);

  const handleRefresh = () => {
    if (page !== 0) {
      setPage(0);
    } else {
      fetchCallLog({ pageIndex: 0 });
    }
  };

  const handleApplyFilters = () => {
    if (page !== 0) {
      setPage(0);
    } else {
      fetchCallLog({ pageIndex: 0 });
    }
  };

  const handleClearFilters = () => {
    setStartDate("");
    setEndDate("");
    setStatusFilter("");
    setDirectionFilter("");
    setAgentFilter("");
    setEscalatedOnly(false);
    setDivertedOnly(false);
    if (page !== 0) {
      setPage(0);
    } else {
      fetchCallLog({ pageIndex: 0, clear: true });
    }
  };

  const getStatusColor = (status: string) => {
    if (!status) {
      return "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200";
    }
    switch (status.toLowerCase()) {
      case "completed":
      case "answered":
        return "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200";
      case "failed":
      case "no answer":
      case "no-answer":
      case "canceled":
      case "cancelled":
      case "rejected":
      case "busy":
        return "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200";
      case "in-progress":
      case "ringing":
        return "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200";
      case "queued":
        return "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200";
      default:
        return "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200";
    }
  };

  const getDirectionColor = (direction: string) => {
    if (!direction) {
      return "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200";
    }
    switch (direction.toLowerCase()) {
      case "inbound":
        return "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200";
      case "outbound":
        return "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200";
      default:
        return "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200";
    }
  };

  const formatDuration = (seconds: number) => {
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return `${minutes}m ${remainingSeconds}s`;
  };

  const formatPhoneNumber = (phoneNumber: string) => {
    if (!phoneNumber) return "N/A";
    const s = String(phoneNumber).toLowerCase();
    if (
      s.startsWith("sip:") ||
      s.includes("@phone.plivo.com") ||
      s.includes("endpoint") ||
      /[a-zA-Z]/.test(s)
    ) {
      return "Call Agent (Softphone)";
    }
    return phoneNumber;
  };

  const getAgentDisplay = (
    call: CallHistoryItem
  ): { name: string; email: string | null; extraParticipants: Array<{ userId: string; name: string; label: string }> } => {
    // Backend resolves these directly onto each call record now
    // (agentUsername is already "First Last", agentEmail is the login email).
    let name = call.agentUsername || call.callDetails?.agent?.username || "";
    let email = call.agentEmail || call.callDetails?.agent?.email || null;

    const userid = call.agentUserId || call.callDetails?.agent?.userid;
    const primaryIdStr = typeof userid === "string" ? userid : undefined;
    if (!name && primaryIdStr) {
      const match = agents.find((a) => (a as any)._id === primaryIdStr);
      if (match) {
        name = `${match.firstName} ${match.lastName || ""}`.trim();
        email = match.email || null;
      }
    }

    const extraParticipants: Array<{ userId: string; name: string; label: string }> = [];
    const seenIds = new Set<string>(primaryIdStr ? [primaryIdStr] : []);
    const participants = call.callDetails?.participants || [];
    const joinLabels: Record<string, string> = {
      barge_in: "Barge-In",
      agent_added: "3-Way",
      warm_transfer: "Handover",
      diverted: "Diverted",
    };

    for (const p of participants) {
      if (!p?.userId || seenIds.has(p.userId)) continue;
      seenIds.add(p.userId);
      const pName =
        p.name ||
        (() => {
          const m = agents.find((a) => (a as any)._id === p.userId);
          return m ? `${m.firstName} ${m.lastName || ""}`.trim() : p.userId;
        })();
      extraParticipants.push({
        userId: p.userId,
        name: pName,
        label: joinLabels[p.joinType] || "Joined",
      });
    }

    return { name: name || "N/A", email, extraParticipants };
  };

  return (
    <Card className="w-full">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <CardTitle className="flex items-center gap-2">
              <Phone className="h-5 w-5" />
              {title || "Call Log"}
            </CardTitle>
            {headerControls}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowFilters(!showFilters)}
              className="gap-2"
            >
              <Filter className="h-4 w-4" />
              Filters
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRefresh}
              disabled={loading}
              className="gap-2"
            >
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Filters */}
        {showFilters && (
          <div className="p-4 bg-muted/50 rounded-lg space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Start Date</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border bg-background"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">End Date</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border bg-background"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Status</label>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border bg-background"
                >
                  <option value="">All Statuses</option>
                  <option value="completed">Completed</option>
                  <option value="failed">Failed</option>
                  <option value="no-answer">No Answer</option>
                  <option value="canceled">Canceled</option>
                  <option value="rejected">Rejected</option>
                  <option value="busy">Busy</option>
                  <option value="in-progress">In Progress</option>
                  <option value="ringing">Ringing</option>
                  <option value="queued">Queued</option>
                </select>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Direction</label>
                <select
                  value={directionFilter}
                  onChange={(e) => setDirectionFilter(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border bg-background"
                >
                  <option value="">All Directions</option>
                  <option value="inbound">Inbound</option>
                  <option value="outbound">Outbound</option>
                </select>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Agent</label>
                <select
                  value={agentFilter}
                  onChange={(e) => setAgentFilter(e.target.value)}
                  disabled={agentsLoading}
                  className="w-full px-3 py-2 rounded-md border bg-background"
                >
                  <option value="">All Agents</option>
                  {agents.map((agent) => (
                    <option key={(agent as any)._id} value={(agent as any)._id}>
                      {agent.firstName} {agent.lastName || ""}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={escalatedOnly}
                  onChange={(e) => setEscalatedOnly(e.target.checked)}
                  className="rounded border-zinc-300"
                />
                <span>Escalated / Supervisor Joined Only</span>
              </label>
              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={divertedOnly}
                  onChange={(e) => setDivertedOnly(e.target.checked)}
                  className="rounded border-zinc-300"
                />
                <span>Diverted Only</span>
              </label>
            </div>
            <div className="flex gap-2">
              <Button onClick={handleApplyFilters} size="sm">
                Apply Filters
              </Button>
              <Button onClick={handleClearFilters} variant="outline" size="sm">
                Clear Filters
              </Button>
            </div>
          </div>
        )}

        {/* Error State */}
        {error && (
          <div className="p-4 bg-destructive/10 text-destructive rounded-lg">
            {error}
          </div>
        )}

        {/* Loading State */}
        {loading && calls.length === 0 ? (
          <div className="flex items-center justify-center py-8">
            <RefreshCw className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <>
            {/* Call Log Table */}
            <div className="rounded-md border">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      <th className="px-4 py-3 text-left text-sm font-medium">
                        Direction
                      </th>
                      <th className="px-4 py-3 text-left text-sm font-medium">
                        From
                      </th>
                      <th className="px-4 py-3 text-left text-sm font-medium">
                        To
                      </th>
                      <th className="px-4 py-3 text-left text-sm font-medium">
                        Agent
                      </th>
                      <th className="px-4 py-3 text-left text-sm font-medium">
                        Status
                      </th>
                      <th className="px-4 py-3 text-left text-sm font-medium">
                        Duration
                      </th>
                      <th className="px-4 py-3 text-left text-sm font-medium">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {calls.length === 0 ? (
                      <tr>
                        <td
                          colSpan={7}
                          className="px-4 py-8 text-center text-muted-foreground"
                        >
                          No calls found
                        </td>
                      </tr>
                    ) : (
                      calls.map((call) => {
                        const agentInfo = getAgentDisplay(call);
                        return (
                        <Fragment key={call.uuid}>
                          <tr
                            className="border-b hover:bg-muted/50"
                          >
                            <td className="px-4 py-3">
                              <Badge
                                className={getDirectionColor(call.direction)}
                              >
                                {call.direction}
                              </Badge>
                            </td>
                            <td className="px-4 py-3 text-sm">
                              {formatPhoneNumber(call.from)}
                            </td>
                            <td className="px-4 py-3 text-sm">
                              {formatPhoneNumber(call.to)}
                            </td>
                            <td className="px-4 py-3 text-sm">
                              <div className="flex items-start gap-1.5 max-w-[240px]">
                                <UserRound className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
                                <div className="flex flex-col min-w-0">
                                  <span className="font-medium truncate">{agentInfo.name}</span>
                                  {agentInfo.email && (
                                    <span className="text-xs text-muted-foreground truncate">{agentInfo.email}</span>
                                  )}
                                  {agentInfo.extraParticipants.map((ep) => (
                                    <span
                                      key={ep.userId}
                                      className="text-[11px] text-indigo-600 dark:text-indigo-400 truncate mt-0.5"
                                    >
                                      + {ep.name} ({ep.label})
                                    </span>
                                  ))}
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-col gap-1">
                                <div className="flex items-center gap-1 flex-wrap">
                                  <Badge className={getStatusColor(call.status)}>
                                    {call.status}
                                  </Badge>
                                  {call.callDetails?.wasEscalated && (
                                    <Badge className="text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                      Escalated
                                    </Badge>
                                  )}
                                  {call.callDetails?.wasDiverted && (
                                    <Badge className="text-[10px] bg-sky-500/15 text-sky-700 dark:text-sky-300">
                                      Diverted
                                    </Badge>
                                  )}
                                </div>
                                {call.startTime && (
                                  <span className="text-xs text-muted-foreground">
                                    {format(
                                      new Date(call.startTime),
                                      "MMM dd, HH:mm",
                                    )}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-sm">
                              {formatDuration(call.duration)}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap gap-2">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    setSelectedCallForDetails(
                                      selectedCallForDetails === call.uuid
                                        ? null
                                        : call.uuid,
                                    )
                                  }
                                  className="gap-2"
                                >
                                  <Eye className="h-4 w-4" />
                                  {selectedCallForDetails === call.uuid
                                    ? "Hide"
                                    : "View"}
                                </Button>
                                {(isSupervisor || (call.callDetails?.supervisorComments?.length || 0) > 0) && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      setSelectedCallForDetails(call.uuid);
                                      setTimeout(() => {
                                        const el = document.getElementById(
                                          `supervisor-comments-${call.uuid}`
                                        );
                                        el?.scrollIntoView({
                                          behavior: "smooth",
                                          block: "center",
                                        });
                                      }, 120);
                                    }}
                                    className="gap-1.5"
                                    title={isSupervisor ? "Add or view supervisor comments" : "View supervisor comments"}
                                  >
                                    <MessageSquare className="h-3.5 w-3.5 text-indigo-500" />
                                    <span>{isSupervisor ? "Comment" : "Comments"}</span>
                                    {(call.callDetails?.supervisorComments?.length || 0) > 0 && (
                                      <Badge className="ml-0.5 px-1.5 py-0 text-[10px] bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30">
                                        {call.callDetails?.supervisorComments?.length}
                                      </Badge>
                                    )}
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                          {selectedCallForDetails === call.uuid && (
                            <tr key={`details-${call.uuid}`}>
                              <td
                                colSpan={7}
                                className="px-6 py-5 bg-zinc-50/50 dark:bg-zinc-950/20 border-t border-b border-zinc-200/50 dark:border-zinc-800/50"
                              >
                                <div className="space-y-6 w-full animate-in fade-in slide-in-from-top-1 duration-200">
                                  {/* Call Audio Player Banner (Only shown if recording exists with a valid storagePath) */}
                                  {(call.callDetails?.recording?.storagePath || (call.callDetails?.recordings && call.callDetails.recordings.some((r: any) => r?.storagePath))) && (
                                    <AudioPlayer
                                      callUuid={call.uuid}
                                      duration={call.duration}
                                      recording={call.callDetails?.recording}
                                    />
                                  )}

                                  {/* Call Timeline (Participants, Escalations, Diversions) */}
                                  <CallTimelineBox call={call} />

                                  {/* Top Row: Farmer Details (40%) & Call Transcripts (60%) Side-by-Side */}
                                  <div className="grid grid-cols-1 lg:grid-cols-10 gap-4 items-stretch w-full">
                                    <div className="lg:col-span-4 w-full flex flex-col h-[280px]">
                                      <FarmerDetails
                                        phoneNo={getFarmerPhoneNumber(call)}
                                        defaultOpen={false}
                                        extractedProfile={call.farmerProfile}
                                        className="border border-zinc-200/60 dark:border-zinc-800/60 shadow-sm bg-white dark:bg-zinc-900 rounded-xl w-full h-full"
                                      />
                                    </div>
                                    {/* Call Transcripts / Conversation Box (60%) - Matches Default Farmer Details Height */}
                                    <div className="lg:col-span-6 w-full flex flex-col h-[280px]">
                                      <Card className="border border-zinc-200/60 dark:border-zinc-800/60 shadow-sm bg-white dark:bg-zinc-900 rounded-xl flex flex-col h-full w-full overflow-hidden !gap-0 !p-0 !py-0">
                                        <CardHeader className="border-b border-zinc-100 dark:border-zinc-800 !py-1.5 !px-3.5 !pb-1.5 flex-shrink-0 !gap-0">
                                          <CardTitle className="text-xs font-bold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-2">
                                            <span className="w-2 h-2 rounded-full bg-indigo-500"></span>
                                            Call Conversation
                                          </CardTitle>
                                        </CardHeader>
                                        <CardContent className="!p-2.5 !px-3 flex-1 flex flex-col min-h-0 overflow-hidden">
                                          {call.callDetails ? (
                                            <div className="space-y-2.5 flex-1 min-h-0 overflow-y-auto pr-1 flex flex-col w-full custom-scrollbar">
                                              {/* 1. Turn-by-Turn Chat Bubble Stream (New Calls) */}
                                              {call.callDetails.conversations && call.callDetails.conversations.length > 0 ? (
                                                call.callDetails.conversations.map((msg, index) => {
                                                  const isCaller =
                                                    msg.speaker === "caller" ||
                                                    (msg.track === "inbound" && msg.speaker !== "supervisor");
                                                  const isSupervisorMsg = msg.speaker === "supervisor";
                                                  const speakerLabel = isCaller
                                                    ? "Farmer"
                                                    : isSupervisorMsg
                                                      ? "Supervisor"
                                                      : "Expert";
                                                  const timeString = msg.timestamp
                                                    ? new Date(msg.timestamp).toLocaleTimeString([], {
                                                        hour: "2-digit",
                                                        minute: "2-digit",
                                                        second: "2-digit",
                                                      })
                                                    : "";

                                                  return (
                                                    <div
                                                      key={index}
                                                      className={`flex flex-col ${isCaller ? "items-start" : "items-end"} space-y-0.5 w-full animate-in fade-in duration-200`}
                                                    >
                                                      <div
                                                        className={`flex items-center gap-1.5 px-1 text-[9px] font-bold tracking-wider uppercase ${
                                                          isSupervisorMsg
                                                            ? "text-indigo-600 dark:text-indigo-400"
                                                            : "text-zinc-400 dark:text-zinc-500"
                                                        } ${!isCaller ? "flex-row-reverse" : ""}`}
                                                      >
                                                        <span>{speakerLabel}</span>
                                                        {timeString && (
                                                          <>
                                                            <span>•</span>
                                                            <span>{timeString}</span>
                                                          </>
                                                        )}
                                                      </div>
                                                      <div
                                                        className={`max-w-[88%] px-3 py-2 rounded-xl shadow-xs border leading-relaxed ${
                                                          isCaller
                                                            ? "chat-bubble-farmer rounded-tl-none"
                                                            : isSupervisorMsg
                                                              ? "bg-indigo-50 dark:bg-indigo-950/45 border-indigo-300/80 dark:border-indigo-700/70 text-indigo-950 dark:text-indigo-100 rounded-tr-none"
                                                              : "chat-bubble-agent rounded-tr-none"
                                                        }`}
                                                      >
                                                        <p className="text-xs leading-relaxed whitespace-pre-wrap font-medium">
                                                          {msg.translatedText || msg.text || msg.originalText || "N/A"}
                                                        </p>
                                                        {msg.originalText && msg.originalText !== msg.translatedText && (
                                                          <div
                                                            className={`mt-1 pt-1 border-t text-[11px] ${
                                                              isCaller
                                                                ? "border-farmer-border/30 text-farmer-text/80"
                                                                : isSupervisorMsg
                                                                  ? "border-indigo-300/50 dark:border-indigo-700/50 text-indigo-800/85 dark:text-indigo-200/85"
                                                                  : "border-agent-border/30 text-agent-text/80"
                                                            }`}
                                                          >
                                                            <div className="flex items-center gap-1 mb-0.5 text-[8.5px] uppercase tracking-wider font-bold opacity-75">
                                                              <Globe className="h-2.5 w-2.5" />
                                                              <span>Original ({msg.detectedLanguage || "unknown"})</span>
                                                            </div>
                                                            <p className="italic leading-relaxed text-[11px]">{msg.originalText}</p>
                                                          </div>
                                                        )}
                                                      </div>
                                                    </div>
                                                  );
                                                })
                                              ) : (
                                                /* 2. Legacy Fallback (Calls without messages array) */
                                                <>
                                                  {/* Farmer bubble (Inbound) */}
                                                  {call.callDetails.caller &&
                                                    (call.callDetails.caller.transcript ||
                                                      call.callDetails.caller.translation) && (
                                                      <div className="flex flex-col items-start space-y-0.5 animate-in fade-in duration-200">
                                                        <div className="flex items-center gap-1 px-1 text-[9px] text-zinc-400 dark:text-zinc-500 font-bold tracking-wider uppercase">
                                                          <span>Farmer</span>
                                                        </div>
                                                        <div className="max-w-[90%] px-3 py-2 rounded-xl shadow-sm border bg-zinc-50 dark:bg-zinc-800/30 border-zinc-200/80 dark:border-zinc-800 text-zinc-900 dark:text-zinc-100 rounded-tl-none">
                                                          <p className="text-xs leading-relaxed whitespace-pre-wrap font-medium">
                                                            {call.callDetails.caller.translation || "N/A"}
                                                          </p>
                                                          {call.callDetails.caller.transcript &&
                                                            call.callDetails.caller.transcript !==
                                                            call.callDetails.caller.translation && (
                                                              <div className="mt-1 pt-1 border-t border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-500 dark:text-zinc-400">
                                                                <div className="flex items-center gap-1 mb-0.5 text-[8.5px] uppercase tracking-wider font-bold text-zinc-400">
                                                                  <Globe className="h-2.5 w-2.5" />
                                                                  <span>
                                                                    Original (
                                                                    {call.callDetails.caller.detectedLanguage || "unknown"}
                                                                    )
                                                                  </span>
                                                                </div>
                                                                <p className="italic leading-relaxed text-[11px]">
                                                                  {call.callDetails.caller.transcript}
                                                                </p>
                                                              </div>
                                                            )}
                                                        </div>
                                                      </div>
                                                    )}

                                                  {/* Expert bubble (Outbound) */}
                                                  {call.callDetails.agent &&
                                                    (call.callDetails.agent.transcript ||
                                                      call.callDetails.agent.translation) && (
                                                      <div className="flex flex-col items-end space-y-0.5 animate-in fade-in duration-200">
                                                        <div className="flex items-center gap-1 px-1 text-[9px] text-zinc-400 dark:text-zinc-500 font-bold tracking-wider uppercase">
                                                          <span>Expert</span>
                                                        </div>
                                                        <div className="max-w-[90%] px-3 py-2 rounded-xl shadow-sm border bg-gradient-to-tr from-indigo-600 via-indigo-500 to-blue-500 border-indigo-500 text-white rounded-tr-none shadow-indigo-500/10">
                                                          <p className="text-xs leading-relaxed whitespace-pre-wrap font-medium">
                                                            {call.callDetails.agent.translation || "N/A"}
                                                          </p>
                                                          {call.callDetails.agent.transcript &&
                                                            call.callDetails.agent.transcript !==
                                                            call.callDetails.agent.translation && (
                                                              <div className="mt-1 pt-1 border-t border-white/20 text-[11px] text-white/80">
                                                                <div className="flex items-center gap-1 mb-0.5 text-[8.5px] uppercase tracking-wider font-bold text-white/75">
                                                                  <Globe className="h-2.5 w-2.5" />
                                                                  <span>
                                                                    Original (
                                                                    {call.callDetails.agent.detectedLanguage || "unknown"}
                                                                    )
                                                                  </span>
                                                                </div>
                                                                <p className="italic leading-relaxed text-[11px]">
                                                                  {call.callDetails.agent.transcript}
                                                                </p>
                                                              </div>
                                                            )}
                                                        </div>
                                                      </div>
                                                    )}

                                                  {!(
                                                    call.callDetails.caller?.transcript ||
                                                    call.callDetails.caller?.translation ||
                                                    call.callDetails.agent?.transcript ||
                                                    call.callDetails.agent?.translation
                                                  ) && (
                                                      <div className="text-xs text-muted-foreground text-center py-6">
                                                        No transcript data available for this call
                                                      </div>
                                                    )}
                                                </>
                                              )}
                                            </div>
                                          ) : (
                                            <div className="text-xs text-muted-foreground text-center py-8">
                                              No transcript data available for this call
                                            </div>
                                          )}
                                        </CardContent>
                                      </Card>
                                    </div>
                                  </div>

                                  {/* QnA Pairs (Full Width) */}
                                  {((call.callDetails?.queries && call.callDetails.queries.length > 0) || call.callDetails?.QA_pairs) && (
                                    <div className="space-y-3">
                                      <h3 className="text-xs font-bold tracking-wider uppercase flex items-center gap-2 text-zinc-500 dark:text-zinc-400">
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                                        Question & Answer Pairs
                                      </h3>

                                      <div className="bg-white dark:bg-zinc-900 rounded-xl p-5 border border-zinc-200/60 dark:border-zinc-800/60 shadow-sm">
                                        <Accordion
                                          type="single"
                                          collapsible
                                          className="w-full"
                                        >
                                          {call.callDetails?.queries && call.callDetails.queries.length > 0
                                            ? call.callDetails.queries.map((qItem, index) => {
                                              const qMeta = getQueryMetadata(qItem, call.callDetails, call.farmerProfile);
                                              return (
                                                <AccordionItem
                                                  key={typeof qItem._id === "string" ? qItem._id : `query-${index}`}
                                                  value={`query-${index}`}
                                                  id={qItem._id ? `call-query-${qItem._id}` : undefined}
                                                  className="border-b border-zinc-100 dark:border-zinc-800/80 last:border-b-0"
                                                >
                                                  <AccordionTrigger className="text-left hover:no-underline py-3.5 w-full flex items-center justify-between group gap-2">
                                                    <div className="flex items-start gap-3 flex-1 min-w-0 pr-4">
                                                      <span className="flex-shrink-0 w-6 h-6 rounded-full bg-farmer-tint text-farmer-text border border-farmer-border/40 flex items-center justify-center text-xs font-bold mt-0.5">
                                                        {index + 1}
                                                      </span>
                                                      <div className="flex-1 min-w-0 space-y-1.5">
                                                        <div className="font-semibold text-[13.5px] text-foreground leading-normal">
                                                          {renderMarkdown(qItem.question)}
                                                        </div>
                                                        {qItem.type === "AI-drafted" && (
                                                          <div className="flex items-center gap-1.5 flex-wrap">
                                                            {qItem.reviewStatus === "approved" ? (
                                                              <Badge className="h-5 px-2 text-[10px] font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-700 flex items-center gap-1">
                                                                <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                                                                <span>Approved by Moderator</span>
                                                              </Badge>
                                                            ) : qItem.reviewStatus === "rejected" ? (
                                                              <Badge className="h-5 px-2 text-[10px] font-semibold bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-300 dark:border-rose-700 flex items-center gap-1">
                                                                <AlertCircle className="h-3 w-3 text-rose-600" />
                                                                <span>Rejected by Moderator</span>
                                                              </Badge>
                                                            ) : qItem.reviewStatus === "pending_review" ? (
                                                              <Badge className="h-5 px-2 text-[10px] font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-300 dark:border-amber-700 flex items-center gap-1">
                                                                <Clock className="h-3 w-3 animate-pulse text-amber-600" />
                                                                <span>Under Review (2h SLA)</span>
                                                              </Badge>
                                                            ) : qItem.reviewStatus === "submission_failed" ? (
                                                              <Badge className="h-5 px-2 text-[10px] font-semibold bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-300 dark:border-rose-700 flex items-center gap-1">
                                                                <span>Submission Failed</span>
                                                              </Badge>
                                                            ) : null}
                                                          </div>
                                                        )}
                                                        {/* All Metadata Badges visible directly under question */}
                                                        <div className="flex flex-wrap items-center gap-2 pt-1">
                                                          {qMeta.specialist && (
                                                            <Badge
                                                              variant="outline"
                                                              className="text-xs px-2.5 py-0.5 border-farmer-border/50 text-farmer-text font-bold bg-farmer-tint"
                                                            >
                                                              {qMeta.specialist}
                                                            </Badge>
                                                          )}
                                                          {qMeta.crop && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-farmer-border/40 text-farmer-text bg-farmer-tint font-medium">
                                                              Crop: {qMeta.crop}
                                                            </Badge>
                                                          )}
                                                          {qMeta.season && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-secondary-accent/40 text-secondary-accent bg-secondary-accent/15 font-medium">
                                                              Season: {qMeta.season}
                                                            </Badge>
                                                          )}
                                                          {(qMeta.state || qMeta.district) && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-agent-border/40 text-agent-text bg-agent-tint font-medium">
                                                              Location: {[qMeta.state, qMeta.district].filter(Boolean).join(', ')}
                                                            </Badge>
                                                          )}
                                                          {qMeta.block && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-teal-200/50 text-teal-600 dark:text-teal-400 bg-teal-50/20 font-medium">
                                                              Block: {qMeta.block}
                                                            </Badge>
                                                          )}
                                                          {qMeta.domain && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-pipeline-border/40 text-pipeline-text bg-pipeline-tint font-medium">
                                                              Domain: {formatDomainField(qMeta.domain)}
                                                            </Badge>
                                                          )}
                                                          {qMeta.weather && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-sky-200/50 text-sky-600 dark:text-sky-400 bg-sky-50/20 font-medium">
                                                              Weather: {qMeta.weather.temperature ? `${qMeta.weather.temperature}°C` : ''} {qMeta.weather.condition || qMeta.weather.description || ''}
                                                            </Badge>
                                                          )}
                                                          {qMeta.reference && (
                                                            <span className="text-zinc-500 dark:text-zinc-400 text-xs font-semibold">
                                                              • {qMeta.reference}
                                                            </span>
                                                          )}
                                                        </div>
                                                      </div>
                                                    </div>
                                                    <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform duration-300 group-data-[state=open]:rotate-180 shrink-0 group-hover:text-foreground" />
                                                  </AccordionTrigger>
                                                  <AccordionContent className="pt-1 pb-4">
                                                    <div className="pl-9 space-y-2.5">
                                                      <div className="chat-bubble-farmer rounded-xl p-4 shadow-inner">
                                                        <div className="space-y-1 font-medium">
                                                          {renderMarkdown(qItem.reviewedAnswer || qItem.answer)}
                                                        </div>
                                                      </div>
                                                      {(qItem.sourceName || qItem.sourceLink) && (
                                                        <div className="flex items-center gap-2 text-[10px] text-zinc-400 dark:text-zinc-500 font-semibold uppercase tracking-wider pl-1 mt-1">
                                                          <span>Source:</span>
                                                          {qItem.sourceLink ? (
                                                            <a
                                                              href={qItem.sourceLink}
                                                              target="_blank"
                                                              rel="noreferrer"
                                                              className="text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                                                            >
                                                              {qItem.sourceName || "Reference Link"}
                                                              <ExternalLink className="h-2.5 w-2.5" />
                                                            </a>
                                                          ) : (
                                                            <span>{qItem.sourceName}</span>
                                                          )}
                                                        </div>
                                                      )}
                                                    </div>
                                                  </AccordionContent>
                                                </AccordionItem>
                                              );
                                            })
                                            : call.callDetails?.QA_pairs?.QnA.map((qa, index) => {
                                              const qMeta = getQueryMetadata(qa, call.callDetails, call.farmerProfile);
                                              return (
                                                <AccordionItem
                                                  key={qa.id || `qa-${index}`}
                                                  value={`qa-${index}`}
                                                  className="border-b border-zinc-100 dark:border-zinc-800/80 last:border-b-0"
                                                >
                                                  <AccordionTrigger className="text-left hover:no-underline py-3.5 w-full flex items-center justify-between group gap-2">
                                                    <div className="flex items-start gap-3 flex-1 min-w-0 pr-4">
                                                      <span className="flex-shrink-0 w-6 h-6 rounded-full bg-farmer-tint text-farmer-text border border-farmer-border/40 flex items-center justify-center text-xs font-bold mt-0.5">
                                                        {index + 1}
                                                      </span>
                                                      <div className="flex-1 min-w-0 space-y-1.5">
                                                        <div className="font-semibold text-[13.5px] text-foreground leading-normal">
                                                          {renderMarkdown(qa.question)}
                                                        </div>
                                                        {/* All Metadata Badges visible directly under question */}
                                                        <div className="flex flex-wrap items-center gap-2 pt-1">
                                                          {qMeta.specialist && (
                                                            <Badge
                                                              variant="outline"
                                                              className="text-xs px-2.5 py-0.5 border-farmer-border/50 text-farmer-text font-bold bg-farmer-tint"
                                                            >
                                                              {qMeta.specialist}
                                                            </Badge>
                                                          )}
                                                          {qMeta.crop && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-farmer-border/40 text-farmer-text bg-farmer-tint font-medium">
                                                              Crop: {qMeta.crop}
                                                            </Badge>
                                                          )}
                                                          {qMeta.season && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-secondary-accent/40 text-secondary-accent bg-secondary-accent/15 font-medium">
                                                              Season: {qMeta.season}
                                                            </Badge>
                                                          )}
                                                          {(qMeta.state || qMeta.district) && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-agent-border/40 text-agent-text bg-agent-tint font-medium">
                                                              Location: {[qMeta.state, qMeta.district].filter(Boolean).join(', ')}
                                                            </Badge>
                                                          )}
                                                          {qMeta.block && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-teal-200/50 text-teal-600 dark:text-teal-400 bg-teal-50/20 font-medium">
                                                              Block: {qMeta.block}
                                                            </Badge>
                                                          )}
                                                          {qMeta.village && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-teal-200/50 text-teal-600 dark:text-teal-400 bg-teal-50/20 font-medium">
                                                              Village: {qMeta.village}
                                                            </Badge>
                                                          )}
                                                          {qMeta.domain && (

                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-pipeline-border/40 text-pipeline-text bg-pipeline-tint font-medium">
                                                              Category: {formatDomainField(qMeta.domain)}
                                                            </Badge>
                                                          )}
                                                          {qMeta.weather && (
                                                            <Badge variant="outline" className="text-xs px-2.5 py-0.5 border-sky-200/50 text-sky-600 dark:text-sky-400 bg-sky-50/20 font-medium">
                                                              Weather: {qMeta.weather.temperature ? `${qMeta.weather.temperature}°C` : ''} {qMeta.weather.condition || qMeta.weather.description || ''}
                                                            </Badge>
                                                          )}
                                                          {qMeta.reference && (
                                                            <span className="text-zinc-500 dark:text-zinc-400 text-xs font-semibold">
                                                              • {qMeta.reference}
                                                            </span>
                                                          )}
                                                        </div>
                                                      </div>
                                                    </div>
                                                    <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform duration-300 group-data-[state=open]:rotate-180 shrink-0 group-hover:text-foreground" />
                                                  </AccordionTrigger>
                                                  <AccordionContent className="pt-1 pb-4">
                                                    <div className="pl-9 space-y-2.5">
                                                      <div className="chat-bubble-farmer rounded-xl p-4 shadow-inner">
                                                        <div className="space-y-1 font-medium">
                                                          {renderMarkdown(qa.answer)}
                                                        </div>
                                                      </div>
                                                    </div>
                                                  </AccordionContent>
                                                </AccordionItem>
                                              );
                                            })}
                                        </Accordion>
                                      </div>
                                    </div>
                                  )}

                                  {/* Supervisor Comments Section */}
                                  <SupervisorCommentsSection
                                    callUuid={call.uuid}
                                    comments={call.callDetails?.supervisorComments || []}
                                    canComment={isSupervisor}
                                    onCommentsUpdated={(updatedComments) => {
                                      setCalls((prev) =>
                                        prev.map((c) =>
                                          c.uuid === call.uuid
                                            ? {
                                                ...c,
                                                callDetails: {
                                                  ...c.callDetails,
                                                  supervisorComments: updatedComments,
                                                },
                                              }
                                            : c
                                        )
                                      );
                                    }}
                                  />
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Pagination */}
            {(calls.length > 0 || page > 0) && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="flex items-center gap-4 text-sm text-muted-foreground">
                  <span>
                    Showing {calls.length > 0 ? page * limit + 1 : 0} to {page * limit + calls.length} calls
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs">Per page:</span>
                    <select
                      value={limit}
                      onChange={(e) => {
                        setLimit(Number(e.target.value));
                        setPage(0);
                      }}
                      className="text-xs border rounded px-1.5 py-0.5 bg-background text-foreground"
                    >
                      <option value={20}>20</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    disabled={page === 0 || loading}
                  >
                    <ChevronLeft className="h-4 w-4" />
                    Previous
                  </Button>
                  <div className="text-sm font-medium px-2.5 py-1 bg-muted/60 dark:bg-zinc-800 rounded-md border text-zinc-900 dark:text-zinc-100">
                    Page {page + 1}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage((p) => p + 1)}
                    disabled={calls.length < limit || loading}
                  >
                    Next
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default CallLog;