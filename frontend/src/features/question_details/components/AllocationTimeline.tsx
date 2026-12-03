import { useRemoveAllocation } from "@/hooks/api/question/useRemoveAllocation";
import type {
  IQuestionFullData,
  ISubmission,
  ISubmissionHistory,
  IUser,
} from "@/types";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";
import { AllocationQueueHeader } from "./AllocationQueueHeader";
import { ClosedFinalAnswerModal } from "./ClosedFinalAnswerModal";
import {
  AlertCircle,
  CalendarClock,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  PlusCircle,
  RefreshCcw,
  Trash2,
} from "lucide-react";
import { ConfirmationModal } from "@/components/confirmation-modal";
import { Button } from "@/components/atoms/button";
import { getStatusStyles } from "../constants/allocationStatusStyleConfig";
import { formatDuration } from "../utils/formatDate";

interface AllocationTimelineProps {
  queue: ISubmission["queue"];
  history: ISubmission["history"];
  currentUser: IUser;
  question: IQuestionFullData;
  initialOpen?: boolean;
}

export const AllocationTimeline = ({
  currentUser,
  queue,
  history,
  question,
  initialOpen = false,
}: AllocationTimelineProps) => {
  const [isOpen, setIsOpen] = useState(initialOpen);
  const [isExpanded, setIsExpanded] = useState(false);
  const INITIAL_DISPLAY_COUNT = 12;
  const [isFlipped, setIsFlipped] = useState(false);
  const [flippedId, setIsFlippedId] = useState("");
  const [hoverTimeout, setHoverTimeout] = useState<NodeJS.Timeout | null>(null);

  if (question.status === "pass") {
    return null;
  }

  const [selectedAllocationIndex, setSelectedAllocationIndex] = useState<
    number | null
  >(null);
  // Remove Allocation Hook
  const { mutateAsync: removeAllocation, isPending: removingAllocation } =
    useRemoveAllocation();

  // let timer: NodeJS.Timeout;

  const handleMouseEnter = (id: string) => {
    const timeout = setTimeout(() => {
      setIsFlippedId(id);
      setIsFlipped(true);
    }, 1000); // 1 second delay
    setHoverTimeout(timeout);
  };

  const handleMouseLeave = () => {
    if (hoverTimeout) {
      clearTimeout(hoverTimeout);
      setHoverTimeout(null);
    }
    setIsFlippedId("");
    setIsFlipped(false);
  };

  const pendingManualQueue = question.submission?.pendingManualQueue ?? [];
  const allocatedCount = queue?.length ?? 0;
  const combinedQueue = [...(queue ?? []), ...pendingManualQueue];

  // Resolve the history entry for a given QUEUE position. `history` is sorted by date
  // (not aligned to the queue), so we match by the position's user — and when an expert
  // appears at more than one position, we disambiguate by role: the author position (0)
  // takes that user's answer-bearing entry; reviewer positions take a review entry.
  const getSubmissionForPosition = (
    index: number
  ): ISubmissionHistory | undefined => {
    if (index >= allocatedCount) return undefined;
    const user = queue[index];
    if (!user) return undefined;
    const entries = history.filter((h) => h.updatedBy?._id === user._id);
    if (entries.length <= 1) return entries[0];
    if (index === 0) {
      return entries.find((h) => h.answer) ?? entries[0];
    }
    return (
      entries.find(
        (h) => h.approvedAnswer || h.rejectedAnswer || h.modifiedAnswer
      ) ?? entries[0]
    );
  };

  const getUserActivityText = (index: number): string => {
    if (index >= allocatedCount) {
      const pendingUser = combinedQueue[index];
      return `${pendingUser?.name ?? "Expert"} is pending allocation (will be assigned when free).`;
    }
    const submission = getSubmissionForPosition(index);
    const positionUser = queue[index];
    if (!submission) {
      if (currentUser.role !== "expert") {
        return `${positionUser?.name ?? queue[0]?.name} is reviewing the question!!`
      }
      return "Author is reviewing the question"
    };

    const userName = submission?.updatedBy?.name || positionUser?.name || "User";

    if (
      submission.answer &&
      !submission.rejectedAnswer &&
      !submission.approvedAnswer
    ) {
      return `${userName} created an answer.`;
    }

    if (submission?.approvedAnswer) {
      const approvedEntry = history.find(
        (h) => h.answer?._id === submission.approvedAnswer
      );
      const approvedUserName = approvedEntry?.updatedBy?.name || "someone";
      return `${userName} approved ${approvedUserName}'s answer.`;
    }

    if (submission?.modifiedAnswer) {
      const approvedEntry = history.find(
        (h) => h.answer?._id === submission.approvedAnswer
      );
      const approvedUserName = approvedEntry?.updatedBy?.name || "someone";
      return `${userName} modified ${approvedUserName}'s answer.`;
    }

    if (submission.rejectedAnswer) {
      const rejectedEntry = history.find(
        (h) => h.answer?._id === submission.rejectedAnswer
      );
      const rejectedUserName = rejectedEntry?.updatedBy?.name || "someone";
      return `${userName} rejected ${rejectedUserName}'s answer and created a new answer.`;
    }

    if (
      submission.status === "in-review" &&
      !submission.answer &&
      !submission.approvedAnswer &&
      !submission.rejectedAnswer
    ) {
      const reviewingEntry = history.find(
        (h) => h.answer && h.status !== "rejected" && h.status !== "approved"
      );
      const reviewingUserName = reviewingEntry?.updatedBy?.name || "someone";
      return `${userName} is currently reviewing ${reviewingUserName}'s answer.`;
    }

    return `${userName} has no recent activity.`;
  };

  useEffect(() => {
    return () => {
      if (hoverTimeout) clearTimeout(hoverTimeout);
    };
  }, [hoverTimeout]);

  const handleRemoveAllocation = useCallback(
    async (index: number) => {
      try {
        setSelectedAllocationIndex(index);
        await removeAllocation({ questionId: question._id, index });
        toast.success("Allocation removed successfully.");
      } catch (error) {
        console.error("Error removing allocation:", error);
        toast.error("Error removing allocation. Please try again.");
      } finally {
        setSelectedAllocationIndex(null);
      }
    },
    [question._id, removeAllocation]
  );

  const submittedUserIds = new Set(
    history
      .filter((entry) => entry.answer || entry.status == "reviewed")
      .map((entry) => entry.updatedBy?._id)
  );

  const submittedUserEmails = new Set(
    history
      .filter((entry) => entry.answer || entry.status == "reviewed")
      .map((entry) => entry.updatedBy?.email)
  );

  // const unSubmittedExpertsCount = queue?.filter(
  //   (q) => !submittedUserIds.has(q._id) && !submittedUserEmails.has(q.email)
  // ).length;

  // The first queue position that hasn't acted yet (no entry, or an entry that carries
  // neither an answer nor a completed review).
  const nextWaitingIndex = queue?.findIndex((_, i) => {
    const s = getSubmissionForPosition(i);
    return !s || (!s.answer && s.status !== "reviewed" && s.status !== "approved");
  });

  const getStatus = (index: number) => {
    if (index >= allocatedCount) return "pending";
    // Status comes from this position's resolved history entry, so position 0 shows
    // "answer created" only when the author actually has an answer-bearing entry.
    const submission = getSubmissionForPosition(index);
    const hasSubmitted =
      !!submission &&
      (!!submission.answer ||
        submission.status === "reviewed" ||
        submission.status === "approved");

    if (hasSubmitted) {
      if (submission.answer && !submission.approvedAnswer && !submission.rejectedAnswer) {
        return "answerCreated";
      }
      if (submission.approvedAnswer) return "approved";
      if (submission.rejectedAnswer) return "rejected";
      if (submission.modifiedAnswer) return "modified";
      return "submitted";
    }

    if (index === nextWaitingIndex) return "waiting";
    return "pending";
  };

  const displayedQueue = isExpanded
    ? combinedQueue
    : combinedQueue?.slice(0, INITIAL_DISPLAY_COUNT);
  const hasMore = combinedQueue?.length > INITIAL_DISPLAY_COUNT;

  return (
    <div className="w-full space-y-6 my-6">
      {question.closedFinalAnswer && (
        <div className="flex items-center justify-between p-4 rounded-lg border border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/30">
          <div>
            <p className="text-sm font-semibold text-green-800 dark:text-green-300">
              This question has been closed with a final answer.
            </p>
            <p className="text-xs text-green-600 dark:text-green-400 mt-0.5">
              Click to view the answer and its sources.
            </p>
          </div>
          <ClosedFinalAnswerModal question={question} />
        </div>
      )}
      <AllocationQueueHeader
        queue={combinedQueue}
        question={question}
        currentUser={currentUser}
        isOpen={isOpen}
        onToggleOpen={() => setIsOpen((prev) => !prev)}
      />

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            key="allocation-timeline-content"
            initial={{ height: 0, opacity: 0 }}
            animate={{
              height: "auto",
              opacity: 1,
              transition: {
                height: { duration: 0.35, ease: [0.25, 0.1, 0.25, 1.0] },
                opacity: { duration: 0.25, delay: 0.05 },
              },
            }}
            exit={{
              height: 0,
              opacity: 0,
              transition: {
                height: { duration: 0.28, ease: [0.25, 0.1, 0.25, 1.0] },
                opacity: { duration: 0.18 },
              },
            }}
            className="overflow-hidden"
          >
      {!displayedQueue || displayedQueue.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center border border-dashed rounded-lg bg-muted/30 dark:bg-muted/10">
          <div className="flex flex-col items-center gap-3 max-w-sm">
            <AlertCircle className="w-10 h-10 text-muted-foreground" />
            <h3 className="text-base font-semibold text-foreground">
              No Experts Allocated
            </h3>
            <p className="text-sm text-muted-foreground leading-relaxed">
              This question is currently in a state where no experts are
              assigned to review or answer it. Please allocate experts to allow
              responses and reviews to proceed.
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6   transition-all duration-500 ease-in-out">
          {displayedQueue?.map((user, index) => {
            const status = getStatus(index);
            // const userSubmission = getUserSubmission(user._id);
            const userSubmission = getSubmissionForPosition(index);
            // The first-queue expert may be assigned but have no history entry yet
            // (e.g. currently reviewing). Fall back to the submission's
            // currentExpertAllocatedAt so the "Assigned" time still shows.
            const assignedAt =
              userSubmission?.assignedAt ??
              (index === 0
                ? question.submission?.currentExpertAllocatedAt
                : null);
            const styles = getStatusStyles(status);
            const isLast = index === displayedQueue?.length - 1;
            const isCurrentUserWaiting =
              status === "waiting" && currentUser.email === user.email;

            return (
              <div
                key={`${user._id}-${index}`}
                className="relative flex flex-col items-center justify-center my-4 group"
              >
                {!isLast && (
                  <div className="absolute top-50 right-36 md:top-1/2 md:right-0 flex items-center transform translate-x-full -translate-y-1/2">
                    <svg
                      className={`w-5 h-5 ml-1 text-gray-300 dark:text-gray-600 hidden md:block ${isCurrentUserWaiting ? "animate-bounce" : ""
                        }`}
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M5 12h14m0 0l-4-4m4 4l-4 4"
                      />
                    </svg>

                    <svg
                      className={`w-5 h-5 ml-1 text-gray-300 dark:text-gray-600 block md:hidden ${isCurrentUserWaiting ? "animate-bounce" : ""
                        }`}
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 5v14m0 0l4-4m-4 4l-4-4"
                      />
                    </svg>
                  </div>
                )}

                {/* Overlay for delete */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="absolute w-58 h-48 rounded-md bg-card/80 border opacity-0 group-hover:opacity-30 transition-opacity duration-300"></div>

                  {!(
                    submittedUserIds.has(user._id) ||
                    submittedUserEmails.has(user.email)
                  ) &&
                    !question.isAutoAllocate && (
                      <div className="absolute -top-1 right-3 w-6 h-6 flex items-center justify-center cursor-pointer pointer-events-auto hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300 z-10">
                        <ConfirmationModal
                          title="Remove Expert Allocation?"
                          description={`${question.isAutoAllocate
                            ? " Since auto-allocation is enabled , the system will automatically allocate the next available expert immediately after removal. "
                            : ""
                            }${submittedUserIds.has(user._id)
                              ? "The selected expert has already submitted an answer. "
                              : ""
                            }Are you sure you want to remove ${user?.name
                            }'s allocation? This action cannot be undone. `}
                          confirmText="Remove"
                          cancelText="Cancel"
                          type="delete"
                          isLoading={removingAllocation}
                          onConfirm={() => handleRemoveAllocation(index)}
                          trigger={
                            <div className="w-6 h-6 bg-black/10 dark:bg-white/10 backdrop-blur-sm rounded-md flex items-center justify-center cursor-pointer hover:text-red-500">
                              <Trash2 className="w-4 h-4 transition-colors duration-300" />
                            </div>
                          }
                        />
                      </div>
                    )}
                </div>

                <div
                  className="relative w-42 h-42 sm:w-32 sm:h-32 md:w-36 md:h-36 lg:w-44 lg:h-44"
                  style={{ perspective: "1000px" }}
                  onMouseEnter={() => handleMouseEnter(user._id)}
                  onMouseLeave={handleMouseLeave}
                >
                  <div
                    className={`relative w-full h-full transition-transform duration-700 ${isFlipped && flippedId == user._id
                      ? "[transform:rotateY(180deg)]"
                      : ""
                      }`}
                    style={{ transformStyle: "preserve-3d" }}
                  >
                    <div
                      className={`absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 
            rounded-full border-2 transition-all duration-300 hover:shadow-lg hover:scale-105 
            ${styles.container} 
            ${isExpanded && index >= INITIAL_DISPLAY_COUNT
                          ? "animate-fade-in"
                          : ""
                        } 
            ${isCurrentUserWaiting
                          ? "ring-4 ring-blue-400 ring-offset-2 dark:ring-blue-600 dark:ring-offset-gray-900 scale-105"
                          : ""
                        }`}
                      style={{ backfaceVisibility: "hidden" }}
                    >
                      {removingAllocation &&
                        selectedAllocationIndex === index && (
                          <div className="absolute inset-0 bg-black/20 backdrop-blur-sm rounded-full flex items-center justify-center">
                            <Loader2 className="w-6 h-6 animate-spin text-white/80" />
                          </div>
                        )}
                      <div
                        className={`w-12 h-12 rounded-full flex items-center justify-center transition-all duration-300 ${styles.iconBg}`}
                      >
                        {status === "answerCreated" ? (
                          <PlusCircle className={`w-6 h-6 ${styles.icon}`} />
                        ) : status === "approved" ? (
                          <CheckCircle2 className={`w-6 h-6 ${styles.icon}`} />
                        ) : status === "rejected" ? (
                          <RefreshCcw className={`w-6 h-6 ${styles.icon}`} />
                        ) : status === "waiting" ? (
                          <Clock
                            className={`w-6 h-6 ${styles.icon} ${isCurrentUserWaiting
                              ? "animate-bounce-subtle"
                              : ""
                              }`}
                          />
                        ) : (
                          <AlertCircle className={`w-6 h-6 ${styles.icon}`} />
                        )}
                      </div>

                      <div className="text-center w-full px-2">
                        <p
                          className="text-xs font-semibold text-foreground truncate"
                          title={user.name}
                        >
                          {user.name?.slice(0, 15)}
                          {user.name?.length > 15 ? "..." : ""}
                        </p>
                        <p
                          className="text-[10px] text-muted-foreground truncate mt-0.5"
                          title={user.email}
                        >
                          {user.email && user.email?.slice(0, 23)}
                          {user.email && user.email?.length > 23 ? "..." : ""}
                        </p>
                      </div>

                      <span
                        className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full whitespace-nowrap ${styles.badge}`}
                      >
                        {status === "answerCreated"
                          ? "Answer Created"
                          : status === "approved"
                            ? "Approved"
                            : status === "modified"
                              ? "Modified"
                              : status === "rejected"
                                ? "Rejected"
                                : status === "waiting"
                                  ? isCurrentUserWaiting
                                    ? "Your Turn"
                                    : "Waiting"
                                  : "Pending"}
                      </span>
                    </div>

                    <div
                      className="absolute inset-0 flex items-center justify-center rounded-lg border border-border/50 bg-gradient-to-br from-card to-card/95 shadow-lg transition-all duration-300 overflow-hidden"
                      style={{
                        backfaceVisibility: "hidden",
                        transform: "rotateY(180deg)",
                        boxShadow:
                          "0 20px 25px -5px rgba(0, 0, 0, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.1)",
                      }}
                    >
                      <div className="flex flex-col h-full w-full overflow-y-auto px-4 py-3">
                        {/* ========================= HEADER ========================= */}
                        <div className="flex flex-col items-center text-center gap-2">
                          <div className="h-1 w-8 rounded-full bg-gradient-to-r from-primary/60 to-primary/20" />

                          <p
                            className="text-xs sm:text-sm font-semibold leading-relaxed text-foreground break-words max-w-full"
                            title={getUserActivityText(index)}
                          >
                            {getUserActivityText(index)}
                          </p>
                        </div>
                        {/* timeline*/}                        {/* ========================= PREMIUM TIMELINE SECTION ========================= */}
                        {assignedAt && currentUser.role != "expert" && (
                          <div className="w-full mt-3 rounded-2xl border border-border/50 bg-gradient-to-br from-muted/40 to-muted/20 backdrop-blur-sm px-3 py-3 shadow-sm">
                        
                            {/* <div className="flex items-center gap-2 mb-3">
                              <div className="flex items-center justify-center w-6 h-6 rounded-full bg-primary/10">
                                <Timer className="w-3.5 h-3.5 text-primary" />
                              </div>

                              <p className="text-[11px] font-bold tracking-wide uppercase text-foreground">
                                Review Timeline
                              </p>
                            </div> */}

                            <div className="space-y-2">

                              {/* Assigned At */}
                              <div className="flex items-start gap-2 rounded-lg bg-background/40 border border-border/30 px-2.5 py-2">
                                <div className="mt-0.5 flex h-6 w-6 items-center justify-center rounded-full bg-blue-500/10">
                                  <CalendarClock className="w-3.5 h-3.5 text-blue-500" />
                                </div>

                                <div className="flex flex-col min-w-0">
                                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground font-medium">
                                    Assigned:
                                  </span>

                                  <span className="text-[11px] font-semibold text-foreground break-words leading-snug">
                                    {new Date(assignedAt).toLocaleString()}
                                  </span>
                                </div>
                              </div>

                              {/* Completed At */}
                              <div className="flex items-start gap-2 rounded-lg bg-background/40 border border-border/30 px-2.5 py-2">
                                <div
                                  className={`mt-0.5 flex h-6 w-6 items-center justify-center rounded-full ${
                                    userSubmission?.completedAt
                                      ? "bg-green-500/10"
                                      : "bg-amber-500/10"
                                  }`}
                                >
                                  <CheckCheck
                                    className={`w-3.5 h-3.5 ${
                                      userSubmission?.completedAt
                                        ? "text-green-500"
                                        : "text-amber-500"
                                    }`}
                                  />
                                </div>

                                <div className="flex flex-col min-w-0">
                                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground font-medium">
                                    Completed:
                                  </span>

                                  <span className="text-[11px] font-semibold text-foreground break-words leading-snug">
                                    {userSubmission?.completedAt
                                      ? new Date(
                                          userSubmission.completedAt
                                        ).toLocaleString()
                                      : "Currently In Progress"}
                                  </span>
                                </div>
                              </div>

                              {/* Duration */}
                              <div className="flex items-start gap-2 rounded-lg bg-primary/5 border border-primary/10 px-2.5 py-2">
                                <div className="mt-0.5 flex h-6 w-6 items-center justify-center rounded-full bg-primary/10">
                                  <Clock className="w-3.5 h-3.5 text-primary" />
                                </div>

                                <div className="flex flex-col min-w-0">
                                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground font-medium">
                                    Duration
                                  </span>

                                  <span className="text-xs font-bold text-primary leading-snug">
                                    {userSubmission?.timeTakenMs
                                      ? formatDuration(userSubmission.timeTakenMs)
                                      : "Ongoing"}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
{/* ================================================================= */}
                        <div className="h-0.5 w-6 rounded-full bg-gradient-to-r from-primary/20 to-primary/60 mx-auto my-2" />

                        {/* Previous Allocations Section */}
                        {(() => {
                          const userSubmission = getSubmissionForPosition(index);
                          const prevAllocs = userSubmission?.previousAllocations;
                          if (prevAllocs && prevAllocs.length > 0) {
                            return (
                              <div className="mt-auto pt-2 w-full">
                                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">
                                  Previous Reviewers ({prevAllocs.length})
                                </p>
                                <div className="space-y-1 max-h-[60px] overflow-y-auto">
                                  {prevAllocs.map((alloc, idx) => (
                                    <div
                                      key={idx}
                                      className="text-[10px] bg-muted/50 rounded px-2 py-1 text-left"
                                    >
                                      <p className="font-medium text-foreground truncate">
                                        {alloc.reasonForChange}
                                      </p>
                                      <p className="text-muted-foreground">
                                        {new Date(alloc.createdAt).toLocaleDateString()}
                                      </p>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            );
                          }
                          return null;
                        })()}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hasMore && (
        <div className="flex justify-center pt-4">
          <Button
            variant="outline"
            onClick={() => setIsExpanded(!isExpanded)}
            className="gap-2 min-w-[160px] transition-all duration-300"
          >
            {isExpanded ? (
              <>
                <ChevronUp className="w-4 h-4" />
                View Less
              </>
            ) : (
              <>
                <ChevronDown className="w-4 h-4" />
                View More ({queue?.length - INITIAL_DISPLAY_COUNT})
              </>
            )}
          </Button>
        </div>
      )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
