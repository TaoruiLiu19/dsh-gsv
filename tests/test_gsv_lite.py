"""Exercise the bundled inference worker without requiring model dependencies."""
import ast
import asyncio
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
import unittest
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from contextlib import closing, suppress
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch


source = Path(__file__).resolve().parents[1] / "scripts" / "dsh_stream_api.py"
definitions = {
    "monitor_parent_pipe", "file_revision", "prompt_cache_label", "initial_prompt_uncached",
    "ReferenceFeatureStore", "LiteInference", "example_audio",
    "mandarin_readings", "prompt_reading_key", "install_mandarin_readings", "install_chinese_language_aliases", "retain_reference_encoders", "preload_primary_models", "RuntimeTTS",
}


class TTS:
    def _empty_cache(self):
        self.cleanup()

    def _find_head_threshold_offsets(self, *args):
        return self.trim_audio(*args)


class SafetensorError(Exception):
    pass


tree = ast.parse(source.read_text(encoding="utf-8"))
runner = ast.Module(body=[node for node in tree.body if getattr(node, "name", None) in definitions], type_ignores=[])
exec(compile(runner, str(source), "exec"))
EXAMPLE_SPEAKER, EXAMPLE_PROMPT = "laffey.mp3", "AnAn.ogg"
DEFAULT_GPT_CKPT, DEFAULT_SOVITS_PTH = "s1v3.ckpt", "s2Gv2ProPlus.pth"
logger = logging.getLogger("test_gsv_lite")


class TestMandarinReadings(unittest.TestCase):
    def test_prompt_cache_invalidation_is_limited_to_changed_pronunciations(self):
        self.assertEqual(prompt_reading_key("你还好吗？"), "你还好吗？")
        self.assertEqual(prompt_reading_key("还清楚吗？"), "还清楚吗？")
        text = "请在明天还款。"
        self.assertEqual(prompt_reading_key(text), (text, (("还款", "huán kuǎn"),)))
        with patch.dict(globals(), {"mandarin_readings": lambda: {"还款": "other"}}):
            self.assertNotEqual(prompt_reading_key(text), (text, (("还款", "huán kuǎn"),)))


    def test_word_level_readings_preserve_polyphonic_singles_and_tones(self):
        tokenizer, pinyin = Mock(), Mock()
        install_mandarin_readings(tokenizer, pinyin)
        mapping = pinyin.load_phrases_dict.call_args.args[0]
        added = {call.args[0]: call.kwargs for call in tokenizer.add_word.call_args_list}
        self.assertEqual(set(mapping), set(added))
        self.assertFalse(set(mapping).intersection({"还", "数", "行", "重", "一行", "长", "还清", "还给"}))
        for word, pronunciations in mapping.items():
            self.assertGreater(len(word), 1)
            self.assertEqual(len(word), len(pronunciations))
            self.assertTrue(all(len(p) == 1 and p[0] for p in pronunciations))
        self.assertEqual(mapping["还款"], [["huán"], ["kuǎn"]])
        self.assertEqual(mapping["数一数"], [["shǔ"], ["yī"], ["shǔ"]])
        self.assertEqual(mapping["重试"][0], ["chóng"])
        self.assertEqual(mapping["长按"][0], ["cháng"])
        self.assertEqual(mapping["这行代码"][1], ["háng"])
        self.assertEqual(added["银行行长"]["tag"], "l")
        self.assertEqual(added["一行行"]["tag"], "m")


