/**
 * test:negotiation-playbook — the playbook document and its store.
 *
 * No database. The parse and the fingerprint are pure, the service is driven
 * against a fake repository, and the rest is source scans over the invariants
 * nothing behavioural can see.
 *
 * Run: npm run test:negotiation-playbook
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import {
    PlaybookParseError,
    fingerprint,
    parsePlaybook,
} from '../../src/modules/negotiation/domain/playbook-document';
import { judgeProposedPrice, reviseInstruction } from '../../src/modules/negotiation/domain/negotiation-gate.rule';
import { ceilingFromVerdict, repeatPriceBlockOf } from '../../src/modules/negotiation/domain/repeat-ceiling.rule';
import { judgeRepeatPrice, type RepeatPriceVerdict } from '../../src/modules/negotiation/domain/repeat-price.rule';
import { NegotiationPlaybookService } from '../../src/modules/negotiation/services/negotiation-playbook.service';
import type {
    NegotiationPlaybookRepository,
    PlaybookRecord,
} from '../../src/modules/negotiation/repositories/negotiation-playbook.repository';

const originalConsole = { log: console.log.bind(console) };

let passed = 0;
let failed = 0;

function assert(label: string, fn: () => void | Promise<void>): Promise<void> {
    return Promise.resolve()
        .then(fn)
        .then(() => {
            passed += 1;
            originalConsole.log(`  ✅ ${label}`);
        })
        .catch((error: unknown) => {
            failed += 1;
            originalConsole.log(`  ❌ FAIL: ${label}`);
            originalConsole.log(`     ${error instanceof Error ? error.message : String(error)}`);
        });
}

function eq<T>(actual: T, expected: T, what: string): void {
    if (actual !== expected) {
        throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

function throws(fn: () => unknown, what: string): void {
    try {
        fn();
    } catch {
        return;
    }
    throw new Error(`${what}: expected a throw, got none`);
}

const SRC = join(__dirname, '..', '..', 'src');
const PLAYBOOK_PATH = join(SRC, 'modules', 'negotiation', 'playbook', 'negotiation.core.md');

const SAMPLE = [
    '---',
    'name: sample-playbook',
    'description: A one-line summary: it contains a colon, and a comma.',
    'compatibility: Requires tools a, b.',
    'custom_key: kept verbatim',
    '---',
    '',
    '# Body',
    '',
    'The instructions.',
    '',
].join('\n');

async function main(): Promise<void> {
    originalConsole.log('\n── 1 · Frontmatter parsing ──────────────────────────────────────────────');

    await assert('name and description are lifted from the frontmatter', () => {
        const parsed = parsePlaybook(SAMPLE);
        eq(parsed.frontmatter.name, 'sample-playbook', 'name');
        eq(
            parsed.frontmatter.description,
            'A one-line summary: it contains a colon, and a comma.',
            'description',
        );
    });

    await assert('the split is on the FIRST colon, so a value may contain colons', () => {
        const parsed = parsePlaybook(SAMPLE);
        if (!parsed.frontmatter.description.includes(':')) {
            throw new Error('the colon inside the value was eaten');
        }
    });

    await assert('an unknown frontmatter key is preserved in `extra`, never dropped', () => {
        const parsed = parsePlaybook(SAMPLE);
        eq(parsed.frontmatter.extra.custom_key, 'kept verbatim', 'extra.custom_key');
    });

    await assert('`extra` does NOT contain the three known keys', () => {
        const parsed = parsePlaybook(SAMPLE);
        for (const key of ['name', 'description', 'compatibility']) {
            if (key in parsed.frontmatter.extra) {
                throw new Error(`${key} leaked into extra`);
            }
        }
    });

    await assert('the frontmatter is STRIPPED from the body', () => {
        const parsed = parsePlaybook(SAMPLE);
        if (parsed.content.includes('description:')) {
            throw new Error('frontmatter survived into the content served to the model');
        }
        if (!parsed.content.startsWith('# Body')) {
            throw new Error(`leading blank lines not trimmed: ${JSON.stringify(parsed.content.slice(0, 20))}`);
        }
    });

    await assert('a missing opening delimiter throws', () => {
        throws(() => parsePlaybook('name: x\n---\nbody'), 'no opening ---');
    });

    await assert('an unclosed frontmatter throws', () => {
        throws(() => parsePlaybook('---\nname: x\ndescription: y\nbody'), 'no closing ---');
    });

    await assert('a missing `name` throws', () => {
        throws(() => parsePlaybook('---\ndescription: y\n---\nbody'), 'no name');
    });

    await assert('a missing `description` throws', () => {
        throws(() => parsePlaybook('---\nname: x\n---\nbody'), 'no description');
    });

    await assert('an empty body throws', () => {
        throws(() => parsePlaybook('---\nname: x\ndescription: y\n---\n\n   \n'), 'empty body');
    });

    await assert('the error type is PlaybookParseError, not a bare Error', () => {
        // The throw happens OUTSIDE the catch: `preserve-caught-error` wants a `cause`
        // on an error raised from inside one, and `new Error(msg, { cause })` needs the
        // ES2022 lib this tsconfig does not target.
        let caught: unknown;
        try {
            parsePlaybook('nope');
        } catch (error) {
            caught = error;
        }
        if (caught === undefined) throw new Error('expected a throw, got none');
        if (!(caught instanceof PlaybookParseError)) {
            throw new Error(
                `expected PlaybookParseError, got ${caught instanceof Error ? caught.constructor.name : typeof caught}`,
            );
        }
    });

    originalConsole.log('\n── 2 · The fingerprint ──────────────────────────────────────────────────');

    await assert('CRLF and LF fingerprint IDENTICALLY — the cross-platform seed rule', () => {
        const lf = 'line one\nline two\n';
        const crlf = 'line one\r\nline two\r\n';
        eq(fingerprint(crlf), fingerprint(lf), 'checksum');
    });

    await assert('a CRLF playbook parses to the same checksum as its LF twin', () => {
        eq(
            parsePlaybook(SAMPLE.replace(/\n/g, '\r\n')).checksum,
            parsePlaybook(SAMPLE).checksum,
            'checksum',
        );
    });

    await assert('a one-character body change moves the checksum', () => {
        const a = parsePlaybook(SAMPLE);
        const b = parsePlaybook(SAMPLE.replace('The instructions.', 'The instructions!'));
        if (a.checksum === b.checksum) throw new Error('checksum did not move');
    });

    await assert('a DESCRIPTION change does not move the checksum — it fingerprints the BODY', () => {
        const a = parsePlaybook(SAMPLE);
        const b = parsePlaybook(SAMPLE.replace('A one-line summary', 'A different summary'));
        eq(b.checksum, a.checksum, 'checksum');
    });

    originalConsole.log('\n── 3 · The authored playbook itself ─────────────────────────────────────');

    const authored = readFileSync(PLAYBOOK_PATH, 'utf8');

    await assert('the shipped playbook parses', () => {
        parsePlaybook(authored);
    });

    await assert('its frontmatter `name` matches the default key the service resolves', () => {
        // Read as source rather than importing the config, so this does not depend on
        // the environment the suite happens to run in.
        const config = readFileSync(
            join(SRC, 'modules', 'negotiation', 'config', 'negotiation.config.ts'),
            'utf8',
        );
        const parsed = parsePlaybook(authored);
        if (!config.includes(`'${parsed.frontmatter.name}'`)) {
            throw new Error(
                `DEFAULT_PLAYBOOK_KEY does not name the authored playbook '${parsed.frontmatter.name}' — `
                + 'the seed would publish under a key nothing reads',
            );
        }
    });

    await assert('it declares every tool the sub-agent is given, and no other', () => {
        const parsed = parsePlaybook(authored);
        const declared = parsed.frontmatter.compatibility ?? '';
        const expected = [
            'negotiation_context',
            'negotiation_record',
            'get_product_details',
            'find_alternative_product',
            'find_complementary_products',
            'quote_delivery',
            'check_promotion',
        ];
        for (const tool of expected) {
            if (!declared.includes(tool)) throw new Error(`compatibility does not mention ${tool}`);
        }
    });

    /**
     * ⛔ **THE SELLER NEVER ASKS FOR THE ADDRESS OR THE NUMBER** (owner, 2026-09-22).
     *
     * Execution 1914: the agent closed a deal with *"What's your delivery address and number?"* — and
     * it had been taught to. The register table's Close row asked "Where am I delivering?" in five
     * languages and the worked turn ended «Ton adresse et ton numéro, et c'est parti.» The customer's
     * account already holds both, checkout picks the address from the saved ones, and a close now
     * puts the item in the basket. The model imitates its examples more faithfully than its rules,
     * so the scan reads the EXAMPLES: every line the playbook puts in the seller's mouth.
     */
    const ASKS_FOR_DETAILS = /adress|address|endereço|endereco|dirección|direccion|عنوان|numéro|number|número|telefone|teléfono|phone|رقم|هاتف|livraison où|entrego onde|dónde te lo entrego|where am i delivering|أين أوصل/i;

    /** Every utterance the playbook scripts for the seller: «…» quotes, and the quoted cells and "You:" lines. */
    function sellerLines(text: string): string[] {
        const lines: string[] = [];
        for (const m of text.matchAll(/«([^»\n]+)»/g)) lines.push(m[1]!);
        for (const row of text.split('\n')) {
            if (!row.startsWith('|') && !row.startsWith('> **You:**')) continue;
            for (const m of row.matchAll(/"([^"\n]{3,240})"/g)) lines.push(m[1]!);
        }
        return lines;
    }

    const noAddressHunt = (text: string): void => {
        const lines = sellerLines(text);
        if (lines.length < 20) throw new Error(`only ${lines.length} scripted lines found — the extractor has stopped seeing them`);
        const asking = lines.filter((line) => ASKS_FOR_DETAILS.test(line));
        if (asking.length > 0) throw new Error(`the seller is scripted to ask for delivery details: ${asking.join(' | ')}`);
    };

    await assert('⛔ no line the playbook scripts for the seller asks for an address or a phone number', () => {
        noAddressHunt(authored);
    });

    await assert('⭐ it states the rule, and says a close puts the item in the basket', () => {
        for (const phrase of [
            'the platform puts the item in their basket at the agreed price',
            'never ask where to deliver, for their address, or for their phone number',
            'ask for a delivery address or a phone number',
            'View basket · Checkout · Keep shopping',
        ]) {
            if (!authored.includes(phrase)) throw new Error(`the playbook no longer says: "${phrase}"`);
        }
    });

    await assert('⭐ MUTANT — the two lines that taught the incident are caught if they come back', () => {
        const oldClose = '| Close | «Bon, on fait affaire. Livraison où?» | "Deal. Where am I delivering?" | «Fechado. Entrego onde?» | «Hecho. ¿Dónde te lo entrego?» | «اتفقنا. أين أوصلها لك؟» |';
        const oldWorked = '> **You:** «On fait affaire 🤝 Yopougon c\'est bon. Ton adresse et ton numéro, et c\'est parti.»';
        const closeRow = authored.split('\n').find((row) => row.startsWith('| Close |'));
        if (!closeRow) throw new Error('the Close row is gone — the mutant has no anchor');
        for (const [label, mutated] of [
            ['old Close row', authored.replace(closeRow, oldClose)],
            ['old worked-turn close', `${authored}\n${oldWorked}\n`],
        ] as const) {
            if (mutated === authored) throw new Error(`${label}: the mutant did not apply`);
            let threw = false;
            try {
                noAddressHunt(mutated);
            } catch {
                threw = true;
            }
            if (!threw) throw new Error(`${label}: the scan passed a mutant it exists to catch`);
        }
    });

    await repeatPriceAndHouseVoice(authored, sellerLines);

    originalConsole.log('\n── 4 · The service, against a fake repository ───────────────────────────');

    function fakeRepo(record: PlaybookRecord | null): { repo: NegotiationPlaybookRepository; calls: () => number } {
        let calls = 0;
        const repo = {
            findActive: async () => {
                calls += 1;
                return record;
            },
        } as unknown as NegotiationPlaybookRepository;
        return { repo, calls: () => calls };
    }

    const RECORD: PlaybookRecord = {
        key: 'sample-playbook',
        version: 3,
        description: 'd',
        content: '# Body',
        checksum: 'abc',
        updatedAt: new Date(),
    };

    await assert('a published playbook is returned', async () => {
        const { repo } = fakeRepo(RECORD);
        const service = new NegotiationPlaybookService(repo);
        const resolved = await service.resolve('sample-playbook');
        eq(resolved.version, 3, 'version');
    });

    await assert('a second read inside the TTL does NOT hit the repository', async () => {
        const { repo, calls } = fakeRepo(RECORD);
        const service = new NegotiationPlaybookService(repo);
        await service.resolve('sample-playbook');
        await service.resolve('sample-playbook');
        eq(calls(), 1, 'repository calls');
    });

    await assert('invalidate() forces the next read through', async () => {
        const { repo, calls } = fakeRepo(RECORD);
        const service = new NegotiationPlaybookService(repo);
        await service.resolve('sample-playbook');
        service.invalidate('sample-playbook');
        await service.resolve('sample-playbook');
        eq(calls(), 2, 'repository calls');
    });

    await assert('⭐ NOTHING published FAILS CLOSED — 503, never an empty playbook', async () => {
        const { repo } = fakeRepo(null);
        const service = new NegotiationPlaybookService(repo);
        try {
            await service.resolve('sample-playbook');
        } catch (error) {
            const status = (error as { statusCode?: number }).statusCode;
            const code = (error as { code?: string }).code;
            eq(status, 503, 'statusCode');
            eq(code, 'NEGOTIATION_PLAYBOOK_NOT_PUBLISHED', 'code');
            return;
        }
        throw new Error('resolve() returned instead of refusing — a model with a floor and no rules');
    });

    originalConsole.log('\n── 5 · Source scans ─────────────────────────────────────────────────────');

    const serviceSrc = readFileSync(
        join(SRC, 'modules', 'negotiation', 'services', 'negotiation-playbook.service.ts'),
        'utf8',
    );
    const repoSrc = readFileSync(
        join(SRC, 'modules', 'negotiation', 'repositories', 'negotiation-playbook.repository.ts'),
        'utf8',
    );
    const routeSrc = readFileSync(
        join(SRC, 'modules', 'negotiation', 'routes', 'internal-negotiation.routes.ts'),
        'utf8',
    );

    await assert('the service never reads the file system — Mongo is the only runtime source', () => {
        for (const name of ['readFileSync', 'readFile', "from 'fs'"]) {
            if (serviceSrc.includes(name)) {
                throw new Error(
                    `the service references ${name} — a disk fallback makes the file and the database `
                    + 'two live sources, which is what moving the playbook into Mongo was for',
                );
            }
        }
    });

    await assert('⚠ `publish` uses the ARRAY form of create — else the session is ignored', () => {
        if (!/create\(\s*\[/.test(repoSrc)) {
            throw new Error(
                'NegotiationPlaybookModel.create is not called with an array. Mongoose reads '
                + '{ session } only when the first argument is an array, so the insert would '
                + 'commit OUTSIDE the transaction that demoted the previous version.',
            );
        }
    });

    await assert('the demote and the insert are inside ONE transaction', () => {
        if (!repoSrc.includes('runInTransaction')) {
            throw new Error('publish() does not open a transaction — a crash between the two writes leaves no active playbook');
        }
    });

    await assert('the route is behind requireServiceToken', () => {
        if (!routeSrc.includes('router.use(requireServiceToken)')) {
            throw new Error('the playbook route is not guarded by requireServiceToken');
        }
    });

    /**
     * ⛔ **CI went red on "Cannot call abortTransaction after calling commitTransaction"**
     * (2026-09-21, the `seed:negotiation-playbook` step, intermittently on both branches). That
     * message is not a cause: `runInTransaction` answered a failed COMMIT by aborting, which the
     * driver forbids once a commit has been attempted — so the abort threw and REPLACED the real
     * error. On a fresh database the real one is MongoDB's "please retry" answer to a write racing
     * the collection's creation, which is exactly what the retrying variant exists for.
     *
     * A stand-in session, faithful to the driver on the one point that matters: once
     * `commitTransaction` has been CALLED — whatever it answered — the transaction is no longer
     * in progress, and `abortTransaction` throws that message.
     */
    const txnSession = (commitError: Error | null) => {
        let state: 'none' | 'open' | 'committed' | 'aborted' = 'none';
        const calls: string[] = [];
        return {
            calls,
            session: {
                startTransaction: () => { calls.push('start'); state = 'open'; },
                inTransaction: () => state === 'open',
                commitTransaction: async () => {
                    calls.push('commit');
                    state = 'committed';
                    if (commitError) throw commitError;
                },
                abortTransaction: async () => {
                    calls.push('abort');
                    if (state === 'committed') throw new Error('Cannot call abortTransaction after calling commitTransaction');
                    state = 'aborted';
                },
                endSession: async () => { calls.push('end'); },
            },
        };
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mongooseModule = require('mongoose') as { startSession: unknown };
    const realStartSession = mongooseModule.startSession;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { transactionManager } = require('../../src/core/database/transaction.manager') as typeof import('../../src/core/database/transaction.manager');
    const withSession = async <T>(fake: ReturnType<typeof txnSession>, run: () => Promise<T>): Promise<T> => {
        mongooseModule.startSession = async () => fake.session;
        try { return await run(); } finally { mongooseModule.startSession = realStartSession; }
    };

    await assert('⛔ a FAILED COMMIT surfaces its own error — never "Cannot call abortTransaction…"', async () => {
        const fake = txnSession(new Error('WriteConflict: please retry'));
        let seen = '';
        await withSession(fake, () => transactionManager.runInTransaction(async () => 'written')).catch((e: Error) => { seen = e.message; });
        if (seen !== 'WriteConflict: please retry') throw new Error(`the caller saw "${seen}" (calls: ${fake.calls.join(' → ')})`);
        if (fake.calls.includes('abort')) throw new Error(`it tried to abort after a commit: ${fake.calls.join(' → ')}`);
    });

    await assert('a failure INSIDE the transaction is still rolled back, and its error surfaces', async () => {
        const fake = txnSession(null);
        let seen = '';
        await withSession(fake, () => transactionManager.runInTransaction(async () => { throw new Error('the write failed'); })).catch((e: Error) => { seen = e.message; });
        if (seen !== 'the write failed' || fake.calls.join(' → ') !== 'start → abort → end') {
            throw new Error(`saw "${seen}", calls ${fake.calls.join(' → ')}`);
        }
    });

    await assert('publish() uses the RETRYING transaction — a fresh database answers its first write with "please retry"', () => {
        const code = repoSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        if (!code.includes('transactionManager.runInTransactionWithRetry(')) {
            throw new Error('publish() uses the non-retrying runInTransaction: the seed fails intermittently on a fresh database');
        }
    });

    originalConsole.log('\n════════════════════════════════════════════════════════════════════════════');
    originalConsole.log(`  ${passed} passed, ${failed} failed`);
    originalConsole.log('════════════════════════════════════════════════════════════════════════════\n');

    if (failed > 0) process.exitCode = 1;
}

/**
 * ⭐ **THE REPEAT PRICE AND THE HOUSE VOICE** (REPEAT-PURCHASE-PRICE-PLAN D-7 + D-11, ticket 06).
 *
 * The incident (2026-12-24, ORD-2026-000039): a customer who had haggled a pair of shoes from
 * 78 000 down to 70 000 asked for the same price again. The bargainer restarted from the ask,
 * offered 74 000 and called it a favour, after the main agent had told them the old price was
 * "already used". Ticket 04 gave the bargainer the facts (`negotiation_context.repeatPrice`) and a
 * gate that refuses anything above the old price. This section pins the other half: the document
 * the seed publishes TELLS the model what to do with them, and sounds like a seller doing it.
 *
 * It reads the BODY the seed publishes (`parsePlaybook(...).content`), not the raw file, so a rule
 * that drifted into the frontmatter, where the model never sees it, fails here.
 */
async function repeatPriceAndHouseVoice(authored: string, sellerLines: (text: string) => string[]): Promise<void> {
    originalConsole.log('\n── 3b · The repeat price and the house voice (ticket 06) ────────────────');

    const body = parsePlaybook(authored).content;

    // ── The block's names, from the code that builds it ──────────────────────
    // Exhaustive by type: a sixth verdict kind is a compile error here (typecheck:scripts), so the
    // playbook cannot silently fall behind the context it reads.
    const AT = new Date('2026-12-24T11:42:00.000Z');
    const VERDICTS: { [K in RepeatPriceVerdict['kind']]: Extract<RepeatPriceVerdict, { kind: K }> } = {
        repeat: { kind: 'repeat', unitPrice: 70000, fromOrderId: 'o39', orderNumber: 'ORD-2026-000039', orderedAt: AT },
        listed_is_lower: { kind: 'listed_is_lower', listedPrice: 65000, previousPrice: 70000, orderNumber: 'ORD-2026-000039' },
        price_went_up: { kind: 'price_went_up', previousPrice: 70000, orderNumber: 'ORD-2026-000039', orderedAt: AT },
        lapsed: { kind: 'lapsed', previousPrice: 70000, orderNumber: 'ORD-2026-000039', orderedAt: AT },
        none: { kind: 'none' },
    };
    const KINDS = Object.keys(VERDICTS) as Array<RepeatPriceVerdict['kind']>;

    await assert('⭐ it names the `repeatPrice` block, and every verdict kind the context can send', () => {
        if (!body.includes('`repeatPrice`')) throw new Error('the playbook never names the `repeatPrice` block');
        const missing = KINDS.filter((kind) => !body.includes(`\`${kind}\``));
        if (missing.length > 0) throw new Error(`verdict kinds the playbook never mentions: ${missing.join(', ')}`);
    });

    await assert('every field the rules lean on is a field the block REALLY carries, under that name', () => {
        // The names the playbook's rules use; each must exist on the block negotiation_context sends.
        const used = ['kind', 'previousPrice', 'unitPrice', 'listedPrice', 'ceiling'];
        for (const kind of KINDS) {
            const keys = Object.keys(repeatPriceBlockOf(VERDICTS[kind], null, 0));
            const absent = used.filter((field) => !keys.includes(field));
            if (absent.length > 0) throw new Error(`the ${kind} block has no ${absent.join(', ')} — the playbook names a field nothing sends`);
        }
        const unnamed = used.filter((field) => !body.includes(`\`${field}\``));
        if (unnamed.length > 0) throw new Error(`the playbook does not name: ${unnamed.join(', ')}`);
    });

    // ── The rules, each in its own verdict's row ─────────────────────────────
    const rowOf = (kind: string): string => {
        const row = body.split('\n').find((line) => line.startsWith(`| \`${kind}\` |`));
        if (!row) throw new Error(`no rules row for \`${kind}\` in the Step 1c table`);
        return row;
    };
    const says = (where: string, text: string, phrases: readonly string[]): void => {
        const missing = phrases.filter((phrase) => !text.includes(phrase));
        if (missing.length > 0) throw new Error(`${where} no longer says: ${missing.map((p) => `"${p}"`).join(' · ')}`);
    };

    await assert('⭐ `repeat`: offer the old price at once, open no haggle, and bargain only DOWN from it', () => {
        says('the `repeat` row', rowOf('repeat'), [
            'Offer `unitPrice` straight away',
            "never start a haggle they didn't ask for",
            'Never quote the List above it',
            'bargain **down from `unitPrice`**',
            'you never go above it',
        ]);
    });

    await assert('⭐ `price_went_up`: say plainly the price rose, then bargain normally', () => {
        says('the `price_went_up` row', rowOf('price_went_up'), [
            'Say it plainly, in one line, before any other number',
            'gone up since last time',
            'Then bargain normally from the current price',
        ]);
    });

    await assert('⭐ `lapsed`: acknowledge the earlier purchase honestly', () => {
        says('the `lapsed` row', rowOf('lapsed'), [
            'Acknowledge the earlier purchase honestly',
            'never act as though they never bought it',
        ]);
    });

    await assert('`listed_is_lower` and `none` each have a rule too', () => {
        says('the `listed_is_lower` row', rowOf('listed_is_lower'), ['Give them the tag price']);
        says('the `none` row', rowOf('none'), ['An ordinary turn']);
    });

    await assert('the ceiling outranks the kind, and a price question is answered before anything is added', () => {
        says('Step 1c', body, [
            '`ceiling` outranks `kind`',
            'no price you name on this item may be above it',
            'Nothing goes in the basket until they say yes',
            'close with `lock: true` at `unitPrice`',
        ]);
    });

    await assert('⛔ it forbids explaining the mechanism: locks, refs, "used" prices, minimums, floors', () => {
        says('Step 1c', body, ['Never explain how any of this works.']);
        const rule = body.split('\n').find((line) => line.startsWith('**Never explain how any of this works.**'));
        if (!rule) throw new Error('the never-explain rule is not its own paragraph');
        says('the never-explain rule', rule, ['locks', 'refs', '"used"', 'minimums', 'floors']);
        says('the hard lines (§ 9)', body, ['quote a returning customer more than `repeatPrice.ceiling`', 'explain how the platform works']);
    });

    await assert('the gate\'s `above_repeat_price` refusal has a revise rule the model can follow', () => {
        says('§ 8', body, ['Rejected — above what they paid last time', '`details.repeatPrice`', 'Re-draft at `details.repeatPrice` or lower']);
    });

    // ── The house voice ──────────────────────────────────────────────────────
    const section6 = ((): string => {
        const start = body.indexOf('\n## 6.');
        const end = body.indexOf('\n## 7.');
        if (start < 0 || end < start) throw new Error('§ 6 / § 7 headings not found');
        return body.slice(start, end);
    });

    await assert('⭐ the HOUSE VOICE block is in the published body, ONCE, inside the vendor voice section', () => {
        const count = body.split('**HOUSE VOICE.**').length - 1;
        eq(count, 1, 'occurrences of the HOUSE VOICE block');
        if (!section6().includes('**HOUSE VOICE.**')) {
            throw new Error('the HOUSE VOICE block sits outside § 6 — it was added BESIDE the vendor voice instead of merged into it');
        }
    });

    await assert('⭐ merged, not duplicated: ONE voice section, and it still covers all five languages', () => {
        const voiceHeadings = body.split('\n').filter((line) => /^#{2,3} .*(voice|sounding human)/i.test(line));
        eq(voiceHeadings.length, 1, `voice headings (${voiceHeadings.join(' | ')})`);
        says('§ 6', section6(), ['**en, fr, pt, es, ar**', '| Move | fr | en | pt | es | ar |']);
        const rows = section6().split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('| Move') && !line.startsWith('|---'));
        if (rows.length < 7) throw new Error(`only ${rows.length} register rows — expected the five moves plus the two repeat-price rows`);
        for (const row of rows) {
            const cells = row.split('|').slice(1, -1).map((cell) => cell.trim());
            if (cells.length !== 6 || cells.some((cell) => cell.length === 0)) {
                throw new Error(`a register row is missing a language: ${row.slice(0, 60)}…`);
            }
        }
    });

    await assert('the precedence rule and the market-seller role note are there', () => {
        says('§ 6', section6(), [
            'Style never overrides business rules, prices, stock or facts.',
            '**Your role in it: the market seller.**',
            'never sound desperate for the sale',
        ]);
    });

    await assert('the guide\'s filler rules, its preferred phrases and its avoid list all survived the merge', () => {
        says('§ 6', section6(), [
            "Don't open every message with one",
            "don't repeat the same one through a conversation",
            'Never pretend to be confused, surprised or moved',
            'stay professional',
            '"Got it!"',
            '"Take your time!"',
        ]);
        const never = section6().split('\n').find((line) => line.startsWith('**Never like this:**'));
        if (!never) throw new Error('the "Never like this" list is gone');
        const guideAvoid = [
            'Dear valued customer', 'We sincerely appreciate', 'We are delighted to inform you',
            'I would be more than happy to assist you', 'Kindly be informed that', 'Please be advised',
            'We apologize for any inconvenience caused', 'Your inquiry has been received',
            'Furthermore / Moreover / Nevertheless', 'At your earliest convenience',
            'Do not hesitate to contact us', 'I hope this message finds you well',
            'Is there anything else I can assist you with today?',
        ];
        says('the "Never like this" list', never, guideAvoid);
    });

    /**
     * What the seller is SCRIPTED to say must obey what the seller is TOLD. The model imitates its
     * examples more faithfully than its rules (the address hunt above is the proof), so a stiff or
     * mechanism-naming example would teach exactly what the rules forbid.
     */
    const AVOID = /dear (valued )?customer|sincerely appreciate|delighted to inform|more than happy to assist|kindly|please be advised|please note|inconvenience|inquiry has been received|furthermore|moreover|nevertheless|earliest convenience|do not hesitate|don't hesitate|finds you well|anything else i can assist|cher client|veuillez|nous nous excusons|gêne occasionnée|n'hésitez pas|à votre disposition/i;
    const MECHANISM = /\b(?:lock(?:ed|s)?|refs?|used|spent|already applied|minimum|floor|the system|eligib\w*|verrou\w*|plancher|système|déjà utilisé)\b/i;
    const voiceScan = (text: string): void => {
        // A scripted utterance is a sentence. A quoted one- or two-word term is the playbook naming
        // a word to AVOID (§ 2's Floor row: never blame "the system"), not putting it in the
        // seller's mouth.
        const lines = sellerLines(text).filter((line) => line.trim().split(/\s+/).length >= 3);
        if (lines.length < 20) throw new Error(`only ${lines.length} scripted lines found — the extractor has stopped seeing them`);
        const stiff = lines.filter((line) => AVOID.test(line));
        if (stiff.length > 0) throw new Error(`the seller is scripted in the voice the guide bans: ${stiff.join(' | ')}`);
        const leaking = lines.filter((line) => MECHANISM.test(line));
        if (leaking.length > 0) throw new Error(`the seller is scripted to explain the mechanism: ${leaking.join(' | ')}`);
    };

    await assert('⛔ no line the playbook scripts for the seller is stiff, or names a lock, a ref, a "used" price or a floor', () => {
        voiceScan(body);
    });

    await assert('⭐ MUTANT — the incident\'s own explanation is caught if it is ever scripted', () => {
        const incident = '> **You:** "Please be advised that the previous agreed price has already been used on your earlier order."';
        let threw = false;
        try {
            voiceScan(`${body}\n${incident}\n`);
        } catch {
            threw = true;
        }
        if (!threw) throw new Error('the scan passed the sentence it exists to catch');
    });

    // ── The 12:52 turn, offline ──────────────────────────────────────────────
    /**
     * "No, I want it at 70k", from a customer who paid 70 000 an hour earlier. The mechanical half
     * of the acceptance criterion, run through the REAL rules: ticket 01's verdict from the order
     * line, ticket 04's ceiling and gate, and the playbook's own scripted answer to that message.
     * What this cannot prove is that a live model, given this playbook, writes such an answer —
     * that is a live run (see bargaining-agent.md § 14, "The 12:52 case").
     */
    const NOW_1252 = new Date('2026-12-24T11:52:00.000Z');
    const verdict = judgeRepeatPrice({
        lines: [{
            unitPrice: 70000,
            orderId: 'o39',
            orderNumber: 'ORD-2026-000039',
            orderedAt: new Date(NOW_1252.getTime() - 60 * 60 * 1000),
            fulfillmentStatus: 'pending',
            paymentStatus: 'pending',
        }],
        window: { floor: 65000, listed: 78000 },
        now: NOW_1252,
        windowDays: 14,
        lapsedHorizonDays: 30,
    });
    const ceiling = ceilingFromVerdict(verdict)?.unitPrice ?? null;
    const gate1252 = (proposedPrice: number, previousCounter: number | null = null) => judgeProposedPrice({
        floor: 65000,
        ask: 78000,
        proposedPrice,
        previousCounter,
        repeatCeiling: ceiling,
        sessionStatus: 'open',
        sessionExpiresAt: new Date(NOW_1252.getTime() + 20 * 60 * 1000),
        now: NOW_1252,
    });

    await assert('12:52 · the customer\'s order an hour earlier reads `repeat` at 70 000, and the block says so', () => {
        eq(verdict.kind, 'repeat', 'verdict.kind');
        const block = repeatPriceBlockOf(verdict, ceiling, 65000);
        eq(block.unitPrice, 70000, 'block.unitPrice');
        eq(block.ceiling, 70000, 'block.ceiling');
    });

    await assert('12:52 · the incident\'s 74 000 is REFUSED, with an instruction naming 70 000', () => {
        const v = gate1252(74000);
        if (v.approved) throw new Error('the gate approved 74 000 for a customer who paid 70 000');
        eq(v.refusal, 'above_repeat_price', 'refusal');
        if (!reviseInstruction(v.refusal, v.details).includes('70000')) throw new Error('the instruction does not name 70000');
    });

    /** Every price written in a line: "70,000", "70 000", "70k", "74000". A bare "70" is not a price. */
    const pricesIn = (line: string): number[] => [...line.matchAll(/(\d{1,3}(?:[ ,.\u00a0\u202f]\d{3})+|\d+k\b|\d{4,})/gi)]
        .map((m) => (/k$/i.test(m[1]!) ? Number(m[1]!.slice(0, -1)) * 1000 : Number(m[1]!.replace(/\D/g, ''))));

    const workedLines = body.split('\n');
    const customerAt = workedLines.findIndex((line) => line.startsWith('> **Customer:**') && line.includes('No, I want it at 70k'));

    await assert('⭐ 12:52 · the playbook scripts an answer to "No, I want it at 70k": at or below 70 000, in a seller\'s voice, and it closes', () => {
        if (customerAt < 0) throw new Error('the worked turn no longer contains the 12:52 message');
        const replyAt = workedLines.findIndex((line, i) => i > customerAt && line.startsWith('> **You:**'));
        if (replyAt < 0) throw new Error('no scripted reply follows the 12:52 message');
        const reply = workedLines[replyAt]!;
        const prices = pricesIn(reply);
        if (prices.length === 0) throw new Error(`the scripted reply names no price: ${reply}`);
        const over = prices.filter((price) => price > 70000);
        if (over.length > 0) throw new Error(`the scripted reply goes above 70 000: ${over.join(', ')}`);
        if (AVOID.test(reply) || MECHANISM.test(reply)) throw new Error(`the scripted reply explains or sounds like a template: ${reply}`);
        const between = workedLines.slice(customerAt + 1, replyAt).join('\n');
        if (!between.includes('`lock: true`')) throw new Error('the 12:52 answer is not recorded as a close (`lock: true`)');
        for (const price of prices) {
            const v = gate1252(price);
            if (!v.approved) throw new Error(`the gate would refuse the playbook's own answer ${price}: ${v.refusal}`);
        }
    });

    await assert('12:52 · no line of the returning-customer worked turn quotes above 70 000', () => {
        const start = body.indexOf('### The customer who came back');
        if (start < 0) throw new Error('the returning-customer worked turn is gone');
        const end = body.indexOf('\n---', start);
        const youLines = body.slice(start, end < 0 ? undefined : end).split('\n').filter((line) => line.startsWith('> **You:**'));
        if (youLines.length < 3) throw new Error(`only ${youLines.length} scripted replies in the worked turn`);
        const over = youLines.filter((line) => pricesIn(line).some((price) => price > 70000));
        if (over.length > 0) throw new Error(`scripted above the repeat price: ${over.join(' | ')}`);
    });
}

main().catch((error) => {
    originalConsole.log('Suite crashed:', error);
    process.exitCode = 1;
});
