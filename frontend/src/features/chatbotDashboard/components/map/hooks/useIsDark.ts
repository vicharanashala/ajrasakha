/* ============================================================
   USE IS DARK - Hook to detect dark mode
============================================================ */

import { useEffect, useState } from "react";
import { NEW_YEAR_THEME } from "@/config/festive-season";

// The New Year theme builds on dark mode, so it counts as dark too.
const hasDarkTheme = () =>
  ["dark", NEW_YEAR_THEME].some((name) => document.documentElement.classList.contains(name));

export function useIsDark(): boolean {
  const [dark, setDark] = useState(
    typeof document !== "undefined" && hasDarkTheme(),
  );

  useEffect(() => {
    if (typeof document === "undefined") return;

    const observer = new MutationObserver(() => {
      setDark(hasDarkTheme());
    });

    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => observer.disconnect();
  }, []);

  return dark;
}