import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore';

const projectId = 'demo-moneymoney-rules';
const vault = 'family_vaults/example_vault';
const nestedDocument = `${vault}/entries/example_entry`;
const otherVault = 'family_vaults/another_vault';
const membership = 'vault_access/example_vault/members';

let environment;
before(async () => {
  // Require the emulator explicitly so these tests can never use a live project.
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Run these tests in the Firestore emulator');
  environment = await initializeTestEnvironment({
    projectId,
    firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });
  await environment.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    await Promise.all([
      setDoc(doc(admin, vault), { portfolios: [] }),
      setDoc(doc(admin, nestedDocument), { example: true }),
      setDoc(doc(admin, otherVault), { portfolios: [] }),
      setDoc(doc(admin, `${membership}/member`), { provisioned: true }),
      setDoc(doc(admin, `${membership}/revoked-user`), { provisioned: true }),
      setDoc(doc(admin, 'vault_access/another_vault/members/outsider'), { provisioned: true }),
    ]);
  });
});
after(async () => {
  await environment?.cleanup();
});

test('members can read and update their vault and its descendants', async () => {
  const member = environment.authenticatedContext('member').firestore();
  await assertSucceeds(getDoc(doc(member, vault)));
  await assertSucceeds(updateDoc(doc(member, vault), { portfolios: [{ id: 'test' }] }));
  await assertSucceeds(getDoc(doc(member, nestedDocument)));
  await assertSucceeds(setDoc(doc(member, `${vault}/entries/new_entry`), { example: true }));
  await assertSucceeds(getDocs(collection(member, `${vault}/entries`)));
});

test('anonymous clients and members of another vault cannot access this vault', async () => {
  const anonymous = environment.unauthenticatedContext().firestore();
  const outsider = environment.authenticatedContext('outsider').firestore();
  const member = environment.authenticatedContext('member').firestore();
  for (const client of [anonymous, outsider]) {
    await assertFails(getDoc(doc(client, vault)));
    await assertFails(setDoc(doc(client, vault), { portfolios: [] }));
    await assertFails(getDoc(doc(client, nestedDocument)));
    await assertFails(setDoc(doc(client, nestedDocument), { example: false }));
  }
  await assertFails(getDoc(doc(member, otherVault)));
  await assertFails(getDocs(collection(member, 'family_vaults')));
  await assertFails(getDocs(collectionGroup(member, 'entries')));
});

test('clients cannot read or grant membership, including for their own account', async () => {
  const member = environment.authenticatedContext('member').firestore();
  const outsider = environment.authenticatedContext('outsider').firestore();
  await assertFails(getDoc(doc(member, `${membership}/member`)));
  await assertFails(setDoc(doc(member, `${membership}/outsider`), { provisioned: true }));
  await assertFails(setDoc(doc(outsider, `${membership}/outsider`), { provisioned: true }));
});

test('administrative revocation removes access on the next read or write', async () => {
  const client = environment.authenticatedContext('revoked-user').firestore();
  await assertSucceeds(getDoc(doc(client, vault)));
  await environment.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    await deleteDoc(doc(admin, `${membership}/revoked-user`));
  });
  await assertFails(getDoc(doc(client, vault)));
  await assertFails(updateDoc(doc(client, vault), { portfolios: [] }));
});
