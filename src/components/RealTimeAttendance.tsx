import React, { useState, useEffect, useMemo } from 'react';
import {
  UserCheck,
  UserX,
  Clock,
  Search,
  Calendar,
  Stethoscope,
  AlertTriangle,
  CheckCircle2,
  Users,
  ChevronRight,
  Filter,
  Check,
  X,
  Sparkles,
  School,
  ArrowRight,
  AlertCircle,
  FileSpreadsheet,
  Trash2,
  Eye,
  Lock,
  Unlock,
  Zap,
  DoorOpen,
  ShieldAlert,
  BookOpen
} from 'lucide-react';
import {
  Student,
  SchoolClass,
  AttendanceStatus,
  ParentAlert,
  AttendanceRecord,
  GateRecord,
  AoeConsolidatedSlot
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService, isSameDay, normalizeDateStr, deduplicateAttendanceRecords } from '../lib/firestoreService';
import {
  getCalendarDayStatus,
  getCalendarMetricsSummary,
  calculateCalendarAttendanceRate,
  resolveEffectiveWeekdayForDate
} from '../utils/calendarUtils';
import { buildAoeDailyFlowSnapshot, WEEKDAYS } from '../utils/timetableEngine';
import {
  generateAtestadoRecordsSequence,
  generateJustifiedAbsenceSequence,
  formatMedicalDaysInfo,
  formatJustificationDaysInfo,
  findActiveAbsenceForDate
} from '../utils/atestadoUtils';
import { getLocalTodayStr } from '../utils/reportCalculator';
import { InfoTooltip } from './InfoTooltip';
import { useAcademicYear } from '../contexts/AcademicYearContext';

// Helper flexível para associar estudante à turma
export const isStudentInClass = (s: { classId?: string; className?: string }, cls: { id: string; name: string }): boolean => {
  if (!s || !cls) return false;
  const sClassId = (s.classId || '').trim().toLowerCase();
  const sClassName = (s.className || '').trim().toLowerCase();
  const cId = (cls.id || '').trim().toLowerCase();
  const cName = (cls.name || '').trim().toLowerCase();

  if (sClassId && (sClassId === cId || sClassId === cName)) return true;
  if (sClassName && (sClassName === cName || sClassName === cId)) return true;

  const normSId = sClassId.replace(/[^a-z0-9]/gi, '');
  const normCId = cId.replace(/[^a-z0-9]/gi, '');
  const normCName = cName.replace(/[^a-z0-9]/gi, '');
  if (normSId && (normSId === normCId || normSId === normCName)) return true;

  const normSName = sClassName.replace(/[^a-z0-9]/gi, '');
  if (normSName && (normSName === normCName || normSName === normCId)) return true;

  return false;
};

// Helper flexível para associar registro de frequência à turma
export const isRecordInClass = (r: AttendanceRecord, cls: { id: string; name: string }): boolean => {
  if (!r || !cls) return false;
  const rClassId = (r.classId || '').trim().toLowerCase();
  const rClassName = (r.className || '').trim().toLowerCase();
  const cId = (cls.id || '').trim().toLowerCase();
  const cName = (cls.name || '').trim().toLowerCase();

  if (rClassId && (rClassId === cId || rClassId === cName)) return true;
  if (rClassName && (rClassName === cName || rClassName === cId)) return true;

  const normRId = rClassId.replace(/[^a-z0-9]/gi, '');
  const normCId = cId.replace(/[^a-z0-9]/gi, '');
  const normCName = cName.replace(/[^a-z0-9]/gi, '');
  if (normRId && (normRId === normCId || normRId === normCName)) return true;

  const normRName = rClassName.replace(/[^a-z0-9]/gi, '');
  if (normRName && (normRName === normCName || normRName === normCId)) return true;

  // Marcador de classe específico (sem usar .includes em IDs de estudantes para não colidir entre turmas como 8A e 8B)
  if (r.studentId && (
    r.studentId === `cls-marker-${cls.id}` ||
    r.studentId === `cls-marker-${cId}` ||
    (normCId && r.studentId.toLowerCase() === `cls-marker-${normCId}`)
  )) return true;

  if (r.id && (
    r.id.startsWith(`att-cls-${cls.id}-`) ||
    r.id.startsWith(`att-cls-${cId}-`) ||
    (normCId && r.id.toLowerCase().startsWith(`att-cls-${normCId}-`))
  )) return true;

  return false;
};

// Helper para determinar se a frequência da turma foi efetivamente lançada e concluída nesta data.
// Quando há apenas registros pré-existentes de atestados médicos ou faltas justificadas de dias anteriores,
// a turma deve PERMANECER com o status Pendente (com o pré-preenchimento visível), aguardando a chamada do dia.
export const isClassAttendanceCompleted = (
  classRecords: AttendanceRecord[],
  classStudents: Student[]
): boolean => {
  if (!classRecords || classRecords.length === 0) return false;

  // Marcador explícito de chamada concluída da turma
  if (classRecords.some(r => r.studentId.startsWith('cls-marker-') || r.id.startsWith('att-cls-'))) {
    return true;
  }

  // Turma sem estudantes cadastrados
  if (classStudents.length === 0) {
    return classRecords.length > 0;
  }

  // Se todos os estudantes da turma possuem registros gravados no dia
  if (classRecords.length >= classStudents.length) {
    return true;
  }

  // Se há registros de chamada convencional (alunos presentes, faltas injustificadas ou atrasos)
  const hasRollCallRecords = classRecords.some(
    r => r.status === 'presente' || r.status === 'falta_injustificada' || (r.status as any) === 'atraso'
  );
  if (hasRollCallRecords && classRecords.length >= Math.min(classStudents.length, 2)) {
    return true;
  }

  // Caso tenha apenas registros isolados de atestados ou justificativas sem a chamada dos demais alunos
  return false;
};

interface RealTimeAttendanceProps {
  classes: SchoolClass[];
  selectedClassId?: string;
  onSelectClass?: (classId: string) => void;
  students: Student[];
  currentUser?: { id: string; name: string; role: string } | null;
  onSaveAttendance: (
    items: {
      studentId: string;
      status: AttendanceStatus;
      durationDays?: number;
      justification?: string;
      justificationDays?: number;
      justificationDayCurrent?: number;
      justificationDaysRemaining?: number;
      justificationStartDate?: string;
      justificationEndDate?: string;
      medicalCertificate?: string;
      medicalDays?: number;
      medicalDayCurrent?: number;
      medicalDaysRemaining?: number;
      medicalStartDate?: string;
      medicalEndDate?: string;
      studentName?: string;
      className?: string;
    }[],
    classId: string,
    teacherName: string,
    date?: string
  ) => Promise<{ newAlerts: ParentAlert[]; cloudSynced?: boolean; cloudError?: string } | void>;
  onOpenStudentDetail: (studentId: string) => void;
  onManualAlert: (student: Student) => void;
  onGoToAlerts?: () => void;
  onOpenBuscaAtivaFiltered?: (studentIds: string[], dateStr: string) => void;
  timetableSyncVersion?: number;
}

