/**
 * Utilitários centralizados de data local (YYYY-MM-DD) e formatação brasileira (DD/MM/YYYY).
 * Evita desvios de fuso horário (UTC vs. horário local do navegador) e elimina duplicações.
 */

/**
 * Converte um objeto Date para string local YYYY-MM-DD (sem desvio UTC).
 */
export function toLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Retorna a data de hoje no fuso local no formato YYYY-MM-DD.
 */
export function getLocalTodayStr(referenceDate: Date = new Date()): string {
  return toLocalIsoDate(referenceDate);
}

/**
 * Alias semântico de getLocalTodayStr (YYYY-MM-DD local).
 */
export function getLocalTodayISO(referenceDate: Date = new Date()): string {
  return toLocalIsoDate(referenceDate);
}

/**
 * Normaliza datas recebidas em YYYY-MM-DD, ISO timestamp ou DD/MM/YYYY para YYYY-MM-DD.
 */
export function normalizeDateStr(d?: string): string {
  if (!d) return '';
  const clean = String(d).trim().split('T')[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(clean)) {
    const [day, month, year] = clean.split('/');
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
  return clean;
}

/**
 * Compara duas datas normalizadas (YYYY-MM-DD) de forma segura.
 */
export function isSameDay(d1?: string, d2?: string): boolean {
  if (!d1 || !d2) return false;
  return normalizeDateStr(d1) === normalizeDateStr(d2);
}

/**
 * Formata uma string ISO (YYYY-MM-DD ou ISO timestamp) para DD/MM/YYYY.
 * Retorna o valor original (ou '') caso não corresponda ao padrão ISO.
 */
export function formatIsoDateBr(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

/**
 * Formata data (Date, YYYY-MM-DD, DD/MM/YYYY ou ISO timestamp) para DD/MM/YYYY.
 * Quando `fallbackToToday` for true e o valor estiver vazio, retorna a data atual formatada.
 */
export function formatDateBr(raw?: string | Date, fallbackToToday = false): string {
  if (!raw) {
    return fallbackToToday ? new Date().toLocaleDateString('pt-BR') : '';
  }
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return '';
    return raw.toLocaleDateString('pt-BR');
  }
  const s = String(raw).trim();
  if (!s) {
    return fallbackToToday ? new Date().toLocaleDateString('pt-BR') : '';
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const [y, m, d] = s.slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }
  if (/^\d{2}\/\d{2}\/\d{4}/.test(s)) {
    return s.slice(0, 10);
  }
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) {
    return dt.toLocaleDateString('pt-BR');
  }
  return s;
}

/**
 * Formata uma string ISO (YYYY-MM-DD) para DD/MM.
 */
export function formatIsoDateShortBr(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || '';
  const [, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}`;
}
