"""GSV-TTS-Lite SSE service with bounded, cancellable inference."""
import os
import json
import base64
import asyncio
import logging
import time
import hmac
import math
import threading
from collections import OrderedDict
from concurrent.futures import TimeoutError as FutureTimeout
from contextlib import aclosing, asynccontextmanager, closing
from pathlib import Path
from typing import Dict, Optional, Union

os.environ['GSV_DISABLE_CUDA_GRAPH'] = '1'

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator
from gsv_tts import TTS
import torch

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("dsh_stream_api")

# 预热用的默认模型文件名（缺失时仅告警，不影响启动）
DEFAULT_GPT_CKPT = "s1v3.ckpt"
DEFAULT_SOVITS_PTH = "s2Gv2ProPlus.pth"
EXAMPLE_SPEAKER = "laffey.mp3"
EXAMPLE_PROMPT = "AnAn.ogg"

tts: Optional[TTS] = None
models_dir_global: Optional[Path] = None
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


def file_revision(path: str):
    try:
        info = os.stat(path)
        return info.st_size, info.st_mtime_ns
    except OSError:
        return None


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
                options = dict(
                    spk_audio_path=request.speaker_audio, prompt_audio_path=request.prompt_audio,
                    prompt_audio_text=prompt_text, text=request.text, speed=request.speed,
                    stream_mode=request.stream_mode, stream_chunk=request.stream_chunk,
                    boost_first_chunk=request.boost_first_chunk,
                    return_subtitles=request.return_subtitles, debug=False,
                    **({} if request.noise_scale is None else {"noise_scale": request.noise_scale}),
                )
                # The sampler can finish early and yield only the trailing pause.
                # Hold only the first two silent chunks so a short empty result can be retried.
                for _ in range(2):
                    started = False
                    leading = []
                    with closing(self.engine.infer_stream(**options)) as clips:
                        while not stopped.is_set():
                            clip = next(clips, None)
                            if clip is None:
                                break
                            if not len(clip.audio_data):
                                continue
                            if not started and len(leading) < 2 and not clip.audio_data.any():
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


@asynccontextmanager
async def lifespan(_: FastAPI):
    global tts, inference
    logger.info("正在加载 TTS 模型...")
    tts = TTS(models_dir=models_dir_global, sovits_cache=[50])
    inference = LiteInference(tts)
    startup.update(device=str(tts.tts_config.device), cudaAvailable=torch.cuda.is_available(),
                   cudaVersion=torch.version.cuda or "", trial="pending", trialMessage="")
    # 预热：加载默认 GPT/SoVITS 模型 + 示例音频缓存，避免首请求延迟
    default_gpt = str(models_dir_global / DEFAULT_GPT_CKPT)
    default_sovits = str(models_dir_global / DEFAULT_SOVITS_PTH)
    example_spk, example_prompt = example_audio(models_dir_global)

    def _preload():
        if hasattr(tts, 'load_gpt_model') and os.path.exists(default_gpt):
            try:
                tts.load_gpt_model(default_gpt)
            except Exception as e:
                logger.warning(f"预加载 GPT 失败: {e}")
        if hasattr(tts, 'load_sovits_model') and os.path.exists(default_sovits):
            try:
                tts.load_sovits_model(default_sovits)
            except Exception as e:
                logger.warning(f"预加载 SoVITS 失败: {e}")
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
    logger.info("TTS 模型加载完成（含预热）！")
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

            if chunk_count == 0:
                yield f"event: error\ndata: {json.dumps({'error': '未收到任何音频块'}, ensure_ascii=False)}\n\n"
                return
            yield f"event: done\ndata: {json.dumps({'total_duration': round(total_samples / sample_rate, 3)}, ensure_ascii=False)}\n\n"

        except Exception as e:
            logger.error(f"流式推理错误: {e}")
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
    args = parser.parse_args()
    models_dir_global = Path(args.models_dir).resolve()
    uvicorn.run(app, host="127.0.0.1", port=args.port)
