# Local dictation in Spark

In the main chat window choose the microphone beside the message box. Select
**Standard** for live Mandarin, Cantonese and English, or **High accuracy**
to run a second recognizer on each complete utterance. Download the selected
models, choose **Start**, grant microphone access and wait for the listening
indicator. Use the + menu to change the mode or check for updates.

Pausing commits a phrase to the editable draft and leaves the microphone
listening. The microphone button, Escape or Enter ends dictation. Review the
draft before sending, particularly negations, numbers and project names.
Changing conversations or leaving the window stops capture. A new conversation
cannot receive results from the previous one. A separate conversation window
does not have microphone controls.

## What happens on this computer

- The WebView captures mono PCM at 16 kHz after a user gesture. A separate
  Spark process receives short frames over local pipes and runs Silero VAD,
  streaming Paraformer and, optionally, SenseVoice. Only the latest preview
  is shown. Accepted words go through the normal draft and undo path.
- Spark does not write microphone recordings to disk or upload them. Text in
  the draft follows the usual chat behavior. Check the OS microphone setting
  and the WebView's capture support if the app cannot start listening.
- Sign in to the Portal to download models. Spark only offers packages from
  that Portal's desktop profile. Opening a conversation or signing in never
  downloads a model. The verified selection in the user's cache under
  `Spark/resources/<portal hash>` is available offline. An incomplete update
  leaves the previous selection in place. Closing the app or changing Portal
  stops any download. A cache cleared by the OS will need another download.

## Build the client

The [CPU runtime](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.4)
is part of the desktop build. Stage exactly one target before building the
[desktop app](BUILDING.md). Jenkins and the Mac release script run this step.
Use `go run ./tools/voiceruntime windows-amd64` or
`go run ./tools/voiceruntime darwin-arm64`. A restricted builder can set
`SPARK_VOICE_ARCHIVE` to the absolute path of its local copy.

| Target | Pinned archive |
| --- | --- |
| Windows x64 | `sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-no-tts-lib.tar.bz2` |
| Apple silicon | `sherpa-onnx-v2.0.4-osx-arm64-shared-no-tts-lib.tar.bz2` |

The build verifies the archive's SHA-256. The worker verifies its embedded
libraries before loading them from the local cache. No resource ZIP can
install executable code. When changing the runtime, check the 64-bit layouts
against the corresponding upstream `sherpa-onnx/c-api/c-api.h` and run the
native speech tests on each supported platform.

## Prepare the model release once

Use Python 3.11 or newer on the packaging machine. Download these three
[upstream assets](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models)
into `../spark-voice-build` relative to this repository.

| File | Use |
| --- | --- |
| `silero_vad.onnx` | Speech boundaries |
| `sherpa-onnx-streaming-paraformer-trilingual-zh-cantonese-en.tar.bz2` | Live text |
| `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2` | Optional second pass |

```sh
python tools/voiceassets/pack.py --version 1.0.0 --source ../spark-voice-build --output ../spark-voice-resources --test-wavs
```

The packer checks pinned hashes, takes only the named data files, and
creates a fresh directory with `resources.json` and three ZIPs. The
Paraformer archive's hash was calculated from the retrieved file. The
other two hashes came from release metadata. The optional sample WAVs
stay in the source directory. Keep the upstream distribution notices for
the runtime and models with the deployment.

Use a Portal with desktop support enabled. Choose one publication path.

1. Mount the complete output directory read-only in the Portal. Set
   `EFP_DESKTOP_RESOURCES_DIR` to its path inside the deployment.
2. Attach the four files to one published GitHub release. Set
   `EFP_DESKTOP_RESOURCES_REPO` to its owner/repository and use
   `/desktop/releases` on the Portal to pull it. The resources have their
   own rollback, independent of Spark and the connector tools.

The signed-in desktop profile lists each item with `id`, `version`,
`size`, `sha256` and a same-origin URL. A Portal without resources leaves
downloads unavailable. A previously installed set still works.

## Test with the packaged voices

The ordinary suites run offline using fixtures. For a real Windows check
after staging the native runtime and running the packer with `--test-wavs`,
start with a new test cache folder.

```powershell
$env:SPARK_VOICE_RESOURCES = (Resolve-Path ../spark-voice-resources).Path
$env:SPARK_VOICE_CACHE = Join-Path (Resolve-Path ../spark-voice-build).Path 'test-cache'
$env:SPARK_VOICE_SAMPLES = (Resolve-Path ../spark-voice-build/test_wavs/voice-sensevoice).Path
go test -v -count=1 -run '^TestPublishedVoiceResources$' ./internal/voicemodels
go test -v -count=1 -run '^TestLocalSpeech$' ./internal/voice
```

The test serves real ZIPs over loopback, then plays the model authors'
clips through the worker's pipes. It does not activate a microphone.
These checks cover the data path. For release acceptance, also check
microphone permission, focus changes, switching conversations, long
pauses, speech without pauses and mixed-language engineering requests
on both platforms.
