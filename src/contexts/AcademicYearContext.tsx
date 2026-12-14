import React, { createContext, useContext, useMemo } from 'react';
import { Lock } from 'lucide-react';
import {
  AcademicYearStatus,
  School,
  UserSession,
  getAcademicYearStatus,
  isAcademicYearArchived,
} from '../types';
import { getActiveAcademicYear, matchesAcademicYear, setActiveAcademicYear } from '../lib/academicYearState';
export { matchesAcademicYear };
import { isDemoModeActive } from '../lib/demoSimulationStore';
import { storageService } from '../data/storageService';
import {
  AcademicYearSelector,
  AcademicYearSelectorProps,
  UNIFIED_ACADEMIC_YEARS,
} from '../components/AcademicYearSelector';

export interface AcademicYearContextValue {
  activeYear: number;
  setActiveYear: (year: number) => void;
  school: School | null;
  currentUser: UserSession | null;
  yearStatus: AcademicYearStatus;
  isArchived: boolean;
  isReadOnly: boolean;
}

const AcademicYearContext = createContext<AcademicYearContextValue | null>(null);

export interface AcademicYearProviderProps {
  activeYear: number;
  onChangeYear: (year: number) => void;
  school?: School | null;
  currentUser?: UserSession | null;
  children: React.ReactNode;
}

export const AcademicYearProvider: React.FC<AcademicYearProviderProps> = ({
  activeYear,
  onChangeYear,
  school = null,
  currentUser = null,
  children,
}) => {
  const value = useMemo<AcademicYearContextValue>(() => {
    const isDemo = isDemoModeActive();
    const rawStatus = getAcademicYearStatus(school, activeYear);
    const yearStatus: AcademicYearStatus =
      isDemo && activeYear === 2027 && rawStatus === 'bloqueado' ? 'liberado' : rawStatus;
    const isArchived = isAcademicYearArchived(school, activeYear) || yearStatus === 'arquivado';

    return {
      activeYear,
      setActiveYear: onChangeYear,
      school,
      currentUser,
      yearStatus,
      isArchived,
      isReadOnly: isArchived,
    };
  }, [activeYear, onChangeYear, school, currentUser]);

  return <AcademicYearContext.Provider value={value}>{children}</AcademicYearContext.Provider>;
};

export function useAcademicYear(): AcademicYearContextValue {
  const ctx = useContext(AcademicYearContext);
  if (ctx) return ctx;

  // Fallback seguro fora do provider (ex.: testes isolados ou modais avulsos)
  const fallbackYear = getActiveAcademicYear();
  const fallbackSchool = storageService.getActiveSchool() || null;
  const rawStatus = getAcademicYearStatus(fallbackSchool, fallbackYear);
  const yearStatus: AcademicYearStatus =
    isDemoModeActive() && fallbackYear === 2027 && rawStatus === 'bloqueado'
      ? 'liberado'
      : rawStatus;
  const isArchived = isAcademicYearArchived(fallbackSchool, fallbackYear) || yearStatus === 'arquivado';

  return {
    activeYear: fallbackYear,
    setActiveYear: (year: number) => {
      setActiveAcademicYear(year);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('sigaescola-data-synced'));
      }
    },
    school: fallbackSchool,
    currentUser: null,
    yearStatus,
    isArchived,
    isReadOnly: isArchived,
  };
}

export interface GlobalAcademicYearSelectorProps
  extends Omit<AcademicYearSelectorProps, 'activeYear' | 'onChangeYear' | 'school' | 'currentUser'> {
  activeYearOverride?: number;
  onChangeYearOverride?: (year: number) => void;
}

export const GlobalAcademicYearSelector: React.FC<GlobalAcademicYearSelectorProps> = ({
  activeYearOverride,
  onChangeYearOverride,
  years = UNIFIED_ACADEMIC_YEARS,
  compact = true,
  label = 'Ano Letivo',
  showStatusBadge = true,
  theme = 'light',
  className = '',
}) => {
  const { activeYear, setActiveYear, school, currentUser } = useAcademicYear();
  return (
    <AcademicYearSelector
      activeYear={typeof activeYearOverride === 'number' ? activeYearOverride : activeYear}
      onChangeYear={onChangeYearOverride || setActiveYear}
      school={school}
      currentUser={currentUser}
      years={years}
      compact={compact}
      label={label}
      showStatusBadge={showStatusBadge}
      theme={theme}
      className={className}
    />
  );
};

export const ArchivedYearReadOnlyBanner: React.FC<{
  className?: string;
  compact?: boolean;
  customMessage?: string;
}> = ({ className = '', compact = false, customMessage }) => {
  const { activeYear, isArchived } = useAcademicYear();
  if (!isArchived) return null;

  return (
    <div
      role="status"
      className={`rounded-xl border border-amber-200 bg-amber-50/90 text-amber-900 flex items-center gap-2.5 ${
        compact ? 'px-3 py-2 text-xs' : 'px-4 py-2.5 text-xs sm:text-sm'
      } ${className}`}
    >
      <Lock className="w-4 h-4 text-amber-600 shrink-0" />
      <p className="leading-snug">
        <strong className="font-bold">Ano Letivo {activeYear} arquivado (somente consulta).</strong>{' '}
        {customMessage ||
          'Criação, edição, exclusão e importação estão bloqueadas para este ano. Consultas, filtros e exportações em PDF/Excel permanecem liberados.'}
      </p>
    </div>
  );
};
