interface ThemeToggleHintProps {
  themeName: string;
  onDismiss: () => void;
}

// Pointer under the navbar's theme button, so people know they can switch the festive
// theme off and replay its opening. Shown until it is closed or the button is used.
export function ThemeToggleHint({ themeName, onDismiss }: ThemeToggleHintProps) {
  return (
    <div
      role="note"
      className="absolute right-2 top-full z-50 mt-3 w-64 rounded-xl bg-[#0a3238] p-3 text-left text-white shadow-xl"
    >
      <span aria-hidden="true" className="absolute -top-1.5 right-4 h-3 w-3 rotate-45 bg-[#0a3238]" />
      <p className="text-sm font-semibold">Change your theme here</p>
      <p className="mt-1 text-xs leading-relaxed text-white/85">
        Pick Light or Dark to turn this theme off. Pick {themeName} again to turn it back on and
        replay the animation.
      </p>
      <button
        type="button"
        onClick={onDismiss}
        className="mt-2 ml-auto block h-8 cursor-pointer rounded-lg bg-[#f2d492] px-3 text-xs font-semibold text-[#3a2600] hover:bg-[#ffe5ab]"
      >
        Got it
      </button>
    </div>
  );
}
