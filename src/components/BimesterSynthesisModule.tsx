import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Columns3,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  Gavel,
  HeartHandshake,
  ListChecks,
  Lock,
  MessageSquareText,
  MoreHorizontal,
  Plus,
  RotateCcw,
  ScrollText,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Table2,
  Trash2,
  Unlock,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { InfoTooltip } from './InfoTooltip';
import {
  AttendanceRecord,
  BimesterDisciplineMeta,
  BimesterGradeCell,
  BimesterId,
  BimesterStudentCouncilNote,
  BimesterSynthesisSheet,
  CouncilGradeAdjustment,
  EducacaoEspecialPlano,
  SchoolCalendarConfig,
  SchoolClass,
  Student,
  SynthesisAreaGroup,
  TimetableWorkspace,
  TutoriaRegistro,
  UserSession,
  canViewConfidentialTutoria,
  canManageEducacaoEspecial,
} from '../types';
import {
  buildSynthesisSheetId,
  sinteseFirestoreService,
} from '../lib/sinteseFirestoreService';
import { tutoriaFirestoreService } from '../lib/tutoriaFirestoreService';
import { educacaoEspecialFirestoreService } from '../lib/educacaoEspecialFirestoreService';
import { storageService } from '../data/storageService';
import { deduplicateAttendanceRecords, firestoreService } from '../lib/firestoreService';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import { matchesAcademicYear } from '../lib/academicYearState';
import { registrarAuditoria } from '../lib/auditService';
import { GESTAO_ADMIN_ROLES, publishSchoolNotification } from '../lib/notificationService';
import {
  abbreviateDisciplineName,
  AREA_ORDER,
  AREA_STYLES,
  BIMESTER_LABELS,
  BIMESTER_SHORT,
  computeDisciplineStats,
  computeStudentAoeBimesterAttendance,
  computeStudentBimesterSummary,
  computeTotalAulasDadas,
  COUNCIL_REFERRAL_OPTIONS,
  estimateBimesterSchoolDays,
  exportClassSynthesisExcel,
  exportClassSynthesisPdf,
  exportCouncilMinutesPdf,
  exportFullSchoolSynthesisExcel,
  exportSedMirrorExcel,
  exportStudentBoletimPdf,
  formatGradeDisplay,
  formatNumberBr,
  getGradeVisualTier,
  groupDisciplinesByArea,
  inferDisciplineArea,
  normalizeDisciplineKey,
  parseAbsenceInt,
  ParsedExcelSheetPreview,
  parseExcelWorkbookForSynthesis,
  parseGradeInput,
  resolveBimesterDateRange,
  resolveClassDisciplines,
  resolveEffectiveGrade,
  SPECIAL_GRADE_CODES,
  StudentAoeBimesterAttendance,
  validateGradeInput,
} from '../utils/sinteseUtils';
import { analyzeTeacherTeamProfile } from '../utils/planningUtils';
import { normalizeTeacherKey } from '../utils/timetableEngine';
import {
  ArchivedYearReadOnlyBanner,
  GlobalAcademicYearSelector,
  useAcademicYear,
} from '../contexts/AcademicYearContext';

interface BimesterSynthesisModuleProps {
  schoolId: string;
  schoolName: string;
  currentUser: UserSession;
  classes: SchoolClass[];
  students: Student[];
  workspace: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  activeAcademicYear?: number;
  resetToHubKey?: number;
}

type MainViewTab = 'planilha' | 'conselho' | 'consolidado' | 'importar_exportar';
type ConsolidadoMode = 'disciplina' | 'boletim';
type CellFieldType = 'nota' | 'falta' | 'ac';

const ALL_BIMESTERS: BimesterId[] = ['1B', '2B', '3B', '4B'];

function detectCurrentBimester(calendar?: SchoolCalendarConfig | null): BimesterId {
  const today = new Date().toISOString().slice(0, 10);
  if (calendar?.bimesters?.length) {
    const found = calendar.bimesters.find(b => b.startDate && b.endDate && today >= b.startDate && today <= b.endDate);
    if (found) return found.id;
  }
  const m = new Date().getMonth() + 1;
  if (m <= 4) return '1B';
  if (m <= 7) return '2B';
  if (m <= 10) return '3B';
  return '4B';
}

