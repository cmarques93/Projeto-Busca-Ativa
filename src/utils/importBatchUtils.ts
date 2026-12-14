import type {
  BimesterId,
  MaterialDigitalLessonData,
  PrioritizedCurriculumEntry,
} from '../types';
import { BIMESTER_LABELS } from './planningUtils';

export const ALL_BIMESTERS: BimesterId[] = ['1B', '2B', '3B', '4B'];

export interface AsyncImportProgress {
  active: boolean;
  phase: 'unpacking' | 'reading' | 'extracting' | 'publishing';
  current: number;
  total: number;
  percent: number;
  currentLabel: string;
  subLabel?: string;
  startedAtMs: number;
  etaLabel: string;
}

export interface DryRunSeriesRow {
  anoSerie: string;
  byBimester: Record<BimesterId, number>;
  totalAulas: number;
  matchedGuidesCount: number;
  unlinkedGuidesCount: number;
}

export interface DryRunWarningItem {
  id: string;
  scope: string;
  message: string;
}

export interface DryRunSummaryReport {
  sourceKind: 'curriculum' | 'material_digital';
  totalEntries: number;
  totalAulas: number;
  totalAprendizagens: number;
  totalHabilidades: number;
  totalDinamicasAtivas: number;
  totalYoutubeLinks: number;
  totalVideoLinks: number;
  totalConducaoOrientacoes: number;
  seriesRows: DryRunSeriesRow[];
  warnings: DryRunWarningItem[];
  hasBlockingMissingMeta: boolean;
}

/**
 * Cede controle à thread principal do navegador entre itens/páginas para impedir
 * travamento da aba em computadores escolares modestos.
 */
export function yieldToMainThread(): Promise<void> {
  return new Promise(resolve => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        window.setTimeout(resolve, 0);
      });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * Calcula e formata estimativa realista de conclusão (ETA) com base no tempo decorrido.
 */
export function formatEtaRemaining(
  startedAtMs: number,
  completed: number,
  total: number
): string {
  if (!total || total <= 0) return 'Calculando estimativa...';
  if (completed <= 0) return 'Calculando estimativa...';
  if (completed >= total) return 'Concluindo...';

  const elapsedMs = Math.max(150, Date.now() - startedAtMs);
  const avgPerItemMs = elapsedMs / completed;
  const remainingItems = Math.max(0, total - completed);
  const remainingSec = Math.max(1, Math.round((avgPerItemMs * remainingItems) / 1000));

  if (remainingSec < 60) {
    return `~${remainingSec}s restantes`;
  }
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return secs > 0 ? `~${mins}min ${secs}s restantes` : `~${mins}min restantes`;
}

export function buildProgressSnapshot(params: {
  phase: AsyncImportProgress['phase'];
  current: number;
  total: number;
  currentLabel: string;
  subLabel?: string;
  startedAtMs: number;
}): AsyncImportProgress {
  const safeTotal = Math.max(1, params.total);
  const safeCurrent = Math.min(Math.max(0, params.current), safeTotal);
  const percent = Math.min(100, Math.max(0, Math.round((safeCurrent / safeTotal) * 100)));
  return {
    active: true,
    phase: params.phase,
    current: safeCurrent,
    total: safeTotal,
    percent,
    currentLabel: params.currentLabel,
    subLabel: params.subLabel,
    startedAtMs: params.startedAtMs,
    etaLabel: formatEtaRemaining(params.startedAtMs, safeCurrent, safeTotal),
  };
}

function isYoutubeUrl(url?: string): boolean {
  if (!url) return false;
  return /(?:youtube\.com\/watch|youtu\.be\/|youtube\.com\/shorts|youtube\.com\/embed)/i.test(url);
}

function countMaterialDigitalSignals(md?: MaterialDigitalLessonData | null): {
  dinamicas: number;
  youtubeLinks: number;
  totalVideos: number;
  conducao: number;
} {
  if (!md) {
    return { dinamicas: 0, youtubeLinks: 0, totalVideos: 0, conducao: 0 };
  }
  const dinamicas = Array.isArray(md.tecnicasAtivas) ? md.tecnicasAtivas.length : 0;
  const videos = Array.isArray(md.videos) ? md.videos : [];
  const totalVideos = videos.length;
  const youtubeLinks = videos.filter(v => isYoutubeUrl(v.url)).length;
  const conducao = Array.isArray(md.conducaoProfessor) ? md.conducaoProfessor.length : 0;
  return { dinamicas, youtubeLinks, totalVideos, conducao };
}

