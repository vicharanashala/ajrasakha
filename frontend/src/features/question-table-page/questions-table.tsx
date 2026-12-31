import { useState, type Dispatch, type SetStateAction } from "react";
import { ScrollArea, ScrollBar } from "../../components/atoms/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/atoms/table";
import { Loader2 } from "lucide-react";

import { Pagination } from "../../components/pagination";

import type { IDetailedQuestion, QuestionStatus, UserRole } from "@/types";

import { toast } from "@/shared/components/toast";
import { useDeleteQuestion } from "@/hooks/api/question/useDeleteQuestion";
import { useUpdateQuestion } from "@/hooks/api/question/useUpdateQuestion";
import { useGetDetailedQuestionById } from "@/hooks/api/question/useGetDetailedQuestionById";
import { QuestionRow } from "./QuestionRow";
import { MobileQuestionCard } from "./MobileQuestionCard";
import { AddOrEditQuestionDialog } from "./AddOrEditQuestionDialog";
import { Checkbox } from "@/components/atoms/checkbox";
import { useQuestionTableStore } from "@/stores/all-questions";
import QuestionsCard from "./QuestionsCard";
import { celebrateAction } from "@/components/festive/festiveActions";
import { useCreateRequest } from "@/hooks/api/request/useCreateRequest";

type QuestionsTableProps = {
  items?: IDetailedQuestion[] | null;
  onViewMore: (questionId: string) => void;
  currentPage: number;
  setCurrentPage: (val: number) => void;
  isLoading?: boolean;
  isBulkUpload: boolean;
  totalPages: number;
  limit: number;
  uploadedQuestionsCount: number;
  userRole?: UserRole;
  setIsSelectionModeOn: (value: boolean) => void;
  isSelectionModeOn: boolean;
  selectedQuestionIds: string[];
  setSelectedQuestionIds: Dispatch<SetStateAction<string[]>>;
  showClosedAt?: boolean;
  sort?: string;
  onSort?: (key: string) => void;
  view: "table" | "grid";
  setLimit: (val: number) => void;
  isDedicatedView?: boolean;
};

