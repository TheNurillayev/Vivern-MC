import os
import json
import shutil
import time
import glob
import logging
import sqlite3
from pathlib import Path
from typing import Dict, Optional, Set, Tuple
from backend.app.core.config import settings

logger = logging.getLogger("vivern-disk-cleaner")


def _resolve_db_file(storage_path: Path) -> Optional[Path]:
    db_url = settings.resolved_database_url
    if db_url.startswith("sqlite"):
        raw = db_url.replace("sqlite+aiosqlite:///", "").replace("sqlite:///", "")
        cand = Path(raw)
        if cand.is_absolute():
            return cand
        return storage_path / (cand.name or "vivern.db")
    return None


def _add_path_variants(target_set: Set[str], raw_path: Optional[str]) -> None:
    if not raw_path or not str(raw_path).strip():
        return
    s = str(raw_path).strip()
    target_set.add(s)
    target_set.add(os.path.basename(s.replace("\\", "/")))


def _collect_protected_storage_paths(db_file: Optional[Path]) -> Tuple[bool, Set[str], Set[str]]:
    """
    Queries SQLite (read-only/short timeout) to determine every output file referenced
    by active non-deleted orders, and every upload file referenced by in-progress orders.
    Returns (db_loaded, protected_output_names, protected_upload_names).
    If DB read fails or orders table does not exist yet, returns db_loaded=False so no
    outputs are mistakenly pruned as orphans.
    """
    protected_outputs: Set[str] = set()
    protected_uploads: Set[str] = set()
    if not db_file or not db_file.exists():
        return False, protected_outputs, protected_uploads

    try:
        conn = sqlite3.connect(str(db_file), timeout=10)
        cur = conn.cursor()
        tbl = cur.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='orders'"
        ).fetchone()
        if not tbl:
            conn.close()
            return False, protected_outputs, protected_uploads

        rows = cur.execute(
            """
            SELECT status, is_deleted_by_user,
                   output_audio_path, output_video_path,
                   original_recording_path, special_music_path,
                   host_video_path, video_photos_json
            FROM orders
            """
        ).fetchall()

        active_processing_statuses = {"queued", "transcribing", "analysing", "rendering"}
        for (
            status_val,
            is_deleted,
            out_audio,
            out_video,
            in_rec,
            in_spec,
            in_host,
            in_photos_json,
        ) in rows:
            is_del = bool(is_deleted)
            if not is_del and status_val != "cancelled":
                _add_path_variants(protected_outputs, out_audio)
                _add_path_variants(protected_outputs, out_video)

            if status_val in active_processing_statuses and not is_del:
                _add_path_variants(protected_uploads, in_rec)
                _add_path_variants(protected_uploads, in_spec)
                _add_path_variants(protected_uploads, in_host)
                if in_photos_json:
                    try:
                        for p in json.loads(in_photos_json):
                            _add_path_variants(protected_uploads, p)
                    except Exception:
                        pass

        conn.close()
        return True, protected_outputs, protected_uploads
    except Exception as e:
        logger.warning(f"Could not read protected paths from SQLite (preserving outputs): {e}")
        return False, protected_outputs, protected_uploads


def get_disk_status() -> Dict:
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
            "is_critical": free_mb < 65 or (used_pct > 92 and free_mb < 300),
        }
    except Exception as e:
        logger.warning(f"Error checking disk usage: {e}")
        return {"error": str(e), "is_critical": False}


