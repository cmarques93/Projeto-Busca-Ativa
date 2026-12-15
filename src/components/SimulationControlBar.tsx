import React from 'react';
import { FlaskConical, ShieldOff, LogOut, Eye, UserCheck, Calendar } from 'lucide-react';
import type { DemoViewRole } from '../types';
import type { DemoSimulatedTeacherOption } from '../lib/demoSimulationStore';

interface SimulationControlBarProps {
  activeRole: DemoViewRole;
  onChangeRole: (role: DemoViewRole) => void;
  onExitSimulation: () => void;
  demoTeachers?: DemoSimulatedTeacherOption[];
  selectedTeacherId?: string | null;
  onChangeSimulatedTeacher?: (teacherId: string) => void;
  activeAcademicYear?: number;
  onChangeAcademicYear?: (year: number) => void;
  isArchived2026?: boolean;
}

const DEMO_ROLES: Array<{ role: DemoViewRole; label: string }> = [
  { role: 'admin_escola', label: 'Diretor/Admin' },
  { role: 'gestao_paac', label: 'PAAC' },
  { role: 'aoe', label: 'AOE' },
  { role: 'professor', label: 'Professor' },
];

function formatTeacherOptionLabel(teacher: DemoSimulatedTeacherOption): string {
  const primaryDiscipline = teacher.disciplines?.[0];
  const areaPart = teacher.area && teacher.area !== 'AEE' ? ` (${teacher.area})` : '';
  const detail = primaryDiscipline
    ? ` · ${primaryDiscipline}${areaPart}`
    : teacher.area
    ? ` · ${teacher.area}`
    : '';
  const aeeBadge = teacher.isAeeSpecialist ? ' [AEE]' : '';
  return `${teacher.name}${detail}${aeeBadge}`;
}

