import React, { useMemo, useState, useEffect, useRef, useLayoutEffect } from 'react';
import {
  School,
  RefreshCw,
  FileSpreadsheet,
  LogOut,
  ArrowLeft,
  Home,
  Building2,
  Shield,
  BookOpen,
  UserCheck,
  DoorOpen,
  ShieldAlert,
  AlertOctagon,
  Tablet,
  CalendarDays,
  BarChart3,
  Settings,
  ClipboardCheck,
  CalendarClock,
  Table2,
  ChevronDown,
  WifiOff,
  Sparkles,
  HeartHandshake,
  Accessibility,
  Lock,
} from 'lucide-react';
import {
  UserSession,
  School as SchoolType,
  MasterOperationalRole,
  isModuleEnabled,
  getSchoolAcademicCycle,
  isAcademicYearArchived,
  canUserAccessYear2027,
  DEFAULT_ACADEMIC_YEAR,
} from '../types';
import { FirestoreSyncState } from '../lib/firebase';
import { prefetchMainModule } from '../utils/modulePrefetch';
import { AcademicYearSelector } from './AcademicYearSelector';

export type MainTabType =
  | 'classes'
  | 'attendance'
  | 'gate'
  | 'alerts'
  | 'interventions'
  | 'reports'
  | 'teacher_absence'
  | 'access_management'
  | 'system_manager'
  | 'ocorrencias'
  | 'tablets';

export type MainModuleType =
  | 'inicio'
  | 'diario'
  | 'busca_ativa'
  | 'ocorrencias'
  | 'tablets'
  | 'grade_calendario'
  | 'planejamento'
  | 'agenda_docente'
  | 'sintese_bimestral'
  | 'tutoria'
  | 'educacao_especial'
  | 'relatorios'
  | 'system_manager';

export type DiarioSubTabType = 'hub' | 'chamada' | 'portaria' | 'ausencias';
export type BuscaAtivaSubTabType = 'hub' | 'alertas' | 'casos';

interface HeaderProps {
  schoolName: string;
  currentUser: UserSession;
  currentSchool?: SchoolType;
  activeModule?: MainModuleType;
  subTabDiario?: DiarioSubTabType;
  onNavigate?: (
    module: MainModuleType,
    subTabDiario?: DiarioSubTabType,
    subTabBuscaAtiva?: BuscaAtivaSubTabType,
    ocorrenciasSubTab?: string
  ) => void;
  onLogout?: () => void;
  onOpenSeducReport?: () => void;
  onOpenSchoolSelector?: () => void;
  onOpenMasterPanel?: () => void;
  onExportOfflineBackup?: () => void;
  onOpenRestoreBackup?: () => void;
  onOpenUserManual?: () => void;
  onSyncData: () => void;
  isSyncing: boolean;
  syncMessage?: string | null;
  onGoBack?: () => void;
  onGoHome?: () => void;
  canGoBack?: boolean;
  previousSectionLabel?: string;
  breadcrumb?: string;
  substitutionNotificationCount?: number;
  onOpenSubstitutionNotifications?: () => void;
  planningAlertCount?: number;
  onOpenPlanningAlerts?: () => void;
  notificationCount?: number;
  urgentNotificationCount?: number;
  onOpenNotifications?: () => void;
  connectionSyncState?: FirestoreSyncState;
  onOpenFirebaseStatus?: () => void;
  activeAcademicYear?: number;
  onChangeAcademicYear?: (year: number) => void;
  masterActingRole?: MasterOperationalRole;
  onChangeMasterActingRole?: (role: MasterOperationalRole) => void;
  isDemoMode?: boolean;
}

interface TopNavItem {
  id: string;
  label: string;
  fullTitle: string;
  icon: React.ReactNode;
  isActive: boolean;
  onClick: () => void;
}

