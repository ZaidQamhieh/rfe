# Version compatibility

Phones, desktops and agents upgrade independently. Every combination works unless a client is below the agent's raised minimum client apiVersion (see below): that combination is refused, and the message names the side to update. Until a floor is raised, every combination works and newer features simply switch off.

- The agent's authorized `GET /health` returns `apiVersion` (int) and `features` (sorted string ids).
- Missing `apiVersion` means 1 (v1.42.x agent). Missing `features` means none.
- Clients gate UI on feature ids (`hasFeature`), never on version strings, and keep baseline features always on.
- A route an older agent lacks answers 404/405; clients show "this PC's agent is too old for X, update it", not a generic failure.
- Everyone ignores unknown JSON fields and defaults missing ones.
- Changes are additive: new fields and headers are optional, a feature id is never reused or removed, an old client keeps working against a new agent. The one exception is the apiVersion 3 behaviour changes C1 and C2 listed below (C2 only for legacy rows, see its row).
- Add a feature id in `agent/internal/server/server.go` (`Features`) and list it here.

| id | adds |
|---|---|
| `pairRequest` | `/pair/request*`: phone-initiated pairing approved on the PC |
| `local-api` | the local socket or pipe: reported only to a caller on it, which serves the owner-only routes (see C4) |

## Minimum client apiVersion

`GET /health` also returns `minClientApiVersion` (int): the lowest client apiVersion the agent still serves. Absent means 1. The agent computes it as the largest of a constant compiled into the agent, the number in `min-client.json` in its data dir, and the number in a verified signed release manifest (its optional integer field `min_client_api`, 0 to 1048576, which `rfe update stage` applies once the bundle is staged; a larger or negative value makes the manifest invalid). It never goes down: restore, rollback and downgrade copy the highest floor into the data dir they put in place, and a request, header, body or peer never sets it. Nothing has raised it yet, so it is 1 and no combination below is refused. Clients send their apiVersion in the integer `X-RFE-Client-Api` header on every authenticated request (mobile and desktop do not send it yet; they must before any release raises the floor). While the floor is above 1, an authenticated request from the network with a missing or lower value is refused with 426 `CLIENT_TOO_OLD`, whose message tells the user to update the app; `GET /health`, the public routes, `DELETE /devices/{id}` (revoke, and a device removing itself) and the local socket are never refused. A client newer than the agent is not refused: the agent is the side that is behind. A floor is raised only for a change to authentication or authorization, the TLS pinning or pairing flow, a removed, renamed or re-meant field or route, the transfer protocol, the local socket protocol, or persisted data an older client reads; colours, layout, copy and additive fields or routes raise none. When it is raised, the matrix row for older clients in "Supported range" is changed to "refused, update the named side" in the same commit. Revoke, remove, reject and read-only always work.

## apiVersion 3

An agent that reports `apiVersion` 3 makes the changes below. `openapi.yaml` describes the apiVersion 2 behaviour in its main text where a change breaks clients, and marks the operation with an `x-rfe-v3` note; the other changes are written straight into the contract.

| # | Change | Breaks an apiVersion 2 client? |
|---|---|---|
| C1 | `DELETE /fs` on a path that does not exist: that item gets `ok=false`, `code=PATH_NOT_FOUND` | yes |
| C2 | `GET /transfers/{id}`, `PUT /transfers/{id}/chunks/{n}` and `POST /transfers/{id}/complete` answer only the device that opened the session and admin devices; anyone else gets 404 `NOT_FOUND`. The v2 agent already does this for devices with upload rights (conformance harness); only legacy rows with an empty device id are new, so a client that resumed such a session from another device now gets 404. Resuming from the device that opened the session is unchanged. | yes, but only for legacy rows with an empty device id |
| C3 | Pair-poll nonce (`GET /pair/request/{id}`) is sent in the `X-RFE-Pair-Nonce` header (preferred); the `nonce` query parameter is still read when the header is absent | no: the agent still reads the query form |
| C4 | `INVALID_NONCE` is in the error enum; the `/share/{token}` GET and `/share/{tokenHash}` DELETE parameter names are documented | no |
| C5 | Contract matches the code: `/fs/move` needs `modify` and `delete`; `/share/mint` needs `share`, `browse` and `download`; `PUT /content` needs `modify`; archive listing reads tar; a denied app view or launch is `CAPABILITY_DENIED` | no |
| C6 | `POST /share/mint` on a non-regular file: 422 `NOT_A_FILE`; `expiresInSeconds` above 7 days: 400 `BAD_REQUEST` | no |
| C7 | Archive extraction over its limit: 413 `PAYLOAD_TOO_LARGE` (was 500); renaming an entry onto itself: 200 no-op; uploads and archives are published with mode 0644 filtered by umask (was 0600) | no (fixes) |

### What a client does about C1 to C3

- C1: an apiVersion 3 agent reports a missing path as a failed item inside the 200 result list. A client that treated "no error entry" as "gone" must read `ok` on every item (it already must, see `BatchResult`). Against an older agent, a missing path was not reported this way.
- C2: see its row above; a client treats the 404 like any other missing session.
- C3: the pair-poll request carries the nonce in `X-RFE-Pair-Nonce`; the agent reads the header when set and otherwise the `nonce` query parameter (agent/internal/next/pairing/request.go PollNonce; agent/internal/server/pair_request.go pollNonce); the mobile and desktop clients send both forms on every poll (agentClient.ts pairRequestStatus; desktop agent_client.rs pair-poll builder), so a client does not choose between them. Whether an older agent ignores the header is not verified here.
- C4: the pairing approve, reject, list-pending and generate routes and `PUT /apps/policy` answer 403 over HTTPS for every caller, owner devices included; only the local socket (`local-api` in `/health` features) serves them. Until the desktop and CLI use the socket (rfe-6rgz.5, .6) the phone and desktop cannot approve a pairing from the network. The audit enum gains `pair_request_approved`, `pair_request_rejected`, `pairing_code_minted`, `apps_policy_changed`, `settings_changed`, `user_removed`; `local:<uid>` and `device:<name>` actors appear.

## Supported range

| Agent | Phone / desktop built for apiVersion 2 | Phone / desktop built for apiVersion 3 |
|---|---|---|
| apiVersion 3 (current) | everything except C1 (missing-path deletes show as failed items) and C2 (legacy rows only) | everything |
| apiVersion 2 (the releases before the apiVersion 3 one, newer than v1.43.0) | everything | everything, using the apiVersion 2 forms of C1 to C3 |
| agent-v1.43.0 | everything except `pairRequest` (older nonce protocol): the app says "agent too old for asking to pair", offers QR pairing | same |
| older than v1.43.0 (v1.42.x) | unsupported, the user must update to v1.43.0 or later. Sign-in is refused: the agent only checks the bare-nonce proof, which a relay can replay, and the app never downgrades to it. The app says "agent too old to sign in, update it" | same |

Older apps against a newer agent keep working except for the apiVersion 3 behaviours above: the agent otherwise only adds fields and routes.

## Version matrix (scenario suite)

The scenario suite runs two combinations from the previous release's binaries: the new client against the previous daemon, and the previous client against the new daemon. Each combination must pass every scenario its older side supports, or be refused by a raised minimum client apiVersion. Status: not yet run, because no non-rc `host-v*` release exists (only `host-v1.0.3-rc.1`); it starts with the first one. The OpenAPI breaking-change gate (`.github/workflows/compat.yml`, `tools/compat-gate.sh`) meanwhile diffs `openapi.yaml` against the one at tag `desktop-v1.0.3`, then against the newest non-rc `host-v*` tag.
