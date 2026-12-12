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

## Formatting and vocabulary

In **Voice input → Formatting and dictionaries**, choose original text,
Hong Kong traditional Chinese or simplified Chinese. The Hong Kong UI
defaults to traditional characters. Other UI languages keep the original
script. Script choice is independent of the spoken language. The client
loads [OpenCC-JS](https://github.com/nk2028/opencc-js) from its bundled
assets. A few Cantonese expressions, such as 係咪 and 係唔係, have additional
context rules. The feature does not translate Mandarin into Cantonese.

Live previews already use the selected script and spellings. Smart
punctuation and number formatting are independent settings, both initially
on. They apply only to completed utterances. For example, 百分之十二 becomes
12% and 下午三点半 becomes 下午3:30. Review technical identifiers, times,
dates and prices before sending. Rules for spoken punctuation, questions
and units are local heuristics. Existing draft text is left alone.

### Enterprise vocabulary

Spark includes Lorica, Spark, Jenkins and Jira. On the Portal, a system
administrator can edit the vocabulary on `/desktop/releases`. Each line
has a preferred spelling and optional aliases separated by vertical bars.

```text
DevCloud | dev cloud | 开发云 | 開發雲
DataHub | data hub
```

Refresh the signed-in desktop profile in Connectors after saving changes,
then start another dictation. The profile supplies up to 256 custom terms
with up to eight aliases each. No model repack or download is needed.
The last received list is usable when that member's profile is unavailable.
An empty list on the next successful refresh clears the custom terms.

Matching operates on the transcribed text, without changing the model's
acoustic scores. It ignores case, prefers the longest exact phrase at a
position and respects Latin word boundaries. Portal entries override the
defaults. A personal correction has priority for the same source. Check
the spelling of actual recognition errors when adding aliases. Broad
aliases can also replace ordinary words.

### Personal corrections

Add, edit or delete short substitutions in the personal dictionary, up
to 128 entries. To learn automatically, correct one short word in the
dictated portion of a draft and send it. The same edit in a second
successfully sent draft creates a local entry and shows a notification.
Typing alone, failed sends and dropping a queued message do not count.
The automatic rules skip ambiguous edits such as single Chinese characters,
numbers and punctuation. Add those corrections manually when appropriate.

Preferences, saved entries and shared terms use local WebView storage
separated by Portal and member. Signed-out use has a separate local
dictionary. Up to 48 pending corrections are kept as hashes, without
draft text. Turning off learning clears those hashes and keeps existing
entries. Dictation never uploads the personal dictionary. A sent message
contains the reviewed text as usual.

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
