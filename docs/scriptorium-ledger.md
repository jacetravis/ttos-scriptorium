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

## Workflow, after the closure candidate

The phone flow no longer starts from six scrolling stage tabs. The steps are Photos, Fit, Check, Save, and Reset. When corners exist and no card proportion is set, the first control is **Choose the card shape**: 70×120 mm, 2.75×4.75 in, this photo, or a custom ratio. That choice remeasures the batch. Check speaks in plain holds instead of gate ids. Save records the plan and downloads from the same step. A failed Grok vision probe is not written into the main note.

The physical-phone session that showed Photos / Fit / Check / Save / Reset was this unpublished workspace, not GitHub `ef06104`. That commit does not contain those labels.

Identical 0.00 edge scores and an identical 0.179 aggregate were not four measured edges. A photograph with no quadrilateral stored support and residual as 0, and the only real number left in the average was a color sample shared by the calibration. Missing edges now stay unmeasured. The aggregate is null. The geometry note says no quadrilateral was measured, not that the outline crosses itself.

Another photograph's profile corners are no longer drawn on a photo that has no observation of its own.

Detection for the production path searches a raster no longer than 1200 pixels on the long side, then snaps and remeasures on the original. The search distance scales with that reduction. If the first fit is weak, up to four unlocked sensitivity, tolerance, or radius trials run. Locked settings are not varied. A later pass may offer the fractional position of a supported photograph as a search proposal. It is kept only when the target photograph's own edges measure at least 0.34 mean support. Absolute corners are not copied.

Checked here: the clear, rounded, and low-contrast fixtures still pass; a synthetic white-bordered card on textured cloth at 720×960 and at 1400×1860 is found without a known aspect ratio; worker and same-thread results on the smaller card stay within 1.5 px; `node --experimental-strip-types --test` on the Scriptorium, RC1, and RC2 files passed 101 tests. The original phone JPEGs were not in this workspace, so those files were not remeasured. This is not deployed.

## Studio reconstruction, UX01

The presentation layer is now a five-stage studio: Collect, Calibrate, Analyze, Review, Export. Each stage has one primary action in the footer. The photograph sits in a recessed well, with status, evidence, and Pan/Fit outside the pixels. A missing outline says it was not measured. Evidence dots and edge numbers stay off unless Evidence is on. A filmstrip changes photographs without using the canvas. Full-screen inspection hides the stage rail and keeps close, previous, and next. Arrow keys move the focused corner. Advanced detection, locks, samples, offsets, layers, and best-effort release remain behind disclosure. Best effort is never selected for the user. A shared hold is labeled as a reported gate, not a proven physical cause. Diagnostics export a redacted JSON report and show the build SHA or `unknown`.

The extraction engine was not reinstalled. Detection still searches a raster no longer than 1200 pixels and remeasures the original.

Checked on this workspace, not on a physical phone and not on the nine original photographs:

- `npx tsc --noEmit` passed.
- `npm test` passed, including the eight studio-flow tests.
- Python RC03 tests: 21 passed.
- Runtime audit: no actionable advisories.
- `npm run build` succeeded.
- Browser smoke on the local preview passed for desktop single-source, mobile-emulated single-source, and desktop two-source partition. Each downloaded a ZIP that the independent verifier accepted. The fixtures were synthetic.
- Rendered layout was inspected at 320×568, 360×640, 390×844, 412×915, 768×1024, 1440×900, and 844×390. No horizontal overflow on the empty collection. After import at 390×844 the photograph well was 349 CSS pixels tall.

Not verified: physical Android, the original camera batch, or the deployed site. This is not a v1.0 claim. `https://ttos-scriptorium.grok.me/` changes only when the platform deploys the commit.

## Measurement consistency, UX02

Reviewed checkpoint: `db554e4ef4507c7e31407088a0762aab7e7c32ce`.

The phone session that reported 7 of 9 ready, with quadrilaterals near the physical edges, was also labeling every photograph “Positioning guide · not measured.” That was a presentation mismatch, not a second measurement. Collection readiness already used the latest candidate. The viewport required a selected boundary id that a restored session did not keep, and it required an evidence row from the same pass. A measured candidate with edge support was therefore drawn and then described as a guide. Missing support is still a guide. A failed edge or weak unconfident measurement is “Measured · needs attention,” not a verified boundary. A hand adjustment of a measured outline is drawn in parchment with a dash-dot stroke. Evidence numbers stay behind the Evidence control, and a missing per-edge value is “not measured,” never 0.00.

