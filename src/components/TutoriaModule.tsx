import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  ArrowLeft,
  BookOpen,
  Calendar,
  CheckCircle2,
  Compass,
  Edit3,
  ExternalLink,
  FileDown,
  Filter,
  HeartHandshake,
  Lock,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  BimesterSynthesisSheet,
  InterventionCase,
  School as SchoolType,
  SchoolClass,
  Student,
  TutoriaCicloConfig,
  TutoriaDimensao,
  TutoriaEscolha,
  TutoriaRegistro,
  TutoriaVaga,
  UserSession,
  canViewConfidentialTutoria,
} from '../types';
import { tutoriaFirestoreService } from '../lib/tutoriaFirestoreService';
import { sinteseFirestoreService } from '../lib/sinteseFirestoreService';
import { carregarOcorrenciasSeguro } from '../lib/sheetsSyncService';
import { ordenarOcorrenciasPorMaisRecentes, OcorrenciaRecord } from './OcorrenciasManager';
import { isStudentTutorMatch } from '../utils/scheduleUtils';
import { matchesAcademicYear } from '../lib/academicYearState';
import { formatDateBr, getLocalTodayISO } from '../utils/dateUtils';
import { exportTutoriaStudentPdf } from '../utils/tutoriaPdf';
import { registrarAuditoria } from '../lib/auditService';
import { publishSchoolNotification } from '../lib/notificationService';
import { ModuleHeaderShell, ModuleSubTabs, ModuleTabItem } from './ModuleLayout';
import { TutoriaEscolhaWorkflow } from './TutoriaEscolhaWorkflow';
import { useAcademicYear } from '../contexts/AcademicYearContext';

interface TutoriaModuleProps {
  schoolId: string;
  currentSchool?: SchoolType;
  currentUser: UserSession;
  classes: SchoolClass[];
  students: Student[];
  interventions: InterventionCase[];
  activeAcademicYear: number;
  onOpenStudentDetail: (studentId: string) => void;
  onStudentsUpdated?: (updatedStudents: Student[]) => void;
  initialStudentId?: string | null;
  resetToHubKey?: number;
}

