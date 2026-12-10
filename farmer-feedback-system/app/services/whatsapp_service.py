import hashlib
import uuid
from datetime import datetime, timezone
from typing import Optional, Dict, Any, Tuple
import logging

from app.database import get_db
from app.models import FeedbackRecord
from app.services.flagging_service import evaluate_and_flag_entry

logger = logging.getLogger(__name__)

# Multilingual Follow-up Prompts & Feedback Confirmation
LOCALIZED_PROMPTS = {
    "en": {
        "follow_up_standard": "Was this helpful?\nReply *1* for Yes, *2* for No",
        "follow_up_emotional": (
            "🌾 *Farmer Brother, your single honest reply protects 10,000 fellow farmers in our community!*\n"
            "By telling us if this worked, you ensure other farmers don't lose their crops.\n\n"
            "👉 *Did this advice help you?*\n"
            "Reply *1* for Yes | *2* for No"
        ),
        "btn_yes": "1 - Yes 👍",
        "btn_no": "2 - No 👎",
        "thank_you": "🌾 *Thank you, Farmer Brother!* Your input strengthens our entire farming community and helps our agri-scientists deliver better advice.",
        "clarify": "Please reply *1* (Helpful) or *2* (Not helpful), or send a new farming question."
    },
    "hi": {
        "follow_up_standard": "क्या यह जानकारी आपके लिए उपयोगी थी?\n*हाँ* के लिए *1*, *नहीं* के लिए *2* लिखकर भेजें।",
        "follow_up_emotional": (
            "🌾 *किसान भाई, आपका सिर्फ एक जवाब आपके जैसे 10,000 किसान भाइयों की फसल बर्बाद होने से बचा सकता है!*\n"
            "आपका एक सच हमारे पूरे किसान समुदाय का बड़ा नुकसान टाल सकता है।\n\n"
            "👉 *क्या यह सलाह आपके काम आई?*\n"
            "*हाँ* के लिए *1* | *नहीं* के लिए *2* लिखकर भेजें।"
        ),
        "btn_yes": "1 - हाँ 👍",
        "btn_no": "2 - नहीं 👎",
        "thank_you": "🌾 *किसान भाई, आपके सहयोग के लिए कोटि-कोटि धन्यवाद!* आपकी इस राय से हज़ारों किसान भाइयों को सही और सटीक उपाय मिलेगा।",
        "clarify": "कृपया मदद के लिए *1* (हाँ) या *2* (नहीं) भेजें, या अपनी अगली कृषि समस्या पूछें।"
    },
    "mr": {
        "follow_up_standard": "ही माहिती आपल्यासाठी उपयुक्त ठरली का?\n*होय* साठी *1*, *नाही* साठी *2* पाठवा.",
        "follow_up_emotional": (
            "🌾 *शेतकरी बांधवांनो, तुमचा फक्त एक प्रामाणिक अभिप्राय इतर 10,000 शेतकरी बांधवांचे नुकसान टाळू शकतो!*\n"
            "तुमच्या एका उत्तरामुळे इतर शेतकऱ्यांना योग्य सल्ला मिळण्यास मदत होईल.\n\n"
            "👉 *ही माहिती आपल्यासाठी उपयुक्त ठरली का?*\n"
            "*होय* साठी *1* | *नाही* साठी *2* पाठवा."
        ),
        "btn_yes": "1 - होय 👍",
        "btn_no": "2 - नाही 👎",
        "thank_you": "🌾 *शेतकरी बांधवांनो, मनापासून धन्यवाद!* आपल्या या अभिप्रायामुळे कृषी तज्ज्ञांना सर्व शेतकऱ्यांसाठी योग्य मार्गदर्शन करण्यास मोठी मदत होईल.",
        "clarify": "कृपया *1* (उपयुक्त) किंवा *2* (नाही) निवडा किंवा आपला नवीन प्रश्न विचारा."
    },
    "te": {
        "follow_up_standard": "ఈ సమాచారం మీకు ఉపయోగపడిందా?\n*అవును* కోసం *1*, *కాదు* కోసం *2* అని ప్రత్యుత్తరం ఇవ్వండి.",
        "follow_up_emotional": (
            "🌾 *రైతు సోదరా, మీ ఒక్క సమాధానం తోటి 10,000 మంది రైతు సోదరుల పంటలను కాపాడగలదు!*\n"
            "మీ సహాయం ఇతర రైతులకు ఎంతో మేలు చేస్తుంది.\n\n"
            "👉 *ఈ సలహా మీకు ఉపయోగపడిందా?*\n"
            "*అవును* కోసం *1* | *కాదు* కోసం *2* పంపండి."
        ),
        "btn_yes": "1 - అవును 👍",
        "btn_no": "2 - కాదు 👎",
        "thank_you": "🌾 *ధన్యవాదాలు రైతు సోదరా!* మీ ఈ స్పందన మన వ్యవసాయ సమాజానికి ఎంతో ప్రయోజనకరం.",
        "clarify": "దయచేసి *1* (సహాయకరమైనది) లేదా *2* (కాదు) పంపండి లేదా కొత్త ప్రశ్నను అడగండి."
    },
    "ta": {
        "follow_up_standard": "விவசாயி தோழரே, இந்த ஆலோசனை உங்களுக்கு உதவியாக இருந்ததா?\n*ஆம்* எனில் *1*, *இல்லை* எனில் *2* என பதிலளிக்கவும்.",
        "follow_up_emotional": (
            "🌾 *விவசாயி தோழரே, உங்கள் ஒரே ஒரு பதில் நம் பகுதி 10,000 விவசாய சகோதரர்களின் பயிர்களை பாதுகாக்க உதவும்!*\n"
            "உங்கள் கருத்து நமது உழவர் சமுதாயத்தின் பெரும் இழப்பைத் தடுக்கும்.\n\n"
            "👉 *இந்த ஆலோசனை உங்கள் பயிருக்கு பலனளித்ததா?*\n"
            "*ஆம்* எனில் *1* | *இல்லை* எனில் *2* என பதிலளிக்கவும்."
        ),
        "btn_yes": "1 - ஆம் 👍",
        "btn_no": "2 - இல்லை 👎",
        "thank_you": "🌾 *விவசாயி தோழரே, உங்கள் பங்களிப்பிற்கு மனமார்ந்த நன்றி!* உங்கள் பதில் ஆயிரக்கணக்கான விவசாயிகளுக்கு சிறந்த வழிகாட்டலை வழங்கும்.",
        "clarify": "தயவுசெய்து *1* (ஆம் - பயனுள்ளது) அல்லது *2* (இல்லை) என அனுப்பவும் அல்லது உங்கள் அடுத்த விவசாய கேள்வியைக் கேட்கவும்."
    }
}