def run_disk_cleanup(force: bool = False):
    """
    Cleans stale /tmp files, orphaned/expired upload drafts and completed inputs,
    orphaned/user-deleted outputs, old receipts, and truncates SQLite WAL.
    NEVER deletes outputs referenced by non-deleted active user orders unless disk is
    in catastrophic (<30MB free) emergency.
    """
    storage_path = settings.storage_path
    status = get_disk_status()
    logger.info(f"Disk status before cleanup: {status}")

    db_file = _resolve_db_file(storage_path)
    db_loaded, protected_outputs, protected_uploads = _collect_protected_storage_paths(db_file)

    freed_bytes = 0
    orphans_removed = 0
    now = time.time()
    is_crit = force or status.get("is_critical", False)

    # 1. Clean /tmp directory ONLY for stale artifacts older than 30 minutes (protect active renders)
    tmp_min_age = 600 if force else 1800
    for pattern in ["/tmp/tmp*", "/tmp/vivern*", "/tmp/slide*", "/tmp/*.mp4", "/tmp/*.wav", "/tmp/*.mp3", "/tmp/*.jpg", "/tmp/*.png"]:
        try:
            for p in glob.glob(pattern):
                try:
                    age = now - os.path.getmtime(p)
                    if age < tmp_min_age:
                        continue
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

    # 2. Clean storage/uploads (protect active drafts < 20 min old and queued/rendering order inputs)
    uploads_dir = storage_path / "uploads"
    if uploads_dir.exists():
        max_draft_age = 600 if force else 1200
        orphan_upload_age = 180 if (db_loaded or is_crit) else 1800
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
                    if db_loaded and (str(f) in protected_uploads or f.name in protected_uploads):
                        continue
                    file_age = now - f.stat().st_mtime
                    if file_age > orphan_upload_age:
                        sz = f.stat().st_size
                        f.unlink()
                        freed_bytes += sz
                        orphans_removed += 1
                except Exception:
                    pass

    # 3. Clean old payment receipts (> 7 days)
    receipts_dir = storage_path / "receipts"
    if receipts_dir.exists():
        for f in receipts_dir.iterdir():
            if f.is_file() and not f.name.endswith(".gitkeep"):
                try:
                    if (now - f.stat().st_mtime) > (7 * 86400):
                        sz = f.stat().st_size
                        f.unlink()
                        freed_bytes += sz
                except Exception:
                    pass

    # 4. Clean storage/outputs: remove ONLY unreferenced/user-deleted orphans safely!
    outputs_dir = storage_path / "outputs"
    cur_free_mb = status.get("free_mb", 999) + (freed_bytes / (1024 * 1024))
    if outputs_dir.exists() and db_loaded:
        unprotected_mp4s = []
        active_mp4s = []
        for f in outputs_dir.iterdir():
            if not f.is_file() or f.name.endswith(".gitkeep"):
                continue
            try:
                f_stat = f.stat()
                f_mtime, f_size = f_stat.st_mtime, f_stat.st_size
                is_protected = (str(f) in protected_outputs) or (f.name in protected_outputs)
                if not is_protected:
                    # Only prune unlinked/user-deleted files at least 120s old
                    if (now - f_mtime) > 120:
                        f.unlink()
                        freed_bytes += f_size
                        cur_free_mb += f_size / (1024 * 1024)
                        orphans_removed += 1
                elif f.suffix.lower() == ".mp4":
                    active_mp4s.append((f, f_mtime, f_size))
            except Exception:
                pass

        # Catastrophic emergency guard (<30 MB free): never let SQLite crash from ENOSPC
        if cur_free_mb < 30 and active_mp4s:
            active_mp4s.sort(key=lambda x: x[1])  # Oldest first only in true emergency
            logger.error(f"EMERGENCY DISK GUARD: Only {cur_free_mb:.1f} MB free even after orphan cleanup!")
            for f_path, _mt, f_size in active_mp4s:
                if cur_free_mb >= 40:
                    break
                try:
                    f_path.unlink()
                    freed_bytes += f_size
                    cur_free_mb += f_size / (1024 * 1024)
                    logger.warning(f"Emergency freed active video {f_path.name} ({f_size / (1024*1024):.1f} MB)")
                except Exception:
                    pass

    # 5. Checkpoint & truncate SQLite WAL file cleanly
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
    logger.info(
        f"Disk cleanup complete. Freed: ~{freed_mb} MB (orphans={orphans_removed}). After: {after_status}"
    )
    return {
        "freed_mb": freed_mb,
        "orphans_removed": orphans_removed,
        "db_protected_outputs": len(protected_outputs),
        "before": status,
        "after": after_status,
    }
