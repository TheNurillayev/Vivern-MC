import os
import json
import logging
from typing import List
from backend.app.services.speech.base import SpeechSegment
from backend.app.services.analysis.base import BaseConversationAnalyzer, StageAnalysisResult
from backend.app.services.analysis.heuristic_adapter import HeuristicConversationAnalyzer
from backend.app.core.config import settings

logger = logging.getLogger(__name__)

class OpenAIConversationAnalyzer(BaseConversationAnalyzer):
    """
    LLM-based conversation classifier (supports OpenAI and DeepSeek).
    Extracts wishes and ending section timestamps using structured JSON schema.
    Falls back to Heuristic analyzer when API keys are not configured.
    """
    def __init__(self):
        self.api_key = settings.OPENAI_API_KEY or settings.DEEPSEEK_API_KEY
        self.is_deepseek = bool(settings.DEEPSEEK_API_KEY and not settings.OPENAI_API_KEY)
        self.fallback = HeuristicConversationAnalyzer()

    async def analyze_stages(
        self,
        segments: List[SpeechSegment],
        total_duration: float
    ) -> StageAnalysisResult:
        if not self.api_key:
            logger.info("OpenAI or DeepSeek API key not set, using heuristic conversation analyzer.")
            return await self.fallback.analyze_stages(segments, total_duration)

        try:
            import httpx

            # Clean segments for LLM (filter noise / empty segments)
            cleaned_segments = []
            for s in segments:
                t = s.text.strip()
                if t and len(t) > 1:
                    cleaned_segments.append({"start": s.start_seconds, "end": s.end_seconds, "text": t})

            system_prompt = (
                "You are an expert audio mastering director analyzing the semantic meaning, speech acts, and conversational structure of Uzbek birthday greeting phone calls.\n\n"
                "Calls have 3 distinct musical phases:\n"
                "1. PHASE 1 - GREETING, INTRO & GUESSING BANTER (Starter BG, from 0s up to wishes_start_seconds):\n"
                "   In standard Uzbek studio birthday calls, Phase 1 includes ALL of:\n"
                "   - Answering the phone & initial greeting ('Alo', 'Assalomu alaykum', 'Yaxshimisiz', 'Tavallud ayyomingiz muborak bo\\'lsin')\n"
                "   - Host/project introduction ('Biz sizni Dildagi gaplarim loyihasidan qo\\'ng\\'iroq qilyapmiz', host name, asking for 5 minutes)\n"
                "   - Teasing & interactive guessing dialogue ('Yaqinlaringiz nomidan ajoyib tabriknomalar kelgan, kim deb o\\'ylaysiz?', recipient guessing family/friends, host reacting 'Qoyil, taxminlarda adashmadingiz...')\n"
                "   - Listing who ordered/sent the greeting ('Avvalambor ayolingiz..., opangiz..., qizlaringiz nomidan...') while still chatting back-and-forth.\n"
                "   CRITICAL NEGATIVE RULE: NEVER set wishes_start_seconds during Phase 1 greeting, studio introduction, or interactive Q&A/guessing banter! Mentions of 'tavallud ayyom', 'muborak', 'tabriknoma kelgan', 'kim deb o\\'ylaysiz', or 'avvalambor' inside interactive dialogue belong STRICTLY to Phase 1 (Starter BG).\n\n"
                "2. PHASE 2 - FORMAL WISHES / LETTER / POEM DELIVERY (Wishes BG - wishes_start_seconds):\n"
                "   The Wishes BG begins ONLY AFTER all greeting and back-and-forth guessing banter has completely finished and the host transitions into uninterrupted reading/delivery of the formal written letter, personal dedication, wishes, or birthday poem:\n"
                "   - Typical shift cues right after interactive banter: 'Endi esa ruxsatingiz bilan...', 'Mana shunday samimiy tilaklarini ... tomonidan [o\\'qib eshittiramiz]...', followed by the formal letter opening (e.g. 'Avvalambor assalomu alaykum, oilamizning ustuni...', 'Hayot yo\\'llarimda...', 'Qadrli...', 'Tavallud kuningiz muborak bo\\'lsin...') and continuous blessing/poem lines.\n"
                "   - Note: Only if the call is very short and has NO studio guessing game or intro dialogue, set wishes_start_seconds right where the birthday congratulation/wish itself starts after the greeting.\n\n"
                "3. PHASE 3 - CALL CONCLUSION & FAREWELL (Call Ending BG - call_ending_start_seconds):\n"
                "   The Wishes BG concludes and Call Ending BG starts at the moment the spoken birthday letter/poem finishes and transitions into post-wish wrap-up, recipient thanks, or host farewell:\n"
                "   - Look for the end of the continuous wishes/poem delivery (e.g. closing rhyme or 'Sizga ham rahmat, qimmatli vaqtingizni ayamay suhbat qurganingiz uchun', 'Yana bir bor tavallud ayyomlaringiz muborak bo\\'lsin', 'Allohga omonat', 'Sog\\'-salomat bo\\'ling', 'Xayr').\n"
                "   - IMPORTANT: Do NOT extend Wishes BG past the host's spoken goodbye into a trailing background song at the end of a long recording! Anchor call_ending_start_seconds to the end of the dedication/poem or start of closing thanks/farewell.\n\n"
                "Return ONLY valid JSON with keys:\n"
                "- wishes_start_seconds: (float) exact timestamp where Phase 2 formal wishes/dedication delivery begins\n"
                "- call_ending_start_seconds: (float) exact timestamp where Phase 2 ends and wrap-up/farewell begins\n"
                "- wishes_confidence: (float 0.0-1.0)\n"
                "- call_ending_confidence: (float 0.0-1.0)\n"
                "- reasoning: (string) brief explanation of the chosen boundaries\n"
                "- warnings: (list of strings)"
            )

            user_prompt = (
                f"Total audio duration: {total_duration} seconds.\n"
                f"Timestamped transcript segments:\n{cleaned_segments}"
            )

            api_url = "https://api.deepseek.com/chat/completions" if self.is_deepseek else "https://api.openai.com/v1/chat/completions"
            model_name = "deepseek-chat" if self.is_deepseek else "gpt-4o-mini"

            async with httpx.AsyncClient(timeout=35.0) as client:
                res = await client.post(
                    api_url,
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json={
                        "model": model_name,
                        "temperature": 0.0,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt}
                        ],
                        "response_format": {"type": "json_object"}
                    }
                )
                if res.status_code == 200:
                    data = res.json()
                    content = json.loads(data["choices"][0]["message"]["content"])
                    w_start = float(content.get("wishes_start_seconds", total_duration * 0.3))
                    e_start = float(content.get("call_ending_start_seconds", total_duration * 0.75))
                    w_conf = float(content.get("wishes_confidence", 0.95))
                    e_conf = float(content.get("call_ending_confidence", 0.90))

                    # Snap to nearest speech segment boundary cleanly
                    if segments:
                        best_w = w_start
                        min_diff_w = 999.0
                        for s in segments:
                            diff = abs(s.start_seconds - w_start)
                            if diff < min_diff_w and diff <= 1.8:
                                min_diff_w = diff
                                best_w = s.start_seconds

                        best_e = e_start
                        min_diff_e = 999.0
                        for s in segments:
                            for cand in (s.start_seconds, s.end_seconds):
                                diff = abs(cand - e_start)
                                if diff < min_diff_e and diff <= 1.8:
                                    min_diff_e = diff
                                    best_e = cand

                        w_start = best_w
                        e_start = max(w_start + 10.0, best_e)

                    reasoning = content.get("reasoning", "")
                    if reasoning:
                        logger.info(f"AI Stage Analysis Reasoning: {reasoning}")
                    warnings = content.get("warnings", [])
                    overall = round((w_conf + e_conf) / 2.0, 2)

                    return StageAnalysisResult(
                        language="uz",
                        wishes_start_seconds=w_start,
                        call_ending_start_seconds=e_start,
                        wishes_confidence=w_conf,
                        call_ending_confidence=e_conf,
                        overall_confidence=overall,
                        warnings=warnings,
                        transcript_segments=[{"start": s.start_seconds, "end": s.end_seconds, "text": s.text} for s in segments]
                    )
        except Exception as e:
            logger.error(f"LLM stage analysis call failed: {e}, using heuristic fallback.")

        return await self.fallback.analyze_stages(segments, total_duration)
