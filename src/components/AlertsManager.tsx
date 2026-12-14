import React, { useState, useEffect, useMemo } from 'react';
import {
  BellRing,
  CheckCircle,
  Clock,
  MessageSquare,
  Phone,
  Send,
  Sparkles,
  Smartphone,
  ExternalLink,
  Search,
  Filter,
  CheckCheck,
  AlertCircle,
  Users,
  Calendar,
  Eye,
  Copy,
  Check,
  FileText,
  Stethoscope,
  DoorOpen,
  UserCheck,
  UserX,
  AlertTriangle,
  RefreshCw,
  Trash2,
  PhoneOff,
  SlidersHorizontal,
  ChevronDown
} from 'lucide-react';
import {
  ParentAlert,
  AlertStatus,
  Student,
  SchoolClass,
  UserSession,
  AttendanceRecord,
  GateRecord,
  AlertChannel,
  AlertTrigger
} from '../types';
import { BulkWhatsAppModal } from './BulkWhatsAppModal';
import { storageService } from '../data/storageService';
import { firestoreService, isSameDay, deduplicateAttendanceRecords } from '../lib/firestoreService';
import { registrarAuditoria } from '../lib/auditService';
import { findActiveAbsenceForDate } from '../utils/atestadoUtils';
import { getLocalTodayStr } from '../utils/reportCalculator';
import { ModuleSubTabs } from './ModuleLayout';
import { useAcademicYear } from '../contexts/AcademicYearContext';

interface DailyAbsenteeItem {
  studentId: string;
  studentName: string;
  className: string;
  classId: string;
  ra?: string;
  absenceType: 'falta_injustificada' | 'falta_justificada' | 'atestado_medico' | 'atraso_portaria';
  absenceLabel: string;
  detail?: string;
  guardianName: string;
  guardianPhone: string;
  guardianRelationship?: string;
  phoneOutdated?: boolean;
  consecutiveAbsences: number;
  attendanceRate: number;
  existingAlert?: ParentAlert;
}

interface AlertsManagerProps {
  alerts: ParentAlert[];
  onUpdateAlertStatus: (alertId: string, status: AlertStatus, feedback?: string) => Promise<void>;
  onOpenNewAlertModal: () => void;
  onOpenStudentDetail: (studentId: string) => void;
  students?: Student[];
  classes?: SchoolClass[];
  currentUser?: UserSession;
  onSendAlertDirect?: (alertData: {
    studentId: string;
    channel: AlertChannel;
    messageContent: string;
    triggerReason?: AlertTrigger;
    triggerLabel?: string;
  }) => Promise<void>;
  onRefresh?: () => Promise<void>;
  rondaFilterStudentIds?: string[] | null;
  rondaFilterDate?: string | null;
  onClearRondaFilter?: () => void;
}

