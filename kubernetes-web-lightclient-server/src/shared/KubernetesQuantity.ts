// Kubernetes resource.Quantity suffixes: decimal SI and binary SI.
const QUANTITY_MULTIPLIERS: Record<string, number> = {
  "": 1,
  n: 1e-9,
  u: 1e-6,
  m: 1e-3,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  Ei: 1024 ** 6,
};

const QUANTITY_REGEX = /^([0-9]+(?:\.[0-9]+)?)([A-Za-z]*)$/;

/**
 * Parse a Kubernetes quantity into its base unit: cores for CPU, bytes for
 * memory. Returns null for invalid or non-finite input.
 */
export function ParseKubernetesQuantity(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const match = QUANTITY_REGEX.exec(value.trim());
  if (!match) {
    return null;
  }
  const factor = QUANTITY_MULTIPLIERS[match[2]];
  if (factor === undefined) {
    return null;
  }
  const amount = parseFloat(match[1]);
  if (!Number.isFinite(amount)) {
    return null;
  }
  const result = amount * factor;
  return Number.isFinite(result) ? result : null;
}

/** Parse a CPU quantity (e.g. `250m`, `1.5`, `100u`) to millicores. */
export function ParseCpuToMillicores(value: unknown): number | null {
  const cores = ParseKubernetesQuantity(value);
  return cores === null ? null : cores * 1000;
}

/** Parse a memory quantity (e.g. `128Mi`, `1G`, `1k`) to KiB. */
export function ParseMemoryToKiB(value: unknown): number | null {
  const bytes = ParseKubernetesQuantity(value);
  return bytes === null ? null : bytes / 1024;
}

/** Format millicores for display; renders `-` for missing/invalid values. */
export function FormatMillicores(
  millicores: number | null | undefined,
): string {
  if (typeof millicores !== "number" || !Number.isFinite(millicores)) {
    return "-";
  }
  if (millicores >= 1000) {
    return `${(millicores / 1000).toFixed(2)}`;
  }
  return `${Math.round(millicores)}m`;
}

/** Format KiB for display; renders `-` for missing/invalid values. */
export function FormatKiB(kib: number | null | undefined): string {
  if (typeof kib !== "number" || !Number.isFinite(kib)) {
    return "-";
  }
  if (kib >= 1024 * 1024) {
    return `${(kib / (1024 * 1024)).toFixed(2)}Gi`;
  }
  if (kib >= 1024) {
    return `${(kib / 1024).toFixed(2)}Mi`;
  }
  return `${Math.round(kib)}Ki`;
}
