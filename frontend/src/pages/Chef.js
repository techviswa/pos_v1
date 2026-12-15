import React, { useMemo, useState } from "react";
import axios from "axios";
import { Layout } from "../components/Layout";
import { ApiErrorPanel } from "../components/ApiErrorPanel";
import { toast } from "sonner";
import { useAutoRefresh } from "../hooks/useAutoRefresh";
import { getApiErrorMessage } from "../lib/apiErrors";
import { API_URL } from "../contexts/AuthContext";
import { useActiveOutlet } from "../core/outlets/store/ActiveOutletContext";

const toArrayPayload = (payload) => {
  const data = payload?.data ?? payload;
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  return [];
};
// How long a ticket has waited against its target: on time, getting close, or late.
const timerTone = (ticket) => {
  const elapsed = Number(ticket.elapsed_prep_minutes || 0), target = Number(ticket.estimated_prep_minutes || 20);
  if (ticket.sla_status === "breached" || elapsed > target) return "is-late";
  if (elapsed >= target * 0.7) return "is-close";
  return "";
};
const ITEM_STEP = { accepted: "Accept", preparing: "Start", ready: "Done" };

export const Chef = () => {
  const { selectedOutletId } = useActiveOutlet();
  const [loading, setLoading] = useState(true);
  const [tickets, setTickets] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [station, setStation] = useState("");
  const [stations, setStations] = useState([]);
  const [busy, setBusy] = useState({});
  const [historyTicket, setHistoryTicket] = useState(null);
  const [rejection, setRejection] = useState({ ticketId: null, reason: "" });

  const fetchTickets = async () => {
    try {
      const response = await axios.get(`${API_URL}/api/kot`, {
        withCredentials: true,
        skipCache: true,
        params: { active: true, ...(selectedOutletId ? { outlet_id: selectedOutletId } : {}) },
      });
      setTickets(toArrayPayload(response.data));
      setStations((response.data?.data ?? response.data)?.stations || []);
      setLoadError(null);
    } catch (error) {
      setLoadError(error);
    } finally {
      setLoading(false);
    }
  };

  useAutoRefresh(fetchTickets, { refreshKey: selectedOutletId, liveResources: ["kot", "orders", "bills"], refreshOnFocus: true, refreshOnVisibility: true, intervalMs: 15000, focusThrottleMs: 10000 });

  const kitchenTickets = useMemo(
    () => tickets.filter((ticket) => !["served", "completed", "rejected"].includes(ticket.kitchen_status || ticket.status)
      && (!station || (ticket.items || []).some((item) => item.station_id === station))),
    [tickets, station]
  );
  const pendingTickets = useMemo(
    () => kitchenTickets.filter((ticket) => (ticket.kitchen_status || "pending") === "pending"),
    [kitchenTickets]
  );
  const preparingTickets = useMemo(
    () => kitchenTickets.filter((ticket) => (ticket.kitchen_status || "pending") === "preparing"),
    [kitchenTickets]
  );
  const acceptedTickets = kitchenTickets.filter((ticket) => (ticket.kitchen_status || ticket.status) === "accepted");
  const readyTickets = useMemo(
    () => kitchenTickets.filter((ticket) => (ticket.kitchen_status || "pending") === "ready"),
    [kitchenTickets]
  );

  const updateStatus = async (ticketId, kitchenStatus) => {
    setBusy((current) => ({ ...current, [ticketId]: true }));
    try {
      await axios.put(`${API_URL}/api/kot/${ticketId}/status`, { kitchen_status: kitchenStatus }, { withCredentials: true });
      toast.success(`Kitchen ticket marked as ${kitchenStatus}`);
      await fetchTickets();
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Unable to update kitchen status"));
    } finally {
      setBusy((current) => ({ ...current, [ticketId]: false }));
    }
  };

  const updateItem = async (ticket, item, status) => {
    setBusy((current) => ({ ...current, [ticket.id]: true }));
    try {
      await axios.put(`${API_URL}/api/kot/${ticket.id}/items/${item.item_id}/status`, { status }, { withCredentials: true });
      await fetchTickets();
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Unable to update this kitchen item"));
    } finally {
      setBusy((current) => ({ ...current, [ticket.id]: false }));
    }
  };

  const viewHistory = async (ticket) => {
    try {
      const response = await axios.get(`${API_URL}/api/kot/${ticket.id}/history`, { withCredentials: true });
      setHistoryTicket({ title: ticket.ticket_number, audit: (response.data?.data ?? response.data)?.audit || [] });
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Unable to load ticket history"));
    }
  };
  const rejectTicket = async () => {
    const ticketId = rejection.ticketId;
    setBusy((current) => ({ ...current, [ticketId]: true }));
    try {
      await axios.post(`${API_URL}/api/kot/${ticketId}/reject`, { reason: rejection.reason.trim() }, { withCredentials: true });
      setRejection({ ticketId: null, reason: "" });
      await fetchTickets();
    } catch (error) { toast.error(getApiErrorMessage(error, "Unable to reject this order")); }
    finally { setBusy((current) => ({ ...current, [ticketId]: false })); }
  };

  const renderColumn = (key, title, items, actionLabel, nextStatus) => (
    <section className={`tk-kds__col tk-kds__col--${key}`} aria-label={`${title} orders`}>
      <header className="tk-kds__colhead"><span>{title}</span><b>{items.length}</b></header>
      <div className="tk-kds__list">
        {items.length ? items.map((ticket) => (
          <article className={`tk-ticket ${timerTone(ticket)}`} key={ticket.id}>
            <div className="tk-ticket__head">
              <div>
                <strong>{ticket.table_label || ticket.order_type || "Order"}</strong>
                <small>{ticket.ticket_number}{ticket.customer_name ? ` · ${ticket.customer_name}` : ""}</small>
              </div>
              <span className="tk-ticket__timer" title={`Target ${ticket.estimated_prep_minutes || 20} min`}>{ticket.elapsed_prep_minutes || 0}<small> / {ticket.estimated_prep_minutes || 20} min</small></span>
            </div>
            {ticket.sla_status === "breached" ? <p className="tk-ticket__late" role="status">Running late</p> : null}
            <ul className="tk-ticket__items">
              {(ticket.items || []).filter((item) => !station || item.station_id === station).map((item) => {
                const next = { pending: "accepted", accepted: "preparing", preparing: "ready" }[item.status];
                return <li key={item.item_id} className={`is-${item.status}`}>
                  <span className="tk-ticket__qty">{item.quantity}×</span>
                  <span className="tk-ticket__name">{item.name}{item.station_name ? <small>{item.station_name} · {item.status}</small> : <small>{item.status}</small>}</span>
                  {next ? <button type="button" className="tk-ticket__itembtn" disabled={busy[ticket.id]} onClick={() => updateItem(ticket, item, next)}>{ITEM_STEP[next]}</button> : null}
                  {item.kitchen_note ? <em className="tk-ticket__request">Kitchen request: {item.kitchen_note}</em> : null}
                </li>;
              })}
            </ul>
            {ticket.notes ? <p className="tk-ticket__notes">Note: {ticket.notes}</p> : null}
            {nextStatus ? (
              <button className="cf-btn cf-btn--primary tk-ticket__main" disabled={busy[ticket.id] || Boolean(station)} onClick={() => updateStatus(ticket.id, nextStatus)} type="button">{actionLabel}</button>
            ) : <p className="tk-ticket__wait">Waiting for pickup</p>}
            <div className="tk-ticket__more">
              <button type="button" onClick={() => viewHistory(ticket)}>History</button>
              {["pending", "accepted", "preparing"].includes(ticket.status) && !station ? <button type="button" className="is-danger" disabled={busy[ticket.id]} onClick={() => setRejection({ ticketId: ticket.id, reason: "" })}>Reject</button> : null}
            </div>
          </article>
        )) : <p className="tk-kds__empty">Nothing here</p>}
      </div>
    </section>
  );

  if (loading) {
    return (
      <Layout title="Kitchen">
        <div className="cf-loading">
          <div className="cf-loading__inner">
            <div className="cf-loading__spinner" />
            <p>Loading chef screen...</p>
          </div>
        </div>
      </Layout>
    );
  }

  if (loadError) {
    return (
      <Layout title="Kitchen">
        <div className="cf-page">
          <ApiErrorPanel error={loadError} onRetry={fetchTickets} />
        </div>
      </Layout>
    );
  }

  return (
    <Layout title="Kitchen">
      <div className="cf-page">
        <div className="tk-kds__top">
          <div>
            <h1>Kitchen</h1>
            <p>{kitchenTickets.length ? `${kitchenTickets.length} open ${kitchenTickets.length === 1 ? "ticket" : "tickets"} · updates on its own` : "No open tickets · new orders appear here on their own"}</p>
          </div>
          <div className="tk-kds__tools">
            {stations.length ? <div className="tk-cat-chips" role="group" aria-label="Kitchen station" style={{ margin: 0 }}>
              <button type="button" aria-pressed={!station} className={!station ? "is-active" : ""} onClick={() => setStation("")}>All stations</button>
              {stations.map((entry) => <button type="button" key={entry.id} aria-pressed={station === entry.id} className={station === entry.id ? "is-active" : ""} onClick={() => setStation(entry.id)}>{entry.name}</button>)}
            </div> : null}
            <button className="cf-btn cf-btn--secondary cf-btn--small" onClick={fetchTickets} type="button">Refresh</button>
          </div>
        </div>
        {station ? <p className="tk-kds__hint">Showing this station's items. Use the item buttons to update them.</p> : null}
        {rejection.ticketId && <section className="cf-card cf-card--padded" aria-label="Reject kitchen order">
          <h2>Reject kitchen order</h2>
          <label>Reason<textarea className="cf-input" value={rejection.reason} onChange={(event) => setRejection({ ...rejection, reason: event.target.value })} /></label>
          <button type="button" className="cf-btn cf-btn--primary" disabled={!rejection.reason.trim() || busy[rejection.ticketId]} onClick={rejectTicket}>Confirm rejection</button>
          <button type="button" className="cf-btn cf-btn--secondary" onClick={() => setRejection({ ticketId: null, reason: "" })}>Cancel</button>
        </section>}
        {historyTicket && <section className="cf-card cf-card--padded" aria-label="Kitchen ticket history">
          <h2>{historyTicket.title} history</h2>
          <button type="button" className="cf-btn cf-btn--secondary" onClick={() => setHistoryTicket(null)}>Close history</button>
          <ol>{historyTicket.audit.map((event) => <li key={event.id}>
            {new Date(event.at).toLocaleString()} · {String(event.action).replace(/_/g, " ")} · {event.actor_name || "System"}{event.reason ? ` · ${event.reason}` : ""}
          </li>)}</ol>
        </section>}
        <div className="tk-kds">
          {renderColumn("new", "New", pendingTickets, "Accept order", "accepted")}
          {renderColumn("accepted", "Accepted", acceptedTickets, "Start cooking", "preparing")}
          {renderColumn("cooking", "Cooking", preparingTickets, "Mark ready", "ready")}
          {renderColumn("ready", "Ready", readyTickets, null, null)}
        </div>
      </div>
    </Layout>
  );
};

