import { Language } from '../../../core/constants/languages';
import { TeamBusinessType, TeamRoleAssignment } from './team-permission.catalog';
import { findPreset } from './team-presets';
import { isInvitationLive } from './team-invitation';
import { scopeFromRow, scopeToJson } from './team-session';

/**
 * What an OWNER is shown of a team row (TEAM-ACCOUNTS-PLAN § WP-4) — PURE.
 *
 * ⛔ Built field by field from a whitelist, never by spreading the document: the row carries
 * `invite.token_hash`, and an owner response that echoed it would hand the invitation's
 * credential (its digest is what the lookup matches on) to everyone who can read the team
 * screen. `test:team-api` asserts the serialised view contains no `token` key at any depth.
 */

export interface MemberRowFacts {
  _id: { toString(): string };
  business_type: string;
  status: string;
  user_id?: { toString(): string } | null;
  display_name?: string | null;
  roles?: Array<{ kind: string; key?: string | null; role_id?: { toString(): string } | null }>;
  extra_topics?: string[];
  scope?: { all?: boolean; locations?: Array<{ kind: string; id: { toString(): string }; agency_id?: { toString(): string } | null }>; include_unlocated?: boolean } | null;
  invite?: {
    channel?: string;
    address?: string;
    token_hash?: string | null;
    expires_at?: Date | null;
    sent_at?: Date | null;
    resend_count?: number;
  } | null;
  joined_at?: Date | null;
  suspended_at?: Date | null;
  suspended_reason?: string | null;
  suspended_by_source?: string | null;
  suspended_by_name?: string | null;
  ended_at?: Date | null;
  ended_reason?: string | null;
  ended_note?: string | null;
  created_at?: Date;
}

export interface PersonFacts {
  name: string | null;
  avatar: unknown | null;
  whatsapp: boolean;
  telegram: boolean;
}

export interface MemberView {
  id: string;
  status: string;
  /** `invited` rows only: false once `expiresAt` has passed (lazy expiry). */
  invitationLive: boolean | null;
  displayName: string | null;
  avatar: unknown | null;
  roles: Array<{ kind: 'preset'; key: string; label: string } | { kind: 'custom'; roleId: string; label: string | null }>;
  roleLabels: string[];
  scope: ReturnType<typeof scopeToJson>;
  scopeSummary: { all: boolean; locations: number; includeUnlocated: boolean };
  extraTopics: string[];
  channels: { whatsapp: boolean; telegram: boolean };
  invite: { channel: string | null; address: string | null; expiresAt: Date | null; sentAt: Date | null; resendCount: number };
  joinedAt: Date | null;
  suspension: { at: Date | null; reason: string | null; bySource: string | null; byName: string | null } | null;
  ended: { at: Date | null; reason: string | null; note: string | null } | null;
  createdAt: Date | null;
}

export function assignmentsFromRow(row: MemberRowFacts): TeamRoleAssignment[] {
  const out: TeamRoleAssignment[] = [];
  for (const role of row.roles ?? []) {
    if (role.kind === 'preset' && role.key) out.push({ kind: 'preset', key: role.key });
    else if (role.kind === 'custom' && role.role_id) out.push({ kind: 'custom', role_id: String(role.role_id) });
  }
  return out;
}

export function memberView(
  row: MemberRowFacts,
  customRoles: ReadonlyArray<{ id: string; name: string }>,
  language: Language,
  person: PersonFacts,
  now: Date,
): MemberView {
  const businessType = row.business_type as TeamBusinessType;
  const customName = new Map(customRoles.map((role) => [role.id, role.name]));
  const roles: MemberView['roles'] = assignmentsFromRow(row).map((role) => {
    if (role.kind === 'preset') {
      const preset = findPreset(businessType, role.key);
      return { kind: 'preset', key: role.key, label: preset ? (preset.labels[language] ?? preset.labels.en) : role.key };
    }
    const roleId = String(role.role_id);
    return { kind: 'custom', roleId, label: customName.get(roleId) ?? null };
  });
  const scope = scopeToJson(scopeFromRow(row.scope ?? null));
  return {
    id: String(row._id),
    status: row.status,
    invitationLive: row.status === 'invited' ? isInvitationLive(row, now) : null,
    displayName: row.display_name ?? person.name ?? null,
    avatar: person.avatar ?? null,
    roles,
    roleLabels: roles.map((role) => role.label).filter((label): label is string => !!label),
    scope,
    scopeSummary: { all: scope.all, locations: scope.locations.length, includeUnlocated: scope.includeUnlocated },
    extraTopics: [...(row.extra_topics ?? [])],
    channels: { whatsapp: person.whatsapp, telegram: person.telegram },
    invite: {
      channel: row.invite?.channel ?? null,
      address: row.invite?.address ?? null,
      expiresAt: row.invite?.expires_at ?? null,
      sentAt: row.invite?.sent_at ?? null,
      resendCount: row.invite?.resend_count ?? 0,
    },
    joinedAt: row.joined_at ?? null,
    suspension: row.status === 'suspended'
      ? { at: row.suspended_at ?? null, reason: row.suspended_reason ?? null, bySource: row.suspended_by_source ?? null, byName: row.suspended_by_name ?? null }
      : null,
    ended: row.status === 'removed'
      ? { at: row.ended_at ?? null, reason: row.ended_reason ?? null, note: row.ended_note ?? null }
      : null,
    createdAt: row.created_at ?? null,
  };
}

/** The changed fields of a row, for a `team_member_events` before/after — never the token. */
export function eventSnapshot(row: Pick<MemberRowFacts, 'status' | 'roles' | 'scope' | 'extra_topics'> & { suspended_reason?: string | null }): Record<string, unknown> {
  return {
    status: row.status,
    roles: (row.roles ?? []).map((role) => (role.kind === 'preset' ? { kind: 'preset', key: role.key } : { kind: 'custom', role_id: role.role_id ? String(role.role_id) : null })),
    scope: scopeToJson(scopeFromRow(row.scope ?? null)),
    extra_topics: [...(row.extra_topics ?? [])],
  };
}
