import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { Header, MainTabType, MainModuleType } from './components/Header';
import { SimulationControlBar } from './components/SimulationControlBar';
import { LoginScreen } from './components/LoginScreen';
import { DashboardHome } from './components/DashboardHome';
import { canUserSelectAcademicYear } from './components/AcademicYearSelector';
import { AcademicYearProvider } from './contexts/AcademicYearContext';
import { ModuleHeaderShell, ModuleTabItem } from './components/ModuleLayout';
import { modulePrefetch } from './utils/modulePrefetch';

// Carregamento sob demanda (Code Splitting) para módulos pesados e modais
const RealTimeAttendance = lazy(() => import('./components/RealTimeAttendance').then(m => ({ default: m.RealTimeAttendance })));
const AlertsManager = lazy(() => import('./components/AlertsManager').then(m => ({ default: m.AlertsManager })));
const InterventionsManager = lazy(() => import('./components/InterventionsManager').then(m => ({ default: m.InterventionsManager })));
const MonthlyReport = lazy(() => import('./components/MonthlyReport').then(m => ({ default: m.MonthlyReport })));
const GatePassManager = lazy(() => import('./components/GatePassManager').then(m => ({ default: m.GatePassManager })));
const TeacherAbsenceView = lazy(() => import('./components/TeacherAbsenceView').then(m => ({ default: m.TeacherAbsenceView })));
const SystemConfigManager = lazy(() => import('./components/SystemConfigManager').then(m => ({ default: m.SystemConfigManager })));
import type { SystemConfigSubTab } from './components/SystemConfigManager';
const OcorrenciasManager = lazy(() => import('./components/OcorrenciasManager').then(m => ({ default: m.OcorrenciasManager })));
const TabletsManager = lazy(() => import('./components/TabletsManager').then(m => ({ default: m.TabletsManager })));
const CurriculumCalendarModule = lazy(() => import('./components/CurriculumCalendarModule').then(m => ({ default: m.CurriculumCalendarModule })));
import type { ActiveTimetableTab } from './components/CurriculumCalendarModule';
const PlanningModule = lazy(() => import('./components/PlanningModule').then(m => ({ default: m.PlanningModule })));
const TeacherAgendaModule = lazy(() => import('./components/TeacherAgendaModule').then(m => ({ default: m.TeacherAgendaModule })));
const BimesterSynthesisModule = lazy(() => import('./components/BimesterSynthesisModule').then(m => ({ default: m.BimesterSynthesisModule })));
const TutoriaModule = lazy(() => import('./components/TutoriaModule').then(m => ({ default: m.TutoriaModule })));
const EducacaoEspecialModule = lazy(() =>
  import('./components/EducacaoEspecialModule').then(m => ({ default: m.EducacaoEspecialModule }))
);
import type { PlanningTabId } from './components/PlanningModule';

const StudentDetailModal = lazy(() => import('./components/StudentDetailModal').then(m => ({ default: m.StudentDetailModal })));
const NewAlertModal = lazy(() => import('./components/NewAlertModal').then(m => ({ default: m.NewAlertModal })));
const AutomatedAlertTriggerModal = lazy(() => import('./components/AutomatedAlertTriggerModal').then(m => ({ default: m.AutomatedAlertTriggerModal })));
const StudentRegistrationModal = lazy(() => import('./components/StudentRegistrationModal').then(m => ({ default: m.StudentRegistrationModal })));
const WhatsAppIntegrationModal = lazy(() => import('./components/WhatsAppIntegrationModal').then(m => ({ default: m.WhatsAppIntegrationModal })));
const SeducContingencyReportModal = lazy(() => import('./components/SeducContingencyReportModal').then(m => ({ default: m.SeducContingencyReportModal })));
const FirebaseStatusModal = lazy(() => import('./components/FirebaseStatusModal').then(m => ({ default: m.FirebaseStatusModal })));
const SchoolSelectorModal = lazy(() => import('./components/SchoolSelectorModal').then(m => ({ default: m.SchoolSelectorModal })));
const UserManualModal = lazy(() => import('./components/UserManualModal').then(m => ({ default: m.UserManualModal })));
import type { SubstitutionModalTab } from './components/SubstitutionNotificationModal';

