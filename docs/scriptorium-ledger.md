# Scriptorium remaining work

Current checkpoint: see `git log -1`.

Verified in `test/scriptorium.test.ts` (73 tests) plus `tsc --noEmit`:

- Fixture paths resolve from the test file, not `/workspace`. The tracked fixtures are `fixtures/scriptorium/`. CI installs with `npm ci`, typechecks, runs this suite, then `npm run build`.
- A partial remeasure keeps a valid observation when that photograph was not decoded. A changed sensitivity does not reuse it. The replacement is unresolved and says it was not decoded.
- The app remeasures one photograph at a time and releases its pixels in `finally`, unless it is the photograph on screen. A newer remeasure or a reset cancels the older result.
- Profile identity, revision ancestry, partition checks, archive path claiming, and the 32 MB decoded-raster budget remain as previously verified.
- Cache eviction measurement, unchanged: 25 buffers of 256×256, 6,553,600 bytes down to 524,288 bytes in about 0.2 ms. Not a camera-resolution batch.

Dependency audit on this workspace, not fixed in this checkpoint:

- 2 critical, 1 high, 8 moderate, 2 low.
- `better-auth` is pinned to `~1.6.30`. The advisory fix is 1.7.30, outside that range. It was not force-upgraded.
- `npm audit fix` without `--force` updated 14 packages inside the declared ranges. The remaining advisory is `better-auth` `~1.6.30`; the fix is 1.7.30 and was not forced. `@types/pg` is a direct devDependency again because that fix dropped the transitive types and `tsc` needs them.
- No credentials were printed.

Not verified, and not claimed:

- GitHub Actions run [48709844524](https://github.com/jacetravis/ttos-scriptorium/actions/runs/48709844524) passed: `npm ci`, `tsc --noEmit`, 73 tests, and `npm run build`. The only annotation is that `actions/checkout` and `actions/setup-node` still target Node 20.
- No worker. No timed 1/10/25/50/100 full-resolution run.
- The ZIP still holds encoded PNG bytes until the download is built.
- No profile import/export and no automatic profile proposal.
- Grok was not called.

Next, in order:

1. Confirm the GitHub Actions run for this commit.
2. Decide whether `better-auth` 1.7.30 is an acceptable upgrade. Do not force it without that check.
3. Time detection on 10 synthetic photographs at a stated size.
