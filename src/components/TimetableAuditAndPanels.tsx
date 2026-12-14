import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  BookOpen,
  Printer,
  ArrowRight,
  ShieldAlert,
  Route,
  RefreshCw,
  ClipboardCheck,
  Filter,
  UserCheck,
  MapPin,
  FileDown,
  FileSpreadsheet,
  Sparkles,
  Wand2,
} from 'lucide-react';
import {
  AnnualTimetableCriteria,
  SchoolClass,
  TimetableWorkspace
} from '../types';
import {
  ConflictResolutionSuggestion,
  DEFAULT_AREA_OPTIONS,
  TeacherConflictType,
  WEEKDAYS,
  auditMatrixProgress,
  auditTeacherConflicts,
  generateStudyBank,
  getEffectiveSchoolPeriods,
  getInstitutionalFixedSlotDisplayLabel,
  mapCorridorTransitionsAndAoeFlow,
  normalizeKnowledgeAreaCode,
  normalizeTeacherKey,
  normalizeText
} from '../utils/timetableEngine';
import { storageService } from '../data/storageService';
import {
  exportAoeFlowExcel,
  exportAoeFlowPdf,
  printAoeFlowReport
} from '../utils/timetablePdfUtils';
import { ModuleSubTabs } from './ModuleLayout';
import { InfoTooltip } from './InfoTooltip';

interface TimetableAuditAndPanelsProps {
  mode: 'audit' | 'panels';
  workspace: TimetableWorkspace;
  criteria: AnnualTimetableCriteria;
  classes: SchoolClass[];
  canEdit: boolean;
  yearSelectorSlot?: React.ReactNode;
  onApplyConflictSuggestion?: (suggestion: ConflictResolutionSuggestion) => void;
  onOpenAttributionTab?: () => void;
  onOpenStep6?: () => void;
}

type AuditSubTab = 'conferencias' | 'conflitos' | 'estudos';
type MovementFilter = 'todos' | 'requer_aoe' | 'sala_para_sala' | 'me_para_sala' | 'sala_para_me' | 'mantem_sala';

const CONFLICT_TYPE_META: Record<
  TeacherConflictType,
  { label: string; badgeClass: string; rowBgClass: string }
> = {
  choque_turma: {
    label: 'CHOQUE SIMULTÂNEO',
    badgeClass: 'bg-rose-600 text-white',
    rowBgClass: 'bg-rose-50/40',
  },
  violacao_bloqueio: {
    label: 'ATPCA / ATPCG / FIXO PEI',
    badgeClass: 'bg-rose-700 text-white',
    rowBgClass: 'bg-rose-50/40',
  },
  criterio_master: {
    label: 'CRITÉRIO MASTER / ESCOLA',
    badgeClass: 'bg-purple-700 text-white',
    rowBgClass: 'bg-purple-50/40',
  },
  excesso_limite_diario: {
    label: 'LIMITE DIÁRIO',
    badgeClass: 'bg-amber-600 text-white',
    rowBgClass: 'bg-amber-50/35',
  },
  excesso_aulas_seguidas: {
    label: 'AULAS SEGUIDAS / DIA',
    badgeClass: 'bg-amber-600 text-white',
    rowBgClass: 'bg-amber-50/35',
  },
  divergencia_matriz: {
    label: 'DIVERGÊNCIA MATRIZ',
    badgeClass: 'bg-orange-600 text-white',
    rowBgClass: 'bg-orange-50/35',
  },
  aguardando_docente: {
    label: 'AGUARDANDO DOCENTE',
    badgeClass: 'bg-sky-600 text-white',
    rowBgClass: 'bg-sky-50/35',
  },
};

