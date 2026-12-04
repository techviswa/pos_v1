// The printer helper also listens on this computer (http://127.0.0.1:17777) so the till can print with no internet.
// It answers only pages of this POS site. A helper on another computer cannot be reached this way: those tills print
// through the server when online and through the browser print window when offline.

export const LOCAL_HELPER_URL = "http://127.0.0.1:17777";

let statusCache = { at: 0, value: null, request: null };
export const resetLocalHelperCache = () => { statusCache = { at: 0, value: null, request: null }; };

const withTimeout = async (url, options, ms) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try { return await fetch(url, { ...options, signal: controller.signal }); } finally { clearTimeout(timer); }
};

/** The helper running on this computer ({ agent_id, name, printer_name, auto_print, ... }) or null. */
export const localHelperStatus = async () => {
  if (typeof fetch !== "function") return null;
  if (Date.now() - statusCache.at < (statusCache.value ? 15000 : 5000)) return statusCache.value;
  statusCache.request ||= withTimeout(`${LOCAL_HELPER_URL}/status`, { cache: "no-store" }, 1500)
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null)
    .then((value) => { statusCache = { at: Date.now(), value: value?.agent_id ? value : null, request: null }; return statusCache.value; });
  return statusCache.request;
};

/** Prints a receipt layout on this computer's helper. Resolves when printed; rejects with the printer's reason. */
export const printLocally = async ({ layout, title }) => {
  let response;
  try {
    response = await withTimeout(`${LOCAL_HELPER_URL}/print`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ layout, title }) }, 30000);
  } catch {
    resetLocalHelperCache();
    throw new Error("The printer helper on this computer is not running. Print in the browser.");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "The printer reported a problem");
  return result;
};
