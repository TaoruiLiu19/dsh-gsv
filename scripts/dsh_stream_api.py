"""GSV-TTS-Lite SSE service with bounded, cancellable inference."""
import os
import sys
import json
import base64
import asyncio
import logging
import time
import hmac
import math
import re
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from contextlib import aclosing, asynccontextmanager, closing, suppress
from hashlib import sha256
from importlib import import_module
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Dict, Optional, Union

os.environ['GSV_DISABLE_CUDA_GRAPH'] = '1'


def file_revision(path: str):
    try:
        info = os.stat(path)
        return info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_ino
    except OSError:
        return None


def mandarin_readings():
    return {
        "还款": "huán kuǎn", "还钱": "huán qián", "还贷": "huán dài",
        "还债": "huán zhài", "还书": "huán shū",
        "偿还": "cháng huán", "归还": "guī huán", "退还": "tuì huán",
        "数一数": "shǔ yī shǔ", "数一遍": "shǔ yī biàn",
        "一行行": "yī háng háng", "一行字": "yī háng zì",
        "几行字": "jǐ háng zì", "一行代码": "yī háng dài mǎ",
        "这行代码": "zhè háng dài mǎ", "几行代码": "jǐ háng dài mǎ",
        "几行文字": "jǐ háng wén zì", "一行文字": "yī háng wén zì",
        "第一行": "dì yī háng", "第二行": "dì èr háng", "每一行": "měi yī háng",
        "上一行": "shàng yī háng", "下一行": "xià yī háng", "另起一行": "lìng qǐ yī háng",
        "行首": "háng shǒu", "行尾": "háng wěi", "行号": "háng hào",
        "重试": "chóng shì", "长按": "cháng àn", "长文本": "cháng wén běn",
        "银行行长": "yín háng háng zhǎng",
    }


def prompt_reading_key(text):
    # The cached prompt includes phones and BERT features. Only invalidate
    # prompts affected by a new pronunciation, keeping other warm starts fast.
    matches = tuple((word, reading) for word, reading in mandarin_readings().items() if word in text)
    return (text, matches) if matches else text


def prompt_cache_label(path: str, text: str):
    revision = file_revision(path)
    if revision is not None:
        return sha256(repr((os.path.realpath(path), revision, prompt_reading_key(text))).encode("utf-8")).hexdigest()


def initial_prompt_uncached(directory, hint):
    if not directory or not hint:
        return False
    try:
        reference = json.loads(hint)
        if not isinstance(reference, list) or len(reference) != 2:
            return False
        path, text = reference
        if not isinstance(path, str) or not isinstance(text, str) or not text.strip():
            return False
        label = prompt_cache_label(path, text.strip())
        return bool(label and not any(file.is_file() for file in Path(directory).glob(f"{label}-*.safetensors")))
    except (OSError, ValueError, TypeError):
        return False


def preload_chinese_dictionaries():
    try:
        # These CPU-only imports and dictionary reads can overlap the PyTorch import.
        import jieba.posseg
        import pypinyin
        from py3langid import classify

        jieba.initialize()
        classify("你好。")
    except Exception as error:
        logging.getLogger("dsh_stream_api").debug("提前加载中文词典失败: %s", error)


def preload_transformers():
    try:
        # Overlap imports with engine startup. A cached prompt needs no encoder imports.
        hint = os.environ.pop("DSH_GSV_INITIAL_PROMPT", "")
        transformers = import_module("transformers")
        if version("gsv-tts-lite") == "0.4.7+dsh.1" and initial_prompt_uncached(
                os.environ.get("DSH_GSV_REFERENCE_CACHE"), hint):
            getattr(transformers, "Wav2Vec2FeatureExtractor")
            getattr(transformers, "HubertModel")
    except Exception as error:
        logging.getLogger("dsh_stream_api").debug("提前加载 Transformers 失败: %s", error)


def monitor_parent_pipe(verified, pipe_fd, windows=os.name == "nt"):
    """A managed worker must not outlive the private pipe held by DSH."""
    try:
        if windows:
            # A pending blocking read on this pipe can stall Windows DLL
            # initialization during torch import. Read only bytes known ready.
            import ctypes
            import msvcrt
            handle = ctypes.c_void_p(msvcrt.get_osfhandle(pipe_fd))
            available = ctypes.c_ulong()
        while True:
            if windows:
                if not ctypes.windll.kernel32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(available), None):
                    break
                if not available.value:
                    time.sleep(0.25)
                    continue
            data = os.read(pipe_fd, 1)
            if not data:
                break
            if data == b"1":
                verified.set()
    except OSError:
        pass
    # A crashed owner cannot drain a busy inference loop or finish startup.
    os._exit(0)


parent_verified = None
chinese_preload = None
if __name__ == "__main__":
    if os.environ.pop("DSH_GSV_PARENT_PIPE", "") == "1" and os.environ.get("DSH_GSV_ENGINE_TOKEN"):
        # Python -I ignores PYTHONUTF8. Keep the managed process log readable
        # on Windows even when the OS console defaults to the local code page.
        for channel in (sys.stdout, sys.stderr):
            if hasattr(channel, "reconfigure"):
                channel.reconfigure(encoding="utf-8", errors="backslashreplace")
        parent_verified = threading.Event()
        parent_pipe = os.dup(0)
        threading.Thread(target=monitor_parent_pipe, args=(parent_verified, parent_pipe), daemon=True).start()
    chinese_preload = threading.Thread(target=preload_chinese_dictionaries, daemon=True)
    chinese_preload.start()
    threading.Thread(target=preload_transformers, daemon=True).start()

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator
from gsv_tts import TTS
from gsv_tts.LangSegment import LangSegment
from safetensors import SafetensorError
from safetensors.torch import load as load_features, save as save_features
import torch