export const AlertsManager: React.FC<AlertsManagerProps> = ({
  alerts,
  onUpdateAlertStatus,
  onOpenNewAlertModal,
  onOpenStudentDetail,
  students = [],
  classes = [],
  currentUser,
  onSendAlertDirect,
  onRefresh,
  rondaFilterStudentIds,
  rondaFilterDate,
  onClearRondaFilter,
}) => {
  const { activeYear, isArchived } = useAcademicYear();
  const todayStr = getLocalTodayStr();

  // Sub-tabs: "Ausências do Dia para WhatsApp" vs "Histórico de Alertas"
  const [showDailyFilters, setShowDailyFilters] = useState(false);
  const [showHistoryFilters, setShowHistoryFilters] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState<'daily_absences' | 'all_alerts'>('daily_absences');

  // Daily absences state
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [selectedClassFilter, setSelectedClassFilter] = useState<string>('todas');
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<string>('todas');
  const [dailySearch, setDailySearch] = useState<string>('');
  const [dailyRecords, setDailyRecords] = useState<AttendanceRecord[]>([]);
  const [dailyGateRecords, setDailyGateRecords] = useState<GateRecord[]>([]);
  const [isLoadingDaily, setIsLoadingDaily] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Bulk WhatsApp state
  const [isBulkWhatsAppOpen, setIsBulkWhatsAppOpen] = useState(false);
  const [bulkAlertsList, setBulkAlertsList] = useState<ParentAlert[]>([]);
  const persistedBulkIdsRef = React.useRef<Record<string, string>>({});

  // Resolve student dossier safely by ID or exact name fallback
  const handleOpenStudentFicha = (studentId: string, studentName?: string) => {
    const allStudents = students.length > 0 ? students : storageService.getStudents();
    let targetId = studentId;
    if (!targetId || !allStudents.some(s => s.id === targetId)) {
      if (studentName) {
        const normName = studentName.trim().toLowerCase();
        const found = allStudents.find(s => (s.name || '').trim().toLowerCase() === normName);
        if (found) targetId = found.id;
      }
    }
    if (targetId) {
      onOpenStudentDetail(targetId);
    }
  };

  // History tab state
  const [localAlerts, setLocalAlerts] = useState<ParentAlert[]>(alerts);
  useEffect(() => {
    setLocalAlerts(alerts);
  }, [alerts]);

  const [alertToDelete, setAlertToDelete] = useState<ParentAlert | null>(null);
  const [isDeletingAlert, setIsDeletingAlert] = useState(false);
  const [deleteSuccessMsg, setDeleteSuccessMsg] = useState<string | null>(null);

  const [filterStatus, setFilterStatus] = useState<string>('todos');
  const [filterChannel, setFilterChannel] = useState<string>('todos');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAlertForReply, setSelectedAlertForReply] = useState<ParentAlert | null>(null);
  const [customReplyText, setCustomReplyText] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);

  // Confirm delete alert handler with storage and Firestore synchronization
  const handleConfirmDeleteAlert = async () => {
    if (!alertToDelete) return;
    const alertId = alertToDelete.id;
    setIsDeletingAlert(true);

    // Deleta do storage e sincroniza com Firestore
    storageService.deleteAlert(alertId);
    setLocalAlerts(prev => prev.filter(a => a.id !== alertId));
    setAlertToDelete(null);
    setIsDeletingAlert(false);

    setDeleteSuccessMsg(`Alerta emitido para o responsável de "${alertToDelete.studentName}" foi excluído.`);
    setTimeout(() => setDeleteSuccessMsg(null), 4000);

    if (onRefresh) {
      await onRefresh();
    }
  };

  // Load daily attendance records and gate records for the chosen date (instant local render + cached Firestore sync)
  const loadDailyAbsences = async (date: string, forceRefresh = false) => {
    const sId = storageService.getActiveSchoolId();

    const localAtt = storageService.getAttendanceRecords(undefined, date, sId, activeYear);
    const localGate = storageService.getGateRecords(date, undefined, sId, activeYear);
    let fetchedAttendance: AttendanceRecord[] = localAtt;
    let fetchedGate: GateRecord[] = localGate;

    // Atualiza a UI imediatamente com os dados locais (0ms) antes da consulta à nuvem
    setDailyRecords(localAtt);
    setDailyGateRecords(localGate);
    if (forceRefresh || localAtt.length === 0) {
      setIsLoadingDaily(true);
    }

    try {
      const [allCloudAtt, cloudGate] = await Promise.all([
        firestoreService.getAttendanceRecords(undefined, sId, forceRefresh, activeYear).catch(() => null),
        firestoreService.getGateRecords(date, sId, activeYear).catch(() => []),
      ]);

      if (Array.isArray(allCloudAtt) && (allCloudAtt.length > 0 || !firestoreService.isQuotaCurrentlyExceeded())) {
        const dedupedCloud = deduplicateAttendanceRecords(allCloudAtt);
        storageService.setAttendanceRecords(dedupedCloud, sId);
        fetchedAttendance = dedupedCloud.filter(r => isSameDay(r.date, date));
      }

      if (cloudGate && cloudGate.length > 0) {
        const gateMap = new Map<string, GateRecord>();
        cloudGate.forEach(g => gateMap.set(g.id, g));
        localGate.forEach(g => {
          if (!gateMap.has(g.id)) gateMap.set(g.id, g);
        });
        fetchedGate = Array.from(gateMap.values());
      }
    } catch (e) {
      console.warn('Erro ao consultar frequências/portaria do Firestore em AlertsManager:', e);
    }

    setDailyRecords(fetchedAttendance);
    setDailyGateRecords(fetchedGate);
    setIsLoadingDaily(false);
  };

  useEffect(() => {
    if (rondaFilterStudentIds && rondaFilterStudentIds.length > 0) {
      setActiveSubTab('daily_absences');
      if (rondaFilterDate) {
        setSelectedDate(rondaFilterDate);
      }
      setSelectedClassFilter('todas');
      setSelectedTypeFilter('falta_injustificada');
      setDailySearch('');
    }
  }, [rondaFilterStudentIds, rondaFilterDate]);

  useEffect(() => {
    loadDailyAbsences(selectedDate);
  }, [selectedDate, activeYear]);

  // Atualiza ausências do dia e portaria em tempo real quando a AOE/Portaria lançar registros
  useEffect(() => {
    const handleLiveSync = () => {
      const sId = storageService.getActiveSchoolId();
      setDailyRecords(
        deduplicateAttendanceRecords(
          storageService.getAttendanceRecords(undefined, selectedDate, sId, activeYear)
        )
      );
      setDailyGateRecords(storageService.getGateRecords(selectedDate, undefined, sId, activeYear));
    };
    window.addEventListener('sigaescola-data-synced', handleLiveSync);
    return () => window.removeEventListener('sigaescola-data-synced', handleLiveSync);
  }, [selectedDate, activeYear]);

  // Combine attendance records and gate entries to build list of absent students
  const dailyAbsentees: DailyAbsenteeItem[] = useMemo(() => {
    const list: DailyAbsenteeItem[] = [];
    const allStudents = students.length > 0 ? students : storageService.getStudents(undefined, undefined, activeYear);
    const allAttendanceRecords = storageService.getAttendanceRecords(undefined, undefined, undefined, activeYear);

    // 1. Process attendance records where status is not "presente"
    const effectiveRecordMap = new Map<string, AttendanceRecord>();
    (dailyRecords || []).forEach(rec => {
      if (rec.status !== 'presente') {
        effectiveRecordMap.set(rec.studentId, rec);
      }
    });

    // Auto-detecta estudantes com atestado ou justificativa vigentes para a data selecionada
    allStudents.forEach(st => {
      if (!effectiveRecordMap.has(st.id)) {
        const activeAbs = findActiveAbsenceForDate(allAttendanceRecords, st.id, selectedDate);
        if (activeAbs && activeAbs.status !== 'presente') {
          effectiveRecordMap.set(st.id, activeAbs);
        }
      }
    });

    Array.from(effectiveRecordMap.values()).forEach(rec => {
      const student = allStudents.find(s => s.id === rec.studentId) || storageService.getStudentById(rec.studentId);
      const studentName = rec.studentName || student?.name || 'Estudante';
      const className = student?.className || rec.className || rec.classId;
      const guardianName = student?.guardianName || 'Responsável';
      const guardianPhone = student?.guardianPhone || '(11) 99999-9999';

      let absenceLabel = 'Falta Injustificada';
      let detail = '';
      if (rec.status === 'falta_justificada') {
        absenceLabel = 'Falta Justificada';
        const total = rec.justificationDays || (rec.durationDays && rec.durationDays > 1 ? rec.durationDays : 1);
        const cur = rec.justificationDayCurrent || 1;
        const rem = rec.justificationDaysRemaining !== undefined ? rec.justificationDaysRemaining : Math.max(0, total - cur);
        if (total > 1) {
          const remText = rem === 0 ? 'Último dia justificado (conclui hoje)' : rem === 1 ? 'Resta 1 dia para finalizar a justificativa' : `Faltam ${rem} dias para finalizar a justificativa`;
          const cleanJust = rec.justification && !rec.justification.includes('•') ? ` | ${rec.justification}` : '';
          detail = `Dia ${cur} de ${total} • ${remText}${cleanJust}`;
        } else {
          detail = rec.justification || 'Comunicação prévia homologada';
        }
      } else if (rec.status === 'atestado_medico') {
        absenceLabel = 'Atestado Médico';
        const total = rec.medicalDays || rec.durationDays || 1;
        const cur = rec.medicalDayCurrent || 1;
        const rem = rec.medicalDaysRemaining !== undefined ? rec.medicalDaysRemaining : Math.max(0, total - cur);
        if (total > 1) {
          const remText = rem === 0 ? 'Último dia de atestado (conclui hoje)' : rem === 1 ? 'Resta 1 dia para finalizar o atestado' : `Faltam ${rem} dias para finalizar o atestado`;
          const cleanCert = rec.medicalCertificate && !rec.medicalCertificate.includes('•') ? ` | ${rec.medicalCertificate}` : '';
          detail = `Dia ${cur} de ${total} • ${remText}${cleanCert}`;
        } else {
          detail = rec.medicalCertificate || rec.justification || 'Atestado médico de 1 dia';
        }
      } else if (rec.status === 'atraso') {
        absenceLabel = 'Atraso (Entradas & Saídas • Fora da fila de falta)';
        detail = rec.justification || 'Entrada tardia regularizada em Entradas & Saídas';
      }

      // Check if an alert was already triggered for this student on this date
      const existingAlert = alerts.find(
        a => a.studentId === rec.studentId && isSameDay(a.sentAt, selectedDate)
      );

      // Histórico real do estudante até a data selecionada para cômputo fidedigno
      const studentHistory = allAttendanceRecords
        .filter(r => r.studentId === rec.studentId && (r.date || '') <= selectedDate)
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

      const hasSelectedDateInHistory = studentHistory.some(r => isSameDay(r.date, selectedDate));
      const effectiveHistory = hasSelectedDateInHistory ? studentHistory : [rec, ...studentHistory];

      let consAbs = 0;
      for (const r of effectiveHistory) {
        if (r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico') {
          consAbs++;
        } else if (r.status === 'presente' || (r.status as any) === 'atraso') {
          break;
        }
      }
      if (consAbs === 0) consAbs = 1;

      const totalSchoolDays = student?.totalSchoolDays || 46;
      const totalAbsences = effectiveHistory.filter(
        r => r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico'
      ).length;
      const calculatedRate = Math.max(0, Math.min(100, Math.round(((totalSchoolDays - totalAbsences) / totalSchoolDays) * 100)));

      list.push({
        studentId: rec.studentId,
        studentName,
        className,
        classId: rec.classId || student?.classId || '',
        ra: student?.ra,
        absenceType: rec.status as any,
        absenceLabel,
        detail,
        guardianName,
        guardianPhone,
        guardianRelationship: student?.guardianRelationship || 'Responsável',
        phoneOutdated: Boolean(student?.phoneOutdated),
        consecutiveAbsences: consAbs,
        attendanceRate: calculatedRate,
        existingAlert,
      });
    });

    // 2. Also check students who entered late via gate if not already marked
    (dailyGateRecords || [])
      .filter(g => g.type === 'entrada_tardia')
      .forEach(gate => {
        const alreadyInList = list.some(i => i.studentId === gate.studentId);
        if (!alreadyInList) {
          const student = allStudents.find(s => s.id === gate.studentId) || storageService.getStudentById(gate.studentId);
          const existingAlert = alerts.find(
            a => a.studentId === gate.studentId && isSameDay(a.sentAt, selectedDate)
          );

          list.push({
            studentId: gate.studentId,
            studentName: gate.studentName,
            className: gate.className,
            classId: gate.classId,
            ra: student?.ra,
            absenceType: 'atraso_portaria',
            absenceLabel: 'Atraso (Entradas & Saídas)',
            detail: `Entrada às ${gate.time} • Motivo: ${gate.reason}`,
            guardianName: student?.guardianName || gate.guardianOrAuthorizedPerson || 'Responsável',
            guardianPhone: student?.guardianPhone || gate.guardianPhone || '(11) 99999-9999',
            guardianRelationship: student?.guardianRelationship || 'Responsável',
            consecutiveAbsences: student?.consecutiveAbsences || 0,
            attendanceRate: student?.attendanceRate || 90,
            existingAlert,
          });
        }
      });

    return list;
  }, [dailyRecords, dailyGateRecords, students, alerts, selectedDate]);

  // Filtered daily absentees according to Ronda AOE filter, class, type, and search query
  const hasActiveRondaFilter = Boolean(rondaFilterStudentIds && rondaFilterStudentIds.length > 0);
  const filteredDailyAbsentees = useMemo(() => {
    const rondaSet = hasActiveRondaFilter ? new Set(rondaFilterStudentIds!) : null;
    return dailyAbsentees.filter(item => {
      if (rondaSet && !rondaSet.has(item.studentId)) return false;
      const matchesClass = selectedClassFilter === 'todas' || item.classId === selectedClassFilter;
      const matchesType =
        selectedTypeFilter === 'todas' ||
        item.absenceType === selectedTypeFilter ||
        (selectedTypeFilter === 'atraso_portaria' && (item.absenceType as string) === 'atraso');
      const matchesSearch =
        dailySearch.trim() === '' ||
        item.studentName.toLowerCase().includes(dailySearch.toLowerCase()) ||
        item.guardianName.toLowerCase().includes(dailySearch.toLowerCase()) ||
        item.className.toLowerCase().includes(dailySearch.toLowerCase()) ||
        (item.ra && item.ra.toLowerCase().includes(dailySearch.toLowerCase()));

      return matchesClass && matchesType && matchesSearch;
    });
  }, [dailyAbsentees, selectedClassFilter, selectedTypeFilter, dailySearch, hasActiveRondaFilter, rondaFilterStudentIds]);

  // Counts for the daily dashboard metrics
  const totalDailyAbsences = dailyAbsentees.length;
  const unjustifiedCount = dailyAbsentees.filter(i => i.absenceType === 'falta_injustificada').length;
  const justifiedOrMedicalCount = dailyAbsentees.filter(
    i => i.absenceType === 'falta_justificada' || i.absenceType === 'atestado_medico'
  ).length;
  const alreadyNotifiedCount = dailyAbsentees.filter(
    i => i.absenceType === 'falta_injustificada' && Boolean(i.existingAlert)
  ).length;
  const pendingNotificationCount = Math.max(0, unjustifiedCount - alreadyNotifiedCount);

  // Generate WhatsApp message text for a specific absentee (exclusivo para falta injustificada)
  const generateWhatsAppMessage = (item: DailyAbsenteeItem): string => {
    const formattedDate = new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR');
    const schoolName = storageService.getActiveSchool()?.name || 'Unidade Escolar';

    if (item.consecutiveAbsences >= 3) {
      return `Prezado(a) ${item.guardianName}, a ${schoolName} comunica com URGÊNCIA que o(a) estudante ${item.studentName} (${item.className}) não compareceu à escola no dia ${formattedDate}, acumulando ${item.consecutiveAbsences} ausências consecutivas (índice atual de ${item.attendanceRate}%). Solicitamos entrar em contato imediatamente com a Coordenação/Direção Escolar para justificar a ausência e evitar o acionamento do Conselho Tutelar via Sistema de Busca Ativa.`;
    }

    return `Prezado(a) ${item.guardianName}, informamos que o(a) estudante ${item.studentName} (${item.className}) registrou ausência injustificada às aulas no dia ${formattedDate}. Solicitamos que entre em contato com a escola ou envie a devida justificativa. A frequência escolar diária é essencial para o desenvolvimento pedagógico. ${schoolName}.`;
  };

  // Direct WhatsApp single dispatch (restrito estritamente a faltas injustificadas)
  const handleDirectWhatsApp = async (item: DailyAbsenteeItem) => {
    if (item.absenceType !== 'falta_injustificada') return;

    const message = generateWhatsAppMessage(item);
    const rawPhone = item.guardianPhone.replace(/\D/g, '');
    const cleanPhone = rawPhone.startsWith('55') ? rawPhone : `55${rawPhone}`;
    const url = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;

    // Abre conversa WhatsApp em nova guia via link seguro (compatível com iframe)
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.click();

    void registrarAuditoria(
      'DISPAROU_WHATSAPP_INDIVIDUAL',
      'busca_ativa',
      item.studentId,
      `Comunicado WhatsApp enviado para responsável de ${item.studentName} (${item.className}).`
    );

    // Persist alert in database
    if (onSendAlertDirect) {
      try {
        await onSendAlertDirect({
          studentId: item.studentId,
          channel: 'whatsapp',
          messageContent: message,
          triggerReason: item.consecutiveAbsences >= 3 ? '3_faltas_consecutivas' : 'alerta_manual',
          triggerLabel: item.absenceLabel,
        });
      } catch (err) {
        console.error('Erro ao registrar alerta no banco:', err);
      }
    } else {
      // Fallback local
      const newAlert: ParentAlert = {
        id: `alt-${Date.now()}-${item.studentId}`,
        studentId: item.studentId,
        studentName: item.studentName,
        classId: item.classId,
        className: item.className,
        guardianName: item.guardianName,
        guardianPhone: item.guardianPhone,
        channel: 'whatsapp',
        triggerReason: item.consecutiveAbsences >= 3 ? '3_faltas_consecutivas' : 'alerta_manual',
        triggerLabel: item.absenceLabel,
        messageContent: message,
        status: 'enviado',
        sentAt: new Date().toISOString(),
        autoGenerated: true,
      };
      storageService.addAlert(newAlert);
      if (onRefresh) onRefresh();
    }
  };

  // Copy message to clipboard
  const handleCopyMessage = (item: DailyAbsenteeItem) => {
    if (item.absenceType !== 'falta_injustificada') return;
    const text = generateWhatsAppMessage(item);
    navigator.clipboard.writeText(text);
    setCopiedId(item.studentId);
    setTimeout(() => setCopiedId(null), 2500);
  };

  // Open Bulk WhatsApp Modal populated with the day's unjustified absences only
  const handleOpenBulkForDaily = () => {
    // Filtragem estrita: Envio via WhatsApp ocorre exclusivamente para Ausência Injustificada
    const unjustifiedOnly = filteredDailyAbsentees.filter(item => item.absenceType === 'falta_injustificada');

    const preparedAlerts: ParentAlert[] = unjustifiedOnly.map(item => {
      if (item.existingAlert) {
        return item.existingAlert;
      }
      return {
        id: `alt-bulk-${item.studentId}-${selectedDate}`,
        studentId: item.studentId,
        studentName: item.studentName,
        classId: item.classId,
        className: item.className,
        guardianName: item.guardianName,
        guardianPhone: item.guardianPhone,
        channel: 'whatsapp',
        triggerReason: item.consecutiveAbsences >= 3 ? '3_faltas_consecutivas' : 'alerta_manual',
        triggerLabel: item.absenceLabel,
        messageContent: generateWhatsAppMessage(item),
        status: 'pendente' as any,
        sentAt: new Date().toISOString(),
        autoGenerated: true,
      };
    });

    persistedBulkIdsRef.current = {};
    setBulkAlertsList(preparedAlerts);
    setIsBulkWhatsAppOpen(true);
  };

  // Filter alerts for general history tab
  const filteredAlerts = (localAlerts || []).filter(a => {
    const matchesStatus = filterStatus === 'todos' || a.status === filterStatus;
    const matchesChannel = filterChannel === 'todos' || a.channel === filterChannel;
    const matchesSearch =
      a.studentName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      a.guardianName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      a.className.toLowerCase().includes(searchQuery.toLowerCase()) ||
      a.triggerLabel.toLowerCase().includes(searchQuery.toLowerCase());

    return matchesStatus && matchesChannel && matchesSearch;
  });

  const totalAlerts = (localAlerts || []).length;
  const deliveredCount = (localAlerts || []).filter(a => a.status === 'entregue' || a.status === 'lido' || a.status === 'respondido').length;
  const readCount = (localAlerts || []).filter(a => a.status === 'lido' || a.status === 'respondido').length;
  const respondedCount = (localAlerts || []).filter(a => a.status === 'respondido' || a.guardianFeedback).length;
  const responseRate = totalAlerts > 0 ? ((respondedCount / totalAlerts) * 100).toFixed(0) : '0';

  // Migrated Attendance Metrics from RealTimeAttendance for the selectedDate
  const attendanceMetrics = useMemo(() => {
    const presentCount = (dailyRecords || []).filter(r => r.status === 'presente').length;
    const unjustifiedCount = (dailyRecords || []).filter(r => r.status === 'falta_injustificada').length;
    const justifiedCount = (dailyRecords || []).filter(r => r.status === 'falta_justificada').length;
    const medicalCount = (dailyRecords || []).filter(r => r.status === 'atestado_medico').length;
    const lateStudentIds = new Set<string>();
    (dailyRecords || [])
      .filter(r => r.status === 'atraso')
      .forEach(r => lateStudentIds.add(r.studentId));
    (dailyGateRecords || [])
      .filter(g => g.type === 'entrada_tardia')
      .forEach(g => lateStudentIds.add(g.studentId));
    const lateCount = lateStudentIds.size;

    return {
      presentes: presentCount,
      faltasInjust: unjustifiedCount,
      faltasJustif: justifiedCount,
      atestados: medicalCount,
      atrasos: lateCount,
      totalLancados: (dailyRecords || []).length,
    };
  }, [dailyRecords, dailyGateRecords]);

  const handleSimulateStatus = async (alertId: string, status: AlertStatus, defaultFeedback?: string) => {
    setIsUpdating(true);
    try {
      await onUpdateAlertStatus(alertId, status, defaultFeedback);
      if (selectedAlertForReply?.id === alertId) {
        setSelectedAlertForReply(null);
        setCustomReplyText('');
      }
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Submenus Nível 2 padronizados + Ações */}
      <ModuleSubTabs
        tabs={[
          {
            id: 'daily_absences',
            label: 'Ausências do Dia',
            icon: <Calendar className="w-3.5 h-3.5" />,
            badge: totalDailyAbsences > 0 ? totalDailyAbsences : undefined,
            badgeTone: totalDailyAbsences > 0 ? 'danger' : 'neutral',
          },
          {
            id: 'all_alerts',
            label: 'Histórico',
            icon: <BellRing className="w-3.5 h-3.5" />,
            badge: totalAlerts,
          },
        ]}
        activeTabId={activeSubTab}
        onSelectTab={id => setActiveSubTab(id as 'daily_absences' | 'all_alerts')}
        helpTitle="Ausências & Comunicados"
        helpContent="Visualize faltas injustificadas, justificadas, atestados e atrasos do dia para envio direto de comunicados aos responsáveis e consulte todo o histórico de respostas."
        rightContent={
          !isArchived ? (
            <>
              {activeSubTab === 'daily_absences' && filteredDailyAbsentees.some(i => i.absenceType === 'falta_injustificada') && (
                <button
                  type="button"
                  onClick={handleOpenBulkForDaily}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer whitespace-nowrap"
                  title="Abrir Fila Guiada de WhatsApp 1-a-1 (anti-bloqueio) com modelos e variáveis automáticas"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>
                    Fila WhatsApp ({filteredDailyAbsentees.filter(i => i.absenceType === 'falta_injustificada').length})
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={onOpenNewAlertModal}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Novo comunicado</span>
              </button>
            </>
          ) : undefined
        }
      />

      {/* ============================================================== */}
      {/* SUB-VIEW 1: PAINEL DE AUSÊNCIAS DO DIA & DISPARO WHATSAPP       */}
      {/* ============================================================== */}
      {activeSubTab === 'daily_absences' && (
        <div className="space-y-4 animate-in fade-in duration-150">
          {/* Banner de Filtro Direto vindo da Ronda Rápida AOE */}
          {hasActiveRondaFilter && (
            <div className="bg-rose-50 border-2 border-rose-300 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 animate-in fade-in">
              <div className="flex items-center gap-2.5 text-xs text-rose-950 font-semibold">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>
                  <strong>Fila filtrada pela Frequência Diária:</strong> exibindo{' '}
                  <strong>{filteredDailyAbsentees.length}</strong> de{' '}
                  <strong>{rondaFilterStudentIds?.length || 0}</strong> estudante(s) que atingiram critério de alerta em{' '}
                  <strong>{new Date(selectedDate + 'T12:00:00').toLocaleDateString('pt-BR')}</strong>.
                </span>
              </div>
              {onClearRondaFilter && (
                <button
                  type="button"
                  onClick={() => {
                    onClearRondaFilter();
                    setSelectedTypeFilter('todas');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white hover:bg-rose-100 text-rose-800 border border-rose-300 text-xs font-bold cursor-pointer transition-colors shrink-0"
                >
                  Mostrar todos
                </button>
              )}
            </div>
          )}

          {/* MIGRATED ATTENDANCE METRICS (Presentes, Faltas Injust., Faltas Justif., Atestados, Atrasos) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
            {/* 1. Presentes */}
            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 shadow-2xs">
              <div className="text-xs text-emerald-800 font-bold flex items-center justify-between">
                <span>Presentes</span>
                <UserCheck className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-black text-emerald-950 mt-1.5">{attendanceMetrics.presentes}</div>
              <div className="text-[11px] text-emerald-700 mt-0.5 font-medium">Estudantes em sala</div>
            </div>

            {/* 2. Faltas Injustificadas */}
            <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 shadow-2xs">
              <div className="text-xs text-rose-800 font-bold flex items-center justify-between">
                <span>Faltas Injust.</span>
                <UserX className="w-4 h-4 text-rose-600" />
              </div>
              <div className="text-2xl font-black text-rose-950 mt-1.5">{attendanceMetrics.faltasInjust}</div>
              <div className="text-[11px] text-rose-700 mt-0.5 font-medium">Contam para evasão</div>
            </div>

            {/* 3. Faltas Justificadas */}
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 shadow-2xs">
              <div className="text-xs text-amber-800 font-bold flex items-center justify-between">
                <span>Faltas Justif.</span>
                <AlertTriangle className="w-4 h-4 text-amber-600" />
              </div>
              <div className="text-2xl font-black text-amber-950 mt-1.5">{attendanceMetrics.faltasJustif}</div>
              <div className="text-[11px] text-amber-700 mt-0.5 font-medium">Avisadas pela família</div>
            </div>

            {/* 4. Atestados Médicos */}
            <div className="bg-cyan-50 border border-cyan-200 rounded-2xl p-4 shadow-2xs">
              <div className="text-xs text-cyan-800 font-bold flex items-center justify-between">
                <span>Atestados Méd.</span>
                <Stethoscope className="w-4 h-4 text-cyan-600" />
              </div>
              <div className="text-2xl font-black text-cyan-950 mt-1.5">{attendanceMetrics.atestados}</div>
              <div className="text-[11px] text-cyan-700 mt-0.5 font-medium">Não contam ausência</div>
            </div>

            {/* 5. Atrasos / Portaria */}
            <div className="bg-purple-50 border border-purple-200 rounded-2xl p-4 shadow-2xs col-span-2 sm:col-span-1">
              <div className="text-xs text-purple-800 font-bold flex items-center justify-between">
                <span>Atrasos / Entradas &amp; Saídas</span>
                <Clock className="w-4 h-4 text-purple-600" />
              </div>
              <div className="text-2xl font-black text-purple-950 mt-1.5">{attendanceMetrics.atrasos}</div>
              <div className="text-[11px] text-purple-700 mt-0.5 font-medium">Entradas tardias</div>
            </div>
          </div>

          {/* Notification Dispatch Progress Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-3 sm:px-4 shadow-2xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-700">
              <MessageSquare className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                <strong>{totalDailyAbsences} ausências totais</strong> nesta data ({unjustifiedCount} injustificadas, {justifiedOrMedicalCount} justificadas/atestados) •{' '}
                <strong className="text-emerald-700">{alreadyNotifiedCount}</strong> comunicados enviados às famílias •{' '}
                <strong className="text-amber-700">{pendingNotificationCount}</strong> pendentes de envio
              </span>
            </div>
            {filteredDailyAbsentees.some(i => i.absenceType === 'falta_injustificada') && (
              <button
                type="button"
                onClick={handleOpenBulkForDaily}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Fila WhatsApp ({filteredDailyAbsentees.filter(i => i.absenceType === 'falta_injustificada').length})</span>
              </button>
            )}
          </div>

          {/* Alerta discreto de atualização cadastral para telefones inválidos/sem WhatsApp */}
          {(() => {
            const outdatedStudents = (students.length > 0 ? students : storageService.getStudents()).filter(
              s => s.phoneOutdated && s.status !== 'transferido'
            );
            if (outdatedStudents.length === 0) return null;
            return (
              <div className="bg-amber-50/90 border border-amber-300 rounded-xl px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-950">
                <div className="flex items-center gap-2">
                  <PhoneOff className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    <strong>Atualização Cadastral Pendente (Secretaria/AOE):</strong>{' '}
                    {outdatedStudents.length} estudante(s) com telefone sinalizado como inválido/sem WhatsApp:
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {outdatedStudents.slice(0, 4).map(st => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => handleOpenStudentFicha(st.id, st.name)}
                      className="px-2 py-0.5 rounded-md bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 font-bold text-[11px] cursor-pointer"
                    >
                      {st.name.split(' ')[0]} ({st.className})
                    </button>
                  ))}
                  {outdatedStudents.length > 4 && (
                    <span className="text-[11px] font-bold text-amber-800">
                      +{outdatedStudents.length - 4}
                    </span>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Delete Success Toast */}
          {deleteSuccessMsg && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl flex items-center justify-between gap-2 text-xs font-bold animate-in fade-in">
              <div className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-600" />
                <span>{deleteSuccessMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setDeleteSuccessMsg(null)}
                className="cursor-pointer text-emerald-700 hover:text-emerald-900"
              >
                ✕
              </button>
            </div>
          )}

          {/* Filter Bar for Daily Absences */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Buscar aluno, RA ou responsável..."
                  value={dailySearch}
                  onChange={e => setDailySearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowDailyFilters(prev => !prev)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border flex items-center gap-1.5 cursor-pointer transition-colors ${
                    showDailyFilters || selectedClassFilter !== 'todas' || selectedTypeFilter !== 'todas' || selectedDate !== todayStr
                      ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Filtros</span>
                  <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showDailyFilters ? 'rotate-180' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => loadDailyAbsences(selectedDate, true)}
                  className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 transition-colors cursor-pointer"
                  title="Atualizar"
                >
                  <RefreshCw className={`w-4 h-4 ${isLoadingDaily ? 'animate-spin text-indigo-600' : ''}`} />
                </button>
              </div>
            </div>

            {showDailyFilters && (
              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-3 animate-in fade-in duration-150">
                <div className="flex items-center gap-1.5">
                  <label className="text-xs font-bold text-slate-700 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Data:</span>
                  </label>
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={e => setSelectedDate(e.target.value)}
                    className="text-xs bg-indigo-50/60 border border-indigo-200 rounded-lg px-2.5 py-1.5 font-bold text-indigo-950 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden cursor-pointer"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  <label className="text-xs font-bold text-slate-700">Turma:</label>
                  <select
                    value={selectedClassFilter}
                    onChange={e => setSelectedClassFilter(e.target.value)}
                    className="text-xs bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 font-semibold text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden cursor-pointer"
                  >
                    <option value="todas">Todas</option>
                    {classes.map(cls => (
                      <option key={cls.id} value={cls.id}>
                        {cls.name} ({cls.shift})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <label className="text-xs font-bold text-slate-700">Tipo:</label>
                  <select
                    value={selectedTypeFilter}
                    onChange={e => setSelectedTypeFilter(e.target.value)}
                    className="text-xs bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 font-semibold text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden cursor-pointer"
                  >
                    <option value="todas">Todos</option>
                    <option value="falta_injustificada">Falta Injustificada</option>
                    <option value="falta_justificada">Falta Justificada</option>
                    <option value="atestado_medico">Atestado Médico</option>
                    <option value="atraso_portaria">Atraso (Entradas &amp; Saídas)</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Table of Absent Students */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-3 px-4">Estudante & Turma</th>
                    <th className="py-3 px-3">Tipo de Ausência</th>
                    <th className="py-3 px-3">Motivo / Detalhes</th>
                    <th className="py-3 px-3">Responsável & Contato</th>
                    <th className="py-3 px-3">Status Notificação</th>
                    <th className="py-3 px-4 text-right">Ação de Contato (Mensagem)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredDailyAbsentees.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-400">
                        {isLoadingDaily ? (
                          <div className="flex items-center justify-center gap-2 text-indigo-600 font-medium">
                            <RefreshCw className="w-4 h-4 animate-spin" />
                            <span>Consultando registros escolares...</span>
                          </div>
                        ) : (
                          <div>
                            <CheckCircle className="w-8 h-8 text-emerald-500 mx-auto mb-2 opacity-80" />
                            <p className="font-semibold text-slate-700 text-sm">
                              Nenhuma ausência registrada.
                            </p>
                          </div>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredDailyAbsentees.map(item => {
                      const isUnjustified = item.absenceType === 'falta_injustificada';
                      const isJustified = item.absenceType === 'falta_justificada';
                      const isMedical = item.absenceType === 'atestado_medico';
                      const isLate = item.absenceType === 'atraso_portaria';
                      const isNotified = Boolean(item.existingAlert);

                      return (
                        <tr key={item.studentId} className="hover:bg-slate-50/80 transition-colors">
                          {/* Student */}
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-2.5">
                              <div
                                className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${
                                  isUnjustified
                                    ? 'bg-rose-100 text-rose-800'
                                    : isMedical
                                    ? 'bg-cyan-100 text-cyan-800'
                                    : isJustified
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-purple-100 text-purple-800'
                                }`}
                              >
                                {item.studentName.charAt(0)}
                              </div>
                              <div>
                                <button
                                  type="button"
                                  onClick={() => handleOpenStudentFicha(item.studentId, item.studentName)}
                                  className="font-bold text-slate-900 hover:text-indigo-600 text-left transition-colors cursor-pointer text-xs"
                                >
                                  {item.studentName}
                                </button>
                                <div className="text-[11px] text-slate-500 flex items-center gap-1.5 mt-0.5">
                                  <span className="font-semibold text-slate-700">{item.className}</span>
                                  {item.ra && <span>• RA: {item.ra}</span>}
                                  {item.consecutiveAbsences >= 2 && (
                                    <span
                                      className={`font-extrabold px-1.5 py-0.2 rounded text-[10px] ${
                                        item.consecutiveAbsences >= 3
                                          ? 'bg-rose-100 text-rose-800'
                                          : 'bg-amber-100 text-amber-800'
                                      }`}
                                    >
                                      {item.consecutiveAbsences} seguidas
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Absence Type */}
                          <td className="py-3.5 px-3">
                            <span
                              className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full border ${
                                isUnjustified
                                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                                  : isMedical
                                  ? 'bg-cyan-50 text-cyan-800 border-cyan-200'
                                  : isJustified
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-purple-50 text-purple-800 border-purple-200'
                              }`}
                            >
                              {isUnjustified && <UserX className="w-3 h-3" />}
                              {isMedical && <Stethoscope className="w-3 h-3" />}
                              {isJustified && <FileText className="w-3 h-3" />}
                              {isLate && <DoorOpen className="w-3 h-3" />}
                              <span>{item.absenceLabel}</span>
                            </span>
                          </td>

                          {/* Details / Justification */}
                          <td className="py-3.5 px-3">
                            {isMedical ? (
                              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cyan-50 border border-cyan-200 text-cyan-900 font-medium text-[11px]" title={item.detail}>
                                <Stethoscope className="w-3 h-3 text-cyan-700 shrink-0" />
                                <span>{item.detail}</span>
                              </div>
                            ) : item.detail ? (
                              <div className="text-xs text-slate-700 max-w-[200px] truncate" title={item.detail}>
                                {item.detail}
                              </div>
                            ) : (
                              <span className="text-slate-400 italic text-[11px]">Sem justificativa</span>
                            )}
                          </td>

                          {/* Guardian & Contact */}
                          <td className="py-3.5 px-3">
                            <div className="text-xs font-semibold text-slate-900">{item.guardianName}</div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-1.5 mt-0.5 flex-wrap">
                              <span className="inline-flex items-center gap-1">
                                <Phone className="w-3 h-3 text-emerald-600" />
                                <span className="font-mono">{item.guardianPhone}</span>
                              </span>
                              {item.phoneOutdated && (
                                <span
                                  className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.2 rounded bg-rose-100 text-rose-800 border border-rose-200"
                                  title="Sinalizado como inválido/sem WhatsApp — solicitar atualização cadastral"
                                >
                                  <PhoneOff className="w-2.5 h-2.5" />
                                  <span>Desatualizado</span>
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Notification Status */}
                          <td className="py-3.5 px-3">
                            {!isUnjustified ? (
                              <span
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md"
                                title="Ausências justificadas ou com atestado não requerem envio de comunicado de cobrança"
                              >
                                <span>Não requer aviso</span>
                              </span>
                            ) : isNotified ? (
                              <div className="flex flex-col">
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                                  <CheckCheck className="w-3 h-3 text-emerald-600" />
                                  <span>Mensagem Enviada</span>
                                </span>
                                <span className="text-[10px] text-slate-400 mt-0.5">
                                  {new Date(item.existingAlert!.sentAt).toLocaleTimeString('pt-BR', {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </div>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                                <Clock className="w-3 h-3 text-amber-600" />
                                <span>Pendente de Envio</span>
                              </span>
                            )}
                          </td>

                          {/* Actions: Send Message, Copy, View Details */}
                          <td className="py-3.5 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {/* Direct Message Button - Exclusivo para Falta Injustificada */}
                              {isUnjustified ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleDirectWhatsApp(item)}
                                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer"
                                    title="Abrir mensagem pronta para envio direto ao responsável"
                                  >
                                    <MessageSquare className="w-3.5 h-3.5" />
                                    <span>{isNotified ? 'Reenviar Mensagem' : 'Enviar Mensagem'}</span>
                                  </button>

                                  {/* Copy message button */}
                                  <button
                                    type="button"
                                    onClick={() => handleCopyMessage(item)}
                                    className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                                      copiedId === item.studentId
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                                        : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200'
                                    }`}
                                    title="Copiar texto da mensagem de ausência injustificada"
                                  >
                                    {copiedId === item.studentId ? (
                                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </>
                              ) : (
                                <span className="text-[11px] text-slate-400 font-medium px-2 py-1 bg-slate-50 rounded-lg border border-slate-200">
                                  {isMedical ? 'Atestado Médico' : isJustified ? 'Justificada' : 'Entrada Tardia'}
                                </span>
                              )}

                              {/* Student dossier */}
                              <button
                                type="button"
                                onClick={() => handleOpenStudentFicha(item.studentId, item.studentName)}
                                className="p-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200 transition-colors cursor-pointer"
                                title="Ver ficha e dossiê completo do estudante"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* SUB-VIEW 2: HISTÓRICO GERAL DE ALERTAS & RESPOSTAS DOS PAIS   */}
      {/* ============================================================== */}
      {activeSubTab === 'all_alerts' && (
        <div className="space-y-4 animate-in fade-in duration-150">
          {/* Overview Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500 font-medium">Total de Alertas Emitidos</div>
              <div className="text-2xl font-extrabold text-slate-900 mt-1">{totalAlerts}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">Gatilho automático e manual</div>
            </div>

            <div className="bg-blue-50 border border-blue-100 rounded-lg p-3.5">
              <div className="text-xs text-blue-700 font-medium">Entregues com Sucesso</div>
              <div className="text-2xl font-extrabold text-blue-950 mt-1">{deliveredCount}</div>
              <div className="text-[11px] text-blue-700 mt-0.5">Confirmação de envio</div>
            </div>

            <div className="bg-indigo-50 border border-indigo-100 rounded-lg p-3.5">
              <div className="text-xs text-indigo-700 font-medium">Lidos pelos Pais</div>
              <div className="text-2xl font-extrabold text-indigo-950 mt-1">{readCount}</div>
              <div className="text-[11px] text-indigo-700 mt-0.5">Confirmação de leitura</div>
            </div>

            <div className="bg-emerald-50 border border-emerald-100 rounded-lg p-3.5">
              <div className="text-xs text-emerald-700 font-medium">Taxa de Resposta / Retorno</div>
              <div className="text-2xl font-extrabold text-emerald-950 mt-1">{responseRate}%</div>
              <div className="text-[11px] text-emerald-700 mt-0.5">{respondedCount} respostas registradas</div>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Buscar aluno, responsável ou turma..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowHistoryFilters(prev => !prev)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border flex items-center justify-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
                  showHistoryFilters || filterChannel !== 'todos' || filterStatus !== 'todos'
                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Filtros</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showHistoryFilters ? 'rotate-180' : ''}`} />
              </button>
            </div>

            {showHistoryFilters && (
              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2 animate-in fade-in duration-150">
                <select
                  value={filterChannel}
                  onChange={e => setFilterChannel(e.target.value)}
                  className="text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                >
                  <option value="todos">Todos os canais</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                  <option value="ligacao">Ligação</option>
                </select>

                <select
                  value={filterStatus}
                  onChange={e => setFilterStatus(e.target.value)}
                  className="text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                >
                  <option value="todos">Todos os status</option>
                  <option value="enviado">Enviado</option>
                  <option value="entregue">Entregue</option>
                  <option value="lido">Lido</option>
                  <option value="respondido">Respondido</option>
                </select>
              </div>
            )}
          </div>

          {/* Feed of Alerts */}
          <div className="space-y-4">
            {filteredAlerts.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-8 text-center space-y-3">
                <p className="text-sm font-medium text-slate-500">Nenhum comunicado encontrado.</p>
                <button
                  type="button"
                  onClick={onOpenNewAlertModal}
                  className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Novo comunicado</span>
                </button>
              </div>
            ) : (
              filteredAlerts.map(alert => {
                const isWhatsApp = alert.channel === 'whatsapp';
                const hasFeedback = Boolean(alert.guardianFeedback);

                return (
                  <div
                    key={alert.id}
                    className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 shadow-xs hover:border-slate-300 transition-all"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-100 pb-3.5">
                      <div className="flex items-start gap-3">
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                            isWhatsApp
                              ? 'bg-emerald-100 text-emerald-700'
                              : alert.channel === 'sms'
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-purple-100 text-purple-700'
                          }`}
                        >
                          {isWhatsApp ? <Smartphone className="w-5 h-5" /> : <Phone className="w-5 h-5" />}
                        </div>

                        <div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleOpenStudentFicha(alert.studentId, alert.studentName)}
                              className="font-bold text-slate-900 hover:text-indigo-600 text-left transition-colors cursor-pointer text-sm"
                            >
                              {alert.studentName}
                            </button>
                            <span className="text-xs text-slate-500">({alert.className})</span>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                              {alert.triggerLabel}
                            </span>
                          </div>

                          <div className="text-xs text-slate-600 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span>
                              Responsável: <strong>{alert.guardianName}</strong>
                            </span>
                            <span>•</span>
                            <span className="font-mono text-slate-500">{alert.guardianPhone}</span>
                            <span>•</span>
                            <span className="text-slate-400">
                              {new Date(alert.sentAt).toLocaleString('pt-BR', {
                                dateStyle: 'short',
                                timeStyle: 'short',
                              })}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Status indicator */}
                      <div className="flex items-center gap-2 self-start sm:self-auto">
                        <span
                          className={`text-xs font-bold px-2.5 py-1 rounded-full flex items-center gap-1 ${
                            alert.status === 'respondido'
                              ? 'bg-emerald-100 text-emerald-800'
                              : alert.status === 'lido'
                              ? 'bg-indigo-100 text-indigo-800'
                              : alert.status === 'entregue'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {alert.status === 'respondido' && <CheckCheck className="w-3.5 h-3.5 text-emerald-600" />}
                          {alert.status === 'lido' && <CheckCheck className="w-3.5 h-3.5 text-indigo-600" />}
                          {alert.status === 'entregue' && <CheckCircle className="w-3.5 h-3.5 text-blue-600" />}
                          {alert.status === 'enviado' && <Clock className="w-3.5 h-3.5 text-slate-500" />}
                          <span className="capitalize">{alert.status}</span>
                        </span>
                      </div>
                    </div>

                    {/* Message content */}
                    <div className="mt-3.5 bg-slate-50/70 border border-slate-200/80 rounded-lg p-3 text-xs text-slate-700 leading-relaxed font-sans">
                      {alert.messageContent}
                    </div>

                    {/* Feedback if responded */}
                    {hasFeedback && (
                      <div className="mt-3 bg-emerald-50/60 border border-emerald-200 rounded-lg p-3 text-xs text-emerald-900">
                        <div className="font-bold flex items-center gap-1.5 text-emerald-800 mb-1">
                          <MessageSquare className="w-3.5 h-3.5" />
                          <span>Resposta registrada pelo responsável:</span>
                        </div>
                        <p className="italic">"{alert.guardianFeedback}"</p>
                      </div>
                    )}

                    {/* Action bar for justification response / updating status */}
                    <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedAlertForReply(alert);
                            setCustomReplyText(alert.guardianFeedback || '');
                          }}
                          className={`px-3.5 py-2 rounded-xl font-extrabold text-xs cursor-pointer flex items-center gap-1.5 shadow-xs transition-all ${
                            hasFeedback
                              ? 'bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300'
                              : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
                          }`}
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          <span>
                            {hasFeedback
                              ? 'Editar Justificativa'
                              : 'Registrar Justificativa'}
                          </span>
                        </button>

                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 pl-1">
                          <span>Status:</span>
                          <button
                            type="button"
                            onClick={() => handleSimulateStatus(alert.id, 'entregue')}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded text-slate-700 font-semibold cursor-pointer"
                          >
                            Entregue
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSimulateStatus(alert.id, 'lido')}
                            className="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded font-semibold cursor-pointer"
                          >
                            Lido
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5">
                        {isWhatsApp && (
                          <a
                            href={`https://wa.me/${(alert.guardianPhone || '').replace(/\D/g, '')}?text=${encodeURIComponent(
                              alert.messageContent || ''
                            )}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs font-bold text-emerald-700 hover:text-emerald-800 flex items-center gap-1 cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>WhatsApp</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenStudentFicha(alert.studentId, alert.studentName)}
                          className="text-xs font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Ver Ficha</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setAlertToDelete(alert)}
                          className="text-xs font-semibold text-rose-600 hover:text-rose-800 hover:bg-rose-50 px-2 py-1 rounded-md transition-colors cursor-pointer flex items-center gap-1"
                          title="Excluir comunicado"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Excluir</span>
                        </button>
                      </div>
                    </div>

                    {/* Inline Justification / Reply Form */}
                    {selectedAlertForReply?.id === alert.id && (
                      <div className="mt-3 p-3.5 bg-indigo-50/70 rounded-xl border border-indigo-200 space-y-2">
                        <label className="text-xs font-bold text-indigo-950 block">
                          Justificativa ({alert.guardianName})
                        </label>
                        <textarea
                          rows={2}
                          value={customReplyText}
                          onChange={e => setCustomReplyText(e.target.value)}
                          placeholder="Ex: Consulta médica com atestado."
                          className="w-full text-xs p-2.5 bg-white border border-indigo-200 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedAlertForReply(null)}
                            className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-800 font-semibold cursor-pointer"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            disabled={!customReplyText.trim() || isUpdating}
                            onClick={() => handleSimulateStatus(alert.id, 'respondido', customReplyText)}
                            className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer"
                          >
                            Salvar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Fila Guiada de Disparo WhatsApp (Anti-Bloqueio) */}
      <BulkWhatsAppModal
        isOpen={isBulkWhatsAppOpen}
        onClose={() => setIsBulkWhatsAppOpen(false)}
        alerts={bulkAlertsList.length > 0 ? bulkAlertsList : alerts.filter(a => a.channel === 'whatsapp')}
        students={students}
        currentUser={currentUser}
        onMarkAsDelivered={async (alertId: string, renderedMessage?: string) => {
          const persistedId = persistedBulkIdsRef.current[alertId];
          const existingInStore =
            (persistedId && localAlerts.find(a => a.id === persistedId)) ||
            localAlerts.find(a => a.id === alertId) ||
            alerts.find(a => a.id === alertId);

          if (existingInStore) {
            await onUpdateAlertStatus(existingInStore.id, 'entregue');
          } else {
            const bulkItem = bulkAlertsList.find(a => a.id === alertId);
            if (bulkItem) {
              const realId = `alt-${Date.now()}-${bulkItem.studentId}`;
              persistedBulkIdsRef.current[alertId] = realId;
              const newAlert: ParentAlert = {
                ...bulkItem,
                id: realId,
                messageContent: renderedMessage || bulkItem.messageContent,
                status: 'entregue',
                sentAt: new Date().toISOString(),
              };
              storageService.addAlert(newAlert);
              if (onRefresh) {
                await onRefresh();
              }
            } else {
              await onUpdateAlertStatus(alertId, 'entregue');
            }
          }

          setBulkAlertsList(prev =>
            prev.map(a =>
              a.id === alertId
                ? { ...a, status: 'entregue', messageContent: renderedMessage || a.messageContent }
                : a
            )
          );
        }}
        onFlagInvalidPhone={async () => {
          if (onRefresh) {
            await onRefresh();
          }
        }}
      />

      {/* Alert Delete Confirmation Modal */}
      {alertToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-4 shadow-xs">
              <Trash2 className="w-6 h-6" />
            </div>

            <h3 className="text-base font-bold text-slate-900 text-center">
              Excluir Alerta do Histórico
            </h3>

            <p className="text-xs text-slate-600 text-center mt-2 leading-relaxed">
              Tem certeza que deseja excluir o registro de alerta enviado para o responsável de{' '}
              <strong className="text-slate-900">{alertToDelete.studentName}</strong> ({alertToDelete.className})?
            </p>

            <div className="mt-4 p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-1">
              <div className="text-slate-700">
                <strong>Data de Envio:</strong> {new Date(alertToDelete.sentAt).toLocaleString('pt-BR')}
              </div>
              <div className="text-slate-700">
                <strong>Motivo / Gatilho:</strong> {alertToDelete.triggerLabel || alertToDelete.triggerReason}
              </div>
              <div className="text-slate-700">
                <strong>Responsável:</strong> {alertToDelete.guardianName} ({alertToDelete.guardianPhone})
              </div>
            </div>

            <p className="text-[11px] text-rose-600 text-center mt-3 font-medium">
              Esta ação removerá este alerta da base permanente e atualizará a nuvem.
            </p>

            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setAlertToDelete(null)}
                disabled={isDeletingAlert}
                className="flex-1 py-2.5 px-4 rounded-xl border border-slate-300 text-slate-700 font-semibold text-xs hover:bg-slate-50 transition-all cursor-pointer"
              >
                Cancelar
              </button>

              <button
                type="button"
                onClick={handleConfirmDeleteAlert}
                disabled={isDeletingAlert}
                className="flex-1 py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                <span>{isDeletingAlert ? 'Excluindo...' : 'Sim, Excluir Alerta'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
