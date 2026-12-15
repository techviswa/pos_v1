import React, { useRef, useState } from "react";
import axios from "axios";
import { useAuth } from "../contexts/AuthContext";
import { useAutoRefresh } from "../hooks/useAutoRefresh";
import { API_URL } from "../lib/apiUrl";
import { apiData } from "../lib/apiData";
import { getApiErrorMessage } from "../lib/apiErrors";

export function AdmincoreSyncHealth() {
  const { user } = useAuth();
  const [status, setStatus] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const canReconcile = ["owner", "manager"].includes(String(user?.role || "").toLowerCase());
  const refresh = async () => {
    const current = ++sequence.current;
    try { const response = await axios.get(`${API_URL}/api/sync/delivery-health`, { withCredentials: true, skipCache: true }); if (current === sequence.current) { setStatus(apiData(response)); setError(""); } }
    catch (failure) { if (current === sequence.current) setError(getApiErrorMessage(failure, "Sync status unavailable")); }
  };
  useAutoRefresh(refresh, { intervalMs: 30000, refreshOnFocus: true });
  const reconcile = async () => {
    setBusy(true);
    try { await axios.post(`${API_URL}/api/sync/reconcile`, {}, { withCredentials: true }); await refresh(); }
    catch (failure) { setError(getApiErrorMessage(failure, "Unable to request reconciliation")); }
    finally { setBusy(false); }
  };
  // Owners only see this when head-office sync needs action; healthy or unreachable status stays out of the way.
  if (!status?.configured || !(Number(status.unresolved_failures) > 0)) return null;
  return <div className="cf-card cf-card--padded tk-sync-alert" style={{ marginBottom: 20 }} aria-label="Head office sync">
    <strong>Some records have not reached head office</strong>
    {error ? <p role="alert">{error} <button className="cf-btn cf-btn--small" onClick={refresh}>Retry status</button></p> : null}
    <p>{status.unresolved_failures} {Number(status.unresolved_failures) === 1 ? "update needs" : "updates need"} to be sent again ({status.resources.join(", ")}). Your sales and bills here are safe.</p>
    {canReconcile ? <p><button className="cf-btn cf-btn--small cf-btn--primary" disabled={busy} onClick={reconcile}>{busy ? "Sending…" : "Send again"}</button></p> : null}
  </div>;
}
