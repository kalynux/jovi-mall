/**
 * Test: an account is created in the language that was on screen.
 *
 * Follows the scripts/test convention — plain ts-node, hand-rolled asserts, no framework.
 * DB-free: the real schemas and the real `AuthService.register` / `addRole` run; only the
 * repositories are replaced, by ones that build the real model without saving it.
 *
 * ── The defect this pins ─────────────────────────────────────────────────────
 *
 * Neither route wrote a language, so every profile took the model default (`en`) and a
 * French-speaking vendor got their first WhatsApp code in English.
 *
 * Run: npm run test:signup-language
 */
import { Types } from 'mongoose';
import { AddRoleSchema, RegisterSchema } from '../../src/modules/auth/auth.schemas';
import { AuthService } from '../../src/modules/auth/auth.service';
import { CustomerModel } from '../../src/modules/customers/customer.model';
import { VendorModel } from '../../src/modules/vendors/vendor.model';
import { DeliveryAgencyModel } from '../../src/modules/delivery/delivery-agency.model';
import { DeliveryAgentModel } from '../../src/modules/agents/models/agent.model';

let passed = 0;
let failed = 0;

function eq(name: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    console.log(`  ✅ ${name}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${name} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    failed++;
  }
}

const ROLES = ['vendor', 'agency', 'agent', 'customer'] as const;
type Role = (typeof ROLES)[number];

/** A repository that finds nobody and builds the real document without saving it. */
const unsaved = (Model: new (data: object) => object) => ({
  findByUserId: async () => null,
  create: async (data: object) => new Model(data),
});

function service(): AuthService {
  const user = { _id: new Types.ObjectId(), login_phone: '+237670000000', roles: [] as string[] };
  return Object.assign(new AuthService(), {
    userRepo: {
      findByPhone: async () => null,
      findByEmail: async () => null,
      findById: async () => user,
      create: async () => user,
      addRoleToUser: async () => undefined,
    },
    customerRepo: unsaved(CustomerModel as never),
    vendorRepo: unsaved(VendorModel as never),
    agencyRepo: unsaved(DeliveryAgencyModel as never),
    agentRepo: unsaved(DeliveryAgentModel as never),
    storeProvisioning: { ensureStoreForVendor: async () => undefined },
    magazinProvisioning: { ensureMagazinForAgency: async () => undefined },
    issueTokenPair: () => ({ accessToken: 'a', refreshToken: 'r' }),
  });
}

const languageOf = (role: Role, entity: any): string =>
  role === 'customer' ? entity.preferences.language : entity.preferred_language;

async function registered(role: Role, extra: object): Promise<any> {
  const input = RegisterSchema.parse({
    phone: '+237670000000', name: 'Ada', password: 'secret1', role, terms_accepted: true, ...extra,
  });
  return (await service().register(input)).role_entity;
}

async function added(role: Role, extra: object): Promise<any> {
  const input = AddRoleSchema.parse({ name: 'Ada', role, terms_accepted: true, ...extra });
  return (await service().addRole(String(new Types.ObjectId()), input, 1)).role_entity;
}

async function main(): Promise<void> {
  for (const [route, create] of [['register', registered], ['add-role', added]] as const) {
    console.log(`\n── ${route} ──\n`);
    for (const role of ROLES) {
      eq(`${role}: French on screen → fr`, languageOf(role, await create(role, { preferred_language: 'fr' })), 'fr');
      eq(`${role}: nothing sent (an older app) → en`, languageOf(role, await create(role, {})), 'en');
    }
    eq('a service provider too', (await create('vendor', { vendorKind: 'provider', preferred_language: 'fr' })).preferred_language, 'fr');
    for (const bad of ['de', 'fr-FR', '', null, 7]) {
      eq(`${JSON.stringify(bad)} is ignored, never refused`, (await create('vendor', { preferred_language: bad })).preferred_language, 'en');
    }
    const { currency, language } = (await create('customer', { preferred_language: 'fr' })).preferences;
    eq('a customer keeps the other default preferences', { currency, language }, { currency: 'XAF', language: 'fr' });
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
