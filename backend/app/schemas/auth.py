from pydantic import BaseModel
from typing import Optional

class TelegramInitDataRequest(BaseModel):
    init_data: str

class UserInfo(BaseModel):
    id: int
    first_name: str
    last_name: Optional[str] = ""
    username: Optional[str] = ""
    language_code: Optional[str] = "uz"
    trial_count: int
    extra_trials: Optional[int] = 0
    coins: Optional[int] = 0
    save_trials: Optional[bool] = False
    is_blocked: Optional[bool] = False
    is_pinned: Optional[bool] = False
    seasonal_effects_enabled: Optional[bool] = True
    completed_orders_count: Optional[int] = 0
    active_audio_orders_count: int = 0
    active_video_orders_count: int = 0
    max_audio_orders: int = 10
    max_video_orders: int = 5
    is_admin: bool
    avatar_url: Optional[str] = None

class AuthResponse(BaseModel):
    success: bool
    user: UserInfo
    token: str
