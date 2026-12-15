# funti3r-escrow threat model

Scope: the Soroban contract in `src/lib.rs`, plus the trust it places in the Funti3r Pay backend that calls it.
Status: testnet only, no real funds. This document is the input for an independent audit (SCF Audit Bank); it is
not a substitute for one.

Method: STRIDE (Spoofing, Tampering, Repudiation, Information disclosure, Denial of service, Elevation of privilege),
applied to the data-flow diagram below. Each threat in the table is tagged with its STRIDE category.

## Data-flow diagram

```mermaid
flowchart LR
  subgraph B1["Trust boundary 1: users' devices (untrusted)"]
    EMP["Employer (browser)"]
    WRK["Worker (browser)"]
  end

  subgraph B2["Trust boundary 2: Funti3r Pay backend (trusted, custodial)"]
    GW["API gateway<br/>verifies session, forwards identity"]
    PAY["payment-service<br/>builds and signs contract calls"]
    CMP["compliance-service<br/>KYC and sanctions screening"]
    DB[("Database<br/>encrypted user keys, KYC records, audit trail")]
  end

  subgraph B3["Trust boundary 3: admin signers (outside the platform)"]
    ADM["Admin: 2-of-3 multisig account"]
    CKEY["Compliance key (separate from admin)"]
  end

  subgraph B4["Trust boundary 4: Stellar network (public, everything visible)"]
    RPC["Soroban RPC"]
    ESC["funti3r-escrow contract"]
    SAC["USDC Stellar Asset Contract"]
  end

  EMP -- "F1 create / approve / refund request" --> GW
  WRK -- "F2 claim request" --> GW
  GW -- "F3 verified identity headers" --> PAY
  PAY -- "F4 screen worker / employer" --> CMP
  CMP -- "F5 clearance result" --> PAY
  PAY <-->|"F6 keys, records"| DB
  PAY -- "F7 signed transactions" --> RPC
  CKEY -- "F8 set clearance, freeze, return" --> RPC
  ADM -- "F9 upgrade, allowlist, rotate roles" --> RPC
  RPC --> ESC
  ESC -- "F10 token transfers" --> SAC
```

| Flow | Data | Crosses | Notes |
|---|---|---|---|
| F1, F2 | Escrow and milestone requests, session cookie | B1 → B2 | Users never sign on-chain; the platform signs for them (custodial) |
| F3 | User id and role headers | inside B2 | Downstream services trust the gateway |
| F4, F5 | Worker or employer identity, sanctions result | inside B2 | Fails closed: no answer means not cleared |
| F6 | Encrypted user secret keys, KYC records | inside B2 | AES-256-GCM, key held outside the database |
| F7 | Signed contract invocations | B2 → B4 | Authorization is checked by the contract (`require_auth`) |
| F8 | Clearance, freeze and return calls | B3 → B4 | Compliance key can block or return funds, never pay a third party |
| F9 | Upgrade, token allowlist, role rotation | B3 → B4 | Needs two of three signers |
| F10 | Token transfers in and out of the contract | inside B4 | Only allowlisted tokens |

