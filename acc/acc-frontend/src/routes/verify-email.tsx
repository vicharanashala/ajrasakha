import { useEffect, useState } from "react";
import { createFileRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { AuthService } from "@/hooks/services/authService";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/atoms/card";
import { Button } from "@/components/atoms/button";
import { CheckCircle2, XCircle, Loader2 } from "lucide-react";

export const Route = createFileRoute("/verify-email")({
  component: VerifyEmailPage,
});

const authService = new AuthService();

function VerifyEmailPage() {
  const search = useSearch({ from: "/verify-email" }) as { token?: string };
  const navigate = useNavigate();
  const [status, setStatus] = useState<"loading" | "success" | "error">("loading");
  const [message, setMessage] = useState("Verifying your email address...");

  useEffect(() => {
    const token = search?.token;
    if (!token) {
      setStatus("error");
      setMessage("Verification token is missing.");
      return;
    }

    authService
      .verifyEmail(token)
      .then(() => {
        setStatus("success");
        setMessage("Your email has been verified! You can now sign in.");
      })
      .catch((err: any) => {
        setStatus("error");
        setMessage(err?.message || "Invalid or expired verification link.");
      });
  }, [search?.token]);

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-md rounded-2xl shadow-xl">
        <CardHeader className="text-center">
          <CardTitle className="text-xl font-bold">Email Verification</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col items-center gap-4 text-center">
          {status === "loading" && <Loader2 className="h-10 w-10 animate-spin text-emerald-600" />}
          {status === "success" && <CheckCircle2 className="h-10 w-10 text-emerald-600" />}
          {status === "error" && <XCircle className="h-10 w-10 text-red-500" />}
          <p className="text-sm text-muted-foreground">{message}</p>
          <Button className="w-full" onClick={() => navigate({ to: "/auth" })}>
            Go to Sign In
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
