import asyncio
import json
import os
import re
import shutil
import tempfile
import uuid
from urllib.parse import quote
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, File, Form, Body, status
from fastapi.responses import FileResponse, StreamingResponse, Response
from pydantic import BaseModel
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from backend.app.core.database import get_db
from backend.app.core.config import settings
from backend.app.api.auth import get_current_user
from backend.app.models.user import User
from backend.app.models.order import Order
from backend.app.schemas.order import OrderCreateResponse, OrderDetailResponse
from backend.app.services.audio.validator import validate_audio_file, AudioValidationError
from backend.app.services.storage.local_storage import storage_service
from backend.app.services.video.renderer import get_media_duration

router = APIRouter(prefix="/api/orders", tags=["orders"])

CHUNK_SIZE_BYTES = 1572864  # 1.5 MB per chunk (mobile & proxy friendly)
MAX_CHUNK_BYTES = 3 * 1024 * 1024
MAX_AUDIO_BYTES = 50 * 1024 * 1024
MAX_VIDEO_BYTES = 100 * 1024 * 1024
MAX_PHOTO_BYTES = 25 * 1024 * 1024
MAX_HISTORY_AUDIO_ORDERS = 10
MAX_HISTORY_VIDEO_ORDERS = 5


class OrderUploadInitRequest(BaseModel):
    is_video_mode: bool = False
    audio_title: Optional[str] = None
    host_video_position: Optional[str] = "intro"
    custom_wishes_start_seconds: Optional[float] = None
    custom_call_ending_seconds: Optional[float] = None
    custom_starter_track_id: Optional[str] = None
    custom_wishes_track_id: Optional[str] = None
    custom_ending_track_id: Optional[str] = None
    photo_slots: Optional[List[int]] = None


async def get_user_active_history_counts(user_id: int, db: AsyncSession) -> tuple[int, int]:
    """Counts active (non-deleted, non-failed/cancelled) Audio and Video orders in user's History."""
    res = await db.execute(
        select(Order.is_video_mode, func.count(Order.id))
        .where(
            Order.user_id == user_id,
            (Order.is_deleted_by_user == False) | (Order.is_deleted_by_user.is_(None)),
            Order.status.notin_(["failed", "cancelled"]),
        )
        .group_by(Order.is_video_mode)
    )
    audio_cnt = 0
    video_cnt = 0
    for is_vid, cnt in res.all():
        if is_vid:
            video_cnt += int(cnt or 0)
        else:
            audio_cnt += int(cnt or 0)
    return audio_cnt, video_cnt


async def _enforce_history_limit(user_id: int, is_video_mode: bool, db: AsyncSession) -> None:
    audio_cnt, video_cnt = await get_user_active_history_counts(user_id, db)
    if is_video_mode and video_cnt >= MAX_HISTORY_VIDEO_ORDERS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Buyurtmalar tarixida ko'pi bilan {MAX_HISTORY_VIDEO_ORDERS} ta video tabrik saqlash mumkin "
                f"({video_cnt}/{MAX_HISTORY_VIDEO_ORDERS}). Yangi video tabrik yaratish uchun avval 'Tarix' bo'limidan birortasini o'chiring."
            ),
        )
    if (not is_video_mode) and audio_cnt >= MAX_HISTORY_AUDIO_ORDERS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Buyurtmalar tarixida ko'pi bilan {MAX_HISTORY_AUDIO_ORDERS} ta audio tabrik saqlash mumkin "
                f"({audio_cnt}/{MAX_HISTORY_AUDIO_ORDERS}). Yangi audio tabrik yaratish uchun avval 'Tarix' bo'limidan birortasini o'chiring."
            ),
        )


