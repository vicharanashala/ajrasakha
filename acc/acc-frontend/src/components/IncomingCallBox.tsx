import { useEffect, useState, useRef } from "react";
import { Button } from "./atoms/button";
import { Switch } from "./atoms/switch";
import {
  Phone,
  PhoneOff,
  Pause,
  Play,
  VolumeX,
  Volume2,
  Mic,
  MicOff,
  Send,
  Languages,
  RefreshCw,
  FileText,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  Loader2,
  Clock,
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  PhoneCall,
  UserPlus,
  PhoneForwarded,
  LogOut,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { usePlivo } from "@/context/PlivoContext";
import type { CallTranscript } from "@/context/PlivoContext";
import { plivoApi } from "@/hooks/api/plivo/api";
import { UserService } from "@/hooks/services/userService";
import { useGetCurrentUser } from "@/hooks/api/user/useGetCurrentUser";
import { toast } from "sonner";
import { translateService } from "@/hooks/services/translateService";
import { transcribeAudioWithSarvamDetailed } from "@/hooks/services/sarvamSttService";
import {
  SARVAM_LANGUAGES,
  getLanguageName,
  detectLanguageFromText,
} from "@/utils/languageUtils";

export type { CallTranscript };

export interface IncomingCallBoxProps {
  onTranscriptChange?: (translatedTranscript: string) => void;
  onOriginalTranscriptChange?: (originalTranscript: string) => void;
  onTranscriptsListChange?: (transcripts: CallTranscript[]) => void;
  onCallStateChange?: (isActive: boolean) => void;
  onCallUuidChange?: (callUuid: string | null) => void;
  onPhoneNumberChange?: (phoneNumber: string | null) => void;
  extractedFarmerProfile?: any;
}

export const IncomingCallBox = ({
  onTranscriptChange,
  onOriginalTranscriptChange,
  onTranscriptsListChange,
  onCallStateChange,
  onCallUuidChange,
  onPhoneNumberChange,
  extractedFarmerProfile,
}: IncomingCallBoxProps) => {
  const {
    callStatus,
    activeCall,
    activePhoneNumber,
    activeCallUuid,
    callTimerSeconds,
    lastCompletedCallDuration,
    transcripts,
    isMuted,
    isRecording,
    selectedLanguage,
    setSelectedLanguage,
    setLanguageManuallyChanged,
    answerCall,
    hangupCall,
    rejectCall,
    toggleMute,
    toggleHold,
    toggleRecording,
    callParticipants,
    pendingCallAction,
    leaveCallOnly,
    refreshCallLiveStatus,
  } = usePlivo();
  const { data: currentUser } = useGetCurrentUser({ enabled: true });

  // Role-aware 3-way / Forward routing states
  const [showRoutingMenu, setShowRoutingMenu] = useState(false);
  const [onlineRoutingTargets, setOnlineRoutingTargets] = useState<
    Array<{ _id: string; firstName: string; lastName?: string; email: string; isBusy?: boolean }>
  >([]);
  const [isLoadingRoutingTargets, setIsLoadingRoutingTargets] = useState(false);
  const [isEscalating, setIsEscalating] = useState(false);

  const isSupervisorRole = currentUser?.role === "supervisor";
  const currentUserId = currentUser?._id ? String(currentUser._id) : null;
  const otherParticipants = callParticipants.filter(
    (p) => !currentUserId || p.userId !== currentUserId
  );
  const canHandoverLeave = otherParticipants.some((p) => p.status === "joined");
  const hasJoinedSupervisor =
    !isSupervisorRole &&
    otherParticipants.some((p) => p.role === "supervisor" && p.status === "joined");

  // Local component states
  const [messageText, setMessageText] = useState("");
  const [isSendingMessage, setIsSendingMessage] = useState(false);
  const [translatedText, setTranslatedText] = useState<string | null>(null);
  const [translating, setTranslating] = useState(false);
  const [sendTranslated, setSendTranslated] = useState(false);
  const [lastCallNumber, setLastCallNumber] = useState<string | null>(null);

  // Collapsible UI Section States
  const [isMessageExpanded, setIsMessageExpanded] = useState(false);

  // Voice-to-Text STT States
  const [isSttRecording, setIsSttRecording] = useState(false);
  const [isSttTranscribing, setIsSttTranscribing] = useState(false);
  const [detectedLanguage, setDetectedLanguage] = useState<string | null>(null);
  const sttMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const sttAudioChunksRef = useRef<Blob[]>([]);
  const sttSpeechRecognitionRef = useRef<any>(null);
  const sttStreamRef = useRef<MediaStream | null>(null);
  const hasLiveTextRef = useRef<boolean>(false);

  // Cleanup audio tracks on unmount
  useEffect(() => {
    return () => {
      if (sttStreamRef.current) {
        sttStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (sttSpeechRecognitionRef.current) {
        try {
          sttSpeechRecognitionRef.current.stop();
        } catch (e) {}
      }
    };
  }, []);

  // Floating control box state
  const [isFloatingBoxVisible, setIsFloatingBoxVisible] = useState(false);
  const telephonyPanelRef = useRef<HTMLDivElement | null>(null);

  // Sync callbacks ref to prevent stale closures
  const callbacksRef = useRef({
    onTranscriptChange,
    onOriginalTranscriptChange,
    onTranscriptsListChange,
    onCallStateChange,
    onCallUuidChange,
    onPhoneNumberChange,
  });

  useEffect(() => {
    callbacksRef.current = {
      onTranscriptChange,
      onOriginalTranscriptChange,
      onTranscriptsListChange,
      onCallStateChange,
      onCallUuidChange,
      onPhoneNumberChange,
    };
  });

  // Track last call number for SMS follow-ups
  useEffect(() => {
    if (activePhoneNumber) {
      setLastCallNumber(activePhoneNumber);
    }
  }, [activePhoneNumber]);

  // Sync active phone number to parent
  useEffect(() => {
    callbacksRef.current.onPhoneNumberChange?.(activePhoneNumber);
  }, [activePhoneNumber]);

  // Sync active call UUID to parent
  useEffect(() => {
    callbacksRef.current.onCallUuidChange?.(activeCallUuid);
    if (!activeCallUuid || hasJoinedSupervisor) {
      setShowRoutingMenu(false);
    }
  }, [activeCallUuid, hasJoinedSupervisor]);

  const handleOpenRoutingMenu = async () => {
    const next = !showRoutingMenu;
    setShowRoutingMenu(next);
    if (!next) return;
    setIsLoadingRoutingTargets(true);
    try {
      const userService = new UserService();
      const list = isSupervisorRole
        ? await userService.getOnlineAgents()
        : await userService.getOnlineSupervisors();
      const activeParticipantSet = new Set(
        (callParticipants || [])
          .filter((p) => p.status !== "left" && p.status !== "failed")
          .map((p) => p.userId)
      );
      setOnlineRoutingTargets(
        (list || []).filter(
          (u) =>
            u._id !== currentUserId &&
            !u.isBusy &&
            !activeParticipantSet.has(u._id)
        )
      );
    } catch {
      setOnlineRoutingTargets([]);
    } finally {
      setIsLoadingRoutingTargets(false);
    }
  };

  const handleRouteOrEscalate = async (mode: "three_way" | "forward", targetUserId?: string) => {
    if (!activeCallUuid || isEscalating) return;
    setIsEscalating(true);
    try {
      if (isSupervisorRole) {
        const res = await plivoApi.routeCallToAgent(activeCallUuid, { mode, agentUserId: targetUserId });
        setShowRoutingMenu(false);
        await refreshCallLiveStatus(activeCallUuid);
        if (mode === "three_way") {
          toast.success(`Ringing Agent ${res.targetName} to join 3-way call...`);
        } else {
          toast.success(`Forwarding call to Agent ${res.targetName}. You will be disconnected once they answer.`);
        }
      } else {
        const res = await plivoApi.addSupervisorToCall(activeCallUuid, { mode, supervisorUserId: targetUserId });
        setShowRoutingMenu(false);
        await refreshCallLiveStatus(activeCallUuid);
        if (mode === "three_way") {
          toast.success(`Ringing Supervisor ${res.supervisorName} to join 3-way call...`);
        } else {
          toast.success(`Forwarding call to Supervisor ${res.supervisorName}. You will be disconnected once they answer.`);
        }
      }
    } catch (err: any) {
      toast.error(err?.message || (isSupervisorRole ? "Failed to route call to agent" : "Failed to contact supervisor"));
    } finally {
      setIsEscalating(false);
    }
  };

  const handleHandoverLeave = async () => {
    if (!activeCallUuid || isEscalating) return;
    setIsEscalating(true);
    try {
      await leaveCallOnly(activeCallUuid);
      toast.success("Call handed over. You have left the call.");
    } catch (err: any) {
      toast.error(err?.message || "No other active participant has joined the call yet");
    } finally {
      setIsEscalating(false);
    }
  };

  // Sync call active state to parent
  useEffect(() => {
    const isActive = callStatus === "connected" || callStatus === "held" || callStatus === "calling";
    callbacksRef.current.onCallStateChange?.(isActive);
  }, [callStatus]);

  // Sync transcripts to parent
  useEffect(() => {
    callbacksRef.current.onTranscriptsListChange?.(transcripts);
    const formattedOriginal = transcripts
      .map((t) => {
        const speaker =
          t.speaker === "supervisor"
            ? "Supervisor"
            : t.track === "inbound" || t.speaker === "caller"
              ? "Caller"
              : "Agent";
        return `${speaker}: ${t.originalText}`;
      })
      .join("\n");
    const formattedTranslated = transcripts
      .map((t) => {
        const speaker =
          t.speaker === "supervisor"
            ? "Supervisor"
            : t.track === "inbound" || t.speaker === "caller"
              ? "Caller"
              : "Agent";
        return `${speaker}: ${t.translatedText}`;
      })
      .join("\n");

    callbacksRef.current.onOriginalTranscriptChange?.(formattedOriginal);
    callbacksRef.current.onTranscriptChange?.(formattedTranslated);
  }, [transcripts]);

  // Floating call controls observer on scroll away
  useEffect(() => {
    if (!telephonyPanelRef.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setIsFloatingBoxVisible(!entry.isIntersecting);
      },
      { threshold: 0.1 }
    );

    observer.observe(telephonyPanelRef.current);
    return () => observer.disconnect();
  }, []);

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  const displayTimerSeconds =
    lastCompletedCallDuration !== null && (callStatus === "ended" || callStatus === "idle")
      ? lastCompletedCallDuration
      : callTimerSeconds;



  // Voice-to-Text STT Handler
  const handleToggleSttRecording = async () => {
    // If currently recording, stop recording and process audio
    if (isSttRecording) {
      if (sttSpeechRecognitionRef.current) {
        try {
          sttSpeechRecognitionRef.current.stop();
        } catch (e) {}
      }
      if (sttMediaRecorderRef.current && sttMediaRecorderRef.current.state !== "inactive") {
        sttMediaRecorderRef.current.stop();
      }
      setIsSttRecording(false);
      return;
    }

    try {
      // 1. Acquire microphone stream directly
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      sttStreamRef.current = stream;
      sttAudioChunksRef.current = [];
      hasLiveTextRef.current = false;

      // Determine supported audio mime type
      const rawMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
      const mediaRecorder = new MediaRecorder(stream, rawMime ? { mimeType: rawMime } : undefined);
      sttMediaRecorderRef.current = mediaRecorder;

      const cleanMime = (mediaRecorder.mimeType || "audio/webm").split(";")[0].trim();

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          sttAudioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        // Free all microphone tracks immediately so the tab mic is released
        stream.getTracks().forEach((track) => track.stop());
        sttStreamRef.current = null;

        const audioBlob = new Blob(sttAudioChunksRef.current, { type: cleanMime || "audio/webm" });

        // If user spoke very little or nothing
        if (audioBlob.size < 500) {
          setIsSttRecording(false);
          return;
        }

        setIsSttTranscribing(true);
        const toastId = toast.loading("Transcribing speech & identifying language with Bodhan AI...");
        try {
          // Use Bodhan Indic-Transcribe STT with automatic language identification ("unknown")
          const res = await transcribeAudioWithSarvamDetailed(audioBlob, "unknown");
          const transcript = res.transcript?.trim();
          const detectedLang = res.languageCode || "unknown";

          if (transcript) {
            setMessageText((prev) => (prev ? `${prev.trim()} ${transcript}` : transcript));
            if (detectedLang !== "unknown") {
              setDetectedLanguage(detectedLang);
            }
            toast.dismiss(toastId);
            const langLabel = getLanguageName(detectedLang);
            toast.success(`Voice transcribed (${langLabel})!`);
          } else {
            toast.dismiss(toastId);
            toast.info("No speech detected.");
          }
        } catch (err: any) {
          console.error("Bodhan STT transcription error:", err);
          toast.dismiss(toastId);
          if (hasLiveTextRef.current) {
            toast.info("Transcribed using local speech preview.");
          } else {
            toast.error(err.message || "Failed to transcribe voice recording.");
          }
        } finally {
          setIsSttTranscribing(false);
          setIsSttRecording(false);
        }
      };

      mediaRecorder.start(250);
      setIsSttRecording(true);
      toast.info("Listening... Speak now, click Mic again to finish.");

      // 2. Best-effort live preview with Web Speech API (runs concurrently with MediaRecorder)
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRecognition) {
        try {
          const recognition = new SpeechRecognition();
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang = selectedLanguage || "en-IN";

          const initialText = messageText ? messageText.trim() + " " : "";

          recognition.onresult = (event: any) => {
            let fullTranscript = "";
            for (let i = 0; i < event.results.length; i++) {
              fullTranscript += event.results[i][0].transcript;
            }
            if (fullTranscript.trim()) {
              hasLiveTextRef.current = true;
              setMessageText(initialText + fullTranscript.trim());
            }
          };

          recognition.onerror = (event: any) => {
            console.warn("Speech recognition live preview warning:", event.error);
            // Notice: We do NOT stop recording here. MediaRecorder continues recording audio safely!
          };

          recognition.onend = () => {
            // Live preview ended, MediaRecorder is still active until user clicks Stop
          };

          sttSpeechRecognitionRef.current = recognition;
          recognition.start();
        } catch (speechErr) {
          console.warn("Web Speech API live preview unavailable, MediaRecorder will handle transcription:", speechErr);
        }
      }
    } catch (err: any) {
      console.error("Microphone access error:", err);
      toast.error("Could not access microphone. Please check browser permissions.");
      setIsSttRecording(false);
    }
  };

  const handleSendMessage = async () => {
    const phoneNumber = activePhoneNumber || lastCallNumber;
    const textToSend = sendTranslated && translatedText !== null ? translatedText : messageText;

    if (!textToSend.trim() || !phoneNumber) {
      return;
    }

    setIsSendingMessage(true);
    try {
      const sanitizedNumber = phoneNumber.replace(/^(\+?91)/, "");
      await plivoApi.sendMessage(sanitizedNumber, textToSend.trim());
      toast.success("SMS sent successfully!");
      setMessageText("");
      setTranslatedText(null);
      setSendTranslated(false);
    } catch (error) {
      console.error("Failed to send SMS:", error);
      toast.error("Failed to send SMS");
    } finally {
      setIsSendingMessage(false);
    }
  };

  const handleTranslate = async () => {
    if (!messageText.trim()) {
      toast.error("Please enter a message to translate");
      return;
    }

    const targetLanguage = selectedLanguage;
    const sourceLanguage = detectLanguageFromText(messageText, detectedLanguage);

    // If source and target languages are already the same, keep text and update UI smoothly
    if (sourceLanguage !== "auto" && sourceLanguage === targetLanguage) {
      setTranslatedText(messageText);
      setSendTranslated(true);
      toast.info(`Message is already in ${getLanguageName(targetLanguage)}.`);
      return;
    }

    setTranslating(true);
    try {
      const translated = await translateService(
        messageText,
        targetLanguage,
        sourceLanguage !== "auto" ? sourceLanguage : undefined
      );
      setTranslatedText(translated);
      setSendTranslated(true);
      toast.success("Text translated successfully!");
    } catch (err: any) {
      console.error("Translation error:", err);
      toast.error(`Failed to translate: ${err.message || "Unknown error"}`);
    } finally {
      setTranslating(false);
    }
  };

  const currentPhoneNumber = activePhoneNumber || lastCallNumber || null;
  const isOutboundCall = activeCall?.direction === "outbound";
  const farmerDisplayName = extractedFarmerProfile?.farmerName
    ? `${extractedFarmerProfile.farmerName} (Farmer)`
    : currentPhoneNumber
      ? "Farmer"
      : "No active caller";

  return (
    <div
      ref={telephonyPanelRef}
      className={cn(
        "rounded-xl transition-all duration-300 relative border border-zinc-200/60 dark:border-zinc-800/70 bg-white/90 dark:bg-zinc-950/80 backdrop-blur-md shadow-md overflow-hidden",
        callStatus === "incoming" && "ring-2 ring-amber-500/50 shadow-amber-500/10 animate-pulse",
        callStatus === "calling" && "ring-2 ring-sky-500/50 shadow-sky-500/10",
        callStatus === "connected" && "ring-1 ring-emerald-500/40 shadow-emerald-500/5",
        callStatus === "held" && "ring-1 ring-yellow-500/40"
      )}
    >
      <div className="px-4 py-3 sm:px-5 sm:py-3.5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4">
          {/* Left Section: Icon + Status + Phone + Farmer */}
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={cn(
                "w-10 h-10 sm:w-11 sm:h-11 rounded-2xl shrink-0 flex items-center justify-center shadow-inner transition-all",
                callStatus === "connected"
                  ? "bg-emerald-500/15 text-emerald-500 border border-emerald-500/30"
                  : callStatus === "calling"
                    ? "bg-sky-500/20 text-sky-500 border border-sky-500/40 animate-pulse"
                    : callStatus === "incoming"
                      ? "bg-amber-500/20 text-amber-500 border border-amber-500/40 animate-bounce"
                      : callStatus === "held"
                        ? "bg-yellow-500/20 text-yellow-500 border border-yellow-500/40"
                        : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-400 border border-zinc-200 dark:border-zinc-700/60"
              )}
            >
              {callStatus === "calling" ? (
                <PhoneCall className="h-4.5 w-4.5 sm:h-5 sm:w-5 animate-pulse" />
              ) : (
                <Phone className="h-4.5 w-4.5 sm:h-5 sm:w-5" />
              )}
            </div>

            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-2">
                {/* Status Indicator */}
                {callStatus === "connected" ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-black tracking-widest uppercase text-emerald-600 dark:text-emerald-400">
                    CALL ACTIVE
                    <span className="flex items-end gap-0.5 h-2.5">
                      <span className="w-0.5 h-1.5 bg-emerald-500 animate-pulse rounded-full" />
                      <span className="w-0.5 h-2.5 bg-emerald-500 animate-pulse delay-75 rounded-full" />
                      <span className="w-0.5 h-1 bg-emerald-500 animate-pulse delay-150 rounded-full" />
                    </span>
                  </span>
                ) : callStatus === "calling" ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-black tracking-widest uppercase text-sky-600 dark:text-sky-400 animate-pulse">
                    <span className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-ping" />
                    DIALING OUTBOUND...
                  </span>
                ) : callStatus === "incoming" ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-black tracking-widest uppercase text-amber-600 dark:text-amber-400 animate-pulse">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping" />
                    INCOMING CALL
                  </span>
                ) : callStatus === "held" ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-black tracking-widest uppercase text-yellow-600 dark:text-yellow-400">
                    <Pause className="w-2.5 h-2.5" />
                    ON HOLD
                  </span>
                ) : (
                  <span className="text-[10px] font-extrabold tracking-widest uppercase text-zinc-400 dark:text-zinc-500">
                    {lastCallNumber ? "CONCLUDED" : "STANDBY"}
                  </span>
                )}

                {/* Farmer Subtitle inline */}
                <span className="text-xs text-zinc-500 dark:text-zinc-400 font-medium truncate max-w-[140px] sm:max-w-[200px]">
                  • {farmerDisplayName}
                </span>
              </div>

              {/* Main Phone Number */}
              <h2 className="text-base sm:text-lg font-extrabold text-zinc-900 dark:text-white tracking-tight font-mono truncate leading-tight mt-0.5">
                {currentPhoneNumber || "No Active Call"}
              </h2>
            </div>
          </div>

          {/* Middle Section: Stats Badges */}
          <div className="flex items-center gap-4 sm:gap-6 py-1.5 md:py-0 md:px-5 border-t md:border-t-0 md:border-x border-zinc-200/50 dark:border-zinc-800/50">
            {/* Stat 1: Duration */}
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-zinc-400 dark:text-zinc-500 shrink-0" />
              <div className="flex flex-col">
                <span className="text-[10px] uppercase font-bold tracking-wider text-zinc-400 dark:text-zinc-500 leading-none">
                  Duration
                </span>
                <span className="text-xs sm:text-sm font-bold font-mono text-zinc-800 dark:text-zinc-200 leading-tight mt-0.5">
                  {formatTimer(displayTimerSeconds)}
                </span>
              </div>
            </div>

            {/* Stat 2: Status */}
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-zinc-400 dark:text-zinc-500 shrink-0" />
              <div className="flex flex-col">
                <span className="text-[10px] uppercase font-bold tracking-wider text-zinc-400 dark:text-zinc-500 leading-none">
                  Status
                </span>
                <span
                  className={cn(
                    "text-xs sm:text-sm font-bold capitalize leading-tight mt-0.5",
                    callStatus === "connected" && "text-emerald-600 dark:text-emerald-400",
                    callStatus === "calling" && "text-sky-600 dark:text-sky-400 animate-pulse",
                    callStatus === "incoming" && "text-amber-600 dark:text-amber-400 animate-pulse",
                    callStatus === "held" && "text-yellow-600 dark:text-yellow-400",
                    callStatus === "ended" && "text-zinc-500 dark:text-zinc-400",
                    callStatus === "idle" && "text-zinc-400 dark:text-zinc-500"
                  )}
                >
                  {callStatus === "connected"
                    ? "Connected"
                    : callStatus === "calling"
                      ? "Calling..."
                      : callStatus === "incoming"
                        ? "Ringing"
                        : callStatus === "held"
                          ? "On Hold"
                          : callStatus === "ended"
                            ? "Ended"
                            : "Idle"}
                </span>
              </div>
            </div>

            {/* Stat 3: Direction */}
            <div className="flex items-center gap-2">
              {isOutboundCall ? (
                <ArrowUpRight className="w-4 h-4 text-sky-500 shrink-0" />
              ) : (
                <ArrowDownLeft className="w-4 h-4 text-zinc-400 dark:text-zinc-500 shrink-0" />
              )}
              <div className="flex flex-col">
                <span className="text-[10px] uppercase font-bold tracking-wider text-zinc-400 dark:text-zinc-500 leading-none">
                  Direction
                </span>
                <span
                  className={cn(
                    "text-xs sm:text-sm font-bold leading-tight mt-0.5",
                    isOutboundCall ? "text-sky-600 dark:text-sky-400" : "text-zinc-700 dark:text-zinc-300"
                  )}
                >
                  {isOutboundCall ? "Outbound" : "Inbound"}
                </span>
              </div>
            </div>
          </div>

          {/* Right Section: Action Buttons */}
          <div className="flex items-center flex-wrap gap-2 shrink-0 justify-end">
            {callStatus === "incoming" && (
              <>
                <Button
                  onClick={answerCall}
                  size="sm"
                  className="h-9 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-emerald-500/20 flex items-center gap-1.5 transition-all hover:scale-[1.02] active:scale-[0.98]"
                >
                  <Phone className="h-4 w-4" />
                  <span>Answer</span>
                </Button>
                <Button
                  onClick={rejectCall}
                  size="sm"
                  variant="destructive"
                  className="h-9 px-4 font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-red-500/20 flex items-center gap-1.5 transition-all hover:scale-[1.02] active:scale-[0.98]"
                >
                  <PhoneOff className="h-4 w-4" />
                  <span>Reject</span>
                </Button>
              </>
            )}

            {callStatus === "calling" && (
              <Button
                onClick={hangupCall}
                size="sm"
                variant="destructive"
                className="h-9 px-4 font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-red-500/20 flex items-center gap-1.5 transition-all hover:scale-[1.02] active:scale-[0.98]"
              >
                <PhoneOff className="h-4 w-4" />
                <span>Cancel Call</span>
              </Button>
            )}

            {(callStatus === "connected" || callStatus === "held") && (
              <>
                <Button
                  onClick={toggleRecording}
                  size="sm"
                  variant="outline"
                  className={cn(
                    "h-8.5 sm:h-9 px-3 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 border-zinc-300 dark:border-zinc-700 shadow-sm",
                    isRecording
                      ? "bg-red-500/10 text-red-500 hover:bg-red-500/20 border-red-500/30 animate-pulse font-bold"
                      : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30"
                  )}
                  title={isRecording ? "Stop live transcript" : "Start live transcript"}
                >
                  <FileText className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  <span>{isRecording ? "Stop Transcript" : "Transcript"}</span>
                </Button>

                <Button
                  onClick={toggleMute}
                  size="sm"
                  variant={isMuted ? "destructive" : "outline"}
                  className={cn(
                    "h-8.5 sm:h-9 px-3 rounded-xl text-xs sm:text-sm font-semibold border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900/60 flex items-center gap-1.5 shadow-sm",
                    isMuted && "bg-orange-500/10 text-orange-500 border-orange-500/30 font-bold"
                  )}
                >
                  {isMuted ? (
                    <VolumeX className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-zinc-500 dark:text-zinc-400" />
                  )}
                  <span>{isMuted ? "Unmute" : "Mute"}</span>
                </Button>

                <Button
                  onClick={toggleHold}
                  size="sm"
                  variant="outline"
                  className="h-8.5 sm:h-9 px-3 rounded-xl text-xs sm:text-sm font-semibold border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900/60 flex items-center gap-1.5 shadow-sm"
                >
                  {callStatus === "held" ? (
                    <Play className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-zinc-500 dark:text-zinc-400" />
                  ) : (
                    <Pause className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-zinc-500 dark:text-zinc-400" />
                  )}
                  <span>{callStatus === "held" ? "Resume" : "Hold"}</span>
                </Button>

                <Button
                  onClick={hangupCall}
                  size="sm"
                  variant="destructive"
                  className="h-8.5 sm:h-9 px-3.5 rounded-xl text-xs sm:text-sm font-bold bg-red-600 hover:bg-red-700 text-white shadow-md shadow-red-500/20 flex items-center gap-1.5 transition-all hover:scale-[1.02] active:scale-[0.98]"
                >
                  <PhoneOff className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  <span>End Call</span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant={isMessageExpanded ? "default" : "outline"}
                  onClick={() => setIsMessageExpanded((prev) => !prev)}
                  className="h-8.5 sm:h-9 px-3 rounded-xl text-xs sm:text-sm font-semibold gap-1.5 border-zinc-300 dark:border-zinc-700 shadow-sm"
                  title="Toggle SMS Follow-up"
                >
                  <MessageSquare className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  <span>SMS</span>
                  {isMessageExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </Button>

                {activeCallUuid && (
                  <>
                    {!hasJoinedSupervisor && (
                      <Button
                        type="button"
                        size="sm"
                        variant={showRoutingMenu ? "default" : "outline"}
                        onClick={handleOpenRoutingMenu}
                        disabled={isEscalating}
                        className="h-8.5 sm:h-9 px-3 rounded-xl text-xs sm:text-sm font-semibold gap-1.5 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 shadow-sm"
                        title={isSupervisorRole ? "Route Call to Active Call Agent" : "Add Supervisor (3-way) or Forward Call"}
                      >
                        {isSupervisorRole ? (
                          <PhoneForwarded className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                        ) : (
                          <UserPlus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                        )}
                        <span>{isSupervisorRole ? "Route to Agent" : "Supervisor"}</span>
                      </Button>
                    )}

                    {canHandoverLeave && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={handleHandoverLeave}
                        disabled={isEscalating}
                        className="h-8.5 sm:h-9 px-3 rounded-xl text-xs sm:text-sm font-semibold gap-1.5 border-amber-400 text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 shadow-sm"
                        title="Handover to active participant & leave call"
                      >
                        <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                        <span>Handover & Leave</span>
                      </Button>
                    )}
                  </>
                )}
              </>
            )}

            {(callStatus === "idle" || callStatus === "ended") && (
              <div className="flex items-center gap-2">
                {lastCallNumber && (
                  <Button
                    type="button"
                    size="sm"
                    variant={isMessageExpanded ? "default" : "outline"}
                    onClick={() => setIsMessageExpanded((prev) => !prev)}
                    className="h-8.5 sm:h-9 px-3.5 rounded-xl text-xs sm:text-sm font-semibold gap-1.5 shadow-sm"
                  >
                    <MessageSquare className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                    <span>{isMessageExpanded ? "Hide SMS" : "Follow-up SMS"}</span>
                    {isMessageExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Live Participation / Supervisor Status Bar */}
        {(callStatus === "connected" || callStatus === "held") &&
          activeCallUuid &&
          (otherParticipants.length > 0 || pendingCallAction) && (() => {
            const trackedList =
              otherParticipants.length > 0
                ? otherParticipants
                : pendingCallAction && (!currentUserId || pendingCallAction.targetUserId !== currentUserId)
                ? [
                    {
                      userId: pendingCallAction.targetUserId,
                      name: pendingCallAction.targetName,
                      role: pendingCallAction.targetRole,
                      joinType: pendingCallAction.type,
                      status: "ringing" as const,
                    },
                  ]
                : [];

            if (trackedList.length === 0) return null;

            const formatJoinMode = (joinType: string) => {
              if (joinType === "barge_in") return "Barge-In";
              if (joinType === "warm_transfer" || joinType === "diverted" || joinType === "forward" || joinType === "divert") {
                return "Forward";
              }
              if (joinType === "agent_added" || joinType === "add_supervisor" || joinType === "add_agent") {
                return "3-Way";
              }
              return "Primary";
            };

            const formatFailureReason = (reason?: string) => {
              const r = String(reason || "").toLowerCase();
              if (r.includes("no-answer") || r.includes("no_answer") || r.includes("timeout")) return "Did not answer";
              if (r.includes("busy")) return "Busy";
              if (r.includes("reject") || r.includes("cancel") || r.includes("declin")) return "Declined";
              return "Call failed";
            };

            return (
              <div className="mt-2.5 pt-2 border-t border-zinc-200/60 dark:border-zinc-800/60 flex flex-wrap items-center gap-2">
                {trackedList.map((p) => {
                  const roleLabel = p.role === "supervisor" ? "Supervisor" : "Agent";
                  const modeLabel = formatJoinMode(p.joinType);
                  const isRinging = p.status === "ringing";
                  const isJoined = p.status === "joined";
                  const isFailed = p.status === "failed";

                  return (
                    <div
                      key={`${p.userId}-${p.joinType}`}
                      className={cn(
                        "inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border text-xs font-medium",
                        isJoined
                          ? "bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300"
                          : isRinging
                          ? "bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300"
                          : isFailed
                          ? "bg-rose-50/80 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300"
                          : "bg-zinc-100/80 dark:bg-zinc-900/60 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400"
                      )}
                    >
                      <span
                        className={cn(
                          "w-2 h-2 rounded-full",
                          isJoined
                            ? "bg-emerald-500 animate-pulse"
                            : isRinging
                            ? "bg-amber-500 animate-ping"
                            : isFailed
                            ? "bg-rose-500"
                            : "bg-zinc-400"
                        )}
                      />
                      <span className="font-semibold">
                        {roleLabel}: {p.name || roleLabel}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-white/70 dark:bg-zinc-900/70 text-[10px] font-semibold uppercase tracking-wide border border-black/5 dark:border-white/10">
                        {modeLabel}
                      </span>
                      <span className="text-[11px] font-semibold">
                        {isJoined
                          ? "• In Call (Live)"
                          : isRinging
                          ? "• Ringing..."
                          : isFailed
                          ? `• ${formatFailureReason(p.failureReason)}`
                          : "• Left Call"}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })()}

        {/* Role-aware Supervisor / Agent Routing Drawer */}
        {showRoutingMenu && !hasJoinedSupervisor && (callStatus === "connected" || callStatus === "held") && activeCallUuid && (
          <div className="mt-2.5 pt-2.5 border-t border-indigo-200/60 dark:border-indigo-800/60 space-y-2 animate-in fade-in slide-in-from-top-1 duration-200">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300">
                {isSupervisorRole ? <PhoneForwarded className="h-3.5 w-3.5" /> : <UserPlus className="h-3.5 w-3.5" />}
                <span>
                  {isSupervisorRole
                    ? "Route Call to Active Agent (3-Way or Forward)"
                    : "Add Supervisor (3-Way) or Forward Call"}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={isEscalating}
                  onClick={() => handleRouteOrEscalate("three_way")}
                  className="h-7 px-2.5 text-xs bg-indigo-600 hover:bg-indigo-700 text-white gap-1 rounded-lg"
                >
                  <UserPlus className="h-3 w-3" />
                  <span>Auto-Add (3-Way)</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isEscalating}
                  onClick={() => handleRouteOrEscalate("forward")}
                  className="h-7 px-2.5 text-xs border-amber-400 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 gap-1 rounded-lg"
                >
                  <PhoneForwarded className="h-3 w-3" />
                  <span>Auto-Forward</span>
                </Button>
              </div>
            </div>

            {isLoadingRoutingTargets ? (
              <div className="text-xs text-zinc-500 flex items-center gap-1.5 py-1">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />{" "}
                {isSupervisorRole ? "Loading online call agents..." : "Loading online supervisors..."}
              </div>
            ) : onlineRoutingTargets.length === 0 ? (
              <div className="text-xs text-zinc-500 py-1">
                {isSupervisorRole
                  ? "No call agents are currently online."
                  : "No other supervisors are currently online."}
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 pt-1">
                {onlineRoutingTargets.map((target) => (
                  <div
                    key={target._id}
                    className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 text-xs"
                  >
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <span className="font-semibold">
                      {target.firstName} {target.lastName || ""}
                    </span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">(Free)</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isEscalating}
                      onClick={() => handleRouteOrEscalate("three_way", target._id)}
                      className="h-6 px-2 text-[11px] text-indigo-600 hover:bg-indigo-50"
                    >
                      3-Way
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isEscalating}
                      onClick={() => handleRouteOrEscalate("forward", target._id)}
                      className="h-6 px-2 text-[11px] text-amber-600 hover:bg-amber-50"
                    >
                      Forward
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Expandable SMS Follow-up Drawer */}
        {isMessageExpanded && (
          <div className="mt-2.5 pt-2.5 border-t border-zinc-200/60 dark:border-zinc-800/60 space-y-2 animate-in fade-in slide-in-from-top-2 duration-300">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-700 dark:text-zinc-300">
                <MessageSquare className="h-3.5 w-3.5 text-indigo-500" />
                <span>Follow-up SMS {currentPhoneNumber ? `to ${currentPhoneNumber}` : ""}</span>
              </div>
              {translatedText !== null && (
                <div className="flex items-center gap-2">
                  <Switch
                    id="show-translated-active"
                    checked={sendTranslated}
                    onCheckedChange={setSendTranslated}
                  />
                  <label
                    htmlFor="show-translated-active"
                    className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 cursor-pointer"
                  >
                    Show translated
                  </label>
                </div>
              )}
            </div>

            {(() => {
              const isViewingTranslated = Boolean(sendTranslated && translatedText !== null);
              const activeMessageValue = isViewingTranslated && translatedText !== null ? translatedText : messageText;
              return (
                <>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={activeMessageValue}
                      onChange={(e) => {
                        const newVal = e.target.value;
                        if (isViewingTranslated) {
                          setTranslatedText(newVal);
                        } else {
                          setMessageText(newVal);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSendMessage();
                        }
                      }}
                      placeholder="Type your SMS message..."
                      className="flex-1 px-3 py-1.5 text-xs border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900 focus:outline-none focus:ring-1 focus:ring-primary/50 shadow-inner"
                      disabled={isSendingMessage}
                    />
                    <Button
                      type="button"
                      onClick={handleToggleSttRecording}
                      disabled={isSttTranscribing}
                      size="sm"
                      variant="outline"
                      className={cn(
                        "px-2.5 h-8 rounded-lg border-zinc-300 dark:border-zinc-700 transition-all font-semibold text-xs gap-1",
                        isSttRecording && "bg-red-500/10 text-red-500 border-red-500/30 animate-pulse"
                      )}
                      title={isSttRecording ? "Stop recording" : "Voice-to-Text"}
                    >
                      {isSttTranscribing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      ) : isSttRecording ? (
                        <MicOff className="h-3.5 w-3.5 text-red-500 animate-bounce" />
                      ) : (
                        <Mic className="h-3.5 w-3.5 text-zinc-600 dark:text-zinc-400" />
                      )}
                    </Button>
                    <Button
                      onClick={handleSendMessage}
                      disabled={!activeMessageValue.trim() || isSendingMessage || !currentPhoneNumber}
                      size="sm"
                      className="px-3.5 h-8 bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm font-bold text-xs rounded-lg shrink-0 gap-1 transition-all"
                    >
                      <Send className="h-3 w-3" />
                      <span>Send</span>
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {messageText.trim() && (
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                            Input:
                          </span>
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700">
                            {getLanguageName(detectLanguageFromText(messageText, detectedLanguage))}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center gap-1.5">
                        <label className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          Target Language:
                        </label>
                        <select
                          value={selectedLanguage}
                          onChange={(e) => {
                            setSelectedLanguage(e.target.value);
                            setLanguageManuallyChanged(true);
                          }}
                          className="px-2 py-0.5 text-xs border border-zinc-300 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-900 focus:outline-none focus:ring-1 focus:ring-primary/50"
                        >
                          {SARVAM_LANGUAGES.map((lang) => (
                            <option key={lang.code} value={lang.code}>
                              {lang.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleTranslate}
                      disabled={!activeMessageValue.trim() || translating}
                      className="gap-1 h-6.5 text-[11px] rounded-md px-2"
                    >
                      {translating && (
                        <RefreshCw className="h-2.5 w-2.5 animate-spin" />
                      )}
                      <Languages className="h-2.5 w-2.5" />
                      <span>Translate</span>
                    </Button>
                  </div>
                </>
              );
            })()}
          </div>
        )}
      </div>

      {/* Floating Call Control Box when scrolled away from Telephony Panel */}
      {isFloatingBoxVisible && (callStatus === "connected" || callStatus === "held" || callStatus === "calling") && (
        <div className="fixed bottom-6 left-6 z-50 animate-in fade-in slide-in-from-bottom-5 duration-300">
          <div className="bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md border border-zinc-200/80 dark:border-zinc-800 shadow-2xl rounded-2xl p-2.5 px-3.5 flex items-center gap-2.5">
            <div className="flex items-center gap-2">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <div className="flex flex-col">
                <span className="text-xs font-mono font-bold text-zinc-900 dark:text-zinc-100">
                  {currentPhoneNumber || "Active Call"}
                </span>
                <span className="text-[9px] text-zinc-400 font-mono">
                  {formatTimer(callTimerSeconds)} • {callStatus}
                </span>
              </div>
            </div>

            <div className="h-5 w-[1px] bg-zinc-200 dark:bg-zinc-800 mx-0.5" />

            <div className="flex items-center gap-1.5">
              {callStatus !== "calling" && (
                <>
                  <Button
                    onClick={toggleRecording}
                    size="sm"
                    variant="outline"
                    className={cn(
                      "h-7 text-xs font-semibold px-2 rounded-md transition-all",
                      isRecording
                        ? "bg-red-500/10 text-red-500 hover:bg-red-500/20 border-red-500/30 animate-pulse font-bold"
                        : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30"
                    )}
                    title={isRecording ? "Stop Transcript" : "Start Transcript"}
                  >
                    <FileText className="h-3 w-3 mr-1" />
                    <span>{isRecording ? "Stop" : "Transcript"}</span>
                  </Button>

                  <Button
                    onClick={toggleMute}
                    size="sm"
                    variant={isMuted ? "destructive" : "outline"}
                    className={cn(
                      "h-7 text-xs px-2 font-semibold rounded-md",
                      isMuted && "bg-orange-500/10 text-orange-500 border-orange-500/30"
                    )}
                    title={isMuted ? "Unmute Agent" : "Mute Agent"}
                  >
                    {isMuted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                  </Button>

                  <Button
                    onClick={toggleHold}
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs px-2 font-semibold rounded-md border-zinc-300 dark:border-zinc-800"
                    title={callStatus === "held" ? "Resume Call" : "Hold Call"}
                  >
                    {callStatus === "held" ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                  </Button>
                </>
              )}

              <Button
                onClick={hangupCall}
                size="sm"
                variant="destructive"
                className="h-7 text-xs px-2.5 rounded-md font-bold bg-red-600 hover:bg-red-700 text-white"
                title="Hang Up Call"
              >
                <PhoneOff className="h-3 w-3 mr-1" />
                <span>End</span>
              </Button>
            </div>
          </div>
        </div>
      )}
      {/* Hidden audio elements for Plivo WebRTC audio handling */}
      <audio id="plivo-audio-remote" autoPlay style={{ display: "none" }} />
      <audio id="plivo-audio-ringtone" autoPlay style={{ display: "none" }} />
    </div>
  );
};

export default IncomingCallBox;
