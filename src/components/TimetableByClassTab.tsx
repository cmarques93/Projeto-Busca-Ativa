import React, { useMemo, useState } from 'react';
import {
  Building2,
  Search,
  Printer,
  FileDown,
  Laptop,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react';
import {
  AnnualTimetableCriteria,
  SchoolClass,
  TimetableWorkspace
} from '../types';
import {
  WEEKDAYS,
  auditMatrixProgress,
  extractGradeSeriesFromClass,
  formatPeriodDurationMinutes,
  getCellColorHex,
  getCellKey,
  getEffectiveSchoolPeriods,
  getInstitutionalFixedSlotAt,
  normalizeText
} from '../utils/timetableEngine';
import {
  exportClassTimetablePdf,
  printClassTimetable
} from '../utils/timetablePdfUtils';
import { InfoTooltip } from './InfoTooltip';

interface TimetableByClassTabProps {
  workspace: TimetableWorkspace;
  criteria: AnnualTimetableCriteria;
  classes: SchoolClass[];
  schoolName?: string;
  yearSelectorSlot?: React.ReactNode;
}

export const TimetableByClassTab: React.FC<TimetableByClassTabProps> = ({
  workspace,
  criteria,
  classes,
  schoolName = 'Unidade Escolar',
  yearSelectorSlot,
}) => {
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [seriesFilter, setSeriesFilter] = useState<string>('todas');
  const [selectedClassId, setSelectedClassId] = useState<string>('todas');

  const effectivePeriods = useMemo(
    () => getEffectiveSchoolPeriods(workspace),
    [workspace]
  );

  const cellMap = useMemo(() => {
    return new Map(
      (workspace.cells || []).map(c => [getCellKey(c.dayOfWeek, c.periodId, c.classId), c])
    );
  }, [workspace.cells]);

  const matrixAudit = useMemo(
    () => auditMatrixProgress(workspace, classes),
    [workspace, classes]
  );

  const seriesOptions = useMemo(() => {
    const set = new Set<string>();
    classes.forEach(c => {
      const s = extractGradeSeriesFromClass(c);
      if (s) set.add(s);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
  }, [classes]);

  const filteredClasses = useMemo(() => {
    const q = normalizeText(searchQuery);
    return classes.filter(cls => {
      if (selectedClassId !== 'todas' && cls.id !== selectedClassId) return false;
      if (seriesFilter !== 'todas') {
        const s = extractGradeSeriesFromClass(cls);
        if (normalizeText(s) !== normalizeText(seriesFilter)) return false;
      }
      if (q) {
        const matchName = normalizeText(cls.name).includes(q);
        const matchGrade = normalizeText(cls.grade || '').includes(q);
        if (!matchName && !matchGrade) return false;
      }
      return true;
    });
  }, [classes, selectedClassId, seriesFilter, searchQuery]);

  const allAuditRows = useMemo(
    () => [...matrixAudit.note, ...matrixAudit.ema, ...matrixAudit.rest],
    [matrixAudit]
  );

  return (
    <div className="space-y-4">
      {/* Cabeçalho */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-black text-slate-900">
              Grade Curricular por Turma ({classes.length} turmas)
            </h3>
            <InfoTooltip
              title="Grade por Turma"
              content="Visualize o horário semanal individual de cada turma e exporte em PDF ou envie direto para impressão."
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {yearSelectorSlot}
          {selectedClassId !== 'todas' && filteredClasses.length === 1 && (
            <>
            <button
              type="button"
              onClick={() =>
                exportClassTimetablePdf(
                  filteredClasses[0],
                  effectivePeriods,
                  cellMap,
                  workspace.teachers,
                  criteria,
                  schoolName,
                  workspace.activeYear
                )
              }
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <FileDown className="w-4 h-4" />
              <span>Gerar PDF Individual</span>
            </button>
            <button
              type="button"
              onClick={() =>
                printClassTimetable(
                  filteredClasses[0],
                  effectivePeriods,
                  cellMap,
                  workspace.teachers,
                  criteria,
                  schoolName,
                  workspace.activeYear
                )
              }
              className="px-3 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir Individual</span>
            </button>
            </>
          )}
        </div>
      </div>

      {/* Filtros */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Buscar turma..."
            className="w-full pl-9 pr-3 py-2 text-xs font-semibold border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        <select
          value={seriesFilter}
          onChange={e => setSeriesFilter(e.target.value)}
          className="px-3 py-2 text-xs font-bold border border-slate-200 rounded-xl bg-slate-50 text-slate-700"
        >
          <option value="todas">Todos os Anos/Séries</option>
          {seriesOptions.map(s => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          value={selectedClassId}
          onChange={e => setSelectedClassId(e.target.value)}
          className="px-3 py-2 text-xs font-bold border border-slate-200 rounded-xl bg-slate-50 text-slate-700"
        >
          <option value="todas">Todas as Turmas ({classes.length})</option>
          {classes.map(c => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {/* Cards de Horário por Turma */}
      {filteredClasses.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
          Nenhuma turma encontrada com os filtros selecionados.
        </div>
      ) : (
        <div
          className={`grid grid-cols-1 ${
            filteredClasses.length === 1 ? '' : 'xl:grid-cols-2'
          } gap-4`}
        >
          {filteredClasses.map(cls => {
            const pendingForClass = allAuditRows.filter(
              r => r.item.classId === cls.id && r.diff < 0
            );
            const totalPendingLessons = pendingForClass.reduce(
              (sum, r) => sum + Math.abs(r.diff),
              0
            );

            return (
              <div
                key={cls.id}
                className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden break-inside-avoid"
              >
                <div className="px-4 py-3 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-black tracking-tight">{cls.name}</h4>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1 ${
                          totalPendingLessons === 0
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                            : 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                        }`}
                      >
                        {totalPendingLessons === 0 ? (
                          <>
                            <CheckCircle2 className="w-3 h-3" />
                            <span>GRADE COMPLETA</span>
                          </>
                        ) : (
                          <>
                            <AlertTriangle className="w-3 h-3" />
                            <span>FALTAM {totalPendingLessons} AULA(S)</span>
                          </>
                        )}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      {extractGradeSeriesFromClass(cls)}
                      {cls.shift ? ` • ${cls.shift}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        exportClassTimetablePdf(
                          cls,
                          effectivePeriods,
                          cellMap,
                          workspace.teachers,
                          criteria,
                          schoolName,
                          workspace.activeYear
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/30 text-[10px] font-bold text-emerald-100 flex items-center gap-1 cursor-pointer"
                      title={`Gerar PDF individual da turma ${cls.name}`}
                    >
                      <FileDown className="w-3 h-3" />
                      <span>PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        printClassTimetable(
                          cls,
                          effectivePeriods,
                          cellMap,
                          workspace.teachers,
                          criteria,
                          schoolName,
                          workspace.activeYear
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 border border-white/20 text-[10px] font-bold text-white flex items-center gap-1 cursor-pointer"
                      title={`Imprimir horário individual da turma ${cls.name}`}
                    >
                      <Printer className="w-3 h-3" />
                      <span>Imprimir</span>
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] border-collapse">
                    <thead>
                      <tr className="bg-slate-100 text-slate-700 border-b border-slate-200">
                        <th className="py-2 px-2.5 text-left font-black w-24">Aula</th>
                        {WEEKDAYS.map(w => (
                          <th
                            key={w.id}
                            className="py-2 px-2 text-center font-black border-l border-slate-200"
                          >
                            {w.short}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {effectivePeriods.map(p => {
                        const breakMinutes = p.isBreak ? formatPeriodDurationMinutes(p.start, p.end) : null;
                        return (
                        <tr key={p.id} className={p.isBreak ? 'bg-amber-50/60' : ''}>
                          <td className="py-1.5 px-2.5 font-bold text-slate-700 whitespace-nowrap">
                            <div>{p.isBreak ? 'Intervalo' : p.label}</div>
                            <div className="text-[9px] text-slate-400 font-mono">
                              {p.start}-{p.end}
                            </div>
                          </td>
                          {p.isBreak ? (
                            <td
                              colSpan={5}
                              className="py-1.5 px-2 text-center text-[10px] font-bold uppercase tracking-wider text-amber-900 border-l border-slate-200"
                            >
                              {p.label}
                              {breakMinutes ? ` • ${breakMinutes} min` : ''}
                            </td>
                          ) : (
                            WEEKDAYS.map(w => {
                              const cell = cellMap.get(getCellKey(w.id, p.id, cls.id));
                              const colors = getCellColorHex(cell, workspace.teachers, criteria);
                              const fixedSlot = getInstitutionalFixedSlotAt(workspace, w.id, p.number);
                              const isAtpcgConcomitant = Boolean(
                                cell?.atpcgConcomitant ||
                                  (cell?.fixedLabel && fixedSlot?.atpcgConcomitant)
                              );
                              return (
                                <td
                                  key={w.id}
                                  className="py-1.5 px-1.5 text-center border-l border-slate-200 align-middle"
                                  style={{ backgroundColor: colors.bg, color: colors.text }}
                                >
                                  {cell ? (
                                    <div className="leading-tight">
                                      <div className="font-black truncate max-w-[125px] mx-auto">
                                        {cell.fixedLabel || cell.discipline || 'Aula'}
                                      </div>
                                      {!cell.fixedLabel && (
                                        <div className="text-[9px] opacity-90 truncate max-w-[125px] mx-auto">
                                          {cell.teacherName?.trim() || 'Sem professor'}
                                        </div>
                                      )}
                                      {isAtpcgConcomitant && (
                                        <div className="inline-block mt-0.5 px-1 py-0.2 rounded bg-rose-700/90 text-white text-[8px] font-black uppercase">
                                          ATPCG Docente
                                        </div>
                                      )}
                                      {!cell.fixedLabel && (cell.equipmentType || cell.hasPlatform) && (
                                        <div className="inline-flex items-center gap-0.5 mt-0.5 px-1 py-0.2 rounded bg-black/15 text-[8px] font-bold">
                                          <Laptop className="w-2.5 h-2.5" />
                                          <span>{cell.equipmentType || 'Notebook'}</span>
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-slate-300 text-[10px]">—</span>
                                  )}
                                </td>
                              );
                            })
                          )}
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {pendingForClass.length > 0 && (
                  <div className="px-4 py-2 bg-amber-50 border-t border-amber-200 text-[11px] text-amber-900">
                    <strong>Faltam alocar:</strong>{' '}
                    {pendingForClass
                      .map(r => `${r.item.discipline} (${Math.abs(r.diff)})`)
                      .join(' • ')}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