Review on a phone now gives the photograph the remaining height when findings are collapsed. Findings open by themselves while any photograph is unresolved or the analysis is stale, and they can be closed without leaving Review. Full-screen inspection keeps Pan and Fit inside the safe area. The filmstrip marks ready, attention, unanalyzed, excluded, and stale separately from the brass selection. All, Ready, and Needs attention filter previous and next, and the selected photograph scrolls into view.

An unresolved group now quotes the failing condition. If the hold is only unset proportions, the offered recovery estimates those proportions from the current quadrilateral and remeasures. Otherwise it runs collection analysis again, including the existing unlocked recovery trials. Neither action lowers a threshold or moves a locked corner. Inspecting one photograph remains available and is not required for the others.

The nine original photographs were not in this workspace. No archive was produced from them, and their extracted images were not inspected. A synthetic single-source strict archive was produced through the studio UI and accepted by the independent verifier. That does not remeasure the phone collection.

Checked on this workspace:

- `npx tsc --noEmit` passed.
- Scriptorium and studio-flow tests passed, including the new observation regression: a measured candidate resolved from the profile boundary is not a guide; null edge support stays a guide; a failed edge with support 0 is uncertain; a pass mismatch still finds the evidence; ready, attention, excluded, and stale stay distinct.
- Python RC03 tests: 21 passed.
- Runtime audit: no actionable advisories.
- `npm run build` succeeded.
- Desktop browser smoke, synthetic fixture, passed, including the new viewport wording check, strict freeze, downloaded ZIP, independent verification, reload, and workspace reset. Not a physical phone.

Not verified: physical Android after this correction, the original nine-photograph archive, or the deployed site. This is not a v1.0 claim. `https://ttos-scriptorium.grok.me/` was not updated.

## Rejected search marks, after the phone screenshot

The solid outline with the corner handles is the selected measurement. The dotted lines on the cloth were other rectangles the search considered and rejected, plus raw ridge samples. They were painted only while Evidence was on, with no label, so they read as a second boundary. They are still stored. They are no longer drawn. Edge numbers, when shown, are labeled as belonging to the solid outline.

Not a new extraction. Not a physical retest. Not deployed until the platform ships this commit.

## Export action was under the system bar

Ready is not an archive. Export is two steps: approve the plan, then create the export. Both actions lived only in the footer. On the phone the footer text was visible and the button sat under the Android navigation. Approve extraction and Create export are now the first control in that stage, and the footer puts the action above the status line with clearance for the system bar.

Not a physical retest. Not deployed until the platform ships this commit.

## Dual-mode intelligence, UX03

Reviewed checkpoint: `f766ad07cbe6fee101e220eaca0b2a33ec5dac3e`.

An empty workspace now asks for Fully Automated or Advanced before any stage rail. Fully Automated imports photographs and runs one orchestrator over the existing engine: discovery, representative selection, unlocked auto-calibration, estimated proportions, at most five analysis passes, then a strict freeze. It does not click through Advanced, does not download by itself, and does not lower a threshold. Advanced is the same five-stage studio. A saved workspace with no mode field opens in Advanced. Reset returns to the choice. A collection that is already open keeps its mode.

Estimated proportions are no longer treated as a geometric failure. `uncertain` means a best-effort release or a waived review. The frozen source records `aspectProvenance` separately. A strict plan with an estimate, no waived gates, and verified outputs is `fullyValidated: true`. The quality report still says the proportion was estimated.

Checked on this workspace, synthetic images only:

- `npx tsc --noEmit` passed.
- `npm test` passed, including the new automatic-preparation tests and the estimated-aspect regression. Known-aspect strict output is still `uncertain: false`. Best-effort clipped output is still `uncertain: true`.
- Python RC03 tests: 21 passed.
- Runtime audit: no actionable advisories. `@tanstack/react-start` 1.168.60.
- `npm run build` succeeded. Database migration skipped because `DATABASE_URL` is not set.
- Playwright, local preview, synthetic card, Vision left off:
  - Fully Automated desktop: no stage rail, ready without Approve extraction, one Create export inside the viewport, ZIP only after that click. Independent verifier: strict, 1 master, 0 originals, reported resamples 1, max corner error 2.121 px, staging `opfs`. Manifest `fullyValidated` true. Quality report `aspectProvenance` estimated and `geometricallyUncertain` false.
  - Fully Automated mobile emulation, 390×844: same shape, Create export inside the viewport. Not a physical phone.
  - Advanced desktop single-source strict: pass, including ZIP, verifier, reload, and reset back to the mode choice.

