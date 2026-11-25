/**
 * Team accounts — the public surface of the module (TEAM-ACCOUNTS-PLAN).
 *
 * ⚠ KEEP THIS BARREL LIGHT. It is imported by `requireAuth` and by the permission middleware,
 * which sit under every authenticated route. It must export **domain + models + repositories
 * only** — never a service that imports `AuthService`, the mail chain, the notification stacks
 * or `orders/`. A barrel that reached `AuthService` is how the agents module produced an
 * "is not a constructor" crash at boot (a circular import resolving to `undefined`).
 *
 * Services are imported from their own files by the routes that use them.
 */
export * from './domain/team-scope.types';
export * from './domain/team-location';
export * from './domain/team-permission.catalog';
export * from './domain/team-presets';
export * from './domain/team-notification-topics';
export * from './domain/team-context.types';

export * from './models/team-member.model';
export * from './models/team-role.model';
export * from './models/team-member-event.model';
export * from './models/team-activity.model';

export * from './repositories/team-member.repository';
export * from './repositories/team-role.repository';
export * from './repositories/team-member-event.repository';
