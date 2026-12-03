# Release checklist

Cut every release from `main` through a pull request; never push directly to the default branch.

1. **Bump the versions** (minor by default, patch for a fix-only release):

   ```bash
   npm version minor --no-git-tag-version
   ( cd kubernetes-web-lightclient-server && npm version minor --no-git-tag-version )
   ```

   Commit both `package.json` files together with their `package-lock.json`.

2. **Update the example overlay tag** in
   `docs/deployments/kubernetes/kubernetes-web-lightclient/kustomization.yaml`
   (`images[].newTag`) to the new root version.

3. **Update the release section of `README.md`** so it matches the packages:
   the current release line and the promoted tags must reference the new
   `X.Y.Z` (and the server version). The `manifest-verify` CI job fails when
   the README release line does not match `package.json` and
   `kubernetes-web-lightclient-server/package.json`, so this cannot drift.

4. **Run the gates locally**: server `npm ci && npm run build && npm run lint && npm test`,
   web `npm ci && npm run build && npm run lint && npx vitest run`, and
   `kubectl kustomize` on both overlays.

5. **Open the pull request**, wait for every GitHub Actions check to pass, then
   squash-merge it. Merging promotes the tested image digest to the release
   tags.

6. **Roll out**: after the merge, apply the updated manifests (or bump the tag
   in your GitOps repository) and restart the deployment so it pulls the new
   image, e.g. `kubectl rollout restart deployment/kubernetes-web-lightclient -n kubernetes-web-lightclient`.
