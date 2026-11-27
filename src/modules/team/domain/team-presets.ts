import { Language } from '../../../core/constants/languages';
import {
  CustomRolePermissions,
  TeamBusinessType,
  TeamRoleAssignment,
  TeamVendorKind,
  findPermission,
  permissionAppliesToKind,
  permissionsFor,
} from './team-permission.catalog';

/**
 * Preset roles — CODE, not data (TEAM-ACCOUNTS-PLAN § 3.3, owner R5-4).
 *
 * A preset is a named list of catalog keys every business gets for free. They are not rows:
 * a business cannot edit or delete one, and changing one here changes it for everybody at the
 * next deploy — which is the point of keeping them in code.
 *
 * ── Two rules the owner set (D-5), pinned by `test:team` ───────────────────────
 *   - NO preset contains a `financial` key. Money access is granted by name, on purpose.
 *     The Accountant preset (O-1) is therefore orders + sales analytics; the invite screen
 *     suggests adding money access when it is chosen.
 *   - NO preset contains an `ownerOnly` key. Nothing can.
 *
 * `manager` is DERIVED ("every key that is neither financial nor ownerOnly"), so a key added to
 * the catalog reaches managers without anyone remembering to list it here — and a financial or
 * owner-only key can never leak into it.
 *
 * Labels ship in the five catalog languages because role names travel in invitations, which are
 * written in the recipient's language.
 */
export type PresetLabels = Record<Language, string>;

export interface TeamPreset {
  key: string;
  businessType: TeamBusinessType;
  labels: PresetLabels;
  /** One line for the team screen (English; the dashboards translate their own copy). */
  description: string;
  permissions: readonly string[];
}

const managerKeys = (businessType: TeamBusinessType): string[] =>
  permissionsFor(businessType)
    .filter((entry) => !entry.financial && !entry.ownerOnly)
    .map((entry) => entry.key);

export const VENDOR_PRESETS: readonly TeamPreset[] = Object.freeze([
  {
    key: 'manager',
    businessType: 'vendor',
    labels: { en: 'Manager', fr: 'Gérant', pt: 'Gerente', es: 'Gerente', ar: 'مدير' },
    description: 'Everything except money, the plan and what only the owner can do.',
    permissions: managerKeys('vendor'),
  },
  {
    key: 'order_handler',
    businessType: 'vendor',
    labels: {
      en: 'Order handler',
      fr: 'Gestionnaire des commandes',
      pt: 'Gestor de encomendas',
      es: 'Gestor de pedidos',
      ar: 'مسؤول الطلبات',
    },
    description: 'Handles orders and bookings, sees customers and products, answers tickets.',
    permissions: [
      'orders.read',
      'orders.manage',
      'customers.read',
      'customers.manage',
      'bookings.read',
      'bookings.manage',
      'catalog.read',
      'tickets.manage',
    ],
  },
  {
    key: 'catalog_editor',
    businessType: 'vendor',
    labels: {
      en: 'Catalog editor',
      fr: 'Éditeur du catalogue',
      pt: 'Editor do catálogo',
      es: 'Editor del catálogo',
      ar: 'محرر الكتالوج',
    },
    description: 'Edits products, stock and the business page.',
    permissions: ['catalog.read', 'catalog.manage', 'inventory.manage', 'store.edit'],
  },
  {
    key: 'accountant',
    businessType: 'vendor',
    labels: { en: 'Accountant', fr: 'Comptable', pt: 'Contabilista', es: 'Contable', ar: 'محاسب' },
    description:
      'Sees orders and sales figures. Money access is not included — add it by name if needed.',
    permissions: ['orders.read', 'analytics.read'],
  },
  {
    key: 'support',
    businessType: 'vendor',
    labels: {
      en: 'Support',
      fr: 'Service client',
      pt: 'Apoio ao cliente',
      es: 'Atención al cliente',
      ar: 'خدمة العملاء',
    },
    description: 'Answers tickets and reviews; sees orders, bookings, customers and leads.',
    permissions: [
      'tickets.manage',
      'reviews.reply',
      'orders.read',
      'bookings.read',
      'customers.read',
      'leads.read',
    ],
  },
]);

