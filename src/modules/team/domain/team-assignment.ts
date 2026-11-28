import {
  TeamBusinessType,
  TeamRoleAssignment,
  TeamVendorKind,
  customRoleViolation,
  findPermission,
  grantablePermissionsFor,
} from './team-permission.catalog';
import { MAX_ROLES_PER_MEMBER, MIN_ROLES_PER_MEMBER, findPreset, presetsFor, resolvePermissions } from './team-presets';
import { isTopicKey, topicsFor } from './team-notification-topics';

/**
 * What an owner may hand a team member — roles, locations, extra topics — the PURE rules
 * (TEAM-ACCOUNTS-PLAN § WP-4). Everything reads the LIVE catalog (`team-permission.catalog.ts`,
 * `team-presets.ts`, `team-notification-topics.ts`); no key list is repeated here, so a key added
 * to the catalog is grantable and validated the day it lands.
 *
 * A violation is returned, never thrown, as `{ code, details }`; the service turns it into the
 * § 3.7 error. That keeps every refusal drivable from `test:team-api` without Express or Mongo.
 */

export interface Violation {
  code:
    | 'TEAM_PERMISSION_UNKNOWN'
    | 'TEAM_PERMISSION_OWNER_ONLY'
    | 'TEAM_LOCATION_UNKNOWN'
    | 'VALIDATION_ERROR';
  status: 400 | 422;
  details: Record<string, unknown>;
}

/** A role assignment as the API receives it. */
export type RoleAssignmentInput =
  | { kind: 'preset'; key: string }
  | { kind: 'custom'; roleId: string };

/** The slice of a `team_roles` row these rules read. */
export interface CustomRoleFacts {
  id: string;
  name?: string;
  permissions: readonly string[];
}

/** Stored form of the assignments (`team_members.roles`). */
export function toStoredRoles(roles: readonly RoleAssignmentInput[]): TeamRoleAssignment[] {
  return roles.map((role) =>
    role.kind === 'preset' ? { kind: 'preset', key: role.key } : { kind: 'custom', role_id: role.roleId });
}

/**
 * Can these roles be given? 1–5 distinct roles (R5-6); every preset exists for this business type;
 * every custom role belongs to this business (the caller passes only the rows found in it); and no
 * custom role names an owner-only key — impossible for a row written through the API, re-checked
 * because a role is a stored list and the catalog can move.
 */
export function roleAssignmentViolation(
  businessType: TeamBusinessType,
  roles: readonly RoleAssignmentInput[],
  customRolesFound: readonly CustomRoleFacts[],
): Violation | null {
  if (roles.length < MIN_ROLES_PER_MEMBER || roles.length > MAX_ROLES_PER_MEMBER) {
    return { code: 'VALIDATION_ERROR', status: 400, details: { field: 'roles', min: MIN_ROLES_PER_MEMBER, max: MAX_ROLES_PER_MEMBER } };
  }
  const seen = new Set<string>();
  for (const role of roles) {
    const id = role.kind === 'preset' ? `preset:${role.key}` : `custom:${role.roleId}`;
    if (seen.has(id)) return { code: 'VALIDATION_ERROR', status: 400, details: { field: 'roles', duplicate: id } };
    seen.add(id);
  }

  const unknownPresets = roles
    .filter((role): role is { kind: 'preset'; key: string } => role.kind === 'preset')
    .filter((role) => !findPreset(businessType, role.key))
    .map((role) => role.key);
  const found = new Map(customRolesFound.map((role) => [String(role.id), role]));
  const unknownCustom = roles
    .filter((role): role is { kind: 'custom'; roleId: string } => role.kind === 'custom')
    .filter((role) => !found.has(String(role.roleId)))
    .map((role) => role.roleId);
  if (unknownPresets.length || unknownCustom.length) {
    return { code: 'TEAM_PERMISSION_UNKNOWN', status: 422, details: { keys: [...unknownPresets, ...unknownCustom] } };
  }

  for (const role of roles) {
    if (role.kind !== 'custom') continue;
    const violation = customRoleViolation(businessType, found.get(String(role.roleId))!.permissions);
    if (violation?.reason === 'ownerOnly') {
      return { code: 'TEAM_PERMISSION_OWNER_ONLY', status: 422, details: { keys: violation.keys } };
    }
  }
  return null;
}