export const BimesterSynthesisModule: React.FC<BimesterSynthesisModuleProps> = ({
  schoolId,
  schoolName,
  currentUser,
  classes,
  students,
  workspace,
  calendar,
  activeAcademicYear,
  resetToHubKey,
}) => {
  const { activeYear: globalActiveYear, setActiveYear: setGlobalActiveYear, isArchived } = useAcademicYear();
  const isGestaoOrAdmin =
    currentUser.role === 'gestao_paac' ||
    currentUser.role === 'admin' ||
    currentUser.role === 'admin_escola' ||
    currentUser.role === 'super_admin' ||
    currentUser.isUniversal === true;
  const isProfessor = currentUser.role === 'professor';

  const defaultYear = globalActiveYear || activeAcademicYear || calendar?.year || workspace?.activeYear || new Date().getFullYear();

  const [sheets, setSheets] = useState<BimesterSynthesisSheet[]>(() =>
    sinteseFirestoreService.getCachedSheets(schoolId)
  );
  const [activeTab, setActiveTab] = useState<MainViewTab>('planilha');
  const [selectedYear, setSelectedYear] = useState<number>(defaultYear);
  useEffect(() => {
    const syncedYear = globalActiveYear || activeAcademicYear;
    if (syncedYear) {
      setSelectedYear(syncedYear);
    }
  }, [globalActiveYear, activeAcademicYear]);
  const [selectedBimester, setSelectedBimester] = useState<BimesterId>(() => detectCurrentBimester(calendar));
  const [selectedClassId, setSelectedClassId] = useState<string>('');
  const [professorScope, setProfessorScope] = useState<'minhas' | 'completa'>(isProfessor ? 'minhas' : 'completa');
  const [showSubCols, setShowSubCols] = useState<boolean>(true); // Modelo oficial: Nota | Falta | AC
  const [studentSearch, setStudentSearch] = useState('');
  const [showOnlyRedStudents, setShowOnlyRedStudents] = useState(false);

  // Estado de edição inline & salvamento
  const [draftCells, setDraftCells] = useState<Record<string, string>>({});
  const [draftAulasDadas, setDraftAulasDadas] = useState<Record<string, string>>({});
  const [draftCompensadas, setDraftCompensadas] = useState<Record<string, string>>({});
  const [savingStatus, setSavingStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [toastMessage, setToastMessage] = useState<{ text: string; tone: 'ok' | 'warn' | 'err' } | null>(null);
  const cellRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const compRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Frequência AOE sincronizada (compatível com Modo Simulação e seletor 2026/2027)
  const [aoeAttendanceRecords, setAoeAttendanceRecords] = useState<AttendanceRecord[]>(() =>
    deduplicateAttendanceRecords(storageService.getAttendanceRecords(undefined, undefined, schoolId))
  );
  const [tutoriaRegistros, setTutoriaRegistros] = useState<TutoriaRegistro[]>([]);

  // Painel Radar Pré-Conselho (topo da turma)
  const [radarExpanded, setRadarExpanded] = useState<boolean>(true);
  const [radarFilter, setRadarFilter] = useState<'todos' | 'notas' | 'frequencia' | 'dua'>('todos');
  const [quickParecerDrafts, setQuickParecerDrafts] = useState<Record<string, string>>({});
  const [savingQuickStudentId, setSavingQuickStudentId] = useState<string | null>(null);

  // Modais
  const [pasteModalDisc, setPasteModalDisc] = useState<BimesterDisciplineMeta | null>(null);
  const [pasteRawText, setPasteRawText] = useState('');
  const [isApplyingPaste, setIsApplyingPaste] = useState(false);

  const [councilModalStudent, setCouncilModalStudent] = useState<Student | null>(null);
  const [councilReferrals, setCouncilReferrals] = useState<string[]>([]);
  const [councilObs, setCouncilObs] = useState('');
  const [councilMetas, setCouncilMetas] = useState('');
  const [isSavingCouncil, setIsSavingCouncil] = useState(false);

  // Modal: Conselho de Classe ao Vivo (Ajuste/Arredondamento sem sobrescrever nota original)
  const [councilAdjTarget, setCouncilAdjTarget] = useState<{
    student: Student;
    discipline: BimesterDisciplineMeta;
  } | null>(null);
  const [councilAdjGradeInput, setCouncilAdjGradeInput] = useState('');
  const [councilAdjJustificativa, setCouncilAdjJustificativa] = useState('');
  const [isSavingCouncilAdj, setIsSavingCouncilAdj] = useState(false);

  // Modal: Espelho de Digitação SED
  const [isSedMirrorOpen, setIsSedMirrorOpen] = useState(false);
  const [sedMirrorDiscKey, setSedMirrorDiscKey] = useState<string>('all');
  const [sedIncludeTransferred, setSedIncludeTransferred] = useState<boolean>(true);
  const [sedCheckedRows, setSedCheckedRows] = useState<Record<string, boolean>>({});

  // Modal: Gerador Oficial da Ata do Conselho de Classe e Série (PDF)
  const [isAtaModalOpen, setIsAtaModalOpen] = useState(false);
  const [ataMeetingDate, setAtaMeetingDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [ataDirectorName, setAtaDirectorName] = useState('');
  const [ataViceDirectorName, setAtaViceDirectorName] = useState('');
  const [ataPaacName, setAtaPaacName] = useState(() =>
    currentUser.role === 'gestao_paac' ? currentUser.name : ''
  );
  const [ataGeneralNotes, setAtaGeneralNotes] = useState('');

  const [isAddDiscOpen, setIsAddDiscOpen] = useState(false);
  const [newDiscName, setNewDiscName] = useState('');
  const [newDiscArea, setNewDiscArea] = useState<SynthesisAreaGroup>('Linguagens');
  const [newDiscTeacher, setNewDiscTeacher] = useState('');
  const [newDiscAulasDadas, setNewDiscAulasDadas] = useState('');

  // Consolidado Anual
  const [consolidadoMode, setConsolidadoMode] = useState<ConsolidadoMode>('disciplina');
  const [consolidadoDiscKey, setConsolidadoDiscKey] = useState<string>('');
  const [consolidadoStudentId, setConsolidadoStudentId] = useState<string>('');

  // Painel do Conselho filtros
  const [councilPriorityFilter, setCouncilPriorityFilter] = useState<'critico' | 'todos_vermelha' | 'baixa_freq'>('critico');
  const [councilClassFilter, setCouncilClassFilter] = useState<string>('all');

  // Importador local de Excel (.xlsx / .csv)
  const [importPreviews, setImportPreviews] = useState<ParsedExcelSheetPreview[]>([]);
  const [importFileName, setImportFileName] = useState<string>('');
  const [importSelectedMap, setImportSelectedMap] = useState<Record<string, { enabled: boolean; targetClassId: string }>>({});
  const [isParsingExcel, setIsParsingExcel] = useState(false);
  const [isImportingExcel, setIsImportingExcel] = useState(false);
  const [showSheetMoreActions, setShowSheetMoreActions] = useState(false);

  const showToast = (text: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
    setToastMessage({ text, tone });
    window.setTimeout(() => {
      setToastMessage(prev => (prev?.text === text ? null : prev));
    }, 3600);
  };

  useEffect(() => {
    if (resetToHubKey && resetToHubKey > 0) {
      setActiveTab('planilha');
    }
  }, [resetToHubKey]);

  const canViewConfidentialPaee = useMemo(
    () => canManageEducacaoEspecial(currentUser),
    [currentUser]
  );

  const [paeePlanos, setPaeePlanos] = useState<EducacaoEspecialPlano[]>(() =>
    educacaoEspecialFirestoreService.getCachedPlanos(
      schoolId,
      selectedYear,
      canManageEducacaoEspecial(currentUser)
    )
  );

  // Assinatura em tempo real do Firestore (Síntese + Tutoria PEI + Educação Especial) + sincronia da Frequência AOE
  useEffect(() => {
    const unsub = sinteseFirestoreService.subscribeSheets(schoolId, setSheets);
    const unsubTutoria = tutoriaFirestoreService.subscribeRegistros(
      schoolId,
      setTutoriaRegistros,
      selectedYear
    );
    const unsubPaee = educacaoEspecialFirestoreService.subscribePlanos(
      schoolId,
      selectedYear,
      setPaeePlanos,
      canViewConfidentialPaee
    );
    return () => {
      unsub();
      unsubTutoria();
      unsubPaee();
    };
  }, [schoolId, selectedYear, canViewConfidentialPaee]);

  const paeeByStudentId = useMemo(() => {
    const map = new Map<string, EducacaoEspecialPlano>();
    paeePlanos.forEach(p => {
      if (p.status !== 'concluido') map.set(p.studentId, p);
    });
    return map;
  }, [paeePlanos]);

  useEffect(() => {
    let active = true;
    const refreshFromLocal = () => {
      if (!active) return;
      setAoeAttendanceRecords(
        deduplicateAttendanceRecords(storageService.getAttendanceRecords(undefined, undefined, schoolId))
      );
    };

    refreshFromLocal();

    // Em modo real (nunca em Modo Simulação), busca chamadas AOE recentes sem bloquear a tela
    if (!isDemoModeActive() && (typeof navigator === 'undefined' || navigator.onLine)) {
      firestoreService
        .getAttendanceRecords(undefined, schoolId, false)
        .then(() => {
          if (active && !isDemoModeActive()) {
            refreshFromLocal();
          }
        })
        .catch(() => {
          // Mantém dados do cache local
        });
    }

    const handleSynced = () => refreshFromLocal();
    window.addEventListener('sigaescola-data-synced', handleSynced);
    return () => {
      active = false;
      window.removeEventListener('sigaescola-data-synced', handleSynced);
    };
  }, [schoolId, selectedYear]);

  // Análise das atribuições do professor logado na aba Equipe (Grade Curricular)
  const teacherAnalysis = useMemo(
    () =>
      analyzeTeacherTeamProfile({
        workspace,
        classes,
        curricula: [],
        user: currentUser,
      }),
    [workspace, classes, currentUser]
  );

  const myAssignedClassIds = useMemo(() => {
    const set = new Set<string>();
    for (const a of teacherAnalysis.assignments) {
      if (a.classId) set.add(a.classId);
    }
    return set;
  }, [teacherAnalysis]);

  const myAssignedDiscKeysByClass = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const a of teacherAnalysis.assignments) {
      if (!a.classId) continue;
      if (!map.has(a.classId)) map.set(a.classId, new Set());
      map.get(a.classId)!.add(normalizeDisciplineKey(a.discipline));
    }
    return map;
  }, [teacherAnalysis]);

  const sortedClasses = useMemo(
    () => [...classes].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true })),
    [classes]
  );

  const myClasses = useMemo(
    () => sortedClasses.filter(c => myAssignedClassIds.has(c.id)),
    [sortedClasses, myAssignedClassIds]
  );

  const otherClasses = useMemo(
    () => sortedClasses.filter(c => !myAssignedClassIds.has(c.id)),
    [sortedClasses, myAssignedClassIds]
  );

  // Seleciona automaticamente a primeira turma atribuída ao professor (ou a primeira turma da escola)
  useEffect(() => {
    if (selectedClassId && classes.some(c => c.id === selectedClassId)) return;
    if (myClasses.length > 0) {
      setSelectedClassId(myClasses[0].id);
    } else if (sortedClasses.length > 0) {
      setSelectedClassId(sortedClasses[0].id);
    }
  }, [classes, myClasses, sortedClasses, selectedClassId]);

  const activeClass = useMemo(
    () => classes.find(c => c.id === selectedClassId) || sortedClasses[0] || null,
    [classes, selectedClassId, sortedClasses]
  );

  // Mapa rápido de planilhas do ano + bimestre atual por classId
  const sheetsForActiveBimester = useMemo(() => {
    const map = new Map<string, BimesterSynthesisSheet>();
    for (const s of sheets) {
      if (matchesAcademicYear(s.anoLetivo, selectedYear) && s.bimestre === selectedBimester) {
        map.set(s.classId, s);
      }
    }
    return map;
  }, [sheets, selectedYear, selectedBimester]);

  const activeSheet = useMemo(
    () => (activeClass ? sheetsForActiveBimester.get(activeClass.id) || null : null),
    [activeClass, sheetsForActiveBimester]
  );

  const activeMediaCorte = activeSheet?.mediaCorte ?? 5;

  const activeClassDisciplines = useMemo(() => {
    if (!activeClass) return [];
    return resolveClassDisciplines(activeClass, workspace, activeSheet);
  }, [activeClass, workspace, activeSheet]);

  const canEditDiscipline = (disc: BimesterDisciplineMeta): boolean => {
    if (isArchived) return false;
    // Quando a Síntese estiver fechada para o Conselho, bloqueia edições diretas dos professores
    if (activeSheet?.fechado && !isGestaoOrAdmin) return false;
    if (isGestaoOrAdmin) return true;
    if (!isProfessor) return false;
    if (activeClass) {
      const assignedKeys = myAssignedDiscKeysByClass.get(activeClass.id);
      if (assignedKeys && assignedKeys.has(disc.key)) return true;
    }
    if (disc.professorNome) {
      const profKey = normalizeTeacherKey(disc.professorNome);
      if (teacherAnalysis.matchedNameKeys.has(profKey)) return true;
      // Se o componente possui outro docente explicitamente atribuído, bloqueia edição
      return false;
    }
    // Permite fallback apenas se a escola ainda não possui nenhuma atribuição cadastrada na grade/equipe
    const hasAnyWorkspaceAssignment = Boolean(
      (workspace?.matrix && workspace.matrix.length > 0) ||
      (workspace?.cells && workspace.cells.length > 0)
    );
    if (!hasAnyWorkspaceAssignment && teacherAnalysis.assignments.length === 0) return true;
    return false;
  };

  const canEditCompensadas = !isArchived && (isGestaoOrAdmin || currentUser.role === 'aoe');
  const isCouncilDeliberationUnlocked = Boolean(activeSheet?.fechado);
  const isCouncilLiveMode = Boolean(activeSheet?.fechado && isGestaoOrAdmin && !isArchived);
  const canEditCouncilParecer = !isArchived && (isGestaoOrAdmin || (isCouncilDeliberationUnlocked && isProfessor));

  const visibleDisciplines = useMemo(() => {
    if (!isProfessor || professorScope === 'completa') return activeClassDisciplines;
    const mine = activeClassDisciplines.filter(d => canEditDiscipline(d));
    return mine.length > 0 ? mine : activeClassDisciplines;
  }, [activeClassDisciplines, isProfessor, professorScope, activeClass, myAssignedDiscKeysByClass, teacherAnalysis, activeSheet]);

  const visibleAreaGroups = useMemo(
    () => groupDisciplinesByArea(visibleDisciplines),
    [visibleDisciplines]
  );

  // Todos os estudantes da turma ordenados alfabeticamente para preservar o Nº real da chamada (1..N)
  const classStudentsAll = useMemo(() => {
    if (!activeClass) return [];
    return students
      .filter(s => s.classId === activeClass.id)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [students, activeClass]);

  const rollNumberMap = useMemo(() => {
    const map = new Map<string, number>();
    classStudentsAll.forEach((s, idx) => map.set(s.id, idx + 1));
    return map;
  }, [classStudentsAll]);

  const activeStudentsInClass = useMemo(
    () => classStudentsAll.filter(s => s.status !== 'transferido'),
    [classStudentsAll]
  );

  const transferredStudentsInClass = useMemo(
    () => classStudentsAll.filter(s => s.status === 'transferido'),
    [classStudentsAll]
  );

  const filteredActiveStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return activeStudentsInClass.filter(stu => {
      if (q) {
        const hitName = stu.name.toLowerCase().includes(q);
        const hitRa = (stu.ra || '').toLowerCase().includes(q);
        if (!hitName && !hitRa) return false;
      }
      if (showOnlyRedStudents) {
        const summary = computeStudentBimesterSummary(stu, activeSheet, activeClassDisciplines, activeMediaCorte);
        if (summary.vermelhasCount === 0) return false;
      }
      return true;
    });
  }, [activeStudentsInClass, studentSearch, showOnlyRedStudents, activeSheet, activeClassDisciplines, activeMediaCorte]);

  // Limpa drafts ao trocar turma/bimestre/ano
  useEffect(() => {
    setDraftCells({});
    setDraftAulasDadas({});
    setDraftCompensadas({});
    setQuickParecerDrafts({});
  }, [selectedClassId, selectedBimester, selectedYear]);

  // Cruzamento de frequência AOE no bimestre selecionado
  const bimesterDateRange = useMemo(
    () => resolveBimesterDateRange(selectedYear, selectedBimester, calendar),
    [selectedYear, selectedBimester, calendar]
  );

  const estimatedBimesterDays = useMemo(
    () => estimateBimesterSchoolDays(bimesterDateRange.startDate, bimesterDateRange.endDate),
    [bimesterDateRange]
  );

  const aoeAttendanceByStudentId = useMemo(() => {
    const map = new Map<string, StudentAoeBimesterAttendance>();
    if (!activeClass) return map;

    const studentIdsInClass = new Set(activeStudentsInClass.map(s => s.id));
    const recordsByStudent = new Map<string, AttendanceRecord[]>();
    const classDates = new Set<string>();

    for (const rec of aoeAttendanceRecords) {
      if (!rec.date) continue;
      if (rec.date < bimesterDateRange.startDate || rec.date > bimesterDateRange.endDate) continue;
      const belongsToClass = rec.classId === activeClass.id || studentIdsInClass.has(rec.studentId);
      if (!belongsToClass) continue;
      classDates.add(rec.date);
      if (studentIdsInClass.has(rec.studentId)) {
        const list = recordsByStudent.get(rec.studentId) || [];
        list.push(rec);
        recordsByStudent.set(rec.studentId, list);
      }
    }

    for (const stu of activeStudentsInClass) {
      const councilNote = activeSheet?.conselhoNotas?.[stu.id];
      map.set(
        stu.id,
        computeStudentAoeBimesterAttendance({
          student: stu,
          records: recordsByStudent.get(stu.id) || [],
          classDistinctDaysCount: classDates.size,
          estimatedSchoolDays: estimatedBimesterDays,
          faltasCompensadas: councilNote?.faltasCompensadas ?? 0,
        })
      );
    }

    return map;
  }, [
    activeClass,
    activeStudentsInClass,
    aoeAttendanceRecords,
    bimesterDateRange,
    estimatedBimesterDays,
    activeSheet,
  ]);

  const buildBaseSheetForClass = (cls: SchoolClass, existing?: BimesterSynthesisSheet | null): BimesterSynthesisSheet => {
    const now = new Date().toISOString();
    const disciplines = resolveClassDisciplines(cls, workspace, existing);
    return {
      id: existing?.id || buildSynthesisSheetId(selectedYear, selectedBimester, cls.id),
      schoolId,
      anoLetivo: selectedYear,
      bimestre: selectedBimester,
      classId: cls.id,
      className: cls.name,
      gradeSeries: cls.grade || existing?.gradeSeries || '',
      mediaCorte: existing?.mediaCorte ?? 5,
      fechado: existing?.fechado ?? false,
      fechadoPor: existing?.fechadoPor,
      fechadoEm: existing?.fechadoEm,
      disciplinas: disciplines,
      notas: existing?.notas || {},
      conselhoNotas: existing?.conselhoNotas || {},
      atualizadoPor: currentUser.name,
      criadoEm: existing?.criadoEm || now,
      atualizadoEm: now,
    };
  };

  // Salva Nota, Falta ou AC de uma célula específica de forma atômica no Firestore
  const commitCellField = async (
    studentId: string,
    discKey: string,
    field: CellFieldType,
    rawValue: string
  ) => {
    if (!activeClass || isArchived) return;
    const draftKey = `${studentId}|${discKey}|${field}`;
    const existingCell = activeSheet?.notas?.[studentId]?.[discKey] || null;
    const now = new Date().toISOString();

    setDraftCells(prev => {
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });

    let updatedCell: BimesterGradeCell;
    if (field === 'nota') {
      const validation = validateGradeInput(rawValue);
      if (!validation.valid) {
        showToast(validation.error || 'Informe uma nota válida entre 0 e 10.', 'warn');
        return;
      }
      updatedCell = parseGradeInput(rawValue, currentUser.name, existingCell);
      if (updatedCell.valor === (existingCell?.valor || '')) return;
    } else if (field === 'falta') {
      const parsedInt = parseAbsenceInt(rawValue);
      if (parsedInt === (existingCell?.faltas ?? null)) return;
      updatedCell = {
        valor: existingCell?.valor || '',
        notaNumerica: existingCell?.notaNumerica ?? null,
        codigoEspecial: existingCell?.codigoEspecial ?? null,
        faltas: parsedInt,
        ac: existingCell?.ac ?? null,
        recuperacao: existingCell?.recuperacao,
        atualizadoPor: currentUser.name,
        atualizadoEm: now,
      };
    } else {
      const parsedInt = parseAbsenceInt(rawValue);
      if (parsedInt === (existingCell?.ac ?? null)) return;
      updatedCell = {
        valor: existingCell?.valor || '',
        notaNumerica: existingCell?.notaNumerica ?? null,
        codigoEspecial: existingCell?.codigoEspecial ?? null,
        faltas: existingCell?.faltas ?? null,
        ac: parsedInt,
        recuperacao: existingCell?.recuperacao,
        atualizadoPor: currentUser.name,
        atualizadoEm: now,
      };
    }

    const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
    setSavingStatus('saving');
    try {
      await sinteseFirestoreService.patchGradeCells(
        schoolId,
        baseSheet,
        { [studentId]: { [discKey]: updatedCell } },
        currentUser.name,
        activeClassDisciplines
      );
      setSavingStatus('saved');
      window.setTimeout(() => setSavingStatus(prev => (prev === 'saved' ? 'idle' : prev)), 1800);
    } catch {
      setSavingStatus('error');
      showToast('Não foi possível salvar na nuvem. Verifique sua conexão.', 'err');
    }
  };

  // Salva "Aulas Dadas" no rodapé oficial de uma disciplina
  const commitAulasDadas = async (disc: BimesterDisciplineMeta, rawValue: string) => {
    if (!activeClass || !canEditDiscipline(disc)) return;
    const parsed = parseAbsenceInt(rawValue);
    setDraftAulasDadas(prev => {
      const next = { ...prev };
      delete next[disc.key];
      return next;
    });
    if (parsed === (disc.aulasDadas ?? null)) return;

    const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
    const updatedDisciplines = activeClassDisciplines.map(d =>
      d.key === disc.key ? { ...d, aulasDadas: parsed } : d
    );
    setSavingStatus('saving');
    try {
      await sinteseFirestoreService.saveSheet(schoolId, {
        ...baseSheet,
        disciplinas: updatedDisciplines,
        atualizadoPor: currentUser.name,
      });
      setSavingStatus('saved');
      window.setTimeout(() => setSavingStatus(prev => (prev === 'saved' ? 'idle' : prev)), 1800);
    } catch {
      setSavingStatus('error');
      showToast('Erro ao atualizar Aulas Dadas.', 'err');
    }
  };

  // Salva "Faltas Compensadas" da coluna Frequência no Bimestre (AOE) dentro de conselhoNotas[studentId]
  const commitFaltasCompensadas = async (stu: Student, rawValue: string) => {
    if (!activeClass || !canEditCompensadas) return;
    const trimmed = String(rawValue ?? '').trim();
    setDraftCompensadas(prev => {
      const next = { ...prev };
      delete next[stu.id];
      return next;
    });

    const parsed = trimmed === '' ? 0 : parseAbsenceInt(trimmed);
    if (parsed === null) {
      showToast('Informe um número inteiro (0 ou maior) para Faltas Compensadas.', 'warn');
      return;
    }

    const existingNote = activeSheet?.conselhoNotas?.[stu.id];
    const currentVal = existingNote?.faltasCompensadas ?? 0;
    if (parsed === currentVal) return;

    const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
    const summary = computeStudentBimesterSummary(stu, activeSheet, activeClassDisciplines, activeMediaCorte);
    const nextNote: BimesterStudentCouncilNote = {
      ...existingNote,
      situacao: existingNote?.situacao || (summary.situacao === 'pendente' ? 'satisfatorio' : summary.situacao),
      encaminhamentos: existingNote?.encaminhamentos || [],
      observacao: existingNote?.observacao || '',
      faltasCompensadas: parsed,
    };

    setSavingStatus('saving');
    try {
      await sinteseFirestoreService.patchStudentCouncilNote(
        schoolId,
        baseSheet,
        stu.id,
        nextNote,
        currentUser.name
      );
      setSavingStatus('saved');
      window.setTimeout(() => setSavingStatus(prev => (prev === 'saved' ? 'idle' : prev)), 1800);
    } catch {
      setSavingStatus('error');
      showToast('Não foi possível salvar Faltas Compensadas.', 'err');
    }
  };

  // Navegação estilo planilha (Enter / Setas entre Nota, Falta e AC, pulando células bloqueadas)
  const handleCellKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIdx: number,
    colIdx: number,
    studentId: string,
    discKey: string,
    field: CellFieldType
  ) => {
    const fieldSeq: CellFieldType[] = showSubCols ? ['nota', 'falta', 'ac'] : ['nota'];
    const fIdx = fieldSeq.indexOf(field);
    const inputEl = e.currentTarget;
    const isAllSelected =
      inputEl.value.length > 0 &&
      inputEl.selectionStart === 0 &&
      inputEl.selectionEnd === inputEl.value.length;

    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      void commitCellField(studentId, discKey, field, inputEl.value);
      const nextRow = filteredActiveStudents[rowIdx + 1];
      if (nextRow) {
        const el = cellRefs.current[`${nextRow.id}|${discKey}|${field}`];
        el?.focus();
        el?.select();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      void commitCellField(studentId, discKey, field, inputEl.value);
      const prevRow = filteredActiveStudents[rowIdx - 1];
      if (prevRow) {
        const el = cellRefs.current[`${prevRow.id}|${discKey}|${field}`];
        el?.focus();
        el?.select();
      }
    } else if (
      e.key === 'ArrowRight' &&
      (isAllSelected || inputEl.selectionStart === inputEl.value.length)
    ) {
      e.preventDefault();
      void commitCellField(studentId, discKey, field, inputEl.value);
      if (fIdx < fieldSeq.length - 1) {
        const el = cellRefs.current[`${studentId}|${discKey}|${fieldSeq[fIdx + 1]}`];
        el?.focus();
        el?.select();
      } else {
        for (let nextCol = colIdx + 1; nextCol < visibleDisciplines.length; nextCol++) {
          const nextDisc = visibleDisciplines[nextCol];
          const el = cellRefs.current[`${studentId}|${nextDisc.key}|nota`];
          if (el) {
            el.focus();
            el.select();
            break;
          }
        }
      }
    } else if (e.key === 'ArrowLeft' && (isAllSelected || inputEl.selectionStart === 0)) {
      e.preventDefault();
      void commitCellField(studentId, discKey, field, inputEl.value);
      if (fIdx > 0) {
        const el = cellRefs.current[`${studentId}|${discKey}|${fieldSeq[fIdx - 1]}`];
        el?.focus();
        el?.select();
      } else {
        const lastField = fieldSeq[fieldSeq.length - 1];
        for (let prevCol = colIdx - 1; prevCol >= 0; prevCol--) {
          const prevDisc = visibleDisciplines[prevCol];
          const el = cellRefs.current[`${studentId}|${prevDisc.key}|${lastField}`];
          if (el) {
            el.focus();
            el.select();
            break;
          }
        }
      }
    }
  };

  // Alternar status "Lançado na Sala do Futuro" em uma disciplina
  const handleToggleSalaDoFuturo = async (disc: BimesterDisciplineMeta) => {
    if (!activeClass || !canEditDiscipline(disc)) return;
    const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
    const now = new Date().toISOString();
    const nextValue = !disc.salaDoFuturoLancado;
    const updatedDisciplines = activeClassDisciplines.map(d =>
      d.key === disc.key
        ? {
            ...d,
            salaDoFuturoLancado: nextValue,
            salaDoFuturoPor: nextValue ? currentUser.name : undefined,
            salaDoFuturoEm: nextValue ? now : undefined,
          }
        : d
    );
    setSavingStatus('saving');
    try {
      await sinteseFirestoreService.saveSheet(schoolId, {
        ...baseSheet,
        disciplinas: updatedDisciplines,
        atualizadoPor: currentUser.name,
      });
      setSavingStatus('saved');
      showToast(
        nextValue
          ? `${disc.nome} confirmada como lançada na Sala do Futuro.`
          : `Marcação da Sala do Futuro removida de ${disc.nome}.`,
        'ok'
      );
      if (nextValue) {
        publishSchoolNotification({
          schoolId,
          category: 'sintese',
          priority: 'baixa',
          title: `Sala do Futuro confirmada: ${disc.nome} (${activeClass.name})`,
          message: `${currentUser.name} confirmou o lançamento do ${BIMESTER_SHORT[selectedBimester]} na Sala do Futuro.`,
          createdBy: currentUser.name,
          createdByRole: currentUser.role,
          targetRoles: GESTAO_ADMIN_ROLES,
          excludeActorName: currentUser.name,
          actionModule: 'sintese_bimestral',
          actionLabel: 'Abrir Síntese',
        });
      }
    } catch {
      setSavingStatus('error');
      showToast('Erro ao atualizar status da Sala do Futuro.', 'err');
    }
  };

  const handleToggleSheetLock = async () => {
    if (!activeClass || !isGestaoOrAdmin) return;
    const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
    const nextLocked = !baseSheet.fechado;
    const now = new Date().toISOString();
    try {
      await sinteseFirestoreService.saveSheet(schoolId, {
        ...baseSheet,
        fechado: nextLocked,
        fechadoPor: nextLocked ? currentUser.name : undefined,
        fechadoEm: nextLocked ? now : undefined,
        atualizadoPor: currentUser.name,
      });
      if (nextLocked) {
        setRadarExpanded(true);
      }
      registrarAuditoria(
        nextLocked ? 'FECHOU_SINTESE_CONSELHO' : 'REABRIU_SINTESE_CONSELHO',
        'sintese_bimestral',
        baseSheet.id,
        `${activeClass.name} (${BIMESTER_SHORT[selectedBimester]}/${selectedYear}) · ${
          nextLocked
            ? 'Síntese fechada para Conselho de Classe (edição docente bloqueada).'
            : 'Síntese reaberta para ajustes docentes.'
        }`
      );
      showToast(
        nextLocked
          ? `Síntese de ${activeClass.name} (${BIMESTER_SHORT[selectedBimester]}) fechada para Conselho. Edições diretas dos professores bloqueadas e deliberação liberada.`
          : `Síntese de ${activeClass.name} (${BIMESTER_SHORT[selectedBimester]}) reaberta para lançamento dos professores.`,
        'ok'
      );
      publishSchoolNotification({
        schoolId,
        category: 'sintese',
        priority: 'media',
        title: nextLocked
          ? `Síntese fechada para Conselho: ${activeClass.name} (${BIMESTER_SHORT[selectedBimester]})`
          : `Síntese reaberta para professores: ${activeClass.name} (${BIMESTER_SHORT[selectedBimester]})`,
        message: nextLocked
          ? `${currentUser.name} fechou a síntese desta turma para o Conselho de Classe e liberou a etapa de deliberação.`
          : `${currentUser.name} reabriu a planilha para ajustes de notas e faltas.`,
        createdBy: currentUser.name,
        createdByRole: currentUser.role,
        targetRoles: ['professor'],
        excludeActorName: currentUser.name,
        actionModule: 'sintese_bimestral',
        actionLabel: 'Abrir Síntese',
      });
    } catch {
      showToast('Erro ao alterar bloqueio do bimestre.', 'err');
    }
  };

  const handleChangeMediaCorte = async (newCorte: number) => {
    if (!activeClass || !isGestaoOrAdmin) return;
    const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
    try {
      await sinteseFirestoreService.saveSheet(schoolId, {
        ...baseSheet,
        mediaCorte: newCorte,
        atualizadoPor: currentUser.name,
      });
      showToast(`Média de corte definida em ${formatNumberBr(newCorte, 1)} para ${activeClass.name}.`, 'ok');
    } catch {
      showToast('Erro ao atualizar média de corte.', 'err');
    }
  };

  const handleAddDiscipline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClass || !newDiscName.trim()) return;
    const key = normalizeDisciplineKey(newDiscName);
    if (activeClassDisciplines.some(d => d.key === key)) {
      showToast('Este componente curricular já existe nesta turma.', 'warn');
      return;
    }
    const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
    const updatedDisciplines: BimesterDisciplineMeta[] = [
      ...activeClassDisciplines,
      {
        key,
        nome: newDiscName.trim(),
        area: newDiscArea,
        aulasDadas: parseAbsenceInt(newDiscAulasDadas),
        professorNome: newDiscTeacher.trim() || undefined,
        salaDoFuturoLancado: false,
        ordem: activeClassDisciplines.length,
      },
    ];
    try {
      await sinteseFirestoreService.saveSheet(schoolId, {
        ...baseSheet,
        disciplinas: updatedDisciplines,
        atualizadoPor: currentUser.name,
      });
      setNewDiscName('');
      setNewDiscTeacher('');
      setNewDiscAulasDadas('');
      setIsAddDiscOpen(false);
      showToast(`Componente "${newDiscName.trim()}" adicionado à área ${newDiscArea}.`, 'ok');
    } catch {
      showToast('Erro ao adicionar componente curricular.', 'err');
    }
  };

  const handleRemoveDiscipline = async (disc: BimesterDisciplineMeta) => {
    if (!activeClass || !isGestaoOrAdmin) return;
    const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
    const updatedDisciplines = activeClassDisciplines.filter(d => d.key !== disc.key);
    try {
      await sinteseFirestoreService.saveSheet(schoolId, {
        ...baseSheet,
        disciplinas: updatedDisciplines,
        atualizadoPor: currentUser.name,
      });
      showToast(`Componente "${disc.nome}" removido desta turma.`, 'ok');
    } catch {
      showToast('Erro ao remover componente curricular.', 'err');
    }
  };

  // Colar coluna em massa (aceita 1 coluna "Nota" OU 3 colunas separadas por Tab "Nota \t Falta \t AC")
  const pastePreviewItems = useMemo(() => {
    if (!pasteModalDisc || !pasteRawText.trim()) return [];
    const lines = pasteRawText.replace(/\r\n/g, '\n').split('\n');
    // Remove última linha vazia comum ao copiar do Excel
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
      lines.pop();
    }
    return lines.slice(0, activeStudentsInClass.length).map((line, idx) => {
      const stu = activeStudentsInClass[idx];
      const existing = activeSheet?.notas?.[stu.id]?.[pasteModalDisc.key] || null;
      const cols = line.split('\t').map(p => p.trim());
      let cell: BimesterGradeCell;
      if (cols.length >= 2) {
        // Formato Excel 2 ou 3 colunas: Nota | Falta | AC
        cell = parseGradeInput(cols[0], currentUser.name, existing);
        cell.faltas = cols[1] !== '' ? parseAbsenceInt(cols[1]) : existing?.faltas ?? null;
        if (cols.length >= 3) {
          cell.ac = cols[2] !== '' ? parseAbsenceInt(cols[2]) : existing?.ac ?? null;
        }
      } else {
        cell = parseGradeInput(cols[0] ?? '', currentUser.name, existing);
      }
      return { student: stu, parsed: cell };
    });
  }, [pasteModalDisc, pasteRawText, activeStudentsInClass, activeSheet, currentUser.name]);

  const handleApplyPasteColumn = async () => {
    if (!activeClass || !pasteModalDisc || pastePreviewItems.length === 0) return;
    setIsApplyingPaste(true);
    try {
      const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
      const gradeUpdates: Record<string, Record<string, BimesterGradeCell>> = {};
      for (const item of pastePreviewItems) {
        if (!item.student) continue;
        gradeUpdates[item.student.id] = {
          [pasteModalDisc.key]: item.parsed,
        };
      }
      await sinteseFirestoreService.patchGradeCells(
        schoolId,
        baseSheet,
        gradeUpdates,
        currentUser.name,
        activeClassDisciplines
      );
      showToast(`${pastePreviewItems.length} lançamento(s) aplicado(s) em ${pasteModalDisc.nome}.`, 'ok');
      setPasteModalDisc(null);
      setPasteRawText('');
    } catch {
      showToast('Erro ao aplicar colagem em massa.', 'err');
    } finally {
      setIsApplyingPaste(false);
    }
  };

  // Modal de Observação do Conselho de Classe
  const openCouncilModal = (stu: Student) => {
    const existing = activeSheet?.conselhoNotas?.[stu.id];
    setCouncilModalStudent(stu);
    setCouncilReferrals(existing?.encaminhamentos || []);
    setCouncilObs(existing?.observacao || '');
    setCouncilMetas(existing?.metasProximoBimestre || '');
  };

  const handleSaveCouncilNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClass || !councilModalStudent) return;
    setIsSavingCouncil(true);
    try {
      const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
      const existingNote = activeSheet?.conselhoNotas?.[councilModalStudent.id];
      const summary = computeStudentBimesterSummary(councilModalStudent, activeSheet, activeClassDisciplines, activeMediaCorte);
      const note: BimesterStudentCouncilNote = {
        ...existingNote,
        situacao: summary.situacao === 'pendente' ? 'satisfatorio' : summary.situacao,
        encaminhamentos: councilReferrals,
        observacao: councilObs.trim(),
        metasProximoBimestre: councilMetas.trim(),
        faltasCompensadas: existingNote?.faltasCompensadas ?? 0,
      };
      await sinteseFirestoreService.patchStudentCouncilNote(
        schoolId,
        baseSheet,
        councilModalStudent.id,
        note,
        currentUser.name
      );
      showToast(`Registro do Conselho salvo para ${councilModalStudent.name}.`, 'ok');
      const tutorName = (councilModalStudent.tutor || '').trim();
      publishSchoolNotification({
        schoolId,
        category: 'sintese',
        priority: councilReferrals.length > 0 ? 'media' : 'baixa',
        title: `Registro do Conselho de Classe: ${councilModalStudent.name} (${activeClass.name})`,
        message: `${councilReferrals.length > 0 ? `Encaminhamentos: ${councilReferrals.join(', ')}. ` : ''}${councilObs.trim().slice(0, 140)}`.trim() || 'Observação registrada na Síntese Bimestral.',
        createdBy: currentUser.name,
        createdByRole: currentUser.role,
        targetRoles: GESTAO_ADMIN_ROLES,
        targetUserNames:
          tutorName && tutorName.toLowerCase() !== 'não informado' && tutorName.toLowerCase() !== 'sem tutor'
            ? [tutorName]
            : undefined,
        excludeActorName: currentUser.name,
        actionModule: 'sintese_bimestral',
        actionLabel: 'Ver Síntese',
      });
      setCouncilModalStudent(null);
    } catch {
      showToast('Erro ao salvar registro do Conselho.', 'err');
    } finally {
      setIsSavingCouncil(false);
    }
  };

  // Modo Conselho de Classe ao Vivo: Ajuste/Arredondamento preservando a nota original do professor
  const openCouncilAdjModal = (student: Student, discipline: BimesterDisciplineMeta) => {
    if (!isCouncilLiveMode) return;
    const eff = resolveEffectiveGrade(activeSheet, student.id, discipline.key);
    setCouncilAdjTarget({ student, discipline });
    setCouncilAdjGradeInput(
      eff.hasCouncilAdjustment
        ? eff.effectiveDisplay
        : eff.originalDisplay !== '—'
        ? eff.originalDisplay
        : ''
    );
    setCouncilAdjJustificativa(eff.adjustment?.justificativa || '');
  };

  const handleSaveCouncilAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClass || !councilAdjTarget || !isCouncilLiveMode) return;
    const { student, discipline } = councilAdjTarget;

    const trimmedGrade = councilAdjGradeInput.trim();
    if (!trimmedGrade) {
      showToast('Informe a nova nota deliberada pelo Conselho (0 a 10).', 'warn');
      return;
    }
    const validation = validateGradeInput(trimmedGrade);
    if (!validation.valid) {
      showToast(validation.error || 'Informe uma nota válida entre 0 e 10.', 'warn');
      return;
    }
    const trimmedJust = councilAdjJustificativa.trim();
    if (trimmedJust.length < 5) {
      showToast('Informe uma breve justificativa do colegiado (mínimo 5 caracteres).', 'warn');
      return;
    }

    const originalCell = activeSheet?.notas?.[student.id]?.[discipline.key] || null;
    const parsedNew = parseGradeInput(trimmedGrade, currentUser.name, null);
    const now = new Date().toISOString();

    const originalDisp = originalCell?.valor ? formatGradeDisplay(originalCell) : '—';
    const adjustedDisp = formatGradeDisplay(parsedNew);

    const newAdjustment: CouncilGradeAdjustment = {
      notaOriginal: originalDisp,
      notaOriginalNumerica: originalCell?.notaNumerica ?? null,
      notaAjustada: adjustedDisp,
      notaAjustadaNumerica: parsedNew.notaNumerica ?? null,
      codigoEspecial: parsedNew.codigoEspecial ?? null,
      justificativa: trimmedJust,
      ajustadoPor: currentUser.name,
      ajustadoEm: now,
    };

    setIsSavingCouncilAdj(true);
    try {
      const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
      const existingNote = activeSheet?.conselhoNotas?.[student.id];
      const nextNote: BimesterStudentCouncilNote = {
        ...existingNote,
        encaminhamentos: existingNote?.encaminhamentos || [],
        observacao: existingNote?.observacao || '',
        metasProximoBimestre: existingNote?.metasProximoBimestre || '',
        faltasCompensadas: existingNote?.faltasCompensadas ?? 0,
        ajustesNotas: {
          ...(existingNote?.ajustesNotas || {}),
          [discipline.key]: newAdjustment,
        },
      };

      await sinteseFirestoreService.patchStudentCouncilNote(
        schoolId,
        baseSheet,
        student.id,
        nextNote,
        currentUser.name
      );

      registrarAuditoria(
        'AJUSTE_NOTA_CONSELHO',
        'sintese_bimestral',
        baseSheet.id,
        `${activeClass.name} (${BIMESTER_SHORT[selectedBimester]}/${selectedYear}) · Estudante: ${student.name} · ${discipline.nome}: ${originalDisp} → ${adjustedDisp} [Conselho] · Justificativa: ${trimmedJust}`
      );

      const targetNames: string[] = [];
      if (discipline.professorNome?.trim()) targetNames.push(discipline.professorNome.trim());
      if (
        student.tutor?.trim() &&
        student.tutor.trim().toLowerCase() !== 'não informado' &&
        student.tutor.trim().toLowerCase() !== 'sem tutor'
      ) {
        targetNames.push(student.tutor.trim());
      }
      publishSchoolNotification({
        schoolId,
        category: 'sintese',
        priority: 'media',
        title: `Ajuste de Conselho: ${student.name} (${discipline.nome})`,
        message: `${originalDisp} → ${adjustedDisp} [Conselho] em ${activeClass.name} (${BIMESTER_SHORT[selectedBimester]}). Justificativa: ${trimmedJust.slice(0, 120)}`,
        createdBy: currentUser.name,
        createdByRole: currentUser.role,
        targetRoles: GESTAO_ADMIN_ROLES,
        targetUserNames: targetNames.length > 0 ? targetNames : undefined,
        excludeActorName: currentUser.name,
        actionModule: 'sintese_bimestral',
        actionLabel: 'Ver Síntese',
      });

      showToast(
        `Ajuste salvo (${originalDisp} → ${adjustedDisp} [Conselho]). Nota original do professor preservada.`,
        'ok'
      );
      setCouncilAdjTarget(null);
    } catch {
      showToast('Não foi possível salvar o ajuste de Conselho.', 'err');
    } finally {
      setIsSavingCouncilAdj(false);
    }
  };

  const handleRemoveCouncilAdjustment = async () => {
    if (!activeClass || !councilAdjTarget || !isCouncilLiveMode) return;
    const { student, discipline } = councilAdjTarget;
    const existingNote = activeSheet?.conselhoNotas?.[student.id];
    const prevAdj = existingNote?.ajustesNotas?.[discipline.key];
    if (!prevAdj) {
      setCouncilAdjTarget(null);
      return;
    }

    setIsSavingCouncilAdj(true);
    try {
      const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
      const nextNote: BimesterStudentCouncilNote = {
        ...existingNote,
        encaminhamentos: existingNote?.encaminhamentos || [],
        observacao: existingNote?.observacao || '',
        metasProximoBimestre: existingNote?.metasProximoBimestre || '',
        faltasCompensadas: existingNote?.faltasCompensadas ?? 0,
        ajustesNotas: {
          ...(existingNote?.ajustesNotas || {}),
          // Define null explícito para limpar a chave no merge do Firestore
          [discipline.key]: null,
        },
      };

      await sinteseFirestoreService.patchStudentCouncilNote(
        schoolId,
        baseSheet,
        student.id,
        nextNote,
        currentUser.name
      );

      registrarAuditoria(
        'REMOVEU_AJUSTE_NOTA_CONSELHO',
        'sintese_bimestral',
        baseSheet.id,
        `${activeClass.name} (${BIMESTER_SHORT[selectedBimester]}/${selectedYear}) · Estudante: ${student.name} · ${discipline.nome}: ajuste ${prevAdj.notaOriginal} → ${prevAdj.notaAjustada} removido; restaurada nota original do professor.`
      );

      showToast(`Ajuste de Conselho removido em ${discipline.nome}. Nota original restaurada.`, 'ok');
      setCouncilAdjTarget(null);
    } catch {
      showToast('Erro ao remover ajuste de Conselho.', 'err');
    } finally {
      setIsSavingCouncilAdj(false);
    }
  };

  // Utilitário de cópia rápida para o Espelho de Digitação SED
  const copyTextToClipboard = async (text: string, label: string) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(label, 'ok');
    } catch {
      showToast('Não foi possível copiar para a área de transferência.', 'err');
    }
  };

  const handleCopySedColumn = (discKey: string, mode: 'nota' | 'nota_falta' = 'nota') => {
    if (!activeClass) return;
    const disc = activeClassDisciplines.find(d => d.key === discKey);
    if (!disc) return;
    const targetList = sedIncludeTransferred ? classStudentsAll : activeStudentsInClass;
    const lines = targetList.map(stu => {
      if (stu.status === 'transferido') {
        return mode === 'nota_falta' ? 'TR\t' : 'TR';
      }
      const eff = resolveEffectiveGrade(activeSheet, stu.id, disc.key);
      const gradeStr = eff.effectiveDisplay !== '—' ? eff.effectiveDisplay : '';
      if (mode === 'nota') return gradeStr;
      const cell = activeSheet?.notas?.[stu.id]?.[disc.key];
      const discLiq =
        cell && typeof cell.faltas === 'number'
          ? Math.max(0, cell.faltas - (cell.ac || 0))
          : aoeAttendanceByStudentId.get(stu.id)?.faltasLiquidas ?? '';
      return `${gradeStr}\t${discLiq}`;
    });
    void copyTextToClipboard(
      lines.join('\n'),
      mode === 'nota'
        ? `Coluna de notas de ${disc.nome} (${lines.length} linhas) copiada na ordem da lista piloto.`
        : `Notas e faltas líquidas de ${disc.nome} (${lines.length} linhas) copiadas para SED.`
    );
  };

  const handleOpenSedMirror = (initialDiscKey = 'all') => {
    setSedMirrorDiscKey(initialDiscKey);
    setSedCheckedRows({});
    setIsSedMirrorOpen(true);
  };

  const handleGenerateAtaPdf = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeClass) return;
    exportCouncilMinutesPdf({
      schoolName,
      anoLetivo: selectedYear,
      bimestre: selectedBimester,
      cls: activeClass,
      studentsAll: classStudentsAll,
      disciplines: activeClassDisciplines,
      sheet: activeSheet,
      mediaCorte: activeMediaCorte,
      aoeByStudentId: aoeAttendanceByStudentId,
      metadata: {
        meetingDate: ataMeetingDate,
        directorName: ataDirectorName.trim(),
        viceDirectorName: ataViceDirectorName.trim(),
        paacName: ataPaacName.trim(),
        generalNotes: ataGeneralNotes.trim(),
        generatedBy: currentUser.name,
      },
    });
    setIsAtaModalOpen(false);
    showToast(`Ata Oficial do Conselho de ${activeClass.name} (${BIMESTER_SHORT[selectedBimester]}) gerada em PDF.`, 'ok');
  };

  // Salvamento rápido inline de encaminhamento / parecer direto no Radar Pré-Conselho
  const handleQuickSaveCouncilParecer = async (
    stu: Student,
    patch: { encaminhamentos?: string[]; observacao?: string }
  ) => {
    if (!activeClass || !canEditCouncilParecer) return;
    setSavingQuickStudentId(stu.id);
    try {
      const baseSheet = buildBaseSheetForClass(activeClass, activeSheet);
      const existingNote = activeSheet?.conselhoNotas?.[stu.id];
      const summary = computeStudentBimesterSummary(stu, activeSheet, activeClassDisciplines, activeMediaCorte);
      const nextReferrals =
        patch.encaminhamentos !== undefined ? patch.encaminhamentos : existingNote?.encaminhamentos || [];
      const nextObs =
        patch.observacao !== undefined ? patch.observacao.trim() : existingNote?.observacao || '';

      const note: BimesterStudentCouncilNote = {
        ...existingNote,
        situacao: summary.situacao === 'pendente' ? 'satisfatorio' : summary.situacao,
        encaminhamentos: nextReferrals,
        observacao: nextObs,
        faltasCompensadas: existingNote?.faltasCompensadas ?? 0,
      };
      await sinteseFirestoreService.patchStudentCouncilNote(
        schoolId,
        baseSheet,
        stu.id,
        note,
        currentUser.name
      );
      setQuickParecerDrafts(prev => {
        const next = { ...prev };
        delete next[stu.id];
        return next;
      });
      showToast(`Parecer/encaminhamento salvo para ${stu.name}.`, 'ok');

      const tutorName = (stu.tutor || '').trim();
      publishSchoolNotification({
        schoolId,
        category: 'sintese',
        priority: nextReferrals.length > 0 ? 'media' : 'baixa',
        title: `Deliberação do Conselho: ${stu.name} (${activeClass.name})`,
        message:
          `${nextReferrals.length > 0 ? `Encaminhamento: ${nextReferrals.join(', ')}. ` : ''}${nextObs.slice(0, 140)}`.trim() ||
          'Parecer atualizado no Radar Pré-Conselho.',
        createdBy: currentUser.name,
        createdByRole: currentUser.role,
        targetRoles: GESTAO_ADMIN_ROLES,
        targetUserNames:
          tutorName && tutorName.toLowerCase() !== 'não informado' && tutorName.toLowerCase() !== 'sem tutor'
            ? [tutorName]
            : undefined,
        excludeActorName: currentUser.name,
        actionModule: 'sintese_bimestral',
        actionLabel: 'Abrir Síntese',
      });
    } catch {
      showToast('Não foi possível salvar o parecer rápido do Conselho.', 'err');
    } finally {
      setSavingQuickStudentId(null);
    }
  };

  // Estatísticas da turma selecionada (rodapé oficial)
  const activeDisciplineStatsMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeDisciplineStats>>();
    for (const d of activeClassDisciplines) {
      map.set(d.key, computeDisciplineStats(classStudentsAll, activeSheet, d, activeMediaCorte));
    }
    return map;
  }, [activeClassDisciplines, classStudentsAll, activeSheet, activeMediaCorte]);

  const activeClassSummaries = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeStudentBimesterSummary>>();
    for (const s of activeStudentsInClass) {
      map.set(s.id, computeStudentBimesterSummary(s, activeSheet, activeClassDisciplines, activeMediaCorte));
    }
    return map;
  }, [activeStudentsInClass, activeSheet, activeClassDisciplines, activeMediaCorte]);

  const classFooterControl = useMemo(() => {
    const totalAulasDadas = computeTotalAulasDadas(activeClassDisciplines);
    let sumMedias = 0;
    let countMedias = 0;
    let sumFaltasBrutas = 0;
    let sumPctFaltas = 0;
    let countPctFaltas = 0;

    for (const stu of activeStudentsInClass) {
      const s = activeClassSummaries.get(stu.id);
      if (!s) continue;
      if (s.mediaGeral !== null) {
        sumMedias += s.mediaGeral;
        countMedias += 1;
      }
      sumFaltasBrutas += s.totalFaltas;
      if (s.pctFaltas !== null) {
        sumPctFaltas += s.pctFaltas;
        countPctFaltas += 1;
      }
    }

    return {
      totalAulasDadas,
      sinteseMediaGeral: countMedias > 0 ? Math.round((sumMedias / countMedias) * 100) / 100 : null,
      faltaMediaBruta:
        activeStudentsInClass.length > 0 && totalAulasDadas > 0
          ? Math.round((sumFaltasBrutas / activeStudentsInClass.length / totalAulasDadas) * 10000) / 100
          : null,
      faltaMediaAcPct:
        countPctFaltas > 0 ? Math.round((sumPctFaltas / countPctFaltas) * 100) / 100 : null,
    };
  }, [activeClassDisciplines, activeStudentsInClass, activeClassSummaries]);

  // Radar Pré-Conselho da Turma Ativa (3+ abaixo da média, Alerta Frequência >25%, DUA / Inclusão)
  const preCouncilRadarItems = useMemo(() => {
    const items: Array<{
      student: Student;
      rollNum: number;
      summary: ReturnType<typeof computeStudentBimesterSummary>;
      aoe: StudentAoeBimesterAttendance;
      council?: BimesterStudentCouncilNote;
      hasThreeOrMoreRed: boolean;
      hasFrequencyAlert: boolean;
      hasDua: boolean;
      tutorName: string;
    }> = [];

    for (const stu of activeStudentsInClass) {
      const summary =
        activeClassSummaries.get(stu.id) ||
        computeStudentBimesterSummary(stu, activeSheet, activeClassDisciplines, activeMediaCorte);
      const aoe =
        aoeAttendanceByStudentId.get(stu.id) ||
        computeStudentAoeBimesterAttendance({
          student: stu,
          records: [],
          classDistinctDaysCount: 0,
          estimatedSchoolDays: estimatedBimesterDays,
          faltasCompensadas: activeSheet?.conselhoNotas?.[stu.id]?.faltasCompensadas ?? 0,
        });
      const hasThreeOrMoreRed = summary.vermelhasCount >= 3;
      const hasFrequencyAlert =
        aoe.alertaFrequencia ||
        (summary.pctFaltas !== null && summary.pctFaltas > 25) ||
        (!aoe.hasAoeData && typeof stu.attendanceRate === 'number' && stu.attendanceRate < 75);
      const hasDua = Boolean(
        stu.duaEnabled ||
          (Array.isArray(stu.duaTags) && stu.duaTags.length > 0) ||
          (stu.duaNeeds && stu.duaNeeds.trim().length > 0) ||
          paeeByStudentId.has(stu.id)
      );

      const hasAdjustments = summary.ajustesConselho.length > 0;

      if (hasThreeOrMoreRed || hasFrequencyAlert || hasDua || hasAdjustments) {
        items.push({
          student: stu,
          rollNum: rollNumberMap.get(stu.id) || 0,
          summary,
          aoe,
          council: activeSheet?.conselhoNotas?.[stu.id],
          hasThreeOrMoreRed,
          hasFrequencyAlert,
          hasDua,
          tutorName: (stu.tutor || '').trim() || 'Não atribuído',
        });
      }
    }

    items.sort((a, b) => {
      const scoreA =
        (a.hasThreeOrMoreRed ? 4 : 0) +
        (a.hasFrequencyAlert ? 2 : 0) +
        (a.hasDua ? 1 : 0) +
        (a.summary.ajustesConselho.length > 0 ? 1 : 0);
      const scoreB =
        (b.hasThreeOrMoreRed ? 4 : 0) +
        (b.hasFrequencyAlert ? 2 : 0) +
        (b.hasDua ? 1 : 0) +
        (b.summary.ajustesConselho.length > 0 ? 1 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      if (b.summary.vermelhasCount !== a.summary.vermelhasCount) {
        return b.summary.vermelhasCount - a.summary.vermelhasCount;
      }
      return a.student.name.localeCompare(b.student.name, 'pt-BR');
    });

    return items;
  }, [
    activeStudentsInClass,
    activeClassSummaries,
    aoeAttendanceByStudentId,
    paeeByStudentId,
    activeSheet,
    activeClassDisciplines,
    activeMediaCorte,
    estimatedBimesterDays,
    rollNumberMap,
  ]);

  const preCouncilRadarCounts = useMemo(
    () => ({
      total: preCouncilRadarItems.length,
      notas: preCouncilRadarItems.filter(i => i.hasThreeOrMoreRed).length,
      frequencia: preCouncilRadarItems.filter(i => i.hasFrequencyAlert).length,
      dua: preCouncilRadarItems.filter(i => i.hasDua).length,
    }),
    [preCouncilRadarItems]
  );

  const filteredPreCouncilRadar = useMemo(() => {
    if (radarFilter === 'notas') return preCouncilRadarItems.filter(i => i.hasThreeOrMoreRed);
    if (radarFilter === 'frequencia') return preCouncilRadarItems.filter(i => i.hasFrequencyAlert);
    if (radarFilter === 'dua') return preCouncilRadarItems.filter(i => i.hasDua);
    return preCouncilRadarItems;
  }, [preCouncilRadarItems, radarFilter]);

  const aoeAlertCountInClass = useMemo(() => {
    let count = 0;
    for (const val of aoeAttendanceByStudentId.values()) {
      if (val.alertaFrequencia) count += 1;
    }
    return count;
  }, [aoeAttendanceByStudentId]);

  // Estatísticas globais da escola para a aba "Conselho & Sala do Futuro"
  const schoolWideAnalytics = useMemo(() => {
    let totalExpectedCells = 0;
    let totalFilledCells = 0;
    let totalDisciplineSlots = 0;
    let totalSalaDoFuturoOk = 0;
    let schoolGradeSum = 0;
    let schoolGradeCount = 0;

    const classOverviews: {
      cls: SchoolClass;
      activeCount: number;
      disciplines: BimesterDisciplineMeta[];
      filledPct: number;
      salaDoFuturoDone: number;
      pendingDisciplines: { nome: string; professorNome?: string; filledPct: number; salaDoFuturo: boolean }[];
      mediaTurma: number | null;
      criticosCount: number;
      atencaoCount: number;
      fechado: boolean;
    }[] = [];

    const priorityStudents: {
      student: Student;
      cls: SchoolClass;
      summary: ReturnType<typeof computeStudentBimesterSummary>;
      council?: BimesterStudentCouncilNote;
    }[] = [];

    const disciplineAggMap = new Map<
      string,
      { key: string; nome: string; sum: number; count: number; red: number; classesCount: number }
    >();

    for (const cls of sortedClasses) {
      const clsStudents = students.filter(s => s.classId === cls.id);
      const activeStus = clsStudents.filter(s => s.status !== 'transferido');
      const sheet = sheetsForActiveBimester.get(cls.id);
      const corte = sheet?.mediaCorte ?? 5;
      const discs = resolveClassDisciplines(cls, workspace, sheet);

      const clsExpected = activeStus.length * discs.length;
      let clsFilled = 0;
      let sfDone = 0;
      let clsGradeSum = 0;
      let clsGradeCount = 0;
      let criticosCount = 0;
      let atencaoCount = 0;
      const pendingDisciplines: { nome: string; professorNome?: string; filledPct: number; salaDoFuturo: boolean }[] = [];

      for (const d of discs) {
        totalDisciplineSlots += 1;
        if (d.salaDoFuturoLancado) {
          totalSalaDoFuturoOk += 1;
          sfDone += 1;
        }
        const st = computeDisciplineStats(clsStudents, sheet, d, corte);
        clsFilled += st.lancados;

        if (st.pctPreenchimento < 100 || !d.salaDoFuturoLancado) {
          pendingDisciplines.push({
            nome: d.nome,
            professorNome: d.professorNome,
            filledPct: st.pctPreenchimento,
            salaDoFuturo: Boolean(d.salaDoFuturoLancado),
          });
        }

        if (st.numericos > 0 && st.mediaTurma !== null) {
          const prev = disciplineAggMap.get(d.key) || {
            key: d.key,
            nome: d.nome,
            sum: 0,
            count: 0,
            red: 0,
            classesCount: 0,
          };
          prev.sum += st.mediaTurma * st.numericos;
          prev.count += st.numericos;
          prev.red += st.abaixoMedia;
          prev.classesCount += 1;
          disciplineAggMap.set(d.key, prev);
        }
      }

      for (const stu of activeStus) {
        const sum = computeStudentBimesterSummary(stu, sheet, discs, corte);
        if (sum.mediaGeral !== null) {
          clsGradeSum += sum.mediaGeral;
          clsGradeCount += 1;
          schoolGradeSum += sum.mediaGeral;
          schoolGradeCount += 1;
        }
        if (sum.situacao === 'critico') criticosCount += 1;
        else if (sum.situacao === 'atencao') atencaoCount += 1;

        const highAbsSheet = sum.pctFaltas !== null && sum.pctFaltas >= 25;
        const lowFreqDiario = typeof stu.attendanceRate === 'number' && stu.attendanceRate < 75;
        if (sum.vermelhasCount > 0 || highAbsSheet || lowFreqDiario) {
          priorityStudents.push({
            student: stu,
            cls,
            summary: sum,
            council: sheet?.conselhoNotas?.[stu.id],
          });
        }
      }

      totalExpectedCells += clsExpected;
      totalFilledCells += clsFilled;

      classOverviews.push({
        cls,
        activeCount: activeStus.length,
        disciplines: discs,
        filledPct: clsExpected > 0 ? Math.round((clsFilled / clsExpected) * 100) : 0,
        salaDoFuturoDone: sfDone,
        pendingDisciplines,
        mediaTurma: clsGradeCount > 0 ? Math.round((clsGradeSum / clsGradeCount) * 100) / 100 : null,
        criticosCount,
        atencaoCount,
        fechado: Boolean(sheet?.fechado),
      });
    }

    priorityStudents.sort((a, b) => {
      if (b.summary.vermelhasCount !== a.summary.vermelhasCount) {
        return b.summary.vermelhasCount - a.summary.vermelhasCount;
      }
      return (a.summary.mediaGeral ?? 10) - (b.summary.mediaGeral ?? 10);
    });

    const disciplineAggList = Array.from(disciplineAggMap.values())
      .map(d => ({
        ...d,
        media: d.count > 0 ? Math.round((d.sum / d.count) * 100) / 100 : null,
        pctVermelhas: d.count > 0 ? Math.round((d.red / d.count) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.pctVermelhas - a.pctVermelhas);

    return {
      pctGeralPreenchimento: totalExpectedCells > 0 ? Math.round((totalFilledCells / totalExpectedCells) * 100) : 0,
      totalDisciplineSlots,
      totalSalaDoFuturoOk,
      mediaGeralEscola: schoolGradeCount > 0 ? Math.round((schoolGradeSum / schoolGradeCount) * 100) / 100 : null,
      totalCriticos: priorityStudents.filter(p => p.summary.vermelhasCount >= 3).length,
      classOverviews,
      priorityStudents,
      disciplineAggList,
    };
  }, [sortedClasses, students, sheetsForActiveBimester, workspace]);

  // Progresso pessoal do professor logado neste bimestre
  const myTeacherProgress = useMemo(() => {
    if (!isProfessor || teacherAnalysis.assignments.length === 0) return null;
    let total = 0;
    let lancadasCompletas = 0;
    let sfConfirmadas = 0;
    for (const a of teacherAnalysis.assignments) {
      if (!a.classId) continue;
      const cls = classes.find(c => c.id === a.classId);
      if (!cls) continue;
      const sheet = sheetsForActiveBimester.get(cls.id);
      const discs = resolveClassDisciplines(cls, workspace, sheet);
      const discKey = normalizeDisciplineKey(a.discipline);
      const discMeta = discs.find(d => d.key === discKey);
      if (!discMeta) continue;
      total += 1;
      const clsStus = students.filter(s => s.classId === cls.id);
      const st = computeDisciplineStats(clsStus, sheet, discMeta, sheet?.mediaCorte ?? 5);
      if (st.pctPreenchimento >= 95 && st.totalAtivos > 0) lancadasCompletas += 1;
      if (discMeta.salaDoFuturoLancado) sfConfirmadas += 1;
    }
    return { total, lancadasCompletas, sfConfirmadas };
  }, [isProfessor, teacherAnalysis, classes, sheetsForActiveBimester, workspace, students]);

  // Consolidado Anual
  const sheetsByBimesterForActiveClass = useMemo(() => {
    const rec: Record<BimesterId, BimesterSynthesisSheet | undefined> = {
      '1B': undefined,
      '2B': undefined,
      '3B': undefined,
      '4B': undefined,
    };
    if (!activeClass) return rec;
    for (const b of ALL_BIMESTERS) {
      rec[b] = sheets.find(s => matchesAcademicYear(s.anoLetivo, selectedYear) && s.bimestre === b && s.classId === activeClass.id);
    }
    return rec;
  }, [sheets, selectedYear, activeClass]);

  useEffect(() => {
    if (activeClassDisciplines.length > 0 && !activeClassDisciplines.some(d => d.key === consolidadoDiscKey)) {
      setConsolidadoDiscKey(activeClassDisciplines[0].key);
    }
  }, [activeClassDisciplines, consolidadoDiscKey]);

  useEffect(() => {
    if (activeStudentsInClass.length > 0 && !activeStudentsInClass.some(s => s.id === consolidadoStudentId)) {
      setConsolidadoStudentId(activeStudentsInClass[0].id);
    }
  }, [activeStudentsInClass, consolidadoStudentId]);

  // Importador local de Excel (.xlsx / .csv)
  const handleExcelFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsParsingExcel(true);
    setImportFileName(file.name);
    try {
      const previews = await parseExcelWorkbookForSynthesis(file, classes, students, currentUser.name);
      setImportPreviews(previews);
      const initialMap: Record<string, { enabled: boolean; targetClassId: string }> = {};
      for (const p of previews) {
        initialMap[p.sheetName] = {
          enabled: Boolean(p.matchedClassId && p.totalGradesDetected > 0),
          targetClassId: p.matchedClassId || activeClass?.id || sortedClasses[0]?.id || '',
        };
      }
      setImportSelectedMap(initialMap);
      if (previews.length === 0) {
        showToast('Nenhuma aba com estudantes e notas foi detectada neste arquivo.', 'warn');
      } else {
        showToast(`${previews.length} aba(s) analisada(s) localmente com sucesso.`, 'ok');
      }
    } catch {
      showToast('Falha ao ler a planilha. Verifique se é um arquivo .xlsx, .xls ou .csv válido.', 'err');
    } finally {
      setIsParsingExcel(false);
      e.target.value = '';
    }
  };

  const handleConfirmExcelImport = async () => {
    const enabledPreviews = importPreviews.filter(
      p => importSelectedMap[p.sheetName]?.enabled && importSelectedMap[p.sheetName]?.targetClassId
    );
    if (enabledPreviews.length === 0) {
      showToast('Selecione ao menos uma aba vinculada a uma turma para importar.', 'warn');
      return;
    }

    setIsImportingExcel(true);
    let importedClasses = 0;
    let importedGrades = 0;

    try {
      for (const preview of enabledPreviews) {
        const targetClassId = importSelectedMap[preview.sheetName].targetClassId;
        const targetCls = classes.find(c => c.id === targetClassId);
        if (!targetCls) continue;

        const existingSheet = sheetsForActiveBimester.get(targetCls.id);
        const baseSheet = buildBaseSheetForClass(targetCls, existingSheet);

        const discMap = new Map<string, BimesterDisciplineMeta>();
        for (const d of baseSheet.disciplinas) discMap.set(d.key, d);
        for (const col of preview.disciplines) {
          if (col.filledCount === 0 && !col.aulasDadas) continue;
          const prev = discMap.get(col.disciplineKey);
          if (prev) {
            discMap.set(col.disciplineKey, {
              ...prev,
              aulasDadas: col.aulasDadas ?? prev.aulasDadas ?? null,
              professorNome: prev.professorNome || col.professorNome,
              area: prev.area || col.area || inferDisciplineArea(col.disciplineName),
            });
          } else {
            discMap.set(col.disciplineKey, {
              key: col.disciplineKey,
              nome: col.disciplineName,
              area: col.area || inferDisciplineArea(col.disciplineName),
              aulasDadas: col.aulasDadas ?? null,
              professorNome: col.professorNome,
              salaDoFuturoLancado: false,
              ordem: discMap.size,
            });
          }
        }

        const clsStudents = students.filter(s => s.classId === targetCls.id);
        const gradeUpdates: Record<string, Record<string, BimesterGradeCell>> = {};

        for (const row of preview.rows) {
          let stuId = row.matchedStudentId;
          if (!stuId || !clsStudents.some(s => s.id === stuId)) {
            const normRaw = row.rawName
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/[^a-z0-9\s]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            const found = clsStudents.find(
              s =>
                s.name
                  .toLowerCase()
                  .normalize('NFD')
                  .replace(/[\u0300-\u036f]/g, '')
                  .replace(/[^a-z0-9\s]/g, ' ')
                  .replace(/\s+/g, ' ')
                  .trim() === normRaw
            );
            stuId = found?.id || null;
          }
          if (!stuId) continue;

          const entries = Object.entries(row.grades);
          if (entries.length === 0) continue;
          gradeUpdates[stuId] = {
            ...(gradeUpdates[stuId] || {}),
            ...row.grades,
          };
          importedGrades += entries.length;
        }

        if (Object.keys(gradeUpdates).length > 0) {
          await sinteseFirestoreService.patchGradeCells(
            schoolId,
            baseSheet,
            gradeUpdates,
            currentUser.name,
            Array.from(discMap.values())
          );
          importedClasses += 1;
        }
      }

      showToast(
        `Importação concluída: ${importedGrades} registro(s) (Nota/Falta/AC) gravado(s) em ${importedClasses} turma(s).`,
        'ok'
      );
      setImportPreviews([]);
      setImportFileName('');
      setActiveTab('planilha');
    } catch {
      showToast('Erro durante a importação para a nuvem. Tente novamente.', 'err');
    } finally {
      setIsImportingExcel(false);
    }
  };

  const filteredPriorityStudents = useMemo(() => {
    return schoolWideAnalytics.priorityStudents.filter(item => {
      if (councilClassFilter !== 'all' && item.cls.id !== councilClassFilter) return false;
      if (councilPriorityFilter === 'critico') return item.summary.vermelhasCount >= 3;
      if (councilPriorityFilter === 'todos_vermelha') return item.summary.vermelhasCount >= 1;
      if (councilPriorityFilter === 'baixa_freq') {
        const highSheetAbs = item.summary.pctFaltas !== null && item.summary.pctFaltas >= 25;
        return highSheetAbs || (typeof item.student.attendanceRate === 'number' && item.student.attendanceRate < 75);
      }
      return true;
    });
  }, [schoolWideAnalytics.priorityStudents, councilClassFilter, councilPriorityFilter]);

  const yearsOptions = useMemo(() => {
    const set = new Set<number>([defaultYear, new Date().getFullYear(), defaultYear - 1, defaultYear + 1]);
    sheets.forEach(s => set.add(s.anoLetivo));
    return Array.from(set).sort((a, b) => b - a);
  }, [defaultYear, sheets]);

  const colSpanPerDisc = showSubCols ? 3 : 1;

  return (
    <div className="space-y-5">
      {/* Notificação discreta */}
      {toastMessage && (
        <div
          className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-xl border text-xs font-semibold shadow-lg flex items-center gap-2.5 ${
            toastMessage.tone === 'ok'
              ? 'bg-slate-900 text-white border-slate-700'
              : toastMessage.tone === 'warn'
              ? 'bg-amber-50 text-amber-950 border-amber-300'
              : 'bg-rose-50 text-rose-900 border-rose-300'
          }`}
        >
          {toastMessage.tone === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          )}
          <span>{toastMessage.text}</span>
        </div>
      )}

      {/* Cabeçalho Principal */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
                <Table2 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight truncate">
                    Síntese Bimestral
                  </h1>
                  <InfoTooltip
                    title="Síntese Bimestral"
                    content="Planilha oficial por Áreas (Nota, Falta e AC), conferência da Sala do Futuro, Conselho de Classe ao vivo e Espelho de Digitação SED."
                  />
                  {myTeacherProgress && (
                    <span className="text-xs font-semibold text-indigo-700 tabular-nums">
                      · {myTeacherProgress.lancadasCompletas}/{myTeacherProgress.total} lançadas
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <GlobalAcademicYearSelector
              compact
              label="Ano Letivo"
              activeYearOverride={selectedYear}
              onChangeYearOverride={yr => {
                setSelectedYear(yr);
                setGlobalActiveYear(yr);
              }}
            />

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {ALL_BIMESTERS.map(b => (
                <button
                  key={b}
                  type="button"
                  onClick={() => setSelectedBimester(b)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedBimester === b
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {BIMESTER_SHORT[b]}
                </button>
              ))}
            </div>
          </div>
        </div>

        <ArchivedYearReadOnlyBanner compact className="mt-3" />

        {/* Navegação das 4 abas */}
        <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 overflow-x-auto">
            {(
              [
                { id: 'planilha', label: 'Planilha', icon: <Table2 className="w-3.5 h-3.5" /> },
                { id: 'conselho', label: 'Conselho', icon: <BookOpenCheck className="w-3.5 h-3.5" /> },
                { id: 'consolidado', label: 'Consolidado', icon: <Users className="w-3.5 h-3.5" /> },
                { id: 'importar_exportar', label: 'Importar / Exportar', icon: <FileSpreadsheet className="w-3.5 h-3.5" /> },
              ] as { id: MainViewTab; label: string; icon: React.ReactNode }[]
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === tab.id
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500">
            {savingStatus === 'saving' && <span className="font-medium text-indigo-600">Salvando na nuvem...</span>}
            {savingStatus === 'saved' && (
              <span className="font-medium text-emerald-700 flex items-center gap-1">
                <Check className="w-3.5 h-3.5" />
                Salvo em tempo real
              </span>
            )}
            {savingStatus === 'error' && <span className="font-medium text-rose-600">Erro ao sincronizar</span>}
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* ABA 1: PLANILHA OFICIAL DE SÍNTESES (ÁREAS + NOTA|FALTA|AC + CONTROLE)*/}
      {/* ===================================================================== */}
      {activeTab === 'planilha' && (
        <div className="space-y-4">
          {/* ================================================================= */}
          {/* PAINEL RADAR PRÉ-CONSELHO & VÍNCULO COM TUTORIA PEI               */}
          {/* ================================================================= */}
          {activeClass && (
            <div
              className={`rounded-2xl border overflow-hidden transition-colors ${
                activeSheet?.fechado
                  ? 'bg-indigo-50/40 border-indigo-200'
                  : 'bg-white border-slate-200'
              }`}
            >
              <div className="px-4 py-3 border-b border-slate-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white/80">
                <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      activeSheet?.fechado
                        ? 'bg-indigo-600 text-white'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    <ShieldAlert className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-bold text-slate-900">
                        Radar Pré-Conselho — {activeClass.name}
                      </h2>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide ${
                          activeSheet?.fechado
                            ? 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                        }`}
                      >
                        {activeSheet?.fechado
                          ? 'Deliberação do Conselho Liberada'
                          : 'Prévia em Tempo Real · Lançamento Docente'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Cruzamento automático de 3+ componentes abaixo de {formatNumberBr(activeMediaCorte, 1)}, alerta de frequência (&gt;25% faltas líquidas AOE) e estudantes DUA / Inclusão com vínculo à Tutoria PEI.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {(
                    [
                      { id: 'todos', label: 'Todos', count: preCouncilRadarCounts.total, activeCls: 'bg-slate-900 text-white border-slate-900' },
                      { id: 'notas', label: '3+ Abaixo', count: preCouncilRadarCounts.notas, activeCls: 'bg-rose-600 text-white border-rose-600' },
                      { id: 'frequencia', label: 'Freq. >25%', count: preCouncilRadarCounts.frequencia, activeCls: 'bg-amber-600 text-white border-amber-600' },
                      { id: 'dua', label: 'DUA / Inclusão', count: preCouncilRadarCounts.dua, activeCls: 'bg-violet-600 text-white border-violet-600' },
                    ] as const
                  ).map(btn => (
                    <button
                      key={btn.id}
                      type="button"
                      onClick={() => {
                        setRadarFilter(btn.id);
                        setRadarExpanded(true);
                      }}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                        radarFilter === btn.id
                          ? btn.activeCls
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span>{btn.label}</span>
                      <span
                        className={`font-mono tabular-nums px-1.5 py-0.2 rounded text-[10px] ${
                          radarFilter === btn.id ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {btn.count}
                      </span>
                    </button>
                  ))}

                  <button
                    type="button"
                    onClick={() => setRadarExpanded(v => !v)}
                    className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                    title={radarExpanded ? 'Recolher Radar Pré-Conselho' : 'Expandir Radar Pré-Conselho'}
                  >
                    {radarExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {radarExpanded && (
                <div className="p-3.5">
                  {filteredPreCouncilRadar.length === 0 ? (
                    <div className="py-4 px-3 text-center text-xs text-slate-500 bg-white/70 rounded-xl border border-dashed border-slate-200">
                      Nenhum estudante neste filtro.
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
                      {filteredPreCouncilRadar.map(item => {
                        const existingReferrals = item.council?.encaminhamentos || [];
                        const currentDraftObs = Object.prototype.hasOwnProperty.call(quickParecerDrafts, item.student.id)
                          ? quickParecerDrafts[item.student.id]
                          : item.council?.observacao || '';
                        const isSavingThis = savingQuickStudentId === item.student.id;
                        const quickChipOptions = [
                          'Nivelamento',
                          'Recuperação Contínua',
                          'Acompanhamento de Tutoria',
                          'Convocação de Responsável',
                          ...(item.hasDua ? ['Adaptação Curricular / AEE'] : []),
                          ...(item.hasFrequencyAlert ? ['Encaminhado à Busca Ativa'] : []),
                        ];

                        return (
                          <div
                            key={`radar-${item.student.id}`}
                            className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col xl:flex-row xl:items-start justify-between gap-3"
                          >
                            {/* Identificação, alertas e Tutor PEI */}
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono tabular-nums text-[10px] font-bold text-slate-400">
                                  #{String(item.rollNum).padStart(2, '0')}
                                </span>
                                <span className="text-xs font-bold text-slate-900">
                                  {item.student.name}
                                </span>
                                {item.hasThreeOrMoreRed && (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold">
                                    {item.summary.vermelhasCount} abaixo da média
                                  </span>
                                )}
                                {item.hasFrequencyAlert && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold flex items-center gap-1">
                                    <AlertTriangle className="w-3 h-3 text-amber-700" />
                                    {item.aoe.alertaFrequencia
                                      ? `AOE ${item.aoe.pctFaltasLiquidas.toFixed(1).replace('.', ',')}% faltas líq.`
                                      : item.summary.pctFaltas !== null && item.summary.pctFaltas > 25
                                      ? `Planilha ${item.summary.pctFaltas.toFixed(1).replace('.', ',')}% faltas`
                                      : `Freq. geral ${item.student.attendanceRate}%`}
                                  </span>
                                )}
                                {item.hasDua && (
                                  <span className="px-1.5 py-0.5 rounded bg-violet-100 text-violet-800 text-[10px] font-bold flex items-center gap-1">
                                    <HeartHandshake className="w-3 h-3" />
                                    DUA / Inclusão
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                                <span className="inline-flex items-center gap-1 font-semibold text-indigo-800 bg-indigo-50 px-2 py-0.5 rounded">
                                  <UserCheck className="w-3 h-3 text-indigo-600" />
                                  Tutor PEI: {item.tutorName}
                                </span>
                                {(() => {
                                  const visibleTut = tutoriaRegistros.filter(
                                    r =>
                                      r.studentId === item.student.id &&
                                      canViewConfidentialTutoria(r, currentUser)
                                  );
                                  if (visibleTut.length === 0) return null;
                                  const pv = visibleTut.find(r => r.metaProjetoVida?.trim())?.metaProjetoVida?.trim();
                                  return (
                                    <span
                                      className="inline-flex items-center gap-1 font-semibold text-purple-800 bg-purple-50 border border-purple-100 px-2 py-0.5 rounded"
                                      title={pv ? `Projeto de Vida: ${pv}` : 'Atendimentos de Tutoria registrados'}
                                    >
                                      <HeartHandshake className="w-3 h-3 text-purple-600" />
                                      <span>{visibleTut.length} atend. tutoria</span>
                                      {pv && (
                                        <span className="hidden sm:inline text-purple-700 font-normal max-w-[180px] truncate">
                                          · PV: {pv}
                                        </span>
                                      )}
                                    </span>
                                  );
                                })()}
                                <span className="font-mono tabular-nums">
                                  Média: <strong className="text-slate-900">{formatNumberBr(item.summary.mediaGeral, 2)}</strong>
                                </span>
                                <span className="font-mono tabular-nums">
                                  AOE: <strong className="text-slate-900">{item.aoe.aoeFaltas}f</strong>
                                  {item.aoe.faltasCompensadas > 0 ? ` (-${item.aoe.faltasCompensadas} comp. = ${item.aoe.faltasLiquidas} líq.)` : ''}
                                </span>
                              </div>

                              {item.summary.ajustesConselho.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                  {item.summary.ajustesConselho.map(adj => (
                                    <span
                                      key={adj.key}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-900 font-semibold"
                                      title={`Justificativa: ${adj.justificativa} · Por: ${adj.ajustadoPor}`}
                                    >
                                      <Gavel className="w-3 h-3 text-indigo-600" />
                                      <span>
                                        {abbreviateDisciplineName(adj.nome)}: {adj.combinedLabel}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              )}

                              {item.summary.vermelhasDisciplinas.length > 0 && (
                                <div className="text-[11px] text-rose-700 leading-snug">
                                  <strong className="font-semibold">Abaixo de {formatNumberBr(activeMediaCorte, 1)}:</strong>{' '}
                                  {item.summary.vermelhasDisciplinas
                                    .map(d => `${abbreviateDisciplineName(d.nome)} (${formatNumberBr(d.nota, 1)})`)
                                    .join(' · ')}
                                </div>
                              )}

                              {item.hasDua && (() => {
                                const paee = paeeByStudentId.get(item.student.id);
                                const mergedLabels = Array.from(
                                  new Set([
                                    ...(paee?.estrategiasDua || []),
                                    ...(Array.isArray(item.student.duaTags) ? item.student.duaTags : []),
                                    paee?.estrategiasAvaliacao?.trim() || item.student.duaNeeds?.trim() || '',
                                  ].filter(Boolean))
                                );
                                return (
                                  <div className="text-[11px] text-violet-800 bg-violet-50/70 border border-violet-100 rounded-lg px-2 py-1 leading-snug">
                                    <strong>
                                      {paee ? 'PAEE / Conferência DUA:' : 'Conferência DUA / Adaptações:'}
                                    </strong>{' '}
                                    {mergedLabels.join(' · ') ||
                                      'Estudante sinalizado para acompanhamento DUA / Adaptações avaliativas.'}
                                  </div>
                                );
                              })()}
                            </div>

                            {/* Campo Rápido de Parecer / Encaminhamento do Conselho */}
                            <div className="xl:w-[440px] shrink-0 space-y-2 border-t xl:border-t-0 xl:border-l border-slate-100 pt-2 xl:pt-0 xl:pl-3">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                  Parecer / Encaminhamento do Conselho
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openCouncilModal(item.student)}
                                  className="text-[10px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                                >
                                  Abrir completo
                                </button>
                              </div>

                              <div className="flex flex-wrap gap-1">
                                {quickChipOptions.map(opt => {
                                  const selected = existingReferrals.includes(opt);
                                  return (
                                    <button
                                      key={opt}
                                      type="button"
                                      disabled={!canEditCouncilParecer || isSavingThis}
                                      onClick={() => {
                                        const nextRefs = selected
                                          ? existingReferrals.filter(x => x !== opt)
                                          : [...existingReferrals, opt];
                                        void handleQuickSaveCouncilParecer(item.student, {
                                          encaminhamentos: nextRefs,
                                        });
                                      }}
                                      className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold transition-colors ${
                                        selected
                                          ? 'bg-indigo-600 border-indigo-600 text-white'
                                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-indigo-300'
                                      } ${
                                        canEditCouncilParecer
                                          ? 'cursor-pointer'
                                          : 'opacity-60 cursor-not-allowed'
                                      }`}
                                    >
                                      {opt}
                                    </button>
                                  );
                                })}
                              </div>

                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  disabled={!canEditCouncilParecer || isSavingThis}
                                  value={currentDraftObs}
                                  onChange={e =>
                                    setQuickParecerDrafts(prev => ({
                                      ...prev,
                                      [item.student.id]: e.target.value,
                                    }))
                                  }
                                  onKeyDown={e => {
                                    if (e.key === 'Enter' && canEditCouncilParecer) {
                                      e.preventDefault();
                                      void handleQuickSaveCouncilParecer(item.student, {
                                        observacao: e.currentTarget.value,
                                      });
                                    }
                                  }}
                                  placeholder={
                                    canEditCouncilParecer
                                      ? 'Digite parecer rápido do Conselho e pressione Enter...'
                                      : 'Aguardando Gestão/PAAC fechar a síntese para deliberação...'
                                  }
                                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-50 disabled:text-slate-500"
                                />
                                {canEditCouncilParecer && (
                                  <button
                                    type="button"
                                    disabled={isSavingThis}
                                    onClick={() =>
                                      void handleQuickSaveCouncilParecer(item.student, {
                                        observacao: currentDraftObs,
                                      })
                                    }
                                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
                                    title="Salvar parecer rápido do Conselho"
                                  >
                                    <Send className="w-3 h-3" />
                                    <span>{isSavingThis ? '...' : 'Salvar'}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            {/* Barra de controles */}
            <div className="p-4 border-b border-slate-200 space-y-3">
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="flex items-center gap-2">
                    <label htmlFor="sintese-class-select" className="text-xs font-semibold text-slate-600 whitespace-nowrap">
                      Turma:
                    </label>
                    <select
                      id="sintese-class-select"
                      value={activeClass?.id || ''}
                      onChange={e => setSelectedClassId(e.target.value)}
                      className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 min-w-[190px]"
                    >
                      {myClasses.length > 0 && (
                        <optgroup label="Minhas Turmas Atribuídas (Equipe)">
                          {myClasses.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.name} {c.grade ? `— ${c.grade}` : ''}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label={myClasses.length > 0 ? 'Outras Turmas da Escola' : 'Turmas da Escola'}>
                        {otherClasses.map(c => (
                          <option key={c.id} value={c.id}>
                            {c.name} {c.grade ? `— ${c.grade}` : ''}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>

                  {isProfessor && (
                    <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setProfessorScope('minhas')}
                        className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                          professorScope === 'minhas' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Minhas Disciplinas
                      </button>
                      <button
                        type="button"
                        onClick={() => setProfessorScope('completa')}
                        className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                          professorScope === 'completa' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Planilha Completa ({activeClassDisciplines.length})
                      </button>
                    </div>
                  )}

                  {/* Toggle Modelo Completo (Nota | Falta | AC) vs Compacto (Só Notas) */}
                  <button
                    type="button"
                    onClick={() => setShowSubCols(v => !v)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                      showSubCols
                        ? 'bg-indigo-50 border-indigo-200 text-indigo-800'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                    title="Alternar entre as 3 subcolunas oficiais (Nota, Falta e AC) ou modo compacto apenas com Notas"
                  >
                    <Columns3 className="w-3.5 h-3.5" />
                    <span>{showSubCols ? 'Nota · Falta · AC' : 'Só Notas'}</span>
                  </button>

                  {activeSheet?.fechado ? (
                    <span className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-800 flex items-center gap-1 whitespace-nowrap">
                      <Lock className="w-3.5 h-3.5" />
                      Fechado
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-800 flex items-center gap-1 whitespace-nowrap">
                      <Unlock className="w-3 h-3" />
                      Aberto
                    </span>
                  )}
                </div>

                {/* Ações */}
                <div className="flex flex-wrap items-center gap-2">
                  {isGestaoOrAdmin && activeClass && (
                    <button
                      type="button"
                      onClick={handleToggleSheetLock}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
                        activeSheet?.fechado
                          ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                          : 'border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-700'
                      }`}
                    >
                      {activeSheet?.fechado ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                      <span>
                        {activeSheet?.fechado ? 'Reabrir Síntese' : 'Fechar Síntese'}
                      </span>
                    </button>
                  )}

                  {activeClass && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          exportClassSynthesisPdf({
                            schoolName,
                            anoLetivo: selectedYear,
                            bimestre: selectedBimester,
                            cls: activeClass,
                            students: classStudentsAll,
                            disciplines: activeClassDisciplines,
                            sheet: activeSheet,
                            mediaCorte: activeMediaCorte,
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>PDF Síntese</span>
                      </button>

                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setShowSheetMoreActions(prev => !prev)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                          <span>Mais opções</span>
                          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showSheetMoreActions ? 'rotate-180' : ''}`} />
                        </button>

                        {showSheetMoreActions && (
                          <div className="absolute right-0 mt-1.5 w-56 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-30">
                            <button
                              type="button"
                              onClick={() => {
                                setShowSheetMoreActions(false);
                                handleOpenSedMirror('all');
                              }}
                              className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                            >
                              <ListChecks className="w-3.5 h-3.5 text-sky-600" />
                              <span>Espelho SED</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setShowSheetMoreActions(false);
                                setIsAtaModalOpen(true);
                              }}
                              className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                            >
                              <ScrollText className="w-3.5 h-3.5 text-indigo-600" />
                              <span>Ata do Conselho (PDF)</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setShowSheetMoreActions(false);
                                exportClassSynthesisExcel({
                                  schoolName,
                                  anoLetivo: selectedYear,
                                  bimestre: selectedBimester,
                                  cls: activeClass,
                                  students: classStudentsAll,
                                  disciplines: activeClassDisciplines,
                                  sheet: activeSheet,
                                  mediaCorte: activeMediaCorte,
                                });
                              }}
                              className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5 text-emerald-600" />
                              <span>Exportar Excel</span>
                            </button>

                            {isGestaoOrAdmin && (
                              <>
                                <div className="my-1 border-t border-slate-100" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowSheetMoreActions(false);
                                    setIsAddDiscOpen(true);
                                  }}
                                  className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                >
                                  <Plus className="w-3.5 h-3.5 text-slate-600" />
                                  <span>Adicionar Disciplina</span>
                                </button>

                                <div className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs text-slate-600">
                                  <span className="font-semibold">Média de corte</span>
                                  <select
                                    aria-label="Média de corte"
                                    value={activeMediaCorte}
                                    onChange={e => handleChangeMediaCorte(Number(e.target.value))}
                                    className="px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800 tabular-nums"
                                  >
                                    <option value={5}>5,0</option>
                                    <option value={6}>6,0</option>
                                    <option value={7}>7,0</option>
                                  </select>
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Faixa de título oficial + busca */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pt-2.5 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={studentSearch}
                      onChange={e => setStudentSearch(e.target.value)}
                      placeholder="Buscar estudante ou RA..."
                      className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 w-52"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowOnlyRedStudents(v => !v)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                      showOnlyRedStudents
                        ? 'bg-rose-50 border-rose-300 text-rose-700'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Filter className="w-3.5 h-3.5" />
                    <span>Abaixo de {formatNumberBr(activeMediaCorte, 1)}</span>
                  </button>
                </div>

                {activeClass && (
                  <div className="text-xs font-bold text-slate-800">
                    {activeClass.name}
                    {activeClass.grade ? ` (${activeClass.grade})` : ''} — Sínteses do {BIMESTER_LABELS[selectedBimester]} - {selectedYear}
                  </div>
                )}

                <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold">
                    Vermelho &lt; {formatNumberBr(activeMediaCorte, 1)}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 font-semibold">
                    Âmbar {formatNumberBr(activeMediaCorte, 1)}–{formatNumberBr(Math.min(10, activeMediaCorte + 0.9), 1)}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 font-semibold">
                    Verde ≥ {formatNumberBr(Math.min(10, activeMediaCorte + 1), 1)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Teclado: Enter / Setas (0 a 10)</span>
                  <span aria-hidden="true">·</span>
                  <span>Conceitos: ET, EP, ES, EN, NC</span>
                </div>
              </div>

              {activeSheet?.fechado && (
                <div className="px-3.5 py-2.5 rounded-xl bg-indigo-50/95 border border-indigo-200 text-xs text-indigo-950 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Gavel className="w-4 h-4 text-indigo-700 shrink-0" />
                    <span>
                      <strong>
                        {isCouncilLiveMode
                          ? 'Conselho ao Vivo ativo'
                          : 'Síntese fechada para Conselho'}
                      </strong>
                      {activeSheet.fechadoPor ? ` (${activeSheet.fechadoPor})` : ''}.{' '}
                      {isCouncilLiveMode
                        ? 'Clique em qualquer nota para ajustar pelo colegiado.'
                        : 'Edição docente bloqueada.'}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Tabela Oficial de Alta Densidade (Espelho da Planilha) */}
            {!activeClass ? (
              <div className="p-10 text-center text-sm text-slate-500">
                Nenhuma turma cadastrada.
              </div>
            ) : filteredActiveStudents.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                Nenhum estudante encontrado com os filtros atuais.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[70vh]">
                <table className="w-full border-collapse text-[11px]">
                  <thead className="sticky top-0 z-20">
                    {/* LINHA 1 DO CABEÇALHO: SUPER-CABEÇALHO POR ÁREA DE CONHECIMENTO + CONTROLE */}
                    <tr className="border-b border-slate-300">
                      <th
                        colSpan={3}
                        className="sticky left-0 z-30 bg-white px-3 py-1.5 text-left font-bold text-slate-900 border-r border-slate-300 text-xs"
                      >
                        {schoolName}
                      </th>

                      {visibleAreaGroups.map((grp, gIdx) => {
                        const style = AREA_STYLES[grp.area];
                        return (
                          <th
                            key={`${grp.area}-${gIdx}`}
                            colSpan={grp.items.length * colSpanPerDisc}
                            className={`px-2 py-1.5 text-center font-bold border-r border-slate-300 text-xs ${style.headerBg} ${style.headerText}`}
                          >
                            {grp.area}
                          </th>
                        );
                      })}

                      <th
                        colSpan={6}
                        className="px-2 py-1.5 text-center font-bold border-l border-slate-300 text-xs bg-rose-200/80 text-rose-950"
                      >
                        Controle
                      </th>
                    </tr>

                    {/* LINHA 2 DO CABEÇALHO: NOMES DAS DISCIPLINAS + AÇÕES SF/COLAR */}
                    <tr className="border-b border-slate-300">
                      <th
                        rowSpan={2}
                        className="sticky left-0 z-30 bg-slate-100 px-2 py-2 text-center font-bold text-slate-700 border-r border-slate-300 w-9 min-w-[36px]"
                      >
                        Nº
                      </th>
                      <th
                        rowSpan={2}
                        className="sticky left-[36px] z-30 bg-slate-100 px-2.5 py-2 text-left font-bold text-slate-800 border-r border-slate-300 min-w-[215px]"
                      >
                        Nome do(a) Estudante
                      </th>
                      <th
                        rowSpan={2}
                        className="bg-sky-50 px-2 py-1.5 text-center font-bold text-sky-950 border-r-2 border-slate-300 min-w-[156px]"
                        title={`Faltas registradas pela AOE entre ${bimesterDateRange.startDate} e ${bimesterDateRange.endDate}, descontando Faltas Compensadas (alerta acima de 25%)`}
                      >
                        <div>Frequência no Bimestre</div>
                        <div className="text-[9px] font-medium text-sky-700 mt-0.5">
                          AOE · Faltas Comp. · % Líq.
                        </div>
                      </th>

                      {visibleDisciplines.map(disc => {
                        const editable = canEditDiscipline(disc);
                        const area = disc.area || inferDisciplineArea(disc.nome);
                        const style = AREA_STYLES[area];
                        return (
                          <th
                            key={disc.key}
                            colSpan={colSpanPerDisc}
                            className={`px-1.5 py-1.5 text-center border-r border-slate-300 align-top ${style.subBg}`}
                          >
                            <div className="flex items-center justify-center gap-1">
                              <span
                                className="font-bold text-slate-900 whitespace-nowrap"
                                title={`${disc.nome}${disc.professorNome ? ` — Prof. ${disc.professorNome}` : ''}`}
                              >
                                {abbreviateDisciplineName(disc.nome)}
                              </span>
                              {isGestaoOrAdmin && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveDiscipline(disc)}
                                  className="text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                                  title={`Remover ${disc.nome}`}
                                >
                                  <Trash2 className="w-2.5 h-2.5" />
                                </button>
                              )}
                            </div>

                            {/* Botões compactos SF (Sala do Futuro) e Colar */}
                            <div className="mt-1 flex items-center justify-center gap-1">
                              <button
                                type="button"
                                disabled={!editable}
                                onClick={() => handleToggleSalaDoFuturo(disc)}
                                title={
                                  disc.salaDoFuturoLancado
                                    ? `Lançado na Sala do Futuro${disc.salaDoFuturoPor ? ` por ${disc.salaDoFuturoPor}` : ''}`
                                    : 'Confirmar lançamento na Sala do Futuro'
                                }
                                className={`px-1 py-0.5 rounded text-[9px] font-bold flex items-center gap-0.5 transition-colors ${
                                  disc.salaDoFuturoLancado
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-white/90 border border-slate-300 text-slate-600 hover:text-slate-900'
                                } ${editable ? 'cursor-pointer' : 'opacity-50 cursor-default'}`}
                              >
                                <Check className="w-2.5 h-2.5" />
                                <span>SF</span>
                              </button>

                              {editable && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPasteModalDisc(disc);
                                    setPasteRawText('');
                                  }}
                                  title={`Colar Nota (ou Nota + Falta + AC) do Excel em ${disc.nome}`}
                                  className="px-1 py-0.5 rounded bg-white/90 border border-slate-300 hover:border-indigo-400 hover:text-indigo-700 text-slate-600 text-[9px] font-semibold flex items-center gap-0.5 cursor-pointer"
                                >
                                  <ClipboardPaste className="w-2.5 h-2.5" />
                                  <span>Colar</span>
                                </button>
                              )}
                            </div>
                          </th>
                        );
                      })}

                      <th
                        colSpan={4}
                        className="px-2 py-1.5 text-center font-bold text-rose-950 bg-rose-100/90 border-l border-r border-slate-300"
                      >
                        Faltas
                      </th>
                      <th
                        colSpan={2}
                        className="px-2 py-1.5 text-center font-bold text-rose-950 bg-rose-100/90"
                      >
                        Síntese
                      </th>
                    </tr>

                    {/* LINHA 3 DO CABEÇALHO: SUB-COLUNAS NOTA | FALTA | AC */}
                    <tr className="border-b-2 border-slate-300 bg-slate-50 text-[10px] font-bold text-slate-700">
                      {visibleDisciplines.map(disc => (
                        <React.Fragment key={`${disc.key}-sub`}>
                          <th className="px-1 py-1 text-center border-r border-slate-200 min-w-[44px] text-blue-900 bg-slate-50">
                            Nota
                          </th>
                          {showSubCols && (
                            <>
                              <th className="px-1 py-1 text-center border-r border-slate-200 min-w-[38px] text-amber-900 bg-slate-50">
                                Falta
                              </th>
                              <th className="px-1 py-1 text-center border-r border-slate-300 min-w-[36px] text-teal-900 bg-slate-50">
                                AC
                              </th>
                            </>
                          )}
                        </React.Fragment>
                      ))}

                      <th className="px-1.5 py-1 text-center border-l border-r border-slate-200 bg-rose-50/70 min-w-[42px]">
                        Falta
                      </th>
                      <th className="px-1.5 py-1 text-center border-r border-slate-200 bg-rose-50/70 min-w-[36px]">
                        AC
                      </th>
                      <th className="px-1.5 py-1 text-center border-r border-slate-200 bg-rose-50/70 min-w-[42px]">
                        Total
                      </th>
                      <th className="px-1.5 py-1 text-center border-r border-slate-300 bg-rose-50/70 min-w-[52px]">
                        %
                      </th>
                      <th className="px-1.5 py-1 text-center border-r border-slate-200 bg-rose-50/70 min-w-[54px]">
                        Média
                      </th>
                      <th className="px-1.5 py-1 text-center bg-rose-50/70 min-w-[36px]" title="Registro do Conselho de Classe">
                        Obs.
                      </th>
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-slate-200">
                    {filteredActiveStudents.map((stu, rowIdx) => {
                      const rollNum = rollNumberMap.get(stu.id) || rowIdx + 1;
                      const summary =
                        activeClassSummaries.get(stu.id) ||
                        computeStudentBimesterSummary(stu, activeSheet, activeClassDisciplines, activeMediaCorte);
                      const council = activeSheet?.conselhoNotas?.[stu.id];
                      const hasCouncilNote = Boolean(
                        council?.observacao || (council?.encaminhamentos && council.encaminhamentos.length > 0)
                      );
                      const highAbs = summary.pctFaltas !== null && summary.pctFaltas > 25;
                      const aoe =
                        aoeAttendanceByStudentId.get(stu.id) ||
                        computeStudentAoeBimesterAttendance({
                          student: stu,
                          records: [],
                          classDistinctDaysCount: 0,
                          estimatedSchoolDays: estimatedBimesterDays,
                          faltasCompensadas: council?.faltasCompensadas ?? 0,
                        });
                      const compVal = Object.prototype.hasOwnProperty.call(draftCompensadas, stu.id)
                        ? draftCompensadas[stu.id]
                        : council?.faltasCompensadas
                        ? String(council.faltasCompensadas)
                        : '';
                      const isDuaStudent = Boolean(
                        stu.duaEnabled ||
                          (Array.isArray(stu.duaTags) && stu.duaTags.length > 0) ||
                          (stu.duaNeeds && stu.duaNeeds.trim().length > 0) ||
                          paeeByStudentId.has(stu.id)
                      );

                      return (
                        <tr key={stu.id} className="hover:bg-blue-50/30 transition-colors">
                          {/* Nº real da chamada */}
                          <td className="sticky left-0 z-10 bg-white px-2 py-1 text-center font-mono tabular-nums text-slate-600 border-r border-slate-200">
                            {rollNum}
                          </td>

                          {/* Nome do(a) Estudante + selo discreto DUA / Inclusão */}
                          <td className="sticky left-[36px] z-10 bg-white px-2.5 py-1 border-r border-slate-300">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <div
                                className="font-medium text-slate-900 truncate max-w-[160px]"
                                title={`${stu.name} · RA ${stu.ra || '—'}${stu.tutor ? ` · Tutor PEI: ${stu.tutor}` : ''}`}
                              >
                                {stu.name}
                              </div>
                              {isDuaStudent && (
                                <span
                                  className="px-1.5 py-0.5 rounded bg-violet-100 text-violet-800 text-[9px] font-bold whitespace-nowrap shrink-0"
                                  title={
                                    [...(stu.duaTags || []), stu.duaNeeds || '']
                                      .filter(Boolean)
                                      .join(' · ') || 'Estudante DUA / Inclusão'
                                  }
                                >
                                  DUA
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Coluna Consolidada: Frequência no Bimestre (AOE) + Faltas Compensadas + Alerta > 25% */}
                          <td
                            className={`px-1.5 py-1 border-r-2 border-slate-300 align-middle ${
                              aoe.alertaFrequencia ? 'bg-rose-50/90' : 'bg-sky-50/35'
                            }`}
                            title={`AOE no bimestre: ${aoe.aoeFaltas} falta(s) em ${aoe.diasLetivosBase} dia(s) base · Compensadas: ${aoe.faltasCompensadas} · Líquidas: ${aoe.faltasLiquidas} (${aoe.pctFaltasLiquidas.toFixed(1).replace('.', ',')}%)`}
                          >
                            <div className="flex items-center justify-between gap-1 text-[10px] leading-tight">
                              <span className="font-mono tabular-nums text-slate-700 font-semibold">
                                AOE: {aoe.aoeFaltas}f
                              </span>
                              <span
                                className={`font-mono tabular-nums font-bold ${
                                  aoe.alertaFrequencia
                                    ? 'text-rose-700'
                                    : aoe.pctFaltasLiquidas >= 20
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                                }`}
                              >
                                {aoe.pctFaltasLiquidas.toFixed(1).replace('.', ',')}%
                              </span>
                              {aoe.alertaFrequencia && (
                                <span
                                  className="px-1 py-0.5 rounded bg-rose-600 text-white text-[9px] font-bold inline-flex items-center gap-0.5"
                                  title="Alerta: percentual de faltas líquidas ultrapassou 25%"
                                >
                                  <AlertTriangle className="w-2.5 h-2.5" />
                                  &gt;25%
                                </span>
                              )}
                            </div>

                            <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px]">
                              <span className="text-slate-500 whitespace-nowrap">Comp.:</span>
                              {canEditCompensadas ? (
                                <input
                                  ref={el => {
                                    compRefs.current[stu.id] = el;
                                  }}
                                  type="text"
                                  inputMode="numeric"
                                  value={compVal}
                                  placeholder="0"
                                  aria-label={`Faltas compensadas de ${stu.name}`}
                                  onFocus={e => {
                                    setDraftCompensadas(prev => ({
                                      ...prev,
                                      [stu.id]: council?.faltasCompensadas ? String(council.faltasCompensadas) : '',
                                    }));
                                    e.currentTarget.select();
                                  }}
                                  onChange={e =>
                                    setDraftCompensadas(prev => ({ ...prev, [stu.id]: e.target.value }))
                                  }
                                  onBlur={e => void commitFaltasCompensadas(stu, e.target.value)}
                                  onKeyDown={e => {
                                    if (e.key === 'Enter' || e.key === 'ArrowDown') {
                                      e.preventDefault();
                                      void commitFaltasCompensadas(stu, e.currentTarget.value);
                                      const nextRow = filteredActiveStudents[rowIdx + 1];
                                      if (nextRow) {
                                        const el = compRefs.current[nextRow.id];
                                        el?.focus();
                                        el?.select();
                                      }
                                    } else if (e.key === 'ArrowUp') {
                                      e.preventDefault();
                                      void commitFaltasCompensadas(stu, e.currentTarget.value);
                                      const prevRow = filteredActiveStudents[rowIdx - 1];
                                      if (prevRow) {
                                        const el = compRefs.current[prevRow.id];
                                        el?.focus();
                                        el?.select();
                                      }
                                    }
                                  }}
                                  className="w-10 h-5 px-1 text-center font-mono tabular-nums text-[10px] font-semibold text-teal-800 bg-white border border-slate-200 rounded focus:border-indigo-500 focus:outline-none"
                                />
                              ) : (
                                <span className="font-mono tabular-nums text-teal-800 font-semibold">
                                  {aoe.faltasCompensadas}
                                </span>
                              )}
                              <span className="font-mono tabular-nums text-[9px] text-slate-500 whitespace-nowrap">
                                Líq:{aoe.faltasLiquidas}
                              </span>
                            </div>
                          </td>

                          {/* Células Nota | Falta | AC por disciplina */}
                          {visibleDisciplines.map((disc, colIdx) => {
                            const savedCell = activeSheet?.notas?.[stu.id]?.[disc.key];
                            const eff = resolveEffectiveGrade(activeSheet, stu.id, disc.key);
                            const editable = canEditDiscipline(disc);
                            const canLiveAdjustThisCell = isCouncilLiveMode;

                            const notaKey = `${stu.id}|${disc.key}|nota`;
                            const faltaKey = `${stu.id}|${disc.key}|falta`;
                            const acKey = `${stu.id}|${disc.key}|ac`;

                            const notaVal = Object.prototype.hasOwnProperty.call(draftCells, notaKey)
                              ? draftCells[notaKey]
                              : savedCell?.valor
                              ? savedCell.codigoEspecial || formatGradeDisplay(savedCell)
                              : '';

                            const faltaVal = Object.prototype.hasOwnProperty.call(draftCells, faltaKey)
                              ? draftCells[faltaKey]
                              : savedCell?.faltas !== null && savedCell?.faltas !== undefined
                              ? String(savedCell.faltas)
                              : '';

                            const acVal = Object.prototype.hasOwnProperty.call(draftCells, acKey)
                              ? draftCells[acKey]
                              : savedCell?.ac !== null && savedCell?.ac !== undefined
                              ? String(savedCell.ac)
                              : '';

                            const gradeTier = getGradeVisualTier(eff.effectiveNumeric, activeMediaCorte);
                            const isConcept = Boolean(eff.effectiveSpecialCode);

                            const notaCellBg = eff.hasCouncilAdjustment
                              ? 'bg-indigo-50/90 ring-1 ring-inset ring-indigo-300'
                              : gradeTier === 'below'
                              ? 'bg-rose-50'
                              : gradeTier === 'borderline'
                              ? 'bg-amber-50'
                              : gradeTier === 'satisfactory'
                              ? 'bg-emerald-50/55'
                              : !editable && !canLiveAdjustThisCell
                              ? 'bg-slate-50/70'
                              : '';

                            const notaTextCls = eff.hasCouncilAdjustment
                              ? 'text-indigo-800 font-bold'
                              : gradeTier === 'below'
                              ? 'text-rose-700 font-bold'
                              : gradeTier === 'borderline'
                              ? 'text-amber-800 font-semibold'
                              : gradeTier === 'satisfactory'
                              ? 'text-emerald-800 font-semibold'
                              : isConcept
                              ? 'text-slate-800 font-bold'
                              : 'text-slate-800';

                            const councilTooltip = eff.hasCouncilAdjustment && eff.adjustment
                              ? `${eff.combinedReportLabel} · Justificativa: ${eff.adjustment.justificativa} · Por: ${eff.adjustment.ajustadoPor}${canLiveAdjustThisCell ? ' (clique para editar ou remover)' : ''}`
                              : canLiveAdjustThisCell
                              ? `Clique para lançar ajuste de Conselho em ${disc.nome} (preserva nota original: ${eff.originalDisplay})`
                              : undefined;

                            return (
                              <React.Fragment key={disc.key}>
                                {/* NOTA (Em fase de Conselho ao Vivo para Gestão/PAAC, preserva nota original e edita ajuste no conselhoNotas) */}
                                <td
                                  className={`p-0.5 text-center border-r border-slate-200 ${notaCellBg}`}
                                  title={councilTooltip}
                                >
                                  {canLiveAdjustThisCell ? (
                                    <button
                                      type="button"
                                      onClick={() => openCouncilAdjModal(stu, disc)}
                                      className="w-full min-h-[24px] px-1 py-0.5 rounded hover:bg-indigo-100/80 transition-colors flex flex-col items-center justify-center leading-tight cursor-pointer"
                                      aria-label={`Conselho ao Vivo: ajustar nota de ${stu.name} em ${disc.nome}`}
                                    >
                                      {eff.hasCouncilAdjustment ? (
                                        <>
                                          <span className="font-mono tabular-nums text-[10px] font-bold text-indigo-900 whitespace-nowrap">
                                            <span className="line-through text-slate-400 font-normal mr-0.5">
                                              {eff.originalDisplay}
                                            </span>
                                            →{eff.effectiveDisplay}
                                          </span>
                                          <span className="text-[8px] font-bold uppercase tracking-tight text-indigo-700 bg-indigo-100 px-1 rounded">
                                            Conselho
                                          </span>
                                        </>
                                      ) : (
                                        <span className={`font-mono tabular-nums text-[11px] ${notaTextCls}`}>
                                          {savedCell?.valor ? formatGradeDisplay(savedCell) : '—'}
                                        </span>
                                      )}
                                    </button>
                                  ) : eff.hasCouncilAdjustment ? (
                                    <div className="min-h-[24px] px-0.5 flex flex-col items-center justify-center leading-tight">
                                      <span className="font-mono tabular-nums text-[10px] font-bold text-indigo-900 whitespace-nowrap">
                                        <span className="line-through text-slate-400 font-normal mr-0.5">
                                          {eff.originalDisplay}
                                        </span>
                                        →{eff.effectiveDisplay}
                                      </span>
                                      <span className="text-[8px] font-bold uppercase tracking-tight text-indigo-700 bg-indigo-100 px-1 rounded">
                                        Conselho
                                      </span>
                                    </div>
                                  ) : editable ? (
                                    <input
                                      ref={el => {
                                        cellRefs.current[notaKey] = el;
                                      }}
                                      type="text"
                                      inputMode="decimal"
                                      value={notaVal}
                                      placeholder=""
                                      aria-label={`Nota de ${stu.name} em ${disc.nome}`}
                                      onFocus={e => {
                                        setDraftCells(prev => ({
                                          ...prev,
                                          [notaKey]: savedCell?.valor ? savedCell.valor.replace('.', ',') : '',
                                        }));
                                        e.currentTarget.select();
                                      }}
                                      onChange={e => setDraftCells(prev => ({ ...prev, [notaKey]: e.target.value }))}
                                      onBlur={e => void commitCellField(stu.id, disc.key, 'nota', e.target.value)}
                                      onKeyDown={e => handleCellKeyDown(e, rowIdx, colIdx, stu.id, disc.key, 'nota')}
                                      className={`w-full h-6 px-0.5 text-center font-mono tabular-nums text-[11px] rounded border border-transparent focus:border-indigo-500 focus:bg-white focus:outline-none bg-transparent hover:bg-white/60 ${notaTextCls}`}
                                    />
                                  ) : (
                                    <span
                                      className={`inline-flex items-center justify-center h-6 font-mono tabular-nums text-[11px] ${notaTextCls}`}
                                    >
                                      {savedCell?.valor ? formatGradeDisplay(savedCell) : ''}
                                    </span>
                                  )}
                                </td>

                                {showSubCols && (
                                  <>
                                    {/* FALTA */}
                                    <td
                                      className={`p-0.5 text-center border-r border-slate-200 ${
                                        !editable ? 'bg-slate-50/70' : ''
                                      }`}
                                    >
                                      {editable ? (
                                        <input
                                          ref={el => {
                                            cellRefs.current[faltaKey] = el;
                                          }}
                                          type="text"
                                          inputMode="numeric"
                                          value={faltaVal}
                                          placeholder=""
                                          aria-label={`Faltas de ${stu.name} em ${disc.nome}`}
                                          onFocus={e => {
                                            setDraftCells(prev => ({
                                              ...prev,
                                              [faltaKey]:
                                                savedCell?.faltas !== null && savedCell?.faltas !== undefined
                                                  ? String(savedCell.faltas)
                                                  : '',
                                            }));
                                            e.currentTarget.select();
                                          }}
                                          onChange={e =>
                                            setDraftCells(prev => ({ ...prev, [faltaKey]: e.target.value }))
                                          }
                                          onBlur={e => void commitCellField(stu.id, disc.key, 'falta', e.target.value)}
                                          onKeyDown={e => handleCellKeyDown(e, rowIdx, colIdx, stu.id, disc.key, 'falta')}
                                          className="w-full h-6 px-0.5 text-center font-mono tabular-nums text-[11px] text-amber-700 font-medium rounded border border-transparent focus:border-amber-500 focus:bg-white focus:outline-none bg-transparent hover:bg-amber-50/50"
                                        />
                                      ) : (
                                        <span className="inline-flex items-center justify-center h-6 font-mono tabular-nums text-[11px] text-amber-700">
                                          {faltaVal}
                                        </span>
                                      )}
                                    </td>

                                    {/* AC (Ausências Compensadas) */}
                                    <td
                                      className={`p-0.5 text-center border-r border-slate-300 ${
                                        !editable ? 'bg-slate-50/70' : ''
                                      }`}
                                    >
                                      {editable ? (
                                        <input
                                          ref={el => {
                                            cellRefs.current[acKey] = el;
                                          }}
                                          type="text"
                                          inputMode="numeric"
                                          value={acVal}
                                          placeholder=""
                                          aria-label={`AC de ${stu.name} em ${disc.nome}`}
                                          onFocus={e => {
                                            setDraftCells(prev => ({
                                              ...prev,
                                              [acKey]:
                                                savedCell?.ac !== null && savedCell?.ac !== undefined
                                                  ? String(savedCell.ac)
                                                  : '',
                                            }));
                                            e.currentTarget.select();
                                          }}
                                          onChange={e => setDraftCells(prev => ({ ...prev, [acKey]: e.target.value }))}
                                          onBlur={e => void commitCellField(stu.id, disc.key, 'ac', e.target.value)}
                                          onKeyDown={e => handleCellKeyDown(e, rowIdx, colIdx, stu.id, disc.key, 'ac')}
                                          className="w-full h-6 px-0.5 text-center font-mono tabular-nums text-[11px] text-teal-700 font-medium rounded border border-transparent focus:border-teal-500 focus:bg-white focus:outline-none bg-transparent hover:bg-teal-50/50"
                                        />
                                      ) : (
                                        <span className="inline-flex items-center justify-center h-6 font-mono tabular-nums text-[11px] text-teal-700">
                                          {acVal}
                                        </span>
                                      )}
                                    </td>
                                  </>
                                )}
                              </React.Fragment>
                            );
                          })}

                          {/* BLOCO DIREITO: CONTROLE (Falta | AC | Total | % | Média | Obs.) */}
                          <td
                            className={`px-1.5 py-1 text-center border-l border-r border-slate-200 font-mono tabular-nums ${
                              highAbs ? 'bg-rose-100/80 text-rose-800 font-bold' : 'text-slate-700'
                            }`}
                          >
                            {summary.totalFaltas}
                          </td>
                          <td
                            className={`px-1.5 py-1 text-center border-r border-slate-200 font-mono tabular-nums ${
                              highAbs ? 'bg-rose-100/80 text-rose-800' : 'text-teal-700'
                            }`}
                          >
                            {summary.totalAC}
                          </td>
                          <td
                            className={`px-1.5 py-1 text-center border-r border-slate-200 font-mono tabular-nums font-semibold ${
                              highAbs ? 'bg-rose-100/80 text-rose-800 font-bold' : 'text-slate-900'
                            }`}
                          >
                            {summary.faltasLiquidas}
                          </td>
                          <td
                            className={`px-1.5 py-1 text-center border-r border-slate-300 font-mono tabular-nums ${
                              highAbs ? 'bg-rose-100 text-rose-800 font-bold' : 'text-slate-700'
                            }`}
                            title={
                              classFooterControl.totalAulasDadas === 0
                                ? 'Preencha a linha Aulas Dadas no rodapé para calcular o percentual de faltas'
                                : `${summary.faltasLiquidas} faltas líquidas em ${classFooterControl.totalAulasDadas} aulas dadas`
                            }
                          >
                            {summary.pctFaltas !== null ? `${summary.pctFaltas.toFixed(1).replace('.', ',')}%` : '—'}
                          </td>
                          <td
                            className={`px-1.5 py-1 text-center border-r border-slate-200 font-mono tabular-nums font-bold ${
                              summary.mediaGeral !== null && summary.mediaGeral < activeMediaCorte
                                ? 'bg-rose-50 text-rose-700'
                                : 'text-slate-900'
                            }`}
                          >
                            {formatNumberBr(summary.mediaGeral, 2)}
                          </td>
                          <td className="px-1 py-1 text-center">
                            <button
                              type="button"
                              onClick={() => openCouncilModal(stu)}
                              title={hasCouncilNote ? 'Ver/editar registro do Conselho' : 'Adicionar registro do Conselho'}
                              className={`p-1 rounded transition-colors cursor-pointer ${
                                hasCouncilNote
                                  ? 'text-indigo-700 bg-indigo-50 hover:bg-indigo-100'
                                  : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <MessageSquareText className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>

                  {/* =========================================================== */}
                  {/* RODAPÉ OFICIAL (4 LINHAS IGUAIS À PLANILHA DE REFERÊNCIA)   */}
                  {/* =========================================================== */}
                  <tfoot className="border-t-2 border-slate-400 text-[11px]">
                    {/* LINHA 1: AULAS DADAS + T AULAS */}
                    <tr className="bg-amber-50/70 border-b border-slate-300">
                      <td
                        colSpan={3}
                        className="sticky left-0 z-10 bg-amber-50 px-3 py-1.5 text-right font-bold text-slate-800 border-r border-slate-300"
                      >
                        Aulas Dadas
                      </td>
                      {visibleDisciplines.map(disc => {
                        const editable = canEditDiscipline(disc);
                        const val = Object.prototype.hasOwnProperty.call(draftAulasDadas, disc.key)
                          ? draftAulasDadas[disc.key]
                          : disc.aulasDadas !== null && disc.aulasDadas !== undefined
                          ? String(disc.aulasDadas)
                          : '';
                        return (
                          <td
                            key={`aulas-${disc.key}`}
                            colSpan={colSpanPerDisc}
                            className="px-1 py-1 text-center border-r border-slate-300"
                          >
                            {editable ? (
                              <input
                                type="text"
                                inputMode="numeric"
                                value={val}
                                placeholder="0"
                                aria-label={`Aulas dadas em ${disc.nome}`}
                                onFocus={e => {
                                  setDraftAulasDadas(prev => ({
                                    ...prev,
                                    [disc.key]:
                                      disc.aulasDadas !== null && disc.aulasDadas !== undefined
                                        ? String(disc.aulasDadas)
                                        : '',
                                  }));
                                  e.currentTarget.select();
                                }}
                                onChange={e =>
                                  setDraftAulasDadas(prev => ({ ...prev, [disc.key]: e.target.value }))
                                }
                                onBlur={e => void commitAulasDadas(disc, e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter') {
                                    e.currentTarget.blur();
                                  }
                                }}
                                className="w-14 h-6 text-center font-mono tabular-nums font-bold text-slate-900 bg-white/80 border border-amber-200 rounded focus:border-indigo-500 focus:outline-none"
                              />
                            ) : (
                              <span className="font-mono tabular-nums font-bold text-slate-800">
                                {disc.aulasDadas ?? '—'}
                              </span>
                            )}
                          </td>
                        );
                      })}
                      <td
                        colSpan={3}
                        className="px-2 py-1.5 text-center font-mono tabular-nums font-bold text-slate-900 border-l border-r border-slate-300"
                      >
                        {classFooterControl.totalAulasDadas > 0 ? classFooterControl.totalAulasDadas : '—'}
                      </td>
                      <td colSpan={3} className="px-2 py-1.5 text-left font-bold text-slate-700">
                        T Aulas
                      </td>
                    </tr>

                    {/* LINHA 2: SÍNTESE MÉDIA DA DISCIPLINA + SÍNTESES MÉDIA */}
                    <tr className="bg-slate-100/90 border-b border-slate-300">
                      <td
                        colSpan={3}
                        className="sticky left-0 z-10 bg-slate-100 px-3 py-1.5 text-right font-bold text-slate-800 border-r border-slate-300"
                      >
                        Síntese Média da Disciplina
                      </td>
                      {visibleDisciplines.map(disc => {
                        const st = activeDisciplineStatsMap.get(disc.key);
                        const lowAvg = st?.mediaTurma !== null && st?.mediaTurma !== undefined && st.mediaTurma < activeMediaCorte;
                        return (
                          <td
                            key={`media-${disc.key}`}
                            colSpan={colSpanPerDisc}
                            className={`px-1 py-1.5 text-center font-mono tabular-nums font-bold border-r border-slate-300 ${
                              lowAvg ? 'text-rose-700' : 'text-slate-900'
                            }`}
                          >
                            {formatNumberBr(st?.mediaTurma, 2)}
                          </td>
                        );
                      })}
                      <td
                        colSpan={3}
                        className="px-2 py-1.5 text-center font-mono tabular-nums font-bold text-slate-900 border-l border-r border-slate-300"
                      >
                        {formatNumberBr(classFooterControl.sinteseMediaGeral, 2)}
                      </td>
                      <td colSpan={3} className="px-2 py-1.5 text-left font-bold text-slate-700">
                        Sínteses Média
                      </td>
                    </tr>

                    {/* LINHA 3: NOME DO PROFESSOR(A) + FALTA MÉDIA */}
                    <tr className="bg-white border-b border-slate-300">
                      <td
                        colSpan={3}
                        className="sticky left-0 z-10 bg-white px-3 py-1.5 text-right font-bold text-slate-700 border-r border-slate-300"
                      >
                        Nome do Professor(a)
                      </td>
                      {visibleDisciplines.map(disc => (
                        <td
                          key={`prof-${disc.key}`}
                          colSpan={colSpanPerDisc}
                          className="px-1.5 py-1.5 text-center text-[10px] font-medium text-slate-700 border-r border-slate-300 truncate max-w-[115px]"
                          title={disc.professorNome || 'Sem docente atribuído em Equipe'}
                        >
                          {disc.professorNome ? disc.professorNome.split(' ').slice(0, 2).join(' ') : '—'}
                        </td>
                      ))}
                      <td
                        colSpan={3}
                        className="px-2 py-1.5 text-center font-mono tabular-nums font-semibold text-slate-800 border-l border-r border-slate-300"
                      >
                        {classFooterControl.faltaMediaBruta !== null
                          ? `${classFooterControl.faltaMediaBruta.toFixed(2).replace('.', ',')}%`
                          : '—'}
                      </td>
                      <td colSpan={3} className="px-2 py-1.5 text-left font-semibold text-slate-700">
                        Falta Média
                      </td>
                    </tr>

                    {/* LINHA 4: QUANTIDADE DE ESTUDANTES ATIVOS + FALTA MÉDIA - AC */}
                    <tr className="bg-slate-50">
                      <td className="sticky left-0 z-10 bg-slate-50 px-2 py-1.5 text-center font-mono tabular-nums font-bold text-slate-900 border-r border-slate-200">
                        {activeStudentsInClass.length}
                      </td>
                      <td className="sticky left-[36px] z-10 bg-slate-50 px-2.5 py-1.5 text-left font-bold text-slate-800 border-r border-slate-300">
                        Quantidade de Estudantes Ativos
                      </td>
                      <td className="px-2 py-1.5 text-center border-r-2 border-slate-300 text-[10px] font-semibold">
                        {aoeAlertCountInClass > 0 ? (
                          <span className="text-rose-700 font-bold">
                            {aoeAlertCountInClass} alerta(s) AOE &gt;25%
                          </span>
                        ) : (
                          <span className="text-emerald-700">AOE sem alerta &gt;25%</span>
                        )}
                      </td>
                      <td
                        colSpan={visibleDisciplines.length * colSpanPerDisc}
                        className="px-3 py-1.5 text-left text-[11px] text-slate-500 border-r border-slate-300"
                      >
                        Sala do Futuro confirmada em{' '}
                        <strong className="font-mono tabular-nums text-slate-800">
                          {activeClassDisciplines.filter(d => d.salaDoFuturoLancado).length}/{activeClassDisciplines.length}
                        </strong>{' '}
                        componente(s)
                      </td>
                      <td
                        colSpan={3}
                        className="px-2 py-1.5 text-center font-mono tabular-nums font-bold text-slate-900 border-l border-r border-slate-300"
                      >
                        {classFooterControl.faltaMediaAcPct !== null
                          ? `${classFooterControl.faltaMediaAcPct.toFixed(2).replace('.', ',')}%`
                          : '—'}
                      </td>
                      <td colSpan={3} className="px-2 py-1.5 text-left font-bold text-slate-700">
                        Falta Média - AC
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          {/* BLOCO INFERIOR: ESTUDANTES TRANSFERIDOS (EXATAMENTE COMO NA PLANILHA OFICIAL) */}
          {activeClass && transferredStudentsInClass.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto max-w-md w-full">
              <div className="px-3.5 py-2 bg-slate-100 border-b border-slate-200 text-xs font-bold text-slate-800 flex items-center justify-between">
                <span>Estudantes Transferidos</span>
                <span className="font-mono tabular-nums text-slate-500">
                  {transferredStudentsInClass.length}
                </span>
              </div>
              <table className="w-full text-xs">
                <tbody className="divide-y divide-slate-100">
                  {transferredStudentsInClass.map(tr => (
                    <tr key={tr.id}>
                      <td className="px-3 py-1.5 w-10 text-center font-mono tabular-nums text-slate-500 border-r border-slate-200">
                        {rollNumberMap.get(tr.id) || '—'}
                      </td>
                      <td className="px-3 py-1.5 font-medium text-slate-700">{tr.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 2: PAINEL DO CONSELHO DE CLASSE & CONFERÊNCIA SALA DO FUTURO      */}
      {/* ===================================================================== */}
      {activeTab === 'conselho' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs font-semibold text-slate-500">Preenchimento da Síntese</div>
              <div className="text-2xl font-bold text-slate-900 mt-1 font-mono tabular-nums">
                {schoolWideAnalytics.pctGeralPreenchimento}%
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {BIMESTER_LABELS[selectedBimester]} · {selectedYear}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs font-semibold text-slate-500">Confirmados na Sala do Futuro</div>
              <div className="text-2xl font-bold text-emerald-700 mt-1 font-mono tabular-nums">
                {schoolWideAnalytics.totalSalaDoFuturoOk}/{schoolWideAnalytics.totalDisciplineSlots}
              </div>
              <div className="text-xs text-slate-500 mt-1">Componentes por turma conferidos</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs font-semibold text-slate-500">Síntese Média da Escola</div>
              <div className="text-2xl font-bold text-slate-900 mt-1 font-mono tabular-nums">
                {formatNumberBr(schoolWideAnalytics.mediaGeralEscola, 2)}
              </div>
              <div className="text-xs text-slate-500 mt-1">Média das notas numéricas lançadas</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs font-semibold text-slate-500">Estudantes em Alerta Crítico</div>
              <div className="text-2xl font-bold text-rose-700 mt-1 font-mono tabular-nums">
                {schoolWideAnalytics.totalCriticos}
              </div>
              <div className="text-xs text-slate-500 mt-1">3 ou mais notas abaixo da média</div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-sm font-bold text-slate-900">
                Acompanhamento de Lançamento por Turma &amp; Sala do Futuro
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Clique em qualquer turma para abrir a planilha oficial e conferir pendências por professor.
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-semibold">Turma</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Preenchimento</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Sala do Futuro</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Síntese Média</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Críticos (3+)</th>
                    <th className="px-4 py-2.5 text-left font-semibold">Componentes Pendentes</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {schoolWideAnalytics.classOverviews.map(item => (
                    <tr key={item.cls.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-semibold text-slate-900 whitespace-nowrap">
                        <div>{item.cls.name}</div>
                        <div className="text-[11px] font-normal text-slate-500 tabular-nums">
                          {item.activeCount} ativos{item.fechado ? ' · Fechado' : ''}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-center font-mono tabular-nums">
                        <span className={item.filledPct === 100 ? 'text-emerald-700 font-bold' : 'text-slate-800 font-semibold'}>
                          {item.filledPct}%
                        </span>
                      </td>
                      <td className="px-3 py-3 text-center font-mono tabular-nums">
                        <span
                          className={
                            item.salaDoFuturoDone === item.disciplines.length && item.disciplines.length > 0
                              ? 'text-emerald-700 font-bold'
                              : 'text-amber-700 font-semibold'
                          }
                        >
                          {item.salaDoFuturoDone}/{item.disciplines.length}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-center font-mono tabular-nums font-bold text-slate-900">
                        {formatNumberBr(item.mediaTurma, 2)}
                      </td>
                      <td className="px-3 py-3 text-center font-mono tabular-nums">
                        <span className={item.criticosCount > 0 ? 'text-rose-700 font-bold' : 'text-slate-500'}>
                          {item.criticosCount}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600 max-w-md">
                        {item.pendingDisciplines.length === 0 ? (
                          <span className="text-emerald-700 font-semibold">Todos os componentes lançados e conferidos</span>
                        ) : (
                          <span className="leading-relaxed">
                            {item.pendingDisciplines
                              .slice(0, 5)
                              .map(
                                p =>
                                  `${abbreviateDisciplineName(p.nome)}${p.professorNome ? ` (${p.professorNome.split(' ')[0]})` : ''}`
                              )
                              .join(' · ')}
                            {item.pendingDisciplines.length > 5 && ` · +${item.pendingDisciplines.length - 5} outro(s)`}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedClassId(item.cls.id);
                            setActiveTab('planilha');
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-indigo-300 hover:text-indigo-700 text-slate-700 font-semibold cursor-pointer"
                        >
                          Abrir Turma
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Estudantes Prioritários para o Conselho de Classe
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Cruzamento automático de notas abaixo da média com faltas acumuladas (líquidas de AC) e encaminhamentos.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      { id: 'critico', label: 'Críticos (3+ verm.)' },
                      { id: 'todos_vermelha', label: 'Qualquer vermelha (1+)' },
                      { id: 'baixa_freq', label: 'Faltas ≥ 25%' },
                    ] as const
                  ).map(f => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCouncilPriorityFilter(f.id)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        councilPriorityFilter === f.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <select
                  aria-label="Filtrar por turma"
                  value={councilClassFilter}
                  onChange={e => setCouncilClassFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700"
                >
                  <option value="all">Todas as turmas</option>
                  {sortedClasses.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {filteredPriorityStudents.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Nenhum estudante neste critério de prioridade no {BIMESTER_LABELS[selectedBimester]}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-semibold">Estudante · Turma</th>
                      <th className="px-3 py-2.5 text-center font-semibold">Faltas (%)</th>
                      <th className="px-3 py-2.5 text-center font-semibold">Média</th>
                      <th className="px-3 py-2.5 text-center font-semibold">Verm.</th>
                      <th className="px-4 py-2.5 text-left font-semibold">Componentes Abaixo da Média</th>
                      <th className="px-4 py-2.5 text-left font-semibold">Encaminhamento do Conselho</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredPriorityStudents.slice(0, 80).map(item => (
                      <tr key={`${item.cls.id}-${item.student.id}`} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{item.student.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {item.cls.name}
                            {item.student.tutor ? ` · Tutor: ${item.student.tutor}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono tabular-nums">
                          {item.summary.pctFaltas !== null ? (
                            <span className={item.summary.pctFaltas >= 25 ? 'text-rose-700 font-bold' : 'text-slate-700'}>
                              {item.summary.pctFaltas.toFixed(1).replace('.', ',')}% ({item.summary.faltasLiquidas})
                            </span>
                          ) : (
                            <span className="text-slate-500">{item.summary.faltasLiquidas} f.</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono tabular-nums font-bold text-slate-900">
                          {formatNumberBr(item.summary.mediaGeral, 2)}
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono tabular-nums font-bold text-rose-700">
                          {item.summary.vermelhasCount}
                        </td>
                        <td className="px-4 py-2.5 text-rose-800 max-w-sm">
                          {item.summary.vermelhasDisciplinas.length > 0
                            ? item.summary.vermelhasDisciplinas
                                .map(d => `${abbreviateDisciplineName(d.nome)} (${formatNumberBr(d.nota, 1)})`)
                                .join(' · ')
                            : 'Sem nota vermelha lançada'}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-600 truncate max-w-[220px]">
                              {item.council?.encaminhamentos?.length
                                ? item.council.encaminhamentos.join(', ')
                                : item.council?.observacao || 'Sem registro'}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedClassId(item.cls.id);
                                openCouncilModal(item.student);
                              }}
                              className="text-indigo-700 hover:underline font-semibold shrink-0 cursor-pointer"
                            >
                              Registrar
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {schoolWideAnalytics.disciplineAggList.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <h2 className="text-sm font-bold text-slate-900">
                Desempenho Consolidado por Componente Curricular
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 mb-4">
                Ordenado pelo maior percentual de médias abaixo da nota de corte na escola.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3">
                {schoolWideAnalytics.disciplineAggList.map(d => (
                  <div key={d.key} className="py-2 border-b border-slate-100">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800 truncate">{d.nome}</span>
                      <span className="font-mono tabular-nums text-slate-600 shrink-0">
                        Méd. <strong className="text-slate-900">{formatNumberBr(d.media, 2)}</strong> ·{' '}
                        <span className={d.pctVermelhas >= 30 ? 'text-rose-700 font-bold' : 'text-slate-500'}>
                          {d.pctVermelhas}% abaixo
                        </span>
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          d.pctVermelhas >= 35 ? 'bg-rose-500' : d.pctVermelhas >= 20 ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                        style={{ width: `${Math.max(4, Math.min(100, 100 - d.pctVermelhas))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 3: CONSOLIDADO ANUAL (1º AO 4º BIMESTRE + BOLETIM INDIVIDUAL)     */}
      {/* ===================================================================== */}
      {activeTab === 'consolidado' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label="Selecionar turma"
                value={activeClass?.id || ''}
                onChange={e => setSelectedClassId(e.target.value)}
                className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900"
              >
                {sortedClasses.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setConsolidadoMode('disciplina')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                    consolidadoMode === 'disciplina' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Por Componente (1º–4º Bim)
                </button>
                <button
                  type="button"
                  onClick={() => setConsolidadoMode('boletim')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                    consolidadoMode === 'boletim' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Boletim do Estudante
                </button>
              </div>
            </div>

            {consolidadoMode === 'disciplina' ? (
              <select
                aria-label="Selecionar componente"
                value={consolidadoDiscKey}
                onChange={e => setConsolidadoDiscKey(e.target.value)}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800"
              >
                {activeClassDisciplines.map(d => (
                  <option key={d.key} value={d.key}>
                    {d.nome}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex items-center gap-2">
                <select
                  aria-label="Selecionar estudante"
                  value={consolidadoStudentId}
                  onChange={e => setConsolidadoStudentId(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800 min-w-[220px]"
                >
                  {activeStudentsInClass.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {activeClass && activeStudentsInClass.find(s => s.id === consolidadoStudentId) && (
                  <button
                    type="button"
                    onClick={() =>
                      exportStudentBoletimPdf({
                        schoolName,
                        anoLetivo: selectedYear,
                        cls: activeClass,
                        student: activeStudentsInClass.find(s => s.id === consolidadoStudentId)!,
                        disciplines: activeClassDisciplines,
                        sheetsByBimester: sheetsByBimesterForActiveClass,
                        mediaCorte: activeMediaCorte,
                      })
                    }
                    className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>PDF Boletim</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {consolidadoMode === 'disciplina' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-semibold">Estudante</th>
                    <th className="px-3 py-2.5 text-center font-semibold">1º Bim</th>
                    <th className="px-3 py-2.5 text-center font-semibold">2º Bim</th>
                    <th className="px-3 py-2.5 text-center font-semibold">3º Bim</th>
                    <th className="px-3 py-2.5 text-center font-semibold">4º Bim</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Total Faltas</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Média Anual</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Falta p/ {Math.round(activeMediaCorte * 4)}</th>
                    <th className="px-4 py-2.5 text-left font-semibold">Projeção</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeStudentsInClass.map(stu => {
                    let sum = 0;
                    let count = 0;
                    let faltasAno = 0;
                    const bCells = ALL_BIMESTERS.map(b => {
                      const bSheet = sheetsByBimesterForActiveClass[b];
                      const cell = bSheet?.notas?.[stu.id]?.[consolidadoDiscKey];
                      const eff = resolveEffectiveGrade(bSheet, stu.id, consolidadoDiscKey);
                      if (typeof eff.effectiveNumeric === 'number') {
                        sum += eff.effectiveNumeric;
                        count += 1;
                      }
                      if (typeof cell?.faltas === 'number') {
                        faltasAno += Math.max(0, cell.faltas - (cell.ac || 0));
                      }
                      return eff;
                    });
                    const avg = count > 0 ? sum / count : null;
                    const targetTotal = activeMediaCorte * 4;
                    const missing = Math.max(0, Math.round((targetTotal - sum) * 10) / 10);

                    return (
                      <tr key={stu.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-semibold text-slate-900">
                          <span className="text-slate-400 font-mono tabular-nums mr-1.5">
                            {String(rollNumberMap.get(stu.id) || 0).padStart(2, '0')}
                          </span>
                          {stu.name}
                        </td>
                        {bCells.map((eff, bi) => {
                          const isRed = typeof eff.effectiveNumeric === 'number' && eff.effectiveNumeric < activeMediaCorte;
                          return (
                            <td
                              key={bi}
                              title={eff.hasCouncilAdjustment && eff.adjustment ? `${eff.combinedReportLabel} · ${eff.adjustment.justificativa}` : undefined}
                              className={`px-3 py-2.5 text-center font-mono tabular-nums ${
                                eff.hasCouncilAdjustment
                                  ? 'text-indigo-800 font-bold bg-indigo-50/70'
                                  : isRed
                                  ? 'text-rose-700 font-bold bg-rose-50/60'
                                  : 'text-blue-700 font-medium'
                              }`}
                            >
                              {eff.hasCouncilAdjustment ? (
                                <span className="inline-flex flex-col items-center leading-tight">
                                  <span>
                                    <span className="line-through text-slate-400 font-normal mr-0.5">
                                      {eff.originalDisplay}
                                    </span>
                                    →{eff.effectiveDisplay}
                                  </span>
                                  <span className="text-[9px] font-sans font-bold text-indigo-700">[Conselho]</span>
                                </span>
                              ) : (
                                eff.effectiveDisplay
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2.5 text-center font-mono tabular-nums text-amber-700">
                          {faltasAno}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-center font-mono tabular-nums font-bold ${
                            avg !== null && avg < activeMediaCorte ? 'text-rose-700' : 'text-slate-900'
                          }`}
                        >
                          {formatNumberBr(avg, 2)}
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono tabular-nums text-slate-600">
                          {count === 0 ? '—' : missing === 0 ? 'Atingido' : formatNumberBr(missing, 1)}
                        </td>
                        <td className="px-4 py-2.5 text-xs font-semibold">
                          {count === 0 ? (
                            <span className="text-slate-400">Sem lançamentos</span>
                          ) : missing === 0 ? (
                            <span className="text-emerald-700">Meta anual atingida</span>
                          ) : avg !== null && avg < activeMediaCorte ? (
                            <span className="text-rose-700">Requer recuperação</span>
                          ) : (
                            <span className="text-slate-700">Em progresso regular</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-semibold">Componente Curricular</th>
                    <th className="px-3 py-2.5 text-center font-semibold">1º Bim</th>
                    <th className="px-3 py-2.5 text-center font-semibold">2º Bim</th>
                    <th className="px-3 py-2.5 text-center font-semibold">3º Bim</th>
                    <th className="px-3 py-2.5 text-center font-semibold">4º Bim</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Faltas Ano</th>
                    <th className="px-3 py-2.5 text-center font-semibold">Média Anual</th>
                    <th className="px-4 py-2.5 text-left font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeClassDisciplines.map(disc => {
                    let sum = 0;
                    let count = 0;
                    let faltasAno = 0;
                    const cells = ALL_BIMESTERS.map(b => {
                      const bSheet = sheetsByBimesterForActiveClass[b];
                      const c = bSheet?.notas?.[consolidadoStudentId]?.[disc.key];
                      const eff = resolveEffectiveGrade(bSheet, consolidadoStudentId, disc.key);
                      if (typeof eff.effectiveNumeric === 'number') {
                        sum += eff.effectiveNumeric;
                        count += 1;
                      }
                      if (typeof c?.faltas === 'number') {
                        faltasAno += Math.max(0, c.faltas - (c.ac || 0));
                      }
                      return eff;
                    });
                    const avg = count > 0 ? sum / count : null;
                    return (
                      <tr key={disc.key} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{disc.nome}</div>
                          <div className="text-[11px] text-slate-500">
                            {disc.area || inferDisciplineArea(disc.nome)}
                            {disc.professorNome ? ` · ${disc.professorNome}` : ''}
                          </div>
                        </td>
                        {cells.map((eff, idx) => {
                          const isRed = typeof eff.effectiveNumeric === 'number' && eff.effectiveNumeric < activeMediaCorte;
                          return (
                            <td
                              key={idx}
                              title={eff.hasCouncilAdjustment && eff.adjustment ? `${eff.combinedReportLabel} · ${eff.adjustment.justificativa}` : undefined}
                              className={`px-3 py-2.5 text-center font-mono tabular-nums ${
                                eff.hasCouncilAdjustment
                                  ? 'text-indigo-800 font-bold bg-indigo-50/70'
                                  : isRed
                                  ? 'text-rose-700 font-bold bg-rose-50/60'
                                  : 'text-blue-700 font-medium'
                              }`}
                            >
                              {eff.hasCouncilAdjustment ? (
                                <span className="inline-flex flex-col items-center leading-tight">
                                  <span>
                                    <span className="line-through text-slate-400 font-normal mr-0.5">
                                      {eff.originalDisplay}
                                    </span>
                                    →{eff.effectiveDisplay}
                                  </span>
                                  <span className="text-[9px] font-sans font-bold text-indigo-700">[Conselho]</span>
                                </span>
                              ) : (
                                eff.effectiveDisplay
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2.5 text-center font-mono tabular-nums text-amber-700">
                          {faltasAno}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-center font-mono tabular-nums font-bold ${
                            avg !== null && avg < activeMediaCorte ? 'text-rose-700' : 'text-slate-900'
                          }`}
                        >
                          {formatNumberBr(avg, 2)}
                        </td>
                        <td className="px-4 py-2.5 font-semibold">
                          {avg === null ? (
                            <span className="text-slate-400">Sem notas</span>
                          ) : avg < activeMediaCorte ? (
                            <span className="text-rose-700">Abaixo da média</span>
                          ) : avg >= 7 ? (
                            <span className="text-emerald-700">Pleno</span>
                          ) : (
                            <span className="text-slate-700">Satisfatório</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 4: IMPORTAR PLANILHA COMPARTILHADA (.XLSX/.CSV) & EXPORTAÇÕES     */}
      {/* ===================================================================== */}
      {activeTab === 'importar_exportar' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Importar Planilha Compartilhada de Síntese (.xlsx / .xls / .csv)
              </h2>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                O arquivo é processado localmente no seu navegador (mesmo planilhas pesadas de vários MB com todas as turmas). Reconhece automaticamente o modelo oficial de 3 subcolunas (<strong>Nota · Falta · AC</strong>), a linha de <strong>Aulas Dadas</strong> e os professores, gravando tudo de forma leve no <strong>{BIMESTER_LABELS[selectedBimester]} / {selectedYear}</strong>.
              </p>
            </div>

            <div className="border border-dashed border-slate-300 rounded-xl p-6 text-center bg-slate-50/60">
              <Upload className="w-7 h-7 text-indigo-600 mx-auto" />
              <p className="text-xs font-semibold text-slate-800 mt-2">
                {isParsingExcel
                  ? 'Analisando abas, colunas Nota/Falta/AC e Aulas Dadas...'
                  : importFileName
                  ? `Arquivo analisado: ${importFileName}`
                  : 'Selecione sua planilha Excel (.xlsx, .xls) ou CSV de Síntese Bimestral'}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Compatível com arquivos multi-abas (uma aba por turma), conceitos ET/EP/ES/EN e notas de 0 a 10.
              </p>
              <label className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer transition-colors">
                <FileSpreadsheet className="w-4 h-4" />
                <span>{isParsingExcel ? 'Lendo arquivo...' : 'Escolher Planilha do Computador'}</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleExcelFileSelect}
                  disabled={isParsingExcel}
                  className="hidden"
                />
              </label>
            </div>

            {importPreviews.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-slate-900">
                    Pré-visualização das Abas Detectadas ({importPreviews.length})
                  </h3>
                  <button
                    type="button"
                    disabled={isImportingExcel}
                    onClick={handleConfirmExcelImport}
                    className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>
                      {isImportingExcel
                        ? 'Importando para a nuvem...'
                        : `Importar Abas Selecionadas (${BIMESTER_SHORT[selectedBimester]})`}
                    </span>
                  </button>
                </div>

                <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                  {importPreviews.map(prev => {
                    const cfg = importSelectedMap[prev.sheetName] || { enabled: false, targetClassId: '' };
                    return (
                      <div key={prev.sheetName} className="p-3.5 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={cfg.enabled}
                            onChange={e =>
                              setImportSelectedMap(m => ({
                                ...m,
                                [prev.sheetName]: { ...cfg, enabled: e.target.checked },
                              }))
                            }
                            className="mt-1 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-900 truncate">
                              Aba "{prev.sheetName}"{' '}
                              <span className="font-normal text-slate-500">
                                ({prev.isThreeSubColModel ? 'Modelo Nota · Falta · AC' : 'Modelo 1 coluna'})
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              {prev.matchedStudentsCount} estudante(s) reconhecido(s) · {prev.disciplines.length} disciplina(s) ·{' '}
                              <strong className="text-slate-700">{prev.totalGradesDetected} célula(s)</strong>
                              {prev.unmatchedStudentsCount > 0 && (
                                <span className="text-amber-700"> · {prev.unmatchedStudentsCount} nome(s) sem vínculo</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] text-slate-500">Gravar em:</span>
                          <select
                            value={cfg.targetClassId}
                            onChange={e =>
                              setImportSelectedMap(m => ({
                                ...m,
                                [prev.sheetName]: { ...cfg, targetClassId: e.target.value },
                              }))
                            }
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-800"
                          >
                            <option value="">Selecionar turma...</option>
                            {sortedClasses.map(c => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Exportar Documentos</h2>
              <p className="text-xs text-slate-500 mt-1">
                Exporte exatamente no formato oficial da escola (Áreas, Nota · Falta · AC, Controle, Aulas Dadas e Transferidos).
              </p>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() =>
                  exportFullSchoolSynthesisExcel({
                    schoolName,
                    anoLetivo: selectedYear,
                    bimestre: selectedBimester,
                    classes,
                    students,
                    sheetsByClassId: sheetsForActiveBimester,
                    workspace,
                    mediaCorte: activeMediaCorte,
                  })
                }
                className="w-full px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-between cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                  <span>Planilha Completa da Escola (.xlsx)</span>
                </span>
                <Download className="w-4 h-4" />
              </button>

              {activeClass && (
                <>
                  <button
                    type="button"
                    onClick={() => handleOpenSedMirror('all')}
                    className="w-full px-4 py-3 rounded-xl border border-sky-200 bg-sky-50/60 hover:bg-sky-100/70 text-sky-950 text-xs font-semibold flex items-center justify-between cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <ListChecks className="w-4 h-4 text-sky-700" />
                      <span>Espelho de Digitação SED ({activeClass.name})</span>
                    </span>
                    <Eye className="w-4 h-4 text-sky-600" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsAtaModalOpen(true)}
                    className="w-full px-4 py-3 rounded-xl border border-indigo-200 bg-indigo-50/60 hover:bg-indigo-100/70 text-indigo-950 text-xs font-semibold flex items-center justify-between cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <ScrollText className="w-4 h-4 text-indigo-700" />
                      <span>Gerar Ata do Conselho de Classe ({activeClass.name})</span>
                    </span>
                    <Download className="w-4 h-4 text-indigo-600" />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      exportClassSynthesisExcel({
                        schoolName,
                        anoLetivo: selectedYear,
                        bimestre: selectedBimester,
                        cls: activeClass,
                        students: classStudentsAll,
                        disciplines: activeClassDisciplines,
                        sheet: activeSheet,
                        mediaCorte: activeMediaCorte,
                      })
                    }
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center justify-between cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                      <span>Excel da Turma ({activeClass.name})</span>
                    </span>
                    <Download className="w-4 h-4 text-slate-400" />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      exportClassSynthesisPdf({
                        schoolName,
                        anoLetivo: selectedYear,
                        bimestre: selectedBimester,
                        cls: activeClass,
                        students: classStudentsAll,
                        disciplines: activeClassDisciplines,
                        sheet: activeSheet,
                        mediaCorte: activeMediaCorte,
                      })
                    }
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center justify-between cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <FileText className="w-4 h-4 text-indigo-600" />
                      <span>PDF Síntese Oficial ({activeClass.name})</span>
                    </span>
                    <Download className="w-4 h-4 text-slate-400" />
                  </button>
                </>
              )}
            </div>

            <div className="pt-3 border-t border-slate-100 text-[11px] text-slate-500 space-y-1.5">
              <div className="font-semibold text-slate-700">Conceitos e códigos aceitos em Nota:</div>
              {SPECIAL_GRADE_CODES.map(c => (
                <div key={c.code} className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-slate-800">{c.code}</span>
                  <span className="text-right">{c.description}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: COLAR COLUNA DIRETO DO EXCEL / SALA DO FUTURO                  */}
      {/* ===================================================================== */}
      {pasteModalDisc && activeClass && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Colar Dados em Massa — {pasteModalDisc.nome}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {activeClass.name} · Cole 1 coluna (<strong>Nota</strong>) ou 3 colunas direto do Excel (<strong>Nota · Falta · AC</strong>).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPasteModalDisc(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <textarea
                rows={7}
                value={pasteRawText}
                onChange={e => setPasteRawText(e.target.value)}
                placeholder={'Cole uma linha por estudante ativo na ordem da chamada.\nEx. só notas: 7,5\nEx. 3 colunas do Excel (Tab): 7,5\t2\t0'}
                className="w-full rounded-xl border border-slate-300 p-3 text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />

              {pastePreviewItems.length > 0 && (
                <div className="border border-slate-200 rounded-xl max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs">
                  {pastePreviewItems.map(it => (
                    <div key={it.student.id} className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <span className="text-slate-700 truncate">
                        <span className="text-slate-400 font-mono mr-1.5">
                          {rollNumberMap.get(it.student.id)}
                        </span>
                        {it.student.name}
                      </span>
                      <span className="font-mono tabular-nums flex items-center gap-2 shrink-0">
                        <strong
                          className={
                            typeof it.parsed.notaNumerica === 'number' && it.parsed.notaNumerica < activeMediaCorte
                              ? 'text-rose-700'
                              : 'text-blue-700'
                          }
                        >
                          {formatGradeDisplay(it.parsed)}
                        </strong>
                        {it.parsed.faltas !== null && it.parsed.faltas !== undefined && (
                          <span className="text-amber-700">F:{it.parsed.faltas}</span>
                        )}
                        {it.parsed.ac !== null && it.parsed.ac !== undefined && (
                          <span className="text-teal-700">AC:{it.parsed.ac}</span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setPasteModalDisc(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={pastePreviewItems.length === 0 || isApplyingPaste}
                  onClick={handleApplyPasteColumn}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {isApplyingPaste
                    ? 'Aplicando...'
                    : `Aplicar ${pastePreviewItems.length} lançamento(s)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: OBSERVAÇÕES E ENCAMINHAMENTOS DO CONSELHO DE CLASSE            */}
      {/* ===================================================================== */}
      {councilModalStudent && activeClass && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveCouncilNote}
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Registro do Conselho de Classe</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {councilModalStudent.name} · {activeClass.name} · {BIMESTER_LABELS[selectedBimester]}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCouncilModalStudent(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[78vh] overflow-y-auto">
              {/* Resumo de Ajustes de Nota deliberados no Conselho para este estudante */}
              {(() => {
                const stuSummary = computeStudentBimesterSummary(
                  councilModalStudent,
                  activeSheet,
                  activeClassDisciplines,
                  activeMediaCorte
                );
                if (stuSummary.ajustesConselho.length === 0) return null;
                return (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-1.5">
                    <div className="text-[11px] font-bold text-indigo-900 flex items-center gap-1.5">
                      <Gavel className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Notas Ajustadas no Conselho ({stuSummary.ajustesConselho.length})</span>
                    </div>
                    <div className="space-y-1">
                      {stuSummary.ajustesConselho.map(adj => (
                        <div
                          key={adj.key}
                          className="text-[11px] text-indigo-950 bg-white/80 border border-indigo-100 rounded-lg px-2.5 py-1.5"
                        >
                          <div className="font-semibold">
                            {adj.nome}: <span className="font-mono">{adj.combinedLabel}</span>
                          </div>
                          {adj.justificativa && (
                            <div className="text-[10px] text-slate-600 mt-0.5">
                              Justificativa: {adj.justificativa} ({adj.ajustadoPor})
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              <div>
                <div className="text-xs font-semibold text-slate-700 mb-2">Encaminhamentos Pedagógicos</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {COUNCIL_REFERRAL_OPTIONS.map(opt => {
                    const checked = councilReferrals.includes(opt);
                    return (
                      <label
                        key={opt}
                        className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'border-indigo-300 bg-indigo-50/70 text-indigo-900 font-semibold'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={e =>
                            setCouncilReferrals(prev =>
                              e.target.checked ? [...prev, opt] : prev.filter(x => x !== opt)
                            )
                          }
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>{opt}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Observações do Conselho
                </label>
                <textarea
                  rows={3}
                  value={councilObs}
                  onChange={e => setCouncilObs(e.target.value)}
                  placeholder="Devolutivas, recuperação ou combinados..."
                  className="w-full rounded-xl border border-slate-300 p-3 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Metas do próximo bimestre
                </label>
                <textarea
                  rows={2}
                  value={councilMetas}
                  onChange={e => setCouncilMetas(e.target.value)}
                  placeholder="Ex: Nivelamento em Matemática e frequência ≥ 85%..."
                  className="w-full rounded-xl border border-slate-300 p-3 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setCouncilModalStudent(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingCouncil}
                  className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {isSavingCouncil ? 'Salvando...' : 'Salvar Registro'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: ADICIONAR COMPONENTE CURRICULAR MANUAL À TURMA                 */}
      {/* ===================================================================== */}
      {isAddDiscOpen && activeClass && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleAddDiscipline}
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Adicionar Componente — {activeClass.name}
              </h3>
              <button
                type="button"
                onClick={() => setIsAddDiscOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome do Componente Curricular
                </label>
                <input
                  type="text"
                  required
                  value={newDiscName}
                  onChange={e => {
                    setNewDiscName(e.target.value);
                    setNewDiscArea(inferDisciplineArea(e.target.value));
                  }}
                  placeholder="Ex: EMA, Pr. Exp., OE - LP, Robótica, Eletiva..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Área no Cabeçalho
                  </label>
                  <select
                    value={newDiscArea}
                    onChange={e => setNewDiscArea(e.target.value as SynthesisAreaGroup)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {AREA_ORDER.map(area => (
                      <option key={area} value={area}>
                        {area}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Aulas Dadas (opcional)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    value={newDiscAulasDadas}
                    onChange={e => setNewDiscAulasDadas(e.target.value)}
                    placeholder="Ex: 20"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Professor(a) Responsável (opcional)
                </label>
                <input
                  type="text"
                  value={newDiscTeacher}
                  onChange={e => setNewDiscTeacher(e.target.value)}
                  placeholder="Nome do docente"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsAddDiscOpen(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Adicionar Coluna
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 1: CONSELHO DE CLASSE AO VIVO — AJUSTE / ARREDONDAMENTO DE NOTA */}
      {/* ===================================================================== */}
      {councilAdjTarget && activeClass && isCouncilLiveMode && (() => {
        const { student, discipline } = councilAdjTarget;
        const eff = resolveEffectiveGrade(activeSheet, student.id, discipline.key);
        const origNum = eff.originalCell?.notaNumerica ?? null;
        const quickPresets: { label: string; value: string }[] = [
          { label: `Corte (${formatNumberBr(activeMediaCorte, 1)})`, value: formatNumberBr(activeMediaCorte, 1) },
        ];
        if (typeof origNum === 'number') {
          const plusHalf = Math.min(10, Math.round((origNum + 0.5) * 10) / 10);
          const plusOne = Math.min(10, Math.round((origNum + 1) * 10) / 10);
          if (plusHalf !== origNum) {
            quickPresets.push({ label: `+0,5 (${formatNumberBr(plusHalf, 1)})`, value: formatNumberBr(plusHalf, 1) });
          }
          if (plusOne !== origNum && plusOne !== plusHalf) {
            quickPresets.push({ label: `+1,0 (${formatNumberBr(plusOne, 1)})`, value: formatNumberBr(plusOne, 1) });
          }
        }
        const justTemplates = [
          'Arredondamento deliberado pelo colegiado do Conselho de Classe.',
          'Evolução comprovada na recuperação contínua e entrega de atividades.',
          'Adequação avaliativa conforme perfil DUA / Inclusão do estudante.',
          'Compensação pedagógica mediante frequência e participação nas aulas.',
        ];

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
            <form
              onSubmit={handleSaveCouncilAdjustment}
              className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl"
            >
              <div className="px-5 py-4 border-b border-indigo-100 bg-indigo-50/70 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                    <Gavel className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-slate-900 truncate">
                      Conselho de Classe ao Vivo — Ajuste de Nota
                    </h3>
                    <p className="text-xs text-slate-600 truncate">
                      #{String(rollNumberMap.get(student.id) || 0).padStart(2, '0')} {student.name} · {discipline.nome}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCouncilAdjTarget(null)}
                  className="p-1.5 rounded-lg hover:bg-indigo-100 text-slate-500 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                {/* Comparativo Nota Original (preservada) vs Nota do Conselho */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                      Nota Original do Professor
                    </div>
                    <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                      {eff.originalDisplay}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                      {discipline.professorNome || 'Preservada em notas (imutável)'}
                    </div>
                  </div>

                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3">
                    <label
                      htmlFor="council-adj-grade-input"
                      className="block text-[10px] font-bold uppercase tracking-wide text-indigo-800"
                    >
                      Nova Nota do Conselho *
                    </label>
                    <input
                      id="council-adj-grade-input"
                      type="text"
                      inputMode="decimal"
                      autoFocus
                      required
                      value={councilAdjGradeInput}
                      onChange={e => setCouncilAdjGradeInput(e.target.value)}
                      placeholder="Ex: 5,0"
                      className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-indigo-300 bg-white text-lg font-bold font-mono tabular-nums text-indigo-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                {/* Atalhos rápidos de arredondamento */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-500 mr-1">Atalhos:</span>
                  {quickPresets.map(p => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setCouncilAdjGradeInput(p.value)}
                      className="px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-[11px] font-semibold cursor-pointer"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {/* Pré-visualização oficial */}
                {councilAdjGradeInput.trim() && (
                  <div className="px-3 py-2 rounded-lg bg-slate-900 text-white text-xs flex items-center justify-between gap-2">
                    <span className="text-slate-300">Exibição na planilha e relatórios:</span>
                    <strong className="font-mono tabular-nums text-indigo-300">
                      {eff.originalDisplay} → {councilAdjGradeInput.trim().replace('.', ',')} [Conselho]
                    </strong>
                  </div>
                )}

                {/* Justificativa obrigatória do colegiado */}
                <div className="space-y-2">
                  <label
                    htmlFor="council-adj-just"
                    className="block text-xs font-semibold text-slate-700"
                  >
                    Justificativa do Colegiado (obrigatória — gravada em audit_logs) *
                  </label>
                  <textarea
                    id="council-adj-just"
                    rows={3}
                    required
                    value={councilAdjJustificativa}
                    onChange={e => setCouncilAdjJustificativa(e.target.value)}
                    placeholder="Descreva brevemente o motivo do arredondamento ou ajuste deliberado pelo Conselho..."
                    className="w-full rounded-xl border border-slate-300 p-2.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <div className="flex flex-wrap gap-1">
                    {justTemplates.map(tpl => (
                      <button
                        key={tpl}
                        type="button"
                        onClick={() => setCouncilAdjJustificativa(tpl)}
                        className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10px] text-slate-700 cursor-pointer text-left"
                      >
                        + {tpl.slice(0, 48)}…
                      </button>
                    ))}
                  </div>
                </div>

                {eff.hasCouncilAdjustment && eff.adjustment && (
                  <div className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                    Último ajuste por <strong>{eff.adjustment.ajustadoPor}</strong> em{' '}
                    {new Date(eff.adjustment.ajustadoEm).toLocaleString('pt-BR')}.
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <div>
                    {eff.hasCouncilAdjustment && (
                      <button
                        type="button"
                        disabled={isSavingCouncilAdj}
                        onClick={() => void handleRemoveCouncilAdjustment()}
                        className="px-3 py-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restaurar Original</span>
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCouncilAdjTarget(null)}
                      className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingCouncilAdj}
                      className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Gavel className="w-3.5 h-3.5" />
                      <span>{isSavingCouncilAdj ? 'Salvando...' : 'Confirmar Ajuste do Conselho'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </form>
          </div>
        );
      })()}

      {/* ===================================================================== */}
      {/* MODAL 2: ESPELHO DE DIGITAÇÃO SED (ALTO CONTRASTE · ORDEM PILOTO)     */}
      {/* ===================================================================== */}
      {isSedMirrorOpen && activeClass && (() => {
        const sedStudentsList = sedIncludeTransferred ? classStudentsAll : activeStudentsInClass;
        const focusDisc =
          sedMirrorDiscKey !== 'all'
            ? activeClassDisciplines.find(d => d.key === sedMirrorDiscKey) || null
            : null;
        const checkedCount = sedStudentsList.filter(s => sedCheckedRows[s.id]).length;

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/65 flex items-center justify-center p-3 sm:p-5">
            <div className="bg-white border-2 border-slate-900 rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
              {/* Cabeçalho Alto Contraste */}
              <div className="px-5 py-4 bg-slate-950 text-white flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-sky-500 text-slate-950 flex items-center justify-center shrink-0">
                    <ListChecks className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-bold tracking-tight truncate">
                      Espelho de Digitação SED — {activeClass.name}
                    </h3>
                    <p className="text-xs text-slate-300 mt-0.5">
                      Ordem numérica exata da Lista Piloto (1 a {classStudentsAll.length}) · {BIMESTER_LABELS[selectedBimester]} / {selectedYear} · Nota Final Vigente (Conselho ou Professor) e Faltas Líquidas
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      exportSedMirrorExcel({
                        schoolName,
                        anoLetivo: selectedYear,
                        bimestre: selectedBimester,
                        cls: activeClass,
                        studentsAll: classStudentsAll,
                        disciplines: activeClassDisciplines,
                        sheet: activeSheet,
                        aoeByStudentId: aoeAttendanceByStudentId,
                        selectedDisciplineKey: sedMirrorDiscKey,
                        includeTransferred: sedIncludeTransferred,
                      })
                    }
                    className="px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Exportar Excel SED (.xlsx)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsSedMirrorOpen(false)}
                    className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white cursor-pointer"
                    aria-label="Fechar Espelho SED"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Barra de controles do Espelho SED */}
              <div className="px-5 py-3 bg-slate-100 border-b border-slate-300 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="flex items-center gap-2">
                    <label htmlFor="sed-disc-select" className="text-xs font-bold text-slate-800 whitespace-nowrap">
                      Visualização:
                    </label>
                    <select
                      id="sed-disc-select"
                      value={sedMirrorDiscKey}
                      onChange={e => setSedMirrorDiscKey(e.target.value)}
                      className="px-3 py-1.5 rounded-lg border-2 border-slate-400 bg-white text-xs font-bold text-slate-950 focus:outline-none focus:border-sky-600 min-w-[230px]"
                    >
                      <option value="all">Todos os Componentes (Grade Completa)</option>
                      {activeClassDisciplines.map(d => (
                        <option key={d.key} value={d.key}>
                          Foco SED: {d.nome}{d.professorNome ? ` (${d.professorNome.split(' ')[0]})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={sedIncludeTransferred}
                      onChange={e => setSedIncludeTransferred(e.target.checked)}
                      className="rounded border-slate-400 text-sky-700 focus:ring-sky-600"
                    />
                    <span>Manter transferidos na numeração (padrão SED)</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {focusDisc && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleCopySedColumn(focusDisc.key, 'nota')}
                        className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5 text-sky-400" />
                        <span>Copiar Coluna de Notas</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopySedColumn(focusDisc.key, 'nota_falta')}
                        className="px-3 py-1.5 rounded-lg border border-slate-400 bg-white hover:bg-slate-50 text-slate-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5 text-slate-700" />
                        <span>Copiar Nota + Faltas Líq.</span>
                      </button>
                    </>
                  )}
                  <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-xs font-bold text-slate-800 font-mono tabular-nums">
                    Conferidos: {checkedCount}/{sedStudentsList.length}
                  </span>
                </div>
              </div>

              {/* Tabela Listrada de Alto Contraste */}
              <div className="flex-1 overflow-auto">
                {focusDisc ? (
                  <table className="w-full border-collapse text-sm">
                    <thead className="sticky top-0 z-10 bg-slate-900 text-white">
                      <tr>
                        <th className="px-3 py-2.5 text-center font-bold w-12 border-r border-slate-700">OK</th>
                        <th className="px-3 py-2.5 text-center font-bold w-14 border-r border-slate-700">Nº</th>
                        <th className="px-4 py-2.5 text-left font-bold border-r border-slate-700">
                          Estudante (Lista Piloto)
                        </th>
                        <th className="px-3 py-2.5 text-center font-bold w-32 border-r border-slate-700">RA</th>
                        <th className="px-4 py-2.5 text-center font-bold w-40 border-r border-slate-700 bg-sky-900">
                          Nota Final Vigente
                        </th>
                        <th className="px-3 py-2.5 text-center font-bold w-32 border-r border-slate-700">
                          Faltas Líq. (Disc.)
                        </th>
                        <th className="px-3 py-2.5 text-center font-bold w-32">
                          Faltas Líq. (AOE)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sedStudentsList.map((stu, idx) => {
                        const roll = rollNumberMap.get(stu.id) || idx + 1;
                        const isTr = stu.status === 'transferido';
                        const isChecked = Boolean(sedCheckedRows[stu.id]);
                        const cell = activeSheet?.notas?.[stu.id]?.[focusDisc.key];
                        const eff = resolveEffectiveGrade(activeSheet, stu.id, focusDisc.key);
                        const aoe = aoeAttendanceByStudentId.get(stu.id);
                        const discLiq =
                          cell && typeof cell.faltas === 'number'
                            ? Math.max(0, cell.faltas - (cell.ac || 0))
                            : null;
                        const isLow =
                          !isTr && typeof eff.effectiveNumeric === 'number' && eff.effectiveNumeric < activeMediaCorte;

                        return (
                          <tr
                            key={stu.id}
                            onClick={() =>
                              setSedCheckedRows(prev => ({ ...prev, [stu.id]: !prev[stu.id] }))
                            }
                            className={`border-b border-slate-300 cursor-pointer transition-colors ${
                              isChecked
                                ? 'bg-emerald-100/80 text-slate-700'
                                : isTr
                                ? 'bg-slate-200/80 text-slate-500'
                                : idx % 2 === 1
                                ? 'bg-slate-100 hover:bg-sky-50'
                                : 'bg-white hover:bg-sky-50'
                            }`}
                          >
                            <td className="px-3 py-2.5 text-center border-r border-slate-300">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => {}}
                                aria-label={`Marcar linha ${roll} como digitada`}
                                className="w-4 h-4 rounded border-slate-500 text-emerald-700 pointer-events-none"
                              />
                            </td>
                            <td className="px-3 py-2.5 text-center font-mono tabular-nums text-base font-black text-slate-900 border-r border-slate-300">
                              {String(roll).padStart(2, '0')}
                            </td>
                            <td className="px-4 py-2.5 font-bold text-slate-950 border-r border-slate-300">
                              <span>{stu.name}</span>
                              {isTr && (
                                <span className="ml-2 px-1.5 py-0.5 rounded bg-slate-700 text-white text-[10px] font-bold uppercase">
                                  Transferido
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-center font-mono tabular-nums text-xs text-slate-700 border-r border-slate-300">
                              {stu.ra || '—'}
                            </td>
                            <td className="px-4 py-2.5 text-center border-r border-slate-300">
                              {isTr ? (
                                <span className="font-mono font-bold text-slate-600">TR</span>
                              ) : (
                                <div className="inline-flex flex-col items-center">
                                  <span
                                    className={`font-mono tabular-nums text-lg font-black ${
                                      eff.hasCouncilAdjustment
                                        ? 'text-indigo-800'
                                        : isLow
                                        ? 'text-rose-700'
                                        : 'text-slate-950'
                                    }`}
                                  >
                                    {eff.effectiveDisplay}
                                  </span>
                                  {eff.hasCouncilAdjustment && (
                                    <span className="text-[10px] font-bold text-indigo-800 bg-indigo-100 border border-indigo-300 px-1.5 rounded">
                                      Conselho (orig. {eff.originalDisplay})
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-center font-mono tabular-nums text-base font-bold text-slate-900 border-r border-slate-300">
                              {isTr ? '—' : discLiq !== null ? discLiq : '—'}
                            </td>
                            <td
                              className={`px-3 py-2.5 text-center font-mono tabular-nums text-base font-bold ${
                                !isTr && aoe?.alertaFrequencia ? 'text-rose-700 bg-rose-100/70' : 'text-slate-900'
                              }`}
                            >
                              {isTr ? '—' : aoe ? aoe.faltasLiquidas : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <table className="w-full border-collapse text-xs">
                    <thead className="sticky top-0 z-10 bg-slate-900 text-white">
                      <tr>
                        <th className="sticky left-0 z-20 bg-slate-900 px-2.5 py-2.5 text-center font-bold w-10 border-r border-slate-700">
                          OK
                        </th>
                        <th className="sticky left-[40px] z-20 bg-slate-900 px-2.5 py-2.5 text-center font-bold w-12 border-r border-slate-700">
                          Nº
                        </th>
                        <th className="sticky left-[88px] z-20 bg-slate-900 px-3 py-2.5 text-left font-bold min-w-[200px] border-r-2 border-slate-600">
                          Estudante (Lista Piloto)
                        </th>
                        {activeClassDisciplines.map(d => (
                          <th
                            key={d.key}
                            className="px-2 py-2 text-center font-bold border-r border-slate-700 min-w-[82px]"
                          >
                            <div className="truncate max-w-[90px] mx-auto" title={d.nome}>
                              {abbreviateDisciplineName(d.nome)}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopySedColumn(d.key, 'nota')}
                              className="mt-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-sky-600 text-[10px] font-semibold text-sky-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                              title={`Copiar coluna de notas finais de ${d.nome}`}
                            >
                              <Copy className="w-2.5 h-2.5" />
                              <span>Copiar</span>
                            </button>
                          </th>
                        ))}
                        <th className="px-3 py-2.5 text-center font-bold bg-sky-950 min-w-[92px]">
                          Faltas Líq. AOE
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sedStudentsList.map((stu, idx) => {
                        const roll = rollNumberMap.get(stu.id) || idx + 1;
                        const isTr = stu.status === 'transferido';
                        const isChecked = Boolean(sedCheckedRows[stu.id]);
                        const aoe = aoeAttendanceByStudentId.get(stu.id);
                        const rowBg = isChecked
                          ? 'bg-emerald-100/80'
                          : isTr
                          ? 'bg-slate-200/80 text-slate-500'
                          : idx % 2 === 1
                          ? 'bg-slate-100'
                          : 'bg-white';

                        return (
                          <tr
                            key={stu.id}
                            onClick={() =>
                              setSedCheckedRows(prev => ({ ...prev, [stu.id]: !prev[stu.id] }))
                            }
                            className={`border-b border-slate-300 cursor-pointer hover:bg-sky-50 ${rowBg}`}
                          >
                            <td className={`sticky left-0 z-10 px-2.5 py-2 text-center border-r border-slate-300 ${rowBg}`}>
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => {}}
                                className="w-3.5 h-3.5 rounded border-slate-500 text-emerald-700 pointer-events-none"
                              />
                            </td>
                            <td className={`sticky left-[40px] z-10 px-2.5 py-2 text-center font-mono tabular-nums font-black text-slate-900 border-r border-slate-300 ${rowBg}`}>
                              {String(roll).padStart(2, '0')}
                            </td>
                            <td className={`sticky left-[88px] z-10 px-3 py-2 font-bold text-slate-950 border-r-2 border-slate-400 whitespace-nowrap ${rowBg}`}>
                              <span>{stu.name}</span>
                              {isTr && (
                                <span className="ml-1.5 px-1 py-0.5 rounded bg-slate-700 text-white text-[9px] font-bold">
                                  TR
                                </span>
                              )}
                            </td>
                            {activeClassDisciplines.map(d => {
                              if (isTr) {
                                return (
                                  <td
                                    key={d.key}
                                    className="px-2 py-2 text-center font-mono text-slate-500 border-r border-slate-300"
                                  >
                                    TR
                                  </td>
                                );
                              }
                              const eff = resolveEffectiveGrade(activeSheet, stu.id, d.key);
                              const isLow =
                                typeof eff.effectiveNumeric === 'number' && eff.effectiveNumeric < activeMediaCorte;
                              return (
                                <td
                                  key={d.key}
                                  title={eff.hasCouncilAdjustment ? eff.combinedReportLabel : undefined}
                                  className={`px-2 py-2 text-center font-mono tabular-nums border-r border-slate-300 ${
                                    eff.hasCouncilAdjustment
                                      ? 'bg-indigo-100/80 text-indigo-950 font-black'
                                      : isLow
                                      ? 'text-rose-700 font-black'
                                      : 'text-slate-950 font-bold'
                                  }`}
                                >
                                  <span>{eff.effectiveDisplay}</span>
                                  {eff.hasCouncilAdjustment && (
                                    <span className="block text-[9px] font-sans font-bold text-indigo-700 leading-none">
                                      Conselho
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                            <td
                              className={`px-3 py-2 text-center font-mono tabular-nums font-black ${
                                !isTr && aoe?.alertaFrequencia
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'text-slate-950'
                              }`}
                            >
                              {isTr ? '—' : aoe ? aoe.faltasLiquidas : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="px-5 py-2.5 bg-slate-100 border-t border-slate-300 text-[11px] text-slate-600 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <InfoTooltip
                    title="Espelho SED"
                    content="Clique em qualquer linha para marcar como digitada na SED. Valores destacados em azul/índigo refletem a nota final deliberada no Conselho de Classe."
                  />
                  <span className="font-medium text-slate-500">Clique na linha para marcar digitada</span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSedMirrorOpen(false)}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ===================================================================== */}
      {/* MODAL 3: GERADOR OFICIAL DE ATA DO CONSELHO DE CLASSE E SÉRIE (PDF)   */}
      {/* ===================================================================== */}
      {isAtaModalOpen && activeClass && (() => {
        const uniqueTutorsCount = new Set(
          activeStudentsInClass
            .map(s => (s.tutor || '').trim())
            .filter(t => t && t.toLowerCase() !== 'não informado' && t.toLowerCase() !== 'sem tutor')
        ).size;
        const totalAdjInClass = activeStudentsInClass.reduce(
          (acc, stu) => acc + (activeClassSummaries.get(stu.id)?.ajustesConselho.length || 0),
          0
        );

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4">
            <form
              onSubmit={handleGenerateAtaPdf}
              className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl overflow-hidden shadow-2xl"
            >
              <div className="px-5 py-4 border-b border-slate-200 bg-slate-900 text-white flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-indigo-500 text-white flex items-center justify-center shrink-0">
                    <ScrollText className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold truncate">
                      Gerar Ata Oficial do Conselho de Classe e Série (PDF)
                    </h3>
                    <p className="text-xs text-slate-300 truncate">
                      {activeClass.name} · {BIMESTER_LABELS[selectedBimester]} / {selectedYear} · Corte {formatNumberBr(activeMediaCorte, 1)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAtaModalOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                {/* Resumo automático que integrará a Ata */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="text-[10px] font-semibold text-slate-500">Componentes</div>
                    <div className="text-sm font-bold font-mono text-slate-900">{activeClassDisciplines.length}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="text-[10px] font-semibold text-slate-500">No Radar/Conselho</div>
                    <div className="text-sm font-bold font-mono text-slate-900">{preCouncilRadarItems.length}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200">
                    <div className="text-[10px] font-semibold text-indigo-700">Ajustes Conselho</div>
                    <div className="text-sm font-bold font-mono text-indigo-900">{totalAdjInClass}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="text-[10px] font-semibold text-slate-500">Tutores PEI</div>
                    <div className="text-sm font-bold font-mono text-slate-900">{uniqueTutorsCount}</div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="ata-date" className="block text-xs font-semibold text-slate-700 mb-1">
                      Data da Reunião do Conselho *
                    </label>
                    <input
                      id="ata-date"
                      type="date"
                      required
                      value={ataMeetingDate}
                      onChange={e => setAtaMeetingDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="ata-paac" className="block text-xs font-semibold text-slate-700 mb-1">
                      PAAC / Coordenação
                    </label>
                    <input
                      id="ata-paac"
                      type="text"
                      value={ataPaacName}
                      onChange={e => setAtaPaacName(e.target.value)}
                      placeholder="Nome para assinatura"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="ata-director" className="block text-xs font-semibold text-slate-700 mb-1">
                      Direção
                    </label>
                    <input
                      id="ata-director"
                      type="text"
                      value={ataDirectorName}
                      onChange={e => setAtaDirectorName(e.target.value)}
                      placeholder="Nome do(a) Diretor(a)"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="ata-vice" className="block text-xs font-semibold text-slate-700 mb-1">
                      Vice-Direção
                    </label>
                    <input
                      id="ata-vice"
                      type="text"
                      value={ataViceDirectorName}
                      onChange={e => setAtaViceDirectorName(e.target.value)}
                      placeholder="Nome do(a) Vice-Diretor(a)"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="ata-notes" className="block text-xs font-semibold text-slate-700 mb-1">
                    Deliberações gerais (opcional)
                  </label>
                  <textarea
                    id="ata-notes"
                    rows={3}
                    value={ataGeneralNotes}
                    onChange={e => setAtaGeneralNotes(e.target.value)}
                    placeholder="Síntese e combinados gerais da turma..."
                    className="w-full rounded-xl border border-slate-300 p-2.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-3">
                  Inclui cabeçalho oficial, quadro resumo, encaminhamentos dos estudantes e lista de assinaturas.
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsAtaModalOpen(false)}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Gerar e Baixar Ata (PDF)</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        );
      })()}
    </div>
  );
};

export default BimesterSynthesisModule;
