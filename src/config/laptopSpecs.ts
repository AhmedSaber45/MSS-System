export type LaptopSpecFieldKind = 'ram' | 'storage' | 'screen' | 'processor' | 'gpu' | 'generation';

export const LAPTOP_SPEC_QUICK_OPTIONS: Record<LaptopSpecFieldKind, readonly string[]> = {
  ram: ['4 GB', '8 GB', '16 GB', '32 GB'],
  storage: ['SSD 128 ', 'SSD 256 ', 'SSD 512 ', 'HDD 500 ', 'HDD 1 TB'],
  screen: ['13', '14.1', '15.6'],
  processor: ['CI 3', 'CI 5', 'CI 7', 'CI 9', 'RYZEN 3', 'RYZEN 5', 'RYZEN 7'],
  gpu: ['AMD', 'NVIDIA', 'INTEL', 'INTEL IRIS'],
  generation: ['6TH', '7TH', '8TH', '9TH', '10TH', '11TH', '12TH', '13TH', '14TH'],
};