Not verified: physical Android, the original phone photographs, a weak edge that only a later cohort pass can recover, or the deployed site. This is not a v1.0 claim. `https://ttos-scriptorium.grok.me/` was not updated.

## Finishing studio, UX04

Reviewed checkpoint: `0cc665278bd8c012622249dbd38fa5e390f16376`.

Fully Automated now has an output policy beside the existing preparation path. The default is still Original Fidelity, individual dimensions, lossless PNG, and the browser’s normal download. Optimized strength changes only the final sampling scale. Knots are 0 → 100%, 25 → 83%, 50 → 67%, 75 → 50%, 100 → 33% of linear resolution. Pixel count follows the square. Those labels are not a quality percentage.

The measured object extent is the native master. A partial object is not enlarged to the uncropped photograph, and nothing is silently capped at 1024, 2048, or 4096. A planned side above 8192 is refused with an alternative. The existing engine still rejects a canvas above 8000 at mapping time rather than clamping it. Uniform dimensions reduce similar proportions to the smallest. Different proportions share a canvas with transparent padding, or stay uniform inside a proportion group. They are not stretched.

That scale is baked into the one inverse mapping. A substantial downsample (linear scale below about 1/1.75) uses an area kernel in that same pass. Identity and Original Fidelity individual output keep the previous bilinear sampler. Padding pixels are not sampled from the photograph. JPEG and WebP stay unavailable. Asking for them encodes nothing.

Changing the pixel policy rebuilds the frozen plan from the measurements already kept. It does not rerun boundary discovery. A new filename or the include-originals checkbox does not. The preference is stored under `output-policy`, which workspace reset does not delete. Reset still drops the private staged archive. It does not delete a file the user already saved.

Where the browser exposes a secure-context save picker, the user can choose a file before export. Cancellation does not start extraction. A failed write keeps the verified blob and is not reported as success. Saving again writes that blob and does not resample. If the picker is unavailable, Create export uses the normal download and says the app cannot see the browser’s folder.

Preparation progress is typed: discover, measure, collective, recover, validate. The bar reaches 100% only when the collection is actually ready. An unresolved stop is not ready. Export progress is separate. The processing picture is an SVG instrument, not the user’s photograph. `prefers-reduced-motion` and a hidden document freeze it. The motion-reference HTML named in the request was not in this workspace, so the scenes follow the written direction rather than that file.

Checked on this workspace, synthetic images only:

- `npx tsc --noEmit` passed.
- `npm test` passed: 197 script tests, 59 app tests, 110 Scriptorium / studio / automatic / output-policy tests. Zero failures.
- RC01–RC02 tests: 25 passed. Python RC03 tests: 21 passed.
- Runtime audit: no actionable advisories. `@tanstack/react-start` 1.168.60.
- `npm run build` succeeded. Database migration skipped because `DATABASE_URL` is not set.
- Playwright, local preview, synthetic card, Vision left off:
  - Fully Automated desktop: one Create export, ZIP only after that click. Independent verifier: strict, `fullyValidated` true, 1 master, 0 originals, reported resamples 1, max corner error 2.121 px, staging `opfs`. Quality report records Original Fidelity and `aspectProvenance` estimated.
  - Fully Automated mobile emulation, 390×844: same shape, Create export inside the viewport. Not a physical phone.
  - Advanced desktop single-source strict: pass, including ZIP, verifier, reload, and reset. Known aspect, `fullyValidated` true, 1 original, reported resamples 1, max corner error 2.121 px.

Not verified: physical Android, the original phone photographs, an 8K raster (the 8K cases are planner math, not an allocated 8K image), a browser save-picker round trip on a device, or the deployed site. This is not a v1.0 claim. `https://ttos-scriptorium.grok.me/` was not updated.

## Threshold Edition, UX05

Reviewed checkpoint: `310a77b0dfc959c57d7d033a86216e0129797d04`.

