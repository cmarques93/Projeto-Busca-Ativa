import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Sliders,
  Plus,
  Trash2,
  Save,
  RotateCcw,
  ShieldCheck,
  Laptop,
  Layers,
  Users,
  BookOpen,
  Link2,
  Ban,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import {
  AnnualTimetableCriteria,
  CustomSchoolCriteriaRule,
  ExclusiveGroupCriteria,
  SchoolClass,
  SimultaneityRuleMode,
  TimetableWorkspace,
} from '../types';
import {
  createDefaultAnnualCriteria,
  getMatrixDisciplinesWithWeeklyStats,
  groupClassesByGradeSeries,
  normalizeDisciplineKey,
  normalizeText,
} from '../utils/timetableEngine';
import {
  ActiveNotebookInventorySummary,
  getActiveNotebookInventorySync,
  summarizeNotebookInventory,
} from '../utils/equipmentInventoryUtils';
import { carregarTabletsSeguro } from '../lib/sheetsSyncService';
import { storageService } from '../data/storageService';
import { matchesAcademicYear } from '../lib/academicYearState';
import { InfoTooltip } from './InfoTooltip';

interface TimetableCriteriaTabProps {
  workspace: TimetableWorkspace;
  criteria: AnnualTimetableCriteria;
  classes: SchoolClass[];
  canEdit: boolean;
  yearSelectorSlot?: React.ReactNode;
  onChangeYear: (year: number) => void;
  onCreateYear: (year: number) => void;
  onSaveCriteria: (updated: AnnualTimetableCriteria) => void;
  onOpenMatrixTab?: () => void;
}

