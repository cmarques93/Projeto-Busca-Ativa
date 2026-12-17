import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  BookOpen,
  Building2,
  Calendar,
  CalendarCheck2,
  Check,
  CheckCircle2,
  CheckSquare,
  ClipboardCheck,
  Download,
  Edit2,
  ExternalLink,
  FileSpreadsheet,
  GraduationCap,
  Lock,
  Mail,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Unlock,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  AcademicYearStatus,
  School,
  SchoolClass,
  SchoolYearAccessProfile,
  UserAccount,
  UserRole,
  UserSession,
  getSchoolAcademicCycle,
  isValidEmailFormat,
  normalizeEmail,
} from '../types';
import { getRoleLabel, storageService } from '../data/storageService';
import { firestoreService, buildDeterministicUserId } from '../lib/firestoreService';
import { matchesAcademicYear } from '../lib/academicYearState';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import {
  archiveAcademicYear2026,
  releaseAcademicYear2027,
  reopenAcademicYear2026,
} from '../lib/masterGovernanceService';
import { autoLinkTeacherToPendingDemands } from '../utils/timetableEngine';
import { registrarAuditoria } from '../lib/auditService';
import { tutoriaFirestoreService } from '../lib/tutoriaFirestoreService';
import type { MainModuleType } from './Header';
import { YearTransitionClassesStudentsSection } from './YearTransitionClassesStudentsSection';

export interface YearTransitionTabProps {
  school: School;
  currentUser: UserSession;
  allUsers: UserAccount[];
  classes: SchoolClass[];
  activeAcademicYear: number;
  onUsersUpdated: (nextUsers: UserAccount[]) => void;
  onSchoolUpdated: (nextSchool: School) => void;
  onChangeAcademicYear?: (year: number) => void;
  onNavigateToModule?: (module: MainModuleType, targetYear?: number) => void;
  onRefresh: () => void;
  showToast: (texto: string, tipo?: 'sucesso' | 'erro', duracao?: number) => void;
}

interface ParsedStaffImportRow {
  rowNumber: number;
  name: string;
  email: string;
  role: UserRole;
  area?: string;
  disciplines: string[];
  weeklyLimit?: number;
  isAeeSpecialist: boolean;
  notes?: string;
  warning?: string;
  alreadyExistsIn2027?: boolean;
}

const DEFAULT_DISCIPLINES_CATALOG = [
  'Língua Portuguesa',
  'Matemática',
  'Ciências',
  'História',
  'Geografia',
  'Arte',
  'Educação Física',
  'Língua Inglesa',
  'Biologia',
  'Física',
  'Química',
  'Sociologia',
  'Filosofia',
  'Projeto de Vida',
  'Eletiva',
  'Orientação de Estudos',
  'Tecnologia e Inovação',
  'Redação e Leitura',
  'Educação Financeira',
  'Sala de Recursos / AEE',
];

const AREA_OPTIONS = [
  { value: '', label: 'Não informada' },
  { value: 'LGG', label: 'Linguagens (LGG)' },
  { value: 'MAT', label: 'Matemática (MAT)' },
  { value: 'CNT', label: 'Ciências da Natureza (CNT)' },
  { value: 'CHS', label: 'Ciências Humanas (CHS)' },
  { value: 'AEE', label: 'Educação Especial / AEE' },
  { value: 'OUT', label: 'Outros / Gestão' },
];