# Lite logs each requested phrase through the root INFO logger. Keep useful
# lifecycle diagnostics without copying messages into the persistent engine log.
logging.basicConfig(level=logging.WARNING)
logging.getLogger().setLevel(logging.WARNING)
logger = logging.getLogger("dsh_stream_api")
logger.setLevel(logging.INFO)

# 预热用的默认模型文件名（缺失时仅告警，不影响启动）
DEFAULT_GPT_CKPT = "s1v3.ckpt"
DEFAULT_SOVITS_PTH = "s2Gv2ProPlus.pth"
EXAMPLE_SPEAKER = "laffey.mp3"
EXAMPLE_PROMPT = "AnAn.ogg"

tts: Optional[TTS] = None
models_dir_global: Optional[Path] = None
run_startup_trial = True
startup = {"device": "", "cudaAvailable": False, "cudaVersion": "", "trial": "pending", "trialMessage": ""}


class VoiceReference(BaseModel):
    # 单路径，或多说话人融合 {参考音频路径: 权重}（引擎 spk_audio_path 原生支持 str | dict）
    speaker_audio: Union[str, Dict[str, float]]
    prompt_audio: str
    prompt_text: str = ""

    @field_validator("speaker_audio")
    @classmethod
    def _validate_speaker_audio(cls, value):
        if isinstance(value, dict):
            if not value:
                raise ValueError("speaker_audio 融合对象不能为空")
            for path, weight in value.items():
                if not isinstance(path, str) or not path.strip():
                    raise ValueError("speaker_audio 融合音频路径不能为空")
                if not isinstance(weight, (int, float)) or not math.isfinite(weight) or weight <= 0:
                    raise ValueError(f"speaker_audio 融合权重必须为正数：{path}")
        return value


class StreamRequest(VoiceReference):
    text: str
    speed: float = 1.0
    # 只有显式传入才下发给引擎；None 时保持引擎自己的默认值
    noise_scale: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    stream_chunk: int = 25
    boost_first_chunk: bool = True
    stream_mode: str = "token"
    return_subtitles: bool = False
    force_mandarin: bool = False


class ReferenceFeatureStore:
    """Bounded local tensor files. A miss or invalid file falls back to normal inference."""

    max_size = 2 * 1024 ** 2
    max_files = 32

    def __init__(self, directory, signature, model_files=()):
        self.directory = Path(directory)
        self.signature = signature
        self.model_revisions = tuple((str(path), file_revision(path)) for path in model_files)

    def key(self, kind, reference, model, *options):
        audio_revision = file_revision(reference)
        model_revision = file_revision(model) if model else None
        if (audio_revision is None or model_revision is None
                or any(file_revision(path) != revision for path, revision in self.model_revisions)):
            return None
        identity = (self.signature, self.model_revisions, kind, os.path.realpath(model), model_revision,
                    os.path.realpath(reference), audio_revision, options)
        return self.directory / (sha256(repr(identity).encode("utf-8")).hexdigest() + ".safetensors")

    def read(self, key, fields, fallback=None):
        if key is None:
            return None
        candidates = (key, fallback) if fallback is not None and fallback != key else (key,)
        for path in candidates:
            try:
                with path.open("rb") as source:
                    data = source.read(self.max_size + 1)
                if len(data) <= self.max_size:
                    values = load_features(data)
                    if set(values) == set(fields) and all(value.numel() for value in values.values()):
                        if path != key:
                            with suppress(OSError):
                                path.replace(key)
                        return values
            except (OSError, RuntimeError, ValueError, SafetensorError):
                pass
        return None

    def write(self, key, values):
        if key is None:
            return
        temporary = None
        try:
            size = sum(value.numel() * value.element_size() for value in values.values())
            if size > self.max_size:
                return
            data = save_features({name: value.detach().cpu().contiguous() for name, value in values.items()})
            if len(data) > self.max_size:
                return
            self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            with NamedTemporaryFile(dir=self.directory, prefix=".dsh-ref-", suffix=".tmp", delete=False) as destination:
                temporary = Path(destination.name)
                destination.write(data)
            os.replace(temporary, key)
            self.prune()
        except (OSError, RuntimeError, ValueError, SafetensorError):
            pass
        finally:
            if temporary is not None:
                with suppress(OSError):
                    temporary.unlink(missing_ok=True)

    def prune(self):
        entries = []
        for path in self.directory.glob("*.safetensors"):
            if not re.fullmatch(r"(?:[a-f0-9]{64}-)?[a-f0-9]{64}", path.stem):
                continue
            with suppress(OSError):
                entries.append((path.stat().st_mtime_ns, path))
        for _, path in sorted(entries)[:-self.max_files]:
            with suppress(OSError):
                path.unlink(missing_ok=True)
        for path in self.directory.glob(".dsh-ref-*.tmp"):
            with suppress(OSError):
                if time.time() - path.stat().st_mtime > 3600:
                    path.unlink(missing_ok=True)