/** Can this list of keys be stored in a custom role? (unknown wins over ownerOnly, as in the catalog). */
export function customRoleContentViolation(businessType: TeamBusinessType, keys: readonly string[]): Violation | null {
  if (keys.length === 0) return { code: 'VALIDATION_ERROR', status: 400, details: { field: 'permissions', min: 1 } };
  const violation = customRoleViolation(businessType, keys);
  if (!violation) return null;
  return violation.reason === 'unknown'
    ? { code: 'TEAM_PERMISSION_UNKNOWN', status: 422, details: { keys: violation.keys } }
    : { code: 'TEAM_PERMISSION_OWNER_ONLY', status: 422, details: { keys: violation.keys } };
}

/** Extra topics must each exist in this business type's topic catalog. */
export function extraTopicsViolation(businessType: TeamBusinessType, topics: readonly string[]): Violation | null {
  const unknown = topics.filter((topic) => !isTopicKey(businessType, topic));
  return unknown.length ? { code: 'TEAM_PERMISSION_UNKNOWN', status: 422, details: { keys: unknown } } : null;
}

/** The permissions a set of assignments grants (same function `requireAuth` uses). */
export function permissionsOfAssignments(
  businessType: TeamBusinessType,
  roles: readonly TeamRoleAssignment[],
  customRoles: readonly CustomRoleFacts[],
  vendorKind: TeamVendorKind | null,
): ReadonlySet<string> {
  return resolvePermissions(
    roles,
    customRoles.map((role) => ({ _id: role.id, permissions: role.permissions })),
    businessType,
    vendorKind,
  );
}

/** Does a change of permissions take the live map away (agency `tracking.view`, D-10)? */
export function losesTrackingView(
  businessType: TeamBusinessType,
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): boolean {
  return businessType === 'agency' && before.has('tracking.view') && !after.has('tracking.view');
}

// ─── The catalog as the team screen shows it ─────────────────────────────────

export interface PermissionView {
  key: string;
  label: string;
  description: string;
  financial: boolean;
  locationScoped: boolean;
  locationRule: string | null;
  kind: string | null;
  /** The notification topics holding this key covers (D-3). */
  coveredTopics: string[];
}

/**
 * `GET /team/permissions` — the GRANTABLE catalog of this business type and vendor kind, from the
 * live catalog (owner-only keys are never grantable, so they are not listed; other-kind keys are
 * inert, so they are not listed either).
 */
export function permissionCatalogView(
  businessType: TeamBusinessType,
  vendorKind: TeamVendorKind | null,
): { permissions: PermissionView[]; topics: Array<{ key: string; permission: string; financial: boolean; locationMatch: string }> } {
  const topics = topicsFor(businessType);
  const permissions = grantablePermissionsFor(businessType, vendorKind).map((entry) => ({
    key: entry.key,
    label: entry.label,
    description: entry.description,
    financial: entry.financial === true,
    locationScoped: entry.locationScoped === true,
    locationRule: entry.locationRule ?? null,
    kind: entry.kind ?? null,
    coveredTopics: topics.filter((topic) => topic.permission === entry.key).map((topic) => topic.key),
  }));
  return {
    permissions,
    topics: topics.map((topic) => ({
      key: topic.key,
      permission: topic.permission,
      financial: findPermission(businessType, topic.permission)?.financial === true,
      locationMatch: topic.locationMatch,
    })),
  };
}

/** The presets of this business type, read-only, for `GET /team/roles`. */
export function presetViews(businessType: TeamBusinessType, vendorKind: TeamVendorKind | null): Array<{
  kind: 'preset'; key: string; labels: Record<string, string>; description: string; permissions: string[];
}> {
  return presetsFor(businessType).map((preset) => ({
    kind: 'preset',
    key: preset.key,
    labels: { ...preset.labels },
    description: preset.description,
    // What the preset actually grants this business: other-kind keys are inert, so not shown.
    permissions: [...resolvePermissions([{ kind: 'preset', key: preset.key }], [], businessType, vendorKind)],
  }));
}
