import React, { useState, useEffect, useMemo } from 'react';
import { toLocalIsoDate } from '../utils/dateUtils';
import {
  Tablet,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  Lock,
  Ban,
  Coffee,
  Utensils,
  User,
  Users,
  ShieldCheck,
  Shield,
  Calendar,
  AlertTriangle,
  Laptop,
  ClipboardCheck,
  PackageCheck,
  RotateCcw,
  Sparkles,
  Clock,
  X
} from 'lucide-react';
import {
  EquipmentCheckoutStatus,
  EquipmentCondition,
  EquipmentItem,
  SchoolCalendarConfig,
  SchoolCalendarEvent,
  SchoolClass,
  Student,
  TeacherScheduleSlot,
  TimetableWorkspace
} from '../types';
import { storageService } from '../data/storageService';
import { DEFAULT_SCHOOL_ID } from '../data/fallbackData';
import { firestoreService } from '../lib/firestoreService';
import { GESTAO_ADMIN_ROLES, publishSchoolNotification } from '../lib/notificationService';
import { DEFAULT_ACADEMIC_YEAR } from '../types';
import { getActiveAcademicYear, matchesAcademicYear, normalizeAcademicYear } from '../lib/academicYearState';
import { carregarTabletsSeguro, salvarReservaTabletsSeguro, lerCacheTablets, salvarCacheTablets } from '../lib/sheetsSyncService';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import { registrarAuditoria } from '../lib/auditService';
import {
  eventCoversDate,
  getCalendarDayStatus,
  resolveEffectiveWeekdayForDate
} from '../utils/calendarUtils';
import {
  getDayOfWeekFromDateStr,
  isSamePeriodLabel,
  normalizePeriodForMatch
} from '../utils/scheduleUtils';
import { normalizeGradeSeriesMatchKey } from '../utils/curriculumPdfCore';
import {
  extractGradeSeriesFromClass,
  getActiveCriteria,
  hasPlatformKeyword,
  isNoteDiscipline,
  normalizeText
} from '../utils/timetableEngine';
import { isStudentInClass } from './RealTimeAttendance';
import tabletsBaseline from '../data/tabletsBaseline.json';
import { ModuleHeaderShell } from './ModuleLayout';
import { useAcademicYear } from '../contexts/AcademicYearContext';

export interface AgendamentoTablet {
  id?: string;
  data: string;
  aula: string;
  professor: string;
  turma: string;
  tablets: number;
  quantity?: number;
  equipmentType?: string;
  senha?: string;
  checkoutStatus?: EquipmentCheckoutStatus;
  retiradoEm?: string;
  retiradoPor?: string;
  quantidadeRetirada?: number;
  devolvidoEm?: string;
  devolvidoPor?: string;
  ocorrenciaDevolucao?: string;
  quantidadeAvariada?: number;
  equipamentosAvariadosIds?: string[];
  anoLetivo?: number;
}

export interface FeriadoBloqueio {
  data: string;
  motivo: string;
}

export interface TabletsDatabase {
  agendamentos: AgendamentoTablet[];
  horarios: string[];
  professores: Array<string | { nome: string }>;
  turmas: string[];
  feriados: FeriadoBloqueio[];
  equipamentos?: EquipmentItem[];
  maxTablets?: number;
  gradeEquipamentoMap?: Record<string, string>;
}

interface TabletsManagerProps {
  schoolId?: string;
  currentUser?: { id: string; name: string; role: string; roleLabel?: string } | null;
  classes: SchoolClass[];
  students?: Student[];
  calendar?: SchoolCalendarConfig | null;
  activeAcademicYear?: number;
}

interface NotebookGradeAllocation {
  slot: TeacherScheduleSlot;
  slotKey: string;
  className: string;
  teacherName: string;
  discipline: string;
  studentCount: number;
  assignedEquipmentType: string | null;
  isExplicitOverride: boolean;
}

const DEFAULT_TABLETS_COUNT = 23;

const DEFAULT_WEEKLY_HORARIOS = [
  '1ª Aula - (07h as 7h50)',
  '2ª Aula - (07h50 as 8h40)',
  '3ª Aula - (08h40 as 9h30)',
  'Intervalo - 09h30 as 9h45',
  '4ª Aula - (09h45 as 10h35)',
  '5ª Aula - (10h35 as 11h25)',
  '6ª Aula - (11h25 as 12h15)',
  'Almoço - 12h15 as 13h15',
  '7ª Aula - (13h15 as 14h05)',
  '8ª Aula - (14h05 as 14h55)',
  'Intervalo - 14h55 as 15h10',
  '9ª Aula - (15h10 as 16h)',
];

const WEEKDAY_NAMES_PT: Record<number, string> = {
  1: 'Segunda-feira',
  2: 'Terça-feira',
  3: 'Quarta-feira',
  4: 'Quinta-feira',
  5: 'Sexta-feira',
  6: 'Sábado',
};

const CHECKOUT_STATUS_META: Record<
  EquipmentCheckoutStatus,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  aguardando_retirada: {
    label: 'Aguardando Retirada',
    shortLabel: 'Aguardando',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-300',
  },
  retirado: {
    label: 'Retirado',
    shortLabel: 'Retirado',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-300',
  },
  devolvido_ok: {
    label: 'Devolvido OK',
    shortLabel: 'Devolvido OK',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  },
  devolvido_avaria: {
    label: 'Devolvido com Ocorrência/Avaria',
    shortLabel: 'Com Avaria',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-300',
  },
};

const INCIDENT_QUICK_CHIPS = [
  'Carregador faltando',
  'Tela trincada ou danificada',
  'Aparelho não devolvido',
  'Conector USB / teclado com defeito',
  'Bateria não carrega / não liga',
  'Cabo HDMI / acessório ausente',
];

function detectEquivalentWeekdayFromText(text?: string): number | null {
  const norm = (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!norm) return null;
  if (/\b(segunda|seg-feira|2a feira|2ª feira)\b/.test(norm)) return 1;
  if (/\b(terca|ter-feira|3a feira|3ª feira)\b/.test(norm)) return 2;
  if (/\b(quarta|qua-feira|4a feira|4ª feira)\b/.test(norm)) return 3;
  if (/\b(quinta|qui-feira|5a feira|5ª feira)\b/.test(norm)) return 4;
  if (/\b(sexta|sex-feira|6a feira|6ª feira)\b/.test(norm)) return 5;
  return null;
}

function createInitialReferenceDate(
  activeAcademicYear?: number,
  calendar?: SchoolCalendarConfig | null
): Date {
  const now = new Date();
  const targetYear = activeAcademicYear || calendar?.year || now.getFullYear();
  if (targetYear === now.getFullYear()) return now;
  const candidate = new Date(targetYear, now.getMonth(), Math.min(now.getDate(), 28), 12, 0, 0);
  if (calendar?.bimesters && calendar.bimesters.length > 0) {
    const valid = calendar.bimesters.filter(b => b.startDate && b.endDate);
    if (valid.length > 0) {
      const iso = `${candidate.getFullYear()}-${String(candidate.getMonth() + 1).padStart(2, '0')}-${String(candidate.getDate()).padStart(2, '0')}`;
      const inRange = valid.some(b => iso >= b.startDate && iso <= b.endDate);
      if (!inRange) {
        const [y, m, d] = valid[0].startDate.split('-').map(Number);
        if (y && m && d) return new Date(y, m - 1, d, 12, 0, 0);
      }
    }
  }
  return candidate;
}

function normalizeTextSimple(value?: string): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function normalizeClassKeyLocal(value?: string): string {
  return normalizeTextSimple(value)
    .replace(/[ºª°]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Aulas com uso de notebook / plataformas digitais na Grade Horária consomem equipamentos da categoria
 * notebook/computador (Chromebook, Notebook Samsung, Notebook, Computador, etc.) — NÃO tablets ou periféricos.
 */
function isComputerEquipmentType(equipmentType?: string): boolean {
  const norm = normalizeTextSimple(equipmentType);
  if (!norm) return false;
  if (
    norm.includes('tablet') ||
    norm.includes('ipad') ||
    norm.includes('projetor') ||
    norm.includes('data show') ||
    norm.includes('datashow') ||
    norm.includes('caixa') ||
    norm.includes('robotica') ||
    norm.includes('lousa') ||
    norm.includes('camera') ||
    norm.includes('microfone') ||
    norm.includes('impressora') ||
    norm.includes('fone') ||
    norm.includes('headset')
  ) {
    return false;
  }
  return (
    norm.includes('computador') ||
    norm.includes('notebook') ||
    norm.includes('chromebook') ||
    norm.includes('chrome') ||
    norm.includes('samsung') ||
    norm.includes('netbook') ||
    norm.includes('ultrabook') ||
    norm.includes('desktop') ||
    norm.includes('laptop') ||
    norm.includes('positivo') ||
    norm.includes('lenovo') ||
    norm.includes('multilaser') ||
    norm.includes('acer') ||
    norm.includes('dell') ||
    norm.includes('asus') ||
    norm.includes('vaio') ||
    norm.includes('carrinho') ||
    /\b(pc|hp)\b/.test(norm)
  );
}

function createDefaultEquipmentList(count: number = DEFAULT_TABLETS_COUNT): EquipmentItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `eq-tablet-${String(idx + 1).padStart(2, '0')}`,
    nome: `Tablet ${String(idx + 1).padStart(2, '0')}`,
    tipo: 'Tablet',
    patrimonio: '',
    condicao: 'em_uso',
  }));
}