class LiteInference:
    """Keep model access exclusive and stop generating as soon as the consumer closes."""

    def __init__(self, engine):
        self.engine = engine
        self.lock = threading.Lock()
        self.speakers = OrderedDict()
        self.prompts = OrderedDict()

    @staticmethod
    def refresh(cache, revisions, path, revision):
        if path not in revisions or revisions[path] != revision:
            cache.pop(path, None)
            revisions[path] = revision
        revisions.move_to_end(path)
        if len(revisions) > 32:
            removed, _ = revisions.popitem(last=False)
            cache.pop(removed, None)

    def prepare(self, request, prompt_text):
        speaker, prompt = request.speaker_audio, request.prompt_audio
        paths = speaker if isinstance(speaker, dict) else (speaker,)
        for path in paths:
            self.refresh(self.engine.spk_audio_cache, self.speakers, path, file_revision(path))
        self.refresh(self.engine.prompt_audio_cache, self.prompts, prompt, (file_revision(prompt), prompt_text))
        # Lite can unload the speaker encoder after every call. Batch uncached mix inputs
        # once, leaving the original path/weight map for Lite to combine during inference.
        if len(paths) > 1 and getattr(self.engine, "sovits_models", None):
            missing = [path for path in paths if path not in self.engine.spk_audio_cache]
            if missing:
                self.engine.cache_spk_audio(*missing)
        return paths

    def warmup(self, request):
        if not self.lock.acquire(blocking=False):
            return False
        try:
            prompt_text = request.prompt_text.strip()
            paths = self.prepare(request, prompt_text)
            for path in paths:
                if path not in self.engine.spk_audio_cache:
                    self.engine.cache_spk_audio(path)
            if request.prompt_audio not in self.engine.prompt_audio_cache:
                self.engine.cache_prompt_audio(request.prompt_audio, prompt_text)
            return request.prompt_audio in self.engine.prompt_audio_cache and all(
                path in self.engine.spk_audio_cache for path in paths
            )
        finally:
            self.lock.release()

    @staticmethod
    def mandarin_clauses(text):
        # Preserve punctuation and join fragments too short for stable decoding.
        parts, pending = [], ""
        for phrase in re.split(r"(?<=[，。！？：；、…])(?=[^”’。！？…])|(?<=[”’])", text):
            pending += phrase
            if len(re.findall(r"[\u3400-\u9fff]", pending)) >= 5:
                parts.append(pending)
                pending = ""
        if not parts:
            return [text]
        parts[-1] += pending
        return parts

    def checked_clauses(self, clauses, stopped, **options):
        # Lite can emit only its trailing pause for a middle clause. Validate
        # before sending anything from that clause and keep earlier speech.
        elapsed = 0.0
        def release(held, offset):
            nonlocal elapsed
            for chunk in held:
                elapsed += len(chunk.audio_data) / chunk.samplerate
                chunk.audio_len_s = elapsed
                if options["return_subtitles"]:
                    chunk.subtitles = [dict(cue, start_s=cue["start_s"] + offset,
                        end_s=None if cue["end_s"] is None else cue["end_s"] + offset)
                        for cue in chunk.subtitles]
                yield chunk

        for clause in clauses:
            if stopped.is_set():
                return
            count = len(re.findall(r"[\u3400-\u9fff]", clause))
            minimum = min(3.5, count / (9 * max(0.5, options["speed"])))
            # A stalled decoder can return many seconds of breathing after
            # only a word or two. Bound buffering to one short clause.
            maximum = min(24, 1.2 + count * 0.85 / max(0.5, options["speed"])) if count <= 24 else None
            offset = elapsed
            for retry in (False, True):
                args = {**options, "text": clause, "is_cut_text": False}
                if retry:
                    args.update(minimum_tokens=24, stream_mode="sentence", boost_first_chunk=False,
                                temperature=1.0, top_k=8)
                infer = self.engine.infer_short_clause if retry else self.engine.infer_stream
                held = []
                duration = 0.0
                ready = False
                with closing(infer(**args)) as clips:
                    for clip in clips:
                        if stopped.is_set():
                            return
                        samples = clip.audio_data
                        if not len(samples) or not samples.any():
                            continue
                        duration += len(samples) / clip.samplerate
                        if maximum and duration > maximum:
                            break
                        held.append(clip)
                        if maximum:
                            continue
                        # Exclude Lite's fixed end pause from the speech budget.
                        if not ready and duration < minimum + 0.4:
                            continue
                        ready = True
                        yield from release(held, offset)
                        held.clear()
                if maximum and minimum + 0.4 <= duration <= maximum:
                    ready = True
                    yield from release(held, offset)
                if ready:
                    break
            else:
                raise ValueError("GSV 中文分句音频时长异常，重试后仍可能漏读。请检查提示音或调整断句。")

    async def stream(self, request, prompt_text):
        loop = asyncio.get_running_loop()
        stopped = threading.Event()
        queue = asyncio.Queue(maxsize=1)

        def send(kind, value=None):
            if stopped.is_set():
                return False
            put = asyncio.run_coroutine_threadsafe(queue.put((kind, value)), loop)
            while not stopped.is_set():
                try:
                    put.result(timeout=0.05)
                    return True
                except FutureTimeout:
                    continue
            put.cancel()
            return False

        def produce():
            while not stopped.is_set():
                if self.lock.acquire(timeout=0.05):
                    break
            else:
                return
            try:
                if stopped.is_set():
                    return
                self.prepare(request, prompt_text)
                tagged = request.force_mandarin and "<" not in request.text and ">" not in request.text
                options = dict(
                    spk_audio_path=request.speaker_audio, prompt_audio_path=request.prompt_audio,
                    prompt_audio_text=prompt_text, text=f"<zh>{request.text}</zh>" if tagged else request.text,
                    speed=request.speed,
                    stream_mode=request.stream_mode, stream_chunk=request.stream_chunk,
                    boost_first_chunk=request.boost_first_chunk,
                    return_subtitles=request.return_subtitles, debug=False,
                    **({} if request.noise_scale is None else {"noise_scale": request.noise_scale}),
                    **({"cut_minlen": len(request.text) * 2 + 16} if tagged else {}),
                )
                clauses = []
                # Use natural Mandarin clause boundaries and reduce random skips
                # on slow or expressive references. Leave multilingual inputs alone.
                if (re.fullmatch(r"[\u3400-\u9fff，。！？：；、…“”‘’\s]+", request.text)
                        and len(re.findall(r"[\u3400-\u9fff]", request.text)) >= 12):
                    options.update(top_k=5, temperature=0.8)
                    if not tagged:
                        options.update(text_language="zh", cut_minlen=5)
                        clauses = self.mandarin_clauses(request.text)
                # Very short speech tags can yield only a pause in token mode.
                # On an empty attempt, retry the same words with whole-sentence decoding.
                fallback = {**options, "stream_mode": "sentence", "boost_first_chunk": False}
                short_tag = request.text.rstrip()
                short_chinese = re.fullmatch(r"([\u3400-\u9fff]{2,6})[：:。！？!?]?", short_tag)
                short_passage = len(short_tag) <= 80 and re.search(r"[\u3400-\u9fff]", short_tag)
                chinese_passage = short_passage and re.fullmatch(r"[\u3400-\u9fff\d\W]+", short_tag)
                attempts = [(self.engine.infer_stream, options), (self.engine.infer_stream, fallback)]
                if short_passage:
                    whole_clause = {
                        key: options[key] for key in ("spk_audio_path", "prompt_audio_path", "prompt_audio_text",
                                                      "speed", "return_subtitles", "noise_scale") if key in options
                    }
                if re.fullmatch(r"[\u3400-\u9fff][。！？!?]?", short_tag):
                    # A lone Han character lacks language context. Prefer Mandarin
                    # sentence decoding before falling back to the default stream.
                    attempts.insert(0, (self.engine.infer_short_clause, {
                        **whole_clause, "text": short_tag, "text_language": "zh", "whole_audio": True,
                        "minimum_tokens": 20, "top_k": 8, "temperature": 1.0,
                    }))
                if short_chinese:
                    spoken = short_chinese[1] + "。"
                    fallback["text"] = f"<zh>{spoken}</zh>" if tagged else spoken
                    mandarin_clause = {**whole_clause, "text": spoken, "text_language": "zh", "whole_audio": True}
                    # Two bare characters lack language context. Keep token streaming
                    # for first audio, then recover a silent word before slower retries.
                    if not tagged and len(short_tag) == 2:
                        options.update(text=spoken, text_language="zh")
                    whole_word = (self.engine.infer_short_clause, {
                        **mandarin_clause, "text": short_tag if short_tag[-1] in "。！？!?" else spoken,
                        "minimum_tokens": 24,
                    })
                    attempts.extend([
                        (self.engine.infer_short_clause, {**fallback, "text": f"<zh>{spoken}</zh>",
                                                         "cut_minlen": len(spoken) * 2 + 16, "minimum_tokens": 24}),
                        (self.engine.infer_short_clause, {**fallback, "text": spoken, "minimum_tokens": 32}),
                    ])
                    if len(short_chinese[1]) <= 3 and not short_tag.endswith(("：", ":")):
                        attempts.insert(1, whole_word)
                    else:
                        attempts.append(whole_word)
                    attempts.extend([
                        (self.engine.infer_short_clause, {**mandarin_clause,
                            "text": short_chinese[1] + "，", "minimum_tokens": 28, "temperature": 1.1,
                        }),
                        # A longer semantic sequence can recover speech even when both sentence attempts were silent.
                        (self.engine.infer_short_clause, {**mandarin_clause,
                            "minimum_tokens": 44, "temperature": 0.9, "top_k": 8,
                        }),
                        (self.engine.infer_short_clause, {**mandarin_clause,
                            "minimum_tokens": 48, "repetition_penalty": 1.6,
                        }),
                    ])
                elif chinese_passage:
                    if not tagged:
                        attempts.append((self.engine.infer_stream, {
                            **fallback, "text": f"<zh>{request.text}</zh>", "cut_minlen": len(request.text) * 2 + 16,
                        }))
                if short_passage and not short_chinese:
                    sentence = {**whole_clause, "text": request.text, "text_language": "zh" if chinese_passage else "auto",
                                "minimum_tokens": 24, "whole_audio": True}
                    attempts.extend([
                        (self.engine.infer_short_clause, sentence),
                        (self.engine.infer_short_clause, {**sentence, "minimum_tokens": 28, "temperature": 1.1}),
                    ])
                if len(clauses) > 1:
                    attempts = [(self.checked_clauses, dict(options, clauses=clauses, stopped=stopped))]
                for infer, attempt in attempts:
                    started = False
                    leading = []
                    with closing(infer(**attempt)) as clips:
                        while not stopped.is_set():
                            clip = next(clips, None)
                            if clip is None:
                                break
                            if not len(clip.audio_data):
                                continue
                            if not started and not clip.audio_data.any():
                                if len(leading) < 2:
                                    leading.append(clip)
                                continue
                            started = True
                            for silence in leading:
                                if not send("audio", silence):
                                    return
                            leading.clear()
                            if not send("audio", clip):
                                return
                    if started or stopped.is_set():
                        return
            except Exception as error:
                send("error", error)
            finally:
                self.lock.release()
                send("done")

        loop.run_in_executor(None, produce)
        try:
            while True:
                kind, value = await queue.get()
                if kind == "done":
                    return
                if kind == "error":
                    raise value
                yield value
        finally:
            stopped.set()


