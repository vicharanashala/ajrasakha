import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { TranslateMode, TranslateModel } from "@/features/faq-pop/api";

// Global translation settings for whoever is signed in on this browser — one mode and one
// pipeline for every translation they start (Main Table, document detail, "Translate again").
// pipeline 1 = our OCR then Gemini, with any mode (normal, flex or batch); 0 = Bodhan's OCR and
// translation, which ignores mode and model (see translateRequestBody in features/faq-pop/api.ts).
interface TranslateSettingsStore {
  mode: TranslateMode;
  pipeline: 0 | 1;
  model: TranslateModel;
  setMode: (mode: TranslateMode) => void;
  setPipeline: (pipeline: 0 | 1) => void;
  setModel: (model: TranslateModel) => void;
}

export const useTranslateSettings = create<TranslateSettingsStore>()(
  persist(
    (set) => ({
      mode: "normal",
      pipeline: 1,
      model: "gemini-3.8-flash",
      setMode: (mode) => set({ mode }),
      setPipeline: (pipeline) => set({ pipeline }),
      setModel: (model) => set({ model }),
    }),
    {
      name: "translate-settings",
      // v1 stored model: null (or a model the toggle no longer offers) — reset to the default tier.
      version: 2,
      migrate: (state: any) => ({ ...state, model: "gemini-3.8-flash" }),
    },
  ),
);