def get_text_templates(lang: str, use_emotional: bool = True) -> dict:
    base = LOCALIZED_PROMPTS.get(lang.lower(), LOCALIZED_PROMPTS["en"])
    chosen_prompt = base["follow_up_emotional"] if use_emotional else base["follow_up_standard"]
    return {**base, "follow_up": chosen_prompt}

def hash_phone(phone: str) -> str:
    """Anonymize phone number for privacy preservation (GDPR/Data Privacy)."""
    clean_phone = "".join(filter(str.isdigit, phone))
    return f"FARMER-{hashlib.sha256(clean_phone.encode()).hexdigest()[:10]}"

def parse_feedback_reply(text: str) -> Optional[bool]:
    """
    Parses various farmer reply formats into boolean (True: Helpful, False: Not Helpful).
    Supports:
    - Numbers: "1", "2"
    - English: "yes", "no", "y", "n"
    - Hindi: "हाँ", "हां", "नहीं", "ना"
    - Marathi: "होय", "नाही"
    - Telugu: "అవును", "కాదు"
    - Emojis: "👍", "👎"
    - Button Payloads: "FEEDBACK_YES", "FEEDBACK_NO"
    """
    cleaned = text.strip().lower()
    
    positive_tokens = {
        "1", "yes", "y", "helpful", "good", "true", "haan", "ha", 
        "हाँ", "हां", "होय", "हो", "అవును", "ஆம்", "ஆமாம்", "சரி", "👍", 
        "feedback_yes", "1 - yes", "1 - हाँ", "1 - होय", "1 - ஆம்", "1 - ஆமாம்"
    }
    
    negative_tokens = {
        "2", "no", "n", "unhelpful", "bad", "false", "nahi", "na", 
        "नहीं", "नाही", "ना", "కాదు", "இல்லை", "இல்ல", "வேண்டாம்", "👎", 
        "feedback_no", "2 - no", "2 - नहीं", "2 - नाही", "2 - இல்லை"
    }

    if cleaned in positive_tokens or any(cleaned.startswith(p) for p in ["1", "yes", "haan", "होय", "हाँ", "ஆம்", "ஆமாம்"]):
        return True
    if cleaned in negative_tokens or any(cleaned.startswith(p) for p in ["2", "no", "nahi", "नाही", "नहीं", "இல்லை", "இல்ல"]):
        return False
        
    return None