inference: Optional[LiteInference] = None


def example_audio(models_dir: Path):
    for examples in (Path.cwd() / "examples", models_dir.parent / "examples"):
        speaker, prompt = examples / EXAMPLE_SPEAKER, examples / EXAMPLE_PROMPT
        if speaker.is_file() and prompt.is_file():
            return str(speaker), str(prompt)
    return "", ""


def install_mandarin_readings(tokenizer, pinyin):
    """Keep characters intact for the text encoder, captions and prompt alignment.

    Only set readings for complete words. Never replace bare 还/数/行: they
    have different readings in 还好, 数字 and 行走. Use the segmenter chosen
    by Lite, which may be jieba_fast rather than the default jieba.
    """
    words = mandarin_readings()
    pinyin.load_phrases_dict({word: [[tone] for tone in syllables.split()]
                              for word, syllables in words.items()})
    for word in words:
        # The two 行 syllables belong to different parts of a phrase, not a
        # reduplicated noun. Lite de-stresses adjacent identical noun syllables.
        tag = {"一行行": "m", "银行行长": "l"}.get(word)
        tokenizer.add_word(word, freq=500, tag=tag)


def install_chinese_language_aliases(segmenter):
    # The detector can label Mandarin clauses wuu/yue, which Lite's segmenter drops.
    classify = segmenter._lang_classify

    def classify_with_aliases(text):
        language = classify(text)
        if language in ("wuu", "yue") and segmenter._is_chinese(text):
            return "zh"
        return language

    segmenter._lang_classify = staticmethod(classify_with_aliases)


