from datetime import datetime, timezone
from typing import Optional, List, Any
from pydantic import BaseModel, Field

class GDBEntryBase(BaseModel):
    entry_id: str
    crop: str
    domain: str
    question: str
    answer: str
    state: str = "All-India"
    language: str = "en"
    status: str = "active"  # active, flagged_for_review, under_review, updated
    flagged_at: Optional[str] = None
    flagged_reason: Optional[str] = None
    review_notes: Optional[str] = None
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    updated_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

class GDBEntryCreate(GDBEntryBase):
    pass

class GDBEntryUpdate(BaseModel):
    answer: Optional[str] = None
    review_notes: Optional[str] = None
    status: Optional[str] = None

class FarmerSession(BaseModel):
    phone_number: str
    last_gdb_entry_id: Optional[str] = None
    last_query: Optional[str] = None
    domain: Optional[str] = None
    crop: Optional[str] = None
    state: str = "Maharashtra"
    language: str = "hi"
    awaiting_feedback: bool = False
    last_interaction: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

class FeedbackCreate(BaseModel):
    phone_number: str
    gdb_entry_id: Optional[str] = None
    reply_text: str  # e.g. "1", "2", "yes", "no", button payload
    farmer_notes: Optional[str] = None
    state: Optional[str] = None
    language: Optional[str] = None

class FeedbackRecord(BaseModel):
    feedback_id: str
    phone_hash: str
    gdb_entry_id: str
    is_helpful: bool  # True for 1, False for 2
    raw_reply: str
    crop: str
    domain: str
    state: str
    language: str
    timestamp: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    farmer_notes: Optional[str] = None

class ReviewQueueItem(BaseModel):
    queue_id: str
    gdb_entry_id: str
    crop: str
    domain: str
    question: str
    answer: str
    state: str
    language: str
    total_responses: int
    positive_responses: int
    negative_responses: int
    positive_ratio: float
    flagged_at: str
    status: str = "pending_review"  # pending_review, in_progress, resolved, dismissed
    assigned_reviewer: Optional[str] = "Unassigned"
    reviewer_comments: Optional[str] = None
    action_plan: Optional[str] = None
    updated_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

# WhatsApp Webhook Inbound Schema
class WhatsAppMessage(BaseModel):
    from_: str = Field(..., alias="from")
    id: str
    timestamp: str
    text: Optional[dict] = None
    type: str = "text"
    interactive: Optional[dict] = None

class WhatsAppValue(BaseModel):
    messaging_product: str = "whatsapp"
    messages: Optional[List[dict]] = None
    contacts: Optional[List[dict]] = None

class WhatsAppChange(BaseModel):
    value: dict
    field: str

class WhatsAppEntry(BaseModel):
    id: str
    changes: List[WhatsAppChange]

class WhatsAppWebhookPayload(BaseModel):
    object: str = "whatsapp_business_account"
    entry: List[WhatsAppEntry]

# Simulator Payload
class SimulateQueryRequest(BaseModel):
    phone_number: str = "+919876543210"
    query: str
    state: str = "Maharashtra"
    language: str = "hi"
    gdb_entry_id: Optional[str] = None
    use_emotional_appeal: bool = True

class SimulateFeedbackRequest(BaseModel):
    phone_number: str = "+919876543210"
    reply: str  # "1", "2", "Yes", "No"
    notes: Optional[str] = None
