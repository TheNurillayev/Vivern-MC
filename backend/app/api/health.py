import os
from pathlib import Path
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import text, select, func
from backend.app.core.database import get_db
from backend.app.core.config import settings
from backend.app.core.disk_cleaner import get_disk_status
from backend.app.models.order import Order
import imageio_ffmpeg

router = APIRouter(prefix="/api", tags=["health"])


def _dir_size_mb(path: Path) -> float:
    if not path.exists():
        return 0.0
    total = 0
    for root, _, files in os.walk(path):
        for fn in files:
            try:
                total += os.path.getsize(os.path.join(root, fn))
            except Exception:
                pass
    return round(total / (1024 * 1024), 2)


@router.get("/health")
async def health_check(db: AsyncSession = Depends(get_db)):
    # Check DB & SQLite integrity
    db_ok = False
    db_integrity = "unknown"
    is_sqlite = settings.resolved_database_url.startswith("sqlite")
    try:
        await db.execute(text("SELECT 1"))
        db_ok = True
        if is_sqlite:
            qc = await db.execute(text("PRAGMA quick_check"))
            db_integrity = str(qc.scalar() or "unknown")
        else:
            db_integrity = "ok"
    except Exception as e:
        db_integrity = f"error: {e}"

    # Check FFmpeg
    ffmpeg_ok = False
    ffmpeg_path = ""
    try:
        ffmpeg_path = imageio_ffmpeg.get_ffmpeg_exe()
        ffmpeg_ok = os.path.exists(ffmpeg_path)
    except Exception:
        pass

    # Check Storage & Active Order Outputs
    storage_path = settings.storage_path
    storage_ok = storage_path.exists()
    is_mount = os.path.ismount(str(storage_path))
    railway_vol_path = os.getenv("RAILWAY_VOLUME_MOUNT_PATH")
    railway_vol_name = os.getenv("RAILWAY_VOLUME_NAME")

    active_completed = 0
    active_videos = 0
    video_files_present = 0
    try:
        res_orders = await db.execute(
            select(Order.is_video_mode, Order.output_video_path)
            .where(
                Order.status == "completed",
                (Order.is_deleted_by_user == False) | (Order.is_deleted_by_user.is_(None)),
            )
        )
        for is_vid, ov_path in res_orders.all():
            active_completed += 1
            if is_vid:
                active_videos += 1
                if ov_path:
                    cand = Path(ov_path)
                    if cand.exists() or (storage_path / "outputs" / os.path.basename(str(ov_path).replace("\\", "/"))).exists():
                        video_files_present += 1
    except Exception:
        pass

    disk_info = get_disk_status()

    return {
        "status": "healthy" if db_ok and ffmpeg_ok and storage_ok and not disk_info.get("is_critical") else "degraded",
        "service": "Vivern MC Audio Production Service",
        "version": "1.0.0",
        "disk": disk_info,
        "database": {
            "connected": db_ok,
            "engine": "sqlite" if is_sqlite else "postgresql",
            "integrity": db_integrity,
        },
        "ffmpeg": {
            "available": ffmpeg_ok,
            "path": ffmpeg_path
        },
        "storage": {
            "available": storage_ok,
            "path": str(storage_path),
            "is_mount": is_mount,
            "railway_volume_mount_path": railway_vol_path,
            "railway_volume_name": railway_vol_name,
            "outputs_mb": _dir_size_mb(storage_path / "outputs"),
            "uploads_mb": _dir_size_mb(storage_path / "uploads"),
            "active_completed_orders": active_completed,
            "active_video_orders": active_videos,
            "active_video_files_present": video_files_present,
        },
        "bot": {
            "configured": bool(settings.TELEGRAM_BOT_TOKEN),
            "admin_count": len(settings.admin_ids)
        }
    }
