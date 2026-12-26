import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import {
  useDataProvider,
  useLocaleState,
  useNotify,
  useRefresh,
} from "ra-core";
import { useEffect } from "react";
import { useSearchParams } from "react-router";

import { Button } from "@/components/ui/button";
import type { CrmDataProvider } from "../providers/types";
import type { GoogleSyncResult } from "../types";

const QUERY_KEY = ["google_account"];

const describeResult = (result: GoogleSyncResult) => {
  const parts = [
    result.created && `${result.created} added`,
    result.updated && `${result.updated} updated`,
    result.deleted_in_google &&
      `${result.deleted_in_google} no longer in Google (kept here)`,
  ].filter(Boolean);
  return parts.length ? `Copied: ${parts.join(", ")}` : "Already up to date";
};

/** Connect, copy and disconnect. The copy only reads from Google. */
export const GoogleContactsConnection = () => {
  const dataProvider = useDataProvider<CrmDataProvider>();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const refresh = useRefresh();
  const [locale = "en"] = useLocaleState();
  const [searchParams, setSearchParams] = useSearchParams();
  const outcome = searchParams.get("google");

  const { data: account, isPending } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => dataProvider.getGoogleAccount(),
  });

  // Google sends the owner back here with ?google=connected or ?google=failed
  useEffect(() => {
    if (!outcome) return;
    if (outcome === "connected") {
      notify("Google Contacts is connected", { type: "success" });
    } else {
      notify("Google Contacts could not be connected", { type: "error" });
    }
    setSearchParams({}, { replace: true });
  }, [outcome, notify, setSearchParams]);

  const onError = (error: Error) => notify(error.message, { type: "error" });
  const onSettled = () =>
    queryClient.invalidateQueries({ queryKey: QUERY_KEY });

  const connect = useMutation({
    mutationFn: () => dataProvider.connectGoogle(),
    onSuccess: (url) => window.location.assign(url),
    onError,
  });
  const sync = useMutation({
    mutationFn: () => dataProvider.syncGoogle(),
    onSuccess: (result) => {
      notify(describeResult(result), { type: "success" });
      refresh();
    },
    onError,
    onSettled,
  });
  const disconnect = useMutation({
    mutationFn: () => dataProvider.disconnectGoogle(),
    onSuccess: () => notify("Google Contacts is disconnected"),
    onError,
    onSettled,
  });

  if (isPending) return null;
  const isConnected = account?.status === "connected";
  const isBusy = connect.isPending || sync.isPending || disconnect.isPending;

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        {isConnected
          ? account.last_synced_at
            ? `Last copied ${new Date(account.last_synced_at).toLocaleString(locale)}.`
            : "Connected. Nothing copied yet."
          : account?.status === "needs_reconnect"
            ? "Google no longer accepts the saved sign-in. Connect again to keep copying."
            : "Copy your Google Contacts into the CRM. The CRM can only read them. It cannot change anything in Google."}
      </p>
      {account?.last_error && isConnected && (
        <p className="text-destructive">
          The last copy failed: {account.last_error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {isConnected ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={isBusy}
              onClick={() => sync.mutate()}
            >
              <RefreshCw className={sync.isPending ? "animate-spin" : ""} />
              {sync.isPending ? "Copying" : "Copy now"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={isBusy}
              onClick={() => disconnect.mutate()}
            >
              Disconnect
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={isBusy}
            onClick={() => connect.mutate()}
          >
            Connect Google Contacts
          </Button>
        )}
      </div>
    </div>
  );
};
