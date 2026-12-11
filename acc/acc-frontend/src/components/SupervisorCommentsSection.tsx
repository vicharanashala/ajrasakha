import { useState } from "react";
import { MessageSquare, Send, Loader2, ShieldCheck } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";
import { Badge } from "./atoms/badge";
import { Button } from "./atoms/button";
import { Textarea } from "./atoms/textarea";
import { plivoApi, type CallSupervisorComment } from "@/hooks/api/plivo/api";

interface SupervisorCommentsSectionProps {
  callUuid: string;
  comments?: CallSupervisorComment[];
  canComment?: boolean;
  highlightedCommentId?: string | null;
  onCommentsUpdated?: (comments: CallSupervisorComment[]) => void;
}

const formatCommentTimestamp = (value?: string | Date) => {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return format(parsed, "MMM d, yyyy HH:mm");
};

export const SupervisorCommentsSection = ({
  callUuid,
  comments = [],
  canComment = false,
  highlightedCommentId = null,
  onCommentsUpdated,
}: SupervisorCommentsSectionProps) => {
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (!trimmed || submitting) return;

    try {
      setSubmitting(true);
      const res = await plivoApi.addSupervisorComment(callUuid, trimmed);
      setDraft("");
      onCommentsUpdated?.(res.supervisorComments || []);
      const notifiedCount = res.comment?.notifiedUserIds?.length || 0;
      toast.success(
        notifiedCount > 0
          ? `Comment saved and ${notifiedCount} participant${notifiedCount > 1 ? "s" : ""} notified`
          : "Supervisor comment saved"
      );
    } catch (error: any) {
      toast.error(error?.message || "Failed to save supervisor comment");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      id={`supervisor-comments-${callUuid}`}
      className="bg-white dark:bg-zinc-900 rounded-xl p-3.5 border border-zinc-200/60 dark:border-zinc-800/60 shadow-sm space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-bold text-zinc-600 dark:text-zinc-300 uppercase tracking-wider flex items-center gap-2">
          <MessageSquare className="w-3.5 h-3.5 text-indigo-500" />
          <span>Supervisor Comments</span>
          <Badge className="text-[10px] bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25">
            {comments.length}
          </Badge>
        </div>
        <span className="text-[11px] text-zinc-400">
          {canComment ? "Visible to call participants" : "Read-only supervisor notes"}
        </span>
      </div>

      {comments.length === 0 ? (
        <div className="text-xs text-zinc-400 dark:text-zinc-500 italic py-1">
          No supervisor comments yet.
        </div>
      ) : (
        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
          {comments.map((entry) => {
            const isHighlighted =
              Boolean(highlightedCommentId) && entry.commentId === highlightedCommentId;
            return (
              <div
                key={entry.commentId}
                id={`supervisor-comment-${entry.commentId}`}
                className={`rounded-lg border p-2.5 text-xs transition-colors ${
                  isHighlighted
                    ? "bg-amber-50/90 dark:bg-amber-950/30 border-amber-400 dark:border-amber-600 ring-1 ring-amber-400/50"
                    : "bg-zinc-50/80 dark:bg-zinc-800/50 border-zinc-200/70 dark:border-zinc-800"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                  <div className="flex items-center gap-1.5 font-semibold text-zinc-800 dark:text-zinc-100">
                    <ShieldCheck className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <span>{entry.authorName || "Supervisor"}</span>
                    {entry.authorEmail && (
                      <span className="font-normal text-[11px] text-zinc-400">
                        ({entry.authorEmail})
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[11px] text-zinc-400">
                    {formatCommentTimestamp(entry.createdAt)}
                  </span>
                </div>
                <p className="text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">
                  {entry.comment}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {canComment && (
        <div className="pt-1 space-y-2 border-t border-zinc-100 dark:border-zinc-800">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="Add a supervisor comment for call participants... (Ctrl+Enter to send)"
            maxLength={2000}
            rows={2}
            disabled={submitting}
            className="text-xs resize-none bg-zinc-50/60 dark:bg-zinc-950/40"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-zinc-400">
              {draft.trim().length}/2000
            </span>
            <Button
              type="button"
              size="sm"
              onClick={handleSubmit}
              disabled={submitting || !draft.trim()}
              className="h-7 px-3 text-xs gap-1.5"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Sending...
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  Add Comment
                </>
              )}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
