// Opt-in live exercise of the Studio passport handoff, started by
// `experiments/bls12-381/testnet-demo.mjs ... --passport-handoff`. Never part of CI.
// The site, the browser contexts, Testnet RPC, signatures and transactions are real. The Freighter
// extension is NOT: a stand-in answers its page messages with one disposable key per context, so
// this run is no evidence of extension consent. The stand-in declines by default. The runner
// enables one answer at a time, after comparing the request with a call it built itself.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Networks, TransactionBuilder, hash, rpc, xdr } from '@stellar/stellar-sdk';
import { chromium } from 'playwright';
import { passportId } from '../../dist/sdk/typescript/src/passport.js';
import { RPC, isolatedContext, origin, syntheticWallet } from './synthetic-testnet.mjs';

const FEE_CAP = 1_000_000;
const callOf = operation => operation.body.value.hostFunction.value.toXDR('base64');

async function answer(page, pattern, tone) {
  const line = page.locator(tone ? `#passport-status[data-tone="${tone}"]` : '#passport-status');
  try { await line.filter({ hasText: pattern }).waitFor({ state: 'attached', timeout: 5_000 }); } catch {
    throw Error(`Expected ${pattern}, Studio shows: ${await page.locator('#passport-status').innerText()}`);
  }
}

/** One participant: a separate browser context that holds at most its own key. */
async function join(browser, values, key) {
  const context = await isolatedContext(browser);
  const wallet = key && await syntheticWallet(context, key);
  if (wallet) wallet.sign = 'reject';
  const page = await context.newPage();
  await page.route(RPC + '**', route => route.continue());
  await page.goto(origin + '/#passports');
  await page.locator('#passport-form [name=task]').selectOption(values.task);
  for (const [name, value] of Object.entries(values)) {
    if (name !== 'task') await page.locator(`#passport-form [name="${name}"]`).fill(String(value));
  }
  const press = async (name, pattern, tone) => {
    await page.locator('#passport-' + name).click();
    // The handler sets these synchronously, so an earlier status line is never mistaken for the answer.
    await page.waitForFunction(() => !document.getElementById('passport-prepare').disabled &&
      !document.getElementById('passport-form').inert, null, { timeout: 120_000 });
    await answer(page, pattern, tone);
  };
  return { page, wallet, press,
    paste: value => page.locator('#passport-import').fill(typeof value === 'string' ? value : JSON.stringify(value)),
    leave: async () => {
      assert.deepEqual(context.pageErrors, []);
      assert.deepEqual(context.external, [], 'only the site and Testnet RPC are contacted');
      await context.close();
    } };
}

/** Signs one authorization entry, only for the exact call, network and deadline agreed beforehand. */
function approveOnce(wallet, call, deadline) {
  wallet.signEntry = ({ entryXdr, networkPassphrase }) => {
    delete wallet.signEntry;
    assert.equal(networkPassphrase, Networks.TESTNET);
    const { networkId, invocation, signatureExpirationLedger } = xdr.HashIdPreimage.fromXDR(entryXdr, 'base64').value;
    assert.deepEqual(Buffer.from(networkId.toXDR?.() ?? networkId), Buffer.from(hash(Buffer.from(Networks.TESTNET))));
    assert.equal(invocation.function.value.toXDR('base64'), call);
    assert.equal(invocation.subInvocations.length, 0);
    assert.equal(signatureExpirationLedger, deadline);
    return { signerAddress: wallet.address,
      signedAuthEntry: Buffer.from(wallet.key.sign(hash(Buffer.from(entryXdr, 'base64')))).toString('base64') };
  };
}

async function submitted(server, page) {
  const id = (await page.locator('#passport-link').getAttribute('href')).split('/').at(-1);
  const result = await server.getTransaction(id);
  assert.equal(result.status, rpc.Api.GetTransactionStatus.SUCCESS);
  const inner = result.envelopeXdr.value.tx;
  return { hash: id, ledger: result.ledger, max_fee_stroops: String(inner.fee),
    charged_fee_stroops: result.resultXdr.feeCharged.toString() };
}

