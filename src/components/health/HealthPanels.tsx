import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, formatDateTime, STATE_KEY, type HealthState, type LogEntry } from "@/lib/healthApi";

/** Runs an admin change and replaces the cached page state with the server's answer. */
const useStateMutation = <T,>(request: (input: T) => Promise<HealthState>, success?: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (state) => {
      queryClient.setQueryData(STATE_KEY, state);
      if (success) toast.success(success);
    },
    onError: (error: Error) => toast.error(error.message),
  });
};

const CopyField = ({ label, value }: { label: string; value: string }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy. Select the text and copy it manually.");
    }
  };
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <div className="flex gap-2">
        <Input readOnly value={value} className="text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" variant="outline" size="icon" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`}>
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </Button>
      </div>
    </div>
  );
};

// ── Oura ──────────────────────────────────────────────────────────────────

export const OuraCard = ({ state }: { state: HealthState }) => {
  const { oura } = state;
  const [editing, setEditing] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const save = useStateMutation(
    () => api<HealthState>("PUT", "admin/oura-credentials", { clientId, clientSecret }),
    "Oura application saved",
  );
  const disconnect = useStateMutation(() => api<HealthState>("POST", "admin/oura-disconnect"), "Oura disconnected");
  const remove = useStateMutation(() => api<HealthState>("DELETE", "admin/oura-credentials"), "Oura application removed");
  const showForm = !oura.hasCredentials || editing;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(undefined, {
      onSuccess: () => {
        setEditing(false);
        setClientSecret("");
      },
    });
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="text-base">Oura connection</CardTitle>
          <Badge variant={oura.connected ? "default" : "secondary"}>{oura.connected ? "Connected" : "Not connected"}</Badge>
        </div>
        <CardDescription>
          {oura.connected && oura.connectedAt
            ? `Connected since ${formatDateTime(oura.connectedAt)}. Data is read live from Oura and never stored here.`
            : "Oura only gives data to an application you register yourself. It takes about two minutes."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {showForm ? (
          <>
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>
                Open{" "}
                <a className="underline underline-offset-2 hover:text-foreground" href="https://cloud.ouraring.com/oauth/applications" target="_blank" rel="noopener noreferrer">
                  Oura's My Applications page
                </a>{" "}
                and create a new application.
              </li>
              <li>Paste the redirect URI below into its "Redirect URIs" field.</li>
              <li>Copy the application's client ID and client secret into this form.</li>
            </ol>
            <CopyField label="Redirect URI" value={oura.redirectUri} />
            <form onSubmit={submit} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="oura-client-id" className="text-xs text-muted-foreground">Client ID</Label>
                <Input id="oura-client-id" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="oura-client-secret" className="text-xs text-muted-foreground">Client secret</Label>
                <Input id="oura-client-secret" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" required />
              </div>
              <div className="flex gap-2">
                <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save application"}</Button>
                {editing && <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>}
              </div>
            </form>
          </>
        ) : (
          <>
            <p className="text-muted-foreground">
              Oura application <span className="text-foreground">{oura.clientId}</span>. The secret is stored encrypted.
            </p>
            <div className="flex flex-wrap gap-2">
              {oura.connected ? (
                <>
                  <Button asChild variant="outline"><a href="/api/oura/connect">Reconnect</a></Button>
                  <Button variant="outline" disabled={disconnect.isPending} onClick={() => disconnect.mutate(undefined)}>Disconnect</Button>
                </>
              ) : (
                <Button asChild><a href="/api/oura/connect">Connect Oura</a></Button>
              )}
              <Button variant="ghost" onClick={() => setEditing(true)}>Change application</Button>
              <Button variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(undefined)}>Remove application</Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
};

// ── Sharing ───────────────────────────────────────────────────────────────

export const SharingCard = ({ state }: { state: HealthState }) => {
  const update = useStateMutation((change: Record<string, boolean>) => api<HealthState>("PUT", "admin/sharing", change));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">What AI apps can read</CardTitle>
        <CardDescription>
          A switched-off data type is removed from the tools connected apps see, and requests for it are refused. Changes apply to the next request.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y">
        {state.categories.map((category) => (
          <div key={category.id} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
            <div>
              <Label htmlFor={`share-${category.id}`} className="text-sm">{category.label}</Label>
              <p className="text-xs text-muted-foreground">{category.description}</p>
            </div>
            <Switch
              id={`share-${category.id}`}
              checked={category.shared}
              disabled={update.isPending}
              onCheckedChange={(shared) => update.mutate({ [category.id]: shared })}
            />
          </div>
        ))}
      </CardContent>
    </Card>
  );
};

// ── MCP ───────────────────────────────────────────────────────────────────

export const McpCard = ({ state }: { state: HealthState }) => {
  const toggle = useStateMutation((enabled: boolean) => api<HealthState>("PUT", "admin/mcp", { enabled }));
  const revoke = useStateMutation((id: string) => api<HealthState>("DELETE", `admin/grants/${id}`), "App disconnected");
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="text-base">MCP server</CardTitle>
          <div className="flex items-center gap-2">
            <Label htmlFor="mcp-enabled" className="text-xs text-muted-foreground">{state.mcp.enabled ? "On" : "Off"}</Label>
            <Switch id="mcp-enabled" checked={state.mcp.enabled} disabled={toggle.isPending} onCheckedChange={(enabled) => toggle.mutate(enabled)} />
          </div>
        </div>
        <CardDescription>
          {state.mcp.enabled
            ? "Connected apps can read the data types switched on above."
            : "Switched off: connected apps stay connected but get no data until you switch this back on."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        <CopyField label="Server URL" value={state.mcp.url} />
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">To connect Gemini</p>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>In Gemini's Developer Mode, choose "Create new" and paste the server URL.</li>
            <li>Leave the client ID and secret empty; the app registers itself.</li>
            <li>Gemini sends you back to this site to approve the connection.</li>
          </ol>
        </div>
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">Connected apps</p>
          {state.grants.length === 0 ? (
            <p className="text-muted-foreground">No app is connected yet.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {state.grants.map((grant) => (
                <li key={grant.id} className="flex items-center justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <div className="truncate">{grant.clientName}</div>
                    <div className="text-xs text-muted-foreground">
                      {grant.redirectHost} · connected {formatDateTime(grant.createdAt)} ·{" "}
                      {grant.lastUsedAt ? `last used ${formatDateTime(grant.lastUsedAt)}` : "never used"}
                    </div>
                  </div>
                  <Button variant="outline" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate(grant.id)}>
                    Disconnect
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
};

// ── Activity log ──────────────────────────────────────────────────────────

const formatArgs = (args: Record<string, unknown>) =>
  Object.entries(args).map(([key, value]) => `${key}=${String(value)}`).join(", ") || "–";

export const LogCard = () => {
  const { data, error, isPending, refetch, isFetching } = useQuery({
    queryKey: ["health", "log"],
    queryFn: () => api<{ entries: LogEntry[] }>("GET", "admin/log"),
  });
  const entries = data?.entries ?? [];
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="text-base">Activity log</CardTitle>
          <Button variant="outline" size="sm" disabled={isFetching} onClick={() => refetch()}>Refresh</Button>
        </div>
        <CardDescription>The last 200 requests AI apps made for your data.</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto p-0">
        {error ? (
          <p className="p-6 pt-0 text-sm text-muted-foreground">Could not load the log: {error.message}</p>
        ) : isPending ? (
          <p className="p-6 pt-0 text-sm text-muted-foreground">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="p-6 pt-0 text-sm text-muted-foreground">No requests yet.</p>
        ) : (
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>App</TableHead>
                <TableHead>Request</TableHead>
                <TableHead>Details</TableHead>
                <TableHead>Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry, index) => (
                <TableRow key={`${entry.at}-${index}`}>
                  <TableCell className="whitespace-nowrap">{formatDateTime(entry.at)}</TableCell>
                  <TableCell>{entry.client}</TableCell>
                  <TableCell>{entry.tool}</TableCell>
                  <TableCell className="text-muted-foreground">{formatArgs(entry.args)}</TableCell>
                  <TableCell className={entry.ok ? "" : "text-destructive"}>{entry.ok ? "Sent" : entry.error ?? "Refused"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
};
