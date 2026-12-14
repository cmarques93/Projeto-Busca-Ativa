import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ShieldAlert,
  Home,
  PhoneCall,
  Users,
  CheckCircle2,
  FileBadge,
  Sparkles,
  Plus,
  ChevronRight,
  Clock,
  Calendar,
  AlertOctagon,
  Info,
  HelpCircle,
  HeartHandshake,
  Trash2,
  RefreshCw,
  Phone,
  Smartphone,
  AlertTriangle,
  Scale,
  ShieldCheck,
  Lock,
  UserPlus,
  Search,
  X,
  FileText,
  FileSignature,
  ArrowRight,
  Kanban,
  List,
  PhoneOff,
  BellRing,
  Download,
  MoreHorizontal
} from 'lucide-react';
import {
  InterventionCase,
  InterventionStage,
  ParentAlert,
  SchoolClass,
  Student,
  UserSession,
} from '../types';
import { InfoTooltip } from './InfoTooltip';
import { getStudentPhones } from '../utils/phoneUtils';
import { isStudentInClass } from './RealTimeAttendance';
import { registrarAuditoria } from '../lib/auditService';
import {
  hasVerifiedConfidentialAccess,
  isConselhoTutelarCase,
  needsGoogleElevationForConfidentialData,
} from '../lib/lgpdPolicy';
import { storageService } from '../data/storageService';
import { calculateCalendarAttendanceRate } from '../utils/calendarUtils';
import { carregarOcorrenciasSeguro } from '../lib/sheetsSyncService';
import {
  evaluateInterventionSla,
  generateOfficialGuardianSummonsPdf,
  generateTutelaryCouncilReferralPdf,
} from '../utils/buscaAtivaPdf';
import { useAcademicYear } from '../contexts/AcademicYearContext';

interface InterventionsManagerProps {
  cases: InterventionCase[];
  students?: Student[];
  classes?: SchoolClass[];
  alerts?: ParentAlert[];
  currentUser?: UserSession;
  onAddAction: (
    caseId: string,
    action: { action: string; author: string; notes: string; result: string; advanceStageTo?: InterventionStage }
  ) => Promise<void>;
  onCreateCase?: (caseData: Partial<InterventionCase>) => Promise<void>;
  onAutoGenerateCasesFromRiskStudents?: () => Promise<number>;
  onOpenStudentDetail: (studentId: string) => void;
  onGenerateAIPlan: (caseItem: InterventionCase) => Promise<void>;
  isGeneratingAI: boolean;
  aiPlanResult: { caseId: string; plan: any } | null;
  aiQuotaStatus?: any;
  onRefresh: () => void;
  onDeleteAllOpenCases: () => Promise<void>;
  onVerifyGoogleSession?: () => Promise<boolean>;
}

const STAGE_CONFIG: Record<
  InterventionStage,
  {
    step: number;
    shortLabel: string;
    label: string;
    color: string;
    badgeBg: string;
    badgeText: string;
    icon: React.ReactNode;
  }
> = {
  alerta_inicial: {
    step: 1,
    shortLabel: '1. Alerta Pendente',
    label: '1. Alerta Pendente',
    color: 'border-amber-300',
    badgeBg: 'bg-amber-100',
    badgeText: 'text-amber-800',
    icon: <Clock className="w-4 h-4 text-amber-600" />,
  },
  contato_telefonico_whatsapp: {
    step: 2,
    shortLabel: '2. Contato Tel./WhatsApp',
    label: '2. Contato Telefônico/WhatsApp',
    color: 'border-sky-300',
    badgeBg: 'bg-sky-100',
    badgeText: 'text-sky-800',
    icon: <PhoneCall className="w-4 h-4 text-sky-600" />,
  },
  reuniao_pais: {
    step: 3,
    shortLabel: '3. Convocação / Reunião',
    label: '3. Convocação / Reunião Presencial',
    color: 'border-indigo-300',
    badgeBg: 'bg-indigo-100',
    badgeText: 'text-indigo-800',
    icon: <Users className="w-4 h-4 text-indigo-600" />,
  },
  encaminhado_cras_conselho: {
    step: 4,
    shortLabel: '4. Conselho Tutelar / Rede',
    label: '4. Encaminhado ao Conselho Tutelar / Rede',
    color: 'border-rose-300',
    badgeBg: 'bg-rose-100',
    badgeText: 'text-rose-800',
    icon: <Scale className="w-4 h-4 text-rose-600" />,
  },
  reintegrado: {
    step: 5,
    shortLabel: '5. Reintegrado',
    label: '5. Reintegrado',
    color: 'border-emerald-300',
    badgeBg: 'bg-emerald-100',
    badgeText: 'text-emerald-800',
    icon: <CheckCircle2 className="w-4 h-4 text-emerald-600" />,
  },
  encerrado: {
    step: 5,
    shortLabel: '5. Reintegrado / Concluído',
    label: '5. Caso Concluído',
    color: 'border-slate-300',
    badgeBg: 'bg-slate-100',
    badgeText: 'text-slate-800',
    icon: <FileBadge className="w-4 h-4 text-slate-600" />,
  },
};

const FUNNEL_STAGES: {
  key: InterventionStage;
  step: number;
  title: string;
  compactTitle: string;
  accentBg: string;
  accentBorder: string;
  accentText: string;
}[] = [
  {
    key: 'alerta_inicial',
    step: 1,
    title: 'Alerta Pendente',
    compactTitle: '1. Alerta Pendente',
    accentBg: 'bg-amber-50',
    accentBorder: 'border-amber-200',
    accentText: 'text-amber-800',
  },
  {
    key: 'contato_telefonico_whatsapp',
    step: 2,
    title: 'Contato Telefônico/WhatsApp',
    compactTitle: '2. Contato Tel./WhatsApp',
    accentBg: 'bg-sky-50',
    accentBorder: 'border-sky-200',
    accentText: 'text-sky-800',
  },
  {
    key: 'reuniao_pais',
    step: 3,
    title: 'Convocação / Reunião Presencial',
    compactTitle: '3. Convocação / Reunião',
    accentBg: 'bg-indigo-50',
    accentBorder: 'border-indigo-200',
    accentText: 'text-indigo-800',
  },
  {
    key: 'encaminhado_cras_conselho',
    step: 4,
    title: 'Encaminhado ao Conselho Tutelar / Rede',
    compactTitle: '4. Conselho Tutelar / Rede',
    accentBg: 'bg-rose-50',
    accentBorder: 'border-rose-200',
    accentText: 'text-rose-800',
  },
  {
    key: 'reintegrado',
    step: 5,
    title: 'Reintegrado',
    compactTitle: '5. Reintegrado',
    accentBg: 'bg-emerald-50',
    accentBorder: 'border-emerald-200',
    accentText: 'text-emerald-800',
  },
];

