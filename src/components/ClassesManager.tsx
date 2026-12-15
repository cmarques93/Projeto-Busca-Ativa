import React, { useState, useMemo } from 'react';
import {
  Users,
  GraduationCap,
  Plus,
  Search,
  Filter,
  Trash2,
  Edit,
  Eye,
  AlertTriangle,
  CheckCircle2,
  Phone,
  Clock,
  ShieldCheck,
  ShieldAlert,
  Sparkles,
  RefreshCw,
  Building2,
  ArrowRight,
  Info,
  X,
  Lock,
  MessageSquare,
  Smartphone,
  UserCheck,
  ArrowRightLeft,
  RotateCcw,
  Archive,
  Calendar,
  MapPin,
  Save,
  Download,
  FileSpreadsheet
} from 'lucide-react';
import {
  SchoolClass,
  Student,
  UserSession,
  RiskLevel,
  AttendanceStatus,
  AttendanceRecord,
  UserAccount,
  SchoolCalendarConfig,
  canEditStudentTutor
} from '../types';
import { storageService } from '../data/storageService';
import { registrarAuditoria } from '../lib/auditService';
import { InfoTooltip } from './InfoTooltip';
import { firestoreService, deduplicateAttendanceRecords, isSameDay } from '../lib/firestoreService';
import { isStudentInClass, isRecordInClass } from './RealTimeAttendance';
import { getStudentPhones } from '../utils/phoneUtils';
import {
  getCalendarMetricsSummary,
  calculateCalendarAttendanceRate
} from '../utils/calendarUtils';
import { getLocalTodayStr } from '../utils/reportCalculator';
import { DUA_ADAPTATION_PRESETS, getStudentDuaSummary, hasStudentDua } from '../utils/studentRiskUtils';
import { SedImportDiffModal } from './SedImportDiffModal';
import { useAcademicYear } from '../contexts/AcademicYearContext';

interface ClassesManagerProps {
  classes: SchoolClass[];
  students: Student[];
  currentUser: UserSession;
  onRefresh: () => void;
  onOpenStudentDetail: (id: string) => void;
  onOpenStudentRegistration: () => void;
  onOpenResetAllModal: () => void;
  onOpenCalendarModule?: () => void;
}