install_chinese_language_aliases(LangSegment)


def retain_reference_encoders(engine, cuda):
    device = engine.tts_config.device
    if device.type != "cuda":
        return
    try:
        free_bytes, _ = cuda.mem_get_info(device)
    except (RuntimeError, ValueError):
        return
    # Leave headroom for inference and other GPU apps after the primary weights are loaded.
    retain = free_bytes >= 4 * 1024 ** 3
    engine.always_load_sv = retain
    engine.always_load_cnhubert = retain


def preload_primary_models(engine, directory, cuda):
    candidates = (
        ("GPT", getattr(engine, "load_gpt_model", None), directory / DEFAULT_GPT_CKPT),
        ("SoVITS", getattr(engine, "load_sovits_model", None), directory / DEFAULT_SOVITS_PTH),
    )
    models = [model for model in candidates if callable(model[1]) and model[2].is_file() and model[2].stat().st_size > 0]

    def load(model):
        _, loader, path = model
        try:
            loader(str(path))
        except Exception as error:
            return str(error)

    device = engine.tts_config.device
    enough_memory = False
    if len(models) == 2 and device.type == "cuda" and (os.cpu_count() or 1) >= 4:
        try:
            available, _ = cuda.mem_get_info(device)
            enough_memory = available >= 4 * 1024 ** 3
        except (RuntimeError, ValueError):
            pass
    if enough_memory:
        # Each loader builds a separate model. Retry only failed loads once both attempts have finished.
        with ThreadPoolExecutor(max_workers=2) as workers:
            models = [model for model, error in zip(models, workers.map(load, models)) if error is not None]

    for model in models:
        error = load(model)
        if error is not None:
            logger.warning("预加载 %s 失败，%s", model[0], error)