const ModuleLoadingFallback: React.FC = () => (
  <div className="flex flex-col items-center justify-center py-20 gap-3 text-slate-500">
    <div className="w-8 h-8 rounded-full border-[3px] border-indigo-200 border-t-indigo-600 animate-spin" />
    <span className="text-xs font-semibold tracking-wide">Carregando módulo...</span>
  </div>
);
import {
  RotateCcw,
  ShieldCheck,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Database,
  X,
  Info,
  Sparkles,
  UserCheck,
  DoorOpen,
  FileText,
  AlertOctagon,
  Smartphone,
  ShieldAlert,
  ArrowRight,
  Edit3,
  Inbox,
  Upload,
  Bell,
  Calendar,
  Clock,
  BookOpen
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import { storageService, getRoleLabel } from './data/storageService';
import { firestoreService, deduplicateAttendanceRecords } from './lib/firestoreService';
import {
  subscribeToAuthChanges,
  validateFirestoreStartupConnection,
  subscribeFirestoreSyncStatus,
  getFirestoreSyncState,
  setManualSyncInProgress,
  signInWithGoogle,
  signOutFirebase,
  FirestoreSyncState,
} from './lib/firebase';
import { registrarAuditoria, setAuditSessionContext } from './lib/auditService';
import {
  salvarCacheOcorrencias,
  salvarCacheTablets,
  lerCacheOcorrencias,
  lerCacheTablets
} from './lib/sheetsSyncService';
import { getLocalTodayStr } from './utils/reportCalculator';
import {
  acknowledgeSubstitutionsInWorkspace,
  formatBrDateWithWeekday,
  getPeriodTimeRange,
  getRelativeDateBadge,
  getSubstitutionsForSubstitute,
  getUnreadUpcomingSubstitutions,
  resolveEffectiveActivityForSubstitution,
} from './utils/substitutionNotifications';
import { planningFirestoreService } from './lib/planningFirestoreService';
import { sinteseFirestoreService } from './lib/sinteseFirestoreService';
import { tutoriaFirestoreService } from './lib/tutoriaFirestoreService';
import { educacaoEspecialFirestoreService } from './lib/educacaoEspecialFirestoreService';
import {
  getActiveAcademicYear,
  matchesAcademicYear,
  resetDemoAcademicYear,
  setActiveSchoolIdForYearGuard,
  syncSchoolArchivedYears,
} from './lib/academicYearState';
import {
  GESTAO_ADMIN_ROLES,
  isNotificationForUser,
  isNotificationReadByUser,
  markNotificationAsRead,
  playNotificationChime,
  publishSchoolNotification,
  subscribeSchoolNotifications,
  triggerDesktopBrowserNotification,
} from './lib/notificationService';
import { computeSmartReminders } from './utils/smartReminders';
import { NotificationCenterDrawer } from './components/NotificationCenterDrawer';
import { NotificationToastStack } from './components/NotificationToastStack';
import { computePlanningCompliance, extractTeacherAssignments } from './utils/planningUtils';
import {
  Student,
  SchoolClass,
  ParentAlert,
  InterventionCase,
  MonthlyPedagogicalReport,
  AttendanceStatus,
  AlertChannel,
  AlertTrigger,
  InterventionStage,
  UserRole,
  UserSession,
  MasterOperationalRole,
  DemoViewRole,
  School as SchoolType,
  PlanningDeadline,
  PlanningDocument,
  BimesterSynthesisSheet,
  SchoolNotification,
  DEFAULT_ACADEMIC_YEAR,
  getSchoolAcademicCycle,
  isAcademicYearArchived,
  canUserAccessYear2027,
  isAiEnabledForSchool,
  canManageEducacaoEspecial
} from './types';
import {
  DEMO_ACADEMIC_YEAR,
  DEMO_SCHOOL_ID,
  DEMO_SCHOOL_NAME,
  activateDemoMode,
  deactivateDemoMode,
  getDemoSimulatedTeacherId,
  getDemoSimulatedTeachers,
  getDemoStore,
  getDemoViewRole,
  isDemoModeActive,
  setDemoSimulatedTeacherId as persistDemoSimulatedTeacherId,
  setDemoViewRole as persistDemoViewRole,
} from './lib/demoSimulationStore';

export default function App() {
  // Sessão institucional Google (Firebase Auth)
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);

  const isFirebaseVerified = useMemo(
    () => Boolean(firebaseUser && firebaseUser.emailVerified),
    [firebaseUser]
  );

  // Sessão bruta autenticada via Google + papel operacional selecionado quando o usuário é Master Global
  const [rawUser, setRawUser] = useState<UserSession | null>(null);
  const [masterActingRole, setMasterActingRole] = useState<MasterOperationalRole>('super_admin');
  const [isDemoMode, setIsDemoMode] = useState<boolean>(false);
  const [demoViewRole, setDemoViewRoleState] = useState<DemoViewRole>(() => getDemoViewRole());
  const [demoSimulatedTeacherId, setDemoSimulatedTeacherIdState] = useState<string | null>(() =>
    isDemoModeActive() && getDemoViewRole() === 'professor' ? getDemoSimulatedTeacherId() : null
  );
  const preDemoSnapshotRef = useRef<{ schoolId: string; academicYear: number } | null>(null);

  // Módulos Consolidados de Navegação (Inicia na Tela Inicial)
  const [activeModule, setActiveModule] = useState<MainModuleType>('inicio');
  const [subTabDiario, setSubTabDiario] = useState<'hub' | 'chamada' | 'portaria' | 'ausencias'>('hub');
  const [subTabBuscaAtiva, setSubTabBuscaAtiva] = useState<'hub' | 'alertas' | 'casos'>('hub');
  const [ocorrenciasSubTab, setOcorrenciasSubTab] = useState<string>('hub');
  const [planningInitialTab, setPlanningInitialTab] = useState<PlanningTabId>('hub');
  const [relatoriosInitialTab, setRelatoriosInitialTab] = useState<string>('hub');
  const [tutoriaInitialStudentId, setTutoriaInitialStudentId] = useState<string | null>(null);
  const [planningDeadlines, setPlanningDeadlines] = useState<PlanningDeadline[]>([]);
  const [planningDocuments, setPlanningDocuments] = useState<PlanningDocument[]>([]);
  const [synthesisSheetsForReminders, setSynthesisSheetsForReminders] = useState<BimesterSynthesisSheet[]>([]);
  const [rawNotifications, setRawNotifications] = useState<SchoolNotification[]>([]);
  const [isNotificationDrawerOpen, setIsNotificationDrawerOpen] = useState(false);
  const [liveToasts, setLiveToasts] = useState<SchoolNotification[]>([]);
  const [remindersVersion, setRemindersVersion] = useState(0);
  const seenNotificationIdsRef = useRef<Set<string>>(new Set());
  const notificationFeedInitializedRef = useRef<boolean>(false);
  const [navHistory, setNavHistory] = useState<
    Array<{
      activeModule: MainModuleType;
      subTabDiario: 'hub' | 'chamada' | 'portaria' | 'ausencias';
      subTabBuscaAtiva: 'hub' | 'alertas' | 'casos';
      ocorrenciasSubTab: string;
    }>
  >([]);

  const [activeTab, setActiveTab] = useState<MainTabType>('attendance');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncVersion, setSyncVersion] = useState(0);
  const lastAutoSyncRef = useRef<number>(0);
  const lastSyncStartRef = useRef<number>(0);
  const [isFirebaseStatusModalOpen, setIsFirebaseStatusModalOpen] = useState(false);
  const [connectionSyncState, setConnectionSyncState] = useState<FirestoreSyncState>(() =>
    getFirestoreSyncState()
  );
  const [isUserManualModalOpen, setIsUserManualModalOpen] = useState(false);
  const [firebaseLoginSyncing, setFirebaseLoginSyncing] = useState(false);
  const [syncNotification, setSyncNotification] = useState<{
    type: 'success' | 'warning' | 'info';
    message: string;
    details?: string;
  } | null>(null);

  // Escolas cadastradas, escola ativa e ano letivo selecionado (2026 vigente por padrão)
  const [schools, setSchools] = useState<SchoolType[]>(() => storageService.getSchools());
  const [currentSchool, setCurrentSchool] = useState<SchoolType>(() => storageService.getActiveSchool());
  const [activeAcademicYear, setActiveAcademicYear] = useState<number>(() => {
    const initialSchool = storageService.getActiveSchool();
    const cycle = getSchoolAcademicCycle(initialSchool);
    storageService.setActiveAcademicYear(cycle.anoVigente);
    return cycle.anoVigente;
  });
  const [isSchoolSelectorOpen, setIsSchoolSelectorOpen] = useState(false);

  // Lista de professores disponíveis exclusivamente na escola de simulação ativa (Demo 2027)
  const demoSimulatedTeachers = useMemo(() => {
    if (!isDemoMode || !isDemoModeActive()) return [];
    return getDemoSimulatedTeachers();
  }, [isDemoMode, syncVersion]);

  const activeDemoSimulatedTeacher = useMemo(() => {
    if (!isDemoMode || !isDemoModeActive() || demoViewRole !== 'professor') return null;
    if (demoSimulatedTeachers.length === 0) return null;
    if (demoSimulatedTeacherId) {
      const matched = demoSimulatedTeachers.find(t => t.id === demoSimulatedTeacherId);
      if (matched) return matched;
    }
    return demoSimulatedTeachers[0];
  }, [isDemoMode, demoViewRole, demoSimulatedTeacherId, demoSimulatedTeachers]);

  const resolveEffectiveSession = useCallback(
    (baseUser: UserSession | null): UserSession | null => {
      if (!baseUser) return null;
      const isMaster =
        baseUser.isMasterAccount === true ||
        baseUser.baseRole === 'super_admin' ||
        baseUser.role === 'super_admin' ||
        baseUser.isUniversal === true;
      if (!isMaster) {
        return {
          ...baseUser,
          schoolId: currentSchool.id,
          schoolName: currentSchool.name,
        };
      }
      if (isDemoMode) {
        if (demoViewRole === 'professor' && activeDemoSimulatedTeacher) {
          return {
            ...baseUser,
            id: activeDemoSimulatedTeacher.id,
            uid: activeDemoSimulatedTeacher.id,
            username: activeDemoSimulatedTeacher.username,
            name: activeDemoSimulatedTeacher.name,
            email: activeDemoSimulatedTeacher.email,
            baseRole: 'super_admin',
            isMasterAccount: true,
            role: 'professor',
            roleLabel: activeDemoSimulatedTeacher.roleLabel,
            isUniversal: false,
            isAeeSpecialist: activeDemoSimulatedTeacher.isAeeSpecialist,
            area: activeDemoSimulatedTeacher.area,
            disciplines: activeDemoSimulatedTeacher.disciplines,
            linkedClassIds: activeDemoSimulatedTeacher.linkedClassIds,
            simulatedMasterName: baseUser.name,
            schoolId: DEMO_SCHOOL_ID,
            schoolName: DEMO_SCHOOL_NAME,
          };
        }
        return {
          ...baseUser,
          baseRole: 'super_admin',
          isMasterAccount: true,
          role: demoViewRole,
          roleLabel: getRoleLabel(demoViewRole),
          isUniversal: false,
          isAeeSpecialist: false,
          area: undefined,
          disciplines: undefined,
          linkedClassIds: undefined,
          simulatedMasterName: baseUser.name,
          schoolId: DEMO_SCHOOL_ID,
          schoolName: DEMO_SCHOOL_NAME,
        };
      }
      const activeRole: MasterOperationalRole = masterActingRole || 'super_admin';
      const actingAsMaster = activeRole === 'super_admin';
      return {
        ...baseUser,
        baseRole: 'super_admin',
        isMasterAccount: true,
        actingAsRole: activeRole,
        role: activeRole,
        roleLabel: getRoleLabel(activeRole),
        isUniversal: actingAsMaster ? true : undefined,
        schoolId: currentSchool.id,
        schoolName: currentSchool.name,
      };
    },
    [
      masterActingRole,
      isDemoMode,
      demoViewRole,
      activeDemoSimulatedTeacher,
      currentSchool.id,
      currentSchool.name,
    ]
  );

  // Sessão efetiva utilizada em toda a interface, permissões, menus e registros:
  // Quando o Master Global seleciona "PAAC", "Direção/Admin" ou "Professor", a interface e os
  // registros assumem integralmente o perfil escolhido na unidade ativa, mantendo isMasterAccount=true.
  const currentUser = useMemo<UserSession | null>(
    () => resolveEffectiveSession(rawUser),
    [rawUser, resolveEffectiveSession]
  );

  // Core data states
  const [schoolInfo, setSchoolInfo] = useState(() => {
    const act = storageService.getActiveSchool();
    return {
      schoolName: act.name,
      lastUpdated: new Date().toISOString(),
      totalStudents: 0,
      totalClasses: 0,
      activeAlertsCount: 0,
      activeCasesCount: 0,
    };
  });

  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string>('9A');
  const [students, setStudents] = useState<Student[]>([]);
  const [alerts, setAlerts] = useState<ParentAlert[]>([]);
  const [interventions, setInterventions] = useState<InterventionCase[]>([]);
  const [buscaAtivaRondaFilter, setBuscaAtivaRondaFilter] = useState<{
    studentIds: string[];
    date: string;
  } | null>(null);
  const [monthlyReport, setMonthlyReport] = useState<MonthlyPedagogicalReport | null>(null);
  const [selectedMonthIndex, setSelectedMonthIndex] = useState<number>(9);

  // Carregamento direto, completo e em tempo real da base de dados do Firebase Firestore (isolado por escola + ano letivo)
  const loadAllFromFirebaseDirectly = useCallback(async (
    isExplicitLogin = false,
    targetSchoolId?: string,
    forceRefresh = false,
    targetAcademicYear?: number
  ): Promise<boolean> => {
    setIsRefreshing(true);
    setManualSyncInProgress(true);
    if (isExplicitLogin) {
      setFirebaseLoginSyncing(true);
    }
    const startedInDemo = isDemoModeActive();
    if (startedInDemo) {
      const store = getDemoStore();
      const demoSchool = store.schools[0];
      const demoYear = targetAcademicYear ?? getActiveAcademicYear();
      storageService.setActiveAcademicYear(demoYear);
      syncSchoolArchivedYears(demoSchool);
      const demoClasses = storageService.getClasses(DEMO_SCHOOL_ID, demoYear);
      const demoStudents = storageService.getStudents(undefined, DEMO_SCHOOL_ID, demoYear);
      const demoAlerts = storageService.getAlerts(DEMO_SCHOOL_ID, demoYear);
      const demoInterventions = storageService.getInterventions(DEMO_SCHOOL_ID, demoYear);
      setSchools([...store.schools]);
      setCurrentSchool(demoSchool);
      setActiveAcademicYear(demoYear);
      setClasses(demoClasses);
      setStudents(demoStudents);
      setAlerts(demoAlerts);
      setInterventions(demoInterventions);
      setSelectedClassId(prev =>
        !prev || !demoClasses.some(c => c.id === prev) ? (demoClasses[0]?.id || '') : prev
      );
      setSchoolInfo({
        schoolName: demoSchool?.name || DEMO_SCHOOL_NAME,
        lastUpdated: new Date().toISOString(),
        totalStudents: demoStudents.length,
        totalClasses: demoClasses.length,
        activeAlertsCount: demoAlerts.length,
        activeCasesCount: demoInterventions.length,
      });
      setSyncVersion(v => v + 1);
      setIsRefreshing(false);
      setManualSyncInProgress(false);
      setFirebaseLoginSyncing(false);
      return true;
    }

    const sId = targetSchoolId || storageService.getActiveSchoolId();
    const year = targetAcademicYear ?? storageService.getActiveAcademicYear();
    storageService.setActiveAcademicYear(year);
    lastSyncStartRef.current = Date.now();
    try {
      const res = await firestoreService.getAllDataDirectly(sId, forceRefresh, (priority) => {
        if (isDemoModeActive()) return;
        if (priority.schools && priority.schools.length > 0) {
          setSchools(priority.schools);
          storageService.setSchools(priority.schools);
          const found = priority.schools.find((s: SchoolType) => s.id === sId);
          if (found) {
            setCurrentSchool(found);
            setSchoolInfo(prev => ({ ...prev, schoolName: found.name }));
          }
        }
        if (Array.isArray(priority.classes) && (year >= 2027 || priority.classes.length > 0)) {
          const strictPriorityClasses = priority.classes.filter((c: any) =>
            matchesAcademicYear(c?.anoLetivo, year)
          );
          setClasses(strictPriorityClasses);
          storageService.setClasses(strictPriorityClasses, sId, year);
          setSelectedClassId(prev =>
            strictPriorityClasses.length === 0
              ? ''
              : !prev || !strictPriorityClasses.some((c: any) => c.id === prev)
              ? strictPriorityClasses[0].id
              : prev
          );
        }
        if (priority.users && priority.users.length > 0) {
          storageService.setUsers(priority.users);
        }
        if (priority.alerts && priority.alerts.length > 0) {
          setAlerts(priority.alerts);
          storageService.setAlerts(priority.alerts, sId, year);
        }
        if (priority.interventions && priority.interventions.length > 0) {
          setInterventions(priority.interventions);
          storageService.setInterventions(priority.interventions, sId, year);
        }
        if (priority.ocorrencias) {
          salvarCacheOcorrencias(priority.ocorrencias, sId);
        }
        if (priority.tablets) {
          salvarCacheTablets(priority.tablets, sId);
        }
        if (isExplicitLogin) {
          setSyncVersion(v => v + 1);
          window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'full', academicYear: year } }));
        }
      }, year);
      if (isDemoModeActive()) return false;
      if (res.success) {
        if (res.schools && res.schools.length > 0) {
          setSchools(res.schools);
          storageService.setSchools(res.schools);
          const found = res.schools.find((s: SchoolType) => s.id === sId);
          if (found) {
            setCurrentSchool(found);
            setSchoolInfo(prev => ({ ...prev, schoolName: found.name }));
          }
        }
        if (Array.isArray(res.classes)) {
          const strictYearClasses = res.classes.filter(c => matchesAcademicYear(c.anoLetivo, year));
          if (year >= 2027 || strictYearClasses.length > 0) {
            setClasses(strictYearClasses);
            storageService.setClasses(strictYearClasses, sId, year);
            setSelectedClassId(prev => {
              if (strictYearClasses.length === 0) return '';
              return !prev || !strictYearClasses.some((c: any) => c.id === prev)
                ? strictYearClasses[0].id
                : prev;
            });
          } else {
            const localClasses = storageService.getClasses(sId, year);
            setClasses(localClasses);
            setSelectedClassId(prev => {
              if (localClasses.length === 0) return '';
              return !prev || !localClasses.some((c: any) => c.id === prev) ? localClasses[0].id : prev;
            });
          }
        }
        if (Array.isArray(res.students)) {
          const strictYearStudents = res.students.filter(s => matchesAcademicYear(s.anoLetivo, year));
          if (year >= 2027) {
            // Para 2027+, a nuvem é fonte única de verdade (inclusive 0 alunos) — nunca herda cache antigo ou de 2026
            setStudents(strictYearStudents);
            storageService.setStudents(strictYearStudents, sId, year);
          } else {
            const stList =
              strictYearStudents.length > 0
                ? strictYearStudents
                : storageService.getStudents(undefined, sId, year);
            setStudents(stList);
            if (strictYearStudents.length > 0) {
              storageService.setStudents(strictYearStudents, sId, year);
            }
          }
        }
        if (res.users && res.users.length > 0) {
          storageService.setUsers(res.users);
        }
        if (res.alerts && res.alerts.length > 0) {
          setAlerts(res.alerts);
          storageService.setAlerts(res.alerts, sId, year);
        } else {
          setAlerts(year >= 2027 ? [] : storageService.getAlerts(sId, year));
        }
        if (Array.isArray(res.attendance)) {
          storageService.setAttendanceRecords(deduplicateAttendanceRecords(res.attendance), sId, year);
        }
        if (res.interventions && res.interventions.length > 0) {
          setInterventions(res.interventions);
          storageService.setInterventions(res.interventions, sId, year);
        } else {
          setInterventions(year >= 2027 ? [] : storageService.getInterventions(sId, year));
        }
        if (res.gate && res.gate.length > 0) {
          const localGate = storageService.getGateRecords(undefined, undefined, sId, year);
          const cloudIds = new Set(res.gate.map(g => g.id));
          const mergedGate = [...res.gate, ...localGate.filter(g => !cloudIds.has(g.id))];
          storageService.setGateRecords(mergedGate, sId, year);
        }
        if (res.ocorrencias) {
          salvarCacheOcorrencias(res.ocorrencias, sId);
        }
        if (res.tablets) {
          salvarCacheTablets(res.tablets, sId);
        }
        if (res.calendar) {
          storageService.setSchoolCalendar(res.calendar, sId, year);
        }
        if (res.teacherSchedules && res.teacherSchedules.length > 0) {
          storageService.setTeacherSchedules(res.teacherSchedules, sId, year);
        }
        if (res.timetableWorkspace) {
          storageService.setTimetableWorkspace(res.timetableWorkspace, sId, year);
        }

        setSchoolInfo(prev => ({
          ...prev,
          totalStudents: Array.isArray(res.students) ? res.students.filter(s => matchesAcademicYear(s.anoLetivo, year)).length : prev.totalStudents,
          totalClasses: Array.isArray(res.classes) ? res.classes.filter(c => matchesAcademicYear(c.anoLetivo, year)).length : prev.totalClasses,
          lastUpdated: new Date().toISOString()
        }));

        lastAutoSyncRef.current = Date.now();
        setSyncVersion(v => v + 1);
        window.dispatchEvent(
          new CustomEvent('sigaescola-data-synced', {
            detail: { scope: 'full', forceServer: forceRefresh },
          })
        );

        if (isExplicitLogin) {
          setSyncNotification({
            type: 'success',
            message: 'Base de dados do Firebase carregada diretamente com sucesso!',
            details: `${res.classes?.length || 0} turmas, ${res.students?.length || 0} estudantes e registros de ocorrências/tablets sincronizados em tempo real (${res.latencyMs}ms).`
          });
          setTimeout(() => setSyncNotification(null), 7000);
        }
        return true;
      } else if (res.quotaExceeded) {
        setSyncNotification({
          type: 'warning',
          message: 'Cota diária gratuita do Firebase Firestore atingida',
          details: 'O Google Cloud bloqueou temporariamente leituras/gravações na nuvem hoje (limite diário gratuito). Clique no botão Firebase no topo para ver o link de upgrade ou aguarde a renovação automática amanhã.'
        });
        setTimeout(() => setSyncNotification(null), 12000);
        return false;
      }
    } catch (err) {
      console.warn('Erro ao carregar dados diretamente do Firebase:', err);
      const localClasses = storageService.getClasses(sId);
      const localStudents = storageService.getStudents(undefined, sId);
      setClasses(localClasses);
      setStudents(localStudents);
      setAlerts(storageService.getAlerts(sId));
      setInterventions(storageService.getInterventions(sId));
      setSelectedClassId(localClasses.length > 0 ? localClasses[0].id : '');
      if (isExplicitLogin) {
        setSyncNotification({
          type: 'warning',
          message: 'Operando com cache seguro local e restabelecendo conexão Firebase...',
          details: 'Seus dados continuam preservados e serão sincronizados automaticamente.'
        });
        setTimeout(() => setSyncNotification(null), 6000);
      }
    } finally {
      setIsRefreshing(false);
      setManualSyncInProgress(false);
      setFirebaseLoginSyncing(false);
    }
    return false;
  }, []);

  const handleSyncData = async () => {
    setIsSyncing(true);
    setSyncMessage('Carregando do Firebase...');
    try {
      const ok = await loadAllFromFirebaseDirectly(true, undefined, true);
      if (ok) {
        setSyncMessage('Firebase sincronizado!');
      } else if (firestoreService.isQuotaCurrentlyExceeded()) {
        setSyncMessage('Cota diária do Firebase atingida.');
      } else {
        setSyncMessage('Conectado à base local.');
      }
    } catch (error) {
      console.error('Erro na sincronização:', error);
      setSyncMessage('Erro ao sincronizar. Tente novamente.');
    } finally {
      setIsSyncing(false);
      setTimeout(() => setSyncMessage(null), 5000);
    }
  };

  // Backup de Segurança Offline: exporta todo o estado atual do storageService local, ocorrências e equipamentos em JSON
  const handleExportOfflineBackup = useCallback(() => {
    if (!currentUser) return;
    const isAuthorized =
      currentUser.role === 'admin' ||
      currentUser.role === 'admin_escola' ||
      currentUser.role === 'super_admin' ||
      currentUser.role === 'gestao_paac' ||
      currentUser.isUniversal === true;

    if (!isAuthorized) {
      setRoleRestrictionNotice('Apenas perfis de Administração e Gestão podem exportar o Backup de Segurança Offline.');
      return;
    }

    try {
      const sId = currentSchool?.id || storageService.getActiveSchoolId();
      const schoolsData = storageService.getSchools();
      const activeSchoolData = storageService.getActiveSchool(sId);
      const classesData = storageService.getClasses(sId, activeAcademicYear);
      const studentsData = storageService.getStudents(undefined, sId, activeAcademicYear);
      const usersData = storageService.getUsers(sId, activeAcademicYear);
      const attendanceData = storageService.getAttendanceRecords(undefined, undefined, sId, activeAcademicYear);
      const alertsData = storageService.getAlerts(sId, activeAcademicYear);
      const interventionsData = storageService.getInterventions(sId, activeAcademicYear);
      const gateData = storageService.getGateRecords(undefined, undefined, sId, activeAcademicYear);
      const calendarData = storageService.getSchoolCalendar(sId, activeAcademicYear);
      const teacherSchedulesData = storageService.getTeacherSchedules(sId, activeAcademicYear);
      const timetableData = storageService.getTimetableWorkspace(sId, activeAcademicYear);
      const rawOcorrenciasData = lerCacheOcorrencias(sId);
      const ocorrenciasData = rawOcorrenciasData
        ? {
            ...rawOcorrenciasData,
            registros: Array.isArray(rawOcorrenciasData.registros)
              ? rawOcorrenciasData.registros.filter((r: any) =>
                  matchesAcademicYear(r?.anoLetivo, activeAcademicYear)
                )
              : [],
          }
        : rawOcorrenciasData;
      const rawTabletsData = lerCacheTablets(sId);
      const tabletsData = rawTabletsData
        ? {
            ...rawTabletsData,
            agendamentos: Array.isArray(rawTabletsData.agendamentos)
              ? rawTabletsData.agendamentos.filter((a: any) =>
                  matchesAcademicYear(
                    a?.anoLetivo ??
                      (typeof a?.data === 'string' && /^\d{4}/.test(a.data)
                        ? Number(a.data.slice(0, 4))
                        : undefined),
                    activeAcademicYear
                  )
                )
              : [],
          }
        : rawTabletsData;

      // Módulos recentes isolados por schoolId e anoLetivo ativo (respeitando LGPD em PAEE)
      const tutoriaRegistros = tutoriaFirestoreService.getCachedRegistros(sId, activeAcademicYear);
      const tutoriaVagas = tutoriaFirestoreService.getCachedVagas(sId, activeAcademicYear);
      const tutoriaEscolhas = tutoriaFirestoreService.getCachedEscolhas(sId, activeAcademicYear);
      const tutoriaCiclo = tutoriaFirestoreService.getCachedCiclo(sId, activeAcademicYear);

      const allowConfidentialPaee = canManageEducacaoEspecial(currentUser);
      const educacaoEspecialPlanos = educacaoEspecialFirestoreService.getCachedPlanos(
        sId,
        activeAcademicYear,
        allowConfidentialPaee
      );
      const educacaoEspecialAtendimentos = educacaoEspecialFirestoreService.getCachedAtendimentos(
        sId,
        activeAcademicYear
      );

      const planejamentoPrazos = planningFirestoreService
        .getCachedDeadlines(sId)
        .filter(item => matchesAcademicYear(item.anoLetivo, activeAcademicYear));
      const planejamentoDocumentos = planningFirestoreService
        .getCachedDocuments(sId)
        .filter(item => matchesAcademicYear(item.anoLetivo, activeAcademicYear));
      const curriculoPriorizado = planningFirestoreService
        .getCachedCurricula(sId)
        .filter(item => matchesAcademicYear(item.anoLetivo, activeAcademicYear));

      const agendaDocente = planningFirestoreService
        .getCachedAgenda(sId)
        .filter(item => matchesAcademicYear(item.anoLetivo, activeAcademicYear));

      const sinteseBimestral = sinteseFirestoreService
        .getCachedSheets(sId)
        .filter(item => matchesAcademicYear(item.anoLetivo, activeAcademicYear));

      const ocorrenciasCount = Array.isArray(ocorrenciasData?.registros) ? ocorrenciasData.registros.length : 0;
      const tabletsCount = Array.isArray(tabletsData?.agendamentos) ? tabletsData.agendamentos.length : 0;
      const equipamentosCount = Array.isArray(tabletsData?.equipamentos) ? tabletsData.equipamentos.length : 0;

      const now = new Date();
      const dateStamp = getLocalTodayStr();
      const timeStamp = `${String(now.getHours()).padStart(2, '0')}h${String(now.getMinutes()).padStart(2, '0')}`;

      const backupPayload = {
        backupVersion: '2.0',
        app: 'EduScope 360',
        exportedAt: now.toISOString(),
        exportedAtLocal: now.toLocaleString('pt-BR'),
        exportedBy: {
          id: currentUser.id,
          name: currentUser.name,
          role: currentUser.role,
          roleLabel: currentUser.roleLabel,
        },
        schoolId: sId,
        schoolName: activeSchoolData?.name || currentSchool?.name || sId,
        anoLetivo: activeAcademicYear,
        summary: {
          classes: classesData.length,
          students: studentsData.length,
          users: usersData.length,
          attendanceRecords: attendanceData.length,
          alerts: alertsData.length,
          interventions: interventionsData.length,
          gateRecords: gateData.length,
          ocorrencias: ocorrenciasCount,
          agendamentosEquipamentos: tabletsCount,
          equipamentosCadastrados: equipamentosCount,
          teacherSchedules: teacherSchedulesData.length,
          tutoriaRegistros: tutoriaRegistros.length,
          tutoriaVagas: tutoriaVagas.length,
          tutoriaEscolhas: tutoriaEscolhas.length,
          educacaoEspecialPlanos: educacaoEspecialPlanos.length,
          educacaoEspecialAtendimentos: educacaoEspecialAtendimentos.length,
          planejamentoPrazos: planejamentoPrazos.length,
          planejamentoDocumentos: planejamentoDocumentos.length,
          curriculoPriorizado: curriculoPriorizado.length,
          agendaDocente: agendaDocente.length,
          sinteseBimestral: sinteseBimestral.length,
        },
        data: {
          schools: schoolsData,
          activeSchool: activeSchoolData,
          classes: classesData,
          students: studentsData,
          users: usersData,
          attendanceRecords: attendanceData,
          alerts: alertsData,
          interventions: interventionsData,
          gateRecords: gateData,
          schoolCalendar: calendarData,
          teacherSchedules: teacherSchedulesData,
          timetableWorkspace: timetableData,
          ocorrencias: ocorrenciasData,
          tablets: tabletsData,
          tutoria: {
            ciclo: tutoriaCiclo,
            vagas: tutoriaVagas,
            escolhas: tutoriaEscolhas,
            registros: tutoriaRegistros,
          },
          educacaoEspecial: {
            planos: educacaoEspecialPlanos,
            atendimentos: educacaoEspecialAtendimentos,
          },
          planejamentoPedagogico: {
            prazos: planejamentoPrazos,
            documentos: planejamentoDocumentos,
            curriculoPriorizado,
          },
          agendaDocente,
          sinteseBimestral,
        },
      };

      const safeSchoolSlug = (activeSchoolData?.id || sId || 'escola')
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-');
      const fileName = `backup-eduscope360-${safeSchoolSlug}-${activeAcademicYear}-${dateStamp}_${timeStamp}.json`;

      const jsonStr = JSON.stringify(backupPayload, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      setSyncNotification({
        type: 'success',
        message: 'Backup de Segurança Offline baixado com sucesso!',
        details: `Arquivo ${fileName} salvo com ${classesData.length} turmas, ${studentsData.length} estudantes, ${interventionsData.length} intervenções, ${ocorrenciasCount} ocorrências, ${tutoriaRegistros.length} registros de tutoria, ${educacaoEspecialPlanos.length} planos PAEE, ${planejamentoDocumentos.length} planejamentos, ${agendaDocente.length} registros de agenda e ${sinteseBimestral.length} sínteses bimestrais.`
      });
      setTimeout(() => setSyncNotification(null), 9000);
    } catch (error: any) {
      console.error('Erro ao gerar Backup de Segurança Offline:', error);
      setSyncNotification({
        type: 'warning',
        message: 'Não foi possível gerar o arquivo de Backup Offline.',
        details: error?.message || 'Tente novamente em instantes.'
      });
      setTimeout(() => setSyncNotification(null), 7000);
    }
  }, [currentUser, currentSchool, activeAcademicYear]);

  // Usuários com perfil de Professor jamais têm acesso a telefones de responsáveis (LGPD escolar)
  // Podem apenas visualizar o status de frequência, turma, ausências e justificativas
  const visibleStudents = useMemo(() => {
    if (currentUser?.role === 'professor') {
      return students.map(s => ({
        ...s,
        guardianPhone: '',
      }));
    }
    return students;
  }, [students, currentUser?.role]);

  // Apenas estudantes com matrícula ativa (exclui transferidos e concluintes das chamadas e métricas ativas)
  const activeStudents = useMemo(
    () => students.filter(s => s.status !== 'transferido' && s.status !== 'concluinte'),
    [students]
  );

  const visibleActiveStudents = useMemo(
    () => visibleStudents.filter(s => s.status !== 'transferido' && s.status !== 'concluinte'),
    [visibleStudents]
  );

  const criticalStudentsTotal = useMemo(
    () => activeStudents.filter(s => s.riskLevel === 'critico').length,
    [activeStudents]
  );

  // Modals state
  const [selectedStudentDetailId, setSelectedStudentDetailId] = useState<string | null>(null);
  const [isNewAlertModalOpen, setIsNewAlertModalOpen] = useState(false);
  const [isRegistrationModalOpen, setIsRegistrationModalOpen] = useState(false);
  const [isWhatsAppModalOpen, setIsWhatsAppModalOpen] = useState(false);
  const [isSeducReportModalOpen, setIsSeducReportModalOpen] = useState(false);
  const [isResetConfirmOpen, setIsResetConfirmOpen] = useState(false);
  const [isWipeAllConfirmOpen, setIsWipeAllConfirmOpen] = useState(false);
  const [wipeConfirmText, setWipeConfirmText] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [roleRestrictionNotice, setRoleRestrictionNotice] = useState<string | null>(null);
  const [preSelectedStudentForAlert, setPreSelectedStudentForAlert] = useState<Student | null>(null);
  const [automatedAlertsTriggered, setAutomatedAlertsTriggered] = useState<ParentAlert[]>([]);
  const [gradeCalendarioInitialTab, setGradeCalendarioInitialTab] = useState<ActiveTimetableTab | undefined>(undefined);
  const [systemManagerInitialTab, setSystemManagerInitialTab] = useState<SystemConfigSubTab | undefined>(undefined);
  const [timetableSyncVersion, setTimetableSyncVersion] = useState(0);
  const [dismissedSubBannerSig, setDismissedSubBannerSig] = useState('');
  const [isAcknowledgingBannerSub, setIsAcknowledgingBannerSub] = useState(false);
  const [moduleHubResetTick, setModuleHubResetTick] = useState(0);

  // Modal de Restauração de Backup JSON para o Firebase Cloud
  const [isRestoreBackupModalOpen, setIsRestoreBackupModalOpen] = useState(false);
  const [restoreExplicitConfirmed, setRestoreExplicitConfirmed] = useState(false);
  const [restoreDraft, setRestoreDraft] = useState<{
    ocorrencias: any | null;
    tablets: any | null;
    ocorrenciasSource?: string;
    tabletsSource?: string;
  }>({ ocorrencias: null, tablets: null });
  const [restorePasteText, setRestorePasteText] = useState('');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);

  const parseMaybeJson = (val: any): any => {
    if (!val) return null;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) return null;
      try {
        return JSON.parse(trimmed);
      } catch {
        return null;
      }
    }
    return typeof val === 'object' ? val : null;
  };

  const extractLatestDateLabel = (items: any[] | undefined, fields: string[]): string => {
    if (!Array.isArray(items) || items.length === 0) return 'Sem data';
    let maxIso = '';
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      for (const f of fields) {
        const raw = String(item[f] || '').trim();
        if (!raw) continue;
        // Normaliza YYYY-MM-DD ou ISO timestamp ou DD/MM/YYYY
        let iso = '';
        if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
          iso = raw.slice(0, 10);
        } else if (/^\d{2}\/\d{2}\/\d{4}/.test(raw)) {
          const [dd, mm, yyyy] = raw.slice(0, 10).split('/');
          iso = `${yyyy}-${mm}-${dd}`;
        }
        if (iso && iso > maxIso) maxIso = iso;
      }
    }
    if (!maxIso) return 'Sem data';
    const [y, m, d] = maxIso.split('-');
    return `${d}/${m}/${y}`;
  };

  const ingestRestoreJson = (rawText: string, sourceLabel: string) => {
    setRestoreError(null);
    const parsed = parseMaybeJson(rawText);
    if (!parsed || typeof parsed !== 'object') {
      setRestoreError('O conteúdo informado não é um JSON válido. Verifique se copiou todo o texto (começando com "{" e terminando com "}").');
      return false;
    }

    let foundOcorrencias: any = null;
    let foundTablets: any = null;

    // Formato 1: Backup Offline completo ({ backupVersion, data: { ocorrencias, tablets } })
    const rootData = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;

    // Verifica chaves explícitas (resgate_sigaescola.json, backup-sigaescola-*.json ou export do localStorage)
    const candOc = parseMaybeJson(
      rootData.ocorrencias ??
      rootData.CACHE_OCORRENCIAS_APP ??
      parsed.ocorrencias ??
      parsed.CACHE_OCORRENCIAS_APP
    );
    const candTab = parseMaybeJson(
      rootData.tablets ??
      rootData.CACHE_TABLET_APP ??
      parsed.tablets ??
      parsed.CACHE_TABLET_APP
    );

    if (candOc && Array.isArray(candOc.registros)) {
      foundOcorrencias = candOc;
    }
    if (candTab && Array.isArray(candTab.agendamentos)) {
      foundTablets = candTab;
    }

    // Formato 2: Objeto direto de Ocorrências ({ registros: [...] })
    if (!foundOcorrencias && Array.isArray(parsed.registros)) {
      foundOcorrencias = parsed;
    }

    // Formato 3: Objeto direto de Tablets/Equipamentos ({ agendamentos: [...] })
    if (!foundTablets && Array.isArray(parsed.agendamentos)) {
      foundTablets = parsed;
    }

    if (!foundOcorrencias && !foundTablets) {
      setRestoreError('Nenhum dado de Ocorrências ("registros") ou Agendamentos de Equipamentos ("agendamentos") foi encontrado nesse JSON.');
      return false;
    }

    setRestoreDraft(prev => ({
      ocorrencias: foundOcorrencias ?? prev.ocorrencias,
      tablets: foundTablets ?? prev.tablets,
      ocorrenciasSource: foundOcorrencias ? sourceLabel : prev.ocorrenciasSource,
      tabletsSource: foundTablets ? sourceLabel : prev.tabletsSource,
    }));
    return true;
  };

  const handleRestoreFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    Array.from(files).forEach((file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        const text = typeof reader.result === 'string' ? reader.result : '';
        ingestRestoreJson(text, file.name);
      };
      reader.onerror = () => {
        setRestoreError(`Não foi possível ler o arquivo "${file.name}".`);
      };
      reader.readAsText(file, 'utf-8');
    });
    e.target.value = '';
  };

  const handleOpenRestoreBackupModal = () => {
    if (!currentUser) return;
    const isAuthorized =
      currentUser.role === 'admin' ||
      currentUser.role === 'admin_escola' ||
      currentUser.role === 'super_admin' ||
      currentUser.role === 'gestao_paac' ||
      currentUser.isUniversal === true;

    if (!isAuthorized) {
      setRoleRestrictionNotice('Apenas perfis de Administração e Gestão podem restaurar backups na nuvem.');
      return;
    }
    setRestoreError(null);
    setRestoreExplicitConfirmed(false);
    setIsRestoreBackupModalOpen(true);
  };

  const handleConfirmRestoreBackup = async () => {
    if (!restoreDraft.ocorrencias && !restoreDraft.tablets) {
      setRestoreError('Carregue um arquivo JSON ou cole os dados antes de confirmar a restauração.');
      return;
    }

    setIsRestoringBackup(true);
    setRestoreError(null);

    try {
      const sId = currentSchool?.id || storageService.getActiveSchoolId();
      firestoreService.clearReadCache();

      const restoredParts: string[] = [];

      if (restoreDraft.ocorrencias) {
        const payloadOc = {
          ...restoreDraft.ocorrencias,
          anoLetivo: activeAcademicYear,
          registros: Array.isArray(restoreDraft.ocorrencias.registros) ? restoreDraft.ocorrencias.registros : [],
        };
        await firestoreService.saveOcorrencias(payloadOc, sId, activeAcademicYear);
        salvarCacheOcorrencias(payloadOc, sId, activeAcademicYear);
        const latestOc = extractLatestDateLabel(payloadOc.registros, ['data', 'criadoEm', 'updatedAt', 'timestamp']);
        restoredParts.push(`${payloadOc.registros.length} ocorrências (até ${latestOc})`);
      }

      if (restoreDraft.tablets) {
        const payloadTab = {
          ...restoreDraft.tablets,
          anoLetivo: activeAcademicYear,
          agendamentos: Array.isArray(restoreDraft.tablets.agendamentos) ? restoreDraft.tablets.agendamentos : [],
          equipamentos: Array.isArray(restoreDraft.tablets.equipamentos) ? restoreDraft.tablets.equipamentos : [],
        };
        await firestoreService.saveTablets(payloadTab, sId, activeAcademicYear);
        salvarCacheTablets(payloadTab, sId, activeAcademicYear);
        const latestTab = extractLatestDateLabel(payloadTab.agendamentos, ['data', 'criadoEm', 'updatedAt']);
        restoredParts.push(`${payloadTab.agendamentos.length} agendamentos de equipamentos (até ${latestTab})`);
      }

      void registrarAuditoria(
        'RESTAUROU_BACKUP_JSON',
        'painel_master',
        `${sId}_${activeAcademicYear}`,
        `Restauração de backup legado confirmada por ${currentUser?.name || 'Operador'} para escola ${sId} (Ano ${activeAcademicYear}): ${restoredParts.join(' e ')}.`,
        { schoolId: sId, userRole: currentUser?.role, operatorName: currentUser?.name }
      );

      await fetchData();
      setSyncVersion(v => v + 1);
      window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'full' } }));

      setIsRestoreBackupModalOpen(false);
      setRestoreExplicitConfirmed(false);
      setRestoreDraft({ ocorrencias: null, tablets: null });
      setRestorePasteText('');
      setSyncNotification({
        type: 'success',
        message: 'Backup restaurado com sucesso no Firebase Cloud!',
        details: `Dados gravados definitivamente na nuvem (Ano ${activeAcademicYear}) e sincronizados localmente: ${restoredParts.join(' e ')}. Todos os computadores da escola já podem acessar os registros restaurados.`
      });
      setTimeout(() => setSyncNotification(null), 12000);
    } catch (error: any) {
      console.error('Erro ao restaurar backup no Firebase:', error);
      setRestoreError(
        `Falha ao gravar no Firebase: ${error?.message || 'verifique sua conexão e tente novamente.'}`
      );
    } finally {
      setIsRestoringBackup(false);
    }
  };

  // AI plan state
  const [isGeneratingAI, setIsGeneratingAI] = useState(false);
  const [aiPlanResult, setAiPlanResult] = useState<{ caseId: string; plan: any } | null>(null);
  const [aiQuotaStatus, setAiQuotaStatus] = useState<any>(null);

  // Fetch AI daily quota status
  const fetchQuotaStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/ai/quota-status');
      if (res.ok) {
        const data = await res.json();
        setAiQuotaStatus(data);
      }
    } catch {
      // Ignora erro silencioso se offline
    }
  }, []);

  // Atualiza estado da interface imediatamente a partir do armazenamento sincronizado local,
  // evitando varreduras completas repetidas de 8 coleções no Firestore a cada cadastro ou edição.
  // Para forçar recarga completa da nuvem, utiliza-se loadAllFromFirebaseDirectly(..., true).
  const fetchData = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const sId = storageService.getActiveSchoolId();
      const localClasses = storageService.getClasses(sId);
      const localStudents = storageService.getStudents(undefined, sId);
      const localAlerts = storageService.getAlerts(sId);
      const localInterventions = storageService.getInterventions(sId);

      setSchools(storageService.getSchools());
      setCurrentSchool(storageService.getActiveSchool(sId));
      setClasses(localClasses);
      setStudents(localStudents);
      setAlerts(localAlerts);
      setInterventions(localInterventions);
      setSchoolInfo(storageService.getSchoolInfo(sId));
      setMonthlyReport(storageService.getMonthlyReport(selectedMonthIndex));
      setSelectedClassId(prev => {
        if (localClasses.length === 0) return '';
        return !prev || !localClasses.some(c => c.id === prev) ? localClasses[0].id : prev;
      });
    } finally {
      fetchQuotaStatus();
      setIsRefreshing(false);
    }
  }, [selectedMonthIndex, fetchQuotaStatus]);

  // Monitora autenticação Google (Firebase Auth) e limpa cache de leitura na transição de sessão
  useEffect(() => {
    const unsubscribe = subscribeToAuthChanges((fbUser) => {
      firestoreService.clearReadCache();
      setFirebaseUser(fbUser);
      setAuthReady(true);
      if (!fbUser) {
        setRawUser(null);
        setMasterActingRole('super_admin');
      }
    });
    return () => unsubscribe();
  }, []);

  // Carrega cache local imediato (limpando eventuais alunos clonados de 2027) e sincroniza integralmente com o Firebase
  useEffect(() => {
    storageService.purgeAutoClonedStudents2027FromLocalCache();
    const sId = storageService.getActiveSchoolId();
    const currentYear = storageService.getActiveAcademicYear();
    const localClasses = storageService.getClasses(sId, currentYear);
    const localStudents = storageService.getStudents(undefined, sId, currentYear);
    setClasses(localClasses);
    setStudents(localStudents);
    setAlerts(storageService.getAlerts(sId, currentYear));
    setInterventions(storageService.getInterventions(sId, currentYear));
    setSchoolInfo(storageService.getSchoolInfo(sId));
    setMonthlyReport(storageService.getMonthlyReport(selectedMonthIndex));
    setSelectedClassId(prev => {
      if (localClasses.length === 0) return '';
      return !prev || !localClasses.some(c => c.id === prev) ? localClasses[0].id : prev;
    });

    // Só consulta /schools, /classes, /users e /system_data após a sessão e o vínculo /users/{uid} estarem concluídos
    if (!isFirebaseVerified || !rawUser || isDemoMode || isDemoModeActive()) return;

    validateFirestoreStartupConnection();
    // Se handleLoginSuccess acabou de disparar uma carga explícita nos últimos 3s, evita duplicidade
    if (Date.now() - lastSyncStartRef.current < 3000) return;

    loadAllFromFirebaseDirectly(false, rawUser.schoolId || sId, true, currentYear).then((loaded) => {
      if (!loaded) {
        fetchQuotaStatus();
      }
    });
  }, [isFirebaseVerified, rawUser?.id, rawUser?.schoolId, isDemoMode, loadAllFromFirebaseDirectly, fetchQuotaStatus]);

  // Sincronização automática entre múltiplos computadores (ao voltar à aba, reconectar e periodicamente a cada 5 min)
  useEffect(() => {
    if (!isFirebaseVerified || !rawUser || isDemoMode || isDemoModeActive()) return;
    const AUTO_SYNC_MIN_INTERVAL_MS = 180 * 1000;
    const PERIODIC_SYNC_INTERVAL_MS = 300 * 1000;

    const triggerBackgroundSyncIfStale = () => {
      if (isDemoModeActive()) return;
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      const elapsed = Date.now() - lastAutoSyncRef.current;
      if (elapsed < AUTO_SYNC_MIN_INTERVAL_MS) return;
      lastAutoSyncRef.current = Date.now();
      loadAllFromFirebaseDirectly(false, rawUser.schoolId || undefined, true);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerBackgroundSyncIfStale();
      }
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        lastAutoSyncRef.current = 0;
        triggerBackgroundSyncIfStale();
      }
    };

    const handleOnline = () => {
      lastAutoSyncRef.current = 0;
      triggerBackgroundSyncIfStale();
    };

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        triggerBackgroundSyncIfStale();
      }
    }, PERIODIC_SYNC_INTERVAL_MS);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleOnline);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleOnline);
    };
  }, [isFirebaseVerified, rawUser?.id, rawUser?.schoolId, isDemoMode, loadAllFromFirebaseDirectly]);

  // Monitora o estado de conexão (Online / Modo Offline / Sincronizando pendências) do Firestore
  useEffect(() => {
    return subscribeFirestoreSyncStatus(setConnectionSyncState);
  }, []);

  // Escuta em tempo real (onSnapshot) EXCLUSIVA do Controle de Portaria do dia atual
  // Mantém a portaria instantânea entre dispositivos com custo mínimo (somente registros de hoje)
  useEffect(() => {
    if (!isFirebaseVerified || !currentUser || currentUser.isUniversal || currentUser.role === 'super_admin') {
      return;
    }
    const targetSchoolId = currentSchool?.id || storageService.getActiveSchoolId();
    if (!targetSchoolId) return;

    const todayStr = getLocalTodayStr();
    let gateTimer: number | null = null;
    let lastGateSignature = '';

    const unsubscribe = firestoreService.subscribeTodayGateRecords(targetSchoolId, todayStr, (todayCloudRecords) => {
      const nextSig = todayCloudRecords
        .map(r => `${r.id}|${r.date}|${r.time}|${r.type}|${r.reason || ''}`)
        .join(';;');
      if (nextSig === lastGateSignature) return;
      lastGateSignature = nextSig;

      if (gateTimer !== null) {
        window.clearTimeout(gateTimer);
      }
      gateTimer = window.setTimeout(() => {
        gateTimer = null;
        if (isDemoModeActive() && targetSchoolId !== DEMO_SCHOOL_ID) return;
        const localAll = storageService.getGateRecords(undefined, undefined, targetSchoolId);
        // Preserva registros históricos de outros dias e substitui os do dia atual pela fotografia em tempo real
        const otherDays = localAll.filter(r => r.date !== todayStr);
        const merged = [...todayCloudRecords, ...otherDays];
        storageService.setGateRecords(merged, targetSchoolId);
        setSyncVersion(v => v + 1);
        window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'gate', academicYear: activeAcademicYear } }));
      }, 200);
    }, activeAcademicYear);

    return () => {
      if (gateTimer !== null) {
        window.clearTimeout(gateTimer);
      }
      unsubscribe();
    };
  }, [isFirebaseVerified, isDemoMode, currentUser?.id, currentUser?.isUniversal, currentUser?.role, currentSchool?.id, activeAcademicYear]);

  // Escuta em tempo real (onSnapshot) da Grade Horária / Substituições da escola ativa
  // Garante que professores escalados recebam notificações instantâneas e roteiros de atividade
  useEffect(() => {
    if (!isFirebaseVerified || !currentUser || currentUser.isUniversal || currentUser.role === 'super_admin') {
      return;
    }
    const targetSchoolId = isDemoMode ? DEMO_SCHOOL_ID : (currentSchool?.id || storageService.getActiveSchoolId());
    if (!targetSchoolId) return;

    let timetableTimer: number | null = null;
    let isDispatchingLocal = false;
    let lastUpdatedAt = storageService.getTimetableWorkspace(targetSchoolId).updatedAt || '';
    const unsubscribe = firestoreService.subscribeTimetableWorkspace(targetSchoolId, (cloudWs) => {
      if (!cloudWs) return;
      if (isDemoModeActive() && targetSchoolId !== DEMO_SCHOOL_ID) return;
      const incomingStamp = `${cloudWs.updatedAt || ''}:${(cloudWs.substitutions || []).length}:${(cloudWs.substitutionPlans || []).length}`;
      if (incomingStamp === lastUpdatedAt) return;
      lastUpdatedAt = incomingStamp;

      if (timetableTimer !== null) {
        window.clearTimeout(timetableTimer);
      }
      timetableTimer = window.setTimeout(() => {
        timetableTimer = null;
        if (isDemoModeActive() && targetSchoolId !== DEMO_SCHOOL_ID) return;
        storageService.setTimetableWorkspace(cloudWs, targetSchoolId);
        setTimetableSyncVersion(v => v + 1);
        isDispatchingLocal = true;
        try {
          window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'timetable', academicYear: activeAcademicYear } }));
        } finally {
          isDispatchingLocal = false;
        }
      }, 250);
    }, activeAcademicYear);

    const handleLocalTimetableEvent = (ev: Event) => {
      if (isDispatchingLocal) return;
      const scope = (ev as CustomEvent)?.detail?.scope;
      if (scope === 'timetable' || scope === 'full') {
        setTimetableSyncVersion(v => v + 1);
      }
    };
    window.addEventListener('sigaescola-data-synced', handleLocalTimetableEvent);

    return () => {
      if (timetableTimer !== null) {
        window.clearTimeout(timetableTimer);
      }
      unsubscribe();
      window.removeEventListener('sigaescola-data-synced', handleLocalTimetableEvent);
    };
  }, [isFirebaseVerified, isDemoMode, currentUser?.id, currentUser?.isUniversal, currentUser?.role, currentSchool?.id, activeAcademicYear]);

  // Recalcula o relatório mensal localmente quando o mês selecionado muda
  useEffect(() => {
    setMonthlyReport(storageService.getMonthlyReport(selectedMonthIndex));
  }, [selectedMonthIndex, activeAcademicYear]);

  // Troca de Escola Ativa no Sistema (Multi-Tenant) — sempre inicia no Ano Vigente da unidade (2026 por padrão)
  const handleSwitchSchool = async (schoolId: string) => {
    try {
      storageService.setActiveSchoolId(schoolId);
      const active = storageService.getActiveSchool();
      const cycle = getSchoolAcademicCycle(active);
      storageService.setActiveAcademicYear(cycle.anoVigente);
      setActiveAcademicYear(cycle.anoVigente);
      setCurrentSchool(active);
      setSchoolInfo(prev => ({
        ...prev,
        schoolName: active.name,
      }));
      if (rawUser) {
        setRawUser(prev => prev ? { ...prev, schoolId: active.id, schoolName: active.name } : null);
      }
      firestoreService.clearReadCache();
      await loadAllFromFirebaseDirectly(false, schoolId, true, cycle.anoVigente);
    } catch (err: any) {
      console.error('Erro ao alternar unidade escolar:', err);
      setSyncNotification({
        type: 'warning',
        message: 'Não foi possível sincronizar completamente a unidade selecionada.',
        details: err?.message || 'Verifique sua conexão com a internet e tente sincronizar novamente.',
      });
      setTimeout(() => setSyncNotification(null), 8000);
    }
  };

  // Alternância rápida de Papel Operacional para o Master Global (Master Global | PAAC | Direção/Admin | Professor)
  const handleChangeMasterActingRole = (nextRole: MasterOperationalRole) => {
    if (!rawUser) return;
    const isMaster =
      rawUser.isMasterAccount === true ||
      rawUser.baseRole === 'super_admin' ||
      rawUser.role === 'super_admin' ||
      rawUser.isUniversal === true;
    if (!isMaster || nextRole === masterActingRole) return;

    setMasterActingRole(nextRole);
    setDismissedSubBannerSig('');
    setActiveTab(nextRole === 'professor' ? 'teacher_absence' : 'attendance');

    if (nextRole === 'super_admin') {
      setActiveModule('system_manager');
      setSubTabDiario('hub');
      setSubTabBuscaAtiva('hub');
      setOcorrenciasSubTab('hub');
      setNavHistory([]);
    } else {
      const restrictedForProfessor =
        nextRole === 'professor' &&
        (activeModule === 'busca_ativa' || activeModule === 'relatorios' || activeModule === 'system_manager');
      const restrictedForGestao = nextRole === 'gestao_paac' && activeModule === 'system_manager';
      const comingFromMasterPanel = masterActingRole === 'super_admin' || activeModule === 'system_manager';

      if (comingFromMasterPanel || restrictedForProfessor || restrictedForGestao) {
        setActiveModule('inicio');
        setSubTabDiario('hub');
        setSubTabBuscaAtiva('hub');
        setOcorrenciasSubTab('hub');
        setNavHistory([]);
      }
    }

    void registrarAuditoria(
      'ALTERNOU_PAPEL_MASTER',
      'sessao',
      rawUser.uid || rawUser.id || 'master',
      `Master Global alternou o papel operacional para "${getRoleLabel(nextRole)}" (${nextRole}) na unidade ${currentSchool.name}.`,
      { schoolId: currentSchool.id, userRole: nextRole, operatorName: rawUser.name }
    );
  };

  // =========================================================================
  // MODO SIMULAÇÃO (DEMONSTRAÇÃO 2027) — EXCLUSIVO MASTER GLOBAL (ZERO FIREBASE)
  // =========================================================================
  const applyDemoStoreToUiState = useCallback(
    (explicitYear?: number) => {
      const store = getDemoStore();
      const demoSchool = store.schools[0];
      const cycle = getSchoolAcademicCycle(demoSchool);
      const targetYear =
        explicitYear === 2026 || explicitYear === 2027
          ? explicitYear
          : getActiveAcademicYear() === 2027
          ? 2027
          : cycle.anoVigente;

      storageService.setActiveAcademicYear(targetYear);
      syncSchoolArchivedYears(demoSchool);
      setActiveSchoolIdForYearGuard(demoSchool.id);

      const demoClasses = storageService.getClasses(DEMO_SCHOOL_ID, targetYear);
      const demoStudents = storageService.getStudents(undefined, DEMO_SCHOOL_ID, targetYear);
      const demoAlerts = storageService.getAlerts(DEMO_SCHOOL_ID, targetYear);
      const demoInterventions = storageService.getInterventions(DEMO_SCHOOL_ID, targetYear);

      setSchools([...store.schools]);
      setCurrentSchool(demoSchool);
      setActiveAcademicYear(targetYear);
      setClasses(demoClasses);
      setStudents(demoStudents);
      setAlerts(demoAlerts);
      setInterventions(demoInterventions);
      setSelectedClassId(demoClasses[0]?.id || '');
      setSchoolInfo({
        schoolName: demoSchool.name,
        lastUpdated: new Date().toISOString(),
        totalStudents: demoStudents.length,
        totalClasses: demoClasses.length,
        activeAlertsCount: demoAlerts.length,
        activeCasesCount: demoInterventions.length,
      });
      setMonthlyReport(storageService.getMonthlyReport(selectedMonthIndex));
      setSyncVersion(v => v + 1);
      window.dispatchEvent(
        new CustomEvent('sigaescola-data-synced', {
          detail: { scope: 'full', academicYear: targetYear, demoMode: true },
        })
      );
    },
    [selectedMonthIndex]
  );

  const handleStartDemoSimulation = useCallback(() => {
    if (!rawUser) return;
    const isMaster =
      rawUser.isMasterAccount === true ||
      rawUser.baseRole === 'super_admin' ||
      rawUser.role === 'super_admin' ||
      rawUser.isUniversal === true;
    if (!isMaster) return;

    preDemoSnapshotRef.current = {
      schoolId: currentSchool?.id || storageService.getActiveSchoolId(),
      academicYear: activeAcademicYear || DEFAULT_ACADEMIC_YEAR,
    };

    firestoreService.clearReadCache();
    storageService.clearDemoCaches();
    resetDemoAcademicYear(2026);
    activateDemoMode(rawUser.name);
    setRawNotifications([]);
    setLiveToasts([]);
    setPlanningDeadlines([]);
    setPlanningDocuments([]);
    setSynthesisSheetsForReminders([]);
    setSelectedStudentDetailId(null);
    setAutomatedAlertsTriggered([]);
    setIsDemoMode(true);
    setDemoViewRoleState('admin_escola');
    setDemoSimulatedTeacherIdState(null);
    persistDemoSimulatedTeacherId(null);
    setDismissedSubBannerSig('');
    setActiveTab('attendance');
    setActiveModule('inicio');
    setSubTabDiario('hub');
    setSubTabBuscaAtiva('hub');
    setOcorrenciasSubTab('hub');
    setNavHistory([]);
    applyDemoStoreToUiState(2026);

    setSyncNotification({
      type: 'info',
      message: 'Modo Simulação ativado com sucesso!',
      details:
        'Ambiente 100% local carregado com a escola fictícia EE Prof. Antônio Carlos — PEI (2026 vigente + 2027 liberado para testes de arquivamento e equipe). Nenhuma operação será gravada no Firebase real.',
    });
    setTimeout(() => setSyncNotification(null), 7000);
  }, [rawUser, currentSchool?.id, activeAcademicYear, applyDemoStoreToUiState]);

  const handleChangeDemoViewRole = useCallback(
    (nextRole: DemoViewRole) => {
      if (!isDemoMode || nextRole === demoViewRole) return;
      persistDemoViewRole(nextRole);
      setDemoViewRoleState(nextRole);
      setDismissedSubBannerSig('');
      setSelectedStudentDetailId(null);
      setTutoriaInitialStudentId(null);
      setLiveToasts([]);
      setActiveTab(nextRole === 'professor' ? 'teacher_absence' : 'attendance');

      if (nextRole === 'professor') {
        const teachers = getDemoSimulatedTeachers();
        const firstTeacher = teachers[0] || null;
        const firstId = firstTeacher?.id || null;
        persistDemoSimulatedTeacherId(firstId);
        setDemoSimulatedTeacherIdState(firstId);
        if (firstTeacher) {
          void registrarAuditoria(
            'ALTERNOU_PROFESSOR_SIMULADO',
            'sessao',
            firstTeacher.id,
            `Master simulando professor: ${firstTeacher.name}${firstTeacher.isAeeSpecialist ? ' [AEE]' : ''} (${firstTeacher.email}).`,
            {
              schoolId: DEMO_SCHOOL_ID,
              userRole: 'professor',
              operatorName: `Master simulando professor: ${firstTeacher.name}`,
            }
          );
        }
      } else {
        persistDemoSimulatedTeacherId(null);
        setDemoSimulatedTeacherIdState(null);
      }

      setTimetableSyncVersion(v => v + 1);
      setRemindersVersion(v => v + 1);

      const restrictedForProfessor =
        nextRole === 'professor' &&
        (activeModule === 'busca_ativa' || activeModule === 'relatorios' || activeModule === 'system_manager');
      const restrictedForAoe =
        nextRole === 'aoe' &&
        (activeModule === 'ocorrencias' ||
          activeModule === 'tablets' ||
          activeModule === 'planejamento' ||
          activeModule === 'agenda_docente' ||
          activeModule === 'sintese_bimestral' ||
          activeModule === 'tutoria' ||
          activeModule === 'educacao_especial' ||
          activeModule === 'relatorios' ||
          activeModule === 'system_manager');
      const restrictedForPaac = nextRole === 'gestao_paac' && activeModule === 'system_manager';

      if (restrictedForProfessor || restrictedForAoe || restrictedForPaac) {
        setActiveModule('inicio');
        setSubTabDiario('hub');
        setSubTabBuscaAtiva('hub');
        setOcorrenciasSubTab('hub');
        setNavHistory([]);
      }
    },
    [isDemoMode, demoViewRole, activeModule]
  );

  const handleChangeDemoSimulatedTeacher = useCallback(
    (nextTeacherId: string) => {
      if (!isDemoMode || !isDemoModeActive() || demoViewRole !== 'professor') return;
      const cleanId = nextTeacherId.trim();
      if (!cleanId || cleanId === activeDemoSimulatedTeacher?.id) return;

      const teachers = getDemoSimulatedTeachers();
      const targetTeacher = teachers.find(t => t.id === cleanId);
      if (!targetTeacher) return;

      persistDemoSimulatedTeacherId(targetTeacher.id);
      setDemoSimulatedTeacherIdState(targetTeacher.id);
      setSelectedStudentDetailId(null);
      setTutoriaInitialStudentId(null);
      setDismissedSubBannerSig('');
      setLiveToasts([]);
      setTimetableSyncVersion(v => v + 1);
      setRemindersVersion(v => v + 1);

      void registrarAuditoria(
        'ALTERNOU_PROFESSOR_SIMULADO',
        'sessao',
        targetTeacher.id,
        `Master simulando professor: ${targetTeacher.name}${targetTeacher.isAeeSpecialist ? ' [AEE]' : ''} (${targetTeacher.email}).`,
        {
          schoolId: DEMO_SCHOOL_ID,
          userRole: 'professor',
          operatorName: `Master simulando professor: ${targetTeacher.name}`,
        }
      );
    },
    [isDemoMode, demoViewRole, activeDemoSimulatedTeacher?.id]
  );

  const handleExitDemoSimulation = useCallback(async () => {
    const snap = preDemoSnapshotRef.current;
    deactivateDemoMode();
    storageService.clearDemoCaches();
    firestoreService.clearReadCache();

    setIsDemoMode(false);
    setDemoViewRoleState('admin_escola');
    setDemoSimulatedTeacherIdState(null);
    setMasterActingRole('super_admin');
    setDismissedSubBannerSig('');
    setNavHistory([]);
    setActiveModule('system_manager');
    setSubTabDiario('hub');
    setSubTabBuscaAtiva('hub');
    setOcorrenciasSubTab('hub');

    const restoredSchools = storageService.getSchools();
    const targetSchoolId =
      (snap?.schoolId && snap.schoolId !== DEMO_SCHOOL_ID ? snap.schoolId : null) ||
      storageService.getActiveSchoolId();
    storageService.setActiveSchoolId(targetSchoolId);
    const restoredSchool = storageService.getActiveSchool(targetSchoolId);
    const cycle = getSchoolAcademicCycle(restoredSchool);
    const targetYear = snap?.academicYear || cycle.anoVigente;

    storageService.setActiveAcademicYear(targetYear);
    setSchools(restoredSchools);
    setCurrentSchool(restoredSchool);
    setActiveAcademicYear(targetYear);
    setSchoolInfo(prev => ({ ...prev, schoolName: restoredSchool.name }));

    const localClasses = storageService.getClasses(restoredSchool.id);
    setClasses(localClasses);
    setStudents(storageService.getStudents(undefined, restoredSchool.id));
    setAlerts(storageService.getAlerts(restoredSchool.id));
    setInterventions(storageService.getInterventions(restoredSchool.id));
    setSelectedClassId(localClasses[0]?.id || '');
    setMonthlyReport(storageService.getMonthlyReport(selectedMonthIndex));

    await loadAllFromFirebaseDirectly(false, restoredSchool.id, true, targetYear);

    setSyncNotification({
      type: 'success',
      message: 'Simulação encerrada com segurança.',
      details: 'A memória temporária foi limpa e você retornou ao Painel Master real sem nenhuma alteração no banco Firebase.',
    });
    setTimeout(() => setSyncNotification(null), 6000);
  }, [loadAllFromFirebaseDirectly, selectedMonthIndex]);

  // Vincula ou remove a escola padrão ao entrar para o usuário Master Global
  const handleSetMasterDefaultSchool = async (schoolId: string | null) => {
    if (isDemoMode) return;
    const targetUid = rawUser?.uid || firebaseUser?.uid || rawUser?.id;
    if (!targetUid) return;
    await firestoreService.saveMasterDefaultSchool(targetUid, schoolId);
    setRawUser(prev => (prev ? { ...prev, defaultSchoolId: schoolId || undefined } : null));
    const chosenSchool = schoolId ? schools.find(s => s.id === schoolId) : null;
    setSyncNotification({
      type: 'success',
      message: chosenSchool
        ? `Escola padrão ao entrar definida: ${chosenSchool.name}`
        : 'Vínculo de escola padrão removido (abrirá na última escola acessada).',
      details: chosenSchool
        ? 'Nos próximos logins com sua conta Google Master, o sistema abrirá automaticamente nesta unidade (você continua podendo trocar de escola pelo seletor superior).'
        : undefined,
    });
    setTimeout(() => setSyncNotification(null), 6000);
  };

  // Alternância unificada de Ano Letivo (2026 | 2027 | 2028) com isolamento total de dados
  const handleChangeAcademicYear = async (nextYear: number) => {
    try {
      if (isDemoMode && isDemoModeActive()) {
        if (nextYear === activeAcademicYear) return;
        storageService.setActiveAcademicYear(nextYear);
        setActiveAcademicYear(nextYear);
        const demoClasses = storageService.getClasses(DEMO_SCHOOL_ID, nextYear);
        const demoStudents = storageService.getStudents(undefined, DEMO_SCHOOL_ID, nextYear);
        setClasses(demoClasses);
        setStudents(demoStudents);
        setAlerts(storageService.getAlerts(DEMO_SCHOOL_ID));
        setInterventions(storageService.getInterventions(DEMO_SCHOOL_ID));
        setSelectedClassId(demoClasses.length > 0 ? demoClasses[0].id : '');
        setMonthlyReport(storageService.getMonthlyReport(selectedMonthIndex));
        setTimetableSyncVersion(v => v + 1);
        setSyncVersion(v => v + 1);
        window.dispatchEvent(
          new CustomEvent('sigaescola-data-synced', {
            detail: { scope: 'full', academicYear: nextYear, demoMode: true },
          })
        );
        return;
      }

      const allowed = canUserSelectAcademicYear(nextYear, currentSchool, currentUser);
      if (!allowed || nextYear === activeAcademicYear) return;

      const sId = currentSchool.id || storageService.getActiveSchoolId();
      storageService.setActiveAcademicYear(nextYear);
      setActiveAcademicYear(nextYear);
      firestoreService.clearReadCache();

      // Carrega imediatamente o cache isolado do ano selecionado
      const localClasses = storageService.getClasses(sId, nextYear);
      const localStudents = storageService.getStudents(undefined, sId, nextYear);
      setClasses(localClasses);
      setStudents(localStudents);
      setAlerts(storageService.getAlerts(sId));
      setInterventions(storageService.getInterventions(sId));
      setSelectedClassId(localClasses.length > 0 ? localClasses[0].id : '');
      setSchoolInfo(storageService.getSchoolInfo(sId));
      setMonthlyReport(storageService.getMonthlyReport(selectedMonthIndex));
      setTimetableSyncVersion(v => v + 1);
      setSyncVersion(v => v + 1);
      window.dispatchEvent(
        new CustomEvent('sigaescola-data-synced', {
          detail: { scope: 'full', academicYear: nextYear },
        })
      );

      await loadAllFromFirebaseDirectly(false, sId, true, nextYear);
    } catch (err: any) {
      console.error('Erro ao alternar ano letivo:', err);
      setSyncNotification({
        type: 'warning',
        message: `Não foi possível carregar todos os dados do ano letivo ${nextYear}.`,
        details: err?.message || 'Os dados em cache local continuam disponíveis. Tente sincronizar novamente.',
      });
      setTimeout(() => setSyncNotification(null), 8000);
    }
  };

  // Sincroniza o contexto centralizado de auditoria LGPD e a trava de anos arquivados
  useEffect(() => {
    const sId = currentSchool?.id || '';
    setAuditSessionContext(currentUser, sId);
    setActiveSchoolIdForYearGuard(sId);
    syncSchoolArchivedYears(currentSchool);
  }, [currentUser, currentSchool]);

  // Exibe aviso claro sempre que uma tentativa de gravação for bloqueada por ano arquivado
  useEffect(() => {
    const handleArchivedWriteBlocked = (ev: Event) => {
      const detail = (ev as CustomEvent<{ year?: number; message?: string }>).detail;
      const blockedYear = detail?.year || activeAcademicYear;
      setSyncNotification({
        type: 'warning',
        message: `Ano ${blockedYear} Arquivado • Somente Consulta`,
        details:
          detail?.message ||
          `O ano letivo ${blockedYear} está arquivado para preservação histórica. Consultas e exportações permanecem liberadas, mas alterações operacionais estão bloqueadas.`,
      });
      setTimeout(() => setSyncNotification(null), 6500);
    };
    window.addEventListener('sigaescola-archived-write-blocked', handleArchivedWriteBlocked);
    return () => {
      window.removeEventListener('sigaescola-archived-write-blocked', handleArchivedWriteBlocked);
    };
  }, [activeAcademicYear]);

  // Confirmação sob demanda da sessão Google individual para desbloqueio de dados sigilosos (LGPD)
  const handleVerifyGoogleSessionForSensitiveData = useCallback(async (): Promise<boolean> => {
    try {
      const googleUser = await signInWithGoogle();
      if (!googleUser?.email || !googleUser.emailVerified) {
        return false;
      }
      setRawUser(prev => {
        if (!prev) return prev;
        const upgraded: UserSession = {
          ...prev,
          authMethod: 'google_individual',
          googleVerifiedForSensitiveData: true,
          googleAccountEmail: googleUser.email || undefined,
        };
        setAuditSessionContext(resolveEffectiveSession(upgraded), currentSchool.id);
        return upgraded;
      });
      void registrarAuditoria(
        'CONFIRMACAO_SESSAO_GOOGLE',
        'autenticacao',
        currentUser?.id || googleUser.uid,
        `Sessão Google individual (${googleUser.email}) confirmada para visualização de dados sigilosos (LGPD).`,
        { schoolId: currentSchool.id, userRole: currentUser?.role, operatorName: currentUser?.name }
      );
      return true;
    } catch (err) {
      console.warn('[LGPD] Confirmação de sessão Google individual cancelada ou indisponível:', err);
      return false;
    }
  }, [currentSchool.id, currentUser?.id, currentUser?.name, currentUser?.role, resolveEffectiveSession]);

  // Login success handler: sempre inicia no Ano Vigente da escola (2026 por padrão),
  // ou restaura o Modo Simulação (sessionStorage) caso o usuário seja Master Global e já estivesse simulando na aba atual
  const handleLoginSuccess = (session: UserSession) => {
    const isMasterSession =
      session.role === 'super_admin' ||
      session.baseRole === 'super_admin' ||
      session.isMasterAccount === true ||
      session.isUniversal === true;

    if (!isMasterSession && isDemoModeActive()) {
      deactivateDemoMode();
      storageService.clearDemoCaches();
      setIsDemoMode(false);
      setDemoSimulatedTeacherIdState(null);
    }

    setRawUser(session);
    setMasterActingRole('super_admin');

    if (isMasterSession && isDemoModeActive()) {
      setIsDemoMode(true);
      const savedDemoRole = getDemoViewRole();
      setDemoViewRoleState(savedDemoRole);
      if (savedDemoRole === 'professor') {
        const teachers = getDemoSimulatedTeachers();
        const savedTeacherId = getDemoSimulatedTeacherId();
        const matched =
          (savedTeacherId && teachers.find(t => t.id === savedTeacherId)) || teachers[0] || null;
        const resolvedId = matched?.id || null;
        persistDemoSimulatedTeacherId(resolvedId);
        setDemoSimulatedTeacherIdState(resolvedId);
      } else {
        persistDemoSimulatedTeacherId(null);
        setDemoSimulatedTeacherIdState(null);
      }
      setAuditSessionContext({ ...session, role: savedDemoRole, schoolId: DEMO_SCHOOL_ID }, DEMO_SCHOOL_ID);
      applyDemoStoreToUiState();
      setActiveModule('inicio');
      setSubTabDiario('hub');
      setSubTabBuscaAtiva('hub');
      setOcorrenciasSubTab('hub');
      setNavHistory([]);
      setActiveTab(savedDemoRole === 'professor' ? 'teacher_absence' : 'attendance');
      return;
    }

    setIsDemoMode(false);
    setDemoSimulatedTeacherIdState(null);
    setAuditSessionContext(session, session.schoolId || currentSchool.id);
    let targetSchool = currentSchool;
    if (session.schoolId) {
      storageService.setActiveSchoolId(session.schoolId);
      targetSchool = storageService.getActiveSchool();
      setCurrentSchool(targetSchool);
      setSchoolInfo(prev => ({
        ...prev,
        schoolName: targetSchool.name,
      }));
    }

    const cycle = getSchoolAcademicCycle(targetSchool);
    storageService.setActiveAcademicYear(cycle.anoVigente);
    setActiveAcademicYear(cycle.anoVigente);

    // Sempre força recarga limpa do Firebase ao entrar (garante sincronia imediata entre computadores)
    loadAllFromFirebaseDirectly(true, session.schoolId || targetSchool.id, true, cycle.anoVigente);

    // Se for o Painel Master Global, abre diretamente a Central Global de Unidades Escolares
    if (isMasterSession) {
      setActiveModule('system_manager');
    } else {
      // Redireciona os operadores escolares para a Tela Inicial da sua escola
      setActiveModule('inicio');
    }

    // Prepara sub-abas ideais caso o usuário navegue para os módulos e limpa histórico da sessão anterior
    setSubTabDiario('hub');
    setSubTabBuscaAtiva('hub');
    setOcorrenciasSubTab('hub');
    setNavHistory([]);
    setActiveTab(session.role === 'professor' ? 'teacher_absence' : 'attendance');
  };

  // Navegação centralizada com histórico real (Voltar sempre retorna à seção anterior visitada)
  const navigateTo = (
    next: {
      activeModule?: MainModuleType;
      subTabDiario?: 'hub' | 'chamada' | 'portaria' | 'ausencias';
      subTabBuscaAtiva?: 'hub' | 'alertas' | 'casos';
      ocorrenciasSubTab?: string;
    },
    options?: { replace?: boolean }
  ) => {
    const targetModule = next.activeModule ?? activeModule;
    if (currentUser?.role === 'aoe' && targetModule === 'tablets') {
      return;
    }
    const isSwitchingModule = targetModule !== activeModule;
    const targetDiario =
      next.subTabDiario ?? (isSwitchingModule ? 'hub' : subTabDiario);
    const targetBuscaAtiva =
      next.subTabBuscaAtiva ?? (isSwitchingModule ? 'hub' : subTabBuscaAtiva);
    const targetOcorr =
      next.ocorrenciasSubTab ??
      (targetModule === 'ocorrencias' && isSwitchingModule
        ? 'hub'
        : ocorrenciasSubTab);

    const isSameState =
      targetModule === activeModule &&
      targetDiario === subTabDiario &&
      targetBuscaAtiva === subTabBuscaAtiva &&
      targetOcorr === ocorrenciasSubTab;

    if (isSameState) return;

    if (!options?.replace) {
      const currentSnapshot = {
        activeModule,
        subTabDiario,
        subTabBuscaAtiva,
        ocorrenciasSubTab,
      };
      setNavHistory(prev => [...prev.slice(-29), currentSnapshot]);
    }

    setActiveModule(targetModule);
    setSubTabDiario(targetDiario);
    setSubTabBuscaAtiva(targetBuscaAtiva);
    setOcorrenciasSubTab(targetOcorr);
    if (window.scrollY > 40) {
      window.scrollTo(0, 0);
    }
  };

  // Navegação direta acionada pelos cards ou pela barra superior de módulos
  const handleNavigateFromHome = (
    module: MainModuleType,
    subDiario?: 'hub' | 'chamada' | 'portaria' | 'ausencias',
    subBuscaAtiva?: 'hub' | 'alertas' | 'casos',
    ocorrTab?: string
  ) => {
    if (currentUser?.role === 'aoe' && module === 'tablets') {
      return;
    }
    if (
      (module === 'ocorrencias' && (!ocorrTab || ocorrTab === 'hub')) ||
      module === 'tablets' ||
      module === 'grade_calendario' ||
      module === 'planejamento' ||
      module === 'agenda_docente' ||
      module === 'sintese_bimestral' ||
      module === 'tutoria' ||
      module === 'educacao_especial' ||
      module === 'relatorios' ||
      module === 'system_manager'
    ) {
      if (module === 'grade_calendario') {
        setGradeCalendarioInitialTab('hub');
      }
      if (module === 'planejamento') {
        setPlanningInitialTab('hub');
      }
      if (module === 'tutoria') {
        setTutoriaInitialStudentId(null);
      }
      setModuleHubResetTick(t => t + 1);
    }
    navigateTo({
      activeModule: module,
      subTabDiario: subDiario || 'hub',
      subTabBuscaAtiva: subBuscaAtiva || 'hub',
      ocorrenciasSubTab:
        ocorrTab ?? (module === 'ocorrencias' ? 'hub' : ocorrenciasSubTab),
    });
  };

  const openSubstitutionModal = useCallback(
    (tab: SubstitutionModalTab = 'notificacoes') => {
      const targetTab: ActiveTimetableTab =
        tab === 'deixar_atividade'
          ? 'roteiro_substituicoes'
          : currentUser?.role === 'professor'
          ? 'minhas_substituicoes'
          : 'substituicoes';
      setGradeCalendarioInitialTab(targetTab);
      navigateTo({ activeModule: 'grade_calendario' });
    },
    [currentUser?.role, navigateTo]
  );

  // Guarda defensiva: garante que o perfil AOE jamais permaneça no módulo de Equipamentos/Tablets
  useEffect(() => {
    if (currentUser?.role === 'aoe' && activeModule === 'tablets') {
      setActiveModule('inicio');
      setSubTabDiario('hub');
    }
  }, [currentUser?.role, activeModule]);

  // Botão "Voltar": retorna exatamente à seção anterior que o usuário estava visitando
  const handleGoBack = () => {
    if (navHistory.length > 0) {
      const previous = navHistory[navHistory.length - 1];
      setNavHistory(prev => prev.slice(0, -1));
      setActiveModule(previous.activeModule);
      setSubTabDiario(previous.subTabDiario);
      setSubTabBuscaAtiva(previous.subTabBuscaAtiva);
      setOcorrenciasSubTab(previous.ocorrenciasSubTab);
      if (window.scrollY > 40) {
        window.scrollTo(0, 0);
      }
      return;
    }

    if (activeModule !== 'inicio') {
      setActiveModule('inicio');
      setSubTabDiario('hub');
      setSubTabBuscaAtiva('hub');
      setOcorrenciasSubTab('hub');
      if (window.scrollY > 40) {
        window.scrollTo(0, 0);
      }
    }
  };

  // Botão "Início" (registra a seção atual no histórico para permitir Voltar)
  const handleGoHome = () => {
    navigateTo({
      activeModule: 'inicio',
      subTabDiario: 'hub',
      subTabBuscaAtiva: 'hub',
      ocorrenciasSubTab: 'hub',
    });
  };

  // Rótulo legível de qualquer estado de navegação (usado no breadcrumb e no tooltip do botão Voltar)
  const getSectionLabel = (state: {
    activeModule: MainModuleType;
    subTabDiario: 'hub' | 'chamada' | 'portaria' | 'ausencias';
    subTabBuscaAtiva: 'hub' | 'alertas' | 'casos';
    ocorrenciasSubTab: string;
  }): string => {
    if (state.activeModule === 'inicio') return 'Início';
    if (state.activeModule === 'diario') {
      if (state.subTabDiario === 'hub') return 'Frequência Diária & Entradas/Saídas';
      if (state.subTabDiario === 'chamada') return 'Frequência Diária';
      if (state.subTabDiario === 'portaria') return 'Entradas & Saídas';
      if (state.subTabDiario === 'ausencias') return 'Frequência Diária / Ausências do Dia';
    }
    if (state.activeModule === 'busca_ativa') {
      if (state.subTabBuscaAtiva === 'hub') return 'Busca Ativa Escolar';
      if (state.subTabBuscaAtiva === 'alertas') return 'Busca Ativa / Ausências & Comunicados';
      if (state.subTabBuscaAtiva === 'casos') return 'Busca Ativa / Casos de Busca Ativa';
    }
    if (state.activeModule === 'ocorrencias') {
      if (currentUser?.role === 'professor') {
        if (state.ocorrenciasSubTab === 'hub') return 'Ocorrências';
        if (state.ocorrenciasSubTab === 'registrar') return 'Ocorrências / Nova';
        if (state.ocorrenciasSubTab === 'meus_registros') return 'Ocorrências / Meus Registros';
        if (state.ocorrenciasSubTab === 'devolutivas') return 'Ocorrências / Devolutivas';
      }
      return 'Ocorrências';
    }
    if (state.activeModule === 'tablets') return 'Equipamentos';
    if (state.activeModule === 'grade_calendario') return 'Grade & Calendário';
    if (state.activeModule === 'planejamento') return 'Planejamento';
    if (state.activeModule === 'agenda_docente') return 'Agenda Docente';
    if (state.activeModule === 'sintese_bimestral') return 'Síntese Bimestral';
    if (state.activeModule === 'tutoria') return 'Tutoria';
    if (state.activeModule === 'educacao_especial') return 'Educação Especial';
    if (state.activeModule === 'relatorios') return 'Relatórios';
    if (state.activeModule === 'system_manager') return 'Gerenciador';
    return '';
  };

  const getBreadcrumbText = (): string =>
    getSectionLabel({ activeModule, subTabDiario, subTabBuscaAtiva, ocorrenciasSubTab });

  const previousSectionLabel =
    navHistory.length > 0 ? getSectionLabel(navHistory[navHistory.length - 1]) : undefined;

  // Logout handler encerrando também a sessão Google (Firebase Auth) e qualquer Modo Simulação ativo
  const handleLogout = async () => {
    try {
      deactivateDemoMode();
      storageService.clearDemoCaches();
      setIsDemoMode(false);
      setDemoViewRoleState('admin_escola');
      setDemoSimulatedTeacherIdState(null);
      setNavHistory([]);
      setRawUser(null);
      setMasterActingRole('super_admin');
      await signOutFirebase();
    } catch (err: any) {
      console.error('Erro ao encerrar sessão Firebase:', err);
      setRawUser(null);
      setSyncNotification({
        type: 'warning',
        message: 'Sessão encerrada localmente com aviso na desconexão da nuvem.',
        details: err?.message || 'Recarregue a página se desejar entrar com outra conta.',
      });
      setTimeout(() => setSyncNotification(null), 6000);
    }
  };

  // Handle class selection change (preserva a lista global de estudantes da unidade escolar)
  const handleSelectClass = (classId: string) => {
    setSelectedClassId(classId);
  };

  // Record Batch Attendance & catch automated alerts
  const handleSaveAttendance = async (
    items: {
      studentId: string;
      status: AttendanceStatus;
      durationDays?: number;
      justification?: string;
      medicalCertificate?: string;
      medicalDays?: number;
      studentName?: string;
      className?: string;
    }[],
    classId: string,
    teacherName: string,
    date?: string
  ) => {
    try {
      // Gravação resiliente definitiva no Firestore e sincronização no storageService
      let newAlerts: ParentAlert[] = [];
      const localRes = await storageService.recordAttendance(items, classId, teacherName, date);
      if (localRes?.newAlerts && localRes.newAlerts.length > 0) {
        newAlerts = localRes.newAlerts;
      }

      // Gatilho de auditoria LGPD não bloqueante para lançamento/edição de atestados médicos
      const medicalItems = items.filter(
        it => it.status === 'atestado_medico' || Boolean(it.medicalCertificate && it.medicalCertificate.trim())
      );
      if (medicalItems.length > 0) {
        const sId = storageService.getActiveSchoolId();
        medicalItems.forEach(item => {
          void registrarAuditoria(
            'EDITOU_ATESTADO_MEDICO',
            'chamada_frequencia',
            item.studentId,
            `Atestado médico registrado na chamada (${date || getLocalTodayStr()}) para ${item.studentName || item.studentId} (${item.className || classId})${item.medicalDays ? ` • ${item.medicalDays} dia(s)` : ''}.`,
            { schoolId: sId, userRole: currentUser?.role, operatorName: teacherName }
          );
        });
      }

      if (newAlerts.length > 0) {
        const sId = storageService.getActiveSchoolId();
        setAutomatedAlertsTriggered(newAlerts);
        for (const alert of newAlerts) {
          try {
            await firestoreService.saveAlert({ ...alert, schoolId: alert.schoolId || sId }, sId);
          } catch (alertErr) {
            console.warn('Erro ao salvar alerta gerado no Firestore:', alertErr);
          }
        }
        const namesPreview = newAlerts
          .slice(0, 3)
          .map(a => `${a.studentName} (${a.className})`)
          .join(', ');
        publishSchoolNotification({
          schoolId: sId,
          category: 'busca_ativa',
          priority: 'alta',
          title:
            newAlerts.length === 1
              ? `Alerta automático de infrequência: ${newAlerts[0].studentName}`
              : `${newAlerts.length} alertas automáticos de infrequência gerados`,
          message: `Chamada registrada por ${teacherName}: ${namesPreview}${newAlerts.length > 3 ? '...' : ''}.`,
          createdBy: teacherName,
          targetRoles: GESTAO_ADMIN_ROLES,
          excludeActorName: teacherName,
          actionModule: 'busca_ativa',
          actionSubTab: 'alertas',
          actionLabel: 'Abrir Busca Ativa',
        });
      }

      await fetchData();
      window.dispatchEvent(new CustomEvent('sigaescola-data-synced'));
      return {
        newAlerts,
        cloudSynced: localRes?.cloudSynced !== false,
        cloudError: localRes?.cloudError,
      };
    } catch (err: any) {
      console.error('Erro ao salvar chamada de frequência:', err);
      const errMsg = err?.message || 'Falha inesperada ao gravar a chamada.';
      setSyncNotification({
        type: 'warning',
        message: 'Erro ao registrar a chamada de frequência.',
        details: errMsg,
      });
      setTimeout(() => setSyncNotification(null), 8000);
      return {
        newAlerts: [],
        cloudSynced: false,
        cloudError: errMsg,
      };
    }
  };

  // Send Manual Alert
  const handleSendManualAlert = async (alertData: {
    studentId: string;
    channel: AlertChannel;
    messageContent: string;
    triggerReason?: AlertTrigger;
    triggerLabel?: string;
  }) => {
    try {
      const st = students.find(s => s.id === alertData.studentId);
      if (st) {
        storageService.addAlert({
          id: `alt-${Date.now()}`,
          studentId: st.id,
          studentName: st.name,
          classId: st.classId,
          className: st.className,
          guardianPhone: st.guardianPhone,
          guardianName: st.guardianName,
          channel: alertData.channel,
          triggerReason: alertData.triggerReason || '3_faltas_consecutivas',
          triggerLabel: alertData.triggerLabel || 'Alerta Manual',
          status: 'enviado',
          sentAt: new Date().toISOString(),
          messageContent: alertData.messageContent,
          autoGenerated: false,
        });
      }

      await fetchData();
    } catch (err: any) {
      console.error('Erro ao emitir alerta manual:', err);
      setSyncNotification({
        type: 'warning',
        message: 'Não foi possível concluir o registro do alerta manual.',
        details: err?.message || 'Verifique sua conexão e tente novamente.',
      });
      setTimeout(() => setSyncNotification(null), 7000);
    }
  };

  // Update alert status
  const handleUpdateAlertStatus = async (alertId: string, status: string, notes?: string) => {
    try {
      storageService.updateAlertStatus(alertId, status, notes);
      await fetchData();
    } catch (err: any) {
      console.error('Erro ao atualizar status do alerta:', err);
      setSyncNotification({
        type: 'warning',
        message: 'Não foi possível atualizar o status do alerta.',
        details: err?.message || 'Tente novamente em alguns instantes.',
      });
      setTimeout(() => setSyncNotification(null), 7000);
    }
  };

  // Add action to intervention case
  const handleAddInterventionAction = async (
    caseId: string,
    action: {
      action?: string;
      author?: string;
      notes?: string;
      result?: string;
      advanceStageTo?: InterventionStage;
      type?: string;
      description?: string;
      responsibleParty?: string;
      outcome?: string;
      newStage?: InterventionStage;
    }
  ) => {
    const sId = storageService.getActiveSchoolId();
    storageService.addInterventionAction(caseId, action, sId);
    const targetCase = interventions.find(c => c.id === caseId);
    const nextStage = action.advanceStageTo || action.newStage;
    if (targetCase) {
      const targetStudent = students.find(st => st.id === targetCase.studentId);
      const rawTutor = (targetStudent?.tutor || '').trim();
      const validTutorName =
        rawTutor &&
        rawTutor.toLowerCase() !== 'não informado' &&
        rawTutor.toLowerCase() !== 'sem tutor'
          ? rawTutor
          : '';
      const actorName = action.author || currentUser?.name || 'Equipe';

      if (nextStage === 'reintegrado') {
        // Atualiza status do estudante para 'reintegrado' preservando todo histórico
        if (targetStudent && targetStudent.status !== 'transferido') {
          storageService.updateStudent(targetStudent.id, { status: 'reintegrado' }, sId);
        }

        // Notifica automaticamente a Gestão (Busca Ativa) e o Professor Tutor PEI (módulo Tutoria)
        publishSchoolNotification({
          schoolId: sId,
          category: 'busca_ativa',
          priority: 'alta',
          title: `Acolhimento de Retorno (PEI): ${targetCase.studentName}`,
          message: validTutorName
            ? `O(a) estudante ${targetCase.studentName} (${targetCase.className}) foi marcado(a) como REINTEGRADO(A) na Busca Ativa por ${actorName}. Prof. Tutor(a) ${validTutorName} foi notificado(a) para conversa de acolhimento no retorno às aulas.`
            : `O(a) estudante ${targetCase.studentName} (${targetCase.className}) foi marcado(a) como REINTEGRADO(A) na Busca Ativa por ${actorName}. Solicita-se acompanhamento de acolhimento no retorno às aulas.`,
          createdBy: actorName,
          createdByRole: currentUser?.role,
          targetRoles: ['gestao_paac'],
          actionModule: 'busca_ativa',
          actionSubTab: 'casos',
          actionLabel: 'Ver Acolhimento',
          referenceId: caseId,
        });

        publishSchoolNotification({
          schoolId: sId,
          category: 'tutoria',
          priority: 'alta',
          title: `Acolhimento de Retorno (PEI): ${targetCase.studentName}`,
          message: validTutorName
            ? `O(a) estudante ${targetCase.studentName} (${targetCase.className}) foi marcado(a) como REINTEGRADO(A) na Busca Ativa por ${actorName}. Prof. Tutor(a) ${validTutorName}, realize e registre uma breve conversa de acolhimento no retorno às aulas.`
            : `O(a) estudante ${targetCase.studentName} (${targetCase.className}) foi marcado(a) como REINTEGRADO(A) na Busca Ativa por ${actorName}. Solicita-se ao Professor Tutor PEI realizar e registrar uma breve conversa de acolhimento no retorno às aulas.`,
          createdBy: actorName,
          createdByRole: currentUser?.role,
          targetRoles: validTutorName ? undefined : ['professor'],
          targetUserNames: validTutorName ? [validTutorName] : undefined,
          actionModule: 'tutoria',
          actionSubTab: targetCase.studentId,
          actionLabel: 'Abrir Tutoria',
          referenceId: targetCase.studentId,
        });

        void registrarAuditoria(
          'NOTIFICOU_TUTOR_REINTEGRACAO',
          'busca_ativa',
          caseId,
          `Caso de ${targetCase.studentName} (${targetCase.className}) marcado como Reintegrado. Notificação automática de acolhimento enviada ao Tutor PEI${validTutorName ? ` (${validTutorName})` : ' da turma'}.`
        );
      } else {
        publishSchoolNotification({
          schoolId: sId,
          category: 'busca_ativa',
          priority: 'media',
          title: `Atualização em Busca Ativa: ${targetCase.studentName}`,
          message: `${actorName} registrou: ${action.action || action.description || 'nova ação de acompanhamento'}.`,
          createdBy: actorName,
          createdByRole: currentUser?.role,
          targetRoles: GESTAO_ADMIN_ROLES,
          excludeActorName: currentUser?.name,
          actionModule: 'busca_ativa',
          actionSubTab: 'casos',
          actionLabel: 'Abrir Caso',
          referenceId: caseId,
        });

        if (validTutorName) {
          publishSchoolNotification({
            schoolId: sId,
            category: 'tutoria',
            priority: 'media',
            title: `Atualização em Busca Ativa: ${targetCase.studentName}`,
            message: `${actorName} registrou: ${action.action || action.description || 'nova ação de acompanhamento'}.`,
            createdBy: actorName,
            createdByRole: currentUser?.role,
            targetUserNames: [validTutorName],
            excludeActorName: currentUser?.name,
            actionModule: 'tutoria',
            actionSubTab: targetCase.studentId,
            actionLabel: 'Abrir Tutoria',
            referenceId: targetCase.studentId,
          });
        }
      }
    }
    await fetchData();
  };

  // Generate AI Plan for intervention
  const handleGenerateAIPlan = async (caseItemOrId: any, studentIdParam?: string) => {
    setIsGeneratingAI(true);
    setAiPlanResult(null);
    try {
      const caseId = typeof caseItemOrId === 'object' ? caseItemOrId.id : caseItemOrId;
      const studentId = typeof caseItemOrId === 'object' ? caseItemOrId.studentId : studentIdParam;

      const student = students.find(s => s.id === studentId);
      const studentName = student ? student.name : (typeof caseItemOrId === 'object' ? caseItemOrId.studentName : 'Estudante');
      const studentClass = student ? student.className : (typeof caseItemOrId === 'object' ? caseItemOrId.className : '');
      const consecutive = student ? student.consecutiveAbsences : (typeof caseItemOrId === 'object' ? caseItemOrId.consecutiveAbsences : 5);
      const rate = student ? student.attendanceRate : 65;
      const factors = student ? student.vulnerabilityFactors : [];
      const guardian = student ? student.guardianName : '';

      // Modo 100% local (padrão sem custo de IA): só chama a API de IA se a escola tiver o Plano IA liberado pelo Master
      if (!isAiEnabledForSchool(currentSchool)) {
        const factorsText =
          Array.isArray(factors) && factors.length > 0
            ? ` Fatores de atenção sinalizados: ${factors.join(', ')}.`
            : '';
        setAiPlanResult({
          caseId,
          plan: {
            diagnosticoCausaRaiz: `Estudante ${studentName}${studentClass ? ` (${studentClass})` : ''} apresenta ${consecutive} falta(s) consecutiva(s) e frequência estimada em ${rate}%.${factorsText} Recomenda-se contato acolhedor imediato com a família para mapear causas de afastamento conforme a Resolução SEDUC 39/2023.`,
            acoesImediatas: [
              `Realizar contato telefônico ou via WhatsApp com o responsável${guardian ? ` (${guardian})` : ''} ainda hoje para escuta ativa e verificação do motivo das ausências.`,
              'Agendar reunião presencial de acolhimento com a Coordenação/Gestão e construir combinado de retorno com plano de reposição pedagógica.',
              'Registrar todas as tentativas de contato no histórico do caso e, caso não haja retorno após 3 tentativas, avaliar visita domiciliar ou encaminhamento à rede de proteção.',
            ],
            roteiroAcolhimento: `Olá${guardian ? `, ${guardian}` : ''}! Aqui é da equipe da ${currentSchool.name}. Sentimos falta de ${studentName} nas aulas recentes e gostaríamos de saber se está tudo bem com a família. Nosso objetivo é acolher e apoiar o retorno às atividades escolares da melhor forma possível. Podemos conversar rapidamente hoje?`,
          },
        });
        return;
      }

      const res = await fetch('/api/ai/intervention-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName,
          studentClass,
          schoolName: currentSchool.name,
          consecutiveAbsences: consecutive,
          attendanceRate: rate,
          vulnerabilityFactors: factors,
          guardianRelationship: guardian,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setAiPlanResult({ caseId, plan: data });
        if (data.quotaStatus) {
          setAiQuotaStatus(data.quotaStatus);
        }
      }
    } catch (e) {
      console.error('Erro na IA:', e);
    } finally {
      setIsGeneratingAI(false);
    }
  };

  // Reset database to demo data (opens in-app confirmation modal)
  const handleResetData = () => {
    setIsResetConfirmOpen(true);
  };

  const confirmResetData = async () => {
    setIsResetting(true);
    try {
      await fetchData();
    } catch (e) {
      console.error(e);
    } finally {
      setIsResetting(false);
      setIsResetConfirmOpen(false);
    }
  };

  // Factory Reset / Wipe all data (exclusive for Master user)
  const confirmWipeAllData = async () => {
    setIsResetting(true);
    try {
      storageService.wipeAllData((currentUser?.role === 'admin' || currentUser?.role === 'admin_escola' || currentUser?.role === 'super_admin') ? currentUser : undefined);
      setClasses([]);
      setStudents([]);
      setAlerts([]);
      setInterventions([]);
      setSelectedClassId('');
      setSchoolInfo({
        schoolName: currentSchool?.name || 'Unidade Escolar',
        lastUpdated: new Date().toISOString(),
        totalStudents: 0,
        totalClasses: 0,
        activeAlertsCount: 0,
        activeCasesCount: 0,
      });
      await fetchData();
    } catch (e) {
      console.error('Erro ao executar reset geral:', e);
    } finally {
      setIsResetting(false);
      setIsWipeAllConfirmOpen(false);
      setWipeConfirmText('');
    }
  };

  const handleDeleteAllOpenCases = async () => {
    try {
      storageService.deleteOpenInterventions();
      await fetchData();
    } catch (e) {
      console.error('Erro ao excluir casos abertos:', e);
    }
  };

  const handleCreateCase = async (caseData: Partial<InterventionCase>) => {
    const sId = storageService.getActiveSchoolId();
    const todayLocal = getLocalTodayStr();
    const newCase: InterventionCase = {
      id: `int-${Date.now()}`,
      studentId: caseData.studentId || '',
      studentName: caseData.studentName || '',
      classId: caseData.classId || '',
      className: caseData.className || '',
      guardianName: caseData.guardianName || '',
      guardianPhone: caseData.guardianPhone || '',
      priority: caseData.priority || 'alta',
      stage: caseData.stage || 'alerta_inicial',
      openedAt: todayLocal,
      lastUpdatedAt: todayLocal,
      assignedPedagogue: caseData.assignedPedagogue || currentUser.name || 'Coordenação Pedagógica / PAAC',
      reason: caseData.reason || 'Infrequência escolar recorrente identificada',
      schoolId: sId,
      actionPlan: caseData.actionPlan || [
        'Contato telefônico e envio de notificação aos responsáveis via WhatsApp',
        'Pactuação de compromisso e retorno às aulas presenciais',
        'Encaminhamento ao Conselho Tutelar (FICAI) caso não haja comparecimento em 48h'
      ],
      actionLog: [
        {
          id: `act-${Date.now()}`,
          date: todayLocal,
          action: 'Abertura Formal do Caso de Busca Ativa',
          author: currentUser.name || 'Coordenação Pedagógica',
          notes: caseData.reason || 'Caso instaurado para acompanhamento pedagógico e garantia da frequência escolar.',
          result: 'Aguardando primeiro contato com os responsáveis.',
        }
      ]
    };

    const list = storageService.getInterventions(sId);
    list.unshift(newCase);
    storageService.setInterventions(list, sId);
    setInterventions(list);

    try {
      await firestoreService.saveIntervention(newCase, sId);
    } catch (err) {
      console.warn('Erro ao salvar caso no Firestore:', err);
    }
    const targetStudent = students.find(st => st.id === newCase.studentId);
    const tutorName = (targetStudent?.tutor || '').trim();
    const validTutorNameForNewCase =
      tutorName && tutorName.toLowerCase() !== 'não informado' && tutorName.toLowerCase() !== 'sem tutor'
        ? tutorName
        : '';
    publishSchoolNotification({
      schoolId: sId,
      category: 'busca_ativa',
      priority: newCase.priority === 'urgente_conselho' ? 'alta' : 'media',
      title: `Novo caso de Busca Ativa: ${newCase.studentName} (${newCase.className})`,
      message: `${newCase.reason.slice(0, 180)}`,
      createdBy: currentUser?.name || 'Gestão',
      createdByRole: currentUser?.role,
      targetRoles: GESTAO_ADMIN_ROLES,
      excludeActorName: currentUser?.name,
      actionModule: 'busca_ativa',
      actionSubTab: 'casos',
      actionLabel: 'Abrir Busca Ativa',
      referenceId: newCase.id,
    });
    if (validTutorNameForNewCase) {
      publishSchoolNotification({
        schoolId: sId,
        category: 'tutoria',
        priority: newCase.priority === 'urgente_conselho' ? 'alta' : 'media',
        title: `Novo caso de Busca Ativa (Tutorado): ${newCase.studentName} (${newCase.className})`,
        message: `${newCase.reason.slice(0, 180)}`,
        createdBy: currentUser?.name || 'Gestão',
        createdByRole: currentUser?.role,
        targetUserNames: [validTutorNameForNewCase],
        excludeActorName: currentUser?.name,
        actionModule: 'tutoria',
        actionSubTab: newCase.studentId,
        actionLabel: 'Abrir Tutoria',
        referenceId: newCase.studentId,
      });
    }
    await fetchData();
  };

  const handleAutoGenerateCasesFromRiskStudents = async (): Promise<number> => {
    const sId = storageService.getActiveSchoolId();
    const todayLocal = getLocalTodayStr();
    const existingCases = storageService.getInterventions(sId);
    const existingStudentIds = new Set(existingCases.map(c => c.studentId));
    
    // Identifica estudantes ativos em situação de atenção ou risco de infrequência
    let riskStudents = activeStudents.filter(
      s => (
        s.riskLevel === 'critico' ||
        s.riskLevel === 'alto' ||
        s.status === 'evasao_iminente' ||
        s.status === 'em_busca_ativa' ||
        s.status === 'alerta' ||
        (s.consecutiveAbsences && s.consecutiveAbsences >= 2) ||
        (s.totalAbsences && s.totalAbsences >= 2) ||
        (s.attendanceRate && s.attendanceRate <= 85)
      ) && !existingStudentIds.has(s.id)
    );

    // Se nenhum estiver com risco elevado, busca qualquer estudante ativo com histórico de faltas não justificadas
    if (riskStudents.length === 0) {
      riskStudents = activeStudents.filter(
        s => (
          (s.totalAbsences && s.totalAbsences > 0) ||
          (s.consecutiveAbsences && s.consecutiveAbsences > 0) ||
          (s.attendanceRate && s.attendanceRate < 100)
        ) && !existingStudentIds.has(s.id)
      );
    }

    if (riskStudents.length === 0) return 0;

    const newCases: InterventionCase[] = riskStudents.map(st => {
      const absences = st.consecutiveAbsences || st.totalAbsences || 1;
      const rate = st.attendanceRate ?? 75;
      const isUrgent = absences >= 4 || rate < 75 || st.riskLevel === 'critico';

      return {
        id: `int-${Date.now()}-${st.id}`,
        studentId: st.id,
        studentName: st.name,
        classId: st.classId,
        className: st.className,
        guardianName: st.guardianName || 'Responsável Legal',
        guardianPhone: st.guardianPhone || '',
        priority: isUrgent ? 'urgente_conselho' : 'alta',
        stage: 'alerta_inicial',
        openedAt: todayLocal,
        lastUpdatedAt: todayLocal,
        assignedPedagogue: currentUser?.name || 'Coordenação Pedagógica / PAAC',
        reason: `Gatilho de Busca Ativa (Resolução SEDUC 39/2023): ${absences} ausência(s) registrada(s). Frequência apurada: ${rate}%. ${st.vulnerabilityFactors?.join(', ') || ''}`.trim(),
        schoolId: sId,
        actionPlan: [
          'Contato telefônico e envio de notificação formal aos responsáveis via WhatsApp',
          'Agendamento de reunião presencial para acolhimento e pactuação de retorno',
          'Encaminhamento formal ao Conselho Tutelar (FICAI) caso persista a infrequência'
        ],
        actionLog: [
          {
            id: `act-${Date.now()}-${st.id}`,
            date: todayLocal,
            action: 'Identificação de Infrequência Escolar & Abertura de Caso',
            author: currentUser?.name || 'Coordenação Pedagógica / PAAC',
            notes: `Estudante com ${absences} ausência(s) e taxa de assiduidade de ${rate}%. Caso aberto para acompanhamento pedagógico contínuo.`,
            result: 'Aguardando contato inicial com os responsáveis.',
          }
        ]
      };
    });

    const updatedList = [...newCases, ...existingCases];
    storageService.setInterventions(updatedList, sId);
    setInterventions(updatedList);

    for (const c of newCases) {
      try {
        await firestoreService.saveIntervention(c, sId);
      } catch (e) {
        console.warn('Erro ao salvar caso no Firestore:', e);
      }
    }

    await fetchData();
    return newCases.length;
  };

  // Open alert modal for specific student
  const handleOpenAlertForStudent = (student: Student) => {
    if (currentUser?.role === 'professor') {
      setRoleRestrictionNotice('O perfil de Professor tem acesso restrito para lançamentos de chamada e não possui autorização para emitir alertas aos pais.');
      return;
    }
    setPreSelectedStudentForAlert(student);
    setIsNewAlertModalOpen(true);
  };

  // Resumo em tempo real das substituições escaladas para o usuário logado (professor/equipe)
  const mySubstitutionSummary = useMemo(() => {
    if (!currentUser || currentUser.isUniversal || currentUser.role === 'super_admin') {
      return {
        workspace: null as ReturnType<typeof storageService.getTimetableWorkspace> | null,
        unread: [] as ReturnType<typeof getUnreadUpcomingSubstitutions>,
        nextUpcoming: null as ReturnType<typeof getUnreadUpcomingSubstitutions>[number] | null,
        bannerSignature: '',
      };
    }
    const ws = storageService.getTimetableWorkspace(currentSchool.id);
    const unread = getUnreadUpcomingSubstitutions(ws, currentUser);
    const todayStr = getLocalTodayStr();
    const allUpcoming = getSubstitutionsForSubstitute(ws, currentUser).filter(s => s.date >= todayStr);
    const nextUpcoming = unread[0] || allUpcoming[0] || null;
    const bannerSignature = unread
      .map(u => `${u.id}:${u.notifiedAt || u.recordedAt || ''}:${u.activityUpdatedAt || ''}`)
      .join('|');
    return {
      workspace: ws,
      unread,
      nextUpcoming,
      bannerSignature,
    };
  }, [currentUser, currentSchool.id, timetableSyncVersion]);

  // Assinatura em tempo real de prazos, documentos de planejamento, síntese bimestral e Central de Alertas
  useEffect(() => {
    if (!currentUser || !isFirebaseVerified || currentUser.isUniversal || currentUser.role === 'super_admin') {
      setPlanningDeadlines([]);
      setPlanningDocuments([]);
      setSynthesisSheetsForReminders([]);
      setRawNotifications([]);
      setLiveToasts([]);
      notificationFeedInitializedRef.current = false;
      seenNotificationIdsRef.current = new Set();
      return;
    }

    notificationFeedInitializedRef.current = false;
    seenNotificationIdsRef.current = new Set();
    const activeCalYear =
      storageService.getSchoolCalendar(currentSchool.id)?.year || new Date().getFullYear();

    const u1 = planningFirestoreService.subscribeDeadlines(currentSchool.id, setPlanningDeadlines);
    const u2 = planningFirestoreService.subscribeDocuments(currentSchool.id, setPlanningDocuments);
    const u3 = sinteseFirestoreService.subscribeSheets(
      currentSchool.id,
      setSynthesisSheetsForReminders
    );
    const u4 = subscribeSchoolNotifications(currentSchool.id, items => {
      setRawNotifications(items);

      if (!notificationFeedInitializedRef.current) {
        items.forEach(n => seenNotificationIdsRef.current.add(n.id));
        notificationFeedInitializedRef.current = true;
        return;
      }

      const newlyArrived = items.filter(
        n =>
          !seenNotificationIdsRef.current.has(n.id) &&
          matchesAcademicYear(n.anoLetivo, activeAcademicYear) &&
          isNotificationForUser(n, currentUser) &&
          !isNotificationReadByUser(n, currentUser)
      );

      items.forEach(n => seenNotificationIdsRef.current.add(n.id));

      if (newlyArrived.length > 0) {
        const newest = newlyArrived[0];
        playNotificationChime(newest.priority);
        triggerDesktopBrowserNotification(newest.title, newest.message);
        setLiveToasts(prev => {
          const existingIds = new Set(prev.map(p => p.id));
          const merged = [...newlyArrived.filter(n => !existingIds.has(n.id)), ...prev];
          return merged.slice(0, 3);
        });
        newlyArrived.forEach(item => {
          window.setTimeout(() => {
            setLiveToasts(prev => prev.filter(t => t.id !== item.id));
          }, 8500);
        });
      }
    });

    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, [currentUser, isFirebaseVerified, isDemoMode, currentSchool.id]);

  // Notificações filtradas para o perfil/usuário logado e ano letivo ativo
  const userNotifications = useMemo(() => {
    if (!currentUser) return [];
    return rawNotifications.filter(
      n => matchesAcademicYear(n.anoLetivo, activeAcademicYear) && isNotificationForUser(n, currentUser)
    );
  }, [rawNotifications, currentUser, activeAcademicYear]);

  const unreadUserNotifications = useMemo(
    () => userNotifications.filter(n => !isNotificationReadByUser(n, currentUser)),
    [userNotifications, currentUser]
  );

  // Lembretes inteligentes calculados em tempo real (materiais, mediações, substituições, síntese, calendário)
  const smartReminders = useMemo(() => {
    if (!currentUser || currentUser.isUniversal || currentUser.role === 'super_admin') return [];
    const ws = storageService.getTimetableWorkspace(currentSchool.id, activeAcademicYear);
    const cal = storageService.getSchoolCalendar(currentSchool.id, activeAcademicYear);
    const cachedOc = lerCacheOcorrencias(currentSchool.id);
    const pendingMediationsCount =
      cachedOc && Array.isArray(cachedOc.registros)
        ? cachedOc.registros.filter(
            (r: any) =>
              matchesAcademicYear(r?.anoLetivo, activeAcademicYear) &&
              (!r.mediacao || !String(r.mediacao).trim())
          ).length
        : 0;
    const yearDeadlines = planningDeadlines.filter(d =>
      matchesAcademicYear(d.anoLetivo, activeAcademicYear)
    );
    const yearDocuments = planningDocuments.filter(d =>
      matchesAcademicYear(d.anoLetivo, activeAcademicYear)
    );
    const yearSynthesis = synthesisSheetsForReminders.filter(s =>
      matchesAcademicYear(s.anoLetivo, activeAcademicYear)
    );
    return computeSmartReminders({
      user: currentUser,
      school: currentSchool,
      classes,
      workspace: ws,
      calendar: cal,
      planningDeadlines: yearDeadlines,
      planningDocuments: yearDocuments,
      pendingMediationsCount,
      synthesisSheets: yearSynthesis,
    });
  }, [
    currentUser,
    currentSchool,
    activeAcademicYear,
    classes,
    planningDeadlines,
    planningDocuments,
    synthesisSheetsForReminders,
    timetableSyncVersion,
    syncVersion,
    remindersVersion,
  ]);

  const totalAlertCenterCount = unreadUserNotifications.length + smartReminders.length;
  const urgentAlertCenterCount =
    unreadUserNotifications.filter(n => n.priority === 'alta').length +
    smartReminders.filter(r => r.priority === 'alta').length;

  const latestAlertPreview = useMemo(() => {
    const firstNotif = unreadUserNotifications[0];
    if (firstNotif) return firstNotif.title;
    const firstRem = smartReminders[0];
    if (firstRem) return firstRem.title;
    return undefined;
  }, [unreadUserNotifications, smartReminders]);

  const schoolTeacherNamesForAlerts = useMemo(() => {
    const names = new Set<string>();
    const ws = storageService.getTimetableWorkspace(currentSchool.id, activeAcademicYear);
    (ws.teachers || []).forEach(t => {
      if (t.name?.trim()) names.add(t.name.trim());
    });
    storageService.getUsers(currentSchool.id, activeAcademicYear).forEach(u => {
      if (u.active && u.name?.trim() && u.role === 'professor') {
        names.add(u.name.trim());
      }
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [currentSchool.id, activeAcademicYear, timetableSyncVersion, syncVersion]);

  const handleNotificationAction = useCallback(
    (module: string, subTab?: string, referenceId?: string) => {
      const resolveTutoriaStudentId = (): string | null => {
        if (subTab && students.some(s => s.id === subTab)) return subTab;
        if (referenceId && students.some(s => s.id === referenceId)) return referenceId;
        if (referenceId) {
          const matchedCase = interventions.find(c => c.id === referenceId);
          if (matchedCase?.studentId) return matchedCase.studentId;
        }
        return null;
      };

      if (module === 'substituicoes') {
        openSubstitutionModal(subTab === 'deixar_atividade' ? 'deixar_atividade' : 'notificacoes');
        return;
      }
      if (module === 'multiplica') {
        setGradeCalendarioInitialTab('horario_multiplica');
        navigateTo({ activeModule: 'grade_calendario' });
        return;
      }
      if (module === 'planejamento') {
        const targetTab: PlanningTabId =
          subTab === 'coordenacao' || subTab === 'meu_guia'
            ? subTab
            : currentUser?.role === 'professor'
            ? 'meu_guia'
            : 'coordenacao';
        setPlanningInitialTab(targetTab);
        navigateTo({ activeModule: 'planejamento' });
        return;
      }
      if (module === 'ocorrencias') {
        if (subTab === 'tutorados') {
          setTutoriaInitialStudentId(resolveTutoriaStudentId());
          navigateTo({ activeModule: 'tutoria' });
          return;
        }
        const isProf = currentUser?.role === 'professor';
        if (!isProf && (subTab === 'consulta' || subTab === 'estatisticas')) {
          setRelatoriosInitialTab(subTab === 'consulta' ? 'dossies' : 'ocorrencias');
          navigateTo({ activeModule: 'relatorios' });
          return;
        }
        const targetSub = isProf
          ? subTab === 'devolutivas' || subTab === 'meus_registros' || subTab === 'registrar'
            ? subTab
            : 'devolutivas'
          : subTab || 'pendentes';
        navigateTo({ activeModule: 'ocorrencias', ocorrenciasSubTab: targetSub });
        return;
      }
      if (module === 'busca_ativa') {
        // Perfil professor não tem acesso às abas de Busca Ativa; redireciona para Tutoria (ficha do tutorado)
        if (currentUser?.role === 'professor') {
          setTutoriaInitialStudentId(resolveTutoriaStudentId());
          navigateTo({ activeModule: 'tutoria' });
          return;
        }
        navigateTo({
          activeModule: 'busca_ativa',
          subTabBuscaAtiva: subTab === 'casos' ? 'casos' : 'alertas',
        });
        return;
      }
      if (module === 'tutoria') {
        setTutoriaInitialStudentId(resolveTutoriaStudentId());
        navigateTo({ activeModule: 'tutoria' });
        return;
      }
      if (module === 'diario') {
        if (subTab === 'turmas') {
          const isAdminUser =
            currentUser?.role === 'admin' ||
            currentUser?.role === 'admin_escola' ||
            currentUser?.role === 'super_admin' ||
            Boolean(currentUser?.isUniversal);
          navigateTo(
            isAdminUser
              ? { activeModule: 'system_manager' }
              : { activeModule: 'diario', subTabDiario: 'hub' }
          );
          return;
        }
        navigateTo({
          activeModule: 'diario',
          subTabDiario:
            subTab === 'portaria' || subTab === 'chamada' || subTab === 'ausencias'
              ? subTab
              : 'hub',
        });
        return;
      }
      if (module === 'tablets') {
        // Perfil AOE não tem acesso ao módulo de Equipamentos/Tablets
        if (currentUser?.role === 'aoe') {
          navigateTo({ activeModule: 'inicio' });
          return;
        }
        navigateTo({ activeModule: 'tablets' });
        return;
      }
      if (module === 'grade_calendario') {
        if (subTab === 'calendario') {
          const canAccessSystemManager =
            currentUser?.role === 'admin' ||
            currentUser?.role === 'admin_escola' ||
            currentUser?.role === 'super_admin' ||
            currentUser?.isUniversal;
          if (canAccessSystemManager) {
            setSystemManagerInitialTab('calendario_letivo');
            navigateTo({ activeModule: 'system_manager' });
            return;
          }
        }
        const knownGradeTabs: ReadonlySet<string> = new Set([
          'hub',
          'matriz',
          'equipe',
          'atribuicao',
          'criterios',
          'distribuicao',
          'auditoria',
          'horarios_aoe',
          'grade',
          'por_turma',
          'por_professor',
          'paineis',
          'substituicoes',
          'horario_multiplica',
          'minhas_substituicoes',
          'roteiro_substituicoes',
        ]);
        setGradeCalendarioInitialTab(
          subTab && knownGradeTabs.has(subTab) ? (subTab as ActiveTimetableTab) : 'hub'
        );
        navigateTo({ activeModule: 'grade_calendario' });
        return;
      }
      if (module === 'relatorios') {
        setRelatoriosInitialTab(subTab || 'hub');
        navigateTo({ activeModule: 'relatorios' });
        return;
      }
      if (
        module === 'agenda_docente' ||
        module === 'sintese_bimestral' ||
        module === 'educacao_especial'
      ) {
        navigateTo({ activeModule: module });
      }
    },
    [currentUser?.role, navigateTo, openSubstitutionModal, students, interventions]
  );

  const planningAlertCount = useMemo(() => {
    if (!currentUser || currentUser.isUniversal || currentUser.role === 'super_admin') return 0;
    if (currentUser.role === 'aoe') return 0;
    const yearDeadlines = planningDeadlines.filter(
      d => matchesAcademicYear(d.anoLetivo, activeAcademicYear) && (d.tipoDocumento as string) !== 'guia_aprendizagem'
    );
    const yearDocuments = planningDocuments.filter(
      d => matchesAcademicYear(d.anoLetivo, activeAcademicYear) && (d.tipo as string) !== 'guia_aprendizagem'
    );
    if (yearDeadlines.length === 0 && yearDocuments.length === 0) return 0;
    const ws = storageService.getTimetableWorkspace(currentSchool.id, activeAcademicYear);
    const assigns = extractTeacherAssignments(ws, classes);
    const isProf = currentUser.role === 'professor';
    const summary = computePlanningCompliance({
      deadlines: yearDeadlines,
      documents: yearDocuments,
      assignments: assigns,
      filterTeacherUser: isProf ? currentUser : null,
    });
    return isProf
      ? summary.overdueCount + summary.adjustmentRequestedCount
      : summary.overdueCount + summary.awaitingReviewCount;
  }, [
    currentUser,
    currentSchool.id,
    activeAcademicYear,
    classes,
    planningDeadlines,
    planningDocuments,
    timetableSyncVersion,
  ]);

  const handleOpenPlanningAlerts = useCallback(() => {
    if (!currentUser) return;
    const targetTab: PlanningTabId =
      currentUser.role === 'professor' ? 'meu_guia' : 'coordenacao';
    setPlanningInitialTab(targetTab);
    navigateTo({ activeModule: 'planejamento' });
  }, [currentUser, navigateTo]);

  const handleAcknowledgeBannerSubstitutions = async (ids?: string[]) => {
    if (!mySubstitutionSummary.workspace) return;
    const targetIds = ids && ids.length > 0 ? ids : mySubstitutionSummary.unread.map(u => u.id);
    if (targetIds.length === 0) return;
    setIsAcknowledgingBannerSub(true);
    try {
      acknowledgeSubstitutionsInWorkspace(mySubstitutionSummary.workspace, targetIds, currentSchool.id);
      setTimetableSyncVersion(v => v + 1);
    } finally {
      setIsAcknowledgingBannerSub(false);
    }
  };

  // Se nenhum usuário estiver logado ou a conta Google não estiver verificada, exibe a tela de Login como página inicial
  if (!currentUser || !isFirebaseVerified) {
    return (
      <LoginScreen
        onLoginSuccess={handleLoginSuccess}
        firebaseUser={firebaseUser}
        authReady={authReady}
        schools={schools}
      />
    );
  }

  // Calculate high-level summary metrics
  const avgAttendanceOverall = monthlyReport ? monthlyReport.averageAttendanceRate : 88.4;

  const activePersonaRenderKey = isDemoMode
    ? `sandbox-demo-${activeAcademicYear}-${demoViewRole}-${demoViewRole === 'professor' ? activeDemoSimulatedTeacher?.id || 'default' : 'role'}`
    : `live-${currentSchool.id}-${activeAcademicYear}`;

  return (
    <AcademicYearProvider
      activeYear={activeAcademicYear}
      onChangeYear={handleChangeAcademicYear}
      school={currentSchool}
      currentUser={currentUser}
    >
    <div className="min-h-screen bg-slate-50 flex flex-col font-sans text-slate-900">
      {/* Barra Superior Fixa do Modo Simulação */}
      {isDemoMode && isDemoModeActive() && (
        <SimulationControlBar
          activeRole={demoViewRole}
          onChangeRole={handleChangeDemoViewRole}
          onExitSimulation={handleExitDemoSimulation}
          demoTeachers={demoSimulatedTeachers}
          selectedTeacherId={activeDemoSimulatedTeacher?.id || null}
          onChangeSimulatedTeacher={handleChangeDemoSimulatedTeacher}
          activeAcademicYear={activeAcademicYear}
          onChangeAcademicYear={handleChangeAcademicYear}
          isArchived2026={isAcademicYearArchived(currentSchool, 2026)}
        />
      )}

      {/* Unified Primary Header with EduScope 360 brand, enabled school modules, and history-based Back button */}
      <Header
        schoolName={currentSchool.name}
        currentUser={currentUser}
        currentSchool={currentSchool}
        activeModule={activeModule}
        subTabDiario={subTabDiario}
        activeAcademicYear={activeAcademicYear}
        onChangeAcademicYear={handleChangeAcademicYear}
        masterActingRole={masterActingRole}
        onChangeMasterActingRole={handleChangeMasterActingRole}
        isDemoMode={isDemoMode}
        onNavigate={handleNavigateFromHome}
        onOpenSchoolSelector={() => setIsSchoolSelectorOpen(true)}
        onOpenMasterPanel={() => navigateTo({ activeModule: 'system_manager' })}
        onLogout={handleLogout}
        onOpenSeducReport={() => setIsSeducReportModalOpen(true)}
        onExportOfflineBackup={handleExportOfflineBackup}
        onOpenRestoreBackup={handleOpenRestoreBackupModal}
        onOpenUserManual={() => setIsUserManualModalOpen(true)}
        onSyncData={handleSyncData}
        isSyncing={isSyncing}
        syncMessage={syncMessage}
        onGoBack={handleGoBack}
        onGoHome={handleGoHome}
        canGoBack={navHistory.length > 0}
        previousSectionLabel={previousSectionLabel}
        breadcrumb={getBreadcrumbText()}
        substitutionNotificationCount={mySubstitutionSummary.unread.length}
        onOpenSubstitutionNotifications={() => openSubstitutionModal('notificacoes')}
        planningAlertCount={planningAlertCount}
        onOpenPlanningAlerts={handleOpenPlanningAlerts}
        notificationCount={totalAlertCenterCount}
        urgentNotificationCount={urgentAlertCenterCount}
        onOpenNotifications={() => setIsNotificationDrawerOpen(true)}
        connectionSyncState={connectionSyncState}
        onOpenFirebaseStatus={() => setIsFirebaseStatusModalOpen(true)}
      />

      {/* Main Container Area — key garante remontagem limpa ao entrar/sair do Modo Simulação e ao alternar Professor Simulado */}
      <main
        key={activePersonaRenderKey}
        className="flex-1 w-full max-w-none px-3 sm:px-5 lg:px-8 py-5 sm:py-6"
      >
        {/* Banner de Sincronização em Tempo Real com o Firebase */}
        {syncNotification && (
          <div
            className={`mb-5 p-4 rounded-2xl border flex items-start justify-between shadow-xs animate-in fade-in slide-in-from-top-2 duration-200 ${
              syncNotification.type === 'success'
                ? 'bg-emerald-50/90 border-emerald-300 text-emerald-900'
                : 'bg-amber-50/90 border-amber-300 text-amber-900'
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-xl shrink-0 mt-0.5 ${
                  syncNotification.type === 'success'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-amber-600 text-white shadow-xs'
                }`}
              >
                <Database className="w-5 h-5" />
              </div>
              <div>
                <p className="font-bold text-sm flex items-center gap-2">
                  <span>{syncNotification.message}</span>
                  <span className="text-[10px] bg-white/70 px-2 py-0.5 rounded-full font-mono border border-current">
                    Firebase Cloud
                  </span>
                </p>
                {syncNotification.details && (
                  <p className="text-xs text-slate-700 mt-0.5 leading-relaxed">
                    {syncNotification.details}
                  </p>
                )}
              </div>
            </div>
            <button
              onClick={() => setSyncNotification(null)}
              className="p-1 rounded-lg hover:bg-black/5 text-slate-500 cursor-pointer transition-colors"
              aria-label="Fechar notificação"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Indicador de Carregamento Firebase ao Logar */}
        {firebaseLoginSyncing && (
          <div className="mb-4 py-2.5 px-4 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs font-semibold flex items-center gap-2 animate-pulse">
            <Database className="w-4 h-4 animate-spin text-indigo-600" />
            <span>Conectando diretamente à base de dados centralizada do Firebase e sincronizando dados da escola...</span>
          </div>
        )}

        {/* Banner de Notificação em Tempo Real: Professor Escalado para Substituição */}
        {!currentUser.isUniversal &&
          currentUser.role !== 'super_admin' &&
          mySubstitutionSummary.unread.length > 0 &&
          mySubstitutionSummary.bannerSignature !== dismissedSubBannerSig &&
          mySubstitutionSummary.workspace && (
            <div className="mb-5 rounded-2xl border-2 border-amber-300 bg-gradient-to-r from-amber-50 via-white to-orange-50/70 p-4 shadow-sm">
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="p-2.5 rounded-xl bg-amber-500 text-white shrink-0 shadow-xs relative">
                    <Bell className="w-5 h-5" />
                    <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-rose-600 text-white text-[10px] font-extrabold flex items-center justify-center border-2 border-white">
                      {mySubstitutionSummary.unread.length}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <p className="text-sm font-extrabold text-amber-950 flex flex-wrap items-center gap-2">
                        <span>
                          Você foi escalado(a) para {mySubstitutionSummary.unread.length}{' '}
                          {mySubstitutionSummary.unread.length === 1 ? 'substituição' : 'substituições'}
                        </span>
                        <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-200/80 text-amber-900">
                          Aguardando ciência
                        </span>
                      </p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Confira o dia, aula, turma e a atividade deixada pelo professor ausente.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {mySubstitutionSummary.unread.slice(0, 2).map(sub => {
                        const relBadge = getRelativeDateBadge(sub.date);
                        const effectiveAct = resolveEffectiveActivityForSubstitution(sub, mySubstitutionSummary.workspace);
                        return (
                          <div
                            key={sub.id}
                            className="rounded-xl border border-amber-200 bg-white/95 p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <span className="inline-flex items-center gap-1 text-xs font-extrabold text-slate-900">
                                <Calendar className="w-3.5 h-3.5 text-amber-600" />
                                {formatBrDateWithWeekday(sub.date)}
                              </span>
                              {relBadge && (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase ${
                                    relBadge === 'HOJE'
                                      ? 'bg-rose-600 text-white'
                                      : 'bg-amber-100 text-amber-900 border border-amber-300'
                                  }`}
                                >
                                  {relBadge}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-800 border border-indigo-200">
                                <Clock className="w-3 h-3" />
                                {sub.periodLabel || `${sub.periodNumber}ª aula`}
                                {(() => {
                                  const range = getPeriodTimeRange(mySubstitutionSummary.workspace!, sub.periodId, sub.periodNumber);
                                  return range ? ` (${range})` : '';
                                })()}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white">
                                Turma: {sub.className}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200">
                                {sub.discipline}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600">
                              Substituindo: <strong className="text-slate-800">{sub.absentTeacherName}</strong>
                            </p>
                            {effectiveAct.instructions ? (
                              <div className="pt-1 border-t border-slate-100 flex items-start gap-1.5 text-[11px] text-emerald-900">
                                <BookOpen className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                                <p className="line-clamp-2">
                                  <span className="font-bold">Atividade:</span> {effectiveAct.instructions}
                                </p>
                              </div>
                            ) : (
                              <p className="pt-1 border-t border-slate-100 text-[11px] text-slate-500 italic">
                                Sem atividade específica cadastrada pelo professor ausente até o momento.
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {mySubstitutionSummary.unread.length > 2 && (
                      <p className="text-[11px] font-bold text-amber-800">
                        + {mySubstitutionSummary.unread.length - 2} outra(s) substituição(ões) pendente(s) de ciência.
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-row lg:flex-col items-center lg:items-end justify-end gap-2 shrink-0">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isAcknowledgingBannerSub}
                      onClick={() => handleAcknowledgeBannerSubstitutions()}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold flex items-center gap-1.5 shadow-xs cursor-pointer transition-colors"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{isAcknowledgingBannerSub ? 'Confirmando...' : 'Confirmar Ciência'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openSubstitutionModal('notificacoes')}
                      className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer transition-colors"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Ver Detalhes / Roteiro</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDismissedSubBannerSig(mySubstitutionSummary.bannerSignature)}
                      className="p-1.5 rounded-lg hover:bg-amber-100 text-amber-800 cursor-pointer transition-colors"
                      title="Minimizar aviso (continua disponível no sino do topo)"
                      aria-label="Minimizar notificação de substituição"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

        {/* ========================================================================= */}
        {/* TELA INICIAL (DASHBOARD PERSONALIZADO POR PERFIL DA UNIDADE ESCOLAR)      */}
        {/* ========================================================================= */}
        {activeModule === 'inicio' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <DashboardHome
            currentUser={currentUser}
            currentSchool={currentSchool}
            onOpenSchoolSelector={() => setIsSchoolSelectorOpen(true)}
            classes={classes}
            students={visibleActiveStudents}
            alerts={alerts}
            interventions={interventions}
            averageAttendance={avgAttendanceOverall}
            criticalStudentsCount={criticalStudentsTotal}
            onNavigate={handleNavigateFromHome}
            onSelectStudent={(student) => setSelectedStudentDetailId(student.id)}
            onOpenStudentRegistration={() => setIsRegistrationModalOpen(true)}
            onOpenSeducReport={() => setIsSeducReportModalOpen(true)}
            onOpenFirebaseStatus={() => setIsFirebaseStatusModalOpen(true)}
            onOpenSubstitutionNotifications={openSubstitutionModal}
            unreadSubstitutionsCount={mySubstitutionSummary.unread.length}
            nextUpcomingSubstitution={mySubstitutionSummary.nextUpcoming}
            planningAlertCount={planningAlertCount}
            totalAlertCenterCount={totalAlertCenterCount}
            urgentAlertCenterCount={urgentAlertCenterCount}
            latestAlertPreview={latestAlertPreview}
            onOpenNotificationCenter={() => setIsNotificationDrawerOpen(true)}
            activeAcademicYear={activeAcademicYear}
            onChangeAcademicYear={handleChangeAcademicYear}
            syncVersion={syncVersion}
          />
        )}

        <Suspense fallback={<ModuleLoadingFallback />}>
        {/* ========================================================================= */}
        {/* MÓDULO 1: DIÁRIO & PORTARIA (MENU PADRONIZADO)                            */}
        {/* ========================================================================= */}
        {activeModule === 'diario' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (() => {
          const isProf = currentUser.role === 'professor';
          const effectiveDiarioTab =
            isProf && (subTabDiario === 'chamada' || subTabDiario === 'portaria')
              ? 'hub'
              : subTabDiario;

          const diarioTabs: ModuleTabItem[] = [
            ...(!isProf
              ? [
                  {
                    id: 'chamada',
                    label: 'Frequência Diária',
                    description:
                      'Chamada rápida por exceção para levantar ausências do dia e acionar a Busca Ativa.',
                    tone: 'indigo' as const,
                    icon: <UserCheck className="w-5 h-5" />,
                    onPrefetch: modulePrefetch.chamada,
                  },
                  {
                    id: 'portaria',
                    label: 'Entradas & Saídas',
                    description:
                      'Entradas tardias sincronizadas com a chamada e saídas antecipadas com conferência de responsáveis.',
                    tone: 'blue' as const,
                    icon: <DoorOpen className="w-5 h-5" />,
                    onPrefetch: modulePrefetch.portaria,
                  },
                ]
              : []),
            {
              id: 'ausencias',
              label: 'Ausências do Dia',
              description:
                'Consulta somente leitura de ausentes, atrasos, saídas antecipadas e atestados ativos.',
              tone: 'emerald' as const,
              icon: <FileText className="w-5 h-5" />,
              onPrefetch: modulePrefetch.ausencias,
            },
          ];

          return (
            <div className="space-y-4">
              <ModuleHeaderShell
                icon={<UserCheck className="w-5 h-5" />}
                title="Frequência Diária & Entradas/Saídas"
                helpTitle="Frequência Diária & Entradas/Saídas"
                helpContent="Centralize a Frequência Diária (chamada rápida por exceção), registros de Entradas & Saídas sincronizados automaticamente e consulta leve para professores."
                tabs={diarioTabs}
                activeTabId={effectiveDiarioTab}
                onSelectTab={id =>
                  navigateTo({ activeModule: 'diario', subTabDiario: id as typeof subTabDiario })
                }
              />

              {effectiveDiarioTab === 'chamada' && !isProf && (
                <RealTimeAttendance
                  classes={classes}
                  selectedClassId={selectedClassId}
                  onSelectClass={handleSelectClass}
                  students={activeStudents}
                  currentUser={currentUser}
                  timetableSyncVersion={timetableSyncVersion}
                  onSaveAttendance={handleSaveAttendance}
                  onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
                  onManualAlert={handleOpenAlertForStudent}
                  onGoToAlerts={() => {
                    setBuscaAtivaRondaFilter(null);
                    navigateTo({ activeModule: 'busca_ativa', subTabBuscaAtiva: 'alertas' });
                  }}
                  onOpenBuscaAtivaFiltered={(studentIds, dateStr) => {
                    setBuscaAtivaRondaFilter({ studentIds, date: dateStr });
                    navigateTo({ activeModule: 'busca_ativa', subTabBuscaAtiva: 'alertas' });
                  }}
                />
              )}

              {effectiveDiarioTab === 'portaria' && !isProf && (
                <GatePassManager
                  students={activeStudents}
                  classes={classes}
                  operatorName={currentUser.name}
                  onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
                  onAttendanceSynced={fetchData}
                />
              )}

              {effectiveDiarioTab === 'ausencias' && (
                <TeacherAbsenceView
                  classes={classes}
                  students={visibleActiveStudents}
                  teacherName={currentUser.name}
                  currentUser={currentUser}
                  onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
                />
              )}
            </div>
          );
        })()}

        {/* ========================================================================= */}
        {/* MÓDULO 2A: BUSCA ATIVA ESCOLAR (MENU PADRONIZADO)                         */}
        {/* ========================================================================= */}
        {activeModule === 'busca_ativa' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (() => {
          const isAoeUser = currentUser.role === 'aoe';
          const effectiveBuscaTab = isAoeUser && subTabBuscaAtiva === 'casos' ? 'alertas' : subTabBuscaAtiva;
          const canAccessBuscaCasos =
            currentUser.role === 'gestao_paac' ||
            currentUser.role === 'admin' ||
            currentUser.role === 'admin_escola';
          const canAccessBuscaAlertas = canAccessBuscaCasos || isAoeUser;

          const activeInterventionsCount = interventions.filter(
            c => c.stage !== 'reintegrado' && c.stage !== 'encerrado'
          ).length;

          const buscaTabs: ModuleTabItem[] = [
            {
              id: 'alertas',
              label: 'Alertas WhatsApp',
              description:
                'Notificação via WhatsApp para responsáveis sobre faltas do dia e histórico de respostas.',
              tone: 'emerald',
              icon: <Smartphone className="w-5 h-5" />,
              badge: alerts.length > 0 ? `${alerts.length} envios` : undefined,
              onPrefetch: modulePrefetch.alertas,
            },
            ...(canAccessBuscaCasos
              ? [
                  {
                    id: 'casos',
                    label: 'Casos Busca Ativa',
                    description:
                      'Acompanhamento de casos críticos, etapas FICAI, reuniões e Conselho Tutelar.',
                    tone: 'rose' as const,
                    icon: <ShieldAlert className="w-5 h-5" />,
                    badge: activeInterventionsCount > 0 ? `${activeInterventionsCount} ativos` : undefined,
                    badgeTone: (activeInterventionsCount > 0 ? 'danger' : 'neutral') as 'danger' | 'neutral',
                    onPrefetch: modulePrefetch.casos,
                  },
                ]
              : []),
          ];

          return (
            <div className="space-y-4">
              <ModuleHeaderShell
                icon={<ShieldAlert className="w-5 h-5" />}
                title="Busca Ativa"
                helpTitle="Busca Ativa Escolar"
                helpContent="Acompanhe faltas diárias com envio de comunicados às famílias e gerencie os casos de Busca Ativa com medidas legais e rede protetiva (Conselho Tutelar, CRAS/CREAS, Ministério Público e FICAI)."
                tabs={buscaTabs}
                activeTabId={effectiveBuscaTab}
                onSelectTab={id =>
                  navigateTo({
                    activeModule: 'busca_ativa',
                    subTabBuscaAtiva: id as typeof subTabBuscaAtiva,
                  })
                }
              />

              {effectiveBuscaTab === 'alertas' && canAccessBuscaAlertas && (
                <AlertsManager
                  alerts={alerts}
                  onUpdateAlertStatus={handleUpdateAlertStatus}
                  onOpenNewAlertModal={() => {
                    setPreSelectedStudentForAlert(null);
                    setIsNewAlertModalOpen(true);
                  }}
                  onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
                  students={students}
                  classes={classes}
                  currentUser={currentUser}
                  onSendAlertDirect={async (alertData) => {
                    await handleSendManualAlert(alertData);
                  }}
                  onRefresh={fetchData}
                  rondaFilterStudentIds={buscaAtivaRondaFilter?.studentIds || null}
                  rondaFilterDate={buscaAtivaRondaFilter?.date || null}
                  onClearRondaFilter={() => setBuscaAtivaRondaFilter(null)}
                />
              )}

              {effectiveBuscaTab === 'casos' && canAccessBuscaCasos && (
                <InterventionsManager
                  cases={interventions}
                  students={activeStudents}
                  classes={classes}
                  alerts={alerts}
                  currentUser={currentUser}
                  onAddAction={handleAddInterventionAction}
                  onCreateCase={handleCreateCase}
                  onAutoGenerateCasesFromRiskStudents={handleAutoGenerateCasesFromRiskStudents}
                  onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
                  onGenerateAIPlan={handleGenerateAIPlan}
                  isGeneratingAI={isGeneratingAI}
                  aiPlanResult={aiPlanResult}
                  aiQuotaStatus={aiQuotaStatus}
                  onRefresh={fetchData}
                  onDeleteAllOpenCases={handleDeleteAllOpenCases}
                  onVerifyGoogleSession={handleVerifyGoogleSessionForSensitiveData}
                />
              )}
            </div>
          );
        })()}

        {/* ========================================================================= */}
        {/* MÓDULO 2B: OCORRÊNCIAS ESCOLARES & MEDIAÇÃO (MENU PADRONIZADO)            */}
        {/* ========================================================================= */}
        {activeModule === 'ocorrencias' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <div className="space-y-4 animate-in fade-in duration-200">
            <OcorrenciasManager
              key={`ocorrencias_${currentSchool.id}_${activeAcademicYear}`}
              currentUser={currentUser}
              classes={classes}
              students={visibleActiveStudents}
              initialTab={ocorrenciasSubTab || 'hub'}
              resetToHubKey={moduleHubResetTick}
            />
          </div>
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 3: AGENDAMENTO DE TABLETS (OPERADORES ESCOLARES)                  */}
        {/* ========================================================================= */}
        {activeModule === 'tablets' &&
          !currentUser.isUniversal &&
          currentUser.role !== 'super_admin' &&
          currentUser.role !== 'aoe' && (
          <TabletsManager
            key={`tablets_${currentSchool.id}_${activeAcademicYear}`}
            schoolId={currentSchool.id}
            currentUser={currentUser}
            classes={classes}
            students={activeStudents}
            calendar={storageService.getSchoolCalendar(currentSchool.id, activeAcademicYear)}
            activeAcademicYear={activeAcademicYear}
            resetToHubKey={moduleHubResetTick}
          />
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 3B: GRADE CURRICULAR, GERADOR DE HORÁRIOS & CALENDÁRIO LETIVO      */}
        {/* ========================================================================= */}
        {activeModule === 'grade_calendario' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <CurriculumCalendarModule
            key={`grade_${currentSchool.id}`}
            currentUser={currentUser}
            school={currentSchool}
            classes={classes}
            activeAcademicYear={activeAcademicYear}
            onChangeAcademicYear={handleChangeAcademicYear}
            initialTab={gradeCalendarioInitialTab}
            onRefresh={() => {
              setTimetableSyncVersion(v => v + 1);
              fetchData();
            }}
            resetToHubKey={moduleHubResetTick}
          />
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 3C: PLANEJAMENTO PEDAGÓGICO (CURRÍCULO PRIORIZADO + 3 DOCUMENTOS)  */}
        {/* ========================================================================= */}
        {activeModule === 'planejamento' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <PlanningModule
            key={`plan_${currentSchool.id}_${activeAcademicYear}`}
            schoolId={currentSchool.id}
            school={currentSchool}
            currentUser={currentUser}
            classes={classes}
            students={activeStudents}
            workspace={storageService.getTimetableWorkspace(currentSchool.id, activeAcademicYear)}
            calendar={storageService.getSchoolCalendar(currentSchool.id, activeAcademicYear)}
            activeAcademicYear={activeAcademicYear}
            initialTab={planningInitialTab}
            resetToHubKey={moduleHubResetTick}
          />
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 3D: AGENDA DOCENTE (REGISTRO LIVRE PELO PROFESSOR)                 */}
        {/* ========================================================================= */}
        {activeModule === 'agenda_docente' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <TeacherAgendaModule
            key={`agenda_${currentSchool.id}_${activeAcademicYear}`}
            schoolId={currentSchool.id}
            schoolName={currentSchool.name}
            currentUser={currentUser}
            classes={classes}
            students={students}
            workspace={storageService.getTimetableWorkspace(currentSchool.id, activeAcademicYear)}
            calendarEvents={storageService.getSchoolCalendar(currentSchool.id, activeAcademicYear)?.events || []}
            activeAcademicYear={activeAcademicYear}
            onOpenTutoria={() => navigateTo({ activeModule: 'tutoria' })}
            resetToHubKey={moduleHubResetTick}
          />
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 3E: SÍNTESE BIMESTRAL (MÉDIAS, SALA DO FUTURO & CONSELHO)          */}
        {/* ========================================================================= */}
        {activeModule === 'sintese_bimestral' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <BimesterSynthesisModule
            key={`sintese_${currentSchool.id}_${activeAcademicYear}`}
            schoolId={currentSchool.id}
            schoolName={currentSchool.name}
            currentUser={currentUser}
            classes={classes}
            students={students}
            workspace={storageService.getTimetableWorkspace(currentSchool.id, activeAcademicYear)}
            calendar={storageService.getSchoolCalendar(currentSchool.id, activeAcademicYear)}
            activeAcademicYear={activeAcademicYear}
            resetToHubKey={moduleHubResetTick}
          />
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 3F: TUTORIA PEI (MEUS TUTORADOS, PROJETO DE VIDA E ATENDIMENTOS)   */}
        {/* ========================================================================= */}
        {activeModule === 'tutoria' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <TutoriaModule
            key={`tutoria_${currentSchool.id}_${activeAcademicYear}`}
            schoolId={currentSchool.id}
            currentSchool={currentSchool}
            currentUser={currentUser}
            classes={classes}
            students={students}
            interventions={interventions}
            activeAcademicYear={activeAcademicYear}
            onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
            onStudentsUpdated={updated => setStudents(updated)}
            initialStudentId={tutoriaInitialStudentId}
            resetToHubKey={moduleHubResetTick}
          />
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 3G: EDUCAÇÃO ESPECIAL (INCLUSÃO, AEE, PAEE E GUIA DUA)            */}
        {/* ========================================================================= */}
        {activeModule === 'educacao_especial' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <EducacaoEspecialModule
            key={`edu_especial_${currentSchool.id}_${activeAcademicYear}`}
            schoolId={currentSchool.id}
            currentSchool={currentSchool}
            currentUser={currentUser}
            classes={classes}
            students={students}
            workspace={storageService.getTimetableWorkspace(currentSchool.id, activeAcademicYear)}
            teacherSchedules={storageService.getTeacherSchedules(currentSchool.id, activeAcademicYear)}
            activeAcademicYear={activeAcademicYear}
            onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
            onStudentsUpdated={updated => setStudents(updated)}
            resetToHubKey={moduleHubResetTick}
          />
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 4: RELATÓRIOS & ESTRATÉGICO (OPERADORES ESCOLARES)                */}
        {/* ========================================================================= */}
        {activeModule === 'relatorios' && !currentUser.isUniversal && currentUser.role !== 'super_admin' && (
          <MonthlyReport
            key={`rel_${currentSchool.id}_${activeAcademicYear}`}
            report={monthlyReport}
            classes={classes}
            students={activeStudents}
            allStudents={students}
            alerts={alerts}
            interventions={interventions}
            currentUser={currentUser}
            currentSchool={currentSchool}
            schools={schools}
            activeAcademicYear={activeAcademicYear}
            onSelectMonth={monthIndex => setSelectedMonthIndex(monthIndex)}
            selectedMonthIndex={selectedMonthIndex}
            onRefreshData={fetchData}
            onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
            initialTab={relatoriosInitialTab as any}
            resetToHubKey={moduleHubResetTick}
          />
        )}

        {/* ========================================================================= */}
        {/* MÓDULO 5: GERENCIADOR DO SISTEMA (PERFIL MASTER OU ADMIN DA ESCOLA)      */}
        {/* ========================================================================= */}
        {(activeModule === 'system_manager' || currentUser.role === 'super_admin' || currentUser.isUniversal) && (currentUser.role === 'admin' || currentUser.role === 'admin_escola' || currentUser.role === 'super_admin' || currentUser.isUniversal) && (
          <SystemConfigManager
            currentUser={currentUser}
            classes={classes}
            students={students}
            currentSchool={currentSchool}
            schools={schools}
            activeAcademicYear={activeAcademicYear}
            onSelectSchool={handleSwitchSchool}
            onChangeAcademicYear={handleChangeAcademicYear}
            onNavigateToModule={async (targetModule, targetYear) => {
              if (
                typeof targetYear === 'number' &&
                targetYear !== activeAcademicYear &&
                (targetYear !== 2027 || canUserAccessYear2027(currentSchool, currentUser))
              ) {
                await handleChangeAcademicYear(targetYear);
              }
              handleNavigateFromHome(targetModule);
            }}
            onSchoolUpdated={updatedSchool => {
              syncSchoolArchivedYears(updatedSchool);
              setSchools(prev => prev.map(s => (s.id === updatedSchool.id ? updatedSchool : s)));
              if (updatedSchool.id === currentSchool.id) {
                setCurrentSchool(updatedSchool);
              }
            }}
            onRefresh={() => {
              setTimetableSyncVersion(v => v + 1);
              fetchData();
            }}
            onOpenStudentRegistration={() => setIsRegistrationModalOpen(true)}
            onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
            onOpenCalendarModule={() => {
              setSystemManagerInitialTab('calendario_letivo');
              navigateTo({ activeModule: 'system_manager' });
            }}
            onOpenWhatsAppIntegration={() => setIsWhatsAppModalOpen(true)}
            onOpenResetAllModal={() => {
              setWipeConfirmText('');
              setIsWipeAllConfirmOpen(true);
            }}
            onOpenFirebaseStatus={() => setIsFirebaseStatusModalOpen(true)}
            onStartDemoSimulation={handleStartDemoSimulation}
            onExportOfflineBackup={handleExportOfflineBackup}
            onOpenRestoreBackup={handleOpenRestoreBackupModal}
            onOpenNotifications={() => setIsNotificationDrawerOpen(true)}
            notificationCount={totalAlertCenterCount}
            urgentNotificationCount={urgentAlertCenterCount}
            isDemoMode={isDemoMode}
            initialSubTab={systemManagerInitialTab}
            resetToHubKey={moduleHubResetTick}
          />
        )}
        </Suspense>
      </main>

      <Suspense fallback={null}>
        {/* Relatório Oficial de Acompanhamento Escolar (Frequência, Ocorrências, Mediação e Assinaturas) */}
        {isSeducReportModalOpen && (
          <SeducContingencyReportModal
            isOpen={isSeducReportModalOpen}
            onClose={() => setIsSeducReportModalOpen(false)}
            classes={classes}
            students={activeStudents}
            currentSchool={currentSchool}
            currentUser={currentUser}
          />
        )}

        {/* Student Registration Modal */}
        {isRegistrationModalOpen && (
          <StudentRegistrationModal
            isOpen={isRegistrationModalOpen}
            onClose={() => setIsRegistrationModalOpen(false)}
            classes={classes}
            currentUser={currentUser}
            onStudentRegistered={fetchData}
            onOpenStudentDetail={id => setSelectedStudentDetailId(id)}
          />
        )}

        {/* WhatsApp Integration Modal */}
        {isWhatsAppModalOpen && (
          <WhatsAppIntegrationModal
            isOpen={isWhatsAppModalOpen}
            onClose={() => setIsWhatsAppModalOpen(false)}
          />
        )}

        {/* Student Details Drawer */}
        {selectedStudentDetailId && (
          <StudentDetailModal
            studentId={selectedStudentDetailId}
            onClose={() => setSelectedStudentDetailId(null)}
            onOpenManualAlert={handleOpenAlertForStudent}
            onStudentDeleted={fetchData}
            currentUser={currentUser}
            onVerifyGoogleSession={handleVerifyGoogleSessionForSensitiveData}
            readOnlyMode={activeModule === 'diario'}
          />
        )}

        {/* New Manual Alert Modal */}
        {isNewAlertModalOpen && (
          <NewAlertModal
            isOpen={isNewAlertModalOpen}
            onClose={() => {
              setIsNewAlertModalOpen(false);
              setPreSelectedStudentForAlert(null);
            }}
            students={visibleActiveStudents}
            preSelectedStudent={preSelectedStudentForAlert}
            onSendAlert={handleSendManualAlert}
          />
        )}

        {/* Automated Alert Trigger Notification Modal */}
        {automatedAlertsTriggered.length > 0 && (
          <AutomatedAlertTriggerModal
            alerts={automatedAlertsTriggered}
            onClose={() => setAutomatedAlertsTriggered([])}
            onGoToAlerts={() => {
              navigateTo({ activeModule: 'busca_ativa', subTabBuscaAtiva: 'alertas' });
            }}
            onGoToInterventions={() => {
              navigateTo({ activeModule: 'busca_ativa', subTabBuscaAtiva: 'casos' });
            }}
          />
        )}
      </Suspense>

      {/* Modal de Confirmação para Restaurar Base Padrão */}
      {isResetConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center mx-auto mb-4 shadow-xs">
              <RotateCcw className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900 text-center">
              Restaurar Base de Dados Padrão
            </h3>
            <p className="text-xs text-slate-600 text-center mt-2 leading-relaxed">
              Deseja restaurar a base de dados da unidade <strong>{currentSchool?.name || 'Unidade Escolar'}</strong> para os dados padrão iniciais?
            </p>
            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsResetConfirmOpen(false)}
                disabled={isResetting}
                className="flex-1 py-2.5 px-4 rounded-xl border border-slate-300 text-slate-700 font-semibold text-xs hover:bg-slate-50 transition-all cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmResetData}
                disabled={isResetting}
                className="flex-1 py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {isResetting ? (
                  <span>Restaurando...</span>
                ) : (
                  <>
                    <RotateCcw className="w-4 h-4" />
                    <span>Sim, Restaurar</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Reset Total do Sistema (Limpar Absolutamente Tudo) - Master Only */}
      {isWipeAllConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-rose-200 animate-in fade-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-4 shadow-xs">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900 text-center">
              Reset Total do Sistema (Zerar Tudo)
            </h3>
            <p className="text-xs text-slate-600 text-center mt-2 leading-relaxed">
              Esta ação apagará <strong>permanentemente</strong> todas as turmas, todos os estudantes, histórico de ausências, chamadas diárias, casos de busca ativa, alertas e usuários secundários.
            </p>
            <div className="bg-rose-50 border border-rose-200 rounded-lg p-3 text-xs text-rose-800 mt-3 space-y-1">
              <p className="font-bold flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                <span>Apenas o Perfil Master será preservado:</span>
              </p>
              <p>O sistema voltará a um estado 100% limpo, sem resquícios de faltas ou estudantes excluídos, pronto para novos cadastros.</p>
            </div>

            <div className="mt-4">
              <label className="text-[11px] font-semibold text-slate-700 block mb-1">
                Digite <span className="font-mono text-rose-600 font-bold">LIMPAR</span> para confirmar a exclusão geral:
              </label>
              <input
                type="text"
                placeholder="LIMPAR"
                value={wipeConfirmText}
                onChange={e => setWipeConfirmText(e.target.value.toUpperCase())}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono uppercase tracking-wider focus:ring-2 focus:ring-rose-500 focus:outline-hidden"
              />
            </div>

            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setIsWipeAllConfirmOpen(false);
                  setWipeConfirmText('');
                }}
                disabled={isResetting}
                className="flex-1 py-2.5 px-4 rounded-xl border border-slate-300 text-slate-700 font-semibold text-xs hover:bg-slate-50 transition-all cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmWipeAllData}
                disabled={isResetting || wipeConfirmText !== 'LIMPAR'}
                className="flex-1 py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 disabled:cursor-not-allowed text-white font-bold text-xs shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {isResetting ? (
                  <span>Limpando Tudo...</span>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Zerar Sistema</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Aviso de Restrição de Perfil */}
      {roleRestrictionNotice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-2xl bg-indigo-100 text-indigo-600 flex items-center justify-center mx-auto mb-4 shadow-xs">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900 text-center">
              Acesso Restrito
            </h3>
            <p className="text-xs text-slate-600 text-center mt-2 leading-relaxed">
              {roleRestrictionNotice}
            </p>
            <div className="mt-6 flex justify-center">
              <button
                type="button"
                onClick={() => setRoleRestrictionNotice(null)}
                className="py-2 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs transition-all cursor-pointer shadow-xs"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Restauração de Backup JSON para o Firebase Cloud */}
      {isRestoreBackupModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <Upload className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">
                    Restaurar Backup para o Firebase Cloud
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Envie o arquivo JSON salvo (ou cole o conteúdo copiado do navegador) para gravar os registros de volta na nuvem.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsRestoreBackupModalOpen(false)}
                disabled={isRestoringBackup}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer transition-colors"
                aria-label="Fechar modal de restauração"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {/* Opção 1: Selecionar 1 ou mais arquivos JSON */}
              <div className="rounded-xl border border-dashed border-indigo-300 bg-indigo-50/50 p-4">
                <p className="text-xs font-bold text-indigo-900 mb-1">
                  Opção 1 — Selecionar arquivo(s) .json do computador
                </p>
                <p className="text-[11px] text-slate-600 mb-3">
                  Aceita o backup combinado (<code className="bg-white px-1 rounded">backup-eduscope360-*.json</code> ou arquivos anteriores <code className="bg-white px-1 rounded">backup-sigaescola-*.json</code> / <code className="bg-white px-1 rounded">resgate_sigaescola.json</code>) ou arquivos individuais de Ocorrências e Equipamentos/Tablets.
                </p>
                <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer transition-colors shadow-xs">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Escolher arquivo(s) JSON</span>
                  <input
                    type="file"
                    accept=".json,application/json,.txt"
                    multiple
                    onChange={handleRestoreFileChange}
                    className="hidden"
                  />
                </label>
              </div>

              {/* Opção 2: Colar JSON copiado da aba Application */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <p className="text-xs font-bold text-slate-800 mb-1">
                  Opção 2 — Colar JSON diretamente (copiado do Local Storage)
                </p>
                <p className="text-[11px] text-slate-600 mb-2">
                  Você pode colar primeiro o conteúdo de <code className="bg-white px-1 rounded border border-slate-200">CACHE_OCORRENCIAS_APP</code>, clicar em &quot;Ler JSON colado&quot;, e em seguida colar o de <code className="bg-white px-1 rounded border border-slate-200">CACHE_TABLET_APP</code>.
                </p>
                <textarea
                  value={restorePasteText}
                  onChange={(e) => setRestorePasteText(e.target.value)}
                  rows={4}
                  placeholder='Cole aqui o texto JSON começando com {"registros":...} ou {"agendamentos":...}'
                  className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <div className="mt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={!restorePasteText.trim()}
                    onClick={() => {
                      const ok = ingestRestoreJson(restorePasteText, 'JSON colado manualmente');
                      if (ok) setRestorePasteText('');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white text-xs font-bold cursor-pointer transition-colors"
                  >
                    Ler JSON colado
                  </button>
                </div>
              </div>

              {/* Mensagem de Erro */}
              {restoreError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{restoreError}</span>
                </div>
              )}

              {/* Prévia dos dados prontos para restaurar */}
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-extrabold text-emerald-950 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>Resumo dos dados detectados para restauração ({currentSchool.name})</span>
                  </p>
                  {(restoreDraft.ocorrencias || restoreDraft.tablets) && (
                    <button
                      type="button"
                      onClick={() => {
                        setRestoreDraft({ ocorrencias: null, tablets: null });
                        setRestoreError(null);
                      }}
                      className="text-[11px] font-semibold text-slate-500 hover:text-rose-600 cursor-pointer"
                    >
                      Limpar seleção
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className={`p-3 rounded-xl border text-xs ${restoreDraft.ocorrencias ? 'bg-white border-emerald-300' : 'bg-white/60 border-slate-200 text-slate-400'}`}>
                    <p className="font-bold text-slate-800">Ocorrências & Mediação</p>
                    {restoreDraft.ocorrencias ? (
                      <div className="mt-1 space-y-0.5 text-[11px] text-emerald-800">
                        <p className="font-extrabold text-sm text-emerald-700">
                          {restoreDraft.ocorrencias.registros?.length || 0} registros
                        </p>
                        <p>
                          Data mais recente:{' '}
                          <strong>
                            {extractLatestDateLabel(restoreDraft.ocorrencias.registros, ['data', 'criadoEm', 'updatedAt', 'timestamp'])}
                          </strong>
                        </p>
                        {restoreDraft.ocorrenciasSource && (
                          <p className="text-[10px] text-slate-500 truncate">Origem: {restoreDraft.ocorrenciasSource}</p>
                        )}
                      </div>
                    ) : (
                      <p className="mt-1 text-[11px]">Nenhum arquivo carregado ainda</p>
                    )}
                  </div>

                  <div className={`p-3 rounded-xl border text-xs ${restoreDraft.tablets ? 'bg-white border-emerald-300' : 'bg-white/60 border-slate-200 text-slate-400'}`}>
                    <p className="font-bold text-slate-800">Agendamento de Equipamentos</p>
                    {restoreDraft.tablets ? (
                      <div className="mt-1 space-y-0.5 text-[11px] text-emerald-800">
                        <p className="font-extrabold text-sm text-emerald-700">
                          {restoreDraft.tablets.agendamentos?.length || 0} agendamentos
                        </p>
                        <p>
                          Equipamentos: <strong>{restoreDraft.tablets.equipamentos?.length || 0}</strong> • Até:{' '}
                          <strong>
                            {extractLatestDateLabel(restoreDraft.tablets.agendamentos, ['data', 'criadoEm', 'updatedAt'])}
                          </strong>
                        </p>
                        {restoreDraft.tabletsSource && (
                          <p className="text-[10px] text-slate-500 truncate">Origem: {restoreDraft.tabletsSource}</p>
                        )}
                      </div>
                    ) : (
                      <p className="mt-1 text-[11px]">Nenhum arquivo carregado ainda</p>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {(restoreDraft.ocorrencias || restoreDraft.tablets) && (
              <div className="mt-4 p-3 rounded-xl bg-amber-50 border border-amber-200">
                <label className="flex items-start gap-2 text-xs text-amber-950 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={restoreExplicitConfirmed}
                    onChange={e => setRestoreExplicitConfirmed(e.target.checked)}
                    className="mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                  />
                  <span>
                    Confirmo que revisei o resumo prévio dos dados acima e autorizo explicitamente a gravação na unidade{' '}
                    <strong>{currentSchool?.name || 'ativa'}</strong>.
                  </span>
                </label>
              </div>
            )}

            <div className="mt-6 pt-4 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={isRestoringBackup}
                onClick={() => {
                  setRestoreExplicitConfirmed(false);
                  setIsRestoreBackupModalOpen(false);
                }}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs cursor-pointer transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  isRestoringBackup ||
                  !restoreExplicitConfirmed ||
                  (!restoreDraft.ocorrencias && !restoreDraft.tablets)
                }
                onClick={handleConfirmRestoreBackup}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold text-xs cursor-pointer transition-colors shadow-xs flex items-center gap-2"
              >
                <Database className="w-4 h-4" />
                <span>{isRestoringBackup ? 'Restaurando no Firebase...' : 'Confirmar e Restaurar no Firebase'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        {/* Modal de Status de Conectividade e Certeza de Acesso Universal Firebase */}
        {isFirebaseStatusModalOpen && (
          <FirebaseStatusModal
            isOpen={isFirebaseStatusModalOpen}
            onClose={() => setIsFirebaseStatusModalOpen(false)}
            connectionSyncState={connectionSyncState}
            onForceReload={async () => {
              await loadAllFromFirebaseDirectly(true, undefined, true);
            }}
            counts={{
              classesCount: classes.length,
              studentsCount: students.length,
              usersCount: storageService.getUsers(currentSchool.id).length,
              alertsCount: alerts.length,
              attendanceCount: storageService.getAttendanceRecords(undefined, undefined, currentSchool.id).length,
              interventionsCount: interventions.length,
              ocorrenciasCount: lerCacheOcorrencias(currentSchool.id)?.registros?.length ?? 0,
              tabletsCount: lerCacheTablets(currentSchool.id)?.agendamentos?.length ?? 0,
            }}
          />
        )}

        {/* Modal de Seleção e Alternância de Unidade Escolar (Multi-Tenant) */}
        {isSchoolSelectorOpen && (
          <SchoolSelectorModal
            isOpen={isSchoolSelectorOpen}
            onClose={() => setIsSchoolSelectorOpen(false)}
            activeSchoolId={currentSchool.id}
            onSelectSchool={handleSwitchSchool}
            schools={schools}
            isMasterAccount={currentUser.isMasterAccount === true}
            defaultSchoolId={rawUser?.defaultSchoolId}
            onSetDefaultSchool={handleSetMasterDefaultSchool}
            canManageSchools={
              currentUser.isMasterAccount === true ||
              currentUser.role === 'super_admin' ||
              currentUser.isUniversal === true ||
              currentUser.role === 'admin' ||
              currentUser.role === 'admin_escola'
            }
            onOpenSystemManager={() => {
              setIsSchoolSelectorOpen(false);
              if (currentUser.isMasterAccount && masterActingRole !== 'super_admin') {
                handleChangeMasterActingRole('super_admin');
              } else {
                navigateTo({ activeModule: 'system_manager' });
              }
            }}
          />
        )}

        {/* Modal do Manual do Usuário Oficial (Todos os Perfis + Exportação em PDF A4) */}
        {isUserManualModalOpen && (
          <UserManualModal
            isOpen={isUserManualModalOpen}
            onClose={() => setIsUserManualModalOpen(false)}
            currentUser={currentUser}
            currentSchool={currentSchool}
          />
        )}
      </Suspense>

      {/* Central de Alertas & Lembretes em Tempo Real */}
      {!currentUser.isUniversal && currentUser.role !== 'super_admin' && (
        <>
          <NotificationCenterDrawer
            key={`notif_drawer_${activePersonaRenderKey}`}
            isOpen={isNotificationDrawerOpen}
            onClose={() => setIsNotificationDrawerOpen(false)}
            schoolId={currentSchool.id}
            currentUser={currentUser}
            notifications={userNotifications}
            reminders={smartReminders}
            teacherNames={schoolTeacherNamesForAlerts}
            onTriggerAction={handleNotificationAction}
            onRemindersChanged={() => setRemindersVersion(v => v + 1)}
          />
          <NotificationToastStack
            toasts={liveToasts}
            onDismiss={id => setLiveToasts(prev => prev.filter(t => t.id !== id))}
            onOpen={item => {
              setLiveToasts(prev => prev.filter(t => t.id !== item.id));
              markNotificationAsRead(currentSchool.id, item, currentUser);
              if (item.actionModule) {
                handleNotificationAction(item.actionModule, item.actionSubTab, item.referenceId);
              } else {
                setIsNotificationDrawerOpen(true);
              }
            }}
          />
        </>
      )}

      {/* Institutional Footer */}
      <footer className="bg-white border-t border-slate-200 mt-12 py-6 text-xs text-slate-500">
        <div className="w-full max-w-none px-3 sm:px-5 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="font-bold text-slate-700">{currentSchool.name}</span>
            <span>·</span>
            <span className="font-semibold text-slate-600">EduScope 360 - Portal Integrado de Gestão Escolar</span>
            {currentSchool.city && (
              <>
                <span>·</span>
                <span className="text-slate-500">{currentSchool.city}</span>
              </>
            )}
          </div>
          <div>
            Em conformidade com a Lei de Diretrizes e Bases da Educação Nacional (LDB - Lei 9.394/96) e Diretrizes Educacionais.
          </div>
        </div>
      </footer>
    </div>
    </AcademicYearProvider>
  );
}
