# Déclic

English · [Français](README.fr.md)

Control your Canon camera from your phone over Wi-Fi, by talking to an AI.

<p align="center"><img src="docs/demo.gif" width="320" alt="Asking the app to focus on the cat with a nice bokeh: the AI opens the aperture, focuses on the eyes and takes the photo"></p>

<p align="center"><sub>Demo recorded with a simulated camera feed and scripted AI replies.</sub></p>

Say what you want, for example *"focus on the cat with a nice bokeh"*. The AI looks at the live view, changes the settings, places the focus point and takes the shot.

- **Natural-language commands**: "f/4 and ISO 400, then take 3 photos". Android keyboard dictation works as voice input.
- **Vision auto mode**: the AI watches the live view at a set interval and follows an instruction ("shoot when someone smiles", "keep the exposure right").
- **Live view** with tap-to-focus, histogram and electronic level overlays.
- **Manual controls** for every setting the camera exposes: exposure, focus, white balance, picture style, image quality, drive, movie, sound.
- **Card gallery**: thumbnails, preview, copy to a "Déclic" album on the phone (screen size or original), rating, protection, deletion with confirmation. Optional auto-transfer of new photos.
- **Long jobs**: half-press, long exposure (Bulb), time-lapse, each with a Stop button.
- **Camera functions**: clock sync, author and copyright, beeps, screen off, auto power off.

The phone talks directly to the camera (Canon Camera Control API, HTTP) and to the Anthropic API. No server in between.

The interface follows the phone's language: French, or English for any other language.

## Requirements

- An Android phone.
- A Canon camera with **Camera Control API (CCAPI)** support. Déclic is developed and tested on the **EOS M50 Mark II**. Other CCAPI cameras should work for the basics but are untested.
- An **Anthropic API key** (console.anthropic.com). You pay for your own usage.

## Setup

1. **Enable CCAPI on the camera.** Depending on the model, this is done once with Canon's activation tool, available after registering on Canon's developer portal: connect the camera over USB to a computer with internet access, run the tool, then restart the camera. A **Camera Control API** entry then appears in the camera's Wi-Fi settings.
2. **Put the camera and the phone on the same network, with internet on the phone.**
   - At home: both on your Wi-Fi.
   - Outdoors: turn on the phone's hotspot and connect the camera to it.
   - Joining the camera's own access point does not work: the phone would lose internet access for the AI.
3. On the camera: Wi-Fi settings, **Camera Control API**, add a connection with the wizard, pick the network, automatic IP. The screen shows a URL such as `http://192.168.1.50:8080/ccapi`: enter that IP and port in the app.
4. **Install the APK** from the latest [release](../../releases) (allow installs from unknown sources), then enter the camera address and your API key in the app settings.

## Build from source

The app uses native modules, so it does not run in Expo Go.

```bash
npm install
npx eas-cli@latest build -p android --profile preview   # cloud build
npx expo run:android                                     # local build, needs the Android SDK
```

## Test without a camera

```bash
npm run mock        # fake CCAPI camera on port 8080
npm test            # 28 tests against the fake camera and a fake AI API
npm run typecheck
```

Enter your computer's IP in the app settings to use the fake camera.

## What the AI can do

| Tool | Effect |
| --- | --- |
| `get_camera_status` | Mode, battery, lens, settings and allowed values |
| `set_setting` | Aperture, shutter speed, ISO, exposure compensation, white balance, AF, etc. |
| `take_photo` | Shoot one photo or a slow burst of up to 10 |
| `look_live_view` | See the live view image |
| `review_last_photo` | See the last photo on the card |
| `focus` / `focus_on_point` | Autofocus, manual focus steps, or focus on a subject found in the live view |
| `get_detail_settings` / `set_detail_setting` | White balance shift, picture style parameters, image quality, sound |
| `record_video` | Start and stop recording |
| `start_auto_mode` / `stop_auto_mode` | Vision auto mode |
| `list_photos` / `view_photo` | List card files, look at a photo |
| `send_to_phone` | Copy photos to the phone's "Déclic" album |
| `rate_photo` | Rate and protect a photo (the AI cannot delete) |
| `get_histogram` / `get_level` | Live view histogram, camera tilt |
| `shutter_half_press` / `shutter_release` | Half-press the shutter |
| `long_exposure` | Bulb exposure (M mode) |
| `start_timelapse` / `stop_timelapse` | Time-lapse with interval, count and maximum duration |
| `camera_function` | Clock, author, copyright, beeps, screen off, auto power off |

## Limits

- The mode dial is physical: the AI cannot switch from Av to M.
- No power zoom with EF-M lenses, no remote power on.
- Auto mode and time-lapse need the app in the foreground (the screen stays on).
- Every AI analysis is a paid API call. Auto mode has a maximum number of photos and a maximum duration.
- Long exposure needs M mode with the shutter speed on Bulb.
- RAW files copied to the phone do not show in every Android gallery.
- The AI keeps the last images in memory (6 by default, adjustable). Older ones are replaced by a note telling it how to reopen them, so it does not describe them from memory.
- The AI cannot delete photos or format the card. Deletion happens in the gallery, with confirmation.
- If an account is set in the camera's Camera Control API menu, CCAPI requires authentication, which the app does not support.

## Code layout

```
App.tsx                 main screen
src/core/ccapi.ts       Camera Control API client
src/core/liveview.ts    shared live view loop
src/core/llm.ts         Anthropic Messages API calls
src/core/tools.ts       tools exposed to the AI
src/core/agent.ts       natural-language commands
src/core/autopilot.ts   vision auto mode
src/core/timelapse.ts   cancellable time-lapse
src/phone/save.ts       copy to the phone's album
src/ui/                 gallery, settings panel, overlays, app settings
mock/                   fake CCAPI camera
tests/                  core tests
```

## License

Copyright (C) 2026 Menahem Bris

This program is free software, released under the GNU Affero General Public License version 3 (AGPL-3.0-only). See [LICENSE](LICENSE).

Canon and EOS are trademarks of Canon Inc. This project is not affiliated with or endorsed by Canon. No file from Canon's CCAPI kit (documentation, activation tool, samples) is included in this repository.