class RuntimeTTS(TTS):
    reference_features = None

    def infer_stream(self, *args, **options):
        try:
            yield from super().infer_stream(*args, **options)
        finally:
            # Lite clears this crossfade only after the last yield of a sentence.
            # A cancelled stream must not blend its tail into the next speaker.
            for model in self.sovits_models.values():
                encoder = getattr(getattr(model, "vq_model", None), "enc_p", None)
                if getattr(encoder, "y_overlap", None) is not None:
                    encoder.y_overlap = None

    def infer_short_clause(self, minimum_tokens, whole_audio=False, **options):
        def generate():
            if whole_audio:
                try:
                    yield self.infer(**options)
                except ValueError as error:
                    # Lite normalizes the trimmed waveform, which can still be empty on an unsuccessful retry.
                    if "zero-size array to reduction operation maximum" not in str(error):
                        raise
            else:
                yield from self.infer_stream(**options)

        gpt = next(iter(self.gpt_models.values()), None)
        if gpt is None:
            yield from generate()
            return
        decoder = gpt.t2s_model
        method = "infer" if whole_audio else "infer_stream"
        original = getattr(decoder, method)
        own_method = method in vars(decoder)

        def decode_with_minimum(*args, **kwargs):
            return original(*args, **{**kwargs, "initial_suppression_steps": minimum_tokens})

        # Lite serializes inference under its worker lock. Restore the default even when the client cancels.
        setattr(decoder, method, decode_with_minimum)
        try:
            with closing(generate()) as clips:
                yield from clips
        finally:
            if own_method:
                setattr(decoder, method, original)
            else:
                delattr(decoder, method)

    def _find_head_threshold_offsets(self, audio, threshold=0.02, frame_length=512, hop_length=256,
                                     search_len=64000, margin=3200):
        if audio.numel() < frame_length:
            return audio.numel()
        offset = super()._find_head_threshold_offsets(audio, threshold, frame_length, hop_length, search_len, margin)
        if offset > 0:
            # A loud word later in the clip can hide a quieter opening from the fixed RMS threshold.
            peak = audio[:search_len].abs().max().item()
            if peak >= 0.004:
                quiet_threshold = max(0.001, min(0.002, peak * 0.04))
                offset = min(offset, super()._find_head_threshold_offsets(
                    audio, quiet_threshold, frame_length, hop_length, search_len, margin))
        return offset

    def enable_reference_cache(self, directory):
        try:
            lite_version = version("gsv-tts-lite")
            # This patch changes import timing only, so the saved reference tensors are compatible.
            if lite_version == "0.4.7+dsh.1":
                lite_version = "0.4.7"
            packages = (lite_version, *(version(name) for name in ("transformers", "pypinyin", "pyopenjtalk-plus")))
        except PackageNotFoundError:
            return
        hubert = self.cnhubert_path
        model_files = (self.default_sovits_path, self.sv_path, hubert / "config.json", hubert / "preprocessor_config.json",
                       hubert / "pytorch_model.bin", hubert / "model.safetensors")
        signature = ("dsh-reference-v1", packages, str(torch.__version__), str(torch.version.cuda),
                     str(self.tts_config.device), str(self.tts_config.dtype))
        self.reference_features = ReferenceFeatureStore(directory, signature, model_files)

    def cache_spk_audio(self, *paths, sovits_model=None):
        store = self.reference_features
        model = sovits_model or next(iter(self.sovits_models), None)
        if store is None or model is None:
            return super().cache_spk_audio(*paths, sovits_model=sovits_model)
        pending = {}
        for path in paths:
            key = store.key("speaker", path, model)
            entry = self.spk_audio_cache.get(path)
            values = store.read(key, ("ge", "sv_emb")) if entry is None else None
            if (values and values["ge"].ndim == 3 and values["sv_emb"].ndim == 2
                    and values["ge"].is_floating_point() and values["sv_emb"].is_floating_point()):
                device = self.tts_config.device
                self.spk_audio_cache[path] = {"ge": {model: values["ge"].to(device)}, "sv_emb": values["sv_emb"].to(device)}
                logger.info("已复用本地音色特征")
            elif entry is None or model not in entry["ge"]:
                pending[path] = key
        if pending:
            super().cache_spk_audio(*pending, sovits_model=model)
            for path, key in pending.items():
                entry = self.spk_audio_cache.get(path)
                if entry and model in entry["ge"]:
                    store.write(key, {"ge": entry["ge"][model], "sv_emb": entry["sv_emb"]})

    def cache_prompt_audio(self, prompt_audio_paths, prompt_audio_texts, prompt_language="auto"):
        store = self.reference_features
        path, text = prompt_audio_paths, prompt_audio_texts
        if store is None or not isinstance(path, str) or not isinstance(text, str):
            return super().cache_prompt_audio(path, text, prompt_language)
        model = next(iter(self.sovits_models), None)
        previous_key = store.key("prompt", path, model, prompt_reading_key(text), prompt_language)
        label = prompt_cache_label(path, text) if previous_key and prompt_language == "auto" else None
        key = previous_key.with_name(f"{label}-{previous_key.name}") if label else previous_key
        values = store.read(key, ("prompt", "phones1", "bert1"), fallback=previous_key)
        if (values and values["prompt"].ndim == 2 and values["prompt"].dtype == torch.int64
                and values["phones1"].ndim == 1 and values["phones1"].dtype == torch.int64
                and values["bert1"].is_floating_point() and values["bert1"].shape == (len(values["phones1"]), 1024)):
            device = self.tts_config.device
            self.prompt_audio_cache[path] = {"prompt": values["prompt"].to(device),
                                            "phones1": values["phones1"].tolist(), "bert1": values["bert1"].to(device)}
            logger.info("已复用本地提示音频特征")
            return
        super().cache_prompt_audio(path, text, prompt_language)
        entry = self.prompt_audio_cache.get(path)
        if entry and key is not None:
            store.write(key, {**entry, "phones1": torch.tensor(entry["phones1"], dtype=torch.int64)})

    def _empty_cache(self):
        device = self.tts_config.device
        if device.type == "cuda" and self.always_load_sv and self.always_load_cnhubert:
            try:
                free_bytes, _ = torch.cuda.mem_get_info(device)
                cached_bytes = torch.cuda.memory_reserved(device) - torch.cuda.memory_allocated(device)
                # Reuse the CUDA allocator's spare blocks between clips, with a limit on unused memory.
                if free_bytes >= 3 * 1024 ** 3 and cached_bytes < 512 * 1024 ** 2:
                    return
            except (RuntimeError, ValueError):
                pass
        super()._empty_cache()


