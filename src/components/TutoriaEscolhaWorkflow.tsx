import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  FileDown,
  Filter,
  HeartHandshake,
  Lock,
  Play,
  Plus,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Square,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  School as SchoolType,
  SchoolClass,
  Student,
  TutoriaCicloConfig,
  TutoriaCicloStatus,
  TutoriaEscolha,
  TutoriaVaga,
  UserSession,
} from '../types';
import { tutoriaFirestoreService } from '../lib/tutoriaFirestoreService';
import { exportTutoriaAtaEscolhaPdf } from '../utils/tutoriaPdf';
import { storageService } from '../data/storageService';
import { registrarAuditoria } from '../lib/auditService';
import { ModuleSubTabs, ModuleTabItem } from './ModuleLayout';
import { useAcademicYear } from '../contexts/AcademicYearContext';

export type EscolhaSubTabId = 'configurar_vagas' | 'dia_escolha' | 'auditoria';

interface TutoriaEscolhaWorkflowProps {
  schoolId: string;
  currentSchool?: SchoolType;
  currentUser: UserSession;
  classes: SchoolClass[];
  students: Student[];
  allStudents?: Student[];
  activeAcademicYear: number;
  vagas: TutoriaVaga[];
  escolhas: TutoriaEscolha[];
  ciclo: TutoriaCicloConfig;
  onStudentsUpdated?: (updatedStudents: Student[]) => void;
  onNotify?: (text: string, type?: 'ok' | 'err') => void;
}

interface DraftVagaRow {
  tutorId: string;
  tutorName: string;
  area: string;
  limiteVagas: number;
  ativo: boolean;
}

const CICLO_BADGE: Record<
  TutoriaCicloStatus,
  { label: string; className: string }
