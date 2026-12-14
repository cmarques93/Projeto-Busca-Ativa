import React, { useEffect, useMemo, useState } from 'react';
import {
  Users,
  Clock,
  Save,
  Plus,
  Trash2,
  Search,
  BookOpen,
  CalendarClock,
  Check,
  ShieldAlert,
  Eye,
  Pencil,
  X,
  UserCheck,
  UserX,
  ArrowRight,
} from 'lucide-react';
import {
  AtpcaBlockRule,
  CurriculumMatrixItem,
  MultiplicaSlot,
  SchoolClass,
  TimetableGridCell,
  TimetablePeriodDef,
  TimetableTeacherProfile,
  TimetableWorkspace,
  UserAccount,
} from '../types';
import { storageService } from '../data/storageService';
import { registrarAuditoria } from '../lib/auditService';
import { getActiveAcademicYear, matchesAcademicYear } from '../lib/academicYearState';
import {
  DEFAULT_AREA_OPTIONS,
  WEEKDAYS,
  extractGradeSeriesFromClass,
  getActiveCriteria,
  getAllCatalogDisciplines,
  getCellColorHex,
  getEffectiveSchoolPeriods,
  getTeacherMultiplicaSlots,
  normalizeDisciplineKey,
  normalizeKnowledgeAreaCode,
  normalizeTeacherKey,
  normalizeText,
  resolveMultiplicaPeriodsFromClock,
  syncGradeCurriculumToMatrix,
} from '../utils/timetableEngine';
import { ModuleSubTabs } from './ModuleLayout';

function parseClockMinutes(hhmm?: string): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

function isValidMultiplicaRange(startTime?: string, endTime?: string): boolean {
  const s = parseClockMinutes(startTime);
  const e = parseClockMinutes(endTime);
  return s !== null && e !== null && e > s;
}

interface TimetableTeamTabProps {
  workspace: TimetableWorkspace;
  classes: SchoolClass[];
  canEdit: boolean;
  activeAcademicYear?: number;
  yearSelectorSlot?: React.ReactNode;
  onUpdateWorkspace: (nextWorkspace: TimetableWorkspace, message: string, undoLabel: string) => void;
  onOpenMatrixTab: () => void;
  onOpenCriteriaTab?: () => void;
}

interface TeamMemberDraft {
  userId: string;
  name: string;
  role: 'professor' | 'gestao_paac';
  roleLabel: string;
  areas: string[];
  disciplines: string[];
  multiplicaSlots: MultiplicaSlot[];
  dailyLimit: number;
  weeklyLimit: number;
}

