/**
 * Utilitários compartilhados de sanitização para Firestore e normalização defensiva
 * de IDs legados de unidades escolares removidas.
 */

export const LEGACY_REMOVED_SCHOOL_IDS: ReadonlyArray<string> = [
  'emeb-cecilia-meireles',
];

/**
 * Retorna true caso o schoolId corresponda a uma unidade escolar de demonstração legada já removida.
 */
export function isLegacyRemovedSchoolId(schoolId?: string | null): boolean {
  if (!schoolId) return false;
  return LEGACY_REMOVED_SCHOOL_IDS.includes(String(schoolId).trim());
}

/**
 * Resolve um schoolId ativo substituindo valores vazios ou IDs legados removidos pelo fallback oficial.
 */
export function normalizeActiveSchoolId(
  schoolId: string | null | undefined,
  fallbackId: string
): string {
  const clean = String(schoolId || '').trim();
  if (!clean || isLegacyRemovedSchoolId(clean)) {
    return fallbackId;
  }
  return clean;
}

/**
 * Remove escolas legadas descontinuadas de uma lista de unidades escolares.
 */
export function filterOutLegacySchools<T extends { id?: string }>(
  schools: T[] | null | undefined
): T[] {
  if (!Array.isArray(schools)) return [];
  return schools.filter(s => Boolean(s) && !isLegacyRemovedSchoolId(s.id));
}

/**
 * Remove qualquer campo com valor undefined de objetos para impedir que o Firestore rejeite a gravação.
 */
export function sanitizeForFirestore<T>(data: T): T {
  if (data === null || data === undefined) return null as unknown as T;
  if (Array.isArray(data)) {
    return data.map(item => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof data === 'object' && !(data instanceof Date)) {
    const cleanObj: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        cleanObj[key] = sanitizeForFirestore(value);
      }
    }
    return cleanObj as T;
  }
  return data;
}

/**
 * Normaliza o ID de documento para o Firestore garantindo que não contenha barras,
 * espaços ou caracteres inválidos.
 */
export function sanitizeDocId(
  id: string,
  options?: { stripDots?: boolean; fallbackPrefix?: string }
): string {
  const prefix = options?.fallbackPrefix || 'doc';
  if (!id) return `${prefix}-${Date.now()}`;
  const pattern = options?.stripDots ? /[\/.#$?[\]*\\]+/g : /[#/?[\]*\\]/g;
  const cleaned = String(id)
    .trim()
    .replace(pattern, '_')
    .replace(/\s+/g, '_')
    .slice(0, 120);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `${prefix}-${Date.now()}`;
  }
  return cleaned;
}
