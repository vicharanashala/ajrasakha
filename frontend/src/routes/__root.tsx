import { Outlet, createRootRoute } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@/components/theme-provider";
import { NotFound } from "@/components/NotFound";
import { BulkUploadProgressTracker } from "@/components/BulkUploadProgressTracker";
import { FestiveDecorations } from "@/components/festive/FestiveDecorations";

export const queryClient = new QueryClient();

export const Route = createRootRoute({
  component: () => (
    <>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <BulkUploadProgressTracker />
          <FestiveDecorations />
          <Outlet />
        </QueryClientProvider>
      </ThemeProvider>
    </>
  ),
  notFoundComponent: () => {
    return <NotFound />;
  },
});
