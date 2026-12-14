import type { BimesterId, SynthesisAreaGroup } from '../types';

export const BIMESTER_LABELS: Record<BimesterId, string> = {
  '1B': '1º Bimestre',
  '2B': '2º Bimestre',
  '3B': '3º Bimestre',
  '4B': '4º Bimestre',
};

/**
 * Normaliza texto removendo acentos, pontuação lateral e espaços duplicados (lowercase).
 */
export function normalizeCurriculumText(raw?: string | null): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * O SAEB avalia exclusivamente Língua Portuguesa e Matemática.
 * Já o SARESP e a Prova Paulista abrangem todos os componentes curriculares.
 */
export function isSaebApplicableDiscipline(discipline?: string | null): boolean {
  const k = normalizeCurriculumText(discipline);
  if (!k) return false;
  return (
    k === 'matematica' ||
    k === 'mat' ||
    k.includes('matematica') ||
    k === 'lingua portuguesa' ||
    k === 'portugues' ||
    k === 'lp' ||
    k.includes('lingua portuguesa') ||
    k.includes('portugues')
  );
}

/**
 * Classifica automaticamente uma disciplina em uma das 4 áreas oficiais da planilha de Síntese.
 */
export function inferSynthesisDisciplineArea(
  disciplineName: string,
  teacherAreaCode?: string
): SynthesisAreaGroup {
  const k = normalizeCurriculumText(disciplineName);

  // Parte Diversificada / Inova / Itinerários / PEI
  if (
    k.includes('projeto de vida') ||
    k.includes('pv') ||
    k.includes('robotica') ||
    k.includes('tecnologia') ||
    k.includes('eletiva') ||
    k.includes('orientacao de estudo') ||
    k.startsWith('oe') ||
    k.includes('oe lp') ||
    k.includes('oe mat') ||
    k.includes('educacao financeira') ||
    k.includes('protagonismo') ||
    k.includes('empreendedorismo') ||
    k.includes('programacao') ||
    k.includes('oratoria') ||
    k.includes('itinerario') ||
    k.includes('aceleracao')
  ) {
    return 'Parte Diversificada';
  }

  // Matemática e Ciências da Natureza
  if (
    k.includes('matematica') ||
    k === 'mat' ||
    k.includes('ciencia') ||
    k.includes('biologia') ||
    (k.includes('fisica') && !k.includes('educacao') && !k.includes('ed')) ||
    k.includes('quimica') ||
    (k.includes('pratica') && k.includes('exp')) ||
    k.includes('pr exp') ||
    k.includes('laboratorio')
  ) {
    return 'Matemática e Ciências da Natureza';
  }

  // Humanas
  if (
    k.includes('historia') ||
    k.includes('geografia') ||
    k.includes('filosofia') ||
    k.includes('sociologia') ||
    k.includes('ensino religioso') ||
    k.includes('humanas')
  ) {
    return 'Humanas';
  }

  // Linguagens (Português, Redação e Leitura, Inglês, Ed. Física, EMA, Arte, Espanhol, Literatura)
  if (
    k.includes('portugues') ||
    k.includes('lingua') ||
    k.includes('redacao') ||
    k.startsWith('red ') ||
    k.includes('leitura') ||
    k.includes('ingles') ||
    k.includes('espanhol') ||
    k.includes('ed fisica') ||
    k.includes('educacao fisica') ||
    k === 'ema' ||
    k.includes('ema') ||
    k.includes('arte') ||
    k.includes('literatura')
  ) {
    return 'Linguagens';
  }

  // Fallback pela área do professor na aba Equipe
  const tCode = String(teacherAreaCode || '').trim().toUpperCase();
  if (tCode === 'MAT' || tCode === 'CNT') return 'Matemática e Ciências da Natureza';
  if (tCode === 'CHS') return 'Humanas';
  if (tCode === 'INOVA' || tCode === 'PD') return 'Parte Diversificada';
  return 'Linguagens';
}

/**
 * Gera chave segura para uso como propriedade de mapa no Firestore (sem pontos, barras ou acentos).
 */
export function normalizeDisciplineFirestoreKey(raw?: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || 'disciplina';
}

/**
 * Normaliza nomes (estudantes, tutores ou docentes) para comparação segura sem acentos/pontuação.
 * Quando `stripTeacherTitle` for true, remove prefixos como "Prof." / "Profª." antes de comparar.
 */
export function normalizeNameForMatch(
  value?: string,
  options?: { stripTeacherTitle?: boolean }
): string {
  let normalized = String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (options?.stripTeacherTitle) {
    normalized = normalized.replace(/\bprof[aª]?\.?\s*/g, '');
  }

  return normalized
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
