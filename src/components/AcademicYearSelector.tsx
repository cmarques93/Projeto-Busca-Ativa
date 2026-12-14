import React, { useMemo } from 'react';
import { Calendar, Lock } from 'lucide-react';
import {
  AcademicYearStatus,
  School,
  UserSession,
  canUserAccessYear2027,
  getAcademicYearStatus,
} from '../types';
import { isDemoModeActive } from '../lib/demoSimulationStore';

export const UNIFIED_ACADEMIC_YEARS = [2026, 2027, 2028] as const;

export interface AcademicYearSelectorProps {
  activeYear: number;
  onChangeYear: (year: number) => void;
  school?: School | null;
  currentUser?: UserSession | null;
  years?: readonly number[];
  theme?: 'light' | 'dark';
  compact?: boolean;
  label?: string;
  showStatusBadge?: boolean;
  className?: string;
}

function getStatusVisual(
  status: AcademicYearStatus,
  theme: 'light' | 'dark'
): {
  label: string;
  shortLabel: string;
  pillClass: string;
  lockedIcon?: boolean;
} {
  if (theme === 'dark') {
    switch (status) {
      case 'vigente':
        return {
          label: 'Vigente',
          shortLabel: 'Vigente',
          pillClass: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40',
        };
      case 'arquivado':
        return {
          label: 'Arquivado • Consulta',
          shortLabel: 'Arquivado',
          pillClass: 'bg-amber-500/20 text-amber-200 border-amber-400/40',
          lockedIcon: true,
        };
      case 'liberado':
        return {
          label: 'Liberado',
          shortLabel: 'Liberado',
          pillClass: 'bg-sky-500/20 text-sky-200 border-sky-400/40',
        };
      case 'bloqueado':
      default:
        return {
          label: 'Bloqueado',
          shortLabel: 'Bloqueado',
          pillClass: 'bg-slate-700/80 text-slate-300 border-slate-600',
          lockedIcon: true,
        };
    }
  }

  switch (status) {
    case 'vigente':
      return {
        label: 'Vigente',
        shortLabel: 'Vigente',
        pillClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    case 'arquivado':
      return {
        label: 'Arquivado • Consulta',
        shortLabel: 'Arquivado • Consulta',
        pillClass: 'bg-amber-50 text-amber-800 border-amber-200',
        lockedIcon: true,
      };
    case 'liberado':
      return {
        label: 'Liberado',
        shortLabel: 'Liberado',
        pillClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
      };
    case 'bloqueado':
    default:
      return {
        label: 'Bloqueado',
        shortLabel: 'Bloqueado',
        pillClass: 'bg-slate-100 text-slate-600 border-slate-200',
        lockedIcon: true,
      };
  }
}

export function canUserSelectAcademicYear(
  year: number,
  school?: School | null,
  currentUser?: UserSession | null
): boolean {
  // No Modo Simulação, alternância livre entre 2026, 2027 e 2028 sem tocar no Firebase real
  if (isDemoModeActive()) return true;
  if (year === 2026) return true;

  const isManagerOrAdmin = Boolean(
    currentUser &&
      (currentUser.isMasterAccount === true ||
        currentUser.isUniversal === true ||
        currentUser.role === 'super_admin' ||
        currentUser.role === 'admin_escola' ||
        currentUser.role === 'admin' ||
        currentUser.role === 'gestao_paac')
  );

  // Gestão, Direção e Master podem alternar entre 2026 | 2027 | 2028 para preparação e planejamento
  if (isManagerOrAdmin) return true;

  if (year === 2027) {
    return canUserAccessYear2027(school, currentUser);
  }

  const status = getAcademicYearStatus(school, year);
  return status === 'vigente' || status === 'liberado' || status === 'arquivado';
}

export const AcademicYearSelector: React.FC<AcademicYearSelectorProps> = ({
  activeYear,
  onChangeYear,
  school,
  currentUser,
  years = UNIFIED_ACADEMIC_YEARS,
  theme = 'light',
  compact = false,
  label,
  showStatusBadge = true,
  className = '',
}) => {
  const isDemo = isDemoModeActive();

  const selectableYears = useMemo(() => {
    const set = new Set<number>(years);
    if (Number.isFinite(activeYear) && activeYear >= 2025) {
      set.add(activeYear);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [years, activeYear]);

  const activeStatus: AcademicYearStatus = useMemo(() => {
    const raw = getAcademicYearStatus(school, activeYear);
    if (isDemo && activeYear === 2027 && raw === 'bloqueado') {
      return 'liberado';
    }
    return raw;
  }, [school, activeYear, isDemo]);

  const isDark = theme === 'dark';

  const statusVisual = useMemo(
    () => getStatusVisual(activeStatus, isDark ? 'dark' : 'light'),
    [activeStatus, isDark]
  );

  return (
    <div
      className={`inline-flex items-center gap-1.5 flex-wrap ${className}`}
      role="group"
      aria-label="Chave de Ano Letivo"
    >
      <div
        className={`inline-flex items-center gap-1 rounded-xl border p-0.5 ${
          isDark
            ? 'bg-slate-800/90 border-slate-700/90'
            : 'bg-slate-100/90 border-slate-200'
        }`}
      >
        {label && (
          <span
            className={`inline-flex items-center gap-1 pl-2 pr-1 text-[11px] font-bold whitespace-nowrap ${
              isDark ? 'text-slate-300' : 'text-slate-600'
            }`}
          >
            <Calendar className="w-3 h-3 opacity-75 shrink-0" />
            <span>{label}</span>
          </span>
        )}

        {selectableYears.map(year => {
          const isActive = year === activeYear;
          const status =
            isDemo && year === 2027 && getAcademicYearStatus(school, year) === 'bloqueado'
              ? 'liberado'
              : getAcademicYearStatus(school, year);
          const allowed = canUserSelectAcademicYear(year, school, currentUser);

          const activeBtnClass = isDark
            ? status === 'arquivado'
              ? 'bg-amber-600 text-white shadow-2xs'
              : status === 'vigente'
              ? 'bg-emerald-600 text-white shadow-2xs'
              : status === 'liberado'
              ? 'bg-sky-600 text-white shadow-2xs'
              : 'bg-indigo-600 text-white shadow-2xs'
            : status === 'arquivado'
            ? 'bg-amber-600 text-white shadow-2xs'
            : status === 'vigente'
            ? 'bg-emerald-600 text-white shadow-2xs'
            : 'bg-indigo-600 text-white shadow-2xs';

          const inactiveBtnClass = isDark
            ? 'text-slate-300 hover:text-white hover:bg-slate-700/70'
            : 'text-slate-600 hover:text-slate-900 hover:bg-white';

          const titleStatus =
            status === 'vigente'
              ? 'Vigente'
              : status === 'arquivado'
              ? 'Arquivado • Consulta'
              : status === 'liberado'
              ? 'Liberado'
              : 'Bloqueado';

          return (
            <button
              key={year}
              type="button"
              disabled={!allowed}
              onClick={() => {
                if (allowed && year !== activeYear) {
                  onChangeYear(year);
                }
              }}
              title={
                allowed
                  ? `Ano Letivo ${year} (${titleStatus})`
                  : `Ano Letivo ${year} (${titleStatus} pela Direção)`
              }
              className={`${
                compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1 text-xs'
              } rounded-lg font-bold tabular-nums transition-colors whitespace-nowrap inline-flex items-center gap-1 ${
                isActive ? activeBtnClass : inactiveBtnClass
              } ${allowed ? 'cursor-pointer' : 'opacity-45 cursor-not-allowed'}`}
            >
              <span>{year}</span>
              {!allowed && <Lock className="w-2.5 h-2.5 opacity-80" />}
            </button>
          );
        })}
      </div>

      {showStatusBadge && (
        <span
          className={`inline-flex items-center gap-1 rounded-full border font-semibold whitespace-nowrap ${
            compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-0.5 text-[11px]'
          } ${statusVisual.pillClass}`}
          title={`Status do ano letivo ${activeYear} na unidade escolar`}
        >
          {statusVisual.lockedIcon && <Lock className="w-2.5 h-2.5 shrink-0" />}
          <span>{compact ? statusVisual.shortLabel : statusVisual.label}</span>
        </span>
      )}
    </div>
  );
};
