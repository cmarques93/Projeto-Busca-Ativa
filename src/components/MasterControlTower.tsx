import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  Building2,
  Clock,
  Database,
  GraduationCap,
  RefreshCw,
  ShieldCheck,
  Users,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { InfoTooltip } from './InfoTooltip';
import type { School } from '../types';
import {
  SchoolHealthCardMetrics,
  fetchMultiSchoolHealthMetrics,
} from '../lib/masterGovernanceService';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import { GlobalAcademicYearSelector } from '../contexts/AcademicYearContext';

interface MasterControlTowerProps {
  schools: School[];
  activeSchoolId?: string;
  onSelectSchool?: (schoolId: string) => void;
  onOpenArchiveForSchool?: (schoolId: string) => void;
  onOpenSchoolList?: () => void;
}

function formatDateTimeShort(iso: string | null): string {
  if (!iso) return 'Sem registros';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Sem registros';
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const QUOTA_STYLES: Record<
  SchoolHealthCardMetrics['quotaLevel'],
  { label: string; badge: string; bar: string }
> = {
  saudavel: {
    label: 'Cota Saudável',
    badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    bar: 'bg-emerald-500',
  },
  atencao: {
    label: 'Volume Moderado',
    badge: 'bg-amber-50 text-amber-800 border-amber-200',
    bar: 'bg-amber-500',
  },
  alto_volume: {
    label: 'Alto Volume (Arquivar)',
    badge: 'bg-rose-50 text-rose-800 border-rose-200',
    bar: 'bg-rose-500',
  },
};

export const MasterControlTower: React.FC<MasterControlTowerProps> = ({
  schools,
  activeSchoolId,
  onSelectSchool,
  onOpenArchiveForSchool,
  onOpenSchoolList,
}) => {
  const [metrics, setMetrics] = useState<SchoolHealthCardMetrics[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [lastUpdatedLabel, setLastUpdatedLabel] = useState<string>('');
  const demoMode = isDemoModeActive();

  const schoolKey = useMemo(
    () => schools.map(s => `${s.id}:${s.anoVigente || 2026}:${s.ano2027Liberado ? 1 : 0}`).join('|'),
    [schools]
  );

  const loadMetrics = async (forceRefresh = false) => {
    if (!schools || schools.length === 0) {
      setMetrics([]);
      return;
    }
    setIsLoading(true);
    try {
      const data = await fetchMultiSchoolHealthMetrics(schools, forceRefresh);
      setMetrics(data);
      setLastUpdatedLabel(
        new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      );
    } catch (err) {
      console.warn('[Torre de Controle] Falha ao consultar saúde multi-escolas:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadMetrics(false);
  }, [schoolKey]);

  const totals = useMemo(() => {
    return metrics.reduce(
      (acc, m) => {
        acc.classes += m.classesCount;
        acc.students += m.activeStudentsCount;
        acc.staff += m.staffCount;
        acc.docs += m.estimatedDocsCount;
        return acc;
      },
      { classes: 0, students: 0, staff: 0, docs: 0 }
    );
  }, [metrics]);

  if (!schools || schools.length === 0) return null;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
      {/* Cabeçalho Executivo da Torre de Controle */}
      <div className="bg-slate-900 text-white px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-indigo-600/30 border border-indigo-400/40 flex items-center justify-center shrink-0">
            <Activity className="w-5 h-5 text-indigo-300" />
          </div>
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <h3 className="text-sm sm:text-base font-bold tracking-tight">
              Torre de Controle
            </h3>
            <InfoTooltip
              title="Torre de Controle Multi-Escolas"
              content="Monitoramento consolidado de ciclo letivo, cadastros ativos, último uso operacional e volume estimado de documentos (cota gratuita Firebase)."
            />
            <span className="text-xs font-semibold text-slate-400 tabular-nums">
              · {schools.length} {schools.length === 1 ? 'unidade' : 'unidades'}
            </span>
            {demoMode && (
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-400/30">
                Simulação
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <GlobalAcademicYearSelector compact label="Ano" />
          {lastUpdatedLabel && (
            <span className="text-[11px] text-slate-400 font-medium tabular-nums">
              {lastUpdatedLabel}
            </span>
          )}
          {onOpenSchoolList && (
            <button
              type="button"
              onClick={onOpenSchoolList}
              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white border border-white/15 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>Escolas</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => loadMetrics(true)}
            disabled={isLoading}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {/* Faixa Global de Indicadores da Rede */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-slate-100 bg-slate-50/70 border-b border-slate-200 text-xs">
        <div className="p-3.5 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
            <GraduationCap className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] font-bold uppercase text-slate-500">Total de Turmas</div>
            <div className="text-base font-extrabold text-slate-900">{totals.classes}</div>
          </div>
        </div>

        <div className="p-3.5 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
            <Users className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] font-bold uppercase text-slate-500">Estudantes Ativos</div>
            <div className="text-base font-extrabold text-slate-900">{totals.students}</div>
          </div>
        </div>

        <div className="p-3.5 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-purple-100 text-purple-700 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] font-bold uppercase text-slate-500">Servidores Cadastrados</div>
            <div className="text-base font-extrabold text-slate-900">{totals.staff}</div>
          </div>
        </div>

        <div className="p-3.5 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-sky-100 text-sky-700 flex items-center justify-center shrink-0">
            <Database className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] font-bold uppercase text-slate-500">Docs Estimados no Banco</div>
            <div className="text-base font-extrabold text-slate-900">
              {totals.docs.toLocaleString('pt-BR')}
            </div>
          </div>
        </div>
      </div>

      {/* Cartões Comparativos por Escola */}
      <div className="p-4 sm:p-5">
        {isLoading && metrics.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
            <RefreshCw className="w-5 h-5 animate-spin text-indigo-600" />
            <span>Carregando dados das unidades...</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
            {metrics.map(m => {
              const quotaStyle = QUOTA_STYLES[m.quotaLevel];
              const isSelected = activeSchoolId === m.schoolId;
              const quotaPct = Math.min(100, Math.max(4, Math.round((m.estimatedDocsCount / 15000) * 100)));

              return (
                <div
                  key={m.schoolId}
                  className={`rounded-xl border p-4 flex flex-col justify-between gap-3.5 transition-all ${
                    isSelected
                      ? 'border-indigo-400 bg-indigo-50/30 shadow-sm ring-1 ring-indigo-200'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:shadow-xs'
                  }`}
                >
                  <div className="space-y-3">
                    {/* Nome + Status do Ciclo Letivo */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="text-sm font-extrabold text-slate-900 truncate" title={m.schoolName}>
                          {m.schoolName}
                        </h4>
                        <div className="text-[11px] text-slate-500 truncate">
                          {m.codeCie ? `CIE ${m.codeCie}` : 'CIE não informado'}
                          {m.city ? ` • ${m.city}` : ''}
                        </div>
                      </div>
                      {isSelected && (
                        <span className="text-[10px] font-extrabold px-2 py-0.5 rounded bg-indigo-600 text-white shrink-0">
                          Selecionada
                        </span>
                      )}
                    </div>

                    {/* Status do Ciclo Letivo */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg border ${
                          m.anoVigente >= 2027
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : m.ano2027Liberado
                            ? 'bg-blue-50 text-blue-800 border-blue-200'
                            : 'bg-slate-100 text-slate-700 border-slate-200'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>{m.cycleStatusLabel}</span>
                      </span>
                    </div>

                    {/* Contadores Operacionais */}
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="bg-slate-50 border border-slate-200/80 rounded-lg py-2 px-1">
                        <div className="text-sm font-extrabold text-slate-900">{m.classesCount}</div>
                        <div className="text-[10px] font-semibold text-slate-500">Turmas</div>
                      </div>
                      <div className="bg-slate-50 border border-slate-200/80 rounded-lg py-2 px-1">
                        <div className="text-sm font-extrabold text-emerald-700">{m.activeStudentsCount}</div>
                        <div className="text-[10px] font-semibold text-slate-500">Alunos Ativos</div>
                      </div>
                      <div className="bg-slate-50 border border-slate-200/80 rounded-lg py-2 px-1">
                        <div className="text-sm font-extrabold text-indigo-700">{m.staffCount}</div>
                        <div className="text-[10px] font-semibold text-slate-500">Servidores</div>
                      </div>
                    </div>

                    {/* Último Registro Operacional */}
                    <div className="flex items-start gap-2 text-[11px] text-slate-600 bg-slate-50/70 rounded-lg p-2.5 border border-slate-100">
                      <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-bold text-slate-800">
                          Último registro: {formatDateTimeShort(m.lastOperationalAt)}
                        </div>
                        <div className="text-[10px] text-slate-500 truncate">{m.lastOperationalSource}</div>
                      </div>
                    </div>

                    {/* Volume Estimado de Documentos (Monitoramento de Cotas) */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-slate-600 flex items-center gap-1">
                          <Database className="w-3 h-3 text-slate-400" />
                          <span>~{m.estimatedDocsCount.toLocaleString('pt-BR')} docs</span>
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded border ${quotaStyle.badge}`}>
                          {m.quotaLevel === 'alto_volume' && <AlertTriangle className="w-3 h-3 inline mr-0.5" />}
                          {quotaStyle.label}
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${quotaStyle.bar}`}
                          style={{ width: `${quotaPct}%` }}
                        />
                      </div>
                      <div className="text-[10px] text-slate-400 flex flex-wrap gap-x-2">
                        <span>Chamadas: {m.quotaBreakdown.attendance}</span>
                        <span>• Entradas &amp; Saídas: {m.quotaBreakdown.gate}</span>
                        <span>• Planos: {m.quotaBreakdown.planning}</span>
                        <span>• Sínteses: {m.quotaBreakdown.synthesis}</span>
                      </div>
                    </div>
                  </div>

                  {/* Ações Rápidas da Unidade */}
                  <div className="pt-2.5 border-t border-slate-100 flex items-center gap-2">
                    {onSelectSchool && (
                      <button
                        type="button"
                        onClick={() => onSelectSchool(m.schoolId)}
                        className="flex-1 py-1.5 px-2.5 rounded-lg bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-800 font-bold text-[11px] flex items-center justify-center gap-1 transition-colors cursor-pointer"
                      >
                        <span>Selecionar</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                    {onOpenArchiveForSchool && (
                      <button
                        type="button"
                        onClick={() => onOpenArchiveForSchool(m.schoolId)}
                        className="flex-1 py-1.5 px-2.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-[11px] flex items-center justify-center gap-1 transition-colors cursor-pointer"
                        title="Exportar Arquivo Histórico Anual (.json) desta unidade"
                      >
                        <Archive className="w-3 h-3" />
                        <span>Arquivo Anual</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