function getStatusBadge(status: AcademicYearStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'vigente':
      return {
        label: 'Vigente',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    case 'arquivado':
      return {
        label: 'Arquivado • Somente Consulta',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'liberado':
      return {
        label: 'Liberado (Em Preparação)',
        className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
      };
    case 'bloqueado':
    default:
      return {
        label: 'Bloqueado',
        className: 'bg-slate-100 text-slate-600 border-slate-200',
      };
  }
}

function getRoleShortLabel(role: UserRole): string {
  switch (role) {
    case 'admin_escola':
    case 'admin':
      return 'Direção / Admin';
    case 'gestao_paac':
      return 'Coordenação / PAAC';
    case 'aoe':
      return 'AOE / Secretaria';
    case 'professor':
      return 'Professor';
    default:
      return role;
  }
}

function normalizeHeaderKey(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function parseRoleFromSpreadsheet(raw: string): UserRole {
  const norm = normalizeHeaderKey(raw);
  if (norm.includes('diret') || norm.includes('admin')) return 'admin_escola';
  if (norm.includes('paac') || norm.includes('coord') || norm.includes('gest')) return 'gestao_paac';
  if (norm.includes('aoe') || norm.includes('secret') || norm.includes('agente')) return 'aoe';
  return 'professor';
}

function parseAreaFromSpreadsheet(raw: string): string | undefined {
  const up = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
  if (!up) return undefined;
  if (up.includes('LGG') || up.includes('LINGUAG')) return 'LGG';
  if (up.includes('MAT')) return 'MAT';
  if (up.includes('CNT') || up.includes('NATUR')) return 'CNT';
  if (up.includes('CHS') || up.includes('HUMAN')) return 'CHS';
  if (up.includes('AEE') || up.includes('ESPECIAL')) return 'AEE';
  return 'OUT';
}

function parseBooleanFlag(raw: unknown): boolean {
  const norm = normalizeHeaderKey(String(raw || ''));
  return ['sim', 's', 'true', '1', 'x', 'yes', 'aee', 'paee'].includes(norm);
}

function formatDateTimeBr(iso?: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const YearTransitionTab: React.FC<YearTransitionTabProps> = ({
  school,
  currentUser,
  allUsers,
  classes,
  activeAcademicYear,
  onUsersUpdated,
  onSchoolUpdated,
  onChangeAcademicYear,
  onNavigateToModule,
  onRefresh,
  showToast,
}) => {
  const isUniversalMaster =
    currentUser?.role === 'super_admin' ||
    currentUser?.baseRole === 'super_admin' ||
    currentUser?.isUniversal === true ||
    currentUser?.isMasterAccount === true;

  const cycle = useMemo(() => getSchoolAcademicCycle(school), [school]);
  const protocol2026 = school?.archivedProtocols?.['2026'];

  // === Refs para rolagem direta a partir do Checklist de Prontidão 2027 ===
  const classesSectionRef = useRef<HTMLDivElement | null>(null);
  const staffSectionRef = useRef<HTMLDivElement | null>(null);

  // === Indicadores em tempo real do Checklist de Prontidão 2027 ===
  const [counts2027, setCounts2027] = useState<{
    classes2027Count: number;
    students2027Count: number;
    dua2027Count: number;
  }>(() => {
    const c27 = storageService.getClasses(school?.id, 2027);
    const s27 = storageService
      .getStudents(undefined, school?.id, 2027)
      .filter(s => s.status !== 'transferido' && s.status !== 'concluinte');
    return {
      classes2027Count: c27.length,
      students2027Count: s27.length,
      dua2027Count: s27.filter(s => s.duaEnabled).length,
    };
  });

  const [readinessRemote, setReadinessRemote] = useState<{
    hasMatrix2027: boolean;
    hasCalendar2027: boolean;
    scheduleCells2027: number;
    tutoriaVagas2027: number;
  }>(() => {
    const ws27 = storageService.getTimetableWorkspace(school?.id, 2027);
    const vagas27 = tutoriaFirestoreService.getCachedVagas(school?.id, 2027);
    return {
      hasMatrix2027:
        (ws27?.gradeCurriculum?.length || 0) > 0 || (ws27?.matrix?.length || 0) > 0,
      hasCalendar2027: storageService.hasConfiguredSchoolCalendar(school?.id, 2027),
      scheduleCells2027: ws27?.cells?.length || 0,
      tutoriaVagas2027: vagas27.length,
    };
  });

  const handleCounts2027Change = useCallback(
    (next: { classes2027Count: number; students2027Count: number; dua2027Count: number }) => {
      setCounts2027(prev =>
        prev.classes2027Count === next.classes2027Count &&
        prev.students2027Count === next.students2027Count &&
        prev.dua2027Count === next.dua2027Count
          ? prev
          : next
      );
    },
    []
  );

  useEffect(() => {
    let active = true;
    const sId = school?.id;
    const wsLocal = storageService.getTimetableWorkspace(sId, 2027);
    const calLocal = storageService.hasConfiguredSchoolCalendar(sId, 2027);

    setReadinessRemote(prev => ({
      ...prev,
      hasMatrix2027:
        (wsLocal?.gradeCurriculum?.length || 0) > 0 || (wsLocal?.matrix?.length || 0) > 0,
      hasCalendar2027: calLocal,
      scheduleCells2027: wsLocal?.cells?.length || 0,
    }));

    const unsubVagas = tutoriaFirestoreService.subscribeVagas(
      sId,
      vagas => {
        if (!active) return;
        setReadinessRemote(prev => ({ ...prev, tutoriaVagas2027: vagas.length }));
      },
      2027
    );

    if (!isDemoModeActive() && sId) {
      Promise.all([
        firestoreService.getTimetableWorkspace(sId, 2027).catch(() => null),
        firestoreService.getSchoolCalendar(sId, 2027).catch(() => null),
      ]).then(([wsRemote, calRemote]) => {
        if (!active) return;
        setReadinessRemote(prev => ({
          ...prev,
          hasMatrix2027:
            prev.hasMatrix2027 ||
            (wsRemote?.gradeCurriculum?.length || 0) > 0 ||
            (wsRemote?.matrix?.length || 0) > 0,
          hasCalendar2027:
            prev.hasCalendar2027 ||
            Boolean(
              calRemote &&
                (calRemote.year === 2027 ||
                  (calRemote.bimesters || []).some(b =>
                    String(b.startDate || '').startsWith('2027')
                  ))
            ),
          scheduleCells2027: Math.max(prev.scheduleCells2027, wsRemote?.cells?.length || 0),
        }));
      });
    }

    return () => {
      active = false;
      unsubVagas();
    };
  }, [school?.id]);

  // === Estados de ação nos Anos Letivos ===
  const [isArchiveConfirmOpen, setIsArchiveConfirmOpen] = useState(false);
  const [archiveConfirmChecked, setArchiveConfirmChecked] = useState(false);
  const [isArchiving2026, setIsArchiving2026] = useState(false);

  const [isReleasing2027, setIsReleasing2027] = useState(false);
  const [perfilAcesso2027, setPerfilAcesso2027] = useState<SchoolYearAccessProfile>(
    cycle.perfilAcesso2027
  );

  const [isReopenModalOpen, setIsReopenModalOpen] = useState(false);
  const [reopenJustification, setReopenJustification] = useState('');
  const [isReopening2026, setIsReopening2026] = useState(false);

  // === Equipe isolada por escola + anoLetivo ===
  const schoolUsers = useMemo(
    () =>
      (Array.isArray(allUsers) ? allUsers : []).filter(
        u => !u?.isUniversal && u?.role !== 'super_admin' && (!u?.schoolId || u.schoolId === school?.id)
      ),
    [allUsers, school?.id]
  );

  const staff2026 = useMemo(
    () =>
      schoolUsers
        .filter(u => matchesAcademicYear(u.anoLetivo, 2026))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [schoolUsers]
  );

  const staff2027 = useMemo(
    () =>
      schoolUsers
        .filter(u => matchesAcademicYear(u.anoLetivo, 2027))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [schoolUsers]
  );

  const renewed2026Ids = useMemo(() => {
    const ids = new Set<string>();
    const emails2027 = new Set<string>();
    const names2027 = new Set<string>();
    for (const u of staff2027) {
      if (u.renovadoDeUserId) ids.add(u.renovadoDeUserId);
      const em = normalizeEmail(u.email);
      if (em) emails2027.add(em);
      names2027.add(u.name.trim().toLowerCase());
    }
    const matched = new Set<string>();
    for (const u26 of staff2026) {
      const em26 = normalizeEmail(u26.email);
      if (
        ids.has(u26.id) ||
        (em26 && emails2027.has(em26)) ||
        names2027.has(u26.name.trim().toLowerCase())
      ) {
        matched.add(u26.id);
      }
    }
    return matched;
  }, [staff2026, staff2027]);

  // === Sub-seção ativa dentro da Equipe 2027 ===
  const [staffSection, setStaffSection] = useState<'equipe_2027' | 'renovar_2026'>('equipe_2027');

  // === Renovação 2026 -> 2027 ===
  const [renewSearch, setRenewSearch] = useState('');
  const [renewRoleFilter, setRenewRoleFilter] = useState<'todos' | UserRole>('todos');
  const [selected2026Ids, setSelected2026Ids] = useState<string[]>(() =>
    staff2026.filter(u => u.active !== false && !renewed2026Ids.has(u.id)).map(u => u.id)
  );
  const [isRenewing, setIsRenewing] = useState(false);

  const filteredStaff2026 = useMemo(() => {
    const q = renewSearch.trim().toLowerCase();
    return staff2026.filter(u => {
      if (renewRoleFilter !== 'todos' && u.role !== renewRoleFilter) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.disciplines || []).some(d => d.toLowerCase().includes(q))
      );
    });
  }, [staff2026, renewSearch, renewRoleFilter]);

  const toggleSelect2026 = (id: string) => {
    setSelected2026Ids(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleSelectAllPending2026 = () => {
    const pendingIds = filteredStaff2026
      .filter(u => u.active !== false && !renewed2026Ids.has(u.id))
      .map(u => u.id);
    setSelected2026Ids(pendingIds);
  };

  // === Lista & Validação da Equipe 2027 ===
  const [staff2027Search, setStaff2027Search] = useState('');
  const [staff2027RoleFilter, setStaff2027RoleFilter] = useState<'todos' | UserRole>('todos');
  const [onlyMissingEmail2027, setOnlyMissingEmail2027] = useState(false);

  const missingEmail2027Users = useMemo(
    () => staff2027.filter(u => u.active !== false && !isValidEmailFormat(u.email)),
    [staff2027]
  );

  const filteredStaff2027 = useMemo(() => {
    const q = staff2027Search.trim().toLowerCase();
    return staff2027.filter(u => {
      if (staff2027RoleFilter !== 'todos' && u.role !== staff2027RoleFilter) return false;
      if (onlyMissingEmail2027 && isValidEmailFormat(u.email)) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.disciplines || []).some(d => d.toLowerCase().includes(q))
      );
    });
  }, [staff2027, staff2027Search, staff2027RoleFilter, onlyMissingEmail2027]);

  // === Modal Individual de Cadastro / Edição 2027 ===
  const [isStaffModalOpen, setIsStaffModalOpen] = useState(false);
  const [editing2027User, setEditing2027User] = useState<UserAccount | null>(null);
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formRole, setFormRole] = useState<UserRole>('professor');
  const [formIsAee, setFormIsAee] = useState(false);
  const [formArea, setFormArea] = useState('');
  const [formDisciplines, setFormDisciplines] = useState<string[]>([]);
  const [formCustomDiscipline, setFormCustomDiscipline] = useState('');
  const [formWeeklyLimit, setFormWeeklyLimit] = useState<number>(32);
  const [formNotes, setFormNotes] = useState('');
  const [isSavingStaff, setIsSavingStaff] = useState(false);

  // === Importação em Lote CSV/XLSX 2027 ===
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importPreviewRows, setImportPreviewRows] = useState<ParsedStaffImportRow[] | null>(null);
  const [importFileName, setImportFileName] = useState('');
  const [isImportingBatch, setIsImportingBatch] = useState(false);

  // Catálogo dinâmico combinando padrão + disciplinas já cadastradas na matriz 2027
  const disciplineCatalog = useMemo(() => {
    const ws2027 = storageService.getTimetableWorkspace(school.id, 2027);
    const fromMatrix = new Set<string>(DEFAULT_DISCIPLINES_CATALOG);
    (ws2027?.gradeCurriculum || []).forEach(g => {
      if (g.discipline?.trim()) fromMatrix.add(g.discipline.trim());
    });
    (ws2027?.matrix || []).forEach(m => {
      if (m.discipline?.trim()) fromMatrix.add(m.discipline.trim());
    });
    return Array.from(fromMatrix).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [school.id]);

  // === Helper de vínculo automático na Grade 2027 ===
  const runAutoLinkOn2027Timetable = async (
    targetAccounts: UserAccount[]
  ): Promise<{ linkedDemands: number; linkedLessons: number; filledSlots: number }> => {
    const teachingUsers = targetAccounts.filter(
      u => u.active !== false && (u.role === 'professor' || u.role === 'gestao_paac')
    );
    if (teachingUsers.length === 0) {
      return { linkedDemands: 0, linkedLessons: 0, filledSlots: 0 };
    }

    let ws2027 = storageService.getTimetableWorkspace(school.id, 2027);
    const classes2027 = storageService.getClasses(school.id, 2027);
    const effectiveClasses = classes2027.length > 0 ? classes2027 : classes;

    let anyChanged = false;
    let totalDemands = 0;
    let totalLessons = 0;
    let totalSlots = 0;

    for (const acc of teachingUsers) {
      const result = autoLinkTeacherToPendingDemands(ws2027, effectiveClasses, acc);
      if (result.changed) {
        ws2027 = result.workspace;
        anyChanged = true;
      }
      totalDemands += result.linkedDemandsCount;
      totalLessons += result.linkedLessonsCount;
      totalSlots += result.filledSlotsCount;
    }

    if (anyChanged) {
      storageService.saveTimetableWorkspace(ws2027, true, school.id, 2027);
      if (!isDemoModeActive()) {
        await firestoreService.saveTimetableWorkspace(ws2027, school.id, 2027).catch(() => {});
      }
    }

    return {
      linkedDemands: totalDemands,
      linkedLessons: totalLessons,
      filledSlots: totalSlots,
    };
  };

  // === Handlers de Status de Ano Letivo ===
  const handleConfirmArchive2026 = async () => {
    if (!archiveConfirmChecked) return;
    setIsArchiving2026(true);
    try {
      const { school: updatedSchool, protocol } = await archiveAcademicYear2026({
        school,
        operatorName: currentUser.name,
      });
      onSchoolUpdated(updatedSchool);
      setIsArchiveConfirmOpen(false);
      setArchiveConfirmChecked(false);
      onRefresh();
      showToast(
        `Ano 2026 arquivado em modo somente consulta! Backup JSON baixado e protocolo ${protocol.protocol} registrado.`,
        'sucesso',
        6500
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao arquivar ano letivo 2026.', 'erro');
    } finally {
      setIsArchiving2026(false);
    }
  };

  const handleRelease2027 = async (promoteToVigente = false) => {
    setIsReleasing2027(true);
    try {
      const updatedSchool = await releaseAcademicYear2027({
        school,
        operatorName: currentUser.name,
        perfilAcesso2027,
        promoteToVigente,
      });
      onSchoolUpdated(updatedSchool);
      onRefresh();
      showToast(
        promoteToVigente
          ? 'Ano Letivo 2027 definido como Vigente! Toda a escola pode operar no novo ciclo.'
          : 'Ano Letivo 2027 liberado para preparação! Você já pode alternar para 2027 sem afetar 2026.',
        'sucesso',
        5500
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao liberar ano letivo 2027.', 'erro');
    } finally {
      setIsReleasing2027(false);
    }
  };

  const handleConfirmReopen2026 = async () => {
    if (!reopenJustification.trim()) {
      showToast('Informe a justificativa para reabrir 2026.', 'erro');
      return;
    }
    setIsReopening2026(true);
    try {
      const updatedSchool = await reopenAcademicYear2026({
        school,
        operatorName: currentUser.name,
        justification: reopenJustification,
      });
      onSchoolUpdated(updatedSchool);
      setIsReopenModalOpen(false);
      setReopenJustification('');
      onRefresh();
      showToast(
        'Ano 2026 reaberto para ajuste pontual com registro de auditoria.',
        'sucesso',
        5500
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao reabrir ano 2026.', 'erro');
    } finally {
      setIsReopening2026(false);
    }
  };

  // === Handler de Renovação em Lote 2026 -> 2027 ===
  const handleRenewSelectedTo2027 = async () => {
    const selectedUsers = staff2026.filter(
      u => selected2026Ids.includes(u.id) && !renewed2026Ids.has(u.id)
    );
    if (selectedUsers.length === 0) {
      showToast('Selecione ao menos um servidor de 2026 ainda não renovado em 2027.', 'erro');
      return;
    }

    setIsRenewing(true);
    try {
      const nowIso = new Date().toISOString();
      const createdClones: UserAccount[] = selectedUsers.map((src, idx) => ({
        id: src.email
          ? buildDeterministicUserId(src.email, 2027)
          : `usr-2027-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        name: src.name,
        username: normalizeEmail(src.email) || src.username,
        email: src.email ? normalizeEmail(src.email) : undefined,
        role: src.role,
        roleLabel: src.roleLabel || getRoleLabel(src.role),
        createdAt: nowIso,
        active: true,
        notes: src.notes || '',
        schoolId: school.id,
        anoLetivo: 2027,
        renovadoDeUserId: src.id,
        renovadoEm: nowIso,
        isAeeSpecialist: src.isAeeSpecialist ? true : undefined,
        area: src.area,
        disciplines: Array.isArray(src.disciplines) ? [...src.disciplines] : undefined,
        weeklyLimit: src.weeklyLimit,
      }));

      const nextAllUsers = [...allUsers, ...createdClones];
      storageService.setUsers(nextAllUsers);
      for (const clone of createdClones) {
        await firestoreService.saveUser(clone, school.id);
      }

      const linkStats = await runAutoLinkOn2027Timetable(createdClones);

      void registrarAuditoria(
        'RENOVOU_EQUIPE_2026_PARA_2027',
        'virada_ano_letivo',
        `${school.id}_2027`,
        `Renovação de ${createdClones.length} servidor(es) de 2026 para 2027 por ${currentUser.name}.${
          linkStats.linkedDemands > 0
            ? ` Vínculo automático na grade 2027: ${linkStats.linkedDemands} demanda(s) (${linkStats.linkedLessons} aulas) e ${linkStats.filledSlots} horário(s) preenchidos.`
            : ''
        }`,
        { schoolId: school.id }
      );

      onUsersUpdated(nextAllUsers);
      setSelected2026Ids([]);
      setStaffSection('equipe_2027');
      onRefresh();

      const linkMsg =
        linkStats.linkedDemands > 0 || linkStats.filledSlots > 0
          ? ` Grade 2027: ${linkStats.linkedDemands} demanda(s) vinculada(s) e ${linkStats.filledSlots} horário(s) preenchido(s) automaticamente.`
          : '';
      showToast(
        `${createdClones.length} servidor(es) renovado(s) para 2027 preservando o histórico de 2026!${linkMsg}`,
        'sucesso',
        6500
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao renovar equipe para 2027.', 'erro');
    } finally {
      setIsRenewing(false);
    }
  };

  // === Handlers do Modal Individual 2027 ===
  const openNewStaff2027Modal = () => {
    setEditing2027User(null);
    setFormName('');
    setFormEmail('');
    setFormRole('professor');
    setFormIsAee(false);
    setFormArea('');
    setFormDisciplines([]);
    setFormCustomDiscipline('');
    setFormWeeklyLimit(32);
    setFormNotes('');
    setIsStaffModalOpen(true);
  };

  const openEditStaff2027Modal = (user: UserAccount) => {
    setEditing2027User(user);
    setFormName(user.name);
    setFormEmail(user.email || '');
    setFormRole(user.role);
    setFormIsAee(Boolean(user.isAeeSpecialist));
    setFormArea(user.area || '');
    setFormDisciplines(Array.isArray(user.disciplines) ? [...user.disciplines] : []);
    setFormCustomDiscipline('');
    setFormWeeklyLimit(typeof user.weeklyLimit === 'number' && user.weeklyLimit > 0 ? user.weeklyLimit : 32);
    setFormNotes(user.notes || '');
    setIsStaffModalOpen(true);
  };

  const toggleFormDiscipline = (disc: string) => {
    setFormDisciplines(prev =>
      prev.includes(disc) ? prev.filter(d => d !== disc) : [...prev, disc]
    );
  };

  const handleAddCustomDiscipline = () => {
    const clean = formCustomDiscipline.trim();
    if (!clean) return;
    if (!formDisciplines.includes(clean)) {
      setFormDisciplines(prev => [...prev, clean]);
    }
    setFormCustomDiscipline('');
  };

  const handleSaveStaff2027 = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = formName.trim();
    const cleanEmail = normalizeEmail(formEmail);
    if (!cleanName) {
      showToast('Informe o nome completo do servidor.', 'erro');
      return;
    }
    if (!isValidEmailFormat(cleanEmail)) {
      showToast('Informe um e-mail Google válido para o acesso em 2027.', 'erro');
      return;
    }

    // Impede duplicidade de e-mail dentro de 2027 na mesma escola
    const duplicateIn2027 = staff2027.find(
      u => u.id !== editing2027User?.id && normalizeEmail(u.email) === cleanEmail
    );
    if (duplicateIn2027) {
      showToast(`O e-mail ${cleanEmail} já está cadastrado em 2027 para ${duplicateIn2027.name}.`, 'erro');
      return;
    }

    setIsSavingStaff(true);
    try {
      const isTeaching = formRole === 'professor' || formRole === 'gestao_paac';
      const nowIso = new Date().toISOString();
      const payload: UserAccount = {
        ...(editing2027User || {
          id: buildDeterministicUserId(cleanEmail, 2027),
          createdAt: nowIso,
          active: true,
        }),
        name: cleanName,
        username: cleanEmail,
        email: cleanEmail,
        role: formRole,
        roleLabel: getRoleLabel(formRole),
        schoolId: school.id,
        anoLetivo: 2027,
        isAeeSpecialist: formIsAee ? true : undefined,
        area: isTeaching || formIsAee ? formArea || undefined : undefined,
        disciplines: isTeaching ? formDisciplines : undefined,
        weeklyLimit: isTeaching ? Math.max(1, Number(formWeeklyLimit) || 32) : undefined,
        notes: formNotes.trim() || '',
      };

      const nextAllUsers = editing2027User
        ? allUsers.map(u => (u.id === editing2027User.id ? payload : u))
        : [...allUsers, payload];

      storageService.setUsers(nextAllUsers);
      await firestoreService.saveUser(payload, school.id);

      const linkStats = await runAutoLinkOn2027Timetable([payload]);

      void registrarAuditoria(
        editing2027User ? 'EDITOU_SERVIDOR_2027' : 'CADASTROU_SERVIDOR_2027',
        'virada_ano_letivo',
        payload.id,
        `${editing2027User ? 'Atualizou' : 'Cadastrou'} ${payload.name} (${getRoleShortLabel(payload.role)} • ${cleanEmail}) na equipe 2027.${
          linkStats.linkedDemands > 0
            ? ` Vínculo automático na grade 2027: ${linkStats.linkedDemands} demanda(s) e ${linkStats.filledSlots} horário(s).`
            : ''
        }`,
        { schoolId: school.id }
      );

      onUsersUpdated(nextAllUsers);
      setIsStaffModalOpen(false);
      setEditing2027User(null);
      onRefresh();

      const linkMsg =
        linkStats.linkedDemands > 0 || linkStats.filledSlots > 0
          ? ` Vínculo automático em 2027: ${linkStats.linkedDemands} demanda(s) (${linkStats.linkedLessons} aulas) e ${linkStats.filledSlots} horário(s) preenchido(s).`
          : '';
      showToast(
        `${payload.name} ${editing2027User ? 'atualizado(a)' : 'cadastrado(a)'} na equipe 2027!${linkMsg}`,
        'sucesso',
        linkMsg ? 6500 : 4000
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao salvar servidor em 2027.', 'erro');
    } finally {
      setIsSavingStaff(false);
    }
  };

  const handleDelete2027Staff = async (user: UserAccount) => {
    try {
      const nextAllUsers = allUsers.filter(u => u.id !== user.id);
      storageService.setUsers(nextAllUsers);
      await firestoreService.deleteUser(user.id, user.linkedFromId);
      void registrarAuditoria(
        'REMOVEU_SERVIDOR_2027',
        'virada_ano_letivo',
        user.id,
        `Removeu ${user.name} (${user.email || 'sem e-mail'}) do quadro da equipe 2027.`,
        { schoolId: school.id }
      );
      onUsersUpdated(nextAllUsers);
      onRefresh();
      showToast(`${user.name} removido(a) da equipe 2027 (histórico de 2026 preservado).`, 'sucesso');
    } catch (err: any) {
      showToast(err?.message || 'Erro ao remover servidor de 2027.', 'erro');
    }
  };

  // === Handlers de Planilha CSV/XLSX 2027 ===
  const handleDownloadTemplateXlsx = () => {
    const sampleRows = [
      {
        Nome: 'Maria Silva',
        'Email Google': 'maria.silva@professor.educacao.sp.gov.br',
        Perfil: 'Professor',
        Area: 'LGG',
        Disciplinas: 'Língua Portuguesa; Redação e Leitura',
        'Carga Semanal': 32,
        'Especialista AEE': 'Não',
        Observacoes: 'Efetivo PEI',
      },
      {
        Nome: 'Carlos Oliveira',
        'Email Google': 'carlos.oliveira@professor.educacao.sp.gov.br',
        Perfil: 'PAAC',
        Area: 'MAT',
        Disciplinas: 'Matemática',
        'Carga Semanal': 24,
        'Especialista AEE': 'Não',
        Observacoes: 'Coordenação de Área',
      },
      {
        Nome: 'Ana Beatriz Souza',
        'Email Google': 'ana.souza@educacao.sp.gov.br',
        Perfil: 'Professor',
        Area: 'AEE',
        Disciplinas: 'Sala de Recursos / AEE',
        'Carga Semanal': 32,
        'Especialista AEE': 'Sim',
        Observacoes: 'Especialista PAEE',
      },
      {
        Nome: 'João Pereira',
        'Email Google': 'joao.pereira@educacao.sp.gov.br',
        Perfil: 'AOE',
        Area: 'OUT',
        Disciplinas: '',
        'Carga Semanal': '',
        'Especialista AEE': 'Não',
        Observacoes: 'Secretaria / Portaria',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Equipe_2027');
    XLSX.writeFile(wb, 'modelo_equipe_2027.xlsx');
  };

  const handleSpreadsheetFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
        defval: '',
      });

      if (!rawRows || rawRows.length === 0) {
        showToast('A planilha está vazia. Utilize o modelo oficial (.xlsx).', 'erro');
        return;
      }

      const existing2027Emails = new Set(
        staff2027.map(u => normalizeEmail(u.email)).filter(Boolean)
      );

      const parsed: ParsedStaffImportRow[] = [];
      rawRows.forEach((row, index) => {
        const mapped: Record<string, string> = {};
        Object.entries(row).forEach(([k, v]) => {
          mapped[normalizeHeaderKey(k)] = String(v ?? '').trim();
        });

        const name = mapped.nome || mapped.nomecompleto || mapped.servidor || mapped.professor || '';
        if (!name) return;

        const rawEmail =
          mapped.emailgoogle || mapped.email || mapped.contagoogle || mapped.correio || '';
        const email = normalizeEmail(rawEmail);
        const role = parseRoleFromSpreadsheet(
          mapped.perfil || mapped.funcao || mapped.cargo || mapped.role || 'professor'
        );
        const area = parseAreaFromSpreadsheet(mapped.area || mapped.areaconhecimento || '');
        const rawDiscs =
          mapped.disciplinas || mapped.habilitacoes || mapped.componentes || mapped.disciplina || '';
        const disciplines = rawDiscs
          ? rawDiscs
              .split(/[;,/|]+/)
              .map(s => s.trim())
              .filter(Boolean)
          : [];
        const rawWeekly = Number(
          mapped.cargasemanal || mapped.cargahoraria || mapped.limitesemanal || mapped.aulas || ''
        );
        const weeklyLimit =
          Number.isFinite(rawWeekly) && rawWeekly > 0 ? Math.min(50, Math.round(rawWeekly)) : undefined;
        const isAeeSpecialist = parseBooleanFlag(
          mapped.especialistaaee || mapped.aee || mapped.paee || ''
        );
        const notes = mapped.observacoes || mapped.obs || mapped.notas || '';

        const alreadyExistsIn2027 = Boolean(email && existing2027Emails.has(email));
        let warning: string | undefined;
        if (!email || !isValidEmailFormat(email)) {
          warning = 'Sem e-mail Google válido (ficará em alerta de acesso)';
        } else if (alreadyExistsIn2027) {
          warning = 'E-mail já cadastrado em 2027 (será ignorado)';
        }

        parsed.push({
          rowNumber: index + 2,
          name,
          email: isValidEmailFormat(email) ? email : '',
          role,
          area,
          disciplines,
          weeklyLimit:
            role === 'professor' || role === 'gestao_paac' ? weeklyLimit || 32 : undefined,
          isAeeSpecialist,
          notes,
          warning,
          alreadyExistsIn2027,
        });
      });

      if (parsed.length === 0) {
        showToast('Nenhum servidor válido encontrado na planilha.', 'erro');
        return;
      }

      setImportFileName(file.name);
      setImportPreviewRows(parsed);
    } catch (err: any) {
      showToast(err?.message || 'Não foi possível ler o arquivo CSV/XLSX.', 'erro');
    }
  };

  const handleConfirmBatchImport = async () => {
    if (!importPreviewRows || importPreviewRows.length === 0) return;
    const importable = importPreviewRows.filter(r => !r.alreadyExistsIn2027);
    if (importable.length === 0) {
      showToast('Todos os registros da planilha já estão cadastrados em 2027.', 'erro');
      return;
    }

    setIsImportingBatch(true);
    try {
      const nowIso = new Date().toISOString();
      const newUsers: UserAccount[] = importable.map((row, idx) => ({
        id: `usr-2027-imp-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        name: row.name,
        username:
          row.email ||
          row.name
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, '.'),
        email: row.email || undefined,
        role: row.role,
        roleLabel: getRoleLabel(row.role),
        createdAt: nowIso,
        active: true,
        notes: row.notes || '',
        schoolId: school.id,
        anoLetivo: 2027,
        isAeeSpecialist: row.isAeeSpecialist ? true : undefined,
        area: row.area,
        disciplines: row.disciplines.length > 0 ? row.disciplines : undefined,
        weeklyLimit: row.weeklyLimit,
      }));

      const nextAllUsers = [...allUsers, ...newUsers];
      storageService.setUsers(nextAllUsers);
      for (const u of newUsers) {
        await firestoreService.saveUser(u, school.id);
      }

      const linkStats = await runAutoLinkOn2027Timetable(newUsers);

      void registrarAuditoria(
        'IMPORTOU_EQUIPE_2027_PLANILHA',
        'virada_ano_letivo',
        `${school.id}_2027`,
        `Importação em lote (${importFileName}): ${newUsers.length} servidor(es) adicionados em 2027.${
          linkStats.linkedDemands > 0
            ? ` Vínculo automático na grade 2027: ${linkStats.linkedDemands} demanda(s) e ${linkStats.filledSlots} horário(s).`
            : ''
        }`,
        { schoolId: school.id }
      );

      onUsersUpdated(nextAllUsers);
      setImportPreviewRows(null);
      setImportFileName('');
      onRefresh();

      const linkMsg =
        linkStats.linkedDemands > 0 || linkStats.filledSlots > 0
          ? ` Grade 2027: ${linkStats.linkedDemands} demanda(s) vinculada(s) e ${linkStats.filledSlots} horário(s) preenchido(s).`
          : '';
      showToast(
        `${newUsers.length} servidor(es) importado(s) para 2027!${linkMsg}`,
        'sucesso',
        6500
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao concluir importação da equipe 2027.', 'erro');
    } finally {
      setIsImportingBatch(false);
    }
  };

  const badge2026 = getStatusBadge(cycle.status2026);
  const badge2027 = getStatusBadge(cycle.status2027);

  // === Síntese dos 5 indicadores do Checklist de Prontidão 2027 ===
  const activeStaff2027Count = useMemo(
    () => staff2027.filter(u => u.active !== false).length,
    [staff2027]
  );
  const readinessItems = useMemo(() => {
    const staffReady = activeStaff2027Count > 0 && missingEmail2027Users.length === 0;
    const classesStudentsReady =
      counts2027.classes2027Count > 0 && counts2027.students2027Count > 0;
    const matrixReady = readinessRemote.hasMatrix2027;
    const calendarReady = readinessRemote.hasCalendar2027;
    const scheduleReady = readinessRemote.scheduleCells2027 > 0;
    const tutoriaReady = readinessRemote.tutoriaVagas2027 > 0;
    const scheduleAndTutoriaReady = scheduleReady && tutoriaReady;

    return {
      staffReady,
      classesStudentsReady,
      matrixReady,
      calendarReady,
      scheduleReady,
      tutoriaReady,
      scheduleAndTutoriaReady,
      completedCount: [
        staffReady,
        classesStudentsReady,
        matrixReady,
        calendarReady,
        scheduleAndTutoriaReady,
      ].filter(Boolean).length,
    };
  }, [activeStaff2027Count, missingEmail2027Users.length, counts2027, readinessRemote]);

  const handleOpen2027Module = (mod: MainModuleType) => {
    if (onNavigateToModule) {
      onNavigateToModule(mod, 2027);
      return;
    }
    if (onChangeAcademicYear && activeAcademicYear !== 2027) {
      onChangeAcademicYear(2027);
    }
  };

  return (
    <div className="space-y-6">
      {/* ================================================================= */}
      {/* BLOCO 0: CHECKLIST DE PRONTIDÃO DO ANO LETIVO 2027                */}
      {/* ================================================================= */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ClipboardCheck className="w-5 h-5 text-indigo-600" />
              Checklist de Prontidão — Ano Letivo 2027
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Acompanhe em tempo real o que já está configurado para o início de 2027 e acesse cada etapa diretamente.
            </p>
          </div>
          <div className="flex items-center gap-2.5 self-start sm:self-center">
            <div className="w-28 h-2 rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all duration-300"
                style={{ width: `${Math.round((readinessItems.completedCount / 5) * 100)}%` }}
              />
            </div>
            <span className="text-xs font-bold text-indigo-700 whitespace-nowrap">
              {readinessItems.completedCount}/5 prontos
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          {/* 1. Equipe 2027 */}
          <div
            className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
              missingEmail2027Users.length > 0
                ? 'border-amber-200 bg-amber-50/40'
                : readinessItems.staffReady
                ? 'border-emerald-200 bg-emerald-50/30'
                : 'border-slate-200 bg-slate-50/40'
            }`}
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  1. Equipe 2027
                </span>
                {missingEmail2027Users.length > 0 ? (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                ) : readinessItems.staffReady ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-600">
                    Pendente
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-700 font-semibold">
                {activeStaff2027Count} servidor(es) ativo(s)
              </p>
              {missingEmail2027Users.length > 0 ? (
                <p className="text-[11px] text-amber-800 font-medium">
                  {missingEmail2027Users.length} sem e-mail Google válido
                </p>
              ) : (
                <p className="text-[11px] text-slate-500">
                  {activeStaff2027Count > 0
                    ? 'Todos com e-mail validado'
                    : 'Renove ou importe a equipe'}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setStaffSection('equipe_2027');
                if (missingEmail2027Users.length > 0) setOnlyMissingEmail2027(true);
                staffSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-800 inline-flex items-center gap-1 self-start"
            >
              {missingEmail2027Users.length > 0 ? 'Corrigir e-mails' : 'Gerenciar equipe'}
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          {/* 2. Turmas & Estudantes 2027 */}
          <div
            className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
              readinessItems.classesStudentsReady
                ? 'border-emerald-200 bg-emerald-50/30'
                : 'border-slate-200 bg-slate-50/40'
            }`}
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  2. Turmas &amp; Alunos
                </span>
                {readinessItems.classesStudentsReady ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-600">
                    Pendente
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-700 font-semibold">
                {counts2027.classes2027Count} turma(s) • {counts2027.students2027Count} aluno(s)
              </p>
              <p className="text-[11px] text-slate-500">
                {counts2027.dua2027Count > 0
                  ? `${counts2027.dua2027Count} DUA/PAEE preservado(s)`
                  : 'Clone turmas e faça progressão'}
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                classesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-800 inline-flex items-center gap-1 self-start"
            >
              Abrir assistente
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          {/* 3. Matriz Curricular 2027 */}
          <div
            className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
              readinessItems.matrixReady
                ? 'border-emerald-200 bg-emerald-50/30'
                : 'border-slate-200 bg-slate-50/40'
            }`}
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  3. Matriz 2027
                </span>
                {readinessItems.matrixReady ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-600">
                    Pendente
                  </span>
                )}
              </div>
              <p className="text-[11px] font-semibold text-slate-700">
                {readinessItems.matrixReady ? 'Cadastrada' : 'Pendente'}
              </p>
              <p className="text-[11px] text-slate-500">
                {readinessItems.matrixReady
                  ? 'Disciplinas e cargas 2027 salvas'
                  : 'Importe a matriz .xlsx de 2027'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleOpen2027Module('grade_calendario')}
              className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-800 inline-flex items-center gap-1 self-start"
            >
              Abrir Matriz
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          {/* 4. Calendário Letivo 2027 */}
          <div
            className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
              readinessItems.calendarReady
                ? 'border-emerald-200 bg-emerald-50/30'
                : 'border-slate-200 bg-slate-50/40'
            }`}
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <CalendarCheck2 className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  4. Calendário 2027
                </span>
                {readinessItems.calendarReady ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-600">
                    Pendente
                  </span>
                )}
              </div>
              <p className="text-[11px] font-semibold text-slate-700">
                {readinessItems.calendarReady ? 'Configurado' : 'Pendente'}
              </p>
              <p className="text-[11px] text-slate-500">
                {readinessItems.calendarReady
                  ? 'Bimestres e dias letivos prontos'
                  : 'Defina bimestres e feriados'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleOpen2027Module('grade_calendario')}
              className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-800 inline-flex items-center gap-1 self-start"
            >
              Abrir Calendário
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          {/* 5. Grade Horária & Vagas de Tutoria 2027 */}
          <div
            className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
              readinessItems.scheduleAndTutoriaReady
                ? 'border-emerald-200 bg-emerald-50/30'
                : 'border-slate-200 bg-slate-50/40'
            }`}
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  5. Grade &amp; Tutoria
                </span>
                {readinessItems.scheduleAndTutoriaReady ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700">
                    Em montagem
                  </span>
                )}
              </div>
              <p className="text-[11px] font-semibold text-slate-700">
                {readinessItems.scheduleAndTutoriaReady ? 'Publicada' : 'Em montagem'}
              </p>
              <p className="text-[11px] text-slate-500">
                Grade: {readinessItems.scheduleReady ? `${readinessRemote.scheduleCells2027} aulas` : 'pendente'} • Tutoria: {readinessItems.tutoriaReady ? `${readinessRemote.tutoriaVagas2027} vaga(s)` : 'pendente'}
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => handleOpen2027Module('grade_calendario')}
                className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-800 inline-flex items-center gap-1"
              >
                Grade
                <ExternalLink className="w-3 h-3" />
              </button>
              <span className="text-slate-300 text-[10px]">•</span>
              <button
                type="button"
                onClick={() => handleOpen2027Module('tutoria')}
                className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-800 inline-flex items-center gap-1"
              >
                Tutoria
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ================================================================= */}
      {/* BLOCO 1: CONTROLE DE STATUS DOS ANOS LETIVOS (2026 & 2027)       */}
      {/* ================================================================= */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Calendar className="w-5 h-5 text-indigo-600" />
              Virada de Ano Letivo — {school.name}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Controle o encerramento seguro de 2026 (com backup automático), libere 2027 e monte a equipe do novo ciclo.
            </p>
          </div>
          <div className="inline-flex items-center gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-lg self-start">
            <span>Visualizando agora:</span>
            <strong className="text-indigo-700 font-bold">{activeAcademicYear}</strong>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
          {/* Card Ano Letivo 2026 */}
          <div className="rounded-xl border border-slate-200 p-4 flex flex-col justify-between gap-4 bg-slate-50/40">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {cycle.status2026 === 'arquivado' ? (
                    <Lock className="w-4 h-4 text-amber-600" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  )}
                  <span className="text-sm font-bold text-slate-900">Ano Letivo 2026</span>
                </div>
                <span
                  className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${badge2026.className}`}
                >
                  {badge2026.label}
                </span>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                {cycle.status2026 === 'arquivado'
                  ? 'Registros operacionais de 2026 estão bloqueados para edição. Consultas, filtros, dossiês e exportações PDF/Excel permanecem 100% liberados.'
                  : 'Ciclo em operação normal. Ao arquivar, o sistema baixa automaticamente o Arquivo Histórico completo (.json) antes de ativar o modo somente consulta.'}
              </p>

              {protocol2026 && (
                <div className="bg-white border border-slate-200/80 rounded-lg p-2.5 text-[11px] text-slate-600 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800">
                      Protocolo: {protocol2026.protocol}
                    </span>
                    <span className="text-slate-400">{formatDateTimeBr(protocol2026.archivedAt)}</span>
                  </div>
                  <p className="text-slate-500">
                    Arquivado por <strong>{protocol2026.archivedBy}</strong>
                    {protocol2026.fileName ? ` • ${protocol2026.fileName}` : ''}
                  </p>
                  {protocol2026.reopenedAt && (
                    <p className="text-amber-700 bg-amber-50 border border-amber-200/70 rounded px-2 py-1 mt-1">
                      Reaberto por <strong>{protocol2026.reopenedBy}</strong> em{' '}
                      {formatDateTimeBr(protocol2026.reopenedAt)}: “{protocol2026.reopenReason}”
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/70">
              {cycle.status2026 !== 'arquivado' ? (
                <button
                  type="button"
                  onClick={() => {
                    setArchiveConfirmChecked(false);
                    setIsArchiveConfirmOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 transition-colors"
                >
                  <Archive className="w-3.5 h-3.5" />
                  Arquivar Ano Letivo 2026
                </button>
              ) : (
                isUniversalMaster && (
                  <button
                    type="button"
                    onClick={() => {
                      setReopenJustification('');
                      setIsReopenModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-amber-300 text-amber-800 hover:bg-amber-50 transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reabrir 2026 para Ajuste Pontual
                  </button>
                )
              )}

              {onChangeAcademicYear && activeAcademicYear !== 2026 && (
                <button
                  type="button"
                  onClick={() => onChangeAcademicYear(2026)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 transition-colors"
                >
                  Consultar 2026
                </button>
              )}
            </div>
          </div>

          {/* Card Ano Letivo 2027 */}
          <div className="rounded-xl border border-slate-200 p-4 flex flex-col justify-between gap-4 bg-indigo-50/20">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {cycle.status2027 === 'bloqueado' ? (
                    <Lock className="w-4 h-4 text-slate-500" />
                  ) : (
                    <Unlock className="w-4 h-4 text-indigo-600" />
                  )}
                  <span className="text-sm font-bold text-slate-900">Ano Letivo 2027</span>
                </div>
                <span
                  className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${badge2027.className}`}
                >
                  {badge2027.label}
                </span>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                {cycle.status2027 === 'bloqueado'
                  ? 'Libere 2027 para que a Direção possa alternar para o novo ciclo e estruturar equipe, matriz curricular, calendário e turmas sem impactar 2026.'
                  : 'Ambiente 2027 liberado e isolado. Configure abaixo a equipe 2027 e alterne para 2027 no topo sempre que desejar preparar matriz, turmas e horários.'}
              </p>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-500 font-medium">Acesso a 2027:</span>
                <select
                  value={perfilAcesso2027}
                  onChange={e => setPerfilAcesso2027(e.target.value as SchoolYearAccessProfile)}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="apenas_gestao_master">Apenas Direção / Gestão / Master</option>
                  <option value="toda_escola">Toda a Equipe Escolar</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/70">
              {cycle.status2027 === 'bloqueado' ? (
                <button
                  type="button"
                  disabled={isReleasing2027}
                  onClick={() => handleRelease2027(false)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  {isReleasing2027 ? 'Liberando...' : 'Liberar Ano Letivo 2027'}
                </button>
              ) : (
                <>
                  {cycle.status2027 !== 'vigente' && (
                    <button
                      type="button"
                      disabled={isReleasing2027}
                      onClick={() => handleRelease2027(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Definir 2027 Vigente
                    </button>
                  )}
                  {perfilAcesso2027 !== cycle.perfilAcesso2027 && (
                    <button
                      type="button"
                      disabled={isReleasing2027}
                      onClick={() => handleRelease2027(cycle.status2027 === 'vigente')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50 transition-colors"
                    >
                      Salvar Permissão
                    </button>
                  )}
                  {onChangeAcademicYear && activeAcademicYear !== 2027 && (
                    <button
                      type="button"
                      onClick={() => onChangeAcademicYear(2027)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 transition-colors"
                    >
                      Alternar para 2027
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ================================================================= */}
      {/* BLOCO 2: TURMAS 2027 & PROGRESSÃO DE ESTUDANTES (2026 -> 2027)    */}
      {/* ================================================================= */}
      <div ref={classesSectionRef}>
        <YearTransitionClassesStudentsSection
          school={school}
          currentUser={currentUser}
          onDataChanged={onRefresh}
          onCountsChange={handleCounts2027Change}
          showToast={showToast}
        />
      </div>

      {/* ================================================================= */}
      {/* BLOCO 3: EQUIPE 2027 (RENOVAÇÃO 2026 + NOVOS + IMPORTAÇÃO)        */}
      {/* ================================================================= */}
      <div
        ref={staffSectionRef}
        className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-indigo-600" />
              Gestão da Equipe 2027 (Isolada de 2026)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Renove servidores de 2026 sem apagar o histórico, cadastre novos docentes/PAAC/AOE/AEE e conecte automaticamente às vagas pendentes na Grade 2027.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setStaffSection('equipe_2027')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                staffSection === 'equipe_2027'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Equipe 2027 ({staff2027.length})
            </button>
            <button
              type="button"
              onClick={() => setStaffSection('renovar_2026')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                staffSection === 'renovar_2026'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Importar / Renovar de 2026 ({staff2026.length})
            </button>
          </div>
        </div>

        {/* ALERTA DE VALIDAÇÃO DE ACESSO 2027 (E-MAIL GOOGLE FALTANTE) */}
        {missingEmail2027Users.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900">
                <p className="font-semibold">
                  Validação de Acesso 2027: {missingEmail2027Users.length} servidor(es) ativo(s) sem e-mail Google válido
                </p>
                <p className="text-amber-800/90 mt-0.5">
                  O login no sistema é exclusivo via conta Google. Complete o e-mail para liberar o acesso individual em 2027.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setStaffSection('equipe_2027');
                setOnlyMissingEmail2027(prev => !prev);
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 shrink-0"
            >
              {onlyMissingEmail2027 ? 'Mostrar Todos' : 'Filtrar Pendências'}
            </button>
          </div>
        )}

        {/* =============================================================== */}
        {/* SUB-VISÃO A: RENOVAR EQUIPE DE 2026 PARA 2027                  */}
        {/* =============================================================== */}
        {staffSection === 'renovar_2026' ? (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2 flex-1">
                <div className="relative flex-1 min-w-[200px] max-w-xs">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={renewSearch}
                    onChange={e => setRenewSearch(e.target.value)}
                    placeholder="Buscar na equipe 2026..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <select
                  value={renewRoleFilter}
                  onChange={e => setRenewRoleFilter(e.target.value as 'todos' | UserRole)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-700"
                >
                  <option value="todos">Todos os perfis</option>
                  <option value="professor">Professores</option>
                  <option value="gestao_paac">Coordenação / PAAC</option>
                  <option value="aoe">AOE / Secretaria</option>
                  <option value="admin_escola">Direção / Admin</option>
                </select>
                <button
                  type="button"
                  onClick={handleSelectAllPending2026}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
                >
                  Selecionar pendentes
                </button>
                {selected2026Ids.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelected2026Ids([])}
                    className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50"
                  >
                    Limpar seleção
                  </button>
                )}
              </div>

              <button
                type="button"
                disabled={isRenewing || selected2026Ids.filter(id => !renewed2026Ids.has(id)).length === 0}
                onClick={handleRenewSelectedTo2027}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
              >
                <UserCheck className="w-4 h-4" />
                {isRenewing
                  ? 'Renovando...'
                  : `Renovar Selecionados para 2027 (${
                      selected2026Ids.filter(id => !renewed2026Ids.has(id)).length
                    })`}
              </button>
            </div>

            {filteredStaff2026.length === 0 ? (
              <div className="text-center py-10 text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl">
                Nenhum servidor de 2026 encontrado com os filtros atuais.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {filteredStaff2026.map(u => {
                  const alreadyRenewed = renewed2026Ids.has(u.id);
                  const isChecked = !alreadyRenewed && selected2026Ids.includes(u.id);
                  const hasValidEmail = isValidEmailFormat(u.email);
                  return (
                    <div
                      key={u.id}
                      onClick={() => {
                        if (!alreadyRenewed) toggleSelect2026(u.id);
                      }}
                      className={`px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 transition-colors ${
                        alreadyRenewed
                          ? 'bg-emerald-50/40'
                          : isChecked
                          ? 'bg-indigo-50/50 cursor-pointer'
                          : 'bg-white hover:bg-slate-50 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="pt-0.5 shrink-0">
                          {alreadyRenewed ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          ) : isChecked ? (
                            <CheckSquare className="w-4 h-4 text-indigo-600" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-300" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-slate-900 truncate">
                              {u.name}
                            </span>
                            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                              {getRoleShortLabel(u.role)}
                            </span>
                            {u.isAeeSpecialist && (
                              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 border border-violet-200">
                                AEE / PAEE
                              </span>
                            )}
                            {u.area && (
                              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                {u.area}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-500">
                            <span className={hasValidEmail ? '' : 'text-amber-700 font-medium'}>
                              {hasValidEmail ? u.email : 'Sem e-mail Google válido'}
                            </span>
                            {u.disciplines && u.disciplines.length > 0 && (
                              <span>• {u.disciplines.join(', ')}</span>
                            )}
                            {u.weeklyLimit ? <span>• {u.weeklyLimit} aulas/sem</span> : null}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 self-end sm:self-center">
                        {alreadyRenewed ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                            <Check className="w-3 h-3" />
                            Já renovado em 2027
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {isChecked ? 'Será clonado p/ 2027' : 'Desmarcado (contrato encerrado)'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* =============================================================== */
          /* SUB-VISÃO B: QUADRO DA EQUIPE 2027 + CADASTRO + IMPORTAÇÃO      */
          /* =============================================================== */
          <div className="space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2 flex-1">
                <div className="relative flex-1 min-w-[200px] max-w-xs">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={staff2027Search}
                    onChange={e => setStaff2027Search(e.target.value)}
                    placeholder="Buscar na equipe 2027..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <select
                  value={staff2027RoleFilter}
                  onChange={e => setStaff2027RoleFilter(e.target.value as 'todos' | UserRole)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-700"
                >
                  <option value="todos">Todos os perfis</option>
                  <option value="professor">Professores</option>
                  <option value="gestao_paac">Coordenação / PAAC</option>
                  <option value="aoe">AOE / Secretaria</option>
                  <option value="admin_escola">Direção / Admin</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadTemplateXlsx}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Modelo (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50 transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Importar CSV / XLSX
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleSpreadsheetFileSelected}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={openNewStaff2027Modal}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 transition-colors"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Cadastrar Novo Servidor em 2027
                </button>
              </div>
            </div>

            {filteredStaff2027.length === 0 ? (
              <div className="text-center py-10 px-4 border border-dashed border-slate-200 rounded-xl space-y-3">
                <p className="text-sm font-semibold text-slate-700">
                  {staff2027.length === 0
                    ? 'Nenhum servidor cadastrado ainda para 2027.'
                    : 'Nenhum servidor de 2027 encontrado com os filtros aplicados.'}
                </p>
                {staff2027.length === 0 && (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setStaffSection('renovar_2026')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Renovar Equipe de 2026 ({staff2026.length})
                    </button>
                    <button
                      type="button"
                      onClick={openNewStaff2027Modal}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Cadastrar Manualmente
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {filteredStaff2027.map(u => {
                  const missingEmail = !isValidEmailFormat(u.email);
                  return (
                    <div
                      key={u.id}
                      className={`px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                        missingEmail ? 'bg-amber-50/70' : 'bg-white'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-slate-900">{u.name}</span>
                          <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                            {getRoleShortLabel(u.role)}
                          </span>
                          {u.isAeeSpecialist && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 border border-violet-200">
                              AEE / PAEE
                            </span>
                          )}
                          {u.renovadoDeUserId ? (
                            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Renovado de 2026
                            </span>
                          ) : (
                            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                              Novo 2027
                            </span>
                          )}
                          {missingEmail && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                              <AlertTriangle className="w-3 h-3" />
                              Sem e-mail Google
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                          <span className="inline-flex items-center gap-1">
                            <Mail className="w-3 h-3" />
                            {missingEmail ? 'Pendente de cadastro' : u.email}
                          </span>
                          {u.area && <span>• Área: {u.area}</span>}
                          {u.disciplines && u.disciplines.length > 0 && (
                            <span>• {u.disciplines.join(', ')}</span>
                          )}
                          {u.weeklyLimit ? <span>• {u.weeklyLimit} aulas/sem</span> : null}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 self-end sm:self-center shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditStaff2027Modal(u)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            missingEmail
                              ? 'bg-amber-600 text-white border-amber-600 hover:bg-amber-700'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <Edit2 className="w-3 h-3" />
                          {missingEmail ? 'Informar e-mail' : 'Editar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete2027Staff(u)}
                          title="Remover da equipe 2027"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3.5 py-2.5 flex items-center gap-2 text-[11px] text-slate-600">
              <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>
                Integração automática ativa: ao renovar ou cadastrar Professores/PAACs com disciplinas em 2027, o sistema preenche automaticamente vagas pendentes “Sem Professor” em <strong>Grade &amp; Calendário → 2. Atribuição (2027)</strong>.
              </span>
            </div>
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* MODAL 1: CONFIRMAÇÃO DE ARQUIVAMENTO 2026                         */}
      {/* ================================================================= */}
      {isArchiveConfirmOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <Archive className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900">Arquivar Ano Letivo 2026</h4>
                  <p className="text-xs text-slate-500">{school.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsArchiveConfirmOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-slate-600 space-y-2 bg-amber-50/70 border border-amber-200 rounded-xl p-3.5">
              <p className="font-semibold text-amber-900">O que acontecerá agora:</p>
              <ul className="list-disc pl-4 space-y-1 text-amber-900/90">
                <li>
                  Download automático do <strong>Arquivo Histórico Anual 2026 (.json)</strong> com todas as coleções do ano.
                </li>
                <li>
                  O ano 2026 mudará para <strong>Arquivado (Somente Consulta)</strong>, bloqueando criações, edições e exclusões operacionais.
                </li>
                <li>
                  Consultas, filtros, dossiês e exportações PDF/Excel de 2026 continuarão 100% disponíveis.
                </li>
                <li>Um protocolo oficial será gravado em auditoria.</li>
              </ul>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={archiveConfirmChecked}
                onChange={e => setArchiveConfirmChecked(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <span>
                Confirmo o arquivamento de 2026 e estou ciente de que ajustes posteriores exigirão reabertura auditada pelo Admin Geral / Master.
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsArchiveConfirmOpen(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!archiveConfirmChecked || isArchiving2026}
                onClick={handleConfirmArchive2026}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50"
              >
                <Archive className="w-3.5 h-3.5" />
                {isArchiving2026 ? 'Baixando Backup e Arquivando...' : 'Baixar Backup e Arquivar 2026'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL 2: REABERTURA AUDITADA DE 2026 (MASTER / ADMIN GERAL)       */}
      {/* ================================================================= */}
      {isReopenModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900">Reabrir 2026 para Ajuste Pontual</h4>
                  <p className="text-xs text-slate-500">Ação exclusiva e auditada do Master Global</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsReopenModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 block">
                Justificativa obrigatória (gravada em audit_logs)
              </label>
              <textarea
                rows={3}
                value={reopenJustification}
                onChange={e => setReopenJustification(e.target.value)}
                placeholder="Ex: Correção de lançamento de frequência do 4º bimestre solicitada pela supervisão."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsReopenModalOpen(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!reopenJustification.trim() || isReopening2026}
                onClick={handleConfirmReopen2026}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {isReopening2026 ? 'Reabrindo...' : 'Confirmar Reabertura'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL 3: CADASTRAR / EDITAR SERVIDOR EM 2027                      */}
      {/* ================================================================= */}
      {isStaffModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveStaff2027}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-lg w-full p-5 space-y-4 my-auto"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900">
                  {editing2027User ? 'Editar Servidor em 2027' : 'Cadastrar Novo Servidor em 2027'}
                </h4>
                <p className="text-xs text-slate-500">
                  Lotação exclusiva no ciclo 2027 • {school.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsStaffModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Nome completo *
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={e => setFormName(e.target.value)}
                  placeholder="Ex: Juliana Mendes da Silva"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  E-mail Google (obrigatório para acesso) *
                </label>
                <input
                  type="email"
                  required
                  value={formEmail}
                  onChange={e => setFormEmail(e.target.value)}
                  placeholder="nome@professor.educacao.sp.gov.br ou @gmail.com"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Perfil *</label>
                <select
                  value={formRole}
                  onChange={e => setFormRole(e.target.value as UserRole)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="professor">Professor / Docente</option>
                  <option value="gestao_paac">Coordenação / PAAC</option>
                  <option value="aoe">AOE / Secretaria</option>
                  <option value="admin_escola">Direção / Admin Escolar</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Área de Conhecimento
                </label>
                <select
                  value={formArea}
                  onChange={e => setFormArea(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {AREA_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {(formRole === 'professor' || formRole === 'gestao_paac') && (
                <>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">
                      Carga horária semanal (aulas)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={formWeeklyLimit}
                      onChange={e => setFormWeeklyLimit(Number(e.target.value) || 32)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div className="flex items-end pb-1">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formIsAee}
                        onChange={e => setFormIsAee(e.target.checked)}
                        className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                      />
                      <span>Especialista AEE / PAEE</span>
                    </label>
                  </div>

                  <div className="sm:col-span-2 space-y-2">
                    <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                      <GraduationCap className="w-3.5 h-3.5 text-indigo-600" />
                      Disciplinas / Habilitações (vínculo automático na Grade 2027)
                    </label>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 rounded-xl border border-slate-200 bg-slate-50/50">
                      {disciplineCatalog.map(disc => {
                        const selected = formDisciplines.includes(disc);
                        return (
                          <button
                            key={disc}
                            type="button"
                            onClick={() => toggleFormDiscipline(disc)}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                              selected
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'
                            }`}
                          >
                            {disc}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={formCustomDiscipline}
                        onChange={e => setFormCustomDiscipline(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddCustomDiscipline();
                          }
                        }}
                        placeholder="Adicionar outra disciplina / eletiva..."
                        className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                      <button
                        type="button"
                        onClick={handleAddCustomDiscipline}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                      >
                        Adicionar
                      </button>
                    </div>
                  </div>
                </>
              )}

              <div className="sm:col-span-2">
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Observações (opcional)
                </label>
                <input
                  type="text"
                  value={formNotes}
                  onChange={e => setFormNotes(e.target.value)}
                  placeholder="Ex: Categoria O, Professor Tutor, Jornada 40h PEI..."
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsStaffModalOpen(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSavingStaff}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                {isSavingStaff ? 'Salvando...' : editing2027User ? 'Salvar Alterações' : 'Cadastrar em 2027'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL 4: PRÉ-VISUALIZAÇÃO DE IMPORTAÇÃO CSV/XLSX 2027             */}
      {/* ================================================================= */}
      {importPreviewRows && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-3xl w-full p-5 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900">
                    Pré-visualização da Equipe 2027 ({importPreviewRows.length} linha(s))
                  </h4>
                  <p className="text-xs text-slate-500">{importFileName}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportPreviewRows(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-auto border border-slate-200 rounded-xl flex-1">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Nome</th>
                    <th className="px-3 py-2 font-semibold">E-mail Google</th>
                    <th className="px-3 py-2 font-semibold">Perfil</th>
                    <th className="px-3 py-2 font-semibold">Disciplinas / Carga</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {importPreviewRows.map(row => (
                    <tr
                      key={row.rowNumber}
                      className={
                        row.alreadyExistsIn2027
                          ? 'bg-slate-50 text-slate-400'
                          : row.warning
                          ? 'bg-amber-50/70'
                          : 'bg-white'
                      }
                    >
                      <td className="px-3 py-2 font-medium text-slate-900">
                        {row.name}
                        {row.isAeeSpecialist && (
                          <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-violet-100 text-violet-700 font-semibold">
                            AEE
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">{row.email || '—'}</td>
                      <td className="px-3 py-2">{getRoleShortLabel(row.role)}</td>
                      <td className="px-3 py-2">
                        {row.disciplines.length > 0 ? row.disciplines.join(', ') : '—'}
                        {row.weeklyLimit ? ` (${row.weeklyLimit}h)` : ''}
                      </td>
                      <td className="px-3 py-2">
                        {row.warning ? (
                          <span className="text-[11px] font-medium text-amber-700">{row.warning}</span>
                        ) : (
                          <span className="text-[11px] font-semibold text-emerald-700">Pronto</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <span className="text-xs text-slate-500">
                Serão importados{' '}
                <strong>{importPreviewRows.filter(r => !r.alreadyExistsIn2027).length}</strong>{' '}
                servidor(es) diretamente em 2027.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportPreviewRows(null)}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={
                    isImportingBatch ||
                    importPreviewRows.filter(r => !r.alreadyExistsIn2027).length === 0
                  }
                  onClick={handleConfirmBatchImport}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {isImportingBatch ? 'Importando...' : 'Confirmar Importação em 2027'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
