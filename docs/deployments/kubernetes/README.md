# Deploying with Kubernetes.

In the [kubernetes-web-lightclient] directory, you will find an example of deployment using Yaml files (with Kustomize)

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

## RBAC (least privilege)

The service account is bound to the ClusterRole `kubernetes-web-lightclient-role` in [rbac.yaml](kubernetes-web-lightclient/base/rbac.yaml). The role follows least privilege and enumerates resources per API group instead of using `apiGroups: ["*"], resources: ["*"]`:

- **Read**: `get` and `list` only. The app never runs `kubectl watch`, so no rule grants `watch`.
- **Custom resources**: to list a CRD, add a rule for its API group and plural resource name (see the comment in `rbac.yaml`). Without it, the type is still scanned but the list request is forbidden.
- **Delete**: `delete` is granted on `pods` only by default, matching the shipped `ALLOWED_DELETABLE_OBJECTS=pod` value and the server default. To delete another object type, add it to `ALLOWED_DELETABLE_OBJECTS` (app object type ids such as `deployment`, `pvc`, `pv`) **and** uncomment the matching opt-in rule in `rbac.yaml`; the application `admin` scope is still required.
- **Workload mutations**: `patch`/`update` on deployments, deployments/scale, daemonsets and statefulsets, plus `create` on jobs, back the `rollout restart`, `scale` and `create job` commands. The app gates all of them behind the `k8s:write` scope; remove a rule to disable that operation at the cluster level.
- **Secrets**: Secret read (`get`/`list`) lives in its own rule. It powers the redacted Secret list and the admin-gated Secret reveal. Remove that rule to deny all Secret access; the app then returns `403` for Secret lists and reveals.

## Configuration and secrets

The example ConfigMap holds non-sensitive settings only. Any credential (`JWT_KEY`, `DATABASE_POSTGRES_PASSWORD`, `OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER`, `LLM_API_KEY`, `NOTIFICATIONS_TOKEN`) must be provided from a Secret, not committed in the ConfigMap. The base [deployment.yaml](kubernetes-web-lightclient/base/deployment.yaml) loads an optional Secret named `kubernetes-web-lightclient-secrets` through `envFrom.secretRef` with `optional: true`, so the default deployment deploys and starts without it. Create the Secret with the setting name as the key when you need to inject a credential; environment variables take precedence over `config.json`:

```bash
kubectl create secret generic kubernetes-web-lightclient-secrets \
  -n kubernetes-web-lightclient \
  --from-literal=OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER="Bearer <token>"
```

## Client IP (`TRUST_PROXY`)

Rate limiting and audit events key on `req.ip`. Behind an ingress the socket peer is the proxy, so all clients would otherwise share one bucket. Set `TRUST_PROXY` to the trusted proxy peer(s):

- `false` (default): `req.ip` is the socket peer. Use this only when the pod receives traffic directly, or to accept that all clients share the proxy IP.
- an IP/CIDR list, e.g. `"10.0.0.0/8"` or `"10.0.0.0/8,192.168.0.0/16"`: only those immediate peers may set `X-Forwarded-For`. This is the recommended setting behind a single ingress whose pod network is known.
- `true`: trust every hop. Only safe when the pod is not directly reachable; a direct client could spoof `X-Forwarded-For`.

Numeric hop counts are rejected (fail closed) because this Fastify build refuses hop-count-only trust: it cannot validate the immediate peer against `X-Forwarded-For` spoofing. `TRUST_PROXY` is read at startup, so changing it requires a pod restart.

## Optional NetworkPolicy

[optional/networkpolicy.yaml](kubernetes-web-lightclient/optional/networkpolicy.yaml) restricts ingress to the pod (TCP 8080 from the ingress controller). It is **not** part of the Kustomization because ingress-controller labels differ per cluster. Adapt the selectors and apply it explicitly:

```bash
kubectl apply -f docs/deployments/kubernetes/kubernetes-web-lightclient/optional/networkpolicy.yaml
```

The policy does not restrict egress, so the app keeps reaching the Kubernetes API server and, when enabled, the external LLM provider.

## Resource sizing and hardening

The base [deployment.yaml](kubernetes-web-lightclient/base/deployment.yaml) applies a few hardening choices that are worth understanding before you tune them:

- **Volume ownership (`fsGroup`)**. The pod sets `fsGroup: 1000` with `fsGroupChangePolicy: OnRootMismatch`, so the kubelet grants group `1000` write access to the `/data` PVC at mount time and only recurses when the root ownership differs. This replaces the previous root `chown -R 1000:1000 /data` init container, which ran on every pod start and scaled with the volume size. If your storage class cannot apply `fsGroup` (for example NFS with `root_squash`), run a one-off `chown` job instead of restoring the root init container.
- **Read-only root filesystem**. The main container runs with `readOnlyRootFilesystem: true`. The entrypoint rewrites the PWA manifest and `config.json` at start, so a `web-assets` init container copies the image's static files into a `64Mi` `emptyDir` mounted at `/opt/app/kubernetes-web-lightclient/web`; `HOME=/tmp` points kubectl's discovery cache at another `64Mi` `emptyDir`. If a future change needs another writable path, add an `emptyDir` for it rather than disabling the read-only root.
- **Memory**. Each kubectl execution buffers up to 64 MiB of stdout (`maxBuffer` in `KubeCtlExecutor`), and the list refresh builds gzip+base64 copies on top of that; with two concurrent executions the process can briefly hold several hundred MiB. The base sets requests `128Mi` and limits `1Gi` (previously `20Mi`/`500Mi`, tight on large clusters). Size up the limit for very large clusters.
- **NetworkPolicy**. [optional/networkpolicy.yaml](kubernetes-web-lightclient/optional/networkpolicy.yaml) restricts ingress to TCP 8080 from the ingress controller. It stays opt-in because ingress-controller labels differ per cluster — adapt the selectors and apply it explicitly.