export const TimetableTeamTab: React.FC<TimetableTeamTabProps> = ({
  workspace,
  classes,
  canEdit,
  activeAcademicYear: activeAcademicYearProp,
  yearSelectorSlot,
  onUpdateWorkspace,
  onOpenMatrixTab,
  onOpenCriteriaTab,
}) => {
  const activeAcademicYear = activeAcademicYearProp ?? workspace.activeYear ?? getActiveAcademicYear();
  const [subView, setSubView] = useState<'docentes' | 'atribuicao' | 'atpca'>('docentes');
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'todos' | 'professor' | 'gestao_paac'>('todos');
  const [areaFilter, setAreaFilter] = useState<string>('todas');

  // Filtros da aba de conferência visual (Matriz & Turma — somente leitura)
  const [attrSearch, setAttrSearch] = useState('');
  const [attrGradeSeriesFilter, setAttrGradeSeriesFilter] = useState<string>('todos');
  const [attrClassFilter, setAttrClassFilter] = useState<string>('todas');
  const [attrDisciplineFilter, setAttrDisciplineFilter] = useState<string>('todas');
  const [attrStatusFilter, setAttrStatusFilter] = useState<'todos' | 'atribuido' | 'aguardando_docente'>('todos');

  // Pop-ups de Consulta e Edição por Professor
  const [modalState, setModalState] = useState<{
    mode: 'view' | 'edit';
    userId: string;
  } | null>(null);
  const [modalDraft, setModalDraft] = useState<TeamMemberDraft | null>(null);
  const [modalAttributionDraft, setModalAttributionDraft] = useState<Record<string, string>>({});
  const [modalValidationError, setModalValidationError] = useState<string | null>(null);
  const [showAllClassesByDisc, setShowAllClassesByDisc] = useState<Record<string, boolean>>({});

  // Formulário ATPCA por Área
  const [newAtpcaArea, setNewAtpcaArea] = useState('LGG');
  const [newAtpcaDay, setNewAtpcaDay] = useState<number>(2);
  const [newAtpcaPeriods, setNewAtpcaPeriods] = useState<string>('1, 2');
  const [newAtpcaLabel, setNewAtpcaLabel] = useState<string>('');

  const effectivePeriods = useMemo<TimetablePeriodDef[]>(
    () => getEffectiveSchoolPeriods(workspace),
    [workspace]
  );

  const catalogDisciplines = useMemo(
    () => getAllCatalogDisciplines(workspace, activeAcademicYear),
    [workspace, activeAcademicYear]
  );

  // Filtra ESTRITAMENTE os usuários ativos cadastrados na escola para o ano letivo selecionado com perfil Professor ou PAAC
  const registeredTeamUsers = useMemo<UserAccount[]>(() => {
    const sId = workspace.schoolId || storageService.getActiveSchoolId();
    return storageService
      .getUsers(sId, activeAcademicYear)
      .filter(
        u =>
          u.active !== false &&
          (!u.schoolId || u.schoolId === sId) &&
          (u.role === 'professor' || u.role === 'gestao_paac')
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [workspace.schoolId, activeAcademicYear]);

  // Normaliza áreas apenas para LGG, CHS, CNMAT
  const normalizeAreasList = (rawAreas?: string[], fallbackArea?: string): string[] => {
    const set = new Set<string>();
    const source = rawAreas && rawAreas.length > 0 ? rawAreas : fallbackArea ? [fallbackArea] : [];
    for (const a of source) {
      const code = normalizeKnowledgeAreaCode(a);
      if (code) set.add(code);
    }
    return Array.from(set);
  };

  // Monta os dados consolidados de cada docente/PAAC
  const teamMembers = useMemo<TeamMemberDraft[]>(() => {
    const profileByUserId = new Map<string, TimetableTeacherProfile>();
    const profileByNameKey = new Map<string, TimetableTeacherProfile>();
    for (const p of workspace.teachers || []) {
      if (p.userId) profileByUserId.set(p.userId, p);
      if (p.id) profileByUserId.set(p.id, p);
      const nk = normalizeTeacherKey(p.name);
      if (nk) profileByNameKey.set(nk, p);
    }

    return registeredTeamUsers.map(user => {
      const saved =
        profileByUserId.get(user.id) || profileByNameKey.get(normalizeTeacherKey(user.name));
      const areas = normalizeAreasList(
        saved?.areas,
        saved?.area || user.area
      );
      const mergedDisciplines = Array.from(
        new Set([
          ...(Array.isArray(saved?.disciplines) ? saved!.disciplines : []),
          ...(Array.isArray(user.disciplines) ? user.disciplines : []),
        ])
      );
      const multiplicaSlots = getTeacherMultiplicaSlots(saved, effectivePeriods);
      return {
        userId: user.id,
        name: user.name,
        role: user.role === 'gestao_paac' ? 'gestao_paac' : 'professor',
        roleLabel: user.role === 'gestao_paac' ? 'PAAC' : 'Professor',
        areas,
        disciplines: mergedDisciplines,
        multiplicaSlots,
        dailyLimit: saved?.dailyLimit || 7,
        weeklyLimit: saved?.weeklyLimit || user.weeklyLimit || 32,
      };
    });
  }, [registeredTeamUsers, workspace.teachers, effectivePeriods]);

  // Limpa filtros de ano/turma ao trocar de escola ou ano letivo
  useEffect(() => {
    setShowAllClassesByDisc({});
    setAttrGradeSeriesFilter('todos');
    setAttrClassFilter('todas');
  }, [workspace.schoolId, activeAcademicYear]);

  // Turmas efetivas: puxa EXCLUSIVAMENTE turmas cadastradas em "Turmas & Estudantes" para o ano letivo ativo
  const effectiveClasses = useMemo<SchoolClass[]>(() => {
    const sId = workspace.schoolId || storageService.getActiveSchoolId();
    const map = new Map<string, SchoolClass>();
    const addClass = (cls?: SchoolClass | null) => {
      if (!cls?.id || !cls?.name) return;
      if (cls.schoolId && cls.schoolId !== sId) return;
      if (!matchesAcademicYear(cls.anoLetivo, activeAcademicYear)) return;
      if (!map.has(cls.id)) map.set(cls.id, cls);
    };

    for (const c of classes || []) addClass(c);
    for (const c of storageService.getClasses(sId, activeAcademicYear) || []) addClass(c);

    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'pt-BR', { numeric: true })
    );
  }, [classes, workspace.schoolId, activeAcademicYear]);

  // Demandas carregadas automaticamente a partir da Matriz Curricular do ano letivo + turmas cadastradas do ano ativo
  const matrixDemands = useMemo<CurriculumMatrixItem[]>(() => {
    return syncGradeCurriculumToMatrix(workspace, effectiveClasses).sort((a, b) => {
      const clsCmp = a.className.localeCompare(b.className, 'pt-BR', { numeric: true });
      if (clsCmp !== 0) return clsCmp;
      return a.discipline.localeCompare(b.discipline, 'pt-BR');
    });
  }, [workspace, effectiveClasses]);

  const getPersistedAssignmentForDemand = (item: CurriculumMatrixItem) => {
    const isWaiting = item.status === 'aguardando_docente' || !item.teacherName?.trim();
    return isWaiting
      ? { teacherId: null, teacherName: '', status: 'aguardando_docente' as const }
      : {
          teacherId: item.teacherId ?? null,
          teacherName: item.teacherName.trim(),
          status: 'atribuido' as const,
        };
  };

  // Carga horária atribuída em tempo real por docente (userId e nameKey)
  const assignedLessonsByTeacherKey = useMemo<Map<string, number>>(() => {
    const map = new Map<string, number>();
    for (const item of matrixDemands) {
      const current = getPersistedAssignmentForDemand(item);
      if (current.status === 'atribuido' && current.teacherName.trim()) {
        const nk = normalizeTeacherKey(current.teacherName);
        if (nk) map.set(nk, (map.get(nk) || 0) + (item.weeklyLessons || 0));
        if (current.teacherId) {
          map.set(current.teacherId, (map.get(current.teacherId) || 0) + (item.weeklyLessons || 0));
        }
      }
    }
    return map;
  }, [matrixDemands]);

  // Mapa auxiliar classId -> Ano/Série extraído do cadastro de turmas
  const classGradeSeriesById = useMemo<Map<string, string>>(() => {
    const map = new Map<string, string>();
    for (const cls of effectiveClasses) {
      map.set(cls.id, extractGradeSeriesFromClass(cls));
    }
    return map;
  }, [effectiveClasses]);

  // Filtro de Ano / Série puxando diretamente do cadastro de turmas do ano letivo
  const attrGradeSeriesOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const cls of effectiveClasses) {
      const series = extractGradeSeriesFromClass(cls).trim();
      if (!series) continue;
      const key = normalizeText(series);
      if (!map.has(key)) map.set(key, series);
    }
    for (const d of matrixDemands) {
      const series = (d.gradeSeries || '').trim();
      if (!series) continue;
      const key = normalizeText(series);
      if (!map.has(key)) map.set(key, series);
    }
    const getGradeOrder = (label: string): number => {
      const n = normalizeText(label);
      const em = n.match(/^([1-3])\s*[ªº°]?\s*(?:SERIE|EM)/);
      if (em) return 100 + Number(em[1]);
      const fund = n.match(/^([1-9])\s*[ªº°]?\s*ANO/);
      if (fund) return Number(fund[1]);
      return 999;
    };
    return Array.from(map.values()).sort((a, b) => {
      const diff = getGradeOrder(a) - getGradeOrder(b);
      return diff !== 0 ? diff : a.localeCompare(b, 'pt-BR', { numeric: true });
    });
  }, [effectiveClasses, matrixDemands]);

  // Filtro de Turmas puxando do cadastro de turmas (em cascata com o Ano / Série selecionado)
  const attrClassOptions = useMemo(() => {
    const normGradeFilter =
      attrGradeSeriesFilter !== 'todos' ? normalizeText(attrGradeSeriesFilter) : '';
    const names = new Set<string>();
    for (const cls of effectiveClasses) {
      if (normGradeFilter && normalizeText(extractGradeSeriesFromClass(cls)) !== normGradeFilter) {
        continue;
      }
      if (cls.name?.trim()) names.add(cls.name.trim());
    }
    for (const d of matrixDemands) {
      const dSeries = d.gradeSeries || classGradeSeriesById.get(d.classId) || '';
      if (normGradeFilter && normalizeText(dSeries) !== normGradeFilter) {
        continue;
      }
      if (d.className?.trim()) names.add(d.className.trim());
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
  }, [effectiveClasses, matrixDemands, attrGradeSeriesFilter, classGradeSeriesById]);

  const attrDisciplineOptions = useMemo(
    () =>
      Array.from(new Set<string>(matrixDemands.map(d => String(d.discipline || '')))).sort((a, b) =>
        a.localeCompare(b, 'pt-BR')
      ),
    [matrixDemands]
  );

  const attributionStats = useMemo(() => {
    let attributed = 0;
    let waiting = 0;
    let totalLessons = 0;
    let waitingLessons = 0;
    for (const item of matrixDemands) {
      const a = getPersistedAssignmentForDemand(item);
      totalLessons += item.weeklyLessons || 0;
      if (a.status === 'aguardando_docente' || !a.teacherName.trim()) {
        waiting += 1;
        waitingLessons += item.weeklyLessons || 0;
      } else {
        attributed += 1;
      }
    }
    return {
      total: matrixDemands.length,
      attributed,
      waiting,
      totalLessons,
      waitingLessons,
    };
  }, [matrixDemands]);

  const filteredDemands = useMemo(() => {
    const q = attrSearch.trim().toLowerCase();
    const normGradeFilter =
      attrGradeSeriesFilter !== 'todos' ? normalizeText(attrGradeSeriesFilter) : '';
    return matrixDemands.filter(item => {
      if (normGradeFilter) {
        const itemSeries =
          item.gradeSeries ||
          classGradeSeriesById.get(item.classId) ||
          extractGradeSeriesFromClass({ id: item.classId, name: item.className, grade: '' });
        if (normalizeText(itemSeries) !== normGradeFilter) return false;
      }
      if (attrClassFilter !== 'todas' && item.className !== attrClassFilter) return false;
      if (
        attrDisciplineFilter !== 'todas' &&
        normalizeDisciplineKey(item.discipline) !== normalizeDisciplineKey(attrDisciplineFilter)
      ) {
        return false;
      }
      const a = getPersistedAssignmentForDemand(item);
      const isWaiting = a.status === 'aguardando_docente' || !a.teacherName.trim();
      if (attrStatusFilter === 'aguardando_docente' && !isWaiting) return false;
      if (attrStatusFilter === 'atribuido' && isWaiting) return false;
      if (q) {
        const hay = `${item.className} ${item.gradeSeries || ''} ${item.discipline} ${a.teacherName || 'sem professor aguardando docente'}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    matrixDemands,
    attrSearch,
    attrGradeSeriesFilter,
    attrClassFilter,
    attrDisciplineFilter,
    attrStatusFilter,
    classGradeSeriesById,
  ]);

  // Mapa de atribuições persistidas da gestão: `${classId}|${normalizeText(discipline)}` -> teacherName
  const savedAttributionMap = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const item of workspace.matrix || []) {
      if (item.classId && item.discipline && item.teacherName?.trim() && item.status !== 'aguardando_docente') {
        map[`${item.classId}|${normalizeText(item.discipline)}`] = item.teacherName.trim();
      }
    }
    return map;
  }, [workspace.matrix]);

  // Para cada disciplina, determina quais turmas da escola possuem aquela disciplina na Matriz do ano letivo ativo
  const getClassesForDiscipline = (discipline: string, includeAll = false): SchoolClass[] => {
    if (includeAll) return effectiveClasses;
    const dNorm = normalizeText(discipline);
    const seriesSet = new Set(
      (workspace.gradeCurriculum || [])
        .filter(
          gc =>
            matchesAcademicYear(gc.anoLetivo, activeAcademicYear) &&
            normalizeText(gc.componenteCurricular || gc.discipline) === dNorm
        )
        .map(gc => normalizeText(gc.gradeSeries))
    );
    if (seriesSet.size === 0) return effectiveClasses;
    const matched = effectiveClasses.filter(cls =>
      seriesSet.has(normalizeText(extractGradeSeriesFromClass(cls)))
    );
    return matched.length > 0 ? matched : effectiveClasses;
  };

  const getAssignedClassNamesForMember = (
    memberName: string,
    discipline: string,
    attrMap: Record<string, string>
  ): string[] => {
    const dNorm = normalizeText(discipline);
    const mKey = normalizeTeacherKey(memberName);
    return effectiveClasses
      .filter(cls => normalizeTeacherKey(attrMap[`${cls.id}|${dNorm}`] || '') === mKey)
      .map(cls => cls.name);
  };

  const openMemberModal = (member: TeamMemberDraft, mode: 'view' | 'edit') => {
    const sId = workspace.schoolId || storageService.getActiveSchoolId();
    const latestWs = storageService.getTimetableWorkspace(sId, activeAcademicYear);
    const latestPeriods = getEffectiveSchoolPeriods(latestWs);
    const latestProfile = (latestWs.teachers || []).find(
      p =>
        p.userId === member.userId ||
        p.id === member.userId ||
        normalizeTeacherKey(p.name) === normalizeTeacherKey(member.name)
    );
    const latestMultiplicaSlots = latestProfile
      ? getTeacherMultiplicaSlots(latestProfile, latestPeriods)
      : member.multiplicaSlots;
    const latestAreas = latestProfile
      ? normalizeAreasList(latestProfile.areas, latestProfile.area)
      : member.areas;
    const latestDisciplines = Array.isArray(latestProfile?.disciplines)
      ? [...latestProfile.disciplines]
      : [...member.disciplines];

    const latestAttributionMap: Record<string, string> = { ...savedAttributionMap };
    for (const item of latestWs.matrix || []) {
      if (item.classId && item.discipline && item.teacherName?.trim()) {
        latestAttributionMap[`${item.classId}|${normalizeText(item.discipline)}`] =
          item.teacherName.trim();
      }
    }

    setModalState({ mode, userId: member.userId });
    setModalDraft({
      ...member,
      areas: latestAreas,
      disciplines: latestDisciplines,
      multiplicaSlots: latestMultiplicaSlots.map(s => ({ ...s })),
      dailyLimit: latestProfile?.dailyLimit || member.dailyLimit || 7,
    });
    setModalAttributionDraft(latestAttributionMap);
    setModalValidationError(null);
  };

  const closeModal = () => {
    setModalState(null);
    setModalDraft(null);
    setModalValidationError(null);
  };

  // Mantém o modal sincronizado caso o workspace atualize externamente no modo consulta
  useEffect(() => {
    if (modalState?.mode === 'view') {
      const updated = teamMembers.find(m => m.userId === modalState.userId);
      if (updated) {
        setModalDraft(updated);
        setModalAttributionDraft({ ...savedAttributionMap });
      }
    }
  }, [teamMembers, savedAttributionMap, modalState]);

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return teamMembers.filter(member => {
      if (roleFilter !== 'todos' && member.role !== roleFilter) return false;
      if (areaFilter !== 'todas' && !member.areas.includes(areaFilter)) return false;
      if (q) {
        const hay = `${member.name} ${member.roleLabel} ${member.areas.join(' ')} ${member.disciplines.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [teamMembers, roleFilter, areaFilter, searchQuery]);

  // Ações dentro do Pop-up de Edição
  const handleToggleModalArea = (areaCode: string) => {
    if (!canEdit || !modalDraft) return;
    setModalDraft(prev => {
      if (!prev) return prev;
      const exists = prev.areas.includes(areaCode);
      return {
        ...prev,
        areas: exists ? prev.areas.filter(a => a !== areaCode) : [...prev.areas, areaCode],
      };
    });
  };

  const handleRemoveDisciplineFromModal = (discipline: string) => {
    if (!canEdit || !modalDraft) return;
    const dNorm = normalizeText(discipline);
    const tKey = normalizeTeacherKey(modalDraft.name);
    setModalDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        disciplines: prev.disciplines.filter(d => normalizeText(d) !== dNorm),
      };
    });
    setModalAttributionDraft(prev => {
      const next = { ...prev };
      Object.keys(next).forEach(k => {
        const [, discPart] = k.split('|');
        if (discPart === dNorm && normalizeTeacherKey(next[k]) === tKey) {
          delete next[k];
        }
      });
      return next;
    });
  };

  const handleToggleDisciplineInModal = (discipline: string) => {
    if (!canEdit || !modalDraft) return;
    const clean = discipline.trim();
    if (!clean) return;
    const dNorm = normalizeText(clean);
    const alreadySelected = modalDraft.disciplines.some(d => normalizeText(d) === dNorm);
    if (alreadySelected) {
      handleRemoveDisciplineFromModal(clean);
      return;
    }
    setModalDraft(prev => {
      if (!prev) return prev;
      if (prev.disciplines.some(d => normalizeText(d) === dNorm)) return prev;
      return { ...prev, disciplines: [...prev.disciplines, clean] };
    });
  };

  const handleSelectAllDisciplinesInModal = () => {
    if (!canEdit || !modalDraft) return;
    setModalDraft(prev => {
      if (!prev) return prev;
      return { ...prev, disciplines: [...modalDisciplineOptions] };
    });
  };

  const handleClearAllDisciplinesInModal = () => {
    if (!canEdit || !modalDraft) return;
    const tKey = normalizeTeacherKey(modalDraft.name);
    setModalDraft(prev => (prev ? { ...prev, disciplines: [] } : prev));
    setModalAttributionDraft(prev => {
      const next = { ...prev };
      Object.keys(next).forEach(k => {
        if (normalizeTeacherKey(next[k]) === tKey) {
          delete next[k];
        }
      });
      return next;
    });
  };

  const handleToggleModalClassAttribution = (classId: string, discipline: string) => {
    if (!canEdit || !modalDraft) return;
    const key = `${classId}|${normalizeText(discipline)}`;
    const tKey = normalizeTeacherKey(modalDraft.name);
    setModalAttributionDraft(prev => {
      const next = { ...prev };
      const current = prev[key] || '';
      if (normalizeTeacherKey(current) === tKey) {
        delete next[key];
      } else {
        next[key] = modalDraft.name;
      }
      return next;
    });
  };

  const handleSelectAllClassesForDiscipline = (discipline: string, targetClasses: SchoolClass[]) => {
    if (!canEdit || !modalDraft || targetClasses.length === 0) return;
    const dNorm = normalizeText(discipline);
    setModalAttributionDraft(prev => {
      const next = { ...prev };
      for (const cls of targetClasses) {
        next[`${cls.id}|${dNorm}`] = modalDraft.name;
      }
      return next;
    });
  };

  const handleClearClassesForDiscipline = (discipline: string, targetClasses: SchoolClass[]) => {
    if (!canEdit || !modalDraft) return;
    const dNorm = normalizeText(discipline);
    const tKey = normalizeTeacherKey(modalDraft.name);
    setModalAttributionDraft(prev => {
      const next = { ...prev };
      for (const cls of targetClasses) {
        const key = `${cls.id}|${dNorm}`;
        if (normalizeTeacherKey(next[key] || '') === tKey) {
          delete next[key];
        }
      }
      return next;
    });
  };

  const handleAddModalMultiplicaSlot = () => {
    if (!canEdit || !modalDraft) return;
    setModalValidationError(null);
    setModalDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        multiplicaSlots: [
          ...prev.multiplicaSlots,
          {
            id: `mult-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            dayOfWeek: 3,
            startTime: '13:00',
            endTime: '14:30',
          },
        ],
      };
    });
  };

  const handleUpdateModalMultiplicaSlot = (slotId: string, patch: Partial<MultiplicaSlot>) => {
    if (!canEdit || !modalDraft) return;
    setModalValidationError(null);
    setModalDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        multiplicaSlots: prev.multiplicaSlots.map(s =>
          s.id === slotId ? { ...s, ...patch } : s
        ),
      };
    });
  };

  const handleRemoveModalMultiplicaSlot = (slotId: string) => {
    if (!canEdit || !modalDraft) return;
    setModalValidationError(null);
    setModalDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        multiplicaSlots: prev.multiplicaSlots.filter(s => s.id !== slotId),
      };
    });
  };

  const handleSaveModalMember = () => {
    if (!canEdit || !modalDraft) return;
    setModalValidationError(null);

    const invalidSlot = modalDraft.multiplicaSlots.find(
      slot =>
        slot.dayOfWeek < 1 ||
        slot.dayOfWeek > 5 ||
        !isValidMultiplicaRange(slot.startTime, slot.endTime)
    );
    if (invalidSlot) {
      const dayLabel = WEEKDAYS.find(w => w.id === invalidSlot.dayOfWeek)?.label || 'dia selecionado';
      setModalValidationError(
        `Horário Multiplica inválido em ${dayLabel}: o horário de término deve ser maior que o horário de início.`
      );
      return;
    }

    // Relê o workspace mais recente do ano letivo antes de gravar para preservar alterações recentes de outros docentes
    const sId = workspace.schoolId || storageService.getActiveSchoolId();
    const latestWs = storageService.getTimetableWorkspace(sId, activeAcademicYear);
    const latestPeriods = getEffectiveSchoolPeriods(latestWs);

    const latestByUserId = new Map<string, TimetableTeacherProfile>();
    const latestByNameKey = new Map<string, TimetableTeacherProfile>();
    for (const p of latestWs.teachers || []) {
      if (p.userId) latestByUserId.set(p.userId, p);
      if (p.id) latestByUserId.set(p.id, p);
      const nk = normalizeTeacherKey(p.name);
      if (nk) latestByNameKey.set(nk, p);
    }

    const nextProfiles: TimetableTeacherProfile[] = registeredTeamUsers.map(user => {
      const isTarget = user.id === modalDraft.userId;
      const savedLatest =
        latestByUserId.get(user.id) || latestByNameKey.get(normalizeTeacherKey(user.name));

      const memberData: TeamMemberDraft = isTarget
        ? modalDraft
        : {
            userId: user.id,
            name: user.name,
            role: user.role === 'gestao_paac' ? 'gestao_paac' : 'professor',
            roleLabel: user.role === 'gestao_paac' ? 'PAAC' : 'Professor',
            areas: normalizeAreasList(savedLatest?.areas, savedLatest?.area),
            disciplines: Array.isArray(savedLatest?.disciplines) ? savedLatest.disciplines : [],
            multiplicaSlots: getTeacherMultiplicaSlots(savedLatest, latestPeriods),
            dailyLimit: savedLatest?.dailyLimit || 7,
            weeklyLimit: savedLatest?.weeklyLimit || user.weeklyLimit || 32,
          };

      const firstSlot = memberData.multiplicaSlots[0];
      const assimilatedNumbers: number[] = Array.from(
        new Set<number>(
          memberData.multiplicaSlots.flatMap(slot =>
            resolveMultiplicaPeriodsFromClock(slot.startTime, slot.endTime, latestPeriods).map(
              p => p.number
            )
          )
        )
      ).sort((a, b) => a - b);

      return {
        id: memberData.userId,
        userId: memberData.userId,
        name: memberData.name,
        role: memberData.role,
        area: memberData.areas[0] || 'LGG',
        areas: memberData.areas,
        disciplines: memberData.disciplines,
        multiplicaDay: firstSlot?.dayOfWeek,
        multiplicaStartTime: firstSlot?.startTime,
        multiplicaEndTime: firstSlot?.endTime,
        multiplicaPeriods: assimilatedNumbers,
        multiplicaSlots: memberData.multiplicaSlots,
        dailyLimit: memberData.dailyLimit || 7,
        weeklyLimit: memberData.weeklyLimit || 32,
      };
    });

    const nextWsBase: TimetableWorkspace = {
      ...latestWs,
      teachers: nextProfiles,
      periods: latestPeriods,
    };

    const userIdByNameKey = new Map<string, string>();
    for (const p of nextProfiles) {
      const nk = normalizeTeacherKey(p.name);
      if (nk) userIdByNameKey.set(nk, p.userId || p.id);
    }

    const baseSyncedMatrix = syncGradeCurriculumToMatrix(nextWsBase, effectiveClasses);
    const finalMatrix = baseSyncedMatrix.map(item => {
      const key = `${item.classId}|${normalizeText(item.discipline)}`;
      const assigned = (modalAttributionDraft[key] || '').trim();
      const hasAssigned = Boolean(assigned);
      return {
        ...item,
        teacherId: hasAssigned ? (userIdByNameKey.get(normalizeTeacherKey(assigned)) ?? null) : null,
        teacherName: assigned,
        status: hasAssigned ? ('atribuido' as const) : ('aguardando_docente' as const),
      };
    });

    // Garante que atribuições explícitas marcadas no modal também sejam persistidas mesmo que o par (turma, disciplina) ainda não conste na gradeCurriculum
    const existingKeys = new Set(
      finalMatrix.map(item => `${item.classId}|${normalizeText(item.discipline)}`)
    );
    const existingIds = new Set(finalMatrix.map(item => item.id));
    const classById = new Map(effectiveClasses.map(c => [c.id, c]));
    const targetTeacherKey = normalizeTeacherKey(modalDraft.name);
    for (const disc of modalDraft.disciplines) {
      const dNorm = normalizeText(disc);
      for (const cls of effectiveClasses) {
        const key = `${cls.id}|${dNorm}`;
        const assigned = (modalAttributionDraft[key] || '').trim();
        if (
          assigned &&
          normalizeTeacherKey(assigned) === targetTeacherKey &&
          !existingKeys.has(key)
        ) {
          const targetCls = classById.get(cls.id) || cls;
          const baseId = `mat-${cls.id}-${dNorm.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'disc'}`;
          let uniqueId = baseId;
          let counter = 2;
          while (existingIds.has(uniqueId)) {
            uniqueId = `${baseId}-${counter++}`;
          }
          existingIds.add(uniqueId);
          finalMatrix.push({
            id: uniqueId,
            category: 'rest',
            classId: targetCls.id,
            className: targetCls.name,
            gradeSeries: extractGradeSeriesFromClass(targetCls),
            discipline: disc,
            weeklyLessons: 2,
            teacherId: modalDraft.userId,
            teacherName: modalDraft.name,
            status: 'atribuido',
          });
          existingKeys.add(key);
        }
      }
    }

    onUpdateWorkspace(
      {
        ...nextWsBase,
        matrix: finalMatrix,
      },
      `Cadastro de ${modalDraft.name} salvo! Disciplinas, turmas atribuídas e Horários Multiplica atualizados.`,
      `Atualizar docente ${modalDraft.name}`
    );
    closeModal();
  };

  const handleAddAtpcaRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    const nums = newAtpcaPeriods
      .split(/[,;\s]+/)
      .map(n => parseInt(n.trim(), 10))
      .filter(n => !Number.isNaN(n) && n > 0);
    if (nums.length === 0) return;

    const rule: AtpcaBlockRule = {
      id: `atpca-${Date.now()}`,
      area: newAtpcaArea,
      dayOfWeek: newAtpcaDay,
      periodNumbers: nums,
      label: newAtpcaLabel.trim() || `ATPCA ${newAtpcaArea}`,
    };
    setNewAtpcaLabel('');
    onUpdateWorkspace(
      { ...workspace, atpcaRules: [...workspace.atpcaRules, rule] },
      `Bloqueio ${rule.label} adicionado.`,
      `Adicionar ${rule.label}`
    );
  };

  const handleDeleteAtpcaRule = (id: string) => {
    if (!canEdit) return;
    onUpdateWorkspace(
      { ...workspace, atpcaRules: workspace.atpcaRules.filter(r => r.id !== id) },
      'Bloqueio ATPCA removido.',
      'Remover bloqueio ATPCA'
    );
  };

  const modalDisciplineOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of catalogDisciplines) {
      const clean = d.trim();
      if (!clean) continue;
      const key = normalizeText(clean);
      if (!map.has(key)) map.set(key, clean);
    }
    for (const d of modalDraft?.disciplines || []) {
      const clean = d.trim();
      if (!clean) continue;
      const key = normalizeText(clean);
      if (!map.has(key)) map.set(key, clean);
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [catalogDisciplines, modalDraft]);

  return (
    <div className="space-y-5">
      {/* Sub-navegação Padronizada (Nível 2) */}
      <ModuleSubTabs
        tabs={[
          {
            id: 'docentes',
            label: 'Docentes (Professor & PAAC)',
            icon: <Users className="w-3.5 h-3.5" />,
            badge: teamMembers.length,
          },
          {
            id: 'atribuicao',
            label: 'Conferência por Matriz & Turma',
            icon: <Eye className="w-3.5 h-3.5" />,
            badge:
              attributionStats.waiting > 0
                ? `${attributionStats.waiting} pendente(s)`
                : 'OK',
            badgeTone: attributionStats.waiting > 0 ? 'warning' : 'neutral',
          },
          {
            id: 'atpca',
            label: 'ATPCA por Área',
            icon: <CalendarClock className="w-3.5 h-3.5" />,
            badge: workspace.atpcaRules.length,
          },
        ]}
        activeTabId={subView}
        onSelectTab={id => setSubView(id as 'docentes' | 'atribuicao' | 'atpca')}
        helpTitle="2. Atribuição — Docentes, Conferência Visual e ATPCA"
        helpContent="Realize a atribuição de disciplinas e turmas diretamente na aba 'Docentes (Professor & PAAC)'. Utilize 'Conferência por Matriz & Turma' para auditoria visual rápida de eventuais disciplinas ainda sem docente atribuído."
        rightContent={yearSelectorSlot}
      />

      {/* SUB-ABA DE CONFERÊNCIA / AUDITORIA VISUAL (SOMENTE LEITURA): MATRIZ & TURMA */}
      {subView === 'atribuicao' && (
        <div className="space-y-4">
          {/* KPIs de Conferência Visual */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
              <div className="text-[11px] font-bold uppercase text-slate-500">
                Demandas da Matriz ({activeAcademicYear})
              </div>
              <div className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {attributionStats.total}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {attributionStats.totalLessons} aulas semanais previstas
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-emerald-200 p-4 shadow-2xs">
              <div className="text-[11px] font-bold uppercase text-emerald-700">
                Atribuídas (Prof. / PAAC)
              </div>
              <div className="text-2xl font-black text-emerald-700 mt-1 tabular-nums">
                {attributionStats.attributed}
              </div>
              <div className="text-[11px] text-emerald-700/80 mt-0.5">
                {attributionStats.totalLessons - attributionStats.waitingLessons} aulas com docente
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-amber-200 p-4 shadow-2xs">
              <div className="text-[11px] font-bold uppercase text-amber-800">
                Sem Professor (Pendentes)
              </div>
              <div className="text-2xl font-black text-amber-700 mt-1 tabular-nums">
                {attributionStats.waiting}
              </div>
              <div className="text-[11px] text-amber-800/80 mt-0.5">
                {attributionStats.waitingLessons} aulas sem vínculo docente
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-indigo-200 p-4 shadow-2xs">
              <div className="text-[11px] font-bold uppercase text-indigo-700">
                Turmas Ativas ({activeAcademicYear})
              </div>
              <div className="text-2xl font-black text-indigo-700 mt-1 tabular-nums">
                {effectiveClasses.length}
              </div>
              <div className="text-[11px] text-indigo-700/80 mt-0.5">
                {teamMembers.length} servidor(es) ativo(s) (Prof./PAAC)
              </div>
            </div>
          </div>

          {matrixDemands.length === 0 ? (
            <div className="bg-white rounded-2xl border border-amber-200 p-8 text-center space-y-3">
              <BookOpen className="w-8 h-8 text-amber-600 mx-auto" />
              <div className="space-y-1">
                <h4 className="text-sm font-black text-slate-900">
                  Nenhuma demanda encontrada para conferência ({activeAcademicYear})
                </h4>
                <p className="text-xs text-slate-500 max-w-lg mx-auto">
                  {effectiveClasses.length === 0
                    ? `Cadastre primeiro as turmas de ${activeAcademicYear} em Gerenciador Central → Turmas & Estudantes e a Matriz Curricular na etapa 1. Matriz.`
                    : 'Cadastre ou importe a Matriz Curricular na etapa 1. Matriz para conferir as demandas por turma aqui.'}
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenMatrixTab}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpen className="w-4 h-4" />
                <span>Abrir 1. Matriz</span>
              </button>
            </div>
          ) : (
            <>
              {/* Barra de Filtros da Conferência Visual */}
              <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 shadow-2xs flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                  <div className="relative flex-1 min-w-[200px] max-w-xs">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={attrSearch}
                      onChange={e => setAttrSearch(e.target.value)}
                      placeholder="Buscar turma, disciplina ou docente..."
                      className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <select
                    value={attrGradeSeriesFilter}
                    onChange={e => {
                      const nextGrade = e.target.value;
                      setAttrGradeSeriesFilter(nextGrade);
                      setAttrClassFilter('todas');
                    }}
                    aria-label="Filtrar por Ano / Série do cadastro de turmas"
                    className="px-3 py-2 text-xs font-bold border border-slate-200 rounded-xl bg-slate-50 text-slate-700"
                  >
                    <option value="todos">Todos os Anos / Séries</option>
                    {attrGradeSeriesOptions.map(series => (
                      <option key={series} value={series}>
                        {series}
                      </option>
                    ))}
                  </select>
                  <select
                    value={attrClassFilter}
                    onChange={e => setAttrClassFilter(e.target.value)}
                    aria-label="Filtrar por Turma"
                    className="px-3 py-2 text-xs font-bold border border-slate-200 rounded-xl bg-slate-50 text-slate-700"
                  >
                    <option value="todas">Todas as Turmas</option>
                    {attrClassOptions.map(c => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    value={attrDisciplineFilter}
                    onChange={e => setAttrDisciplineFilter(e.target.value)}
                    className="px-3 py-2 text-xs font-bold border border-slate-200 rounded-xl bg-slate-50 text-slate-700 max-w-[220px]"
                  >
                    <option value="todas">Todas as Disciplinas</option>
                    {attrDisciplineOptions.map(d => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <select
                    value={attrStatusFilter}
                    onChange={e => setAttrStatusFilter(e.target.value as any)}
                    className="px-3 py-2 text-xs font-bold border border-slate-200 rounded-xl bg-slate-50 text-slate-700"
                  >
                    <option value="todos">Todos os Status ({attributionStats.total})</option>
                    <option value="atribuido">Atribuídas ({attributionStats.attributed})</option>
                    <option value="aguardando_docente">
                      Sem Professor / Pendentes ({attributionStats.waiting})
                    </option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSubView('docentes')}
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-2xs"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Atribuir em Docentes</span>
                  </button>
                  {onOpenCriteriaTab && (
                    <button
                      type="button"
                      onClick={onOpenCriteriaTab}
                      className="px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <span>Avançar: 3. Critérios</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div
                className={`px-4 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                  attributionStats.waiting > 0
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                <div className="flex items-center gap-2">
                  {attributionStats.waiting > 0 ? (
                    <UserX className="w-4 h-4 text-amber-700 shrink-0" />
                  ) : (
                    <UserCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                  )}
                  <span>
                    {attributionStats.waiting > 0 ? (
                      <>
                        <strong>Painel de Conferência Visual:</strong> faltam atribuir{' '}
                        <strong>{attributionStats.waiting} disciplina(s)/turma(s)</strong> (
                        {attributionStats.waitingLessons} aulas). Para vincular docentes, acesse a aba{' '}
                        <strong>Docentes (Professor & PAAC)</strong>.
                      </>
                    ) : (
                      <>
                        <strong>Conferência Concluída:</strong> 100% das disciplinas de todas as turmas de{' '}
                        <strong>{activeAcademicYear}</strong> possuem docente atribuído.
                      </>
                    )}
                  </span>
                </div>
              </div>

              {/* Tabela de Conferência / Auditoria Visual (Somente Leitura) */}
              <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-black uppercase text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4">Turma</th>
                        <th className="py-2.5 px-4">Componente Curricular</th>
                        <th className="py-2.5 px-3 text-center">Aulas/Sem</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4">Docente Atribuído</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredDemands.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-400">
                            Nenhuma demanda encontrada com os filtros selecionados.
                          </td>
                        </tr>
                      ) : (
                        filteredDemands.map((item, idx) => {
                          const currentAttr = getPersistedAssignmentForDemand(item);
                          const isWaiting =
                            currentAttr.status === 'aguardando_docente' ||
                            !currentAttr.teacherName.trim();
                          const matchedMember = !isWaiting
                            ? teamMembers.find(
                                m =>
                                  (currentAttr.teacherId && m.userId === currentAttr.teacherId) ||
                                  normalizeTeacherKey(m.name) ===
                                    normalizeTeacherKey(currentAttr.teacherName)
                              )
                            : undefined;

                          return (
                            <tr
                              key={`${item.id}-${idx}`}
                              className={
                                isWaiting
                                  ? 'bg-amber-50/40 hover:bg-amber-50/70'
                                  : 'hover:bg-slate-50/80'
                              }
                            >
                              <td className="py-2.5 px-4 font-black text-slate-900 whitespace-nowrap">
                                <div>{item.className}</div>
                                {item.gradeSeries && (
                                  <div className="text-[10px] font-medium text-slate-400">
                                    {item.gradeSeries}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-4 font-semibold text-slate-800">
                                {item.discipline}
                              </td>
                              <td className="py-2.5 px-3 text-center font-black text-slate-800 tabular-nums">
                                {item.weeklyLessons}
                              </td>
                              <td className="py-2.5 px-4 whitespace-nowrap">
                                {isWaiting ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold">
                                    <UserX className="w-3 h-3" />
                                    Sem Professor
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold">
                                    <UserCheck className="w-3 h-3" />
                                    Atribuída
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-4">
                                {isWaiting ? (
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-amber-800 font-semibold italic">
                                      Aguardando atribuição em Docentes
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setSubView('docentes')}
                                      className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-bold cursor-pointer shrink-0"
                                    >
                                      Vincular em Docentes
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="font-bold text-slate-900 truncate">
                                        {matchedMember?.name || currentAttr.teacherName}
                                      </span>
                                      <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-bold shrink-0">
                                        {matchedMember?.roleLabel || 'Docente'}
                                      </span>
                                    </div>
                                    {matchedMember && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          openMemberModal(
                                            matchedMember,
                                            canEdit ? 'edit' : 'view'
                                          )
                                        }
                                        className="px-2 py-1 rounded-lg text-indigo-700 hover:bg-indigo-50 text-[11px] font-bold cursor-pointer shrink-0"
                                      >
                                        {canEdit ? 'Editar Docente' : 'Ver Docente'}
                                      </button>
                                    )}
                                  </div>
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
            </>
          )}
        </div>
      )}

      {/* Filtros dos Docentes */}
      {subView === 'docentes' && (
        <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 shadow-2xs flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Buscar por nome, disciplina ou área..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={areaFilter}
                onChange={e => setAreaFilter(e.target.value)}
                className="px-3 py-1.5 text-xs font-bold border border-slate-200 rounded-xl bg-slate-50 text-slate-700"
              >
                <option value="todas">Todas as Áreas</option>
                {DEFAULT_AREA_OPTIONS.map(a => (
                  <option key={a.code} value={a.code}>
                    {a.label}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
                {(
                  [
                    { id: 'todos', label: `Todos (${teamMembers.length})` },
                    {
                      id: 'professor',
                      label: `Professores (${teamMembers.filter(d => d.role === 'professor').length})`,
                    },
                    {
                      id: 'gestao_paac',
                      label: `PAAC (${teamMembers.filter(d => d.role === 'gestao_paac').length})`,
                    },
                  ] as const
                ).map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRoleFilter(opt.id)}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                      roleFilter === opt.id
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

      {/* SUB-ABA 2: CARDS COMPACTOS DOS DOCENTES & MULTIPLICA */}
      {subView === 'docentes' && (
        <>
          {catalogDisciplines.length === 0 && (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-amber-700 shrink-0" />
                <span>
                  Nenhuma disciplina cadastrada ainda na <strong>Matriz Curricular</strong>. Cadastre as
                  disciplinas primeiro para vinculá-las aos professores.
                </span>
              </div>
              <button
                type="button"
                onClick={onOpenMatrixTab}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                Abrir Matriz Curricular
              </button>
            </div>
          )}

          {filteredMembers.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
              Nenhum docente encontrado com os filtros selecionados.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredMembers.map(member => {
                const discSummaries = member.disciplines.map(disc => ({
                  disc,
                  assignedClasses: getAssignedClassNamesForMember(
                    member.name,
                    disc,
                    savedAttributionMap
                  ),
                }));

                return (
                  <div
                    key={member.userId}
                    className="bg-white rounded-2xl border border-slate-200 shadow-xs hover:border-indigo-300 transition-colors flex flex-col justify-between overflow-hidden"
                  >
                    <div className="p-4 space-y-3">
                      {/* Cabeçalho do Card */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h4 className="text-sm font-black text-slate-900 truncate" title={member.name}>
                            {member.name}
                          </h4>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <span className="px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-bold">
                              {member.roleLabel}
                            </span>
                            {member.areas.length > 0 ? (
                              member.areas.map(area => (
                                <span
                                  key={area}
                                  className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-black"
                                >
                                  {area}
                                </span>
                              ))
                            ) : (
                              <span className="text-[10px] text-slate-400 italic">Sem área</span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Resumo visual das Disciplinas e Turmas atribuídas */}
                      <div className="space-y-1.5 pt-2 border-t border-slate-100">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 block">
                          Disciplinas & Turmas Atribuídas
                        </span>
                        {discSummaries.length === 0 ? (
                          <p className="text-xs text-slate-400 italic">
                            Nenhuma disciplina selecionada ainda.
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            {discSummaries.map(({ disc, assignedClasses }) => (
                              <div
                                key={disc}
                                className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs"
                              >
                                <div className="font-bold text-slate-900">{disc}</div>
                                <div className="text-[11px] text-slate-600 mt-0.5">
                                  {assignedClasses.length > 0 ? (
                                    <span className="text-indigo-700 font-semibold">
                                      {assignedClasses.join(', ')}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 italic">
                                      Sem turmas atribuídas
                                    </span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Resumo Multiplica */}
                      {member.multiplicaSlots.length > 0 && (
                        <div className="pt-2 border-t border-slate-100 flex items-center gap-1.5 text-[11px] text-amber-800 font-semibold">
                          <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          <span>
                            Multiplica:{' '}
                            {member.multiplicaSlots
                              .map(
                                s =>
                                  `${WEEKDAYS.find(w => w.id === s.dayOfWeek)?.short || ''} ${s.startTime}–${s.endTime}`
                              )
                              .join(' • ')}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Rodapé com botões Consultar e Editar (abrem Pop-up) */}
                    <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => openMemberModal(member, 'view')}
                        className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Consultar</span>
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => openMemberModal(member, 'edit')}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-2xs"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Editar</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* SUB-ABA 2: BLOQUEIOS ATPCA POR ÁREA */}
      {subView === 'atpca' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {canEdit && (
            <form
              onSubmit={handleAddAtpcaRule}
              className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 h-fit"
            >
              <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-rose-600" />
                <span>Novo Bloqueio ATPCA por Área</span>
              </h4>
              <div>
                <label className="text-xs font-bold text-slate-600 block mb-1">
                  Área de Conhecimento
                </label>
                <select
                  value={newAtpcaArea}
                  onChange={e => setNewAtpcaArea(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-bold border border-slate-200 rounded-lg bg-slate-50"
                >
                  {DEFAULT_AREA_OPTIONS.map(a => (
                    <option key={a.code} value={a.code}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-600 block mb-1">
                  Dia da Semana
                </label>
                <select
                  value={newAtpcaDay}
                  onChange={e => setNewAtpcaDay(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-lg bg-slate-50"
                >
                  {WEEKDAYS.map(w => (
                    <option key={w.id} value={w.id}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-600 block mb-1">
                  Aulas Bloqueadas (números separados por vírgula)
                </label>
                <input
                  type="text"
                  required
                  value={newAtpcaPeriods}
                  onChange={e => setNewAtpcaPeriods(e.target.value)}
                  placeholder="Ex: 1, 2"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-600 block mb-1">
                  Rótulo (Opcional)
                </label>
                <input
                  type="text"
                  value={newAtpcaLabel}
                  onChange={e => setNewAtpcaLabel(e.target.value)}
                  placeholder="Ex: ATPCA Linguagens"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Adicionar Bloqueio ATPCA
              </button>
            </form>
          )}

          <div
            className={`${
              canEdit ? 'lg:col-span-2' : 'lg:col-span-3'
            } bg-white rounded-2xl border border-slate-200 overflow-hidden`}
          >
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200">
              <h4 className="text-xs font-black text-slate-800 uppercase">
                Regras de Bloqueio ATPCA Ativas ({workspace.atpcaRules.length})
              </h4>
            </div>
            {workspace.atpcaRules.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                Nenhum bloqueio de ATPCA cadastrado.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {workspace.atpcaRules.map(rule => (
                  <div
                    key={rule.id}
                    className="p-4 flex items-center justify-between gap-2 hover:bg-slate-50 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-black text-rose-700">
                        {normalizeKnowledgeAreaCode(rule.area) || rule.area}
                      </span>
                      <span className="text-slate-300">·</span>
                      <strong className="text-slate-900">
                        {WEEKDAYS.find(w => w.id === rule.dayOfWeek)?.label}
                      </strong>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-600 tabular-nums">
                        Aulas: <strong>{rule.periodNumbers.map(n => `${n}ª`).join(', ')}</strong>
                      </span>
                      {rule.label && <span className="text-slate-400">({rule.label})</span>}
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => handleDeleteAtpcaRule(rule.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* POP-UP DE CONSULTA / EDIÇÃO DO DOCENTE */}
      {modalState && modalDraft && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            {/* Header do Modal */}
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between gap-3 shrink-0">
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-black">{modalDraft.name}</h4>
                  <span className="px-2 py-0.5 rounded-md bg-white/15 text-[10px] font-bold">
                    {modalDraft.roleLabel}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  {modalState.mode === 'edit'
                    ? 'Edite área de conhecimento, disciplinas, turmas atribuídas pela gestão e Multiplica.'
                    : 'Consulta detalhada de atribuições, áreas e horários Multiplica do docente.'}
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Conteúdo do Modal */}
            <div className="p-5 overflow-y-auto space-y-5 flex-1">
              {/* 1. Área de Conhecimento (somente LGG, CHS, CNMAT) */}
              <div className="space-y-2">
                <span className="text-xs font-black text-slate-800 block">
                  Área de Conhecimento
                </span>
                <div className="flex flex-wrap gap-2">
                  {DEFAULT_AREA_OPTIONS.map(areaOpt => {
                    const active = modalDraft.areas.includes(areaOpt.code);
                    if (modalState.mode === 'view') {
                      if (!active) return null;
                      return (
                        <span
                          key={areaOpt.code}
                          className="px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-bold"
                        >
                          {areaOpt.label}
                        </span>
                      );
                    }
                    return (
                      <button
                        key={areaOpt.code}
                        type="button"
                        onClick={() => handleToggleModalArea(areaOpt.code)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                          active
                            ? 'bg-indigo-600 text-white border-indigo-700'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {areaOpt.label}
                      </button>
                    );
                  })}
                  {modalState.mode === 'view' && modalDraft.areas.length === 0 && (
                    <span className="text-xs text-slate-400 italic">Nenhuma área definida.</span>
                  )}
                </div>
              </div>

              {/* 2. Disciplinas que pode lecionar (seleção múltipla + turmas atribuídas) */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-black text-slate-800">
                    Disciplinas que pode lecionar & Turmas Atribuídas
                  </span>
                  <span className="text-[11px] text-slate-500 font-semibold">
                    {modalDraft.disciplines.length} de {modalDisciplineOptions.length} selecionada(s)
                  </span>
                </div>

                {/* Caixa de seleção múltipla de disciplinas (estilo Turmas Atribuídas) */}
                {modalState.mode === 'edit' && canEdit && (
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-slate-600">
                        Selecione as disciplinas
                      </span>
                      {modalDisciplineOptions.length > 0 && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleSelectAllDisciplinesInModal}
                            disabled={modalDraft.disciplines.length >= modalDisciplineOptions.length}
                            className="text-[11px] font-bold text-indigo-700 hover:text-indigo-900 disabled:opacity-40 cursor-pointer"
                          >
                            Selecionar todas
                          </button>
                          <span className="text-slate-300">·</span>
                          <button
                            type="button"
                            onClick={handleClearAllDisciplinesInModal}
                            disabled={modalDraft.disciplines.length === 0}
                            className="text-[11px] font-bold text-slate-500 hover:text-rose-600 disabled:opacity-40 cursor-pointer"
                          >
                            Limpar
                          </button>
                        </div>
                      )}
                    </div>

                    {modalDisciplineOptions.length === 0 ? (
                      <p className="text-xs text-slate-400 italic">
                        Nenhuma disciplina cadastrada na matriz curricular deste ano letivo.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {modalDisciplineOptions.map(disc => {
                          const dNorm = normalizeText(disc);
                          const isSelected = modalDraft.disciplines.some(
                            d => normalizeText(d) === dNorm
                          );
                          return (
                            <button
                              key={disc}
                              type="button"
                              onClick={() => handleToggleDisciplineInModal(disc)}
                              aria-pressed={isSelected}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors flex items-center gap-1 cursor-pointer ${
                                isSelected
                                  ? 'bg-indigo-600 text-white border-indigo-700'
                                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                              }`}
                              title={
                                isSelected
                                  ? `Desmarcar ${disc}`
                                  : `Selecionar ${disc}`
                              }
                            >
                              {isSelected && <Check className="w-3 h-3 shrink-0" />}
                              <span>{disc}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {modalDraft.disciplines.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">
                    Nenhuma disciplina vinculada a este docente.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {modalState.mode === 'edit' && canEdit && effectiveClasses.length === 0 && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                        Nenhuma turma cadastrada para <strong>{activeAcademicYear}</strong>. Cadastre as turmas deste ano letivo em{' '}
                        <strong>Gerenciador Central → Turmas & Estudantes</strong> para selecioná-las na atribuição.
                      </div>
                    )}

                    {modalDraft.disciplines.map(disc => {
                      const dNorm = normalizeText(disc);
                      const showingAll = Boolean(showAllClassesByDisc[dNorm]);
                      const matrixClasses = getClassesForDiscipline(disc, false);
                      const availableClasses = showingAll ? effectiveClasses : matrixClasses;
                      const hasMoreClasses =
                        !showingAll && effectiveClasses.length > matrixClasses.length;
                      const mKey = normalizeTeacherKey(modalDraft.name);
                      const assignedNames = effectiveClasses
                        .filter(
                          cls =>
                            normalizeTeacherKey(modalAttributionDraft[`${cls.id}|${dNorm}`] || '') ===
                            mKey
                        )
                        .map(cls => cls.name);

                      return (
                        <div
                          key={disc}
                          className="p-3 rounded-xl bg-indigo-50/40 border border-indigo-200/80 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <span className="text-xs font-black text-slate-900">{disc}</span>
                              <p className="text-[11px] text-indigo-800 font-semibold">
                                {assignedNames.length > 0
                                  ? `Turmas atribuídas: ${assignedNames.join(', ')}`
                                  : 'Nenhuma turma atribuída ainda'}
                              </p>
                            </div>
                            {modalState.mode === 'edit' && canEdit && (
                              <button
                                type="button"
                                onClick={() => handleRemoveDisciplineFromModal(disc)}
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                                title={`Remover ${disc}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          {modalState.mode === 'edit' && canEdit && (
                            <div className="pt-1.5 border-t border-indigo-100/80 space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                  Selecionar turmas atribuídas
                                </span>
                                {availableClasses.length > 0 && (
                                  <div className="flex items-center gap-2">
                                    {hasMoreClasses && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setShowAllClassesByDisc(prev => ({
                                              ...prev,
                                              [dNorm]: true,
                                            }))
                                          }
                                          className="text-[10px] font-bold text-slate-600 hover:text-indigo-700 cursor-pointer"
                                        >
                                          Ver todas ({effectiveClasses.length})
                                        </button>
                                        <span className="text-slate-300">·</span>
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleSelectAllClassesForDiscipline(disc, availableClasses)
                                      }
                                      className="text-[10px] font-bold text-indigo-700 hover:text-indigo-900 cursor-pointer"
                                    >
                                      Todas
                                    </button>
                                    <span className="text-slate-300">·</span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleClearClassesForDiscipline(disc, availableClasses)
                                      }
                                      className="text-[10px] font-bold text-slate-500 hover:text-rose-600 cursor-pointer"
                                    >
                                      Limpar
                                    </button>
                                  </div>
                                )}
                              </div>

                              {availableClasses.length === 0 ? (
                                <p className="text-[11px] text-amber-800 italic">
                                  Cadastre ou importe as turmas de {activeAcademicYear} acima para selecionar aqui.
                                </p>
                              ) : (
                                <div className="flex flex-wrap gap-1.5">
                                  {availableClasses.map(cls => {
                                    const key = `${cls.id}|${dNorm}`;
                                    const holder = modalAttributionDraft[key] || '';
                                    const isMine = normalizeTeacherKey(holder) === mKey;
                                    const heldByOther = Boolean(holder && !isMine);
                                    return (
                                      <button
                                        key={cls.id}
                                        type="button"
                                        onClick={() => handleToggleModalClassAttribution(cls.id, disc)}
                                        aria-pressed={isMine}
                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors flex items-center gap-1 cursor-pointer ${
                                          isMine
                                            ? 'bg-indigo-600 text-white border-indigo-700'
                                            : heldByOther
                                            ? 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                                        }`}
                                        title={
                                          heldByOther
                                            ? `Atualmente atribuída a ${holder}. Clique para transferir para ${modalDraft.name}.`
                                            : isMine
                                            ? `Remover atribuição de ${cls.name}`
                                            : `Atribuir ${cls.name} em ${disc}`
                                        }
                                      >
                                        {isMine && <Check className="w-3 h-3 shrink-0" />}
                                        <span>{cls.name}</span>
                                        {heldByOther && (
                                          <span className="text-[9px] opacity-80">
                                            ({holder.split(' ')[0]})
                                          </span>
                                        )}
                                      </button>
                                    );
                                  })}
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

              {/* 3. Horários Multiplica */}
              <div className="space-y-2.5 pt-3 border-t border-slate-100">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-amber-600" />
                    <span>Horários Multiplica</span>
                  </span>
                  {modalState.mode === 'edit' && canEdit && (
                    <button
                      type="button"
                      onClick={handleAddModalMultiplicaSlot}
                      className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Adicionar Horário</span>
                    </button>
                  )}
                </div>

                {modalDraft.multiplicaSlots.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">
                    Nenhum horário Multiplica informado.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {modalDraft.multiplicaSlots.map(slot => {
                      const matchedPeriods = resolveMultiplicaPeriodsFromClock(
                        slot.startTime,
                        slot.endTime,
                        effectivePeriods
                      );
                      return (
                        <div
                          key={slot.id}
                          className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            {modalState.mode === 'edit' && canEdit ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <select
                                  value={slot.dayOfWeek}
                                  onChange={e =>
                                    handleUpdateModalMultiplicaSlot(slot.id, {
                                      dayOfWeek: Number(e.target.value),
                                    })
                                  }
                                  className="px-2 py-1 text-xs font-semibold border border-slate-300 rounded-lg bg-white"
                                >
                                  {WEEKDAYS.map(wd => (
                                    <option key={wd.id} value={wd.id}>
                                      {wd.label}
                                    </option>
                                  ))}
                                </select>
                                <div className="flex items-center gap-1 text-xs">
                                  <span className="text-slate-500">Das</span>
                                  <input
                                    type="time"
                                    value={slot.startTime}
                                    onChange={e =>
                                      handleUpdateModalMultiplicaSlot(slot.id, {
                                        startTime: e.target.value,
                                      })
                                    }
                                    className="px-2 py-1 text-xs font-mono font-bold border border-slate-300 rounded-lg bg-white"
                                  />
                                  <span className="text-slate-500">às</span>
                                  <input
                                    type="time"
                                    value={slot.endTime}
                                    onChange={e =>
                                      handleUpdateModalMultiplicaSlot(slot.id, {
                                        endTime: e.target.value,
                                      })
                                    }
                                    className="px-2 py-1 text-xs font-mono font-bold border border-slate-300 rounded-lg bg-white"
                                  />
                                </div>
                              </div>
                            ) : (
                              <span className="text-xs font-bold text-slate-800">
                                {WEEKDAYS.find(w => w.id === slot.dayOfWeek)?.label} • {slot.startTime} às{' '}
                                {slot.endTime}
                              </span>
                            )}

                            {modalState.mode === 'edit' && canEdit && (
                              <button
                                type="button"
                                onClick={() => handleRemoveModalMultiplicaSlot(slot.id)}
                                className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          <div className="text-[11px]">
                            {!isValidMultiplicaRange(slot.startTime, slot.endTime) ? (
                              <span className="text-rose-700 font-semibold flex items-center gap-1">
                                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                <span>O horário de término deve ser maior que o horário de início.</span>
                              </span>
                            ) : matchedPeriods.length > 0 ? (
                              <span className="text-emerald-800 font-semibold flex items-center gap-1">
                                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                <span>
                                  Aulas assimiladas:{' '}
                                  <strong>
                                    {matchedPeriods.map(p => `${p.label} (${p.start}–${p.end})`).join(', ')}
                                  </strong>
                                </span>
                              </span>
                            ) : (
                              <span className="text-amber-700 font-semibold flex items-center gap-1">
                                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                <span>Fora do horário das aulas cadastradas da escola</span>
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {modalValidationError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                    <span>{modalValidationError}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Footer do Modal */}
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={closeModal}
                className="px-4 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-700 cursor-pointer"
              >
                {modalState.mode === 'edit' ? 'Cancelar' : 'Fechar'}
              </button>
              {modalState.mode === 'view' && canEdit && (
                <button
                  type="button"
                  onClick={() => setModalState({ mode: 'edit', userId: modalDraft.userId })}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Editar Docente</span>
                </button>
              )}
              {modalState.mode === 'edit' && canEdit && (
                <button
                  type="button"
                  onClick={handleSaveModalMember}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Save className="w-4 h-4" />
                  <span>Salvar Alterações</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