def request(text="long", speaker="speaker.wav", prompt="prompt.wav", prompt_text="reference", noise=None):
    return SimpleNamespace(
        text=text, speaker_audio=speaker, prompt_audio=prompt, prompt_text=prompt_text, speed=1.2,
        stream_chunk=25, stream_mode="token", boost_first_chunk=True, return_subtitles=True, noise_scale=noise,
        force_mandarin=False,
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
            yield SimpleNamespace(index=index, audio_data=Samples([1] * 20), samplerate=10, subtitles=[])

    def infer_short_clause(self, **options):
        yield from self.infer_stream(**options)


class Samples(list):
    def any(self):
        return any(self)


class InferenceTests(unittest.IsolatedAsyncioTestCase):
    def test_model_preload_overlaps_and_retries_only_the_failed_weight(self):
        workers_ready = threading.Barrier(2, timeout=5)
        def load_gpt(path):
            if engine.load_gpt_model.call_count == 1:
                workers_ready.wait()
                raise RuntimeError("temporary allocation failure")

        engine = SimpleNamespace(tts_config=SimpleNamespace(device=SimpleNamespace(type="cuda")),
                                 load_gpt_model=Mock(side_effect=load_gpt),
                                 load_sovits_model=Mock(side_effect=lambda path: workers_ready.wait()))
        cuda = SimpleNamespace(mem_get_info=lambda device: (8 * 1024 ** 3, 12 * 1024 ** 3))
        with TemporaryDirectory() as temp, patch.object(os, "cpu_count", return_value=8):
            root = Path(temp)
            (root / DEFAULT_GPT_CKPT).write_bytes(b"weight")
            (root / DEFAULT_SOVITS_PTH).write_bytes(b"weight")
            preload_primary_models(engine, root, cuda)
            self.assertEqual(engine.load_gpt_model.call_count, 2)
            engine.load_gpt_model.assert_called_with(str(root / DEFAULT_GPT_CKPT))
            engine.load_sovits_model.assert_called_once_with(str(root / DEFAULT_SOVITS_PTH))

    def test_parent_pipe_requires_verification_and_exits_on_owner_loss(self):
        for data, expected in [([b"1", b""], True), ([b""], False), ([OSError("closed")], False)]:
            verified = threading.Event()
            with patch.object(os, "read", side_effect=data), patch.object(os, "_exit") as stop:
                monitor_parent_pipe(verified, 0, windows=False)
                self.assertEqual(verified.is_set(), expected)
                stop.assert_called_once_with(0)

    def test_managed_worker_exits_when_real_pipe_closes(self):
        watcher = next(node for node in runner.body if node.name == "monitor_parent_pipe")
        script = ("import os, threading, time\n" + ast.unparse(watcher) + "\n"
                  "verified = threading.Event()\n"
                  "threading.Thread(target=monitor_parent_pipe, args=(verified, os.dup(0)), daemon=True).start()\n"
                  "assert verified.wait(5)\nos.fstat(0)\nprint('verified', flush=True)\nthreading.Event().wait(10)")
        with subprocess.Popen([sys.executable, "-c", script], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as worker:
            worker.stdin.write(b"1")
            worker.stdin.flush()
            self.assertEqual(worker.stdout.readline().strip(), b"verified")
            worker.stdin.close()
            self.assertEqual(worker.wait(timeout=5), 0)

    def test_empty_weight_and_directory_are_not_models(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            (root / DEFAULT_GPT_CKPT).mkdir()
            (root / DEFAULT_SOVITS_PTH).touch()
            engine = SimpleNamespace(tts_config=SimpleNamespace(device=SimpleNamespace(type='cpu')),
                                     load_gpt_model=Mock(), load_sovits_model=Mock())
            preload_primary_models(engine, root, None)
            engine.load_gpt_model.assert_not_called()
            engine.load_sovits_model.assert_not_called()

    def test_model_preload_stays_sequential_when_device_memory_is_limited(self):
        for kind in ("cpu", "cuda"):
            with self.subTest(device=kind), TemporaryDirectory() as temp, patch.object(os, "cpu_count", return_value=8):
                root = Path(temp)
                (root / DEFAULT_GPT_CKPT).write_bytes(b"weight")
                (root / DEFAULT_SOVITS_PTH).write_bytes(b"weight")
                device = SimpleNamespace(type=kind)
                load = Mock()
                engine = SimpleNamespace(tts_config=SimpleNamespace(device=device),
                                         load_gpt_model=load, load_sovits_model=load)
                cuda = SimpleNamespace(mem_get_info=Mock(return_value=(2 * 1024 ** 3, 4 * 1024 ** 3)))
                preload_primary_models(engine, root, cuda)
                self.assertEqual([entry.args[0] for entry in load.call_args_list],
                                 [str(root / DEFAULT_GPT_CKPT), str(root / DEFAULT_SOVITS_PTH)])
                if kind == "cpu":
                    cuda.mem_get_info.assert_not_called()

    def test_prompt_hint_uses_file_revision_and_migrates_legacy_features_without_reencoding(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            reference = root / "reference.wav"
            reference.write_bytes(b"reference")
            hint = json.dumps([str(reference), " 一条台词。 "])
            label = prompt_cache_label(str(reference), "一条台词。")
            legacy = root / (64 * "a" + ".safetensors")
            current = legacy.with_name(f"{label}-{legacy.name}")
            legacy.write_bytes(b"existing")
            store = ReferenceFeatureStore(root, "test")
            self.assertTrue(initial_prompt_uncached(root, hint))
            with patch.dict(globals(), {"load_features": lambda data: {"prompt": Mock(numel=lambda: len(data))}}):
                self.assertIsNotNone(store.read(current, ("prompt",), fallback=legacy))
            self.assertEqual(current.read_bytes(), b"existing")
            self.assertFalse(legacy.exists())
            self.assertFalse(initial_prompt_uncached(root, hint))
            self.assertTrue(initial_prompt_uncached(root, json.dumps([str(reference), "另一条台词。"])))
            reference.write_bytes(b"updated reference")
            self.assertTrue(initial_prompt_uncached(root, hint))
            self.assertFalse(initial_prompt_uncached(root, '{"invalid": true}'))

    def test_lazy_featurizer_package_keeps_existing_reference_cache_keys(self):
        runtime = RuntimeTTS()
        runtime.tts_config = SimpleNamespace(device="cuda:0", dtype="float16")
        runtime.cnhubert_path = Path("hubert")
        runtime.default_sovits_path = Path("sovits.pth")
        runtime.sv_path = Path("speaker.ckpt")
        torch_version = SimpleNamespace(__version__="2.10.0", version=SimpleNamespace(cuda="12.6"))
        signatures = []
        for lite_version in ("0.4.7", "0.4.7+dsh.1", "0.4.8"):
            with patch.dict(globals(), {"torch": torch_version,
                                        "version": lambda name: lite_version if name == "gsv-tts-lite" else "1"}):
                runtime.enable_reference_cache("unused")
                signatures.append(runtime.reference_features.signature)
        self.assertEqual(signatures[0], signatures[1])
        self.assertNotEqual(signatures[0], signatures[2])

    def test_short_clause_minimum_does_not_affect_normal_decoding_after_cancel(self):
        class Decoder:
            def infer_stream(self, **options):
                yield options.get("initial_suppression_steps", 10)

            def infer(self, **options):
                return options.get("initial_suppression_steps", 10)

        decoder = Decoder()
        runtime = RuntimeTTS()
        runtime.gpt_models = {"default": SimpleNamespace(t2s_model=decoder)}
        runtime.infer_stream = lambda **options: decoder.infer_stream(**options)
        with closing(runtime.infer_short_clause(minimum_tokens=24)) as clips:
            self.assertEqual(next(clips), 24)
        self.assertNotIn("infer_stream", vars(decoder))
        self.assertEqual(list(runtime.infer_stream()), [10])
        runtime.infer = lambda **options: decoder.infer(**options)
        self.assertEqual(list(runtime.infer_short_clause(minimum_tokens=24, whole_audio=True)), [24])
        self.assertNotIn("infer", vars(decoder))
        self.assertEqual(runtime.infer(), 10)

    def test_interrupted_stream_does_not_crossfade_the_next_speakers_first_syllable(self):
        runtime = RuntimeTTS()
        encoder = SimpleNamespace(y_overlap=None)
        runtime.sovits_models = {"active": SimpleNamespace(vq_model=SimpleNamespace(enc_p=encoder)),
                                 "other": SimpleNamespace()}

        def synthesize(text):
            self.assertIsNone(encoder.y_overlap)
            encoder.y_overlap = text
            yield text
            self.assertEqual(encoder.y_overlap, text)
            if text == "error":
                raise RuntimeError("decode failed")
            yield text
            encoder.y_overlap = None

        with patch.object(TTS, "infer_stream", staticmethod(synthesize), create=True):
            with closing(runtime.infer_stream(text="first speaker")) as clips:
                self.assertEqual(next(clips), "first speaker")
                self.assertEqual(encoder.y_overlap, "first speaker")
            self.assertIsNone(encoder.y_overlap)
            with self.assertRaisesRegex(RuntimeError, "decode failed"):
                list(runtime.infer_stream(text="error"))
            self.assertIsNone(encoder.y_overlap)
            self.assertEqual(list(runtime.infer_stream(text="听")), ["听", "听"])

    def test_quiet_opening_is_kept_even_when_the_end_of_the_clip_is_loud(self):
        runtime = RuntimeTTS()
        samples = Mock()
        samples.numel.return_value = 72960
        samples.__getitem__ = Mock(return_value=samples)
        samples.abs.return_value.max.return_value.item.return_value = 0.05
        runtime.trim_audio = Mock(side_effect=[64000, 1100])
        self.assertEqual(runtime._find_head_threshold_offsets(samples), 1100)
        self.assertEqual([call.args[1] for call in runtime.trim_audio.call_args_list], [0.02, 0.002])
        runtime.trim_audio = Mock(return_value=0)
        self.assertEqual(runtime._find_head_threshold_offsets(samples), 0)
        self.assertEqual(runtime.trim_audio.call_count, 1)
        samples.abs.return_value.max.return_value.item.return_value = 0.001
        runtime.trim_audio = Mock(return_value=64000)
        self.assertEqual(runtime._find_head_threshold_offsets(samples), 64000)
        self.assertEqual(runtime.trim_audio.call_count, 1)

    def test_disk_features_invalidate_on_audio_text_or_model_changes_and_recover_corruption(self):
        class Tensor:
            def numel(self):
                return 1

            def element_size(self):
                return 4

            def detach(self):
                return self

            cpu = contiguous = detach

        values = {"prompt": Tensor()}

        def decode(data):
            if data != b"tensor":
                raise SafetensorError("Bad cache payload")
            return values

        with TemporaryDirectory() as root:
            cache = Path(root, "cache")
            ref = Path(root, "reference.wav")
            model = Path(root, "model.pth")
            ref.write_bytes(b"first")
            model.write_bytes(b"weights")
            running_model = ReferenceFeatureStore(cache, "live-model", (model,))
            store = ReferenceFeatureStore(cache, "test-version")
            key = store.key("prompt", ref, model, "hello", "auto")
            with patch.dict(globals(), load_features=decode, save_features=lambda tensors: b"tensor"):
                store.write(key, values)
                reopened = ReferenceFeatureStore(cache, "test-version")
                self.assertEqual(reopened.read(key, ("prompt",)), values)
                key.write_bytes(b"broken")
                self.assertIsNone(reopened.read(key, ("prompt",)))
                reopened.write(key, values)
                self.assertEqual(reopened.read(key, ("prompt",)), values)
                changed_prompt = reopened.key("prompt", ref, model, "new prompt", "auto")
                self.assertNotEqual(changed_prompt, key)
                self.assertIsNone(reopened.read(changed_prompt, ("prompt",)))
                ref.write_bytes(b"second")
                changed_ref = reopened.key("prompt", ref, model, "hello", "auto")
                self.assertNotEqual(changed_ref, key)
                model.write_bytes(b"new weights")
                changed_model = reopened.key("prompt", ref, model, "hello", "auto")
                self.assertNotEqual(changed_model, changed_ref)
                self.assertIsNone(running_model.key("prompt", ref, model, "hello", "auto"))
                reopened.max_files = 2
                abandoned = cache / ".dsh-ref-interrupted.tmp"
                abandoned.touch()
                os.utime(abandoned, (1, 1))
                os.utime(key, (1, 1))
                reopened.write(changed_ref, values)
                reopened.write(changed_model, values)
                self.assertEqual(set(cache.glob("*.safetensors")), {changed_ref, changed_model})
                self.assertEqual(list(cache.glob("*.tmp")), [])

    def test_cuda_allocator_reuses_small_cache_with_device_headroom(self):
        mib = 1024 ** 2
        for kind, retain, free_mib, cached_mib, should_clear in [
            ("cpu", False, None, 0, True), ("cuda", False, 8192, 0, True),
            ("cuda", True, 8192, 400, False), ("cuda", True, 8192, 512, True),
            ("cuda", True, 2500, 400, True), ("cuda", True, None, 400, True),
        ]:
            with self.subTest(kind=kind, retain=retain, free_mib=free_mib, cached_mib=cached_mib):
                runtime = RuntimeTTS()
                runtime.tts_config = SimpleNamespace(device=SimpleNamespace(type=kind))
                runtime.always_load_sv = runtime.always_load_cnhubert = retain
                runtime.cleanup = Mock()
                cuda = Mock()
                cuda.memory_reserved.return_value = (600 + cached_mib) * mib
                cuda.memory_allocated.return_value = 600 * mib
                if free_mib is None:
                    cuda.mem_get_info.side_effect = RuntimeError("Memory info unavailable")
                else:
                    cuda.mem_get_info.return_value = (free_mib * mib, 11 * 1024 * mib)
                with patch.dict(globals(), torch=SimpleNamespace(cuda=cuda)):
                    runtime._empty_cache()
                self.assertEqual(runtime.cleanup.call_count, int(should_clear))
                if kind != "cuda" or not retain:
                    cuda.mem_get_info.assert_not_called()

    def test_reference_encoders_stay_loaded_only_with_enough_cuda_headroom(self):
        for kind, gib, expected in [("cpu", None, False), ("cuda", 3, False), ("cuda", 7, True),
                                    ("cuda", None, False)]:
            with self.subTest(kind=kind, gib=gib):
                device = SimpleNamespace(type=kind)
                engine = SimpleNamespace(tts_config=SimpleNamespace(device=device),
                                         always_load_sv=False, always_load_cnhubert=False)
                get_memory = Mock()
                if gib is None:
                    get_memory.side_effect = RuntimeError("Memory info unavailable")
                else:
                    get_memory.return_value = (gib * 1024 ** 3, 8 * 1024 ** 3)
                retain_reference_encoders(engine, SimpleNamespace(mem_get_info=get_memory))
                if kind == "cpu":
                    get_memory.assert_not_called()
                else:
                    get_memory.assert_called_once_with(device)
                self.assertEqual(engine.always_load_sv, expected)
                self.assertEqual(engine.always_load_cnhubert, expected)

    def test_maps_unsupported_chinese_detections_before_the_segmenter_drops_them(self):
        labels = {
            "河里那团暗影靠近岸边": "wuu", "我哋聽日一齊去飲茶": "yue",
            "靠近了": "zh", "Open Hall": "en", "まもなく": "ja", "안녕": "ko",
            "Bonjour": "fr", "unrelated": "wuu",
        }

        class Segmenter:
            _lang_classify = staticmethod(labels.__getitem__)
            _is_chinese = staticmethod(lambda value: any("\u4e00" <= char <= "\u9fff" for char in value))

        install_chinese_language_aliases(Segmenter)
        actual = {value: Segmenter._lang_classify(value) for value in labels}
        self.assertEqual(actual, {**labels, "河里那团暗影靠近岸边": "zh", "我哋聽日一齊去飲茶": "zh"})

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

    async def test_fused_references_batch_only_missing_paths_for_warmup_and_inference(self):
        with TemporaryDirectory() as root:
            paths = [str(Path(root, name + ".wav")) for name in ("a", "b", "c")]
            for path in paths:
                Path(path).touch()
            voice = dict(zip(paths, (0.2, 0.3, 0.5)))
            line = request(text="next", speaker=voice)
            for warmup_first in (False, True):
                with self.subTest(warmup=warmup_first):
                    engine = StubEngine()
                    engine.sovits_models = {"default": object()}
                    batches = []

                    def cache(*missing):
                        batches.append(missing)
                        engine.spk_audio_cache.update(dict.fromkeys(missing, "feature"))

                    engine.cache_spk_audio = cache
                    runtime = LiteInference(engine)
                    if warmup_first:
                        self.assertTrue(runtime.warmup(line))
                        self.assertEqual(engine.calls, [])
                    self.assertEqual([clip.index async for clip in runtime.stream(line, "reference")], [0])
                    self.assertEqual(engine.calls[0]["spk_audio_path"], voice)
                    self.assertEqual(batches, [tuple(paths)])
                    self.assertTrue(runtime.warmup(line))
                    self.assertEqual(batches, [tuple(paths)])
                    Path(paths[1]).write_bytes(b"updated" if warmup_first else b"edit")
                    self.assertEqual([clip.index async for clip in runtime.stream(line, "reference")], [0])
                    self.assertEqual(batches, [tuple(paths), (paths[1],)])

    def test_fused_reference_batch_restores_disk_hits_and_encodes_other_paths_together(self):
        with TemporaryDirectory() as root:
            paths = [str(Path(root, name + ".wav")) for name in ("a", "b", "c")]
            model = str(Path(root, "model.pth"))
            for path in [*paths, model]:
                Path(path).touch()
            engine = RuntimeTTS()
            engine.sovits_models = {model: object()}
            engine.tts_config = SimpleNamespace(device="cpu")
            engine.spk_audio_cache, engine.prompt_audio_cache = {}, {}
            store = engine.reference_features = ReferenceFeatureStore(root, "test")
            store.key("speaker", paths[0], model).write_bytes(b"cached")
            features = {key: SimpleNamespace(ndim=dims, numel=lambda: 1, is_floating_point=lambda: True,
                                              to=lambda device: "restored") for key, dims in (("ge", 3), ("sv_emb", 2))}
            with patch.dict(globals(), load_features=lambda data: features), patch.object(TTS, "cache_spk_audio", create=True) as encode:
                runtime = LiteInference(engine)
                runtime.prepare(request(speaker=dict.fromkeys(paths, 1)), "reference")
                encode.assert_called_once_with(*paths[1:], sovits_model=model)
                self.assertEqual(engine.spk_audio_cache[paths[0]]["ge"][model], "restored")

    async def test_mandarin_clauses_single_character_and_mixed_input(self):
        engine = StubEngine()
        runtime = LiteInference(engine)
        passage = "重庆的银行行长说，这条路很长，我们可以重新走一遍。"
        for text in [passage, "好。", "Hello！" + passage]:
            self.assertTrue([clip async for clip in runtime.stream(request(text=text), "reference")])
        self.assertEqual(engine.calls[0]["cut_minlen"], 5)
        self.assertEqual(engine.calls[0]["text_language"], "zh")
        self.assertEqual(engine.calls[0]["top_k"], 5)
        self.assertEqual("".join(item["text"] for item in engine.calls[:3]), passage)
        single, mixed = engine.calls[3:]
        self.assertTrue(single["whole_audio"])
        self.assertEqual(single["text"], "好。")
        self.assertEqual(single["text_language"], "zh")
        self.assertEqual(single["minimum_tokens"], 20)
        self.assertNotIn("cut_minlen", mixed)
        self.assertNotIn("temperature", mixed)

    async def test_only_missing_middle_clause_retries_and_cues_continue(self):
        engine = StubEngine()
        runtime = LiteInference(engine)
        parts = ["重庆的银航航掌说，", "这条路很常，", "我们可以重新走一遍。"]
        def decode(**options):
            engine.calls.append(options["text"])
            n = {2: 4, 4: 200}.get(len(engine.calls), 20)
            yield SimpleNamespace(audio_data=Samples([1] * n), samplerate=10,
                                  subtitles=[dict(text=options["text"], start_s=0, end_s=1)])
        engine.infer_stream = decode
        clips = [clip async for clip in runtime.stream(request("".join(parts)), "reference")]
        self.assertEqual(engine.calls, [parts[0], parts[1], parts[1], parts[2], parts[2]])
        self.assertEqual([clip.audio_len_s for clip in clips], [2, 4, 6])
        self.assertEqual([clip.subtitles[0]["start_s"] for clip in clips], [0, 2, 4])

    async def test_empty_clause_fails_after_one_retry(self):
        engine = StubEngine()
        def silent(**options):
            engine.calls.append(options["text"])
            yield SimpleNamespace(audio_data=Samples([0]), samplerate=10)
        engine.infer_stream = silent
        runtime = LiteInference(engine)
        with self.assertRaisesRegex(ValueError, "漏读"):
            async for _ in runtime.stream(request("路边停了一辆车，车上坐着一只猫。"), "reference"):
                self.fail("unexpected output")
        self.assertEqual(len(engine.calls), 2)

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
        actual = [clip.index async for clip in runtime.stream(request(text="林乔说："), "reference")]
        self.assertEqual(actual, [-2, 0])
        self.assertEqual(attempts, 2)
        self.assertEqual(engine.calls[0]["text"], "林乔说。")
        self.assertEqual(engine.calls[0]["stream_mode"], "sentence")
        self.assertFalse(engine.calls[0]["boost_first_chunk"])

    async def test_short_words_stream_first_and_recover_silence_with_the_same_voice(self):
        for text, spoken in [("雨伞", "雨伞。"), ("是吗？", "是吗？"), ("听到了", "听到了。")]:
            with self.subTest(text=text):
                engine = StubEngine()
                attempts = []

                def infer(**options):
                    attempts.append(options)
                    yield SimpleNamespace(index=len(attempts), audio_data=Samples([int(options.get("whole_audio", False))]))

                engine.infer_stream = infer
                engine.infer_short_clause = infer
                runtime = LiteInference(engine)
                req = request(text=text, noise=0.45, speaker="same-voice.wav")
                self.assertEqual([clip.index async for clip in runtime.stream(req, "reference")], [2])
                first, recovery = attempts
                self.assertEqual(first["text"], spoken if len(text) == 2 else text)
                self.assertEqual(first["stream_mode"], req.stream_mode)
                if len(text) == 2:
                    self.assertEqual(first["text_language"], "zh")
                self.assertEqual(recovery["text"], spoken)
                self.assertEqual(recovery["minimum_tokens"], 24)
                self.assertEqual(recovery["spk_audio_path"], "same-voice.wav")
                self.assertEqual(recovery["noise_scale"], 0.45)

    async def test_silent_mandarin_passage_retries_the_same_text_and_voice(self):
        # A single long clause retains the whole-audio recovery path.
        text = "林乔把门口已经熄灭的灯笼带回了房间。"
        engine = StubEngine()
        whole_calls = []

        def silent(**options):
            engine.calls.append(options)
            yield SimpleNamespace(index=-1, audio_data=Samples([0]))

        def whole(**options):
            whole_calls.append(options)
            yield SimpleNamespace(index=1, audio_data=Samples([1]))

        engine.infer_stream = silent
        engine.infer_short_clause = whole
        runtime = LiteInference(engine)
        actual = [clip.index async for clip in runtime.stream(request(text=text, speaker="same-voice.wav"), "reference")]
        self.assertEqual(actual, [1])
        self.assertEqual([call["text"] for call in engine.calls], [text, text, f"<zh>{text}</zh>"])
        self.assertEqual(whole_calls[0]["text"], text)
        self.assertEqual(whole_calls[0]["spk_audio_path"], "same-voice.wav")
        self.assertEqual(whole_calls[0]["text_language"], "zh")
        self.assertTrue(whole_calls[0]["whole_audio"])

        mixed = "雨停了，Lucy 接着说："
        actual = [clip.index async for clip in runtime.stream(request(text=mixed), "reference")]
        self.assertEqual(actual, [1])
        self.assertEqual([call["text"] for call in engine.calls[-2:]], [mixed, mixed])
        self.assertEqual(len(whole_calls), 2)
        self.assertEqual(whole_calls[1]["text"], mixed)
        self.assertEqual(whole_calls[1]["text_language"], "auto")

    async def test_silent_short_tag_recovers_with_longer_semantic_sequence(self):
        engine = StubEngine()
        attempts = []

        def infer(**options):
            attempts.append(options)
            yield SimpleNamespace(index=len(attempts), audio_data=Samples([int(options.get("minimum_tokens") == 48)]))

        engine.infer_stream = infer
        engine.infer_short_clause = infer
        runtime = LiteInference(engine)
        actual = [clip.index async for clip in runtime.stream(request(text="陆川回答：", noise=0.45), "reference")]
        self.assertEqual(actual, [8])
        self.assertEqual([attempt["minimum_tokens"] for attempt in attempts[-2:]], [44, 48])
        for attempt in attempts[-2:]:
            self.assertEqual(attempt["text"], "陆川回答。")
            self.assertEqual(attempt["spk_audio_path"], "speaker.wav")
            self.assertEqual(attempt["prompt_audio_text"], "reference")
            self.assertEqual(attempt["noise_scale"], 0.45)
            self.assertTrue(attempt["whole_audio"])
