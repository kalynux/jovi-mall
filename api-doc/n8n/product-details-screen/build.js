// Builds the 2026-12-15 "more photos open the product screen" texts from the live copies.
//   node build.js        writes the three texts beside live/, exit 1 on a missed anchor
//
// Found on the owner's WhatsApp test (core executions 133679–133716): asked "Je veux les photos"
// and then "autres images de cette iPhone", the assistant re-drew the same one-picture card with
// Show-Products and claimed the photos were in it. It never called inapp_open_product, because
// both the prompt and the tool's own description framed that screen as "choose a size or colour"
// only — while the screen actually holds every photo (product + variants), the description and
// the options, for ANY product. Backend half of the same change: a "Details" button on every
// in-stock WhatsApp card without options (product-card.ts `detailsToken`).
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

function replaceOnce(src, from, to, label) {
  const at = src.indexOf(from);
  if (at < 0) throw new Error('anchor missed: ' + label);
  if (src.indexOf(from, at + 1) >= 0) throw new Error('anchor not unique: ' + label);
  return src.slice(0, at) + to + src.slice(at + from.length);
}

// ── The tool's description — catalog.json `description` + `when_to_use`, as the generator joins them
const OLD_DESCRIPTION = 'Opens one product on its own screen, where the customer can choose size, colour or other option and buy that exact variant. Sends its own button.';
const NEW_DESCRIPTION = 'Opens one product on its own screen: every photo of it, its full description, and its options (size, colour…), where the customer can choose one and buy that exact variant. Sends its own button.';
const OLD_WHEN = 'The customer must CHOOSE an option before buying — a chat card only ever offers the default variant.';
const NEW_WHEN = 'The customer wants to SEE more of one product — its other photos, a closer look, its full details — or must CHOOSE an option before buying. A chat card shows one picture and only the default variant.';

let tool = read('live/inapp-open-product-description.txt');
tool = replaceOnce(tool, OLD_DESCRIPTION, NEW_DESCRIPTION, 'tool: description');
tool = replaceOnce(tool, OLD_WHEN, NEW_WHEN, 'tool: when to use');
fs.writeFileSync(path.join(__dirname, 'inapp-open-product-description.txt'), tool);

// ── The main assistant's instructions ──────────────────────────────────────
let sm = read('live/system-message.txt');
sm = replaceOnce(sm,
  '`inapp_open_product` (choose a size or colour)',
  '`inapp_open_product` (one product in full: all its photos, its description, its options)',
  'tool map');
sm = replaceOnce(sm,
  'Asking the customer to confirm a product is the one they mean (always after a photo match) needs its card if they have not seen it yet: they cannot confirm what they cannot see.',
  'Asking the customer to confirm a product is the one they mean (always after a photo match) needs its card if they have not seen it yet: they cannot confirm what they cannot see.\n' +
  'When the customer asks to SEE more of a product they have already seen — its other photos, a closer look, its full details — call `inapp_open_product` with its id: that screen holds every photo, the whole description and every option. Do not call `Show-Products` again for this: the card shows the same single picture. Never tell the customer the photos are in the card.',
  'more photos rule');
fs.writeFileSync(path.join(__dirname, 'system-message.txt'), sm);

// ── The Show-Products tool's own description ────────────────────────────────
let sp = read('live/show-products-description.txt');
sp = replaceOnce(sp,
  'Once the customer has already seen a product in this conversation, answer follow-up questions about it in a sentence without drawing it again.',
  'Once the customer has already seen a product in this conversation, answer follow-up questions about it in a sentence without drawing it again. A card shows ONE picture: to show more photos or details of a product, call inapp_open_product, not this tool.',
  'show-products: more photos');
fs.writeFileSync(path.join(__dirname, 'show-products-description.txt'), sp);

console.log('ok — 3 texts written');
