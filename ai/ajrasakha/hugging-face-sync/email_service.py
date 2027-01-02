"""Email service for sending HuggingFace sync notifications."""

from __future__ import annotations

import html
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Any

from dotenv import load_dotenv
import requests

load_dotenv()

IST = timezone(timedelta(hours=5, minutes=30))

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s IST %(levelname)s [email] %(message)s",
)
log = logging.getLogger(__name__)

# Email Configuration (Zoho Mail REST API over HTTPS - no SMTP ports needed)
ZOHO_ACCOUNTS_DOMAIN = os.getenv("ZOHO_ACCOUNTS_DOMAIN", "https://accounts.zoho.in").rstrip("/")
ZOHO_MAIL_API_DOMAIN = os.getenv("ZOHO_MAIL_API_DOMAIN", "https://mail.zoho.in").rstrip("/")
ZOHO_CLIENT_ID = os.getenv("ZOHO_CLIENT_ID")
ZOHO_CLIENT_SECRET = os.getenv("ZOHO_CLIENT_SECRET")
ZOHO_MAIL_REFRESH_TOKEN = os.getenv("ZOHO_MAIL_REFRESH_TOKEN")
ZOHO_MAIL_ACCOUNT_ID = os.getenv("ZOHO_MAIL_ACCOUNT_ID")
ALERT_EMAIL_FROM = os.getenv("ALERT_EMAIL_FROM", "zohosyncsage@annam.ai")
HTTP_TIMEOUT = 30
HF_DATASET_LINK = os.getenv(
    "HF_DATASET_LINK",
    "https://huggingface.co/datasets/vicharanashala/ajrasakha-dataset-v1"
)

def _get_notification_emails() -> list[str]:
    """Parse NOTIFICATION_EMAIL env var into a list of emails.
    
    Returns:
        List of email addresses (empty if not configured)
    """
    notif_email = os.getenv("NOTIFICATION_EMAIL", "")
    if not notif_email:
        return []
    return [email.strip() for email in notif_email.split(",") if email.strip()]


def _is_configured() -> bool:
    return all(
        [ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_MAIL_REFRESH_TOKEN, ZOHO_MAIL_ACCOUNT_ID, ALERT_EMAIL_FROM]
    )


def _get_access_token() -> str | None:
    """Exchange the refresh token for a short-lived Zoho Mail access token."""
    resp = requests.post(
        f"{ZOHO_ACCOUNTS_DOMAIN}/oauth/v2/token",
        data={
            "grant_type": "refresh_token",
            "client_id": ZOHO_CLIENT_ID,
            "client_secret": ZOHO_CLIENT_SECRET,
            "refresh_token": ZOHO_MAIL_REFRESH_TOKEN,
        },
        timeout=HTTP_TIMEOUT,
    )
    token = resp.json().get("access_token")
    if not token:
        log.error("Failed to get Zoho Mail access token: %s", resp.text)
    return token


def _send_email(recipients: list[str], subject: str, html_content: str) -> bool:
    """Send an HTML email through the Zoho Mail HTTP API."""
    try:
        token = _get_access_token()
        if not token:
            return False
        resp = requests.post(
            f"{ZOHO_MAIL_API_DOMAIN}/api/accounts/{ZOHO_MAIL_ACCOUNT_ID}/messages",
            headers={
                "Accept": "application/json",
                "Content-Type": "application/json",
                "Authorization": f"Zoho-oauthtoken {token}",
            },
            json={
                "fromAddress": ALERT_EMAIL_FROM,
                "toAddress": ",".join(recipients),
                "subject": subject,
                "content": html_content,
                "mailFormat": "html",
            },
            timeout=HTTP_TIMEOUT,
        )
        if resp.json().get("status", {}).get("code") == 200:
            return True
        log.error("Zoho Mail API rejected the email: %s", resp.text)
        return False
    except Exception as e:
        log.error("Failed to send email: %s", e)
        return False


def send_sync_notification(
    existing_rows: int,
    new_rows: int,
    newly_added: int,
    sync_time: datetime | None = None,
    error: str | None = None,
) -> bool:
    """Send email notification about sync completion.

    Args:
        existing_rows: Number of rows in dataset before sync
        new_rows: Number of rows after sync (total)
        newly_added: Difference (new_rows - existing_rows)
        sync_time: Timestamp of sync
        error: Optional error message if sync failed

    Returns:
        True if email sent successfully, False otherwise
    """
    if not _is_configured():
        log.warning(
            "Email configuration missing. Set ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, "
            "ZOHO_MAIL_REFRESH_TOKEN, ZOHO_MAIL_ACCOUNT_ID in .env"
        )
        return False

    recipient_emails = _get_notification_emails()
    if not recipient_emails:
        log.warning("No notification emails configured. Set NOTIFICATION_EMAIL in .env")
        return False

    if error:
        return _send_error_email(error, sync_time)

    sync_time = sync_time or datetime.now(IST)
    subject = f"HF Sync Completed - {sync_time.strftime('%Y-%m-%d %H:%M')} IST"
    html_content = _build_success_html(existing_rows, new_rows, newly_added, sync_time)

    if _send_email(recipient_emails, subject, html_content):
        log.info("Email notification sent successfully to %s", recipient_emails)
        return True
    return False