function getDefaultNextWeekdayISO(): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + 1);
  if (dt.getDay() === 6) dt.setDate(dt.getDate() + 2);
  if (dt.getDay() === 0) dt.setDate(dt.getDate() + 1);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const InterventionsManager: React.FC<InterventionsManagerProps> = ({
  cases,
  students = [],
  classes = [],
  alerts,
  currentUser,
  onAddAction,
  onCreateCase,
  onAutoGenerateCasesFromRiskStudents,
  onOpenStudentDetail,
  onGenerateAIPlan,
  isGeneratingAI,
  aiPlanResult,
  aiQuotaStatus,
  onRefresh,
  onDeleteAllOpenCases,
  onVerifyGoogleSession,
}) => {
  const { activeYear, isArchived } = useAcademicYear();
  const canViewConfidential = hasVerifiedConfidentialAccess(currentUser);
  const needsGoogleElevation = needsGoogleElevationForConfidentialData(currentUser);
  const [verifyingGoogle, setVerifyingGoogle] = useState(false);
  const auditedCasesRef = useRef<Set<string>>(new Set());

  const [copiedMessage, setCopiedMessage] = useState(false);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(cases[0]?.id || null);
  const [filterStage, setFilterStage] = useState<string>('todos');
  const [viewMode, setViewMode] = useState<'split' | 'funnel'>('split');
  const [isAddingAction, setIsAddingAction] = useState(false);
  const [showMoreActions, setShowMoreActions] = useState(false);
  const [isDeletingConfirmOpen, setIsDeletingConfirmOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Estado dos Geradores de PDF Oficiais (1 Clique) e Ações Rápidas de Funil/SLA
  const [showSummonsForm, setShowSummonsForm] = useState(false);
  const [summonsDate, setSummonsDate] = useState<string>(() => getDefaultNextWeekdayISO());
  const [summonsTime, setSummonsTime] = useState<string>('09:00');
  const [summonsLocation, setSummonsLocation] = useState<string>('Sala da Coordenação Pedagógica / Direção Escolar');
  const [summonsNote, setSummonsNote] = useState<string>('');
  const [logSummonsInCase, setLogSummonsInCase] = useState<boolean>(true);
  const [generatingOficio, setGeneratingOficio] = useState<boolean>(false);
  const [escalatingCaseId, setEscalatingCaseId] = useState<string | null>(null);
  const [reintegratingCaseId, setReintegratingCaseId] = useState<string | null>(null);

  // Modal Novo Caso State (com filtro por Turma primeiro -> Estudante + Medida Legal)
  const [isNewCaseModalOpen, setIsNewCaseModalOpen] = useState(false);
  const [selectedClassForNewCase, setSelectedClassForNewCase] = useState<string>('');
  const [selectedStudentForNewCase, setSelectedStudentForNewCase] = useState<string>('');
  const [newCaseLegalMeasure, setNewCaseLegalMeasure] = useState<string>('Conselho Tutelar (FICAI / Ofício Formal)');
  const [newCasePriority, setNewCasePriority] = useState<'urgente_conselho' | 'alta' | 'media'>('urgente_conselho');
  const [newCaseStage, setNewCaseStage] = useState<InterventionStage>('encaminhado_cras_conselho');
  const [newCaseReason, setNewCaseReason] = useState<string>('');
  const [newCasePedagogue, setNewCasePedagogue] = useState<string>(currentUser?.name || 'Coordenação Pedagógica / Gestão');
  const [studentSearchTerm, setStudentSearchTerm] = useState('');
  const [isSubmittingNewCase, setIsSubmittingNewCase] = useState(false);
  const [isAutoSyncing, setIsAutoSyncing] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  // Filtro por turma (e busca rápida) na tabela de Diagnóstico de Estudantes
  const [diagnosticClassFilter, setDiagnosticClassFilter] = useState<string>('todas');
  const [diagnosticSearch, setDiagnosticSearch] = useState<string>('');

  // New action form state
  const [actionTitle, setActionTitle] = useState('Encaminhamento ao Conselho Tutelar (FICAI / Ofício)');
  const [actionAuthor, setActionAuthor] = useState(currentUser?.name || 'Coordenação Pedagógica / Gestão');
  const [actionNotes, setActionNotes] = useState('');
  const [actionResult, setActionResult] = useState('Ofício/encaminhamento protocolado junto à rede de proteção.');
  const [advanceToStage, setAdvanceToStage] = useState<InterventionStage | ''>('');
  const [submittingAction, setSubmittingAction] = useState(false);

  const resolvedAlerts = useMemo(
    () => (alerts && alerts.length > 0 ? alerts : storageService.getAlerts(undefined, activeYear)),
    [alerts, activeYear]
  );
  const schoolCalendar = useMemo(
    () => storageService.getSchoolCalendar(undefined, activeYear),
    [cases.length, activeYear]
  );

  const studentsById = useMemo(() => {
    const map = new Map<string, Student>();
    students.forEach(s => map.set(s.id, s));
    return map;
  }, [students]);

  // Mapa de SLA (dias letivos/úteis parados no estágio atual) por caso
  const slaByCaseId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof evaluateInterventionSla>>();
    cases.forEach(c => {
      map.set(
        c.id,
        evaluateInterventionSla({
          caseItem: c,
          alerts: resolvedAlerts,
          calendar: schoolCalendar,
        })
      );
    });
    return map;
  }, [cases, resolvedAlerts, schoolCalendar]);

  const overdueContactCases = useMemo(
    () => cases.filter(c => slaByCaseId.get(c.id)?.isContactOverdue),
    [cases, slaByCaseId]
  );

  const activeCases = cases.filter(c => c.stage !== 'reintegrado' && c.stage !== 'encerrado');
  const resolvedCases = cases.filter(c => c.stage === 'reintegrado' || c.stage === 'encerrado');

  const filteredCases = cases.filter(c => {
    if (filterStage === 'todos') return true;
    if (filterStage === 'ativos') return c.stage !== 'reintegrado' && c.stage !== 'encerrado';
    if (filterStage === 'resolvidos' || filterStage === 'reintegrado') {
      return c.stage === 'reintegrado' || c.stage === 'encerrado';
    }
    if (filterStage === 'sla_atrasado') return Boolean(slaByCaseId.get(c.id)?.isContactOverdue);
    return c.stage === filterStage;
  });

  const selectedCase = cases.find(c => c.id === selectedCaseId) || filteredCases[0] || cases[0];
  const selectedStudent = selectedCase ? studentsById.get(selectedCase.studentId) || null : null;
  const selectedSla = selectedCase ? slaByCaseId.get(selectedCase.id) || null : null;
  const selectedCaseIsConselho = isConselhoTutelarCase(selectedCase);

  const handleQuickEscalateToSummons = async (targetCase: InterventionCase) => {
    setEscalatingCaseId(targetCase.id);
    try {
      const sla = slaByCaseId.get(targetCase.id);
      await onAddAction(targetCase.id, {
        action: 'Escalonamento de SLA — Convocação Presencial',
        author: currentUser?.name || 'AOE / Coordenação PAAC',
        notes: `Caso escalonado automaticamente após ${sla?.daysInStage ?? 5} dia(s) letivo(s) sem retorno familiar na etapa de Contato Telefônico/WhatsApp.`,
        result: 'Avançado para Convocação / Reunião Presencial com responsável.',
        advanceStageTo: 'reuniao_pais',
      });
      void registrarAuditoria(
        'ESCALONOU_SLA_CONVOCACAO',
        'busca_ativa',
        targetCase.id,
        `Escalonou o caso de ${targetCase.studentName} (${targetCase.className}) para Convocação Presencial após ${sla?.daysInStage ?? 5} dias letivos sem retorno.`
      );
      setSelectedCaseId(targetCase.id);
      setViewMode('split');
      setShowSummonsForm(true);
      setFeedbackMsg(
        `Caso de ${targetCase.studentName} escalonado para Convocação Presencial. Você já pode emitir a Convocação Oficial em PDF abaixo.`
      );
      setTimeout(() => setFeedbackMsg(null), 6000);
    } finally {
      setEscalatingCaseId(null);
    }
  };

  const handleQuickReintegrate = async (targetCase: InterventionCase) => {
    setReintegratingCaseId(targetCase.id);
    try {
      const st = studentsById.get(targetCase.studentId);
      const tutorName =
        st?.tutor && st.tutor.trim() && !['sem tutor', 'não atribuído', 'nao atribuido', 'n/a', '-'].includes(st.tutor.trim().toLowerCase())
          ? st.tutor.trim()
          : '';
      await onAddAction(targetCase.id, {
        action: 'Reintegração Escolar Confirmada',
        author: currentUser?.name || 'AOE / Gestão PAAC',
        notes: tutorName
          ? `Estudante retornou regularmente às aulas. Notificação automática enviada ao(à) Professor(a) Tutor(a) PEI ${tutorName} para conversa de acolhimento no retorno.`
          : 'Estudante retornou regularmente às aulas. Caso concluído com reintegração confirmada.',
        result: 'Estudante reintegrado às atividades escolares.',
        advanceStageTo: 'reintegrado',
      });
      setFeedbackMsg(
        tutorName
          ? `${targetCase.studentName} marcado como Reintegrado! Notificação automática de acolhimento enviada ao(à) Tutor(a) PEI ${tutorName}.`
          : `${targetCase.studentName} marcado como Reintegrado com sucesso!`
      );
      setTimeout(() => setFeedbackMsg(null), 6500);
    } finally {
      setReintegratingCaseId(null);
    }
  };

  const handleDownloadGuardianSummonsPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCase) return;
    const school = storageService.getActiveSchool();
    generateOfficialGuardianSummonsPdf({
      school,
      caseItem: selectedCase,
      student: selectedStudent,
      currentUser,
      meetingDate: summonsDate,
      meetingTime: summonsTime,
      meetingLocation: summonsLocation,
      customNote: summonsNote,
    });
    void registrarAuditoria(
      'EXPORTOU_PDF',
      'busca_ativa',
      selectedCase.id,
      `Gerou PDF da Convocação Oficial de Responsável com canhoto para ${selectedCase.studentName} (${selectedCase.className}) — reunião em ${summonsDate} às ${summonsTime}.`
    );

    if (logSummonsInCase) {
      const shouldAdvance =
        selectedCase.stage === 'alerta_inicial' || selectedCase.stage === 'contato_telefonico_whatsapp';
      await onAddAction(selectedCase.id, {
        action: 'Emissão de Convocação Oficial de Responsável (PDF)',
        author: currentUser?.name || 'AOE / Gestão PAAC',
        notes: `Convocação formal emitida para comparecimento em ${summonsDate.split('-').reverse().join('/')} às ${summonsTime} (${summonsLocation}).${summonsNote.trim() ? ` Obs: ${summonsNote.trim()}` : ''}`,
        result: 'Documento oficial com canhoto destacável gerado para entrega ao responsável.',
        advanceStageTo: shouldAdvance ? 'reuniao_pais' : undefined,
      });
    }

    setShowSummonsForm(false);
    setSummonsNote('');
    setFeedbackMsg(`PDF "Convocação Oficial de Responsável" de ${selectedCase.studentName} baixado com sucesso!`);
    setTimeout(() => setFeedbackMsg(null), 5000);
  };

  const handleDownloadTutelaryCouncilPdf = async () => {
    if (!selectedCase) return;
    if (selectedCaseIsConselho && !canViewConfidential) return;

    setGeneratingOficio(true);
    try {
      const school = storageService.getActiveSchool();
      const totalAbs = selectedStudent?.totalAbsences ?? 0;
      const calc = calculateCalendarAttendanceRate(totalAbs, schoolCalendar);
      const attendanceStats = {
        attendanceRate: selectedStudent?.attendanceRate ?? calc.attendanceRate,
        totalAbsences: totalAbs,
        consecutiveAbsences: selectedStudent?.consecutiveAbsences ?? 0,
        effectiveSchoolDays: calc.effectiveSchoolDays,
      };

      // Coleta opcional de tratativas familiares registradas no módulo de Ocorrências (compatível com Modo Simulação)
      let tratativas: { data: string; tratativa: string; mediador?: string }[] = [];
      try {
        const ocRes = await carregarOcorrenciasSeguro(classes, students);
        const registros = ocRes?.data?.registros;
        if (Array.isArray(registros)) {
          const normName = (selectedStudent?.name || selectedCase.studentName || '').trim().toLowerCase();
          const normRa = (selectedStudent?.ra || '').trim().toLowerCase();
          registros.forEach((reg: any) => {
            const regName = String(reg.aluno || reg.estudante || reg.studentName || '').trim().toLowerCase();
            const regRa = String(reg.ra || '').trim().toLowerCase();
            const match =
              (reg.studentId && reg.studentId === selectedCase.studentId) ||
              (normRa && regRa && normRa === regRa) ||
              (normName && regName && normName === regName);
            if (!match) return;
            if (Array.isArray(reg.tratativasFamilia)) {
              reg.tratativasFamilia.forEach((t: any) => {
                if (t?.tratativa || t?.descricao || t?.relato) {
                  tratativas.push({
                    data: t.data || reg.data || '',
                    tratativa: String(t.tratativa || t.descricao || t.relato),
                    mediador: t.mediador || t.responsavel || reg.responsavel || 'Gestão/AOE',
                  });
                }
              });
            } else if (reg.tratativa && String(reg.tratativa).trim()) {
              tratativas.push({
                data: reg.data || '',
                tratativa: String(reg.tratativa),
                mediador: reg.responsavel || reg.professor || 'Gestão Escolar',
              });
            }
          });
        }
      } catch {
        // Silencioso: nunca bloqueia a geração do PDF oficial caso ocorrências esteja indisponível
      }

      generateTutelaryCouncilReferralPdf({
        school,
        caseItem: selectedCase,
        student: selectedStudent,
        alerts: resolvedAlerts,
        currentUser,
        attendanceStats,
        tratativas,
      });

      void registrarAuditoria(
        'EXPORTOU_PDF',
        'busca_ativa',
        selectedCase.id,
        `Gerou PDF do Ofício de Encaminhamento ao Conselho Tutelar para ${selectedCase.studentName} (${selectedCase.className}) com histórico cronológico de tentativas.`
      );

      setFeedbackMsg(`PDF "Ofício ao Conselho Tutelar" de ${selectedCase.studentName} gerado com histórico cronológico completo!`);
      setTimeout(() => setFeedbackMsg(null), 5500);
    } finally {
      setGeneratingOficio(false);
    }
  };

  useEffect(() => {
    if (!selectedCase || !canViewConfidential || !selectedCaseIsConselho) return;
    if (auditedCasesRef.current.has(selectedCase.id)) return;
    auditedCasesRef.current.add(selectedCase.id);
    void registrarAuditoria(
      'VISUALIZOU_CONSELHO_TUTELAR',
      'busca_ativa',
      selectedCase.id,
      `Visualizou detalhes de encaminhamento/medida legal (${selectedCase.stage}) para ${selectedCase.studentName} (${selectedCase.className}).`
    );
  }, [selectedCase, canViewConfidential, selectedCaseIsConselho]);

  const handleConfirmGoogleSession = async () => {
    if (!onVerifyGoogleSession) return;
    setVerifyingGoogle(true);
    try {
      await onVerifyGoogleSession();
    } finally {
      setVerifyingGoogle(false);
    }
  };

  // Lista de turmas disponíveis para o filtro do modal Novo Caso (usa classes oficiais ou deriva dos estudantes)
  const availableClassesForFilter: SchoolClass[] = React.useMemo(() => {
    if (classes && classes.length > 0) {
      return [...classes].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    }
    const map = new Map<string, SchoolClass>();
    students.forEach(s => {
      const cid = s.classId || s.className;
      if (cid && !map.has(cid)) {
        map.set(cid, {
          id: cid,
          name: s.className || cid,
          grade: '',
          shift: 'Manhã',
          totalStudents: 0,
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [classes, students]);

  const handleOpenNewCaseModal = () => {
    setSelectedClassForNewCase('');
    setSelectedStudentForNewCase('');
    setNewCaseLegalMeasure('Conselho Tutelar (FICAI / Ofício Formal)');
    setNewCaseReason('');
    setNewCasePriority('urgente_conselho');
    setNewCaseStage('encaminhado_cras_conselho');
    setStudentSearchTerm('');
    setIsNewCaseModalOpen(true);
  };

  const handleAutoSyncRiskCases = async () => {
    if (!onAutoGenerateCasesFromRiskStudents) return;
    setIsAutoSyncing(true);
    try {
      const generatedCount = await onAutoGenerateCasesFromRiskStudents();
      if (generatedCount > 0) {
        setFeedbackMsg(`${generatedCount} caso(s) de Busca Ativa instaurado(s) com sucesso para os estudantes em risco.`);
      } else {
        setFeedbackMsg('Todos os estudantes em risco já possuem casos instaurados na plataforma.');
      }
      setTimeout(() => setFeedbackMsg(null), 5000);
    } catch (e) {
      console.error('Erro ao sincronizar casos:', e);
      setFeedbackMsg('Erro ao sincronizar casos de risco.');
      setTimeout(() => setFeedbackMsg(null), 4000);
    } finally {
      setIsAutoSyncing(false);
    }
  };

  const handleSaveNewCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived || !selectedStudentForNewCase || !onCreateCase) return;

    const studentObj = students.find(s => s.id === selectedStudentForNewCase);
    if (!studentObj) return;

    setIsSubmittingNewCase(true);
    try {
      const measurePrefix = newCaseLegalMeasure ? `[${newCaseLegalMeasure}] ` : '';
      const baseReason =
        newCaseReason.trim() ||
        `Acionamento de medidas legais por infrequência escolar. Estudante com ${studentObj.consecutiveAbsences || 0} faltas consecutivas e frequência de ${studentObj.attendanceRate || 0}%.`;
      const finalReason = baseReason.startsWith('[') ? baseReason : `${measurePrefix}${baseReason}`;

      await onCreateCase({
        studentId: studentObj.id,
        studentName: studentObj.name,
        classId: studentObj.classId,
        className: studentObj.className,
        guardianName: studentObj.guardianName,
        guardianPhone: studentObj.guardianPhone,
        priority: newCasePriority,
        stage: newCaseStage,
        assignedPedagogue: newCasePedagogue || currentUser?.name || 'Coordenação Pedagógica / Gestão',
        reason: finalReason,
      });

      void registrarAuditoria(
        'EDITOU_CONSELHO_TUTELAR',
        'busca_ativa',
        studentObj.id,
        `Instaurou caso de Busca Ativa / Medida Legal (${newCaseStage}) para ${studentObj.name} (${studentObj.className}): ${newCaseLegalMeasure}.`
      );

      setIsNewCaseModalOpen(false);
      setFeedbackMsg(`Caso de Busca Ativa (medida legal) para "${studentObj.name}" instaurado com sucesso!`);
      setTimeout(() => setFeedbackMsg(null), 5000);
    } catch (err) {
      console.error('Erro ao criar caso:', err);
      setFeedbackMsg('Erro ao criar caso de Busca Ativa. Tente novamente.');
      setTimeout(() => setFeedbackMsg(null), 5000);
    } finally {
      setIsSubmittingNewCase(false);
    }
  };

  const handleSaveAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived || !selectedCase) return;

    setSubmittingAction(true);
    try {
      await onAddAction(selectedCase.id, {
        action: actionTitle,
        author: actionAuthor,
        notes: actionNotes || 'Registro pedagógico adicionado.',
        result: actionResult,
        advanceStageTo: advanceToStage ? (advanceToStage as InterventionStage) : undefined,
      });
      void registrarAuditoria(
        'EDITOU_CONSELHO_TUTELAR',
        'busca_ativa',
        selectedCase.id,
        `Registrou intervenção "${actionTitle}" no caso de ${selectedCase.studentName} (${selectedCase.className})${advanceToStage ? ` • nova fase: ${advanceToStage}` : ''}.`
      );
      setIsAddingAction(false);
      setActionNotes('');
      setAdvanceToStage('');
    } finally {
      setSubmittingAction(false);
    }
  };

  const selectedClassObjForModal =
    selectedClassForNewCase && selectedClassForNewCase !== 'todas'
      ? availableClassesForFilter.find(c => c.id === selectedClassForNewCase) || null
      : null;

  const filteredStudentOptions = React.useMemo(() => {
    if (!selectedClassForNewCase) return [];
    const q = studentSearchTerm.toLowerCase().trim();
    return students
      .filter(s => {
        const matchClass =
          selectedClassForNewCase === 'todas' ||
          (selectedClassObjForModal
            ? isStudentInClass(s, selectedClassObjForModal)
            : s.classId === selectedClassForNewCase);
        if (!matchClass) return false;
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          (s.ra || '').toLowerCase().includes(q) ||
          (s.className || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [students, selectedClassForNewCase, selectedClassObjForModal, studentSearchTerm]);

  const filteredDiagnosticStudents = React.useMemo(() => {
    const selectedDiagClass =
      diagnosticClassFilter === 'todas'
        ? null
        : availableClassesForFilter.find(c => c.id === diagnosticClassFilter) || null;
    const q = diagnosticSearch.toLowerCase().trim();

    return students
      .filter(st => {
        const matchClass =
          diagnosticClassFilter === 'todas' ||
          (selectedDiagClass ? isStudentInClass(st, selectedDiagClass) : st.classId === diagnosticClassFilter);
        if (!matchClass) return false;
        if (!q) return true;
        return (
          st.name.toLowerCase().includes(q) ||
          (st.ra || '').toLowerCase().includes(q) ||
          (st.className || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [students, diagnosticClassFilter, diagnosticSearch, availableClassesForFilter]);

  return (
    <div className="space-y-6">
      {/* Feedback Toast */}
      {feedbackMsg && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-300 text-emerald-900 font-semibold text-xs rounded-xl shadow-xs flex items-center justify-between animate-fadeIn">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{feedbackMsg}</span>
          </div>
          <button onClick={() => setFeedbackMsg(null)} className="text-emerald-700 hover:text-emerald-900 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-white rounded-xl border border-slate-200 px-4 py-3.5 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">
              Casos de Busca Ativa
            </h2>
            <InfoTooltip
              title="Medidas Legais & Rede Intersetorial"
              content="Registro e acompanhamento de casos em que a gestão escolar aciona medidas legais e órgãos da rede de proteção (Conselho Tutelar / FICAI, CRAS/CREAS, Ministério Público e Vara da Infância)."
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {/* Alternador de Visualização: Lista+Detalhes vs Funil Visual 5 Estágios */}
            {cases.length > 0 && (
              <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => setViewMode('split')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-bold flex items-center gap-1 transition-all cursor-pointer ${
                    viewMode === 'split'
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span>Lista + Dossiê</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('funnel')}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-bold flex items-center gap-1 transition-all cursor-pointer ${
                    viewMode === 'funnel'
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Kanban className="w-3.5 h-3.5" />
                  <span>Funil Visual</span>
                </button>
              </div>
            )}

            {/* Botão Novo Caso */}
            {onCreateCase && !isArchived && (
              <button
                onClick={handleOpenNewCaseModal}
                className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-lg shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Novo Caso</span>
              </button>
            )}

            {/* Menu Mais opções */}
            {!isArchived && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowMoreActions(prev => !prev)}
                className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 font-bold text-xs rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <MoreHorizontal className="w-4 h-4" />
                <span>Mais opções</span>
              </button>

              {showMoreActions && (
                <div className="absolute right-0 mt-1.5 w-52 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-30 text-xs">
                  {onAutoGenerateCasesFromRiskStudents && (
                    <button
                      type="button"
                      disabled={isAutoSyncing}
                      onClick={() => {
                        setShowMoreActions(false);
                        void handleAutoSyncRiskCases();
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-slate-50 text-emerald-800 font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 text-emerald-600 ${isAutoSyncing ? 'animate-spin' : ''}`} />
                      <span>{isAutoSyncing ? 'Sincronizando...' : 'Sincronizar risco'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreActions(false);
                      onRefresh();
                    }}
                    className="w-full px-3 py-2 text-left hover:bg-slate-50 text-slate-700 font-semibold flex items-center gap-2 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                    <span>Atualizar lista</span>
                  </button>
                  {cases.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreActions(false);
                        setIsDeletingConfirmOpen(true);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-rose-50 text-rose-700 font-semibold flex items-center gap-2 cursor-pointer border-t border-slate-100 mt-1 pt-2"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                      <span>Excluir abertos</span>
                    </button>
                  )}
                </div>
              )}
            </div>
            )}

            <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5 text-xs">
              <span className="text-emerald-700 font-medium">Reintegrados:</span>
              <span className="font-extrabold text-emerald-900 ml-1.5 text-sm">{resolvedCases.length}</span>
            </div>
            <div className="bg-rose-50 border border-rose-200 rounded-lg px-3 py-1.5 text-xs">
              <span className="text-rose-700 font-medium">Ativos:</span>
              <span className="font-extrabold text-rose-900 ml-1.5 text-sm">{activeCases.length}</span>
            </div>

            {/* Status da Cota Gratuita / Proteção de Custos */}
            {aiQuotaStatus && (
              <div
                className={`hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                  aiQuotaStatus.isBlockedUntilNextDay
                    ? 'bg-amber-50 border-amber-300 text-amber-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                }`}
                title={
                  aiQuotaStatus.isBlockedUntilNextDay
                    ? aiQuotaStatus.blockedReason || 'Cota excedida: IA bloqueada até amanhã às 00:00 (Custo R$ 0,00 garantido)'
                    : `Cota gratuita hoje: ${aiQuotaStatus.requestsToday}/${aiQuotaStatus.maxFreeRequestsPerDay} requisições. Proteção ativa de custo zero.`
                }
              >
                {aiQuotaStatus.isBlockedUntilNextDay ? (
                  <>
                    <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>IA Bloqueada até 00:00 (Cota Excedida • Custo Zero)</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>Cota Diária Gratuita: {aiQuotaStatus.requestsToday || 0}/{aiQuotaStatus.maxFreeRequestsPerDay || 50}</span>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Delete Confirmation Modal */}
        {isDeletingConfirmOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
            <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl border border-rose-200">
              <h3 className="text-base font-bold text-slate-900 text-center">Confirmar exclusão?</h3>
              <p className="text-xs text-slate-600 text-center mt-2">
                Você tem certeza que deseja excluir todos os {activeCases.length} casos em aberto? Esta ação é irreversível.
              </p>
              <div className="flex items-center justify-center gap-3 mt-6">
                <button
                  onClick={() => setIsDeletingConfirmOpen(false)}
                  className="px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  onClick={async () => {
                    setIsDeleting(true);
                    await onDeleteAllOpenCases();
                    setIsDeleting(false);
                    setIsDeletingConfirmOpen(false);
                  }}
                  disabled={isDeleting}
                  className="px-4 py-2 text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-lg shadow-xs transition-colors cursor-pointer"
                >
                  {isDeleting ? 'Excluindo...' : 'Confirmar Exclusão'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Funil Visual de 5 Estágios com Indicador de SLA */}
        <div className="mt-4 pt-4 border-t border-slate-100 space-y-3">
          <div className="flex flex-col xl:flex-row items-stretch gap-2">
            {FUNNEL_STAGES.map((stage, idx) => {
              const cfg = STAGE_CONFIG[stage.key];
              const count =
                stage.key === 'reintegrado'
                  ? cases.filter(c => c.stage === 'reintegrado' || c.stage === 'encerrado').length
                  : cases.filter(c => c.stage === stage.key).length;
              const isSelectedStage = filterStage === stage.key;
              const hasOverdueHere = stage.key === 'contato_telefonico_whatsapp' && overdueContactCases.length > 0;

              return (
                <React.Fragment key={stage.key}>
                  <button
                    type="button"
                    onClick={() => {
                      setFilterStage(prev => (prev === stage.key ? 'todos' : stage.key));
                    }}
                    className={`flex-1 p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelectedStage
                        ? 'border-indigo-600 bg-indigo-50/70 shadow-xs ring-1 ring-indigo-500'
                        : hasOverdueHere
                        ? 'border-amber-300 bg-amber-50/60 hover:bg-amber-50'
                        : 'border-slate-200 bg-slate-50/70 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`w-5 h-5 rounded-full text-[10px] font-extrabold flex items-center justify-center border ${
                            isSelectedStage
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : `${stage.accentBg} ${stage.accentText} ${stage.accentBorder}`
                          }`}
                        >
                          {stage.step}
                        </span>
                        <span className="p-1 rounded-md bg-white border border-slate-200 shadow-2xs">
                          {cfg.icon}
                        </span>
                      </div>

                      <div className="flex items-center gap-1">
                        {hasOverdueHere && (
                          <span
                            className="text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200"
                            title="Casos parados há mais de 5 dias letivos sem retorno da família"
                          >
                            {overdueContactCases.length} SLA!
                          </span>
                        )}
                        <span className="text-sm font-extrabold text-slate-800">{count}</span>
                      </div>
                    </div>

                    <div className="text-[11px] font-bold text-slate-800 mt-1.5 leading-tight line-clamp-1">
                      {stage.title}
                    </div>
                  </button>

                  {idx < FUNNEL_STAGES.length - 1 && (
                    <div className="hidden xl:flex items-center justify-center text-slate-300 shrink-0">
                      <ArrowRight className="w-4 h-4" />
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>

          {/* Alerta de SLA (> 5 dias letivos parados em Contato sem retorno) */}
          {overdueContactCases.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex items-start sm:items-center gap-2 text-amber-950">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
                <span>
                  <strong>Alerta de Prazo (SLA):</strong>{' '}
                  {overdueContactCases.length === 1
                    ? '1 caso está parado há mais de 5 dias letivos'
                    : `${overdueContactCases.length} casos estão parados há mais de 5 dias letivos`}{' '}
                  em <strong>Contato Telefônico/WhatsApp</strong> sem retorno da família. Recomenda-se escalonar para{' '}
                  <strong>Convocação Presencial</strong>.
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setFilterStage(prev => (prev === 'sla_atrasado' ? 'todos' : 'sla_atrasado'));
                  setViewMode('split');
                }}
                className={`px-3 py-1.5 rounded-lg font-bold text-[11px] shrink-0 transition-colors cursor-pointer ${
                  filterStage === 'sla_atrasado'
                    ? 'bg-rose-600 text-white'
                    : 'bg-amber-600 hover:bg-amber-700 text-white'
                }`}
              >
                {filterStage === 'sla_atrasado' ? 'Mostrar Todos os Casos' : 'Filtrar Casos em Atraso'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      {cases.length === 0 ? (
        /* Informational & Actionable State Container */
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-8 shadow-xs text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-600 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>

            <p className="text-sm font-semibold text-slate-700">
              Nenhum caso de Busca Ativa instaurado.
            </p>

            <div className="flex flex-wrap items-center justify-center gap-3">
              {onCreateCase && (
                <button
                  onClick={handleOpenNewCaseModal}
                  className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl shadow-xs flex items-center gap-2 transition-all cursor-pointer active:scale-98"
                >
                  <Plus className="w-4 h-4" />
                  <span>Novo Caso</span>
                </button>
              )}

              {onAutoGenerateCasesFromRiskStudents && (
                <button
                  onClick={handleAutoSyncRiskCases}
                  disabled={isAutoSyncing}
                  className="px-4 py-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold text-xs rounded-xl shadow-2xs flex items-center gap-2 transition-all cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 text-emerald-600 ${isAutoSyncing ? 'animate-spin' : ''}`} />
                  <span>{isAutoSyncing ? 'Sincronizando...' : 'Sincronizar risco'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Diagnóstico Rápido de Alunos da Escola */}
          {students.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                  <Users className="w-4 h-4 text-indigo-600" />
                  <span>Frequência por Estudante</span>
                </h4>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={diagnosticClassFilter}
                    onChange={e => setDiagnosticClassFilter(e.target.value)}
                    className="text-xs font-semibold text-slate-800 bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden cursor-pointer"
                  >
                    <option value="todas">Todas as Turmas ({students.length})</option>
                    {availableClassesForFilter.map(cls => {
                      const count = students.filter(s => isStudentInClass(s, cls)).length;
                      return (
                        <option key={cls.id} value={cls.id}>
                          {cls.name} ({count} {count === 1 ? 'aluno' : 'alunos'})
                        </option>
                      );
                    })}
                  </select>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={diagnosticSearch}
                      onChange={e => setDiagnosticSearch(e.target.value)}
                      placeholder="Buscar nome ou RA..."
                      className="text-xs pl-8 pr-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-hidden w-44 sm:w-52"
                    />
                  </div>

                  <div className="text-xs text-slate-500 font-medium whitespace-nowrap">
                    Exibindo <strong className="text-slate-800">{diagnosticClassFilter === 'todas' && !diagnosticSearch.trim() ? Math.min(15, filteredDiagnosticStudents.length) : filteredDiagnosticStudents.length}</strong> de <strong className="text-slate-800">{filteredDiagnosticStudents.length}</strong>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                      <th className="py-2.5 px-3">Estudante</th>
                      <th className="py-2.5 px-3">Turma</th>
                      <th className="py-2.5 px-3 text-center">Faltas Totais</th>
                      <th className="py-2.5 px-3 text-center">Faltas Consecutivas</th>
                      <th className="py-2.5 px-3 text-center">Frequência</th>
                      <th className="py-2.5 px-3 text-center">Status / Risco</th>
                      <th className="py-2.5 px-3 text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredDiagnosticStudents.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-400 text-xs">
                          Nenhum estudante encontrado para os filtros selecionados.
                        </td>
                      </tr>
                    ) : (
                      (diagnosticClassFilter === 'todas' && !diagnosticSearch.trim()
                        ? filteredDiagnosticStudents.slice(0, 15)
                        : filteredDiagnosticStudents
                      ).map(st => {
                        const isRisk = st.riskLevel === 'critico' || st.riskLevel === 'alto' || (st.consecutiveAbsences && st.consecutiveAbsences >= 2) || (st.attendanceRate && st.attendanceRate < 80);
                        return (
                          <tr key={st.id} className={`hover:bg-slate-50/80 transition-colors ${isRisk ? 'bg-amber-50/30' : ''}`}>
                            <td className="py-2.5 px-3 font-semibold text-slate-900">
                              {st.name}
                              <div className="text-[10px] text-slate-400 font-normal">RA: {st.ra || 'Não informado'}</div>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600">{st.className}</td>
                            <td className="py-2.5 px-3 text-center font-bold text-slate-800">{st.totalAbsences || 0}</td>
                            <td className="py-2.5 px-3 text-center font-bold text-amber-700">{st.consecutiveAbsences || 0}</td>
                            <td className="py-2.5 px-3 text-center font-bold">
                              <span className={`${(st.attendanceRate ?? 100) < 75 ? 'text-rose-600' : (st.attendanceRate ?? 100) < 85 ? 'text-amber-600' : 'text-emerald-600'}`}>
                                {st.attendanceRate ?? 100}%
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                st.riskLevel === 'critico'
                                  ? 'bg-rose-100 text-rose-800'
                                  : st.riskLevel === 'alto'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}>
                                {st.riskLevel ? st.riskLevel.toUpperCase() : 'REGULAR'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {onCreateCase && (
                                <button
                                  onClick={() => {
                                    const matchedCls = availableClassesForFilter.find(c => isStudentInClass(st, c));
                                    setSelectedClassForNewCase(matchedCls?.id || st.classId || 'todas');
                                    setSelectedStudentForNewCase(st.id);
                                    setNewCaseLegalMeasure('Conselho Tutelar (FICAI / Ofício Formal)');
                                    setNewCasePriority('urgente_conselho');
                                    setNewCaseStage('encaminhado_cras_conselho');
                                    setNewCaseReason(`Acionamento de medidas legais por infrequência. Estudante com ${st.consecutiveAbsences || 0} ausências consecutivas e frequência de ${st.attendanceRate || 100}%.`);
                                    setIsNewCaseModalOpen(true);
                                  }}
                                  className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-semibold rounded-md border border-indigo-200 transition-colors cursor-pointer"
                                >
                                  Instaurar Caso
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : viewMode === 'funnel' ? (
        /* Funil Visual de 5 Colunas (Kanban de Estágios + SLA + Escalonamento Rápido) */
        <div className="overflow-x-auto pb-2">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 min-w-[300px]">
            {FUNNEL_STAGES.map(stage => {
              const stageCases =
                stage.key === 'reintegrado'
                  ? cases.filter(c => c.stage === 'reintegrado' || c.stage === 'encerrado')
                  : cases.filter(c => c.stage === stage.key);
              const cfg = STAGE_CONFIG[stage.key];

              return (
                <div
                  key={stage.key}
                  className="bg-slate-50/80 rounded-xl border border-slate-200 flex flex-col max-h-[760px]"
                >
                  <div className={`px-3 py-2.5 border-b border-slate-200 rounded-t-xl ${stage.accentBg}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-5 h-5 rounded-full text-[10px] font-extrabold flex items-center justify-center bg-white border ${stage.accentBorder} ${stage.accentText} shrink-0`}
                        >
                          {stage.step}
                        </span>
                        <span className="text-xs font-extrabold text-slate-900 truncate" title={stage.title}>
                          {stage.title}
                        </span>
                      </div>
                      <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-full bg-white text-slate-700 border border-slate-200 shrink-0">
                        {stageCases.length}
                      </span>
                    </div>
                  </div>

                  <div className="p-2.5 space-y-2.5 overflow-y-auto flex-1">
                    {stageCases.length === 0 ? (
                      <div className="text-center py-8 px-2 text-[11px] text-slate-400 border border-dashed border-slate-200 rounded-lg bg-white/60">
                        Nenhum caso neste estágio
                      </div>
                    ) : (
                      stageCases.map(c => {
                        const sla = slaByCaseId.get(c.id);
                        const stObj = studentsById.get(c.studentId);
                        const isOverdue = Boolean(sla?.isContactOverdue);
                        const isCritical = Boolean(sla?.isCriticalOverdue);

                        return (
                          <div
                            key={c.id}
                            onClick={() => {
                              setSelectedCaseId(c.id);
                              setViewMode('split');
                            }}
                            className={`p-3 rounded-xl border transition-all cursor-pointer space-y-2 shadow-2xs ${
                              isCritical
                                ? 'border-rose-400 bg-rose-50/90 hover:border-rose-500'
                                : isOverdue
                                ? 'border-amber-400 bg-amber-50/90 hover:border-amber-500'
                                : 'border-slate-200 bg-white hover:border-indigo-300'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-1.5">
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 text-xs leading-snug truncate">
                                  {c.studentName}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {c.className} • {c.guardianName}
                                </div>
                              </div>
                              <span className="shrink-0">{cfg.icon}</span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                              <span
                                className={`inline-flex items-center gap-1 font-bold px-2 py-0.5 rounded-full border ${
                                  isCritical
                                    ? 'bg-rose-100 text-rose-800 border-rose-300'
                                    : isOverdue
                                    ? 'bg-amber-100 text-amber-900 border-amber-300'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'
                                }`}
                              >
                                <Clock className="w-2.5 h-2.5" />
                                <span>
                                  {sla?.daysInStage ?? 0}{' '}
                                  {(sla?.daysInStage ?? 0) === 1 ? 'dia letivo' : 'dias letivos'}
                                </span>
                              </span>

                              {stObj?.phoneOutdated && (
                                <span className="inline-flex items-center gap-1 font-bold px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200">
                                  <PhoneOff className="w-2.5 h-2.5" />
                                  <span>Tel. desatualizado</span>
                                </span>
                              )}
                            </div>

                            {isOverdue && (
                              <div className="pt-1 border-t border-amber-200/80 space-y-1.5">
                                <div className="text-[10px] font-bold text-rose-800 leading-tight">
                                  &gt;5 dias sem retorno — escalonar para Convocação Presencial
                                </div>
                                <button
                                  type="button"
                                  disabled={escalatingCaseId === c.id}
                                  onClick={e => {
                                    e.stopPropagation();
                                    void handleQuickEscalateToSummons(c);
                                  }}
                                  className="w-full py-1.5 px-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-bold text-[10px] flex items-center justify-center gap-1 cursor-pointer"
                                >
                                  <ArrowRight className="w-3 h-3" />
                                  <span>
                                    {escalatingCaseId === c.id ? 'Escalonando...' : 'Escalonar → Convocação'}
                                  </span>
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* Main Split View: Left List of Cases / Right Case Details */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Cases List */}
          <div className="lg:col-span-5 space-y-3">
            <div className="bg-white rounded-xl border border-slate-200 p-3.5 flex flex-wrap items-center justify-between gap-2 shadow-xs">
              <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Casos ({filteredCases.length})
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  onClick={() => setFilterStage('todos')}
                  className={`text-xs px-2 py-1 rounded font-semibold cursor-pointer ${
                    filterStage === 'todos' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Todos
                </button>
                <button
                  onClick={() => setFilterStage('ativos')}
                  className={`text-xs px-2 py-1 rounded font-semibold cursor-pointer ${
                    filterStage === 'ativos' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Ativos
                </button>
                {overdueContactCases.length > 0 && (
                  <button
                    onClick={() => setFilterStage('sla_atrasado')}
                    className={`text-xs px-2 py-1 rounded font-bold cursor-pointer ${
                      filterStage === 'sla_atrasado'
                        ? 'bg-rose-600 text-white'
                        : 'bg-amber-100 text-amber-900 hover:bg-amber-200'
                    }`}
                  >
                    SLA &gt;5d ({overdueContactCases.length})
                  </button>
                )}
                <button
                  onClick={() => setFilterStage('resolvidos')}
                  className={`text-xs px-2 py-1 rounded font-semibold cursor-pointer ${
                    filterStage === 'resolvidos' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Reintegrados
                </button>
              </div>
            </div>

            <div className="space-y-2.5 max-h-[720px] overflow-y-auto pr-1">
              {filteredCases.map(c => {
                const isSelected = c.id === selectedCase?.id;
                const stageCfg = STAGE_CONFIG[c.stage] || STAGE_CONFIG.alerta_inicial;
                const sla = slaByCaseId.get(c.id);
                const stObj = studentsById.get(c.studentId);
                const isOverdue = Boolean(sla?.isContactOverdue);
                const isCritical = Boolean(sla?.isCriticalOverdue);

                return (
                  <div
                    key={c.id}
                    onClick={() => {
                      setSelectedCaseId(c.id);
                      setShowSummonsForm(false);
                    }}
                    className={`p-4 rounded-xl border transition-all cursor-pointer text-left ${
                      isSelected
                        ? isOverdue
                          ? 'border-rose-500 bg-rose-50/50 shadow-xs ring-1 ring-rose-400'
                          : 'border-indigo-600 bg-indigo-50/40 shadow-xs ring-1 ring-indigo-500'
                        : isCritical
                        ? 'border-rose-300 bg-rose-50/60 hover:border-rose-400'
                        : isOverdue
                        ? 'border-amber-300 bg-amber-50/60 hover:border-amber-400'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5 flex-wrap">
                          <span>{c.studentName}</span>
                          {stObj?.phoneOutdated && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200"
                              title="Telefone marcado como inválido/sem WhatsApp — solicitar atualização cadastral"
                            >
                              <PhoneOff className="w-2.5 h-2.5" />
                              <span>Tel. desatualizado</span>
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {c.className} • Responsável: {c.guardianName}
                        </div>
                      </div>

                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0 ${
                          c.priority === 'urgente_conselho'
                            ? 'bg-rose-100 text-rose-800'
                            : c.priority === 'alta'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-blue-100 text-blue-800'
                        }`}
                      >
                        {c.priority === 'urgente_conselho' ? 'Urgente Conselho' : `Prioridade ${c.priority}`}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold px-2 py-0.5 rounded-md ${stageCfg.badgeBg} ${stageCfg.badgeText}`}
                      >
                        {stageCfg.icon}
                        <span>{stageCfg.shortLabel}</span>
                      </span>

                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full ${
                          isCritical
                            ? 'bg-rose-100 text-rose-800'
                            : isOverdue
                            ? 'bg-amber-100 text-amber-900'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        <Clock className="w-3 h-3" />
                        <span>
                          {sla?.daysInStage ?? 0}{' '}
                          {(sla?.daysInStage ?? 0) === 1 ? 'dia letivo no estágio' : 'dias letivos no estágio'}
                        </span>
                      </span>
                    </div>

                    {isOverdue && (
                      <div className="mt-2.5 px-2.5 py-1.5 rounded-lg bg-amber-100/80 border border-amber-300 text-[11px] font-bold text-amber-950 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                        <span>SLA excedido (&gt;5 dias sem retorno) — sugerir Convocação Presencial</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Column: Case Deep Dive */}
          <div className="lg:col-span-7">
            {selectedCase ? (
              <div className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-5">
                {/* Header Details */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-200 pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-bold text-slate-900">{selectedCase.studentName}</h3>
                      <span className="text-xs bg-slate-100 text-slate-700 px-2 py-0.5 rounded-md font-semibold">
                        {selectedCase.className}
                      </span>
                      {selectedStudent?.tutor &&
                        !['sem tutor', 'não atribuído', 'nao atribuido', 'n/a', '-'].includes(
                          selectedStudent.tutor.trim().toLowerCase()
                        ) && (
                          <span className="text-[11px] bg-indigo-50 text-indigo-800 border border-indigo-200 px-2 py-0.5 rounded-md font-semibold">
                            Tutor PEI: {selectedStudent.tutor}
                          </span>
                        )}
                    </div>
                    <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                      <span>Responsável: <strong className="text-slate-700">{selectedCase.guardianName}</strong></span>
                      <span>•</span>
                      {(() => {
                        const phones = getStudentPhones(selectedCase.guardianPhone);
                        if (phones.length === 0) {
                          return <span>Tel: <strong className="text-slate-700">{selectedCase.guardianPhone || 'Não informado'}</strong></span>;
                        }
                        return (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-slate-500">Tel:</span>
                            {phones.map((p, idx) => (
                              <a
                                key={idx}
                                href={p.whatsAppUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded border border-emerald-200 transition-colors"
                                title={`Enviar mensagem direta para ${p.formatted}`}
                              >
                                <Smartphone className="w-2.5 h-2.5 text-emerald-600" />
                                <span>{p.formatted}</span>
                              </a>
                            ))}
                            {selectedStudent?.phoneOutdated && (
                              <span
                                className="inline-flex items-center gap-1 bg-rose-100 text-rose-800 border border-rose-200 text-[10px] font-bold px-1.5 py-0.5 rounded"
                                title={selectedStudent.phoneOutdatedNote || 'Número sinalizado como inválido/sem WhatsApp'}
                              >
                                <PhoneOff className="w-2.5 h-2.5" />
                                <span>Desatualizado</span>
                              </span>
                            )}
                          </div>
                        );
                      })()}
                      <span>•</span>
                      <span>Orientador(a): <strong className="text-slate-700">{selectedCase.assignedPedagogue}</strong></span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {selectedCase.stage !== 'reintegrado' && selectedCase.stage !== 'encerrado' && (
                      <button
                        type="button"
                        disabled={reintegratingCaseId === selectedCase.id}
                        onClick={() => void handleQuickReintegrate(selectedCase)}
                        className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                        title="Confirmar retorno às aulas e notificar automaticamente o(a) Professor(a) Tutor(a) PEI para acolhimento"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>
                          {reintegratingCaseId === selectedCase.id ? 'Reintegrando...' : 'Marcar Reintegrado'}
                        </span>
                      </button>
                    )}

                    <button
                      onClick={() => onGenerateAIPlan(selectedCase)}
                      disabled={isGeneratingAI}
                      className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                        aiQuotaStatus?.isBlockedUntilNextDay
                          ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                          : 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                      }`}
                      title={
                        aiQuotaStatus?.isBlockedUntilNextDay
                          ? 'Cota diária gratuita atingida. O plano será gerado instantaneamente pelo Motor Pedagógico Local (SEDUC 39/2023) sem custos.'
                          : 'Gerar diagnóstico e orientações pedagógicas com fundamentação legal'
                      }
                    >
                      {aiQuotaStatus?.isBlockedUntilNextDay ? (
                        <Lock className="w-3.5 h-3.5 text-amber-700" />
                      ) : (
                        <Sparkles className={`w-3.5 h-3.5 ${isGeneratingAI ? 'animate-spin' : ''}`} />
                      )}
                      <span>
                        {isGeneratingAI
                          ? 'Analisando...'
                          : aiQuotaStatus?.isBlockedUntilNextDay
                          ? 'Assistente Local (SEDUC 39/2023)'
                          : 'Assistente IA'}
                      </span>
                    </button>
                    <button
                      onClick={() => onOpenStudentDetail(selectedCase.studentId)}
                      className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                    >
                      Ver Ficha
                    </button>
                  </div>
                </div>

                {/* Alerta Inline de SLA no Dossiê do Caso */}
                {selectedSla?.isContactOverdue && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5 text-xs text-amber-950">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-extrabold text-rose-900">
                          Prazo de Contato Excedido ({selectedSla.daysInStage} dias letivos sem retorno)
                        </div>
                        <p className="text-amber-900 mt-0.5">
                          Este caso permanece em <strong>Contato Telefônico/WhatsApp</strong> há mais de 5 dias letivos sem confirmação familiar. Escalone para <strong>Convocação Presencial</strong> e emita a carta oficial com canhoto.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={escalatingCaseId === selectedCase.id}
                      onClick={() => void handleQuickEscalateToSummons(selectedCase)}
                      className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-bold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer shadow-2xs"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                      <span>
                        {escalatingCaseId === selectedCase.id
                          ? 'Escalonando...'
                          : 'Escalonar para Convocação'}
                      </span>
                    </button>
                  </div>
                )}

                {/* Faixa de Geradores de Documentos Oficiais em PDF (1 Clique) */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2">
                      <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
                      <div className="text-xs font-extrabold text-slate-900">
                        Documentos (PDF)
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowSummonsForm(prev => !prev)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                          showSummonsForm
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white hover:bg-indigo-50 text-indigo-700 border-indigo-200'
                        }`}
                      >
                        <FileSignature className="w-3.5 h-3.5" />
                        <span>Convocação (PDF)</span>
                      </button>

                      <button
                        type="button"
                        disabled={generatingOficio || (selectedCaseIsConselho && !canViewConfidential)}
                        onClick={() => void handleDownloadTutelaryCouncilPdf()}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                        title={
                          selectedCaseIsConselho && !canViewConfidential
                            ? 'Confirme sua sessão Google individual para emitir o Ofício sigiloso ao Conselho Tutelar'
                            : 'Gerar Ofício Oficial ao Conselho Tutelar'
                        }
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>
                          {generatingOficio ? 'Gerando...' : 'Ofício Conselho (PDF)'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Formulário compacto de agendamento da Convocação Oficial com Canhoto */}
                  {showSummonsForm && (
                    <form
                      onSubmit={handleDownloadGuardianSummonsPdf}
                      className="bg-white rounded-xl border border-indigo-200 p-3.5 space-y-3 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-indigo-950">
                          Agendar Convocação (PDF)
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowSummonsForm(false)}
                          className="text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div>
                          <label className="font-semibold text-slate-700 block mb-1">Data</label>
                          <input
                            type="date"
                            required
                            value={summonsDate}
                            onChange={e => setSummonsDate(e.target.value)}
                            className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium"
                          />
                        </div>
                        <div>
                          <label className="font-semibold text-slate-700 block mb-1">Horário</label>
                          <input
                            type="time"
                            required
                            value={summonsTime}
                            onChange={e => setSummonsTime(e.target.value)}
                            className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium"
                          />
                        </div>
                        <div>
                          <label className="font-semibold text-slate-700 block mb-1">Local</label>
                          <input
                            type="text"
                            required
                            value={summonsLocation}
                            onChange={e => setSummonsLocation(e.target.value)}
                            className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="font-semibold text-slate-700 block mb-1">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={summonsNote}
                          onChange={e => setSummonsNote(e.target.value)}
                          placeholder="Ex: Trazer RG e atestados pendentes"
                          className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5"
                        />
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                        <label className="inline-flex items-center gap-2 text-slate-700 font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            checked={logSummonsInCase}
                            onChange={e => setLogSummonsInCase(e.target.checked)}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span>Registrar no histórico e avançar fase</span>
                        </label>

                        <button
                          type="submit"
                          className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Gerar PDF</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Indicador de Acolhimento PEI quando o caso já foi Reintegrado */}
                {selectedCase.stage === 'reintegrado' && selectedStudent?.tutor && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 flex items-center gap-2 text-xs text-emerald-900">
                    <BellRing className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      Estudante <strong>Reintegrado</strong> — Professor(a) Tutor(a) PEI{' '}
                      <strong>{selectedStudent.tutor}</strong> notificado(a) para registrar conversa de acolhimento no retorno.
                    </span>
                  </div>
                )}

                {/* AI Plan Result Box */}
                {aiPlanResult && aiPlanResult.caseId === selectedCase.id && (
                  <div className="bg-indigo-950 text-indigo-100 rounded-xl p-5 border border-indigo-800 space-y-4 shadow-md">
                    <div className="flex items-center justify-between border-b border-indigo-800/80 pb-3">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-5 h-5 text-indigo-400" />
                        <span className="font-bold text-sm text-white">
                          Plano Estratégico de Busca Ativa (IA Pedagógica)
                        </span>
                      </div>
                      <span className="text-[11px] bg-indigo-900 text-indigo-200 px-2 py-0.5 rounded font-mono border border-indigo-700">
                        Resolução SEDUC 39/2023
                      </span>
                    </div>

                    <div className="space-y-3 text-xs">
                      <div>
                        <span className="font-bold text-indigo-300 uppercase tracking-wider text-[10px] block mb-1">
                          Diagnóstico & Causa Raiz:
                        </span>
                        <p className="text-slate-200 leading-relaxed bg-indigo-900/40 p-3 rounded-lg border border-indigo-800/50">
                          {aiPlanResult.plan.diagnosticoCausaRaiz || aiPlanResult.plan.diagnostico || JSON.stringify(aiPlanResult.plan)}
                        </p>
                      </div>

                      {aiPlanResult.plan.acoesImediatas && (
                        <div>
                          <span className="font-bold text-indigo-300 uppercase tracking-wider text-[10px] block mb-1">
                            Ações Imediatas Recomendadas:
                          </span>
                          <ul className="list-disc list-inside space-y-1 text-slate-200 bg-indigo-900/40 p-3 rounded-lg border border-indigo-800/50">
                            {Array.isArray(aiPlanResult.plan.acoesImediatas)
                              ? aiPlanResult.plan.acoesImediatas.map((a: string, i: number) => <li key={i}>{a}</li>)
                              : <li>{String(aiPlanResult.plan.acoesImediatas)}</li>}
                          </ul>
                        </div>
                      )}

                      {aiPlanResult.plan.roteiroAcolhimento && (
                        <div>
                          <span className="font-bold text-indigo-300 uppercase tracking-wider text-[10px] block mb-1">
                            Roteiro de Acolhimento da Família:
                          </span>
                          <p className="text-slate-200 leading-relaxed bg-indigo-900/40 p-3 rounded-lg border border-indigo-800/50">
                            {aiPlanResult.plan.roteiroAcolhimento}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Proteção LGPD para casos do Conselho Tutelar / Vulnerabilidade quando pendente de confirmação Google */}
                {selectedCaseIsConselho && !canViewConfidential ? (
                  <div className="bg-amber-50 border border-amber-300 rounded-xl p-5 space-y-3 text-xs">
                    <div className="flex items-start gap-3">
                      <Lock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <h4 className="font-bold text-amber-950 text-sm">
                          Dados Sigilosos do Conselho Tutelar e Vulnerabilidade Protegidos (LGPD)
                        </h4>
                        <p className="text-amber-900 leading-relaxed">
                          {needsGoogleElevation
                            ? 'Acesso exclusivo via Conta Google cadastrada: confirme sua sessão Google individual para visualizar motivos de vulnerabilidade, ofícios ao Conselho Tutelar e histórico de intervenções legais.'
                            : 'Os detalhes confidenciais de vulnerabilidade e encaminhamentos ao Conselho Tutelar são restritos à Direção, Coordenação Pedagógica/PAAC e Administração Escolar.'}
                        </p>
                      </div>
                    </div>
                    {needsGoogleElevation && onVerifyGoogleSession && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={verifyingGoogle}
                          onClick={handleConfirmGoogleSession}
                          className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60 shadow-xs"
                        >
                          <ShieldCheck className="w-4 h-4" />
                          <span>{verifyingGoogle ? 'Confirmando Google...' : 'Confirmar Sessão Google Individual'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Case Status and Reason */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                      <div className="bg-slate-50 rounded-lg p-3.5 border border-slate-200">
                        <span className="text-slate-500 font-medium block mb-1">Etapa Atual do Fluxo:</span>
                        <span className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                          {STAGE_CONFIG[selectedCase.stage]?.icon}
                          <span>{STAGE_CONFIG[selectedCase.stage]?.label}</span>
                        </span>
                      </div>

                      <div className="bg-slate-50 rounded-lg p-3.5 border border-slate-200">
                        <span className="text-slate-500 font-medium block mb-1">Motivo / Vulnerabilidade:</span>
                        <span className="font-semibold text-slate-900 block leading-snug">
                          {selectedCase.reason}
                        </span>
                      </div>
                    </div>

                    {/* Action Plan */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                          Plano de Ação Individualizado
                        </span>
                      </div>
                      <div className="bg-slate-50 rounded-lg p-3.5 border border-slate-200 space-y-2 text-xs">
                        {selectedCase.actionPlan.map((step, idx) => (
                          <div key={idx} className="flex items-start gap-2.5 text-slate-800">
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                            <span>{step}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {/* Action History Log (protegido junto com dados sigilosos do Conselho Tutelar) */}
                {!(selectedCaseIsConselho && !canViewConfidential) && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                      Histórico de Intervenções & Visitas ({selectedCase.actionLog.length})
                    </span>
                    <button
                      onClick={() => setIsAddingAction(!isAddingAction)}
                      className="text-xs font-bold px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Registrar Intervenção</span>
                    </button>
                  </div>

                  {/* Form to Add Action */}
                  {isAddingAction && (
                    <form
                      onSubmit={handleSaveAction}
                      className="bg-indigo-50/50 border border-indigo-200 rounded-xl p-4 mb-4 space-y-3 text-xs"
                    >
                      <div className="font-bold text-indigo-900 text-sm">
                        Novo Registro de Intervenção Pedagógica
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="font-semibold text-slate-700 block mb-1">Tipo de Ação Realizada:</label>
                          <select
                            value={actionTitle}
                            onChange={e => setActionTitle(e.target.value)}
                            className="w-full bg-white border border-slate-300 rounded p-1.5 font-medium"
                          >
                            <option value="Encaminhamento ao Conselho Tutelar (FICAI / Ofício)">Encaminhamento ao Conselho Tutelar (FICAI / Ofício)</option>
                            <option value="Acionamento do CRAS / CREAS / Assistência Social">Acionamento do CRAS / CREAS / Assistência Social</option>
                            <option value="Comunicação ao Ministério Público / Vara da Infância">Comunicação ao Ministério Público / Vara da Infância</option>
                            <option value="Reunião Presencial / Termo de Compromisso na Escola">Reunião Presencial / Termo de Compromisso na Escola</option>
                            <option value="Contato Telefônico / Mensagem com Responsável">Contato Telefônico / Mensagem com Responsável</option>
                            <option value="Confirmação de Retorno Escolar">Confirmação de Retorno Escolar</option>
                          </select>
                        </div>

                        <div>
                          <label className="font-semibold text-slate-700 block mb-1">Profissional Responsável:</label>
                          <input
                            type="text"
                            value={actionAuthor}
                            onChange={e => setActionAuthor(e.target.value)}
                            className="w-full bg-white border border-slate-300 rounded p-1.5"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="font-semibold text-slate-700 block mb-1">Anotações / Relato do Atendimento ou Protocolo:</label>
                        <textarea
                          rows={2}
                          value={actionNotes}
                          onChange={e => setActionNotes(e.target.value)}
                          placeholder="Descreva o protocolo/ofício enviado ao Conselho Tutelar, CRAS ou retorno da família..."
                          className="w-full bg-white border border-slate-300 rounded p-2 text-xs"
                          required
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="font-semibold text-slate-700 block mb-1">Resultado Imediato:</label>
                          <input
                            type="text"
                            value={actionResult}
                            onChange={e => setActionResult(e.target.value)}
                            className="w-full bg-white border border-slate-300 rounded p-1.5"
                            required
                          />
                        </div>

                        <div>
                          <label className="font-semibold text-slate-700 block mb-1">Avançar Caso para a Fase:</label>
                          <select
                            value={advanceToStage}
                            onChange={e => setAdvanceToStage(e.target.value as any)}
                            className="w-full bg-white border border-slate-300 rounded p-1.5 font-medium"
                          >
                            <option value="">Manter Fase Atual ({STAGE_CONFIG[selectedCase.stage]?.label})</option>
                            <option value="contato_telefonico_whatsapp">Contato / Mensagem à Família</option>
                            <option value="reuniao_pais">Reunião / Termo de Compromisso</option>
                            <option value="encaminhado_cras_conselho">Conselho Tutelar / Medidas Legais</option>
                            <option value="reintegrado">Reintegrado com Sucesso (Retornou às Aulas!)</option>
                          </select>
                        </div>
                      </div>

                      <div className="flex justify-end gap-2 pt-2">
                        <button
                          type="button"
                          onClick={() => setIsAddingAction(false)}
                          className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 rounded font-semibold text-slate-700 cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="submit"
                          disabled={submittingAction}
                          className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 rounded font-bold text-white cursor-pointer"
                        >
                          {submittingAction ? 'Salvando...' : 'Salvar Intervenção'}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Log timeline */}
                  <div className="space-y-3">
                    {selectedCase.actionLog.map(item => (
                      <div
                        key={item.id}
                        className="border-l-2 border-indigo-400 pl-3.5 py-1 text-xs space-y-1 relative"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="font-bold text-slate-900">{item.action}</span>
                          <span className="text-slate-400 text-[11px]">{item.date} • {item.author}</span>
                        </div>
                        <p className="text-slate-600">{item.notes}</p>
                        <div className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded inline-block">
                          Resultado: {item.result}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                )}
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400">
                Selecione um caso de busca ativa para ver os detalhes da intervenção.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal: Abrir Novo Caso de Busca Ativa (Medidas Legais) */}
      {isNewCaseModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fadeIn">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[92vh] overflow-y-auto p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3 gap-2">
              <div className="flex items-start gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                  <Scale className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Novo Caso de Busca Ativa
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsNewCaseModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveNewCase} className="space-y-3.5 text-xs">
              {/* Passo 1: Selecionar a Turma primeiro */}
              <div>
                <label className="font-bold text-slate-800 block mb-1">
                  Turma
                </label>
                <select
                  required
                  value={selectedClassForNewCase}
                  onChange={e => {
                    const nextClassId = e.target.value;
                    setSelectedClassForNewCase(nextClassId);
                    setSelectedStudentForNewCase('');
                    setStudentSearchTerm('');
                  }}
                  className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2 font-semibold text-slate-900 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden cursor-pointer"
                >
                  <option value="">Selecione a turma</option>
                  {availableClassesForFilter.map(cls => {
                    const countInClass = students.filter(s => isStudentInClass(s, cls)).length;
                    return (
                      <option key={cls.id} value={cls.id}>
                        {cls.name} ({countInClass})
                      </option>
                    );
                  })}
                  <option value="todas">Todas as turmas ({students.length})</option>
                </select>
              </div>

              {/* Passo 2: Selecionar o Estudante da turma escolhida */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-bold text-slate-800">
                    Estudante
                  </label>
                  {selectedClassForNewCase && (
                    <span className="text-[11px] text-slate-500">
                      {filteredStudentOptions.length}
                    </span>
                  )}
                </div>

                {selectedClassForNewCase && (
                  <div className="mb-1.5 relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                    <input
                      type="text"
                      placeholder="Buscar nome ou RA..."
                      value={studentSearchTerm}
                      onChange={e => setStudentSearchTerm(e.target.value)}
                      className="w-full pl-8 pr-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                    />
                  </div>
                )}

                <select
                  required
                  disabled={!selectedClassForNewCase}
                  value={selectedStudentForNewCase}
                  onChange={e => setSelectedStudentForNewCase(e.target.value)}
                  className="w-full bg-white disabled:bg-slate-100 disabled:text-slate-400 border border-slate-300 rounded-lg p-2 font-medium text-slate-900 max-h-32 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                >
                  <option value="">
                    {selectedClassForNewCase
                      ? '-- Selecione o estudante --'
                      : '-- Selecione primeiro uma turma acima --'}
                  </option>
                  {filteredStudentOptions.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {selectedClassForNewCase === 'todas' ? ` (${s.className})` : ''} • {s.consecutiveAbsences || 0} faltas consec. • Freq: {s.attendanceRate || 0}%
                    </option>
                  ))}
                </select>
              </div>

              {/* Informações Complementares do Estudante Selecionado */}
              {(() => {
                const st = students.find(s => s.id === selectedStudentForNewCase);
                if (!st) return null;
                return (
                  <div className="p-2.5 bg-indigo-50/70 border border-indigo-200 rounded-lg text-[11px] text-indigo-950 space-y-1">
                    <div><strong>Turma:</strong> {st.className} • <strong>RA:</strong> {st.ra}</div>
                    <div><strong>Responsável:</strong> {st.guardianName} ({st.guardianPhone || 'Tel não cadastrado'})</div>
                    <div><strong>Taxa de Frequência:</strong> {st.attendanceRate || 0}% • <strong>Risco:</strong> {st.riskLevel || 'baixo'}</div>
                  </div>
                );
              })()}

              {/* Medida Legal / Órgão Acionado */}
              <div>
                <label className="font-bold text-slate-800 block mb-1">
                  Medida legal / Órgão
                </label>
                <select
                  value={newCaseLegalMeasure}
                  onChange={e => setNewCaseLegalMeasure(e.target.value)}
                  className="w-full bg-rose-50/50 border border-rose-200 rounded-lg p-2 font-semibold text-rose-950 focus:ring-2 focus:ring-rose-500 focus:outline-hidden"
                >
                  <option value="Conselho Tutelar (FICAI / Ofício Formal)">Conselho Tutelar (FICAI / Ofício Formal)</option>
                  <option value="CRAS / CREAS (Assistência Social)">CRAS / CREAS (Assistência Social)</option>
                  <option value="Ministério Público / Vara da Infância e Juventude">Ministério Público / Vara da Infância e Juventude</option>
                  <option value="Notificação Extrajudicial / Termo de Compromisso (Pré-Conselho)">Notificação Formal / Termo de Compromisso (Pré-Conselho)</option>
                  <option value="Rede de Proteção Intersetorial / CONVIVA SP">Rede de Proteção Intersetorial / CONVIVA SP</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-800 block mb-1">Prioridade</label>
                  <select
                    value={newCasePriority}
                    onChange={e => setNewCasePriority(e.target.value as any)}
                    className="w-full bg-white border border-slate-300 rounded-lg p-1.5 font-medium"
                  >
                    <option value="urgente_conselho">Urgente Conselho</option>
                    <option value="alta">Alta</option>
                    <option value="media">Média</option>
                  </select>
                </div>

                <div>
                  <label className="font-bold text-slate-800 block mb-1">Etapa inicial</label>
                  <select
                    value={newCaseStage}
                    onChange={e => setNewCaseStage(e.target.value as any)}
                    className="w-full bg-white border border-slate-300 rounded-lg p-1.5 font-medium"
                  >
                    <option value="encaminhado_cras_conselho">Conselho Tutelar</option>
                    <option value="reuniao_pais">Reunião / Termo</option>
                    <option value="contato_telefonico_whatsapp">Contato Familiar</option>
                    <option value="alerta_inicial">Alerta Inicial</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-800 block mb-1">Responsável</label>
                <input
                  type="text"
                  value={newCasePedagogue}
                  onChange={e => setNewCasePedagogue(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded-lg p-1.5"
                  required
                />
              </div>

              <div>
                <label className="font-bold text-slate-800 block mb-1">Motivo / Histórico</label>
                <textarea
                  rows={2}
                  value={newCaseReason}
                  onChange={e => setNewCaseReason(e.target.value)}
                  placeholder="Descreva o motivo e os contatos anteriores..."
                  className="w-full bg-white border border-slate-300 rounded-lg p-2 text-xs"
                  required
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setIsNewCaseModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg font-semibold text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={!selectedStudentForNewCase || isSubmittingNewCase}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold rounded-lg shadow-xs cursor-pointer"
                >
                  {isSubmittingNewCase ? 'Instaurando...' : 'Instaurar Caso Legal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
