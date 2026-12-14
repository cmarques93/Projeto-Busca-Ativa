import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Accessibility,
  ArrowLeft,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Download,
  Edit3,
  Eye,
  Filter,
  HelpCircle,
  Lock,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  canManageEducacaoEspecial,
  EducacaoEspecialAtendimento,
  EducacaoEspecialAtendimentoTipo,
  EducacaoEspecialCronogramaItem,
  EducacaoEspecialMetaBimestral,
  EducacaoEspecialMetaStatus,
  EducacaoEspecialPlano,
  EducacaoEspecialPlanoStatus,
  EducacaoEspecialPresencaStatus,
  School,
  SchoolClass,
  Student,
  TeacherScheduleSlot,
  TimetableWorkspace,
  UserSession,
} from '../types';
import {
  APOIOS_EDUCACAO_ESPECIAL_OPTIONS,
  educacaoEspecialFirestoreService,
  ESTRATEGIAS_DUA_OPTIONS,
  stripConfidentialFromPlano,
} from '../lib/educacaoEspecialFirestoreService';
import { matchesAcademicYear } from '../lib/academicYearState';
import { getStudentDuaSummary, hasStudentDua } from '../utils/studentRiskUtils';
import { normalizeTeacherKey } from '../utils/timetableEngine';
import { formatDateBr, getLocalTodayISO } from '../utils/dateUtils';
import {
  exportGuiaDuaTurmaPdf,
  exportPlanoPaeePdf,
} from '../utils/educacaoEspecialPdf';
import {
  ArchivedYearReadOnlyBanner,
  GlobalAcademicYearSelector,
  useAcademicYear,
} from '../contexts/AcademicYearContext';

interface EducacaoEspecialModuleProps {
  schoolId: string;
  currentSchool?: School | null;
  currentUser: UserSession;
  classes: SchoolClass[];
  students: Student[];
  workspace?: TimetableWorkspace | null;
  teacherSchedules?: TeacherScheduleSlot[];
  activeAcademicYear: number;
  onOpenStudentDetail?: (studentId: string) => void;
  onStudentsUpdated?: (updated: Student[]) => void;
  resetToHubKey?: number;
}

const DEFAULT_METAS_BIMESTRAIS: EducacaoEspecialMetaBimestral[] = [
  { bimestre: '1B', objetivo: '', status: 'em_andamento' },
  { bimestre: '2B', objetivo: '', status: 'em_andamento' },
  { bimestre: '3B', objetivo: '', status: 'em_andamento' },
  { bimestre: '4B', objetivo: '', status: 'em_andamento' },
];

const DIAS_SEMANA = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'] as const;

const ATENDIMENTO_TIPO_META: Record<
  EducacaoEspecialAtendimentoTipo,
  { label: string; badgeClass: string }
