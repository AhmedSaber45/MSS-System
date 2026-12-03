import type { MSSCatalogModel } from '../types/mssCatalog.ts';

export interface ExtractedModelSpecs {
  processorClass: string;
  processorGen: string;
  gpu: string;
  screenSize: string;
  features: string[];
}

const EMPTY_VALUE_PATTERN = /^(-+|—+|n\/a|na|none|null|undefined|غير محدد|لا يوجد|بدون)$/i;

function cleanRawSpec(value?: string | null): string {
  if (!value) return '';
  const trimmed = String(value).trim().replace(/\s+/g, ' ');
  if (!trimmed || EMPTY_VALUE_PATTERN.test(trimmed)) return '';
  return trimmed;
}

/**
 * Normalizes processor class (e.g., "ci5", "CORE I5", "i5-1135G7" -> "Core i5").
 */
export function extractProcessorClass(processor?: string | null, specifications?: string | null): string {
  const combined = [cleanRawSpec(processor), cleanRawSpec(specifications)].filter(Boolean).join(' ');
  if (!combined) return '';

  const coreUltra = combined.match(/\b(?:core\s*)?ultra\s*([579])\b/i);
  if (coreUltra) return `Core Ultra ${coreUltra[1]}`;

  const coreI = combined.match(/\b(?:core\s*)?(?:c?i)[\s-]*([3579])\b/i);
  if (coreI) return `Core i${coreI[1]}`;

  const ryzen = combined.match(/\b(?:amd\s*)?(?:ryzen|r)\s*([3579])\b/i);
  if (ryzen) return `Ryzen ${ryzen[1]}`;

  const appleM = combined.match(/\b(?:apple\s*)?(m[1-4](?:\s*(?:pro|max|ultra))?)\b/i);
  if (appleM) return appleM[1].replace(/\s+/g, ' ').replace(/^m/i, 'M');

  if (/\bceleron\b/i.test(combined)) return 'Celeron';
  if (/\bpentium\b/i.test(combined)) return 'Pentium';
  if (/\bxeon\b/i.test(combined)) return 'Xeon';

  return cleanRawSpec(processor);
}

/**
 * Normalizes processor generation (e.g., "11TH", "11th Gen", "الجيل 11" -> "11th Gen").
 */
export function extractProcessorGen(processor?: string | null, specifications?: string | null): string {
  const combined = [cleanRawSpec(processor), cleanRawSpec(specifications)].filter(Boolean).join(' ');
  if (!combined) return '';

  const genEn = combined.match(/\b(\d{1,2})(?:st|nd|rd|th)\s*(?:gen(?:eration)?)?\b/i);
  if (genEn) {
    const num = parseInt(genEn[1], 10);
    if (num >= 1 && num <= 20) {
      const suffix = num === 1 ? 'st' : num === 2 ? 'nd' : num === 3 ? 'rd' : 'th';
      return `${num}${suffix} Gen`;
    }
  }

  const genAr = combined.match(/الجيل\s*(\d{1,2})/);
  if (genAr) {
    const num = parseInt(genAr[1], 10);
    if (num >= 1 && num <= 20) {
      const suffix = num === 1 ? 'st' : num === 2 ? 'nd' : num === 3 ? 'rd' : 'th';
      return `${num}${suffix} Gen`;
    }
  }

  return '';
}

/**
 * Normalizes GPU string.
 */
export function extractGpu(gpu?: string | null): string {
  const raw = cleanRawSpec(gpu);
  if (!raw) return '';
  return raw
    .replace(/\bnvidia\b/gi, 'NVIDIA')
    .replace(/\bgeforce\b/gi, 'GeForce')
    .replace(/\bintel\b/gi, 'Intel')
    .replace(/\biris\s*xe\b/gi, 'Iris Xe')
    .replace(/\bamd\b/gi, 'AMD')
    .replace(/\bradeon\b/gi, 'Radeon')
    .replace(/\brtx\b/gi, 'RTX')
    .replace(/\bgtx\b/gi, 'GTX')
    .replace(/\bmx\s*(\d+)/gi, 'MX$1');
}

/**
 * Normalizes screen size (e.g., "15.6", "15.6 inch", "15.6 بوصة" -> '15.6"').
 */
