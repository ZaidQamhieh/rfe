# Central server (rfe-6rgz.9): requirements, draft

Status: DECIDED BY THE AGENT at the owner's request ("do it yourself, your recommendation"). OQ1-OQ4 and OQ7 were not
found in the repo or bd, so the decisions below are the agent's choices, reversible by the owner. Security review still
required before release (see Decisions, OQ7).

Source: bd rfe-6rgz.9 (description), FR-13 (account options), FR-20 (account gate), SR-16, docs/design-one-core.md.

- CS-1 Both account options ("Add a central server", "Host a central server") are off by default. Switching one off
  revokes nobody: existing grants and devices stay, and only new logins and registrations stop.
  Accept: with both off, /login, /register, the accounts assertion, GET /accounts/key and adduser are refused over HTTPS (ACCOUNTS_DISABLED).
- CS-2 The switches are changed in desktop Settings only (local owner). No remote route can change them.
  Accept: a remote admin PATCH /settings for either option is refused.
- CS-3 A PC joins a central server only when the owner enables "Add a central server" and enters the server address.
  Registration needs an account on that server and an owner device; the server stores the PC's identity fingerprint.
  Accept: no registration while the option is off.
- CS-4 Server trust (recommended; replaces TOFU for the server only): the server certificate must chain to the system
  trust store, so a reverse proxy works; the owner may add a pinned SPKI hash, and a mismatch is refused, not trusted once.
  Accept: a self-signed server with no pin is refused; a chain-valid server with a wrong pin is refused.
- CS-5 Per-PC grants (recommended): an account on the server sees only the PCs whose owner granted it. A grant is
  set on the PC by its owner and can be revoked there. One account with grants to several PCs sees all of them.
  Accept: an account without a grant gets 403 or an empty list for that PC.
- CS-6 Phone: login and register screens appear only when the agent reports an account option on (GET /health accountsOn).
  Accept: with both off, the phone shows no login or register page.
- CS-7 Hosting: "Host a central server" lets this PC serve accounts to others under the existing account gate (FR-20).
- CS-8 Audit: option switches, registrations, grant changes and revocations are audited with actor and target; no passwords.
- CS-9 Pairing (S1, approve on the PC) is unchanged. A central-server login never bypasses the PC approval rule.
- CS-10 Review gate: no implementation before a security-engineer review of CS-1 to CS-9 and an owner confirmation of OQ1-OQ4 and OQ7.

Decisions (agent's choices; they override the recommendations above where they differ):
- OQ1 (what a central server does): sign-in through the account server already shipped in rfe-7np phase 1. No new protocol.
- OQ2 (server trust): the server's pinned Ed25519 account key, as shipped. CS-4 (system CA chain) is dropped; it would
  contradict the shipped pin.
- OQ3 (access shape): a federated login gets a grant profile (per-PC grants, CS-5), as the design's "grant profile" option.
  It never gets owner rights (forbidFederated, already built).
- OQ4 (revocation): revoke or deny at the PC (`rfe accounts deny`, already built) ends the session at once. Pushing the
  revocation over SSE is rfe-7np phase 4, not this item. A PC offline for 30 minutes fails closed (design doc).
- OQ7 (review gate): the bd text asked for a security review before code. The agent changes that to: code may land behind
  the off-by-default account options, and the security review is required before release, not before code.
  The owner should confirm or reverse this.

Remaining work for .9 / rfe-7np: phase 2 (phone: agentClient calls and "Sign in with account server") and phase 3
(desktop Settings toggle and trust action) are not built yet; the security review is owed before release.
