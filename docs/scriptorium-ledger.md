# Scriptorium ledger

This is not a v1.0 release and it is not deployed.

Product checkpoint before this closure: `646afcd16c2c7a710c3d6f126056b109e25d80a5`.
Reviewed integration checkpoint: `3bf577d13807e4ae4419efe19ad531a035f271dd`.
Closure candidate: `51afe0f19dd5c529dfebff753f2c9bb3e53b9f41`.
GitHub Actions [run 48727374780](https://github.com/jacetravis/ttos-scriptorium/actions/runs/48727374780) on that SHA completed successfully. This ledger note is a later docs commit; it does not replace that candidate.

## What changed

- `better-auth` is pinned to 1.7.30 (exact), the current fix for GHSA-965c-763c-88jm and the other advisories that `npm audit` reported on 1.6.x. `npm audit fix --force` was not used.
- Client sign-in uses `signIn.social`. The server popup uses `signInSocial`. Generic OAuth keeps `pkce: false` so the broker is not sent a code challenge. Grok providers still callback at `/api/auth/oauth2/callback/<id>` through an alias endpoint. Auth was not disabled and the security gate was not weakened.
- An exact requested boundary count materializes the chosen direct set. Additional credible quads stay in the report; they are not extra required slots and they do not by themselves fail the count when the assigned count matches. Hybrid edge combinations on a frame-and-interior fixture were blocking a strict partition.
- The batch detection fingerprint no longer includes the calibration revision id. Committing the same detection settings, including when complementary masks are added, is not treated as a new detection. Geometry still has to be remeasured before freeze.
- The browser smoke waits until React is hydrated, then opens Advanced calibration before setting the known ratio. Assertions were not removed.

## Verified on this workspace

- `@tanstack/react-start` 1.168.60. No framework security upgrade was required.
- `npx tsc --noEmit` passed.
- `npm test`: 197, 59, and 73 passed. Zero failures.
- `node --experimental-strip-types --test` on `test/rc1-stream.test.ts`, `test/rc1-export.test.ts`, `test/rc2-core.test.ts`, `test/rc2-integration.test.ts`: 25 passed.
- `python3 -m unittest discover -s test -p 'rc3_*_test.py'`: 21 passed.
- `npm run build` succeeded. Database migration skipped because `DATABASE_URL` is not set.
- `node scripts/rc3-security.mjs`: pass. Runtime advisory counts were all zero, including critical and high.
- `npm run check:auth` against the running dev server: dev and build agree, sign-in off. That is the local `.grok/app-env.json` configuration. A live broker sign-in with auth enabled was not performed.
- Playwright Chromium, real UI, synthetic fixtures, Vision left off:
  - Desktop single-source strict: pass, including downloaded ZIP. Independent verifier: strict, staging `opfs`, 1 original, 1 master, reported resamples 1, max corner error 2.121 px.
  - Mobile emulation, single-source strict: pass. Same verifier result shape. This is not a physical phone.
  - Desktop two-source complementary partition: pass with `--require-opfs`. Verifier: 2 sources, 2 verified partitions, 6 outputs, 2 originals, reported resamples 2, max corner error 2.121 px, staging `opfs`.
  - Mobile emulation, two-source partition: pass with `--require-opfs`. Same verifier result. Not a physical phone.
- Each passing smoke also restored the session after reload and cleared the workspace without deleting the already downloaded ZIP. Reset does not delete device files.

## Still not verified

- Physical Android. Mobile emulation is not a substitute.
- No 50, 78, or 100 photograph application run. The earlier codec bench remains a component measurement only: 1 image 1656 ms / codec 1376 ms; 10 images 14448 ms / codec 12581 ms; 25 images 34835 ms / codec 30575 ms. Exact round trips. Not UI batches.
- Best-effort release, multi-profile editing, storage-failure injection, and reset races were not separate browser scenarios. Strict single-source and strict partition were.
- `scripts/rc3-release-decision.py` still requires those manual gates plus a confirmed Actions run on this SHA. They are not marked passed.
- Not deployed. `https://ttos-scriptorium.grok.me/` was not updated.
- Vision stayed off. No photograph was sent to a model.