export function extractScreenSize(screenSize?: string | null, specifications?: string | null): string {
  const raw = cleanRawSpec(screenSize);
  const source = raw || cleanRawSpec(specifications);
  if (!source) return '';

  const match = source.match(/\b(1[0-9](?:\.\d{1,2})?)\s*(?:"|''|inch|inches|بوصة)?\b/i);
  if (match) {
    return `${match[1]}"`;
  }
  return raw;
}

/**
 * Extracts meaningful distinguishing features (Touch, Pen, x360, OLED, 4K) from notes & specs.
 */
export function extractDistinguishingFeatures(
  notes?: string | null,
  specifications?: string | null
): string[] {
  const combined = [cleanRawSpec(notes), cleanRawSpec(specifications)].filter(Boolean).join(' ');
  if (!combined) return [];

  const features: string[] = [];
  if (/\b(?:touch|touchscreen)\b|تاتش|لمس/i.test(combined)) {
    features.push('Touch');
  }
  if (/\b(?:pen|stylus)\b|قلم/i.test(combined)) {
    features.push('Pen');
  }
  if (/\bx360\b|\b2-in-1\b/i.test(combined)) {
    features.push('x360');
  }
  if (/\boled\b/i.test(combined)) {
    features.push('OLED');
  }
  if (/\b4k\b/i.test(combined)) {
    features.push('4K');
  }

  return features;
}

export function extractModelSpecs(
  catalogModel?: MSSCatalogModel | null,
  deviceNotes?: string | null
): ExtractedModelSpecs {
  return {
    processorClass: extractProcessorClass(catalogModel?.processor, catalogModel?.specifications),
    processorGen: extractProcessorGen(catalogModel?.processor, catalogModel?.specifications),
    gpu: extractGpu(catalogModel?.gpu),
    screenSize: extractScreenSize(catalogModel?.screen_size, catalogModel?.specifications),
    features: extractDistinguishingFeatures(deviceNotes, catalogModel?.specifications),
  };
}

export function normalizeBaseModelKey(brand: string, modelName: string): string {
  return `${(brand || '').trim().toLowerCase()}::${(modelName || '').trim().toLowerCase()}`;
}

/**
 * Given a list of variants sharing the same base model (brand + model_name),
 * computes the minimal distinguishing specification suffix for each variant.
 * Returns a Map from variantKey -> formatted suffix (e.g. "Core i5 — NVIDIA MX450" or "").
 */
export function computeDistinguishingSpecLabels(
  variants: Array<{ variantKey: string; specs: ExtractedModelSpecs }>
): Map<string, string> {
  const result = new Map<string, string>();
  if (variants.length <= 1) {
    for (const v of variants) {
      result.set(v.variantKey, '');
    }
    return result;
  }

  const distinctProcessorClasses = new Set(
    variants.map(v => v.specs.processorClass.toLowerCase()).filter(Boolean)
  );
  const distinctProcessorGens = new Set(
    variants.map(v => v.specs.processorGen.toLowerCase()).filter(Boolean)
  );
  const distinctGpus = new Set(
    variants.map(v => v.specs.gpu.toLowerCase()).filter(Boolean)
  );
  const distinctScreens = new Set(
    variants.map(v => v.specs.screenSize.toLowerCase()).filter(Boolean)
  );

  // Also check if a dimension is present on some variants and absent on others
  const hasProcessorClassDiff =
    distinctProcessorClasses.size > 1 ||
    (distinctProcessorClasses.size === 1 && variants.some(v => !v.specs.processorClass));
  const hasProcessorGenDiff =
    distinctProcessorGens.size > 1 ||
    (distinctProcessorGens.size === 1 && variants.some(v => !v.specs.processorGen));
  const hasGpuDiff =
    distinctGpus.size > 1 ||
    (distinctGpus.size === 1 && variants.some(v => !v.specs.gpu));
  const hasScreenDiff =
    distinctScreens.size > 1 ||
    (distinctScreens.size === 1 && variants.some(v => !v.specs.screenSize));

  // For features (Touch, Pen, etc.), only include a feature if some variants have it and some don't
  const allFeatures = new Set<string>();
  for (const v of variants) {
    for (const f of v.specs.features) {
      allFeatures.add(f);
    }
  }
  const distinguishingFeatures = new Set<string>();
  for (const f of allFeatures) {
    const withFeature = variants.filter(v => v.specs.features.includes(f)).length;
    if (withFeature > 0 && withFeature < variants.length) {
      distinguishingFeatures.add(f);
    }
  }

  for (const v of variants) {
    const parts: string[] = [];
    if (hasProcessorClassDiff && v.specs.processorClass) {
      parts.push(v.specs.processorClass);
    }
    if (hasProcessorGenDiff && v.specs.processorGen) {
      parts.push(v.specs.processorGen);
    }
    if (hasGpuDiff && v.specs.gpu) {
      parts.push(v.specs.gpu);
    }
    if (hasScreenDiff && v.specs.screenSize) {
      parts.push(v.specs.screenSize);
    }
    for (const f of v.specs.features) {
      if (distinguishingFeatures.has(f)) {
        parts.push(f);
      }
    }
    result.set(v.variantKey, parts.join(' — '));
  }

  return result;
}
