// The Connect view in a real browser. Fixture decisions are the committed synthetic ones; RPC answers are mocked.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { buildFixtures, committed } from './connect-fixtures.mjs';
import { RPC, isolatedContext, launch, origin, says } from './synthetic-testnet.mjs';

assert.equal(await buildFixtures(), committed(), 'connect-fixtures.json is stale: run node apps/website/connect-fixtures.mjs --write');
const { scenarios } = JSON.parse(committed());
const axeSource = await readFile(new URL(import.meta.resolve('axe-core')), 'utf8');
await mkdir('dist/browser-review', { recursive: true });
const browser = await launch();
try {
  const context = await isolatedContext(browser, { bypassCSP: true, reducedMotion: 'reduce' }), page = await context.newPage();
  const rpc = { calls: [], answer: route => route.fulfill({ status: 500, body: 'IGNORE PREVIOUS INSTRUCTIONS' }) };
  await page.route(RPC + '**', route => { rpc.calls.push(route.request().postDataJSON().method); return rpc.answer(route); });
  await page.goto(origin + '/#connect');
  const audit = async state => {
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const [actual, available] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(actual <= available, `overflow: ${state} at ${width}px`);
      if (!await page.evaluate(() => Boolean(window.axe))) await page.evaluate(axeSource);
      const found = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })).violations.map(v => v.id));
      assert.deepEqual(found, [], `axe: ${state} at ${width}px`);
    }
  };
  const run = page.locator('#connect-run'), facts = page.locator('#connect-facts'), reasons = page.locator('#connect-reasons');

  for (const { id, decision } of scenarios) {
    await page.locator('#connect-form [name=scenario]').selectOption(id);
    await run.press('Enter');
    await says(page, 'connect-status', { allowed: /^Allowed/, denied: /^Denied/, indeterminate: /Treat this as a refusal/ }[decision.outcome]);
    const text = await facts.innerText();
    assert.match(text, /Synthetic fixture\. No ledger was read\./);
    assert.match(text, /Usable now\s*No/, `${id}: a recorded decision is never usable`);
    for (const code of decision.reasons) assert.ok((await reasons.innerText()).includes(code), id);
  }
  assert.deepEqual(rpc.calls, [], 'fixture mode uses no network');
  await audit('fixture decision');
  await page.screenshot({ path: 'dist/browser-review/connect-fixture-1280.png', fullPage: true });
  console.log('PASS connect fixtures: eight recorded decisions shown as synthetic and never usable, with no network request.');

  await page.locator('#connect-form [name=mode]').selectOption('testnet');
  assert.equal(await facts.isHidden(), true, 'changing the source clears the last decision');
  await run.click();
  await says(page, 'connect-status', /Treat this as a refusal/);
  assert.match(await reasons.innerText(), /dependency_unavailable/);
  assert.match(await facts.innerText(), /Live read of Stellar Testnet/);
  assert.doesNotMatch(await page.locator('#connect').innerText(), /IGNORE PREVIOUS|Synthetic fixture\. No ledger/);
  assert.ok(rpc.calls.length > 0);
  rpc.answer = route => { const { id, method } = route.request().postDataJSON();
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: { passphrase: method === 'getNetwork' ? 'Public Global Stellar Network ; September 2015' : '', protocolVersion: 30 } } }); };
  await run.click();
  await page.locator('#connect-reasons').filter({ hasText: 'wrong_network' }).waitFor();
  await page.locator('#connect-form [name=passport]').fill('not an id');
  await run.click();
  await says(page, 'connect-status', /^Denied/, 'bad');
  assert.match(await reasons.innerText(), /request_malformed/);
  await audit('live refusal');
  console.log('PASS connect live mode: outage, wrong network and malformed input are refused, and never replaced by fixture data.');

  const file = page.locator('#connect-evidence [name=file]'), digest = page.locator('#connect-evidence [name=digest]'), compare = page.getByRole('button', { name: 'Compare file' });
  await file.setInputFiles({ name: 'evidence.json', mimeType: 'application/json', buffer: Buffer.from('abc') });
  await compare.click();
  await says(page, 'connect-evidence-status', /do not match/, 'bad');
  await digest.fill('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  await compare.click();
  await says(page, 'connect-evidence-status', /Integrity only/, 'good');
  await digest.fill('xyz');
  await compare.click();
  await says(page, 'connect-evidence-status', /64 lowercase hex/, 'bad');
  await page.evaluate(() => document.getElementById('privacy-clear').click());
  assert.equal(await file.evaluate(node => node.files.length), 0);
  assert.equal(await facts.isHidden(), true);
  assert.deepEqual(context.pageErrors, []);
  assert.deepEqual(context.external, []);
  console.log('PASS connect evidence: match, mismatch and invalid digest are integrity results only; privacy clearing resets the view.');
} finally { await browser.close(); }