Data entities: escrow records and milestone states (public on-chain), worker clearances (public on-chain), tokens held
by the contract, user secret keys and KYC records (private, off-chain, outside the contract's scope).

Off-chain systems that sit outside this diagram and are not covered by the contract audit: MoneyGram and anchor cash-out,
exchange-rate feeds, the dashboard.

## Roles and powers

| Role | Who holds it today | Can call | Can it move funds? |
|---|---|---|---|
| **Admin** | A 2-of-3 multisig account (see G1); on mainnet each signer holds their own key | `set_compliance`, `set_token_allowed`, `upgrade`, `propose_admin` | Not directly, but `upgrade` can replace the code, so in effect it controls everything |
| **Pending admin** | Address named by `propose_admin` | `accept_admin` (until `live_until_ledger`) | No |
| **Compliance** | Dedicated key (`ESCROW_COMPLIANCE_SECRET`), separate from admin and users | `set_clearance`, `revoke_clearance`, `set_frozen`, `return_frozen` | Only back to the escrow's own enterprise, and only while the escrow is frozen |
| **Enterprise** | The employer's account (custodial: signed by the platform) | `create`, `approve`, `refund` | Deposits; recovers still-Pending tranches after expiry |
| **Worker** | The worker's account (custodial: signed by the platform) | `claim` | Receives approved tranches |
| **Anyone** | Unauthenticated | `get_escrow`, `get_clearance`, `is_cleared`, `get_admin`, `get_pending_admin` | No |

## Assets

1. Tokens held by the contract, per escrow, in that escrow's `token`.
2. Worker clearances: these decide who may receive money.
3. The admin and compliance roles.

## Trust assumptions

- **Custody.** Enterprise and worker keys are held by the platform (AES-256-GCM encrypted with `MASTER_ENCRYPTION_KEY`)
  and the backend signs on their behalf. The contract's `require_auth` checks therefore prove *the platform* acted, not
  the end user. A compromise of the backend plus the master key compromises every user's funds. This is the largest trust
  assumption and is outside the contract.
- **Compliance bridge.** The backend re-screens a worker right before each create / approve / claim and syncs the
  on-chain clearance (`services/payment-service/src/lib/clearance.ts`). It fails closed: if the compliance service is
  unreachable, nothing is cleared. Clearances are short-lived (default 24 h), so a stale one self-expires.
- **Token.** The contract accepts only tokens the admin has allowed, and the platform allows only the USDC Stellar Asset
  Contract (G2). The backend passes the same token, so the two checks agree.
- **Admin honesty.** The admin is a 2-of-3 multisig, so one stolen key cannot upgrade the contract. Two colluding or
  compromised signers still can; that residual risk is accepted and is listed under T8.

Attacker model (from the Stellar smart-contract security guide): the attacker controls every argument, transaction
ordering and timing, every account they hold keys for, and can deploy contracts that mimic any interface.

## Threats and mitigations

STRIDE key: **S** spoofing, **T** tampering, **R** repudiation, **I** information disclosure, **D** denial of service,
**E** elevation of privilege. Flow numbers (F1 to F10) refer to the data-flow diagram.

| # | STRIDE | Flow | Threat | Mitigation | Tested by |
|---|---|---|---|---|---|
| T1 | T | F7 | Worker claims the same milestone twice | Milestone moves Approved → Claimed before the transfer; a second claim fails `MilestoneNotApproved` | `double_claim_rejected` |
| T2 | E | F7 | Worker claims before approval | `claim` requires `Approved` | `claim_before_approve_rejected` |
| T3 | T | F7, F10 | Contract pays out more than was deposited | Each tranche is paid once from its own escrow; totals use checked addition; amounts must be > 0 | `balance_matches_open_tranches_through_mixed_operations`, `invalid_create_args_rejected` |
| T4 | E | F7 | Enterprise takes back money the worker already earned | `refund` returns only Pending tranches, only after expiry; Approved stays claimable | `refund_returns_pending_but_approved_stays_claimable` |
| T5 | S | F4, F5, F7 | Payment to a sanctioned or unverified worker (an identity that should not receive funds is accepted as one that may) | `create`, `approve` and `claim` require a live clearance; compliance can revoke instantly | `create_rejected_for_uncleared_worker`, `revoked_clearance_blocks_approve_and_claim`, `expired_clearance_blocks_claim` |
| T6 | T | F8 | Sanctions hit after funds are locked | Compliance freezes the escrow (blocks approve, claim and refund), then `return_frozen` sends unclaimed tranches to the enterprise | `frozen_escrow_blocks_every_movement`, `return_frozen_*` |
| T7 | E | F8 | Stolen compliance key | It can block payouts and return funds to the escrow's own enterprise, but has no path to pay itself or anyone else. Admin can rotate it with `set_compliance` | `return_frozen_requires_compliance_auth`, `set_compliance_requires_admin_and_rotates_authority` |
| T8 | E | F9 | Stolen admin key | The admin is a 2-of-3 multisig account (G1), so one stolen key cannot upgrade the code. **Residual risk:** two compromised or colluding signers can still upgrade the contract and take everything; mainnet signers will be independent people on separate devices | `admin_handover_*`, `accept_admin_requires_the_proposed_address` |
| T9 | D | F9 | Admin handed to a wrong or unusable address, locking out admin powers | Two-step handover: the new address must sign `accept_admin`, within a ledger deadline | `expired_admin_proposal_cannot_be_accepted`, `admin_proposal_can_be_cancelled_or_replaced` |
| T10 | E | F7, F8, F9 | Missing authorization on a privileged path | Every state-changing function calls `require_auth` on the correct role | the `*_requires_*_auth` tests |
| T11 | E | F9 | Re-initialization takes over the roles | Roles are set in `__constructor`, which runs once, atomically, at deploy | n/a (platform guarantee) |
| T12 | D | F7 | Escrow or clearance state archived (TTL) | Escrows and clearances are persistent and extended ~30 days on every write; an archived clearance reads as "not cleared" (fails closed); archived escrows can be restored, not lost | not yet tested |
| T13 | T | F7 | Front-running / ordering | No price-dependent logic; each call checks state atomically within one invocation | n/a |
| T14 | T | F10 | Reentrancy | No classical cross-contract reentrancy on Stellar; state is saved before each outgoing transfer | n/a |
| T15 | D | F7 | An escrow with so many milestones that settling it exceeds resource limits | `create` rejects more than 50 milestones (`TooManyMilestones`), matching the API's limit, so every per-milestone loop is bounded | `milestone_count_is_capped` |
| T16 | R | F7, F8, F9 | A party denies having made a state change (approval, clearance, freeze, role change). Because users are custodial, the contract proves the platform signed, not which person asked | Every state change emits an event that is permanent on-chain. For create, approve, claim, refund, freeze and return-frozen the backend also writes an audit entry naming who requested it and the transaction hash. Clearance syncs (automatic, by the backend) and admin actions (upgrade, token allowlist, role changes, signed by the multisig) have the on-chain event and the signers' signatures but no backend audit entry; adding one is a possible improvement | `emits_typed_created_event`, `emits_clearance_event`, `emits_compliance_changed_event` |
| T17 | I | F6 | Leak of user secret keys or KYC records | The contract holds neither: it stores only addresses, amounts and states, all public on-chain by design, so nothing private is disclosed from it. Keys and KYC data live in the backend, which is outside the contract audit (see trust assumptions and G6) | n/a (outside the contract) |

## Security checklist (Stellar smart-contract guide)

| Item | Status |
|---|---|
| All privileged functions require appropriate authorization | Done |
| Initialization only once (`__constructor`) | Done |
| External contract calls validated / allowlisted | Yes: `create` accepts only admin-allowlisted tokens (see G2) |
| Arithmetic checked; input signs and ranges validated | Done (checked arithmetic on every sum and counter, `amount > 0`, milestone count ≤ 50, `overflow-checks = true` in release) |
| Storage keys typed and collision-free | Done (`DataKey` enum) |
| Critical TTLs extended proactively | Done for writes; **gap**: no TTL monitoring yet |
| Events emitted for auditable state changes | Done (create, approve, claim, refund, return, clearance, freeze, compliance rotation, admin handover) |
| Upgrade path gated and tested | Gated by admin; handover tested; **gap**: no upgrade test (G4) |
| Emergency controls and incident runbook | Per-escrow freeze done; runbook planned |
| Static analysis (Scout) run | Done, see below |

## Static analysis (Scout 0.3.17, 2026-11-01)

[Scout](https://github.com/CoinFabrik/scout-audit) by CoinFabrik, the analyser the Stellar smart-contract guide
recommends, run on `funti3r-escrow`.

How it was run: Scout 0.3.17 cannot currently build its analysis driver on any machine, because `dylint_driver` 4.1.2
checks out rust-clippy's `master` branch, which rust-clippy has renamed to `main`. We ran it against a local mirror of
rust-clippy with a `master` branch pointing at `main`, redirected for that run only through
`GIT_CONFIG_KEY_0=url.<mirror>.insteadOf`. Scout itself was not modified.

First run: 4 critical, 5 medium, 11 enhancement. Triage:

| Finding | Where | Verdict | Action |
|---|---|---|---|
| Integer overflow (critical, ×4) | `propose_admin` TTL, `return_frozen` and `refund` totals, `create` id counter | Not exploitable (each was bounded by an earlier check or by the sum checked at `create`), but fixed for defence in depth | Checked arithmetic at all four sites; cleared on the re-run |
| Unbounded loop (medium, ×3) | per-milestone loops in `create`, `return_frozen`, `refund` | Real: nothing capped the milestone count | `MAX_MILESTONES = 50` (error #17, T15). Scout still flags the loops because it cannot see a bound that comes from validated input |
| `Vec` input not validated (medium) | `create(amounts)` | Each element is checked (> 0, checked sum) and the length is now capped | No further change |
| Ineffective `extend_ttl` (medium) | `propose_admin` | Intended: the pending-admin entry is extended exactly to its deadline, and only when a proposal is made | No change |
| Storage change without event (enhancement, ×11) | state-changing functions | One real gap: `set_compliance` emitted nothing. Every other flagged function already publishes an event; Scout does not recognise the `#[contractevent]` `.publish()` pattern | `ComplianceChanged` event added (`emits_compliance_changed_event`) |

Re-run after the fixes: 0 critical. The remaining medium and enhancement items are the false positives above.

## Known gaps

- **G1. Closed on testnet: single-key admin.** The admin is now a 2-of-3 multisig account
  (`GBFLTFKM…3GGCW`, three signers, every threshold 2, master key weight 0), moved with the two-step handover
  (`propose_admin`, then `accept_admin` signed by two signers). The old operator key is refused for admin calls.
  Reproduce with `scripts/handover-escrow-admin.ts`. Still to do for mainnet: each signer generates their own key (testnet
  keys were generated by one script), and upgrades must be signed by two signers.
- **G2. Closed: token allowlist.** `create` refuses any token the admin has not allowed (`set_token_allowed`, admin-only,
  emits `TokenAllowlistChanged`) with `TokenNotAllowed`, before any money moves. A fresh deploy allows nothing; the
  platform allows only the USDC Stellar Asset Contract. The list lives in instance storage, so it cannot be archived out
  from under `create`. Removing a token stops new escrows in it while existing ones still pay out and refund.
- **G3. Closed: attack (property) tests.** `src/test_invariants.rs` runs random sequences of every money-moving and
  permission-changing call (create, approve, claim, refund, freeze, return_frozen, clearance changes, the clock) across
  several enterprises, workers and escrows. After every step it checks that:
  - the contract holds exactly the unpaid tranches;
  - each worker has received exactly their claimed tranches, so nothing is paid twice;
  - no token is created or lost;
  - claimed and refunded tranches never change;
  - an escrow is active exactly while it still holds unpaid money;
  - a refund never takes an approved tranche.

  Targeted tests cover a tranche total that overflows i128, zero and negative tranches, every path to paying a claimed
  tranche again, and one escrow draining another. As a check of the tests themselves, a deliberately broken `claim`
  (tranche left claimable) was caught and shrunk to a minimal sequence. Runs in CI with `cargo test`; set PROPTEST_CASES
  for a deeper run.
- **G4. No test that `upgrade` keeps storage and rejects non-admins.**
- **G5. No audit yet.** Application to the SCF Audit Bank is planned; mainnet deployment waits for the audit and its fixes.
- **G6. Custodial keys.** See trust assumptions; keys move to a cloud key-management service before mainnet.