class WhatsAppBotService:
    def __init__(self):
        pass

    def deliver_gdb_answer(
        self,
        phone_number: str,
        query: str,
        gdb_entry_id: Optional[str] = None,
        state: str = "Maharashtra",
        language: str = "hi",
        use_emotional_appeal: bool = True
    ) -> Dict[str, Any]:
        """
        Simulates AjraSakha answering a farmer query from GDB and 
        sending the follow-up feedback prompt with community/emotional appeal.
        """
        db = get_db()
        
        # 1. Fetch matching GDB entry
        entry = None
        if gdb_entry_id:
            entry = db["gdb_entries"].find_one({"entry_id": gdb_entry_id})
            
        if not entry:
            # Query match or fallback
            entry = db["gdb_entries"].find_one({
                "$or": [
                    {"question": {"$regex": query.split()[0] if query else "cotton", "$options": "i"}},
                    {"crop": {"$regex": query.split()[0] if query else "cotton", "$options": "i"}}
                ]
            })
            
        if not entry:
            # Return any active entry as fallback
            entry = db["gdb_entries"].find_one({"status": "active"}) or db["gdb_entries"].find_one()
            
        if not entry:
            return {"error": "No GDB entry found in database."}

        # Determine effective language & state
        eff_lang = entry.get("language", language or "en")
        eff_state = entry.get("state", state or "Maharashtra")
        templates = get_text_templates(eff_lang, use_emotional=use_emotional_appeal)

        # 2. Update farmer session in DB
        session_data = {
            "phone_number": phone_number,
            "last_gdb_entry_id": entry["entry_id"],
            "last_query": query,
            "crop": entry.get("crop", "General"),
            "domain": entry.get("domain", "General Advisory"),
            "state": eff_state,
            "language": eff_lang,
            "awaiting_feedback": True,
            "last_interaction": datetime.now(timezone.utc).isoformat()
        }
        db["farmer_sessions"].update_one(
            {"phone_number": phone_number},
            {"$set": session_data},
            upsert=True
        )

        # 3. Format message payload (Answer + Feedback prompt)
        answer_text = (
            f"🌱 *AjraSakha Agri Advisory*\n\n"
            f"*Q:* {entry['question']}\n\n"
            f"*A:* {entry['answer']}\n\n"
            f"─────────────────────\n"
            f"{templates['follow_up']}"
        )

        interactive_buttons = [
            {"id": "FEEDBACK_YES", "title": templates["btn_yes"]},
            {"id": "FEEDBACK_NO", "title": templates["btn_no"]}
        ]

        return {
            "phone_number": phone_number,
            "gdb_entry_id": entry["entry_id"],
            "crop": entry.get("crop"),
            "domain": entry.get("domain"),
            "question": entry["question"],
            "answer": entry["answer"],
            "follow_up_prompt": templates["follow_up"],
            "full_message": answer_text,
            "interactive_buttons": interactive_buttons,
            "awaiting_feedback": True,
            "language": eff_lang,
            "state": eff_state
        }

    def process_incoming_message(
        self,
        phone_number: str,
        message_body: str,
        notes: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Receives an incoming message from WhatsApp (farmer's text or button response).
        If awaiting feedback, links reply directly to the last retrieved GDB entry.
        """
        db = get_db()
        session = db["farmer_sessions"].find_one({"phone_number": phone_number})

        if not session or not session.get("awaiting_feedback"):
            # Not currently in feedback prompt state; treat as fresh farmer query
            return self.deliver_gdb_answer(
                phone_number=phone_number,
                query=message_body,
                state=session.get("state", "Maharashtra") if session else "Maharashtra",
                language=session.get("language", "hi") if session else "hi"
            )

        # 1. Parse feedback response (1 or 2, Yes or No)
        feedback_val = parse_feedback_reply(message_body)
        lang = session.get("language", "hi")
        templates = get_text_templates(lang)

        if feedback_val is None:
            # Unclear input: ask clarification or allow new query
            return {
                "status": "clarification_needed",
                "phone_number": phone_number,
                "reply_message": templates["clarify"],
                "awaiting_feedback": True
            }

        # 2. Store Feedback Record linked to GDB entry
        gdb_entry_id = session.get("last_gdb_entry_id")
        entry = db["gdb_entries"].find_one({"entry_id": gdb_entry_id}) or {}

        feedback_id = f"FB-{uuid.uuid4().hex[:8].upper()}"
        feedback_doc = {
            "feedback_id": feedback_id,
            "phone_hash": hash_phone(phone_number),
            "gdb_entry_id": gdb_entry_id,
            "is_helpful": feedback_val,
            "raw_reply": message_body,
            "crop": session.get("crop") or entry.get("crop", "General"),
            "domain": session.get("domain") or entry.get("domain", "General Advisory"),
            "state": session.get("state") or entry.get("state", "Maharashtra"),
            "language": lang,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "farmer_notes": notes
        }
        db["feedback"].insert_one(feedback_doc)

        # 3. Mark session as feedback received
        db["farmer_sessions"].update_one(
            {"phone_number": phone_number},
            {"$set": {
                "awaiting_feedback": False,
                "last_interaction": datetime.now(timezone.utc).isoformat()
            }}
        )

        # 4. Trigger automated flagging evaluation for this GDB entry
        flag_result = evaluate_and_flag_entry(gdb_entry_id)

        return {
            "status": "success",
            "feedback_id": feedback_id,
            "gdb_entry_id": gdb_entry_id,
            "is_helpful": feedback_val,
            "reply_message": templates["thank_you"],
            "flagged_for_review": flag_result.get("flagged", False),
            "flag_reason": flag_result.get("reason"),
            "positive_ratio": flag_result.get("positive_ratio"),
            "total_responses": flag_result.get("total_responses")
        }

whatsapp_bot_service = WhatsAppBotService()