export const RealTimeAttendance: React.FC<RealTimeAttendanceProps> = ({
  classes,
  students,
  currentUser,
  onSaveAttendance,
  onOpenStudentDetail,
  onGoToAlerts,
  onOpenBuscaAtivaFiltered,
  timetableSyncVersion = 0,
}) => {
  const { activeYear, isArchived } = useAcademicYear();
  const todayStr = getLocalTodayStr();
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [teacherName, setTeacherName] = useState<string>(
    currentUser?.name || 'AOE / Equipe Escolar'
  );

  // Update teacherName if currentUser changes
  useEffect(() => {
    if (currentUser?.name) {
      setTeacherName(currentUser.name);
    }
  }, [currentUser]);

  // Filters for classes grid
  const [classSearch, setClassSearch] = useState('');
  const [shiftFilter, setShiftFilter] = useState<string>('todos');
  const [statusFilter, setStatusFilter] = useState<'todos' | 'realizadas' | 'pendentes'>('todos');

  // Daily attendance & gate records loaded for the selectedDate
  const [dailyRecords, setDailyRecords] = useState<AttendanceRecord[]>([]);
  const [dailyGateRecords, setDailyGateRecords] = useState<GateRecord[]>([]);
  const [isLoadingRecords, setIsLoadingRecords] = useState(false);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [saveErrorMsg, setSaveErrorMsg] = useState<string | null>(null);
  const [showRondaSummaryCard, setShowRondaSummaryCard] = useState(false);

  // Modal State for "Lançar Frequência (Modo Ronda Rápida)"
  const [activeModalClass, setActiveModalClass] = useState<SchoolClass | null>(null);
  const [modalAttendanceState, setModalAttendanceState] = useState<
    Record<
      string,
      {
        status: AttendanceStatus;
        durationDays?: number;
        justification?: string;
        justificationDays?: number;
        justificationDayCurrent?: number;
        justificationDaysRemaining?: number;
        justificationStartDate?: string;
        justificationEndDate?: string;
        medicalDays?: number;
        medicalCertificate?: string;
        medicalDayCurrent?: number;
        medicalDaysRemaining?: number;
        medicalStartDate?: string;
        medicalEndDate?: string;
        lockedReason?: 'atestado' | 'portaria_atraso' | 'portaria_saida';
        lockedLabel?: string;
        lockOverridden?: boolean;
      }
    >
  >({});
  const [modalStudentSearch, setModalStudentSearch] = useState('');
  const [modalRiskFilter, setModalRiskFilter] = useState<string>('todos');
  const [isSubmittingModal, setIsSubmittingModal] = useState(false);
  const [pendingAdvanceAfterEdit, setPendingAdvanceAfterEdit] = useState(false);

  // Modal State for "Consultar Frequência (Somente Leitura)"
  const [consultModalClass, setConsultModalClass] = useState<SchoolClass | null>(null);
  const [consultModalSearch, setConsultModalSearch] = useState('');
  const [consultModalStatusFilter, setConsultModalStatusFilter] = useState<string>('todos');

  // Delete Attendance Modal state
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [deleteTargetClass, setDeleteTargetClass] = useState<SchoolClass | null>(null);
  const [isDeletingRecords, setIsDeletingRecords] = useState(false);

  // Edit / Replacement Confirmation Modal state
  const [isEditConfirmOpen, setIsEditConfirmOpen] = useState(false);

  // Fluxo AOE: Grade Horária Consolidada do Dia (sincronizada a partir da Etapa 6)
  const [timetableRefreshTick, setTimetableRefreshTick] = useState(0);
  const [aoeScheduleModalClassId, setAoeScheduleModalClassId] = useState<string | null>(null);

  const handleOpenDeleteModal = (targetClass: SchoolClass | null = null) => {
    setDeleteTargetClass(targetClass);
    setIsDeleteDialogOpen(true);
  };

  const handleConfirmDeleteAttendance = async () => {
    setIsDeletingRecords(true);
    try {
      const classId = deleteTargetClass?.id;

      // Atualização de estado imediata (UI otimista instantânea)
      if (classId) {
        setDailyRecords(prev => prev.filter(r => !(isSameDay(r.date, selectedDate) && isRecordInClass(r, deleteTargetClass!))));
      } else {
        setDailyRecords([]);
      }

      // 1. Apaga do storageService e atualiza Firebase Firestore
      await storageService.deleteAttendanceByDate(selectedDate, classId);

      // 2. Recarrega registros da tela
      await loadDailyRecords(selectedDate);

      const formattedDate = new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR');
      const targetText = deleteTargetClass ? `da turma "${deleteTargetClass.name}"` : 'de todas as turmas';
      setSaveSuccessMsg(`Registros de frequência ${targetText} do dia ${formattedDate} foram excluídos com sucesso e a base do Firebase foi atualizada.`);
      setTimeout(() => setSaveSuccessMsg(null), 6000);

      setIsDeleteDialogOpen(false);
      setDeleteTargetClass(null);
      if (activeModalClass && (!classId || activeModalClass.id === classId)) {
        setActiveModalClass(null);
      }
    } catch (err) {
      console.error('Erro ao excluir registros de frequência:', err);
      setSaveErrorMsg('Ocorreu um erro ao excluir os registros. Tente novamente.');
      setTimeout(() => setSaveErrorMsg(null), 6000);
    } finally {
      setIsDeletingRecords(false);
    }
  };

  // Fetch daily attendance & gate records when date changes (instant local read + fresh authoritative cloud sync)
  const loadDailyRecords = async (date: string, forceRefresh = true) => {
    const sId = storageService.getActiveSchoolId();

    // 1. Leitura instantânea do cache local da escola ativa para zero latência ao trocar datas
    const localInitial = deduplicateAttendanceRecords(
      storageService.getAttendanceRecords(undefined, date, sId)
    );
    const localGate = storageService.getGateRecords(date, undefined, sId);
    setDailyGateRecords(localGate);

    if (localInitial.length > 0) {
      setDailyRecords(localInitial);
    } else {
      setIsLoadingRecords(true);
    }

    let records: AttendanceRecord[] = localInitial;
    let gateList: GateRecord[] = localGate;

    // 2. Sincronização em nuvem filtrada pela unidade escolar ativa (fonte autoritativa do Firebase)
    try {
      const [firestoreRecords, cloudGate] = await Promise.all([
        firestoreService.getAttendanceRecords(undefined, sId, forceRefresh).catch(() => null),
        firestoreService.getGateRecords(date, sId).catch(() => []),
      ]);

      if (Array.isArray(firestoreRecords)) {
        const dedupedCloud = deduplicateAttendanceRecords(firestoreRecords);
        // Quando o Firebase retorna dados (ou quando não está em cooldown de cota), ele é a fonte de verdade
        if (dedupedCloud.length > 0 || !firestoreService.isQuotaCurrentlyExceeded()) {
          storageService.setAttendanceRecords(dedupedCloud, sId);
          records = dedupedCloud.filter(r => isSameDay(r.date, date));
        }
      }

      if (Array.isArray(cloudGate) && cloudGate.length > 0) {
        const gMap = new Map<string, GateRecord>();
        cloudGate.forEach(g => {
          if (g?.id) gMap.set(g.id, g);
        });
        localGate.forEach(g => {
          if (g?.id && !gMap.has(g.id)) gMap.set(g.id, g);
        });
        gateList = Array.from(gMap.values());
      }
    } catch (err) {
      console.warn('Falha ao obter frequências/portaria do Firestore:', err);
    }

    setDailyRecords(records);
    setDailyGateRecords(gateList);
    setIsLoadingRecords(false);
    return records;
  };

  useEffect(() => {
    setShowRondaSummaryCard(false);
    loadDailyRecords(selectedDate, true);
  }, [selectedDate]);

  // Atualiza automaticamente a tela quando outra máquina (ou a Portaria) salva frequência/entrada em tempo real
  useEffect(() => {
    const handleLiveSync = () => {
      const sId = storageService.getActiveSchoolId();
      const updatedForDate = deduplicateAttendanceRecords(
        storageService.getAttendanceRecords(undefined, selectedDate, sId)
      );
      const updatedGate = storageService.getGateRecords(selectedDate, undefined, sId);
      setDailyRecords(updatedForDate);
      setDailyGateRecords(updatedGate);
      setTimetableRefreshTick(v => v + 1);
    };
    window.addEventListener('sigaescola-data-synced', handleLiveSync);
    return () => window.removeEventListener('sigaescola-data-synced', handleLiveSync);
  }, [selectedDate]);

  // Open Pop-up modal for a specific class (Modo Ronda Rápida: chamada por exceção)
  const handleOpenAttendanceModal = (
    cls: SchoolClass,
    overrideDailyRecords?: AttendanceRecord[],
    overrideGateRecords?: GateRecord[]
  ) => {
    const classStudents = students.filter(s => isStudentInClass(s, cls));
    const sourceDaily = overrideDailyRecords || dailyRecords;
    const sourceGate = overrideGateRecords || dailyGateRecords;
    const existingForClass = sourceDaily.filter(r => isRecordInClass(r, cls));
    const allStoredRecords = storageService.getAttendanceRecords();

    const initialMap: Record<
      string,
      {
        status: AttendanceStatus;
        durationDays?: number;
        justification?: string;
        justificationDays?: number;
        justificationDayCurrent?: number;
        justificationDaysRemaining?: number;
        justificationStartDate?: string;
        justificationEndDate?: string;
        medicalDays?: number;
        medicalCertificate?: string;
        medicalDayCurrent?: number;
        medicalDaysRemaining?: number;
        medicalStartDate?: string;
        medicalEndDate?: string;
        lockedReason?: 'atestado' | 'portaria_atraso' | 'portaria_saida';
        lockedLabel?: string;
        lockOverridden?: boolean;
      }
    > = {};

    classStudents.forEach(s => {
      // Prioridade 1: Atestado médico ou falta justificada vigente na data selecionada
      const activeAbsence = findActiveAbsenceForDate(allStoredRecords, s.id, selectedDate);
      // Verifica movimentações na Portaria neste dia
      const studentGateToday = sourceGate.filter(g => g.studentId === s.id && isSameDay(g.date, selectedDate));
      const lateGate = studentGateToday.find(g => g.type === 'entrada_tardia');
      const earlyExitGate = studentGateToday.find(g => g.type === 'saida_antecipada');

      if (activeAbsence && activeAbsence.status === 'atestado_medico') {
        const totalDays = activeAbsence.medicalDays || activeAbsence.durationDays || 1;
        const curDay = activeAbsence.medicalDayCurrent || 1;
        const remDays =
          activeAbsence.medicalDaysRemaining !== undefined
            ? activeAbsence.medicalDaysRemaining
            : Math.max(0, totalDays - curDay);

        initialMap[s.id] = {
          status: 'atestado_medico',
          durationDays: totalDays,
          justification: activeAbsence.justification || '',
          medicalDays: totalDays,
          medicalCertificate: activeAbsence.medicalCertificate || '',
          medicalDayCurrent: curDay,
          medicalDaysRemaining: remDays,
          medicalStartDate: activeAbsence.medicalStartDate,
          medicalEndDate: activeAbsence.medicalEndDate,
          lockedReason: 'atestado',
          lockedLabel: `Atestado médico vigente (Dia ${curDay} de ${totalDays})`,
        };
      } else if (lateGate) {
        // Prioridade 2A: Entrada tardia registrada em Entradas & Saídas -> bloqueado/sinalizado como Atraso
        initialMap[s.id] = {
          status: 'atraso',
          durationDays: 1,
          justification: `Entrada tardia (Entradas & Saídas) às ${lateGate.time}${lateGate.reason ? ` — ${lateGate.reason}` : ''}`,
          lockedReason: 'portaria_atraso',
          lockedLabel: `Atraso (Entradas & Saídas) às ${lateGate.time}`,
        };
      } else if (earlyExitGate) {
        // Prioridade 2B: Saída antecipada em Entradas & Saídas -> aluno compareceu e saiu cedo (bloqueado/sinalizado)
        initialMap[s.id] = {
          status: 'presente',
          durationDays: 1,
          justification: `Saída antecipada (Entradas & Saídas) às ${earlyExitGate.time}${earlyExitGate.reason ? ` — ${earlyExitGate.reason}` : ''}`,
          lockedReason: 'portaria_saida',
          lockedLabel: `Saída antecipada (Entradas & Saídas) às ${earlyExitGate.time}`,
        };
      } else if (activeAbsence && activeAbsence.status === 'falta_justificada') {
        const totalDays = activeAbsence.justificationDays || activeAbsence.durationDays || 1;
        const curDay = activeAbsence.justificationDayCurrent || 1;
        const remDays =
          activeAbsence.justificationDaysRemaining !== undefined
            ? activeAbsence.justificationDaysRemaining
            : Math.max(0, totalDays - curDay);

        initialMap[s.id] = {
          status: 'falta_justificada',
          durationDays: totalDays,
          justification: activeAbsence.justification || '',
          justificationDays: totalDays,
          justificationDayCurrent: curDay,
          justificationDaysRemaining: remDays,
          justificationStartDate: activeAbsence.justificationStartDate,
          justificationEndDate: activeAbsence.justificationEndDate,
        };
      } else {
        // Prioridade 3: Já existe registro salvo no dia para este aluno
        const existing = existingForClass.find(r => r.studentId === s.id);
        if (existing) {
          initialMap[s.id] = {
            status: existing.status,
            durationDays: existing.durationDays || 1,
            justification: existing.justification || '',
            justificationDays:
              existing.justificationDays ||
              (existing.status === 'falta_justificada' ? existing.durationDays || 1 : undefined),
            justificationDayCurrent: existing.justificationDayCurrent || 1,
            justificationDaysRemaining: existing.justificationDaysRemaining,
            justificationStartDate: existing.justificationStartDate,
            justificationEndDate: existing.justificationEndDate,
            medicalDays:
              existing.medicalDays ||
              (existing.status === 'atestado_medico' ? existing.durationDays || 1 : undefined),
            medicalCertificate: existing.medicalCertificate,
            medicalDayCurrent: existing.medicalDayCurrent || 1,
            medicalDaysRemaining: existing.medicalDaysRemaining,
            medicalStartDate: existing.medicalStartDate,
            medicalEndDate: existing.medicalEndDate,
          };
        } else {
          // Modo Ronda Rápida (Chamada por Exceção): TODOS iniciam como "presente" por padrão
          initialMap[s.id] = {
            status: 'presente',
            durationDays: 1,
          };
        }
      }
    });

    setModalAttendanceState(initialMap);
    setModalStudentSearch('');
    setModalRiskFilter('todos');
    setActiveModalClass(cls);
  };

  // Status changes inside modal
  const handleModalStatusChange = (studentId: string, status: AttendanceStatus) => {
    setModalAttendanceState(prev => {
      const current = prev[studentId];
      const medDays = current?.medicalDays || (current?.status === 'atestado_medico' ? current?.durationDays : 1) || 1;
      const justDays = current?.justificationDays || (current?.status === 'falta_justificada' ? current?.durationDays : 1) || 1;

      return {
        ...prev,
        [studentId]: {
          ...current,
          status,
          durationDays: status === 'atestado_medico' ? medDays : status === 'falta_justificada' ? justDays : 1,
          medicalDays: status === 'atestado_medico' ? medDays : undefined,
          medicalDayCurrent: status === 'atestado_medico' ? (current?.medicalDayCurrent || 1) : undefined,
          medicalDaysRemaining: status === 'atestado_medico' ? Math.max(0, medDays - (current?.medicalDayCurrent || 1)) : undefined,
          medicalCertificate: status === 'atestado_medico' 
            ? (current?.medicalCertificate || formatMedicalDaysInfo(current?.medicalDayCurrent || 1, medDays))
            : undefined,
          justificationDays: status === 'falta_justificada' ? justDays : undefined,
          justificationDayCurrent: status === 'falta_justificada' ? (current?.justificationDayCurrent || 1) : undefined,
          justificationDaysRemaining: status === 'falta_justificada' ? Math.max(0, justDays - (current?.justificationDayCurrent || 1)) : undefined,
        },
      };
    });
  };

  const handleModalJustificationChange = (studentId: string, text: string) => {
    setModalAttendanceState(prev => ({
      ...prev,
      [studentId]: {
        ...prev[studentId],
        justification: text,
      },
    }));
  };

  const handleModalJustificationDaysChange = (studentId: string, days: number) => {
    const cleanDays = Math.max(1, days);
    setModalAttendanceState(prev => {
      const current = prev[studentId];
      const curDay = current?.justificationDayCurrent || 1;
      const rem = Math.max(0, cleanDays - curDay);
      return {
        ...prev,
        [studentId]: {
          ...current,
          justificationDays: cleanDays,
          durationDays: cleanDays,
          justificationDayCurrent: curDay,
          justificationDaysRemaining: rem,
        },
      };
    });
  };

  const handleModalMedicalDaysChange = (studentId: string, days: number) => {
    const cleanDays = Math.max(1, days);
    setModalAttendanceState(prev => {
      const current = prev[studentId];
      const curDay = current?.medicalDayCurrent || 1;
      const rem = Math.max(0, cleanDays - curDay);
      return {
        ...prev,
        [studentId]: {
          ...current,
          medicalDays: cleanDays,
          durationDays: cleanDays,
          medicalDayCurrent: curDay,
          medicalDaysRemaining: rem,
          medicalCertificate: `${cleanDays} dia(s) de atestado • ${formatMedicalDaysInfo(curDay, cleanDays)}`,
        },
      };
    });
  };

  const handleUnlockStudentInModal = (studentId: string) => {
    setModalAttendanceState(prev => ({
      ...prev,
      [studentId]: {
        ...prev[studentId],
        lockOverridden: true,
      },
    }));
  };

  const handleQuickTogglePresentAbsent = (studentId: string) => {
    setModalAttendanceState(prev => {
      const current = prev[studentId];
      if (current?.lockedReason && !current.lockOverridden) {
        return prev;
      }
      const nextStatus: AttendanceStatus =
        current?.status === 'falta_injustificada' ? 'presente' : 'falta_injustificada';
      return {
        ...prev,
        [studentId]: {
          ...current,
          status: nextStatus,
          durationDays: 1,
          medicalDays: undefined,
          medicalDayCurrent: undefined,
          medicalDaysRemaining: undefined,
          medicalCertificate: undefined,
          justificationDays: undefined,
          justificationDayCurrent: undefined,
          justificationDaysRemaining: undefined,
        },
      };
    });
  };

  const handleModalMarkAllPresent = () => {
    if (!activeModalClass) return;
    const classStudents = students.filter(s => isStudentInClass(s, activeModalClass));
    const allStoredRecords = storageService.getAttendanceRecords();

    setModalAttendanceState(prev => {
      const updated = { ...prev };
      classStudents.forEach(s => {
        // Preserva estudantes bloqueados (atestado vigente ou registro na Portaria) e justificativas ativas
        if (updated[s.id]?.lockedReason && !updated[s.id]?.lockOverridden) {
          return;
        }
        const activeAbs = findActiveAbsenceForDate(allStoredRecords, s.id, selectedDate);
        if (activeAbs) {
          return;
        }
        updated[s.id] = { status: 'presente', durationDays: 1 };
      });
      return updated;
    });
  };

  // Trigger modal save (with confirmation if editing already recorded attendance)
  const handleTriggerSaveModalAttendance = (advanceToNext = false) => {
    if (!activeModalClass) return;
    const classStudents = students.filter(s => isStudentInClass(s, activeModalClass));
    const classRecords = dailyRecords.filter(
      r => isSameDay(r.date, selectedDate) && isRecordInClass(r, activeModalClass)
    );
    const isAlreadyRecorded = isClassAttendanceCompleted(classRecords, classStudents);
    setPendingAdvanceAfterEdit(advanceToNext);
    if (isAlreadyRecorded) {
      setIsEditConfirmOpen(true);
    } else {
      void executeSaveModalAttendance(advanceToNext);
    }
  };

  // Submit modal attendance and optionally advance immediately to the next pending class (Modo Ronda Rápida)
  const executeSaveModalAttendance = async (advanceToNextParam?: boolean) => {
    if (!activeModalClass || isArchived) return;
    const shouldAdvance =
      typeof advanceToNextParam === 'boolean' ? advanceToNextParam : pendingAdvanceAfterEdit;
    const savedClass = activeModalClass;

    setIsSubmittingModal(true);
    setIsEditConfirmOpen(false);

    try {
      // 1. Apaga prévia e explicitamente os registros antigos desta turma nesta data (local + Firestore isolado por schoolId)
      await storageService.deleteAttendanceByDate(selectedDate, savedClass.id);

      const classStudents = students.filter(s => isStudentInClass(s, savedClass));
      const items = classStudents.map(s => {
        const entry = modalAttendanceState[s.id] || { status: 'presente' as AttendanceStatus, durationDays: 1 };
        const duration = entry.status === 'atestado_medico'
          ? (entry.medicalDays || entry.durationDays || 1)
          : entry.status === 'falta_justificada'
          ? (entry.justificationDays || entry.durationDays || 1)
          : 1;

        return {
          studentId: s.id,
          studentName: s.name,
          className: s.className || savedClass.name,
          status: entry.status,
          durationDays: duration,
          justification: entry.justification,
          justificationDays: entry.justificationDays,
          justificationDayCurrent: entry.justificationDayCurrent,
          justificationDaysRemaining: entry.justificationDaysRemaining,
          justificationStartDate: entry.justificationStartDate,
          justificationEndDate: entry.justificationEndDate,
          medicalCertificate: entry.medicalCertificate,
          medicalDays: entry.medicalDays,
          medicalDayCurrent: entry.medicalDayCurrent,
          medicalDaysRemaining: entry.medicalDaysRemaining,
          medicalStartDate: entry.medicalStartDate,
          medicalEndDate: entry.medicalEndDate,
        };
      });

      // Atualização otimista imediata para que a barra de progresso e o card da turma atualizem instantaneamente
      const optimisticRecords: AttendanceRecord[] = items.length > 0
        ? items.map(item => ({
            id: `att-opt-${Date.now()}-${item.studentId}`,
            studentId: item.studentId,
            studentName: item.studentName || 'Estudante',
            classId: savedClass.id,
            className: savedClass.name,
            date: selectedDate,
            status: item.status,
            durationDays: item.durationDays,
            justification: item.justification,
            justificationDays: item.justificationDays,
            justificationDayCurrent: item.justificationDayCurrent,
            justificationDaysRemaining: item.justificationDaysRemaining,
            justificationStartDate: item.justificationStartDate,
            justificationEndDate: item.justificationEndDate,
            medicalCertificate: item.medicalCertificate,
            medicalDays: item.medicalDays,
            medicalDayCurrent: item.medicalDayCurrent,
            medicalDaysRemaining: item.medicalDaysRemaining,
            medicalStartDate: item.medicalStartDate,
            medicalEndDate: item.medicalEndDate,
            recordedBy: teacherName,
            recordedAt: new Date().toISOString(),
          }))
        : [{
            id: `att-cls-${savedClass.id}-${selectedDate}`,
            studentId: `cls-marker-${savedClass.id}`,
            studentName: `Turma ${savedClass.name} (Chamada Concluída)`,
            classId: savedClass.id,
            className: savedClass.name,
            date: selectedDate,
            status: 'presente',
            durationDays: 1,
            isCountedAsAbsence: false,
            recordedBy: teacherName,
            recordedAt: new Date().toISOString(),
            justification: 'Frequência da turma registrada',
          }];

      const nextDailyRecordsOptimistic = [
        ...dailyRecords.filter(r => !(isSameDay(r.date, selectedDate) && isRecordInClass(r, savedClass))),
        ...optimisticRecords,
      ];
      setDailyRecords(nextDailyRecordsOptimistic);

      const saveRes = await onSaveAttendance(items, savedClass.id, teacherName, selectedDate);
      // Reload daily records directly from Firestore/Demo store
      const freshRecords = (await loadDailyRecords(selectedDate, true)) || nextDailyRecordsOptimistic;

      // Calcula próximas turmas pendentes no turno ativo após salvar
      const scopeList =
        shiftFilter === 'todos' ? classes : classes.filter(c => c.shift === shiftFilter);
      const currentIdx = scopeList.findIndex(c => c.id === savedClass.id);
      const orderedCandidates =
        currentIdx >= 0
          ? [...scopeList.slice(currentIdx + 1), ...scopeList.slice(0, currentIdx)]
          : scopeList;

      const remainingPending = orderedCandidates.filter(c => {
        if (c.id === savedClass.id) return false;
        const cStudents = students.filter(s => isStudentInClass(s, c));
        const cRecords = freshRecords.filter(r => isSameDay(r.date, selectedDate) && isRecordInClass(r, c));
        return !isClassAttendanceCompleted(cRecords, cStudents);
      });

      const nextClassToOpen = remainingPending[0] || null;
      const formattedDate = new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR');

      if (saveRes && saveRes.cloudSynced === false) {
        setSaveErrorMsg(
          `Frequência da turma "${savedClass.name}" (${formattedDate}) salva apenas localmente, mas falhou ao enviar para o Firebase.`
        );
        setTimeout(() => setSaveErrorMsg(null), 9000);
      } else {
        setSaveSuccessMsg(
          shouldAdvance && nextClassToOpen
            ? `Turma "${savedClass.name}" salva! Avançando para "${nextClassToOpen.name}"...`
            : `Frequência da turma "${savedClass.name}" (${formattedDate}) gravada com sucesso!`
        );
        setTimeout(() => setSaveSuccessMsg(null), 5000);
      }

      if (shouldAdvance && nextClassToOpen) {
        // Avança instantaneamente para a próxima turma pendente da Ronda Rápida
        handleOpenAttendanceModal(nextClassToOpen, freshRecords, dailyGateRecords);
      } else {
        setActiveModalClass(null);
        // Se acabou de concluir a última turma pendente do turno/dia, exibe automaticamente o resumo acionável da Ronda
        if (remainingPending.length === 0 && scopeList.length > 0) {
          setShowRondaSummaryCard(true);
        }
      }
    } catch (err) {
      console.error('Erro ao registrar/substituir frequência:', err);
      setSaveErrorMsg('Erro ao registrar frequência. Tente novamente.');
      setTimeout(() => setSaveErrorMsg(null), 6000);
    } finally {
      setIsSubmittingModal(false);
      setPendingAdvanceAfterEdit(false);
    }
  };

  // Class filtering for the grid
  const filteredClasses = useMemo(() => {
    return classes.filter(cls => {
      const matchesSearch =
        cls.name.toLowerCase().includes(classSearch.toLowerCase()) ||
        cls.id.toLowerCase().includes(classSearch.toLowerCase());
      const matchesShift = shiftFilter === 'todos' || cls.shift === shiftFilter;

      const classStudents = students.filter(s => isStudentInClass(s, cls));
      const classRecords = dailyRecords.filter(r => isSameDay(r.date, selectedDate) && isRecordInClass(r, cls));
      const isRecorded = isClassAttendanceCompleted(classRecords, classStudents);

      let matchesStatus = true;
      if (statusFilter === 'realizadas') {
        matchesStatus = isRecorded;
      } else if (statusFilter === 'pendentes') {
        matchesStatus = !isRecorded;
      }

      return matchesSearch && matchesShift && matchesStatus;
    });
  }, [classes, students, classSearch, shiftFilter, statusFilter, dailyRecords, selectedDate]);

  // Shift-scoped progress statistics (Progresso do turno / dia)
  const shiftScopedClasses = useMemo(() => {
    if (shiftFilter === 'todos') return classes;
    return classes.filter(c => c.shift === shiftFilter);
  }, [classes, shiftFilter]);

  const {
    totalClassesCount,
    recordedClassesCount,
    pendingClassesList,
    pendingClassesCount,
    progressPercent,
  } = useMemo(() => {
    const pending: SchoolClass[] = [];
    let recorded = 0;
    shiftScopedClasses.forEach(c => {
      const classStudents = students.filter(s => isStudentInClass(s, c));
      const classRecords = dailyRecords.filter(
        r => isSameDay(r.date, selectedDate) && isRecordInClass(r, c)
      );
      if (isClassAttendanceCompleted(classRecords, classStudents)) {
        recorded++;
      } else {
        pending.push(c);
      }
    });
    const total = shiftScopedClasses.length;
    const pct = total > 0 ? Math.round((recorded / total) * 100) : 0;
    return {
      totalClassesCount: total,
      recordedClassesCount: recorded,
      pendingClassesList: pending,
      pendingClassesCount: pending.length,
      progressPercent: pct,
    };
  }, [shiftScopedClasses, students, dailyRecords, selectedDate]);

  // Next pending class relative to currently open modal (for "Salvar e Avançar para Próxima Turma")
  const nextPendingClassForModal = useMemo(() => {
    if (!activeModalClass) return null;
    const idx = shiftScopedClasses.findIndex(c => c.id === activeModalClass.id);
    const ordered =
      idx >= 0
        ? [...shiftScopedClasses.slice(idx + 1), ...shiftScopedClasses.slice(0, idx)]
        : shiftScopedClasses;
    return (
      ordered.find(c => {
        if (c.id === activeModalClass.id) return false;
        const cStudents = students.filter(s => isStudentInClass(s, c));
        const cRecords = dailyRecords.filter(
          r => isSameDay(r.date, selectedDate) && isRecordInClass(r, c)
        );
        return !isClassAttendanceCompleted(cRecords, cStudents);
      }) || null
    );
  }, [activeModalClass, shiftScopedClasses, students, dailyRecords, selectedDate]);

  // Resumo acionável da Ronda (ausentes hoje + alunos que atingiram critério de alerta para Busca Ativa)
  const rondaSummary = useMemo(() => {
    const scopedClassIds = new Set(shiftScopedClasses.map(c => c.id));
    const absentMap = new Map<string, { student: Student; record: AttendanceRecord }>();

    dailyRecords
      .filter(
        r =>
          isSameDay(r.date, selectedDate) &&
          r.status === 'falta_injustificada' &&
          !r.studentId.startsWith('cls-marker-')
      )
      .forEach(rec => {
        const st = students.find(s => s.id === rec.studentId);
        if (!st) return;
        const inScope =
          shiftFilter === 'todos' ||
          scopedClassIds.has(st.classId) ||
          shiftScopedClasses.some(c => isStudentInClass(st, c));
        if (!inScope) return;
        absentMap.set(st.id, { student: st, record: rec });
      });

    const absentList = Array.from(absentMap.values());
    const alertCriteriaList = absentList.filter(({ student }) => {
      return (
        (student.consecutiveAbsences || 0) >= 2 ||
        student.riskLevel === 'alto' ||
        student.riskLevel === 'critico' ||
        (typeof student.attendanceRate === 'number' && student.attendanceRate < 80) ||
        student.status === 'alerta' ||
        student.status === 'evasao_iminente' ||
        student.status === 'em_busca_ativa'
      );
    });

    return {
      absentList,
      alertCriteriaList,
      absentCount: absentList.length,
      alertCount: alertCriteriaList.length,
    };
  }, [dailyRecords, selectedDate, students, shiftScopedClasses, shiftFilter]);

  // Modal active students filtered
  const activeClassStudents = useMemo(() => {
    if (!activeModalClass) return [];
    return students.filter(s => isStudentInClass(s, activeModalClass));
  }, [activeModalClass, students]);

  const filteredModalStudents = useMemo(() => {
    return activeClassStudents.filter(s => {
      const q = modalStudentSearch.toLowerCase().trim();
      const matchesSearch =
        !q ||
        s.name.toLowerCase().includes(q) ||
        s.ra.toLowerCase().includes(q) ||
        s.guardianName.toLowerCase().includes(q);

      const matchesRisk = modalRiskFilter === 'todos' || s.riskLevel === modalRiskFilter;
      return matchesSearch && matchesRisk;
    });
  }, [activeClassStudents, modalStudentSearch, modalRiskFilter]);

  // Counts inside active modal
  const modalCounts = useMemo(() => {
    const values = Object.values(modalAttendanceState) as Array<{
      status: AttendanceStatus;
      durationDays?: number;
      justification?: string;
      medicalDays?: number;
      medicalCertificate?: string;
    }>;
    return {
      presentes: values.filter(v => v.status === 'presente').length,
      faltasInjust: values.filter(v => v.status === 'falta_injustificada').length,
      faltasJustif: values.filter(v => v.status === 'falta_justificada').length,
      atestados: values.filter(v => v.status === 'atestado_medico').length,
      atrasos: values.filter(v => v.status === 'atraso').length,
    };
  }, [modalAttendanceState]);

  const activeCalendar = useMemo(
    () => storageService.getSchoolCalendar(undefined, activeYear),
    [selectedDate, activeYear]
  );
  const selectedDateCalStatus = useMemo(
    () => getCalendarDayStatus(selectedDate, activeCalendar),
    [selectedDate, activeCalendar]
  );

  // Grade Consolidada do Fluxo AOE para a data selecionada (alimentada pela Etapa 6)
  const aoeTimetableData = useMemo(() => {
    const ws = storageService.getTimetableWorkspace(undefined, activeYear);
    const effective = resolveEffectiveWeekdayForDate(selectedDate, activeCalendar);
    const allSlots: AoeConsolidatedSlot[] =
      ws.aoeDailyFlowSnapshot && ws.aoeDailyFlowSnapshot.length > 0
        ? ws.aoeDailyFlowSnapshot
        : buildAoeDailyFlowSnapshot(ws, classes);

    const daySlots =
      effective.dayOfWeek && effective.dayOfWeek >= 1 && effective.dayOfWeek <= 5
        ? allSlots.filter(s => s.dayOfWeek === effective.dayOfWeek)
        : [];

    const byClassId = new Map<string, AoeConsolidatedSlot[]>();
    const byClassName = new Map<string, AoeConsolidatedSlot[]>();
    for (const slot of daySlots) {
      const listById = byClassId.get(slot.classId) || [];
      listById.push(slot);
      byClassId.set(slot.classId, listById);

      const normName = (slot.className || '').trim().toLowerCase();
      if (normName) {
        const listByName = byClassName.get(normName) || [];
        listByName.push(slot);
        byClassName.set(normName, listByName);
      }
    }
    byClassId.forEach(list => list.sort((a, b) => a.periodNumber - b.periodNumber));
    byClassName.forEach(list => list.sort((a, b) => a.periodNumber - b.periodNumber));

    const getSlotsForClass = (cls: SchoolClass): AoeConsolidatedSlot[] =>
      byClassId.get(cls.id) || byClassName.get(cls.name.trim().toLowerCase()) || [];

    const dayLabel =
      effective.equivalentWeekdayLabel ||
      WEEKDAYS.find(w => w.id === effective.dayOfWeek)?.label ||
      'Sem grade letiva';

    return {
      isOfficial: Boolean(ws.publishedAt),
      protocol: ws.publishedProtocol,
      publishedAt: ws.publishedAt,
      dayOfWeek: effective.dayOfWeek,
      dayLabel,
      daySlots,
      getSlotsForClass,
    };
  }, [selectedDate, activeCalendar, activeYear, classes, timetableSyncVersion, timetableRefreshTick]);

  // Todos os registros sincronizados da escola (usado no pop-up Consultar de cada card de turma)
  const allSchoolAttendanceRecords = useMemo(() => {
    const sId = storageService.getActiveSchoolId();
    return storageService.getAttendanceRecords(undefined, undefined, sId, activeYear);
  }, [dailyRecords, selectedDate, activeYear]);

  // Dados computados para o Pop-up de Consulta (Somente Leitura) do Card da Turma
  const handleOpenConsultModal = (cls: SchoolClass) => {
    setConsultModalSearch('');
    setConsultModalStatusFilter('todos');
    setConsultModalClass(cls);
  };

  const consultModalData = useMemo(() => {
    if (!consultModalClass) return null;
    const classStudents = students
      .filter(s => isStudentInClass(s, consultModalClass))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

    const classRecordsOnDate = dailyRecords.filter(
      r => isSameDay(r.date, selectedDate) && isRecordInClass(r, consultModalClass)
    );

    const gateRecordsOnDate = dailyGateRecords.filter(g => isSameDay(g.date, selectedDate));

    const rows = classStudents.map(student => {
      const directRec =
        classRecordsOnDate.find(r => r.studentId === student.id) ||
        dailyRecords.find(r => isSameDay(r.date, selectedDate) && r.studentId === student.id);
      const activeAbsence = !directRec
        ? findActiveAbsenceForDate(allSchoolAttendanceRecords, student.id, selectedDate)
        : null;
      const record = directRec || activeAbsence || null;

      const lateGate =
        gateRecordsOnDate.find(g => g.studentId === student.id && g.type === 'entrada_tardia') ||
        null;
      const earlyExitGate =
        gateRecordsOnDate.find(g => g.studentId === student.id && g.type === 'saida_antecipada') ||
        null;

      const rawStatus = (record?.status as AttendanceStatus | undefined) || null;
      const isLate =
        rawStatus === 'atraso' || (Boolean(lateGate) && rawStatus !== 'atestado_medico');
      const hasEarlyExit = Boolean(earlyExitGate);

      const effectiveStatus: AttendanceStatus | null = isLate
        ? 'atraso'
        : rawStatus || (hasEarlyExit ? 'presente' : null);

      return {
        student,
        record,
        status: effectiveStatus,
        isLate,
        hasEarlyExit,
        lateGate,
        earlyExitGate,
      };
    });

    const recordedBy =
      classRecordsOnDate.find(r => r.recordedBy)?.recordedBy ||
      rows.find(r => r.record?.recordedBy)?.record?.recordedBy ||
      rows.find(r => r.lateGate?.recordedBy)?.lateGate?.recordedBy ||
      rows.find(r => r.earlyExitGate?.recordedBy)?.earlyExitGate?.recordedBy ||
      'Registro não identificado';

    const counts = {
      total: rows.length,
      presentes: rows.filter(r => r.status === 'presente').length,
      atrasos: rows.filter(r => r.isLate).length,
      saidasAntecipadas: rows.filter(r => r.hasEarlyExit).length,
      faltasInjust: rows.filter(r => r.status === 'falta_injustificada').length,
      faltasJustif: rows.filter(r => r.status === 'falta_justificada').length,
      atestados: rows.filter(r => r.status === 'atestado_medico').length,
      semRegistro: rows.filter(r => !r.status && !r.hasEarlyExit).length,
    };

    const q = consultModalSearch.toLowerCase().trim();
    const filteredRows = rows.filter(r => {
      const matchesSearch =
        !q ||
        r.student.name.toLowerCase().includes(q) ||
        (r.student.ra || '').toLowerCase().includes(q);
      const matchesStatus =
        consultModalStatusFilter === 'todos' ||
        (consultModalStatusFilter === 'sem_registro'
          ? !r.status && !r.hasEarlyExit
          : consultModalStatusFilter === 'atraso'
          ? r.isLate
          : consultModalStatusFilter === 'saida_antecipada'
          ? r.hasEarlyExit
          : r.status === consultModalStatusFilter);
      return matchesSearch && matchesStatus;
    });

    return {
      rows,
      filteredRows,
      counts,
      recordedBy,
    };
  }, [
    consultModalClass,
    students,
    dailyRecords,
    dailyGateRecords,
    selectedDate,
    allSchoolAttendanceRecords,
    consultModalSearch,
    consultModalStatusFilter,
  ]);

  return (
    <div className="space-y-6">
      {/* Header and Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-5">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-base font-bold text-slate-900 tracking-tight">
              Frequência Diária
            </h2>
            <InfoTooltip
              title="Lançamento de Frequência Escolar"
              content="Selecione a turma abaixo para lançar, atualizar ou consultar a chamada diária, registrar justificativas ou protocolar atestados médicos."
            />
            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${
              selectedDateCalStatus.isSchoolDay
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}>
              {selectedDateCalStatus.reason}
            </span>
          </div>

          {/* Date & Responsible Form */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 shadow-2xs">
              <Calendar className="w-4 h-4 text-indigo-600 shrink-0" />
              <div className="flex flex-col">
                <span className="text-[10px] font-bold uppercase text-slate-400">Data da Chamada</span>
                <input
                  type="date"
                  value={selectedDate}
                  onChange={e => setSelectedDate(e.target.value)}
                  className="text-xs font-bold text-slate-800 bg-transparent focus:outline-hidden cursor-pointer"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 shadow-2xs">
              <UserCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <div className="flex flex-col">
                <span className="text-[10px] font-bold uppercase text-slate-400">Responsável</span>
                <input
                  type="text"
                  value={teacherName}
                  onChange={e => setTeacherName(e.target.value)}
                  placeholder="Nome do servidor"
                  className="text-xs font-bold text-slate-800 bg-transparent focus:outline-hidden w-36 sm:w-44"
                />
              </div>
            </div>

            {/* Botão de Excluir Registros do Dia Selecionado */}
            <button
              type="button"
              onClick={() => handleOpenDeleteModal(null)}
              className="px-3 py-2.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all shadow-2xs active:scale-95"
              title={`Excluir todos os registros de frequência lançados em ${new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}`}
            >
              <Trash2 className="w-3.5 h-3.5 text-rose-600 shrink-0" />
              <span>Excluir dia</span>
            </button>
          </div>
        </div>

        {/* Status Toast Notification */}
        {saveSuccessMsg && (
          <div className="mt-4 p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl flex items-center justify-between gap-3 animate-in fade-in duration-200">
            <div className="flex items-center gap-2 text-xs font-bold">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{saveSuccessMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setSaveSuccessMsg(null)}
              className="text-emerald-700 hover:text-emerald-900 text-xs font-semibold cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {saveErrorMsg && (
          <div className="mt-4 p-3 bg-rose-50 border border-rose-200 text-rose-900 rounded-xl flex items-center justify-between gap-3 animate-in fade-in duration-200">
            <div className="flex items-center gap-2 text-xs font-bold">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{saveErrorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setSaveErrorMsg(null)}
              className="text-rose-700 hover:text-rose-900 text-xs font-semibold cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Indicador de Progresso do Turno + Modo Ronda Rápida da AOE */}
        <div className="mt-5 bg-indigo-50/60 border border-indigo-200/80 rounded-xl p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-indigo-950 font-semibold">
                <Zap className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>
                  Frequência Diária {shiftFilter === 'todos' ? '(Todos os Turnos)' : `(Turno: ${shiftFilter})`} —{' '}
                  {new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}:
                </span>
                <span className="font-extrabold text-indigo-700 tabular-nums">
                  {recordedClassesCount} de {totalClassesCount} turmas conferidas{' '}
                  {selectedDate === todayStr ? 'hoje' : 'nesta data'}
                </span>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white text-indigo-700 border border-indigo-200 tabular-nums">
                  {progressPercent}%
                </span>
              </div>

              <div className="w-full h-2 rounded-full bg-indigo-100 overflow-hidden max-w-xl">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    pendingClassesCount === 0 && totalClassesCount > 0 ? 'bg-emerald-500' : 'bg-indigo-600'
                  }`}
                  style={{ width: `${Math.min(100, progressPercent)}%` }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {pendingClassesList.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleOpenAttendanceModal(pendingClassesList[0])}
                  className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer transition-all active:scale-95"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>
                    {recordedClassesCount === 0
                      ? `Iniciar Frequência (${pendingClassesList[0].name})`
                      : `Próxima: ${pendingClassesList[0].name}`}
                  </span>
                </button>
              )}

              {aoeTimetableData.daySlots.length > 0 && (
                <button
                  type="button"
                  onClick={() => setAoeScheduleModalClassId('__all__')}
                  className="px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all active:scale-95"
                  title={
                    aoeTimetableData.isOfficial
                      ? `Grade Oficial Ativa (${aoeTimetableData.protocol || 'Confirmada'}) — ${aoeTimetableData.dayLabel}`
                      : `Grade prevista para ${aoeTimetableData.dayLabel}`
                  }
                >
                  <BookOpen className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Grade do Dia</span>
                  {aoeTimetableData.isOfficial && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowRondaSummaryCard(true)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 border cursor-pointer transition-all active:scale-95 ${
                  pendingClassesCount === 0 && totalClassesCount > 0
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600 shadow-xs'
                    : 'bg-white hover:bg-emerald-50 text-emerald-800 border-emerald-300'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Concluir Frequência</span>
              </button>
            </div>
          </div>

          {/* Destaque clicável das turmas que ainda faltam conferir */}
          {pendingClassesList.length > 0 ? (
            <div className="pt-2 border-t border-indigo-100 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-amber-800 flex items-center gap-1 mr-1">
                <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>Faltam conferir ({pendingClassesCount}):</span>
              </span>
              {pendingClassesList.map(cls => (
                <button
                  key={cls.id}
                  type="button"
                  onClick={() => handleOpenAttendanceModal(cls)}
                  className="px-2 py-0.5 rounded-md bg-white hover:bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-bold transition-colors cursor-pointer"
                  title={`Abrir Frequência Diária da turma ${cls.name}`}
                >
                  {cls.name}
                </button>
              ))}
            </div>
          ) : (
            totalClassesCount > 0 && (
              <div className="pt-2 border-t border-indigo-100 flex items-center gap-1.5 text-xs font-bold text-emerald-800">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Todas as {totalClassesCount} turmas já foram conferidas!</span>
              </div>
            )
          )}
        </div>

        {/* Card de Resumo Acionável: Gatilho Direto para a Busca Ativa */}
        {showRondaSummaryCard && (
          <div className="mt-4 bg-gradient-to-r from-emerald-50 via-white to-rose-50/70 border-2 border-emerald-300 rounded-2xl p-4 sm:p-5 shadow-sm animate-in fade-in duration-200 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                      Gatilho Busca Ativa
                    </span>
                    {pendingClassesCount > 0 && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                        {pendingClassesCount} turma(s) ainda pendente(s)
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm sm:text-base font-black text-slate-900 mt-1">
                    Frequência Diária concluída: {rondaSummary.absentCount}{' '}
                    {rondaSummary.absentCount === 1 ? 'ausente' : 'ausentes'}{' '}
                    {selectedDate === todayStr ? 'hoje' : `em ${new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}`} —{' '}
                    <span className="text-rose-700">
                      {rondaSummary.alertCount}{' '}
                      {rondaSummary.alertCount === 1
                        ? 'aluno atingiu critério de alerta'
                        : 'alunos atingiram critério de alerta'}
                    </span>
                    . Abrir fila de Busca Ativa agora?
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Critério: 2+ faltas seguidas, frequência &lt; 80% ou risco Alto/Crítico.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {(rondaSummary.alertCount > 0 || rondaSummary.absentCount > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetIds =
                        rondaSummary.alertCount > 0
                          ? rondaSummary.alertCriteriaList.map(i => i.student.id)
                          : rondaSummary.absentList.map(i => i.student.id);
                      if (onOpenBuscaAtivaFiltered) {
                        onOpenBuscaAtivaFiltered(targetIds, selectedDate);
                      } else if (onGoToAlerts) {
                        onGoToAlerts();
                      }
                    }}
                    className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold flex items-center gap-2 shadow-sm cursor-pointer transition-all active:scale-95"
                  >
                    <span>
                      {rondaSummary.alertCount > 0
                        ? `Abrir Busca Ativa (${rondaSummary.alertCount})`
                        : `Ver Ausentes (${rondaSummary.absentCount})`}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowRondaSummaryCard(false)}
                  className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                  title="Fechar resumo da frequência"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {rondaSummary.alertCriteriaList.length > 0 && (
              <div className="pt-2.5 border-t border-emerald-200/70 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-rose-800 mr-1">
                  Prioridade imediata:
                </span>
                {rondaSummary.alertCriteriaList.slice(0, 8).map(({ student }) => (
                  <button
                    key={student.id}
                    type="button"
                    onClick={() => onOpenStudentDetail(student.id)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-rose-200 hover:border-rose-400 text-[11px] font-semibold text-slate-800 cursor-pointer"
                  >
                    <span>{student.name}</span>
                    <span className="text-slate-400">({student.className})</span>
                    {student.consecutiveAbsences > 0 && (
                      <span className="text-rose-700 font-bold">
                        · {student.consecutiveAbsences}d
                      </span>
                    )}
                  </button>
                ))}
                {rondaSummary.alertCriteriaList.length > 8 && (
                  <span className="text-[11px] font-semibold text-rose-700">
                    +{rondaSummary.alertCriteriaList.length - 8} aluno(s)
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Filter Bar for Class Cards */}
        <div className="mt-5 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={classSearch}
                  onChange={e => setClassSearch(e.target.value)}
                  placeholder="Buscar turma..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500 font-medium"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Shift Filter */}
                <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
                  {['todos', 'Manhã', 'Tarde', 'Integral'].map(sh => (
                    <button
                      key={sh}
                      type="button"
                      onClick={() => setShiftFilter(sh)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        shiftFilter === sh
                          ? 'bg-white text-indigo-700 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {sh === 'todos' ? 'Todos' : sh}
                    </button>
                  ))}
                </div>

                {/* Status Filter */}
                <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
                  {[
                    { id: 'todos', label: 'Todas' },
                    { id: 'realizadas', label: 'Realizadas' },
                    { id: 'pendentes', label: 'Pendentes' },
                  ].map(st => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setStatusFilter(st.id as any)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        statusFilter === st.id
                          ? 'bg-white text-indigo-700 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
              </div>
            </div>
        </div>
      </div>

      {/* Grid of All Classes */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {filteredClasses.length === 0 ? (
          <div className="col-span-full bg-white rounded-2xl border border-slate-200 p-12 text-center text-slate-400">
            <School className="w-10 h-10 mx-auto text-slate-300 mb-2" />
            <p className="font-semibold text-sm text-slate-600">Nenhuma turma encontrada.</p>
            {(classSearch || shiftFilter !== 'todos' || statusFilter !== 'todos') && (
              <button
                type="button"
                onClick={() => {
                  setClassSearch('');
                  setShiftFilter('todos');
                  setStatusFilter('todos');
                }}
                className="mt-3 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
              >
                Limpar filtros
              </button>
            )}
          </div>
        ) : (
          filteredClasses.map(cls => {
            const classStudents = students.filter(s => isStudentInClass(s, cls));
            const classRecords = dailyRecords.filter(r => isSameDay(r.date, selectedDate) && isRecordInClass(r, cls));
            const isRecorded = isClassAttendanceCompleted(classRecords, classStudents);

            const presentCount = classRecords.filter(
              r => r.status === 'presente' || r.status === 'atraso'
            ).length;
            const unjustifiedCount = classRecords.filter(r => r.status === 'falta_injustificada').length;
            const justifiedCount = classRecords.filter(r => r.status === 'falta_justificada').length;
            const medicalCount = classRecords.filter(r => r.status === 'atestado_medico').length;
            const absentCount = unjustifiedCount + justifiedCount + medicalCount;
            const totalDocumented = justifiedCount + medicalCount;

            const classStudentIds = new Set(classStudents.map(s => s.id));
            const classGateOnDate = dailyGateRecords.filter(
              g =>
                isSameDay(g.date, selectedDate) &&
                (classStudentIds.has(g.studentId) ||
                  g.classId === cls.id ||
                  g.className === cls.name)
            );
            const lateStudentIds = new Set<string>();
            classRecords.forEach(r => {
              if (r.status === 'atraso') lateStudentIds.add(r.studentId);
            });
            classGateOnDate.forEach(g => {
              if (g.type === 'entrada_tardia') lateStudentIds.add(g.studentId);
            });
            const lateClassCount = lateStudentIds.size;
            const earlyExitClassCount = new Set(
              classGateOnDate.filter(g => g.type === 'saida_antecipada').map(g => g.studentId)
            ).size;
            const hasGateActivity = lateClassCount > 0 || earlyExitClassCount > 0;

            return (
              <div
                key={cls.id}
                className={`bg-white rounded-2xl border transition-all duration-200 flex flex-col justify-between p-5 hover:shadow-md ${
                  isRecorded
                    ? 'border-emerald-200 hover:border-emerald-300'
                    : 'border-slate-200 hover:border-indigo-300'
                }`}
              >
                <div>
                  {/* Top Bar of Card */}
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="font-black text-slate-900 text-base group-hover:text-indigo-600 transition-colors">
                        {cls.name}
                      </h2>
                      <span className="text-[11px] font-semibold text-slate-500">
                        Turno: {cls.shift}
                      </span>
                    </div>

                    <span
                      className={`text-[10px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider flex items-center gap-1 ${
                        isRecorded
                          ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                          : 'bg-amber-100 text-amber-800 border border-amber-200'
                      }`}
                    >
                      {isRecorded ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>Lançada</span>
                        </>
                      ) : (
                        <>
                          <Clock className="w-3 h-3" />
                          <span>Pendente</span>
                        </>
                      )}
                    </span>
                  </div>

                  {/* Student Count & Summary */}
                  <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-1.5 text-slate-600 font-medium">
                      <Users className="w-4 h-4 text-slate-400" />
                      <span><strong>{classStudents.length}</strong> alunos matriculados</span>
                    </div>
                  </div>

                  {/* Recorded Stats Preview */}
                  <div className="mt-2.5 space-y-1.5">
                    {isRecorded ? (
                      <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-100 text-[11px] text-emerald-900 flex items-center justify-between">
                        <span>Presentes: <strong>{presentCount}</strong></span>
                        <span>•</span>
                        <span>Ausentes: <strong className="text-rose-700">{absentCount}</strong></span>
                        <span>•</span>
                        <span>Total: <strong>{classRecords.length}</strong></span>
                      </div>
                    ) : (
                      <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-500 text-center">
                        Chamada ainda não realizada nesta data
                      </div>
                    )}

                    {hasGateActivity && (
                      <div className="p-2 rounded-xl bg-amber-50/80 border border-amber-200 text-[10px] text-amber-950 font-medium flex items-center justify-between gap-1.5 flex-wrap">
                        <span className="flex items-center gap-1">
                          <DoorOpen className="w-3 h-3 text-amber-700 shrink-0" />
                          <span>Entradas &amp; Saídas hoje:</span>
                        </span>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {lateClassCount > 0 && (
                            <span className="font-bold text-amber-800 bg-white px-1.5 py-0.2 rounded border border-amber-200">
                              {lateClassCount} Atraso(s)
                            </span>
                          )}
                          {earlyExitClassCount > 0 && (
                            <span className="font-bold text-purple-800 bg-white px-1.5 py-0.2 rounded border border-purple-200">
                              {earlyExitClassCount} Saída(s)
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {totalDocumented > 0 && (
                      <div className="p-2 rounded-xl bg-cyan-50/80 border border-cyan-200 text-[10px] text-cyan-950 font-medium flex items-center justify-between">
                        <span className="flex items-center gap-1">
                          <Stethoscope className="w-3 h-3 text-cyan-700 shrink-0" />
                          <span>Pré-preenchidos:</span>
                        </span>
                        <div className="flex items-center gap-1.5">
                          {medicalCount > 0 && (
                            <span className="font-bold text-cyan-800 bg-white px-1.5 py-0.2 rounded border border-cyan-200">
                              {medicalCount} Atestado(s)
                            </span>
                          )}
                          {justifiedCount > 0 && (
                            <span className="font-bold text-amber-800 bg-white px-1.5 py-0.2 rounded border border-amber-200">
                              {justifiedCount} Justificada(s)
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {(() => {
                      const classDaySlots = aoeTimetableData.getSlotsForClass(cls);
                      if (classDaySlots.length === 0) return null;
                      const awaitingCount = classDaySlots.filter(s => s.awaitingTeacher).length;
                      return (
                        <button
                          type="button"
                          onClick={() => setAoeScheduleModalClassId(cls.id)}
                          className="w-full p-2 rounded-xl bg-indigo-50/70 hover:bg-indigo-100/70 border border-indigo-200/80 text-[10px] text-indigo-950 font-medium flex items-center justify-between gap-1.5 transition-colors cursor-pointer text-left"
                          title={`Consultar aulas consolidadas de ${cls.name} (${aoeTimetableData.dayLabel})`}
                        >
                          <span className="flex items-center gap-1 truncate">
                            <BookOpen className="w-3 h-3 text-indigo-600 shrink-0" />
                            <span className="truncate">
                              Fluxo AOE: <strong>{classDaySlots.length} aula{classDaySlots.length !== 1 ? 's' : ''}</strong>
                            </span>
                          </span>
                          <span className="flex items-center gap-1 shrink-0">
                            {awaitingCount > 0 && (
                              <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 font-bold border border-amber-200">
                                {awaitingCount} vaga{awaitingCount !== 1 ? 's' : ''}
                              </span>
                            )}
                            <span className="font-bold text-indigo-700">Ver</span>
                          </span>
                        </button>
                      );
                    })()}
                  </div>
                </div>

                {/* Action Buttons to Open Pop-up / Consult / Delete */}
                <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
                  {!isArchived && (
                    <button
                      type="button"
                      onClick={() => handleOpenAttendanceModal(cls)}
                      className={`flex-1 min-w-[130px] py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all shadow-2xs active:scale-98 ${
                        isRecorded
                          ? 'bg-slate-100 hover:bg-emerald-600 hover:text-white text-slate-800'
                          : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                      }`}
                    >
                      <UserCheck className="w-4 h-4 shrink-0" />
                      <span>{isRecorded ? 'Editar Chamada' : 'Lançar Frequência'}</span>
                      <ChevronRight className="w-3.5 h-3.5 opacity-70 shrink-0" />
                    </button>
                  )}

                  {(isRecorded || classRecords.length > 0 || hasGateActivity || isArchived) && (
                    <button
                      type="button"
                      onClick={() => handleOpenConsultModal(cls)}
                      className={`${isArchived ? 'flex-1' : ''} py-2.5 px-3 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors shadow-2xs shrink-0`}
                      title={`Consultar lista de chamada da turma ${cls.name} (somente leitura)`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Consultar</span>
                    </button>
                  )}

                  {isRecorded && !isArchived && (
                    <button
                      type="button"
                      onClick={() => handleOpenDeleteModal(cls)}
                      className="p-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 cursor-pointer transition-colors shadow-2xs shrink-0"
                      title={`Excluir chamada da turma ${cls.name} para a data selecionada`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* ============================================================== */}
      {/* POP-UP MODAL: LANÇAR FREQUÊNCIA DA TURMA                       */}
      {/* ============================================================== */}
      {activeModalClass && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white shadow-xs">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-black text-base text-white">
                      Lançar Frequência — {activeModalClass.name}
                    </h2>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-800 text-indigo-200">
                      {activeModalClass.shift}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 mt-0.5">
                    Data: <strong>{new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}</strong> •
                    Responsável: <strong>{teacherName}</strong> • {activeClassStudents.length} estudantes
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setActiveModalClass(null)}
                className="text-slate-400 hover:text-white p-2 rounded-lg cursor-pointer transition-colors text-lg font-bold"
                title="Fechar pop-up sem salvar"
              >
                ✕
              </button>
            </div>

            {/* Fluxo AOE: Grade Consolidada da Turma nesta Data */}
            {(() => {
              const modalClassSlots = aoeTimetableData.getSlotsForClass(activeModalClass);
              if (modalClassSlots.length === 0) return null;
              return (
                <div className="px-5 py-2 bg-indigo-50/90 border-b border-indigo-200 flex items-center gap-2 overflow-x-auto shrink-0">
                  <span className="text-[10px] font-black uppercase tracking-wider text-indigo-800 whitespace-nowrap flex items-center gap-1 shrink-0">
                    <BookOpen className="w-3 h-3" />
                    <span>Grade ({aoeTimetableData.dayLabel}):</span>
                  </span>
                  {modalClassSlots.map(slot => (
                    <span
                      key={slot.id}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] whitespace-nowrap border shrink-0 ${
                        slot.awaitingTeacher
                          ? 'bg-amber-50 border-amber-300 text-amber-900 font-bold'
                          : 'bg-white border-indigo-200 text-slate-800 font-semibold'
                      }`}
                    >
                      <strong className="text-indigo-700">{slot.periodLabel}</strong>
                      <span>{slot.discipline}</span>
                      <span className="text-slate-400">·</span>
                      <span className={slot.awaitingTeacher ? 'text-amber-800 font-bold' : 'text-slate-600'}>
                        {slot.awaitingTeacher ? 'Aguardando Docente' : slot.teacherName}
                      </span>
                    </span>
                  ))}
                </div>
              );
            })()}

            {/* Modal Controls and Counters */}
            <div className="p-4 bg-slate-50 border-b border-slate-200 space-y-3 shrink-0">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={modalStudentSearch}
                    onChange={e => setModalStudentSearch(e.target.value)}
                    placeholder="Buscar nome ou RA..."
                    className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500 font-medium"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleModalMarkAllPresent}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer transition-colors active:scale-95"
                    title="Marcar todos os estudantes desta turma como presentes"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Todos Presentes</span>
                  </button>
                </div>
              </div>

              {/* Faixa informativa do Modo Ronda Rápida */}
              <div className="px-3 py-2 rounded-lg bg-indigo-50 border border-indigo-200 text-[11px] text-indigo-950 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold">
                  <Zap className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span>
                    <strong>Frequência Diária:</strong> toque no aluno para alternar entre Presente e Ausente.
                  </span>
                </div>
                {nextPendingClassForModal && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white text-indigo-700 border border-indigo-200">
                    Próxima: {nextPendingClassForModal.name}
                  </span>
                )}
              </div>

              {/* Tally Bar */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-slate-600 text-[11px]">Resumo Atual:</span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold text-[11px]">
                  {modalCounts.presentes} Presentes
                </span>
                <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 font-bold text-[11px]">
                  {modalCounts.faltasInjust} Ausentes (Injust.)
                </span>
                {modalCounts.atrasos > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 font-bold text-[11px]">
                    {modalCounts.atrasos} Atraso (Entradas &amp; Saídas)
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 font-bold text-[11px]">
                  {modalCounts.faltasJustif} Justificadas
                </span>
                <span className="px-2 py-0.5 rounded-md bg-cyan-100 text-cyan-800 font-bold text-[11px]">
                  {modalCounts.atestados} Atestados
                </span>
              </div>
            </div>

            {/* Scrollable Students List */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-2.5">
              {filteredModalStudents.length === 0 ? (
                <div className="p-8 text-center text-slate-400 text-xs">
                  Nenhum estudante encontrado.
                </div>
              ) : (
                filteredModalStudents.map(student => {
                  const currentItem = modalAttendanceState[student.id] || {
                    status: 'presente',
                    durationDays: 1,
                  };
                  const isLocked = Boolean(currentItem.lockedReason && !currentItem.lockOverridden);

                  return (
                    <div
                      key={student.id}
                      className={`p-3 rounded-xl border transition-all ${
                        isLocked
                          ? currentItem.lockedReason === 'atestado'
                            ? 'bg-cyan-50/70 border-cyan-300'
                            : 'bg-indigo-50/60 border-indigo-300'
                          : currentItem.status === 'presente'
                          ? 'bg-white border-slate-200 hover:border-indigo-300'
                          : currentItem.status === 'falta_injustificada'
                          ? 'bg-rose-50/70 border-rose-300'
                          : currentItem.status === 'falta_justificada'
                          ? 'bg-amber-50/60 border-amber-200'
                          : currentItem.status === 'atestado_medico'
                          ? 'bg-cyan-50/60 border-cyan-200'
                          : currentItem.status === 'atraso'
                          ? 'bg-indigo-50/60 border-indigo-200'
                          : 'bg-slate-100 border-slate-300'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        {/* Student Details — clicar na área do aluno alterna Presente <-> Ausente rapidamente se não bloqueado */}
                        <div
                          onClick={() => !isLocked && handleQuickTogglePresentAbsent(student.id)}
                          className={`flex-1 min-w-0 ${!isLocked ? 'cursor-pointer select-none' : ''}`}
                          title={
                            isLocked
                              ? currentItem.lockedLabel || 'Registro sinalizado automaticamente'
                              : 'Toque rápido para alternar entre Presente e Ausente'
                          }
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-slate-900 text-xs truncate">
                              {student.name}
                            </span>
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                onOpenStudentDetail(student.id);
                              }}
                              className="text-[10px] font-semibold text-indigo-600 hover:underline cursor-pointer"
                              title="Abrir Dossiê 360° do Estudante"
                            >
                              (Ficha)
                            </button>
                            {student.riskLevel === 'critico' && (
                              <span className="bg-rose-100 text-rose-800 text-[9px] font-black px-1.5 py-0.2 rounded border border-rose-200 shrink-0">
                                CRÍTICO
                              </span>
                            )}
                            {student.riskLevel === 'alto' && (
                              <span className="bg-amber-100 text-amber-800 text-[9px] font-bold px-1.5 py-0.2 rounded border border-amber-200 shrink-0">
                                ALERTA
                              </span>
                            )}
                            {currentItem.lockedLabel && (
                              <span
                                className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                                  currentItem.lockedReason === 'atestado'
                                    ? 'bg-cyan-100 text-cyan-900 border-cyan-300'
                                    : 'bg-indigo-100 text-indigo-900 border-indigo-300'
                                }`}
                              >
                                {isLocked ? (
                                  <Lock className="w-2.5 h-2.5 shrink-0" />
                                ) : (
                                  <DoorOpen className="w-2.5 h-2.5 shrink-0" />
                                )}
                                <span>{currentItem.lockedLabel}</span>
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                            RA: {student.ra} • Faltas consecutivas: {student.consecutiveAbsences || 0}
                          </div>
                        </div>

                        {/* Status Buttons (Bloqueado se atestado/portaria, com opção de desbloqueio manual) */}
                        {isLocked ? (
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold ${
                                currentItem.lockedReason === 'atestado'
                                  ? 'bg-cyan-600 text-white'
                                  : currentItem.lockedReason === 'portaria_atraso'
                                  ? 'bg-indigo-600 text-white'
                                  : 'bg-purple-600 text-white'
                              }`}
                            >
                              <Lock className="w-3.5 h-3.5" />
                              <span>
                                {currentItem.lockedReason === 'atestado'
                                  ? 'Atestado Vigente'
                                  : currentItem.lockedReason === 'portaria_atraso'
                                  ? 'Atraso (Entradas & Saídas)'
                                  : 'Saída Antec. (Presente)'}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => handleUnlockStudentInModal(student.id)}
                              title="Desbloquear este estudante para edição manual"
                              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-500 hover:text-slate-800 hover:bg-slate-100 text-[11px] font-semibold cursor-pointer"
                            >
                              <Unlock className="w-3 h-3" />
                              <span className="hidden sm:inline">Alterar</span>
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleModalStatusChange(student.id, 'presente')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                                currentItem.status === 'presente'
                                  ? 'bg-emerald-600 text-white shadow-xs'
                                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                              }`}
                            >
                              Presente
                            </button>

                            <button
                              type="button"
                              onClick={() => handleModalStatusChange(student.id, 'falta_injustificada')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                                currentItem.status === 'falta_injustificada'
                                  ? 'bg-rose-600 text-white shadow-xs'
                                  : 'bg-slate-100 text-slate-700 hover:bg-rose-100 hover:text-rose-800'
                              }`}
                            >
                              Ausente
                            </button>

                            <button
                              type="button"
                              onClick={() => handleModalStatusChange(student.id, 'falta_justificada')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                                currentItem.status === 'falta_justificada'
                                  ? 'bg-amber-500 text-white shadow-xs'
                                  : 'bg-slate-100 text-slate-700 hover:bg-amber-100 hover:text-amber-800'
                              }`}
                            >
                              Justif.
                            </button>

                            <button
                              type="button"
                              onClick={() => handleModalStatusChange(student.id, 'atestado_medico')}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                                currentItem.status === 'atestado_medico'
                                  ? 'bg-cyan-600 text-white shadow-xs'
                                  : 'bg-slate-100 text-slate-700 hover:bg-cyan-100 hover:text-cyan-800'
                              }`}
                            >
                              Atestado
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Expandable fields for Falta Justificada */}
                      {currentItem.status === 'falta_justificada' && (
                        <div className="mt-2.5 pt-2 border-t border-amber-200/60 space-y-2 text-xs">
                          {/* Banner informativo de contagem regressiva para Falta Justificada */}
                          <div className="bg-amber-100/80 border border-amber-300 rounded-lg p-2.5 text-[11px] text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-2xs font-medium">
                            <div className="flex items-center gap-2">
                              <CheckCircle2 className="w-4 h-4 text-amber-700 shrink-0" />
                              <span>
                                <strong>Justificativa de {currentItem.justificationDays || 1} dia(s):</strong>{' '}
                                {currentItem.justificationDayCurrent ? `Dia ${currentItem.justificationDayCurrent} de ${currentItem.justificationDays || 1}` : `Dia 1 de ${currentItem.justificationDays || 1}`} •{' '}
                                <span className="font-extrabold text-amber-900">
                                  {currentItem.justificationDaysRemaining !== undefined
                                    ? (currentItem.justificationDaysRemaining === 0 ? 'Último dia justificado (conclui hoje)' : currentItem.justificationDaysRemaining === 1 ? 'Resta 1 dia de ausência justificada' : `Faltam ${currentItem.justificationDaysRemaining} dias para finalizar a justificativa`)
                                    : (currentItem.justificationDays || 1) <= 1 ? 'Ausência justificada de 1 dia' : `Faltam ${(currentItem.justificationDays || 1) - 1} dias para finalizar a justificativa`}
                                </span>
                              </span>
                            </div>
                            {(currentItem.justificationDays || 1) > 1 && (
                              <span className="text-[10px] text-amber-900 bg-white/90 px-2 py-0.5 rounded-full border border-amber-300 font-semibold shrink-0">
                                📅 Lançamento automático para os próximos {(currentItem.justificationDays || 1) - 1} dias
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-3">
                            <div className="flex items-center gap-1.5">
                              <label className="text-[11px] font-bold text-amber-900 shrink-0">
                                Total de Dias:
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={30}
                                value={currentItem.justificationDays || 1}
                                onChange={e =>
                                  handleModalJustificationDaysChange(student.id, parseInt(e.target.value) || 1)
                                }
                                className="w-16 px-2 py-1 bg-white border border-amber-300 rounded-md font-bold text-slate-900 text-center"
                              />
                            </div>

                            <div className="flex-1 flex items-center gap-1.5">
                              <label className="text-[11px] font-bold text-amber-900 shrink-0">
                                Motivo / Comunicação:
                              </label>
                              <input
                                type="text"
                                value={currentItem.justification || ''}
                                onChange={e => handleModalJustificationChange(student.id, e.target.value)}
                                placeholder="Ex: Consulta agendada"
                                className="w-full text-xs px-2.5 py-1 bg-white border border-amber-300 rounded-md focus:outline-hidden focus:ring-1 focus:ring-amber-500 text-slate-900"
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Expandable fields for Atestado Médico */}
                      {currentItem.status === 'atestado_medico' && (
                        <div className="mt-2.5 pt-2 border-t border-cyan-200/60 space-y-2 text-xs">
                          {/* Banner informativo de contagem regressiva e dias restantes */}
                          <div className="bg-cyan-100/80 border border-cyan-300 rounded-lg p-2.5 text-[11px] text-cyan-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-2xs font-medium">
                            <div className="flex items-center gap-2">
                              <Stethoscope className="w-4 h-4 text-cyan-700 shrink-0" />
                              <span>
                                <strong>Atestado de {currentItem.medicalDays || 1} dia(s):</strong>{' '}
                                {currentItem.medicalDayCurrent ? `Dia ${currentItem.medicalDayCurrent} de ${currentItem.medicalDays || 1}` : `Dia 1 de ${currentItem.medicalDays || 1}`} •{' '}
                                <span className="font-extrabold text-cyan-900">
                                  {currentItem.medicalDaysRemaining !== undefined
                                    ? (currentItem.medicalDaysRemaining === 0 ? 'Último dia de atestado (conclui hoje)' : currentItem.medicalDaysRemaining === 1 ? 'Resta 1 dia para finalizar' : `Faltam ${currentItem.medicalDaysRemaining} dias para finalizar`)
                                    : (currentItem.medicalDays || 1) <= 1 ? 'Afastamento de 1 dia' : `Faltam ${(currentItem.medicalDays || 1) - 1} dias para finalizar`}
                                </span>
                              </span>
                            </div>
                            {(currentItem.medicalDays || 1) > 1 && (
                              <span className="text-[10px] text-cyan-800 bg-white/90 px-2 py-0.5 rounded-full border border-cyan-200 font-semibold shrink-0">
                                📅 Lançamento automático para os próximos {(currentItem.medicalDays || 1) - 1} dias
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-3">
                            <div className="flex items-center gap-1.5">
                              <label className="text-[11px] font-bold text-cyan-900 shrink-0">
                                Total de Dias:
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={30}
                                value={currentItem.medicalDays || 1}
                                onChange={e =>
                                  handleModalMedicalDaysChange(student.id, parseInt(e.target.value) || 1)
                                }
                                className="w-16 px-2 py-1 bg-white border border-cyan-300 rounded-md font-bold text-slate-900 text-center"
                              />
                            </div>

                            <div className="flex-1 flex items-center gap-1.5">
                              <label className="text-[11px] font-bold text-cyan-900 shrink-0">
                                CID / Observação:
                              </label>
                              <input
                                type="text"
                                value={currentItem.medicalCertificate || ''}
                                onChange={e =>
                                  setModalAttendanceState(prev => ({
                                    ...prev,
                                    [student.id]: {
                                      ...prev[student.id],
                                      medicalCertificate: e.target.value,
                                    },
                                  }))
                                }
                                placeholder="Ex: Repouso médico"
                                className="w-full px-2.5 py-1 bg-white border border-cyan-300 rounded-md text-slate-900 focus:outline-hidden text-xs"
                              />
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Modal Footer — Modo Ronda Rápida */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2">
                {dailyRecords.some(r => isSameDay(r.date, selectedDate) && isRecordInClass(r, activeModalClass)) && (
                  <button
                    type="button"
                    onClick={() => handleOpenDeleteModal(activeModalClass)}
                    disabled={isSubmittingModal || isDeletingRecords}
                    className="px-3 py-2 rounded-xl text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 flex items-center gap-1.5 cursor-pointer transition-colors"
                    title="Excluir o lançamento de frequência desta turma"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                    <span>Excluir Chamada</span>
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={() => setActiveModalClass(null)}
                  disabled={isSubmittingModal || isDeletingRecords}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>

                <button
                  type="button"
                  onClick={() => handleTriggerSaveModalAttendance(false)}
                  disabled={isSubmittingModal || isDeletingRecords}
                  className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all active:scale-95 disabled:opacity-50 ${
                    nextPendingClassForModal
                      ? 'bg-white border border-slate-300 hover:bg-slate-100 text-slate-800'
                      : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-md'
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {isSubmittingModal
                      ? 'Salvando...'
                      : nextPendingClassForModal
                      ? 'Salvar e Fechar'
                      : 'Salvar e Concluir'}
                  </span>
                </button>

                {nextPendingClassForModal && (
                  <button
                    type="button"
                    onClick={() => handleTriggerSaveModalAttendance(true)}
                    disabled={isSubmittingModal || isDeletingRecords}
                    className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-md cursor-pointer transition-all active:scale-95 disabled:opacity-50"
                  >
                    <span>
                      {isSubmittingModal
                        ? 'Salvando...'
                        : `Salvar e Próxima (${nextPendingClassForModal.name})`}
                    </span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* POP-UP MODAL: CONSULTAR FREQUÊNCIA DA TURMA (SOMENTE LEITURA)  */}
      {/* ============================================================== */}
      {consultModalClass && consultModalData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white shadow-xs">
                  <Eye className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="font-black text-base text-white">
                      Consulta de Frequência — {consultModalClass.name}
                    </h2>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-800 text-indigo-200">
                      {consultModalClass.shift}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-700 text-slate-200 inline-flex items-center gap-1">
                      <Lock className="w-3 h-3" />
                      Somente Leitura
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 mt-0.5">
                    Data: <strong>{new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}</strong> •
                    Registrado por: <strong>{consultModalData.recordedBy}</strong> • {consultModalData.counts.total} estudantes
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setConsultModalClass(null)}
                className="text-slate-400 hover:text-white p-2 rounded-lg cursor-pointer transition-colors text-lg font-bold"
                title="Fechar consulta"
              >
                ✕
              </button>
            </div>

            {/* Search & Status Filter + Read-only Tally Bar */}
            <div className="p-4 bg-slate-50 border-b border-slate-200 space-y-3 shrink-0">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={consultModalSearch}
                    onChange={e => setConsultModalSearch(e.target.value)}
                    placeholder="Buscar nome ou RA..."
                    className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500 font-medium"
                  />
                </div>

                <select
                  value={consultModalStatusFilter}
                  onChange={e => setConsultModalStatusFilter(e.target.value)}
                  className="text-xs font-bold text-slate-700 border border-slate-200 rounded-lg px-3 py-1.5 bg-white focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="todos">Todos os Status ({consultModalData.counts.total})</option>
                  <option value="presente">Presentes ({consultModalData.counts.presentes})</option>
                  <option value="atraso">Chegou Atrasado ({consultModalData.counts.atrasos})</option>
                  <option value="saida_antecipada">
                    Foi Embora Mais Cedo ({consultModalData.counts.saidasAntecipadas})
                  </option>
                  <option value="falta_injustificada">Faltas Injustificadas ({consultModalData.counts.faltasInjust})</option>
                  <option value="falta_justificada">Faltas Justificadas ({consultModalData.counts.faltasJustif})</option>
                  <option value="atestado_medico">Atestados Médicos ({consultModalData.counts.atestados})</option>
                  {consultModalData.counts.semRegistro > 0 && (
                    <option value="sem_registro">Sem Registro ({consultModalData.counts.semRegistro})</option>
                  )}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-slate-600 text-[11px]">Resumo Registrado:</span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold text-[11px]">
                  {consultModalData.counts.presentes} Presentes
                </span>
                {consultModalData.counts.atrasos > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 font-bold text-[11px] inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {consultModalData.counts.atrasos} Chegou Atrasado
                  </span>
                )}
                {consultModalData.counts.saidasAntecipadas > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-purple-100 text-purple-800 font-bold text-[11px] inline-flex items-center gap-1">
                    <DoorOpen className="w-3 h-3" />
                    {consultModalData.counts.saidasAntecipadas} Saiu Mais Cedo
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 font-bold text-[11px]">
                  {consultModalData.counts.faltasInjust} Faltas Injust.
                </span>
                <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 font-bold text-[11px]">
                  {consultModalData.counts.faltasJustif} Faltas Justif.
                </span>
                <span className="px-2 py-0.5 rounded-md bg-cyan-100 text-cyan-800 font-bold text-[11px]">
                  {consultModalData.counts.atestados} Atestados
                </span>
                {consultModalData.counts.semRegistro > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-slate-200 text-slate-700 font-bold text-[11px]">
                    {consultModalData.counts.semRegistro} Sem Registro
                  </span>
                )}
              </div>
            </div>

            {/* Scrollable Students List (Strictly Read-Only) */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-2.5">
              {consultModalData.filteredRows.length === 0 ? (
                <div className="p-8 text-center text-slate-400 text-xs">
                  Nenhum estudante encontrado.
                </div>
              ) : (
                consultModalData.filteredRows.map(
                  ({ student, record, status, isLate, hasEarlyExit, lateGate, earlyExitGate }) => {
                    const rowBgClass = isLate
                      ? 'bg-amber-50/50 border-amber-200'
                      : hasEarlyExit && status === 'presente'
                      ? 'bg-purple-50/40 border-purple-200'
                      : status === 'presente'
                      ? 'bg-white border-slate-200'
                      : status === 'falta_injustificada'
                      ? 'bg-rose-50/50 border-rose-200'
                      : status === 'falta_justificada'
                      ? 'bg-amber-50/50 border-amber-200'
                      : status === 'atestado_medico'
                      ? 'bg-cyan-50/50 border-cyan-200'
                      : 'bg-slate-50 border-slate-200';

                    return (
                      <div key={student.id} className={`p-3.5 rounded-xl border ${rowBgClass}`}>
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          {/* Student Info */}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-slate-900 text-xs truncate">
                                {student.name}
                              </span>
                              {student.riskLevel === 'critico' && (
                                <span className="bg-rose-100 text-rose-800 text-[9px] font-black px-1.5 py-0.2 rounded border border-rose-200 shrink-0">
                                  CRÍTICO
                                </span>
                              )}
                              {student.riskLevel === 'alto' && (
                                <span className="bg-amber-100 text-amber-800 text-[9px] font-bold px-1.5 py-0.2 rounded border border-amber-200 shrink-0">
                                  ALERTA
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                              RA: {student.ra || 'S/N'} • Faltas acumuladas: {student.totalAbsences || 0}
                            </div>
                          </div>

                          {/* Read-Only Status Badges (incluindo Portaria: Atraso e Saída Antecipada) */}
                          <div className="shrink-0 flex flex-wrap items-center gap-1.5">
                            {status === 'presente' && (
                              <span className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-white shadow-2xs inline-flex items-center gap-1.5">
                                <Check className="w-3.5 h-3.5" />
                                Presente
                              </span>
                            )}
                            {isLate && (
                              <span className="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-600 text-white shadow-2xs inline-flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5" />
                                <span>
                                  Chegou Atrasado{lateGate?.time ? ` (${lateGate.time})` : ''}
                                </span>
                              </span>
                            )}
                            {hasEarlyExit && (
                              <span className="px-3 py-1.5 rounded-lg text-xs font-bold bg-purple-600 text-white shadow-2xs inline-flex items-center gap-1.5">
                                <DoorOpen className="w-3.5 h-3.5" />
                                <span>
                                  Foi Embora Mais Cedo
                                  {earlyExitGate?.time ? ` (${earlyExitGate.time})` : ''}
                                </span>
                              </span>
                            )}
                            {status === 'falta_injustificada' && !isLate && (
                              <span className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-600 text-white shadow-2xs inline-flex items-center gap-1.5">
                                <X className="w-3.5 h-3.5" />
                                Ausente (Falta Injustificada)
                              </span>
                            )}
                            {status === 'falta_justificada' && !isLate && (
                              <span className="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-500 text-white shadow-2xs inline-flex items-center gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Falta Justificada
                              </span>
                            )}
                            {status === 'atestado_medico' && (
                              <span className="px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-600 text-white shadow-2xs inline-flex items-center gap-1.5">
                                <Stethoscope className="w-3.5 h-3.5" />
                                Atestado Médico
                              </span>
                            )}
                            {!status && !isLate && !hasEarlyExit && (
                              <span className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-200 text-slate-700">
                                Sem Registro nesta Data
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Read-only Details: Portaria (Entrada Tardia / Saída Antecipada) */}
                        {(isLate || earlyExitGate) && (
                          <div className="mt-2 pt-2 border-t border-slate-200/70 space-y-1.5 text-[11px]">
                            {isLate && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-amber-950">
                                <span className="inline-flex items-center gap-1 font-bold text-amber-800">
                                  <Clock className="w-3 h-3" />
                                  <span>Entradas &amp; Saídas — Entrada Tardia:</span>
                                </span>
                                {lateGate?.time && (
                                  <span>
                                    <strong>Horário:</strong> {lateGate.time}
                                  </span>
                                )}
                                {lateGate?.classPeriodName && (
                                  <span>
                                    <strong>Aula:</strong> {lateGate.classPeriodName}
                                  </span>
                                )}
                                {(lateGate?.reason || record?.justification) && (
                                  <span>
                                    <strong>Motivo:</strong>{' '}
                                    {lateGate?.reason || record?.justification}
                                  </span>
                                )}
                                {lateGate?.accompanistName && (
                                  <span>
                                    <strong>Acompanhante:</strong> {lateGate.accompanistName}
                                  </span>
                                )}
                              </div>
                            )}
                            {earlyExitGate && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-purple-950">
                                <span className="inline-flex items-center gap-1 font-bold text-purple-800">
                                  <DoorOpen className="w-3 h-3" />
                                  <span>Entradas &amp; Saídas — Saída Antecipada (Foi embora mais cedo):</span>
                                </span>
                                {earlyExitGate.time && (
                                  <span>
                                    <strong>Horário:</strong> {earlyExitGate.time}
                                  </span>
                                )}
                                {earlyExitGate.classPeriodName && (
                                  <span>
                                    <strong>Saiu na:</strong> {earlyExitGate.classPeriodName}
                                  </span>
                                )}
                                {earlyExitGate.accompanistName && (
                                  <span>
                                    <strong>Retirado por:</strong> {earlyExitGate.accompanistName}
                                  </span>
                                )}
                                {earlyExitGate.reason && (
                                  <span>
                                    <strong>Motivo:</strong> {earlyExitGate.reason}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Read-only Details for Justified Absences or Medical Certificates */}
                        {(status === 'falta_justificada' || status === 'atestado_medico') && record && (
                          <div
                            className={`mt-2 pt-2 border-t text-[11px] flex flex-wrap items-center gap-x-4 gap-y-1 ${
                              status === 'atestado_medico'
                                ? 'border-cyan-200/70 text-cyan-950'
                                : 'border-amber-200/70 text-amber-950'
                            }`}
                          >
                            {status === 'falta_justificada' && (
                              <>
                                <span>
                                  <strong>Duração:</strong>{' '}
                                  {formatJustificationDaysInfo(
                                    record.justificationDayCurrent || 1,
                                    record.justificationDays || record.durationDays || 1
                                  )}
                                </span>
                                {record.justification && (
                                  <span>
                                    <strong>Motivo:</strong> {record.justification}
                                  </span>
                                )}
                              </>
                            )}
                            {status === 'atestado_medico' && (
                              <>
                                <span>
                                  <strong>Vigência:</strong>{' '}
                                  {formatMedicalDaysInfo(
                                    record.medicalDayCurrent || 1,
                                    record.medicalDays || record.durationDays || 1
                                  )}
                                </span>
                                {(record.medicalCertificate || record.justification) && (
                                  <span>
                                    <strong>CID / Observação:</strong>{' '}
                                    {record.medicalCertificate || record.justification}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  }
                )
              )}
            </div>

            {/* Modal Footer (Read-Only) */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <div className="text-xs text-slate-500 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>Modo somente leitura.</span>
              </div>
              <button
                type="button"
                onClick={() => setConsultModalClass(null)}
                className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold cursor-pointer transition-colors"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* MODAL DE CONFIRMAÇÃO: EDITAR / SUBSTITUIR REGISTRO            */}
      {/* ============================================================== */}
      {isEditConfirmOpen && activeModalClass && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-indigo-100 w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="p-6">
              <div className="w-12 h-12 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center mb-4">
                <AlertTriangle className="w-6 h-6 text-indigo-600" />
              </div>

              <h2 className="text-base font-black text-slate-900 mb-2">
                Aviso: Confirmar Edição e Substituição
              </h2>

              <p className="text-xs text-slate-600 leading-relaxed mb-4">
                A turma <strong>{activeModalClass.name}</strong> já possui chamada lançada para o dia{' '}
                <strong>{new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}</strong>.
              </p>

              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2.5 mb-6">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold text-amber-950">Substituição Completa no Banco de Dados:</p>
                  <p className="text-[11px] leading-relaxed text-amber-900">
                    Ao confirmar, os <strong>registros anteriores desta turma nesta data serão apagados</strong> e o novo lançamento será gravado e sincronizado no <strong>Firebase Firestore</strong> em tempo real.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsEditConfirmOpen(false)}
                  disabled={isSubmittingModal}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>

                <button
                  type="button"
                  onClick={() => void executeSaveModalAttendance(pendingAdvanceAfterEdit)}
                  disabled={isSubmittingModal}
                  className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-md cursor-pointer transition-all active:scale-95 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{isSubmittingModal ? 'Salvando...' : 'Confirmar e Gravar'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* MODAL DE CONFIRMAÇÃO: EXCLUIR REGISTROS DO DIA                 */}
      {/* ============================================================== */}
      {isDeleteDialogOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-100 w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="p-6">
              <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mb-4">
                <Trash2 className="w-6 h-6" />
              </div>

              <h2 className="text-base font-black text-slate-900 mb-2">
                {deleteTargetClass
                  ? `Excluir chamada de ${deleteTargetClass.name}?`
                  : 'Excluir registros da data selecionada?'}
              </h2>

              <p className="text-xs text-slate-600 leading-relaxed mb-4">
                {deleteTargetClass ? (
                  <>
                    Você está prestes a excluir os registros de frequência da turma <strong>{deleteTargetClass.name}</strong> para o dia <strong>{new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}</strong>.
                  </>
                ) : (
                  <>
                    Você está prestes a excluir <strong>todos os registros de frequência lançados</strong> no dia <strong>{new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}</strong> de todas as turmas.
                  </>
                )}
              </p>

              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-start gap-2 mb-6">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  Esta ação excluirá os registros da base permanente e atualizará o <strong>Firebase Firestore</strong> em tempo real, recalculando as métricas e faltas dos estudantes.
                </span>
              </div>

              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setIsDeleteDialogOpen(false);
                    setDeleteTargetClass(null);
                  }}
                  disabled={isDeletingRecords}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>

                <button
                  type="button"
                  onClick={handleConfirmDeleteAttendance}
                  disabled={isDeletingRecords}
                  className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-md cursor-pointer transition-all active:scale-95 disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>{isDeletingRecords ? 'Excluindo do Firebase...' : 'Confirmar Exclusão'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* MODAL: GRADE CONSOLIDADA DO DIA (FLUXO AOE)                    */}
      {/* ============================================================== */}
      {aoeScheduleModalClassId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center shrink-0">
                  <BookOpen className="w-4 h-4 text-white" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-black text-white">
                      Fluxo AOE — Grade Consolidada ({aoeTimetableData.dayLabel})
                    </h3>
                    {aoeTimetableData.isOfficial ? (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-[10px] font-bold uppercase">
                        Grade Oficial{aoeTimetableData.protocol ? ` • ${aoeTimetableData.protocol}` : ''}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[10px] font-bold uppercase">
                        Prévia da Grade
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-300 mt-0.5">
                    Data: <strong>{new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}</strong> •{' '}
                    {aoeTimetableData.daySlots.length} aula(s) consolidadas para acompanhamento em sala
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAoeScheduleModalClassId(null)}
                className="p-2 text-slate-400 hover:text-white rounded-lg cursor-pointer"
                title="Fechar grade do dia"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="flex items-center gap-2">
                <label className="text-[11px] font-bold text-slate-600">Turma:</label>
                <select
                  value={aoeScheduleModalClassId}
                  onChange={e => setAoeScheduleModalClassId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-800"
                >
                  <option value="__all__">Todas as Turmas ({classes.length})</option>
                  {classes.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.shift})
                    </option>
                  ))}
                </select>
              </div>
              <span className="text-[11px] text-slate-500 font-medium">
                Alimentado diretamente pela confirmação oficial em Grade &amp; Calendário.
              </span>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {(() => {
                const targetClasses =
                  aoeScheduleModalClassId === '__all__'
                    ? classes
                    : classes.filter(c => c.id === aoeScheduleModalClassId);
                const classesWithSlots = targetClasses
                  .map(cls => ({ cls, slots: aoeTimetableData.getSlotsForClass(cls) }))
                  .filter(item => item.slots.length > 0);

                if (classesWithSlots.length === 0) {
                  return (
                    <div className="py-10 text-center text-slate-500 text-xs">
                      Nenhuma aula consolidada para esta seleção em {aoeTimetableData.dayLabel}.
                    </div>
                  );
                }

                return classesWithSlots.map(({ cls, slots }) => (
                  <div
                    key={cls.id}
                    className="rounded-xl border border-slate-200 overflow-hidden bg-white"
                  >
                    <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-black text-slate-900">{cls.name}</span>
                        <span className="text-[10px] font-semibold text-slate-500">
                          {cls.shift} • {slots.length} aula(s)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setAoeScheduleModalClassId(null);
                          handleOpenAttendanceModal(cls);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold cursor-pointer"
                      >
                        Abrir Chamada
                      </button>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {slots.map(slot => (
                        <div
                          key={slot.id}
                          className="px-4 py-2 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-black text-[10px] shrink-0">
                              {slot.periodLabel}
                            </span>
                            {slot.start && slot.end && (
                              <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                {slot.start}–{slot.end}
                              </span>
                            )}
                            <span className="font-bold text-slate-900 truncate">
                              {slot.discipline}
                            </span>
                          </div>
                          <span
                            className={`text-[11px] font-bold shrink-0 px-2 py-0.5 rounded-md ${
                              slot.awaitingTeacher
                                ? 'bg-amber-100 text-amber-900 border border-amber-200'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {slot.awaitingTeacher ? 'Aguardando Docente' : slot.teacherName}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ));
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
