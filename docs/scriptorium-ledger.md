# Scriptorium remaining work

Current checkpoint: see `git log -1` after this commit lands.

## Integrated in this session

RC01, RC02, and RC03 were applied onto `9c5fabd`. RC02's installer anchor for the geometry fingerprint was not unique because `normalizeRevision` uses the same two lines. That one replacement was made against the fingerprint object only. The other RC02 anchors matched. RC03's release files, CI gates, unique output roles, and vision opt-in default were applied after that.

Corrections after the installers:

- A profile with no `sourceReferenceId` uses the batch reference photograph, or the first photograph on that profile. Secondary slots are materialized again.
- An invalid quadrilateral names the actual geometry problem, including "self-intersecting". A missing quadrilateral still says "missing required".
- Slot matching used by analysis considers at most eight boundaries, which is the product limit. It does not throw the batch away when detection returns more quads.
- Share-card unit tests pass an empty directory so this project's site title and `public/og` card do not leak into assertions about other titles.
- Workspace skill and auth-env tests no longer require the gitignored `.grok` directory. When that directory is present they still check it. A clean checkout checks the committed `AGENTS.md` and the default auth-on behavior.

## Verified here

- `npx tsc --noEmit` passed.
- `node --experimental-strip-types --test` on the original suite plus `rc1-stream`, `rc1-export`, `rc2-core`, and `rc2-integration`: 98/98.
- `npm test`: 197, 59, and 73 passed, zero failures, in this workspace.
- `npm run check:auth` in this workspace: dev and build agree, sign-in off, because a dev server was reachable and `.grok/app-env.json` turns sign-in off.
- `python3 -m unittest discover -s test -p 'rc3_*_test.py'`: 21/21.
- `npm run build` succeeded. Database migration skipped because `DATABASE_URL` is not set.
- Codec bench only, Node 22, synthetic 4000×3000 raw RGBA, not photographs and not the UI. One image: 1656 ms total, 1376 ms codec, exact round trip, sampled RSS 294,789,120 bytes. Ten images: 14,448 ms total, 12,581 ms codec, sampled RSS 311,062,528 bytes, max RSS 350,620 KiB. Twenty-five images: 34,835 ms total, 30,575 ms codec, sampled RSS 324,739,072 bytes, max RSS 364,036 KiB. All round trips exact.

## Not verified, and not a v1.0 release

- GitHub Actions on `377b005` failed in `npm test` because those checks read gitignored `.grok` files. That was corrected in `748a804`. [Run 48720493958](https://github.com/jacetravis/ttos-scriptorium/actions/runs/48720493958) then passed `npm test` and failed `npm run check:auth` with exit 2: no dev server is listening, so the probe is indeterminate, not a sign-in mismatch. The comparison is covered by `scripts/check-auth-invariant.test.mjs` inside `npm test`. The live probe stays a local check.
- `node scripts/rc3-security.mjs` fails locally. Runtime audit: 1 critical, 2 low, 0 high. The critical advisory is `better-auth`, pinned to `~1.6.30`. The reported fix is 1.7.30, outside that range. It was not force-upgraded. This blocks public release.
- No browser smoke, no production preview click-through, no physical phone, no downloaded archive from the app, no independent verifier run on an app-produced ZIP.
- No 50, 78, or 100 photograph application run. The codec numbers above are not that.
- Not deployed. `https://ttos-scriptorium.grok.me/` was not updated by this session.
- Grok was not called. Vision stays off until the user opts in.

## Next

1. Confirm GitHub Actions on the commit that stops requiring a live auth probe.
2. Decide whether `better-auth` 1.7.30 is acceptable. Do not publish while the critical advisory remains.
3. Run `scripts/rc3-browser-smoke.mjs` against the local preview, then a real export through the independent verifier.
