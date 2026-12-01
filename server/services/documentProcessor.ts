import { DocumentRecord, TimelineEvent, InvestigationItem, MedicationItem } from '../types/clinical';
import { generateDocumentOCRAndExtraction } from '../ai/gemini';
import { executeDocumentOCR, OCRResult } from './ocrService';
import { isGroqConfigured, isGeminiConfigured } from '../ai/provider';

/**
 * Parses explicit medication or lab lines ONLY from actual text provided in rawText or OCR output.
 * Never fabricates or guesses values that are not present in the source text.
 */
function extractExplicitEntitiesFromText(
  doc: DocumentRecord,
  text: string,
  docDate: string
): {
  medications: MedicationItem[];
  investigations: InvestigationItem[];
  diagnoses: Array<{ name: string; date?: string; confidence: number }>;
} {
  const medications: MedicationItem[] = [];
  const investigations: InvestigationItem[] = [];
  const diagnoses: Array<{ name: string; date?: string; confidence: number }> = [];

  if (!text || !text.trim()) {
    return { medications, investigations, diagnoses };
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    // Match explicit Diagnosis: ... line
    const diagMatch = line.match(/^Diagnosis\s*:\s*(.+)$/i);
    if (diagMatch && diagMatch[1]) {
      diagnoses.push({ name: diagMatch[1].trim(), date: docDate, confidence: 0.9 });
      continue;
    }

    // Match numbered/bulleted medication lines like "1. Tab. Naproxen - 500mg SOS after food"
    const medMatch = line.match(/^(?:\d+\.\s*|[-*]\s*)?((?:Tab\.?|Cap\.?|Syp\.?|Inj\.?|Drops?)\s+[^-\n]+?)(?:\s*[-–:]\s*(.+))?$/i);
    if (medMatch && medMatch[1]) {
      medications.push({
        id: `MED_${doc.id}_${medications.length + 1}`,
        name: medMatch[1].trim(),
        dosage: medMatch[2]?.trim() || undefined,
        sourceDocument: doc.fileName,
        source: 'DOCUMENT_OCR',
      });
      continue;
    }

    // Match structured lab lines ending in NORMAL / HIGH / LOW / ABNORMAL
    const labMatch = line.match(/^([A-Za-z][A-Za-z0-9\s/()%-]{2,40}?)\s+(\d+(?:\.\d+)?)\s+([a-zA-Z/%]+)\s+(.+?)\s+(NORMAL|HIGH|LOW|ABNORMAL)$/i);
    if (labMatch) {
      investigations.push({
        id: `INV_${doc.id}_${investigations.length + 1}`,
        testName: labMatch[1].trim(),
        result: labMatch[2].trim(),
        unit: labMatch[3].trim(),
        referenceRange: labMatch[4].trim(),
        status: labMatch[5].toUpperCase() as any,
        date: docDate,
        sourceDocument: doc.fileName,
        source: 'DOCUMENT_OCR',
      });
    }
  }

  return { medications, investigations, diagnoses };
}

