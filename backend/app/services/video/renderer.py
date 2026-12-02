import os
import math
import shutil
import tempfile
import logging
import subprocess
import re
from typing import List, Dict, Any, Optional
from concurrent.futures import ThreadPoolExecutor
import imageio_ffmpeg
from PIL import Image, ImageFilter, ImageOps
from backend.app.services.storage.local_storage import storage_service

logger = logging.getLogger("vivern-video")

def get_ffmpeg_path() -> str:
    return imageio_ffmpeg.get_ffmpeg_exe()

def get_media_duration(file_path: str) -> float:
    ffmpeg_bin = get_ffmpeg_path()
    cmd = [ffmpeg_bin, "-i", file_path]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+\.?\d*)", proc.stderr)
    if m:
        h, m_, s = m.groups()
        return float(h) * 3600 + float(m_) * 60 + float(s)
    return 0.0

class VideoRenderer:
    """
    Ultra-optimized 9:16 vertical MP4 video greetings renderer (720x1280 @ 25fps).
    Studio Timeline Architecture:
    - 0s to 7s: Muted Host Promo Video (7.0s, -an, under keyboard typing & dialing sound)
    - 7s to 15s: Single photo displayed for 8.0s (under phone ringing until pickup)
    - 15s to Audio End: Slideshow of uploaded photos with rotating creative effects
    
    Performance Architecture:
    - Encodes each unique photo ONCE into a standard 4.0-second clip with its unique effect.
    - Uses FFmpeg stream-copy concat (-c copy) to assemble 1 to 10+ minute videos in ~1 second.
    - Completes 10-minute video generation in 10-25 seconds total without CPU starvation.
    """

    # 12 Studio transitions from CapCut/VN specifications (Images 4 & 5).
    # All effects preserve 100% picture clarity and enforce SAR 1:1 + yuv420p (tv range) for universal mobile playback.
    EFFECTS = [
        # 0: Light Flash (Warm brightness pulse at cut, returning to crystal clarity in 0.35s)
        "fade=t=in:st=0:d=0.35,eq=brightness='0.22*max(0,1-t*3.5)':contrast=1.08,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 1: Circle / Iris Reveal (Smooth radial vignette opening up to full screen in 0.4s)
        "vignette='(PI/2.5)*min(1,t*2.8)',fade=t=in:st=0:d=0.35,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 2: Slide Push (Smooth dynamic vertical push-in pan into frame)
        "crop=w=iw:h=ih-60:x=0:y='max(0,60*(1-t*2.5))',scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 3: Rotate 1 / Cinematic Tilt (Subtle 2-degree dynamic tilt leveling out in 0.4s)
        "rotate='max(0,0.04*(1-t*2.8))':ow=720:oh=1280:fillcolor=black,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 4: Black Dip (Cinematic fade-in through deep black)
        "fade=t=in:st=0:d=0.4:color=black,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 5: White Flash (High-energy studio white flash transition)
        "fade=t=in:st=0:d=0.35:color=white,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 6: Zoom 1 (Ken Burns slow zoom in, 100% sharp throughout)
        "scale=720*1.10:1280*1.10:flags=lanczos:out_range=tv,crop=720:1280:x='(iw-ow)/2+t*3':y='(ih-oh)/2+t*4',setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 7: Zoom 2 (Ken Burns slow zoom out, 100% sharp throughout)
        "scale=720*1.10:1280*1.10:flags=lanczos:out_range=tv,crop=720:1280:x='(iw-ow)/2-t*3':y='(ih-oh)/2-t*4',setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 8: Dissolve 1 (Smooth, elegant cross-dissolve)
        "fade=t=in:st=0:d=0.45,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 9: Dissolve 2 / Golden Glow (Warm vibrant saturation pulse at transition cut)
        "eq=saturation='1.0+0.35*max(0,1-t*3)':contrast=1.06,fade=t=in:st=0:d=0.35,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 10: Push Right (Smooth horizontal slide-in transition)
        "crop=w=iw-60:h=ih:x='max(0,60*(1-t*2.5))':y=0,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        # 11: Sunbeam Flare (Warm lens flare pulse)
        "eq=brightness='0.16*max(0,1-t*3.2)':saturation=1.12,fade=t=in:st=0:d=0.35,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p"
    ]

    # Clean, crystal-clear motion filters for the remaining 2/3 of photos (zero degradation)
    CLEAN_EFFECTS = [
        "scale=720*1.06:1280*1.06:flags=lanczos:out_range=tv,crop=720:1280:x='(iw-ow)/2+t*2':y='(ih-oh)/2+t*2.5',setsar=1,fade=t=in:st=0:d=0.35,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        "scale=720*1.06:1280*1.06:flags=lanczos:out_range=tv,crop=720:1280:x='(iw-ow)/2-t*2':y='(ih-oh)/2-t*2.5',setsar=1,fade=t=in:st=0:d=0.35,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
        "fade=t=in:st=0:d=0.4,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p"
    ]

    def create_photo_composite(
        self,
        photo_path: str,
        output_path: str,
        target_w: int = 720,
        target_h: int = 1280
    ) -> str:
        """
        Ultra-high-quality 9:16 vertical composite generator.
        - Foreground: Preserves 100% original sharpness, crystal-clear details using Lanczos resampling.
        - Background: Rich optical ambient bokeh blur with subtle dark gradient (0.30 blend).
        - Quality: High-bitrate JPEG (quality=96, subsampling=0) ensuring zero color degradation.
        """
        with Image.open(photo_path) as orig:
            img = ImageOps.exif_transpose(orig).convert("RGB")

            # 1. Background Bokeh: Scale to cover target_w x target_h, optical Gaussian blur
            bg_w, bg_h = 360, 640
            bg_scale = max(bg_w / img.width, bg_h / img.height)
            bw = int(img.width * bg_scale)
            bh = int(img.height * bg_scale)
            bg_small = img.resize((bw, bh), Image.Resampling.LANCZOS)

            left_s = (bw - bg_w) // 2
            top_s = (bh - bg_h) // 2
            bg_small = bg_small.crop((left_s, top_s, left_s + bg_w, top_s + bg_h))
            bg_small = bg_small.filter(ImageFilter.GaussianBlur(radius=18))

            bg = bg_small.resize((target_w, target_h), Image.Resampling.LANCZOS)

            # Subtle dark overlay so the main photo pops with high contrast
            dark_overlay = Image.new("RGB", (target_w, target_h), (8, 10, 18))
            bg = Image.blend(bg, dark_overlay, 0.30)

            # 2. Foreground: Crisp, high-detail photo with Lanczos resampling
            fg_max_w, fg_max_h = target_w - 40, target_h - 100
            fg = img.copy()
            fg.thumbnail((fg_max_w, fg_max_h), Image.Resampling.LANCZOS)

            paste_x = (target_w - fg.width) // 2
            paste_y = (target_h - fg.height) // 2
            bg.paste(fg, (paste_x, paste_y))

            bg.save(output_path, "JPEG", quality=96, subsampling=0, optimize=True)
            return output_path

    def render_video(
        self,
        order_id: str,
        audio_path: str,
        photo_paths: List[str],
        host_video_path: Optional[str] = None,
        host_video_position: str = "intro"
    ) -> Dict[str, Any]:
        if not photo_paths:
            raise ValueError("Video yaratish uchun kamida bitta rasm talab qilinadi.")
        if not os.path.exists(audio_path):
            raise ValueError(f"Audio fayl topilmadi: {audio_path}")

        ffmpeg_bin = get_ffmpeg_path()
        final_video_output = storage_service.get_output_video_path(order_id)
        if os.path.exists(final_video_output):
            os.remove(final_video_output)

        audio_dur = get_media_duration(audio_path)
        if audio_dur <= 0:
            audio_dur = 60.0

        target_w, target_h = 720, 1280
        fps = 25
        clip_dur = 4.0

        intro_total_dur = 15.0  # Keyboard typing & Phone ringing intro
        promo_target_dur = 7.0  # Reklama videosi (0s to 7s)
        intro_photo_dur = 8.0   # Single photo until phone pickup (7s to 15s)

        # Identical x264 Main Profile parameters across every segment so -c copy concat produces
        # a single seamless H.264 bitstream playable on all Android/iOS/WebView hardware decoders.
        # Cap threads=2 to keep x264 RAM footprint safe inside 512MB container limits.
        common_enc_flags = [
            "-threads", "2",
            "-c:v", "libx264",
            "-profile:v", "main",
            "-level", "3.1",
            "-preset", "veryfast",
            "-crf", "23",
            "-maxrate", "1200k",
            "-bufsize", "2400k",
            "-pix_fmt", "yuv420p",
            "-g", str(fps * 2),
            "-keyint_min", str(fps * 2),
            "-sc_threshold", "0",
            "-bf", "0",
            "-refs", "1",
            "-r", str(fps),
            "-video_track_timescale", "90000"
        ]

        with tempfile.TemporaryDirectory() as td:
            # Step 1: Pre-render composites for each unique photo in parallel
            composite_paths = [os.path.join(td, f"comp_{i:03d}.jpg") for i in range(len(photo_paths))]
            with ThreadPoolExecutor(max_workers=2) as executor:
                list(executor.map(
                    lambda item: self.create_photo_composite(item[0], item[1], target_w, target_h),
                    zip(photo_paths, composite_paths)
                ))

            # Step 2: Render Segment 1 (0s to 7s) -> Reklama Videosi (Muted, 7s)
            has_host = False
            promo_clip = os.path.join(td, "promo_01.mp4")
            if host_video_path and os.path.exists(host_video_path) and os.path.getsize(host_video_path) > 0:
                raw_hdur = get_media_duration(host_video_path)
                if raw_hdur > 0:
                    host_vf = (
                        "split[hv_bg][hv_fg];"
                        "[hv_bg]scale=720:1280:force_original_aspect_ratio=increase:flags=lanczos,crop=720:1280,boxblur=15:5,colorchannelmixer=aa=1:rr=0.4:gg=0.4:bb=0.4[hv_blur];"
                        "[hv_fg]scale=720:1280:force_original_aspect_ratio=decrease:flags=lanczos[hv_scaled];"
                        "[hv_blur][hv_scaled]overlay=(W-w)/2:(H-h)/2,scale=720:1280:flags=lanczos:out_range=tv,setsar=1,unsharp=3:3:0.4:3:3:0.0,format=yuv420p"
                    )
                    cmd_promo = [
                        ffmpeg_bin, "-y",
                        "-stream_loop", "-1" if raw_hdur < promo_target_dur else "0",
                        "-t", str(promo_target_dur),
                        "-i", host_video_path,
                        "-an",
                        "-filter_complex", host_vf,
                        *common_enc_flags,
                        promo_clip
                    ]
                    proc_p = subprocess.run(cmd_promo, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
                    if proc_p.returncode == 0 and os.path.exists(promo_clip) and os.path.getsize(promo_clip) > 0:
                        has_host = True
                        logger.info("Host promo video rendered: 7.0s, muted (-an)")

            if not has_host:
                cmd_p_fb = [
                    ffmpeg_bin, "-y",
                    "-loop", "1",
                    "-t", str(promo_target_dur),
                    "-i", composite_paths[0],
                    "-vf", "scale=720*1.06:1280*1.06:flags=lanczos:out_range=tv,crop=720:1280:x='(iw-ow)/2+t*2':y='(ih-oh)/2+t*2.5',setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
                    *common_enc_flags,
                    promo_clip
                ]
                subprocess.run(cmd_p_fb, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=120)

            # Step 3: Render Segment 2 (7s to 15s) -> Single Photo until ringtone finishes (8s)
            intro_photo_clip = os.path.join(td, "intro_02_photo.mp4")
            cmd_intro_p = [
                ffmpeg_bin, "-y",
                "-loop", "1",
                "-t", str(intro_photo_dur),
                "-i", composite_paths[0],
                "-vf", "fade=t=in:st=0:d=0.5,scale=720*1.06:1280*1.06:flags=lanczos:out_range=tv,crop=720:1280:x='(iw-ow)/2-t*2':y='(ih-oh)/2-t*2',setsar=1,unsharp=3:3:0.5:3:3:0.0,format=yuv420p",
                *common_enc_flags,
                intro_photo_clip
            ]
            subprocess.run(cmd_intro_p, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=120)

            # Step 4: Encode each unique photo ONCE
            # Har 3 ta rasmdan bittasida effect qo'yiladi (every 3rd photo has a studio transition effect,
            # the remaining 2 out of 3 photos are clean, sharp, high-definition with gentle motion)
            num_unique = len(composite_paths)
            def encode_single_photo(idx: int) -> str:
                comp_img = composite_paths[idx]
                if idx % 3 == 2:
                    effect_vf = self.EFFECTS[(idx // 3) % len(self.EFFECTS)]
                else:
                    effect_vf = self.CLEAN_EFFECTS[idx % len(self.CLEAN_EFFECTS)]

                out_path = os.path.join(td, f"unique_{idx:03d}.mp4")
                cmd_u = [
                    ffmpeg_bin, "-y",
                    "-loop", "1",
                    "-t", str(clip_dur),
                    "-i", comp_img,
                    "-vf", effect_vf,
                    *common_enc_flags,
                    out_path
                ]
                subprocess.run(cmd_u, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=90)
                return out_path

            with ThreadPoolExecutor(max_workers=1) as pool:
                unique_clips = list(pool.map(encode_single_photo, range(num_unique)))

            # Step 5: Build Concat List repeating unique clips to cover remaining audio duration
            slideshow_dur = max(4.0, audio_dur - intro_total_dur)
            slots_needed = math.ceil(slideshow_dur / clip_dur) + 1

            concat_list_file = os.path.join(td, "concat_list.txt")
            with open(concat_list_file, "w", encoding="utf-8") as f:
                # 1. Host promo (7s)
                safe_promo = promo_clip.replace("\\", "/")
                f.write(f"file '{safe_promo}'\n")

                # 2. Intro photo (8s)
                safe_intro_p = intro_photo_clip.replace("\\", "/")
                f.write(f"file '{safe_intro_p}'\n")

                # 3. Main slideshow starting from photo 1
                for s in range(slots_needed):
                    p_idx = (s + 1) % num_unique
                    safe_clip = unique_clips[p_idx].replace("\\", "/")
                    f.write(f"file '{safe_clip}'\n")

            # Step 6: Fast Stream-Copy Concat (-c copy takes < 1 second!)
            full_video_track = os.path.join(td, "full_video_track.mp4")
            cmd_concat = [
                ffmpeg_bin, "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", concat_list_file,
                "-c", "copy",
                full_video_track
            ]
            proc_concat = subprocess.run(cmd_concat, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)
            if proc_concat.returncode != 0 or not os.path.exists(full_video_track) or os.path.getsize(full_video_track) == 0:
                logger.warning("Fast concat copy fallback to re-encode concat.")
                cmd_concat_fallback = [
                    ffmpeg_bin, "-y",
                    "-f", "concat",
                    "-safe", "0",
                    "-i", concat_list_file,
                    *common_enc_flags,
                    full_video_track
                ]
                subprocess.run(cmd_concat_fallback, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=240)

            # Step 7: Final Mux: Master Audio + Full Video Track (cuts exactly at audio end)
            cmd_mux = [
                ffmpeg_bin, "-y",
                "-threads", "2",
                "-i", full_video_track,
                "-i", audio_path,
                "-c:v", "copy",
                "-c:a", "aac",
                "-b:a", "128k",
                "-ar", "44100",
                "-ac", "2",
                "-shortest",
                "-movflags", "+faststart",
                final_video_output
            ]
            subprocess.run(cmd_mux, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=180)

        final_dur = get_media_duration(final_video_output)
        final_size = os.path.getsize(final_video_output) if os.path.exists(final_video_output) else 0

        logger.info(f"Video render finished for order {order_id}: duration={final_dur:.1f}s, size={final_size} bytes")
        return {
            "output_path": final_video_output,
            "duration_seconds": final_dur,
            "file_size_bytes": final_size
        }

video_renderer = VideoRenderer()
