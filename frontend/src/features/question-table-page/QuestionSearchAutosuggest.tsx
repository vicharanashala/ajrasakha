import { useEffect, useId, useRef, useState } from "react";
import { Loader2, Search, X } from "lucide-react";
import { Input } from "@/components/atoms/input";
import { useDebounce } from "@/hooks/ui/useDebounce";
import {
  useGetQuestionSuggestions,
  type IQuestionSuggestion,
} from "@/hooks/api/question/useGetQuestionSuggestions";
import { cn } from "@/lib/utils";

interface QuestionSearchAutosuggestProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}

const escapeRegex = (str: string) =>
  str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function HighlightedText({ text, query }: { text: string; query: string }) {
  const trimmed = query.trim();
  if (!trimmed) return <>{text}</>;

  const regex = new RegExp(`(${escapeRegex(trimmed)})`, "gi");
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, idx) =>
        part.toLowerCase() === trimmed.toLowerCase() ? (
          <mark
            key={idx}
            className="bg-primary/15 text-foreground font-semibold rounded-[2px] px-0.5"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </>
  );
}

export function QuestionSearchAutosuggest({
  value,
  onChange,
  placeholder = "Search questions...",
  className,
}: QuestionSearchAutosuggestProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const debouncedQuery = useDebounce(value, 250);
  const trimmedValue = value.trim();
  const canSuggest = trimmedValue.length >= 2;

  const { data: suggestions = [], isFetching } = useGetQuestionSuggestions(
    debouncedQuery,
    isOpen && canSuggest,
    8,
  );

  useEffect(() => {
    setActiveIndex(-1);
  }, [debouncedQuery]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleSelect = (suggestion: IQuestionSuggestion) => {
    onChange(suggestion.question);
    setIsOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen || !canSuggest) {
      if (e.key === "ArrowDown" && canSuggest) {
        setIsOpen(true);
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (suggestions.length > 0) {
        setActiveIndex((prev) =>
          prev < suggestions.length - 1 ? prev + 1 : 0,
        );
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (suggestions.length > 0) {
        setActiveIndex((prev) =>
          prev > 0 ? prev - 1 : suggestions.length - 1,
        );
      }
    } else if (e.key === "Enter") {
      if (activeIndex >= 0 && suggestions[activeIndex]) {
        e.preventDefault();
        handleSelect(suggestions[activeIndex]);
      } else {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setIsOpen(false);
      setActiveIndex(-1);
    }
  };

  const showDropdown = isOpen && canSuggest;

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
      <Input
        role="combobox"
        aria-expanded={showDropdown}
        aria-autocomplete="list"
        aria-controls={showDropdown ? listboxId : undefined}
        aria-activedescendant={
          activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
        }
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onFocus={() => {
          if (canSuggest) setIsOpen(true);
        }}
        onChange={(e) => {
          const next = e.target.value;
          onChange(next);
          if (next.trim().length >= 2) {
            setIsOpen(true);
          } else {
            setIsOpen(false);
            setActiveIndex(-1);
          }
        }}
        onKeyDown={handleKeyDown}
        className="h-9 pl-9 pr-9 bg-background text-sm"
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onChange("");
            setIsOpen(false);
            setActiveIndex(-1);
          }}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      )}

      {showDropdown && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Question search suggestions"
          className="absolute left-0 right-0 top-full mt-1 z-50 rounded-md border border-border bg-popover text-popover-foreground shadow-lg overflow-hidden"
        >
          {isFetching && suggestions.length === 0 ? (
            <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Searching suggestions...</span>
            </div>
          ) : suggestions.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-muted-foreground">
              No matching questions found
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto py-1">
              {suggestions.map((item, idx) => {
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={item._id}
                    id={`${listboxId}-option-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => handleSelect(item)}
                    className={cn(
                      "w-full text-left px-3 py-2 text-xs transition-colors flex flex-col gap-1 border-b border-border/40 last:border-b-0",
                      isActive
                        ? "bg-accent text-accent-foreground"
                        : "hover:bg-accent/60",
                    )}
                  >
                    <span className="line-clamp-2 text-sm leading-snug text-foreground">
                      <HighlightedText text={item.question} query={value} />
                    </span>
                    {(item.crop || item.state || item.status) && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        {item.crop && (
                          <span className="rounded bg-muted px-1.5 py-0.5">
                            {item.crop}
                          </span>
                        )}
                        {item.state && (
                          <span className="rounded bg-muted px-1.5 py-0.5">
                            {item.state}
                          </span>
                        )}
                        {item.status && (
                          <span className="rounded bg-muted px-1.5 py-0.5 capitalize">
                            {item.status.replace(/_/g, " ")}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
              {isFetching && (
                <div className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] text-muted-foreground border-t border-border/40">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>Updating...</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
