// Offline proofs for the ticket 05 n8n changes. No n8n, no network, no database.
//   node build.js && node test.js     exit code = number of failures
//
// It runs the LIVE `decide send` (live/decide-send.js, UP-wi-mall-bargain faa9f357) and the NEW one
// (bargain.decide-send.js) against an n8n `$()` stand-in that resolves an output the way n8n does,
// and checks the texts and operations build.js wrote.
const fs = require('fs');
const path = require('path');
const here = (f) => path.join(__dirname, f);
const read = (f) => fs.readFileSync(here(f), 'utf8').replace(/\r\n/g, '\n');

let failures = 0;
let passes = 0;
function check(label, ok, detail) {
  if (ok) { passes++; console.log('  ✓ ' + label); return; }
  failures++;
  console.log('  ✗ ' + label + (detail !== undefined ? '  — ' + JSON.stringify(detail).slice(0, 300) : ''));
}
function section(title) { console.log('\n' + title); }

// ─────────────────────────────────────────────────────────────────────────────
// The n8n `$()` stand-in, for a Code node in runOnceForAllItems mode
// ─────────────────────────────────────────────────────────────────────────────
//
// ⚠ THE DETAIL THIS WHOLE FIX IS ABOUT. With no branch argument, n8n's `$('X').first()` reads the
// output of X that is connected to the CURRENT node, found by walking the current node's parents
// (`getNodeConnectionIndexes`). `decide send`'s parents are, in connection order: `playbook ok?`
// (output 1), `Bargain Agent` (output 1, its error output) and `clear gate echo`. The first one
// whose walk reaches `Bargain Agent` is the DIRECT wire, so the default is output 1. Measured, not
// inferred: exec 219137 shows `Bargain Agent` data.main = [[{output: "I can check—…"}], []] and
// `decide send` throwing at line 90. `defaultBranch` below is that resolution; `branchArgs: false`
// models an n8n that ignored the argument, to prove the fallback degrades safely.
function makeDollar(nodes, opts) {
  const o = Object.assign({ defaultBranch: { 'Bargain Agent': 1 }, branchArgs: true, throws: false }, opts || {});
  return function (name) {
    const ran = Object.prototype.hasOwnProperty.call(nodes, name);
    const outputs = ran ? nodes[name] : null; // array of branches, each an array of items
    const pick = function (branch) {
      if (!ran) throw new Error('Referenced node is unexecuted: ' + name);
      if (o.throws && name === 'Bargain Agent') throw new Error('No branch API');
      const b = (o.branchArgs && branch !== undefined) ? branch : (o.defaultBranch[name] || 0);
      return outputs[b] || [];
    };
    return {
      isExecuted: ran,
      first: function (branch) { return pick(branch)[0]; },
      all: function (branch) { return pick(branch); },
    };
  };
}
function runCode(code, nodes, opts) {
  // eslint-disable-next-line no-new-func
  const fn = new Function('$', code);
  return fn(makeDollar(nodes, opts))[0].json;
}

const INBOUND = { mode: 'open', channel: 'whatsapp', externalId: '237600000000', messageId: 'wamid.T05',
  productId: '6ab138671478fd3d612ee763', variantId: '6ab138671478fd3d612ee766', quantity: 1 };
const QUESTION = 'I can check—what price did you pay for it last time?';
const base = (agentBranches, echo) => ({
  Inbound: [[{ json: INBOUND }]],
  'read gate echo': [[{ json: { gateEcho: echo === undefined ? null : echo } }]],
  'Bargain Agent': agentBranches,
});

const LIVE_DS = read('live/decide-send.js');
const NEW_DS = read('bargain.decide-send.js');

section('1 · decide send — the 12:46 turn (exec 219137): the bargainer asks a question and calls no gate');
{
  const nodes = base([[{ json: { output: QUESTION } }], []]);
  let liveError = null;
  try { runCode(LIVE_DS, nodes); } catch (e) { liveError = e.message; }
  check('the LIVE body throws on it, exactly as production did (guard bites)', /reading 'json'/.test(String(liveError)), liveError);
  const out = runCode(NEW_DS, nodes);
  check('the new body does not throw and sends the question', out.handled === true && out.verdict === 'unpriced', out);
  check('…as a WhatsApp text, verbatim', out.reply && out.reply.body && out.reply.body.text && out.reply.body.text.body === QUESTION, out.reply);
  check('…keeps the haggle open (no hand back, no close): the question and the flag now agree', out.handBack === false && out.closeSession === false, out);
}

