import type { MSSCatalogModel } from '../types/mssCatalog.ts';
import type { ModelReportSpecPart } from '../types/mssReports.ts';

export interface ExtractedModelSpecs {
  processorClass: string;
  ram: string;
  storage: string;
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
 * Normalizes processor generation without the "Gen" suffix (e.g., "11TH", "11th Gen", "الجيل 11" -> "11th").
 */
export function extractProcessorGen(processor?: string | null, specifications?: string | null): string {
  const combined = [cleanRawSpec(processor), cleanRawSpec(specifications)].filter(Boolean).join(' ');
  if (!combined) return '';

  const genEn = combined.match(/\b(\d{1,2})(?:st|nd|rd|th)\s*(?:gen(?:eration)?)?\b/i);
  if (genEn) {
    const num = parseInt(genEn[1], 10);
    if (num >= 1 && num <= 20) {
      const suffix = num === 1 ? 'st' : num === 2 ? 'nd' : num === 3 ? 'rd' : 'th';
      return `${num}${suffix}`;
    }
  }

  const genAr = combined.match(/الجيل\s*(\d{1,2})/);
  if (genAr) {
    const num = parseInt(genAr[1], 10);
    if (num >= 1 && num <= 20) {
      const suffix = num === 1 ? 'st' : num === 2 ? 'nd' : num === 3 ? 'rd' : 'th';
      return `${num}${suffix}`;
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
 * Preserves the full display/screen specification as written (e.g., "13 ips تاتش" -> "13 ips تاتش").
 */
export function extractScreenSize(screenSize?: string | null, specifications?: string | null): string {
  const raw = cleanRawSpec(screenSize);
  if (raw) return raw;

  const specs = cleanRawSpec(specifications);
  if (!specs) return '';

  const match = specs.match(/\b(1[0-9](?:\.\d{1,2})?)\s*(?:"|''|inch|inches|بوصة)?\b/i);
  if (match) {
    return `${match[1]}"`;
  }
  return '';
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

/**
 * Normalizes RAM capacity without the "GB" suffix (e.g., "16GB", "16 GB", "16" -> "16").
 */
export function extractRam(ram?: string | null, specifications?: string | null): string {
  const raw = cleanRawSpec(ram);
  if (raw) {
    const m = raw.match(/\b(\d{1,3})\s*(?:gb|g|جيجا)?\b/i);
    if (m) return m[1];
    return raw.replace(/\s*(?:gb|جيجا)\b/gi, '').trim();
  }
  const specs = cleanRawSpec(specifications);
  if (specs) {
    const m = specs.match(/\b(\d{1,3})\s*(?:gb|g)\s*(?:ram|ddr\d?)?\b/i);
    if (m) return m[1];
  }
  return '';
}

/**
 * Normalizes storage capacity while preserving SSD/HDD/NVMe type distinctions.
 */
export function extractStorage(storage?: string | null, specifications?: string | null): string {
  const raw = cleanRawSpec(storage);
  if (raw) {
    return raw
      .replace(/\b(\d+)\s*gb\b/gi, '$1')
      .replace(/\b(\d+)\s*tb\b/gi, '$1 TB')
      .replace(/\bssd\b/gi, 'SSD')
      .replace(/\bhdd\b/gi, 'HDD')
      .replace(/\bnvme\b/gi, 'NVMe')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const specs = cleanRawSpec(specifications);
  if (specs) {
    const m = specs.match(/\b(\d{2,4}\s*(?:gb|tb)?\s*(?:nvme\s*)?(?:ssd|hdd))\b/i);
    if (m) {
      return m[1]
        .replace(/\b(\d+)\s*gb\b/gi, '$1')
        .replace(/\b(\d+)\s*tb\b/gi, '$1 TB')
        .replace(/\bssd\b/gi, 'SSD')
        .replace(/\bhdd\b/gi, 'HDD')
        .replace(/\bnvme\b/gi, 'NVMe')
        .replace(/\s+/g, ' ')
        .trim();
    }
  }
  return '';
}

export function extractModelSpecs(
  catalogModel?: MSSCatalogModel | null,
  deviceNotes?: string | null
): ExtractedModelSpecs {
  return {
    processorClass: extractProcessorClass(catalogModel?.processor, catalogModel?.specifications),
    ram: extractRam(catalogModel?.ram, catalogModel?.specifications),
    storage: extractStorage(catalogModel?.storage, catalogModel?.specifications),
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
 * always includes core specs (processorClass, ram, storage) when available,
 * and marks differing specs (including additional GPU, screenSize, processorGen, features)
 * with `isDiff: true` so they can be highlighted in red.
 */
export function computeDistinguishingSpecParts(
  variants: Array<{ variantKey: string; specs: ExtractedModelSpecs }>
): Map<string, ModelReportSpecPart[]> {
  const result = new Map<string, ModelReportSpecPart[]>();
  if (variants.length === 0) return result;

  if (variants.length === 1) {
    const v = variants[0];
    const parts: ModelReportSpecPart[] = [];
    if (v.specs.processorClass) parts.push({ text: v.specs.processorClass, isDiff: false });
    if (v.specs.processorGen) parts.push({ text: v.specs.processorGen, isDiff: false });
    if (v.specs.ram) parts.push({ text: v.specs.ram, isDiff: false });
    if (v.specs.storage) parts.push({ text: v.specs.storage, isDiff: false });
    if (v.specs.gpu) parts.push({ text: v.specs.gpu, isDiff: false });
    if (v.specs.screenSize) parts.push({ text: v.specs.screenSize, isDiff: false });
    for (const f of v.specs.features) {
      parts.push({ text: f, isDiff: false });
    }
    result.set(v.variantKey, parts);
    return result;
  }

  const hasDiff = (getter: (s: ExtractedModelSpecs) => string): boolean => {
    const distinct = new Set(variants.map(v => getter(v.specs).toLowerCase()).filter(Boolean));
    return (
      distinct.size > 1 ||
      (distinct.size === 1 && variants.some(v => !getter(v.specs)))
    );
  };

  const hasProcessorClassDiff = hasDiff(s => s.processorClass);
  const hasRamDiff = hasDiff(s => s.ram);
  const hasStorageDiff = hasDiff(s => s.storage);
  const hasProcessorGenDiff = hasDiff(s => s.processorGen);
  const hasGpuDiff = hasDiff(s => s.gpu);
  const hasScreenDiff = hasDiff(s => s.screenSize);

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
    const parts: ModelReportSpecPart[] = [];
    if (v.specs.processorClass) {
      parts.push({ text: v.specs.processorClass, isDiff: hasProcessorClassDiff });
    }
    if (v.specs.processorGen) {
      parts.push({ text: v.specs.processorGen, isDiff: hasProcessorGenDiff });
    }
    if (v.specs.ram) {
      parts.push({ text: v.specs.ram, isDiff: hasRamDiff });
    }
    if (v.specs.storage) {
      parts.push({ text: v.specs.storage, isDiff: hasStorageDiff });
    }
    if (v.specs.gpu) {
      parts.push({ text: v.specs.gpu, isDiff: hasGpuDiff });
    }
    if (v.specs.screenSize) {
      parts.push({ text: v.specs.screenSize, isDiff: hasScreenDiff });
    }
    for (const f of v.specs.features) {
      parts.push({ text: f, isDiff: distinguishingFeatures.has(f) });
    }
    result.set(v.variantKey, parts);
  }

  return result;
}