> = {
  configurando: {
    label: 'Configurando',
    className: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  aberto_para_escolha: {
    label: 'Aberto para Escolha',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  em_auditoria: {
    label: 'Em Auditoria',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  finalizado: {
    label: 'Finalizado',
    className: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
};

function formatDateTimeBr(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export const TutoriaEscolhaWorkflow: React.FC<TutoriaEscolhaWorkflowProps> = ({
  schoolId,
  currentSchool,
  currentUser,
  classes,
  students,
  allStudents,
  activeAcademicYear,
  vagas,
  escolhas,
  ciclo,
  onStudentsUpdated,
  onNotify,
}) => {
  const { isArchived } = useAcademicYear();
  const isGestaoOrAdmin =
    currentUser.role === 'gestao_paac' ||
    currentUser.role === 'admin_escola' ||
    currentUser.role === 'admin' ||
    currentUser.role === 'super_admin';

  const defaultTab: EscolhaSubTabId = useMemo(() => {
    if (!isGestaoOrAdmin) return 'dia_escolha';
    if (ciclo.status === 'aberto_para_escolha') return 'dia_escolha';
    if (ciclo.status === 'em_auditoria' || ciclo.status === 'finalizado') return 'auditoria';
    return 'configurar_vagas';
  }, [isGestaoOrAdmin, ciclo.status]);

  const [subTab, setSubTab] = useState<EscolhaSubTabId>(defaultTab);
  const [hasUserChangedTab, setHasUserChangedTab] = useState(false);

  useEffect(() => {
    if (!hasUserChangedTab) {
      setSubTab(defaultTab);
    }
  }, [defaultTab, hasUserChangedTab]);

  const selectSubTab = (id: EscolhaSubTabId) => {
    setHasUserChangedTab(true);
    setSubTab(id);
  };

  // =========================================================================
  // CONTAGEM EM TEMPO REAL DE OCUPAÇÃO POR TUTOR
  // =========================================================================
  const ocupacaoPorTutor = useMemo(() => {
    const map = new Map<string, number>();
    escolhas.forEach(e => {
      map.set(e.tutorId, (map.get(e.tutorId) || 0) + 1);
    });
    return map;
  }, [escolhas]);

  const escolhaByStudentId = useMemo(() => {
    const map = new Map<string, TutoriaEscolha>();
    escolhas.forEach(e => map.set(e.studentId, e));
    return map;
  }, [escolhas]);

  const studentsWithoutChoice = useMemo(
    () =>
      students
        .filter(s => !escolhaByStudentId.has(s.id))
        .sort((a, b) => {
          const cCmp = (a.className || '').localeCompare(b.className || '', 'pt-BR');
          if (cCmp !== 0) return cCmp;
          return a.name.localeCompare(b.name, 'pt-BR');
        }),
    [students, escolhaByStudentId]
  );

  // =========================================================================
  // ABA 1: CONFIGURAR VAGAS
  // =========================================================================
  const [draftVagas, setDraftVagas] = useState<DraftVagaRow[]>([]);
  const [vagasDirty, setVagasDirty] = useState(false);
  const [savingVagas, setSavingVagas] = useState(false);
  const [changingCiclo, setChangingCiclo] = useState(false);
  const [newTutorName, setNewTutorName] = useState('');
  const [newTutorArea, setNewTutorArea] = useState('');
  const [newTutorLimite, setNewTutorLimite] = useState(15);
  const [showAddTutorRow, setShowAddTutorRow] = useState(false);

  // Constrói lista consolidada de educadores elegíveis (vagas salvas + usuários + grade)
  useEffect(() => {
    if (vagasDirty) return;
    const byKey = new Map<string, DraftVagaRow>();

    vagas.forEach(v => {
      const key = v.tutorName.trim().toLowerCase();
      byKey.set(key, {
        tutorId: v.tutorId,
        tutorName: v.tutorName,
        area: v.area || '',
        limiteVagas: v.limiteVagas,
        ativo: v.ativo,
      });
    });

    try {
      const ws = storageService.getTimetableWorkspace(schoolId);
      (ws.teachers || []).forEach(t => {
        const cleanName = (t.name || '').trim();
        if (!cleanName) return;
        const key = cleanName.toLowerCase();
        if (!byKey.has(key)) {
          byKey.set(key, {
            tutorId: t.userId || t.id || `prof_${key.replace(/\s+/g, '_')}`,
            tutorName: cleanName,
            area: t.area || '',
            limiteVagas: 15,
            ativo: true,
          });
        } else if (!byKey.get(key)!.area && t.area) {
          byKey.get(key)!.area = t.area;
        }
      });
    } catch {
      // noop
    }

    try {
      const users = storageService.getUsers(schoolId);
      users
        .filter(
          u =>
            u.active !== false &&
            (u.role === 'professor' || u.role === 'gestao_paac' || u.role === 'admin_escola')
        )
        .forEach(u => {
          const cleanName = (u.name || '').trim();
          if (!cleanName) return;
          const key = cleanName.toLowerCase();
          if (!byKey.has(key)) {
            byKey.set(key, {
              tutorId: u.id,
              tutorName: cleanName,
              area: u.role === 'professor' ? 'Docente' : 'Gestão',
              limiteVagas: u.role === 'professor' ? 15 : 0,
              ativo: u.role === 'professor',
            });
          }
        });
    } catch {
      // noop
    }

    const sorted = Array.from(byKey.values()).sort((a, b) =>
      a.tutorName.localeCompare(b.tutorName, 'pt-BR')
    );
    setDraftVagas(sorted);
  }, [vagas, schoolId, vagasDirty]);

  const totalVagasCadastradas = useMemo(
    () =>
      draftVagas
        .filter(v => v.ativo)
        .reduce((sum, v) => sum + Math.max(0, Number(v.limiteVagas) || 0), 0),
    [draftVagas]
  );

  const vagasInsuficientes = totalVagasCadastradas < students.length;

  const handleSaveVagas = async () => {
    if (isArchived) {
      onNotify?.(`Ano letivo ${activeAcademicYear} arquivado (somente consulta).`, 'err');
      return;
    }
    setSavingVagas(true);
    try {
      await tutoriaFirestoreService.saveVagasBatch(
        schoolId,
        activeAcademicYear,
        draftVagas,
        currentUser
      );
      setVagasDirty(false);
      onNotify?.('Vagas de tutoria salvas com sucesso.');
    } catch (err: any) {
      onNotify?.(err?.message || 'Erro ao salvar vagas.', 'err');
    } finally {
      setSavingVagas(false);
    }
  };

  const handleAddManualTutor = () => {
    const clean = newTutorName.trim();
    if (!clean) return;
    if (draftVagas.some(v => v.tutorName.toLowerCase() === clean.toLowerCase())) {
      onNotify?.('Este professor já está na lista.', 'err');
      return;
    }
    const id = `prof_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setDraftVagas(prev =>
      [
        ...prev,
        {
          tutorId: id,
          tutorName: clean,
          area: newTutorArea.trim(),
          limiteVagas: Math.max(0, Number(newTutorLimite) || 0),
          ativo: true,
        },
      ].sort((a, b) => a.tutorName.localeCompare(b.tutorName, 'pt-BR'))
    );
    setVagasDirty(true);
    setNewTutorName('');
    setNewTutorArea('');
    setNewTutorLimite(15);
    setShowAddTutorRow(false);
  };

  const handleChangeCicloStatus = async (nextStatus: TutoriaCicloStatus) => {
    if (nextStatus === 'aberto_para_escolha') {
      if (vagasDirty) {
        await handleSaveVagas();
      }
      if (totalVagasCadastradas <= 0) {
        onNotify?.('Cadastre pelo menos 1 vaga ativa antes de abrir o Dia da Escolha.', 'err');
        return;
      }
    }
    setChangingCiclo(true);
    try {
      await tutoriaFirestoreService.updateCicloStatus(
        schoolId,
        activeAcademicYear,
        nextStatus,
        currentUser
      );
      if (nextStatus === 'aberto_para_escolha') {
        onNotify?.('Dia da Escolha aberto para operação nos tablets e computadores.');
        selectSubTab('dia_escolha');
      } else if (nextStatus === 'em_auditoria') {
        onNotify?.('Dia da Escolha encerrado para auditoria e validação.');
        selectSubTab('auditoria');
      } else {
        onNotify?.('Status do ciclo atualizado.');
      }
    } catch (err: any) {
      onNotify?.(err?.message || 'Erro ao atualizar ciclo.', 'err');
    } finally {
      setChangingCiclo(false);
    }
  };

  // =========================================================================
  // ABA 2: DIA DA ESCOLHA (OPERAÇÃO ASSISTIDA EM TABLETS / COMPUTADORES)
  // =========================================================================
  const [escolhaClassFilter, setEscolhaClassFilter] = useState<string>('todas');
  const [escolhaStudentSearch, setEscolhaStudentSearch] = useState('');
  const [selectedStudentForChoice, setSelectedStudentForChoice] = useState<Student | null>(null);
  const [selectedVagaForChoice, setSelectedVagaForChoice] = useState<TutoriaVaga | null>(null);
  const [submittingEscolha, setSubmittingEscolha] = useState(false);
  const [lastConfirmedMsg, setLastConfirmedMsg] = useState<string | null>(null);
  const [escolhaErrorMsg, setEscolhaErrorMsg] = useState<string | null>(null);

  const activeVagasForEscolha = useMemo(
    () =>
      vagas
        .filter(v => v.ativo && v.limiteVagas > 0)
        .sort((a, b) => a.tutorName.localeCompare(b.tutorName, 'pt-BR')),
    [vagas]
  );

  const availableStudentsForChoice = useMemo(() => {
    const q = escolhaStudentSearch.trim().toLowerCase();
    return studentsWithoutChoice.filter(s => {
      if (escolhaClassFilter !== 'todas' && s.classId !== escolhaClassFilter) return false;
      if (q) {
        const hit =
          s.name.toLowerCase().includes(q) ||
          (s.className || '').toLowerCase().includes(q) ||
          (s.ra || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [studentsWithoutChoice, escolhaClassFilter, escolhaStudentSearch]);

  const handleConfirmarEscolha = async () => {
    if (isArchived) {
      onNotify?.(`Ano letivo ${activeAcademicYear} arquivado (somente consulta).`, 'err');
      return;
    }
    if (!selectedStudentForChoice || !selectedVagaForChoice) return;
    setSubmittingEscolha(true);
    setEscolhaErrorMsg(null);
    setLastConfirmedMsg(null);
    try {
      await tutoriaFirestoreService.registerEscolhaComValidacao(schoolId, activeAcademicYear, {
        student: selectedStudentForChoice,
        vaga: selectedVagaForChoice,
        registradoPor: currentUser.name,
      });
      const okText = `Escolha registrada: ${selectedStudentForChoice.name} → ${selectedVagaForChoice.tutorName}`;
      setLastConfirmedMsg(okText);
      setSelectedStudentForChoice(null);
      setSelectedVagaForChoice(null);
      setEscolhaStudentSearch('');
      window.setTimeout(() => {
        setLastConfirmedMsg(prev => (prev === okText ? null : prev));
      }, 4500);
    } catch (err: any) {
      setEscolhaErrorMsg(err?.message || 'Não foi possível confirmar a escolha.');
    } finally {
      setSubmittingEscolha(false);
    }
  };

  // =========================================================================
  // ABA 3: AUDITORIA E VALIDAÇÃO
  // =========================================================================
  const [auditSearch, setAuditSearch] = useState('');
  const [showAuditFilters, setShowAuditFilters] = useState(false);
  const [auditOnlySemEscolha, setAuditOnlySemEscolha] = useState(false);
  const [auditClassFilter, setAuditClassFilter] = useState<string>('todas');
  const [auditTutorFilter, setAuditTutorFilter] = useState<string>('todos');

  // Modal de Ajuste Pontual (ou atribuição para estudante sem escolha)
  const [adjustModal, setAdjustModal] = useState<
    | { mode: 'adjust'; escolha: TutoriaEscolha }
    | { mode: 'assign'; student: Student }
    | null
  >(null);
  const [adjustTutorId, setAdjustTutorId] = useState('');
  const [adjustJustificativa, setAdjustJustificativa] = useState('');
  const [savingAdjust, setSavingAdjust] = useState(false);

  // Modal de confirmação explícita para Efetivar Vínculos
  const [confirmEfetivarOpen, setConfirmEfetivarOpen] = useState(false);
  const [efetivando, setEfetivando] = useState(false);

  const auditFiltersCount =
    (auditOnlySemEscolha ? 1 : 0) +
    (auditClassFilter !== 'todas' ? 1 : 0) +
    (auditTutorFilter !== 'todos' ? 1 : 0);

  const filteredAuditEscolhas = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return escolhas.filter(e => {
      if (auditClassFilter !== 'todas' && e.classId !== auditClassFilter) return false;
      if (auditTutorFilter !== 'todos' && e.tutorId !== auditTutorFilter) return false;
      if (q) {
        const hit =
          e.studentName.toLowerCase().includes(q) ||
          e.className.toLowerCase().includes(q) ||
          e.tutorName.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [escolhas, auditSearch, auditClassFilter, auditTutorFilter]);

  const filteredSemEscolha = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return studentsWithoutChoice.filter(s => {
      if (auditClassFilter !== 'todas' && s.classId !== auditClassFilter) return false;
      if (q) {
        const hit =
          s.name.toLowerCase().includes(q) ||
          (s.className || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [studentsWithoutChoice, auditSearch, auditClassFilter]);

  const openAdjustModal = (escolha: TutoriaEscolha) => {
    setAdjustModal({ mode: 'adjust', escolha });
    setAdjustTutorId(escolha.tutorId);
    setAdjustJustificativa(escolha.observacaoAuditoria || '');
  };

  const openAssignSemEscolhaModal = (student: Student) => {
    setAdjustModal({ mode: 'assign', student });
    setAdjustTutorId(activeVagasForEscolha[0]?.tutorId || '');
    setAdjustJustificativa('Alocação assistida pela Vice-Direção/Gestão durante auditoria.');
  };

  const handleSaveAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isArchived) {
      onNotify?.(`Ano letivo ${activeAcademicYear} arquivado (somente consulta).`, 'err');
      return;
    }
    if (!adjustModal || !adjustTutorId || !adjustJustificativa.trim()) return;
    const targetVaga = vagas.find(v => v.tutorId === adjustTutorId);
    if (!targetVaga) return;
    setSavingAdjust(true);
    try {
      if (adjustModal.mode === 'adjust') {
        await tutoriaFirestoreService.ajustarEscolhaAuditoria(schoolId, activeAcademicYear, {
          escolha: adjustModal.escolha,
          novoTutor: targetVaga,
          justificativa: adjustJustificativa,
          currentUser,
        });
        onNotify?.(`Escolha de ${adjustModal.escolha.studentName} ajustada.`);
      } else {
        await tutoriaFirestoreService.registerEscolhaComValidacao(schoolId, activeAcademicYear, {
          student: adjustModal.student,
          vaga: targetVaga,
          registradoPor: currentUser.name,
          observacaoAuditoria: adjustJustificativa.trim(),
          statusOverride: 'ajustado',
          allowWhenNotOpen: true,
        });
        onNotify?.(`${adjustModal.student.name} vinculado(a) a ${targetVaga.tutorName}.`);
      }
      setAdjustModal(null);
    } catch (err: any) {
      onNotify?.(err?.message || 'Erro ao salvar ajuste.', 'err');
    } finally {
      setSavingAdjust(false);
    }
  };

  const handleEfetivarVinculos = async () => {
    setEfetivando(true);
    try {
      const result = await tutoriaFirestoreService.auditarEEfetivarVinculos({
        schoolId,
        anoLetivo: activeAcademicYear,
        escolhas,
        students,
        allStudents: allStudents && allStudents.length > 0 ? allStudents : students,
        currentUser,
      });
      onStudentsUpdated?.(result.updatedStudents);
      setConfirmEfetivarOpen(false);
      onNotify?.(
        `Auditoria concluída! ${result.efetivados} vínculo(s) oficial(is) efetivado(s) nas fichas dos estudantes.`
      );
    } catch (err: any) {
      onNotify?.(err?.message || 'Erro ao efetivar vínculos.', 'err');
    } finally {
      setEfetivando(false);
    }
  };

  const handleExportAtaPdf = () => {
    exportTutoriaAtaEscolhaPdf({
      school: currentSchool,
      anoLetivo: activeAcademicYear,
      ciclo,
      vagas,
      escolhas,
      students,
      currentUser,
    });
    void registrarAuditoria(
      'EXPORTOU_PDF',
      'tutoria',
      `ata_escolha_${activeAcademicYear}`,
      `Exportou Ata Oficial do Dia da Escolha de Tutores (${activeAcademicYear}) com ${escolhas.length} vínculo(s).`
    );
    onNotify?.('Ata do Dia da Escolha exportada em PDF.');
  };

  // Sub-abas sequenciais (1 -> 2 -> 3)
  const subTabs: ModuleTabItem[] = useMemo(() => {
    const list: ModuleTabItem[] = [];
    if (isGestaoOrAdmin) {
      list.push({
        id: 'configurar_vagas',
        label: '1. Configurar Vagas',
        badge: totalVagasCadastradas,
        icon: <Settings className="w-3.5 h-3.5" />,
      });
    }
    list.push({
      id: 'dia_escolha',
      label: isGestaoOrAdmin ? '2. Dia da Escolha' : 'Dia da Escolha',
      badge: `${studentsWithoutChoice.length} rest.`,
      badgeTone: ciclo.status === 'aberto_para_escolha' ? 'success' : 'neutral',
      icon: <HeartHandshake className="w-3.5 h-3.5" />,
    });
    if (isGestaoOrAdmin) {
      list.push({
        id: 'auditoria',
        label: '3. Auditoria e Validação',
        badge: escolhas.length,
        badgeTone: ciclo.status === 'em_auditoria' ? 'warning' : 'neutral',
        icon: <ShieldCheck className="w-3.5 h-3.5" />,
      });
    }
    return list;
  }, [
    isGestaoOrAdmin,
    totalVagasCadastradas,
    studentsWithoutChoice.length,
    escolhas.length,
    ciclo.status,
  ]);

  const badgeInfo = CICLO_BADGE[ciclo.status] || CICLO_BADGE.configurando;

  return (
    <div className="space-y-4">
      {/* Navegação sequencial das 3 abas + status compacto do ciclo */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ModuleSubTabs
          tabs={subTabs}
          activeTabId={subTab}
          onSelectTab={id => selectSubTab(id as EscolhaSubTabId)}
        />
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold ${badgeInfo.className}`}
        >
          <span>Ciclo {activeAcademicYear}:</span>
          <span>{badgeInfo.label}</span>
        </span>
      </div>

      {/* ===================================================================== */}
      {/* ABA 1: CONFIGURAR VAGAS                                               */}
      {/* ===================================================================== */}
      {subTab === 'configurar_vagas' && isGestaoOrAdmin && (
        <div className="space-y-4">
          {/* Resumo direto + Controles do Ciclo */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div
              className={`inline-flex flex-wrap items-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold tabular-nums ${
                vagasInsuficientes
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              {vagasInsuficientes ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              )}
              <span>
                Estudantes: {students.length} | Vagas cadastradas: {totalVagasCadastradas}
              </span>
              {vagasInsuficientes && (
                <span className="text-amber-700 font-semibold">
                  (faltam {students.length - totalVagasCadastradas})
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {ciclo.status !== 'aberto_para_escolha' && ciclo.status !== 'finalizado' && (
                <button
                  type="button"
                  disabled={changingCiclo || savingVagas}
                  onClick={() => handleChangeCicloStatus('aberto_para_escolha')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Abrir Dia da Escolha</span>
                </button>
              )}

              {ciclo.status === 'aberto_para_escolha' && (
                <button
                  type="button"
                  disabled={changingCiclo}
                  onClick={() => handleChangeCicloStatus('em_auditoria')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Encerrar para Auditoria</span>
                </button>
              )}

              <button
                type="button"
                disabled={savingVagas || !vagasDirty}
                onClick={handleSaveVagas}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer shadow-xs"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingVagas ? 'Salvando...' : 'Salvar vagas'}</span>
              </button>
            </div>
          </div>

          {/* Lista de educadores elegíveis */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                Educadores Elegíveis ({draftVagas.filter(v => v.ativo).length} ativos)
              </h3>
              <button
                type="button"
                onClick={() => setShowAddTutorRow(v => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar professor</span>
              </button>
            </div>

            {showAddTutorRow && (
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-end gap-2">
                <div className="flex-1 min-w-[180px]">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Nome do educador
                  </label>
                  <input
                    type="text"
                    value={newTutorName}
                    onChange={e => setNewTutorName(e.target.value)}
                    placeholder="Ex: Prof. João Silva"
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                </div>
                <div className="w-36">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Área
                  </label>
                  <input
                    type="text"
                    value={newTutorArea}
                    onChange={e => setNewTutorArea(e.target.value)}
                    placeholder="LGG / MAT / CNT"
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                </div>
                <div className="w-24">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Vagas
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={newTutorLimite}
                    onChange={e => setNewTutorLimite(Number(e.target.value) || 0)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleAddManualTutor}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                >
                  Incluir
                </button>
              </div>
            )}

            {draftVagas.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Nenhum educador encontrado. Clique em "Adicionar professor" para iniciar.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {draftVagas.map((row, idx) => {
                  const ocupadas = ocupacaoPorTutor.get(row.tutorId) || 0;
                  return (
                    <div
                      key={row.tutorId}
                      className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
                        row.ativo ? 'bg-white' : 'bg-slate-50/70 opacity-75'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={row.ativo}
                          disabled={ciclo.status === 'finalizado'}
                          onChange={e => {
                            const checked = e.target.checked;
                            setDraftVagas(prev =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, ativo: checked } : item
                              )
                            );
                            setVagasDirty(true);
                          }}
                          className="rounded border-slate-300 text-indigo-600 cursor-pointer"
                          title="Ativar como tutor neste ano letivo"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 truncate">
                            {row.tutorName}
                          </p>
                          <div className="flex items-center gap-2 mt-0.5">
                            <input
                              type="text"
                              value={row.area}
                              disabled={ciclo.status === 'finalizado'}
                              onChange={e => {
                                const val = e.target.value;
                                setDraftVagas(prev =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, area: val } : item
                                  )
                                );
                                setVagasDirty(true);
                              }}
                              placeholder="Área"
                              className="w-28 px-2 py-0.5 text-[11px] bg-slate-50 border border-slate-200 rounded text-slate-600"
                            />
                            {ocupadas > 0 && (
                              <span className="text-[11px] font-semibold text-purple-700 tabular-nums">
                                {ocupadas} escolha(s)
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <label className="text-[11px] font-semibold text-slate-500">Vagas:</label>
                        <input
                          type="number"
                          min={ocupadas}
                          max={80}
                          disabled={!row.ativo || ciclo.status === 'finalizado'}
                          value={row.limiteVagas}
                          onChange={e => {
                            const val = Math.max(ocupadas, Number(e.target.value) || 0);
                            setDraftVagas(prev =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, limiteVagas: val } : item
                              )
                            );
                            setVagasDirty(true);
                          }}
                          className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-900 text-center tabular-nums disabled:bg-slate-100"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 2: DIA DA ESCOLHA (OPERAÇÃO ASSISTIDA NOS TABLETS / COMPUTADORES) */}
      {/* ===================================================================== */}
      {subTab === 'dia_escolha' && (
        <div className="space-y-4">
          {ciclo.status !== 'aberto_para_escolha' ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                <Lock className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-bold text-slate-900">
                {ciclo.status === 'configurando'
                  ? 'Dia da Escolha ainda não aberto'
                  : ciclo.status === 'em_auditoria'
                  ? 'Escolha encerrada — Em Auditoria'
                  : 'Ciclo do Dia da Escolha finalizado'}
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {ciclo.status === 'configurando'
                  ? 'Configure o limite de vagas por tutor e abra o ciclo para liberar a operação assistida.'
                  : ciclo.status === 'em_auditoria'
                  ? 'As escolhas estão em conferência pela Gestão/Vice-Direção antes da efetivação.'
                  : `Vínculos efetivados para ${activeAcademicYear}. Consulte a Ata oficial na aba Auditoria e Validação.`}
              </p>
              {isGestaoOrAdmin && (
                <div className="pt-1 flex justify-center gap-2">
                  {ciclo.status === 'configurando' && (
                    <button
                      type="button"
                      onClick={() => selectSubTab('configurar_vagas')}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Ir para Configurar Vagas
                    </button>
                  )}
                  {(ciclo.status === 'em_auditoria' || ciclo.status === 'finalizado') && (
                    <button
                      type="button"
                      onClick={() => selectSubTab('auditoria')}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Abrir Auditoria e Validação
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Feedback rápido de confirmação ou erro de concorrência */}
              {lastConfirmedMsg && (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-xl text-xs font-bold flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{lastConfirmedMsg}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setLastConfirmedMsg(null)}
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {escolhaErrorMsg && (
                <div className="bg-rose-50 border border-rose-200 text-rose-900 px-4 py-3 rounded-xl text-xs font-bold flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{escolhaErrorMsg}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setEscolhaErrorMsg(null)}
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Passo 3: Barra fixa de Confirmação Simples (quando estudante e tutor selecionados) */}
              {selectedStudentForChoice && selectedVagaForChoice && (
                <div className="bg-purple-50 border border-purple-300 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-purple-700">
                      Passo 3 · Confirmar Escolha
                    </p>
                    <p className="text-sm font-bold text-slate-900 mt-0.5">
                      {selectedStudentForChoice.name}{' '}
                      <span className="text-xs font-semibold text-slate-500">
                        ({selectedStudentForChoice.className})
                      </span>{' '}
                      → <span className="text-purple-800">{selectedVagaForChoice.tutorName}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={submittingEscolha}
                      onClick={() => setSelectedVagaForChoice(null)}
                      className="px-3 py-2 rounded-xl border border-purple-200 bg-white hover:bg-purple-50 text-xs font-semibold text-slate-700 cursor-pointer"
                    >
                      Trocar tutor
                    </button>
                    <button
                      type="button"
                      disabled={submittingEscolha}
                      onClick={handleConfirmarEscolha}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer shadow-xs"
                    >
                      <Check className="w-4 h-4" />
                      <span>{submittingEscolha ? 'Registrando...' : 'Confirmar escolha'}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* PASSO 1: TURMA E ESTUDANTE */}
                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Passo 1 · Estudante
                    </h3>
                    <span className="text-[11px] font-bold text-slate-500 tabular-nums">
                      Restam {studentsWithoutChoice.length} de {students.length}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <select
                      value={escolhaClassFilter}
                      onChange={e => setEscolhaClassFilter(e.target.value)}
                      className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700"
                    >
                      <option value="todas">Todas as turmas</option>
                      {classes.map(c => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>

                    <div className="relative flex-1 min-w-[140px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={escolhaStudentSearch}
                        onChange={e => setEscolhaStudentSearch(e.target.value)}
                        placeholder="Buscar estudante..."
                        className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs focus:outline-hidden focus:ring-2 focus:ring-purple-500"
                      />
                    </div>
                  </div>

                  {selectedStudentForChoice && (
                    <div className="px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-indigo-900 truncate">
                        Selecionado: {selectedStudentForChoice.name} ({selectedStudentForChoice.className})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedStudentForChoice(null);
                          setSelectedVagaForChoice(null);
                        }}
                        className="text-indigo-700 hover:underline font-semibold shrink-0 cursor-pointer"
                      >
                        Trocar
                      </button>
                    </div>
                  )}

                  <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl">
                    {availableStudentsForChoice.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">
                        {studentsWithoutChoice.length === 0
                          ? 'Todos os estudantes já registraram escolha.'
                          : 'Nenhum estudante sem escolha neste filtro.'}
                      </div>
                    ) : (
                      availableStudentsForChoice.map(stu => {
                        const isSel = selectedStudentForChoice?.id === stu.id;
                        return (
                          <button
                            key={stu.id}
                            type="button"
                            onClick={() => {
                              setSelectedStudentForChoice(stu);
                              setEscolhaErrorMsg(null);
                            }}
                            className={`w-full text-left px-3 py-2.5 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                              isSel
                                ? 'bg-indigo-50 text-indigo-950 font-bold'
                                : 'bg-white hover:bg-slate-50 text-slate-800'
                            }`}
                          >
                            <span className="text-xs truncate">{stu.name}</span>
                            <span className="text-[11px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded shrink-0">
                              {stu.className}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* PASSO 2: PROFESSORES TUTORES COM VAGAS EM TEMPO REAL */}
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Passo 2 · Professor Tutor
                    </h3>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {selectedStudentForChoice
                        ? 'Toque no tutor escolhido'
                        : 'Selecione primeiro um estudante'}
                    </span>
                  </div>

                  {activeVagasForEscolha.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-500">
                      Nenhum tutor com vagas ativas configurado.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {activeVagasForEscolha.map(vaga => {
                        const ocupadas = ocupacaoPorTutor.get(vaga.tutorId) || 0;
                        const restantes = Math.max(0, vaga.limiteVagas - ocupadas);
                        const esgotado = restantes === 0;
                        const isSelected = selectedVagaForChoice?.id === vaga.id;

                        return (
                          <button
                            key={vaga.id}
                            type="button"
                            disabled={esgotado || !selectedStudentForChoice}
                            onClick={() => {
                              setSelectedVagaForChoice(vaga);
                              setEscolhaErrorMsg(null);
                            }}
                            className={`text-left rounded-xl border p-3.5 transition-all flex flex-col justify-between gap-2 ${
                              esgotado
                                ? 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                                : isSelected
                                ? 'bg-purple-50 border-purple-500 ring-2 ring-purple-200 cursor-pointer'
                                : !selectedStudentForChoice
                                ? 'bg-white border-slate-200 opacity-75 cursor-not-allowed'
                                : 'bg-white border-slate-200 hover:border-purple-400 hover:shadow-xs cursor-pointer'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-900 truncate">
                                  {vaga.tutorName}
                                </p>
                                {vaga.area && (
                                  <p className="text-[11px] text-slate-500 mt-0.5">{vaga.area}</p>
                                )}
                              </div>
                              {esgotado ? (
                                <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                              ) : isSelected ? (
                                <CheckCircle2 className="w-4 h-4 text-purple-600 shrink-0" />
                              ) : null}
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                              <span
                                className={`text-[11px] font-bold tabular-nums ${
                                  esgotado
                                    ? 'text-rose-600'
                                    : restantes <= 3
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                                }`}
                              >
                                {esgotado
                                  ? 'Vagas esgotadas'
                                  : `${restantes} de ${vaga.limiteVagas} vagas livres`}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* ABA 3: AUDITORIA E VALIDAÇÃO                                          */}
      {/* ===================================================================== */}
      {subTab === 'auditoria' && isGestaoOrAdmin && (
        <div className="space-y-4">
          {/* Ação Principal de Auditoria / Ata PDF */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-slate-700 tabular-nums">
              <span>
                Escolhas: <strong className="text-slate-900">{escolhas.length}</strong>
              </span>
              <span className="text-slate-300">·</span>
              <span>
                Sem escolha:{' '}
                <strong className={studentsWithoutChoice.length > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                  {studentsWithoutChoice.length}
                </strong>
              </span>
              {ciclo.status === 'finalizado' && ciclo.finalizadoPor && (
                <>
                  <span className="text-slate-300">·</span>
                  <span className="text-emerald-700 font-bold">
                    Efetivado por {ciclo.finalizadoPor}
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {ciclo.status === 'aberto_para_escolha' && (
                <button
                  type="button"
                  disabled={changingCiclo}
                  onClick={() => handleChangeCicloStatus('em_auditoria')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Encerrar para Auditoria</span>
                </button>
              )}

              {ciclo.status === 'finalizado' ? (
                <button
                  type="button"
                  onClick={handleExportAtaPdf}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  <FileDown className="w-4 h-4" />
                  <span>Exportar Ata (PDF)</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={escolhas.length === 0}
                  onClick={() => setConfirmEfetivarOpen(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>Auditar e Efetivar Vínculos</span>
                </button>
              )}
            </div>
          </div>

          {/* Resumo por Tutor (Vagas ofertadas × Escolhas recebidas) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">
              Resumo por Tutor (Vagas × Escolhas)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {vagas
                .filter(v => v.ativo || (ocupacaoPorTutor.get(v.tutorId) || 0) > 0)
                .map(v => {
                  const recebidas = ocupacaoPorTutor.get(v.tutorId) || 0;
                  const pct =
                    v.limiteVagas > 0 ? Math.min(100, Math.round((recebidas / v.limiteVagas) * 100)) : 0;
                  const excedeu = recebidas > v.limiteVagas;
                  return (
                    <div
                      key={v.id}
                      className={`rounded-xl border p-3 space-y-1.5 ${
                        excedeu ? 'border-rose-300 bg-rose-50/40' : 'border-slate-200 bg-slate-50/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900 truncate">
                          {v.tutorName}
                        </span>
                        <span
                          className={`text-xs font-bold tabular-nums shrink-0 ${
                            excedeu
                              ? 'text-rose-700'
                              : recebidas >= v.limiteVagas
                              ? 'text-purple-700'
                              : 'text-slate-700'
                          }`}
                        >
                          {recebidas} / {v.limiteVagas}
                        </span>
                      </div>
                      <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            excedeu
                              ? 'bg-rose-500'
                              : recebidas >= v.limiteVagas
                              ? 'bg-purple-600'
                              : 'bg-indigo-500'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>

          {/* Lista Auditável + Busca + Filtro Recolhível ("Sem escolha") */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={e => setAuditSearch(e.target.value)}
                    placeholder="Buscar estudante, turma ou tutor..."
                    className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setShowAuditFilters(v => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
                    showAuditFilters || auditFiltersCount > 0
                      ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Filter className="w-3.5 h-3.5" />
                  <span>Filtros</span>
                  {auditFiltersCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white text-[10px] font-bold">
                      {auditFiltersCount}
                    </span>
                  )}
                </button>
              </div>

              {showAuditFilters && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setAuditOnlySemEscolha(v => !v)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                      auditOnlySemEscolha
                        ? 'bg-amber-50 border-amber-300 text-amber-900'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Sem escolha ({studentsWithoutChoice.length})</span>
                  </button>

                  <select
                    value={auditClassFilter}
                    onChange={e => setAuditClassFilter(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700"
                  >
                    <option value="todas">Todas as turmas</option>
                    {classes.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>

                  {!auditOnlySemEscolha && (
                    <select
                      value={auditTutorFilter}
                      onChange={e => setAuditTutorFilter(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700"
                    >
                      <option value="todos">Todos os tutores</option>
                      {vagas.map(v => (
                        <option key={v.tutorId} value={v.tutorId}>
                          {v.tutorName}
                        </option>
                      ))}
                    </select>
                  )}

                  {auditFiltersCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setAuditOnlySemEscolha(false);
                        setAuditClassFilter('todas');
                        setAuditTutorFilter('todos');
                      }}
                      className="text-xs font-semibold text-indigo-600 hover:underline cursor-pointer ml-auto"
                    >
                      Limpar filtros
                    </button>
                  )}
                </div>
              )}
            </div>

            {auditOnlySemEscolha ? (
              filteredSemEscolha.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  Nenhum estudante sem escolha neste filtro.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {filteredSemEscolha.map(stu => (
                    <div
                      key={stu.id}
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900">{stu.name}</p>
                        <p className="text-[11px] text-slate-500">
                          {stu.className} · Sem escolha registrada
                        </p>
                      </div>
                      {ciclo.status !== 'finalizado' && activeVagasForEscolha.length > 0 && (
                        <button
                          type="button"
                          onClick={() => openAssignSemEscolhaModal(stu)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-semibold cursor-pointer"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          <span>Atribuir tutor</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : filteredAuditEscolhas.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Nenhuma escolha registrada neste filtro.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                      <th className="py-2.5 px-4">Estudante</th>
                      <th className="py-2.5 px-3">Turma</th>
                      <th className="py-2.5 px-3">Tutor</th>
                      <th className="py-2.5 px-3">Data/Hora</th>
                      <th className="py-2.5 px-3">Status</th>
                      {ciclo.status !== 'finalizado' && (
                        <th className="py-2.5 px-4 text-right">Ação</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filteredAuditEscolhas.map(esc => (
                      <tr key={esc.id} className="hover:bg-slate-50/60">
                        <td className="py-2.5 px-4 font-semibold text-slate-900">
                          <div>{esc.studentName}</div>
                          {esc.observacaoAuditoria && (
                            <div className="text-[11px] font-normal text-amber-800 mt-0.5">
                              Justificativa: {esc.observacaoAuditoria}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                          {esc.className}
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-indigo-800">
                          {esc.tutorName}
                        </td>
                        <td className="py-2.5 px-3 text-slate-500 tabular-nums whitespace-nowrap">
                          {formatDateTimeBr(esc.escolhidoEm)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              esc.status === 'validado'
                                ? 'bg-emerald-100 text-emerald-800'
                                : esc.status === 'ajustado'
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {esc.status === 'validado'
                              ? 'Validado'
                              : esc.status === 'ajustado'
                              ? 'Ajustado'
                              : 'Pendente'}
                          </span>
                        </td>
                        {ciclo.status !== 'finalizado' && (
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => openAdjustModal(esc)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>Ajustar</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: AJUSTE PONTUAL DE AUDITORIA / ATRIBUIÇÃO DE ESTUDANTE          */}
      {/* ===================================================================== */}
      {adjustModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                {adjustModal.mode === 'adjust'
                  ? 'Ajustar escolha na auditoria'
                  : 'Atribuir tutor na auditoria'}
              </h3>
              <button
                type="button"
                onClick={() => setAdjustModal(null)}
                className="p-1 rounded-lg hover:bg-slate-200 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveAdjust} className="p-5 space-y-3.5">
              <div className="text-xs bg-slate-50 border border-slate-200 rounded-xl p-3">
                <p className="font-bold text-slate-900">
                  {adjustModal.mode === 'adjust'
                    ? adjustModal.escolha.studentName
                    : adjustModal.student.name}
                </p>
                <p className="text-slate-500 mt-0.5">
                  {adjustModal.mode === 'adjust'
                    ? `${adjustModal.escolha.className} · Atual: ${adjustModal.escolha.tutorName}`
                    : adjustModal.student.className}
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Professor Tutor
                </label>
                <select
                  required
                  value={adjustTutorId}
                  onChange={e => setAdjustTutorId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
                >
                  <option value="">Selecione...</option>
                  {vagas
                    .filter(v => v.ativo)
                    .map(v => {
                      const oc = ocupacaoPorTutor.get(v.tutorId) || 0;
                      return (
                        <option key={v.tutorId} value={v.tutorId}>
                          {v.tutorName} ({oc}/{v.limiteVagas})
                        </option>
                      );
                    })}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Justificativa da auditoria *
                </label>
                <textarea
                  rows={3}
                  required
                  value={adjustJustificativa}
                  onChange={e => setAdjustJustificativa(e.target.value)}
                  placeholder="Informe o motivo do ajuste pontual..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setAdjustModal(null)}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingAdjust || !adjustTutorId || !adjustJustificativa.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingAdjust ? 'Salvando...' : 'Salvar ajuste'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: CONFIRMAÇÃO EXPLÍCITA DE EFETIVAÇÃO EM LOTE                    */}
      {/* ===================================================================== */}
      {confirmEfetivarOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 border-b border-indigo-100 bg-indigo-50 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-indigo-700" />
                <h3 className="text-sm font-bold text-indigo-950">
                  Confirmar Auditoria e Efetivação
                </h3>
              </div>
              <button
                type="button"
                disabled={efetivando}
                onClick={() => setConfirmEfetivarOpen(false)}
                className="p-1 rounded-lg hover:bg-indigo-100 text-indigo-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-700 leading-relaxed">
                Esta ação marcará o ciclo <strong>{activeAcademicYear}</strong> como{' '}
                <strong>Finalizado</strong>, atualizará em lote o campo oficial de{' '}
                <strong>Professor Tutor</strong> na ficha de <strong>{escolhas.length}</strong>{' '}
                estudante(s) e gravará o protocolo completo na trilha de auditoria.
              </p>

              {studentsWithoutChoice.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Existem <strong>{studentsWithoutChoice.length}</strong> estudante(s) sem
                    escolha registrada. Eles manterão o vínculo atual até eventual definição manual
                    pelo Admin Geral.
                  </span>
                </div>
              )}

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs text-slate-600 space-y-1">
                <div>
                  Responsável pela validação:{' '}
                  <strong className="text-slate-900">{currentUser.name}</strong>
                </div>
                <div>
                  Vínculos a efetivar:{' '}
                  <strong className="text-slate-900">{escolhas.length}</strong> (
                  {escolhas.filter(e => e.status === 'ajustado').length} ajustado(s))
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={efetivando}
                  onClick={() => setConfirmEfetivarOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={efetivando}
                  onClick={handleEfetivarVinculos}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>{efetivando ? 'Efetivando...' : 'Confirmar e Efetivar'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