section('2 · decide send — every other outcome is what the live body produced');
{
  const approvedEcho = JSON.stringify({ __messageId: 'wamid.T05', success: true, data: { verdict: 'approved', reply: '70 000 it is 🤝',
    lock: { ref: 'nlk_x', unitPrice: 70000, expiresAt: '2026-12-25T10:00:00Z' }, subject: { productId: INBOUND.productId, variantId: INBOUND.variantId, quantity: 1 } } });
  const cases = [
    ['approved gate verdict', base([[{ json: { output: 'x' } }], []], approvedEcho)],
    ['revise gate verdict', base([[{ json: { output: 'x' } }], []], JSON.stringify({ __messageId: 'wamid.T05', success: true, data: { verdict: 'revise' } }))],
    ['refused gate call', base([[{ json: { output: 'x' } }], []], JSON.stringify({ __messageId: 'wamid.T05', success: false }))],
    ['agent error output', base([[], [{ json: { error: 'timeout' } }]])],
  ];
  for (const [label, nodes] of cases) {
    // The live body reads the default branch (1); on an echo path it never reaches the agent read,
    // and on the error path branch 1 is exactly the error item — so it is a fair oracle here.
    const live = runCode(LIVE_DS, nodes);
    const next = runCode(NEW_DS, nodes);
    check(label + ': identical result', JSON.stringify(live) === JSON.stringify(next), { live, next });
  }
  const err = runCode(NEW_DS, base([[], [{ json: { error: 'timeout' } }]]));
  check('agent error → unavailable, session INTACT (a model timeout is not the end of a haggle)', err.verdict === 'unavailable' && err.handBack === true && err.closeSession === false, err);
  const hb = runCode(NEW_DS, base([[{ json: { output: '#HANDBACK#' } }], []]));
  check('#HANDBACK# → hand back and close every item', hb.verdict === 'handback' && hb.closeSession === true && hb.closeScope === 'all', hb);
  const empty = runCode(NEW_DS, base([[{ json: { output: '   ' } }], []]));
  check('an empty answer → hand back, nothing sent', empty.verdict === 'handback' && empty.reply === null, empty);
}

section('3 · decide send — when the agent output cannot be read at all, nothing is left half-open');
{
  const nodes = base([[{ json: { output: QUESTION } }], []]);
  const noApi = runCode(NEW_DS, nodes, { throws: true });
  check('first()/all() throwing → unreadable: hand back AND close the item', noApi.verdict === 'unreadable' && noApi.handBack === true && noApi.closeSession === true && noApi.closeScope === 'item', noApi);
  const ignored = runCode(NEW_DS, nodes, { branchArgs: false });
  check('an n8n that ignored the branch argument → the same safe close, never a throw', ignored.verdict === 'unreadable' && ignored.closeSession === true, ignored);
  check('the new body still guards with isExecuted (playbook-missing path)', (() => {
    const o = runCode(NEW_DS, { Inbound: [[{ json: INBOUND }]] });
    return o.verdict === 'unavailable' && o.closeSession === false;
  })());
}

