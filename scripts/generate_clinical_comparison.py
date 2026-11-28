#!/usr/bin/env python3
"""
Generates the 5 required clinical sentences across candidate voices
for side-by-side comparative audio evaluation.
"""

import os
import sys
import asyncio
import subprocess

# Ensure edge_tts is importable
try:
    import edge_tts
except ImportError:
    venv_site = os.path.join(os.path.dirname(__file__), "..", "speech-service", ".venv", "lib")
    if os.path.exists(venv_site):
        for p in os.listdir(venv_site):
            site_pkgs = os.path.join(venv_site, p, "site-packages")
            if os.path.exists(site_pkgs) and site_pkgs not in sys.path:
                sys.path.insert(0, site_pkgs)
    import edge_tts

# 5 Clinical Sentences as specified in the Task prompt
CLINICAL_SENTENCES = [
    {
        "id": "1_greeting",
        "title": "1. English Patient Greeting",
        "text": "Hello and welcome to MediKiosk. I am here to help note down your health concerns before you see the doctor. Don't worry, we will take this step by step."
    },
    {
        "id": "2_symptoms",
        "title": "2. Current Symptoms Inquiry",
        "text": "Could you please describe what discomfort or symptoms brought you to the hospital today, and how long you have been experiencing them?"
    },
    {
        "id": "3_medications",
        "title": "3. Medication History (Indian Brand Names & Dosages)",
        "text": "Are you currently taking any daily medicines, such as Paracetamol, Dolo 650, or blood pressure tablets like Amlodipine or Telma?"
    },
    {
        "id": "4_consent",
        "title": "4. Explaining Patient Consent & Confidentiality",
        "text": "Before we begin, please note that this interview helps organize your medical history for your treating doctor. Your details remain private and confidential. Do you consent to proceed?"
    },
    {
        "id": "5_followup",
        "title": "5. Follow-Up Clinical Question (Chest Pain & Dyspnea)",
        "text": "Thank you for sharing that. Does the pain or heaviness in your chest spread towards your left arm, shoulder, or neck, or do you also feel any breathlessness?"
    }
]

VOICES = [
    {
        "key": "neerja_neural",
        "name": "en-IN-NeerjaNeural",
        "label": "Neerja (Warm Indian English Female - Proposed Default)",
        "rate": "-4%",
        "pitch": "+0Hz"
    },
    {
        "key": "prabhat_neural",
        "name": "en-IN-PrabhatNeural",
        "label": "Prabhat (Professional Indian English Male - Proposed Alternative)",
        "rate": "-3%",
        "pitch": "+0Hz"
    },
    {
        "key": "neerja_expressive",
        "name": "en-IN-NeerjaExpressiveNeural",
        "label": "Neerja Expressive (Expressive Indian English Female)",
        "rate": "-4%",
        "pitch": "+0Hz"
    }
]

async def generate_sample(text: str, voice_cfg: dict, out_file: str):
    print(f"Generating [{voice_cfg['key']}] -> {os.path.basename(out_file)}...")
    communicate = edge_tts.Communicate(text, voice_cfg["name"], rate=voice_cfg["rate"], pitch=voice_cfg["pitch"])
    await communicate.save(out_file)

async def main():
    out_dir = os.path.join(os.path.dirname(__file__), "..", "public", "audio-samples")
    os.makedirs(out_dir, exist_ok=True)

    print("==================================================================")
    print("🎙️ Generating 5 Clinical Voice Evaluation Sets Across Candidate Voices")
    print(f"📁 Output Directory: {out_dir}")
    print("==================================================================")

    generated_manifest = []

    for item in CLINICAL_SENTENCES:
        print(f"\n--- Sentence {item['id']}: {item['title']} ---")
        sentence_manifest = {
            "sentence_id": item["id"],
            "title": item["title"],
            "text": item["text"],
            "samples": []
        }

        for voice in VOICES:
            filename = f"sentence_{item['id']}_{voice['key']}.mp3"
            filepath = os.path.join(out_dir, filename)
            await generate_sample(item["text"], voice, filepath)

            sentence_manifest["samples"].append({
                "voice_key": voice["key"],
                "voice_name": voice["name"],
                "voice_label": voice["label"],
                "file": filename,
                "path": f"/audio-samples/{filename}",
                "size_bytes": os.path.getsize(filepath)
            })

        # Also generate robotic baseline comparison using macOS say if available
        baseline_filename = f"sentence_{item['id']}_robotic_baseline.mp3"
        baseline_filepath = os.path.join(out_dir, baseline_filename)
        try:
            aiff_path = baseline_filepath.replace(".mp3", ".aiff")
            # Using macOS default robotic voice for baseline comparison
            subprocess.run(["say", "-v", "Samantha", "-o", aiff_path, item["text"]], check=True)
            subprocess.run(["ffmpeg", "-y", "-i", aiff_path, "-codec:a", "libmp3lame", "-qscale:a", "2", baseline_filepath],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if os.path.exists(aiff_path):
                os.remove(aiff_path)
            sentence_manifest["samples"].append({
                "voice_key": "robotic_baseline",
                "voice_name": "Browser/OS SpeechSynthesis Baseline",
                "voice_label": "Previous Robotic Voice (Browser SpeechSynthesis)",
                "file": baseline_filename,
                "path": f"/audio-samples/{baseline_filename}",
                "size_bytes": os.path.getsize(baseline_filepath)
            })
        except Exception as e:
            # Fallback if ffmpeg/say not available
            pass

        generated_manifest.append(sentence_manifest)

    # Save manifest.json
    manifest_path = os.path.join(out_dir, "manifest.json")
    import json
    with open(manifest_path, "w") as f:
        json.dump(generated_manifest, f, indent=2)

    print("\n==================================================================")
    print(f"🎉 Generated {len(generated_manifest) * len(VOICES)} clinical comparison samples!")
    print(f"📄 Comparison manifest written to: {manifest_path}")
    print("==================================================================")

if __name__ == "__main__":
    asyncio.run(main())
