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

The service account is bound to the ClusterRole `kubernetes-web-lightclient-role` in [rbac.yaml](kubernetes-web-lightclient/base/rbac.yaml). The read rules enumerate the built-in API groups the app lists instead of the previous `apiGroups: ["*"], resources: ["*"]` wildcard, so the service account is no longer granted every resource in the cluster.

- **Custom resources**: to list a CRD, add a rule for its API group and plural resource name (see the comment in `rbac.yaml`). Without it, the type is still scanned but the list request is forbidden.
- **Secrets**: Secret read (`get`/`list`/`watch`) lives in its own, commented rule. It powers the redacted Secret list and the admin-gated Secret reveal. Remove that rule to deny all Secret access; the app then returns `403` for Secret lists and reveals.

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
