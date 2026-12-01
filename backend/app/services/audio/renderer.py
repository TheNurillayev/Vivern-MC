import os
import subprocess
import logging
from typing import Dict, Any
from backend.app.services.audio.validator import validate_audio_file, get_ffmpeg_path
from backend.app.services.storage.local_storage import storage_service

logger = logging.getLogger(__name__)

class AudioRenderError(Exception):
    pass

class AudioProductionRenderer:
    """
    Studio-grade FFmpeg audio rendering engine for Vivern MC.
    Seamlessly assembles:
    1. Number & Call Sound FX: Full natural duration
    2. Original Call Audio: Clean vocal filter, speech loudness normalization
    3. Starter Music BG: Plays until birthday wishes begin, seamless crossfade
    4. Wishes Music BG: Plays during birthday wishes, seamless crossfade
    5. Call Ending BG: Plays until call concludes, seamless crossfade
    6. Special Music Outro: Birthday owner's special song played in 100% full length
    """

    def render_production(
        self,
        order_id: str,
        original_recording_path: str,
        special_music_path: str,
        number_call_path: str,
        starter_music_path: str,
        wishes_music_path: str,
        call_ending_path: str,
        wishes_start_seconds: float,
        call_ending_start_seconds: float,
        outro_max_duration: float = 30.0,
        music_volume_db: float = -17.0,
        special_music_volume: float = 0.58,
        is_video_mode: bool = False
    ) -> Dict[str, Any]:
        ffmpeg_bin = get_ffmpeg_path()

        # Validate all input media files
        meta_orig = validate_audio_file(original_recording_path)
        meta_spec = validate_audio_file(special_music_path)
        meta_intro = validate_audio_file(number_call_path)
        meta_starter = validate_audio_file(starter_music_path)
        meta_wishes = validate_audio_file(wishes_music_path)
        meta_ending = validate_audio_file(call_ending_path)

        speech_dur = max(2.0, meta_orig["duration_seconds"])
        # Exactly 15.0s intro for video mode, or up to 15.0s for audio mode
        if is_video_mode:
            intro_dur = 15.0
        else:
            intro_dur = round(min(15.0, max(2.0, meta_intro["duration_seconds"])), 2)

        # Bound transition points cleanly to speech duration
        wishes_t = min(max(wishes_start_seconds, 1.0), max(1.5, speech_dur - 2.0))
        ending_t = min(max(call_ending_start_seconds, wishes_t + 1.0), max(wishes_t + 1.5, speech_dur - 0.5))

        # In Video Mode, outro is strictly capped at 1:30 (90 seconds) to prevent excessive video MB size
        if is_video_mode:
            outro_dur = min(meta_spec["duration_seconds"], 90.0)
        else:
            outro_dur = meta_spec["duration_seconds"]

        output_path = storage_service.get_output_path(order_id)
        if os.path.exists(output_path):
            os.remove(output_path)

        # Convert music volume db to linear gain (-17 dB is approx 0.1413 for audible studio background)
        linear_gain = round(10 ** (music_volume_db / 20.0), 4)

        # 1.0-second seamless responsive crossfade between background music sections
        cf_dur = 1.0
        cf_half = cf_dur / 2.0

        dur1 = round(max(2.0, wishes_t + cf_half), 3)
        dur2 = round(max(2.0, (ending_t - wishes_t) + cf_dur), 3)
        dur3 = round(max(2.0, (speech_dur - ending_t) + cf_half), 3)

        delay2_ms = int(max(0.0, wishes_t - cf_half) * 1000)
        delay3_ms = int(max(0.0, ending_t - cf_half) * 1000)

        # Ensure afade start times are strictly non-negative and durations fit within clip
        st1 = round(max(0.0, wishes_t - cf_half), 3)
        d1 = round(min(cf_dur, max(0.2, dur1 - st1)), 3)

        d2_in = round(min(0.8, max(0.2, dur2 * 0.3)), 3)
        st2_out = round(max(0.0, dur2 - cf_dur), 3)
        d2_out = round(min(cf_dur, max(0.2, dur2 - st2_out)), 3)

        d3_in = round(min(0.8, max(0.2, dur3 * 0.3)), 3)

        filter_complex = (
            f"[0:a]atrim=0:{intro_dur},asetpts=PTS-STARTPTS,afade=t=out:st={max(0.0, intro_dur - 0.5)}:d=0.5,aformat=sample_rates=44100:channel_layouts=stereo[a_intro];"
            f"[1:a]atrim=0:{speech_dur},asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo,"
            f"highpass=f=80,lowpass=f=8000,afftdn=nf=-20,equalizer=f=2500:t=q:w=1.0:g=1.2,dynaudnorm=f=250:m=3.5:p=0.9:s=12[a_speech];"
            f"[2:a]atrim=0:{dur1},asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo,volume={linear_gain},"
            f"afade=t=out:st={st1}:d={d1}[bg1];"
            f"[3:a]atrim=0:{dur2},asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo,volume={linear_gain},"
            f"afade=t=in:st=0:d={d2_in},afade=t=out:st={st2_out}:d={d2_out},adelay={delay2_ms}|{delay2_ms}[bg2];"
            f"[4:a]atrim=0:{dur3},asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo,volume={linear_gain},"
            f"afade=t=in:st=0:d={d3_in},adelay={delay3_ms}|{delay3_ms}[bg3];"
            f"[bg1][bg2][bg3]amix=inputs=3:normalize=0:duration=longest[a_bg_music];"
            f"[a_speech][a_bg_music]amix=inputs=2:normalize=0:duration=first[a_call_mixed];"
            f"[a_intro][a_call_mixed]concat=n=2:v=0:a=1[a_full_call];"
            f"[5:a]atrim=0:{outro_dur},asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo,volume={special_music_volume},"
            f"afade=t=in:st=0:d=1.0,afade=t=out:st={max(0.0, round(outro_dur - 1.5, 3))}:d=1.5[a_outro];"
            f"[a_full_call][a_outro]concat=n=2:v=0:a=1[out_a]"
        )

        cmd = [
            ffmpeg_bin,
            "-y",
            "-threads", "2",
            "-t", str(intro_dur + 1.0), "-i", number_call_path,
            "-t", str(speech_dur + 1.0), "-i", original_recording_path,
            "-stream_loop", "-1", "-t", str(dur1 + 2.0), "-i", starter_music_path,
            "-stream_loop", "-1", "-t", str(dur2 + 2.0), "-i", wishes_music_path,
            "-stream_loop", "-1", "-t", str(dur3 + 2.0), "-i", call_ending_path,
            "-t", str(outro_dur + 1.0), "-i", special_music_path,
            "-filter_complex", filter_complex,
            "-map", "[out_a]",
            "-c:a", "libmp3lame",
            "-b:a", "192k",
            "-ar", "44100",
            output_path
        ]

        logger.info(f"Rendering audio order {order_id} using FFmpeg with seamless crossfades...")
        try:
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=120)
            if proc.returncode != 0:
                err_lines = [l.strip() for l in proc.stderr.splitlines() if l.strip() and not l.startswith("configuration:") and not l.startswith("built with") and not l.startswith("lib")]
                err_summary = "\n".join(err_lines[-6:]) if err_lines else proc.stderr[-400:]
                raise AudioRenderError(f"FFmpeg render xatosi (code {proc.returncode}): {err_summary}")
        except subprocess.TimeoutExpired:
            raise AudioRenderError("FFmpeg audio rendering jarayoni vaqt chegarasidan oshib ketdi.")
        except Exception as e:
            if isinstance(e, AudioRenderError):
                raise
            raise AudioRenderError(f"Audio montaj xatosi: {str(e)}")

        out_meta = validate_audio_file(output_path)
        logger.info(f"Audio production rendered successfully: {output_path} ({out_meta['duration_seconds']}s)")

        render_params = {
            "intro_duration": intro_dur,
            "speech_duration": speech_dur,
            "starter_duration": dur1,
            "wishes_duration": dur2,
            "ending_duration": dur3,
            "outro_duration": outro_dur,
            "music_volume_db": music_volume_db,
            "special_music_volume": special_music_volume,
            "total_output_duration": out_meta["duration_seconds"]
        }

        return {
            "output_path": output_path,
            "duration_seconds": out_meta["duration_seconds"],
            "format": out_meta["format"],
            "render_params": render_params
        }

audio_renderer = AudioProductionRenderer()
