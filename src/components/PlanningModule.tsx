import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileDown,
  FileText,
  Filter,
  FolderKanban,
  Layers,
  MessageSquareWarning,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  SlidersHorizontal,
  ChevronDown,
} from 'lucide-react';
import {
  BimesterId,
  PlanningDeadline,
  PlanningDocType,
  PlanningDocument,
  PrioritizedCurriculumEntry,
  School,
  SchoolCalendarConfig,
  SchoolClass,
  TimetableWorkspace,
  UserSession,
} from '../types';
import { planningFirestoreService } from '../lib/planningFirestoreService';
import { GESTAO_ADMIN_ROLES, publishSchoolNotification } from '../lib/notificationService';
import { registrarAuditoria } from '../lib/auditService';
import {
  BIMESTER_LABELS,
  PLANNING_DOC_TYPE_LABELS,
  PLANNING_STATUS_META,
  PlanningComplianceItem,
  analyzeTeacherTeamProfile,
  buildPlanoEnsinoRowsFromCurriculum,
  computePlanningCompliance,
  extractGradeSeriesFromClassName,
  extractTeacherAssignments,
  findMatchingCurriculum,
  formatIsoDateBr,
  generateBimesterQuinzenas,
  isSameDiscipline,
  isSameSeries,
  sortCurriculaEntries,
} from '../utils/planningUtils';
import { exportPlanningDocumentPdf } from '../utils/planningPdfExporter';
import { normalizeTeacherKey } from '../utils/timetableEngine';
import { getLocalTodayStr } from '../utils/reportCalculator';
import { ModuleHeaderShell, ModuleTabItem } from './ModuleLayout';
import { PlanningDocumentEditor } from './PlanningDocumentEditors';
import { InfoTooltip } from './InfoTooltip';
import { getActiveAcademicYear, matchesAcademicYear } from '../lib/academicYearState';
import { useAcademicYear } from '../contexts/AcademicYearContext';

export type PlanningTabId =
  | 'hub'
  | 'meu_guia'
  | 'plano_ensino'
  | 'plano_aula_quinzenal'
  | 'coordenacao';

interface PlanningModuleProps {
  schoolId: string;
  school?: School;
  currentUser: UserSession;
  classes: SchoolClass[];
  students?: import('../types').Student[];
  workspace?: TimetableWorkspace | null;
  calendar?: SchoolCalendarConfig | null;
  activeAcademicYear?: number;
  initialTab?: PlanningTabId;
  resetToHubKey?: number;
}

const DEFAULT_DISCIPLINES = [
  'Língua Portuguesa',
  'Matemática',
  'História',
  'Geografia',
  'Ciências',
  'Inglês',
  'Arte',
  'Educação Física',
  'Biologia',
  'Física',
  'Química',
  'Filosofia',
  'Sociologia',
  'Projeto de Vida',
  'Tecnologia e Inovação',
];