export const TabletsManager: React.FC<TabletsManagerProps & { resetToHubKey?: number }> = ({
  schoolId: propSchoolId,
  currentUser,
  classes,
  students,
  calendar: propCalendar,
  activeAcademicYear,
}) => {

  const effectiveSchoolId = propSchoolId || storageService.getActiveSchoolId();
  const effectiveAcademicYear = normalizeAcademicYear(activeAcademicYear ?? getActiveAcademicYear());

  // Calendário Escolar Oficial da Escola (2026/2027 e Modo Simulação)
  const [schoolCalendar, setSchoolCalendar] = useState<SchoolCalendarConfig>(() =>
    propCalendar || storageService.getSchoolCalendar(effectiveSchoolId)
  );
  useEffect(() => {
    if (propCalendar) {
      setSchoolCalendar(propCalendar);
    } else {
      setSchoolCalendar(storageService.getSchoolCalendar(effectiveSchoolId));
    }
  }, [propCalendar, effectiveSchoolId, activeAcademicYear]);

  const [dataReferencia, setDataReferencia] = useState<Date>(() => {
    const cached = lerCacheTablets(effectiveSchoolId, effectiveAcademicYear);
    if (isDemoModeActive() && Array.isArray(cached?.agendamentos) && cached.agendamentos.length > 0) {
      const firstDate = String(cached.agendamentos[0]?.data || '').slice(0, 10);
      const parts = firstDate.split('-').map(Number);
      if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
        return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
      }
    }
    return createInitialReferenceDate(effectiveAcademicYear, propCalendar || storageService.getSchoolCalendar(effectiveSchoolId));
  });
  const [sincronizando, setSincronizando] = useState(false);
  const [mensagem, setMensagem] = useState<{ texto: string; tipo: 'sucesso' | 'erro' | 'info' | '' }>({
    texto: '',
    tipo: '',
  });

  // Grade Horária da Escola (TimetableWorkspace + TeacherSchedules) para cálculo automático de notebooks e autopreenchimento
  const [teacherSchedules, setTeacherSchedules] = useState<TeacherScheduleSlot[]>(() =>
    storageService.getTeacherSchedules(effectiveSchoolId)
  );
  const [timetableWorkspace, setTimetableWorkspace] = useState<TimetableWorkspace>(() =>
    storageService.getTimetableWorkspace(effectiveSchoolId)
  );
  const [localStudents, setLocalStudents] = useState<Student[]>(() =>
    storageService.getStudents(effectiveSchoolId)
  );

  const syncTimetableAndStudents = () => {
    const sId = effectiveSchoolId || storageService.getActiveSchoolId();
    setTeacherSchedules(storageService.getTeacherSchedules(sId));
    setTimetableWorkspace(storageService.getTimetableWorkspace(sId));
    setLocalStudents(storageService.getStudents(sId));
    setSchoolCalendar(storageService.getSchoolCalendar(sId));

    // No Modo Simulação, jamais cruza com dados atuais do Firestore
    if (isDemoModeActive()) return;

    firestoreService
      .getTeacherSchedules(sId)
      .then(cloud => {
        if (Array.isArray(cloud) && cloud.length > 0) {
          storageService.setTeacherSchedules(cloud, sId);
          setTeacherSchedules(cloud);
        }
      })
      .catch(() => {});

    firestoreService
      .getTimetableWorkspace(sId)
      .then(cloudWs => {
        if (cloudWs && Array.isArray(cloudWs.cells)) {
          setTimetableWorkspace(cloudWs);
        }
      })
      .catch(() => {});

    firestoreService
      .getSchoolCalendar(sId, activeAcademicYear)
      .then(cloudCal => {
        if (cloudCal && Array.isArray(cloudCal.bimesters)) {
          storageService.setSchoolCalendar(cloudCal, sId);
          setSchoolCalendar(cloudCal);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    syncTimetableAndStudents();
  }, [effectiveSchoolId, activeAcademicYear]);

  // Base de Dados (Inicializa isolada por escola ativa e ano letivo via cache local ou baseline apenas para escola padrão em 2026)
  const [baseDeDados, setBaseDeDados] = useState<TabletsDatabase>(() => {
    const sId = effectiveSchoolId;
    const cached = lerCacheTablets(sId, effectiveAcademicYear);
    if (cached && (cached.agendamentos || cached.horarios)) {
      const equips =
        Array.isArray(cached.equipamentos) && cached.equipamentos.length > 0
          ? cached.equipamentos
          : createDefaultEquipmentList(cached.maxTablets || DEFAULT_TABLETS_COUNT);
      const filteredAgs = Array.isArray(cached.agendamentos)
        ? cached.agendamentos.filter((ag: AgendamentoTablet) =>
            matchesAcademicYear(ag.anoLetivo, effectiveAcademicYear)
          )
        : [];
      return { ...cached, agendamentos: filteredAgs, equipamentos: equips };
    }
    const defaultEmpty: TabletsDatabase = {
      agendamentos: [],
      horarios: [
        '1ª Aula - (07h as 7h50)',
        '2ª Aula - (07h50 as 8h40)',
        '3ª Aula - (08h40 as 9h30)',
        'Intervalo - 09h30 as 9h45',
        '4ª Aula - (09h45 as 10h35)',
        '5ª Aula - (10h35 as 11h25)',
        '6ª Aula - (11h25 as 12h15)',
        'Almoço - 12h15 as 13h15',
        '7ª Aula - (13h15 as 14h05)',
        '8ª Aula - (14h05 as 14h55)',
        'Intervalo - 14h55 as 15h10',
        '9ª Aula - (15h10 as 16h)',
      ],
      professores: [],
      turmas: [],
      feriados: [],
    };
    const base =
      sId === DEFAULT_SCHOOL_ID && effectiveAcademicYear === DEFAULT_ACADEMIC_YEAR
        ? ((tabletsBaseline as unknown as TabletsDatabase) || defaultEmpty)
        : defaultEmpty;
    return {
      ...base,
      equipamentos:
        Array.isArray(base.equipamentos) && base.equipamentos.length > 0
          ? base.equipamentos
          : createDefaultEquipmentList(base.maxTablets || DEFAULT_TABLETS_COUNT),
    };
  });

  // Tipo de Equipamento selecionado na Grade Semanal
  const [selectedEquipmentType, setSelectedEquipmentType] = useState<string>('Tablet');

  // Modal de Agendamento / Cancelamento
  const [modalAberto, setModalAberto] = useState(false);
  const [modalContext, setModalContext] = useState<{
    dataIso: string;
    dataBr: string;
    aula: string;
  } | null>(null);

  const [operacao, setOperacao] = useState<'agendar' | 'cancelar'>('agendar');
  const [modoAdminOutroUsuario, setModoAdminOutroUsuario] = useState(false);
  const [professorCustomizado, setProfessorCustomizado] = useState('');
  const [formAgendar, setFormAgendar] = useState({
    equipmentType: 'Tablet',
    professor: currentUser?.name || '',
    turma: '',
    quantity: 17,
  });

  const [reservaSelecionadaParaCancelar, setReservaSelecionadaParaCancelar] = useState<string>('');
  const [enviandoOperacao, setEnviandoOperacao] = useState(false);

  // Estado de autopreenchimento pela Grade Horária no Modal
  const [autoFilledTurmaInfo, setAutoFilledTurmaInfo] = useState<{
    turma: string;
    discipline?: string;
    isSaturdayLetivo?: boolean;
    equivalentWeekdayLabel?: string;
  } | null>(null);

  // Estados do Checklist Rápido de Retirada e Devolução (PROATEC / AOE / Gestão)
  const [checklistDateIso, setChecklistDateIso] = useState<string>(() => {
    const d = dataReferencia;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [showDailyChecklist, setShowDailyChecklist] = useState<boolean>(true);
  const [updatingCheckoutId, setUpdatingCheckoutId] = useState<string | null>(null);
  const [avariaModalBooking, setAvariaModalBooking] = useState<AgendamentoTablet | null>(null);
  const [avariaDescricao, setAvariaDescricao] = useState<string>('');
  const [avariaQuantidade, setAvariaQuantidade] = useState<number>(1);
  const [avariaSalvando, setAvariaSalvando] = useState<boolean>(false);

  useEffect(() => {
    if (!modalAberto && !avariaModalBooking) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (avariaModalBooking && !avariaSalvando) {
        setAvariaModalBooking(null);
      } else if (modalAberto && !enviandoOperacao) {
        setModalAberto(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [avariaModalBooking, avariaSalvando, modalAberto, enviandoOperacao]);

  // Identificação do Usuário Logado
  const userName = currentUser?.name || 'Professor / Docente';
  const userRole = (currentUser?.role || 'professor').toLowerCase();
  const userRoleLabel = currentUser?.roleLabel
    ? String(currentUser.roleLabel)
    : userRole === 'admin'
    ? 'Direção Escolar (Administrador)'
    : 'Professor(a) / Docente';

  const isAdmin =
    userRole === 'admin' ||
    userRole === 'admin_escola' ||
    userRole === 'super_admin' ||
    userRole === 'administrador' ||
    userRoleLabel.toLowerCase().includes('administrador') ||
    (userRole.includes('admin') && !userRole.includes('gest'));

  const { isArchived } = useAcademicYear();
  const isGestao = userRole === 'gestao_paac';
  const canManageEquipment = (isAdmin || isGestao) && !isArchived;

  const normUserRoleLabel = normalizeTextSimple(userRoleLabel);
  const canOperateCheckout =
    !isArchived &&
    (canManageEquipment ||
      userRole === 'aoe' ||
      normUserRoleLabel.includes('proatec') ||
      normUserRoleLabel.includes('aoe') ||
      normUserRoleLabel.includes('gest') ||
      normUserRoleLabel.includes('coorden') ||
      normUserRoleLabel.includes('diret'));

  useEffect(() => {
    if (userName && !modoAdminOutroUsuario) {
      setFormAgendar(prev => ({
        ...prev,
        professor: userName,
      }));
    }
  }, [userName, modoAdminOutroUsuario]);

  const formatarPrimeiroEUltimoNome = (nome: string): string => {
    if (!nome || !nome.trim()) return '';
    const partes = nome.trim().split(/\s+/).filter(Boolean);
    if (partes.length === 0) return '';
    if (partes.length === 1) return partes[0];
    const prefixos = ['prof.', 'profª.', 'profa.', 'professor', 'professora', 'dr.', 'dra.'];
    if (prefixos.includes(partes[0].toLowerCase())) {
      if (partes.length === 2) return partes[1];
      return `${partes[1]} ${partes[partes.length - 1]}`;
    }
    return `${partes[0]} ${partes[partes.length - 1]}`;
  };

  const isMinhaReserva = (ag: AgendamentoTablet | { professor?: string }): boolean => {
    if (!currentUser?.name) return false;
    const nomeUser = currentUser.name.trim().toLowerCase();
    const nomeProf = (ag.professor || '').trim().toLowerCase();
    if (nomeUser === nomeProf) return true;
    const p1 = formatarPrimeiroEUltimoNome(nomeUser).toLowerCase();
    const p2 = formatarPrimeiroEUltimoNome(nomeProf).toLowerCase();
    return p1 === p2;
  };

  const normalizarDataStr = (str: string): string => {
    if (!str) return '';
    str = String(str).trim();
    if (str.includes('T')) str = str.split('T')[0];
    if (str.includes('/')) {
      const parts = str.split('/');
      if (parts.length === 3) {
        const dia = parts[0].trim().padStart(2, '0');
        const mes = parts[1].trim().padStart(2, '0');
        let ano = parts[2].trim();
        if (ano.length === 2) ano = '20' + ano;
        return `${ano}-${mes}-${dia}`;
      }
    }
    if (str.includes('-')) {
      const parts = str.split('-');
      if (parts.length === 3) {
        const p0 = parts[0].trim();
        const p1 = parts[1].trim().padStart(2, '0');
        const p2 = parts[2].trim().padStart(2, '0');
        if (p0.length === 4) return `${p0}-${p1}-${p2}`;
        if (p2.length === 4) return `${p2}-${p1}-${p0.padStart(2, '0')}`;
      }
    }
    return str;
  };

  const formatarDataIso = (d: Date) => toLocalIsoDate(d);

  const formatarDataBR = (d: Date) =>
    d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

  const getSegundaFeira = (d: Date): Date => {
    const data = new Date(d);
    const day = data.getDay();
    const diff = data.getDate() - day + (day === 0 ? -6 : 1);
    return new Date(data.setDate(diff));
  };

  // Verifica se uma data é Sábado Letivo (ou Reposição) e qual dia da semana equivalente aplica
  const getSaturdayLetivoInfo = (
    dateIso: string
  ): { event: SchoolCalendarEvent; equivalentWeekday: number | null; equivalentWeekdayLabel: string | null } | null => {
    if (!dateIso || !schoolCalendar?.events) return null;
    const dow = getDayOfWeekFromDateStr(dateIso);
    if (dow !== 6) return null;
    const match = schoolCalendar.events.find(
      ev =>
        eventCoversDate(ev, dateIso) &&
        (ev.type === 'sabado_letivo' || ev.type === 'reposicao' || ev.countsAsSchoolDay === true)
    );
    if (!match) return null;
    const eqDay =
      typeof match.equivalentWeekday === 'number' && match.equivalentWeekday >= 1 && match.equivalentWeekday <= 5
        ? match.equivalentWeekday
        : detectEquivalentWeekdayFromText(`${match.title || ''} ${match.notes || ''}`);
    return {
      event: match,
      equivalentWeekday: eqDay,
      equivalentWeekdayLabel: eqDay ? WEEKDAY_NAMES_PT[eqDay] : null,
    };
  };

  // Nota: resolveEffectiveWeekdayForDate centralizado em src/utils/calendarUtils.ts

  // Verifica bloqueios de Feriado / Recesso / Férias exclusivamente no Calendário Letivo central
  const getDayBlockInfo = (
    dateIso: string
  ): { blocked: boolean; badge: string; reason: string; source: 'calendar' | null } => {
    if (schoolCalendar) {
      const matchingEvents = (schoolCalendar.events || []).filter(ev => eventCoversDate(ev, dateIso));
      const positiveEvent = matchingEvents.find(
        ev => ev.type === 'sabado_letivo' || ev.type === 'reposicao' || ev.countsAsSchoolDay === true
      );
      if (positiveEvent) {
        return { blocked: false, badge: '', reason: '', source: null };
      }
      const blockingEvent = matchingEvents.find(
        ev =>
          ev.type === 'feriado' ||
          ev.type === 'recesso' ||
          ev.type === 'ferias' ||
          ev.countsAsSchoolDay === false
      );
      if (blockingEvent) {
        const badge =
          blockingEvent.type === 'feriado'
            ? 'Feriado'
            : blockingEvent.type === 'recesso'
            ? 'Recesso'
            : blockingEvent.type === 'ferias'
            ? 'Férias'
            : 'Sem Aula';
        return {
          blocked: true,
          badge,
          reason: blockingEvent.title || 'Feriado / Recesso do Calendário Escolar',
          source: 'calendar',
        };
      }

      const dateYear = Number(dateIso.slice(0, 4));
      if (schoolCalendar.year === dateYear) {
        const calStatus = getCalendarDayStatus(dateIso, schoolCalendar);
        if (!calStatus.isSchoolDay) {
          return {
            blocked: true,
            badge: 'Recesso / Férias',
            reason: calStatus.reason || 'Dia não letivo no Calendário Oficial',
            source: 'calendar',
          };
        }
      }
    }

    return { blocked: false, badge: '', reason: '', source: null };
  };

  const diasDaSemana = useMemo(() => {
    const segunda = getSegundaFeira(dataReferencia);
    const dias: Date[] = [];
    for (let i = 0; i < 5; i++) {
      const dia = new Date(segunda);
      dia.setDate(segunda.getDate() + i);
      dias.push(dia);
    }
    // Inclui dinamicamente a coluna de Sábado quando houver Sábado Letivo nesta semana
    const sabado = new Date(segunda);
    sabado.setDate(segunda.getDate() + 5);
    if (getSaturdayLetivoInfo(formatarDataIso(sabado))) {
      dias.push(sabado);
    }
    return dias;
  }, [dataReferencia, schoolCalendar]);

  // Mantém a data do Checklist Diário dentro da semana visível ao navegar semanas
  useEffect(() => {
    if (diasDaSemana.length === 0) return;
    const isos = diasDaSemana.map(formatarDataIso);
    if (!isos.includes(checklistDateIso)) {
      const todayIso = formatarDataIso(new Date());
      if (isos.includes(todayIso)) {
        setChecklistDateIso(todayIso);
      } else {
        // Preferir o primeiro dia da semana que possua reservas, ou a segunda-feira
        const firstDayWithBookings = isos.find(iso =>
          baseDeDados.agendamentos.some(a => normalizarDataStr(a.data) === iso)
        );
        setChecklistDateIso(firstDayWithBookings || isos[0]);
      }
    }
  }, [diasDaSemana]);

  const mudarSemana = (direcao: number) => {
    setDataReferencia(prev => {
      const nova = new Date(prev);
      nova.setDate(nova.getDate() + direcao * 7);
      return nova;
    });
  };

  const carregarDadosDoSheets = async (forceRefresh = false) => {
    if (forceRefresh || baseDeDados.agendamentos.length === 0) {
      setSincronizando(true);
    }
    try {
      const resultado = await carregarTabletsSeguro(classes, forceRefresh, effectiveAcademicYear);
      const data = resultado.data;

      if (data) {
        let turmasFinais = data.turmas || [];
        if (turmasFinais.length === 0 && classes.length > 0) {
          turmasFinais = classes.map(c => c.name);
        }

        const agendamentosUnicosMap = new Map<string, AgendamentoTablet>();
        for (const ag of (data.agendamentos || [])) {
          if (!matchesAcademicYear(ag?.anoLetivo, effectiveAcademicYear)) continue;
          const tipo = (ag.equipmentType || 'Tablet').trim();
          const qty = Number(ag.quantity ?? ag.tablets ?? 0);
          const key = ag.id
            ? ag.id
            : [
                (ag.data || '').trim(),
                (ag.aula || '').trim(),
                (ag.professor || '').trim(),
                (ag.turma || '').trim(),
                tipo.toLowerCase(),
                qty,
              ].join('::');
          if (!agendamentosUnicosMap.has(key)) {
            agendamentosUnicosMap.set(key, {
              ...ag,
              equipmentType: tipo,
              quantity: qty,
              tablets: qty,
            });
          }
        }

        const agendamentosLimpos = Array.from(agendamentosUnicosMap.values());
        const equips: EquipmentItem[] =
          Array.isArray(data.equipamentos) && data.equipamentos.length > 0
            ? data.equipamentos
            : createDefaultEquipmentList(data.maxTablets || DEFAULT_TABLETS_COUNT);

        const novoDb: TabletsDatabase = {
          agendamentos: agendamentosLimpos,
          horarios:
            data.horarios && data.horarios.length > 0 ? data.horarios : baseDeDados.horarios,
          professores: data.professores || [],
          turmas: turmasFinais,
          feriados: data.feriados || [],
          equipamentos: equips,
          maxTablets: data.maxTablets,
          gradeEquipamentoMap:
            data.gradeEquipamentoMap && typeof data.gradeEquipamentoMap === 'object'
              ? data.gradeEquipamentoMap
              : (baseDeDados.gradeEquipamentoMap || {}),
        };

        setBaseDeDados(novoDb);
      }
    } catch (err: any) {
      console.warn('Erro ao sincronizar equipamentos:', err?.message);
    } finally {
      setSincronizando(false);
    }
  };

  useEffect(() => {
    carregarDadosDoSheets(false);
    const handleAutoSync = (ev: Event) => {
      const scope = (ev as CustomEvent)?.detail?.scope;
      if (scope === 'attendance') return;
      if (scope === 'timetable') {
        syncTimetableAndStudents();
        return;
      }
      carregarDadosDoSheets(false);
      syncTimetableAndStudents();
    };
    window.addEventListener('sigaescola-data-synced', handleAutoSync);
    return () => window.removeEventListener('sigaescola-data-synced', handleAutoSync);
  }, [effectiveSchoolId, effectiveAcademicYear]);

  // Lista de Equipamentos Consolidada
  const equipmentList = useMemo<EquipmentItem[]>(() => {
    if (Array.isArray(baseDeDados.equipamentos) && baseDeDados.equipamentos.length > 0) {
      return baseDeDados.equipamentos;
    }
    return createDefaultEquipmentList(baseDeDados.maxTablets || DEFAULT_TABLETS_COUNT);
  }, [baseDeDados.equipamentos, baseDeDados.maxTablets]);

  // Tipos de Equipamento Cadastrados na Escola
  const equipmentTypes = useMemo<string[]>(() => {
    const types = new Set<string>();
    equipmentList.forEach(eq => {
      if (eq.tipo && eq.tipo.trim()) types.add(eq.tipo.trim());
    });
    if (types.size === 0) types.add('Tablet');
    return Array.from(types).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [equipmentList]);

  useEffect(() => {
    if (!equipmentTypes.includes(selectedEquipmentType)) {
      setSelectedEquipmentType(equipmentTypes[0] || 'Tablet');
    }
  }, [equipmentTypes, selectedEquipmentType]);

  // Estrutura de horários lida diretamente da Grade & Calendário central (com fallback padrão se vazio)
  const effectiveHorarios = useMemo<string[]>(() => {
    const periods = timetableWorkspace?.periods;
    if (Array.isArray(periods) && periods.length > 0) {
      return periods.map(p => {
        const label = (p.label || (p.number ? `${p.number}ª Aula` : p.id || '')).trim();
        if (p.start && p.end) {
          return `${label} - (${p.start} às ${p.end})`;
        }
        return label;
      }).filter(Boolean);
    }
    return DEFAULT_WEEKLY_HORARIOS;
  }, [timetableWorkspace?.periods]);

  // Resumo por Tipo e por Condição (1. Em Uso, 2. Quebrado, 3. Em manutenção)
  const inventoryStats = useMemo(() => {
    const byCondition = { em_uso: 0, quebrado: 0, em_manutencao: 0 };
    const byType = new Map<
      string,
      { total: number; em_uso: number; quebrado: number; em_manutencao: number }
    >();

    for (const eq of equipmentList) {
      const cond: EquipmentCondition =
        eq.condicao === 'quebrado' || eq.condicao === 'em_manutencao' ? eq.condicao : 'em_uso';
      byCondition[cond] += 1;

      const t = (eq.tipo || 'Tablet').trim();
      const entry = byType.get(t) || { total: 0, em_uso: 0, quebrado: 0, em_manutencao: 0 };
      entry.total += 1;
      entry[cond] += 1;
      byType.set(t, entry);
    }

    return {
      total: equipmentList.length,
      byCondition,
      byType,
    };
  }, [equipmentList]);

  const getActiveCapacityForType = (tipo: string): number => {
    const norm = (tipo || 'Tablet').trim().toLowerCase();
    return equipmentList.filter(
      e => (e.tipo || 'Tablet').trim().toLowerCase() === norm && e.condicao === 'em_uso'
    ).length;
  };

  const activeCapacitySelectedType = getActiveCapacityForType(selectedEquipmentType);

  // Estudantes ativos matriculados na escola (exclui transferidos)
  const activeStudentList = useMemo<Student[]>(() => {
    const source = Array.isArray(students) && students.length > 0 ? students : localStudents;
    return source.filter(s => s.status !== 'transferido');
  }, [students, localStudents]);

  // Tipos de equipamentos da categoria notebook/computador cadastrados na escola
  const notebookEquipmentTypes = useMemo<string[]>(() => {
    return equipmentTypes
      .filter(t => isComputerEquipmentType(t))
      .sort((a, b) => {
        const capA = getActiveCapacityForType(a) > 0 ? 1 : 0;
        const capB = getActiveCapacityForType(b) > 0 ? 1 : 0;
        if (capA !== capB) return capB - capA;
        return a.localeCompare(b, 'pt-BR');
      });
  }, [equipmentTypes, equipmentList]);

  // Extrai do modelo de Grade Horária (TimetableWorkspace com fallback para teacherSchedules)
  // todos os dias e aulas que utilizam notebook / plataformas digitais
  const effectiveNotebookSchedules = useMemo<TeacherScheduleSlot[]>(() => {
    const rawSlots: TeacherScheduleSlot[] = [];

    if (timetableWorkspace && Array.isArray(timetableWorkspace.cells) && timetableWorkspace.cells.length > 0) {
      const criteria = getActiveCriteria(timetableWorkspace);
      const targetYear = timetableWorkspace.activeYear || criteria.year || getActiveAcademicYear();
      const gradeCurriculum = (timetableWorkspace.gradeCurriculum || []).filter(gc =>
        matchesAcademicYear(gc.anoLetivo, targetYear)
      );
      for (const cell of timetableWorkspace.cells) {
        if (cell.fixedLabel) continue;
        const matchedCurriculum = gradeCurriculum.find(gc => {
          if (normalizeText(gc.componenteCurricular || gc.discipline) !== normalizeText(cell.discipline || '')) return false;
          const clsSeries = extractGradeSeriesFromClass({ id: cell.classId, name: cell.className, grade: '' });
          return normalizeGradeSeriesMatchKey(gc.gradeSeries) === normalizeGradeSeriesMatchKey(clsSeries);
        });
        const configuredEqType = cell.equipmentType || matchedCurriculum?.equipmentType || undefined;
        const usesEqFromMatrix = Boolean(matchedCurriculum?.usesEquipment || configuredEqType);

        const usesNotebook =
          usesEqFromMatrix ||
          cell.category === 'note' ||
          cell.hasPlatform === true ||
          isNoteDiscipline(cell.discipline, criteria) ||
          hasPlatformKeyword(cell.discipline, criteria);
        if (!usesNotebook) continue;

        rawSlots.push({
          id: cell.id || `tt-${cell.dayOfWeek}-${cell.periodId}-${cell.classId}`,
          schoolId: timetableWorkspace.schoolId,
          teacherName: cell.teacherName || 'Docente da Grade',
          classId: cell.classId,
          className: cell.className,
          dayOfWeek: cell.dayOfWeek,
          periodId: cell.periodId,
          periodName: cell.periodLabel || (cell.periodNumber ? `${cell.periodNumber}ª Aula` : cell.periodId),
          subject: cell.discipline || 'Uso de Notebook',
          hasPlatform: true,
          platformName: configuredEqType
            ? `${cell.discipline || 'Uso de Notebook'} (${configuredEqType})`
            : cell.platformName || cell.discipline || 'Notebook / Plataforma',
          equipmentType: configuredEqType,
        });
      }
    } else if (Array.isArray(teacherSchedules) && teacherSchedules.length > 0) {
      for (const slot of teacherSchedules) {
        if (!slot.hasPlatform && !slot.equipmentType) continue;
        rawSlots.push(slot);
      }
    }

    // Deduplica por (dia da semana, aula, turma) para nunca contabilizar a mesma turma 2x na mesma aula
    const dedup = new Map<string, TeacherScheduleSlot>();
    for (const slot of rawSlots) {
      const periodKey = normalizePeriodForMatch(slot.periodName || slot.periodId);
      const classKey = normalizeClassKeyLocal(slot.className || slot.classId);
      if (!periodKey || !classKey) continue;
      const key = `${slot.dayOfWeek}|${periodKey}|${classKey}`;
      if (!dedup.has(key)) {
        dedup.set(key, slot);
      }
    }
    return Array.from(dedup.values());
  }, [timetableWorkspace, teacherSchedules]);

  // Contabiliza a quantidade de estudantes ativos matriculados em uma turma da Grade Horária
  const getStudentCountForClass = (classId?: string, className?: string): number => {
    const matchedCls = classes.find(
      c =>
        isStudentInClass({ classId, className }, c) ||
        (classId && normalizeClassKeyLocal(c.id) === normalizeClassKeyLocal(classId)) ||
        (className && normalizeClassKeyLocal(c.name) === normalizeClassKeyLocal(className))
    );

    if (matchedCls) {
      const activeCount = activeStudentList.filter(s => isStudentInClass(s, matchedCls)).length;
      if (activeCount > 0) return activeCount;
      if (typeof matchedCls.totalStudents === 'number' && matchedCls.totalStudents > 0) {
        return matchedCls.totalStudents;
      }
    }

    const fallbackTarget = { id: classId || className || '', name: className || classId || '' };
    if (fallbackTarget.id || fallbackTarget.name) {
      const directCount = activeStudentList.filter(s => isStudentInClass(s, fallbackTarget)).length;
      if (directCount > 0) return directCount;
    }

    return 0;
  };

  // Detecta se a disciplina/plataforma da Grade Horária cita explicitamente um modelo cadastrado (ex: Chromebook, Samsung)
  const detectExplicitNotebookTypeFromText = (text?: string): string | null => {
    const normText = normalizeTextSimple(text);
    if (!normText || notebookEquipmentTypes.length === 0) return null;

    // 1. Correspondência pelo nome completo do tipo cadastrado
    for (const typeName of notebookEquipmentTypes) {
      const normType = normalizeTextSimple(typeName);
      if (normType && normText.includes(normType)) return typeName;
    }

    // 2. Correspondência por palavra distintiva (ex: "samsung" -> "Notebook Samsung", "chromebook" -> "Chromebook")
    const genericWords = new Set(['notebook', 'computador', 'laptop', 'desktop', 'carrinho', 'pc', 'de', 'da', 'do']);
    for (const typeName of notebookEquipmentTypes) {
      const tokens = normalizeTextSimple(typeName)
        .split(/\s+/)
        .filter(tok => tok.length >= 3 && !genericWords.has(tok));
      if (tokens.some(tok => normText.includes(tok))) {
        return typeName;
      }
    }
    return null;
  };

  // Aloca os slots de notebook da Grade Horária para um (dia, aula) nos equipamentos notebook cadastrados
  const getNotebookAllocationsForSlot = (dateIso: string, aulaLabel: string): NotebookGradeAllocation[] => {
    if (!dateIso || !aulaLabel || effectiveNotebookSchedules.length === 0) return [];
    const { dayOfWeek } = resolveEffectiveWeekdayForDate(dateIso, schoolCalendar);
    if (dayOfWeek < 0) return [];

    const periodNorm = normalizePeriodForMatch(aulaLabel);
    const matchingSlots = effectiveNotebookSchedules
      .filter(
        slot =>
          slot.dayOfWeek === dayOfWeek &&
          isSamePeriodLabel(slot.periodName || slot.periodId, aulaLabel)
      )
      .sort((a, b) => (a.className || a.classId || '').localeCompare(b.className || b.classId || '', 'pt-BR'));

    if (matchingSlots.length === 0) return [];

    const gradeMap = baseDeDados.gradeEquipamentoMap || {};
    const remainingByType = new Map<string, number>();
    const assignedClassesByType = new Map<string, number>();

    for (const t of notebookEquipmentTypes) {
      remainingByType.set(t, getActiveCapacityForType(t));
      assignedClassesByType.set(t, 0);
    }

    const activeNotebookTypes = notebookEquipmentTypes.filter(t => getActiveCapacityForType(t) > 0);
    const candidatePool = activeNotebookTypes.length > 0 ? activeNotebookTypes : notebookEquipmentTypes;

    const draft = matchingSlots.map(slot => {
      const classLabel = slot.className || slot.classId || 'Turma';
      const slotKey = `${dayOfWeek}|${periodNorm}|${normalizeClassKeyLocal(slot.className || slot.classId)}`;
      const studentCount = getStudentCountForClass(slot.classId, slot.className);
      const savedType = gradeMap[slotKey];
      const matchedSavedType = savedType
        ? notebookEquipmentTypes.find(t => t.toLowerCase() === savedType.toLowerCase()) || null
        : null;
      const matchedCurriculumType =
        !matchedSavedType && slot.equipmentType
          ? notebookEquipmentTypes.find(t => t.toLowerCase() === slot.equipmentType!.toLowerCase()) ||
            detectExplicitNotebookTypeFromText(slot.equipmentType)
          : null;
      const detectedFromText =
        !matchedSavedType && !matchedCurriculumType
          ? detectExplicitNotebookTypeFromText(`${slot.platformName || ''} ${slot.subject || ''}`)
          : null;

      return {
        slot,
        slotKey,
        className: classLabel,
        teacherName: slot.teacherName || 'Docente da Grade',
        discipline: slot.platformName || slot.subject || 'Uso de Notebook',
        studentCount,
        explicitType: matchedSavedType || matchedCurriculumType || detectedFromText,
        isExplicitOverride: Boolean(matchedSavedType),
      };
    });

    const results: NotebookGradeAllocation[] = new Array(draft.length);

    // Passo 1: aplica primeiro atribuições explícitas (definidas pela Gestão ou nomeadas na Grade)
    draft.forEach((item, idx) => {
      if (item.explicitType) {
        const prevRem = remainingByType.get(item.explicitType) ?? 0;
        remainingByType.set(item.explicitType, prevRem - item.studentCount);
        assignedClassesByType.set(item.explicitType, (assignedClassesByType.get(item.explicitType) || 0) + 1);
        results[idx] = {
          slot: item.slot,
          slotKey: item.slotKey,
          className: item.className,
          teacherName: item.teacherName,
          discipline: item.discipline,
          studentCount: item.studentCount,
          assignedEquipmentType: item.explicitType,
          isExplicitOverride: item.isExplicitOverride,
        };
      }
    });

    // Passo 2: distribui automaticamente os demais slots entre os modelos de notebook em uso cadastrados
    draft.forEach((item, idx) => {
      if (results[idx]) return;
      let chosenType: string | null = null;

      if (candidatePool.length > 0) {
        const unusedTypes = candidatePool.filter(t => (assignedClassesByType.get(t) || 0) === 0);
        if (unusedTypes.length > 0) {
          const fitting = unusedTypes.find(t => (remainingByType.get(t) ?? 0) >= item.studentCount);
          chosenType =
            fitting ||
            [...unusedTypes].sort((a, b) => (remainingByType.get(b) ?? 0) - (remainingByType.get(a) ?? 0))[0];
        } else {
          chosenType = [...candidatePool].sort(
            (a, b) => (remainingByType.get(b) ?? 0) - (remainingByType.get(a) ?? 0)
          )[0];
        }
      }

      if (chosenType) {
        const prevRem = remainingByType.get(chosenType) ?? 0;
        remainingByType.set(chosenType, prevRem - item.studentCount);
        assignedClassesByType.set(chosenType, (assignedClassesByType.get(chosenType) || 0) + 1);
      }

      results[idx] = {
        slot: item.slot,
        slotKey: item.slotKey,
        className: item.className,
        teacherName: item.teacherName,
        discipline: item.discipline,
        studentCount: item.studentCount,
        assignedEquipmentType: chosenType,
        isExplicitOverride: false,
      };
    });

    return results;
  };

  // Retorna o total de unidades consumidas automaticamente pela Grade Horária para um (dia, aula, tipo)
  const getGradeUsageForSlotAndType = (
    dataIso: string,
    aula: string,
    tipo: string
  ): { allocations: NotebookGradeAllocation[]; totalStudents: number } => {
    if (!isComputerEquipmentType(tipo)) {
      return { allocations: [], totalStudents: 0 };
    }
    const normType = (tipo || '').trim().toLowerCase();
    const allAllocations = getNotebookAllocationsForSlot(dataIso, aula);
    const matching = allAllocations.filter(
      al => (al.assignedEquipmentType || '').trim().toLowerCase() === normType
    );
    const totalStudents = matching.reduce((acc, cur) => acc + cur.studentCount, 0);
    return { allocations: matching, totalStudents };
  };

  const getBookingsForSlotAndType = (dataIso: string, aula: string, tipo: string) => {
    const normType = (tipo || 'Tablet').trim().toLowerCase();
    return baseDeDados.agendamentos.filter(a => {
      if (normalizarDataStr(a.data) !== dataIso) return false;
      const storedAula = String(a.aula || '').trim();
      if (storedAula !== aula && !isSamePeriodLabel(storedAula, aula)) return false;
      const agType = (a.equipmentType || 'Tablet').trim().toLowerCase();
      return agType === normType;
    });
  };

  const getAvailableForSlotAndType = (dataIso: string, aula: string, tipo: string): number => {
    const cap = getActiveCapacityForType(tipo);
    const bookings = getBookingsForSlotAndType(dataIso, aula, tipo);
    const manualUsed = bookings.reduce((acc, cur) => acc + (cur.quantity ?? cur.tablets ?? 0), 0);
    const gradeUsed = getGradeUsageForSlotAndType(dataIso, aula, tipo).totalStudents;
    return Math.max(0, cap - gradeUsed - manualUsed);
  };

  const handleAssignGradeSlotEquipment = async (slotKey: string, nextEquipmentType: string) => {
    if (!canManageEquipment) return;
    const nextMap: Record<string, string> = {
      ...(baseDeDados.gradeEquipamentoMap || {}),
      [slotKey]: nextEquipmentType,
    };
    const updatedDb: TabletsDatabase = {
      ...baseDeDados,
      gradeEquipamentoMap: nextMap,
    };
    setBaseDeDados(updatedDb);
    try {
      await salvarReservaTabletsSeguro(
        {
          action: 'salvar_config_tablets',
          gradeEquipamentoMap: nextMap,
        },
        updatedDb,
        effectiveAcademicYear
      );
      setMensagem({
        texto: `✅ Modelo "${nextEquipmentType}" vinculado à aula da Grade Horária com recálculo automático da disponibilidade.`,
        tipo: 'sucesso',
      });
      setTimeout(() => setMensagem({ texto: '', tipo: '' }), 4000);
    } catch (err: any) {
      setMensagem({
        texto: 'Erro ao salvar vínculo do equipamento na Grade Horária: ' + (err?.message || ''),
        tipo: 'erro',
      });
    }
  };

  const listaProfessores = useMemo(() => {
    const doSheets = baseDeDados.professores.map(p =>
      typeof p === 'object' && p !== null ? (p as any).nome : String(p)
    );
    let dosUsuarios: string[] = [];
    try {
      const users = storageService.getUsers();
      dosUsuarios = users.map(u => u.name);
    } catch {}

    const dasTurmas: string[] = [];
    classes.forEach(c => {
      if ((c as any).tutor) dasTurmas.push((c as any).tutor);
    });

    if (currentUser?.name && !doSheets.includes(currentUser.name)) {
      doSheets.push(currentUser.name);
    }

    return Array.from(new Set([...doSheets, ...dosUsuarios, ...dasTurmas]))
      .map(s => (s || '').trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [baseDeDados.professores, classes, currentUser]);

  // Turmas lidas exclusivamente do cadastro central de Turmas do ano letivo ativo
  const listaTurmas = useMemo(() => {
    return Array.from(
      new Set<string>(classes.map(c => (c.name || '').trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [classes]);

  // A dedução automática da Grade Horária aplica-se apenas a notebooks/computadores (Chromebooks, Samsung, etc.)
  const selectedTypeUsesPlatformLock = useMemo(
    () => isComputerEquipmentType(selectedEquipmentType),
    [selectedEquipmentType]
  );

  const formTypeUsesPlatformLock = useMemo(
    () => isComputerEquipmentType(formAgendar.equipmentType),
    [formAgendar.equipmentType]
  );

  // Alocações da Grade Horária para o horário aberto no Modal (somente para notebooks/computadores)
  const modalAllNotebookAllocations = useMemo(() => {
    if (!modalContext || !formTypeUsesPlatformLock) return [];
    return getNotebookAllocationsForSlot(modalContext.dataIso, modalContext.aula);
  }, [
    modalContext,
    formTypeUsesPlatformLock,
    effectiveNotebookSchedules,
    equipmentList,
    activeStudentList,
    classes,
    baseDeDados.gradeEquipamentoMap,
  ]);

  const modalGradeUsageForSelectedType = useMemo(() => {
    if (!modalContext || !formTypeUsesPlatformLock) {
      return { allocations: [] as NotebookGradeAllocation[], totalStudents: 0 };
    }
    return getGradeUsageForSlotAndType(
      modalContext.dataIso,
      modalContext.aula,
      formAgendar.equipmentType
    );
  }, [
    modalContext,
    formTypeUsesPlatformLock,
    formAgendar.equipmentType,
    effectiveNotebookSchedules,
    equipmentList,
    activeStudentList,
    classes,
    baseDeDados.gradeEquipamentoMap,
  ]);

  // Evita duplicidade caso a MESMA turma tente agendar novamente o MESMO modelo já reservado automaticamente na Grade
  const activeDuplicateGradeAllocation = useMemo(() => {
    if (!modalContext || !formTypeUsesPlatformLock || !formAgendar.turma) return null;
    const targetClassNorm = normalizeClassKeyLocal(formAgendar.turma);
    return (
      modalGradeUsageForSelectedType.allocations.find(al => {
        const alClassNorm = normalizeClassKeyLocal(al.className);
        const alIdNorm = normalizeClassKeyLocal(al.slot.classId);
        return (
          alClassNorm === targetClassNorm ||
          alIdNorm === targetClassNorm ||
          (alClassNorm && targetClassNorm && (alClassNorm.includes(targetClassNorm) || targetClassNorm.includes(alClassNorm)))
        );
      }) || null
    );
  }, [modalContext, formTypeUsesPlatformLock, formAgendar.turma, modalGradeUsageForSelectedType]);

  const modalSlotBookings = useMemo(() => {
    if (!modalContext) return [];
    return getBookingsForSlotAndType(
      modalContext.dataIso,
      modalContext.aula,
      formAgendar.equipmentType
    );
  }, [modalContext, formAgendar.equipmentType, baseDeDados.agendamentos]);

  const modalManualUsedQty = useMemo(() => {
    return modalSlotBookings.reduce((acc, cur) => acc + (cur.quantity ?? cur.tablets ?? 0), 0);
  }, [modalSlotBookings]);

  const modalInventoryStatsForSelectedType = useMemo(() => {
    const st = inventoryStats.byType.get(formAgendar.equipmentType);
    const total = st?.total ?? getActiveCapacityForType(formAgendar.equipmentType);
    const emUso = st?.em_uso ?? getActiveCapacityForType(formAgendar.equipmentType);
    const manutencaoIndisp = (st?.em_manutencao ?? 0) + (st?.quebrado ?? 0);
    return { total, emUso, manutencaoIndisp };
  }, [inventoryStats, formAgendar.equipmentType]);

  const modalAvailableQty = useMemo(() => {
    if (!modalContext) return 0;
    return getAvailableForSlotAndType(
      modalContext.dataIso,
      modalContext.aula,
      formAgendar.equipmentType
    );
  }, [
    modalContext,
    formAgendar.equipmentType,
    baseDeDados.agendamentos,
    baseDeDados.gradeEquipamentoMap,
    equipmentList,
    effectiveNotebookSchedules,
    activeStudentList,
    classes,
    schoolCalendar,
  ]);

  const isOverbookingRequested = useMemo(() => {
    const reqQty = Number(formAgendar.quantity) || 0;
    return modalAvailableQty <= 0 || reqQty > modalAvailableQty;
  }, [formAgendar.quantity, modalAvailableQty]);

  // Busca automaticamente na Grade Horária qual turma o docente leciona nesta data e aula (respeitando Sábados Letivos)
  const findTeacherClassForSlot = (
    teacherName: string,
    dateIso: string,
    aulaLabel: string
  ): {
    turma: string;
    discipline?: string;
    isSaturdayLetivo: boolean;
    equivalentWeekdayLabel?: string;
  } | null => {
    if (!teacherName || !dateIso || !aulaLabel) return null;
    const { dayOfWeek, isSaturdayLetivo, equivalentWeekdayLabel } =
      resolveEffectiveWeekdayForDate(dateIso, schoolCalendar);
    if (dayOfWeek <= 0) return null;

    const targetNorm = normalizeTextSimple(teacherName);
    const targetShort = normalizeTextSimple(formatarPrimeiroEUltimoNome(teacherName));

    const isSameTeacher = (candidate?: string): boolean => {
      if (!candidate) return false;
      const candNorm = normalizeTextSimple(candidate);
      if (candNorm === targetNorm) return true;
      const candShort = normalizeTextSimple(formatarPrimeiroEUltimoNome(candidate));
      return Boolean(candShort && targetShort && candShort === targetShort);
    };

    const resolveTurmaInList = (className?: string, classId?: string): string => {
      const candidates = [className, classId].filter(Boolean) as string[];
      for (const raw of candidates) {
        const rawNorm = normalizeClassKeyLocal(raw);
        const exact = listaTurmas.find(t => normalizeClassKeyLocal(t) === rawNorm);
        if (exact) return exact;
      }
      const clsById = classes.find(
        c =>
          (classId && normalizeClassKeyLocal(c.id) === normalizeClassKeyLocal(classId)) ||
          (className && normalizeClassKeyLocal(c.name) === normalizeClassKeyLocal(className))
      );
      if (clsById) {
        const found = listaTurmas.find(t => normalizeClassKeyLocal(t) === normalizeClassKeyLocal(clsById.name));
        return found || clsById.name;
      }
      return (className || classId || '').trim();
    };

    // 1. Procura na Grade Horária Principal (TimetableWorkspace)
    if (timetableWorkspace && Array.isArray(timetableWorkspace.cells) && timetableWorkspace.cells.length > 0) {
      const matchedCell = timetableWorkspace.cells.find(
        cell =>
          !cell.fixedLabel &&
          cell.dayOfWeek === dayOfWeek &&
          isSamePeriodLabel(cell.periodLabel || (cell.periodNumber ? `${cell.periodNumber}ª Aula` : cell.periodId), aulaLabel) &&
          isSameTeacher(cell.teacherName)
      );
      if (matchedCell) {
        const turmaResolvida = resolveTurmaInList(matchedCell.className, matchedCell.classId);
        if (turmaResolvida) {
          return {
            turma: turmaResolvida,
            discipline: matchedCell.discipline,
            isSaturdayLetivo,
            equivalentWeekdayLabel: equivalentWeekdayLabel || undefined,
          };
        }
      }
    }

    // 2. Fallback para teacherSchedules individuais
    if (Array.isArray(teacherSchedules) && teacherSchedules.length > 0) {
      const matchedSlot = teacherSchedules.find(
        slot =>
          slot.dayOfWeek === dayOfWeek &&
          isSamePeriodLabel(slot.periodName || slot.periodId, aulaLabel) &&
          isSameTeacher(slot.teacherName)
      );
      if (matchedSlot) {
        const turmaResolvida = resolveTurmaInList(matchedSlot.className, matchedSlot.classId);
        if (turmaResolvida) {
          return {
            turma: turmaResolvida,
            discipline: matchedSlot.subject || matchedSlot.platformName,
            isSaturdayLetivo,
            equivalentWeekdayLabel: equivalentWeekdayLabel || undefined,
          };
        }
      }
    }

    return null;
  };

  // Abre Modal de Agendamento/Cancelamento
  const abrirModal = (dataIso: string, dataBr: string, aula: string) => {
    const blockInfo = getDayBlockInfo(dataIso);
    if (blockInfo.blocked) {
      setMensagem({
        texto: `⛔ Agendamento bloqueado em ${dataBr}: ${blockInfo.badge} — ${blockInfo.reason}.`,
        tipo: 'erro',
      });
      setTimeout(() => setMensagem({ texto: '', tipo: '' }), 4500);
      return;
    }

    setModalContext({ dataIso, dataBr, aula });

    const disponiveis = getAvailableForSlotAndType(dataIso, aula, selectedEquipmentType);
    const agendadosTodosTipos = baseDeDados.agendamentos.filter(a => {
      if (normalizarDataStr(a.data) !== dataIso) return false;
      const storedAula = String(a.aula || '').trim();
      return storedAula === aula || isSamePeriodLabel(storedAula, aula);
    });

    const permitidasParaCancelar = isAdmin
      ? agendadosTodosTipos
      : agendadosTodosTipos.filter(isMinhaReserva);

    if (disponiveis > 0) {
      setOperacao('agendar');
    } else if (permitidasParaCancelar.length > 0) {
      setOperacao('cancelar');
    } else {
      setOperacao('agendar');
    }

    const defaultProf = currentUser?.name || '';
    const autoTurmaMatch = findTeacherClassForSlot(defaultProf, dataIso, aula);
    setAutoFilledTurmaInfo(autoTurmaMatch);

    setModoAdminOutroUsuario(false);
    setProfessorCustomizado('');
    setFormAgendar({
      equipmentType: selectedEquipmentType,
      quantity: disponiveis > 0 ? Math.min(17, disponiveis) : 1,
      professor: defaultProf,
      turma: autoTurmaMatch?.turma || '',
    });

    if (permitidasParaCancelar.length > 0) {
      setReservaSelecionadaParaCancelar(JSON.stringify(permitidasParaCancelar[0]));
    } else {
      setReservaSelecionadaParaCancelar('');
    }

    setModalAberto(true);
  };

  const fecharModal = () => {
    setModalAberto(false);
    setModalContext(null);
    setModoAdminOutroUsuario(false);
    setProfessorCustomizado('');
    setAutoFilledTurmaInfo(null);
  };

  // Submit: Agendar Equipamento (com bloqueio anti-overbooking e respeito ao Calendário)
  const handleAgendar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) {
      setMensagem({
        texto: `Ano Letivo ${effectiveAcademicYear} arquivado (somente consulta). Altere para um ano ativo para agendar.`,
        tipo: 'erro',
      });
      return;
    }
    if (!modalContext) return;

    const blockInfo = getDayBlockInfo(modalContext.dataIso);
    if (blockInfo.blocked) {
      setMensagem({
        texto: `⛔ Não é possível agendar em ${modalContext.dataBr}: ${blockInfo.badge} (${blockInfo.reason}).`,
        tipo: 'erro',
      });
      return;
    }

    const professorFinal =
      modoAdminOutroUsuario && formAgendar.professor === '__OUTRO__'
        ? professorCustomizado.trim()
        : formAgendar.professor.trim();

    if (!professorFinal) {
      setMensagem({ texto: 'Por favor, selecione ou informe o nome do(a) professor(a).', tipo: 'erro' });
      return;
    }

    if (!formAgendar.turma) {
      setMensagem({ texto: 'Por favor, selecione uma turma.', tipo: 'erro' });
      return;
    }

    // Evita reserva duplicada para a mesma turma que já possui uso automático deste mesmo equipamento na Grade Horária
    if (activeDuplicateGradeAllocation) {
      setMensagem({
        texto: `A turma ${formAgendar.turma} já possui ${activeDuplicateGradeAllocation.studentCount} unidade(s) de ${formAgendar.equipmentType} reservada(s) automaticamente pela Grade Horária (${activeDuplicateGradeAllocation.discipline}) nesta aula.`,
        tipo: 'erro',
      });
      return;
    }

    const disponiveisTipo = getAvailableForSlotAndType(
      modalContext.dataIso,
      modalContext.aula,
      formAgendar.equipmentType
    );
    const qtySolicitada = Math.max(1, Number(formAgendar.quantity) || 1);
    const reservasExistentes = getBookingsForSlotAndType(
      modalContext.dataIso,
      modalContext.aula,
      formAgendar.equipmentType
    );

    if (disponiveisTipo <= 0 || qtySolicitada > disponiveisTipo) {
      const quemReservou = reservasExistentes
        .map(r => `${formatarPrimeiroEUltimoNome(r.professor)} (${r.turma}: ${r.quantity ?? r.tablets} un.)`)
        .join(', ');
      setMensagem({
        texto: `⛔ Bloqueio anti-overbooking: você solicitou ${qtySolicitada} un. de "${formAgendar.equipmentType}", mas há apenas ${disponiveisTipo} livre(s) neste horário.${
          quemReservou ? ` Reservado por: ${quemReservou}.` : ''
        }`,
        tipo: 'erro',
      });
      return;
    }

    const bookingId = `ag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const anoReserva = effectiveAcademicYear;

    setEnviandoOperacao(true);
    const payload = {
      action: 'agendar',
      id: bookingId,
      data: modalContext.dataIso,
      aula: modalContext.aula,
      professor: professorFinal,
      turma: formAgendar.turma,
      equipmentType: formAgendar.equipmentType,
      quantity: qtySolicitada,
      tablets: qtySolicitada,
      checkoutStatus: 'aguardando_retirada' as EquipmentCheckoutStatus,
      anoLetivo: anoReserva,
    };

    try {
      const res = await salvarReservaTabletsSeguro(payload, undefined, effectiveAcademicYear);
      if (!res.ok) {
        setMensagem({ texto: 'Erro ao registrar reserva: ' + (res.msg || 'Verifique os dados.'), tipo: 'erro' });
      } else {
        setSelectedEquipmentType(formAgendar.equipmentType);
        setChecklistDateIso(modalContext.dataIso);
        setMensagem({
          texto: `✅ Agendamento de ${qtySolicitada}x ${formAgendar.equipmentType} confirmado para ${formAgendar.turma}!`,
          tipo: 'sucesso',
        });
        fecharModal();

        const novaReserva: AgendamentoTablet = {
          id: bookingId,
          data: modalContext.dataIso,
          aula: modalContext.aula,
          professor: professorFinal,
          turma: formAgendar.turma,
          equipmentType: formAgendar.equipmentType,
          quantity: qtySolicitada,
          tablets: qtySolicitada,
          checkoutStatus: 'aguardando_retirada',
          anoLetivo: anoReserva,
        };
        setBaseDeDados(prev => {
          const atualizados = [novaReserva, ...prev.agendamentos];
          const novoDb = { ...prev, agendamentos: atualizados };
          salvarCacheTablets(novoDb, effectiveSchoolId, effectiveAcademicYear);
          return novoDb;
        });

        setTimeout(() => setMensagem({ texto: '', tipo: '' }), 5000);
        carregarDadosDoSheets();

        publishSchoolNotification({
          schoolId: effectiveSchoolId,
          category: 'equipamentos',
          priority: 'baixa',
          title: `Reserva de equipamento: ${qtySolicitada}x ${formAgendar.equipmentType} (${formAgendar.turma})`,
          message: `${professorFinal} agendou para ${modalContext.dataIso.split('-').reverse().join('/')} · ${modalContext.aula}.`,
          createdBy: professorFinal,
          targetRoles: [...GESTAO_ADMIN_ROLES],
          excludeActorName: professorFinal,
          actionModule: 'tablets',
          actionLabel: 'Ver Grade',
          referenceId: bookingId,
        });
      }
    } catch (err: any) {
      setMensagem({ texto: 'Erro de comunicação ao salvar a reserva: ' + err.message, tipo: 'erro' });
    } finally {
      setEnviandoOperacao(false);
    }
  };

  // Submit: Cancelar Agendamento
  const handleCancelar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) {
      setMensagem({
        texto: `Ano Letivo ${effectiveAcademicYear} arquivado (somente consulta).`,
        tipo: 'erro',
      });
      return;
    }
    if (!reservaSelecionadaParaCancelar) {
      setMensagem({ texto: 'Selecione o agendamento a cancelar.', tipo: 'erro' });
      return;
    }

    setEnviandoOperacao(true);
    try {
      const reservaObj: AgendamentoTablet = JSON.parse(reservaSelecionadaParaCancelar);

      if (!isAdmin && !isMinhaReserva(reservaObj)) {
        setMensagem({
          texto: '❌ Permissão restrita: apenas o Administrador pode cancelar reservas de outros professores.',
          tipo: 'erro',
        });
        return;
      }

      const payload = {
        action: 'cancelar',
        id: reservaObj.id,
        data: reservaObj.data,
        aula: reservaObj.aula,
        professor: reservaObj.professor,
        turma: reservaObj.turma,
        equipmentType: reservaObj.equipmentType || 'Tablet',
      };

      const res = await salvarReservaTabletsSeguro(payload, undefined, effectiveAcademicYear);
      if (!res.ok) {
        setMensagem({ texto: 'Erro ao cancelar: ' + (res.msg || 'Não foi possível concluir o cancelamento.'), tipo: 'erro' });
      } else {
        setMensagem({
          texto: `✅ Agendamento de ${reservaObj.professor} (${reservaObj.turma}) cancelado com sucesso!`,
          tipo: 'sucesso',
        });
        fecharModal();

        setBaseDeDados(prev => {
          const filtrados = prev.agendamentos.filter(a => {
            if (reservaObj.id && a.id) return a.id !== reservaObj.id;
            return !(
              normalizarDataStr(a.data) === normalizarDataStr(reservaObj.data) &&
              a.aula === reservaObj.aula &&
              a.professor === reservaObj.professor &&
              a.turma === reservaObj.turma &&
              (a.equipmentType || 'Tablet').toLowerCase() ===
                (reservaObj.equipmentType || 'Tablet').toLowerCase()
            );
          });
          const novoDb = { ...prev, agendamentos: filtrados };
          salvarCacheTablets(novoDb, effectiveSchoolId, effectiveAcademicYear);
          return novoDb;
        });

        setTimeout(() => setMensagem({ texto: '', tipo: '' }), 5000);
        carregarDadosDoSheets();

        publishSchoolNotification({
          schoolId: storageService.getActiveSchoolId(),
          category: 'equipamentos',
          priority: 'baixa',
          title: `Reserva cancelada: ${reservaObj.equipmentType || 'Tablet'} (${reservaObj.turma})`,
          message: `Reserva de ${reservaObj.professor} para ${reservaObj.data} (${reservaObj.aula}) foi cancelada.`,
          createdBy: currentUser?.name || reservaObj.professor,
          targetRoles: [...GESTAO_ADMIN_ROLES],
          targetUserNames: reservaObj.professor ? [reservaObj.professor] : undefined,
          excludeActorName: currentUser?.name,
          actionModule: 'tablets',
          actionLabel: 'Ver Grade',
        });
      }
    } catch (err: any) {
      setMensagem({ texto: 'Erro ao cancelar reserva: ' + err.message, tipo: 'erro' });
    } finally {
      setEnviandoOperacao(false);
    }
  };

  // Lista consolidada das reservas do dia selecionado para o Checklist Rápido
  const checklistBookingsOfDay = useMemo(() => {
    const resolvePeriodIndex = (aulaVal: string) => {
      const clean = String(aulaVal || '').trim();
      const idx = effectiveHorarios.findIndex(
        h => h === clean || isSamePeriodLabel(h, clean)
      );
      return idx >= 0 ? idx : 999;
    };
    return baseDeDados.agendamentos
      .filter(a => normalizarDataStr(a.data) === checklistDateIso)
      .sort((a, b) => {
        const idxA = resolvePeriodIndex(a.aula);
        const idxB = resolvePeriodIndex(b.aula);
        if (idxA !== idxB) return idxA - idxB;
        return (a.equipmentType || 'Tablet').localeCompare(b.equipmentType || 'Tablet', 'pt-BR');
      });
  }, [baseDeDados.agendamentos, effectiveHorarios, checklistDateIso]);

  const canReportAvariaForBooking = (ag: AgendamentoTablet): boolean => {
    if (isArchived) return false;
    return canOperateCheckout || isMinhaReserva(ag);
  };

  // Atualiza status rápido de retirada / devolução OK (PROATEC / AOE / Gestão)
  const handleUpdateCheckoutStatus = async (
    ag: AgendamentoTablet,
    nextStatus: EquipmentCheckoutStatus
  ) => {
    if (!canOperateCheckout) return;
    const agKey = ag.id || `${ag.data}-${ag.aula}-${ag.turma}-${ag.professor}`;
    setUpdatingCheckoutId(agKey);

    const nowIso = new Date().toISOString();
    const qty = ag.quantity ?? ag.tablets ?? 1;
    const statusPatch: Partial<AgendamentoTablet> = {
      checkoutStatus: nextStatus,
      ...(nextStatus === 'retirado'
        ? { retiradoEm: nowIso, retiradoPor: userName, quantidadeRetirada: qty }
        : {}),
      ...(nextStatus === 'devolvido_ok'
        ? {
            devolvidoEm: nowIso,
            devolvidoPor: userName,
            ocorrenciaDevolucao: '',
            quantidadeAvariada: 0,
          }
        : {}),
      ...(nextStatus === 'aguardando_retirada'
        ? {
            retiradoEm: '',
            retiradoPor: '',
            devolvidoEm: '',
            devolvidoPor: '',
            ocorrenciaDevolucao: '',
            quantidadeAvariada: 0,
          }
        : {}),
    };

    try {
      const updatedAgs = baseDeDados.agendamentos.map(item => {
        const isSame = ag.id && item.id
          ? item.id === ag.id
          : normalizarDataStr(item.data) === normalizarDataStr(ag.data) &&
            isSamePeriodLabel(item.aula, ag.aula) &&
            item.turma === ag.turma &&
            item.professor === ag.professor &&
            (item.equipmentType || 'Tablet') === (ag.equipmentType || 'Tablet');
        return isSame ? { ...item, ...statusPatch } : item;
      });
      const updatedDb: TabletsDatabase = { ...baseDeDados, agendamentos: updatedAgs };
      setBaseDeDados(updatedDb);

      await salvarReservaTabletsSeguro(
        {
          action: 'atualizar_status_agendamento',
          id: ag.id,
          data: ag.data,
          aula: ag.aula,
          professor: ag.professor,
          turma: ag.turma,
          equipmentType: ag.equipmentType || 'Tablet',
          ...statusPatch,
        },
        updatedDb,
        effectiveAcademicYear
      );

      registrarAuditoria(
        'ATUALIZOU_CHECKLIST_EQUIPAMENTO',
        'tablets',
        ag.id || agKey,
        `${ag.equipmentType || 'Tablet'} (${qty} un., ${ag.turma}, ${ag.professor}) → ${CHECKOUT_STATUS_META[nextStatus].label}`
      );

      setMensagem({
        texto: `✅ Status atualizado para "${
          nextStatus === 'retirado'
            ? `Retirado (${qty} aparelho${qty > 1 ? 's' : ''})`
            : CHECKOUT_STATUS_META[nextStatus].label
        }" — ${ag.turma} (${ag.equipmentType || 'Tablet'}).`,
        tipo: 'sucesso',
      });
      setTimeout(() => setMensagem({ texto: '', tipo: '' }), 4000);
    } catch (err: any) {
      setMensagem({
        texto: 'Erro ao atualizar status de retirada/devolução: ' + (err?.message || ''),
        tipo: 'erro',
      });
    } finally {
      setUpdatingCheckoutId(null);
    }
  };

  // Abre modal rápido de Reportar Avaria (durante o uso diário ou na devolução)
  const openAvariaModal = (ag: AgendamentoTablet) => {
    if (!canReportAvariaForBooking(ag)) return;
    setAvariaModalBooking(ag);
    setAvariaDescricao(ag.ocorrenciaDevolucao || '');
    const maxQty = Math.max(1, ag.quantity ?? ag.tablets ?? 1);
    setAvariaQuantidade(Math.min(1, maxQty));
  };

  // Confirma reporte de avaria: grava ocorrência, altera status da unidade para "Quebrado/Avariado" no inventário central e notifica Gestão/PROATEC
  const handleConfirmarDevolucaoComAvaria = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!avariaModalBooking || !canReportAvariaForBooking(avariaModalBooking)) return;
    const descClean = avariaDescricao.trim();
    if (!descClean) {
      setMensagem({
        texto: 'Descreva brevemente a avaria ou ocorrência identificada.',
        tipo: 'erro',
      });
      return;
    }

    setAvariaSalvando(true);
    try {
      const ag = avariaModalBooking;
      const eqType = ag.equipmentType || 'Tablet';
      const maxQtyBooking = Math.max(1, ag.quantity ?? ag.tablets ?? 1);
      const qtyAvariada = Math.max(0, Math.min(maxQtyBooking, Math.round(Number(avariaQuantidade) || 0)));
      const nowIso = new Date().toISOString();
      const dataBr = normalizarDataStr(ag.data).split('-').reverse().join('/');

      // 1. Abate automático do inventário central: "Em uso" -> "Quebrado/Avariado" ('quebrado')
      const damagedIds: string[] = [];
      let nextEquipList = equipmentList;
      if (qtyAvariada > 0) {
        let remainingToDeduct = qtyAvariada;
        nextEquipList = equipmentList.map(eq => {
          if (
            remainingToDeduct > 0 &&
            (eq.tipo || 'Tablet').trim().toLowerCase() === eqType.trim().toLowerCase() &&
            eq.condicao === 'em_uso'
          ) {
            remainingToDeduct -= 1;
            damagedIds.push(eq.id);
            return {
              ...eq,
              condicao: 'quebrado' as EquipmentCondition,
              observacao: `Avaria reportada (${dataBr} · ${ag.turma} · ${formatarPrimeiroEUltimoNome(ag.professor)}): ${descClean}`,
              atualizadoEm: nowIso,
              atualizadoPor: userName,
            };
          }
          return eq;
        });
      }

      // 2. Atualiza o agendamento com status devolvido_avaria
      const statusPatch: Partial<AgendamentoTablet> = {
        checkoutStatus: 'devolvido_avaria',
        devolvidoEm: nowIso,
        devolvidoPor: userName,
        ocorrenciaDevolucao: descClean,
        quantidadeAvariada: damagedIds.length,
        equipamentosAvariadosIds: damagedIds,
      };

      const updatedAgs = baseDeDados.agendamentos.map(item => {
        const isSame = ag.id && item.id
          ? item.id === ag.id
          : normalizarDataStr(item.data) === normalizarDataStr(ag.data) &&
            (String(item.aula).trim() === String(ag.aula).trim() ||
              isSamePeriodLabel(String(item.aula).trim(), String(ag.aula).trim())) &&
            item.turma === ag.turma &&
            item.professor === ag.professor &&
            (item.equipmentType || 'Tablet') === eqType;
        return isSame ? { ...item, ...statusPatch } : item;
      });

      const tabletsEmUso = nextEquipList.filter(
        eq => eq.tipo.toLowerCase() === 'tablet' && eq.condicao === 'em_uso'
      ).length;

      const updatedDb: TabletsDatabase = {
        ...baseDeDados,
        agendamentos: updatedAgs,
        equipamentos: nextEquipList,
        maxTablets: tabletsEmUso || baseDeDados.maxTablets || DEFAULT_TABLETS_COUNT,
      };
      setBaseDeDados(updatedDb);

      await salvarReservaTabletsSeguro(
        {
          action: 'atualizar_status_agendamento',
          id: ag.id,
          data: ag.data,
          aula: ag.aula,
          professor: ag.professor,
          turma: ag.turma,
          equipmentType: eqType,
          ...statusPatch,
        },
        updatedDb,
        effectiveAcademicYear
      );

      if (damagedIds.length > 0) {
        await salvarReservaTabletsSeguro(
          {
            action: 'salvar_config_tablets',
            equipamentos: nextEquipList,
            maxTablets: updatedDb.maxTablets,
          },
          updatedDb,
          effectiveAcademicYear
        );
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('sigaescola-data-synced', { detail: { scope: 'tablets' } })
        );
      }

      // 3. Notificação para Gestão e PROATEC/AOE
      publishSchoolNotification({
        schoolId: effectiveSchoolId,
        category: 'equipamentos',
        priority: 'alta',
        title: `Avaria reportada: ${eqType} (${ag.turma})${
          damagedIds.length > 0 ? ` — ${damagedIds.length} marcado(s) como Quebrado/Avariado` : ''
        }`,
        message: `${descClean} • Reserva de ${formatarPrimeiroEUltimoNome(ag.professor)} (${dataBr}, ${ag.aula}). Reportado por ${userName}.${
          damagedIds.length > 0
            ? ` ${damagedIds.length} unidade(s) alterada(s) automaticamente para "Quebrado/Avariado" no inventário central.`
            : ''
        }`,
        createdBy: userName,
        targetRoles: [...GESTAO_ADMIN_ROLES],
        actionModule: 'tablets',
        actionLabel: 'Ver Grade Semanal',
        referenceId: ag.id || `avaria-${Date.now()}`,
      });

      registrarAuditoria(
        'REPORTAR_AVARIA_EQUIPAMENTO',
        'tablets',
        ag.id || `${ag.data}-${ag.aula}`,
        `Avaria reportada em ${eqType} (${ag.turma}, ${ag.professor}): "${descClean}". Unidades alteradas para Quebrado/Avariado: ${damagedIds.length}.`
      );

      setAvariaModalBooking(null);
      setAvariaDescricao('');
      setAvariaQuantidade(1);
      setMensagem({
        texto: `⚠️ Avaria reportada com sucesso.${
          damagedIds.length > 0
            ? ` ${damagedIds.length} unidade(s) de "${eqType}" alterada(s) para "Quebrado/Avariado" no inventário central.`
            : ' Gestão notificada.'
        }`,
        tipo: 'info',
      });
      setTimeout(() => setMensagem({ texto: '', tipo: '' }), 6000);
    } catch (err: any) {
      setMensagem({
        texto: 'Erro ao reportar avaria: ' + (err?.message || ''),
        tipo: 'erro',
      });
    } finally {
      setAvariaSalvando(false);
    }
  };

  const nomesDias = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado Letivo'];

  return (
    <div className="space-y-6">
      {/* Cabeçalho Padronizado do Módulo — Exclusivamente Grade Semanal */}
      <ModuleHeaderShell
        icon={<Laptop className="w-5 h-5" />}
        title="Equipamentos — Grade Semanal"
        helpTitle="Agendamento de Equipamentos"
        helpContent="Reserve equipamentos por tipo na grade semanal com bloqueio anti-overbooking, leitura automática das Turmas do ano, horários da Grade & Calendário, feriados do Calendário Letivo e ação rápida para Reportar Avaria no uso diário. O cadastro patrimonial fica no Gerenciador Central."
        meta={
          <span className="text-xs font-medium text-slate-500 tabular-nums">
            {activeAcademicYear ? `${activeAcademicYear} · ` : ''}
            {selectedEquipmentType}: {activeCapacitySelectedType} em uso
          </span>
        }
      />

      {/* Mensagem Toast */}
      {mensagem.texto && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-3 animate-in fade-in ${
            mensagem.tipo === 'sucesso'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : mensagem.tipo === 'info'
              ? 'bg-sky-50 border-sky-200 text-sky-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {mensagem.tipo === 'sucesso' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{mensagem.texto}</span>
          </div>
          <button
            type="button"
            onClick={() => setMensagem({ texto: '', tipo: '' })}
            className="cursor-pointer font-bold"
          >
            ✕
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* GRADE SEMANAL DE AGENDAMENTO                                              */}
      {/* ========================================================================= */}
      <div className="space-y-4">
          {/* Seletor de Tipo de Equipamento + Navegação de Semana */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Equipamento:
                </label>
                <select
                  value={selectedEquipmentType}
                  onChange={e => setSelectedEquipmentType(e.target.value)}
                  className="px-3 py-1.5 text-xs font-bold border border-sky-300 bg-sky-50 text-sky-950 rounded-xl focus:ring-2 focus:ring-sky-500"
                >
                  {equipmentTypes.map(tipo => {
                    const stats = inventoryStats.byType.get(tipo);
                    return (
                      <option key={tipo} value={tipo}>
                        {tipo} ({stats?.em_uso || 0} em uso de {stats?.total || 0})
                      </option>
                    );
                  })}
                </select>
              </div>

              {(() => {
                const st = inventoryStats.byType.get(selectedEquipmentType);
                if (!st) return null;
                return (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                      Em uso: {st.em_uso}
                    </span>
                    {st.em_manutencao > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                        Em reparo: {st.em_manutencao}
                      </span>
                    )}
                    {st.quebrado > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200">
                        Quebrado/Avariado: {st.quebrado}
                      </span>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 shadow-2xs">
                <button
                  type="button"
                  onClick={() => mudarSemana(-1)}
                  className="p-1 hover:bg-slate-200 rounded-lg text-slate-600 transition-colors cursor-pointer"
                  title="Semana anterior"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-bold text-slate-800 px-2 select-none">
                  Semana: {formatarDataBR(diasDaSemana[0])} a {formatarDataBR(diasDaSemana[diasDaSemana.length - 1])}
                </span>
                <button
                  type="button"
                  onClick={() => mudarSemana(1)}
                  className="p-1 hover:bg-slate-200 rounded-lg text-slate-600 transition-colors cursor-pointer"
                  title="Próxima semana"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  setDataReferencia(createInitialReferenceDate(activeAcademicYear, schoolCalendar))
                }
                className="text-xs font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-xl border border-indigo-200/60 transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                <span>Semana Atual</span>
              </button>
            </div>
          </div>

          {/* Checklist Rápido de Retirada e Devolução do Dia (PROATEC / AOE / Gestão) */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-sky-600 shrink-0" />
                <div>
                  <h3 className="text-xs font-black text-slate-900 uppercase tracking-wide">
                    Checklist de Retirada e Devolução do Dia
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {canOperateCheckout
                      ? 'Acompanhamento rápido para PROATEC / AOE / Gestão: confirme retiradas e devoluções (avarias abatem o saldo automaticamente).'
                      : 'Acompanhe em tempo real o status de entrega e devolução dos equipamentos agendados no dia.'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {diasDaSemana.map((dia, idx) => {
                  const iso = formatarDataIso(dia);
                  const countDia = baseDeDados.agendamentos.filter(
                    a => normalizarDataStr(a.data) === iso
                  ).length;
                  const isSelected = checklistDateIso === iso;
                  return (
                    <button
                      key={`chk-${iso}`}
                      type="button"
                      onClick={() => {
                        setChecklistDateIso(iso);
                        setShowDailyChecklist(true);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer flex items-center gap-1 border ${
                        isSelected
                          ? 'bg-sky-600 text-white border-sky-600 shadow-2xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <span>{idx === 5 ? 'Sáb. Letivo' : nomesDias[idx].slice(0, 3)}</span>
                      <span className="opacity-80">{formatarDataBR(dia)}</span>
                      {countDia > 0 && (
                        <span
                          className={`px-1.5 py-0.2 rounded-full text-[10px] font-black tabular-nums ${
                            isSelected ? 'bg-white/20 text-white' : 'bg-sky-100 text-sky-800'
                          }`}
                        >
                          {countDia}
                        </span>
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setShowDailyChecklist(prev => !prev)}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-slate-600 hover:text-slate-900 bg-white border border-slate-200 cursor-pointer"
                >
                  {showDailyChecklist ? 'Ocultar' : 'Mostrar'}
                </button>
              </div>
            </div>

            {showDailyChecklist && (
              <div className="p-3.5">
                {checklistBookingsOfDay.length === 0 ? (
                  <div className="text-center py-4 text-xs text-slate-500 bg-slate-50/70 rounded-xl border border-dashed border-slate-200">
                    Nenhuma reserva para{' '}
                    <strong>{checklistDateIso.split('-').reverse().join('/')}</strong>.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                    {checklistBookingsOfDay.map((ag, idx) => {
                      const status: EquipmentCheckoutStatus =
                        ag.checkoutStatus || 'aguardando_retirada';
                      const statusMeta = CHECKOUT_STATUS_META[status];
                      const qty = ag.quantity ?? ag.tablets ?? 1;
                      const eqType = ag.equipmentType || 'Tablet';
                      const agKey = ag.id || `${ag.data}-${ag.aula}-${ag.turma}-${idx}`;
                      const isBusy = updatingCheckoutId === agKey;

                      return (
                        <div
                          key={agKey}
                          className={`rounded-xl border p-3 flex flex-col gap-2.5 transition-colors ${
                            status === 'devolvido_avaria'
                              ? 'bg-rose-50/70 border-rose-200'
                              : status === 'devolvido_ok'
                              ? 'bg-emerald-50/50 border-emerald-200'
                              : status === 'retirado'
                              ? 'bg-sky-50/50 border-sky-200'
                              : 'bg-white border-slate-200'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] font-black text-slate-900">
                                  {eqType} ({qty} un.)
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                                  {ag.turma}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-600 mt-0.5 flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-slate-800">
                                  {formatarPrimeiroEUltimoNome(ag.professor)}
                                </span>
                                <span className="text-slate-300">•</span>
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="w-3 h-3 text-slate-400" />
                                  {ag.aula}
                                </span>
                              </div>
                            </div>

                            <span
                              className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border shrink-0 ${statusMeta.badgeClass}`}
                            >
                              {status === 'retirado'
                                ? `Retirado (${ag.quantidadeRetirada ?? qty} ap.)`
                                : statusMeta.label}
                            </span>
                          </div>

                          {status === 'devolvido_avaria' && ag.ocorrenciaDevolucao && (
                            <div className="text-[11px] bg-white/90 border border-rose-200 rounded-lg px-2.5 py-1.5 text-rose-900">
                              <span className="font-bold">Avaria registrada:</span>{' '}
                              {ag.ocorrenciaDevolucao}
                              {(ag.quantidadeAvariada ?? 0) > 0 && (
                                <span className="ml-1.5 font-extrabold text-rose-700">
                                  ({ag.quantidadeAvariada} marcado(s) como Quebrado/Avariado)
                                </span>
                              )}
                            </div>
                          )}

                          {(canOperateCheckout || canReportAvariaForBooking(ag)) && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-200/70">
                              {canOperateCheckout && status === 'aguardando_retirada' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleUpdateCheckoutStatus(ag, 'retirado')}
                                  className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
                                >
                                  <PackageCheck className="w-3.5 h-3.5" />
                                  <span>
                                    Retirado ({qty} {qty === 1 ? 'aparelho' : 'aparelhos'})
                                  </span>
                                </button>
                              )}

                              {canOperateCheckout && status === 'retirado' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleUpdateCheckoutStatus(ag, 'devolvido_ok')}
                                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Devolvido OK</span>
                                </button>
                              )}

                              {canReportAvariaForBooking(ag) &&
                                (status === 'retirado' || status === 'aguardando_retirada') && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => openAvariaModal(ag)}
                                    className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
                                  >
                                    <AlertTriangle className="w-3.5 h-3.5" />
                                    <span>Reportar Avaria</span>
                                  </button>
                                )}

                              {(status === 'devolvido_ok' || status === 'devolvido_avaria') && (
                                <div className="flex items-center justify-between w-full gap-2">
                                  <span className="text-[10px] text-slate-500">
                                    Conferido por{' '}
                                    <strong>{ag.devolvidoPor || 'Equipe Escolar'}</strong>
                                  </span>
                                  {canManageEquipment && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() =>
                                        handleUpdateCheckoutStatus(ag, 'aguardando_retirada')
                                      }
                                      className="px-2 py-1 rounded-md text-[10px] font-bold text-slate-600 hover:text-slate-900 bg-white border border-slate-200 cursor-pointer inline-flex items-center gap-1"
                                      title="Reabrir checklist para Aguardando Retirada"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                      <span>Reabrir</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Legenda */}
          <div className="flex flex-wrap items-center gap-4 text-xs bg-white p-3.5 rounded-2xl border border-slate-200">
            <span className="font-bold text-slate-600 text-[11px] uppercase tracking-wider">
              Legenda ({selectedEquipmentType}):
            </span>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-full bg-emerald-500" />
              <span className="font-medium text-slate-700">
                Totalmente Livre ({activeCapacitySelectedType} em uso)
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-full bg-amber-500" />
              <span className="font-medium text-slate-700">Parcialmente Ocupado</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-full bg-rose-500" />
              <span className="font-medium text-slate-700">Esgotado / Feriado ou Recesso</span>
            </div>
            {selectedTypeUsesPlatformLock && (
              <div className="flex items-center gap-1.5">
                <Laptop className="w-3.5 h-3.5 text-indigo-700" />
                <span className="font-medium text-slate-700">
                  Uso da Grade Horária (desconta automaticamente os estudantes matriculados das turmas com notebook)
                </span>
              </div>
            )}
          </div>

          {/* Grade Semanal */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[850px]">
                <thead>
                  <tr className="bg-slate-100 text-slate-700 text-xs border-b border-slate-200">
                    <th className="p-3 w-36 border-r border-slate-200 text-center font-black">
                      Horário / Aula
                    </th>
                    {diasDaSemana.map((dia, idx) => {
                      const strData = formatarDataIso(dia);
                      const isHoje = strData === formatarDataIso(new Date());
                      const blockInfo = getDayBlockInfo(strData);
                      const satInfo = getSaturdayLetivoInfo(strData);

                      return (
                        <th
                          key={strData}
                          className={`p-3 text-center border-r border-slate-200 ${
                            blockInfo.blocked
                              ? 'bg-rose-100 text-rose-950'
                              : satInfo
                              ? 'bg-indigo-100/80 text-indigo-950 font-black'
                              : isHoje
                              ? 'bg-sky-100/70 text-sky-950 font-black'
                              : 'bg-slate-50 text-slate-800'
                          }`}
                        >
                          <div className="font-bold text-xs uppercase tracking-wider">
                            {nomesDias[idx] || 'Dia'}
                          </div>
                          <div className="text-[11px] font-medium text-slate-500 mt-0.5">
                            {formatarDataBR(dia)}
                          </div>
                          {blockInfo.blocked && (
                            <div className="text-[10px] font-bold text-rose-700 uppercase mt-0.5 flex items-center justify-center gap-1">
                              <Lock className="w-3 h-3" />
                              <span>{blockInfo.badge}</span>
                            </div>
                          )}
                          {satInfo && !blockInfo.blocked && (
                            <div className="text-[10px] font-bold text-indigo-700 mt-0.5 leading-tight">
                              {satInfo.equivalentWeekdayLabel
                                ? `Grade: ${satInfo.equivalentWeekdayLabel}`
                                : 'Dia Letivo Extra'}
                            </div>
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="text-xs">
                  {effectiveHorarios.map(aula => {
                    const aulaStr = String(aula || '').trim();
                    const aulaLower = aulaStr.toLowerCase();
                    const isPausa =
                      aulaLower.includes('intervalo') ||
                      aulaLower.includes('almoço') ||
                      aulaLower.includes('almoco') ||
                      aulaLower.includes('recreio') ||
                      aulaLower.includes('pausa') ||
                      aulaLower.includes('café') ||
                      aulaLower.includes('cafe');

                    return (
                      <tr key={aulaStr} className="border-b border-slate-200">
                        <td className="p-3 border-r border-slate-200 text-center font-bold text-slate-700 bg-slate-50/80">
                          {aulaStr}
                        </td>

                        {isPausa ? (
                          <td
                            colSpan={diasDaSemana.length}
                            className="p-3 text-center bg-slate-100 text-slate-500 font-semibold select-none border-r border-slate-200"
                          >
                            <div className="flex items-center justify-center gap-2 text-xs">
                              {aulaLower.includes('almoço') || aulaLower.includes('almoco') ? (
                                <Utensils className="w-3.5 h-3.5 text-slate-400" />
                              ) : (
                                <Coffee className="w-3.5 h-3.5 text-slate-400" />
                              )}
                              <span>{aulaStr} — Horário Bloqueado / Intervalo</span>
                            </div>
                          </td>
                        ) : (
                          diasDaSemana.map(dia => {
                            const strData = formatarDataIso(dia);
                            const blockInfo = getDayBlockInfo(strData);

                            if (blockInfo.blocked) {
                              return (
                                <td
                                  key={strData}
                                  className="p-2.5 border-r border-slate-200 text-center bg-rose-50/70 text-rose-700 cursor-not-allowed align-middle select-none"
                                  title={`${blockInfo.badge}: ${blockInfo.reason}`}
                                >
                                  <div className="text-rose-700 font-bold text-xs flex items-center justify-center gap-1">
                                    <Ban className="w-3.5 h-3.5" />
                                    <span>{blockInfo.badge}</span>
                                  </div>
                                  <div className="text-[11px] text-rose-600/90 mt-1 leading-tight">
                                    {blockInfo.reason}
                                  </div>
                                </td>
                              );
                            }

                            const agendadosAqui = getBookingsForSlotAndType(
                              strData,
                              aulaStr,
                              selectedEquipmentType
                            );
                            const totalUsoManual = agendadosAqui.reduce(
                              (acc, curr) => acc + (curr.quantity ?? curr.tablets ?? 0),
                              0
                            );
                            const gradeUsage = selectedTypeUsesPlatformLock
                              ? getGradeUsageForSlotAndType(strData, aulaStr, selectedEquipmentType)
                              : { allocations: [] as NotebookGradeAllocation[], totalStudents: 0 };
                            const disponiveis = Math.max(
                              0,
                              activeCapacitySelectedType - gradeUsage.totalStudents - totalUsoManual
                            );
                            const isTotalmenteLivre =
                              activeCapacitySelectedType > 0 &&
                              disponiveis === activeCapacitySelectedType &&
                              gradeUsage.allocations.length === 0 &&
                              agendadosAqui.length === 0;
                            const isEsgotado = disponiveis === 0;

                            return (
                              <td
                                key={strData}
                                onClick={() => abrirModal(strData, formatarDataBR(dia), aulaStr)}
                                className={`p-2.5 border-r border-slate-200 text-center align-top relative group transition-colors cursor-pointer ${
                                  isTotalmenteLivre
                                    ? 'hover:bg-sky-50'
                                    : isEsgotado
                                    ? 'bg-rose-50/80 hover:bg-rose-100'
                                    : 'bg-amber-50/70 hover:bg-amber-100'
                                }`}
                              >
                                {isTotalmenteLivre ? (
                                  <div className="py-1.5">
                                    <div className="text-emerald-600 font-black text-base flex items-center justify-center gap-1">
                                      <span>{disponiveis}</span>
                                      {selectedTypeUsesPlatformLock ? (
                                        <Laptop className="w-4 h-4" />
                                      ) : (
                                        <Tablet className="w-4 h-4" />
                                      )}
                                    </div>
                                    <div className="text-[10px] text-slate-400 font-semibold uppercase mt-0.5">
                                      Livres ({selectedEquipmentType})
                                    </div>
                                  </div>
                                ) : isEsgotado ? (
                                  <div className="py-1">
                                    <div className="text-rose-600 font-black text-xs flex items-center justify-center gap-1 mb-1">
                                      <Ban className="w-3.5 h-3.5" />
                                      <span>
                                        {activeCapacitySelectedType === 0 ? 'Sem unid. Em Uso' : '0 disponíveis'}
                                      </span>
                                    </div>
                                    <div className="space-y-1 text-left text-[11px]">
                                      {gradeUsage.allocations.map(al => (
                                        <div
                                          key={al.slotKey}
                                          className="p-1.5 rounded-lg border bg-indigo-50/90 border-indigo-300 leading-tight"
                                          title={`Grade Horária: ${al.className} (${al.studentCount} alunos matriculados) — ${al.discipline}`}
                                        >
                                          <div className="flex items-center justify-between gap-1">
                                            <span className="font-bold text-indigo-950">
                                              Grade: {al.className} ({al.studentCount} alunos)
                                            </span>
                                            <span className="text-[9px] font-black px-1 bg-indigo-600 text-white rounded shrink-0">
                                              Auto
                                            </span>
                                          </div>
                                          <span className="text-[10px] block font-medium text-indigo-700 truncate">
                                            {al.discipline}
                                          </span>
                                        </div>
                                      ))}
                                      {agendadosAqui.map((ag, i) => {
                                        const ehMinha = isMinhaReserva(ag);
                                        const qty = ag.quantity ?? ag.tablets ?? 0;
                                        return (
                                          <div
                                            key={ag.id || i}
                                            className={`p-1.5 rounded-lg border leading-tight ${
                                              ehMinha
                                                ? 'bg-emerald-50 border-emerald-300 shadow-2xs'
                                                : 'bg-white/80 border-rose-200'
                                            }`}
                                          >
                                            <div className="flex items-center justify-between gap-1">
                                              <span
                                                className={`font-bold ${
                                                  ehMinha ? 'text-emerald-900' : 'text-slate-800'
                                                }`}
                                              >
                                                • {formatarPrimeiroEUltimoNome(ag.professor)} ({qty} un.)
                                              </span>
                                              {ehMinha && (
                                                <span className="text-[9px] font-black px-1.5 py-0.2 bg-emerald-600 text-white rounded">
                                                  Você
                                                </span>
                                              )}
                                            </div>
                                              <span
                                                className={`text-[10px] block font-medium ${
                                                  ehMinha ? 'text-emerald-700' : 'text-rose-700'
                                                }`}
                                              >
                                                Turma: {ag.turma}
                                              </span>
                                              {ag.checkoutStatus && ag.checkoutStatus !== 'aguardando_retirada' && (
                                                <span
                                                  className={`mt-1 inline-block text-[9px] font-extrabold px-1.5 py-0.2 rounded border ${
                                                    CHECKOUT_STATUS_META[ag.checkoutStatus].badgeClass
                                                  }`}
                                                >
                                                  {CHECKOUT_STATUS_META[ag.checkoutStatus].shortLabel}
                                                </span>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="py-1">
                                      <div className="text-amber-700 font-black text-sm flex items-center justify-center gap-1 mb-1">
                                        <span>{disponiveis} disponíveis</span>
                                        {selectedTypeUsesPlatformLock ? (
                                          <Laptop className="w-3.5 h-3.5" />
                                        ) : (
                                          <Tablet className="w-3.5 h-3.5" />
                                        )}
                                      </div>
                                      <div className="space-y-1 text-left text-[11px]">
                                        {gradeUsage.allocations.map(al => (
                                          <div
                                            key={al.slotKey}
                                            className="p-1.5 rounded-lg border bg-indigo-50/90 border-indigo-200 leading-tight"
                                            title={`Grade Horária: ${al.className} (${al.studentCount} alunos matriculados) — ${al.discipline}`}
                                          >
                                            <div className="flex items-center justify-between gap-1">
                                              <span className="font-bold text-indigo-950">
                                                Grade: {al.className} ({al.studentCount} alunos)
                                              </span>
                                              <span className="text-[9px] font-black px-1 bg-indigo-600 text-white rounded shrink-0">
                                                Auto
                                              </span>
                                            </div>
                                            <span className="text-[10px] block font-medium text-indigo-700 truncate">
                                              {al.discipline}
                                            </span>
                                          </div>
                                        ))}
                                        {agendadosAqui.map((ag, i) => {
                                          const ehMinha = isMinhaReserva(ag);
                                          const qty = ag.quantity ?? ag.tablets ?? 0;
                                          return (
                                            <div
                                              key={ag.id || i}
                                              className={`p-1.5 rounded-lg border leading-tight ${
                                                ehMinha
                                                  ? 'bg-emerald-50 border-emerald-300 shadow-2xs'
                                                  : 'bg-white/90 border-amber-200'
                                              }`}
                                            >
                                              <div className="flex items-center justify-between gap-1">
                                                <span
                                                  className={`font-bold ${
                                                    ehMinha ? 'text-emerald-900' : 'text-slate-800'
                                                  }`}
                                                >
                                                  • {formatarPrimeiroEUltimoNome(ag.professor)} ({qty} un.)
                                                </span>
                                                {ehMinha && (
                                                  <span className="text-[9px] font-black px-1.5 py-0.2 bg-emerald-600 text-white rounded">
                                                    Você
                                                  </span>
                                                )}
                                              </div>
                                              <span
                                                className={`text-[10px] block ${
                                                  ehMinha ? 'text-emerald-700 font-medium' : 'text-slate-600'
                                                }`}
                                              >
                                                Turma: {ag.turma}
                                              </span>
                                              {ag.checkoutStatus && ag.checkoutStatus !== 'aguardando_retirada' && (
                                                <span
                                                  className={`mt-1 inline-block text-[9px] font-extrabold px-1.5 py-0.2 rounded border ${
                                                    CHECKOUT_STATUS_META[ag.checkoutStatus].badgeClass
                                                  }`}
                                                >
                                                  {CHECKOUT_STATUS_META[ag.checkoutStatus].shortLabel}
                                                </span>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                )}
                              </td>
                            );
                          })
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      {/* Fim Grade Semanal */}

      {/* ========================================================================= */}
      {/* MODAL DE RESERVA / CANCELAMENTO                                           */}
      {/* ========================================================================= */}
      {modalAberto && modalContext && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-lg max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto animate-in zoom-in-95">
            <div className="shrink-0 bg-sky-600 text-white px-4 py-3.5 sm:px-6 sm:py-4 flex justify-between items-center gap-3">
              <h2 className="font-black text-sm flex items-center gap-2 min-w-0">
                <Laptop className="w-4 h-4 shrink-0" />
                <span className="truncate">Gerenciar Agendamento de Equipamentos</span>
              </h2>
              <button
                type="button"
                onClick={fecharModal}
                className="p-1 rounded-lg text-sky-100 hover:text-white hover:bg-sky-700/60 cursor-pointer shrink-0"
                aria-label="Fechar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <p className="text-slate-800 font-bold">
                    Data: <span className="font-normal">{modalContext.dataBr}</span> •{' '}
                    Horário: <span className="font-normal">{modalContext.aula}</span>
                  </p>
                  {(() => {
                    const satInfo = getSaturdayLetivoInfo(modalContext.dataIso);
                    if (!satInfo) return null;
                    return (
                      <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
                        Sábado Letivo
                        {satInfo.equivalentWeekdayLabel
                          ? ` (${satInfo.equivalentWeekdayLabel})`
                          : ''}
                      </span>
                    );
                  })()}
                </div>
                <div className="pt-1 border-t border-slate-200/80 space-y-0.5 text-[11px]">
                  <p className="text-slate-700 font-semibold">
                    Inventário ({formAgendar.equipmentType}):{' '}
                    <strong>{modalInventoryStatsForSelectedType.total}</strong> total •{' '}
                    <span className="text-emerald-700">
                      <strong>{modalInventoryStatsForSelectedType.emUso}</strong> em uso
                    </span>
                    {modalInventoryStatsForSelectedType.manutencaoIndisp > 0 && (
                      <span className="text-amber-700">
                        {' '}
                        • <strong>-{modalInventoryStatsForSelectedType.manutencaoIndisp}</strong> em reparo / quebrado
                      </span>
                    )}
                  </p>
                  {modalGradeUsageForSelectedType.totalStudents > 0 && (
                    <p className="text-indigo-700 font-semibold">
                      Desconto Grade Horária:{' '}
                      <strong>-{modalGradeUsageForSelectedType.totalStudents}</strong> un. (
                      {modalGradeUsageForSelectedType.allocations
                        .map(al => `${al.className}: ${al.studentCount} alunos`)
                        .join(', ')}
                      )
                    </p>
                  )}
                  {modalManualUsedQty > 0 && (
                    <p className="text-amber-700 font-semibold">
                      Já reservado nesta aula: <strong>-{modalManualUsedQty}</strong> un.
                    </p>
                  )}
                  <p
                    className={`font-black text-xs pt-0.5 ${
                      modalAvailableQty > 0 ? 'text-sky-700' : 'text-rose-700'
                    }`}
                  >
                    Saldo livre no horário ({formAgendar.equipmentType}): {modalAvailableQty} un.
                  </p>
                </div>
              </div>

              {/* Detalhamento das aulas com notebook da Grade Horária neste dia/horário */}
              {modalAllNotebookAllocations.length > 0 && (
                <div className="bg-indigo-50/90 border border-indigo-200 rounded-xl p-3 text-[11px] text-indigo-950 space-y-2">
                  <div className="font-extrabold flex items-center gap-1.5 text-indigo-900">
                    <Laptop className="w-3.5 h-3.5 text-indigo-700 shrink-0" />
                    <span>Uso de Notebooks pela Grade Horária nesta aula:</span>
                  </div>
                  <div className="space-y-1.5">
                    {modalAllNotebookAllocations.map(al => (
                      <div
                        key={al.slotKey}
                        className="flex flex-wrap items-center justify-between gap-2 bg-white border border-indigo-200 rounded-lg px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900">
                            {al.className} — <span className="text-indigo-700">{al.studentCount} estudantes</span>
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">
                            {al.discipline} {al.teacherName ? `• ${formatarPrimeiroEUltimoNome(al.teacherName)}` : ''}
                          </div>
                        </div>
                        {canManageEquipment && notebookEquipmentTypes.length > 1 ? (
                          <select
                            value={al.assignedEquipmentType || ''}
                            onChange={e => handleAssignGradeSlotEquipment(al.slotKey, e.target.value)}
                            className="text-[10px] font-bold px-2 py-1 rounded-md border border-indigo-300 bg-indigo-50 text-indigo-900 cursor-pointer"
                            title="Definir qual modelo de notebook esta turma utiliza nesta aula"
                          >
                            {notebookEquipmentTypes.map(nt => (
                              <option key={nt} value={nt}>
                                {nt} ({getActiveCapacityForType(nt)} em uso)
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-[10px]">
                            {al.assignedEquipmentType || 'Notebook'}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Seletor de Operação */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                  O que você deseja fazer?
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setOperacao('agendar')}
                    className={`py-2 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      operacao === 'agendar'
                        ? 'bg-sky-600 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    ➕ Agendar Equipamento
                  </button>
                  <button
                    type="button"
                    onClick={() => setOperacao('cancelar')}
                    className={`py-2 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      operacao === 'cancelar'
                        ? 'bg-rose-600 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    ❌ Cancelar Reserva
                  </button>
                </div>
              </div>

              {/* FORMULÁRIO 1: AGENDAR */}
              {operacao === 'agendar' && (
                <form id="tablets-agendar-form" onSubmit={handleAgendar} className="space-y-3.5 pt-2 border-t border-slate-200">
                  {/* Tipo de Equipamento */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                      Tipo de Equipamento *
                    </label>
                    <select
                      value={formAgendar.equipmentType}
                      onChange={e => {
                        const nextType = e.target.value;
                        const nextAvail = getAvailableForSlotAndType(
                          modalContext.dataIso,
                          modalContext.aula,
                          nextType
                        );
                        setFormAgendar(prev => ({
                          ...prev,
                          equipmentType: nextType,
                          quantity: nextAvail > 0 ? Math.min(prev.quantity, nextAvail) : 1,
                        }));
                      }}
                      className="w-full p-2.5 text-xs border border-sky-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-bold text-slate-800 bg-sky-50/40"
                    >
                      {equipmentTypes.map(tipo => {
                        const avail = getAvailableForSlotAndType(
                          modalContext.dataIso,
                          modalContext.aula,
                          tipo
                        );
                        const activeCap = getActiveCapacityForType(tipo);
                        return (
                          <option key={tipo} value={tipo}>
                            {tipo} — {avail} livre(s) de {activeCap} em uso
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  {/* Identificação do Solicitante */}
                  {isAdmin ? (
                    <div className="bg-purple-50/90 border border-purple-200 rounded-xl p-3">
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-[11px] font-extrabold text-purple-900 uppercase flex items-center gap-1.5">
                          <Shield className="w-3.5 h-3.5 text-purple-700 shrink-0" />
                          <span>Solicitante (Administrador)</span>
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setModoAdminOutroUsuario(false);
                            setProfessorCustomizado('');
                            setFormAgendar(prev => ({
                              ...prev,
                              professor: userName,
                            }));
                          }}
                          className={`py-2 px-2.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                            !modoAdminOutroUsuario
                              ? 'bg-purple-700 text-white shadow-xs'
                              : 'bg-white text-purple-800 border border-purple-200 hover:bg-purple-100/60'
                          }`}
                        >
                          <User className="w-3.5 h-3.5" />
                          <span>Em meu nome</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setModoAdminOutroUsuario(true);
                            setFormAgendar(prev => ({
                              ...prev,
                              professor: '',
                            }));
                          }}
                          className={`py-2 px-2.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                            modoAdminOutroUsuario
                              ? 'bg-purple-700 text-white shadow-xs'
                              : 'bg-white text-purple-800 border border-purple-200 hover:bg-purple-100/60'
                          }`}
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>Para outro docente</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-sky-600 text-white flex items-center justify-center font-black text-xs shrink-0">
                          {userName.slice(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-500 font-bold uppercase block">
                            Docente Solicitante
                          </span>
                          <span className="text-xs font-bold text-slate-900">{userName}</span>
                        </div>
                      </div>
                      <span className="text-[10px] font-bold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full border border-emerald-200">
                        Identificado
                      </span>
                    </div>
                  )}

                  {isAdmin && modoAdminOutroUsuario && (
                    <div className="space-y-2">
                      <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                        Selecione o(a) Professor(a)
                      </label>
                      <select
                        value={formAgendar.professor}
                        onChange={e => {
                          const nextProf = e.target.value;
                          const matched =
                            nextProf && nextProf !== '__OUTRO__'
                              ? findTeacherClassForSlot(nextProf, modalContext.dataIso, modalContext.aula)
                              : null;
                          setAutoFilledTurmaInfo(matched);
                          setFormAgendar(prev => ({
                            ...prev,
                            professor: nextProf,
                            turma: matched?.turma || prev.turma,
                          }));
                        }}
                        required
                        className="w-full p-2.5 text-xs border border-purple-300 rounded-xl focus:ring-2 focus:ring-purple-500 font-semibold text-slate-800 bg-purple-50/30"
                      >
                        <option value="">Selecione o professor na lista...</option>
                        {listaProfessores.map(p => (
                          <option key={p} value={p}>
                            {p} {p === currentUser?.name ? '(Você)' : ''}
                          </option>
                        ))}
                        <option value="__OUTRO__">➕ Outro Docente (Digitar nome)</option>
                      </select>

                      {formAgendar.professor === '__OUTRO__' && (
                        <input
                          type="text"
                          value={professorCustomizado}
                          onChange={e => setProfessorCustomizado(e.target.value)}
                          required
                          placeholder="Digite o nome completo do professor..."
                          className="w-full p-2.5 text-xs border border-purple-300 bg-white rounded-xl font-bold text-slate-800"
                        />
                      )}
                    </div>
                  )}

                  {/* Seleção de Turma */}
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="block text-xs font-bold text-slate-700 uppercase">
                        Turma *
                      </label>
                      {autoFilledTurmaInfo && formAgendar.turma === autoFilledTurmaInfo.turma && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                          <Sparkles className="w-3 h-3" />
                          <span>Preenchido pela Grade</span>
                        </span>
                      )}
                    </div>
                    <select
                      value={formAgendar.turma}
                      onChange={e => setFormAgendar({ ...formAgendar, turma: e.target.value })}
                      required
                      className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-semibold text-slate-800 bg-white"
                    >
                      <option value="">Selecione a turma...</option>
                      {listaTurmas.map(t => {
                        const tNorm = normalizeClassKeyLocal(t);
                        const matchedAlloc = formTypeUsesPlatformLock
                          ? modalGradeUsageForSelectedType.allocations.find(al => {
                              const alNorm = normalizeClassKeyLocal(al.className);
                              const alIdNorm = normalizeClassKeyLocal(al.slot.classId);
                              return alNorm === tNorm || alIdNorm === tNorm;
                            })
                          : null;
                        return (
                          <option key={t} value={t}>
                            {t}
                            {matchedAlloc
                              ? ` (Já reservado pela Grade: ${matchedAlloc.studentCount} un. de ${formAgendar.equipmentType})`
                              : ''}
                          </option>
                        );
                      })}
                    </select>
                    {autoFilledTurmaInfo && formAgendar.turma === autoFilledTurmaInfo.turma && (
                      <p className="text-[10px] text-emerald-700 mt-1 font-medium">
                        Grade Horária detectada:{' '}
                        <strong>{autoFilledTurmaInfo.turma}</strong>
                        {autoFilledTurmaInfo.discipline
                          ? ` (${autoFilledTurmaInfo.discipline})`
                          : ''}
                        {autoFilledTurmaInfo.isSaturdayLetivo && autoFilledTurmaInfo.equivalentWeekdayLabel
                          ? ` • Sábado Letivo seguindo horário de ${autoFilledTurmaInfo.equivalentWeekdayLabel}`
                          : ''}
                        . Você pode alterar se necessário.
                      </p>
                    )}
                  </div>

                  {/* Aviso de reserva automática existente para a MESMA turma e MESMO equipamento */}
                  {activeDuplicateGradeAllocation && (
                    <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-3.5 text-xs text-amber-950 space-y-1">
                      <div className="font-extrabold flex items-center gap-1.5 text-amber-900">
                        <Laptop className="w-4 h-4 text-amber-700 shrink-0" />
                        <span>Turma já atendida automaticamente pela Grade Horária</span>
                      </div>
                      <p className="leading-relaxed text-amber-900">
                        A turma <strong>{activeDuplicateGradeAllocation.className}</strong> já possui{' '}
                        <strong>{activeDuplicateGradeAllocation.studentCount} unidade(s)</strong> de{' '}
                        <strong>{formAgendar.equipmentType}</strong> contabilizada(s) automaticamente para{' '}
                        <strong>{activeDuplicateGradeAllocation.discipline}</strong> nesta aula.
                      </p>
                      <p className="text-[11px] font-bold text-amber-800">
                        As {modalAvailableQty} unidade(s) restante(s) ficam livres para agendamento de outras turmas. Para agendar outro modelo para esta turma, altere o Tipo de Equipamento acima.
                      </p>
                    </div>
                  )}

                  {/* Quantidade */}
                  <div>
                    <div className="flex justify-between items-center mb-1">
                      <label className="text-xs font-bold text-slate-700 uppercase">
                        Quantidade ({formAgendar.equipmentType})
                      </label>
                      <span
                        className={`text-[11px] font-bold ${
                          isOverbookingRequested ? 'text-rose-600' : 'text-sky-600'
                        }`}
                      >
                        (Saldo livre: {modalAvailableQty} un.)
                      </span>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, modalInventoryStatsForSelectedType.total || 200)}
                      disabled={Boolean(activeDuplicateGradeAllocation)}
                      value={formAgendar.quantity}
                      onChange={e =>
                        setFormAgendar({ ...formAgendar, quantity: parseInt(e.target.value, 10) || 1 })
                      }
                      required
                      className={`w-full p-2.5 text-xs border rounded-xl focus:ring-2 font-bold text-slate-800 disabled:bg-slate-100 ${
                        isOverbookingRequested
                          ? 'border-rose-400 bg-rose-50/50 focus:ring-rose-500 text-rose-900'
                          : 'border-slate-300 focus:ring-sky-500'
                      }`}
                    />
                  </div>

                  {/* Alerta de Bloqueio Anti-Overbooking com quem já reservou nesta aula */}
                  {isOverbookingRequested && !activeDuplicateGradeAllocation && (
                    <div className="bg-rose-50 border-2 border-rose-300 rounded-xl p-3.5 text-xs text-rose-950 space-y-2">
                      <div className="font-extrabold flex items-center gap-1.5 text-rose-800">
                        <Ban className="w-4 h-4 text-rose-600 shrink-0" />
                        <span>Bloqueio Anti-Overbooking — Saldo Insuficiente</span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-rose-900">
                        Quantidade solicitada (<strong>{formAgendar.quantity} un.</strong>) excede o saldo livre (
                        <strong>{modalAvailableQty} un.</strong>) de{' '}
                        <strong>{formAgendar.equipmentType}</strong> nesta aula
                        {modalInventoryStatsForSelectedType.manutencaoIndisp > 0
                          ? ` (${modalInventoryStatsForSelectedType.manutencaoIndisp} em reparo ou quebrado/avariado).`
                          : '.'}
                      </p>

                      {modalSlotBookings.length > 0 && (
                        <div className="bg-white/90 border border-rose-200 rounded-lg p-2.5 space-y-1">
                          <p className="text-[10px] font-extrabold uppercase text-rose-700">
                            Quem já reservou neste horário:
                          </p>
                          {modalSlotBookings.map((ag, idx) => (
                            <div
                              key={ag.id || idx}
                              className="flex items-center justify-between gap-2 text-[11px] text-slate-800"
                            >
                              <span>
                                <strong>{formatarPrimeiroEUltimoNome(ag.professor)}</strong> — Turma{' '}
                                {ag.turma}
                              </span>
                              <span className="font-black text-rose-700 tabular-nums shrink-0">
                                {ag.quantity ?? ag.tablets} un.
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {modalGradeUsageForSelectedType.allocations.length > 0 && (
                        <div className="bg-white/90 border border-indigo-200 rounded-lg p-2 space-y-1">
                          <p className="text-[10px] font-extrabold uppercase text-indigo-700">
                            Alocado pela Grade Horária:
                          </p>
                          {modalGradeUsageForSelectedType.allocations.map(al => (
                            <div
                              key={al.slotKey}
                              className="flex items-center justify-between gap-2 text-[11px] text-slate-800"
                            >
                              <span>
                                <strong>{al.className}</strong> ({al.discipline})
                              </span>
                              <span className="font-black text-indigo-700 tabular-nums shrink-0">
                                {al.studentCount} un.
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                </form>
              )}

              {/* FORMULÁRIO 2: CANCELAR */}
              {operacao === 'cancelar' && (
                <form id="tablets-cancelar-form" onSubmit={handleCancelar} className="space-y-3.5 pt-2 border-t border-slate-200">
                  {(() => {
                    const agendadosAqui = baseDeDados.agendamentos.filter(a => {
                      if (normalizarDataStr(a.data) !== modalContext.dataIso) return false;
                      const storedAula = String(a.aula || '').trim();
                      return storedAula === modalContext.aula || isSamePeriodLabel(storedAula, modalContext.aula);
                    });

                    if (agendadosAqui.length === 0) {
                      return (
                        <div className="p-4 bg-slate-50 text-slate-500 text-center rounded-xl text-xs">
                          Não há agendamentos cadastrados neste horário para cancelamento.
                        </div>
                      );
                    }

                    const permitidasParaCancelar = isAdmin
                      ? agendadosAqui
                      : agendadosAqui.filter(isMinhaReserva);

                    if (!isAdmin && permitidasParaCancelar.length === 0) {
                      return (
                        <div className="p-4 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl text-xs space-y-1.5">
                          <p className="font-bold flex items-center gap-1.5 text-amber-800">
                            <Lock className="w-4 h-4 text-amber-600 shrink-0" />
                            <span>Cancelamento Restrito</span>
                          </p>
                          <p className="text-slate-700">
                            Este horário possui reserva ativa em nome de:{' '}
                            <strong>
                              {agendadosAqui.map(a => formatarPrimeiroEUltimoNome(a.professor)).join(', ')}
                            </strong>
                            .
                          </p>
                          <p className="text-slate-500 text-[11px] leading-relaxed">
                            Apenas o(a) professor(a) responsável ou a <strong>Direção Escolar</strong> podem cancelar esta reserva.
                          </p>
                        </div>
                      );
                    }

                    return (
                      <>
                        <div>
                          <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                            Selecione o Agendamento para Cancelar
                          </label>
                          <select
                            value={reservaSelecionadaParaCancelar}
                            onChange={e => setReservaSelecionadaParaCancelar(e.target.value)}
                            required
                            className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-rose-500 font-semibold text-slate-800 bg-white"
                          >
                            <option value="">Selecione o agendamento...</option>
                            {permitidasParaCancelar.map((ag, i) => (
                              <option key={ag.id || i} value={JSON.stringify(ag)}>
                                [{ag.equipmentType || 'Tablet'}] {formatarPrimeiroEUltimoNome(ag.professor)} — Turma:{' '}
                                {ag.turma} ({ag.quantity ?? ag.tablets} un.)
                                {isMinhaReserva(ag) ? ' (Sua reserva)' : ''}
                              </option>
                            ))}
                          </select>
                        </div>

                      </>
                    );
                  })()}
                </form>
              )}
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3 text-xs">
              <button
                type="button"
                onClick={fecharModal}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold cursor-pointer transition-colors"
              >
                Cancelar
              </button>
              {operacao === 'agendar' ? (
                <button
                  type="submit"
                  form="tablets-agendar-form"
                  disabled={
                    enviandoOperacao ||
                    isOverbookingRequested ||
                    Boolean(activeDuplicateGradeAllocation)
                  }
                  className="px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white font-bold rounded-xl transition-all shadow-xs cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {activeDuplicateGradeAllocation ? (
                    <>
                      <Laptop className="w-4 h-4" />
                      <span>Já reservado pela Grade</span>
                    </>
                  ) : isOverbookingRequested ? (
                    <>
                      <Ban className="w-4 h-4" />
                      <span>
                        {modalAvailableQty <= 0
                          ? 'Sem Unidades Livres'
                          : `Máximo ${modalAvailableQty} un.`}
                      </span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>
                        {enviandoOperacao ? 'Gravando Reserva...' : 'Confirmar Agendamento'}
                      </span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="submit"
                  form="tablets-cancelar-form"
                  disabled={enviandoOperacao || !reservaSelecionadaParaCancelar}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl transition-all shadow-xs cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Ban className="w-4 h-4" />
                  <span>{enviandoOperacao ? 'Cancelando...' : 'Confirmar Cancelamento'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL RÁPIDO: REPORTAR AVARIA (DURANTE O USO DIÁRIO / DEVOLUÇÃO)          */}
      {/* ========================================================================= */}
      {avariaModalBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-lg max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-rose-200 overflow-hidden pointer-events-auto animate-in zoom-in-95">
            <div className="shrink-0 bg-rose-600 text-white px-4 py-3.5 sm:px-6 sm:py-4 flex justify-between items-center gap-3">
              <h2 className="font-black text-sm flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="truncate">Reportar Avaria de Equipamento</span>
              </h2>
              <button
                type="button"
                onClick={() => setAvariaModalBooking(null)}
                className="p-1 rounded-lg text-rose-100 hover:text-white hover:bg-rose-700/60 cursor-pointer shrink-0"
                aria-label="Fechar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmarDevolucaoComAvaria} className="flex flex-col flex-1 min-h-0">
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs space-y-0.5">
                <div className="font-black text-slate-900">
                  {avariaModalBooking.equipmentType || 'Tablet'} (
                  {avariaModalBooking.quantity ?? avariaModalBooking.tablets} un.) — Turma{' '}
                  {avariaModalBooking.turma}
                </div>
                <div className="text-[11px] text-slate-600">
                  Docente: <strong>{formatarPrimeiroEUltimoNome(avariaModalBooking.professor)}</strong> •{' '}
                  {avariaModalBooking.aula}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1.5">
                  Atalhos Rápidos de Avaria
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {INCIDENT_QUICK_CHIPS.map(chip => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() =>
                        setAvariaDescricao(prev =>
                          prev.trim() ? `${prev.trim()}; ${chip}` : chip
                        )
                      }
                      className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      + {chip}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                  Descrição da avaria *
                </label>
                <textarea
                  required
                  rows={3}
                  value={avariaDescricao}
                  onChange={e => setAvariaDescricao(e.target.value)}
                  placeholder="Ex: Tablet 04 com tela trincada ou carregador faltando..."
                  className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-rose-500 text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                  Unidades avariadas (alterar para Quebrado/Avariado)
                </label>
                <input
                  type="number"
                  min={0}
                  max={Math.max(1, avariaModalBooking.quantity ?? avariaModalBooking.tablets ?? 1)}
                  value={avariaQuantidade}
                  onChange={e =>
                    setAvariaQuantidade(
                      Math.max(
                        0,
                        Math.min(
                          Math.max(1, avariaModalBooking.quantity ?? avariaModalBooking.tablets ?? 1),
                          parseInt(e.target.value, 10) || 0
                        )
                      )
                    )
                  }
                  className="w-full p-2.5 text-xs border border-rose-300 rounded-xl focus:ring-2 focus:ring-rose-500 font-bold text-rose-900 bg-rose-50/40"
                />
                {(() => {
                  const eqType = avariaModalBooking.equipmentType || 'Tablet';
                  const currentFree = getActiveCapacityForType(eqType);
                  const deducted = Math.min(currentFree, Math.max(0, avariaQuantidade));
                  return (
                    <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
                      {deducted > 0 ? (
                        <>
                          Atualização no inventário central:{' '}
                          <strong className="text-rose-700">
                            {deducted} unidade(s) de {eqType}
                          </strong>{' '}
                          passarão para <strong>Quebrado/Avariado</strong> (Em uso:{' '}
                          <strong>{currentFree}</strong> →{' '}
                          <strong className="text-rose-700">{currentFree - deducted}</strong>) com alerta à{' '}
                          <strong>Gestão</strong>.
                        </>
                      ) : (
                        <>
                          Sem alteração no saldo (apenas registro e notificação à <strong>Gestão</strong>).
                        </>
                      )}
                    </p>
                  );
                })()}
              </div>

              </div>

              <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setAvariaModalBooking(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 cursor-pointer transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={avariaSalvando}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 shadow-xs cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5 transition-colors"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>{avariaSalvando ? 'Registrando...' : 'Reportar Avaria'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