export const ClassesManager: React.FC<ClassesManagerProps> = ({
  classes,
  students,
  currentUser,
  onRefresh,
  onOpenStudentDetail,
  onOpenStudentRegistration,
  onOpenResetAllModal,
  onOpenCalendarModule,
}) => {
  const { activeYear, isArchived } = useAcademicYear();
  const isAdmin = currentUser.role === 'admin' || currentUser.role === 'admin_escola' || currentUser.role === 'super_admin';
  const isGestao = currentUser.role === 'gestao_paac';
  const isProfessor = currentUser.role === 'professor';
  const isAOE = currentUser.role === 'aoe';
  const canManageTurmas = (isAdmin || isGestao || isAOE) && !isArchived;
  const canDeleteTurmas = (isAdmin || isGestao) && !isArchived;

  // State: Tab view ('turmas' | 'estudantes' | 'transferidos') — Calendário e Grade Curricular agora em módulo dedicado separado
  const [activeSubTab, setActiveSubTab] = useState<'turmas' | 'estudantes' | 'transferidos'>('turmas');

  // Calendário Escolar Letivo (somente leitura para cálculo de métricas de frequência das turmas)
  const [calendarConfig, setCalendarConfig] = useState<SchoolCalendarConfig>(() =>
    storageService.getSchoolCalendar(undefined, activeYear)
  );

  React.useEffect(() => {
    const sId = storageService.getActiveSchoolId();
    setCalendarConfig(storageService.getSchoolCalendar(sId, activeYear));
    firestoreService.getSchoolCalendar(sId, activeYear).then(cloudCal => {
      if (cloudCal && Array.isArray(cloudCal.bimesters)) {
        storageService.setSchoolCalendar(cloudCal, sId, activeYear);
        setCalendarConfig(cloudCal);
      }
    }).catch(() => {});
  }, [activeYear]);

  // Frequência do dia (sincronizada em tempo real para enriquecer cards das turmas e tabela)
  const todayStr = getLocalTodayStr();
  const [todayAttendanceRecords, setTodayAttendanceRecords] = useState<AttendanceRecord[]>(() =>
    deduplicateAttendanceRecords(
      storageService.getAttendanceRecords(undefined, todayStr, storageService.getActiveSchoolId(), activeYear)
    )
  );

  React.useEffect(() => {
    const refreshTodayAttendance = () => {
      const sId = storageService.getActiveSchoolId();
      const todayRecs = deduplicateAttendanceRecords(
        storageService.getAttendanceRecords(undefined, getLocalTodayStr(), sId, activeYear)
      );
      setTodayAttendanceRecords(todayRecs);
    };
    refreshTodayAttendance();
    window.addEventListener('sigaescola-data-synced', refreshTodayAttendance);
    return () => window.removeEventListener('sigaescola-data-synced', refreshTodayAttendance);
  }, [activeYear]);

  // Filters for classes view
  const [classSearchQuery, setClassSearchQuery] = useState('');
  const [classShiftFilter, setClassShiftFilter] = useState<'todos' | 'manha' | 'tarde' | 'integral'>('todos');
  const [classSortBy, setClassSortBy] = useState<'nome' | 'menor_frequencia' | 'maior_risco' | 'mais_alunos'>('nome');

  // Filters for active students list
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedClassFilter, setSelectedClassFilter] = useState<string>('todas');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState<string>('todos');
  const [selectedRiskFilter, setSelectedRiskFilter] = useState<string>('todos');
  const [selectedTutorFilter, setSelectedTutorFilter] = useState<string>('todos');

  // Filters for transferred students list
  const [transferSearchQuery, setTransferSearchQuery] = useState('');
  const [transferClassFilter, setTransferClassFilter] = useState<string>('todas');

  // Modal States
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [studentToDelete, setStudentToDelete] = useState<Student | null>(null);
  const [studentToTransfer, setStudentToTransfer] = useState<Student | null>(null);
  const [transferDate, setTransferDate] = useState<string>(() => getLocalTodayStr());
  const [transferDestination, setTransferDestination] = useState<string>('');
  const [transferReason, setTransferReason] = useState<string>('');
  const [studentToReactivate, setStudentToReactivate] = useState<Student | null>(null);
  const [reactivateClassId, setReactivateClassId] = useState<string>('');
  const [classToDelete, setClassToDelete] = useState<SchoolClass | null>(null);
  const [editingClass, setEditingClass] = useState<SchoolClass | null>(null);
  const [isNewClassModalOpen, setIsNewClassModalOpen] = useState(false);
  const [isSedImportOpen, setIsSedImportOpen] = useState(false);

  // Fechar modais de Turmas e Estudantes ao pressionar Esc
  React.useEffect(() => {
    const hasOpenModal = Boolean(
      editingStudent ||
        studentToDelete ||
        studentToTransfer ||
        studentToReactivate ||
        classToDelete ||
        editingClass ||
        isNewClassModalOpen
    );
    if (!hasOpenModal) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (editingStudent) setEditingStudent(null);
      else if (studentToDelete) setStudentToDelete(null);
      else if (studentToTransfer) setStudentToTransfer(null);
      else if (studentToReactivate) setStudentToReactivate(null);
      else if (classToDelete) setClassToDelete(null);
      else if (editingClass) setEditingClass(null);
      else if (isNewClassModalOpen) setIsNewClassModalOpen(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    editingStudent,
    studentToDelete,
    studentToTransfer,
    studentToReactivate,
    classToDelete,
    editingClass,
    isNewClassModalOpen,
  ]);

  // Usuários cadastrados da unidade escolar para seleção de tutores
  const [registeredUsers, setRegisteredUsers] = useState<UserAccount[]>(() => {
    return storageService.getUsers(storageService.getActiveSchoolId(), activeYear);
  });
  const [customTutorMode, setCustomTutorMode] = useState(false);

  // Carrega e sincroniza usuários registrados da nuvem Firestore e local (isolados por escola e ano letivo)
  React.useEffect(() => {
    const sId = storageService.getActiveSchoolId();
    const local = storageService.getUsers(sId, activeYear);
    if (local && local.length > 0) {
      setRegisteredUsers(local);
    }
    firestoreService.getUsers(sId).then(cloudUsers => {
      if (cloudUsers && cloudUsers.length > 0) {
        storageService.setUsers(cloudUsers);
        setRegisteredUsers(storageService.getUsers(sId, activeYear));
      }
    }).catch(() => {});
  }, [activeYear]);

  // Organiza os usuários cadastrados em Professores e Equipe Pedagógica/Gestão
  const { professoresList, gestaoList } = useMemo(() => {
    const active = registeredUsers.filter(u => u.active !== false && !u.isUniversal && u.role !== 'super_admin');
    const profs = active
      .filter(u => u.role === 'professor')
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const others = active
      .filter(u => u.role !== 'professor')
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return { professoresList: profs, gestaoList: others };
  }, [registeredUsers]);

  // New Class Form State
  const [newClassId, setNewClassId] = useState('');
  const [newClassName, setNewClassName] = useState('');
  const [newClassGrade, setNewClassGrade] = useState('Ensino Fundamental II');
  const [newClassShift, setNewClassShift] = useState<'manha' | 'tarde' | 'integral'>('manha');

  // Toast / Feedback message
  const [feedbackMessage, setFeedbackMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setFeedbackMessage({ text, type });
    setTimeout(() => setFeedbackMessage(null), 4000);
  };

  // Separa estudantes ativos e estudantes transferidos
  const activeStudents = useMemo(
    () => students.filter(s => s.status !== 'transferido'),
    [students]
  );

  const transferredStudents = useMemo(
    () =>
      students
        .filter(s => s.status === 'transferido')
        .sort((a, b) => (b.transferredAt || '').localeCompare(a.transferredAt || '') || a.name.localeCompare(b.name, 'pt-BR')),
    [students]
  );

  // Mapa rápido do status de chamada de hoje por estudante
  const todayStatusByStudentId = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    todayAttendanceRecords.forEach(rec => {
      if (rec.studentId && !rec.studentId.startsWith('cls-marker-') && isSameDay(rec.date, todayStr)) {
        map.set(rec.studentId, rec);
      }
    });
    return map;
  }, [todayAttendanceRecords, todayStr]);

  // Tutores únicos presentes entre os estudantes ativos (para filtro rápido)
  const uniqueTutors = useMemo(() => {
    const set = new Set<string>();
    activeStudents.forEach(s => {
      const t = (s.tutor || '').trim();
      if (t) set.add(t);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [activeStudents]);

  // Turmas filtradas e ordenadas com métricas enriquecidas
  const enrichedClasses = useMemo(() => {
    const q = classSearchQuery.toLowerCase().trim();
    const list = classes
      .filter(cls => {
        const matchSearch =
          !q ||
          cls.name.toLowerCase().includes(q) ||
          cls.id.toLowerCase().includes(q) ||
          (cls.grade || '').toLowerCase().includes(q);
        const normShift = (cls.shift || '')
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        const matchShift = classShiftFilter === 'todos' || normShift === classShiftFilter;
        return matchSearch && matchShift;
      })
      .map(cls => {
        const classStudents = activeStudents.filter(s => isStudentInClass(s, cls));
        const classTransferredCount = transferredStudents.filter(
          s => (s.previousClassId || s.classId) === cls.id
        ).length;
        const classRiskCount = classStudents.filter(
          s => s.riskLevel === 'alto' || s.riskLevel === 'critico'
        ).length;
        const withTutorCount = classStudents.filter(s => (s.tutor || '').trim().length > 0).length;
        const avgClassRate =
          classStudents.length > 0
            ? Math.round(
                classStudents.reduce(
                  (acc, s) =>
                    acc +
                    calculateCalendarAttendanceRate(s.totalAbsences || 0, calendarConfig, s.totalSchoolDays)
                      .attendanceRate,
                  0
                ) / classStudents.length
              )
            : (cls.attendanceRateToday || 100);

        const classTodayRecs = todayAttendanceRecords.filter(
          r => !r.studentId?.startsWith('cls-marker-') && isSameDay(r.date, todayStr) && isRecordInClass(r, cls)
        );
        const hasTodayCall = classTodayRecs.length > 0;
        const todayPresent = classTodayRecs.filter(
          r => r.status === 'presente' || (r.status as string) === 'atraso'
        ).length;
        const todayAbsent = classTodayRecs.filter(
          r =>
            r.status === 'falta_injustificada' ||
            r.status === 'falta_justificada' ||
            r.status === 'atestado_medico'
        ).length;

        return {
          cls,
          classStudents,
          classTransferredCount,
          classRiskCount,
          withTutorCount,
          avgClassRate,
          hasTodayCall,
          todayPresent,
          todayAbsent,
        };
      });

    list.sort((a, b) => {
      if (classSortBy === 'menor_frequencia') return a.avgClassRate - b.avgClassRate || a.cls.name.localeCompare(b.cls.name, 'pt-BR');
      if (classSortBy === 'maior_risco') return b.classRiskCount - a.classRiskCount || a.avgClassRate - b.avgClassRate;
      if (classSortBy === 'mais_alunos') return b.classStudents.length - a.classStudents.length || a.cls.name.localeCompare(b.cls.name, 'pt-BR');
      return a.cls.name.localeCompare(b.cls.name, 'pt-BR');
    });

    return list;
  }, [classes, activeStudents, transferredStudents, classSearchQuery, classShiftFilter, classSortBy, calendarConfig, todayAttendanceRecords, todayStr]);

  // Filtered active students list
  const filteredStudents = useMemo(() => {
    const selectedClassObj =
      selectedClassFilter === 'todas' ? null : classes.find(c => c.id === selectedClassFilter) || null;

    return activeStudents.filter(student => {
      // Text search
      const q = searchQuery.toLowerCase().trim();
      const matchSearch =
        !q ||
        student.name.toLowerCase().includes(q) ||
        student.ra.toLowerCase().includes(q) ||
        (student.tutor && student.tutor.toLowerCase().includes(q)) ||
        (student.guardianName && student.guardianName.toLowerCase().includes(q)) ||
        (student.className && student.className.toLowerCase().includes(q));

      // Class filter (resiliente via isStudentInClass)
      const matchClass =
        selectedClassFilter === 'todas' ||
        (selectedClassObj ? isStudentInClass(student, selectedClassObj) : student.classId === selectedClassFilter);

      // Status filter
      const matchStatus =
        selectedStatusFilter === 'todos' ||
        (selectedStatusFilter === 'busca_ativa' && ((student.status as string) === 'busca_ativa' || student.status === 'em_busca_ativa')) ||
        (selectedStatusFilter === 'regular' && student.status === 'regular') ||
        (selectedStatusFilter === 'alerta' && student.status === 'alerta') ||
        (selectedStatusFilter === 'evasao' && student.status === 'evasao_iminente');

      // Risk filter
      const matchRisk = selectedRiskFilter === 'todos' || student.riskLevel === selectedRiskFilter;

      // Tutor filter
      const studentTutor = (student.tutor || '').trim();
      const matchTutor =
        selectedTutorFilter === 'todos' ||
        (selectedTutorFilter === 'com_tutor' && studentTutor.length > 0) ||
        (selectedTutorFilter === 'sem_tutor' && studentTutor.length === 0) ||
        studentTutor === selectedTutorFilter;

      return matchSearch && matchClass && matchStatus && matchRisk && matchTutor;
    });
  }, [activeStudents, classes, searchQuery, selectedClassFilter, selectedStatusFilter, selectedRiskFilter, selectedTutorFilter]);

  // Exportação CSV dos estudantes filtrados (respeita LGPD para perfil professor)
  const handleExportStudentsCsv = () => {
    if (filteredStudents.length === 0) {
      showToast('Não há estudantes filtrados para exportar.', 'error');
      return;
    }
    void registrarAuditoria(
      'EXPORTOU_EXCEL',
      'turmas_estudantes',
      selectedClassFilter || 'todas_turmas',
      `Exportação CSV/Excel de ${filteredStudents.length} estudante(s) (filtro turma: ${selectedClassFilter || 'todas'}).`
    );
    const headers = isProfessor
      ? ['Nome', 'RA', 'Turma', 'Tutor', 'Frequencia (%)', 'Faltas', 'Faltas Consecutivas', 'Status', 'Risco', 'Responsavel']
      : ['Nome', 'RA', 'Turma', 'Tutor', 'Frequencia (%)', 'Faltas', 'Faltas Consecutivas', 'Status', 'Risco', 'Responsavel', 'Telefone'];

    const escapeCsv = (val: string | number | undefined) => {
      const str = String(val ?? '').replace(/"/g, '""');
      return `"${str}"`;
    };

    const rows = filteredStudents.map(s => {
      const rate = calculateCalendarAttendanceRate(s.totalAbsences || 0, calendarConfig, s.totalSchoolDays).attendanceRate;
      const base = [
        s.name,
        s.ra,
        s.className,
        s.tutor || '',
        `${rate}%`,
        s.totalAbsences || 0,
        s.consecutiveAbsences || 0,
        s.status,
        s.riskLevel,
        s.guardianName || '',
      ];
      if (!isProfessor) base.push(s.guardianPhone || '');
      return base.map(escapeCsv).join(';');
    });

    const csvContent = '\uFEFF' + [headers.map(escapeCsv).join(';'), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `estudantes_${selectedClassFilter}_${todayStr}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Lista de ${filteredStudents.length} estudante(s) exportada em CSV.`);
  };

  // Filtered transferred students list
  const filteredTransferredStudents = useMemo(() => {
    return transferredStudents.filter(student => {
      const q = transferSearchQuery.toLowerCase().trim();
      const originClassId = student.previousClassId || student.classId;
      const originClassName = student.previousClassName || student.className;

      const matchSearch =
        !q ||
        student.name.toLowerCase().includes(q) ||
        student.ra.toLowerCase().includes(q) ||
        (originClassName && originClassName.toLowerCase().includes(q)) ||
        (student.transferDestination && student.transferDestination.toLowerCase().includes(q)) ||
        (student.transferReason && student.transferReason.toLowerCase().includes(q));

      const matchClass = transferClassFilter === 'todas' || originClassId === transferClassFilter;

      return matchSearch && matchClass;
    });
  }, [transferredStudents, transferSearchQuery, transferClassFilter]);

  // Handle Transfer Student
  const openTransferModal = (student: Student) => {
    setStudentToTransfer(student);
    setTransferDate(getLocalTodayStr());
    setTransferDestination('');
    setTransferReason('');
  };

  const handleConfirmTransferStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentToTransfer) return;

    try {
      storageService.transferStudent(studentToTransfer.id, {
        transferredAt: transferDate || getLocalTodayStr(),
        transferDestination,
        transferReason,
      });

      void registrarAuditoria(
        'TRANSFERIU_ESTUDANTE',
        'turmas_estudantes',
        studentToTransfer.id,
        `Transferiu o(a) estudante ${studentToTransfer.name} (RA: ${studentToTransfer.ra}, turma: ${studentToTransfer.className}). Destino: ${transferDestination || 'não informado'}.`
      );

      showToast(`${studentToTransfer.name} movido(a) para Estudantes Transferidos. Todo o histórico foi preservado.`);
      setStudentToTransfer(null);
      onRefresh();
    } catch (e: any) {
      showToast('Erro ao registrar transferência: ' + e.message, 'error');
    }
  };

  // Handle Reactivate / Re-enroll Transferred Student
  const openReactivateModal = (student: Student) => {
    setStudentToReactivate(student);
    const defaultClass =
      classes.find(c => c.id === (student.previousClassId || student.classId))?.id ||
      classes[0]?.id ||
      '';
    setReactivateClassId(defaultClass);
  };

  const handleConfirmReactivateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentToReactivate) return;

    try {
      const updated = storageService.reactivateStudent(studentToReactivate.id, reactivateClassId);

      void registrarAuditoria(
        'REATIVOU_ESTUDANTE',
        'turmas_estudantes',
        studentToReactivate.id,
        `Reativou/rematriculou ${studentToReactivate.name} (RA: ${studentToReactivate.ra}) na turma ${updated?.className || reactivateClassId}.`
      );

      showToast(`${studentToReactivate.name} reativado(a) com sucesso na turma ${updated?.className || ''}!`);
      setStudentToReactivate(null);
      onRefresh();
    } catch (e: any) {
      showToast('Erro ao reativar estudante: ' + e.message, 'error');
    }
  };

  // Handle Delete Student
  const handleConfirmDeleteStudent = async () => {
    if (!studentToDelete || !canDeleteTurmas) return;
    try {
      // Local storage deletion (preserves historical attendance/alerts/cases for archive) + automatic Firestore sync
      storageService.deleteStudent(studentToDelete.id);

      void registrarAuditoria(
        'EXCLUIU_ESTUDANTE',
        'turmas_estudantes',
        studentToDelete.id,
        `Removeu o cadastro de ${studentToDelete.name} (RA: ${studentToDelete.ra}, turma: ${studentToDelete.className}).`
      );

      showToast(`Estudante ${studentToDelete.name} removido(a) da lista. Histórico de frequências, alertas e busca ativa preservado para consultas.`);
      setStudentToDelete(null);
      onRefresh();
    } catch (e: any) {
      showToast('Erro ao excluir estudante: ' + e.message, 'error');
    }
  };

  // Handle Delete Class
  const handleConfirmDeleteClass = async () => {
    if (!classToDelete || !canDeleteTurmas) return;
    try {
      // Local storage deletion (preserves historical records) + automatic Firestore sync
      storageService.deleteClass(classToDelete.id);

      void registrarAuditoria(
        'EXCLUIU_TURMA',
        'turmas_estudantes',
        classToDelete.id,
        `Excluiu a turma ${classToDelete.name} (${classToDelete.id}) da listagem ativa.`
      );

      showToast(`Turma ${classToDelete.name} removida da listagem ativa. Registros históricos de frequência e alertas foram preservados.`);
      setClassToDelete(null);
      onRefresh();
    } catch (e: any) {
      showToast('Erro ao excluir turma: ' + e.message, 'error');
    }
  };

  // Handle Save Student Edits
  const handleSaveStudentEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent) return;

    try {
      const originalStudent = students.find(s => s.id === editingStudent.id);
      const canEditTutorHere = canEditStudentTutor(currentUser.role);
      const payload: Student = {
        ...editingStudent,
        // Trava defensiva: apenas Admin Geral (admin_escola / super_admin) pode alterar manualmente o Professor Tutor
        tutor: canEditTutorHere ? editingStudent.tutor : originalStudent?.tutor,
        ...(editingStudent.status === 'transferido' && !editingStudent.transferredAt
          ? {
              transferredAt: getLocalTodayStr(),
              previousClassId: editingStudent.previousClassId || editingStudent.classId,
              previousClassName: editingStudent.previousClassName || editingStudent.className,
            }
          : {}),
      };

      // Update in storageService + automatic Firestore sync (respeita isDemoModeActive internamente)
      storageService.updateStudent(payload.id, payload);

      void registrarAuditoria(
        'EDITOU_ESTUDANTE',
        'turmas_estudantes',
        payload.id,
        `Atualizou cadastro do(a) estudante ${payload.name} (RA: ${payload.ra}, turma: ${payload.className}, status: ${payload.status}).`
      );

      showToast(
        payload.status === 'transferido'
          ? `${payload.name} atualizado(a) e movido(a) para Estudantes Transferidos.`
          : `Dados de ${payload.name} atualizados com sucesso.`
      );
      setEditingStudent(null);
      onRefresh();
    } catch (e: any) {
      showToast('Erro ao salvar alterações: ' + e.message, 'error');
    }
  };

  // Handle Create New Class
  const handleCreateNewClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClassId.trim() || !newClassName.trim()) {
      showToast('Preencha o identificador e o nome da turma.', 'error');
      return;
    }

    const cleanId = newClassId.trim().toUpperCase();
    const newCls: SchoolClass = {
      id: cleanId,
      name: newClassName.trim(),
      grade: newClassGrade,
      shift: newClassShift,
      totalStudents: 0,
      presentToday: 0,
      absentToday: 0,
      attendanceRateToday: 100,
      studentsAtRiskCount: 0,
    };

    try {
      storageService.createClass(newCls);

      void registrarAuditoria(
        'CRIOU_TURMA',
        'turmas_estudantes',
        newCls.id,
        `Cadastrou a turma ${newCls.name} (${newCls.id} — ${newCls.grade}, turno ${newCls.shift}).`
      );

      showToast(`Turma ${newCls.name} criada com sucesso!`);
      setIsNewClassModalOpen(false);
      setNewClassId('');
      setNewClassName('');
      onRefresh();
    } catch (e: any) {
      showToast('Erro ao criar turma: ' + e.message, 'error');
    }
  };

  // Handle Save Class Edits
  const handleSaveClassEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingClass) return;

    try {
      storageService.updateClass(editingClass.id, editingClass);

      void registrarAuditoria(
        'EDITOU_TURMA',
        'turmas_estudantes',
        editingClass.id,
        `Atualizou a turma ${editingClass.name} (${editingClass.id} — ${editingClass.grade}, turno ${editingClass.shift}).`
      );

      showToast(`Turma ${editingClass.name} atualizada com sucesso.`);
      setEditingClass(null);
      onRefresh();
    } catch (e: any) {
      showToast('Erro ao atualizar turma: ' + e.message, 'error');
    }
  };

  const calendarSummary = useMemo(() => getCalendarMetricsSummary(calendarConfig), [calendarConfig]);

  // Total metrics (apenas estudantes ativos e considerando o Calendário Escolar)
  const totalStudentsCount = activeStudents.length;
  const activeSearchCount = activeStudents.filter(s => (s.status as string) === 'busca_ativa' || s.status === 'em_busca_ativa').length;
  const avgAttendance = useMemo(() => {
    if (totalStudentsCount === 0) return 100;
    const sum = activeStudents.reduce((acc, s) => {
      const calc = calculateCalendarAttendanceRate(s.totalAbsences || 0, calendarConfig, s.totalSchoolDays);
      return acc + calc.attendanceRate;
    }, 0);
    return Math.round(sum / totalStudentsCount);
  }, [activeStudents, totalStudentsCount, calendarConfig]);

  return (
    <div className="space-y-6">
      {/* Toast Feedback */}
      {feedbackMessage && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-lg shadow-xl text-white text-sm font-medium flex items-center gap-2 transition-all ${
            feedbackMessage.type === 'success' ? 'bg-emerald-600' : 'bg-rose-600'
          }`}
        >
          {feedbackMessage.type === 'success' ? <CheckCircle2 className="w-5 h-5" /> : <AlertTriangle className="w-5 h-5" />}
          <span>{feedbackMessage.text}</span>
        </div>
      )}

      {/* Role Context & Header Banner */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base font-bold text-slate-900 tracking-tight">
              Turmas &amp; Estudantes
            </h2>
            <InfoTooltip
              title="Turmas & Estudantes"
              content={
                isAdmin
                  ? 'Controle Pleno: cadastre e gerencie turmas, estudantes e parâmetros cadastrais da unidade escolar.'
                  : isGestao
                  ? 'Cadastre novas turmas, matricule ou exclua estudantes e atualize contatos dos responsáveis.'
                  : isProfessor
                  ? 'Modo Consulta Docente: acompanhe a lista de estudantes, RA e assiduidade acumulada.'
                  : 'Modo Secretaria & AOE: cadastre e edite turmas, inclua ou importe estudantes e atualize dados cadastrais.'
              }
            />
          </div>

          {/* Master Action Buttons: Import SED Diff, Add Student, Add Class, Wipe/Reset */}
          <div className="flex flex-wrap items-center gap-2">
            {canManageTurmas && (
              <button
                type="button"
                onClick={() => setIsSedImportOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg shadow-xs transition-all cursor-pointer"
                title="Importar planilha Excel/CSV da SED com comparação automática de RA (novos, remanejados e transferidos)"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Importar SED</span>
              </button>
            )}

            {canManageTurmas && (
              <button
                onClick={onOpenStudentRegistration}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg shadow-xs transition-all cursor-pointer"
                title="Cadastrar novo estudante ou importar em lote"
              >
                <Plus className="w-4 h-4" />
                <span>Novo Estudante</span>
              </button>
            )}

            {canManageTurmas && (
              <button
                onClick={() => setIsNewClassModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-xs transition-all cursor-pointer"
                title="Criar uma nova turma na escola"
              >
                <Building2 className="w-4 h-4" />
                <span>Nova Turma</span>
              </button>
            )}

            {/* Master exclusive: Factory Reset / Wipe All Data Button */}
            {isAdmin && !isArchived && (
              <button
                onClick={onOpenResetAllModal}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-300 text-xs font-semibold rounded-lg shadow-xs transition-all cursor-pointer"
                title="Apaga todas as turmas, estudantes, frequências, alertas e usuários secundários, restaurando o sistema limpo do zero"
              >
                <Trash2 className="w-4 h-4 text-rose-600" />
                <span>Reset Total</span>
              </button>
            )}
          </div>
        </div>

        {/* Global Key Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 mt-5 pt-4 border-t border-slate-100">
          <div className="bg-slate-50 p-3 rounded-lg border border-slate-200">
            <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total de Turmas</span>
            <div className="text-xl font-bold text-slate-800 mt-0.5">{classes.length}</div>
          </div>
          <div className="bg-slate-50 p-3 rounded-lg border border-slate-200">
            <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Estudantes Ativos</span>
            <div className="text-xl font-bold text-slate-800 mt-0.5">{totalStudentsCount > 0 ? totalStudentsCount : '-'}</div>
          </div>
          <div className="bg-slate-50 p-3 rounded-lg border border-slate-200">
            <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Busca Ativa / Risco</span>
            <div className="text-xl font-bold text-rose-600 mt-0.5">{activeSearchCount}</div>
          </div>
          <div className="bg-slate-50 p-3 rounded-lg border border-slate-200">
            <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Média de Presença</span>
            <div className="text-xl font-bold text-emerald-600 mt-0.5">{avgAttendance}%</div>
          </div>
          <button
            type="button"
            onClick={() => onOpenCalendarModule?.()}
            className="bg-indigo-50/70 hover:bg-indigo-100/70 p-3 rounded-lg border border-indigo-200 text-left transition-colors cursor-pointer"
            title="Abrir módulo separado de Grade Curricular & Calendário Letivo"
          >
            <span className="text-[11px] font-semibold text-indigo-800 uppercase tracking-wider flex items-center justify-between">
              <span>Dias Letivos ({calendarSummary.year})</span>
              <Calendar className="w-3.5 h-3.5 text-indigo-600" />
            </span>
            <div className="text-xl font-bold text-indigo-950 mt-0.5">
              {calendarSummary.elapsedSchoolDays}
              <span className="text-xs font-semibold text-indigo-600"> / {calendarSummary.totalPlannedSchoolDays}d</span>
            </div>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('transferidos')}
            className="bg-amber-50/70 hover:bg-amber-100/70 p-3 rounded-lg border border-amber-200 text-left transition-colors cursor-pointer"
            title="Abrir sessão de estudantes transferidos"
          >
            <span className="text-[11px] font-semibold text-amber-800 uppercase tracking-wider flex items-center justify-between">
              <span>Transferidos</span>
              <Archive className="w-3.5 h-3.5 text-amber-600" />
            </span>
            <div className="text-xl font-bold text-amber-900 mt-0.5">{transferredStudents.length}</div>
          </button>
        </div>
      </div>

      {/* Sub-Tabs: Turmas vs Estudantes Ativos vs Transferidos */}
      <div className="flex flex-wrap border-b border-slate-200">
        <button
          onClick={() => setActiveSubTab('turmas')}
          className={`py-3 px-5 text-sm font-bold border-b-2 flex items-center gap-2 transition-all cursor-pointer ${
            activeSubTab === 'turmas'
              ? 'border-indigo-600 text-indigo-700 bg-indigo-50/40'
              : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
          }`}
        >
          <Building2 className="w-4 h-4" />
          <span>Turmas Escolares ({classes.length})</span>
        </button>

        <button
          onClick={() => setActiveSubTab('estudantes')}
          className={`py-3 px-5 text-sm font-bold border-b-2 flex items-center gap-2 transition-all cursor-pointer ${
            activeSubTab === 'estudantes'
              ? 'border-indigo-600 text-indigo-700 bg-indigo-50/40'
              : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Estudantes Ativos ({activeStudents.length})</span>
        </button>

        <button
          onClick={() => setActiveSubTab('transferidos')}
          className={`py-3 px-5 text-sm font-bold border-b-2 flex items-center gap-2 transition-all cursor-pointer ${
            activeSubTab === 'transferidos'
              ? 'border-amber-600 text-amber-800 bg-amber-50/50'
              : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
          }`}
        >
          <Archive className="w-4 h-4" />
          <span>Estudantes Transferidos ({transferredStudents.length})</span>
        </button>
      </div>

      {/* VIEW 1: TURMAS ESCOLARES */}
      {activeSubTab === 'turmas' && (
        <div className="space-y-4">
          {classes.length === 0 ? (
            <div className="bg-white rounded-xl border border-dashed border-slate-300 p-12 text-center">
              <Building2 className="w-12 h-12 text-slate-400 mx-auto mb-3" />
              <h3 className="text-base font-bold text-slate-800">Nenhuma turma cadastrada</h3>
              <p className="text-sm text-slate-500 max-w-md mx-auto mt-1 mb-4">
                O sistema está limpo. Comece cadastrando as turmas da sua escola ou importando as listas de estudantes.
              </p>
              {canManageTurmas && (
                <button
                  onClick={() => setIsNewClassModalOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 transition-all cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Cadastrar Primeira Turma
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Barra de busca, filtro de turno e ordenação das turmas */}
              <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={classSearchQuery}
                    onChange={e => setClassSearchQuery(e.target.value)}
                    placeholder="Buscar turma por nome, código ou série..."
                    className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                  />
                  {classSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setClassSearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={classShiftFilter}
                    onChange={e => setClassShiftFilter(e.target.value as any)}
                    className="py-2 px-3 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                  >
                    <option value="todos">Todos os Turnos</option>
                    <option value="manha">Turno: Manhã</option>
                    <option value="tarde">Turno: Tarde</option>
                    <option value="integral">Turno: Integral</option>
                  </select>

                  <select
                    value={classSortBy}
                    onChange={e => setClassSortBy(e.target.value as any)}
                    className="py-2 px-3 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                  >
                    <option value="nome">Ordenar: Nome da Turma</option>
                    <option value="menor_frequencia">Ordenar: Menor Frequência</option>
                    <option value="maior_risco">Ordenar: Mais Alunos em Risco</option>
                    <option value="mais_alunos">Ordenar: Mais Estudantes</option>
                  </select>
                </div>
              </div>

              {enrichedClasses.length === 0 ? (
                <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-500 text-xs">
                  Nenhuma turma encontrada para os filtros selecionados.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
                  {enrichedClasses.map(
                    ({
                      cls,
                      classStudents,
                      classTransferredCount,
                      classRiskCount,
                      withTutorCount,
                      avgClassRate,
                      hasTodayCall,
                      todayPresent,
                      todayAbsent,
                    }) => {
                      const shiftLabel = cls.shift === 'manha' ? 'Manhã' : cls.shift === 'tarde' ? 'Tarde' : 'Integral';

                      return (
                        <div
                          key={cls.id}
                          className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-slate-300 transition-all flex flex-col justify-between"
                        >
                          <div>
                            <div className="flex items-start justify-between">
                              <div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded">
                                    {cls.id}
                                  </span>
                                  {hasTodayCall ? (
                                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                                      Hoje: {todayPresent}P • {todayAbsent}F
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                                      Chamada hoje pendente
                                    </span>
                                  )}
                                </div>
                                <h3 className="text-lg font-bold text-slate-900 mt-1">{cls.name}</h3>
                                <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                                  <span>{cls.grade}</span>
                                  <span>•</span>
                                  <span className="capitalize">{shiftLabel}</span>
                                </div>
                              </div>

                              {/* Actions for Class (Admin, Gestão & AOE para editar; exclusão restrita a Admin & Gestão) */}
                              {canManageTurmas && (
                                <div className="flex items-center gap-1">
                                  <button
                                    onClick={() => setEditingClass(cls)}
                                    className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
                                    title="Editar turma"
                                  >
                                    <Edit className="w-4 h-4" />
                                  </button>
                                  {canDeleteTurmas && (
                                    <button
                                      onClick={() => setClassToDelete(cls)}
                                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                                      title="Excluir turma e seus estudantes"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Class Metrics */}
                            <div className="grid grid-cols-3 gap-2 my-4 pt-3 border-t border-slate-100 text-center">
                              <div className="bg-slate-50 p-2 rounded">
                                <span className="text-[10px] text-slate-500 font-semibold block">Estudantes</span>
                                <span className="text-base font-bold text-slate-800">{classStudents.length}</span>
                              </div>
                              <div className="bg-slate-50 p-2 rounded">
                                <span className="text-[10px] text-slate-500 font-semibold block">Presença Média</span>
                                <span
                                  className={`text-base font-bold ${
                                    avgClassRate < 75
                                      ? 'text-rose-600'
                                      : avgClassRate < 85
                                        ? 'text-amber-600'
                                        : 'text-emerald-600'
                                  }`}
                                >
                                  {avgClassRate}%
                                </span>
                              </div>
                              <div className="bg-slate-50 p-2 rounded">
                                <span className="text-[10px] text-slate-500 font-semibold block">Em Risco</span>
                                <span className={`text-base font-bold ${classRiskCount > 0 ? 'text-rose-600' : 'text-slate-600'}`}>
                                  {classRiskCount}
                                </span>
                              </div>
                            </div>

                            {/* Indicadores complementares: cobertura de tutoria e transferidos */}
                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 mb-3 px-0.5">
                              <span className="inline-flex items-center gap-1 font-medium">
                                <UserCheck className="w-3.5 h-3.5 text-indigo-500" />
                                Com tutor: <strong className="text-slate-700">{withTutorCount}/{classStudents.length}</strong>
                              </span>
                              {classTransferredCount > 0 && (
                                <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                                  {classTransferredCount} transf.
                                </span>
                              )}
                            </div>
                          </div>

                          {/* View Class Students Button */}
                          <button
                            onClick={() => {
                              setSelectedClassFilter(cls.id);
                              setActiveSubTab('estudantes');
                            }}
                            className="w-full mt-1 py-2 px-3 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <span>Ver {classStudents.length} estudantes desta turma</span>
                            <ArrowRight className="w-3.5 h-3.5 text-slate-500" />
                          </button>
                        </div>
                      );
                    }
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* VIEW 2: TODOS OS ESTUDANTES */}
      {activeSubTab === 'estudantes' && (
        <div className="space-y-4">
          {/* Search & Filter Bar */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {/* Search input */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  placeholder="Buscar por Nome, RA ou Responsável..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Class Filter */}
              <div>
                <select
                  value={selectedClassFilter}
                  onChange={e => setSelectedClassFilter(e.target.value)}
                  className="w-full py-2 px-3 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-indigo-500 text-slate-700 font-medium cursor-pointer"
                >
                  <option value="todas">Todas as Turmas ({classes.length})</option>
                  {classes.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({activeStudents.filter(s => isStudentInClass(s, c)).length} alunos)
                    </option>
                  ))}
                </select>
              </div>

              {/* Status Filter */}
              <div>
                <select
                  value={selectedStatusFilter}
                  onChange={e => setSelectedStatusFilter(e.target.value)}
                  className="w-full py-2 px-3 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-indigo-500 text-slate-700 font-medium cursor-pointer"
                >
                  <option value="todos">Todos os Status</option>
                  <option value="regular">Frequência Regular</option>
                  <option value="alerta">Em Alerta</option>
                  <option value="busca_ativa">Casos de Busca Ativa</option>
                  <option value="evasao">Risco de Evasão</option>
                </select>
              </div>

              {/* Risk Filter */}
              <div>
                <select
                  value={selectedRiskFilter}
                  onChange={e => setSelectedRiskFilter(e.target.value)}
                  className="w-full py-2 px-3 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-indigo-500 text-slate-700 font-medium cursor-pointer"
                >
                  <option value="todos">Todos os Níveis de Risco</option>
                  <option value="baixo">Risco Baixo</option>
                  <option value="medio">Risco Médio</option>
                  <option value="alto">Risco Alto</option>
                  <option value="critico">Risco Crítico</option>
                </select>
              </div>

              {/* Tutor Filter */}
              <div>
                <select
                  value={selectedTutorFilter}
                  onChange={e => setSelectedTutorFilter(e.target.value)}
                  className="w-full py-2 px-3 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-indigo-500 text-slate-700 font-medium cursor-pointer"
                >
                  <option value="todos">Todos os Tutores</option>
                  <option value="com_tutor">Com Tutor Definido</option>
                  <option value="sem_tutor">Sem Tutor Definido</option>
                  {uniqueTutors.map(tutorName => (
                    <option key={tutorName} value={tutorName}>
                      Tutor: {tutorName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Filter Summary & CSV Export */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1">
              <span>
                Exibindo <strong className="text-slate-800">{filteredStudents.length}</strong> de {activeStudents.length} estudantes ativos
              </span>
              <div className="flex items-center gap-3">
                {(searchQuery || selectedClassFilter !== 'todas' || selectedStatusFilter !== 'todos' || selectedRiskFilter !== 'todos' || selectedTutorFilter !== 'todos') && (
                  <button
                    onClick={() => {
                      setSearchQuery('');
                      setSelectedClassFilter('todas');
                      setSelectedStatusFilter('todos');
                      setSelectedRiskFilter('todos');
                      setSelectedTutorFilter('todos');
                    }}
                    className="text-indigo-600 hover:text-indigo-800 font-semibold cursor-pointer"
                  >
                    Limpar todos os filtros
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportStudentsCsv}
                  disabled={filteredStudents.length === 0}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                  title="Exportar a lista atual de estudantes em planilha CSV"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Exportar CSV</span>
                </button>
              </div>
            </div>
          </div>

          {/* Students Table */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            {filteredStudents.length === 0 ? (
              <div className="p-10 text-center">
                <Users className="w-10 h-10 text-slate-400 mx-auto mb-2" />
                <h4 className="text-sm font-bold text-slate-800">Nenhum estudante encontrado</h4>
                <p className="text-xs text-slate-500 mt-1">
                  Ajuste os filtros ou cadastre novos estudantes para esta turma.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <tr>
                      <th className="py-3 px-4">Estudante</th>
                      <th className="py-3 px-3">Turma</th>
                      <th className="py-3 px-3 text-center">Frequência</th>
                      <th className="py-3 px-3 text-center">Faltas</th>
                      <th className="py-3 px-3">{isProfessor ? 'Responsável' : 'Responsável & Contato'}</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-4 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredStudents.map(student => {
                      const rate = calculateCalendarAttendanceRate(
                        student.totalAbsences || 0,
                        calendarConfig,
                        student.totalSchoolDays
                      ).attendanceRate;
                      const isLowAttendance = rate < 75;
                      const isMidAttendance = rate >= 75 && rate < 85;

                      return (
                        <tr key={student.id} className="hover:bg-slate-50/60 transition-colors">
                          {/* Student Name & RA */}
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 font-bold flex items-center justify-center text-xs shrink-0">
                                {student.name.charAt(0).toUpperCase()}
                              </div>
                              <div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-bold text-slate-900">{student.name}</span>
                                  {(() => {
                                    const dua = getStudentDuaSummary(student);
                                    if (!dua.active) return null;
                                    return (
                                      <span
                                        title={dua.needsText || dua.shortLabel || 'Adaptação Curricular / DUA'}
                                        className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-violet-50 text-violet-800 border border-violet-200/90"
                                      >
                                        <Sparkles className="w-2.5 h-2.5 text-violet-600 shrink-0" />
                                        <span>DUA / Inclusão</span>
                                      </span>
                                    );
                                  })()}
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                  <span className="text-[11px] text-slate-500">RA: {student.ra}</span>
                                  {student.tutor && (
                                    <span className="inline-flex items-center text-[10px] bg-indigo-50 text-indigo-700 font-medium px-1.5 py-0.2 rounded border border-indigo-200">
                                      Tutor(a): {student.tutor}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Class */}
                          <td className="py-3 px-3">
                            <span className="font-medium text-slate-700 block">{student.className}</span>
                            <span className="text-[10px] text-slate-400 font-mono">{student.classId}</span>
                          </td>

                          {/* Attendance Rate */}
                          <td className="py-3 px-3 text-center">
                            <div className="inline-flex flex-col items-center">
                              <span className={`font-bold ${isLowAttendance ? 'text-rose-600' : isMidAttendance ? 'text-amber-600' : 'text-emerald-600'}`}>
                                {rate}%
                              </span>
                              <div className="w-14 bg-slate-200 h-1.5 rounded-full overflow-hidden mt-1">
                                <div
                                  className={`h-full rounded-full ${isLowAttendance ? 'bg-rose-500' : isMidAttendance ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                  style={{ width: `${Math.min(100, Math.max(0, rate))}%` }}
                                />
                              </div>
                            </div>
                          </td>

                          {/* Absences + Live Today Status */}
                          <td className="py-3 px-3 text-center">
                            <span className="text-slate-800 font-semibold">{student.totalAbsences || 0}</span>
                            {student.consecutiveAbsences && student.consecutiveAbsences > 0 ? (
                              <span className="block text-[10px] text-rose-600 font-semibold">
                                {student.consecutiveAbsences} consec.
                              </span>
                            ) : null}
                            {(() => {
                              const recToday = todayStatusByStudentId.get(student.id);
                              if (!recToday) return null;
                              if (recToday.status === 'presente' || (recToday.status as string) === 'atraso') {
                                return (
                                  <span className="inline-block mt-0.5 text-[9px] font-bold px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    Hoje: Presente
                                  </span>
                                );
                              }
                              if (recToday.status === 'atestado_medico') {
                                return (
                                  <span className="inline-block mt-0.5 text-[9px] font-bold px-1.5 py-0.2 rounded bg-cyan-50 text-cyan-800 border border-cyan-200">
                                    Hoje: Atestado
                                  </span>
                                );
                              }
                              if (recToday.status === 'falta_justificada') {
                                return (
                                  <span className="inline-block mt-0.5 text-[9px] font-bold px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                    Hoje: Justif.
                                  </span>
                                );
                              }
                              return (
                                <span className="inline-block mt-0.5 text-[9px] font-bold px-1.5 py-0.2 rounded bg-rose-50 text-rose-700 border border-rose-200">
                                  Hoje: Falta
                                </span>
                              );
                            })()}
                          </td>

                          {/* Guardian & Phone */}
                          <td className="py-3 px-3">
                            <span className="font-medium text-slate-800 block text-xs truncate max-w-[160px]">
                              {student.guardianName || 'Não informado'}
                            </span>
                            {isProfessor ? (
                              <span className="text-[10px] text-slate-400 font-medium block mt-0.5">
                                Telefone restrito à gestão
                              </span>
                            ) : (() => {
                              const phones = getStudentPhones(student.guardianPhone);
                              if (phones.length === 0) {
                                return <span className="text-[11px] text-slate-400">Sem telefone</span>;
                              }

                              if (phones.length === 1) {
                                return (
                                  <a
                                    href={phones[0].whatsAppUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-[11px] text-emerald-700 hover:text-emerald-900 hover:underline font-medium"
                                    title={`Abrir conversa no WhatsApp (${phones[0].formatted})`}
                                  >
                                    <Phone className="w-3 h-3 text-emerald-600 shrink-0" />
                                    <span>{phones[0].formatted}</span>
                                  </a>
                                );
                              }

                              // Multiple numbers (e.g. "19 99999-0000 / +55 19 90000-9999")
                              return (
                                <div className="space-y-1 mt-0.5">
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100/90 px-1.5 py-0.2 rounded-full">
                                    <Smartphone className="w-2.5 h-2.5" /> {phones.length} números
                                  </span>
                                  <div className="flex flex-col gap-0.5">
                                    {phones.map((p, pIdx) => (
                                      <a
                                        key={pIdx}
                                        href={p.whatsAppUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1 text-[11px] text-emerald-700 hover:text-emerald-900 hover:underline font-mono bg-emerald-50/70 border border-emerald-200/80 px-1.5 py-0.5 rounded transition-colors"
                                        title={`Abrir WhatsApp no contato ${pIdx + 1}: ${p.formatted}`}
                                      >
                                        <Phone className="w-3 h-3 text-emerald-600 shrink-0" />
                                        <span className="font-sans font-bold text-slate-400 text-[9px]">#{pIdx + 1}</span>
                                        <span>{p.formatted}</span>
                                      </a>
                                    ))}
                                  </div>
                                </div>
                              );
                            })()}
                          </td>

                          {/* Status Badge */}
                          <td className="py-3 px-3">
                            <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full inline-block ${
                              student.status === 'busca_ativa' || student.status === 'em_busca_ativa'
                                ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                : student.status === 'alerta'
                                ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                : student.status === 'evasao_iminente'
                                ? 'bg-purple-100 text-purple-800 border border-purple-200'
                                : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                            }`}>
                              {student.status === 'busca_ativa' || student.status === 'em_busca_ativa' ? 'Busca Ativa' :
                               student.status === 'alerta' ? 'Alerta' :
                               student.status === 'evasao_iminente' ? 'Evasão' : 'Regular'}
                            </span>
                          </td>

                          {/* Actions */}
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1">
                              {/* View detail (everyone) */}
                              <button
                                onClick={() => onOpenStudentDetail(student.id)}
                                className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-md transition-colors cursor-pointer"
                                title="Ver ficha pedagógica completa"
                              >
                                <Eye className="w-4 h-4" />
                              </button>

                              {/* Edit student (Admin, Gestão & AOE — campo Tutor permanece travado para não-Admin Geral) */}
                              {canManageTurmas && (
                                <button
                                  onClick={() => {
                                    setEditingStudent({ ...student });
                                    setCustomTutorMode(false);
                                  }}
                                  className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-md transition-colors cursor-pointer"
                                  title="Editar informações do estudante"
                                >
                                  <Edit className="w-4 h-4" />
                                </button>
                              )}

                              {/* Transfer student (Admin, Gestão & AOE) */}
                              {canManageTurmas && (
                                <button
                                  onClick={() => openTransferModal(student)}
                                  className="p-1.5 text-slate-500 hover:text-amber-700 hover:bg-amber-50 rounded-md transition-colors cursor-pointer"
                                  title="Transferir estudante (preservando todo o histórico escolar)"
                                >
                                  <ArrowRightLeft className="w-4 h-4" />
                                </button>
                              )}

                              {/* Delete student (Admin & Gestão) */}
                              {canDeleteTurmas && (
                                <button
                                  onClick={() => setStudentToDelete(student)}
                                  className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                                  title="Excluir estudante do sistema"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* VIEW 3: ESTUDANTES TRANSFERIDOS */}
      {activeSubTab === 'transferidos' && (
        <div className="space-y-4">
          {/* Informational Banner */}
          <div className="bg-amber-50/80 border border-amber-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
                <Archive className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-amber-950">Arquivo Permanente de Estudantes Transferidos</h3>
                <p className="text-xs text-amber-900/90 mt-0.5 leading-relaxed">
                  Estudantes transferidos são removidos das chamadas diárias e das estatísticas ativas das turmas, mas permanecem com 100% do histórico de frequência, faltas, alertas, busca ativa e ocorrências salvo para consultas futuras ou rematrícula.
                </p>
              </div>
            </div>
            <span className="text-xs font-bold px-3 py-1 rounded-full bg-white border border-amber-300 text-amber-900 shrink-0 self-start sm:self-center">
              {transferredStudents.length} {transferredStudents.length === 1 ? 'registro' : 'registros'}
            </span>
          </div>

          {/* Search & Origin Class Filter */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  placeholder="Buscar transferido por Nome, RA, Destino ou Turma..."
                  value={transferSearchQuery}
                  onChange={e => setTransferSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-amber-500"
                />
                {transferSearchQuery && (
                  <button
                    onClick={() => setTransferSearchQuery('')}
                    className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div>
                <select
                  value={transferClassFilter}
                  onChange={e => setTransferClassFilter(e.target.value)}
                  className="w-full py-2 px-3 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-amber-500 text-slate-700 font-medium cursor-pointer"
                >
                  <option value="todas">Todas as Turmas de Origem</option>
                  {classes.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({transferredStudents.filter(s => (s.previousClassId || s.classId) === c.id).length})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Transferred Students Table */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            {filteredTransferredStudents.length === 0 ? (
              <div className="p-10 text-center">
                <Archive className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <h4 className="text-sm font-bold text-slate-800">
                  {transferredStudents.length === 0
                    ? 'Nenhum estudante transferido registrado'
                    : 'Nenhum estudante transferido encontrado com os filtros atuais'}
                </h4>
                <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                  {transferredStudents.length === 0
                    ? 'Quando a gestão transferir um estudante na aba "Estudantes Ativos", ele aparecerá aqui com todo o seu dossiê preservado.'
                    : 'Tente limpar os filtros de busca ou selecionar outra turma de origem.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="bg-amber-50/60 border-b border-amber-200/80 text-slate-700 font-semibold">
                    <tr>
                      <th className="py-3 px-4">Estudante & RA</th>
                      <th className="py-3 px-3">Turma de Origem</th>
                      <th className="py-3 px-3">Data da Transferência</th>
                      <th className="py-3 px-3">Destino / Observação</th>
                      <th className="py-3 px-3 text-center">Histórico Preservado</th>
                      <th className="py-3 px-4 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredTransferredStudents.map(student => {
                      const originName = student.previousClassName || student.className || 'Turma não informada';
                      const originId = student.previousClassId || student.classId;
                      const formattedDate = student.transferredAt && student.transferredAt.includes('-')
                        ? student.transferredAt.split('-').reverse().join('/')
                        : student.transferredAt || 'Não informada';

                      return (
                        <tr key={student.id} className="hover:bg-amber-50/30 transition-colors">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 rounded-full bg-amber-100 text-amber-800 font-bold flex items-center justify-center text-xs shrink-0">
                                {student.name.charAt(0).toUpperCase()}
                              </div>
                              <div>
                                <span className="font-bold text-slate-900 block">{student.name}</span>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[11px] text-slate-500">RA: {student.ra}</span>
                                  <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 border border-amber-200">
                                    Transferido
                                  </span>
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="py-3 px-3">
                            <span className="font-medium text-slate-700 block">{originName}</span>
                            {originId && <span className="text-[10px] text-slate-400 font-mono">{originId}</span>}
                          </td>

                          <td className="py-3 px-3">
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
                              <Calendar className="w-3.5 h-3.5 text-amber-600" />
                              {formattedDate}
                            </span>
                          </td>

                          <td className="py-3 px-3 max-w-[240px]">
                            <span className="font-medium text-slate-800 block text-xs truncate" title={student.transferDestination || ''}>
                              {student.transferDestination || 'Destino não especificado'}
                            </span>
                            {student.transferReason && (
                              <span className="text-[11px] text-slate-500 block truncate" title={student.transferReason}>
                                {student.transferReason}
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-3 text-center">
                            <div className="inline-flex flex-col items-center">
                              <span className="text-xs font-bold text-slate-800">{student.attendanceRate ?? 100}% freq.</span>
                              <span className="text-[10px] text-slate-500">{student.totalAbsences || 0} faltas registradas</span>
                            </div>
                          </td>

                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <button
                                onClick={() => onOpenStudentDetail(student.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-md transition-colors cursor-pointer"
                                title="Consultar dossiê histórico completo (frequências, alertas, busca ativa e ocorrências)"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">Dossiê</span>
                              </button>

                              {canManageTurmas && (
                                <button
                                  onClick={() => openReactivateModal(student)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-md transition-colors cursor-pointer"
                                  title="Reativar / rematricular estudante em uma turma ativa"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span className="hidden sm:inline">Reativar</span>
                                </button>
                              )}

                              {canDeleteTurmas && (
                                <button
                                  onClick={() => setStudentToDelete(student)}
                                  className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                                  title="Remover cadastro da lista de transferidos"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Calendário Escolar e Grade Curricular agora funcionam no módulo separado "Grade Curricular & Calendário Letivo" */}

      {/* MODAL 1: EDITAR ESTUDANTE (Master & Gestão) */}
      {editingStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm">
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
            <div className="shrink-0 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-2 bg-white">
              <div className="flex items-center gap-2 min-w-0">
                <Edit className="w-5 h-5 text-indigo-600 shrink-0" />
                <h3 className="text-base font-bold text-slate-900 truncate">Editar Estudante</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Fechar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveStudentEdit} className="flex flex-col flex-1 min-h-0">
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Nome Completo</label>
                <input
                  type="text"
                  required
                  value={editingStudent.name}
                  onChange={e => setEditingStudent({ ...editingStudent, name: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">RA (Registro do Aluno)</label>
                  <input
                    type="text"
                    required
                    value={editingStudent.ra}
                    onChange={e => setEditingStudent({ ...editingStudent, ra: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Turma</label>
                  <select
                    value={editingStudent.classId}
                    onChange={e => {
                      const sel = classes.find(c => c.id === e.target.value);
                      setEditingStudent({
                        ...editingStudent,
                        classId: e.target.value,
                        className: sel ? sel.name : editingStudent.className,
                      });
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  >
                    {classes.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.id})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                    <UserCheck className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Professor(a) Tutor(a)</span>
                  </label>
                  {canEditStudentTutor(currentUser.role) && (
                    <button
                      type="button"
                      onClick={() => setCustomTutorMode(!customTutorMode)}
                      className="text-[11px] text-indigo-600 hover:text-indigo-800 underline font-medium cursor-pointer"
                    >
                      {customTutorMode ? 'Selecionar de usuários cadastrados' : 'Ou digitar outro nome'}
                    </button>
                  )}
                </div>

                {!canEditStudentTutor(currentUser.role) ? (
                  <div className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-slate-50 text-slate-700 flex items-center justify-between gap-2">
                    <span className="font-medium">
                      {editingStudent.tutor || 'Não atribuído'}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500">
                      <Lock className="w-3 h-3" />
                      Somente Admin Geral
                    </span>
                  </div>
                ) : !customTutorMode ? (
                  <select
                    value={editingStudent.tutor || ''}
                    onChange={e => setEditingStudent({ ...editingStudent, tutor: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 bg-white"
                  >
                    <option value="">(Nenhum / Sem Tutor atribuído)</option>

                    {/* Caso o estudante tenha um tutor que não esteja na lista de usuários cadastrados */}
                    {editingStudent.tutor &&
                      !registeredUsers.some(
                        u => u.name.trim().toLowerCase() === editingStudent.tutor?.trim().toLowerCase()
                      ) && (
                        <option value={editingStudent.tutor}>
                          {editingStudent.tutor} (Tutor atual vinculado)
                        </option>
                      )}

                    {/* Grupo de Professores Regentes */}
                    {professoresList.length > 0 && (
                      <optgroup label="Professores / Docentes">
                        {professoresList.map(u => (
                          <option key={u.id} value={u.name}>
                            {u.name} ({u.roleLabel || 'Professor'})
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {/* Grupo de Gestão / PAAC / Coordenação */}
                    {gestaoList.length > 0 && (
                      <optgroup label="Coordenação Pedagógica & Gestão">
                        {gestaoList.map(u => (
                          <option key={u.id} value={u.name}>
                            {u.name} ({u.roleLabel || 'Gestão'})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                ) : (
                  <input
                    type="text"
                    placeholder="Digite o nome do(a) tutor(a)..."
                    value={editingStudent.tutor || ''}
                    onChange={e => setEditingStudent({ ...editingStudent, tutor: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                    autoFocus
                  />
                )}
                {canEditStudentTutor(currentUser.role) && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    {customTutorMode
                      ? 'Modo de digitação avulsa ativo.'
                      : 'Selecione o(a) tutor(a) responsável com base nos usuários cadastrados no sistema.'}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Nome do Responsável</label>
                  <input
                    type="text"
                    value={editingStudent.guardianName || ''}
                    onChange={e => setEditingStudent({ ...editingStudent, guardianName: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">
                    Telefone(s) / WhatsApp
                  </label>
                  <input
                    type="text"
                    value={editingStudent.guardianPhone || ''}
                    onChange={e => setEditingStudent({ ...editingStudent, guardianPhone: e.target.value })}
                    placeholder="Ex: 19 99999-0000 / +55 19 90000-9999"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 font-mono"
                  />

                  {/* Real-time detection feedback */}
                  {editingStudent.guardianPhone && (() => {
                    const detected = getStudentPhones(editingStudent.guardianPhone);
                    if (detected.length === 0) return null;
                    return (
                      <div className="mt-1.5 p-2 bg-emerald-50 border border-emerald-200 rounded-md text-xs">
                        <div className="flex items-center justify-between font-semibold text-emerald-900 mb-1">
                          <span className="text-[10px] uppercase tracking-wide">
                            {detected.length > 1 ? `${detected.length} números identificados:` : '1 número identificado:'}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {detected.map((p, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-emerald-300 rounded text-emerald-900 font-mono text-[10px]"
                            >
                              <Phone className="w-2.5 h-2.5 text-emerald-600" />
                              <strong className="font-sans text-slate-500">#{idx + 1}:</strong> {p.formatted}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  <span className="text-[10px] text-slate-500 block mt-1">
                    Para múltiplos números, separe com barra: <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-slate-700">19 99999-0000 / +55 19 90000-9999</code>
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Parentesco</label>
                  <input
                    type="text"
                    value={editingStudent.guardianRelationship || ''}
                    onChange={e => setEditingStudent({ ...editingStudent, guardianRelationship: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Status no Sistema</label>
                  <select
                    value={editingStudent.status}
                    onChange={e => setEditingStudent({ ...editingStudent, status: e.target.value as any })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="regular">Regular</option>
                    <option value="alerta">Alerta</option>
                    <option value="em_busca_ativa">Busca Ativa</option>
                    <option value="evasao_iminente">Evasão Iminente</option>
                    <option value="reintegrado">Reintegrado</option>
                    <option value="transferido">Transferido (Mover para Sessão de Transferidos)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Endereço Residencial</label>
                  <input
                    type="text"
                    value={editingStudent.address || ''}
                    onChange={e => setEditingStudent({ ...editingStudent, address: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Bairro</label>
                  <input
                    type="text"
                    value={editingStudent.neighborhood || ''}
                    onChange={e => setEditingStudent({ ...editingStudent, neighborhood: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Observações Pedagógicas</label>
                <textarea
                  rows={2}
                  value={editingStudent.notes || ''}
                  onChange={e => setEditingStudent({ ...editingStudent, notes: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {/* Inclusão / Educação Especial (DUA) — Opcional, sem laudo */}
              {(() => {
                const isDuaActive = hasStudentDua(editingStudent);
                const currentTags = Array.isArray(editingStudent.duaTags) ? editingStudent.duaTags : [];
                return (
                  <div className="p-3.5 rounded-xl bg-violet-50/50 border border-violet-200 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isDuaActive}
                          onChange={e =>
                            setEditingStudent({
                              ...editingStudent,
                              duaEnabled: e.target.checked,
                            })
                          }
                          className="rounded border-violet-300 text-violet-600 focus:ring-violet-500"
                        />
                        <span className="text-xs font-bold text-violet-950">
                          Necessidades Específicas / Adaptação Curricular (DUA)
                        </span>
                      </label>
                      <span className="text-[10px] font-semibold text-violet-700 bg-white px-2 py-0.5 rounded-full border border-violet-200">
                        Opcional • Sem laudo
                      </span>
                    </div>

                    {isDuaActive && (
                      <div className="space-y-2 pt-0.5">
                        <div className="flex flex-wrap gap-1.5">
                          {DUA_ADAPTATION_PRESETS.map(tag => {
                            const selected = currentTags.includes(tag);
                            return (
                              <button
                                key={tag}
                                type="button"
                                onClick={() =>
                                  setEditingStudent({
                                    ...editingStudent,
                                    duaEnabled: true,
                                    duaTags: selected
                                      ? currentTags.filter(t => t !== tag)
                                      : [...currentTags, tag],
                                  })
                                }
                                className={`text-[11px] px-2 py-0.5 rounded-md border font-semibold transition-colors cursor-pointer ${
                                  selected
                                    ? 'bg-violet-600 text-white border-violet-600'
                                    : 'bg-white text-violet-900 border-violet-200 hover:bg-violet-100/70'
                                }`}
                              >
                                {selected ? '✓ ' : '+ '}
                                {tag}
                              </button>
                            );
                          })}
                        </div>
                        <textarea
                          rows={2}
                          value={editingStudent.duaNeeds || ''}
                          onChange={e =>
                            setEditingStudent({
                              ...editingStudent,
                              duaEnabled: true,
                              duaNeeds: e.target.value,
                            })
                          }
                          placeholder="Descreva apoios pedagógicos (ex: adaptações de avaliação, apoio de PAEE/cuidador, recursos visuais, tempo estendido)..."
                          className="w-full px-3 py-2 text-xs bg-white border border-violet-200 rounded-lg focus:ring-2 focus:ring-violet-500"
                        />
                      </div>
                    )}
                  </div>
                );
              })()}

              </div>

              <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingStudent(null)}
                  className="px-4 py-2 text-sm text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-medium transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold shadow-xs transition-colors cursor-pointer"
                >
                  Salvar Alterações
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: CONFIRMAÇÃO DE EXCLUSÃO DE ESTUDANTE */}
      {studentToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-3">
                <Trash2 className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-slate-900 text-center">
                {studentToDelete.status === 'transferido'
                  ? 'Remover Registro da Sessão de Transferidos?'
                  : 'Excluir ou Transferir Estudante?'}
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 text-center mt-2 leading-relaxed">
                Você selecionou <strong className="text-slate-900">{studentToDelete.name}</strong> (RA: {studentToDelete.ra}) da turma {studentToDelete.className}.
              </p>
              <div className="bg-amber-50 border border-amber-200 p-3 rounded-lg text-xs text-amber-900 mt-3">
                <strong>Preservação de Histórico:</strong> Todos os registros anteriores de chamadas, faltas, alertas, ocorrências e casos de busca ativa permanecerão salvos no sistema para consultas futuras da escola.
                {studentToDelete.status !== 'transferido' && (
                  <span className="block mt-1">
                    Se o aluno mudou de escola, prefira usar <strong>&quot;Transferir para Arquivo&quot;</strong> para mantê-lo visível na aba de Estudantes Transferidos.
                  </span>
                )}
              </div>
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex flex-col gap-2">
              {studentToDelete.status !== 'transferido' && (
                <button
                  type="button"
                  onClick={() => {
                    const st = studentToDelete;
                    setStudentToDelete(null);
                    openTransferModal(st);
                  }}
                  className="w-full px-4 py-2 text-sm font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-lg shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-2"
                >
                  <ArrowRightLeft className="w-4 h-4" />
                  <span>Transferir para Sessão de Transferidos</span>
                </button>
              )}

              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setStudentToDelete(null)}
                  className="px-4 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteStudent}
                  className="px-4 py-2 text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-lg shadow-xs transition-colors cursor-pointer"
                >
                  Confirmar Exclusão
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2B: TRANSFERIR ESTUDANTE PARA SESSÃO DE TRANSFERIDOS */}
      {studentToTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
            <div className="shrink-0 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ArrowRightLeft className="w-5 h-5 text-amber-600 shrink-0" />
                <h3 className="text-base font-bold text-slate-900 truncate">Registrar Transferência</h3>
              </div>
              <button
                type="button"
                onClick={() => setStudentToTransfer(null)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Fechar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmTransferStudent} className="flex flex-col flex-1 min-h-0">
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
                  <div className="font-bold text-slate-900">{studentToTransfer.name}</div>
                  <div className="text-slate-500 mt-0.5">
                    RA: <strong className="text-slate-700">{studentToTransfer.ra}</strong> • Turma atual: <strong className="text-slate-700">{studentToTransfer.className}</strong>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Data da Transferência</label>
                  <input
                    type="date"
                    required
                    value={transferDate}
                    onChange={e => setTransferDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Escola / Município de Destino (opcional)</label>
                  <input
                    type="text"
                    placeholder="Ex: EE João Paulo II / Mudança de cidade"
                    value={transferDestination}
                    onChange={e => setTransferDestination(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Observação / Motivo (opcional)</label>
                  <textarea
                    rows={2}
                    placeholder="Informações úteis para consultas futuras da secretaria..."
                    value={transferReason}
                    onChange={e => setTransferReason(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div className="bg-amber-50 border border-amber-200 p-3 rounded-lg text-[11px] text-amber-900">
                  O estudante sairá da chamada diária e dos indicadores ativos, mas continuará acessível na aba <strong>Estudantes Transferidos</strong> com todo o histórico preservado.
                </div>
              </div>

              <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setStudentToTransfer(null)}
                  className="px-4 py-2 text-sm text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-medium transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-semibold shadow-xs transition-colors cursor-pointer"
                >
                  Confirmar Transferência
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2C: REATIVAR / REMATRICULAR ESTUDANTE TRANSFERIDO */}
      {studentToReactivate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
            <div className="shrink-0 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <RotateCcw className="w-5 h-5 text-emerald-600 shrink-0" />
                <h3 className="text-base font-bold text-slate-900 truncate">Reativar / Rematricular Estudante</h3>
              </div>
              <button
                type="button"
                onClick={() => setStudentToReactivate(null)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Fechar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmReactivateStudent} className="flex flex-col flex-1 min-h-0">
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
                  <div className="font-bold text-slate-900">{studentToReactivate.name}</div>
                  <div className="text-slate-500 mt-0.5">
                    RA: <strong className="text-slate-700">{studentToReactivate.ra}</strong> • Turma anterior: <strong className="text-slate-700">{studentToReactivate.previousClassName || studentToReactivate.className}</strong>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Turma de Destino para Rematrícula</label>
                  <select
                    required
                    value={reactivateClassId}
                    onChange={e => setReactivateClassId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 bg-white"
                  >
                    {classes.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.id})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-lg text-[11px] text-emerald-900">
                  O estudante retornará imediatamente para as chamadas diárias e listagens ativas da turma selecionada, mantendo todo o histórico anterior.
                </div>
              </div>

              <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setStudentToReactivate(null)}
                  className="px-4 py-2 text-sm text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-medium transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold shadow-xs transition-colors cursor-pointer"
                >
                  Confirmar Reativação
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: CRIAR NOVA TURMA (Master & Gestão) */}
      {isNewClassModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm">
          <div className="w-full max-w-lg max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
            <div className="shrink-0 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Building2 className="w-5 h-5 text-indigo-600 shrink-0" />
                <h3 className="text-base font-bold text-slate-900 truncate">Cadastrar Nova Turma</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsNewClassModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Fechar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateNewClass} className="flex flex-col flex-1 min-h-0">
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Código / ID da Turma</label>
                    <input
                      type="text"
                      required
                      placeholder="Ex: 9A, 1EM_A, 8B"
                      value={newClassId}
                      onChange={e => setNewClassId(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 font-mono"
                    />
                    <span className="text-[11px] text-slate-400 mt-0.5 block">Identificador único da turma no sistema.</span>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Nome da Turma</label>
                    <input
                      type="text"
                      required
                      placeholder="Ex: 9º Ano A, 1ª Série Médio A"
                      value={newClassName}
                      onChange={e => setNewClassName(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Segmento / Grau Escolar</label>
                    <select
                      value={newClassGrade}
                      onChange={e => setNewClassGrade(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="Ensino Fundamental II">Ensino Fundamental II</option>
                      <option value="Ensino Médio">Ensino Médio</option>
                      <option value="Ensino Fundamental I">Ensino Fundamental I</option>
                      <option value="EJA">EJA (Educação de Jovens e Adultos)</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Turno</label>
                    <select
                      value={newClassShift}
                      onChange={e => setNewClassShift(e.target.value as any)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="manha">Manhã</option>
                      <option value="tarde">Tarde</option>
                      <option value="integral">Integral (PEI)</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsNewClassModalOpen(false)}
                  className="px-4 py-2 text-sm text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-medium transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold shadow-xs transition-colors cursor-pointer"
                >
                  Cadastrar Turma
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: EDITAR TURMA (Master Only) */}
      {editingClass && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm">
          <div className="w-full max-w-lg max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
            <div className="shrink-0 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Edit className="w-5 h-5 text-indigo-600 shrink-0" />
                <h3 className="text-base font-bold text-slate-900 truncate">Editar Turma ({editingClass.id})</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingClass(null)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Fechar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveClassEdit} className="flex flex-col flex-1 min-h-0">
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Nome da Turma</label>
                  <input
                    type="text"
                    required
                    value={editingClass.name}
                    onChange={e => setEditingClass({ ...editingClass, name: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Segmento / Grau Escolar</label>
                    <select
                      value={editingClass.grade}
                      onChange={e => setEditingClass({ ...editingClass, grade: e.target.value })}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="Ensino Fundamental II">Ensino Fundamental II</option>
                      <option value="Ensino Médio">Ensino Médio</option>
                      <option value="Ensino Fundamental I">Ensino Fundamental I</option>
                      <option value="EJA">EJA</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Turno</label>
                    <select
                      value={editingClass.shift}
                      onChange={e => setEditingClass({ ...editingClass, shift: e.target.value as any })}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="manha">Manhã</option>
                      <option value="tarde">Tarde</option>
                      <option value="integral">Integral (PEI)</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingClass(null)}
                  className="px-4 py-2 text-sm text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-medium transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold shadow-xs transition-colors cursor-pointer"
                >
                  Salvar Turma
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 5: CONFIRMAR EXCLUSÃO DE TURMA (Master Only) */}
      {classToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-3">
                <Trash2 className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-slate-900 text-center">Excluir Turma {classToDelete.name}?</h3>
              <p className="text-xs sm:text-sm text-slate-600 text-center mt-2 leading-relaxed">
                Você está excluindo permanentemente a turma <strong className="text-slate-900">{classToDelete.name}</strong> ({classToDelete.id}).
              </p>
              <div className="bg-amber-50 border border-amber-200 p-3 rounded-lg text-xs text-amber-900 mt-3">
                <strong>Preservação de Histórico:</strong> A turma e seus vínculos ativos serão removidos da listagem atual, mantendo salvos todos os registros históricos de frequência, alertas e ocorrências já lançados.
              </div>
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setClassToDelete(null)}
                className="px-4 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteClass}
                className="px-4 py-2 text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-lg shadow-xs transition-colors cursor-pointer"
              >
                Confirmar Exclusão
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 6: IMPORTADOR INTELIGENTE SED (DIFF DA LISTA PILOTO) */}
      <SedImportDiffModal
        isOpen={isSedImportOpen}
        onClose={() => setIsSedImportOpen(false)}
        classes={classes}
        students={students}
        currentUser={currentUser}
        defaultClassId={selectedClassFilter !== 'todas' ? selectedClassFilter : undefined}
        onCompleted={async () => {
          onRefresh();
        }}
      />
    </div>
  );
};
