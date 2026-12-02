import { Button } from "@/components/atoms/button";
import { Checkbox } from "@/components/atoms/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTrigger,
} from "@/components/atoms/dialog";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import { ScrollArea } from "@/components/atoms/scroll-area";
import { Switch } from "@/components/atoms/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/atoms/tooltip";
import { useAllocateExpert } from "@/hooks/api/question/useAllocateExperts";
import { useToggleAutoAllocateQuestion } from "@/hooks/api/question/useToggleAutoAllocateQuestion";
import { useGetAllUsers } from "@/hooks/api/user/useGetAllUsers";
import { initializeNotifications } from "@/services/pushService";
import type { IQuestionFullData, ISubmission, IUser } from "@/types";
import { DialogTitle } from "@radix-ui/react-dialog";
import { ChevronDown, GraduationCap, Info, Loader2, User, UserPlus, Users, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface AllocationQueueHeaderProps {
  question: IQuestionFullData;
  queue?: ISubmission["queue"];
  currentUser: IUser;
  isOpen?: boolean;
  onToggleOpen?: () => void;
}

export const AllocationQueueHeader = ({
  question,
  queue = [],
  currentUser,
  isOpen,
  onToggleOpen,
}: AllocationQueueHeaderProps) => {
  const [autoAllocate, setAutoAllocate] = useState(question.isAutoAllocate);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedExperts, setSelectedExperts] = useState<string[]>([]);
  const [searchTerm, setSearchTerm] = useState("");

  const { data: usersData, isLoading: isUsersLoading } = useGetAllUsers();
  const { mutateAsync: allocateExpert, isPending: allocatingExperts } =
    useAllocateExpert();
  const { mutateAsync: toggleAutoAllocateStatus, isPending: changingStatus } =
    useToggleAutoAllocateQuestion();

  const isTrainingQuestion = question.isTrainingQuestion === true;
  const expertsIdsInQueue = new Set([
    ...queue.map((expert) => expert._id),
    ...(question.submission?.pendingManualQueue ?? []).map((expert) => expert._id),
  ]);

  const experts =
    usersData?.users.filter(
      (user) => {
        // Base filter: must be an expert and not already in queue
        if (user.role !== "expert" || expertsIdsInQueue.has(user._id)) {
          return false;
        }

        return true;
      }
    ) || [];
  // let experts = [];

  /*   if (question.source === "AJRASAKHA") {
       experts =
         usersData?.users.filter(
           (user) =>
             user.role === "expert" &&
             user.special_task_force === true && // 👈 key condition
             !expertsIdsInQueue.has(user._id)
         ) || [];
     } else {
       experts =
         usersData?.users.filter(
           (user) =>
             user.role === "expert" &&
             !expertsIdsInQueue.has(user._id)
         ) || [];
     }*/

  const filteredExperts = experts
    .filter(
      (expert) =>
        expert.userName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        expert.email?.toLowerCase().includes(searchTerm.toLowerCase())
    )
    .sort((a, b) => {
      const aIsInactiveOrBlocked = a.isBlocked || a.status === 'in-active';
      const bIsInactiveOrBlocked = b.isBlocked || b.status === 'in-active';
      if (!aIsInactiveOrBlocked && bIsInactiveOrBlocked) return -1;
      if (aIsInactiveOrBlocked && !bIsInactiveOrBlocked) return 1;
      return 0;
    });

  const handleToggle = async (checked: boolean) => {
    try {
      if (question.isOnHold) {
        toast.error("Cannot change auto-allocate status while question is on hold. Please release the hold first.");
        return;
      }
      await toggleAutoAllocateStatus(question._id);
      setAutoAllocate(checked);
    } catch (error) {
      console.error("Error toggling auto-allocate:", error);
      toast.error("Error toggling auto-allocate. Please try again.");
    }
  };

  const handleSelectExpert = (expertId: string) => {
    setSelectedExperts((prev) =>
      prev.includes(expertId)
        ? prev.filter((id) => id !== expertId)
        : [...prev, expertId]
    );
  };

  const handleSubmit = async () => {
    try {
      if (question.status === "in-review" || question.status == "closed") {
        toast.error(
          "This question is currently being reviewed or has been closed. Please check back later!"
        );
        return;
      }
      await allocateExpert({
        questionId: question._id,
        experts: selectedExperts,
      });
      setSelectedExperts([]);
      setIsModalOpen(false);
      await initializeNotifications(currentUser._id);
      toast.success("Experts allocated successfully!");
    } catch (error: any) {
      console.error("Error allocating experts:", error);
      toast.error(
        error?.message || "Failed to allocate experts. Please try again."
      );
    }
  };

  const handleCancel = () => {
    setSelectedExperts([]);
    setIsModalOpen(false);
  };

  // The auto-allocate toggle is shown to moderators/admins regardless of status (so
  // they can turn allocation on/off ahead of time). The "Select Experts" action only
  // shows when the question is actually in a normal expert-answering status — never for
  // triage statuses (dynamic / queue_duplicate / auditor_review / non_agri).
  //
  // Exception — duplicate questions: when the moderator explicitly turns auto-allocate
  // OFF on a duplicate question, "Select Experts" must appear so they can manually pick
  // an expert. The backend will reopen the question to 'open' on allocation so the
  // expert can see it in their dashboard.
  // Gate keepers and auditors manage expert allocation alongside moderators/admins.
  const canManageAllocation = currentUser.role !== "expert" && currentUser.role !== "tester";
  // Testers can view allocation status but cannot toggle it
  const canToggleAllocation = currentUser.role !== "expert" && currentUser.role !== "tester";
  const isExpertStatus =
    question.status !== "non_agri" &&
    question.status !== "queue_duplicate" &&
    question.status !== "auditor_review" &&
    question.status !== "dynamic" &&
    // For duplicate questions: allow "Select Experts" only when auto-allocate is OFF
    // (moderator has consciously decided to assign manually).
    (question.status !== "duplicate" || !autoAllocate);

  return (
    <div className="flex flex-col gap-4 pb-6 border-b border-border">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        {/* LEFT SECTION */}
        <div
          onClick={onToggleOpen}
          className="flex items-center gap-3 cursor-pointer select-none group"
        >
          <div className="p-2.5 rounded-xl bg-primary/10 group-hover:bg-primary/20 transition-colors">
            <Users className="w-6 h-6 text-primary" />
          </div>
          <div>
            <h2 className="text-xl sm:text-2xl font-semibold text-foreground group-hover:text-primary transition-colors">
              Allocation Queue
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              {queue?.length} {queue?.length === 1 ? "expert" : "experts"} in
              queue
            </p>
          </div>
        </div>

        {/* RIGHT SECTION — for duplicate questions the auto-allocate toggle and
            "Select Experts" only show to the moderator the question is assigned to
            (i.e. from "My Assignment"); hidden on every other tab. Non-duplicate
            questions are unaffected.
            Queue-duplicate questions: NO auto-allocate / Select Experts until the
            status is changed away from 'queue_duplicate'. */}
        {canManageAllocation || currentUser.role === "tester" ? (
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 w-full md:w-auto">
            {/* Auto-Allocate Block - Show toggle for users who can toggle, status only for testers */}
            {canToggleAllocation ? (
              <div className="flex items-center gap-3 bg-card p-3 rounded-lg border border-border shadow-sm w-full sm:w-auto">
                <Switch
                  id="auto-allocate"
                  checked={autoAllocate}
                  onCheckedChange={handleToggle}
                />
                <Label
                  htmlFor="auto-allocate"
                  className="cursor-pointer font-medium text-sm flex items-center gap-2"
                >
                  {changingStatus && (
                    <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                  )}
                  Auto-allocate Experts
                </Label>

                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Info className="h-4 w-4 text-muted-foreground cursor-help" />
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="max-w-xs">
                      <div className="space-y-1.5 text-sm">
                        <p>
                          <strong>ON:</strong> Questions are automatically
                          assigned to available experts…
                        </p>
                        <p>
                          <strong>OFF:</strong> You must manually add experts…
                        </p>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            ) : (
              // Read-only status display for testers
              <div className="flex items-center gap-2 bg-card p-3 rounded-lg border border-border shadow-sm w-full sm:w-auto">
                <span
                  className={`h-2.5 w-2.5 rounded-full ${
                    autoAllocate ? "bg-green-500" : "bg-muted-foreground/50"
                  }`}
                />
                <span className="font-medium text-sm text-foreground">
                  Auto-allocate: {autoAllocate ? "On" : "Off"}
                </span>
              </div>
            )}

            {/* Select Experts Button — only when auto-allocate is OFF and the question
                is in a normal expert-answering status (not a triage status). */}
            {!autoAllocate && isExpertStatus && (
              <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
                {/* <DialogTrigger asChild> */}
                <Button variant="default" className="gap-2 w-full sm:w-auto"
                  onClick={() => {
                    if (question.isOnHold) {
                      toast.error(
                        "This question is on hold. Release Hold to add experts."
                      );
                      return;
                    }
                    setIsModalOpen(true);
                  }} >
                  <UserPlus className="w-4 h-4" />
                  Select Experts
                </Button>
                {/* </DialogTrigger> */}

                <DialogContent
                  className="
                          w-[95vw]              
                          sm:max-w-xl
                          md:max-w-4xl
                          lg:max-w-6xl
                          h-[90vh]
                          max-h-[90vh]         
                          p-4                       
                        "
                >
                  <DialogHeader className="space-y-4">
                    <DialogTitle className="flex items-center gap-3 text-lg font-semibold">
                      <div className="p-2 rounded-lg bg-primary/10 flex items-center justify-center">
                        <UserPlus className="w-5 h-5 text-primary" />
                      </div>
                      Select Experts Manually
                    </DialogTitle>

                    <div className="mt-1 relative">
                      <Input
                        type="text"
                        placeholder="Search experts by name, email..."
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="w-full px-3 py-2 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary border"
                      />
                      {searchTerm && (
                        <button
                          type="button"
                          onClick={() => setSearchTerm("")}
                          className="absolute right-2 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </DialogHeader>

                  <ScrollArea
                    className="
                              max-h-[50vh]      
                              md:max-h-[60vh]
                              pr-2
                            "
                  >
                    <div className="space-y-3">
                      {isUsersLoading && (
                        <div className="flex justify-center items-center py-10 text-muted-foreground">
                          <div className="flex flex-col items-center space-y-2">
                            <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                            <span className="text-sm">Loading experts...</span>
                          </div>
                        </div>
                      )}

                      {!isUsersLoading && filteredExperts.length === 0 && (
                        <div className="flex flex-col items-center justify-center py-10 text-muted-foreground">
                          <UserPlus className="w-8 h-8 mb-2 text-muted-foreground/80" />
                          <p className="text-sm font-medium">
                            No experts available
                          </p>
                          <p className="text-xs text-muted-foreground">
                            Try refreshing or check back later.
                          </p>
                        </div>
                      )}

                      {!isUsersLoading &&
                        filteredExperts.map((expert) => (
                          (() => {
                            const isTrainingExpert = expert.isTrainingUser === true;
                            const isQuestionTypeMismatch =
                              isTrainingQuestion !== isTrainingExpert;
                            const isDisabled = expert.isBlocked || isQuestionTypeMismatch;

                            return (
                          <div
                            key={expert._id}
                            className={`flex items-start space-x-3 p-3 rounded-lg transition-colors ${
                              isDisabled
                                ? "cursor-not-allowed opacity-60"
                                : "hover:bg-muted/50"
                            }`}
                          >
                            <div className="p-2 rounded-lg bg-primary/10 flex items-center justify-center">
                              <User className="w-5 h-5 text-primary" />
                            </div>

                            <Checkbox
                              id={`expert-${expert._id}`}
                              checked={selectedExperts.includes(expert._id)}
                              onCheckedChange={() => {
                                if (isDisabled) return;
                                handleSelectExpert(expert._id);
                              }}
                              disabled={isDisabled}
                              className="mt-1"
                            />
                            {/* {expert.isBlocked ? 'Blocked' : ''} */}

                            <Label
                              htmlFor={`expert-${expert._id}`}
                              className="font-normal cursor-pointer flex-1 w-full"
                            >
                              <div className="flex justify-between items-center w-full">
                                <div className="flex flex-col">
                                      <div
                                        className="font-medium truncate flex gap-1"
                                        title={expert.userName}
                                      >
                                        {
                                          expert.isTrainingUser &&
                                          <GraduationCap className="w-3.5 h-5 fill-violet-500 pb-2" />
                                        }
                                        {expert?.userName?.slice(0, 48)}
                                        {expert?.userName?.length > 48 ? "..." : ""}
                                      </div>
                                  <div
                                    className="text-xs text-muted-foreground truncate"
                                    title={expert.email}
                                  >
                                    {expert?.email?.slice(0, 48)}
                                    {expert?.email?.length > 48 ? "..." : ""}
                                  </div>
                                  {expert.isBlocked && (
                                    <span className="mt-1 text-[10px] bg-red-100 text-red-600 px-2 py-0.5 rounded-full w-fit">
                                      Blocked
                                    </span>
                                  )}
                                  {isQuestionTypeMismatch && (
                                    <div className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                                      {isTrainingQuestion
                                        ? "Disabled: training questions require a training user."
                                        : "Disabled: normal questions require a normal user."}
                                    </div>
                                  )}
                                </div>

                                <div className="text-sm text-muted-foreground flex-shrink-0 ml-2 hidden md:block">
                                  {expert.preference?.domain &&
                                    expert.preference.domain !== "all"
                                    ? expert.preference.domain
                                    : "Agriculture Expert"}
                                </div>
                              </div>
                            </Label>
                          </div>
                            );
                          })()
                        ))}
                    </div>
                  </ScrollArea>

                  <DialogFooter className="flex gap-2 justify-end pt-4">
                    <Button
                      variant="outline"
                      onClick={handleCancel}
                      className="md:block"
                    >
                      Cancel
                    </Button>
                    <Button onClick={handleSubmit} disabled={allocatingExperts}>
                      {allocatingExperts && (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      )}
                      {allocatingExperts
                        ? "Allocating..."
                        : `Submit (${selectedExperts.length} selected)`}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            )}

            <Button
              variant="default"
              size="sm"
              className="h-9 mr-2 w-9 p-0 rounded-lg hover:bg-muted"
              title={isOpen ? "Collapse" : "Expand"}
              onClick={onToggleOpen}
            >
              <ChevronDown
                className={cn(
                  "h-5 w-5 transition-transform duration-300 ease-in-out",
                  isOpen ? "rotate-180" : ""
                )}
              />
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-4 w-full md:w-auto">
            <div className="flex items-center gap-2 bg-card p-3 rounded-lg border border-border shadow-sm w-full sm:w-auto">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  autoAllocate ? "bg-green-500" : "bg-muted-foreground/50"
                }`}
              />
              <span className="font-medium text-sm text-foreground">
                Auto-allocate: {autoAllocate ? "On" : "Off"}
              </span>
            </div>

            <Button
              variant="default"
              size="sm"
              className="h-9 mr-2 w-9 p-0 rounded-lg hover:bg-muted"
              title={isOpen ? "Collapse" : "Expand"}
              onClick={onToggleOpen}
            >
              <ChevronDown
                className={cn(
                  "h-5 w-5 transition-transform duration-300 ease-in-out",
                  isOpen ? "rotate-180" : ""
                )}
              />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