> = {
  aee_sala_recursos: {
    label: 'Sala de Recursos / AEE',
    badgeClass: 'bg-violet-50 text-violet-800 border-violet-200',
  },
  devolutiva_familia: {
    label: 'Devolutiva Família',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  rede_apoio: {
    label: 'Rede de Apoio',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  articulacao_docente: {
    label: 'Articulação Docente',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
};

const PRESENCA_LABELS: Record<EducacaoEspecialPresencaStatus, { label: string; badge: string }> = {
  presente: { label: 'Presente', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  ausente: { label: 'Ausente', badge: 'bg-rose-50 text-rose-700 border-rose-200' },
  justificada: { label: 'Justificada', badge: 'bg-amber-50 text-amber-800 border-amber-200' },
  nao_se_aplica: { label: 'N/A', badge: 'bg-slate-100 text-slate-600 border-slate-200' },
};

const PLANO_STATUS_META: Record<
  EducacaoEspecialPlanoStatus,
  { label: string; badge: string }
> = {
  ativo: { label: 'PAEE ativo', badge: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  em_revisao: { label: 'Em revisão', badge: 'bg-amber-50 text-amber-800 border-amber-200' },
  concluido: { label: 'Concluído', badge: 'bg-slate-100 text-slate-700 border-slate-200' },
};

function matchesTeacherName(candidate?: string, targetKeys?: Set<string>): boolean {
  if (!candidate || !targetKeys || targetKeys.size === 0) return false;
  const key = normalizeTeacherKey(candidate);
  if (!key) return false;
  if (targetKeys.has(key)) return true;
  for (const tk of targetKeys) {
    if (tk.length >= 4 && (key.includes(tk) || tk.includes(key))) {
      return true;
    }
  }
  return false;
}

export const EducacaoEspecialModule: React.FC<EducacaoEspecialModuleProps> = ({
  schoolId,
  currentSchool,
  currentUser,
  classes,
  students,
  workspace,
  teacherSchedules = [],
  activeAcademicYear,
  onOpenStudentDetail,
  onStudentsUpdated,
  resetToHubKey = 0,
}) => {
  // Controle rigoroso LGPD/ECA:
  // Gestão (admin_escola, admin, gestao_paac, super_admin) e Professor Especialista (isAeeSpecialist) têm acesso completo.
  // Professores regulares acessam EXCLUSIVAMENTE a aba "Guia DUA" (somente leitura) de suas turmas.
  const canManage = useMemo(() => canManageEducacaoEspecial(currentUser), [currentUser]);
  const { isArchived } = useAcademicYear();
  const canWrite = canManage && !isArchived;

  const [activeTab, setActiveTab] = useState<'planos' | 'diario_aee' | 'guia_dua'>(
    canManage ? 'planos' : 'guia_dua'
  );
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [showHelpTooltip, setShowHelpTooltip] = useState(false);

  // Dados em tempo real (Firestore ou Demo 2027)
  const [planos, setPlanos] = useState<EducacaoEspecialPlano[]>(() =>
    educacaoEspecialFirestoreService.getCachedPlanos(schoolId, activeAcademicYear, canManage)
  );
  const [atendimentos, setAtendimentos] = useState<EducacaoEspecialAtendimento[]>(() =>
    canManage
      ? educacaoEspecialFirestoreService.getCachedAtendimentos(schoolId, activeAcademicYear)
      : []
  );

  // Busca e filtros recolhíveis
  const [searchTerm, setSearchTerm] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [classFilter, setClassFilter] = useState('todas');
  const [apoioFilter, setApoioFilter] = useState('todos');
  const [statusFilter, setStatusFilter] = useState<'todos' | EducacaoEspecialPlanoStatus | 'sem_paee'>('todos');

  // Filtros do Diário AEE
  const [aeeSearch, setAeeSearch] = useState('');
  const [showAeeFilters, setShowAeeFilters] = useState(false);
  const [aeeTipoFilter, setAeeTipoFilter] = useState<'todos' | EducacaoEspecialAtendimentoTipo>('todos');
  const [aeeStudentFilter, setAeeStudentFilter] = useState('todos');

  // Guia DUA — turma selecionada
  const [guiaClassId, setGuiaClassId] = useState<string>('todas');

  // Toast feedback
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Modal: Adicionar / Selecionar estudante para PAEE
  const [isAddStudentModalOpen, setIsAddStudentModalOpen] = useState(false);
  const [addStudentSearch, setAddStudentSearch] = useState('');

  // Estado de edição do Plano PAEE selecionado
  const [savingPlano, setSavingPlano] = useState(false);
  const [customEstrategia, setCustomEstrategia] = useState('');
  const [planoForm, setPlanoForm] = useState<{
    status: EducacaoEspecialPlanoStatus;
    apoiosAtivos: string[];
    potencialidades: string;
    barreiras: string;
    estrategiasDua: string[];
    estrategiasAvaliacao: string;
    metasBimestrais: EducacaoEspecialMetaBimestral[];
    cronogramaAee: EducacaoEspecialCronogramaItem[];
    profissionalResponsavel: string;
    observacoesSigilosas: string;
  } | null>(null);

  // Modal: Novo / Editar Atendimento AEE ou Devolutiva
  const [isAeeModalOpen, setIsAeeModalOpen] = useState(false);
  const [editingAee, setEditingAee] = useState<EducacaoEspecialAtendimento | null>(null);
  const [savingAee, setSavingAee] = useState(false);
  const [aeeForm, setAeeForm] = useState<{
    studentId: string;
    tipo: EducacaoEspecialAtendimentoTipo;
    data: string;
    presenca: EducacaoEspecialPresencaStatus;
    objetivo: string;
    evolucao: string;
    participantes: string;
    encaminhamentos: string;
    sigiloso: boolean;
  }>({
    studentId: '',
    tipo: 'aee_sala_recursos',
    data: getLocalTodayISO(),
    presenca: 'presente',
    objetivo: '',
    evolucao: '',
    participantes: '',
    encaminhamentos: '',
    sigiloso: false,
  });

  // Garante que professor regular nunca saia da aba Guia DUA
  useEffect(() => {
    if (!canManage && activeTab !== 'guia_dua') {
      setActiveTab('guia_dua');
      setSelectedStudentId(null);
    }
  }, [canManage, activeTab]);

  // Reset ao clicar novamente no módulo no menu
  useEffect(() => {
    if (resetToHubKey > 0) {
      setSelectedStudentId(null);
      setActiveTab(canManage ? 'planos' : 'guia_dua');
    }
  }, [resetToHubKey, canManage]);

  // Assinaturas Firestore / Demo Mode
  useEffect(() => {
    const unsubPlanos = educacaoEspecialFirestoreService.subscribePlanos(
      schoolId,
      activeAcademicYear,
      list => setPlanos(list),
      canManage
    );
    let unsubAtend = () => {};
    if (canManage) {
      unsubAtend = educacaoEspecialFirestoreService.subscribeAtendimentos(
        schoolId,
        activeAcademicYear,
        list => setAtendimentos(list)
      );
    } else {
      setAtendimentos([]);
    }
    return () => {
      unsubPlanos();
      unsubAtend();
    };
  }, [schoolId, activeAcademicYear, canManage]);

  const showToast = useCallback((text: string, type: 'ok' | 'err' = 'ok') => {
    setFeedback({ type, text });
    window.setTimeout(() => {
      setFeedback(prev => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  // Estudantes e turmas do ano letivo ativo
  const yearStudents = useMemo(
    () =>
      students
        .filter(
          s =>
            s.status !== 'transferido' &&
            matchesAcademicYear(s.anoLetivo, activeAcademicYear)
        )
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [students, activeAcademicYear]
  );

  const yearClasses = useMemo(
    () =>
      classes
        .filter(c => matchesAcademicYear(c.anoLetivo, activeAcademicYear))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [classes, activeAcademicYear]
  );

  // Turmas em que o professor regular leciona (para escopo estrito do Guia DUA)
  const teacherAllowedClassIds = useMemo(() => {
    if (canManage) {
      return new Set(yearClasses.map(c => c.id));
    }

    const keys = new Set<string>();
    const mainKey = normalizeTeacherKey(currentUser.name);
    if (mainKey) keys.add(mainKey);

    if (workspace?.teachers) {
      const matchedTeacher = workspace.teachers.find(
        t =>
          (currentUser.id && (t.userId === currentUser.id || t.id === currentUser.id)) ||
          matchesTeacherName(t.name, keys)
      );
      if (matchedTeacher?.name) {
        const k = normalizeTeacherKey(matchedTeacher.name);
        if (k) keys.add(k);
      }
    }

    const classIds = new Set<string>();
    const classNames = new Set<string>();

    (workspace?.matrix || []).forEach(m => {
      if (matchesTeacherName(m.teacherName, keys)) {
        if (m.classId) classIds.add(m.classId);
        if (m.className) classNames.add(m.className.trim().toLowerCase());
      }
    });

    (workspace?.cells || []).forEach(cell => {
      if (matchesTeacherName(cell.teacherName, keys)) {
        if (cell.classId) classIds.add(cell.classId);
        if (cell.className) classNames.add(cell.className.trim().toLowerCase());
      }
    });

    teacherSchedules.forEach(slot => {
      const byId = Boolean(currentUser.id && slot.teacherId === currentUser.id);
      if (byId || matchesTeacherName(slot.teacherName, keys)) {
        if (slot.classId) classIds.add(slot.classId);
        if (slot.className) classNames.add(slot.className.trim().toLowerCase());
      }
    });

    const resolved = new Set<string>();
    yearClasses.forEach(c => {
      if (classIds.has(c.id) || classNames.has(c.name.trim().toLowerCase())) {
        resolved.add(c.id);
      }
    });

    return resolved;
  }, [canManage, yearClasses, workspace, teacherSchedules, currentUser.id, currentUser.name]);

  const visibleGuiaClasses = useMemo(
    () => yearClasses.filter(c => teacherAllowedClassIds.has(c.id)),
    [yearClasses, teacherAllowedClassIds]
  );

  // Mapa de Planos PAEE por studentId (removendo campos sigilosos para professores regulares)
  const planoByStudentId = useMemo(() => {
    const map = new Map<string, EducacaoEspecialPlano>();
    planos.forEach(p => {
      map.set(
        p.studentId,
        canManage ? p : ({ ...stripConfidentialFromPlano(p), observacoesSigilosas: undefined } as EducacaoEspecialPlano)
      );
    });
    return map;
  }, [planos, canManage]);

  // Estudantes acompanhados (sinalizados com DUA/Inclusão OU já possuem Plano PAEE)
  const accompaniedStudents = useMemo(() => {
    return yearStudents.filter(s => hasStudentDua(s) || planoByStudentId.has(s.id));
  }, [yearStudents, planoByStudentId]);

  // Contagem de atendimentos por estudante (apenas gestão/AEE)
  const atendimentosCountByStudent = useMemo(() => {
    const map = new Map<string, number>();
    atendimentos.forEach(a => {
      map.set(a.studentId, (map.get(a.studentId) || 0) + 1);
    });
    return map;
  }, [atendimentos]);

  // Inicializa formulário quando um estudante é selecionado para editar PAEE
  const openStudentPaee = useCallback(
    (student: Student) => {
      if (!canManage) return;
      const existing = planoByStudentId.get(student.id);
      const duaInfo = getStudentDuaSummary(student);

      const metasMap = new Map<string, EducacaoEspecialMetaBimestral>();
      (existing?.metasBimestrais || []).forEach(m => metasMap.set(m.bimestre, m));
      const normalizedMetas: EducacaoEspecialMetaBimestral[] = DEFAULT_METAS_BIMESTRAIS.map(
        def => metasMap.get(def.bimestre) || { ...def }
      );

      setSelectedStudentId(student.id);
      setCustomEstrategia('');
      setPlanoForm({
        status: existing?.status || 'ativo',
        apoiosAtivos: existing?.apoiosAtivos?.length
          ? [...existing.apoiosAtivos]
          : ['Adaptação Curricular'],
        potencialidades: existing?.potencialidades || '',
        barreiras: existing?.barreiras || '',
        estrategiasDua: existing?.estrategiasDua?.length
          ? [...existing.estrategiasDua]
          : duaInfo.tags.slice(0, 4),
        estrategiasAvaliacao: existing?.estrategiasAvaliacao || duaInfo.needsText || '',
        metasBimestrais: normalizedMetas,
        cronogramaAee: existing?.cronogramaAee?.length ? [...existing.cronogramaAee] : [],
        profissionalResponsavel: existing?.profissionalResponsavel || currentUser.name,
        observacoesSigilosas: existing?.observacoesSigilosas || '',
      });
    },
    [canManage, planoByStudentId, currentUser.name]
  );

  const selectedStudent = useMemo(
    () => (selectedStudentId ? yearStudents.find(s => s.id === selectedStudentId) || null : null),
    [selectedStudentId, yearStudents]
  );

  const selectedPlano = useMemo(
    () => (selectedStudentId ? planoByStudentId.get(selectedStudentId) || null : null),
    [selectedStudentId, planoByStudentId]
  );

  const handleToggleChip = (field: 'apoiosAtivos' | 'estrategiasDua', value: string) => {
    setPlanoForm(prev => {
      if (!prev) return prev;
      const exists = prev[field].includes(value);
      return {
        ...prev,
        [field]: exists ? prev[field].filter(v => v !== value) : [...prev[field], value],
      };
    });
  };

  const handleAddCustomEstrategia = () => {
    const clean = customEstrategia.trim();
    if (!clean) return;
    setPlanoForm(prev => {
      if (!prev) return prev;
      if (prev.estrategiasDua.includes(clean)) return prev;
      return { ...prev, estrategiasDua: [...prev.estrategiasDua, clean] };
    });
    setCustomEstrategia('');
  };

  const handleAddCronogramaRow = () => {
    setPlanoForm(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        cronogramaAee: [
          ...prev.cronogramaAee,
          {
            diaSemana: 'Segunda',
            horario: '13:30 - 14:20',
            local: 'Sala de Recursos / AEE',
            tipo: 'AEE / Sala de Recursos',
          },
        ],
      };
    });
  };

  const handleSavePlano = async () => {
    if (!canWrite || !selectedStudent || !planoForm) return;
    setSavingPlano(true);
    try {
      await educacaoEspecialFirestoreService.savePlano(
        {
          id: selectedPlano?.id,
          createdAt: selectedPlano?.createdAt,
          anoLetivo: activeAcademicYear,
          studentId: selectedStudent.id,
          studentName: selectedStudent.name,
          classId: selectedStudent.classId,
          className: selectedStudent.className,
          ra: selectedStudent.ra,
          status: planoForm.status,
          apoiosAtivos: planoForm.apoiosAtivos,
          potencialidades: planoForm.potencialidades,
          barreiras: planoForm.barreiras,
          estrategiasDua: planoForm.estrategiasDua,
          estrategiasAvaliacao: planoForm.estrategiasAvaliacao,
          metasBimestrais: planoForm.metasBimestrais,
          cronogramaAee: planoForm.cronogramaAee,
          profissionalResponsavel: planoForm.profissionalResponsavel,
          observacoesSigilosas: planoForm.observacoesSigilosas,
        },
        currentUser,
        schoolId,
        {
          allStudents: students,
          onStudentsUpdated,
        }
      );
      showToast(`Plano PAEE de ${selectedStudent.name} salvo e sincronizado com o Guia DUA.`);
    } catch (err: any) {
      showToast(err?.message || 'Erro ao salvar Plano PAEE.', 'err');
    } finally {
      setSavingPlano(false);
    }
  };

  const handleExportCurrentPaeePdf = () => {
    if (!selectedStudent || !planoForm) return;
    const draftPlano: EducacaoEspecialPlano = {
      id: selectedPlano?.id || `paee_${activeAcademicYear}_${selectedStudent.id}`,
      schoolId,
      anoLetivo: activeAcademicYear,
      studentId: selectedStudent.id,
      studentName: selectedStudent.name,
      classId: selectedStudent.classId,
      className: selectedStudent.className,
      ra: selectedStudent.ra,
      status: planoForm.status,
      apoiosAtivos: planoForm.apoiosAtivos,
      potencialidades: planoForm.potencialidades,
      barreiras: planoForm.barreiras,
      estrategiasDua: planoForm.estrategiasDua,
      estrategiasAvaliacao: planoForm.estrategiasAvaliacao,
      metasBimestrais: planoForm.metasBimestrais,
      cronogramaAee: planoForm.cronogramaAee,
      profissionalResponsavel: planoForm.profissionalResponsavel,
      createdAt: selectedPlano?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    exportPlanoPaeePdf({
      school: currentSchool,
      plano: draftPlano,
      student: selectedStudent,
      anoLetivo: activeAcademicYear,
    });
  };

  // Diário AEE — abrir modal novo/editar
  const openNewAeeModal = (
    presetStudentId?: string,
    presetTipo: EducacaoEspecialAtendimentoTipo = 'aee_sala_recursos'
  ) => {
    if (!canWrite) return;
    setEditingAee(null);
    setAeeForm({
      studentId: presetStudentId || accompaniedStudents[0]?.id || '',
      tipo: presetTipo,
      data: getLocalTodayISO(),
      presenca: presetTipo === 'aee_sala_recursos' ? 'presente' : 'nao_se_aplica',
      objetivo: '',
      evolucao: '',
      participantes: '',
      encaminhamentos: '',
      sigiloso: presetTipo === 'devolutiva_familia' || presetTipo === 'rede_apoio',
    });
    setIsAeeModalOpen(true);
  };

  const openEditAeeModal = (item: EducacaoEspecialAtendimento) => {
    if (!canWrite) return;
    setEditingAee(item);
    setAeeForm({
      studentId: item.studentId,
      tipo: item.tipo,
      data: item.data,
      presenca: item.presenca,
      objetivo: item.objetivo,
      evolucao: item.evolucao,
      participantes: item.participantes || '',
      encaminhamentos: item.encaminhamentos || '',
      sigiloso: item.sigiloso,
    });
    setIsAeeModalOpen(true);
  };

  const handleSaveAee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    const stu = yearStudents.find(s => s.id === aeeForm.studentId);
    if (!stu) {
      showToast('Selecione o estudante.', 'err');
      return;
    }
    if (!aeeForm.objetivo.trim() || !aeeForm.evolucao.trim()) {
      showToast('Preencha objetivo e evolução/registro.', 'err');
      return;
    }

    setSavingAee(true);
    try {
      await educacaoEspecialFirestoreService.saveAtendimento(
        {
          id: editingAee?.id,
          createdAt: editingAee?.createdAt,
          anoLetivo: activeAcademicYear,
          studentId: stu.id,
          studentName: stu.name,
          classId: stu.classId,
          className: stu.className,
          tipo: aeeForm.tipo,
          data: aeeForm.data,
          presenca: aeeForm.presenca,
          objetivo: aeeForm.objetivo,
          evolucao: aeeForm.evolucao,
          participantes: aeeForm.participantes,
          encaminhamentos: aeeForm.encaminhamentos,
          sigiloso: aeeForm.sigiloso,
        },
        currentUser,
        schoolId
      );
      setIsAeeModalOpen(false);
      setEditingAee(null);
      showToast(editingAee ? 'Registro atualizado.' : 'Atendimento registrado com sucesso.');
    } catch (err: any) {
      showToast(err?.message || 'Erro ao salvar atendimento.', 'err');
    } finally {
      setSavingAee(false);
    }
  };

  const handleDeleteAee = async (item: EducacaoEspecialAtendimento) => {
    if (!canWrite) return;
    try {
      await educacaoEspecialFirestoreService.deleteAtendimento(item, schoolId);
      showToast('Registro removido.');
    } catch (err: any) {
      showToast(err?.message || 'Erro ao remover registro.', 'err');
    }
  };

  // Listas filtradas — Aba Planos PAEE
  const filteredAccompanied = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return accompaniedStudents.filter(stu => {
      const plano = planoByStudentId.get(stu.id);
      if (classFilter !== 'todas' && stu.classId !== classFilter) return false;
      if (apoioFilter !== 'todos' && !(plano?.apoiosAtivos || []).includes(apoioFilter)) {
        return false;
      }
      if (statusFilter === 'sem_paee' && plano) return false;
      if (
        statusFilter !== 'todos' &&
        statusFilter !== 'sem_paee' &&
        plano?.status !== statusFilter
      ) {
        return false;
      }
      if (q) {
        const hay = `${stu.name} ${stu.className} ${stu.ra || ''} ${(plano?.estrategiasDua || []).join(' ')} ${(plano?.apoiosAtivos || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [accompaniedStudents, planoByStudentId, classFilter, apoioFilter, statusFilter, searchTerm]);

  // Listas filtradas — Aba Diário AEE
  const filteredAtendimentos = useMemo(() => {
    const q = aeeSearch.trim().toLowerCase();
    return atendimentos.filter(item => {
      if (aeeTipoFilter !== 'todos' && item.tipo !== aeeTipoFilter) return false;
      if (aeeStudentFilter !== 'todos' && item.studentId !== aeeStudentFilter) return false;
      if (q) {
        const hay = `${item.studentName} ${item.className} ${item.objetivo} ${item.evolucao} ${item.participantes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [atendimentos, aeeTipoFilter, aeeStudentFilter, aeeSearch]);

  // Estudantes disponíveis no Guia DUA (respeitando escopo de turmas do professor regular)
  const guiaDuaStudentsByClass = useMemo(() => {
    const allowedClasses =
      guiaClassId === 'todas'
        ? visibleGuiaClasses
        : visibleGuiaClasses.filter(c => c.id === guiaClassId);

    return allowedClasses.map(cls => {
      const classStudents = accompaniedStudents.filter(s => s.classId === cls.id);
      const classStrategies = new Set<string>();
      classStudents.forEach(s => {
        const p = planoByStudentId.get(s.id);
        if (p?.estrategiasDua?.length) {
          p.estrategiasDua.forEach(st => classStrategies.add(st));
        } else {
          getStudentDuaSummary(s).tags.forEach(t => classStrategies.add(t));
        }
      });
      return {
        cls,
        students: classStudents,
        consolidatedStrategies: Array.from(classStrategies),
      };
    });
  }, [visibleGuiaClasses, guiaClassId, accompaniedStudents, planoByStudentId]);

  const activePaeeCount = useMemo(
    () => planos.filter(p => p.status !== 'concluido').length,
    [planos]
  );

  // Lista para modal de incluir estudante ainda sem PAEE/DUA
  const candidateStudentsToAdd = useMemo(() => {
    const q = addStudentSearch.trim().toLowerCase();
    const list = yearStudents.filter(s => !planoByStudentId.has(s.id));
    if (!q) {
      // Prioriza quem já tem selo DUA no cadastro
      return [...list].sort((a, b) => Number(hasStudentDua(b)) - Number(hasStudentDua(a))).slice(0, 40);
    }
    return list
      .filter(s => `${s.name} ${s.className} ${s.ra || ''}`.toLowerCase().includes(q))
      .slice(0, 40);
  }, [yearStudents, planoByStudentId, addStudentSearch]);

  return (
    <div className="space-y-4">
      {/* Cabeçalho Minimalista */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {selectedStudent ? (
            <button
              type="button"
              onClick={() => setSelectedStudentId(null)}
              className="p-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer"
              title="Voltar à lista"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          ) : (
            <div className="w-10 h-10 rounded-xl bg-violet-50 border border-violet-200 text-violet-700 flex items-center justify-center shrink-0">
              <Accessibility className="w-5 h-5" />
            </div>
          )}
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900">
                {selectedStudent ? selectedStudent.name : 'Educação Especial'}
              </h2>
              <span className="px-2 py-0.5 rounded-lg bg-violet-50 border border-violet-200 text-violet-800 text-[11px] font-bold">
                {activeAcademicYear}
              </span>
              {!canManage && (
                <span className="px-2 py-0.5 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1">
                  <Eye className="w-3 h-3" /> Guia DUA
                </span>
              )}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowHelpTooltip(v => !v)}
                  className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                  title="Conformidade LGPD / ECA"
                >
                  <HelpCircle className="w-4 h-4" />
                </button>
                {showHelpTooltip && (
                  <div className="absolute left-0 top-7 z-30 w-72 bg-slate-900 text-white text-[11px] leading-relaxed rounded-xl p-3 shadow-lg">
                    Foco estritamente pedagógico (PAEE, AEE e estratégias DUA), sem upload de laudos médicos. Professores regulares visualizam apenas o Guia DUA das suas turmas.
                  </div>
                )}
              </div>
            </div>
            {selectedStudent && (
              <p className="text-xs text-slate-500">
                {selectedStudent.className} {selectedStudent.ra ? `• RA ${selectedStudent.ra}` : ''}
              </p>
            )}
          </div>
        </div>

        {/* Ações principais à direita */}
        <div className="flex flex-wrap items-center gap-2">
          <GlobalAcademicYearSelector compact label="Ano Letivo" />
          {selectedStudent && canManage && planoForm ? (
            <>
              <button
                type="button"
                onClick={handleExportCurrentPaeePdf}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-violet-700" />
                Plano PAEE (PDF)
              </button>
              {canWrite && (
                <>
                  <button
                    type="button"
                    onClick={() => openNewAeeModal(selectedStudent.id, 'aee_sala_recursos')}
                    className="px-3 py-2 rounded-xl border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <CalendarClock className="w-3.5 h-3.5" />
                    Registrar AEE
                  </button>
                  <button
                    type="button"
                    onClick={handleSavePlano}
                    disabled={savingPlano}
                    className="px-4 py-2 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {savingPlano ? 'Salvando...' : 'Salvar PAEE'}
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              {canWrite && activeTab === 'planos' && (
                <button
                  type="button"
                  onClick={() => {
                    setAddStudentSearch('');
                    setIsAddStudentModalOpen(true);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Novo PAEE
                </button>
              )}
              {canWrite && activeTab === 'diario_aee' && (
                <button
                  type="button"
                  onClick={() => openNewAeeModal(undefined, 'aee_sala_recursos')}
                  className="px-3.5 py-2 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Novo Registro
                </button>
              )}
              {activeTab === 'guia_dua' && visibleGuiaClasses.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const targetCls =
                      guiaClassId !== 'todas'
                        ? visibleGuiaClasses.find(c => c.id === guiaClassId)
                        : null;
                    const exportStudents = targetCls
                      ? accompaniedStudents.filter(s => s.classId === targetCls.id)
                      : accompaniedStudents.filter(s => teacherAllowedClassIds.has(s.classId));
                    exportGuiaDuaTurmaPdf({
                      school: currentSchool,
                      className: targetCls ? targetCls.name : 'Turmas Atribuídas',
                      students: exportStudents,
                      planos: Array.from(planoByStudentId.values()),
                      anoLetivo: activeAcademicYear,
                    });
                  }}
                  className="px-3.5 py-2 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Guia DUA da Turma (PDF)
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <ArchivedYearReadOnlyBanner compact />

      {/* Feedback Toast */}
      {feedback && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold flex items-center justify-between gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{feedback.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Abas Principais (somente Gestão/AEE vê as 3 abas; professor regular vê somente Guia DUA) */}
      {!selectedStudent && canManage && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex bg-white border border-slate-200 rounded-xl p-1 gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('planos')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                activeTab === 'planos'
                  ? 'bg-violet-700 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              Planos PAEE
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] ${
                  activeTab === 'planos'
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                {activePaeeCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('diario_aee')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                activeTab === 'diario_aee'
                  ? 'bg-violet-700 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5" />
              Diário AEE &amp; Devolutivas
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] ${
                  activeTab === 'diario_aee'
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                {atendimentos.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('guia_dua')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                activeTab === 'guia_dua'
                  ? 'bg-violet-700 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              Guia DUA
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-semibold tabular-nums">
              {accompaniedStudents.length} DUA / Inclusão
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-semibold tabular-nums">
              {activePaeeCount} PAEE ativos
            </span>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* FICHA PEDAGÓGICA E PAEE DO ESTUDANTE (GESTÃO / ESPECIALISTA AEE)          */}
      {/* ========================================================================= */}
      {selectedStudent && canManage && planoForm && (
        <div className="space-y-4">
          {/* Barra superior de status + atalho Ficha Geral */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Situação do PAEE
                </label>
                <select
                  value={planoForm.status}
                  onChange={e =>
                    setPlanoForm(prev =>
                      prev
                        ? { ...prev, status: e.target.value as EducacaoEspecialPlanoStatus }
                        : prev
                    )
                  }
                  className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white font-bold text-slate-800 text-xs"
                >
                  <option value="ativo">PAEE ativo</option>
                  <option value="em_revisao">Em revisão</option>
                  <option value="concluido">Concluído</option>
                </select>
              </div>
              <div className="min-w-[220px]">
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Professor AEE / Responsável
                </label>
                <input
                  type="text"
                  value={planoForm.profissionalResponsavel}
                  onChange={e =>
                    setPlanoForm(prev =>
                      prev ? { ...prev, profissionalResponsavel: e.target.value } : prev
                    )
                  }
                  placeholder="Nome do especialista AEE/PAEE"
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-800"
                />
              </div>
            </div>

            {onOpenStudentDetail && (
              <button
                type="button"
                onClick={() => onOpenStudentDetail(selectedStudent.id)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Abrir Ficha Geral
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* 1. Apoios Ativos e Potencialidades */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700 mb-2">
                  Apoios Ativos
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {APOIOS_EDUCACAO_ESPECIAL_OPTIONS.map(opt => {
                    const active = planoForm.apoiosAtivos.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => handleToggleChip('apoiosAtivos', opt)}
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                          active
                            ? 'bg-violet-700 text-white border-violet-700'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-violet-300'
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wide text-slate-700 mb-1.5">
                  Potencialidades e Interesses
                </label>
                <textarea
                  rows={3}
                  value={planoForm.potencialidades}
                  onChange={e =>
                    setPlanoForm(prev =>
                      prev ? { ...prev, potencialidades: e.target.value } : prev
                    )
                  }
                  placeholder="Habilidades, interesses, formas preferenciais de expressão e pontos fortes..."
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wide text-slate-700 mb-1.5">
                  Barreiras de Aprendizagem Identificadas
                </label>
                <textarea
                  rows={3}
                  value={planoForm.barreiras}
                  onChange={e =>
                    setPlanoForm(prev => (prev ? { ...prev, barreiras: e.target.value } : prev))
                  }
                  placeholder="Barreiras pedagógicas, comunicacionais ou ambientais (sem dados clínicos)..."
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                />
              </div>
            </div>

            {/* 2. Estratégias DUA e Adaptações Avaliativas */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Estratégias DUA Recomendadas
                  </h3>
                  <span className="text-[10px] font-semibold text-violet-700 inline-flex items-center gap-1">
                    <Sparkles className="w-3 h-3" /> Conectado ao Planejamento
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ESTRATEGIAS_DUA_OPTIONS.map(opt => {
                    const active = planoForm.estrategiasDua.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => handleToggleChip('estrategiasDua', opt)}
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                          active
                            ? 'bg-indigo-700 text-white border-indigo-700'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300'
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                  {planoForm.estrategiasDua
                    .filter(s => !(ESTRATEGIAS_DUA_OPTIONS as readonly string[]).includes(s))
                    .map(custom => (
                      <button
                        key={custom}
                        type="button"
                        onClick={() => handleToggleChip('estrategiasDua', custom)}
                        className="px-2.5 py-1.5 rounded-xl text-xs font-semibold border bg-indigo-50 text-indigo-800 border-indigo-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>{custom}</span>
                        <X className="w-3 h-3" />
                      </button>
                    ))}
                </div>

                <div className="mt-2 flex gap-1.5">
                  <input
                    type="text"
                    value={customEstrategia}
                    onChange={e => setCustomEstrategia(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomEstrategia();
                      }
                    }}
                    placeholder="Adicionar estratégia específica..."
                    className="flex-1 px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomEstrategia}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
                  >
                    Incluir
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wide text-slate-700 mb-1.5">
                  Adaptações Pedagógicas e Avaliativas (Guia DUA)
                </label>
                <textarea
                  rows={4}
                  value={planoForm.estrategiasAvaliacao}
                  onChange={e =>
                    setPlanoForm(prev =>
                      prev ? { ...prev, estrategiasAvaliacao: e.target.value } : prev
                    )
                  }
                  placeholder="Orientações práticas para sala de aula e avaliações (visíveis aos docentes da turma no Guia DUA)..."
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                />
              </div>

              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                <label className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-amber-900 mb-1.5">
                  <Lock className="w-3.5 h-3.5" />
                  Notas Internas — Família / Rede (Sigilo LGPD)
                </label>
                <textarea
                  rows={2}
                  value={planoForm.observacoesSigilosas}
                  onChange={e =>
                    setPlanoForm(prev =>
                      prev ? { ...prev, observacoesSigilosas: e.target.value } : prev
                    )
                  }
                  placeholder="Anotações restritas à Gestão e AEE (nunca exibidas no Guia DUA dos professores)..."
                  className="w-full p-2 rounded-lg border border-amber-200 bg-white text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-amber-400"
                />
              </div>
            </div>
          </div>

          {/* 3. Metas Bimestrais */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
              Metas Pedagógicas Bimestrais ({activeAcademicYear})
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {planoForm.metasBimestrais.map((meta, idx) => (
                <div
                  key={meta.bimestre}
                  className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-violet-800">
                      {meta.bimestre.replace('B', 'º Bimestre')}
                    </span>
                    <select
                      value={meta.status}
                      onChange={e => {
                        const nextStatus = e.target.value as EducacaoEspecialMetaStatus;
                        setPlanoForm(prev => {
                          if (!prev) return prev;
                          const copy = [...prev.metasBimestrais];
                          copy[idx] = { ...copy[idx], status: nextStatus };
                          return { ...prev, metasBimestrais: copy };
                        });
                      }}
                      className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-700"
                    >
                      <option value="em_andamento">Em andamento</option>
                      <option value="atingida">Atingida</option>
                      <option value="revisar">Revisar</option>
                    </select>
                  </div>
                  <textarea
                    rows={2}
                    value={meta.objetivo}
                    onChange={e => {
                      const val = e.target.value;
                      setPlanoForm(prev => {
                        if (!prev) return prev;
                        const copy = [...prev.metasBimestrais];
                        copy[idx] = { ...copy[idx], objetivo: val };
                        return { ...prev, metasBimestrais: copy };
                      });
                    }}
                    placeholder="Objetivo pedagógico observável para o bimestre..."
                    className="w-full p-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                  />
                </div>
              ))}
            </div>
          </div>

          {/* 4. Cronograma Semanal AEE / Contraturno */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                Cronograma Semanal AEE / Contraturno
              </h3>
              <button
                type="button"
                onClick={handleAddCronogramaRow}
                className="px-2.5 py-1.5 rounded-xl bg-violet-50 hover:bg-violet-100 border border-violet-200 text-violet-800 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Adicionar horário
              </button>
            </div>

            {planoForm.cronogramaAee.length === 0 ? (
              <p className="text-xs text-slate-500">Nenhum horário semanal cadastrado.</p>
            ) : (
              <div className="space-y-2">
                {planoForm.cronogramaAee.map((slot, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2.5 rounded-xl border border-slate-200 bg-slate-50/50"
                  >
                    <select
                      value={slot.diaSemana}
                      onChange={e =>
                        setPlanoForm(prev => {
                          if (!prev) return prev;
                          const copy = [...prev.cronogramaAee];
                          copy[idx] = { ...copy[idx], diaSemana: e.target.value };
                          return { ...prev, cronogramaAee: copy };
                        })
                      }
                      className="sm:col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold"
                    >
                      {DIAS_SEMANA.map(d => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={slot.horario}
                      onChange={e =>
                        setPlanoForm(prev => {
                          if (!prev) return prev;
                          const copy = [...prev.cronogramaAee];
                          copy[idx] = { ...copy[idx], horario: e.target.value };
                          return { ...prev, cronogramaAee: copy };
                        })
                      }
                      placeholder="13:30 - 14:20"
                      className="sm:col-span-3 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                    />
                    <select
                      value={slot.tipo}
                      onChange={e =>
                        setPlanoForm(prev => {
                          if (!prev) return prev;
                          const copy = [...prev.cronogramaAee];
                          copy[idx] = {
                            ...copy[idx],
                            tipo: e.target.value as EducacaoEspecialCronogramaItem['tipo'],
                          };
                          return { ...prev, cronogramaAee: copy };
                        })
                      }
                      className="sm:col-span-3 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                    >
                      <option value="AEE / Sala de Recursos">AEE / Sala de Recursos</option>
                      <option value="Apoio em Sala">Apoio em Sala</option>
                      <option value="Contraturno">Contraturno</option>
                      <option value="Articulação Pedagógica">Articulação Pedagógica</option>
                    </select>
                    <input
                      type="text"
                      value={slot.local}
                      onChange={e =>
                        setPlanoForm(prev => {
                          if (!prev) return prev;
                          const copy = [...prev.cronogramaAee];
                          copy[idx] = { ...copy[idx], local: e.target.value };
                          return { ...prev, cronogramaAee: copy };
                        })
                      }
                      placeholder="Local / Sala"
                      className="sm:col-span-3 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setPlanoForm(prev =>
                          prev
                            ? {
                                ...prev,
                                cronogramaAee: prev.cronogramaAee.filter((_, i) => i !== idx),
                              }
                            : prev
                        )
                      }
                      className="sm:col-span-1 p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 justify-self-end cursor-pointer"
                      title="Remover horário"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 5. Histórico rápido de AEE / Devolutivas deste estudante */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                Últimos Atendimentos AEE e Devolutivas
              </h3>
              <button
                type="button"
                onClick={() => openNewAeeModal(selectedStudent.id, 'devolutiva_familia')}
                className="px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Devolutiva Família
              </button>
            </div>
            {atendimentos.filter(a => a.studentId === selectedStudent.id).length === 0 ? (
              <p className="text-xs text-slate-500">Nenhum atendimento registrado ainda.</p>
            ) : (
              <div className="space-y-2">
                {atendimentos
                  .filter(a => a.studentId === selectedStudent.id)
                  .slice(0, 6)
                  .map(item => {
                    const meta = ATENDIMENTO_TIPO_META[item.tipo] || {
                      label: String(item.tipo || 'Atendimento'),
                      badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
                    };
                    const pres = PRESENCA_LABELS[item.presenca] || {
                      label: String(item.presenca || '—'),
                      badge: 'bg-slate-100 text-slate-700 border-slate-200',
                    };
                    return (
                      <div
                        key={item.id}
                        className="p-3 rounded-xl border border-slate-200 bg-slate-50/40 flex flex-wrap items-start justify-between gap-2"
                      >
                        <div className="space-y-1 flex-1 min-w-[220px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-slate-900">
                              {formatDateBr(item.data)}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-lg border text-[10px] font-bold ${meta.badgeClass}`}
                            >
                              {meta.label}
                            </span>
                            {item.presenca !== 'nao_se_aplica' && (
                              <span
                                className={`px-2 py-0.5 rounded-lg border text-[10px] font-bold ${pres.badge}`}
                              >
                                {pres.label}
                              </span>
                            )}
                            {item.sigiloso && (
                              <span className="px-1.5 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold inline-flex items-center gap-0.5">
                                <Lock className="w-2.5 h-2.5" /> Sigiloso
                              </span>
                            )}
                          </div>
                          <p className="text-xs font-semibold text-slate-800">{item.objetivo}</p>
                          <p className="text-xs text-slate-600 leading-relaxed">{item.evolucao}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => openEditAeeModal(item)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-violet-700 hover:bg-violet-50 cursor-pointer"
                          title="Editar registro"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 1: PLANOS PAEE & ESTUDANTES ACOMPANHADOS (GESTÃO / ESPECIALISTA AEE)  */}
      {/* ========================================================================= */}
      {!selectedStudent && canManage && activeTab === 'planos' && (
        <div className="space-y-3">
          {/* Busca + Filtros recolhíveis */}
          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="Buscar estudante, turma ou estratégia DUA..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowFilters(v => !v)}
                className={`px-3 py-2 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                  showFilters ||
                  classFilter !== 'todas' ||
                  apoioFilter !== 'todos' ||
                  statusFilter !== 'todos'
                    ? 'bg-violet-50 border-violet-200 text-violet-800'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                Filtros
              </button>
            </div>

            {showFilters && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-100">
                <select
                  value={classFilter}
                  onChange={e => setClassFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 bg-white"
                >
                  <option value="todas">Todas as turmas</option>
                  {yearClasses.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  value={apoioFilter}
                  onChange={e => setApoioFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 bg-white"
                >
                  <option value="todos">Todos os apoios</option>
                  {APOIOS_EDUCACAO_ESPECIAL_OPTIONS.map(a => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
                <select
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value as any)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 bg-white"
                >
                  <option value="todos">Todos os status</option>
                  <option value="ativo">PAEE ativo</option>
                  <option value="em_revisao">Em revisão</option>
                  <option value="concluido">Concluído</option>
                  <option value="sem_paee">Sinalizado DUA (sem PAEE)</option>
                </select>
              </div>
            )}
          </div>

          {/* Grid de Cards dos Estudantes */}
          {filteredAccompanied.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center">
              <Users className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-bold text-slate-700">Nenhum estudante encontrado</p>
              <p className="text-xs text-slate-500 mt-1">
                Ajuste os filtros ou clique em &quot;Novo PAEE&quot; para iniciar um plano pedagógico.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredAccompanied.map(stu => {
                const plano = planoByStudentId.get(stu.id);
                const duaInfo = getStudentDuaSummary(stu);
                const statusMeta = plano ? PLANO_STATUS_META[plano.status] : null;
                const aeeCount = atendimentosCountByStudent.get(stu.id) || 0;
                const chips = plano?.estrategiasDua?.length
                  ? plano.estrategiasDua
                  : duaInfo.tags;

                return (
                  <div
                    key={stu.id}
                    className="bg-white rounded-2xl border border-slate-200 p-4 hover:border-violet-300 transition-colors flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-slate-900 truncate">{stu.name}</h3>
                          <p className="text-[11px] text-slate-500 font-medium">
                            {stu.className} {stu.ra ? `• RA ${stu.ra}` : ''}
                          </p>
                        </div>
                        {statusMeta ? (
                          <span
                            className={`px-2 py-0.5 rounded-lg border text-[10px] font-bold shrink-0 ${statusMeta.badge}`}
                          >
                            {statusMeta.label}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 text-[10px] font-bold shrink-0">
                            Sinalizado DUA
                          </span>
                        )}
                      </div>

                      {plano?.apoiosAtivos && plano.apoiosAtivos.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {plano.apoiosAtivos.slice(0, 3).map(ap => (
                            <span
                              key={ap}
                              className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[10px] font-semibold"
                            >
                              {ap}
                            </span>
                          ))}
                          {plano.apoiosAtivos.length > 3 && (
                            <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[10px] font-semibold">
                              +{plano.apoiosAtivos.length - 3}
                            </span>
                          )}
                        </div>
                      )}

                      {chips.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {chips.slice(0, 4).map(c => (
                            <span
                              key={c}
                              className="px-2 py-0.5 rounded-md bg-violet-50 border border-violet-100 text-violet-800 text-[10px] font-semibold"
                            >
                              {c}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500 font-medium tabular-nums">
                        {aeeCount} {aeeCount === 1 ? 'registro AEE' : 'registros AEE'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {plano && (
                          <button
                            type="button"
                            onClick={() =>
                              exportPlanoPaeePdf({
                                school: currentSchool,
                                plano,
                                student: stu,
                                anoLetivo: activeAcademicYear,
                              })
                            }
                            className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
                            title="Exportar Plano PAEE (PDF)"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openStudentPaee(stu)}
                          className="px-3 py-1.5 rounded-xl bg-violet-50 hover:bg-violet-100 text-violet-800 text-xs font-bold cursor-pointer"
                        >
                          {plano ? 'Abrir PAEE' : 'Criar PAEE'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 2: DIÁRIO AEE & DEVOLUTIVAS (GESTÃO / ESPECIALISTA AEE)               */}
      {/* ========================================================================= */}
      {!selectedStudent && canManage && activeTab === 'diario_aee' && (
        <div className="space-y-3">
          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={aeeSearch}
                  onChange={e => setAeeSearch(e.target.value)}
                  placeholder="Buscar por estudante, objetivo ou evolução..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowAeeFilters(v => !v)}
                className={`px-3 py-2 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                  showAeeFilters || aeeTipoFilter !== 'todos' || aeeStudentFilter !== 'todos'
                    ? 'bg-violet-50 border-violet-200 text-violet-800'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                Filtros
              </button>
            </div>

            {showAeeFilters && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-100">
                <select
                  value={aeeTipoFilter}
                  onChange={e => setAeeTipoFilter(e.target.value as any)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 bg-white"
                >
                  <option value="todos">Todos os tipos</option>
                  <option value="aee_sala_recursos">Sala de Recursos / AEE</option>
                  <option value="devolutiva_familia">Devolutiva Família</option>
                  <option value="rede_apoio">Rede de Apoio</option>
                  <option value="articulacao_docente">Articulação Docente</option>
                </select>
                <select
                  value={aeeStudentFilter}
                  onChange={e => setAeeStudentFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 bg-white"
                >
                  <option value="todos">Todos os estudantes</option>
                  {accompaniedStudents.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.className})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {filteredAtendimentos.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center">
              <CalendarClock className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-bold text-slate-700">Sem atendimentos registrados</p>
              <p className="text-xs text-slate-500 mt-1">
                Registre sessões da Sala de Recursos/AEE ou devolutivas com famílias.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredAtendimentos.map(item => {
                const tipoMeta = ATENDIMENTO_TIPO_META[item.tipo] || {
                  label: String(item.tipo || 'Atendimento'),
                  badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
                };
                const presMeta = PRESENCA_LABELS[item.presenca] || {
                  label: String(item.presenca || '—'),
                  badge: 'bg-slate-100 text-slate-700 border-slate-200',
                };
                return (
                  <div
                    key={item.id}
                    className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-start justify-between gap-3"
                  >
                    <div className="space-y-1.5 flex-1 min-w-[240px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-slate-900">
                          {item.studentName}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-500">
                          {item.className}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-400">•</span>
                        <span className="text-xs font-bold text-violet-800">
                          {formatDateBr(item.data)}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-lg border text-[10px] font-bold ${tipoMeta.badgeClass}`}
                        >
                          {tipoMeta.label}
                        </span>
                        {item.presenca !== 'nao_se_aplica' && (
                          <span
                            className={`px-2 py-0.5 rounded-lg border text-[10px] font-bold ${presMeta.badge}`}
                          >
                            {presMeta.label}
                          </span>
                        )}
                        {item.sigiloso && (
                          <span className="px-1.5 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold inline-flex items-center gap-0.5">
                            <Lock className="w-2.5 h-2.5" /> Sigiloso
                          </span>
                        )}
                      </div>

                      <p className="text-xs font-semibold text-slate-800">{item.objetivo}</p>
                      <p className="text-xs text-slate-600 leading-relaxed">{item.evolucao}</p>

                      {(item.participantes || item.encaminhamentos) && (
                        <div className="pt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                          {item.participantes && (
                            <span>
                              <strong className="text-slate-700">Participantes:</strong>{' '}
                              {item.participantes}
                            </span>
                          )}
                          {item.encaminhamentos && (
                            <span>
                              <strong className="text-slate-700">Encaminhamentos:</strong>{' '}
                              {item.encaminhamentos}
                            </span>
                          )}
                        </div>
                      )}
                      <p className="text-[10px] text-slate-400">
                        Registrado por {item.registradoPor}
                      </p>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditAeeModal(item)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-violet-700 hover:bg-violet-50 cursor-pointer"
                        title="Editar"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteAee(item)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        title="Excluir"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* ABA 3: GUIA DUA (SOMENTE LEITURA PARA PROFESSORES REGULARES)              */}
      {/* Exclusivamente adaptações pedagógicas e avaliativas práticas por turma    */}
      {/* ========================================================================= */}
      {!selectedStudent && activeTab === 'guia_dua' && (
        <div className="space-y-3">
          {/* Seletor de Turma */}
          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-700">Turma:</span>
              <select
                value={guiaClassId}
                onChange={e => setGuiaClassId(e.target.value)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-white"
              >
                <option value="todas">
                  {canManage
                    ? `Todas as turmas (${visibleGuiaClasses.length})`
                    : `Minhas turmas (${visibleGuiaClasses.length})`}
                </option>
                {visibleGuiaClasses.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <span className="text-[11px] font-semibold text-slate-500 inline-flex items-center gap-1">
              <Lock className="w-3 h-3 text-violet-600" />
              Somente adaptações pedagógicas e avaliativas (LGPD)
            </span>
          </div>

          {visibleGuiaClasses.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center">
              <BookOpen className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-bold text-slate-700">
                Nenhuma turma vinculada na Grade Curricular
              </p>
              <p className="text-xs text-slate-500 mt-1">
                O Guia DUA exibe automaticamente apenas as turmas em que você leciona.
              </p>
            </div>
          ) : (() => {
            const filteredGroups = guiaDuaStudentsByClass.filter(
              group => group.students.length > 0 || guiaClassId !== 'todas'
            );
            if (filteredGroups.length === 0) {
              return (
                <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center">
                  <BookOpen className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                  <p className="text-sm font-bold text-slate-700">
                    Nenhum estudante DUA ou PAEE nas suas turmas
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Quando houver estudantes acompanhados nas turmas filtradas, as adaptações aparecerão aqui.
                  </p>
                </div>
              );
            }
            return (
              <div className="space-y-4">
                {filteredGroups.map(({ cls, students: clsStudents, consolidatedStrategies }) => (
                  <div
                    key={cls.id}
                    className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-900">{cls.name}</h3>
                        <span className="px-2 py-0.5 rounded-lg bg-violet-50 border border-violet-200 text-violet-800 text-[11px] font-bold">
                          {clsStudents.length}{' '}
                          {clsStudents.length === 1 ? 'estudante' : 'estudantes'}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          exportGuiaDuaTurmaPdf({
                            school: currentSchool,
                            className: cls.name,
                            students: clsStudents,
                            planos: Array.from(planoByStudentId.values()),
                            anoLetivo: activeAcademicYear,
                          })
                        }
                        className="px-2.5 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-violet-700" />
                        Guia DUA (PDF)
                      </button>
                    </div>

                    {consolidatedStrategies.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-bold text-slate-500 mr-1">
                          Prioridades DUA:
                        </span>
                        {consolidatedStrategies.map(st => (
                          <span
                            key={st}
                            className="px-2 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 text-[11px] font-semibold"
                          >
                            {st}
                          </span>
                        ))}
                      </div>
                    )}

                    {clsStudents.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Nenhum estudante com sinalização DUA / PAEE nesta turma.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {clsStudents.map(stu => {
                          const plano = planoByStudentId.get(stu.id);
                          const dua = getStudentDuaSummary(stu);
                          const estrategias = plano?.estrategiasDua?.length
                            ? plano.estrategiasDua
                            : dua.tags;
                          const avaliacao =
                            plano?.estrategiasAvaliacao?.trim() ||
                            dua.needsText ||
                            'Aplicar estratégias universais DUA conforme necessidade.';

                          return (
                            <div
                              key={stu.id}
                              className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-slate-900">
                                  {stu.name}
                                </span>
                                {plano?.apoiosAtivos && plano.apoiosAtivos.length > 0 && (
                                  <span className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[10px] font-semibold text-slate-600 truncate max-w-[180px]">
                                    {plano.apoiosAtivos[0]}
                                    {plano.apoiosAtivos.length > 1
                                      ? ` +${plano.apoiosAtivos.length - 1}`
                                      : ''}
                                  </span>
                                )}
                              </div>

                              {estrategias.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {estrategias.map(e => (
                                    <span
                                      key={e}
                                      className="px-2 py-0.5 rounded-md bg-violet-50 border border-violet-200 text-violet-800 text-[10px] font-semibold"
                                    >
                                      {e}
                                    </span>
                                  ))}
                                </div>
                              )}

                              <p className="text-xs text-slate-700 leading-relaxed">
                                <strong className="text-slate-900">Adaptações práticas:</strong>{' '}
                                {avaliacao}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: INCLUIR ESTUDANTE NO PAEE                                          */}
      {/* ========================================================================= */}
      {isAddStudentModalOpen && canManage && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-lg shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Iniciar Plano PAEE</h3>
              <button
                type="button"
                onClick={() => setIsAddStudentModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={addStudentSearch}
                  onChange={e => setAddStudentSearch(e.target.value)}
                  placeholder="Buscar estudante por nome, turma ou RA..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                />
              </div>

              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {candidateStudentsToAdd.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500 text-center">
                    Todos os estudantes filtrados já possuem PAEE.
                  </p>
                ) : (
                  candidateStudentsToAdd.map(stu => (
                    <button
                      key={stu.id}
                      type="button"
                      onClick={() => {
                        setIsAddStudentModalOpen(false);
                        openStudentPaee(stu);
                      }}
                      className="w-full px-3.5 py-2.5 text-left hover:bg-violet-50/70 flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div>
                        <p className="text-xs font-bold text-slate-900">{stu.name}</p>
                        <p className="text-[11px] text-slate-500">{stu.className}</p>
                      </div>
                      {hasStudentDua(stu) && (
                        <span className="px-2 py-0.5 rounded-lg bg-violet-50 border border-violet-200 text-violet-700 text-[10px] font-bold">
                          DUA / Inclusão
                        </span>
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: REGISTRAR / EDITAR ATENDIMENTO AEE OU DEVOLUTIVA                   */}
      {/* ========================================================================= */}
      {isAeeModalOpen && canManage && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-lg shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                {editingAee ? 'Editar Registro AEE / Devolutiva' : 'Novo Registro AEE / Devolutiva'}
              </h3>
              <button
                type="button"
                onClick={() => setIsAeeModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAee} className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Estudante *</label>
                  <select
                    value={aeeForm.studentId}
                    onChange={e => setAeeForm(prev => ({ ...prev, studentId: e.target.value }))}
                    className="w-full p-2 rounded-xl border border-slate-300 bg-white font-semibold"
                    required
                  >
                    <option value="">Selecione...</option>
                    {accompaniedStudents.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.className})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Tipo *</label>
                  <select
                    value={aeeForm.tipo}
                    onChange={e => {
                      const nextTipo = e.target.value as EducacaoEspecialAtendimentoTipo;
                      setAeeForm(prev => ({
                        ...prev,
                        tipo: nextTipo,
                        presenca: nextTipo === 'aee_sala_recursos' ? 'presente' : 'nao_se_aplica',
                        sigiloso:
                          nextTipo === 'devolutiva_familia' || nextTipo === 'rede_apoio'
                            ? true
                            : prev.sigiloso,
                      }));
                    }}
                    className="w-full p-2 rounded-xl border border-slate-300 bg-white font-semibold"
                  >
                    <option value="aee_sala_recursos">Sala de Recursos / AEE</option>
                    <option value="devolutiva_familia">Devolutiva Família</option>
                    <option value="rede_apoio">Rede de Apoio</option>
                    <option value="articulacao_docente">Articulação Docente</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Data *</label>
                  <input
                    type="date"
                    value={aeeForm.data}
                    onChange={e => setAeeForm(prev => ({ ...prev, data: e.target.value }))}
                    className="w-full p-2 rounded-xl border border-slate-300 bg-white font-semibold"
                    required
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Presença</label>
                  <select
                    value={aeeForm.presenca}
                    onChange={e =>
                      setAeeForm(prev => ({
                        ...prev,
                        presenca: e.target.value as EducacaoEspecialPresencaStatus,
                      }))
                    }
                    className="w-full p-2 rounded-xl border border-slate-300 bg-white font-semibold"
                  >
                    <option value="presente">Presente</option>
                    <option value="ausente">Ausente</option>
                    <option value="justificada">Falta justificada</option>
                    <option value="nao_se_aplica">Não se aplica</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Objetivo *</label>
                <input
                  type="text"
                  value={aeeForm.objetivo}
                  onChange={e => setAeeForm(prev => ({ ...prev, objetivo: e.target.value }))}
                  placeholder="Objetivo pedagógico da sessão ou pauta da devolutiva"
                  className="w-full p-2 rounded-xl border border-slate-300"
                  required
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Evolução / Síntese Pedagógica *
                </label>
                <textarea
                  rows={3}
                  value={aeeForm.evolucao}
                  onChange={e => setAeeForm(prev => ({ ...prev, evolucao: e.target.value }))}
                  placeholder="Avanços observados, estratégias que funcionaram ou acordos firmados..."
                  className="w-full p-2 rounded-xl border border-slate-300"
                  required
                />
              </div>

              {(aeeForm.tipo === 'devolutiva_familia' || aeeForm.tipo === 'rede_apoio') && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Participantes</label>
                  <input
                    type="text"
                    value={aeeForm.participantes}
                    onChange={e =>
                      setAeeForm(prev => ({ ...prev, participantes: e.target.value }))
                    }
                    placeholder="Ex: Responsável legal, Professor AEE, Coordenação"
                    className="w-full p-2 rounded-xl border border-slate-300"
                  />
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">Encaminhamentos</label>
                <input
                  type="text"
                  value={aeeForm.encaminhamentos}
                  onChange={e =>
                    setAeeForm(prev => ({ ...prev, encaminhamentos: e.target.value }))
                  }
                  placeholder="Próximos passos pedagógicos ou articulações"
                  className="w-full p-2 rounded-xl border border-slate-300"
                />
              </div>

              <label className="flex items-center gap-2 p-2.5 rounded-xl border border-amber-200 bg-amber-50/70 cursor-pointer">
                <input
                  type="checkbox"
                  checked={aeeForm.sigiloso}
                  onChange={e => setAeeForm(prev => ({ ...prev, sigiloso: e.target.checked }))}
                  className="rounded text-amber-600"
                />
                <span className="font-bold text-amber-900">
                  Registro sigiloso (restrito à Gestão e Especialista AEE)
                </span>
              </label>

              <div className="pt-2 border-t border-slate-100 flex gap-2">
                <button
                  type="button"
                  onClick={() => setIsAeeModalOpen(false)}
                  className="flex-1 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingAee}
                  className="flex-1 py-2 rounded-xl bg-violet-700 hover:bg-violet-800 text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {savingAee ? 'Salvando...' : 'Salvar Registro'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
