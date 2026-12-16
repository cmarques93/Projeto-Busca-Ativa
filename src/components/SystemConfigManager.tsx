import React, { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import {
  Settings,
  Users,
  School,
  Clock,
  Sparkles,
  Tablet,
  KeyRound,
  Database,
  ShieldCheck,
  Plus,
  Trash2,
  Edit2,
  Save,
  RefreshCw,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  Eye,
  EyeOff,
  Lock,
  BookOpen,
  Smartphone,
  Calendar,
  Ban,
  Coffee,
  MessageCircle,
  UserPlus,
  Building2,
  Check,
  Loader2,
  ExternalLink,
  Shield,
  Search,
  Filter,
  Layers,
  ChevronRight,
  Info,
  Phone,
  UserCheck,
  AlertCircle,
  X,
  FlaskConical,
  Archive,
  Copy,
  Download,
  Upload,
  Bell,
  Sliders,
  Unlock,
  RotateCcw
} from 'lucide-react';
import {
  AttendanceRecord,
  GateRecord,
  InterventionCase,
  ParentAlert,
  SchoolClass,
  Student,
  UserAccount,
  UserRole,
  UserSession,
  School as SchoolType,
  SchoolModulesConfig,
  SchoolYearAccessProfile,
  DEFAULT_ACADEMIC_YEAR,
  getSchoolAcademicCycle,
  isAcademicYearArchived,
  isModuleEnabled,
} from '../types';
import { storageService, getRoleLabel } from '../data/storageService';
import { DEFAULT_SCHOOL_ID } from '../data/fallbackData';
import { firestoreService, buildDeterministicUserId, sanitizeDocId } from '../lib/firestoreService';
import { MASTER_ADMIN_EMAIL } from '../lib/firebase';
import {
  carregarOcorrenciasSeguro,
  salvarConfigOcorrenciasSeguro,
  carregarTabletsSeguro,
  lerCacheOcorrencias,
  lerCacheTablets,
  salvarCacheOcorrencias,
} from '../lib/sheetsSyncService';
import {
  GRADE_HORARIOS_PADRAO,
  OcorrenciasDatabase
} from '../data/ocorrenciasDefaults';
import {
  verificarStatusIA
} from '../lib/geminiClient';
import ocorrenciasBaseline from '../data/ocorrenciasBaseline.json';
import { ModuleHeaderShell, ModuleSubTabs, ModuleTabItem } from './ModuleLayout';
import { InfoTooltip } from './InfoTooltip';
import type { MainModuleType } from './Header';

import { planningFirestoreService } from '../lib/planningFirestoreService';
import type { PrioritizedCurriculumEntry } from '../types';

const ClassesManager = lazy(() =>
  import('./ClassesManager').then(m => ({ default: m.ClassesManager }))
);
const EquipmentInventoryManager = lazy(() =>
  import('./EquipmentInventoryManager').then(m => ({ default: m.EquipmentInventoryManager }))
);
const PrioritizedCurriculumManager = lazy(() =>
  import('./PrioritizedCurriculumManager').then(m => ({ default: m.PrioritizedCurriculumManager }))
);
const LgpdAuditTab = lazy(() =>
  import('./LgpdAuditTab').then(m => ({ default: m.LgpdAuditTab }))
);
const MasterControlTower = lazy(() =>
  import('./MasterControlTower').then(m => ({ default: m.MasterControlTower }))
);
const AnnualSnapshotPanel = lazy(() =>
  import('./AnnualSnapshotPanel').then(m => ({ default: m.AnnualSnapshotPanel }))
);
const YearTransitionTab = lazy(() =>
  import('./YearTransitionTab').then(m => ({ default: m.YearTransitionTab }))
);
const SchoolScheduleConfigTab = lazy(() =>
  import('./SchoolScheduleConfigTab').then(m => ({ default: m.SchoolScheduleConfigTab }))
);
const SchoolCalendarPanel = lazy(() =>
  import('./SchoolCalendarPanel').then(m => ({ default: m.SchoolCalendarPanel }))
);
import {
  provisionNewSchoolWithOnboarding,
  releaseAcademicYear2027,
} from '../lib/masterGovernanceService';
import { matchesAcademicYear } from '../lib/academicYearState';
import { registrarAuditoria } from '../lib/auditService';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import {
  DEFAULT_AREA_OPTIONS,
  autoLinkTeacherToPendingDemands,
  getAllCatalogDisciplines,
} from '../utils/timetableEngine';
import { MasterSchoolCriteriaModal } from './MasterSchoolCriteriaModal';

export type SystemConfigSubTab =
  | 'hub'
  | 'escolas'
  | 'virada_2027'
  | 'horarios_escola'
  | 'calendario_letivo'
  | 'curriculo_priorizado'
  | 'busca_ativa'
  | 'ocorrencias'
  | 'tablets'
  | 'usuarios'
  | 'integracoes'
  | 'auditoria_lgpd';

interface SystemConfigManagerProps {
  currentUser: UserSession;
  classes: SchoolClass[];
  students: Student[];
  currentSchool?: SchoolType;
  schools?: SchoolType[];
  activeAcademicYear?: number;
  onSelectSchool?: (schoolId: string) => void;
  onChangeAcademicYear?: (year: number) => void;
  onNavigateToModule?: (module: MainModuleType, targetYear?: number) => void;
  onSchoolUpdated?: (school: SchoolType) => void;
  onOpenSchoolOperationalPanel?: () => void;
  onRefresh: () => void;
  onOpenStudentDetail?: (id: string) => void;
  onOpenStudentRegistration: () => void;
  onOpenWhatsAppIntegration: () => void;
  onOpenResetAllModal?: () => void;
  onOpenCalendarModule?: () => void;
  onOpenFirebaseStatus?: () => void;
  onStartDemoSimulation?: () => void;
  onExportOfflineBackup?: () => void;
  onOpenRestoreBackup?: () => void;
  onOpenNotifications?: () => void;
  notificationCount?: number;
  urgentNotificationCount?: number;
  isDemoMode?: boolean;
  resetToHubKey?: number;
  initialSubTab?: SystemConfigSubTab;
}

export const SystemConfigManager: React.FC<SystemConfigManagerProps> = ({
  currentUser,
  classes,
  students,
  currentSchool,
  schools: propSchools,
  activeAcademicYear = DEFAULT_ACADEMIC_YEAR,
  onSelectSchool,
  onChangeAcademicYear,
  onNavigateToModule,
  onSchoolUpdated,
  onOpenSchoolOperationalPanel,
  onRefresh,
  onOpenStudentDetail,
  onOpenStudentRegistration,
  onOpenWhatsAppIntegration,
  onOpenResetAllModal,
  onOpenCalendarModule,
  onOpenFirebaseStatus,
  onStartDemoSimulation,
  onExportOfflineBackup,
  onOpenRestoreBackup,
  onOpenNotifications,
  notificationCount = 0,
  urgentNotificationCount = 0,
  isDemoMode = false,
  resetToHubKey,
  initialSubTab,
}) => {
  const isUniversalMaster = currentUser.role === 'super_admin' || (currentUser as any).isUniversal === true;
  const canManageYearTurnaround =
    isUniversalMaster || currentUser.role === 'admin_escola' || currentUser.role === 'admin';

  const [activeSubTab, setActiveSubTab] = useState<SystemConfigSubTab>(initialSubTab || 'hub');
  const prevResetKeyRef = useRef(resetToHubKey);
  useEffect(() => {
    if (resetToHubKey !== prevResetKeyRef.current) {
      prevResetKeyRef.current = resetToHubKey;
      setActiveSubTab('hub');
    }
  }, [resetToHubKey]);
  useEffect(() => {
    if (initialSubTab) {
      setActiveSubTab(initialSubTab);
    }
  }, [initialSubTab]);
  const [mensagem, setMensagem] = useState<{ texto: string; tipo: 'sucesso' | 'erro' | '' }>({
    texto: '',
    tipo: '',
  });

  const showToast = (texto: string, tipo: 'sucesso' | 'erro' = 'sucesso', duracao = 4500) => {
    setMensagem({ texto, tipo });
    setTimeout(() => setMensagem({ texto: '', tipo: '' }), duracao);
  };

  // ==========================================
  // ESTADOS: SUB-ABA 0 - UNIDADES ESCOLARES (Multi-Tenant SaaS)
  // ==========================================
  const [allSchools, setAllSchools] = useState<SchoolType[]>(() => {
    return propSchools && propSchools.length > 0 ? propSchools : storageService.getSchools();
  });
  const [activeSchoolId, setActiveSchoolId] = useState<string>(() => {
    return currentSchool?.id || storageService.getActiveSchoolId();
  });

  const [isSchoolModalOpen, setIsSchoolModalOpen] = useState(false);
  const [editingSchool, setEditingSchool] = useState<SchoolType | null>(null);
  const [criteriaModalSchool, setCriteriaModalSchool] = useState<SchoolType | null>(null);
  const [schoolToDelete, setSchoolToDelete] = useState<SchoolType | null>(null);
  const [isSavingSchool, setIsSavingSchool] = useState(false);

  const [schoolFormName, setSchoolFormName] = useState('');
  const [schoolFormCodeCie, setSchoolFormCodeCie] = useState('');
  const [schoolFormNetwork, setSchoolFormNetwork] = useState('Rede Estadual SP');
  const [schoolFormCity, setSchoolFormCity] = useState('');
  const [schoolFormAddress, setSchoolFormAddress] = useState('');
  const [schoolFormPhone, setSchoolFormPhone] = useState('');
  const [schoolFormDirector, setSchoolFormDirector] = useState('');
  const [schoolFormSeedDefaults, setSchoolFormSeedDefaults] = useState(true);
  const [schoolFormCloneTemplate, setSchoolFormCloneTemplate] = useState(true);
  const [schoolFormTemplateId, setSchoolFormTemplateId] = useState<string>('__PEI_DEFAULT__');
  const [schoolFormFirstAdminName, setSchoolFormFirstAdminName] = useState('');
  const [schoolFormFirstAdminEmail, setSchoolFormFirstAdminEmail] = useState('');
  const [isArchiveModalOpen, setIsArchiveModalOpen] = useState(false);
  const [archiveModalSchoolId, setArchiveModalSchoolId] = useState<string>('');
  const [schoolFormAnoVigente, setSchoolFormAnoVigente] = useState<number>(DEFAULT_ACADEMIC_YEAR);
  const [schoolFormAno2027Liberado, setSchoolFormAno2027Liberado] = useState<boolean>(false);
  const [schoolFormPerfilAcesso2027, setSchoolFormPerfilAcesso2027] =
    useState<SchoolYearAccessProfile>('apenas_gestao_master');
  const [schoolFormCiclo2026EncerradoEm, setSchoolFormCiclo2026EncerradoEm] = useState<string | undefined>(undefined);
  const [schoolFormModules, setSchoolFormModules] = useState<SchoolModulesConfig>({
    diario: true,
    portaria: true,
    busca_ativa: true,
    ocorrencias: true,
    tablets: true,
    grade_calendario: true,
    planejamento: true,
    agenda_docente: true,
    sintese_bimestral: true,
    tutoria: true,
    educacao_especial: true,
    relatorios: true,
    recursos_ia: false,
  });

  // Estados Globais de Ciclo Letivo e Transição (Painel Master)
  const [globalAno2027Liberado, setGlobalAno2027Liberado] = useState<boolean>(() =>
    allSchools.some(s => getSchoolAcademicCycle(s).ano2027Liberado)
  );
  const [globalPerfilAcesso2027, setGlobalPerfilAcesso2027] = useState<SchoolYearAccessProfile>(() => {
    const firstEnabled = allSchools.find(s => getSchoolAcademicCycle(s).ano2027Liberado);
    return firstEnabled ? getSchoolAcademicCycle(firstEnabled).perfilAcesso2027 : 'apenas_gestao_master';
  });
  const [isApplyingGlobalCycle, setIsApplyingGlobalCycle] = useState(false);

  // Modal de Confirmação Dupla para "Definir 2027 como Ano Vigente (Encerrar ciclo 2026)"
  const [transitionModalTarget, setTransitionModalTarget] = useState<
    | { scope: 'single'; school: SchoolType }
    | { scope: 'global' }
    | null
  >(null);
  const [transitionStep1Checked, setTransitionStep1Checked] = useState(false);
  const [transitionConfirmText, setTransitionConfirmText] = useState('');
  const [isExecutingTransition, setIsExecutingTransition] = useState(false);

  const [masterCurricula, setMasterCurricula] = useState<PrioritizedCurriculumEntry[]>([]);
  const [lgpdAttendance, setLgpdAttendance] = useState<AttendanceRecord[]>([]);
  const [lgpdGate, setLgpdGate] = useState<GateRecord[]>([]);
  const [lgpdAlerts, setLgpdAlerts] = useState<ParentAlert[]>([]);
  const [lgpdInterventions, setLgpdInterventions] = useState<InterventionCase[]>([]);

  useEffect(() => {
    if (activeSubTab !== 'curriculo_priorizado') return;
    const unsub = planningFirestoreService.subscribeCurricula(activeSchoolId, setMasterCurricula);
    return () => unsub();
  }, [activeSubTab, activeSchoolId]);

  useEffect(() => {
    if (activeSubTab !== 'auditoria_lgpd') return;
    let cancelled = false;
    const sId = activeSchoolId || currentSchool?.id || DEFAULT_SCHOOL_ID;
    Promise.all([
      firestoreService.getAttendanceRecords(undefined, sId, false).catch(() => storageService.getAttendanceRecords(undefined, undefined, sId)),
      firestoreService.getGateRecords(undefined, sId).catch(() => storageService.getGateRecords(undefined, undefined, sId)),
      firestoreService.getAlerts(sId).catch(() => storageService.getAlerts(sId)),
      firestoreService.getInterventions(sId).catch(() => storageService.getInterventions(sId)),
    ]).then(([att, gt, al, iv]) => {
      if (cancelled) return;
      setLgpdAttendance(Array.isArray(att) ? att : []);
      setLgpdGate(Array.isArray(gt) ? gt : []);
      setLgpdAlerts(Array.isArray(al) ? al : []);
      setLgpdInterventions(Array.isArray(iv) ? iv : []);
    });
    return () => {
      cancelled = true;
    };
  }, [activeSubTab, activeSchoolId, currentSchool?.id]);

  useEffect(() => {
    if (propSchools && propSchools.length > 0) {
      setAllSchools(propSchools);
    }
  }, [propSchools]);

  useEffect(() => {
    if (currentSchool?.id) {
      setActiveSchoolId(currentSchool.id);
    }
  }, [currentSchool]);

  const openNewSchoolModal = () => {
    setEditingSchool(null);
    setSchoolFormName('');
    setSchoolFormCodeCie('');
    setSchoolFormNetwork('Rede Estadual SP');
    setSchoolFormCity('');
    setSchoolFormAddress('');
    setSchoolFormPhone('');
    setSchoolFormDirector('');
    setSchoolFormSeedDefaults(true);
    setSchoolFormCloneTemplate(true);
    setSchoolFormTemplateId(allSchools[0]?.id || '__PEI_DEFAULT__');
    setSchoolFormFirstAdminName('');
    setSchoolFormFirstAdminEmail('');
    setSchoolFormAnoVigente(DEFAULT_ACADEMIC_YEAR);
    setSchoolFormAno2027Liberado(false);
    setSchoolFormPerfilAcesso2027('apenas_gestao_master');
    setSchoolFormCiclo2026EncerradoEm(undefined);
    setSchoolFormModules({
      diario: true,
      portaria: true,
      busca_ativa: true,
      ocorrencias: true,
      tablets: true,
      grade_calendario: true,
      planejamento: true,
      agenda_docente: true,
      sintese_bimestral: true,
      tutoria: true,
      educacao_especial: true,
      relatorios: true,
      recursos_ia: false,
    });
    setIsSchoolModalOpen(true);
  };

  const openEditSchoolModal = (sch: SchoolType) => {
    const cycle = getSchoolAcademicCycle(sch);
    setEditingSchool(sch);
    setSchoolFormName(sch.name);
    setSchoolFormCodeCie(sch.codeCie || '');
    setSchoolFormNetwork(sch.network || 'Rede Estadual SP');
    setSchoolFormCity(sch.city || '');
    setSchoolFormAddress(sch.address || '');
    setSchoolFormPhone(sch.phone || '');
    setSchoolFormDirector(sch.directorName || '');
    setSchoolFormSeedDefaults(false);
    setSchoolFormAnoVigente(cycle.anoVigente);
    setSchoolFormAno2027Liberado(cycle.ano2027Liberado);
    setSchoolFormPerfilAcesso2027(cycle.perfilAcesso2027);
    setSchoolFormCiclo2026EncerradoEm(sch.ciclo2026EncerradoEm);
    setSchoolFormModules({
      diario: sch.modules?.diario !== false,
      portaria: sch.modules?.portaria !== false,
      busca_ativa: sch.modules?.busca_ativa !== false,
      ocorrencias: sch.modules?.ocorrencias !== false,
      tablets: sch.modules?.tablets !== false,
      grade_calendario: sch.modules?.grade_calendario !== false,
      planejamento: sch.modules?.planejamento !== false,
      agenda_docente: sch.modules?.agenda_docente !== false,
      sintese_bimestral: sch.modules?.sintese_bimestral !== false,
      tutoria: sch.modules?.tutoria !== false,
      educacao_especial: sch.modules?.educacao_especial !== false,
      relatorios: sch.modules?.relatorios !== false,
      recursos_ia: sch.modules?.recursos_ia === true,
    });
    setIsSchoolModalOpen(true);
  };

  const handleSaveSchool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schoolFormName.trim()) {
      showToast('O nome da unidade escolar é obrigatório.', 'erro');
      return;
    }

    setIsSavingSchool(true);
    try {
      const schId = editingSchool?.id || `sch-${schoolFormName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').substring(0, 30)}-${Date.now().toString().slice(-4)}`;

      const effectiveAnoVigente = schoolFormAnoVigente === 2027 ? 2027 : DEFAULT_ACADEMIC_YEAR;
      const effectiveAno2027Liberado = effectiveAnoVigente === 2027 ? true : schoolFormAno2027Liberado;

      const newSchoolObj: SchoolType = {
        id: schId,
        name: schoolFormName.trim(),
        codeCie: schoolFormCodeCie.trim() || undefined,
        network: schoolFormNetwork.trim() || undefined,
        city: schoolFormCity.trim() || undefined,
        address: schoolFormAddress.trim() || undefined,
        phone: schoolFormPhone.trim() || undefined,
        directorName: schoolFormDirector.trim() || undefined,
        modules: schoolFormModules,
        active: true,
        anoVigente: effectiveAnoVigente,
        ano2027Liberado: effectiveAno2027Liberado,
        perfilAcesso2027: schoolFormPerfilAcesso2027,
        ciclo2026EncerradoEm: schoolFormCiclo2026EncerradoEm,
        createdAt: editingSchool?.createdAt || new Date().toISOString()
      };

      if (editingSchool) {
        storageService.saveSchool(newSchoolObj);
        await firestoreService.saveSchool(newSchoolObj);
      } else {
        const cleanAdminEmail = schoolFormFirstAdminEmail.trim().toLowerCase();
        if (cleanAdminEmail && !cleanAdminEmail.includes('@')) {
          showToast('Informe um e-mail Google válido para o Administrador Escolar.', 'erro');
          setIsSavingSchool(false);
          return;
        }
        const onboardingRes = await provisionNewSchoolWithOnboarding({
          newSchool: newSchoolObj,
          cloneTemplateConfig: schoolFormCloneTemplate,
          templateSchoolId: schoolFormTemplateId,
          seedInitialClasses: schoolFormSeedDefaults,
          firstAdminName: schoolFormFirstAdminName.trim() || schoolFormDirector.trim() || undefined,
          firstAdminEmail: cleanAdminEmail || undefined,
          operatorName: currentUser.name,
        });

        const updatedSchools = storageService.getSchools();
        setAllSchools(updatedSchools);
        setIsSchoolModalOpen(false);
        onRefresh();
        showToast(
          `Nova unidade implantada com sucesso! Aplicado: ${onboardingRes.clonedSummary.join(' • ') || 'cadastro base'}.`,
          'sucesso',
          7000
        );
        if (onSelectSchool) {
          onSelectSchool(schId);
        }
        return;
      }

      const updatedSchools = storageService.getSchools();
      setAllSchools(updatedSchools);
      setIsSchoolModalOpen(false);
      onRefresh();
      showToast('Dados da escola e ciclo letivo atualizados com sucesso!');
    } catch (err) {
      console.error('Erro ao salvar escola:', err);
      showToast('Erro ao salvar unidade escolar na nuvem.', 'erro');
    } finally {
      setIsSavingSchool(false);
    }
  };

  const handleApplyGlobalCycleConfig = async () => {
    setIsApplyingGlobalCycle(true);
    try {
      const updatedList: SchoolType[] = [];
      for (const sch of allSchools) {
        const cycle = getSchoolAcademicCycle(sch);
        const updatedSchool: SchoolType = {
          ...sch,
          anoVigente: cycle.anoVigente,
          ano2027Liberado: cycle.anoVigente === 2027 ? true : globalAno2027Liberado,
          perfilAcesso2027: globalPerfilAcesso2027,
        };
        storageService.saveSchool(updatedSchool);
        await firestoreService.saveSchool(updatedSchool);
        updatedList.push(updatedSchool);
      }
      setAllSchools(updatedList);
      onRefresh();
      showToast(
        globalAno2027Liberado
          ? `Ambiente de planejamento 2027 liberado globalmente (${globalPerfilAcesso2027 === 'toda_escola' ? 'Toda a escola' : 'Apenas Gestão e Master'}).`
          : 'Configuração global do ciclo letivo aplicada a todas as escolas (2026 vigente).'
      );
    } catch (err) {
      console.error('Erro ao aplicar ciclo letivo global:', err);
      showToast('Erro ao atualizar configuração global de ciclo letivo.', 'erro');
    } finally {
      setIsApplyingGlobalCycle(false);
    }
  };

  const openTransition2027Modal = (target: { scope: 'single'; school: SchoolType } | { scope: 'global' }) => {
    setTransitionModalTarget(target);
    setTransitionStep1Checked(false);
    setTransitionConfirmText('');
  };

  const handleExecuteTransitionTo2027 = async () => {
    if (!transitionModalTarget) return;
    if (!transitionStep1Checked || transitionConfirmText.trim().toUpperCase() !== 'ENCERRAR 2026') {
      return;
    }

    setIsExecutingTransition(true);
    try {
      const closedAt = new Date().toISOString();
      const targets =
        transitionModalTarget.scope === 'global'
          ? allSchools
          : [transitionModalTarget.school];

      for (const sch of targets) {
        const updatedSchool: SchoolType = {
          ...sch,
          anoVigente: 2027,
          ano2027Liberado: true,
          perfilAcesso2027: sch.perfilAcesso2027 || 'toda_escola',
          ciclo2026EncerradoEm: closedAt,
        };
        storageService.saveSchool(updatedSchool);
        await firestoreService.saveSchool(updatedSchool);
      }

      const refreshed = storageService.getSchools();
      setAllSchools(refreshed);
      if (editingSchool && transitionModalTarget.scope === 'single' && editingSchool.id === transitionModalTarget.school.id) {
        setSchoolFormAnoVigente(2027);
        setSchoolFormAno2027Liberado(true);
        setSchoolFormCiclo2026EncerradoEm(closedAt);
      }
      setTransitionModalTarget(null);
      setTransitionStep1Checked(false);
      setTransitionConfirmText('');
      onRefresh();
      showToast(
        transitionModalTarget.scope === 'global'
          ? 'Ciclo 2026 encerrado! 2027 foi definido como Ano Vigente para todas as escolas.'
          : `Ciclo 2026 encerrado para ${transitionModalTarget.school.name}. 2027 agora é o Ano Vigente.`
      );
    } catch (err) {
      console.error('Erro ao encerrar ciclo 2026:', err);
      showToast('Erro ao executar a transição de ciclo letivo.', 'erro');
    } finally {
      setIsExecutingTransition(false);
    }
  };

  const handleDeleteSchool = async (schId: string) => {
    if (allSchools.length <= 1) {
      showToast('Não é permitido excluir a única escola cadastrada no sistema.', 'erro');
      setSchoolToDelete(null);
      return;
    }

    try {
      storageService.deleteSchool(schId);
      await firestoreService.deleteSchool(schId);
      const updated = storageService.getSchools();
      setAllSchools(updated);
      setSchoolToDelete(null);
      showToast('Unidade escolar excluída com sucesso.');

      if (activeSchoolId === schId && onSelectSchool && updated.length > 0) {
        onSelectSchool(updated[0].id);
      }
    } catch (e) {
      console.error('Erro ao excluir escola:', e);
      showToast('Erro ao excluir escola.', 'erro');
    }
  };

  // ==========================================
  // ESTADOS: SUB-ABA 2 - OCORRÊNCIAS ESCOLARES
  // ==========================================
  const [abaOcorrenciasSub, setAbaOcorrenciasSub] = useState<'motivos' | 'medidas' | 'ia_gemini'>('motivos');
  const [ocorrenciasDb, setOcorrenciasDb] = useState<OcorrenciasDatabase>(() => {
    const activeSchoolId = storageService.getActiveSchoolId();
    try {
      const parsed = lerCacheOcorrencias(activeSchoolId);
      if (parsed && Array.isArray(parsed.ocorrencias) && parsed.ocorrencias.length > 0) return parsed;
    } catch {}
    const emptyDefault: OcorrenciasDatabase = {
      estudantes: [],
      professores: [],
      ocorrencias: [],
      medidas: [],
      aulas: [],
      gradeHorarios: GRADE_HORARIOS_PADRAO,
      auxilio: [],
      registros: [],
      tratativasFamilia: [],
    };
    return activeSchoolId === DEFAULT_SCHOOL_ID
      ? ((ocorrenciasBaseline as unknown as OcorrenciasDatabase) || emptyDefault)
      : emptyDefault;
  });

  const [novoMotivoOcorrencia, setNovoMotivoOcorrencia] = useState('');
  const [novaMedidaPedagogica, setNovaMedidaPedagogica] = useState('');
  const [itemEditando, setItemEditando] = useState<{ tipo: 'ocorrencia' | 'medida'; index: number; valorAntigo: string; valorNovo: string } | null>(null);
  const [itemParaExcluir, setItemParaExcluir] = useState<{ tipo: 'ocorrencia' | 'medida'; index: number; valor: string } | null>(null);
  const [salvandoConfigOcorrencias, setSalvandoConfigOcorrencias] = useState(false);

  // Status da IA integrada no servidor
  const [testandoGemini, setTestandoGemini] = useState(false);
  const [resultadoTesteGemini, setResultadoTesteGemini] = useState<{ success: boolean; message: string } | null>(null);

  // ==========================================
  // CONTADOR: SUB-ABA 3 - INVENTÁRIO CENTRAL DE EQUIPAMENTOS
  // ==========================================
  const [equipmentInventoryCount, setEquipmentInventoryCount] = useState<number>(() => {
    const sId = storageService.getActiveSchoolId();
    try {
      const parsed = lerCacheTablets(sId);
      if (parsed && Array.isArray(parsed.equipamentos)) {
        return parsed.equipamentos.length;
      }
      if (parsed && typeof parsed.maxTablets === 'number') {
        return parsed.maxTablets;
      }
    } catch {}
    return 0;
  });

  // ==========================================
  // ESTADOS: SUB-ABA 4 - USUÁRIOS & PERFIS
  // ==========================================
  const [usuarios, setUsuarios] = useState<UserAccount[]>(() => {
    try {
      return storageService.getUsers();
    } catch {
      return [];
    }
  });
  const [buscaUsuarios, setBuscaUsuarios] = useState('');
  const [filtroRoleUsuario, setFiltroRoleUsuario] = useState('todos');
  const [filtroAnoUsuario, setFiltroAnoUsuario] = useState<'todos' | '2027' | '2026'>('todos');

  // Modal de Cadastro / Edição de Usuário (Login Exclusivo por E-mail Google)
  const [isUserFormModalOpen, setIsUserFormModalOpen] = useState(false);
  const [editingUserAccount, setEditingUserAccount] = useState<UserAccount | null>(null);
  const [formUserName, setFormUserName] = useState('');
  const [formUserEmail, setFormUserEmail] = useState('');
  const [formUserRole, setFormUserRole] = useState<UserRole>('professor');
  const [formUserSchoolId, setFormUserSchoolId] = useState<string>(
    activeSchoolId || currentUser.schoolId || DEFAULT_SCHOOL_ID
  );
  const [formUserAnoLetivo, setFormUserAnoLetivo] = useState<number>(2027);
  const [formUserActive, setFormUserActive] = useState<boolean>(true);
  const [formUserIsAeeSpecialist, setFormUserIsAeeSpecialist] = useState<boolean>(false);
  const [formUserArea, setFormUserArea] = useState<string>('LGG');
  const [formUserDisciplines, setFormUserDisciplines] = useState<string[]>([]);
  const [formUserCustomDiscipline, setFormUserCustomDiscipline] = useState<string>('');
  const [formUserWeeklyLimit, setFormUserWeeklyLimit] = useState<number>(32);
  const [formUserNotes, setFormUserNotes] = useState('');
  const [isSavingUser, setIsSavingUser] = useState(false);
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);
  const [isTogglingModalActive, setIsTogglingModalActive] = useState(false);
  const [formRoleWarning, setFormRoleWarning] = useState<string | null>(null);
  const userRoleSelectRef = useRef<HTMLSelectElement | null>(null);

  const [userToDelete, setUserToDelete] = useState<UserAccount | null>(null);
  const [isDeletingUser, setIsDeletingUser] = useState(false);

  const [userToResetLink, setUserToResetLink] = useState<UserAccount | null>(null);
  const [isResettingUserLink, setIsResettingUserLink] = useState(false);
  const [isResetAllLinksModalOpen, setIsResetAllLinksModalOpen] = useState(false);
  const [isResettingAllLinks, setIsResettingAllLinks] = useState(false);

  // Estado do Painel de Aprovação de Solicitações de Acesso Pendentes
  const [pendingDrafts, setPendingDrafts] = useState<
    Record<
      string,
      {
        role: 'admin_escola' | 'gestao_paac' | 'professor' | 'aoe';
        schoolId: string;
        anoLetivo: number;
      }
    >
  >({});
  const [processingPendingUid, setProcessingPendingUid] = useState<string | null>(null);
  const [isRefreshingUsersList, setIsRefreshingUsersList] = useState(false);

  // Fechar modais do Gerenciador Central ao pressionar Esc
  useEffect(() => {
    const hasOpenModal = Boolean(
      transitionModalTarget ||
        userToResetLink ||
        isResetAllLinksModalOpen ||
        userToDelete ||
        isUserFormModalOpen ||
        schoolToDelete ||
        isSchoolModalOpen ||
        itemParaExcluir ||
        itemEditando
    );
    if (!hasOpenModal) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (transitionModalTarget && !isExecutingTransition) {
        setTransitionModalTarget(null);
      } else if (userToResetLink && !isResettingUserLink) {
        setUserToResetLink(null);
      } else if (isResetAllLinksModalOpen && !isResettingAllLinks) {
        setIsResetAllLinksModalOpen(false);
      } else if (userToDelete && !isDeletingUser) {
        setUserToDelete(null);
      } else if (isUserFormModalOpen && !isSavingUser) {
        setIsUserFormModalOpen(false);
      } else if (schoolToDelete) {
        setSchoolToDelete(null);
      } else if (isSchoolModalOpen && !isSavingSchool) {
        setIsSchoolModalOpen(false);
      } else if (itemParaExcluir && !salvandoConfigOcorrencias) {
        setItemParaExcluir(null);
      } else if (itemEditando && !salvandoConfigOcorrencias) {
        setItemEditando(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    transitionModalTarget,
    isExecutingTransition,
    userToResetLink,
    isResettingUserLink,
    isResetAllLinksModalOpen,
    isResettingAllLinks,
    userToDelete,
    isDeletingUser,
    isUserFormModalOpen,
    isSavingUser,
    schoolToDelete,
    isSchoolModalOpen,
    isSavingSchool,
    itemParaExcluir,
    itemEditando,
    salvandoConfigOcorrencias,
  ]);

  // Carrega dados compartilhados do Firestore
  useEffect(() => {
    // 1. Ocorrências
    carregarOcorrenciasSeguro().then(res => {
      if (res && res.data) {
        setOcorrenciasDb(prev => ({
          ...prev,
          ...res.data,
        }));
      }
    }).catch(() => {});

    // 2. Equipamentos (contador do inventário central)
    carregarTabletsSeguro().then(res => {
      if (res && res.data) {
        if (Array.isArray(res.data.equipamentos)) {
          setEquipmentInventoryCount(res.data.equipamentos.length);
        } else if (typeof res.data.maxTablets === 'number') {
          setEquipmentInventoryCount(res.data.maxTablets);
        }
      }
    }).catch(() => {});

    // 3. Usuários (escopo multi-tenant: Master vê todas as unidades; Admin da Escola vê sua unidade)
    const initialUsersSchoolId = isUniversalMaster
      ? undefined
      : activeSchoolId || currentUser.schoolId || DEFAULT_SCHOOL_ID;
    firestoreService.getUsers(initialUsersSchoolId).then(users => {
      if (users) {
        setUsuarios(users);
        storageService.setUsers(users);
      }
    }).catch(() => {});
  }, []);

  const handleRefreshUsersFromFirestore = async (forceRefresh = true) => {
    setIsRefreshingUsersList(true);
    try {
      const targetUsersSchoolId = isUniversalMaster
        ? undefined
        : activeSchoolId || currentUser.schoolId || DEFAULT_SCHOOL_ID;
      const fetched = await firestoreService.getUsers(targetUsersSchoolId, forceRefresh);
      setUsuarios(fetched);
      storageService.setUsers(fetched);
    } catch {
      // mantém cache atual em caso de indisponibilidade transitória
    } finally {
      setIsRefreshingUsersList(false);
    }
  };

  useEffect(() => {
    if (activeSubTab === 'usuarios') {
      void handleRefreshUsersFromFirestore(true);
    }
  }, [activeSubTab, activeSchoolId]);

  // ==========================================
  // HANDLERS: OCORRÊNCIAS (MOTIVOS, MEDIDAS, GRADE)
  // ==========================================
  const handleAdicionarItemOcorrencia = async (tipo: 'ocorrencia' | 'medida') => {
    const valor = tipo === 'ocorrencia' ? novoMotivoOcorrencia.trim() : novaMedidaPedagogica.trim();
    if (!valor) {
      showToast(`⚠️ Digite o texto para cadastrar.`, 'erro');
      return;
    }

    setSalvandoConfigOcorrencias(true);
    try {
      const novasOcorrencias = tipo === 'ocorrencia' ? [...ocorrenciasDb.ocorrencias, valor] : ocorrenciasDb.ocorrencias;
      const novasMedidas = tipo === 'medida' ? [...ocorrenciasDb.medidas, valor] : ocorrenciasDb.medidas;

      const novoDb: OcorrenciasDatabase = {
        ...ocorrenciasDb,
        ocorrencias: novasOcorrencias,
        medidas: novasMedidas,
      };

      setOcorrenciasDb(novoDb);
      salvarCacheOcorrencias(novoDb);

      await salvarConfigOcorrenciasSeguro({
        ocorrencias: novasOcorrencias,
        medidas: novasMedidas,
      }, novoDb);

      if (tipo === 'ocorrencia') setNovoMotivoOcorrencia('');
      else setNovaMedidaPedagogica('');

      showToast(`✅ ${tipo === 'ocorrencia' ? 'Motivo de ocorrência' : 'Medida pedagógica'} cadastrado com sucesso!`);
    } catch (err: any) {
      showToast('Erro ao cadastrar: ' + err.message, 'erro');
    } finally {
      setSalvandoConfigOcorrencias(false);
    }
  };

  const handleSalvarEdicaoItemOcorrencia = async () => {
    if (!itemEditando || !itemEditando.valorNovo.trim()) return;
    setSalvandoConfigOcorrencias(true);
    try {
      let novasOcorrencias = [...ocorrenciasDb.ocorrencias];
      let novasMedidas = [...ocorrenciasDb.medidas];

      if (itemEditando.tipo === 'ocorrencia') {
        novasOcorrencias[itemEditando.index] = itemEditando.valorNovo.trim();
      } else {
        novasMedidas[itemEditando.index] = itemEditando.valorNovo.trim();
      }

      const novoDb: OcorrenciasDatabase = {
        ...ocorrenciasDb,
        ocorrencias: novasOcorrencias,
        medidas: novasMedidas,
      };

      setOcorrenciasDb(novoDb);
      salvarCacheOcorrencias(novoDb);

      await salvarConfigOcorrenciasSeguro({
        ocorrencias: novasOcorrencias,
        medidas: novasMedidas,
      }, novoDb);

      setItemEditando(null);
      showToast('✅ Item atualizado com sucesso!');
    } catch (err: any) {
      showToast('Erro ao atualizar: ' + err.message, 'erro');
    } finally {
      setSalvandoConfigOcorrencias(false);
    }
  };

  const handleExcluirItemOcorrencia = async () => {
    if (!itemParaExcluir) return;
    setSalvandoConfigOcorrencias(true);
    try {
      let novasOcorrencias = [...ocorrenciasDb.ocorrencias];
      let novasMedidas = [...ocorrenciasDb.medidas];

      if (itemParaExcluir.tipo === 'ocorrencia') {
        novasOcorrencias = novasOcorrencias.filter((_, idx) => idx !== itemParaExcluir.index);
      } else {
        novasMedidas = novasMedidas.filter((_, idx) => idx !== itemParaExcluir.index);
      }

      const novoDb: OcorrenciasDatabase = {
        ...ocorrenciasDb,
        ocorrencias: novasOcorrencias,
        medidas: novasMedidas,
      };

      setOcorrenciasDb(novoDb);
      salvarCacheOcorrencias(novoDb);

      await salvarConfigOcorrenciasSeguro({
        ocorrencias: novasOcorrencias,
        medidas: novasMedidas,
      }, novoDb);

      setItemParaExcluir(null);
      showToast('✅ Item excluído com sucesso!');
    } catch (err: any) {
      showToast('Erro ao excluir: ' + err.message, 'erro');
    } finally {
      setSalvandoConfigOcorrencias(false);
    }
  };

  // Verificação de status da IA no servidor
  const handleVerificarStatusIA = async () => {
    setTestandoGemini(true);
    setResultadoTesteGemini(null);
    try {
      const res = await verificarStatusIA();
      setResultadoTesteGemini({ success: res.configured, message: res.message });
      showToast(res.message, res.configured ? 'sucesso' : 'erro');
    } catch (err: any) {
      setResultadoTesteGemini({ success: false, message: err?.message || 'Erro ao verificar serviço de IA.' });
      showToast('Erro ao verificar serviço de IA.', 'erro');
    } finally {
      setTestandoGemini(false);
    }
  };



  // ==========================================
  // HANDLERS: USUÁRIOS & PERFIS (ACESSO GOOGLE)
  // ==========================================
  const normalizeEmailInput = (raw: string) => raw.trim().toLowerCase().replace(/\s+/g, '');
  const isValidGoogleEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

  const activeSchoolObj = useMemo<SchoolType>(() => {
    return (
      allSchools.find(s => s.id === activeSchoolId) ||
      currentSchool ||
      storageService.getActiveSchool()
    );
  }, [allSchools, activeSchoolId, currentSchool]);

  const isArchivedActiveYear = useMemo(
    () => isAcademicYearArchived(activeSchoolObj, activeAcademicYear),
    [activeSchoolObj, activeAcademicYear]
  );

  const handleSchoolStatusChanged = (updatedSchool: SchoolType) => {
    setAllSchools(prev => prev.map(s => (s.id === updatedSchool.id ? updatedSchool : s)));
    if (onSchoolUpdated) onSchoolUpdated(updatedSchool);
    onRefresh();
  };

  const handleQuickRelease2027ForSchool = async (sch: SchoolType) => {
    try {
      const updated = await releaseAcademicYear2027({
        school: sch,
        operatorName: currentUser.name,
        perfilAcesso2027: sch.perfilAcesso2027 || 'apenas_gestao_master',
      });
      handleSchoolStatusChanged(updated);
      showToast(`Ano letivo 2027 liberado para ${sch.name}!`);
    } catch (err: any) {
      showToast(err?.message || 'Não foi possível liberar o ano letivo 2027.', 'erro');
    }
  };

  const linkedPreRegIds = useMemo(() => {
    const ids = new Set<string>();
    usuarios.forEach(u => {
      if (u.linkedFromId) ids.add(u.linkedFromId);
    });
    return ids;
  }, [usuarios]);

  const solicitacoesPendentes = useMemo(() => {
    const targetSchool = activeSchoolId || currentUser.schoolId || DEFAULT_SCHOOL_ID;
    return usuarios
      .filter(u => {
        if (!u.uid && linkedPreRegIds.has(u.id)) return false;
        const isSuper = u.isUniversal || u.role === 'super_admin' || u.id === 'usr-master';
        if (isSuper) return false;
        const isPendingOrInactive =
          u.role === 'pendente' || u.active === false || u.ativo === false;
        if (!isPendingOrInactive) return false;
        const userSchool = u.schoolId || DEFAULT_SCHOOL_ID;
        return isUniversalMaster ? true : userSchool === targetSchool;
      })
      .sort((a, b) => {
        const aIsPend = a.role === 'pendente' ? 0 : 1;
        const bIsPend = b.role === 'pendente' ? 0 : 1;
        if (aIsPend !== bIsPend) return aIsPend - bIsPend;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
  }, [usuarios, linkedPreRegIds, activeSchoolId, currentUser.schoolId, isUniversalMaster]);

  const getPendingDraft = (
    u: UserAccount
  ): {
    role: 'admin_escola' | 'gestao_paac' | 'professor' | 'aoe';
    schoolId: string;
    anoLetivo: number;
  } => {
    const existingDraft = pendingDrafts[u.id];
    if (existingDraft) return existingDraft;
    const defaultRole: 'admin_escola' | 'gestao_paac' | 'professor' | 'aoe' =
      u.role === 'admin_escola' || u.role === 'admin'
        ? 'admin_escola'
        : u.role === 'gestao_paac'
        ? 'gestao_paac'
        : u.role === 'aoe'
        ? 'aoe'
        : 'professor';
    const defaultSchool = isUniversalMaster
      ? u.schoolId || activeSchoolId || DEFAULT_SCHOOL_ID
      : currentUser.schoolId || activeSchoolId || DEFAULT_SCHOOL_ID;
    const defaultYear = Number(u.anoLetivo) === 2026 ? 2026 : 2027;
    return { role: defaultRole, schoolId: defaultSchool, anoLetivo: defaultYear };
  };

  const updatePendingDraft = (
    u: UserAccount,
    patch: Partial<{
      role: 'admin_escola' | 'gestao_paac' | 'professor' | 'aoe';
      schoolId: string;
      anoLetivo: number;
    }>
  ) => {
    setPendingDrafts(prev => {
      const current = prev[u.id] || getPendingDraft(u);
      return {
        ...prev,
        [u.id]: { ...current, ...patch },
      };
    });
  };

  const isAccountActive = (u: UserAccount): boolean => u.active !== false && u.ativo !== false;

  const handleApprovePendingUser = async (target: UserAccount) => {
    const draft = getPendingDraft(target);
    const resolvedSchoolId = isUniversalMaster
      ? draft.schoolId || target.schoolId || activeSchoolId || DEFAULT_SCHOOL_ID
      : currentUser.schoolId || target.schoolId || activeSchoolId || DEFAULT_SCHOOL_ID;
    const roleLabel = getRoleLabel(draft.role);
    const targetDocId = target.id || target.uid || '';
    const resolvedAnoLetivo = draft.anoLetivo || 2027;

    setProcessingPendingUid(target.id);
    try {
      const updatedAt = await firestoreService.approvePendingUserAccess({
        uid: targetDocId,
        role: draft.role,
        schoolId: resolvedSchoolId,
        roleLabel,
        anoLetivo: resolvedAnoLetivo,
      });

      const nextList = usuarios.map(u =>
        u.id === target.id
          ? {
              ...u,
              role: draft.role,
              roleLabel,
              schoolId: resolvedSchoolId,
              anoLetivo: resolvedAnoLetivo,
              active: true,
              ativo: true,
              statusAprovacao: 'aprovado',
              updatedAt,
            }
          : u
      );
      setUsuarios(nextList);
      storageService.setUsers(nextList);
      setPendingDrafts(prev => {
        const copy = { ...prev };
        delete copy[target.id];
        return copy;
      });
      onRefresh();
      showToast(
        `Acesso aprovado para ${target.name} como ${roleLabel} (Ano Letivo ${resolvedAnoLetivo})! Chave de acesso ativada.`,
        'sucesso'
      );
    } catch (err: any) {
      showToast(
        'Erro ao aprovar solicitação de acesso: ' + (err?.message || 'verifique as permissões.'),
        'erro'
      );
    } finally {
      setProcessingPendingUid(null);
    }
  };

  const handleRejectPendingUser = async (target: UserAccount) => {
    const targetDocId = target.id || target.uid || '';
    setProcessingPendingUid(target.id);
    try {
      await firestoreService.rejectPendingUserAccess(targetDocId);
      const nextList = usuarios.filter(u => u.id !== target.id);
      setUsuarios(nextList);
      storageService.setUsers(nextList);
      setPendingDrafts(prev => {
        const copy = { ...prev };
        delete copy[target.id];
        return copy;
      });
      onRefresh();
      showToast(`Solicitação de ${target.name} recusada e removida.`, 'sucesso');
    } catch (err: any) {
      showToast(
        'Erro ao recusar solicitação de acesso: ' + (err?.message || 'tente novamente.'),
        'erro'
      );
    } finally {
      setProcessingPendingUid(null);
    }
  };

  const usuariosFiltrados = useMemo(() => {
    const targetSchool = activeSchoolId || currentUser.schoolId || DEFAULT_SCHOOL_ID;
    return usuarios.filter(u => {
      if (!u.uid && linkedPreRegIds.has(u.id)) {
        return false;
      }
      const isSuper = u.isUniversal || u.role === 'super_admin' || u.id === 'usr-master';
      if (isSuper && !isUniversalMaster) {
        return false;
      }
      const userSchool = u.schoolId || DEFAULT_SCHOOL_ID;
      const matchSchool = isSuper ? true : userSchool === targetSchool;
      const matchYear =
        isSuper || filtroAnoUsuario === 'todos'
          ? true
          : matchesAcademicYear(u.anoLetivo, Number(filtroAnoUsuario));
      const query = buscaUsuarios.trim().toLowerCase();
      const matchQuery =
        !query ||
        u.name.toLowerCase().includes(query) ||
        (u.email && u.email.toLowerCase().includes(query)) ||
        (u.username && u.username.toLowerCase().includes(query)) ||
        (u.roleLabel && u.roleLabel.toLowerCase().includes(query));
      const matchRole =
        filtroRoleUsuario === 'todos' ||
        u.role === filtroRoleUsuario ||
        (filtroRoleUsuario === 'admin_escola' && u.role === 'admin');
      return matchSchool && matchYear && matchQuery && matchRole;
    });
  }, [usuarios, linkedPreRegIds, buscaUsuarios, filtroRoleUsuario, filtroAnoUsuario, activeSchoolId, currentUser.schoolId, isUniversalMaster]);

  const openCreateUserModal = () => {
    setEditingUserAccount(null);
    setFormUserName('');
    setFormUserEmail('');
    setFormUserRole('professor');
    setFormUserSchoolId(activeSchoolId || currentUser.schoolId || DEFAULT_SCHOOL_ID);
    setFormUserAnoLetivo(2027);
    setFormUserActive(true);
    setFormUserIsAeeSpecialist(false);
    setFormUserArea('LGG');
    setFormUserDisciplines([]);
    setFormUserCustomDiscipline('');
    setFormUserWeeklyLimit(32);
    setFormUserNotes('');
    setFormRoleWarning(null);
    setIsUserFormModalOpen(true);
  };

  const openEditUserModal = (
    userAcc: UserAccount,
    options?: { promptRoleSelection?: boolean }
  ) => {
    setEditingUserAccount(userAcc);
    setFormUserName(userAcc.name || '');
    setFormUserEmail(userAcc.email || '');
    setFormUserRole(
      userAcc.role === 'admin'
        ? 'admin_escola'
        : userAcc.role === 'pendente'
        ? 'pendente'
        : userAcc.role
    );
    const resolvedSchoolId =
      userAcc.role === 'super_admin'
        ? (userAcc.defaultSchoolId || '')
        : (userAcc.schoolId || activeSchoolId || currentUser.schoolId || DEFAULT_SCHOOL_ID);
    setFormUserSchoolId(resolvedSchoolId);
    setFormUserAnoLetivo(
      userAcc.role === 'pendente' && !userAcc.anoLetivo
        ? 2027
        : Number(userAcc.anoLetivo) === 2027
        ? 2027
        : 2026
    );
    setFormUserActive(isAccountActive(userAcc));
    setFormUserIsAeeSpecialist(userAcc.isAeeSpecialist === true);

    // Sincroniza área/disciplinas também do perfil salvo no workspace da grade
    const wsForSchool = resolvedSchoolId
      ? storageService.getTimetableWorkspace(resolvedSchoolId, activeAcademicYear)
      : null;
    const teacherProfile = wsForSchool?.teachers?.find(
      t => t.userId === userAcc.id || t.id === userAcc.id
    );
    const mergedDiscs = Array.from(
      new Set([
        ...(Array.isArray(userAcc.disciplines) ? userAcc.disciplines : []),
        ...(Array.isArray(teacherProfile?.disciplines) ? teacherProfile!.disciplines : []),
      ])
    );
    setFormUserArea(userAcc.area || teacherProfile?.area || 'LGG');
    setFormUserDisciplines(mergedDiscs);
    setFormUserCustomDiscipline('');
    setFormUserWeeklyLimit(userAcc.weeklyLimit || teacherProfile?.weeklyLimit || 32);
    setFormUserNotes(userAcc.notes || '');
    setFormRoleWarning(
      options?.promptRoleSelection
        ? 'Selecione um perfil (Administrador da Escola, Gestão/PAAC, Professor ou AOE) antes de ativar o acesso.'
        : null
    );
    setIsUserFormModalOpen(true);
    if (options?.promptRoleSelection) {
      setTimeout(() => {
        userRoleSelectRef.current?.focus();
      }, 80);
    }
  };

  const userModalCatalogDisciplines = useMemo(() => {
    const sId = formUserSchoolId || activeSchoolId || currentUser.schoolId || DEFAULT_SCHOOL_ID;
    const ws = storageService.getTimetableWorkspace(sId, activeAcademicYear);
    return getAllCatalogDisciplines(ws);
  }, [formUserSchoolId, activeSchoolId, currentUser.schoolId, activeAcademicYear, isUserFormModalOpen]);

  const handleSaveUserAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = formUserName.trim();
    const cleanEmail = normalizeEmailInput(formUserEmail).trim().toLowerCase();

    if (!cleanName) {
      showToast('Digite o nome completo do servidor.', 'erro');
      return;
    }
    if (!cleanEmail || !isValidGoogleEmail(cleanEmail)) {
      showToast('Informe um E-mail Google válido (ex: servidor@gmail.com).', 'erro');
      return;
    }
    if (formUserRole === 'pendente') {
      const msg =
        'Selecione um perfil (Administrador da Escola, Gestão/PAAC, Professor ou AOE) antes de salvar ou ativar este usuário.';
      setFormRoleWarning(msg);
      showToast(msg, 'erro');
      userRoleSelectRef.current?.focus();
      return;
    }
    if (formUserRole === 'super_admin' && !isUniversalMaster) {
      showToast('Apenas o Painel Master pode atribuir o perfil Super Admin.', 'erro');
      return;
    }

    const targetSchoolId =
      formUserRole === 'super_admin'
        ? undefined
        : isUniversalMaster
        ? formUserSchoolId || activeSchoolId || DEFAULT_SCHOOL_ID
        : currentUser.schoolId || activeSchoolId || DEFAULT_SCHOOL_ID;

    if (formUserRole !== 'super_admin' && !targetSchoolId) {
      showToast('Selecione a unidade escolar vinculada ao servidor.', 'erro');
      return;
    }

    const targetAccountYear =
      formUserRole === 'super_admin'
        ? undefined
        : formUserAnoLetivo || 2027;

    const duplicate = usuarios.find(u => {
      if (u.id === editingUserAccount?.id) return false;
      if (!u.uid && linkedPreRegIds.has(u.id)) return false;
      if (!u.email || normalizeEmailInput(u.email) !== cleanEmail) return false;
      if (formUserRole === 'super_admin' || u.role === 'super_admin' || u.isUniversal) {
        return true;
      }
      const sameSchool = (u.schoolId || DEFAULT_SCHOOL_ID) === targetSchoolId;
      const sameYear = matchesAcademicYear(u.anoLetivo, targetAccountYear ?? 2027);
      return sameSchool && sameYear;
    });
    if (duplicate) {
      showToast(
        `Já existe um cadastro em ${targetAccountYear ?? 2027} com o e-mail ${cleanEmail} (${duplicate.name}).`,
        'erro'
      );
      return;
    }

    setIsSavingUser(true);
    try {
      const username = cleanEmail.split('@')[0] || `user.${Date.now()}`;
      const isTeachingRole = formUserRole === 'professor' || formUserRole === 'gestao_paac';
      const cleanedDisciplines = isTeachingRole
        ? Array.from(new Set(formUserDisciplines.map(d => d.trim()).filter(Boolean)))
        : undefined;

      const deterministicUserId = editingUserAccount?.id
        ? editingUserAccount.id.trim()
        : buildDeterministicUserId(cleanEmail, targetAccountYear);

      const nowIso = new Date().toISOString();
      const accountPayload: UserAccount = {
        ...(editingUserAccount || {}),
        id: deterministicUserId,
        name: cleanName,
        email: cleanEmail,
        username: editingUserAccount?.username || username,
        role: formUserRole,
        roleLabel: getRoleLabel(formUserRole),
        active: formUserActive,
        ativo: formUserActive,
        statusAprovacao:
          formUserActive && formUserRole !== 'pendente'
            ? 'aprovado'
            : editingUserAccount?.statusAprovacao,
        updatedAt: nowIso,
        isUniversal: formUserRole === 'super_admin',
        isAeeSpecialist: formUserIsAeeSpecialist === true ? true : undefined,
        area: isTeachingRole ? formUserArea || 'LGG' : undefined,
        disciplines: cleanedDisciplines,
        weeklyLimit: isTeachingRole ? Math.max(1, Number(formUserWeeklyLimit) || 32) : undefined,
        createdAt: editingUserAccount?.createdAt || nowIso,
        notes: formUserNotes.trim(),
        schoolId: targetSchoolId,
        anoLetivo: targetAccountYear,
        defaultSchoolId: formUserRole === 'super_admin' ? (formUserSchoolId || undefined) : undefined,
      };
      delete (accountPayload as any).pin;

      const updated = editingUserAccount
        ? usuarios.map(u => (u.id === editingUserAccount.id ? accountPayload : u))
        : [...usuarios, accountPayload];

      setUsuarios(updated);
      storageService.setUsers(updated);
      await firestoreService.saveUser(accountPayload, targetSchoolId);

      // Vínculo automático às vagas "Sem Professor (Aguardando Docente)" e horários já gerados
      let autoLinkSummary = '';
      if (isTeachingRole && formUserActive && targetSchoolId) {
        const targetWs = storageService.getTimetableWorkspace(targetSchoolId, activeAcademicYear);
        const targetClasses =
          targetSchoolId === (currentSchool?.id || activeSchoolId)
            ? classes
            : storageService.getClasses(targetSchoolId);
        const linkResult = autoLinkTeacherToPendingDemands(
          targetWs,
          targetClasses,
          accountPayload
        );

        if (linkResult.changed) {
          storageService.saveTimetableWorkspace(
            linkResult.workspace,
            true,
            targetSchoolId,
            activeAcademicYear
          );
          if (!isDemoModeActive()) {
            await firestoreService
              .saveTimetableWorkspace(linkResult.workspace, targetSchoolId, activeAcademicYear)
              .catch(() => {});
          }
        }

        if (linkResult.linkedDemandsCount > 0 || linkResult.filledSlotsCount > 0) {
          autoLinkSummary = ` Vínculo automático: ${linkResult.linkedDemandsCount} demanda(s) (${linkResult.linkedLessonsCount} aulas em ${linkResult.linkedClasses.join(', ') || 'turmas pendentes'})${
            linkResult.filledSlotsCount > 0
              ? ` e ${linkResult.filledSlotsCount} horário(s) preenchidos na grade.`
              : '.'
          }`;

          registrarAuditoria(
            'AUTO_VINCULO_DOCENTE_ATRIBUICAO',
            'grade_calendario',
            accountPayload.id,
            `Vínculo automático de ${accountPayload.name} (${accountPayload.roleLabel}) no ano ${activeAcademicYear}: ${linkResult.linkedDemandsCount} demanda(s) / ${linkResult.linkedLessonsCount} aula(s) atribuída(s) e ${linkResult.filledSlotsCount} slot(s) preenchidos na grade.`,
            { schoolId: targetSchoolId }
          );
        }
      }

      onRefresh();
      setIsUserFormModalOpen(false);
      setEditingUserAccount(null);
      showToast(
        (editingUserAccount
          ? `Cadastro de ${accountPayload.name} atualizado com sucesso${targetAccountYear ? ` (Ano Letivo ${targetAccountYear})` : ''}!`
          : `Acesso pré-criado para ${accountPayload.name} (${cleanEmail}) no Ano Letivo ${targetAccountYear || 2027}! No 1º login com Google, o acesso será liberado automaticamente.`) +
          autoLinkSummary,
        'sucesso',
        autoLinkSummary ? 7000 : 5000
      );
    } catch (err: any) {
      showToast('Erro ao salvar usuário: ' + (err?.message || 'tente novamente.'), 'erro');
    } finally {
      setIsSavingUser(false);
    }
  };

  const handleToggleUserActive = async (target: UserAccount) => {
    if (
      target.email?.toLowerCase() === MASTER_ADMIN_EMAIL.toLowerCase() ||
      target.id === currentUser.id
    ) {
      showToast('Não é permitido desativar a própria conta autenticada.', 'erro');
      return;
    }

    const currentlyActive = isAccountActive(target);
    const nextActive = !currentlyActive;

    if (target.role === 'pendente' && nextActive) {
      showToast(
        'Selecione um perfil (Administrador da Escola, Gestão/PAAC, Professor ou AOE) antes de ativar este usuário.',
        'erro'
      );
      openEditUserModal(target, { promptRoleSelection: true });
      return;
    }

    setTogglingUserId(target.id);
    try {
      const updatedAt = await firestoreService.setUserActiveStatus(target.id, nextActive);
      const updatedUser: UserAccount = {
        ...target,
        active: nextActive,
        ativo: nextActive,
        updatedAt,
      };
      const updatedList = usuarios.map(u => (u.id === target.id ? updatedUser : u));
      setUsuarios(updatedList);
      storageService.setUsers(updatedList);
      showToast(
        nextActive
          ? `Acesso ativado para ${updatedUser.name}.`
          : `Acesso bloqueado (inativo) para ${updatedUser.name}.`
      );
    } catch (err: any) {
      showToast('Erro ao atualizar status do usuário: ' + (err?.message || ''), 'erro');
    } finally {
      setTogglingUserId(null);
    }
  };

  const handleModalToggleActive = async () => {
    const nextActive = !formUserActive;

    if (
      editingUserAccount &&
      !nextActive &&
      (editingUserAccount.email?.toLowerCase() === MASTER_ADMIN_EMAIL.toLowerCase() ||
        editingUserAccount.id === currentUser.id)
    ) {
      showToast('Não é permitido desativar a própria conta autenticada.', 'erro');
      return;
    }

    if (formUserRole === 'pendente' && nextActive) {
      const msg =
        'Selecione um perfil (Administrador da Escola, Gestão/PAAC, Professor ou AOE) antes de ativar o acesso.';
      setFormRoleWarning(msg);
      showToast(msg, 'erro');
      userRoleSelectRef.current?.focus();
      return;
    }

    setFormRoleWarning(null);
    setFormUserActive(nextActive);

    if (!editingUserAccount) return;

    setIsTogglingModalActive(true);
    try {
      let updatedAt: string;
      let nextRole = editingUserAccount.role;
      let nextRoleLabel = editingUserAccount.roleLabel;
      let nextSchoolId = editingUserAccount.schoolId;
      let nextStatusAprovacao = editingUserAccount.statusAprovacao;
      let nextAnoLetivo = editingUserAccount.anoLetivo;

      if (
        editingUserAccount.role === 'pendente' &&
        nextActive &&
        (formUserRole === 'admin_escola' ||
          formUserRole === 'gestao_paac' ||
          formUserRole === 'professor' ||
          formUserRole === 'aoe')
      ) {
        const resolvedSchoolId = isUniversalMaster
          ? formUserSchoolId || editingUserAccount.schoolId || activeSchoolId || DEFAULT_SCHOOL_ID
          : currentUser.schoolId || editingUserAccount.schoolId || activeSchoolId || DEFAULT_SCHOOL_ID;
        const resolvedRoleLabel = getRoleLabel(formUserRole);
        const resolvedYear = formUserAnoLetivo || 2027;
        updatedAt = await firestoreService.approvePendingUserAccess({
          uid: editingUserAccount.id,
          role: formUserRole,
          schoolId: resolvedSchoolId,
          roleLabel: resolvedRoleLabel,
          anoLetivo: resolvedYear,
        });
        nextRole = formUserRole;
        nextRoleLabel = resolvedRoleLabel;
        nextSchoolId = resolvedSchoolId;
        nextStatusAprovacao = 'aprovado';
        nextAnoLetivo = resolvedYear;
      } else {
        updatedAt = await firestoreService.setUserActiveStatus(editingUserAccount.id, nextActive);
      }

      const syncedUser: UserAccount = {
        ...editingUserAccount,
        role: nextRole,
        roleLabel: nextRoleLabel,
        schoolId: nextSchoolId,
        anoLetivo: nextAnoLetivo,
        active: nextActive,
        ativo: nextActive,
        statusAprovacao: nextStatusAprovacao,
        updatedAt,
      };
      setEditingUserAccount(syncedUser);
      const updatedList = usuarios.map(u => (u.id === syncedUser.id ? syncedUser : u));
      setUsuarios(updatedList);
      storageService.setUsers(updatedList);
      showToast(
        nextActive
          ? `Acesso ativado para ${syncedUser.name}.`
          : `Acesso bloqueado (inativo) para ${syncedUser.name}.`
      );
    } catch (err: any) {
      setFormUserActive(!nextActive);
      showToast('Erro ao sincronizar status no Firestore: ' + (err?.message || ''), 'erro');
    } finally {
      setIsTogglingModalActive(false);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!userToDelete) return;
    if (
      userToDelete.isUniversal ||
      userToDelete.role === 'super_admin' ||
      userToDelete.email?.toLowerCase() === MASTER_ADMIN_EMAIL.toLowerCase()
    ) {
      showToast('O perfil do Proprietário Universal não pode ser excluído.', 'erro');
      setUserToDelete(null);
      return;
    }
    setIsDeletingUser(true);
    try {
      const updatedList = usuarios.filter(u => u.id !== userToDelete.id);
      setUsuarios(updatedList);
      storageService.setUsers(updatedList);
      await firestoreService.deleteUser(userToDelete.id, userToDelete.linkedFromId);

      setUserToDelete(null);
      showToast(`Usuário ${userToDelete.name} excluído com sucesso!`);
    } catch (err: any) {
      showToast('Erro ao excluir usuário: ' + err.message, 'erro');
    } finally {
      setIsDeletingUser(false);
    }
  };

  const handleConfirmResetUserLink = async () => {
    if (!userToResetLink || !isUniversalMaster) return;
    setIsResettingUserLink(true);
    try {
      const result = await firestoreService.resetUserLoginLink(userToResetLink);
      const refreshed = await firestoreService.getUsers(activeSchoolId);
      if (refreshed.length > 0) {
        setUsuarios(refreshed);
        storageService.setUsers(refreshed);
      } else {
        const nextList = usuarios.map(u =>
          u.id === userToResetLink.id ? result.cleanAccount : u
        );
        setUsuarios(nextList);
        storageService.setUsers(nextList);
      }
      onRefresh();
      setUserToResetLink(null);
      showToast(
        `Vínculo de login resetado para ${result.cleanAccount.name} (${result.cleanAccount.email}). ${result.deletedCount} documento(s) vinculado(s) removido(s), pré-cadastro recriado limpo e cache local limpo.`,
        'sucesso',
        6500
      );
    } catch (err: any) {
      showToast('Erro ao resetar vínculo de login: ' + (err?.message || 'tente novamente.'), 'erro');
    } finally {
      setIsResettingUserLink(false);
    }
  };

  const handleConfirmResetAllLinks = async () => {
    if (!isUniversalMaster) return;
    setIsResettingAllLinks(true);
    try {
      const result = await firestoreService.resetAllUserLoginLinks(usuariosFiltrados);
      const refreshed = await firestoreService.getUsers(activeSchoolId);
      if (refreshed.length > 0) {
        setUsuarios(refreshed);
        storageService.setUsers(refreshed);
      }
      onRefresh();
      setIsResetAllLinksModalOpen(false);
      showToast(
        `Reset concluído para ${result.resetUsersCount} servidor(es): ${result.deletedLinkedDocsCount} vínculo(s) antigo(s) removido(s), pré-cadastros limpos e cache local resetado.`,
        'sucesso',
        7000
      );
    } catch (err: any) {
      showToast('Erro ao resetar vínculos em massa: ' + (err?.message || 'tente novamente.'), 'erro');
    } finally {
      setIsResettingAllLinks(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Cabeçalho e Submenus Padronizados do Módulo */}
      <ModuleHeaderShell
        icon={isUniversalMaster ? <Shield className="w-5 h-5" /> : <Settings className="w-5 h-5" />}
        title={isUniversalMaster ? 'Painel Master' : 'Gerenciador'}
        helpTitle={isUniversalMaster ? 'Painel Master Global' : 'Gerenciador Central'}
        helpContent={
          isUniversalMaster
            ? 'Gerencie unidades escolares, libere módulos, controle a transição de ciclo letivo (2026/2027) e cadastre servidores por e-mail Google com isolamento total de dados.'
            : 'Configure turmas, estudantes, motivos e medidas de ocorrência, horários de aula, parâmetros de equipamentos, contas Google autorizadas e integrações em nuvem.'
        }
        hideArchivedBanner={activeSubTab === 'virada_2027' || activeSubTab === 'escolas'}
        actions={
          <>
            {onOpenNotifications && (
              <button
                type="button"
                onClick={onOpenNotifications}
                className={`px-3 py-1.5 rounded-lg font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap border ${
                  urgentNotificationCount > 0
                    ? 'bg-rose-50 hover:bg-rose-100 text-rose-800 border-rose-200'
                    : notificationCount > 0
                    ? 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border-indigo-200'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
                }`}
                title="Abrir Central de Alertas e Lembretes"
              >
                <Bell className="w-3.5 h-3.5" />
                <span>Alertas</span>
                {notificationCount > 0 && (
                  <span
                    className={`min-w-[18px] h-[18px] px-1 rounded-full text-white text-[10px] font-black flex items-center justify-center tabular-nums ${
                      urgentNotificationCount > 0 ? 'bg-rose-600' : 'bg-indigo-600'
                    }`}
                  >
                    {notificationCount > 99 ? '99+' : notificationCount}
                  </span>
                )}
              </button>
            )}
            {onExportOfflineBackup && (
              <button
                type="button"
                onClick={onExportOfflineBackup}
                className="px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                title="Baixar arquivo JSON com backup completo dos dados"
              >
                <Download className="w-3.5 h-3.5 text-emerald-600" />
                <span>Backup</span>
              </button>
            )}
            {onOpenRestoreBackup && !isDemoMode && (
              <button
                type="button"
                onClick={onOpenRestoreBackup}
                className="px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900 font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                title="Restaurar arquivo JSON de backup diretamente para o Firebase Cloud"
              >
                <Upload className="w-3.5 h-3.5 text-amber-600" />
                <span>Restaurar</span>
              </button>
            )}
            {isUniversalMaster && !isDemoMode && onStartDemoSimulation && (
              <button
                type="button"
                onClick={onStartDemoSimulation}
                className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-600 text-slate-950 font-extrabold rounded-lg text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-xs border border-amber-600/50"
                title="Abrir ambiente local isolado com dados fictícios 2027 sem gravar nada no Firebase"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                <span>Modo Simulação</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRefresh}
              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              title="Recarregar todos os cadastros"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Atualizar</span>
            </button>
          </>
        }
        tabs={[
          ...(isUniversalMaster
            ? ([
                {
                  id: 'escolas',
                  label: 'Unidades',
                  description:
                    'Cadastre escolas, controle módulos liberados e gerencie a transição de ano letivo (2026 / 2027).',
                  tone: 'indigo',
                  icon: <Building2 className="w-5 h-5" />,
                  badge: `${allSchools.length} escolas`,
                },
              ] as ModuleTabItem[])
            : []),
          ...(canManageYearTurnaround
            ? ([
                {
                  id: 'virada_2027',
                  label: 'Virada 2027',
                  description:
                    'Arquive 2026 com backup automático, libere 2027, renove a equipe e cadastre novos servidores.',
                  tone: 'amber',
                  icon: <Calendar className="w-5 h-5" />,
                  badge: '2026 → 2027',
                },
              ] as ModuleTabItem[])
            : []),
          {
            id: 'horarios_escola',
            label: 'Horários & PEI',
            description:
              'Configure horários das aulas, intervalos, almoço e horários fixos PEI (Tutoria, Clube Juvenil e ATPCG concomitante).',
            tone: 'indigo',
            icon: <Clock className="w-5 h-5" />,
          },
          {
            id: 'calendario_letivo',
            label: 'Calendário Letivo',
            description:
              'Defina bimestres, feriados, conselhos de classe, reuniões pedagógicas e Sábados Letivos do ano escolar.',
            tone: 'teal',
            icon: <Calendar className="w-5 h-5" />,
            badge: String(activeAcademicYear),
          },
          {
            id: 'curriculo_priorizado',
            label: 'Currículo',
            description:
              'Upload do Guia do Currículo Priorizado (PDF ou Excel) para pré-preencher os planos docentes.',
            tone: 'teal',
            icon: <BookOpen className="w-5 h-5" />,
          },
          {
            id: 'busca_ativa',
            label: 'Turmas & Alunos',
            description:
              'Cadastre turmas, importe listas de alunos em lote e atualize matrículas e telefones.',
            tone: 'blue',
            icon: <School className="w-5 h-5" />,
            badge: `${classes.length}T · ${students.length}A`,
          },
          {
            id: 'ocorrencias',
            label: 'Ocorrências',
            description:
              'Personalize motivos de ocorrência, medidas educativas e assistente IA.',
            tone: 'amber',
            icon: <AlertTriangle className="w-5 h-5" />,
            badge: ocorrenciasDb.ocorrencias.length,
          },
          {
            id: 'tablets',
            label: 'Equipamentos',
            description:
              'Inventário patrimonial central: cadastre tipos e unidades com status Em uso, Em reparo e Quebrado/Avariado.',
            tone: 'sky',
            icon: <Tablet className="w-5 h-5" />,
            badge: equipmentInventoryCount > 0 ? `${equipmentInventoryCount} un.` : undefined,
          },
          {
            id: 'usuarios',
            label: 'Usuários',
            description:
              'Cadastre servidores pelo E-mail Google, defina perfis de acesso e controle contas ativas.',
            tone: 'purple',
            icon: <Users className="w-5 h-5" />,
            badge: usuariosFiltrados.length,
          },
          {
            id: 'integracoes',
            label: 'Backup',
            description:
              'Status do banco em nuvem Firebase, WhatsApp institucional, backups e restauração.',
            tone: 'emerald',
            icon: <Database className="w-5 h-5" />,
          },
          {
            id: 'auditoria_lgpd',
            label: 'Auditoria LGPD',
            description:
              'Trilha imutável de auditoria (audit_logs) com filtros e emissão do Relatório de Transparência LGPD por Estudante.',
            tone: 'rose',
            icon: <ShieldCheck className="w-5 h-5" />,
            badge: 'LGPD',
          },
        ]}
        activeTabId={activeSubTab}
        onSelectTab={id => setActiveSubTab(id as SystemConfigSubTab)}
      />

      {/* TORRE DE CONTROLE MULTI-ESCOLAS (Exibida no topo do Painel Master Global) */}
      {isUniversalMaster && (activeSubTab === 'hub' || activeSubTab === 'escolas') && (
        <Suspense
          fallback={
            <div className="p-6 bg-white rounded-2xl border border-slate-200 text-center text-xs text-slate-500">
              Carregando Torre de Controle Multi-Escolas...
            </div>
          }
        >
          <MasterControlTower
            schools={allSchools}
            activeSchoolId={activeSchoolId}
            onSelectSchool={schoolId => {
              setActiveSchoolId(schoolId);
              if (onSelectSchool) onSelectSchool(schoolId);
            }}
            onOpenArchiveForSchool={schoolId => {
              setArchiveModalSchoolId(schoolId);
              setIsArchiveModalOpen(true);
            }}
            onOpenSchoolList={
              activeSubTab === 'hub' ? () => setActiveSubTab('escolas') : undefined
            }
          />
        </Suspense>
      )}

      {/* Barra de Unidade em Auxílio (Exibida ao Master quando está auxiliando abas internas de uma escola) */}
      {isUniversalMaster && activeSubTab !== 'escolas' && activeSubTab !== 'hub' && (
        <div className="bg-indigo-950 text-white rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs border border-indigo-800">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shrink-0">
              <Building2 className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                Configurando Unidade Escolar
              </div>
              <div className="text-sm font-bold text-white">
                {allSchools.find(s => s.id === activeSchoolId)?.name || currentSchool?.name || 'Unidade Escolar'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={activeSchoolId}
              onChange={e => {
                const newId = e.target.value;
                setActiveSchoolId(newId);
                if (onSelectSchool) onSelectSchool(newId);
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-900 border border-indigo-500/40 text-white text-xs font-semibold cursor-pointer"
            >
              {allSchools.map(s => (
                <option key={s.id} value={s.id}>
                  Auxiliar: {s.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setActiveSubTab('escolas')}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer transition-colors"
            >
              Lista de Escolas
            </button>
          </div>
        </div>
      )}

      {/* Toast de Mensagem */}
      {mensagem.texto && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-3 animate-in fade-in ${
            mensagem.tipo === 'sucesso'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {mensagem.tipo === 'sucesso' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600" />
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

      {/* Aviso discreto quando o ano letivo selecionado está arquivado (somente consulta) */}
      {isArchivedActiveYear &&
        activeSubTab !== 'virada_2027' &&
        activeSubTab !== 'escolas' &&
        activeSubTab !== 'auditoria_lgpd' && (
          <div className="p-3.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                <strong>Ano {activeAcademicYear} Arquivado • Somente Consulta:</strong> consultas e exportações permanecem liberadas, mas alterações operacionais ficam bloqueadas.
              </span>
            </div>
            {canManageYearTurnaround && (
              <button
                type="button"
                onClick={() => setActiveSubTab('virada_2027')}
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] cursor-pointer transition-colors"
              >
                Abrir Virada 2027
              </button>
            )}
          </div>
        )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA: VIRADA DE ANO & EQUIPE 2027 (Admin / Master)         */}
      {/* ========================================================================= */}
      {activeSubTab === 'virada_2027' && canManageYearTurnaround && (
        <Suspense
          fallback={
            <div className="p-8 text-center text-xs text-slate-500">
              Carregando painel de Virada de Ano &amp; Equipe 2027...
            </div>
          }
        >
          <YearTransitionTab
            school={activeSchoolObj}
            currentUser={currentUser}
            allUsers={usuarios}
            classes={classes}
            activeAcademicYear={activeAcademicYear}
            onUsersUpdated={nextUsers => {
              setUsuarios(nextUsers);
              storageService.setUsers(nextUsers);
            }}
            onSchoolUpdated={handleSchoolStatusChanged}
            onChangeAcademicYear={onChangeAcademicYear}
            onNavigateToModule={onNavigateToModule}
            onRefresh={onRefresh}
            showToast={showToast}
          />
        </Suspense>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA: HORÁRIOS DE AULAS, INTERVALOS & FIXOS PEI            */}
      {/* ========================================================================= */}
      {activeSubTab === 'horarios_escola' && (
        <Suspense
          fallback={
            <div className="p-8 text-center text-xs text-slate-500">
              Carregando estrutura de Horários &amp; PEI...
            </div>
          }
        >
          <SchoolScheduleConfigTab
            schoolId={activeSchoolId}
            school={activeSchoolObj}
            currentUser={currentUser}
            classes={classes}
            activeAcademicYear={activeAcademicYear}
            onChangeAcademicYear={onChangeAcademicYear}
            isArchivedYear={isArchivedActiveYear}
            onSaved={onRefresh}
            showToast={showToast}
          />
        </Suspense>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA: CALENDÁRIO LETIVO (CENTRALIZADO)                     */}
      {/* ========================================================================= */}
      {activeSubTab === 'calendario_letivo' && (
        <Suspense
          fallback={
            <div className="p-8 text-center text-xs text-slate-500">
              Carregando Calendário Letivo...
            </div>
          }
        >
          <SchoolCalendarPanel
            currentUser={currentUser}
            canEdit={!isArchivedActiveYear}
            activeAcademicYear={activeAcademicYear}
            school={activeSchoolObj}
            onChangeAcademicYear={onChangeAcademicYear}
            onSaved={onRefresh}
          />
        </Suspense>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA: BASE DO GUIA DO CURRÍCULO PRIORIZADO (MASTER)        */}
      {/* ========================================================================= */}
      {activeSubTab === 'curriculo_priorizado' && (
        <Suspense fallback={<div className="p-8 text-center text-xs text-slate-500">Carregando Base Curricular...</div>}>
          <PrioritizedCurriculumManager
            schoolId={activeSchoolId}
            currentUser={currentUser}
            curricula={masterCurricula}
            activeYear={activeAcademicYear || DEFAULT_ACADEMIC_YEAR}
          />
        </Suspense>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA 0: UNIDADES ESCOLARES (Exclusivo Painel Master)       */}
      {/* ========================================================================= */}
      {activeSubTab === 'escolas' && isUniversalMaster && (
        <div className="space-y-6">
          {/* Card Destaque: Modo Simulação (Demonstração 2027) — Exclusivo Master Global */}
          {!isDemoMode && onStartDemoSimulation && (
            <div className="rounded-2xl border-2 border-amber-300 bg-gradient-to-r from-amber-50 via-white to-indigo-50/70 p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-11 h-11 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center shrink-0 shadow-xs">
                  <FlaskConical className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-black text-slate-900">
                      Modo Simulação — Demonstração 2027 (Sandbox 100% Local)
                    </h3>
                    <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 border border-amber-300">
                      Zero gravação no Firebase
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed max-w-3xl">
                    Carregue instantaneamente a unidade fictícia <strong>EE Prof. Antônio Carlos — PEI (Demonstração 2027)</strong> com <strong>6 turmas</strong> (6º A, 7º B, 8º A, 9º A, 1ª Série A e 2ª Série B), <strong>120 estudantes</strong> (com perfis Inclusão/DUA e 6 casos em busca ativa), frequência diária, entradas e saídas, ocorrências, tablets e calendário 2027. Ideal para apresentações e testes de perfil sem tocar no banco real.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onStartDemoSimulation}
                className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-colors whitespace-nowrap shrink-0 border border-amber-600/40"
              >
                <FlaskConical className="w-4 h-4" />
                <span>Iniciar Modo Simulação (Demo 2027)</span>
              </button>
            </div>
          )}

          {/* Seção Global: Ciclo Letivo e Transição (2026 Vigente + Liberação de 2027) */}
          <div className="bg-white rounded-2xl border border-indigo-200 p-5 shadow-2xs space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center shrink-0">
                  <Calendar className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 flex items-center gap-2 flex-wrap">
                    <span>Ciclo Letivo e Transição (Configuração Global)</span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                      {allSchools.filter(s => getSchoolAcademicCycle(s).anoVigente === 2026).length} escola(s) em 2026
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 border border-blue-200">
                      {allSchools.filter(s => getSchoolAcademicCycle(s).ano2027Liberado).length} com 2027 liberado
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Mantenha 2026 como ano vigente para a operação diária e libere o ambiente isolado de planejamento de 2027 quando desejar.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
                <button
                  type="button"
                  onClick={() => {
                    setArchiveModalSchoolId(activeSchoolId || allSchools[0]?.id || '');
                    setIsArchiveModalOpen(true);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Archive className="w-4 h-4 text-indigo-700 shrink-0" />
                  <span>Exportar Arquivo Histórico do Ano (.json)</span>
                </button>

                {allSchools.some(s => getSchoolAcademicCycle(s).anoVigente < 2027) && (
                  <button
                    type="button"
                    onClick={() => openTransition2027Modal({ scope: 'global' })}
                    className="px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-950 border border-amber-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                    <span>Definir 2027 como Ano Vigente (Encerrar ciclo 2026)</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-slate-100 items-end">
              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={globalAno2027Liberado}
                  onChange={e => setGlobalAno2027Liberado(e.target.checked)}
                  className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                />
                <div className="text-xs">
                  <strong className="block text-slate-900">Liberar ambiente de planejamento 2027</strong>
                  <span className="text-[11px] text-slate-500">
                    Exibe o seletor [2026 • Ano Vigente] / [2027 • Planejamento] no cabeçalho.
                  </span>
                </div>
              </label>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">
                  Perfil com Acesso a 2027
                </label>
                <select
                  value={globalPerfilAcesso2027}
                  onChange={e => setGlobalPerfilAcesso2027(e.target.value as SchoolYearAccessProfile)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800"
                >
                  <option value="apenas_gestao_master">Apenas Gestão Escolar e Master</option>
                  <option value="toda_escola">Toda a Escola (Gestão, Professores e AOE)</option>
                </select>
              </div>

              <button
                type="button"
                disabled={isApplyingGlobalCycle}
                onClick={handleApplyGlobalCycleConfig}
                className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50"
              >
                {isApplyingGlobalCycle ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                <span>Aplicar a Todas as Escolas</span>
              </button>
            </div>
          </div>

          {/* Barra de Ação Multi-Escolas */}
          <div className="bg-white rounded-xl border border-slate-200 px-4 py-3.5 shadow-2xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-bold text-slate-900">
                Unidades Escolares Cadastradas ({allSchools.length})
              </h3>
              <InfoTooltip
                title="Gestão Multi-Escolas"
                content="Libere ou bloqueie módulos de acordo com o plano de cada instituição, controle o ciclo letivo (2026/2027) e preste auxílio técnico nos cadastros."
              />
            </div>

            <button
              type="button"
              onClick={openNewSchoolModal}
              className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Cadastrar Nova Escola</span>
            </button>
          </div>

          {/* Lista de Escolas Cadastradas */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
            {allSchools.map(sch => {
              const isCurrent = sch.id === activeSchoolId;
              const schCycle = getSchoolAcademicCycle(sch);
              const schoolOperatorsCount = usuarios.filter(
                u => !u.isUniversal && u.role !== 'super_admin' && u.id !== 'usr-master' && (u.schoolId || 'ee-arlindo-silvestre') === sch.id
              ).length;
              return (
                <div
                  key={sch.id}
                  className={`bg-white rounded-2xl border-2 p-5 transition-all flex flex-col justify-between shadow-xs ${
                    isCurrent
                      ? 'border-indigo-600 ring-2 ring-indigo-500/20 bg-indigo-50/20'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-3">
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                            isCurrent
                              ? 'bg-indigo-600 text-white shadow-xs'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          <School className="w-6 h-6" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="text-base font-black text-slate-900 leading-tight">
                              {sch.name}
                            </h4>
                            {isCurrent && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-black bg-indigo-600 text-white px-2 py-0.5 rounded-full uppercase tracking-wider">
                                <CheckCircle2 className="w-3 h-3" />
                                Em Auxílio Ativo
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 font-medium mt-0.5">
                            ID: <code className="bg-slate-100 text-slate-700 px-1 py-0.5 rounded text-[11px] font-mono">{sch.id}</code> • <strong>{schoolOperatorsCount}</strong> operadores vinculados
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5 py-3 border-y border-slate-100 text-xs text-slate-600">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">Código CIE / INEP:</span>
                        <span className="font-semibold text-slate-800">{sch.codeCie || 'Não informado'}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">Rede de Ensino:</span>
                        <span className="font-semibold text-slate-800">{sch.network || 'Rede Pública'}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400">Município / UF:</span>
                        <span className="font-semibold text-slate-800">{sch.city || 'Não informado'}</span>
                      </div>
                      {sch.directorName && (
                        <div className="flex items-center justify-between">
                          <span className="text-slate-400">Direção Escolar:</span>
                          <span className="font-semibold text-slate-800">{sch.directorName}</span>
                        </div>
                      )}
                      {sch.phone && (
                        <div className="flex items-center justify-between">
                          <span className="text-slate-400">Telefone:</span>
                          <span className="font-semibold text-slate-800">{sch.phone}</span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-400">Status dos Anos:</span>
                        <span className="font-bold text-slate-800 flex items-center gap-1.5 flex-wrap justify-end">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] ${
                              schCycle.status2026 === 'arquivado'
                                ? 'bg-amber-50 text-amber-800 border-amber-300'
                                : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            }`}
                          >
                            2026 • {schCycle.status2026 === 'arquivado' ? 'Arquivado' : 'Vigente'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] ${
                              schCycle.status2027 === 'vigente'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : schCycle.status2027 === 'liberado'
                                ? 'bg-sky-50 text-sky-800 border-sky-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                            }`}
                          >
                            2027 •{' '}
                            {schCycle.status2027 === 'vigente'
                              ? 'Vigente'
                              : schCycle.status2027 === 'liberado'
                              ? `Liberado (${schCycle.perfilAcesso2027 === 'toda_escola' ? 'Toda Escola' : 'Gestão'})`
                              : 'Bloqueado'}
                          </span>
                        </span>
                      </div>
                    </div>

                    {/* Módulos & Sistemas Habilitados no Painel desta Escola */}
                    <div className="pt-2.5 mt-2.5 border-t border-slate-100">
                      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                        Módulos Liberados nesta Escola:
                      </p>
                      <div className="flex flex-wrap gap-1">
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${isModuleEnabled(sch, 'diario') ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-400 line-through'}`}>
                          Frequência Diária
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${isModuleEnabled(sch, 'portaria') ? 'bg-indigo-100 text-indigo-800 border border-indigo-200' : 'bg-slate-100 text-slate-400 line-through'}`}>
                          Entradas &amp; Saídas
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${isModuleEnabled(sch, 'busca_ativa') ? 'bg-blue-100 text-blue-800 border border-blue-200' : 'bg-slate-100 text-slate-400 line-through'}`}>
                          Busca Ativa
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${isModuleEnabled(sch, 'ocorrencias') ? 'bg-amber-100 text-amber-800 border border-amber-200' : 'bg-slate-100 text-slate-400 line-through'}`}>
                          Ocorrências
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${isModuleEnabled(sch, 'tablets') ? 'bg-purple-100 text-purple-800 border border-purple-200' : 'bg-slate-100 text-slate-400 line-through'}`}>
                          Tablets
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${isModuleEnabled(sch, 'relatorios') ? 'bg-teal-100 text-teal-800 border border-teal-200' : 'bg-slate-100 text-slate-400 line-through'}`}>
                          Relatórios
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${isModuleEnabled(sch, 'recursos_ia') ? 'bg-violet-100 text-violet-900 border border-violet-300' : 'bg-slate-100 text-slate-600 border border-slate-200'}`}>
                          {isModuleEnabled(sch, 'recursos_ia') ? 'IA Premium Ativa' : 'Modo 100% Local'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Ações Master para a Escola (Apenas Liberação de Módulos e Auxílio de Cadastros) */}
                  <div className="pt-4 mt-4 border-t border-slate-100 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => openEditSchoolModal(sch)}
                        className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs transition-colors"
                        title="Liberar/Bloquear módulos e editar dados institucionais desta escola"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        <span>Liberar Módulos & Dados</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setActiveSchoolId(sch.id);
                          if (onSelectSchool) onSelectSchool(sch.id);
                          setActiveSubTab('busca_ativa');
                          showToast(`Modo de auxílio de cadastros ativo para: ${sch.name}`);
                        }}
                        className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs transition-colors"
                      >
                        <Settings className="w-3.5 h-3.5" />
                        <span>Auxiliar Cadastros</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSchoolId(sch.id);
                          if (onSelectSchool) onSelectSchool(sch.id);
                          setActiveSubTab('virada_2027');
                        }}
                        className="px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                        title="Gerenciar arquivamento de 2026, liberação de 2027 e renovação/cadastro da equipe 2027"
                      >
                        {schCycle.status2026 === 'arquivado' ? (
                          <RotateCcw className="w-3.5 h-3.5 text-amber-700" />
                        ) : (
                          <Archive className="w-3.5 h-3.5 text-amber-700" />
                        )}
                        <span>
                          {schCycle.status2026 === 'arquivado'
                            ? 'Virada 2027 / Reabrir 2026'
                            : 'Virada 2027 & Arquivar 2026'}
                        </span>
                      </button>

                      {schCycle.status2027 === 'bloqueado' ? (
                        <button
                          type="button"
                          onClick={() => handleQuickRelease2027ForSchool(sch)}
                          className="px-3 py-2 rounded-xl border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-900 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                          title="Liberar imediatamente o ambiente de planejamento 2027 para esta unidade"
                        >
                          <Unlock className="w-3.5 h-3.5 text-sky-700" />
                          <span>Liberar Ano 2027</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setCriteriaModalSchool(sch)}
                          className="px-3 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                          title="Configurar critérios padrão e personalizados da grade para esta unidade escolar"
                        >
                          <Sliders className="w-3.5 h-3.5 text-indigo-600" />
                          <span>Critérios da Grade</span>
                        </button>
                      )}
                    </div>

                    {schCycle.status2027 === 'bloqueado' && (
                      <button
                        type="button"
                        onClick={() => setCriteriaModalSchool(sch)}
                        className="w-full px-3 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                        title="Configurar critérios padrão e personalizados da grade para esta unidade escolar"
                      >
                        <Sliders className="w-3.5 h-3.5 text-indigo-600" />
                        <span>Critérios da Grade (Master)</span>
                      </button>
                    )}

                    {allSchools.length > 1 && sch.id !== 'ee-arlindo-silvestre' && (
                      <div className="flex items-center justify-end pt-1">
                        <button
                          type="button"
                          onClick={() => setSchoolToDelete(sch)}
                          className="px-2.5 py-1.5 rounded-xl border border-rose-200 hover:bg-rose-50 text-rose-700 text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
                          title="Excluir unidade escolar"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remover Unidade</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Modal de Cadastrar / Editar Escola */}
          {isSchoolModalOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
              <div className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
                <div className="shrink-0 bg-slate-900 text-white px-4 py-3.5 sm:px-6 sm:py-4 flex items-center justify-between border-b border-slate-800">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center text-white shrink-0">
                      <Building2 className="w-5 h-5 text-indigo-200" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm sm:text-base font-bold text-white truncate">
                        {editingSchool ? 'Editar Unidade Escolar' : 'Cadastrar Nova Unidade Escolar'}
                      </h3>
                      <p className="text-xs text-slate-400 truncate">
                        EduScope 360 SaaS • Plataforma Multi-Institucional
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsSchoolModalOpen(false)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                    aria-label="Fechar modal"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <form onSubmit={handleSaveSchool} className="flex flex-col flex-1 min-h-0">
                  <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Nome da escola *
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="Ex: EE Maria José"
                      value={schoolFormName}
                      onChange={e => setSchoolFormName(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm font-semibold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                        CIE / INEP
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: 045892"
                        value={schoolFormCodeCie}
                        onChange={e => setSchoolFormCodeCie(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                        Rede
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: Estadual ou Municipal"
                        value={schoolFormNetwork}
                        onChange={e => setSchoolFormNetwork(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                        Município / UF
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: São Paulo - SP"
                        value={schoolFormCity}
                        onChange={e => setSchoolFormCity(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                        Telefone
                      </label>
                      <input
                        type="text"
                        placeholder="Ex: (11) 3456-7890"
                        value={schoolFormPhone}
                        onChange={e => setSchoolFormPhone(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Endereço
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: Rua das Flores, 100"
                      value={schoolFormAddress}
                      onChange={e => setSchoolFormAddress(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Direção responsável
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: Maria Aparecida Silva"
                      value={schoolFormDirector}
                      onChange={e => setSchoolFormDirector(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  {!editingSchool && (
                    <div className="space-y-3">
                      {/* Assistente de Implantação Rápida (Clonar Escola Modelo) */}
                      <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3.5 space-y-2.5">
                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            id="clone-template-checkbox"
                            checked={schoolFormCloneTemplate}
                            onChange={e => setSchoolFormCloneTemplate(e.target.checked)}
                            className="mt-0.5 rounded text-emerald-600 focus:ring-emerald-500"
                          />
                          <label htmlFor="clone-template-checkbox" className="text-xs text-emerald-950 cursor-pointer">
                            <strong className="font-extrabold flex items-center gap-1.5">
                              <Copy className="w-3.5 h-3.5 text-emerald-700" />
                              <span>Copiar configurações padrão de uma escola modelo (Onboarding 1 min)</span>
                            </strong>
                            <span className="block text-[11px] text-emerald-900/80 mt-0.5">
                              Importa automaticamente horários de sinal PEI, tipos de ocorrência e medidas, modelos de mensagens de Busca Ativa, calendário base e critérios de ATPC/ATPCA (sem copiar dados de alunos).
                            </span>
                          </label>
                        </div>

                        {schoolFormCloneTemplate && (
                          <div className="pl-6">
                            <label className="block text-[10px] font-bold uppercase text-emerald-900 mb-1">
                              Escola Modelo de Origem
                            </label>
                            <select
                              value={schoolFormTemplateId}
                              onChange={e => setSchoolFormTemplateId(e.target.value)}
                              className="w-full px-3 py-1.5 rounded-lg border border-emerald-300 bg-white text-xs font-semibold text-slate-800"
                            >
                              {allSchools.map(sch => (
                                <option key={sch.id} value={sch.id}>
                                  Modelo: {sch.name} {sch.codeCie ? `(CIE ${sch.codeCie})` : ''}
                                </option>
                              ))}
                              <option value="__PEI_DEFAULT__">
                                Padrão Oficial PEI — Rede Estadual SP (Horários, Ocorrências, Busca Ativa e ATPC)
                              </option>
                            </select>
                          </div>
                        )}
                      </div>

                      {/* Primeiro Administrador Escolar (admin_escola) */}
                      <div className="bg-violet-50/70 border border-violet-200 rounded-xl p-3.5 space-y-2.5">
                        <div className="text-xs font-extrabold text-violet-950 flex items-center gap-1.5">
                          <UserPlus className="w-3.5 h-3.5 text-violet-700" />
                          <span>1º Administrador Escolar (admin_escola) — Acesso Google Imediato</span>
                        </div>
                        <p className="text-[11px] text-violet-900/80">
                          Opcionalmente, informe o e-mail Google do diretor/administrador para liberar o login da nova escola no mesmo instante.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <input
                            type="text"
                            placeholder="Nome do Administrador Escolar"
                            value={schoolFormFirstAdminName}
                            onChange={e => setSchoolFormFirstAdminName(e.target.value)}
                            className="w-full px-3 py-1.5 rounded-lg border border-violet-300 bg-white text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                          />
                          <input
                            type="email"
                            placeholder="direcao@prof.educacao.sp.gov.br"
                            value={schoolFormFirstAdminEmail}
                            onChange={e => setSchoolFormFirstAdminEmail(e.target.value)}
                            className="w-full px-3 py-1.5 rounded-lg border border-violet-300 bg-white text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                          />
                        </div>
                      </div>

                      {/* Turmas Padrão */}
                      <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3 flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          id="seed-checkbox"
                          checked={schoolFormSeedDefaults}
                          onChange={e => setSchoolFormSeedDefaults(e.target.checked)}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <label htmlFor="seed-checkbox" className="text-xs text-indigo-900 cursor-pointer">
                          <strong className="block font-bold">Criar turmas padrão iniciais para esta escola</strong>
                          Cria automaticamente turmas de Ensino Fundamental (6º ao 9º Ano) e Ensino Médio prontas para uso.
                        </label>
                      </div>
                    </div>
                  )}

                  {/* Liberação de Sistemas e Módulos para esta Escola (Licenciamento Flexível) */}
                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div>
                        <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider">
                          Sistemas & Módulos Habilitados
                        </label>
                        <p className="text-[11px] text-slate-500">
                          {isUniversalMaster
                            ? 'Defina quais funcionalidades estarão liberadas no painel desta instituição.'
                            : 'Módulos liberados para esta escola (gerenciado pelo Administrador Universal).'}
                        </p>
                      </div>

                      {isUniversalMaster && (
                        <div className="flex items-center gap-1.5 text-xs">
                          <button
                            type="button"
                            onClick={() =>
                              setSchoolFormModules(prev => ({
                                ...prev,
                                diario: true,
                                portaria: true,
                                busca_ativa: true,
                                ocorrencias: true,
                                tablets: true,
                                grade_calendario: true,
                                planejamento: true,
                                agenda_docente: true,
                                sintese_bimestral: true,
                                relatorios: true,
                              }))
                            }
                            className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-[10px] border border-indigo-200 cursor-pointer"
                          >
                            Liberar Padrão
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSchoolFormModules({
                                diario: false,
                                portaria: false,
                                busca_ativa: true,
                                ocorrencias: true,
                                tablets: false,
                                grade_calendario: false,
                                planejamento: false,
                                agenda_docente: false,
                                sintese_bimestral: false,
                                relatorios: true,
                                recursos_ia: false,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold text-[10px] border border-amber-200 cursor-pointer"
                          >
                            Apenas Busca Ativa
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                      {/* Diário de Classe */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.diario !== false
                          ? 'border-emerald-300 bg-emerald-50/60 text-emerald-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.diario !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, diario: e.target.checked }))}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Frequência Diária &amp; Chamada</strong>
                          <span className="text-[10px] text-slate-500">Lançamento de frequências e ausências</span>
                        </div>
                      </label>

                      {/* Entradas & Saídas */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.portaria !== false
                          ? 'border-indigo-300 bg-indigo-50/60 text-indigo-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.portaria !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, portaria: e.target.checked }))}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Entradas &amp; Saídas</strong>
                          <span className="text-[10px] text-slate-500">Entradas tardias e saídas autorizadas</span>
                        </div>
                      </label>

                      {/* Busca Ativa */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.busca_ativa !== false
                          ? 'border-blue-300 bg-blue-50/60 text-blue-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.busca_ativa !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, busca_ativa: e.target.checked }))}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Busca Ativa & WhatsApp</strong>
                          <span className="text-[10px] text-slate-500">Alertas automáticos e fichas de busca ativa</span>
                        </div>
                      </label>

                      {/* Ocorrências */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.ocorrencias !== false
                          ? 'border-amber-300 bg-amber-50/60 text-amber-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.ocorrencias !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, ocorrencias: e.target.checked }))}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Ocorrências & Mediação</strong>
                          <span className="text-[10px] text-slate-500">Registros pedagógicos e devolutivas</span>
                        </div>
                      </label>

                      {/* Tablets */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.tablets !== false
                          ? 'border-purple-300 bg-purple-50/60 text-purple-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.tablets !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, tablets: e.target.checked }))}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Agendamento de Tablets</strong>
                          <span className="text-[10px] text-slate-500">Reserva de kits e grade tecnológica</span>
                        </div>
                      </label>

                      {/* Relatórios SEDUC */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.relatorios !== false
                          ? 'border-teal-300 bg-teal-50/60 text-teal-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.relatorios !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, relatorios: e.target.checked }))}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Relatórios & Dossiês</strong>
                          <span className="text-[10px] text-slate-500">Relatório Oficial com assinaturas</span>
                        </div>
                      </label>

                      {/* Grade Curricular & Calendário Letivo */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.grade_calendario !== false
                          ? 'border-indigo-300 bg-indigo-50/60 text-indigo-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.grade_calendario !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, grade_calendario: e.target.checked }))}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Grade Curricular & Calendário</strong>
                          <span className="text-[10px] text-slate-500">Gerador de horários, critérios anuais e calendário</span>
                        </div>
                      </label>

                      {/* Planejamento Pedagógico */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.planejamento !== false
                          ? 'border-indigo-300 bg-indigo-50/60 text-indigo-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.planejamento !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, planejamento: e.target.checked }))}
                          className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Planejamento Pedagógico</strong>
                          <span className="text-[10px] text-slate-500">Plano de Ensino, Guia, Quinzenais e alertas</span>
                        </div>
                      </label>

                      {/* Agenda Docente */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.agenda_docente !== false
                          ? 'border-emerald-300 bg-emerald-50/60 text-emerald-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.agenda_docente !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, agenda_docente: e.target.checked }))}
                          className="mt-0.5 rounded text-emerald-600 focus:ring-emerald-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Agenda Docente Livre</strong>
                          <span className="text-[10px] text-slate-500">Registro livre de funções diárias e visão semanal</span>
                        </div>
                      </label>

                      {/* Síntese Bimestral */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.sintese_bimestral !== false
                          ? 'border-blue-300 bg-blue-50/60 text-blue-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.sintese_bimestral !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, sintese_bimestral: e.target.checked }))}
                          className="mt-0.5 rounded text-blue-600 focus:ring-blue-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Síntese Bimestral</strong>
                          <span className="text-[10px] text-slate-500">Planilha colaborativa de médias, Sala do Futuro e Conselho</span>
                        </div>
                      </label>

                      {/* Tutoria PEI */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.tutoria !== false
                          ? 'border-purple-300 bg-purple-50/60 text-purple-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.tutoria !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, tutoria: e.target.checked }))}
                          className="mt-0.5 rounded text-purple-600 focus:ring-purple-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Tutoria PEI</strong>
                          <span className="text-[10px] text-slate-500">Meus tutorados, Projeto de Vida, atendimentos e ficha oficial</span>
                        </div>
                      </label>

                      {/* Educação Especial (AEE / PAEE / DUA) */}
                      <label className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.educacao_especial !== false
                          ? 'border-violet-300 bg-violet-50/60 text-violet-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-400 opacity-60'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.educacao_especial !== false}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, educacao_especial: e.target.checked }))}
                          className="mt-0.5 rounded text-violet-600 focus:ring-violet-500"
                        />
                        <div>
                          <strong className="block text-slate-800">Educação Especial</strong>
                          <span className="text-[10px] text-slate-500">Planos PAEE, diário AEE, devolutivas e Guia DUA</span>
                        </div>
                      </label>
                    </div>

                    {/* Adicional Opcional: Plano com Inteligência Artificial (Desativado por padrão = 100% local e sem custos) */}
                    <div className="pt-2.5 mt-2 border-t border-slate-200">
                      <label className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs transition-colors ${
                        isUniversalMaster ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        schoolFormModules.recursos_ia === true
                          ? 'border-violet-400 bg-violet-50/80 text-violet-950 font-semibold'
                          : 'border-slate-200 bg-white text-slate-600'
                      }`}>
                        <input
                          type="checkbox"
                          disabled={!isUniversalMaster}
                          checked={schoolFormModules.recursos_ia === true}
                          onChange={e => setSchoolFormModules(prev => ({ ...prev, recursos_ia: e.target.checked }))}
                          className="mt-0.5 rounded text-violet-600 focus:ring-violet-500"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <strong className="text-slate-900">Recursos de IA (Plano Premium / Opcional)</strong>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${
                              schoolFormModules.recursos_ia === true
                                ? 'bg-violet-600 text-white'
                                : 'bg-slate-200 text-slate-700'
                            }`}>
                              {schoolFormModules.recursos_ia === true ? 'IA Liberada' : '100% Local · Custo Zero'}
                            </span>
                          </div>
                          <span className="block text-[10px] text-slate-500 mt-0.5 leading-snug">
                            Desativado por padrão. Quando desmarcado, Rascunho Assistido e demais recursos rodam 100% localmente sem consumo de créditos de IA. Ative apenas para escolas que contratarem o plano com IA.
                          </span>
                        </div>
                      </label>
                    </div>
                  </div>

                  {/* Seção por Escola: Ciclo Letivo e Transição */}
                  <div className="bg-blue-50/50 border border-blue-200 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div>
                        <label className="block text-xs font-bold text-blue-950 uppercase tracking-wider flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-blue-600" />
                          <span>Ciclo Letivo e Transição</span>
                        </label>
                        <p className="text-[11px] text-blue-800/80">
                          Controle o ano letivo vigente e a liberação do ambiente isolado de planejamento de 2027.
                        </p>
                      </div>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white text-blue-900 border border-blue-200">
                        Vigente: {schoolFormAnoVigente}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                          Ano Vigente (anoVigente)
                        </label>
                        <select
                          value={schoolFormAnoVigente}
                          disabled={!isUniversalMaster}
                          onChange={e => {
                            const nextYear = Number(e.target.value);
                            setSchoolFormAnoVigente(nextYear);
                            if (nextYear === 2027) setSchoolFormAno2027Liberado(true);
                          }}
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800"
                        >
                          <option value={2026}>2026 (Operação Diária Vigente)</option>
                          <option value={2027}>2027 (Ciclo 2026 Encerrado)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                          Perfil de Acesso 2027
                        </label>
                        <select
                          value={schoolFormPerfilAcesso2027}
                          disabled={!isUniversalMaster}
                          onChange={e => setSchoolFormPerfilAcesso2027(e.target.value as SchoolYearAccessProfile)}
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800"
                        >
                          <option value="apenas_gestao_master">Apenas Gestão e Master</option>
                          <option value="toda_escola">Toda a Escola</option>
                        </select>
                      </div>
                    </div>

                    <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-blue-200 bg-white text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!isUniversalMaster || schoolFormAnoVigente === 2027}
                        checked={schoolFormAnoVigente === 2027 ? true : schoolFormAno2027Liberado}
                        onChange={e => setSchoolFormAno2027Liberado(e.target.checked)}
                        className="mt-0.5 rounded text-blue-600 focus:ring-blue-500"
                      />
                      <div>
                        <strong className="block text-slate-900">Liberar ambiente de planejamento de 2027 (ano2027Liberado)</strong>
                        <span className="text-[10px] text-slate-500">
                          Habilita o seletor [2026 • Ano Vigente] / [2027 • Planejamento] sem misturar dados de 2026.
                        </span>
                      </div>
                    </label>

                    {editingSchool && schoolFormAnoVigente === 2026 && isUniversalMaster && (
                      <div className="pt-2 border-t border-blue-200/70">
                        <button
                          type="button"
                          onClick={() => openTransition2027Modal({ scope: 'single', school: editingSchool })}
                          className="w-full px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-950 border border-amber-300 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                          <span>Definir 2027 como Ano Vigente (Encerrar ciclo 2026)</span>
                        </button>
                      </div>
                    )}
                  </div>

                  </div>

                  <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
                    <button
                      type="button"
                      onClick={() => setIsSchoolModalOpen(false)}
                      className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer transition-colors"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingSchool}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer transition-colors flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                    >
                      {isSavingSchool ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Salvando...</span>
                        </>
                      ) : (
                        <>
                          <Save className="w-3.5 h-3.5" />
                          <span>{editingSchool ? 'Salvar Alterações' : 'Cadastrar Escola'}</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Modal de Confirmação Dupla: Definir 2027 como Ano Vigente (Encerrar ciclo 2026) */}
          {transitionModalTarget && (
            <div className="fixed inset-0 z-60 flex items-center justify-center p-3 sm:p-6 bg-slate-900/75 backdrop-blur-sm animate-in fade-in duration-150">
              <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-amber-300 overflow-hidden pointer-events-auto">
                <div className="shrink-0 bg-amber-600 text-white px-4 py-3.5 sm:px-6 sm:py-4 flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertTriangle className="w-5 h-5 shrink-0" />
                    <h3 className="text-sm font-black truncate">Encerrar Ciclo 2026 e Ativar 2027</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTransitionModalTarget(null)}
                    className="p-1 rounded-lg text-amber-100 hover:text-white hover:bg-amber-700/50 cursor-pointer shrink-0"
                    aria-label="Fechar modal"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 text-xs">
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-amber-950 leading-relaxed">
                    <p className="font-bold mb-1">
                      {transitionModalTarget.scope === 'global'
                        ? `Esta ação definirá 2027 como Ano Vigente em TODAS as ${allSchools.length} escolas cadastradas.`
                        : `Esta ação definirá 2027 como Ano Vigente na unidade "${transitionModalTarget.school.name}".`}
                    </p>
                    <p>
                      Os dados de 2026 permanecerão preservados no histórico e não serão apagados, mas o login padrão passará a abrir diretamente no ano letivo de <strong>2027</strong>. Use apenas após o último dia letivo de 2026.
                    </p>
                  </div>

                  {/* Confirmação 1 */}
                  <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={transitionStep1Checked}
                      onChange={e => setTransitionStep1Checked(e.target.checked)}
                      className="mt-0.5 rounded text-amber-600 focus:ring-amber-500"
                    />
                    <span className="text-slate-700 font-semibold leading-snug">
                      1ª Confirmação: Confirmo que o ano letivo de 2026 e o fechamento do 4º bimestre foram concluídos.
                    </span>
                  </label>

                  {/* Confirmação 2 */}
                  <div>
                    <label className="block font-bold text-slate-700 uppercase mb-1">
                      2ª Confirmação: Digite <span className="font-mono text-rose-700">ENCERRAR 2026</span>
                    </label>
                    <input
                      type="text"
                      value={transitionConfirmText}
                      onChange={e => setTransitionConfirmText(e.target.value)}
                      placeholder="ENCERRAR 2026"
                      className="w-full px-3 py-2.5 rounded-xl border border-slate-300 font-mono font-bold text-slate-900 uppercase focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                    />
                  </div>
                </div>

                <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setTransitionModalTarget(null)}
                    className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold rounded-xl cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={
                      isExecutingTransition ||
                      !transitionStep1Checked ||
                      transitionConfirmText.trim().toUpperCase() !== 'ENCERRAR 2026'
                    }
                    onClick={handleExecuteTransitionTo2027}
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl shadow-xs cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5"
                  >
                    {isExecutingTransition ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    <span>Confirmar Virada 2027</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Modal de Confirmação de Exclusão de Escola */}
          {schoolToDelete && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
              <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
                <div className="flex-1 overflow-y-auto p-4 sm:p-6 text-center space-y-4">
                  <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 mx-auto flex items-center justify-center">
                    <AlertTriangle className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Confirmar Exclusão da Escola?
                    </h3>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      Você está prestes a remover o cadastro da escola <strong>{schoolToDelete.name}</strong> do sistema SaaS.
                    </p>
                  </div>
                </div>
                <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setSchoolToDelete(null)}
                    className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer transition-colors"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSchool(schoolToDelete.id)}
                    className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer transition-colors shadow-xs"
                  >
                    Sim, Excluir Escola
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA 1: TURMAS & ALUNOS (BASE CENTRAL ÚNICA)              */}
      {/* ========================================================================= */}
      {activeSubTab === 'busca_ativa' && (
        <Suspense
          fallback={
            <div className="flex items-center justify-center py-12 gap-2.5 text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
              <span className="text-xs font-semibold">Carregando gestão de Turmas &amp; Alunos...</span>
            </div>
          }
        >
          <ClassesManager
            classes={classes}
            students={students}
            currentUser={currentUser}
            onRefresh={onRefresh}
            onOpenStudentDetail={id => onOpenStudentDetail?.(id)}
            onOpenStudentRegistration={onOpenStudentRegistration}
            onOpenResetAllModal={() => onOpenResetAllModal?.()}
            onOpenCalendarModule={() => setActiveSubTab('calendario_letivo')}
          />
        </Suspense>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA 2: OCORRÊNCIAS, MEDIDAS & ASSISTENTE IA               */}
      {/* ========================================================================= */}
      {activeSubTab === 'ocorrencias' && (
        <div className="space-y-6">
          {/* Sub-navegação interna (Nível 2 padronizado) */}
          <ModuleSubTabs
            tabs={[
              {
                id: 'motivos',
                label: 'Motivos de Ocorrência',
                icon: <AlertTriangle className="w-3.5 h-3.5" />,
                badge: ocorrenciasDb.ocorrencias.length,
              },
              {
                id: 'medidas',
                label: 'Medidas Pedagógicas',
                icon: <ShieldCheck className="w-3.5 h-3.5" />,
                badge: ocorrenciasDb.medidas.length,
              },
              {
                id: 'ia_gemini',
                label: 'Assistente IA',
                icon: <Sparkles className="w-3.5 h-3.5" />,
              },
            ]}
            activeTabId={abaOcorrenciasSub}
            onSelectTab={id => setAbaOcorrenciasSub(id as typeof abaOcorrenciasSub)}
          />

          {/* MOTIVOS DE OCORRÊNCIA */}
          {abaOcorrenciasSub === 'motivos' && (
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-5">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900 uppercase">
                  Motivos de Ocorrência Cadastrados
                </h3>
                <InfoTooltip
                  title="Motivos de Ocorrência"
                  content="Itens disponíveis no formulário de registro de ocorrência para seleção dos professores."
                />
              </div>

              {/* Form de Cadastro */}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={novoMotivoOcorrencia}
                  onChange={e => setNovoMotivoOcorrencia(e.target.value)}
                  placeholder="Ex: Agressão verbal, Saída indevida da sala de aula..."
                  className="flex-1 p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-hidden font-medium"
                />
                <button
                  type="button"
                  disabled={salvandoConfigOcorrencias || !novoMotivoOcorrencia.trim()}
                  onClick={() => handleAdicionarItemOcorrencia('ocorrencia')}
                  className="px-5 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 transition-all shadow-xs cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Adicionar Motivo</span>
                </button>
              </div>

              {/* Lista */}
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {ocorrenciasDb.ocorrencias.map((item, idx) => (
                  <div key={idx} className="p-3 flex items-center justify-between hover:bg-slate-50 transition-colors">
                    <span className="text-xs font-semibold text-slate-800">{item}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setItemEditando({ tipo: 'ocorrencia', index: idx, valorAntigo: item, valorNovo: item })}
                        className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg cursor-pointer"
                        title="Editar"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setItemParaExcluir({ tipo: 'ocorrencia', index: idx, valor: item })}
                        className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                        title="Excluir"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* MEDIDAS PEDAGÓGICAS */}
          {abaOcorrenciasSub === 'medidas' && (
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-5">
              <div>
                <h3 className="text-sm font-bold text-slate-900 uppercase">
                  Medidas Pedagógicas Tomadas
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Ações e medidas educativas disponíveis para seleção no ato do registro.
                </p>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={novaMedidaPedagogica}
                  onChange={e => setNovaMedidaPedagogica(e.target.value)}
                  placeholder="Ex: Advertência verbal e diálogo pedagógico..."
                  className="flex-1 p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-hidden font-medium"
                />
                <button
                  type="button"
                  disabled={salvandoConfigOcorrencias || !novaMedidaPedagogica.trim()}
                  onClick={() => handleAdicionarItemOcorrencia('medida')}
                  className="px-5 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 transition-all shadow-xs cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Adicionar Medida</span>
                </button>
              </div>

              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {ocorrenciasDb.medidas.map((item, idx) => (
                  <div key={idx} className="p-3 flex items-center justify-between hover:bg-slate-50 transition-colors">
                    <span className="text-xs font-semibold text-slate-800">{item}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setItemEditando({ tipo: 'medida', index: idx, valorAntigo: item, valorNovo: item })}
                        className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg cursor-pointer"
                        title="Editar"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setItemParaExcluir({ tipo: 'medida', index: idx, valor: item })}
                        className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                        title="Excluir"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* IA GOOGLE GEMINI (GERENCIADA PELO SERVIDOR) */}
          {abaOcorrenciasSub === 'ia_gemini' && (
            <div className="bg-purple-50/70 border border-purple-200 rounded-2xl p-6 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Sparkles className="w-5 h-5 text-amber-300" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-purple-950 flex items-center gap-2">
                    <span>Assistente Pedagógico com Inteligência Artificial</span>
                    <span className="bg-emerald-100 text-emerald-800 text-[10px] font-extrabold px-2 py-0.5 rounded-full flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" /> Gerenciada pelo Servidor
                    </span>
                  </h3>
                  <p className="text-xs text-purple-900/80 leading-relaxed">
                    Os recursos de <strong>"Formatar com IA"</strong> (Ocorrências), <strong>Mensagens WhatsApp</strong>, <strong>Plano Pedagógico de Busca Ativa</strong> e <strong>Importação de PDF da Grade</strong> operam diretamente pelas rotas protegidas do servidor, sem expor credenciais no navegador dos usuários.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={testandoGemini}
                  onClick={handleVerificarStatusIA}
                  className="px-4 py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {testandoGemini ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Verificando servidor...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                      <span>Verificar Conexão da IA no Servidor</span>
                    </>
                  )}
                </button>
              </div>

              {resultadoTesteGemini && (
                <div
                  className={`p-3.5 rounded-xl border text-xs animate-in fade-in ${
                    resultadoTesteGemini.success
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  <div className="flex items-center gap-2 font-bold">
                    {resultadoTesteGemini.success ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-rose-600" />
                    )}
                    <span>{resultadoTesteGemini.message}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA 3: INVENTÁRIO CENTRAL DE EQUIPAMENTOS                 */}
      {/* ========================================================================= */}
      {activeSubTab === 'tablets' && (
        <Suspense
          fallback={
            <div className="flex items-center justify-center py-12 gap-2.5 text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-sky-600" />
              <span className="text-xs font-semibold">Carregando Inventário Central de Equipamentos...</span>
            </div>
          }
        >
          <EquipmentInventoryManager
            schoolId={activeSchoolId}
            classes={classes}
            currentUser={currentUser}
            activeAcademicYear={activeAcademicYear}
            onInventoryUpdated={count => {
              setEquipmentInventoryCount(count);
              onRefresh();
            }}
          />
        </Suspense>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA 4: USUÁRIOS & ACESSO POR E-MAIL GOOGLE                */}
      {/* ========================================================================= */}
      {activeSubTab === 'usuarios' && (
        <div className="space-y-5">
          {/* BLOCO DESTACADO: SOLICITAÇÕES DE ACESSO PENDENTES */}
          <div
            className={`rounded-2xl border p-5 shadow-xs space-y-4 ${
              solicitacoesPendentes.length > 0
                ? 'bg-amber-50/80 border-amber-300'
                : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm sm:text-base font-black text-slate-900 flex items-center gap-2 flex-wrap">
                  <Clock
                    className={`w-4 h-4 ${
                      solicitacoesPendentes.length > 0 ? 'text-amber-600' : 'text-slate-400'
                    }`}
                  />
                  <span>Solicitações de Acesso Pendentes</span>
                  <span
                    className={`text-xs px-2.5 py-0.5 rounded-full font-mono font-bold ${
                      solicitacoesPendentes.length > 0
                        ? 'bg-amber-200 text-amber-950'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {solicitacoesPendentes.length} pendente(s)
                  </span>
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Novos servidores que solicitaram acesso via Login com Google ou contas aguardando liberação. Defina o perfil e a unidade escolar para aprovar.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRefreshUsersFromFirestore(true)}
                disabled={isRefreshingUsersList}
                className="self-start sm:self-auto px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-bold text-xs rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isRefreshingUsersList ? 'animate-spin text-indigo-600' : ''}`}
                />
                <span>Atualizar</span>
              </button>
            </div>

            {solicitacoesPendentes.length === 0 ? (
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-4 py-3 text-xs text-slate-500 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                <span>Nenhuma solicitação de acesso pendente no momento.</span>
              </div>
            ) : (
              <div className="space-y-3">
                {solicitacoesPendentes.map(req => {
                  const draft = getPendingDraft(req);
                  const isBusyRow = processingPendingUid === req.id;
                  const createdLabel = req.createdAt
                    ? new Date(req.createdAt).toLocaleString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : null;

                  return (
                    <div
                      key={req.id}
                      className="bg-white rounded-xl border border-amber-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-2xs"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm text-slate-900">{req.name}</span>
                          <span
                            className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${
                              req.role === 'pendente'
                                ? 'bg-amber-100 text-amber-900 border-amber-300'
                                : 'bg-rose-50 text-rose-800 border-rose-200'
                            }`}
                          >
                            {req.role === 'pendente' ? 'Solicitação Nova' : 'Inativo / Pendente'}
                          </span>
                        </div>
                        <div className="text-xs font-mono text-indigo-700 break-all">
                          {req.email || '(sem e-mail)'}
                        </div>
                        {createdLabel && (
                          <div className="text-[11px] text-slate-400">
                            Solicitado em {createdLabel}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 shrink-0">
                        <div className="flex flex-col gap-1">
                          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            Perfil
                          </label>
                          <select
                            value={draft.role}
                            disabled={isBusyRow}
                            onChange={e =>
                              updatePendingDraft(req, {
                                role: e.target.value as
                                  | 'admin_escola'
                                  | 'gestao_paac'
                                  | 'professor'
                                  | 'aoe',
                              })
                            }
                            className="px-2.5 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                          >
                            <option value="professor">Professor(a)</option>
                            <option value="gestao_paac">Gestão / PAAC</option>
                            <option value="aoe">AOE (Secretaria / Portaria)</option>
                            <option value="admin_escola">Administrador da Escola</option>
                          </select>
                        </div>

                        <div className="flex flex-col gap-1">
                          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            Escola
                          </label>
                          <select
                            value={draft.schoolId}
                            disabled={isBusyRow || !isUniversalMaster}
                            onChange={e =>
                              updatePendingDraft(req, { schoolId: e.target.value })
                            }
                            className="px-2.5 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white text-slate-800 disabled:bg-slate-100 disabled:text-slate-600 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden max-w-[240px]"
                          >
                            {allSchools.map(sch => (
                              <option key={sch.id} value={sch.id}>
                                {sch.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex flex-col gap-1">
                          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            Ano Letivo
                          </label>
                          <select
                            value={draft.anoLetivo}
                            disabled={isBusyRow}
                            onChange={e =>
                              updatePendingDraft(req, { anoLetivo: Number(e.target.value) || 2027 })
                            }
                            className="px-2.5 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                          >
                            <option value={2027}>2027</option>
                            <option value={2026}>2026</option>
                          </select>
                        </div>

                        <div className="flex items-center gap-2 sm:pt-4">
                          <button
                            type="button"
                            disabled={isBusyRow}
                            onClick={() => void handleApprovePendingUser(req)}
                            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300 text-white font-bold text-xs rounded-xl inline-flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {isBusyRow ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <UserCheck className="w-3.5 h-3.5" />
                            )}
                            <span>Aprovar Acesso</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusyRow}
                            onClick={() => void handleRejectPendingUser(req)}
                            className="px-3 py-2 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 border border-rose-200 font-bold text-xs rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>Recusar</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-black text-slate-900 flex items-center gap-2 flex-wrap">
                <span>Gestão de Contas &amp; Acesso Google</span>
                <span className="bg-slate-100 text-slate-800 text-xs px-2.5 py-0.5 rounded-full font-bold border border-slate-200">
                  {filtroAnoUsuario === 'todos' ? 'Todos os Anos (2026 / 2027)' : `Ano ${filtroAnoUsuario}`}
                </span>
                <span className="bg-purple-100 text-purple-900 text-xs px-2.5 py-0.5 rounded-full font-mono font-bold">
                  {usuariosFiltrados.length} cadastrado(s)
                </span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Use <strong>Novo Usuário</strong> para pré-cadastrar professores e servidores (já vinculados ao Ano Letivo 2027) com acesso direto no 1º Login Google, sem precisar solicitar aprovação.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
              {canManageYearTurnaround && (
                <button
                  type="button"
                  onClick={() => setActiveSubTab('virada_2027')}
                  className="px-3.5 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-950 border border-amber-300 font-bold text-xs rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Calendar className="w-4 h-4 text-amber-700" />
                  <span>Virada 2027 &amp; Equipe</span>
                </button>
              )}
              {isUniversalMaster && (
                <button
                  type="button"
                  onClick={() => setIsResetAllLinksModalOpen(true)}
                  disabled={isResettingAllLinks}
                  className="px-3.5 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-300 font-bold text-xs rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  title="Exclusivo Master Global: limpa vínculos antigos de login e recria pré-cadastros limpos"
                >
                  <RotateCcw className="w-4 h-4 text-rose-700" />
                  <span>Resetar Todos os Vínculos</span>
                </button>
              )}
              <button
                type="button"
                onClick={openCreateUserModal}
                className="px-4 py-2.5 bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>Novo Usuário</span>
              </button>
            </div>
          </div>

          {/* Filtros e Busca */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 flex flex-col sm:flex-row gap-3">
            <div className="flex-1 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={buscaUsuarios}
                onChange={e => setBuscaUsuarios(e.target.value)}
                placeholder="Buscar nome, e-mail ou perfil..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-purple-500 focus:outline-hidden bg-slate-50"
              />
            </div>

            <div className="w-full sm:w-44">
              <select
                value={filtroAnoUsuario}
                onChange={e => setFiltroAnoUsuario(e.target.value as 'todos' | '2027' | '2026')}
                className="w-full p-2 text-xs border border-slate-300 rounded-xl font-bold bg-white text-slate-800"
              >
                <option value="todos">Todos os Anos</option>
                <option value="2027">Ano Letivo 2027</option>
                <option value="2026">Ano Letivo 2026</option>
              </select>
            </div>

            <div className="w-full sm:w-64">
              <select
                value={filtroRoleUsuario}
                onChange={e => setFiltroRoleUsuario(e.target.value)}
                className="w-full p-2 text-xs border border-slate-300 rounded-xl font-bold bg-white text-slate-800"
              >
                <option value="todos">Todos os Perfis ({usuariosFiltrados.length})</option>
                {isUniversalMaster && <option value="super_admin">Super Admin (Master)</option>}
                <option value="admin_escola">Administrador da Escola</option>
                <option value="gestao_paac">Gestão / PAAC</option>
                <option value="aoe">AOE (Secretaria / Entradas &amp; Saídas)</option>
                <option value="professor">Professor(a)</option>
                <option value="pendente">Aguardando Aprovação (Pendente)</option>
              </select>
            </div>
          </div>

          {/* Tabela de Usuários */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto shadow-2xs">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200 uppercase text-[11px]">
                <tr>
                  <th className="p-3">Servidor & E-mail Google</th>
                  <th className="p-3">Perfil</th>
                  <th className="p-3">Escola</th>
                  <th className="p-3 text-center">Vínculo / Status</th>
                  <th className="p-3 text-center w-28">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {usuariosFiltrados.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-slate-400">
                      <div className="flex flex-col items-center gap-2.5">
                        <span>Nenhum usuário encontrado.</span>
                        <button
                          type="button"
                          onClick={openCreateUserModal}
                          className="px-3.5 py-1.5 bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>Novo Usuário</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  usuariosFiltrados.map(u => {
                    const isSuper = u.role === 'super_admin' || u.isUniversal;
                    const schoolLabel = isSuper
                      ? 'Acesso Global (Master)'
                      : allSchools.find(s => s.id === (u.schoolId || DEFAULT_SCHOOL_ID))?.name || u.schoolId || DEFAULT_SCHOOL_ID;
                    const isProtected =
                      isSuper ||
                      u.email?.toLowerCase() === MASTER_ADMIN_EMAIL.toLowerCase() ||
                      u.id === currentUser.id;
                    const userIsActive = isAccountActive(u);
                    const isRowToggling = togglingUserId === u.id;
                    return (
                      <tr key={u.id} className={`hover:bg-slate-50/70 transition-colors ${!userIsActive ? 'opacity-70 bg-slate-50/40' : ''}`}>
                        <td className="p-3">
                          <div className="font-bold text-slate-900">{u.name}</div>
                          <div className="text-[11px] font-mono text-indigo-700">
                            {u.email ? u.email : <span className="text-rose-600 font-sans font-semibold">Sem e-mail Google cadastrado</span>}
                          </div>
                          {u.notes && (
                            <div className="text-[10px] text-slate-500 mt-0.5">{u.notes}</div>
                          )}
                        </td>
                        <td className="p-3">
                          <span
                            className={`text-[10px] font-extrabold px-2.5 py-0.5 rounded-full border ${
                              isSuper
                                ? 'bg-amber-100 text-amber-900 border-amber-300'
                                : u.role === 'pendente'
                                ? 'bg-amber-50 text-amber-900 border-amber-300'
                                : u.role === 'admin' || u.role === 'admin_escola'
                                ? 'bg-purple-100 text-purple-900 border-purple-300'
                                : u.role === 'gestao_paac'
                                ? 'bg-indigo-100 text-indigo-900 border-indigo-300'
                                : u.role === 'aoe'
                                ? 'bg-blue-100 text-blue-900 border-blue-300'
                                : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                            }`}
                          >
                            {u.roleLabel || getRoleLabel(u.role)}
                          </span>
                          {u.isAeeSpecialist && (
                            <span className="ml-1.5 inline-flex items-center px-2 py-0.5 rounded-full border border-violet-300 bg-violet-50 text-violet-800 text-[10px] font-bold">
                              Especialista AEE
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-slate-700 text-[11px] font-medium">
                          <div>{schoolLabel}</div>
                          {!isSuper && (
                            <span
                              className={`mt-1 inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                                Number(u.anoLetivo) === 2027
                                  ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                  : 'bg-slate-100 text-slate-600 border-slate-200'
                              }`}
                            >
                              Ano Letivo {Number(u.anoLetivo) === 2027 ? '2027' : '2026'}
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-center">
                          <div className="flex flex-col items-center gap-1.5">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={userIsActive}
                              disabled={isProtected || isRowToggling}
                              onClick={() => void handleToggleUserActive(u)}
                              className={`inline-flex items-center gap-2 px-2 py-1 rounded-full border transition-colors ${
                                userIsActive
                                  ? 'bg-emerald-50 text-emerald-900 border-emerald-200 hover:bg-emerald-100'
                                  : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
                              } ${isProtected || isRowToggling ? 'opacity-60 cursor-default' : 'cursor-pointer'}`}
                              title={
                                isProtected
                                  ? 'Conta protegida'
                                  : u.role === 'pendente'
                                  ? 'Selecione um perfil para ativar o acesso'
                                  : 'Alternar status Ativo/Inativo'
                              }
                            >
                              <span
                                className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                                  userIsActive ? 'bg-emerald-600' : 'bg-slate-400'
                                }`}
                              >
                                <span
                                  className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                                    userIsActive ? 'translate-x-3.5' : 'translate-x-0.5'
                                  }`}
                                />
                              </span>
                              <span className="text-[10px] font-bold min-w-[38px] text-left">
                                {isRowToggling ? '...' : userIsActive ? 'Ativo' : 'Inativo'}
                              </span>
                            </button>
                            <span
                              className={`text-[10px] font-semibold ${
                                u.uid ? 'text-indigo-700' : 'text-slate-400'
                              }`}
                            >
                              {u.uid ? 'Google vinculado' : 'Aguardando 1º acesso'}
                            </span>
                          </div>
                        </td>
                        <td className="p-3 text-center">
                          <div className="flex items-center justify-center gap-1 flex-wrap">
                            <button
                              type="button"
                              onClick={() => openEditUserModal(u)}
                              className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg cursor-pointer"
                              title="Editar cadastro e e-mail Google"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            {isUniversalMaster && !isProtected && u.email && (
                              <button
                                type="button"
                                onClick={() => setUserToResetLink(u)}
                                className="px-2 py-1 text-[10px] font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg inline-flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                                title="Resetar vínculo Google e recriar pré-cadastro limpo"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Resetar Vínculo</span>
                              </button>
                            )}
                            {!isProtected && (
                              <button
                                type="button"
                                onClick={() => setUserToDelete(u)}
                                className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                                title="Excluir Usuário"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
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
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA: AUDITORIA & CONFORMIDADE LGPD                        */}
      {/* ========================================================================= */}
      {activeSubTab === 'auditoria_lgpd' && (
        <Suspense
          fallback={
            <div className="p-10 text-center text-xs text-slate-500">
              Carregando painel de Auditoria & Conformidade LGPD...
            </div>
          }
        >
          <LgpdAuditTab
            currentUser={currentUser}
            currentSchool={currentSchool}
            schools={allSchools}
            activeAcademicYear={activeAcademicYear || DEFAULT_ACADEMIC_YEAR}
            students={students}
            attendanceRecords={lgpdAttendance}
            gateRecords={lgpdGate}
            ocorrencias={ocorrenciasDb.registros || []}
            tratativasFamilia={ocorrenciasDb.tratativasFamilia || []}
            alerts={lgpdAlerts}
            interventions={lgpdInterventions}
          />
        </Suspense>
      )}

      {/* ========================================================================= */}
      {/* CONTEÚDO DA SUB-ABA 5: NUVEM, SINCRONIZAÇÃO & INTEGRAÇÕES                 */}
      {/* ========================================================================= */}
      {activeSubTab === 'integracoes' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Card Firebase Firestore */}
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                  <Database className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Banco de Dados Firebase Cloud</h3>
                  <p className="text-xs text-slate-500">Acesso universal compartilhado em tempo real com alta disponibilidade.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenFirebaseStatus}
                className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <Database className="w-4 h-4" />
                <span>Ver Diagnóstico & Sincronização Firebase</span>
              </button>
            </div>

            {/* Card WhatsApp */}
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500 text-white flex items-center justify-center shrink-0">
                  <MessageCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Modelos de Mensagens do WhatsApp</h3>
                  <p className="text-xs text-slate-500">Configure avisos de faltas, convocações e alertas aos responsáveis.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenWhatsAppIntegration}
                className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Configurar Mensagens WhatsApp</span>
              </button>
            </div>

            {/* Card Backup & Restauração JSON */}
            {(onExportOfflineBackup || (onOpenRestoreBackup && !isDemoMode)) && (
              <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <Download className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Backup &amp; Restauração (JSON)</h3>
                    <p className="text-xs text-slate-500">Exporte uma cópia de segurança offline ou restaure um arquivo JSON para a nuvem.</p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {onExportOfflineBackup && (
                    <button
                      type="button"
                      onClick={onExportOfflineBackup}
                      className="py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                      <span>Fazer Backup</span>
                    </button>
                  )}
                  {onOpenRestoreBackup && !isDemoMode && (
                    <button
                      type="button"
                      onClick={onOpenRestoreBackup}
                      className="py-2.5 px-3 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold text-xs rounded-xl transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-4 h-4 text-amber-700" />
                      <span>Restaurar</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Card Zona de Perigo / Reset */}
            <div className="bg-rose-50/60 p-6 rounded-2xl border border-rose-200 shadow-xs space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-rose-950">Zona de Perigo & Reset Total</h3>
                  <p className="text-xs text-rose-800/80">Limpeza completa para novos anos letivos ou dados de demonstração.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenResetAllModal}
                className="w-full py-2.5 px-4 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <AlertTriangle className="w-4 h-4" />
                <span>Reset Geral do Sistema</span>
              </button>
            </div>
          </div>

          {/* Arquivo Histórico Anual (.json) & Restauração Segura */}
          <Suspense
            fallback={
              <div className="p-6 text-center text-xs text-slate-500">
                Carregando módulo de Arquivo Histórico Anual...
              </div>
            }
          >
            <AnnualSnapshotPanel
              embedded
              schools={isUniversalMaster ? allSchools : currentSchool ? [currentSchool] : allSchools}
              defaultSchoolId={activeSchoolId}
              defaultAcademicYear={activeAcademicYear || DEFAULT_ACADEMIC_YEAR}
              currentUser={currentUser}
              onRestored={onRefresh}
            />
          </Suspense>
        </div>
      )}

      {/* Modal de Arquivo Histórico Anual (.json) acionado pela Torre de Controle / Ciclo Letivo */}
      {isArchiveModalOpen && (
        <Suspense fallback={null}>
          <AnnualSnapshotPanel
            isOpen={isArchiveModalOpen}
            onClose={() => setIsArchiveModalOpen(false)}
            schools={allSchools}
            defaultSchoolId={archiveModalSchoolId || activeSchoolId}
            defaultAcademicYear={activeAcademicYear || DEFAULT_ACADEMIC_YEAR}
            currentUser={currentUser}
            onRestored={() => {
              onRefresh();
            }}
          />
        </Suspense>
      )}

      {/* ========================================================================= */}
      {/* MODAIS DO GERENCIADOR MASTER                                             */}
      {/* ========================================================================= */}

      {/* MODAL: EDITAR MOTIVO / MEDIDA DE OCORRÊNCIA */}
      {itemEditando && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl overflow-hidden pointer-events-auto border border-slate-200 animate-in zoom-in-95">
            <div className="shrink-0 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <h3 className="font-bold text-sm text-slate-900">
                Editar {itemEditando.tipo === 'ocorrencia' ? 'Motivo de Ocorrência' : 'Medida Pedagógica'}
              </h3>
              <button
                type="button"
                onClick={() => setItemEditando(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              <textarea
                rows={3}
                value={itemEditando.valorNovo}
                onChange={e => setItemEditando({ ...itemEditando, valorNovo: e.target.value })}
                className="w-full p-2.5 text-xs border border-slate-300 rounded-xl font-medium focus:ring-2 focus:ring-amber-500"
              />
            </div>
            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setItemEditando(null)}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={salvandoConfigOcorrencias || !itemEditando.valorNovo.trim()}
                onClick={handleSalvarEdicaoItemOcorrencia}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer disabled:opacity-50"
              >
                Salvar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: EXCLUIR MOTIVO / MEDIDA DE OCORRÊNCIA */}
      {itemParaExcluir && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-sm max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl overflow-hidden pointer-events-auto border border-rose-200">
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
                <Trash2 className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-slate-900">Excluir este item?</h3>
              <p className="text-xs text-slate-600 italic bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                &quot;{itemParaExcluir.valor}&quot;
              </p>
            </div>
            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setItemParaExcluir(null)}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={salvandoConfigOcorrencias}
                onClick={handleExcluirItemOcorrencia}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer disabled:opacity-50"
              >
                Sim, Excluir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: CADASTRAR / EDITAR USUÁRIO (LOGIN EXCLUSIVO GOOGLE) */}
      {isUserFormModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl overflow-hidden pointer-events-auto border border-slate-200 animate-in zoom-in-95">
            <div className="shrink-0 bg-purple-900 text-white px-4 py-3.5 sm:px-6 sm:py-4 flex justify-between items-center gap-3">
              <h3 className="font-bold text-sm sm:text-base flex items-center gap-2 min-w-0">
                <UserPlus className="w-4 h-4 text-purple-300 shrink-0" />
                <span className="truncate">
                  {editingUserAccount ? 'Editar Usuário Google' : 'Cadastrar Novo Usuário Google'}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setIsUserFormModalOpen(false)}
                className="p-1.5 rounded-lg text-purple-200 hover:text-white hover:bg-purple-800/70 transition-colors cursor-pointer shrink-0"
                aria-label="Fechar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUserAccount} className="flex flex-col flex-1 min-h-0">
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-bold text-slate-700 uppercase mb-1">Nome Completo *</label>
                    <input
                      type="text"
                      value={formUserName}
                      onChange={e => setFormUserName(e.target.value)}
                      placeholder="Ex: Carlos Eduardo de Oliveira"
                      className="w-full p-2.5 border border-slate-300 rounded-xl font-bold text-slate-800 focus:ring-2 focus:ring-purple-500 focus:outline-hidden"
                      required
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 uppercase mb-1">E-mail Google *</label>
                    <input
                      type="email"
                      value={formUserEmail}
                      onChange={e => setFormUserEmail(e.target.value.toLowerCase().replace(/\s+/g, ''))}
                      placeholder="servidor@prof.educacao.sp.gov.br ou @gmail.com"
                      className="w-full p-2.5 border border-slate-300 rounded-xl font-mono font-semibold text-slate-900 focus:ring-2 focus:ring-purple-500 focus:outline-hidden"
                      required
                    />
                    <p className="text-[10px] text-slate-500 mt-1">
                      Salvo automaticamente em minúsculas e sem espaços. No primeiro acesso com Google, o UID é vinculado.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-bold text-slate-700 uppercase mb-1">Perfil *</label>
                    <select
                      ref={userRoleSelectRef}
                      value={formUserRole}
                      onChange={e => {
                        const nextRole = e.target.value as UserRole;
                        setFormUserRole(nextRole);
                        if (nextRole !== 'pendente') {
                          setFormRoleWarning(null);
                        }
                      }}
                      className={`w-full p-2.5 border rounded-xl font-bold bg-white text-slate-800 focus:ring-2 focus:outline-hidden ${
                        formRoleWarning
                          ? 'border-amber-500 ring-2 ring-amber-300 focus:ring-amber-500'
                          : 'border-slate-300 focus:ring-purple-500'
                      }`}
                    >
                      {formUserRole === 'pendente' && (
                        <option value="pendente" disabled>
                          Selecione um perfil antes de ativar...
                        </option>
                      )}
                      {isUniversalMaster && <option value="super_admin">Super Admin (Master)</option>}
                      <option value="admin_escola">Administrador da Escola</option>
                      <option value="gestao_paac">Gestão / PAAC</option>
                      <option value="aoe">AOE (Secretaria / Entradas &amp; Saídas)</option>
                      <option value="professor">Professor(a)</option>
                    </select>
                    {formRoleWarning && (
                      <p className="mt-1.5 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-1.5">
                        {formRoleWarning}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 uppercase mb-1">
                      {formUserRole === 'super_admin' ? 'Escola Padrão ao Entrar (Opcional)' : 'Escola *'}
                    </label>
                    {formUserRole === 'super_admin' ? (
                      <select
                        value={formUserSchoolId}
                        onChange={e => setFormUserSchoolId(e.target.value)}
                        className="w-full p-2.5 border border-amber-300 bg-amber-50/70 rounded-xl font-bold text-amber-950"
                      >
                        <option value="">Global (última escola acessada)</option>
                        {allSchools.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    ) : isUniversalMaster ? (
                      <select
                        value={formUserSchoolId}
                        onChange={e => setFormUserSchoolId(e.target.value)}
                        className="w-full p-2.5 border border-slate-300 rounded-xl font-bold bg-white text-slate-800"
                      >
                        {allSchools.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="w-full p-2.5 border border-slate-200 bg-slate-50 rounded-xl font-bold text-slate-700 truncate">
                        {currentSchool?.name || formUserSchoolId}
                      </div>
                    )}
                  </div>
                </div>

                <div
                  className={
                    formUserRole !== 'super_admin'
                      ? 'grid grid-cols-1 sm:grid-cols-2 gap-4'
                      : 'grid grid-cols-1 gap-4'
                  }
                >
                  {formUserRole !== 'super_admin' && (
                    <div>
                      <label className="block font-bold text-slate-700 uppercase mb-1">
                        Ano Letivo *
                      </label>
                      <select
                        value={formUserAnoLetivo}
                        onChange={e => setFormUserAnoLetivo(Number(e.target.value) || 2027)}
                        className="w-full p-2.5 border border-slate-300 rounded-xl font-bold bg-white text-slate-800 focus:ring-2 focus:ring-purple-500 focus:outline-hidden"
                      >
                        <option value={2027}>Ano Letivo 2027 (Padrão)</option>
                        <option value={2026}>Ano Letivo 2026</option>
                      </select>
                      <p className="text-[10px] text-slate-500 mt-1">
                        Novos cadastros já ficam vinculados ao Ano Letivo 2027.
                      </p>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl border border-slate-200 bg-slate-50 self-start">
                    <div className="min-w-0">
                      <span className="block font-bold text-slate-800">
                        Status de Acesso ({formUserActive ? 'Ativo' : 'Inativo'})
                      </span>
                      <span className="block text-[10px] text-slate-500">
                        {formUserActive
                          ? 'Entra direto no 1º Login Google (sem solicitar aprovação)'
                          : 'Acesso bloqueado até ativação'}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={formUserActive}
                      disabled={isTogglingModalActive}
                      onClick={() => void handleModalToggleActive()}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                        formUserActive ? 'bg-emerald-600' : 'bg-slate-400'
                      }`}
                      title="Alternar status Ativo/Inativo"
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                          formUserActive ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {formUserRole === 'professor' && (
                  <label className="flex items-center gap-2.5 p-2.5 rounded-xl border border-violet-200 bg-violet-50/70 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formUserIsAeeSpecialist}
                      onChange={e => setFormUserIsAeeSpecialist(e.target.checked)}
                      className="rounded text-violet-600 focus:ring-violet-500 shrink-0"
                    />
                    <span className="font-bold text-violet-950">
                      Professor Especialista / AEE ou PAEE (acesso completo ao módulo Educação Especial)
                    </span>
                  </label>
                )}

                {(formUserRole === 'professor' || formUserRole === 'gestao_paac') && (
                  <div className="p-3.5 rounded-xl border border-indigo-200 bg-indigo-50/40 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-black text-indigo-950 uppercase text-[11px]">
                        Habilitações para Atribuição Automática
                      </span>
                      <span className="text-[10px] font-semibold text-indigo-700">
                        Vincula vagas &quot;Aguardando Docente&quot; automaticamente
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block font-bold text-slate-700 uppercase text-[10px] mb-1">
                          Área de Conhecimento
                        </label>
                        <select
                          value={formUserArea}
                          onChange={e => setFormUserArea(e.target.value)}
                          className="w-full p-2 border border-slate-300 rounded-lg bg-white font-bold text-slate-800"
                        >
                          {DEFAULT_AREA_OPTIONS.map(a => (
                            <option key={a.code} value={a.code}>
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 uppercase text-[10px] mb-1">
                          Limite Semanal de Aulas
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={45}
                          value={formUserWeeklyLimit}
                          onChange={e =>
                            setFormUserWeeklyLimit(Math.max(1, Number(e.target.value) || 32))
                          }
                          className="w-full p-2 border border-slate-300 rounded-lg bg-white font-bold text-slate-800 tabular-nums"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 uppercase text-[10px] mb-1">
                        Disciplinas / Componentes Habilitados
                      </label>
                      {userModalCatalogDisciplines.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-2 rounded-lg bg-white border border-slate-200 mb-2">
                          {userModalCatalogDisciplines.map(disc => {
                            const selected = formUserDisciplines.some(
                              d => d.trim().toLowerCase() === disc.trim().toLowerCase()
                            );
                            return (
                              <button
                                key={disc}
                                type="button"
                                onClick={() =>
                                  setFormUserDisciplines(prev =>
                                    selected
                                      ? prev.filter(
                                          d => d.trim().toLowerCase() !== disc.trim().toLowerCase()
                                        )
                                      : [...prev, disc]
                                  )
                                }
                                className={`px-2 py-1 rounded-md text-[11px] font-bold border cursor-pointer transition-colors ${
                                  selected
                                    ? 'bg-indigo-600 text-white border-indigo-700'
                                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                                }`}
                              >
                                {disc}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={formUserCustomDiscipline}
                          onChange={e => setFormUserCustomDiscipline(e.target.value)}
                          placeholder="Adicionar disciplina (ex: Matemática)..."
                          className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const clean = formUserCustomDiscipline.trim();
                            if (!clean) return;
                            if (
                              !formUserDisciplines.some(
                                d => d.trim().toLowerCase() === clean.toLowerCase()
                              )
                            ) {
                              setFormUserDisciplines(prev => [...prev, clean]);
                            }
                            setFormUserCustomDiscipline('');
                          }}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                        >
                          Incluir
                        </button>
                      </div>

                      {formUserDisciplines.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-2">
                          {formUserDisciplines.map(d => (
                            <span
                              key={d}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-900 text-[11px] font-bold"
                            >
                              <span>{d}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setFormUserDisciplines(prev => prev.filter(item => item !== d))
                                }
                                className="text-indigo-500 hover:text-rose-600 cursor-pointer"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div>
                  <label className="block font-bold text-slate-700 uppercase mb-1">Anotações / Função</label>
                  <input
                    type="text"
                    value={formUserNotes}
                    onChange={e => setFormUserNotes(e.target.value)}
                    placeholder="Ex: Professor de Matemática / Coordenador Pedagógico"
                    className="w-full p-2.5 border border-slate-300 rounded-xl font-medium text-slate-800"
                  />
                </div>
              </div>

              <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => setIsUserFormModalOpen(false)}
                  className="px-4 py-2.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold rounded-xl cursor-pointer transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingUser}
                  className="px-5 py-2.5 bg-purple-700 hover:bg-purple-800 text-white font-bold rounded-xl shadow-xs cursor-pointer disabled:opacity-50 transition-colors"
                >
                  {isSavingUser ? 'Salvando...' : editingUserAccount ? 'Salvar Alterações' : 'Cadastrar Usuário'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EXCLUIR USUÁRIO */}
      {userToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-sm max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl overflow-hidden pointer-events-auto border border-rose-200">
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
                <Trash2 className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-slate-900">Excluir {userToDelete.name}?</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Tem certeza que deseja remover esta conta de usuário do sistema?
              </p>
            </div>
            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setUserToDelete(null)}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingUser}
                onClick={handleConfirmDeleteUser}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer disabled:opacity-50"
              >
                {isDeletingUser ? 'Excluindo...' : 'Sim, Excluir'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: RESETAR VÍNCULO DE LOGIN (EXCLUSIVO MASTER GLOBAL) */}
      {userToResetLink && isUniversalMaster && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl overflow-hidden pointer-events-auto border border-amber-200">
            <div className="shrink-0 bg-amber-600 text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm">
                <RotateCcw className="w-4 h-4" />
                <span>Resetar Vínculo de Login</span>
              </div>
              <button
                type="button"
                disabled={isResettingUserLink}
                onClick={() => setUserToResetLink(null)}
                className="text-amber-100 hover:text-white cursor-pointer p-1 rounded-lg hover:bg-white/10"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3 text-xs text-slate-700">
              <p className="font-semibold text-slate-900">
                Deseja zerar o vínculo Google de <span className="text-amber-800">{userToResetLink.name}</span>?
              </p>
              <p className="font-mono text-[11px] bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-indigo-800 break-all">
                {userToResetLink.email}
              </p>
              <p className="leading-relaxed text-slate-600">
                Esta ação exclui documentos antigos vinculados por UID, sobrescreve o pré-cadastro base com um registro 100% limpo (sem campos nulos, <code className="font-mono">linkedFromId</code> ou <code className="font-mono">linkedToUid</code>) e limpa caches locais antigos para um novo primeiro acesso limpo.
              </p>
            </div>
            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isResettingUserLink}
                onClick={() => setUserToResetLink(null)}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isResettingUserLink}
                onClick={handleConfirmResetUserLink}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {isResettingUserLink ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Resetando...</span>
                  </>
                ) : (
                  <>
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Confirmar Reset</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: RESETAR TODOS OS VÍNCULOS (EXCLUSIVO MASTER GLOBAL) */}
      {isResetAllLinksModalOpen && isUniversalMaster && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl overflow-hidden pointer-events-auto border border-rose-200">
            <div className="shrink-0 bg-rose-700 text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm">
                <RotateCcw className="w-4 h-4" />
                <span>Resetar Todos os Vínculos</span>
              </div>
              <button
                type="button"
                disabled={isResettingAllLinks}
                onClick={() => setIsResetAllLinksModalOpen(false)}
                className="text-rose-100 hover:text-white cursor-pointer p-1 rounded-lg hover:bg-white/10"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3 text-xs text-slate-700">
              <p className="font-semibold text-slate-900">
                Deseja resetar os vínculos de login de todos os servidores listados nesta aba?
              </p>
              <p className="leading-relaxed text-slate-600">
                Todos os documentos vinculados por UID serão excluídos (preservando sempre a conta do Master Global), cada pré-cadastro base será sobrescrito com um registro 100% limpo e o cache local de sessão/usuários será limpo.
              </p>
            </div>
            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isResettingAllLinks}
                onClick={() => setIsResetAllLinksModalOpen(false)}
                className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isResettingAllLinks}
                onClick={handleConfirmResetAllLinks}
                className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {isResettingAllLinks ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Resetando todos...</span>
                  </>
                ) : (
                  <>
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Sim, Resetar Todos</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      {criteriaModalSchool && isUniversalMaster && (
        <MasterSchoolCriteriaModal
          school={criteriaModalSchool}
          currentUser={currentUser}
          activeAcademicYear={activeAcademicYear}
          onClose={() => setCriteriaModalSchool(null)}
          onSaved={summary => {
            showToast(summary, 'sucesso', 5000);
            onRefresh();
          }}
        />
      )}
    </div>
  );
};
