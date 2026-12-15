import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  FileText,
  Printer,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  TrendingDown,
  TrendingUp,
  Users,
  Building,
  Sparkles,
  RefreshCw,
  Search,
  Check,
  Clock,
  ChevronRight,
  Download,
  X,
  ShieldAlert,
  AlertOctagon,
  DoorOpen,
  Laptop,
  MessageSquare,
  Archive,
  Lock,
  Wrench,
  BarChart3,
  FileSpreadsheet,
  BookOpen,
  GraduationCap,
  FileDown
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Cell,
  CartesianGrid
} from 'recharts';
import { InfoTooltip } from './InfoTooltip';
import { registrarAuditoria } from '../lib/auditService';
import {
  MonthlyPedagogicalReport,
  SchoolClass,
  Student,
  ParentAlert,
  InterventionCase,
  AttendanceRecord,
  GateRecord,
  EquipmentItem,
  TeacherScheduleSlot,
  PlanningDocument,
  BimesterSynthesisSheet,
  School,
  UserSession,
  DEFAULT_ACADEMIC_YEAR,
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService, normalizeDateStr, deduplicateAttendanceRecords } from '../lib/firestoreService';
import { planningFirestoreService } from '../lib/planningFirestoreService';
import { sinteseFirestoreService } from '../lib/sinteseFirestoreService';
import { carregarOcorrenciasSeguro, carregarTabletsSeguro, lerCacheOcorrencias, lerCacheTablets } from '../lib/sheetsSyncService';
import { matchesAcademicYear } from '../lib/academicYearState';
import { DateRangeCalendar } from './DateRangeCalendar';
import {
  calculatePedagogicalReport,
  formatDateRangeLabel,
  getLocalTodayStr
} from '../utils/reportCalculator';
import { getCalendarMetricsSummary } from '../utils/calendarUtils';
import { ModuleHeaderShell, ModuleTabItem } from './ModuleLayout';
import {
  ExecutivePeriodScope,
  buildExecutiveSchoolReportData,
  exportBuscaAtivaExternalData,
  exportConvivaSPData,
  exportExecutiveReportExcel,
  exportExecutiveReportPDF,
  formatIsoBr,
  resolveExecutiveDateWindow,
} from '../utils/executiveReportsExport';

import { ReportsDossiesTab } from './ReportsDossiesTab';

interface MonthlyReportProps {
  report?: MonthlyPedagogicalReport | null;
  onSelectMonth?: (monthIndex: number) => void;
  selectedMonthIndex?: number;
  classes?: SchoolClass[];
  students?: Student[];
  allStudents?: Student[];
  alerts?: ParentAlert[];
  interventions?: InterventionCase[];
  currentUser?: UserSession | null;
  currentSchool?: School | null;
  schools?: School[];
  activeAcademicYear?: number;
  onRefreshData?: () => void;
  onOpenStudentDetail?: (studentId: string) => void;
  initialTab?: ReportTab;
  resetToHubKey?: number;
}

export type ReportTab =
  | 'hub'
  | 'executivo'
  | 'exportacoes_externas'
  | 'frequencia'
  | 'busca_ativa'
  | 'ocorrencias'
  | 'dossies'
  | 'equipamentos'
  | 'portaria'
  | 'transferidos';

const CAUSE_COLORS = ['#6366f1', '#f59e0b', '#ec4899', '#10b981', '#8b5cf6'];

function parseAnyDateToIso(raw?: string): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  const datePart = trimmed.split(/[T,\s]/)[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return datePart;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(datePart)) {
    const [d, m, y] = datePart.split('/');
    return `${y}-${m}-${d}`;
  }
  const brMatch = trimmed.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (brMatch) return `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`;
  const isoMatch = trimmed.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  return '';
}

function isIsoInRange(iso: string, start: string, end: string): boolean {
  if (!iso) return false;
  return iso >= start && iso <= end;
}

