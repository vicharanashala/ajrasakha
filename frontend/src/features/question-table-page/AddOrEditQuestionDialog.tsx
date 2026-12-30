import type {
  IDetailedQuestion,
  QuestionPriority,
  QuestionStatus,
  UserRole,
} from "@/types";
import {
  useEffect,
  useState,
  useRef,
} from "react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/atoms/dialog";
import {
  AlertCircle,
  Check,
  CheckCircle,
  ChevronsUpDown,
  File,
  Flag,
  FlagTriangleRight,
  Info,
  Loader2,
  MessageSquareText,
  PencilLine,
  Plus,
  PlusCircle,
  Save,
  Upload,
  X,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/atoms/tooltip";
import { Button } from "../../components/atoms/button";
import { Textarea } from "../../components/atoms/textarea";
import { ScrollArea } from "../../components/atoms/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/atoms/select";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../../components/atoms/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../components/atoms/popover";
import { Separator } from "../../components/atoms/separator";
import { Input } from "../../components/atoms/input";
import { CROPS, pae_domains, SEASONS} from "../../components/MetaData";
import { useGetNormalisedCrops } from "@/hooks/api/crop/useGetNormalisedCrops";
import { Label } from "@/components/atoms/label";
import { Switch } from "@/components/atoms/switch";
import { Checkbox } from "@/components/atoms/checkbox";
import { BulkUploadAllocationModal } from "./BulkUploadAllocationModal";
import { toast } from "@/shared/components/toast";
import { 
  useGetStates, 
  useGetDistricts
} from "@/hooks/api/location/useLocations";
const DOMAINS=pae_domains




interface AddOrEditQuestionDialogProps {
  open: boolean;
  setOpen: (open: boolean) => void;
  updatedData: IDetailedQuestion | null;
  setUpdatedData: React.Dispatch<
    React.SetStateAction<IDetailedQuestion | null>
  >;
  onSave?: (
    mode: "add" | "edit",
    entityId?: string,
    flagReason?: string,
    status?: QuestionStatus,
    formData?: FormData
  ) => void;
  question?: IDetailedQuestion | null;
  /** True while the question being edited is still loading from the server. */
  isLoadingQuestion?: boolean;
  userRole: UserRole;
  isLoadingAction: boolean;
  mode: "add" | "edit";
  validationErrors?: AddQuestionValidationErrors;
  onFieldValidatedChange?: (field: AddQuestionField) => void;
  defaultIsTrainingQuestion?: boolean;
}

export type AddQuestionField =
  | "question"
  | "priority"
  | "state"
  | "district"
  | "crop"
  | "season"
  | "domain";

export type AddQuestionValidationErrors = Partial<
  Record<AddQuestionField, string>
>;

type DetailField = keyof NonNullable<IDetailedQuestion["details"]>;
const OPTIONS: Partial<Record<DetailField, string[]>> = {
  crop: CROPS,
  season: SEASONS,
  domain: DOMAINS,
};

// ── Crop Select with DB data — shows crop names only ──
const CropSelect = ({
  value,
  onValueChange,
  hasError,
  invalidFieldClass,
  placeholder,
  onNormalisedCropResolved,
}: {
  value?: string;
  onValueChange: (val: string) => void;
  hasError: boolean;
  invalidFieldClass: string;
  placeholder?: string;
  onNormalisedCropResolved?: (canonicalName: string) => void;
}) => {
  const { data: cropsData, isLoading } = useGetNormalisedCrops();
  const dbCrops = cropsData?.crops || [];
  const useDbCrops = dbCrops.length > 0;

  const cropNames = dbCrops.map((c) => c.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const normalizedVal = value?.trim().toLowerCase();
  const isKnown = normalizedVal ? cropNames.some((n) => n.toLowerCase() === normalizedVal) : false;

  const handleChange = (selectedValue: string) => {
    onValueChange(selectedValue);
    if (onNormalisedCropResolved) {
      onNormalisedCropResolved(selectedValue);
    }
  };

  const [pickerOpen, setPickerOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = value?.trim() || "";
  // Current value first if it isn't a known crop (legacy data), then the full list.
  const options = [
    ...(!isKnown && selected ? [selected] : []),
    ...(useDbCrops ? cropNames : CROPS),
  ];

  return (
    <Popover open={pickerOpen} onOpenChange={setPickerOpen} modal>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={pickerOpen}
          className={`w-full justify-between font-normal ${hasError ? invalidFieldClass : ""}`}
        >
          <span className={`truncate capitalize ${selected ? "" : "text-muted-foreground"}`}>
            {selected || (isLoading ? "Loading crops..." : (placeholder ?? "Select crop"))}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      {/* modal: inside the parent Dialog, a non-modal popover can't be wheel-scrolled (scroll lock) */}
      <PopoverContent
        className="p-0 w-[var(--radix-popover-trigger-width)]"
        align="start"
      >
        <Command>
          <CommandInput
            placeholder="Search crop..."
            onValueChange={() => listRef.current?.scrollTo({ top: 0 })}
          />
          <CommandList ref={listRef}>
            <CommandEmpty>No crop found.</CommandEmpty>
            <CommandGroup>
              {options.map((name) => (
                <CommandItem
                  key={name}
                  value={name}
                  onSelect={() => {
                    handleChange(name);
                    setPickerOpen(false);
                  }}
                >
                  <Check className={`mr-2 h-4 w-4 ${selected.toLowerCase() === name.toLowerCase() ? "opacity-100" : "opacity-0"}`} />
                  <span className="capitalize">{name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};

export const AddOrEditQuestionDialog = ({
  open,
  setOpen,
  updatedData,
  setUpdatedData,
  onSave,
  question,
  isLoadingQuestion = false,
  userRole,
  isLoadingAction,
  mode,
  validationErrors,
  onFieldValidatedChange,
  defaultIsTrainingQuestion = false,
}: AddOrEditQuestionDialogProps) => {
  const [flagReason, setFlagReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadMode, setUploadMode] = useState<"single" | "bulk">("single");
  const [isDragging, setIsDragging] = useState(false);

  const [isRequiredAiInitialAnswer, setIsRequiredAiInitialAnswer] = useState(false);
  const [isOutreachQuestion, setIsOutreachQuestion] = useState(false);
  const [isAllocationModalOpen, setIsAllocationModalOpen] = useState(false);

  const invalidFieldClass =
    "border-red-500 dark:border-red-400 focus-visible:ring-red-500/60";

  const { data: states = [] } = useGetStates();
  const selectedStateCode = states.find(
    (state) => state.stateNameEnglish === updatedData?.details?.state
  )?.stateCode;
  const { data: districts = [] } = useGetDistricts(selectedStateCode);
  const districtNames = districts.map((district) => district.districtNameEnglish);

  useEffect(() => {
    if (mode === "edit") {
      // Clear the previous question's data while the next one is still loading.
      setUpdatedData(question ?? null);
    } else if (mode === "add") {
      setUpdatedData({
        question: "",
        context: "",
        priority: "medium",
        status: "open",
        source: "AGRI_EXPERT",
        details: {
          state: "",
          district: "",
          crop: "",
          season: "",
          domain: [] as string[],
        },
        isTrainingQuestion: defaultIsTrainingQuestion,
      } as IDetailedQuestion);
      // Reset upload mode and file when dialog opens in add mode
      setUploadMode("single");
      setFile(null);
    }
  }, [question, mode, open]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-2xl h-[95vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {mode === "add" ? (
              <>
                <PlusCircle
                  className="h-5 w-5 text-green-500"
                  aria-hidden="true"
                />
                <span>Add New Question</span>
              </>
            ) : userRole === "expert" ? (
              <>
                <AlertCircle
                  className="h-5 w-5 text-destructive"
                  aria-hidden="true"
                />
                <span>Raise Flag & Suggest Edit</span>
              </>
            ) : (
              <>
                <PencilLine
                  className="h-5 w-5 text-blue-500"
                  aria-hidden="true"
                />
                <span>Edit Question</span>
              </>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col h-[450px]">
          {mode === "add" && (
            <div className="px-2 pt-2 flex-shrink-0">
              <div className="flex bg-muted rounded-lg p-1 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setUploadMode("single");
                    setFile(null);
                  }}
                  className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-all ${uploadMode === "single"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                    }`}
                >
                  <Plus className="h-4 w-4" />
                  Single Question
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUploadMode("bulk");
                    setUpdatedData((prev) =>
                      prev
                        ? {
                          ...prev,
                          question: "",
                          context: "",
                          aiInitialAnswer: "",
                          details: {
                            state: "",
                            district: "",
                            crop: "",
                            season: "",
                            domain: [],
                          },
                        }
                        : prev
                    );
                  }}
                  className={`relative flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition-all ${uploadMode === "bulk"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                    }`}
                >
                  <Upload className="h-4 w-4" />

                  Bulk Upload
                </button>
              </div>
            </div>
          )}

          {mode === "edit" && !question ? (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-sm text-muted-foreground"
            >
              {isLoadingQuestion ? (
                <>
                  <Loader2
                    className="h-6 w-6 animate-spin text-primary"
                    aria-hidden="true"
                  />
                  <span>Loading question details...</span>
                </>
              ) : (
                <>
                  <AlertCircle
                    className="h-6 w-6 text-destructive"
                    aria-hidden="true"
                  />
                  <span>
                    Could not load this question. Close the dialog and try again.
                  </span>
                </>
              )}
            </div>
          ) : uploadMode === "bulk" && mode === "add" ? (
            // Bulk Upload Mode
            <div className="flex-1 overflow-y-auto p-4">

              {!file ? (
                <ScrollArea className="h-full w-full pr-3">
                  <div className="flex flex-col items-center justify-center min-h-full space-y-4">
                    {/* Drag & Drop Upload Zone */}
                    <div className="w-full">
                      <input
                        type="file"
                        id="bulk-upload"
                        accept=".json,.csv,.xls,.xlsx,application/json,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                        className="hidden"
                        onChange={(e) => {
                          const selected = e.target.files?.[0];
                          if (!selected) return;

                          setError(null);
                          const allowedTypes = [
                            "application/json",
                            "text/csv",
                            "application/vnd.ms-excel",
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                          ];
                          const allowedExtensions = [".json", ".csv", ".xls", ".xlsx"];
                          const hasAllowedExtension = allowedExtensions.some(ext =>
                            selected.name.toLowerCase().endsWith(ext)
                          );

                          if (!allowedTypes.includes(selected.type) && !hasAllowedExtension) {
                            setError("Only JSON, CSV, and Excel files are allowed.");
                            setFile(null);
                            setTimeout(() => setError(null), 3000);
                            return;
                          }

                          const maxSize = 5 * 1024 * 1024;
                          if (selected.size > maxSize) {
                            setError("File size must be less than 5MB.");
                            setFile(null);
                            setTimeout(() => setError(null), 3000);
                            return;
                          }

                          setFile(selected);
                        }}
                      />
                      <div
                        className={`border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${isDragging
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-primary/50"
                          }`}
                        onDrop={(e) => {
                          e.preventDefault();
                          setIsDragging(false);
                          const droppedFile = e.dataTransfer.files?.[0];
                          if (!droppedFile) return;

                          setError(null);
                          const allowedTypes = [
                            "application/json",
                            "text/csv",
                            "application/vnd.ms-excel",
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                          ];
                          const allowedExtensions = [".json", ".csv", ".xls", ".xlsx"];
                          const hasAllowedExtension = allowedExtensions.some(ext =>
                            droppedFile.name.toLowerCase().endsWith(ext)
                          );

                          if (!allowedTypes.includes(droppedFile.type) && !hasAllowedExtension) {
                            setError("Only JSON, CSV, and Excel files are allowed.");
                            setTimeout(() => setError(null), 3000);
                            return;
                          }

                          const maxSize = 5 * 1024 * 1024;
                          if (droppedFile.size > maxSize) {
                            setError("File size must be less than 5MB.");
                            setTimeout(() => setError(null), 3000);
                            return;
                          }

                          setFile(droppedFile);
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setIsDragging(true);
                        }}
                        onDragLeave={() => setIsDragging(false)}
                        onClick={() => document.getElementById("bulk-upload")?.click()}
                      >
                        <div className="space-y-3">
                          <Upload className="mx-auto h-10 w-10 text-muted-foreground" />
                          <p className="text-sm text-foreground font-medium">
                            Click to upload <span className="text-muted-foreground font-normal">or drag and drop</span>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            JSON, CSV, or Excel file (max 5MB)
                          </p>
                        </div>
                      </div>
                      {error && (
                        <p className="text-red-500 text-sm text-center mt-2">{error}</p>
                      )}
                    </div>

                    {/* Download Sample Button */}
                    <TooltipProvider>
                      <Tooltip delayDuration={700}>
                        <TooltipTrigger asChild>
                          <Button
                            variant="secondary"
                            onClick={() => {
                              const link = document.createElement("a");
                              link.href = "/templates/sample_bulk_question_file.json.xlsx";
                              link.download = "sample_bulk_question_file.xlsx";
                              document.body.appendChild(link);
                              link.click();
                              document.body.removeChild(link);
                            }}
                            className="w-full"
                          >
                            <File className="mr-2 h-4 w-4" />
                            Download Sample Excel Template
                          </Button>
                        </TooltipTrigger>

                        <TooltipContent side="top" className="max-w-xs text-sm">
                          <div className="space-y-2">
                            <p className="font-medium">File Format:</p>
                            <ul className="list-disc list-inside space-y-1">
                              <li>First row should contain column headers</li>
                              <li>
                                Required columns: question, priority, state, district, crop, season, domain, aiInitialAnswer
                              </li>
                              <li>Duplicate questions will be automatically skipped</li>
                            </ul>
                          </div>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>

                    <TooltipProvider>
                      <div className="w-full space-y-4 border rounded-lg p-4 bg-muted/30 relative">
                        <p className="text-sm font-medium text-foreground">Upload Options</p>

                        {/* AI Initial Answer */}
                        <div className="flex items-center justify-between">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <div className="space-y-0.5 cursor-help">
                                <Label>Require AI Initial Answer</Label>
                                <p className="text-xs text-muted-foreground">
                                  Enforce aiInitialAnswer field in upload
                                </p>
                              </div>
                            </TooltipTrigger>

                            <TooltipContent side="top" className="max-w-xs text-sm">
                              If enabled, an LLM-generated answer will be attached as the initial answer for each question.
                            </TooltipContent>
                          </Tooltip>

                          <Switch
                            checked={isRequiredAiInitialAnswer}
                            onCheckedChange={(value) => {
                              if (isOutreachQuestion && !value) {
                                toast.warning("AI Initial Answer is required for Outreach questions");
                                return;
                              }

                              setIsRequiredAiInitialAnswer(value);
                            }}
                          />
                        </div>

                        {/* Outreach Questions */}
                        <div className="flex items-center justify-between">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <div className="space-y-0.5 cursor-help">
                                <Label>Outreach Questions</Label>
                                <p className="text-xs text-muted-foreground">
                                  Mark uploaded questions as outreach
                                </p>
                              </div>
                            </TooltipTrigger>

                            <TooltipContent side="top" className="max-w-xs text-sm">
                              If enabled, all uploaded questions will have their status set to "OUTREACH".
                            </TooltipContent>
                          </Tooltip>

                          {/* <Switch
                            checked={isOutreachQuestion}
                            onCheckedChange={setIsOutreachQuestion}
                          /> */}

                          <Switch
                            checked={isOutreachQuestion}
                            onCheckedChange={(value) => {
                              setIsOutreachQuestion(value);

                              if (value) {
                                setIsRequiredAiInitialAnswer(true);
                              }
                            }}
                          />
                        </div>
                      </div>
                    </TooltipProvider>
                  </div>
                </ScrollArea>

              ) : (
                <div className="flex items-center justify-center h-full">
                  <div className="relative w-full max-w-md">
                    <div className="absolute -top-3 -right-3 w-10 h-10 rounded-full border-4 border-background flex items-center justify-center bg-green-600 z-10">
                      <Check className="h-5 w-5 text-white" />
                    </div>
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <div className="absolute top-0 left-0 w-10 h-10 rounded-full  flex items-center justify-center  z-10 cursor-pointer transition-colors">
                            <Info className="h-5 w-5 text-white" />
                          </div>
                        </TooltipTrigger>
                        <TooltipContent
                          side="bottom"
                          align="start"
                          className="max-w-xs text-sm"
                        >
                          Before submitting the JSON file, ensure all required
                          fields are present. Any question already existing in the
                          database will be skipped automatically.
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                    <div className="relative overflow-hidden rounded-xl border-2 border-border bg-card shadow-lg transition-all hover:shadow-xl">

                      <div className="absolute inset-0 bg-gradient-to-br from-primary/5 to-accent/5 opacity-50" />
                      <div className="relative p-8 space-y-6">
                        <div className="flex justify-center">
                          <div className="relative">
                            <div className="absolute inset-0 bg-primary/20 rounded-full blur-xl" />
                            <div className="relative w-20 h-20 rounded-full border-2 border-border bg-background flex items-center justify-center">
                              <File className="h-10 w-10 text-primary" />
                            </div>
                          </div>
                        </div>

                        <div className="text-center space-y-2">
                          <p className="text-lg font-semibold text-foreground truncate px-4">
                            {file.name}
                          </p>
                          <p className="text-sm text-muted-foreground">
                            {(file.size / 1024).toFixed(2)} KB
                          </p>

                          <div className="flex flex-wrap justify-center gap-2">
                            <span
                              className={`px-3 py-1 text-xs rounded-full border ${isRequiredAiInitialAnswer
                                ? "bg-primary/10 text-primary border-primary/20"
                                : "bg-muted text-muted-foreground border-border"
                                }`}
                            >
                              AI Initial Answer: {isRequiredAiInitialAnswer ? "Required" : "Disabled"}
                            </span>

                            <span
                              className={`px-3 py-1 text-xs rounded-full border ${isOutreachQuestion
                                ? "bg-primary/10 text-primary border-primary/20"
                                : "bg-muted text-muted-foreground border-border"
                                }`}
                            >
                              Outreach: {isOutreachQuestion ? "Yes" : "No"}
                            </span>
                          </div>
                        </div>
                        <div className="flex justify-center">
                          <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium border border-border bg-background">
                            {file.name.split(".").pop()?.toUpperCase() || "FILE"}
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setFile(null)}
                          className="w-full border-destructive/30 text-destructive hover:bg-destructive/10"
                        >
                          <X className="h-4 w-4 mr-2" />
                          Remove File
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}



            </div>
          ) : file && uploadMode === "single" ? (
            // File preview for single mode (rare case)
            <div className="flex-1 overflow-y-auto flex items-center justify-center p-4">
              <div className="relative w-full max-w-md">
                <div className="absolute -top-3 -right-3 w-10 h-10 rounded-full border-4 border-background flex items-center justify-center bg-green-600 z-10">
                  <Check className="h-5 w-5 text-white" />
                </div>
                <div className="relative overflow-hidden rounded-xl border-2 border-border bg-card shadow-lg">
                  <div className="absolute inset-0 bg-gradient-to-br from-primary/5 to-accent/5 opacity-50" />
                  <div className="relative p-8 space-y-6">
                    <div className="flex justify-center">
                      <div className="relative">
                        <div className="absolute inset-0 bg-primary/20 rounded-full blur-xl" />
                        <div className="relative w-20 h-20 rounded-full border-2 border-border bg-background flex items-center justify-center">
                          <File className="h-10 w-10 text-primary" />
                        </div>
                      </div>
                    </div>
                    <div className="text-center space-y-2">
                      <p className="text-lg font-semibold text-foreground truncate px-4">
                        {file.name}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {(file.size / 1024).toFixed(2)} KB
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setFile(null)}
                      className="w-full border-destructive/30 text-destructive hover:bg-destructive/10"
                    >
                      <X className="h-4 w-4 mr-2" />
                      Remove
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            // Single Question Form
            <ScrollArea className="flex-1 pr-4">
              <div className="grid gap-4 p-2 pb-4">
                <div className="flex flex-col gap-4">
                  <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                    <MessageSquareText className="h-4 w-4" aria-hidden="true" />
                    <label>Question Text*</label>
                  </div>
                  <Textarea
                    placeholder="Enter question text"
                    value={updatedData?.question || ""}
                    onChange={(e) => {
                      onFieldValidatedChange?.("question");
                      setUpdatedData((prev) =>
                        prev ? { ...prev, question: e.target.value } : prev
                      );
                    }}
                    className={
                      mode === "add" && validationErrors?.question
                        ? invalidFieldClass
                        : undefined
                    }
                    rows={3}
                  />
                  {mode === "add" && validationErrors?.question && (
                    <p className="text-sm font-medium text-red-600 dark:text-red-300 mt-1">
                      {validationErrors.question}
                    </p>
                  )}

                  <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                    <Info className="h-4 w-4" aria-hidden="true" />
                    <label>Context   (optional)</label>
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Info className="h-4 w-4 text-amber-500 cursor-pointer" />
                        </TooltipTrigger>
                        <TooltipContent side="right" className="max-w-xs">
                          <p>Adding clear context improves question quality and helps experts respond faster.</p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>

                  <Textarea
                    placeholder="Mention the context for this question..."
                    value={updatedData?.context || ""}
                    onChange={(e) =>
                      setUpdatedData((prev) =>
                        prev ? { ...prev, context: e.target.value } : prev
                      )
                    }
                    className="h-32 resize-none overflow-y-auto"
                  />

                  <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                    <Info className="h-4 w-4" aria-hidden="true" />
                    <label>AI Initial Answer   (optional)</label>
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Info className="h-4 w-4 text-amber-500 cursor-pointer" />
                        </TooltipTrigger>
                        <TooltipContent side="right" className="max-w-xs">
                          <p>Adding AI-generated response helps experts understand the question better.</p>
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>

                  <Textarea
                    placeholder="Mention the AI-generated response alongside the question for better context..."
                    value={updatedData?.aiInitialAnswer || ""}
                    onChange={(e) =>
                      setUpdatedData((prev) =>
                        prev ? { ...prev, aiInitialAnswer: e.target.value } : prev
                      )
                    }
                    className="h-32 resize-none overflow-y-auto"
                  />

                  <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                    <FlagTriangleRight className="h-4 w-4" aria-hidden="true" />
                    <label>Priority*</label>
                  </div>
                  <Select
                    value={updatedData?.priority || "medium"}
                    onValueChange={(v) => {
                      onFieldValidatedChange?.("priority");
                      setUpdatedData((prev) =>
                        prev
                          ? { ...prev, priority: v as QuestionPriority }
                          : prev
                      );
                    }}
                  >
                    <SelectTrigger
                      className={`w-full ${mode === "add" && validationErrors?.priority
                        ? invalidFieldClass
                        : ""
                        }`}
                    >
                      <SelectValue placeholder="Select priority" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="critical">Critical</SelectItem>
                    </SelectContent>
                  </Select>
                  {mode === "add" && validationErrors?.priority && (
                    <p className="text-sm font-medium text-red-600 dark:text-red-300 mt-1">
                      {validationErrors.priority}
                    </p>
                  )}
                  {userRole !== "expert" &&
                    (mode === "add" || (mode === "edit" && question?.status !== "closed")) && (
                      <>
                        <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                          <CheckCircle className="h-4 w-4" aria-hidden="true" />
                          <label>Status*</label>
                        </div>
                        <Select
                          value={updatedData?.status || question?.status || "open"}
                          onValueChange={(v) =>
                            setUpdatedData((prev) =>
                              prev
                                ? { ...prev, status: v as QuestionStatus }
                                : prev
                            )
                          }
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="Select status" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="open">Open</SelectItem>
                            <SelectItem value="in-review">In review</SelectItem>
                            <SelectItem value="delayed">Delayed</SelectItem>
                            <SelectItem value="duplicate">Duplicate</SelectItem>
                            <SelectItem value="dynamic">Dynamic</SelectItem>
                            <SelectItem value="closed">Closed</SelectItem>
                          </SelectContent>
                        </Select>
                      </>
                    )}

                  {(
                    [
                      "state",
                      "district",
                    ] as DetailField[]
                  ).map((field) => {
                    const fieldOptions =
                      field === "state"
                        ? states.map((state) => state.stateNameEnglish)
                        : field === "district"
                          ? districtNames
                          : OPTIONS[field];
                    const rawFieldValue = updatedData?.details?.[field];
                    const stringValue = Array.isArray(rawFieldValue)
                      ? rawFieldValue[0]
                      : rawFieldValue;
                    const safeValue =
                      typeof stringValue === "string" ? stringValue.trim() : "";

                    return (
                      <div key={field} className="flex flex-col gap-2">
                        <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                          <label>
                            {field.charAt(0).toUpperCase() + field.slice(1)}*
                          </label>
                        </div>
                        {fieldOptions ? (
                          <Select
                            value={
                              safeValue
                                ? fieldOptions.find(
                                    (o) => o.toLowerCase() === safeValue.toLowerCase()
                                  ) ?? safeValue
                                : undefined
                            }
                            onValueChange={(val) => {
                              onFieldValidatedChange?.(field as AddQuestionField);
                              setUpdatedData((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      details: {
                                        ...prev.details,
                                        [field]: val,
                                        ...(field === "state" ? { district: "" } : {}),
                                      },
                                    }
                                  : prev
                              );
                            }}
                          >
                            <SelectTrigger
                              className={`w-full ${
                                mode === "add" && validationErrors?.[field as AddQuestionField]
                                  ? invalidFieldClass
                                  : ""
                              }`}
                            >
                              <SelectValue placeholder={`Select ${field}`} />
                            </SelectTrigger>

                            <SelectContent>
                              {fieldOptions.map((option) => (
                                <SelectItem key={option} value={option}>
                                  {option}
                                </SelectItem>
                              ))}
                              {(() => {
                                const hasMatch =
                                  safeValue &&
                                  fieldOptions.some((o) => o.toLowerCase() === safeValue.toLowerCase());
                                return safeValue && !hasMatch ? (
                                  <SelectItem key={safeValue} value={safeValue}>
                                    {safeValue}
                                  </SelectItem>
                                ) : null;
                              })()}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Input
                            type="text"
                            value={safeValue}
                            onChange={(e) => {
                              onFieldValidatedChange?.(field as AddQuestionField);
                              setUpdatedData((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      details: {
                                        ...prev.details,
                                        district: e.target.value,
                                      },
                                    }
                                  : prev
                              );
                            }}
                            className={
                              mode === "add" && validationErrors?.district
                                ? invalidFieldClass
                                : undefined
                            }
                          />
                        )}
                        {mode === "add" && validationErrors?.[field as AddQuestionField] && (
                          <p className="text-sm font-medium text-red-600 dark:text-red-300 mt-1">
                            {validationErrors[field as AddQuestionField]}
                          </p>
                        )}
                      </div>
                    );
                  })}

                  {/* ── Crop (from DB) ── */}
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                      <label>Crop*</label>
                    </div>
                    <CropSelect
                      value={updatedData?.details?.crop}
                      onValueChange={(val) => {
                        onFieldValidatedChange?.("crop");
                        setUpdatedData((prev) =>
                          prev
                            ? {
                              ...prev,
                              details: {
                                ...prev.details,
                                crop: val,
                              },
                            }
                            : prev
                        );
                      }}
                      onNormalisedCropResolved={(canonicalName) => {
                        setUpdatedData((prev) =>
                          prev
                            ? {
                              ...prev,
                              details: {
                                ...prev.details,
                                normalised_crop: canonicalName,
                              },
                            }
                            : prev
                        );
                      }}
                      hasError={!!(mode === "add" && validationErrors?.crop)}
                      invalidFieldClass={invalidFieldClass}
                    />
                    {mode === "add" && validationErrors?.crop && (
                      <p className="text-sm font-medium text-red-600 dark:text-red-300 mt-1">
                        {validationErrors.crop}
                      </p>
                    )}
                  </div>

                  {/* ── Normalised Crop (auto-filled, read-only) ── */}
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                      <label>Normalised Crop</label>
                    </div>
                    <Input
                      type="text"
                      value={updatedData?.details?.normalised_crop || ""}
                      disabled
                      placeholder="Will auto-fill when crop is selected"
                      className="capitalize bg-gray-50 dark:bg-gray-800/50 text-gray-500 dark:text-gray-400 cursor-not-allowed"
                    />
                  </div>

                      {(
                        [
                          "season",
                          "domain",
                        ] as DetailField[]
                      ).map((field) => {
                        const rawFieldValue = updatedData?.details?.[field];
                        const fieldOptions = OPTIONS[field];

                        // 1. Determine if this field should be multi-select
                        const isMulti = field === "domain";

                        // 2. Safely parse the values into an array (for multi) or a string (for single)
                        const arrayValues = Array.isArray(rawFieldValue)
                          ? rawFieldValue
                          : (rawFieldValue ? [rawFieldValue] : []);
                        
                        // 3. Check if the maximum limit has been reached
                        const isMaxReached = isMulti && arrayValues.length >= 3;

                        const stringValue = typeof arrayValues[0] === "string" ? arrayValues[0].trim() : "";
                        const safeValue = stringValue;

                        return (
                          <div key={field} className="flex flex-col gap-2">
                            <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                              <label>
                                {field.charAt(0).toUpperCase() + field.slice(1)}*
                              </label>
                            </div>

                            {/* RENDER THE SELECT OR INPUT FIRST */}
                            {fieldOptions ? (
                              <Select
                                key={isMulti ? `multi-${field}-${arrayValues.length}` : `single-${field}`}
                                // FIX: Disable the select dropdown if the limit is reached
                                disabled={isMaxReached}
                                value={
                                  isMulti
                                    ? undefined
                                    : (safeValue
                                      ? fieldOptions.find(
                                        (o) => o.toLowerCase() === safeValue.toLowerCase()
                                      ) ?? safeValue
                                      : undefined)
                                }
                                onValueChange={(val) => {
                                  onFieldValidatedChange?.(field as AddQuestionField);
                                  setUpdatedData((prev) => {
                                    if (!prev) return prev;

                                    let newValue;
                                    if (isMulti) {
                                      newValue = arrayValues.includes(val)
                                        ? arrayValues
                                        : [...arrayValues, val];
                                    } else {
                                      newValue = val;
                                    }

                                    return {
                                      ...prev,
                                      details: {
                                        ...prev.details,
                                        [field]: newValue,
                                      },
                                    };
                                  });
                                }}
                              >
                                <SelectTrigger
                                  className={`w-full ${mode === "add" && validationErrors?.[field as AddQuestionField]
                                      ? invalidFieldClass
                                      : ""
                                    }`}
                                >
                                  {isMulti ? (
                                    <span className={arrayValues.length === 0 || isMaxReached ? "text-muted-foreground" : ""}>
                                      {/* FIX: Update the text dynamically based on the limit */}
                                      {isMaxReached
                                        ? `Maximum 3 ${field}s selected`
                                        : arrayValues.length > 0
                                          ? `Add another ${field}...`
                                          : `Select ${field}`}
                                    </span>
                                  ) : (
                                    <SelectValue placeholder={`Select ${field}`} />
                                  )}
                                </SelectTrigger>

                                <SelectContent>
                                  {fieldOptions
                                    .filter((option) => !isMulti || !arrayValues.includes(option))
                                    .map((option) => (
                                      <SelectItem key={option} value={option}>
                                        {option}
                                      </SelectItem>
                                    ))}

                                  {!isMulti && (() => {
                                    const hasMatch =
                                      safeValue &&
                                      fieldOptions.some((o) => o.toLowerCase() === safeValue.toLowerCase());
                                    return safeValue && !hasMatch ? (
                                      <SelectItem key={safeValue} value={safeValue}>
                                        {safeValue}
                                      </SelectItem>
                                    ) : null;
                                  })()}
                                </SelectContent>
                              </Select>
                            ) : (
                              <Input
                                type="text"
                                value={safeValue}
                                onChange={(e) => {
                                  onFieldValidatedChange?.(field as AddQuestionField);
                                  setUpdatedData((prev) =>
                                    prev
                                      ? {
                                        ...prev,
                                        details: {
                                          ...prev.details,
                                          [field]: isMulti ? [e.target.value] : e.target.value,
                                        },
                                      }
                                      : prev
                                  );
                                }}
                                className={
                                  mode === "add" && validationErrors?.[field as AddQuestionField]
                                    ? invalidFieldClass
                                    : undefined
                                }
                              />
                            )}

                            {/* MULTI-SELECT BADGES MOVED HERE: Below the input, with mt-1 for spacing */}
                            {isMulti && arrayValues.length > 0 && (
                              <div className="flex flex-wrap gap-2 mt-1">
                                {arrayValues.map((val) => (
                                  <div
                                    key={val}
                                    className="flex items-center gap-1 bg-secondary text-secondary-foreground border px-2 py-1 rounded-md text-xs"
                                  >
                                    <span>{val}</span>
                                    <button
                                      type="button"
                                      className="text-muted-foreground hover:text-destructive focus:outline-none ml-1"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        onFieldValidatedChange?.(field as AddQuestionField);
                                        setUpdatedData((prev) =>
                                          prev
                                            ? {
                                              ...prev,
                                              details: {
                                                ...prev.details,
                                                [field]: arrayValues.filter((item) => item !== val),
                                              },
                                            }
                                            : prev
                                        );
                                      }}
                                    >
                                      ✕
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Validation Errors */}
                            {mode === "add" && validationErrors?.[field as AddQuestionField] && (
                              <p className="text-sm font-medium text-red-600 dark:text-red-300 mt-1">
                                {validationErrors[field as AddQuestionField]}
                              </p>
                            )}
                          </div>
                        );
                      })}

                  <div className="flex items-center gap-2 mt-1">
                    <Checkbox
                      className="border-primary"
                      checked={Boolean(updatedData?.isTrainingQuestion)}
                      onCheckedChange={(checked) =>
                        setUpdatedData((prev) =>
                          prev
                            ? {
                                ...prev,
                                isTrainingQuestion: checked === true,
                              }
                            : prev
                        )
                      }
                    />
                    <Label className="text-sm font-medium">Training Question</Label>
                  </div>
                </div>

                {userRole !== "expert" && mode === "edit" && (
                  <>
                    <Separator className="my-4" />
                    <div className="flex items-center justify-between rounded-lg border p-4">
                      <div className="space-y-0.5 pr-4">
                        <Label>Test Question</Label>
                        <p className="text-xs text-muted-foreground">
                          When enabled, the question is marked as a test question
                          (isTesting) and auto-allocation is turned off. Disable to
                          remove it from testing and turn auto-allocation back on.
                        </p>
                      </div>
                      <Switch
                        checked={!!updatedData?.isTesting}
                        onCheckedChange={(value) =>
                          setUpdatedData((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  isTesting: value,
                                  isAutoAllocate: !value,
                                }
                              : prev
                          )
                        }
                      />
                    </div>
                  </>
                )}

                {userRole === "expert" && mode === "edit" && (
                  <>
                    <Separator className="my-4" />
                    <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                      <AlertCircle
                        className="h-4 w-4 text-destructive"
                        aria-hidden="true"
                      />
                      <label>Reason for Flagging*</label>
                    </div>
                    <div className="border rounded-md overflow-hidden">
                      <Textarea
                        placeholder="Enter your reason for flagging..."
                        value={flagReason}
                        onChange={(e) => setFlagReason(e.target.value)}
                        className="h-32 resize-none overflow-y-auto"
                      />
                    </div>
                  </>
                )}
              </div>
            </ScrollArea>
          )}
        </div>

        <DialogFooter className="flex justify-end gap-2">
          {mode === "add" ? (
            <>
              <Button variant="outline" onClick={() => setOpen(false)}>
                <X className="mr-2 h-4 w-4" aria-hidden="true" />
                Cancel
              </Button>

              {uploadMode === "bulk" ? (

                <Button
                  variant="default"
                  disabled={!file}
                  onClick={() => setIsAllocationModalOpen(true)}
                >
                  <Upload className="mr-2 h-4 w-4" aria-hidden="true" />
                  Upload Questions
                </Button>
              ) : (
                <Button
                  variant="default"
                  onClick={() => onSave?.("add")}
                  disabled={isLoadingAction || !updatedData?.question.trim()}
                >
                  <Save className="mr-2 h-4 w-4" aria-hidden="true" />
                  {isLoadingAction ? "Adding..." : "Add Question"}
                </Button>
              )}
            </>
          ) : userRole === "expert" ? (
            <Button
              variant="destructive"
              disabled={isLoadingAction || !question || !flagReason.trim()}
              onClick={() => {
                onSave?.("edit", question?._id!, flagReason);
              }}
            >
              <Flag className="mr-2 h-4 w-4" aria-hidden="true" />
              {isLoadingAction ? "Submitting..." : "Submit"}
            </Button>
          ) : (
            <Button
              variant="default"
              disabled={isLoadingAction || !updatedData?.question.trim()}
              onClick={() => {
                onSave?.("edit", question?._id!);
              }}
            >
              <Save className="mr-2 h-4 w-4" aria-hidden="true" />
              {isLoadingAction ? "Saving..." : "Save"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>

      <BulkUploadAllocationModal
        open={isAllocationModalOpen}
        onClose={() => setIsAllocationModalOpen(false)}
        isLoading={isLoadingAction}
        onConfirm={(mode, paeExpertId) => {
          if (file) {
            const formData = new FormData();
            formData.append("file", file);
            formData.append("isRequiredAiInitialAnswer", String(isRequiredAiInitialAnswer));
            formData.append("isOutreachQuestion", String(isOutreachQuestion));
            formData.append(
              "isTrainingQuestion",
              String(defaultIsTrainingQuestion || updatedData?.isTrainingQuestion === true),
            );
            formData.append("allocationMode", mode);
            if (paeExpertId) formData.append("paeExpertId", paeExpertId);
            onSave?.("add", undefined, undefined, undefined, formData);
            setFile(null);
            setIsAllocationModalOpen(false);
          }
        }}
      />
    </Dialog>
  );
};
