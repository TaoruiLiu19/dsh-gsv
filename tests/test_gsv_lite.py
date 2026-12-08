"""Exercise the bundled inference worker without requiring model dependencies."""
import ast
import asyncio
import os
import threading
import time
import unittest
from collections import OrderedDict
from concurrent.futures import TimeoutError as FutureTimeout
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch


source = Path(__file__).resolve().parents[1] / "scripts" / "dsh_stream_api.py"
definitions = {"file_revision", "LiteInference", "example_audio"}
tree = ast.parse(source.read_text(encoding="utf-8"))
runner = ast.Module(body=[node for node in tree.body if getattr(node, "name", None) in definitions], type_ignores=[])
exec(compile(runner, str(source), "exec"))
EXAMPLE_SPEAKER, EXAMPLE_PROMPT = "laffey.mp3", "AnAn.ogg"


def request(text="long", speaker="speaker.wav", prompt="prompt.wav", prompt_text="reference", noise=None):
    return SimpleNamespace(
        text=text, speaker_audio=speaker, prompt_audio=prompt, prompt_text=prompt_text, speed=1.2,
        stream_chunk=25, stream_mode="token", boost_first_chunk=True, return_subtitles=True, noise_scale=noise,
    )


class StubEngine:
    def __init__(self):
        self.prompt_audio_cache = {}
        self.spk_audio_cache = {}
        self.generated = 0
        self.calls = []

    def cache_spk_audio(self, path):
        self.spk_audio_cache[path] = "feature"

    def cache_prompt_audio(self, path, text):
        self.prompt_audio_cache[path] = text

    def infer_stream(self, **options):
        self.calls.append(options)
        for index in range(20 if options["text"] == "long" else 1):
            time.sleep(0.02)
            self.generated += 1
            yield SimpleNamespace(index=index, audio_data=Samples([1]))


class Samples(list):
    def any(self):
        return any(self)


class InferenceTests(unittest.IsolatedAsyncioTestCase):
    def test_startup_finds_examples_in_checkout(self):
        with TemporaryDirectory() as root:
            examples = Path(root, "engine-source", "examples")
            examples.mkdir(parents=True)
            for filename in (EXAMPLE_SPEAKER, EXAMPLE_PROMPT):
                (examples / filename).touch()
            with patch.object(Path, "cwd", return_value=examples.parent):
                self.assertEqual(example_audio(Path(root, "models")),
                                 (str(examples / EXAMPLE_SPEAKER), str(examples / EXAMPLE_PROMPT)))

    def test_warmup_refreshes_edited_prompt_and_fused_references_without_synthesis(self):
        engine = StubEngine()
        runtime = LiteInference(engine)
        with TemporaryDirectory() as root:
            first, second = Path(root, "first.wav"), Path(root, "second.wav")
            for reference in (first, second):
                reference.touch()
            voice = {str(first): 0.7, str(second): 0.3}
            self.assertTrue(runtime.warmup(request(speaker=voice, prompt=str(first))))
            self.assertEqual(engine.prompt_audio_cache[str(first)], "reference")
            self.assertEqual(set(engine.spk_audio_cache), set(voice))
            engine.spk_audio_cache[str(second)] = "stale"
            second.write_bytes(b"edited audio")
            self.assertTrue(runtime.warmup(request(speaker=voice, prompt=str(first), prompt_text="edited")))
            self.assertEqual(engine.prompt_audio_cache[str(first)], "edited")
            self.assertEqual(engine.spk_audio_cache[str(second)], "feature")
            self.assertEqual(engine.calls, [])

    async def test_cancel_releases_worker_without_finishing_remaining_chunks(self):
        engine = StubEngine()
        runtime = LiteInference(engine)
        first = runtime.stream(request(), "reference")
        self.assertEqual((await asyncio.wait_for(first.__anext__(), 2)).index, 0)
        self.assertFalse(runtime.warmup(request()))
        await first.aclose()

        voice = {"speaker.wav": 0.7, "another.wav": 0.3}
        following = runtime.stream(request(text="next", speaker=voice, noise=0.45), "reference")
        self.assertEqual((await asyncio.wait_for(following.__anext__(), 2)).index, 0)
        with self.assertRaises(StopAsyncIteration):
            await asyncio.wait_for(following.__anext__(), 2)
        self.assertLess(engine.generated, 20)
        self.assertFalse(runtime.lock.locked())
        self.assertNotIn("noise_scale", engine.calls[0])
        self.assertEqual(engine.calls[1]["spk_audio_path"], voice)
        self.assertEqual(engine.calls[1]["noise_scale"], 0.45)

    async def test_silent_early_finish_retries_before_sending_audio(self):
        engine = StubEngine()
        original = engine.infer_stream
        attempts = 0

        def infer(**options):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                yield SimpleNamespace(index=-1, audio_data=Samples([0]))
                return
            yield SimpleNamespace(index=-2, audio_data=Samples([0]))
            yield from original(**options)

        engine.infer_stream = infer
        runtime = LiteInference(engine)
        actual = [clip.index async for clip in runtime.stream(request(text="next"), "reference")]
        self.assertEqual(actual, [-2, 0])
        self.assertEqual(attempts, 2)
