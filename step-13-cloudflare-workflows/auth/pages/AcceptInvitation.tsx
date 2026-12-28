// Accept a company invitation: a signed-in user whose verified email matches
// the invitation can accept it and become a member of the company.
import { useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { CheckCircle2, XCircle, Loader2 } from "lucide-react";

export function AcceptInvitation() {
  const [status, setStatus] = useState<"loading" | "success" | "error">("loading");
  const [message, setMessage] = useState<string>("");
  const [companyName, setCompanyName] = useState<string>("");

  useEffect(() => {
    acceptInvitation();
  }, []);

  async function acceptInvitation() {
    try {
      // Get invitation ID from URL
      const params = new URLSearchParams(window.location.search);
      const invitationId = params.get("id");

      if (!invitationId) {
        setStatus("error");
        setMessage("No invitation ID provided in the URL.");
        return;
      }

      // Check if user is signed in
      const session = await authClient.getSession();
      if (!session) {
        // Redirect to sign-in, preserving the invitation link
        window.location.href = `/sign-in?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`;
        return;
      }

      // Call the API endpoint to accept the invitation
      const response = await fetch("/api/accept-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invitationId }),
      });

      const result = await response.json();

      if (!response.ok) {
        setStatus("error");
        setMessage(result.error || "Failed to accept invitation.");
        return;
      }

      setStatus("success");
      setCompanyName(result.companyName || "the company");
      setMessage(result.message || "Invitation accepted successfully.");
    } catch (error) {
      setStatus("error");
      setMessage("An unexpected error occurred. Please try again.");
      console.error("Accept invitation error:", error);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Accept Invitation</CardTitle>
        <CardDescription>
          {status === "loading" && "Processing your invitation..."}
          {status === "success" && "Welcome aboard!"}
          {status === "error" && "Unable to accept invitation"}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {status === "loading" && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="size-8 animate-spin text-muted-foreground" />
          </div>
        )}

        {status === "success" && (
          <>
            <Alert className="border-green-200 bg-green-50">
              <CheckCircle2 className="size-4 text-green-600" />
              <AlertDescription className="text-green-900">{message}</AlertDescription>
            </Alert>
            <p className="text-sm text-muted-foreground">
              You are now a member of {companyName}. You can connect to Stockroom and select this company during sign-in.
            </p>
            <Button onClick={() => (window.location.href = "/sign-in")} className="w-full">
              Go to Sign In
            </Button>
          </>
        )}

        {status === "error" && (
          <>
            <Alert className="border-red-200 bg-red-50">
              <XCircle className="size-4 text-red-600" />
              <AlertDescription className="text-red-900">{message}</AlertDescription>
            </Alert>
            <div className="space-y-2">
              <Button onClick={() => (window.location.href = "/sign-in")} className="w-full" variant="outline">
                Sign In
              </Button>
              <Button onClick={() => window.location.reload()} className="w-full" variant="ghost">
                Try Again
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
