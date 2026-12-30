import { Outlet, createRootRoute } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@/components/theme-provider";
import { NotFound } from "@/components/NotFound";
import { BulkUploadProgressTracker } from "@/components/BulkUploadProgressTracker";
import { DiwaliCelebration } from "@/components/festive/DiwaliCelebration";
import { DiwaliThemeDecorations } from "@/components/festive/DiwaliThemeDecorations";
import { NewYearOpening } from "@/components/festive/newyear/NewYearOpening";
import { NewYearThemeDecorations } from "@/components/festive/newyear/NewYearThemeDecorations";

export const queryClient = new QueryClient();

export const Route = createRootRoute({
  component: () => (
    <>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <BulkUploadProgressTracker />
          <DiwaliCelebration />
          <DiwaliThemeDecorations />
          <NewYearThemeDecorations />
          <NewYearOpening />
          <Outlet />
        </QueryClientProvider>
      </ThemeProvider>
    </>
  ),
  notFoundComponent: () => {
    return <NotFound />;
  },
});
