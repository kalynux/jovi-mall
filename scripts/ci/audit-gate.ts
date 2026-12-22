/**
 * The production-dependency audit gate, run by CI in place of a bare
 * `npm audit --omit=dev --audit-level=high`.
 *
 * npm has no way to accept ONE advisory, so a single unfixable high fails the build
 * forever — and a permanently red step is one people stop reading. This gate fails on
 * every high/critical advisory EXCEPT the ones named in ACCEPTED, each with its reason.
 *
 * It fails IN EITHER DIRECTION, like the suite baselines in ci.yml: a new high still
 * breaks the build, and an accepted advisory that no longer appears breaks it too, so
 * the fix is noticed and the entry deleted rather than left to excuse a future one.
 *
 * It fails CLOSED: if `npm audit` produces no report (registry down, npm error), that is
 * a failure, not an empty list.
 */
import { spawnSync } from 'node:child_process';

interface Advisory {
    id: string;
    pkg: string;
    severity: string;
    title: string;
    range: string;
}

interface Acceptance {
    reason: string;
    /** YYYY-MM-DD — from this day on the acceptance no longer counts and the gate fails. */
    expires?: string;
}

const ACCEPTED: Record<string, Acceptance> = {
    // zod 3.x — memory exhaustion validating an oversized array with no length cap.
    // Patched only in 4.6.6; the 3.x line ends at 3.25.76. Upgrading is a zod 4
    // migration (123 files here, and wi-admin too). Bounded meanwhile by the 1 MB
    // JSON_BODY_LIMIT (12 MB on the two internal routes). Accepted by the owner
    // 2026-10-25; delete this entry in the zod 4 upgrade.
    'GHSA-mrhx-c7xc-m3w5': { reason: 'zod <4.6.6 — accepted 2026-10-25 until the zod 4 upgrade' },

    // mongodb 6.x, reached through mongoose 8 (which pins ~6.20.0). Two of the three driver
    // advisories filed 2026-12 are gated; the third (GHSA-c5cf-gf4q-92vj, OIDC ENVIRONMENT
    // confusion) is moderate, below the threshold, and this service never uses OIDC auth.
    // The SRV one is patched only in mongodb 7.8.0, i.e. mongoose 9. Accepted by the owner
    // 2026-12-22 until the mongoose 9 upgrade; the expiry is the reminder. Delete both
    // entries in that upgrade.
    //
    // ⚠ Each acceptance holds only while its CONDITION holds:
    'GHSA-qmhq-mh7j-xr7c': {
        // SRV target redirect — applies only to `mongodb+srv://` connection strings.
        // Production MONGO_URI is a plain `mongodb://` host list (the compose replica set);
        // moving to an Atlas-style +srv URI before the upgrade makes this apply.
        reason: 'mongodb <7.8.0 SRV redirect — no mongodb+srv:// URI in use; accepted 2026-12-22 until mongoose 9',
        expires: '2027-03-31',
    },
    'GHSA-77w5-j825-v4qm': {
        // A timed-out write leaves its reply unread on a pooled connection — applies only
        // when `timeoutMS` (CSOT) is set; nothing in src/ or the connection string sets it.
        reason: 'mongodb <6.22.0 timeoutMS reply leak — timeoutMS is never set; accepted 2026-12-22 until mongoose 9',
        expires: '2027-03-31',
    },
};

const today = new Date().toISOString().slice(0, 10);
const isLive = (id: string): boolean => {
    const entry = ACCEPTED[id];
    return entry !== undefined && (entry.expires === undefined || today < entry.expires);
};

const GATED = new Set(['high', 'critical']);

const run = spawnSync('npm', ['audit', '--omit=dev', '--json'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
});

let report: { error?: unknown; vulnerabilities?: Record<string, { via: unknown[] }> };
try {
    report = JSON.parse(run.stdout);
} catch {
    console.error('audit-gate: `npm audit` produced no JSON report — failing closed.');
    console.error(run.stderr || run.stdout);
    process.exit(1);
}
if (report.error || !report.vulnerabilities) {
    console.error('audit-gate: `npm audit` reported an error — failing closed.');
    console.error(JSON.stringify(report.error ?? report, null, 2));
    process.exit(1);
}

// Each advisory appears in `via` as an object on the package it was filed against;
// packages that merely depend on it list its name as a string. Dedupe by advisory id.
const advisories = new Map<string, Advisory>();
for (const vuln of Object.values(report.vulnerabilities)) {
    for (const entry of vuln.via) {
        if (typeof entry !== 'object' || entry === null) continue;
        const via = entry as { url?: string; source?: number; name: string; severity: string; title: string; range: string };
        const id = String(via.url ?? '').split('/').pop() || String(via.source);
        advisories.set(id, { id, pkg: via.name, severity: via.severity, title: via.title, range: via.range });
    }
}

const blocking = [...advisories.values()].filter((a) => GATED.has(a.severity) && !isLive(a.id));
const accepted = [...advisories.values()].filter((a) => isLive(a.id));
const expired = Object.keys(ACCEPTED).filter((id) => advisories.has(id) && !isLive(id));
const stale = Object.keys(ACCEPTED).filter((id) => !advisories.has(id));
const below = [...advisories.values()].filter((a) => !GATED.has(a.severity) && !(a.id in ACCEPTED));

for (const a of accepted) {
    const { reason, expires } = ACCEPTED[a.id];
    console.log(`  accepted  ${a.severity.padEnd(8)} ${a.pkg} ${a.range} — ${a.id}: ${reason}${expires ? ` (until ${expires})` : ''}`);
}
for (const id of expired) console.log(`  EXPIRED   ${id} was accepted until ${ACCEPTED[id].expires} — fix it, or have the owner renew it in scripts/ci/audit-gate.ts`);
for (const a of below) console.log(`  below     ${a.severity.padEnd(8)} ${a.pkg} ${a.range} — ${a.id}: ${a.title}`);
for (const a of blocking) console.log(`  BLOCKING  ${a.severity.padEnd(8)} ${a.pkg} ${a.range} — ${a.id}: ${a.title}`);
for (const id of stale) console.log(`  STALE     ${id} is accepted but no longer reported — delete it from ACCEPTED in scripts/ci/audit-gate.ts`);

if (blocking.length || stale.length) {
    console.error(`audit-gate: ${blocking.length} blocking advisory(ies), ${stale.length} stale acceptance(s).`);
    process.exit(1);
}
console.log(`audit-gate: pass — ${accepted.length} accepted, ${below.length} below the high threshold.`);