function sortSeriesNames(a: string, b: string): number {
  const extractRank = (s: string) => {
    const ano = s.match(/(\d+)\s*[º°]?\s*ano/i);
    if (ano) return Number(ano[1]);
    const em = s.match(/(\d+)\s*[ªº°]?\s*s[eé]rie/i);
    if (em) return 10 + Number(em[1]);
    return 99;
  };
  return extractRank(a) - extractRank(b) || a.localeCompare(b, 'pt-BR');
}

/**
 * Monta o relatório estruturado de Pré-Validação (Dry-Run) para o Guia do Currículo Priorizado
 * (seja um único arquivo Excel/PDF ou múltiplos recortes Série × Bimestre extraídos em lote).
 */
export function buildCurriculumDryRunSummary(params: {
  entries: PrioritizedCurriculumEntry[];
  extraWarnings?: string[];
  failedSlices?: Array<{ label: string; reason: string }>;
  expectedMultiBimester?: boolean;
}): DryRunSummaryReport {
  const { entries, extraWarnings = [], failedSlices = [], expectedMultiBimester = false } = params;
  const seriesMap = new Map<string, DryRunSeriesRow>();
  const warnings: DryRunWarningItem[] = [];

  let totalAulas = 0;
  let totalAprendizagens = 0;
  let totalHabilidades = 0;
  let totalDinamicasAtivas = 0;
  let totalYoutubeLinks = 0;
  let totalVideoLinks = 0;
  let totalConducaoOrientacoes = 0;
  let hasBlockingMissingMeta = false;

  entries.forEach((entry, idx) => {
    const serieLabel = entry.anoSerie?.trim() || 'Série não identificada';
    const discLabel = entry.componenteCurricular?.trim() || '';
    const bim: BimesterId = ALL_BIMESTERS.includes(entry.bimestre) ? entry.bimestre : '1B';
    const aulas = Array.isArray(entry.aulas) ? entry.aulas : [];
    const aes = Array.isArray(entry.aprendizagensEssenciais) ? entry.aprendizagensEssenciais : [];
    const habs = [
      ...(Array.isArray(entry.habilidadesPrevias) ? entry.habilidadesPrevias : []),
      ...(Array.isArray(entry.habilidadesCurriculoPaulista) ? entry.habilidadesCurriculoPaulista : []),
    ];

    if (!seriesMap.has(serieLabel)) {
      seriesMap.set(serieLabel, {
        anoSerie: serieLabel,
        byBimester: { '1B': 0, '2B': 0, '3B': 0, '4B': 0 },
        totalAulas: 0,
        matchedGuidesCount: 0,
        unlinkedGuidesCount: 0,
      });
    }
    const row = seriesMap.get(serieLabel)!;
    row.byBimester[bim] += aulas.length;
    row.totalAulas += aulas.length;
    row.matchedGuidesCount += 1;

    totalAulas += aulas.length;
    totalAprendizagens += aes.length;
    totalHabilidades += habs.length;

    let entryEmptyLessons = 0;
    let entryNoSkillLessons = 0;

    for (const aula of aulas) {
      if (!aula.titulo?.trim() && !aula.conteudo?.trim()) {
        entryEmptyLessons++;
      }
      if (!aula.habilidadePaulista?.trim()) {
        entryNoSkillLessons++;
      }
      const mdCounts = countMaterialDigitalSignals(aula.materialDigital);
      totalDinamicasAtivas += mdCounts.dinamicas;
      totalYoutubeLinks += mdCounts.youtubeLinks;
      totalVideoLinks += mdCounts.totalVideos;
      totalConducaoOrientacoes += mdCounts.conducao;

      // Também contabiliza links YouTube eventualmente presentes nas referências/recursos da aula
      if (!aula.materialDigital && aula.recursosSugeridos) {
        const ytMatches = aula.recursosSugeridos.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch|youtu\.be\/)[^\s)]+/gi);
        if (ytMatches) {
          totalYoutubeLinks += ytMatches.length;
          totalVideoLinks += ytMatches.length;
        }
      }
    }

    const scopeLabel = `${serieLabel} · ${BIMESTER_LABELS[bim]}${discLabel ? ` (${discLabel})` : ''}`;

    if (!entry.anoSerie?.trim() || !discLabel) {
      hasBlockingMissingMeta = true;
      warnings.push({
        id: `meta_${idx}`,
        scope: scopeLabel,
        message: 'Ano/Série ou Componente Curricular obrigatório está vazio neste guia.',
      });
    }
    if (aulas.length === 0) {
      warnings.push({
        id: `no_aulas_${idx}`,
        scope: scopeLabel,
        message: 'Nenhuma aula foi identificada neste recorte (Escopo-Sequência vazio).',
      });
    } else if (entryEmptyLessons > 0) {
      warnings.push({
        id: `empty_aulas_${idx}`,
        scope: scopeLabel,
        message: `${entryEmptyLessons} aula(s) sem título ou conteúdo preenchido.`,
      });
    }
    if (aes.length === 0) {
      warnings.push({
        id: `no_aes_${idx}`,
        scope: scopeLabel,
        message: 'Bloco obrigatório "Aprendizagens Essenciais" ficou vazio neste recorte.',
      });
    }
    if (aulas.length > 0 && entryNoSkillLessons === aulas.length && habs.length === 0) {
      warnings.push({
        id: `no_skills_${idx}`,
        scope: scopeLabel,
        message: 'Nenhuma habilidade do Currículo Paulista foi vinculada às aulas extraídas.',
      });
    }
  });

  const seriesRows = Array.from(seriesMap.values()).sort((a, b) =>
    sortSeriesNames(a.anoSerie, b.anoSerie)
  );

  // Alerta quando em lote multi-bimestre alguma série ficou com bimestres vazios
  if (expectedMultiBimester || entries.length > 1) {
    for (const row of seriesRows) {
      const missingBims = ALL_BIMESTERS.filter(b => row.byBimester[b] === 0);
      if (missingBims.length > 0 && missingBims.length < 4) {
        warnings.push({
          id: `missing_bim_${row.anoSerie}`,
          scope: row.anoSerie,
          message: `Bimestre(s) sem aulas identificadas neste lote: ${missingBims.map(b => BIMESTER_LABELS[b]).join(', ')}.`,
        });
      }
    }
  }

  failedSlices.forEach((f, idx) => {
    warnings.push({
      id: `failed_slice_${idx}`,
      scope: f.label,
      message: `Falha na extração: ${f.reason}`,
    });
  });

  extraWarnings.forEach((w, idx) => {
    if (w && w.trim()) {
      warnings.push({
        id: `extra_${idx}`,
        scope: 'Extração automática',
        message: w.trim(),
      });
    }
  });

  return {
    sourceKind: 'curriculum',
    totalEntries: entries.length,
    totalAulas,
    totalAprendizagens,
    totalHabilidades,
    totalDinamicasAtivas,
    totalYoutubeLinks,
    totalVideoLinks,
    totalConducaoOrientacoes,
    seriesRows,
    warnings,
    hasBlockingMissingMeta,
  };
}