export const TimetableCriteriaTab: React.FC<TimetableCriteriaTabProps> = ({
  workspace,
  criteria,
  classes,
  canEdit,
  yearSelectorSlot,
  onChangeYear,
  onCreateYear,
  onSaveCriteria,
  onOpenMatrixTab,
}) => {
  const effectiveSchoolId = workspace.schoolId || storageService.getActiveSchoolId();
  const [draft, setDraft] = useState<AnnualTimetableCriteria>({
    ...criteria,
    khanThirdCartWhenEduProfFree: false,
  });
  const [newYearInput, setNewYearInput] = useState<string>(
    String((workspace.activeYear || new Date().getFullYear()) + 1)
  );

  // Inventário real de Notebooks / Chromebooks (status "Em uso") do Gerenciador Central → Equipamentos
  const [notebookInventory, setNotebookInventory] = useState<ActiveNotebookInventorySummary>(() =>
    getActiveNotebookInventorySync(effectiveSchoolId, criteria.year)
  );
  const [isSyncingInventory, setIsSyncingInventory] = useState(false);
  const lastAutoSyncedStockRef = useRef<string>('');

  // Formulário de Grupos de Simultaneidade (Exclusividade ou Acontecer Juntas)
  const [newGroupMode, setNewGroupMode] = useState<SimultaneityRuleMode>('exclusive');
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupSelectedDiscs, setNewGroupSelectedDiscs] = useState<string[]>([]);
  const [newGroupMax, setNewGroupMax] = useState(1);
  const [newGroupSeries, setNewGroupSeries] = useState<string[]>([]);

  // Novo critério personalizado local da unidade escolar
  const [customTitle, setCustomTitle] = useState('');
  const [customCategory, setCustomCategory] =
    useState<CustomSchoolCriteriaRule['category']>('espaco_fisico');
  const [customShift, setCustomShift] =
    useState<NonNullable<CustomSchoolCriteriaRule['shift']>>('todos');
  const [customDiscipline, setCustomDiscipline] = useState('');
  const [customDescription, setCustomDescription] = useState('');

  useEffect(() => {
    setDraft({
      ...criteria,
      khanThirdCartWhenEduProfFree: false,
    });
  }, [criteria]);

  // Carrega automaticamente a quantidade real de Notebooks/Chromebooks ativos ("Em uso") do Gerenciador Central
  useEffect(() => {
    let cancelled = false;
    const syncLocal = () => {
      const summary = getActiveNotebookInventorySync(effectiveSchoolId, draft.year);
      if (!cancelled) setNotebookInventory(summary);
    };
    syncLocal();

    setIsSyncingInventory(true);
    carregarTabletsSeguro(classes, false, draft.year)
      .then(res => {
        if (cancelled) return;
        const summary = summarizeNotebookInventory(res?.data?.equipamentos || []);
        setNotebookInventory(summary);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsSyncingInventory(false);
      });

    const onSyncEvent = () => syncLocal();
    window.addEventListener('sigaescola-data-synced', onSyncEvent);
    return () => {
      cancelled = true;
      window.removeEventListener('sigaescola-data-synced', onSyncEvent);
    };
  }, [effectiveSchoolId, draft.year, classes]);

  // Sincroniza automaticamente o limite operacional com o estoque real ativo de Notebooks/Chromebooks
  useEffect(() => {
    if (notebookInventory.totalActive <= 0) return;
    const syncKey = `${effectiveSchoolId}|${draft.year}|${notebookInventory.totalActive}`;
    if (lastAutoSyncedStockRef.current === syncKey) return;
    lastAutoSyncedStockRef.current = syncKey;
    setDraft(prev => {
      if (prev.maxCartsSimultaneous === notebookInventory.totalActive) return prev;
      // Atualiza automaticamente quando o limite salvo excede o estoque real ou ainda está no valor padrão inicial
      if (
        prev.maxCartsSimultaneous > notebookInventory.totalActive ||
        prev.maxCartsSimultaneous === 2 ||
        !prev.updatedAt
      ) {
        return {
          ...prev,
          maxCartsSimultaneous: notebookInventory.totalActive,
          khanThirdCartWhenEduProfFree: false,
        };
      }
      return prev;
    });
  }, [effectiveSchoolId, draft.year, notebookInventory.totalActive]);

  const masterFieldsSet = useMemo(
    () => new Set(draft.masterConfiguredFields || []),
    [draft.masterConfiguredFields]
  );

  const renderMasterBadge = (fieldKey: string) =>
    masterFieldsSet.has(fieldKey) ? (
      <span
        className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200 text-[9px] font-black uppercase ml-1.5"
        title={
          draft.masterConfiguredBy
            ? `Configurado pelo Master (${draft.masterConfiguredBy})`
            : 'Configurado pelo Master Global'
        }
      >
        Master
      </span>
    ) : null;

  const handleAddLocalCustomRule = () => {
    if (!canEdit || !customTitle.trim() || !customDescription.trim()) return;
    const rule: CustomSchoolCriteriaRule = {
      id: `local-rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: customTitle.trim(),
      category: customCategory,
      shift: customShift,
      discipline: customDiscipline.trim() || undefined,
      description: customDescription.trim(),
      configuredByMaster: false,
      active: true,
      createdAt: new Date().toISOString(),
    };
    setDraft(prev => ({
      ...prev,
      customRules: [...(prev.customRules || []), rule],
    }));
    setCustomTitle('');
    setCustomDiscipline('');
    setCustomDescription('');
  };

  const handleToggleCustomRule = (id: string) => {
    if (!canEdit) return;
    setDraft(prev => ({
      ...prev,
      customRules: (prev.customRules || []).map(r =>
        r.id === id ? { ...r, active: !r.active } : r
      ),
    }));
  };

  const handleDeleteCustomRule = (id: string) => {
    if (!canEdit) return;
    setDraft(prev => ({
      ...prev,
      customRules: (prev.customRules || []).filter(r => r.id !== id),
    }));
  };

  const availableYears = useMemo(
    () =>
      Object.keys(workspace.criteriaByYear || {})
        .map(Number)
        .filter(n => !Number.isNaN(n))
        .sort((a, b) => b - a),
    [workspace.criteriaByYear]
  );

  // Disciplinas puxadas EXCLUSIVAMENTE da Matriz Curricular do ano letivo ativo (com carga semanal real)
  const matrixDisciplineStats = useMemo(
    () => getMatrixDisciplinesWithWeeklyStats(workspace, draft.year),
    [workspace, draft.year]
  );

  // Turmas estritamente do ano letivo ativo para filtro de Anos/Séries
  const activeYearClasses = useMemo(
    () => (classes || []).filter(c => matchesAcademicYear(c.anoLetivo, draft.year)),
    [classes, draft.year]
  );

  // Anos/Séries detectados a partir das turmas cadastradas no ano letivo ativo
  const schoolGradeSeries = useMemo(
    () => groupClassesByGradeSeries(activeYearClasses),
    [activeYearClasses]
  );

  // Helpers para checkboxes de listas (normalização case-insensitive / sem acento)
  const isTermSelected = (list: string[] | undefined, value: string): boolean => {
    const targetNorm = normalizeText(value);
    return (list || []).some(item => normalizeText(item) === targetNorm);
  };

  const getWeeklyNotebookLimitForStat = (disc: string, maxWeeklyLessons: number): number => {
    const targetKey = normalizeDisciplineKey(disc);
    const limits = draft.noteDisciplineWeeklyLimits || {};
    let configured = limits[targetKey];
    if (configured === undefined) {
      for (const [k, v] of Object.entries(limits)) {
        if (normalizeDisciplineKey(k) === targetKey) {
          configured = v;
          break;
        }
      }
    }
    if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 1) {
      return Math.min(maxWeeklyLessons, Math.max(1, Math.round(configured)));
    }
    return maxWeeklyLessons;
  };

  const toggleNotebookDiscipline = (disc: string, maxWeeklyLessons: number) => {
    if (!canEdit) return;
    const clean = disc.trim();
    const targetNorm = normalizeText(clean);
    const discKey = normalizeDisciplineKey(clean);
    setDraft(prev => {
      const currentNote = prev.noteDisciplines || [];
      const exists = currentNote.some(d => normalizeText(d) === targetNorm);
      const nextNote = exists
        ? currentNote.filter(d => normalizeText(d) !== targetNorm)
        : [...currentNote, clean.toUpperCase()];

      // Mantém platformKeywords sincronizado com disciplinas que usam notebook
      const currentPlat = prev.platformKeywords || [];
      const nextPlat = exists
        ? currentPlat.filter(k => normalizeText(k) !== targetNorm)
        : currentPlat.some(k => normalizeText(k) === targetNorm)
        ? currentPlat
        : [...currentPlat, clean.toUpperCase()];

      // Atualiza o mapa de limite semanal parcial de aulas com notebook
      const nextLimits: Record<string, number> = { ...(prev.noteDisciplineWeeklyLimits || {}) };
      for (const k of Object.keys(nextLimits)) {
        if (normalizeDisciplineKey(k) === discKey) {
          delete nextLimits[k];
        }
      }
      if (!exists) {
        nextLimits[discKey] = Math.max(1, maxWeeklyLessons);
      }

      return {
        ...prev,
        noteDisciplines: nextNote,
        platformKeywords: nextPlat,
        noteDisciplineWeeklyLimits: nextLimits,
      };
    });
  };

  const handleChangeNotebookWeeklyLimit = (
    disc: string,
    nextLessons: number,
    maxWeeklyLessons: number
  ) => {
    if (!canEdit) return;
    const discKey = normalizeDisciplineKey(disc);
    const clamped = Math.min(Math.max(1, maxWeeklyLessons), Math.max(1, Math.round(nextLessons)));
    setDraft(prev => {
      const nextLimits: Record<string, number> = { ...(prev.noteDisciplineWeeklyLimits || {}) };
      for (const k of Object.keys(nextLimits)) {
        if (normalizeDisciplineKey(k) === discKey && k !== discKey) {
          delete nextLimits[k];
        }
      }
      nextLimits[discKey] = clamped;
      return {
        ...prev,
        noteDisciplineWeeklyLimits: nextLimits,
      };
    });
  };

  const toggleNewGroupDiscipline = (disc: string) => {
    const norm = normalizeText(disc);
    setNewGroupSelectedDiscs(prev =>
      prev.some(d => normalizeText(d) === norm)
        ? prev.filter(d => normalizeText(d) !== norm)
        : [...prev, disc]
    );
  };

  const toggleNewGroupSeries = (series: string) => {
    const norm = normalizeText(series);
    setNewGroupSeries(prev =>
      prev.some(s => normalizeText(s) === norm)
        ? prev.filter(s => normalizeText(s) !== norm)
        : [...prev, series]
    );
  };

  const handleAddSimultaneityGroup = () => {
    const disciplines = [...newGroupSelectedDiscs];
    if (disciplines.length === 0) return;

    const autoName =
      newGroupName.trim() ||
      (newGroupMode === 'together'
        ? `Aulas Conjuntas — ${disciplines.join(', ')}`
        : `Exclusividade — ${disciplines.join(', ')}`);

    const grp: ExclusiveGroupCriteria = {
      id: `grp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: autoName,
      keyword: disciplines[0].toUpperCase(),
      disciplines,
      mode: newGroupMode,
      maxSimultaneous:
        newGroupMode === 'together' ? 99 : Math.max(1, Number(newGroupMax) || 1),
      targetGradeSeries:
        newGroupMode === 'together' && newGroupSeries.length > 0
          ? [...newGroupSeries]
          : undefined,
      colorHex: newGroupMode === 'together' ? '#0284c7' : '#059669',
    };

    setDraft(prev => ({
      ...prev,
      exclusiveGroups: [...(prev.exclusiveGroups || []), grp],
    }));

    setNewGroupName('');
    setNewGroupSelectedDiscs([]);
    setNewGroupMax(1);
    setNewGroupSeries([]);
  };

  const handleRemoveSimultaneityGroup = (id: string) => {
    setDraft(prev => ({
      ...prev,
      exclusiveGroups: (prev.exclusiveGroups || []).filter(g => g.id !== id),
    }));
  };

  const selectedMatrixNotebookCount = useMemo(
    () =>
      matrixDisciplineStats.filter(stat => isTermSelected(draft.noteDisciplines, stat.discipline))
        .length,
    [matrixDisciplineStats, draft.noteDisciplines]
  );

  const handleSaveNormalizedCriteria = () => {
    // Mantém apenas disciplinas da matriz atual em noteDisciplines quando houver matriz cadastrada,
    // garantindo khanThirdCartWhenEduProfFree sempre desativado e teto respeitando estoque real
    const maxCap =
      notebookInventory.totalActive > 0
        ? Math.min(Math.max(1, draft.maxCartsSimultaneous || 1), notebookInventory.totalActive)
        : Math.max(1, draft.maxCartsSimultaneous || 1);
    onSaveCriteria({
      ...draft,
      maxCartsSimultaneous: maxCap,
      khanThirdCartWhenEduProfFree: false,
    });
  };

  return (
    <div className="space-y-5">
      {/* Cabeçalho e Seletor de Ano Letivo / Legislação */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
              <Sliders className="w-5 h-5 text-indigo-600" />
              <span>Critérios Anuais de Distribuição de Aulas ({draft.year})</span>
            </h3>
            <InfoTooltip
              title={`Critérios Anuais (${draft.year})`}
              content="Configure as regras de distribuição conforme a realidade e legislação da escola para cada ano letivo: limites diários, carrinhos de notebooks, simultaneidade (exclusivas ou conjuntas) e horários fixos."
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {yearSelectorSlot ? (
              yearSelectorSlot
            ) : (
              <select
                value={workspace.activeYear}
                onChange={e => onChangeYear(Number(e.target.value))}
                className="px-3 py-2 text-xs font-bold border border-slate-300 rounded-lg bg-slate-50 text-slate-800 cursor-pointer"
              >
                {availableYears.map(y => (
                  <option key={y} value={y}>
                    Critérios {y}
                  </option>
                ))}
              </select>
            )}

            {canEdit && (
              <>
                <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg p-1">
                  <input
                    type="number"
                    min={2024}
                    max={2035}
                    value={newYearInput}
                    onChange={e => setNewYearInput(e.target.value)}
                    className="w-16 text-xs font-bold px-2 py-1 bg-white border border-slate-200 rounded text-center tabular-nums"
                    title="Novo ano letivo"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const y = Number(newYearInput);
                      if (y >= 2024 && y <= 2035) onCreateYear(y);
                    }}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-bold rounded flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Novo Ano</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...createDefaultAnnualCriteria(draft.year),
                      maxCartsSimultaneous:
                        notebookInventory.totalActive > 0 ? notebookInventory.totalActive : 2,
                      khanThirdCartWhenEduProfFree: false,
                    })
                  }
                  className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  title="Restaurar critérios padrão para este ano"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restaurar Padrão</span>
                </button>

                <button
                  type="button"
                  onClick={handleSaveNormalizedCriteria}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg shadow-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Save className="w-4 h-4" />
                  <span>Salvar Critérios {draft.year}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Referência Legal & Observações */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="text-[11px] font-bold text-slate-600 uppercase block mb-1">
              Legislação / Resolução de Referência ({draft.year})
            </label>
            <input
              type="text"
              disabled={!canEdit}
              value={draft.legislationRef}
              onChange={e =>
                setDraft(prev => ({ ...prev, legislationRef: e.target.value }))
              }
              placeholder="Ex: Resolução SEDUC nº XX/2026 - Matriz Curricular"
              className="w-full px-3 py-2 text-xs font-semibold border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold text-slate-600 uppercase block mb-1">
              Observações Normativas do Ano Letivo
            </label>
            <input
              type="text"
              disabled={!canEdit}
              value={draft.notes || ''}
              onChange={e => setDraft(prev => ({ ...prev, notes: e.target.value }))}
              placeholder="Anotações sobre mudanças de carga horária ou novas regras do ano..."
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>

        {draft.masterConfiguredAt && (
          <div className="px-3.5 py-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-950 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>
                Critérios base definidos pelo <strong>Painel Master</strong>
                {draft.masterConfiguredBy ? ` (${draft.masterConfiguredBy})` : ''}. Os itens com selo{' '}
                <span className="px-1.5 py-0.5 rounded bg-indigo-100 border border-indigo-200 text-indigo-800 text-[10px] font-black uppercase">
                  Master
                </span>{' '}
                podem ser ajustados operacionalmente pela Direção/Admin local.
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Regras Numéricas & Grupos de Simultaneidade + Checkboxes de Disciplinas */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* COLUNA ESQUERDA: Limites Operacionais & Disciplinas com Notebook */}
        <div className="space-y-5">
          {/* Card 1: Limites Operacionais, Carrinhos e Logística AOE (sem termo NOTE) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Laptop className="w-4 h-4 text-teal-600" />
              <span>Limites Operacionais, Carrinhos e Logística AOE</span>
            </h4>

            {/* Estoque Real Automático de Notebooks / Chromebooks (Gerenciador Central → Equipamentos) */}
            <div
              className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                notebookInventory.totalActive > 0
                  ? 'bg-teal-50/70 border-teal-200 text-teal-950'
                  : 'bg-amber-50/80 border-amber-200 text-amber-950'
              }`}
            >
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-1.5 font-black">
                  <Laptop className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                  <span>
                    Inventário Real (Gerenciador Central → Equipamentos):{' '}
                    <strong className="tabular-nums">{notebookInventory.totalActive}</strong>{' '}
                    {notebookInventory.totalActive === 1 ? 'unidade ativa' : 'unidades ativas'} (Em uso)
                  </span>
                </div>
                <p className="text-[11px] opacity-85">
                  {notebookInventory.totalActive > 0 ? (
                    <>
                      {notebookInventory.byType
                        .filter(t => t.active > 0)
                        .map(t => `${t.tipo}: ${t.active}`)
                        .join(' · ')}
                      {notebookInventory.inRepairCount > 0 || notebookInventory.brokenCount > 0
                        ? ` (${notebookInventory.inRepairCount} em reparo, ${notebookInventory.brokenCount} avariado(s))`
                        : ''}
                    </>
                  ) : (
                    'Nenhum Notebook ou Chromebook com status "Em uso" encontrado no inventário central.'
                  )}
                </p>
              </div>
              {isSyncingInventory && (
                <RefreshCw className="w-3.5 h-3.5 text-teal-600 animate-spin shrink-0" />
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                <div className="flex items-center justify-between gap-1">
                  <label className="text-[11px] font-bold text-slate-700 block">
                    Máx. Uso Simultâneo de Notebooks / Chromebooks
                  </label>
                  {canEdit &&
                    notebookInventory.totalActive > 0 &&
                    draft.maxCartsSimultaneous !== notebookInventory.totalActive && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraft(prev => ({
                            ...prev,
                            maxCartsSimultaneous: notebookInventory.totalActive,
                          }))
                        }
                        className="text-[10px] font-bold text-teal-700 hover:underline cursor-pointer shrink-0"
                      >
                        Usar {notebookInventory.totalActive}
                      </button>
                    )}
                </div>
                <p className="text-[10px] text-slate-500 mb-1.5">
                  {notebookInventory.totalActive > 0
                    ? `Limitado automaticamente ao estoque real ativo (máx. ${notebookInventory.totalActive} Em uso)`
                    : 'Quantas turmas podem usar Notebooks/Chromebooks na mesma aula'}
                </p>
                <input
                  type="number"
                  min={1}
                  max={notebookInventory.totalActive > 0 ? notebookInventory.totalActive : 20}
                  disabled={!canEdit}
                  value={draft.maxCartsSimultaneous}
                  onChange={e => {
                    const raw = Math.max(1, Number(e.target.value) || 1);
                    const capped =
                      notebookInventory.totalActive > 0
                        ? Math.min(raw, notebookInventory.totalActive)
                        : raw;
                    setDraft(prev => ({
                      ...prev,
                      maxCartsSimultaneous: capped,
                    }));
                  }}
                  className="w-full px-3 py-1.5 text-sm font-black border border-slate-300 rounded-lg bg-white tabular-nums"
                />
              </div>

              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                <label className="text-[11px] font-bold text-slate-700 flex items-center flex-wrap">
                  <span>Máx. Aulas da Mesma Disciplina/Dia</span>
                  {renderMasterBadge('maxSameSubjectPerDay')}
                </label>
                <p className="text-[10px] text-slate-500 mb-1.5">
                  Limite diário por turma na grade curricular (padrão: 2)
                </p>
                <input
                  type="number"
                  min={1}
                  max={6}
                  disabled={!canEdit}
                  value={draft.maxSameSubjectPerDay}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      maxSameSubjectPerDay: Math.max(1, Number(e.target.value) || 2),
                    }))
                  }
                  className="w-full px-3 py-1.5 text-sm font-black border border-slate-300 rounded-lg bg-white tabular-nums"
                />
              </div>

              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                <label className="text-[11px] font-bold text-slate-700 flex items-center flex-wrap">
                  <span>Máx. Aulas Seguidas (Mesma Disc.)</span>
                  {renderMasterBadge('maxConsecutiveSameSubject')}
                </label>
                <p className="text-[10px] text-slate-500 mb-1.5">
                  Limite de aulas consecutivas da mesma disciplina (padrão: 2)
                </p>
                <input
                  type="number"
                  min={1}
                  max={6}
                  disabled={!canEdit}
                  value={draft.maxConsecutiveSameSubject ?? 2}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      maxConsecutiveSameSubject: Math.max(1, Number(e.target.value) || 2),
                    }))
                  }
                  className="w-full px-3 py-1.5 text-sm font-black border border-slate-300 rounded-lg bg-white tabular-nums"
                />
              </div>

              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                <label className="text-[11px] font-bold text-slate-700 flex items-center flex-wrap">
                  <span>Limite Padrão de Aulas/Dia por Professor</span>
                  {renderMasterBadge('defaultTeacherDailyLimit')}
                </label>
                <p className="text-[10px] text-slate-500 mb-1.5">
                  Teto diário docente padrão na escola (padrão: 7)
                </p>
                <input
                  type="number"
                  min={1}
                  max={12}
                  disabled={!canEdit}
                  value={draft.defaultTeacherDailyLimit}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      defaultTeacherDailyLimit: Math.max(1, Number(e.target.value) || 7),
                    }))
                  }
                  className="w-full px-3 py-1.5 text-sm font-black border border-slate-300 rounded-lg bg-white tabular-nums"
                />
              </div>

              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 sm:col-span-2">
                <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1">
                  <Users className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Agentes AOE no Corredor</span>
                </label>
                <p className="text-[10px] text-slate-500 mb-1.5">
                  Quantidade de agentes para o Roteiro Dinâmico AOE (padrão: 2)
                </p>
                <input
                  type="number"
                  min={1}
                  max={10}
                  disabled={!canEdit}
                  value={draft.availableAoeAgents}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      availableAoeAgents: Math.max(1, Number(e.target.value) || 2),
                    }))
                  }
                  className="w-full sm:w-40 px-3 py-1.5 text-sm font-black border border-slate-300 rounded-lg bg-white tabular-nums"
                />
              </div>
            </div>

            {/* Toggles de Regras do Algoritmo */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-indigo-50/60 border border-indigo-200 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={draft.preferDoubleLessonsNote}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      preferDoubleLessonsNote: e.target.checked,
                    }))
                  }
                  className="mt-0.5 rounded text-indigo-600"
                />
                <div className="text-xs">
                  <strong className="text-indigo-950 flex items-center flex-wrap">
                    <span>Priorizar Aulas Geminadas (Uso de Notebooks / Equipamentos)</span>
                    {renderMasterBadge('preferDoubleLessonsNote')}
                  </strong>
                  <span className="text-[11px] text-indigo-800">
                    Aloca 2 aulas consecutivas no mesmo dia para disciplinas marcadas com uso de notebooks/carrinhos sempre que possível.
                  </span>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-200 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={draft.preferDoubleLessonsEma}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      preferDoubleLessonsEma: e.target.checked,
                    }))
                  }
                  className="mt-0.5 rounded text-emerald-600"
                />
                <div className="text-xs">
                  <strong className="text-emerald-950 flex items-center flex-wrap">
                    <span>Priorizar Aulas Geminadas (Grupos de Simultaneidade)</span>
                    {renderMasterBadge('preferDoubleLessonsEma')}
                  </strong>
                  <span className="text-[11px] text-emerald-800">
                    Aloca blocos geminados para disciplinas cadastradas nos grupos de simultaneidade exclusiva ou conjunta.
                  </span>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-amber-50/60 border border-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={draft.enablePreBlockContinuityLock}
                  onChange={e =>
                    setDraft(prev => ({
                      ...prev,
                      enablePreBlockContinuityLock: e.target.checked,
                    }))
                  }
                  className="mt-0.5 rounded text-amber-600"
                />
                <div className="text-xs">
                  <strong className="text-amber-950 flex items-center flex-wrap">
                    <span>Trava de Continuidade (Pré-Multiplica / ATPCA)</span>
                    {renderMasterBadge('enablePreBlockContinuityLock')}
                  </strong>
                  <span className="text-[11px] text-amber-800">
                    Evita alocar 1 aula isolada imediatamente antes de um horário de Multiplica ou ATPCA do professor.
                  </span>
                </div>
              </label>

            </div>
          </div>

          {/* Card 2: Disciplinas que usam Notebook (exclusivamente da Matriz Curricular do ano ativo, com seletor parcial de aulas) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <Laptop className="w-4 h-4 text-teal-600" />
                  <span>Disciplinas que usam Notebooks / Chromebooks</span>
                </h4>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Selecione exclusivamente disciplinas da Matriz Curricular ({draft.year}) e defina quantas aulas semanais exigem Notebook/Chromebook.
                </p>
              </div>
              <span className="text-[11px] font-black text-teal-700 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-md tabular-nums shrink-0">
                {selectedMatrixNotebookCount} marcada(s)
              </span>
            </div>

            {matrixDisciplineStats.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 text-center space-y-2">
                <p className="text-xs text-slate-600 font-medium">
                  Nenhuma disciplina cadastrada na Matriz Curricular de {draft.year}.
                </p>
                {onOpenMatrixTab && (
                  <button
                    type="button"
                    onClick={onOpenMatrixTab}
                    className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Ir para 1. Matriz</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {matrixDisciplineStats.map(stat => {
                  const checked = isTermSelected(draft.noteDisciplines, stat.discipline);
                  const chosenWeeklyLimit = getWeeklyNotebookLimitForStat(
                    stat.discipline,
                    stat.maxWeeklyLessons
                  );
                  const lessonRange = Array.from(
                    { length: Math.max(1, stat.maxWeeklyLessons) },
                    (_, idx) => idx + 1
                  );

                  return (
                    <div
                      key={stat.normalizedKey}
                      className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs transition-colors ${
                        checked
                          ? 'bg-teal-50 border-teal-300 text-teal-950'
                          : 'bg-slate-50/70 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <label
                        className={`flex items-center gap-2 min-w-0 flex-1 font-semibold ${
                          canEdit ? 'cursor-pointer' : 'opacity-75'
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={!canEdit}
                          checked={checked}
                          onChange={() =>
                            toggleNotebookDiscipline(stat.discipline, stat.maxWeeklyLessons)
                          }
                          className="rounded text-teal-600 shrink-0"
                        />
                        <span className="truncate">{stat.discipline}</span>
                        <span className="text-[10px] font-bold text-slate-400 tabular-nums shrink-0">
                          ({stat.maxWeeklyLessons} aula{stat.maxWeeklyLessons > 1 ? 's' : ''}/sem)
                        </span>
                      </label>

                      {checked && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[10px] font-bold text-teal-800 whitespace-nowrap">
                            Com notebook:
                          </span>
                          <select
                            disabled={!canEdit}
                            value={chosenWeeklyLimit}
                            onChange={e =>
                              handleChangeNotebookWeeklyLimit(
                                stat.discipline,
                                Number(e.target.value),
                                stat.maxWeeklyLessons
                              )
                            }
                            aria-label={`Aulas com notebook para ${stat.discipline}`}
                            className="px-2 py-1 rounded-lg border border-teal-300 bg-white text-teal-950 text-[11px] font-black tabular-nums cursor-pointer"
                          >
                            {lessonRange.map(n => (
                              <option key={n} value={n}>
                                {n} de {stat.maxWeeklyLessons} aula{n > 1 ? 's' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* COLUNA DIREITA: Grupos de Simultaneidade (Exclusividade e Acontecer Juntas) + Termos Fixos */}
        <div className="space-y-5">
          {/* Card 3: Grupos de Simultaneidade (Exclusividade & Acontecer Juntas) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div>
              <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                <Layers className="w-4 h-4 text-emerald-600" />
                <span>Grupos de Simultaneidade</span>
              </h4>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Cadastre regras de <strong>Exclusividade</strong> (máximo de turmas no mesmo horário, ex.: laboratório ou quadra) e regras de <strong>Acontecer Juntas</strong> (disciplinas que devem ocorrer no mesmo horário em turmas diferentes por terem mais de um professor).
              </p>
            </div>

            {/* Lista de Grupos Cadastrados */}
            {(draft.exclusiveGroups || []).length === 0 ? (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500 text-center">
                Nenhum grupo de simultaneidade cadastrado para {draft.year}.
              </div>
            ) : (
              <div className="space-y-2">
                {(draft.exclusiveGroups || []).map(grp => {
                  const isTogether = grp.mode === 'together';
                  const discList =
                    grp.disciplines && grp.disciplines.length > 0
                      ? grp.disciplines
                      : [grp.keyword];
                  return (
                    <div
                      key={grp.id}
                      className="flex items-start justify-between gap-2 p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${
                              isTogether
                                ? 'bg-sky-100 text-sky-900 border border-sky-200'
                                : 'bg-emerald-100 text-emerald-900 border border-emerald-200'
                            }`}
                          >
                            {isTogether ? (
                              <>
                                <Link2 className="w-3 h-3" />
                                <span>Acontecer Juntas</span>
                              </>
                            ) : (
                              <>
                                <Ban className="w-3 h-3" />
                                <span>Exclusividade (Máx. {grp.maxSimultaneous})</span>
                              </>
                            )}
                          </span>
                          <strong className="text-slate-900 truncate">{grp.name}</strong>
                        </div>
                        <div className="text-[11px] text-slate-600">
                          Disciplinas:{' '}
                          <strong className="text-slate-800">{discList.join(', ')}</strong>
                        </div>
                        {isTogether && grp.targetGradeSeries && grp.targetGradeSeries.length > 0 && (
                          <div className="text-[10px] text-sky-800 font-semibold">
                            Séries vinculadas: {grp.targetGradeSeries.join(', ')}
                          </div>
                        )}
                      </div>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => handleRemoveSimultaneityGroup(grp.id)}
                          className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer shrink-0"
                          title="Remover regra"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Formulário para cadastrar novo grupo */}
            {canEdit && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="text-[11px] font-black uppercase text-slate-700">
                  Nova Regra de Simultaneidade
                </div>

                {/* Seletor de Tipo: Exclusividade vs Acontecer Juntas */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewGroupMode('exclusive')}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      newGroupMode === 'exclusive'
                        ? 'bg-emerald-50 border-emerald-400 text-emerald-950 shadow-2xs'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-black">
                      <Ban className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Exclusividade</span>
                    </div>
                    <p className="text-[10px] opacity-80 mt-0.5 leading-snug">
                      Limita quantas turmas podem ter a aula ao mesmo tempo.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setNewGroupMode('together')}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      newGroupMode === 'together'
                        ? 'bg-sky-50 border-sky-400 text-sky-950 shadow-2xs'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-black">
                      <Link2 className="w-3.5 h-3.5 text-sky-600" />
                      <span>Acontecer Juntas</span>
                    </div>
                    <p className="text-[10px] opacity-80 mt-0.5 leading-snug">
                      Turmas no mesmo horário (mais de 1 professor p/ mesma disciplina).
                    </p>
                  </button>
                </div>

                {/* Nome + Máximo (se exclusividade) */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    placeholder={
                      newGroupMode === 'together'
                        ? 'Nome (ex: Educação Física Simultânea)'
                        : 'Nome (ex: Laboratório / Quadra)'
                    }
                    value={newGroupName}
                    onChange={e => setNewGroupName(e.target.value)}
                    className={`${
                      newGroupMode === 'exclusive' ? 'sm:col-span-2' : 'sm:col-span-3'
                    } px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white`}
                  />
                  {newGroupMode === 'exclusive' && (
                    <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1">
                      <span className="text-[10px] font-bold text-slate-500 whitespace-nowrap">
                        Máx. turmas:
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={newGroupMax}
                        onChange={e => setNewGroupMax(Math.max(1, Number(e.target.value) || 1))}
                        className="w-full text-xs font-black text-center outline-none tabular-nums"
                      />
                    </div>
                  )}
                </div>

                {/* Seleção de Disciplinas exclusivamente da Matriz Curricular do ano ativo */}
                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold uppercase text-slate-600 block">
                    Selecione as Disciplinas da Matriz Curricular ({draft.year}):
                  </label>
                  {matrixDisciplineStats.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto p-2 rounded-lg bg-white border border-slate-200">
                      {matrixDisciplineStats.map(stat => {
                        const checked = newGroupSelectedDiscs.some(
                          d => normalizeText(d) === normalizeText(stat.discipline)
                        );
                        return (
                          <label
                            key={`grp-disc-${stat.normalizedKey}`}
                            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer ${
                              checked
                                ? newGroupMode === 'together'
                                  ? 'bg-sky-50 border-sky-300 text-sky-900'
                                  : 'bg-emerald-50 border-emerald-300 text-emerald-900'
                                : 'bg-slate-50 border-slate-200 text-slate-700'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleNewGroupDiscipline(stat.discipline)}
                              className="rounded"
                            />
                            <span>{stat.discipline}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="p-3 rounded-lg border border-dashed border-slate-300 bg-white text-center space-y-1.5">
                      <p className="text-[11px] text-slate-500">
                        Nenhuma disciplina cadastrada na Matriz Curricular de {draft.year}.
                      </p>
                      {onOpenMatrixTab && (
                        <button
                          type="button"
                          onClick={onOpenMatrixTab}
                          className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <BookOpen className="w-3 h-3" />
                          <span>Ir para 1. Matriz</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Opcional para "Acontecer Juntas": filtrar Anos/Séries específicos */}
                {newGroupMode === 'together' && schoolGradeSeries.length > 0 && (
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase text-slate-600 block">
                      Anos/Séries que acontecem juntos (vazio = todas as turmas com a disciplina):
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {schoolGradeSeries.map(g => {
                        const checked = newGroupSeries.some(
                          s => normalizeText(s) === normalizeText(g.gradeSeries)
                        );
                        return (
                          <label
                            key={g.gradeSeries}
                            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer ${
                              checked
                                ? 'bg-sky-50 border-sky-300 text-sky-900'
                                : 'bg-white border-slate-200 text-slate-700'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleNewGroupSeries(g.gradeSeries)}
                              className="rounded"
                            />
                            <span>
                              {g.gradeSeries} ({g.classes.length}t)
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  disabled={newGroupSelectedDiscs.length === 0}
                  onClick={handleAddSimultaneityGroup}
                  className={`w-full py-2 px-3 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    newGroupMode === 'together'
                      ? 'bg-sky-600 hover:bg-sky-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>
                    {newGroupMode === 'together'
                      ? 'Adicionar Regra: Acontecer Juntas'
                      : 'Adicionar Regra: Exclusividade'}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Seção: Critérios Personalizados da Unidade Escolar (Master + Ajustes Locais) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <span>Critérios Personalizados da Unidade Escolar</span>
              {renderMasterBadge('customRules')}
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Regras específicas da escola (espaço físico, quadra, laboratório por turno ou componente curricular). Regras com selo Master foram definidas pelo Painel Master.
            </p>
          </div>
          <span className="text-[11px] font-black text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded-md tabular-nums">
            {(draft.customRules || []).filter(r => r.active).length} ativa(s)
          </span>
        </div>

        {(draft.customRules || []).length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500 text-center">
            Nenhum critério personalizado cadastrado para esta unidade escolar.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(draft.customRules || []).map(rule => (
              <div
                key={rule.id}
                className={`p-3.5 rounded-xl border text-xs flex items-start justify-between gap-3 ${
                  rule.active
                    ? rule.configuredByMaster
                      ? 'bg-indigo-50/40 border-indigo-200'
                      : 'bg-slate-50 border-slate-200'
                    : 'bg-slate-50 border-slate-200 opacity-60'
                }`}
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-black text-slate-900">{rule.title}</span>
                    {rule.configuredByMaster && (
                      <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200 text-[9px] font-black uppercase">
                        Definido pelo Master
                      </span>
                    )}
                    {rule.shift && rule.shift !== 'todos' && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold uppercase">
                        {rule.shift}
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
                {canEdit && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleToggleCustomRule(rule.id)}
                      className={`px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer border ${
                        rule.active
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-white border-slate-200 text-slate-500'
                      }`}
                    >
                      {rule.active ? 'Ativa' : 'Inativa'}
                    </button>
                    {!rule.configuredByMaster && (
                      <button
                        type="button"
                        onClick={() => handleDeleteCustomRule(rule.id)}
                        className="p-1 rounded-lg text-slate-400 hover:text-rose-600 cursor-pointer"
                        title="Remover regra local"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {canEdit && (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
            <span className="text-[10px] font-black uppercase text-slate-600 block">
              Adicionar Critério Operacional Local
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={customTitle}
                onChange={e => setCustomTitle(e.target.value)}
                placeholder="Título (ex: Laboratório de Ciências)"
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold"
              />
              <select
                value={customCategory}
                onChange={e =>
                  setCustomCategory(e.target.value as CustomSchoolCriteriaRule['category'])
                }
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold"
              >
                <option value="espaco_fisico">Espaço Físico (Quadra / Lab.)</option>
                <option value="componente_curricular">Componente Curricular</option>
                <option value="turno">Restrição por Turno</option>
                <option value="pedagogico">Regra Pedagógica</option>
                <option value="outro">Outro</option>
              </select>
              <select
                value={customShift}
                onChange={e =>
                  setCustomShift(e.target.value as NonNullable<CustomSchoolCriteriaRule['shift']>)
                }
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-semibold"
              >
                <option value="todos">Todos os Turnos</option>
                <option value="manha">Manhã</option>
                <option value="tarde">Tarde</option>
                <option value="integral">Integral (PEI)</option>
                <option value="noite">Noturno</option>
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={customDiscipline}
                onChange={e => setCustomDiscipline(e.target.value)}
                placeholder="Componente (opcional)"
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white"
              />
              <input
                type="text"
                value={customDescription}
                onChange={e => setCustomDescription(e.target.value)}
                placeholder="Descrição da regra operacional..."
                className="sm:col-span-2 px-3 py-1.5 rounded-lg border border-slate-200 bg-white"
              />
            </div>
            <button
              type="button"
              disabled={!customTitle.trim() || !customDescription.trim()}
              onClick={handleAddLocalCustomRule}
              className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Adicionar Critério Local</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
