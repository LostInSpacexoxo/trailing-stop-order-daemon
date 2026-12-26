# Trailing stops v0.1.0

## Goal

Provide a Node 20+ ESM library and CLI to plan, watch, inspect and cancel a single guarded exit on any of ten Siebly SDKs.

## Decisions

- Poll public SDK markets, use decimal strings and exchange precision, and keep private clients lazy. Default to simulation. Support USD or stablecoin quotes and document venue and execution limits.
- Bind one position and execution mode to a state file. Serialize writers, atomically checkpoint every sample and persist intent before submission. Stop for reconciliation on ambiguous results. Only recorded live orders can be canceled.
- Use spot orders on nine venues and reduce-only perpetual orders on Hyperliquid. Reject quote-sized market buys. Recheck the recorded order ID with the SDK before requesting a live cancellation.
- Use SDK defaults for attribution and disclose Hyperliquid referral and builder fees. Keep credentials and SDK errors out of output.

## Acceptance criteria

Long and short stops, activation, take profit, bounded watches, rounded exits, hard caps, restart safety and scoped cancellation work through both interfaces. Ship installable CLI, declarations, license and usage examples.

## Test plan

Exercise arithmetic, recovery, CLI and all ten real public and signed SDK transports offline on loopback. Check typecheck, build, formatting, packed install and live opt-in refusal. Provide a separate opt-in public smoke test for all venues. Do not contact production during development.
