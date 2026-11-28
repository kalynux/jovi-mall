import { Types } from 'mongoose';
import { Language, SUPPORTED_LANGUAGES } from '../../../core/constants/languages';
import { CustomerModel } from '../../customers/customer.model';
import { VendorModel } from '../../vendors/vendor.model';
import { DeliveryAgencyModel } from '../../delivery/delivery-agency.model';
import { DeliveryAgentModel } from '../../agents/models/agent.model';
import { StoreModel } from '../../store/models/store.model';
import { AgencyMagazinModel } from '../../magazin/models/magazin.model';
import { ChannelConnectionModel } from '../../channel-connections/channel-connection.model';
import { FileRepositoryMongo } from '../../catalog/repositories/mongo/file.repository.mongo';
import { resolveFileDetails } from '../../catalog/read-models/file-detail.resolver';
import { getStorageProvider } from '../../../core/storage';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import { PersonFacts } from '../domain/team-member-view';

/**
 * Who a team row is about, and what the business is called — batch reads for the team screen,
 * the invitation preview and the invitation copy (TEAM-ACCOUNTS-PLAN § WP-4).
 *
 * A `users` row carries no name. A person's name lives on their own profiles (customer `name`,
 * vendor / agency `display_name`, agent `name`), and a person created by an invitation has no
 * profile at all — which is why the team row snapshots `display_name` at acceptance and that
 * snapshot wins over everything here.
 */

const fileRepo = new FileRepositoryMongo();

const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);

export async function peopleFacts(userIds: ReadonlyArray<string>): Promise<Map<string, PersonFacts>> {
  const ids = [...new Set(userIds.filter((id) => Types.ObjectId.isValid(id)))];
  const out = new Map<string, PersonFacts>();
  if (ids.length === 0) return out;

  const [customers, vendors, agencies, agents, connections] = await Promise.all([
    CustomerModel.find({ user_id: { $in: ids } }).select('user_id name avatar_file_id').lean<Array<{ user_id: unknown; name?: string; avatar_file_id?: unknown }>>(),
    VendorModel.find({ user_id: { $in: ids } }).select('user_id display_name avatar_file_id').lean<Array<{ user_id: unknown; display_name?: string; avatar_file_id?: unknown }>>(),
    DeliveryAgencyModel.find({ user_id: { $in: ids } }).select('user_id display_name').lean<Array<{ user_id: unknown; display_name?: string }>>(),
    DeliveryAgentModel.find({ user_id: { $in: ids } }).select('user_id name').lean<Array<{ user_id: unknown; name?: string }>>(),
    ChannelConnectionModel.find({ user_id: { $in: ids } }).select('user_id channel').lean<Array<{ user_id: unknown; channel: string }>>(),
  ]);

  const avatarIds: string[] = [];
  for (const id of ids) {
    const customer = customers.find((row) => String(row.user_id) === id);
    const vendor = vendors.find((row) => String(row.user_id) === id);
    const avatarId = customer?.avatar_file_id ? String(customer.avatar_file_id) : vendor?.avatar_file_id ? String(vendor.avatar_file_id) : null;
    if (avatarId) avatarIds.push(avatarId);
    out.set(id, {
      name: customer?.name
        ?? vendor?.display_name
        ?? agencies.find((row) => String(row.user_id) === id)?.display_name
        ?? agents.find((row) => String(row.user_id) === id)?.name
        ?? null,
      avatar: avatarId,
      whatsapp: connections.some((row) => String(row.user_id) === id && row.channel === 'whatsapp'),
      telegram: connections.some((row) => String(row.user_id) === id && row.channel === 'telegram'),
    });
  }

  if (avatarIds.length > 0) {
    const files = await resolveFileDetails(avatarIds, fileRepo, getStorageProvider());
    for (const facts of out.values()) {
      facts.avatar = typeof facts.avatar === 'string' ? files.get(facts.avatar) ?? null : null;
    }
  }
  return out;
}

/** One person's name, from their own profiles (null when they hold none). */
export async function personName(userId: string): Promise<string | null> {
  return (await peopleFacts([userId])).get(userId)?.name ?? null;
}

/** A person's own language: their customer profile first, then any other profile; null if none. */
export async function personLanguage(userId: string): Promise<Language | null> {
  if (!Types.ObjectId.isValid(userId)) return null;
  const [customer, vendor, agency, agent] = await Promise.all([
    CustomerModel.findOne({ user_id: userId }).select('preferences.language').lean<{ preferences?: { language?: string } }>(),
    VendorModel.findOne({ user_id: userId }).select('preferred_language').lean<{ preferred_language?: string }>(),
    DeliveryAgencyModel.findOne({ user_id: userId }).select('preferred_language').lean<{ preferred_language?: string }>(),
    DeliveryAgentModel.findOne({ user_id: userId }).select('preferred_language').lean<{ preferred_language?: string }>(),
  ]);
  for (const candidate of [customer?.preferences?.language, vendor?.preferred_language, agency?.preferred_language, agent?.preferred_language]) {
    if (isLanguage(candidate)) return candidate;
  }
  return null;
}

export interface BusinessIdentity {
  /** Store (vendor) / Magazin (agency) name, else the account's display name. */
  name: string;
  logo: unknown | null;
  language: Language;
  /** The owner's `users._id`. */
  ownerUserId: string | null;
  vendorKind: string | null;
  exists: boolean;
  closed: boolean;
}

/** The business's public identity — the Store for a vendor, the Magazin for an agency. */
export async function businessIdentity(businessType: TeamBusinessType, businessId: string): Promise<BusinessIdentity> {
  const empty: BusinessIdentity = { name: 'Wi-Mall', logo: null, language: 'en', ownerUserId: null, vendorKind: null, exists: false, closed: false };
  if (!Types.ObjectId.isValid(businessId)) return empty;

  const account = businessType === 'vendor'
    ? await VendorModel.findById(businessId).select('user_id display_name preferred_language kind closed_at').lean<{ user_id?: unknown; display_name?: string; preferred_language?: string; kind?: string; closed_at?: Date | null }>()
    : await DeliveryAgencyModel.findById(businessId).select('user_id display_name preferred_language closed_at').lean<{ user_id?: unknown; display_name?: string; preferred_language?: string; closed_at?: Date | null }>();
  if (!account) return empty;

  const surface = businessType === 'vendor'
    ? await StoreModel.findOne({ vendor_id: businessId }).select('name logo_file_id').lean<{ name?: string; logo_file_id?: unknown }>()
    : await AgencyMagazinModel.findOne({ agency_id: businessId }).select('name logo_file_id').lean<{ name?: string; logo_file_id?: unknown }>();
  const logoId = surface?.logo_file_id ? String(surface.logo_file_id) : null;
  const logos = logoId ? await resolveFileDetails([logoId], fileRepo, getStorageProvider()) : new Map();

  return {
    name: surface?.name?.trim() || account.display_name?.trim() || 'Wi-Mall',
    logo: (logoId && logos.get(logoId)) || null,
    language: isLanguage(account.preferred_language) ? account.preferred_language : 'en',
    ownerUserId: account.user_id ? String(account.user_id) : null,
    vendorKind: businessType === 'vendor' ? ((account as { kind?: string }).kind ?? 'seller') : null,
    exists: true,
    closed: !!account.closed_at,
  };
}
