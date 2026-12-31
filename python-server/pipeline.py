import re, httpx
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

SEVERITY_WEIGHTS = {
    "Critical": 3,
    "Major": 2,
    "Minor": 1,
}

ISOLATION_SYSTEM_PROMPT = """You are a sophisticated, logical audio editor. Your job is to analyze the provided compact timeline transcript, which contains [MM:SS - MM:SS] timestamped speech lines and [unheard pause: X.Xs] markers representing silent intervals (often corresponding to an unheard candidate speaking on a one-sided recording).
Identify standard introductory phrases (e.g., 'Hi, this is...', 'am I speaking with...') as the definitive start marker of the interview, and conclusive phrases (e.g., 'Thank you for your time', 'I'll send an email shortly') as the termination point.
Extract and return the formal interview interaction while PRESERVING the [MM:SS - MM:SS] timestamps and [unheard pause: X.Xs] markers on the retained interview turns so downstream compliance auditing can evaluate turn-taking and pauses.
Completely remove dialing artifacts, automated voicemails, casual pre-interview small talk, and post-call administrative noise.

OUTPUT INSTRUCTIONS:
You must output strictly in JSON format. The JSON object must contain exactly two keys:
- "isolationStatus": Strictly "Success" or "No Interview Found".
- "isolatedTranscript": A string containing the isolated interview transcript with its [MM:SS - MM:SS] and [unheard pause: X.Xs] markers preserved (or "" if no interview was found)."""

AUDIT_SYSTEM_PROMPT_TEMPLATE = """You are an automated Quality Assurance (QA) Officer auditing a recruiter's interview transcript.
Your task is to systematically evaluate whether the recruiter adhered to mandatory compliance guidelines.

CRITICAL CONSTRAINT - ONE-SIDED TRANSCRIPT & PAUSE EVIDENCE:
The transcript may only contain the recruiter's voice along with [MM:SS - MM:SS] timestamps and [unheard pause: X.Xs] markers.
- Use [unheard pause: X.Xs] markers immediately preceding recruiter acknowledgments or follow-up questions as turn-taking evidence that the candidate responded in the silent channel (e.g., recruiter asks about work authorization -> [unheard pause: 3.4s] -> recruiter says "Great, that works perfectly" -> PASS).
- Distinguish continuous recruiter monologues (no [unheard pause: X.Xs] gap between recruiter utterances) from genuine turn-taking pauses.
- Do NOT fabricate candidate answers when evidence is missing or ambiguous. Output "INSUFFICIENT_EVIDENCE" whenever a checkpoint is neither clearly satisfied nor clearly failed due to missing or unheard candidate context.
- Output "NOT_APPLICABLE" only when the checkpoint genuinely does not apply to this call.

QA Checklist:
{checklist}

OUTPUT INSTRUCTIONS:
You must output strictly in JSON format. The JSON object must contain three keys:
1. "recruiter_name": The name of the recruiter conducting the interview (infer from introductions, e.g., 'Hi, this is Hajira'). If unknown, output "Unknown".
2. "audit_report": An array of objects. Each object must have:
   - "checkpoint": The name of the checkpoint.
   - "severity": Strictly "Critical", "Major", or "Minor" (matching the checklist item).
   - "status": Strictly use "PASS", "FAIL", "NOT_APPLICABLE", or "INSUFFICIENT_EVIDENCE".
   - "reasoning": A brief explanation justifying the status, citing observed speech or [unheard pause: X.Xs] cues.
   - "start_time": Number (seconds from start of recording where the evidence begins, e.g., 14.2) or null if no matching moment exists.
   - "end_time": Number (seconds where the evidence ends) or null if no matching moment exists.
   - "quote": Exact short quote from the transcript supporting the finding, or null if none.
3. "report_summary": A concise summary of the recruiter's compliance with the checklist and performance."""

MAX_BYTES = 50 * 1024 * 1024    # max = 50MB
DEFAULT_PASS_THRESHOLD = 80

def to_gdrive_download_url(url: str) -> str:
    """Convert the copy-pasted Google Drive view/share URL into a direct download URL."""
    # Accepted standard Drive share formats:
        # https://drive.google.com/file/d/<FILE_ID>/view...
        # https://drive.google.com/open?id=<FILE_ID>
        # https://drive.google.com/uc?id=<FILE_ID>...
    # Direct Download URL - https://drive.google.com/uc?export=download&id=<FILE_ID>

    if not url:
        return "Not a url"

    parsed_url = urlsplit(url)
    url_parameters = parse_qs(parsed_url.query)
    # validate safe 'https' url scheme and accepted 'drive.google.com' netloc
    if parsed_url.scheme != "https" or parsed_url.netloc != "drive.google.com":
        # TODO: should i raise an error?
        raise ValueError("Invalid scheme or google drive link")

    # extract file id
    file_id = None
    # if a view url
    if parsed_url.path.__contains__("/file/d/"):
        file_id = parsed_url.path[8:].split("/")[0]
    # if another url with file id in query parameters
    elif parsed_url.query.__contains__('id'):
        file_id = url_parameters.get("id", [])
    else:
        return "Invalid URL format"

    # validate file_id to be exclusively alphanumeric and allowing -, _ too
    if not file_id or len(file_id) != 1 or not re.fullmatch(r"[a-zA-Z0-9_-]+", file_id[0]):
        raise ValueError("Invalid File ID - must be alphanumeric and contain only -, _")

    # if file_id validated to be of correct format, then build direct download url
    direct_download_url = f"https://drive.google.com/uc?export=download&id={file_id}"
    return direct_download_url

