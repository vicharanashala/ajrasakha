from fastapi import APIRouter, Request, Response, Query, HTTPException, status
from typing import Dict, Any, Optional
import logging

from app.config import settings
from app.services.whatsapp_service import whatsapp_bot_service
from app.models import SimulateQueryRequest, SimulateFeedbackRequest

router = APIRouter(prefix="/whatsapp", tags=["WhatsApp Bot Integration"])
logger = logging.getLogger(__name__)

@router.get("/webhook")
def verify_webhook(
    hub_mode: Optional[str] = Query(None, alias="hub.mode"),
    hub_challenge: Optional[str] = Query(None, alias="hub.challenge"),
    hub_verify_token: Optional[str] = Query(None, alias="hub.verify_token")
):
    """
    Standard Meta WhatsApp Cloud API Webhook Verification Endpoint.
    """
    if hub_mode == "subscribe" and hub_verify_token == settings.WHATSAPP_VERIFY_TOKEN:
        logger.info("WhatsApp webhook verified successfully.")
        return Response(content=hub_challenge, media_type="text/plain")
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Verification token mismatch")

@router.post("/webhook")
def receive_whatsapp_message(payload: Dict[str, Any]):
    """
    Inbound WhatsApp message webhook.
    Handles incoming messages (text replies "1", "2", button clicks, or questions).
    """
    try:
        entries = payload.get("entry", [])
        for entry in entries:
            for change in entry.get("changes", []):
                value = change.get("value", {})
                messages = value.get("messages", [])
                for msg in messages:
                    sender = msg.get("from")
                    msg_type = msg.get("type")
                    text_body = ""
                    
                    if msg_type == "text":
                        text_body = msg.get("text", {}).get("body", "").strip()
                    elif msg_type == "interactive":
                        interactive = msg.get("interactive", {})
                        if interactive.get("type") == "button_reply":
                            text_body = interactive.get("button_reply", {}).get("id", "")
                    
                    if sender and text_body:
                        # Process message in feedback loop
                        result = whatsapp_bot_service.process_incoming_message(
                            phone_number=sender,
                            message_body=text_body
                        )
                        return {"status": "processed", "result": result}
        return {"status": "acknowledged", "detail": "no message to process"}
    except Exception as e:
        logger.exception("Error processing WhatsApp webhook: %s", e)
        return {"status": "error", "message": str(e)}

@router.post("/simulate/query")
def simulate_farmer_query(req: SimulateQueryRequest):
    """
    Simulator endpoint: Simulates a farmer asking a question to AjraSakha,
    receiving the GDB answer and the follow-up feedback prompt (standard or community appeal):
    'Was this helpful? Reply 1 for Yes, 2 for No'.
    """
    result = whatsapp_bot_service.deliver_gdb_answer(
        phone_number=req.phone_number,
        query=req.query,
        gdb_entry_id=req.gdb_entry_id,
        state=req.state,
        language=req.language,
        use_emotional_appeal=req.use_emotional_appeal
    )
    return result

@router.post("/simulate/feedback")
def simulate_farmer_feedback(req: SimulateFeedbackRequest):
    """
    Simulator endpoint: Simulates the farmer replying '1' (Yes) or '2' (No).
    Links the reply directly to the last retrieved GDB entry, evaluates flagging thresholds,
    and returns AjraSakha's confirmation message.
    """
    result = whatsapp_bot_service.process_incoming_message(
        phone_number=req.phone_number,
        message_body=req.reply,
        notes=req.notes
    )
    return result

@router.post("/cron/trigger")
def trigger_reminder_cron(force_all: bool = False):
    """
    Triggers the automated WhatsApp follow-up reminder cron job.
    Scans unanswered queries and dispatches community-appeal reminders.
    """
    from app.services.cron_service import cron_service
    return cron_service.run_unanswered_feedback_scan(force_all=force_all)

@router.get("/cron/metrics")
def get_cron_metrics():
    """
    Retrieves performance and recovery metrics from the WhatsApp reminder cron job.
    """
    from app.services.cron_service import cron_service
    return cron_service.get_cron_metrics()
