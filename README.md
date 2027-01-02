## Kubernetes Web LightClient

Kubernetes Web LightClient is a web-based user interface for Kubernetes. In its current version, it has the following features:

- List: Deployment, ReplicaSet, StatefulSet, DaemonSet, Pod, Job, CronJob, Service, Ingress, NetworkPolicy, HorizontalPodAutoscaler, PodDisruptionBudget, ConfigMap, Secret, PVC, StorageClass, Node, Namespace
- Sortable list columns (name, status, age, restarts, ...) and one-click status quick-filters (pods: "Not running", "Pending", "Terminating", "Failed", "CrashLoopBackOff", "Image pull error", "Not ready" and "Restarts > 0"; events: "Warnings only"; nodes and PVs: "Has warnings"); list deep links accept `?filter=` to preselect them
- Cluster health overview as the authenticated landing page: node readiness, pods not running by state, the most recent deduplicated warnings, the workloads with the most restarts and capacity versus requests/limits/usage; every tile and row deep-links into the corresponding filtered list or details. Missing `k8s:read`/`stats:read` scopes and an absent metrics-server degrade to per-tile notes instead of errors
- Per-user persisted list preferences: the active column sort and quick-filters of each list follow the user across devices via `GET/PUT /api/resources/selections` (`listPreferences` field); in a PUT body a field that is omitted (`selectedIds` or `listPreferences`) leaves the stored value unchanged
- Delete objects (configurable, see `ALLOWED_DELETABLE_OBJECTS`)
- For Pod: Display Log
- Workload drill-down: Deployment, StatefulSet, DaemonSet, Job and CronJob rows open their pods (via the workload label selector, with an owner-chain fallback) and a merged, timestamp-ordered multi-pod log stream (up to 10 pods, `[pod]` prefixes) with search and regex filtering
- Waiting containers (`ImagePullBackOff`, `ErrImagePull`, `CreateContainerConfigError`, `CrashLoopBackOff`, ...) are reported in the log dialog with guidance, the pod conditions and its warning events instead of a generic error
- For Deployment, DaemonSet, StatefulSet: Rollout restart
- For Node: CPU and Memory information
- Read-only YAML manifest view per object: the details dialog renders `describe` and the raw manifest as YAML with a copy button
- Shareable per-object deep links: an open details or logs dialog is encoded in the URL query (`dialog`, `name`, `dialogNamespace`) so views survive a refresh and can be bookmarked
- Global search palette: `Ctrl/Cmd+K` (or `/` when focus is not in an input) searches all enabled resource types and namespaces by object name, namespace, labels, container image, node and IP/pod IP; results are grouped by type with status context and open the object details (Enter) or the filtered list (Shift+Enter) through stable URLs
- Related tab in the details dialog: owner chain, workload pods, Deployment ReplicaSets, Services and Ingresses selecting the object's labels, referenced ConfigMaps/Secrets, the pod's node and the object's Events — every entry navigates to its own details or filtered view
- Optional LLM Recommendations: an analysis and advice on the current cluster, generated on a schedule (default: every Monday) or on demand, displayed in the Stats section and sent to the [notifications service](https://github.com/devopsplaybook-io/notifications) when enabled; notifications are sent with source `kubernetes-web-lightclient` suffixed with the normalized application name (e.g. `kubernetes-web-lightclient-kubernetes`) when `APPLICATION_TITLE` is set. When enabled, an aggregated summary of cluster statistics is sent to the configured external LLM provider; pod names are excluded by default (`LLM_RECOMMENDATION_INCLUDE_POD_NAMES`) and the summary is bounded (`LLM_RECOMMENDATION_TOP_N`, `LLM_RECOMMENDATION_MAX_SUMMARY_CHARS`), see [LLM recommendations and external data flow](#llm-recommendations-and-external-data-flow)
- Shared web UI with persisted theme preferences, accessible alerts and loading indicators, and offline status

![Pods Screenshot](docs/images/pods.png?raw=true)
![Stats Screenshot](docs/images/stats.png?raw=true)

## Installation

This client is meant to be deployed with Kubernetes. Here is an example YAML file.

**Notes:**

- The service account is bound to the least-privilege ClusterRole `kubernetes-web-lightclient-role` shipped in [rbac.yaml](docs/deployments/kubernetes/kubernetes-web-lightclient/base/rbac.yaml): it grants `get`/`list` only (no `watch`) on the listed API groups, pod deletion only by default, and workload mutation rules (`rollout restart`, `scale`, `create job`) gated by the `k8s:write` scope. Adjust its rules as needed; see the [RBAC notes](docs/deployments/kubernetes/README.md#rbac-least-privilege).
- `APPLICATION_TITLE` is an optional name that can be given to the instance.
- For the Stats page to be fully functional (CPU/memory usage metrics), the [Kubernetes Metrics Server](https://github.com/kubernetes-sigs/metrics-server) must be installed in the cluster.
- An optional ingress [NetworkPolicy](docs/deployments/kubernetes/kubernetes-web-lightclient/optional/networkpolicy.yaml) is provided; it is not applied by default because ingress-controller labels differ per cluster — adapt the selectors and apply it explicitly. The [deployment hardening notes](docs/deployments/kubernetes/README.md#resource-sizing-and-hardening) cover volume ownership, the read-only root filesystem and memory sizing.

To launch the application in Kubernetes with the default configuration:

```bash
git clone https://github.com/devopsplaybook-io/kubernetes-web-lightclient
cd kubernetes-web-lightclient/docs/deployments/kubernetes/kubernetes-web-lightclient
kubectl kustomize . | kubectl apply -f -
```

To launch the application with the service exposed as a NodePort (for local cluster access):

```bash
git clone https://github.com/devopsplaybook-io/kubernetes-web-lightclient
cd kubernetes-web-lightclient/docs/deployments/kubernetes/kubernetes-web-lightclient-nodeports
kubectl kustomize . | kubectl apply -f -
```

## Releases and image tags

The current release is `0.67.0` (server `0.24.0`); the container image is `devopsplaybookio/kubernetes-web-lightclient`.

- Every pull request publishes an immutable build tagged `beta-pr-<n>` and also advances the moving `beta` tag to that build, so a change can be tested before it is merged.
- Merging the pull request promotes the exact tested image digest to the release tags `beta`, `0`, `0.67`, `0.67.0` and `latest`. Only the full `X.Y.Z` tag is immutable; the other tags are moving aliases.
- Pin the full `X.Y.Z` tag in production — the example overlay in `docs/deployments/kubernetes/kubernetes-web-lightclient/kustomization.yaml` does. A pinned deployment never changes silently and reports an unambiguous version. Use `beta` or `latest` only for non-production or explicitly auto-updating environments.
- A deployment tracking a moving alias moves to a new release only after the alias points at it and the pod is recreated (for example with `kubectl rollout restart`). Environments that track `beta` therefore need a restart, or a switch to the pinned tag, to pick up `0.67.0`.
- Follow the [release checklist](docs/RELEASING.md) when cutting a release; the `manifest-verify` CI job fails if this section drifts from the package versions.

## Configuration

Configuration can be provided via a JSON configuration file (using the ConfigMap) or environment variables.

See the [ConfigMap YAML](docs/deployments/kubernetes/kubernetes-web-lightclient/base/configmap.yaml) for an example configuration.

Any credential (`JWT_KEY`, `DATABASE_POSTGRES_PASSWORD`, `OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER`, `LLM_API_KEY`, `NOTIFICATIONS_TOKEN`) must be provided from a Kubernetes Secret, never stored in the ConfigMap. The example deployment loads the optional Secret `kubernetes-web-lightclient-secrets` through `envFrom.secretRef` with `optional: true`, so the default install starts without it; create that Secret with the credential as an environment-variable-named key (for example `OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER`) to inject it, since environment variables take precedence over `config.json`.

| Parameter                                               | Description                                                                                                           | Default       | Availability                        |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------- |
| APPLICATION_TITLE                                       | Name of the application (for PWA and as suffix of the notification source)                                            | Kubernetes    | Environment variable                |
| CONFIG_FILE                                             | Path of the JSON configuration file                                                                                   | config.json   | Environment variable                |
| API_PORT                                                | Port the HTTP API listens on                                                                                          | 8080          | Config file or environment variable |
| DATA_DIR                                                | Directory of the persistent volume holding the database, caches and stats                                             | /data         | Config file or environment variable |
| LOG_LEVEL                                               | Log level (`debug`, `info`, `warn`, `error`)                                                                          | info          | Config file or environment variable |
| ALLOWED_DELETABLE_OBJECTS                               | Object types that can be deleted: `NONE`, `ALL`, or a comma-separated list of object types (e.g. `pod`, `deployment`); the example ClusterRole grants `delete` on pods only, uncomment the opt-in RBAC rule for other types | pod           | Config file or environment variable |
| DATABASE_TYPE                                           | Database backend: `sqlite` or `postgres`                                                                              | sqlite        | Config file or environment variable |
| DATABASE_POSTGRES_HOST                                  | Postgres host (alias: `POSTGRES_HOST`)                                                                                | (empty)       | Config file or environment variable |
| DATABASE_POSTGRES_PORT                                  | Postgres port (alias: `POSTGRES_PORT`)                                                                                | 5432          | Config file or environment variable |
| DATABASE_POSTGRES_USER                                  | Postgres user (alias: `POSTGRES_USER`)                                                                                | (empty)       | Config file or environment variable |
| DATABASE_POSTGRES_PASSWORD                              | Postgres password (alias: `POSTGRES_PASSWORD`); keep it in a Secret                                                   | (empty)       | Config file or environment variable |
| DATABASE_POSTGRES_DATABASE                              | Postgres database name (alias: `POSTGRES_DB`)                                                                         | (empty)       | Config file or environment variable |
| DATABASE_POSTGRES_STATEMENT_TIMEOUT_MS                  | Per-session `statement_timeout`; `0` disables it                                                                      | 0             | Config file or environment variable |
| DATABASE_POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS        | Per-session `idle_in_transaction_session_timeout`; `0` disables it                                                    | 0             | Config file or environment variable |
| DATABASE_SQLITE_JOURNAL_MODE                            | SQLite journal mode applied at open; empty keeps the SQLite default (`delete`)                                        | (empty)       | Config file or environment variable |
| DATABASE_SQLITE_BUSY_TIMEOUT_MS                         | SQLite `busy_timeout` in milliseconds; `0` keeps the driver default (5000)                                            | 0             | Config file or environment variable |
| DATABASE_SQLITE_FOREIGN_KEYS                            | Enable the SQLite `foreign_keys` pragma                                                                               | true          | Config file or environment variable |
| STATS_FETCH_FREQUENCY                                   | Frequency (in seconds) to fetch stats from Kubernetes                                                                 | 60            | Config file or environment variable |
| STATS_IDLE_FETCH_FREQUENCY                              | Frequency (in seconds) to fetch stats from Kubernetes when no client is polling `/api/stats/nodes`                        | 300           | Config file or environment variable |
| STATS_RETENTION                                         | Retention period (in seconds) for stats                                                                               | 86400 (1 day) | Config file or environment variable |
| POD_RESOURCES_FETCH_FREQUENCY                           | Frequency (in seconds) to refresh pod requests/limits                                                                 | 1800          | Config file or environment variable |
| CACHE_TTL                                               | Freshness window (in milliseconds) for a cached resource listing; older entries are still served while a background refresh runs | 30000         | Config file or environment variable |
| CACHE_MAX_AGE                                           | Maximum age (in milliseconds) a cached listing is served before the route answers `status:"expired"` (no data) and refreshes   | 3600000       | Config file or environment variable |
| REQUEST_QUEUE_CONCURRENCY                               | Maximum number of concurrent Kubernetes requests                                                                      | 2             | Config file or environment variable |
| REQUEST_QUEUE_MAX_LENGTH                                | Maximum number of Kubernetes requests waiting in the queue; further requests get `429`                                 | 20            | Config file or environment variable |
| REQUEST_TIMEOUT                                         | Timeout (in milliseconds) for every kubectl request (API routes, stats captures and CRD scans), counted from the moment it is queued | 20000         | Config file or environment variable |
| OPENTELEMETRY_COLLECTOR_HTTP_TRACES                     | OTEL collector endpoint for traces                                                                                    | (empty)       | Config file or environment variable |
| OPENTELEMETRY_COLLECTOR_HTTP_METRICS                    | OTEL collector endpoint for metrics                                                                                   | (empty)       | Config file or environment variable |
| OPENTELEMETRY_COLLECTOR_HTTP_LOGS                       | OTEL collector endpoint for logs                                                                                      | (empty)       | Config file or environment variable |
| OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS    | Interval (in seconds) to export logs                                                                                  | 60            | Config file or environment variable |
| OPENTELEMETRY_COLLECTOR_EXPORT_METRICS_INTERVAL_SECONDS | Interval (in seconds) to export metrics                                                                               | 60            | Config file or environment variable |
| OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER              | Authorization header for OTEL collection; a real bearer token is a credential and must come from a Secret, not the ConfigMap | (empty)       | Config file or environment variable |
| OPENTELEMETRY_COLLECTOR_AWS                             | Send telemetry to an AWS (X-Ray/CloudWatch) collector instead of an OTLP endpoint                                     | false         | Config file or environment variable |
| LLM_RECOMMENDATIONS_ENABLED                             | Enable LLM recommendations on the Stats page                                                                          | false         | Config file or environment variable |
| LLM_API_KEY                                             | API key of the OpenAI-compatible LLM provider                                                                         | (empty)       | Config file or environment variable |
| LLM_API_URL                                             | Chat completions endpoint of the LLM provider                                                                         | https://api.deepseek.com/chat/completions | Config file or environment variable |
| LLM_MODEL                                               | LLM model to use for recommendations                                                                                  | deepseek-chat | Config file or environment variable |
| LLM_RECOMMENDATIONS_CRON                                | Cron schedule for generating recommendations                                                                          | 0 8 * * 1 (every Monday at 08:00) | Config file or environment variable |
| LLM_RECOMMENDATION_INCLUDE_POD_NAMES                    | Include pod names in the summary sent to the LLM provider                                                             | false         | Config file or environment variable |
| LLM_RECOMMENDATION_TOP_N                                | Number of top nodes and top pod offenders included in the LLM summary                                                | 20            | Config file or environment variable |
| LLM_RECOMMENDATION_MAX_SUMMARY_CHARS                    | Maximum length of the LLM summary before it is truncated                                                              | 12000         | Config file or environment variable |
| LLM_REQUEST_TIMEOUT_MS                                  | Outbound timeout (in milliseconds) for the LLM chat completion; `0` disables it                                       | 60000         | Config file or environment variable |
| NOTIFICATIONS_API                                      | Notifications service API endpoint (e.g. `https://notifications.example.com/api/notifications`)                       | (empty)       | Config file or environment variable |
| NOTIFICATIONS_TOKEN                                    | Notifications service API token                                                                                       | (empty)       | Config file or environment variable |
| API_TOKENS_MAX_PER_USER                                | Maximum number of API tokens per user                                                                                 | 100           | Config file or environment variable |
| API_TOKENS_REVOKE_ON_PASSWORD_CHANGE                   | Revoke every API token when a user changes their password                                                              | false         | Config file or environment variable |
| JWT_KEY                                                | Signing key for JWT sessions. Empty means database-managed: a random key is generated once and stored in `metadata.auth_token`. A non-empty value must be random, at least 32 characters and not a known weak value; keep it in a Secret. Changing it invalidates all JWT sessions. | (empty) | Config file or environment variable |
| JWT_VALIDITY_DURATION                                  | JWT token validity, in seconds                                                                                         | 2592000 (30 days) | Config file or environment variable |
| JWT_SESSION_MAX_DURATION                               | Absolute session lifetime in seconds from the first login (0 disables the cap)                                         | 7776000 (90 days) | Config file or environment variable |
| JWT_REVOCATION_ENABLED                                 | Reject JWTs issued before a password/role/scope change (requires the `users.tokenVersion` migration)                   | false         | Config file or environment variable |
| LOGIN_CODE_ENABLED                                     | Enable cross-device login with a code: mounts `/api/users/login-codes` and offers the login and device-approval cards  | false         | Config file or environment variable |
| LOGIN_CODE_APPROVE_REQUIRE_PASSWORD                    | Require the approving user's password when approving a login code                                                      | false         | Config file or environment variable |
| PASSWORD_MIN_LENGTH                                    | Minimum password length (`0` accepts any non-empty password)                                                          | 0             | Config file or environment variable |
| AUTH_RATE_LIMIT_LOGIN_MAX                              | Login attempts allowed per rate-limit window (`<= 0` disables)                                                        | 10            | Config file or environment variable |
| AUTH_RATE_LIMIT_REFRESH_MAX                            | Session refreshes allowed per rate-limit window (`<= 0` disables)                                                     | 60            | Config file or environment variable |
| AUTH_RATE_LIMIT_WINDOW_SECONDS                         | Rate-limit window, in seconds                                                                                         | 60            | Config file or environment variable |
| CORS_POLICY_ORIGIN                                     | Comma-separated list of browser origins allowed to call the API. Empty emits no CORS headers (same-origin UI only); `*` allows any origin and is insecure | (empty) | Config file or environment variable |
| TRUST_PROXY                                            | Trusted proxy peer(s) for `req.ip` (used by rate limiting and audit): `false` (socket peer only), `true` (trust all), or a comma-separated IP/CIDR list such as `10.0.0.0/8`. Numeric hop counts are rejected (fail closed). Read at startup | false | Config file or environment variable |

Changes to the configuration file are applied without restarting the process: stats capture intervals, the request queue settings (`REQUEST_QUEUE_CONCURRENCY`, `REQUEST_TIMEOUT`, `REQUEST_QUEUE_MAX_LENGTH`), the cache freshness window (`CACHE_TTL`/`CACHE_MAX_AGE`) and the LLM recommendation clients/cron schedule are re-armed when the file is reloaded. Intervals below 10 seconds are clamped to 10 seconds with a warning. `API_PORT`, `DATA_DIR`, `CONFIG_FILE`, `DATABASE_*` and `TRUST_PROXY` are read at startup only and still require a restart.

The configuration file is watched, so the ConfigMap must be mounted as a **directory** (as the example deployment does) and `CONFIG_FILE` must point at the file inside it. A `subPath` mount is never updated by kubelet, so the watch would never fire. Kubelet propagation of a ConfigMap update takes up to about a minute.

Cross-device login with a code follows the standard in [`common-utils/docs/login-with-code.md`](https://github.com/devopsplaybook-io/common-utils/blob/main/docs/login-with-code.md). Only `LOGIN_CODE_ENABLED` is needed to turn it on; the other `LOGIN_CODE_*` tuning keys (TTL, rotation, grace, poll interval, attempts, rate limits) keep their documented defaults. Without the flag, both cards stay hidden and the password login is unchanged.

`GET /api/ready` is a public readiness endpoint: it returns `200 {"ready":true}` once the first stats capture has completed (or its 5-second deadline expired) and `503 {"ready":false}` before that. `GET /api/status` keeps returning `{"started":true}` as soon as the listener is up.

## Data at rest

The example deployment mounts a 1 GiB PersistentVolumeClaim at `DATA_DIR` (`/data`). The volume holds:

- `database.db` for SQLite deployments (with Postgres the data lives in the external database): users, password and API-token hashes, and session metadata;
- `cache/<type>.json`: gzip+base64 snapshots of the last resource listing per object type. `CACHE_TTL` (default 30 s) is the freshness window — older snapshots are served while revalidating, but never past `CACHE_MAX_AGE` (default 1 h); the files themselves persist;
- `pod-usage-stats.json`, `available-resources.json` and `llm-recommendation.json`: cached statistics, scanned resource types and LLM recommendations;
- legacy per-user `user-selections-<userId>.json` files, imported into the database at startup and left in place.

Because the volume contains credentials material and cluster inventory, it must be encrypted at rest (via an encrypted StorageClass or cluster-level disk encryption), its access must be restricted to this workload, and its retention/backup rules must match the sensitivity of the data.

From this release, Secret entries in cached resource listings are redacted before they are written: `data`, `stringData` and the `kubectl.kubernetes.io/last-applied-configuration` annotation are removed, and a legacy unredacted Secret cache (`cache/secret.json` and its `cache/secrets.json` alias) is deleted at startup. The command API applies the same redaction to every `get secret` JSON response, so secrets are never returned through it. Revealing Secret values is a separate, admin-only, audited action: `POST /api/kubectl/command/secret-reveal` (see the Command API section) lists the keys and base64 values of a single Secret in a namespace, records a `kubectl.secret-reveal` audit event, and requires the Kubernetes RBAC rule for secrets plus the `admin` role or `admin` scope.

## Stats API

The stats endpoints (`/api/stats/nodes`, `/api/stats/pod-resources`, `/api/stats/pod-usage`, `/api/stats/recommendation`) support conditional GETs: every `200` response carries an `ETag` and `Cache-Control: private, no-cache`, and a request with a matching `If-None-Match` header is answered with an empty `304 Not Modified` without rebuilding the payload. The web UI polls `/stats/nodes` and `/stats/pod-usage` at the user refresh interval, `/stats/pod-resources` at the `POD_RESOURCES_FETCH_FREQUENCY` cadence (30 minutes) and fetches the LLM recommendation on demand only. The server polls Kubernetes for node metrics at `STATS_FETCH_FREQUENCY` while `/api/stats/nodes` is being requested (for an active window of at least 60 seconds after the last request) and falls back to the slower `STATS_IDLE_FETCH_FREQUENCY` when idle.

`GET /api/stats/recommendation` returns `{ enabled, generating, recommendation }`, where `generating` is `true` while a generation is in flight. `POST /api/stats/recommendation/regenerate` (admin only) starts a generation in the background and answers immediately with `202 {"enabled":true,"status":"generating"}` (a generation already running answers `429`); clients poll the GET endpoint until `generating` is `false` and the new recommendation appears. The web UI polls every 3 seconds for up to about two minutes. The whole LLM call is bounded by `LLM_REQUEST_TIMEOUT_MS` (default 60 seconds).

The node stats history is downsampled server-side to at most 360 measurements per node, so the payload does not grow with `STATS_RETENTION`. No additional configuration parameter is required.

## LLM recommendations and external data flow

LLM recommendations are disabled by default (`LLM_RECOMMENDATIONS_ENABLED`). When enabled, the server builds a compact, aggregated summary of cluster statistics and sends it to the OpenAI-compatible provider configured by `LLM_API_URL`/`LLM_MODEL` together with the instruction prompt. The summary is capped so the payload stays bounded and predictable:

- a header with node, pod and namespace counts;
- the top `LLM_RECOMMENDATION_TOP_N` nodes by CPU and by memory (default 20), with readiness, capacity, requests, limits and usage;
- per-namespace totals (pods, restarts, summed CPU and memory where known);
- the top `LLM_RECOMMENDATION_TOP_N` pod offenders by restarts, memory and CPU, ranked (`pod=#N`) without pod names unless `LLM_RECOMMENDATION_INCLUDE_POD_NAMES` is `true`.

The final string is truncated to `LLM_RECOMMENDATION_MAX_SUMMARY_CHARS` (default 12000) with a `[summary truncated]` marker. No manifests, Secrets, logs, environment variables, labels/annotations or object bodies are sent — only aggregated numeric statistics and, if opted in, pod names. Review your provider's data-retention policy before enabling the feature in a sensitive cluster, and keep the egress needed to reach `LLM_API_URL` open (the optional NetworkPolicy does not restrict egress). When notifications are enabled, the generated recommendation text is also posted to the notifications service.

## Authentication

Two authentication methods are supported on all `/api/*` routes:

- **JWT sessions** for human users through the web UI: login via `POST /api/users/session` and pass the returned token as `Authorization: Bearer <jwt>`. This is what the web UI itself uses; nothing changed for existing users.
- **API tokens** for machine clients (scripts, agents, integrations): pass a user-scoped token as `Authorization: Bearer <api-token>`. API tokens are an addition, not a replacement: JWT sessions keep working unchanged.

API tokens are managed self-service, either in the web UI (Settings → API Tokens) or through the REST endpoints (authenticated with a JWT session):

- `POST /api/users/tokens` with body `{"name": "my-machine-client"}` (optional `"expiresAt"`: ISO 8601 datetime in the future) creates a token. The plaintext token is returned **exactly once** in the response field `token` — store it immediately, it cannot be retrieved afterwards.
- `GET /api/users/tokens` lists the tokens of the authenticated user (name, creation date, expiry, last-used; never the token itself or its hash).
- `DELETE /api/users/tokens/:id` revokes a token (owner or admin). Revocation takes effect immediately.

Security properties:

- Only the SHA-256 hash of a token is stored; plaintext tokens are never logged or persisted.
- A token grants exactly the permissions of its owning user. The live role and scopes are resolved from the database on every request, so a role or scope change applies to existing tokens and sessions immediately.
- Expired (`expiresAt` in the past) and revoked tokens are rejected immediately.
- The number of tokens per user is capped by `API_TOKENS_MAX_PER_USER` (default: 100).

### Roles and scopes

Every application API route enforces the live role and scopes of the authenticated user and fails closed when they are missing. The `admin` role bypasses scope checks; a `user` must hold the scope required by the route. The `admin` scope grants admin-only routes to a non-admin user without granting the role itself.

| Scope        | Grants                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `k8s:read`   | List resources (`/api/resources/*`), read pod logs, and run `get`/`describe` kubectl commands   |
| `k8s:write`  | `rollout restart`, `scale` and `create` kubectl commands                                       |
| `stats:read` | Read the stats endpoints (`/api/stats/nodes`, `pod-resources`, `pod-usage`, `recommendation`)    |
| `admin`      | Admin-only routes: `POST /api/resources/refresh`, forced list-cache refresh (`GET /api/resources/data/<type>?force=true`), `POST /api/stats/recommendation/regenerate`, kubectl `delete`, Secret reveal (`POST /api/kubectl/command/secret-reveal`) |

Users created with `POST /api/users` without a role or scopes start with role `user` and no scopes, and users created before the role/scope migration default to the `admin` role. An administrator can now set the role and scopes at creation time in the web UI, or change them later from Settings → Users (or with `PUT /api/users/:id` and body `{"scopes":["k8s:read","stats:read"]}`, adding `k8s:write` where mutations are needed). Only `/api/status`, the static web UI and the user-management endpoints (admin-only, with self-service session/password/token routes) are reachable without an application scope.

### Session configuration

`JWT_VALIDITY_DURATION` and `JWT_SESSION_MAX_DURATION` come from the application config (`config.json`, environment or defaults). They are registered with `addConfigField` and checked against the shared policy at startup; a `JWT_SESSION_MAX_DURATION` below the validity or a validity under one hour logs an `Auth session policy error:` line and `npm test` fails if the values drift from [`docs/auth-session-policy.md`](https://github.com/devopsplaybook-io/common-utils/blob/main/docs/auth-session-policy.md).

> **Pitfall:** on `@devopsplaybook.io/common-utils` <= 2.9.2, a subclass field override is silently discarded on `reload()` unless the field is also declared with `this.addConfigField({ field: "..." })`. This app requires `^2.11.0`.

### User administration in the web UI

The following screens make the role and scope model visible without changing the API:

- **Settings → Users** is available to users holding the `admin` role (the role, not the `admin` scope) and managed against the existing `/api/users` routes. It lists the users, creates users with an explicit role and scopes, edits role/scopes, resets passwords and deletes users. Deleting a user revokes their API tokens server-side. The signed-in administrator can never delete their own account, and changes to their own role/scopes ask for confirmation. The same tab lists the administrator's own API-token metadata for revocation; token values are never shown.
Sessions slide: the web client calls `AuthService.startSessionRenewal()` from common-web 0.13.0, which checks the token on app start, on focus/visibilitychange and every five minutes; the shared AuthService renews it once less than 20% of the lifetime remains. The whole session is capped at `JWT_SESSION_MAX_DURATION` (90 days) from the first login. This is the standard policy documented in [`common-utils`](https://github.com/devopsplaybook-io/common-utils/blob/main/docs/auth-session-policy.md): `JWT_VALIDITY_DURATION` (30 days, sliding) and `JWT_SESSION_MAX_DURATION` (90 days, absolute cap) are declared with `addConfigField` so a `config.json`/environment value survives a reload, and the server logs the effective values plus `AuthSessionPolicyLog(config, { app: "kubernetes-web-lightclient", ... })` at startup.

- **Settings → Profile** shows the signed-in user's live role and granted scopes. The values come from `POST /api/users/session/refresh`, which also returns a fresh JWT, so a role/scope change applies without re-logging in. On a fresh deployment with no users, the Profile tab asks for the first administrator account instead of showing a login form.
- **Kubernetes, Stats and Resources** pages show an in-app access-denied panel naming the scope the server requires (for example `k8s:read` or `stats:read`) and offering Retry and a link to Settings → Users. Polling stops while the request is denied and resumes on a successful Retry. A `401` still clears the session and routes to Settings → Profile with a return path.

The UI treats the two `admin` concepts distinctly: the `admin` role bypasses scope checks and grants user administration, while the `admin` scope only unlocks admin-only cluster actions such as deleting objects or regenerating the recommendation.

User management (create/update/delete, password change, API-token create/revoke) and mutating kubectl commands (`delete`, `scale`, `rollout restart`, `create job`) are recorded as structured single-line audit events containing the action, outcome, route, acting user and target object — never passwords, token values, request bodies, manifests or command output.

### CORS

`CORS_POLICY_ORIGIN` is empty by default: no `Access-Control-Allow-Origin` header is emitted, so only same-origin browser clients (the bundled web UI) can call the API. For a cross-origin client, set an explicit comma-separated allowlist, e.g. `https://k8s.example.com`. A literal `*` is accepted for compatibility but allows any origin to read API responses.

Example: query a pod with a machine client:

```bash
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"object":"pod","command":"get","namespace":"default","argument":"my-pod"}' \
  https://<instance>/api/kubectl/command
```

## Command API

The kubectl command API exposes a strictly validated, read-only-by-default subset of kubectl. Both routes accept and return JSON; results are gzip-compressed and base64-encoded in the `result` field.

### `POST /api/kubectl/command`

Payload schema:

| Field       | Type    | Required | Description                                                                 |
| ----------- | ------- | -------- | --------------------------------------------------------------------------- |
| `command`   | string  | yes      | One of the allowed commands below                                           |
| `object`    | string  | yes      | A known resource type id (built-ins and scanned CRDs, e.g. `pod`)           |
| `namespace` | string  | no       | Target namespace; omit for cluster-scoped objects                           |
| `argument`  | string  | depends  | Command-specific, see the table below                                       |
| `selector`  | string  | no       | Label selector for `get` on `pod` (requires `namespace`); equality (`key=value`, `key==value`) and set (`key in (a,b)`) terms only |
| `noJson`    | boolean | no       | When `true`, `get` returns kubectl's default text output instead of `-o json` |

Allowed commands and their argument shape:

| Command            | Argument shape                                  | Example                                     | Required scope |
| ------------------ | ----------------------------------------------- | ------------------------------------------- | -------------- |
| `get`              | `""` (list), `"-A"` (all namespaces), or a name | `"my-pod"`                                  | `k8s:read`     |
| `describe`         | an object name                                  | `"my-pod"`                                  | `k8s:read`     |
| `delete`           | an object name                                  | `"my-pod"` (subject to the delete policy)   | `admin`        |
| `rollout restart`  | an object name                                  | `"my-deployment"`                           | `k8s:write`    |
| `scale`            | `<name> --replicas=<n>`                         | `"my-deployment --replicas=3"`              | `k8s:write`    |
| `create`           | `--from=cronjob/<cronjob> <jobname>` on `job`   | `"--from=cronjob/my-cron my-job"`           | `k8s:write`    |

Response envelope (success): `201` with `{"result": "<gzip+base64 output>"}`.

A `get` with a `selector` is only accepted for `object: "pod"` with a `namespace` and no `argument`. Supported terms are equality (`key=value`, `key==value`) and set membership (`key in (value1,value2)`); `!=`, `notin`, existence and bare keys are rejected. The server validates and re-serializes the selector (at most 16 terms, 10 values per set term, 512 characters), so the raw client string never reaches kubectl.

### `POST /api/kubectl/logs`

Payload schema: `namespace` (required), `pod` (required), `container` (optional), `argument` (optional string of `--previous` and/or `--since=10m|1h|24h`), `sinceTime` (optional RFC 3339 timestamp), `timestamps` (optional boolean, default `true`). Requires the `k8s:read` scope. Log output is bounded: an initial load requests the last 5,000 lines (`--tail=5000`); when `sinceTime` is present the server reads only the lines after that cursor with `--since-time=<value> --tail=1000` and forces `--timestamps` so the client can keep following incrementally. `sinceTime` and a `--since=` token in `argument` are mutually exclusive (`400`).

When a container of the pod cannot start yet (for example `ImagePullBackOff`, `ErrImagePull`, `CreateContainerConfigError` or `CrashLoopBackOff`), the route answers `409` with `{"error":"Container is waiting: <reason>","reason":"<reason>","container":"<container>","requestId":"..."}` instead of a generic failure. The log dialog explains the reason, shows the pod conditions and warning events, and offers a retry and the previous logs.

### `POST /api/kubectl/command/secret-reveal`

Payload schema: `namespace` (required) and `name` (required, the Secret name). The caller must be authenticated and hold the `admin` role or the `admin` scope (otherwise `403`), and the Kubernetes RBAC rule for secrets must be granted. The response is `200` with `{"result": "<gzip+base64 Secret JSON>"}` containing the Secret's `data` (base64 values); every call is recorded as a `kubectl.secret-reveal` audit event with the actor, namespace and name. This is the only route that returns Secret contents; a regular `get` of a Secret is redacted like the listings.

### Resource selections

`GET /api/resources/selections` returns the user's selected resource types and list preferences. `PUT /api/resources/selections` updates them: `selectedIds` and `listPreferences` are independent, and a field omitted from the body keeps its stored value. `POST /api/resources/selections` is an alias of `PUT`. A body without either field (including no body at all) returns `400`. All three routes require the `k8s:read` scope.

`GET /api/resources/data/<type>?force=true` invalidates the cache for that type before listing. Forcing a cache bypass is admin-only: a caller without the `admin` role or `admin` scope receives `403` and the cache is left untouched. Requests without `force` keep serving from the cache to any `k8s:read` caller: each `200` response is `{ data, cachedAt, ageMs, status }`, where `status` is `fresh` (inside `CACHE_TTL`), `stale` (served while a background refresh runs) or `expired` (older than `CACHE_MAX_AGE`: no `data` is returned and a refresh is triggered).

### Error responses

- `401` `{"error":"Unauthorized"}` — missing, expired or invalid credentials.
- `400` `{"error":"...","field":"..."}` — the request was rejected by validation. `field` names the rejected payload field (`command`, `object`, `namespace`, `argument`, `selector`, `pod`, `container` or `payload`) and `error` says why, e.g. `{"error":"unknown resource type \"secretx\"","field":"object"}` or `{"error":"invalid scale argument \"my-deployment\", expected <name> --replicas=<n>","field":"argument"}`.
- `403` `{"error":"Access Denied","code":"FORBIDDEN"}` — the authenticated user lacks the scope required by the route.
- `403` `{"error":"Deletion of <type> objects is not allowed"}` — the delete policy (`ALLOWED_DELETABLE_OBJECTS`) refused a `delete`.
- `404` `{"error":"This object no longer exists — ..."}` — the object vanished between listing and the request.
- `409` `{"error":"Container is waiting: <reason>","reason":"...","requestId":"..."}` — the pod log is not available because a container is waiting (image pull, configuration, crash loop, ...).
- `429` `{"error":"Server is busy, please retry","requestId":"..."}` — the Kubernetes request queue is full (`REQUEST_QUEUE_MAX_LENGTH`); retry later. A CRD refresh already running returns `429` `{"error":"A CRD scan is already in progress"}`.
- `502` `{"error":"kubectl command failed","requestId":"..."}` / `{"error":"kubectl logs failed","requestId":"..."}` — kubectl failed; the details are logged server-side under the same request id.
- `503` `{"error":"Failed to fetch resource data","requestId":"..."}` — the resource listing could not be fetched; the details are logged server-side.

5xx responses never include internal error text. Use the `requestId` to correlate with the server logs.

Worked example (success and a rejected request):

```bash
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"object":"secretx","command":"get"}' \
  https://<instance>/api/kubectl/command
# 400 {"error":"unknown resource type \"secretx\"","field":"object"}

curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"object":"pod","command":"get","namespace":"default","argument":"my-pod"}' \
  https://<instance>/api/kubectl/command
# 201 {"result":"<gzip+base64 pod manifest>"}
```

## Upgrading from a release shipping the default JWT key

- The image no longer ships a default `JWT_KEY`. When none is configured, the signing key becomes the random value stored in `metadata.auth_token` (already present in existing SQLite deployments, which therefore keep working without configuration). JWTs previously signed with the shipped `dev` literal become invalid: users must log in again. API tokens are unaffected (they are hashed, not JWTs).
- A configured `JWT_KEY` that is empty, a known weak value (for example `dev`) or shorter than 32 characters now fails startup with a clear log message. Generate a random key with `openssl rand -hex 32` and store it in a Secret, or remove the setting to use the database-managed key.
- Non-admin users are denied until an admin grants scopes with `PUT /api/users/:id` and body `{"scopes":[...]}`. Users created before the role/scope migration default to the `admin` role and keep full access.
- Cross-origin browser clients must set `CORS_POLICY_ORIGIN` explicitly; the bundled same-origin UI needs no configuration.
- If a Postgres deployment is used, the `metadata.value` column is `TEXT`; existing databases are corrected automatically at startup by the `init-0007.sql` migration. No manual database change is required (the previously documented manual `ALTER TABLE` is harmless for databases where it was already applied). You can still keep an explicit strong `JWT_KEY` instead of the database-managed key.
