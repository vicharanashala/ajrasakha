import { useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Input } from "./atoms/input";
import { Trie } from "@/lib/trie";
import { useGetAllUsers } from "@/hooks/api/user/useGetAllUsers";

interface UserSuggestion {
  id: string;
  name: string;
  email: string;
}

interface UserSearchAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  /** Also suggest users by email prefix (the admin list searches email; the expert list doesn't). */
  includeEmail?: boolean;
  placeholder?: string;
  maxSuggestions?: number;
}

/** Bold the part of `text` that matches the typed prefix. */
const Highlight = ({ text, query }: { text: string; query: string }) => {
  const q = query.trim().toLowerCase();
  const idx = q ? text.toLowerCase().indexOf(q) : -1;
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <span className="font-semibold text-foreground">
        {text.slice(idx, idx + q.length)}
      </span>
      {text.slice(idx + q.length)}
    </>
  );
};

export const UserSearchAutocomplete = ({
  value,
  onChange,
  includeEmail = false,
  placeholder = "Search users...",
  maxSuggestions = 8,
}: UserSearchAutocompleteProps) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);

  // Every user the caller may see, fetched once (unpaginated) and cached by react-query.
  const { data } = useGetAllUsers({ includeSelf: true });

  // Build the trie once per user list. Each user is indexed under their full
  // name and under every word of it, so "kumar" finds "Ravi Kumar"; and by
  // email when the backend search supports it.
  const trie = useMemo(() => {
    const t = new Trie<UserSuggestion>();
    for (const u of data?.users ?? []) {
      const name =
        u.userName?.trim() ||
        `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim();
      if (!name) continue;
      const suggestion: UserSuggestion = { id: u._id, name, email: u.email };

      t.insert(name, suggestion);
      const words = name.split(/\s+/);
      if (words.length > 1) words.forEach((w) => t.insert(w, suggestion));
      if (includeEmail && u.email) t.insert(u.email, suggestion);
    }
    return t;
  }, [data, includeEmail]);

  const suggestions = useMemo(
    () => trie.search(value, maxSuggestions, (s) => s.id),
    [trie, value, maxSuggestions],
  );

  // Hide the list once the input already equals the only suggestion (i.e. it was just picked).
  const showList =
    open &&
    suggestions.length > 0 &&
    !(
      suggestions.length === 1 &&
      suggestions[0].name.toLowerCase() === value.trim().toLowerCase()
    );

  const select = (s: UserSuggestion) => {
    onChange(s.name);
    setOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showList) {
      if (e.key === "ArrowDown" && suggestions.length > 0) {
        setOpen(true);
        setActiveIndex(0);
        e.preventDefault();
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % suggestions.length);
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
        break;
      case "Enter":
        if (activeIndex >= 0 && activeIndex < suggestions.length) {
          e.preventDefault();
          select(suggestions[activeIndex]);
        }
        break;
      case "Escape":
        setOpen(false);
        setActiveIndex(-1);
        break;
    }
  };

  return (
    <div className="relative flex-1 min-w-[180px]">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />

      <Input
        ref={inputRef}
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActiveIndex(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={handleKeyDown}
        className="pl-9 pr-9 bg-background"
        role="combobox"
        aria-expanded={showList}
        aria-autocomplete="list"
        aria-controls="user-search-suggestions"
        autoComplete="off"
      />

      {value && (
        <button
          type="button"
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          aria-label="Clear search"
        >
          <X className="h-4 w-4" />
        </button>
      )}

      {showList && (
        <ul
          id="user-search-suggestions"
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-72 overflow-auto rounded-md border bg-popover py-1 text-sm shadow-md"
        >
          {suggestions.map((s, i) => (
            <li
              key={s.id}
              role="option"
              aria-selected={i === activeIndex}
              // mousedown (not click) so it fires before the input's blur closes the list
              onMouseDown={(e) => {
                e.preventDefault();
                select(s);
              }}
              onMouseEnter={() => setActiveIndex(i)}
              className={`flex cursor-pointer flex-col px-3 py-1.5 ${
                i === activeIndex ? "bg-accent text-accent-foreground" : ""
              }`}
            >
              <span className="text-muted-foreground">
                <Highlight text={s.name} query={value} />
              </span>
              {includeEmail && s.email && (
                <span className="text-xs text-muted-foreground">
                  <Highlight text={s.email} query={value} />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