@asynccontextmanager
async def lifespan(_: FastAPI):
    global tts, inference
    logger.info("正在加载 TTS 模型...")
    # This service runs one inference at a time. Keep every single-request sequence length.
    tts = RuntimeTTS(
        models_dir=models_dir_global,
        # Long reference prompts plus text can exceed 1024 tokens. Keep one
        # larger bucket so the static KV cache does not reject valid requests.
        gpt_cache=[(1, 512), (1, 768), (1, 1024), (1, 2048)],
        sovits_cache=[50],
    )
    if tts.tts_config.device.type == "cpu":
        # CPU attention processes the padded length of each bucket on every decoded token.
        tts.tts_config.gpt_cache = [(1, 128), (1, 256), *tts.tts_config.gpt_cache]
    if directory := os.environ.get("DSH_GSV_REFERENCE_CACHE"):
        tts.enable_reference_cache(directory)
    inference = LiteInference(tts)
    startup.update(device=str(tts.tts_config.device), cudaAvailable=torch.cuda.is_available(),
                   cudaVersion=torch.version.cuda or "", trial="pending", trialMessage="")
    def _preload():
        preload_primary_models(tts, models_dir_global, torch.cuda)
        retain_reference_encoders(tts, torch.cuda)
        if chinese_preload is not None:
            chinese_preload.join()
        try:
            # Load after Lite chooses jieba or jieba_fast and before any trial,
            # prompt warmup or user inference can touch these dictionaries.
            chinese = import_module("gsv_tts.GPT_SoVITS.G2P.Chinese.chinese")
            install_mandarin_readings(chinese.jieba, import_module("pypinyin"))
        except (ImportError, AttributeError) as error:
            logger.warning("未能加载补充发音词典，将使用引擎默认读音: %s", error)
        # Only installation checks and direct runs synthesize a test line.
        if not run_startup_trial:
            return
        example_spk, example_prompt = example_audio(models_dir_global)
        if not (example_spk and example_prompt):
            return
        try:
            clip = tts.infer(
                spk_audio_path=example_spk, prompt_audio_path=example_prompt,
                prompt_audio_text="ちが……ちがう。レイア、貴様は間違っている。",
                prompt_language="ja", text="你好。",
            )
            if clip is None or not len(clip.audio_data):
                raise RuntimeError("试音未返回采样数据")
            startup.update(trial="passed", trialMessage="")
        except Exception as error:
            startup.update(trial="failed", trialMessage=str(error)[:200])
            logger.warning("推理预热失败: %s", error)

    await asyncio.to_thread(_preload)
    logger.info("TTS 模型加载完成，推理设备 %s", tts.tts_config.device)
    try:
        yield
    finally:
        logger.info("TTS 服务关闭")


app = FastAPI(title="DSH-GSV-TTS Stream API", lifespan=lifespan)

engine_token = os.environ.get("DSH_GSV_ENGINE_TOKEN", "")


@app.middleware("http")
async def authorize(request: Request, call_next):
    if engine_token and not hmac.compare_digest(
        request.headers.get("authorization", "").encode(), f"Bearer {engine_token}".encode()
    ):
        return JSONResponse({"detail": "Unauthorized"}, status_code=401)
    if request.headers.get("origin"):
        return JSONResponse({"detail": "Browser origins are not accepted"}, status_code=403)
    return await call_next(request)


def _transcribe_prompt(tts_obj, audio_path: str) -> Optional[str]:
    """对提示音频做 ASR 转写。能力探测：gsv_tts 可能以不同名字/签名暴露。

    返回转写文本；引擎不支持 ASR 时返回 None（由调用方给出明确错误）。
    """
    candidates = [
        getattr(tts_obj, "asr", None),
        getattr(tts_obj, "recognize", None),
        getattr(tts_obj, "transcribe", None),
    ]
    for fn in candidates:
        if not callable(fn):
            continue
        try:
            result = fn(audio_path)
            if isinstance(result, (list, tuple)) and result:
                result = result[0]
            if isinstance(result, dict):
                result = result.get("text") or result.get("transcript") or result.get("result")
            if isinstance(result, str) and result.strip():
                return result.strip()
        except Exception as e:
            logger.warning(f"ASR 尝试失败（{getattr(fn, '__name__', '?')}）: {e}")
    return None


_ASR_CACHE: dict[str, str] = {}


