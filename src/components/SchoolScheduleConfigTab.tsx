import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Plus,
  Trash2,
  Save,
  RotateCcw,
  ArrowUp,
  ArrowDown,
  Lock,
  ShieldAlert,
  Sparkles,
  Users,
  Coffee,
  Utensils,
  BookOpen,
  CheckCircle2,
  CalendarDays,
} from 'lucide-react';
import {
  InstitutionalFixedSlot,
  InstitutionalFixedSlotType,
  School,
  SchoolClass,
  TimetablePeriodDef,
  TimetableWorkspace,
  UserSession,
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';
import { DEMO_SCHOOL_ID, isDemoModeActive } from '../lib/demoSimulationStore';
import { normalizeAcademicYear } from '../lib/academicYearState';
import { registrarAuditoria } from '../lib/auditService';
import {
  carregarOcorrenciasSeguro,
  lerCacheOcorrencias,
  salvarCacheOcorrencias,
  salvarConfigOcorrenciasSeguro,
} from '../lib/sheetsSyncService';
import {
  DEFAULT_SCHOOL_PERIODS,
  SchoolPeriod,
  syncCentralSchoolPeriodsCache,
  timeToMinutes,
} from '../utils/scheduleUtils';
import {
  WEEKDAYS,
  formatPeriodDurationMinutes,
  getEffectiveSchoolPeriods,
  getInstitutionalFixedSlotDisplayLabel,
  getInstitutionalTeacherBlockReason,
  syncInstitutionalFixedSlotsToWorkspace,
} from '../utils/timetableEngine';
import { AcademicYearSelector } from './AcademicYearSelector';
import { InfoTooltip } from './InfoTooltip';

interface SchoolScheduleConfigTabProps {
  schoolId: string;
  school?: School | null;
  currentUser: UserSession;
  classes: SchoolClass[];
  activeAcademicYear: number;
  onChangeAcademicYear?: (year: number) => void;
  isArchivedYear?: boolean;
  onSaved?: () => void;
  showToast: (text: string, type?: 'sucesso' | 'erro') => void;
}

function minutesToHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function renumberPeriods(list: TimetablePeriodDef[]): TimetablePeriodDef[] {
  let aulaCounter = 0;
  return list.map((p, idx) => {
    const isBreak = Boolean(p.isBreak);
    if (!isBreak) aulaCounter += 1;
    return {
      ...p,
      id: p.id || `per_${idx + 1}`,
      number: isBreak ? 0 : aulaCounter,
      label: p.label || (isBreak ? 'Intervalo' : `${aulaCounter}ª Aula`),
    };
  });
}

function buildPresetPeriods(preset: 'pei_9' | 'regular_6'): TimetablePeriodDef[] {
  if (preset === 'regular_6') {
    return [
      { id: '1', number: 1, label: '1ª Aula', start: '07:00', end: '07:50', isBreak: false },
      { id: '2', number: 2, label: '2ª Aula', start: '07:50', end: '08:40', isBreak: false },
      { id: '3', number: 3, label: '3ª Aula', start: '08:40', end: '09:30', isBreak: false },
      { id: '4', number: 0, label: 'Intervalo', start: '09:30', end: '09:50', isBreak: true },
      { id: '5', number: 4, label: '4ª Aula', start: '09:50', end: '10:40', isBreak: false },
      { id: '6', number: 5, label: '5ª Aula', start: '10:40', end: '11:30', isBreak: false },
      { id: '7', number: 6, label: '6ª Aula', start: '11:30', end: '12:20', isBreak: false },
    ];
  }

  let aulaCounter = 0;
  return DEFAULT_SCHOOL_PERIODS.map(p => {
    const isBreak = p.tipo === 'intervalo';
    if (!isBreak) aulaCounter += 1;
    return {
      id: p.id,
      number: isBreak ? 0 : aulaCounter,
      label: p.nome,
      start: p.inicio,
      end: p.fim,
      isBreak,
    };
  });
}

function toSchoolPeriods(periods: TimetablePeriodDef[]): SchoolPeriod[] {
  return periods.map(p => ({
    id: p.id,
    nome: p.label,
    inicio: p.start,
    fim: p.end,
    tipo: p.isBreak ? 'intervalo' : 'aula',
  }));
}

const FIXED_TYPE_META: Record<
  InstitutionalFixedSlotType,
  {
    title: string;
    shortBadge: string;
    badgeClass: string;
    cardClass: string;
    defaultLabel: string;
  }
> = {
  tutoria: {
    title: 'Tutoria',
    shortBadge: 'Tutoria PEI',
    badgeClass: 'bg-teal-100 text-teal-900 border-teal-200',
    cardClass: 'border-teal-200 bg-teal-50/40',
    defaultLabel: 'Tutoria',
  },
  clube_juvenil: {
    title: 'Clube Juvenil',
    shortBadge: 'Clube Juvenil',
    badgeClass: 'bg-indigo-100 text-indigo-900 border-indigo-200',
    cardClass: 'border-indigo-200 bg-indigo-50/40',
    defaultLabel: 'Clube Juvenil',
  },
  atpcg_concomitante_clube: {
    title: 'ATPCG concomitante ao Clube',
    shortBadge: 'Clube + ATPCG Docente',
    badgeClass: 'bg-purple-100 text-purple-900 border-purple-200',
    cardClass: 'border-purple-200 bg-purple-50/50',
    defaultLabel: 'Clube Juvenil · ATPCG',
  },
  outro: {
    title: 'Outro Horário Fixo',
    shortBadge: 'Fixo Institucional',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-200',
    cardClass: 'border-slate-200 bg-slate-50/60',
    defaultLabel: 'Horário Fixo',
  },
};

export const SchoolScheduleConfigTab: React.FC<SchoolScheduleConfigTabProps> = ({
  schoolId,
  school,
  currentUser,
  classes,
  activeAcademicYear,
  onChangeAcademicYear,
  isArchivedYear = false,
  onSaved,
  showToast,
}) => {
  const effectiveSchoolId = isDemoModeActive()
    ? DEMO_SCHOOL_ID
    : schoolId || school?.id || storageService.getActiveSchoolId();
  const effectiveYear = normalizeAcademicYear(activeAcademicYear);

  const [workspace, setWorkspace] = useState<TimetableWorkspace>(() =>
    storageService.getTimetableWorkspace(effectiveSchoolId, effectiveYear)
  );
  const [periods, setPeriods] = useState<TimetablePeriodDef[]>(() =>
    renumberPeriods(getEffectiveSchoolPeriods(storageService.getTimetableWorkspace(effectiveSchoolId, effectiveYear)))
  );
  const [fixedSlots, setFixedSlots] = useState<InstitutionalFixedSlot[]>(() =>
    storageService.getTimetableWorkspace(effectiveSchoolId, effectiveYear).fixedInstitutionalSlots || []
  );

  // Formulário para adicionar novo horário fixo institucional
  const [newFixedType, setNewFixedType] = useState<InstitutionalFixedSlotType>('tutoria');
  const [newFixedLabel, setNewFixedLabel] = useState<string>('Tutoria');
  const [newFixedDay, setNewFixedDay] = useState<number>(3);
  const [newFixedPeriods, setNewFixedPeriods] = useState<number[]>([8]);
  const [newFixedAtpcgConcomitant, setNewFixedAtpcgConcomitant] = useState<boolean>(false);
  const [newFixedBlocksAllTeachers, setNewFixedBlocksAllTeachers] = useState<boolean>(true);
  const [newFixedNotes, setNewFixedNotes] = useState<string>('');

  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [confirmResetPreset, setConfirmResetPreset] = useState<'pei_9' | 'regular_6' | null>(null);

  // Recarrega workspace sempre que escola ou ano letivo mudar
  useEffect(() => {
    let cancelled = false;
    const localWs = storageService.getTimetableWorkspace(effectiveSchoolId, effectiveYear);
    setWorkspace(localWs);
    setPeriods(renumberPeriods(getEffectiveSchoolPeriods(localWs)));
    setFixedSlots(localWs.fixedInstitutionalSlots || []);
    setIsDirty(false);

    if (!isDemoModeActive()) {
      firestoreService
        .getTimetableWorkspace(effectiveSchoolId, effectiveYear)
        .then(remote => {
          if (cancelled || !remote) return;
          storageService.setTimetableWorkspace(remote, effectiveSchoolId, effectiveYear);
          setWorkspace(remote);
          setPeriods(renumberPeriods(getEffectiveSchoolPeriods(remote)));
          setFixedSlots(remote.fixedInstitutionalSlots || []);
          setIsDirty(false);
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [effectiveSchoolId, effectiveYear]);

  const teachingPeriods = useMemo(
    () => periods.filter(p => !p.isBreak && p.number > 0),
    [periods]
  );

  const breakPeriodsCount = useMemo(
    () => periods.filter(p => p.isBreak).length,
    [periods]
  );

  const activeFixedSlotsCount = useMemo(
    () => fixedSlots.filter(s => s.active !== false).length,
    [fixedSlots]
  );

  const handleSelectNewFixedType = (type: InstitutionalFixedSlotType) => {
    setNewFixedType(type);
    if (type === 'tutoria') {
      setNewFixedLabel('Tutoria');
      setNewFixedAtpcgConcomitant(false);
      setNewFixedBlocksAllTeachers(true);
    } else if (type === 'clube_juvenil') {
      setNewFixedLabel('Clube Juvenil');
      setNewFixedAtpcgConcomitant(true);
      setNewFixedBlocksAllTeachers(true);
    } else if (type === 'atpcg_concomitante_clube') {
      setNewFixedLabel('Clube Juvenil · ATPCG');
      setNewFixedAtpcgConcomitant(true);
      setNewFixedBlocksAllTeachers(true);
    } else {
      setNewFixedLabel('');
      setNewFixedAtpcgConcomitant(false);
      setNewFixedBlocksAllTeachers(false);
    }
  };

  // =========================================================================
  // HANDLERS: SEÇÃO 1 — HORÁRIOS DE AULAS, INTERVALOS E ALMOÇO
  // =========================================================================
  const handleAddPeriod = (kind: 'aula' | 'intervalo' | 'almoco') => {
    if (isArchivedYear) return;
    const last = periods[periods.length - 1];
    const lastEndMins = last ? timeToMinutes(last.end) : 7 * 60;
    const startMins = lastEndMins >= 0 ? lastEndMins : 7 * 60;
    const duration = kind === 'almoco' ? 50 : kind === 'intervalo' ? 20 : 45;
    const nextAulaNum = teachingPeriods.length + 1;

    const newItem: TimetablePeriodDef = {
      id: `per_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      number: kind === 'aula' ? nextAulaNum : 0,
      label:
        kind === 'almoco'
          ? 'Almoço'
          : kind === 'intervalo'
          ? 'Intervalo'
          : `${nextAulaNum}ª Aula`,
      start: minutesToHHMM(startMins),
      end: minutesToHHMM(startMins + duration),
      isBreak: kind !== 'aula',
    };

    setPeriods(prev => renumberPeriods([...prev, newItem]));
    setIsDirty(true);
  };

  const handleUpdatePeriod = (
    id: string,
    patch: Partial<Pick<TimetablePeriodDef, 'label' | 'start' | 'end' | 'isBreak'>>
  ) => {
    if (isArchivedYear) return;
    setPeriods(prev =>
      renumberPeriods(
        prev.map(p => (p.id === id ? { ...p, ...patch } : p))
      )
    );
    setIsDirty(true);
  };

  const handleMovePeriod = (index: number, direction: -1 | 1) => {
    if (isArchivedYear) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= periods.length) return;
    const copy = [...periods];
    const [moved] = copy.splice(index, 1);
    copy.splice(targetIdx, 0, moved);
    setPeriods(renumberPeriods(copy));
    setIsDirty(true);
  };

  const handleRemovePeriod = (id: string) => {
    if (isArchivedYear) return;
    setPeriods(prev => renumberPeriods(prev.filter(p => p.id !== id)));
    setIsDirty(true);
  };

  const handleApplyPreset = (preset: 'pei_9' | 'regular_6') => {
    if (isArchivedYear) return;
    setPeriods(buildPresetPeriods(preset));
    setConfirmResetPreset(null);
    setIsDirty(true);
    showToast(
      preset === 'pei_9'
        ? 'Modelo PEI (9 aulas + intervalos) carregado. Clique em "Salvar Estrutura" para confirmar.'
        : 'Modelo Turno Regular (6 aulas + intervalo) carregado. Clique em "Salvar Estrutura" para confirmar.'
    );
  };

  // =========================================================================
  // HANDLERS: SEÇÃO 2 — HORÁRIOS FIXOS INSTITUCIONAIS (PEI)
  // =========================================================================
  const handleToggleNewFixedPeriod = (pNum: number) => {
    setNewFixedPeriods(prev =>
      prev.includes(pNum)
        ? prev.filter(n => n !== pNum)
        : [...prev, pNum].sort((a, b) => a - b)
    );
  };

  const handleAddFixedSlot = () => {
    if (isArchivedYear) return;
    const cleanLabel = (newFixedLabel || FIXED_TYPE_META[newFixedType].defaultLabel).trim();
    if (!cleanLabel) {
      showToast('Informe o nome do horário fixo institucional.', 'erro');
      return;
    }
    if (newFixedPeriods.length === 0) {
      showToast('Selecione pelo menos uma aula da jornada para este horário fixo.', 'erro');
      return;
    }

    const isAtpcg =
      newFixedType === 'atpcg_concomitante_clube' ||
      (newFixedType === 'clube_juvenil' && newFixedAtpcgConcomitant) ||
      (newFixedType === 'outro' && newFixedAtpcgConcomitant);

    const created: InstitutionalFixedSlot = {
      id: `inst_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: newFixedType,
      label: cleanLabel,
      dayOfWeek: newFixedDay,
      periodNumbers: [...newFixedPeriods].sort((a, b) => a - b),
      atpcgConcomitant: isAtpcg,
      blocksAllTeachers: isAtpcg || newFixedType === 'tutoria' || newFixedBlocksAllTeachers,
      notes: newFixedNotes.trim() || undefined,
      active: true,
    };

    setFixedSlots(prev => [...prev, created]);
    setNewFixedNotes('');
    setIsDirty(true);
  };

  const handleToggleFixedSlotActive = (id: string) => {
    if (isArchivedYear) return;
    setFixedSlots(prev =>
      prev.map(s => (s.id === id ? { ...s, active: s.active === false } : s))
    );
    setIsDirty(true);
  };

  const handleToggleFixedSlotAtpcg = (id: string) => {
    if (isArchivedYear) return;
    setFixedSlots(prev =>
      prev.map(s => {
        if (s.id !== id) return s;
        const nextAtpcg = !(s.atpcgConcomitant || s.type === 'atpcg_concomitante_clube');
        return {
          ...s,
          type:
            s.type === 'atpcg_concomitante_clube' && !nextAtpcg
              ? 'clube_juvenil'
              : s.type,
          atpcgConcomitant: nextAtpcg,
          blocksAllTeachers: nextAtpcg ? true : s.type === 'tutoria' ? true : s.blocksAllTeachers,
        };
      })
    );
    setIsDirty(true);
  };

  const handleUpdateFixedSlotPeriods = (id: string, pNum: number) => {
    if (isArchivedYear) return;
    setFixedSlots(prev =>
      prev.map(s => {
        if (s.id !== id) return s;
        const has = s.periodNumbers.includes(pNum);
        const nextNums = has
          ? s.periodNumbers.filter(n => n !== pNum)
          : [...s.periodNumbers, pNum].sort((a, b) => a - b);
        if (nextNums.length === 0) return s;
        return { ...s, periodNumbers: nextNums };
      })
    );
    setIsDirty(true);
  };

  const handleUpdateFixedSlotDay = (id: string, dayOfWeek: number) => {
    if (isArchivedYear) return;
    setFixedSlots(prev => prev.map(s => (s.id === id ? { ...s, dayOfWeek } : s)));
    setIsDirty(true);
  };

  const handleRemoveFixedSlot = (id: string) => {
    if (isArchivedYear) return;
    setFixedSlots(prev => prev.filter(s => s.id !== id));
    setIsDirty(true);
  };

  // =========================================================================
  // SALVAMENTO CENTRALIZADO & SINCRONIZAÇÃO COM GRADE, AOE, OCORRÊNCIAS E PORTARIA
  // =========================================================================
  const handleSaveAll = async () => {
    if (isArchivedYear) return;
    const normalizedPeriods = renumberPeriods(periods);
    const aulasCount = normalizedPeriods.filter(p => !p.isBreak).length;
    if (aulasCount === 0) {
      showToast('Cadastre pelo menos uma aula regular antes de salvar.', 'erro');
      return;
    }

    // Valida intervalos de relógio básicos
    for (const p of normalizedPeriods) {
      const s = timeToMinutes(p.start);
      const e = timeToMinutes(p.end);
      if (s < 0 || e < 0 || e <= s) {
        showToast(
          `Verifique o horário de "${p.label}": o término (${p.end}) deve ser posterior ao início (${p.start}).`,
          'erro'
        );
        return;
      }
    }

    setIsSaving(true);
    try {
      // Atualiza rótulos/números de períodos em células já existentes que compartilham o mesmo periodId
      const periodById = new Map(normalizedPeriods.map(p => [p.id, p]));
      const periodByNumber = new Map(
        normalizedPeriods.filter(p => !p.isBreak && p.number > 0).map(p => [p.number, p])
      );
      const updatedExistingCells = (workspace.cells || [])
        .map(cell => {
          const matched = periodById.get(cell.periodId) || periodByNumber.get(cell.periodNumber);
          if (!matched || matched.isBreak) return null;
          return {
            ...cell,
            periodId: matched.id,
            periodNumber: matched.number,
            periodLabel: matched.label,
            id: `${cell.dayOfWeek}|${matched.id}|${cell.classId}`,
          };
        })
        .filter((c): c is NonNullable<typeof c> => Boolean(c));

      const baseNextWorkspace: TimetableWorkspace = {
        ...workspace,
        schoolId: effectiveSchoolId,
        activeYear: effectiveYear,
        periods: normalizedPeriods,
        fixedInstitutionalSlots: fixedSlots,
        cells: updatedExistingCells,
        updatedBy: currentUser.name,
        updatedAt: new Date().toISOString(),
      };

      // Materializa automaticamente todos os horários fixos PEI (Tutoria, Clube Juvenil / ATPCG, etc.) na grade
      const yearClasses = classes.length > 0
        ? classes
        : storageService.getClasses(effectiveSchoolId, effectiveYear);
      const syncedWorkspace = syncInstitutionalFixedSlotsToWorkspace(baseNextWorkspace, yearClasses, {
        overwriteRegularCells: true,
      });

      const saved = storageService.saveTimetableWorkspace(
        syncedWorkspace,
        true,
        effectiveSchoolId,
        effectiveYear
      );

      // Espelha os horários reais das aulas e intervalos no cache compartilhado (Ocorrências, Portaria, Frequência, Equipamentos)
      const schoolPeriods = toSchoolPeriods(normalizedPeriods);
      syncCentralSchoolPeriodsCache(schoolPeriods);

      // Mantém gradeHorarios de Ocorrências sincronizada para compatibilidade com auditoria de pontualidade
      try {
        const currentOcDb = lerCacheOcorrencias(effectiveSchoolId);
        const aulasNomes = Array.from(
          new Set([
            ...schoolPeriods.map(sp => sp.nome),
            ...fixedSlots
              .filter(f => f.active !== false)
              .map(f => getInstitutionalFixedSlotDisplayLabel(f).toUpperCase()),
          ])
        ).filter(Boolean);

        if (currentOcDb) {
          const nextOcDb = {
            ...currentOcDb,
            gradeHorarios: schoolPeriods,
            aulas: aulasNomes.length > 0 ? aulasNomes : currentOcDb.aulas,
          };
          salvarCacheOcorrencias(nextOcDb, effectiveSchoolId);
          if (!isDemoModeActive()) {
            salvarConfigOcorrenciasSeguro(
              {
                gradeHorarios: schoolPeriods,
                aulas: nextOcDb.aulas,
                ocorrencias: currentOcDb.ocorrencias,
                medidas: currentOcDb.medidas,
              },
              nextOcDb
            ).catch(() => {});
          }
        } else if (!isDemoModeActive()) {
          carregarOcorrenciasSeguro()
            .then(res => {
              if (!res?.data) return;
              const nextOcDb = {
                ...res.data,
                gradeHorarios: schoolPeriods,
                aulas: aulasNomes.length > 0 ? aulasNomes : res.data.aulas,
              };
              salvarCacheOcorrencias(nextOcDb, effectiveSchoolId);
              salvarConfigOcorrenciasSeguro(
                {
                  gradeHorarios: schoolPeriods,
                  aulas: nextOcDb.aulas,
                  ocorrencias: res.data.ocorrencias,
                  medidas: res.data.medidas,
                },
                nextOcDb
              ).catch(() => {});
            })
            .catch(() => {});
        }
      } catch {
        // Sincronização auxiliar não bloqueia o salvamento principal
      }

      setWorkspace(saved);
      setPeriods(normalizedPeriods);
      setIsDirty(false);

      registrarAuditoria(
        'CONFIGUROU_HORARIOS_ESCOLA',
        'gerenciador_central',
        `${effectiveSchoolId}_${effectiveYear}`,
        `Atualizou jornada escolar (${aulasCount} aulas, ${normalizedPeriods.length - aulasCount} intervalos) e ${fixedSlots.filter(f => f.active !== false).length} horário(s) fixo(s) PEI no ano ${effectiveYear}.`
      ).catch(() => {});

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('sigaescola-data-synced'));
      }

      showToast(
        `Estrutura de horários (${effectiveYear}) salva e conectada à Grade & Calendário!`
      );
      onSaved?.();
    } catch (err: any) {
      showToast('Erro ao salvar estrutura de horários: ' + (err?.message || 'falha inesperada'), 'erro');
    } finally {
      setIsSaving(false);
    }
  };

  // Helper para formatar resumo de horário real de um bloco fixo
  const formatFixedSlotTimeRange = (periodNumbers: number[]): string => {
    const matched = teachingPeriods
      .filter(p => periodNumbers.includes(p.number))
      .sort((a, b) => a.number - b.number);
    if (matched.length === 0) return '';
    return `${matched[0].start}–${matched[matched.length - 1].end}`;
  };

  return (
    <div className="space-y-6">
      {/* Cabeçalho da Aba */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-black text-slate-900">
                Horários de Aulas, Intervalos &amp; Fixos PEI
              </h3>
              <InfoTooltip
                title="Base Central de Horários & PEI"
                content="Configure os horários reais das aulas, intervalos/almoço e os blocos fixos institucionais (Tutoria, Clube Juvenil e ATPCG concomitante ao Clube). Toda alteração sincroniza automaticamente com a Grade, Distribuição Automática, Conflitos, Fluxo AOE, Portaria e Equipamentos."
              />
              {isDirty && !isArchivedYear && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-200 text-[10px] font-bold">
                  Alterações pendentes
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {teachingPeriods.length} aula(s) · {breakPeriodsCount} intervalo(s)/almoço ·{' '}
              {activeFixedSlotsCount} horário(s) fixo(s) PEI ativos em {effectiveYear}.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <AcademicYearSelector
            school={school}
            currentUser={currentUser}
            activeYear={effectiveYear}
            onChangeYear={y => onChangeAcademicYear?.(y)}
            compact
          />

          {!isArchivedYear && (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleSaveAll}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 shadow-xs cursor-pointer transition-colors"
            >
              <Save className="w-4 h-4" />
              <span>{isSaving ? 'Salvando...' : 'Salvar Estrutura'}</span>
            </button>
          )}
        </div>
      </div>

      {isArchivedYear && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex items-center gap-2">
          <Lock className="w-4 h-4 text-amber-700 shrink-0" />
          <span>
            <strong>Ano {effectiveYear} Arquivado:</strong> visualização liberada em modo somente leitura.
          </span>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SEÇÃO 1: JORNADA DIÁRIA — HORÁRIOS DE AULAS, INTERVALOS E ALMOÇO          */}
      {/* ========================================================================= */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide flex items-center gap-2">
              <Clock className="w-4 h-4 text-indigo-600" />
              <span>1. Horários de Aulas, Intervalos e Almoço</span>
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Defina o início e o término de cada aula e insira intervalos ou almoço na ordem exata da jornada escolar.
            </p>
          </div>

          {!isArchivedYear && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleAddPeriod('aula')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Aula</span>
              </button>
              <button
                type="button"
                onClick={() => handleAddPeriod('intervalo')}
                className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Coffee className="w-3.5 h-3.5" />
                <span>Intervalo</span>
              </button>
              <button
                type="button"
                onClick={() => handleAddPeriod('almoco')}
                className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Utensils className="w-3.5 h-3.5" />
                <span>Almoço</span>
              </button>

              {confirmResetPreset ? (
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-300 text-[11px]">
                  <span className="font-bold text-amber-950">
                    Aplicar {confirmResetPreset === 'pei_9' ? 'PEI 9 aulas' : 'Regular 6 aulas'}?
                  </span>
                  <button
                    type="button"
                    onClick={() => handleApplyPreset(confirmResetPreset)}
                    className="px-2 py-0.5 rounded bg-amber-600 text-white font-bold cursor-pointer"
                  >
                    Sim
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetPreset(null)}
                    className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-600 font-semibold cursor-pointer"
                  >
                    Não
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setConfirmResetPreset('pei_9')}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                    title="Carregar modelo padrão PEI com 9 aulas, recreio e almoço"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>PEI 9 Aulas</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmResetPreset('regular_6')}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold cursor-pointer"
                    title="Carregar modelo Turno Regular com 6 aulas e intervalo"
                  >
                    <span>Regular 6 Aulas</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50/80 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-600">
              <tr>
                <th className="py-2.5 px-4 w-16 text-center">Ordem</th>
                <th className="py-2.5 px-3">Descrição do Período</th>
                <th className="py-2.5 px-3 w-36">Tipo</th>
                <th className="py-2.5 px-3 w-32 text-center">Início</th>
                <th className="py-2.5 px-3 w-32 text-center">Término</th>
                <th className="py-2.5 px-3 w-24 text-center">Duração</th>
                {!isArchivedYear && <th className="py-2.5 px-4 w-28 text-center">Ações</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {periods.map((item, idx) => {
                const durationMin = formatPeriodDurationMinutes(item.start, item.end);
                return (
                  <tr
                    key={item.id}
                    className={
                      item.isBreak
                        ? 'bg-amber-50/40 hover:bg-amber-50/70'
                        : 'hover:bg-slate-50/80'
                    }
                  >
                    <td className="py-2 px-4 text-center">
                      {item.isBreak ? (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold text-[10px]">
                          Pausa
                        </span>
                      ) : (
                        <span className="font-mono font-black text-indigo-700">
                          {item.number}ª
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      <input
                        type="text"
                        disabled={isArchivedYear}
                        value={item.label}
                        onChange={e => handleUpdatePeriod(item.id, { label: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg bg-white text-slate-900 disabled:bg-slate-100"
                      />
                    </td>
                    <td className="py-2 px-3">
                      <select
                        disabled={isArchivedYear}
                        value={item.isBreak ? 'intervalo' : 'aula'}
                        onChange={e =>
                          handleUpdatePeriod(item.id, {
                            isBreak: e.target.value === 'intervalo',
                          })
                        }
                        className="w-full px-2 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-white text-slate-700 disabled:bg-slate-100"
                      >
                        <option value="aula">Aula Regular</option>
                        <option value="intervalo">Intervalo / Almoço</option>
                      </select>
                    </td>
                    <td className="py-2 px-3 text-center">
                      <input
                        type="time"
                        disabled={isArchivedYear}
                        value={item.start}
                        onChange={e => handleUpdatePeriod(item.id, { start: e.target.value })}
                        className="px-2 py-1.5 text-xs font-mono font-bold border border-slate-200 rounded-lg bg-white text-slate-800 disabled:bg-slate-100"
                      />
                    </td>
                    <td className="py-2 px-3 text-center">
                      <input
                        type="time"
                        disabled={isArchivedYear}
                        value={item.end}
                        onChange={e => handleUpdatePeriod(item.id, { end: e.target.value })}
                        className="px-2 py-1.5 text-xs font-mono font-bold border border-slate-200 rounded-lg bg-white text-slate-800 disabled:bg-slate-100"
                      />
                    </td>
                    <td className="py-2 px-3 text-center">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-md font-mono font-bold text-[11px] ${
                          durationMin > 0
                            ? 'bg-slate-100 text-slate-700'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {durationMin > 0 ? `${durationMin} min` : 'Inválido'}
                      </span>
                    </td>
                    {!isArchivedYear && (
                      <td className="py-2 px-4">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMovePeriod(idx, -1)}
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                            title="Subir"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === periods.length - 1}
                            onClick={() => handleMovePeriod(idx, 1)}
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                            title="Descer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemovePeriod(item.id)}
                            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 cursor-pointer"
                            title="Remover período"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* SEÇÃO 2: HORÁRIOS FIXOS INSTITUCIONAIS (PEI)                              */}
      {/* ========================================================================= */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-black text-slate-900 uppercase tracking-wide flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-purple-600" />
              <span>2. Horários Fixos Institucionais (PEI)</span>
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Bloqueia automaticamente disciplinas regulares na Distribuição Automática e sinaliza o ATPCG concomitante ao Clube para a equipe docente.
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-purple-50 border border-purple-200 text-purple-900 text-[11px] font-bold self-start sm:self-auto">
            {activeFixedSlotsCount} bloco(s) ativo(s)
          </span>
        </div>

        <div className="p-5 space-y-5">
          {/* Formulário de Inclusão Rápida */}
          {!isArchivedYear && (
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-4">
              {/* Seletores rápidos de tipo PEI */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {(
                  [
                    {
                      id: 'tutoria',
                      title: 'Tutoria',
                      sub: 'Atendimento PEI simultâneo',
                      icon: <BookOpen className="w-4 h-4 text-teal-600" />,
                    },
                    {
                      id: 'clube_juvenil',
                      title: 'Clube Juvenil',
                      sub: 'Opcional: ATPCG concomitante',
                      icon: <Users className="w-4 h-4 text-indigo-600" />,
                    },
                    {
                      id: 'atpcg_concomitante_clube',
                      title: 'ATPCG concomitante ao Clube',
                      sub: 'Estudantes no Clube · Docentes em ATPCG',
                      icon: <ShieldAlert className="w-4 h-4 text-purple-600" />,
                    },
                    {
                      id: 'outro',
                      title: 'Outro Horário Fixo',
                      sub: 'Eletivas, Nivelamento, etc.',
                      icon: <CalendarDays className="w-4 h-4 text-slate-600" />,
                    },
                  ] as const
                ).map(opt => {
                  const selected = newFixedType === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleSelectNewFixedType(opt.id)}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                        selected
                          ? 'bg-white border-indigo-500 ring-2 ring-indigo-500/20 shadow-2xs'
                          : 'bg-white/70 border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        {opt.icon}
                        <span className="text-xs font-black text-slate-900 leading-tight">
                          {opt.title}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 mt-1 leading-snug">{opt.sub}</p>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-4">
                  <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                    Rótulo na Grade
                  </label>
                  <input
                    type="text"
                    value={newFixedLabel}
                    onChange={e => setNewFixedLabel(e.target.value)}
                    placeholder="Ex: Tutoria, Clube Juvenil, Eletivas..."
                    className="w-full px-3 py-2 text-xs font-semibold border border-slate-300 rounded-xl bg-white text-slate-900"
                  />
                </div>

                <div className="md:col-span-3">
                  <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                    Dia da Semana
                  </label>
                  <select
                    value={newFixedDay}
                    onChange={e => setNewFixedDay(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white text-slate-800"
                  >
                    {WEEKDAYS.map(w => (
                      <option key={w.id} value={w.id}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-5">
                  <label className="block text-[11px] font-bold text-slate-700 uppercase mb-1">
                    Aulas Fixas ({newFixedPeriods.length} selecionada(s))
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {teachingPeriods.map(p => {
                      const active = newFixedPeriods.includes(p.number);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleToggleNewFixedPeriod(p.number)}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-black border cursor-pointer transition-colors ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                          title={`${p.label} (${p.start}–${p.end})`}
                        >
                          {p.number}ª
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                <div className="flex flex-wrap items-center gap-4">
                  {(newFixedType === 'clube_juvenil' ||
                    newFixedType === 'atpcg_concomitante_clube') && (
                    <label className="inline-flex items-center gap-2 text-xs font-bold text-purple-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={
                          newFixedType === 'atpcg_concomitante_clube' || newFixedAtpcgConcomitant
                        }
                        disabled={newFixedType === 'atpcg_concomitante_clube'}
                        onChange={e => {
                          setNewFixedAtpcgConcomitant(e.target.checked);
                          if (e.target.checked) setNewFixedBlocksAllTeachers(true);
                        }}
                        className="rounded text-purple-600 focus:ring-purple-500"
                      />
                      <span>
                        ATPCG concomitante ao Clube (bloqueia todos os docentes para aulas/substituições)
                      </span>
                    </label>
                  )}

                  {newFixedType === 'outro' && (
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newFixedBlocksAllTeachers}
                        onChange={e => setNewFixedBlocksAllTeachers(e.target.checked)}
                        className="rounded text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>Bloqueia equipe docente (atividade simultânea)</span>
                    </label>
                  )}

                  {newFixedType === 'tutoria' && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-teal-800">
                      <CheckCircle2 className="w-3.5 h-3.5 text-teal-600" />
                      Bloqueia aulas regulares e sinaliza Tutoria PEI na grade docente
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleAddFixedSlot}
                  className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shadow-2xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Adicionar Horário Fixo</span>
                </button>
              </div>
            </div>
          )}

          {/* Lista de Horários Fixos Configurados */}
          {fixedSlots.length === 0 ? (
            <div className="p-8 rounded-2xl border border-dashed border-slate-300 text-center space-y-1.5">
              <p className="text-xs font-bold text-slate-700">
                Nenhum horário fixo institucional cadastrado para {effectiveYear}.
              </p>
              <p className="text-[11px] text-slate-500">
                Adicione Tutoria, Clube Juvenil, ATPCG concomitante ao Clube ou outros blocos fixos da unidade acima.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {fixedSlots.map(slot => {
                const meta = FIXED_TYPE_META[slot.type] || FIXED_TYPE_META.outro;
                const isAtpcg = Boolean(
                  slot.atpcgConcomitant || slot.type === 'atpcg_concomitante_clube'
                );
                const teacherReason = getInstitutionalTeacherBlockReason(slot);
                const timeRange = formatFixedSlotTimeRange(slot.periodNumbers);
                const isActive = slot.active !== false;

                return (
                  <div
                    key={slot.id}
                    className={`p-4 rounded-2xl border transition-all space-y-3 ${
                      isActive ? meta.cardClass : 'border-slate-200 bg-slate-50 opacity-60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`px-2 py-0.5 rounded-full border text-[10px] font-black uppercase ${meta.badgeClass}`}
                          >
                            {meta.shortBadge}
                          </span>
                          {isAtpcg && (
                            <span className="px-2 py-0.5 rounded-full bg-purple-600 text-white text-[10px] font-black">
                              ATPCG Docente
                            </span>
                          )}
                          {timeRange && (
                            <span className="text-[10px] font-mono font-bold text-slate-600 bg-white px-2 py-0.5 rounded-md border border-slate-200">
                              {timeRange}
                            </span>
                          )}
                        </div>
                        <h5 className="text-sm font-black text-slate-900">
                          {getInstitutionalFixedSlotDisplayLabel(slot)}
                        </h5>
                        {teacherReason && (
                          <p className="text-[11px] text-slate-600">
                            Bloqueio docente ativo: <strong>{teacherReason}</strong>
                          </p>
                        )}
                      </div>

                      {!isArchivedYear && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleFixedSlotActive(slot.id)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                              isActive
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-white text-slate-500 border-slate-200'
                            }`}
                          >
                            {isActive ? 'Ativo' : 'Pausado'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveFixedSlot(slot.id)}
                            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-100/70 cursor-pointer"
                            title="Remover horário fixo"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/70">
                      <select
                        disabled={isArchivedYear}
                        value={slot.dayOfWeek}
                        onChange={e =>
                          handleUpdateFixedSlotDay(slot.id, Number(e.target.value))
                        }
                        className="px-2.5 py-1 text-xs font-bold border border-slate-200 rounded-lg bg-white text-slate-800"
                      >
                        {WEEKDAYS.map(w => (
                          <option key={w.id} value={w.id}>
                            {w.label}
                          </option>
                        ))}
                      </select>

                      <div className="flex flex-wrap gap-1">
                        {teachingPeriods.map(p => {
                          const selected = slot.periodNumbers.includes(p.number);
                          return (
                            <button
                              key={p.id}
                              type="button"
                              disabled={isArchivedYear}
                              onClick={() => handleUpdateFixedSlotPeriods(slot.id, p.number)}
                              className={`px-2 py-1 rounded-md text-[10px] font-black border cursor-pointer ${
                                selected
                                  ? 'bg-slate-900 text-white border-slate-900'
                                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              {p.number}ª
                            </button>
                          );
                        })}
                      </div>

                      {(slot.type === 'clube_juvenil' ||
                        slot.type === 'atpcg_concomitante_clube') &&
                        !isArchivedYear && (
                          <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] font-bold text-purple-900 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isAtpcg}
                              onChange={() => handleToggleFixedSlotAtpcg(slot.id)}
                              className="rounded text-purple-600 focus:ring-purple-500"
                            />
                            <span>ATPCG concomitante</span>
                          </label>
                        )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Prévia Semanal dos Blocos Fixos na Jornada */}
          {activeFixedSlotsCount > 0 && (
            <div className="p-4 rounded-2xl bg-slate-900 text-white space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-black uppercase tracking-wider text-indigo-300">
                  Prévia Semanal na Grade &amp; AOE ({effectiveYear})
                </span>
                <span className="text-[10px] text-slate-300">
                  Aplicado automaticamente em todas as {classes.length} turma(s) da unidade
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                {WEEKDAYS.map(wd => {
                  const daySlots = fixedSlots.filter(
                    s => s.active !== false && s.dayOfWeek === wd.id
                  );
                  return (
                    <div
                      key={wd.id}
                      className="p-2.5 rounded-xl bg-white/5 border border-white/10 space-y-1.5"
                    >
                      <div className="text-[10px] font-black uppercase text-slate-300">
                        {wd.short}
                      </div>
                      {daySlots.length === 0 ? (
                        <div className="text-[10px] text-slate-500">Aulas regulares</div>
                      ) : (
                        daySlots.map(s => {
                          const isAtpcg = Boolean(
                            s.atpcgConcomitant || s.type === 'atpcg_concomitante_clube'
                          );
                          return (
                            <div
                              key={s.id}
                              className="p-2 rounded-lg bg-white/10 border border-white/15 space-y-0.5"
                            >
                              <div className="text-[11px] font-black text-white leading-tight">
                                {getInstitutionalFixedSlotDisplayLabel(s)}
                              </div>
                              <div className="text-[10px] text-indigo-200 font-mono">
                                {s.periodNumbers.map(n => `${n}ª`).join(', ')} aula ·{' '}
                                {formatFixedSlotTimeRange(s.periodNumbers)}
                              </div>
                              {isAtpcg && (
                                <div className="text-[9px] font-bold text-purple-200">
                                  Docentes em ATPCG concomitante
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
