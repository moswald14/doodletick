# Bundled offline Jazz voice

This build uses the existing Piper Joe medium voice through the CPU-only
Sherpa ONNX 1.13.6 command-line engine. No account, network service or download
is used during speech synthesis. The model, tokens and eSpeak NG phonemization
data come from the same pinned archive used for the Joe listening sample.

- Engine and complete corresponding source: https://github.com/k2-fsa/sherpa-onnx/tree/1cb484af5e69d3c7803c1eb0b3b5ab8041e0e911 (Apache-2.0).
- Engine release and published SHA256 values: https://github.com/k2-fsa/sherpa-onnx/releases/tag/v1.13.6.
- ONNX Runtime, bundled in the upstream engine archive: https://github.com/microsoft/onnxruntime (MIT); retain its upstream notices when redistributing.
- eSpeak NG phonemization: https://github.com/csukuangfj/espeak-ng/tree/ed530aa113046142eb5115cf2fc9157854d0ffe1 (GPL-3.0-or-later).
- Piper phonemization adapter: https://github.com/csukuangfj/piper-phonemize/tree/f3ff95afc03640bc1399e113e83361192a2fafb4 (MIT).
- Piper conversion/model source: https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models, file `vits-piper-en_US-joe-medium-int8.tar.bz2`.
- Original Joe model: https://huggingface.co/rhasspy/piper-voices/tree/da877cff0d72d39e8b4d08564dfd61b7732d7df4/en/en_US/joe/medium.

The included `model/MODEL_CARD` identifies a single U.S. English speaker,
22,050 Hz audio, a CC0 voice dataset and fine-tuning from the Lessac medium
voice. Model/dataset notices are separate from the application's license.

`assets.json` pins every downloaded archive by SHA256, including separate
Linux amd64/aarch64 engines. `manifest.json` records these archive digests and
the critical installed-file hashes. Runtime never loads arbitrary model paths
from the browser or executes shell text.

The runtime's `source/` directory includes compressed copies of the exact
Sherpa build tree and its pinned eSpeak NG/Piper-phonemize dependencies, with
their license texts and build files. The two dependency archive digests match
the upstream Sherpa CMake locks. The complete Joe conversion archive, including
its configuration, tokens, phonemization data and model card, is retained as the
installed `model/` tree. These source archives are fetched during the image
build, not when a listener requests speech.

The optional win-x64 installer target is only a developer canary using the
official, separately pinned upstream Windows engine; it does not change the
Home Assistant architecture list or install any system service.

The installer also preserves any license or notice files supplied at an engine archive root under `engine/`. The currently pinned engine archives do not supply a root license directory; their corresponding source archives retain the upstream legal material.