export interface MaterialDigitalDryRunRowInput {
  id: string;
  fileName: string;
  anoSerie: string;
  bimestre: BimesterId;
  componenteCurricular: string;
  aulaNumero: string;
  lessonData: MaterialDigitalLessonData;
  warnings: string[];
}

export interface MaterialDigitalDryRunGroupInput {
  key: string;
  componenteCurricular: string;
  anoSerie: string;
  bimestre: BimesterId;
  rows: MaterialDigitalDryRunRowInput[];
  matchedCurriculum?: PrioritizedCurriculumEntry;
}

/**
 * Monta o relatório estruturado de Pré-Validação (Dry-Run) para o lote do Material Digital
 * antes de publicar/vincular aulas na Base Curricular.
 */
export function buildMaterialDigitalDryRunSummary(params: {
  selectedRows: MaterialDigitalDryRunRowInput[];
  groupedPreview: MaterialDigitalDryRunGroupInput[];
  failedFiles: Array<{ fileName: string; reason: string }>;
}): DryRunSummaryReport {
  const { selectedRows, groupedPreview, failedFiles } = params;
  const seriesMap = new Map<string, DryRunSeriesRow>();
  const warnings: DryRunWarningItem[] = [];

  let totalDinamicasAtivas = 0;
  let totalYoutubeLinks = 0;
  let totalVideoLinks = 0;
  let totalConducaoOrientacoes = 0;
  let totalHabilidades = 0;
  let hasBlockingMissingMeta = false;

  let missingMetaCount = 0;
  let noConducaoCount = 0;
  let noDinamicaCount = 0;
  let lowSlideCount = 0;

  for (const row of selectedRows) {
    const serieLabel = row.anoSerie?.trim() || 'Série não identificada';
    const bim: BimesterId = ALL_BIMESTERS.includes(row.bimestre) ? row.bimestre : '1B';

    if (!seriesMap.has(serieLabel)) {
      seriesMap.set(serieLabel, {
        anoSerie: serieLabel,
        byBimester: { '1B': 0, '2B': 0, '3B': 0, '4B': 0 },
        totalAulas: 0,
        matchedGuidesCount: 0,
        unlinkedGuidesCount: 0,
      });
    }
    const sRow = seriesMap.get(serieLabel)!;
    sRow.byBimester[bim] += 1;
    sRow.totalAulas += 1;

    if (!row.componenteCurricular?.trim() || !row.anoSerie?.trim() || !row.aulaNumero?.trim()) {
      missingMetaCount++;
      hasBlockingMissingMeta = true;
    }

    const md = row.lessonData;
    const counts = countMaterialDigitalSignals(md);
    totalDinamicasAtivas += counts.dinamicas;
    totalYoutubeLinks += counts.youtubeLinks;
    totalVideoLinks += counts.totalVideos;
    totalConducaoOrientacoes += counts.conducao;
    if (md.habilidade?.trim()) totalHabilidades++;

    if (counts.conducao === 0) noConducaoCount++;
    if (counts.dinamicas === 0) noDinamicaCount++;
    if ((md.totalSlides || 0) <= 1) lowSlideCount++;
  }

  for (const grp of groupedPreview) {
    const serieLabel = grp.anoSerie?.trim() || 'Série não identificada';
    const sRow = seriesMap.get(serieLabel);
    if (sRow) {
      if (grp.matchedCurriculum) sRow.matchedGuidesCount += 1;
      else sRow.unlinkedGuidesCount += 1;
    }
    if (!grp.matchedCurriculum) {
      warnings.push({
        id: `unlinked_group_${grp.key}`,
        scope: `${grp.componenteCurricular} · ${grp.anoSerie} · ${BIMESTER_LABELS[grp.bimestre]}`,
        message: `Sem Guia do Currículo Priorizado pré-existente para este bloco (${grp.rows.length} aula(s)). Ao confirmar, um novo Guia será criado automaticamente.`,
      });
    }
  }

  if (missingMetaCount > 0) {
    warnings.push({
      id: 'md_missing_meta',
      scope: 'Vínculo obrigatório',
      message: `${missingMetaCount} aula(s) estão sem Componente Curricular, Ano/Série ou Nº da Aula preenchido. Corrija na lista abaixo antes de publicar.`,
    });
  }

  if (lowSlideCount > 0) {
    warnings.push({
      id: 'md_low_slides',
      scope: 'Leitura de slides',
      message: `${lowSlideCount} arquivo(s) apresentaram 1 ou nenhum slide legível (possível PDF digitalizado como imagem).`,
    });
  }

  if (selectedRows.length > 0 && noConducaoCount === selectedRows.length) {
    warnings.push({
      id: 'md_no_conducao',
      scope: 'Orientações de condução',
      message: 'Nenhuma orientação de condução docente ("Para professores" / notas do apresentador) foi encontrada nos arquivos selecionados.',
    });
  } else if (noConducaoCount > 0) {
    warnings.push({
      id: 'md_partial_conducao',
      scope: 'Orientações de condução',
      message: `${noConducaoCount} de ${selectedRows.length} aula(s) não possuem seção "Para professores" / orientações de condução vinculadas.`,
    });
  }

  if (selectedRows.length > 0 && noDinamicaCount === selectedRows.length) {
    warnings.push({
      id: 'md_no_dinamicas',
      scope: 'Dinâmicas ativas',
      message: 'Nenhuma dinâmica ativa (ex.: Virem e Conversem, Todo Mundo Escreve, Bilhete de Saída) foi identificada automaticamente neste lote.',
    });
  }

  if (failedFiles.length > 0) {
    warnings.push({
      id: 'md_failed_files',
      scope: 'Arquivos com falha',
      message: `${failedFiles.length} arquivo(s) não puderam ser lidos durante a descompactação/extração e não serão gravados.`,
    });
  }

  const seriesRows = Array.from(seriesMap.values()).sort((a, b) =>
    sortSeriesNames(a.anoSerie, b.anoSerie)
  );

  return {
    sourceKind: 'material_digital',
    totalEntries: groupedPreview.length,
    totalAulas: selectedRows.length,
    totalAprendizagens: 0,
    totalHabilidades,
    totalDinamicasAtivas,
    totalYoutubeLinks,
    totalVideoLinks,
    totalConducaoOrientacoes,
    seriesRows,
    warnings,
    hasBlockingMissingMeta,
  };
}