section('4 · the system message');
{
  const live = read('live/system-message.txt');
  const sm = read('system-message.txt');
  const voice = sm.slice(sm.indexOf('## HOUSE VOICE'), sm.indexOf('## WHAT YOU ARE HERE FOR'));
  check('still an n8n expression (leading "=")', sm.charAt(0) === '=');
  check('exactly one HOUSE VOICE section, right under the persona line', sm.split('## HOUSE VOICE').length === 2 && sm.indexOf('## HOUSE VOICE') < sm.indexOf('## WHAT YOU ARE HERE FOR'));
  check('the old style line is folded in (no second voice rule in RULES)', !sm.includes('Keep it short and natural'));
  check('HOUSE VOICE states its own precedence', voice.includes('Style never overrides business rules, prices, stock or facts'));
  check('HOUSE VOICE names no colleague (the prompt says nobody else is on the other end)', !/colleague|seller|vendor|hand(s|ed)? over/i.test(voice), voice.match(/colleague|seller|vendor/i));
  check('the shelf-price retry is gone', !/add the item again without it/i.test(sm) && !/again without it/i.test(sm));
  check('every NEGOTIATION_LOCK_* refusal asks first (O-15)', sm.includes('any code starting `NEGOTIATION_LOCK_`') && sm.includes('do NOT add the item again on your own'));
  check('a price question calls catalog_repeat_price and never touches the basket (O-13)', sm.includes('call `catalog_repeat_price` before you answer') && sm.includes('A price question never touches the basket'));
  check('a reply-carrying answer is [sent]', /contains `reply`[^\n]*`\[sent\]`/.test(sm));
  check('"I want it at 70k" is a yes (O-16)', sm.includes('"I want it at 70k" when it is 70,000 is a yes'));
  check('priceSource "repeat" is mentioned once', sm.includes('`priceSource: "repeat"`') && sm.includes('not again in later messages'));
  check('order prices come from items[].unitPrice, never total', sm.includes('`items[].unitPrice` from `orders_get_order`: never `total`'));
  check('no lock / ref / used / floor is ever explained', voice.includes('no locks, no price references, no price that was "used"') && voice.includes('no minimums or floors'));
  check('the listed-price-only rule admits the repeat price', sm.includes('the listed price, or the price `catalog_repeat_price` gives, is the only price you may quote'));
  check('THIS CONVERSATION is byte-identical', live.slice(live.indexOf('## THIS CONVERSATION')) === sm.slice(sm.indexOf('## THIS CONVERSATION')));
  check('nothing removed except the replaced sentences', ['## CHECKOUT', '## PAYMENT STATUS', '**Starts with `expired`**', 'NOBODY IS BEING ASKED AND NOBODY IS WAITING', '- Never use markdown'].every((a) => sm.includes(a)));
}