export const QuestionsTable = ({
  items,
  onViewMore,
  limit,
  currentPage,
  setCurrentPage,
  userRole,
  isLoading,
  totalPages,
  uploadedQuestionsCount,
  isBulkUpload,
  setIsSelectionModeOn,
  isSelectionModeOn,
  selectedQuestionIds,
  setSelectedQuestionIds,
  showClosedAt,
  sort,
  onSort,
  view,
  setLimit,
  isDedicatedView,
}: QuestionsTableProps) => {
  //visible columns
  const visibleColumns = useQuestionTableStore((state) => state.visibleColumns);
  const [editOpen, setEditOpen] = useState(false);
  const [updatedData, setUpdatedData] = useState<IDetailedQuestion | null>(
    null,
  );
  const [questionIdToDelete, setQuestionIdToDelete] = useState("");
  const [selectedQuestion, setSelectedQuestion] =
    useState<IDetailedQuestion | null>(null);

  // List rows are lean, so the edit dialog loads the question's full data on open.
  const editQuestionId = editOpen ? (selectedQuestion?._id ?? null) : null;
  const { data: editQuestionData, isFetching: isLoadingEditQuestion } =
    useGetDetailedQuestionById(editQuestionId);
  const editQuestion = isLoadingEditQuestion ? null : (editQuestionData ?? null);

  const { mutateAsync: createRequest, isPending: creatingRequest } =
    useCreateRequest();

  const { mutateAsync: deleteQuestion, isPending: deletingQuestion } =
    useDeleteQuestion();

  const { mutateAsync: updateQuestion, isPending: updatingQuestion } =
    useUpdateQuestion();

  const handleUpdateQuestion = async (
    mode: "add" | "edit",
    entityId?: string,
    flagReason?: string,
    status?: QuestionStatus,
    // formData?: FormData
  ) => {
    try {
      if (!entityId) {
        toast.error(`Failed to identify and ${mode} the selected question.`);
        return;
      }

      if (!updatedData) {
        // if just status update is needed then no need updatedData
        console.error("No data available to update.");
        return;
      }

      if (userRole === "expert" && !status) {
        if (!flagReason || flagReason.trim().length < 8) {
          toast.error(
            "Please provide a valid reason for flagging (minimum 8 characters).",
          );
          return;
        }

        await createRequest({
          entityId,
          requestType: "question_flag",
          updatedData,
          reason: flagReason.trim(),
        });

        toast.success(
          "Thank you for your feedback. Your flag request has been submitted successfully.",
        );
        setEditOpen(false);
        return;
      }

      if (updatedData) {
        if (!updatedData.question?.trim()) {
          toast.error("Question text is required.");
          return;
        }

        if (updatedData.question?.trim().length < 10) {
          toast.error("Question must be atleast 10 characters long.");
          return;
        }

        if (!updatedData.priority) {
          toast.error("Priority is required.");
          return;
        }

        if (!updatedData.details?.state?.trim()) {
          toast.error("State is required.");
          return;
        }

        if (!updatedData.details?.district?.trim()) {
          toast.error("District is required.");
          return;
        }

        if (!updatedData.details?.crop?.trim()) {
          toast.error("Crop is required.");
          return;
        }

        if (!updatedData.details?.season?.trim()) {
          toast.error("Season is required.");
          return;
        }

        if (!updatedData.details?.domain?.length) {
          toast.error("Domain is required.");
          return;
        }

        // Only send fields that actually changed — keep all untouched fields as
        // they are on the server. Sending the whole question object back would
        // overwrite server-owned fields (e.g. isAutoAllocate, which is toggled
        // through its own endpoint) with stale values from when the dialog opened.
        const original = editQuestion;
        const changed: Partial<IDetailedQuestion> = { _id: entityId };

        if (original) {
          const editableKeys: (keyof IDetailedQuestion)[] = [
            "question",
            "context",
            "aiInitialAnswer",
            "priority",
            "status",
            "isTrainingQuestion",
          ];
          for (const key of editableKeys) {
            if (updatedData[key] !== original[key]) {
              (changed as Record<string, unknown>)[key] = updatedData[key];
            }
          }
          if (
            JSON.stringify(updatedData.details) !==
            JSON.stringify(original.details)
          ) {
            changed.details = updatedData.details;
          }
          // Test-question toggle. When it changes, sync auto-allocation with it:
          //   testing ON  → isTesting: true,  isAutoAllocate: false (stop auto allocation)
          //   testing OFF → isTesting: false (server unsets it), isAutoAllocate: true
          if (!!updatedData.isTesting !== !!original.isTesting) {
            changed.isTesting = !!updatedData.isTesting;
            changed.isAutoAllocate = !updatedData.isTesting;
          }
        } else {
          // No original to diff against — fall back to sending the edited data.
          Object.assign(changed, updatedData);
        }

        const payload: Partial<IDetailedQuestion> = status
          ? { ...changed, status }
          : changed;

        await updateQuestion(payload);
      }
      if (!status) {
        toast.success("Question updated successfully.");
        celebrateAction("modify");
      }
      setEditOpen(false);
    } catch (error: any) {
      console.error("Error in handleUpdateQuestion:", error);
      if (!status)
        // if status is there that means, then updating question to delayed
        toast.error(
          error?.message || "An error occurred while saving. Please try again.",
        );
      setEditOpen(false);
    }
  };

  const handleDelete = async (questionId?: string) => {
    const idToDelete = questionId ?? questionIdToDelete;

    if (!idToDelete) {
      console.warn("No question ID provided for deletion");
      return;
    }

    try {
      await deleteQuestion(idToDelete);
    } catch (error) {
      console.error("Error deleting question:", error);
    }
  };

  const handleQuestionsSelection = (questionId: string) => {
    setSelectedQuestionIds((prev) => {
      let next: string[];

      if (prev.includes(questionId)) {
        next = prev.filter((id) => id !== questionId);
      } else {
        next = [...prev, questionId];
      }
      // if (prev.length >= 50) {
      //   toast.warning("You can select only up to 50 questions");
      //   return prev;
      // }
      setIsSelectionModeOn(next.length > 0);

      return next;
    });
  };

  const handleSelectAll = () => {
    if (!items) return;
    const visibleIds = items.map((q) => q._id).filter(Boolean) as string[];
    const allVisibleSelected =
      visibleIds.length > 0 &&
      visibleIds.every((id) => selectedQuestionIds.includes(id));

    setSelectedQuestionIds((prev) => {
      let next: string[];
      if (allVisibleSelected) {
        // Deselect all visible items, keep others
        next = prev.filter((id) => !visibleIds.includes(id));
      } else {
        // Select all visible items, keep others
        const newIds = visibleIds.filter((id) => !prev.includes(id));
        next = [...prev, ...newIds];
      }
      setIsSelectionModeOn(next.length > 0);
      return next;
    });
  };

  const allVisibleSelected =
    items &&
    items.length > 0 &&
    items.every((q) => q._id && selectedQuestionIds.includes(q._id));

  const someVisibleSelected =
    items && items.some((q) => q._id && selectedQuestionIds.includes(q._id));

  return (
    <div className="ps-4 md:ps-0">
      <AddOrEditQuestionDialog
        open={editOpen}
        setOpen={setEditOpen}
        setUpdatedData={setUpdatedData}
        updatedData={updatedData}
        onSave={handleUpdateQuestion}
        question={editQuestion}
        isLoadingQuestion={isLoadingEditQuestion}
        userRole={userRole!}
        isLoadingAction={creatingRequest || updatingQuestion}
        mode="edit"
      />

      <div
        className={`min-h-[90vh] ${
          view === "table"
            ? "rounded-2xl border border-gray-200/60 dark:border-white/[0.06] bg-white dark:bg-[#111] shadow-[0_1px_2px_rgba(16,24,40,0.04),0_8px_24px_-6px_rgba(16,24,40,0.08)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.4),0_10px_28px_-8px_rgba(0,0,0,0.6)]"
            : "rounded-lg bg-card"
        }`}
      >
        <div className="hidden md:block">
          {view === "table" ? (
            <ScrollArea className="w-full whitespace-nowrap">
              <Table 
                containerClassName="overflow-hidden"
                className="min-w-[800px] table-auto"
              >
              <TableHeader className="bg-card sticky top-0 z-10">
                <TableRow>
                  {visibleColumns.sl_No && (
                    <TableHead
                      className="text-center"
                      onClick={() => onSort?.("slno")}
                    >
                      {selectedQuestionIds.length > 0 ? (
                        <div className="flex justify-center">
                          <Checkbox
                            checked={
                              allVisibleSelected
                                ? true
                                : someVisibleSelected
                                  ? "indeterminate"
                                  : false
                            }
                            onCheckedChange={handleSelectAll}
                            aria-label="Select all questions"
                          />
                        </div>
                      ) : (
                        <span className="cursor-pointer select-none">
                          Sl.No
                        </span>
                      )}
                    </TableHead>
                  )}
                  {visibleColumns.question && (
                    <TableHead className="w-[25%] text-center">
                      <button
                        onClick={() => onSort?.("question")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        Question
                        {sort === "question_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "question_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  )}
                  {/* {visibleColumns.priority && (
                    <TableHead className="text-center">
                      <button
                        onClick={() => onSort?.("priority")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        Priority
                        {sort === "priority_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "priority_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  )} */}
                  {visibleColumns.state && (
                    <TableHead className="text-center">
                      <button
                        onClick={() => onSort?.("state")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        State
                        {sort === "state_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "state_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  )}
                  {visibleColumns.crop && (
                    <TableHead className="text-center">
                      <button
                        onClick={() => onSort?.("crop")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        Crop
                        {sort === "crop_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "crop_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  )}
                  {visibleColumns.domain && (
                    <TableHead className="text-center">
                      <button
                        onClick={() => onSort?.("domain")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        Domain
                        {sort === "domain_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "domain_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  )}
                  {/* {visibleColumns.source && (
                    <TableHead className="text-center">Source</TableHead>
                  )} */}
                  {visibleColumns.status && (
                    <TableHead className="text-center">
                      <button
                        onClick={() => onSort?.("status")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        Status
                        {sort === "status_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "status_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  )}
                  {visibleColumns.answers && (
                    <TableHead className="text-center">
                      <button
                        onClick={() => onSort?.("answers")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        Answers
                        {sort === "answers_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "answers_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  )}
                  {visibleColumns.review_level && (
                    <TableHead className="text-center">
                      <button
                        onClick={() => onSort?.("review_level")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        Review Level
                        {sort === "review_level_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "review_level_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  )}
                  {!showClosedAt && visibleColumns.created ? (
                    <TableHead className="text-center">
                      <button
                        onClick={() => onSort?.("created")}
                        className="flex items-center gap-1 mx-auto select-none"
                      >
                        Created
                        {sort === "created_asc" && (
                          <span className="text-sm font-medium">↑</span>
                        )}
                        {sort === "created_desc" && (
                          <span className="text-sm font-medium">↓</span>
                        )}
                      </button>
                    </TableHead>
                  ) : null}
                  {showClosedAt && visibleColumns.closed ? (
                    <TableHead className="text-center">Closed</TableHead>
                  ) : null}

                  {/* <TableHead className="text-center">Action</TableHead> */}
                </TableRow>
              </TableHeader>

              <TableBody>
                {isLoading && (!items || items.length === 0) ? (
                  <TableRow>
                    <TableCell colSpan={11} className="text-center py-10 ">
                      <Loader2 className="animate-spin w-6 h-6 mx-auto text-primary" />
                    </TableCell>
                  </TableRow>
                ) : items?.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={11}
                      rowSpan={10}
                      className="text-center py-10 text-muted-foreground"
                    >
                      No questions found
                    </TableCell>
                  </TableRow>
                ) : (
                  items?.map((q, idx) => (
                    <QuestionRow
                      key={q._id}
                      currentPage={currentPage}
                      deletingQuestion={deletingQuestion}
                      handleDelete={handleDelete}
                      idx={idx}
                      onViewMore={onViewMore}
                      q={q}
                      uploadedQuestionsCount={uploadedQuestionsCount}
                      isBulkUpload={isBulkUpload}
                      limit={limit}
                      setUpdatedData={setUpdatedData}
                      updateQuestion={handleUpdateQuestion}
                      setEditOpen={setEditOpen}
                      setQuestionIdToDelete={setQuestionIdToDelete}
                      setSelectedQuestion={setSelectedQuestion}
                      totalPages={totalPages}
                      updatingQuestion={updatingQuestion}
                      userRole={userRole!}
                      handleQuestionsSelection={handleQuestionsSelection}
                      isSelected={
                        !!q._id && selectedQuestionIds.includes(q._id)
                      }
                      setIsSelectionModeOn={setIsSelectionModeOn}
                      selectedQuestionIds={selectedQuestionIds}
                      showClosedAt={showClosedAt}
                      isLoading={isLoading}
                      isDedicatedView={isDedicatedView}
                    />
                  ))
                )}
              </TableBody>
            </Table>
            <ScrollBar orientation="horizontal" />
          </ScrollArea>
          ) : isLoading && (!items || items.length === 0) ? (
            <div className="text-center py-10">
              <Loader2 className="animate-spin w-6 h-6 mx-auto text-primary" />
            </div>
          ) : items?.length === 0 ? (
            <p className="text-center py-10 text-muted-foreground">
              No questions found
            </p>
          ) : (
            <>
              {isSelectionModeOn && (
                <div className="w-full flex items-center justify-between px-4 py-2 bg-green-50 dark:bg-[#1a1a1a] dark:border-gray-800 dark:hover:border-gray-600 dark:shadow-none  border border-green-100 rounded-lg shadow-sm transition-all duration-200 mb-3">
                  <div className="flex items-center gap-3">
                    <Checkbox
                      checked={
                        allVisibleSelected
                          ? true
                          : someVisibleSelected
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={handleSelectAll}
                      aria-label="Select all questions"
                      className="w-5 h-5 rounded border transition-all duration-200 
        data-[state=checked]:bg-green-600
        data-[state=checked]:border-green-600
        data-[state=unchecked]:bg-white
        data-[state=unchecked]:border-gray-300
        data-[state=checked]:text-white
        "
                    />

                    <span className="text-sm font-semibold text-green-800 dark:text-gray-200">
                      Select All Questions
                    </span>
                  </div>

                  {selectedQuestionIds && selectedQuestionIds.length > 0 && (
                    <span className="text-sm font-medium text-green-700 dark:text-gray-200">
                      {selectedQuestionIds.length} selected
                    </span>
                  )}
                </div>
              )}
              <div className={`grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(400px,1fr))] pb-3 ${isLoading ? "opacity-50 pointer-events-none transition-opacity duration-200" : "transition-opacity duration-200"}`}>
                {items?.map((q, idx) => (
                  <QuestionsCard
                    currentPage={currentPage}
                    deletingQuestion={deletingQuestion}
                    handleDelete={handleDelete}
                    idx={idx}
                    onViewMore={onViewMore}
                    q={q}
                    uploadedQuestionsCount={uploadedQuestionsCount}
                    isBulkUpload={isBulkUpload}
                    limit={limit}
                    setUpdatedData={setUpdatedData}
                    updateQuestion={handleUpdateQuestion}
                    setEditOpen={setEditOpen}
                    setQuestionIdToDelete={setQuestionIdToDelete}
                    setSelectedQuestion={setSelectedQuestion}
                    totalPages={totalPages}
                    updatingQuestion={updatingQuestion}
                    userRole={userRole!}
                    key={q._id}
                    handleQuestionsSelection={handleQuestionsSelection}
                    isSelected={!!q._id && selectedQuestionIds.includes(q._id)}
                    setIsSelectionModeOn={setIsSelectionModeOn}
                    isSelectionModeOn={isSelectionModeOn}
                    selectedQuestionIds={selectedQuestionIds}
                    showClosedAt={showClosedAt}
                  />
                ))}
              </div>
            </>
          )}
        </div>

        <div className="md:hidden space-y-4 p-3">
          {isLoading && (!items || items.length === 0) ? (
            <div className="text-center py-10">
              <Loader2 className="animate-spin w-6 h-6 mx-auto text-primary" />
            </div>
          ) : items?.length === 0 ? (
            <p className="text-center py-10 text-muted-foreground">
              No questions found
            </p>
          ) : (
            <div className={isLoading ? "opacity-50 pointer-events-none transition-opacity duration-200" : "transition-opacity duration-200"}>
              {items?.map((q, idx) => (
              <MobileQuestionCard
                currentPage={currentPage}
                deletingQuestion={deletingQuestion}
                handleDelete={handleDelete}
                idx={idx}
                onViewMore={onViewMore}
                q={q}
                uploadedQuestionsCount={uploadedQuestionsCount}
                isBulkUpload={isBulkUpload}
                limit={limit}
                setUpdatedData={setUpdatedData}
                updateQuestion={handleUpdateQuestion}
                setEditOpen={setEditOpen}
                setQuestionIdToDelete={setQuestionIdToDelete}
                setSelectedQuestion={setSelectedQuestion}
                totalPages={totalPages}
                updatingQuestion={updatingQuestion}
                userRole={userRole!}
                key={q._id}
                showClosedAt={showClosedAt}
              />
              ))}
            </div>
          )}
        </div>
      </div>

      <Pagination
        currentPage={currentPage}
        totalPages={totalPages}
        onPageChange={(page) => setCurrentPage(page)}
        limit={limit}
        onLimitChange={setLimit}
      />
    </div>
  );
};