def _build_success_html(
    existing_rows: int,
    new_rows: int,
    newly_added: int,
    sync_time: datetime,
) -> str:
    """Build HTML email body for successful sync - pure inline CSS."""
    formatted_time = sync_time.strftime('%B %d, %Y at %I:%M %p')
    change_indicator = f"+{newly_added:,}" if newly_added >= 0 else str(newly_added)
    change_color = "#10B981" if newly_added >= 0 else "#EF4444"
    
    return f"""<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#F3F4F6;font-family:Arial,sans-serif;">
<div style="max-width:500px;margin:0 auto;">
<div style="background:linear-gradient(135deg,#667EEA,#764BA2);padding:12px 16px;color:#fff;">
<span style="font-size:13px;font-weight:600;">HuggingFace Sync Complete</span>
<span style="background:#10B981;color:#fff;font-size:10px;padding:2px 6px;border-radius:8px;margin-left:6px;">✓ SUCCESS</span>
<p style="margin:4px 0 0;font-size:10px;opacity:0.9;">{formatted_time} IST</p>
</div>
<div style="padding:10px 16px;">
<table width="100%" cellpadding="0" cellspacing="0"><tr>
<td width="33%" style="padding-right:6px;"><table width="100%" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:4px;"><tr><td style="padding:8px 4px;text-align:center;">
<div style="font-size:18px;font-weight:bold;color:#667EEA;">{existing_rows:,}</div>
<div style="font-size:10px;color:#666;">Existing Rows</div>
</td></tr></table></td>
<td width="33%" style="padding:0 3px;"><table width="100%" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:4px;"><tr><td style="padding:8px 4px;text-align:center;">
<div style="font-size:18px;font-weight:bold;color:#667EEA;">{new_rows:,}</div>
<div style="font-size:10px;color:#666;">New Rows</div>
</td></tr></table></td>
<td width="33%" style="padding-left:6px;"><table width="100%" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:4px;"><tr><td style="padding:8px 4px;text-align:center;">
<div style="font-size:18px;font-weight:bold;color:{change_color};">{change_indicator}</div>
<div style="font-size:10px;color:#666;">Newly Added</div>
</td></tr></table></td>
</tr></table>
</div>
<div style="padding:0 16px 10px;">
<p style="margin:0;font-size:11px;color:#333;">Synced to HuggingFace.<br><a href="{HF_DATASET_LINK}" style="color:#667EEA;">{HF_DATASET_LINK}</a></p>
</div>
<div style="border-top:1px solid #E5E7EB;padding:8px 16px;text-align:center;">
<p style="margin:0;font-size:9px;color:#999;">Ajrasakha Agri Platform</p>
</div>
</div>
</body>
</html>"""


def _send_error_email(error: str, sync_time: datetime | None) -> bool:
    """Send email notification for failed sync."""
    if not _is_configured():
        return False

    recipient_emails = _get_notification_emails()
    if not recipient_emails:
        return False

    sync_time = sync_time or datetime.now(IST)
    subject = f"HF Sync Failed - {sync_time.strftime('%Y-%m-%d %H:%M')} IST"
    html_content = _build_error_html(error, sync_time)

    if _send_email(recipient_emails, subject, html_content):
        log.info("Error email notification sent successfully to %s", recipient_emails)
        return True
    return False


def _build_error_html(error: str, sync_time: datetime) -> str:
    """Build HTML email body for failed sync - pure inline CSS."""
    formatted_time = sync_time.strftime('%B %d, %Y at %I:%M %p')
    error_escaped = html.escape(error)
    
    return f"""<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#F4F5F7;font-family:Arial,sans-serif;">
<div style="max-width:500px;margin:0 auto;">
<div style="background:#D93025;padding:12px 16px;color:#fff;">
<span style="font-size:13px;font-weight:600;">⚠ HuggingFace Sync Failed</span>
<p style="margin:4px 0 0;font-size:10px;opacity:0.9;">{formatted_time} IST</p>
</div>
<div style="background:#FEF2F2;border:1px solid #FECACA;border-radius:4px;padding:12px;margin:12px 16px;font-family:monospace;font-size:11px;color:#D93025;white-space:pre-wrap;">{error_escaped}</div>
<div style="border-top:1px solid #E8EAED;padding:8px 16px;text-align:center;">
<p style="margin:0;font-size:9px;color:#999;">Ajrasakha Agri Platform</p>
</div>
</div>
</body>
</html>"""
