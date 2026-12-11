# Scriptorium remaining work

Current checkpoint: see `git log -1`.

Verified in `test/scriptorium.test.ts` plus `tsc --noEmit`:

- A photograph follows its assigned profile, not the profile open on screen.
- A new revision's parent is the previous revision of the same profile.
- An older observation is reused only when that revision's detection settings still match. A sensitivity change drops it.
- A subtract hole is not a complementary partition. Only `mode: "partition"` is checked pixel by pixel.
- Archive names drop traversal, prefix reserved device names, and disambiguate case-insensitive duplicates.

Not verified, and not claimed:

- No worker, no decoded-raster budget, no 1/10/25/50/100 full-resolution timing or memory measurement.
- No automatic profile-compatibility proposal.
- No separate controls for edge residual, angular disagreement, or coverage beyond the existing boundary settings.
- No profile export/import file.
- Grok vision was not called in this session.
- Clear-fixture median remains the existing assertion of within 3 px. It was not remeasured as a new number.

Next, in order:

1. Bound the decoded-raster cache and measure a 10-image synthetic batch.
2. Add the acceptance controls that already exist as constants, wired to the gate checks.
3. Run two real photographs on two profiles and record inner-boundary error before and after editing the profile on screen.