export const Header: React.FC<HeaderProps> = React.memo(({
  schoolName,
  currentUser,
  currentSchool,
  activeModule = 'inicio',
  subTabDiario = 'hub',
  onNavigate,
  onLogout,
  onOpenSeducReport,
  onOpenSchoolSelector,
  onOpenMasterPanel,
  onExportOfflineBackup,
  onOpenRestoreBackup,
  onOpenUserManual,
  onSyncData,
  isSyncing,
  syncMessage,
  onGoBack,
  onGoHome,
  canGoBack = false,
  previousSectionLabel,
  breadcrumb,
  substitutionNotificationCount = 0,
  onOpenSubstitutionNotifications,
  planningAlertCount = 0,
  onOpenPlanningAlerts,
  notificationCount = 0,
  urgentNotificationCount = 0,
  onOpenNotifications,
  connectionSyncState,
  onOpenFirebaseStatus,
  activeAcademicYear = DEFAULT_ACADEMIC_YEAR,
  onChangeAcademicYear,
  masterActingRole,
  onChangeMasterActingRole,
  isDemoMode = false,
}) => {
  const isMasterAccount =
    !isDemoMode &&
    (currentUser.isMasterAccount === true ||
      currentUser.baseRole === 'super_admin' ||
      currentUser.role === 'super_admin' ||
      currentUser.isUniversal === true);
  const isUniversalMaster = !isDemoMode && (currentUser.role === 'super_admin' || currentUser.isUniversal === true);
  const isActingAsOperationalRole = isMasterAccount && !isUniversalMaster;
  const activeMasterRole: MasterOperationalRole =
    masterActingRole ||
    currentUser.actingAsRole ||
    (currentUser.role === 'gestao_paac' || currentUser.role === 'admin_escola' || currentUser.role === 'professor'
      ? currentUser.role
      : 'super_admin');
  const showMasterContextStrip = Boolean(!isDemoMode && isMasterAccount && currentSchool?.id && onChangeMasterActingRole);

  const isAdmin = currentUser.role === 'admin' || currentUser.role === 'admin_escola' || isUniversalMaster;
  const isGestao = currentUser.role === 'gestao_paac';
  const isAOE = currentUser.role === 'aoe';
  const isProfessor = currentUser.role === 'professor';

  const schoolCycle = useMemo(() => getSchoolAcademicCycle(currentSchool), [currentSchool]);
  const isArchivedYear = useMemo(
    () => isAcademicYearArchived(currentSchool, activeAcademicYear),
    [currentSchool, activeAcademicYear]
  );
  const canSwitchTo2027 = useMemo(
    () => canUserAccessYear2027(currentSchool, currentUser),
    [currentSchool, currentUser]
  );
  const showYearSelector = useMemo(
    () => Boolean(onChangeAcademicYear),
    [onChangeAcademicYear]
  );
  const isPlanning2027Mode = !isArchivedYear && activeAcademicYear >= 2027 && schoolCycle.anoVigente < activeAcademicYear;

  const hasDiario = isModuleEnabled(currentSchool, 'diario');
  const hasPortaria = isModuleEnabled(currentSchool, 'portaria');
  const hasBuscaAtiva = isModuleEnabled(currentSchool, 'busca_ativa');
  const hasOcorrencias = isModuleEnabled(currentSchool, 'ocorrencias');
  const hasTablets = isModuleEnabled(currentSchool, 'tablets');
  const hasGradeCalendario = isModuleEnabled(currentSchool, 'grade_calendario');
  const hasPlanejamento = isModuleEnabled(currentSchool, 'planejamento');
  const hasAgendaDocente = isModuleEnabled(currentSchool, 'agenda_docente');
  const hasSinteseBimestral = isModuleEnabled(currentSchool, 'sintese_bimestral');
  const hasTutoria = isModuleEnabled(currentSchool, 'tutoria');
  const hasEducacaoEspecial = isModuleEnabled(currentSchool, 'educacao_especial');
  const hasRelatorios = isModuleEnabled(currentSchool, 'relatorios');

  const isNotHome = activeModule !== 'inicio';

  const dataHojeExtenso = useMemo(() => {
    return new Date().toLocaleDateString('pt-BR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }, []);

  // Lista completa de funcionalidades liberadas para esta escola e para o perfil ativo
  // Rótulos enxutos na barra + título completo no tooltip para aproveitar ao máximo o espaço horizontal
  const navItems: TopNavItem[] = useMemo(() => {
    if (isUniversalMaster || !onNavigate) return [];

    const items: TopNavItem[] = [
      {
        id: 'inicio',
        label: 'Início',
        fullTitle: 'Tela Inicial do Portal',
        icon: <Home className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'inicio',
        onClick: () => (onGoHome ? onGoHome() : onNavigate('inicio')),
      },
    ];

    if (isProfessor) {
      if (hasDiario) {
        items.push({
          id: 'diario',
          label: 'Frequência',
          fullTitle: 'Frequência & Ausências',
          icon: <UserCheck className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'diario',
          onClick: () => onNavigate('diario', 'ausencias'),
        });
      }
      if (hasOcorrencias) {
        items.push({
          id: 'ocorrencias',
          label: 'Ocorrências',
          fullTitle: 'Ocorrências Escolares & Devolutivas',
          icon: <AlertOctagon className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'ocorrencias',
          onClick: () => onNavigate('ocorrencias', undefined, undefined, 'hub'),
        });
      }
      if (hasTablets) {
        items.push({
          id: 'tablets',
          label: 'Equipamentos',
          fullTitle: 'Agendamento de Equipamentos e Tablets',
          icon: <Tablet className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'tablets',
          onClick: () => onNavigate('tablets'),
        });
      }
      if (hasGradeCalendario) {
        items.push({
          id: 'grade_calendario',
          label: 'Grade',
          fullTitle: 'Grade Curricular, Horários & Calendário Letivo',
          icon: <CalendarDays className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'grade_calendario',
          onClick: () => onNavigate('grade_calendario'),
        });
      }
      if (hasPlanejamento) {
        items.push({
          id: 'planejamento',
          label: 'Planejamento',
          fullTitle: 'Planejamento Pedagógico',
          icon: <ClipboardCheck className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'planejamento',
          onClick: () => onNavigate('planejamento'),
        });
      }
      if (hasAgendaDocente) {
        items.push({
          id: 'agenda_docente',
          label: 'Agenda',
          fullTitle: 'Agenda Docente',
          icon: <CalendarClock className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'agenda_docente',
          onClick: () => onNavigate('agenda_docente'),
        });
      }
      if (hasTutoria) {
        items.push({
          id: 'tutoria',
          label: 'Tutoria',
          fullTitle: 'Tutoria PEI & Meus Tutorados',
          icon: <HeartHandshake className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'tutoria',
          onClick: () => onNavigate('tutoria'),
        });
      }
      if (hasEducacaoEspecial) {
        items.push({
          id: 'educacao_especial',
          label: 'Educação Especial',
          fullTitle: 'Educação Especial — Inclusão, AEE e Guia DUA',
          icon: <Accessibility className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'educacao_especial',
          onClick: () => onNavigate('educacao_especial'),
        });
      }
      if (hasSinteseBimestral) {
        items.push({
          id: 'sintese_bimestral',
          label: 'Síntese',
          fullTitle: 'Síntese Bimestral & Conselho de Classe',
          icon: <Table2 className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'sintese_bimestral',
          onClick: () => onNavigate('sintese_bimestral'),
        });
      }
      return items;
    }

    if (isAOE) {
      if (hasPortaria) {
        items.push({
          id: 'portaria',
          label: 'Entradas & Saídas',
          fullTitle: 'Entradas & Saídas (Atrasos e Saídas Antecipadas)',
          icon: <DoorOpen className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'diario' && subTabDiario === 'portaria',
          onClick: () => onNavigate('diario', 'portaria'),
        });
      }
      if (hasDiario) {
        items.push({
          id: 'chamada',
          label: 'Frequência Diária',
          fullTitle: 'Frequência Diária por Turma',
          icon: <UserCheck className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'diario' && subTabDiario === 'chamada',
          onClick: () => onNavigate('diario', 'chamada'),
        });
      }
      if (hasGradeCalendario) {
        items.push({
          id: 'grade_calendario',
          label: 'Grade',
          fullTitle: 'Grade Curricular & Roteiro de Substituições',
          icon: <CalendarDays className="w-3.5 h-3.5 shrink-0" />,
          isActive: activeModule === 'grade_calendario',
          onClick: () => onNavigate('grade_calendario'),
        });
      }
      return items;
    }

    // Gestão / PAAC e Administrador da Unidade Escolar
    if (hasDiario || hasPortaria) {
      items.push({
        id: 'diario',
        label: 'Frequência Diária',
        fullTitle: 'Frequência Diária & Entradas/Saídas',
        icon: <UserCheck className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'diario',
        onClick: () => onNavigate('diario', 'hub'),
      });
    }
    if (hasBuscaAtiva) {
      items.push({
        id: 'busca_ativa',
        label: 'Busca Ativa',
        fullTitle: 'Busca Ativa Escolar & Comunicados',
        icon: <ShieldAlert className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'busca_ativa',
        onClick: () => onNavigate('busca_ativa', undefined, 'hub'),
      });
    }
    if (hasOcorrencias) {
      items.push({
        id: 'ocorrencias',
        label: 'Ocorrências',
        fullTitle: 'Ocorrências & Mediação Escolar',
        icon: <AlertOctagon className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'ocorrencias',
        onClick: () => onNavigate('ocorrencias', undefined, undefined, 'hub'),
      });
    }
    if (hasTablets) {
      items.push({
        id: 'tablets',
        label: 'Equipamentos',
        fullTitle: 'Agendamento de Equipamentos e Tablets',
        icon: <Tablet className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'tablets',
        onClick: () => onNavigate('tablets'),
      });
    }
    if (hasGradeCalendario) {
      items.push({
        id: 'grade_calendario',
        label: 'Grade',
        fullTitle: 'Grade Curricular, Horários & Calendário Letivo',
        icon: <CalendarDays className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'grade_calendario',
        onClick: () => onNavigate('grade_calendario'),
      });
    }
    if (hasPlanejamento) {
      items.push({
        id: 'planejamento',
        label: 'Planejamento',
        fullTitle: 'Planejamento Pedagógico',
        icon: <ClipboardCheck className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'planejamento',
        onClick: () => onNavigate('planejamento'),
      });
    }
    if (hasTutoria) {
      items.push({
        id: 'tutoria',
        label: 'Tutoria',
        fullTitle: 'Tutoria PEI & Acompanhamento de Tutorados',
        icon: <HeartHandshake className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'tutoria',
        onClick: () => onNavigate('tutoria'),
      });
    }
    if (hasEducacaoEspecial) {
      items.push({
        id: 'educacao_especial',
        label: 'Educação Especial',
        fullTitle: 'Educação Especial — Inclusão, AEE, PAEE e Guia DUA',
        icon: <Accessibility className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'educacao_especial',
        onClick: () => onNavigate('educacao_especial'),
      });
    }
    if (hasAgendaDocente) {
      items.push({
        id: 'agenda_docente',
        label: 'Agenda',
        fullTitle: 'Agenda Docente',
        icon: <CalendarClock className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'agenda_docente',
        onClick: () => onNavigate('agenda_docente'),
      });
    }
    if (hasSinteseBimestral) {
      items.push({
        id: 'sintese_bimestral',
        label: 'Síntese',
        fullTitle: 'Síntese Bimestral & Conselho de Classe',
        icon: <Table2 className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'sintese_bimestral',
        onClick: () => onNavigate('sintese_bimestral'),
      });
    }
    if (hasRelatorios) {
      items.push({
        id: 'relatorios',
        label: 'Relatórios',
        fullTitle: 'Relatórios Pedagógicos & Análises',
        icon: <BarChart3 className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'relatorios',
        onClick: () => onNavigate('relatorios'),
      });
    }
    if (isAdmin && !isUniversalMaster) {
      items.push({
        id: 'system_manager',
        label: 'Gerenciador',
        fullTitle: 'Gerenciador Central do Sistema',
        icon: <Settings className="w-3.5 h-3.5 shrink-0" />,
        isActive: activeModule === 'system_manager',
        onClick: () => onNavigate('system_manager'),
      });
    }

    return items;
  }, [
    isUniversalMaster,
    isProfessor,
    isAOE,
    isGestao,
    isAdmin,
    hasDiario,
    hasPortaria,
    hasBuscaAtiva,
    hasOcorrencias,
    hasTablets,
    hasGradeCalendario,
    hasPlanejamento,
    hasAgendaDocente,
    hasSinteseBimestral,
    hasRelatorios,
    activeModule,
    subTabDiario,
    onNavigate,
    onGoHome,
  ]);

  // Controle responsivo de overflow para a barra de módulos em telas desktop/laptop (evita barra de rolagem horizontal)
  const navContainerRef = useRef<HTMLDivElement | null>(null);
  const measureItemRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [visibleNavCount, setVisibleNavCount] = useState<number>(navItems.length);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);

  useLayoutEffect(() => {
    const container = navContainerRef.current;
    if (!container || navItems.length === 0) {
      setVisibleNavCount(navItems.length);
      return;
    }

    const computeFit = () => {
      // Em mobile (< 768px), exibe lista horizontal deslizável sem dropdown "Mais"
      if (window.innerWidth < 768) {
        setVisibleNavCount(navItems.length);
        return;
      }

      const availableWidth = container.clientWidth;
      if (availableWidth <= 0) return;

      const widths = navItems.map(item => {
        const el = measureItemRefs.current[item.id];
        return el ? Math.ceil(el.getBoundingClientRect().width) : 84;
      });

      const gapPx = 2;
      const totalAllWidth = widths.reduce((sum, w) => sum + w, 0) + Math.max(0, widths.length - 1) * gapPx;

      if (totalAllWidth <= availableWidth) {
        setVisibleNavCount(navItems.length);
        return;
      }

      // Reserva espaço para o botão "Mais" (~76px)
      const moreBtnReserve = 80;
      let acc = 0;
      let count = 0;
      for (let i = 0; i < widths.length; i++) {
        const nextWidth = acc + (i > 0 ? gapPx : 0) + widths[i];
        if (nextWidth + moreBtnReserve <= availableWidth) {
          acc = nextWidth;
          count = i + 1;
        } else {
          break;
        }
      }
      setVisibleNavCount(Math.max(1, count));
    };

    computeFit();

    const ro = new ResizeObserver(() => computeFit());
    ro.observe(container);
    window.addEventListener('resize', computeFit);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', computeFit);
    };
  }, [navItems]);

  useEffect(() => {
    if (!isMoreMenuOpen) return;
    const handleClickOutside = (ev: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(ev.target as Node)) {
        setIsMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setIsMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMoreMenuOpen]);

  const visibleNavItems = useMemo(
    () => navItems.slice(0, visibleNavCount),
    [navItems, visibleNavCount]
  );
  const overflowNavItems = useMemo(
    () => navItems.slice(visibleNavCount),
    [navItems, visibleNavCount]
  );
  const hasActiveInOverflow = useMemo(
    () => overflowNavItems.some(i => i.isActive),
    [overflowNavItems]
  );

  return (
    <header className={`${isDemoMode ? 'relative' : 'md:sticky md:top-0'} z-30 shadow-xs`}>
      {/* 1. Barra Principal Unificada (Identidade EduScope 360 + Escola + Perfil Ativo + Sessão) */}
      <div className="bg-linear-to-br from-slate-900 via-indigo-950 to-slate-900 text-white border-b border-slate-800/90">
        <div className="w-full max-w-none px-3 sm:px-5 lg:px-8 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          {/* Esquerda: Marca única, subtítulo e identificação da escola */}
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={() => (!isUniversalMaster && onGoHome ? onGoHome() : undefined)}
              className={`w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0 transition-colors ${
                !isUniversalMaster && onGoHome ? 'hover:bg-indigo-500 cursor-pointer' : 'cursor-default'
              }`}
              title={!isUniversalMaster ? 'Ir para a tela inicial' : 'EduScope 360'}
            >
              <School className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <button
                  type="button"
                  onClick={() => (!isUniversalMaster && onGoHome ? onGoHome() : undefined)}
                  className={`text-lg sm:text-xl font-extrabold tracking-tight text-white whitespace-nowrap leading-tight ${
                    !isUniversalMaster && onGoHome ? 'hover:text-indigo-200 cursor-pointer' : 'cursor-default'
                  }`}
                >
                  EduScope 360
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 text-xs text-slate-300">
                <span className="font-semibold text-slate-100 truncate">
                  {schoolName || 'Unidade Escolar'}
                </span>
                <span className="text-slate-500 hidden 2xl:inline" aria-hidden="true">·</span>
                <span className="capitalize text-slate-400 hidden 2xl:inline">{dataHojeExtenso}</span>
                {isMasterAccount && onOpenSchoolSelector && !showMasterContextStrip && (
                  <>
                    <span className="text-slate-500" aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={onOpenSchoolSelector}
                      className="inline-flex items-center gap-1 text-indigo-300 hover:text-white font-semibold underline underline-offset-2 cursor-pointer transition-colors whitespace-nowrap"
                      title="Alternar para outra unidade escolar cadastrada"
                    >
                      <Building2 className="w-3.5 h-3.5" />
                      <span>Trocar Escola</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Direita: Manual + Perfil Ativo + Controles de Sessão */}
          <div className="flex flex-wrap items-center justify-start lg:justify-end gap-2 min-w-0 max-w-full">
            {onOpenUserManual && (
              <>
                <button
                  type="button"
                  onClick={onOpenUserManual}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-700/90 text-slate-200 bg-slate-800/80 hover:bg-indigo-950/80 hover:text-indigo-200 hover:border-indigo-500/60 transition-colors cursor-pointer font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  title="Abrir Manual do Usuário detalhado por perfil com exportação em PDF"
                >
                  <BookOpen className="w-3.5 h-3.5 text-indigo-300" />
                  <span>Manual</span>
                </button>
                <div className="hidden sm:block h-6 w-px bg-slate-700/80 shrink-0" aria-hidden="true" />
              </>
            )}

            {isUniversalMaster && onOpenMasterPanel && (
              <button
                type="button"
                onClick={onOpenMasterPanel}
                className="flex items-center gap-1.5 text-xs bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0"
                title="Abrir Painel Master Global (Gerenciar Escolas e Módulos)"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Central Master</span>
              </button>
            )}

            {isActingAsOperationalRole && onChangeMasterActingRole && (
              <button
                type="button"
                onClick={() => onChangeMasterActingRole('super_admin')}
                className="flex items-center gap-1.5 text-xs bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg font-bold cursor-pointer transition-colors whitespace-nowrap shrink-0 shadow-xs border border-indigo-400/50"
                title="Retornar imediatamente ao modo Master Global"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Master Global</span>
              </button>
            )}

            {!isUniversalMaster && hasPlanejamento && onOpenPlanningAlerts && planningAlertCount > 0 && (
              <button
                type="button"
                onClick={onOpenPlanningAlerts}
                className="relative flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-lg font-semibold cursor-pointer transition-colors border bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 border-rose-400/60 whitespace-nowrap shrink-0"
                title={
                  isGestao || isAdmin
                    ? `${planningAlertCount} planejamento(s) em atraso ou aguardando validação da Coordenação`
                    : `${planningAlertCount} planejamento(s) atrasado(s) ou com ajuste solicitado`
                }
              >
                <ClipboardCheck className="w-4 h-4 text-rose-300" />
                <span className="hidden xl:inline">Planejamento</span>
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-black flex items-center justify-center tabular-nums shadow-xs">
                  {planningAlertCount}
                </span>
              </button>
            )}

            {/* Indicador Compacto de Conexão e Fila Offline (ou selo de Simulação Local) */}
            {isDemoMode ? (
              <span
                className="relative flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-lg font-bold border bg-amber-500/20 text-amber-200 border-amber-400/60 whitespace-nowrap shrink-0"
                title="Modo Simulação ativo — operações de banco Firebase bloqueadas"
              >
                <span className="w-2 h-2 rounded-full bg-amber-300 shrink-0" />
                <span className="hidden sm:inline">Simulação {activeAcademicYear}</span>
              </span>
            ) : onOpenFirebaseStatus && (() => {
              const effectiveStatus =
                connectionSyncState?.status || (isSyncing ? 'syncing' : 'online');
              const pendingCount = connectionSyncState?.pendingWritesCount || 0;

              if (effectiveStatus === 'offline') {
                return (
                  <button
                    type="button"
                    onClick={onOpenFirebaseStatus}
                    className="relative flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-lg font-semibold cursor-pointer transition-colors border bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 border-amber-400/60 whitespace-nowrap shrink-0 animate-pulse"
                    title="Modo Offline — alterações salvas no dispositivo (aguardando conexão). Clique para abrir o diagnóstico."
                    aria-label="Modo Offline — alterações salvas no dispositivo (aguardando conexão)"
                  >
                    <WifiOff className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span className="hidden sm:inline">Offline</span>
                    {pendingCount > 0 && (
                      <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-slate-950 text-[10px] font-black flex items-center justify-center tabular-nums">
                        {pendingCount}
                      </span>
                    )}
                  </button>
                );
              }

              if (effectiveStatus === 'syncing') {
                return (
                  <button
                    type="button"
                    onClick={onOpenFirebaseStatus}
                    className="relative flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-lg font-semibold cursor-pointer transition-colors border bg-sky-500/20 hover:bg-sky-500/30 text-sky-100 border-sky-400/60 whitespace-nowrap shrink-0"
                    title="Sincronizando pendências... Clique para abrir o diagnóstico de conexão."
                    aria-label="Sincronizando pendências"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-sky-300 animate-spin shrink-0" />
                    <span className="hidden sm:inline">Sincronizando...</span>
                    {pendingCount > 0 && (
                      <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-sky-500 text-white text-[10px] font-black flex items-center justify-center tabular-nums">
                        {pendingCount}
                      </span>
                    )}
                  </button>
                );
              }

              return (
                <button
                  type="button"
                  onClick={onOpenFirebaseStatus}
                  className="relative flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-lg font-medium cursor-pointer transition-colors border bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 border-emerald-500/35 whitespace-nowrap shrink-0"
                  title="Online e sincronizado — clique para abrir o diagnóstico de conexão e sincronizar dados"
                  aria-label="Online e sincronizado"
                >
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 shadow-[0_0_6px_rgba(52,211,153,0.75)]" />
                  <span className="hidden sm:inline">Online</span>
                </button>
              );
            })()}

            {!isUniversalMaster && hasGradeCalendario && onOpenSubstitutionNotifications && (
              <button
                type="button"
                onClick={onOpenSubstitutionNotifications}
                className={`relative flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-lg font-semibold cursor-pointer transition-colors border whitespace-nowrap shrink-0 ${
                  substitutionNotificationCount > 0
                    ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border-amber-400/60'
                    : 'bg-slate-800/80 hover:bg-slate-700 text-slate-200 border-slate-700/90'
                }`}
                title={
                  substitutionNotificationCount > 0
                    ? `Você tem ${substitutionNotificationCount} notificação(ões) de substituição pendente(s) de ciência`
                    : 'Substituições e roteiros de aula para ausência'
                }
              >
                <CalendarClock className={`w-4 h-4 ${substitutionNotificationCount > 0 ? 'text-amber-300' : 'text-indigo-300'}`} />
                <span className="hidden xl:inline">Substituições</span>
                {substitutionNotificationCount > 0 && (
                  <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-black flex items-center justify-center tabular-nums shadow-xs">
                    {substitutionNotificationCount}
                  </span>
                )}
              </button>
            )}

            {showYearSelector && onChangeAcademicYear && !showMasterContextStrip && (
              <AcademicYearSelector
                activeYear={activeAcademicYear}
                onChangeYear={onChangeAcademicYear}
                school={currentSchool}
                currentUser={currentUser}
                theme="dark"
                compact
              />
            )}

            <div className="flex items-center gap-3 bg-slate-800/80 border border-slate-700/80 px-3 py-1.5 rounded-xl">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-white leading-tight truncate max-w-[150px] xl:max-w-[190px]">
                  {currentUser.name}
                </p>
                <p className="text-[11px] text-indigo-300/90 leading-tight truncate max-w-[150px] xl:max-w-[190px]">
                  {isActingAsOperationalRole ? `Master → ${currentUser.roleLabel}` : currentUser.roleLabel}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  className="flex items-center gap-1.5 text-xs bg-rose-950/60 hover:bg-rose-900 text-rose-200 px-2.5 py-2 rounded-lg font-semibold cursor-pointer transition-colors border border-rose-800/70 whitespace-nowrap shrink-0"
                  title="Sair da conta Google atual"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sair</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Barra de Contexto Operacional do Master Global (Seletor de Escola + Ano 2026/2027 + Papel Ativo) */}
        {showMasterContextStrip && onChangeMasterActingRole && (
          <div className="border-t border-slate-800/90 bg-slate-950/60">
            <div className="w-full max-w-none px-3 sm:px-5 lg:px-8 py-2 flex flex-wrap items-center justify-between gap-2.5">
              {/* Esquerda: Seletor de Escola + Seletor de Ano 2026/2027 */}
              <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                {onOpenSchoolSelector && (
                  <button
                    type="button"
                    onClick={onOpenSchoolSelector}
                    className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700/90 text-xs text-slate-100 font-semibold cursor-pointer transition-colors max-w-full"
                    title="Trocar unidade escolar ativa ou definir escola padrão ao entrar"
                  >
                    <Building2 className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
                    <span className="truncate max-w-[200px] sm:max-w-[260px]">
                      {schoolName || 'Selecionar Escola'}
                    </span>
                    <span className="text-[10px] font-bold text-indigo-300 underline underline-offset-2 shrink-0">
                      Trocar
                    </span>
                  </button>
                )}

                {showYearSelector && onChangeAcademicYear && (
                  <AcademicYearSelector
                    activeYear={activeAcademicYear}
                    onChangeYear={onChangeAcademicYear}
                    school={currentSchool}
                    currentUser={currentUser}
                    theme="dark"
                    compact
                  />
                )}
              </div>

              {/* Direita: Seletor Rápido de Papel */}
              <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wide whitespace-nowrap">
                  Perfil:
                </span>
                <div
                  className="flex flex-wrap items-center bg-slate-900/95 border border-slate-700/90 rounded-lg p-0.5 gap-0.5"
                  role="group"
                  aria-label="Seletor de Papel Operacional Master"
                >
                  {(
                    [
                      {
                        id: 'super_admin' as MasterOperationalRole,
                        label: 'Master Global',
                        activeCls: 'bg-indigo-600 text-white shadow-xs',
                        title: 'Modo Master Global: gestão SaaS de todas as escolas e ciclos',
                      },
                      {
                        id: 'gestao_paac' as MasterOperationalRole,
                        label: 'PAAC',
                        activeCls: 'bg-emerald-600 text-white shadow-xs',
                        title: 'Atuar na escola como Coordenação Pedagógica / PAAC (gestao_paac)',
                      },
                      {
                        id: 'admin_escola' as MasterOperationalRole,
                        label: 'Direção/Admin',
                        activeCls: 'bg-violet-600 text-white shadow-xs',
                        title: 'Atuar na escola como Direção / Administrador da Unidade (admin_escola)',
                      },
                      {
                        id: 'professor' as MasterOperationalRole,
                        label: 'Professor',
                        activeCls: 'bg-amber-600 text-white shadow-xs',
                        title: 'Atuar na escola como Professor(a) / Docente (professor)',
                      },
                    ]
                  ).map((opt) => {
                    const isSelected = activeMasterRole === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onChangeMasterActingRole(opt.id)}
                        title={opt.title}
                        aria-pressed={isSelected}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                          isSelected
                            ? opt.activeCls
                            : 'text-slate-300 hover:text-white hover:bg-slate-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Faixa discreta de Modo Consulta Histórica quando o ano selecionado estiver arquivado */}
      {isArchivedYear && (
        <div
          role="status"
          className="w-full bg-amber-100 text-amber-950 text-xs font-semibold py-1.5 px-4 flex flex-wrap items-center justify-center gap-3 border-b border-amber-300"
        >
          <div className="flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-amber-800 shrink-0" />
            <span>
              <strong>Ano {activeAcademicYear} Arquivado • Somente Consulta</strong>
              <span className="hidden sm:inline font-medium text-amber-900">
                {' '}— visualização, filtros e exportações liberados; alterações bloqueadas.
              </span>
            </span>
          </div>
          {canSwitchTo2027 && onChangeAcademicYear && activeAcademicYear !== 2027 && (
            <button
              type="button"
              onClick={() => onChangeAcademicYear(2027)}
              className="px-2.5 py-0.5 rounded-md bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-bold transition-colors cursor-pointer"
            >
              Ir para 2027
            </button>
          )}
        </div>
      )}

      {/* Faixa discreta azul quando o usuário estiver navegando no ambiente de planejamento de 2027 */}
      {isPlanning2027Mode && (
        <div className="w-full bg-sky-600 text-white text-xs font-semibold py-1.5 px-4 flex flex-wrap items-center justify-center gap-3 border-b border-sky-700">
          <div className="flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-sky-100 shrink-0" />
            <span>Planejamento 2027 (isolado de 2026)</span>
          </div>
          {onChangeAcademicYear && (
            <button
              type="button"
              onClick={() => onChangeAcademicYear(2026)}
              className="px-2.5 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold transition-colors cursor-pointer border border-white/25"
            >
              {schoolCycle.status2026 === 'arquivado' ? 'Consultar 2026 (Arquivado)' : 'Voltar para 2026'}
            </button>
          )}
        </div>
      )}

      {/* Faixa discreta de aviso quando operando sem internet */}
      {connectionSyncState?.status === 'offline' && onOpenFirebaseStatus && (
        <button
          type="button"
          onClick={onOpenFirebaseStatus}
          className="w-full bg-amber-500 text-slate-950 text-xs font-semibold py-1.5 px-4 flex items-center justify-center gap-2 hover:bg-amber-400 transition-colors cursor-pointer"
        >
          <WifiOff className="w-3.5 h-3.5 shrink-0 animate-pulse" />
          <span>
            Modo Offline — salvo localmente
            {connectionSyncState.pendingWritesCount > 0
              ? ` · ${connectionSyncState.pendingWritesCount} pendência(s)`
              : ''}
          </span>
        </button>
      )}

      {/* 2. Barra Superior de Funcionalidades Liberadas para a Escola + Ações Operacionais */}
      <div className="bg-white border-b border-slate-200 relative">
        <div className="w-full max-w-none px-3 sm:px-5 lg:px-8 flex flex-col md:flex-row md:items-center justify-between gap-1.5 md:gap-3">
          {/* Menu de Módulos Liberados (Compacto, sem rolagem horizontal em desktop e com menu "Mais" automático) */}
          {navItems.length > 0 && (
            <div ref={navContainerRef} className="relative flex-1 min-w-0">
              {/* Medidor invisível para cálculo exato de largura sem flicker */}
              <div
                aria-hidden="true"
                className="pointer-events-none invisible fixed -top-[9999px] left-0 flex items-center gap-0.5"
              >
                {navItems.map(item => (
                  <span
                    key={`measure_${item.id}`}
                    ref={el => {
                      measureItemRefs.current[item.id] = el;
                    }}
                    className="inline-flex items-center gap-1 px-2 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                ))}
              </div>

              <nav
                aria-label="Funcionalidades liberadas"
                className="flex items-center gap-0.5 overflow-x-auto md:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-w-0"
              >
                {visibleNavItems.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.onClick}
                    onMouseEnter={() => prefetchMainModule(item.id)}
                    onFocus={() => prefetchMainModule(item.id)}
                    title={item.fullTitle}
                    className={`flex items-center gap-1 px-2 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      item.isActive
                        ? 'border-indigo-600 text-indigo-700 bg-indigo-50/40'
                        : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    <span className={item.isActive ? 'text-indigo-600' : 'text-slate-400'}>
                      {item.icon}
                    </span>
                    <span>{item.label}</span>
                  </button>
                ))}

                {overflowNavItems.length > 0 && (
                  <div ref={moreMenuRef} className="relative hidden md:block shrink-0">
                    <button
                      type="button"
                      onClick={() => setIsMoreMenuOpen(prev => !prev)}
                      aria-expanded={isMoreMenuOpen}
                      aria-haspopup="menu"
                      className={`flex items-center gap-1 px-2.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        hasActiveInOverflow || isMoreMenuOpen
                          ? 'border-indigo-600 text-indigo-700 bg-indigo-50/40'
                          : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                      }`}
                      title="Ver demais páginas liberadas"
                    >
                      <span>Mais</span>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        ({overflowNavItems.length})
                      </span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform ${
                          isMoreMenuOpen ? 'rotate-180 text-indigo-600' : 'text-slate-400'
                        }`}
                      />
                    </button>

                    {isMoreMenuOpen && (
                      <div
                        role="menu"
                        className="absolute right-0 top-full mt-1 w-56 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-50"
                      >
                        {overflowNavItems.map(item => (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setIsMoreMenuOpen(false);
                              item.onClick();
                            }}
                            onMouseEnter={() => prefetchMainModule(item.id)}
                            className={`w-full px-3.5 py-2 text-left text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                              item.isActive
                                ? 'bg-indigo-50 text-indigo-700'
                                : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                            }`}
                          >
                            <span className={item.isActive ? 'text-indigo-600' : 'text-slate-400'}>
                              {item.icon}
                            </span>
                            <span className="truncate">{item.fullTitle}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </nav>
            </div>
          )}

          {/* Ações Rápidas Institucionais (Relatório Oficial e Sincronizar) */}
          <div className="flex items-center gap-1.5 py-1.5 md:py-0 border-t border-slate-100 md:border-t-0 shrink-0">
            <div className="hidden md:block h-5 w-px bg-slate-200 mr-1" aria-hidden="true" />

            {!isUniversalMaster && (isGestao || isAdmin) && onOpenSeducReport && hasRelatorios && (
              <button
                type="button"
                onClick={onOpenSeducReport}
                className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
                title="Gerar Relatório Oficial de Acompanhamento Escolar (Frequência, Ocorrências, Mediação e Assinaturas)"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
                <span>Relatório</span>
              </button>
            )}

            <button
              type="button"
              onClick={onSyncData}
              disabled={isSyncing}
              className="px-2.5 py-1.5 rounded-lg border border-indigo-200 text-indigo-700 bg-indigo-50/70 hover:bg-indigo-100 transition-colors cursor-pointer font-semibold text-xs flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap shrink-0"
              title="Sincronizar base de dados com a nuvem"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isSyncing ? 'animate-spin text-indigo-600' : ''}`} />
              <span className="hidden xl:inline">
                {isSyncing ? 'Sincronizando...' : 'Sincronizar'}
              </span>
            </button>

            {syncMessage && (
              <span className="text-xs text-indigo-700 font-semibold whitespace-nowrap shrink-0 px-1">
                {syncMessage}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 3. Barra Contextual de Retorno (Exibida quando o usuário está dentro de um módulo ou possui histórico) */}
      {!isUniversalMaster && (isNotHome || canGoBack) && (
        <div className="bg-slate-50 border-b border-slate-200/90">
          <div className="w-full max-w-none px-3 sm:px-5 lg:px-8 py-2 flex items-center gap-3">
            {onGoBack && (canGoBack || isNotHome) && (
              <button
                type="button"
                onClick={onGoBack}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-800 font-semibold text-xs cursor-pointer transition-colors border border-slate-300 whitespace-nowrap shrink-0"
                title={previousSectionLabel ? `Voltar para ${previousSectionLabel}` : 'Voltar à seção anterior'}
              >
                <ArrowLeft className="w-3.5 h-3.5 text-slate-600" />
                <span>Voltar</span>
              </button>
            )}

            {breadcrumb && isNotHome && (
              <div className="flex items-center gap-1.5 text-xs text-slate-500 min-w-0 truncate">
                <span className="text-slate-400">Início</span>
                <span aria-hidden="true">/</span>
                <span className="font-semibold text-slate-800 truncate">{breadcrumb}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
});
