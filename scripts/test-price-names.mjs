// Name screening for the "ask for the price" class of handles.
//
// The point is not to ban the word "price". It is to catch the shape of an
// advert - a handle that says the price is available somewhere else, usually in
// DMs - without punishing a member whose name merely contains a normal word.
//
// Run: node scripts/test-price-names.mjs
import assert from 'node:assert/strict';
import { scanName } from '../src/detection/username.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const score = (name) => scanName(name);

// -------------------------------------------------------- the advert shape
{
  const cases = [
    'ASKFORPRICE',
    'ask for price',
    'ask_for_price',
    'a$kforprice',
    'ASK4PRICE',
    'priceindm',
    'priceinbio',
    'dmforprice',
    'dm4price',
    'PriceList',
  ];

  for (const name of cases) {
    const result = score(name);
    assert.ok(result.score >= 3, `${name} should score at least the threshold, got ${result.score}`);
    assert.ok(
      result.findings.some((finding) => finding.id === 'name.price_solicit'),
      `${name} should be flagged as a price solicitation`,
    );
  }
  ok('price-in-DM handles are caught, including leetspeak and spacing');
}

// ------------------------------------- it is one finding, so it cannot stack
{
  // A name that contains several of the phrases must not stack into a ban on its
  // own. One advert is one finding.
  const result = score('askforprice priceindm dm4price');
  const priceFindings = result.findings.filter((finding) => finding.id === 'name.price_solicit');
  assert.equal(priceFindings.length, 1, 'the price rule fires once');
  assert.ok(result.score < 6, 'and does not reach ban territory on its own');
  ok('the price rule adds one finding, not one per phrase');
}

// ------------------------------------------------- real names must not trip it
{
  const innocent = [
    'Pricilla',
    'Price',
    'Compare prices',
    'cheap',
    'Pricey',
    'Mira',
    'quiet_wolf',
    'sarah.price',
  ];

  for (const name of innocent) {
    const result = score(name);
    const priceHit = result.findings.some((finding) => finding.id === 'name.price_solicit');
    assert.equal(priceHit, false, `${name} must not be flagged as a price solicitation`);
    assert.ok(result.score < 3, `${name} must stay under the block threshold, got ${result.score}`);
  }
  ok('ordinary names containing "price" are left alone');
}

// ---------------------------------------------- "cheap prices" is still selling
{
  // This is the one borderline case: it does read as an advert, so it is allowed
  // to score - but it should not be a ban on its own, only a signal.
  const result = score('cheapprices');
  assert.ok(result.score >= 3, 'a compact "cheapprices" handle is caught');
  assert.ok(result.score < 6, 'but is not automatically a ban');
  ok('a shortened ad handle scores without being an instant ban');
}

console.log(`\n${passed} checks passed.`);
