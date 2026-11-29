/**
 * Moves control of the escrow contract from the single operator key to a 2-of-3 multisig account (threat model G1).
 *
 *  1. Generates three signer keys and saves them to ESCROW_MULTISIG_KEYS_FILE (keep it OUTSIDE the repo; on testnet
 *     the keys are throwaway, on mainnet each person generates their own and only the public keys are shared).
 *  2. Creates the multisig account M: three signers of weight 1, every threshold 2, master key weight 0.
 *  3. The current admin (STELLAR_OPERATOR_SECRET) calls propose_admin(M).
 *  4. M calls accept_admin, signed by two of the three signers.
 *  5. Verifies get_admin == M and that the old operator key can no longer upgrade the contract.
 *
 * Run: node --env-file=../../.env.local --import tsx scripts/handover-escrow-admin.ts
 */
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import { stellarNetwork } from '@funti3r/shared-utils';
import { existsSync, readFileSync, writeFileSync } from 'fs';

const NETWORK = stellarNetwork();
const server = new rpc.Server(NETWORK.sorobanUrl);

const THRESHOLD = 2;
const SIGNER_COUNT = 3;

async function send(source: Keypair | string, operation: ReturnType<typeof Operation.invokeContractFunction>, signers: Keypair[]) {
  const publicKey = typeof source === 'string' ? source : source.publicKey();
  const account = await server.getAccount(publicKey);
  const tx = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: NETWORK.passphrase })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(...signers);
  return confirm(await server.sendTransaction(prepared));
}

async function confirm(sent: rpc.Api.SendTransactionResponse) {
  if (sent.status === 'ERROR') throw new Error(`Submit failed: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await server.getTransaction(sent.hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return sent.hash;
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`Transaction ${sent.hash} failed`);
  }
  throw new Error(`Transaction ${sent.hash} not confirmed after 60s`);
}

async function readAdmin(contract: string, viewer: string): Promise<string> {
  const tx = new TransactionBuilder(new Account(viewer, '0'), { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(Operation.invokeContractFunction({ contract, function: 'get_admin', args: [] }))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error('get_admin simulation failed');
  return String(scValToNative(sim.result.retval));
}

async function main() {
  const operatorSecret = process.env.STELLAR_OPERATOR_SECRET;
  const contract = process.env.ESCROW_CONTRACT_ADDRESS;
  const keysFile = process.env.ESCROW_MULTISIG_KEYS_FILE;
  if (!operatorSecret) throw new Error('STELLAR_OPERATOR_SECRET is required');
  if (!contract) throw new Error('ESCROW_CONTRACT_ADDRESS is required');
  if (!keysFile) throw new Error('ESCROW_MULTISIG_KEYS_FILE is required (a path outside the repo)');
  const operator = Keypair.fromSecret(operatorSecret);

  if (await readAdmin(contract, operator.publicKey()) !== operator.publicKey()) {
    throw new Error('The operator key is not the current admin: nothing to hand over');
  }

  // 1. Signer keys
  let keys: { account: string; signers: string[] };
  if (existsSync(keysFile)) {
    keys = JSON.parse(readFileSync(keysFile, 'utf8'));
  } else {
    const account = Keypair.random();
    keys = { account: account.publicKey(), signers: Array.from({ length: SIGNER_COUNT }, () => Keypair.random().secret()) };
    // Written before the account exists on chain, so a crash can never lose a key that controls something.
    writeFileSync(keysFile, JSON.stringify({ ...keys, accountSecret: account.secret() }, null, 2), { mode: 0o600 });
  }
  const { accountSecret } = JSON.parse(readFileSync(keysFile, 'utf8')) as { accountSecret: string };
  const m = Keypair.fromSecret(accountSecret);
  const signers = keys.signers.map((s) => Keypair.fromSecret(s));
  console.log(`multisig account M: ${m.publicKey()}`);
  signers.forEach((s, i) => console.log(`signer ${i + 1}: ${s.publicKey()}`));

  // 2. Create and configure M
  let created = true;
  try { await server.getAccount(m.publicKey()); } catch { created = false; }
  if (!created) {
    const opAccount = await server.getAccount(operator.publicKey());
    const fund = new TransactionBuilder(opAccount, { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
      .addOperation(Operation.createAccount({ destination: m.publicKey(), startingBalance: '20' }))
      .setTimeout(60)
      .build();
    fund.sign(operator);
    console.log(`create M tx: ${await confirm(await server.sendTransaction(fund))}`);

    const mAccount = await server.getAccount(m.publicKey());
    const builder = new TransactionBuilder(mAccount, { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase });
    for (const s of signers) builder.addOperation(Operation.setOptions({ signer: { ed25519PublicKey: s.publicKey(), weight: 1 } }));
    builder.addOperation(Operation.setOptions({
      masterWeight: 0, lowThreshold: THRESHOLD, medThreshold: THRESHOLD, highThreshold: THRESHOLD,
    }));
    const configure = builder.setTimeout(60).build();
    configure.sign(m);
    console.log(`configure M tx (3 signers, threshold ${THRESHOLD}, master weight 0): ${await confirm(await server.sendTransaction(configure))}`);
  }

  // 3. Current admin proposes M
  const { latestLedger } = await server.getHealth();
  const liveUntil = latestLedger + 17_280; // about a day
  const proposeTx = await send(operator, Operation.invokeContractFunction({
    contract, function: 'propose_admin',
    args: [nativeToScVal(new Address(m.publicKey()), { type: 'address' }), nativeToScVal(liveUntil, { type: 'u32' })],
  }), [operator]);
  console.log(`propose_admin tx: ${proposeTx}`);

  // 4. M accepts, signed by two of the three signers (M is the transaction source, so the envelope signatures authorise it)
  const acceptTx = await send(m.publicKey(), Operation.invokeContractFunction({ contract, function: 'accept_admin', args: [] }), signers.slice(0, THRESHOLD));
  console.log(`accept_admin tx (signed by signers 1 and 2): ${acceptTx}`);

  // 5. Verify
  const admin = await readAdmin(contract, operator.publicKey());
  console.log(`get_admin: ${admin} ${admin === m.publicKey() ? '(= M, OK)' : '(MISMATCH)'}`);
  if (admin !== m.publicKey()) throw new Error('Admin was not moved');

  const probe = new TransactionBuilder(await server.getAccount(operator.publicKey()), { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(Operation.invokeContractFunction({
      contract, function: 'set_token_allowed',
      args: [nativeToScVal(new Address(operator.publicKey()), { type: 'address' }), nativeToScVal(false, { type: 'bool' })],
    }))
    .setTimeout(30)
    .build();
  // A simulation would succeed whoever signs (it only records the auth needed), so submit for real: it must be refused.
  // The call is harmless if it ever were accepted (it disallows a token that was never allowed).
  const prepared = await server.prepareTransaction(probe);
  prepared.sign(operator);
  const refused = await confirm(await server.sendTransaction(prepared)).then(() => false, () => true);
  if (!refused) throw new Error('The old operator key can still call admin functions');
  console.log('old operator key is refused for admin calls (OK)');
  console.log(`${NETWORK.explorerUrl}/contract/${contract}`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
