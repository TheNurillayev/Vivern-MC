import os
import shutil
import time
import glob
import logging
import sqlite3
from pathlib import Path
from backend.app.core.config import settings

logger = logging.getLogger("vivern-disk-cleaner")

def get_disk_status():
    storage_path = settings.storage_path
    try:
        usage = shutil.disk_usage(str(storage_path))
        free_mb = round(usage.free / (1024 * 1024), 2)
        total_mb = round(usage.total / (1024 * 1024), 2)
        used_mb = round(usage.used / (1024 * 1024), 2)
        used_pct = round((usage.used / usage.total) * 100, 1) if usage.total > 0 else 0
        return {
            "path": str(storage_path),
            "free_mb": free_mb,
            "total_mb": total_mb,
            "used_mb": used_mb,
            "used_pct": used_pct,
            "is_critical": free_mb < 110 or (used_pct > 90 and free_mb < 500)
        }
    except Exception as e:
        logger.warning(f"Error checking disk usage: {e}")
        return {"error": str(e), "is_critical": False}

def run_disk_cleanup(force: bool = False):
    """
    Cleans up old uploads, temporary render files, orphaned files, and truncates SQLite WAL.
    Ensures Railway mounted volume never runs out of disk space.
    """
    storage_path = settings.storage_path
    status = get_disk_status()
    logger.info(f"Disk status before cleanup: {status}")

    freed_bytes = 0
    now = time.time()
    is_crit = force or status.get("is_critical", False)

    # 1. Clean /tmp directory for lingering ffmpeg/python artifacts
    for pattern in ["/tmp/tmp*", "/tmp/vivern*", "/tmp/slide*", "/tmp/*.mp4", "/tmp/*.wav", "/tmp/*.mp3", "/tmp/*.jpg", "/tmp/*.png"]:
        try:
            for p in glob.glob(pattern):
                try:
                    if os.path.isfile(p):
                        sz = os.path.getsize(p)
                        os.remove(p)
                        freed_bytes += sz
                    elif os.path.isdir(p):
                        shutil.rmtree(p, ignore_errors=True)
                except Exception:
                    pass
        except Exception:
            pass

    # 2. Clean storage/uploads (protect recent active drafts/uploads < 15 min old unless force=True)
    uploads_dir = storage_path / "uploads"
    if uploads_dir.exists():
        max_draft_age = 300 if force else 900
        max_age_sec = 600 if is_crit else 1800
        for f in uploads_dir.iterdir():
            if f.is_dir() and (f.name.startswith("_draft_") or f.name.startswith("_tmp_")):
                try:
                    if (now - f.stat().st_mtime) > max_draft_age:
                        shutil.rmtree(f, ignore_errors=True)
                except Exception:
                    pass
                continue
            if f.is_file() and not f.name.endswith(".gitkeep"):
                try:
                    file_age = now - f.stat().st_mtime
                    if file_age > max_age_sec or (force and file_age > 300):
                        sz = f.stat().st_size
                        f.unlink()
                        freed_bytes += sz
                except Exception:
                    pass

    # 3. Clean storage/outputs: prune bulky .mp4 files aggressively when low on disk while keeping small .mp3 files longer
    outputs_dir = storage_path / "outputs"
    if outputs_dir.exists():
        mp4_files = []
        mp3_files = []
        for f in outputs_dir.iterdir():
            if f.is_file() and not f.name.endswith(".gitkeep"):
                try:
                    item = (f, f.stat().st_mtime, f.stat().st_size)
                    if f.suffix.lower() == ".mp4":
                        mp4_files.append(item)
                    else:
                        mp3_files.append(item)
                except Exception:
                    pass

        mp4_files.sort(key=lambda x: x[1], reverse=True)
        mp3_files.sort(key=lambda x: x[1], reverse=True)

        # Keep at most 1 latest MP4 when tight on disk (< 120MB free or critical), up to 4 normally
        cur_free_mb = status.get("free_mb", 999)
        keep_mp4_count = 1 if (is_crit or cur_free_mb < 120) else 4
        for v_idx, (f_path, f_mtime, f_size) in enumerate(mp4_files):
            file_age = now - f_mtime
            if v_idx >= keep_mp4_count or (file_age > (48 * 3600) and v_idx >= 2):
                try:
                    f_path.unlink()
                    freed_bytes += f_size
                    cur_free_mb += f_size / (1024 * 1024)
                except Exception:
                    pass

        keep_mp3_count = 10 if is_crit else 20
        for a_idx, (f_path, f_mtime, f_size) in enumerate(mp3_files):
            file_age = now - f_mtime
            if (is_crit and a_idx >= keep_mp3_count) or (file_age > (168 * 3600) and a_idx >= 14):
                try:
                    f_path.unlink()
                    freed_bytes += f_size
                except Exception:
                    pass

    # 4. Truncate SQLite WAL file
    db_file = None
    if settings.DATABASE_URL.startswith("sqlite"):
        raw = settings.DATABASE_URL.replace("sqlite+aiosqlite:///", "").replace("sqlite:///", "")
        db_name = Path(raw).name or "vivern.db"
        db_file = storage_path / db_name

    if db_file and db_file.exists():
        try:
            conn = sqlite3.connect(str(db_file), timeout=10)
            cur = conn.cursor()
            cur.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            cur.execute("PRAGMA journal_mode=WAL;")
            cur.execute("PRAGMA synchronous=NORMAL;")
            conn.commit()
            conn.close()
            logger.info("Successfully executed PRAGMA wal_checkpoint(TRUNCATE) on vivern.db")
        except Exception as e:
            logger.warning(f"Could not checkpoint WAL: {e}")

    after_status = get_disk_status()
    freed_mb = round(freed_bytes / (1024 * 1024), 2)
    logger.info(f"Disk cleanup complete. Freed: ~{freed_mb} MB. After: {after_status}")
    return {
        "freed_mb": freed_mb,
        "before": status,
        "after": after_status
    }