export const SimulationControlBar: React.FC<SimulationControlBarProps> = ({
  activeRole,
  onChangeRole,
  onExitSimulation,
  demoTeachers = [],
  selectedTeacherId = null,
  onChangeSimulatedTeacher,
  activeAcademicYear = 2026,
  onChangeAcademicYear,
  isArchived2026 = false,
}) => {
  const showTeacherSelector =
    activeRole === 'professor' && demoTeachers.length > 0 && Boolean(onChangeSimulatedTeacher);
  const effectiveTeacherId = selectedTeacherId || demoTeachers[0]?.id || '';
  const selectedTeacher = demoTeachers.find(t => t.id === effectiveTeacherId) || null;

  return (
    <div
      role="region"
      aria-label="Barra de Controle do Modo Simulação"
      className="sticky top-0 z-50 w-full bg-amber-400 text-slate-950 border-b-2 border-amber-600/80 shadow-md"
    >
      <div className="w-full max-w-none px-3 sm:px-5 lg:px-8 py-2 flex flex-col gap-2">
        {/* Linha principal: aviso fixo + seletor de ano + perfil + encerrar */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2">
          {/* Aviso fixo de simulação local */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-slate-950 text-amber-300 shrink-0 shadow-xs">
              <FlaskConical className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <p className="text-xs sm:text-[13px] font-black tracking-tight leading-snug text-slate-950">
                MODO SIMULAÇÃO ATIVO ({activeAcademicYear}) — Ambiente local. Nenhuma alteração será salva no banco real.
              </p>
              <p className="text-[11px] font-semibold text-amber-950/90 hidden sm:flex items-center gap-1.5">
                <ShieldOff className="w-3.5 h-3.5 shrink-0" />
                <span>Firebase Firestore bloqueado · Dados fictícios da EE Prof. Antônio Carlos — PEI</span>
              </p>
            </div>
          </div>

          {/* Seletor de ano + perfil de visualização + Encerrar Simulação */}
          <div className="flex flex-wrap items-center justify-between xl:justify-end gap-2 shrink-0">
            {onChangeAcademicYear && (
              <div
                className="flex items-center gap-1 bg-slate-950/10 border border-amber-700/35 rounded-lg p-1"
                role="group"
                aria-label="Ano Letivo na Simulação"
              >
                <span className="inline-flex items-center gap-1 px-1 text-[11px] font-extrabold text-amber-950 whitespace-nowrap">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Ano:</span>
                </span>
                <button
                  type="button"
                  onClick={() => onChangeAcademicYear(2026)}
                  aria-pressed={activeAcademicYear === 2026}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    activeAcademicYear === 2026
                      ? 'bg-slate-950 text-amber-300 shadow-xs'
                      : 'text-slate-900 hover:bg-slate-950/15'
                  }`}
                >
                  {isArchived2026 ? '2026 (Arq.)' : '2026'}
                </button>
                <button
                  type="button"
                  onClick={() => onChangeAcademicYear(2027)}
                  aria-pressed={activeAcademicYear === 2027}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    activeAcademicYear === 2027
                      ? 'bg-slate-950 text-sky-300 shadow-xs'
                      : 'text-slate-900 hover:bg-slate-950/15'
                  }`}
                >
                  2027
                </button>
              </div>
            )}

            <div
              className="flex flex-wrap items-center gap-1 bg-slate-950/10 border border-amber-700/35 rounded-lg p-1"
              role="group"
              aria-label="Visualizar simulação como perfil"
            >
              <span className="inline-flex items-center gap-1 px-1.5 text-[11px] font-extrabold text-amber-950 whitespace-nowrap">
                <Eye className="w-3.5 h-3.5" />
                <span>Visualizar como:</span>
              </span>
              {DEMO_ROLES.map(item => {
                const isSelected = activeRole === item.role;
                return (
                  <button
                    key={item.role}
                    type="button"
                    onClick={() => onChangeRole(item.role)}
                    aria-pressed={isSelected}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      isSelected
                        ? 'bg-slate-950 text-amber-300 shadow-xs'
                        : 'text-slate-900 hover:bg-slate-950/15'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onExitSimulation}
              className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-extrabold flex items-center gap-1.5 shadow-xs cursor-pointer transition-colors whitespace-nowrap"
              title="Encerrar simulação, limpar memória temporária e voltar ao Painel Master real"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Encerrar Simulação</span>
            </button>
          </div>
        </div>

        {/* Linha secundária: seletor de Professor Simulado posicionado abaixo */}
        {showTeacherSelector && (
          <div className="pt-2 border-t border-amber-600/40 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 bg-slate-950/10 border border-amber-700/40 rounded-lg px-2.5 py-1.5 w-full sm:w-auto">
              <label
                htmlFor="demo-simulated-teacher-select"
                className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-amber-950 whitespace-nowrap"
              >
                <UserCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Docente simulado:</span>
              </label>
              <select
                id="demo-simulated-teacher-select"
                value={effectiveTeacherId}
                onChange={e => onChangeSimulatedTeacher?.(e.target.value)}
                aria-label="Professor Simulado no Modo Demonstração"
                title={
                  selectedTeacher
                    ? `${selectedTeacher.name} (${selectedTeacher.email})${selectedTeacher.isAeeSpecialist ? ' — Especialista AEE' : ''}`
                    : 'Selecionar docente para simulação'
                }
                className="w-full sm:w-auto sm:min-w-[320px] max-w-full bg-slate-950 text-amber-200 text-xs font-bold rounded-md px-2.5 py-1 border border-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-950/40 cursor-pointer"
              >
                {demoTeachers.map(teacher => (
                  <option key={teacher.id} value={teacher.id} className="bg-slate-900 text-amber-100">
                    {formatTeacherOptionLabel(teacher)}
                  </option>
                ))}
              </select>
            </div>
            {selectedTeacher && (
              <span className="hidden md:inline-flex items-center text-[11px] font-semibold text-amber-950/85 truncate">
                {selectedTeacher.email}
                {selectedTeacher.isAeeSpecialist ? ' · Especialista AEE' : ''}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