Threshold Edition is an optional output preset beside Original Fidelity and Optimized. It does not run a second detector, and it does not change boundary search, calibration, locks, anchors, or acceptance thresholds. The default remains Original Fidelity, individual dimensions, lossless PNG, and the Scriptorium archive, so the existing verifier still receives a PNG studio zip.

Profiles are declarative and versioned for The Threshold of Solace: Legacy 640 (60–130 KB, current-importer generation), Compact 1600 (120–250 KB), Threshold Standard 2560 (250–500 KB, recommended), Collector 3840 (500 KB–1 MB), and Archival at the measured object size as lossless PNG. Standard, Compact, Collector, and Archival are future-asset profiles. The interface says current TToS versions may reduce imported image resolution, and that this export should be kept for later versions. It does not claim the current importer preserves those larger images. Ordinary faces 640, card backs 480, table backgrounds 1280, JPEG, a 180,000-character data-URL budget, 200 cards, and 160,000,000 unpacked bytes are disclosed as current importer facts. Backs and table backgrounds were not modified. TToS itself was not modified and was not import-tested.

A long-edge ceiling never enlarges a smaller object and never stretches unlike proportions onto one card shape. Selecting Threshold Edition starts on grouped dimensions; Individual and Uniform remain available. The ceiling is applied in the one existing inverse mapping. Encoding happens after that sample. JPEG trials do not resample again. The encoder is in-repo baseline JPEG, 4:4:4, no EXIF orientation tag, because the raster is already canonical. It starts high and steps down only while the preferred byte ceiling is missed and decoded color and contrast still hold. A file may exceed the preferred range rather than crush detail. Being under the range does not pad or upscale. The encoder setting is not a visual-quality percentage. WebP is not offered: the current ordinary importer path is JPEG, and WebP was not verified. Asking for WebP encodes nothing.

Transparent pixels stay lossless PNG. A JPEG background is not invented. A clean deck archive refuses complementary layers instead of lossy-encoding them or listing them as extra cards. Deck import is one image per source, ordered and collision-safe, plus `threshold-edition.json`. It omits originals, duplicate masters, and thumbnails. More than 200 images, or an unpacked image payload over 160,000,000 bytes, blocks that package and points at the Scriptorium archive. Cards are not dropped and the grid is not reduced to squeeze under the limit. Changing the profile rebuilds the frozen plan from existing measurements. Changing only the package, the filename, or include-originals does not. Estimates are labeled estimates. Actual bytes, format, dimensions, checksum, encoder setting, and whether the preferred budget was met are reported after encode.

Checked on this workspace, synthetic images only:

- `npx tsc --noEmit` passed.
- `npm test` passed: 197 script tests, 59 app tests, 117 Scriptorium / studio / automatic / output-policy / threshold tests. Zero failures.
- RC01–RC02 tests: 25 passed. Python RC03 tests: 21 passed.
- Runtime audit: no actionable advisories. `@tanstack/react-start` 1.168.60.
- `npm run build` succeeded. Database migration skipped because `DATABASE_URL` is not set.
- Playwright, local preview, synthetic card, Vision left off. Default package stayed the Scriptorium PNG archive:
  - Fully Automated desktop: one Create export, ZIP only after that click. Independent verifier: strict, `fullyValidated` true, 1 master, 0 originals, reported resamples 1, max corner error 2.121 px, staging `opfs`. Quality report records Original Fidelity, package `studio`, format `png`, `aspectProvenance` estimated.
  - Fully Automated mobile emulation, 390×844: same shape, Create export inside the viewport. Not a physical phone.
  - Advanced desktop single-source strict: pass, including ZIP, verifier, reload, and reset. Known aspect, `fullyValidated` true, 1 original, reported resamples 1, max corner error 2.121 px.

Not verified: physical Android, the original phone photographs, a real TToS import of a deck archive, WebP compatibility, a browser save-picker round trip, or the deployed site. JPEG was verified by this studio’s own decoder plus an independent SOF0 size read, not by The Threshold of Solace. This is not a v1.0 claim. `https://ttos-scriptorium.grok.me/` was not updated.

## Vector Observatory, UX06

Reviewed checkpoint: `3d87a524ef9d2348a1a1bd06ec4c505ea5c583f6`.

