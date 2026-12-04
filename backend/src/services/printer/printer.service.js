import { randomUUID } from "node:crypto";
import prisma from "../../database/prisma/client.js";
import { readState, writeState } from "../../database/prisma/state-store.js";

// Print jobs for printer helpers (StateDocument print:<business>:<id>). A job is addressed to one helper (target);
// "default" jobs go to any helper. A queued job not printed within its expiry is marked expired, so a bill does not
// print hours later when a helper comes back online. A job a helper claimed but never finished (helper closed or
// crashed) is queued again after CLAIM_TIMEOUT, up to MAX_ATTEMPTS times.

const jobKey = (businessId, id) => `print:${businessId}:${id}`;
const iso = (date = new Date()) => date.toISOString();
export const JOB_EXPIRY_MS = 10 * 60 * 1000;
const CLAIM_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 3;

class PrinterService {
  async queuePrintJob({ businessId, type = "receipt", target = "default", payload = {}, copies = 1, autoPrint = false, title = "", reference = null, expiresInMs = JOB_EXPIRY_MS } = {}) {
    if (!businessId) throw new Error("Printer business context is required");
    const id = randomUUID();
    const job = { id, business_id: businessId, type, target, title: String(title || type).slice(0, 120), reference, payload, copies: Math.min(10, Math.max(1, Number(copies) || 1)),
      auto_print: Boolean(autoPrint), status: "queued", error: null, attempts: 0, created_at: iso(), updated_at: iso(),
      expires_at: iso(new Date(Date.now() + expiresInMs)), completed_at: null, claimed_at: null, claimed_by: null };
    return writeState(jobKey(businessId, id), job);
  }
  async listPrintJobs({ businessId, status } = {}) {
    const rows = await prisma.stateDocument.findMany({ where: { key: { startsWith: `print:${businessId}:` } }, orderBy: { updatedAt: "desc" }, take: 200 });
    return rows.map((row) => row.data).filter((row) => !status || row.status === status);
  }
  getPrintJob(id, businessId) { return readState(jobKey(businessId, id)); }
  async completePrintJob(id, businessId, agentId) {
    return this.finish(id, businessId, agentId, "completed");
  }
  async failPrintJob(id, error, businessId, agentId) {
    return this.finish(id, businessId, agentId, "failed", String(error || "The printer helper could not print").slice(0, 300));
  }
  async finish(id, businessId, agentId, status, error = null) {
    return prisma.$transaction(async (tx) => {
      const key = jobKey(businessId, id);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      const job = await readState(key, null, tx);
      if (!job || (agentId && job.claimed_by !== agentId)) return null;
      if (["completed", "expired"].includes(job.status)) return job;
      return writeState(key, { ...job, status, error, updated_at: iso(), completed_at: status === "completed" ? iso() : null }, tx);
    });
  }
  recordAgentHeartbeat({ businessId, agentId = "default-agent", payload = {} }) {
    return writeState(`printer-agent:${businessId}:${agentId}`, { agent_id: agentId, business_id: businessId,
      status: "online", printers: payload.printers || [], version: payload.version || null, last_seen_at: iso() });
  }
  async listAgents(businessId) {
    return (await prisma.stateDocument.findMany({ where: { key: { startsWith: `printer-agent:${businessId}:` } } })).map((row) => row.data);
  }
  async claimNextPrintJob({ businessId, agentId = "default-agent", target = null, now = new Date() }) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`printer:${businessId}`}))`;
      const rows = await tx.stateDocument.findMany({ where: { key: { startsWith: `print:${businessId}:` }, OR: [{ data: { path: ["status"], equals: "queued" } }, { data: { path: ["status"], equals: "printing" } }] }, orderBy: { updatedAt: "asc" }, take: 200 });
      const mine = (job) => job.target === (target || agentId) || job.target === "default";
      let next = null;
      for (const row of rows) {
        const job = row.data;
        if (job.status === "printing" && mine(job) && Date.parse(job.claimed_at) < now.getTime() - CLAIM_TIMEOUT_MS) {
          // The helper that claimed it stopped answering: try again, or give up after MAX_ATTEMPTS.
          const retry = (job.attempts || 1) < MAX_ATTEMPTS;
          await writeState(row.key, { ...job, status: retry ? "queued" : "failed", error: retry ? job.error : "The printer helper stopped responding", updated_at: iso(now) }, tx);
          if (retry) job.status = "queued";
          else continue;
        }
        if (job.status !== "queued") continue;
        if (job.expires_at && Date.parse(job.expires_at) < now.getTime()) {
          await writeState(row.key, { ...job, status: "expired", error: "Not printed in time; print it again from Bills", updated_at: iso(now) }, tx);
          continue;
        }
        if (!next && mine(job)) next = { row, job };
      }
      if (!next) return null;
      return writeState(next.row.key, { ...next.job, status: "printing", attempts: (next.job.attempts || 0) + 1, claimed_by: agentId, claimed_at: iso(now), updated_at: iso(now) }, tx);
    });
  }
}
export const printerService = new PrinterService();