/** Issues, inspects and revokes one passport entirely through Studio. */
async function handoff(browser, { client, server, trust, expected, certificate, payer, roles, source }) {
  const keys = { payer, ...roles };
  const expiry = (await server.getLatestLedger()).sequence + 1000;
  const values = { task: 'issue', source: keys[source].publicKey(), certificate, ...expected, expiry, cap: FEE_CAP, ...trust };
  const passport = await passportId(trust.registry, expected.subject, certificate);
  const call = callOf(client.issue(expected, certificate, expiry));
  const refused = [];
  const refuse = async (who, button, name, pattern) => {
    await who.press(button, pattern, 'bad');
    refused.push(name);
  };

  const coordinator = await join(browser, values, keys[source]);
  await coordinator.press('prepare', /Unsigned issuance prepared/);
  const exported = await coordinator.page.locator('#passport-request').inputValue();
  const request = JSON.parse(exported);
  assert.equal(request.invocation, call);
  assert.equal(request.passport, passport);
  const needed = request.roles.filter(role => role.preimage);
  assert.deepEqual(needed.map(({ role }) => role), ['subject', 'controller', 'modelOwner'].filter(role => role !== source));
  assert.equal(await coordinator.page.locator('#passport-assemble').isDisabled(), true);
  refused.push('assembly_without_approvals');

  const responses = [];
  for (const { role, address } of needed) {
    const signer = await join(browser, values, keys[role]);
    assert.equal(signer.wallet.address, address);
    await signer.press('prepare', /Unsigned issuance prepared/);
    if (!responses.length) {
      await signer.paste({ ...request, deadline: request.deadline - 1 });
      await refuse(signer, 'load', 'altered_request', /differs from the independently reviewed request/);
    }
    await signer.paste(exported);
    await signer.press('load', /Request matches/, 'good');
    await signer.page.locator('#passport-role').selectOption(role);
    if (!responses.length) await refuse(signer, 'sign', 'declined_role_approval', /Wallet declined/);
    approveOnce(signer.wallet, call, request.deadline);
    await signer.press('sign', /Signature verified/, 'good');
    responses.push(JSON.parse(await signer.page.locator('#passport-response').inputValue()));
    await signer.leave();
  }

  const [first, second] = responses;
  await coordinator.paste({ ...first, signature: second.signature });
  await refuse(coordinator, 'accept', 'signature_of_another_role', /signature/i);
  await coordinator.paste({ ...first, request: '0'.repeat(64) });
  await refuse(coordinator, 'accept', 'response_for_another_request', /mismatched/);
  for (const response of responses) {
    assert.equal(await coordinator.page.locator('#passport-assemble').isDisabled(), true);
    await coordinator.paste(response);
    await coordinator.press('accept', /Verified one response/, 'good');
    if (response === first) {
      await coordinator.paste(first);
      await refuse(coordinator, 'accept', 'duplicate_response', /Duplicate/);
    }
  }

  const review = async () => {
    await coordinator.press('assemble', /All role entries passed simulation/, 'good');
    const transaction = TransactionBuilder.fromXDR(await coordinator.page.locator('#passport-xdr').inputValue(), Networks.TESTNET);
    assert.equal(transaction.source, values.source);
    assert.equal(transaction.signatures.length, 0);
    assert.equal(transaction.operations.length, 1);
    assert.equal(transaction.operations[0].func.value.toXDR('base64'), call);
    assert.equal(transaction.operations[0].auth.length, 3);
    assert.ok(Number(transaction.fee) <= FEE_CAP);
  };
  await review();
  await refuse(coordinator, 'confirm', 'declined_source_envelope', /did not sign/);
  assert.equal(await client.get(passport), null, 'nothing is issued before the source approves');
  await review();
  coordinator.wallet.sign = 'sign';
  await coordinator.press('confirm', /Issuance confirmed at ledger/, 'good');
  const issue = await submitted(server, coordinator.page);
  await coordinator.leave();

  // Read back outside Studio, then in a fresh context without any wallet.
  const record = await client.get(passport);
  assert.deepEqual(record, { ...expected, certificate, profile: request.profile, issued_at: issue.ledger,
    expires_at: expiry, revoked: false });
  assert.equal(await client.authorized(passport, expected), true);
  const inspect = async pattern => {
    const observer = await join(browser, { task: 'inspect', source: payer.publicKey(), passport, ...trust });
    await observer.press('prepare', /Historical passport and current policy inspected/);
    assert.match(await observer.page.locator('#passport-facts').innerText(), pattern);
    await observer.leave();
  };
  await inspect(/Current pinned authorization\s*Accepted at observed ledger/i);

  const controller = await join(browser, { task: 'revoke', source: expected.controller, actor: expected.controller, passport,
    cap: FEE_CAP, ...trust }, roles.controller);
  await controller.press('prepare', /Review all parameters/);
  controller.wallet.sign = 'sign';
  await controller.press('confirm', /Confirmed at ledger/, 'good');
  const revoke = await submitted(server, controller.page);
  await controller.leave();
  assert.equal(await client.authorized(passport, expected), false);
  await inspect(/Current pinned authorization\s*Denied/i);

  return { source_role: source, source: values.source, passport, certificate, request_id: first.request,
    deadline: request.deadline, authorization_entries: needed.map(({ role, address, type }) => ({ role, address, type })),
    browser_contexts: needed.length + 4, refused, issue, revoke, record,
    authorized_before_revocation: true, authorized_after_revocation: false };
}

export async function exerciseHandoff({ receipt, certificate, save, ...options }) {
  const page = await fetch(origin + '/site.js');
  assert.ok(page.ok, 'Serve the built dist/site at ' + origin);
  receipt.exercise = 'passport_studio_handoff_v1';
  receipt.wallet = { extension_consent: 'not_exercised',
    signer: 'disposable-key stand-in for the Freighter page messages, one per browser context' };
  receipt.site_js_sha256 = createHash('sha256').update(Buffer.from(await page.arrayBuffer())).digest('hex');
  receipt.handoffs = {};
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  receipt.browser = 'Chromium ' + browser.version();
  save();
  try {
    for (const source of ['payer', 'subject']) {
      const { id, nonce } = await certificate('handoff_' + source);
      const result = await handoff(browser, { ...options, certificate: id, source });
      receipt.handoffs[source] = { ...result, nonce };
      save();
      console.error('handoff with source', source, result.issue.hash, result.issue.ledger);
    }
  } finally { await browser.close(); }
}