export const MonthlyReport: React.FC<MonthlyReportProps> = ({
  classes: propClasses,
  students: propStudents,
  allStudents: propAllStudents,
  alerts: propAlerts,
  interventions: propInterventions,
  currentUser,
  currentSchool,
  schools = [],
  activeAcademicYear = DEFAULT_ACADEMIC_YEAR,
  onRefreshData,
  onOpenStudentDetail,
  initialTab,
  resetToHubKey,
}) => {
  const todayStr = getLocalTodayStr();

  const [activeReportTab, setActiveReportTab] = useState<ReportTab>(initialTab || 'hub');
  useEffect(() => {
    if (initialTab) {
      setActiveReportTab(initialTab);
    }
  }, [initialTab]);
  const prevResetKeyRef = useRef(resetToHubKey);
  useEffect(() => {
    if (resetToHubKey !== prevResetKeyRef.current) {
      prevResetKeyRef.current = resetToHubKey;
      setActiveReportTab('hub');
    }
  }, [resetToHubKey]);
  const [startDate, setStartDate] = useState<string>(todayStr);
  const [endDate, setEndDate] = useState<string>(todayStr);
  const [isSingleDayMode, setIsSingleDayMode] = useState<boolean>(true);

  const [reportClasses, setReportClasses] = useState<SchoolClass[]>(() => {
    if (propClasses && propClasses.length > 0) return propClasses;
    const local = storageService.getClasses(undefined, activeAcademicYear);
    return local && local.length > 0 ? local : (propClasses || []);
  });

  const [reportStudents, setReportStudents] = useState<Student[]>(() => {
    if (propAllStudents && propAllStudents.length > 0) return propAllStudents;
    const local = storageService.getStudents(undefined, undefined, activeAcademicYear);
    if (local && local.length > 0) return local;
    return propStudents || [];
  });

  const [reportAlerts, setReportAlerts] = useState<ParentAlert[]>(() => {
    if (propAlerts && propAlerts.length > 0) return propAlerts;
    return storageService.getAlerts(undefined, activeAcademicYear);
  });

  const [reportInterventions, setReportInterventions] = useState<InterventionCase[]>(() => {
    if (propInterventions && propInterventions.length > 0) return propInterventions;
    return storageService.getInterventions(undefined, activeAcademicYear);
  });

  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>(() =>
    storageService.getAttendanceRecords(undefined, undefined, undefined, activeAcademicYear)
  );
  const [gateRecords, setGateRecords] = useState<GateRecord[]>(() =>
    storageService.getGateRecords(undefined, undefined, undefined, activeAcademicYear)
  );
  const [ocorrenciasData, setOcorrenciasData] = useState<{
    registros: any[];
    tratativasFamilia: any[];
  }>(() => {
    const cached = lerCacheOcorrencias(undefined, activeAcademicYear);
    return {
      registros: Array.isArray(cached?.registros)
        ? cached.registros.filter((r: any) => matchesAcademicYear(r?.anoLetivo, activeAcademicYear))
        : [],
      tratativasFamilia: Array.isArray(cached?.tratativasFamilia) ? cached.tratativasFamilia : [],
    };
  });
  const [equipamentosData, setEquipamentosData] = useState<{
    agendamentos: any[];
    equipamentos: EquipmentItem[];
    maxTablets?: number;
  }>(() => {
    const cached = lerCacheTablets(undefined, activeAcademicYear);
    return {
      agendamentos: Array.isArray(cached?.agendamentos)
        ? cached.agendamentos.filter((a: any) => matchesAcademicYear(a?.anoLetivo, activeAcademicYear))
        : [],
      equipamentos: Array.isArray(cached?.equipamentos) ? cached.equipamentos : [],
      maxTablets: cached?.maxTablets ?? 23,
    };
  });
  const [teacherSchedules, setTeacherSchedules] = useState<TeacherScheduleSlot[]>(() =>
    storageService.getTeacherSchedules(undefined, activeAcademicYear)
  );
  const [planningDocs, setPlanningDocs] = useState<PlanningDocument[]>(() =>
    planningFirestoreService
      .getCachedDocuments(currentSchool?.id || storageService.getActiveSchoolId())
      .filter(d => matchesAcademicYear(d.anoLetivo, activeAcademicYear))
  );
  const [synthesisSheets, setSynthesisSheets] = useState<BimesterSynthesisSheet[]>(() =>
    sinteseFirestoreService
      .getCachedSheets(currentSchool?.id || storageService.getActiveSchoolId())
      .filter(s => matchesAcademicYear(s.anoLetivo, activeAcademicYear))
  );
  const [executiveScope, setExecutiveScope] = useState<ExecutivePeriodScope>('anual');
  const [externalExportScope, setExternalExportScope] = useState<'calendario' | ExecutivePeriodScope>('anual');
  const [buscaAtivaOnlyRisk, setBuscaAtivaOnlyRisk] = useState<boolean>(false);
  const [exportToast, setExportToast] = useState<string>('');

  const [isLoading, setIsLoading] = useState<boolean>(() => attendanceRecords.length === 0);
  const [classFilterSearch, setClassFilterSearch] = useState<string>('');
  const [moduleSearchQuery, setModuleSearchQuery] = useState<string>('');

  // Modal Nominal de Alunos em Risco Crítico
  const [isCriticalModalOpen, setIsCriticalModalOpen] = useState<boolean>(false);
  const [criticalSearchQuery, setCriticalSearchQuery] = useState<string>('');
  const [criticalFilterOccurrences, setCriticalFilterOccurrences] = useState<
    'todos' | 'com_ocorrencia' | 'sem_ocorrencia'
  >('todos');

  useEffect(() => {
    if (propClasses && propClasses.length > 0) {
      setReportClasses(propClasses);
    }
  }, [propClasses]);

  useEffect(() => {
    if (propAllStudents && propAllStudents.length > 0) {
      setReportStudents(propAllStudents);
    } else if (propStudents && propStudents.length > 0) {
      const localAll = storageService.getStudents();
      const transferredLocal = localAll.filter(s => s.status === 'transferido');
      const ids = new Set(propStudents.map(s => s.id));
      setReportStudents([...propStudents, ...transferredLocal.filter(t => !ids.has(t.id))]);
    }
  }, [propAllStudents, propStudents]);

  const loadAllData = async (forceRefresh = false) => {
    if (forceRefresh || attendanceRecords.length === 0) {
      setIsLoading(true);
    }
    const sId = storageService.getActiveSchoolId();
    try {
      const [
        cloudRecords,
        cloudClasses,
        cloudStudents,
        cloudAlerts,
        cloudInterventions,
        cloudGate,
        ocorrRes,
        tabletsRes,
        cloudSchedules,
        cloudPlanningDocs,
        cloudSynthesisSheets
      ] = await Promise.all([
        firestoreService.getAttendanceRecords(undefined, sId, forceRefresh, activeAcademicYear).catch(() => null),
        firestoreService.getClasses(sId, activeAcademicYear).catch(() => []),
        firestoreService.getStudents(sId, activeAcademicYear).catch(() => []),
        firestoreService.getAlerts(sId, activeAcademicYear).catch(() => []),
        firestoreService.getInterventions(sId, activeAcademicYear).catch(() => []),
        firestoreService.getGateRecords(undefined, sId, activeAcademicYear).catch(() => []),
        carregarOcorrenciasSeguro([], [], forceRefresh, activeAcademicYear).catch(() => ({ data: null })),
        carregarTabletsSeguro(propClasses || [], forceRefresh, activeAcademicYear).catch(() => ({ data: null })),
        firestoreService.getTeacherSchedules(sId, activeAcademicYear).catch(() => []),
        planningFirestoreService.fetchDocuments(sId, forceRefresh).catch(() => []),
        sinteseFirestoreService.fetchSheets(sId, forceRefresh).catch(() => []),
      ]);

      if (cloudClasses && cloudClasses.length > 0) {
        setReportClasses(cloudClasses);
        storageService.setClasses(cloudClasses, sId);
      }
      if (cloudStudents && cloudStudents.length > 0) {
        setReportStudents(cloudStudents);
        storageService.setStudents(cloudStudents, sId);
      }
      if (cloudAlerts && cloudAlerts.length > 0) {
        setReportAlerts(cloudAlerts);
        storageService.setAlerts(cloudAlerts, sId);
      }
      if (cloudInterventions && cloudInterventions.length > 0) {
        setReportInterventions(cloudInterventions);
        storageService.setInterventions(cloudInterventions, sId);
      }

      if (Array.isArray(cloudRecords) && (cloudRecords.length > 0 || !firestoreService.isQuotaCurrentlyExceeded())) {
        const deduped = deduplicateAttendanceRecords(cloudRecords);
        setAttendanceRecords(deduped);
        storageService.setAttendanceRecords(deduped, sId);
      } else {
        setAttendanceRecords(
          deduplicateAttendanceRecords(
            storageService.getAttendanceRecords(undefined, undefined, sId, activeAcademicYear)
          )
        );
      }

      if (cloudGate && cloudGate.length > 0) {
        const localGate = storageService.getGateRecords(undefined, undefined, sId, activeAcademicYear);
        const cloudIds = new Set(cloudGate.map(g => g.id));
        const mergedGate = [...cloudGate, ...localGate.filter(g => !cloudIds.has(g.id))];
        setGateRecords(mergedGate);
        storageService.setGateRecords(mergedGate, sId);
      } else {
        setGateRecords(storageService.getGateRecords(undefined, undefined, sId, activeAcademicYear));
      }

      if (ocorrRes?.data) {
        setOcorrenciasData({
          registros: Array.isArray(ocorrRes.data.registros)
            ? ocorrRes.data.registros.filter((r: any) =>
                matchesAcademicYear(r?.anoLetivo, activeAcademicYear)
              )
            : [],
          tratativasFamilia: Array.isArray(ocorrRes.data.tratativasFamilia)
            ? ocorrRes.data.tratativasFamilia
            : [],
        });
      }

      if (tabletsRes?.data) {
        const rawEq = Array.isArray(tabletsRes.data.equipamentos) ? tabletsRes.data.equipamentos : [];
        const equips: EquipmentItem[] =
          rawEq.length > 0
            ? rawEq
            : Array.from({ length: tabletsRes.data.maxTablets || 23 }, (_, idx) => ({
                id: `eq-tablet-${String(idx + 1).padStart(2, '0')}`,
                nome: `Tablet ${String(idx + 1).padStart(2, '0')}`,
                tipo: 'Tablet',
                patrimonio: '',
                condicao: 'em_uso' as const,
              }));
        setEquipamentosData({
          agendamentos: Array.isArray(tabletsRes.data.agendamentos)
            ? tabletsRes.data.agendamentos.filter((a: any) =>
                matchesAcademicYear(a?.anoLetivo, activeAcademicYear)
              )
            : [],
          equipamentos: equips,
          maxTablets: tabletsRes.data.maxTablets,
        });
      }

      if (cloudSchedules && cloudSchedules.length > 0) {
        setTeacherSchedules(cloudSchedules);
        storageService.setTeacherSchedules(cloudSchedules, sId, activeAcademicYear);
      } else {
        setTeacherSchedules(storageService.getTeacherSchedules(sId, activeAcademicYear));
      }

      if (Array.isArray(cloudPlanningDocs)) {
        setPlanningDocs(
          cloudPlanningDocs.filter(d => matchesAcademicYear(d.anoLetivo, activeAcademicYear))
        );
      }
      if (Array.isArray(cloudSynthesisSheets)) {
        setSynthesisSheets(
          cloudSynthesisSheets.filter(s => matchesAcademicYear(s.anoLetivo, activeAcademicYear))
        );
      }
    } catch (err) {
      console.warn('Erro ao carregar dados do relatório pedagógico:', err);
      setAttendanceRecords(
        storageService.getAttendanceRecords(undefined, undefined, undefined, activeAcademicYear)
      );
      setGateRecords(
        storageService.getGateRecords(undefined, undefined, undefined, activeAcademicYear)
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAllData(false);
  }, [activeAcademicYear]);

  useEffect(() => {
    const handleLiveSync = () => {
      const sId = storageService.getActiveSchoolId();
      setAttendanceRecords(
        deduplicateAttendanceRecords(
          storageService.getAttendanceRecords(undefined, undefined, sId, activeAcademicYear)
        )
      );
    };
    window.addEventListener('sigaescola-data-synced', handleLiveSync);
    return () => window.removeEventListener('sigaescola-data-synced', handleLiveSync);
  }, [activeAcademicYear]);

  const effectiveClasses = useMemo(() => {
    if (reportClasses && reportClasses.length > 0) return reportClasses;
    if (propClasses && propClasses.length > 0) return propClasses;
    return storageService.getClasses(undefined, activeAcademicYear);
  }, [reportClasses, propClasses, activeAcademicYear]);

  const effectiveAllStudents = useMemo(() => {
    if (reportStudents && reportStudents.length > 0) return reportStudents;
    if (propAllStudents && propAllStudents.length > 0) return propAllStudents;
    const local = storageService.getStudents(undefined, undefined, activeAcademicYear);
    if (local && local.length > 0) return local;
    return propStudents || [];
  }, [reportStudents, propAllStudents, propStudents, activeAcademicYear]);

  const effectiveActiveStudents = useMemo(
    () => effectiveAllStudents.filter(s => s.status !== 'transferido'),
    [effectiveAllStudents]
  );

  const transferredStudents = useMemo(
    () => effectiveAllStudents.filter(s => s.status === 'transferido'),
    [effectiveAllStudents]
  );

  const effectiveAlerts = useMemo(() => {
    if (reportAlerts && reportAlerts.length > 0) return reportAlerts;
    if (propAlerts && propAlerts.length > 0) return propAlerts;
    return storageService.getAlerts(undefined, activeAcademicYear);
  }, [reportAlerts, propAlerts, activeAcademicYear]);

  const effectiveInterventions = useMemo(() => {
    if (reportInterventions && reportInterventions.length > 0) return reportInterventions;
    if (propInterventions && propInterventions.length > 0) return propInterventions;
    return storageService.getInterventions(undefined, activeAcademicYear);
  }, [reportInterventions, propInterventions, activeAcademicYear]);

  const calendarConfig = useMemo(
    () => storageService.getSchoolCalendar(undefined, activeAcademicYear),
    [isLoading, activeAcademicYear]
  );
  const calendarSummary = useMemo(() => getCalendarMetricsSummary(calendarConfig), [calendarConfig]);

  const availableDatesWithAttendance = useMemo(() => {
    const dates = new Set<string>();
    attendanceRecords.forEach(r => {
      if (r.date) dates.add(normalizeDateStr(r.date));
    });
    return dates;
  }, [attendanceRecords]);

  // 1. Relatório de Frequências
  const liveReport = useMemo(() => {
    return calculatePedagogicalReport({
      startDate,
      endDate,
      classes: effectiveClasses,
      students: effectiveActiveStudents,
      attendanceRecords,
      alerts: effectiveAlerts,
      interventions: effectiveInterventions,
    });
  }, [
    startDate,
    endDate,
    effectiveClasses,
    effectiveActiveStudents,
    attendanceRecords,
    effectiveAlerts,
    effectiveInterventions,
  ]);

  // 2. Relatório de Busca Ativa & Alertas no Período
  const activeSearchStats = useMemo(() => {
    const alertsInRange = effectiveAlerts.filter(a =>
      isIsoInRange(parseAnyDateToIso(a.sentAt), startDate, endDate)
    );
    const byChannel = {
      whatsapp: alertsInRange.filter(a => a.channel === 'whatsapp').length,
      ligacao: alertsInRange.filter(a => a.channel === 'ligacao').length,
      sms: alertsInRange.filter(a => a.channel === 'sms').length,
    };
    const byStatus = {
      enviado: alertsInRange.filter(a => a.status === 'enviado').length,
      visualizado: alertsInRange.filter(a => a.status === 'visualizado').length,
      respondido: alertsInRange.filter(a => a.status === 'respondido').length,
    };

    const attendanceInRange = attendanceRecords.filter(r =>
      isIsoInRange(normalizeDateStr(r.date), startDate, endDate)
    );
    const justifiedInRange = attendanceInRange.filter(r => r.status === 'justificada');
    const medicalInRange = attendanceInRange.filter(
      r => r.status === 'atestado' || Boolean(r.medicalCertificate)
    );

    const interventionsByStage = new Map<string, number>();
    effectiveInterventions.forEach(c => {
      const stage = c.stage || 'sem_etapa';
      interventionsByStage.set(stage, (interventionsByStage.get(stage) || 0) + 1);
    });

    return {
      alertsInRange,
      byChannel,
      byStatus,
      justifiedInRange,
      medicalInRange,
      interventionsByStage: Array.from(interventionsByStage.entries()),
    };
  }, [effectiveAlerts, attendanceRecords, effectiveInterventions, startDate, endDate]);

  // 3. Relatório de Ocorrências & Mediação no Período
  const occurrencesStats = useMemo(() => {
    const q = moduleSearchQuery.trim().toLowerCase();
    const inRange = (ocorrenciasData.registros || []).filter(reg => {
      const iso = parseAnyDateToIso(reg.criadoEm || reg.dataPreenchimento || reg.data);
      if (iso && !isIsoInRange(iso, startDate, endDate)) return false;
      if (!iso) return false;
      return true;
    });

    const filtered = inRange.filter(reg => {
      if (!q) return true;
      return (
        (reg.estudante || '').toLowerCase().includes(q) ||
        (reg.turma || '').toLowerCase().includes(q) ||
        (reg.professor || '').toLowerCase().includes(q) ||
        (reg.ocorrencia || '').toLowerCase().includes(q)
      );
    });

    const pendentes = inRange.filter(r => !r.mediacao || !String(r.mediacao).trim()).length;
    const concluidas = inRange.filter(
      r => (r.status || '').toLowerCase().includes('conclu') || Boolean(r.mediacao && String(r.mediacao).trim())
    ).length;

    const byTurma = new Map<string, number>();
    const byProfessor = new Map<string, number>();
    const byMotivo = new Map<string, number>();

    inRange.forEach(r => {
      const t = r.turma || 'Sem Turma';
      byTurma.set(t, (byTurma.get(t) || 0) + 1);
      const p = r.professor || 'Não informado';
      byProfessor.set(p, (byProfessor.get(p) || 0) + 1);
      const m = (r.ocorrencia || 'Não especificado').split(':')[0].trim();
      byMotivo.set(m, (byMotivo.get(m) || 0) + 1);
    });

    const tratativasInRange = (ocorrenciasData.tratativasFamilia || []).filter(tf => {
      const iso = parseAnyDateToIso(tf.data || tf.criadoEm);
      return iso ? isIsoInRange(iso, startDate, endDate) : false;
    });

    return {
      totalInRange: inRange.length,
      filtered,
      pendentes,
      concluidas,
      tratativasInRange,
      topTurmas: Array.from(byTurma.entries()).sort((a, b) => b[1] - a[1]),
      topProfessores: Array.from(byProfessor.entries()).sort((a, b) => b[1] - a[1]),
      topMotivos: Array.from(byMotivo.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [ocorrenciasData, startDate, endDate, moduleSearchQuery]);

  // 4. Relatório de Equipamentos, Condição & Agendamentos
  const equipmentStats = useMemo(() => {
    const q = moduleSearchQuery.trim().toLowerCase();
    const equips = equipamentosData.equipamentos || [];
    const condCounts = {
      em_uso: equips.filter(e => e.condicao === 'em_uso').length,
      quebrado: equips.filter(e => e.condicao === 'quebrado').length,
      em_manutencao: equips.filter(e => e.condicao === 'em_manutencao').length,
    };

    const byTypeInventory = new Map<
      string,
      { total: number; em_uso: number; quebrado: number; em_manutencao: number }
    >();
    equips.forEach(eq => {
      const t = (eq.tipo || 'Tablet').trim();
      const entry = byTypeInventory.get(t) || { total: 0, em_uso: 0, quebrado: 0, em_manutencao: 0 };
      entry.total += 1;
      if (eq.condicao === 'quebrado') entry.quebrado += 1;
      else if (eq.condicao === 'em_manutencao') entry.em_manutencao += 1;
      else entry.em_uso += 1;
      byTypeInventory.set(t, entry);
    });

    const bookingsInRange = (equipamentosData.agendamentos || []).filter(ag => {
      const iso = parseAnyDateToIso(ag.data);
      return iso ? isIsoInRange(iso, startDate, endDate) : false;
    });

    const filteredBookings = bookingsInRange.filter(ag => {
      if (!q) return true;
      return (
        (ag.professor || '').toLowerCase().includes(q) ||
        (ag.turma || '').toLowerCase().includes(q) ||
        (ag.equipmentType || 'Tablet').toLowerCase().includes(q) ||
        (ag.aula || '').toLowerCase().includes(q)
      );
    });

    const totalUnitsBooked = bookingsInRange.reduce(
      (acc, cur) => acc + (Number(cur.quantity ?? cur.tablets) || 0),
      0
    );
    const byTeacherBookings = new Map<string, { count: number; units: number }>();
    const byTypeBookings = new Map<string, { count: number; units: number }>();

    bookingsInRange.forEach(ag => {
      const qty = Number(ag.quantity ?? ag.tablets) || 0;
      const prof = ag.professor || 'Não informado';
      const tp = (ag.equipmentType || 'Tablet').trim();
      const pStats = byTeacherBookings.get(prof) || { count: 0, units: 0 };
      pStats.count += 1;
      pStats.units += qty;
      byTeacherBookings.set(prof, pStats);

      const tStats = byTypeBookings.get(tp) || { count: 0, units: 0 };
      tStats.count += 1;
      tStats.units += qty;
      byTypeBookings.set(tp, tStats);
    });

    const platformLockedSlots = teacherSchedules.filter(s => s.hasPlatform);

    return {
      totalEquipments: equips.length,
      condCounts,
      byTypeInventory: Array.from(byTypeInventory.entries()),
      bookingsInRange,
      filteredBookings,
      totalUnitsBooked,
      byTeacherBookings: Array.from(byTeacherBookings.entries()).sort((a, b) => b[1].count - a[1].count),
      byTypeBookings: Array.from(byTypeBookings.entries()).sort((a, b) => b[1].units - a[1].units),
      platformLockedSlots,
    };
  }, [equipamentosData, teacherSchedules, startDate, endDate, moduleSearchQuery]);

  // 5. Relatório de Portaria (Entradas & Saídas)
  const gateStats = useMemo(() => {
    const q = moduleSearchQuery.trim().toLowerCase();
    const inRange = gateRecords.filter(g =>
      isIsoInRange(parseAnyDateToIso(g.date), startDate, endDate)
    );
    const filtered = inRange.filter(g => {
      if (!q) return true;
      const periodLabel = g.classPeriodName || (g as any).periodName || '';
      const guardianLabel = g.guardianOrAuthorizedPerson || (g as any).authorizedBy || '';
      return (
        (g.studentName || '').toLowerCase().includes(q) ||
        (g.className || '').toLowerCase().includes(q) ||
        (g.reason || '').toLowerCase().includes(q) ||
        periodLabel.toLowerCase().includes(q) ||
        guardianLabel.toLowerCase().includes(q)
      );
    });
    const entradas = inRange.filter(g => g.type === 'entrada_tardia').length;
    const saidas = inRange.filter(g => g.type === 'saida_antecipada').length;

    const byPeriod = new Map<string, number>();
    inRange.forEach(g => {
      const p = g.classPeriodName || (g as any).periodName || 'Horário não vinculado';
      byPeriod.set(p, (byPeriod.get(p) || 0) + 1);
    });

    return {
      total: inRange.length,
      entradas,
      saidas,
      filtered,
      byPeriod: Array.from(byPeriod.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [gateRecords, startDate, endDate, moduleSearchQuery]);

  // 6. Relatório Executivo Consolidado (Bimestral / Anual — 100% local e determinístico)
  const executiveMetrics = useMemo(() => {
    return buildExecutiveSchoolReportData({
      school: currentSchool,
      academicYear: activeAcademicYear,
      periodScope: executiveScope,
      calendar: calendarConfig,
      classes: effectiveClasses,
      students: effectiveAllStudents,
      attendanceRecords,
      alerts: effectiveAlerts,
      interventions: effectiveInterventions,
      ocorrencias: ocorrenciasData.registros || [],
      tratativasFamilia: ocorrenciasData.tratativasFamilia || [],
      planningDocs,
      synthesisSheets,
    });
  }, [
    currentSchool,
    activeAcademicYear,
    executiveScope,
    calendarConfig,
    effectiveClasses,
    effectiveAllStudents,
    attendanceRecords,
    effectiveAlerts,
    effectiveInterventions,
    ocorrenciasData,
    planningDocs,
    synthesisSheets,
  ]);

  const externalExportWindow = useMemo(() => {
    if (externalExportScope === 'calendario') {
      return {
        startDate,
        endDate,
        label: `Período do Calendário (${formatDateRangeLabel(startDate, endDate)})`,
      };
    }
    return resolveExecutiveDateWindow(externalExportScope, activeAcademicYear, calendarConfig);
  }, [externalExportScope, startDate, endDate, activeAcademicYear, calendarConfig]);

  const showExportFeedback = (msg: string) => {
    setExportToast(msg);
    setTimeout(() => setExportToast(''), 5000);
  };

  const handleExportExecutivePdf = () => {
    exportExecutiveReportPDF(executiveMetrics, currentUser?.name);
    void registrarAuditoria(
      'EXPORTOU_PDF',
      'relatorio_executivo',
      `exec_pdf_${activeAcademicYear}_${executiveScope}`,
      `Exportação PDF do Relatório Executivo Consolidado (${executiveMetrics.periodLabel}).`,
      { schoolId: currentSchool?.id }
    );
    showExportFeedback(`PDF do Relatório Executivo (${executiveMetrics.periodLabel}) gerado com sucesso.`);
  };

  const handleExportExecutiveExcel = () => {
    exportExecutiveReportExcel(executiveMetrics);
    void registrarAuditoria(
      'EXPORTOU_EXCEL',
      'relatorio_executivo',
      `exec_xlsx_${activeAcademicYear}_${executiveScope}`,
      `Exportação Excel (.xlsx) do Relatório Executivo Consolidado (${executiveMetrics.periodLabel}).`,
      { schoolId: currentSchool?.id }
    );
    showExportFeedback(`Planilha Excel do Relatório Executivo (${executiveMetrics.periodLabel}) baixada.`);
  };

  const handleExportConviva = (format: 'xlsx' | 'csv') => {
    const count = exportConvivaSPData({
      format,
      schoolName: currentSchool?.name || 'Unidade Escolar',
      academicYear: activeAcademicYear,
      startDate: externalExportWindow.startDate,
      endDate: externalExportWindow.endDate,
      students: effectiveAllStudents,
      ocorrencias: ocorrenciasData.registros || [],
      tratativasFamilia: ocorrenciasData.tratativasFamilia || [],
    });
    void registrarAuditoria(
      'EXPORTOU_EXCEL',
      'exportacao_conviva_sp',
      `conviva_${format}_${externalExportWindow.startDate}_${externalExportWindow.endDate}`,
      `Exportação padronizada Conviva SP (${format.toUpperCase()}) com ${count} ocorrência(s) — ${externalExportWindow.label}.`,
      { schoolId: currentSchool?.id }
    );
    showExportFeedback(`Arquivo Conviva SP (${format.toUpperCase()}) gerado com ${count} registro(s).`);
  };

  const handleExportBuscaAtivaExternal = (format: 'xlsx' | 'csv') => {
    const count = exportBuscaAtivaExternalData({
      format,
      schoolName: currentSchool?.name || 'Unidade Escolar',
      academicYear: activeAcademicYear,
      startDate: externalExportWindow.startDate,
      endDate: externalExportWindow.endDate,
      students: effectiveAllStudents,
      alerts: effectiveAlerts,
      interventions: effectiveInterventions,
      onlyAtRiskOrActiveCases: buscaAtivaOnlyRisk,
    });
    void registrarAuditoria(
      'EXPORTOU_EXCEL',
      'exportacao_busca_ativa',
      `busca_ativa_${format}_${externalExportWindow.startDate}_${externalExportWindow.endDate}`,
      `Exportação padronizada Busca Ativa Escolar (${format.toUpperCase()}) com ${count} estudante(s) — ${externalExportWindow.label}.`,
      { schoolId: currentSchool?.id }
    );
    showExportFeedback(`Arquivo Busca Ativa (${format.toUpperCase()}) gerado com ${count} estudante(s).`);
  };

  const handlePrint = () => {
    void registrarAuditoria(
      'EXPORTOU_PDF',
      'relatorios_mensais',
      `relatorio_${startDate}_${endDate}`,
      `Impressão/Exportação em PDF dos Relatórios Pedagógicos Unificados (${formatDateRangeLabel(startDate, endDate)}).`
    );
    window.print();
  };

  const handleRefresh = async () => {
    if (onRefreshData) onRefreshData();
    await loadAllData(true);
  };

  // Exportação Geral Unificada para CSV (Todos os módulos)
  const handleExportCSV = () => {
    void registrarAuditoria(
      'EXPORTOU_EXCEL',
      'relatorios_mensais',
      `csv_geral_${startDate}_${endDate}`,
      `Exportação CSV/Excel dos Relatórios Pedagógicos Unificados (${formatDateRangeLabel(startDate, endDate)}).`
    );
    const lines: string[] = [];
    const sep = ';';

    lines.push(`EduScope 360 - Relatórios Pedagógicos Unificados`);
    lines.push(`Período Avaliado${sep}"${formatDateRangeLabel(startDate, endDate)}"`);
    lines.push(`Dias Úteis Escolares${sep}${liveReport.businessDaysCount || 1}`);
    lines.push(`Data e Hora da Extração${sep}"${new Date().toLocaleString('pt-BR')}"`);
    lines.push('');

    lines.push(`--- 1. INDICADORES DE FREQUÊNCIA E BUSCA ATIVA ---`);
    lines.push(`Métrica${sep}Valor`);
    lines.push(`Estudantes Ativos${sep}${liveReport.totalEnrolled}`);
    lines.push(`Taxa Média de Frequência${sep}"${liveReport.averageAttendanceRate}%"`);
    lines.push(`Ausências Computadas no Período${sep}${liveReport.totalAbsences}`);
    lines.push(`Estudantes em Risco Crítico (<75%)${sep}${liveReport.studentsWithCriticalAbsence}`);
    lines.push(`Alertas Enviados no Período${sep}${activeSearchStats.alertsInRange.length}`);
    lines.push(`Casos de Busca Ativa${sep}${effectiveInterventions.length}`);
    lines.push(`Reintegrações Efetivas${sep}${liveReport.successfulReintegrations}`);
    lines.push('');

    lines.push(`--- 2. ASSIDUIDADE POR TURMA ---`);
    lines.push(`Turma${sep}Alunos${sep}Presenças${sep}Faltas${sep}Frequência (%)${sep}Em Risco${sep}Chamada`);
    liveReport.riskByClass.forEach(c => {
      lines.push(
        `"${c.className}"${sep}${c.totalStudents}${sep}${c.presentCount || 0}${sep}${c.absentCount || 0}${sep}"${c.averageAttendance}%"${sep}${c.riskStudents}${sep}${c.isLaunched ? 'Concluída' : 'Pendente'}`
      );
    });
    lines.push('');

    lines.push(`--- 3. OCORRÊNCIAS NO PERÍODO (${occurrencesStats.totalInRange}) ---`);
    lines.push(`Data${sep}Estudante${sep}Turma${sep}Professor${sep}Motivo${sep}Status${sep}Mediação`);
    occurrencesStats.filtered.forEach(o => {
      lines.push(
        `"${o.criadoEm || o.dataPreenchimento || ''}"${sep}"${o.estudante || ''}"${sep}"${o.turma || ''}"${sep}"${o.professor || ''}"${sep}"${o.ocorrencia || ''}"${sep}"${o.status || ''}"${sep}"${(o.mediacao || '').replace(/"/g, '""')}"`
      );
    });
    lines.push('');

    lines.push(`--- 4. EQUIPAMENTOS: INVENTÁRIO POR CONDIÇÃO (${equipmentStats.totalEquipments}) ---`);
    lines.push(`Tipo${sep}Total${sep}Em uso${sep}Em reparo${sep}Quebrado/Avariado`);
    equipmentStats.byTypeInventory.forEach(([tipo, st]) => {
      lines.push(`"${tipo}"${sep}${st.total}${sep}${st.em_uso}${sep}${st.em_manutencao}${sep}${st.quebrado}`);
    });
    lines.push('');

    lines.push(`--- 5. AGENDAMENTOS DE EQUIPAMENTOS NO PERÍODO (${equipmentStats.bookingsInRange.length}) ---`);
    lines.push(`Data${sep}Aula${sep}Tipo de Equipamento${sep}Quantidade${sep}Turma${sep}Professor`);
    equipmentStats.bookingsInRange.forEach(ag => {
      lines.push(
        `"${ag.data || ''}"${sep}"${ag.aula || ''}"${sep}"${ag.equipmentType || 'Tablet'}"${sep}${ag.quantity ?? ag.tablets ?? 0}${sep}"${ag.turma || ''}"${sep}"${ag.professor || ''}"`
      );
    });
    lines.push('');

    lines.push(`--- 6. ENTRADAS & SAÍDAS NO PERÍODO (${gateStats.total}) ---`);
    lines.push(`Data${sep}Hora${sep}Tipo${sep}Estudante${sep}Turma${sep}Aula/Intervalo${sep}Motivo${sep}Responsável`);
    gateStats.filtered.forEach(g => {
      const periodLabel = g.classPeriodName || (g as any).periodName || '';
      const guardianLabel = g.guardianOrAuthorizedPerson || (g as any).authorizedBy || g.recordedBy || '';
      lines.push(
        `"${g.date}"${sep}"${g.time}"${sep}"${g.type === 'entrada_tardia' ? 'Entrada Tardia' : 'Saída Antecipada'}"${sep}"${g.studentName}"${sep}"${g.className}"${sep}"${periodLabel}"${sep}"${g.reason || ''}"${sep}"${guardianLabel}"`
      );
    });
    lines.push('');

    lines.push(`--- 7. ESTUDANTES TRANSFERIDOS (${transferredStudents.length}) ---`);
    lines.push(`Estudante${sep}RA${sep}Turma Origem${sep}Data Transferência${sep}Destino${sep}Motivo${sep}Total Faltas`);
    transferredStudents.forEach(s => {
      lines.push(
        `"${s.name}"${sep}"${s.ra}"${sep}"${s.className}"${sep}"${s.transferredAt || (s as any).transferDate || ''}"${sep}"${s.transferDestination || ''}"${sep}"${s.transferReason || ''}"${sep}${s.totalAbsences || 0}`
      );
    });

    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `EduScope360_Relatorios_Pedagogicos_${startDate}_a_${endDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportCriticalCSV = () => {
    void registrarAuditoria(
      'EXPORTOU_EXCEL',
      'relatorios_mensais',
      `csv_criticos_${startDate}_${endDate}`,
      `Exportação CSV/Excel da Lista Nominal de Estudantes em Frequência Crítica (${(liveReport.criticalStudentsList || []).length} estudante(s), período ${formatDateRangeLabel(startDate, endDate)}).`
    );
    const lines: string[] = [];
    const sep = ';';
    lines.push(`EduScope 360 - Lista Nominal de Estudantes em Frequência Crítica (< 75%)`);
    lines.push(`Período Avaliado${sep}"${formatDateRangeLabel(startDate, endDate)}"`);
    lines.push('');
    lines.push(`Estudante${sep}RA${sep}Turma${sep}Frequência (%)${sep}Faltas Consecutivas${sep}Nível de Risco${sep}Ocorrências Disciplinares${sep}Qtd Ocorrências${sep}Etapa Busca Ativa${sep}Responsável Legal${sep}Telefone`);
    (liveReport.criticalStudentsList || []).forEach(s => {
      lines.push(
        `"${s.name}"${sep}"${s.ra}"${sep}"${s.className}"${sep}"${s.attendanceRate}%"${sep}${s.consecutiveAbsences}${sep}"${s.riskLevel}"${sep}"${s.hasDisciplinaryOccurrence ? 'SIM' : 'NÃO'}"${sep}${s.totalOccurrences}${sep}"${s.interventionStage || 'Pendente'}"${sep}"${s.guardianName || 'Não informado'}"${sep}"${s.guardianPhone || 'Não informado'}"`
      );
    });
    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `EduScope360_Alunos_Criticos_${startDate}_a_${endDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const turmasLancadasCount = liveReport.riskByClass.filter(c => (c as any).isLaunched).length;
  const totalTurmas = effectiveClasses.length;
  const lancamentoCompleto = totalTurmas > 0 && turmasLancadasCount >= totalTurmas;

  const filteredRiskClasses = liveReport.riskByClass.filter(c =>
    c.className.toLowerCase().includes(classFilterSearch.toLowerCase())
  );

  const filteredCriticalStudents = useMemo(() => {
    const list = liveReport.criticalStudentsList || [];
    return list.filter(s => {
      const q = criticalSearchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        s.name.toLowerCase().includes(q) ||
        s.className.toLowerCase().includes(q) ||
        s.ra.toLowerCase().includes(q);
      if (!matchesSearch) return false;
      if (criticalFilterOccurrences === 'com_ocorrencia') return s.hasDisciplinaryOccurrence;
      if (criticalFilterOccurrences === 'sem_ocorrencia') return !s.hasDisciplinaryOccurrence;
      return true;
    });
  }, [liveReport.criticalStudentsList, criticalSearchQuery, criticalFilterOccurrences]);

  const filteredTransferredStudents = useMemo(() => {
    const q = moduleSearchQuery.trim().toLowerCase();
    return transferredStudents.filter(s => {
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.ra || '').toLowerCase().includes(q) ||
        (s.className || '').toLowerCase().includes(q) ||
        (s.transferDestination || '').toLowerCase().includes(q)
      );
    });
  }, [transferredStudents, moduleSearchQuery]);

  return (
    <div className="space-y-6">
      {/* Cabeçalho e Submenus Padronizados do Módulo */}
      <ModuleHeaderShell
        icon={<FileText className="w-5 h-5" />}
        title="Relatórios"
        helpTitle="Central de Relatórios"
        helpContent="Consolidado por período de frequências escolares, busca ativa e comunicados, ocorrências e mediações, dossiês escolares e disciplinares, equipamentos, entradas e saídas e transferidos."
        actions={
          <>
            <DateRangeCalendar
              startDate={startDate}
              endDate={endDate}
              onChange={(start, end, isSingle) => {
                setStartDate(start);
                setEndDate(end);
                setIsSingleDayMode(isSingle);
              }}
              availableDatesWithAttendance={availableDatesWithAttendance}
            />

            <button
              type="button"
              onClick={handleExportCSV}
              className="px-3 py-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              title="Exportar relatórios do período em planilha CSV"
            >
              <Download className="w-3.5 h-3.5 text-emerald-700" />
              <span>CSV</span>
            </button>

            <button
              type="button"
              onClick={handleRefresh}
              disabled={isLoading}
              className="px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
              title="Sincronizar módulos com a nuvem"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-slate-600 ${isLoading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Sincronizar</span>
            </button>

            {activeReportTab !== 'hub' && (
              <button
                type="button"
                onClick={handlePrint}
                className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                title="Imprimir relatório"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimir</span>
              </button>
            )}
          </>
        }
        tabs={[
          {
            id: 'executivo',
            label: 'Relatório Executivo',
            description:
              'Consolidado oficial Bimestral ou Anual (PDF e Excel) para Direção, PAAC e Supervisão.',
            tone: 'purple',
            icon: <BarChart3 className="w-5 h-5" />,
            badge: `${activeAcademicYear}`,
          },
          {
            id: 'exportacoes_externas',
            label: 'Conviva SP',
            description:
              'Exportações padronizadas em Excel (.xlsx) e CSV para Conviva SP e Busca Ativa Escolar.',
            tone: 'teal',
            icon: <FileSpreadsheet className="w-5 h-5" />,
            badge: 'XLSX / CSV',
          },
          {
            id: 'frequencia',
            label: 'Frequências',
            description:
              'Percentuais de assiduidade por turma, faltas acumuladas, atestados e evolução no período.',
            tone: 'indigo',
            icon: <Users className="w-5 h-5" />,
            badge: `${liveReport.averageAttendanceRate}%`,
          },
          {
            id: 'busca_ativa',
            label: 'Busca Ativa',
            description:
              'Alertas enviados via WhatsApp, devolutivas das famílias e casos em acompanhamento.',
            tone: 'emerald',
            icon: <MessageSquare className="w-5 h-5" />,
            badge: activeSearchStats.alertsInRange.length,
          },
          {
            id: 'ocorrencias',
            label: 'Ocorrências',
            description:
              'Consolidado disciplinar do período por turma, motivo e status de mediação.',
            tone: 'amber',
            icon: <AlertOctagon className="w-5 h-5" />,
            badge: occurrencesStats.totalInRange,
          },
          {
            id: 'dossies',
            label: 'Dossiês',
            description:
              'Consulta por estudante, turma, tutor ou período com visualização e impressão do histórico escolar e disciplinar.',
            tone: 'rose',
            icon: <FileText className="w-5 h-5" />,
            badge: ocorrenciasData.registros.length,
          },
          {
            id: 'equipamentos',
            label: 'Equipamentos',
            description:
              'Histórico de agendamentos de tablets e notebooks, utilização e inventário.',
            tone: 'sky',
            icon: <Laptop className="w-5 h-5" />,
            badge: equipmentStats.bookingsInRange.length,
          },
          {
            id: 'portaria',
            label: 'Entradas & Saídas',
            description:
              'Registros de entradas tardias e saídas antecipadas autorizadas no período.',
            tone: 'blue',
            icon: <DoorOpen className="w-5 h-5" />,
            badge: gateStats.total,
          },
          {
            id: 'transferidos',
            label: 'Transferidos',
            description:
              'Relação nominal de estudantes transferidos e escola de destino.',
            tone: 'slate',
            icon: <Archive className="w-5 h-5" />,
            badge: transferredStudents.length,
          },
        ]}
        activeTabId={activeReportTab}
        onSelectTab={id => {
          setActiveReportTab(id as ReportTab);
          setModuleSearchQuery('');
        }}
      />

      {exportToast && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{exportToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setExportToast('')}
            className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA EXECUTIVA: RELATÓRIO EXECUTIVO BIMESTRAL / ANUAL (PDF & EXCEL)        */}
      {/* ========================================================================= */}
      {activeReportTab === 'executivo' && (
        <div className="space-y-6">
          {/* Cabeçalho do Relatório Executivo + Seletor de Recorte + Ações */}
          <div className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-extrabold tracking-tight">
                  Relatório Executivo
                </h2>
                <InfoTooltip
                  title="Relatório Executivo"
                  content={`Consolidado oficial (${activeAcademicYear}) para Direção, PAAC e Supervisão com indicadores de Frequência, Busca Ativa, Convivência, Planejamentos e Conselho.`}
                />
              </div>
              <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                {executiveMetrics.periodLabel} · {formatIsoBr(executiveMetrics.startDate)} a {formatIsoBr(executiveMetrics.endDate)}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center bg-slate-800 p-1 rounded-xl border border-slate-700">
                {(
                  [
                    { id: 'anual', label: 'Anual' },
                    { id: '1B', label: '1º Bim' },
                    { id: '2B', label: '2º Bim' },
                    { id: '3B', label: '3º Bim' },
                    { id: '4B', label: '4º Bim' },
                  ] as Array<{ id: ExecutivePeriodScope; label: string }>
                ).map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setExecutiveScope(opt.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      executiveScope === opt.id
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleExportExecutivePdf}
                className="px-3.5 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs whitespace-nowrap"
                title="Baixar Relatório Executivo Oficial em PDF"
              >
                <FileDown className="w-4 h-4" />
                <span>PDF Oficial</span>
              </button>

              <button
                type="button"
                onClick={handleExportExecutiveExcel}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs whitespace-nowrap"
                title="Baixar Relatório Executivo em Excel (.xlsx)"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Excel (.xlsx)</span>
              </button>
            </div>
          </div>

          {/* 4 KPIs Executivos */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-semibold text-slate-500">Frequência Média da Escola</div>
              <div className="text-2xl font-extrabold text-emerald-700 mt-1">
                {executiveMetrics.frequencia.taxaMediaFrequencia}%
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {executiveMetrics.frequencia.totalAtivos} ativos • {executiveMetrics.frequencia.alunosCriticos} em risco (&lt;75%)
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-semibold text-slate-500">Busca Ativa & Reintegração</div>
              <div className="text-2xl font-extrabold text-indigo-700 mt-1">
                {executiveMetrics.frequencia.reintegrados}{' '}
                <span className="text-xs font-bold text-slate-500">
                  / {executiveMetrics.frequencia.casosBuscaAtivaTotal} casos
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {executiveMetrics.frequencia.totalAlertas} alertas •{' '}
                {executiveMetrics.frequencia.encaminhamentosConselhoTutelar} Cons. Tutelar
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-semibold text-slate-500">Convivência Escolar</div>
              <div className="text-2xl font-extrabold text-amber-700 mt-1">
                {executiveMetrics.convivencia.totalOcorrencias}{' '}
                <span className="text-xs font-bold text-slate-500">ocorrências</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {executiveMetrics.convivencia.ocorrenciasConcluidas} mediadas •{' '}
                {executiveMetrics.convivencia.mediacoesFamiliaresConcluidas} tratativas família
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-semibold text-slate-500">Planejamento & Conselho</div>
              <div className="text-2xl font-extrabold text-purple-700 mt-1">
                {executiveMetrics.planejamento.taxaValidacaoGeral}%{' '}
                <span className="text-xs font-bold text-slate-500">validados</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Média Conselho:{' '}
                <strong>
                  {executiveMetrics.conselho.mediaGeralEscola !== null
                    ? executiveMetrics.conselho.mediaGeralEscola.toFixed(2)
                    : '—'}
                </strong>{' '}
                ({executiveMetrics.conselho.taxaSatisfatoriaGeral}% ≥ corte)
              </div>
            </div>
          </div>

          {/* BLOCO 1: Frequência & Busca Ativa */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    1. Taxa de Frequência por Turma ({executiveMetrics.periodScope.toUpperCase()})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Média consolidada de presença escolar por turma no recorte selecionado
                  </p>
                </div>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                  {executiveMetrics.frequencia.totalFaltasComputadas} faltas
                </span>
              </div>
              <div className="h-60 w-full">
                {executiveMetrics.frequencia.frequenciaPorTurma.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={executiveMetrics.frequencia.frequenciaPorTurma}
                      margin={{ top: 8, right: 8, left: -18, bottom: 20 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                      <XAxis
                        dataKey="className"
                        tick={{ fontSize: 10, fill: '#64748b' }}
                        angle={-20}
                        textAnchor="end"
                        interval={0}
                      />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748b' }} />
                      <Tooltip
                        formatter={(value: any) => [`${value}%`, 'Frequência Média']}
                        contentStyle={{
                          backgroundColor: '#ffffff',
                          borderColor: '#e2e8f0',
                          borderRadius: '8px',
                          fontSize: '12px',
                        }}
                      />
                      <Bar dataKey="frequencia" radius={[4, 4, 0, 0]}>
                        {executiveMetrics.frequencia.frequenciaPorTurma.map((item, idx) => (
                          <Cell
                            key={item.classId || idx}
                            fill={
                              item.frequencia >= 85
                                ? '#10b981'
                                : item.frequencia >= 75
                                ? '#f59e0b'
                                : '#e11d48'
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-xs text-slate-400">
                    Nenhuma turma cadastrada para este ano letivo.
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
              <h3 className="text-sm font-extrabold text-slate-900">
                Evolução da Busca Ativa Escolar
              </h3>
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-100">
                  <div className="text-[11px] font-semibold text-indigo-700">Alertas Disparados</div>
                  <div className="text-xl font-extrabold text-indigo-900 mt-0.5">
                    {executiveMetrics.frequencia.totalAlertas}
                  </div>
                  <div className="text-[10px] text-indigo-600">
                    {executiveMetrics.frequencia.alertasRespondidos} com retorno
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-sky-50 border border-sky-100">
                  <div className="text-[11px] font-semibold text-sky-700">Contatos Realizados</div>
                  <div className="text-xl font-extrabold text-sky-900 mt-0.5">
                    {executiveMetrics.frequencia.contatosRealizados}
                  </div>
                  <div className="text-[10px] text-sky-600">Alertas + intervenções</div>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-100">
                  <div className="text-[11px] font-semibold text-emerald-700">Reintegrados</div>
                  <div className="text-xl font-extrabold text-emerald-900 mt-0.5">
                    {executiveMetrics.frequencia.reintegrados}
                  </div>
                  <div className="text-[10px] text-emerald-600">Retorno regular à escola</div>
                </div>
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-100">
                  <div className="text-[11px] font-semibold text-rose-700">Conselho Tutelar</div>
                  <div className="text-xl font-extrabold text-rose-900 mt-0.5">
                    {executiveMetrics.frequencia.encaminhamentosConselhoTutelar}
                  </div>
                  <div className="text-[10px] text-rose-600">Encaminhamentos / CRAS</div>
                </div>
              </div>

              {executiveMetrics.frequencia.etapasResumo.length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-1.5">
                  <div className="text-[11px] font-bold text-slate-600 uppercase">
                    Distribuição por Etapa
                  </div>
                  {executiveMetrics.frequencia.etapasResumo.map(et => (
                    <div key={et.label} className="flex items-center justify-between text-xs">
                      <span className="text-slate-700">{et.label}</span>
                      <span className="font-extrabold text-slate-900 bg-slate-100 px-2 py-0.5 rounded">
                        {et.count}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* BLOCO 2: Convivência Escolar */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  2. Indicadores de Convivência Escolar e Mediação Familiar
                </h3>
                <p className="text-xs text-slate-500">
                  Distribuição de ocorrências por categoria, turmas de maior incidência e mediações concluídas
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs font-bold">
                <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200">
                  {executiveMetrics.convivencia.totalOcorrencias} Ocorrências
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                  {executiveMetrics.convivencia.mediacoesFamiliaresConcluidas} Mediações Familiares
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase text-slate-500">
                  Ocorrências por Categoria
                </div>
                {executiveMetrics.convivencia.porCategoria.length === 0 ? (
                  <p className="text-xs text-slate-400 italic py-4">
                    Nenhuma ocorrência registrada no período selecionado.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {executiveMetrics.convivencia.porCategoria.slice(0, 8).map(cat => (
                      <div key={cat.categoria} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-800 truncate pr-2">{cat.categoria}</span>
                          <span className="font-bold text-slate-900 whitespace-nowrap">
                            {cat.count} ({cat.pct}%)
                          </span>
                        </div>
                        <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-amber-500 rounded-full"
                            style={{ width: `${Math.min(100, Math.max(4, cat.pct))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase text-slate-500">
                  Turmas com Maior Incidência
                </div>
                {executiveMetrics.convivencia.porTurma.length === 0 ? (
                  <p className="text-xs text-slate-400 italic py-4">
                    Sem ocorrências por turma no período.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {executiveMetrics.convivencia.porTurma.slice(0, 8).map(tr => (
                      <div key={tr.turma} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-800">{tr.turma}</span>
                          <span className="font-bold text-slate-900">
                            {tr.count} ({tr.pct}%)
                          </span>
                        </div>
                        <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-indigo-500 rounded-full"
                            style={{ width: `${Math.min(100, Math.max(4, tr.pct))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* BLOCO 3: Planejamentos Pedagógicos */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-indigo-600" />
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    3. Entrega e Validação dos Planejamentos Pedagógicos ({activeAcademicYear})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Planos de Ensino Bimestrais e Planos Quinzenais
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs font-bold">
                <span className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200">
                  Entrega: {executiveMetrics.planejamento.taxaEntregaGeral}%
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                  Validação: {executiveMetrics.planejamento.taxaValidacaoGeral}%
                </span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-y border-slate-200 text-[10px] font-bold uppercase text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3">Documento Pedagógico</th>
                    <th className="py-2.5 px-3 text-center">Total</th>
                    <th className="py-2.5 px-3 text-center">Rascunho</th>
                    <th className="py-2.5 px-3 text-center">Enviados</th>
                    <th className="py-2.5 px-3 text-center">Em Ajustes</th>
                    <th className="py-2.5 px-3 text-center">Validados</th>
                    <th className="py-2.5 px-3 text-right">Taxa Entrega</th>
                    <th className="py-2.5 px-3 text-right">Taxa Validação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {executiveMetrics.planejamento.porTipo.map(row => (
                    <tr key={row.tipo} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3 font-bold text-slate-900">{row.label}</td>
                      <td className="py-2.5 px-3 text-center font-bold text-slate-800">{row.total}</td>
                      <td className="py-2.5 px-3 text-center text-slate-500">{row.rascunho}</td>
                      <td className="py-2.5 px-3 text-center text-sky-700 font-semibold">{row.enviados}</td>
                      <td className="py-2.5 px-3 text-center text-amber-700 font-semibold">{row.ajustes}</td>
                      <td className="py-2.5 px-3 text-center text-emerald-700 font-extrabold">
                        {row.validados}
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-indigo-700">
                        {row.taxaEntrega}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-extrabold text-emerald-700">
                        {row.taxaValidacao}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* BLOCO 4: Panorama de Rendimento do Conselho de Classe */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GraduationCap className="w-4 h-4 text-purple-600" />
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    4. Panorama de Rendimento do Conselho de Classe por Série / Turma
                  </h3>
                  <p className="text-xs text-slate-500">
                    Consolidado das sínteses bimestrais (considerando notas deliberadas em Conselho quando houver)
                  </p>
                </div>
              </div>
              <span className="text-xs font-bold px-2.5 py-1 rounded-lg bg-purple-50 text-purple-800 border border-purple-200">
                {executiveMetrics.conselho.sheetsFechadas}/{executiveMetrics.conselho.totalSheets} sínteses fechadas •{' '}
                {executiveMetrics.conselho.totalAjustesConselho} ajuste(s) de Conselho
              </span>
            </div>

            {executiveMetrics.conselho.porTurma.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                Nenhuma síntese bimestral lançada para o ano letivo {activeAcademicYear} no período selecionado.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-y border-slate-200 text-[10px] font-bold uppercase text-slate-600">
                    <tr>
                      <th className="py-2.5 px-3">Turma</th>
                      <th className="py-2.5 px-3">Série / Ano</th>
                      <th className="py-2.5 px-3 text-center">Alunos Avaliados</th>
                      <th className="py-2.5 px-3 text-center">Média Geral</th>
                      <th className="py-2.5 px-3 text-center">% Notas ≥ Corte</th>
                      <th className="py-2.5 px-3 text-center">Alunos c/ Defasagem</th>
                      <th className="py-2.5 px-3 text-center">Ajustes Conselho</th>
                      <th className="py-2.5 px-3 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {executiveMetrics.conselho.porTurma.map(row => (
                      <tr key={row.classId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3 font-extrabold text-slate-900">{row.className}</td>
                        <td className="py-2.5 px-3 text-slate-600">{row.gradeSeries}</td>
                        <td className="py-2.5 px-3 text-center font-semibold text-slate-800">
                          {row.estudantesAvaliados}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className={`font-extrabold px-2 py-0.5 rounded ${
                              row.mediaGeral !== null && row.mediaGeral >= 6
                                ? 'bg-emerald-50 text-emerald-800'
                                : row.mediaGeral !== null && row.mediaGeral >= 5
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-rose-50 text-rose-800'
                            }`}
                          >
                            {row.mediaGeral !== null ? row.mediaGeral.toFixed(2) : '—'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-indigo-700">
                          {row.taxaSatisfatoria}%
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-rose-700">
                          {row.alunosComDefasagem}
                        </td>
                        <td className="py-2.5 px-3 text-center font-semibold text-purple-700">
                          {row.ajustesConselho}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                              row.statusFechamento === 'Fechado'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                          >
                            {row.statusFechamento}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA EXPORTAÇÕES EXTERNAS PADRONIZADAS (CONVIVA SP / BUSCA ATIVA)          */}
      {/* ========================================================================= */}
      {activeReportTab === 'exportacoes_externas' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5 text-teal-600 shrink-0" />
              <h3 className="text-sm sm:text-base font-bold text-slate-900">
                Exportações Externas
              </h3>
              <InfoTooltip
                title="Exportações Externas"
                content="Planilhas padronizadas em Excel (.xlsx) e CSV (UTF-8 com ponto e vírgula) prontas para transcrição no Conviva SP e monitoramento da Busca Ativa Escolar."
              />
            </div>

            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl shrink-0">
              {(
                [
                  { id: 'anual', label: `${activeAcademicYear}` },
                  { id: '1B', label: '1º Bim' },
                  { id: '2B', label: '2º Bim' },
                  { id: '3B', label: '3º Bim' },
                  { id: '4B', label: '4º Bim' },
                  { id: 'calendario', label: 'Período' },
                ] as Array<{ id: 'calendario' | ExecutivePeriodScope; label: string }>
              ).map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setExternalExportScope(opt.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    externalExportScope === opt.id
                      ? 'bg-teal-600 text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Card Conviva SP */}
            <div className="bg-white border border-amber-200 rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                    <AlertOctagon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h4 className="text-sm font-bold text-slate-900 truncate">
                        Conviva SP
                      </h4>
                      <InfoTooltip
                        title="Colunas Conviva SP"
                        content="Exporta 2 abas no Excel com Data do Fato, Aula/Horário, Turma & RA, Tipificação, Relato, Medida Pedagógica, Mediação/Mediador e Tratativas Familiares."
                      />
                    </div>
                    <p className="text-xs text-slate-500">{externalExportWindow.label}</p>
                  </div>
                </div>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-200 shrink-0">
                  2 abas
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handleExportConviva('xlsx')}
                  className="py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Excel (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportConviva('csv')}
                  className="py-2 px-3 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>CSV</span>
                </button>
              </div>
            </div>

            {/* Card Busca Ativa Escolar */}
            <div className="bg-white border border-emerald-200 rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center shrink-0">
                      <Users className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h4 className="text-sm font-bold text-slate-900 truncate">
                          Busca Ativa Escolar
                        </h4>
                        <InfoTooltip
                          title="Colunas Busca Ativa"
                          content="Consolida RA, Turma, Responsável, Telefone, Endereço, Faltas & % Frequência, Nível de Risco, Alertas, Etapa, Reintegração e Conselho Tutelar."
                        />
                      </div>
                      <p className="text-xs text-slate-500">{externalExportWindow.label}</p>
                    </div>
                  </div>
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-900 border border-emerald-200 shrink-0 tabular-nums">
                    {effectiveActiveStudents.length} ativos
                  </span>
                </div>

                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={buscaAtivaOnlyRisk}
                    onChange={e => setBuscaAtivaOnlyRisk(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Somente alunos em risco ou com casos</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handleExportBuscaAtivaExternal('xlsx')}
                  className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Excel (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportBuscaAtivaExternal('csv')}
                  className="py-2 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>CSV</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 1: FREQUÊNCIAS & GERAL                                                */}
      {/* ========================================================================= */}
      {activeReportTab === 'frequencia' && (
        <div className="space-y-6">
          {/* Banner Informativo */}
          <div
            className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
              lancamentoCompleto
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : turmasLancadasCount > 0
                ? 'bg-indigo-50 border-indigo-200 text-indigo-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-3">
              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                  lancamentoCompleto ? 'bg-emerald-200 text-emerald-800' : 'bg-indigo-200 text-indigo-800'
                }`}
              >
                {lancamentoCompleto ? <CheckCircle2 className="w-5 h-5" /> : <Clock className="w-5 h-5" />}
              </div>
              <div>
                <div className="font-extrabold text-sm flex items-center gap-2 flex-wrap">
                  <span>{formatDateRangeLabel(startDate, endDate)}</span>
                  {isSingleDayMode ? (
                    <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/80 font-bold border border-current/20">
                      Relatório Diário
                    </span>
                  ) : (
                    <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/80 font-bold border border-current/20">
                      {liveReport.businessDaysCount || 1} dias úteis letivos
                    </span>
                  )}
                </div>
                <p className="mt-0.5 opacity-90">
                  {turmasLancadasCount > 0
                    ? `${turmasLancadasCount} de ${totalTurmas} turmas com chamada lançada • Calendário Letivo ${calendarSummary.year}: ${calendarSummary.elapsedSchoolDays}/${calendarSummary.totalPlannedSchoolDays} dias letivos (${calendarSummary.currentBimester?.name || 'Ano Letivo'}).`
                    : 'Nenhuma chamada encontrada para esta data. Selecione uma data com chamadas no calendário.'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 font-bold shrink-0">
              <span className="text-slate-600">Lançamento:</span>
              <span
                className={`px-2.5 py-1 rounded-lg shadow-2xs font-extrabold border ${
                  lancamentoCompleto
                    ? 'bg-emerald-600 text-white border-emerald-700'
                    : 'bg-white text-slate-900 border-slate-200'
                }`}
              >
                {turmasLancadasCount} / {totalTurmas} turmas
              </span>
            </div>
          </div>

          {/* KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Taxa Média de Frequência</div>
              <div className="flex items-baseline gap-2 mt-1">
                <span
                  className={`text-2xl font-extrabold ${
                    liveReport.averageAttendanceRate >= 85
                      ? 'text-emerald-700'
                      : liveReport.averageAttendanceRate >= 75
                      ? 'text-amber-700'
                      : 'text-rose-700'
                  }`}
                >
                  {liveReport.averageAttendanceRate}%
                </span>
                <span
                  className={`text-xs font-bold flex items-center gap-0.5 ${
                    liveReport.averageAttendanceRate >= 75 ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  {liveReport.averageAttendanceRate >= 75 ? (
                    <TrendingUp className="w-3.5 h-3.5" />
                  ) : (
                    <TrendingDown className="w-3.5 h-3.5" />
                  )}
                  <span>{liveReport.averageAttendanceRate >= 75 ? 'LDB ✓' : 'Abaixo'}</span>
                </span>
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                {liveReport.totalAbsences} ausências computadas no filtro
              </div>
            </div>

            <div
              onClick={() => setIsCriticalModalOpen(true)}
              className="bg-white border border-slate-200 hover:border-rose-400 hover:shadow-md transition-all rounded-xl p-4 shadow-xs cursor-pointer group"
              title="Clique para abrir lista nominal"
            >
              <div className="flex items-center justify-between">
                <div className="text-xs font-medium text-slate-500">Alunos em Frequência Crítica</div>
                <span className="text-[10px] text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded font-bold flex items-center gap-0.5">
                  <span>Nominal</span>
                  <ChevronRight className="w-3 h-3" />
                </span>
              </div>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl font-extrabold text-rose-700">
                  {liveReport.studentsWithCriticalAbsence}
                </span>
                <span className="text-xs text-rose-600 font-semibold">&lt; 75% assiduidade</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                Prioridade Busca Ativa
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Casos com Retorno Efetivo</div>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl font-extrabold text-emerald-700">
                  {liveReport.successfulReintegrations}
                </span>
                <span className="text-xs text-emerald-600 font-semibold">reintegrados</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                De {liveReport.activeSearchCasesCount} casos em acompanhamento
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Alertas Enviados aos Pais</div>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl font-extrabold text-indigo-700">
                  {liveReport.alertsDispatched}
                </span>
                <span className="text-xs text-indigo-600 font-semibold">disparos</span>
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                {liveReport.alertsResponded} respondidos com retorno
              </div>
            </div>
          </div>

          {/* Gráficos */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">Frequência Real por Turma (%)</h3>
                  <p className="text-xs text-slate-500">
                    Cruzamento das chamadas realizadas para o período selecionado
                  </p>
                </div>
                <span className="text-[11px] bg-slate-100 px-2 py-0.5 rounded text-slate-600 font-semibold">
                  Meta Legal: &gt; 75%
                </span>
              </div>

              <div className="h-64 w-full">
                {liveReport.riskByClass.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={liveReport.riskByClass} margin={{ top: 10, right: 10, left: -20, bottom: 25 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                      <XAxis dataKey="className" tick={{ fontSize: 10, fill: '#64748b' }} angle={-20} textAnchor="end" interval={0} />
                      <YAxis domain={[50, 100]} tick={{ fontSize: 11, fill: '#64748b' }} />
                      <Tooltip
                        formatter={(value: any, _name: string, props: any) => [
                          `${value}% (${props.payload.totalStudents} alunos)`,
                          'Frequência',
                        ]}
                        contentStyle={{ backgroundColor: '#ffffff', borderColor: '#e2e8f0', borderRadius: '8px', fontSize: '12px' }}
                      />
                      <Bar dataKey="averageAttendance" name="Frequência (%)" fill="#6366f1" radius={[4, 4, 0, 0]}>
                        {liveReport.riskByClass.map((entry, index) => (
                          <Cell
                            key={`cell-${index}`}
                            fill={entry.averageAttendance >= 85 ? '#10b981' : entry.averageAttendance >= 75 ? '#6366f1' : '#f43f5e'}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-slate-400 text-xs">
                    Nenhuma turma cadastrada.
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
              <div className="mb-3">
                <h3 className="font-bold text-slate-900 text-sm">Causas Primárias da Infrequência</h3>
                <p className="text-xs text-slate-500">Mapeamento cruzado com justificativas e intervenções</p>
              </div>
              <div className="space-y-3 mt-4">
                {liveReport.absenceCausesDistribution.map((item, idx) => (
                  <div key={idx} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-700 font-medium truncate pr-2">{item.cause}</span>
                      <span className="font-bold text-slate-900 shrink-0">
                        {item.percentage}% ({item.count})
                      </span>
                    </div>
                    <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${item.percentage}%`, backgroundColor: CAUSE_COLORS[idx % CAUSE_COLORS.length] }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Tabela Analítica por Turma */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                  <Building className="w-4 h-4 text-indigo-600" />
                  <span>Detalhamento Real por Turma no Período</span>
                </h3>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={classFilterSearch}
                  onChange={e => setClassFilterSearch(e.target.value)}
                  placeholder="Buscar turma..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-700">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase">
                  <tr>
                    <th className="py-3 px-4">Turma</th>
                    <th className="py-3 px-3 text-center">Status Chamada</th>
                    <th className="py-3 px-3 text-center">Matriculados</th>
                    <th className="py-3 px-3 text-center">Presenças</th>
                    <th className="py-3 px-3 text-center">Ausências</th>
                    <th className="py-3 px-3 text-center">Frequência Apurada</th>
                    <th className="py-3 px-3 text-center">Alunos em Alerta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {filteredRiskClasses.map((clsItem: any) => (
                    <tr key={clsItem.classId} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4 font-bold text-slate-900">{clsItem.className}</td>
                      <td className="py-3 px-3 text-center">
                        {clsItem.isLaunched ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <Check className="w-3 h-3" />
                            <span>Lançada</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                            <Clock className="w-3 h-3" />
                            <span>Pendente</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-center">{clsItem.totalStudents}</td>
                      <td className="py-3 px-3 text-center font-bold text-emerald-700">
                        {clsItem.isLaunched ? (clsItem.presentCount ?? 0) : '-'}
                      </td>
                      <td className="py-3 px-3 text-center font-bold text-rose-700">
                        {clsItem.isLaunched ? (clsItem.absentCount ?? 0) : '-'}
                      </td>
                      <td className="py-3 px-3 text-center font-extrabold">
                        <span
                          className={`px-2 py-0.5 rounded-md ${
                            clsItem.averageAttendance >= 85
                              ? 'bg-emerald-50 text-emerald-700'
                              : clsItem.averageAttendance >= 75
                              ? 'bg-indigo-50 text-indigo-700'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {clsItem.averageAttendance}%
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center">
                        {clsItem.riskStudents > 0 ? (
                          <span className="inline-block px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-bold">
                            {clsItem.riskStudents} em risco
                          </span>
                        ) : (
                          <span className="text-slate-400 text-[11px]">-</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Parecer Técnico */}
          <div className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-base border-b border-slate-100 pb-3">
              <FileText className="w-5 h-5 text-indigo-600" />
              <span>Parecer Técnico da Equipe Pedagógica & Ações Estratégicas</span>
            </div>
            <div className="space-y-2.5 text-sm text-slate-700 leading-relaxed">
              {liveReport.pedagogicalInsights.map((insight, idx) => (
                <div key={idx} className="flex items-start gap-3 p-3 bg-slate-50 rounded-lg border border-slate-200/80">
                  <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                    {idx + 1}
                  </span>
                  <p className="text-xs sm:text-sm text-slate-800 font-medium">{insight}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 2: BUSCA ATIVA, ALERTAS & JUSTIFICATIVAS                              */}
      {/* ========================================================================= */}
      {activeReportTab === 'busca_ativa' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Alertas no Período</div>
              <div className="text-2xl font-black text-indigo-700 mt-1">
                {activeSearchStats.alertsInRange.length}
              </div>
              <div className="text-[11px] text-slate-500">
                WhatsApp: {activeSearchStats.byChannel.whatsapp} • Ligação: {activeSearchStats.byChannel.ligacao}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Respondidos pela Família</div>
              <div className="text-2xl font-black text-emerald-700 mt-1">
                {activeSearchStats.byStatus.respondido}
              </div>
              <div className="text-[11px] text-slate-500">
                Visualizados: {activeSearchStats.byStatus.visualizado}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Faltas Justificadas</div>
              <div className="text-2xl font-black text-sky-700 mt-1">
                {activeSearchStats.justifiedInRange.length}
              </div>
              <div className="text-[11px] text-slate-500">No período selecionado</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Atestados Médicos</div>
              <div className="text-2xl font-black text-purple-700 mt-1">
                {activeSearchStats.medicalInRange.length}
              </div>
              <div className="text-[11px] text-slate-500">Lançados no período</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Casos de Busca Ativa</div>
              <div className="text-2xl font-black text-rose-700 mt-1">
                {effectiveInterventions.length}
              </div>
              <div className="text-[11px] text-slate-500">
                {liveReport.successfulReintegrations} reintegrados
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Lista de Alertas no Período */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">
                  Histórico de Alertas ({activeSearchStats.alertsInRange.length})
                </h3>
                <span className="text-[11px] text-slate-500">{formatDateRangeLabel(startDate, endDate)}</span>
              </div>
              {activeSearchStats.alertsInRange.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  Nenhum alerta disparado no período selecionado.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-600 sticky top-0">
                      <tr>
                        <th className="py-2.5 px-3">Estudante</th>
                        <th className="py-2.5 px-3">Canal</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3">Motivo / Retorno</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeSearchStats.alertsInRange.map(a => (
                        <tr key={a.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3">
                            <div className="font-bold text-slate-900">{a.studentName}</div>
                            <div className="text-[10px] text-slate-500">{a.className} • {a.guardianPhone}</div>
                          </td>
                          <td className="py-2.5 px-3 uppercase font-bold text-[10px]">{a.channel}</td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                a.status === 'respondido'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : a.status === 'visualizado'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {a.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 max-w-xs truncate">
                            {a.responseNote || a.absenceReason || a.message?.slice(0, 60)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Casos de Busca Ativa */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">
                  Casos de Intervenção / Busca Ativa ({effectiveInterventions.length})
                </h3>
              </div>
              {effectiveInterventions.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  Nenhum caso formal de Busca Ativa registrado.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-600 sticky top-0">
                      <tr>
                        <th className="py-2.5 px-3">Estudante</th>
                        <th className="py-2.5 px-3">Etapa</th>
                        <th className="py-2.5 px-3">Motivo</th>
                        <th className="py-2.5 px-3">Responsável</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {effectiveInterventions.map(c => (
                        <tr key={c.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3">
                            <div className="font-bold text-slate-900">{c.studentName}</div>
                            <div className="text-[10px] text-slate-500">{c.className}</div>
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold text-[10px]">
                              {c.stage.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">{c.primaryReason}</td>
                          <td className="py-2.5 px-3 text-slate-600">{c.assignedTo || 'Equipe PAAC'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 3: OCORRÊNCIAS & MEDIAÇÃO                                             */}
      {/* ========================================================================= */}
      {activeReportTab === 'ocorrencias' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Ocorrências no Período</div>
              <div className="text-2xl font-black text-slate-900 mt-1">{occurrencesStats.totalInRange}</div>
              <div className="text-[11px] text-slate-400">{formatDateRangeLabel(startDate, endDate)}</div>
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-amber-800">Pendentes de Mediação</div>
              <div className="text-2xl font-black text-amber-900 mt-1">{occurrencesStats.pendentes}</div>
              <div className="text-[11px] text-amber-700">Aguardando devolutiva da Gestão</div>
            </div>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-emerald-800">Com Mediação / Concluídas</div>
              <div className="text-2xl font-black text-emerald-900 mt-1">{occurrencesStats.concluidas}</div>
              <div className="text-[11px] text-emerald-700">Atendimento registrado</div>
            </div>
            <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-indigo-800">Tratativas com Famílias</div>
              <div className="text-2xl font-black text-indigo-900 mt-1">
                {occurrencesStats.tratativasInRange.length}
              </div>
              <div className="text-[11px] text-indigo-700">Atendimentos/reuniões no período</div>
            </div>
          </div>

          {/* Quebras por Motivo e Turma */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <h3 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider mb-3">
                Principais Motivos no Período
              </h3>
              {occurrencesStats.topMotivos.length === 0 ? (
                <p className="text-xs text-slate-400">Sem ocorrências registradas no período.</p>
              ) : (
                <div className="space-y-2">
                  {occurrencesStats.topMotivos.slice(0, 6).map(([motivo, count]) => (
                    <div key={motivo} className="flex items-center justify-between text-xs bg-slate-50 px-3 py-2 rounded-lg border border-slate-100">
                      <span className="font-semibold text-slate-800 truncate pr-2">{motivo}</span>
                      <span className="font-black text-amber-800 bg-amber-100 px-2 py-0.5 rounded-full">
                        {count}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <h3 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider mb-3">
                Ocorrências por Turma no Período
              </h3>
              {occurrencesStats.topTurmas.length === 0 ? (
                <p className="text-xs text-slate-400">Sem registros por turma no período.</p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {occurrencesStats.topTurmas.map(([turma, count]) => (
                    <div key={turma} className="flex items-center justify-between text-xs bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                      <span className="font-bold text-slate-800">{turma}</span>
                      <span className="font-black text-indigo-700">{count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Tabela Nominal de Ocorrências */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-slate-900">
                Listagem Nominal de Ocorrências ({occurrencesStats.filtered.length})
              </h3>
              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={moduleSearchQuery}
                  onChange={e => setModuleSearchQuery(e.target.value)}
                  placeholder="Filtrar aluno, turma, docente ou motivo..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50"
                />
              </div>
            </div>
            {occurrencesStats.filtered.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Nenhuma ocorrência encontrada para o período/filtro selecionado.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-600 sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">Data / Aula</th>
                      <th className="py-2.5 px-3">Estudante</th>
                      <th className="py-2.5 px-3">Turma</th>
                      <th className="py-2.5 px-3">Professor(a)</th>
                      <th className="py-2.5 px-3">Motivo</th>
                      <th className="py-2.5 px-3">Mediação / Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {occurrencesStats.filtered.map((o, i) => (
                      <tr key={o.id || i} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 whitespace-nowrap text-slate-600">
                          <div className="font-mono font-bold text-slate-800">{o.criadoEm || o.dataPreenchimento}</div>
                          <div className="text-[10px]">{o.aula}</div>
                        </td>
                        <td className="py-2.5 px-3 font-bold text-slate-900">{o.estudante}</td>
                        <td className="py-2.5 px-3 font-semibold text-indigo-800">{o.turma}</td>
                        <td className="py-2.5 px-3 text-slate-700">{o.professor}</td>
                        <td className="py-2.5 px-3 text-slate-700 max-w-xs">{o.ocorrencia}</td>
                        <td className="py-2.5 px-3">
                          {o.mediacao && String(o.mediacao).trim() ? (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                              Mediada
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">
                              Pendente
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 3B: DOSSIÊS ESCOLARES E DISCIPLINARES (CONSULTA & IMPRESSÃO)          */}
      {/* ========================================================================= */}
      {activeReportTab === 'dossies' && (
        <ReportsDossiesTab
          students={reportStudents}
          classes={reportClasses}
          ocorrencias={ocorrenciasData.registros}
          tratativasFamilia={ocorrenciasData.tratativasFamilia}
          attendanceRecords={attendanceRecords}
          startDate={startDate}
          endDate={endDate}
          activeAcademicYear={activeAcademicYear}
          schoolName={currentSchool?.name}
          currentUser={currentUser}
          onOpenStudentDetail={onOpenStudentDetail}
        />
      )}

      {/* ========================================================================= */}
      {/* ABA 4: EQUIPAMENTOS (INVENTÁRIO POR CONDIÇÃO + USO & AGENDAMENTOS)        */}
      {/* ========================================================================= */}
      {activeReportTab === 'equipamentos' && (
        <div className="space-y-5">
          {/* KPIs Gerais */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Agendamentos no Período</div>
              <div className="text-2xl font-black text-sky-700 mt-1">
                {equipmentStats.bookingsInRange.length}
              </div>
              <div className="text-[11px] text-slate-500">
                {equipmentStats.totalUnitsBooked} unidades reservadas
              </div>
            </div>

            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-emerald-800">Em uso</div>
              <div className="text-2xl font-black text-emerald-900 mt-1">
                {equipmentStats.condCounts.em_uso}
              </div>
              <div className="text-[11px] text-emerald-700">Disponíveis na escola</div>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-amber-800">Em reparo</div>
              <div className="text-2xl font-black text-amber-900 mt-1">
                {equipmentStats.condCounts.em_manutencao}
              </div>
              <div className="text-[11px] text-amber-700">Em assistência técnica</div>
            </div>

            <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-rose-800">Quebrado/Avariado</div>
              <div className="text-2xl font-black text-rose-900 mt-1">
                {equipmentStats.condCounts.quebrado}
              </div>
              <div className="text-[11px] text-rose-700">Fora de operação</div>
            </div>

            <div className="bg-purple-50 border border-purple-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-purple-800">Aulas c/ Plataforma</div>
              <div className="text-2xl font-black text-purple-900 mt-1">
                {equipmentStats.platformLockedSlots.length}
              </div>
              <div className="text-[11px] text-purple-700 flex items-center gap-1">
                <Lock className="w-3 h-3" />
                <span>Com trava ativa na grade</span>
              </div>
            </div>
          </div>

          {/* Inventário por Tipo & Ranking de Uso por Professor */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
              <h3 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                <Wrench className="w-3.5 h-3.5 text-indigo-600" />
                <span>Condição do Inventário por Tipo</span>
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-600">
                    <tr>
                      <th className="py-2 px-3">Tipo</th>
                      <th className="py-2 px-2 text-center">Total</th>
                      <th className="py-2 px-2 text-center">Em uso</th>
                      <th className="py-2 px-2 text-center">Em reparo</th>
                      <th className="py-2 px-2 text-center">Quebrado/Avariado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {equipmentStats.byTypeInventory.map(([tipo, st]) => (
                      <tr key={tipo}>
                        <td className="py-2 px-3 font-bold text-slate-900">{tipo}</td>
                        <td className="py-2 px-2 text-center font-bold">{st.total}</td>
                        <td className="py-2 px-2 text-center font-bold text-emerald-700">{st.em_uso}</td>
                        <td className="py-2 px-2 text-center font-bold text-amber-700">{st.em_manutencao}</td>
                        <td className="py-2 px-2 text-center font-bold text-rose-700">{st.quebrado}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
              <h3 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider mb-3">
                Uso por Professor no Período
              </h3>
              {equipmentStats.byTeacherBookings.length === 0 ? (
                <p className="text-xs text-slate-400">Nenhum agendamento registrado no período selecionado.</p>
              ) : (
                <div className="space-y-2 max-h-[240px] overflow-y-auto">
                  {equipmentStats.byTeacherBookings.map(([prof, info]) => (
                    <div
                      key={prof}
                      className="flex items-center justify-between text-xs bg-slate-50 px-3 py-2 rounded-lg border border-slate-100"
                    >
                      <span className="font-bold text-slate-800">{prof}</span>
                      <span className="text-sky-800 font-bold">
                        {info.count} reserva(s) • {info.units} un.
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Tabela Nominal de Agendamentos no Período */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-slate-900">
                Agendamentos de Equipamentos ({equipmentStats.filteredBookings.length})
              </h3>
              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={moduleSearchQuery}
                  onChange={e => setModuleSearchQuery(e.target.value)}
                  placeholder="Filtrar professor, turma, tipo ou aula..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50"
                />
              </div>
            </div>
            {equipmentStats.filteredBookings.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Nenhum agendamento encontrado para o período selecionado.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[400px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-600 sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">Data</th>
                      <th className="py-2.5 px-3">Aula</th>
                      <th className="py-2.5 px-3">Tipo de Equipamento</th>
                      <th className="py-2.5 px-3 text-center">Qtd</th>
                      <th className="py-2.5 px-3">Turma</th>
                      <th className="py-2.5 px-3">Professor(a)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {equipmentStats.filteredBookings.map((ag, i) => (
                      <tr key={ag.id || i} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-mono font-bold text-slate-800">{ag.data}</td>
                        <td className="py-2.5 px-3 text-slate-700">{ag.aula}</td>
                        <td className="py-2.5 px-3">
                          <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 font-bold text-[10px]">
                            {ag.equipmentType || 'Tablet'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center font-black text-slate-900">
                          {ag.quantity ?? ag.tablets ?? 0}
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-indigo-800">{ag.turma}</td>
                        <td className="py-2.5 px-3 text-slate-800">{ag.professor}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 5: PORTARIA (ENTRADAS TARDIAS & SAÍDAS ANTECIPADAS)                   */}
      {/* ========================================================================= */}
      {activeReportTab === 'portaria' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-medium text-slate-500">Movimentações no Período</div>
              <div className="text-2xl font-black text-slate-900 mt-1">{gateStats.total}</div>
              <div className="text-[11px] text-slate-400">{formatDateRangeLabel(startDate, endDate)}</div>
            </div>
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-blue-800">Entradas Tardias</div>
              <div className="text-2xl font-black text-blue-900 mt-1">{gateStats.entradas}</div>
              <div className="text-[11px] text-blue-700">Chegadas após início</div>
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-amber-800">Saídas Antecipadas</div>
              <div className="text-2xl font-black text-amber-900 mt-1">{gateStats.saidas}</div>
              <div className="text-[11px] text-amber-700">Liberações antecipadas</div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 shadow-xs">
              <div className="text-xs font-bold text-slate-700">Aula / Intervalo Mais Frequente</div>
              <div className="text-sm font-black text-slate-900 mt-1 truncate">
                {gateStats.byPeriod[0]?.[0] || '—'}
              </div>
              <div className="text-[11px] text-slate-500">
                {gateStats.byPeriod[0] ? `${gateStats.byPeriod[0][1]} registro(s)` : 'Sem movimentações'}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-slate-900">
                Registros de Entradas &amp; Saídas ({gateStats.filtered.length})
              </h3>
              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={moduleSearchQuery}
                  onChange={e => setModuleSearchQuery(e.target.value)}
                  placeholder="Filtrar estudante, turma, aula ou motivo..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50"
                />
              </div>
            </div>
            {gateStats.filtered.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Nenhum registro de Entradas &amp; Saídas encontrado no período selecionado.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-600 sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">Data / Hora</th>
                      <th className="py-2.5 px-3">Tipo</th>
                      <th className="py-2.5 px-3">Estudante</th>
                      <th className="py-2.5 px-3">Turma</th>
                      <th className="py-2.5 px-3">Aula / Intervalo Vinculada</th>
                      <th className="py-2.5 px-3">Motivo</th>
                      <th className="py-2.5 px-3">Autorizado por</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {gateStats.filtered.map(g => (
                      <tr key={g.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                          {g.date} • {g.time}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              g.type === 'entrada_tardia'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {g.type === 'entrada_tardia' ? 'Entrada Tardia' : 'Saída Antecipada'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-bold text-slate-900">
                          {onOpenStudentDetail && g.studentId ? (
                            <button
                              type="button"
                              onClick={() => onOpenStudentDetail(g.studentId)}
                              className="hover:text-indigo-700 hover:underline text-left cursor-pointer"
                              title="Abrir Dossiê 360° do Estudante"
                            >
                              {g.studentName}
                            </button>
                          ) : (
                            g.studentName
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-indigo-800">{g.className}</td>
                        <td className="py-2.5 px-3 text-slate-700 font-semibold">{g.classPeriodName || (g as any).periodName || '—'}</td>
                        <td className="py-2.5 px-3 text-slate-600">{g.reason || '—'}</td>
                        <td className="py-2.5 px-3 text-slate-600">{g.guardianOrAuthorizedPerson || (g as any).authorizedBy || g.recordedBy || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 6: ESTUDANTES TRANSFERIDOS (HISTÓRICO PRESERVADO)                     */}
      {/* ========================================================================= */}
      {activeReportTab === 'transferidos' && (
        <div className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-950 flex items-center justify-between gap-3">
            <div>
              <strong className="text-sm block">Registro Permanente de Estudantes Transferidos</strong>
              <span>
                Estes estudantes não entram nas médias de chamadas atuais, mas seus históricos de faltas, justificativas e ocorrências seguem preservados para consultas futuras da escola.
              </span>
            </div>
            <span className="px-3 py-1 rounded-xl bg-white border border-amber-300 font-black text-amber-900 shrink-0">
              {transferredStudents.length} Transferido(s)
            </span>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-slate-900">
                Relação de Estudantes Transferidos ({filteredTransferredStudents.length})
              </h3>
              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={moduleSearchQuery}
                  onChange={e => setModuleSearchQuery(e.target.value)}
                  placeholder="Filtrar estudante, RA, turma ou destino..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50"
                />
              </div>
            </div>

            {filteredTransferredStudents.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                Nenhum estudante transferido registrado na unidade escolar.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-600">
                    <tr>
                      <th className="py-2.5 px-3">Estudante & RA</th>
                      <th className="py-2.5 px-3">Turma de Origem</th>
                      <th className="py-2.5 px-3">Data Transferência</th>
                      <th className="py-2.5 px-3">Destino</th>
                      <th className="py-2.5 px-3">Motivo</th>
                      <th className="py-2.5 px-3 text-center">Faltas Acumuladas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredTransferredStudents.map(s => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3">
                          {onOpenStudentDetail ? (
                            <button
                              type="button"
                              onClick={() => onOpenStudentDetail(s.id)}
                              className="font-bold text-slate-900 hover:text-indigo-700 hover:underline text-left cursor-pointer"
                              title="Abrir Dossiê 360° do Estudante"
                            >
                              {s.name}
                            </button>
                          ) : (
                            <div className="font-bold text-slate-900">{s.name}</div>
                          )}
                          <div className="text-[10px] font-mono text-slate-500">RA: {s.ra}</div>
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-indigo-800">{s.className}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-700">{s.transferredAt || (s as any).transferDate || '—'}</td>
                        <td className="py-2.5 px-3 text-slate-700">{s.transferDestination || '—'}</td>
                        <td className="py-2.5 px-3 text-slate-600">{s.transferReason || '—'}</td>
                        <td className="py-2.5 px-3 text-center font-bold text-slate-800">
                          {s.totalAbsences || 0}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal Nominal de Alunos em Frequência Crítica */}
      {isCriticalModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0 mt-0.5">
                  <AlertOctagon className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-base sm:text-lg font-bold text-slate-900">
                      Lista Nominal: Alunos em Frequência Crítica (&lt; 75%)
                    </h3>
                    <span className="text-[11px] font-extrabold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200">
                      {liveReport.studentsWithCriticalAbsence} Alunos
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cruzamento com Ocorrências Disciplinares e Busca Ativa • {formatDateRangeLabel(startDate, endDate)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportCriticalCSV}
                  className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Baixar CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsCriticalModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-3 sm:p-4 border-b border-slate-200 bg-white flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="relative w-full sm:w-80">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Filtrar por aluno, RA ou turma..."
                  value={criticalSearchQuery}
                  onChange={e => setCriticalSearchQuery(e.target.value)}
                  className="w-full text-xs pl-9 pr-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>

              <div className="flex items-center gap-1.5 w-full sm:w-auto overflow-x-auto pb-1 sm:pb-0">
                <button
                  type="button"
                  onClick={() => setCriticalFilterOccurrences('todos')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer whitespace-nowrap ${
                    criticalFilterOccurrences === 'todos'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200'
                  }`}
                >
                  Todos ({liveReport.criticalStudentsList?.length || 0})
                </button>

                <button
                  type="button"
                  onClick={() => setCriticalFilterOccurrences('com_ocorrencia')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer whitespace-nowrap ${
                    criticalFilterOccurrences === 'com_ocorrencia'
                      ? 'bg-amber-600 text-white border-amber-600'
                      : 'bg-amber-50 text-amber-900 border-amber-200'
                  }`}
                >
                  ⚠️ Com Ocorrências ({liveReport.criticalStudentsList?.filter(s => s.hasDisciplinaryOccurrence).length || 0})
                </button>

                <button
                  type="button"
                  onClick={() => setCriticalFilterOccurrences('sem_ocorrencia')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer whitespace-nowrap ${
                    criticalFilterOccurrences === 'sem_ocorrencia'
                      ? 'bg-slate-700 text-white border-slate-700'
                      : 'bg-white text-slate-600 border-slate-200'
                  }`}
                >
                  Sem Ocorrências
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto overflow-x-auto">
              {filteredCriticalStudents.length === 0 ? (
                <div className="p-12 text-center">
                  <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
                  <h4 className="text-sm font-bold text-slate-800">
                    Nenhum aluno atende aos filtros selecionados
                  </h4>
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[10px] sticky top-0 z-10">
                    <tr>
                      <th className="py-3 px-4">Estudante & RA</th>
                      <th className="py-3 px-4">Turma</th>
                      <th className="py-3 px-4 text-center">Frequência</th>
                      <th className="py-3 px-4 text-center">Faltas Consecutivas</th>
                      <th className="py-3 px-4">Ocorrências</th>
                      <th className="py-3 px-4">Responsável</th>
                      <th className="py-3 px-4">Etapa Busca Ativa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredCriticalStudents.map(student => (
                      <tr key={student.id} className="hover:bg-slate-50/80">
                        <td className="py-3 px-4">
                          {onOpenStudentDetail ? (
                            <button
                              type="button"
                              onClick={() => {
                                setIsCriticalModalOpen(false);
                                onOpenStudentDetail(student.id);
                              }}
                              className="font-bold text-slate-900 hover:text-indigo-700 hover:underline text-left cursor-pointer"
                              title="Abrir Dossiê 360° do Estudante"
                            >
                              {student.name}
                            </button>
                          ) : (
                            <div className="font-bold text-slate-900">{student.name}</div>
                          )}
                          <div className="text-[11px] text-slate-500 font-mono">RA: {student.ra}</div>
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-semibold text-slate-800 bg-slate-100 px-2 py-0.5 rounded text-[11px]">
                            {student.className}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span className="font-extrabold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md text-xs">
                            {student.attendanceRate}%
                          </span>
                        </td>
                        <td className="py-3 px-4 text-center font-bold">
                          {student.consecutiveAbsences} {student.consecutiveAbsences === 1 ? 'dia' : 'dias'}
                        </td>
                        <td className="py-3 px-4">
                          {student.hasDisciplinaryOccurrence ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                              <ShieldAlert className="w-3.5 h-3.5" />
                              <span>{student.totalOccurrences}</span>
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-500">Sem registros</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-800 font-medium">{student.guardianName || 'Não cadastrado'}</div>
                          {student.guardianPhone && (
                            <div className="text-[11px] text-slate-500">{student.guardianPhone}</div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <span className="inline-block px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                            {student.interventionStage ? student.interventionStage.replace('_', ' ') : 'Em Triagem'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="p-3 sm:p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs">
              <span className="text-slate-500">
                Exibindo {filteredCriticalStudents.length} de {liveReport.criticalStudentsList?.length || 0} alunos críticos
              </span>
              <button
                type="button"
                onClick={() => setIsCriticalModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
