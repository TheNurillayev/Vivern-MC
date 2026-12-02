import os
import re
import asyncio
import logging
from typing import List
import httpx
from backend.app.services.speech.base import BaseSpeechRecognizer, SpeechTranscriptionResult, SpeechSegment
from backend.app.services.speech.mock_adapter import MockSpeechRecognizer
from backend.app.services.audio.validator import validate_audio_file
from backend.app.core.config import settings

logger = logging.getLogger(__name__)

_CYRILLIC_TO_LATIN = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo",
    "ж": "j", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
    "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
    "ф": "f", "х": "x", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sh", "ъ": "'",
    "ы": "i", "ь": "", "э": "e", "ю": "yu", "я": "ya",
    "ў": "o'", "қ": "q", "ғ": "g'", "ҳ": "h",
    "ə": "a", "\u04d9": "a", "ş": "sh", "ç": "ch", "ğ": "g'", "ı": "i", "ö": "o'", "ü": "u",
    "ү": "u", "ө": "o'", "ң": "ng",
}

_AUDIO_MIME_BY_EXT = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".webm": "audio/webm",
}


def normalize_uzbek_text(text: str) -> str:
    """Converts mixed Cyrillic/Turkic Whisper artifacts into clean Latin Uzbek for reliable analysis."""
    if not text:
        return ""
    out_chars = []
    for ch in text:
        low = ch.lower()
        if low in _CYRILLIC_TO_LATIN:
            repl = _CYRILLIC_TO_LATIN[low]
            if ch.isupper() and repl:
                repl = repl[0].upper() + repl[1:]
            out_chars.append(repl)
        else:
            out_chars.append(ch)
    cleaned = re.sub(r"\s+", " ", "".join(out_chars)).strip()
    return cleaned


def _split_long_utterance(u: dict) -> List[SpeechSegment]:
    """Splits long >12s utterances using word-level pauses or sentence punctuation for crisp timestamps."""
    u_start = round(float(u.get("start", 0.0)), 2)
    u_end = round(float(u.get("end", 0.0)), 2)
    u_text = normalize_uzbek_text(u.get("text", "").strip())
    if not u_text:
        return []

    words = u.get("words") or []
    if (u_end - u_start) <= 12.0 or len(words) < 4:
        return [SpeechSegment(start_seconds=u_start, end_seconds=max(u_start + 0.05, u_end), text=u_text)]

    sub_segments: List[SpeechSegment] = []
    cur_words: List[str] = []
    cur_start = None
    prev_end = None

    for w in words:
        wt = normalize_uzbek_text(str(w.get("word", "")).strip())
        if not wt:
            continue
        ws = round(float(w.get("start", u_start)), 2)
        we = round(float(w.get("end", ws + 0.1)), 2)
        if cur_start is None:
            cur_start = ws

        if prev_end is not None and (ws - prev_end) >= 0.75 and cur_words:
            sub_segments.append(SpeechSegment(
                start_seconds=cur_start,
                end_seconds=max(cur_start + 0.05, prev_end),
                text=" ".join(cur_words)
            ))
            cur_words = []
            cur_start = ws

        cur_words.append(wt)
        prev_end = we

        if wt.endswith((".", "!", "?")) and (we - cur_start) >= 2.0:
            sub_segments.append(SpeechSegment(
                start_seconds=cur_start,
                end_seconds=max(cur_start + 0.05, we),
                text=" ".join(cur_words)
            ))
            cur_words = []
            cur_start = None

    if cur_words and cur_start is not None:
        end_ts = prev_end if prev_end is not None else u_end
        sub_segments.append(SpeechSegment(
            start_seconds=cur_start,
            end_seconds=max(cur_start + 0.05, end_ts),
            text=" ".join(cur_words)
        ))

    return sub_segments or [SpeechSegment(start_seconds=u_start, end_seconds=max(u_start + 0.05, u_end), text=u_text)]


def _filter_hallucination_loops(segments: List[SpeechSegment]) -> List[SpeechSegment]:
    """Removes consecutive Whisper music-hallucination repeats (3+ identical short phrases in a row)."""
    if len(segments) < 3:
        return segments
    def _sig(txt: str) -> str:
        return re.sub(r"[^a-z0-9']+", "", txt.lower())

    filtered: List[SpeechSegment] = []
    i = 0
    while i < len(segments):
        sig_i = _sig(segments[i].text)
        # Check run of same short hallucinated token (<= 24 chars)
        j = i + 1
        while j < len(segments) and sig_i and len(sig_i) <= 24 and _sig(segments[j].text) == sig_i:
            j += 1
        run_len = j - i
        if run_len >= 3:
            # Collapse 3+ repeated music-hallucination frames entirely
            i = j
            continue
        # Drop pure repeated-dash hums like "U-h-h-h-h"
        if re.fullmatch(r"[a-zA-Z](-[a-zA-Z]){2,}", segments[i].text.strip()):
            i += 1
            continue
        filtered.append(segments[i])
        i += 1
    return filtered


