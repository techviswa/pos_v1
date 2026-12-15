import React, { useEffect, useState } from "react";
import { FulfillmentModeSelector } from "../components/FulfillmentModeSelector";
import { FulfillmentDetailsFields } from "../components/FulfillmentDetailsFields";
import { FulfillmentTablePanel } from "../components/FulfillmentTablePanel";
import { buildScheduledDateTime, getTrackingLine, FULFILLMENT_MODES } from "../utils/fulfillmentMode";

export const BillingFulfillmentSection = ({
  orderMeta,
  allowedModes,
  hasCartItems = false,
  changeFulfillmentMode,
  setOrderMeta,
  billingErrors,
  clearBillingError,
  todayDateValue,
  onSendWhatsApp,
  suggestedTokenNumber,
  sectionRef,
  tableBusy,
  canManageTables,
  tableItems,
  areaItems,
  reservationItems,
  qrOrderingEnabled,
  outletItems,
  activeOutletId,
  onSelectTable,
  onReserveTable,
  onUndoReservation,
  onDeleteReservation,
  onCreateTable,
  onUpdateTable,
  onDeleteTable,
  onUpsertTableQrCode,
  onCreateArea,
  onUpdateArea,
  onDeleteArea,
}) => {
  const modes = FULFILLMENT_MODES.filter(mode => allowedModes?.[mode.key] === true);
  // The details fold away so the menu is on the first screen; they open by themselves when checkout needs something.
  const [open, setOpen] = useState(false);
  const errorKeys = Object.keys(billingErrors || {}).filter((key) => billingErrors[key]).join(",");
  useEffect(() => { if (errorKeys) setOpen(true); }, [errorKeys]);
  if (!allowedModes) return <p role="status">Loading order setup…</p>;
  if (!modes.length) return <p role="alert">Ordering is currently unavailable for this business. Contact your administrator.</p>;
  if (!allowedModes[orderMeta.fulfillment_mode]) return <div ref={sectionRef}>
    {!hasCartItems ? <p role="status">Preparing order setup…</p> : <>
      <p role="alert">The available order setup has changed. Review it before continuing. Your cart has been kept.</p>
      {modes.length === 1
        ? <button className="cf-btn cf-btn--secondary" type="button" onClick={() => changeFulfillmentMode(modes[0].key)}>Update order setup</button>
        : <FulfillmentModeSelector onChange={changeFulfillmentMode} value={orderMeta.fulfillment_mode} allowedModes={allowedModes} />}
    </>}
  </div>;
  const mode = orderMeta.fulfillment_mode;
  const quickTables = mode === "TABLE" ? (tableItems || []).filter((table) => table.active !== false && (!activeOutletId || !table.outlet_id || table.outlet_id === activeOutletId)) : [];
  const summary = [
    mode === "TABLE" ? (orderMeta.table_label ? `Table ${orderMeta.table_label}` : "") : null,
    mode === "TABLE" && orderMeta.table_label && orderMeta.guests_count ? `${orderMeta.guests_count} guests` : null,
    mode === "TOKEN" ? `Token ${orderMeta.token_number || suggestedTokenNumber || ""}`.trim() : null,
    mode === "PICKUP" && orderMeta.pickup_date ? `Pickup ${orderMeta.pickup_date} ${orderMeta.pickup_time || ""} ${orderMeta.pickup_time ? orderMeta.pickup_meridiem || "" : ""}`.trim() : null,
    mode === "DELIVERY" ? (orderMeta.delivery_address ? "Delivery address added" : "Delivery address needed") : null,
    orderMeta.customer_name || orderMeta.customer_phone || null,
  ].filter(Boolean);
  return (
  <div className="tk-order-setup" ref={sectionRef}>
    <div className="tk-order-setup__bar">
      <FulfillmentModeSelector onChange={changeFulfillmentMode} value={mode} allowedModes={allowedModes} />
      {quickTables.length ? (
        <div className="tk-quick-tables" role="group" aria-label="Quick table select">
          {quickTables.slice(0, 24).map((table) => {
            const status = table.billing_status || table.status || "available";
            return <button key={table.id} type="button" title={`${table.name} · ${table.seats || "?"} seats · ${status}`}
              className={`tk-quick-table is-${status}${orderMeta.table_id === table.id ? " is-selected" : ""}`}
              aria-pressed={orderMeta.table_id === table.id} onClick={() => onSelectTable?.(table)}>{table.name}</button>;
          })}
        </div>
      ) : null}
      <div className="tk-order-setup__summary" aria-live="polite">
        {summary.length ? summary.join(" · ") : mode === "TABLE" ? (quickTables.length ? "Tap a table, then add items" : "No tables yet") : ""}
      </div>
      <button type="button" className={`cf-btn cf-btn--small ${open ? "cf-btn--primary" : "cf-btn--secondary"}`} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {open ? "Hide details" : mode === "TABLE" ? "Details & table plan" : "Customer & details"}
      </button>
    </div>
    <div className="cf-quick-order-grid" hidden={!open}>
    <div style={{ display: "grid", gap: 16 }}>
      <FulfillmentDetailsFields
        hasServiceChoice={modes.length > 1}
        billingErrors={billingErrors}
        clearBillingError={clearBillingError}
        onSendWhatsApp={onSendWhatsApp}
        orderMeta={orderMeta}
        setOrderMeta={setOrderMeta}
        suggestedTokenNumber={suggestedTokenNumber}
        todayDateValue={todayDateValue}
      />
      {orderMeta.fulfillment_mode !== "TABLE" && <p className="cf-card__meta" aria-live="polite" style={{ margin: 0, overflowWrap: "anywhere" }}>
        {getTrackingLine({ ...orderMeta, pickup_slot: buildScheduledDateTime(orderMeta.pickup_date, orderMeta.pickup_time, orderMeta.pickup_meridiem) })}
      </p>}
    </div>
    {orderMeta.fulfillment_mode === "TABLE" ? (
      <FulfillmentTablePanel
        busy={tableBusy}
        canManageTables={canManageTables}
        areaItems={areaItems}
        onCreateArea={onCreateArea}
        onCreateTable={onCreateTable}
        onDeleteArea={onDeleteArea}
        onDeleteTable={onDeleteTable}
        onUpsertTableQrCode={onUpsertTableQrCode}
        onReserveTable={onReserveTable}
        onSelectTable={onSelectTable}
        onDeleteReservation={onDeleteReservation}
        onUndoReservation={onUndoReservation}
        onUpdateArea={onUpdateArea}
        onUpdateTable={onUpdateTable}
        orderMeta={orderMeta}
        reservationItems={reservationItems}
        tableItems={tableItems}
        qrOrderingEnabled={qrOrderingEnabled}
        outletItems={outletItems}
        activeOutletId={activeOutletId}
      />
    ) : null}
    </div>
  </div>
  );
};
