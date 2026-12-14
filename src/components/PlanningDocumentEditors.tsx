import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileDown,
  Loader2,
  Lock,
  MessageSquareWarning,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Sparkles,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import {
  BimesterId,
  PlanningDeadline,
  PlanningDocument,
  PlanoAulaDevelopmentLesson,
  PlanoAulaQuinzenalPayload,
  PlanoEnsinoPayload,
  PlanoEnsinoRow,
  PrioritizedCurriculumEntry,
  School,
  SchoolCalendarConfig,
  SchoolClass,
  Student,
  TimetableWorkspace,
  UserSession,
  EducacaoEspecialPlano,
  isAiEnabledForSchool,
  canManageEducacaoEspecial,
} from '../types';
import { matchesAcademicYear } from '../lib/academicYearState';
import { educacaoEspecialFirestoreService } from '../lib/educacaoEspecialFirestoreService';
import {
  BIMESTER_LABELS,
  PLANNING_DOC_TYPE_LABELS,
  PLANNING_STATUS_META,
  analyzeTeacherTeamProfile,
  buildDeterministicPlanningDraft,
  buildDuaTurmaProfileAndSuggestions,
  buildPlanoAulaLessonFromCurriculum,
  buildPlanoAulaSummaryFromLessons,
  buildPlanoEnsinoRowsFromCurriculum,
  clonePlanningDocumentForTargetClass,
  computeLessonScheduleDistribution,
  computeQuinzenaScheduleForClass,
  extractGradeSeriesFromClassName,
  findMatchingCurriculum,
  formatIsoDateShortBr,
  generateBimesterQuinzenas,
  isSaebApplicableDiscipline,
  isSameDiscipline,
  isSameSeries,
  normalizeTextKey,
  shiftPlanoEnsinoScheduleFromRow,
  sortCurriculaEntries,
  suggestLessonDatesForClass,
  summarizeExternalAssessments,
} from '../utils/planningUtils';
import { exportPlanningDocumentPdf } from '../utils/planningPdfExporter';
import {
  formatValidationDateTimeBr,
  generatePlanningValidationSignature,
} from '../utils/planningSignature';
import { InfoTooltip } from './InfoTooltip';

interface PlanningDocumentEditorProps {
  document: PlanningDocument;
  school?: School;
  currentUser: UserSession;
  classes: SchoolClass[];
  students?: Student[];
  curricula: PrioritizedCurriculumEntry[];
  deadlines: PlanningDeadline[];
  allDocuments: PlanningDocument[];
  workspace?: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  availableDisciplines: string[];
  onSave: (doc: PlanningDocument) => Promise<void>;
  onDuplicate?: (doc: PlanningDocument) => Promise<void>;
  onDuplicateBatch?: (docs: PlanningDocument[], sourceDoc: PlanningDocument) => Promise<void>;
  onClose: () => void;
}

function defaultPlanoEnsinoPayload(bimesterId: BimesterId, calendar?: SchoolCalendarConfig | null): PlanoEnsinoPayload {
  const bim = calendar?.bimesters?.find(b => b.id === bimesterId);
  return {
    periodoInicio: bim?.startDate || '',
    periodoFim: bim?.endDate || '',
    linhas: [],
  };
}

function defaultPlanoAulaPayload(quinzenaNumero = 1): PlanoAulaQuinzenalPayload {
  return {
    quinzenaNumero,
    periodoData: '',
    numeroAulasPrevistas: '',
    aprendizagemEssencial: '',
    habilidadesPrevias: '',
    estrategias: '',
    aulasDesenvolvimento: [],
    avaliacao: '',
    adaptacaoCurricular: '',
  };
}

function createStandardSteps() {
  return [
    { id: `st_${Date.now()}_1`, titulo: '1. Etapa de Sensibilização', tempoSugerido: '5 minutos', topicos: '' },
    { id: `st_${Date.now()}_2`, titulo: '2. Problematização e Análise', tempoSugerido: '15 minutos', topicos: '' },
    { id: `st_${Date.now()}_3`, titulo: '3. Mediação e Sistematização', tempoSugerido: '15 minutos', topicos: '' },
    { id: `st_${Date.now()}_4`, titulo: '4. Consolidação e Verificação', tempoSugerido: '10 minutos', topicos: '' },
  ];
}

