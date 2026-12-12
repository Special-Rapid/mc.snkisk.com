# Loading and media recovery

Edit `src/*.mts` and run `npm run check` from the repository root. Commit the generated test modules with their sources. The unit tests simulate event ordering, including a media error that occurred before the tracker attached listeners.

## Browser test

Use Node 22.23.4, a local FFmpeg with libvpx-vp9, and the Chromium build selected by the lockfile.

```sh
npm ci --ignore-scripts
npx --no-install playwright install chromium
npm run build
npm run qa:browser
```

The test routes every HTTP request within a fresh context. It serves the generated site scripts and local components, replaces network images with an SVG and the video with a generated WebM, and blocks service workers. It does not measure CDN or production codec performance.

At widths 375 and 1280, the test holds the video and footer independently, checks the progress label and scroll lock, waits for advancing video frames and scrolls to a deferred image. Two failure paths return a 503 before or after initialization. Both require a visible retry control, a locked retry while the response is pending, playback after Enter and a single completion and dismissal.

## Compare two revisions

Set `MC_COMPARE_REF` to a full, locally available base commit ID. For example, after fetching the target branch:

```sh
MC_COMPARE_REF="$(git rev-parse origin/main)" npm run qa:browser
```

The same harness reads static blobs from that commit and the current build. The early-error regression runs only against the current build. We compare exact RGBA values for the deferred placeholder, loaded image and normal retry state. The progress animation and playing video have no fixed presentation timestamp, so we check their behavior separately.

Inspect `test-results/browser/results.json`, the current and `base-` screenshots and the transparent `diff-` masks. Red marks changed pixels. A difference requests inspection and does not authorize a new baseline. A broken scenario or missing comparison fails the test. The workflow selects the PR base or pre-push commit when available. A manual run without a base checks only current behavior. Synthetic evidence expires after six days in Actions.
