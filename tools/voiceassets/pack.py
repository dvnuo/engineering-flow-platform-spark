"""Build a Portal speech release from previously downloaded sherpa-onnx assets.

Run `python tools/voiceassets/pack.py --test-wavs` from Spark with Python 3.11+.
Inputs come from https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models.
Upload resources.json and its three ZIPs together, or mount the output directory
as EFP_DESKTOP_RESOURCES_DIR. No model or recording belongs in the source tree.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import tarfile
from tempfile import TemporaryDirectory
import zipfile


WORKSPACE = Path(__file__).resolve().parents[3]
# The VAD and SenseVoice digests come from the GitHub release API. The older
# Paraformer archive has no published digest. Pin its observed SHA-256.
SOURCES = {
    "voice-vad": (
        "silero_vad.onnx",
        "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
        {"silero_vad.onnx"},
    ),
    "voice-sensevoice": (
        "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2",
        "7305f7905bfcf77fa0b39388a313f3da35c68d971661a65475b56fb2162c8e63",
        {"model.int8.onnx", "tokens.txt"},
    ),
    "voice-paraformer": (
        "sherpa-onnx-streaming-paraformer-trilingual-zh-cantonese-en.tar.bz2",
        "d479167d8752628d9032d29de1060493865389d1e295a1c2e8e011e7062f1932",
        {"encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"},
    ),
}


def sha256(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def add_file(archive, name, source):
    # Stable metadata, regardless of the build time or host platform.
    entry = zipfile.ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    entry.compress_type = zipfile.ZIP_DEFLATED
    with archive.open(entry, "w") as target:
        shutil.copyfileobj(source, target, 1 << 20)


def add_model(archive, path, names, samples):
    prefix = path.name.removesuffix(".tar.bz2") + "/"
    missing = names.copy()
    # One forward pass over the compressed stream, including archives with
    # much larger FP32 files. Only exact names below the known root are read.
    with tarfile.open(path, "r|bz2", bufsize=256 << 10) as tar:
        for entry in tar:
            if not entry.isfile() or not entry.name.startswith(prefix):
                continue
            name = entry.name[len(prefix):]
            if name in names:
                if name not in missing or not 0 < entry.size <= 1 << 30:
                    raise ValueError(f"Invalid or duplicate model file {name}")
                with tar.extractfile(entry) as f:
                    add_file(archive, name, f)
                missing.remove(name)
            elif samples is not None and re.fullmatch(r"test_wavs/[A-Za-z0-9_-]+\.wav", name):
                samples.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(entry) as f, (samples / Path(name).name).open("wb") as target:
                    shutil.copyfileobj(f, target, 1 << 20)
    if missing:
        raise ValueError(f"{path.name} lacks {sorted(missing)}")


def package(key: str, source: Path, directory: Path, test_wavs: bool) -> dict:
    filename, expected, names = SOURCES[key]
    path = source / filename
    print(f"Verifying {path.name}", flush=True)
    if sha256(path) != expected:
        raise ValueError(f"{filename} does not match its pinned SHA-256")
    result = directory / f"{key}.zip"
    samples = source / "test_wavs" / key if test_wavs else None
    with zipfile.ZipFile(result, "x") as archive:
        if key == "voice-vad":
            with path.open("rb") as f:
                add_file(archive, filename, f)
        else:
            add_model(archive, path, names, samples)
    size = result.stat().st_size
    print(f"Packed {result.name} ({size:,} bytes)", flush=True)
    return {"id": key, "name": result.name, "size": size, "sha256": sha256(result)}


def build(source: Path, output: Path, version: str, test_wavs: bool):
    if output.exists():
        raise ValueError(f"Choose a new --output directory. {output} already exists")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}", version):
        raise ValueError("Invalid resource version")
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent, prefix=".voice-") as temp:
        staged = Path(temp) / "release"
        staged.mkdir()
        files = [package(key, source, staged, test_wavs) for key in SOURCES]
        manifest = json.dumps({"version": version, "files": files}, indent=2)
        (staged / "resources.json").write_text(manifest + "\n", encoding="utf-8", newline="\n")
        staged.rename(output)
    print(f"Release {version} is ready at {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=WORKSPACE / "spark-voice-build")
    parser.add_argument("--output", type=Path, default=WORKSPACE / "spark-voice-resources")
    parser.add_argument("--version", default="1.0.0")
    parser.add_argument("--test-wavs", action="store_true", help="Copy upstream samples into SOURCE/test_wavs for local tests")
    args = parser.parse_args()
    try:
        build(args.source, args.output, args.version, args.test_wavs)
    except (OSError, ValueError, tarfile.TarError) as exc:
        parser.error(str(exc))
