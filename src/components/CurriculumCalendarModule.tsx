import React, { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import {
  CalendarDays,
  Grid3X3,
  Sliders,
  Sparkles,
  Users,
  Laptop,
  Layers,
  Trash2,
  Eye,
  ArrowLeftRight,
  Lock,
  Save,
  CheckCircle2,
  AlertTriangle,
  X,
  ShieldAlert,
  Play,
  FileSpreadsheet,
  Upload,
  Undo2,
  Redo2,
  UserCheck,
  Clock,
  Building2,
  ClipboardCheck,
  Bell,
  ClipboardList
} from 'lucide-react';
import {
  AnnualTimetableCriteria,
  School,
  SchoolClass,
  TimetableGridCell,
  TimetablePeriodDef,
  TimetableWorkspace,
  UserSession
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';
import {
  getActiveAcademicYear,
  isAcademicYearArchived,
  matchesAcademicYear,
  normalizeAcademicYear,
} from '../lib/academicYearState';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import {
  ActiveNotebookInventorySummary,
  getActiveNotebookInventorySync,
  summarizeNotebookInventory,
} from '../utils/equipmentInventoryUtils';
import { carregarTabletsSeguro } from '../lib/sheetsSyncService';
import { AcademicYearSelector } from './AcademicYearSelector';
import {
  WEEKDAYS,
  applyConflictResolutionSuggestion,
  applyIntelligenceManeuver,
  auditMatrixProgress,
  auditTeacherConflicts,
  buildTeacherBlocksMap,
  buildTeacherTimetableView,
  clearAttributableGrid,
  clearDisciplineFromGrid,
  ConflictResolutionSuggestion,
  consolidateOfficialTimetable,
  createDefaultAnnualCriteria,
  distributeMatrixEma,
  distributeMatrixNote,
  distributeMatrixRest,
  formatPeriodDurationMinutes,
  getActiveCriteria,
  getAllCatalogDisciplines,
  getCellColorHex,
  getCellKey,
  getEffectiveSchoolPeriods,
  getInstitutionalFixedSlotAt,
  getInstitutionalFixedSlotDisplayLabel,
  getNotebookLessonsLimitForItem,
  hasInvertedTeacherDiscipline,
  hasPlatformKeyword,
  IntelligenceSuggestion,
  isExclusiveGroupDiscipline,
  isNoteDiscipline,
  normalizeAndEnrichTimetableCells,
  normalizeDisciplineKey,
  normalizeTeacherKey,
  normalizeText,
  PendingDistributionDetail,
  runIntegratedAutoDistribution,
  swapTeacherAndDisciplineInWorkspace,
  syncGradeCurriculumToMatrix
} from '../utils/timetableEngine';
import { registrarAuditoria } from '../lib/auditService';
import { ModuleHeaderShell, ModuleSubTabs, ModuleTabItem } from './ModuleLayout';
import { InfoTooltip } from './InfoTooltip';
import { modulePrefetch } from '../utils/modulePrefetch';
import { getSubstitutionsForSubstitute } from '../utils/substitutionNotifications';
import { getLocalTodayStr } from '../utils/reportCalculator';
import { resolveEffectiveWeekdayForDate } from '../utils/calendarUtils';

const TimetableCriteriaTab = lazy(() => import('./TimetableCriteriaTab').then(m => ({ default: m.TimetableCriteriaTab })));
const TimetableAuditAndPanels = lazy(() => import('./TimetableAuditAndPanels').then(m => ({ default: m.TimetableAuditAndPanels })));
const TimetableImportModal = lazy(() => import('./TimetableImportModal').then(m => ({ default: m.TimetableImportModal })));
const TimetableSubstitutionsTab = lazy(() => import('./TimetableSubstitutionsTab').then(m => ({ default: m.TimetableSubstitutionsTab })));
const TimetableByTeacherTab = lazy(() => import('./TimetableByTeacherTab').then(m => ({ default: m.TimetableByTeacherTab })));
const TimetableByClassTab = lazy(() => import('./TimetableByClassTab').then(m => ({ default: m.TimetableByClassTab })));
const TimetableCurriculumMatrixTab = lazy(() => import('./TimetableCurriculumMatrixTab').then(m => ({ default: m.TimetableCurriculumMatrixTab })));
const TimetableTeamTab = lazy(() => import('./TimetableTeamTab').then(m => ({ default: m.TimetableTeamTab })));
const ProfessorMultiplicaModal = lazy(() => import('./ProfessorMultiplicaModal').then(m => ({ default: m.ProfessorMultiplicaModal })));
const SubstitutionNotificationModal = lazy(() => import('./SubstitutionNotificationModal').then(m => ({ default: m.SubstitutionNotificationModal })));

const TimetableTabFallback: React.FC = () => (
  <div className="flex items-center justify-center py-14 gap-2.5 text-slate-500">
    <div className="w-5 h-5 rounded-full border-2 border-indigo-200 border-t-indigo-600 animate-spin" />
    <span className="text-xs font-semibold">Carregando seção...</span>
  </div>
);

function normalizeWorkspaceOnLoad(ws: TimetableWorkspace): { workspace: TimetableWorkspace; changed: boolean } {
  let current = ws;
  let changed = false;
  if (hasInvertedTeacherDiscipline(current)) {
    current = swapTeacherAndDisciplineInWorkspace(current);
    changed = true;
  }
  const enriched = normalizeAndEnrichTimetableCells(current);
  if (enriched.fixedCount > 0) {
    current = enriched.workspace;
    changed = true;
  }
  return { workspace: current, changed };
}

export type ActiveTimetableTab =
  | 'hub'
  | 'matriz'
  | 'equipe'
  | 'atribuicao'
  | 'criterios'
  | 'distribuicao'
  | 'auditoria'
  | 'horarios_aoe'
  | 'grade'
  | 'por_turma'
  | 'por_professor'
  | 'paineis'
  | 'substituicoes'
  | 'horario_multiplica'
  | 'minhas_substituicoes'
  | 'roteiro_substituicoes';

type HorariosSubView = 'grade' | 'por_turma' | 'por_professor' | 'paineis';

const HORARIOS_SUBVIEWS: ReadonlySet<string> = new Set([
  'grade',
  'por_turma',
  'por_professor',
  'paineis',
]);

interface CurriculumCalendarModuleProps {
  currentUser: UserSession;
  classes: SchoolClass[];
  school?: School | null;
  activeAcademicYear?: number;
  onChangeAcademicYear?: (year: number) => void;
  onRefresh?: () => void;
  initialTab?: ActiveTimetableTab | 'matrizes';
  resetToHubKey?: number;
}

const PROFESSOR_ALLOWED_TABS: ReadonlySet<ActiveTimetableTab> = new Set([
  'por_professor',
  'horario_multiplica',
  'minhas_substituicoes',
]);

export const CurriculumCalendarModule: React.FC<CurriculumCalendarModuleProps> = ({
  currentUser,
  classes,
  school,
  activeAcademicYear,
  onChangeAcademicYear,
  onRefresh,
  initialTab,
  resetToHubKey,
}) => {
  const effectiveSchool = school || storageService.getActiveSchool(currentUser.schoolId);
  const schoolId = effectiveSchool?.id || currentUser.schoolId || storageService.getActiveSchoolId();
  const [localYearFallback, setLocalYearFallback] = useState<number>(() =>
    normalizeAcademicYear(activeAcademicYear ?? getActiveAcademicYear())
  );
  const effectiveYear = normalizeAcademicYear(activeAcademicYear ?? localYearFallback);
  const isYearArchived = isAcademicYearArchived(effectiveSchool, effectiveYear);

  // Turmas estritamente filtradas pelo ano letivo ativo e unidade escolar (Turmas & Estudantes)
  const activeYearClasses = useMemo<SchoolClass[]>(() => {
    const map = new Map<string, SchoolClass>();
    for (const c of classes || []) {
      if (!c?.id || !c?.name) continue;
      if (c.schoolId && c.schoolId !== schoolId) continue;
      if (!matchesAcademicYear(c.anoLetivo, effectiveYear)) continue;
      if (!map.has(c.id)) map.set(c.id, c);
    }
    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'pt-BR', { numeric: true })
    );
  }, [classes, schoolId, effectiveYear]);

  // Inventário real de Notebooks / Chromebooks (status "Em uso") do Gerenciador Central → Equipamentos
  const [notebookInventory, setNotebookInventory] = useState<ActiveNotebookInventorySummary>(() =>
    getActiveNotebookInventorySync(schoolId, effectiveYear)
  );

  useEffect(() => {
    let cancelled = false;
    const syncLocal = () => {
      const summary = getActiveNotebookInventorySync(schoolId, effectiveYear);
      if (!cancelled) setNotebookInventory(summary);
    };
    syncLocal();

    carregarTabletsSeguro(activeYearClasses, false, effectiveYear)
      .then(res => {
        if (cancelled) return;
        setNotebookInventory(summarizeNotebookInventory(res?.data?.equipamentos || []));
      })
      .catch(() => {});

    const onSyncEvent = () => syncLocal();
    window.addEventListener('sigaescola-data-synced', onSyncEvent);
    return () => {
      cancelled = true;
      window.removeEventListener('sigaescola-data-synced', onSyncEvent);
    };
  }, [schoolId, effectiveYear, activeYearClasses]);

  const effectiveActiveNotebookStock =
    notebookInventory.totalRegistered > 0 ? notebookInventory.totalActive : undefined;

  const isAdmin =
    currentUser.role === 'admin' ||
    currentUser.role === 'admin_escola' ||
    currentUser.role === 'super_admin';
  const isGestao = currentUser.role === 'gestao_paac';
  const isProfessor = currentUser.role === 'professor';
  const canManageTimetable = isAdmin || isGestao;
  const canEdit = canManageTimetable && !isYearArchived;
  const canEditMatrix = isAdmin && !isYearArchived;
  const canSelfEditMultiplica = isProfessor || isGestao;

  const handleSelectAcademicYear = (nextYear: number) => {
    const normalized = normalizeAcademicYear(nextYear);
    if (normalized === effectiveYear) return;
    setLocalYearFallback(normalized);
    if (onChangeAcademicYear) {
      onChangeAcademicYear(normalized);
    } else {
      storageService.setActiveAcademicYear(normalized);
      window.dispatchEvent(
        new CustomEvent('sigaescola-data-synced', {
          detail: { scope: 'timetable', anoLetivo: normalized },
        })
      );
    }
  };

  const renderYearSelector = (label?: string) => (
    <AcademicYearSelector
      activeYear={effectiveYear}
      onChangeYear={handleSelectAcademicYear}
      school={effectiveSchool}
      currentUser={currentUser}
      theme="light"
      compact
      label={label}
    />
  );

  const sanitizeTabForRole = (tab: ActiveTimetableTab): ActiveTimetableTab => {
    if (isProfessor) {
      if (tab === 'substituicoes') return 'minhas_substituicoes';
      if (!PROFESSOR_ALLOWED_TABS.has(tab)) return 'por_professor';
      return tab;
    }
    if (tab === 'atribuicao') return canManageTimetable ? 'equipe' : 'hub';
    if (tab === 'equipe' && !canManageTimetable) return 'hub';
    if (tab === 'distribuicao' && !canManageTimetable) return 'hub';
    if (HORARIOS_SUBVIEWS.has(tab)) return 'horarios_aoe';
    if (tab === 'minhas_substituicoes') return 'substituicoes';
    if (tab === 'horario_multiplica' && !canSelfEditMultiplica) return 'hub';
    if (tab === 'roteiro_substituicoes' && !canManageTimetable) return 'hub';
    return tab;
  };

  const resolvedInitialTab: ActiveTimetableTab = sanitizeTabForRole(
    initialTab === 'matrizes'
      ? 'matriz'
      : initialTab || (isProfessor ? 'por_professor' : 'hub')
  );

  const [activeTab, setActiveTab] = useState<ActiveTimetableTab>(resolvedInitialTab);
  const [horariosSubView, setHorariosSubView] = useState<HorariosSubView>(() =>
    initialTab && HORARIOS_SUBVIEWS.has(initialTab)
      ? (initialTab as HorariosSubView)
      : 'grade'
  );
  const [substitutionsInitialSubView, setSubstitutionsInitialSubView] = useState<
    'escalar' | 'areas' | undefined
  >(undefined);

  useEffect(() => {
    if (!initialTab) return;
    const mapped: ActiveTimetableTab = initialTab === 'matrizes' ? 'matriz' : initialTab;
    if (!isProfessor && HORARIOS_SUBVIEWS.has(mapped)) {
      setHorariosSubView(mapped as HorariosSubView);
    }
    setActiveTab(sanitizeTabForRole(mapped));
  }, [initialTab, isProfessor, canEdit, canSelfEditMultiplica]);

  useEffect(() => {
    if (isProfessor && !PROFESSOR_ALLOWED_TABS.has(activeTab)) {
      setActiveTab('por_professor');
      return;
    }
    const safeTab = sanitizeTabForRole(activeTab);
    if (safeTab !== activeTab) {
      setActiveTab(safeTab);
    }
  }, [activeTab, isProfessor, canEdit, canSelfEditMultiplica]);

  const prevResetKeyRef = useRef(resetToHubKey);
  useEffect(() => {
    if (resetToHubKey !== prevResetKeyRef.current) {
      prevResetKeyRef.current = resetToHubKey;
      setActiveTab(isProfessor ? 'por_professor' : 'hub');
    }
  }, [resetToHubKey, isProfessor]);

  const [workspace, setWorkspace] = useState<TimetableWorkspace>(() => {
    const initial = storageService.getTimetableWorkspace(schoolId, effectiveYear);
    return {
      ...normalizeWorkspaceOnLoad(initial).workspace,
      activeYear: effectiveYear,
    };
  });
  const [undoStack, setUndoStack] = useState<Array<{ workspace: TimetableWorkspace; label: string }>>([]);
  const [redoStack, setRedoStack] = useState<Array<{ workspace: TimetableWorkspace; label: string }>>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [toast, setToast] = useState<{
    text: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);

  // Controles interativos da Grade Completa
  const [selectedDayFilter, setSelectedDayFilter] = useState<number | 'todos'>('todos');
  const [highlightEmpty, setHighlightEmpty] = useState<boolean>(false);
  const [swapMode, setSwapMode] = useState<boolean>(false);
  const [swapSourceCell, setSwapSourceCell] = useState<{
    dayOfWeek: number;
    period: TimetablePeriodDef;
    cls: SchoolClass;
  } | null>(null);
  const [selectedNoteDiscipline, setSelectedNoteDiscipline] = useState<string>('__TODAS__');
  const [selectedEmaDiscipline, setSelectedEmaDiscipline] = useState<string>('__TODAS__');
  const [selectedRestClassId, setSelectedRestClassId] = useState<string>('__TODAS__');
  const [lastDistReport, setLastDistReport] = useState<{
    message: string;
    pendingDetails: PendingDistributionDetail[];
  } | null>(null);
  const [disciplineToClear, setDisciplineToClear] = useState<string>('');
  const [confirmClearModal, setConfirmClearModal] = useState<boolean>(false);
  const [confirmPublishModal, setConfirmPublishModal] = useState<boolean>(false);
  const [showImportModal, setShowImportModal] = useState<boolean>(false);

  // Modal de Edição Manual de Célula
  const [editingSlot, setEditingSlot] = useState<{
    dayOfWeek: number;
    period: TimetablePeriodDef;
    cls: SchoolClass;
    mode: 'aula' | 'fixa';
    teacherName: string;
    discipline: string;
    category: 'note' | 'ema' | 'rest' | 'manual';
    fixedLabel: string;
    locked: boolean;
    hasPlatform: boolean;
    platformName: string;
  } | null>(null);

  const showToast = (text: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 5000);
  };

  // Sincroniza workspace do ano selecionado (local + Firestore) e limpa histórico/seleções ao trocar o ano letivo
  useEffect(() => {
    let cancelled = false;
    const localWs = storageService.getTimetableWorkspace(schoolId, effectiveYear);
    const normalizedLocal = {
      ...normalizeWorkspaceOnLoad(localWs).workspace,
      activeYear: effectiveYear,
    };

    setWorkspace(normalizedLocal);
    setUndoStack([]);
    setRedoStack([]);
    setLastDistReport(null);
    setSwapSourceCell(null);
    setEditingSlot(null);

    if (!isDemoModeActive()) {
      firestoreService
        .getTimetableWorkspace(schoolId, effectiveYear)
        .then(cloudWs => {
          if (cancelled) return;
          if (cloudWs && cloudWs.criteriaByYear && Array.isArray(cloudWs.periods)) {
            if (cloudWs.updatedAt && localWs.updatedAt && cloudWs.updatedAt === localWs.updatedAt) {
              return;
            }
            const cloudNorm = normalizeWorkspaceOnLoad({ ...cloudWs, activeYear: effectiveYear });
            if (cloudNorm.changed && !isYearArchived) {
              storageService.saveTimetableWorkspace(cloudNorm.workspace, true, schoolId, effectiveYear);
              setWorkspace(cloudNorm.workspace);
            } else {
              storageService.setTimetableWorkspace(cloudNorm.workspace, schoolId, effectiveYear);
              setWorkspace(cloudNorm.workspace);
            }
          }
        })
        .catch(() => {});
    }

    const handleLiveTimetableSync = (ev: Event) => {
      const scope = (ev as CustomEvent)?.detail?.scope;
      if (scope && scope !== 'timetable' && scope !== 'full') return;
      const latest = {
        ...normalizeWorkspaceOnLoad(storageService.getTimetableWorkspace(schoolId, effectiveYear)).workspace,
        activeYear: effectiveYear,
      };
      setWorkspace(prev => {
        if (
          prev.activeYear === latest.activeYear &&
          prev.updatedAt &&
          latest.updatedAt &&
          prev.updatedAt === latest.updatedAt
        ) {
          return prev;
        }
        setUndoStack([]);
        setRedoStack([]);
        return latest;
      });
    };
    window.addEventListener('sigaescola-data-synced', handleLiveTimetableSync);
    return () => {
      cancelled = true;
      window.removeEventListener('sigaescola-data-synced', handleLiveTimetableSync);
    };
  }, [schoolId, effectiveYear, isYearArchived]);

  const todayEffectiveWeekday = useMemo(
    () => resolveEffectiveWeekdayForDate(getLocalTodayStr()),
    [workspace.updatedAt, effectiveYear]
  );

  const criteria = useMemo(
    () => getActiveCriteria({ ...workspace, activeYear: effectiveYear }),
    [workspace, effectiveYear]
  );

  const effectivePeriods = useMemo(
    () => getEffectiveSchoolPeriods(workspace),
    [workspace]
  );

  const catalogDisciplines = useMemo(
    () => getAllCatalogDisciplines(workspace),
    [workspace]
  );

  const isHub = activeTab === 'hub';

  const cellMap = useMemo(() => {
    const map = new Map<string, TimetableGridCell>();
    if (isHub) return map;
    for (const c of workspace.cells || []) {
      map.set(getCellKey(c.dayOfWeek, c.periodId, c.classId), c);
    }
    return map;
  }, [workspace.cells, isHub]);

  const matrixAudit = useMemo(
    () => auditMatrixProgress(workspace, activeYearClasses),
    [workspace, activeYearClasses]
  );

  const conflictAudit = useMemo(
    () => auditTeacherConflicts(workspace, activeYearClasses),
    [workspace, activeYearClasses]
  );

  const teacherBlocks = useMemo(
    () =>
      isHub
        ? new Map()
        : buildTeacherBlocksMap(
            workspace.teachers,
            workspace.atpcaRules,
            effectivePeriods,
            workspace.fixedInstitutionalSlots
          ),
    [workspace.teachers, workspace.atpcaRules, effectivePeriods, workspace.fixedInstitutionalSlots, isHub]
  );

  const teacherTimetableSummary = useMemo(
    () => buildTeacherTimetableView(workspace, activeYearClasses),
    [workspace, activeYearClasses]
  );

  // Conta aulas já alocadas com uso efetivo de Notebook/Chromebook por (classId|discipline)
  const placedNotebookCountByKey = useMemo(() => {
    const counts = new Map<string, number>();
    if (isHub) return counts;
    for (const c of workspace.cells || []) {
      if (c.fixedLabel || !c.discipline?.trim()) continue;
      const consumesNotebook =
        c.hasPlatform === true || (c.hasPlatform !== false && c.category === 'note');
      if (!consumesNotebook) continue;
      const k = `${c.classId}|${normalizeDisciplineKey(c.discipline)}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return counts;
  }, [workspace.cells, isHub]);

  const noteDisciplineOptions = useMemo(() => {
    if (isHub) return [];
    const map = new Map<
      string,
      { discipline: string; remaining: number; planned: number; missingByClass: Array<{ className: string; missing: number }> }
    >();
    for (const r of matrixAudit.note) {
      const label = r.item.discipline.trim();
      if (!label) continue;
      const key = normalizeDisciplineKey(label);
      const noteLimit = getNotebookLessonsLimitForItem(r.item, criteria);
      const placedNote = placedNotebookCountByKey.get(`${r.item.classId}|${key}`) || 0;
      const rem = Math.max(0, Math.min(noteLimit - placedNote, r.planned - r.placed));
      const prev = map.get(key);
      if (prev) {
        prev.remaining += rem;
        prev.planned += noteLimit;
        if (rem > 0) prev.missingByClass.push({ className: r.item.className, missing: rem });
      } else {
        map.set(key, {
          discipline: label,
          remaining: rem,
          planned: noteLimit,
          missingByClass: rem > 0 ? [{ className: r.item.className, missing: rem }] : [],
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.discipline.localeCompare(b.discipline, 'pt-BR'));
  }, [matrixAudit.note, criteria, placedNotebookCountByKey, isHub]);

  const emaDisciplineOptions = useMemo(() => {
    if (isHub) return [];
    const map = new Map<
      string,
      { discipline: string; remaining: number; planned: number; missingByClass: Array<{ className: string; missing: number }> }
    >();
    for (const r of matrixAudit.ema) {
      const label = r.item.discipline.trim();
      if (!label) continue;
      const key = normalizeDisciplineKey(label);
      const rem = Math.max(0, -r.diff);
      const prev = map.get(key);
      if (prev) {
        prev.remaining += rem;
        prev.planned += r.planned;
        if (rem > 0) prev.missingByClass.push({ className: r.item.className, missing: rem });
      } else {
        map.set(key, {
          discipline: label,
          remaining: rem,
          planned: r.planned,
          missingByClass: rem > 0 ? [{ className: r.item.className, missing: rem }] : [],
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.discipline.localeCompare(b.discipline, 'pt-BR'));
  }, [matrixAudit.ema, isHub]);

  const restClassOptions = useMemo(() => {
    if (isHub) return [];
    const map = new Map<
      string,
      {
        classId: string;
        className: string;
        remaining: number;
        planned: number;
        missingByDiscipline: Array<{ discipline: string; missing: number }>;
      }
    >();
    for (const cls of activeYearClasses) {
      map.set(cls.id, {
        classId: cls.id,
        className: cls.name,
        remaining: 0,
        planned: 0,
        missingByDiscipline: [],
      });
    }
    for (const r of matrixAudit.rest) {
      const rem = Math.max(0, -r.diff);
      const prev = map.get(r.item.classId);
      if (prev) {
        prev.remaining += rem;
        prev.planned += r.planned;
        if (rem > 0) {
          prev.missingByDiscipline.push({ discipline: r.item.discipline, missing: rem });
        }
      } else {
        map.set(r.item.classId, {
          classId: r.item.classId,
          className: r.item.className,
          remaining: rem,
          planned: r.planned,
          missingByDiscipline: rem > 0 ? [{ discipline: r.item.discipline, missing: rem }] : [],
        });
      }
    }
    // Inclui também a parcela SEM notebook das disciplinas com uso parcial de notebook
    for (const r of matrixAudit.note) {
      const noteLimit = getNotebookLessonsLimitForItem(r.item, criteria);
      const regularPlanned = Math.max(0, r.planned - noteLimit);
      if (regularPlanned <= 0) continue;
      const key = normalizeDisciplineKey(r.item.discipline);
      const placedNote = placedNotebookCountByKey.get(`${r.item.classId}|${key}`) || 0;
      const placedRegular = Math.max(0, r.placed - placedNote);
      const rem = Math.max(0, Math.min(regularPlanned - placedRegular, r.planned - r.placed));
      const prev = map.get(r.item.classId);
      if (prev) {
        prev.remaining += rem;
        prev.planned += regularPlanned;
        if (rem > 0) {
          prev.missingByDiscipline.push({ discipline: r.item.discipline, missing: rem });
        }
      }
    }
    return Array.from(map.values())
      .filter(c => c.planned > 0)
      .sort((a, b) => a.className.localeCompare(b.className, 'pt-BR', { numeric: true }));
  }, [matrixAudit.rest, matrixAudit.note, activeYearClasses, criteria, placedNotebookCountByKey, isHub]);

  // Resumo agrupado de disciplinas faltantes para a seleção atual de "Demais Disciplinas"
  const selectedRestMissingDisciplines = useMemo(() => {
    const byDisc = new Map<string, { discipline: string; missing: number }>();
    const targetList =
      selectedRestClassId === '__TODAS__'
        ? restClassOptions
        : restClassOptions.filter(c => c.classId === selectedRestClassId);
    for (const cls of targetList) {
      for (const m of cls.missingByDiscipline) {
        const dk = normalizeDisciplineKey(m.discipline);
        const prev = byDisc.get(dk);
        if (prev) {
          prev.missing += m.missing;
        } else {
          byDisc.set(dk, { discipline: m.discipline, missing: m.missing });
        }
      }
    }
    return Array.from(byDisc.values()).sort((a, b) => b.missing - a.missing);
  }, [restClassOptions, selectedRestClassId]);

  const allPlacedDisciplinesList = useMemo(() => {
    const set = new Set<string>();
    for (const c of workspace.cells || []) {
      if (!c.fixedLabel && c.discipline?.trim()) set.add(c.discipline.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [workspace.cells]);

  const persistWorkspace = (
    next: TimetableWorkspace,
    feedbackMsg?: string,
    undoLabel?: string,
    options?: { skipHistory?: boolean }
  ) => {
    if (isYearArchived) {
      showToast(
        `O ano letivo ${effectiveYear} está arquivado (somente consulta). Nenhuma alteração foi salva.`,
        'info'
      );
      return;
    }

    if (!options?.skipHistory && next !== workspace) {
      setUndoStack(prev => [
        ...prev.slice(-24),
        {
          workspace,
          label: undoLabel || feedbackMsg || 'Alteração na grade',
        },
      ]);
      setRedoStack([]);
    }

    setIsSaving(true);
    try {
      const saved = storageService.saveTimetableWorkspace(
        { ...next, schoolId, activeYear: effectiveYear, updatedBy: currentUser.name },
        true,
        schoolId,
        effectiveYear
      );
      setWorkspace(saved);
      if (feedbackMsg) showToast(feedbackMsg, 'success');
      onRefresh?.();
    } catch (err: any) {
      showToast('Erro ao salvar grade: ' + (err?.message || 'Erro'), 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack(prev => prev.slice(0, -1));
    setRedoStack(prev => [
      ...prev.slice(-24),
      { workspace, label: previous.label },
    ]);
    persistWorkspace(
      previous.workspace,
      `Alteração desfeita (${previous.label}).`,
      undefined,
      { skipHistory: true }
    );
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const restored = redoStack[redoStack.length - 1];
    setRedoStack(prev => prev.slice(0, -1));
    setUndoStack(prev => [
      ...prev.slice(-24),
      { workspace, label: restored.label },
    ]);
    persistWorkspace(
      restored.workspace,
      `Alteração refeita (${restored.label}).`,
      undefined,
      { skipHistory: true }
    );
  };

  // Atalhos de teclado Ctrl+Z / Ctrl+Y para voltar ou refazer alterações
  useEffect(() => {
    if (!canEdit) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (undoStack.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        if (redoStack.length > 0) {
          e.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canEdit, undoStack, redoStack, workspace]);

  // =========================================================================
  // AÇÕES DO GERADOR DE HORÁRIOS (ETAPA 4 INTEGRADA + GRANULAR)
  // =========================================================================
  const handleRunIntegratedDistribution = () => {
    const res = runIntegratedAutoDistribution(
      workspace,
      activeYearClasses,
      effectiveActiveNotebookStock
    );
    setLastDistReport({
      message: res.summaryMessage,
      pendingDetails: res.pendingDetails || [],
    });
    if (res.alreadyComplete) {
      showToast(res.summaryMessage, 'info');
      return;
    }
    persistWorkspace(
      res.workspace,
      res.summaryMessage,
      'Distribuição Automática Integrada (Turmas + Horários PEI + Matriz + Atribuição + Critérios)'
    );
  };

  const handleRunNoteDistribution = () => {
    const target = selectedNoteDiscipline === '__TODAS__' ? undefined : selectedNoteDiscipline;
    const res = distributeMatrixNote(
      workspace,
      activeYearClasses,
      target,
      effectiveActiveNotebookStock
    );
    setLastDistReport({
      message: res.summaryMessage,
      pendingDetails: res.pendingDetails || [],
    });
    if (res.alreadyComplete) {
      showToast(res.summaryMessage, 'info');
      return;
    }
    persistWorkspace({ ...workspace, cells: res.cells }, res.summaryMessage);
  };

  const handleRunEmaDistribution = () => {
    const target = selectedEmaDiscipline === '__TODAS__' ? undefined : selectedEmaDiscipline;
    const res = distributeMatrixEma(workspace, activeYearClasses, target);
    setLastDistReport({
      message: res.summaryMessage,
      pendingDetails: res.pendingDetails || [],
    });
    if (res.alreadyComplete) {
      showToast(res.summaryMessage, 'info');
      return;
    }
    persistWorkspace({ ...workspace, cells: res.cells }, res.summaryMessage);
  };

  const handleRunRestDistribution = () => {
    const targetClassId = selectedRestClassId === '__TODAS__' ? undefined : selectedRestClassId;
    const res = distributeMatrixRest(workspace, activeYearClasses, undefined, targetClassId);
    setLastDistReport({
      message: res.summaryMessage,
      pendingDetails: res.pendingDetails || [],
    });
    if (res.alreadyComplete) {
      showToast(res.summaryMessage, 'info');
      return;
    }
    persistWorkspace({ ...workspace, cells: res.cells }, res.summaryMessage);
  };

  const handleConfirmClearAttributable = () => {
    const res = clearAttributableGrid(workspace);
    setConfirmClearModal(false);
    persistWorkspace(
      { ...workspace, cells: res.cells },
      `Limpeza seletiva concluída: ${res.removedCount} aula(s) removida(s). Aulas fixas PEI e células travadas preservadas.`
    );
  };

  const handleClearSingleDiscipline = () => {
    if (!disciplineToClear) return;
    const res = clearDisciplineFromGrid(workspace, disciplineToClear);
    persistWorkspace(
      { ...workspace, cells: res.cells },
      `${res.removedCount} aula(s) de "${disciplineToClear}" removida(s) da grade.`
    );
    setDisciplineToClear('');
  };

  const handleApplyIntelligenceManeuver = (suggestion: IntelligenceSuggestion) => {
    const nextCells = applyIntelligenceManeuver(workspace, suggestion);
    if (!nextCells) {
      showToast('Não foi possível aplicar esta manobra automaticamente. Faça o ajuste manual na grade.', 'error');
      return;
    }
    persistWorkspace(
      { ...workspace, cells: nextCells },
      `Manobra aplicada na grade: ${suggestion.title} (${suggestion.targetClassName}).`
    );
  };

  const handleApplyConflictSuggestion = (suggestion: ConflictResolutionSuggestion) => {
    const applied = applyConflictResolutionSuggestion(workspace, classes, suggestion);
    if (!applied) {
      showToast(
        'Não foi possível aplicar esta sugestão automaticamente (a grade mudou). Revalide ou ajuste manualmente.',
        'error'
      );
      return;
    }
    persistWorkspace(
      { ...workspace, cells: applied.cells },
      `Sugestão aplicada: ${applied.appliedDescription}`,
      'Aplicar sugestão de conflito'
    );
  };

  const executeConfirmOfficialTimetable = () => {
    const consolidated = consolidateOfficialTimetable(workspace, classes, currentUser.name);
    setConfirmPublishModal(false);
    persistWorkspace(
      consolidated,
      `Grade oficial ${consolidated.publishedYear} confirmada! Protocolo ${consolidated.publishedProtocol} • Fluxo AOE (Frequência Diária), Por Turma e Por Professor atualizados.`,
      'Confirmar Grade Oficial e Gerar Horários & Fluxo AOE',
      { skipHistory: true }
    );
    registrarAuditoria(
      'GRADE_OFICIAL_CONFIRMADA',
      'grade_calendario',
      consolidated.publishedProtocol || `${consolidated.schoolId}_${consolidated.activeYear}`,
      `Grade oficial (${consolidated.activeYear}) confirmada e ativada por ${currentUser.name}. Protocolo: ${consolidated.publishedProtocol}. Total: ${consolidated.publishedStats?.totalLessons || 0} aulas (${consolidated.publishedStats?.assignedLessons || 0} atribuídas, ${consolidated.publishedStats?.awaitingTeacherLessons || 0} aguardando docente), ${consolidated.publishedStats?.classesCount || classes.length} turmas e ${consolidated.aoeDailyFlowSnapshot?.length || 0} slots consolidados no Fluxo AOE.`,
      { schoolId: consolidated.schoolId }
    );
    window.dispatchEvent(
      new CustomEvent('sigaescola-data-synced', { detail: { scope: 'timetable' } })
    );
  };

  const handleRequestPublishOfficialTimetable = () => {
    const hasPendencies =
      conflictAudit.criticalCount > 0 ||
      matrixAudit.totalPending > 0 ||
      conflictAudit.awaitingTeacherCount > 0;
    if (hasPendencies) {
      setConfirmPublishModal(true);
      return;
    }
    executeConfirmOfficialTimetable();
  };

  // =========================================================================
  // AJUSTE MANUAL FLEXÍVEL: CLIQUE NA CÉLULA (EDITAR OU TROCAR DE POSIÇÃO)
  // =========================================================================
  const handleCellClick = (dayOfWeek: number, period: TimetablePeriodDef, cls: SchoolClass) => {
    if (!canEdit || period.isBreak) return;

    // Modo Troca (Swap) entre 2 células
    if (swapMode) {
      if (!swapSourceCell) {
        setSwapSourceCell({ dayOfWeek, period, cls });
        showToast(
          `Origem selecionada: ${cls.name} (${WEEKDAYS.find(w => w.id === dayOfWeek)?.short} ${period.label}). Clique na célula de destino para trocar.`,
          'info'
        );
        return;
      }

      const srcKey = getCellKey(swapSourceCell.dayOfWeek, swapSourceCell.period.id, swapSourceCell.cls.id);
      const dstKey = getCellKey(dayOfWeek, period.id, cls.id);
      if (srcKey === dstKey) {
        setSwapSourceCell(null);
        return;
      }

      const nextMap = new Map<string, TimetableGridCell>(cellMap);
      const srcCell = nextMap.get(srcKey);
      const dstCell = nextMap.get(dstKey);

      nextMap.delete(srcKey);
      nextMap.delete(dstKey);

      if (srcCell) {
        nextMap.set(dstKey, {
          ...srcCell,
          id: dstKey,
          dayOfWeek,
          periodId: period.id,
          periodNumber: period.number,
          periodLabel: period.label,
          classId: cls.id,
          className: cls.name,
        });
      }
      if (dstCell) {
        nextMap.set(srcKey, {
          ...dstCell,
          id: srcKey,
          dayOfWeek: swapSourceCell.dayOfWeek,
          periodId: swapSourceCell.period.id,
          periodNumber: swapSourceCell.period.number,
          periodLabel: swapSourceCell.period.label,
          classId: swapSourceCell.cls.id,
          className: swapSourceCell.cls.name,
        });
      }

      setSwapSourceCell(null);
      persistWorkspace(
        { ...workspace, cells: Array.from(nextMap.values()) },
        `Troca manual realizada entre ${swapSourceCell.cls.name} e ${cls.name}!`
      );
      return;
    }

    // Modo Edição Manual da Célula
    const existing = cellMap.get(getCellKey(dayOfWeek, period.id, cls.id));
    setEditingSlot({
      dayOfWeek,
      period,
      cls,
      mode: existing?.fixedLabel ? 'fixa' : 'aula',
      teacherName: existing?.teacherName || '',
      discipline: existing?.discipline || '',
      category:
        existing?.category && existing.category !== 'fixed'
          ? existing.category
          : 'manual',
      fixedLabel: existing?.fixedLabel || 'TUTORIA',
      locked: Boolean(existing?.locked),
      hasPlatform: Boolean(existing?.hasPlatform),
      platformName: existing?.platformName || '',
    });
  };

  // Aviso em tempo real dentro do Modal de Edição Manual (choque de professor ou bloqueio ATPCA/Multiplica)
  const editingSlotWarnings = useMemo(() => {
    if (!editingSlot || editingSlot.mode !== 'aula' || !editingSlot.teacherName.trim()) {
      return [];
    }
    const warns: string[] = [];
    const tKey = normalizeTeacherKey(editingSlot.teacherName);
    const blockInfo = teacherBlocks.get(tKey);
    const blkKey = `${editingSlot.dayOfWeek}|${editingSlot.period.number}`;
    if (blockInfo?.slots.has(blkKey)) {
      warns.push(
        `Atenção: ${editingSlot.teacherName} possui bloqueio (${blockInfo.reasons.get(blkKey) || 'ATPCA/Multiplica'}) neste horário.`
      );
    }
    for (const c of classes) {
      if (c.id === editingSlot.cls.id) continue;
      const other = cellMap.get(getCellKey(editingSlot.dayOfWeek, editingSlot.period.id, c.id));
      if (other && !other.fixedLabel && normalizeTeacherKey(other.teacherName) === tKey) {
        warns.push(
          `Choque de horário: ${editingSlot.teacherName} já está em ${c.name} (${other.discipline || ''}) neste mesmo horário.`
        );
      }
    }
    return warns;
  }, [editingSlot, teacherBlocks, classes, cellMap]);

  const handleSaveManualCell = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSlot) return;

    const key = getCellKey(editingSlot.dayOfWeek, editingSlot.period.id, editingSlot.cls.id);
    const nextMap = new Map(cellMap);

    if (editingSlot.mode === 'fixa') {
      const label = editingSlot.fixedLabel.trim().toUpperCase() || 'TUTORIA';
      nextMap.set(key, {
        id: key,
        dayOfWeek: editingSlot.dayOfWeek,
        periodId: editingSlot.period.id,
        periodNumber: editingSlot.period.number,
        periodLabel: editingSlot.period.label,
        classId: editingSlot.cls.id,
        className: editingSlot.cls.name,
        fixedLabel: label,
        category: 'fixed',
        locked: true,
        colorHex: criteria.areaColors?.FIXED || '#e2e8f0',
      });
    } else {
      if (!editingSlot.teacherName.trim() && !editingSlot.discipline.trim()) {
        nextMap.delete(key);
      } else {
        const disc = editingSlot.discipline.trim();
        const inferredCat = isNoteDiscipline(disc, criteria)
          ? 'note'
          : isExclusiveGroupDiscipline(disc, criteria)
          ? 'ema'
          : editingSlot.category;
        const isPlat =
          editingSlot.hasPlatform ||
          inferredCat === 'note' ||
          hasPlatformKeyword(disc, criteria);

        const cleanTeacher = editingSlot.teacherName.trim();
        const matchedTeacherProfile = cleanTeacher
          ? (workspace.teachers || []).find(
              t => normalizeTeacherKey(t.name) === normalizeTeacherKey(cleanTeacher)
            )
          : undefined;
        const newCell: TimetableGridCell = {
          id: key,
          dayOfWeek: editingSlot.dayOfWeek,
          periodId: editingSlot.period.id,
          periodNumber: editingSlot.period.number,
          periodLabel: editingSlot.period.label,
          classId: editingSlot.cls.id,
          className: editingSlot.cls.name,
          teacherId: cleanTeacher ? (matchedTeacherProfile?.userId || matchedTeacherProfile?.id || null) : null,
          teacherName: cleanTeacher,
          awaitingTeacher: !cleanTeacher,
          discipline: disc,
          category: inferredCat,
          locked: editingSlot.locked,
          hasPlatform: isPlat,
          platformName: isPlat ? (editingSlot.platformName.trim() || disc) : undefined,
        };
        newCell.colorHex = getCellColorHex(newCell, workspace.teachers, criteria).bg;
        nextMap.set(key, newCell);
      }
    }

    setEditingSlot(null);
    persistWorkspace(
      { ...workspace, cells: Array.from(nextMap.values()) },
      `Horário atualizado manualmente em ${editingSlot.cls.name} (${editingSlot.period.label}).`
    );
  };

  const handleClearManualCell = () => {
    if (!editingSlot) return;
    const key = getCellKey(editingSlot.dayOfWeek, editingSlot.period.id, editingSlot.cls.id);
    const nextMap = new Map(cellMap);
    nextMap.delete(key);
    setEditingSlot(null);
    persistWorkspace(
      { ...workspace, cells: Array.from(nextMap.values()) },
      `Célula liberada em ${editingSlot.cls.name} (${editingSlot.period.label}).`
    );
  };

  // =========================================================================
  // CRITÉRIOS ANUAIS (LEGISLAÇÃO)
  // =========================================================================
  const handleChangeCriteriaYear = (year: number) => {
    handleSelectAcademicYear(year);
  };

  const handleCreateCriteriaYear = (year: number) => {
    if (workspace.criteriaByYear[year]) {
      handleChangeCriteriaYear(year);
      return;
    }
    const cloned: AnnualTimetableCriteria = {
      ...criteria,
      year,
      legislationRef: `Resolução / Diretrizes Curriculares ${year}`,
      updatedAt: new Date().toISOString(),
    };
    const nextWs: TimetableWorkspace = {
      ...workspace,
      activeYear: year,
      criteriaByYear: {
        ...workspace.criteriaByYear,
        [year]: cloned,
      },
    };
    persistWorkspace(nextWs, `Novo conjunto de critérios criado para o ano ${year}!`);
  };

  const handleSaveAnnualCriteria = (updated: AnnualTimetableCriteria) => {
    const nextWs: TimetableWorkspace = {
      ...workspace,
      activeYear: updated.year,
      criteriaByYear: {
        ...workspace.criteriaByYear,
        [updated.year]: {
          ...updated,
          updatedAt: new Date().toISOString(),
          updatedBy: currentUser.name,
        },
      },
    };
    const syncedMatrix = syncGradeCurriculumToMatrix(nextWs, classes);
    persistWorkspace(
      { ...nextWs, matrix: syncedMatrix },
      `Critérios anuais de ${updated.year} salvos! A matriz e o motor de distribuição já operam com as novas regras.`
    );
  };

  const visibleWeekdays =
    selectedDayFilter === 'todos'
      ? WEEKDAYS
      : WEEKDAYS.filter(w => w.id === selectedDayFilter);

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Toast Feedback */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl shadow-2xl text-white text-xs sm:text-sm font-semibold flex items-center gap-2 max-w-md ${
            toast.type === 'success'
              ? 'bg-emerald-600'
              : toast.type === 'error'
              ? 'bg-rose-600'
              : 'bg-indigo-600'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Cabeçalho e Submenus Padronizados (Nível 1) */}
      {(() => {
        const confirmedSubsCount = (workspace.substitutions || []).filter(
          s => s.status === 'confirmada'
        ).length;
        const todayYmd = getLocalTodayStr();
        const unreadMySubsCount = isProfessor
          ? getSubstitutionsForSubstitute(workspace, currentUser).filter(
              s => s.date >= todayYmd && !s.acknowledgedBySubstituteAt
            ).length
          : 0;

        const waitingTeacherDemandsCount = syncGradeCurriculumToMatrix(workspace, classes).filter(
          item => item.status === 'aguardando_docente' || !item.teacherName?.trim()
        ).length;

        const moduleTabs: ModuleTabItem[] = isProfessor
          ? [
              {
                id: 'por_professor',
                label: 'Meu Horário',
                description:
                  'Consulte sua grade semanal individual, aulas atribuídas, janelas de estudo, ATPCA e Multiplica.',
                actionLabel: 'Abrir Meu Horário',
                tone: 'purple',
                icon: <Users className="w-5 h-5" />,
                onPrefetch: modulePrefetch.grade_por_professor,
              },
              {
                id: 'horario_multiplica',
                label: 'Horário Multiplica',
                description:
                  'Defina ou atualize seus dias e horários de formação Multiplica assimilados à grade.',
                actionLabel: 'Configurar Multiplica',
                tone: 'amber',
                icon: <Clock className="w-5 h-5" />,
              },
              {
                id: 'minhas_substituicoes',
                label: 'Minhas Substituições',
                description:
                  'Consulte aulas escaladas para substituição, confirme ciência e acesse atividades deixadas.',
                actionLabel: 'Ver Substituições',
                tone: 'indigo',
                icon: <Bell className="w-5 h-5" />,
                badge: unreadMySubsCount > 0 ? unreadMySubsCount : undefined,
                badgeTone: 'danger',
              },
            ]
          : [
              // ETAPA 1: MATRIZ CURRICULAR
              {
                id: 'matriz',
                label: '1. Matriz',
                description: isAdmin
                  ? 'Cadastre e importe componentes curriculares e carga semanal por ano/série e ano letivo.'
                  : 'Consulte áreas de conhecimento, componentes curriculares e carga semanal por ano/série.',
                actionLabel: isAdmin ? 'Abrir Matriz' : 'Consultar Matriz',
                tone: 'teal' as const,
                icon: <FileSpreadsheet className="w-5 h-5" />,
                onPrefetch: modulePrefetch.grade_matriz,
              },
              // ETAPA 2: ATRIBUIÇÃO (PROFESSOR / PAAC + VAGAS SEM DOCENTE)
              ...(canManageTimetable
                ? [
                    {
                      id: 'equipe',
                      label: '2. Atribuição',
                      description:
                        'Atribua demandas da Matriz aos professores e PAACs, marque vagas sem docente e gerencie Multiplica/ATPCA.',
                      actionLabel: 'Abrir Atribuição',
                      tone: 'sky' as const,
                      icon: <Users className="w-5 h-5" />,
                      badge:
                        waitingTeacherDemandsCount > 0
                          ? `${waitingTeacherDemandsCount} s/ prof`
                          : undefined,
                      badgeTone: waitingTeacherDemandsCount > 0 ? ('warning' as const) : ('neutral' as const),
                      onPrefetch: modulePrefetch.grade_equipe,
                    },
                  ]
                : []),
              // ETAPA 3: CRITÉRIOS DA UNIDADE ESCOLAR
              {
                id: 'criterios',
                label: `3. Critérios`,
                description:
                  `Regras anuais (${effectiveYear}), limites diários, aulas geminadas, bloqueios e parâmetros definidos pelo Master.`,
                actionLabel: 'Configurar Critérios',
                tone: 'slate' as const,
                icon: <Sliders className="w-5 h-5" />,
                onPrefetch: modulePrefetch.grade_criterios,
              },
              // ETAPA 4: DISTRIBUIÇÃO AUTOMÁTICA
              ...(canManageTimetable
                ? [
                    {
                      id: 'distribuicao',
                      label: '4. Distribuição Automática',
                      description:
                        'Aloque disciplinas com trava de plataformas, blocos de estudo e restante da matriz escolar.',
                      actionLabel: 'Abrir Distribuição',
                      tone: 'emerald' as const,
                      icon: <Play className="w-5 h-5" />,
                      badge: matrixAudit.totalPending > 0 ? `${matrixAudit.totalPending} pend.` : undefined,
                      badgeTone: 'warning' as const,
                    },
                  ]
                : []),
              // ETAPA 5: CONFLITOS E CONFERÊNCIAS
              {
                id: 'auditoria',
                label: '5. Conflitos',
                description:
                  'Checagem integral de choques, ATPCA/Multiplica, limites, Matriz, critérios do Master e sugestões em 1 clique.',
                actionLabel: 'Checar Conflitos',
                tone: (conflictAudit.criticalCount > 0 ? 'rose' : 'emerald') as 'rose' | 'emerald',
                icon: <ClipboardCheck className="w-5 h-5" />,
                badge:
                  conflictAudit.conflicts.filter(c => c.type !== 'aguardando_docente').length > 0
                    ? `${conflictAudit.conflicts.filter(c => c.type !== 'aguardando_docente').length} conf.`
                    : matrixAudit.totalPending > 0
                    ? `${matrixAudit.totalPending} pend.`
                    : undefined,
                badgeTone: (
                  conflictAudit.criticalCount > 0
                    ? 'danger'
                    : conflictAudit.conflicts.filter(c => c.type !== 'aguardando_docente').length > 0 ||
                      matrixAudit.totalPending > 0
                    ? 'warning'
                    : 'neutral'
                ) as 'danger' | 'warning' | 'neutral',
                onPrefetch: modulePrefetch.grade_auditoria,
              },
              // ETAPA 6: HORÁRIOS & FLUXO AOE (GRADE COMPLETA / POR TURMA / POR PROFESSOR / FLUXO AOE)
              {
                id: 'horarios_aoe',
                label: '6. Horários & Fluxo AOE',
                description:
                  'Grade Completa, consulta Por Turma, Por Professor e painel operacional de trocas de sala (Fluxo AOE).',
                actionLabel: 'Abrir Horários',
                tone: 'indigo' as const,
                icon: <Grid3X3 className="w-5 h-5" />,
                badge:
                  teacherTimetableSummary.unassignedCellCount > 0
                    ? `${teacherTimetableSummary.unassignedCellCount} s/ prof`
                    : `${classes.length} turmas`,
                badgeTone:
                  teacherTimetableSummary.unassignedCellCount > 0 ? 'warning' : 'neutral',
                onPrefetch: () => {
                  modulePrefetch.grade_por_turma();
                  modulePrefetch.grade_por_professor();
                  modulePrefetch.grade_paineis();
                },
              },
              // ABAS OPERACIONAIS: SUBSTITUIÇÕES & MULTIPLICA
              {
                id: 'substituicoes',
                label: 'Substituições',
                description:
                  'Escale professores substitutos, envie notificações automáticas e acompanhe roteiros de aula.',
                actionLabel: 'Abrir Substituições',
                tone: 'amber' as const,
                icon: <UserCheck className="w-5 h-5" />,
                badge: confirmedSubsCount > 0 ? confirmedSubsCount : undefined,
                badgeTone: 'warning' as const,
                onPrefetch: modulePrefetch.grade_substituicoes,
              },
              ...(canManageTimetable
                ? [
                    {
                      id: 'roteiro_substituicoes',
                      label: 'Roteiro de Substituições',
                      description:
                        'Registre ou consulte atividades e orientações de aula em caso de ausência docente.',
                      actionLabel: 'Abrir Roteiro',
                      tone: 'teal' as const,
                      icon: <ClipboardList className="w-5 h-5" />,
                    },
                  ]
                : []),
              ...(canSelfEditMultiplica
                ? [
                    {
                      id: 'horario_multiplica',
                      label: 'Horário Multiplica',
                      description:
                        'Defina ou atualize seus dias e horários de formação Multiplica assimilados à grade.',
                      actionLabel: 'Configurar Multiplica',
                      tone: 'amber' as const,
                      icon: <Clock className="w-5 h-5" />,
                    },
                  ]
                : []),
            ];

        return (
          <ModuleHeaderShell
            icon={<Grid3X3 className="w-5 h-5" />}
            title="Grade & Calendário"
            helpTitle="Grade Curricular & Operação Escolar"
            helpContent={`${criteria.legislationRef}. Fluxo sequencial: 1. Matriz → 2. Atribuição → 3. Critérios → 4. Distribuição Automática → 5. Conflitos → 6. Horários & Fluxo AOE, além de Substituições. A estrutura de horários, intervalos, horários fixos PEI e o Calendário Letivo são gerenciados no Gerenciador Central do Sistema.`}
            tabs={moduleTabs}
            activeTabId={activeTab}
            onSelectTab={id => setActiveTab(sanitizeTabForRole(id as ActiveTimetableTab))}
            hideYearSelector
            hideArchivedBanner
            actions={
              <>
                {renderYearSelector('Ano Letivo')}
                {!isProfessor && activeTab !== 'matriz' && (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs tabular-nums">
                    <span className="text-slate-500 font-semibold">Alocadas:</span>
                    <strong className="text-indigo-700 font-black">
                      {matrixAudit.totalPlaced}/{matrixAudit.totalPlanned}
                    </strong>
                    <span className="text-slate-300">|</span>
                    <span className="text-slate-500 font-semibold">Conflitos:</span>
                    <strong
                      className={
                        conflictAudit.conflicts.filter(c => c.type !== 'aguardando_docente').length > 0
                          ? 'text-rose-600 font-black'
                          : 'text-emerald-600 font-black'
                      }
                    >
                      {conflictAudit.conflicts.filter(c => c.type !== 'aguardando_docente').length}
                    </strong>
                  </div>
                )}

                {canEdit && activeTab !== 'hub' && activeTab !== 'matriz' && (
                  <>
                    <button
                      type="button"
                      disabled={undoStack.length === 0 || isSaving}
                      onClick={handleUndo}
                      title={
                        undoStack.length > 0
                          ? `Voltar alteração: ${undoStack[undoStack.length - 1].label} (Ctrl+Z)`
                          : 'Nenhuma alteração recente para desfazer'
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>Voltar{undoStack.length > 0 ? ` (${undoStack.length})` : ''}</span>
                    </button>
                    {redoStack.length > 0 && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={handleRedo}
                        title={`Refazer: ${redoStack[redoStack.length - 1].label} (Ctrl+Y)`}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <Redo2 className="w-3.5 h-3.5" />
                        <span>Refazer</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowImportModal(true)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Importar</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() =>
                        persistWorkspace(
                          workspace,
                          'Grade Curricular salva na nuvem e sincronizada com Equipamentos (Trava de Plataformas) e Diário do Professor!',
                          undefined,
                          { skipHistory: true }
                        )
                      }
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{isSaving ? 'Salvando...' : 'Salvar'}</span>
                    </button>
                  </>
                )}
              </>
            }
          />
        );
      })()}

      {/* Aviso discreto quando o ano letivo selecionado estiver arquivado */}
      {isYearArchived && (
        <div className="px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs font-semibold flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              <strong>Ano Letivo {effectiveYear} arquivado:</strong> visualização em modo somente consulta. Alterações na grade, atribuição, critérios e substituições estão bloqueadas.
            </span>
          </div>
          {renderYearSelector()}
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-NAVEGAÇÃO + PUBLICAÇÃO DA ETAPA 6: HORÁRIOS & FLUXO AOE           */}
      {/* ===================================================================== */}
      {!isProfessor && activeTab === 'horarios_aoe' && (
        <div className="space-y-3">
          {/* Barra de Confirmação e Publicação Oficial da Grade */}
          <div className="bg-white rounded-2xl border border-indigo-200 px-4 py-3 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  workspace.publishedAt
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-indigo-100 text-indigo-700'
                }`}
              >
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-black text-slate-900">
                    {workspace.publishedAt
                      ? `Grade Oficial ${workspace.publishedYear || workspace.activeYear} Ativa`
                      : `Grade ${workspace.activeYear} em Montagem (Aguardando Confirmação)`}
                  </span>
                  {workspace.publishedProtocol && (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-mono font-bold">
                      {workspace.publishedProtocol}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {workspace.publishedAt
                    ? `Confirmada em ${new Date(workspace.publishedAt).toLocaleString('pt-BR')} por ${workspace.publishedBy || 'Gestão'} • Alimenta Fluxo AOE (Frequência Diária), Por Turma e Meu Horário.`
                    : 'Confirme a grade para ativar oficialmente o Fluxo AOE (Frequência Diária) e os horários por turma e por docente.'}
                </p>
              </div>
            </div>

            {canEdit && (
              <button
                type="button"
                disabled={isSaving}
                onClick={handleRequestPublishOfficialTimetable}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center justify-center gap-2 shadow-xs cursor-pointer shrink-0 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {workspace.publishedAt
                    ? 'Reconfirmar Grade & Atualizar Fluxo AOE'
                    : 'Confirmar Grade e Gerar Horários & Fluxo AOE'}
                </span>
              </button>
            )}
          </div>

          <ModuleSubTabs
            tabs={[
              {
                id: 'grade',
                label: 'Grade Completa',
                icon: <Grid3X3 className="w-3.5 h-3.5" />,
              },
              {
                id: 'por_turma',
                label: 'Por Turma',
                icon: <Building2 className="w-3.5 h-3.5" />,
                badge: classes.length,
              },
              {
                id: 'por_professor',
                label: isGestao ? 'Meu Horário' : 'Por Professor',
                icon: <Users className="w-3.5 h-3.5" />,
                badge: isGestao
                  ? undefined
                  : teacherTimetableSummary.unassignedCellCount > 0
                  ? `${teacherTimetableSummary.unassignedCellCount} s/ prof`
                  : teacherTimetableSummary.teachers.length,
                badgeTone:
                  !isGestao && teacherTimetableSummary.unassignedCellCount > 0 ? 'warning' : 'neutral',
              },
              {
                id: 'paineis',
                label: 'Fluxo AOE',
                icon: <ClipboardList className="w-3.5 h-3.5" />,
              },
            ]}
            activeTabId={horariosSubView}
            onSelectTab={id => setHorariosSubView(id as HorariosSubView)}
            helpTitle="6. Horários & Fluxo AOE"
            helpContent="Alterne entre a Grade Completa (ajustes manuais livres), Por Turma, Por Professor / Meu Horário e o Fluxo AOE consolidado."
          />
        </div>
      )}

      {/* ===================================================================== */}
      {/* ETAPA 6A: GRADE COMPLETA (VISUALIZAÇÃO E AJUSTE MANUAL)               */}
      {/* ===================================================================== */}
      {!isProfessor && activeTab === 'horarios_aoe' && horariosSubView === 'grade' && (
        <div className="space-y-4">
          {todayEffectiveWeekday.equivalentWeekdayLabel &&
            (todayEffectiveWeekday.isSaturdayLetivo ||
              Boolean(todayEffectiveWeekday.equivalentWeekday)) && (
              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-bold">
                <CalendarDays className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span>
                  Hoje segue horário de {todayEffectiveWeekday.equivalentWeekdayLabel}
                </span>
              </div>
            )}
          {/* Barra de Ferramentas de Ajuste Manual & Visualização */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {renderYearSelector('Ano Letivo')}
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      setSwapMode(prev => !prev);
                      setSwapSourceCell(null);
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer border transition-colors ${
                      swapMode
                        ? 'bg-amber-500 text-white border-amber-600 shadow-xs'
                        : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
                    }`}
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                    <span>
                      {swapMode ? 'Trocar ativo (Origem → Destino)' : 'Trocar células'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setHighlightEmpty(prev => !prev)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer border transition-colors ${
                    highlightEmpty
                      ? 'bg-rose-600 text-white border-rose-700'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>{highlightEmpty ? 'Ocultar vagos' : 'Destacar vagos'}</span>
                </button>

                <select
                  value={String(selectedDayFilter)}
                  onChange={e =>
                    setSelectedDayFilter(
                      e.target.value === 'todos' ? 'todos' : Number(e.target.value)
                    )
                  }
                  className="px-2.5 py-1.5 rounded-xl text-xs font-bold border border-slate-200 bg-slate-50 text-slate-700 cursor-pointer"
                >
                  <option value="todos">Semana (Seg–Sex)</option>
                  {WEEKDAYS.map(w => (
                    <option key={w.id} value={String(w.id)}>
                      {w.label}
                    </option>
                  ))}
                </select>

                {canEdit && (
                  <InfoTooltip
                    title="Ajuste Manual na Grade"
                    content="Clique em qualquer célula da grade para atribuir ou alterar professor e disciplina, marcar aula fixa, travar célula ou configurar uso de equipamento."
                  />
                )}
              </div>

              {canEdit && (
                <button
                  type="button"
                  onClick={() => setActiveTab('distribuicao')}
                  className="px-3 py-1.5 rounded-xl bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Distribuição</span>
                </button>
              )}
            </div>
          </div>

          {/* Alerta se houver aulas sem nome do professor na grade */}
          {teacherTimetableSummary.unassignedCellCount > 0 && (
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  <strong>{teacherTimetableSummary.unassignedCellCount} aula(s)</strong> sem professor vinculado.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('equipe')}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-black cursor-pointer"
              >
                Atribuir docentes (Etapa 2)
              </button>
            </div>
          )}

          {/* Resumo discreto de Horários Fixos PEI configurados no Gerenciador Central */}
          {(workspace.fixedInstitutionalSlots || []).filter(s => s.active !== false).length > 0 && (
            <div className="px-4 py-2.5 rounded-2xl bg-indigo-50/70 border border-indigo-200 flex flex-wrap items-center gap-2 text-[11px] text-indigo-950">
              <span className="font-black uppercase text-[10px] tracking-wider text-indigo-700 flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Horários Fixos PEI:
              </span>
              {(workspace.fixedInstitutionalSlots || [])
                .filter(s => s.active !== false)
                .map(slot => {
                  const daysStr = (slot.dayOfWeekList || [])
                    .map(d => WEEKDAYS.find(w => w.id === d)?.short || '')
                    .filter(Boolean)
                    .join('/');
                  const periodsStr = (slot.periodNumbers || [])
                    .map(n => {
                      const p = effectivePeriods.find(ep => !ep.isBreak && ep.number === n);
                      return p ? `${n}ª (${p.start}–${p.end})` : `${n}ª`;
                    })
                    .join(', ');
                  return (
                    <span
                      key={slot.id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-white border border-indigo-200 font-bold text-indigo-900"
                    >
                      <span>{getInstitutionalFixedSlotDisplayLabel(slot)}</span>
                      <span className="text-[10px] font-semibold text-slate-500">
                        {daysStr} • {periodsStr}
                      </span>
                    </span>
                  );
                })}
            </div>
          )}

          {/* Matriz Interativa GRADE_COMPLETA */}
          {classes.length === 0 ? (
            <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-12 text-center text-sm text-slate-500">
              Nenhuma turma cadastrada para montar a grade.
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="overflow-x-auto max-h-[68vh] overflow-y-auto">
                <table className="w-full text-[11px] border-collapse">
                  <thead className="sticky top-0 z-20 bg-slate-900 text-white">
                    <tr>
                      <th className="py-2.5 px-2.5 text-left font-black w-16 sticky left-0 bg-slate-900 z-30">
                        Dia
                      </th>
                      <th className="py-2.5 px-2.5 text-left font-black w-28 border-l border-slate-700">
                        Aula
                      </th>
                      {classes.map(cls => (
                        <th
                          key={cls.id}
                          className="py-2.5 px-2 text-center font-black border-l border-slate-700 min-w-[128px]"
                        >
                          {cls.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {visibleWeekdays.map(wd => (
                      <React.Fragment key={wd.id}>
                        {effectivePeriods.map((p, pIdx) => {
                          const breakMinutes = p.isBreak ? formatPeriodDurationMinutes(p.start, p.end) : null;
                          const institutionalSlot = !p.isBreak
                            ? getInstitutionalFixedSlotAt(workspace, wd.id, p.number)
                            : undefined;
                          return (
                          <tr
                            key={`${wd.id}-${p.id}`}
                            className={
                              p.isBreak
                                ? 'bg-amber-50/60'
                                : pIdx === 0
                                ? 'border-t-2 border-slate-400'
                                : ''
                            }
                          >
                            {pIdx === 0 && (
                              <td
                                rowSpan={effectivePeriods.length}
                                className="py-2 px-2 font-black text-slate-800 bg-slate-50 border-r border-slate-300 align-middle text-center sticky left-0 z-10"
                              >
                                <span className="text-xs tracking-wider">{wd.short}</span>
                              </td>
                            )}

                            <td className="py-1.5 px-2.5 font-bold text-slate-700 whitespace-nowrap bg-slate-50/70 border-r border-slate-200 w-28">
                              <div className="text-[11px]">{p.isBreak ? 'Intervalo' : p.label}</div>
                              <div className="text-[9px] text-slate-400 font-mono">
                                {p.start} - {p.end}
                              </div>
                            </td>

                            {p.isBreak ? (
                              <td
                                colSpan={classes.length}
                                className="py-1.5 px-3 text-center text-[10px] font-black uppercase tracking-widest text-amber-900"
                              >
                                {p.label}
                                {breakMinutes ? ` • ${breakMinutes} min` : ''}
                              </td>
                            ) : (
                              classes.map(cls => {
                                const key = getCellKey(wd.id, p.id, cls.id);
                                const cell = cellMap.get(key);
                                const hasConflict = conflictAudit.conflictCellIds.has(key);
                                const isSwapSelected =
                                  swapSourceCell &&
                                  swapSourceCell.dayOfWeek === wd.id &&
                                  swapSourceCell.period.id === p.id &&
                                  swapSourceCell.cls.id === cls.id;
                                const colors = getCellColorHex(cell, workspace.teachers, criteria);
                                const isEmpty = !cell;
                                const isAtpcgConcomitant = Boolean(
                                  cell?.atpcgConcomitant ||
                                    (cell?.fixedLabel && institutionalSlot?.atpcgConcomitant)
                                );

                                return (
                                  <td
                                    key={cls.id}
                                    onClick={() => handleCellClick(wd.id, p, cls)}
                                    className={`p-1.5 border-l border-slate-200 text-center align-middle transition-all relative ${
                                      canEdit ? 'cursor-pointer hover:brightness-95' : ''
                                    } ${
                                      isSwapSelected
                                        ? 'ring-2 ring-amber-500 ring-inset bg-amber-100!'
                                        : hasConflict
                                        ? 'ring-2 ring-rose-600 ring-inset'
                                        : isEmpty && highlightEmpty
                                        ? 'bg-rose-500! text-white!'
                                        : ''
                                    }`}
                                    style={
                                      !isEmpty && !isSwapSelected
                                        ? { backgroundColor: colors.bg, color: colors.text }
                                        : undefined
                                    }
                                    title={
                                      cell
                                        ? `${cls.name} • ${wd.label} ${p.label} (${p.start}–${p.end}): ${
                                            cell.fixedLabel || `${cell.teacherName} (${cell.discipline})`
                                          }${isAtpcgConcomitant ? ' • Equipe docente em ATPCG concomitante' : ''}${
                                            hasConflict ? ' [CONFLITO DETECTADO]' : ''
                                          }`
                                        : `Horário vago em ${cls.name} (${wd.short} ${p.label} • ${p.start}–${p.end}) — Clique para editar`
                                    }
                                  >
                                    {cell ? (
                                      <div className="leading-tight space-y-0.5">
                                        <div className="font-black text-[11px] truncate max-w-[124px] mx-auto flex items-center justify-center gap-1">
                                          {cell.locked && (
                                            <Lock className="w-2.5 h-2.5 shrink-0 opacity-80" />
                                          )}
                                          {cell.fixedLabel ? (
                                            <span className="truncate">{cell.fixedLabel}</span>
                                          ) : cell.teacherName?.trim() ? (
                                            <span className="truncate">{cell.teacherName}</span>
                                          ) : (
                                            <span className="px-1.5 py-0.2 rounded bg-amber-200 text-amber-950 text-[9px] font-black uppercase">
                                              Sem professor
                                            </span>
                                          )}
                                        </div>
                                        {!cell.fixedLabel && cell.discipline && (
                                          <div className="text-[10px] font-semibold opacity-90 truncate max-w-[124px] mx-auto">
                                            ({cell.discipline})
                                          </div>
                                        )}
                                        <div className="flex items-center justify-center gap-1 flex-wrap">
                                          {isAtpcgConcomitant && (
                                            <span className="inline-block px-1 py-0.2 rounded bg-rose-700/90 text-white text-[8px] font-black uppercase">
                                              ATPCG Docente
                                            </span>
                                          )}
                                          {cell.hasPlatform && (
                                            <span className="inline-block px-1 py-0.2 rounded bg-black/20 text-[8px] font-black uppercase">
                                              Plataforma
                                            </span>
                                          )}
                                          {hasConflict && (
                                            <span className="inline-block px-1 py-0.2 rounded bg-rose-700 text-white text-[8px] font-black uppercase">
                                              Conflito
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    ) : (
                                      <span
                                        className={`text-[10px] font-bold ${
                                          highlightEmpty ? 'text-white' : 'text-slate-300'
                                        }`}
                                      >
                                        {highlightEmpty ? 'VAGO' : '—'}
                                      </span>
                                    )}
                                  </td>
                                );
                              })
                            )}
                          </tr>
                          );
                        })}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Legenda de Cores (por Disciplina / Área) */}
              <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center gap-3 text-[10px] font-bold text-slate-700">
                <span className="uppercase text-slate-500">Legenda (por Disciplina):</span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded" style={{ backgroundColor: criteria.areaColors?.NOTE || '#45818e' }} />
                  Notebooks / Carrinhos
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded" style={{ backgroundColor: criteria.areaColors?.EMA || '#6aa84f' }} />
                  Simultaneidade
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded border border-slate-300" style={{ backgroundColor: criteria.areaColors?.LGG || '#fff2cc' }} />
                  LGG
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded border border-slate-300" style={{ backgroundColor: criteria.areaColors?.CHS || '#fce5cd' }} />
                  CHS
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded border border-slate-300" style={{ backgroundColor: criteria.areaColors?.CNMAT || criteria.areaColors?.CNT || '#d1eaf0' }} />
                  CNMAT
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded" style={{ backgroundColor: criteria.areaColors?.PROJETO_DE_VIDA || '#674ea7' }} />
                  Projeto de Vida
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded border border-slate-300" style={{ backgroundColor: criteria.areaColors?.INOVA || '#e8eaf6' }} />
                  Outras / Inova
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded border border-slate-300" style={{ backgroundColor: criteria.areaColors?.FIXED || '#e2e8f0' }} />
                  Horário Fixo
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 1B: DISTRIBUIÇÃO AUTOMÁTICA DA GRADE (SEPARADA DA GRADE COMPLETA) */}
      {/* ===================================================================== */}
      {activeTab === 'distribuicao' && canManageTimetable && (
        <div className="space-y-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <Play className="w-5 h-5 text-indigo-600" />
                  <span>4. Distribuição Automática Integrada ({effectiveYear})</span>
                </h3>
                <InfoTooltip
                  title="Distribuição Automática Integrada"
                  content="Executa automaticamente seguindo a ordem: 1) Matriz Curricular do ano → 2) Atribuição da Equipe (incluindo vagas Aguardando Docente para fechar 100% do horário da turma) → 3) Critérios Configurados (incluindo regras do Master). Depois você pode ajustar qualquer célula manualmente."
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {renderYearSelector('Ano Letivo')}
                <button
                  type="button"
                  onClick={() => {
                    setHorariosSubView('grade');
                    setActiveTab('horarios_aoe');
                  }}
                  className="px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Grid3X3 className="w-4 h-4" />
                  <span>Ajustar na Grade Completa</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('auditoria')}
                  className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <ClipboardCheck className="w-4 h-4" />
                  <span>Avançar: 5. Conflitos</span>
                </button>
              </div>
            </div>

            {/* Banner Integrado: Leitura Sincronizada de Turmas, Horários PEI, Matriz, Atribuição e Critérios */}
            {(() => {
              const syncedDemands = syncGradeCurriculumToMatrix(workspace, activeYearClasses);
              const assignedDemands = syncedDemands.filter(
                d => d.status !== 'aguardando_docente' && Boolean(d.teacherName?.trim())
              ).length;
              const waitingDemands = syncedDemands.length - assignedDemands;
              const teachingPeriodsCount = effectivePeriods.filter(p => !p.isBreak && p.number > 0).length;
              const fixedSlotsCount = (workspace.fixedInstitutionalSlots || []).filter(
                s => s.active !== false
              ).length;
              const configuredMaxNote = Math.max(1, criteria.maxCartsSimultaneous || 1);
              const effectiveNotebookLimit =
                typeof effectiveActiveNotebookStock === 'number'
                  ? Math.min(configuredMaxNote, effectiveActiveNotebookStock)
                  : configuredMaxNote;

              return (
                <div className="p-4 rounded-2xl bg-gradient-to-r from-indigo-50 via-white to-emerald-50 border border-indigo-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-2 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-md bg-indigo-600 text-white text-[10px] font-black uppercase">
                        Motor Sequencial
                      </span>
                      <span className="text-xs font-black text-slate-900">
                        Turmas & Horários PEI → Matriz ({effectiveYear}) → Atribuição → Critérios
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-700">
                      <span className="px-2 py-1 rounded-lg bg-white border border-slate-200">
                        Horários Central: <strong>{teachingPeriodsCount}</strong> aulas/dia ·{' '}
                        <strong>{fixedSlotsCount}</strong> fixo(s) PEI
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-white border border-slate-200">
                        1. Matriz: <strong>{matrixAudit.totalPlanned}</strong> aulas (
                        <strong>{activeYearClasses.length}</strong> turmas de {effectiveYear})
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-white border border-slate-200">
                        2. Docentes: <strong>{assignedDemands}</strong> vinculadas ·{' '}
                        <strong className="text-amber-700">{waitingDemands}</strong> aguardando
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-white border border-slate-200">
                        3. Critérios: teto <strong>{criteria.defaultTeacherDailyLimit}/dia</strong> ·{' '}
                        Notebooks: <strong>{effectiveNotebookLimit}</strong> simult.
                        {notebookInventory.totalRegistered > 0
                          ? ` (estoque: ${notebookInventory.totalActive} Em uso)`
                          : ''}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={!canEdit || activeYearClasses.length === 0}
                    onClick={handleRunIntegratedDistribution}
                    className="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-black flex items-center justify-center gap-2 shadow-sm cursor-pointer shrink-0"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>Executar Distribuição Completa</span>
                  </button>
                </div>
              );
            })()}

            {/* Resultado detalhado da última execução de distribuição */}
            {lastDistReport && (
              <div
                className={`p-3.5 rounded-xl border text-xs space-y-2 ${
                  lastDistReport.pendingDetails.length > 0
                    ? 'bg-amber-50 border-amber-300 text-amber-950'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-950'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 font-bold">
                    {lastDistReport.pendingDetails.length > 0 ? (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    )}
                    <span>{lastDistReport.message}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLastDistReport(null)}
                    className="p-0.5 rounded hover:bg-black/5 cursor-pointer shrink-0"
                    title="Fechar aviso"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {lastDistReport.pendingDetails.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {lastDistReport.pendingDetails.map((d, idx) => (
                      <span
                        key={`${d.classId}-${d.discipline}-${idx}`}
                        className="px-2 py-0.5 rounded-md bg-white border border-amber-300 text-[11px] font-bold text-amber-950"
                      >
                        {d.className} · {d.discipline}: falta(m) {d.missing}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Blocos de Distribuição (sem rótulos Etapa 1/2/3 e sem cards redundantes) */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Aulas com Equipamentos / Notebooks */}
              <div className="p-4 rounded-2xl border border-teal-200 bg-teal-50/40 space-y-3 flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                    <Laptop className="w-4 h-4 text-teal-700 shrink-0" />
                    <span>Aulas com Equipamentos / Notebooks</span>
                  </h4>
                  <InfoTooltip
                    title="Aulas com Equipamentos"
                    content={`Aloca a parcela configurada de aulas com Notebook/Chromebook respeitando o limite real de ${
                      typeof effectiveActiveNotebookStock === 'number'
                        ? Math.min(Math.max(1, criteria.maxCartsSimultaneous || 1), effectiveActiveNotebookStock)
                        : criteria.maxCartsSimultaneous
                    } uso(s) simultâneo(s).`}
                  />
                </div>
                <div className="space-y-2">
                  <select
                    value={selectedNoteDiscipline}
                    onChange={e => setSelectedNoteDiscipline(e.target.value)}
                    className="w-full text-xs font-bold bg-white border border-teal-200 rounded-xl px-3 py-2 text-slate-800 cursor-pointer"
                  >
                    <option value="__TODAS__">
                      Todas com Equipamento ({noteDisciplineOptions.reduce((s, d) => s + d.remaining, 0)} restantes)
                    </option>
                    {noteDisciplineOptions.map(d => (
                      <option key={d.discipline} value={d.discipline}>
                        {d.discipline} ({d.remaining} restantes)
                      </option>
                    ))}
                  </select>

                  {(() => {
                    const missingNote = (
                      selectedNoteDiscipline === '__TODAS__'
                        ? noteDisciplineOptions
                        : noteDisciplineOptions.filter(d => d.discipline === selectedNoteDiscipline)
                    ).filter(d => d.remaining > 0);
                    if (missingNote.length === 0) return null;
                    return (
                      <div className="p-2 rounded-lg bg-white/90 border border-teal-200/80 text-[11px] text-teal-950 space-y-1">
                        <span className="font-black uppercase text-[10px] text-teal-800 block">
                          Disciplinas faltantes:
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {missingNote.map(d => (
                            <span
                              key={d.discipline}
                              title={d.missingByClass.map(c => `${c.className}: ${c.missing}`).join(', ')}
                              className="px-1.5 py-0.5 rounded bg-teal-100/80 text-teal-950 font-bold"
                            >
                              {d.discipline} ({d.remaining})
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={handleRunNoteDistribution}
                    className="w-full py-2.5 px-3 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
                  >
                    <Laptop className="w-4 h-4" />
                    <span>Distribuir Aulas com Equipamentos</span>
                  </button>
                </div>
              </div>

              {/* Grupos de Simultaneidade */}
              <div className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50/40 space-y-3 flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>Grupos de Simultaneidade</span>
                  </h4>
                  <InfoTooltip
                    title="Grupos de Simultaneidade"
                    content="Aloca disciplinas configuradas nos Critérios Anuais com regras de exclusividade (quadra/laboratório) ou aulas conjuntas."
                  />
                </div>
                <div className="space-y-2">
                  <select
                    value={selectedEmaDiscipline}
                    onChange={e => setSelectedEmaDiscipline(e.target.value)}
                    className="w-full text-xs font-bold bg-white border border-emerald-200 rounded-xl px-3 py-2 text-slate-800 cursor-pointer"
                  >
                    <option value="__TODAS__">
                      Todas de Simultaneidade ({emaDisciplineOptions.reduce((s, d) => s + d.remaining, 0)} restantes)
                    </option>
                    {emaDisciplineOptions.map(d => (
                      <option key={d.discipline} value={d.discipline}>
                        {d.discipline} ({d.remaining} restantes)
                      </option>
                    ))}
                  </select>

                  {(() => {
                    const missingEma = (
                      selectedEmaDiscipline === '__TODAS__'
                        ? emaDisciplineOptions
                        : emaDisciplineOptions.filter(d => d.discipline === selectedEmaDiscipline)
                    ).filter(d => d.remaining > 0);
                    if (missingEma.length === 0) return null;
                    return (
                      <div className="p-2 rounded-lg bg-white/90 border border-emerald-200/80 text-[11px] text-emerald-950 space-y-1">
                        <span className="font-black uppercase text-[10px] text-emerald-800 block">
                          Disciplinas faltantes:
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {missingEma.map(d => (
                            <span
                              key={d.discipline}
                              title={d.missingByClass.map(c => `${c.className}: ${c.missing}`).join(', ')}
                              className="px-1.5 py-0.5 rounded bg-emerald-100/80 text-emerald-950 font-bold"
                            >
                              {d.discipline} ({d.remaining})
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={handleRunEmaDistribution}
                    className="w-full py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
                  >
                    <Layers className="w-4 h-4" />
                    <span>Distribuir Simultaneidade</span>
                  </button>
                </div>
              </div>

              {/* Demais Disciplinas — por Turma */}
              <div className="p-4 rounded-2xl border border-indigo-200 bg-indigo-50/40 space-y-3 flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                    <Play className="w-4 h-4 text-indigo-700 shrink-0" />
                    <span>Demais Disciplinas (por Turma)</span>
                  </h4>
                  <InfoTooltip
                    title="Demais Disciplinas"
                    content="Distribui as disciplinas regulares pendentes de uma turma específica ou de todas as turmas da escola."
                  />
                </div>
                <div className="space-y-2">
                  <select
                    value={selectedRestClassId}
                    onChange={e => setSelectedRestClassId(e.target.value)}
                    className="w-full text-xs font-bold bg-white border border-indigo-200 rounded-xl px-3 py-2 text-slate-800 cursor-pointer"
                  >
                    <option value="__TODAS__">
                      Todas as Turmas ({restClassOptions.reduce((s, c) => s + c.remaining, 0)} restantes)
                    </option>
                    {restClassOptions.map(c => (
                      <option key={c.classId} value={c.classId}>
                        {c.className} ({c.remaining} restantes)
                      </option>
                    ))}
                  </select>

                  {selectedRestMissingDisciplines.length > 0 && (
                    <div className="p-2 rounded-lg bg-white/90 border border-indigo-200/80 text-[11px] text-indigo-950 space-y-1">
                      <span className="font-black uppercase text-[10px] text-indigo-800 block">
                        {selectedRestClassId === '__TODAS__'
                          ? 'Disciplinas faltantes nas turmas:'
                          : 'Disciplinas faltantes nesta turma:'}
                      </span>
                      <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                        {selectedRestMissingDisciplines.map(m => (
                          <span
                            key={m.discipline}
                            className="px-1.5 py-0.5 rounded bg-indigo-100/80 text-indigo-950 font-bold"
                          >
                            {m.discipline} ({m.missing})
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={handleRunRestDistribution}
                    className="w-full py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
                  >
                    <Play className="w-4 h-4" />
                    <span>Distribuir Demais Disciplinas</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* CARD EM DESTAQUE: Limpeza Seletiva para Redistribuição */}
          <div className="bg-amber-50/80 rounded-2xl border-2 border-amber-300 p-5 shadow-xs space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-black text-amber-950 uppercase tracking-tight">
                    Limpeza Seletiva para Redistribuição
                  </h4>
                  <InfoTooltip
                    title="Limpeza Seletiva"
                    content="Remova apenas uma disciplina específica para redistribuí-la ou limpe todas as aulas atribuíveis preservando horários fixos e células travadas."
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {allPlacedDisciplinesList.length > 0 && (
                  <div className="flex items-center gap-1.5 bg-white border border-amber-300 rounded-xl p-1.5 shadow-2xs">
                    <select
                      value={disciplineToClear}
                      onChange={e => setDisciplineToClear(e.target.value)}
                      className="text-xs font-bold px-2.5 py-1.5 bg-amber-50/50 border border-amber-200 rounded-lg text-slate-800 cursor-pointer"
                    >
                      <option value="">Escolher disciplina para limpar...</option>
                      {allPlacedDisciplinesList.map(d => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!canEdit || !disciplineToClear}
                      onClick={handleClearSingleDiscipline}
                      className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-black cursor-pointer"
                    >
                      Limpar Disciplina
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  disabled={!canEdit}
                  onClick={() => setConfirmClearModal(true)}
                  className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-xs"
                  title="Limpa aulas atribuíveis preservando atividades fixas e células travadas"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Limpar Grade Inteira (Preservar Fixas)</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <Suspense fallback={<TimetableTabFallback />}>
        {/* ===================================================================== */}
        {/* ETAPA 6B: GRADE CURRICULAR SEPARADA POR TURMA (PDF & IMPRESSÃO)       */}
        {/* ===================================================================== */}
        {!isProfessor && activeTab === 'horarios_aoe' && horariosSubView === 'por_turma' && (
          <TimetableByClassTab
            workspace={workspace}
            criteria={criteria}
            classes={activeYearClasses}
            schoolName={effectiveSchool?.name || 'Unidade Escolar'}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
          />
        )}

        {/* ===================================================================== */}
        {/* ETAPA 6C / PROFESSOR & PAAC: GRADE POR PROFESSOR / MEU HORÁRIO        */}
        {/* ===================================================================== */}
        {((isProfessor && activeTab === 'por_professor') ||
          (!isProfessor && activeTab === 'horarios_aoe' && horariosSubView === 'por_professor')) && (
          <TimetableByTeacherTab
            workspace={workspace}
            criteria={criteria}
            classes={activeYearClasses}
            schoolName={effectiveSchool?.name || 'Unidade Escolar'}
            canEdit={canEditMatrix}
            currentUser={currentUser}
            readOnlyOwnTeacher={isProfessor || isGestao}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
            onUpdateWorkspace={(nextWs, msg, undoLabel) =>
              persistWorkspace(nextWs, msg, undoLabel)
            }
            onOpenSubstitutions={subTab => {
              setSubstitutionsInitialSubView(subTab || 'escalar');
              setActiveTab(isProfessor ? 'minhas_substituicoes' : 'substituicoes');
            }}
          />
        )}

        {/* ===================================================================== */}
        {/* ABA 1: MATRIZ CURRICULAR (POR ANO/SÉRIE — AUTOMÁTICO P/ TURMAS)       */}
        {/* ===================================================================== */}
        {!isProfessor && activeTab === 'matriz' && (
          <TimetableCurriculumMatrixTab
            workspace={workspace}
            criteria={criteria}
            classes={activeYearClasses}
            canEditMatrix={canEditMatrix}
            activeAcademicYear={effectiveYear}
            school={effectiveSchool}
            currentUser={currentUser}
            onChangeAcademicYear={handleSelectAcademicYear}
            onUpdateWorkspace={(nextWs, msg, undoLabel) =>
              persistWorkspace(nextWs, msg, undoLabel)
            }
            onOpenTeamTab={canManageTimetable ? () => setActiveTab('equipe') : undefined}
          />
        )}

        {/* ===================================================================== */}
        {/* ETAPA 2: ATRIBUIÇÃO (MATRIZ, PROFESSORES, PAAC E MULTIPLICA)          */}
        {/* ===================================================================== */}
        {activeTab === 'equipe' && canManageTimetable && (
          <TimetableTeamTab
            workspace={workspace}
            classes={activeYearClasses}
            canEdit={canEdit}
            activeAcademicYear={effectiveYear}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
            onUpdateWorkspace={(nextWs, msg, undoLabel) =>
              persistWorkspace(nextWs, msg, undoLabel)
            }
            onOpenMatrixTab={() => setActiveTab('matriz')}
            onOpenCriteriaTab={() => setActiveTab('criterios')}
          />
        )}

        {/* ===================================================================== */}
        {/* ETAPA 3: CRITÉRIOS ANUAIS (LEGISLAÇÃO CADASTRÁVEL POR ANO)            */}
        {/* ===================================================================== */}
        {!isProfessor && activeTab === 'criterios' && (
          <TimetableCriteriaTab
            workspace={workspace}
            criteria={criteria}
            classes={activeYearClasses}
            canEdit={canEdit}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
            onChangeYear={handleChangeCriteriaYear}
            onCreateYear={handleCreateCriteriaYear}
            onSaveCriteria={handleSaveAnnualCriteria}
            onOpenMatrixTab={canManageTimetable ? () => setActiveTab('matriz') : undefined}
          />
        )}

        {/* ===================================================================== */}
        {/* ETAPA 5: CONFLITOS, SUGESTÕES & CONFERÊNCIA DE CARGAS                 */}
        {/* ===================================================================== */}
        {!isProfessor && activeTab === 'auditoria' && (
          <TimetableAuditAndPanels
            mode="audit"
            workspace={workspace}
            criteria={criteria}
            classes={classes}
            canEdit={canEdit}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
            onApplyConflictSuggestion={canEdit ? handleApplyConflictSuggestion : undefined}
            onOpenAttributionTab={canManageTimetable ? () => setActiveTab('equipe') : undefined}
            onOpenStep6={() => {
              setHorariosSubView('grade');
              setActiveTab('horarios_aoe');
            }}
          />
        )}

        {/* ===================================================================== */}
        {/* ETAPA 6D: PAINEL FLUXO AOE                                            */}
        {/* ===================================================================== */}
        {!isProfessor && activeTab === 'horarios_aoe' && horariosSubView === 'paineis' && (
          <TimetableAuditAndPanels
            mode="panels"
            workspace={workspace}
            criteria={criteria}
            classes={classes}
            canEdit={canEdit}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
          />
        )}

        {/* ===================================================================== */}
        {/* ABA OPERACIONAL: CONTROLE DE SUBSTITUIÇÕES PEI (GESTÃO / ADMIN)       */}
        {/* ===================================================================== */}
        {!isProfessor && activeTab === 'substituicoes' && (
          <TimetableSubstitutionsTab
            workspace={workspace}
            classes={classes}
            currentUser={currentUser}
            canEdit={canEdit}
            calendarEvents={storageService.getSchoolCalendar(schoolId, effectiveYear)?.events || []}
            initialSubView={substitutionsInitialSubView}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
            onUpdateWorkspace={(nextWs, msg, undoLabel) =>
              persistWorkspace(nextWs, msg, undoLabel)
            }
            onOpenTeacherGrid={() => {
              setHorariosSubView('por_professor');
              setActiveTab('horarios_aoe');
            }}
          />
        )}

        {/* ===================================================================== */}
        {/* ABA 6B: MINHAS SUBSTITUIÇÕES (DOCENTE)                                */}
        {/* ===================================================================== */}
        {isProfessor && activeTab === 'minhas_substituicoes' && (
          <SubstitutionNotificationModal
            embedded
            isOpen
            currentUser={currentUser}
            classes={classes}
            schoolId={schoolId}
            activeAcademicYear={effectiveYear}
            readOnly={isYearArchived}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
            initialTab="notificacoes"
            lockedTab="notificacoes"
            onWorkspaceUpdated={() => {
              const refreshed = storageService.getTimetableWorkspace(schoolId, effectiveYear);
              setWorkspace({ ...refreshed, activeYear: effectiveYear });
              onRefresh?.();
            }}
          />
        )}

        {/* ===================================================================== */}
        {/* ABA 6C: ROTEIRO DE SUBSTITUIÇÕES (AUSÊNCIA / ATIVIDADES)              */}
        {/* ===================================================================== */}
        {!isProfessor && canManageTimetable && activeTab === 'roteiro_substituicoes' && (
          <SubstitutionNotificationModal
            embedded
            isOpen
            currentUser={currentUser}
            classes={classes}
            schoolId={schoolId}
            activeAcademicYear={effectiveYear}
            readOnly={isYearArchived}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
            initialTab="deixar_atividade"
            lockedTab="deixar_atividade"
            onWorkspaceUpdated={() => {
              const refreshed = storageService.getTimetableWorkspace(schoolId, effectiveYear);
              setWorkspace({ ...refreshed, activeYear: effectiveYear });
              onRefresh?.();
            }}
          />
        )}

        {/* ===================================================================== */}
        {/* ABA 6D: HORÁRIO MULTIPLICA (DOCENTE / PAAC)                           */}
        {/* ===================================================================== */}
        {canSelfEditMultiplica && activeTab === 'horario_multiplica' && (
          <ProfessorMultiplicaModal
            embedded
            currentUser={currentUser}
            activeAcademicYear={effectiveYear}
            readOnly={isYearArchived}
            yearSelectorSlot={renderYearSelector('Ano Letivo')}
            onSaved={summary => {
              const refreshed = storageService.getTimetableWorkspace(schoolId, effectiveYear);
              setWorkspace({ ...refreshed, activeYear: effectiveYear });
              showToast(`Horário Multiplica atualizado: ${summary}`, 'success');
              onRefresh?.();
            }}
          />
        )}
      </Suspense>

      {/* MODAL DE AJUSTE MANUAL DE CÉLULA */}
      {editingSlot && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-black text-slate-900">
                  Ajuste Manual de Horário
                </h3>
                <p className="text-[11px] text-slate-500">
                  {editingSlot.cls.name} •{' '}
                  {WEEKDAYS.find(w => w.id === editingSlot.dayOfWeek)?.label} —{' '}
                  {editingSlot.period.label} ({editingSlot.period.start}–{editingSlot.period.end})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSlot(null)}
                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Alternar entre Aula Docente ou Horário Fixo PEI */}
            <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => setEditingSlot({ ...editingSlot, mode: 'aula' })}
                className={`py-1.5 text-xs font-bold rounded-lg cursor-pointer ${
                  editingSlot.mode === 'aula'
                    ? 'bg-white text-indigo-700 shadow-2xs'
                    : 'text-slate-600'
                }`}
              >
                Aula / Professor
              </button>
              <button
                type="button"
                onClick={() => setEditingSlot({ ...editingSlot, mode: 'fixa' })}
                className={`py-1.5 text-xs font-bold rounded-lg cursor-pointer ${
                  editingSlot.mode === 'fixa'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600'
                }`}
              >
                Horário Fixo PEI
              </button>
            </div>

            {editingSlotWarnings.length > 0 && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-[11px] space-y-1">
                {editingSlotWarnings.map((w, idx) => (
                  <p key={idx} className="font-semibold flex items-start gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </p>
                ))}
              </div>
            )}

            <form onSubmit={handleSaveManualCell} className="space-y-3">
              {editingSlot.mode === 'fixa' ? (
                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">
                    Rótulo Fixo Preservado (PEI)
                  </label>
                  <select
                    value={editingSlot.fixedLabel}
                    onChange={e =>
                      setEditingSlot({ ...editingSlot, fixedLabel: e.target.value })
                    }
                    className="w-full px-3 py-2 text-xs font-bold border border-slate-200 rounded-lg bg-slate-50"
                  >
                    {(criteria.preservedFixedTerms || []).map(term => (
                      <option key={term} value={term}>
                        {term}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <>
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 block mb-1">
                      Professor(a)
                    </label>
                    <input
                      type="text"
                      list="manual-teachers-list"
                      value={editingSlot.teacherName}
                      onChange={e =>
                        setEditingSlot({ ...editingSlot, teacherName: e.target.value })
                      }
                      placeholder="Nome do professor"
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                    <datalist id="manual-teachers-list">
                      {workspace.teachers.map(t => (
                        <option key={t.id} value={t.name} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 block mb-1">
                      Disciplina
                    </label>
                    <input
                      type="text"
                      list="manual-disciplines-list"
                      value={editingSlot.discipline}
                      onChange={e =>
                        setEditingSlot({ ...editingSlot, discipline: e.target.value })
                      }
                      placeholder="Selecione da matriz ou digite a disciplina..."
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                    <datalist id="manual-disciplines-list">
                      {catalogDisciplines.map(d => (
                        <option key={d} value={d} />
                      ))}
                    </datalist>
                  </div>

                  <div className="flex flex-col gap-2 pt-1">
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editingSlot.locked}
                        onChange={e =>
                          setEditingSlot({ ...editingSlot, locked: e.target.checked })
                        }
                      />
                      <span>Travar célula (proteger contra limpeza e redistribuição automática)</span>
                    </label>

                    <label className="flex items-center gap-2 text-xs font-semibold text-sky-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editingSlot.hasPlatform}
                        onChange={e =>
                          setEditingSlot({ ...editingSlot, hasPlatform: e.target.checked })
                        }
                      />
                      <span>Aula com Plataforma Digital (ativa trava no Agendamento de Equipamentos)</span>
                    </label>
                  </div>
                </>
              )}

              <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleClearManualCell}
                  className="px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold cursor-pointer"
                >
                  Limpar Célula
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingSlot(null)}
                    className="px-3 py-2 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer shadow-xs"
                  >
                    Salvar Horário
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL DE CONFIRMAÇÃO DE LIMPEZA SELETIVA */}
      {confirmClearModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-black text-slate-900 text-center">
              Limpar Grade Atribuível?
            </h3>
            <p className="text-xs text-slate-600 text-center leading-relaxed">
              Esta ação limpará apenas as aulas distribuídas na grade, <strong>preservando integralmente</strong> todos os horários fixos institucionais PEI (Tutoria, Clube Juvenil / ATPCG e intervalos) e células travadas manualmente.
            </p>
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmClearModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmClearAttributable}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Sim, Limpar Atribuíveis
              </button>
            </div>
          </div>
        </div>
      )}
      {/* MODAL DE CONFIRMAÇÃO DE PUBLICAÇÃO OFICIAL DA GRADE (ETAPA 6) */}
      {confirmPublishModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h3 className="text-base font-black text-slate-900 text-center">
              Confirmar Grade Oficial com Pendências?
            </h3>
            <p className="text-xs text-slate-600 text-center leading-relaxed">
              Você pode confirmar a grade mesmo mantendo ajustes manuais ou vagas aguardando docente. Confira o resumo atual:
            </p>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
              {conflictAudit.criticalCount > 0 && (
                <div className="flex items-center justify-between text-rose-700 font-bold">
                  <span>Conflitos críticos (choque/ATPCA/Master):</span>
                  <span>{conflictAudit.criticalCount}</span>
                </div>
              )}
              {matrixAudit.totalPending > 0 && (
                <div className="flex items-center justify-between text-amber-800 font-bold">
                  <span>Aulas pendentes em relação à Matriz:</span>
                  <span>{matrixAudit.totalPending}</span>
                </div>
              )}
              {conflictAudit.awaitingTeacherCount > 0 && (
                <div className="flex items-center justify-between text-sky-800 font-bold">
                  <span>Aulas alocadas aguardando docente:</span>
                  <span>{conflictAudit.awaitingTeacherCount}</span>
                </div>
              )}
            </div>
            <p className="text-[11px] text-slate-500 text-center">
              Ao confirmar, o Fluxo AOE (Frequência Diária), Por Turma e Meu Horário serão atualizados imediatamente e um protocolo será gravado na auditoria.
            </p>
            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setConfirmPublishModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Voltar e Revisar
              </button>
              <button
                type="button"
                onClick={executeConfirmOfficialTimetable}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer"
              >
                Confirmar e Ativar Grade
              </button>
            </div>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        {/* MODAL DE IMPORTAÇÃO DE HORÁRIO (PDF / EXCEL) */}
        {showImportModal && canEdit && (
          <TimetableImportModal
            workspace={workspace}
            criteria={criteria}
            classes={classes}
            onClose={() => setShowImportModal(false)}
            onConfirmImport={(nextWs, msg) => {
              persistWorkspace(nextWs, msg);
              setHorariosSubView('grade');
              setActiveTab('horarios_aoe');
            }}
          />
        )}
      </Suspense>
    </div>
  );
};
