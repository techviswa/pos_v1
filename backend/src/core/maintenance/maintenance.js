import prisma from "../../database/prisma/client.js";

// Hourly housekeeping (MAINTENANCE=off disables it on an instance).
// Expired sign-in sessions and week-old print jobs are deleted; until now they stayed in the database forever.
export async function purgeExpiredSessions(now = new Date()) {
  const { count } = await prisma.authSession.deleteMany({ where: { expiresAt: { lt: now } } });
  return count;
}

/** Print jobs older than 7 days (printed, failed or expired) are removed; the bills themselves are untouched. */
export async function purgeOldPrintJobs(now = new Date()) {
  const { count } = await prisma.stateDocument.deleteMany({ where: { key: { startsWith: "print:" }, updatedAt: { lt: new Date(now.getTime() - 7 * 86400000) } } });
  return count;
}

let timer = null;
export function startMaintenance({ logger, intervalMs = 60 * 60 * 1000 } = {}) {
  if (timer || String(process.env.MAINTENANCE || "").toLowerCase() === "off") return;
  const tick = async () => {
    try {
      const removed = await purgeExpiredSessions();
      if (removed) logger?.info?.(`Removed ${removed} expired sign-in session(s)`);
      const jobs = await purgeOldPrintJobs();
      if (jobs) logger?.info?.(`Removed ${jobs} print job(s) older than 7 days`);
    } catch (error) { logger?.warn?.(`Maintenance failed: ${error.message}`); }
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
}
export const stopMaintenance = () => { clearInterval(timer); timer = null; };