class GladiaSpeechRecognizer(BaseSpeechRecognizer):
    """
    High-accuracy speech recognition via Gladia API v2 (Whisper-powered).
    Normalizes Uzbek script variations, splits long segments via word timestamps,
    and filters Whisper background-music hallucinations.
    """
    def __init__(self):
        self.api_key = getattr(settings, "GLADIA_API_KEY", "") or os.getenv("GLADIA_API_KEY", "")
        self.fallback = MockSpeechRecognizer()

    async def transcribe(self, audio_path: str, language: str = "uz") -> SpeechTranscriptionResult:
        meta = validate_audio_file(audio_path)
        total_dur = meta["duration_seconds"]

        if not self.api_key:
            logger.info("GLADIA_API_KEY not configured, using fallback.")
            return await self.fallback.transcribe(audio_path, language=language)

        headers = {
            "x-gladia-key": self.api_key
        }
        ext = os.path.splitext(audio_path)[1].lower()
        mime_type = _AUDIO_MIME_BY_EXT.get(ext, "audio/mpeg")

        try:
            async with httpx.AsyncClient(timeout=120.0) as client:
                # Step 1: Upload the audio file to Gladia
                logger.info(f"Uploading audio to Gladia for transcription: {audio_path}")
                upload_url = "https://api.gladia.io/v2/upload"
                with open(audio_path, "rb") as f:
                    files = {"audio": (os.path.basename(audio_path), f, mime_type)}
                    up_res = await client.post(upload_url, headers=headers, files=files)

                if up_res.status_code not in (200, 201):
                    logger.error(f"Gladia upload failed ({up_res.status_code}): {up_res.text[:300]}")
                    return await self.fallback.transcribe(audio_path, language=language)

                audio_url = up_res.json().get("audio_url")
                if not audio_url:
                    logger.error("Gladia did not return audio_url.")
                    return await self.fallback.transcribe(audio_path, language=language)

                # Step 2: Request transcription
                pre_recorded_url = "https://api.gladia.io/v2/pre-recorded"
                payload = {
                    "audio_url": audio_url,
                    "language_config": {
                        "languages": [language]
                    },
                    "diarization": False
                }
                job_res = await client.post(pre_recorded_url, headers={**headers, "Content-Type": "application/json"}, json=payload)
                if job_res.status_code not in (200, 201):
                    logger.error(f"Gladia job creation failed: {job_res.text[:300]}")
                    return await self.fallback.transcribe(audio_path, language=language)

                result_url = job_res.json().get("result_url")
                if not result_url:
                    logger.error("Gladia did not return result_url.")
                    return await self.fallback.transcribe(audio_path, language=language)

                # Step 3: Poll for completion (up to 150s for long calls)
                logger.info("Waiting for Gladia transcription to finish...")
                for _ in range(60):
                    await asyncio.sleep(2.5)
                    poll_res = await client.get(result_url, headers=headers)
                    if poll_res.status_code == 200:
                        res_json = poll_res.json()
                        status = res_json.get("status")
                        if status == "done":
                            result = res_json.get("result", {})
                            trans = result.get("transcription", {})
                            raw_full_text = trans.get("full_transcript", "")
                            utterances = trans.get("utterances", [])

                            segments: List[SpeechSegment] = []
                            for u in utterances:
                                segments.extend(_split_long_utterance(u))

                            segments = _filter_hallucination_loops(segments)

                            if not segments and raw_full_text:
                                segments.append(SpeechSegment(
                                    start_seconds=0.0,
                                    end_seconds=total_dur,
                                    text=normalize_uzbek_text(raw_full_text)
                                ))

                            full_text = " ".join(s.text for s in segments) if segments else normalize_uzbek_text(raw_full_text)
                            logger.info(f"Gladia transcription completed: {len(segments)} normalized segments recognized.")
                            return SpeechTranscriptionResult(
                                language=language,
                                full_text=full_text,
                                segments=segments,
                                duration_seconds=total_dur
                            )
                        elif status == "error":
                            logger.error(f"Gladia transcription error: {res_json}")
                            break

        except Exception as e:
            logger.error(f"Gladia transcription exception: {e}")

        return await self.fallback.transcribe(audio_path, language=language)
