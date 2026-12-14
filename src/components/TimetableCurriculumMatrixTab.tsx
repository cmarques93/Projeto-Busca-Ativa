import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Plus,
  Trash2,
  Copy,
  Lock,
  Save,
  Pencil,
  X,
  CheckCircle2,
  Upload,
  Download,
  FileSpreadsheet,
  AlertTriangle,
  Loader2,
  Layers,
} from 'lucide-react';
import {
  AnnualTimetableCriteria,
  CurriculumPedagogicalBlock,
  DEFAULT_ACADEMIC_YEAR,
  GradeCurriculumEntry,
  School,
  SchoolClass,
  TimetableWorkspace,
  UserSession,
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';
import { getActiveAcademicYear, matchesAcademicYear } from '../lib/academicYearState';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import { registrarAuditoria } from '../lib/auditService';
import {
  deriveInitialGradeCurriculumFromMatrix,
  normalizeText,
  syncGradeCurriculumToMatrix,
} from '../utils/timetableEngine';
import {
  type TabularCurriculumParseResult,
  classifyMatrixSeriesStage,
  inferCurriculumPedagogicalBlock,
  mergeGradeCurriculumEntries,
  normalizeGradeSeriesMatchKey,
  normalizeMatrixSeriesLabel,
} from '../utils/curriculumPdfCore';
import {
  downloadCurriculumMatrixTemplateXlsx,
  parseCurriculumMatrixFile,
} from '../utils/curriculumMatrixFileService';
import { InfoTooltip } from './InfoTooltip';

const STANDARD_EF_SERIES = ['6º Ano', '7º Ano', '8º Ano', '9º Ano'] as const;
const STANDARD_EM_SERIES = ['1ª Série', '2ª Série', '3ª Série'] as const;

const COMMON_GRADE_SERIES_SUGGESTIONS = [
  '6º Ano',
  '7º Ano',
  '8º Ano',
  '9º Ano',
  '1ª Série',
  '2ª Série',
  '3ª Série',
  '1º Ano',
  '2º Ano',
  '3º Ano',
  '4º Ano',
  '5º Ano',
];

const COMMON_AREA_SUGGESTIONS = [
  'Linguagens',
  'Matemática',
  'Ciências da Natureza',
  'Ciências Humanas',
  'Ensino Religioso',
  'Parte Diversificada',
  'Itinerário Formativo',
];

const COMMON_DISCIPLINE_SUGGESTIONS = [
  'Língua Portuguesa',
  'Matemática',
  'História',
  'Geografia',
  'Ciências',
  'Biologia',
  'Física',
  'Química',
  'Língua Inglesa',
  'Inglês (Itinerário)',
  'Arte',
  'Educação Física',
  'Filosofia',
  'Sociologia',
  'Ensino Religioso*',
  'Redação e Leitura',
  'Tecnologia e Inovação',
  'Projeto de Vida',
  'Educação Financeira',
  'Orientação de Estudos - Língua Portuguesa',
  'Orientação de Estudos - Matemática',
  'Práticas Experimentais',
  'Eletivas',
  'Protagonismo Juvenil',
  'Clube Juvenil / Tutoria',
];

interface TimetableCurriculumMatrixTabProps {
  workspace: TimetableWorkspace;
  criteria: AnnualTimetableCriteria;
  classes: SchoolClass[];
  canEditMatrix: boolean;
  activeAcademicYear?: number;
  school?: School | null;
  currentUser?: UserSession | null;
  onChangeAcademicYear?: (year: number) => void;
  onUpdateWorkspace: (nextWorkspace: TimetableWorkspace, message: string, undoLabel: string) => void;
  onOpenTeamTab?: () => void;
}

function formatBlockLabel(block?: CurriculumPedagogicalBlock): string {
  return block === 'parte_diversificada_itinerario' ? 'PD / Itinerário' : 'BNCC / FGB';
}

function getSeriesSortOrder(label: string): number {
  const stage = classifyMatrixSeriesStage(label);
  if (stage === 'EF') return 0;
  if (stage === 'EM') return 1;
  return 2;
}

function toCanonicalSeriesDisplay(raw: string): string {
  return normalizeMatrixSeriesLabel(raw) || raw.trim();
}

function getEntryComponentName(entry: GradeCurriculumEntry): string {
  return (entry.componenteCurricular || entry.discipline || '').trim();
}

function getEntryWeeklyLessons(entry: GradeCurriculumEntry): number {
  const raw = entry.aulasSemanais ?? entry.weeklyLessons ?? 0;
  return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
}

export const TimetableCurriculumMatrixTab: React.FC<TimetableCurriculumMatrixTabProps> = ({
  workspace,
  criteria,
  classes,
  canEditMatrix,
  activeAcademicYear,
  school,
  currentUser,
  onChangeAcademicYear,
  onUpdateWorkspace,
}) => {
  const schoolId = workspace.schoolId || storageService.getActiveSchoolId();
  const activeSystemYear = useMemo(
    () => activeAcademicYear || getActiveAcademicYear() || workspace.activeYear || DEFAULT_ACADEMIC_YEAR,
    [activeAcademicYear, workspace.activeYear]
  );

  // Ano letivo sincronizado exclusivamente com o seletor principal do cabeçalho
  const [selectedMatrixYear, setSelectedMatrixYear] = useState<number>(activeSystemYear);
  const [yearWorkspace, setYearWorkspace] = useState<TimetableWorkspace>(() =>
    selectedMatrixYear === activeSystemYear
      ? workspace
      : storageService.getTimetableWorkspace(schoolId, selectedMatrixYear)
  );
  const [isLoadingYear, setIsLoadingYear] = useState<boolean>(false);
  const [localFeedback, setLocalFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const showLocalFeedback = (text: string, type: 'success' | 'error' = 'success') => {
    setLocalFeedback({ text, type });
    setTimeout(() => setLocalFeedback(null), 5000);
  };

  // Mantém selectedMatrixYear sincronizado sempre que a chave global de ano mudar
  useEffect(() => {
    setSelectedMatrixYear(activeSystemYear);
    setImportError(null);
    setImportPreview(null);
  }, [activeSystemYear]);

  // Mantém o ano selecionado sincronizado quando o workspace ativo mudar externamente
  useEffect(() => {
    if (selectedMatrixYear === activeSystemYear) {
      setYearWorkspace(workspace);
      return;
    }

    if (isDemoModeActive()) {
      setYearWorkspace(storageService.getTimetableWorkspace(schoolId, selectedMatrixYear));
      return;
    }

    let cancelled = false;
    const localWs = storageService.getTimetableWorkspace(schoolId, selectedMatrixYear);
    setYearWorkspace(localWs);
    setIsLoadingYear(true);

    firestoreService
      .getTimetableWorkspace(schoolId, selectedMatrixYear)
      .then(cloudWs => {
        if (cancelled) return;
        if (cloudWs && cloudWs.criteriaByYear && Array.isArray(cloudWs.periods)) {
          storageService.setTimetableWorkspace(cloudWs, schoolId, selectedMatrixYear);
          setYearWorkspace(cloudWs);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsLoadingYear(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedMatrixYear, activeSystemYear, schoolId, workspace]);

  // Todos os registros do workspace alvo (para preservar outros anos no Modo Simulação)
  const allTargetGradeCurriculum = useMemo<GradeCurriculumEntry[]>(() => {
    if (yearWorkspace.gradeCurriculum && yearWorkspace.gradeCurriculum.length > 0) {
      return yearWorkspace.gradeCurriculum;
    }
    // Retrocompatibilidade estrita com 2026 legado quando ainda não existe gradeCurriculum salvo
    if (selectedMatrixYear === DEFAULT_ACADEMIC_YEAR && selectedMatrixYear === activeSystemYear) {
      return deriveInitialGradeCurriculumFromMatrix(yearWorkspace, classes);
    }
    return [];
  }, [yearWorkspace, selectedMatrixYear, activeSystemYear, classes]);

  // Recorte isolado estritamente em schoolId atual + selectedMatrixYear (matchesAcademicYear)
  const savedGradeCurriculum = useMemo<GradeCurriculumEntry[]>(() => {
    return allTargetGradeCurriculum
      .filter(e => matchesAcademicYear(e.anoLetivo, selectedMatrixYear))
      .map(e => {
        const comp = getEntryComponentName(e);
        const aulas = getEntryWeeklyLessons(e);
        return {
          ...e,
          schoolId: e.schoolId || schoolId,
          gradeSeries: toCanonicalSeriesDisplay(e.gradeSeries),
          componenteCurricular: comp,
          discipline: comp,
          aulasSemanais: aulas,
          weeklyLessons: aulas,
          anoLetivo: e.anoLetivo ?? selectedMatrixYear,
        };
      });
  }, [allTargetGradeCurriculum, selectedMatrixYear, schoolId]);

  // Estado de edição manual (Diretor/Admin)
  const [draftCurriculum, setDraftCurriculum] = useState<GradeCurriculumEntry[]>(savedGradeCurriculum);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [isDirty, setIsDirty] = useState<boolean>(false);

  // Importação tabular (.xlsx, .csv, .pdf) + Pré-visualização
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isParsingFile, setIsParsingFile] = useState<boolean>(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<TabularCurriculumParseResult | null>(null);
  const [previewSheetFilter, setPreviewSheetFilter] = useState<string>('__ALL__');

  useEffect(() => {
    setDraftCurriculum(savedGradeCurriculum);
    setIsDirty(false);
    setIsEditing(false);
  }, [savedGradeCurriculum, canEditMatrix, selectedMatrixYear]);

  const gradeCurriculum = isEditing || isDirty ? draftCurriculum : savedGradeCurriculum;

  // Lista canônica de Anos/Séries (6º..9º Ano + 1ª..3ª Série + eventuais séries personalizadas salvas no ano)
  const allGradeSeries = useMemo<string[]>(() => {
    const byKey = new Map<string, string>();
    for (const s of [...STANDARD_EF_SERIES, ...STANDARD_EM_SERIES]) {
      byKey.set(normalizeGradeSeriesMatchKey(s), s);
    }
    for (const entry of gradeCurriculum) {
      const label = toCanonicalSeriesDisplay(entry.gradeSeries);
      const key = normalizeGradeSeriesMatchKey(label);
      if (key && !byKey.has(key)) {
        byKey.set(key, label);
      }
    }
    return Array.from(byKey.values()).sort((a, b) => {
      const orderDiff = getSeriesSortOrder(a) - getSeriesSortOrder(b);
      if (orderDiff !== 0) return orderDiff;
      return a.localeCompare(b, 'pt-BR', { numeric: true });
    });
  }, [gradeCurriculum]);

  const [selectedSeries, setSelectedSeries] = useState<string>('6º Ano');
  const [customSeriesInput, setCustomSeriesInput] = useState('');
  const [showAddSeries, setShowAddSeries] = useState(false);

  // Formulário manual (estritamente Área de Conhecimento + Componente Curricular + Aulas Semanais >= 0)
  const [newArea, setNewArea] = useState('');
  const [newComponent, setNewComponent] = useState('');
  const [newWeeklyLessons, setNewWeeklyLessons] = useState<number>(2);
  const [copySourceSeries, setCopySourceSeries] = useState('');

  const activeSeriesLabel = useMemo(() => {
    const selectedKey = normalizeGradeSeriesMatchKey(selectedSeries);
    const matched = allGradeSeries.find(s => normalizeGradeSeriesMatchKey(s) === selectedKey);
    if (matched) return matched;
    if (selectedSeries.trim()) return toCanonicalSeriesDisplay(selectedSeries);
    return allGradeSeries[0] || '6º Ano';
  }, [allGradeSeries, selectedSeries]);

  const activeEntries = useMemo(() => {
    const activeKey = normalizeGradeSeriesMatchKey(activeSeriesLabel);
    return gradeCurriculum
      .filter(e => normalizeGradeSeriesMatchKey(e.gradeSeries) === activeKey)
      .sort((a, b) => {
        const blockA = a.blocoPedagogico === 'parte_diversificada_itinerario' ? 1 : 0;
        const blockB = b.blocoPedagogico === 'parte_diversificada_itinerario' ? 1 : 0;
        if (blockA !== blockB) return blockA - blockB;
        const areaCmp = (a.areaConhecimento || '').localeCompare(
          b.areaConhecimento || '',
          'pt-BR'
        );
        if (areaCmp !== 0) return areaCmp;
        return getEntryComponentName(a).localeCompare(getEntryComponentName(b), 'pt-BR');
      });
  }, [gradeCurriculum, activeSeriesLabel]);

  const totalWeeklyLessons = useMemo(
    () => activeEntries.reduce((sum, e) => sum + getEntryWeeklyLessons(e), 0),
    [activeEntries]
  );

  const bnccWeeklyLessons = useMemo(
    () =>
      activeEntries
        .filter(e => {
          const block =
            e.blocoPedagogico ||
            (e.areaConhecimento ? inferCurriculumPedagogicalBlock(e.areaConhecimento) : 'bncc_fgb');
          return block !== 'parte_diversificada_itinerario';
        })
        .reduce((sum, e) => sum + getEntryWeeklyLessons(e), 0),
    [activeEntries]
  );

  const pdWeeklyLessons = useMemo(
    () => totalWeeklyLessons - bnccWeeklyLessons,
    [totalWeeklyLessons, bnccWeeklyLessons]
  );

  const configuredSeriesCount = useMemo(() => {
    const set = new Set<string>();
    for (const e of gradeCurriculum) {
      set.add(normalizeGradeSeriesMatchKey(e.gradeSeries));
    }
    return set.size;
  }, [gradeCurriculum]);

  // Grava estritamente no schoolId atual + selectedMatrixYear sem exigir professores ou alterar grade de outro ano
  const persistMatrixForSelectedYear = (
    nextFullCurriculumForTarget: GradeCurriculumEntry[],
    message: string,
    undoLabel: string,
    auditAction: string,
    auditDetails: string
  ) => {
    const isActiveSystemYear = selectedMatrixYear === activeSystemYear;
    const activeYearEntries = nextFullCurriculumForTarget.filter(e =>
      matchesAcademicYear(e.anoLetivo, selectedMatrixYear)
    );

    if (isDemoModeActive()) {
      // No Modo Simulação o workspace em memória agrega os anos diferenciados por entry.anoLetivo
      const syncedMatrix = isActiveSystemYear
        ? syncGradeCurriculumToMatrix(
            { ...workspace, gradeCurriculum: activeYearEntries },
            classes,
            activeYearEntries,
            criteria
          )
        : workspace.matrix;

      const nextWs: TimetableWorkspace = {
        ...workspace,
        gradeCurriculum: nextFullCurriculumForTarget,
        matrix: syncedMatrix,
      };
      setYearWorkspace(nextWs);
      onUpdateWorkspace(nextWs, message, undoLabel);
    } else if (isActiveSystemYear) {
      // Ano letivo igual ao ativo no sistema: atualiza workspace ativo e mantém leitura sincronizada com Grade/Planejamento/Síntese
      const syncedMatrix = syncGradeCurriculumToMatrix(
        { ...workspace, gradeCurriculum: activeYearEntries },
        classes,
        activeYearEntries,
        criteria
      );
      const nextWs: TimetableWorkspace = {
        ...workspace,
        schoolId,
        activeYear: selectedMatrixYear,
        gradeCurriculum: nextFullCurriculumForTarget,
        matrix: syncedMatrix,
      };
      setYearWorkspace(nextWs);
      onUpdateWorkspace(nextWs, message, undoLabel);
    } else {
      // Ano letivo futuro/distinto (ex: cadastrando 2027 ou 2028 estando em 2026):
      // persiste isoladamente em (schoolId, selectedMatrixYear) sem tocar nos dados de 2026 nem em horários/professores.
      const nextTargetWs: TimetableWorkspace = {
        ...yearWorkspace,
        schoolId,
        activeYear: selectedMatrixYear,
        gradeCurriculum: activeYearEntries,
      };
      const savedWs = storageService.saveTimetableWorkspace(
        nextTargetWs,
        false,
        schoolId,
        selectedMatrixYear
      );
      setYearWorkspace(savedWs);
      showLocalFeedback(message, 'success');
    }

    registrarAuditoria(
      auditAction,
      'grade_calendario',
      `matriz_${schoolId}_${selectedMatrixYear}`,
      auditDetails
    ).catch(() => {});
  };

  const handleSaveMatrix = () => {
    if (!canEditMatrix) return;

    const otherYearsEntries = allTargetGradeCurriculum.filter(
      e => !matchesAcademicYear(e.anoLetivo, selectedMatrixYear)
    );
    const stampedSelectedYear: GradeCurriculumEntry[] = draftCurriculum.map(e => {
      const comp = getEntryComponentName(e);
      const aulas = getEntryWeeklyLessons(e);
      return {
        ...e,
        schoolId,
        gradeSeries: toCanonicalSeriesDisplay(e.gradeSeries),
        componenteCurricular: comp,
        discipline: comp,
        aulasSemanais: aulas,
        weeklyLessons: aulas,
        anoLetivo: selectedMatrixYear,
      };
    });

    const nextFullCurriculum = [...otherYearsEntries, ...stampedSelectedYear];
    setIsDirty(false);
    setIsEditing(false);

    persistMatrixForSelectedYear(
      nextFullCurriculum,
      `Matriz Curricular ${selectedMatrixYear} salva (${stampedSelectedYear.length} componente(s)).`,
      `Salvar Matriz ${selectedMatrixYear}`,
      'EDITOU_MATRIZ_CURRICULAR',
      `Salvou Matriz Curricular (${selectedMatrixYear}): ${stampedSelectedYear.length} componente(s) cadastrados.`
    );
  };

  const handleCancelEdit = () => {
    setDraftCurriculum(savedGradeCurriculum);
    setIsDirty(false);
    setIsEditing(false);
  };

  const handleStartEdit = () => {
    if (!canEditMatrix) return;
    setDraftCurriculum(savedGradeCurriculum);
    setIsEditing(true);
  };

  const handleDownloadTemplate = () => {
    if (!canEditMatrix) return;
    downloadCurriculumMatrixTemplateXlsx(selectedMatrixYear);
    registrarAuditoria(
      'EXPORTOU_EXCEL',
      'grade_calendario',
      `modelo_matriz_${selectedMatrixYear}`,
      `Baixou Modelo Oficial da Matriz Curricular (.xlsx) PEI 9h (${selectedMatrixYear}).`
    ).catch(() => {});
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canEditMatrix) return;
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportError(null);
    setIsParsingFile(true);
    try {
      const parsed = await parseCurriculumMatrixFile(file, selectedMatrixYear, schoolId);
      setPreviewSheetFilter('__ALL__');
      setImportPreview(parsed);
    } catch (err: any) {
      setImportError(
        err?.message || 'Não foi possível ler o arquivo selecionado. Verifique o formato.'
      );
    } finally {
      setIsParsingFile(false);
    }
  };

  const handleConfirmImport = () => {
    if (!canEditMatrix || !importPreview || importPreview.entries.length === 0) return;

    const merged = mergeGradeCurriculumEntries(
      allTargetGradeCurriculum,
      importPreview.entries,
      importPreview.importedSeries,
      selectedMatrixYear,
      schoolId
    );

    const seriesLabelList = importPreview.importedSeries.join(', ');
    const firstImportedSeries = importPreview.importedSeries[0];

    setImportPreview(null);
    setIsEditing(false);
    setIsDirty(false);

    if (firstImportedSeries) {
      setSelectedSeries(firstImportedSeries);
    }

    persistMatrixForSelectedYear(
      merged,
      `Matriz ${selectedMatrixYear} importada (${importPreview.sourceName}): ${importPreview.entries.length} registro(s) em ${importPreview.importedSeries.length} série(s), preservando demais etapas.`,
      `Importar Matriz ${selectedMatrixYear} (${importPreview.sourceName})`,
      'IMPORTOU_MATRIZ_CURRICULAR',
      `Importou "${importPreview.sourceName}" em ${selectedMatrixYear}: ${importPreview.entries.length} componente(s) nas séries [${seriesLabelList}]. Abas ignoradas: ${importPreview.ignoredSheets.length}.`
    );
  };

  const handleAddSeries = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditMatrix) return;
    const clean = customSeriesInput.trim();
    if (!clean) return;
    setSelectedSeries(toCanonicalSeriesDisplay(clean));
    setCustomSeriesInput('');
    setShowAddSeries(false);
  };

  const handleAddComponent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditMatrix || !isEditing) return;
    const cleanComp = newComponent.trim();
    if (!cleanComp) return;

    const cleanArea = newArea.trim() || 'Formação Geral Básica';
    const inferredBlock = inferCurriculumPedagogicalBlock(cleanArea);
    const seriesKey = normalizeGradeSeriesMatchKey(activeSeriesLabel);
    const compNorm = normalizeText(cleanComp);
    const lessons = Math.max(0, Math.min(20, Math.round(Number(newWeeklyLessons) || 0)));

    setDraftCurriculum(prev => {
      const existingIdx = prev.findIndex(
        entry =>
          normalizeGradeSeriesMatchKey(entry.gradeSeries) === seriesKey &&
          normalizeText(getEntryComponentName(entry)) === compNorm
      );
      if (existingIdx >= 0) {
        return prev.map((entry, idx) =>
          idx === existingIdx
            ? {
                ...entry,
                schoolId,
                areaConhecimento: cleanArea,
                componenteCurricular: cleanComp,
                discipline: cleanComp,
                aulasSemanais: lessons,
                weeklyLessons: lessons,
                blocoPedagogico: inferredBlock,
                anoLetivo: selectedMatrixYear,
              }
            : entry
        );
      }
      return [
        ...prev,
        {
          id: `gc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          schoolId,
          gradeSeries: activeSeriesLabel,
          areaConhecimento: cleanArea,
          componenteCurricular: cleanComp,
          discipline: cleanComp,
          aulasSemanais: lessons,
          weeklyLessons: lessons,
          blocoPedagogico: inferredBlock,
          anoLetivo: selectedMatrixYear,
        },
      ];
    });

    setNewComponent('');
    setIsDirty(true);
  };

  const handleUpdateLessons = (entryId: string, rawLessons: number) => {
    if (!canEditMatrix || !isEditing) return;
    const safeLessons = Math.max(0, Math.min(20, Math.round(Number.isFinite(rawLessons) ? rawLessons : 0)));
    setDraftCurriculum(prev =>
      prev.map(e =>
        e.id === entryId ? { ...e, aulasSemanais: safeLessons, weeklyLessons: safeLessons } : e
      )
    );
    setIsDirty(true);
  };

  const handleRemoveEntry = (entry: GradeCurriculumEntry) => {
    if (!canEditMatrix || !isEditing) return;
    setDraftCurriculum(prev => prev.filter(e => e.id !== entry.id));
    setIsDirty(true);
  };

  const handleCopyFromSeries = () => {
    if (!canEditMatrix || !isEditing || !copySourceSeries) return;
    const srcKey = normalizeGradeSeriesMatchKey(copySourceSeries);
    const dstKey = normalizeGradeSeriesMatchKey(activeSeriesLabel);
    if (srcKey === dstKey) return;

    const sourceItems = draftCurriculum.filter(
      e => normalizeGradeSeriesMatchKey(e.gradeSeries) === srcKey
    );
    if (sourceItems.length === 0) return;

    const existingComps = new Set(
      draftCurriculum
        .filter(e => normalizeGradeSeriesMatchKey(e.gradeSeries) === dstKey)
        .map(e => normalizeText(getEntryComponentName(e)))
    );

    const cloned = sourceItems
      .filter(item => !existingComps.has(normalizeText(getEntryComponentName(item))))
      .map((item, idx) => {
        const comp = getEntryComponentName(item);
        const aulas = getEntryWeeklyLessons(item);
        return {
          id: `gc-copy-${Date.now()}-${idx}`,
          schoolId,
          gradeSeries: activeSeriesLabel,
          areaConhecimento: item.areaConhecimento,
          componenteCurricular: comp,
          discipline: comp,
          aulasSemanais: aulas,
          weeklyLessons: aulas,
          blocoPedagogico: item.blocoPedagogico,
          anoLetivo: selectedMatrixYear,
        };
      });

    if (cloned.length === 0) return;
    setDraftCurriculum(prev => [...prev, ...cloned]);
    setCopySourceSeries('');
    setIsDirty(true);
  };

  const otherSeriesWithEntries = useMemo(() => {
    const activeKey = normalizeGradeSeriesMatchKey(activeSeriesLabel);
    const counts = new Map<string, { label: string; count: number }>();
    for (const e of gradeCurriculum) {
      const k = normalizeGradeSeriesMatchKey(e.gradeSeries);
      if (!k || k === activeKey) continue;
      const prev = counts.get(k);
      if (prev) prev.count += 1;
      else counts.set(k, { label: toCanonicalSeriesDisplay(e.gradeSeries), count: 1 });
    }
    return Array.from(counts.values()).sort((a, b) => {
      const orderDiff = getSeriesSortOrder(a.label) - getSeriesSortOrder(b.label);
      if (orderDiff !== 0) return orderDiff;
      return a.label.localeCompare(b.label, 'pt-BR', { numeric: true });
    });
  }, [gradeCurriculum, activeSeriesLabel]);

  // Séries já cadastradas no selectedMatrixYear que serão preservadas na mesclagem
  const preservedSeriesOnPreview = useMemo(() => {
    if (!importPreview) return [];
    const importedKeys = new Set(
      importPreview.importedSeries.map(s => normalizeGradeSeriesMatchKey(s))
    );
    const existingSet = new Set<string>();
    for (const e of savedGradeCurriculum) {
      if (!importedKeys.has(normalizeGradeSeriesMatchKey(e.gradeSeries))) {
        existingSet.add(toCanonicalSeriesDisplay(e.gradeSeries));
      }
    }
    return Array.from(existingSet).sort((a, b) => {
      const orderDiff = getSeriesSortOrder(a) - getSeriesSortOrder(b);
      if (orderDiff !== 0) return orderDiff;
      return a.localeCompare(b, 'pt-BR', { numeric: true });
    });
  }, [importPreview, savedGradeCurriculum]);

  const previewVisibleRows = useMemo(() => {
    if (!importPreview) return [];
    if (previewSheetFilter === '__ALL__') return importPreview.rows;
    return importPreview.rows.filter(r => r.sheetName === previewSheetFilter);
  }, [importPreview, previewSheetFilter]);

  const previewVisibleSeriesColumns = useMemo(() => {
    if (!importPreview) return [];
    if (previewSheetFilter === '__ALL__') return importPreview.importedSeries;
    return (
      importPreview.detectedSheets.find(s => s.sheetName === previewSheetFilter)?.seriesColumns ||
      importPreview.importedSeries
    );
  }, [importPreview, previewSheetFilter]);

  return (
    <div className="space-y-5">
      {/* Input oculto para upload exclusivo do modelo tabular da Matriz Curricular (Diretor/Admin) */}
      {canEditMatrix && (
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv,.pdf"
          onChange={handleFileChange}
          className="hidden"
        />
      )}

      {/* Feedback local (para anos futuros isolados) */}
      {localFeedback && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            localFeedback.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{localFeedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setLocalFeedback(null)}
            className="p-1 rounded hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Cabeçalho + Seletor Explícito de Ano Letivo + Ações Diretor/Admin */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-wrap">
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-indigo-600" />
              <span>Matriz Curricular ({selectedMatrixYear})</span>
            </h3>

            <InfoTooltip
              title="Matriz Curricular por Ano / Série"
              content="Armazena exclusivamente Área de Conhecimento, Componente Curricular e Aulas Semanais por Ano/Série e Ano Letivo (sem vínculos de professores ou horários). Aceita planilhas .xlsx, .csv e .pdf no layout padrão."
            />

            {isLoadingYear && (
              <Loader2 className="w-4 h-4 text-slate-400 animate-spin" />
            )}

            {!canEditMatrix && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px] font-semibold">
                <Lock className="w-3 h-3" />
                <span>Somente leitura</span>
              </span>
            )}

            {isEditing && (
              <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[10px] font-bold uppercase">
                Em Edição{isDirty ? ' · Não salvo' : ''}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600 tabular-nums mr-1">
              <span>
                <strong className="text-slate-900">{configuredSeriesCount}</strong> série(s)
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span>
                <strong className="text-teal-700">{gradeCurriculum.length}</strong> comp.
              </span>
            </div>

            {canEditMatrix && (
              <>
                <button
                  type="button"
                  disabled={isParsingFile}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-2xs"
                >
                  {isParsingFile ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>Importar (.xlsx / .csv / .pdf)</span>
                </button>

                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  title="Baixar planilha Excel modelo PEI 9h (Ensino Fundamental + Ensino Médio)"
                >
                  <Download className="w-3.5 h-3.5 text-teal-700" />
                  <span>Baixar Modelo (.xlsx)</span>
                </button>

                {!isEditing ? (
                  <button
                    type="button"
                    onClick={handleStartEdit}
                    className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-2xs"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Editar</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleCancelEdit}
                      className="px-3 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Cancelar</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveMatrix}
                      className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-2xs"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Salvar {selectedMatrixYear}</span>
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {importError && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{importError}</span>
            </div>
            <button
              type="button"
              onClick={() => setImportError(null)}
              className="p-1 rounded-md hover:bg-rose-100 text-rose-600 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Seletor de Ano/Série (6º..9º Ano + 1ª..3ª Série) */}
        <div className="pt-3 border-t border-slate-100 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold text-slate-700">
              Ano / Série
            </span>
            {canEditMatrix && isEditing && (
              <button
                type="button"
                onClick={() => setShowAddSeries(prev => !prev)}
                className="text-xs font-bold text-teal-700 hover:text-teal-800 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar Ano/Série</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {allGradeSeries.map(series => {
              const sKey = normalizeGradeSeriesMatchKey(series);
              const isSelected = sKey === normalizeGradeSeriesMatchKey(activeSeriesLabel);
              const seriesEntries = gradeCurriculum.filter(
                e => normalizeGradeSeriesMatchKey(e.gradeSeries) === sKey
              );
              const seriesSum = seriesEntries.reduce((s, e) => s + getEntryWeeklyLessons(e), 0);
              return (
                <button
                  key={series}
                  type="button"
                  onClick={() => setSelectedSeries(series)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap shrink-0 border ${
                    isSelected
                      ? 'bg-teal-600 text-white border-teal-700'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <span>{series}</span>
                  <span
                    className={`text-[11px] font-semibold tabular-nums ${
                      isSelected
                        ? 'text-teal-100'
                        : seriesSum === 40
                        ? 'text-emerald-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {seriesSum > 0 ? `${seriesSum}/40` : '—'}
                  </span>
                </button>
              );
            })}
          </div>

          {showAddSeries && canEditMatrix && isEditing && (
            <form
              onSubmit={handleAddSeries}
              className="flex flex-wrap items-center gap-2 pt-2"
            >
              <input
                type="text"
                list="grade-series-suggestions"
                value={customSeriesInput}
                onChange={e => setCustomSeriesInput(e.target.value)}
                placeholder="Ex: 1ª Série, 6º Ano..."
                className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white w-56"
              />
              <datalist id="grade-series-suggestions">
                {COMMON_GRADE_SERIES_SUGGESTIONS.map(s => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              <button
                type="submit"
                className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
              >
                Abrir Série
              </button>
              <button
                type="button"
                onClick={() => setShowAddSeries(false)}
                className="px-3 py-2 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Cancelar
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Área Principal do Ano/Série Selecionado */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Coluna Esquerda: Resumo de Carga PEI 9h + (Diretor/Admin) Cadastro Manual */}
        <div className="lg:col-span-4 space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-600 font-semibold">
                Carga semanal ({activeSeriesLabel})
              </span>
              <span
                className={`px-2 py-0.5 rounded-md font-black tabular-nums ${
                  totalWeeklyLessons === 40
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : totalWeeklyLessons > 0
                    ? 'bg-amber-50 text-amber-800 border border-amber-200'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {totalWeeklyLessons}/40 aulas{totalWeeklyLessons === 40 ? ' · PEI 9h' : ''}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>BNCC / FGB</span>
              <strong className="text-slate-900 tabular-nums">{bnccWeeklyLessons} aulas</strong>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>Parte Diversificada / Itinerário</span>
              <strong className="text-slate-900 tabular-nums">{pdWeeklyLessons} aulas</strong>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-slate-600">
              <span>Componentes cadastrados</span>
              <strong className="text-teal-700 font-black tabular-nums">
                {activeEntries.length}
              </strong>
            </div>
          </div>

          {canEditMatrix && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <h4 className="text-sm font-black text-slate-900">
                  Componente — {activeSeriesLabel} ({selectedMatrixYear})
                </h4>
              </div>

              {!isEditing ? (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-center space-y-2.5">
                  <p className="text-xs text-slate-600">
                    Use <strong>Importar</strong> ou clique em{' '}
                    <strong>Editar</strong> para ajustes manuais.
                  </p>
                  <button
                    type="button"
                    onClick={handleStartEdit}
                    className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Editar Matriz</span>
                  </button>
                </div>
              ) : (
                <form onSubmit={handleAddComponent} className="space-y-3">
                  <div>
                    <label className="text-xs font-bold text-slate-700 block mb-1">
                      Área de Conhecimento
                    </label>
                    <input
                      type="text"
                      required
                      list="common-areas-list"
                      value={newArea}
                      onChange={e => setNewArea(e.target.value)}
                      placeholder="Ex: Linguagens, Parte Diversificada..."
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                    <datalist id="common-areas-list">
                      {COMMON_AREA_SUGGESTIONS.map(a => (
                        <option key={a} value={a} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-700 block mb-1">
                      Componente Curricular
                    </label>
                    <input
                      type="text"
                      required
                      list="common-disciplines-list"
                      value={newComponent}
                      onChange={e => setNewComponent(e.target.value)}
                      placeholder="Ex: Língua Portuguesa, Inglês (Itinerário)..."
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                    <datalist id="common-disciplines-list">
                      {COMMON_DISCIPLINE_SUGGESTIONS.map(d => (
                        <option key={d} value={d} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label className="text-xs font-bold text-slate-700 block mb-1">
                      Aulas semanais
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={20}
                      required
                      value={newWeeklyLessons}
                      onChange={e =>
                        setNewWeeklyLessons(
                          Math.max(0, Math.min(20, Math.round(Number(e.target.value) || 0)))
                        )
                      }
                      className="w-full px-3 py-2 text-sm font-bold tabular-nums border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>

                  <button
                    type="submit"
                    className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Adicionar em {activeSeriesLabel}</span>
                  </button>
                </form>
              )}

              {/* Copiar de outro Ano/Série do mesmo Ano Letivo */}
              {isEditing && otherSeriesWithEntries.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <label className="text-[11px] font-bold text-slate-600 flex items-center gap-1.5">
                    <Copy className="w-3.5 h-3.5 text-slate-500" />
                    <span>Copiar de outro Ano/Série</span>
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={copySourceSeries}
                      onChange={e => setCopySourceSeries(e.target.value)}
                      className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-slate-50"
                    >
                      <option value="">Selecionar origem...</option>
                      {otherSeriesWithEntries.map(s => (
                        <option key={s.label} value={s.label}>
                          {s.label} ({s.count} comp.)
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!copySourceSeries}
                      onClick={handleCopyFromSeries}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Copiar
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Coluna Direita: Tabela Limpa (Área de Conhecimento | Componente Curricular | Aulas Semanais) */}
        <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-black text-slate-900">
                {activeSeriesLabel} · Matriz {selectedMatrixYear}
              </h4>
              <p className="text-xs text-slate-500 tabular-nums">
                {activeEntries.length} componente(s) · {totalWeeklyLessons} aulas semanais
              </p>
            </div>

            {canEditMatrix && isEditing && (
              <button
                type="button"
                onClick={handleSaveMatrix}
                className="px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-2xs"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Salvar Matriz {selectedMatrixYear}</span>
              </button>
            )}
          </div>

          {activeEntries.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <p className="text-sm font-bold text-slate-700">
                Nenhum componente cadastrado para {activeSeriesLabel} em {selectedMatrixYear}
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {canEditMatrix
                  ? 'Importe uma planilha (.xlsx, .csv ou .pdf), aplique um modelo rápido PEI 9h ou clique em Editar.'
                  : `A matriz curricular de ${selectedMatrixYear} ainda não foi configurada pela Direção.`}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50/70 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-5 py-2.5 font-bold">Área de Conhecimento</th>
                    <th className="px-4 py-2.5 font-bold">Componente Curricular</th>
                    <th className="px-4 py-2.5 font-bold text-right whitespace-nowrap">
                      Aulas / Sem
                    </th>
                    {canEditMatrix && isEditing && <th className="px-3 py-2.5 w-10" />}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeEntries.map(entry => {
                    const compName = getEntryComponentName(entry);
                    const aulas = getEntryWeeklyLessons(entry);
                    const block =
                      entry.blocoPedagogico ||
                      (entry.areaConhecimento
                        ? inferCurriculumPedagogicalBlock(entry.areaConhecimento)
                        : undefined);

                    return (
                      <tr
                        key={entry.id}
                        className="hover:bg-slate-50/50 transition-colors"
                      >
                        <td className="px-5 py-3 text-slate-600 align-middle">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span>{entry.areaConhecimento || 'Formação Geral Básica'}</span>
                            {block && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                  block === 'parte_diversificada_itinerario'
                                    ? 'bg-violet-50 border-violet-200 text-violet-800'
                                    : 'bg-teal-50 border-teal-200 text-teal-800'
                                }`}
                              >
                                {formatBlockLabel(block)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-bold text-slate-900 text-sm align-middle">
                          {compName}
                        </td>
                        <td className="px-4 py-3 text-right align-middle">
                          {isEditing && canEditMatrix ? (
                            <input
                              type="number"
                              min={0}
                              max={20}
                              value={aulas}
                              onChange={e =>
                                handleUpdateLessons(entry.id, Number(e.target.value))
                              }
                              className="w-16 px-2 py-1 text-xs font-bold tabular-nums text-center border border-slate-300 rounded-lg bg-white"
                            />
                          ) : (
                            <span
                              className={`inline-block min-w-[2.25rem] text-center px-2.5 py-1 text-xs font-black tabular-nums rounded-lg ${
                                aulas > 0
                                  ? 'bg-slate-100 text-slate-800'
                                  : 'bg-slate-50 text-slate-400 border border-slate-200'
                              }`}
                            >
                              {aulas}
                            </span>
                          )}
                        </td>
                        {canEditMatrix && isEditing && (
                          <td className="px-3 py-3 text-right align-middle">
                            <button
                              type="button"
                              onClick={() => handleRemoveEntry(entry)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                              title={`Remover ${compName} de ${activeSeriesLabel}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Modal de Pré-Visualização da Importação (Diretor/Admin) */}
      {canEditMatrix && importPreview && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
            {/* Cabeçalho do Modal com Ano Letivo de Destino em destaque */}
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileSpreadsheet className="w-5 h-5 text-indigo-600 shrink-0" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-sm font-black text-slate-900 truncate">
                      Pré-visualização — {importPreview.sourceName}
                    </h4>
                    <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-900 text-[11px] font-black tabular-nums">
                      Destino: {selectedMatrixYear}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {importPreview.importedSeries.length} série(s) detectada(s) ·{' '}
                    {importPreview.rows.length} componente(s) lido(s)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportPreview(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo rolável */}
            <div className="p-5 overflow-y-auto space-y-4">
              {/* Abas detectadas & ignoradas */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {importPreview.detectedSheets.map(sheet => (
                  <span
                    key={sheet.sheetName}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{sheet.sheetName}</span>
                    <span className="text-emerald-600 font-semibold">
                      ({sheet.rowCount} comp.)
                    </span>
                  </span>
                ))}
                {importPreview.ignoredSheets.map(ig => (
                  <span
                    key={ig.sheetName}
                    title={ig.reason}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-600 font-semibold"
                  >
                    <span>Ignorada: {ig.sheetName}</span>
                  </span>
                ))}
              </div>

              {/* Validação 40 aulas semanais PEI 9h por série */}
              {importPreview.seriesTotals.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                  {importPreview.seriesTotals.map(st => (
                    <div
                      key={st.gradeSeries}
                      className={`p-3 rounded-xl border text-xs ${
                        st.isPei9hComplete
                          ? 'bg-emerald-50/70 border-emerald-200'
                          : 'bg-amber-50/80 border-amber-200'
                      }`}
                    >
                      <div className="font-bold text-slate-900">{st.gradeSeries}</div>
                      <div className="flex items-center justify-between mt-1 tabular-nums">
                        <span className="text-[11px] text-slate-600">
                          {st.componentCount} comp.
                        </span>
                        <span
                          className={`font-black text-[11px] ${
                            st.isPei9hComplete ? 'text-emerald-700' : 'text-amber-800'
                          }`}
                        >
                          {st.totalAulas}/40 · {st.isPei9hComplete ? 'PEI 9h' : 'Verificar'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Avisos */}
              {importPreview.warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                  {importPreview.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Mesclagem segura (EF + EM) */}
              {preservedSeriesOnPreview.length > 0 && (
                <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-900 flex items-center gap-2">
                  <Layers className="w-4 h-4 text-sky-600 shrink-0" />
                  <span>
                    <strong>Mesclagem segura ({selectedMatrixYear}):</strong> serão preservadas as
                    séries já salvas ({preservedSeriesOnPreview.join(', ')}).
                  </span>
                </div>
              )}

              {/* Filtro por aba */}
              {importPreview.detectedSheets.length > 1 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setPreviewSheetFilter('__ALL__')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer border ${
                      previewSheetFilter === '__ALL__'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    Todas ({importPreview.rows.length})
                  </button>
                  {importPreview.detectedSheets.map(s => (
                    <button
                      key={s.sheetName}
                      type="button"
                      onClick={() => setPreviewSheetFilter(s.sheetName)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer border ${
                        previewSheetFilter === s.sheetName
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {s.sheetName} ({s.rowCount})
                    </button>
                  ))}
                </div>
              )}

              {/* Tabela de componentes lidos */}
              {previewVisibleRows.length > 0 && (
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-3 py-2 font-bold">Área de Conhecimento</th>
                        <th className="px-3 py-2 font-bold">Bloco</th>
                        <th className="px-3 py-2 font-bold">Componente Curricular</th>
                        {previewVisibleSeriesColumns.map(col => (
                          <th
                            key={col}
                            className="px-2.5 py-2 font-bold text-center whitespace-nowrap"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {previewVisibleRows.map((row, idx) => (
                        <tr key={`${row.sheetName}-${row.componenteCurricular}-${idx}`}>
                          <td className="px-3 py-2 text-slate-600">{row.areaConhecimento}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                row.blocoPedagogico === 'parte_diversificada_itinerario'
                                  ? 'bg-violet-50 text-violet-800'
                                  : 'bg-teal-50 text-teal-800'
                              }`}
                            >
                              {formatBlockLabel(row.blocoPedagogico)}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-semibold text-slate-900">
                            {row.componenteCurricular}
                          </td>
                          {previewVisibleSeriesColumns.map(col => {
                            const val = row.aulasPorSerie[col] || 0;
                            return (
                              <td
                                key={col}
                                className={`px-2.5 py-2 text-center tabular-nums ${
                                  val > 0 ? 'font-bold text-slate-900' : 'text-slate-300'
                                }`}
                              >
                                {val > 0 ? val : '0'}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Rodapé do Modal */}
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
              <span className="text-[11px] text-slate-600">
                Será gravado exclusivamente em <strong>{selectedMatrixYear}</strong>.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportPreview(null)}
                  className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={importPreview.entries.length === 0}
                  onClick={handleConfirmImport}
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-2xs"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Confirmar em {selectedMatrixYear}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