section('5 · the update_workflow operations');
{
  const core = JSON.parse(read('core.ops.json'));
  const bargain = JSON.parse(read('bargain.ops.json'));
  const live = JSON.parse(read('live/core-nodes.json'));
  const liveOrders = live.nodes.find((n) => n.name === 'orders_get_order');
  const add = core.find((o) => o.type === 'addNode' && o.node.name === 'catalog_repeat_price');
  const conn = core.find((o) => o.type === 'addConnection' && o.source === 'catalog_repeat_price');
  const cart = core.find((o) => o.type === 'updateNodeParameters' && o.nodeName === 'cart_add_item');
  const p = add && add.node.parameters;
  check('core: system message op carries system-message.txt', core[0].path === '/options/systemMessage' && core[0].value === read('system-message.txt'));
  check('core: catalog_repeat_price is added and wired ai_tool → AI Agent', !!add && !!conn && conn.target === 'AI Agent' && conn.connectionType === 'ai_tool');
  check('catalog_repeat_price: POST …/api/internal/bot/catalog/repeat-price', p && p.method === 'POST' && p.url === '={{ $env.JOVI_MALL_BASE_URL }}/api/internal/bot/catalog/repeat-price');
  check('catalog_repeat_price: the orders_get_order request pattern (bearer, secret header, neverError, 20s)', p
    && p.authentication === liveOrders.parameters.authentication && p.genericAuthType === liveOrders.parameters.genericAuthType
    && JSON.stringify(p.headerParameters) === JSON.stringify(liveOrders.parameters.headerParameters)
    && JSON.stringify(p.options) === JSON.stringify(liveOrders.parameters.options)
    && JSON.stringify(add.node.credentials) === JSON.stringify(liveOrders.credentials));
  check('catalog_repeat_price: no Idempotency-Key (a read)', p && !JSON.stringify(p.headerParameters).includes('Idempotency-Key'));
  check('catalog_repeat_price: identity from Inbound, never from the model', p && p.jsonBody.includes("identity: { channel: $('Inbound').first().json.channel") && !/\$fromAI\(\\?"(identity|externalId|channel)/.test(p.jsonBody));
  check('catalog_repeat_price: both ids optional on the wire (`|| undefined`)', p && /variantId: \$fromAI\([^)]*\) \|\| undefined/.test(p.jsonBody) && /productId: \$fromAI\([^)]*\) \|\| undefined/.test(p.jsonBody));
  check('cart_add_item: the retry-without-it sentence is gone from its argument description', cart && !/add the item again without it/i.test(cart.parameters.jsonBody) && cart.parameters.jsonBody.includes('call catalog_repeat_price and ask the customer first'));
  check('cart_add_item: nothing but jsonBody changes', (() => {
    const lc = live.nodes.find((n) => n.name === 'cart_add_item').parameters;
    return Object.keys(Object.assign({}, lc, cart.parameters)).every((k) => k === 'jsonBody' || JSON.stringify(lc[k]) === JSON.stringify(cart.parameters[k]));
  })());
  // orders_get_order: held back on 2026-12-25, approved by the owner on 2026-12-26, applied as draft 3.
  const orders = core.filter((o) => o.nodeName === 'orders_get_order');
  const generatedOps = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'generated', 'wi-mall-core-tools.ops.json'), 'utf8')).flat();
  check('orders_get_order: applied once, exactly as generated', orders.length === 1
    && JSON.stringify(orders[0]) === JSON.stringify(generatedOps.find((o) => o.nodeName === 'orders_get_order')));
  check('orders_get_order: only toolDescription differs from live, and it gains the unitPrice rule', (() => {
    const lp = liveOrders.parameters;
    const gp = orders[0] && orders[0].parameters;
    if (!gp) { return false; }
    const changed = Object.keys(Object.assign({}, lp, gp)).filter((k) => JSON.stringify(lp[k]) !== JSON.stringify(gp[k]));
    return changed.length === 1 && changed[0] === 'toolDescription'
      && gp.toolDescription.startsWith(lp.toolDescription)
      && gp.toolDescription.includes('What an item cost is items[].unitPrice (for ONE)')
      && gp.toolDescription.includes('Never quote total or a line as the price of an item.');
  })());
  check('draft 3 carries the orders_get_order op alone', (() => {
    const d3 = JSON.parse(read('core.draft3.ops.json'));
    return d3.length === 1 && JSON.stringify(d3[0]) === JSON.stringify(orders[0]);
  })());
  check('every generated op is in the applied set (nothing held back any more)', generatedOps.every((g) => core.some((o) => JSON.stringify(o) === JSON.stringify(g))));
  const on = core.filter((o) => o.nodeName === 'open_negotiation');
  check('open_negotiation: variantId, quantity, customerOffer get defaults; productId untouched', on.length === 3
    && on.some((o) => o.path.endsWith('/variantId') && /'string', ''\) \}\}$/.test(o.value))
    && on.some((o) => o.path.endsWith('/quantity') && /'number', 1\) \}\}$/.test(o.value))
    && on.some((o) => o.path.endsWith('/customerOffer') && /'number', 0\) \}\}$/.test(o.value)));
  check('bargain: one op, decide send jsCode = bargain.decide-send.js', bargain.length === 1 && bargain[0].nodeName === 'decide send' && bargain[0].path === '/jsCode' && bargain[0].value === read('bargain.decide-send.js'));
  check('the generated nodes file agrees with the applied cart_add_item, orders_get_order and catalog_repeat_price', (() => {
    const gen = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'generated', 'wi-mall-core-tools.nodes.json'), 'utf8'));
    const g1 = gen.find((n) => n.name === 'cart_add_item');
    const g2 = gen.find((n) => n.name === 'catalog_repeat_price');
    const g3 = gen.find((n) => n.name === 'orders_get_order');
    return g1 && g2 && g3 && JSON.stringify(g1.parameters) === JSON.stringify(cart.parameters) && JSON.stringify(g2.parameters) === JSON.stringify(p)
      && JSON.stringify(g3.parameters) === JSON.stringify(orders[0].parameters);
  })());
}

section('6 · the catalogue');
{
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools', 'catalog.json'), 'utf8'));
  const cart = catalog.tools.find((t) => t.name === 'cart_add_item');
  const lockRows = cart.errors.filter((e) => e.code.startsWith('NEGOTIATION_LOCK_'));
  check('five NEGOTIATION_LOCK_* rows, every one says ask first', lockRows.length === 5 && lockRows.every((e) => e.when.includes('call catalog_repeat_price and ask the customer first') && !/WITHOUT it/.test(e.when)));
  check('negotiationLockRef description says ask first', cart.parameters.properties.negotiationLockRef.description.includes('do not add the item again on your own'));
  check('important_fields names items[].priceSource', cart.response.important_fields.includes('items[].priceSource'));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures);
