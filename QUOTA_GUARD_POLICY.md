# Snichat — global free-tier quota guard

Status: implementation contract for the Yandex Cloud + RuStore failover design. This document does not deploy infrastructure, change the production endpoint, or enable paid billing.

## User-visible rule

**If any tracked Yandex Cloud free-tier meter has one smallest billable unit or less remaining, Snichat enters global maintenance lock.** The app must stop operating as a messenger until the monthly allowance is confirmed refreshed and all required services pass health checks.

This is a global lock, not a per-feature degradation. It applies to every client version that uses the backend.

## What the lock does

1. The API checks the quota guard before accepting every authenticated operation.
2. When any meter reaches the threshold, the backend atomically changes the system state to `LOCKED_QUOTA`.
3. All API operations that can consume metered resources are rejected with HTTP 503 and stable code `QUOTA_GUARD_LOCKED`. No new messages, uploads, edits, profile changes, group changes, or push registrations are accepted.
4. The app displays a maintenance screen explaining that the free monthly resource allowance is nearly exhausted. It does not keep retrying requests in the background.
5. Locally cached data and the outgoing message queue are preserved. Queued operations are not transmitted while locked and are not silently discarded.
6. Push dispatch is paused as part of the global lock. No alternate provider may be used to bypass the lock.
7. The lock state is enforced server-side; hiding controls in the APK alone is not sufficient.

## Metering model

Track each billable resource independently. Never combine unlike units into one total.

Initial meters to configure for the selected Yandex services:
- Serverless request/invocation count.
- Serverless CPU time (vCPU-hours).
- Serverless memory time (GB-hours).
- Object Storage stored volume (GB-month).
- Object Storage request classes (PUT/POST/PATCH/LIST and GET/HEAD/OPTIONS).
- Outbound data transfer, where chargeable.

For each meter store:
- billing period in UTC calendar-month format;
- free allowance and unit;
- conservative consumed estimate;
- remaining estimate;
- last successful reconciliation timestamp;
- source and confidence of the measurement.

Trigger the global lock when **remaining <= 1 smallest billable unit** for any configured meter. The unit must be explicitly configured per meter (for example, one request, one MB, or the provider's smallest time increment); do not treat “1” as the same physical unit across meters.

## Avoiding surprise charges

Yandex billing/usage telemetry may be delayed and some free-tier allowances are not exposed as a real-time remaining counter. Therefore:
- Maintain conservative internal counters at the backend for every operation Snichat initiates.
- Reconcile those counters with provider usage data when available.
- Apply a safety margin for unmetered, delayed, or shared usage. If a meter cannot be measured reliably, fail closed and lock before accepting traffic that could incur charges.
- Do not assume a successful API response means the operation was free.
- Do not automatically enable a paid plan, attach a payment method, top up an account, or create paid resources.
- Quota guard state must be stored durably and updated atomically across primary and secondary API servers. Both servers must read the same authoritative state.

## Unlock rule

Do not unlock merely because the calendar date changed.

At the start of a new UTC calendar month:
1. Wait until the new free-tier period is confirmed by provider usage data, or until a conservative reconciliation procedure confirms the new allowance.
2. Reset only the monthly usage counters for meters whose free allowance actually renews monthly.
3. Recheck all required backend, database, storage, and push health checks.
4. Atomically change the state to `ACTIVE` only when every required check passes and every meter has a valid remaining allowance.

If provider usage data is delayed or ambiguous, remain locked. Never risk a paid overage to make the app resume earlier.

## Monthly free allowance is not the same as every quota

Yandex Cloud free-tier allowances generally renew by calendar month; unused free allowance does not roll over. However, technical service quotas, organization limits, account balance/debt, trial grants, and paid billing status are separate. They do not all reset at month-end. The implementation must maintain a per-service list of which meters truly renew monthly and must not reset other limits.

## Required API contract

Locked response:
```json
{
  "ok": false,
  "code": "QUOTA_GUARD_LOCKED",
  "retryable": true,
  "message": "Snichat временно приостановлен: бесплатный месячный лимит почти исчерпан. Приложение возобновит работу после подтверждения обновления лимита."
}
```

The client must:
- enter a full-screen maintenance state on this response;
- stop automatic retries and background sync;
- retain local session data and queued messages;
- periodically perform only a low-cost status check, with backoff, to discover an authorized unlock;
- resume queued operations only after the backend reports `ACTIVE`.

## Failover requirements

- Primary and secondary API endpoints must share the same durable quota state and idempotency store.
- A failover must never reset counters or bypass a lock.
- If the quota-state store is unavailable, reject metered writes (fail closed).
- Health-check requests must be separately budgeted and rate-limited.
- A server switch must not cause duplicate message sends.

## Acceptance tests before production

- Lock is triggered at exactly one remaining unit for each meter.
- Lock is global across two API instances and survives restart.
- Every write route is rejected while locked.
- No queued request is sent while locked; local queue remains intact.
- Push dispatch is paused while locked.
- Switching primary/secondary does not bypass the lock or reset counters.
- Month rollover alone does not unlock the app.
- Confirmed monthly renewal plus passing health checks unlocks the app exactly once.
- Unknown/stale meter data causes fail-closed behavior.
- No paid billing setting or payment method is enabled by deployment.

## Deployment boundary

This policy is a design/implementation contract only. The current Supabase environment is staging, and Yandex Cloud/RuStore production infrastructure has not yet been provisioned or verified from the user's mobile network without VPN. Do not change the production APK endpoint or retire the existing backend until the replacement passes the network and acceptance gates.

## Example: monthly allowance renewal

For illustration only, suppose a particular provider meter grants **1,000,000 API invocations per calendar month**:

| Event | Meter usage | Allowance remaining |
|---|---:|---:|
| Start of month | 0 | 1,000,000 |
| After 900,000 invocations | 900,000 | 100,000 |
| At month end | Previous month's 900,000 is closed | Previous month's unused 100,000 expires |
| New month, after renewal is confirmed | 0 for the new period | 1,000,000 |

The unused 100,000 is **not** carried over or added to the new month's allowance. The new month starts with the provider's published allowance, not 100,000,000. The example is an invocation meter, **not a promise of one million chat messages**: one user action can trigger multiple billable API invocations, and some background operations may also consume invocations. Each provider meter must be tracked separately using the actual Yandex service pricing and metering unit.

