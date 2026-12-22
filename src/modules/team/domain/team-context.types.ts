import { TeamBusinessType, ownerPermissions } from './team-permission.catalog';
import { ownerTopics } from './team-notification-topics';
import { ALL_LOCATIONS_SCOPE, TeamScope } from './team-scope.types';

/**
 * The team half of a request's identity (TEAM-ACCOUNTS-PLAN § 3.6).
 *
 * `requireAuth` sets `req.auth.team` on EVERY authenticated request:
 *
 *   - no `tm` claim in the token  → the OWNER: every permission of the business type, every
 *     location, every topic. This is today's session path, unchanged (Approach A).
 *   - a `tm` claim                → a team member: what their roles grant, where the owner
 *     limited them, and the topics they receive.
 *
 * For a customer or agent session (no business behind it) the context is the neutral owner one:
 * `isOwner: true`, empty permissions. Nothing reads it there.
 */
export interface TeamContext {
  isOwner: boolean;
  /** `team_members._id` as a string; null for the owner. */
  memberId: string | null;
  /** Owner: every key of the business type. */
  permissions: ReadonlySet<string>;
  /** Owner: `{ all: true }`. */
  scope: TeamScope;
  /** covered ∪ extra. Owner: every topic. */
  topics: ReadonlySet<string>;
}

const EMPTY: ReadonlySet<string> = Object.freeze(new Set<string>()) as ReadonlySet<string>;

/** The context of a session that is not acting for a vendor or agency business. */
export const PERSONAL_TEAM_CONTEXT: TeamContext = Object.freeze({
  isOwner: true,
  memberId: null,
  permissions: EMPTY,
  scope: ALL_LOCATIONS_SCOPE,
  topics: EMPTY,
});

const OWNER_CONTEXTS: Record<TeamBusinessType, TeamContext> = Object.freeze({
  vendor: Object.freeze({
    isOwner: true,
    memberId: null,
    permissions: ownerPermissions('vendor'),
    scope: ALL_LOCATIONS_SCOPE,
    topics: ownerTopics('vendor'),
  }),
  agency: Object.freeze({
    isOwner: true,
    memberId: null,
    permissions: ownerPermissions('agency'),
    scope: ALL_LOCATIONS_SCOPE,
    topics: ownerTopics('agency'),
  }),
});

/** The context of an owner session for this role (any non-business role gets the neutral one). */
export function ownerTeamContext(role: string | null | undefined): TeamContext {
  return role === 'vendor' || role === 'agency' ? OWNER_CONTEXTS[role] : PERSONAL_TEAM_CONTEXT;
}

/** Workspace ids (§ 3.6): `own:<role>` for the person's own profiles, `team:<memberId>` for staff. */
export const OWN_WORKSPACE_ROLES = ['customer', 'vendor', 'agency', 'agent'] as const;
export type OwnWorkspaceRole = (typeof OWN_WORKSPACE_ROLES)[number];

export type ParsedWorkspaceId =
  | { kind: 'own'; role: OwnWorkspaceRole }
  | { kind: 'team'; memberId: string };

export const ownWorkspaceId = (role: OwnWorkspaceRole): string => `own:${role}`;
export const teamWorkspaceId = (memberId: string | { toString(): string }): string => `team:${String(memberId)}`;

/** Parse a workspace id; `null` for anything malformed (never throws — callers answer 403). */
export function parseWorkspaceId(value: unknown): ParsedWorkspaceId | null {
  if (typeof value !== 'string') return null;
  if (value.startsWith('own:')) {
    const role = value.slice(4);
    return (OWN_WORKSPACE_ROLES as readonly string[]).includes(role)
      ? { kind: 'own', role: role as OwnWorkspaceRole }
      : null;
  }
  if (value.startsWith('team:')) {
    const memberId = value.slice(5);
    return /^[a-f0-9]{24}$/i.test(memberId) ? { kind: 'team', memberId: memberId.toLowerCase() } : null;
  }
  return null;
}
