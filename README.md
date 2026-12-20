# Gaze Tracker

**Live: https://gaze-tracker-generator.pages.dev**

Upload a video and get it back with a gaze beam drawn from a person's eyes,
plus head-angle numbers, an eye close-up and a top-down view. In Man → Woman
mode it reads "looking at woman" when the man's gaze is close to her head.

Everything runs in your browser. The video is never uploaded, and the models,
WebAssembly runtime and MP4 muxer are served from the site itself.

## Run it locally

ES modules need http, not file://:

```
cd public
python3 -m http.server 8080    # or: npx serve .
```

Then open the localhost address in Chrome or Edge.

## Deploy

`public/` is the whole site, with no build step. It is hosted on Cloudflare
Pages. Every push to `main` deploys it through GitHub Actions
(`.github/workflows/deploy.yml`, needs the `CLOUDFLARE_API_TOKEN` repo secret).
To deploy by hand:

```
npx wrangler pages deploy public --project-name gaze-tracker-generator --branch main
```

## How it works

- `detect.js`: finds faces. The face model only finds large faces, so wide
  shots are searched in crops: around the last face, around pose heads, and in
  overlapping tiles.
- `gaze.js`: the math. Head angle comes from the face transformation matrix,
  eye angle from the iris position and eye-look blendshapes. Gaze = head + eye,
  smoothed per face. In Man → Woman mode the target is the other person's head.
- `draw.js`: the overlay (beam, labels, stats, eye close-up, top-down view).
- `app.js`: steps through the video frame by frame and encodes an MP4 with the
  original audio. Browsers without WebCodecs record in real time instead.
- `hero.js`: the eyes on the home page that follow your pointer.

## Accuracy

It estimates direction, not the exact point someone looks at. Eye angle is good
to about 5 to 10 degrees, worse for small, side-on, dark or glasses-covered
faces, so "looking at" allows 15 degrees. Treat it as an estimate, not proof of
what someone was looking at. Side-on faces are often missed, and the beam
disappears while a face is not found.

## Testing so far

Loading, face finding and export were run in headless Chromium on a short still
clip. Moving footage, audio and speed have not been checked.

## Links

- X: [@unfiltered_ajit](https://x.com/unfiltered_ajit)
- [Buy me a coffee](https://buymeacoffee.com/ajit_gupta)

## Third-party code

- MediaPipe Tasks Vision, Face Landmarker and Pose Landmarker models,
  Apache 2.0 (`public/vendor/MEDIAPIPE_LICENSE`)
- face-api.js age and gender network, MIT (`public/vendor/FACE_API_LICENSE`)
- mp4-muxer, MIT (`public/vendor/MP4_MUXER_LICENSE`)