A physical Android export of 20 Threshold Standard photographs, planned at 1474×2560, failed with `Maximum call stack size exceeded`. The cause was `encodeBaselineJpeg` spreading the whole scan into `Array.push`. A 500,000-byte spread throws `RangeError` here. The scan is now copied into a `Uint8Array` with the header and the end-of-image marker. Huffman and quant marker tables stay small and are copied in a loop. Threshold Standard resolution, the fidelity ladder, collection size, and acceptance thresholds were not lowered to avoid the defect.

Deck deliveries keep filename, dimensions, checksum, encoder setting, byte length, and budget relation after the bytes are staged. They do not keep a second copy of the encoded buffer. Unpacked-byte accounting stays incremental. A failed export disposes the incomplete stage, keeps the frozen plan and the uploaded originals, and names the image, for example `JPEG encoding failed while preparing image 3 of 20`. Create export can be tried again without another boundary search. A partial zip is not reported as success.

In the browser, JPEG budget search runs in a worker and can be terminated on cancel. Node tests call the same encoder directly. Candidates still come from the one resampled raster. The chosen file is not decoded a second time after the fidelity check. Spreads of evidence and candidate lists are small records, not image buffers, and were left alone.

The ready summary for a JPEG profile now states planned dimensions, image count, the preferred per-image range, and a collection target labeled as an estimate. Twenty Standard images therefore read as about 5–10 MB before archive overhead, not as the uncompressed RGBA workload. That workload moved under Advanced size diagnostics. After export, the note reports the actual encoded byte count and whether files landed inside the range, under it without padding, or over it to keep detail.

Examined and resolved counts no longer drop to zero when recovery starts if the active revision does not yet own the earlier observations. The processing screen is a recessed optical instrument: perspective grid, reticle, correspondence, convergence, a green lock only after real validation, and archive assembly tied to export progress. Telemetry uses the live counts. Reduced motion and a hidden document stop the animation. It is not a photograph and not a copy of an existing display.

Checked on this workspace:

- `npx tsc --noEmit` passed.
- `npm test` passed: 197 script tests, 59 app tests, 124 Scriptorium tests including export reliability. Zero failures.
- The reliability tests assemble a 500,000-byte scan, encode and decode 640, 1600, 1474×2560, and a 3840 long edge, and produce grain payloads above 500 KB and above 1 MB without changing dimensions. Fidelity stayed within the existing mean-absolute-error gate. Deck metadata records for 1, 20, and 78 images do not retain the buffers.
- RC01–RC02 tests: 25 passed. Python RC03 tests: 21 passed.
- Runtime audit: no actionable advisories. `@tanstack/react-start` 1.168.60.
- `npm run build` succeeded. Database migration skipped because `DATABASE_URL` is not set.
- Playwright, local preview, synthetic card, Vision left off:
  - Fully Automated desktop and 390×844, default PNG archive: pass. Independent verifier still strict, one resample, corner error 2.121 px. Not a physical phone.
  - Advanced desktop single-source strict: pass, including ZIP, verifier, reload, and reset.
  - Fully Automated mobile-width Threshold Standard deck import of one synthetic card: one `001-card.jpg`, one `threshold-edition.json`, JPEG signature, actual encoded size 5298 bytes reported as under the preferred range without padding. No uncaught page error.

Not verified: the original 20 photographs on a physical Android device, a 20-image or 78-image browser export at 1474×2560, a full 3840×2160 frame (the 3840 case is a 3840×640 gradient), a browser save-picker round trip, or the deployed site. This is not a v1.0 claim. `https://ttos-scriptorium.grok.me/` was not updated.

## Phosphor chamber

The phone screen that still says “Uncompressed corrected rasters are about 287.9 MB” and then “Maximum call stack size exceeded” is the build from before the Vector Observatory fix. That sentence is no longer the primary size line, and the JPEG scan is no longer spread into `Array.push`. Those corrections are already on `b32ba43`. They are not on the phone until the site is published from that commit or a later one. This note does not publish the site. Resolution, the fidelity ladder, and the acceptance thresholds were not lowered.

The processing picture is now a smoked phosphor chamber in the Scriptorium housing: graphite and brass outside the glass, yellow vector linework inside, and a separate red segmented capsule. The capsule shows the live source index, source total, and overall percent. It shows dashes until those numbers exist. The six scenes are still distinct: acquisition brackets, a measured card with a ranging reticle, correspondence among cards, a proposal converging on the card, a green lock only after real validation, and archive sheets during export. The drawing is one tilted card plane. It is not a corridor, and it does not copy a film display, a vehicle, an emblem, or a fictional alphabet. Reduced motion and a hidden document still stop the animation. The picture is not a photograph.

