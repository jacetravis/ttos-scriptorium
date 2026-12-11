# Scriptorium remaining work

Current checkpoint: see `git log -1`.

Verified in `test/scriptorium.test.ts` (72 tests) plus `tsc --noEmit`:

- A photograph follows its assigned profile, not the profile open on screen.
- A new revision's parent is the previous revision of the same profile.
- An older observation is reused only when that revision's detection settings still match.
- A subtract hole is not a complementary partition. A declared partition with a missing full-canvas layer stops the archive.
- Archive paths are claimed once. The manifest uses those same names. A finalized ZIP rejects an unsafe or duplicate path instead of renaming it.
- Decoded-raster eviction: 25 buffers of 256×256 RGBA (6,553,600 bytes) were reduced to 524,288 bytes, the active buffer plus one other, in 0.22 ms. This is not a camera-resolution batch.
- Minimum edge support, maximum residual, evidence threshold, and coverage are profile fields. Changing one changes the detection fingerprint. Defaults remain 0.34, 6 px, 0.45, and 0.995.

Not verified, and not claimed:

- No worker, no timed 1/10/25/50/100 full-resolution photograph run, and no measured peak memory of a real batch.
- Analysis releases each source raster after that source, but a later pass decodes it again. Remeasure still decodes the included set for that pass.
- The ZIP still holds every encoded PNG until the download is built. Decoded masters are dropped after verification.
- No automatic profile-compatibility proposal and no profile import/export file.
- Grok vision was not called. The clear fixture remains the existing within-3 px assertion.

Next, in order:

1. Time detection on 10 synthetic photographs at a stated size and record duration and retained decoded bytes after the pass.
2. Stop remeasure from holding every decoded photograph at once.
3. Run two real photographs on two profiles and record inner-boundary error.