const DIMENSAO_OPTIONS: Array<{
  id: TutoriaDimensao;
  label: string;
  badgeClass: string;
}> = [
  {
    id: 'pessoal',
    label: 'Pessoal',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  {
    id: 'academica',
    label: 'Acadêmica',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  {
    id: 'profissional',
    label: 'Profissional',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
];

function getDimensaoMeta(dim: TutoriaDimensao) {
  return DIMENSAO_OPTIONS.find(d => d.id === dim) || DIMENSAO_OPTIONS[0];
}

export const TutoriaModule: React.FC<TutoriaModuleProps> = ({
  schoolId,
  currentSchool,
  currentUser,
  classes,
  students,
  interventions,
  activeAcademicYear,
  onOpenStudentDetail,
  onStudentsUpdated,
  initialStudentId = null,
  resetToHubKey = 0,
}) => {
  const { isArchived } = useAcademicYear();
  const isGestaoOrAdmin =
    currentUser.role === 'gestao_paac' ||
    currentUser.role === 'admin_escola' ||
    currentUser.role === 'admin' ||
    currentUser.role === 'super_admin';

  const [activeTab, setActiveTab] = useState<'meus_tutorados' | 'visao_geral' | 'dia_escolha'>('meus_tutorados');
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(initialStudentId);

  // Busca e filtros recolhíveis
  const [searchTerm, setSearchTerm] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [selectedClassFilter, setSelectedClassFilter] = useState('todas');
  const [selectedTutorFilter, setSelectedTutorFilter] = useState('todos');
  const [onlyAlertsFilter, setOnlyAlertsFilter] = useState(false);

  // Dados em tempo real / integrados
  const [registros, setRegistros] = useState<TutoriaRegistro[]>([]);
  const [vagas, setVagas] = useState<TutoriaVaga[]>([]);
  const [escolhas, setEscolhas] = useState<TutoriaEscolha[]>([]);
  const [ciclo, setCiclo] = useState<TutoriaCicloConfig>(() =>
    tutoriaFirestoreService.getCachedCiclo(schoolId, activeAcademicYear)
  );
  const [synthesisSheets, setSynthesisSheets] = useState<BimesterSynthesisSheet[]>([]);
  const [ocorrenciasList, setOcorrenciasList] = useState<OcorrenciaRecord[]>([]);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Modal de Novo / Editar Atendimento (ou Acolhimento vinculado à Ocorrência)
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<TutoriaRegistro | null>(null);
  const [savingRecord, setSavingRecord] = useState(false);
  const [formData, setFormData] = useState<{
    studentId: string;
    data: string;
    dimensao: TutoriaDimensao;
    resumo: string;
    combinados: string;
    metaProjetoVida: string;
    proximoRetorno: string;
    sigiloso: boolean;
    ocorrenciaId: string;
    ocorrenciaLabel: string;
  }>({
    studentId: '',
    data: getLocalTodayISO(),
    dimensao: 'academica',
    resumo: '',
    combinados: '',
    metaProjetoVida: '',
    proximoRetorno: '',
    sigiloso: false,
    ocorrenciaId: '',
    ocorrenciaLabel: '',
  });

  // Edição rápida do Projeto de Vida
  const [isEditingPv, setIsEditingPv] = useState(false);
  const [pvDraft, setPvDraft] = useState('');
  const [savingPv, setSavingPv] = useState(false);

  useEffect(() => {
    if (resetToHubKey > 0) {
      setSelectedStudentId(null);
      setActiveTab('meus_tutorados');
    }
  }, [resetToHubKey]);

  useEffect(() => {
    if (initialStudentId) {
      setSelectedStudentId(initialStudentId);
    }
  }, [initialStudentId]);

  // Subscrição aos registros, vagas, escolhas e ciclo de Tutoria (isolado por schoolId + anoLetivo)
  useEffect(() => {
    const unsubReg = tutoriaFirestoreService.subscribeRegistros(
      schoolId,
      items => setRegistros(items),
      activeAcademicYear
    );
    const unsubVagas = tutoriaFirestoreService.subscribeVagas(
      schoolId,
      items => setVagas(items),
      activeAcademicYear
    );
    const unsubEscolhas = tutoriaFirestoreService.subscribeEscolhas(
      schoolId,
      items => setEscolhas(items),
      activeAcademicYear
    );
    const unsubCiclo = tutoriaFirestoreService.subscribeCiclo(
      schoolId,
      activeAcademicYear,
      cfg => setCiclo(cfg)
    );
    return () => {
      unsubReg();
      unsubVagas();
      unsubEscolhas();
      unsubCiclo();
    };
  }, [schoolId, activeAcademicYear]);

  // Carrega Síntese Bimestral e Ocorrências para indicadores integrados dos tutorados
  useEffect(() => {
    let active = true;
    const unsubSintese = sinteseFirestoreService.subscribeSheets(schoolId, allSheets => {
      if (!active) return;
      setSynthesisSheets(
        allSheets.filter(sh => matchesAcademicYear(sh.anoLetivo, activeAcademicYear))
      );
    });

    carregarOcorrenciasSeguro()
      .then(res => {
        if (!active) return;
        const regs = (res?.data?.registros || []) as OcorrenciaRecord[];
        setOcorrenciasList(ordenarOcorrenciasPorMaisRecentes(regs));
      })
      .catch(() => {});

    return () => {
      active = false;
      unsubSintese();
    };
  }, [schoolId, activeAcademicYear]);

  const showToast = useCallback((text: string, type: 'ok' | 'err' = 'ok') => {
    setFeedback({ type, text });
    window.setTimeout(() => {
      setFeedback(prev => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  // Estudantes ativos no ano letivo selecionado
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

  // Turmas do ano letivo selecionado
  const yearClasses = useMemo(
    () =>
      classes
        .filter(c => matchesAcademicYear(c.anoLetivo, activeAcademicYear))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [classes, activeAcademicYear]
  );

  // Somente tutorados vinculados ao usuário logado
  const myTutorados = useMemo(
    () => yearStudents.filter(s => isStudentTutorMatch(s, currentUser.name)),
    [yearStudents, currentUser.name]
  );

  // Lista única de tutores para filtro na Visão Geral
  const uniqueTutors = useMemo(() => {
    const set = new Set<string>();
    yearStudents.forEach(s => {
      const t = (s.tutor || '').trim();
      if (t && t.toLowerCase() !== 'não informado' && t.toLowerCase() !== 'sem tutor') {
        set.add(t);
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [yearStudents]);

  // Mapas de indicadores por estudante
  const studentIndicators = useMemo(() => {
    const map = new Map<
      string,
      {
        ocorrencias: OcorrenciaRecord[];
        intervention?: InterventionCase;
        mediaGeral: number | null;
        belowAvgCount: number;
        visibleRecords: TutoriaRegistro[];
        latestProjetoVida: string;
        nextReturn?: string;
      }
    >();

    const activeInterventionsByStudent = new Map<string, InterventionCase>();
    interventions
      .filter(
        iv =>
          matchesAcademicYear(iv.anoLetivo, activeAcademicYear) &&
          iv.stage !== 'encerrado' &&
          iv.stage !== 'reintegrado'
      )
      .forEach(iv => {
        activeInterventionsByStudent.set(iv.studentId, iv);
      });

    // Pré-agrupa ocorrências por nome normalizado
    const occByName = new Map<string, OcorrenciaRecord[]>();
    ocorrenciasList.forEach(oc => {
      const key = (oc.estudante || '').trim().toLowerCase();
      if (!key) return;
      const list = occByName.get(key) || [];
      list.push(oc);
      occByName.set(key, list);
    });

    // Pré-agrupa registros visíveis de tutoria por studentId
    const tutByStudent = new Map<string, TutoriaRegistro[]>();
    registros
      .filter(r => canViewConfidentialTutoria(r, currentUser))
      .forEach(r => {
        const list = tutByStudent.get(r.studentId) || [];
        list.push(r);
        tutByStudent.set(r.studentId, list);
      });

    // Calcula média e vermelhas a partir das planilhas da Síntese Bimestral
    const gradesByStudent = new Map<string, { sum: number; count: number; below: number }>();
    synthesisSheets.forEach(sheet => {
      const corte = typeof sheet.mediaCorte === 'number' ? sheet.mediaCorte : 5;
      Object.entries(sheet.notas || {}).forEach(([stuId, discMap]) => {
        const acc = gradesByStudent.get(stuId) || { sum: 0, count: 0, below: 0 };
        Object.values(discMap || {}).forEach(cell => {
          if (typeof cell?.notaNumerica === 'number' && !Number.isNaN(cell.notaNumerica)) {
            acc.sum += cell.notaNumerica;
            acc.count += 1;
            if (cell.notaNumerica < corte) acc.below += 1;
          }
        });
        gradesByStudent.set(stuId, acc);
      });
    });

    yearStudents.forEach(stu => {
      const occs = occByName.get(stu.name.trim().toLowerCase()) || [];
      const visRecs = tutByStudent.get(stu.id) || [];
      const gradeAcc = gradesByStudent.get(stu.id);
      const mediaGeral =
        gradeAcc && gradeAcc.count > 0 ? gradeAcc.sum / gradeAcc.count : null;
      const latestProjetoVida =
        visRecs.find(r => r.metaProjetoVida && r.metaProjetoVida.trim())?.metaProjetoVida?.trim() ||
        '';
      const todayIso = getLocalTodayISO();
      const upcoming = visRecs
        .map(r => r.proximoRetorno)
        .filter((d): d is string => Boolean(d && d >= todayIso))
        .sort()[0];

      map.set(stu.id, {
        ocorrencias: occs,
        intervention: activeInterventionsByStudent.get(stu.id),
        mediaGeral,
        belowAvgCount: gradeAcc?.below || 0,
        visibleRecords: visRecs,
        latestProjetoVida,
        nextReturn: upcoming || visRecs[0]?.proximoRetorno,
      });
    });

    return map;
  }, [
    yearStudents,
    interventions,
    activeAcademicYear,
    ocorrenciasList,
    registros,
    currentUser,
    synthesisSheets,
  ]);

  const baseList = activeTab === 'meus_tutorados' ? myTutorados : yearStudents;

  const filteredStudents = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return baseList.filter(stu => {
      if (q) {
        const matchText =
          stu.name.toLowerCase().includes(q) ||
          (stu.className || '').toLowerCase().includes(q) ||
          (stu.ra || '').toLowerCase().includes(q) ||
          (stu.tutor || '').toLowerCase().includes(q);
        if (!matchText) return false;
      }
      if (selectedClassFilter !== 'todas' && stu.classId !== selectedClassFilter) {
        return false;
      }
      if (
        activeTab === 'visao_geral' &&
        selectedTutorFilter !== 'todos' &&
        (selectedTutorFilter === '__sem_tutor__'
          ? Boolean(stu.tutor && stu.tutor.trim())
          : (stu.tutor || '').trim() !== selectedTutorFilter)
      ) {
        return false;
      }
      if (onlyAlertsFilter) {
        const ind = studentIndicators.get(stu.id);
        const hasAlert =
          stu.attendanceRate < 80 ||
          stu.riskLevel === 'alto' ||
          stu.riskLevel === 'critico' ||
          Boolean(ind?.intervention) ||
          (ind?.ocorrencias.length || 0) > 0 ||
          (ind?.belowAvgCount || 0) >= 2;
        if (!hasAlert) return false;
      }
      return true;
    });
  }, [
    baseList,
    searchTerm,
    selectedClassFilter,
    selectedTutorFilter,
    activeTab,
    onlyAlertsFilter,
    studentIndicators,
  ]);

  const selectedStudent = useMemo(
    () => yearStudents.find(s => s.id === selectedStudentId) || null,
    [yearStudents, selectedStudentId]
  );

  const selectedIndicators = selectedStudent
    ? studentIndicators.get(selectedStudent.id)
    : undefined;

  const openNewAtendimento = (
    student: Student,
    options?: { ocorrenciaId?: string; ocorrenciaLabel?: string; edit?: TutoriaRegistro }
  ) => {
    const ind = studentIndicators.get(student.id);
    if (options?.edit) {
      const rec = options.edit;
      setEditingRecord(rec);
      setFormData({
        studentId: rec.studentId,
        data: rec.data || getLocalTodayISO(),
        dimensao: rec.dimensao || 'academica',
        resumo: rec.resumo || '',
        combinados: rec.combinados || '',
        metaProjetoVida: rec.metaProjetoVida || ind?.latestProjetoVida || '',
        proximoRetorno: rec.proximoRetorno || '',
        sigiloso: Boolean(rec.sigiloso),
        ocorrenciaId: rec.ocorrenciaId || '',
        ocorrenciaLabel: rec.ocorrenciaId ? `Ocorrência ${rec.ocorrenciaId}` : '',
      });
    } else {
      setEditingRecord(null);
      setFormData({
        studentId: student.id,
        data: getLocalTodayISO(),
        dimensao: options?.ocorrenciaId ? 'pessoal' : 'academica',
        resumo: '',
        combinados: '',
        metaProjetoVida: ind?.latestProjetoVida || '',
        proximoRetorno: '',
        sigiloso: false,
        ocorrenciaId: options?.ocorrenciaId || '',
        ocorrenciaLabel: options?.ocorrenciaLabel || '',
      });
    }
    setIsModalOpen(true);
  };

  const handleSaveAtendimento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) {
      showToast(`Ano letivo ${activeAcademicYear} arquivado (somente consulta).`, 'err');
      return;
    }
    const stu = yearStudents.find(s => s.id === formData.studentId);
    if (!stu) return;
    if (!formData.resumo.trim()) {
      showToast('Informe o resumo do atendimento.', 'err');
      return;
    }

    setSavingRecord(true);
    try {
      const saved = await tutoriaFirestoreService.saveRegistro(
        schoolId,
        {
          id: editingRecord?.id,
          anoLetivo: activeAcademicYear,
          studentId: stu.id,
          studentName: stu.name,
          classId: stu.classId,
          className: stu.className,
          tutorId: editingRecord?.tutorId || currentUser.id,
          tutorName: editingRecord?.tutorName || stu.tutor || currentUser.name,
          data: formData.data || getLocalTodayISO(),
          dimensao: formData.dimensao,
          resumo: formData.resumo.trim(),
          combinados: formData.combinados.trim(),
          metaProjetoVida: formData.metaProjetoVida.trim() || undefined,
          proximoRetorno: formData.proximoRetorno || undefined,
          sigiloso: formData.sigiloso,
          ocorrenciaId: formData.ocorrenciaId || undefined,
          createdAt: editingRecord?.createdAt,
          createdBy: editingRecord?.createdBy || currentUser.name,
        },
        currentUser
      );

      // Quando vinculado a uma ocorrência, notifica Gestão/PAAC da mediação conjunta
      if (saved.ocorrenciaId && !editingRecord) {
        publishSchoolNotification({
          schoolId,
          category: 'tutoria',
          priority: 'media',
          title: `Acolhimento de Tutoria: ${stu.name}`,
          message: `${currentUser.name} registrou acolhimento/mediação conjunta vinculado à ocorrência ${saved.ocorrenciaId} (${stu.className}).`,
          createdBy: currentUser.name,
          createdByRole: currentUser.role,
          targetRoles: ['gestao_paac', 'admin_escola', 'admin'],
          excludeActorName: currentUser.name,
          actionModule: 'ocorrencias',
          actionSubTab: 'gestao',
          actionLabel: 'Abrir Ocorrências',
          referenceId: saved.ocorrenciaId,
        });
      }

      setIsModalOpen(false);
      setEditingRecord(null);
      showToast(
        editingRecord
          ? 'Atendimento atualizado com sucesso.'
          : saved.ocorrenciaId
          ? 'Acolhimento / mediação conjunta registrado e vinculado à ocorrência.'
          : 'Atendimento de tutoria registrado.'
      );
    } catch {
      showToast('Não foi possível salvar o atendimento. Tente novamente.', 'err');
    } finally {
      setSavingRecord(false);
    }
  };

  const handleSaveProjetoVida = async () => {
    if (isArchived) {
      showToast(`Ano letivo ${activeAcademicYear} arquivado (somente consulta).`, 'err');
      return;
    }
    if (!selectedStudent) return;
    const clean = pvDraft.trim();
    if (!clean) return;
    setSavingPv(true);
    try {
      const latestRec = selectedIndicators?.visibleRecords[0];
      if (latestRec) {
        await tutoriaFirestoreService.saveRegistro(
          schoolId,
          {
            ...latestRec,
            metaProjetoVida: clean,
          },
          currentUser
        );
      } else {
        await tutoriaFirestoreService.saveRegistro(
          schoolId,
          {
            anoLetivo: activeAcademicYear,
            studentId: selectedStudent.id,
            studentName: selectedStudent.name,
            classId: selectedStudent.classId,
            className: selectedStudent.className,
            tutorId: currentUser.id,
            tutorName: selectedStudent.tutor || currentUser.name,
            data: getLocalTodayISO(),
            dimensao: 'profissional',
            resumo: 'Definição inicial da meta do Projeto de Vida do estudante.',
            combinados: 'Revisar avanços no próximo encontro de tutoria.',
            metaProjetoVida: clean,
            sigiloso: false,
          },
          currentUser
        );
      }
      setIsEditingPv(false);
      showToast('Projeto de Vida atualizado.');
    } catch {
      showToast('Erro ao salvar o Projeto de Vida.', 'err');
    } finally {
      setSavingPv(false);
    }
  };

  const handleDeleteRecord = async (rec: TutoriaRegistro) => {
    try {
      await tutoriaFirestoreService.deleteRegistro(schoolId, rec.id, rec.studentName);
      showToast('Atendimento removido.');
    } catch {
      showToast('Erro ao excluir atendimento.', 'err');
    }
  };

  const handleExportPdf = (student: Student) => {
    const ind = studentIndicators.get(student.id);
    exportTutoriaStudentPdf({
      school: currentSchool,
      student,
      records: ind?.visibleRecords || [],
      currentUser,
      anoLetivo: activeAcademicYear,
      attendanceRate: student.attendanceRate,
      ocorrenciasCount: ind?.ocorrencias.length || 0,
      mediaGeral: ind?.mediaGeral ?? null,
    });
    void registrarAuditoria(
      'EXPORTOU_PDF',
      'tutoria',
      student.id,
      `Exportou Ficha de Acompanhamento de Tutoria PEI (PDF) de ${student.name} (${student.className}).`
    );
    showToast('Ficha de Tutoria exportada em PDF.');
  };

  const canAccessDiaEscolha = isGestaoOrAdmin;

  useEffect(() => {
    if (activeTab === 'dia_escolha' && !canAccessDiaEscolha) {
      setActiveTab('meus_tutorados');
    }
  }, [activeTab, canAccessDiaEscolha]);

  const tabs: ModuleTabItem[] = useMemo(() => {
    const list: ModuleTabItem[] = [
      {
        id: 'meus_tutorados',
        label: 'Meus Tutorados',
        badge: myTutorados.length,
        icon: <HeartHandshake className="w-3.5 h-3.5" />,
      },
    ];
    if (isGestaoOrAdmin) {
      list.push({
        id: 'visao_geral',
        label: 'Visão Geral',
        badge: yearStudents.length,
        icon: <Users className="w-3.5 h-3.5" />,
      });
    }
    if (canAccessDiaEscolha) {
      list.push({
        id: 'dia_escolha',
        label: 'Dia da Escolha',
        badge:
          ciclo.status === 'aberto_para_escolha'
            ? 'Aberto'
            : ciclo.status === 'em_auditoria'
            ? 'Auditoria'
            : ciclo.status === 'finalizado'
            ? 'Finalizado'
            : undefined,
        badgeTone:
          ciclo.status === 'aberto_para_escolha'
            ? 'success'
            : ciclo.status === 'em_auditoria'
            ? 'warning'
            : 'neutral',
        icon: <Sparkles className="w-3.5 h-3.5" />,
      });
    }
    return list;
  }, [
    myTutorados.length,
    yearStudents.length,
    isGestaoOrAdmin,
    canAccessDiaEscolha,
    ciclo.status,
  ]);

  const activeFiltersCount =
    (selectedClassFilter !== 'todas' ? 1 : 0) +
    (activeTab === 'visao_geral' && selectedTutorFilter !== 'todos' ? 1 : 0) +
    (onlyAlertsFilter ? 1 : 0);

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      <ModuleHeaderShell
        icon={<HeartHandshake className="w-4 h-4" />}
        title="Tutoria"
        helpTitle="Tutoria PEI"
        helpContent="Acompanhe seus tutorados, metas do Projeto de Vida, atendimentos individuais e acolhimentos vinculados a ocorrências."
        actions={
          selectedStudent ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedStudentId(null)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Voltar</span>
              </button>
              <button
                type="button"
                onClick={() => handleExportPdf(selectedStudent)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold cursor-pointer"
              >
                <FileDown className="w-3.5 h-3.5 text-indigo-600" />
                <span>Exportar Ficha (PDF)</span>
              </button>
              {!isArchived && (
                <button
                  type="button"
                  onClick={() => openNewAtendimento(selectedStudent)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Novo atendimento</span>
                </button>
              )}
            </div>
          ) : myTutorados.length > 0 && !isArchived ? (
            <button
              type="button"
              onClick={() => openNewAtendimento(myTutorados[0])}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Novo atendimento</span>
            </button>
          ) : null
        }
      />

      {!selectedStudent && tabs.length > 1 && (
        <ModuleSubTabs
          tabs={tabs}
          activeTabId={activeTab}
          onSelectTab={id =>
            setActiveTab(id as 'meus_tutorados' | 'visao_geral' | 'dia_escolha')
          }
        />
      )}

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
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

      {/* ========================================================================= */}
      {/* FLUXO COMPLETO: DIA DA ESCOLHA DE TUTORES (3 ABAS SEQUENCIAIS)            */}
      {/* ========================================================================= */}
      {!selectedStudent && activeTab === 'dia_escolha' && canAccessDiaEscolha && (
        <TutoriaEscolhaWorkflow
          schoolId={schoolId}
          currentSchool={currentSchool}
          currentUser={currentUser}
          classes={yearClasses}
          students={yearStudents}
          allStudents={students}
          activeAcademicYear={activeAcademicYear}
          vagas={vagas}
          escolhas={escolhas}
          ciclo={ciclo}
          onStudentsUpdated={onStudentsUpdated}
          onNotify={showToast}
        />
      )}

      {/* ========================================================================= */}
      {/* VISÃO DE LISTA (MEUS TUTORADOS / VISÃO GERAL)                             */}
      {/* ========================================================================= */}
      {!selectedStudent && activeTab !== 'dia_escolha' && (
        <div className="space-y-4">
          {/* Busca principal + Filtros recolhíveis */}
          <div className="bg-white border border-slate-200 rounded-2xl p-3.5 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="Buscar estudante, turma ou RA..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowFilters(v => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
                  showFilters || activeFiltersCount > 0
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                <span>Filtros</span>
                {activeFiltersCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white text-[10px] font-bold">
                    {activeFiltersCount}
                  </span>
                )}
              </button>
            </div>

            {showFilters && (
              <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2.5 text-xs">
                <select
                  value={selectedClassFilter}
                  onChange={e => setSelectedClassFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-medium"
                >
                  <option value="todas">Todas as turmas</option>
                  {yearClasses.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>

                {activeTab === 'visao_geral' && (
                  <select
                    value={selectedTutorFilter}
                    onChange={e => setSelectedTutorFilter(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-medium"
                  >
                    <option value="todos">Todos os tutores</option>
                    <option value="__sem_tutor__">Sem tutor vinculado</option>
                    {uniqueTutors.map(t => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                )}

                <label className="inline-flex items-center gap-1.5 text-slate-700 font-medium cursor-pointer select-none px-2 py-1 rounded-lg bg-slate-50 border border-slate-200">
                  <input
                    type="checkbox"
                    checked={onlyAlertsFilter}
                    onChange={e => setOnlyAlertsFilter(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>Somente com alertas</span>
                </label>

                {activeFiltersCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedClassFilter('todas');
                      setSelectedTutorFilter('todos');
                      setOnlyAlertsFilter(false);
                    }}
                    className="text-indigo-600 hover:text-indigo-800 font-semibold cursor-pointer ml-auto"
                  >
                    Limpar filtros
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Grid de Tutorados */}
          {filteredStudents.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
              <HeartHandshake className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-800">
                {activeTab === 'meus_tutorados' && myTutorados.length === 0
                  ? 'Nenhum tutorado vinculado ao seu perfil'
                  : 'Nenhum estudante encontrado'}
              </p>
              <p className="text-xs text-slate-500">
                {activeTab === 'meus_tutorados' && myTutorados.length === 0
                  ? 'O vínculo de tutoria é definido pela Administração da escola no cadastro de turmas.'
                  : 'Ajuste a busca ou os filtros aplicados.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
              {filteredStudents.map(stu => {
                const ind = studentIndicators.get(stu.id);
                const occCount = ind?.ocorrencias.length || 0;
                const recCount = ind?.visibleRecords.length || 0;
                const hasRisk =
                  stu.attendanceRate < 80 ||
                  stu.riskLevel === 'alto' ||
                  stu.riskLevel === 'critico' ||
                  Boolean(ind?.intervention);

                return (
                  <div
                    key={stu.id}
                    onClick={() => setSelectedStudentId(stu.id)}
                    className="group bg-white rounded-2xl border border-slate-200 p-4 hover:border-indigo-400 hover:shadow-sm transition-all cursor-pointer flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="font-bold text-sm text-slate-900 truncate group-hover:text-indigo-700 transition-colors">
                            {stu.name}
                          </h3>
                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700">
                              {stu.className}
                            </span>
                            {activeTab === 'visao_geral' && (
                              <span className="text-[11px] text-slate-500 truncate">
                                {stu.tutor || 'Sem tutor'}
                              </span>
                            )}
                          </div>
                        </div>

                        {hasRisk ? (
                          <span className="px-2 py-0.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold shrink-0">
                            Atenção
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold shrink-0">
                            Regular
                          </span>
                        )}
                      </div>

                      {/* Indicadores integrados da Ficha Geral */}
                      <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                        <div className="bg-slate-50 border border-slate-100 rounded-lg px-2 py-1.5">
                          <span className="text-slate-400 block text-[10px]">Frequência</span>
                          <strong
                            className={`tabular-nums ${
                              stu.attendanceRate < 75
                                ? 'text-rose-600'
                                : stu.attendanceRate < 85
                                ? 'text-amber-600'
                                : 'text-slate-800'
                            }`}
                          >
                            {stu.attendanceRate}%
                          </strong>
                        </div>
                        <div className="bg-slate-50 border border-slate-100 rounded-lg px-2 py-1.5">
                          <span className="text-slate-400 block text-[10px]">Ocorrências</span>
                          <strong
                            className={`tabular-nums ${
                              occCount > 0 ? 'text-amber-700' : 'text-slate-800'
                            }`}
                          >
                            {occCount}
                          </strong>
                        </div>
                        <div className="bg-slate-50 border border-slate-100 rounded-lg px-2 py-1.5">
                          <span className="text-slate-400 block text-[10px]">Desempenho</span>
                          <strong
                            className={`tabular-nums ${
                              ind?.mediaGeral != null && ind.mediaGeral < 5
                                ? 'text-rose-600'
                                : 'text-slate-800'
                            }`}
                          >
                            {ind?.mediaGeral != null
                              ? ind.mediaGeral.toFixed(1).replace('.', ',')
                              : '—'}
                          </strong>
                        </div>
                      </div>

                      {ind?.latestProjetoVida && (
                        <p className="text-[11px] text-slate-600 line-clamp-2 bg-indigo-50/40 border border-indigo-100/80 rounded-lg px-2.5 py-1.5">
                          <span className="font-semibold text-indigo-800">Projeto de Vida: </span>
                          {ind.latestProjetoVida}
                        </p>
                      )}
                    </div>

                    <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                      <span className="font-medium tabular-nums">
                        {recCount} {recCount === 1 ? 'atendimento' : 'atendimentos'}
                        {ind?.nextReturn ? ` · Retorno ${formatDateBr(ind.nextReturn)}` : ''}
                      </span>
                      <span className="font-semibold text-indigo-600 group-hover:underline">
                        Abrir
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* FICHA DO TUTORADO SELECIONADO                                             */}
      {/* ========================================================================= */}
      {selectedStudent && (
        <div className="space-y-4">
          {/* Cabeçalho do Estudante */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-bold text-slate-900">
                  {selectedStudent.name}
                </h2>
                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                  {selectedStudent.className}
                </span>
                {selectedStudent.duaEnabled && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-200">
                    <Sparkles className="w-3 h-3" />
                    DUA
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  RA: <strong className="text-slate-700">{selectedStudent.ra || '—'}</strong>
                </span>
                <span>
                  Tutor(a):{' '}
                  <strong className="text-indigo-700">
                    {selectedStudent.tutor || 'Não atribuído'}
                  </strong>
                </span>
                {selectedIndicators?.intervention && (
                  <span className="inline-flex items-center gap-1 text-rose-700 font-semibold">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Busca Ativa ({selectedIndicators.intervention.stage.replace(/_/g, ' ')})
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => onOpenStudentDetail(selectedStudent.id)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold cursor-pointer self-start sm:self-auto"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Abrir Ficha Geral</span>
            </button>
          </div>

          {/* Indicadores rápidos */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="bg-white border border-slate-200 rounded-xl p-3">
              <span className="text-slate-500 block">Frequência</span>
              <strong
                className={`text-lg font-extrabold tabular-nums ${
                  selectedStudent.attendanceRate < 75 ? 'text-rose-600' : 'text-slate-900'
                }`}
              >
                {selectedStudent.attendanceRate}%
              </strong>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3">
              <span className="text-slate-500 block">Ocorrências</span>
              <strong className="text-lg font-extrabold text-slate-900 tabular-nums">
                {selectedIndicators?.ocorrencias.length || 0}
              </strong>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3">
              <span className="text-slate-500 block">Média (Síntese)</span>
              <strong className="text-lg font-extrabold text-slate-900 tabular-nums">
                {selectedIndicators?.mediaGeral != null
                  ? selectedIndicators.mediaGeral.toFixed(1).replace('.', ',')
                  : '—'}
              </strong>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3">
              <span className="text-slate-500 block">Atendimentos</span>
              <strong className="text-lg font-extrabold text-indigo-700 tabular-nums">
                {selectedIndicators?.visibleRecords.length || 0}
              </strong>
            </div>
          </div>

          {/* Bloco Projeto de Vida */}
          <div className="bg-white border border-indigo-200 rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-sm text-indigo-950">
                <Compass className="w-4 h-4 text-indigo-600" />
                <span>Projeto de Vida</span>
              </div>
              {!isEditingPv && (
                <button
                  type="button"
                  onClick={() => {
                    setPvDraft(selectedIndicators?.latestProjetoVida || '');
                    setIsEditingPv(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold cursor-pointer"
                >
                  <Edit3 className="w-3 h-3" />
                  <span>{selectedIndicators?.latestProjetoVida ? 'Atualizar meta' : 'Definir meta'}</span>
                </button>
              )}
            </div>

            {isEditingPv ? (
              <div className="space-y-2">
                <textarea
                  rows={2}
                  value={pvDraft}
                  onChange={e => setPvDraft(e.target.value)}
                  placeholder="Descreva os sonhos, interesses e metas do Projeto de Vida do estudante..."
                  className="w-full px-3 py-2 text-xs border border-indigo-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsEditingPv(false)}
                    className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={savingPv || !pvDraft.trim()}
                    onClick={handleSaveProjetoVida}
                    className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {savingPv ? 'Salvando...' : 'Salvar'}
                  </button>
                </div>
              </div>
            ) : selectedIndicators?.latestProjetoVida ? (
              <p className="text-xs text-slate-700 leading-relaxed bg-indigo-50/40 rounded-xl p-3 border border-indigo-100">
                {selectedIndicators.latestProjetoVida}
              </p>
            ) : (
              <p className="text-xs text-slate-400 italic">
                Nenhuma meta de Projeto de Vida registrada ainda.
              </p>
            )}
          </div>

          {/* Histórico Completo de Ocorrências do Tutorado com Ação de Acolhimento / Mediação Conjunta */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <AlertOctagon className="w-4 h-4 text-amber-600" />
                <span>Histórico de ocorrências ({selectedIndicators?.ocorrencias.length || 0})</span>
              </h3>
            </div>

            {!selectedIndicators || selectedIndicators.ocorrencias.length === 0 ? (
              <div className="p-5 text-center bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500">
                Nenhuma ocorrência disciplinar registrada para este tutorado em {activeAcademicYear}.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
                {selectedIndicators.ocorrencias.map(oc => {
                  const linkedAcolhimentos = (selectedIndicators.visibleRecords || []).filter(
                    r => r.ocorrenciaId === oc.id
                  );
                  return (
                    <div
                      key={oc.id}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-bold text-slate-800">
                          {formatDateBr(oc.data)} · {oc.aula} · {oc.professor}
                        </div>
                        <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                          {oc.status || 'Pendente'}
                        </span>
                      </div>
                      <p className="font-semibold text-slate-900">{oc.ocorrencia}</p>
                      {oc.medida && (
                        <p className="text-[11px] text-slate-600">
                          <strong>Medida aplicada:</strong> {oc.medida}
                        </p>
                      )}
                      {oc.descricao && (
                        <p className="text-slate-600 italic">"{oc.descricao}"</p>
                      )}
                      {oc.mediacao && (
                        <div className="p-2 rounded-lg bg-indigo-50 border border-indigo-100 text-indigo-950">
                          <strong>Mediação{oc.mediador ? ` (${oc.mediador})` : ' da Gestão'}:</strong> {oc.mediacao}
                        </div>
                      )}

                      <div className="pt-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-500">
                          {linkedAcolhimentos.length > 0
                            ? `${linkedAcolhimentos.length} acolhimento(s) de tutoria vinculado(s)`
                            : 'Sem acolhimento de tutoria vinculado'}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            openNewAtendimento(selectedStudent, {
                              ocorrenciaId: oc.id,
                              ocorrenciaLabel: `${formatDateBr(oc.data)} — ${oc.ocorrencia}`,
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer"
                        >
                          <HeartHandshake className="w-3.5 h-3.5" />
                          <span>Registrar acolhimento / mediação conjunta</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Histórico de Atendimentos de Tutoria */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-indigo-600" />
                <span>Histórico de atendimentos ({selectedIndicators?.visibleRecords.length || 0})</span>
              </h3>
            </div>

            {!selectedIndicators || selectedIndicators.visibleRecords.length === 0 ? (
              <div className="p-6 text-center bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500">
                Nenhum atendimento registrado para este estudante em {activeAcademicYear}.
              </div>
            ) : (
              <div className="space-y-3">
                {selectedIndicators.visibleRecords.map(rec => {
                  const dim = getDimensaoMeta(rec.dimensao);
                  const canEditOrDelete =
                    isGestaoOrAdmin ||
                    (rec.tutorId && currentUser.id && rec.tutorId === currentUser.id) ||
                    isStudentTutorMatch({ tutor: rec.tutorName }, currentUser.name);

                  return (
                    <div
                      key={rec.id}
                      className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-900">
                            {formatDateBr(rec.data)}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded border text-[10px] font-bold ${dim.badgeClass}`}
                          >
                            {dim.label}
                          </span>
                          {rec.sigiloso && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-white text-[10px] font-bold">
                              <Lock className="w-2.5 h-2.5" />
                              Sigiloso
                            </span>
                          )}
                          {rec.ocorrenciaId && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold">
                              <AlertOctagon className="w-2.5 h-2.5" />
                              Acolhimento conjunto ({rec.ocorrenciaId})
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {rec.proximoRetorno && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 font-medium">
                              <Calendar className="w-3 h-3" />
                              Retorno: {formatDateBr(rec.proximoRetorno)}
                            </span>
                          )}
                          {canEditOrDelete && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  openNewAtendimento(selectedStudent, { edit: rec })
                                }
                                className="p-1 rounded-lg text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                                title="Editar atendimento"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteRecord(rec)}
                                className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                title="Excluir atendimento"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      <p className="text-slate-800 leading-relaxed whitespace-pre-line">
                        {rec.resumo}
                      </p>

                      {rec.combinados && (
                        <div className="p-2.5 rounded-lg bg-white border border-slate-200 text-slate-700">
                          <strong className="text-slate-900">Combinados: </strong>
                          {rec.combinados}
                        </div>
                      )}

                      <div className="text-[11px] text-slate-500 flex items-center gap-2">
                        <UserCheck className="w-3 h-3 text-indigo-500" />
                        <span>Tutor(a): {rec.tutorName}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: NOVO / EDITAR ATENDIMENTO DE TUTORIA                               */}
      {/* ========================================================================= */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2">
                <HeartHandshake className="w-5 h-5 text-indigo-600" />
                <h3 className="font-bold text-sm text-slate-900">
                  {editingRecord
                    ? 'Editar atendimento'
                    : formData.ocorrenciaId
                    ? 'Acolhimento / mediação conjunta'
                    : 'Novo atendimento'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAtendimento} className="p-5 overflow-y-auto space-y-3.5 text-xs">
              {!selectedStudent && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Estudante</label>
                  <select
                    required
                    value={formData.studentId}
                    onChange={e => setFormData(p => ({ ...p, studentId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                  >
                    <option value="">Selecione...</option>
                    {baseList.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.className})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {formData.ocorrenciaId && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center justify-between gap-2">
                  <span className="font-semibold truncate">
                    Vinculado à ocorrência: {formData.ocorrenciaLabel || formData.ocorrenciaId}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Data</label>
                  <input
                    type="date"
                    required
                    value={formData.data}
                    onChange={e => setFormData(p => ({ ...p, data: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Dimensão</label>
                  <select
                    value={formData.dimensao}
                    onChange={e =>
                      setFormData(p => ({ ...p, dimensao: e.target.value as TutoriaDimensao }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                  >
                    {DIMENSAO_OPTIONS.map(opt => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Resumo do atendimento *
                </label>
                <textarea
                  rows={3}
                  required
                  value={formData.resumo}
                  onChange={e => setFormData(p => ({ ...p, resumo: e.target.value }))}
                  placeholder="Principais pontos conversados com o estudante..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Combinados</label>
                <textarea
                  rows={2}
                  value={formData.combinados}
                  onChange={e => setFormData(p => ({ ...p, combinados: e.target.value }))}
                  placeholder="Acordos e ações pactuadas..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Meta do Projeto de Vida
                </label>
                <input
                  type="text"
                  value={formData.metaProjetoVida}
                  onChange={e => setFormData(p => ({ ...p, metaProjetoVida: e.target.value }))}
                  placeholder="Objetivo atual do Projeto de Vida..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Próximo retorno
                  </label>
                  <input
                    type="date"
                    value={formData.proximoRetorno}
                    onChange={e => setFormData(p => ({ ...p, proximoRetorno: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>

                <label className="flex items-start gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer mt-2 sm:mt-4">
                  <input
                    type="checkbox"
                    checked={formData.sigiloso}
                    onChange={e => setFormData(p => ({ ...p, sigiloso: e.target.checked }))}
                    className="mt-0.5 rounded accent-indigo-600"
                  />
                  <div>
                    <span className="font-bold text-slate-800 flex items-center gap-1">
                      <Lock className="w-3 h-3 text-slate-600" />
                      Registro sigiloso
                    </span>
                    <span className="text-[10px] text-slate-500 block">
                      Visível apenas ao Tutor, PAAC e Direção
                    </span>
                  </div>
                </label>
              </div>

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingRecord}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {savingRecord ? 'Salvando...' : 'Salvar atendimento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
