import os
from pydantic import BaseModel

class Settings(BaseModel):
    PROJECT_NAME: str = "ACE - Farmer Answer Feedback Loop"
    VERSION: str = "1.0.0"
    API_PREFIX: str = "/api"
    
    # MongoDB Config
    MONGODB_URI: str = os.getenv("MONGODB_URI", "mongodb://localhost:27017")
    MONGODB_DB_NAME: str = os.getenv("MONGODB_DB_NAME", "farmer_feedback_db")
    USE_MOCK_IF_NO_MONGO: bool = True
    
    # Automated Flagging Pipeline Thresholds
    # GDB entries with < 60% positive across 10+ responses are automatically flagged for re-review
    MIN_FEEDBACK_THRESHOLD: int = int(os.getenv("MIN_FEEDBACK_THRESHOLD", "10"))
    POSITIVE_RATIO_THRESHOLD: float = float(os.getenv("POSITIVE_RATIO_THRESHOLD", "0.60"))
    
    # WhatsApp Webhook Verification
    WHATSAPP_VERIFY_TOKEN: str = os.getenv("WHATSAPP_VERIFY_TOKEN", "ajrasakha_feedback_token_2026")
    WHATSAPP_API_TOKEN: str = os.getenv("WHATSAPP_API_TOKEN", "mock_cloud_api_token")
    
    # Supported Languages
    SUPPORTED_LANGUAGES: list[str] = ["en", "hi", "mr", "te"]

settings = Settings()
