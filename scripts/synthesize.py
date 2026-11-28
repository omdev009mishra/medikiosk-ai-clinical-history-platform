#!/usr/bin/env python3
"""
MediKiosk Neural Speech Synthesizer
Generates ultra-high fidelity neural audio using Microsoft Neural TTS.
Optimized for Indian English (en-IN-NeerjaNeural / en-IN-PrabhatNeural)
and Hindi (hi-IN-SwaraNeural / hi-IN-MadhurNeural).
Includes clinical phonetic normalization for Indian outpatient medicine.
"""

import sys
import os
import argparse
import asyncio
import base64
import re
import json

# Try to import edge_tts from local venv or system
try:
    import edge_tts
except ImportError:
    # Check speech-service/.venv
    venv_site = os.path.join(os.path.dirname(__file__), "..", "speech-service", ".venv", "lib")
    if os.path.exists(venv_site):
        for p in os.listdir(venv_site):
            site_pkgs = os.path.join(venv_site, p, "site-packages")
            if os.path.exists(site_pkgs) and site_pkgs not in sys.path:
                sys.path.insert(0, site_pkgs)
    import edge_tts

# Medical & Indian phonetic normalization
MEDICAL_PRONUNCIATION_RULES = [
    # Medicine names with numbers
    (r"\bDolo\s*650\b", "Dolo six-fifty"),
    (r"\bCrocin\s*650\b", "Crocin six-fifty"),
    (r"\bCalpol\s*650\b", "Calpol six-fifty"),
    (r"\bPan[- ]?D\b", "Pan D"),
    (r"\bGlycomet\s*GP\s*1\b", "Glycomet GP one"),
    (r"\bGlycomet\s*GP\s*2\b", "Glycomet GP two"),
    (r"\bTelma\s*40\b", "Telma forty"),
    (r"\bTelma\s*H\b", "Telma H"),
    (r"\bAmlodac\s*5\b", "Amlodac five"),
    (r"\bAugmentin\s*625\b", "Augmentin six twenty-five"),
    (r"\bAzithral\s*500\b", "Azithral five hundred"),
    (r"\bEcosprin\s*75\b", "Ecosprin seventy-five"),
    (r"\bEcosprin\s*150\b", "Ecosprin one-fifty"),

    # Clinical abbreviations
    (r"\bBP\b", "blood pressure"),
    (r"\bECG\b", "E C G"),
    (r"\bEKG\b", "E K G"),
    (r"\bOPD\b", "outpatient department"),
    (r"\bmg\b", "milligrams"),
    (r"\bml\b", "milliliters"),
    (r"\btab\b", "tablet"),
    (r"\btabs\b", "tablets"),
    (r"\bcap\b", "capsule"),
    (r"\bcaps\b", "capsules"),
    (r"\bdr\.\s*|dr\b", "Doctor "),
    (r"\bdept\.\b", "department"),
    (r"\bgovt\.\b", "government"),

    # Indian outpatient expressions & clarity
    (r"\bghabrahat\b", "restlessness or anxiety"),
    (r"\bchakkar\b", "dizziness"),
    (r"\bjalan\b", "burning sensation"),
]

VOICE_MAP = {
    # Indian English
    "en": "en-IN-NeerjaNeural",
    "en-in": "en-IN-NeerjaNeural",
    "en-female": "en-IN-NeerjaNeural",
    "en-male": "en-IN-PrabhatNeural",
    "en-expressive": "en-IN-NeerjaExpressiveNeural",

    # Hindi
    "hi": "hi-IN-SwaraNeural",
    "hi-in": "hi-IN-SwaraNeural",
    "hi-female": "hi-IN-SwaraNeural",
    "hi-male": "hi-IN-MadhurNeural",

    # Regional Indian
    "mr": "mr-IN-AarohiNeural",
    "bn": "bn-IN-TanishaaNeural",
    "ta": "ta-IN-PallaviNeural",
    "te": "te-IN-ShrutiNeural",
    "gu": "gu-IN-DhwaniNeural",
    "kn": "kn-IN-SapnaNeural",
    "ml": "ml-IN-SobhanaNeural",
    "ur": "ur-IN-GulNeural",
}

def normalize_clinical_text(text: str, language: str = "en") -> str:
    """Pre-processes text for gentle, natural conversational healthcare delivery."""
    text = text.strip()
    if not text:
        return ""

    if language.startswith("en"):
        for pattern, replacement in MEDICAL_PRONUNCIATION_RULES:
            text = re.sub(pattern, replacement, text, flags=re.IGNORECASE)

    # Clean up formatting, asterisks, brackets that TTS might read literally
    text = re.sub(r"[\*\_]", "", text)
    text = re.sub(r"\s+", " ", text)
    # Ensure natural pause on commas and ellipses
    text = text.replace("...", ". ").replace("—", ", ")

    return text.strip()

def resolve_voice(requested_voice: str = None, language: str = "en", gender: str = "female") -> str:
    if requested_voice and requested_voice in VOICE_MAP.values():
        return requested_voice
    
    key = language.lower().split("-")[0]
    if gender.lower() == "male":
        male_key = f"{key}-male"
        if male_key in VOICE_MAP:
            return VOICE_MAP[male_key]
    
    return VOICE_MAP.get(key, "en-IN-NeerjaNeural")

async def synthesize(
    text: str,
    voice: str,
    rate: str = "+0%",
    pitch: str = "+0Hz",
    output_path: str = None
) -> bytes:
    communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
    audio_chunks = []
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio_chunks.append(chunk["data"])
    
    audio_bytes = b"".join(audio_chunks)
    if output_path:
        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        with open(output_path, "wb") as f:
            f.write(audio_bytes)
    return audio_bytes

def main():
    parser = argparse.ArgumentParser(description="MediKiosk Neural Voice Synthesizer")
    parser.add_argument("--text", required=True, help="Text to speak")
    parser.add_argument("--voice", default="en-IN-NeerjaNeural", help="Neural voice name")
    parser.add_argument("--language", default="en", help="Language code")
    parser.add_argument("--gender", default="female", help="Voice gender (female/male)")
    parser.add_argument("--rate", default="-4%", help="Speech rate adjustment (e.g. -4% for gentle pacing)")
    parser.add_argument("--pitch", default="+0Hz", help="Pitch adjustment")
    parser.add_argument("--output", help="Output audio file path")
    parser.add_argument("--base64", action="store_true", help="Output base64 to stdout")
    parser.add_argument("--json", action="store_true", help="Output JSON with metadata")

    args = parser.parse_args()

    clean_text = normalize_clinical_text(args.text, args.language)
    voice = resolve_voice(args.voice, args.language, args.gender)

    try:
        audio_bytes = asyncio.run(synthesize(
            text=clean_text,
            voice=voice,
            rate=args.rate,
            pitch=args.pitch,
            output_path=args.output
        ))

        if args.base64:
            b64 = base64.b64encode(audio_bytes).decode("ascii")
            if args.json:
                print(json.dumps({
                    "success": True,
                    "voice": voice,
                    "language": args.language,
                    "mimeType": "audio/mp3",
                    "audioBase64": b64,
                    "byteLength": len(audio_bytes),
                    "normalizedText": clean_text
                }))
            else:
                sys.stdout.write(b64)
        elif not args.output:
            # write raw bytes to stdout
            sys.stdout.buffer.write(audio_bytes)
    except Exception as e:
        if args.json:
            print(json.dumps({"success": False, "error": str(e)}))
        else:
            sys.stderr.write(f"Error: {e}\n")
        sys.exit(1)

if __name__ == "__main__":
    main()