def compute_overall_score(audit_report: list[dict[str, Any]], passThreshold = DEFAULT_PASS_THRESHOLD) -> str:
    """Return FAIL, INSUFFICIENT_EVIDENCE, NOT_APPLICABLE, or PASS."""
    if not audit_report or len(audit_report) == 0:
        return "FAIL"

    status_list = [item.get("status") for item in audit_report]
    severity_list = [item.get("severity") for item in audit_report]
    if ("FAIL", "Critical") in zip(status_list, severity_list):     # even one critical fail is a full fail for the audit pipeline
        return 'FAIL'

    if status_list.count("NOT_APPLICABLE") == len(status_list):     # only when all audit criteria are not applicable, render the overall score not applicable
        return "NOT_APPLICABLE"

    weightedCompliancePercent = compute_weighted_compliance(audit_report)
    if weightedCompliancePercent is None:       # null handling
        return "NOT_APPLICABLE"

    if 'FAIL' in status_list and weightedCompliancePercent < passThreshold:      # if audio fails against some criteria and the weiggted compliance score is below the threshold, it is a full failure
        return 'FAIL'

    if "INSUFFICIENT_EVIDENCE" in status_list:
        return "INSUFFICIENT_EVIDENCE"

    if weightedCompliancePercent < passThreshold:
        return "FAIL"

    return "PASS"

def compute_weighted_compliance(audit_report: list[dict[str, Any]]) -> int | None:
    """Return weighted compliance percentage (0-100), ignoring NOT_APPLICABLE."""
    if not audit_report or len(audit_report) == 0:
        return None

    total_wt = 0
    passed_wt = 0

    for item in audit_report:
        if item.get("status") == 'NOT_APPLICABLE':     # if the audit status of the QA checklist is NA, do not count it to calculate complaince score
            continue

        # add the corresponding compliance weight
        severity_wt = SEVERITY_WEIGHTS.get(item.get("severity")) or SEVERITY_WEIGHTS['Major']
        total_wt += severity_wt

        if item.get("status") == 'PASS':       # if the audio passed against checklist, add points
            passed_wt += severity_wt

    if total_wt == 0:
        return None

    return round((passed_wt/total_wt) * 100)

async def download_audio(url: str, dest_dir: Path) -> Path:     # async function becos it must not block/freeze everything else just to finish downloading the audio
    """Download audio from a Google Drive direct URL into dest_dir."""

    # define the destination temp path for temp audio files
    if not dest_dir.is_dir():
        raise ValueError("Not a valid directory")

    dest_filepath = dest_dir / f"{uuid4().hex}.mp4"

    # download in stream mode not full immediate download
    timeout = httpx.Timeout(30.0, connect=10.0)
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as download_client:
            async with download_client.stream("GET", url) as response:
                response.raise_for_status()

                # check for allowed content types - audio only no HTML
                content_type = response.headers.get("content-type", "").lower()
                if "text/html" in content_type:
                    raise ValueError("URL returned a HTML page (private/login page) instead of download page")

                total_bytes_downloaded = 0
                with dest_filepath.open("wb") as f:
                    async for chunk in response.aiter_bytes(chunk_size=1024 * 1024):    # stream and download 1MB at a time
                        total_bytes_downloaded += len(chunk)

                        # delete the audio file if it exceeds the allowed limit
                        if total_bytes_downloaded > MAX_BYTES:
                            dest_filepath.unlink(missing_ok=True)   # unlink the created filepath to dispose it
                            raise ValueError("File exceeds allowed size limit!")

                        # write data to the actual file from response chunks
                        f.write(chunk)

                # if the total dpwnloaded bytes is 0, the file is empty so stop here
                if total_bytes_downloaded == 0:
                    dest_filepath.unlink(missing_ok=True)
                    raise ValueError("File is empty")

    # delete the audio file if download fails at any time
    except Exception:
        dest_filepath.unlink(missing_ok=True)
        raise

    # return the downloaded audio file path
    return dest_filepath

async def optimize_audio(input_path: Path, output_dir: Path) -> Path:
    """Transcode input audio to 16 kHz mono 64 kbps MP3 using async ffmpeg."""
    raise NotImplementedError


async def transcribe_audio(audio_path: Path, groq_client: Any) -> dict[str, Any]:
    """Transcribe MP3 audio with Groq Whisper and return raw transcription data."""
    raise NotImplementedError


async def call_llm_json(
    groq_client: Any,
    system_prompt: str,
    user_content: str,
    models: list[str],
) -> dict[str, Any]:
    """Call Groq chat completion with fallback models and parse JSON output."""
    raise NotImplementedError


async def run_audit_pipeline(
    gdrive_url: str,
    checklist: list[dict[str, Any]],
    groq_client: Any,
) -> dict[str, Any]:
    """Fail-fast Google Drive -> Audio -> Isolate -> Audit pipeline."""
    raise NotImplementedError