Checked on this workspace for the chamber only: the component renders the six scenes with live counts, green appears only on a verified validation lock and a finished archive seal, and the idle state keeps an indeterminate bar. The 20-photograph Android export was not run again. The site was not updated.

## Threshold padding, UX06.1

An inspected Threshold Standard deck of 20 photographs, all 1474×2560, decoded and matched its checksums. Fifteen files were JPEG, together 9.57 MB. Five were PNG, together 28.17 MB. The archive was 37.76 MB. Each PNG had exactly 2,948 transparent pixels, and those pixels were only the first and last rows. The frozen placement was x=0, y=1, content 1474×2558. That is artificial canvas padding from uniform rounding, not transparency inside the photograph. The PNG choice was the existing safeguard doing what it was told.

Deck import can now tell those cases apart. Fully transparent pixels whose centers lie outside the placed photograph are artificial padding. Partial alpha inside the photograph is extracted-content transparency. A preserved contour, a missing source sample, and an advanced layer are separate and are not filled. The recommended deck policy is disclosed neutral white, `#ffffff`. A chosen `#rrggbb` is the other opaque choice. Keeping transparency leaves the PNG. The fill is a copy of the already resampled raster. It does not resample, crop, stretch, or repaint the photograph. The Scriptorium PNG master is still transparent. Complementary layers still refuse the deck package. The JPEG ladder is unchanged, so a file above 500 KB is still kept rather than crushed. Preferred ranges are described as targets. If measured byte lengths for the same images are supplied, the estimate uses those instead of the target band. The inspected 20-image result is quoted as an observation, not as this collection's size.

The in-repo encoder still uses the baseline standard Huffman tables. A custom table would be a different bitstream and was not added. The 3.12 MB figure came from a separate encoder on the five real PNGs. This workspace did not re-encode those photographs, so that size is not claimed for this encoder.

Checked here: census of a 1474×2560 raster with content 1474×2558 reports 2,948 artificial pixels and leaves an interior hole unfilled. Authorized neutral padding produces a verified 1474×2560 JPEG, checksummed, 4:4:4, mean absolute error at or under 8, without mutating the source buffer. Content transparency, contour preservation, layers, missing samples, an invalid color, and an explicit preserve policy stay PNG. Changing the padding policy does not change the resample key. `npx tsc --noEmit` passed. `@tanstack/react-start` 1.168.60.

Not verified: the original 20 photographs through this encoder, a physical Android export, or the deployed site. `https://ttos-scriptorium.grok.me/` was not updated.

## Charge rail

The segmented capsule was hard to read on a phone, and “Recommended” sat on top of Threshold Standard. The capsule is now a phosphor charge rail: the image count and percent are plain figures, the ticks fill to the real overall percent, and a glint travels only along the finished portion. While an image is encoding, the count is that image, and the rail stays on the completed fraction. The plates no longer bounce. Reduced motion still stops the glint. The site was not updated.

## Collection delivery, UX06.2

A 79-image Threshold collection finished preparation and then lost the export. The encoded images were 557,153,882 bytes, about 7.1 MB each, and the current importer's 160 MB check threw that staged archive away. That limit is no longer a reason to discard a finished collection.

Future-ready keeps the selected resolution and encoding with no 200-card or 160 MB stop. Current TToS still records those limits, and if the file is over them the archive is kept and described as over the importer limit. The Scriptorium archive is unchanged verified PNG. A saved deck choice becomes future-ready. Sizes in the new messages use MB. The encoding report counts JPEG and PNG separately, gives the largest file, the files kept over the preferred ceiling, and the reason each PNG stayed PNG, including the transparency census. It can be saved without the image archive. An ordered split plan is disclosed when a collection would need more than one current-importer archive. Those parts are not written, and TToS is not claimed to merge them. One image may be marked as the shared back only when the user chooses it.

The 7.1 MB average matches PNG masters, not the earlier JPEG files near 638 KB. This workspace did not have those 79 photographs, so it did not re-encode them. Artificial padding outside the placed photograph can still become JPEG. Transparency inside the photograph stays PNG. The resample is still one PNG master before that encode. Resolution, the fidelity ladder, and the acceptance thresholds were not lowered.

