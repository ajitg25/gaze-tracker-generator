# Gaze Tracker (working name)

Upload a video, get it back with a gaze ray on every face, head-pose numbers,
an eye close-up and a top-down view. Everything runs in the visitor's browser:
the video is never uploaded, and the face model, WebAssembly runtime and MP4
muxer are served from this site itself (no third-party requests).

## Run it locally

ES modules need http, not file://:

```
cd public
npx serve .          # or: python3 -m http.server 8080
```

Then open the printed localhost address in Chrome or Edge.

## Deploy (Cloudflare Pages, static)

`public/` is the whole site. No build step.

```
npx wrangler pages deploy public --project-name gaze-tracker-generator
```

Largest file is `vendor/wasm/vision_wasm_internal.wasm` (13.8 MB), under
Pages' 25 MiB per-file limit. `_headers` sets long caching on the model and
wasm.

## How it works

- `app.js`: loads MediaPipe Face Landmarker (VIDEO mode, GPU with CPU
  fallback), steps through the video by seeking frame by frame, draws each
  frame plus overlay on a canvas and encodes it with WebCodecs into an MP4
  (`mp4-muxer`), H.264 if the browser can encode it, else VP9 or AV1. The
  original audio is decoded and re-encoded (AAC, or Opus where AAC encoding
  isn't available). Browsers without WebCodecs fall back to recording the
  canvas in real time with MediaRecorder.
- `gaze.js`: the math. Head yaw/pitch come from the facial transformation
  matrix (3D head pose). Eye yaw comes from where each iris sits between the
  eye corners; eye pitch from the eyeLookUp/eyeLookDown blendshapes. Gaze =
  head + eye. Smoothed per face with a simple tracker; held during blinks.
- `detect.js`: searches wide shots in crops (last face, pose head, tiles) because
  the face model only finds large faces. In Man → Woman mode the target is the
  other head only.
- `draw.js`: the overlay (ray cone, iris rings, face labels, stats panel,
  eye close-up, top-down view).

Angles are in image terms: yaw > 0 is toward the right of the frame,
pitch > 0 is up.

## Accuracy

It estimates direction, not the exact point someone looks at. Head angle is
usually within a few degrees; eye angle is rougher (5 to 10 degrees, worse for
small, side-on, dark or glasses-covered faces). Profile faces are often not
detected at all. Gains are in `TUNING` in `gaze.js`.

## Third-party code

- MediaPipe Tasks Vision 1.5.0 and the Face Landmarker model, Apache 2.0
  (`vendor/MEDIAPIPE_LICENSE`).
- mp4-muxer 5.2.2, MIT (`vendor/MP4_MUXER_LICENSE`).

## Testing so far

Loading, face finding and export were run in headless Chromium on a short still
clip. Moving footage, audio and speed have not been checked.