def _transcribe_prompt_cached(tts_obj, audio_path: str) -> Optional[str]:
    """ASR 结果按（路径, mtime, size）缓存，避免同一提示音频每次请求都转写。"""
    try:
        st = os.stat(audio_path)
        key = f"{audio_path}:{st.st_mtime_ns}:{st.st_size}"
    except OSError:
        key = audio_path
    if key in _ASR_CACHE:
        return _ASR_CACHE[key]
    text = _transcribe_prompt(tts_obj, audio_path)
    if text:
        _ASR_CACHE[key] = text
    return text


@app.post("/warmup")
async def warmup(request: VoiceReference):
    """Cache voice features when the model is idle."""
    if inference is None:
        raise HTTPException(status_code=503, detail="TTS 模型未加载")
    if not request.prompt_text.strip():
        return {"ok": False, "message": "prompt_text 为空，跳过预热（避免触发 ASR）"}

    begin = time.perf_counter()
    ready = await asyncio.to_thread(inference.warmup, request)
    return {"ok": ready, "ms": round((time.perf_counter() - begin) * 1000)}


@app.get("/")
async def root():
    return {"message": "DSH-GSV-TTS Stream API",
            "diagnostics": {**startup, "busy": inference is not None and inference.lock.locked()},
            "endpoints": {"/tts/stream": "POST 真流式 SSE", "/warmup": "POST 音色预热"}}


@app.post("/tts/stream")
async def tts_stream(request: StreamRequest):
    """Yield PCM chunks as they become available."""
    if inference is None:
        raise HTTPException(status_code=503, detail="TTS 模型未加载")
    prompt_text = request.prompt_text.strip()
    if not prompt_text:
        # 留空时尝试 ASR 自动转写（能力探测）
        try:
            prompt_text = await asyncio.to_thread(_transcribe_prompt_cached, tts, request.prompt_audio)
        except Exception as e:
            logger.warning(f"ASR 调用异常: {e}")
            prompt_text = None
        if not prompt_text:
            raise HTTPException(
                status_code=400,
                detail="prompt_text 不能为空，且当前引擎不支持 ASR 自动转写（请在音色预设中填写 promptText）",
            )
        logger.info("已生成提示音频转写")

    async def generate():
        try:
            total_samples = 0
            sample_rate = 32000
            chunk_count = 0
            prev_duration = 0.0
            chunk_idx = 0
            clips = inference.stream(request, prompt_text)
            async with aclosing(clips):
                async for clip in clips:
                    if startup["trial"] != "passed" and clip.audio_data.any():
                        startup.update(trial="passed", trialMessage="")
                    audio_bytes = clip.audio_data.tobytes()
                    audio_b64 = base64.b64encode(audio_bytes).decode('utf-8')
                    sample_rate = int(clip.samplerate)
                    # audio_len_s 是累计值，逐块差值才是本块时长。
                    cumulative = float(getattr(clip, "audio_len_s", 0.0) or 0.0)
                    chunk_duration = max(cumulative - prev_duration, 0.0)
                    prev_duration = cumulative
                    total_samples += len(clip.audio_data)
                    chunk_count += 1

                    chunk_data = {
                        "audio": audio_b64,
                        "sample_rate": sample_rate,
                        "duration": round(chunk_duration, 4),
                        "chunk_idx": chunk_idx,
                        "subtitles": [
                            {"text": cue["text"], "start_s": float(cue["start_s"]), "end_s": float(cue["end_s"])}
                            for cue in clip.subtitles if cue.get("end_s") is not None
                        ] if request.return_subtitles else [],
                    }
                    chunk_idx += 1
                    yield f"event: audio\ndata: {json.dumps(chunk_data, ensure_ascii=False)}\n\n"

            if startup["trial"] == "pending":
                startup.update(trial="failed", trialMessage="首次语音合成未返回有效音频")
            if chunk_count == 0:
                yield f"event: error\ndata: {json.dumps({'error': '未收到任何音频块'}, ensure_ascii=False)}\n\n"
                return
            yield f"event: done\ndata: {json.dumps({'total_duration': round(total_samples / sample_rate, 3)}, ensure_ascii=False)}\n\n"

        except Exception as e:
            if startup["trial"] == "pending":
                startup.update(trial="failed", trialMessage="首次语音合成失败")
            logger.error("流式推理错误: %s", type(e).__name__)
            yield f"event: error\ndata: {json.dumps({'error': str(e)}, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


if __name__ == "__main__":
    import argparse
    import uvicorn
    parser = argparse.ArgumentParser()
    parser.add_argument("--models_dir", type=str, default="models")
    parser.add_argument("-p", "--port", type=int, default=9880)
    parser.add_argument("--skip-startup-trial", action="store_true")
    parser.add_argument("--wait-for-model-verification", action="store_true")
    args = parser.parse_args()
    if args.wait_for_model_verification:
        if parent_verified is not None:
            parent_verified.wait()
        elif sys.stdin.buffer.read(1) != b"1":
            raise SystemExit("未收到模型校验结果")
    models_dir_global = Path(args.models_dir).resolve()
    run_startup_trial = not args.skip_startup_trial

    class EngineServer(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets=sockets)
            if self.started and engine_token:
                print("\nDSH_GSV_READY", flush=True)

    EngineServer(uvicorn.Config(app, host="127.0.0.1", port=args.port)).run()
