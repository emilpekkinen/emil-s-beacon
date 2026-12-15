import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import HealthDashboard from "@/components/health/HealthDashboard";
import { LogCard, McpCard, OuraCard, SharingCard } from "@/components/health/HealthPanels";
import ThemeToggle from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError, STATE_KEY, type HealthState } from "@/lib/healthApi";

const SESSION_KEY = ["health", "session"];

const Centered = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-screen items-center justify-center bg-background px-6 py-16">
    <ThemeToggle />
    <div className="w-full max-w-sm">{children}</div>
  </div>
);

const Login = () => {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const login = useMutation({
    mutationFn: () => api("POST", "admin/login", { password }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["health"] }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    login.mutate();
  };
  return (
    <Centered>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Private area</CardTitle>
          <CardDescription>Enter the password to continue.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-3">
            <Label htmlFor="health-password" className="sr-only">Password</Label>
            <Input id="health-password" type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            {login.error && <p role="alert" className="text-sm text-destructive">{login.error.message}</p>}
            <Button type="submit" className="w-full" disabled={login.isPending}>{login.isPending ? "Checking…" : "Sign in"}</Button>
          </form>
        </CardContent>
      </Card>
    </Centered>
  );
};

/** Approve or deny an AI app that asked to connect (reached from the app's sign-in flow). */
const Authorize = ({ requestId }: { requestId: string }) => {
  const info = useQuery({
    queryKey: ["health", "authorize", requestId],
    queryFn: () => api<{ clientName: string; redirectHost: string }>("GET", `oauth/request?id=${encodeURIComponent(requestId)}`),
    retry: false,
  });
  const state = useQuery({ queryKey: STATE_KEY, queryFn: () => api<HealthState>("GET", "admin/state") });
  const decide = useMutation({
    mutationFn: (approve: boolean) => api<{ redirect: string }>("POST", "oauth/decision", { id: requestId, approve }),
    onSuccess: ({ redirect }) => window.location.assign(redirect),
  });
  const shared = state.data?.categories.filter((c) => c.shared).map((c) => c.label) ?? [];

  return (
    <Centered>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Connect an AI app</CardTitle>
          <CardDescription>
            {info.error ? info.error.message : info.data ? `"${info.data.clientName}" is asking to read your Oura data.` : "Loading…"}
          </CardDescription>
        </CardHeader>
        {info.data && (
          <CardContent className="space-y-4 text-sm">
            <dl className="space-y-3">
              <div>
                <dt className="text-xs text-muted-foreground">You will be sent back to</dt>
                <dd className="break-all">{info.data.redirectHost}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">It will be able to read</dt>
                <dd>{shared.length ? shared.join(", ") : "Nothing: every data type is switched off"}</dd>
              </div>
            </dl>
            <p className="text-xs text-muted-foreground">
              Approve only if you started this connection yourself a moment ago. You can disconnect the app at any time from the health page.
            </p>
            {decide.error && <p role="alert" className="text-sm text-destructive">{decide.error.message}</p>}
            <div className="flex gap-2">
              <Button className="flex-1" disabled={decide.isPending} onClick={() => decide.mutate(true)}>Approve</Button>
              <Button className="flex-1" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate(false)}>Deny</Button>
            </div>
          </CardContent>
        )}
      </Card>
    </Centered>
  );
};

const Manage = () => {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { data: state, error } = useQuery({ queryKey: STATE_KEY, queryFn: () => api<HealthState>("GET", "admin/state") });
  const logout = useMutation({
    mutationFn: () => api("POST", "admin/logout"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["health"] }),
  });

  // Result of the Oura sign-in round trip, passed back in the URL.
  useEffect(() => {
    const failure = params.get("oura_error");
    if (!failure && !params.get("oura")) return;
    if (failure) toast.error(failure);
    else toast.success("Oura connected");
    setParams({}, { replace: true });
  }, [params, setParams]);

  return (
    <div className="min-h-screen bg-background">
      <ThemeToggle />
      <main className="mx-auto max-w-3xl space-y-6 px-6 py-16">
        <header className="flex items-end justify-between gap-4 pr-12">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">Health</h1>
            <p className="text-sm text-muted-foreground">Your Oura data and which AI apps can read it.</p>
          </div>
          <Button variant="ghost" size="sm" disabled={logout.isPending} onClick={() => logout.mutate()}>Sign out</Button>
        </header>
        {error ? (
          <Card>
            <CardContent className="p-6 text-sm text-muted-foreground">Could not load this page: {error.message}</CardContent>
          </Card>
        ) : !state ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            {state.oura.connected && <HealthDashboard />}
            <OuraCard state={state} />
            <SharingCard state={state} />
            <McpCard state={state} />
            <LogCard />
          </>
        )}
      </main>
    </div>
  );
};

const Health = () => {
  const location = useLocation();
  const [params] = useSearchParams();
  const session = useQuery({
    queryKey: SESSION_KEY,
    queryFn: () => api<{ authenticated: boolean }>("GET", "admin/session"),
    retry: (count, error) => !(error instanceof ApiError) && count < 2,
  });

  useEffect(() => {
    document.title = "Health";
    // Keep this page out of search results even if a link to it leaks.
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  if (session.isPending) return <Centered><p className="text-center text-sm text-muted-foreground">Loading…</p></Centered>;
  if (session.error) {
    return (
      <Centered>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Not available</CardTitle>
            <CardDescription>{session.error.message}</CardDescription>
          </CardHeader>
        </Card>
      </Centered>
    );
  }
  if (!session.data.authenticated) return <Login />;

  const requestId = params.get("request");
  if (location.pathname.replace(/\/+$/, "") === "/health/authorize" && requestId) return <Authorize requestId={requestId} />;
  return <Manage />;
};

export default Health;
