import React, { useEffect, useState } from 'react';
import {
  Sliders,
  X,
  Save,
  Plus,
  Trash2,
  CalendarClock,
  ShieldCheck,
  Sparkles,
  Loader2,
} from 'lucide-react';
import {
  AnnualTimetableCriteria,
  AtpcaBlockRule,
  CustomSchoolCriteriaRule,
  School as SchoolType,
  TimetableWorkspace,
  UserSession,
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import { registrarAuditoria } from '../lib/auditService';
import {
  DEFAULT_AREA_OPTIONS,
  WEEKDAYS,
  createDefaultAnnualCriteria,
  getAllCatalogDisciplines,
} from '../utils/timetableEngine';

interface MasterSchoolCriteriaModalProps {
  school: SchoolType;
  currentUser: UserSession;
  activeAcademicYear: number;
  onClose: () => void;
  onSaved: (summary: string) => void;
}

const CUSTOM_RULE_CATEGORIES: Array<{
  id: CustomSchoolCriteriaRule['category'];
  label: string;
}> = [
  { id: 'espaco_fisico', label: 'Espaço Físico (Quadra / Laboratório)' },
  { id: 'componente_curricular', label: 'Componente Curricular' },
  { id: 'turno', label: 'Restrição por Turno' },
  { id: 'pedagogico', label: 'Regra Pedagógica' },
  { id: 'outro', label: 'Outro Critério' },
];

const SHIFT_OPTIONS: Array<{ id: NonNullable<CustomSchoolCriteriaRule['shift']>; label: string }> = [
  { id: 'todos', label: 'Todos os Turnos' },
  { id: 'manha', label: 'Manhã' },
  { id: 'tarde', label: 'Tarde' },
  { id: 'integral', label: 'Integral (PEI)' },
  { id: 'noite', label: 'Noturno' },
];

export const MasterSchoolCriteriaModal: React.FC<MasterSchoolCriteriaModalProps> = ({
  school,
  currentUser,
  activeAcademicYear,
  onClose,
  onSaved,
}) => {
  const [selectedYear, setSelectedYear] = useState<number>(
    activeAcademicYear >= 2026 ? activeAcademicYear : 2026
  );
  const [workspace, setWorkspace] = useState<TimetableWorkspace>(() =>
    storageService.getTimetableWorkspace(school.id, selectedYear)
  );
  const [draft, setDraft] = useState<AnnualTimetableCriteria>(() => {
    const ws = storageService.getTimetableWorkspace(school.id, selectedYear);
    return ws.criteriaByYear?.[selectedYear] || createDefaultAnnualCriteria(selectedYear);
  });
  const [atpcaRules, setAtpcaRules] = useState<AtpcaBlockRule[]>(() => workspace.atpcaRules || []);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Novo bloqueio ATPCA
  const [newAtpcaArea, setNewAtpcaArea] = useState('LGG');
  const [newAtpcaDay, setNewAtpcaDay] = useState<number>(2);
  const [newAtpcaPeriods, setNewAtpcaPeriods] = useState('1, 2');
  const [newAtpcaLabel, setNewAtpcaLabel] = useState('');

  // Novo critério personalizado da unidade escolar
  const [ruleTitle, setRuleTitle] = useState('');
  const [ruleCategory, setRuleCategory] =
    useState<CustomSchoolCriteriaRule['category']>('espaco_fisico');
  const [ruleShift, setRuleShift] =
    useState<NonNullable<CustomSchoolCriteriaRule['shift']>>('todos');
  const [ruleDiscipline, setRuleDiscipline] = useState('');
  const [ruleDescription, setRuleDescription] = useState('');

  useEffect(() => {
    let cancelled = false;
    const localWs = storageService.getTimetableWorkspace(school.id, selectedYear);
    setWorkspace(localWs);
    setDraft(localWs.criteriaByYear?.[selectedYear] || createDefaultAnnualCriteria(selectedYear));
    setAtpcaRules(localWs.atpcaRules || []);

    if (!isDemoModeActive()) {
      setIsLoading(true);
      firestoreService
        .getTimetableWorkspace(school.id, selectedYear)
        .then(cloudWs => {
          if (cancelled || !cloudWs) return;
          setWorkspace(cloudWs);
          setDraft(
            cloudWs.criteriaByYear?.[selectedYear] || createDefaultAnnualCriteria(selectedYear)
          );
          setAtpcaRules(cloudWs.atpcaRules || []);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setIsLoading(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [school.id, selectedYear]);

  const catalogDisciplines = getAllCatalogDisciplines(workspace);

  const handleAddAtpca = () => {
    const nums = newAtpcaPeriods
      .split(/[,;\s]+/)
      .map(n => parseInt(n.trim(), 10))
      .filter(n => !Number.isNaN(n) && n > 0);
    if (nums.length === 0) return;

    const rule: AtpcaBlockRule = {
      id: `atpca-master-${Date.now()}`,
      area: newAtpcaArea,
      dayOfWeek: newAtpcaDay,
      periodNumbers: nums,
      label: newAtpcaLabel.trim() || `ATPCA ${newAtpcaArea} (Master)`,
    };
    setAtpcaRules(prev => [...prev, rule]);
    setNewAtpcaLabel('');
  };

  const handleAddCustomRule = () => {
    if (!ruleTitle.trim() || !ruleDescription.trim()) return;
    const item: CustomSchoolCriteriaRule = {
      id: `master-rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: ruleTitle.trim(),
      category: ruleCategory,
      shift: ruleShift,
      discipline: ruleDiscipline.trim() || undefined,
      description: ruleDescription.trim(),
      configuredByMaster: true,
      active: true,
      createdAt: new Date().toISOString(),
      createdBy: currentUser.name,
    };
    setDraft(prev => ({
      ...prev,
      customRules: [...(prev.customRules || []), item],
    }));
    setRuleTitle('');
    setRuleDiscipline('');
    setRuleDescription('');
  };

  const handleToggleCustomRule = (id: string) => {
    setDraft(prev => ({
      ...prev,
      customRules: (prev.customRules || []).map(r =>
        r.id === id ? { ...r, active: !r.active } : r
      ),
    }));
  };

  const handleRemoveCustomRule = (id: string) => {
    setDraft(prev => ({
      ...prev,
      customRules: (prev.customRules || []).filter(r => r.id !== id),
    }));
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const masterConfiguredFields = [
        'defaultTeacherDailyLimit',
        'maxConsecutiveSameSubject',
        'maxSameSubjectPerDay',
        'preferDoubleLessonsNote',
        'preferDoubleLessonsEma',
        'enablePreBlockContinuityLock',
        'atpcaRules',
        'customRules',
      ];

      const updatedCriteria: AnnualTimetableCriteria = {
        ...draft,
        year: selectedYear,
        maxConsecutiveSameSubject: Math.max(1, draft.maxConsecutiveSameSubject || 2),
        masterConfiguredFields,
        masterConfiguredAt: nowIso,
        masterConfiguredBy: currentUser.name,
        updatedAt: nowIso,
        updatedBy: currentUser.name,
      };

      const nextWs: TimetableWorkspace = {
        ...workspace,
        schoolId: school.id,
        activeYear: selectedYear,
        atpcaRules,
        criteriaByYear: {
          ...(workspace.criteriaByYear || {}),
          [selectedYear]: updatedCriteria,
        },
        updatedAt: nowIso,
        updatedBy: currentUser.name,
      };

      storageService.saveTimetableWorkspace(nextWs, false, school.id, selectedYear);
      if (!isDemoModeActive()) {
        await firestoreService
          .saveTimetableWorkspace(nextWs, school.id, selectedYear)
          .catch(() => {});
      }

      registrarAuditoria(
        'MASTER_CRITERIOS_ESCOLA_SALVOS',
        'grade_calendario',
        `${school.id}_${selectedYear}`,
        `Master configurou critérios da grade (${selectedYear}) para ${school.name}: teto diário ${updatedCriteria.defaultTeacherDailyLimit}, máx. seguidas ${updatedCriteria.maxConsecutiveSameSubject}, ${atpcaRules.length} bloqueio(s) ATPCA e ${(updatedCriteria.customRules || []).length} critério(s) personalizado(s).`,
        { schoolId: school.id }
      );

      onSaved(
        `Critérios da grade (${selectedYear}) salvos para ${school.name} e sincronizados com a aba "3. Critérios".`
      );
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSaving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSaving, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="w-full max-w-3xl max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
        {/* Cabeçalho */}
        <div className="shrink-0 bg-slate-900 text-white px-4 py-3.5 sm:px-6 sm:py-4 flex items-center justify-between gap-3 border-b border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center shrink-0">
              <Sliders className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-white truncate">
                Critérios da Grade — {school.name}
              </h3>
              <p className="text-[11px] text-slate-300">
                Configuração Master sincronizada diretamente com a aba &quot;3. Critérios&quot; da unidade escolar
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <select
              value={selectedYear}
              onChange={e => setSelectedYear(Number(e.target.value))}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-bold text-white cursor-pointer"
            >
              <option value={2026}>Ano 2026</option>
              <option value={2027}>Ano 2027</option>
              <option value={2028}>Ano 2028</option>
            </select>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 text-xs">
          {isLoading && (
            <div className="flex items-center gap-2 text-indigo-700 bg-indigo-50 border border-indigo-200 px-3 py-2 rounded-xl font-semibold">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Sincronizando critérios salvos na nuvem para esta unidade...</span>
            </div>
          )}

          {/* Bloco 1: Regras Padrão da Unidade Escolar */}
          <div className="bg-slate-50 rounded-2xl border border-slate-200 p-4 space-y-3.5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-indigo-600" />
              <h4 className="font-black text-slate-900 uppercase tracking-wide">
                Regras Padrão de Distribuição ({selectedYear})
              </h4>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-white p-3 rounded-xl border border-slate-200">
                <label className="font-bold text-slate-700 block mb-1">
                  Máx. Aulas Diárias / Professor
                </label>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={draft.defaultTeacherDailyLimit}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      defaultTeacherDailyLimit: Math.max(1, Number(e.target.value) || 7),
                    }))
                  }
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 font-black text-sm tabular-nums"
                />
              </div>
              <div className="bg-white p-3 rounded-xl border border-slate-200">
                <label className="font-bold text-slate-700 block mb-1">
                  Máx. Aulas Seguidas (Mesma Disc.)
                </label>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={draft.maxConsecutiveSameSubject ?? 2}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      maxConsecutiveSameSubject: Math.max(1, Number(e.target.value) || 2),
                    }))
                  }
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 font-black text-sm tabular-nums"
                />
              </div>
              <div className="bg-white p-3 rounded-xl border border-slate-200">
                <label className="font-bold text-slate-700 block mb-1">
                  Máx. Mesma Disciplina / Dia
                </label>
                <input
                  type="number"
                  min={1}
                  max={6}
                  value={draft.maxSameSubjectPerDay}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      maxSameSubjectPerDay: Math.max(1, Number(e.target.value) || 2),
                    }))
                  }
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 font-black text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <label className="flex items-start gap-2 p-2.5 rounded-xl bg-white border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.preferDoubleLessonsNote}
                  onChange={e =>
                    setDraft(prev => ({ ...prev, preferDoubleLessonsNote: e.target.checked }))
                  }
                  className="mt-0.5 rounded text-indigo-600"
                />
                <span className="font-semibold text-slate-800">
                  Priorizar aulas geminadas (Equipamentos)
                </span>
              </label>

              <label className="flex items-start gap-2 p-2.5 rounded-xl bg-white border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.preferDoubleLessonsEma}
                  onChange={e =>
                    setDraft(prev => ({ ...prev, preferDoubleLessonsEma: e.target.checked }))
                  }
                  className="mt-0.5 rounded text-indigo-600"
                />
                <span className="font-semibold text-slate-800">
                  Priorizar dobradinhas (Simultaneidade)
                </span>
              </label>

              <label className="flex items-start gap-2 p-2.5 rounded-xl bg-white border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.enablePreBlockContinuityLock}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      enablePreBlockContinuityLock: e.target.checked,
                    }))
                  }
                  className="mt-0.5 rounded text-indigo-600"
                />
                <span className="font-semibold text-slate-800">
                  Trava pré-ATPCA / Multiplica
                </span>
              </label>
            </div>
          </div>

          {/* Bloco 2: Bloqueios de ATPCA por Área */}
          <div className="bg-slate-50 rounded-2xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-black text-slate-900 uppercase tracking-wide flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-rose-600" />
                <span>Bloqueios de ATPCA por Área ({atpcaRules.length})</span>
              </h4>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <select
                value={newAtpcaArea}
                onChange={e => setNewAtpcaArea(e.target.value)}
                className="px-2.5 py-2 rounded-lg border border-slate-300 bg-white font-bold"
              >
                {DEFAULT_AREA_OPTIONS.map(a => (
                  <option key={a.code} value={a.code}>
                    {a.code}
                  </option>
                ))}
              </select>
              <select
                value={newAtpcaDay}
                onChange={e => setNewAtpcaDay(Number(e.target.value))}
                className="px-2.5 py-2 rounded-lg border border-slate-300 bg-white font-semibold"
              >
                {WEEKDAYS.map(w => (
                  <option key={w.id} value={w.id}>
                    {w.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={newAtpcaPeriods}
                onChange={e => setNewAtpcaPeriods(e.target.value)}
                placeholder="Aulas (ex: 1, 2)"
                className="px-2.5 py-2 rounded-lg border border-slate-300 bg-white"
              />
              <button
                type="button"
                onClick={handleAddAtpca}
                className="px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar ATPCA</span>
              </button>
            </div>

            {atpcaRules.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {atpcaRules.map(rule => (
                  <span
                    key={rule.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-rose-900 font-bold"
                  >
                    <span>
                      {rule.area} • {WEEKDAYS.find(w => w.id === rule.dayOfWeek)?.short} (Aulas{' '}
                      {rule.periodNumbers.join(', ')})
                    </span>
                    <button
                      type="button"
                      onClick={() => setAtpcaRules(prev => prev.filter(r => r.id !== rule.id))}
                      className="text-rose-400 hover:text-rose-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Bloco 3: Critérios Personalizados da Unidade Escolar */}
          <div className="bg-indigo-50/50 rounded-2xl border border-indigo-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-black text-indigo-950 uppercase tracking-wide flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                <span>
                  Critérios Personalizados da Escola ({(draft.customRules || []).length})
                </span>
              </h4>
            </div>

            <div className="bg-white rounded-xl border border-indigo-200/80 p-3 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={ruleTitle}
                  onChange={e => setRuleTitle(e.target.value)}
                  placeholder="Título (ex: Quadra Poliesportiva Manhã)"
                  className="px-3 py-2 rounded-lg border border-slate-200 font-semibold"
                />
                <select
                  value={ruleCategory}
                  onChange={e =>
                    setRuleCategory(e.target.value as CustomSchoolCriteriaRule['category'])
                  }
                  className="px-3 py-2 rounded-lg border border-slate-200 bg-white font-semibold"
                >
                  {CUSTOM_RULE_CATEGORIES.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <select
                  value={ruleShift}
                  onChange={e =>
                    setRuleShift(
                      e.target.value as NonNullable<CustomSchoolCriteriaRule['shift']>
                    )
                  }
                  className="px-3 py-2 rounded-lg border border-slate-200 bg-white font-semibold"
                >
                  {SHIFT_OPTIONS.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  list="master-criteria-disciplines"
                  value={ruleDiscipline}
                  onChange={e => setRuleDiscipline(e.target.value)}
                  placeholder="Componente (opcional, ex: Educação Física)"
                  className="px-3 py-2 rounded-lg border border-slate-200"
                />
                <datalist id="master-criteria-disciplines">
                  {catalogDisciplines.map(d => (
                    <option key={d} value={d} />
                  ))}
                </datalist>
                <input
                  type="text"
                  value={ruleDescription}
                  onChange={e => setRuleDescription(e.target.value)}
                  placeholder="Descrição operacional da regra (ex: Máx. 1 turma na quadra por horário)"
                  className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-200"
                />
              </div>
              <button
                type="button"
                disabled={!ruleTitle.trim() || !ruleDescription.trim()}
                onClick={handleAddCustomRule}
                className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar Critério Personalizado</span>
              </button>
            </div>

            {(draft.customRules || []).length === 0 ? (
              <p className="text-slate-500 italic">
                Nenhum critério personalizado cadastrado ainda para esta unidade escolar.
              </p>
            ) : (
              <div className="space-y-2">
                {(draft.customRules || []).map(rule => (
                  <div
                    key={rule.id}
                    className={`p-3 rounded-xl border bg-white flex items-start justify-between gap-3 ${
                      rule.active ? 'border-indigo-200' : 'border-slate-200 opacity-60'
                    }`}
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-black text-slate-900">{rule.title}</span>
                        {rule.configuredByMaster && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-black uppercase">
                            Master
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-bold">
                          {CUSTOM_RULE_CATEGORIES.find(c => c.id === rule.category)?.label ||
                            rule.category}
                        </span>
                        {rule.shift && rule.shift !== 'todos' && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                            {SHIFT_OPTIONS.find(s => s.id === rule.shift)?.label || rule.shift}
                          </span>
                        )}
                        {rule.discipline && (
                          <span className="px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-bold">
                            {rule.discipline}
                          </span>
                        )}
                      </div>
                      <p className="text-slate-600">{rule.description}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleToggleCustomRule(rule.id)}
                        className={`px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer border ${
                          rule.active
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-slate-100 border-slate-200 text-slate-500'
                        }`}
                      >
                        {rule.active ? 'Ativa' : 'Inativa'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveCustomRule(rule.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        title="Remover critério"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Rodapé */}
        <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={handleSave}
            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            <Save className="w-4 h-4" />
            <span>{isSaving ? 'Salvando...' : `Salvar Critérios (${selectedYear})`}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