export const PlanningModule: React.FC<PlanningModuleProps> = ({
  schoolId,
  school,
  currentUser,
  classes,
  students = [],
  workspace,
  calendar,
  activeAcademicYear,
  initialTab = 'hub',
  resetToHubKey = 0,
}) => {
  const activeYear = activeAcademicYear || calendar?.year || workspace?.activeYear || getActiveAcademicYear();

  const [activeTab, setActiveTab] = useState<PlanningTabId>(initialTab);
  const [curricula, setCurricula] = useState<PrioritizedCurriculumEntry[]>(() =>
    planningFirestoreService
      .getCachedCurricula(schoolId)
      .filter(c => matchesAcademicYear(c.anoLetivo, activeYear))
  );
  const [deadlines, setDeadlines] = useState<PlanningDeadline[]>(() =>
    planningFirestoreService
      .getCachedDeadlines(schoolId)
      .filter(d => matchesAcademicYear(d.anoLetivo, activeYear) && (d.tipoDocumento as string) !== 'guia_aprendizagem')
  );
  const [documents, setDocuments] = useState<PlanningDocument[]>(() =>
    planningFirestoreService
      .getCachedDocuments(schoolId)
      .filter(doc => matchesAcademicYear(doc.anoLetivo, activeYear) && (doc.tipo as string) !== 'guia_aprendizagem')
  );

  // Editor state
  const [editingDoc, setEditingDoc] = useState<PlanningDocument | null>(null);

  // Filters
  const [filterBim, setFilterBim] = useState<string>('all');
  const [filterDiscipline, setFilterDiscipline] = useState<string>('all');
  const [filterQuery, setFilterQuery] = useState('');
  const [showDocFilters, setShowDocFilters] = useState(false);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);

  // Coordenação & Prazos form state
  const [deadlineBim, setDeadlineBim] = useState<BimesterId>('1B');
  const [deadlineType, setDeadlineType] = useState<PlanningDocType>('plano_ensino');
  const [deadlineTitle, setDeadlineTitle] = useState('');
  const [deadlineQuinzena, setDeadlineQuinzena] = useState<number>(1);
  const [deadlineStart, setDeadlineStart] = useState('');
  const [deadlineEnd, setDeadlineEnd] = useState('');
  const [deadlineDue, setDeadlineDue] = useState(getLocalTodayStr());
  const [coordFilterState, setCoordFilterState] = useState<string>('attention');
  const [coordSearch, setCoordSearch] = useState('');
  const [coordMsg, setCoordMsg] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);

  const { isArchived } = useAcademicYear();
  const isMaster =
    currentUser.role === 'super_admin' ||
    currentUser.role === 'admin' ||
    currentUser.role === 'admin_escola' ||
    Boolean(currentUser.isUniversal);
  const isCoordinator = isMaster || currentUser.role === 'gestao_paac';
  const isTeacher = currentUser.role === 'professor';

  useEffect(() => {
    const safeTab: PlanningTabId =
      (initialTab as string) === 'guia_aprendizagem' ? 'hub' : (initialTab as PlanningTabId);
    setActiveTab(safeTab);
    setEditingDoc(null);
  }, [initialTab]);

  useEffect(() => {
    if (resetToHubKey > 0) {
      setActiveTab('hub');
      setEditingDoc(null);
    }
  }, [resetToHubKey]);

  useEffect(() => {
    const u1 = planningFirestoreService.subscribeCurricula(schoolId, items => {
      setCurricula(items.filter(c => matchesAcademicYear(c.anoLetivo, activeYear)));
    });
    const u2 = planningFirestoreService.subscribeDeadlines(schoolId, items => {
      setDeadlines(
        items.filter(d => matchesAcademicYear(d.anoLetivo, activeYear) && (d.tipoDocumento as string) !== 'guia_aprendizagem')
      );
    });
    const u3 = planningFirestoreService.subscribeDocuments(schoolId, items => {
      setDocuments(
        items.filter(doc => matchesAcademicYear(doc.anoLetivo, activeYear) && (doc.tipo as string) !== 'guia_aprendizagem')
      );
    });
    return () => {
      u1();
      u2();
      u3();
    };
  }, [schoolId, activeYear]);

  const assignments = useMemo(
    () => extractTeacherAssignments(workspace, classes),
    [workspace, classes]
  );

  // Análise das aulas e disciplinas atribuídas em Grade Curricular & Calendário Letivo > Equipe
  const myTeamAnalysis = useMemo(
    () =>
      analyzeTeacherTeamProfile({
        workspace,
        classes,
        curricula,
        user: currentUser,
      }),
    [workspace, classes, curricula, currentUser]
  );

  const myAssignments = useMemo(() => {
    if (!isTeacher) return assignments;
    return myTeamAnalysis.assignments;
  }, [assignments, isTeacher, myTeamAnalysis.assignments]);

  const knownSeries = useMemo(() => {
    const s = new Set<string>();
    classes.forEach(c => {
      const series = extractGradeSeriesFromClassName(c.name, c.grade);
      if (series) s.add(series);
    });
    return Array.from(s);
  }, [classes]);

  const availableDisciplines = useMemo(() => {
    const set = new Set<string>(DEFAULT_DISCIPLINES);
    myTeamAnalysis.disciplines.forEach(d => set.add(d));
    assignments.forEach(a => set.add(a.discipline));
    curricula.forEach(c => set.add(c.componenteCurricular));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [myTeamAnalysis.disciplines, assignments, curricula]);

  // Compliance global (Coordenação) e individual (Professor)
  const coordCompliance = useMemo(
    () =>
      computePlanningCompliance({
        deadlines,
        documents,
        assignments,
      }),
    [deadlines, documents, assignments]
  );

  const myCompliance = useMemo(
    () =>
      computePlanningCompliance({
        deadlines,
        documents,
        assignments,
        filterTeacherUser: isTeacher ? currentUser : null,
        filterTeacherKeys: isTeacher ? myTeamAnalysis.matchedNameKeys : null,
      }),
    [deadlines, documents, assignments, isTeacher, currentUser, myTeamAnalysis.matchedNameKeys]
  );

  const visibleDocuments = useMemo(() => {
    return documents
      .filter(d => (!isTeacher ? true : myTeamAnalysis.matchedNameKeys.has(normalizeTeacherKey(d.professorNome))))
      .sort((a, b) => b.atualizadoEm.localeCompare(a.atualizadoEm));
  }, [documents, isTeacher, myTeamAnalysis.matchedNameKeys]);

  const createNewDocument = (
    tipo: PlanningDocType,
    preset?: Partial<{
      bimestre: BimesterId;
      turmaNome: string;
      anoSerie: string;
      componenteCurricular: string;
      quinzenaNumero: number;
      periodoData: string;
      prazoId: string;
    }>
  ) => {
    const firstAssign = myAssignments[0];
    const prioritizedCurricula =
      myTeamAnalysis.matchingCurricula.length > 0
        ? myTeamAnalysis.matchingCurricula
        : sortCurriculaEntries(curricula);

    // Prioriza as aulas atribuídas ao docente em Grade Curricular & Calendário Letivo > Equipe
    const tentativeBim: BimesterId = preset?.bimestre || prioritizedCurricula[0]?.bimestre || '1B';
    const tentativeSeries =
      preset?.anoSerie ||
      firstAssign?.anoSerie ||
      extractGradeSeriesFromClassName(preset?.turmaNome || firstAssign?.className || classes[0]?.name || '') ||
      prioritizedCurricula[0]?.anoSerie ||
      '7º Ano';
    const tentativeDiscipline =
      preset?.componenteCurricular ||
      firstAssign?.discipline ||
      myTeamAnalysis.disciplines[0] ||
      prioritizedCurricula[0]?.componenteCurricular ||
      'História';

    const matchedGuide =
      findMatchingCurriculum(prioritizedCurricula, {
        bimestre: tentativeBim,
        anoSerie: tentativeSeries,
        componenteCurricular: tentativeDiscipline,
        anoLetivo: activeYear,
      }) ||
      findMatchingCurriculum(curricula, {
        bimestre: tentativeBim,
        anoSerie: tentativeSeries,
        componenteCurricular: tentativeDiscipline,
        anoLetivo: activeYear,
      }) ||
      (!preset?.componenteCurricular && !firstAssign ? prioritizedCurricula[0] : undefined);

    const bim: BimesterId = preset?.bimestre || matchedGuide?.bimestre || tentativeBim;
    const anoSerie = preset?.anoSerie || firstAssign?.anoSerie || matchedGuide?.anoSerie || tentativeSeries;
    const componente =
      preset?.componenteCurricular ||
      firstAssign?.discipline ||
      matchedGuide?.componenteCurricular ||
      tentativeDiscipline;
    const matchingClassForSeries = classes.find(
      c => extractGradeSeriesFromClassName(c.name, c.grade).toLowerCase() === anoSerie.toLowerCase()
    );
    const turmaNome =
      preset?.turmaNome ||
      firstAssign?.className ||
      matchingClassForSeries?.name ||
      classes[0]?.name ||
      '';
    const bimCfg = calendar?.bimesters?.find(b => b.id === bim);
    const now = new Date().toISOString();

    const prefilledPlano =
      tipo === 'plano_ensino' && matchedGuide
        ? buildPlanoEnsinoRowsFromCurriculum({
            curriculum: matchedGuide,
            workspace,
            calendar,
            bimesterId: bim,
            className: turmaNome || anoSerie,
            teacherName: currentUser.name,
            periodoInicio: bimCfg?.startDate || '',
            periodoFim: bimCfg?.endDate || '',
          })
        : null;

    const fresh: PlanningDocument = {
      id: `plan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      schoolId,
      tipo,
      anoLetivo: matchedGuide?.anoLetivo || activeYear,
      bimestre: bim,
      componenteCurricular: componente,
      anoSerie,
      turmaId: classes.find(c => c.name === turmaNome)?.id || '',
      turmaNome,
      professorId: currentUser.id,
      professorNome: currentUser.name,
      curriculoRefId: matchedGuide?.id || '',
      prazoId: preset?.prazoId || '',
      status: 'rascunho',
      criadoEm: now,
      atualizadoEm: now,
      planoEnsino:
        tipo === 'plano_ensino'
          ? {
              periodoInicio: prefilledPlano?.distribution.startIso || bimCfg?.startDate || '',
              periodoFim: prefilledPlano?.distribution.endIso || bimCfg?.endDate || '',
              linhas: prefilledPlano?.rows || [],
            }
          : undefined,
      planoAulaQuinzenal:
        tipo === 'plano_aula_quinzenal'
          ? {
              quinzenaNumero: preset?.quinzenaNumero || 1,
              periodoData: preset?.periodoData || '',
              numeroAulasPrevistas: '',
              aprendizagemEssencial: '',
              habilidadesPrevias: '',
              estrategias: '',
              aulasDesenvolvimento: [],
              avaliacao: '',
              adaptacaoCurricular: '',
            }
          : undefined,
    };

    setEditingDoc(fresh);
    if (activeTab === 'hub' || activeTab === 'meu_guia' || activeTab === 'coordenacao') {
      setActiveTab(tipo);
    }
  };

  const handleOpenComplianceItem = (item: PlanningComplianceItem) => {
    if (item.document) {
      setEditingDoc(item.document);
      setActiveTab(item.document.tipo);
      return;
    }
    const periodStr =
      item.deadline.periodoInicio && item.deadline.periodoFim
        ? `${formatIsoDateBr(item.deadline.periodoInicio)} a ${formatIsoDateBr(item.deadline.periodoFim)}`
        : '';
    createNewDocument(item.deadline.tipoDocumento, {
      bimestre: item.deadline.bimestre,
      turmaNome: item.className,
      anoSerie: item.anoSerie,
      componenteCurricular: item.discipline,
      quinzenaNumero: item.deadline.quinzenaNumero || 1,
      periodoData: periodStr,
      prazoId: item.deadline.id,
    });
  };

  const handleSaveDoc = async (docData: PlanningDocument) => {
    setOperationError(null);
    if (isArchived) {
      setOperationError(`Ano Letivo ${activeYear} arquivado (somente consulta).`);
      return;
    }
    try {
      const prevDoc = documents.find(d => d.id === docData.id);
      await planningFirestoreService.saveDocument(schoolId, docData);

      const docLabel = PLANNING_DOC_TYPE_LABELS[docData.tipo] || 'Planejamento';
      const contextDesc = `${docData.componenteCurricular}${docData.turmaNome ? ` (${docData.turmaNome})` : docData.anoSerie ? ` (${docData.anoSerie})` : ''} · ${BIMESTER_LABELS[docData.bimestre]}`;

      if (docData.status === 'enviado' && prevDoc?.status !== 'enviado') {
        publishSchoolNotification({
          schoolId,
          category: 'planejamento',
          priority: 'media',
          title: `Novo material enviado: ${docLabel}`,
          message: `${docData.professorNome} enviou ${contextDesc} para validação da Coordenação.`,
          createdBy: currentUser.name,
          createdByRole: currentUser.role,
          targetRoles: GESTAO_ADMIN_ROLES,
          excludeActorName: currentUser.name,
          actionModule: 'planejamento',
          actionSubTab: 'coordenacao',
          actionLabel: 'Validar Material',
          referenceId: docData.id,
        });
      } else if (
        docData.status === 'validado' &&
        (prevDoc?.status !== 'validado' || prevDoc?.validacaoHashSha256 !== docData.validacaoHashSha256)
      ) {
        registrarAuditoria(
          'VALIDOU_PLANEJAMENTO',
          'planejamento_pedagogico',
          docData.id,
          `${docLabel} — ${contextDesc} · Prof. ${docData.professorNome} · Protocolo ${docData.validacaoProtocolo || 'N/D'} · SHA-256 ${docData.validacaoCodigoCurto || 'dinâmico'}`
        );
        if (prevDoc?.status !== 'validado') {
          publishSchoolNotification({
            schoolId,
            category: 'planejamento',
            priority: 'baixa',
            title: `Material validado pela Coordenação: ${docLabel}`,
            message: `${contextDesc} foi aprovado por ${currentUser.name}${docData.validacaoProtocolo ? ` (Protocolo ${docData.validacaoProtocolo})` : ''}.${docData.comentarioCoordenacao ? ` Parecer: "${docData.comentarioCoordenacao.slice(0, 140)}"` : ''}`,
            createdBy: currentUser.name,
            createdByRole: currentUser.role,
            targetUserNames: [docData.professorNome],
            excludeActorName: currentUser.name,
            actionModule: 'planejamento',
            actionSubTab: 'meu_guia',
            actionLabel: 'Ver Parecer',
            referenceId: docData.id,
          });
        }
      } else if (docData.status === 'ajuste_solicitado' && prevDoc?.status !== 'ajuste_solicitado') {
        publishSchoolNotification({
          schoolId,
          category: 'planejamento',
          priority: 'alta',
          title: `Ajuste solicitado pela Coordenação: ${docLabel}`,
          message: `${contextDesc} precisa de revisão.${docData.comentarioCoordenacao ? ` Orientação: "${docData.comentarioCoordenacao.slice(0, 180)}"` : ' Verifique os comentários da Coordenação.'}`,
          createdBy: currentUser.name,
          createdByRole: currentUser.role,
          targetUserNames: [docData.professorNome],
          excludeActorName: currentUser.name,
          actionModule: 'planejamento',
          actionSubTab: 'meu_guia',
          actionLabel: 'Revisar Material',
          referenceId: docData.id,
        });
      }
    } catch (err: any) {
      console.error('Erro ao salvar documento de planejamento:', err);
      setOperationError(
        `Não foi possível salvar o planejamento na nuvem: ${err?.message || 'verifique sua conexão e tente novamente.'}`
      );
      throw err;
    }
  };

  const handleDeleteDoc = async (id: string) => {
    setOperationError(null);
    if (isArchived) {
      setOperationError(`Ano Letivo ${activeYear} arquivado (somente consulta).`);
      return;
    }
    try {
      await planningFirestoreService.deleteDocument(schoolId, id);
      setConfirmDeleteDocId(null);
    } catch (err: any) {
      console.error('Erro ao excluir documento de planejamento:', err);
      setOperationError(
        `Não foi possível excluir o documento: ${err?.message || 'verifique sua conexão e tente novamente.'}`
      );
    }
  };

  // =========================================================================
  // COORDENAÇÃO: CRIAR PRAZO & GERAR QUINZENAS AUTOMÁTICAS DO BIMESTRE
  // =========================================================================
  const handleAddDeadline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) {
      setOperationError(`Ano Letivo ${activeYear} arquivado (somente consulta).`);
      return;
    }
    if (!deadlineDue) return;
    setOperationError(null);
    const autoTitle =
      deadlineTitle.trim() ||
      (deadlineType === 'plano_aula_quinzenal'
        ? `${deadlineQuinzena}ª Quinzena · ${BIMESTER_LABELS[deadlineBim]}`
        : `${PLANNING_DOC_TYPE_LABELS[deadlineType]} · ${BIMESTER_LABELS[deadlineBim]}`);

    try {
      await planningFirestoreService.saveDeadline(schoolId, {
        id: `prazo_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        schoolId,
        anoLetivo: activeYear,
        bimestre: deadlineBim,
        tipoDocumento: deadlineType,
        titulo: autoTitle,
        quinzenaNumero: deadlineType === 'plano_aula_quinzenal' ? deadlineQuinzena : undefined,
        periodoInicio: deadlineStart || undefined,
        periodoFim: deadlineEnd || undefined,
        dataLimiteEntrega: deadlineDue,
        ativo: true,
        criadoPor: currentUser.name,
        atualizadoEm: new Date().toISOString(),
      });
      publishSchoolNotification({
        schoolId,
        category: 'planejamento',
        priority: 'media',
        title: `Novo prazo de envio de material: ${autoTitle}`,
        message: `Data limite de entrega: ${formatIsoDateBr(deadlineDue)}. Acesse o módulo Planejamento para preparar e enviar seu material.`,
        createdBy: currentUser.name,
        createdByRole: currentUser.role,
        targetRoles: ['professor'],
        excludeActorName: currentUser.name,
        actionModule: 'planejamento',
        actionSubTab: 'meu_guia',
        actionLabel: 'Abrir Planejamento',
      });
      setDeadlineTitle('');
      setCoordMsg(`Prazo "${autoTitle}" cadastrado com sucesso.`);
    } catch (err: any) {
      console.error('Erro ao cadastrar prazo de planejamento:', err);
      setOperationError(
        `Não foi possível cadastrar o prazo "${autoTitle}": ${err?.message || 'verifique sua conexão e tente novamente.'}`
      );
    }
  };

  const handleAutoGenerateBimesterDeadlines = async () => {
    if (isArchived) {
      setOperationError(`Ano Letivo ${activeYear} arquivado (somente consulta).`);
      return;
    }
    const quinzenas = generateBimesterQuinzenas(deadlineBim, calendar);
    const bimCfg = calendar?.bimesters?.find(b => b.id === deadlineBim);
    const bimStart = bimCfg?.startDate || quinzenas[0]?.periodoInicio || getLocalTodayStr();

    const toCreate: PlanningDeadline[] = [
      {
        id: `prazo_${activeYear}_${deadlineBim}_plano_ensino`,
        schoolId,
        anoLetivo: activeYear,
        bimestre: deadlineBim,
        tipoDocumento: 'plano_ensino',
        titulo: `Plano de Ensino · ${BIMESTER_LABELS[deadlineBim]}`,
        periodoInicio: bimCfg?.startDate,
        periodoFim: bimCfg?.endDate,
        dataLimiteEntrega: bimStart,
        ativo: true,
        criadoPor: currentUser.name,
        atualizadoEm: new Date().toISOString(),
      },
      ...quinzenas.map(q => ({
        id: `prazo_${activeYear}_${deadlineBim}_q${q.quinzenaNumero}`,
        schoolId,
        anoLetivo: activeYear,
        bimestre: deadlineBim,
        tipoDocumento: 'plano_aula_quinzenal' as PlanningDocType,
        titulo: `${q.label} · ${BIMESTER_LABELS[deadlineBim]}`,
        quinzenaNumero: q.quinzenaNumero,
        periodoInicio: q.periodoInicio,
        periodoFim: q.periodoFim,
        dataLimiteEntrega: q.suggestedDeadline,
        ativo: true,
        criadoPor: currentUser.name,
        atualizadoEm: new Date().toISOString(),
      })),
    ];

    for (const item of toCreate) {
      await planningFirestoreService.saveDeadline(schoolId, item);
    }
    publishSchoolNotification({
      schoolId,
      category: 'planejamento',
      priority: 'media',
      title: `Cronograma de entregas do ${BIMESTER_LABELS[deadlineBim]} liberado`,
      message: `Foram definidos ${toCreate.length} prazos (Plano de Ensino e ${quinzenas.length} Planos Quinzenais). Confira as datas em Minhas Entregas & Prazos.`,
      createdBy: currentUser.name,
      createdByRole: currentUser.role,
      targetRoles: ['professor'],
      excludeActorName: currentUser.name,
      actionModule: 'planejamento',
      actionSubTab: 'meu_guia',
      actionLabel: 'Ver Prazos',
    });
    setCoordMsg(
      `${toCreate.length} prazos do ${BIMESTER_LABELS[deadlineBim]} gerados automaticamente (Plano de Ensino e ${quinzenas.length} Quinzenas)!`
    );
  };

  // =========================================================================
  // CARDS DO HUB DO MÓDULO (PADRÃO HUB EM CARDS → FUNÇÃO LIMPA)
  // =========================================================================
  const planoEnsinoCount = visibleDocuments.filter(d => d.tipo === 'plano_ensino').length;
  const planoAulaCount = visibleDocuments.filter(d => d.tipo === 'plano_aula_quinzenal').length;

  const teacherAttentionCount =
    myCompliance.overdueCount + myCompliance.adjustmentRequestedCount;
  const coordAttentionCount =
    coordCompliance.overdueCount + coordCompliance.awaitingReviewCount;

  const moduleTabs: ModuleTabItem[] = useMemo(() => {
    const items: ModuleTabItem[] = [
      {
        id: 'meu_guia',
        label: 'Minhas Entregas & Prazos',
        description:
          'Checklist de entregas bimestrais e quinzenais, alertas de prazo, pareceres da Coordenação e progresso das aulas.',
        actionLabel: 'Abrir Entregas',
        tone: 'indigo',
        icon: <ClipboardCheck className="w-5 h-5" />,
        badge: teacherAttentionCount > 0 ? `${teacherAttentionCount} pend.` : undefined,
        badgeTone: myCompliance.overdueCount > 0 ? 'danger' : 'warning',
      },
      {
        id: 'plano_ensino',
        label: 'Plano de Ensino',
        description:
          'Cronograma bimestral em 6 colunas oficiais com preenchimento automático do Currículo Priorizado e datas da Grade.',
        actionLabel: 'Abrir Planos de Ensino',
        tone: 'blue',
        icon: <FileText className="w-5 h-5" />,
        badge: planoEnsinoCount > 0 ? planoEnsinoCount : undefined,
      },
      {
        id: 'plano_aula_quinzenal',
        label: 'Planos Quinzenais',
        description:
          'Detalhamento quinzenal por aula com Aprendizagens Essenciais, SARESP, Prova Paulista e Adaptação Curricular.',
        actionLabel: 'Abrir Quinzenais',
        tone: 'teal',
        icon: <Layers className="w-5 h-5" />,
        badge: planoAulaCount > 0 ? planoAulaCount : undefined,
      },
    ];

    if (isCoordinator) {
      items.push({
        id: 'coordenacao',
        label: 'Coordenação',
        description:
          'Painel de atrasos por professor, calendário de entregas bimestrais/quinzenais e validação pedagógica.',
        actionLabel: 'Gerir Prazos',
        tone: 'rose',
        icon: <CalendarClock className="w-5 h-5" />,
        badge:
          coordCompliance.overdueCount > 0
            ? `${coordCompliance.overdueCount} atraso(s)`
            : coordCompliance.awaitingReviewCount > 0
            ? `${coordCompliance.awaitingReviewCount} p/ validar`
            : undefined,
        badgeTone: coordCompliance.overdueCount > 0 ? 'danger' : 'warning',
      });
    }

    return items;
  }, [
    teacherAttentionCount,
    myCompliance.overdueCount,
    planoEnsinoCount,
    planoAulaCount,
    isCoordinator,
    coordCompliance.overdueCount,
    coordCompliance.awaitingReviewCount,
  ]);

  // Helper para renderizar listagem de um tipo de documento
  const renderDocumentList = (tipo: PlanningDocType) => {
    const q = filterQuery.trim().toLowerCase();
    const teacherDisciplines = myTeamAnalysis.disciplines;
    const supportsDisciplineFilter = tipo === 'plano_ensino';
    const list = visibleDocuments.filter(d => {
      if (d.tipo !== tipo) return false;
      if (filterBim !== 'all' && d.bimestre !== filterBim) return false;
      if (supportsDisciplineFilter && filterDiscipline !== 'all' && !isSameDiscipline(d.componenteCurricular, filterDiscipline)) {
        return false;
      }
      if (!q) return true;
      return (
        d.componenteCurricular.toLowerCase().includes(q) ||
        (d.turmaNome || '').toLowerCase().includes(q) ||
        (d.anoSerie || '').toLowerCase().includes(q) ||
        d.professorNome.toLowerCase().includes(q)
      );
    });

    const filteredGuidesCount =
      supportsDisciplineFilter && teacherDisciplines.length > 0
        ? myTeamAnalysis.matchingCurricula.length
        : curricula.length;

    return (
      <div className="space-y-4">
        {/* Filtros e botão Novo */}
        <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[200px]">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={e => setFilterQuery(e.target.value)}
                  placeholder="Buscar disciplina, turma ou professor..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowDocFilters(prev => !prev)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  showDocFilters || filterBim !== 'all' || (supportsDisciplineFilter && filterDiscipline !== 'all')
                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Filtros</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showDocFilters ? 'rotate-180' : ''}`} />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {filteredGuidesCount > 0 && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800">
                  <BookOpen className="w-3.5 h-3.5 text-emerald-600" />
                  {filteredGuidesCount} guia(s)
                </span>
              )}
              <button
                type="button"
                onClick={() => createNewDocument(tipo)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Novo {PLANNING_DOC_TYPE_LABELS[tipo]}
              </button>
            </div>
          </div>

          {showDocFilters && (
            <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2 animate-in fade-in duration-150">
              {supportsDisciplineFilter && teacherDisciplines.length > 0 && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70">
                  <BookOpen className="w-3.5 h-3.5 text-indigo-600" />
                  <select
                    value={filterDiscipline}
                    onChange={e => setFilterDiscipline(e.target.value)}
                    className="text-xs font-bold text-indigo-900 bg-transparent focus:outline-none"
                  >
                    <option value="all">Minhas matérias ({teacherDisciplines.length})</option>
                    {teacherDisciplines.map(disc => (
                      <option key={disc} value={disc}>{disc}</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50">
                <Filter className="w-3.5 h-3.5 text-slate-400" />
                <select
                  value={filterBim}
                  onChange={e => setFilterBim(e.target.value)}
                  className="text-xs font-semibold text-slate-700 bg-transparent focus:outline-none"
                >
                  <option value="all">Todos os bimestres</option>
                  {(['1B', '2B', '3B', '4B'] as BimesterId[]).map(b => (
                    <option key={b} value={b}>{BIMESTER_LABELS[b]}</option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {/* Lista */}
        {list.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
            <FolderKanban className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-bold text-slate-800">
              Nenhum {PLANNING_DOC_TYPE_LABELS[tipo]} encontrado.
            </p>
            <button
              type="button"
              onClick={() => createNewDocument(tipo)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Novo {PLANNING_DOC_TYPE_LABELS[tipo]}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {list.map(doc => {
              const st = PLANNING_STATUS_META[doc.status];
              const taught =
                doc.tipo === 'plano_ensino'
                  ? (doc.planoEnsino?.linhas || []).filter(l => !l.isAvaliacaoMarco && l.ministrada).length
                  : 0;
              const totalLessons =
                doc.tipo === 'plano_ensino'
                  ? (doc.planoEnsino?.linhas || []).filter(l => !l.isAvaliacaoMarco).length
                  : (doc.planoAulaQuinzenal?.aulasDesenvolvimento || []).length;

              return (
                <div
                  key={doc.id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col justify-between gap-3 hover:border-indigo-300 transition-colors"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-bold">
                        {BIMESTER_LABELS[doc.bimestre]} · {doc.anoLetivo}
                        {doc.tipo === 'plano_aula_quinzenal' && doc.planoAulaQuinzenal?.quinzenaNumero
                          ? ` · ${doc.planoAulaQuinzenal.quinzenaNumero}ª Q.`
                          : ''}
                      </span>
                      <span className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${st.bgClass} ${st.textClass} ${st.borderClass}`}>
                        {st.label}
                      </span>
                    </div>

                    <div>
                      <h3 className="text-sm font-bold text-slate-900 leading-snug">
                        {doc.componenteCurricular} — {doc.turmaNome || doc.anoSerie}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Prof. {doc.professorNome}
                      </p>
                    </div>

                    {doc.tipo === 'plano_ensino' && totalLessons > 0 && (
                      <div className="space-y-1 pt-1">
                        <div className="flex justify-between text-[11px] text-slate-500 font-medium tabular-nums">
                          <span>Aulas ministradas</span>
                          <span>{taught}/{totalLessons}</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 rounded-full"
                            style={{ width: `${Math.round((taught / totalLessons) * 100)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {doc.tipo === 'plano_aula_quinzenal' && (
                      <p className="text-xs text-slate-500 tabular-nums">
                        {totalLessons} aula(s) detalhada(s)
                        {doc.planoAulaQuinzenal?.periodoData ? ` · ${doc.planoAulaQuinzenal.periodoData}` : ''}
                      </p>
                    )}

                    {doc.status === 'validado' && doc.validacaoCodigoCurto && (
                      <div className="flex items-center gap-1.5 text-[11px] text-emerald-800 bg-emerald-50/70 border border-emerald-200/80 rounded-lg px-2.5 py-1">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span className="font-mono tabular-nums truncate">
                          {doc.validacaoProtocolo ? `${doc.validacaoProtocolo} · ` : ''}
                          SHA-256: {doc.validacaoCodigoCurto}
                        </span>
                      </div>
                    )}

                    {doc.status === 'ajuste_solicitado' && doc.comentarioCoordenacao && (
                      <div className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-900 line-clamp-2">
                        <strong>Coordenação:</strong> {doc.comentarioCoordenacao}
                      </div>
                    )}
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      Atualizado {formatIsoDateBr(doc.atualizadoEm)}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          void exportPlanningDocumentPdf(doc, school);
                        }}
                        title="Exportar PDF oficial"
                        className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                      >
                        <FileDown className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingDoc(doc)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" /> Abrir
                      </button>
                      {confirmDeleteDocId === doc.id ? (
                        <button
                          type="button"
                          onClick={() => handleDeleteDoc(doc.id)}
                          className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                        >
                          Excluir?
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteDocId(doc.id)}
                          title="Excluir documento"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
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
    );
  };

  // Filtragem do painel da Coordenação
  const filteredCoordItems = useMemo(() => {
    const q = coordSearch.trim().toLowerCase();
    return coordCompliance.items
      .filter(it => {
        if (coordFilterState === 'attention') {
          if (it.state !== 'atrasado' && it.state !== 'aguardando_validacao' && it.state !== 'ajuste_solicitado') {
            return false;
          }
        } else if (coordFilterState !== 'all' && it.state !== coordFilterState) {
          return false;
        }
        if (!q) return true;
        return (
          it.teacherName.toLowerCase().includes(q) ||
          it.discipline.toLowerCase().includes(q) ||
          it.className.toLowerCase().includes(q) ||
          it.deadline.titulo.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const order: Record<string, number> = {
          atrasado: 0,
          aguardando_validacao: 1,
          ajuste_solicitado: 2,
          vence_em_breve: 3,
          pendente: 4,
          validado: 5,
        };
        return (order[a.state] ?? 9) - (order[b.state] ?? 9) || b.daysOverdue - a.daysOverdue;
      });
  }, [coordCompliance.items, coordFilterState, coordSearch]);

  const renderStateBadge = (it: PlanningComplianceItem) => {
    if (it.state === 'atrasado') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-bold tabular-nums">
          Atrasado ({it.daysOverdue}d)
        </span>
      );
    }
    if (it.state === 'aguardando_validacao') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 text-[11px] font-bold">
          Aguardando validação
        </span>
      );
    }
    if (it.state === 'ajuste_solicitado') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
          Ajuste solicitado
        </span>
      );
    }
    if (it.state === 'vence_em_breve') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-700 text-[11px] font-bold tabular-nums">
          Vence em {it.daysUntilDue}d
        </span>
      );
    }
    if (it.state === 'validado') {
      return (
        <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold">
          Validado
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-600 text-[11px] font-bold">
        No prazo
      </span>
    );
  };

  return (
    <div className="space-y-5">
      <ModuleHeaderShell
        icon={<BookOpen className="w-5 h-5" />}
        title="Planejamento"
        helpTitle="Planejamento Pedagógico"
        helpContent="A Coordenação define prazos bimestrais e quinzenais e recebe alertas automáticos de atraso. Os professores puxam Aprendizagens Essenciais, Títulos, Objetivos e Matrizes SARESP/Prova Paulista direto da Base Curricular cadastrada pelo Master."
        tabs={moduleTabs}
        activeTabId={activeTab}
        onSelectTab={id => {
          setEditingDoc(null);
          setActiveTab(id as PlanningTabId);
        }}
      />

      {operationError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <span>{operationError}</span>
          </div>
          <button
            type="button"
            onClick={() => setOperationError(null)}
            className="text-rose-600 hover:text-rose-800 font-bold shrink-0 cursor-pointer"
          >
            Fechar
          </button>
        </div>
      )}

      {/* EDITOR ABERTO */}
      {editingDoc ? (
        <PlanningDocumentEditor
          document={editingDoc}
          school={school}
          currentUser={currentUser}
          classes={classes}
          students={students}
          curricula={curricula}
          deadlines={deadlines}
          allDocuments={documents}
          workspace={workspace}
          calendar={calendar}
          availableDisciplines={availableDisciplines}
          onSave={handleSaveDoc}
          onDuplicate={async copy => {
            await planningFirestoreService.saveDocument(schoolId, copy);
          }}
          onDuplicateBatch={async (copies, sourceDoc) => {
            for (const copy of copies) {
              await planningFirestoreService.saveDocument(schoolId, copy);
            }
            const targetNames = copies.map(c => c.turmaNome || c.anoSerie).join(', ');
            registrarAuditoria(
              'REPLICOU_PLANEJAMENTO',
              'planejamento_pedagogico',
              sourceDoc.id,
              `${PLANNING_DOC_TYPE_LABELS[sourceDoc.tipo]} (${sourceDoc.componenteCurricular} · ${sourceDoc.turmaNome || sourceDoc.anoSerie} · ${BIMESTER_LABELS[sourceDoc.bimestre]}/${sourceDoc.anoLetivo}) replicado como rascunho para ${copies.length} turma(s): ${targetNames}`,
              { schoolId }
            );
          }}
          onClose={() => setEditingDoc(null)}
        />
      ) : activeTab === 'meu_guia' ? (
        /* =================================================================== */
        /* ABA 1: MINHAS ENTREGAS & PRAZOS DO PROFESSOR                        */
        /* =================================================================== */
        <div className="space-y-4">
          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <span className="text-[11px] font-bold uppercase tracking-wide text-rose-600">Atrasados</span>
              <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{myCompliance.overdueCount}</p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <span className="text-[11px] font-bold uppercase tracking-wide text-amber-700">Ajustes / Próx. do Prazo</span>
              <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                {myCompliance.adjustmentRequestedCount + myCompliance.dueSoonCount}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <span className="text-[11px] font-bold uppercase tracking-wide text-indigo-600">Aguardando Validação</span>
              <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{myCompliance.awaitingReviewCount}</p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <span className="text-[11px] font-bold uppercase tracking-wide text-emerald-700">Validados</span>
              <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{myCompliance.validatedCount}</p>
            </div>
          </div>

          {/* Atalhos rápidos */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">Criar novo planejamento</h2>
              <InfoTooltip
                title="Fluxo do Professor"
                content="Selecione o tipo de documento para abrir o modelo oficial com pré-preenchimento do Currículo Priorizado e datas da Grade."
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => createNewDocument('plano_ensino')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 text-xs font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Plano de Ensino
              </button>
              <button
                type="button"
                onClick={() => createNewDocument('plano_aula_quinzenal')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-800 text-xs font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Plano Quinzenal
              </button>
            </div>
          </div>

          {/* Aulas Atribuídas analisadas de Grade Curricular & Calendário Letivo > Equipe */}
          {myTeamAnalysis.assignments.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900">
                    Suas Aulas Atribuídas ({myTeamAnalysis.assignments.length})
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sincronizado de Grade Curricular &amp; Calendário Letivo &gt; Equipe
                    {myTeamAnalysis.areas.length > 0 ? ` · Área ${myTeamAnalysis.areas.join(', ')}` : ''}
                    {myTeamAnalysis.matchingCurricula.length > 0
                      ? ` · ${myTeamAnalysis.matchingCurricula.length} guia(s) curricular(es) compatível(is)`
                      : ''}
                  </p>
                </div>
              </div>

              <div className="divide-y divide-slate-100">
                {myTeamAnalysis.assignments.map(a => {
                  const matchedGuidesCount = curricula.filter(
                    c => isSameDiscipline(c.componenteCurricular, a.discipline) && isSameSeries(c.anoSerie, a.anoSerie)
                  ).length;
                  return (
                    <div
                      key={a.key}
                      className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900">
                          {a.discipline} · {a.className}
                        </div>
                        <div className="text-xs text-slate-500 tabular-nums">
                          {a.anoSerie}
                          {a.weeklyLessons ? ` · ${a.weeklyLessons} aula(s)/semana` : ''}
                          {' · '}
                          {matchedGuidesCount > 0
                            ? `${matchedGuidesCount} guia(s) do Currículo Priorizado pronto(s)`
                            : 'Sem guia publicado para esta série'}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            createNewDocument('plano_ensino', {
                              turmaNome: a.className,
                              anoSerie: a.anoSerie,
                              componenteCurricular: a.discipline,
                            })
                          }
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50 text-xs font-semibold text-slate-700 hover:text-indigo-700 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          Plano de Ensino
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            createNewDocument('plano_aula_quinzenal', {
                              turmaNome: a.className,
                              anoSerie: a.anoSerie,
                              componenteCurricular: a.discipline,
                            })
                          }
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-teal-300 hover:bg-teal-50 text-xs font-semibold text-slate-700 hover:text-teal-700 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          Plano Quinzenal
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Checklist de entregas */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Checklist de Entregas Previstas ({myCompliance.items.length})
              </h3>
            </div>

            {myCompliance.items.length === 0 ? (
              <div className="p-8 text-center space-y-2.5">
                <CheckCircle2 className="w-7 h-7 text-slate-300 mx-auto" />
                <p className="text-sm font-semibold text-slate-700">Nenhum prazo pendente.</p>
                <button
                  type="button"
                  onClick={() => createNewDocument('plano_ensino')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Novo Plano
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {myCompliance.items.map(it => (
                  <div
                    key={it.id}
                    className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-slate-900">{it.deadline.titulo}</span>
                        {renderStateBadge(it)}
                      </div>
                      <p className="text-xs text-slate-500">
                        {it.discipline} · {it.className}
                        {!isTeacher ? ` · Prof. ${it.teacherName}` : ''} · Prazo: <strong className="tabular-nums">{formatIsoDateBr(it.deadline.dataLimiteEntrega)}</strong>
                      </p>
                      {it.document?.comentarioCoordenacao && it.state === 'ajuste_solicitado' && (
                        <p className="text-xs text-amber-800 flex items-center gap-1 pt-0.5">
                          <MessageSquareWarning className="w-3.5 h-3.5 shrink-0" />
                          <span>{it.document.comentarioCoordenacao}</span>
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => handleOpenComplianceItem(it)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold cursor-pointer shrink-0"
                    >
                      {it.document ? 'Abrir' : 'Elaborar'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'plano_ensino' ? (
        renderDocumentList('plano_ensino')
      ) : activeTab === 'plano_aula_quinzenal' ? (
        renderDocumentList('plano_aula_quinzenal')
      ) : activeTab === 'coordenacao' && isCoordinator ? (
        /* =================================================================== */
        /* ABA 5: COORDENAÇÃO & PRAZOS + ALERTAS AUTOMÁTICOS DE ATRASO         */
        /* =================================================================== */
        <div className="space-y-5">
          {coordMsg && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl px-4 py-3 text-xs font-medium flex items-center justify-between">
              <span>{coordMsg}</span>
              <button type="button" onClick={() => setCoordMsg(null)} className="text-emerald-700 font-bold cursor-pointer">
                Fechar
              </button>
            </div>
          )}

          {/* KPIs da Coordenação */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-xl border border-rose-200/80 p-4">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-rose-600">
                <AlertTriangle className="w-3.5 h-3.5" /> Entregas em Atraso
              </div>
              <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{coordCompliance.overdueCount}</p>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {coordCompliance.overdueTeachersCount} professor(es) com pendência
              </p>
            </div>

            <div className="bg-white rounded-xl border border-indigo-200/80 p-4">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-indigo-600">
                <Clock className="w-3.5 h-3.5" /> Aguardando Validação
              </div>
              <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{coordCompliance.awaitingReviewCount}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">Enviados pelos docentes</p>
            </div>

            <div className="bg-white rounded-xl border border-amber-200/80 p-4">
              <span className="text-[11px] font-bold uppercase tracking-wide text-amber-700">Ajustes / Vencem em 3d</span>
              <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                {coordCompliance.adjustmentRequestedCount + coordCompliance.dueSoonCount}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Acompanhamento preventivo</p>
            </div>

            <div className="bg-white rounded-xl border border-emerald-200/80 p-4">
              <span className="text-[11px] font-bold uppercase tracking-wide text-emerald-700">Validados</span>
              <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">{coordCompliance.validatedCount}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">Aprovados pela Coordenação</p>
            </div>
          </div>

          {/* Painel de Acompanhamento & Alertas */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900">
                  Acompanhamento de Entregas por Professor ({filteredCoordItems.length})
                </h2>
                <InfoTooltip
                  title="Monitoramento Automático"
                  content="Cruza automaticamente as turmas e disciplinas atribuídas na Grade com os prazos cadastrados abaixo. Quando um prazo vence sem envio, o alerta aparece aqui e no sino da barra superior."
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={coordSearch}
                    onChange={e => setCoordSearch(e.target.value)}
                    placeholder="Filtrar professor, disciplina..."
                    className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 w-52"
                  />
                </div>
                <select
                  value={coordFilterState}
                  onChange={e => setCoordFilterState(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700"
                >
                  <option value="attention">Requerem atenção ({coordAttentionCount + coordCompliance.adjustmentRequestedCount})</option>
                  <option value="atrasado">Somente Atrasados ({coordCompliance.overdueCount})</option>
                  <option value="aguardando_validacao">Aguardando Validação ({coordCompliance.awaitingReviewCount})</option>
                  <option value="validado">Validados ({coordCompliance.validatedCount})</option>
                  <option value="all">Todas as entregas ({coordCompliance.items.length})</option>
                </select>
              </div>
            </div>

            {filteredCoordItems.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                {deadlines.length === 0
                  ? 'Cadastre ou gere os prazos do bimestre abaixo para ativar o radar de atrasos.'
                  : 'Nenhum item encontrado para o filtro selecionado.'}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
                {filteredCoordItems.map(it => (
                  <div key={it.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-slate-900">{it.teacherName}</span>
                        {renderStateBadge(it)}
                      </div>
                      <p className="text-xs text-slate-500">
                        {it.deadline.titulo} · {it.discipline} · {it.className} · Limite: <strong className="tabular-nums">{formatIsoDateBr(it.deadline.dataLimiteEntrega)}</strong>
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {it.document ? (
                        <button
                          type="button"
                          onClick={() => handleOpenComplianceItem(it)}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                        >
                          Revisar
                        </button>
                      ) : (
                        <span className="text-xs font-semibold text-rose-600">Não iniciado</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Gestão de Prazos */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">Prazos de Entrega</h3>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={deadlineBim}
                  onChange={e => setDeadlineBim(e.target.value as BimesterId)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-800 bg-white"
                >
                  {(['1B', '2B', '3B', '4B'] as BimesterId[]).map(b => (
                    <option key={b} value={b}>{BIMESTER_LABELS[b]}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleAutoGenerateBimesterDeadlines}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Gerar Prazos ({BIMESTER_LABELS[deadlineBim]})
                </button>
              </div>
            </div>

            {/* Form novo prazo avulso */}
            <form onSubmit={handleAddDeadline} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 bg-slate-50 rounded-xl p-3 border border-slate-200/80">
              <select
                value={deadlineType}
                onChange={e => setDeadlineType(e.target.value as PlanningDocType)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800"
              >
                <option value="plano_ensino">Plano de Ensino</option>
                <option value="plano_aula_quinzenal">Plano Quinzenal</option>
              </select>

              <input
                type="text"
                value={deadlineTitle}
                onChange={e => setDeadlineTitle(e.target.value)}
                placeholder="Título (ex: 1ª Quinzena)"
                className="lg:col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
              />

              {deadlineType === 'plano_aula_quinzenal' ? (
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={deadlineQuinzena}
                  onChange={e => setDeadlineQuinzena(Number(e.target.value) || 1)}
                  placeholder="Nº Quinzena"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                />
              ) : (
                <input
                  type="date"
                  value={deadlineStart}
                  onChange={e => setDeadlineStart(e.target.value)}
                  title="Início (opcional)"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                />
              )}

              <input
                type="date"
                required
                value={deadlineDue}
                onChange={e => setDeadlineDue(e.target.value)}
                title="Data limite"
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-900"
              />

              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Adicionar
              </button>
            </form>

            {/* Lista de prazos cadastrados */}
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {deadlines.length === 0 ? (
                <p className="p-4 text-xs text-slate-500 text-center">
                  Nenhum prazo configurado.
                </p>
              ) : (
                [...deadlines]
                  .sort((a, b) => a.dataLimiteEntrega.localeCompare(b.dataLimiteEntrega))
                  .map(dl => (
                    <div key={dl.id} className="px-4 py-2.5 flex items-center justify-between gap-3 bg-white hover:bg-slate-50/70">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900">{dl.titulo}</p>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {PLANNING_DOC_TYPE_LABELS[dl.tipoDocumento]} · {BIMESTER_LABELS[dl.bimestre]} · Entrega até{' '}
                          <strong className="text-slate-700">{formatIsoDateBr(dl.dataLimiteEntrega)}</strong>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => planningFirestoreService.deleteDeadline(schoolId, dl.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        title="Remover prazo"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default PlanningModule;