def _get_draft_dir(draft_id: str) -> str:
    try:
        normalized = str(uuid.UUID(draft_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Noto'g'ri yuklash sessiyasi ID")
    return str(storage_service.uploads_dir / f"_draft_{normalized}")


def _safe_basename(filename: str, fallback: str) -> str:
    base = os.path.basename((filename or "").replace("\\", "/")).strip()
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base)
    return cleaned[:120] if cleaned else fallback


def _copy_file_sync(src_file, dst_path: str) -> int:
    try:
        src_file.seek(0)
    except Exception:
        pass
    written = 0
    with open(dst_path, "wb") as out:
        while True:
            buf = src_file.read(256 * 1024)
            if not buf:
                break
            out.write(buf)
            written += len(buf)
    return written


def _verify_image_sync(path: str) -> bool:
    try:
        with Image.open(path) as im:
            im.verify()
        return True
    except Exception:
        return False


def _assemble_chunks_sync(chunk_paths: List[str], out_path: str, max_bytes: int) -> int:
    total_written = 0
    with open(out_path, "wb") as out:
        for cp in chunk_paths:
            with open(cp, "rb") as src:
                while True:
                    buf = src.read(256 * 1024)
                    if not buf:
                        break
                    total_written += len(buf)
                    if total_written > max_bytes:
                        raise ValueError(f"Fayl hajmi ruxsat etilgan chegaradan ({max_bytes // (1024 * 1024)}MB) oshib ketdi.")
                    out.write(buf)
    for cp in chunk_paths:
        try:
            os.remove(cp)
        except Exception:
            pass
    return total_written


def _check_user_eligibility(user: User, is_video_mode: bool):
    total_allowed = settings.FREE_TRIAL_GENERATIONS + (user.extra_trials or 0)
    is_free = (not user.save_trials) and (user.trial_count < total_allowed)
    required_coins = 20 if is_video_mode else 10
    unit_price = (settings.PRICE_PER_ORDER_SOM * 2) if is_video_mode else settings.PRICE_PER_ORDER_SOM
    if not is_free:
        user_coins = user.coins or 0
        if user_coins < required_coins:
            mode_label = "Video" if is_video_mode else "Audio"
            raise HTTPException(
                status_code=402,
                detail=f"Balansingizda yetarli tanga mavjud emas. {mode_label} tabrik buyurtmasi uchun {required_coins} ta tanga kerak. Iltimos, hisobingizni to'ldiring."
            )
    return is_free, required_coins, (0 if is_free else unit_price)


@router.post("/uploads/init")
async def init_staged_order_upload(
    req: Optional[OrderUploadInitRequest] = Body(default=None),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Initializes a persistent staged upload session cleanly (supports eager pre-staging on file selection)."""
    payload = req or OrderUploadInitRequest()

    audio_cnt, video_cnt = await get_user_active_history_counts(user.id, db)
    if payload.is_video_mode and video_cnt >= MAX_HISTORY_VIDEO_ORDERS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Buyurtmalar tarixida ko'pi bilan {MAX_HISTORY_VIDEO_ORDERS} ta video tabrik saqlash mumkin "
                f"({video_cnt}/{MAX_HISTORY_VIDEO_ORDERS}). Yangi video tabrik yaratish uchun avval 'Tarix' bo'limidan birortasini o'chiring."
            ),
        )
    if audio_cnt >= MAX_HISTORY_AUDIO_ORDERS and video_cnt >= MAX_HISTORY_VIDEO_ORDERS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Buyurtmalar tarixi to'lgan ({audio_cnt}/{MAX_HISTORY_AUDIO_ORDERS} audio va "
                f"{video_cnt}/{MAX_HISTORY_VIDEO_ORDERS} video). Yangi buyurtma berish uchun avval 'Tarix' bo'limidan birortasini o'chiring."
            ),
        )

    from backend.app.core.disk_cleaner import get_disk_status, run_disk_cleanup
    if get_disk_status().get("is_critical"):
        await asyncio.to_thread(run_disk_cleanup, False)

    draft_id = str(uuid.uuid4())
    draft_dir = _get_draft_dir(draft_id)
    os.makedirs(draft_dir, exist_ok=True)

    meta_payload = payload.model_dump()
    meta_payload["user_id"] = user.id
    with open(os.path.join(draft_dir, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta_payload, f, ensure_ascii=False)

    return {"draft_id": draft_id, "chunk_size": CHUNK_SIZE_BYTES}


@router.post("/uploads/{draft_id}/chunk")
async def upload_staged_order_chunk(
    draft_id: str,
    field_name: str = Form(...),
    file_index: int = Form(0),
    chunk_index: int = Form(0),
    total_chunks: int = Form(1),
    is_final: Optional[bool] = Form(None),
    filename: str = Form("upload.bin"),
    chunk: UploadFile = File(...),
    user: User = Depends(get_current_user)
):
    """Receives a single <=1.5MB non-empty chunk idempotently directly into persistent storage."""
    allowed_fields = {"original_recording", "special_music", "video_photo", "host_video"}
    if field_name not in allowed_fields:
        raise HTTPException(status_code=400, detail="Noto'g'ri fayl maydoni")
    if file_index < 0 or file_index >= 70:
        raise HTTPException(status_code=400, detail="Fayl indeksi chegaradan tashqarida")
    if chunk_index < 0 or total_chunks < 1 or chunk_index >= total_chunks or total_chunks > 250:
        raise HTTPException(status_code=400, detail="Noto'g'ri bo'lak parametrlari")

    draft_dir = _get_draft_dir(draft_id)
    meta_path = os.path.join(draft_dir, "meta.json")
    if not os.path.exists(meta_path):
        raise HTTPException(status_code=404, detail="Yuklash sessiyasi topilmadi yoki muddati tugagan")

    with open(meta_path, "r", encoding="utf-8") as f:
        meta = json.load(f)
    if meta.get("user_id") != user.id:
        raise HTTPException(status_code=403, detail="Ruxsat berilmadi")

    part_key = f"{field_name}_{file_index:03d}" if field_name == "video_photo" else field_name
    chunk_dir = os.path.join(draft_dir, f"_parts_{part_key}")
    manifest_path = os.path.join(draft_dir, f"manifest_{part_key}.json")

    # If user re-selected this file and started chunk 0, reset previous staged file/manifest
    if chunk_index == 0 and os.path.exists(manifest_path):
        try:
            with open(manifest_path, "r", encoding="utf-8") as mf:
                old_m = json.load(mf)
            if old_m.get("path") and os.path.exists(old_m["path"]):
                os.remove(old_m["path"])
        except Exception:
            pass
        try:
            os.remove(manifest_path)
        except Exception:
            pass

    os.makedirs(chunk_dir, exist_ok=True)
    chunk_path = os.path.join(chunk_dir, f"c_{chunk_index:05d}")

    chunk_bytes = await asyncio.to_thread(_copy_file_sync, chunk.file, chunk_path)
    if chunk_bytes <= 0:
        try:
            os.remove(chunk_path)
        except Exception:
            pass
        raise HTTPException(status_code=400, detail="Bo'sh fayl bo'lagi (0 bayt) aniqlandi. Iltimos, faylni qayta tanlang.")
    if chunk_bytes > MAX_CHUNK_BYTES:
        try:
            os.remove(chunk_path)
        except Exception:
            pass
        raise HTTPException(status_code=413, detail="Bo'lak hajmi juda katta")

    # Assemble only once final chunk count is known (is_final is True or None with all 0..total_chunks-1 present)
    should_check_assemble = (is_final is True) or (is_final is None)
    expected_paths = [os.path.join(chunk_dir, f"c_{i:05d}") for i in range(total_chunks)]
    if should_check_assemble and all(os.path.exists(p) for p in expected_paths):
        safe_name = _safe_basename(filename, f"{part_key}.bin")
        ext = os.path.splitext(safe_name)[1].lower()
        if not ext:
            ext = ".jpg" if field_name == "video_photo" else (".mp4" if field_name == "host_video" else ".mp3")
        assembled_path = os.path.join(draft_dir, f"{part_key}{ext}")
        max_allowed = MAX_VIDEO_BYTES if field_name == "host_video" else (MAX_PHOTO_BYTES if field_name == "video_photo" else MAX_AUDIO_BYTES)
        try:
            total_written = await asyncio.to_thread(_assemble_chunks_sync, expected_paths, assembled_path, max_allowed)
            if total_written <= 0:
                raise ValueError("Yuklangan fayl bo'sh (0 bayt).")
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        finally:
            shutil.rmtree(chunk_dir, ignore_errors=True)

        with open(manifest_path, "w", encoding="utf-8") as mf:
            json.dump({"path": assembled_path, "filename": safe_name, "field_name": field_name, "file_index": file_index}, mf)
        return {"ok": True, "assembled": True, "size": total_written}

    return {"ok": True, "assembled": False}


def _verify_video_readable_sync(path: str) -> bool:
    if not os.path.exists(path) or os.path.getsize(path) <= 0:
        return False
    if get_media_duration(path) > 0:
        return True
    # Fallback for MP4/MOV clips lacking container mvhd duration header
    import subprocess
    from backend.app.services.video.renderer import get_ffmpeg_path
    proc = subprocess.run([get_ffmpeg_path(), "-i", path], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    return bool(re.search(r"Stream\s+#\d+:\d+.*Video:", proc.stderr or ""))


@router.post("/uploads/{draft_id}/finalize", response_model=OrderCreateResponse)
async def finalize_staged_order_upload(
    draft_id: str,
    req: Optional[OrderUploadInitRequest] = Body(default=None),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Validates staged files off the event loop, creates the queued order, and cleans draft staging."""
    draft_dir = _get_draft_dir(draft_id)
    meta_path = os.path.join(draft_dir, "meta.json")
    if not os.path.exists(meta_path):
        raise HTTPException(status_code=404, detail="Yuklash sessiyasi topilmadi")

    with open(meta_path, "r", encoding="utf-8") as f:
        meta = json.load(f)
    if meta.get("user_id") != user.id:
        raise HTTPException(status_code=403, detail="Ruxsat berilmadi")

    if req is not None:
        updated = req.model_dump()
        updated["user_id"] = user.id
        meta.update(updated)
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False)

    def _load_manifest(part_key: str):
        mp = os.path.join(draft_dir, f"manifest_{part_key}.json")
        if not os.path.exists(mp):
            return None
        with open(mp, "r", encoding="utf-8") as mf:
            return json.load(mf)

    orig_m = _load_manifest("original_recording")
    spec_m = _load_manifest("special_music")
    if not orig_m or not os.path.exists(orig_m["path"]):
        raise HTTPException(status_code=400, detail="Telefon suhbati audiosi yuklanmadi")
    if not spec_m or not os.path.exists(spec_m["path"]):
        raise HTTPException(status_code=400, detail="Maxsus musiqa fayli yuklanmadi")

    is_video_mode = bool(meta.get("is_video_mode", False))
    await _enforce_history_limit(user.id, is_video_mode, db)

    cleanup_draft_on_exit = False
    try:
        try:
            await asyncio.to_thread(validate_audio_file, orig_m["path"])
        except AudioValidationError as e:
            raise HTTPException(status_code=400, detail=f"Telefon suhbati audiosi yaroqsiz: {str(e)}")

        try:
            await asyncio.to_thread(validate_audio_file, spec_m["path"])
        except AudioValidationError as e:
            raise HTTPException(status_code=400, detail=f"Maxsus musiqa audiosi yaroqsiz: {str(e)}")

        photo_manifests = []
        host_m = None

        if is_video_mode:
            raw_slots = meta.get("photo_slots")
            slot_order = []
            if isinstance(raw_slots, list) and len(raw_slots) > 0:
                seen_slots = set()
                for s in raw_slots:
                    try:
                        si = int(s)
                    except (TypeError, ValueError):
                        continue
                    if 0 <= si < 70 and si not in seen_slots:
                        seen_slots.add(si)
                        slot_order.append(si)
            if not slot_order:
                slot_order = list(range(70))

            for idx in slot_order:
                pm = _load_manifest(f"video_photo_{idx:03d}")
                if pm and os.path.exists(pm["path"]):
                    if await asyncio.to_thread(_verify_image_sync, pm["path"]):
                        photo_manifests.append(pm)

            if len(photo_manifests) < 10:
                raise HTTPException(
                    status_code=400,
                    detail=f"Kamida 10 ta yaroqli rasm yuklanishi kerak (aniqlandi: {len(photo_manifests)} ta)."
                )

            host_m = _load_manifest("host_video")
            if not host_m or not os.path.exists(host_m["path"]) or os.path.getsize(host_m["path"]) == 0:
                raise HTTPException(status_code=400, detail="Boshlovchi reklama videosi yuklanmadi")

            if not await asyncio.to_thread(_verify_video_readable_sync, host_m["path"]):
                raise HTTPException(status_code=400, detail="Tanlangan reklama videosi yaroqsiz yoki buzilgan.")

        await db.refresh(user)
        is_free, required_coins, price = _check_user_eligibility(user, is_video_mode)
        if not is_free:
            user.coins = (user.coins or 0) - required_coins

        order_id = str(uuid.uuid4())

        def _move_to_uploads_sync() -> tuple:
            orig_ext = os.path.splitext(orig_m["filename"])[1].lower() or ".mp3"
            spec_ext = os.path.splitext(spec_m["filename"])[1].lower() or ".mp3"
            saved_orig = str(storage_service.uploads_dir / f"{order_id}_recording{orig_ext}")
            saved_spec = str(storage_service.uploads_dir / f"{order_id}_special_music{spec_ext}")
            shutil.move(orig_m["path"], saved_orig)
            shutil.move(spec_m["path"], saved_spec)

            saved_photos = []
            for p_idx, pm in enumerate(photo_manifests):
                p_ext = os.path.splitext(pm["filename"])[1].lower() or ".jpg"
                dst_p = str(storage_service.uploads_dir / f"{order_id}_photo_{p_idx:03d}{p_ext}")
                shutil.move(pm["path"], dst_p)
                saved_photos.append(dst_p)

            saved_hv = ""
            if host_m:
                hv_ext = os.path.splitext(host_m["filename"])[1].lower() or ".mp4"
                saved_hv = str(storage_service.uploads_dir / f"{order_id}_host_video{hv_ext}")
                shutil.move(host_m["path"], saved_hv)
            return saved_orig, saved_spec, saved_photos, saved_hv

        saved_orig_path, saved_spec_path, saved_photo_paths, saved_host_video_path = await asyncio.to_thread(_move_to_uploads_sync)

        order = Order(
            id=order_id,
            user_id=user.id,
            status="queued",
            audio_title=(meta.get("audio_title") or "").strip()[:200],
            original_recording_path=saved_orig_path,
            original_recording_name=orig_m["filename"] or "recording.mp3",
            special_music_path=saved_spec_path,
            special_music_name=spec_m["filename"] or "special.mp3",
            custom_wishes_start_seconds=meta.get("custom_wishes_start_seconds"),
            custom_call_ending_seconds=meta.get("custom_call_ending_seconds"),
            custom_starter_track_id=meta.get("custom_starter_track_id"),
            custom_wishes_track_id=meta.get("custom_wishes_track_id"),
            custom_ending_track_id=meta.get("custom_ending_track_id"),
            is_video_mode=is_video_mode,
            video_photos_json=json.dumps(saved_photo_paths),
            host_video_path=saved_host_video_path,
            host_video_position=meta.get("host_video_position") or "intro",
            price_som=price,
            is_free_trial=is_free,
            is_paid=is_free
        )
        db.add(order)
        await db.commit()
        await db.refresh(order)
        cleanup_draft_on_exit = True
        return OrderCreateResponse.model_validate(order)
    except HTTPException:
        raise
    finally:
        if cleanup_draft_on_exit:
            shutil.rmtree(draft_dir, ignore_errors=True)


@router.post("/create", response_model=OrderCreateResponse)
async def create_order(
    original_recording: UploadFile = File(...),
    special_music: UploadFile = File(...),
    audio_title: Optional[str] = Form(None),
    is_video_mode: Optional[bool] = Form(False),
    video_photos: Optional[List[UploadFile]] = File(None),
    host_video: Optional[UploadFile] = File(None),
    host_video_position: Optional[str] = Form("intro"),
    custom_wishes_start_seconds: Optional[float] = Form(None),
    custom_call_ending_seconds: Optional[float] = Form(None),
    custom_starter_track_id: Optional[str] = Form(None),
    custom_wishes_track_id: Optional[str] = Form(None),
    custom_ending_track_id: Optional[str] = Form(None),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    if not original_recording or not special_music:
        raise HTTPException(
            status_code=400,
            detail="Ikkala fayl ham talab qilinadi: Telefon suhbati va Maxsus musiqa."
        )

    await _enforce_history_limit(user.id, bool(is_video_mode), db)

    order_id = str(uuid.uuid4())
    staging_dir = str(storage_service.uploads_dir / f"_tmp_{order_id}")
    os.makedirs(staging_dir, exist_ok=True)

    try:
        orig_ext = os.path.splitext(original_recording.filename or "")[1] or ".mp3"
        tmp_orig_path = os.path.join(staging_dir, f"orig{orig_ext}")
        await asyncio.to_thread(_copy_file_sync, original_recording.file, tmp_orig_path)

        try:
            await asyncio.to_thread(validate_audio_file, tmp_orig_path)
        except AudioValidationError as e:
            raise HTTPException(status_code=400, detail=f"Telefon suhbati audiosi yaroqsiz: {str(e)}")

        spec_ext = os.path.splitext(special_music.filename or "")[1] or ".mp3"
        tmp_spec_path = os.path.join(staging_dir, f"spec{spec_ext}")
        await asyncio.to_thread(_copy_file_sync, special_music.file, tmp_spec_path)

        try:
            await asyncio.to_thread(validate_audio_file, tmp_spec_path)
        except AudioValidationError as e:
            raise HTTPException(status_code=400, detail=f"Maxsus musiqa audiosi yaroqsiz: {str(e)}")

        is_free, required_coins, price = _check_user_eligibility(user, bool(is_video_mode))

        saved_photo_paths = []
        saved_host_video_path = ""

        if is_video_mode:
            valid_photos = [p for p in (video_photos or []) if p.filename and len(p.filename.strip()) > 0]
            if len(valid_photos) < 10:
                raise HTTPException(
                    status_code=400,
                    detail=f"Video tabrik uchun kamida 10 ta rasm yuklanishi kerak (hozir: {len(valid_photos)} ta)."
                )
            valid_photos = valid_photos[:70]

            for p_idx, p_file in enumerate(valid_photos):
                p_ext = os.path.splitext(p_file.filename or "")[1].lower() or ".jpg"
                tmp_p_path = os.path.join(staging_dir, f"p_{p_idx:03d}{p_ext}")
                await asyncio.to_thread(_copy_file_sync, p_file.file, tmp_p_path)
                if not await asyncio.to_thread(_verify_image_sync, tmp_p_path):
                    continue
                dst_p = str(storage_service.uploads_dir / f"{order_id}_photo_{len(saved_photo_paths):03d}{p_ext}")
                await asyncio.to_thread(shutil.move, tmp_p_path, dst_p)
                saved_photo_paths.append(dst_p)

            if len(saved_photo_paths) < 10:
                raise HTTPException(
                    status_code=400,
                    detail="Kamida 10 ta yaroqli rasm bo'lishi kerak. Qayta tekshirib yuklang."
                )

            if host_video and host_video.filename and len(host_video.filename.strip()) > 0:
                hv_ext = os.path.splitext(host_video.filename or "")[1].lower() or ".mp4"
                saved_host_video_path = str(storage_service.uploads_dir / f"{order_id}_host_video{hv_ext}")
                await asyncio.to_thread(_copy_file_sync, host_video.file, saved_host_video_path)

        if not is_free:
            user.coins = (user.coins or 0) - required_coins

        saved_orig_path = str(storage_service.uploads_dir / f"{order_id}_recording{os.path.splitext(original_recording.filename or '')[1].lower() or '.mp3'}")
        saved_spec_path = str(storage_service.uploads_dir / f"{order_id}_special_music{os.path.splitext(special_music.filename or '')[1].lower() or '.mp3'}")
        await asyncio.to_thread(shutil.move, tmp_orig_path, saved_orig_path)
        await asyncio.to_thread(shutil.move, tmp_spec_path, saved_spec_path)

        order = Order(
            id=order_id,
            user_id=user.id,
            status="queued",
            audio_title=(audio_title.strip() if audio_title else "")[:200],
            original_recording_path=saved_orig_path,
            original_recording_name=original_recording.filename or "recording.mp3",
            special_music_path=saved_spec_path,
            special_music_name=special_music.filename or "special.mp3",
            custom_wishes_start_seconds=custom_wishes_start_seconds,
            custom_call_ending_seconds=custom_call_ending_seconds,
            custom_starter_track_id=custom_starter_track_id,
            custom_wishes_track_id=custom_wishes_track_id,
            custom_ending_track_id=custom_ending_track_id,
            is_video_mode=bool(is_video_mode),
            video_photos_json=json.dumps(saved_photo_paths),
            host_video_path=saved_host_video_path,
            host_video_position=host_video_position or "intro",
            price_som=price,
            is_free_trial=is_free,
            is_paid=is_free
        )

        db.add(order)
        await db.commit()
        await db.refresh(order)

        return OrderCreateResponse.model_validate(order)
    except Exception:
        # Clean up any already-moved files on failure so disk doesn't leak
        for fp in locals().get("saved_photo_paths", []):
            try:
                if fp and os.path.exists(fp):
                    os.remove(fp)
            except Exception:
                pass
        hv_p = locals().get("saved_host_video_path", "")
        if hv_p and os.path.exists(hv_p):
            try:
                os.remove(hv_p)
            except Exception:
                pass
        raise
    finally:
        shutil.rmtree(staging_dir, ignore_errors=True)

def _build_safe_filename(order: Order, ext: str, prefix: str = "Vivern_MC") -> str:
    if order.audio_title and order.audio_title.strip():
        safe_title = re.sub(r'[^\w\s-]', '', order.audio_title).strip()
        safe_title = re.sub(r'[-\s]+', '_', safe_title)
        if safe_title:
            return f"{safe_title}.{ext}"
    return f"{prefix}_{order.id[:8]}.{ext}"


def _media_range_response(
    file_path: str,
    media_type: str,
    filename: str,
    inline: bool,
    request: Request
) -> Response:
    """Streams audio/video with full HTTP 206 Range support for Android/iOS/Telegram WebView playback and downloads."""
    file_size = os.path.getsize(file_path)
    ascii_fallback = re.sub(r'[^A-Za-z0-9_.-]', '_', filename) or "media.bin"
    disp_type = "inline" if inline else "attachment"
    content_disp = f'{disp_type}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{quote(filename)}'

    range_header = request.headers.get("range")
    start = 0
    end = max(0, file_size - 1)
    is_partial = False

    if range_header and file_size > 0:
        m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
        if m:
            is_partial = True
            s_str, e_str = m.group(1), m.group(2)
            if s_str and e_str:
                start = int(s_str)
                end = min(int(e_str), file_size - 1)
            elif s_str:
                start = int(s_str)
                end = file_size - 1
            elif e_str:
                suffix_len = int(e_str)
                start = max(0, file_size - suffix_len)
                end = file_size - 1

            if start >= file_size or start > end:
                return Response(
                    status_code=416,
                    headers={"Content-Range": f"bytes */{file_size}"}
                )

    chunk_length = (end - start + 1) if file_size > 0 else 0
    chunk_size = 512 * 1024  # 512 KB streaming chunks

    async def file_iterator():
        with open(file_path, "rb") as f:
            f.seek(start)
            remaining = chunk_length
            while remaining > 0:
                read_bytes = f.read(min(chunk_size, remaining))
                if not read_bytes:
                    break
                remaining -= len(read_bytes)
                yield read_bytes

    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(chunk_length),
        "Content-Disposition": content_disp,
        "Cache-Control": "no-cache"
    }
    if is_partial:
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
        return StreamingResponse(
            file_iterator(),
            status_code=206,
            media_type=media_type,
            headers=headers
        )

    return StreamingResponse(
        file_iterator(),
        status_code=200,
        media_type=media_type,
        headers=headers
    )


def _to_order_detail(o: Order) -> OrderDetailResponse:
    dto = OrderDetailResponse.model_validate(o)
    dto.has_video = bool(storage_service.resolve_output_path(o.output_video_path))
    dto.has_audio = bool(storage_service.resolve_output_path(o.output_audio_path))
    return dto


@router.get("/my", response_model=List[OrderDetailResponse])
async def get_my_orders(
    include_deleted: bool = False,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """AT-11: Customer sees only their own orders. Pass include_deleted=true for lifetime history."""
    stmt = select(Order).where(Order.user_id == user.id)
    if not include_deleted:
        stmt = stmt.where((Order.is_deleted_by_user == False) | (Order.is_deleted_by_user.is_(None)))
    res = await db.execute(stmt.order_by(Order.created_at.desc()))
    orders = res.scalars().all()
    return [_to_order_detail(o) for o in orders]

@router.get("/library-options")
async def get_library_options(
    db: AsyncSession = Depends(get_db)
):
    """Returns curated background music options for customers to choose and preview."""
    from backend.app.models.library_asset import LibraryAsset
    result = await db.execute(
        select(LibraryAsset)
        .where(LibraryAsset.category.in_(["starter", "wishes", "call_ending"]))
        .order_by(LibraryAsset.category, LibraryAsset.is_active.desc(), LibraryAsset.created_at.desc())
    )
    assets = result.scalars().all()
    categories = {"starter": [], "wishes": [], "call_ending": []}
    for a in assets:
        if a.category in categories:
            categories[a.category].append({
                "id": a.id,
                "title": a.title,
                "category": a.category,
                "duration_seconds": a.duration_seconds,
                "is_active": a.is_active,
                "preview_url": f"/api/orders/library-tracks/{a.id}/preview"
            })
    return categories

@router.get("/library-tracks/{asset_id}/preview")
async def preview_customer_library_track(
    asset_id: str,
    db: AsyncSession = Depends(get_db)
):
    """Audio preview stream for background tracks in customer UI."""
    from backend.app.models.library_asset import LibraryAsset
    result = await db.execute(select(LibraryAsset).where(LibraryAsset.id == asset_id))
    asset = result.scalar_one_or_none()
    if not asset or not asset.storage_path:
        raise HTTPException(status_code=404, detail="Audio trek topilmadi")
    resolved_path = storage_service.resolve_asset_path(asset.storage_path)
    if not resolved_path:
        raise HTTPException(status_code=404, detail="Audio trek fayli topilmadi")
    return FileResponse(resolved_path, media_type="audio/mpeg", filename=asset.filename)

@router.get("/{order_id}", response_model=OrderDetailResponse)
async def get_order_detail(
    order_id: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    res = await db.execute(select(Order).where(Order.id == order_id))
    order = res.scalar_one_or_none()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")

    # Security check: only order owner or admin can inspect
    if order.user_id != user.id and not user.is_admin:
        raise HTTPException(status_code=403, detail="Forbidden: You do not own this order")

    return _to_order_detail(order)

@router.get("/{order_id}/stream-audio")
async def stream_output_audio(
    order_id: str,
    request: Request,
    token: Optional[str] = None,
    db: AsyncSession = Depends(get_db)
):
    res = await db.execute(select(Order).where(Order.id == order_id))
    order = res.scalar_one_or_none()
    audio_path = storage_service.resolve_output_path(order.output_audio_path) if order else None
    if not audio_path:
        raise HTTPException(status_code=404, detail="Audio fayl hali tayyor emas yoki topilmadi")
    filename = _build_safe_filename(order, "mp3", "Vivern_MC")
    return _media_range_response(audio_path, "audio/mpeg", filename, inline=True, request=request)

@router.api_route("/{order_id}/download", methods=["GET", "HEAD"])
async def download_output_audio(
    order_id: str,
    request: Request,
    token: Optional[str] = None,
    db: AsyncSession = Depends(get_db)
):
    res = await db.execute(select(Order).where(Order.id == order_id))
    order = res.scalar_one_or_none()
    audio_path = storage_service.resolve_output_path(order.output_audio_path) if order else None
    if not audio_path:
        raise HTTPException(status_code=404, detail="Audio fayl hali tayyor emas yoki serverdan o'chirilgan")

    filename = _build_safe_filename(order, "mp3", "Vivern_MC")
    if request.method == "HEAD":
        file_size = os.path.getsize(audio_path)
        return Response(status_code=200, headers={"Content-Length": str(file_size), "Accept-Ranges": "bytes"})
    return _media_range_response(audio_path, "audio/mpeg", filename, inline=False, request=request)

@router.get("/{order_id}/stream-video")
async def stream_output_video(
    order_id: str,
    request: Request,
    token: Optional[str] = None,
    db: AsyncSession = Depends(get_db)
):
    res = await db.execute(select(Order).where(Order.id == order_id))
    order = res.scalar_one_or_none()
    video_path = storage_service.resolve_output_path(order.output_video_path) if order else None
    if not video_path:
        raise HTTPException(status_code=404, detail="Video fayl hali tayyor emas yoki topilmadi")
    filename = _build_safe_filename(order, "mp4", "Vivern_MC_Video")
    return _media_range_response(video_path, "video/mp4", filename, inline=True, request=request)

@router.api_route("/{order_id}/download-video", methods=["GET", "HEAD"])
async def download_output_video(
    order_id: str,
    request: Request,
    token: Optional[str] = None,
    db: AsyncSession = Depends(get_db)
):
    res = await db.execute(select(Order).where(Order.id == order_id))
    order = res.scalar_one_or_none()
    video_path = storage_service.resolve_output_path(order.output_video_path) if order else None
    if not video_path:
        raise HTTPException(status_code=404, detail="Video fayl hali tayyor emas yoki serverdan o'chirilgan")

    filename = _build_safe_filename(order, "mp4", "Vivern_MC_Video")
    if request.method == "HEAD":
        file_size = os.path.getsize(video_path)
        return Response(status_code=200, headers={"Content-Length": str(file_size), "Accept-Ranges": "bytes"})
    return _media_range_response(video_path, "video/mp4", filename, inline=False, request=request)

@router.delete("/{order_id}")
async def delete_order(
    order_id: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    res = await db.execute(select(Order).where(Order.id == order_id))
    order = res.scalar_one_or_none()
    if not order:
        raise HTTPException(status_code=404, detail="Buyurtma topilmadi")

    if order.user_id != user.id and not user.is_admin:
        raise HTTPException(status_code=403, detail="Ruxsat berilmadi: siz bu buyurtma egasi emassiz")

    # Clean up physical files from disk to free volume storage
    files_to_clean = [
        order.original_recording_path,
        order.special_music_path,
        order.output_audio_path,
        storage_service.resolve_output_path(order.output_audio_path),
        order.output_video_path,
        storage_service.resolve_output_path(order.output_video_path),
        order.host_video_path
    ]
    import json
    try:
        photos = json.loads(order.video_photos_json or "[]")
        if isinstance(photos, list):
            files_to_clean.extend(photos)
    except Exception:
        pass

    for f_path in files_to_clean:
        if f_path and os.path.exists(f_path):
            try:
                os.remove(f_path)
            except Exception:
                pass

    # Preserve completed order metadata so Account -> "Jami buyurtmalarim" retains all history & count
    if order.status == "completed":
        order.is_deleted_by_user = True
        order.original_recording_path = ""
        order.special_music_path = ""
        order.output_audio_path = ""
        order.output_video_path = ""
        order.host_video_path = ""
        order.video_photos_json = "[]"
    else:
        await db.delete(order)

    await db.commit()
    return {"success": True, "message": "Buyurtma tarixdan o'chirildi"}