export const PlanningDocumentEditor: React.FC<PlanningDocumentEditorProps> = ({
  document: initialDoc,
  school,
  currentUser,
  classes,
  students = [],
  curricula,
  deadlines,
  allDocuments,
  workspace,
  calendar,
  availableDisciplines,
  onSave,
  onDuplicate,
  onDuplicateBatch,
  onClose,
}) => {
  const [doc, setDoc] = useState<PlanningDocument>(() => ({
    ...initialDoc,
    planoEnsino:
      initialDoc.tipo === 'plano_ensino'
        ? initialDoc.planoEnsino || defaultPlanoEnsinoPayload(initialDoc.bimestre, calendar)
        : initialDoc.planoEnsino,
    planoAulaQuinzenal:
      initialDoc.tipo === 'plano_aula_quinzenal'
        ? initialDoc.planoAulaQuinzenal || defaultPlanoAulaPayload(1)
        : initialDoc.planoAulaQuinzenal,
  }));

  const [isSaving, setIsSaving] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isAssisting, setIsAssisting] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [showExternalDetails, setShowExternalDetails] = useState(false);
  const [lessonPickerFilter, setLessonPickerFilter] = useState<'all' | 'saresp' | 'saeb' | 'pp'>('all');
  const [showPlanoEnsinoPicker, setShowPlanoEnsinoPicker] = useState<boolean>(
    () => initialDoc.tipo === 'plano_ensino' && (initialDoc.planoEnsino?.linhas?.length || 0) === 0
  );
  const [planoEnsinoPickerFilter, setPlanoEnsinoPickerFilter] = useState<'all' | 'saresp' | 'saeb' | 'pp'>('all');
  const [planoDisciplineFilter, setPlanoDisciplineFilter] = useState<string>('all');
  const [showAllSchoolGuides, setShowAllSchoolGuides] = useState<boolean>(false);

  // Replicação inteligente para outras turmas da mesma Série/Ano
  const [showReplicateModal, setShowReplicateModal] = useState(false);
  const [selectedReplicateClassIds, setSelectedReplicateClassIds] = useState<string[]>([]);
  const [showUnassignedSameSeries, setShowUnassignedSameSeries] = useState(false);
  const [isReplicating, setIsReplicating] = useState(false);

  // Desfazer último deslocamento +1 / -1 aula no Plano de Ensino
  const [lastShiftUndo, setLastShiftUndo] = useState<{ linhas: PlanoEnsinoRow[]; label: string } | null>(null);

  // Parecer da Coordenação
  const isCoordinator =
    currentUser.role === 'gestao_paac' ||
    currentUser.role === 'admin' ||
    currentUser.role === 'admin_escola' ||
    currentUser.role === 'super_admin' ||
    Boolean(currentUser.isUniversal);
  const [coordFeedback, setCoordFeedback] = useState(doc.comentarioCoordenacao || '');

  const sortedCurricula = useMemo(() => sortCurriculaEntries(curricula), [curricula]);
  const aiEnabledForSchool = useMemo(() => isAiEnabledForSchool(school), [school]);

  // Planos PAEE ativos (Educação Especial) para enriquecer automaticamente as sugestões DUA da turma
  const canViewConfidentialPaee = useMemo(
    () => canManageEducacaoEspecial(currentUser),
    [currentUser]
  );

  const [paeePlanos, setPaeePlanos] = useState<EducacaoEspecialPlano[]>(() =>
    educacaoEspecialFirestoreService.getCachedPlanos(
      school?.id || currentUser.schoolId,
      doc.anoLetivo,
      canManageEducacaoEspecial(currentUser)
    )
  );

  useEffect(() => {
    const sId = school?.id || currentUser.schoolId;
    const unsub = educacaoEspecialFirestoreService.subscribePlanos(
      sId,
      doc.anoLetivo,
      list => setPaeePlanos(list),
      canViewConfidentialPaee
    );
    return () => unsub();
  }, [school?.id, currentUser.schoolId, doc.anoLetivo, canViewConfidentialPaee]);

  // Perfil agregado DUA / Inclusão da turma selecionada (sem expor nomes, laudos ou dados médicos)
  const duaTurmaProfile = useMemo(
    () =>
      buildDuaTurmaProfileAndSuggestions({
        students,
        classes,
        paeePlanos,
        classId: doc.turmaId,
        className: doc.turmaNome,
        anoSerie: doc.anoSerie,
        anoLetivo: doc.anoLetivo,
        discipline: doc.componenteCurricular,
        strictClassMatch: true,
      }),
    [
      students,
      classes,
      paeePlanos,
      doc.turmaId,
      doc.turmaNome,
      doc.anoSerie,
      doc.anoLetivo,
      doc.componenteCurricular,
      doc.tipo,
    ]
  );

  // Análise das aulas e disciplinas atribuídas ao docente em Grade Curricular & Calendário Letivo > Equipe & Docentes
  const teacherTeamAnalysis = useMemo(
    () =>
      analyzeTeacherTeamProfile({
        workspace,
        classes,
        curricula: sortedCurricula,
        user: doc.professorNome === currentUser.name ? currentUser : undefined,
        teacherName: doc.professorNome,
        teacherId: doc.professorId,
      }),
    [workspace, classes, sortedCurricula, doc.professorNome, doc.professorId, currentUser]
  );

  // Disciplinas que o professor leciona segundo Equipe & Docentes (+ atribuições na Grade)
  const teacherDisciplines = teacherTeamAnalysis.disciplines;
  const isCurriculumFilteredDoc = doc.tipo === 'plano_ensino';
  const restrictToTeacherDisciplines =
    isCurriculumFilteredDoc && teacherDisciplines.length > 0 && !showAllSchoolGuides;

  // Guias da Base Curricular filtrados pelas matérias do professor (Plano de Ensino)
  const filteredCurriculaForSelect = useMemo(() => {
    if (!restrictToTeacherDisciplines) return sortedCurricula;
    const base = teacherTeamAnalysis.matchingCurricula;
    if (planoDisciplineFilter === 'all') return base;
    return base.filter(c => isSameDiscipline(c.componenteCurricular, planoDisciplineFilter));
  }, [restrictToTeacherDisciplines, sortedCurricula, teacherTeamAnalysis.matchingCurricula, planoDisciplineFilter]);

  const exactSeriesFilteredCurricula = useMemo(
    () => filteredCurriculaForSelect.filter(c => teacherTeamAnalysis.exactAssignedCurriculaIds.has(c.id)),
    [filteredCurriculaForSelect, teacherTeamAnalysis.exactAssignedCurriculaIds]
  );

  const otherSeriesTeacherCurricula = useMemo(
    () => filteredCurriculaForSelect.filter(c => !teacherTeamAnalysis.exactAssignedCurriculaIds.has(c.id)),
    [filteredCurriculaForSelect, teacherTeamAnalysis.exactAssignedCurriculaIds]
  );

  // Matching Prioritized Curriculum (prioriza escolha explícita curriculoRefId e depois match automático)
  const matchedCurriculum = useMemo(
    () =>
      findMatchingCurriculum(sortedCurricula, {
        curriculoRefId: doc.curriculoRefId,
        bimestre: doc.bimestre,
        anoSerie: doc.anoSerie || extractGradeSeriesFromClassName(doc.turmaNome),
        componenteCurricular: doc.componenteCurricular,
        anoLetivo: doc.anoLetivo,
      }),
    [sortedCurricula, doc.curriculoRefId, doc.bimestre, doc.anoSerie, doc.turmaNome, doc.componenteCurricular, doc.anoLetivo]
  );

  // Resumo da distribuição de datas (Calendário Letivo × Grade Curricular) para o Plano de Ensino
  const scheduleDistributionPreview = useMemo(() => {
    if (doc.tipo !== 'plano_ensino') return null;
    const lessonsCount =
      (doc.planoEnsino?.linhas || []).filter(l => !l.isAvaliacaoMarco).length ||
      matchedCurriculum?.aulas.length ||
      0;
    if (lessonsCount <= 0 || !doc.componenteCurricular) return null;
    return computeLessonScheduleDistribution({
      workspace,
      calendar,
      bimesterId: doc.bimestre,
      className: doc.turmaNome || doc.anoSerie,
      anoSerie: doc.anoSerie,
      discipline: doc.componenteCurricular,
      teacherName: doc.professorNome,
      lessonsCount,
      periodoInicio: doc.planoEnsino?.periodoInicio,
      periodoFim: doc.planoEnsino?.periodoFim,
    });
  }, [
    doc.tipo,
    doc.planoEnsino?.linhas,
    doc.planoEnsino?.periodoInicio,
    doc.planoEnsino?.periodoFim,
    doc.bimestre,
    doc.turmaNome,
    doc.anoSerie,
    doc.componenteCurricular,
    doc.professorNome,
    matchedCurriculum?.aulas.length,
    workspace,
    calendar,
  ]);

  // Aplicabilidade do SAEB (exclusivamente Língua Portuguesa e Matemática) e resumo das avaliações externas
  const saebApplicable = useMemo(
    () => isSaebApplicableDiscipline(doc.componenteCurricular || matchedCurriculum?.componenteCurricular),
    [doc.componenteCurricular, matchedCurriculum?.componenteCurricular]
  );

  const externalSummary = useMemo(
    () => summarizeExternalAssessments(matchedCurriculum, doc.componenteCurricular),
    [matchedCurriculum, doc.componenteCurricular]
  );

  // Quinzenas disponíveis para o bimestre selecionado
  const bimesterQuinzenas = useMemo(() => {
    const fromDeadlines = deadlines
      .filter(d => d.tipoDocumento === 'plano_aula_quinzenal' && d.bimestre === doc.bimestre && d.ativo !== false)
      .sort((a, b) => (a.quinzenaNumero || 0) - (b.quinzenaNumero || 0));
    if (fromDeadlines.length > 0) {
      return fromDeadlines.map(d => ({
        quinzenaNumero: d.quinzenaNumero || 1,
        label: d.titulo,
        periodoInicio: d.periodoInicio || '',
        periodoFim: d.periodoFim || '',
        prazoId: d.id,
      }));
    }
    return generateBimesterQuinzenas(doc.bimestre, calendar).map(q => ({
      quinzenaNumero: q.quinzenaNumero,
      label: q.label,
      periodoInicio: q.periodoInicio,
      periodoFim: q.periodoFim,
      prazoId: '',
    }));
  }, [deadlines, doc.bimestre, calendar]);

  // Turmas da mesma Série/Ano no ano letivo selecionado para Replicação Inteligente
  const replicateCandidates = useMemo(() => {
    if (doc.tipo !== 'plano_ensino' && doc.tipo !== 'plano_aula_quinzenal') return [];
    const baseSeries = doc.anoSerie || extractGradeSeriesFromClassName(doc.turmaNome);
    if (!baseSeries) return [];

    const currentClassKey = normalizeTextKey(doc.turmaNome);
    const sameYearClasses = classes.filter(c => matchesAcademicYear(c.anoLetivo, doc.anoLetivo));

    const sameSeriesClasses = sameYearClasses.filter(c => {
      if (doc.turmaId && c.id === doc.turmaId) return false;
      if (currentClassKey && normalizeTextKey(c.name) === currentClassKey) return false;
      return isSameSeries(c.name, baseSeries) || isSameSeries(c.grade, baseSeries);
    });

    const regularLessonsCount =
      doc.tipo === 'plano_ensino'
        ? Math.max(1, (doc.planoEnsino?.linhas || []).filter(l => !l.isAvaliacaoMarco).length)
        : 0;

    return sameSeriesClasses
      .map(cls => {
        const clsKey = normalizeTextKey(cls.name);
        const matchingAssignments = teacherTeamAnalysis.assignments.filter(
          a => a.classId === cls.id || normalizeTextKey(a.className) === clsKey
        );
        const isAssignedSameDiscipline = matchingAssignments.some(a =>
          isSameDiscipline(a.discipline, doc.componenteCurricular)
        );
        const isAssignedToTeacher = matchingAssignments.length > 0;

        const existingDoc = allDocuments.find(
          d =>
            d.id !== doc.id &&
            d.tipo === doc.tipo &&
            matchesAcademicYear(d.anoLetivo, doc.anoLetivo) &&
            d.bimestre === doc.bimestre &&
            isSameDiscipline(d.componenteCurricular, doc.componenteCurricular) &&
            (d.turmaId === cls.id || normalizeTextKey(d.turmaNome) === clsKey) &&
            (doc.tipo !== 'plano_aula_quinzenal' ||
              (d.planoAulaQuinzenal?.quinzenaNumero || 1) === (doc.planoAulaQuinzenal?.quinzenaNumero || 1))
        );

        let weekdaysSummary = '';
        let previewDetail = '';
        let sourceLabel = '';

        if (doc.tipo === 'plano_ensino') {
          const dist = computeLessonScheduleDistribution({
            workspace,
            calendar,
            bimesterId: doc.bimestre,
            className: cls.name,
            anoSerie: extractGradeSeriesFromClassName(cls.name, cls.grade) || baseSeries,
            discipline: doc.componenteCurricular,
            teacherName: doc.professorNome,
            lessonsCount: regularLessonsCount,
            periodoInicio: doc.planoEnsino?.periodoInicio,
            periodoFim: doc.planoEnsino?.periodoFim,
          });
          weekdaysSummary = dist.weekdaysSummary || 'Grade padrão';
          const firstDate = dist.dates[0];
          const lastDate = dist.dates[dist.dates.length - 1];
          previewDetail = firstDate
            ? `${dist.totalSchoolSlots} aulas letivas · 1ª: ${firstDate}${lastDate && lastDate !== firstDate ? ` · Última: ${lastDate}` : ''}`
            : `${dist.totalSchoolSlots} aulas letivas no bimestre`;
          sourceLabel =
            dist.source === 'grade_turma'
              ? 'Grade da turma'
              : dist.source === 'grade_serie'
              ? 'Grade da série'
              : dist.source === 'matriz_curriculo'
              ? 'Matriz curricular'
              : 'Padrão';
        } else {
          const qInfo = computeQuinzenaScheduleForClass({
            workspace,
            calendar,
            bimesterId: doc.bimestre,
            quinzenaNumero: doc.planoAulaQuinzenal?.quinzenaNumero || 1,
            deadlines,
            className: cls.name,
            anoSerie: extractGradeSeriesFromClassName(cls.name, cls.grade) || baseSeries,
            discipline: doc.componenteCurricular,
            teacherName: doc.professorNome,
            fallbackPeriodoData: doc.planoAulaQuinzenal?.periodoData,
          });
          weekdaysSummary = qInfo.weekdaysSummary || 'Grade padrão';
          previewDetail = qInfo.periodoData
            ? `${qInfo.periodoData}${qInfo.totalSlots > 0 ? ` (${qInfo.totalSlots} aulas)` : ''}`
            : 'Datas da quinzena';
          sourceLabel =
            qInfo.source === 'grade_turma'
              ? 'Grade da turma'
              : qInfo.source === 'grade_serie'
              ? 'Grade da série'
              : qInfo.source === 'matriz_curriculo'
              ? 'Matriz curricular'
              : 'Padrão';
        }

        return {
          cls,
          isAssignedSameDiscipline,
          isAssignedToTeacher,
          existingDoc,
          weekdaysSummary,
          previewDetail,
          sourceLabel,
        };
      })
      .sort((a, b) => {
        if (a.isAssignedSameDiscipline !== b.isAssignedSameDiscipline) {
          return a.isAssignedSameDiscipline ? -1 : 1;
        }
        if (a.isAssignedToTeacher !== b.isAssignedToTeacher) {
          return a.isAssignedToTeacher ? -1 : 1;
        }
        return a.cls.name.localeCompare(b.cls.name, 'pt-BR', { numeric: true });
      });
  }, [
    doc.id,
    doc.tipo,
    doc.anoSerie,
    doc.turmaId,
    doc.turmaNome,
    doc.anoLetivo,
    doc.bimestre,
    doc.componenteCurricular,
    doc.professorNome,
    doc.planoEnsino?.linhas,
    doc.planoEnsino?.periodoInicio,
    doc.planoEnsino?.periodoFim,
    doc.planoAulaQuinzenal?.quinzenaNumero,
    doc.planoAulaQuinzenal?.periodoData,
    classes,
    teacherTeamAnalysis.assignments,
    allDocuments,
    workspace,
    calendar,
    deadlines,
  ]);

  const assignedReplicateCandidates = useMemo(
    () => replicateCandidates.filter(c => c.isAssignedToTeacher),
    [replicateCandidates]
  );

  const unassignedReplicateCandidates = useMemo(
    () => replicateCandidates.filter(c => !c.isAssignedToTeacher),
    [replicateCandidates]
  );

  const visibleReplicateCandidates = useMemo(() => {
    if (assignedReplicateCandidates.length > 0 && !showUnassignedSameSeries) {
      return assignedReplicateCandidates;
    }
    return replicateCandidates;
  }, [assignedReplicateCandidates, replicateCandidates, showUnassignedSameSeries]);

  const seriesOptions = useMemo(() => {
    const set = new Set<string>();
    classes.forEach(c => {
      const s = extractGradeSeriesFromClassName(c.name, c.grade);
      if (s) set.add(s);
    });
    curricula.forEach(c => {
      if (c.anoSerie) set.add(c.anoSerie);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [classes, curricula]);

  // =========================================================================
  // PRÉ-PREENCHIMENTO AUTOMÁTICO A PARTIR DO CURRÍCULO PRIORIZADO
  // =========================================================================
  const formatDistributionSummaryText = (
    dist: ReturnType<typeof computeLessonScheduleDistribution>
  ) => {
    const sourceLabel =
      dist.source === 'grade_turma'
        ? 'Grade da turma'
        : dist.source === 'grade_serie'
        ? 'Grade da série'
        : dist.source === 'matriz_curriculo'
        ? 'Matriz curricular'
        : 'Distribuição padrão';
    return `${dist.weeklyLessons} aula(s)/semana (${dist.weekdaysSummary}) · ${dist.totalSchoolSlots} aulas letivas entre ${formatIsoDateShortBr(dist.startIso)} e ${formatIsoDateShortBr(dist.endIso)} (${sourceLabel})`;
  };

  const applyRecalculatedDatesToPlano = (overrides?: {
    className?: string;
    anoSerie?: string;
    discipline?: string;
    bimesterId?: BimesterId;
    periodoInicio?: string;
    periodoFim?: string;
  }) => {
    setDoc(prev => {
      if (prev.tipo !== 'plano_ensino' || !prev.planoEnsino) return prev;
      const regularCount = prev.planoEnsino.linhas.filter(l => !l.isAvaliacaoMarco).length;
      if (regularCount === 0) return prev;
      const dist = computeLessonScheduleDistribution({
        workspace,
        calendar,
        bimesterId: overrides?.bimesterId || prev.bimestre,
        className: overrides?.className ?? (prev.turmaNome || prev.anoSerie),
        anoSerie: overrides?.anoSerie ?? prev.anoSerie,
        discipline: overrides?.discipline ?? prev.componenteCurricular,
        teacherName: prev.professorNome,
        lessonsCount: regularCount,
        periodoInicio: overrides?.periodoInicio ?? prev.planoEnsino.periodoInicio,
        periodoFim: overrides?.periodoFim ?? prev.planoEnsino.periodoFim,
      });
      let idx = 0;
      const nextLinhas = prev.planoEnsino.linhas.map(l => {
        if (l.isAvaliacaoMarco) return l;
        return { ...l, dataPrevista: dist.dates[idx++] || '' };
      });
      return {
        ...prev,
        planoEnsino: {
          ...prev.planoEnsino,
          periodoInicio: dist.startIso,
          periodoFim: dist.endIso,
          linhas: nextLinhas,
        },
      };
    });
  };

  const handlePrefillPlanoEnsino = () => {
    if (!matchedCurriculum) {
      setFeedbackBanner({
        type: 'err',
        text: 'Nenhum Guia do Currículo Priorizado publicado para este Bimestre, Série e Disciplina.',
      });
      return;
    }

    const bim = calendar?.bimesters?.find(b => b.id === doc.bimestre);
    const startIso = doc.planoEnsino?.periodoInicio || bim?.startDate || '';
    const endIso = doc.planoEnsino?.periodoFim || bim?.endDate || '';

    const { rows: linhas, distribution } = buildPlanoEnsinoRowsFromCurriculum({
      curriculum: matchedCurriculum,
      workspace,
      calendar,
      bimesterId: doc.bimestre,
      className: doc.turmaNome || doc.anoSerie,
      teacherName: doc.professorNome,
      periodoInicio: startIso,
      periodoFim: endIso,
    });

    setDoc(prev => {
      const existingMarcos = (prev.planoEnsino?.linhas || []).filter(l => l.isAvaliacaoMarco);
      return {
        ...prev,
        curriculoRefId: matchedCurriculum.id,
        planoEnsino: {
          periodoInicio: distribution.startIso || startIso,
          periodoFim: distribution.endIso || endIso,
          linhas: [...linhas, ...existingMarcos],
        },
      };
    });
    const priorityCount = linhas.filter(l => l.focoSaresp || l.focoSaeb || l.focoProvaPaulista).length;
    setFeedbackBanner({
      type: 'ok',
      text: `${linhas.length} aulas preenchidas automaticamente! ${formatDistributionSummaryText(distribution)}${priorityCount > 0 ? ` · ${priorityCount} com foco em avaliações externas` : ''}.`,
    });
  };

  const toggleLessonInPlanoAula = (lessonIdx: number) => {
    if (!matchedCurriculum) return;
    const lesson = matchedCurriculum.aulas[lessonIdx];
    if (!lesson) return;

    setDoc(prev => {
      const current = prev.planoAulaQuinzenal || defaultPlanoAulaPayload(1);
      const exists = current.aulasDesenvolvimento.some(a => a.aulaNumero === lesson.numero);

      let nextAulas: PlanoAulaDevelopmentLesson[];
      if (exists) {
        nextAulas = current.aulasDesenvolvimento.filter(a => a.aulaNumero !== lesson.numero);
      } else {
        const added = buildPlanoAulaLessonFromCurriculum(lesson, saebApplicable);
        nextAulas = [...current.aulasDesenvolvimento, added].sort((a, b) =>
          a.aulaNumero.localeCompare(b.aulaNumero, 'pt-BR', { numeric: true })
        );
      }

      const selectedCurriculumLessons = matchedCurriculum.aulas.filter(a =>
        nextAulas.some(na => na.aulaNumero === a.numero)
      );
      const summary =
        selectedCurriculumLessons.length > 0
          ? buildPlanoAulaSummaryFromLessons(
              selectedCurriculumLessons,
              matchedCurriculum.componenteCurricular || prev.componenteCurricular,
              matchedCurriculum.anoSerie || prev.anoSerie,
              saebApplicable
            )
          : null;

      const aeText =
        current.aprendizagemEssencial ||
        matchedCurriculum.aprendizagensEssenciais
          .map(ae => {
            const tags: string[] = [];
            if (ae.focoSaresp || ae.descritorSaresp?.trim()) tags.push('SARESP');
            if (saebApplicable && (ae.focoSaeb || ae.descritorSaeb?.trim())) tags.push('SAEB');
            const badge = tags.length > 0 ? ` [Foco: ${tags.join(' · ')}]` : '';
            return ae.codigo ? `${ae.codigo} — ${ae.descricao}${badge}` : `${ae.descricao}${badge}`;
          })
          .join('\n');

      const hpText =
        current.habilidadesPrevias ||
        matchedCurriculum.habilidadesPrevias
          .map(h => (h.codigo ? `(${h.codigo}) ${h.descricao}` : h.descricao))
          .join('\n');

      return {
        ...prev,
        curriculoRefId: matchedCurriculum.id,
        planoAulaQuinzenal: {
          ...current,
          aprendizagemEssencial: aeText,
          habilidadesPrevias: hpText,
          numeroAulasPrevistas: `${nextAulas.length} aula(s) do currículo`,
          estrategias: current.estrategias?.trim() ? current.estrategias : summary?.estrategias || '',
          avaliacao: current.avaliacao?.trim() ? current.avaliacao : summary?.avaliacao || '',
          adaptacaoCurricular: current.adaptacaoCurricular?.trim()
            ? current.adaptacaoCurricular
            : summary?.adaptacaoCurricular || '',
          aulasDesenvolvimento: nextAulas,
        },
      };
    });
  };

  const handleRebuildPlanoAulaFromLocalDocs = () => {
    if (!matchedCurriculum || !doc.planoAulaQuinzenal) return;
    const current = doc.planoAulaQuinzenal;
    if (current.aulasDesenvolvimento.length === 0) {
      setFeedbackBanner({
        type: 'err',
        text: 'Selecione pelo menos uma aula da Base Curricular acima antes de preencher as etapas.',
      });
      return;
    }

    const selectedCurrLessons = matchedCurriculum.aulas.filter(a =>
      current.aulasDesenvolvimento.some(da => da.aulaNumero === a.numero)
    );
    if (selectedCurrLessons.length === 0) {
      setFeedbackBanner({
        type: 'err',
        text: 'As aulas atuais não correspondem a aulas do Guia selecionado.',
      });
      return;
    }

    const rebuiltAulas = current.aulasDesenvolvimento.map(da => {
      const match = matchedCurriculum.aulas.find(a => a.numero === da.aulaNumero);
      return match ? buildPlanoAulaLessonFromCurriculum(match, saebApplicable) : da;
    });
    const summary = buildPlanoAulaSummaryFromLessons(
      selectedCurrLessons,
      matchedCurriculum.componenteCurricular || doc.componenteCurricular,
      matchedCurriculum.anoSerie || doc.anoSerie,
      saebApplicable
    );
    const mdCount = selectedCurrLessons.filter(l => Boolean(l.materialDigital)).length;

    setDoc(prev => ({
      ...prev,
      curriculoRefId: matchedCurriculum.id,
      planoAulaQuinzenal: {
        ...(prev.planoAulaQuinzenal || defaultPlanoAulaPayload(1)),
        estrategias: summary.estrategias,
        avaliacao: summary.avaliacao,
        adaptacaoCurricular: summary.adaptacaoCurricular,
        aulasDesenvolvimento: rebuiltAulas,
      },
    }));

    setFeedbackBanner({
      type: 'ok',
      text:
        mdCount > 0
          ? `Plano de Aula atualizado localmente com as 5 etapas oficiais a partir do Material Digital (${mdCount}/${selectedCurrLessons.length} aula(s) com slides vinculados).`
          : `Plano de Aula atualizado localmente com as 5 etapas oficiais a partir do Guia do Currículo Priorizado.`,
    });
  };

  // Escolha explícita de um Guia publicado na Base Curricular
  const handleSelectCurriculumGuide = (curriculumId: string) => {
    if (!curriculumId) {
      setDoc(prev => ({ ...prev, curriculoRefId: '' }));
      return;
    }
    const chosen = sortedCurricula.find(c => c.id === curriculumId);
    if (!chosen) return;
    const bimCfg = calendar?.bimesters?.find(b => b.id === chosen.bimestre);

    // Escolhe a turma mais compatível (priorizando turmas atribuídas ao professor para essa série e disciplina)
    const exactAssignedClass = teacherTeamAnalysis.assignments.find(
      a => isSameSeries(a.anoSerie, chosen.anoSerie) && isSameDiscipline(a.discipline, chosen.componenteCurricular)
    );
    const sameSeriesAssignedClass = teacherTeamAnalysis.assignments.find(a =>
      isSameSeries(a.anoSerie, chosen.anoSerie)
    );
    const schoolSeriesClass = classes.find(c => isSameSeries(c.name, chosen.anoSerie));

    const keepCurrentClass =
      Boolean(doc.turmaNome) &&
      isSameSeries(doc.turmaNome, chosen.anoSerie) &&
      (teacherTeamAnalysis.assignments.length === 0 ||
        teacherTeamAnalysis.assignments.some(
          a => a.className === doc.turmaNome && isSameDiscipline(a.discipline, chosen.componenteCurricular)
        ));

    const resolvedClassName = keepCurrentClass
      ? doc.turmaNome
      : exactAssignedClass?.className ||
        sameSeriesAssignedClass?.className ||
        schoolSeriesClass?.name ||
        doc.turmaNome ||
        '';

    const resolvedClassId =
      classes.find(c => c.name === resolvedClassName)?.id ||
      exactAssignedClass?.classId ||
      schoolSeriesClass?.id ||
      '';

    if (doc.tipo === 'plano_ensino') {
      const startIso = bimCfg?.startDate || '';
      const endIso = bimCfg?.endDate || '';
      const { rows: autoRows, distribution } = buildPlanoEnsinoRowsFromCurriculum({
        curriculum: chosen,
        workspace,
        calendar,
        bimesterId: chosen.bimestre,
        className: resolvedClassName || chosen.anoSerie,
        teacherName: doc.professorNome,
        periodoInicio: startIso,
        periodoFim: endIso,
      });

      setDoc(prev => {
        const existingMarcos = (prev.planoEnsino?.linhas || []).filter(l => l.isAvaliacaoMarco);
        return {
          ...prev,
          curriculoRefId: chosen.id,
          anoLetivo: chosen.anoLetivo || prev.anoLetivo,
          bimestre: chosen.bimestre,
          componenteCurricular: chosen.componenteCurricular,
          anoSerie: chosen.anoSerie,
          turmaNome: resolvedClassName,
          turmaId: resolvedClassId,
          planoEnsino: {
            periodoInicio: distribution.startIso || startIso,
            periodoFim: distribution.endIso || endIso,
            linhas: [...autoRows, ...existingMarcos],
          },
        };
      });

      setPlanoEnsinoPickerFilter('all');
      setShowPlanoEnsinoPicker(false);
      const priorityCount = autoRows.filter(l => l.focoSaresp || l.focoSaeb || l.focoProvaPaulista).length;
      setFeedbackBanner({
        type: 'ok',
        text: `Plano de Ensino preenchido automaticamente com ${autoRows.length} aula(s) de ${chosen.componenteCurricular} (${chosen.anoSerie} · ${BIMESTER_LABELS[chosen.bimestre]})! ${formatDistributionSummaryText(distribution)}${priorityCount > 0 ? ` · ${priorityCount} com foco em avaliações externas` : ''}.`,
      });
      return;
    }

    setDoc(prev => ({
      ...prev,
      curriculoRefId: chosen.id,
      anoLetivo: chosen.anoLetivo || prev.anoLetivo,
      bimestre: chosen.bimestre,
      componenteCurricular: chosen.componenteCurricular,
      anoSerie: chosen.anoSerie,
      turmaNome: resolvedClassName,
      turmaId: resolvedClassId,
      planoEnsino: prev.planoEnsino
        ? {
            ...prev.planoEnsino,
            periodoInicio: bimCfg?.startDate || prev.planoEnsino.periodoInicio,
            periodoFim: bimCfg?.endDate || prev.planoEnsino.periodoFim,
          }
        : prev.planoEnsino,
    }));
    setLessonPickerFilter('all');
    setPlanoEnsinoPickerFilter('all');
    setFeedbackBanner({
      type: 'ok',
      text: `Guia selecionado: ${chosen.componenteCurricular} · ${chosen.anoSerie} · ${BIMESTER_LABELS[chosen.bimestre]} (${chosen.aulas.length} aulas prontas para escolha).`,
    });
  };

  // Constrói uma linha de Plano de Ensino a partir de uma aula do Currículo Priorizado
  const buildPlanoEnsinoRowFromLesson = (
    aula: PrioritizedCurriculumEntry['aulas'][number],
    idx: number,
    suggestedDate = ''
  ): PlanoEnsinoRow => {
    const focoSaresp = Boolean(aula.cobrancaSaresp || aula.descritorSaresp?.trim());
    const focoSaeb = saebApplicable && Boolean(aula.cobrancaSaeb || aula.descritorSaeb?.trim());
    const focoProvaPaulista = Boolean(aula.cobrancaProvaPaulista || aula.descritorProvaPaulista?.trim());

    const descParts: string[] = [];
    if (aula.descritorSaresp?.trim()) descParts.push(`SARESP: ${aula.descritorSaresp.trim()}`);
    if (focoSaeb && aula.descritorSaeb?.trim()) descParts.push(`SAEB: ${aula.descritorSaeb.trim()}`);
    if (aula.descritorProvaPaulista?.trim()) descParts.push(`Prova Paulista: ${aula.descritorProvaPaulista.trim()}`);

    const avaliacaoParts: string[] = [];
    if (aula.objetivos) avaliacaoParts.push(`Verificação do objetivo: ${aula.objetivos}`);
    if (descParts.length > 0) avaliacaoParts.push(descParts.join(' | '));

    return {
      id: `row_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
      aulaNumero: aula.numero || String(idx + 1).padStart(2, '0'),
      isAvaliacaoMarco: false,
      dataPrevista: suggestedDate,
      conteudo:
        aula.titulo && aula.conteudo && aula.titulo !== aula.conteudo
          ? `${aula.titulo} — ${aula.conteudo}`
          : aula.conteudo || aula.titulo,
      estrategiasDidaticas: '',
      recursosPedagogicos:
        [aula.recursosSugeridos, aula.livroEstudanteRef].filter(Boolean).join(' · ') ||
        'Material Digital SEDUC-SP, Livro do Estudante e Lousa.',
      avaliacao: avaliacaoParts.join('\n'),
      ministrada: false,
      focoSaresp,
      focoSaeb,
      focoProvaPaulista,
      descritorAvaliacaoExterna: descParts.join(' | '),
    };
  };

  // Escolha granular de uma aula específica no Plano de Ensino
  const toggleLessonInPlanoEnsino = (lessonIdx: number) => {
    if (!matchedCurriculum) return;
    const aula = matchedCurriculum.aulas[lessonIdx];
    if (!aula) return;

    const suggestedDates = suggestLessonDatesForClass({
      workspace,
      calendar,
      bimesterId: doc.bimestre,
      className: doc.turmaNome || doc.anoSerie,
      discipline: doc.componenteCurricular,
      teacherName: doc.professorNome,
      lessonsCount: matchedCurriculum.aulas.length,
    });

    setDoc(prev => {
      const pe = prev.planoEnsino || defaultPlanoEnsinoPayload(prev.bimestre, calendar);
      const targetNum = aula.numero || String(lessonIdx + 1).padStart(2, '0');
      const exists = pe.linhas.some(l => !l.isAvaliacaoMarco && l.aulaNumero === targetNum);
      let nextRows: PlanoEnsinoRow[];
      if (exists) {
        nextRows = pe.linhas.filter(l => l.isAvaliacaoMarco || l.aulaNumero !== targetNum);
      } else {
        const added = buildPlanoEnsinoRowFromLesson(aula, lessonIdx, suggestedDates[lessonIdx] || '');
        const regular = [...pe.linhas.filter(l => !l.isAvaliacaoMarco), added].sort((a, b) =>
          (a.aulaNumero || '').localeCompare(b.aulaNumero || '', 'pt-BR', { numeric: true })
        );
        const marcos = pe.linhas.filter(l => l.isAvaliacaoMarco);
        nextRows = [...regular, ...marcos];
      }
      return {
        ...prev,
        curriculoRefId: matchedCurriculum.id,
        planoEnsino: { ...pe, linhas: nextRows },
      };
    });
  };

  // Escolha granular de Aprendizagens Essenciais e Habilidades Prévias no Plano de Aula Quinzenal
  const toggleLineInPlanoAulaField = (
    field: 'aprendizagemEssencial' | 'habilidadesPrevias',
    lineText: string
  ) => {
    const clean = lineText.trim();
    if (!clean) return;
    setDoc(prev => {
      const p = prev.planoAulaQuinzenal || defaultPlanoAulaPayload(1);
      const existingLines = (p[field] || '')
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean);
      const exists = existingLines.includes(clean);
      const nextLines = exists ? existingLines.filter(l => l !== clean) : [...existingLines, clean];
      return {
        ...prev,
        curriculoRefId: matchedCurriculum?.id || prev.curriculoRefId,
        planoAulaQuinzenal: { ...p, [field]: nextLines.join('\n') },
      };
    });
  };

  // =========================================================================
  // RASCUNHO ASSISTIDO POR IA — EXCLUSIVO PLANO PREMIUM (COM PROMPT PADRONIZADO)
  // =========================================================================
  const handleAssistDraft = async () => {
    if (!aiEnabledForSchool) {
      setFeedbackBanner({
        type: 'err',
        text: 'O Rascunho Assistido por IA é um recurso exclusivo do Plano Premium (liberado na Central Master). No plano padrão 100% local, todos os documentos são preenchidos automaticamente com os documentos locais da escola.',
      });
      return;
    }

    setIsAssisting(true);
    setFeedbackBanner(null);
    try {
      let contexto: Record<string, any> = {
        componenteCurricular: doc.componenteCurricular,
        anoSerie: doc.anoSerie,
        turmaNome: doc.turmaNome,
        bimestre: BIMESTER_LABELS[doc.bimestre],
        saebApplicable,
        aprendizagensEssenciaisGuia: (matchedCurriculum?.aprendizagensEssenciais || []).map(ae => ({
          codigo: ae.codigo,
          descricao: ae.descricao,
          focoSaresp: Boolean(ae.focoSaresp || ae.descritorSaresp?.trim()),
          descritorSaresp: ae.descritorSaresp || '',
          ...(saebApplicable
            ? {
                focoSaeb: Boolean(ae.focoSaeb || ae.descritorSaeb?.trim()),
                descritorSaeb: ae.descritorSaeb || '',
              }
            : {}),
        })),
        habilidadesPreviasGuia: (matchedCurriculum?.habilidadesPrevias || []).map(h =>
          h.codigo ? `${h.codigo}: ${h.descricao}` : h.descricao
        ),
      };

      if (doc.tipo === 'plano_aula_quinzenal') {
        const p = doc.planoAulaQuinzenal || defaultPlanoAulaPayload(1);
        if (p.aulasDesenvolvimento.length === 0) {
          throw new Error('Selecione ou adicione pelo menos uma aula antes de gerar o rascunho.');
        }
        contexto = {
          ...contexto,
          quinzenaNumero: p.quinzenaNumero,
          periodoData: p.periodoData,
          numeroAulasPrevistas: p.numeroAulasPrevistas,
          aprendizagemEssencial: p.aprendizagemEssencial,
          habilidadesPrevias: p.habilidadesPrevias,
          aulas: p.aulasDesenvolvimento.map(a => {
            const currMatch = matchedCurriculum?.aulas.find(ca => ca.numero === a.aulaNumero);
            return {
              aulaNumero: a.aulaNumero,
              titulo: a.titulo,
              objetivos: a.objetivos,
              habilidadePaulista: a.habilidadePaulista || '',
              cobrancaSaresp: a.cobrancaSaresp,
              descritorSaresp: a.descritorSaresp,
              ...(saebApplicable ? { cobrancaSaeb: a.cobrancaSaeb, descritorSaeb: a.descritorSaeb } : {}),
              cobrancaProvaPaulista: a.cobrancaProvaPaulista,
              descritorProvaPaulista: a.descritorProvaPaulista,
              ...(currMatch?.materialDigital
                ? {
                    materialDigital: {
                      paraComecar: currMatch.materialDigital.paraComecar,
                      tecnicasAtivas: currMatch.materialDigital.tecnicasAtivas,
                      videos: currMatch.materialDigital.videos.slice(0, 3),
                      pauseResponda: currMatch.materialDigital.pauseResponda.slice(0, 2),
                      naPratica: currMatch.materialDigital.naPratica,
                      encerramento: currMatch.materialDigital.encerramento,
                      trilhaExercicios: currMatch.materialDigital.trilhaExercicios,
                      conducaoProfessor: currMatch.materialDigital.conducaoProfessor.slice(0, 4),
                    },
                  }
                : {}),
            };
          }),
        };
      } else {
        const pe = doc.planoEnsino || defaultPlanoEnsinoPayload(doc.bimestre, calendar);
        const regularRows = pe.linhas.filter(l => !l.isAvaliacaoMarco);
        if (regularRows.length === 0) {
          throw new Error('Selecione um Guia na Base Curricular ou adicione aulas antes de gerar o rascunho.');
        }
        contexto = {
          ...contexto,
          periodoInicio: pe.periodoInicio,
          periodoFim: pe.periodoFim,
          aulas: regularRows.map(r => {
            const currMatch = matchedCurriculum?.aulas.find(ca => ca.numero === r.aulaNumero);
            return {
              aulaNumero: r.aulaNumero,
              dataPrevista: r.dataPrevista,
              conteudo: r.conteudo,
              recursosPedagogicos: r.recursosPedagogicos,
              avaliacao: r.avaliacao,
              focoSaresp: r.focoSaresp,
              ...(saebApplicable ? { focoSaeb: r.focoSaeb } : {}),
              focoProvaPaulista: r.focoProvaPaulista,
              descritorAvaliacaoExterna: r.descritorAvaliacaoExterna || '',
              ...(currMatch?.materialDigital
                ? {
                    materialDigital: {
                      paraComecar: currMatch.materialDigital.paraComecar,
                      tecnicasAtivas: currMatch.materialDigital.tecnicasAtivas,
                      videos: currMatch.materialDigital.videos.slice(0, 2),
                      naPratica: currMatch.materialDigital.naPratica,
                      trilhaExercicios: currMatch.materialDigital.trilhaExercicios,
                    },
                  }
                : {}),
            };
          }),
        };
      }

      let draft: Record<string, any> | null = null;
      let usedFallback = false;

      try {
        const res = await fetch('/api/planning/assist-draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ docType: doc.tipo, contexto, allowAi: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.draft) {
          draft = data.draft;
          usedFallback = data?.mode === 'curricular_padrao';
        }
      } catch {
        // Falha temporária de rede/servidor — recorre ao gerador curricular local abaixo
      }

      if (!draft) {
        draft = buildDeterministicPlanningDraft(doc.tipo, contexto);
        usedFallback = true;
      }

      if (doc.tipo === 'plano_aula_quinzenal') {
        setDoc(prev => {
          const cur = prev.planoAulaQuinzenal || defaultPlanoAulaPayload(1);
          const etapasMap = new Map<string, any[]>();
          (draft!.etapasPorAula || []).forEach((item: any) => {
            if (item?.aulaNumero && Array.isArray(item.etapas)) {
              etapasMap.set(String(item.aulaNumero).trim(), item.etapas);
            }
          });
          const updatedAulas = cur.aulasDesenvolvimento.map((a, idx) => {
            const suggestedSteps = etapasMap.get(a.aulaNumero) || draft!.etapasPorAula?.[idx]?.etapas;
            if (!Array.isArray(suggestedSteps) || suggestedSteps.length === 0) return a;
            return {
              ...a,
              etapas: suggestedSteps.map((s: any, sIdx: number) => ({
                id: `st_${Date.now()}_${idx}_${sIdx}`,
                titulo: String(s.titulo || `Etapa ${sIdx + 1}`),
                tempoSugerido: String(s.tempoSugerido || ''),
                topicos: String(s.topicos || ''),
              })),
            };
          });
          return {
            ...prev,
            planoAulaQuinzenal: {
              ...cur,
              estrategias: draft!.estrategias || cur.estrategias,
              avaliacao: draft!.avaliacao || cur.avaliacao,
              adaptacaoCurricular: draft!.adaptacaoCurricular || cur.adaptacaoCurricular,
              aulasDesenvolvimento: updatedAulas,
            },
          };
        });
      } else if (doc.tipo === 'plano_ensino') {
        setDoc(prev => {
          const cur = prev.planoEnsino || defaultPlanoEnsinoPayload(prev.bimestre, calendar);
          const map = new Map<string, any>();
          (draft!.sugestoes || []).forEach((s: any) => {
            if (s?.aulaNumero) map.set(String(s.aulaNumero).trim(), s);
          });
          const nextRows = cur.linhas.map(row => {
            if (row.isAvaliacaoMarco) return row;
            const sug = map.get(row.aulaNumero);
            if (!sug) return row;
            return {
              ...row,
              estrategiasDidaticas: sug.estrategiasDidaticas || row.estrategiasDidaticas,
              recursosPedagogicos: sug.recursosPedagogicos || row.recursosPedagogicos,
              avaliacao: sug.avaliacao || row.avaliacao,
            };
          });
          return { ...prev, planoEnsino: { ...cur, linhas: nextRows } };
        });
      }

      setFeedbackBanner({
        type: 'ok',
        text: usedFallback
          ? 'Rascunho gerado localmente com base nos documentos curriculares (serviço de IA temporariamente indisponível). Revise e personalize como desejar.'
          : 'Rascunho Assistido (IA · Plano Premium) aplicado seguindo as diretrizes oficiais de planejamento pedagógico! Revise e personalize como desejar.',
      });
    } catch (err: any) {
      setFeedbackBanner({ type: 'err', text: err?.message || 'Erro ao gerar rascunho.' });
    } finally {
      setIsAssisting(false);
    }
  };

  const handleApplyDuaSuggestions = () => {
    if (doc.tipo !== 'plano_aula_quinzenal' || !doc.planoAulaQuinzenal) return;
    if (!duaTurmaProfile.suggestedText) return;

    const currentText = (doc.planoAulaQuinzenal.adaptacaoCurricular || '').trim();
    if (currentText.includes(duaTurmaProfile.suggestedText)) {
      setFeedbackBanner({
        type: 'ok',
        text: 'As sugestões DUA baseadas no perfil da turma já estão preenchidas na Rota Pedagógica Adaptada.',
      });
      return;
    }

    setDoc({
      ...doc,
      planoAulaQuinzenal: {
        ...doc.planoAulaQuinzenal,
        adaptacaoCurricular: currentText
          ? `${currentText}\n\n${duaTurmaProfile.suggestedText}`
          : duaTurmaProfile.suggestedText,
      },
    });
    setFeedbackBanner({
      type: 'ok',
      text: `Sugestões DUA baseadas no perfil da turma (${duaTurmaProfile.count} estudante(s)) inseridas na Rota Pedagógica Adaptada.`,
    });
  };

  const handleExportOfficialPdf = async () => {
    setIsExportingPdf(true);
    try {
      await exportPlanningDocumentPdf(doc, school);
    } catch (err: any) {
      setFeedbackBanner({
        type: 'err',
        text: err?.message || 'Não foi possível gerar o PDF oficial.',
      });
    } finally {
      setIsExportingPdf(false);
    }
  };

  // =========================================================================
  // SALVAMENTO / ENVIO / VALIDAÇÃO / DUPLICAÇÃO
  // =========================================================================
  const handlePersist = async (nextStatus?: PlanningDocument['status'], customFeedback?: string) => {
    if (!doc.componenteCurricular.trim()) {
      setFeedbackBanner({ type: 'err', text: 'Informe o Componente Curricular.' });
      return;
    }
    if (!doc.turmaNome.trim()) {
      setFeedbackBanner({ type: 'err', text: 'Informe a Turma / Sala.' });
      return;
    }

    setIsSaving(true);
    setFeedbackBanner(null);
    try {
      const now = new Date().toISOString();
      const targetStatus = nextStatus || doc.status;
      const baseDoc: PlanningDocument = {
        ...doc,
        anoSerie: doc.anoSerie || extractGradeSeriesFromClassName(doc.turmaNome),
        status: targetStatus,
        enviadoEm: targetStatus === 'enviado' ? now : doc.enviadoEm,
        comentarioCoordenacao:
          customFeedback !== undefined ? customFeedback : doc.comentarioCoordenacao,
        atualizadoEm: now,
      };

      let toSave: PlanningDocument = baseDoc;
      let signatureFeedback = '';

      if (targetStatus === 'validado' && isCoordinator) {
        const signature = await generatePlanningValidationSignature({
          doc: baseDoc,
          validatorName: currentUser.name,
          validatorRole: currentUser.role,
          validatedAtIso: now,
        });
        toSave = {
          ...baseDoc,
          validadoEm: signature.validatedAtIso,
          validadoPor: currentUser.name,
          validadoPorRole: signature.validatorRoleLabel,
          validacaoHashSha256: signature.hashSha256,
          validacaoCodigoCurto: signature.shortCode,
          validacaoProtocolo: signature.protocolCode,
        };
        signatureFeedback = `Documento validado com assinatura digital! Protocolo ${signature.protocolCode} · SHA-256: ${signature.shortCode}`;
      } else if (targetStatus !== 'validado') {
        toSave = {
          ...baseDoc,
          validadoEm: undefined,
          validadoPor: undefined,
          validadoPorRole: undefined,
          validacaoHashSha256: undefined,
          validacaoCodigoCurto: undefined,
          validacaoProtocolo: undefined,
        };
      }

      await onSave(toSave);
      setDoc(toSave);
      setFeedbackBanner({
        type: 'ok',
        text:
          targetStatus === 'enviado'
            ? 'Documento enviado para validação da Coordenação!'
            : targetStatus === 'validado'
            ? signatureFeedback || 'Documento validado pela Coordenação!'
            : targetStatus === 'ajuste_solicitado'
            ? 'Solicitação de ajuste registrada e sinalizada ao professor!'
            : 'Rascunho salvo com sucesso!',
      });
    } catch (err: any) {
      setFeedbackBanner({ type: 'err', text: err?.message || 'Erro ao salvar documento.' });
    } finally {
      setIsSaving(false);
    }
  };

  const openReplicateModal = () => {
    const defaultList =
      assignedReplicateCandidates.length > 0 ? assignedReplicateCandidates : replicateCandidates;
    const preselected = defaultList
      .filter(item => !item.existingDoc)
      .map(item => item.cls.id);
    setSelectedReplicateClassIds(preselected);
    setShowUnassignedSameSeries(false);
    setShowReplicateModal(true);
  };

  const toggleReplicateClassSelection = (classId: string) => {
    setSelectedReplicateClassIds(prev =>
      prev.includes(classId) ? prev.filter(id => id !== classId) : [...prev, classId]
    );
  };

  const handleConfirmReplication = async () => {
    if ((!onDuplicate && !onDuplicateBatch) || selectedReplicateClassIds.length === 0) return;
    setIsReplicating(true);
    setFeedbackBanner(null);
    setLastShiftUndo(null);
    try {
      const selectedItems = replicateCandidates.filter(item =>
        selectedReplicateClassIds.includes(item.cls.id)
      );
      if (selectedItems.length === 0) return;

      const builtCopies = selectedItems.map((item, idx) =>
        clonePlanningDocumentForTargetClass({
          sourceDoc: doc,
          targetClass: item.cls,
          workspace,
          calendar,
          deadlines,
          batchIndex: idx,
        })
      );
      const clonedDocs = builtCopies.map(b => b.clonedDoc);

      if (onDuplicateBatch) {
        await onDuplicateBatch(clonedDocs, doc);
      } else if (onDuplicate) {
        for (const copy of clonedDocs) {
          await onDuplicate(copy);
        }
      }

      const targetNames = selectedItems.map(i => i.cls.name).join(', ');
      setShowReplicateModal(false);
      setSelectedReplicateClassIds([]);
      setFeedbackBanner({
        type: 'ok',
        text: `Planejamento replicado como Rascunho para ${selectedItems.length} turma(s) (${targetNames}) com datas recalculadas automaticamente pela Grade Horária e Calendário Letivo ${doc.anoLetivo}!`,
      });
    } catch (err: any) {
      setFeedbackBanner({ type: 'err', text: err?.message || 'Erro ao replicar planejamento.' });
    } finally {
      setIsReplicating(false);
    }
  };

  const handleShiftPlanoSchedule = (rowIdx: number, delta: 1 | -1) => {
    if (doc.tipo !== 'plano_ensino' || !doc.planoEnsino) return;
    const prevLinhas = doc.planoEnsino.linhas;
    const targetRow = prevLinhas[rowIdx];
    if (!targetRow || targetRow.isAvaliacaoMarco) return;

    const result = shiftPlanoEnsinoScheduleFromRow({
      linhas: prevLinhas,
      startRowIdx: rowIdx,
      delta,
      workspace,
      calendar,
      bimesterId: doc.bimestre,
      className: doc.turmaNome || doc.anoSerie,
      anoSerie: doc.anoSerie,
      discipline: doc.componenteCurricular,
      teacherName: doc.professorNome,
      periodoInicio: doc.planoEnsino.periodoInicio,
      periodoFim: doc.planoEnsino.periodoFim,
    });

    if (!result.changed) {
      setLastShiftUndo(null);
      setFeedbackBanner({
        type: 'err',
        text: result.reachedBimesterStart
          ? 'Esta aula já está alocada no primeiro horário letivo do bimestre.'
          : 'Não foi possível recalcular o deslocamento a partir desta linha. Verifique o período do bimestre.',
      });
      return;
    }

    const aulaTag = targetRow.aulaNumero ? `Aula ${targetRow.aulaNumero}` : `linha ${rowIdx + 1}`;
    setLastShiftUndo({
      linhas: prevLinhas,
      label: `${delta === 1 ? '+1' : '-1'} aula a partir da ${aulaTag}`,
    });
    setDoc(prev => ({
      ...prev,
      planoEnsino: prev.planoEnsino
        ? {
            ...prev.planoEnsino,
            linhas: result.linhas,
          }
        : prev.planoEnsino,
    }));

    const overflowNotice =
      result.overflowCount > 0
        ? ` Atenção: ${result.overflowCount} aula(s) ultrapassaram o término do bimestre (${formatIsoDateShortBr(result.bimesterEndIso)}) — avalie reposição ou reagrupamento.`
        : '';

    setFeedbackBanner({
      type: 'ok',
      text:
        delta === 1
          ? `Cronograma empurrado +1 aula a partir da ${aulaTag} (${result.shiftedRowsCount} linha(s) ajustada(s) na grade ${result.weekdaysSummary || 'da turma'}, respeitando feriados e recessos).${overflowNotice}`
          : `Cronograma puxado -1 aula a partir da ${aulaTag} (${result.shiftedRowsCount} linha(s) antecipada(s) para reposição).`,
    });
  };

  const handleUndoLastShift = () => {
    if (!lastShiftUndo || doc.tipo !== 'plano_ensino' || !doc.planoEnsino) return;
    const snapshot = lastShiftUndo;
    setDoc(prev => ({
      ...prev,
      planoEnsino: prev.planoEnsino
        ? { ...prev.planoEnsino, linhas: snapshot.linhas }
        : prev.planoEnsino,
    }));
    setLastShiftUndo(null);
    setFeedbackBanner({
      type: 'ok',
      text: `Deslocamento (${snapshot.label}) desfeito. Datas anteriores restauradas.`,
    });
  };

  const statusMeta = PLANNING_STATUS_META[doc.status];

  return (
    <div className="space-y-4">
      {/* Barra superior do editor */}
      <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Voltar à lista
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-slate-900 truncate">
                {PLANNING_DOC_TYPE_LABELS[doc.tipo]}
              </h2>
              <span className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${statusMeta.bgClass} ${statusMeta.textClass} ${statusMeta.borderClass}`}>
                {statusMeta.label}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(doc.tipo === 'plano_ensino' || doc.tipo === 'plano_aula_quinzenal') &&
            (onDuplicate || onDuplicateBatch) && (
              <button
                type="button"
                onClick={openReplicateModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-xs font-semibold text-indigo-800 cursor-pointer whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" /> Replicar para outras turmas
              </button>
            )}

          <button
            type="button"
            disabled={isExportingPdf}
            onClick={handleExportOfficialPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-60 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
          >
            {isExportingPdf ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileDown className="w-3.5 h-3.5" />
            )}
            PDF Oficial
          </button>

          <button
            type="button"
            disabled={isSaving}
            onClick={() => handlePersist('rascunho')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Salvar Rascunho
          </button>

          <button
            type="button"
            disabled={isSaving}
            onClick={() => handlePersist('enviado')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" /> Enviar p/ Coordenação
          </button>
        </div>
      </div>

      {/* Modal de Replicação Inteligente para Outras Turmas */}
      {showReplicateModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="replicate-planning-modal-title"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden">
            {/* Cabeçalho do Modal */}
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 id="replicate-planning-modal-title" className="text-base font-bold text-slate-900">
                  Replicar para outras turmas
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {PLANNING_DOC_TYPE_LABELS[doc.tipo]} · <strong>{doc.componenteCurricular || 'Disciplina'}</strong> · Origem:{' '}
                  <strong>{doc.turmaNome || doc.anoSerie}</strong> · {BIMESTER_LABELS[doc.bimestre]} ({doc.anoLetivo})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowReplicateModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo do Modal */}
            <div className="p-5 space-y-4 overflow-y-auto flex-1">
              <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/50 px-3.5 py-2.5 text-xs text-indigo-950 leading-relaxed">
                Os conteúdos, habilidades, estratégias, recursos e avaliações serão copiados integralmente.{' '}
                <strong>Todas as datas previstas serão recalculadas automaticamente</strong> cruzando o Calendário Letivo{' '}
                <span className="tabular-nums">{doc.anoLetivo}</span> com os horários específicos de cada turma destino na Grade Horária, salvando cada cópia como{' '}
                <strong>Rascunho</strong>.
              </div>

              {replicateCandidates.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-5 py-8 text-center space-y-1.5">
                  <Calendar className="w-7 h-7 text-slate-300 mx-auto" />
                  <p className="text-sm font-bold text-slate-800">
                    Nenhuma outra turma de {doc.anoSerie || extractGradeSeriesFromClassName(doc.turmaNome) || 'mesma série'} disponível em {doc.anoLetivo}
                  </p>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    Para replicar este planejamento, é necessário haver ao menos uma outra turma da mesma Série/Ano cadastrada no ano letivo {doc.anoLetivo}.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-slate-600">
                      {assignedReplicateCandidates.length > 0 ? (
                        <span>
                          Exibindo turmas de <strong>{doc.anoSerie || extractGradeSeriesFromClassName(doc.turmaNome)}</strong> atribuídas ao docente em{' '}
                          <span className="tabular-nums">{doc.anoLetivo}</span>:
                        </span>
                      ) : (
                        <span>
                          Nenhuma atribuição paralela encontrada na Grade para este docente; exibindo turmas de{' '}
                          <strong>{doc.anoSerie || extractGradeSeriesFromClassName(doc.turmaNome)}</strong> cadastradas em{' '}
                          <span className="tabular-nums">{doc.anoLetivo}</span>:
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedReplicateClassIds(visibleReplicateCandidates.map(c => c.cls.id))
                        }
                        className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer whitespace-nowrap"
                      >
                        Selecionar todas
                      </button>
                      {selectedReplicateClassIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedReplicateClassIds([])}
                          className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer whitespace-nowrap"
                        >
                          Limpar
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                    {visibleReplicateCandidates.map(item => {
                      const checked = selectedReplicateClassIds.includes(item.cls.id);
                      return (
                        <label
                          key={item.cls.id}
                          className={`flex items-start gap-3 px-3.5 py-3 cursor-pointer transition-colors ${
                            checked ? 'bg-indigo-50/60' : 'bg-white hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleReplicateClassSelection(item.cls.id)}
                            className="mt-0.5 rounded border-slate-300 text-indigo-600 cursor-pointer"
                          />
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-bold text-slate-900">{item.cls.name}</span>
                                <span className="text-[11px] font-medium text-slate-500">
                                  {item.isAssignedSameDiscipline
                                    ? `Atribuída (${doc.componenteCurricular})`
                                    : item.isAssignedToTeacher
                                    ? 'Atribuída ao docente'
                                    : 'Mesma série'}
                                </span>
                                {item.existingDoc && (
                                  <span className="text-[11px] font-semibold text-amber-700">
                                    · Já possui {PLANNING_STATUS_META[item.existingDoc.status].label.toLowerCase()}
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] font-semibold text-slate-600 tabular-nums">
                                {item.weekdaysSummary}
                              </span>
                            </div>
                            <div className="text-xs text-slate-600 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span>{item.previewDetail}</span>
                              <span className="text-[11px] text-slate-400">({item.sourceLabel})</span>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>

                  {assignedReplicateCandidates.length > 0 && unassignedReplicateCandidates.length > 0 && (
                    <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={showUnassignedSameSeries}
                        onChange={e => setShowUnassignedSameSeries(e.target.checked)}
                        className="rounded border-slate-300 text-indigo-600 cursor-pointer"
                      />
                      <span>
                        Mostrar também outras {unassignedReplicateCandidates.length} turma(s) de{' '}
                        {doc.anoSerie || extractGradeSeriesFromClassName(doc.turmaNome)} sem atribuição direta na Grade
                      </span>
                    </label>
                  )}
                </div>
              )}
            </div>

            {/* Rodapé do Modal */}
            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-slate-500 tabular-nums">
                {selectedReplicateClassIds.length} turma(s) selecionada(s) · Status inicial: Rascunho
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowReplicateModal(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={selectedReplicateClassIds.length === 0 || isReplicating}
                  onClick={handleConfirmReplication}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  {isReplicating ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Replicar para {selectedReplicateClassIds.length || 0} turma(s)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Feedback de parecer para o professor quando ajuste solicitado */}
      {doc.status === 'ajuste_solicitado' && doc.comentarioCoordenacao && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5">
          <MessageSquareWarning className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Ajuste solicitado pela Coordenação:</p>
            <p className="mt-0.5 text-amber-900 whitespace-pre-wrap">{doc.comentarioCoordenacao}</p>
          </div>
        </div>
      )}

      {/* Banner de feedback de ações */}
      {feedbackBanner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-medium flex flex-wrap items-center justify-between gap-2 border ${
            feedbackBanner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {feedbackBanner.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedbackBanner.text}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {lastShiftUndo && doc.tipo === 'plano_ensino' && (
              <button
                type="button"
                onClick={handleUndoLastShift}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-800 text-[11px] font-bold cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" /> Desfazer
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setFeedbackBanner(null);
                setLastShiftUndo(null);
              }}
              className="cursor-pointer opacity-70 hover:opacity-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Sinalização Discreta DUA / Inclusão (sem expor laudos ou dados médicos) */}
      {duaTurmaProfile.count > 0 && (
        <div className="bg-violet-50/60 border border-violet-200/90 rounded-xl px-4 py-3 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-start sm:items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-violet-700 text-white shrink-0 whitespace-nowrap">
                <Sparkles className="w-3 h-3" />
                <span>DUA / Inclusão</span>
              </span>
              <p className="font-semibold text-violet-950 leading-snug">
                Esta turma possui{' '}
                <span className="font-bold tabular-nums">{duaTurmaProfile.count}</span>{' '}
                estudante(s) com perfil DUA/Inclusão
                {doc.turmaNome || doc.anoSerie ? (
                  <span className="font-normal text-violet-800">
                    {' '}· {doc.turmaNome || doc.anoSerie}
                  </span>
                ) : null}
              </p>
            </div>
            {doc.tipo === 'plano_aula_quinzenal' && doc.planoAulaQuinzenal && (
              <button
                type="button"
                onClick={handleApplyDuaSuggestions}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-700 hover:bg-violet-800 text-white font-bold text-[11px] cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Preencher Sugestões DUA Baseadas no Perfil da Turma
              </button>
            )}
          </div>
          {duaTurmaProfile.profileCategories.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-violet-800 font-medium mr-0.5">
                Eixos pedagógicos identificados (sem exposição de laudos):
              </span>
              {duaTurmaProfile.profileCategories.map(category => (
                <span
                  key={category}
                  className="inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-violet-200/90 text-[11px] font-medium text-violet-950"
                >
                  {category}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Selo de Assinatura Digital SHA-256 quando o documento já foi validado */}
      {doc.status === 'validado' && (
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <p className="font-bold text-emerald-950">
                Documento Validado Digitalmente — Selo SHA-256 + QR Code ativo no PDF Oficial
              </p>
              <p className="text-emerald-900">
                Validado por <strong>{doc.validadoPor || 'Coordenação'}</strong> (
                {doc.validadoPorRole || 'PAAC / Coordenação'}) em{' '}
                <span className="tabular-nums font-medium">
                  {formatValidationDateTimeBr(doc.validadoEm)}
                </span>
              </p>
            </div>
          </div>
          {(doc.validacaoProtocolo || doc.validacaoCodigoCurto) && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {doc.validacaoProtocolo && (
                <span className="px-2 py-1 rounded-md bg-white border border-emerald-200 text-[11px] font-mono font-semibold text-emerald-950 tabular-nums">
                  {doc.validacaoProtocolo}
                </span>
              )}
              {doc.validacaoCodigoCurto && (
                <span className="px-2 py-1 rounded-md bg-white border border-emerald-200 text-[11px] font-mono font-semibold text-emerald-900 tabular-nums">
                  SHA-256: {doc.validacaoCodigoCurto}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Barra de Revisão da Coordenação (apenas Gestão/Admin) */}
      {isCoordinator && (
        <div className="bg-slate-900 text-white rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex-1 space-y-1.5">
            <div className="flex items-center gap-2">
              <Award className="w-4 h-4 text-indigo-300" />
              <span className="text-xs font-bold uppercase tracking-wide text-slate-200">
                Parecer da Coordenação / Gestão
              </span>
            </div>
            <input
              type="text"
              value={coordFeedback}
              onChange={e => setCoordFeedback(e.target.value)}
              placeholder="Orientação ou devolutiva para o professor..."
              className="w-full px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-400"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handlePersist('ajuste_solicitado', coordFeedback || 'Verifique os itens destacados e reenvie o documento.')}
              className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold cursor-pointer"
            >
              Pedir Ajuste
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handlePersist('validado', coordFeedback)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-xs font-bold cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" /> Validar
            </button>
          </div>
        </div>
      )}

      {/* Cabeçalho: 1º Base Curricular (filtrada pelas matérias do professor) + Identificação */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
        {/* 1º PASSO: Filtro de Base Curricular (Guia do Currículo Priorizado) */}
        <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-3.5 space-y-2.5">
          {/* Filtro pelas matérias do professor cadastradas em Equipe & Docentes (Plano de Ensino) */}
          {isCurriculumFilteredDoc && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-indigo-200/60">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wide text-indigo-950 mr-1">
                  Matérias do Docente (Equipe):
                </span>
                {teacherDisciplines.length > 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAllSchoolGuides(false);
                        setPlanoDisciplineFilter('all');
                      }}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                        !showAllSchoolGuides && planoDisciplineFilter === 'all'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white border border-indigo-200 text-slate-700 hover:bg-indigo-50'
                      }`}
                    >
                      Todas ({teacherDisciplines.length})
                    </button>
                    {teacherDisciplines.map(disc => (
                      <button
                        key={disc}
                        type="button"
                        onClick={() => {
                          setShowAllSchoolGuides(false);
                          setPlanoDisciplineFilter(disc);
                        }}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                          !showAllSchoolGuides && isSameDiscipline(planoDisciplineFilter, disc)
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white border border-indigo-200 text-slate-700 hover:bg-indigo-50'
                        }`}
                      >
                        {disc}
                      </button>
                    ))}
                  </>
                ) : (
                  <span className="text-[11px] text-slate-600">
                    Sem vínculo em Equipe (exibindo toda a Base).
                  </span>
                )}
              </div>

              {teacherDisciplines.length > 0 && (
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showAllSchoolGuides}
                    onChange={e => setShowAllSchoolGuides(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 cursor-pointer"
                  />
                  <span>Outras matérias</span>
                </label>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
              <BookOpen className={`w-4 h-4 shrink-0 ${matchedCurriculum ? 'text-emerald-600' : 'text-indigo-500'}`} />
              <span className="text-xs font-bold text-slate-900 shrink-0">
                Base Curricular ({filteredCurriculaForSelect.length}):
              </span>
              {sortedCurricula.length > 0 ? (
                <select
                  value={matchedCurriculum?.id || ''}
                  onChange={e => handleSelectCurriculumGuide(e.target.value)}
                  className="min-w-[260px] flex-1 max-w-2xl px-2.5 py-1.5 rounded-lg border border-indigo-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:border-indigo-500"
                >
                  <option value="">
                    {`Selecionar guia curricular (${filteredCurriculaForSelect.length})`}
                  </option>
                  {restrictToTeacherDisciplines ? (
                    <>
                      {exactSeriesFilteredCurricula.length > 0 && (
                        <optgroup label="Suas turmas e séries atribuídas (Grade / Equipe)">
                          {exactSeriesFilteredCurricula.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.componenteCurricular} · {c.anoSerie} · {BIMESTER_LABELS[c.bimestre]} ({c.anoLetivo}) — {c.aulas.length} aulas · {c.aprendizagensEssenciais.length} AEs
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {otherSeriesTeacherCurricula.length > 0 && (
                        <optgroup label="Outras séries das suas matérias (Equipe & Docentes)">
                          {otherSeriesTeacherCurricula.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.componenteCurricular} · {c.anoSerie} · {BIMESTER_LABELS[c.bimestre]} ({c.anoLetivo}) — {c.aulas.length} aulas · {c.aprendizagensEssenciais.length} AEs
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </>
                  ) : teacherTeamAnalysis.matchingCurricula.length > 0 ? (
                    <>
                      <optgroup label="Compatíveis com suas matérias (Equipe & Docentes)">
                        {teacherTeamAnalysis.matchingCurricula.map(c => (
                          <option key={c.id} value={c.id}>
                            {c.componenteCurricular} · {c.anoSerie} · {BIMESTER_LABELS[c.bimestre]} ({c.anoLetivo}) — {c.aulas.length} aulas · {c.aprendizagensEssenciais.length} AEs
                          </option>
                        ))}
                      </optgroup>
                      {teacherTeamAnalysis.otherCurricula.length > 0 && (
                        <optgroup label="Outros guias publicados na escola">
                          {teacherTeamAnalysis.otherCurricula.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.componenteCurricular} · {c.anoSerie} · {BIMESTER_LABELS[c.bimestre]} ({c.anoLetivo}) — {c.aulas.length} aulas · {c.aprendizagensEssenciais.length} AEs
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </>
                  ) : (
                    filteredCurriculaForSelect.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.componenteCurricular} · {c.anoSerie} · {BIMESTER_LABELS[c.bimestre]} ({c.anoLetivo}) — {c.aulas.length} aulas · {c.aprendizagensEssenciais.length} AEs
                      </option>
                    ))
                  )}
                </select>
              ) : (
                <span className="text-xs text-slate-500">
                  Nenhum Guia publicado na Base Curricular ainda. Você pode preencher livremente.
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {doc.tipo === 'plano_ensino' && matchedCurriculum && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowPlanoEnsinoPicker(prev => !prev)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    {showPlanoEnsinoPicker ? 'Ocultar Seletor de Aulas' : `Filtrar Aulas (${matchedCurriculum.aulas.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={handlePrefillPlanoEnsino}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                  >
                    <Calendar className="w-3.5 h-3.5" /> Repreencher + Datas da Grade
                  </button>
                </>
              )}

              {aiEnabledForSchool ? (
                <button
                  type="button"
                  disabled={isAssisting}
                  onClick={handleAssistDraft}
                  title="Gera rascunho pedagógico com IA seguindo as diretrizes oficiais da BNCC, Currículo Paulista e PEI (Plano Premium ativo)"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-60 text-indigo-800 text-xs font-bold cursor-pointer"
                >
                  {isAssisting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  Rascunho Assistido (IA)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleAssistDraft}
                  title="Recurso exclusivo do Plano Premium (habilitado pela Central Master). No plano padrão, o preenchimento é 100% local a partir dos documentos da escola."
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50/70 hover:bg-amber-100/70 text-amber-900 text-xs font-semibold cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5 text-amber-600" />
                  Rascunho Assistido · Premium
                </button>
              )}
            </div>
          </div>

          {isCurriculumFilteredDoc && restrictToTeacherDisciplines && filteredCurriculaForSelect.length === 0 && (
            <p className="text-[11px] text-amber-800">
              Nenhum Guia publicado na Base Curricular para {planoDisciplineFilter === 'all' ? 'suas matérias cadastradas' : <strong>{planoDisciplineFilter}</strong>}. Marque <strong>"Mostrar guias de outras matérias"</strong> ou peça ao perfil Master para publicar o Guia.
            </p>
          )}
          {!matchedCurriculum && filteredCurriculaForSelect.length > 0 && (
            <p className="text-[11px] text-slate-600">
              {doc.tipo === 'plano_ensino'
                ? 'Selecione um Guia da Base Curricular acima para preencher automaticamente conteúdos, objetivos, avaliações externas e datas divididas pela Grade e Calendário Letivo.'
                : `Escolha qualquer Guia publicado no menu acima para carregar as aulas, aprendizagens essenciais e descritores de ${doc.componenteCurricular || 'sua disciplina'}.`}
            </p>
          )}
        </div>

        {/* 2º PASSO: Identificação do Documento (preenchida automaticamente pela Base Curricular e ajustável) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
              Bimestre
            </label>
            <select
              value={doc.bimestre}
              onChange={e => {
                const nextBim = e.target.value as BimesterId;
                const bimCfg = calendar?.bimesters?.find(b => b.id === nextBim);
                setDoc(prev => ({
                  ...prev,
                  curriculoRefId: '',
                  bimestre: nextBim,
                  planoEnsino: prev.planoEnsino
                    ? {
                        ...prev.planoEnsino,
                        periodoInicio: bimCfg?.startDate || prev.planoEnsino.periodoInicio,
                        periodoFim: bimCfg?.endDate || prev.planoEnsino.periodoFim,
                      }
                    : prev.planoEnsino,
                }));
                if (doc.tipo === 'plano_ensino') {
                  applyRecalculatedDatesToPlano({
                    bimesterId: nextBim,
                    periodoInicio: bimCfg?.startDate,
                    periodoFim: bimCfg?.endDate,
                  });
                }
              }}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
            >
              {(['1B', '2B', '3B', '4B'] as BimesterId[]).map(b => (
                <option key={b} value={b}>{BIMESTER_LABELS[b]}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
              Componente Curricular
            </label>
            {restrictToTeacherDisciplines ? (
              <select
                value={doc.componenteCurricular}
                onChange={e => {
                  const nextDisc = e.target.value;
                  setPlanoDisciplineFilter(nextDisc || 'all');
                  setDoc(prev => ({ ...prev, curriculoRefId: '', componenteCurricular: nextDisc }));
                  if (doc.tipo === 'plano_ensino' && nextDisc) {
                    applyRecalculatedDatesToPlano({ discipline: nextDisc });
                  }
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
              >
                <option value="">Selecionar matéria...</option>
                {teacherDisciplines.map(d => (
                  <option key={d} value={d}>{d}</option>
                ))}
                {doc.componenteCurricular &&
                  !teacherDisciplines.some(d => isSameDiscipline(d, doc.componenteCurricular)) && (
                    <option value={doc.componenteCurricular}>{doc.componenteCurricular}</option>
                  )}
              </select>
            ) : (
              <input
                type="text"
                list="editor-disciplines-list"
                value={doc.componenteCurricular}
                onChange={e => setDoc({ ...doc, curriculoRefId: '', componenteCurricular: e.target.value })}
                placeholder="Ex: História"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900"
              />
            )}
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
              Turma / Sala
            </label>
            <select
              value={doc.turmaNome}
              onChange={e => {
                const nextClassName = e.target.value;
                const chosen = classes.find(c => c.name === nextClassName);
                const assignedMatch = teacherTeamAnalysis.assignments.find(
                  a => a.className === nextClassName
                );
                const nextSeries = extractGradeSeriesFromClassName(nextClassName, chosen?.grade) || doc.anoSerie;
                const nextDiscipline =
                  assignedMatch && !doc.componenteCurricular.trim()
                    ? assignedMatch.discipline
                    : doc.componenteCurricular;

                setDoc(prev => ({
                  ...prev,
                  turmaId: chosen?.id || '',
                  turmaNome: nextClassName,
                  anoSerie: nextSeries,
                  componenteCurricular: nextDiscipline,
                }));

                if (doc.tipo === 'plano_ensino' && nextClassName) {
                  applyRecalculatedDatesToPlano({
                    className: nextClassName,
                    anoSerie: nextSeries,
                    discipline: nextDiscipline,
                  });
                }
              }}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
            >
              <option value="">Selecionar turma...</option>
              {teacherTeamAnalysis.assignedClassNames.length > 0 ? (
                <>
                  <optgroup label="Suas turmas atribuídas (Equipe)">
                    {classes
                      .filter(c => teacherTeamAnalysis.assignedClassNames.includes(c.name))
                      .map(c => (
                        <option key={c.id} value={c.name}>{c.name}</option>
                      ))}
                  </optgroup>
                  <optgroup label="Outras turmas da escola">
                    {classes
                      .filter(c => !teacherTeamAnalysis.assignedClassNames.includes(c.name))
                      .map(c => (
                        <option key={c.id} value={c.name}>{c.name}</option>
                      ))}
                  </optgroup>
                </>
              ) : (
                classes.map(c => (
                  <option key={c.id} value={c.name}>{c.name}</option>
                ))
              )}
              {doc.turmaNome && !classes.some(c => c.name === doc.turmaNome) && (
                <option value={doc.turmaNome}>{doc.turmaNome}</option>
              )}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
              Ano / Série (Vínculo Base)
            </label>
            <input
              type="text"
              list="editor-series-list"
              value={doc.anoSerie}
              onChange={e => setDoc({ ...doc, curriculoRefId: '', anoSerie: e.target.value })}
              placeholder="Ex: 7º Ano"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-800"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
              Professor(a)
            </label>
            <input
              type="text"
              value={doc.professorNome}
              onChange={e => setDoc({ ...doc, professorNome: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900"
            />
          </div>
        </div>

        {/* Painel de Valorização: Aprendizagens Focadas em SARESP, SAEB (LP/Mat) e Prova Paulista */}
        {matchedCurriculum && (
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-3.5 py-2.5 bg-slate-50/80 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-amber-50 border border-amber-200/80 text-amber-700 flex items-center justify-center shrink-0">
                  <Target className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-slate-900">
                      Foco em Avaliações Externas ({saebApplicable ? 'SARESP · SAEB · Prova Paulista' : 'SARESP · Prova Paulista'})
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {saebApplicable
                        ? 'Componente avaliado no SAEB e no SARESP'
                        : 'SARESP aplica-se a todos os componentes · SAEB exclusivo de Português e Matemática'}
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowExternalDetails(prev => !prev)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-700 cursor-pointer shrink-0"
              >
                <span>{showExternalDetails ? 'Ocultar descritores' : 'Ver AEs e descritores'}</span>
                {showExternalDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className={`grid grid-cols-1 ${saebApplicable ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} divide-y sm:divide-y-0 sm:divide-x divide-slate-100 border-t border-slate-100`}>
              {/* SARESP (todos os componentes) */}
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-amber-50/25">
                <div>
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-amber-800">
                    De Olho no SARESP
                  </span>
                  <span className="text-xs font-bold text-slate-900 tabular-nums">
                    {externalSummary.sarespLessonsCount} aula(s) · {externalSummary.sarespAes.length} AE(s) prioritária(s)
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded-md bg-amber-100/90 text-amber-900 text-[10px] font-bold shrink-0">
                  Rede SP
                </span>
              </div>

              {/* SAEB (exclusivo Língua Portuguesa e Matemática) */}
              {saebApplicable && (
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-violet-50/30">
                  <div>
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-violet-800">
                      De Olho no SAEB
                    </span>
                    <span className="text-xs font-bold text-slate-900 tabular-nums">
                      {externalSummary.saebLessonsCount} aula(s) · {externalSummary.saebAes.length} AE(s) prioritária(s)
                    </span>
                  </div>
                  <span className="px-2 py-0.5 rounded-md bg-violet-100/90 text-violet-900 text-[10px] font-bold shrink-0">
                    LP / Mat
                  </span>
                </div>
              )}

              {/* Prova Paulista (Matriz / Farol) */}
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-sky-50/25">
                <div>
                  <span className="block text-[10px] font-bold uppercase tracking-wider text-sky-800">
                    Prova Paulista (Farol / Matriz)
                  </span>
                  <span className="text-xs font-bold text-slate-900 tabular-nums">
                    {externalSummary.provaPaulistaLessonsCount} aula(s) · {externalSummary.provaPaulistaAes.length} AE(s)
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded-md bg-sky-100/90 text-sky-900 text-[10px] font-bold shrink-0">
                  Bimestral
                </span>
              </div>
            </div>

            {showExternalDetails && (
              <div className="px-3.5 py-3 border-t border-slate-100 bg-slate-50/40 space-y-2.5 text-xs">
                {!externalSummary.hasAnyHighlight ? (
                  <p className="text-slate-500">
                    Este recorte ainda não possui descritores SARESP{saebApplicable ? '/SAEB' : ''} ou Prova Paulista cadastrados na Base Curricular. O administrador pode marcá-los na aba <strong>Base Curricular</strong>, ou você pode sinalizar manualmente em cada aula abaixo.
                  </p>
                ) : (
                  <div className={`grid grid-cols-1 ${saebApplicable ? 'lg:grid-cols-3' : 'lg:grid-cols-2'} gap-3`}>
                    {/* Lista SARESP */}
                    <div className="rounded-lg border border-amber-200/80 bg-white p-2.5 space-y-1.5">
                      <p className="text-[11px] font-bold text-amber-900 uppercase tracking-wide">
                        Aprendizagens & Aulas — SARESP
                      </p>
                      {externalSummary.sarespAes.length > 0 ? (
                        <ul className="space-y-1 text-[11px] text-slate-700">
                          {externalSummary.sarespAes.map((ae, idx) => (
                            <li key={idx} className="leading-snug">
                              <strong className="text-amber-900">{ae.codigo}:</strong> {ae.descritor || ae.descricao}
                            </li>
                          ))}
                        </ul>
                      ) : externalSummary.sarespLessonsCount > 0 ? (
                        <p className="text-[11px] text-slate-600">
                          Aulas sinalizadas:{' '}
                          <strong>
                            {matchedCurriculum.aulas
                              .filter(a => a.cobrancaSaresp || a.descritorSaresp?.trim())
                              .map(a => `Aula ${a.numero}`)
                              .join(', ')}
                          </strong>
                        </p>
                      ) : (
                        <p className="text-[11px] text-slate-400 italic">Nenhum descritor SARESP neste bimestre.</p>
                      )}
                    </div>

                    {/* Lista SAEB (exclusiva LP/Mat) */}
                    {saebApplicable && (
                      <div className="rounded-lg border border-violet-200/80 bg-white p-2.5 space-y-1.5">
                        <p className="text-[11px] font-bold text-violet-900 uppercase tracking-wide">
                          Aprendizagens & Aulas — SAEB
                        </p>
                        {externalSummary.saebAes.length > 0 ? (
                          <ul className="space-y-1 text-[11px] text-slate-700">
                            {externalSummary.saebAes.map((ae, idx) => (
                              <li key={idx} className="leading-snug">
                                <strong className="text-violet-900">{ae.codigo}:</strong> {ae.descritor || ae.descricao}
                              </li>
                            ))}
                          </ul>
                        ) : externalSummary.saebLessonsCount > 0 ? (
                          <p className="text-[11px] text-slate-600">
                            Aulas sinalizadas:{' '}
                            <strong>
                              {matchedCurriculum.aulas
                                .filter(a => a.cobrancaSaeb || a.descritorSaeb?.trim())
                                .map(a => `Aula ${a.numero}`)
                                .join(', ')}
                            </strong>
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-400 italic">Nenhum descritor SAEB neste bimestre.</p>
                        )}
                      </div>
                    )}

                    {/* Lista Prova Paulista */}
                    <div className="rounded-lg border border-sky-200/80 bg-white p-2.5 space-y-1.5">
                      <p className="text-[11px] font-bold text-sky-900 uppercase tracking-wide">
                        Prova Paulista (Farol / Matriz)
                      </p>
                      {externalSummary.provaPaulistaLessonsCount > 0 ? (
                        <p className="text-[11px] text-slate-700 leading-snug">
                          Aulas com cobrança prevista:{' '}
                          <strong className="text-sky-900">
                            {matchedCurriculum.aulas
                              .filter(a => a.cobrancaProvaPaulista || a.descritorProvaPaulista?.trim())
                              .map(a => `Aula ${a.numero}`)
                              .join(', ')}
                          </strong>
                        </p>
                      ) : externalSummary.provaPaulistaAes.length > 0 ? (
                        <ul className="space-y-1 text-[11px] text-slate-700">
                          {externalSummary.provaPaulistaAes.map((ae, idx) => (
                            <li key={idx} className="leading-snug">
                              <strong className="text-sky-900">{ae.codigo}:</strong> {ae.descritor || ae.descricao}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-[11px] text-slate-400 italic">Nenhuma cobrança mapeada neste bimestre.</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* EDITOR 1: PLANO DE ENSINO (TABELA OFICIAL DE 6 COLUNAS)               */}
      {/* ===================================================================== */}
      {doc.tipo === 'plano_ensino' && doc.planoEnsino && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-600">Período:</span>
                <input
                  type="date"
                  value={doc.planoEnsino.periodoInicio}
                  onChange={e => {
                    const nextStart = e.target.value;
                    setDoc(prev => ({
                      ...prev,
                      planoEnsino: { ...prev.planoEnsino!, periodoInicio: nextStart },
                    }));
                    applyRecalculatedDatesToPlano({ periodoInicio: nextStart });
                  }}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-800"
                />
                <span className="text-xs text-slate-400">até</span>
                <input
                  type="date"
                  value={doc.planoEnsino.periodoFim}
                  onChange={e => {
                    const nextEnd = e.target.value;
                    setDoc(prev => ({
                      ...prev,
                      planoEnsino: { ...prev.planoEnsino!, periodoFim: nextEnd },
                    }));
                    applyRecalculatedDatesToPlano({ periodoFim: nextEnd });
                  }}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-800"
                />
              </div>

              {doc.planoEnsino.linhas.some(l => !l.isAvaliacaoMarco) && (
                <button
                  type="button"
                  onClick={() => {
                    applyRecalculatedDatesToPlano();
                    setFeedbackBanner({
                      type: 'ok',
                      text: scheduleDistributionPreview
                        ? `Datas recalculadas pela Grade e Calendário Letivo: ${formatDistributionSummaryText(scheduleDistributionPreview)}.`
                        : 'Datas previstas recalculadas pela Grade e Calendário Letivo!',
                    });
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-indigo-700 text-[11px] font-bold cursor-pointer"
                  title="Recalcular datas das aulas cruzando o período letivo do bimestre com a Grade Curricular do professor"
                >
                  <RefreshCw className="w-3 h-3" /> Recalcular datas
                </button>
              )}

              <InfoTooltip
                title="Plano de Ensino (6 Colunas Oficiais)"
                content="Ao escolher a Base Curricular acima, todas as aulas são preenchidas e divididas automaticamente conforme as datas letivas do bimestre e os dias da disciplina na Grade Curricular do professor."
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const pe = doc.planoEnsino!;
                  const nextNum = String(pe.linhas.filter(l => !l.isAvaliacaoMarco).length + 1).padStart(2, '0');
                  setDoc({
                    ...doc,
                    planoEnsino: {
                      ...pe,
                      linhas: [
                        ...pe.linhas,
                        {
                          id: `row_${Date.now()}`,
                          aulaNumero: nextNum,
                          isAvaliacaoMarco: false,
                          dataPrevista: '',
                          conteudo: '',
                          estrategiasDidaticas: '',
                          recursosPedagogicos: '',
                          avaliacao: '',
                          ministrada: false,
                        },
                      ],
                    },
                  });
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Nova Aula
              </button>

              <button
                type="button"
                onClick={() => {
                  const pe = doc.planoEnsino!;
                  setDoc({
                    ...doc,
                    planoEnsino: {
                      ...pe,
                      linhas: [
                        ...pe.linhas,
                        {
                          id: `marco_${Date.now()}`,
                          aulaNumero: '',
                          isAvaliacaoMarco: true,
                          dataPrevista: '',
                          conteudo: 'Prova Bimestral',
                          estrategiasDidaticas: 'Aplicação de avaliação escrita individual com questões objetivas e dissertativas.',
                          recursosPedagogicos: 'Avaliação impressa.',
                          avaliacao: 'Nota bimestral composta pelo desempenho nas habilidades trabalhadas.',
                          ministrada: false,
                        },
                      ],
                    },
                  });
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 text-xs font-bold cursor-pointer"
              >
                <Award className="w-3.5 h-3.5" /> + Marco Avaliativo
              </button>
            </div>
          </div>

          {scheduleDistributionPreview && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
              <div className="flex items-center gap-2 min-w-0">
                <Calendar className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="truncate">
                  <strong className="text-slate-800">Divisão automática pela Grade &amp; Calendário:</strong>{' '}
                  {formatDistributionSummaryText(scheduleDistributionPreview)}
                </span>
              </div>
              <span className="text-[10px] font-bold uppercase tracking-wide text-indigo-700 shrink-0">
                Feriados e recessos descontados
              </span>
            </div>
          )}

          {/* Seletor interativo de aulas da Base Curricular para o Plano de Ensino */}
          {matchedCurriculum && matchedCurriculum.aulas.length > 0 && showPlanoEnsinoPicker && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-emerald-950">
                    Escolha aulas específicas do Guia ({matchedCurriculum.componenteCurricular} · {matchedCurriculum.anoSerie}):
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      { id: 'all', label: `Todas (${matchedCurriculum.aulas.length})` },
                      { id: 'saresp', label: `SARESP (${externalSummary.sarespLessonsCount})` },
                      ...(saebApplicable
                        ? [{ id: 'saeb' as const, label: `SAEB (${externalSummary.saebLessonsCount})` }]
                        : []),
                      { id: 'pp', label: `Prova Paulista (${externalSummary.provaPaulistaLessonsCount})` },
                    ] as Array<{ id: 'all' | 'saresp' | 'saeb' | 'pp'; label: string }>
                  ).map(f => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setPlanoEnsinoPickerFilter(f.id)}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                        planoEnsinoPickerFilter === f.id
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white border border-emerald-200 text-slate-700 hover:bg-emerald-50'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 max-h-56 overflow-y-auto pr-1">
                {matchedCurriculum.aulas
                  .map((aula, idx) => ({ aula, idx }))
                  .filter(({ aula }) => {
                    if (planoEnsinoPickerFilter === 'saresp') return Boolean(aula.cobrancaSaresp || aula.descritorSaresp?.trim());
                    if (planoEnsinoPickerFilter === 'saeb') return saebApplicable && Boolean(aula.cobrancaSaeb || aula.descritorSaeb?.trim());
                    if (planoEnsinoPickerFilter === 'pp') return Boolean(aula.cobrancaProvaPaulista || aula.descritorProvaPaulista?.trim());
                    return true;
                  })
                  .map(({ aula, idx }) => {
                    const num = aula.numero || String(idx + 1).padStart(2, '0');
                    const selected = doc.planoEnsino!.linhas.some(
                      l => !l.isAvaliacaoMarco && l.aulaNumero === num
                    );
                    return (
                      <button
                        key={`pe_pick_${num}_${idx}`}
                        type="button"
                        onClick={() => toggleLessonInPlanoEnsino(idx)}
                        className={`text-left px-2.5 py-2 rounded-lg border text-xs transition-colors cursor-pointer flex items-start gap-2 ${
                          selected
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-white border-slate-200 text-slate-800 hover:border-emerald-300'
                        }`}
                      >
                        <span className="font-bold tabular-nums shrink-0">Aula {num}</span>
                        <span className="flex-1 line-clamp-2">{aula.titulo || aula.conteudo}</span>
                        {(aula.cobrancaSaresp || aula.descritorSaresp?.trim()) && (
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${selected ? 'bg-amber-300 text-slate-950' : 'bg-amber-100 text-amber-800'}`}>
                            SARESP
                          </span>
                        )}
                        {saebApplicable && (aula.cobrancaSaeb || aula.descritorSaeb?.trim()) && (
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${selected ? 'bg-violet-300 text-slate-950' : 'bg-violet-100 text-violet-800'}`}>
                            SAEB
                          </span>
                        )}
                        {(aula.cobrancaProvaPaulista || aula.descritorProvaPaulista?.trim()) && (
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${selected ? 'bg-sky-300 text-slate-950' : 'bg-sky-100 text-sky-800'}`}>
                            PP
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse min-w-[960px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wide">
                  <th className="py-2.5 px-2 w-12 text-center">OK</th>
                  <th className="py-2.5 px-2 w-16 text-center">Aula</th>
                  <th className="py-2.5 px-2.5 w-44">Data Prevista</th>
                  <th className="py-2.5 px-2.5 w-52">Conteúdo</th>
                  <th className="py-2.5 px-2.5 w-60">Estratégias Didáticas</th>
                  <th className="py-2.5 px-2.5 w-44">Recursos Pedagógicos</th>
                  <th className="py-2.5 px-2.5">Avaliação (Verificação do Objetivo)</th>
                  <th className="py-2.5 px-2 w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {doc.planoEnsino.linhas.map((row, idx) => {
                  const updateRow = (patch: Partial<PlanoEnsinoRow>) => {
                    const next = [...doc.planoEnsino!.linhas];
                    next[idx] = { ...next[idx], ...patch };
                    setDoc({ ...doc, planoEnsino: { ...doc.planoEnsino!, linhas: next } });
                  };
                  return (
                    <tr
                      key={row.id}
                      className={
                        row.isAvaliacaoMarco
                          ? 'bg-amber-50/50 font-semibold'
                          : row.ministrada
                            ? 'bg-emerald-50/30'
                            : row.focoSaeb
                              ? 'bg-violet-50/20'
                              : row.focoSaresp
                                ? 'bg-amber-50/20'
                                : 'bg-white'
                      }
                    >
                      <td className="p-2 text-center align-top">
                        <input
                          type="checkbox"
                          checked={Boolean(row.ministrada)}
                          onChange={e => updateRow({ ministrada: e.target.checked })}
                          title="Marcar aula como ministrada"
                          className="mt-2 rounded border-slate-300 text-emerald-600 cursor-pointer"
                        />
                      </td>
                      <td className="p-2 align-top">
                        <input
                          type="text"
                          value={row.aulaNumero}
                          onChange={e => updateRow({ aulaNumero: e.target.value })}
                          placeholder={row.isAvaliacaoMarco ? '—' : '01'}
                          className="w-full px-1.5 py-1 rounded border border-slate-200 text-xs text-center font-bold tabular-nums bg-white"
                        />
                      </td>
                      <td className="p-2 align-top">
                        <textarea
                          rows={2}
                          value={row.dataPrevista}
                          onChange={e => updateRow({ dataPrevista: e.target.value })}
                          placeholder="04/08 (Ter) e 05/08 (Qua)"
                          className="w-full px-2 py-1 rounded border border-slate-200 text-xs tabular-nums bg-white"
                        />
                        {!row.isAvaliacaoMarco && (
                          <div className="mt-1.5 flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleShiftPlanoSchedule(idx, 1)}
                              title="Empurrar +1 aula a partir daqui (desloca esta e todas as aulas subsequentes para o próximo horário letivo da turma, respeitando feriados e recessos)"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-300 text-[10px] font-semibold text-slate-600 hover:text-indigo-700 transition-colors cursor-pointer whitespace-nowrap"
                            >
                              <SkipForward className="w-2.5 h-2.5" /> Empurrar +1
                            </button>
                            <button
                              type="button"
                              onClick={() => handleShiftPlanoSchedule(idx, -1)}
                              title="Puxar -1 aula a partir daqui (útil em caso de reposição ou antecipação)"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-emerald-50 hover:border-emerald-300 text-[10px] font-semibold text-slate-600 hover:text-emerald-700 transition-colors cursor-pointer whitespace-nowrap"
                            >
                              <SkipBack className="w-2.5 h-2.5" /> Puxar -1
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="p-2 align-top space-y-1.5">
                        <textarea
                          rows={3}
                          value={row.conteudo}
                          onChange={e => updateRow({ conteudo: e.target.value })}
                          placeholder="Conteúdo da aula"
                          className={`w-full px-2 py-1 rounded border border-slate-200 text-xs bg-white ${row.isAvaliacaoMarco ? 'font-bold' : ''}`}
                        />
                        {!row.isAvaliacaoMarco && (
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              onClick={() => updateRow({ focoSaresp: !row.focoSaresp })}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                                row.focoSaresp
                                  ? 'bg-amber-100 border-amber-300 text-amber-900'
                                  : 'bg-white border-slate-200 text-slate-400 hover:text-amber-700'
                              }`}
                              title="Marcar/desmarcar foco SARESP nesta aula"
                            >
                              SARESP
                            </button>
                            {(saebApplicable || row.focoSaeb) && (
                              <button
                                type="button"
                                onClick={() => updateRow({ focoSaeb: !row.focoSaeb })}
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                                  row.focoSaeb
                                    ? 'bg-violet-100 border-violet-300 text-violet-900'
                                    : 'bg-white border-slate-200 text-slate-400 hover:text-violet-700'
                                }`}
                                title="Marcar/desmarcar foco SAEB (Português/Matemática)"
                              >
                                SAEB
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => updateRow({ focoProvaPaulista: !row.focoProvaPaulista })}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                                row.focoProvaPaulista
                                  ? 'bg-sky-100 border-sky-300 text-sky-900'
                                  : 'bg-white border-slate-200 text-slate-400 hover:text-sky-700'
                              }`}
                              title="Marcar/desmarcar cobrança na Prova Paulista"
                            >
                              PP
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="p-2 align-top">
                        <textarea
                          rows={3}
                          value={row.estrategiasDidaticas}
                          onChange={e => updateRow({ estrategiasDidaticas: e.target.value })}
                          placeholder="Ex: Aula dialogada, leitura compartilhada..."
                          className="w-full px-2 py-1 rounded border border-slate-200 text-xs bg-white"
                        />
                      </td>
                      <td className="p-2 align-top">
                        <textarea
                          rows={3}
                          value={row.recursosPedagogicos}
                          onChange={e => updateRow({ recursosPedagogicos: e.target.value })}
                          placeholder="Material digital, livro, lousa..."
                          className="w-full px-2 py-1 rounded border border-slate-200 text-xs bg-white"
                        />
                      </td>
                      <td className="p-2 align-top">
                        <textarea
                          rows={3}
                          value={row.avaliacao}
                          onChange={e => updateRow({ avaliacao: e.target.value })}
                          placeholder="Como verificar se o objetivo foi cumprido"
                          className="w-full px-2 py-1 rounded border border-slate-200 text-xs bg-white"
                        />
                      </td>
                      <td className="p-2 align-top text-center">
                        <button
                          type="button"
                          onClick={() => {
                            const next = doc.planoEnsino!.linhas.filter((_, i) => i !== idx);
                            setDoc({ ...doc, planoEnsino: { ...doc.planoEnsino!, linhas: next } });
                          }}
                          className="mt-1 p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                          title="Remover linha"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {doc.planoEnsino.linhas.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-xs text-slate-500">
                      Nenhuma aula inserida. Use <strong>"Preencher Aulas + Datas da Grade"</strong> acima ou clique em <strong>"+ Nova Aula"</strong>.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* EDITOR 2: PLANO DE AULA QUINZENAL (MODELO OFICIAL SEDUC-SP)           */}
      {/* ===================================================================== */}
      {doc.tipo === 'plano_aula_quinzenal' && doc.planoAulaQuinzenal && (
        <div className="space-y-4">
          {/* Metadados da Quinzena + Seleção de Aulas do Currículo Priorizado */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                  Quinzena
                </label>
                <select
                  value={doc.planoAulaQuinzenal.quinzenaNumero}
                  onChange={e => {
                    const qNum = Number(e.target.value) || 1;
                    const found = bimesterQuinzenas.find(q => q.quinzenaNumero === qNum);
                    const periodStr =
                      found?.periodoInicio && found?.periodoFim
                        ? `${formatIsoDateShortBr(found.periodoInicio)} a ${formatIsoDateShortBr(found.periodoFim)}`
                        : doc.planoAulaQuinzenal!.periodoData;
                    setDoc({
                      ...doc,
                      prazoId: found?.prazoId || doc.prazoId,
                      planoAulaQuinzenal: {
                        ...doc.planoAulaQuinzenal!,
                        quinzenaNumero: qNum,
                        periodoData: periodStr,
                      },
                    });
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
                >
                  {bimesterQuinzenas.map(q => (
                    <option key={q.quinzenaNumero} value={q.quinzenaNumero}>
                      {q.label}
                    </option>
                  ))}
                  {bimesterQuinzenas.length === 0 &&
                    [1, 2, 3, 4, 5].map(n => (
                      <option key={n} value={n}>{n}ª Quinzena</option>
                    ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide">
                    Data / Período das Aulas
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const qInfo = computeQuinzenaScheduleForClass({
                        workspace,
                        calendar,
                        bimesterId: doc.bimestre,
                        quinzenaNumero: doc.planoAulaQuinzenal!.quinzenaNumero || 1,
                        deadlines,
                        className: doc.turmaNome || doc.anoSerie,
                        anoSerie: doc.anoSerie,
                        discipline: doc.componenteCurricular,
                        teacherName: doc.professorNome,
                        fallbackPeriodoData: doc.planoAulaQuinzenal!.periodoData,
                      });
                      setDoc({
                        ...doc,
                        planoAulaQuinzenal: {
                          ...doc.planoAulaQuinzenal!,
                          periodoData: qInfo.periodoData,
                          numeroAulasPrevistas:
                            qInfo.totalSlots > 0
                              ? qInfo.numeroAulasPrevistas
                              : doc.planoAulaQuinzenal!.numeroAulasPrevistas,
                        },
                      });
                      setFeedbackBanner({
                        type: 'ok',
                        text: `Datas da ${doc.planoAulaQuinzenal!.quinzenaNumero}ª quinzena recalculadas pela Grade (${qInfo.weekdaysSummary || 'padrão'}): ${qInfo.periodoData}.`,
                      });
                    }}
                    className="inline-flex items-center gap-1 text-[10px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer whitespace-nowrap"
                    title="Recalcular datas desta quinzena cruzando a Grade Horária da turma com o Calendário Letivo"
                  >
                    <RefreshCw className="w-2.5 h-2.5" /> Calcular pela Grade
                  </button>
                </div>
                <input
                  type="text"
                  value={doc.planoAulaQuinzenal.periodoData}
                  onChange={e =>
                    setDoc({
                      ...doc,
                      planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, periodoData: e.target.value },
                    })
                  }
                  placeholder="Ex: 05 e 06/08 ou 03/08 a 14/08"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs tabular-nums text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                  Número de Aulas Previstas
                </label>
                <input
                  type="text"
                  value={doc.planoAulaQuinzenal.numeroAulasPrevistas}
                  onChange={e =>
                    setDoc({
                      ...doc,
                      planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, numeroAulasPrevistas: e.target.value },
                    })
                  }
                  placeholder="Ex: 4 aulas de 45 minutos"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900"
                />
              </div>
            </div>

            {/* Seletor rápido de aulas da Base Curricular */}
            {matchedCurriculum && matchedCurriculum.aulas.length > 0 && (
              <div className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-indigo-950">
                    Marque as aulas desta quinzena (pré-preenche Títulos, Objetivos, Habilidades e {saebApplicable ? 'SARESP / SAEB / Prova Paulista' : 'SARESP / Prova Paulista'}):
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        { id: 'all', label: `Todas (${matchedCurriculum.aulas.length})` },
                        { id: 'saresp', label: `SARESP (${externalSummary.sarespLessonsCount})` },
                        ...(saebApplicable
                          ? [{ id: 'saeb' as const, label: `SAEB (${externalSummary.saebLessonsCount})` }]
                          : []),
                        { id: 'pp', label: `Prova Paulista (${externalSummary.provaPaulistaLessonsCount})` },
                      ] as Array<{ id: 'all' | 'saresp' | 'saeb' | 'pp'; label: string }>
                    ).map(f => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setLessonPickerFilter(f.id)}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                          lessonPickerFilter === f.id
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white border border-indigo-200/80 text-slate-700 hover:bg-indigo-50'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
                  {matchedCurriculum.aulas
                    .map((aula, idx) => ({ aula, idx }))
                    .filter(({ aula }) => {
                      if (lessonPickerFilter === 'saresp') return Boolean(aula.cobrancaSaresp || aula.descritorSaresp?.trim());
                      if (lessonPickerFilter === 'saeb') return saebApplicable && Boolean(aula.cobrancaSaeb || aula.descritorSaeb?.trim());
                      if (lessonPickerFilter === 'pp') return Boolean(aula.cobrancaProvaPaulista || aula.descritorProvaPaulista?.trim());
                      return true;
                    })
                    .map(({ aula, idx }) => {
                      const selected = doc.planoAulaQuinzenal!.aulasDesenvolvimento.some(
                        a => a.aulaNumero === aula.numero
                      );
                      return (
                        <button
                          key={`${aula.numero}_${idx}`}
                          type="button"
                          onClick={() => toggleLessonInPlanoAula(idx)}
                          className={`text-left px-3 py-2 rounded-lg border text-xs transition-colors cursor-pointer flex items-start gap-2 ${
                            selected
                              ? 'bg-indigo-600 border-indigo-600 text-white'
                              : 'bg-white border-slate-200 text-slate-800 hover:border-indigo-300'
                          }`}
                        >
                          <span className="font-bold tabular-nums shrink-0">Aula {aula.numero}</span>
                          <span className="flex-1 line-clamp-2">{aula.titulo || aula.conteudo}</span>
                          {aula.materialDigital && (
                            <span
                              title={`Material Digital anexado (${aula.materialDigital.totalSlides || 0} slides)`}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${selected ? 'bg-emerald-300 text-slate-950' : 'bg-emerald-100 text-emerald-800'}`}
                            >
                              MD
                            </span>
                          )}
                          {(aula.cobrancaSaresp || aula.descritorSaresp?.trim()) && (
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${selected ? 'bg-amber-400 text-slate-950' : 'bg-amber-100 text-amber-800'}`}>
                              SARESP
                            </span>
                          )}
                          {saebApplicable && (aula.cobrancaSaeb || aula.descritorSaeb?.trim()) && (
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${selected ? 'bg-violet-300 text-slate-950' : 'bg-violet-100 text-violet-800'}`}>
                              SAEB
                            </span>
                          )}
                          {(aula.cobrancaProvaPaulista || aula.descritorProvaPaulista?.trim()) && (
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${selected ? 'bg-sky-300 text-slate-950' : 'bg-sky-100 text-sky-800'}`}>
                              PP
                            </span>
                          )}
                        </button>
                      );
                    })}
                </div>
                {doc.planoAulaQuinzenal!.aulasDesenvolvimento.length > 0 && (
                  <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-indigo-100">
                    <span className="text-[11px] text-indigo-800">
                      As 5 etapas, estratégias, avaliação e rota adaptada são preenchidas localmente usando o Guia e o Material Digital (MD).
                    </span>
                    <button
                      type="button"
                      onClick={handleRebuildPlanoAulaFromLocalDocs}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Atualizar 5 Etapas pelo Material Digital (Local)</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Aprendizagem Essencial + Habilidades Prévias (com escolha interativa da Base Curricular) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-bold text-slate-800">
                  Aprendizagem Essencial
                </label>
                {matchedCurriculum && matchedCurriculum.aprendizagensEssenciais.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const allText = matchedCurriculum.aprendizagensEssenciais
                        .map(ae => {
                          const tags: string[] = [];
                          if (ae.focoSaresp || ae.descritorSaresp?.trim()) tags.push('SARESP');
                          if (saebApplicable && (ae.focoSaeb || ae.descritorSaeb?.trim())) tags.push('SAEB');
                          const badge = tags.length > 0 ? ` [Foco: ${tags.join(' · ')}]` : '';
                          return ae.codigo ? `${ae.codigo} — ${ae.descricao}${badge}` : `${ae.descricao}${badge}`;
                        })
                        .join('\n');
                      setDoc({
                        ...doc,
                        curriculoRefId: matchedCurriculum.id,
                        planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, aprendizagemEssencial: allText },
                      });
                    }}
                    className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                  >
                    + Inserir todas ({matchedCurriculum.aprendizagensEssenciais.length})
                  </button>
                )}
              </div>

              {matchedCurriculum && matchedCurriculum.aprendizagensEssenciais.length > 0 && (
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 rounded-lg bg-slate-50 border border-slate-200/80">
                  {matchedCurriculum.aprendizagensEssenciais.map((ae, idx) => {
                    const tags: string[] = [];
                    if (ae.focoSaresp || ae.descritorSaresp?.trim()) tags.push('SARESP');
                    if (saebApplicable && (ae.focoSaeb || ae.descritorSaeb?.trim())) tags.push('SAEB');
                    const badge = tags.length > 0 ? ` [Foco: ${tags.join(' · ')}]` : '';
                    const line = ae.codigo ? `${ae.codigo} — ${ae.descricao}${badge}` : `${ae.descricao}${badge}`;
                    const selected = (doc.planoAulaQuinzenal!.aprendizagemEssencial || '').includes(line);
                    return (
                      <button
                        key={`pa_ae_chip_${idx}`}
                        type="button"
                        onClick={() => toggleLineInPlanoAulaField('aprendizagemEssencial', line)}
                        title={ae.descricao}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold transition-colors cursor-pointer max-w-full ${
                          selected
                            ? 'bg-indigo-600 border-indigo-600 text-white'
                            : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300'
                        }`}
                      >
                        <span className="truncate max-w-[230px]">
                          {ae.codigo || `AE${idx + 1}`}: {ae.descricao}
                        </span>
                        {(ae.focoSaresp || ae.descritorSaresp?.trim()) && (
                          <span className={`px-1 rounded text-[9px] font-bold ${selected ? 'bg-amber-300 text-slate-950' : 'bg-amber-100 text-amber-800'}`}>
                            SARESP
                          </span>
                        )}
                        {saebApplicable && (ae.focoSaeb || ae.descritorSaeb?.trim()) && (
                          <span className={`px-1 rounded text-[9px] font-bold ${selected ? 'bg-violet-300 text-slate-950' : 'bg-violet-100 text-violet-800'}`}>
                            SAEB
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              <textarea
                rows={4}
                value={doc.planoAulaQuinzenal.aprendizagemEssencial}
                onChange={e =>
                  setDoc({
                    ...doc,
                    planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, aprendizagemEssencial: e.target.value },
                  })
                }
                placeholder="Ex: AE6 — Compreender a formação do território..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-bold text-slate-800">
                  Habilidades de Conhecimento Prévio
                </label>
                {matchedCurriculum &&
                  (matchedCurriculum.habilidadesPrevias.length > 0 ||
                    matchedCurriculum.habilidadesCurriculoPaulista.length > 0) && (
                    <button
                      type="button"
                      onClick={() => {
                        const sourceSkills =
                          matchedCurriculum.habilidadesPrevias.length > 0
                            ? matchedCurriculum.habilidadesPrevias
                            : matchedCurriculum.habilidadesCurriculoPaulista;
                        const allText = sourceSkills
                          .map(h => (h.codigo ? `(${h.codigo}) ${h.descricao}` : h.descricao))
                          .join('\n');
                        setDoc({
                          ...doc,
                          curriculoRefId: matchedCurriculum.id,
                          planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, habilidadesPrevias: allText },
                        });
                      }}
                      className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                    >
                      + Inserir todas (
                      {matchedCurriculum.habilidadesPrevias.length ||
                        matchedCurriculum.habilidadesCurriculoPaulista.length}
                      )
                    </button>
                  )}
              </div>

              {matchedCurriculum &&
                (matchedCurriculum.habilidadesPrevias.length > 0 ||
                  matchedCurriculum.habilidadesCurriculoPaulista.length > 0) && (
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 rounded-lg bg-slate-50 border border-slate-200/80">
                    {(matchedCurriculum.habilidadesPrevias.length > 0
                      ? matchedCurriculum.habilidadesPrevias
                      : matchedCurriculum.habilidadesCurriculoPaulista
                    ).map((h, idx) => {
                      const line = h.codigo ? `(${h.codigo}) ${h.descricao}` : h.descricao;
                      const selected = (doc.planoAulaQuinzenal!.habilidadesPrevias || '').includes(line);
                      return (
                        <button
                          key={`pa_hp_chip_${idx}`}
                          type="button"
                          onClick={() => toggleLineInPlanoAulaField('habilidadesPrevias', line)}
                          title={h.descricao}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold transition-colors cursor-pointer max-w-full ${
                            selected
                              ? 'bg-indigo-600 border-indigo-600 text-white'
                              : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-300'
                          }`}
                        >
                          <span className="truncate max-w-[240px]">
                            {h.codigo ? `(${h.codigo}) ` : ''}
                            {h.descricao}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

              <textarea
                rows={4}
                value={doc.planoAulaQuinzenal.habilidadesPrevias}
                onChange={e =>
                  setDoc({
                    ...doc,
                    planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, habilidadesPrevias: e.target.value },
                  })
                }
                placeholder="Ex: (EF05HI02) Identificar mecanismos de organização..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
              />
            </div>
          </div>

          {/* Estratégias */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <label className="block text-xs font-bold text-slate-800 mb-1.5">
              Estratégias Didáticas
            </label>
            <textarea
              rows={4}
              value={doc.planoAulaQuinzenal.estrategias}
              onChange={e =>
                setDoc({
                  ...doc,
                  planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, estrategias: e.target.value },
                })
              }
              placeholder="A) Sensibilização... B) Problematização... C) Mediação... D) Consolidação..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
            />
          </div>

          {/* Desenvolvimento por Aula */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                Desenvolvimento das Aulas ({doc.planoAulaQuinzenal.aulasDesenvolvimento.length})
              </h3>
              <button
                type="button"
                onClick={() => {
                  const p = doc.planoAulaQuinzenal!;
                  const nextNum = String(p.aulasDesenvolvimento.length + 1).padStart(2, '0');
                  setDoc({
                    ...doc,
                    planoAulaQuinzenal: {
                      ...p,
                      aulasDesenvolvimento: [
                        ...p.aulasDesenvolvimento,
                        {
                          id: `pa_${Date.now()}`,
                          aulaNumero: nextNum,
                          titulo: '',
                          objetivos: '',
                          cobrancaSaresp: false,
                          descritorSaresp: '',
                          cobrancaSaeb: false,
                          descritorSaeb: '',
                          cobrancaProvaPaulista: false,
                          descritorProvaPaulista: '',
                          habilidadePaulista: '',
                          etapas: createStandardSteps(),
                        },
                      ],
                    },
                  });
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Adicionar Aula Manualmente
              </button>
            </div>

            {doc.planoAulaQuinzenal.aulasDesenvolvimento.length === 0 && (
              <p className="text-xs text-slate-500 text-center py-6">
                Selecione aulas do Guia do Currículo Priorizado acima ou clique em "+ Adicionar Aula Manualmente".
              </p>
            )}

            <div className="space-y-4">
              {doc.planoAulaQuinzenal.aulasDesenvolvimento.map((aula, aIdx) => {
                const updateAula = (patch: Partial<PlanoAulaDevelopmentLesson>) => {
                  const next = [...doc.planoAulaQuinzenal!.aulasDesenvolvimento];
                  next[aIdx] = { ...next[aIdx], ...patch };
                  setDoc({
                    ...doc,
                    planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, aulasDesenvolvimento: next },
                  });
                };
                const showSaebFields = saebApplicable || Boolean(aula.cobrancaSaeb || aula.descritorSaeb?.trim());

                return (
                  <div key={aula.id} className="rounded-xl border border-slate-200 p-4 bg-slate-50/50 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                        <input
                          type="text"
                          value={aula.aulaNumero}
                          onChange={e => updateAula({ aulaNumero: e.target.value })}
                          className="w-14 px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-bold text-center tabular-nums"
                          placeholder="01"
                        />
                        <input
                          type="text"
                          value={aula.titulo}
                          onChange={e => updateAula({ titulo: e.target.value })}
                          placeholder="Título da aula"
                          className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-900"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <label className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(aula.cobrancaSaresp)}
                            onChange={e => updateAula({ cobrancaSaresp: e.target.checked })}
                          />
                          SARESP
                        </label>
                        {showSaebFields && (
                          <label className="inline-flex items-center gap-1.5 text-xs font-bold text-violet-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(aula.cobrancaSaeb)}
                              onChange={e => updateAula({ cobrancaSaeb: e.target.checked })}
                            />
                            SAEB
                          </label>
                        )}
                        <label className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(aula.cobrancaProvaPaulista)}
                            onChange={e => updateAula({ cobrancaProvaPaulista: e.target.checked })}
                          />
                          Prova Paulista
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            const next = doc.planoAulaQuinzenal!.aulasDesenvolvimento.filter((_, i) => i !== aIdx);
                            setDoc({
                              ...doc,
                              planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, aulasDesenvolvimento: next },
                            });
                          }}
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <textarea
                        rows={2}
                        value={aula.objetivos}
                        onChange={e => updateAula({ objetivos: e.target.value })}
                        placeholder="Objetivos de aprendizagem desta aula"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                      />
                      <div className="space-y-2">
                        <input
                          type="text"
                          value={aula.habilidadePaulista || ''}
                          onChange={e => updateAula({ habilidadePaulista: e.target.value })}
                          placeholder="Habilidade do Currículo Paulista"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                        />
                        <div className={`grid grid-cols-1 ${showSaebFields ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2`}>
                          <input
                            type="text"
                            value={aula.descritorSaresp || ''}
                            onChange={e => updateAula({ descritorSaresp: e.target.value })}
                            placeholder="Descritor SARESP vinculado"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50/40 text-xs text-slate-800"
                          />
                          {showSaebFields && (
                            <input
                              type="text"
                              value={aula.descritorSaeb || ''}
                              onChange={e => updateAula({ descritorSaeb: e.target.value })}
                              placeholder="Descritor SAEB vinculado"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-violet-200 bg-violet-50/40 text-xs text-slate-800"
                            />
                          )}
                          <input
                            type="text"
                            value={aula.descritorProvaPaulista || ''}
                            onChange={e => updateAula({ descritorProvaPaulista: e.target.value })}
                            placeholder="Descritor Prova Paulista"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-sky-200 bg-sky-50/40 text-xs text-slate-800"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Etapas cronometradas */}
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wide">
                          Etapas de Desenvolvimento
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateAula({
                              etapas: [
                                ...(aula.etapas || []),
                                {
                                  id: `st_${Date.now()}`,
                                  titulo: `${(aula.etapas?.length || 0) + 1}. Nova Etapa`,
                                  tempoSugerido: '10 minutos',
                                  topicos: '',
                                },
                              ],
                            })
                          }
                          className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                        >
                          + Etapa
                        </button>
                      </div>

                      {(aula.etapas || []).map((etapa, eIdx) => (
                        <div key={etapa.id} className="bg-white rounded-lg border border-slate-200 p-2.5 space-y-2">
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={etapa.titulo}
                              onChange={e => {
                                const nextEtapas = [...aula.etapas];
                                nextEtapas[eIdx] = { ...etapa, titulo: e.target.value };
                                updateAula({ etapas: nextEtapas });
                              }}
                              className="flex-1 px-2 py-1 rounded border border-slate-200 text-xs font-bold text-slate-800"
                            />
                            <input
                              type="text"
                              value={etapa.tempoSugerido}
                              onChange={e => {
                                const nextEtapas = [...aula.etapas];
                                nextEtapas[eIdx] = { ...etapa, tempoSugerido: e.target.value };
                                updateAula({ etapas: nextEtapas });
                              }}
                              placeholder="10 minutos"
                              className="w-28 px-2 py-1 rounded border border-slate-200 text-xs text-slate-700"
                            />
                            <button
                              type="button"
                              onClick={() => updateAula({ etapas: aula.etapas.filter((_, i) => i !== eIdx) })}
                              className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <textarea
                            rows={2}
                            value={etapa.topicos}
                            onChange={e => {
                              const nextEtapas = [...aula.etapas];
                              nextEtapas[eIdx] = { ...etapa, topicos: e.target.value };
                              updateAula({ etapas: nextEtapas });
                            }}
                            placeholder="Descrição prática e comandos da etapa..."
                            className="w-full px-2 py-1 rounded border border-slate-200 text-xs text-slate-700"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Avaliação + Adaptação Curricular */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-800 mb-1.5">
                Avaliação
              </label>
              <textarea
                rows={4}
                value={doc.planoAulaQuinzenal.avaliacao}
                onChange={e =>
                  setDoc({
                    ...doc,
                    planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, avaliacao: e.target.value },
                  })
                }
                placeholder="Como será verificada a aprendizagem nesta quinzena?"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
              />
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label className="block text-xs font-bold text-slate-800">
                  Adaptação Curricular (Rota Pedagógica Adaptada)
                </label>
                {duaTurmaProfile.count > 0 && (
                  <button
                    type="button"
                    onClick={handleApplyDuaSuggestions}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-50 hover:bg-violet-100 border border-violet-200 text-violet-800 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                  >
                    <Sparkles className="w-3 h-3" />
                    Preencher Sugestões DUA ({duaTurmaProfile.count})
                  </button>
                )}
              </div>
              <textarea
                rows={4}
                value={doc.planoAulaQuinzenal.adaptacaoCurricular}
                onChange={e =>
                  setDoc({
                    ...doc,
                    planoAulaQuinzenal: { ...doc.planoAulaQuinzenal!, adaptacaoCurricular: e.target.value },
                  })
                }
                placeholder="Estratégias de acessibilidade, apoios visuais, fragmentação de comandos, tempo estendido e atividade pareada..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
              />
            </div>
          </div>
        </div>
      )}

      <datalist id="editor-disciplines-list">
        {availableDisciplines.map(d => <option key={d} value={d} />)}
      </datalist>
      <datalist id="editor-series-list">
        {seriesOptions.map(s => <option key={s} value={s} />)}
      </datalist>
    </div>
  );
};