export const AGENCY_PRESETS: readonly TeamPreset[] = Object.freeze([
  {
    key: 'manager',
    businessType: 'agency',
    labels: { en: 'Manager', fr: 'Gérant', pt: 'Gerente', es: 'Gerente', ar: 'مدير' },
    description: 'Everything except money, the plan and what only the owner can do.',
    permissions: managerKeys('agency'),
  },
  {
    key: 'dispatcher',
    businessType: 'agency',
    labels: {
      en: 'Dispatcher',
      fr: 'Répartiteur',
      pt: 'Despachante',
      es: 'Despachador',
      ar: 'منسق التوصيل',
    },
    description: 'Assigns and follows deliveries, sees the live map and the agents, answers tickets.',
    permissions: [
      'shipments.read',
      'shipments.dispatch',
      'tracking.view',
      'agents.read',
      'tickets.manage',
    ],
  },
  {
    key: 'warehouse',
    businessType: 'agency',
    labels: {
      en: 'Warehouse clerk',
      fr: 'Magasinier',
      pt: 'Fiel de armazém',
      es: 'Encargado de almacén',
      ar: 'أمين المستودع',
    },
    description: 'Manages depot stock and sees deliveries.',
    permissions: ['inventory.manage', 'shipments.read'],
  },
  {
    key: 'accountant',
    businessType: 'agency',
    labels: { en: 'Accountant', fr: 'Comptable', pt: 'Contabilista', es: 'Contable', ar: 'محاسب' },
    description:
      'Sees deliveries and activity figures. Money access is not included — add it by name if needed.',
    permissions: ['analytics.read', 'shipments.read'],
  },
  {
    key: 'support',
    businessType: 'agency',
    labels: {
      en: 'Support',
      fr: 'Service client',
      pt: 'Apoio ao cliente',
      es: 'Atención al cliente',
      ar: 'خدمة العملاء',
    },
    description: 'Answers tickets and reviews; sees deliveries.',
    permissions: ['tickets.manage', 'reviews.reply', 'shipments.read'],
  },
]);

const PRESETS: Record<TeamBusinessType, readonly TeamPreset[]> = Object.freeze({
  vendor: VENDOR_PRESETS,
  agency: AGENCY_PRESETS,
});

export function presetsFor(businessType: TeamBusinessType): readonly TeamPreset[] {
  return PRESETS[businessType];
}

export function findPreset(businessType: TeamBusinessType, key: string): TeamPreset | undefined {
  return PRESETS[businessType].find((preset) => preset.key === key);
}

/** A member holds between one and five roles (R5-6). */
export const MIN_ROLES_PER_MEMBER = 1;
export const MAX_ROLES_PER_MEMBER = 5;

const customRoleId = (role: CustomRolePermissions): string | null => {
  const raw = role._id ?? role.id;
  return raw === undefined || raw === null ? null : String(raw);
};

/**
 * The permissions a member ACTUALLY holds: the union of every role (R5-6), minus anything that
 * may not be granted.
 *
 * Three things are dropped on the way out, whatever a stored role says:
 *   - a key that is not in the catalog of this business type (a key retired from the catalog,
 *     or a row written for the other business type);
 *   - an `ownerOnly` key — it can never be granted, so a role naming one grants nothing by it;
 *   - for a vendor, a key of the OTHER vendor kind — inert, because the routes refuse it anyway.
 *
 * A role that cannot be resolved (an unknown preset key, a custom role that was deleted)
 * contributes nothing rather than failing the request: the member simply holds less.
 *
 * @param customRoles the `team_roles` rows named by the member's custom assignments
 * @param vendorKind  the vendor's kind; pass null/undefined for an agency
 */
export function resolvePermissions(
  roles: readonly TeamRoleAssignment[],
  customRoles: readonly CustomRolePermissions[],
  businessType: TeamBusinessType,
  vendorKind?: TeamVendorKind | null,
): ReadonlySet<string> {
  const customById = new Map<string, CustomRolePermissions>();
  for (const role of customRoles) {
    const id = customRoleId(role);
    if (id) customById.set(id, role);
  }

  const granted = new Set<string>();
  for (const assignment of roles) {
    const keys =
      assignment.kind === 'preset'
        ? findPreset(businessType, assignment.key)?.permissions ?? []
        : customById.get(String(assignment.role_id))?.permissions ?? [];

    for (const key of keys) {
      const entry = findPermission(businessType, key);
      if (!entry || entry.ownerOnly) continue;
      if (!permissionAppliesToKind(entry, vendorKind)) continue;
      granted.add(key);
    }
  }
  return granted;
}

/**
 * The label of each role a member holds, in one language — for invitations, the workspace
 * picker and the team screen. A custom role shows its own name; an unresolvable role is skipped.
 */
export function roleLabels(
  roles: readonly TeamRoleAssignment[],
  customRoles: ReadonlyArray<CustomRolePermissions & { name?: string }>,
  businessType: TeamBusinessType,
  language: Language,
): string[] {
  const labels: string[] = [];
  for (const assignment of roles) {
    if (assignment.kind === 'preset') {
      const preset = findPreset(businessType, assignment.key);
      if (preset) labels.push(preset.labels[language] ?? preset.labels.en);
      continue;
    }
    const wanted = String(assignment.role_id);
    const custom = customRoles.find((role) => customRoleId(role) === wanted);
    if (custom?.name) labels.push(custom.name);
  }
  return labels;
}