export async function processMedicalDocument(
  doc: DocumentRecord,
  base64Image?: string,
  rawText?: string
): Promise<{
  updatedDoc: DocumentRecord;
  timelineEvents: TimelineEvent[];
}> {
  let ocrResult: OCRResult | null = null;
  let ocrText = (rawText || doc.extractedText || '').trim();

  // 1. Run local PaddleOCR microservice only when OCR_SERVICE_URL is configured or non-cloud local mode
  const isCloud = process.env.DEPLOYMENT_MODE === 'CLOUD' || process.env.DEPLOYMENT_MODE === 'CENTRAL_CLOUD' || process.env.RENDER === 'true';
  const shouldCallLocalOcr = Boolean(process.env.OCR_SERVICE_URL?.trim()) || !isCloud;

  if (shouldCallLocalOcr && !ocrText) {
    try {
      let fileBuffer: Buffer | null = null;
      if (base64Image) {
        const cleanBase64 = base64Image.replace(/^data:(?:image|application)\/[^;]+;base64,/, '');
        fileBuffer = Buffer.from(cleanBase64, 'base64');
      }

      if (fileBuffer && fileBuffer.length > 0) {
        ocrResult = await executeDocumentOCR(fileBuffer, doc.fileName, doc.mimeType);
        if (ocrResult && ocrResult.success && ocrResult.fullText) {
          ocrText = ocrResult.fullText.trim();
        }
      }
    } catch (ocrErr) {
      console.warn('[Doc Processor] OCR microservice unavailable:', ocrErr);
    }
  }

  // 2. If image was uploaded and OCR microservice is unavailable, try vision AI extraction if configured
  let aiExtraction: any = null;
  const isImage = Boolean(base64Image && (doc.mimeType?.startsWith('image/') || base64Image.startsWith('data:image/')));

  if (!ocrText && isImage && base64Image && (isGroqConfigured() || isGeminiConfigured())) {
    try {
      aiExtraction = await generateDocumentOCRAndExtraction(base64Image, doc.documentType, true);
      if (aiExtraction?.ocrText) {
        ocrText = String(aiExtraction.ocrText).trim();
      }
    } catch (err) {
      console.warn('[Doc Processor] AI vision extraction failed:', err);
    }
  }

  // 3. If we have actual text (from manual rawText, OCR, or vision), extract entities via AI or explicit text parsing
  if (ocrText && !aiExtraction) {
    const confidenceContext = ocrResult
      ? `[OCR Avg Confidence: ${(ocrResult.averageConfidence * 100).toFixed(1)}%, Needs Review: ${ocrResult.needsReview}]`
      : '[Provided Text / Browser OCR]';
    try {
      aiExtraction = await generateDocumentOCRAndExtraction(
        `${confidenceContext}\n${ocrText}`,
        doc.documentType,
        false
      );
    } catch (err) {
      console.warn('[Doc Processor] AI entity extraction unavailable; parsing explicit text lines only:', err);
    }
  }

  const docDate = aiExtraction?.documentDate || new Date().toISOString().split('T')[0];

  // If AI extracted entities from actual text/image
  if (aiExtraction && (aiExtraction.investigations?.length || aiExtraction.medications?.length || aiExtraction.diagnoses?.length)) {
    const avgConfidence = ocrResult?.averageConfidence ?? 0.85;
    const needsReview = ocrResult?.needsReview ?? false;

    const medications: MedicationItem[] = (aiExtraction.medications || []).map((m: any, idx: number) => ({
      id: `MED_${doc.id}_${idx}`,
      name: m.name,
      dosage: m.dosage || 'As directed',
      frequency: m.frequency || 'As prescribed',
      route: m.route || 'Oral',
      duration: m.duration,
      sourceDocument: doc.fileName,
      source: 'DOCUMENT_OCR',
    }));

    const investigations: InvestigationItem[] = (aiExtraction.investigations || []).map((inv: any, idx: number) => ({
      id: `INV_${doc.id}_${idx}`,
      testName: inv.testName,
      result: String(inv.result),
      unit: inv.unit || '',
      referenceRange: inv.referenceRange || 'Standard',
      status: inv.status || 'NORMAL',
      date: docDate,
      sourceDocument: doc.fileName,
      source: 'DOCUMENT_OCR',
    }));

    const updatedDoc: DocumentRecord = {
      ...doc,
      extractedText: ocrText || aiExtraction.ocrText || '',
      ocrConfidence: avgConfidence,
      needsReview,
      minConfidenceThreshold: 0.70,
      processingStatus: 'COMPLETED',
      extractedEntities: {
        diagnoses: (aiExtraction.diagnoses || []).map((d: any) => ({
          name: d.name,
          date: d.date || docDate,
          confidence: d.confidence ?? avgConfidence,
        })),
        medications,
        investigations,
        procedures: aiExtraction.procedures || [],
        notes: aiExtraction.clinicalNotes || (needsReview ? 'Low OCR confidence detected; please verify.' : 'Extracted from provided document text.'),
      },
    };

    const timelineEvents: TimelineEvent[] = [
      {
        id: `TL_${doc.id}_${Date.now()}`,
        date: docDate,
        title: `${doc.documentType.replace('_', ' ')} — ${doc.fileName}`,
        category: doc.documentType === 'LAB_REPORT' ? 'INVESTIGATION' : doc.documentType === 'PRESCRIPTION' ? 'PRESCRIPTION' : 'ADMISSION',
        description: aiExtraction.clinicalNotes || `Extracted ${medications.length} medications and ${investigations.length} lab records from uploaded document.`,
        sourceDocumentId: doc.id,
        sourceDocumentName: doc.fileName,
        isAbnormal: investigations.some((i) => i.status === 'HIGH' || i.status === 'LOW' || i.status === 'ABNORMAL'),
      },
    ];

    return { updatedDoc, timelineEvents };
  }

  // 4. Deterministic non-fabricating fallback when text was provided
  if (ocrText) {
    const parsed = extractExplicitEntitiesFromText(doc, ocrText, docDate);
    const hasParsedEntities =
      parsed.medications.length > 0 || parsed.investigations.length > 0 || parsed.diagnoses.length > 0;

    const updatedDoc: DocumentRecord = {
      ...doc,
      extractedText: ocrText,
      ocrConfidence: ocrResult?.averageConfidence ?? (rawText ? 1.0 : 0.65),
      needsReview: !hasParsedEntities,
      minConfidenceThreshold: 0.70,
      processingStatus: hasParsedEntities ? 'COMPLETED' : 'NEEDS_MANUAL_REVIEW',
      extractedEntities: {
        diagnoses: parsed.diagnoses,
        medications: parsed.medications,
        investigations: parsed.investigations,
        procedures: [],
        notes: hasParsedEntities
          ? 'Parsed directly from provided document text.'
          : 'Document text preserved for manual physician review (no structured entities parsed).',
      },
    };

    const timelineEvents: TimelineEvent[] = [
      {
        id: `TL_${doc.id}_${Date.now()}`,
        date: docDate,
        title: `${doc.documentType.replace('_', ' ')}: ${doc.fileName}`,
        category: doc.documentType === 'LAB_REPORT' ? 'INVESTIGATION' : 'PRESCRIPTION',
        description: hasParsedEntities
          ? `Parsed ${parsed.medications.length} medications and ${parsed.investigations.length} test results from provided text.`
          : 'Document text uploaded and preserved for manual clinical review.',
        sourceDocumentId: doc.id,
        sourceDocumentName: doc.fileName,
        isAbnormal: parsed.investigations.some((i) => i.status === 'HIGH' || i.status === 'LOW' || i.status === 'ABNORMAL'),
      },
    ];

    return { updatedDoc, timelineEvents };
  }

  // 5. Honest fallback when OCR and AI extraction are unavailable or unreadable:
  // NEVER invent medications, diagnoses, or lab values.
  const updatedDoc: DocumentRecord = {
    ...doc,
    extractedText: '',
    ocrConfidence: 0,
    needsReview: true,
    minConfidenceThreshold: 0.70,
    processingStatus: 'NEEDS_MANUAL_REVIEW',
    extractedEntities: {
      diagnoses: [],
      medications: [],
      investigations: [],
      procedures: [],
      notes: 'Automated OCR is unavailable or could not extract readable text. Original file preserved for manual entry or staff review.',
    },
  };

  const timelineEvents: TimelineEvent[] = [
    {
      id: `TL_${doc.id}_${Date.now()}`,
      date: docDate,
      title: `${doc.documentType.replace('_', ' ')}: ${doc.fileName} (Needs Manual Review)`,
      category: doc.documentType === 'LAB_REPORT' ? 'INVESTIGATION' : 'PRESCRIPTION',
      description: 'Document preserved for manual entry or clinician review; no automated clinical entities extracted.',
      sourceDocumentId: doc.id,
      sourceDocumentName: doc.fileName,
      isAbnormal: false,
    },
  ];

  return { updatedDoc, timelineEvents };
}