Not verified: the original 79 photographs through this encoder, a physical Android save of the retained archive, or the deployed site. `https://ttos-scriptorium.grok.me/` was not updated.

## The Reliquary bridge, UX07

Reviewed checkpoint: `3938c3e7cea1eaf8f5f03eb4eaf7d5f25e369505`.

Threshold Edition now recommends a native deck zip the Reliquary can import: `cards.csv`, `deck.json`, `images/card-001.jpg` and the rest, `back/card-back.jpg` only when a photograph is designated, and `threshold-edition.json`. Image-only future and current collections, and the Scriptorium archive, remain. A saved `deck` package is still future-ready. The default package is still the Scriptorium archive until Threshold Edition or Reliquary deck is chosen.

Card faces are named Card 001 onward, suit custom, with “Meaning not yet assigned.” No tarot name, suit, rank, keyword, or table preference is invented. The shared back is the user’s choice: none, first, last, or another photograph. It is encoded once, written under `back/`, named in `deck.json`, and left out of `cards.csv`. Order, deck name, and that designation do not rerun measurement. PNG stays PNG. The zip filename is the deck name, because the Reliquary reads the initial name from the file.

The importer’s 200-card and 160 MB checks are recorded against playable faces and unpacked image bytes, including the back. A file over those limits is still saved. The completion line is “Your deck is ready for the Reliquary.” The file is not described as installed, and a successful zip is not a promise that installation keeps the prepared resolution.

Checked here against the current Reliquary parser (`importDeckFile`): one card, 22 cards, a 79-photograph deck with the first image as the back (78 faces), mixed JPEG and PNG, and a quoted Unicode row. That is parser compatibility, not an installation into the live Reliquary. The Scriptorium was not given the original photographs, and TToS was not modified.

Not verified: a physical Android export, or the deployed sites. `https://ttos-scriptorium.grok.me/` was not updated.


## Opening a saved collection

The published app stayed on “Opening workspace…” because restoration decoded every saved photograph before the first screen. A 79-image collection never got there. The ledger is now shown immediately. A photograph is decoded when it is opened, and a changed orientation frame clears only that photograph’s corners. The other originals are not read on startup.

## Import no longer closes the page

A photograph larger than 18 megapixels is refused from its JPEG or PNG header, before a bitmap is created. Creating that bitmap was closing the page and leaving a black screen. The photo chooser now asks for any image, not a narrow type list, and it no longer forces the camera. Each photograph is announced as it is read.

## Strong outlines, 1.0.0.2

A perfect outer score was landing in Needs attention because the filmstrip Ready filter is still the strict check. An inner review hold does not mean the outer edge was weak. Fully automated preparation now freezes a recorded best-effort plan only when every included outer edge is at least 0.90 and the remaining issues are review holds. A weak outer edge, a failed primary edge measurement, invalid output geometry, or a mandatory failure still blocks the whole collection. Nothing is omitted unless the user chooses Set aside the weak outlines. That choice is written down and finishes the rest from measurements already made. It does not start another full search and it does not lower a threshold.

Changing the output size rebuilds that same decision. It does not silently turn a best-effort plan back into a strict one.

Analysis depth keeps early stop on, including when more than one boundary is expected. Extra passes stop when edge support and corners settle. The acceptance numbers are unchanged. Search still uses a long edge of 1200 and the worker receives that reduced raster. One final resample still happens only at export.

The original phone photographs were not in this workspace, so that 81-image batch was not remeasured.

Review no longer shows step numbers or a strip of photograph numbers. Findings sit with the photograph filter. Full screen, the measurement, Evidence, Pan, Fit, and Cancel sit together under the photograph. The analysis meter sits above the photograph. The version stays in the footer only.

The user can finish a best-effort plan without omitting a photograph. A weak edge is recorded and the measured corners are kept. Thresholds are not lowered and no boundary is invented. Choosing to measure unresolved photographs again runs detection only on photographs that are not ready for export. A shared card back is chosen from thumbnails, not a filename list.

Review on a phone no longer prints step numbers or a strip of photograph numbers. Collect through Export stay in order. Findings sits with All, Ready, and Needs attention. Full screen, the measurement line, Evidence, Pan, Fit, and Cancel analysis sit in one bar under the photograph. While originals are being analyzed, that progress is the strip directly above the photograph. The footer status is quieter. Ready is still the strict check. Nothing about a score, a threshold, or a release decision changed.