export const TimetableAuditAndPanels: React.FC<TimetableAuditAndPanelsProps> = ({
  mode,
  workspace,
  criteria,
  classes,
  canEdit,
  yearSelectorSlot,
  onApplyConflictSuggestion,
  onOpenAttributionTab,
  onOpenStep6,
}) => {
  const [auditTab, setAuditTab] = useState<AuditSubTab>('conflitos');
  const [checkedAtByTab, setCheckedAtByTab] = useState<Record<AuditSubTab, string | null>>(() => {
    const nowStr = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    return {
      conferencias: nowStr,
      conflitos: nowStr,
      estudos: null,
    };
  });
  const [checkNonce, setCheckNonce] = useState<number>(0);

  // Filtros de Coluna — Conferência de Cargas
  const [cargaCategoryFilter, setCargaCategoryFilter] = useState<string>('todas');
  const [cargaClassFilter, setCargaClassFilter] = useState<string>('todas');
  const [cargaDisciplineFilter, setCargaDisciplineFilter] = useState<string>('todas');
  const [cargaTeacherFilter, setCargaTeacherFilter] = useState<string>('todos');
  const [cargaStatusFilter, setCargaStatusFilter] = useState<string>('todos');

  // Filtros de Coluna — Conflitos & Bloqueios
  const [conflictTypeFilter, setConflictTypeFilter] = useState<string>('todos');
  const [conflictTeacherFilter, setConflictTeacherFilter] = useState<string>('todos');
  const [conflictDayFilter, setConflictDayFilter] = useState<string>('todos');

  // Filtros de Coluna — Banco de Estudos Estratégico
  const [selectedTeacherFilter, setSelectedTeacherFilter] = useState<string>('todos');
  const [studyDayFilter, setStudyDayFilter] = useState<string>('todos');
  const [studyAreaFilter, setStudyAreaFilter] = useState<string>('todas');
  const [studyPendingFilter, setStudyPendingFilter] = useState<'todos' | 'com_pendencia' | 'completa'>('todos');

  // Filtros — Painel AOE (Fluxo de Trocas)
  const [aoeDayFilter, setAoeDayFilter] = useState<string>('todos');
  const [aoeTransitionFilter, setAoeTransitionFilter] = useState<string>('todas');
  const [movementFilter, setMovementFilter] = useState<MovementFilter>('todos');
  const [aoeFlowView, setAoeFlowView] = useState<'fluxo_docente' | 'por_sala'>('fluxo_docente');

  const handleRunConference = (tab: AuditSubTab) => {
    const nowStr = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setCheckNonce(prev => prev + 1);
    setCheckedAtByTab(prev => ({ ...prev, [tab]: nowStr }));
  };

  const matrixAudit = useMemo(
    () => auditMatrixProgress(workspace, classes),
    [workspace, classes, checkNonce]
  );

  const conflictAudit = useMemo(
    () => auditTeacherConflicts(workspace, classes),
    [workspace, classes, checkNonce]
  );

  const studyBank = useMemo(
    () => generateStudyBank(workspace, classes),
    [workspace, classes, checkNonce]
  );

  const corridorData = useMemo(
    () => mapCorridorTransitionsAndAoeFlow(workspace, classes),
    [workspace, classes]
  );

  // =========================================================================
  // MODO 1: CONFERÊNCIA (Cargas, Conflitos e Banco de Estudos com filtros por coluna)
  // =========================================================================
  if (mode === 'audit') {
    const allAuditRows = [
      ...matrixAudit.note.map(r => ({ ...r, group: 'NOTEBOOK' })),
      ...matrixAudit.ema.map(r => ({ ...r, group: 'SIMULTANEIDADE' })),
      ...matrixAudit.rest.map(r => ({ ...r, group: 'REGULAR' })),
    ];

    // Opções únicas para os filtros de coluna da Conferência de Cargas
    const cargaClassOptions = Array.from(
      new Set<string>(allAuditRows.map(r => r.item.className).filter((v): v is string => Boolean(v)))
    ).sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));

    const cargaDisciplineOptions = Array.from(
      new Set<string>(allAuditRows.map(r => r.item.discipline).filter((v): v is string => Boolean(v)))
    ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    const cargaTeacherOptions = Array.from(
      new Set<string>(
        allAuditRows
          .map(r => (r.item.teacherName || '').trim())
          .filter((v): v is string => Boolean(v))
      )
    ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    const filteredAuditRows = allAuditRows.filter(row => {
      if (cargaCategoryFilter !== 'todas' && row.group !== cargaCategoryFilter) return false;
      if (cargaClassFilter !== 'todas' && row.item.className !== cargaClassFilter) return false;
      if (cargaDisciplineFilter !== 'todas' && normalizeText(row.item.discipline) !== normalizeText(cargaDisciplineFilter)) return false;
      if (cargaTeacherFilter === '__SEM_PROF__') {
        if ((row.item.teacherName || '').trim()) return false;
      } else if (cargaTeacherFilter !== 'todos') {
        if (normalizeTeacherKey(row.item.teacherName) !== normalizeTeacherKey(cargaTeacherFilter)) return false;
      }
      if (cargaStatusFilter !== 'todos' && row.status !== cargaStatusFilter) return false;
      return true;
    });

    const hasActiveCargaFilters =
      cargaCategoryFilter !== 'todas' ||
      cargaClassFilter !== 'todas' ||
      cargaDisciplineFilter !== 'todas' ||
      cargaTeacherFilter !== 'todos' ||
      cargaStatusFilter !== 'todos';

    // Filtros de Conflitos
    const conflictTeacherOptions = Array.from(
      new Set<string>(
        conflictAudit.conflicts.map(c => c.teacherName).filter((v): v is string => Boolean(v))
      )
    ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    const filteredConflicts = conflictAudit.conflicts.filter(c => {
      if (conflictTypeFilter !== 'todos' && c.type !== conflictTypeFilter) return false;
      if (
        conflictTeacherFilter !== 'todos' &&
        normalizeTeacherKey(c.teacherName) !== normalizeTeacherKey(conflictTeacherFilter)
      ) {
        return false;
      }
      if (conflictDayFilter !== 'todos' && String(c.dayOfWeek) !== conflictDayFilter) return false;
      return true;
    });

    // Filtros de Banco de Estudos
    const filteredStudy = studyBank.filter(entry => {
      const matchDay = studyDayFilter === 'todos' || String(entry.dayOfWeek) === studyDayFilter;
      const matchProf =
        selectedTeacherFilter === 'todos' ||
        normalizeTeacherKey(entry.teacherName) === normalizeTeacherKey(selectedTeacherFilter);
      const entryArea = normalizeKnowledgeAreaCode(entry.area) || entry.area;
      const matchArea = studyAreaFilter === 'todas' || entryArea === studyAreaFilter;
      const matchPending =
        studyPendingFilter === 'todos' ||
        (studyPendingFilter === 'com_pendencia' && entry.pendingOpportunities.length > 0) ||
        (studyPendingFilter === 'completa' && entry.pendingOpportunities.length === 0);
      return matchDay && matchProf && matchArea && matchPending;
    });

    const isCargasChecked = Boolean(checkedAtByTab.conferencias);
    const isConflitosChecked = Boolean(checkedAtByTab.conflitos);
    const isEstudosChecked = Boolean(checkedAtByTab.estudos);

    return (
      <div className="space-y-4">
        {/* Sub-navegação Padronizada (Nível 2) */}
        <ModuleSubTabs
          tabs={[
            {
              id: 'conflitos',
              label: 'Conflitos & Sugestões',
              icon: <ShieldAlert className="w-3.5 h-3.5" />,
              badge: conflictAudit.conflicts.filter(c => c.type !== 'aguardando_docente').length,
              badgeTone:
                conflictAudit.criticalCount > 0
                  ? 'danger'
                  : conflictAudit.conflicts.filter(c => c.type !== 'aguardando_docente').length > 0
                  ? 'warning'
                  : 'success',
            },
            {
              id: 'conferencias',
              label: 'Conferência de Cargas',
              icon: <CheckCircle2 className="w-3.5 h-3.5" />,
              badge: `${matrixAudit.totalPending} pend.`,
              badgeTone: matrixAudit.totalPending > 0 ? 'warning' : 'success',
            },
            {
              id: 'estudos',
              label: 'Banco de Estudos Estratégico',
              icon: <BookOpen className="w-3.5 h-3.5" />,
            },
          ]}
          activeTabId={auditTab}
          onSelectTab={id => setAuditTab(id as AuditSubTab)}
          helpTitle="5. Checagem de Conflitos e Sugestões"
          helpContent="Verifique choques simultâneos, violações de ATPCA/Multiplica, excessos diários/seguidos, divergências da Matriz, critérios do Master e aulas aguardando docente. Clique em Aplicar Sugestão para resolver conflitos em tempo real."
          rightContent={
            <div className="flex flex-wrap items-center gap-2">
              {yearSelectorSlot}
              <button
                type="button"
                onClick={() => handleRunConference(auditTab)}
                className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Revalidar</span>
              </button>
              {onOpenStep6 && (
                <button
                  type="button"
                  onClick={onOpenStep6}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer"
                >
                  <span>Avançar: 6. Horários &amp; AOE</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          }
        />

        {/* SUB 1: CONFERÊNCIA DE CARGAS (com filtros por coluna) */}
        {auditTab === 'conferencias' && (
          <div className="space-y-4">
            {!isCargasChecked ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3 shadow-xs">
                <ClipboardCheck className="w-10 h-10 text-indigo-600 mx-auto" />
                <h4 className="text-sm font-black text-slate-900">
                  Conferência de Cargas Semanais
                </h4>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Compare todas as aulas previstas na Matriz Curricular com as aulas já alocadas na Grade Completa e identifique pendências ou excessos.
                </p>
                <button
                  type="button"
                  onClick={() => handleRunConference('conferencias')}
                  className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black inline-flex items-center gap-2 shadow-xs cursor-pointer"
                >
                  <ClipboardCheck className="w-4 h-4" />
                  <span>Conferir Cargas Agora</span>
                </button>
              </div>
            ) : (
              <>
                {matrixAudit.emaSimultaneityErrors.length > 0 && (
                  <div className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-900 text-xs space-y-1">
                    <p className="font-black flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-rose-600" />
                      <span>Alerta de Simultaneidade ({matrixAudit.emaSimultaneityErrors.length})</span>
                    </p>
                    {matrixAudit.emaSimultaneityErrors.map((err, i) => (
                      <p key={i} className="font-mono text-[11px]">
                        • {err}
                      </p>
                    ))}
                  </div>
                )}

                <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                  <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-black text-slate-800 uppercase">
                        Conferência Geral de Aulas ({filteredAuditRows.length} de {allAuditRows.length} registros)
                      </h4>
                      <span className="text-[11px] text-slate-500">
                        Última conferência executada às <strong>{checkedAtByTab.conferencias}</strong>
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
                      <span className="text-slate-600">Previstas: {matrixAudit.totalPlanned}</span>
                      <span className="text-emerald-700">Alocadas: {matrixAudit.totalPlaced}</span>
                      <span className="text-amber-700">Pendentes: {matrixAudit.totalPending}</span>
                      {hasActiveCargaFilters && (
                        <button
                          type="button"
                          onClick={() => {
                            setCargaCategoryFilter('todas');
                            setCargaClassFilter('todas');
                            setCargaDisciplineFilter('todas');
                            setCargaTeacherFilter('todos');
                            setCargaStatusFilter('todos');
                          }}
                          className="px-2.5 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 text-[11px] font-bold cursor-pointer"
                        >
                          Limpar Filtros
                        </button>
                      )}
                    </div>
                  </div>

                  {allAuditRows.length === 0 ? (
                    <div className="p-10 text-center text-xs text-slate-400">
                      Cadastre a carga semanal por Ano/Série na aba "Matriz Curricular" para realizar a conferência.
                    </div>
                  ) : (
                    <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase font-bold text-slate-600 sticky top-0 z-10">
                          <tr>
                            <th className="py-2.5 px-4">Categoria</th>
                            <th className="py-2.5 px-3">Turma</th>
                            <th className="py-2.5 px-3">Disciplina</th>
                            <th className="py-2.5 px-3">Professor</th>
                            <th className="py-2.5 px-3 text-center">Previstas</th>
                            <th className="py-2.5 px-3 text-center">Na Grade</th>
                            <th className="py-2.5 px-4">Status</th>
                          </tr>
                          {/* Linha de Filtros nas Colunas */}
                          <tr className="bg-slate-100/90 border-t border-slate-200 normal-case">
                            <th className="py-1.5 px-4">
                              <select
                                value={cargaCategoryFilter}
                                onChange={e => setCargaCategoryFilter(e.target.value)}
                                className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                              >
                                <option value="todas">Todas</option>
                                <option value="NOTEBOOK">NOTEBOOK</option>
                                <option value="SIMULTANEIDADE">SIMULTANEIDADE</option>
                                <option value="REGULAR">REGULAR</option>
                              </select>
                            </th>
                            <th className="py-1.5 px-3">
                              <select
                                value={cargaClassFilter}
                                onChange={e => setCargaClassFilter(e.target.value)}
                                className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                              >
                                <option value="todas">Todas</option>
                                {cargaClassOptions.map(c => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                            </th>
                            <th className="py-1.5 px-3">
                              <select
                                value={cargaDisciplineFilter}
                                onChange={e => setCargaDisciplineFilter(e.target.value)}
                                className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                              >
                                <option value="todas">Todas</option>
                                {cargaDisciplineOptions.map(d => (
                                  <option key={d} value={d}>
                                    {d}
                                  </option>
                                ))}
                              </select>
                            </th>
                            <th className="py-1.5 px-3">
                              <select
                                value={cargaTeacherFilter}
                                onChange={e => setCargaTeacherFilter(e.target.value)}
                                className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                              >
                                <option value="todos">Todos</option>
                                <option value="__SEM_PROF__">Não atribuído</option>
                                {cargaTeacherOptions.map(t => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </select>
                            </th>
                            <th className="py-1.5 px-3 text-center text-[10px] text-slate-400">
                              <Filter className="w-3 h-3 inline" />
                            </th>
                            <th className="py-1.5 px-3" />
                            <th className="py-1.5 px-4">
                              <select
                                value={cargaStatusFilter}
                                onChange={e => setCargaStatusFilter(e.target.value)}
                                className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                              >
                                <option value="todos">Todos</option>
                                <option value="concluido">Concluído</option>
                                <option value="pendente">Pendente</option>
                                <option value="excesso">Excesso</option>
                              </select>
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredAuditRows.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="py-8 text-center text-xs text-slate-400">
                                Nenhum registro corresponde aos filtros selecionados nas colunas.
                              </td>
                            </tr>
                          ) : (
                            filteredAuditRows.map(row => (
                              <tr key={row.item.id} className="hover:bg-slate-50">
                                <td className="py-2.5 px-4">
                                  <span
                                    className={`px-2 py-0.5 rounded text-[10px] font-black ${
                                      row.group === 'NOTEBOOK'
                                        ? 'bg-teal-100 text-teal-900'
                                        : row.group === 'SIMULTANEIDADE'
                                        ? 'bg-emerald-100 text-emerald-900'
                                        : 'bg-slate-100 text-slate-700'
                                    }`}
                                  >
                                    {row.group}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 font-bold text-slate-800">{row.item.className}</td>
                                <td className="py-2.5 px-3 font-semibold text-slate-900">{row.item.discipline}</td>
                                <td className="py-2.5 px-3 text-slate-700">
                                  {row.item.teacherName || <span className="text-amber-600 italic">Não atribuído</span>}
                                </td>
                                <td className="py-2.5 px-3 text-center font-mono font-bold">{row.planned}</td>
                                <td className="py-2.5 px-3 text-center font-mono font-bold">{row.placed}</td>
                                <td className="py-2.5 px-4">
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                      row.status === 'concluido'
                                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                        : row.status === 'pendente'
                                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                                        : 'bg-rose-50 text-rose-800 border-rose-200'
                                    }`}
                                  >
                                    {row.statusLabel}
                                  </span>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* SUB 2: CONFLITOS, CRITÉRIOS & SUGESTÕES DE MUDANÇA (ETAPA 5) */}
        {auditTab === 'conflitos' && (() => {
          const criticalConflicts = conflictAudit.conflicts.filter(c => c.severity === 'critico').length;
          const alertConflicts = conflictAudit.conflicts.filter(c => c.severity === 'alerta').length;
          const awaitingEntries = conflictAudit.conflicts.filter(c => c.type === 'aguardando_docente').length;
          const resolvableCount = conflictAudit.conflicts.filter(c => Boolean(c.suggestion)).length;

          return (
            <div className="space-y-4">
              {/* Resumo Rápido da Checagem */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white rounded-2xl border border-rose-200 p-3.5 shadow-xs">
                  <div className="text-[10px] font-black uppercase text-rose-700">Conflitos Críticos</div>
                  <div className="text-xl font-black text-rose-950 mt-0.5 tabular-nums">{criticalConflicts}</div>
                  <div className="text-[10px] text-slate-500">Choques, ATPCA/Multiplica e Master</div>
                </div>
                <div className="bg-white rounded-2xl border border-amber-200 p-3.5 shadow-xs">
                  <div className="text-[10px] font-black uppercase text-amber-700">Alertas &amp; Matriz</div>
                  <div className="text-xl font-black text-amber-950 mt-0.5 tabular-nums">{alertConflicts}</div>
                  <div className="text-[10px] text-slate-500">Limites diários, seguidas e saldo</div>
                </div>
                <div className="bg-white rounded-2xl border border-sky-200 p-3.5 shadow-xs">
                  <div className="text-[10px] font-black uppercase text-sky-700">Aguardando Docente</div>
                  <div className="text-xl font-black text-sky-950 mt-0.5 tabular-nums">
                    {conflictAudit.awaitingTeacherCount}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {awaitingEntries} turma(s)/disciplina(s) na grade
                  </div>
                </div>
                <div className="bg-white rounded-2xl border border-emerald-200 p-3.5 shadow-xs">
                  <div className="text-[10px] font-black uppercase text-emerald-700">Sugestões Prontas</div>
                  <div className="text-xl font-black text-emerald-950 mt-0.5 tabular-nums">{resolvableCount}</div>
                  <div className="text-[10px] text-slate-500">Resolução automática em 1 clique</div>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-black text-slate-800 uppercase flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 text-rose-600" />
                      <span>
                        Checagem Integral de Conflitos ({filteredConflicts.length} de {conflictAudit.conflicts.length})
                      </span>
                    </h4>
                    <span className="text-[11px] text-slate-500">
                      Validação em tempo real • Última conferência às{' '}
                      <strong>{checkedAtByTab.conflitos || 'agora'}</strong>
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={conflictTypeFilter}
                      onChange={e => setConflictTypeFilter(e.target.value)}
                      className="px-2.5 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="todos">Todos os Tipos</option>
                      <option value="choque_turma">Choque Simultâneo</option>
                      <option value="violacao_bloqueio">Violação ATPCA / ATPCG / Multiplica / Fixo PEI</option>
                      <option value="criterio_master">Critério Master / Escola</option>
                      <option value="excesso_limite_diario">Limite Diário Excedido</option>
                      <option value="excesso_aulas_seguidas">Aulas Seguidas / Dia</option>
                      <option value="divergencia_matriz">Divergência com a Matriz</option>
                      <option value="aguardando_docente">Aguardando Docente</option>
                    </select>
                    <select
                      value={conflictDayFilter}
                      onChange={e => setConflictDayFilter(e.target.value)}
                      className="px-2.5 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="todos">Todos os Dias</option>
                      {WEEKDAYS.map(w => (
                        <option key={w.id} value={String(w.id)}>
                          {w.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={conflictTeacherFilter}
                      onChange={e => setConflictTeacherFilter(e.target.value)}
                      className="px-2.5 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="todos">Todos os Docentes</option>
                      {conflictTeacherOptions.map(t => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {conflictAudit.conflicts.length === 0 ? (
                  <div className="p-10 text-center space-y-2.5">
                    <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                    <p className="text-sm font-black text-emerald-900">
                      Zero conflitos ou divergências detectadas na grade!
                    </p>
                    <p className="text-xs text-slate-500 max-w-lg mx-auto">
                      Todos os horários respeitam a Matriz Curricular, bloqueios de ATPCA/Multiplica, limites diários e seguidos, critérios personalizados do Master e unicidade docente.
                    </p>
                    {onOpenStep6 && (
                      <button
                        type="button"
                        onClick={onOpenStep6}
                        className="mt-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>Prosseguir para 6. Confirmar Grade &amp; Fluxo AOE</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ) : filteredConflicts.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-400">
                    Nenhum conflito encontrado com os filtros aplicados.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {filteredConflicts.map(c => {
                      const meta = CONFLICT_TYPE_META[c.type] || CONFLICT_TYPE_META.choque_turma;
                      return (
                        <div
                          key={c.id}
                          className={`p-4 flex flex-col gap-2.5 ${meta.rowBgClass}`}
                        >
                          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-2">
                            <div className="space-y-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${meta.badgeClass}`}
                                >
                                  {meta.label}
                                </span>
                                <span className="text-xs font-black text-slate-900">
                                  {c.teacherName}
                                </span>
                                <span className="text-xs text-slate-500">
                                  • {c.dayLabel} — {c.periodLabel}
                                </span>
                              </div>
                              <p className="text-xs text-slate-800 font-medium">{c.detail}</p>
                            </div>

                            {c.type === 'aguardando_docente' && canEdit && onOpenAttributionTab && (
                              <button
                                type="button"
                                onClick={onOpenAttributionTab}
                                className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold flex items-center gap-1.5 shrink-0 self-start cursor-pointer"
                              >
                                <UserCheck className="w-3.5 h-3.5" />
                                <span>Ir para 2. Atribuição</span>
                              </button>
                            )}
                          </div>

                          {/* Sugestão Concreta de Resolução com Botão "Aplicar Sugestão" */}
                          {c.suggestion && (
                            <div className="p-2.5 rounded-xl bg-white border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs">
                              <div className="flex items-start gap-2 text-xs text-emerald-950">
                                <Sparkles className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                                <div>
                                  <span className="text-[10px] font-black uppercase tracking-wide text-emerald-700 block">
                                    Sugestão Automática de Resolução
                                  </span>
                                  <span className="font-semibold">{c.suggestion.description}</span>
                                </div>
                              </div>
                              {canEdit && onApplyConflictSuggestion && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onApplyConflictSuggestion(c.suggestion!);
                                    handleRunConference('conflitos');
                                  }}
                                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 shrink-0 self-start sm:self-center shadow-2xs cursor-pointer"
                                >
                                  <Wand2 className="w-3.5 h-3.5" />
                                  <span>{c.suggestion.actionLabel || 'Aplicar Sugestão'}</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* SUB 3: BANCO DE ESTUDOS ESTRATÉGICO (com filtros nas colunas) */}
        {auditTab === 'estudos' && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            {!isEstudosChecked ? (
              <div className="p-10 text-center space-y-3">
                <BookOpen className="w-10 h-10 text-emerald-600 mx-auto" />
                <h4 className="text-sm font-black text-slate-900">
                  Conferência do Banco de Estudos Estratégico
                </h4>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Mapeie todos os horários livres (Momento de Estudo - HE) disponíveis para reposições e trocas de aula.
                </p>
                <button
                  type="button"
                  onClick={() => handleRunConference('estudos')}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black inline-flex items-center gap-2 shadow-xs cursor-pointer"
                >
                  <ClipboardCheck className="w-4 h-4" />
                  <span>Conferir Banco de Estudos</span>
                </button>
              </div>
            ) : (
              <>
                <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h4 className="text-xs font-black text-slate-800 uppercase">
                      Banco de Estudos Estratégico ({filteredStudy.length} registros)
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Conferido às <strong>{checkedAtByTab.estudos}</strong> • Professores em Momento de Estudo - (HE), fora de ATPCA/Multiplica.
                    </p>
                  </div>
                </div>

                <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase font-bold text-slate-600 sticky top-0 z-10">
                      <tr>
                        <th className="py-2.5 px-4">Professor</th>
                        <th className="py-2.5 px-3">Área</th>
                        <th className="py-2.5 px-3">Dia</th>
                        <th className="py-2.5 px-3">Aula</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-4">Onde Pode Repor? (Pendências)</th>
                      </tr>
                      <tr className="bg-slate-100/90 border-t border-slate-200 normal-case">
                        <th className="py-1.5 px-4">
                          <select
                            value={selectedTeacherFilter}
                            onChange={e => setSelectedTeacherFilter(e.target.value)}
                            className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                          >
                            <option value="todos">Todos os Professores</option>
                            {workspace.teachers.map(t => (
                              <option key={t.id} value={t.name}>
                                {t.name}
                              </option>
                            ))}
                          </select>
                        </th>
                        <th className="py-1.5 px-3">
                          <select
                            value={studyAreaFilter}
                            onChange={e => setStudyAreaFilter(e.target.value)}
                            className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                          >
                            <option value="todas">Todas</option>
                            {DEFAULT_AREA_OPTIONS.map(a => (
                              <option key={a.code} value={a.code}>
                                {a.code}
                              </option>
                            ))}
                          </select>
                        </th>
                        <th className="py-1.5 px-3">
                          <select
                            value={studyDayFilter}
                            onChange={e => setStudyDayFilter(e.target.value)}
                            className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                          >
                            <option value="todos">Todos os Dias</option>
                            {WEEKDAYS.map(w => (
                              <option key={w.id} value={String(w.id)}>
                                {w.label}
                              </option>
                            ))}
                          </select>
                        </th>
                        <th className="py-1.5 px-3" />
                        <th className="py-1.5 px-3" />
                        <th className="py-1.5 px-4">
                          <select
                            value={studyPendingFilter}
                            onChange={e =>
                              setStudyPendingFilter(
                                e.target.value as 'todos' | 'com_pendencia' | 'completa'
                              )
                            }
                            className="w-full px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md text-slate-700"
                          >
                            <option value="todos">Todas as situações</option>
                            <option value="com_pendencia">Com pendências para repor</option>
                            <option value="completa">Carga completa</option>
                          </select>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredStudy.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-xs text-slate-400">
                            Nenhum horário encontrado para os filtros aplicados.
                          </td>
                        </tr>
                      ) : (
                        filteredStudy.slice(0, 250).map((entry, idx) => (
                          <tr
                            key={`${entry.teacherName}-${entry.dayOfWeek}-${entry.periodId}-${idx}`}
                            className="hover:bg-slate-50"
                          >
                            <td className="py-2 px-4 font-bold text-slate-900">{entry.teacherName}</td>
                            <td className="py-2 px-3">
                              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-bold text-[10px]">
                                {normalizeKnowledgeAreaCode(entry.area) || entry.area}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-slate-700">{entry.dayLabel}</td>
                            <td className="py-2 px-3 font-semibold text-slate-800">{entry.periodLabel}</td>
                            <td className="py-2 px-3">
                              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                Momento de Estudo - (HE)
                              </span>
                            </td>
                            <td className="py-2 px-4 text-[11px] text-slate-600">
                              {entry.pendingOpportunities.length > 0 ? (
                                <span className="text-amber-800 font-semibold">
                                  {entry.pendingOpportunities.join(' • ')}
                                </span>
                              ) : (
                                <span className="text-slate-400">Carga completa</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // MODO 2: PAINEL DE FLUXO DE TROCAS & DESLOCAMENTO DOS AOEs (sem Painel por Professor)
  // =========================================================================
  const uniqueTransitionLabels = useMemo(() => {
    const set = new Set<string>();
    corridorData.teacherMovements.forEach(m => set.add(m.transitionLabel));
    return Array.from(set);
  }, [corridorData.teacherMovements]);

  const filteredAoeRoutes = corridorData.aoeRoutes.filter(r => {
    const matchDay = aoeDayFilter === 'todos' || String(r.dayOfWeek) === aoeDayFilter;
    const matchTr = aoeTransitionFilter === 'todas' || r.transitionLabel === aoeTransitionFilter;
    return matchDay && matchTr;
  });

  // Agrupa os deslocamentos dos AOEs por (Dia + Troca) para facilitar leitura prática de onde cada AOE deve ir
  const groupedAoeGuide = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        dayOfWeek: number;
        dayLabel: string;
        transitionLabel: string;
        routes: typeof filteredAoeRoutes;
        hasBottleneck: boolean;
      }
    >();
    for (const r of filteredAoeRoutes) {
      const k = `${r.dayOfWeek}__${r.transitionLabel}`;
      const existing = groups.get(k);
      if (existing) {
        existing.routes.push(r);
        if (r.isBottleneck) existing.hasBottleneck = true;
      } else {
        groups.set(k, {
          key: k,
          dayOfWeek: r.dayOfWeek,
          dayLabel: r.dayLabel,
          transitionLabel: r.transitionLabel,
          routes: [r],
          hasBottleneck: r.isBottleneck,
        });
      }
    }
    return Array.from(groups.values());
  }, [filteredAoeRoutes]);

  const filteredMovementsBase = corridorData.teacherMovements.filter(m => {
    const matchDay = aoeDayFilter === 'todos' || String(m.dayOfWeek) === aoeDayFilter;
    const matchTr = aoeTransitionFilter === 'todas' || m.transitionLabel === aoeTransitionFilter;
    return matchDay && matchTr;
  });

  const filteredMovements = filteredMovementsBase.filter(m => {
    if (movementFilter === 'todos') return true;
    if (movementFilter === 'requer_aoe') return m.needsAoeAtDestination;
    return m.movementType === movementFilter;
  });

  const filteredTransitions = corridorData.transitions.filter(t => {
    const matchDay = aoeDayFilter === 'todos' || String(t.dayOfWeek) === aoeDayFilter;
    const trLabel = `${t.fromPeriodLabel} → ${t.toPeriodLabel}`;
    const matchTr = aoeTransitionFilter === 'todas' || trLabel === aoeTransitionFilter;
    return matchDay && matchTr;
  });

  const countSalaParaSala = filteredMovementsBase.filter(m => m.movementType === 'sala_para_sala').length;
  const countMeParaSala = filteredMovementsBase.filter(m => m.movementType === 'me_para_sala').length;
  const countSalaParaMe = filteredMovementsBase.filter(m => m.movementType === 'sala_para_me').length;

  return (
    <div className="space-y-4">
      {/* Cabeçalho e Filtros do Painel de Fluxo de Trocas AOE */}
      <div className="bg-white rounded-2xl border border-blue-200 p-4 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
              <Route className="w-4 h-4 text-indigo-600" />
              <span>Fluxo de Trocas & Guia de Apoio dos AOEs</span>
            </h4>
            <InfoTooltip
              title="Fluxo de Trocas & Apoio AOE"
              content="Mostra exatamente para qual sala cada agente AOE deve ir segurar a turma em cada troca de aula, além do fluxo completo de deslocamento dos professores entre salas e Momento de Estudo (HE)."
            />
            <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-100 text-[10px] font-bold">
              {criteria.availableAoeAgents} agente(s) AOE disponível(is)
            </span>
            {corridorData.bottleneckCount > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-bold">
                {corridorData.bottleneckCount} gargalo(s)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {yearSelectorSlot}
            <select
              value={aoeDayFilter}
              onChange={e => setAoeDayFilter(e.target.value)}
              className="px-3 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-slate-50"
            >
              <option value="todos">Todos os Dias</option>
              {WEEKDAYS.map(w => (
                <option key={w.id} value={String(w.id)}>
                  {w.label}
                </option>
              ))}
            </select>
            <select
              value={aoeTransitionFilter}
              onChange={e => setAoeTransitionFilter(e.target.value)}
              className="px-3 py-1.5 text-xs font-bold border border-slate-200 rounded-lg bg-slate-50"
            >
              <option value="todas">Todas as Trocas</option>
              {uniqueTransitionLabels.map(lbl => (
                <option key={lbl} value={lbl}>
                  {lbl}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                const schoolName =
                  storageService.getActiveSchool()?.name || 'Unidade Escolar';
                printAoeFlowReport(
                  filteredAoeRoutes,
                  filteredMovements,
                  schoolName,
                  criteria.year,
                  criteria.availableAoeAgents
                );
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const schoolName =
                  storageService.getActiveSchool()?.name || 'Unidade Escolar';
                exportAoeFlowPdf(
                  filteredAoeRoutes,
                  schoolName,
                  criteria.year,
                  criteria.availableAoeAgents
                );
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <FileDown className="w-3.5 h-3.5 text-rose-600" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={() => {
                exportAoeFlowExcel(
                  filteredAoeRoutes,
                  filteredMovements,
                  criteria.year
                );
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
              <span>Excel</span>
            </button>
          </div>
        </div>

        {/* Resumo Rápido dos 4 Fluxos */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
            <div className="text-[10px] font-black uppercase text-rose-700">
              Salas que Precisam de AOE
            </div>
            <div className="text-xl font-black text-rose-950 mt-0.5 tabular-nums">
              {filteredAoeRoutes.length}
            </div>
            <div className="text-[10px] text-rose-700 font-semibold">
              {corridorData.bottleneckCount > 0
                ? `${corridorData.bottleneckCount} alerta(s) de gargalo`
                : `Coberto por ${criteria.availableAoeAgents} agente(s)`}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
            <div className="text-[10px] font-black uppercase text-indigo-700">
              Trocas Sala → Sala
            </div>
            <div className="text-xl font-black text-indigo-950 mt-0.5 tabular-nums">
              {countSalaParaSala}
            </div>
            <div className="text-[10px] text-indigo-700 font-semibold">
              Sai de uma sala e vai para outra
            </div>
          </div>

          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
            <div className="text-[10px] font-black uppercase text-emerald-700">
              Entradas HE → Sala
            </div>
            <div className="text-xl font-black text-emerald-950 mt-0.5 tabular-nums">
              {countMeParaSala}
            </div>
            <div className="text-[10px] text-emerald-700 font-semibold">
              Sai do HE e entra em sala
            </div>
          </div>

          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
            <div className="text-[10px] font-black uppercase text-amber-800">
              Saídas Sala → HE
            </div>
            <div className="text-xl font-black text-amber-950 mt-0.5 tabular-nums">
              {countSalaParaMe}
            </div>
            <div className="text-[10px] text-amber-800 font-semibold">
              Sai da sala e vai para HE
            </div>
          </div>
        </div>
      </div>

      {/* Horários Fixos PEI com horários reais para operação dos AOEs */}
      {(() => {
        const activeFixedSlots = (workspace.fixedInstitutionalSlots || []).filter(s => s.active !== false);
        if (activeFixedSlots.length === 0) return null;
        const effectivePeriods = getEffectiveSchoolPeriods(workspace);
        return (
          <div className="bg-white rounded-2xl border border-indigo-200 p-4 shadow-xs space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h5 className="text-xs font-black text-indigo-950 uppercase flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                <span>Horários Fixos Institucionais (PEI) — Apoio de Corredor</span>
              </h5>
              <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-lg">
                Sincronizado do Gerenciador Central
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {activeFixedSlots.map(slot => {
                const daysStr = (slot.dayOfWeekList || [])
                  .map(d => WEEKDAYS.find(w => w.id === d)?.label || '')
                  .filter(Boolean)
                  .join(', ');
                const periodsStr = (slot.periodNumbers || [])
                  .map(n => {
                    const p = effectivePeriods.find(ep => !ep.isBreak && ep.number === n);
                    return p ? `${p.label} (${p.start}–${p.end})` : `${n}ª Aula`;
                  })
                  .join(' • ');
                return (
                  <div
                    key={slot.id}
                    className="p-3 rounded-xl border border-indigo-100 bg-indigo-50/40 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-indigo-950">
                        {getInstitutionalFixedSlotDisplayLabel(slot)}
                      </span>
                      {slot.atpcgConcomitant && (
                        <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-black uppercase">
                          ATPCG Docente
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] font-semibold text-slate-700">{daysStr}</p>
                    <p className="text-[10px] font-mono text-slate-500">{periodsStr}</p>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* BLOCO 1: GUIA VISUAL — PARA ONDE CADA AOE DISPONÍVEL DEVE IR SEGURAR A SALA */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 bg-rose-50/70 border-b border-rose-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h5 className="text-xs font-black text-rose-950 uppercase flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-rose-600" />
              <span>1. Guia de Deslocamento — Onde cada AOE deve ir segurar a sala</span>
            </h5>
            <InfoTooltip
              title="Guia de Deslocamento AOE"
              content={`Agrupado por dia e horário de troca: basta seguir o cartão do agente (${criteria.availableAoeAgents} AOE disponível) para saber exatamente qual sala segurar primeiro.`}
            />
          </div>
          <span className="text-[11px] font-black text-rose-900 bg-white px-2.5 py-1 rounded-lg border border-rose-200">
            {groupedAoeGuide.length} troca(s) com atuação de AOE
          </span>
        </div>

        {groupedAoeGuide.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Nenhuma sala necessita de apoio AOE neste filtro — todas as trocas ocorrem de forma autônoma (Geminadas, HE ou corredor vizinho).
          </div>
        ) : (
          <div className="p-4 space-y-4">
            {groupedAoeGuide.map(group => (
              <div
                key={group.key}
                className={`rounded-xl border overflow-hidden ${
                  group.hasBottleneck
                    ? 'border-rose-300 bg-rose-50/30'
                    : 'border-slate-200 bg-slate-50/40'
                }`}
              >
                <div className="px-4 py-2.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black">{group.dayLabel}</span>
                    <span className="text-slate-400">•</span>
                    <span className="text-xs font-bold text-indigo-200">{group.transitionLabel}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="font-semibold text-slate-300">
                      {group.routes.length} sala(s) precisam de apoio simultâneo
                    </span>
                    {group.hasBottleneck && (
                      <span className="px-2 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-black">
                        GARGALO (+ salas que AOEs)
                      </span>
                    )}
                  </div>
                </div>

                <div className="p-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {group.routes.map(r => (
                    <div
                      key={r.id}
                      className={`p-3.5 rounded-xl border bg-white space-y-2 ${
                        r.isBottleneck ? 'border-rose-300 ring-1 ring-rose-200' : 'border-emerald-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-black flex items-center gap-1 ${
                            r.isBottleneck
                              ? 'bg-rose-600 text-white'
                              : 'bg-emerald-600 text-white'
                          }`}
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          <span>{r.assignedAgent}</span>
                        </span>
                        <span className="text-[10px] font-black uppercase text-slate-400">
                          Ir para a sala:
                        </span>
                      </div>

                      <div className="p-2.5 rounded-lg bg-slate-900 text-white flex items-center justify-between">
                        <span className="text-xs text-slate-300 font-semibold">Segurar sala</span>
                        <span className="text-sm font-black tracking-tight text-amber-300">
                          {r.triggerRoom}
                        </span>
                      </div>

                      <div className="text-[11px] text-slate-700 leading-relaxed">
                        <strong className="text-slate-900">Fluxo:</strong> {r.chainDescription}
                      </div>

                      {r.savedRooms.length > 0 && (
                        <div className="pt-1.5 border-t border-slate-100 text-[11px] text-emerald-800 font-semibold">
                          Libera em seguida: <strong>{r.savedRooms.join(', ')}</strong>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* BLOCO 2: FLUXO COMPLETO DE TROCAS (SALA→SALA, HE→SALA, SALA→HE) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h5 className="text-xs font-black text-slate-800 uppercase flex items-center gap-1.5">
              <ArrowRight className="w-4 h-4 text-indigo-600" />
              <span>2. Fluxo Completo de Trocas (Corredor & HE)</span>
            </h5>
            <div className="flex items-center gap-1 bg-slate-200/70 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setAoeFlowView('fluxo_docente')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                  aoeFlowView === 'fluxo_docente'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Por Professor ({filteredMovements.length})
              </button>
              <button
                type="button"
                onClick={() => setAoeFlowView('por_sala')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                  aoeFlowView === 'por_sala'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Por Sala ({filteredTransitions.length})
              </button>
            </div>
          </div>

          {aoeFlowView === 'fluxo_docente' && (
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'todos', label: 'Todos' },
                  { id: 'requer_aoe', label: 'Precisa de AOE' },
                  { id: 'sala_para_sala', label: 'Sala → Sala' },
                  { id: 'me_para_sala', label: 'HE → Sala' },
                  { id: 'sala_para_me', label: 'Sala → HE' },
                  { id: 'mantem_sala', label: 'Permanece na Sala' },
                ] as const
              ).map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setMovementFilter(f.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${
                    movementFilter === f.id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {aoeFlowView === 'fluxo_docente' ? (
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase font-bold text-slate-600 sticky top-0">
                <tr>
                  <th className="py-2 px-4">Dia / Troca</th>
                  <th className="py-2 px-3">Professor</th>
                  <th className="py-2 px-3">De (Origem)</th>
                  <th className="py-2 px-3">Para (Destino)</th>
                  <th className="py-2 px-3">Tipo de Fluxo</th>
                  <th className="py-2 px-4">Apoio AOE</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredMovements.slice(0, 350).map(mv => (
                  <tr
                    key={mv.id}
                    className={mv.needsAoeAtDestination ? 'bg-rose-50/40' : 'hover:bg-slate-50'}
                  >
                    <td className="py-2 px-4 font-bold text-slate-700 whitespace-nowrap">
                      {mv.dayLabel} • {mv.transitionLabel}
                    </td>
                    <td className="py-2 px-3 font-black text-slate-900">{mv.teacherName}</td>
                    <td className="py-2 px-3 font-semibold text-slate-700">{mv.fromLocation}</td>
                    <td className="py-2 px-3 font-bold text-slate-900">{mv.toLocation}</td>
                    <td className="py-2 px-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          mv.movementType === 'sala_para_sala'
                            ? 'bg-indigo-100 text-indigo-800'
                            : mv.movementType === 'me_para_sala'
                            ? 'bg-emerald-100 text-emerald-800'
                            : mv.movementType === 'sala_para_me'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {mv.movementType === 'sala_para_sala'
                          ? 'Sala → Outra Sala'
                          : mv.movementType === 'me_para_sala'
                          ? 'HE → Vai para Sala'
                          : mv.movementType === 'sala_para_me'
                          ? 'Sala → Vai para HE'
                          : 'Permanece na Sala'}
                      </span>
                    </td>
                    <td className="py-2 px-4">
                      {mv.needsAoeAtDestination ? (
                        <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-black">
                          {mv.assignedAoeAgent || 'Precisa de AOE'}
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400">Autônoma</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase font-bold text-slate-600 sticky top-0">
                <tr>
                  <th className="py-2 px-4">Dia / Transição</th>
                  <th className="py-2 px-3">Turma / Sala</th>
                  <th className="py-2 px-3">Sai (e vai para)</th>
                  <th className="py-2 px-3">Entra (vindo de)</th>
                  <th className="py-2 px-4">Classificação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTransitions.slice(0, 350).map(tr => (
                  <tr key={tr.id} className={tr.category === 'requer_aoe' ? 'bg-rose-50/40' : 'hover:bg-slate-50'}>
                    <td className="py-2 px-4 font-bold text-slate-700 whitespace-nowrap">
                      {tr.dayLabel} • {tr.fromPeriodLabel} → {tr.toPeriodLabel}
                    </td>
                    <td className="py-2 px-3 font-black text-slate-900">{tr.className}</td>
                    <td className="py-2 px-3 text-slate-700">
                      <strong>{tr.leavingTeacher}</strong>{' '}
                      {tr.leavingDestination && (
                        <span className="text-[10px] text-slate-500">
                          (→ {tr.leavingDestination})
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-slate-800 font-semibold">
                      {tr.enteringTeacher}{' '}
                      <span className="text-[10px] text-slate-500">({tr.enteringOrigin})</span>
                    </td>
                    <td className="py-2 px-4">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          tr.category === 'requer_aoe'
                            ? 'bg-rose-100 text-rose-800'
                            : tr.category === 'corredor_mesmo_ano'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {tr.statusLabel}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
